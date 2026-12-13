// 读取：候选/触达/采购信号/建议/计划
import { MysqlQuerySource, mysqlIsoDate, mysqlJson, prospectCampaignEventPersistenceSchema, prospectCampaignIdPersistenceSchema, prospectCampaignPersistenceSchema, prospectCampaignVersionPersistenceSchema, prospectRunEventPersistenceSchema, prospectRunShardPersistenceSchema, prospectSchedulePersistenceSchema, prospectSearchRunPersistenceSchema, prospectStrategyEventPersistenceSchema, prospectStrategyPersistenceSchema, uuidV4Pattern } from "./trade.js";
import { rows } from "./../schema/helpers.js";
import { z } from "zod";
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
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export const prospectRunQueueParentBindingPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^prqpb_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  runId: prospectSearchRunPersistenceSchema.shape.id,
  ownerId: z.string().min(1).max(64),
  jobId: z.string().regex(new RegExp(`^aj_${uuidV4Pattern}$`, "i")),
  jobType: z.literal("prospect.orchestrate"),
  parentJobId: z.literal(""),
  bridgeVersion: z.literal("v1"),
  executionSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  bindingHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime()
}).strict();

export const prospectRunQueueChildBindingPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^prqcb_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  runId: prospectSearchRunPersistenceSchema.shape.id,
  shardId: prospectRunShardPersistenceSchema.shape.id,
  ownerId: z.string().min(1).max(64),
  jobId: z.string().regex(new RegExp(`^aj_${uuidV4Pattern}$`, "i")),
  jobType: z.literal("prospect.provider.fetch"),
  parentJobId: z.string().regex(new RegExp(`^aj_${uuidV4Pattern}$`, "i")),
  bridgeVersion: z.literal("v1"),
  executionSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  bindingHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: z.string().datetime()
}).strict();

export const prospectStrategySourcePositionPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pssp_${uuidV4Pattern}$`, "i")),
  identityHash: z.string().regex(/^[a-f0-9]{64}$/),
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  campaignVersion: z.number().int().positive(),
  strategyId: prospectStrategyPersistenceSchema.shape.id,
  providerCode: z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/),
  queryFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  connectionId: z.string().min(1).max(100),
  endpointCode: z.string().min(1).max(100),
  adapterVersion: z.string().min(1).max(100),
  contractVersion: z.string().min(1).max(100),
  catalogVersion: z.string().min(1).max(100),
  timeWindowMode: z.enum(["all", "fixed"]),
  timeWindowFrom: z.string().max(10),
  timeWindowTo: z.string().max(10),
  status: z.enum(["continuable", "exhausted"]),
  encryptedCursor: z.string(),
  cursorHash: z.string(),
  sourceRunId: prospectSearchRunPersistenceSchema.shape.id,
  sourceShardId: prospectRunShardPersistenceSchema.shape.id,
  sourcePageId: z.string().regex(new RegExp(`^pexpg_${uuidV4Pattern}$`, "i")),
  sourceCheckpointNo: z.number().int().positive(),
  sourcePageSequence: z.number().int().positive(),
  version: z.number().int().positive(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict().superRefine((position, context) => {
  const hasEncryptedCursor = Boolean(position.encryptedCursor);
  const hasCursorHash = /^[a-f0-9]{64}$/.test(position.cursorHash);
  if (position.status === "continuable"
    ? !hasEncryptedCursor || !hasCursorHash
    : hasEncryptedCursor || Boolean(position.cursorHash)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "续搜位置状态与游标密文不一致"
    });
  }
  if (position.status === "continuable"
    && !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
      position.encryptedCursor
    )) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "续搜位置游标密文格式无效"
    });
  }
  if (position.timeWindowMode === "all"
    ? Boolean(position.timeWindowFrom || position.timeWindowTo)
    : !position.timeWindowFrom || !position.timeWindowTo) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "续搜位置时间窗口无效"
    });
  }
});

function parseProspectCampaignPersistence<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string
) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${label}持久化校验失败`, { cause: parsed.error });
  }
  return parsed.data;
}

export async function loadProspectCampaigns(
  pool: MysqlQuerySource
): Promise<ProspectCampaign[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_campaigns ORDER BY updated_at DESC"
  )).map((row) => parseProspectCampaignPersistence(
    prospectCampaignPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      ownerId: row.owner_id,
      name: row.name,
      status: row.status,
      currentVersion: Number(row.current_version),
      revision: Number(row.revision_no),
      createdBy: row.created_by,
      createdAt: mysqlIsoDate(row.created_at),
      updatedAt: mysqlIsoDate(row.updated_at),
      archivedAt: row.archived_at ? mysqlIsoDate(row.archived_at) : ""
    },
    "获客项目"
  ));
}

export async function loadProspectCampaignVersions(
  pool: MysqlQuerySource
): Promise<ProspectCampaignVersion[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_campaign_versions ORDER BY version_no DESC"
  )).map((row) => {
    const snapshot = normalizeProspectCampaignSnapshot(
      mysqlJson(row.snapshot_json)
    );
    return parseProspectCampaignPersistence(
      prospectCampaignVersionPersistenceSchema,
      {
        id: row.id,
        teamId: row.team_id,
        campaignId: row.campaign_id,
        version: Number(row.version_no),
        snapshot,
        contentHash: row.content_hash,
        changeSummary: row.change_summary || "",
        createdBy: row.created_by,
        createdAt: mysqlIsoDate(row.created_at)
      },
      "获客项目版本"
    );
  });
}

export async function loadProspectCampaignEvents(
  pool: MysqlQuerySource
): Promise<ProspectCampaignEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_campaign_events ORDER BY created_at DESC, id DESC"
  )).map((row) => parseProspectCampaignPersistence(
    prospectCampaignEventPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      campaignId: row.campaign_id,
      eventType: row.event_type,
      actorId: row.actor_id,
      requestId: row.request_id,
      fromStatus: row.from_status || "",
      toStatus: row.to_status || "",
      fromOwnerId: row.from_owner_id || "",
      toOwnerId: row.to_owner_id || "",
      fromVersion: Number(row.from_version || 0),
      toVersion: Number(row.to_version || 0),
      revision: Number(row.revision_no),
      reason: row.reason || "",
      createdAt: mysqlIsoDate(row.created_at)
    },
    "获客项目审计事件"
  ));
}

export async function loadProspectStrategies(
  pool: MysqlQuerySource
): Promise<ProspectStrategy[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_strategies ORDER BY updated_at DESC, id DESC"
  )).map((row) => {
    const query = normalizeProspectStrategyQuery(mysqlJson(row.query_json));
    const providerPlan = normalizeProspectStrategyProviderPlan(
      mysqlJson(row.provider_plan_json)
    );
    return parseProspectCampaignPersistence(
      prospectStrategyPersistenceSchema,
      {
        id: row.id,
        teamId: row.team_id,
        campaignId: row.campaign_id,
        campaignVersion: Number(row.campaign_version),
        name: row.name,
        status: row.status,
        revision: Number(row.revision_no),
        query,
        providerPlan,
        queryFingerprint: row.query_fingerprint,
        fingerprintVersion: row.fingerprint_version,
        ownerId: row.owner_id,
        createdBy: row.created_by,
        approvedBy: row.approved_by || "",
        approvedAt: row.approved_at ? mysqlIsoDate(row.approved_at) : "",
        disabledBy: row.disabled_by || "",
        disabledAt: row.disabled_at ? mysqlIsoDate(row.disabled_at) : "",
        disableReason: row.disable_reason || "",
        createdAt: mysqlIsoDate(row.created_at),
        updatedAt: mysqlIsoDate(row.updated_at)
      },
      "获客搜索策略"
    );
  });
}

export async function loadProspectStrategyEvents(
  pool: MysqlQuerySource
): Promise<ProspectStrategyEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_strategy_events ORDER BY created_at DESC, id DESC"
  )).map((row) => parseProspectCampaignPersistence(
    prospectStrategyEventPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      campaignId: row.campaign_id,
      strategyId: row.strategy_id,
      eventType: row.event_type,
      actorId: row.actor_id,
      requestId: row.request_id,
      fromStatus: row.from_status || "",
      toStatus: row.to_status,
      fromRevision: Number(row.from_revision),
      toRevision: Number(row.to_revision),
      reason: row.reason || "",
      createdAt: mysqlIsoDate(row.created_at)
    },
    "获客搜索策略审计事件"
  ));
}

export async function loadProspectSchedules(
  pool: MysqlQuerySource
): Promise<ProspectSchedule[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_schedules ORDER BY next_run_at ASC, id ASC"
  )).map((row) => parseProspectCampaignPersistence(
    prospectSchedulePersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      ownerId: row.owner_id,
      campaignId: row.campaign_id,
      campaignVersion: Number(row.campaign_version),
      strategyId: row.strategy_id,
      frequency: row.frequency,
      status: row.status,
      timezone: row.timezone,
      nextRunAt: mysqlIsoDate(row.next_run_at),
      lastRunAt: row.last_run_at ? mysqlIsoDate(row.last_run_at) : "",
      lastRunId: row.last_run_id || "",
      lastPlannedAt: row.last_planned_at
        ? mysqlIsoDate(row.last_planned_at)
        : "",
      lastFailureCode: row.last_failure_code || "",
      lastFailureReason: row.last_failure_reason || "",
      recurringCostApproved: Boolean(row.recurring_cost_approved),
      revision: Number(row.revision_no),
      createdBy: row.created_by,
      createdAt: mysqlIsoDate(row.created_at),
      updatedAt: mysqlIsoDate(row.updated_at)
    },
    "定时获客计划"
  ));
}

export async function loadProspectSuperSearchState(pool: MysqlQuerySource): Promise<{
  missions: ProspectSuperSearchMission[];
  rounds: ProspectSuperSearchRound[];
  events: ProspectSuperSearchEvent[];
}> {
  const missionRows = await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_super_search_missions ORDER BY created_at DESC, id DESC"
  );
  const missions: ProspectSuperSearchMission[] = [];
  const rounds: ProspectSuperSearchRound[] = [];
  const events: ProspectSuperSearchEvent[] = [];
  for (const row of missionRows) {
    const mission = mysqlJson(row.mission_json) as ProspectSuperSearchMission;
    if (!mission || mission.id !== row.id || mission.teamId !== row.team_id || mission.ownerId !== row.owner_id) {
      throw new Error("超级搜索任务持久化校验失败");
    }
    missions.push(mission);
    const missionRounds = mysqlJson(row.rounds_json);
    const missionEvents = mysqlJson(row.events_json);
    if (!Array.isArray(missionRounds) || !Array.isArray(missionEvents)) {
      throw new Error("超级搜索轮次或事件持久化校验失败");
    }
    rounds.push(...missionRounds as ProspectSuperSearchRound[]);
    events.push(...missionEvents as ProspectSuperSearchEvent[]);
  }
  return { missions, rounds, events };
}

export async function loadProspectSearchRuns(
  pool: MysqlQuerySource
): Promise<ProspectSearchRun[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT *
     FROM prospect_search_runs
     ORDER BY created_at DESC, id DESC`
  )).map((row) => parseProspectCampaignPersistence(
    prospectSearchRunPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      campaignId: row.campaign_id,
      campaignVersion: Number(row.campaign_version),
      strategyId: row.strategy_id,
      ownerId: row.owner_id,
      status: row.status,
      revision: Number(row.revision_no),
      executionEpoch: Number(row.execution_epoch || 1),
      operationCode: row.operation_code,
      idempotencyKeyHash: row.idempotency_key_hash,
      requestHash: row.request_hash,
      queryFingerprint: row.query_fingerprint,
      executionSnapshot: mysqlJson(row.execution_snapshot_json),
      executionSnapshotHash: row.execution_snapshot_hash,
      queueBridgeVersion: row.queue_bridge_version === "v1" ? "v1" : null,
      parentRunId: row.parent_run_id || "",
      createdBy: row.created_by,
      createdAt: mysqlIsoDate(row.created_at),
      updatedAt: mysqlIsoDate(row.updated_at),
      pausedAt: row.paused_at ? mysqlIsoDate(row.paused_at) : "",
      cancelledAt: row.cancelled_at ? mysqlIsoDate(row.cancelled_at) : ""
    },
    "获客搜索运行"
  ));
}

export async function loadProspectRunShards(
  pool: MysqlQuerySource
): Promise<ProspectRunShard[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT *
     FROM prospect_run_shards
     ORDER BY run_id, position_no, id`
  )).map((row) => parseProspectCampaignPersistence(
    prospectRunShardPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      runId: row.run_id,
      providerCode: row.provider_code,
      position: Number(row.position_no),
      status: row.status,
      pageLimit: Number(row.page_limit),
      resultLimit: Number(row.result_limit),
      budgetLimit: row.budget_limit === null
        ? null
        : Number(row.budget_limit),
      currency: row.currency || "",
      adapterVersion: row.adapter_version,
      contractVersion: row.contract_version,
      catalogVersion: row.catalog_version,
      capabilities: mysqlJson(row.capabilities_json),
      accessMode: row.access_mode,
      hasCursor: Boolean(row.has_cursor),
      createdAt: mysqlIsoDate(row.created_at),
      updatedAt: mysqlIsoDate(row.updated_at)
    },
    "获客搜索运行分片"
  ));
}

export async function loadProspectRunEvents(
  pool: MysqlQuerySource
): Promise<ProspectRunEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT *
     FROM prospect_run_events
     ORDER BY run_id, sequence_no, id`
  )).map((row) => parseProspectCampaignPersistence(
    prospectRunEventPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      runId: row.run_id,
      sequence: Number(row.sequence_no),
      eventType: row.event_type,
      actorId: row.actor_id,
      requestId: row.request_id,
      fromStatus: row.from_status || "",
      toStatus: row.to_status,
      fromRevision: Number(row.from_revision),
      toRevision: Number(row.to_revision),
      reason: row.reason || "",
      createdAt: mysqlIsoDate(row.created_at)
    },
    "获客搜索运行审计事件"
  ));
}

export async function loadProspectRunQueueParentBindings(
  pool: MysqlQuerySource
): Promise<ProspectRunQueueParentBinding[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT *
     FROM prospect_run_queue_parent_bindings
     ORDER BY created_at, id`
  )).map((row) => parseProspectCampaignPersistence(
    prospectRunQueueParentBindingPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      runId: row.run_id,
      ownerId: row.owner_id,
      jobId: row.job_id,
      jobType: row.job_type,
      parentJobId: row.parent_job_id || "",
      bridgeVersion: row.bridge_version,
      executionSnapshotHash: row.execution_snapshot_hash,
      bindingHash: row.binding_hash,
      createdAt: mysqlIsoDate(row.created_at)
    },
    "获客搜索运行父桥接绑定"
  ));
}

export async function loadProspectRunQueueChildBindings(
  pool: MysqlQuerySource
): Promise<ProspectRunQueueChildBinding[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT *
     FROM prospect_run_queue_child_bindings
     ORDER BY created_at, id`
  )).map((row) => parseProspectCampaignPersistence(
    prospectRunQueueChildBindingPersistenceSchema,
    {
      id: row.id,
      teamId: row.team_id,
      runId: row.run_id,
      shardId: row.shard_id,
      ownerId: row.owner_id,
      jobId: row.job_id,
      jobType: row.job_type,
      parentJobId: row.parent_job_id,
      bridgeVersion: row.bridge_version,
      executionSnapshotHash: row.execution_snapshot_hash,
      bindingHash: row.binding_hash,
      createdAt: mysqlIsoDate(row.created_at)
    },
    "获客搜索运行子桥接绑定"
  ));
}

export async function loadProspectRunState(pool: MysqlQuerySource) {
  const runs = await loadProspectSearchRuns(pool);
  const shards = await loadProspectRunShards(pool);
  const events = await loadProspectRunEvents(pool);
  const parentBindings = await loadProspectRunQueueParentBindings(pool);
  const childBindings = await loadProspectRunQueueChildBindings(pool);
  return { runs, shards, events, parentBindings, childBindings };
}
