import { z } from "zod";
import type { AgentRisk } from "./ai-agent.js";

export const agentApiRequestSchema = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().trim().min(5).max(300),
  query: z.record(z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number(), z.boolean()]))])).optional().default({}),
  headers: z.record(z.string().trim().min(1).max(2048)).optional().default({}).superRefine((headers, context) => {
    const unsupported = Object.keys(headers).find((key) => !["if-match", "idempotency-key"].includes(key.toLowerCase()));
    if (unsupported) context.addIssue({ code: z.ZodIssueCode.custom, message: `Agent 不允许设置请求头 ${unsupported}` });
  }),
  body: z.unknown().optional()
});

const deniedPatterns: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /^\/api\/auth(?:\/|$)/u, reason: "登录与会话接口不向 Agent 开放" },
  { pattern: /^\/api\/beta(?:\/|$)/u, reason: "内测注册与名额控制只能由人工操作，Agent 不得自助申请或改名额" },
  { pattern: /^\/api\/accounts(?:\/|$)/u, reason: "用户账号管理接口不向 Agent 开放" },
  { pattern: /^\/api\/system\/database-import(?:\/|$)/u, reason: "数据库迁移只允许人工管理员使用服务器授权码执行" },
  { pattern: /^\/api\/system\/database-maintenance(?:\/|$)/u, reason: "数据库维护控制面不向 Agent 开放" },
  { pattern: /^\/api\/system\/database-backups(?:\/|$)/u, reason: "数据库备份只允许人工管理员使用服务器授权码执行" },
  { pattern: /^\/api\/admin\/updates(?:\/|$)/u, reason: "软件更新控制面只允许人工管理员操作" },
  { pattern: /^\/api\/profile(?:\/|$)/u, reason: "个人账号资料与邮箱凭据接口不向 Agent 开放" },
  { pattern: /^\/api\/tools\/ai-config(?:\/|$)/u, reason: "个人模型密钥配置不向 Agent 开放" },
  { pattern: /^\/api\/notify(?:\/|$)/u, reason: "消息推送配置持有企业微信应用 Secret 与群机器人地址，只允许人工管理员配置" },
  { pattern: /^\/api\/lead-finder\/source-config(?:\/|$)/u, reason: "个人数据源密钥配置不向 Agent 开放" },
  { pattern: /^\/api\/internal-messages\/recipients$/u, reason: "账号收件人目录不向 Agent 开放" },
  { pattern: /^\/api\/prospect-list\/assignees$/u, reason: "账号分配目录不向 Agent 开放" },
  { pattern: /^\/api\/whatsapp\/binding(?:\/|$)/u, reason: "个人 Communication 账号绑定配置不向 Agent 开放" },
  { pattern: /^\/api\/whatsapp\/webhook(?:\/|$)/u, reason: "外部 webhook 接收接口不向 Agent 开放" },
  { pattern: /^\/api\/website-leads(?:\/|$)/u, reason: "官网询盘 webhook 靠签名校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/lead-ads(?:\/|$)/u, reason: "广告表单 webhook 靠令牌校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/social\/meta\/(?:webhook|deauthorize|data-deletion)(?:\/|$)/u, reason: "Meta 表单、解绑与数据删除回调靠签名校验接收，不向 Agent 开放" },
  { pattern: /^\/api\/exchange(?:\/|$)/u, reason: "对接控制面持有对接方密钥并可直接向第三方推送报文，必须经过专用执行网关，不向 Agent 开放" },
  { pattern: /^\/api\/kb(?:\/|$)/u, reason: "知识库训练会改写自动回复语料并直接发布到运行端，属治理控制面，必须由人工确认后发布" },
  { pattern: /^\/api\/tools\/logs(?:\/|$)/u, reason: "系统审计日志不能由 Agent 直接读取或伪造" },
  { pattern: /^\/api\/integrations(?:\/|$)/u, reason: "集成控制面和远程工具调用必须经过专用执行网关" },
  { pattern: /^\/api\/docs(?:\/|$)/u, reason: "部署调试文档不属于业务接口" },
  { pattern: /^\/api\/agent\/(?:plan|execute|runs|conversations|missions)(?:\/|$)/u, reason: "Agent 不能递归调用自身控制面" },
  { pattern: /^\/api\/agent\/api(?:\/|$)/u, reason: "Agent 不能递归调用通用 API 网关" },
  { pattern: /^\/api\/v1\//u, reason: "IAM、组织和审批控制面只能由人工用户配置和确认" },
  { pattern: /^\/api\/platform\/v1\//u, reason: "平台运维和支持访问控制面不向租户 Agent 开放" },
  { pattern: /^\/api\/customer-pool\/espocrm(?:\/|$)/u, reason: "EspoCRM 导入持有对方系统的 API Key 并会批量写入客户，只允许人工管理员执行" },
  { pattern: /^\/api\/customer-pool\/quotes\/[^/]+\/(?:approve|reject)$/u, reason: "报价审批必须由人工主管确认后才能发给客户（试点客户明确要求），Agent 不得代批" }
];

const externalPatterns = [
  /^\/api\/internal-messages$/u,
  /^\/api\/prospect-list\/[^/]+\/send-development-email$/u,
  /^\/api\/development-email\/send$/u,
  /^\/api\/outreach-journey\/send$/u,
  /^\/api\/mail-center\/send$/u,
  /^\/api\/leads\/[^/]+\/send-email$/u,
  /^\/api\/whatsapp\/customers\/[^/]+\/messages$/u,
  /^\/api\/trade-documents\/[^/]+\/send$/u,
  /^\/api\/ai-background-research$/u,
  /^\/api\/ai-engine\/acquire$/u,
  /^\/api\/customers\/[^/]+\/meeting-notes$/u,
  /^\/api\/lead-finder\/parse-goal$/u,
  /^\/api\/lead-finder\/launch$/u,
  /^\/api\/lead-finder\/(?:free-search|search)$/u,
  /^\/api\/lead-finder\/source-config\/test$/u,
  /^\/api\/tools\/website-scrape\/preview$/u,
  /^\/api\/tools\/shipments\/ocr$/u,
  /^\/api\/customer-pool\/business-card\/recognize$/u,
  /^\/api\/tools\/shipments\/[^/]+\/sync$/u,
  /^\/api\/tools\/shipments\/sync-all$/u,
  /^\/api\/prospect-list\/[^/]+\/identity-bootstrap$/u,
  /^\/api\/prospect-strategies\/[^/]+\/runs$/u,
  /^\/api\/prospect-campaigns\/[^/]+\/market-analysis-runs$/u,
  // 抖音：三种真实外发动作。batch-approve 必须单独一条 ——
  // /drafts/[^/]+/approve 匹配不到 /drafts/batch-approve（段数不同），
  // 而它一次发 N 条评论，风险比单条更高，漏登记等于给批量外发开后门。
  /^\/api\/douyin\/reply\/drafts\/[^/]+\/approve$/u,
  /^\/api\/douyin\/reply\/drafts\/batch-approve$/u,
  /^\/api\/douyin\/publish\/tasks\/[^/]+\/approve$/u
];

const readOnlyPostPatterns = [
  /^\/api\/customer-pool\/markup-rules\/preview$/u,
  /^\/api\/customer-pool\/quotes\/preview$/u,
  /^\/api\/agent\/tuning\/inspect$/u,
  // 「测试连接」只做 SMTP verify + IMAP 只读登录，不发信、不写库
  /^\/api\/mail-center\/test-connection$/u
];

export function normalizeAgentApiPath(rawPath: string) {
  const path = rawPath.trim();
  if (!path.startsWith("/api/")) throw new Error("Agent 只能调用 /api/ 下的站内接口");
  if (path.includes("..") || path.includes("://") || path.includes("?") || path.includes("#") || /[\u0000-\u001f]/u.test(path)) {
    throw new Error("API 路径格式无效；查询参数必须放在 query 字段");
  }
  return path.replace(/\/{2,}/gu, "/").replace(/\/$/u, "") || "/";
}

export function deniedAgentApiReason(path: string) {
  return deniedPatterns.find((item) => item.pattern.test(path))?.reason || "";
}

export function classifyAgentApiRequest(method: string, rawPath: string): AgentRisk {
  const path = normalizeAgentApiPath(rawPath);
  const denied = deniedAgentApiReason(path);
  if (denied) throw new Error(denied);
  if (method.toUpperCase() === "GET") return "read";
  if (readOnlyPostPatterns.some((pattern) => pattern.test(path))) return "read";
  if (externalPatterns.some((pattern) => pattern.test(path))) return "external";
  return "write";
}

export function assertAgentApiToolRisk(tool: string, method: string, path: string) {
  const actual = classifyAgentApiRequest(method, path);
  const expected: AgentRisk | undefined = tool === "api.read" ? "read" : tool === "api.write" ? "write" : tool === "api.external" ? "external" : undefined;
  if (!expected || actual !== expected) {
    throw new Error(`接口风险等级为 ${actual}，必须使用 ${actual === "read" ? "api.read" : actual === "write" ? "api.write" : "api.external"}`);
  }
  return actual;
}

export function routeTemplateMatches(template: string, actualPath: string) {
  const templateParts = normalizeAgentApiPath(template).split("/").filter(Boolean);
  const actualParts = normalizeAgentApiPath(actualPath).split("/").filter(Boolean);
  if (templateParts.length !== actualParts.length) return false;
  return templateParts.every((part, index) => part.startsWith(":") || /^\{[^{}]+\}$/u.test(part) || part === actualParts[index]);
}

export function redactAgentApiData(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[内容过深，已省略]";
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactAgentApiData(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "string" && value.length > 20_000 ? `${value.slice(0, 20_000)}…` : value;
  const blockedKeys = /^(password|passwordHash|authVersion|apiKey|token|accessToken|refreshToken|smtpPassword|sessionData|credential|credentialRef|configurationEncrypted|secret|privateKey|users|accounts|assignees|recipients)$/iu;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, blockedKeys.test(key) ? "[已保护]" : redactAgentApiData(item, depth + 1)]));
}
