/**
 * 自动回复 Bot（WhatsApp 首响代班）。
 *
 * 目标：客户来消息，业务员在忙 / 在睡 / 在飞机上时，Bot 先顶上回一条；
 * 但**不许瞎编、不许乱报价、不许拿模板假装 AI 写过**。
 *
 * 取舍：
 * - 模型不通 → 整次停下（status=stopped），不发送任何模板文本，并进入 3 分钟冷却；
 * - 价格 / 折扣 / 合同 / 投诉 / 索赔 → 一律不自动发，落成「待人工」草稿；
 * - 活跃时段、每日上限、单客间隔、客户语言、回复长度，全部有闸；
 * - 每条回复都留审计（触发消息、模型、耗时、状态、原因），界面上能逐条看到为什么回 / 为什么不回。
 *
 * 与 whatsapp-plugin 的 auto-chat-service 是两套：那套跑在插件服务（:3100）上，
 * 用的不是本 CRM 的客户库与知识库；这里直接吃 store.customers / whatsappMessages / knowledgeAssets。
 */
import { randomBytes } from "node:crypto";
import { callAiModelResilient, extractJsonObject } from "./ai-model-runtime.js";
import { readJsonSetting, writeJsonSetting } from "./json-settings.js";
import { getKbTrainingRepository } from "./kb-training/kb-training-repository.js";
import {
  KEVINSALE_CORPUS,
  KEVINSALE_TECHNIQUES,
  KEVINSALE_VERSION,
  INTENT_POLICY,
  buildKevinsalePrompt,
  detectIntents,
  factRepairNote,
  lintFactBoundaries,
  lintKevinsaleReply,
  splitBubbles,
  styleRepairNote,
  type FactViolation,
  type StyleVerdict
} from "./kevinsale.js";
import { getStore } from "./store.js";
import { whatsappWebManager } from "./whatsapp-service.js";
import type { AiModelConfig, Customer, SessionUser, WhatsAppMessage } from "./types.js";

export interface AutoReplySettings {
  /** 总开关：关着就一条都不回，也不生成草稿 */
  enabled: boolean;
  /** draft = 只生成草稿等人工点发送；auto = 通过守卫后直接发 */
  mode: "draft" | "auto";
  /** 收到消息后等多久再回（秒）：留给业务员插话的窗口 */
  delaySeconds: number;
  activeHoursStart: number;
  activeHoursEnd: number;
  timezone: string;
  /** 每个账号每天最多自动发多少条 */
  dailyLimit: number;
  /** 同一客户两次自动回复的最小间隔（分钟） */
  minIntervalMinutes: number;
  /** 命中这些词不自动回，转人工 */
  escalateKeywords: string[];
  /** 价格 / 折扣 / 合同类询问也转人工 */
  escalatePrice: boolean;
  /** 单条回复字符上限 */
  maxChars: number;
  /** 落款，空则不加 */
  signature: string;
  /** 指定模型（id / name / model 串），空 = 按「AI 模型配置」顺序挑 */
  model: string;
  /** 是否用 kevinsale 风格库出稿 + 打分（关掉就退回中性提示词，不建议） */
  styleGuard: boolean;
  /** 风格分下限：低于它不许直接发，落成草稿；默认 75 */
  minStyleScore: number;
  /** 客户等了这么多分钟还没回，就出一条告警；默认 5 */
  alertAfterMinutes: number;
}

export type AutoReplyStatus = "sent" | "draft" | "skipped" | "stopped" | "failed";

export interface AutoReplyEntry {
  id: string;
  customerId: string;
  customerName: string;
  /** 触发这次回复的客户消息 id（去重用） */
  inboundMessageId: string;
  inboundText: string;
  replyText: string;
  status: AutoReplyStatus;
  /** 跳过 / 停下 / 待人工的原因，成功发送时为空 */
  reason: string;
  model: string;
  confidence: number;
  latencyMs: number;
  /** kevinsale 风格分（0–100），模型没出稿时为空 */
  styleScore?: number;
  /** 风格问题摘要（最多 6 条），界面直接展示 */
  styleIssues?: string[];
  /** 这次用的技巧（便于回溯「为什么这么回」） */
  styleIntents?: string[];
  /** 结构化意图（与 styleIntents 同值，新字段名更准确，保留旧字段兼容旧记录） */
  intents?: string[];
  /** 事实红线命中项：error 级不发，warn 级落草稿 */
  factIssues?: string[];
  /** 首版被风格自检打回过（用于统计「一次通过率」） */
  styleRewritten?: boolean;
  /** 这次引用的库内资料（标题 + 来源库），界面上能看见「它是照哪份资料回的」 */
  kbUsed?: Array<{ title: string; kbName: string; score: number }>;
  /** 发送后的 WhatsApp 消息 id（多条气泡时用逗号连接） */
  waMessageId: string;
  at: string;
}

export const AUTO_REPLY_DEFAULTS: AutoReplySettings = {
  enabled: false,
  mode: "draft",
  delaySeconds: 120,
  activeHoursStart: 8,
  activeHoursEnd: 22,
  timezone: "Asia/Shanghai",
  dailyLimit: 40,
  minIntervalMinutes: 30,
  escalateKeywords: ["投诉", "退款", "索赔", "律师", "取消订单", "refund", "claim", "lawsuit", "chargeback", "cancel order"],
  escalatePrice: true,
  maxChars: 480,
  signature: "",
  model: "",
  styleGuard: true,
  minStyleScore: 75,
  alertAfterMinutes: 5
};

export const AUTO_REPLY_LOG_LIMIT = 60;

const settingsKey = (userId: string) => `auto.reply.settings:${userId}`;
const logKey = (userId: string) => `auto.reply.log:${userId}`;

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export async function loadAutoReplySettings(userId: string): Promise<AutoReplySettings> {
  const saved = await readJsonSetting<Partial<AutoReplySettings>>(settingsKey(userId), {});
  return {
    ...AUTO_REPLY_DEFAULTS,
    ...saved,
    // 手改 / 老数据可能给出越界值，统一夹紧，避免出现「每天 9999 条」
    delaySeconds: clamp(Number(saved.delaySeconds ?? AUTO_REPLY_DEFAULTS.delaySeconds), 0, 3600),
    activeHoursStart: clamp(Number(saved.activeHoursStart ?? AUTO_REPLY_DEFAULTS.activeHoursStart), 0, 23),
    activeHoursEnd: clamp(Number(saved.activeHoursEnd ?? AUTO_REPLY_DEFAULTS.activeHoursEnd), 0, 23),
    dailyLimit: clamp(Number(saved.dailyLimit ?? AUTO_REPLY_DEFAULTS.dailyLimit), 1, 500),
    minIntervalMinutes: clamp(Number(saved.minIntervalMinutes ?? AUTO_REPLY_DEFAULTS.minIntervalMinutes), 0, 1440),
    maxChars: clamp(Number(saved.maxChars ?? AUTO_REPLY_DEFAULTS.maxChars), 80, 2000),
    mode: saved.mode === "auto" ? "auto" : "draft",
    enabled: Boolean(saved.enabled),
    escalateKeywords: Array.isArray(saved.escalateKeywords)
      ? saved.escalateKeywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 40)
      : AUTO_REPLY_DEFAULTS.escalateKeywords,
    escalatePrice: saved.escalatePrice === undefined ? AUTO_REPLY_DEFAULTS.escalatePrice : Boolean(saved.escalatePrice),
    signature: String(saved.signature || "").slice(0, 120),
    model: String(saved.model || ""),
    styleGuard: saved.styleGuard === undefined ? AUTO_REPLY_DEFAULTS.styleGuard : Boolean(saved.styleGuard),
    minStyleScore: clamp(Number(saved.minStyleScore ?? AUTO_REPLY_DEFAULTS.minStyleScore), 0, 100),
    alertAfterMinutes: clamp(Number(saved.alertAfterMinutes ?? AUTO_REPLY_DEFAULTS.alertAfterMinutes), 1, 240)
  };
}

export async function saveAutoReplySettings(userId: string, patch: Partial<AutoReplySettings>): Promise<AutoReplySettings> {
  await writeJsonSetting(settingsKey(userId), { ...(await readJsonSetting<Partial<AutoReplySettings>>(settingsKey(userId), {})), ...patch });
  return loadAutoReplySettings(userId);
}

export async function listAutoReplyEntries(userId: string, limit = AUTO_REPLY_LOG_LIMIT): Promise<AutoReplyEntry[]> {
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(userId), []);
  return rows.slice(0, limit);
}

async function appendEntry(userId: string, entry: AutoReplyEntry): Promise<AutoReplyEntry> {
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(userId), []);
  // 同一条客户消息只留一条记录：巡检、重连、刷新页面都不会刷屏
  const rest = entry.inboundMessageId ? rows.filter((r) => r.inboundMessageId !== entry.inboundMessageId) : rows;
  await writeJsonSetting(logKey(userId), [entry, ...rest].slice(0, AUTO_REPLY_LOG_LIMIT));
  return entry;
}

async function patchEntry(userId: string, entryId: string, patch: Partial<AutoReplyEntry>): Promise<AutoReplyEntry | null> {
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(userId), []);
  let hit: AutoReplyEntry | null = null;
  const next = rows.map((row) => {
    if (row.id !== entryId) return row;
    hit = { ...row, ...patch };
    return hit;
  });
  await writeJsonSetting(logKey(userId), next);
  return hit;
}

/**
 * 客户可见性判断。
 *
 * 不用全局 canSeeOwner：它对"带 iamPermissions 但没注入 iamDataScope"的用户一律返回 false，
 * 而本模块的路由只挂了 requireAuth（没有按权限码注入数据范围），
 * 结果管理员点自己的客户也会被判定成"无权访问"。这里按角色重写一份，语义与 canSeeOwner 对齐。
 */
export function canAccessCustomer(user: SessionUser, customer: Customer): boolean {
  if (user.iamDataScope) {
    return customer.teamId === user.teamId && (user.iamDataScope.tenantWide || user.iamDataScope.ownerIds.includes(customer.ownerId));
  }
  if (user.role === "super_admin") return true;
  if (user.role === "admin" || user.role === "manager") return customer.teamId === user.teamId;
  return customer.ownerId === user.id;
}

/**
 * 消息时间基准。
 *
 * 消息的 createdAt 由数据库写入，本机实测 MySQL 的 `UTC_TIMESTAMP()` 比真实时间落后 8 小时
 * （系统时区 CST，写入值却按 UTC 减了 8 小时）。原先巡检和「等回复的客户」用 `Date.now()` 去减
 * createdAt，于是「客户 1 分钟前刚发来」被算成「8 小时前」，全部判过期：
 * 待回复列表永远空、重启后的补漏巡检永不生效。
 *
 * 所以新鲜度一律按「相对最新一条消息」的时间差算。只有当整库最新消息都在 24 小时以前
 * （长期停机或数据很旧）才退回真实时钟，避免系统一启动就把几个月前的老会话当新消息回掉。
 */
export function messageClock(msgs: Array<{ createdAt?: string }>): { nowMs: number } {
  let newest = 0;
  for (const m of msgs) {
    const t = Date.parse(m.createdAt || "");
    if (Number.isFinite(t) && t > newest) newest = t;
  }
  const jsNow = Date.now();
  const usable = newest > 0 && Math.abs(jsNow - newest) <= 24 * 3600 * 1000;
  return { nowMs: usable ? newest : jsNow };
}

/* ------------------------------------------------------------------ 通道 */

interface WaBindingLite {
  mode: string;
  status: string;
  clientId: string;
}

const loadBinding = (userId: string) =>
  readJsonSetting<WaBindingLite>(`whatsapp.gg.binding:${userId}`, { mode: "unbound", status: "unbound", clientId: "" });

/** 当前账号的 WhatsApp Web 通道是否真能发消息 */
export async function autoReplyChannel(userId: string): Promise<{ ready: boolean; detail: string }> {
  const binding = await loadBinding(userId);
  if (binding.mode !== "web-scan" || !binding.clientId) return { ready: false, detail: "没有扫码绑定 WhatsApp Web" };
  const live = whatsappWebManager.getClientStatus(binding.clientId);
  if (live !== "connected") return { ready: false, detail: `WhatsApp 当前状态：${live || "未连接"}` };
  return { ready: true, detail: "WhatsApp Web 已连接" };
}

/* ------------------------------------------------------------------ 模型 */

function modelCandidates(userId: string, preferred: string): AiModelConfig[] {
  const usable = getStore().aiModelConfigs.filter((c) => c.ownerId === userId && c.enabled && c.apiKey);
  const picked = preferred ? usable.find((c) => c.id === preferred || c.name === preferred || c.model === preferred) : undefined;
  const ordered = picked ? [picked, ...usable.filter((c) => c !== picked)] : [...usable];
  return ordered.sort((a, b) => Number(b.useEmailDraft) - Number(a.useEmailDraft));
}

/** 智能不可用的冷却期：连续失败后别再打通道，但界面要能看到为什么停 */
const cooldownUntil = new Map<string, number>();
const COOLDOWN_MS = 3 * 60 * 1000;

export function autoReplyIntelligence(userId: string): { ready: boolean; detail: string; coolingDownMs: number } {
  const coolingDownMs = Math.max(0, (cooldownUntil.get(userId) || 0) - Date.now());
  const candidates = modelCandidates(userId, "");
  if (!candidates.length) return { ready: false, detail: "没有启用中的 AI 模型（缺 apiKey 或全部禁用）", coolingDownMs };
  if (coolingDownMs > 0) {
    return { ready: false, detail: `模型刚失败过，冷却中（${Math.ceil(coolingDownMs / 1000)} 秒后再试）`, coolingDownMs };
  }
  return { ready: true, detail: `可用模型：${candidates[0].name || candidates[0].model}`, coolingDownMs: 0 };
}

/* ------------------------------------------------------------------ 知识库 */

interface KbHit {
  title: string;
  snippet: string;
  score: number;
  /** 来自哪个库（知识资产没有库名，留空） */
  kbName?: string;
  kind?: string;
}

/** 毫秒级检索：标题 / 标签 / 摘要命中关键词即可，够给模型当「可引用的事实」。 */
function matchKnowledge(query: string, limit = 3): KbHit[] {
  const store = getStore();
  const tokens = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[\s,.;:!?/\\()[\]{}"'，。；：！？、]+/)
        .filter((w) => w.length >= 2)
    )
  ).slice(0, 24);
  if (!tokens.length) return [];
  return (store.knowledgeAssets || [])
    .map((asset) => {
      const rec = asset as unknown as Record<string, unknown>;
      const body = String(rec.summary || rec.content || rec.body || rec.notes || rec.salesUsageGuide || rec.productAdvantages || "");
      const hay = `${asset.title || ""} ${(asset.tags || []).join(" ")} ${String(rec.productModel || "")} ${body}`.toLowerCase();
      let score = 0;
      for (const token of tokens) if (hay.includes(token)) score += token.length >= 4 ? 3 : 1;
      return { title: String(asset.title || "知识库资料"), snippet: body.replace(/\s+/g, " ").slice(0, 220), score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * 训练库检索（只取 published 条目）。
 *
 * `matchKnowledge` 搜的是 store.knowledgeAssets，而「LONGTEC 全产品知识库」那 400+ 条训练成果
 * 存在 kb_training_candidates 里 —— 两张表不是一回事。不接这里，模型永远看不到产品参数，
 * 只能回客户一句「我没有确认的规格」，等于白训练。
 *
 * 按用户启用清单拉取并缓存 5 分钟：一条客户消息不值得为此连打三次库。
 */
interface TrainedFact {
  q: string;
  a: string;
  tags: string;
  /** 来自哪个知识库（推荐面板要显示，业务员才知道能引用谁家的资料） */
  kbName: string;
  kind: string;
  confidence: number;
}

const KB_FACT_CACHE = new Map<string, { at: number; facts: TrainedFact[] }>();
const KB_FACT_TTL = 5 * 60_000;

async function trainedFacts(user: SessionUser): Promise<TrainedFact[]> {
  const cached = KB_FACT_CACHE.get(user.id);
  if (cached && Date.now() - cached.at < KB_FACT_TTL) return cached.facts;
  const repository = getKbTrainingRepository();
  if (!repository) return cached?.facts || [];
  const facts: TrainedFact[] = [];
  try {
    const kbIds = await repository.listEnabledKnowledgeBaseIds(user.id);
    // 库名一次拿全：每条事实都去查一次库名，等于给推荐面板加 400 次查询
    const names = new Map<string, string>();
    try {
      for (const kb of await repository.listKnowledgeBases(user.teamId, user.id)) names.set(kb.id, kb.name);
    } catch {
      // 拿不到名字不影响检索，退化成「未命名库」
    }
    for (const kbId of kbIds) {
      const rows = await repository.listPublishedCandidatesByKnowledgeBase(user.teamId, kbId, 500);
      for (const row of rows) {
        if (row.kind === "forbidden") continue;
        if (!row.answer) continue;
        facts.push({
          q: row.question || "",
          a: row.answer,
          tags: (row.tags || []).join(" "),
          kbName: names.get(kbId) || "未命名知识库",
          kind: row.kind,
          confidence: Number(row.confidence || 0)
        });
      }
    }
  } catch (error) {
    console.warn("[auto-reply] 训练库检索失败:", error instanceof Error ? error.message : error);
    return cached?.facts || [];
  }
  KB_FACT_CACHE.set(user.id, { at: Date.now(), facts });
  return facts;
}

/** 库内确认过的型号集合：事实红线拿它对账，防止模型写出库里没有的型号。 */
export async function knownModelsFor(user: SessionUser): Promise<string[]> {
  const facts = await trainedFacts(user);
  const set = new Set<string>();
  for (const fact of facts) {
    for (const match of `${fact.q} ${fact.tags}`.matchAll(/\b([A-Z]{2,6}-?[A-Z]?\d{2,5}[A-Z0-9-]{0,6})\b/g)) {
      const token = match[1].toUpperCase();
      if (/[A-Z]/.test(token) && /\d/.test(token)) set.add(token);
    }
  }
  return [...set].slice(0, 300);
}

/** 英文/中文虚词：不参与打分，否则 "what / is / the / for" 会把所有条目都算命中。 */
const KB_STOPWORDS = new Set([
  "the", "and", "for", "you", "your", "with", "what", "this", "that", "does", "did", "have", "has", "are", "was",
  "were", "can", "could", "would", "should", "how", "when", "where", "which", "why", "who", "our", "their", "its",
  "not", "but", "all", "any", "from", "about", "into", "than", "then", "there", "here", "they", "them", "will",
  "shall", "may", "might", "must", "been", "being", "one", "two", "use", "used", "using", "need", "needs", "want",
  "like", "just", "also", "very", "more", "most", "much", "many", "some", "such", "only", "over", "under", "after",
  "before", "between", "during", "because", "while", "please", "thanks", "thank", "hello", "dear", "kind", "regards",
  "是否", "有没有", "可以", "什么", "怎么", "多少", "需要", "我们", "你们", "他们", "这个", "那个", "请问", "一下",
  // 客户在称呼业务员，不是知识点：不排掉的话缺口榜会排出一堆「kevin」
  "kevin", "sir", "madam", "mr", "mrs", "ms", "bro", "brother", "friend", "colleague", "manager", "engineer",
  "sales", "team", "guys", "morning", "evening", "afternoon", "message", "email", "mail", "call", "today",
  "tomorrow", "weekend", "again", "already", "still", "really", "maybe", "perhaps", "sure", "okay", "yeah"
]);

function pickTrainedFacts(facts: TrainedFact[], text: string, limit: number): KbHit[] {
  const tokens = Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[\s,.;:!?/\\()[\]{}"'，。；：！？、]+/)
        .filter((w) => w.length >= 2 && !KB_STOPWORDS.has(w))
    )
  ).slice(0, 24);
  if (!tokens.length) return [];
  // 型号类 token（含数字且带字母，如 im2000 / rf5000 / uni900a3）是强信号，必须压过普通词
  const isModel = (t: string) => /\d/.test(t) && /[a-z]/.test(t);
  const scored = facts
    .map((fact) => {
      const hay = `${fact.q} ${fact.a} ${fact.tags}`.toLowerCase();
      let score = 0;
      let modelHit = 0;
      for (const token of tokens) {
        if (!hay.includes(token)) continue;
        if (isModel(token)) {
          score += 12;
          modelHit += 1;
        } else if (token.length >= 4) score += 3;
        else score += 1;
      }
      return { fact, score, modelHit };
    })
    // 至少一个实义命中：纯短词拼出来的分数不算，避免把 "the" 之类的残渣捞进来
    .filter((row) => row.score >= 3)
    .sort((a, b) => (b.modelHit - a.modelHit) || (b.score - a.score));
  const seen = new Set<string>();
  const hits: KbHit[] = [];
  for (const { fact, score } of scored) {
    // 同一型号的问答往往连成一片，按答案去重，免得 5 条事实都在讲同一句
    const key = fact.a.slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      title: fact.q || "产品资料",
      snippet: fact.a.replace(/\s+/g, " ").slice(0, 280),
      score,
      kbName: fact.kbName,
      kind: fact.kind
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

async function matchKnowledgeFor(user: SessionUser, query: string, limit = 5): Promise<KbHit[]> {
  const assets = matchKnowledge(query, 3);
  const trained = pickTrainedFacts(await trainedFacts(user), query, limit);
  return [...trained, ...assets].sort((a, b) => b.score - a.score).slice(0, limit);
}

/* -------------------------------------------------------------- 知识库推荐 */

/**
 * 「知识库推荐」要回答两个问题，缺一个就没用：
 *   1. 这条消息该引用哪几条库内资料 —— 要带原因（命中了哪个型号/哪句话），不是丢一个分数；
 *   2. 客户问到的东西库里到底有没有 —— 没有就明说，让业务员去补训练，而不是让模型硬编。
 *
 * 这里只读不写：推荐给人看，补库是「知识库训练」那边的事。
 */
export interface KbRecommendation {
  title: string;
  snippet: string;
  score: number;
  /** qa=问答 / snippet=原文片段 / policy=商务口径 / asset=知识资产 */
  kind: string;
  kbName: string;
  /** 命中的词或型号，界面直接显示成小标签 */
  matched: string[];
}

export interface KbCoverage {
  level: "good" | "thin" | "none";
  /** 从客户原话里提出来的实义信号（型号在前） */
  signals: string[];
  covered: string[];
  missing: string[];
  /** 客户点了名、但库里一条都没有的型号：这种必须明说，别拿同品类的参数硬套 */
  unmatchedModels: string[];
  note: string;
}

export interface KbRecommendationResult {
  customerId: string;
  customerName: string;
  inboundText: string;
  matches: KbRecommendation[];
  coverage: KbCoverage;
  /** 当前账号启用的库里一共多少条可用事实：推荐为空时，能分清「没命中」还是「库是空的」 */
  librarySize: number;
}

/** 型号写法：im2000b / rf5000 / uni900a3 / tr700-d0g / tvb-5。字母在前，避免把 12-16% 当型号。 */
const MODEL_PATTERN = /(?<![a-z0-9])[a-z]{1,8}-?\d{1,4}[a-z0-9-]{0,4}(?![a-z0-9])/g;

/** 地址/编号里长得很像型号的东西（Plot A-26、Street-2、No-12、P.O 12345）。 */
const ADDRESS_CONTEXT = /(plot|street|st\.|road|rd\.|no\.|p\.?\s?o\.?\s?box|p\.o|block|unit|flat|floor|room|building|tower|zone|lot|apt|suite|door|section|avenue|ave\.|villa|shop|warehouse|bay|gate|port|km|post)\s*$/i;
const NOT_MODEL_WORDS = new Set([
  "street", "plot", "road", "floor", "room", "box", "unit", "block", "lot", "zone", "apt", "suite", "dock",
  "gate", "section", "avenue", "villa", "shop", "port", "hall", "bay", "area", "phase", "item", "ref", "order",
  "invoice", "po", "no", "tel", "fax", "ext", "qty", "pcs", "kg", "ton", "mt", "mm", "cm", "km", "hour", "day",
  "week", "month", "year", "mail", "e-mail", "email", "www", "http", "https", "whatsapp", "mobile", "phone",
  // 防护/认证等级写成 IP67 / ISO9001 / CE 也长得像型号，但它们不是产品型号
  "ip", "iso", "ul", "ce", "en", "iec", "ansi", "gb", "jb", "din", "atex", "rohs", "emc", "fcc", "sgs"
]);

/**
 * 这个 token 像不像产品型号。
 *
 * 最早只按「字母+数字」判断，结果缺口榜第一条是 `a-26`（客户地址 Plot A-26），
 * 拿这个去指导补训练等于白干。这里按四条否决：数字位数、单个字母开头的短编号、
 * 前面紧挨着地址词、本身就是常用词。
 */
export function looksLikeModel(token: string, lower: string, index: number): boolean {
  const letters = (token.match(/[a-z]/g) || []).length;
  const digits = (token.match(/\d/g) || []).length;
  if (!letters || digits < 1 || digits > 4) return false;
  if (letters === 1 && digits < 3) return false;
  if (digits === 1 && letters >= 4) return false;
  const head = (token.match(/^[a-z]+/) || [""])[0];
  if (NOT_MODEL_WORDS.has(head)) return false;
  return !ADDRESS_CONTEXT.test(lower.slice(Math.max(0, index - 18), index));
}

const PLACEHOLDER_PATTERN = /^\[(图片|视频|语音|文件|音频|PDF|照片|image|video|audio|document|sticker)\]/i;

/** 客户只发了一张图 / 一个表情，不能当正文去检索。 */
export function isPlaceholderMessage(text: string): boolean {
  return PLACEHOLDER_PATTERN.test(String(text || "").trim());
}

/**
 * 会话上下文：最近几条客户消息拼起来。
 *
 * 只看最后一条会误判 —— 客户常把话拆成「Flakes」「Like baby food」「0.5% accuracy」好几条，
 * 最后一条可能只是回答上一个问题。推荐要按「这一轮他在问什么」来给。
 */
export function inboundContext(msgs: WhatsAppMessage[], turns = 4): string {
  const inbounds = msgs
    .filter((m) => m.direction === "inbound" && String(m.content || "").trim())
    .filter((m) => !isPlaceholderMessage(String(m.contentTranslated || m.content || "")))
    .slice(-turns);
  return inbounds
    .map((m) => String(m.contentTranslated || m.content || "").trim().slice(0, 240))
    .join(" \n ");
}

/** 客户库里混着诈骗/系统通知类消息（「您的账户异地登录」），它们不含产品信息，不能算知识缺口。 */
export function looksLikeSpam(text: string): boolean {
  // 诈骗消息的固定套路：拿「帐号/账号」说事 + 要你点链接验证/申诉。
  // 只数关键词会漏：真实样本写的是「帐号」（不是账号）、「安全中心提示」（不是安全提示），
  // 所以先做异体字归一，再要求「账号 + 一个动作词」同时出现。
  const normalized = String(text || "").replace(/帐/g, "账");
  const account = /(账号|账户|社交功能|WhatsApp\s*(账户|安全|验证))/i.test(normalized);
  const action = /(验证|申诉|解封|冻结|解冻|永久封|封禁|高风险|异常|违规|点击|链接|泄露|重置密码)/.test(normalized);
  if (account && action) return true;
  const hits = normalized.match(/(账户|账号|登录|隐私|验证码|中奖|点击|冻结|解冻|异常行为|重置密码|安全提示)/g);
  return Boolean(hits && hits.length >= 2);
}

/**
 * 收尾致谢：客户只回了 ok / thanks / 谢谢，没有问任何问题。
 *
 * 为什么单独判：这类消息回一句「好的」没价值，回一串追问更像机器人。
 * 但必须排除「ok, but what is the price」这种带着问题的 ok，否则会把真需求一起丢掉。
 */
export function isClosingMessage(text: string): boolean {
  const raw = String(text || "").trim();
  if (!raw || raw.length > 30) return false;
  if (/[?¿?]|\b(price|quote|quotation|cost|how|what|when|where|which|why|spec|moq|lead time|delivery|discount)\b|报价|价格|多少|怎么|什么|能不能/i.test(raw)) {
    return false;
  }
  return /^(ok|okay|okie|alright|all right|noted|got it|received|sure|great|perfect|fine|nice|good|thanks|thank you|thx|ty|see you)\b|^(好的|好|行|可以|收到|谢谢|多谢|嗯|ok)/i.test(raw);
}

export function extractSignals(text: string): { models: string[]; words: string[] } {
  const lower = String(text || "").toLowerCase();
  const models = Array.from(lower.matchAll(MODEL_PATTERN))
    .filter((m) => looksLikeModel(m[0], lower, m.index || 0))
    .map((m) => m[0].replace(/\s+/g, ""))
    .filter((m, i, arr) => arr.indexOf(m) === i)
    .slice(0, 6);
  const words = Array.from(new Set(lower.split(/[^a-z0-9\u4e00-\u9fa5]+/)))
    .filter((w) => w.length >= 4 && !KB_STOPWORDS.has(w) && !/\d/.test(w))
    .slice(0, 10);
  return { models, words };
}

/**
 * 词权重：越少见的词越能说明「这条资料就是这个问题的答案」。
 *
 * 直接按长度给分时，`accuracy`/`range` 这种到处都有的词会把 TR700 的参数页
 * 顶到 IM2000 问询的最前面；`corn`/`flakes` 这种少见词反而沉底。
 * 这里按「在多少条事实里出现过」反着给分：df 越大，权重越低。
 */
function wordWeights(facts: TrainedFact[], words: string[]): Map<string, number> {
  const total = Math.max(1, facts.length);
  const weights = new Map<string, number>();
  for (const word of words) {
    let df = 0;
    for (const fact of facts) {
      if (`${fact.q} ${fact.a} ${fact.tags}`.toLowerCase().includes(word)) df += 1;
    }
    const rarity = 1 - Math.min(1, df / total);
    weights.set(word, rarity > 0.98 ? 6 : rarity > 0.95 ? 5 : rarity > 0.8 ? 4 : rarity > 0.4 ? 3 : 2);
  }
  return weights;
}

function scoreTrainedFact(
  fact: TrainedFact,
  models: string[],
  words: string[],
  weights: Map<string, number>
): { score: number; matched: string[] } {
  const hay = `${fact.q} ${fact.a} ${fact.tags}`.toLowerCase();
  const matched: string[] = [];
  let score = 0;
  for (const model of models) {
    if (hay.includes(model)) {
      score += 12;
      matched.push(model);
      continue;
    }
    // 同系列型号：客户问 IM2000B，库里只有 IM2000。给一半多的分并标成「系列」，
    // 让它排在同品类的其它型号前面 —— 但不能当成同一个型号，所以分数低于精确命中。
    const family = model.replace(/[a-z]{1,2}$/, "");
    if (family.length >= 4 && family !== model && hay.includes(family)) {
      score += 8;
      matched.push(`${family}（系列）`);
    }
  }
  for (const word of words) {
    if (!hay.includes(word)) continue;
    score += weights.get(word) || 3;
    // 型号已经把这条顶起来了，就别再挂一堆虚词当理由
    if (matched.length < 4) matched.push(word);
  }
  return { score, matched };
}

/**
 * 按客户原话推荐库内资料。
 *
 * 与出稿用的 matchKnowledgeFor 分开：那边要「够用就好」（5 条进提示词），
 * 这边要「看得懂」（每条带来源、带命中理由、带去重后的完整答案）。
 */
export async function recommendKnowledge(
  user: SessionUser,
  text: string,
  limit = 6
): Promise<{ matches: KbRecommendation[]; coverage: KbCoverage; librarySize: number }> {
  const facts = await trainedFacts(user);
  const { models, words } = extractSignals(text);
  const store = getStore();
  const assetHays = (store.knowledgeAssets || []).map((asset) => {
    const rec = asset as unknown as Record<string, unknown>;
    const body = String(rec.summary || rec.content || rec.body || rec.notes || rec.salesUsageGuide || rec.productAdvantages || "");
    return { title: String(asset.title || "知识库资料"), body, hay: `${asset.title || ""} ${(asset.tags || []).join(" ")} ${body}`.toLowerCase() };
  });

  const weights = wordWeights(facts, words);
  const scored = facts
    .map((fact) => ({ fact, ...scoreTrainedFact(fact, models, words, weights) }))
    .filter((row) => row.score >= 3)
    .sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const matches: KbRecommendation[] = [];
  for (const { fact, score, matched } of scored) {
    const key = fact.a.replace(/\s+/g, " ").slice(0, 100);
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({
      title: fact.q || fact.a.slice(0, 40),
      snippet: fact.a.replace(/\s+/g, " ").slice(0, 400),
      score,
      kind: fact.kind,
      kbName: fact.kbName,
      matched
    });
    if (matches.length >= limit) break;
  }

  // 知识资产（报价模板、CE 话术这类）也一并推荐，排在训练条目后面
  for (const asset of assetHays) {
    if (matches.length >= limit) break;
    const matched = [...models, ...words].filter((token) => asset.hay.includes(token));
    if (!matched.length) continue;
    matches.push({
      title: asset.title,
      snippet: asset.body.replace(/\s+/g, " ").slice(0, 300),
      score: matched.reduce((sum, token) => sum + (models.includes(token) ? 12 : 3), 0),
      kind: "asset",
      kbName: "知识资产",
      matched
    });
  }

  const signals = [...models, ...words];
  const covered: string[] = [];
  const missing: string[] = [];
  for (const signal of signals) {
    const inFacts = facts.some((fact) => `${fact.q} ${fact.a} ${fact.tags}`.toLowerCase().includes(signal));
    const inAssets = assetHays.some((asset) => asset.hay.includes(signal));
    if (inFacts || inAssets) covered.push(signal);
    else missing.push(signal);
  }

  const unmatchedModels = models.filter((model) => !facts.some((fact) => `${fact.q} ${fact.a} ${fact.tags}`.toLowerCase().includes(model)));
  const level: KbCoverage["level"] = !matches.length ? "none" : missing.length ? "thin" : "good";
  const missingText = missing.slice(0, 4).join("、");
  const note = unmatchedModels.length
    ? `客户点名的 ${unmatchedModels.join("、")} 库里没有 —— 下面这些是同品类资料，只能参考，参数不许套用`
    : level === "good"
      ? `命中 ${matches.length} 条，客户问到的点库里都有出处`
      : level === "thin"
        ? `命中 ${matches.length} 条，但「${missingText}」在库里找不到 —— 回复时不许编，让客户等一下或转人工`
        : facts.length
          ? `库里 ${facts.length} 条事实，没有一条对得上「${missingText || "这句话"}」 —— 建议按这条缺口补训练`
          : "当前账号启用的知识库是空的，Bot 只能反问，建议先训练产品资料";

  return { matches, coverage: { level, signals, covered, missing, unmatchedModels, note }, librarySize: facts.length };
}

export interface KbGapItem {
  signal: string;
  kind: "model" | "topic";
  count: number;
  customerName: string;
  sample: string;
}

export interface KbGapReport {
  items: KbGapItem[];
  scanned: number;
  windowDays: number;
  librarySize: number;
  note: string;
}

const KB_GAP_CACHE = new Map<string, { at: number; report: KbGapReport }>();
const KB_GAP_TTL = 5 * 60_000;

/**
 * 知识缺口榜：最近 30 天客户问到、但库里没有的型号/话题，按出现次数排。
 *
 * 这是「该补什么」的唯一依据 —— 不靠猜哪个型号缺，只看客户实际问过什么而库里答不上来。
 */
export async function knowledgeGapReport(user: SessionUser, limit = 8): Promise<KbGapReport> {
  const cached = KB_GAP_CACHE.get(user.id);
  if (cached && Date.now() - cached.at < KB_GAP_TTL) return cached.report;

  const facts = await trainedFacts(user);
  const store = getStore();
  const clock = messageClock(store.whatsappMessages);
  const windowDays = 30;
  const cutoff = clock.nowMs - windowDays * 24 * 3600 * 1000;
  const customerName = new Map(store.customers.map((c) => [c.id, c.company || c.contact || c.whatsapp || c.id]));

  const tally = new Map<string, KbGapItem>();
  const factHays = facts.map((fact) => `${fact.q} ${fact.a} ${fact.tags}`.toLowerCase());
  const covered = (signal: string) => factHays.some((hay) => hay.includes(signal));

  // 按「客户」聚合，不是按「单条消息」：一个型号可能出现在他第三句话里，
  // 逐条扫会把「Flakes」「ok」这种碎片也算成缺口，看着像噪音。
  const byCustomer = new Map<string, WhatsAppMessage[]>();
  for (const message of store.whatsappMessages) {
    if (message.direction !== "inbound") continue;
    if (Date.parse(message.createdAt || "") < cutoff) continue;
    const body = String(message.contentTranslated || message.content || "").trim();
    if (!body) continue;
    if (looksLikeSpam(body)) continue;
    const list = byCustomer.get(message.customerId) || [];
    list.push(message);
    byCustomer.set(message.customerId, list);
  }

  let scanned = 0;
  for (const [customerId, list] of byCustomer) {
    const msgs = list.sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
    const context = inboundContext(msgs, 3);
    if (!context) continue;
    scanned += 1;
    const { models, words } = extractSignals(context);
    const bump = (signal: string, kind: KbGapItem["kind"]) => {
      if (covered(signal)) return;
      const prev = tally.get(signal);
      if (prev) prev.count += 1;
      else tally.set(signal, { signal, kind, count: 1, customerName: customerName.get(customerId) || "", sample: context.slice(0, 120) });
    };
    for (const model of models) bump(model, "model");
    // 话题只看长词，否则 kind / size / belt 这类会排在型号前面，看着像噪音
    for (const word of words.filter((w) => w.length >= 6).slice(0, 4)) bump(word, "topic");
  }

  const items = [...tally.values()]
    // 只被一个客户提过一次的话题，多半是口音/拼写造成的碎片，不上榜；型号不受这个限制
    .filter((item) => item.kind === "model" || item.count >= 2)
    // 型号缺口比话题缺口的优先级高：型号决定「能不能接这一单」
    .sort((a, b) => (b.kind === "model" ? 1 : 0) - (a.kind === "model" ? 1 : 0) || b.count - a.count)
    .slice(0, limit);
  const report: KbGapReport = {
    items,
    scanned,
    windowDays,
    librarySize: facts.length,
    note: items.length
      ? `最近 ${windowDays} 天 ${scanned} 个客户的对话里，有 ${items.length} 个点库里答不上来`
      : `最近 ${windowDays} 天 ${scanned} 个客户的对话里没有发现知识缺口`
  };
  KB_GAP_CACHE.set(user.id, { at: Date.now(), report });
  return report;
}

/** 给「一条具体的客户消息」出推荐：接口与界面都用它，保证两边看到的是同一份东西。 */
export async function knowledgeRecommendationForCustomer(
  user: SessionUser,
  customerId: string,
  limit = 6
): Promise<KbRecommendationResult | null> {
  const store = getStore();
  const customer = store.customers.find((c) => c.id === customerId);
  if (!customer || !canAccessCustomer(user, customer)) return null;
  const msgs = store.whatsappMessages
    .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
    .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
  const last = [...msgs].reverse().find((m) => m.direction === "inbound");
  if (!last) return null;
  const inboundText = String(last.contentTranslated || last.content || "").trim();
  // 检索用最近几条客户消息：客户把一句话拆成好几条发是常态
  const context = inboundContext(msgs) || inboundText;
  const result = await recommendKnowledge(user, context, limit);
  return {
    customerId: customer.id,
    customerName: customer.company || customer.contact || customer.whatsapp || customer.id,
    inboundText: inboundText.slice(0, 300),
    ...result
  };
}

/* ------------------------------------------------------------------ 判定 */

function currentHour(settings: AutoReplySettings, now = new Date()): number {
  try {
    const h = Number(
      new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: settings.timezone || "Asia/Shanghai" })
        .formatToParts(now)
        .find((p) => p.type === "hour")?.value
    );
    if (Number.isFinite(h)) return h;
  } catch {
    // 时区名写错就用本机时间，不要因为一个拼写把自动回复整个关掉
  }
  return now.getHours();
}

function inActiveHours(settings: AutoReplySettings, now = new Date()): boolean {
  const hour = currentHour(settings, now);
  if (settings.activeHoursStart === settings.activeHoursEnd) return true;
  if (settings.activeHoursStart < settings.activeHoursEnd) return hour >= settings.activeHoursStart && hour < settings.activeHoursEnd;
  // 跨午夜窗口，例如 22 → 6
  return hour >= settings.activeHoursStart || hour < settings.activeHoursEnd;
}

const PRICE_PATTERN = /(价格|报价|多少钱|单价|折扣|便宜|最低价|price|quote|quotation|discount|cost|how much|usd|\$\s?\d|€\s?\d)/i;

function findEscalation(text: string, settings: AutoReplySettings): string {
  const hay = text.toLowerCase();
  const keyword = settings.escalateKeywords.find((k) => k && hay.includes(k.toLowerCase()));
  if (keyword) return `命中转人工关键词「${keyword}」`;
  if (settings.escalatePrice && PRICE_PATTERN.test(text)) return "客户在问价格/折扣，按规则转人工";
  return "";
}

async function sentTodayCount(userId: string): Promise<number> {
  const today = new Date().toISOString().slice(0, 10);
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(userId), []);
  return rows.filter((r) => r.status === "sent" && String(r.at || "").slice(0, 10) === today).length;
}

async function lastReplyAt(userId: string, customerId: string): Promise<number> {
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(userId), []);
  const hit = rows.find((r) => r.customerId === customerId && r.status === "sent");
  return hit ? Date.parse(hit.at || "") || 0 : 0;
}

/* ------------------------------------------------------------------ 生成 */

interface DraftResponse {
  reply: string;
  language: string;
  confidence: number;
  needsHuman: boolean;
  reasonForHuman: string;
}

/** 客户这段对话大概是什么语言：决定该用什么语言回，以及要不要提醒模型别写长句。 */
export function guessLanguage(text: string): string {
  // [图片] / [文件] / [视频] 这类占位符带汉字，直接判会把英文客户判成中文
  const cleaned = String(text || "").replace(/\[[^\]]{0,20}\]/g, " ").trim();
  if (!cleaned) return "英语（或客户上一句用的语言）";
  if (/[\u0400-\u04ff]/.test(cleaned)) return "俄语";
  // 葡语和西语共用 medidor / umidade 这类词，必须用各自独有的词分开：
  // 「medidor em linha」只有 em linha 是葡语，按西语判会让巴西客户收到西语回复。
  if (/[ãõç]|ção|não|você|em linha|umidade|preço|orçamento|obrigad/i.test(cleaned)) return "葡萄牙语";
  if (/[ñ¿¡]|gracias|precio|medidor|humedad|en línea|cotización/i.test(cleaned)) return "西班牙语";
  if (/[\u4e00-\u9fa5]/.test(cleaned)) return "中文";
  return "英语（或客户上一句用的语言）";
}

/**
 * 出稿提示词：整个交给 kevinsale —— 风格卡 + 本轮技巧 + 他真发过的句子 + 事实边界。
 * 这里不再自己编一套「AI 销售助理」的口吻，那种口吻正好是他说过「不像我」的东西。
 */
function buildPrompt(input: {
  customer: Customer;
  settings: AutoReplySettings;
  history: WhatsAppMessage[];
  kb: KbHit[];
  inboundText: string;
  /** 最近几条入站拼起来的上下文：判断语言、意图、检索都用它，不用最后一条碎片 */
  contextText?: string;
}): { prompt: string; intents: string[] } {
  const { customer, history, kb, inboundText } = input;
  const contextText = input.contextText || inboundText;
  return buildKevinsalePrompt({
    customerName: customer.company || customer.contact || customer.whatsapp || "客户",
    country: customer.country || "未知国家",
    language: guessLanguage(contextText),
    history: history.map((m) => ({
      direction: m.direction,
      text: String(m.contentTranslated || m.content || "")
    })),
    kb: kb.map((k) => ({ title: k.title, snippet: k.snippet })),
    inboundText: contextText,
    maxChars: input.settings.maxChars,
    signature: input.settings.signature
  });
}

export class AutoReplyUnavailableError extends Error {
  readonly code = "AI_UNAVAILABLE";
  readonly detail: string;
  constructor(message: string, detail = "") {
    super(message);
    this.name = "AutoReplyUnavailableError";
    this.detail = detail;
  }
}

interface ComposeResult {
  draft: DraftResponse;
  model: string;
  verdict: StyleVerdict | null;
  intents: string[];
  /** 事实红线命中项（error 级由调用方停发） */
  facts: FactViolation[];
  /** 第二版仍然不合格时，这里记着第一版的分数，便于对比 */
  firstScore?: number;
}

/**
 * 出稿 + 自检 + 打回重写一次。
 *
 * 两套检查，处置不同：
 *   风格（hardFail / 分数低）→ 像不像他；
 *   事实（报价 / 交期 / 编造型号 / 越权承诺）→ 对不对。
 * 任何一套有 error 级问题都先重写一次；第二版仍 error 就交回调用方停发。
 * 只是分数低 → 交回调用方落草稿。
 * 永不返回「模板兜底文本」。
 */
async function composeReply(
  userId: string,
  settings: AutoReplySettings,
  input: { customer: Customer; history: WhatsAppMessage[]; kb: KbHit[]; inboundText: string; contextText?: string; knownModels: string[] }
): Promise<ComposeResult> {
  const candidates = modelCandidates(userId, settings.model);
  if (!candidates.length) {
    throw new AutoReplyUnavailableError("没有可用的 AI 模型，未发送任何回复", "到「AI 模型配置」启用一个带 apiKey 的模型");
  }
  const built = buildPrompt({ ...input, settings });
  const failures: string[] = [];
  let lastRaw = "";
  let firstScore: number | undefined;

  for (const config of candidates) {
    let repair = "";
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const answer = await callAiModelResilient(config, built.prompt + repair, 8_000, 90_000, 700);
        lastRaw = answer.content;
        const raw = extractJsonObject(answer.content) as Record<string, unknown>;
        const reply = String(raw?.reply || "").trim();
        if (!reply) throw new Error("模型没写出正文");
        const draft: DraftResponse = {
          reply,
          language: String(raw?.language || "auto").slice(0, 16),
          confidence: Number(raw?.confidence ?? 0.7),
          needsHuman: Boolean(raw?.needsHuman),
          reasonForHuman: String(raw?.reasonForHuman || "").slice(0, 200)
        };
        const facts = lintFactBoundaries(reply, { knownModels: input.knownModels });
        const factBlocking = facts.some((f) => f.level === "error");
        if (!settings.styleGuard) {
          if (factBlocking && attempt === 1) {
            repair = "\n\n" + factRepairNote(facts);
            continue;
          }
          return { draft, model: answer.model || config.model, verdict: null, intents: built.intents, facts };
        }
        const verdict = lintKevinsaleReply(reply);
        const tooLow = verdict.score < settings.minStyleScore;
        if ((verdict.hardFail || tooLow || factBlocking) && attempt === 1) {
          firstScore = verdict.score;
          repair = "\n\n" + [
            verdict.hardFail || tooLow ? styleRepairNote(verdict) : "",
            factBlocking ? factRepairNote(facts) : ""
          ].filter(Boolean).join("\n\n");
          continue;
        }
        return { draft, model: answer.model || config.model, verdict, intents: built.intents, facts, firstScore };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        failures.push(`${config.name || config.model}${attempt === 2 ? "（重试后仍失败）" : ""}：${msg}`);
      }
    }
  }
  throw new AutoReplyUnavailableError(
    "所有模型都没写出可用回复，已停止（没有用模板顶替）",
    `${failures.join("\n")}${lastRaw ? `\n模型原文：${lastRaw.slice(0, 400)}` : ""}`
  );
}

/* ------------------------------------------------------------------ 发送 */

async function sendReply(user: SessionUser, customer: Customer, text: string): Promise<{ ok: boolean; waMessageId: string; detail: string }> {
  const binding = await loadBinding(user.id);
  if (binding.mode !== "web-scan" || !binding.clientId) return { ok: false, waMessageId: "", detail: "没有扫码绑定 WhatsApp Web" };
  const live = whatsappWebManager.getClientStatus(binding.clientId);
  if (live !== "connected") return { ok: false, waMessageId: "", detail: `WhatsApp 当前状态：${live || "未连接"}` };
  const target = customer.whatsapp || customer.phone || "";
  if (!target) return { ok: false, waMessageId: "", detail: "该客户没有 WhatsApp 号码" };
  try {
    whatsappWebManager.touchActivity(binding.clientId);
    // 他是一条一句发出去的，不是一整段。这里按换行拆成多条气泡，中间留 0.7–1.6 秒，
    // 免得四条消息在同一毫秒落地、一眼就是机器发的。
    const bubbles = splitBubbles(text);
    if (!bubbles.length) return { ok: false, waMessageId: "", detail: "回复正文为空" };
    const store = getStore();
    const sentIds: string[] = [];
    for (const [index, bubble] of bubbles.entries()) {
      const sent = await whatsappWebManager.sendMessage(binding.clientId, target, bubble);
      if (!sent.ok) {
        return {
          ok: false,
          waMessageId: sentIds.join(","),
          detail: bubbles.length > 1 ? `第 ${index + 1}/${bubbles.length} 条发送失败` : "WhatsApp 发送失败"
        };
      }
      sentIds.push(sent.waMessageId || "");
      const now = new Date().toISOString();
      store.whatsappMessages.push({
        id: `wam_${Date.now()}_${randomBytes(3).toString("hex")}`,
        customerId: customer.id,
        direction: "outbound",
        content: bubble,
        contentTranslated: "",
        mediaUrl: "",
        status: "sent",
        waMessageId: sent.waMessageId || "",
        createdAt: now
      });
      if (index < bubbles.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 700 + Math.floor(Math.random() * 900)));
      }
    }
    const bindingRow = store.whatsappBindings.find((b) => b.customerId === customer.id);
    if (bindingRow) {
      bindingRow.unreadCount = 0;
      bindingRow.lastMessageAt = new Date().toISOString();
    }
    await store.persist();
    return { ok: true, waMessageId: sentIds.join(","), detail: bubbles.length > 1 ? `已发送 ${bubbles.length} 条` : "已发送" };
  } catch (error) {
    return { ok: false, waMessageId: "", detail: error instanceof Error ? error.message : String(error) };
  }
}

/* ------------------------------------------------------------------ 主流程 */

export interface EvaluateOptions {
  /** 手动触发（界面点「现在处理一次」）：忽略总开关与活跃时段，但仍守价格/投诉闸与去重 */
  manual?: boolean;
  /** 只生成草稿不发送（界面「预览它会怎么回」） */
  draftOnly?: boolean;
}

export async function evaluateCustomer(user: SessionUser, customerId: string, options: EvaluateOptions = {}): Promise<AutoReplyEntry | null> {
  const store = getStore();
  const customer = store.customers.find((c) => c.id === customerId);
  if (!customer) return null;
  const settings = await loadAutoReplySettings(user.id);
  if (!settings.enabled && !options.manual) return null;

  const msgs = store.whatsappMessages
    .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
    .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
  const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
  if (!lastInbound) return null;
  const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
  if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) return null;

  // 同一条客户消息只处理一次：巡检 / 重连 / 刷新页面都不会重复回
  // 手动触发时必须能"再试一次"：业务员点的是这一条，重复处理是他的明确意图
  const logged = await readJsonSetting<AutoReplyEntry[]>(logKey(user.id), []);
  if (!options.manual && lastInbound.waMessageId && logged.some((row) => row.inboundMessageId === lastInbound.waMessageId)) return null;

  const inboundText = String(lastInbound.contentTranslated || lastInbound.content || "").trim();
  const now = Date.now();
  const base: AutoReplyEntry = {
    id: `ar_${now}_${randomBytes(3).toString("hex")}`,
    customerId: customer.id,
    customerName: customer.company || customer.contact || customer.whatsapp || customer.id,
    inboundMessageId: lastInbound.waMessageId || lastInbound.id,
    inboundText: inboundText.slice(0, 300),
    replyText: "",
    status: "skipped",
    reason: "",
    model: "",
    confidence: 0,
    latencyMs: 0,
    waMessageId: "",
    at: new Date().toISOString()
  };
  // 转人工的会话不出稿，也要记下意图：否则「客户为什么被转走」只能靠原文猜
  base.intents = detectIntents(inboundText);

  const reject = async (reason: string) => {
    await appendEntry(user.id, { ...base, status: "skipped", reason });
    return null;
  };

  if (!inboundText) return reject("客户只发了附件，没有文字，留给人工");
  // 诈骗/系统通知（WhatsApp 安全中心、异地登录、账号冻结）不是客户诉求，
  // 回一句反而是帮骗子确认号码活着。这类整条跳过，不占模型额度。
  if (looksLikeSpam(inboundText)) return reject("疑似诈骗/系统通知，不回复");
  // 客户只回一句 ok / thanks / 谢谢：这是收尾，不是提问。再追一串问题很像机器人。
  if (isClosingMessage(inboundText)) return reject("客户只是收尾致谢，不追问");
  if (!options.manual && !inActiveHours(settings)) return reject(`不在活跃时段（${settings.activeHoursStart}:00–${settings.activeHoursEnd}:00）`);
  if (!options.manual && (await sentTodayCount(user.id)) >= settings.dailyLimit) return reject(`已达今日自动回复上限 ${settings.dailyLimit} 条`);
  if (!options.manual && settings.minIntervalMinutes > 0) {
    const last = await lastReplyAt(user.id, customer.id);
    if (last && now - last < settings.minIntervalMinutes * 60_000) {
      return reject(`距上次自动回复不足 ${settings.minIntervalMinutes} 分钟`);
    }
  }

  const escalation = findEscalation(inboundText, settings);
  const intelligence = autoReplyIntelligence(user.id);
  if (!intelligence.ready && !escalation) {
    // 智能不可用：除非这条本来就要转人工，否则整次停下，不发、不编
    await appendEntry(user.id, { ...base, status: "stopped", reason: intelligence.detail });
    return null;
  }

  // 判断依据是「这一段对话在谈什么」，不是最后一条碎片：客户常把话拆成好几条，
  // 最后一条可能只是「Flakes」或一张图。语言、意图、检索都用拼起来的上下文。
  const contextText = inboundContext(msgs.slice(-6)) || inboundText;
  const kb = await matchKnowledgeFor(user, contextText, 5);
  // 记录引用来源：「它凭什么这么回」要能查到具体条目，不能只写一句「用了知识库」
  base.kbUsed = kb.map((hit) => ({ title: hit.title.slice(0, 80), kbName: hit.kbName || "", score: hit.score }));
  if (kb.length) {
    console.log(`[auto-reply] 知识库命中 ${kb.length} 条：${kb.map((k) => k.title.slice(0, 40)).join(" / ")}`);
  } else {
    console.log(`[auto-reply] 知识库未命中，客户原文：${inboundText.slice(0, 60)}`);
  }
  const startedAt = Date.now();
  let draft: DraftResponse | null = null;
  let model = "";
  let verdict: StyleVerdict | null = null;
  let intents: string[] = [];
  let facts: FactViolation[] = [];
  let rewritten = false;
  // 草稿模式下，即使触发「转人工」（问价/合同/投诉），也要出一版稿：
  // 人工要的是「改一句就能发」，不是「从空白开始写」。真发（auto 模式）仍然不出。
  const draftEvenIfEscalated = Boolean(options.draftOnly) || settings.mode === "draft";
  if (!escalation || draftEvenIfEscalated) {
    try {
      // 型号白名单来自库内已发布条目：回复里出现库外型号就是编的
      const knownModels = await knownModelsFor(user);
      const composed = await composeReply(user.id, settings, { customer, history: msgs.slice(-6), kb, inboundText, contextText, knownModels });
      draft = composed.draft;
      model = composed.model;
      verdict = composed.verdict;
      intents = composed.intents;
      facts = composed.facts || [];
      rewritten = composed.firstScore !== undefined;
      if (verdict) {
        console.log(`[auto-reply] 风格自检 ${verdict.score} 分${rewritten ? `（首版 ${composed.firstScore}，已重写一次）` : ""} ${verdict.issues.map((i) => i.rule).join(",")}`);
      }
      if (facts.length) {
        console.log(`[auto-reply] 事实核对 ${facts.map((f) => `${f.rule}(${f.level})`).join(",")}`);
      }
      cooldownUntil.delete(user.id);
    } catch (error) {
      if (error instanceof AutoReplyUnavailableError) {
        cooldownUntil.set(user.id, Date.now() + COOLDOWN_MS);
        await appendEntry(user.id, { ...base, status: "stopped", reason: error.message, latencyMs: Date.now() - startedAt });
        return null;
      }
      throw error;
    }
  }

  const latencyMs = Date.now() - startedAt;
  const needsHuman = Boolean(escalation) || Boolean(draft?.needsHuman) || (draft ? draft.confidence < 0.5 : true);
  const reason =
    escalation ||
    (draft?.needsHuman ? `模型判断需人工：${draft.reasonForHuman || "涉及价格/合同/投诉"}` : "") ||
    (draft && draft.confidence < 0.5 ? `模型置信度低（${draft.confidence.toFixed(2)}）` : "");

  if (!draft) {
    // 转人工：不生成稿、不发送，记录原因让业务员自己接
    await appendEntry(user.id, { ...base, status: "skipped", reason: reason || "转人工", latencyMs });
    return null;
  }

  const styleScore = verdict?.score;
  const styleIssues = verdict ? verdict.issues.slice(0, 6).map((i) => `${i.rule}：${i.message}`) : undefined;
  const styleLow = Boolean(settings.styleGuard && verdict && verdict.score < settings.minStyleScore);
  const styleBroken = Boolean(settings.styleGuard && verdict && verdict.hardFail);
  const factBlocking = facts.filter((f) => f.level === "error");
  const factWarn = facts.filter((f) => f.level === "warn");
  const factIssues = facts.length
    ? facts.map((f) => `${f.rule}：${f.message}${f.excerpt ? `（${f.excerpt}）` : ""}`)
    : undefined;

  // 事实红线：重写一次仍然报数字 / 编型号 / 越权承诺，就停发。这比"不像他"严重。
  if (factBlocking.length) {
    await appendEntry(user.id, {
      ...base,
      replyText: draft.reply,
      status: "stopped",
      reason: `事实红线 ${factBlocking.length} 条：${factBlocking.slice(0, 3).map((f) => f.message).join("；")}`,
      model,
      confidence: draft.confidence,
      latencyMs,
      styleScore,
      styleIssues,
      styleIntents: intents,
      intents,
      factIssues,
      styleRewritten: rewritten
    });
    return null;
  }

  // 硬性不像（模板腔 / 企业签名 / 分段长信）：不发也不冒充，整条记 stopped，让人看见
  if (styleBroken) {
    await appendEntry(user.id, {
      ...base,
      replyText: draft.reply,
      status: "stopped",
      reason: `风格自检不通过（${styleScore} 分）：${(styleIssues || []).slice(0, 3).join("；")}`,
      model,
      confidence: draft.confidence,
      latencyMs,
      styleScore,
      styleIssues,
      styleIntents: intents,
      intents,
      factIssues,
      styleRewritten: rewritten
    });
    return null;
  }

  if (needsHuman || styleLow || factWarn.length || settings.mode === "draft" || options.draftOnly) {
    return appendEntry(user.id, {
      ...base,
      replyText: draft.reply,
      status: "draft",
      reason: factWarn.length
        ? `事实核对提示 ${factWarn.length} 条，留人工确认：${factWarn.slice(0, 2).map((f) => f.message).join("；")}`
        : styleLow
          ? `风格分 ${styleScore} 低于下限 ${settings.minStyleScore}，不直接发，留人工`
          : needsHuman ? reason : "模式为「先出草稿待批」",
      model,
      confidence: draft.confidence,
      latencyMs,
      styleScore,
      styleIssues,
      styleIntents: intents,
      intents,
      factIssues,
      styleRewritten: rewritten
    });
  }

  const sent = await sendReply(user, customer, draft.reply);
  return appendEntry(user.id, {
    ...base,
    replyText: draft.reply,
    status: sent.ok ? "sent" : "failed",
    reason: sent.ok ? "" : sent.detail,
    model,
    confidence: draft.confidence,
    latencyMs,
    styleScore,
    styleIssues,
    styleIntents: intents,
    intents,
    factIssues,
    styleRewritten: rewritten,
    waMessageId: sent.waMessageId
  });
}

/** 人工批准草稿：从日志里取出来发出去 */
export async function sendAutoReplyDraft(user: SessionUser, entryId: string): Promise<{ ok: boolean; detail: string; entry?: AutoReplyEntry }> {
  const rows = await readJsonSetting<AutoReplyEntry[]>(logKey(user.id), []);
  const row = rows.find((r) => r.id === entryId);
  if (!row) return { ok: false, detail: "这条草稿不存在或已过期" };
  if (row.status !== "draft") return { ok: false, detail: "这条不是待发草稿" };
  const customer = getStore().customers.find((c) => c.id === row.customerId);
  if (!customer) return { ok: false, detail: "客户已被删除" };
  const sent = await sendReply(user, customer, row.replyText);
  const updated = await patchEntry(user.id, entryId, {
    status: sent.ok ? "sent" : "failed",
    reason: sent.ok ? "" : sent.detail,
    waMessageId: sent.waMessageId,
    at: new Date().toISOString()
  });
  return { ok: sent.ok, detail: sent.detail, entry: updated || undefined };
}

export async function dismissAutoReplyDraft(user: SessionUser, entryId: string): Promise<boolean> {
  const updated = await patchEntry(user.id, entryId, { status: "skipped", reason: "业务员放弃这条草稿" });
  return Boolean(updated);
}

/* ------------------------------------------------------------------ 调度 */

const pendingTimers = new Map<string, NodeJS.Timeout>();

/** 收到客户消息后调用：等 delaySeconds 再决定要不要替业务员回 */
export function scheduleAutoReply(user: SessionUser, customerId: string) {
  void (async () => {
    const settings = await loadAutoReplySettings(user.id);
    if (!settings.enabled) return;
    const key = `${user.id}:${customerId}`;
    const existing = pendingTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      pendingTimers.delete(key);
      void evaluateCustomer(user, customerId).catch((error) => {
        console.warn("[auto-reply] 定时回复失败:", error instanceof Error ? error.message : error);
      });
    }, Math.max(0, settings.delaySeconds) * 1000);
    timer.unref?.();
    pendingTimers.set(key, timer);
  })();
}

let sweeper: NodeJS.Timeout | null = null;

/**
 * 兜底巡检：进程重启 / 扫码重连 / 定时器丢了时，靠它把漏掉的客户补上。
 * 只处理「最近 6 小时内、客户发了消息且我方没回」的会话，避免上线后把陈年旧账全回一遍。
 */
export async function sweepAutoReply(): Promise<number> {
  const store = getStore();
  let handled = 0;
  const users = (store.users || []).slice(0, 50);
  for (const rawUser of users) {
    const user = rawUser as unknown as SessionUser;
    const settings = await loadAutoReplySettings(user.id);
    if (!settings.enabled) continue;
    if (!autoReplyIntelligence(user.id).ready) continue;
    // 消息时间基准见 messageClock：不能用 Date.now() 直接减 createdAt
    const clock = messageClock(store.whatsappMessages);
    for (const customer of store.customers.filter((c) => canAccessCustomer(user, c))) {
      // 按「检查过几个会话」计数：转人工/时段外的会话也要算进来，否则这轮会被它们占满
      if (handled >= 5) return handled;
      const msgs = store.whatsappMessages
        .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
        .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
      const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
      if (!lastInbound) continue;
      const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
      if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) continue;
      const ageMs = clock.nowMs - Date.parse(lastInbound.createdAt || "");
      if (!Number.isFinite(ageMs) || ageMs < settings.delaySeconds * 1000) continue;
      if (ageMs > 6 * 60 * 60 * 1000) continue;
      await evaluateCustomer(user, customer.id);
      handled += 1;
    }
  }
  return handled;
}

export function startAutoReplyWorker(intervalMs = 60_000) {
  if (sweeper) return;
  sweeper = setInterval(() => {
    void sweepAutoReply().catch((error) => {
      console.warn("[auto-reply] 巡检失败:", error instanceof Error ? error.message : error);
    });
  }, intervalMs);
  sweeper.unref?.();
}

/* ------------------------------------------------------------------ 告警 */

/**
 * 告警的原则：**能自己判断的就实时算，不靠定时器**。
 * 每次读 state / alerts 都把当前故障算一遍，再和上一次的留痕合并——
 * 这样进程重启、通道半夜断线、模型冷却，页面一打开就知道，不会「看起来一切正常」。
 */
export interface AutoReplyAlert {
  id: string;
  kind: "channel" | "model" | "pending" | "stopped" | "draft";
  level: "error" | "warn";
  title: string;
  detail: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt?: string;
}

const alertsKey = (userId: string) => `auto.reply.alerts:${userId}`;
const ALERT_KEEP = 40;

/** 等回复的会话：客户最后一条是入站、我方之后没发过、且在 6 小时内 */
function waitingConversations(user: SessionUser): Array<{ customer: Customer; ageMs: number; text: string }> {
  const store = getStore();
  const clock = messageClock(store.whatsappMessages);
  const out: Array<{ customer: Customer; ageMs: number; text: string }> = [];
  for (const customer of store.customers) {
    if (!canAccessCustomer(user, customer)) continue;
    const msgs = store.whatsappMessages
      .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
      .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
    const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
    if (!lastInbound) continue;
    const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
    if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) continue;
    const ageMs = clock.nowMs - Date.parse(lastInbound.createdAt || "");
    if (!Number.isFinite(ageMs) || ageMs > 6 * 60 * 60 * 1000) continue;
    out.push({
      customer,
      ageMs,
      text: String(lastInbound.contentTranslated || lastInbound.content || "").slice(0, 40)
    });
    if (out.length >= 60) break;
  }
  return out;
}

function customerLabel(customer: Customer) {
  return customer.company || customer.contact || customer.whatsapp || customer.id;
}

export async function refreshAlerts(user: SessionUser): Promise<{ open: AutoReplyAlert[]; history: AutoReplyAlert[] }> {
  const settings = await loadAutoReplySettings(user.id);
  const entries = await listAutoReplyEntries(user.id);
  const now = Date.now();
  const threshold = settings.alertAfterMinutes * 60_000;
  const found: Array<Omit<AutoReplyAlert, "id" | "firstSeenAt" | "lastSeenAt" | "resolvedAt">> = [];

  const channel = await autoReplyChannel(user.id);
  if (!channel.ready) {
    found.push({ kind: "channel", level: "error", title: "WhatsApp 通道没连上", detail: channel.detail, count: 1 });
  }

  const intelligence = autoReplyIntelligence(user.id);
  if (!intelligence.ready) {
    found.push({ kind: "model", level: "error", title: "智能不可用，已停止出稿", detail: intelligence.detail, count: 1 });
  }

  const waiting = waitingConversations(user).filter((row) => row.ageMs > threshold);
  if (waiting.length) {
    found.push({
      kind: "pending",
      level: "warn",
      title: `${waiting.length} 个客户超过 ${settings.alertAfterMinutes} 分钟没人回`,
      detail: waiting.slice(0, 3).map((row) => `${customerLabel(row.customer)}（${Math.round(row.ageMs / 60000)} 分钟）`).join("、"),
      count: waiting.length
    });
  }

  const stopped = entries.filter((e) => e.status === "stopped" && now - Date.parse(e.at) < 24 * 60 * 60 * 1000);
  if (stopped.length) {
    found.push({
      kind: "stopped",
      level: "error",
      title: `近 24 小时停发 ${stopped.length} 条`,
      detail: stopped[0] ? `${stopped[0].customerName}：${stopped[0].reason}` : "",
      count: stopped.length
    });
  }

  const drafts = entries.filter((e) => e.status === "draft" && now - Date.parse(e.at) > threshold);
  if (drafts.length) {
    found.push({
      kind: "draft",
      level: "warn",
      title: `${drafts.length} 条草稿还没人批`,
      detail: drafts.slice(0, 3).map((e) => e.customerName).join("、"),
      count: drafts.length
    });
  }

  const previous = await readJsonSetting<AutoReplyAlert[]>(alertsKey(user.id), []);
  const history = previous.map((row) => ({ ...row }));
  const open: AutoReplyAlert[] = [];
  const nowIso = new Date().toISOString();

  for (const item of found) {
    const existing = history.find((row) => row.kind === item.kind && !row.resolvedAt);
    if (existing) {
      existing.title = item.title;
      existing.detail = item.detail;
      existing.count = item.count;
      existing.level = item.level;
      existing.lastSeenAt = nowIso;
      open.push(existing);
    } else {
      const fresh: AutoReplyAlert = {
        id: `ala_${Date.now()}_${randomBytes(3).toString("hex")}`,
        ...item,
        firstSeenAt: nowIso,
        lastSeenAt: nowIso
      };
      history.unshift(fresh);
      open.push(fresh);
    }
  }

  // 条件消失就标记恢复：留着历史，但不该继续红着
  for (const row of history) {
    if (!row.resolvedAt && !open.some((o) => o.id === row.id)) row.resolvedAt = nowIso;
  }

  const trimmed = history.slice(0, ALERT_KEEP);
  await writeJsonSetting(alertsKey(user.id), trimmed);
  const openIds = new Set(open.map((row) => row.id));
  return { open, history: trimmed.filter((row) => openIds.has(row.id) || row.resolvedAt) };
}

/* ------------------------------------------------------------------ 指标 */

/** 七个数字：没有它们，「在变好」只是感觉。 */
export interface AutoReplyMetrics {
  days: number;
  /** 统计样本数（日志只留最近 60 条，所以是「最近样本」不是全量） */
  sampleSize: number;
  /** 一次通过率：没被打回重写、且风格分达标的比例 */
  passRate: number | null;
  avgStyleScore: number | null;
  /** 自动发送占比：sent / (sent + draft + stopped) */
  autoSendRate: number | null;
  /** 转人率：draft 里因「需人工 / 事实核对」留下的比例 */
  handoffRate: number | null;
  p95LatencyMs: number | null;
  /** 引用覆盖率：出稿里引用了库内资料的比例 */
  kbCoverage: number | null;
  factBlocks: number;
  generated: number;
}

function ratio(part: number, whole: number): number | null {
  return whole > 0 ? Number((part / whole).toFixed(3)) : null;
}

export async function autoReplyMetrics(user: SessionUser, days = 30): Promise<AutoReplyMetrics> {
  const settings = await loadAutoReplySettings(user.id);
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  const entries = (await listAutoReplyEntries(user.id)).filter((e) => Date.parse(e.at) >= since);
  const generated = entries.filter((e) => e.status === "sent" || e.status === "draft" || e.status === "stopped");
  const scored = generated.filter((e) => typeof e.styleScore === "number");

  const passed = scored.filter((e) => !e.styleRewritten && Number(e.styleScore) >= settings.minStyleScore);
  const sent = entries.filter((e) => e.status === "sent").length;
  const drafts = entries.filter((e) => e.status === "draft");
  const handoff = drafts.filter((e) => /需人工|转人工|事实核对/.test(e.reason || "")).length;

  const latencies = generated.map((e) => e.latencyMs).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const p95 = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : null;

  return {
    days,
    sampleSize: entries.length,
    passRate: ratio(passed.length, scored.length),
    avgStyleScore: scored.length
      ? Number((scored.reduce((sum, e) => sum + Number(e.styleScore), 0) / scored.length).toFixed(1))
      : null,
    autoSendRate: ratio(sent, generated.length),
    handoffRate: ratio(handoff, drafts.length),
    p95LatencyMs: p95,
    kbCoverage: ratio(generated.filter((e) => (e.kbUsed || []).length > 0).length, generated.length),
    factBlocks: entries.filter((e) => (e.factIssues || []).length > 0 && e.status === "stopped").length,
    generated: generated.length
  };
}
