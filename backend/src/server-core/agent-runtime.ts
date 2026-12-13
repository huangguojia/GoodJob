// Agent 运行时：搜客启动、候选查询、转化、API 目录
import { app, synchronizeProspectQueue } from "./app.js";
import { persistCandidateChanges } from "./http.js";
import { dispatchOutboundEmail } from "./mail-outbound.js";
import { agentInputList, agentInputText, agentSessionUser, buildAgentDevelopmentEmail } from "./misc.js";
import { notifyNewLead } from "./notifications.js";
import { allProviderStatuses } from "./provider-runtime.js";
import { buildBackgroundResearch } from "./research/background.js";
import { companyProfileForTeam } from "./shared-settings.js";
import { activeCustomerMaintenanceRunner, activeOutreachSequenceRunner } from "./start-server.js";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { AgentBackgroundRunner, type AgentExecutionRuntime, createAgentPlan } from "../ai-agent.js";
import {
  agentApiOperationContract,
  assertAgentCompletionEvidence,
  assertAgentOperationInput,
  type AgentOperationContract
} from "../agent-api-contracts.js";
import {
  OutreachSequenceRunner,
  controlOutreachSequence,
  createOutreachSequence,
  listOutreachSequences
} from "../outreach-sequences.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { controlCustomerMaintenanceWatch, createCustomerMaintenanceWatch, CustomerMaintenanceRunner, listCustomerMaintenanceWatches, previewCustomerMaintenance } from "../customer-maintenance.js";
import {
  getIntegrationControlPlaneService,
  getIntegrationRepository,
  getLocalRunnerService,
  setIntegrationControlPlaneService
} from "../integrations/integration-runtime.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { defaultSearchProviderIdsFor, LEAD_PROVIDERS, type LeadProvider, providerMeta } from "../lead-providers.js";
import { createOpenApiDocument } from "../swagger.js";
import { agentApiRequestSchema, assertAgentApiToolRisk, classifyAgentApiRequest, deniedAgentApiReason, normalizeAgentApiPath, redactAgentApiData, routeTemplateMatches } from "../agent-api-policy.js";
import { requestAgentInternalApi } from "../agent-internal-http.js";
import { activateProspectCampaign, createProspectCampaign, getProspectCampaign, prospectCampaignEtag, ProspectCampaignRequestError } from "../prospect-campaigns.js";
import { assertCrmOutreachEligible, assertProspectEmailOutreachEligible, ProspectOutreachEligibilityError } from "../prospect-outreach-eligibility.js";
import { migrateProspectFollowUpTodos, recordProspectTouchpoint } from "../prospect-outreach.js";
import { recordCrmEmailTouchpoint } from "../email-touchpoints.js";
import { linkProcurementContextToCustomer, linkProcurementContextToLead, recommendationReasonText } from "../procurement-signals.js";
import { approveProspectStrategy, listProspectStrategies, prospectStrategyEtag, ProspectStrategyRequestError, updateProspectStrategy } from "../prospect-strategies.js";
import { createProspectRun, getProspectRun, prospectRunEtag, ProspectRunRequestError, validateProspectRunSecurity } from "../prospect-runs.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

async function communicationRequest<T>(session: SessionUser, path: string, init: RequestInit = {}): Promise<T> {
  const port = Number(process.env.WHATSAPP_PLUGIN_PORT || 3100);
  const configuredBaseUrl = String(process.env.WHATSAPP_PLUGIN_INTERNAL_URL || "").trim();
  const baseUrl = configuredBaseUrl || `http://127.0.0.1:${port}`;
  let internalUrl: URL;
  try {
    internalUrl = new URL(baseUrl);
  } catch {
    throw new Error("Communication 内部服务地址格式不正确");
  }
  if (!["http:", "https:"].includes(internalUrl.protocol)
    || internalUrl.username
    || internalUrl.password
    || internalUrl.search
    || internalUrl.hash) {
    throw new Error("Communication 内部服务地址必须是不含凭据、查询参数和片段的 HTTP(S) URL");
  }
  const response = await fetch(new URL(`/api/v1${path}`, `${internalUrl.toString().replace(/\/+$/u, "")}/`), {
    ...init,
    headers: {
      authorization: `Bearer ${signToken(session)}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {})
    },
    signal: AbortSignal.timeout(30_000)
  });
  const text = await response.text();
  let payload: unknown = null;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  if (!response.ok) {
    const message = typeof payload === "object" && payload && "error" in payload
      ? String((payload as { error?: unknown }).error || "")
      : typeof payload === "object" && payload && "message" in payload
        ? String((payload as { message?: unknown }).message || "")
        : String(payload || `HTTP ${response.status}`);
    throw new Error(`Communication 发送失败：${message}`);
  }
  return payload as T;
}

export async function startAgentProspectSearch(
  actor: { id: string },
  input: Record<string, unknown>,
  executionId: string
) {
  const { session } = agentSessionUser(actor);
  const products = agentInputList(input, "products").slice(0, 20);
  const markets = agentInputList(input, "markets").slice(0, 20);
  const customerTypes = agentInputList(input, "customerTypes").slice(0, 20);
  const industries = agentInputList(input, "industries").slice(0, 30);
  const exclusions = agentInputList(input, "exclusions").slice(0, 30);
  if (!products.length) throw new Error("启动搜客前需要明确产品关键词，请补充 products");
  if (!markets.length) throw new Error("启动搜客前需要明确目标国家或地区，请补充 markets");
  const resolvedCustomerTypes = customerTypes.length ? customerTypes : ["进口商/经销商"];
  const resolvedIndustries = industries.length ? industries : [...resolvedCustomerTypes];
  const providerStatuses = allProviderStatuses(session);
  const requestedProviderIds = agentInputList(input, "providerIds")
    .map((item) => item.toLocaleLowerCase("en-US"));
  // 默认搜索链：免费推荐源 + 已配置凭据的"联系方式源"（Apollo / PDL / Hunter 等）。
  // 取代旧的"一刀切排除 tier=paid"——那会把所有真正能拿到邮箱的源永久挡在门外。
  // 安全性由 enabled/ready 保证：未配置 Key 的付费源 ready=false，天然进不来。
  const autoProviders = defaultSearchProviderIdsFor(providerStatuses);
  const providerIds = requestedProviderIds.length
    ? requestedProviderIds
    : (autoProviders.length ? autoProviders : providerStatuses
      .filter((item) => item.enabled && item.ready && item.accessMode === "api" && item.id !== "ai_search")
      .map((item) => item.id).slice(0, 6));
  const unavailableProviders = providerIds.filter((providerId) => {
    const status = providerStatuses.find((item) => item.id === providerId);
    return !status || !status.enabled || !status.ready || status.accessMode !== "api";
  });
  if (unavailableProviders.length) throw new Error(`以下数据源尚未配置或不可自动执行：${unavailableProviders.join("、")}`);
  if (!providerIds.length) throw new Error("当前账号没有可执行的数据源，请先在自动获客中启用至少一个来源");
  const limitValue = Number(input.limit || 20);
  const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(1_000, Math.round(limitValue))) : 20;
  const goal = agentInputText(
    input,
    "goal",
    `开发${markets.join("、")}市场的${products.join("、")}${resolvedCustomerTypes.join("、")}`
  ).slice(0, 1_000);
  const title = agentInputText(
    input,
    "title",
    `${markets[0]} · ${products[0]} · ${resolvedCustomerTypes[0]}`
  ).slice(0, 160);
  const store = getStore();
  const requestPrefix = `agent-search:${executionId}`;
  const existingCampaignEvent = store.prospectCampaignEvents.find((item) =>
    item.eventType === "created"
    && item.actorId === session.id
    && item.teamId === session.teamId
    && item.requestId === `${requestPrefix}:campaign`
  );
  let campaignDetail = existingCampaignEvent
    ? getProspectCampaign(store, session, existingCampaignEvent.campaignId)
    : await createProspectCampaign({
      store,
      user: session,
      body: {
        name: title,
        snapshot: {
          goal,
          products,
          markets,
          customerTypes: resolvedCustomerTypes,
          applicationScenarios: resolvedIndustries,
          icpRules: [],
          exclusionRules: exclusions,
          sourceProviderIds: providerIds
        }
      },
      requestId: `${requestPrefix}:campaign`
    });
  let strategy = listProspectStrategies(store, session, campaignDetail.campaign.id, false).strategies
    .find((item) => item.campaignVersion === campaignDetail.campaign.currentVersion && item.status === "approved")
    || listProspectStrategies(store, session, campaignDetail.campaign.id, false).strategies
      .find((item) => item.campaignVersion === campaignDetail.campaign.currentVersion && item.status === "draft");
  if (!strategy) throw new Error("系统未能为获客项目生成可用策略");
  if (strategy.status === "draft") {
    const updated = await updateProspectStrategy({
      store,
      user: session,
      strategyId: strategy.id,
      ifMatch: prospectStrategyEtag(strategy),
      body: {
        name: `${title} · Agent 策略`,
        query: {
          keywordMode: "campaign_products",
          positiveKeywords: [],
          synonyms: [],
          industryTerms: resolvedIndustries,
          purchaseScenarioTerms: resolvedIndustries,
          countryMode: "campaign_markets",
          countries: [],
          languages: [],
          customerTypeMode: "campaign_customer_types",
          customerTypes: [],
          exclusionKeywords: exclusions,
          exclusionDomains: [],
          timeWindow: { mode: "all", from: "", to: "" }
        },
        providerPlan: providerIds.map((providerId, index) => ({
          providerId,
          priority: index + 1,
          pageLimit: 1,
          resultLimit: limit,
          budgetLimit: null,
          currency: ""
        })),
        reason: "由 AI Agent 在用户确认后生成"
      },
      requestId: `${requestPrefix}:strategy`
    });
    const approved = await approveProspectStrategy({
      store,
      user: session,
      strategyId: updated.strategy.id,
      ifMatch: prospectStrategyEtag(updated.strategy),
      reason: "用户已在 AI Agent 审批搜客条件",
      requestId: `${requestPrefix}:approve`
    });
    strategy = approved.strategy;
  }
  campaignDetail = getProspectCampaign(store, session, campaignDetail.campaign.id);
  if (campaignDetail.campaign.status === "draft" || campaignDetail.campaign.status === "paused") {
    campaignDetail = await activateProspectCampaign({
      store,
      user: session,
      campaignId: campaignDetail.campaign.id,
      ifMatch: prospectCampaignEtag(campaignDetail.campaign),
      requestId: `${requestPrefix}:activate`
    });
  }
  const existingRunEvent = store.prospectRunEvents.find((item) =>
    item.eventType === "created"
    && item.actorId === session.id
    && item.teamId === session.teamId
    && item.requestId === `${requestPrefix}:run`
  );
  const runDetail = existingRunEvent
    ? getProspectRun(store, session, existingRunEvent.runId)
    : await createProspectRun({
      store,
      user: session,
      strategyId: strategy.id,
      ifMatch: prospectStrategyEtag(strategy),
      idempotencyKey: requestPrefix,
      body: { reason: "AI Agent 用户确认后立即运行" },
      requestId: `${requestPrefix}:run`
    });
  await synchronizeProspectQueue();
  return {
    message: `搜客任务已进入后台队列，共 ${runDetail.shards.length} 个数据源`,
    runId: runDetail.run.id,
    campaignId: campaignDetail.campaign.id,
    strategyId: strategy.id,
    status: runDetail.run.status,
    providerCount: runDetail.shards.length,
    providerIds,
    replayed: Boolean(existingRunEvent || ("idempotencyReplayed" in runDetail && runDetail.idempotencyReplayed))
  };
}

export async function getAgentProspectSearchProgress(actor: { id: string }, input: Record<string, unknown>) {
  const { session } = agentSessionUser(actor);
  const runId = agentInputText(input, "runId");
  if (!runId) throw new Error("缺少搜客任务 runId");
  const store = getStore();
  // 进度轮询：1 秒内的重载结果可以直接复用，避免每次轮询都重读 30 张表
  await store.readBarrier(1_000);
  const detail = getProspectRun(store, session, runId);
  const terminalStatuses = new Set(["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled"]);
  const settledStatuses = new Set(["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled"]);
  const settledSources = detail.shards.filter((item) => settledStatuses.has(item.status)).length;
  const progressUnits = detail.shards.reduce((total, shard) => {
    if (settledStatuses.has(shard.status)) return total + 1;
    if (["running", "pause_requested", "cancel_requested"].includes(shard.status)) return total + 0.5;
    return total;
  }, 0);
  const progress = detail.shards.length
    ? Math.round(progressUnits / detail.shards.length * 100)
    : terminalStatuses.has(detail.run.status) ? 100 : 0;
  const processingStates = (store.prospectCandidateProcessingStates || []).filter((item) =>
    item.teamId === session.teamId && item.ownerId === detail.run.ownerId && item.runId === runId
  );
  const candidateIds = [...new Set(processingStates
    .filter((item) => item.status === "completed" && item.candidateId)
    .map((item) => item.candidateId!))];
  const candidates = candidateIds
    .map((candidateId) => store.websiteOpportunities.find((item) => item.id === candidateId))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const verifiedCount = candidates.filter((item) => item.verificationReport && item.verificationReport.level !== "L0").length;
  const contactableCount = candidates.filter((item) => ["contactable", "contacted", "synced"].includes(item.status)).length;
  const filteredCount = processingStates.filter((item) => item.status === "rejected").length
    + candidates.filter((item) => item.status === "excluded").length;
  const terminal = terminalStatuses.has(detail.run.status);
  const currentAction = terminal
    ? "搜客任务已经结束，正在核对候选与清洗结果"
    : `搜客任务后台运行中，${settledSources}/${detail.shards.length} 个来源已结束`;
  return {
    message: terminal
      ? `搜客结束：候选 ${candidates.length} 家，已复核 ${verifiedCount} 家，清洗淘汰 ${filteredCount} 家`
      : `搜客进行中：${settledSources}/${detail.shards.length} 个来源已结束，当前候选 ${candidates.length} 家`,
    runId,
    status: detail.run.status,
    terminal,
    progress,
    currentAction,
    sourceCount: detail.shards.length,
    settledSources,
    candidateCount: candidates.length,
    verifiedCount,
    contactableCount,
    filteredCount,
    nextCheckAt: terminal ? "" : new Date(Date.now() + 4_000).toISOString(),
    candidates: candidates.slice(0, 12).map((item) => ({
      id: item.id,
      company: item.company,
      country: item.country,
      website: item.website,
      status: item.status,
      verificationLevel: item.verificationReport?.level || "L0"
    })),
    sources: detail.shards.map((item) => ({ providerId: item.providerCode, status: item.status }))
  };
}

async function listAgentProspectCandidates(actor: { id: string }, input: Record<string, unknown>) {
  const { session } = agentSessionUser(actor);
  const store = getStore();
  // 候选列表轮询：1 秒内的重载结果可以直接复用，避免每次轮询都重读 30 张表
  await store.readBarrier(1_000);
  const runId = agentInputText(input, "runId");
  let candidateIds: string[] = [];
  if (runId) {
    getProspectRun(store, session, runId);
    candidateIds = [...new Set((store.prospectCandidateProcessingStates || [])
      .filter((item) => item.teamId === session.teamId && item.ownerId === session.id && item.runId === runId && item.status === "completed" && item.candidateId)
      .map((item) => item.candidateId!))];
  }
  const limitValue = Number(input.limit || 20);
  const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(50, Math.round(limitValue))) : 20;
  const candidates = store.websiteOpportunities
    .filter((item) => item.teamId === session.teamId && item.ownerId === session.id)
    .filter((item) => !runId || candidateIds.includes(item.id))
    .filter((item) => item.status !== "excluded")
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, limit)
    .map((item) => {
      const approvedDecision = item.tenantProspectId
        ? store.prospectContactabilityDecisions
          .filter((decision) =>
            decision.teamId === session.teamId
            && decision.ownerId === session.id
            && decision.prospectId === item.tenantProspectId
            && decision.status === "approved_contactable"
          )
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
        : undefined;
      return {
        candidateId: item.id,
        tenantProspectId: item.tenantProspectId || "",
        company: item.company,
        country: item.country,
        business: item.business,
        website: item.website,
        contact: item.contact,
        contactInfo: item.contactInfo,
        confidence: item.confidence || 0,
        verificationLevel: item.verificationReport?.level || "L0",
        verificationConclusion: item.verificationReport?.conclusion || "尚未形成企业复核结论",
        contactabilityApproved: Boolean(approvedDecision),
        decisionId: approvedDecision?.id || "",
        leadId: item.leadId || "",
        customerId: item.customerId || "",
        status: item.status
      };
    });
  return {
    message: `已读取 ${candidates.length} 家候选，其中 ${candidates.filter((item) => item.contactabilityApproved).length} 家已有人工可联系审批`,
    runId,
    count: candidates.length,
    approvedCount: candidates.filter((item) => item.contactabilityApproved).length,
    candidates
  };
}

async function convertAgentProspectToLead(
  actor: { id: string },
  input: Record<string, unknown>,
  executionId: string
) {
  const { session } = agentSessionUser(actor);
  const store = getStore();
  const candidateId = agentInputText(input, "candidateId");
  const candidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId && item.teamId === session.teamId && item.ownerId === session.id
  );
  if (!candidate) throw new Error("候选不存在或不属于当前账号");
  if (!candidate.tenantProspectId) throw new Error("候选尚未进入正式企业覆盖池，不能转为线索");
  if (!store.convertProspectToLead) throw new Error("候选转线索服务暂不可用");
  const approvedDecision = store.prospectContactabilityDecisions
    .filter((decision) =>
      decision.teamId === session.teamId
      && decision.ownerId === session.id
      && decision.prospectId === candidate.tenantProspectId
      && decision.status === "approved_contactable"
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  const decisionId = agentInputText(input, "decisionId") || approvedDecision?.id || "";
  if (!decisionId) throw new Error("候选尚未完成人工可联系审批，请先在搜客清单完成复核");
  const intentValue = agentInputText(input, "intent", "中");
  const intent = intentValue === "高" || intentValue === "低" ? intentValue : "中";
  const amountValue = Number(input.estimatedAmount || 0);
  const result = await store.convertProspectToLead({
    operationCode: "convert_prospect_to_lead_v1",
    decisionId,
    mode: "create_new",
    existingLeadId: "",
    company: candidate.company,
    contact: candidate.contact,
    country: candidate.country,
    intent,
    estimatedAmount: Number.isFinite(amountValue) ? Math.max(0, amountValue) : 0,
    nextFollowAt: agentInputText(input, "nextFollowAt"),
    remark: agentInputText(input, "remark", "由 AI Agent 在用户确认后转为线索").slice(0, 2_000),
    teamId: session.teamId,
    ownerId: session.id,
    prospectId: candidate.tenantProspectId,
    idempotencyKey: `agent-lead:${executionId}`,
    convertedAt: new Date().toISOString()
  });
  await store.reloadProspectCandidates?.();
  const linkedCandidates = store.websiteOpportunities.filter((item) =>
    item.teamId === session.teamId && item.ownerId === session.id && item.tenantProspectId === candidate.tenantProspectId
  );
  linkedCandidates.forEach((item) => {
    migrateProspectFollowUpTodos(store, item, result.lead.id);
    linkProcurementContextToLead(store, item, result.lead.id);
  });
  if (linkedCandidates.length) await persistCandidateChanges(store, linkedCandidates, true);
  if (result.created && !result.replayed) {
    notifyNewLead(result.lead);
    await store.persist();
  }
  return {
    message: `${candidate.company} 已${result.created ? "新建" : "关联"}线索`,
    converted: true,
    replayed: result.replayed,
    candidateId,
    leadId: result.lead.id,
    company: result.lead.company,
    uiAction: { type: "open_lead", leadId: result.lead.id }
  };
}

async function convertAgentProspectToCustomer(
  actor: { id: string },
  input: Record<string, unknown>,
  executionId: string
) {
  const { session } = agentSessionUser(actor);
  const store = getStore();
  const candidateId = agentInputText(input, "candidateId");
  const candidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId && item.teamId === session.teamId && item.ownerId === session.id
  );
  if (!candidate) throw new Error("候选不存在或不属于当前账号");
  if (!candidate.tenantProspectId) throw new Error("候选尚未进入正式企业覆盖池，不能转为客户");
  if (!store.convertProspectToCustomer) throw new Error("候选转客户服务暂不可用");
  const leadId = agentInputText(input, "leadId") || candidate.leadId || "";
  const lead = store.leads.find((item) => item.id === leadId && item.teamId === session.teamId && item.ownerId === session.id);
  if (!lead) throw new Error("候选必须先转为当前账号的线索，才能继续转为客户");
  const result = await store.convertProspectToCustomer({
    operationCode: "convert_prospect_to_customer_v1",
    leadId,
    mode: "create_new",
    existingCustomerId: "",
    company: candidate.company,
    contact: candidate.contact,
    country: candidate.country,
    nextReminder: agentInputText(input, "nextReminder") || lead.nextFollowAt,
    teamId: session.teamId,
    ownerId: session.id,
    prospectId: candidate.tenantProspectId,
    idempotencyKey: `agent-customer:${executionId}`,
    convertedAt: new Date().toISOString()
  });
  await store.reloadProspectCandidates?.();
  const linkedCandidates = store.websiteOpportunities.filter((item) =>
    item.teamId === session.teamId && item.ownerId === session.id && item.tenantProspectId === candidate.tenantProspectId
  );
  linkedCandidates.forEach((item) => { item.customerId = result.customer.id; });
  linkProcurementContextToCustomer(store, {
    teamId: session.teamId,
    ownerId: session.id,
    leadId: result.lead.id,
    tenantProspectId: candidate.tenantProspectId,
    prospectCandidateIds: linkedCandidates.map((item) => item.id)
  }, result.customer.id);
  if (linkedCandidates.length) await persistCandidateChanges(store, linkedCandidates, true);
  return {
    message: `${candidate.company} 已${result.created ? "新建" : "关联"}客户`,
    converted: true,
    replayed: result.replayed,
    candidateId,
    leadId: result.lead.id,
    customerId: result.customer.id,
    company: result.customer.company,
    uiAction: { type: "open_customer", customerId: result.customer.id }
  };
}

export async function agentOutreachSequenceStopReason(sequence: OutreachSequence) {
  const store = getStore();
  const lead = sequence.entityType === "lead" ? store.leads.find((item) => item.id === sequence.entityId) : undefined;
  const customer = sequence.entityType === "customer" ? store.customers.find((item) => item.id === sequence.entityId) : undefined;
  if (!lead && !customer) return "触达对象已不存在";
  try {
    await store.reloadProspectQualificationTeam?.(sequence.teamId);
    assertCrmOutreachEligible(store, {
      target: lead
        ? { entityType: "lead", entity: lead }
        : { entityType: "customer", entity: customer! },
      actorId: sequence.ownerId,
      channel: sequence.channel === "email" ? "email" : "whatsapp",
      recipient: sequence.recipient
    });
  } catch (error) {
    if (error instanceof ProspectOutreachEligibilityError) {
      return error.message;
    }
    throw error;
  }
  if (lead?.convertedCustomerId || lead?.status === "converted") return "线索已转化为客户";
  const candidates = store.websiteOpportunities.filter((item) =>
    item.ownerId === sequence.ownerId
    && (item.leadId === sequence.entityId || item.customerId === sequence.entityId)
  );
  const blocked = candidates.find((item) => item.outreachState === "suppressed"
    || item.outreachState === "contact_invalid"
    || item.outreachState === "replied"
    || item.lastReplyClassification === "unsubscribed"
    || item.lastReplyClassification === "rejected"
    || item.lastReplyClassification === "bounced");
  if (blocked) {
    if (blocked.lastReplyClassification === "unsubscribed") return "联系人已退订";
    if (blocked.lastReplyClassification === "rejected") return "联系人已明确拒绝";
    if (blocked.lastReplyClassification === "bounced" || blocked.outreachState === "contact_invalid") return "联系方式已失效或退信";
    return "已检测到客户回复";
  }
  const since = new Date(sequence.lastSentAt || sequence.approvedAt).getTime();
  const activities = customer
    ? store.customerActivities.filter((item) => item.customerId === customer.id)
    : store.leadActivities.filter((item) => item.leadId === lead!.id);
  if (activities.some((item) => new Date(item.createdAt).getTime() > since
    && !item.content.includes("[Agent:")
    && /(客户回复|收到回复|客户来信|inbound|replied|退订|退信|拒绝)/iu.test(item.content))) {
    return "CRM 已记录客户回复或拒绝信号";
  }
  if (sequence.channel !== "communication" || !customer) return "";
  try {
    const { session } = agentSessionUser({ id: sequence.ownerId });
    type Account = { id: string; status: string };
    type Conversation = { id: string; accountId: string; contactPhone: string };
    type Message = { direction: "inbound" | "outbound"; occurredAt: string; createdAt: string };
    const accounts = await communicationRequest<Account[]>(session, "/accounts");
    const connected = accounts.filter((item) => item.status === "connected" && (!sequence.accountId || item.id === sequence.accountId));
    const phone = (customer.whatsapp || "").replace(/[\s()-]/g, "");
    for (const account of connected) {
      const conversations = await communicationRequest<Conversation[]>(session, `/conversations?accountId=${encodeURIComponent(account.id)}`);
      const conversation = conversations.find((item) => item.contactPhone.replace(/[\s()-]/g, "") === phone);
      if (!conversation) continue;
      const messages = await communicationRequest<Message[]>(session, `/conversations/${encodeURIComponent(conversation.id)}/messages`);
      if (messages.some((item) => item.direction === "inbound" && new Date(item.occurredAt || item.createdAt).getTime() > since)) {
        return "Communication 已收到客户回复";
      }
    }
  } catch {
    // 通讯服务暂不可用时不误判回复，发送阶段仍会做连接校验。
  }
  return "";
}

interface AgentApiCatalogRow {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  risk: "read" | "write" | "external";
  operationId: string;
  parameters: unknown[];
  requestSchema: Record<string, unknown> | null;
  guidance: string;
  authorizationPolicy: AgentOperationContract["authorizationPolicy"];
  completionEvidence: AgentOperationContract["completionEvidence"];
  refreshView: string;
  schemaSource: AgentOperationContract["schemaSource"];
  executable: boolean;
  contract: AgentOperationContract;
}

function agentApiCatalogRows(): AgentApiCatalogRow[] {
  const document = createOpenApiDocument(app) as { paths?: Record<string, Record<string, any>> };
  const rows: AgentApiCatalogRow[] = [];
  for (const [path, operations] of Object.entries(document.paths || {})) {
    if (deniedAgentApiReason(path)) continue;
    for (const method of ["get", "post", "put", "patch", "delete"] as const) {
      const operation = operations[method];
      if (!operation) continue;
      const upperMethod = method.toUpperCase() as AgentApiCatalogRow["method"];
      let risk: AgentApiCatalogRow["risk"];
      try {
        const classified = classifyAgentApiRequest(upperMethod, path);
        if (classified === "draft") continue;
        risk = classified;
      } catch {
        continue;
      }
      const openApiSchema = operation.requestBody?.content?.["application/json"]?.schema || null;
      const contract = agentApiOperationContract(upperMethod, path, openApiSchema, risk);
      rows.push({
        method: upperMethod,
        path,
        risk,
        operationId: String(operation.operationId || ""),
        parameters: Array.isArray(operation.parameters) ? operation.parameters.slice(0, 20) : [],
        requestSchema: contract.requestSchema,
        guidance: contract.guidance,
        authorizationPolicy: contract.authorizationPolicy,
        completionEvidence: contract.completionEvidence,
        refreshView: contract.refreshView,
        schemaSource: contract.schemaSource,
        executable: contract.executable,
        contract
      });
    }
  }
  return rows.sort((left, right) => left.path.localeCompare(right.path) || left.method.localeCompare(right.method));
}

function findAgentApiRoute(method: string, path: string) {
  return agentApiCatalogRows().find((item) => item.method === method && routeTemplateMatches(item.path, path));
}

function appendAgentApiQuery(url: URL, query: Record<string, string | number | boolean | Array<string | number | boolean>>) {
  for (const [key, rawValue] of Object.entries(query)) {
    for (const value of Array.isArray(rawValue) ? rawValue : [rawValue]) url.searchParams.append(key, String(value));
  }
}

export const agentExecutionRuntime: AgentExecutionRuntime = {
  async listIntegrationTools(actor) {
    const service = getIntegrationControlPlaneService();
    if (!service) return { enabled: false, count: 0, tools: [], message: "外部工具集成服务当前未启用" };
    const { session } = agentSessionUser(actor);
    const tools = await service.agentToolCatalog(session);
    return { enabled: true, count: tools.length, tools };
  },
  async requestIntegrationRead(actor, input, executionId) {
    const service = getIntegrationControlPlaneService();
    if (!service) throw new Error("外部工具集成服务当前未启用");
    const stableAlias = String(input.stableAlias || "").trim();
    const toolInput = input.input && typeof input.input === "object" && !Array.isArray(input.input)
      ? input.input as Record<string, unknown>
      : {};
    const { session } = agentSessionUser(actor);
    const call = await service.createReadOnlyCall(session, stableAlias, toolInput, `agent_${executionId}`.slice(0, 100));
    if (!call) throw new Error("外部工具调用未能创建");
    const configuredTimeout = Number(process.env.INTEGRATION_AGENT_CALL_TIMEOUT_MS || 30_000);
    return service.waitForReadOnlyCall(session, call.id, configuredTimeout);
  },
  async listCrmApiCatalog(_actor, input) {
    const query = String(input.query || "").trim().toLowerCase();
    const terms = query.split(/\s+/u).filter((item) => item.length > 1);
    const method = String(input.method || "").trim().toUpperCase();
    const offset = Math.max(0, Math.min(10_000, Number(input.offset || 0)));
    const limit = Math.max(1, Math.min(100, Number(input.limit || 30)));
    const all = agentApiCatalogRows();
    const matched = all.filter((item) => (!method || item.method === method)
      && (!terms.length || terms.some((term) => `${item.path} ${item.operationId}`.toLowerCase().includes(term))));
    const routes = matched.slice(offset, offset + limit).map(({ contract: _contract, ...route }) => route);
    const executable = all.filter((item) => item.executable).length;
    return {
      count: routes.length,
      total: matched.length,
      offset,
      hasMore: offset + routes.length < matched.length,
      coverage: { total: all.length, executable, blocked: all.length - executable, percent: all.length ? Math.round(executable / all.length * 1000) / 10 : 100 },
      excluded: "账号、登录、个人资料、密钥、个人 Communication 绑定和 Agent 控制面",
      routes
    };
  },
  async requestCrmApi(actor, rawInput, tool, executionId) {
    const parsed = agentApiRequestSchema.parse(rawInput);
    const path = normalizeAgentApiPath(parsed.path);
    assertAgentApiToolRisk(tool, parsed.method, path);
    const route = findAgentApiRoute(parsed.method, path);
    if (!route) throw new Error("接口不在当前可用业务目录中，请先通过 api.catalog 获取真实 method 和 path");
    assertAgentOperationInput(route.contract, parsed.body);
    const { session } = agentSessionUser(actor);
    const port = Number(process.env.PORT || 4188);
    const url = new URL(`http://127.0.0.1:${port}${path}`);
    appendAgentApiQuery(url, parsed.query);
    const serializedBody = parsed.body === undefined || parsed.method === "GET"
      ? undefined
      : JSON.stringify(parsed.body);
    let response: Awaited<ReturnType<typeof requestAgentInternalApi>>;
    try {
      response = await requestAgentInternalApi({
        url,
        method: parsed.method,
        headers: {
          authorization: `Bearer ${signToken(session)}`,
          "x-agent-execution-id": executionId,
          ...parsed.headers,
          ...(parsed.body === undefined ? {} : { "content-type": "application/json" })
        },
        body: serializedBody,
        timeoutMs: 60_000
      });
    } catch (error) {
      const cause = error && typeof error === "object" && "cause" in error
        ? (error as { cause?: unknown }).cause
        : undefined;
      const causeCode = cause && typeof cause === "object" && "code" in cause
        ? String((cause as { code?: unknown }).code || "")
        : "";
      const causeMessage = cause && typeof cause === "object" && "message" in cause
        ? String((cause as { message?: unknown }).message || "")
        : "";
      const detail = [
        error instanceof Error ? error.message : String(error),
        causeCode,
        causeMessage
      ].filter((item, index, values) => item && values.indexOf(item) === index).join("; ");
      throw new Error(`CRM 内部接口连接失败（${parsed.method} ${path}）：${detail || "未知网络错误"}`);
    }
    const contentType = String(response.headers["content-type"] || "");
    let payload: unknown;
    if (contentType.includes("json")) {
      const text = response.body.toString("utf8");
      try { payload = text ? JSON.parse(text) : null; } catch { payload = { message: text.slice(0, 20_000) }; }
    } else {
      const size = response.body.length;
      payload = { contentType, size, message: "接口已执行；非 JSON 文件内容未注入 Agent 上下文" };
    }
    const safePayload = redactAgentApiData(payload);
    if (response.status < 200 || response.status >= 300) {
      const message = typeof safePayload === "object" && safePayload && "message" in safePayload
        ? String((safePayload as { message?: unknown }).message || "")
        : `HTTP ${response.status}`;
      throw new Error(`CRM 接口调用失败（${response.status}）：${message}`);
    }
    assertAgentCompletionEvidence(route.contract, safePayload);
    return {
      status: response.status,
      method: parsed.method,
      path,
      data: safePayload,
      route: { template: route.path, operationId: route.operationId, contractVersion: route.contract.version },
      completionEvidence: route.completionEvidence,
      uiAction: parsed.method === "GET" || !route.refreshView ? undefined : { type: "refresh", view: route.refreshView }
    };
  },
  async draftDevelopmentEmail(actor, input) {
    const prepared = await buildAgentDevelopmentEmail(actor, input);
    return {
      draft: prepared.draft,
      readiness: prepared.readiness,
      uiAction: { type: "open_development_email", entityType: prepared.draft.entityType, entityId: prepared.draft.entityId }
    };
  },
  async sendDevelopmentEmail(actor, input, executionId) {
    const prepared = await buildAgentDevelopmentEmail(actor, input);
    const { stored, entity, readiness, draft } = prepared;
    if (!readiness.personalReady) throw new Error(`个人发件配置不完整：${readiness.personalMissing.join("、")}`);
    if (!readiness.companyReady) throw new Error(`公司资料不完整，请管理员维护：${readiness.companyMissing.join("、")}`);
    if (!draft.to) throw new Error("客户或线索没有可用邮箱，请先补齐邮箱");
    const marker = `[Agent:${executionId}]`;
    const replayedActivity = entity.lead
      ? getStore().leadActivities.find((item) => item.leadId === entity.lead!.id && item.content.includes(marker))
      : getStore().customerActivities.find((item) => item.customerId === entity.customer!.id && item.content.includes(marker));
    if (replayedActivity) {
      return { sent: true, replayed: true, activityId: replayedActivity.id, to: draft.to, subject: draft.subject, uiAction: { type: "open_development_email", entityType: draft.entityType, entityId: draft.entityId } };
    }
    await getStore().reloadProspectQualificationTeam?.(actor.teamId);
    const outreachEligibility = assertCrmOutreachEligible(getStore(), {
      target: entity.lead
        ? { entityType: "lead", entity: entity.lead }
        : { entityType: "customer", entity: entity.customer! },
      actorId: actor.id,
      channel: "email",
      recipient: draft.to
    });
    const domain = (stored.outboundEmail || "").split("@")[1] || "goodjob.local";
    const dispatch = await dispatchOutboundEmail(getStore(), stored, {
      requestId: `agent:${executionId}`,
      entityType: draft.entityType === "lead" ? "lead" : "customer",
      entityId: draft.entityId,
      to: outreachEligibility.recipient,
      subject: draft.subject,
      body: draft.body,
      messageId: `<${executionId}@${domain}>`,
      source: "agent_send",
      executionId
    });
    const sentAt = dispatch.log.sentAt;
    const nextFollowAt = agentInputText(input, "nextFollowAt") || new Date(Date.now() + 3 * 86_400_000).toISOString();
    recordCrmEmailTouchpoint(getStore(), dispatch.log, {
      eventType: "send",
      direction: "outbound",
      occurredAt: sentAt,
      subject: draft.subject,
      content: draft.body,
      requestId: `send:agent:${executionId}`
    });
    stored.lastDevelopmentEmailAt = sentAt;
    stored.lastDevelopmentEmailTo = outreachEligibility.recipient;
    stored.lastDevelopmentEmailSubject = draft.subject;
    let activityId = "";
    if (entity.lead) {
      const activity = { id: `la_agent_${randomUUID()}`, leadId: entity.lead.id, type: "email" as const, content: `开发信已由 AI Agent 后台发送：${draft.subject} ${marker}`, operatorId: actor.id, nextFollowAt, createdAt: sentAt };
      getStore().leadActivities.unshift(activity);
      activityId = activity.id;
      entity.lead.lastActivityAt = "刚刚";
      entity.lead.nextFollowAt = nextFollowAt;
    } else if (entity.customer) {
      const activity = { id: `ca_agent_${randomUUID()}`, customerId: entity.customer.id, type: "email" as const, content: `开发信已由 AI Agent 后台发送：${draft.subject} ${marker}`, operatorId: actor.id, nextReminder: nextFollowAt, createdAt: sentAt };
      getStore().customerActivities.unshift(activity);
      activityId = activity.id;
      entity.customer.nextReminder = nextFollowAt;
    }
    getStore().todos.unshift({
      id: `t_agent_${randomUUID()}`, title: `跟进开发信回复：${entity.company}`, type: "customer", priority: "high", status: "pending", pinState: "", sortOrder: 0,
      dueAt: nextFollowAt, ownerId: actor.id, teamId: actor.teamId, related: entity.company, done: false, createdAt: sentAt, historyAt: "", customerId: entity.customer?.id || ""
    });
    await getStore().persist();
    return { sent: true, replayed: dispatch.replayed, messageId: dispatch.log.messageId, activityId, to: outreachEligibility.recipient, subject: draft.subject, sentAt, followUpCreated: true, uiAction: { type: "open_development_email", entityType: draft.entityType, entityId: draft.entityId } };
  },
  async sendWhatsApp(actor, input, executionId) {
    const { session } = agentSessionUser(actor);
    const customerId = agentInputText(input, "customerId");
    const customer = getStore().customers.find((item) => item.id === customerId && canSeeOwner(session, item.ownerId, item.teamId));
    if (!customer || !hasIamPermission(session, "communication.send")) throw new Error("客户不存在，或当前账号没有发送客户消息的权限");
    const phone = (customer.whatsapp || "").replace(/[\s()-]/g, "");
    if (!/^\+[1-9]\d{6,14}$/u.test(phone)) throw new Error("客户没有有效的 WhatsApp 国际号码");
    const marker = `[Agent:${executionId}]`;
    const replayedActivity = getStore().customerActivities.find((item) =>
      item.customerId === customer.id && item.content.includes(marker)
    );
    if (replayedActivity) {
      return {
        sent: true,
        replayed: true,
        activityId: replayedActivity.id,
        phone,
        uiAction: { type: "open_communication", customerId: customer.id }
      };
    }
    await getStore().reloadProspectQualificationTeam?.(actor.teamId);
    assertCrmOutreachEligible(getStore(), {
      target: { entityType: "customer", entity: customer },
      actorId: actor.id,
      channel: "whatsapp",
      recipient: phone
    });
    let body = agentInputText(input, "body");
    if (!body) {
      const profile = companyProfileForTeam(actor.teamId);
      body = `Hello ${customer.contact || "there"}, this is ${session.name} from ${profile.companyName || "our company"}. I would like to follow up regarding potential cooperation with ${customer.company}.`;
    }
    if (body.length > 4_000) throw new Error("Communication 消息不能超过 4000 字符");
    type Account = { id: string; status: string; name: string };
    type Contact = { id: string; accountId: string; phone: string };
    type Conversation = { id: string; accountId: string };
    type Message = { id: string; status: string; createdAt: string };
    const accounts = await communicationRequest<Account[]>(session, "/accounts");
    const requestedAccountId = agentInputText(input, "accountId");
    const account = accounts.find((item) => item.status === "connected" && (!requestedAccountId || item.id === requestedAccountId));
    if (!account) throw new Error("当前账号没有已连接的 Communication 发送账号，请先扫码或配置 Meta 账号");
    const contacts = await communicationRequest<Contact[]>(session, `/contacts?accountId=${encodeURIComponent(account.id)}`);
    let contact = contacts.find((item) => item.phone.replace(/[\s()-]/g, "") === phone);
    if (!contact) {
      contact = await communicationRequest<Contact>(session, "/contacts", { method: "POST", body: JSON.stringify({ accountId: account.id, displayName: customer.contact || customer.company, phone, createCrmContact: false }) });
    }
    const conversation = await communicationRequest<Conversation>(session, `/contacts/${encodeURIComponent(contact.id)}/conversation`, { method: "POST" });
    const message = await communicationRequest<Message>(session, `/conversations/${encodeURIComponent(conversation.id)}/messages`, { method: "POST", body: JSON.stringify({ accountId: account.id, clientMessageId: executionId, body }) });
    let activity = getStore().customerActivities.find((item) => item.customerId === customer.id && item.content.includes(marker));
    if (!activity) {
      activity = { id: `ca_agent_${randomUUID()}`, customerId: customer.id, type: "whatsapp", content: `Communication 已由 AI Agent 后台发送：${body.slice(0, 500)} ${marker}`, operatorId: actor.id, nextReminder: agentInputText(input, "nextReminder"), createdAt: new Date().toISOString() };
      getStore().customerActivities.unshift(activity);
      await getStore().persist();
    }
    return { sent: true, accountId: account.id, accountName: account.name, conversationId: conversation.id, messageId: message.id, activityId: activity.id, status: message.status, phone, uiAction: { type: "open_communication", customerId: customer.id } };
  },
  async startProspectSearch(actor, input, executionId) {
    return await startAgentProspectSearch(actor, input, executionId);
  },
  async getProspectSearchProgress(actor, input) {
    return await getAgentProspectSearchProgress(actor, input);
  },
  async listProspectCandidates(actor, input) {
    return await listAgentProspectCandidates(actor, input);
  },
  async convertProspectToLead(actor, input, executionId) {
    return await convertAgentProspectToLead(actor, input, executionId);
  },
  async convertProspectToCustomer(actor, input, executionId) {
    return await convertAgentProspectToCustomer(actor, input, executionId);
  },
  async createOutreachSequence(actor, input, executionId, missionRunId) {
    const sequence = await createOutreachSequence(getStore(), actor, input, missionRunId, executionId);
    void activeOutreachSequenceRunner?.synchronize();
    return {
      sequenceId: sequence.id,
      status: sequence.status,
      channel: sequence.channel,
      entityName: sequence.entityName,
      currentStep: sequence.currentStep,
      maxSends: sequence.maxSends,
      nextExecutionAt: sequence.nextExecutionAt,
      stopReason: sequence.stopReason
    };
  },
  async getOutreachSequenceProgress(actor, input) {
    const sequenceId = agentInputText(input, "sequenceId");
    const sequences = listOutreachSequences(getStore(), actor, 20)
      .filter((item) => !sequenceId || item.id === sequenceId);
    if (!sequenceId) return { count: sequences.length, sequences };
    const sequence = sequences[0];
    if (!sequence) throw new Error("触达序列不存在或当前账号无权查看");
    const terminal = ["completed", "stopped", "cancelled", "failed"].includes(sequence.status);
    const due = new Date(sequence.nextExecutionAt).getTime();
    const nextCheckAt = terminal
      ? ""
      : Number.isFinite(due) && due > Date.now()
        ? sequence.nextExecutionAt
        : new Date(Date.now() + 5_000).toISOString();
    return {
      sequenceId: sequence.id,
      status: sequence.status,
      terminal,
      progress: Math.round((sequence.currentStep / Math.max(1, sequence.maxSends)) * 100),
      currentStep: sequence.currentStep,
      maxSends: sequence.maxSends,
      nextExecutionAt: sequence.nextExecutionAt,
      nextCheckAt,
      stopReason: sequence.stopReason,
      currentAction: terminal ? (sequence.stopReason || "自动触达已结束") : `等待第 ${sequence.currentStep + 1}/${sequence.maxSends} 次触达`
    };
  },
  async controlOutreachSequence(actor, input, action) {
    const sequence = await controlOutreachSequence(getStore(), actor, agentInputText(input, "sequenceId"), action);
    void activeOutreachSequenceRunner?.synchronize();
    return { sequenceId: sequence.id, status: sequence.status, currentStep: sequence.currentStep, maxSends: sequence.maxSends, nextExecutionAt: sequence.nextExecutionAt, stopReason: sequence.stopReason };
  },
  async previewCustomerMaintenance(actor, input) {
    return previewCustomerMaintenance(getStore(), actor, input);
  },
  async createCustomerMaintenanceWatch(actor, input, executionId, missionRunId) {
    const watch = await createCustomerMaintenanceWatch(getStore(), actor, input, missionRunId, executionId);
    void activeCustomerMaintenanceRunner?.synchronize();
    return {
      watchId: watch.id,
      status: watch.status,
      name: watch.name,
      nextRunAt: watch.nextRunAt,
      intervalHours: watch.rules.intervalHours,
      maxTodosPerRun: watch.rules.maxTodosPerRun
    };
  },
  async getCustomerMaintenanceProgress(actor, input) {
    const watchId = agentInputText(input, "watchId");
    const watches = listCustomerMaintenanceWatches(getStore(), actor, 20).filter((item) => !watchId || item.id === watchId);
    return { count: watches.length, watches };
  },
  async controlCustomerMaintenanceWatch(actor, input, action) {
    const watch = await controlCustomerMaintenanceWatch(getStore(), actor, agentInputText(input, "watchId"), action);
    void activeCustomerMaintenanceRunner?.synchronize();
    return { watchId: watch.id, status: watch.status, nextRunAt: watch.nextRunAt, totalCreatedCount: watch.totalCreatedCount, lastError: watch.lastError };
  },
  async runBackgroundResearch(actor, input) {
    const { session } = agentSessionUser(actor);
    const entityTypeInput = agentInputText(input, "entityType");
    const entityType = entityTypeInput === "lead" ? "lead" : entityTypeInput === "prospect" ? "prospect" : "customer";
    const entityId = agentInputText(input, "entityId");
    if (!entityId) throw new Error("AI 背调需要明确客户、线索或候选编号");
    // Agent 通道必须同步返回：固定走 AI/CRM 通道，不在这里派本机 CLI 任务
    const payload = await buildBackgroundResearch(session, { entityType, entityId, source: "ai" });
    if (!payload) throw new Error(entityType === "lead" ? "线索不存在或当前账号无权访问" : entityType === "prospect" ? "搜客候选不存在或当前账号无权访问" : "客户不存在或当前账号无权访问");
    if (payload.kind === "cli") throw new Error("背调来源被设置为本机 CLI，Agent 通道无法同步执行；请在背调页选择来源");
    const research = payload.research as unknown as Record<string, unknown>;
    return {
      research,
      score: research.score,
      verdict: research.verdict,
      riskCount: Array.isArray(research.risks) ? research.risks.length : 0,
      opportunityCount: Array.isArray(research.opportunities) ? research.opportunities.length : 0,
      uiAction: { type: "open_research", entityType, entityId }
    };
  },
  async getCommunicationInbox(actor, input) {
    const { session } = agentSessionUser(actor);
    type Account = { id: string; status: string; name: string };
    type Conversation = { id: string; accountId: string; contactName: string; contactPhone: string; unreadCount: number; lastMessage: string | null; lastMessageAt: string | null };
    const limit = Math.max(1, Math.min(50, Number(input.limit || 20)));
    const accounts = (await communicationRequest<Account[]>(session, "/accounts")).filter((item) => item.status === "connected");
    const rows: Array<Record<string, unknown>> = [];
    for (const account of accounts) {
      const conversations = await communicationRequest<Conversation[]>(session, `/conversations?accountId=${encodeURIComponent(account.id)}`);
      for (const conversation of conversations.filter((item) => item.unreadCount > 0)) {
        const phone = conversation.contactPhone.replace(/[\s()-]/g, "");
        const customer = getStore().customers.find((item) => item.ownerId === actor.id && (item.whatsapp || "").replace(/[\s()-]/g, "") === phone);
        rows.push({
          accountId: account.id,
          accountName: account.name,
          conversationId: conversation.id,
          contactName: conversation.contactName,
          phone,
          unreadCount: conversation.unreadCount,
          lastMessage: conversation.lastMessage || "",
          lastMessageAt: conversation.lastMessageAt || "",
          customerId: customer?.id || "",
          customerCompany: customer?.company || "未关联 CRM 客户",
          uiAction: customer ? { type: "open_communication", customerId: customer.id } : undefined
        });
      }
    }
    rows.sort((left, right) => String(right.lastMessageAt).localeCompare(String(left.lastMessageAt)));
    const conversations = rows.slice(0, limit);
    return {
      count: conversations.length,
      totalUnread: conversations.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0),
      connectedAccountCount: accounts.length,
      conversations
    };
  }
};
