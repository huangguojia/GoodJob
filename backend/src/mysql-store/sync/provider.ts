// 差分同步：服务商请求台账/派发/原始批次/位点
import { loadProspectExecutionState } from "./../loaders/execution.js";
import { loadProspectRunEvents, loadProspectRunShards, loadProspectSearchRuns } from "./../loaders/prospect.js";
import { executionTimestamp, insertRows, isMysqlDuplicateKeyError, validateProspectAttemptMutation, verifyImmutableRows } from "./prospect.js";
import { isValidPersistedRunTransition, isValidPersistedShardTransition } from "./../validate/campaign.js";
import { loadMarketOpportunityBatches, loadMarketOpportunityCalculationEvents, loadMarketOpportunitySnapshots } from "./../validate/opportunity.js";
import mysql from "mysql2/promise";
import { isDeepStrictEqual } from "node:util";
import {
  PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
  hasValidProspectProviderDispatchStatusFacts,
  isProspectProviderDispatchTransitionAllowed,
  isProspectProviderRequestTransitionAllowed,
  prospectProviderAccountingEvidenceHash,
  prospectProviderAccountingEvidenceRef,
  prospectProviderDispatchConfirmationRef,
  prospectProviderResponseEvidenceRef,
  prospectProviderResponseHash,
  prospectProviderSettlementHash,
  sha256CanonicalJson
} from "../../prospect-provider-request-ledger.js";
import { ProspectSourceRawError } from "../../prospect-source-raw.js";
import {
  createCredentialRef,
  decryptAiModelApiKey,
  decryptMailCredential,
  encryptAiModelApiKey,
  encryptMailCredential,
  encryptProviderConfiguration,
  isEncryptedMailCredential,
  isEncryptedAiModelApiKey,
  validateProviderCredentialSecurity
} from "../../credential-security.js";
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../../data.js";
import type { CrmStore, PersistedStoreMutation } from "../../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export async function syncProspectExecutionAttempts(
  connection: mysql.PoolConnection,
  desired: ProspectExecutionAttempt[]
) {
  const persisted = (await loadProspectExecutionState(connection)).attempts;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("搜索执行尝试存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("搜索执行尝试历史不允许删除");
    }
  }
  for (const attempt of desired) {
    const existing = persistedById.get(attempt.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_execution_attempts",
        [attempt],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.runId,
          item.shardId,
          item.jobId,
          item.leaseId,
          item.providerCode,
          item.checkpointNo,
          item.checkpointCallNo,
          item.providerAttemptNo,
          item.status,
          item.requestHash,
          item.responseHash,
          item.errorCode,
          item.errorMessage,
          item.retryable,
          item.retryAfterAt ? mysqlDate(item.retryAfterAt) : null,
          item.usageJson || null,
          item.costKind,
          item.costAmount,
          item.currency,
          item.startedAt ? mysqlDate(item.startedAt) : null,
          item.finishedAt ? mysqlDate(item.finishedAt) : null,
          mysqlDate(item.createdAt),
          item.version
        ],
        `(id,team_id,owner_id,run_id,shard_id,job_id,lease_id,
          provider_code,checkpoint_no,checkpoint_call_no,provider_attempt_no,
          status,request_hash,response_hash,error_code,error_message,retryable,
          retry_after_at,usage_json,cost_kind,cost_amount,currency,started_at,
          finished_at,created_at,version_no)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, attempt)) continue;
    const immutableFieldsMatch = attempt.teamId === existing.teamId
      && attempt.ownerId === existing.ownerId
      && attempt.runId === existing.runId
      && attempt.shardId === existing.shardId
      && attempt.jobId === existing.jobId
      && attempt.leaseId === existing.leaseId
      && attempt.providerCode === existing.providerCode
      && attempt.createdAt === existing.createdAt;
    if (!immutableFieldsMatch || attempt.version !== existing.version + 1) {
      const changedFields = Object.keys(attempt).filter((field) =>
        !isDeepStrictEqual(
          (existing as unknown as Record<string, unknown>)[field],
          (attempt as unknown as Record<string, unknown>)[field]
        )
      );
      throw new Error(
        `搜索执行尝试 CAS 冲突或作用域被修改`
        + `（字段：${changedFields.join(",") || "无"}；`
        + `版本：${existing.version}->${attempt.version}）`
      );
    }
    validateProspectAttemptMutation(existing, attempt);
    const [result] = await connection.query(
      `UPDATE prospect_execution_attempts
       SET checkpoint_no = ?, checkpoint_call_no = ?,
           provider_attempt_no = ?, status = ?, request_hash = ?,
           response_hash = ?, error_code = ?, error_message = ?,
           retryable = ?, retry_after_at = ?, usage_json = ?,
           cost_kind = ?, cost_amount = ?, currency = ?, started_at = ?,
           finished_at = ?, version_no = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND status = ? AND version_no = ?`,
      [
        attempt.checkpointNo,
        attempt.checkpointCallNo,
        attempt.providerAttemptNo,
        attempt.status,
        attempt.requestHash,
        attempt.responseHash,
        attempt.errorCode,
        attempt.errorMessage,
        attempt.retryable,
        attempt.retryAfterAt ? mysqlDate(attempt.retryAfterAt) : null,
        attempt.usageJson || null,
        attempt.costKind,
        attempt.costAmount,
        attempt.currency,
        attempt.startedAt ? mysqlDate(attempt.startedAt) : null,
        attempt.finishedAt ? mysqlDate(attempt.finishedAt) : null,
        attempt.version,
        attempt.id,
        attempt.teamId,
        attempt.ownerId,
        existing.status,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("搜索执行尝试数据库 CAS 更新失败");
    }
  }
}

function providerRequestLedgerImmutableFieldsMatch(
  existing: ProspectProviderRequestLedger,
  ledger: ProspectProviderRequestLedger
) {
  return ledger.teamId === existing.teamId
    && ledger.ownerId === existing.ownerId
    && ledger.runId === existing.runId
    && ledger.shardId === existing.shardId
    && ledger.jobId === existing.jobId
    && ledger.originAttemptId === existing.originAttemptId
    && ledger.checkpointNo === existing.checkpointNo
    && ledger.logicalRequestNo === existing.logicalRequestNo
    && ledger.providerCode === existing.providerCode
    && ledger.connectionId === existing.connectionId
    && ledger.connectionRevision === existing.connectionRevision
    && ledger.connectionConfigHash === existing.connectionConfigHash
    && ledger.endpointCode === existing.endpointCode
    && ledger.adapterVersion === existing.adapterVersion
    && ledger.contractVersion === existing.contractVersion
    && ledger.requestSchemaVersion === existing.requestSchemaVersion
    && ledger.idempotencyKey === existing.idempotencyKey
    && ledger.requestHash === existing.requestHash
    && ledger.encryptedRequestEnvelope === existing.encryptedRequestEnvelope
    && ledger.requestEvidenceRef === existing.requestEvidenceRef
    && ledger.kernelEpochAtPrepare === existing.kernelEpochAtPrepare
    && ledger.runEpochAtPrepare === existing.runEpochAtPrepare
    && ledger.fenceTokenAtPrepare === existing.fenceTokenAtPrepare
    && ledger.leaseIdAtPrepare === existing.leaseIdAtPrepare
    && ledger.preparedAt === existing.preparedAt;
}

function providerRequestLedgerOneTimeFieldsPreserved(
  existing: ProspectProviderRequestLedger,
  ledger: ProspectProviderRequestLedger
) {
  const stringFields: Array<keyof ProspectProviderRequestLedger> = [
    "externalRequestId",
    "dispatchConfirmationRef",
    "encryptedResponseEnvelope",
    "responseEvidenceRef",
    "responseHash",
    "rawResponseHash",
    "normalizedResultHash",
    "responseAccountingEvidenceHash",
    "providerOutcomeCode",
    "settlementKind",
    "settlementHash",
    "unknownReason",
    "dispatchStartedAt",
    "dispatchConfirmedAt",
    "responseReceivedAt",
    "unknownAt",
    "settledAt",
    "cancelledLateAt"
  ];
  if (stringFields.some((field) =>
    Boolean(existing[field]) && ledger[field] !== existing[field]
  )) {
    return false;
  }
  const clearsUnknownOutcomeError =
    existing.status === "outcome_unknown"
    && ledger.status === "response_received"
    && existing.errorCode === "REQUEST_OUTCOME_UNKNOWN"
    && ledger.errorCode === "";
  return (!existing.errorCode
      || ledger.errorCode === existing.errorCode
      || clearsUnknownOutcomeError)
    && (existing.httpStatus === null
      || ledger.httpStatus === existing.httpStatus);
}

export async function syncProspectProviderRequestLedgers(
  connection: mysql.PoolConnection,
  desired: ProspectProviderRequestLedger[]
) {
  const persisted =
    (await loadProspectExecutionState(connection)).providerRequestLedgers;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("Provider 请求账本存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("Provider 请求账本不允许删除");
    }
  }
  for (const ledger of desired) {
    const existing = persistedById.get(ledger.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_provider_request_ledgers",
        [ledger],
        (item) => [
          item.id,
          item.teamId,
          item.ownerId,
          item.runId,
          item.shardId,
          item.jobId,
          item.originAttemptId,
          item.checkpointNo,
          item.logicalRequestNo,
          item.providerCode,
          item.connectionId,
          item.connectionRevision,
          item.connectionConfigHash,
          item.endpointCode,
          item.adapterVersion,
          item.contractVersion,
          item.requestSchemaVersion,
          item.idempotencyKey,
          item.requestHash,
          item.encryptedRequestEnvelope || null,
          item.requestEvidenceRef,
          item.status,
          item.externalRequestId || null,
          item.dispatchConfirmationRef,
          item.encryptedResponseEnvelope || null,
          item.responseEvidenceRef,
          item.responseHash,
          item.rawResponseHash,
          item.normalizedResultHash,
          item.responseAccountingEvidenceHash,
          item.httpStatus,
          item.providerOutcomeCode,
          item.settlementKind,
          item.settlementHash,
          item.unknownReason,
          item.errorCode,
          item.kernelEpochAtPrepare,
          item.runEpochAtPrepare,
          item.fenceTokenAtPrepare,
          item.leaseIdAtPrepare,
          mysqlDate(item.preparedAt),
          item.dispatchStartedAt
            ? mysqlDate(item.dispatchStartedAt)
            : null,
          item.dispatchConfirmedAt
            ? mysqlDate(item.dispatchConfirmedAt)
            : null,
          item.responseReceivedAt
            ? mysqlDate(item.responseReceivedAt)
            : null,
          item.unknownAt ? mysqlDate(item.unknownAt) : null,
          item.settledAt ? mysqlDate(item.settledAt) : null,
          item.cancelledLateAt
            ? mysqlDate(item.cancelledLateAt)
            : null,
          mysqlDate(item.updatedAt),
          item.version
        ],
        `(id,team_id,owner_id,run_id,shard_id,job_id,origin_attempt_id,
          checkpoint_no,logical_request_no,provider_code,connection_id,
          connection_revision,connection_config_hash,endpoint_code,
          adapter_version,contract_version,request_schema_version,
          idempotency_key,request_hash,encrypted_request_envelope,
          request_evidence_ref,status,external_request_id,
          dispatch_confirmation_ref,encrypted_response_envelope,
          response_evidence_ref,response_hash,raw_response_hash,
          normalized_result_hash,response_accounting_evidence_hash,
          http_status,provider_outcome_code,settlement_kind,settlement_hash,
          unknown_reason,error_code,kernel_epoch_at_prepare,
          run_epoch_at_prepare,fence_token_at_prepare,lease_id_at_prepare,
          prepared_at,dispatch_started_at,dispatch_confirmed_at,
          response_received_at,unknown_at,settled_at,cancelled_late_at,
          updated_at,version_no)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, ledger)) continue;
    if (!providerRequestLedgerImmutableFieldsMatch(existing, ledger)
      || !providerRequestLedgerOneTimeFieldsPreserved(existing, ledger)
      || ledger.version <= existing.version
      || !isProspectProviderRequestTransitionAllowed(
        existing.status,
        ledger.status
      )) {
      throw new Error("Provider 请求账本 CAS 冲突或不可变证据被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_provider_request_ledgers
       SET status = ?, external_request_id = ?,
           dispatch_confirmation_ref = ?, encrypted_response_envelope = ?,
           response_evidence_ref = ?, response_hash = ?,
           raw_response_hash = ?, normalized_result_hash = ?,
           response_accounting_evidence_hash = ?, http_status = ?,
           provider_outcome_code = ?, settlement_kind = ?,
           settlement_hash = ?, unknown_reason = ?, error_code = ?,
           dispatch_started_at = ?, dispatch_confirmed_at = ?,
           response_received_at = ?, unknown_at = ?, settled_at = ?,
           cancelled_late_at = ?, updated_at = ?, version_no = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND status = ? AND version_no = ?`,
      [
        ledger.status,
        ledger.externalRequestId || null,
        ledger.dispatchConfirmationRef,
        ledger.encryptedResponseEnvelope || null,
        ledger.responseEvidenceRef,
        ledger.responseHash,
        ledger.rawResponseHash,
        ledger.normalizedResultHash,
        ledger.responseAccountingEvidenceHash,
        ledger.httpStatus,
        ledger.providerOutcomeCode,
        ledger.settlementKind,
        ledger.settlementHash,
        ledger.unknownReason,
        ledger.errorCode,
        ledger.dispatchStartedAt
          ? mysqlDate(ledger.dispatchStartedAt)
          : null,
        ledger.dispatchConfirmedAt
          ? mysqlDate(ledger.dispatchConfirmedAt)
          : null,
        ledger.responseReceivedAt
          ? mysqlDate(ledger.responseReceivedAt)
          : null,
        ledger.unknownAt ? mysqlDate(ledger.unknownAt) : null,
        ledger.settledAt ? mysqlDate(ledger.settledAt) : null,
        ledger.cancelledLateAt
          ? mysqlDate(ledger.cancelledLateAt)
          : null,
        mysqlDate(ledger.updatedAt),
        ledger.version,
        ledger.id,
        ledger.teamId,
        ledger.ownerId,
        existing.status,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("Provider 请求账本数据库 CAS 更新失败");
    }
  }
}

function providerRequestDispatchImmutableFieldsMatch(
  existing: ProspectProviderRequestDispatch,
  dispatch: ProspectProviderRequestDispatch
) {
  return dispatch.ledgerId === existing.ledgerId
    && dispatch.teamId === existing.teamId
    && dispatch.ownerId === existing.ownerId
    && dispatch.runId === existing.runId
    && dispatch.shardId === existing.shardId
    && dispatch.attemptId === existing.attemptId
    && dispatch.dispatchNo === existing.dispatchNo
    && dispatch.operation === existing.operation
    && dispatch.idempotencyKey === existing.idempotencyKey
    && dispatch.requestHash === existing.requestHash
    && dispatch.startedAt === existing.startedAt;
}

export async function syncProspectProviderRequestDispatches(
  connection: mysql.PoolConnection,
  desired: ProspectProviderRequestDispatch[]
) {
  const persisted =
    (await loadProspectExecutionState(connection)).providerRequestDispatches;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("Provider 请求派发记录存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("Provider 请求派发记录不允许删除");
    }
  }
  for (const dispatch of desired) {
    const existing = persistedById.get(dispatch.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_provider_request_dispatches",
        [dispatch],
        (item) => [
          item.id,
          item.ledgerId,
          item.teamId,
          item.ownerId,
          item.runId,
          item.shardId,
          item.attemptId,
          item.dispatchNo,
          item.operation,
          item.status,
          item.idempotencyKey,
          item.requestHash,
          item.replayed,
          item.providerExecuted,
          item.externalRequestId,
          item.responseHash,
          item.errorCode,
          mysqlDate(item.startedAt),
          item.confirmedAt ? mysqlDate(item.confirmedAt) : null,
          item.finishedAt ? mysqlDate(item.finishedAt) : null,
          item.version
        ],
        `(id,ledger_id,team_id,owner_id,run_id,shard_id,attempt_id,
          dispatch_no,operation,status,idempotency_key,request_hash,replayed,
          provider_executed,external_request_id,response_hash,error_code,
          started_at,confirmed_at,finished_at,version_no)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, dispatch)) continue;
    const recordsLateProviderResponse =
      existing.status === "outcome_unknown"
      && dispatch.status === "response_received";
    const oneTimeFieldsPreserved =
      (!existing.externalRequestId
        || dispatch.externalRequestId === existing.externalRequestId)
      && (!existing.responseHash
        || dispatch.responseHash === existing.responseHash)
      && (!existing.errorCode
        || dispatch.errorCode === existing.errorCode
        || (recordsLateProviderResponse
          && existing.errorCode === "REQUEST_OUTCOME_UNKNOWN"
          && dispatch.errorCode === ""))
      && (!existing.confirmedAt
        || dispatch.confirmedAt === existing.confirmedAt)
      && (!existing.finishedAt
        || dispatch.finishedAt === existing.finishedAt
        || (recordsLateProviderResponse
          && executionTimestamp(dispatch.finishedAt)
            > executionTimestamp(existing.finishedAt)));
    if (!providerRequestDispatchImmutableFieldsMatch(existing, dispatch)
      || !oneTimeFieldsPreserved
      || dispatch.version <= existing.version
      || !isProspectProviderDispatchTransitionAllowed(
        existing.status,
        dispatch.status
      )) {
      throw new Error("Provider 请求派发记录 CAS 冲突或证据被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_provider_request_dispatches
       SET status = ?, replayed = ?, provider_executed = ?,
           external_request_id = ?, response_hash = ?, error_code = ?,
           confirmed_at = ?, finished_at = ?, version_no = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND status = ? AND version_no = ?`,
      [
        dispatch.status,
        dispatch.replayed,
        dispatch.providerExecuted,
        dispatch.externalRequestId,
        dispatch.responseHash,
        dispatch.errorCode,
        dispatch.confirmedAt ? mysqlDate(dispatch.confirmedAt) : null,
        dispatch.finishedAt ? mysqlDate(dispatch.finishedAt) : null,
        dispatch.version,
        dispatch.id,
        dispatch.teamId,
        dispatch.ownerId,
        existing.status,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("Provider 请求派发记录数据库 CAS 更新失败");
    }
  }
}

export async function appendProspectProviderRequestFacts(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persisted = await loadProspectExecutionState(connection);
  verifyImmutableRows(
    persisted.providerRequestAttemptBindings,
    store.prospectProviderRequestAttemptBindings,
    "Provider 请求执行尝试绑定"
  );
  verifyImmutableRows(
    persisted.providerRequestEvents,
    store.prospectProviderRequestEvents,
    "Provider 请求状态事件"
  );
  verifyImmutableRows(
    persisted.providerRequestAccountingEvidence,
    store.prospectProviderRequestAccountingEvidence,
    "Provider 请求成本证据"
  );
  const bindingIds = new Set(
    persisted.providerRequestAttemptBindings.map((item) => item.id)
  );
  const eventIds = new Set(
    persisted.providerRequestEvents.map((item) => item.id)
  );
  const accountingIds = new Set(
    persisted.providerRequestAccountingEvidence.map((item) => item.id)
  );
  await insertRows(
    connection,
    "prospect_provider_request_attempt_bindings",
    store.prospectProviderRequestAttemptBindings.filter(
      (item) => !bindingIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.ledgerId,
      item.attemptId,
      item.teamId,
      item.ownerId,
      item.bindingNo,
      mysqlDate(item.createdAt)
    ],
    `(id,ledger_id,attempt_id,team_id,owner_id,binding_no,created_at)`
  );
  await insertRows(
    connection,
    "prospect_provider_request_events",
    store.prospectProviderRequestEvents.filter(
      (item) => !eventIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.ledgerId,
      item.dispatchId || null,
      item.attemptId,
      item.teamId,
      item.ownerId,
      item.sequence,
      item.eventType,
      item.fromStatus,
      item.toStatus,
      item.detailHash,
      mysqlDate(item.createdAt)
    ],
    `(id,ledger_id,dispatch_id,attempt_id,team_id,owner_id,sequence_no,
      event_type,from_status,to_status,detail_hash,created_at)`
  );
  await insertRows(
    connection,
    "prospect_provider_request_accounting_evidence",
    store.prospectProviderRequestAccountingEvidence.filter(
      (item) => !accountingIds.has(item.id)
    ),
    (item) => [
      item.id,
      item.ledgerId,
      item.teamId,
      item.ownerId,
      item.sequence,
      item.provenance,
      item.usageJson || null,
      item.costAmount,
      item.currency,
      item.evidenceRef,
      item.evidenceHash,
      item.estimationMethodVersion,
      mysqlDate(item.createdAt)
    ],
    `(id,ledger_id,team_id,owner_id,sequence_no,provenance,usage_json,
      cost_amount,currency,evidence_ref,evidence_hash,
      estimation_method_version,created_at)`
  );
}

export async function appendProspectExecutionPagesAndEvents(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persisted = await loadProspectExecutionState(connection);
  verifyImmutableRows(
    persisted.pages,
    store.prospectExecutionPages,
    "搜索执行页摘要"
  );
  verifyImmutableRows(
    persisted.events,
    store.prospectExecutionEvents,
    "搜索执行事件"
  );
  const pageIds = new Set(persisted.pages.map((item) => item.id));
  const eventIds = new Set(persisted.events.map((item) => item.id));
  await insertRows(
    connection,
    "prospect_execution_pages",
    store.prospectExecutionPages.filter((item) => !pageIds.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.runId,
      item.shardId,
      item.jobId,
      item.attemptId,
      item.providerCode,
      item.checkpointNo,
      item.pageSequence,
      item.payloadHash,
      item.acceptedCount,
      item.rawCount,
      item.invalidCount,
      item.duplicateCount,
      item.partial,
      mysqlDate(item.createdAt)
    ],
    `(id,team_id,owner_id,run_id,shard_id,job_id,attempt_id,
      provider_code,checkpoint_no,page_sequence,payload_hash,accepted_count,
      raw_count,invalid_count,duplicate_count,partial,created_at)`
  );
  await insertRows(
    connection,
    "prospect_execution_events",
    store.prospectExecutionEvents.filter((item) => !eventIds.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.runId,
      item.shardId,
      item.jobId,
      item.eventType,
      item.kernelEpoch,
      item.runEpoch,
      item.fenceToken,
      item.detailHash,
      mysqlDate(item.createdAt)
    ],
    `(id,team_id,owner_id,run_id,shard_id,job_id,event_type,kernel_epoch,
      run_epoch,fence_token,detail_hash,created_at)`
  );
}

export async function appendProspectSourceRawRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persisted = await loadProspectExecutionState(connection);
  const desiredGroups: Array<{
    label: string;
    items: Array<{ id: string }>;
  }> = [
    { label: "Provider 原始记录", items: store.prospectSourceRawRecords },
    { label: "Provider 原始批次", items: store.prospectSourceRawBatches },
    { label: "Provider 原始命中", items: store.prospectSourceRawHits }
  ];
  for (const group of desiredGroups) {
    if (new Set(group.items.map((item) => item.id)).size
      !== group.items.length) {
      throw new ProspectSourceRawError(
        "PROSPECT_SOURCE_RAW_CONFLICT",
        `${group.label}存在重复主键`
      );
    }
  }
  const recordIds = new Set(
    persisted.sourceRawRecords.map((item) => item.id)
  );
  const batchIds = new Set(
    persisted.sourceRawBatches.map((item) => item.id)
  );
  const hitIds = new Set(persisted.sourceRawHits.map((item) => item.id));
  try {
    await insertRows(
      connection,
      "prospect_source_raw_records",
      store.prospectSourceRawRecords.filter(
        (item) => !recordIds.has(item.id)
      ),
      (item) => [
        item.id,
        item.teamId,
        item.ownerId,
        item.providerCode,
        item.connectionId,
        item.endpointCode,
        item.sourceIdentityHash,
        item.artifactHash,
        item.envelopeVersion,
        item.encryptedEnvelope,
        item.envelopeHash,
        mysqlDate(item.firstObservedAt),
        item.recordHash,
        mysqlDate(item.createdAt)
      ],
      `(id,team_id,owner_id,provider_code,connection_id,endpoint_code,
        source_identity_hash,artifact_hash,envelope_version,
        encrypted_envelope,envelope_hash,first_observed_at,record_hash,
        created_at)`
    );
    await insertRows(
      connection,
      "prospect_source_raw_batches",
      store.prospectSourceRawBatches.filter(
        (item) => !batchIds.has(item.id)
      ),
      (item) => [
        item.id,
        item.teamId,
        item.ownerId,
        item.runId,
        item.shardId,
        item.jobId,
        item.attemptId,
        item.ledgerId,
        item.pageId,
        item.providerCode,
        item.connectionId,
        item.endpointCode,
        item.adapterVersion,
        item.responseSchemaVersion,
        item.responseHash,
        item.settlementHash,
        item.rawArtifactHash,
        item.recordCount,
        item.licensePolicy,
        item.retentionPolicy,
        item.retentionDays,
        mysqlDate(item.retentionUntil),
        item.batchHash,
        mysqlDate(item.createdAt)
      ],
      `(id,team_id,owner_id,run_id,shard_id,job_id,attempt_id,ledger_id,
        page_id,provider_code,connection_id,endpoint_code,adapter_version,
        response_schema_version,response_hash,settlement_hash,
        raw_artifact_hash,record_count,license_policy,retention_policy,
        retention_days,retention_until,batch_hash,created_at)`
    );
    await insertRows(
      connection,
      "prospect_source_raw_hits",
      store.prospectSourceRawHits.filter((item) => !hitIds.has(item.id)),
      (item) => [
        item.id,
        item.batchId,
        item.recordId,
        item.teamId,
        item.ownerId,
        item.runId,
        item.shardId,
        item.jobId,
        item.attemptId,
        item.ledgerId,
        item.pageId,
        item.ordinal,
        mysqlDate(item.fetchedAt),
        item.hitHash,
        mysqlDate(item.createdAt)
      ],
      `(id,batch_id,record_id,team_id,owner_id,run_id,shard_id,job_id,
        attempt_id,ledger_id,page_id,ordinal,fetched_at,hit_hash,created_at)`
    );
  } catch (error) {
    if (isMysqlDuplicateKeyError(error)) {
      throw new ProspectSourceRawError(
        "PROSPECT_SOURCE_RAW_CONFLICT",
        "Provider 原始事实数据库唯一约束或 CAS 冲突"
      );
    }
    throw error;
  }
}

export async function syncProspectStrategySourcePositions(
  connection: mysql.PoolConnection,
  desired: ProspectStrategySourcePosition[]
) {
  const persisted =
    (await loadProspectExecutionState(connection)).sourcePositions;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客数据源续搜位置存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("获客数据源续搜位置不允许删除");
    }
  }
  for (const position of desired) {
    const existing = persistedById.get(position.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_strategy_source_positions",
        [position],
        (item) => [
          item.id,
          item.identityHash,
          item.teamId,
          item.ownerId,
          item.campaignId,
          item.campaignVersion,
          item.strategyId,
          item.providerCode,
          item.queryFingerprint,
          item.connectionId,
          item.endpointCode,
          item.adapterVersion,
          item.contractVersion,
          item.catalogVersion,
          item.timeWindowMode,
          item.timeWindowFrom,
          item.timeWindowTo,
          item.status,
          item.encryptedCursor,
          item.cursorHash,
          item.sourceRunId,
          item.sourceShardId,
          item.sourcePageId,
          item.sourceCheckpointNo,
          item.sourcePageSequence,
          item.version,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt)
        ],
        `(id,identity_hash,team_id,owner_id,campaign_id,campaign_version,
          strategy_id,provider_code,query_fingerprint,connection_id,
          endpoint_code,adapter_version,contract_version,catalog_version,
          time_window_mode,time_window_from,time_window_to,status,
          encrypted_cursor,cursor_hash,source_run_id,source_shard_id,
          source_page_id,source_checkpoint_no,source_page_sequence,
          version_no,created_at,updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, position)) continue;
    const immutableFieldsMatch =
      position.identityHash === existing.identityHash
      && position.teamId === existing.teamId
      && position.ownerId === existing.ownerId
      && position.campaignId === existing.campaignId
      && position.campaignVersion === existing.campaignVersion
      && position.strategyId === existing.strategyId
      && position.providerCode === existing.providerCode
      && position.queryFingerprint === existing.queryFingerprint
      && position.connectionId === existing.connectionId
      && position.endpointCode === existing.endpointCode
      && position.adapterVersion === existing.adapterVersion
      && position.contractVersion === existing.contractVersion
      && position.catalogVersion === existing.catalogVersion
      && position.timeWindowMode === existing.timeWindowMode
      && position.timeWindowFrom === existing.timeWindowFrom
      && position.timeWindowTo === existing.timeWindowTo
      && position.createdAt === existing.createdAt;
    if (!immutableFieldsMatch
      || existing.status === "exhausted"
      || position.version !== existing.version + 1
      || executionTimestamp(position.updatedAt)
        < executionTimestamp(existing.updatedAt)) {
      throw new Error("获客数据源续搜位置 CAS 冲突或身份被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_strategy_source_positions
       SET status = ?, encrypted_cursor = ?, cursor_hash = ?,
           source_run_id = ?, source_shard_id = ?, source_page_id = ?,
           source_checkpoint_no = ?, source_page_sequence = ?,
           version_no = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND owner_id = ?
         AND identity_hash = ? AND version_no = ?`,
      [
        position.status,
        position.encryptedCursor,
        position.cursorHash,
        position.sourceRunId,
        position.sourceShardId,
        position.sourcePageId,
        position.sourceCheckpointNo,
        position.sourcePageSequence,
        position.version,
        mysqlDate(position.updatedAt),
        position.id,
        position.teamId,
        position.ownerId,
        position.identityHash,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("获客数据源续搜位置数据库 CAS 更新失败");
    }
  }
}

export async function syncProspectExecutionThrottles(
  connection: mysql.PoolConnection,
  desired: ProspectExecutionThrottleBucket[]
) {
  const persisted =
    (await loadProspectExecutionState(connection)).throttleBuckets;
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("搜索执行限流桶存在重复主键");
  }
  for (const existing of persisted) {
    if (!desiredById.has(existing.id)) {
      throw new Error("搜索执行限流桶不允许删除");
    }
  }
  for (const throttle of desired) {
    const existing = persistedById.get(throttle.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_execution_throttles",
        [throttle],
        (item) => [
          item.id,
          item.teamId,
          item.providerCode,
          item.connectionId,
          mysqlDate(item.availableAt),
          item.version,
          mysqlDate(item.updatedAt)
        ],
        `(id,team_id,provider_code,connection_id,available_at,version_no,
          updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, throttle)) continue;
    if (throttle.teamId !== existing.teamId
      || throttle.providerCode !== existing.providerCode
      || throttle.connectionId !== existing.connectionId
      || throttle.version !== existing.version + 1
      || executionTimestamp(throttle.availableAt)
        < executionTimestamp(existing.availableAt)
      || executionTimestamp(throttle.updatedAt)
        < executionTimestamp(existing.updatedAt)) {
      throw new Error("搜索执行限流桶 CAS 冲突或作用域被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_execution_throttles
       SET available_at = ?, version_no = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND version_no = ?`,
      [
        mysqlDate(throttle.availableAt),
        throttle.version,
        mysqlDate(throttle.updatedAt),
        throttle.id,
        throttle.teamId,
        existing.version
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("搜索执行限流桶数据库 CAS 更新失败");
    }
  }
}

export async function syncProspectSearchRunRows(
  connection: mysql.PoolConnection,
  desired: ProspectSearchRun[]
) {
  const persisted = await loadProspectSearchRuns(connection);
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客搜索运行存在重复主键");
  }
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const run of desired) {
    const existing = persistedById.get(run.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_search_runs",
        [run],
        (item) => [
          item.id,
          item.teamId,
          item.campaignId,
          item.campaignVersion,
          item.strategyId,
          item.ownerId,
          item.status,
          item.revision,
          item.executionEpoch,
          item.operationCode,
          item.idempotencyKeyHash,
          item.requestHash,
          item.queryFingerprint,
          JSON.stringify(item.executionSnapshot),
          item.executionSnapshotHash,
          item.queueBridgeVersion,
          item.parentRunId,
          item.createdBy,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt),
          item.pausedAt ? mysqlDate(item.pausedAt) : null,
          item.cancelledAt ? mysqlDate(item.cancelledAt) : null
        ],
        `(id,team_id,campaign_id,campaign_version,strategy_id,owner_id,
          status,revision_no,execution_epoch,operation_code,idempotency_key_hash,request_hash,
          query_fingerprint,execution_snapshot_json,execution_snapshot_hash,
          queue_bridge_version,parent_run_id,created_by,created_at,updated_at,
          paused_at,cancelled_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, run)) continue;
    const immutableFieldsMatch = run.teamId === existing.teamId
      && run.campaignId === existing.campaignId
      && run.campaignVersion === existing.campaignVersion
      && run.strategyId === existing.strategyId
      && run.ownerId === existing.ownerId
      && run.operationCode === existing.operationCode
      && run.idempotencyKeyHash === existing.idempotencyKeyHash
      && run.requestHash === existing.requestHash
      && run.queryFingerprint === existing.queryFingerprint
      && isDeepStrictEqual(
        run.executionSnapshot,
        existing.executionSnapshot
      )
      && run.executionSnapshotHash === existing.executionSnapshotHash
      && run.queueBridgeVersion === existing.queueBridgeVersion
      && run.parentRunId === existing.parentRunId
      && run.createdBy === existing.createdBy
      && run.createdAt === existing.createdAt;
    if (!immutableFieldsMatch
      || run.revision !== existing.revision + 1
      || run.executionEpoch < existing.executionEpoch
      || run.executionEpoch > existing.executionEpoch + 1
      || !isValidPersistedRunTransition(existing.status, run.status)) {
      throw new Error("获客搜索运行并发版本冲突或不可变字段被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_search_runs
       SET status = ?, revision_no = ?, execution_epoch = ?, updated_at = ?,
           paused_at = ?, cancelled_at = ?
       WHERE id = ? AND team_id = ? AND revision_no = ?`,
      [
        run.status,
        run.revision,
        run.executionEpoch,
        mysqlDate(run.updatedAt),
        run.pausedAt ? mysqlDate(run.pausedAt) : null,
        run.cancelledAt ? mysqlDate(run.cancelledAt) : null,
        run.id,
        run.teamId,
        existing.revision
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("获客搜索运行数据库并发更新失败");
    }
  }
}

export async function syncProspectRunShardRows(
  connection: mysql.PoolConnection,
  desired: ProspectRunShard[]
) {
  const persisted = await loadProspectRunShards(connection);
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客搜索运行分片存在重复主键");
  }
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  for (const shard of desired) {
    const existing = persistedById.get(shard.id);
    if (!existing) {
      await insertRows(
        connection,
        "prospect_run_shards",
        [shard],
        (item) => [
          item.id,
          item.teamId,
          item.runId,
          item.providerCode,
          item.position,
          item.status,
          item.pageLimit,
          item.resultLimit,
          item.budgetLimit === null ? null : String(item.budgetLimit),
          item.currency,
          item.adapterVersion,
          item.contractVersion,
          item.catalogVersion,
          JSON.stringify(item.capabilities),
          item.accessMode,
          item.hasCursor,
          mysqlDate(item.createdAt),
          mysqlDate(item.updatedAt)
        ],
        `(id,team_id,run_id,provider_code,position_no,status,page_limit,
          result_limit,budget_limit,currency,adapter_version,contract_version,
          catalog_version,capabilities_json,access_mode,has_cursor,created_at,
          updated_at)`
      );
      continue;
    }
    if (isDeepStrictEqual(existing, shard)) continue;
    const immutableFieldsMatch = shard.teamId === existing.teamId
      && shard.runId === existing.runId
      && shard.providerCode === existing.providerCode
      && shard.position === existing.position
      && shard.pageLimit === existing.pageLimit
      && shard.resultLimit === existing.resultLimit
      && shard.budgetLimit === existing.budgetLimit
      && shard.currency === existing.currency
      && shard.adapterVersion === existing.adapterVersion
      && shard.contractVersion === existing.contractVersion
      && shard.catalogVersion === existing.catalogVersion
      && isDeepStrictEqual(shard.capabilities, existing.capabilities)
      && shard.accessMode === existing.accessMode
      && shard.hasCursor === existing.hasCursor
      && shard.createdAt === existing.createdAt;
    if (!immutableFieldsMatch
      || !isValidPersistedShardTransition(existing.status, shard.status)) {
      throw new Error("获客搜索运行分片状态冲突或不可变字段被修改");
    }
    const [result] = await connection.query(
      `UPDATE prospect_run_shards
       SET status = ?, updated_at = ?
       WHERE id = ? AND team_id = ? AND status = ? AND updated_at = ?`,
      [
        shard.status,
        mysqlDate(shard.updatedAt),
        shard.id,
        shard.teamId,
        existing.status,
        mysqlDate(existing.updatedAt)
      ]
    );
    if (Number((result as { affectedRows?: number }).affectedRows || 0) !== 1) {
      throw new Error("获客搜索运行分片数据库并发更新失败");
    }
  }
}

export async function appendProspectRunEventRows(
  connection: mysql.PoolConnection,
  desired: ProspectRunEvent[]
) {
  const persisted = await loadProspectRunEvents(connection);
  const persistedById = new Map(persisted.map((item) => [item.id, item]));
  const desiredById = new Map(desired.map((item) => [item.id, item]));
  if (desiredById.size !== desired.length) {
    throw new Error("获客搜索运行审计事件存在重复主键");
  }
  for (const event of desired) {
    const existing = persistedById.get(event.id);
    if (existing && !isDeepStrictEqual(existing, event)) {
      throw new Error("获客搜索运行审计事件不可变历史被修改");
    }
  }
  try {
    await insertRows(
      connection,
      "prospect_run_events",
      desired.filter((item) => !persistedById.has(item.id)),
      (item) => [
        item.id,
        item.teamId,
        item.runId,
        item.sequence,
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
      `(id,team_id,run_id,sequence_no,event_type,actor_id,request_id,
        from_status,to_status,from_revision,to_revision,reason,created_at)`
    );
  } catch (error) {
    if (isMysqlDuplicateKeyError(error)) {
      throw new Error("获客搜索运行审计事件数据库 CAS 冲突");
    }
    throw error;
  }
}

export async function appendMarketOpportunityRows(
  connection: mysql.PoolConnection,
  store: CrmStore
) {
  const persistedBatches = await loadMarketOpportunityBatches(connection);
  const persistedSnapshots = await loadMarketOpportunitySnapshots(connection);
  const persistedEvents = await loadMarketOpportunityCalculationEvents(connection);
  verifyImmutableRows(
    persistedBatches,
    store.marketOpportunityBatches,
    "市场机会事实批次"
  );
  verifyImmutableRows(
    persistedSnapshots,
    store.marketOpportunitySnapshots,
    "市场机会事实快照"
  );
  verifyImmutableRows(
    persistedEvents,
    store.marketOpportunityCalculationEvents,
    "市场机会计算事件"
  );

  const persistedBatchIds = new Set(persistedBatches.map((item) => item.id));
  const persistedSnapshotIds = new Set(persistedSnapshots.map((item) => item.id));
  const persistedEventIds = new Set(persistedEvents.map((item) => item.id));
  await insertRows(
    connection,
    "market_opportunity_batches",
    store.marketOpportunityBatches.filter((item) => !persistedBatchIds.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.campaignId,
      item.providerId,
      item.datasetFingerprint,
      item.policyVersion,
      item.status,
      item.emptyReason || "",
      item.candidateCount,
      item.readyCount,
      JSON.stringify(item.comparisonPeriods),
      item.firstTriggerJobId,
      item.observationCutoffAt ? mysqlDate(item.observationCutoffAt) : null,
      mysqlDate(item.createdAt)
    ],
    "(id,team_id,owner_id,campaign_id,provider_id,dataset_fingerprint,policy_version,status,empty_reason,candidate_count,ready_count,comparison_periods_json,first_trigger_job_id,observation_cutoff_at,created_at)"
  );
  await insertRows(
    connection,
    "market_opportunity_snapshots",
    store.marketOpportunitySnapshots.filter((item) => !persistedSnapshotIds.has(item.id)),
    (item) => [
      item.id,
      item.batchId,
      item.teamId,
      item.ownerId,
      item.campaignId,
      item.providerId,
      item.reporterCountry,
      item.reporterCode,
      item.classification,
      item.commodityCode,
      item.commodityDescription || "",
      item.comparisonPeriod || "",
      item.snapshotStatus,
      JSON.stringify(item.insufficiencyReasons),
      JSON.stringify(item.metrics),
      null,
      null,
      null,
      mysqlDate(item.createdAt)
    ],
    "(id,batch_id,team_id,owner_id,campaign_id,provider_id,reporter_country,reporter_code,classification,commodity_code,commodity_description,comparison_period,snapshot_status,insufficiency_reasons_json,metrics_json,market_score,growth_score,china_supply_score,created_at)"
  );
  await insertRows(
    connection,
    "market_opportunity_calculation_events",
    store.marketOpportunityCalculationEvents.filter((item) => !persistedEventIds.has(item.id)),
    (item) => [
      item.id,
      item.teamId,
      item.ownerId,
      item.campaignId,
      item.triggerJobId,
      item.batchId,
      item.datasetFingerprint,
      item.policyVersion,
      item.outcome,
      item.reusedBatch,
      item.sequence,
      mysqlDate(item.calculatedAt)
    ],
    "(id,team_id,owner_id,campaign_id,trigger_job_id,batch_id,dataset_fingerprint,policy_version,outcome,reused_batch,sequence_no,calculated_at)"
  );
}

export function mysqlDate(value?: string) {
  const date = value ? new Date(value) : new Date();
  return Number.isFinite(date.getTime()) ? date : new Date();
}

export function migrateLegacyLeadSourceConfigs(store: CrmStore) {
  let migrated = 0;
  for (const legacy of store.leadSourceConfigs) {
    const exists = store.providerConnections.some((item) =>
      item.providerId === legacy.provider
      && item.ownerId === legacy.ownerId
      && item.teamId === legacy.teamId
    );
    const hasLegacyConfiguration = Boolean(legacy.apiKey || legacy.baseUrl);
    if (!exists && hasLegacyConfiguration) {
      const now = legacy.updatedAt || new Date().toISOString();
      const id = legacy.id.startsWith("ls_") ? `pc_${legacy.id.slice(3)}` : `pc_${legacy.id}`;
      const context = {
        id,
        providerId: legacy.provider,
        ownerId: legacy.ownerId,
        teamId: legacy.teamId
      };
      store.providerConnections.unshift({
        ...context,
        scope: legacy.scope,
        credentialRef: createCredentialRef(),
        configurationEncrypted: encryptProviderConfiguration(context, {
          apiKey: legacy.apiKey,
          baseUrl: legacy.baseUrl || ""
        }),
        status: legacy.enabled ? "active" : "disabled",
        quotaPolicy: {},
        budgetPolicy: {},
        lastHealthAt: legacy.lastTestAt || "",
        lastHealthStatus: legacy.lastTestStatus || "untested",
        lastErrorCode: legacy.lastTestStatus === "failed" ? "legacy_connection_test_failed" : "",
        lastHealthMessage: legacy.lastTestMessage || "",
        usage: legacy.usageJson || "",
        createdBy: legacy.ownerId,
        createdAt: now,
        updatedAt: now
      });
    }
    if (!hasLegacyConfiguration) continue;
    legacy.apiKey = "";
    legacy.baseUrl = "";
    legacy.enabled = false;
    migrated += 1;
  }
  return migrated;
}
