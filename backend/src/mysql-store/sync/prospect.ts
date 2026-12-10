// 差分同步：campaign/策略/执行内核/租约/尝试
import { loadAgentJobIdempotencyAliases, loadAgentJobs } from "./../loaders/agent.js";
import { loadProspectCandidateProcessingStates } from "./../loaders/crm.js";
import { loadProspectExecutionState } from "./../loaders/execution.js";
import { loadProspectCampaignEvents, loadProspectCampaignVersions, loadProspectCampaigns, loadProspectRunQueueChildBindings, loadProspectRunQueueParentBindings, loadProspectSchedules, loadProspectStrategies, loadProspectStrategyEvents } from "./../loaders/prospect.js";
import { loadProviderRequestLogs, mysqlIsoDate, mysqlJson } from "./../loaders/trade.js";
import { mysqlDate } from "./provider.js";
import mysql from "mysql2/promise";
import { isDeepStrictEqual } from "node:util";
import {
  isProspectRunBridgeJob,
  recoverInterruptedAgentJobs
} from "../../agent-jobs.js";
import {
  projectProspectLiveEvents,
  type ProspectRunFeedReadInput,
  type ProspectRunFeedReadResult
} from "../../prospect-live-events.js";
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../../data.js";
import type { CrmStore, PersistedStoreMutation } from "../../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export async function replaceRows<T>(connection: mysql.PoolConnection, table: string, items: T[], values: (item: T) => unknown[], columns: string) {
  await connection.query(`DELETE FROM ${table}`);
  if (!items.length) return;
  const mapped = items.map(values);
  const placeholders = mapped.map((row) => `(${row.map(() => "?").join(",")})`).join(",");
  await connection.query(`INSERT INTO ${table} ${columns} VALUES ${placeholders}`, mapped.flat());
}

export async function upsertRows<T>(connection: mysql.PoolConnection, table: string, items: T[], values: (item: T) => unknown[], columns: string) {
  if (!items.length) return;
  const names = columns.slice(1, -1).split(",");
  const mapped = items.map(values);
  const placeholders = mapped.map((row) => `(${row.map(() => "?").join(",")})`).join(",");
  const updates = names.slice(1).map((name) => `${name}=VALUES(${name})`).join(",");
  await connection.query(`INSERT INTO ${table} ${columns} VALUES ${placeholders} ON DUPLICATE KEY UPDATE ${updates}`, mapped.flat());
}

export async function persistWebsiteOpportunityRows(
  connection: mysql.PoolConnection,
  items: WebsiteOpportunity[]
) {
  await replaceRows(
    connection,
    "website_opportunities",
    items,
    (item) => [
      item.id,
      item.company,
      item.business,
      item.country,
      item.website,
      item.contact,
      item.contactInfo,
      item.description,
      item.ownerId,
      item.teamId,
      item.status,
      item.customerId || null,
      item.dealId || null,
      item.leadId || null,
      item.parseMode || "rule",
      item.source || "",
      item.sourceLabel || "",
      JSON.stringify(item.sourceEvidence || []),
      JSON.stringify(item.extractedContacts || []),
      JSON.stringify(item.contactEnrichmentAttempts || []),
      item.verificationReport
        ? JSON.stringify(item.verificationReport)
        : null,
      item.searchReport ? JSON.stringify(item.searchReport) : null,
      item.scorecard ? JSON.stringify(item.scorecard) : null,
      item.confidence ?? null,
      item.lastDevelopmentEmailAt
        ? mysqlDate(item.lastDevelopmentEmailAt)
        : null,
      item.lastDevelopmentEmailSubject || "",
      item.lastDevelopmentEmailTo || "",
      item.verifiedAt ? mysqlDate(item.verifiedAt) : null,
      item.statusChangedAt ? mysqlDate(item.statusChangedAt) : null,
      item.excludedReason || "",
      item.shortlistedAt ? mysqlDate(item.shortlistedAt) : null,
      item.shortlistedBy || null,
      item.shortlistSourceRunId || null,
      item.tenantProspectId || null,
      item.organizationId || null,
      item.coverageClassification || null,
      item.coverageQueueState || null,
      item.coverageReasonCode || "",
      item.lastTouchpointAt ? mysqlDate(item.lastTouchpointAt) : null,
      item.lastTouchpointChannel || "",
      item.lastReplyClassification || "",
      item.nextFollowAt || "",
      item.outreachState || "uncontacted",
      JSON.stringify(item.invalidContactChannels || []),
      JSON.stringify(item.websiteProbeAttempts || []),
      JSON.stringify(item.websiteDiscoveryAttempts || []),
      JSON.stringify(item.identityBootstrapAttempts || []),
      mysqlDate(item.createdAt),
      item.lastOpenedAt ? mysqlDate(item.lastOpenedAt) : null,
      item.lastClickedAt ? mysqlDate(item.lastClickedAt) : null,
      item.openCount ?? 0,
      item.clickCount ?? 0
    ],
    "(id,company,business,country,website,contact,contact_info,description,owner_id,team_id,status,customer_id,deal_id,lead_id,parse_mode,source,source_label,source_evidence_json,extracted_contacts_json,contact_enrichment_attempts_json,verification_report_json,search_report_json,scorecard_json,confidence,last_development_email_at,last_development_email_subject,last_development_email_to,verified_at,status_changed_at,excluded_reason,shortlisted_at,shortlisted_by,shortlist_source_run_id,tenant_prospect_id,organization_id,coverage_classification,coverage_queue_state,coverage_reason_code,last_touchpoint_at,last_touchpoint_channel,last_reply_classification,next_follow_at,outreach_state,invalid_contact_channels_json,website_probe_attempts_json,website_discovery_attempts_json,identity_bootstrap_attempts_json,created_at,last_opened_at,last_clicked_at,open_count,click_count)"
  );
}

export async function persistProspectCandidateProcessingStates(
  connection: mysql.PoolConnection,
  desired: ProspectCandidateProcessingState[]
) {
  const persisted = await loadProspectCandidateProcessingStates(connection);
  const desiredByHitId = new Map(
    desired.map((item) => [item.hitId, item])
  );
  if (desiredByHitId.size !== desired.length) {
    throw new Error("候选处理状态存在重复原始命中");
  }
  for (const existing of persisted) {
    const current = desiredByHitId.get(existing.hitId);
    if (!current || !isDeepStrictEqual(existing, current)) {
      throw new Error("候选处理终态不可删除或修改");
    }
  }
  const persistedHitIds = new Set(
    persisted.map((item) => item.hitId)
  );
  try {
    await insertRows(
      connection,
      "prospect_candidate_processing",
      desired.filter((item) => !persistedHitIds.has(item.hitId)),
      (item) => [
        item.hitId,
        item.teamId,
        item.ownerId,
        item.runId,
        item.ledgerId,
        item.status,
        item.failureCode || "",
        item.candidateId || null,
        item.sourceRecordId || "",
        item.sourceCompany || "",
        item.sourceCountry || "",
        item.sourceDomain || "",
        mysqlDate(item.processedAt),
        mysqlDate(item.updatedAt)
      ],
      `(hit_id,team_id,owner_id,run_id,ledger_id,processing_status,
        failure_code,candidate_id,source_record_id,source_company,
        source_country,source_domain,processed_at,updated_at)`
    );
  } catch (error) {
    if (isMysqlDuplicateKeyError(error)) {
      throw new Error("候选处理状态数据库唯一约束冲突");
    }
    throw error;
  }
}

export function verifyImmutableRows<T extends { id: string }>(
  persisted: T[],
  desired: T[],
  label: string
) {
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error(`${label}存在重复主键`);
  }
  for (const existing of persisted) {
    const current = desiredById.get(existing.id);
    if (!current || !isDeepStrictEqual(existing, current)) {
      const recordType = "jobType" in existing
        ? ` (${String(existing.jobType)})`
        : "";
      const reason = current
        ? `内容被修改 [${Object.keys(existing).filter((key) =>
            !isDeepStrictEqual(
              existing[key as keyof T],
              current[key as keyof T]
            )
          ).join(",")}]`
        : "记录缺失";
      throw new Error(
        `${label}不可变历史被删除或修改: ${existing.id}${recordType} ${reason}`
      );
    }
  }
}

export function isMysqlDuplicateKeyError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const value = error as { code?: unknown; errno?: unknown };
  return value.code === "ER_DUP_ENTRY" || value.errno === 1062;
}

export async function insertRows<T>(
  connection: mysql.PoolConnection,
  table: string,
  items: T[],
  values: (item: T) => unknown[],
  columns: string
) {
  if (!items.length) return;
  const mapped = items.map(values);
  const placeholders = mapped.map(
    (row) => `(${row.map(() => "?").join(",")})`
  ).join(",");
  await connection.query(
    `INSERT INTO ${table} ${columns} VALUES ${placeholders}`,
    mapped.flat()
  );
}

export async function appendProspectRunFeedRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const drafts = new Map<string, {
    eventKey: string;
    teamId: string;
    ownerId: string;
    runId: string;
    eventType: string;
    stage: string;
    entityType: string;
    entityId: string;
    status: string;
    progress: number | null;
    metrics: Record<string, number | string | boolean | null>;
    failureCode: string;
    retryable: boolean;
    message: string;
    occurredAt: string;
  }>();
  for (const run of store.prospectSearchRuns) {
    for (const event of projectProspectLiveEvents(store, run)) {
      drafts.set(event.id, {
        eventKey: event.id,
        teamId: run.teamId,
        ownerId: run.ownerId,
        runId: run.id,
        eventType: event.type,
        stage: event.stage,
        entityType: event.entityType,
        entityId: event.entityId,
        status: event.status,
        progress: event.progress,
        metrics: event.metrics,
        failureCode: event.failureCode,
        retryable: event.retryable,
        message: event.message,
        occurredAt: event.occurredAt
      });
    }
  }
  const rowsToInsert = [...drafts.values()];
  for (let start = 0; start < rowsToInsert.length; start += 250) {
    const batch = rowsToInsert.slice(start, start + 250);
    if (!batch.length) continue;
    const values = batch.map((item) => [
      item.eventKey,
      item.teamId,
      item.ownerId,
      item.runId,
      item.eventType,
      item.stage,
      item.entityType,
      item.entityId,
      item.status,
      item.progress,
      JSON.stringify(item.metrics),
      item.failureCode,
      item.retryable,
      item.message,
      mysqlDate(item.occurredAt)
    ]);
    const placeholders = values.map((row) =>
      `(${row.map(() => "?").join(",")})`
    ).join(",");
    await connection.query(
      `INSERT IGNORE INTO prospect_run_feed_events
        (event_key,team_id,owner_id,run_id,event_type,stage,entity_type,
         entity_id,event_status,progress,metrics_json,failure_code,retryable,
         message,occurred_at)
       VALUES ${placeholders}`,
      values.flat()
    );
  }
}

export async function readProspectRunFeedMysql(
  pool: mysql.Pool,
  input: ProspectRunFeedReadInput
): Promise<ProspectRunFeedReadResult> {
  const after = /^\d+$/u.test(input.after || "0") ? input.after || "0" : "0";
  const limit = Math.max(1, Math.min(500, input.limit));
  const [eventResult, runResult] = await Promise.all([
    pool.query(
      `SELECT offset_no,event_type,stage,entity_type,entity_id,event_status,
              progress,metrics_json,failure_code,retryable,message,occurred_at
       FROM prospect_run_feed_events
       WHERE team_id = ? AND run_id = ? AND offset_no > ?
       ORDER BY offset_no
       LIMIT ?`,
      [input.teamId, input.runId, after, limit]
    ),
    pool.query(
      `SELECT status FROM prospect_search_runs
       WHERE team_id = ? AND id = ? LIMIT 1`,
      [input.teamId, input.runId]
    )
  ]);
  const eventRows = eventResult[0] as Array<Record<string, any>>;
  const runRows = runResult[0] as Array<{ status: string }>;
  return {
    events: eventRows.map((row) => {
      const offset = String(row.offset_no);
      const numericSequence = Number(offset);
      return {
        id: offset,
        runId: input.runId,
        sequence: Number.isSafeInteger(numericSequence)
          ? numericSequence
          : Number.MAX_SAFE_INTEGER,
        occurredAt: mysqlIsoDate(row.occurred_at),
        type: row.event_type,
        stage: row.stage,
        entityType: row.entity_type,
        entityId: row.entity_id,
        status: row.event_status,
        progress: row.progress === null ? null : Number(row.progress),
        metrics: mysqlJson(row.metrics_json) as Record<string, number | string | boolean | null>,
        failureCode: row.failure_code || "",
        retryable: Boolean(row.retryable),
        message: row.message || ""
      };
    }),
    terminal: [
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ].includes(runRows[0]?.status || "")
  };
}

export async function appendProviderRequestLogRows(
  connection: mysql.PoolConnection,
  desired: ProviderRequestLog[]
) {
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("数据源请求日志存在重复主键");
  }
  const persistedById = new Map(
    (await loadProviderRequestLogs(connection)).map((item) => [item.id, item])
  );
  for (const log of desired) {
    const existing = persistedById.get(log.id);
    if (existing && !isDeepStrictEqual(existing, log)) {
      throw new Error("数据源请求日志不可变事实被修改");
    }
  }
  await insertRows(
    connection,
    "provider_request_logs",
    desired.filter((item) => !persistedById.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.providerId,
      item.connectionId || "",
      item.runId,
      item.runShardId,
      item.requestFingerprint,
      item.endpointCode,
      item.httpStatus,
      item.attempt,
      item.quotaUnits,
      item.costAmount,
      item.currency || "",
      item.durationMs,
      item.responseSize,
      item.errorCode || "",
      mysqlDate(item.requestedAt)
    ],
    `(id,team_id,owner_id,provider_id,connection_id,run_id,run_shard_id,
      request_fingerprint,endpoint_code,http_status,attempt,quota_units,
      cost_amount,currency,duration_ms,response_size,error_code,requested_at)`
  );
}

export async function syncProspectCampaignRows(
  connection: mysql.PoolConnection,
  desired: ProspectCampaign[]
) {
  const persisted = await loadProspectCampaigns(connection);
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客项目存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("获客项目不允许通过普通持久化删除");
    }
  }

  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const campaign of desired) {
    const existing = persistedById.get(campaign.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_campaigns",
        [campaign],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.name,
          item.status,
          item.currentVersion,
          item.revision,
          item.createdBy,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt),
          item.archivedAt ? mysqlDate(item.archivedAt) : null
        ],
        "(id,team_id,owner_id,name,status,current_version,revision_no,created_by,created_at,updated_at,archived_at)"
      );
      continue;
    }
    if (isDeepStrictEqual(existing, campaign)) continue;
    if (campaign.teamId !== existing.teamId
      || campaign.createdBy !== existing.createdBy
      || campaign.createdAt !== existing.createdAt
      || campaign.revision !== existing.revision + 1) {
      throw new Error("获客项目并发版本冲突或不可变字段被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_campaigns
       SET owner_id = ?, name = ?, status = ?, current_version = ?,
           revision_no = ?, updated_at = ?, archived_at = ?
       WHERE id = ? AND team_id = ? AND revision_no = ?`,
      [
        campaign.ownerId,
        campaign.name,
        campaign.status,
        campaign.currentVersion,
        campaign.revision,
        mysqlDate(campaign.updatedAt),
        campaign.archivedAt ? mysqlDate(campaign.archivedAt) : null,
        campaign.id,
        campaign.teamId,
        existing.revision
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("获客项目数据库并发更新失败");
    }
  }
}

export async function appendProspectCampaignHistoryRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persistedVersions = await loadProspectCampaignVersions(connection);
  const persistedEvents = await loadProspectCampaignEvents(connection);
  verifyImmutableRows(
    persistedVersions,
    store.prospectCampaignVersions,
    "获客项目版本"
  );
  verifyImmutableRows(
    persistedEvents,
    store.prospectCampaignEvents,
    "获客项目审计事件"
  );

  const persistedVersionIds = new Set(persistedVersions.map((item) => item.id));
  const persistedEventIds = new Set(persistedEvents.map((item) => item.id));
  await insertRows(
    connection,
    "prospect_campaign_versions",
    store.prospectCampaignVersions.filter(
      (item) => !persistedVersionIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.teamId,
      item.campaignId,
      item.version,
      JSON.stringify(item.snapshot),
      item.contentHash,
      item.changeSummary,
      item.createdBy,
      mysqlDate(item.createdAt)
    ],
    "(id,team_id,campaign_id,version_no,snapshot_json,content_hash,change_summary,created_by,created_at)"
  );
  await insertRows(
    connection,
    "prospect_campaign_events",
    store.prospectCampaignEvents.filter(
      (item) => !persistedEventIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.teamId,
      item.campaignId,
      item.eventType,
      item.actorId,
      item.requestId,
      item.fromStatus,
      item.toStatus,
      item.fromOwnerId,
      item.toOwnerId,
      item.fromVersion,
      item.toVersion,
      item.revision,
      item.reason,
      mysqlDate(item.createdAt)
    ],
    "(id,team_id,campaign_id,event_type,actor_id,request_id,from_status,to_status,from_owner_id,to_owner_id,from_version,to_version,revision_no,reason,created_at)"
  );
}

export async function syncProspectStrategyRows(
  connection: mysql.PoolConnection,
  desired: ProspectStrategy[]
) {
  const persisted = await loadProspectStrategies(connection);
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客搜索策略存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("获客搜索策略不允许通过普通持久化删除");
    }
  }

  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const strategy of desired) {
    const existing = persistedById.get(strategy.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_strategies",
        [strategy],
        (item) => [
          item.id,
          item.teamId,
          item.campaignId,
          item.campaignVersion,
          item.ownerId,
          item.name,
          item.status,
          item.revision,
          JSON.stringify(item.query),
          JSON.stringify(item.providerPlan),
          item.queryFingerprint,
          item.fingerprintVersion,
          item.createdBy,
          item.approvedBy,
          item.approvedAt ? mysqlDate(item.approvedAt) : null,
          item.disabledBy,
          item.disabledAt ? mysqlDate(item.disabledAt) : null,
          item.disableReason,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt)
        ],
        `(id,team_id,campaign_id,campaign_version,owner_id,name,status,
          revision_no,query_json,provider_plan_json,query_fingerprint,
          fingerprint_version,created_by,approved_by,approved_at,disabled_by,
          disabled_at,disable_reason,created_at,updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, strategy)) continue;
    if (strategy.teamId !== existing.teamId
      || strategy.campaignId !== existing.campaignId
      || strategy.campaignVersion !== existing.campaignVersion
      || strategy.createdBy !== existing.createdBy
      || strategy.createdAt !== existing.createdAt
      || strategy.fingerprintVersion !== existing.fingerprintVersion
      || strategy.revision !== existing.revision + 1) {
      throw new Error("获客搜索策略并发版本冲突或不可变字段被修改");
    }
    const ownerOnlyUpdate = strategy.ownerId !== existing.ownerId
      && strategy.name === existing.name
      && strategy.status === existing.status
      && isDeepStrictEqual(strategy.query, existing.query)
      && isDeepStrictEqual(strategy.providerPlan, existing.providerPlan)
      && strategy.queryFingerprint === existing.queryFingerprint
      && strategy.approvedBy === existing.approvedBy
      && strategy.approvedAt === existing.approvedAt
      && strategy.disabledBy === existing.disabledBy
      && strategy.disabledAt === existing.disabledAt
      && strategy.disableReason === existing.disableReason;
    if (strategy.ownerId !== existing.ownerId && !ownerOnlyUpdate) {
      throw new Error("获客搜索策略负责人转交混入了其他字段修改");
    }
    if (strategy.ownerId === existing.ownerId) {
      const validTransition = existing.status === "draft"
        ? strategy.status === "draft"
          || strategy.status === "approved"
          || strategy.status === "disabled"
        : existing.status === "approved"
          ? strategy.status === "disabled"
          : false;
      if (!validTransition) {
        throw new Error("获客搜索策略状态转换无效");
      }
      if (existing.status !== "draft"
        && (strategy.name !== existing.name
          || !isDeepStrictEqual(strategy.query, existing.query)
          || !isDeepStrictEqual(strategy.providerPlan, existing.providerPlan)
          || strategy.queryFingerprint !== existing.queryFingerprint)) {
        throw new Error("已审批或已禁用搜索策略的业务内容不可修改");
      }
    }
    const [result] = await connection.query(
      `UPDATE prospect_strategies
       SET owner_id = ?, name = ?, status = ?, revision_no = ?,
           query_json = ?, provider_plan_json = ?, query_fingerprint = ?,
           approved_by = ?, approved_at = ?, disabled_by = ?,
           disabled_at = ?, disable_reason = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND revision_no = ?`,
      [
        strategy.ownerId,
        strategy.name,
        strategy.status,
        strategy.revision,
        JSON.stringify(strategy.query),
        JSON.stringify(strategy.providerPlan),
        strategy.queryFingerprint,
        strategy.approvedBy,
        strategy.approvedAt ? mysqlDate(strategy.approvedAt) : null,
        strategy.disabledBy,
        strategy.disabledAt ? mysqlDate(strategy.disabledAt) : null,
        strategy.disableReason,
        mysqlDate(strategy.updatedAt),
        strategy.id,
        strategy.teamId,
        existing.revision
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("获客搜索策略数据库并发更新失败");
    }
  }
}

export async function appendProspectStrategyHistoryRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persistedEvents = await loadProspectStrategyEvents(connection);
  verifyImmutableRows(
    persistedEvents,
    store.prospectStrategyEvents,
    "获客搜索策略审计事件"
  );
  const persistedIds = new Set(persistedEvents.map((item) => item.id));
  await insertRows(
    connection,
    "prospect_strategy_events",
    store.prospectStrategyEvents.filter((item) => !persistedIds.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.campaignId,
      item.strategyId,
      item.eventType,
      item.actorId,
      item.requestId,
      item.fromStatus,
      item.toStatus,
      item.fromRevision,
      item.toRevision,
      item.reason,
      mysqlDate(item.createdAt)
    ],
    `(id,team_id,campaign_id,strategy_id,event_type,actor_id,request_id,
      from_status,to_status,from_revision,to_revision,reason,created_at)`
  );
}

export async function syncProspectScheduleRows(
  connection: mysql.PoolConnection,
  desired: ProspectSchedule[]
) {
  const persisted = await loadProspectSchedules(connection);
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("定时获客计划存在重复主键");
  }
  for (const existing of persisted) {
    if (desiredById.has(existing.id)) continue;
    const [result] = await connection.query(
      `DELETE FROM prospect_schedules
       WHERE id = ? AND team_id = ? AND revision_no = ?`,
      [existing.id, existing.teamId, existing.revision]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("定时获客计划数据库并发删除失败");
    }
  }

  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const schedule of desired) {
    const existing = persistedById.get(schedule.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_schedules",
        [schedule],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.campaignId,
          item.campaignVersion,
          item.strategyId,
          item.frequency,
          item.status,
          item.timezone,
          mysqlDate(item.nextRunAt),
          item.lastRunAt ? mysqlDate(item.lastRunAt) : null,
          item.lastRunId,
          item.lastPlannedAt ? mysqlDate(item.lastPlannedAt) : null,
          item.lastFailureCode,
          item.lastFailureReason,
          item.recurringCostApproved,
          item.revision,
          item.createdBy,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt)
        ],
        `(id,team_id,owner_id,campaign_id,campaign_version,strategy_id,
          frequency,status,timezone,next_run_at,last_run_at,last_run_id,
          last_planned_at,last_failure_code,last_failure_reason,
          recurring_cost_approved,revision_no,created_by,created_at,updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, schedule)) continue;
    if (schedule.teamId !== existing.teamId
      || schedule.ownerId !== existing.ownerId
      || schedule.campaignId !== existing.campaignId
      || schedule.campaignVersion !== existing.campaignVersion
      || schedule.strategyId !== existing.strategyId
      || schedule.frequency !== existing.frequency
      || schedule.timezone !== existing.timezone
      || schedule.recurringCostApproved !== existing.recurringCostApproved
      || schedule.createdBy !== existing.createdBy
      || schedule.createdAt !== existing.createdAt
      || schedule.revision !== existing.revision + 1) {
      throw new Error("定时获客计划并发版本冲突或不可变字段被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_schedules
       SET status = ?, next_run_at = ?, last_run_at = ?, last_run_id = ?,
           last_planned_at = ?, last_failure_code = ?,
           last_failure_reason = ?, revision_no = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND revision_no = ?`,
      [
        schedule.status,
        mysqlDate(schedule.nextRunAt),
        schedule.lastRunAt ? mysqlDate(schedule.lastRunAt) : null,
        schedule.lastRunId,
        schedule.lastPlannedAt ? mysqlDate(schedule.lastPlannedAt) : null,
        schedule.lastFailureCode,
        schedule.lastFailureReason,
        schedule.revision,
        mysqlDate(schedule.updatedAt),
        schedule.id,
        schedule.teamId,
        existing.revision
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("定时获客计划数据库并发更新失败");
    }
  }
}

function validAgentJobTransition(existing: AgentJob, desired: AgentJob) {
  if (existing.status === desired.status) return true;
  if (isProspectRunBridgeJob(existing)) {
    const transitions: Record<
      AgentJob["status"],
      ReadonlySet<AgentJob["status"]>
    > = {
      queued: new Set(["running", "cancelled", "succeeded", "failed"]),
      running: new Set([
        "queued",
        "retry_scheduled",
        "succeeded",
        "failed",
        "cancelled",
        "dead_letter"
      ]),
      retry_scheduled: new Set([
        "queued",
        "running",
        "failed",
        "cancelled",
        "dead_letter"
      ]),
      succeeded: new Set(["cancelled"]),
      failed: new Set(["queued", "cancelled"]),
      cancelled: new Set(),
      dead_letter: new Set(["queued", "cancelled"])
    };
    return transitions[existing.status].has(desired.status);
  }
  const transitions: Record<
    AgentJob["status"],
    ReadonlySet<AgentJob["status"]>
  > = {
    queued: new Set(["running", "cancelled"]),
    running: new Set([
      "retry_scheduled",
      "succeeded",
      "failed",
      "cancelled",
      "dead_letter"
    ]),
    retry_scheduled: new Set(["running", "cancelled"]),
    succeeded: new Set(),
    failed: new Set(["queued"]),
    cancelled: new Set(),
    dead_letter: new Set(["queued"])
  };
  return transitions[existing.status].has(desired.status);
}

export async function syncAgentJobRows(
  connection: mysql.PoolConnection,
  desired: AgentJob[],
  owns: (item: Pick<AgentJob, "jobType">) => boolean = () => true
) {
  const persisted = await loadAgentJobs(connection);
  const ownedDesired = desired.filter(owns);
  const desiredById = new Map(ownedDesired.map((item) => [item.id, item]));
  if (desiredById.size !== ownedDesired.length) {
    throw new Error("智能获客任务存在重复主键");
  }
  for (const existing of persisted.filter(owns)) {
    if (!desiredById.has(existing.id)) {
      throw new Error("智能获客任务不允许通过普通持久化删除");
    }
  }
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const job of ownedDesired) {
    const existing = persistedById.get(job.id);
    if (!existing) {
      await insertRows(
        connection,
        "agent_jobs",
        [job],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.jobType,
          item.aggregateType,
          item.aggregateId,
          item.parentJobId,
          item.status,
          item.priority,
          item.idempotencyKey,
          item.policyVersion,
          item.inputJsonEncrypted,
          item.outputJsonEncrypted,
          item.attemptCount,
          item.maxAttempts,
          item.nextAttemptAt ? mysqlDate(item.nextAttemptAt) : null,
          item.errorCode,
          item.errorMessage,
          item.traceId,
          item.startedAt ? mysqlDate(item.startedAt) : null,
          item.finishedAt ? mysqlDate(item.finishedAt) : null,
          mysqlDate(item.createdAt)
        ],
        `(id,team_id,owner_id,job_type,aggregate_type,aggregate_id,
          parent_job_id,status,priority,idempotency_key,policy_version,
          input_json_encrypted,output_json_encrypted,attempt_count,
          max_attempts,next_attempt_at,error_code,error_message,trace_id,
          started_at,finished_at,created_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, job)) continue;
    const immutableFieldsMatch = existing.teamId === job.teamId
      && existing.ownerId === job.ownerId
      && existing.jobType === job.jobType
      && existing.aggregateType === job.aggregateType
      && existing.aggregateId === job.aggregateId
      && existing.parentJobId === job.parentJobId
      && existing.priority === job.priority
      && existing.idempotencyKey === job.idempotencyKey
      && existing.policyVersion === job.policyVersion
      && existing.inputJsonEncrypted === job.inputJsonEncrypted
      && existing.maxAttempts === job.maxAttempts
      && existing.traceId === job.traceId
      && existing.createdAt === job.createdAt;
    if (!immutableFieldsMatch
      || job.attemptCount < existing.attemptCount
      || job.attemptCount > existing.attemptCount + 1
      || !validAgentJobTransition(existing, job)) {
      throw new Error("智能获客任务并发状态冲突或不可变字段被修改");
    }
    const [result] = await connection.query(
      `UPDATE agent_jobs
       SET status = ?, output_json_encrypted = ?, attempt_count = ?,
           next_attempt_at = ?, error_code = ?, error_message = ?,
           started_at = ?, finished_at = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND status = ? AND attempt_count = ?`,
      [
        job.status,
        job.outputJsonEncrypted,
        job.attemptCount,
        job.nextAttemptAt ? mysqlDate(job.nextAttemptAt) : null,
        job.errorCode,
        job.errorMessage,
        job.startedAt ? mysqlDate(job.startedAt) : null,
        job.finishedAt ? mysqlDate(job.finishedAt) : null,
        job.id,
        job.teamId,
        job.ownerId,
        existing.status,
        existing.attemptCount
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("智能获客任务数据库 CAS 更新失败");
    }
  }
}

export async function syncAgentJobIdempotencyAliasRows(
  connection: mysql.PoolConnection,
  desired: AgentJobIdempotencyAlias[],
  owns: (item: Pick<AgentJob, "jobType">) => boolean = () => true
) {
  const persisted = (await loadAgentJobIdempotencyAliases(connection))
    .filter(owns);
  const ownedDesired = desired.filter(owns);
  verifyImmutableRows(
    persisted,
    ownedDesired,
    "智能任务幂等别名"
  );
  const persistedIds = new Set(persisted.map((item) => item.id));
  await insertRows(
    connection,
    "agent_job_idempotency_aliases",
    ownedDesired.filter((item) => !persistedIds.has(item.id)),
    (item) => [
      item.id,
      item.jobId,
      item.teamId,
      item.jobType,
      item.idempotencyKey,
      mysqlDate(item.createdAt)
    ],
    "(id,job_id,team_id,job_type,idempotency_key,created_at)"
  );
}

export async function appendProspectRunQueueBindingRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persistedParents = await loadProspectRunQueueParentBindings(connection);
  const persistedChildren = await loadProspectRunQueueChildBindings(connection);
  verifyImmutableRows(
    persistedParents,
    store.prospectRunQueueParentBindings,
    "搜索运行父桥接绑定"
  );
  verifyImmutableRows(
    persistedChildren,
    store.prospectRunQueueChildBindings,
    "搜索运行子桥接绑定"
  );
  const parentIds = new Set(persistedParents.map((item) => item.id));
  const childIds = new Set(persistedChildren.map((item) => item.id));
  await insertRows(
    connection,
    "prospect_run_queue_parent_bindings",
    store.prospectRunQueueParentBindings.filter(
      (item) => !parentIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.teamId,
      item.runId,
      item.ownerId,
      item.jobId,
      item.jobType,
      item.parentJobId,
      item.bridgeVersion,
      item.executionSnapshotHash,
      item.bindingHash,
      mysqlDate(item.createdAt)
    ],
    `(id,team_id,run_id,owner_id,job_id,job_type,parent_job_id,
      bridge_version,execution_snapshot_hash,binding_hash,created_at)`
  );
  await insertRows(
    connection,
    "prospect_run_queue_child_bindings",
    store.prospectRunQueueChildBindings.filter(
      (item) => !childIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.teamId,
      item.runId,
      item.shardId,
      item.ownerId,
      item.jobId,
      item.jobType,
      item.parentJobId,
      item.bridgeVersion,
      item.executionSnapshotHash,
      item.bindingHash,
      mysqlDate(item.createdAt)
    ],
    `(id,team_id,run_id,shard_id,owner_id,job_id,job_type,parent_job_id,
      bridge_version,execution_snapshot_hash,binding_hash,created_at)`
  );
}

export async function syncProspectExecutionKernelState(
  connection: mysql.PoolConnection,
  desired: ProspectExecutionKernelState[]
) {
  if (desired.length > 1) {
    throw new Error("搜索执行内核状态只能存在一行");
  }
  const persisted = (await loadProspectExecutionState(connection)).kernelStates;
  if (!desired.length) {
    if (persisted.length) throw new Error("搜索执行内核状态不允许删除");
    return;
  }
  const state = desired[0];
  const existing = persisted[0];
  if (!existing) {
    await insertRows(
      connection,
      "search_execution_kernel_state",
      [state],
      (item) => [
        item.id,
        item.kernelEpoch,
        item.instanceId,
        mysqlDate(item.startedAt),
        mysqlDate(item.updatedAt)
      ],
      "(id,kernel_epoch,instance_id,started_at,updated_at)"
    );
    return;
  }
  if (isDeepStrictEqual(existing, state)) return;
  if (state.id !== existing.id
    || state.kernelEpoch !== existing.kernelEpoch + 1) {
    throw new Error("搜索执行内核 epoch CAS 冲突");
  }
  const [result] = await connection.query(
    `UPDATE search_execution_kernel_state
     SET kernel_epoch = ?, instance_id = ?, started_at = ?, updated_at = ?
     WHERE id = ? AND kernel_epoch = ?`,
    [
      state.kernelEpoch,
      state.instanceId,
      mysqlDate(state.startedAt),
      mysqlDate(state.updatedAt),
      state.id,
      existing.kernelEpoch
    ]
  );
  if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
    throw new Error("搜索执行内核 epoch 数据库 CAS 更新失败");
  }
}

export function executionTimestamp(value: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error("搜索执行事实包含无效时间");
  }
  return timestamp;
}

function validateProspectCheckpointMutation(
  existing: ProspectExecutionCheckpoint,
  checkpoint: ProspectExecutionCheckpoint
) {
  const epochAdvanced = checkpoint.runEpoch === existing.runEpoch + 1;
  const checkpointAdvanced =
    checkpoint.checkpointNo === existing.checkpointNo + 1;
  const pageAdvanced =
    checkpoint.pageSequence === existing.pageSequence + 1;
  const callAdvanced =
    checkpoint.totalCallCount === existing.totalCallCount + 1;
  const aggregatesUnchanged =
    checkpoint.acceptedCount === existing.acceptedCount
    && checkpoint.rawCount === existing.rawCount
    && checkpoint.invalidCount === existing.invalidCount
    && checkpoint.duplicateCount === existing.duplicateCount;

  if (existing.completionReason
    || (checkpoint.runEpoch !== existing.runEpoch && !epochAdvanced)
    || (checkpoint.checkpointNo !== existing.checkpointNo
      && !checkpointAdvanced)
    || (checkpoint.pageSequence !== existing.pageSequence && !pageAdvanced)
    || (checkpoint.totalCallCount !== existing.totalCallCount && !callAdvanced)
    || checkpoint.acceptedCount < existing.acceptedCount
    || checkpoint.rawCount < existing.rawCount
    || checkpoint.invalidCount < existing.invalidCount
    || checkpoint.duplicateCount < existing.duplicateCount
    || (existing.partial && !checkpoint.partial)
    || executionTimestamp(checkpoint.updatedAt)
      < executionTimestamp(existing.updatedAt)) {
    throw new Error("搜索执行 checkpoint 发生回退或终态被修改");
  }

  if (epochAdvanced) {
    if (checkpointAdvanced
      || pageAdvanced
      || callAdvanced
      || checkpoint.checkpointCallCount !== existing.checkpointCallCount
      || !aggregatesUnchanged
      || checkpoint.cursorHash !== existing.cursorHash
      || checkpoint.completionReason !== existing.completionReason) {
      throw new Error("搜索执行 checkpoint 跨 epoch 恢复字段无效");
    }
    return;
  }

  if (checkpointAdvanced) {
    if (!pageAdvanced
      || callAdvanced
      || checkpoint.checkpointCallCount !== 0
      || checkpoint.completionReason) {
      throw new Error("搜索执行 checkpoint 续页推进字段无效");
    }
    return;
  }

  if (checkpoint.checkpointCallCount < existing.checkpointCallCount
    || checkpoint.checkpointCallCount > existing.checkpointCallCount + 1
    || callAdvanced !== (
      checkpoint.checkpointCallCount === existing.checkpointCallCount + 1
    )) {
    throw new Error("搜索执行 checkpoint 调用计数推进无效");
  }

  if (pageAdvanced) {
    if (callAdvanced || !checkpoint.completionReason) {
      throw new Error("搜索执行 checkpoint 终页结算字段无效");
    }
  } else if (!aggregatesUnchanged) {
    throw new Error("搜索执行 checkpoint 聚合计数缺少对应页事实");
  }
}

export async function syncProspectExecutionCheckpoints(
  connection: mysql.PoolConnection,
  desired: ProspectExecutionCheckpoint[]
) {
  const persisted = (await loadProspectExecutionState(connection)).checkpoints;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("搜索执行 checkpoint 存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("搜索执行 checkpoint 不允许删除");
    }
  }
  for (const checkpoint of desired) {
    const existing = persistedById.get(checkpoint.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_execution_checkpoints",
        [checkpoint],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.runId,
          item.shardId,
          item.jobId,
          item.providerCode,
          item.runEpoch,
          item.checkpointNo,
          item.encryptedCursor,
          item.cursorHash,
          item.pageSequence,
          item.totalCallCount,
          item.checkpointCallCount,
          item.acceptedCount,
          item.rawCount,
          item.invalidCount,
          item.duplicateCount,
          item.retryAfterAt ? mysqlDate(item.retryAfterAt) : null,
          item.lastErrorCode,
          item.lastErrorMessage,
          item.partial,
          item.completionReason,
          item.version,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt)
        ],
        `(id,team_id,owner_id,run_id,shard_id,job_id,provider_code,
          run_epoch,checkpoint_no,encrypted_cursor,cursor_hash,page_sequence,
          total_call_count,checkpoint_call_count,accepted_count,raw_count,
          invalid_count,duplicate_count,retry_after_at,last_error_code,
          last_error_message,partial,completion_reason,version_no,created_at,
          updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, checkpoint)) continue;
    const immutableFieldsMatch = checkpoint.teamId === existing.teamId
      && checkpoint.ownerId === existing.ownerId
      && checkpoint.runId === existing.runId
      && checkpoint.shardId === existing.shardId
      && checkpoint.jobId === existing.jobId
      && checkpoint.providerCode === existing.providerCode
      && checkpoint.createdAt === existing.createdAt;
    if (!immutableFieldsMatch
      || checkpoint.version !== existing.version + 1) {
      throw new Error("搜索执行 checkpoint CAS 冲突或作用域被修改");
    }
    validateProspectCheckpointMutation(existing, checkpoint);
    const [result] = await connection.query(
      `UPDATE prospect_execution_checkpoints
       SET run_epoch = ?, checkpoint_no = ?, encrypted_cursor = ?,
           cursor_hash = ?, page_sequence = ?, total_call_count = ?,
           checkpoint_call_count = ?, accepted_count = ?, raw_count = ?,
           invalid_count = ?, duplicate_count = ?, retry_after_at = ?,
           last_error_code = ?, last_error_message = ?, partial = ?,
           completion_reason = ?, version_no = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND owner_id = ? AND version_no = ?`,
      [
        checkpoint.runEpoch,
        checkpoint.checkpointNo,
        checkpoint.encryptedCursor,
        checkpoint.cursorHash,
        checkpoint.pageSequence,
        checkpoint.totalCallCount,
        checkpoint.checkpointCallCount,
        checkpoint.acceptedCount,
        checkpoint.rawCount,
        checkpoint.invalidCount,
        checkpoint.duplicateCount,
        checkpoint.retryAfterAt ? mysqlDate(checkpoint.retryAfterAt) : null,
        checkpoint.lastErrorCode,
        checkpoint.lastErrorMessage,
        checkpoint.partial,
        checkpoint.completionReason,
        checkpoint.version,
        mysqlDate(checkpoint.updatedAt),
        checkpoint.id,
        checkpoint.teamId,
        checkpoint.ownerId,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("搜索执行 checkpoint 数据库 CAS 更新失败");
    }
  }
}

function validateProspectLeaseMutation(
  existing: ProspectExecutionLease,
  lease: ProspectExecutionLease
) {
  if (existing.status !== "active") {
    throw new Error("搜索执行租约终态不允许修改");
  }
  if (lease.status !== "active"
    && lease.status !== "released"
    && lease.status !== "expired") {
    throw new Error("搜索执行租约状态迁移无效");
  }
  if (executionTimestamp(lease.heartbeatAt)
      < executionTimestamp(existing.heartbeatAt)
    || executionTimestamp(lease.expiresAt)
      < executionTimestamp(existing.expiresAt)
    || (existing.requestStartedAt
      && lease.requestStartedAt !== existing.requestStartedAt)
    || (!existing.requestStartedAt
      && lease.requestStartedAt
      && executionTimestamp(lease.requestStartedAt)
        < executionTimestamp(lease.claimedAt))) {
    throw new Error("搜索执行租约心跳或请求时间发生回退");
  }
  if (lease.status === "active") {
    if (lease.releasedAt || lease.releaseReason) {
      throw new Error("活动搜索执行租约不能包含释放事实");
    }
    return;
  }
  if (!lease.releasedAt
    || !lease.releaseReason
    || executionTimestamp(lease.releasedAt)
      < executionTimestamp(lease.claimedAt)
    || (lease.requestStartedAt
      && executionTimestamp(lease.releasedAt)
        < executionTimestamp(lease.requestStartedAt))) {
    throw new Error("搜索执行租约终态缺少有效释放事实");
  }
}

export async function syncProspectExecutionLeases(
  connection: mysql.PoolConnection,
  desired: ProspectExecutionLease[]
) {
  const persisted = (await loadProspectExecutionState(connection)).leases;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("搜索执行租约存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("搜索执行租约历史不允许删除");
    }
  }
  for (const lease of desired) {
    const existing = persistedById.get(lease.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_execution_leases",
        [lease],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.runId,
          item.shardId,
          item.jobId,
          item.kernelEpoch,
          item.runEpoch,
          item.fenceToken,
          item.claimTokenHmac,
          item.workerId,
          item.status,
          mysqlDate(item.claimedAt),
          mysqlDate(item.heartbeatAt),
          mysqlDate(item.expiresAt),
          mysqlDate(item.deadlineAt),
          item.requestStartedAt ? mysqlDate(item.requestStartedAt) : null,
          item.releasedAt ? mysqlDate(item.releasedAt) : null,
          item.releaseReason,
          item.version
        ],
        `(id,team_id,owner_id,run_id,shard_id,job_id,kernel_epoch,
          run_epoch,fence_token,claim_token_hmac,worker_id,status,claimed_at,
          heartbeat_at,expires_at,deadline_at,request_started_at,released_at,
          release_reason,version_no)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, lease)) continue;
    const immutableFieldsMatch = lease.teamId === existing.teamId
      && lease.ownerId === existing.ownerId
      && lease.runId === existing.runId
      && lease.shardId === existing.shardId
      && lease.jobId === existing.jobId
      && lease.kernelEpoch === existing.kernelEpoch
      && lease.runEpoch === existing.runEpoch
      && lease.fenceToken === existing.fenceToken
      && lease.claimTokenHmac === existing.claimTokenHmac
      && lease.workerId === existing.workerId
      && lease.claimedAt === existing.claimedAt
      && lease.deadlineAt === existing.deadlineAt;
    if (!immutableFieldsMatch || lease.version !== existing.version + 1) {
      throw new Error("搜索执行租约 CAS 冲突或 fence 身份被修改");
    }
    validateProspectLeaseMutation(existing, lease);
    const [result] = await connection.query(
      `UPDATE prospect_execution_leases
       SET status = ?, heartbeat_at = ?, expires_at = ?,
           request_started_at = ?, released_at = ?, release_reason = ?,
           version_no = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND status = ? AND version_no = ?`,
      [
        lease.status,
        mysqlDate(lease.heartbeatAt),
        mysqlDate(lease.expiresAt),
        lease.requestStartedAt ? mysqlDate(lease.requestStartedAt) : null,
        lease.releasedAt ? mysqlDate(lease.releasedAt) : null,
        lease.releaseReason,
        lease.version,
        lease.id,
        lease.teamId,
        lease.ownerId,
        existing.status,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("搜索执行租约数据库 CAS 更新失败");
    }
  }
}

export function validateProspectAttemptMutation(
  existing: ProspectExecutionAttempt,
  attempt: ProspectExecutionAttempt
) {
  const terminalStatuses = new Set<ProspectExecutionAttempt["status"]>([
    "succeeded",
    "failed",
    "request_outcome_unknown",
    "cancelled_late"
  ]);
  const transitions: Record<
    "claimed" | "request_started" | "request_outcome_unknown",
    ReadonlySet<ProspectExecutionAttempt["status"]>
  > = {
    claimed: new Set(["request_started", "failed"]),
    request_started: terminalStatuses,
    request_outcome_unknown: new Set(["cancelled_late"])
  };
  if (existing.status !== "claimed"
    && existing.status !== "request_started"
    && existing.status !== "request_outcome_unknown") {
    throw new Error("搜索执行尝试状态迁移无效或终态被修改");
  }
  if (!transitions[existing.status].has(attempt.status)) {
    throw new Error("搜索执行尝试状态迁移无效或终态被修改");
  }
  if (attempt.checkpointNo !== existing.checkpointNo) {
    throw new Error("搜索执行尝试 checkpoint 身份不允许修改");
  }

  if (existing.status === "request_outcome_unknown") {
    if (attempt.status !== "cancelled_late"
      || existing.responseHash
      || existing.usageJson
      || existing.costKind !== "unknown"
      || existing.costAmount !== null
      || existing.currency
      || attempt.checkpointCallNo !== existing.checkpointCallNo
      || attempt.providerAttemptNo !== existing.providerAttemptNo
      || attempt.requestHash !== existing.requestHash
      || attempt.startedAt !== existing.startedAt
      || !attempt.responseHash
      || !attempt.usageJson
      || !attempt.finishedAt
      || attempt.finishedAt < existing.finishedAt
      || !attempt.errorCode
      || !attempt.errorMessage
      || attempt.retryable
      || attempt.retryAfterAt) {
      throw new Error("未知结果尝试只能以完整迟到响应事实结算");
    }
    return;
  }

  if (existing.status === "claimed" && attempt.status === "request_started") {
    if (attempt.checkpointCallNo < 1
      || attempt.checkpointCallNo > 3
      || attempt.providerAttemptNo < 1
      || !attempt.requestHash
      || !attempt.startedAt
      || attempt.responseHash
      || attempt.finishedAt
      || attempt.usageJson
      || attempt.costKind !== "unknown"
      || attempt.costAmount !== null
      || attempt.currency
      || attempt.errorCode
      || attempt.errorMessage
      || attempt.retryable
      || attempt.retryAfterAt) {
      throw new Error("搜索执行尝试发请求前后的字段状态无效");
    }
    return;
  }

  if (existing.status === "claimed") {
    if (attempt.checkpointCallNo !== 0
      || attempt.providerAttemptNo !== 0
      || attempt.requestHash
      || attempt.responseHash
      || attempt.startedAt
      || !attempt.finishedAt
      || attempt.usageJson
      || attempt.costKind !== "unknown"
      || attempt.costAmount !== null
      || attempt.currency) {
      throw new Error("搜索执行尝试发出请求前的失败结算字段无效");
    }
    return;
  }

  if (attempt.checkpointCallNo !== existing.checkpointCallNo
    || attempt.providerAttemptNo !== existing.providerAttemptNo
    || attempt.requestHash !== existing.requestHash
    || attempt.startedAt !== existing.startedAt
    || !attempt.finishedAt) {
    throw new Error("搜索执行尝试结算时修改了请求身份");
  }
}
