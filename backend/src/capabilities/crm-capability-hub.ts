/**
 * GoodJob CRM 独立能力开放中心（CRM Capability Hub）
 *
 * 架构解耦原则：
 * 1. 本模块严禁 import 任何 bot-orchestrator 或 routes/bots 代码，保持 CRM 与 Bot 100% 物理与逻辑解耦。
 * 2. 你日常开发任何新的 CRM 路由（客户 / 线索 / 商机 / 单据 / 订单 / 物流 / 社媒 / 报表等），
 *    无需在 Bot 里写任何注册或胶水代码；本中心会自动自省 Express 路由表并开放到统一目录。
 * 3. 任何外部消费方（学习 Bot、CLI、MCP Server、第三方集成）均只通过本中心的
 *    `GET /api/capabilities/catalog` 与 `POST /api/capabilities/invoke` 交互。
 */
import type { Express, Request } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";

export type CapabilityRiskLevel = "L0" | "L1" | "L2" | "L3";

export interface CrmCapability {
  id: string;
  domain: string;
  domainLabel: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  riskLevel: CapabilityRiskLevel;
  summary: string;
  discoveredAt: string;
}

const DOMAIN_LABELS: Record<string, string> = {
  customers: "客户管理",
  leads: "线索管理",
  "lead-finder": "AI 搜客",
  "lead-touch": "线索触达",
  "lead-reply": "线索回复监控",
  "lead-replies": "线索回复记录",
  "lead-sync": "线索同步",
  "lead-ads": "广告线索",
  "website-leads": "官网表单线索",
  deals: "商机漏斗",
  "deal-recommendations": "商机智能推荐",
  orders: "订单管理",
  shipments: "物流出运",
  "trade-documents": "外贸单证 (PI/箱单/发票)",
  "trade-document-imports": "单证智能导入",
  "trade-document-templates": "单证模板",
  "trade-document-recognition-templates": "单证识别模板",
  "customs-documents": "报关单据",
  "document-assets": "单据素材资产",
  "document-defaults": "单据默认配置",
  "packaging-plans": "包装方案",
  whatsapp: "WhatsApp 即刻沟通",
  mail: "邮件中心",
  "mail-center": "邮件中心",
  email: "邮件收发",
  "outbound-emails": "外发邮件记录",
  "development-email": "外贸开发信",
  "email-tracking": "邮件追踪",
  "sender-mailboxes": "发件箱配置",
  outreach: "外贸开发信",
  "outreach-plans": "触达计划",
  "outreach-journey": "触达旅程",
  kb: "产品知识库",
  knowledge: "企业知识库",
  "case-studies": "成交案例库",
  "knowledge-exams": "知识考核",
  exams: "外贸考试",
  "exam-questions": "考试题库",
  "exam-attempts": "考试答题记录",
  "exam-reviews": "考试阅卷",
  "exam-runner-grants": "考试授权",
  files: "文件中心",
  storage: "云存储管理",
  "import-export": "数据导入导出",
  reports: "经营报表",
  "daily-reports": "工作日报",
  dashboard: "工作台看板",
  commission: "提成佣金",
  "quote-history": "历史报价记录",
  social: "社媒营销",
  douyin: "抖音获客",
  alibaba: "阿里国际站",
  prospecting: "潜客雷达",
  prospects: "潜客池",
  "prospect-list": "搜客清单",
  "prospect-campaigns": "获客活动",
  "prospect-outreach-batches": "批量触达任务",
  "prospect-super-search": "超级搜客",
  "prospect-runs": "搜客执行记录",
  "prospect-strategies": "获客策略",
  "prospect-strategy-suggestions": "策略优化建议",
  "prospect-agent-jobs": "搜客 Agent 任务",
  "prospect-schedules": "定时搜客计划",
  "prospect-performance": "获客成效分析",
  agent: "AI 智能体工作台",
  "ai-engine": "AI 模型引擎",
  "ai-background-research": "AI 客户背调",
  "auto-flow": "自动化工作流",
  exchange: "对接中心",
  "exchange-rates": "实时汇率",
  notify: "消息通知 (企微/飞书)",
  wecom: "企业微信集成",
  "wecom-command": "企微指令中心",
  "internal-messages": "站内消息",
  workspace: "工作台与待办",
  todos: "待办任务",
  memos: "备忘录",
  reminders: "跟进提醒规则",
  "plan-tasks": "计划任务",
  "plan-templates": "计划模板",
  problems: "异常与问题工单",
  tools: "外贸工具箱",
  suppliers: "供应商管理",
  competitors: "竞品情报",
  peers: "同行对标",
  "customer-intelligence": "客户情报洞察",
  "tender-daily": "招投标日报",
  organizations: "组织架构",
  "organization-relations": "组织关联关系",
  "organization-identity-conflicts": "客户去重与冲突",
  "company-profile": "企业资料档案",
  accounts: "账号管理",
  profile: "个人资料",
  iam: "权限与角色",
  "access-control": "访问控制策略",
  admin: "后台管理",
  platform: "平台运维",
  system: "系统配置",
  "system-settings": "系统参数设置",
  beta: "灰度内测功能",
  share: "协作分享",
  shares: "分享记录",
  "share-links": "外链分享",
  v1: "开放 API (v1)"
};

const EXCLUDED_PREFIXES = ["/api/bots", "/api/capabilities", "/api/auth", "/api/swagger", "/api/docs", "/api/health"];

function inferDomain(apiPath: string): { domain: string; domainLabel: string } {
  const segs = apiPath.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const first = (segs[0] || "general").toLowerCase();
  return {
    domain: first,
    domainLabel: DOMAIN_LABELS[first] || `业务域 · ${first}`
  };
}

function inferRiskLevel(method: string, apiPath: string): CapabilityRiskLevel {
  const m = method.toUpperCase();
  const p = apiPath.toLowerCase();
  // L0：只读查询（全部自动执行）
  if (m === "GET") return "L0";
  // L3：删除/清空，以及新建/正式外发（仅新增与删除归入受控高危）
  if (m === "DELETE" || /(wipe|reset|destroy|remove|delete)/.test(p)) {
    return "L3";
  }
  // L1：生成、导出、算价、预览、搜索、解析、分析（全部自动执行）
  if (/(draft|preview|suggest|translate|dry-run|simulate|estimate|calc|parse|extract|export|pdf|search|query|analyze|summary|check|verify|sync|refresh|test)/.test(p)) {
    return "L1";
  }
  // L2：常规编辑、更新、跟进、状态流转（全部自动执行，不卡审批）
  if (m === "PUT" || m === "PATCH" || /(update|edit|status|stage|note|notes|read|mark|assign|tag|follow)/.test(p)) {
    return "L2";
  }
  // 其余 POST（新增/创建记录、外发消息）归为 L3（新增/外发受控）
  return "L3";
}

function inferSummary(method: string, apiPath: string, domainLabel: string): string {
  const m = method.toUpperCase();
  const action = m === "GET" ? "查询" : m === "POST" ? "执行/新增" : m === "PUT" || m === "PATCH" ? "更新" : "删除";
  return `[${domainLabel}] ${action} ${apiPath}`;
}

interface ExpressLayer {
  route?: {
    path?: string | string[];
    methods?: Record<string, boolean>;
  };
  name?: string;
  handle?: { stack?: ExpressLayer[] };
  regexp?: RegExp;
}

function extractRegexPrefix(re?: RegExp): string {
  if (!re) return "";
  const src = re.source
    .replace(/\\\//g, "/")
    .replace(/\^/, "")
    .replace(/\(\?=\\\/\|\$\)/g, "")
    .replace(/\/\?\(\?=\\\/\|\$\)/g, "")
    .replace(/\$$/, "");
  if (!src || src === "/" || src.includes("(")) return "";
  return src.startsWith("/") ? src : `/${src}`;
}

let cachedCatalog: CrmCapability[] = [];
let boundApp: Express | null = null;

export function discoverExpressCapabilities(app: Express): CrmCapability[] {
  const router = (app as unknown as { _router?: { stack?: ExpressLayer[] } })._router;
  if (!router?.stack) return [];
  const seen = new Set<string>();
  const list: CrmCapability[] = [];
  const discoveredAt = new Date().toISOString();

  const walk = (stack: ExpressLayer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route?.path) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        const methods = Object.keys(layer.route.methods || {}).filter((k) => layer.route?.methods?.[k]);
        for (const rawPath of paths) {
          const fullPath = `${prefix}${rawPath}`.replace(/\/+/g, "/");
          if (!fullPath.startsWith("/api/")) continue;
          if (EXCLUDED_PREFIXES.some((ex) => fullPath === ex || fullPath.startsWith(`${ex}/`))) continue;
          for (const rawMethod of methods) {
            const method = rawMethod.toUpperCase() as CrmCapability["method"];
            if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) continue;
            const key = `${method} ${fullPath}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const { domain, domainLabel } = inferDomain(fullPath);
            const riskLevel = inferRiskLevel(method, fullPath);
            const id = `cap.${domain}.${method.toLowerCase()}.${fullPath
              .replace(/^\/api\/[^/]+\/?/, "")
              .replace(/[^a-zA-Z0-9]+/g, "_")
              .replace(/^_|_$/g, "") || "root"}`;
            list.push({
              id,
              domain,
              domainLabel,
              method,
              path: fullPath,
              riskLevel,
              summary: inferSummary(method, fullPath, domainLabel),
              discoveredAt
            });
          }
        }
      } else if (layer.handle?.stack && Array.isArray(layer.handle.stack)) {
        const subPrefix = `${prefix}${extractRegexPrefix(layer.regexp)}`.replace(/\/+/g, "/");
        walk(layer.handle.stack, subPrefix);
      }
    }
  };

  walk(router.stack, "");
  list.sort((a, b) => a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  cachedCatalog = list;
  return list;
}

export function getCapabilityCatalog(refresh = false): CrmCapability[] {
  if ((refresh || !cachedCatalog.length) && boundApp) {
    return discoverExpressCapabilities(boundApp);
  }
  return cachedCatalog;
}

export function getCapabilityDomainSummary(refresh = false): Array<{
  domain: string;
  domainLabel: string;
  total: number;
  readCount: number;
  writeCount: number;
  highRiskCount: number;
}> {
  const all = getCapabilityCatalog(refresh);
  const byDom = new Map<string, { domain: string; domainLabel: string; total: number; readCount: number; writeCount: number; highRiskCount: number }>();
  for (const c of all) {
    let g = byDom.get(c.domain);
    if (!g) {
      g = { domain: c.domain, domainLabel: c.domainLabel, total: 0, readCount: 0, writeCount: 0, highRiskCount: 0 };
      byDom.set(c.domain, g);
    }
    g.total += 1;
    if (c.riskLevel === "L0") g.readCount += 1;
    else if (c.riskLevel === "L3") g.highRiskCount += 1;
    else g.writeCount += 1;
  }
  return Array.from(byDom.values()).sort((a, b) => b.total - a.total);
}

/**
 * 统一能力调用网关（通过本机 HTTP 回环安全调用真实 CRM 接口，沿用鉴权与业务校验，完全零耦合）
 */
export async function invokeCrmCapability(params: {
  capabilityId?: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path?: string;
  query?: Record<string, string>;
  body?: unknown;
  authHeader?: string;
  port?: number;
}): Promise<{ ok: boolean; status: number; capabilityId: string; path: string; data: unknown; elapsedMs: number }> {
  const start = Date.now();
  const catalog = getCapabilityCatalog();
  const cap = params.capabilityId
    ? catalog.find((c) => c.id === params.capabilityId)
    : catalog.find((c) => c.path === params.path && (!params.method || c.method === params.method));

  const targetMethod = (cap?.method || params.method || "GET").toUpperCase();
  const targetPath = cap?.path || params.path || "";
  if (!targetPath.startsWith("/api/") || EXCLUDED_PREFIXES.some((ex) => targetPath.startsWith(ex))) {
    return {
      ok: false,
      status: 403,
      capabilityId: params.capabilityId || "",
      path: targetPath,
      data: { message: "该路径不在 CRM 开放能力白名单中" },
      elapsedMs: Date.now() - start
    };
  }

  const port = params.port || Number(process.env.PORT || 4201);
  const url = new URL(`http://127.0.0.1:${port}${targetPath}`);
  if (params.query) {
    for (const [k, v] of Object.entries(params.query)) {
      url.searchParams.set(k, String(v));
    }
  }
  const headers: Record<string, string> = {};
  if (params.authHeader) headers.Authorization = params.authHeader;
  if (params.body !== undefined && targetMethod !== "GET") headers["Content-Type"] = "application/json";

  try {
    const resp = await fetch(url.toString(), {
      method: targetMethod,
      headers,
      body: params.body !== undefined && targetMethod !== "GET" ? JSON.stringify(params.body) : undefined,
      signal: AbortSignal.timeout(10000)
    });
    const text = await resp.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch {
      // plain text
    }
    return {
      ok: resp.ok,
      status: resp.status,
      capabilityId: cap?.id || `${targetMethod} ${targetPath}`,
      path: targetPath,
      data,
      elapsedMs: Date.now() - start
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      capabilityId: cap?.id || "",
      path: targetPath,
      data: { message: err instanceof Error ? err.message : "能力调用异常" },
      elapsedMs: Date.now() - start
    };
  }
}

export function registerCrmCapabilityHub(app: Express): void {
  boundApp = app;

  // 开放目录：任何外部学习 Bot / CLI / MCP 均可实时拉取全量 CRM 能力（自动包含新开发的功能）
  app.get("/api/capabilities/catalog", requireAuth, asyncRoute(async (req, res) => {
    const refresh = String(req.query.refresh || "") === "1";
    const domainFilter = String(req.query.domain || "").trim().toLowerCase();
    const all = getCapabilityCatalog(refresh);
    const items = domainFilter ? all.filter((c) => c.domain === domainFilter) : all;
    res.json({
      total: all.length,
      domains: getCapabilityDomainSummary(false),
      capabilities: items
    });
  }));

  // 统一执行入口：允许授权调用方按 capabilityId 真实执行任何开放的 CRM 能力
  app.post("/api/capabilities/invoke", requireAuth, asyncRoute(async (req: Request, res) => {
    const body = z
      .object({
        capabilityId: z.string().trim().optional(),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
        path: z.string().trim().optional(),
        query: z.record(z.string()).optional(),
        body: z.unknown().optional()
      })
      .parse(req.body || {});
    const result = await invokeCrmCapability({
      ...body,
      authHeader: req.headers.authorization
    });
    res.status(result.ok ? 200 : result.status).json(result);
  }));
}
