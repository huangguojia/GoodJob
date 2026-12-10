// 联系人富化：原生研究、网站探测、调度
import { getAiConfig, websiteContactAiExtractor } from "./ai-config.js";
import { contactResearchPrompt, contactRunnerPlan, contactSearchAdjustment, getProviderConnection, researchContactEvidence } from "./files.js";
import { persistCandidateChanges } from "./http.js";
import { providerCatalogByCode, websiteDomainKey } from "./provider-runtime.js";
import { nativeResearchCitationAllowed, nativeResearchCountryBlocked } from "./research/background.js";
import {
  callAiModel,
  callAiModelResilient,
  callAiModelWithWebSearch,
  extractJsonObject
} from "../ai-model-runtime.js";
import {
  aiLeadFinderReadiness,
  aiWebSearchPolicy,
  webSearchFailureSuggestion
} from "../ai-web-search-policy.js";
import { aiWebsiteCitationsToProviderRecords } from "../prospect-ai-website-discovery.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { defaultSearchProviderIdsFor, LEAD_PROVIDERS, type LeadProvider, providerMeta } from "../lead-providers.js";
import { ProviderContractError, providerErrorFromUnknown, type ProviderRecord } from "../provider-contract.js";
import { createProviderExecutionContext, executeProviderEnrich, providerRequiresKey } from "../provider-runtime.js";
import { contactChannelsFromText, contactEnrichmentSource, createContactEnrichmentAttempt, mergeProspectContactEvidence, mergeWebsiteProbeCandidateProgress, providerContactEvidence, refreshContactEnrichmentAttempt } from "../prospect-contact-enrichment.js";
import { discoverProspectWebsite } from "../prospect-website-discovery.js";
import { expireStaleWebsiteProbeAttempts, queueWebsiteProbe, WebsiteProbeError } from "../website-probe.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

const activeContactEnrichmentRuns = new Map<string, Promise<void>>();

function contactEnrichmentProviders(user: SessionUser) {
  // 只要"能补出邮箱"（capabilities 含 email）且实现了 enrich，就进入补全通道；
  // 不再硬卡 category === "email"——Apollo / PDL 的 category 是 company，但同样能补联系人。
  return LEAD_PROVIDERS.filter((provider) =>
    provider.capabilities.includes("email") && Boolean(provider.enrich)
  ).flatMap((provider) => {
    const catalog = providerCatalogByCode(provider.id);
    if (!catalog || catalog.status !== "active" || catalog.accessMode !== "api") return [];
    const connection = getProviderConnection(user, provider.id);
    return [{
      provider,
      catalog,
      connection,
      configured: !providerRequiresKey(provider, catalog)
        || Boolean(connection?.status === "active")
    }];
  });
}

function websiteContactSourceProgress(
  candidate: WebsiteOpportunity,
  attemptId: string
) {
  const attempt = candidate.contactEnrichmentAttempts?.find((item) =>
    item.id === attemptId
  );
  const source = attempt && contactEnrichmentSource(attempt, "website_probe");
  const probe = candidate.websiteProbeAttempts?.[0];
  if (!attempt || !source || !probe) return;
  source.startedAt ||= probe.startedAt || probe.createdAt;
  const websiteContacts = (candidate.extractedContacts || []).filter((contact) =>
    contact.source === "website_probe"
    && (contact.emails.length || contact.phones.length || contact.whatsapp.length)
  );
  source.contactCount = websiteContacts.length;
  if (probe.status === "queued" || probe.status === "running") {
    source.status = probe.status;
    source.outcome = "pending";
    source.message = probe.events.at(-1)?.message || "正在核验境外官网公开资料";
  } else {
    source.completedAt = probe.completedAt || new Date().toISOString();
    if (["policy_blocked", "robots_denied"].includes(probe.outcome)) {
      source.status = "blocked";
      source.outcome = "policy_blocked";
    } else if (probe.outcome === "interrupted") {
      source.status = "failed";
      source.outcome = "timed_out";
      source.suggestion = "后台任务已中断，可点击继续查找联系人重新执行；这不代表官网不可访问。";
    } else if (["unreachable", "rate_limited", "circuit_open"].includes(probe.outcome)) {
      source.status = "failed";
      source.outcome = "provider_failed";
    } else {
      source.status = "completed";
      source.outcome = websiteContacts.length ? "contact_found" : "no_contact";
    }
    source.message = websiteContacts.length
      ? `境外官网取得 ${websiteContacts.length} 条公开联系方式`
      : probe.failureMessage || (probe.outcome === "no_evidence"
        ? "官网已验证，但公开页面未提供可用联系方式"
        : "官网验证结束，未取得可用联系方式");
  }
  refreshContactEnrichmentAttempt(candidate, attempt);
}

function contactAttemptContext(candidateId: string, attemptId: string) {
  const store = getStore();
  const candidate = store.websiteOpportunities.find((item) => item.id === candidateId);
  const attempt = candidate?.contactEnrichmentAttempts?.find((item) => item.id === attemptId);
  return candidate && attempt ? { store, candidate, attempt } : null;
}

async function persistContactAttempt(candidate: WebsiteOpportunity, attempt: NonNullable<WebsiteOpportunity["contactEnrichmentAttempts"]>[number]) {
  refreshContactEnrichmentAttempt(candidate, attempt);
  await persistCandidateChanges(getStore(), [candidate], false);
}

async function executeNativeContactResearch(
  user: SessionUser,
  candidateId: string,
  attemptId: string,
  config: AiModelConfig
) {
  let context = contactAttemptContext(candidateId, attemptId);
  let source = context && contactEnrichmentSource(context.attempt, "native_web_search");
  if (!context || !source || source.status === "skipped") return;
  const startedAt = new Date().toISOString();
  source.status = "running";
  source.startedAt = startedAt;
  source.message = "正在通过模型原生 Web Search 查询公开联系方式和引用页面";
  await persistContactAttempt(context.candidate, context.attempt);
  try {
    const current = contactAttemptContext(candidateId, attemptId);
    if (!current) return;
    const result = await callAiModelWithWebSearch(
      config,
      contactResearchPrompt(current.candidate),
      10_000,
      undefined,
      50_000
    );
    context = contactAttemptContext(candidateId, attemptId);
    source = context && contactEnrichmentSource(context.attempt, "native_web_search");
    if (!context || !source) return;
    source.completedAt = new Date().toISOString();
    source.evidenceUrls = result.citations
      .map((item) => item.url)
      .filter(nativeResearchCitationAllowed)
      .slice(0, 10);
    if (!result.usedSearch) {
      source.status = "failed";
      source.outcome = "provider_failed";
      source.errorCode = "WEB_SEARCH_TOOL_NOT_USED";
      source.message = "模型返回了文本，但没有执行 Web Search 工具，结果未采信";
      source.suggestion = "请改用支持 OpenAI Responses API Web Search 的模型，并在 AI 配置中重新测试。";
    } else if (!source.evidenceUrls.length) {
      source.status = "completed";
      source.outcome = "no_contact";
      source.message = "联网搜索已完成，但没有返回符合境外策略的 HTTPS 引用";
      source.suggestion = "请确认公司名称、国家和官网是否准确，或启用 Runner 深度补漏。";
    } else {
      const parsed = researchContactEvidence({
        company: context.candidate.company,
        payload: extractJsonObject(result.content),
        sourceId: "native_web_search",
        sourceLabel: config.name || "AI 联网搜索",
        sourceKind: "web_search",
        allowedUrls: source.evidenceUrls
      });
      context.candidate.extractedContacts = mergeProspectContactEvidence(
        context.candidate.extractedContacts || [],
        parsed.contacts
      );
      const preferred = parsed.contacts[0];
      if (preferred && !context.candidate.contactInfo) {
        context.candidate.contactInfo = preferred.emails[0] || preferred.whatsapp[0] || preferred.phones[0] || "";
      }
      if (preferred?.kind === "person" && (!context.candidate.contact || context.candidate.contact === "待维护")) {
        context.candidate.contact = preferred.name;
      }
      source.status = "completed";
      source.outcome = parsed.contacts.length ? "contact_found" : "no_contact";
      source.contactCount = parsed.contacts.length;
      source.message = parsed.contacts.length
        ? `联网搜索取得 ${parsed.contacts.length} 条带引用的联系方式`
        : parsed.noResultReason || "联网搜索有引用，但没有联系方式同时具备原文和来源网址";
      source.suggestion = parsed.contacts.length
        ? ""
        : "请核对公司名称和国家；系统将继续验证官网，并在可用时交给 Runner 深度补漏。";
    }
    await persistContactAttempt(context.candidate, context.attempt);
  } catch (error) {
    context = contactAttemptContext(candidateId, attemptId);
    source = context && contactEnrichmentSource(context.attempt, "native_web_search");
    if (!context || !source) return;
    const failure = providerErrorFromUnknown(error, "search");
    source.status = "failed";
    source.outcome = /timeout|abort/iu.test(`${failure.code} ${failure.publicMessage}`) ? "timed_out" : "provider_failed";
    source.completedAt = new Date().toISOString();
    source.errorCode = failure.code;
    source.retryable = failure.retryable;
    source.retryAfterAt = failure.retryAfterAt;
    source.message = failure.publicMessage;
    source.suggestion = contactSearchAdjustment(failure.code, failure.publicMessage);
    await persistContactAttempt(context.candidate, context.attempt);
  }
}

async function ensureContactResearchWebsite(
  user: SessionUser,
  candidateId: string,
  attemptId: string,
  config: AiModelConfig | null
) {
  let context = contactAttemptContext(candidateId, attemptId);
  if (!context || /^https:\/\//iu.test(context.candidate.website || "")) return;
  const source = contactEnrichmentSource(context.attempt, "website_probe");
  if (source) {
    source.status = "running";
    source.startedAt ||= new Date().toISOString();
    source.message = config
      ? "候选缺少可信官网，正在通过联网搜索确认官网"
      : "候选缺少可信官网，且没有配置可用的联网搜索模型";
    await persistContactAttempt(context.candidate, context.attempt);
  }
  context = contactAttemptContext(candidateId, attemptId);
  if (!context) return;
  await discoverProspectWebsite({
    candidate: context.candidate,
    runId: `${context.attempt.runId}:contact-website`,
    search: config ? async ({ candidate, runId }) => {
      try {
        const result = await callAiModelWithWebSearch(config, [
          `Find the official website for ${candidate.company}.`,
          `Country or region: ${candidate.country || "unknown"}.`,
          "Cite only the company's own official HTTPS website. Do not cite directories, social networks or marketplaces.",
          "Do not use China, Hong Kong, Macau or Taiwan websites. If uncertain, return no website."
        ].join("\n"), 4_000, undefined, 40_000);
        return {
          providerId: "openai_web_search",
          records: result.usedSearch
            ? aiWebsiteCitationsToProviderRecords(candidate, result.citations.filter((item) => nativeResearchCitationAllowed(item.url)))
            : [],
          ...(!result.usedSearch ? {
            errorCode: "WEBSITE_WEB_SEARCH_TOOL_NOT_USED",
            errorMessage: "模型未执行 Web Search 工具"
          } : {})
        };
      } catch (error) {
        const failure = providerErrorFromUnknown(error, "search");
        return { providerId: "openai_web_search", records: [], errorCode: failure.code, errorMessage: failure.publicMessage };
      }
    } : undefined,
    persist: async (candidate) => persistCandidateChanges(getStore(), [candidate], false)
  });
}

async function executeRunnerContactResearch(
  user: SessionUser,
  candidateId: string,
  attemptId: string,
  plan: Awaited<ReturnType<typeof contactRunnerPlan>>
) {
  let context = contactAttemptContext(candidateId, attemptId);
  let source = context && contactEnrichmentSource(context.attempt, "codex_runner");
  if (!context || !source || !plan.configured || !plan.service || !plan.runner) return;
  refreshContactEnrichmentAttempt(context.candidate, context.attempt);
  if (context.attempt.recommendedContact) {
    source.status = "skipped";
    source.outcome = "not_needed";
    source.completedAt = new Date().toISOString();
    source.message = "前序来源已取得可用联系方式，无需启动 Runner";
    source.suggestion = "";
    await persistContactAttempt(context.candidate, context.attempt);
    return;
  }
  source.status = "running";
  source.startedAt = new Date().toISOString();
  source.message = `正在由 ${plan.runner.displayName} 调用 Codex CLI 深度查询`;
  await persistContactAttempt(context.candidate, context.attempt);
  try {
    context = contactAttemptContext(candidateId, attemptId);
    if (!context) return;
    const task = await plan.service.createTask(user, {
      runnerId: plan.runner.id,
      prompt: contactResearchPrompt(context.candidate),
      workspace: plan.runner.workspaces[0],
      executionMode: "read_only",
      timeoutSeconds: 75
    });
    context = contactAttemptContext(candidateId, attemptId);
    source = context && contactEnrichmentSource(context.attempt, "codex_runner");
    if (!context || !source) return;
    source.taskId = task.id;
    source.message = `Runner 任务 ${task.id} 已排队，等待 Codex CLI 返回带来源的联系方式`;
    await persistContactAttempt(context.candidate, context.attempt);
    const deadline = Math.min(
      Date.now() + 80_000,
      Date.parse(context.attempt.deadlineAt || new Date(Date.now() + 80_000).toISOString())
    );
    let completed: Awaited<ReturnType<typeof plan.service.task>> | null = null;
    while (Date.now() < deadline) {
      const current = await plan.service.task(user, task.id);
      if (["succeeded", "failed", "cancelled"].includes(current.task.status)) {
        completed = current;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    if (!completed) {
      await plan.service.cancel(user, task.id).catch(() => undefined);
      context = contactAttemptContext(candidateId, attemptId);
      source = context && contactEnrichmentSource(context.attempt, "codex_runner");
      if (!context || !source) return;
      source.status = "failed";
      source.outcome = "timed_out";
      source.completedAt = new Date().toISOString();
      source.errorCode = "CODEX_RUNNER_TIMEOUT";
      source.retryable = true;
      source.message = "Codex Runner 超过 80 秒仍未返回，系统已停止等待";
      source.suggestion = "请在集成中心检查 Runner 执行记录、Codex 登录状态和浏览器连接，恢复后再继续查询。";
      await persistContactAttempt(context.candidate, context.attempt);
      return;
    }
    context = contactAttemptContext(candidateId, attemptId);
    source = context && contactEnrichmentSource(context.attempt, "codex_runner");
    if (!context || !source) return;
    source.completedAt = new Date().toISOString();
    if (completed.task.status !== "succeeded") {
      source.status = "failed";
      source.outcome = "provider_failed";
      source.errorCode = completed.task.status === "cancelled" ? "CODEX_RUNNER_CANCELLED" : "CODEX_RUNNER_FAILED";
      source.message = completed.task.errorMessage || `Runner 任务${completed.task.status === "cancelled" ? "已取消" : "执行失败"}`;
      source.suggestion = "请在集成中心查看任务过程；检查 Codex CLI、网络和独立浏览器后重试。";
    } else {
      const parsed = researchContactEvidence({
        company: context.candidate.company,
        payload: extractJsonObject(completed.task.resultText),
        sourceId: "codex_runner",
        sourceLabel: `Codex Runner · ${plan.runner.displayName}`,
        sourceKind: "local_runner"
      });
      context.candidate.extractedContacts = mergeProspectContactEvidence(
        context.candidate.extractedContacts || [],
        parsed.contacts
      );
      const preferred = parsed.contacts[0];
      if (preferred && !context.candidate.contactInfo) {
        context.candidate.contactInfo = preferred.emails[0] || preferred.whatsapp[0] || preferred.phones[0] || "";
      }
      if (preferred?.kind === "person" && (!context.candidate.contact || context.candidate.contact === "待维护")) {
        context.candidate.contact = preferred.name;
      }
      source.status = "completed";
      source.outcome = parsed.contacts.length ? "contact_found" : "no_contact";
      source.contactCount = parsed.contacts.length;
      source.evidenceUrls = [...new Set(parsed.contacts.map((item) => item.evidenceUrl))];
      source.message = parsed.contacts.length
        ? `Codex Runner 取得 ${parsed.contacts.length} 条带原文证据的联系方式`
        : parsed.noResultReason || "Runner 已完成检索，但没有找到同时具备原文和来源网址的联系方式";
      source.suggestion = parsed.contacts.length
        ? ""
        : "请核对企业名称、国家和官网；也可以配置联系人 API 后重新查询。";
    }
    await persistContactAttempt(context.candidate, context.attempt);
  } catch (error) {
    context = contactAttemptContext(candidateId, attemptId);
    source = context && contactEnrichmentSource(context.attempt, "codex_runner");
    if (!context || !source) return;
    source.status = "failed";
    source.outcome = "provider_failed";
    source.completedAt = new Date().toISOString();
    source.errorCode = "CODEX_RUNNER_RESULT_INVALID";
    source.message = error instanceof Error ? error.message : "Runner 返回结果无法解析";
    source.suggestion = "请在集成中心检查 Runner 最终回复是否为规定 JSON，并确认每条联系方式都包含来源网址和原文。";
    await persistContactAttempt(context.candidate, context.attempt);
  }
}

async function executeContactEnrichment(
  user: SessionUser,
  candidateId: string,
  runId: string,
  force = false
) {
  const store = getStore();
  const candidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId
    && item.teamId === user.teamId
    && item.ownerId === user.id
  );
  if (!candidate) return;
  const current = candidate.contactEnrichmentAttempts?.[0];
  if (!force && current && ["queued", "running"].includes(current.status)) return;
  const providers = contactEnrichmentProviders(user);
  const webSearchConfig = getAiConfig(user, "leadFinder");
  const webSearchPolicy = webSearchConfig ? aiWebSearchPolicy(webSearchConfig) : null;
  const webSearchReady = Boolean(
    webSearchConfig?.enabled
    && webSearchConfig.apiKey
    && webSearchConfig.useLeadFinder
    && webSearchPolicy?.ready
  );
  const countryBlocked = nativeResearchCountryBlocked(candidate.country || "");
  const attempt = createContactEnrichmentAttempt({
    candidate,
    runId,
    providerSources: providers.map((item) => ({
      id: item.provider.id,
      label: item.provider.name,
      configured: item.configured
    })),
    includeWebsite: true,
    webSearch: {
      configured: webSearchReady && !countryBlocked,
      label: webSearchConfig?.name || "AI 联网搜索",
      message: countryBlocked
        ? "按合规策略，中国及相关地区不执行自动联网联系人查询"
        : webSearchReady
          ? "等待模型原生 Web Search 查询公开联系方式"
          : webSearchPolicy?.message || "未配置支持 Web Search 的 OpenAI 模型",
      suggestion: countryBlocked
        ? "中国及相关地区请使用已授权的正式数据接口或人工录入。"
        : webSearchReady
          ? ""
          : webSearchPolicy
            ? webSearchFailureSuggestion(webSearchPolicy)
            : "请在 AI 配置中保存并测试支持 Responses API Web Search 的 OpenAI 模型。"
    },
    runner: {
      configured: !countryBlocked,
      label: "Codex Runner 深度补漏",
      message: countryBlocked ? "按合规策略不执行 Runner 联网研究" : "正在检查在线 Runner 与 Codex CLI 能力",
      suggestion: countryBlocked
        ? "中国及相关地区不使用自动网页研究，请改用正式授权接口。"
        : "若未检测到在线设备，系统会给出明确配置入口且不会阻塞其他来源。"
    },
    deadlineMs: 3 * 60_000
  });
  if (countryBlocked) {
    for (const sourceId of ["native_web_search", "website_probe", "codex_runner"]) {
      const source = contactEnrichmentSource(attempt, sourceId);
      if (!source) continue;
      source.status = "blocked";
      source.outcome = "policy_blocked";
      source.completedAt = new Date().toISOString();
      source.errorCode = "CONTACT_RESEARCH_REGION_BLOCKED";
      source.message = "按合规策略，中国及相关地区不执行自动网页联系人研究";
      source.suggestion = "请使用已授权的正式联系人接口或人工录入，并保留数据来源。";
    }
  }
  attempt.status = "running";
  attempt.startedAt = new Date().toISOString();
  for (const source of attempt.sources) {
    if (source.status === "queued" && source.sourceKind === "contact_provider") {
      source.status = "running";
      source.startedAt = attempt.startedAt;
    }
  }
  await persistCandidateChanges(store, [candidate], false);

  const runnerPlan = await contactRunnerPlan(user);
  const runnerContext = contactAttemptContext(candidateId, attempt.id);
  const runnerSource = runnerContext
    ? contactEnrichmentSource(runnerContext.attempt, "codex_runner")
    : null;
  if (runnerContext && runnerSource && !countryBlocked) {
    runnerSource.sourceLabel = runnerPlan.runner
      ? `Codex Runner · ${runnerPlan.runner.displayName}`
      : "Codex Runner 深度补漏";
    runnerSource.message = runnerPlan.message;
    runnerSource.suggestion = runnerPlan.suggestion;
    if (!runnerPlan.configured) {
      runnerSource.status = "skipped";
      runnerSource.outcome = "not_configured";
      runnerSource.completedAt = new Date().toISOString();
    }
    await persistContactAttempt(runnerContext.candidate, runnerContext.attempt);
  }

  const configuredProviders = providers.filter((item) => item.configured);
  const providerResults = await Promise.all(configuredProviders.map(async (item, index) => {
    try {
      const enriched = await executeProviderEnrich({
        provider: item.provider,
        catalog: item.catalog,
        context: createProviderExecutionContext({
          teamId: candidate.teamId,
          ownerId: candidate.ownerId,
          runId,
          providerId: item.provider.id,
          operation: "enrich",
          purpose: "prospect_multi_source_contact_enrichment",
          suffix: `${candidate.id.slice(-10)}-${index}`
        }),
        connection: item.connection,
        credential: item.connection ? undefined : { apiKey: "", baseUrl: "" },
        domain: websiteDomainKey(candidate.website || ""),
        onLogs: (logs) => store.providerRequestLogs.unshift(...logs)
      });
      return { item, enriched, error: null };
    } catch (error) {
      return { item, enriched: null, error: providerErrorFromUnknown(error, "enrich") };
    }
  }));

  const latestCandidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
  );
  const latestAttempt = latestCandidate?.contactEnrichmentAttempts?.find((item) =>
    item.id === attempt.id
  );
  if (!latestCandidate || !latestAttempt) return;
  for (const result of providerResults) {
    const source = contactEnrichmentSource(latestAttempt, result.item.provider.id);
    if (!source) continue;
    source.completedAt = new Date().toISOString();
    if (result.error) {
      source.status = "failed";
      source.outcome = /timeout|abort/iu.test(`${result.error.code} ${result.error.publicMessage}`)
        ? "timed_out"
        : "provider_failed";
      source.message = result.error.publicMessage;
      source.errorCode = result.error.code;
      source.retryable = result.error.retryable;
      source.retryAfterAt = result.error.retryAfterAt;
      source.suggestion = contactSearchAdjustment(result.error.code, result.error.publicMessage);
      continue;
    }
    const enriched = result.enriched;
    const contacts = enriched ? providerContactEvidence({
      company: latestCandidate.company,
      contact: enriched.contact,
      contactInfo: enriched.contactInfo,
      sourceId: result.item.provider.id,
      sourceLabel: result.item.provider.name,
      sourceUrl: enriched.evidence.sourceUrl,
      confidence: enriched.confidence,
      observedAt: enriched.evidence.fetchedAt
    }) : [];
    latestCandidate.extractedContacts = mergeProspectContactEvidence(
      latestCandidate.extractedContacts || [],
      contacts
    );
    if (enriched) {
      latestCandidate.sourceEvidence = mergeProviderEvidence(
        latestCandidate.sourceEvidence,
        [providerEvidenceSnapshot(result.item.provider.id, enriched.evidence)]
      );
      if (!latestCandidate.contactInfo && enriched.contactInfo) {
        latestCandidate.contactInfo = enriched.contactInfo;
      }
      if ((!latestCandidate.contact || latestCandidate.contact === "待维护") && enriched.contact) {
        latestCandidate.contact = enriched.contact;
      }
    }
    source.status = "completed";
    source.outcome = contacts.length ? "contact_found" : "no_contact";
    source.contactCount = contacts.length;
    source.message = contacts.length
      ? `联系人接口取得 ${contacts.length} 条结果`
      : "联系人接口未返回可用联系方式";
    source.suggestion = contacts.length
      ? ""
      : "请检查候选官网域名是否准确，或在集成中心增加其他联系人接口。";
  }
  refreshContactEnrichmentAttempt(latestCandidate, latestAttempt);
  await persistCandidateChanges(store, [latestCandidate], false);

  if (webSearchReady && webSearchConfig && !countryBlocked) {
    await executeNativeContactResearch(user, candidateId, attempt.id, webSearchConfig);
  }
  if (!countryBlocked) {
    await ensureContactResearchWebsite(
      user,
      candidateId,
      attempt.id,
      webSearchReady ? webSearchConfig : null
    );
  }

  // MySQL 持久化会用权威快照替换内存对象；进入官网队列前必须重新取当前引用。
  const websiteCandidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
  );
  const websiteAttempt = websiteCandidate?.contactEnrichmentAttempts?.find((item) =>
    item.id === attempt.id
  );
  const websiteSource = websiteAttempt
    ? contactEnrichmentSource(websiteAttempt, "website_probe")
    : undefined;
  if (!websiteCandidate || !websiteAttempt || !websiteSource) return;
  if (countryBlocked) {
    refreshContactEnrichmentAttempt(websiteCandidate, websiteAttempt);
    await persistCandidateChanges(store, [websiteCandidate], false);
    return;
  }
  if (!/^https:\/\//iu.test(websiteCandidate.website || "")) {
    const discovery = websiteCandidate.websiteDiscoveryAttempts?.[0];
    websiteSource.status = "blocked";
    websiteSource.outcome = "policy_blocked";
    websiteSource.completedAt = new Date().toISOString();
    websiteSource.errorCode = discovery?.reasonCode || "CONTACT_WEBSITE_MISSING";
    websiteSource.message = discovery?.reason || "没有可信官网，无法继续核验公开联系方式";
    websiteSource.suggestion = webSearchReady
      ? "请核对企业名称和国家；当前官网候选未通过名称与域名校验。"
      : "请配置支持 Web Search 的模型或正式搜索 API，也可以人工补充可信官网后继续查询。";
    await persistContactAttempt(websiteCandidate, websiteAttempt);
    await executeRunnerContactResearch(user, candidateId, attempt.id, runnerPlan);
    return;
  }
  websiteSource.status = "running";
  websiteSource.startedAt = new Date().toISOString();
  websiteSource.message = "正在进入境外官网公开资料核验队列";
  refreshContactEnrichmentAttempt(websiteCandidate, websiteAttempt);
  await persistCandidateChanges(store, [websiteCandidate], false);
  const queuedCandidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
  );
  if (!queuedCandidate) return;
  try {
    const queued = await queueWebsiteProbe(
      store,
      queuedCandidate,
      user.id,
      async (changedCandidate) => {
        const latestCandidate = store.websiteOpportunities.find((item) =>
          item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
        );
        if (!latestCandidate) return;
        mergeWebsiteProbeCandidateProgress(latestCandidate, changedCandidate);
        websiteContactSourceProgress(latestCandidate, websiteAttempt.id);
        await persistCandidateChanges(store, [latestCandidate], false);
      },
      { extractPublicContacts: websiteContactAiExtractor(user) }
    );
    if (["completed", "failed"].includes(queued.attempt.status)) {
      const completedCandidate = store.websiteOpportunities.find((item) =>
        item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
      );
      if (completedCandidate) {
        websiteContactSourceProgress(completedCandidate, websiteAttempt.id);
        await persistCandidateChanges(store, [completedCandidate], false);
      }
    }
  } catch (error) {
    const failedCandidate = store.websiteOpportunities.find((item) =>
      item.id === candidateId && item.teamId === user.teamId && item.ownerId === user.id
    );
    const failedAttempt = failedCandidate?.contactEnrichmentAttempts?.find((item) =>
      item.id === websiteAttempt.id
    );
    const failedSource = failedAttempt
      ? contactEnrichmentSource(failedAttempt, "website_probe")
      : undefined;
    if (!failedCandidate || !failedAttempt || !failedSource) return;
    failedSource.status = error instanceof WebsiteProbeError ? "blocked" : "failed";
    failedSource.outcome = error instanceof WebsiteProbeError
      ? "policy_blocked"
      : "provider_failed";
    failedSource.completedAt = new Date().toISOString();
    failedSource.message = error instanceof Error
      ? error.message
      : "境外官网验证未能启动";
    failedSource.errorCode = error instanceof WebsiteProbeError
      ? error.code
      : "CONTACT_WEBSITE_PROBE_FAILED";
    failedSource.suggestion = error instanceof WebsiteProbeError
      ? "请检查官网是否属于境外 HTTPS 站点并允许公开资料核验；系统不会处理受限内容。"
      : "请检查网络、官网地址和后台验证服务后重试。";
    refreshContactEnrichmentAttempt(failedCandidate, failedAttempt);
    await persistCandidateChanges(store, [failedCandidate], false);
  }

  for (let index = 0; index < 10; index += 1) {
    const currentContext = contactAttemptContext(candidateId, attempt.id);
    const currentWebsiteSource = currentContext
      ? contactEnrichmentSource(currentContext.attempt, "website_probe")
      : null;
    if (!currentContext
      || currentContext.attempt.recommendedContact
      || !currentWebsiteSource
      || !["queued", "running"].includes(currentWebsiteSource.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  await executeRunnerContactResearch(user, candidateId, attempt.id, runnerPlan);
}

export function scheduleContactEnrichment(
  user: SessionUser,
  candidateId: string,
  runId: string,
  force = false
) {
  const key = `${user.teamId}:${user.id}:${candidateId}`;
  const active = activeContactEnrichmentRuns.get(key);
  if (active) return active;
  const task = executeContactEnrichment(user, candidateId, runId, force)
    .catch((error) => {
      console.info("[lead-finder] contact enrichment stopped", {
        runId,
        candidateId,
        code: error instanceof ProviderContractError
          ? error.code
          : error instanceof WebsiteProbeError
            ? error.code
            : "UNCLASSIFIED"
      });
    })
    .finally(() => {
      if (activeContactEnrichmentRuns.get(key) === task) {
        activeContactEnrichmentRuns.delete(key);
      }
    });
  activeContactEnrichmentRuns.set(key, task);
  return task;
}

export function providerEvidenceSnapshot(providerId: string, record: ProviderRecord): ProviderEvidenceSnapshot {
  const catalog = providerCatalogByCode(providerId);
  return {
    providerId,
    providerRecordId: record.providerRecordId,
    officialWebsite: record.officialWebsite,
    sourceUrl: record.sourceUrl,
    recordType: record.recordType,
    fetchedAt: record.fetchedAt,
    payloadHash: record.payloadHash,
    evidenceSummary: record.evidenceSummary,
    matchedFields: [...record.matchedFields],
    adapterVersion: record.adapterVersion,
    catalogPolicyVersion: record.catalogPolicyVersion,
    sourceLevel: record.sourceLevel,
    fieldAuthority: Object.fromEntries(
      [...new Set([
        ...record.matchedFields,
        ...(record.providerRecordId ? ["providerRecordId"] : []),
        ...(record.officialWebsite ? ["officialWebsite"] : [])
      ])].map((field) => [
        field,
        catalog?.fieldAuthority?.[field] || "discovery"
      ])
    ),
    retentionPolicyRef: record.retentionPolicyRef
  };
}

export function mergeProviderEvidence(
  current: ProviderEvidenceSnapshot[] = [],
  incoming: ProviderEvidenceSnapshot[] = []
) {
  const merged = new Map<string, ProviderEvidenceSnapshot>();
  for (const evidence of [...current, ...incoming]) {
    const key = `${evidence.providerId}:${evidence.providerRecordId || evidence.payloadHash}:${evidence.payloadHash}`;
    merged.set(key, evidence);
  }
  return [...merged.values()];
}

function providerEvidenceRecordKeys(evidence: ProviderEvidenceSnapshot[] = []) {
  return new Set(evidence
    .filter((item) => item.providerId && item.providerRecordId)
    .map((item) => `${item.providerId}:${item.providerRecordId}`));
}

const providerCountryAliases: Record<string, string> = {
  at: "AT",
  austria: "AT",
  奥地利: "AT",
  au: "AU",
  australia: "AU",
  澳大利亚: "AU",
  be: "BE",
  belgium: "BE",
  比利时: "BE",
  br: "BR",
  brazil: "BR",
  巴西: "BR",
  ca: "CA",
  canada: "CA",
  加拿大: "CA",
  ch: "CH",
  switzerland: "CH",
  瑞士: "CH",
  cn: "CN",
  china: "CN",
  中国: "CN",
  de: "DE",
  germany: "DE",
  deutschland: "DE",
  德国: "DE",
  es: "ES",
  spain: "ES",
  西班牙: "ES",
  fr: "FR",
  france: "FR",
  法国: "FR",
  gb: "GB",
  uk: "GB",
  unitedkingdom: "GB",
  greatbritain: "GB",
  英国: "GB",
  id: "ID",
  indonesia: "ID",
  印度尼西亚: "ID",
  in: "IN",
  india: "IN",
  印度: "IN",
  it: "IT",
  italy: "IT",
  意大利: "IT",
  jp: "JP",
  japan: "JP",
  日本: "JP",
  kr: "KR",
  southkorea: "KR",
  korea: "KR",
  韩国: "KR",
  mx: "MX",
  mexico: "MX",
  墨西哥: "MX",
  my: "MY",
  malaysia: "MY",
  马来西亚: "MY",
  nl: "NL",
  netherlands: "NL",
  holland: "NL",
  荷兰: "NL",
  pl: "PL",
  poland: "PL",
  波兰: "PL",
  ru: "RU",
  russia: "RU",
  俄罗斯: "RU",
  sg: "SG",
  singapore: "SG",
  新加坡: "SG",
  tr: "TR",
  turkey: "TR",
  türkiye: "TR",
  土耳其: "TR",
  tw: "TW",
  taiwan: "TW",
  中国台湾: "TW",
  us: "US",
  usa: "US",
  unitedstates: "US",
  unitedstatesofamerica: "US",
  美国: "US",
  vn: "VN",
  vietnam: "VN",
  越南: "VN"
};

export function normalizeProviderCountry(country: string) {
  const normalized = country
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/[.\s_()-]+/g, "");
  if (!normalized || ["unknown", "未知", "待维护", "n/a", "na"].includes(normalized)) return "";
  return providerCountryAliases[normalized] || normalized;
}

export function normalizeCrmCompanyName(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/&/gu, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(/\s+/gu)
    .filter(Boolean)
    .filter((token) => ![
      "co", "company", "corp", "corporation", "inc", "incorporated",
      "ltd", "limited", "llc", "gmbh", "ag", "bv", "srl", "sa",
      "spa", "pte", "plc", "kg", "oy", "ab", "sas", "sarl",
      "tnhh", "sdn", "bhd", "jsc", "kk", "kabushiki", "kaisha", "pvt", "pty"
    ].includes(token))
    .join(" ")
    .trim();
}

export function isSameProviderOpportunity(existing: WebsiteOpportunity, incoming: WebsiteOpportunity) {
  if (existing.ownerId !== incoming.ownerId || existing.teamId !== incoming.teamId) return false;
  const existingRecordKeys = providerEvidenceRecordKeys(existing.sourceEvidence);
  const incomingRecordKeys = providerEvidenceRecordKeys(incoming.sourceEvidence);
  if (incomingRecordKeys.size > 0
    && [...existingRecordKeys].some((key) => incomingRecordKeys.has(key))) {
    return true;
  }
  const existingDomain = websiteDomainKey(existing.website);
  const incomingDomain = websiteDomainKey(incoming.website);
  const existingCountry = normalizeProviderCountry(existing.country);
  const incomingCountry = normalizeProviderCountry(incoming.country);
  if (Boolean(
    existingDomain
    && incomingDomain
    && existingDomain === incomingDomain
    && existingCountry
    && incomingCountry
    && existingCountry === incomingCountry
  )) {
    return true;
  }
  // 第三优先级：归一化公司名 + 国家一致（同一实体换了域名/多渠道报告的场景，
  // 如同一家泰国公司先后报出 kansaipaint.co.th 与 kansai.co.th）。
  // 仅当**双方都没有独立来源记录键**时生效：免费法人源（GLEIF/Wikidata 等）同名
  // 但携带各自 providerRecordId 的记录是独立证据，必须保留（见 self-test 契约）。
  // 名字键过短（<4 字符）不参与，避免误并「3M」之类的短名牌。
  if (existingRecordKeys.size > 0 || incomingRecordKeys.size > 0) return false;
  const existingNameKey = normalizeCrmCompanyName(existing.company || "");
  const incomingNameKey = normalizeCrmCompanyName(incoming.company || "");
  return Boolean(
    existingNameKey.length >= 4
    && existingNameKey === incomingNameKey
    && existingCountry
    && incomingCountry
    && existingCountry === incomingCountry
  );
}

export function hasManualProspectState(opportunity: WebsiteOpportunity) {
  return Boolean(
    opportunity.statusChangedAt
    || opportunity.verifiedAt
    || opportunity.status !== "preview"
    || opportunity.customerId
    || opportunity.dealId
    || opportunity.leadId
  );
}
