import type { Express, Response } from "express";
import { z } from "zod";
import { canSeeOwner, isPlatformIdentity, requireAuth } from "../auth.js";
import { trackCompute } from "../ai-compute.js";
import { getStore } from "../store.js";
import type { Customer, SessionUser } from "../types.js";
import { CustomerOwnershipError, isPublicCustomer } from "../customer-public-pool.js";
import { asyncRoute, businessCardRecognizer, customerWithPipeline, findWritableCustomer, getAiConfig } from "../server-core.js";
import { getPoolRecordRepository } from "../customer-pool/repository.js";
import {
  computeDdpQuote,
  CONTAINER_TYPES,
  DEFAULT_MATCH_BY,
  exportClearanceMarkupRules,
  findConflictingRule,
  MARKUP_FEE_LABELS,
  MARKUP_FEE_TYPES,
  MARKUP_MATCH_BY,
  MARKUP_MATCH_LABELS,
  matchMarkup,
  MarkupRuleError,
  normalizeMarkupRuleInput,
  parseClearanceMarkupRules,
  type DdpQuoteInput,
  type MarkupRule
} from "../customer-pool/markup.js";
import {
  canEditMarkupRules,
  canReviewQuotes,
  DEFAULT_QUOTE_TEMPLATE_CONTENT,
  normalizeContactInput,
  normalizeScriptInput,
  normalizeVisitInput,
  PoolInputError,
  QUOTE_PLACEHOLDERS,
  quoteBusinessDay,
  quoteNumber,
  renderQuoteMessage,
  SCRIPT_CATEGORIES,
  VISIT_METHODS,
  visitActivitySummary,
  visitActivityType,
  type DdpQuoteRecord,
  type PoolContact,
  type ScriptTemplate,
  type VisitRecord
} from "../customer-pool/entities.js";
import { CUSTOMER_TYPES, customerCreatedAt, EMPLOYEE_COUNT_OPTIONS, PHONE_TYPE_LABELS } from "../customer-pool/profile.js";
import {
  applyExtension,
  DEFAULT_POOL_RECOVERY_SETTINGS,
  evaluateRecovery,
  normalizeRecoverySettings,
  type PoolRecoverySettings
} from "../customer-pool/recovery.js";
import { EspoCrmClient, espoConfigFromEnv, importFromEspoCrm } from "../customer-pool/espocrm.js";

// ---------------------------------------------------------------------------
// 客户池（米欧试点）接口：/api/customer-pool/*
//
// 对应试点客户 EspoCRM 里的菜单：客户 / 拜访记录 / 联系人 / 报价 / 公海 / 话术模板 / 加价口径。
// 客户、公海、认领沿用 /api/customers 与现有归属流转；这里补齐其余几块，
// 以及「名片识别 → 回填表单」「公海回收规则」「EspoCRM 导入」。
// ---------------------------------------------------------------------------

function newId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function teamOf(user: SessionUser) {
  return user.teamId;
}

function sendPoolError(res: Response, error: unknown) {
  if (error instanceof MarkupRuleError) {
    res.status(error.status).json({ message: error.message, errorCode: error.code });
    return true;
  }
  if (error instanceof PoolInputError) {
    res.status(error.status).json({ message: error.message });
    return true;
  }
  if (error instanceof CustomerOwnershipError) {
    res.status(error.status).json({ message: error.message, errorCode: error.code });
    return true;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ message: error.issues[0]?.message || "参数无效" });
    return true;
  }
  return false;
}

/** 包一层：业务错误回 4xx，其它交给全局错误处理 */
function poolRoute(handler: (req: Parameters<Parameters<typeof asyncRoute>[0]>[0], res: Response) => Promise<void>) {
  return asyncRoute(async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!sendPoolError(res, error)) throw error;
    }
  });
}

/** 能看见的客户：自己（或主管看本团队）名下 + 本团队公海 */
function visibleCustomer(user: SessionUser, customerId: string): Customer | null {
  const customer = getStore().customers.find((item) => item.id === customerId);
  if (!customer || isPlatformIdentity(user)) return null;
  if (isPublicCustomer(customer)) return customer.teamId === user.teamId ? customer : null;
  return canSeeOwner(user, customer.ownerId, customer.teamId) ? customer : null;
}

function requireRole(user: SessionUser, res: Response, check: (role: string) => boolean, message: string) {
  if (check(user.role)) return true;
  res.status(403).json({ message });
  return false;
}

async function listMarkupRules(teamId: string) {
  return getPoolRecordRepository().list<MarkupRule>(teamId, "markup_rule");
}

async function readRecoverySettings(teamId: string): Promise<PoolRecoverySettings & { autoRun: boolean }> {
  const record = await getPoolRecordRepository().get<{ id: string; teamId: string; createdAt: string; updatedAt: string; recovery?: Partial<PoolRecoverySettings>; autoRun?: boolean }>(teamId, "settings", "recovery");
  return { ...normalizeRecoverySettings(record?.recovery), autoRun: Boolean(record?.autoRun) };
}

const quoteNumberLocks = new Map<string, Promise<unknown>>();

/** 同一团队的报价单取号串行执行 */
async function withQuoteNumberLock<T>(teamId: string, task: () => Promise<T>): Promise<T> {
  const previous = quoteNumberLocks.get(teamId) || Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  quoteNumberLocks.set(teamId, run);
  try {
    return await run;
  } finally {
    if (quoteNumberLocks.get(teamId) === run) quoteNumberLocks.delete(teamId);
  }
}

/** 当天已用的最大序号 + 1；删掉中间的草稿不会让号码回退重用 */
export function nextQuoteSequence(numbers: string[], day: string) {
  const prefix = `DDP-${day}-`;
  const used = numbers.filter((number) => number.startsWith(prefix)).map((number) => Number(number.slice(prefix.length))).filter(Number.isFinite);
  return (used.length ? Math.max(...used) : 0) + 1;
}

/** 「申请延长」写的系统备注用这个 id 前缀；它不是联系客户，不能算跟进 */
const EXTENSION_ACTIVITY_PREFIX = "ca_ext_";

/** 认领之后的跟进时间：跟进记录（含拜访记录同步进来的那条），不含系统写的延长备注 */
function followUpTimes(customerId: string) {
  return getStore().customerActivities
    .filter((activity) => activity.customerId === customerId && !activity.id.startsWith(EXTENSION_ACTIVITY_PREFIX))
    .map((activity) => activity.createdAt);
}

function recoveryFacts(customer: Customer) {
  return {
    id: customer.id,
    company: customer.company,
    ownerId: customer.ownerId,
    poolStatus: customer.poolStatus,
    lifecycleStatus: customer.lifecycleStatus,
    claimedAt: customer.claimedAt,
    createdAt: customerCreatedAt(customer),
    poolExtensionCount: customer.poolExtensionCount,
    poolExtendedUntil: customer.poolExtendedUntil,
    poolExtensionClaimedAt: customer.poolExtensionClaimedAt
  };
}

/** 跑一次回收：返回已回收 / 跳过（如有活跃商机）的清单 */
export async function runPoolRecovery(teamId: string, now = new Date()) {
  const store = getStore();
  const settings = await readRecoverySettings(teamId);
  const recycled: Array<{ customerId: string; company: string; reason: string }> = [];
  const skipped: Array<{ customerId: string; company: string; reason: string }> = [];
  for (const customer of store.customers.filter((item) => item.teamId === teamId && !isPublicCustomer(item))) {
    const verdict = evaluateRecovery(recoveryFacts(customer), followUpTimes(customer.id), settings, now);
    if (!verdict.due) continue;
    if (!store.mutateCustomerOwnership) break;
    try {
      await store.mutateCustomerOwnership({
        action: "release",
        customerId: customer.id,
        actorId: "system:pool-recovery",
        actorRole: "admin",
        actorTeamId: teamId,
        reason: verdict.reason,
        occurredAt: now.toISOString(),
        authorization: { canRelease: true, canClaim: false }
      });
      const fresh = store.customers.find((item) => item.id === customer.id);
      if (fresh) {
        fresh.poolExtensionCount = 0;
        fresh.poolExtendedUntil = "";
        fresh.poolExtensionClaimedAt = "";
      }
      recycled.push({ customerId: customer.id, company: customer.company, reason: verdict.reason });
    } catch (error) {
      skipped.push({
        customerId: customer.id,
        company: customer.company,
        reason: error instanceof Error ? error.message : "回收失败"
      });
    }
  }
  if (recycled.length) await store.persist();
  return { recycled, skipped };
}

let recoveryTimer: NodeJS.Timeout | null = null;

function startRecoveryTimer() {
  if (recoveryTimer || process.env.NODE_ENV === "test") return;
  const interval = Math.max(60_000, Number(process.env.CUSTOMER_POOL_RECOVERY_INTERVAL_MS || 60 * 60 * 1000));
  recoveryTimer = setInterval(() => {
    void (async () => {
      const teams = [...new Set(getStore().customers.map((item) => item.teamId))];
      for (const teamId of teams) {
        const settings = await readRecoverySettings(teamId);
        if (!settings.autoRun) continue;
        const result = await runPoolRecovery(teamId);
        if (result.recycled.length) console.log(`[customer-pool] 团队 ${teamId} 自动回收 ${result.recycled.length} 个客户`);
      }
    })().catch((error) => console.error("[customer-pool] 自动回收失败：", error));
  }, interval);
  recoveryTimer.unref?.();
}

/** 名片上的电话：大陆手机号（含 +86）归手机，其它归座机 */
export function classifyCardPhone(phone: string) {
  const digits = String(phone || "").replace(/[^\d+]/gu, "");
  const mobile = /^(\+?86)?1[3-9]\d{9}$/u.test(digits) || /^\+\d{8,15}$/u.test(digits) && !digits.startsWith("+86");
  return mobile ? "mobile" as const : "office" as const;
}

const quoteInputSchema = z.object({
  customerId: z.string().trim().max(64).optional().default(""),
  customerName: z.string().trim().max(200).optional().default(""),
  customerType: z.string().trim().max(40).optional().default(""),
  product: z.string().trim().min(1, "请填写品名").max(200),
  hsCode: z.string().trim().max(40).optional().default(""),
  declaredValue: z.coerce.number().nonnegative().optional(),
  declaredCurrency: z.string().trim().max(8).optional().default("USD"),
  containerType: z.string().trim().min(1, "请选择柜型").max(10),
  destinationAddress: z.string().trim().max(300).optional().default(""),
  port: z.string().trim().max(80).optional().default(""),
  carrier: z.string().trim().max(80).optional().default(""),
  clearanceCost: z.coerce.number().nonnegative(),
  deliveryCost: z.coerce.number().nonnegative(),
  oceanCost: z.coerce.number().nonnegative(),
  accessorials: z.object({
    chassisPerDay: z.coerce.number().nonnegative().optional(),
    prepull: z.coerce.number().nonnegative().optional(),
    storagePerDay: z.coerce.number().nonnegative().optional(),
    waitingPerHour: z.coerce.number().nonnegative().optional(),
    chassisSplit: z.coerce.number().nonnegative().optional()
  }).optional().default({}),
  remark: z.string().trim().max(1000).optional().default("")
});

/** 报价输入里的客户名 / 客户类型以客户档案为准（避免手填和档案不一致导致套错口径） */
function resolveQuoteInput(user: SessionUser, raw: unknown): DdpQuoteInput {
  const input = quoteInputSchema.parse(raw) as DdpQuoteInput;
  if (input.customerId) {
    const customer = visibleCustomer(user, input.customerId);
    if (!customer) throw new PoolInputError("客户不存在或无权查看", 404);
    input.customerName = customer.company;
    input.customerType = customer.customerType || input.customerType || "";
  }
  return input;
}

/** persist=false 时只在内存里给出默认模板、不落库（报价试算是只读接口，不能顺手写数据） */
async function ensureDefaultQuoteTemplate(user: SessionUser, persist = true) {
  const repository = getPoolRecordRepository();
  const templates = await repository.list<ScriptTemplate>(teamOf(user), "script_template");
  if (templates.length) return templates;
  const stamp = new Date().toISOString();
  const template: ScriptTemplate = {
    id: newId("st"),
    teamId: teamOf(user),
    title: "DDP 报价（标准口径）",
    category: "报价",
    content: DEFAULT_QUOTE_TEMPLATE_CONTENT,
    isDefaultQuoteTemplate: true,
    createdBy: user.id,
    externalRef: "",
    createdAt: stamp,
    updatedAt: stamp
  };
  if (persist) await repository.put("script_template", template);
  return [template];
}

async function pickQuoteTemplate(user: SessionUser, templateId: string, persist = true) {
  const templates = await ensureDefaultQuoteTemplate(user, persist);
  return templates.find((item) => item.id === templateId)
    || templates.find((item) => item.isDefaultQuoteTemplate)
    || templates.find((item) => item.category === "报价")
    || templates[0];
}

export function canSeeQuote(user: SessionUser, quote: DdpQuoteRecord) {
  if (quote.teamId !== user.teamId) return false;
  if (quote.ownerId === user.id || quote.createdBy === user.id) return true;
  // 主管 / 管理员看下属的报价单也要走数据范围（IAM 只管自己或某个部门的主管，不能看全团队的成本和毛利）
  return canReviewQuotes(user.role) && canSeeOwner(user, quote.ownerId, quote.teamId);
}

/**
 * 发给客户的话术只在主管批准后给出：草稿 / 待审批 / 被退回时不返回 message，
 * 业务员拿不到现成的客户话术，就不会绕过审批直接发出去。
 */
function quoteForViewer(quote: DdpQuoteRecord): DdpQuoteRecord {
  return quote.status === "approved" ? quote : { ...quote, message: "" };
}

export function registerCustomerPoolRoutes(app: Express) {
  startRecoveryTimer();

  // ---------------------------------------------------------------- 元数据
  app.get("/api/customer-pool/meta", requireAuth, (req, res) => {
    const user = req.user!;
    const users = getStore().users
      .filter((item) => item.teamId === user.teamId && item.status !== "disabled")
      .map((item) => ({ id: item.id, name: item.name, role: item.role }));
    res.json({
      customerTypes: CUSTOMER_TYPES,
      employeeCountOptions: EMPLOYEE_COUNT_OPTIONS,
      phoneTypes: PHONE_TYPE_LABELS,
      visitMethods: VISIT_METHODS,
      scriptCategories: SCRIPT_CATEGORIES,
      quotePlaceholders: QUOTE_PLACEHOLDERS,
      containerTypes: CONTAINER_TYPES,
      feeTypes: MARKUP_FEE_TYPES.map((key) => ({ key, label: MARKUP_FEE_LABELS[key], defaultMatchBy: DEFAULT_MATCH_BY[key] })),
      matchBy: MARKUP_MATCH_BY.map((key) => ({ key, label: MARKUP_MATCH_LABELS[key] })),
      users,
      teamId: user.teamId,
      canEditMarkupRules: canEditMarkupRules(user.role),
      canReviewQuotes: canReviewQuotes(user.role),
      espocrmConfigured: Boolean(espoConfigFromEnv())
    });
  });

  // ---------------------------------------------------------------- 加价口径
  app.get("/api/customer-pool/markup-rules", requireAuth, poolRoute(async (req, res) => {
    res.json({ rules: await listMarkupRules(teamOf(req.user!)) });
  }));

  app.post("/api/customer-pool/markup-rules", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以修改加价口径")) return;
    const fields = normalizeMarkupRuleInput(req.body || {});
    const rules = await listMarkupRules(user.teamId);
    const conflict = findConflictingRule(rules, { ...fields, teamId: user.teamId });
    if (conflict) throw new MarkupRuleError("MARKUP_DUPLICATE", fields.isDefault ? `${MARKUP_FEE_LABELS[fields.feeType]}已经有默认口径了，请直接修改那一条` : `「${fields.keyword}」的${MARKUP_FEE_LABELS[fields.feeType]}口径已存在，请直接修改那一条`, 409);
    const stamp = new Date().toISOString();
    const rule: MarkupRule = { id: newId("mk"), teamId: user.teamId, ...fields, createdBy: user.id, createdAt: stamp, updatedAt: stamp };
    await getPoolRecordRepository().put("markup_rule", rule);
    res.json({ rule });
  }));

  app.patch("/api/customer-pool/markup-rules/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以修改加价口径")) return;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<MarkupRule>(user.teamId, "markup_rule", req.params.id);
    if (!existing) throw new MarkupRuleError("MARKUP_NOT_FOUND", "加价口径不存在", 404);
    const fields = normalizeMarkupRuleInput(req.body || {}, existing);
    const conflict = findConflictingRule(await listMarkupRules(user.teamId), { ...fields, teamId: user.teamId }, existing.id);
    if (conflict) throw new MarkupRuleError("MARKUP_DUPLICATE", "同样的口径已存在", 409);
    const rule: MarkupRule = { ...existing, ...fields, updatedAt: new Date().toISOString() };
    await repository.put("markup_rule", rule);
    res.json({ rule });
  }));

  app.delete("/api/customer-pool/markup-rules/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以修改加价口径")) return;
    const removed = await getPoolRecordRepository().remove(user.teamId, "markup_rule", req.params.id);
    if (!removed) throw new MarkupRuleError("MARKUP_NOT_FOUND", "加价口径不存在", 404);
    res.json({ ok: true });
  }));

  /** 导入 DeepSeek 助手的 rules.json（clearance_markup_by_product）。同名覆盖金额，不删除其它口径 */
  app.post("/api/customer-pool/markup-rules/import-json", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以修改加价口径")) return;
    const body = z.object({ json: z.union([z.string().max(200_000), z.record(z.unknown())]) }).parse(req.body || {});
    const parsed = parseClearanceMarkupRules(body.json);
    const repository = getPoolRecordRepository();
    const rules = await listMarkupRules(user.teamId);
    let created = 0;
    let updated = 0;
    const stamp = new Date().toISOString();
    for (const item of parsed.rules) {
      const existing = findConflictingRule(rules, { ...item, teamId: user.teamId });
      if (existing) {
        if (existing.amount !== item.amount) {
          await repository.put("markup_rule", { ...existing, amount: item.amount, source: "rules.json", updatedAt: stamp });
          updated += 1;
        }
        continue;
      }
      const rule: MarkupRule = {
        id: newId("mk"), teamId: user.teamId, ...item, currency: "USD", unit: "per_container",
        note: "从 rules.json 的 clearance_markup_by_product 导入", source: "rules.json", externalRef: "",
        createdBy: user.id, createdAt: stamp, updatedAt: stamp
      };
      await repository.put("markup_rule", rule);
      rules.push(rule);
      created += 1;
    }
    res.json({ created, updated, unchanged: parsed.rules.length - created - updated, skipped: parsed.skipped, rules: await listMarkupRules(user.teamId) });
  }));

  app.get("/api/customer-pool/markup-rules/export", requireAuth, poolRoute(async (req, res) => {
    res.json(exportClearanceMarkupRules(await listMarkupRules(teamOf(req.user!))));
  }));

  /** 试算：给一个品名 / 客户，看会命中哪条口径（加价口径页的「试一下」） */
  app.post("/api/customer-pool/markup-rules/preview", requireAuth, poolRoute(async (req, res) => {
    const body = z.object({
      product: z.string().trim().max(200).optional().default(""),
      customerName: z.string().trim().max(200).optional().default(""),
      customerType: z.string().trim().max(40).optional().default(""),
      carrier: z.string().trim().max(80).optional().default("")
    }).parse(req.body || {});
    const rules = await listMarkupRules(teamOf(req.user!));
    const subjects = { product: body.product, customer: body.customerName, customerType: body.customerType, carrier: body.carrier };
    res.json({ matches: MARKUP_FEE_TYPES.map((feeType) => matchMarkup(rules, feeType, subjects)) });
  }));

  // ---------------------------------------------------------------- 报价（DDP）
  app.post("/api/customer-pool/quotes/preview", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const input = resolveQuoteInput(user, req.body?.input ?? req.body);
    const result = computeDdpQuote(input, await listMarkupRules(user.teamId));
    const template = await pickQuoteTemplate(user, String(req.body?.templateId || ""), false);
    // 试算只给价格明细；发给客户的话术要等主管批准后在报价列表里复制
    res.json({ input, result, templateId: template?.id || "", message: "" });
  }));

  app.get("/api/customer-pool/quotes", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const customerId = String(req.query.customerId || "");
    const quotes = (await getPoolRecordRepository().list<DdpQuoteRecord>(user.teamId, "ddp_quote", customerId ? { customerId } : undefined))
      .filter((quote) => canSeeQuote(user, quote))
      .map(quoteForViewer);
    res.json({ quotes });
  }));

  app.post("/api/customer-pool/quotes", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const body = z.object({ input: z.unknown(), templateId: z.string().optional().default(""), submit: z.boolean().optional().default(false) }).parse(req.body || {});
    const input = resolveQuoteInput(user, body.input);
    if (input.customerId) {
      const customer = visibleCustomer(user, input.customerId)!;
      if (isPublicCustomer(customer)) throw new PoolInputError("公海客户请先认领再报价", 409);
    }
    const repository = getPoolRecordRepository();
    const result = computeDdpQuote(input, await listMarkupRules(user.teamId));
    const template = await pickQuoteTemplate(user, body.templateId);
    const now = new Date();
    // 取号到落库之间串行：并发保存不会读到同一个最大号
    await withQuoteNumberLock(user.teamId, async () => {
      const today = quoteBusinessDay(now).replace(/-/gu, "");
      const quotes = await repository.list<DdpQuoteRecord>(user.teamId, "ddp_quote");
      const stamp = now.toISOString();
      const quote: DdpQuoteRecord = {
        id: newId("ddp"),
        teamId: user.teamId,
        number: quoteNumber(now, nextQuoteSequence(quotes.map((item) => item.number), today)),
        customerId: input.customerId || "",
        customerName: input.customerName || "",
        ownerId: user.id,
        createdBy: user.id,
        input,
        result,
        templateId: template?.id || "",
        message: template ? renderQuoteMessage(template.content, input, result, now) : "",
        status: body.submit ? "pending" : "draft",
        submittedAt: body.submit ? stamp : "",
        reviewedBy: "",
        reviewedAt: "",
        reviewNote: "",
        createdAt: stamp,
        updatedAt: stamp
      };
      await repository.put("ddp_quote", quote);
      res.json({ quote: quoteForViewer(quote) });
    });
  }));

  const reviewQuote = (action: "submit" | "approve" | "reject") => poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const quote = await repository.get<DdpQuoteRecord>(user.teamId, "ddp_quote", req.params.id);
    if (!quote || !canSeeQuote(user, quote)) {
      res.status(404).json({ message: "报价单不存在" });
      return;
    }
    const stamp = new Date().toISOString();
    if (action === "submit") {
      if (!["draft", "rejected"].includes(quote.status)) throw new PoolInputError("只有草稿或被退回的报价单可以提交审批", 409);
      Object.assign(quote, { status: "pending", submittedAt: stamp, reviewNote: "" });
    } else {
      if (!requireRole(user, res, canReviewQuotes, "只有主管 / 管理员可以审批报价")) return;
      if (quote.status !== "pending" && !(action === "approve" && quote.status === "draft")) {
        throw new PoolInputError("这张报价单不在待审批状态", 409);
      }
      const note = String(req.body?.note || "").trim().slice(0, 500);
      if (action === "reject" && !note) throw new PoolInputError("退回请写明原因");
      Object.assign(quote, { status: action === "approve" ? "approved" : "rejected", reviewedBy: user.id, reviewedAt: stamp, reviewNote: note });
    }
    quote.updatedAt = stamp;
    await repository.put("ddp_quote", quote);
    res.json({ quote: quoteForViewer(quote) });
  });
  app.post("/api/customer-pool/quotes/:id/submit", requireAuth, reviewQuote("submit"));
  app.post("/api/customer-pool/quotes/:id/approve", requireAuth, reviewQuote("approve"));
  app.post("/api/customer-pool/quotes/:id/reject", requireAuth, reviewQuote("reject"));

  app.delete("/api/customer-pool/quotes/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const quote = await repository.get<DdpQuoteRecord>(user.teamId, "ddp_quote", req.params.id);
    if (!quote || !canSeeQuote(user, quote)) {
      res.status(404).json({ message: "报价单不存在" });
      return;
    }
    if (quote.status === "approved") throw new PoolInputError("已批准的报价单是经营记录，不能删除", 409);
    await repository.remove(user.teamId, "ddp_quote", quote.id);
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- 拜访记录
  app.get("/api/customer-pool/visits", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const customerId = String(req.query.customerId || "");
    const visits = (await getPoolRecordRepository().list<VisitRecord>(user.teamId, "visit_record", customerId ? { customerId } : undefined))
      .filter((visit) => visibleCustomer(user, visit.customerId))
      .sort((a, b) => b.visitAt.localeCompare(a.visitAt) || b.createdAt.localeCompare(a.createdAt));
    res.json({ visits });
  }));

  app.post("/api/customer-pool/visits", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const fields = normalizeVisitInput(req.body || {});
    const customer = findWritableCustomer(user, fields.customerId, res);
    if (!customer) return;
    const store = getStore();
    const stamp = new Date().toISOString();
    const visit: VisitRecord = {
      id: newId("pv"),
      teamId: user.teamId,
      ...fields,
      customerName: customer.company,
      ownerId: customer.ownerId || user.id,
      createdBy: user.id,
      activityId: newId("ca_visit"),
      createdAt: stamp,
      updatedAt: stamp
    };
    // 同步一条跟进记录：客户详情的时间线、跟进次数报表、公海回收判定都认它
    store.customerActivities.unshift({
      id: visit.activityId,
      customerId: customer.id,
      type: visitActivityType(visit.method),
      content: visitActivitySummary(visit),
      operatorId: user.id,
      nextReminder: visit.nextVisitAt,
      createdAt: stamp
    });
    if (visit.nextVisitAt) customer.nextReminder = visit.nextVisitAt;
    await getPoolRecordRepository().put("visit_record", visit);
    await store.persist();
    res.json({ visit, customer: customerWithPipeline(customer, user) });
  }));

  app.patch("/api/customer-pool/visits/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<VisitRecord>(user.teamId, "visit_record", req.params.id);
    if (!existing || !visibleCustomer(user, existing.customerId)) {
      res.status(404).json({ message: "拜访记录不存在" });
      return;
    }
    const fields = normalizeVisitInput({ ...req.body, customerId: existing.customerId }, existing);
    const customer = findWritableCustomer(user, existing.customerId, res);
    if (!customer) return;
    const visit: VisitRecord = { ...existing, ...fields, updatedAt: new Date().toISOString() };
    const activity = getStore().customerActivities.find((item) => item.id === existing.activityId);
    if (activity) {
      activity.content = visitActivitySummary(visit);
      activity.type = visitActivityType(visit.method);
      activity.nextReminder = visit.nextVisitAt;
      activity.updatedAt = visit.updatedAt;
      activity.editedBy = user.id;
    }
    if (visit.nextVisitAt) customer.nextReminder = visit.nextVisitAt;
    await repository.put("visit_record", visit);
    await getStore().persist();
    res.json({ visit });
  }));

  app.delete("/api/customer-pool/visits/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<VisitRecord>(user.teamId, "visit_record", req.params.id);
    if (!existing || !visibleCustomer(user, existing.customerId)) {
      res.status(404).json({ message: "拜访记录不存在" });
      return;
    }
    if (!findWritableCustomer(user, existing.customerId, res)) return;
    const store = getStore();
    store.customerActivities = store.customerActivities.filter((item) => item.id !== existing.activityId);
    await repository.remove(user.teamId, "visit_record", existing.id);
    await store.persist();
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- 联系人
  app.get("/api/customer-pool/contacts", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const customerId = String(req.query.customerId || "");
    const stored = (await getPoolRecordRepository().list<PoolContact>(user.teamId, "contact", customerId ? { customerId } : undefined))
      .filter((contact) => visibleCustomer(user, contact.customerId));
    // 客户表单上的「联系人 / 联系人职位」也算一条（主联系人），没单独建过联系人的客户也能在联系人页看到
    const covered = new Set(stored.filter((item) => item.isPrimary).map((item) => item.customerId));
    const derived = getStore().customers
      .filter((customer) => (!customerId || customer.id === customerId)
        && !covered.has(customer.id)
        && customer.contact && customer.contact !== "待维护"
        && visibleCustomer(user, customer.id))
      .map((customer) => ({
        id: `primary:${customer.id}`,
        teamId: customer.teamId,
        customerId: customer.id,
        customerName: customer.company,
        name: customer.contact,
        title: customer.contactTitle || "",
        phoneNumbers: customer.phoneNumbers || (customer.phone ? [{ type: "other", number: customer.phone }] : []),
        emailAddresses: customer.emailAddresses || (customer.email ? [customer.email] : []),
        wechat: customer.wechat || "",
        qq: customer.qq || "",
        isPrimary: true,
        remark: "",
        ownerId: customer.ownerId,
        createdBy: customer.ownerId,
        externalRef: "",
        derivedFromCustomer: true,
        createdAt: customer.createdAt || "",
        updatedAt: customer.createdAt || ""
      }));
    res.json({ contacts: [...stored, ...derived] });
  }));

  app.post("/api/customer-pool/contacts", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const fields = normalizeContactInput(req.body || {});
    const customer = findWritableCustomer(user, fields.customerId, res);
    if (!customer) return;
    const stamp = new Date().toISOString();
    const contact: PoolContact = {
      id: newId("pc"), teamId: user.teamId, ...fields, customerName: customer.company,
      ownerId: customer.ownerId, createdBy: user.id, createdAt: stamp, updatedAt: stamp
    };
    await getPoolRecordRepository().put("contact", contact);
    res.json({ contact });
  }));

  app.patch("/api/customer-pool/contacts/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<PoolContact>(user.teamId, "contact", req.params.id);
    if (!existing || !visibleCustomer(user, existing.customerId)) {
      res.status(404).json({ message: "联系人不存在" });
      return;
    }
    if (!findWritableCustomer(user, existing.customerId, res)) return;
    const fields = normalizeContactInput({ ...req.body, customerId: existing.customerId }, existing);
    const contact: PoolContact = { ...existing, ...fields, updatedAt: new Date().toISOString() };
    await repository.put("contact", contact);
    res.json({ contact });
  }));

  app.delete("/api/customer-pool/contacts/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<PoolContact>(user.teamId, "contact", req.params.id);
    if (!existing || !visibleCustomer(user, existing.customerId)) {
      res.status(404).json({ message: "联系人不存在" });
      return;
    }
    if (!findWritableCustomer(user, existing.customerId, res)) return;
    await repository.remove(user.teamId, "contact", existing.id);
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- 话术模板
  app.get("/api/customer-pool/scripts", requireAuth, poolRoute(async (req, res) => {
    res.json({ scripts: await ensureDefaultQuoteTemplate(req.user!) });
  }));

  app.post("/api/customer-pool/scripts", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以维护话术模板")) return;
    const fields = normalizeScriptInput(req.body || {});
    const repository = getPoolRecordRepository();
    const stamp = new Date().toISOString();
    const template: ScriptTemplate = { id: newId("st"), teamId: user.teamId, ...fields, createdBy: user.id, createdAt: stamp, updatedAt: stamp };
    if (template.isDefaultQuoteTemplate) {
      for (const other of await repository.list<ScriptTemplate>(user.teamId, "script_template")) {
        if (other.isDefaultQuoteTemplate) await repository.put("script_template", { ...other, isDefaultQuoteTemplate: false });
      }
    }
    await repository.put("script_template", template);
    res.json({ script: template });
  }));

  app.patch("/api/customer-pool/scripts/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以维护话术模板")) return;
    const repository = getPoolRecordRepository();
    const existing = await repository.get<ScriptTemplate>(user.teamId, "script_template", req.params.id);
    if (!existing) {
      res.status(404).json({ message: "话术模板不存在" });
      return;
    }
    const fields = normalizeScriptInput(req.body || {}, existing);
    const template: ScriptTemplate = { ...existing, ...fields, updatedAt: new Date().toISOString() };
    if (template.isDefaultQuoteTemplate && !existing.isDefaultQuoteTemplate) {
      for (const other of await repository.list<ScriptTemplate>(user.teamId, "script_template")) {
        if (other.id !== template.id && other.isDefaultQuoteTemplate) await repository.put("script_template", { ...other, isDefaultQuoteTemplate: false });
      }
    }
    await repository.put("script_template", template);
    res.json({ script: template });
  }));

  app.delete("/api/customer-pool/scripts/:id", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以维护话术模板")) return;
    const removed = await getPoolRecordRepository().remove(user.teamId, "script_template", req.params.id);
    if (!removed) {
      res.status(404).json({ message: "话术模板不存在" });
      return;
    }
    res.json({ ok: true });
  }));

  // ---------------------------------------------------------------- 名片识别
  /** 上传名片照片 → 视觉模型识别 → 返回可回填「客户 › 创建」表单的字段。不自动建客户。 */
  app.post("/api/customer-pool/business-card/recognize", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const body = z.object({ dataUrl: z.string().max(4_000_000) }).parse(req.body || {});
    const matched = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/u.exec(body.dataUrl);
    if (!matched) throw new PoolInputError("请上传 PNG / JPG / WEBP 格式的名片照片");
    const mime = matched[1] as "image/png" | "image/jpeg" | "image/webp";
    if (Buffer.byteLength(matched[2], "base64") > 2_500_000) throw new PoolInputError("名片照片过大，请压缩到 2.5MB 以内");
    const repository = getPoolRecordRepository();
    const stamp = new Date().toISOString();
    const image = { id: newId("card"), teamId: user.teamId, mime, data: matched[2], createdBy: user.id, createdAt: stamp, updatedAt: stamp };
    await repository.put("card_image", image);
    const config = getAiConfig(user);
    if (!config || !config.enabled || !config.apiKey || !config.baseUrl || !config.model) {
      res.status(422).json({ imageId: image.id, message: "未配置可用的 AI 视觉模型：照片已保存，可先手动填写，或到「AI配置」配好后重新识别" });
      return;
    }
    try {
      const recognition = await trackCompute(config, (effective) => businessCardRecognizer(body.dataUrl, mime, effective));
      const f = recognition.fields;
      const phoneType = f.phone ? classifyCardPhone(f.phone) : "office";
      res.json({
        imageId: image.id,
        confidence: recognition.confidence,
        fields: {
          company: f.company,
          contact: f.contact,
          contactTitle: f.title,
          phoneNumbers: f.phone && phoneType === "mobile" ? [{ type: "mobile", number: f.phone }] : [],
          landline: f.phone && phoneType === "office" ? f.phone : "",
          emailAddresses: f.email ? [f.email] : [],
          wechat: f.wechat,
          whatsapp: /^\+[1-9]\d{6,14}$/u.test(f.whatsapp.replace(/[\s-]/gu, "")) ? f.whatsapp.replace(/[\s-]/gu, "") : "",
          country: f.country,
          city: f.city
        }
      });
    } catch (error) {
      res.status(422).json({ imageId: image.id, message: error instanceof Error ? `名片识别失败：${error.message}` : "名片识别失败" });
    }
  }));

  app.get("/api/customer-pool/business-card/:id", requireAuth, poolRoute(async (req, res) => {
    const image = await getPoolRecordRepository().get<{ id: string; teamId: string; mime: string; data: string; createdAt: string; updatedAt: string }>(req.user!.teamId, "card_image", req.params.id);
    if (!image) {
      res.status(404).json({ message: "名片照片不存在" });
      return;
    }
    res.setHeader("Content-Type", image.mime);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(Buffer.from(image.data, "base64"));
  }));

  // ---------------------------------------------------------------- 公海回收规则
  app.get("/api/customer-pool/recovery", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const settings = await readRecoverySettings(user.teamId);
    const now = new Date();
    const verdicts = getStore().customers
      .filter((customer) => customer.teamId === user.teamId && !isPublicCustomer(customer) && canSeeOwner(user, customer.ownerId, customer.teamId))
      .map((customer) => evaluateRecovery(recoveryFacts(customer), followUpTimes(customer.id), settings, now))
      .filter((verdict) => verdict.rule)
      .sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
    res.json({ settings, defaults: DEFAULT_POOL_RECOVERY_SETTINGS, verdicts });
  }));

  app.put("/api/customer-pool/recovery/settings", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以修改回收规则")) return;
    const body = z.object({
      firstContactDays: z.coerce.number().int().min(0).max(365),
      followUpDays: z.coerce.number().int().min(0).max(365),
      noDealDays: z.coerce.number().int().min(0).max(3650),
      extensionDays: z.coerce.number().int().min(0).max(365),
      maxExtensions: z.coerce.number().int().min(0).max(5),
      autoRun: z.boolean().optional().default(false)
    }).parse(req.body || {});
    const { autoRun, ...recovery } = body;
    const stamp = new Date().toISOString();
    await getPoolRecordRepository().put("settings", { id: "recovery", teamId: user.teamId, recovery: normalizeRecoverySettings(recovery), autoRun, createdAt: stamp, updatedAt: stamp });
    res.json({ settings: await readRecoverySettings(user.teamId) });
  }));

  app.post("/api/customer-pool/recovery/run", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以执行回收")) return;
    res.json(await runPoolRecovery(user.teamId));
  }));

  /** ③ 三个月不成交，申请一次延长 */
  app.post("/api/customer-pool/customers/:id/extend", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    const customer = findWritableCustomer(user, req.params.id, res);
    if (!customer) return;
    const settings = await readRecoverySettings(user.teamId);
    let patch;
    try {
      patch = applyExtension(recoveryFacts(customer), settings, new Date());
    } catch (error) {
      throw new PoolInputError(error instanceof Error ? error.message : "不能申请延长", 409);
    }
    Object.assign(customer, patch);
    const store = getStore();
    store.customerActivities.unshift({
      id: newId(EXTENSION_ACTIVITY_PREFIX.slice(0, -1)),
      customerId: customer.id,
      type: "note",
      content: `【公海延长】申请延长未成交期限，延至 ${patch.poolExtendedUntil.slice(0, 10)}（第 ${patch.poolExtensionCount} 次）`,
      operatorId: user.id,
      nextReminder: "",
      createdAt: new Date().toISOString()
    });
    await store.persist();
    res.json({ customer: customerWithPipeline(customer, user) });
  }));

  // ---------------------------------------------------------------- EspoCRM 导入
  app.get("/api/customer-pool/espocrm/status", requireAuth, poolRoute(async (req, res) => {
    const config = espoConfigFromEnv();
    const runs = (await getPoolRecordRepository().list<{ id: string; teamId: string; createdAt: string; updatedAt: string }>(req.user!.teamId, "import_run")).slice(0, 10);
    res.json({
      configured: Boolean(config),
      baseUrl: config?.baseUrl || "",
      entities: config?.entities || null,
      runs
    });
  }));

  app.post("/api/customer-pool/espocrm/import", requireAuth, poolRoute(async (req, res) => {
    const user = req.user!;
    if (!requireRole(user, res, canEditMarkupRules, "只有主管 / 管理员可以从 EspoCRM 导入")) return;
    const config = espoConfigFromEnv();
    if (!config) {
      res.status(422).json({ message: "未配置 EspoCRM：请在服务端设置 ESPOCRM_BASE_URL 与 ESPOCRM_API_KEY 后重启" });
      return;
    }
    if (!config.teamId) {
      res.status(422).json({ message: "未指定导入团队：请在服务端设置 ESPOCRM_TEAM_ID（这套 EspoCRM 数据归哪个团队）后重启" });
      return;
    }
    if (config.teamId !== user.teamId) {
      res.status(403).json({ message: "这套 EspoCRM 凭据只允许导入到指定团队" });
      return;
    }
    const dryRun = Boolean(req.body?.dryRun);
    const store = getStore();
    let report;
    try {
      report = await importFromEspoCrm({
        client: new EspoCrmClient(config),
        config,
        target: store,
        repository: getPoolRecordRepository(),
        actor: { id: user.id, teamId: user.teamId },
        dryRun
      });
    } catch (error) {
      res.status(502).json({ message: error instanceof Error ? error.message : "EspoCRM 导入失败" });
      return;
    }
    if (!dryRun) {
      await getPoolRecordRepository().put("import_run", { id: newId("imp"), teamId: user.teamId, operatorId: user.id, report, createdAt: report.finishedAt, updatedAt: report.finishedAt });
    }
    res.json({ report });
  }));
}
