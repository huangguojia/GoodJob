// express 实例、40 条权限闸、限流、body 解析、asyncRoute（顶层副作用必须留在本文件首位）
import { activeProspectWorkerService } from "./start-server.js";
import compression from "compression";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import httpProxy from "http-proxy";
import "node:crypto";
import "node:fs/promises";
import path from "node:path";
import "qrcode";
import { z } from "zod";
import "../advanced-document-templates.js";
import "../excel-preview.js";
import "../trade-document-import.js";
import "../trade-document-recognition-template.js";
import "node:events";
import "../auth.js";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import "../access-control-overview.js";
import "../ai-http-security.js";
import "../trade-document-ocr.js";
import "../tracking-provider.js";
import "../customer-intake-parse.js";
import "../whatsapp-followup-sync.js";
import "../office-document-text.js";
import "../ai-search-provider.js";
import "../agent-goal.js";
import "../agent-turn-decision.js";
import "../agent-jobs.js";
import "../ai-agent.js";
import "../agent-memory.js";
import "../agent-knowledge.js";
import "../resource-hub.js";
import "../knowledge-governance.js";
import "../agent-triggers.js";
import "../agent-model-governance.js";
import "../agent-skills.js";
import "../sales-distillation.js";
import "../sales-training.js";
import "../prospect-outreach-batch.js";
import "../prospect-outreach-plan.js";
import "../outreach-journey.js";
import "../development-email-skill.js";
import "../ai-engine-settings.js";
import "../ai-engine-prompts.js";
import "../ai-engine-service.js";
import "../sender-mailbox.js";
import "../supplier-repository.js";
import "../mail-center.js";
import "../file-storage.js";
import "../file-derive.js";
import "../file-share.js";
import "../file-bundle.js";
import "../cli-ai.js";
import "../customer-maintenance.js";
import "../credential-security.js";
import "../market-analysis-runs.js";
import { integrationHttpRouter } from "../integrations/integration-http-routes.js";
import "../exchange/exchange-repository.js";
import "../kb-training/kb-training-repository.js";
import "../kb-training/kb-training-service.js";
import "../kb-training/kb-training-prompt.js";
import "../kb-training/kb-source-extract.js";
import "../kb-training/kb-knowledge-base-service.js";
import "../integrations/integration-credential-vault.js";
import "../wecom-command-gateway.js";
import "../mysql-data-import.js";
import "../database-backup.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import "../lead-providers.js";
import "../trade-providers.js";
import "../provider-contract.js";
import "../provider-http-client.js";
import "../provider-request-logging.js";
import "../lead-finder-launch.js";
import "../provider-runtime.js";
import "../prospect-super-search.js";
import "../prospect-contact-enrichment.js";
import { loadLocalEnv } from "../runtime-env.js";
import "../swagger.js";
import "../website-lead-ingress-settings.js";
import "../trade-observation-list.js";
import "../market-opportunity-list.js";
import "../prospect-campaigns.js";
import "../prospect-lead-conversion.js";
import "../prospect-customer-conversion.js";
import "../customer-intelligence.js";
import "../customer-public-pool.js";
import "../prospect-candidate-actions.js";
import "../prospect-qualification-workflow.js";
import "../prospect-qualification.js";
import "../prospect-outreach-eligibility.js";
import "../prospect-outreach.js";
import "../email-tracking.js";
import "../app-settings.js";
import "../website-probe.js";
import "../prospect-identity-bootstrap.js";
import "../customs-export.js";
import "../procurement-signals.js";
import "../prospect-outcome-feedback.js";
import "../prospect-strategies.js";
import "../prospect-runs.js";
import "../prospect-schedules.js";
import "../organization-identity-conflict-review.js";
import "../organization-relations.js";
import "../prospect-run-guards.js";
import "../prospect-verification.js";
import "../types.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import "../order-service.js";
import "../shipment-ocr.js";
import "../exchange-rates.js";
import "../auto-updater.js";
import "../whatsapp-service.js";
import { computeContextMiddleware } from "../ai-compute.js";

loadLocalEnv();

export const app = express();

const communicationTarget = process.env.COMMUNICATION_API_ORIGIN?.trim() || "http://127.0.0.1:3100";

export const communicationProxy = httpProxy.createProxyServer({
  target: communicationTarget,
  changeOrigin: false,
  ws: true
});

communicationProxy.on("error", (error, _request, response) => {
  console.error(`Communication proxy failed: ${error.message}`);
  if (response && "writeHead" in response && !response.headersSent) {
    response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
  }
  if (response && "end" in response) response.end(JSON.stringify({ message: "Communication 服务暂不可用" }));
});

export async function synchronizeWhatsAppFollowup(todo: Todo, user: SessionUser, status: "pending" | "completed"): Promise<void> {
  const match = todo.triggerKey?.match(/^whatsapp-insight:[^:]+:([^:]+)$/u);
  if (!match) return;
  try {
    const response = await fetch(`${communicationTarget}/api/v1/followups/${encodeURIComponent(match[1])}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${signToken(user)}` },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(5_000)
    });
    if (!response.ok && response.status !== 404) {
      console.error("[communication-followup-sync]", { event: "followup_sync_failed", todoId: todo.id, status, httpStatus: response.status });
    }
  } catch (error) {
    console.error("[communication-followup-sync]", {
      event: "followup_sync_failed",
      todoId: todo.id,
      status,
      error: error instanceof Error ? error.message : "unknown error"
    });
  }
}

export async function synchronizeProspectQueue() {
  try {
    await activeProspectWorkerService?.synchronize();
  } catch (error) {
    console.error("[prospect-queue]", {
      event: "coordination_sync_failed",
      code: typeof error === "object"
        && error !== null
        && "code" in error
        ? String(error.code || "UNCLASSIFIED")
        : "UNCLASSIFIED"
    });
  }
}

app.disable("x-powered-by");

app.set("trust proxy", process.env.TRUST_PROXY_HOPS === "1" ? 1 : "loopback");

const allowedOrigins = new Set((process.env.CORS_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean));

const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;

function originAllowed(origin?: string) {
  if (!origin || allowedOrigins.has(origin)) return true;
  // 扩展来源在任何环境都放行：dev 是本机插件，prod 是已部署 CRM 上的插件
  if (EXTENSION_ORIGIN.test(origin)) return true;
  if (process.env.NODE_ENV === "production") return false;
  // 本机网页来源：http://127.0.0.1|localhost:<port>
  return /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin);
}

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

app.use((req, res, next) => {
  if (!originAllowed(req.headers.origin)) {
    res.status(403).json({ message: "不允许的请求来源" });
    return;
  }
  next();
});

app.use(cors({
  credentials: true,
  origin(origin, callback) {
    callback(null, originAllowed(origin));
  }
}));

/**
 * 响应压缩。首屏静态资源（JS/CSS/HTML）明文 5.5MB，gzip 后 1.5MB。
 *
 * SSE 必须排除：`text/event-stream` 在 mime-db 里被标成可压缩，一旦被 gzip 缓冲，
 * 搜客雷达 / Agent 对话流 / 沟通中心这些长连接就会攒包，实时推送直接失效。
 * 判断在 on-headers 钩子触发时进行，此时路由已 setHeader 过 Content-Type，能读到。
 * 其余交给 compression 的默认 filter——图片、视频、已带 Content-Encoding 的响应它自己跳过。
 */
app.use(compression({
  filter(req, res) {
    const contentType = res.getHeader("Content-Type");
    if (typeof contentType === "string" && contentType.includes("text/event-stream")) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

app.use("/whatsapp-plugin/api", (req, res) => {
  req.url = `/api${req.url}`;
  communicationProxy.web(req, res);
});

const MAIL_CENTER_UPLOAD_PATHS = new Set(["/api/mail-center/send", "/api/mail-center/personalize"]);

const jsonBodyOptions = {
  verify(req: Request, _res: Response, buffer: Buffer) {
    if (String(req.url || "").startsWith("/api/integrations/webhooks/")) {
      (req as typeof req & { integrationRawBody?: Buffer }).integrationRawBody = Buffer.from(buffer);
    }
    // Meta Webhook 签名是对原始请求体算的，解析成 JSON 之后就验不了了
    if (String(req.url || "").startsWith("/api/social/meta/webhook/")) {
      (req as typeof req & { socialRawBody?: Buffer }).socialRawBody = Buffer.from(buffer);
    }
    if (String(req.url || "").split("?")[0] === "/api/website-leads") {
      (req as typeof req & { websiteLeadRawBody?: Buffer }).websiteLeadRawBody = Buffer.from(buffer);
    }
  }
};

const defaultJsonParser = express.json({ ...jsonBodyOptions, limit: process.env.JSON_BODY_LIMIT || "3mb" });

const mailCenterJsonParser = express.json({ ...jsonBodyOptions, limit: process.env.MAIL_CENTER_BODY_LIMIT || "20mb" });

// WhatsApp 附件走 base64 传输，膨胀约 4/3：30MB 原片 → 约 40MB 报文。
// 解析上限留到 46mb，比业务上限（30MB）宽 15%，好让超限请求由业务层回友好提示。
const waMediaJsonParser = express.json({ ...jsonBodyOptions, limit: process.env.WA_MEDIA_BODY_LIMIT || "46mb" });

// 名片照片同样走 base64：业务上限 2.5MB 原图 ≈ 3.4MB 报文，路由允许 dataUrl 到 400 万字符。
// 解析上限放到 4.5mb，超限的由路由回「请压缩到 2.5MB 以内」，而不是被这里截成通用 413。
const businessCardJsonParser = express.json({ ...jsonBodyOptions, limit: "4.5mb" });

app.use((req, res, next) => {
  const path = String(req.url || "").split("?")[0].replace(/\/+$/u, "");
  let parser = defaultJsonParser;
  if (path === "/api/whatsapp/gg/send-media") parser = waMediaJsonParser;
  else if (path === "/api/customer-pool/business-card/recognize") parser = businessCardJsonParser;
  else if (MAIL_CENTER_UPLOAD_PATHS.has(path)) parser = mailCenterJsonParser;
  parser(req, res, next);
});

app.use(express.urlencoded({ extended: false, limit: "256kb" }));
// 算力调度上下文：放在 body 解析之后，避免流式解析丢失异步上下文
app.use(computeContextMiddleware);

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: ["test", "e2e"].includes(process.env.NODE_ENV || "") ? 10_000 : 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { message: "登录尝试过于频繁，请稍后再试" }
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: ["test", "e2e"].includes(process.env.NODE_ENV || "") ? 100_000 : 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "请求过于频繁，请稍后再试" }
});

app.use("/api", apiLimiter);

export const websiteLeadLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: process.env.NODE_ENV === "test" ? 10_000 : 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "网站询盘请求过于频繁" }
});

app.use("/api/integrations", integrationHttpRouter);

function iamBusinessPermission(req: Request) {
  const pathName = req.originalUrl.split("?")[0];
  const method = req.method.toUpperCase();
  if (pathName.startsWith("/api/customers")) {
    if (pathName.includes("/bulk-delete")) return "customer.delete";
    if (pathName.includes("/export")) return "customer.export";
    if (pathName.includes("/claim")) return "customer.pool.claim";
    if (pathName.includes("/release")) return "customer.pool.release";
    if (method === "GET") return "customer.read";
    if (method === "DELETE") return "customer.delete";
    if (method === "POST" && /^\/api\/customers\/?$/u.test(pathName)) return "customer.create";
    return "customer.update";
  }
  // 客户池（米欧试点）：拜访 / 联系人 / 报价 / 口径 / 话术都挂在客户上，按客户权限走数据范围；
  // 口径、话术、回收、审批这些「管理动作」在路由里再按角色收紧。
  if (pathName.startsWith("/api/customer-pool")) {
    if (method === "GET") return "customer.read";
    if (pathName.startsWith("/api/customer-pool/business-card")) return "customer.create";
    if (pathName.startsWith("/api/customer-pool/quotes")) return "deal.quote.create";
    return "customer.update";
  }
  if (pathName.startsWith("/api/packaging-plans")) {
    if (pathName.includes("/bulk-delete")) return "packaging.delete";
    if (method === "GET") return "packaging.read";
    if (method === "DELETE") return "packaging.delete";
    if (method === "POST" && /^\/api\/packaging-plans\/?$/u.test(pathName)) return "packaging.create";
    return "packaging.update";
  }
  if (pathName.startsWith("/api/suppliers")) {
    if (pathName.includes("/bulk-delete")) return "supplier.delete";
    if (method === "GET") return "supplier.read";
    if (method === "DELETE") return "supplier.delete";
    if (method === "POST" && /^\/api\/suppliers\/?$/u.test(pathName)) return "supplier.create";
    return "supplier.update";
  }
  if (pathName.startsWith("/api/leads")) {
    if (pathName.includes("/export")) return "lead.export";
    if (method === "GET") return "lead.read";
    if (method === "DELETE") return "lead.delete";
    if (method === "POST" && /^\/api\/leads\/?$/u.test(pathName)) return "lead.create";
    return "lead.update";
  }
  // 线索自动触达：读进度按 lead.read，建任务/暂停/停止按 lead.update
  if (pathName.startsWith("/api/lead-touch")) {
    if (method === "GET") return "lead.read";
    return "lead.update";
  }
  // 线索回复监测：看客户回复按 lead.read，手动扫描按 lead.update
  if (pathName.startsWith("/api/lead-replies")) {
    if (method === "GET") return "lead.read";
    return "lead.update";
  }
  if (pathName.startsWith("/api/deals")) {
    if (pathName.includes("/generate-customs")) return "deal.quote.create";
    if (pathName.includes("/stage") || pathName.includes("/advance")) return "deal.stage.advance";
    if (pathName.includes("/quote") || pathName.includes("/pi")) return "deal.quote.create";
    if (method === "GET") return "deal.read";
    if (method === "DELETE") return "deal.delete";
    if (method === "POST" && /^\/api\/deals\/?$/u.test(pathName)) return "deal.create";
    return "deal.update";
  }
  return "";
}

export async function enforceIamTenantPermission(req: Request, res: Response, next: NextFunction, permissionCode: string) {
  if (isPlatformIdentity(req.user)) {
    res.status(403).json({ message: "平台运维身份不能直接访问公司业务数据，请使用租户支持流程", permissionCode });
    return;
  }
  if (!hasIamPermission(req.user, permissionCode)) {
    res.status(403).json({ message: "当前账号没有执行该业务操作的权限", permissionCode });
    return;
  }
  if (getStore().resolveIamDataScope) {
    req.user!.iamDataScope = {
      permissionCode,
      ...await getStore().resolveIamDataScope!(req.user!, permissionCode)
    };
  } else {
    const scopes = req.user!.iamPermissions?.[permissionCode] || [];
    const organizationWide = scopes.includes("org_unit") || scopes.includes("org_subtree");
    req.user!.iamDataScope = {
      permissionCode,
      tenantWide: scopes.includes("tenant"),
      ownerIds: organizationWide
        ? getStore().users.filter((user) => user.teamId === req.user!.teamId && user.status === "active").map((user) => user.id)
        : scopes.includes("self") ? [req.user!.id] : []
    };
  }
  res.setHeader("X-Authorization-Source", "iam");
  next();
}

app.use(["/api/customers", "/api/customer-pool", "/api/leads", "/api/lead-touch", "/api/lead-replies", "/api/deals", "/api/suppliers"], requireAuth, asyncRoute(async (req, res, next) => {
  const permissionCode = iamBusinessPermission(req);
  if (!permissionCode) { next(); return; }
  await enforceIamTenantPermission(req, res, next, permissionCode);
}));

app.use("/api/ai-background-research", requireAuth, asyncRoute(async (req, res, next) => {
  const entityType = z.enum(["lead", "customer", "prospect"]).safeParse(req.body?.entityType);
  if (!entityType.success) { next(); return; }
  await enforceIamTenantPermission(
    req,
    res,
    next,
    entityType.data === "lead" ? "lead.read" : entityType.data === "customer" ? "customer.read" : "prospect.read"
  );
}));

app.use("/api/daily-reports", requireAuth, asyncRoute(async (req, res, next) => {
  const permission = req.path.includes("/comments") ? "daily_report.comment" : req.method === "GET" ? "daily_report.read" : "daily_report.create";
  await enforceIamTenantPermission(req, res, next, permission);
}));

app.use("/api/reports", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.path.includes("export") ? "report.export" : "report.read");
}));

app.use("/api/dashboard", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, "workspace.dashboard.read");
}));

app.use(["/api/problems", "/api/competitors", "/api/case-studies", "/api/memos", "/api/plan-tasks", "/api/plan-templates", "/api/peers"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "workspace.dashboard.read" : "workspace.dashboard.manage");
}));

app.use(["/api/trade-documents", "/api/trade-document-imports", "/api/trade-document-templates", "/api/trade-document-recognition-templates", "/api/document-assets", "/api/document-defaults", "/api/quote-history"], requireAuth, asyncRoute(async (req, res, next) => {
  const previewOnly = req.method === "POST" && req.path.endsWith("/preview-xlsx");
  const managingAssets = req.originalUrl.startsWith("/api/document-assets") && req.method !== "GET";
  const managingDefaults = req.originalUrl.startsWith("/api/document-defaults") && req.method !== "GET";
  const uploadingProductImage = req.originalUrl.startsWith("/api/document-assets/upload") && req.body?.kind === "product";
  await enforceIamTenantPermission(req, res, next, uploadingProductImage ? "product.manage" : managingAssets || managingDefaults ? "system.settings.manage" : req.method === "GET" || previewOnly ? "document.read" : "document.manage");
}));

app.use(["/api/tools/products", "/api/tools/product-categories"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "product.read" : "product.manage");
}));

app.use("/api/reminders", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "reminder.read" : "reminder.manage");
}));

app.use("/api/commission", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "commission.read" : "commission.manage");
}));

app.use("/api/internal-messages", requireAuth, asyncRoute(async (req, res, next) => {
  const isReadAction = req.method === "GET" || req.path === "/read-all" || req.path.endsWith("/read");
  const permission = isReadAction ? "message.read" : "message.send";
  await enforceIamTenantPermission(req, res, next, permission);
}));

app.use("/api/accounts", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "member.read" : "member.manage");
}));

app.use(["/api/prospect-list", "/api/prospect-runs", "/api/prospect-super-search", "/api/prospect-schedules", "/api/prospect-campaigns", "/api/prospect-strategies"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "prospect.read" : "prospect.execute");
}));

app.use(["/api/prospect-agent-jobs", "/api/prospects", "/api/prospect-performance", "/api/prospect-strategy-suggestions"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, ["GET", "HEAD"].includes(req.method) ? "prospect.read" : "prospect.execute");
}));

app.use("/api/lead-finder", requireAuth, asyncRoute(async (req, res, next) => {
  const readOnly = req.method === "GET" || req.path === "/parse-goal";
  await enforceIamTenantPermission(req, res, next, readOnly ? "prospect.read" : "prospect.execute");
}));

app.use(["/api/tools/website-scrape", "/api/tools/website-opportunities", "/api/organization-relations", "/api/organization-identity-conflicts"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "prospect.read" : "prospect.execute");
}));

app.use(["/api/whatsapp", "/api/wecom"], requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "communication.read" : "communication.send");
}));

app.use(["/api/development-email", "/api/outbound-emails"], requireAuth, asyncRoute(async (req, res, next) => {
  const readOnly = req.method === "GET" || req.path.endsWith("/draft");
  await enforceIamTenantPermission(req, res, next, readOnly ? "communication.read" : "communication.send");
}));

app.use("/api/mail-center", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "communication.read" : "communication.send");
}));

app.use([
  "/api/profile/send-development-email",
  "/api/profile/test-email",
  "/api/profile/inbound-mail/sync",
  "/api/profile/inbound-mail/test",
  /^\/api\/leads\/[^/]+\/send-email$/u,
  /^\/api\/prospect-list\/[^/]+\/send-development-email$/u
], requireAuth, asyncRoute(async (req, res, next) => {
  const readOnly = req.path.includes("/inbound-mail/");
  await enforceIamTenantPermission(req, res, next, readOnly ? "communication.read" : "communication.send");
}));

app.use("/api/agent", requireAuth, asyncRoute(async (req, res, next) => {
  if (req.path.includes("sales-training") || req.path.includes("sales-distillation")) {
    const personalPlaybookAction = req.path.endsWith("/activate") || req.path.includes("/activations/");
    await enforceIamTenantPermission(req, res, next, req.method === "GET" || personalPlaybookAction ? "training.read" : "training.manage");
    return;
  }
  const manage = req.method !== "GET" && (req.path.includes("knowledge") || req.path.includes("triggers") || req.path.includes("governance"));
  await enforceIamTenantPermission(req, res, next, manage ? "agent.manage" : "agent.use");
}));

app.use(["/api/knowledge", "/api/exams", "/api/exam-questions", "/api/exam-attempts"], requireAuth, asyncRoute(async (req, res, next) => {
  const knowledgeAssetSelfService = req.originalUrl.startsWith("/api/knowledge/assets")
    && !req.path.endsWith("/publish")
    && !req.path.endsWith("/archive")
    && !req.path.endsWith("/batch");
  const readLikeAction = req.method === "GET"
    || knowledgeAssetSelfService
    || req.path.endsWith("/submit")
    || req.path.endsWith("/detail")
    || req.path.endsWith("/start")
    || req.originalUrl.startsWith("/api/exam-attempts/");
  await enforceIamTenantPermission(req, res, next, readLikeAction ? "training.read" : "training.manage");
}));

app.use("/api/kb", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "training.read" : "training.manage");
}));

app.use("/api/products", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "product.read" : "product.manage");
}));

app.use("/api/shipments", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "shipment.read" : "shipment.manage");
}));

app.use("/api/orders", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "order.read" : "order.manage");
}));

app.use("/api/files", requireAuth, asyncRoute(async (req, res, next) => {
  const readLike = req.method === "GET" || req.method === "HEAD";
  await enforceIamTenantPermission(req, res, next, readLike ? "training.read" : "document.manage");
}));

app.use("/api/storage", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "training.read" : "system.settings.manage");
}));

app.use("/api/import-export", requireAuth, asyncRoute(async (req, res, next) => {
  const permission = req.path.includes("/customers/import") ? "customer.create"
    : req.path.includes("/customers/export") ? "customer.export"
      : req.method === "GET" ? "report.read" : "report.export";
  await enforceIamTenantPermission(req, res, next, permission);
}));

app.use("/api/customs-documents", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, "deal.quote.create");
}));

app.use("/api/tools/ocr", requireAuth, asyncRoute(async (req, res, next) => {
  await enforceIamTenantPermission(req, res, next, req.method === "GET" ? "document.read" : "document.manage");
}));

app.use(["/api/v1/approval-workflows", "/api/v1/approval-instances", "/api/v1/approval-tasks"], requireAuth, asyncRoute(async (req, res, next) => {
  const pathName = req.originalUrl.split("?")[0];
  const permission = pathName.startsWith("/api/v1/approval-workflows")
    ? (req.method === "GET" || pathName.endsWith("/resolve") ? "approval.read" : "approval.workflow.manage")
    : pathName.startsWith("/api/v1/approval-tasks") && req.method !== "GET"
      ? "approval.task.act"
      : "approval.read";
  await enforceIamTenantPermission(req, res, next, permission);
}));

export function asyncRoute(handler: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, next).catch(next);
  };
}
