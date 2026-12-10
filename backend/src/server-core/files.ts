// 文件可见性、资源中心事件、上传目录
import { nativeResearchCitationAllowed } from "./research/background.js";
import path from "node:path";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { getResourceHubRepository, knowledgeAssetTeamId, RESOURCE_RETENTION_DAYS, type ResourceEventInput } from "../resource-hub.js";
import { getSupplierRepository } from "../supplier-repository.js";
import { evaluateFileAccess, getFileRepository } from "../file-storage.js";
import {
  getIntegrationControlPlaneService,
  getIntegrationRepository,
  getLocalRunnerService,
  setIntegrationControlPlaneService
} from "../integrations/integration-runtime.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { contactChannelsFromText, contactEnrichmentSource, createContactEnrichmentAttempt, mergeProspectContactEvidence, mergeWebsiteProbeCandidateProgress, providerContactEvidence, refreshContactEnrichmentAttempt } from "../prospect-contact-enrichment.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import { type Order } from "../types.js";

export async function recordResourceHubEvents(items: ResourceEventInput[]): Promise<number> {
  const repository = getResourceHubRepository();
  if (!repository || !items.length) return 0;
  try {
    return await repository.recordEvents(items);
  } catch {
    return 0;
  }
}

export const uploadsDir = path.resolve(process.env.GOODJOB_UPLOADS_DIR?.trim() || path.resolve(process.cwd(), "uploads"));

export function documentAssetUrlForLocalFile(value: string) {
  const normalized = String(value || "").trim();
  if (!/^\/uploads\/[A-Za-z0-9._-]+\.(?:png|jpe?g)$/i.test(normalized)) return "";
  return normalized;
}

export function orderVisible(user: SessionUser, order: Order): boolean {
  return canSeeOwner(user, order.ownerId, order.teamId);
}

export function fileIsAdmin(user: SessionUser) {
  return user.role === "super_admin" || user.role === "admin" || hasIamPermission(user, "system.settings.manage");
}

async function fileReferenceOwners(
  store: ReturnType<typeof getStore>,
  references: Array<{ entityType: string; entityId: string }>
) {
  const owners: Array<{ ownerId: string; teamId: string; label: string }> = [];
  for (const reference of references) {
    if (reference.entityType === "order") {
      const order = store.orders.find((item) => item.id === reference.entityId);
      if (order) owners.push({ ownerId: order.ownerId, teamId: order.teamId, label: `订单 ${order.orderNo || order.id}` });
      continue;
    }
    if (reference.entityType === "customer") {
      const customer = store.customers.find((item) => item.id === reference.entityId);
      if (customer) owners.push({ ownerId: customer.ownerId, teamId: customer.teamId, label: customer.company });
      continue;
    }
    if (reference.entityType === "lead") {
      const lead = store.leads.find((item) => item.id === reference.entityId);
      if (lead) owners.push({ ownerId: lead.ownerId, teamId: lead.teamId, label: lead.company });
      continue;
    }
    if (reference.entityType === "supplier") {
      // 供应商在独立表里，只能异步查；查不到（已删除）就按「没有关联业务」处理
      const supplier = await getSupplierRepository()?.findAnyById(reference.entityId);
      if (supplier) owners.push({ ownerId: supplier.ownerId, teamId: supplier.teamId, label: `供应商 ${supplier.code || supplier.company}` });
      continue;
    }
    if (reference.entityType === "kb") {
      const asset = store.knowledgeAssets.find((item) => item.id === reference.entityId);
      if (asset) owners.push({ ownerId: asset.ownerId, teamId: asset.teamId || "", label: asset.title });
    }
  }
  return owners;
}

export async function loadAccessibleFile(user: SessionUser, fileId: string, action: "preview" | "raw" | "manage") {
  const repository = getFileRepository();
  if (!repository) return { ok: false as const, error: { status: 503, message: "文件存储未就绪" } };
  const file = await repository.findFile(fileId);
  if (!file) return { ok: false as const, error: { status: 404, message: "文件不存在" } };
  const references = await repository.listReferences(file.id);
  const store = getStore();
  const decision = evaluateFileAccess(user, file, await fileReferenceOwners(store, references), {
    isAdmin: fileIsAdmin(user),
    canSee: (ownerId, teamId) => canSeeOwner(user, ownerId, teamId),
    // 目前没有独立的 file.manage 权限码；管理动作限定为「本人 + 管理员」，
    // 订单侧移除关联仍走 order.manage，两条口子互不放大。
    hasManagePermission: false,
    action
  });
  if (!decision.ok) return { ok: false as const, error: { status: decision.code || 403, message: decision.reason } };
  return { ok: true as const, repository, file, decision, references };
}

export function getProviderConnection(user: SessionUser, providerId: string): ProviderConnection | undefined {
  return getStore().providerConnections.find((item) =>
    item.providerId === providerId
    && item.ownerId === user.id
    && item.teamId === user.teamId
    && item.scope === "personal"
  );
}

const contactResearchResultSchema = z.object({
  contacts: z.array(z.object({
    name: z.string().trim().max(160).optional().default(""),
    title: z.string().trim().max(160).optional().default(""),
    channel: z.string().trim().max(40).optional().default(""),
    value: z.string().trim().max(320),
    sourceUrl: z.string().trim().url().max(1200),
    sourceQuote: z.string().trim().max(1200)
  }).passthrough()).max(20).default([]),
  noResultReason: z.string().trim().max(1000).optional().default("")
}).passthrough();

function normalizedResearchUrl(value: string) {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.toString().replace(/\/$/u, "");
  } catch {
    return "";
  }
}

function contactValueInEvidence(value: string, quote: string) {
  if (value.includes("@")) return quote.toLocaleLowerCase("en-US").includes(value.toLocaleLowerCase("en-US"));
  const valueDigits = value.replace(/\D/gu, "");
  const quoteDigits = quote.replace(/\D/gu, "");
  return valueDigits.length >= 7 && quoteDigits.includes(valueDigits);
}

export function researchContactEvidence(input: {
  company: string;
  payload: unknown;
  sourceId: string;
  sourceLabel: string;
  sourceKind: "web_search" | "local_runner";
  allowedUrls?: string[];
}) {
  const parsed = contactResearchResultSchema.parse(input.payload);
  const allowedUrls = input.allowedUrls?.map(normalizedResearchUrl).filter(Boolean);
  const contacts: ExtractedWebsiteContact[] = [];
  for (const item of parsed.contacts) {
    const sourceUrl = normalizedResearchUrl(item.sourceUrl);
    if (!sourceUrl || !nativeResearchCitationAllowed(sourceUrl)) continue;
    if (allowedUrls?.length && !allowedUrls.includes(sourceUrl)) continue;
    if (!contactValueInEvidence(item.value, item.sourceQuote)) continue;
    const channels = contactChannelsFromText(item.value);
    const whatsapp = /whatsapp/iu.test(item.channel) ? channels.phones : [];
    const phones = whatsapp.length ? [] : channels.phones;
    if (!channels.emails.length && !phones.length && !whatsapp.length) continue;
    contacts.push({
      kind: item.name ? "person" : "company",
      name: item.name || input.company,
      title: item.title || (item.name ? "公开联系人" : "公司公开联系"),
      emails: channels.emails,
      phones,
      whatsapp,
      source: input.sourceId,
      sourceLabel: input.sourceLabel,
      sourceKind: input.sourceKind,
      confidence: input.sourceKind === "web_search" ? 72 : 64,
      verificationStatus: "syntax_valid",
      observedAt: new Date().toISOString(),
      reasonCodes: [input.sourceKind === "web_search"
        ? "CONTACT_NATIVE_WEB_SEARCH_CITED"
        : "CONTACT_RUNNER_RESEARCH_CITED"],
      evidenceExcerpt: item.sourceQuote,
      corroboratedSources: [{
        sourceId: input.sourceId,
        sourceLabel: input.sourceLabel,
        evidenceUrl: sourceUrl
      }],
      evidenceUrl: sourceUrl
    });
  }
  return { contacts, noResultReason: parsed.noResultReason };
}

export function contactResearchPrompt(candidate: WebsiteOpportunity) {
  return [
    `Research public business contact details for: ${candidate.company}`,
    `Country or region: ${candidate.country || "unknown"}`,
    `Known official website: ${candidate.website || "not confirmed"}`,
    `Business: ${candidate.business || "unknown"}`,
    "Use public web search and cite the exact HTTPS page where every email, telephone or WhatsApp number appears.",
    "Only research companies outside China, Hong Kong, Macau and Taiwan. Do not use .cn, .hk, .mo or .tw websites.",
    "Do not log in, bypass CAPTCHA, automatically collect content from social networks, download files or invent likely email patterns.",
    "Prefer the official company website, official business directory API results and regulator or chamber pages.",
    "Return only one JSON object with this shape:",
    '{"contacts":[{"name":"","title":"","channel":"email|phone|whatsapp","value":"","sourceUrl":"https://...","sourceQuote":"exact text containing the contact value"}],"noResultReason":""}',
    "If no contact value has an exact source quote and URL, return an empty contacts array and explain why."
  ].join("\n");
}

export function contactSearchAdjustment(errorCode = "", message = "") {
  const value = `${errorCode} ${message}`;
  if (/401|403|auth|key|认证|密钥/iu.test(value)) return "请在 AI 配置中检查 API Key、账号权限和 Base URL 后重新测试连接。";
  if (/429|quota|rate|额度|限流/iu.test(value)) return "请检查模型额度或稍后重试；批量查询时建议减少单次客户数量。";
  if (/timeout|timed|超时|network|fetch|连接/iu.test(value)) return "请检查网络和模型服务状态，适当降低批量数量后重试。";
  if (/web search|工具|tool/iu.test(value)) return "当前模型可能不支持 Web Search，请改用支持 Responses API 联网工具的 OpenAI 模型。";
  return "请检查 AI 模型配置和联网能力；失败不会阻塞官网及 Runner 继续补漏。";
}

export async function contactRunnerPlan(user: SessionUser) {
  const service = getLocalRunnerService();
  if (!service) return {
    configured: false,
    message: "当前数据库运行模式未启用本地 Runner 服务",
    suggestion: "部署 MySQL 版集成服务后，在集成中心配对 Good Job Runner。",
    service: null,
    runner: null
  };
  try {
    const runners = await service.runners(user);
    const runner = runners.find((item) =>
      item.online
      && item.capabilities.includes("codex")
      && item.capabilities.includes("browser")
      && item.workspaces.length
    ) || null;
    return runner ? {
      configured: true,
      message: `等待 ${runner.displayName} 执行深度补漏`,
      suggestion: "",
      service,
      runner
    } : {
      configured: false,
      message: "没有同时具备 Codex 与独立浏览器能力的在线 Runner",
      suggestion: "请在集成中心启动并配对 Good Job Runner，确认 Codex CLI 和独立浏览器均显示在线。",
      service,
      runner: null
    };
  } catch (error) {
    return {
      configured: false,
      message: error instanceof Error ? `Runner 状态读取失败：${error.message}` : "Runner 状态读取失败",
      suggestion: "请检查集成中心和 Runner 服务连接。",
      service,
      runner: null
    };
  }
}
