// 校验：campaign / run / 命名空间
import { prospectRunQueueChildBindingPersistenceSchema, prospectRunQueueParentBindingPersistenceSchema, prospectStrategySourcePositionPersistenceSchema } from "./../loaders/prospect.js";
import { prospectCampaignEventPersistenceSchema, prospectCampaignPersistenceSchema, prospectCampaignVersionPersistenceSchema, prospectRunEventPersistenceSchema, prospectRunShardPersistenceSchema, prospectSchedulePersistenceSchema, prospectSearchRunPersistenceSchema, prospectStrategyEventPersistenceSchema, prospectStrategyPersistenceSchema } from "./../loaders/trade.js";
import { hasForbiddenExecutionFactKey, validateProspectProviderRequestPersistence } from "./opportunity.js";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  normalizeProspectCampaignSnapshot,
  prospectCampaignSnapshotHash
} from "../../prospect-campaigns.js";
import {
  normalizeProspectStrategyProviderPlan,
  normalizeProspectStrategyQuery,
  prospectStrategyFingerprint,
  resolveProspectStrategyQuery
} from "../../prospect-strategies.js";
import {
  prospectRunExecutionSnapshotHash
} from "../../prospect-runs.js";
import { validateProspectSearchQueryPlan } from "../../prospect-search-planner.js";
import {
  prospectStrategySourcePositionIdentityHash
} from "../../prospect-strategy-source-position.js";
import { validateAllProspectRunQueueBridges } from "../../prospect-run-queue-bridge.js";
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../../data.js";
import type { CrmStore, PersistedStoreMutation } from "../../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export function validateProspectCampaignPersistence(store: CrmStore) {
  for (const campaign of store.prospectCampaigns) {
    prospectCampaignPersistenceSchema.parse(campaign);
  }
  for (const version of store.prospectCampaignVersions) {
    prospectCampaignVersionPersistenceSchema.parse(version);
  }
  for (const auditEvent of store.prospectCampaignEvents) {
    prospectCampaignEventPersistenceSchema.parse(auditEvent);
  }
  for (const strategy of store.prospectStrategies) {
    prospectStrategyPersistenceSchema.parse(strategy);
  }
  for (const strategyEvent of store.prospectStrategyEvents) {
    prospectStrategyEventPersistenceSchema.parse(strategyEvent);
  }
  for (const schedule of store.prospectSchedules) {
    prospectSchedulePersistenceSchema.parse(schedule);
  }

  const campaigns = new Map<string, ProspectCampaign>();
  const versionKeys = new Set<string>();
  const versionsByCampaign = new Map<string, ProspectCampaignVersion[]>();
  const eventIds = new Set<string>();
  const strategies = new Map<string, ProspectStrategy>();
  const scheduleIds = new Set<string>();
  const strategyEventIds = new Set<string>();
  const strategyEventsByStrategy = new Map<string, ProspectStrategyEvent[]>();
  for (const campaign of store.prospectCampaigns) {
    if (campaigns.has(campaign.id)) throw new Error("获客项目存在重复主键");
    campaigns.set(campaign.id, campaign);
    const owner = store.users.find((item) => item.id === campaign.ownerId);
    if (!owner || owner.teamId !== campaign.teamId) {
      throw new Error("获客项目负责人不存在或团队不一致");
    }
    if (campaign.status === "archived" ? !campaign.archivedAt : Boolean(campaign.archivedAt)) {
      throw new Error("获客项目归档状态与归档时间不一致");
    }
    if (campaign.updatedAt < campaign.createdAt) {
      throw new Error("获客项目更新时间早于创建时间");
    }
  }
  for (const version of store.prospectCampaignVersions) {
    const campaign = campaigns.get(version.campaignId);
    if (!campaign || campaign.teamId !== version.teamId) {
      throw new Error("获客项目版本引用了不存在或跨团队的项目");
    }
    const key = [version.teamId, version.campaignId, version.version].join("|");
    if (versionKeys.has(key)) throw new Error("获客项目版本号重复");
    versionKeys.add(key);
    const normalized = normalizeProspectCampaignSnapshot(version.snapshot);
    if (!isDeepStrictEqual(normalized, version.snapshot)
      || prospectCampaignSnapshotHash(normalized) !== version.contentHash) {
      throw new Error("获客项目版本快照或内容哈希不一致");
    }
    const list = versionsByCampaign.get(version.campaignId) || [];
    list.push(version);
    versionsByCampaign.set(version.campaignId, list);
  }
  for (const campaign of store.prospectCampaigns) {
    const versions = versionsByCampaign.get(campaign.id) || [];
    const highestVersion = Math.max(0, ...versions.map((item) => item.version));
    if (!versions.some((item) => item.version === campaign.currentVersion)
      || highestVersion !== campaign.currentVersion) {
      throw new Error("获客项目当前版本指针无效");
    }
  }
  for (const auditEvent of store.prospectCampaignEvents) {
    if (eventIds.has(auditEvent.id)) throw new Error("获客项目审计事件主键重复");
    eventIds.add(auditEvent.id);
    const campaign = campaigns.get(auditEvent.campaignId);
    if (!campaign
      || campaign.teamId !== auditEvent.teamId
      || auditEvent.revision > campaign.revision) {
      throw new Error("获客项目审计事件引用无效");
    }
  }
  for (const strategy of store.prospectStrategies) {
    if (strategies.has(strategy.id)) throw new Error("获客搜索策略存在重复主键");
    strategies.set(strategy.id, strategy);
    const campaign = campaigns.get(strategy.campaignId);
    const version = store.prospectCampaignVersions.find((item) =>
      item.teamId === strategy.teamId
      && item.campaignId === strategy.campaignId
      && item.version === strategy.campaignVersion
    );
    if (!campaign
      || !version
      || campaign.teamId !== strategy.teamId
      || campaign.ownerId !== strategy.ownerId) {
      throw new Error("获客搜索策略引用无效或负责人和项目不一致");
    }
    const normalizedQuery = normalizeProspectStrategyQuery(strategy.query);
    const normalizedProviderPlan = normalizeProspectStrategyProviderPlan(
      strategy.providerPlan
    );
    if (!isDeepStrictEqual(normalizedQuery, strategy.query)
      || !isDeepStrictEqual(normalizedProviderPlan, strategy.providerPlan)
      || prospectStrategyFingerprint({
        version,
        query: normalizedQuery,
        providerPlan: normalizedProviderPlan
      }) !== strategy.queryFingerprint) {
      throw new Error("获客搜索策略规范化内容或查询指纹不一致");
    }
    if (strategy.updatedAt < strategy.createdAt) {
      throw new Error("获客搜索策略更新时间早于创建时间");
    }
    if (strategy.status === "draft"
      && (strategy.approvedBy
        || strategy.approvedAt
        || strategy.disabledBy
        || strategy.disabledAt)) {
      throw new Error("草稿搜索策略包含无效审批或禁用信息");
    }
    if (strategy.status === "approved"
      && (!strategy.approvedBy
        || !strategy.approvedAt
        || strategy.disabledBy
        || strategy.disabledAt)) {
      throw new Error("已审批搜索策略的审批状态不完整");
    }
    if (strategy.status === "disabled"
      && (!strategy.disabledBy || !strategy.disabledAt)) {
      throw new Error("已禁用搜索策略的禁用状态不完整");
    }
  }
  for (const schedule of store.prospectSchedules) {
    if (scheduleIds.has(schedule.id)) {
      throw new Error("定时获客计划存在重复主键");
    }
    scheduleIds.add(schedule.id);
    const campaign = campaigns.get(schedule.campaignId);
    const strategy = strategies.get(schedule.strategyId);
    const owner = store.users.find((item) => item.id === schedule.ownerId);
    if (!campaign
      || !strategy
      || !owner
      || campaign.teamId !== schedule.teamId
      || strategy.teamId !== schedule.teamId
      || strategy.campaignId !== schedule.campaignId
      || strategy.campaignVersion !== schedule.campaignVersion
      || owner.teamId !== schedule.teamId
      ) {
      throw new Error("定时获客计划引用无效或跨团队");
    }
    if (schedule.updatedAt < schedule.createdAt
      || schedule.nextRunAt < schedule.createdAt) {
      throw new Error("定时获客计划时间状态无效");
    }
    if (Boolean(schedule.lastRunAt) !== Boolean(schedule.lastPlannedAt)
      || Boolean(schedule.lastRunId) && !schedule.lastRunAt) {
      throw new Error("定时获客计划最近运行信息不完整");
    }
  }
  for (const strategyEvent of store.prospectStrategyEvents) {
    if (strategyEventIds.has(strategyEvent.id)) {
      throw new Error("获客搜索策略审计事件主键重复");
    }
    strategyEventIds.add(strategyEvent.id);
    const strategy = strategies.get(strategyEvent.strategyId);
    if (!strategy
      || strategy.teamId !== strategyEvent.teamId
      || strategy.campaignId !== strategyEvent.campaignId
      || strategyEvent.toRevision > strategy.revision
      || strategyEvent.fromRevision + 1 !== strategyEvent.toRevision) {
      throw new Error("获客搜索策略审计事件引用无效");
    }
    const list = strategyEventsByStrategy.get(strategyEvent.strategyId) || [];
    list.push(strategyEvent);
    strategyEventsByStrategy.set(strategyEvent.strategyId, list);
  }
  for (const strategy of store.prospectStrategies) {
    const events = (strategyEventsByStrategy.get(strategy.id) || [])
      .sort((left, right) => left.toRevision - right.toRevision);
    if (events.length !== strategy.revision
      || events[0]?.eventType !== "created"
      || events[0]?.fromRevision !== 0
      || events[0]?.toRevision !== 1
      || events.some((item, index) => item.toRevision !== index + 1)) {
      throw new Error("获客搜索策略 revision 与审计事件链不完整");
    }
  }
}

export function isValidPersistedRunTransition(
  fromStatus: ProspectSearchRun["status"],
  toStatus: ProspectSearchRun["status"]
) {
  const transitions: Record<
    ProspectSearchRun["status"],
    ReadonlySet<ProspectSearchRun["status"]>
  > = {
    queued: new Set([
      "running",
      "paused",
      "cancelled",
      "succeeded_empty"
    ]),
    running: new Set([
      "pause_requested",
      "paused",
      "cancel_requested",
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]),
    pause_requested: new Set([
      "paused",
      "cancel_requested",
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]),
    paused: new Set(["queued", "cancelled"]),
    cancel_requested: new Set(["cancelled"]),
    cancelled: new Set(),
    succeeded: new Set(),
    succeeded_empty: new Set(),
    partial_success: new Set(),
    failed: new Set()
  };
  return transitions[fromStatus].has(toStatus);
}

export function isValidPersistedShardTransition(
  fromStatus: ProspectRunShard["status"],
  toStatus: ProspectRunShard["status"]
) {
  const transitions: Record<
    ProspectRunShard["status"],
    ReadonlySet<ProspectRunShard["status"]>
  > = {
    queued: new Set([
      "running",
      "paused",
      "cancelled",
      "succeeded_empty"
    ]),
    running: new Set([
      "queued",
      "retry_scheduled",
      "pause_requested",
      "paused",
      "cancel_requested",
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]),
    retry_scheduled: new Set([
      "running",
      "pause_requested",
      "paused",
      "cancel_requested",
      "cancelled",
      "failed"
    ]),
    pause_requested: new Set([
      "paused",
      "cancel_requested",
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]),
    paused: new Set(["queued", "retry_scheduled", "cancelled"]),
    cancel_requested: new Set(["cancelled"]),
    cancelled: new Set(),
    succeeded: new Set(["cancelled"]),
    succeeded_empty: new Set(["cancelled"]),
    partial_success: new Set(["cancelled"]),
    failed: new Set(["cancelled"])
  };
  return transitions[fromStatus].has(toStatus);
}

function expectedPersistedRunEventType(
  fromStatus: ProspectSearchRun["status"],
  toStatus: ProspectSearchRun["status"]
): ProspectRunEvent["eventType"] | "" {
  if (fromStatus === "queued" && toStatus === "running") return "started";
  if (toStatus === "pause_requested") return "pause_requested";
  if (toStatus === "paused") return "paused";
  if (fromStatus === "paused" && toStatus === "queued") return "resumed";
  if (toStatus === "cancel_requested") return "cancel_requested";
  if (toStatus === "cancelled") return "cancelled";
  if (toStatus === "failed") return "failed";
  if (toStatus === "succeeded"
    || toStatus === "succeeded_empty"
    || toStatus === "partial_success") {
    return "completed";
  }
  return "";
}

export function validateProspectRunPersistence(store: CrmStore) {
  for (const run of store.prospectSearchRuns) {
    prospectSearchRunPersistenceSchema.parse(run);
  }
  for (const shard of store.prospectRunShards) {
    prospectRunShardPersistenceSchema.parse(shard);
  }
  for (const event of store.prospectRunEvents) {
    prospectRunEventPersistenceSchema.parse(event);
  }
  for (const binding of store.prospectRunQueueParentBindings) {
    prospectRunQueueParentBindingPersistenceSchema.parse(binding);
  }
  for (const binding of store.prospectRunQueueChildBindings) {
    prospectRunQueueChildBindingPersistenceSchema.parse(binding);
  }

  const campaigns = new Map(
    store.prospectCampaigns.map((item) => [
      `${item.teamId}|${item.id}`,
      item
    ])
  );
  const versions = new Map(
    store.prospectCampaignVersions.map((item) => [
      `${item.teamId}|${item.campaignId}|${item.version}`,
      item
    ])
  );
  const strategies = new Map(
    store.prospectStrategies.map((item) => [
      `${item.teamId}|${item.campaignId}|${item.campaignVersion}|${item.id}`,
      item
    ])
  );
  const runs = new Map<string, ProspectSearchRun>();
  const idempotencyScopes = new Set<string>();
  const activeScopes = new Set<string>();
  const shardsByRun = new Map<string, ProspectRunShard[]>();
  const eventsByRun = new Map<string, ProspectRunEvent[]>();
  const shardIds = new Set<string>();
  const eventIds = new Set<string>();
  const activeRunStatuses = new Set<ProspectSearchRun["status"]>([
    "queued",
    "running",
    "pause_requested",
    "paused",
    "cancel_requested"
  ]);

  for (const run of store.prospectSearchRuns) {
    if (runs.has(run.id)) throw new Error("获客搜索运行存在重复主键");
    runs.set(run.id, run);
    const campaign = campaigns.get(`${run.teamId}|${run.campaignId}`);
    const version = versions.get(
      `${run.teamId}|${run.campaignId}|${run.campaignVersion}`
    );
    const strategy = strategies.get(
      `${run.teamId}|${run.campaignId}|${run.campaignVersion}|${run.strategyId}`
    );
    if (!campaign || !version || !strategy) {
      throw new Error("获客搜索运行引用了不存在或跨团队的项目版本或策略");
    }
    if (run.updatedAt < run.createdAt) {
      throw new Error("获客搜索运行更新时间早于创建时间");
    }
    if (run.status === "queued" && (run.pausedAt || run.cancelledAt)) {
      throw new Error("排队中的获客搜索运行包含无效暂停或取消时间");
    }
    if (run.status === "paused" && (!run.pausedAt || run.cancelledAt)) {
      throw new Error("暂停的获客搜索运行时间状态不完整");
    }
    if (run.status === "cancelled" && !run.cancelledAt) {
      throw new Error("已取消的获客搜索运行缺少取消时间");
    }
    if ((run.pausedAt
        && (run.pausedAt < run.createdAt || run.pausedAt > run.updatedAt))
      || (run.cancelledAt
        && (run.cancelledAt < run.createdAt
          || run.cancelledAt > run.updatedAt))) {
      throw new Error("获客搜索运行状态时间超出生命周期");
    }
    const idempotencyScope = [
      run.teamId,
      run.createdBy,
      run.operationCode,
      run.idempotencyKeyHash
    ].join("|");
    if (idempotencyScopes.has(idempotencyScope)) {
      throw new Error("获客搜索运行幂等作用域重复");
    }
    idempotencyScopes.add(idempotencyScope);
    if (activeRunStatuses.has(run.status)) {
      const activeScope = [
        run.teamId,
        run.ownerId,
        run.queryFingerprint
      ].join("|");
      if (activeScopes.has(activeScope)) {
        throw new Error("同一负责人存在重复的活动获客搜索运行");
      }
      activeScopes.add(activeScope);
      if (campaign.ownerId !== run.ownerId
        || strategy.ownerId !== run.ownerId) {
        throw new Error("活动获客搜索运行的负责人和当前项目或策略不一致");
      }
    }

    const snapshot = run.executionSnapshot;
    if (prospectRunExecutionSnapshotHash(snapshot)
      !== run.executionSnapshotHash) {
      throw new Error("获客搜索运行执行快照哈希不一致");
    }
    if (snapshot.campaign.id !== run.campaignId
      || snapshot.campaign.version !== run.campaignVersion
      || snapshot.campaign.contentHash !== version.contentHash
      || !isDeepStrictEqual(snapshot.campaign.snapshot, version.snapshot)) {
      throw new Error("获客搜索运行项目版本快照不一致");
    }
    if (snapshot.strategy.id !== run.strategyId
      || snapshot.strategy.revision > strategy.revision
      || snapshot.strategy.name !== strategy.name
      || snapshot.strategy.queryFingerprint !== run.queryFingerprint
      || run.queryFingerprint !== strategy.queryFingerprint
      || !isDeepStrictEqual(snapshot.strategy.query, strategy.query)) {
      throw new Error("获客搜索运行策略快照不一致");
    }
    if (snapshot.queryPlan) {
      const mission = store.prospectSuperSearchMissions.find((item) =>
        item.id === snapshot.queryPlan?.missionId
        && item.teamId === run.teamId
        && item.ownerId === run.ownerId
        && item.campaignId === run.campaignId
        && item.strategyId === run.strategyId
      );
      if (!mission || snapshot.queryPlan.roundNo > mission.maxRounds) {
        throw new Error("获客搜索运行引用了无效的超级搜索任务");
      }
      validateProspectSearchQueryPlan({
        metadata: snapshot.queryPlan,
        resolvedQuery: snapshot.resolvedQuery,
        providerResolvedQueries: snapshot.providerResolvedQueries
      });
    } else {
      const resolvedQuery = resolveProspectStrategyQuery(
        snapshot.strategy.query,
        version
      );
      if (!isDeepStrictEqual(snapshot.resolvedQuery, resolvedQuery)) {
        throw new Error("获客搜索运行解析查询快照不一致");
      }
    }
    if (snapshot.providerPlan.length !== strategy.providerPlan.length) {
      throw new Error("获客搜索运行数据源快照数量不一致");
    }
    const providerCodes = new Set<string>();
    snapshot.providerPlan.forEach((provider, index) => {
      const strategyProvider = strategy.providerPlan[index];
      if (!strategyProvider
        || providerCodes.has(provider.providerCode)
        || provider.position !== index + 1
        || provider.providerCode !== strategyProvider.providerId
        || provider.priority !== strategyProvider.priority
        || provider.pageLimit !== strategyProvider.pageLimit
        || provider.resultLimit !== strategyProvider.resultLimit
        || provider.budgetLimit !== strategyProvider.budgetLimit
        || provider.currency !== strategyProvider.currency
        || !isDeepStrictEqual(
          provider.capabilities,
          [...provider.capabilities].sort()
        )) {
        throw new Error("获客搜索运行数据源快照内容不一致");
      }
      providerCodes.add(provider.providerCode);
    });
  }

  for (const shard of store.prospectRunShards) {
    if (shardIds.has(shard.id)) throw new Error("获客搜索运行分片主键重复");
    shardIds.add(shard.id);
    const run = runs.get(shard.runId);
    if (!run || run.teamId !== shard.teamId) {
      throw new Error("获客搜索运行分片引用无效或跨团队");
    }
    const list = shardsByRun.get(shard.runId) || [];
    list.push(shard);
    shardsByRun.set(shard.runId, list);
  }

  for (const event of store.prospectRunEvents) {
    if (eventIds.has(event.id)) {
      throw new Error("获客搜索运行审计事件主键重复");
    }
    eventIds.add(event.id);
    const run = runs.get(event.runId);
    if (!run || run.teamId !== event.teamId) {
      throw new Error("获客搜索运行审计事件引用无效或跨团队");
    }
    const list = eventsByRun.get(event.runId) || [];
    list.push(event);
    eventsByRun.set(event.runId, list);
  }

  for (const run of store.prospectSearchRuns) {
    const shards = (shardsByRun.get(run.id) || [])
      .sort((left, right) => left.position - right.position);
    if (shards.length !== run.executionSnapshot.providerPlan.length) {
      throw new Error("获客搜索运行分片集合不完整");
    }
    const shardProviderCodes = new Set<string>();
    shards.forEach((shard, index) => {
      const provider = run.executionSnapshot.providerPlan[index];
      if (!provider
        || shardProviderCodes.has(shard.providerCode)
        || shard.teamId !== run.teamId
        || shard.providerCode !== provider.providerCode
        || shard.position !== provider.position
        || shard.pageLimit !== provider.pageLimit
        || shard.resultLimit !== provider.resultLimit
        || shard.budgetLimit !== provider.budgetLimit
        || shard.currency !== provider.currency
        || shard.adapterVersion !== provider.adapterVersion
        || shard.contractVersion !== provider.contractVersion
        || shard.catalogVersion !== provider.catalogVersion
        || !isDeepStrictEqual(shard.capabilities, provider.capabilities)
        || shard.accessMode !== provider.accessMode
        || shard.hasCursor
        || shard.createdAt !== run.createdAt
        || shard.updatedAt < shard.createdAt
        || (run.queueBridgeVersion === null && shard.status !== run.status)) {
        throw new Error("获客搜索运行分片与不可变执行快照不一致");
      }
      shardProviderCodes.add(shard.providerCode);
    });

    const events = (eventsByRun.get(run.id) || [])
      .sort((left, right) => left.sequence - right.sequence);
    if (events.length !== run.revision
      || events[0]?.eventType !== "created"
      || events[0]?.sequence !== 1
      || events[0]?.fromStatus !== ""
      || events[0]?.toStatus !== "queued"
      || events[0]?.fromRevision !== 0
      || events[0]?.toRevision !== 1
      || events[0]?.createdAt !== run.createdAt) {
      throw new Error("获客搜索运行 revision 与首个审计事件不一致");
    }
    let previousStatus: ProspectSearchRun["status"] = "queued";
    let previousCreatedAt = events[0]?.createdAt || "";
    events.forEach((event, index) => {
      if (event.sequence !== index + 1
        || event.fromRevision !== index
        || event.toRevision !== index + 1
        || event.createdAt < previousCreatedAt) {
        throw new Error("获客搜索运行审计事件序列不连续");
      }
      if (index > 0) {
        const expectedType = expectedPersistedRunEventType(
          previousStatus,
          event.toStatus
        );
        if (event.fromStatus !== previousStatus
          || !isValidPersistedRunTransition(previousStatus, event.toStatus)
          || event.eventType !== expectedType) {
          throw new Error("获客搜索运行审计事件状态转换无效");
        }
      }
      previousStatus = event.toStatus;
      previousCreatedAt = event.createdAt;
    });
    const lastEvent = events.at(-1);
    if (!lastEvent
      || lastEvent.toStatus !== run.status
      || lastEvent.toRevision !== run.revision
      || lastEvent.createdAt !== run.updatedAt) {
      throw new Error("获客搜索运行当前状态与审计事件链不一致");
    }
  }
  validateProspectExecutionPersistence(store);
  validateAllProspectRunQueueBridges(store);
}

function validateProspectExecutionPersistence(store: CrmStore) {
  const hashPattern = /^[a-f0-9]{64}$/;
  const executionFactsCount =
    store.prospectExecutionCheckpoints.length
    + store.prospectExecutionLeases.length
    + store.prospectExecutionAttempts.length
    + store.prospectProviderRequestLedgers.length
    + store.prospectProviderRequestDispatches.length
    + store.prospectProviderRequestEvents.length
    + store.prospectProviderRequestAttemptBindings.length
    + store.prospectProviderRequestAccountingEvidence.length
    + store.prospectStrategySourcePositions.length
    + store.prospectExecutionPages.length
    + store.prospectExecutionEvents.length
    + store.prospectExecutionThrottleBuckets.length;
  if (store.prospectExecutionKernelStates.length > 1
    || (executionFactsCount > 0
      && store.prospectExecutionKernelStates.length !== 1)) {
    throw new Error("搜索执行内核状态数量无效");
  }
  const kernelState = store.prospectExecutionKernelStates[0];
  if (kernelState && (kernelState.id !== "search_execution_kernel_v1"
    || !Number.isInteger(kernelState.kernelEpoch)
    || kernelState.kernelEpoch < 1
    || !kernelState.instanceId
    || kernelState.updatedAt < kernelState.startedAt)) {
    throw new Error("搜索执行内核 epoch 状态无效");
  }

  const runs = new Map(
    store.prospectSearchRuns.map((item) => [item.id, item])
  );
  const shards = new Map(
    store.prospectRunShards.map((item) => [item.id, item])
  );
  const jobs = new Map(store.agentJobs.map((item) => [item.id, item]));
  const parentBindingsByRun = new Map(
    store.prospectRunQueueParentBindings.map((item) => [item.runId, item])
  );
  const childBindingsByShard = new Map(
    store.prospectRunQueueChildBindings.map((item) => [item.shardId, item])
  );
  const checkpointsByShard = new Map<string, ProspectExecutionCheckpoint>();
  const checkpointIds = new Set<string>();
  for (const checkpoint of store.prospectExecutionCheckpoints) {
    const run = runs.get(checkpoint.runId);
    const shard = shards.get(checkpoint.shardId);
    const job = jobs.get(checkpoint.jobId);
    const binding = childBindingsByShard.get(checkpoint.shardId);
    if (checkpointIds.has(checkpoint.id)
      || checkpointsByShard.has(checkpoint.shardId)
      || !run
      || !shard
      || !job
      || !binding
      || checkpoint.teamId !== run.teamId
      || checkpoint.ownerId !== run.ownerId
      || shard.teamId !== run.teamId
      || shard.runId !== run.id
      || checkpoint.providerCode !== shard.providerCode
      || binding.teamId !== checkpoint.teamId
      || binding.runId !== checkpoint.runId
      || binding.ownerId !== checkpoint.ownerId
      || binding.jobId !== checkpoint.jobId
      || job.teamId !== checkpoint.teamId
      || job.ownerId !== checkpoint.ownerId
      || job.jobType !== "prospect.provider.fetch"
      || checkpoint.runEpoch < 1
      || checkpoint.runEpoch > run.executionEpoch
      || checkpoint.checkpointNo < 1
      || checkpoint.pageSequence < 0
      || checkpoint.totalCallCount < 0
      || checkpoint.checkpointCallCount < 0
      || checkpoint.checkpointCallCount > 3
      || checkpoint.acceptedCount < 0
      || checkpoint.rawCount < 0
      || checkpoint.invalidCount < 0
      || checkpoint.duplicateCount < 0
      || checkpoint.acceptedCount > shard.resultLimit
      || checkpoint.pageSequence > shard.pageLimit
      || checkpoint.version < 1
      || checkpoint.updatedAt < checkpoint.createdAt
      || Boolean(checkpoint.encryptedCursor) !== Boolean(checkpoint.cursorHash)
      || (checkpoint.cursorHash && !hashPattern.test(checkpoint.cursorHash))
      || (checkpoint.completionReason && checkpoint.encryptedCursor)) {
      throw new Error("搜索执行 checkpoint 引用、计数或作用域无效");
    }
    checkpointIds.add(checkpoint.id);
    checkpointsByShard.set(checkpoint.shardId, checkpoint);
  }

  const leaseIds = new Set<string>();
  const activeRunScopes = new Set<string>();
  const activeJobScopes = new Set<string>();
  const fenceScopes = new Set<string>();
  const leasesById = new Map<string, ProspectExecutionLease>();
  for (const lease of store.prospectExecutionLeases) {
    const run = runs.get(lease.runId);
    const shard = shards.get(lease.shardId);
    const job = jobs.get(lease.jobId);
    const binding = childBindingsByShard.get(lease.shardId);
    const fenceScope = `${lease.teamId}|${lease.jobId}|${lease.fenceToken}`;
    if (leaseIds.has(lease.id)
      || fenceScopes.has(fenceScope)
      || !kernelState
      || !run
      || !shard
      || !job
      || !binding
      || lease.teamId !== run.teamId
      || lease.ownerId !== run.ownerId
      || shard.teamId !== run.teamId
      || shard.runId !== run.id
      || binding.jobId !== lease.jobId
      || binding.teamId !== lease.teamId
      || binding.ownerId !== lease.ownerId
      || job.teamId !== lease.teamId
      || job.ownerId !== lease.ownerId
      || job.jobType !== "prospect.provider.fetch"
      || lease.kernelEpoch < 1
      || lease.kernelEpoch > kernelState.kernelEpoch
      || lease.runEpoch < 1
      || lease.runEpoch > run.executionEpoch
      || lease.fenceToken < 1
      || !hashPattern.test(lease.claimTokenHmac)
      || !lease.workerId
      || lease.version < 1
      || lease.heartbeatAt < lease.claimedAt
      || lease.expiresAt < lease.heartbeatAt
      || lease.deadlineAt < lease.expiresAt
      || (lease.requestStartedAt
        && lease.requestStartedAt < lease.claimedAt)
      || (lease.releasedAt && lease.releasedAt < lease.claimedAt)) {
      throw new Error("搜索执行租约引用、epoch、fence 或时间状态无效");
    }
    if (lease.status === "active") {
      const runScope = `${lease.teamId}|${lease.runId}`;
      const jobScope = `${lease.teamId}|${lease.jobId}`;
      const validRunEpoch = run.status === "cancel_requested"
        ? lease.runEpoch === run.executionEpoch - 1
        : lease.runEpoch === run.executionEpoch;
      if (activeRunScopes.has(runScope)
        || activeJobScopes.has(jobScope)
        || !validRunEpoch
        || !["running", "pause_requested", "cancel_requested"].includes(
          run.status
        )
        || !["running", "pause_requested", "cancel_requested"].includes(
          shard.status
        )
        || job.status !== "running"
        || lease.releasedAt
        || lease.releaseReason) {
        throw new Error("同一搜索运行或任务存在冲突的活动租约");
      }
      activeRunScopes.add(runScope);
      activeJobScopes.add(jobScope);
    } else if (!lease.releasedAt || !lease.releaseReason) {
      throw new Error("已释放或过期的搜索执行租约缺少结算事实");
    }
    leaseIds.add(lease.id);
    fenceScopes.add(fenceScope);
    leasesById.set(lease.id, lease);
  }

  const attemptIds = new Set<string>();
  const attemptLeaseIds = new Set<string>();
  const sentCallScopes = new Set<string>();
  const attemptsByShard = new Map<string, ProspectExecutionAttempt[]>();
  const attemptsById = new Map<string, ProspectExecutionAttempt>();
  for (const attempt of store.prospectExecutionAttempts) {
    const run = runs.get(attempt.runId);
    const shard = shards.get(attempt.shardId);
    const job = jobs.get(attempt.jobId);
    const lease = leasesById.get(attempt.leaseId);
    const checkpoint = checkpointsByShard.get(attempt.shardId);
    const sentCallScope = [
      attempt.teamId,
      attempt.shardId,
      attempt.checkpointNo,
      attempt.checkpointCallNo
    ].join("|");
    if (attemptIds.has(attempt.id)
      || attemptLeaseIds.has(attempt.leaseId)
      || !run
      || !shard
      || !job
      || !lease
      || !checkpoint
      || attempt.teamId !== run.teamId
      || attempt.ownerId !== run.ownerId
      || attempt.runId !== lease.runId
      || attempt.shardId !== lease.shardId
      || attempt.jobId !== lease.jobId
      || attempt.providerCode !== shard.providerCode
      || attempt.checkpointNo < 1
      || attempt.checkpointNo > checkpoint.checkpointNo
      || attempt.checkpointCallNo < 0
      || attempt.checkpointCallNo > 3
      || attempt.providerAttemptNo < 0
      || attempt.version < 1
      || (attempt.requestHash && !hashPattern.test(attempt.requestHash))
      || (attempt.responseHash && !hashPattern.test(attempt.responseHash))
      || (attempt.retryAfterAt && !attempt.retryable)
      || (attempt.costAmount !== null && attempt.costAmount < 0)
      || (attempt.costKind === "unknown"
        ? attempt.costAmount !== null || Boolean(attempt.currency)
        : attempt.costAmount === null || !/^[A-Z]{3}$/.test(attempt.currency))
      || (attempt.checkpointCallNo > 0
        && (!attempt.requestHash || !attempt.startedAt))
      || (attempt.status === "claimed"
        && (attempt.checkpointCallNo !== 0
          || attempt.startedAt
          || attempt.finishedAt))
      || (attempt.status === "request_started"
        && (!attempt.startedAt || attempt.finishedAt))
      || (!["claimed", "request_started"].includes(attempt.status)
        && !attempt.finishedAt)) {
      throw new Error("搜索执行尝试引用、调用次数、成本或状态无效");
    }
    if (attempt.checkpointCallNo > 0) {
      if (sentCallScopes.has(sentCallScope)) {
        throw new Error("同一 checkpoint 调用序号被重复使用");
      }
      sentCallScopes.add(sentCallScope);
    }
    if (attempt.usageJson) {
      try {
        const usage = JSON.parse(attempt.usageJson);
        if (!usage
          || Array.isArray(usage)
          || typeof usage !== "object"
          || hasForbiddenExecutionFactKey(usage)) {
          throw new Error("invalid usage");
        }
      } catch {
        throw new Error("搜索执行尝试 usage 事实不安全或不是有效 JSON");
      }
    }
    attemptIds.add(attempt.id);
    attemptLeaseIds.add(attempt.leaseId);
    attemptsById.set(attempt.id, attempt);
    const grouped = attemptsByShard.get(attempt.shardId) || [];
    grouped.push(attempt);
    attemptsByShard.set(attempt.shardId, grouped);
  }
  if (store.prospectExecutionLeases.some(
    (lease) => !attemptLeaseIds.has(lease.id)
  )) {
    throw new Error("搜索执行租约缺少唯一的尝试事实");
  }

  const pageIds = new Set<string>();
  const pageAttemptIds = new Set<string>();
  const pagesByShard = new Map<string, ProspectExecutionPage[]>();
  for (const page of store.prospectExecutionPages) {
    const run = runs.get(page.runId);
    const shard = shards.get(page.shardId);
    const job = jobs.get(page.jobId);
    const attempt = attemptsById.get(page.attemptId);
    if (pageIds.has(page.id)
      || pageAttemptIds.has(page.attemptId)
      || !run
      || !shard
      || !job
      || !attempt
      || page.teamId !== run.teamId
      || page.ownerId !== run.ownerId
      || page.runId !== attempt.runId
      || page.shardId !== attempt.shardId
      || page.jobId !== attempt.jobId
      || page.providerCode !== attempt.providerCode
      || page.checkpointNo !== attempt.checkpointNo
      || page.payloadHash !== attempt.responseHash
      || attempt.status !== "succeeded"
      || !hashPattern.test(page.payloadHash)
      || page.pageSequence < 1
      || page.acceptedCount < 0
      || page.rawCount < 0
      || page.invalidCount < 0
      || page.duplicateCount < 0
      || page.acceptedCount + page.invalidCount + page.duplicateCount
        > page.rawCount) {
      throw new Error("搜索执行页摘要引用、哈希或计数无效");
    }
    pageIds.add(page.id);
    pageAttemptIds.add(page.attemptId);
    const grouped = pagesByShard.get(page.shardId) || [];
    grouped.push(page);
    pagesByShard.set(page.shardId, grouped);
  }

  const sourcePositionIds = new Set<string>();
  const sourcePositionScopes = new Set<string>();
  for (const position of store.prospectStrategySourcePositions) {
    prospectStrategySourcePositionPersistenceSchema.parse(position);
    const run = runs.get(position.sourceRunId);
    const shard = shards.get(position.sourceShardId);
    const page = store.prospectExecutionPages.find(
      (item) => item.id === position.sourcePageId
    );
    const attempt = page ? attemptsById.get(page.attemptId) : null;
    const ledger = attempt
      ? store.prospectProviderRequestLedgers.find(
          (item) => item.originAttemptId === attempt.id
        )
      : null;
    const timeWindow = run?.executionSnapshot.resolvedQuery.timeWindow;
    const allowedConnectionIds = new Set([
      `fake:${position.providerCode}`,
      `builtin:${position.providerCode}`,
      ...store.providerConnections
        .filter((item) =>
          item.providerId === position.providerCode
          && item.teamId === position.teamId
          && item.ownerId === position.ownerId
          && item.scope === "personal"
        )
        .map((item) => item.id)
    ]);
    const scope = [
      position.teamId,
      position.ownerId,
      position.identityHash
    ].join("|");
    if (sourcePositionIds.has(position.id)
      || sourcePositionScopes.has(scope)
      || position.identityHash
        !== prospectStrategySourcePositionIdentityHash(position)
      || !run
      || !shard
      || !page
      || !attempt
      || position.teamId !== run.teamId
      || position.ownerId !== run.ownerId
      || position.campaignId !== run.campaignId
      || position.campaignVersion !== run.campaignVersion
      || position.strategyId !== run.strategyId
      || position.queryFingerprint !== run.queryFingerprint
      || position.providerCode !== shard.providerCode
      || position.adapterVersion !== shard.adapterVersion
      || position.contractVersion !== shard.contractVersion
      || position.catalogVersion !== shard.catalogVersion
      || position.endpointCode !== "company-search"
      || position.timeWindowMode !== timeWindow?.mode
      || position.timeWindowFrom !== timeWindow?.from
      || position.timeWindowTo !== timeWindow?.to
      || shard.teamId !== run.teamId
      || shard.runId !== run.id
      || page.teamId !== run.teamId
      || page.ownerId !== run.ownerId
      || page.runId !== run.id
      || page.shardId !== shard.id
      || page.providerCode !== shard.providerCode
      || position.sourceCheckpointNo !== page.checkpointNo
      || position.sourcePageSequence !== page.pageSequence
      || position.updatedAt !== page.createdAt
      || position.updatedAt < position.createdAt
      || (ledger
        ? ledger.connectionId !== position.connectionId
          || ledger.endpointCode !== position.endpointCode
          || ledger.providerCode !== position.providerCode
          || ledger.runId !== run.id
          || ledger.shardId !== shard.id
        : !allowedConnectionIds.has(position.connectionId))) {
      throw new Error("获客数据源续搜位置身份、来源或团队作用域无效");
    }
    sourcePositionIds.add(position.id);
    sourcePositionScopes.add(scope);
  }

  for (const checkpoint of store.prospectExecutionCheckpoints) {
    const attempts = attemptsByShard.get(checkpoint.shardId) || [];
    const sentAttempts = attempts.filter(
      (item) => item.checkpointCallNo > 0
    );
    const currentCalls = sentAttempts
      .filter((item) => item.checkpointNo === checkpoint.checkpointNo)
      .sort((left, right) =>
        left.checkpointCallNo - right.checkpointCallNo
      );
    const pages = (pagesByShard.get(checkpoint.shardId) || [])
      .sort((left, right) => left.pageSequence - right.pageSequence);
    const totals = pages.reduce(
      (sum, page) => ({
        accepted: sum.accepted + page.acceptedCount,
        raw: sum.raw + page.rawCount,
        invalid: sum.invalid + page.invalidCount,
        duplicate: sum.duplicate + page.duplicateCount
      }),
      { accepted: 0, raw: 0, invalid: 0, duplicate: 0 }
    );
    if (checkpoint.totalCallCount !== sentAttempts.length
      || checkpoint.checkpointCallCount !== currentCalls.length
      || currentCalls.some(
        (attempt, index) => attempt.checkpointCallNo !== index + 1
      )
      || checkpoint.pageSequence !== pages.length
      || pages.some((page, index) => page.pageSequence !== index + 1)
      || checkpoint.acceptedCount !== totals.accepted
      || checkpoint.rawCount !== totals.raw
      || checkpoint.invalidCount !== totals.invalid
      || checkpoint.duplicateCount !== totals.duplicate) {
      throw new Error("搜索执行 checkpoint 与调用或页摘要聚合不一致");
    }
  }

  const executionEventIds = new Set<string>();
  for (const event of store.prospectExecutionEvents) {
    const run = runs.get(event.runId);
    const shard = event.shardId ? shards.get(event.shardId) : null;
    const job = event.jobId ? jobs.get(event.jobId) : null;
    const parentBinding = parentBindingsByRun.get(event.runId);
    const childBinding = event.shardId
      ? childBindingsByShard.get(event.shardId)
      : null;
    if (executionEventIds.has(event.id)
      || !kernelState
      || !run
      || event.teamId !== run.teamId
      || event.ownerId !== run.ownerId
      || event.kernelEpoch < 1
      || event.kernelEpoch > kernelState.kernelEpoch
      || event.runEpoch < 1
      || event.runEpoch > run.executionEpoch
      || event.fenceToken < 0
      || !hashPattern.test(event.detailHash)
      || (event.shardId
        ? !shard
          || !job
          || !childBinding
          || shard.runId !== run.id
          || shard.teamId !== run.teamId
          || childBinding.jobId !== event.jobId
          || childBinding.runId !== run.id
        : event.jobId
          && (!job
            || !parentBinding
            || parentBinding.jobId !== event.jobId))) {
      throw new Error("搜索执行事件引用、epoch 或摘要无效");
    }
    executionEventIds.add(event.id);
  }

  const throttleIds = new Set<string>();
  const throttleScopes = new Set<string>();
  for (const throttle of store.prospectExecutionThrottleBuckets) {
    const expectedId = createHash("sha256").update([
      throttle.teamId,
      throttle.providerCode,
      throttle.connectionId
    ].join("\u001f")).digest("hex");
    const scope = [
      throttle.teamId,
      throttle.providerCode,
      throttle.connectionId
    ].join("|");
    if (throttleIds.has(throttle.id)
      || throttleScopes.has(scope)
      || throttle.id !== expectedId
      || !throttle.teamId
      || !throttle.providerCode
      || !throttle.connectionId
      || throttle.version < 1) {
      throw new Error("搜索执行限流桶作用域、版本或摘要无效");
    }
    throttleIds.add(throttle.id);
    throttleScopes.add(scope);
  }
  validateProspectProviderRequestPersistence(store);
}
