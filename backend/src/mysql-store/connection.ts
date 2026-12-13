// 实例锁、快照、prospect 缓存装配与持久化
import { loadProspectExecutionState } from "./loaders/execution.js";
import { loadProspectCampaignEvents, loadProspectCampaignVersions, loadProspectCampaigns, loadProspectRunState, loadProspectSchedules, loadProspectStrategies, loadProspectStrategyEvents } from "./loaders/prospect.js";
import { MysqlQuerySource } from "./loaders/trade.js";
import { rows } from "./schema/helpers.js";
import { appendProspectCampaignHistoryRows, appendProspectRunFeedRows, appendProspectRunQueueBindingRows, appendProspectStrategyHistoryRows, appendProviderRequestLogRows, replaceRows, syncAgentJobIdempotencyAliasRows, syncAgentJobRows, syncProspectCampaignRows, syncProspectExecutionCheckpoints, syncProspectExecutionKernelState, syncProspectExecutionLeases, syncProspectScheduleRows, syncProspectStrategyRows } from "./sync/prospect.js";
import { appendProspectExecutionPagesAndEvents, appendProspectProviderRequestFacts, appendProspectRunEventRows, appendProspectSourceRawRows, mysqlDate, syncProspectExecutionAttempts, syncProspectExecutionThrottles, syncProspectProviderRequestDispatches, syncProspectProviderRequestLedgers, syncProspectRunShardRows, syncProspectSearchRunRows, syncProspectStrategySourcePositions } from "./sync/provider.js";
import { validateProspectCampaignPersistence, validateProspectRunPersistence } from "./validate/campaign.js";
import { validateFormalCampaignNamespace } from "./validate/opportunity.js";
import mysql from "mysql2/promise";
import {
  isProspectRunBridgeJob,
  recoverInterruptedAgentJobs
} from "../agent-jobs.js";
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../data.js";
import type { CrmStore, PersistedStoreMutation } from "../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../types.js";

export type MysqlStoreProcessRole = "api" | "worker";

export async function acquireProductionInstanceLock(
  pool: mysql.Pool,
  processRole: MysqlStoreProcessRole
) {
  const connection = await pool.getConnection();
  const lockName = `goodjob_crm_backend_${processRole}_single_instance`;
  const [rows] = await connection.query(
    "SELECT GET_LOCK(?, 0) AS acquired",
    [lockName]
  );
  const result = (rows as Array<{ acquired: number }>)[0];
  if (Number(result?.acquired || 0) !== 1) {
    connection.release();
    throw new Error(
      `同一数据库已有 GoodJob CRM ${processRole} 实例运行，拒绝重复启动`
    );
  }
  const timer = setInterval(async () => {
    try {
      // GET_LOCK 的锁跟着这条连接走：连接活着 = 锁还握在本进程手里，连接断开
      // MySQL 会自动释放锁。所以探活用 COM_PING 就够了，不必每 15 秒发一条
      // IS_USED_LOCK 查询去问 MySQL「锁还在不在」。
      await connection.ping();
    } catch {
      console.error("GoodJob CRM 单实例数据库锁连接已断开，进程即将退出");
      process.exit(1);
    }
  }, 30000);
  timer.unref();
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    try {
      await connection.query(
        "SELECT RELEASE_LOCK(?) AS released",
        [lockName]
      );
    } finally {
      connection.release();
    }
  };
}

export function createSerializedPersistence<T>(
  snapshot: () => T,
  operation: (value: T) => Promise<void>
) {
  const enqueue = createSerializedTaskQueue();
  return () => enqueue(() => operation(snapshot()));
}

export function createSerializedTaskQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(operation: () => Promise<T>) => {
    const current = tail.then(operation);
    tail = current.catch(() => undefined);
    return current;
  };
}

export function createReloadGuard(
  reload: () => Promise<void>,
  now: () => number = Date.now
) {
  let lastCompletedAt = 0;
  return async (maxAgeMs = 0) => {
    if (maxAgeMs > 0 && lastCompletedAt > 0
      && now() - lastCompletedAt < maxAgeMs) {
      return;
    }
    await reload();
    lastCompletedAt = now();
  };
}

export function persistenceSnapshot(store: CrmStore): CrmStore {
  const snapshot = Object.fromEntries(
    Object.entries(store).map(([key, value]) => [
      key,
      Array.isArray(value) ? structuredClone(value) : value
    ])
  ) as unknown as CrmStore;
  snapshot.persist = async () => undefined;
  return snapshot;
}

export function validationView(store: CrmStore): CrmStore {
  const view = { ...store } as CrmStore;
  view.persist = async () => undefined;
  return view;
}

type LoadedProspectRunState =
  Awaited<ReturnType<typeof loadProspectRunState>>;

type LoadedProspectExecutionState =
  Awaited<ReturnType<typeof loadProspectExecutionState>>;

type LoadedProspectCampaignState = {
  campaigns: ProspectCampaign[];
  versions: ProspectCampaignVersion[];
  events: ProspectCampaignEvent[];
  strategies: ProspectStrategy[];
  strategyEvents: ProspectStrategyEvent[];
  schedules: ProspectSchedule[];
};

export async function loadProspectCampaignState(
  source: MysqlQuerySource
): Promise<LoadedProspectCampaignState> {
  return {
    campaigns: await loadProspectCampaigns(source),
    versions: await loadProspectCampaignVersions(source),
    events: await loadProspectCampaignEvents(source),
    strategies: await loadProspectStrategies(source),
    strategyEvents: await loadProspectStrategyEvents(source),
    schedules: await loadProspectSchedules(source)
  };
}

export function replaceProspectCampaignCache(
  store: CrmStore,
  loaded: LoadedProspectCampaignState
) {
  store.prospectCampaigns.splice(
    0,
    store.prospectCampaigns.length,
    ...loaded.campaigns
  );
  store.prospectCampaignVersions.splice(
    0,
    store.prospectCampaignVersions.length,
    ...loaded.versions
  );
  store.prospectCampaignEvents.splice(
    0,
    store.prospectCampaignEvents.length,
    ...loaded.events
  );
  store.prospectStrategies.splice(
    0,
    store.prospectStrategies.length,
    ...loaded.strategies
  );
  store.prospectStrategyEvents.splice(
    0,
    store.prospectStrategyEvents.length,
    ...loaded.strategyEvents
  );
  store.prospectSchedules.splice(
    0,
    store.prospectSchedules.length,
    ...loaded.schedules
  );
}

export function replaceProspectExecutionCache(
  store: CrmStore,
  loaded: {
    runState: LoadedProspectRunState;
    jobs: AgentJob[];
    jobAliases: AgentJobIdempotencyAlias[];
    executionState: LoadedProspectExecutionState;
  }
) {
  // 校验只读，用浅拷贝视图代替整库深拷贝（见 validationView 注释）
  const candidate = validationView(store);
  candidate.prospectSearchRuns = loaded.runState.runs;
  candidate.prospectRunShards = loaded.runState.shards;
  candidate.prospectRunEvents = loaded.runState.events;
  candidate.agentJobs = loaded.jobs;
  candidate.agentJobIdempotencyAliases = loaded.jobAliases;
  candidate.prospectRunQueueParentBindings =
    loaded.runState.parentBindings;
  candidate.prospectRunQueueChildBindings =
    loaded.runState.childBindings;
  candidate.prospectExecutionKernelStates =
    loaded.executionState.kernelStates;
  candidate.prospectExecutionCheckpoints =
    loaded.executionState.checkpoints;
  candidate.prospectStrategySourcePositions =
    loaded.executionState.sourcePositions;
  candidate.prospectExecutionLeases =
    loaded.executionState.leases;
  candidate.prospectExecutionAttempts =
    loaded.executionState.attempts;
  candidate.prospectProviderRequestLedgers =
    loaded.executionState.providerRequestLedgers;
  candidate.prospectProviderRequestDispatches =
    loaded.executionState.providerRequestDispatches;
  candidate.prospectProviderRequestAttemptBindings =
    loaded.executionState.providerRequestAttemptBindings;
  candidate.prospectProviderRequestEvents =
    loaded.executionState.providerRequestEvents;
  candidate.prospectProviderRequestAccountingEvidence =
    loaded.executionState.providerRequestAccountingEvidence;
  candidate.prospectSourceRawBatches =
    loaded.executionState.sourceRawBatches;
  candidate.prospectSourceRawRecords =
    loaded.executionState.sourceRawRecords;
  candidate.prospectSourceRawHits =
    loaded.executionState.sourceRawHits;
  candidate.prospectExecutionPages =
    loaded.executionState.pages;
  candidate.prospectExecutionEvents =
    loaded.executionState.events;
  candidate.prospectExecutionThrottleBuckets =
    loaded.executionState.throttleBuckets;
  validateProspectRunPersistence(candidate);

  store.prospectSearchRuns.splice(
    0,
    store.prospectSearchRuns.length,
    ...loaded.runState.runs
  );
  store.prospectRunShards.splice(
    0,
    store.prospectRunShards.length,
    ...loaded.runState.shards
  );
  store.prospectRunEvents.splice(
    0,
    store.prospectRunEvents.length,
    ...loaded.runState.events
  );
  store.agentJobs.splice(0, store.agentJobs.length, ...loaded.jobs);
  store.agentJobIdempotencyAliases.splice(
    0,
    store.agentJobIdempotencyAliases.length,
    ...loaded.jobAliases
  );
  store.prospectRunQueueParentBindings.splice(
    0,
    store.prospectRunQueueParentBindings.length,
    ...loaded.runState.parentBindings
  );
  store.prospectRunQueueChildBindings.splice(
    0,
    store.prospectRunQueueChildBindings.length,
    ...loaded.runState.childBindings
  );
  store.prospectExecutionKernelStates.splice(
    0,
    store.prospectExecutionKernelStates.length,
    ...loaded.executionState.kernelStates
  );
  store.prospectExecutionCheckpoints.splice(
    0,
    store.prospectExecutionCheckpoints.length,
    ...loaded.executionState.checkpoints
  );
  store.prospectStrategySourcePositions.splice(
    0,
    store.prospectStrategySourcePositions.length,
    ...loaded.executionState.sourcePositions
  );
  store.prospectExecutionLeases.splice(
    0,
    store.prospectExecutionLeases.length,
    ...loaded.executionState.leases
  );
  store.prospectExecutionAttempts.splice(
    0,
    store.prospectExecutionAttempts.length,
    ...loaded.executionState.attempts
  );
  store.prospectProviderRequestLedgers.splice(
    0,
    store.prospectProviderRequestLedgers.length,
    ...loaded.executionState.providerRequestLedgers
  );
  store.prospectProviderRequestDispatches.splice(
    0,
    store.prospectProviderRequestDispatches.length,
    ...loaded.executionState.providerRequestDispatches
  );
  store.prospectProviderRequestAttemptBindings.splice(
    0,
    store.prospectProviderRequestAttemptBindings.length,
    ...loaded.executionState.providerRequestAttemptBindings
  );
  store.prospectProviderRequestEvents.splice(
    0,
    store.prospectProviderRequestEvents.length,
    ...loaded.executionState.providerRequestEvents
  );
  store.prospectProviderRequestAccountingEvidence.splice(
    0,
    store.prospectProviderRequestAccountingEvidence.length,
    ...loaded.executionState.providerRequestAccountingEvidence
  );
  store.prospectSourceRawBatches.splice(
    0,
    store.prospectSourceRawBatches.length,
    ...loaded.executionState.sourceRawBatches
  );
  store.prospectSourceRawRecords.splice(
    0,
    store.prospectSourceRawRecords.length,
    ...loaded.executionState.sourceRawRecords
  );
  store.prospectSourceRawHits.splice(
    0,
    store.prospectSourceRawHits.length,
    ...loaded.executionState.sourceRawHits
  );
  store.prospectExecutionPages.splice(
    0,
    store.prospectExecutionPages.length,
    ...loaded.executionState.pages
  );
  store.prospectExecutionEvents.splice(
    0,
    store.prospectExecutionEvents.length,
    ...loaded.executionState.events
  );
  store.prospectExecutionThrottleBuckets.splice(
    0,
    store.prospectExecutionThrottleBuckets.length,
    ...loaded.executionState.throttleBuckets
  );
}

export async function persistProspectExecutionState(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  validateProspectRunPersistence(store);
  await syncProspectSearchRunRows(
    connection,
    store.prospectSearchRuns
  );
  await syncProspectRunShardRows(connection, store.prospectRunShards);
  await appendProspectRunEventRows(connection, store.prospectRunEvents);
  await syncAgentJobRows(
    connection,
    store.agentJobs,
    isProspectRunBridgeJob
  );
  await syncAgentJobIdempotencyAliasRows(
    connection,
    store.agentJobIdempotencyAliases,
    isProspectRunBridgeJob
  );
  await appendProspectRunQueueBindingRows(connection, store);
  await syncProspectExecutionKernelState(
    connection,
    store.prospectExecutionKernelStates
  );
  await syncProspectExecutionCheckpoints(
    connection,
    store.prospectExecutionCheckpoints
  );
  await syncProspectExecutionLeases(
    connection,
    store.prospectExecutionLeases
  );
  await syncProspectExecutionAttempts(
    connection,
    store.prospectExecutionAttempts
  );
  await syncProspectProviderRequestLedgers(
    connection,
    store.prospectProviderRequestLedgers
  );
  await syncProspectProviderRequestDispatches(
    connection,
    store.prospectProviderRequestDispatches
  );
  await appendProspectProviderRequestFacts(connection, store);
  await appendProspectExecutionPagesAndEvents(connection, store);
  await appendProspectSourceRawRows(connection, store);
  await syncProspectStrategySourcePositions(
    connection,
    store.prospectStrategySourcePositions
  );
  await syncProspectExecutionThrottles(
    connection,
    store.prospectExecutionThrottleBuckets
  );
  await appendProviderRequestLogRows(
    connection,
    store.providerRequestLogs
  );
  await appendProspectRunFeedRows(connection, store);
}

export async function persistProspectCampaignState(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  validateProspectCampaignPersistence(store);
  validateFormalCampaignNamespace(store);
  await syncProspectCampaignRows(connection, store.prospectCampaigns);
  await appendProspectCampaignHistoryRows(connection, store);
  await syncProspectStrategyRows(connection, store.prospectStrategies);
  await appendProspectStrategyHistoryRows(connection, store);
  await syncProspectScheduleRows(connection, store.prospectSchedules);
}

export async function persistProspectSuperSearchState(
  connection: mysql.PoolConnection,
  state: Pick<
    CrmStore,
    | "prospectSuperSearchMissions"
    | "prospectSuperSearchRounds"
    | "prospectSuperSearchEvents"
  >
) {
  await replaceRows(
    connection,
    "prospect_super_search_missions",
    state.prospectSuperSearchMissions,
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.campaignId,
      item.strategyId,
      item.status,
      item.revision,
      JSON.stringify(item),
      JSON.stringify(state.prospectSuperSearchRounds.filter((round) =>
        round.missionId === item.id
      )),
      JSON.stringify(state.prospectSuperSearchEvents.filter((event) =>
        event.missionId === item.id
      )),
      mysqlDate(item.createdAt),
      mysqlDate(item.updatedAt)
    ],
    "(id,team_id,owner_id,campaign_id,strategy_id,mission_status,revision_no,mission_json,rounds_json,events_json,created_at,updated_at)"
  );
}
