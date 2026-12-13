// 服务商台账、证据合并、机会持久化、目录状态
import { getAiConfig, getAiConfigs, normalizeWebsite } from "./ai-config.js";
import { hasManualProspectState, isSameProviderOpportunity, mergeProviderEvidence } from "./contact-enrichment.js";
import { getProviderConnection } from "./files.js";
import {
  aiLeadFinderReadiness,
  aiWebSearchPolicy,
  webSearchFailureSuggestion
} from "../ai-web-search-policy.js";
import { decryptProviderConfiguration, validateProviderCredentialSecurity } from "../credential-security.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { defaultSearchProviderIdsFor, LEAD_PROVIDERS, type LeadProvider, providerMeta } from "../lead-providers.js";
import { createProviderExecutionContext, executeProviderEnrich, providerRequiresKey } from "../provider-runtime.js";
import { generateCustomerIntelligenceSuggestion } from "../customer-intelligence.js";
import { withProspectVerificationReport } from "../prospect-verification.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

interface LeadFinderIncrementalStats {
  rawCount: number;
  returnedCount: number;
  deduplicatedCount: number;
  existingFilteredCount: number;
  newCount: number;
  evidenceUpdatedCount: number;
  multiSourceMergedCount: number;
  unchangedCount: number;
  excludedCount: number;
}

function providerEvidenceKeys(evidence: ProviderEvidenceSnapshot[] = []) {
  return new Set(evidence.map((item) =>
    `${item.providerId}:${item.providerRecordId || item.payloadHash}:${item.payloadHash}`
  ));
}

function providerEvidenceSources(evidence: ProviderEvidenceSnapshot[] = []) {
  return new Set(evidence.map((item) => item.providerId).filter(Boolean));
}

function providerOpportunityDetailsChanged(
  existing: WebsiteOpportunity,
  incoming: WebsiteOpportunity
) {
  return [
    "company",
    "business",
    "country",
    "website",
    "contact",
    "contactInfo",
    "description"
  ].some((key) =>
    String(existing[key as keyof WebsiteOpportunity] || "").trim()
      !== String(incoming[key as keyof WebsiteOpportunity] || "").trim()
  );
}

export function persistProviderOpportunities(
  opportunities: WebsiteOpportunity[],
  inputStats: Pick<LeadFinderIncrementalStats, "rawCount" | "deduplicatedCount"> & {
    existingFilteredCount?: number;
  }
) {
  const store = getStore();
  const incrementalStats: LeadFinderIncrementalStats = {
    existingFilteredCount: 0,
    ...inputStats,
    returnedCount: opportunities.length,
    newCount: 0,
    evidenceUpdatedCount: 0,
    multiSourceMergedCount: 0,
    unchangedCount: 0,
    excludedCount: 0
  };
  // 逐项状态：调用方需要知道「哪些是本轮真正新增/有新证据的」，否则把整份返回当成本轮候选
  // 会把历史候选再送去背调、写信（2026-11-22 把查重名录移出提示词后尤为关键）。
  const newIds = new Set<string>();
  const changedIds = new Set<string>();
  const unchangedIds = new Set<string>();
  const persistedOpportunities = opportunities.map((item) => {
    withProspectVerificationReport(item);
    const existing = store.websiteOpportunities.find((row) => isSameProviderOpportunity(row, item));
    if (!existing) {
      store.websiteOpportunities.unshift(item);
      newIds.add(item.id);
      incrementalStats.newCount += 1;
      if (providerEvidenceSources(item.sourceEvidence).size > 1) {
        incrementalStats.multiSourceMergedCount += 1;
      }
      return item;
    }
    if (existing.status === "excluded") {
      incrementalStats.excludedCount += 1;
    }
    const existingEvidenceKeys = providerEvidenceKeys(existing.sourceEvidence);
    const existingEvidenceSources = providerEvidenceSources(existing.sourceEvidence);
    const sourceEvidence = mergeProviderEvidence(existing.sourceEvidence, item.sourceEvidence);
    const mergedEvidenceKeys = providerEvidenceKeys(sourceEvidence);
    const mergedEvidenceSources = providerEvidenceSources(sourceEvidence);
    const evidenceUpdated = mergedEvidenceKeys.size > existingEvidenceKeys.size;
    const detailsUpdated = providerOpportunityDetailsChanged(existing, item);
    if (evidenceUpdated) incrementalStats.evidenceUpdatedCount += 1;
    else if (existing.status !== "excluded") incrementalStats.unchangedCount += 1;
    if (existing.status !== "excluded") {
      if (evidenceUpdated || detailsUpdated) changedIds.add(existing.id);
      else unchangedIds.add(existing.id);
    }
    if (mergedEvidenceSources.size > existingEvidenceSources.size) {
      incrementalStats.multiSourceMergedCount += 1;
    }
    const confidence = Math.max(existing.confidence || 0, item.confidence || 0);
    const manualState = hasManualProspectState(existing);
    const reportNeedsRefresh = evidenceUpdated
      || (!manualState && detailsUpdated)
      || !existing.verificationReport;
    const existingVerificationReport = existing.verificationReport;
    if (existing.customerId && (evidenceUpdated || detailsUpdated)) {
      const customer = store.customers.find((row) =>
        row.id === existing.customerId
        && row.teamId === existing.teamId
        && row.ownerId === existing.ownerId
      );
      if (customer) {
        generateCustomerIntelligenceSuggestion(store, {
          customer,
          candidate: {
            ...existing,
            ...item,
            id: existing.id,
            teamId: existing.teamId,
            ownerId: existing.ownerId,
            customerId: existing.customerId,
            leadId: existing.leadId,
            dealId: existing.dealId,
            tenantProspectId:
              existing.tenantProspectId || item.tenantProspectId,
            organizationId:
              existing.organizationId || item.organizationId,
            sourceEvidence
          },
          sourceEventId: sourceEvidence.at(-1)?.payloadHash,
          observedAt: new Date().toISOString()
        });
      }
    }
    if (manualState) {
      // 人工改过的候选不整体覆盖，但**空着的联系方式要补**：否则老候选会永远停在
      // 「待维护」，CLI 再次找到决策人/采购人邮箱也写不进去（用户会以为获客没生效）。
      if (!existing.contactInfo && item.contactInfo) existing.contactInfo = item.contactInfo;
      if ((!existing.contact || existing.contact === "待维护") && item.contact) existing.contact = item.contact;
      if (!existing.extractedContacts?.length && item.extractedContacts?.length) existing.extractedContacts = item.extractedContacts;
      existing.sourceEvidence = sourceEvidence;
      existing.confidence = confidence;
      existing.searchReport = item.searchReport || prospectSearchReport({
        ...existing,
        sourceEvidence
      });
      if (reportNeedsRefresh) withProspectVerificationReport(existing);
      return existing;
    }
    Object.assign(existing, item, {
      id: existing.id,
      status: existing.status,
      customerId: existing.customerId,
      dealId: existing.dealId,
      leadId: existing.leadId,
      createdAt: existing.createdAt,
      sourceEvidence,
      confidence,
      verificationReport: existingVerificationReport
    });
    if (reportNeedsRefresh) withProspectVerificationReport(existing);
    return existing;
  });
  return { opportunities: persistedOpportunities, incrementalStats, newIds, changedIds, unchangedIds };
}

export function readProviderConnectionConfiguration(connection?: ProviderConnection) {
  if (!connection) {
    return {
      configuration: { apiKey: "", baseUrl: "" },
      readable: true
    };
  }
  try {
    return {
      configuration: decryptProviderConfiguration(connection, connection.configurationEncrypted),
      readable: true
    };
  } catch {
    return {
      configuration: { apiKey: "", baseUrl: "" },
      readable: false
    };
  }
}

export function providerCatalogByCode(code: string) {
  return getStore().providerCatalog.find((item) => item.code === code);
}

function catalogProviderMeta(provider: LeadProvider) {
  const catalog = providerCatalogByCode(provider.id);
  const licensePolicy = catalog?.licensePolicy || {};
  return {
    ...providerMeta(provider),
    name: catalog?.name || provider.name,
    category: catalog?.category || provider.category,
    capabilities: catalog?.capabilities || provider.capabilities,
    docsUrl: catalog?.officialDocsUrl || provider.docsUrl,
    defaultBaseUrl: catalog?.baseUrl || provider.defaultBaseUrl || "",
    accessMode: catalog?.accessMode || provider.accessMode,
    tier: licensePolicy.tier === "free" || licensePolicy.tier === "byok_free" || licensePolicy.tier === "paid"
      ? licensePolicy.tier
      : provider.tier,
    requiresKey: providerRequiresKey(provider, catalog),
    optionalKey: Boolean(provider.optionalKey || licensePolicy.optionalKey),
    keyHint: typeof licensePolicy.keyHint === "string" ? licensePolicy.keyHint : provider.keyHint,
    costNote: typeof licensePolicy.costNote === "string" ? licensePolicy.costNote : provider.costNote
  };
}

function providerStatusFor(user: SessionUser, provider: LeadProvider) {
  const connection = getProviderConnection(user, provider.id);
  const connectionRead = readProviderConnectionConfiguration(connection);
  const configuration = connectionRead.configuration;
  const meta = catalogProviderMeta(provider);
  const catalogEnabled = providerCatalogByCode(provider.id)?.status === "active";
  const automated = meta.accessMode === "api";
  const hasKey = !meta.requiresKey || Boolean(configuration.apiKey);
  const connectionEnabled = !automated
    ? true
    : meta.requiresKey
    ? Boolean(connectionRead.readable && connection?.status === "active" && configuration.apiKey)
    : connection ? connectionRead.readable && connection.status === "active" : true;
  return {
    ...meta,
    hasApiKey: Boolean(configuration.apiKey),
    ready: automated ? hasKey : true,
    enabled: catalogEnabled && connectionEnabled,
    lastTestStatus: connection && !connectionRead.readable
      ? "failed"
      : connection?.lastHealthStatus || (!automated || !meta.requiresKey ? "passed" : "untested"),
    lastTestMessage: connection && !connectionRead.readable
      ? "连接凭据不可读取，请重新保存"
      : connection?.lastHealthMessage || (!automated ? "请使用官方入口核实后返回解析结果链接" : ""),
    lastTestAt: connection?.lastHealthAt || "",
    usage: connection?.usage || ""
  };
}

export function aiSearchStatus(user: SessionUser) {
  const configured = getAiConfigs(user).find((item) =>
    item.enabled && Boolean(item.apiKey)
  );
  const config = getAiConfig(user, "leadFinder");
  const externalWebsiteProviders = LEAD_PROVIDERS
    .filter((provider) => ["brave", "serper", "serpapi", "google_places"].includes(provider.id))
    .map((provider) => providerStatusFor(user, provider))
    .filter((status) => status.ready && status.enabled);
  const readiness = config
    ? aiLeadFinderReadiness(config, externalWebsiteProviders.length > 0)
    : null;
  const ready = Boolean(readiness?.ready);
  const catalog = providerCatalogByCode("ai_search");
  const enabled = ready && catalog?.status === "active";
  const licensePolicy = catalog?.licensePolicy || {};
  return {
    id: "ai_search",
    name: catalog?.name || "AI 搜索",
    tier: "ai" as const,
    category: (catalog?.category || "ai") as "ai",
    accessMode: "api" as const,
    recommended: false,
    requiresKey: false,
    capabilities: catalog?.capabilities || ["ai", "company"],
    docsUrl: catalog?.officialDocsUrl || "",
    keyHint: typeof licensePolicy.keyHint === "string"
      ? licensePolicy.keyHint
      : "使用「AI 模型配置」中已启用并勾选自动获客的模型，无需在此另填 Key。",
    defaultBaseUrl: catalog?.baseUrl || "",
    costNote: typeof licensePolicy.costNote === "string"
      ? licensePolicy.costNote
      : "调用你配置的 AI 模型直接生成候选公司，结果需人工核实。",
    hasApiKey: Boolean(configured),
    ready,
    enabled,
    lastTestStatus: ready ? "passed" : config?.lastTestStatus || "untested",
    lastTestMessage: readiness?.message
      || (configured
        ? `模型已配置：${configured.model || configured.name}，请启用“自动获客”用途`
        : "请先在「AI 模型配置」保存并启用模型"),
    lastTestAt: config?.webSearchTestAt || config?.lastTestAt || "",
    usage: ""
  };
}

export function allProviderStatuses(user: SessionUser) {
  return [aiSearchStatus(user), ...LEAD_PROVIDERS.map((provider) => providerStatusFor(user, provider))];
}

export function prospectSearchReport(
  opportunity: WebsiteOpportunity
): NonNullable<WebsiteOpportunity["searchReport"]> {
  if (opportunity.searchReport) return opportunity.searchReport;
  const evidence = opportunity.sourceEvidence || [];
  const contactSources = (opportunity.extractedContacts || [])
    .flatMap((contact) => contact.corroboratedSources || [])
    .map((source) => source.evidenceUrl)
    .filter(Boolean);
  const verifiedFields = [...new Set(evidence.flatMap((item) => item.matchedFields || []))];
  const checkedSources = evidence.slice(0, 20).map((item) => ({
    url: normalizeWebsite(item.sourceUrl || item.officialWebsite || ""),
    title: item.providerId || opportunity.sourceLabel || "公开来源",
    authenticity: item.sourceLevel === "official"
      ? "official" as const
      : item.sourceLevel === "corroborated"
        ? "reputable_directory" as const
        : "search_result" as const,
    verifiedFields: item.matchedFields || [],
    finding: item.evidenceSummary || "公开来源记录"
  }));
  const sourceAuthenticity = checkedSources.some((source) => source.authenticity === "official")
    ? "official_confirmed"
    : checkedSources.length >= 2
      ? "multi_source_supported"
      : checkedSources.length === 1
        ? "single_source_supported"
        : "unknown";
  const hasContact = Boolean(opportunity.contactInfo?.trim() && contactSources.length);
  return {
    summary: [
      checkedSources.length ? `已核验 ${checkedSources.length} 个来源` : "来源待补全",
      verifiedFields.length ? `字段：${verifiedFields.join("、")}` : "",
      hasContact ? "联系方式有来源" : "联系方式待补"
    ].filter(Boolean).join("；"),
    sourceAuthenticity,
    verifiedFields,
    checkedSources,
    contactFinding: {
      status: hasContact ? "source_confirmed" : "missing",
      value: hasContact ? opportunity.contactInfo : "",
      sourceUrl: contactSources[0] || ""
    },
    nextAction: hasContact ? "复核来源后可加入搜客清单" : "优先补充公开联系方式"
  };
}

export function websiteDomainKey(raw: string) {
  if (!raw) return "";
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return raw.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0].toLowerCase();
  }
}

export function shouldArchiveTodo(todo: Todo, now = new Date()) {
  if (todo.historyAt) return false;
  if (todo.reminderRuleId && !todo.done) return false;
  const parsed = parseDueDate(todo.dueAt, todo.createdAt);
  if (!parsed) return false;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return parsed < today;
}

export function archiveExpiredTodos(todos: Todo[], now = new Date()) {
  const archiveTime = now.toISOString();
  const archived = todos.filter((todo) => shouldArchiveTodo(todo, now));
  archived.forEach((todo) => {
    todo.historyAt = archiveTime;
    todo.status = "pending";
    todo.pinState = "";
  });
  return archived;
}

function parseDueDate(value: string, fallbackCreatedAt?: string) {
  const text = value.trim();
  const exact = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (exact) return new Date(Number(exact[1]), Number(exact[2]) - 1, Number(exact[3]));
  const now = fallbackCreatedAt ? new Date(fallbackCreatedAt) : new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (text.includes("昨天")) return new Date(today.getTime() - 86400000);
  if (text.includes("前天")) return new Date(today.getTime() - 86400000 * 2);
  if (!text) return today;
  if (text.includes("今天") || /^(\d{1,2}):(\d{2})$/.test(text)) return today;
  if (text.includes("明天")) return new Date(today.getTime() + 86400000);
  return fallbackCreatedAt ? today : null;
}

export function scheduleMidnightTodoArchive() {
  const run = async () => {
    const store = getStore();
    const archived = archiveExpiredTodos(store.todos, new Date());
    if (archived.length) {
      await store.persist();
      console.log(`GoodJob CRM archived ${archived.length} todos into history`);
    }
    schedule();
  };
  const schedule = () => {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 3);
    const delay = Math.max(1000, next.getTime() - now.getTime());
    windowlessSetTimeout(() => void run(), delay);
  };
  schedule();
}

function windowlessSetTimeout(callback: () => void, delay: number) {
  setTimeout(callback, delay);
}

export function nextTodoSortOrder(todos: Todo[], ownerId: string) {
  const scoped = todos.filter((todo) => todo.ownerId === ownerId);
  return Math.min(0, ...scoped.map((todo) => typeof todo.sortOrder === "number" ? todo.sortOrder : 0)) - 1;
}
