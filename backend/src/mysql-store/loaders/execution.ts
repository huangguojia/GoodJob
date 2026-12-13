// 读取：搜客执行状态
import { MysqlQuerySource, mysqlIsoDate, mysqlJson } from "./trade.js";
import { rows } from "./../schema/helpers.js";
import { canonicalJsonStringify } from "../../canonical-json.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export async function loadProspectExecutionState(pool: MysqlQuerySource) {
  const kernelStates = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM search_execution_kernel_state ORDER BY id`
  )).map((row): ProspectExecutionKernelState => ({
    id: "search_execution_kernel_v1",
    kernelEpoch: Number(row.kernel_epoch),
    instanceId: row.instance_id,
    startedAt: mysqlIsoDate(row.started_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
  const checkpoints = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_checkpoints
     ORDER BY team_id, run_id, shard_id`
  )).map((row): ProspectExecutionCheckpoint => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    providerCode: row.provider_code,
    runEpoch: Number(row.run_epoch),
    checkpointNo: Number(row.checkpoint_no),
    encryptedCursor: row.encrypted_cursor || "",
    cursorHash: row.cursor_hash || "",
    pageSequence: Number(row.page_sequence),
    totalCallCount: Number(row.total_call_count),
    checkpointCallCount: Number(row.checkpoint_call_count),
    acceptedCount: Number(row.accepted_count),
    rawCount: Number(row.raw_count),
    invalidCount: Number(row.invalid_count),
    duplicateCount: Number(row.duplicate_count),
    retryAfterAt: row.retry_after_at
      ? mysqlIsoDate(row.retry_after_at)
      : "",
    lastErrorCode: row.last_error_code || "",
    lastErrorMessage: row.last_error_message || "",
    partial: Boolean(row.partial),
    completionReason: row.completion_reason || "",
    version: Number(row.version_no),
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
  const leases = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_leases
     ORDER BY team_id, run_id, claimed_at, id`
  )).map((row): ProspectExecutionLease => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    kernelEpoch: Number(row.kernel_epoch),
    runEpoch: Number(row.run_epoch),
    fenceToken: Number(row.fence_token),
    claimTokenHmac: row.claim_token_hmac,
    workerId: row.worker_id,
    status: row.status,
    claimedAt: mysqlIsoDate(row.claimed_at),
    heartbeatAt: mysqlIsoDate(row.heartbeat_at),
    expiresAt: mysqlIsoDate(row.expires_at),
    deadlineAt: mysqlIsoDate(row.deadline_at),
    requestStartedAt: row.request_started_at
      ? mysqlIsoDate(row.request_started_at)
      : "",
    releasedAt: row.released_at ? mysqlIsoDate(row.released_at) : "",
    releaseReason: row.release_reason || "",
    version: Number(row.version_no)
  }));
  const attempts = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_attempts
     ORDER BY team_id, run_id, created_at, id`
  )).map((row): ProspectExecutionAttempt => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    leaseId: row.lease_id,
    providerCode: row.provider_code,
    checkpointNo: Number(row.checkpoint_no),
    checkpointCallNo: Number(row.checkpoint_call_no),
    providerAttemptNo: Number(row.provider_attempt_no),
    status: row.status,
    requestHash: row.request_hash || "",
    responseHash: row.response_hash || "",
    errorCode: row.error_code || "",
    errorMessage: row.error_message || "",
    retryable: Boolean(row.retryable),
    retryAfterAt: row.retry_after_at
      ? mysqlIsoDate(row.retry_after_at)
      : "",
    usageJson: row.usage_json
      ? canonicalJsonStringify(mysqlJson(row.usage_json))
      : "",
    costKind: row.cost_kind,
    costAmount: row.cost_amount === null
      ? null
      : Number(row.cost_amount),
    currency: row.currency || "",
    startedAt: row.started_at ? mysqlIsoDate(row.started_at) : "",
    finishedAt: row.finished_at ? mysqlIsoDate(row.finished_at) : "",
    createdAt: mysqlIsoDate(row.created_at),
    version: Number(row.version_no)
  }));
  const providerRequestLedgers = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_provider_request_ledgers
     ORDER BY team_id, run_id, shard_id, checkpoint_no, logical_request_no`
  )).map((row): ProspectProviderRequestLedger => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    originAttemptId: row.origin_attempt_id,
    checkpointNo: Number(row.checkpoint_no),
    logicalRequestNo: Number(row.logical_request_no),
    providerCode: row.provider_code,
    connectionId: row.connection_id,
    connectionRevision: row.connection_revision,
    connectionConfigHash: row.connection_config_hash,
    endpointCode: row.endpoint_code,
    adapterVersion: row.adapter_version,
    contractVersion: row.contract_version,
    requestSchemaVersion: row.request_schema_version,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    encryptedRequestEnvelope: row.encrypted_request_envelope || "",
    requestEvidenceRef: row.request_evidence_ref || "",
    status: row.status,
    externalRequestId: row.external_request_id || "",
    dispatchConfirmationRef: row.dispatch_confirmation_ref || "",
    encryptedResponseEnvelope: row.encrypted_response_envelope || "",
    responseEvidenceRef: row.response_evidence_ref || "",
    responseHash: row.response_hash || "",
    rawResponseHash: row.raw_response_hash || "",
    normalizedResultHash: row.normalized_result_hash || "",
    responseAccountingEvidenceHash:
      row.response_accounting_evidence_hash || "",
    httpStatus: row.http_status === null ? null : Number(row.http_status),
    providerOutcomeCode: row.provider_outcome_code || "",
    settlementKind: row.settlement_kind || "",
    settlementHash: row.settlement_hash || "",
    unknownReason: row.unknown_reason || "",
    errorCode: row.error_code || "",
    kernelEpochAtPrepare: Number(row.kernel_epoch_at_prepare),
    runEpochAtPrepare: Number(row.run_epoch_at_prepare),
    fenceTokenAtPrepare: Number(row.fence_token_at_prepare),
    leaseIdAtPrepare: row.lease_id_at_prepare,
    preparedAt: mysqlIsoDate(row.prepared_at),
    dispatchStartedAt: row.dispatch_started_at
      ? mysqlIsoDate(row.dispatch_started_at)
      : "",
    dispatchConfirmedAt: row.dispatch_confirmed_at
      ? mysqlIsoDate(row.dispatch_confirmed_at)
      : "",
    responseReceivedAt: row.response_received_at
      ? mysqlIsoDate(row.response_received_at)
      : "",
    unknownAt: row.unknown_at ? mysqlIsoDate(row.unknown_at) : "",
    settledAt: row.settled_at ? mysqlIsoDate(row.settled_at) : "",
    cancelledLateAt: row.cancelled_late_at
      ? mysqlIsoDate(row.cancelled_late_at)
      : "",
    updatedAt: mysqlIsoDate(row.updated_at),
    version: Number(row.version_no)
  }));
  const providerRequestDispatches = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_provider_request_dispatches
     ORDER BY team_id, ledger_id, dispatch_no`
  )).map((row): ProspectProviderRequestDispatch => ({
    id: row.id,
    ledgerId: row.ledger_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    attemptId: row.attempt_id,
    dispatchNo: Number(row.dispatch_no),
    operation: row.operation,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    replayed: Boolean(row.replayed),
    providerExecuted: Boolean(row.provider_executed),
    externalRequestId: row.external_request_id || "",
    responseHash: row.response_hash || "",
    errorCode: row.error_code || "",
    startedAt: mysqlIsoDate(row.started_at),
    confirmedAt: row.confirmed_at ? mysqlIsoDate(row.confirmed_at) : "",
    finishedAt: row.finished_at ? mysqlIsoDate(row.finished_at) : "",
    version: Number(row.version_no)
  }));
  const providerRequestAttemptBindings = (
    await rows<Record<string, any>>(
      pool,
      `SELECT * FROM prospect_provider_request_attempt_bindings
       ORDER BY team_id, ledger_id, binding_no`
    )
  ).map((row): ProspectProviderRequestAttemptBinding => ({
    id: row.id,
    ledgerId: row.ledger_id,
    attemptId: row.attempt_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    bindingNo: Number(row.binding_no),
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const providerRequestEvents = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_provider_request_events
     ORDER BY team_id, ledger_id, sequence_no`
  )).map((row): ProspectProviderRequestEvent => ({
    id: row.id,
    ledgerId: row.ledger_id,
    dispatchId: row.dispatch_id || "",
    attemptId: row.attempt_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    sequence: Number(row.sequence_no),
    eventType: row.event_type,
    fromStatus: row.from_status || "",
    toStatus: row.to_status,
    detailHash: row.detail_hash,
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const providerRequestAccountingEvidence = (
    await rows<Record<string, any>>(
      pool,
      `SELECT * FROM prospect_provider_request_accounting_evidence
       ORDER BY team_id, ledger_id, sequence_no`
    )
  ).map((row): ProspectProviderRequestAccountingEvidence => ({
    id: row.id,
    ledgerId: row.ledger_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    sequence: Number(row.sequence_no),
    provenance: row.provenance,
    usageJson: row.usage_json
      ? canonicalJsonStringify(mysqlJson(row.usage_json))
      : "",
    costAmount: row.cost_amount === null
      ? null
      : Number(row.cost_amount),
    currency: row.currency || "",
    evidenceRef: row.evidence_ref || "",
    evidenceHash: row.evidence_hash,
    estimationMethodVersion: row.estimation_method_version || "",
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const pages = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_pages
     ORDER BY team_id, run_id, shard_id, page_sequence`
  )).map((row): ProspectExecutionPage => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    attemptId: row.attempt_id,
    providerCode: row.provider_code,
    checkpointNo: Number(row.checkpoint_no),
    pageSequence: Number(row.page_sequence),
    payloadHash: row.payload_hash,
    acceptedCount: Number(row.accepted_count),
    rawCount: Number(row.raw_count),
    invalidCount: Number(row.invalid_count),
    duplicateCount: Number(row.duplicate_count),
    partial: Boolean(row.partial),
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const sourcePositions = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_strategy_source_positions
     ORDER BY team_id, owner_id, campaign_id, strategy_id, provider_code`
  )).map((row): ProspectStrategySourcePosition => ({
    id: row.id,
    identityHash: row.identity_hash,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    campaignVersion: Number(row.campaign_version),
    strategyId: row.strategy_id,
    providerCode: row.provider_code,
    queryFingerprint: row.query_fingerprint,
    connectionId: row.connection_id,
    endpointCode: row.endpoint_code,
    adapterVersion: row.adapter_version,
    contractVersion: row.contract_version,
    catalogVersion: row.catalog_version,
    timeWindowMode: row.time_window_mode,
    timeWindowFrom: row.time_window_from || "",
    timeWindowTo: row.time_window_to || "",
    status: row.status,
    encryptedCursor: row.encrypted_cursor || "",
    cursorHash: row.cursor_hash || "",
    sourceRunId: row.source_run_id,
    sourceShardId: row.source_shard_id,
    sourcePageId: row.source_page_id,
    sourceCheckpointNo: Number(row.source_checkpoint_no),
    sourcePageSequence: Number(row.source_page_sequence),
    version: Number(row.version_no),
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
  const sourceRawRecords = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_source_raw_records
     ORDER BY team_id, owner_id, provider_code, connection_id,
       endpoint_code, first_observed_at, id`
  )).map((row): ProspectSourceRawRecord => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    providerCode: row.provider_code,
    connectionId: row.connection_id,
    endpointCode: row.endpoint_code,
    sourceIdentityHash: row.source_identity_hash,
    artifactHash: row.artifact_hash,
    envelopeVersion: row.envelope_version,
    encryptedEnvelope: row.encrypted_envelope,
    envelopeHash: row.envelope_hash,
    firstObservedAt: mysqlIsoDate(row.first_observed_at),
    recordHash: row.record_hash,
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const sourceRawBatches = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_source_raw_batches
     ORDER BY team_id, run_id, shard_id, created_at, id`
  )).map((row): ProspectSourceRawBatch => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    attemptId: row.attempt_id,
    ledgerId: row.ledger_id,
    pageId: row.page_id,
    providerCode: row.provider_code,
    connectionId: row.connection_id,
    endpointCode: row.endpoint_code,
    adapterVersion: row.adapter_version,
    responseSchemaVersion: row.response_schema_version,
    responseHash: row.response_hash,
    settlementHash: row.settlement_hash,
    rawArtifactHash: row.raw_artifact_hash,
    recordCount: Number(row.record_count),
    licensePolicy: row.license_policy,
    retentionPolicy: row.retention_policy,
    retentionDays: Number(row.retention_days),
    retentionUntil: mysqlIsoDate(row.retention_until),
    batchHash: row.batch_hash,
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const sourceRawHits = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_source_raw_hits
     ORDER BY team_id, batch_id, ordinal, id`
  )).map((row): ProspectSourceRawHit => ({
    id: row.id,
    batchId: row.batch_id,
    recordId: row.record_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id,
    jobId: row.job_id,
    attemptId: row.attempt_id,
    ledgerId: row.ledger_id,
    pageId: row.page_id,
    ordinal: Number(row.ordinal),
    fetchedAt: mysqlIsoDate(row.fetched_at),
    hitHash: row.hit_hash,
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const events = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_events
     ORDER BY team_id, run_id, created_at, id`
  )).map((row): ProspectExecutionEvent => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    shardId: row.shard_id || "",
    jobId: row.job_id || "",
    eventType: row.event_type,
    kernelEpoch: Number(row.kernel_epoch),
    runEpoch: Number(row.run_epoch),
    fenceToken: Number(row.fence_token),
    detailHash: row.detail_hash,
    createdAt: mysqlIsoDate(row.created_at)
  }));
  const throttleBuckets = (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_execution_throttles
     ORDER BY team_id, provider_code, connection_id`
  )).map((row): ProspectExecutionThrottleBucket => ({
    id: row.id,
    teamId: row.team_id,
    providerCode: row.provider_code,
    connectionId: row.connection_id,
    availableAt: mysqlIsoDate(row.available_at),
    version: Number(row.version_no),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
  return {
    kernelStates,
    checkpoints,
    leases,
    attempts,
    providerRequestLedgers,
    providerRequestDispatches,
    providerRequestAttemptBindings,
    providerRequestEvents,
    providerRequestAccountingEvidence,
    sourceRawBatches,
    sourceRawRecords,
    sourceRawHits,
    sourcePositions,
    pages,
    events,
    throttleBuckets
  };
}
