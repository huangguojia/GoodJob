// 校验：市场机会/推荐/反馈
import { MysqlQuerySource, marketOpportunityBatchPersistenceSchema, marketOpportunityCalculationPersistenceSchema, marketOpportunitySnapshotPersistenceSchema, mysqlIsoDate, mysqlJson } from "./../loaders/trade.js";
import { rows } from "./../schema/helpers.js";
import { z } from "zod";
import { canonicalJsonStringify } from "../../canonical-json.js";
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
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../../data.js";
import type { CrmStore, PersistedStoreMutation } from "../../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";

export function validateProspectProviderRequestPersistence(store: CrmStore) {
  const hashPattern = /^[a-f0-9]{64}$/;
  const evidenceRefPattern = /^sha256:[a-f0-9]{64}$/;
  const encryptedResponsePattern =
    /^provider-response-v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
  const runs = new Map(
    store.prospectSearchRuns.map((item) => [item.id, item])
  );
  const shards = new Map(
    store.prospectRunShards.map((item) => [item.id, item])
  );
  const jobs = new Map(store.agentJobs.map((item) => [item.id, item]));
  const attempts = new Map(
    store.prospectExecutionAttempts.map((item) => [item.id, item])
  );
  const leases = new Map(
    store.prospectExecutionLeases.map((item) => [item.id, item])
  );
  const ledgersById = new Map<string, ProspectProviderRequestLedger>();
  const idempotencyScopes = new Set<string>();
  const logicalScopes = new Set<string>();
  const externalScopes = new Set<string>();

  for (const ledger of store.prospectProviderRequestLedgers) {
    const run = runs.get(ledger.runId);
    const shard = shards.get(ledger.shardId);
    const job = jobs.get(ledger.jobId);
    const attempt = attempts.get(ledger.originAttemptId);
    const lease = leases.get(ledger.leaseIdAtPrepare);
    const idempotencyScope = [
      ledger.teamId,
      ledger.ownerId,
      ledger.connectionId,
      ledger.endpointCode,
      ledger.idempotencyKey
    ].join("|");
    const logicalScope = [
      ledger.teamId,
      ledger.runId,
      ledger.shardId,
      ledger.checkpointNo,
      ledger.logicalRequestNo
    ].join("|");
    const externalScope = ledger.externalRequestId
      ? [
          ledger.teamId,
          ledger.providerCode,
          ledger.connectionId,
          ledger.endpointCode,
          ledger.externalRequestId
        ].join("|")
      : "";
    const responseHashes = [
      ledger.responseHash,
      ledger.rawResponseHash,
      ledger.normalizedResultHash,
      ledger.responseAccountingEvidenceHash
    ];
    const hasAllResponseHashes = responseHashes.every((item) =>
      hashPattern.test(item)
    );
    const hasAnyResponseHash = responseHashes.some(Boolean);
    const hasAnyResponseFact = Boolean(
      hasAnyResponseHash
      || ledger.encryptedResponseEnvelope
      || ledger.responseEvidenceRef
      || ledger.httpStatus !== null
      || ledger.providerOutcomeCode
      || ledger.responseReceivedAt
    );
    const hasAllResponseEvidence = Boolean(
      hasAllResponseHashes
      && ledger.externalRequestId
      && encryptedResponsePattern.test(ledger.encryptedResponseEnvelope)
      && evidenceRefPattern.test(ledger.responseEvidenceRef)
      && ledger.httpStatus !== null
      && ledger.providerOutcomeCode
      && ledger.responseReceivedAt
    );
    const expectedResponseHash = hasAllResponseHashes
      && ledger.externalRequestId
      && ledger.httpStatus !== null
      ? prospectProviderResponseHash({
          contractVersion: ledger.contractVersion,
          requestHash: ledger.requestHash,
          idempotencyKey: ledger.idempotencyKey,
          providerCode: ledger.providerCode,
          connectionId: ledger.connectionId,
          endpointCode: ledger.endpointCode,
          externalRequestId: ledger.externalRequestId,
          httpStatus: ledger.httpStatus,
          rawResponseHash: ledger.rawResponseHash,
          normalizedResultHash: ledger.normalizedResultHash,
          accountingEvidenceHash:
            ledger.responseAccountingEvidenceHash
        })
      : "";
    const hasDispatchConfirmation = Boolean(
      ledger.externalRequestId || ledger.dispatchConfirmationRef
    );
    const responseLeaseFactsValid =
      ledger.status !== "response_received"
      || (attempt?.status === "request_started"
        && ["released", "expired"].includes(lease?.status || "")
        && lease?.releaseReason === "RESPONSE_RECEIVED_PENDING_SETTLEMENT"
        && Boolean(lease?.releasedAt)
        && lease!.releasedAt >= ledger.responseReceivedAt)
      || (attempt?.status === "request_outcome_unknown"
        && ["released", "expired"].includes(lease?.status || "")
        && [
          "REQUEST_OUTCOME_UNKNOWN",
          "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
        ].includes(lease?.releaseReason || "")
        && Boolean(lease?.releasedAt)
        && lease!.releasedAt <= ledger.responseReceivedAt);
    const invalidStatusFacts =
      ledger.status === "prepared"
        ? ledger.dispatchStartedAt
          || ledger.dispatchConfirmedAt
          || hasDispatchConfirmation
          || ledger.responseReceivedAt
          || ledger.unknownAt
          || ledger.unknownReason
          || ledger.settledAt
          || ledger.cancelledLateAt
          || ledger.settlementKind
          || ledger.settlementHash
          || hasAnyResponseFact
        : ledger.status === "dispatch_started"
          ? !ledger.dispatchStartedAt
            || ledger.dispatchConfirmedAt
            || hasDispatchConfirmation
            || ledger.responseReceivedAt
            || ledger.unknownAt
            || ledger.unknownReason
            || ledger.settledAt
            || ledger.cancelledLateAt
            || ledger.settlementKind
            || ledger.settlementHash
            || hasAnyResponseFact
          : ledger.status === "dispatch_confirmed"
            ? !ledger.dispatchStartedAt
              || !ledger.dispatchConfirmedAt
              || !hasDispatchConfirmation
              || ledger.responseReceivedAt
              || ledger.unknownAt
              || ledger.unknownReason
              || ledger.settledAt
              || ledger.cancelledLateAt
              || ledger.settlementKind
              || ledger.settlementHash
              || hasAnyResponseFact
            : ledger.status === "response_received"
              ? !ledger.dispatchStartedAt
                || !ledger.dispatchConfirmedAt
                || !hasDispatchConfirmation
                || !ledger.responseReceivedAt
                || !hasAllResponseEvidence
                || ledger.settledAt
                || ledger.cancelledLateAt
                || ledger.settlementKind
                || ledger.settlementHash
              : ledger.status === "outcome_unknown"
                ? !ledger.dispatchStartedAt
                  || !ledger.unknownAt
                  || !ledger.unknownReason
                  || ledger.responseReceivedAt
                  || ledger.settledAt
                  || ledger.cancelledLateAt
                  || ledger.settlementKind
                  || ledger.settlementHash
                  || hasAnyResponseFact
                : ledger.status === "settled"
                  ? !ledger.settledAt
                    || !ledger.settlementKind
                    || !ledger.settlementHash
                    || ![
                      "success",
                      "failure",
                      "cancelled_before_dispatch"
                    ].includes(ledger.settlementKind)
                    || ledger.cancelledLateAt
                    || (ledger.settlementKind === "cancelled_before_dispatch"
                      ? Boolean(ledger.dispatchStartedAt)
                        || hasAnyResponseFact
                      : !ledger.responseReceivedAt
                        || !hasAllResponseEvidence)
                  : !ledger.dispatchStartedAt
                    || !ledger.cancelledLateAt
                    || ledger.settlementKind !== "cancelled_late"
                    || !ledger.settlementHash
                    || ledger.settledAt
                    || !hasAllResponseEvidence;
    if (ledgersById.has(ledger.id)
      || idempotencyScopes.has(idempotencyScope)
      || logicalScopes.has(logicalScope)
      || (externalScope && externalScopes.has(externalScope))
      || !run
      || !shard
      || !job
      || !attempt
      || !lease
      || ledger.teamId !== run.teamId
      || ledger.ownerId !== run.ownerId
      || shard.teamId !== ledger.teamId
      || shard.runId !== ledger.runId
      || shard.providerCode !== ledger.providerCode
      || job.teamId !== ledger.teamId
      || job.ownerId !== ledger.ownerId
      || attempt.teamId !== ledger.teamId
      || attempt.ownerId !== ledger.ownerId
      || attempt.runId !== ledger.runId
      || attempt.shardId !== ledger.shardId
      || attempt.jobId !== ledger.jobId
      || attempt.providerCode !== ledger.providerCode
      || attempt.checkpointNo !== ledger.checkpointNo
      || lease.teamId !== ledger.teamId
      || lease.ownerId !== ledger.ownerId
      || lease.runId !== ledger.runId
      || lease.shardId !== ledger.shardId
      || lease.jobId !== ledger.jobId
      || ledger.checkpointNo < 1
      || ledger.logicalRequestNo < 1
      || !ledger.providerCode
      || !ledger.connectionId
      || !ledger.connectionRevision
      || !ledger.endpointCode
      || !ledger.adapterVersion
      || !ledger.contractVersion
      || !ledger.requestSchemaVersion
      || !hashPattern.test(ledger.connectionConfigHash)
      || !hashPattern.test(ledger.idempotencyKey)
      || !hashPattern.test(ledger.requestHash)
      || (ledger.dispatchConfirmationRef
        && !evidenceRefPattern.test(ledger.dispatchConfirmationRef))
      || (ledger.settlementHash
        && !hashPattern.test(ledger.settlementHash))
      || (hasAnyResponseHash && !hasAllResponseHashes)
      || (hasAnyResponseFact
        && (!hasAllResponseEvidence
          || ledger.responseHash !== expectedResponseHash))
      || (ledger.httpStatus !== null
        && (!Number.isInteger(ledger.httpStatus)
          || ledger.httpStatus < 100
          || ledger.httpStatus > 599))
      || ledger.kernelEpochAtPrepare < 1
      || ledger.runEpochAtPrepare < 1
      || ledger.fenceTokenAtPrepare < 1
      || ledger.kernelEpochAtPrepare !== lease.kernelEpoch
      || ledger.runEpochAtPrepare !== lease.runEpoch
      || ledger.fenceTokenAtPrepare !== lease.fenceToken
      || !responseLeaseFactsValid
      || ledger.version < 1
      || !ledger.preparedAt
      || ledger.updatedAt < ledger.preparedAt
      || (ledger.dispatchStartedAt
        && ledger.dispatchStartedAt < ledger.preparedAt)
      || (ledger.dispatchConfirmedAt
        && (!ledger.dispatchStartedAt
          || ledger.dispatchConfirmedAt < ledger.dispatchStartedAt))
      || (ledger.responseReceivedAt
        && (!ledger.dispatchStartedAt
          || ledger.responseReceivedAt < ledger.dispatchStartedAt))
      || (ledger.unknownAt
        && (!ledger.dispatchStartedAt
          || ledger.unknownAt < ledger.dispatchStartedAt))
      || (ledger.settledAt && ledger.settledAt < ledger.preparedAt)
      || (ledger.cancelledLateAt
        && ledger.cancelledLateAt < ledger.dispatchStartedAt)
      || invalidStatusFacts) {
      throw new Error("Provider 请求账本身份、哈希、时间或状态无效");
    }
    ledgersById.set(ledger.id, ledger);
    idempotencyScopes.add(idempotencyScope);
    logicalScopes.add(logicalScope);
    if (externalScope) externalScopes.add(externalScope);
  }

  const bindingsByLedger =
    new Map<string, ProspectProviderRequestAttemptBinding[]>();
  const bindingIds = new Set<string>();
  const bindingScopes = new Set<string>();
  for (const binding of store.prospectProviderRequestAttemptBindings) {
    const ledger = ledgersById.get(binding.ledgerId);
    const attempt = attempts.get(binding.attemptId);
    const scope = [
      binding.teamId,
      binding.ledgerId,
      binding.attemptId
    ].join("|");
    if (bindingIds.has(binding.id)
      || bindingScopes.has(scope)
      || !ledger
      || !attempt
      || binding.teamId !== ledger.teamId
      || binding.ownerId !== ledger.ownerId
      || attempt.teamId !== ledger.teamId
      || attempt.ownerId !== ledger.ownerId
      || attempt.runId !== ledger.runId
      || attempt.shardId !== ledger.shardId
      || attempt.jobId !== ledger.jobId
      || attempt.providerCode !== ledger.providerCode
      || binding.bindingNo < 1) {
      throw new Error("Provider 请求尝试绑定引用或序号无效");
    }
    bindingIds.add(binding.id);
    bindingScopes.add(scope);
    const grouped = bindingsByLedger.get(binding.ledgerId) || [];
    grouped.push(binding);
    bindingsByLedger.set(binding.ledgerId, grouped);
  }
  for (const ledger of store.prospectProviderRequestLedgers) {
    const bindings = (bindingsByLedger.get(ledger.id) || [])
      .sort((left, right) => left.bindingNo - right.bindingNo);
    if (!bindings.length
      || bindings[0]?.attemptId !== ledger.originAttemptId
      || bindings.some((item, index) => item.bindingNo !== index + 1)) {
      throw new Error("Provider 请求账本缺少连续的执行尝试绑定");
    }
  }

  const dispatchesById =
    new Map<string, ProspectProviderRequestDispatch>();
  const dispatchesByLedger =
    new Map<string, ProspectProviderRequestDispatch[]>();
  const dispatchScopes = new Set<string>();
  for (const dispatch of store.prospectProviderRequestDispatches) {
    const ledger = ledgersById.get(dispatch.ledgerId);
    const attempt = attempts.get(dispatch.attemptId);
    const bindingScope = [
      dispatch.teamId,
      dispatch.ledgerId,
      dispatch.attemptId
    ].join("|");
    const dispatchScope = [
      dispatch.teamId,
      dispatch.ledgerId,
      dispatch.dispatchNo
    ].join("|");
    if (dispatchesById.has(dispatch.id)
      || dispatchScopes.has(dispatchScope)
      || !ledger
      || !attempt
      || !bindingScopes.has(bindingScope)
      || dispatch.teamId !== ledger.teamId
      || dispatch.ownerId !== ledger.ownerId
      || dispatch.runId !== ledger.runId
      || dispatch.shardId !== ledger.shardId
      || attempt.teamId !== ledger.teamId
      || dispatch.dispatchNo < 1
      || dispatch.idempotencyKey !== ledger.idempotencyKey
      || dispatch.requestHash !== ledger.requestHash
      || (dispatch.operation !== "dispatch"
        && dispatch.providerExecuted)
      || (dispatch.responseHash
        && !hashPattern.test(dispatch.responseHash))
      || !dispatch.startedAt
      || (dispatch.confirmedAt
        && dispatch.confirmedAt < dispatch.startedAt)
      || (dispatch.finishedAt
        && dispatch.finishedAt < dispatch.startedAt)
      || dispatch.version < 1
      || !hasValidProspectProviderDispatchStatusFacts(dispatch)) {
      throw new Error("Provider 请求派发记录引用、状态或证据无效");
    }
    dispatchesById.set(dispatch.id, dispatch);
    dispatchScopes.add(dispatchScope);
    const grouped = dispatchesByLedger.get(dispatch.ledgerId) || [];
    grouped.push(dispatch);
    dispatchesByLedger.set(dispatch.ledgerId, grouped);
  }
  for (const dispatches of dispatchesByLedger.values()) {
    dispatches.sort((left, right) => left.dispatchNo - right.dispatchNo);
    if (dispatches.some(
      (item, index) => item.dispatchNo !== index + 1
    )) {
      throw new Error("Provider 请求派发序号不连续");
    }
  }
  for (const ledger of store.prospectProviderRequestLedgers) {
    const dispatches = dispatchesByLedger.get(ledger.id) || [];
    const responseDispatch = dispatches.find(
      (item) => item.status === "response_received"
    );
    const responsePersisted = [
      "response_received",
      "settled",
      "cancelled_late"
    ].includes(ledger.status)
      && ledger.settlementKind !== "cancelled_before_dispatch";
    if (responsePersisted) {
      if (!responseDispatch
        || dispatches.filter(
          (item) => item.status === "response_received"
        ).length !== 1
        || responseDispatch.externalRequestId
          !== ledger.externalRequestId
        || responseDispatch.responseHash !== ledger.responseHash
        || responseDispatch.confirmedAt !== ledger.dispatchConfirmedAt
        || responseDispatch.finishedAt !== ledger.responseReceivedAt
        || ledger.dispatchConfirmationRef
          !== prospectProviderDispatchConfirmationRef({
            ledgerId: ledger.id,
            dispatchId: responseDispatch.id,
            externalRequestId: ledger.externalRequestId,
            responseHash: ledger.responseHash
          })
        || ledger.responseEvidenceRef
          !== prospectProviderResponseEvidenceRef({
            ledgerId: ledger.id,
            dispatchId: responseDispatch.id,
            requestHash: ledger.requestHash,
            idempotencyKey: ledger.idempotencyKey,
            externalRequestId: ledger.externalRequestId,
            responseHash: ledger.responseHash
          })) {
        throw new Error("Provider 响应账本与派发证据不一致");
      }
    } else if (responseDispatch) {
      throw new Error("Provider 派发响应状态缺少对应账本事实");
    }
  }

  const eventsByLedger = new Map<string, ProspectProviderRequestEvent[]>();
  const eventIds = new Set<string>();
  for (const event of store.prospectProviderRequestEvents) {
    const ledger = ledgersById.get(event.ledgerId);
    const attempt = attempts.get(event.attemptId);
    const dispatch = event.dispatchId
      ? dispatchesById.get(event.dispatchId)
      : null;
    if (eventIds.has(event.id)
      || !ledger
      || !attempt
      || event.teamId !== ledger.teamId
      || event.ownerId !== ledger.ownerId
      || attempt.teamId !== ledger.teamId
      || attempt.ownerId !== ledger.ownerId
      || attempt.runId !== ledger.runId
      || attempt.shardId !== ledger.shardId
      || (event.dispatchId
        && (!dispatch
          || dispatch.ledgerId !== ledger.id
          || dispatch.attemptId !== event.attemptId))
      || event.sequence < 1
      || event.eventType !== event.toStatus
      || !hashPattern.test(event.detailHash)) {
      throw new Error("Provider 请求状态事件引用或摘要无效");
    }
    if (event.eventType === "dispatch_confirmed") {
      if (!dispatch
        || event.createdAt !== ledger.dispatchConfirmedAt
        || event.detailHash !== sha256CanonicalJson({
          contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          requestHash: ledger.requestHash,
          externalRequestId: ledger.externalRequestId,
          confirmationRef: ledger.dispatchConfirmationRef,
          replayed: dispatch.replayed,
          status: "dispatch_confirmed"
        })) {
        throw new Error("Provider 派发确认事件摘要无效");
      }
    }
    if (event.eventType === "response_received") {
      if (!dispatch
        || event.createdAt !== ledger.responseReceivedAt
        || event.detailHash !== sha256CanonicalJson({
          contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          requestHash: ledger.requestHash,
          externalRequestId: ledger.externalRequestId,
          responseEvidenceRef: ledger.responseEvidenceRef,
          responseHash: ledger.responseHash,
          rawResponseHash: ledger.rawResponseHash,
          normalizedResultHash: ledger.normalizedResultHash,
          accountingEvidenceHash:
            ledger.responseAccountingEvidenceHash,
          httpStatus: ledger.httpStatus,
          providerOutcomeCode: ledger.providerOutcomeCode,
          status: "response_received"
        })) {
        throw new Error("Provider 响应接收事件摘要无效");
      }
    }
    eventIds.add(event.id);
    const grouped = eventsByLedger.get(event.ledgerId) || [];
    grouped.push(event);
    eventsByLedger.set(event.ledgerId, grouped);
  }
  for (const ledger of store.prospectProviderRequestLedgers) {
    const events = (eventsByLedger.get(ledger.id) || [])
      .sort((left, right) => left.sequence - right.sequence);
    if (events.length !== ledger.version
      || events[0]?.sequence !== 1
      || events[0]?.fromStatus !== ""
      || events[0]?.toStatus !== "prepared"
      || events[0]?.eventType !== "prepared"
      || events[0]?.attemptId !== ledger.originAttemptId
      || events.some((event, index) =>
        event.sequence !== index + 1
        || (index > 0
          && (event.fromStatus !== events[index - 1]?.toStatus
            || !isProspectProviderRequestTransitionAllowed(
              event.fromStatus as ProspectProviderRequestLedger["status"],
              event.toStatus
            )))
      )
      || events.at(-1)?.toStatus !== ledger.status
      || events.at(-1)?.createdAt !== ledger.updatedAt) {
      throw new Error("Provider 请求账本版本与状态事件链不一致");
    }
  }

  const accountingByLedger =
    new Map<string, ProspectProviderRequestAccountingEvidence[]>();
  const accountingIds = new Set<string>();
  for (const evidence of store.prospectProviderRequestAccountingEvidence) {
    const ledger = ledgersById.get(evidence.ledgerId);
    if (accountingIds.has(evidence.id)
      || !ledger
      || evidence.teamId !== ledger.teamId
      || evidence.ownerId !== ledger.ownerId
      || evidence.sequence < 1
      || !evidenceRefPattern.test(evidence.evidenceRef)
      || !hashPattern.test(evidence.evidenceHash)
      || !evidence.createdAt
      || (evidence.costAmount !== null
        && (!Number.isFinite(evidence.costAmount)
          || evidence.costAmount < 0
          || !/^[A-Z]{3}$/.test(evidence.currency)))
      || (evidence.costAmount === null && evidence.currency)
      || (evidence.provenance === "unknown"
        && evidence.costAmount !== null)
      || (evidence.provenance === "estimated"
        ? !evidence.estimationMethodVersion
        : Boolean(evidence.estimationMethodVersion))) {
      throw new Error("Provider 请求用量或成本证据无效");
    }
    if (evidence.usageJson) {
      try {
        const usage = JSON.parse(evidence.usageJson);
        if (!usage
          || Array.isArray(usage)
          || typeof usage !== "object"
          || hasForbiddenExecutionFactKey(usage)) {
          throw new Error("invalid usage");
        }
      } catch {
        throw new Error("Provider 请求用量证据不是安全 JSON");
      }
    }
    accountingIds.add(evidence.id);
    const grouped = accountingByLedger.get(evidence.ledgerId) || [];
    grouped.push(evidence);
    accountingByLedger.set(evidence.ledgerId, grouped);
  }
  for (const evidence of accountingByLedger.values()) {
    evidence.sort((left, right) => left.sequence - right.sequence);
    if (evidence.some((item, index) => item.sequence !== index + 1)) {
      throw new Error("Provider 请求成本证据序号不连续");
    }
  }
  for (const ledger of store.prospectProviderRequestLedgers) {
    const accounting =
      accountingByLedger.get(ledger.id) || [];
    const responseDispatches =
      (dispatchesByLedger.get(ledger.id) || []).filter(
        (item) => item.status === "response_received"
      );
    const responseDispatch = responseDispatches[0];
    const responseAttempt = responseDispatch
      ? attempts.get(responseDispatch.attemptId)
      : null;
    const responsePages = responseAttempt
      ? store.prospectExecutionPages.filter((item) =>
          item.attemptId === responseAttempt.id
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.runId === ledger.runId
          && item.shardId === ledger.shardId
          && item.jobId === ledger.jobId
        )
      : [];
    const events = eventsByLedger.get(ledger.id) || [];
    const settlementEvent = events.at(-1);

    if (ledger.settlementKind === "cancelled_before_dispatch") {
      const expectedSettlementHash = sha256CanonicalJson({
        contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
        ledgerId: ledger.id,
        requestHash: ledger.requestHash,
        settlementKind: "cancelled_before_dispatch",
        settledAt: ledger.settledAt
      });
      if (ledger.status !== "settled"
        || accounting.length
        || responseDispatches.length
        || ledger.settlementHash !== expectedSettlementHash
        || settlementEvent?.eventType !== "settled"
        || settlementEvent.fromStatus !== "prepared"
        || settlementEvent.dispatchId
        || settlementEvent.detailHash !== expectedSettlementHash
        || settlementEvent.createdAt !== ledger.settledAt) {
        throw new Error("Provider 请求发出前取消结算事实无效");
      }
      continue;
    }

    const hasResponseSettlement =
      (ledger.status === "settled"
        && (ledger.settlementKind === "success"
          || ledger.settlementKind === "failure"))
      || (ledger.status === "cancelled_late"
        && ledger.settlementKind === "cancelled_late");
    if (!hasResponseSettlement) {
      if (accounting.length) {
        throw new Error("Provider 响应结算前不允许写入成本证据");
      }
      if (ledger.status === "response_received") {
        if (responseDispatches.length !== 1
          || !responseAttempt
          || !["request_started", "request_outcome_unknown"].includes(
            responseAttempt.status
          )
          || responseAttempt.responseHash
          || responseAttempt.usageJson
          || responseAttempt.costKind !== "unknown"
          || responseAttempt.costAmount !== null
          || responseAttempt.currency
          || responsePages.length) {
          throw new Error("Provider 待结算响应已混入最终执行事实");
        }
      }
      continue;
    }
    if (ledger.settlementKind !== "success"
      && ledger.settlementKind !== "failure"
      && ledger.settlementKind !== "cancelled_late") {
      throw new Error("Provider 响应结算类型无效");
    }
    const settlementKind = ledger.settlementKind;

    const evidence = accounting[0];
    const page = responsePages[0];
    const settlementAt = ledger.status === "cancelled_late"
      ? ledger.cancelledLateAt
      : ledger.settledAt;
    const expectedAttemptStatus = settlementKind === "success"
      ? "succeeded"
      : settlementKind === "failure"
        ? "failed"
        : "cancelled_late";
    const expectedPageCount =
      settlementKind === "success" ? 1 : 0;
    if (responseDispatches.length !== 1
      || !responseDispatch
      || !responseAttempt
      || accounting.length !== 1
      || !evidence
      || responsePages.length !== expectedPageCount
      || responseAttempt.status !== expectedAttemptStatus
      || responseAttempt.responseHash !== ledger.responseHash
      || responseAttempt.finishedAt !== settlementAt
      || !responseAttempt.usageJson
      || evidence.sequence !== 1
      || evidence.createdAt !== settlementAt
      || evidence.usageJson !== responseAttempt.usageJson
      || evidence.costAmount !== responseAttempt.costAmount
      || evidence.currency !== responseAttempt.currency
      || (settlementKind === "success"
        && (responseAttempt.errorCode
          || responseAttempt.errorMessage
          || responseAttempt.retryable
          || responseAttempt.retryAfterAt))
      || (settlementKind === "failure"
        && (!responseAttempt.errorCode || !responseAttempt.errorMessage))
      || (settlementKind === "cancelled_late"
        && (!responseAttempt.errorCode
          || !responseAttempt.errorMessage
          || responseAttempt.retryable
          || responseAttempt.retryAfterAt))) {
      throw new Error("Provider 响应结算与 Attempt、成本或 Page 不一致");
    }

    let usage: unknown;
    try {
      usage = JSON.parse(evidence.usageJson);
    } catch {
      throw new Error("Provider 响应结算成本用量不是有效 JSON");
    }
    const expectedProvenance = responseAttempt.costKind === "actual"
      ? "provider_reported"
      : responseAttempt.costKind;
    const expectedEstimationVersion =
      responseAttempt.costKind === "estimated"
        ? "fake-provider-estimate-v1"
        : "";
    const expectedEvidenceHash = prospectProviderAccountingEvidenceHash({
      usage,
      cost: {
        kind: responseAttempt.costKind,
        amount: responseAttempt.costAmount,
        currency: responseAttempt.currency
      }
    });
    const expectedEvidenceRef = prospectProviderAccountingEvidenceRef({
      ledgerId: ledger.id,
      responseHash: ledger.responseHash,
      accountingEvidenceHash: expectedEvidenceHash
    });
    if (canonicalJsonStringify(usage) !== evidence.usageJson
      || evidence.provenance !== expectedProvenance
      || evidence.estimationMethodVersion !== expectedEstimationVersion
      || evidence.evidenceHash !== expectedEvidenceHash
      || evidence.evidenceHash
        !== ledger.responseAccountingEvidenceHash
      || evidence.evidenceRef !== expectedEvidenceRef) {
      throw new Error("Provider 响应结算成本证据来源、摘要或引用无效");
    }

    const expectedSettlementHash = prospectProviderSettlementHash({
      contractVersion: ledger.contractVersion,
      teamId: ledger.teamId,
      ownerId: ledger.ownerId,
      runId: ledger.runId,
      ledgerId: ledger.id,
      requestHash: ledger.requestHash,
      idempotencyKey: ledger.idempotencyKey,
      externalRequestId: ledger.externalRequestId,
      responseHash: ledger.responseHash,
      dispatchId: responseDispatch.id,
      attemptId: responseAttempt.id,
      settlementKind,
      settlementAt,
      attempt: responseAttempt,
      accountingEvidence: evidence,
      page: page || null
    });
    if (ledger.settlementHash !== expectedSettlementHash
      || settlementEvent?.eventType !== ledger.status
      || settlementEvent.fromStatus !== "response_received"
      || settlementEvent.dispatchId !== responseDispatch.id
      || settlementEvent.attemptId !== responseAttempt.id
      || settlementEvent.detailHash !== expectedSettlementHash
      || settlementEvent.createdAt !== settlementAt) {
      throw new Error("Provider 响应结算事件或不可变摘要无效");
    }
  }
}

export function hasForbiddenExecutionFactKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const forbidden =
    /(authorization|credential|api.?key|secret|header|cookie|candidate|customer|lead|opportunit|raw.?response|raw.?payload)/i;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, nested]) =>
      forbidden.test(key)
      || (typeof nested === "object"
        && hasForbiddenExecutionFactKey(nested))
  );
}

export function validateFormalCampaignNamespace(store: CrmStore) {
  const ambiguous = store.agentJobs.some((item) =>
    item.aggregateType === "prospect_campaign_ref_compat_v1"
    && item.aggregateId.startsWith("pc_")
  ) || store.marketTradeObservations.some((item) =>
    item.campaignId.startsWith("pc_")
  ) || store.marketOpportunityBatches.some((item) =>
    item.campaignId.startsWith("pc_")
  ) || store.marketOpportunitySnapshots.some((item) =>
    item.campaignId.startsWith("pc_")
  ) || store.marketOpportunityCalculationEvents.some((item) =>
    item.campaignId.startsWith("pc_")
  );
  if (ambiguous) {
    throw new Error("检测到 pc_ 正式命名空间中的旧兼容市场数据，请先完成人工迁移");
  }
}

function parseMarketOpportunityPersistence<T>(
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

export async function loadMarketOpportunityBatches(
  pool: MysqlQuerySource
): Promise<MarketOpportunityBatch[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM market_opportunity_batches ORDER BY created_at DESC"
  )).map((row) => parseMarketOpportunityPersistence(
    marketOpportunityBatchPersistenceSchema,
    {
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    providerId: row.provider_id,
    datasetFingerprint: row.dataset_fingerprint,
    policyVersion: row.policy_version,
    status: row.status,
    emptyReason: row.empty_reason || "",
    candidateCount: Number(row.candidate_count),
    readyCount: Number(row.ready_count),
    comparisonPeriods: mysqlJson(row.comparison_periods_json),
    firstTriggerJobId: row.first_trigger_job_id,
    observationCutoffAt: row.observation_cutoff_at
      ? mysqlIsoDate(row.observation_cutoff_at)
      : null,
      createdAt: mysqlIsoDate(row.created_at)
    },
    "市场机会事实批次"
  ));
}

export async function loadMarketOpportunitySnapshots(
  pool: MysqlQuerySource
): Promise<MarketOpportunitySnapshot[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM market_opportunity_snapshots ORDER BY created_at DESC, id DESC"
  )).map((row) => parseMarketOpportunityPersistence(
    marketOpportunitySnapshotPersistenceSchema,
    {
    id: row.id,
    batchId: row.batch_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    providerId: row.provider_id,
    reporterCountry: row.reporter_country,
    reporterCode: row.reporter_code || "",
    classification: row.classification,
    commodityCode: row.commodity_code,
    commodityDescription: row.commodity_description || "",
    comparisonPeriod: row.comparison_period || "",
    snapshotStatus: row.snapshot_status,
    insufficiencyReasons: mysqlJson(row.insufficiency_reasons_json),
    metrics: mysqlJson(row.metrics_json),
    marketScore: row.market_score === null ? null : Number(row.market_score),
    growthScore: row.growth_score === null ? null : Number(row.growth_score),
    chinaSupplyScore: row.china_supply_score === null ? null : Number(row.china_supply_score),
      createdAt: mysqlIsoDate(row.created_at)
    },
    "市场机会事实快照"
  ));
}

export async function loadMarketOpportunityCalculationEvents(
  pool: MysqlQuerySource
): Promise<MarketOpportunityCalculationEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM market_opportunity_calculation_events ORDER BY sequence_no DESC"
  )).map((row) => parseMarketOpportunityPersistence(
    marketOpportunityCalculationPersistenceSchema,
    {
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    triggerJobId: row.trigger_job_id,
    batchId: row.batch_id,
    datasetFingerprint: row.dataset_fingerprint,
    policyVersion: row.policy_version,
    outcome: row.outcome,
    reusedBatch: Boolean(row.reused_batch),
    sequence: Number(row.sequence_no),
      calculatedAt: mysqlIsoDate(row.calculated_at)
    },
    "市场机会计算事件"
  ));
}

export function validateMarketOpportunityPersistence(store: CrmStore) {
  for (const batch of store.marketOpportunityBatches) {
    marketOpportunityBatchPersistenceSchema.parse(batch);
  }
  for (const snapshot of store.marketOpportunitySnapshots) {
    marketOpportunitySnapshotPersistenceSchema.parse(snapshot);
  }
  for (const event of store.marketOpportunityCalculationEvents) {
    marketOpportunityCalculationPersistenceSchema.parse(event);
  }

  const batches = new Map(store.marketOpportunityBatches.map((item) => [item.id, item]));
  const jobs = new Map(store.agentJobs.map((item) => [item.id, item]));
  const snapshotsByBatch = new Map<string, MarketOpportunitySnapshot[]>();
  const eventsByBatch = new Map<string, MarketOpportunityCalculationEvent[]>();
  const eventSequences = new Set<number>();

  for (const snapshot of store.marketOpportunitySnapshots) {
    const batch = batches.get(snapshot.batchId);
    if (!batch
      || batch.teamId !== snapshot.teamId
      || batch.ownerId !== snapshot.ownerId
      || batch.campaignId !== snapshot.campaignId
      || batch.providerId !== snapshot.providerId
      || snapshot.marketScore !== null
      || snapshot.growthScore !== null
      || snapshot.chinaSupplyScore !== null) {
      throw new Error("市场机会事实快照持久化校验失败");
    }
    const series = snapshot.metrics.reportedImportValueSeries;
    const periods = series.map((item) => Number(item.period));
    const validReadySeries = series.length === 3
      && snapshot.metrics.yoyChanges.length === 2
      && periods.every(Number.isInteger)
      && periods[1] === periods[0]! + 1
      && periods[2] === periods[1]! + 1
      && String(periods[2]) === snapshot.comparisonPeriod
      && series.every((point) =>
        point.evidence.providerId === snapshot.providerId
        && point.evidence.reporterCode === snapshot.reporterCode
        && point.evidence.partnerCode === "0"
        && point.evidence.classification === snapshot.classification
        && point.evidence.commodityCode === snapshot.commodityCode
      );
    if ((snapshot.snapshotStatus === "metrics_ready"
      && (!validReadySeries || snapshot.insufficiencyReasons.length))
      || (snapshot.snapshotStatus === "insufficient_data" && validReadySeries)) {
      throw new Error("市场机会事实快照指标结构校验失败");
    }
    if (snapshot.metrics.chinaMainlandEvidence
      && (snapshot.metrics.chinaMainlandEvidence.reporterCode !== snapshot.reporterCode
        || snapshot.metrics.chinaMainlandEvidence.partnerCode !== "156"
        || snapshot.metrics.chinaMainlandEvidence.classification !== snapshot.classification
        || snapshot.metrics.chinaMainlandEvidence.commodityCode !== snapshot.commodityCode)) {
      throw new Error("市场机会中国大陆份额证据校验失败");
    }
    const grouped = snapshotsByBatch.get(snapshot.batchId) || [];
    grouped.push(snapshot);
    snapshotsByBatch.set(snapshot.batchId, grouped);
  }

  for (const event of store.marketOpportunityCalculationEvents) {
    const batch = batches.get(event.batchId);
    const job = jobs.get(event.triggerJobId);
    if (!batch
      || !job
      || job.teamId !== event.teamId
      || job.ownerId !== event.ownerId
      || job.jobType !== "prospect.market_analysis"
      || job.aggregateId !== event.campaignId
      || batch.teamId !== event.teamId
      || batch.ownerId !== event.ownerId
      || batch.campaignId !== event.campaignId
      || batch.datasetFingerprint !== event.datasetFingerprint
      || batch.policyVersion !== event.policyVersion
      || batch.status !== event.outcome
      || eventSequences.has(event.sequence)) {
      throw new Error("市场机会计算事件持久化校验失败");
    }
    eventSequences.add(event.sequence);
    const grouped = eventsByBatch.get(event.batchId) || [];
    grouped.push(event);
    eventsByBatch.set(event.batchId, grouped);
  }

  for (const batch of store.marketOpportunityBatches) {
    const snapshots = snapshotsByBatch.get(batch.id) || [];
    const events = eventsByBatch.get(batch.id) || [];
    const firstJob = jobs.get(batch.firstTriggerJobId);
    const readyCount = snapshots.filter(
      (item) => item.snapshotStatus === "metrics_ready"
    ).length;
    const expectedStatus = snapshots.length > 0 && readyCount === snapshots.length
      ? "metrics_ready"
      : readyCount > 0
        ? "partial"
        : "insufficient_data";
    if (!firstJob
      || firstJob.teamId !== batch.teamId
      || firstJob.ownerId !== batch.ownerId
      || firstJob.jobType !== "prospect.market_analysis"
      || firstJob.aggregateId !== batch.campaignId
      || !events.some((event) => event.triggerJobId === batch.firstTriggerJobId)
      || snapshots.length !== batch.candidateCount
      || readyCount !== batch.readyCount
      || expectedStatus !== batch.status
      || (batch.candidateCount === 0 && batch.emptyReason !== "no_eligible_observations")
      || (batch.candidateCount > 0 && !batch.observationCutoffAt)) {
      throw new Error("市场机会事实批次持久化校验失败");
    }
  }
}
