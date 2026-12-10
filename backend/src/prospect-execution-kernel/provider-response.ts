// kernel 方法实现（第 3/5 组）：provider 响应的校验、持久化、raw facts 与结算。
// 方法体逐字搬自拆分前的 prospect-execution-kernel.ts（r99），只把「类方法」改成
// 「首参 this: ProspectExecutionKernel 的独立函数」，由 kernel.ts 的同名方法一行转发，调用点零改动。
import type { ProspectExecutionKernel } from "./kernel.js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import {
  PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
} from "../agent-jobs.js";
import { canonicalJsonStringify } from "../canonical-json.js";
import {
  PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
  prospectProviderAccountingEvidenceHash,
  prospectProviderAccountingEvidenceRef,
  prospectProviderDispatchConfirmationRef,
  prospectProviderRequestHash,
  prospectProviderRequestIdempotencyKey,
  prospectProviderResponseComponentHashes,
  prospectProviderResponseEvidenceRef,
  prospectProviderResponseHash,
  prospectProviderSettlementHash,
  sha256CanonicalJson
} from "../prospect-provider-request-ledger.js";
import {
  PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
  ProspectSourceRawError,
  appendProspectSourceRawBatch,
  normalizeProspectProviderSourceRecords,
  prospectProviderRawArtifactHash
} from "../prospect-source-raw.js";
import type {
  FakeProspectProviderDispatchRequest,
  FakeProspectProviderFailure,
  FakeProspectProviderRequest,
  FakeProspectProviderResponse,
  FakeProspectProviderSuccess
} from "../prospect-fake-provider.js";
import type {
  AppendProspectSourceRawBatchResult,
  ProspectProviderRawPolicy,
  ProspectProviderSourceRecordInput
} from "../prospect-source-raw.js";
import type {
  AgentJob,
  ProspectExecutionAttempt,
  ProspectExecutionCheckpoint,
  ProspectExecutionEvent,
  ProspectExecutionLease,
  ProspectExecutionPage,
  ProspectProviderRequestAccountingEvidence,
  ProspectProviderRequestAttemptBinding,
  ProspectProviderRequestDispatch,
  ProspectProviderRequestEvent,
  ProspectProviderRequestLedger,
  ProspectRunEvent,
  ProspectRunShard,
  ProspectSearchRun,
  ProspectStrategySourcePosition
} from "../types.js";
import { appendExecutionEvent, detailHash, latestIso, persistMutation, plusMilliseconds, restore, safeProviderOutcomeCode, snapshot, validIso, validateProviderResponseStep } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";
import type { DispatchPreparedProviderRequestResponseReceived, SettlePersistedProviderResponseResult } from "./types.js";

export async function persistPreparedProviderResponseImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
    response: FakeProspectProviderResponse;
    now?: string;
  }): Promise<DispatchPreparedProviderRequestResponseReceived> {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const lease = this.store.prospectExecutionLeases.find((item) =>
        item.id === input.leaseId
        && this.isRunAllowed(item.runId)
      );
      if (!lease) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_LEASE_NOT_ACTIVE",
          "执行租约不存在、已失效或不在白名单内"
        );
      }
      this.assertClaimToken(lease, input.claimToken);
      const attempt = this.store.prospectExecutionAttempts.find((item) =>
        item.leaseId === lease.id
        && item.teamId === lease.teamId
        && item.ownerId === lease.ownerId
        && item.runId === lease.runId
        && item.shardId === lease.shardId
        && item.jobId === lease.jobId
      );
      const ledger = this.store.prospectProviderRequestLedgers.find((item) =>
        item.id === input.ledgerId
        && item.teamId === lease.teamId
        && item.ownerId === lease.ownerId
        && item.runId === lease.runId
        && item.shardId === lease.shardId
        && item.jobId === lease.jobId
        && item.leaseIdAtPrepare === lease.id
      );
      const dispatch = attempt && ledger
        ? this.store.prospectProviderRequestDispatches.find((item) =>
            item.ledgerId === ledger.id
            && item.teamId === ledger.teamId
            && item.ownerId === ledger.ownerId
            && item.runId === ledger.runId
            && item.shardId === ledger.shardId
            && item.attemptId === attempt.id
          )
        : null;
      if (!attempt || !ledger || !dispatch
        || dispatch.requestHash !== ledger.requestHash
        || dispatch.idempotencyKey !== ledger.idempotencyKey) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_RESPONSE_SCOPE_INVALID",
          "Provider 响应与租约、账本、尝试或派发作用域不一致"
        );
      }
      const dispatchRequest: FakeProspectProviderDispatchRequest = {
        teamId: ledger.teamId,
        ownerId: ledger.ownerId,
        runId: ledger.runId,
        shardId: ledger.shardId,
        providerCode: ledger.providerCode,
        connectionId: ledger.connectionId,
        endpointCode: ledger.endpointCode,
        adapterVersion: ledger.adapterVersion,
        contractVersion: ledger.contractVersion,
        requestHash: ledger.requestHash,
        idempotencyKey: ledger.idempotencyKey
      };
      const facts = this.providerResponseFacts(
        dispatchRequest,
        input.response
      );
      if (ledger.status === "response_received") {
        const persisted = this.persistedProviderResponse(input);
        if (!persisted
          || persisted.response.responseHash !== facts.responseHash) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_RESPONSE_CONFLICT",
            "同一 Provider 请求不能绑定不同响应"
          );
        }
        return {
          value: persisted,
          rollback: () => restore(this.store, before)
        };
      }
      const activeResponseScope = lease.status === "active"
        && attempt.status === "request_started"
        && ["dispatch_started", "dispatch_confirmed"].includes(ledger.status)
        && ["started", "confirmed"].includes(dispatch.status);
      const recoveredUnknownResponseScope =
        ["released", "expired"].includes(lease.status)
        && attempt.status === "request_outcome_unknown"
        && ledger.status === "outcome_unknown"
        && dispatch.status === "outcome_unknown"
        && [
          "REQUEST_OUTCOME_UNKNOWN",
          "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
        ].includes(lease.releaseReason);
      if ((!activeResponseScope && !recoveredUnknownResponseScope)
        || !lease.requestStartedAt
        || validIso(now) < validIso(dispatch.startedAt)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_RESPONSE_SCOPE_INVALID",
          "Provider 响应到达时执行状态已经失效或时间发生回退"
        );
      }
      const confirmationRef = prospectProviderDispatchConfirmationRef({
        ledgerId: ledger.id,
        dispatchId: dispatch.id,
        externalRequestId: input.response.externalRequestId,
        responseHash: facts.responseHash
      });
      const responseObservationFloor = latestIso(
        now,
        dispatch.startedAt,
        dispatch.finishedAt,
        ledger.updatedAt,
        ledger.unknownAt,
        lease.releasedAt
      );
      const needsDispatchConfirmation = !ledger.dispatchConfirmedAt;
      const confirmationAt = ledger.dispatchConfirmedAt
        || (ledger.status === "outcome_unknown"
          ? plusMilliseconds(responseObservationFloor, 1)
          : responseObservationFloor);
      const responseReceivedAt = plusMilliseconds(
        latestIso(responseObservationFloor, confirmationAt),
        1
      );
      if (needsDispatchConfirmation) {
        const previousStatus = ledger.status;
        ledger.status = "dispatch_confirmed";
        ledger.externalRequestId = input.response.externalRequestId;
        ledger.dispatchConfirmationRef = confirmationRef;
        ledger.dispatchConfirmedAt = confirmationAt;
        ledger.updatedAt = confirmationAt;
        ledger.version += 1;
        const confirmationDetail = {
          contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          requestHash: ledger.requestHash,
          externalRequestId: input.response.externalRequestId,
          confirmationRef,
          replayed: input.response.replayed,
          status: ledger.status
        };
        this.store.prospectProviderRequestEvents.push({
          id: `ppre_${randomUUID()}`,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          attemptId: dispatch.attemptId,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          sequence: ledger.version,
          eventType: "dispatch_confirmed",
          fromStatus: previousStatus,
          toStatus: ledger.status,
          detailHash: sha256CanonicalJson(confirmationDetail),
          createdAt: confirmationAt
        });
      } else if (ledger.externalRequestId
          !== input.response.externalRequestId
        || ledger.dispatchConfirmationRef !== confirmationRef
        || dispatch.externalRequestId
          !== input.response.externalRequestId) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_RESPONSE_CONFLICT",
          "Provider 响应与已确认派发事实不一致"
        );
      }

      dispatch.status = "response_received";
      dispatch.replayed = input.response.replayed;
      dispatch.providerExecuted =
        dispatch.operation === "dispatch" && !input.response.replayed;
      dispatch.externalRequestId = input.response.externalRequestId;
      dispatch.responseHash = facts.responseHash;
      dispatch.errorCode = "";
      dispatch.confirmedAt = dispatch.confirmedAt || confirmationAt;
      dispatch.finishedAt = responseReceivedAt;
      dispatch.version += 1;

      const previousStatus = ledger.status;
      ledger.status = "response_received";
      ledger.externalRequestId = input.response.externalRequestId;
      ledger.dispatchConfirmationRef = confirmationRef;
      ledger.responseHash = facts.responseHash;
      ledger.rawResponseHash = facts.rawResponseHash;
      ledger.normalizedResultHash = facts.normalizedResultHash;
      ledger.responseAccountingEvidenceHash =
        facts.accountingEvidenceHash;
      ledger.httpStatus = input.response.httpStatus;
      ledger.providerOutcomeCode = facts.providerOutcomeCode;
      ledger.errorCode = "";
      ledger.responseReceivedAt = responseReceivedAt;
      ledger.updatedAt = responseReceivedAt;
      ledger.version += 1;
      ledger.responseEvidenceRef = prospectProviderResponseEvidenceRef({
        ledgerId: ledger.id,
        dispatchId: dispatch.id,
        requestHash: ledger.requestHash,
        idempotencyKey: ledger.idempotencyKey,
        externalRequestId: ledger.externalRequestId,
        responseHash: ledger.responseHash
      });
      ledger.encryptedResponseEnvelope =
        this.encryptProviderResponseEnvelope(ledger, dispatch, {
          step: structuredClone(input.response.step),
          externalRequestId: ledger.externalRequestId,
          httpStatus: ledger.httpStatus,
          rawResponseHash: ledger.rawResponseHash,
          normalizedResultHash: ledger.normalizedResultHash,
          accountingEvidenceHash:
            ledger.responseAccountingEvidenceHash,
          responseHash: ledger.responseHash,
          providerOutcomeCode: ledger.providerOutcomeCode
        });
      const responseDetail = {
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
        status: ledger.status
      };
      this.store.prospectProviderRequestEvents.push({
        id: `ppre_${randomUUID()}`,
        ledgerId: ledger.id,
        dispatchId: dispatch.id,
        attemptId: dispatch.attemptId,
        teamId: ledger.teamId,
        ownerId: ledger.ownerId,
        sequence: ledger.version,
        eventType: "response_received",
        fromStatus: previousStatus,
        toStatus: ledger.status,
        detailHash: sha256CanonicalJson(responseDetail),
        createdAt: responseReceivedAt
      });
      if (lease.status === "active") {
        this.releaseLease(
          lease,
          responseReceivedAt,
          "RESPONSE_RECEIVED_PENDING_SETTLEMENT"
        );
      }
      return {
        value: {
          kind: "response_received",
          ledger: structuredClone(ledger),
          dispatch: structuredClone(dispatch),
          response: structuredClone(input.response)
        },
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function settlePersistedProviderResponseImpl(this: ProspectExecutionKernel, input: {
    teamId: string;
    ownerId: string;
    runId: string;
    ledgerId: string;
    expectedResponseHash: string;
    now?: string;
  }): Promise<SettlePersistedProviderResponseResult> {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<SettlePersistedProviderResponseResult>(
      this.store,
      () => {
        const before = snapshot(this.store);
        const run = this.store.prospectSearchRuns.find((item) =>
          item.id === input.runId
          && item.teamId === input.teamId
          && item.ownerId === input.ownerId
          && this.isRunAllowed(item.id)
        );
        const ledger = run
          ? this.store.prospectProviderRequestLedgers.find((item) =>
              item.id === input.ledgerId
              && item.teamId === input.teamId
              && item.ownerId === input.ownerId
              && item.runId === input.runId
            )
          : null;
        if (!run || !ledger) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID",
            "Provider 响应结算不在当前团队、业务员或运行作用域内"
          );
        }
        if (!/^[a-f0-9]{64}$/.test(input.expectedResponseHash)
          || ledger.responseHash !== input.expectedResponseHash) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
            "Provider 响应结算摘要与持久化响应不一致"
          );
        }
        const shard = this.store.prospectRunShards.find((item) =>
          item.id === ledger.shardId
          && item.teamId === ledger.teamId
          && item.runId === ledger.runId
          && item.providerCode === ledger.providerCode
        );
        const job = this.store.agentJobs.find((item) =>
          item.id === ledger.jobId
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.jobType === PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
        );
        const checkpoint =
          this.store.prospectExecutionCheckpoints.find((item) =>
            item.teamId === ledger.teamId
            && item.ownerId === ledger.ownerId
            && item.runId === ledger.runId
            && item.shardId === ledger.shardId
            && item.jobId === ledger.jobId
          );
        const responseDispatches =
          this.store.prospectProviderRequestDispatches.filter((item) =>
            item.ledgerId === ledger.id
            && item.teamId === ledger.teamId
            && item.ownerId === ledger.ownerId
            && item.runId === ledger.runId
            && item.shardId === ledger.shardId
            && item.status === "response_received"
          );
        const dispatch = responseDispatches.length === 1
          ? responseDispatches[0]
          : null;
        const attempt = dispatch
          ? this.store.prospectExecutionAttempts.find((item) =>
              item.id === dispatch.attemptId
              && item.teamId === ledger.teamId
              && item.ownerId === ledger.ownerId
              && item.runId === ledger.runId
              && item.shardId === ledger.shardId
              && item.jobId === ledger.jobId
              && item.providerCode === ledger.providerCode
            )
          : null;
        const lease = attempt
          ? this.store.prospectExecutionLeases.find((item) =>
              item.id === attempt.leaseId
              && item.id === ledger.leaseIdAtPrepare
              && item.teamId === ledger.teamId
              && item.ownerId === ledger.ownerId
              && item.runId === ledger.runId
              && item.shardId === ledger.shardId
              && item.jobId === ledger.jobId
            )
          : null;
        const binding = attempt
          ? this.store.prospectProviderRequestAttemptBindings.find((item) =>
              item.ledgerId === ledger.id
              && item.attemptId === attempt.id
              && item.teamId === ledger.teamId
              && item.ownerId === ledger.ownerId
            )
          : null;
        const terminalLeaseReason = lease
          && [
            "RESPONSE_RECEIVED_PENDING_SETTLEMENT",
            "REQUEST_OUTCOME_UNKNOWN",
            "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
          ].includes(lease.releaseReason);
        if (!shard
          || !job
          || !checkpoint
          || !dispatch
          || !attempt
          || !lease
          || !binding
          || dispatch.requestHash !== ledger.requestHash
          || dispatch.idempotencyKey !== ledger.idempotencyKey
          || dispatch.externalRequestId !== ledger.externalRequestId
          || dispatch.responseHash !== ledger.responseHash
          || !["released", "expired"].includes(lease.status)
          || !terminalLeaseReason
          || validIso(now) < validIso(ledger.responseReceivedAt)) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID",
            "Provider 响应结算引用的运行、派发、尝试或终态租约不一致"
          );
        }
        const response = this.verifiedProviderResponse(ledger, dispatch);
        const requestEnvelope = this.decryptProviderRequestEnvelope(ledger);
        const requestLimits = requestEnvelope.providerPayload
          && typeof requestEnvelope.providerPayload === "object"
          && "limits" in requestEnvelope.providerPayload
          && requestEnvelope.providerPayload.limits
          && typeof requestEnvelope.providerPayload.limits === "object"
          ? requestEnvelope.providerPayload.limits as {
              requestedResultLimit?: unknown;
            }
          : undefined;
        const requestedResultLimitValue = requestLimits?.requestedResultLimit;
        const requestedResultLimit = Number.isInteger(
          requestedResultLimitValue
        ) && Number(requestedResultLimitValue) > 0
          ? Number(requestedResultLimitValue)
          : shard.resultLimit;
        const accountingEvidenceRows =
          this.store.prospectProviderRequestAccountingEvidence.filter(
            (item) =>
              item.ledgerId === ledger.id
              && item.teamId === ledger.teamId
              && item.ownerId === ledger.ownerId
          );
        const pages = this.store.prospectExecutionPages.filter((item) =>
          item.attemptId === attempt.id
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.runId === ledger.runId
          && item.shardId === ledger.shardId
        );

        if (ledger.status === "settled"
          || ledger.status === "cancelled_late") {
          const settlementKind = ledger.settlementKind;
          const accountingEvidence = accountingEvidenceRows[0];
          const page = pages[0];
          const settlementAt = ledger.status === "cancelled_late"
            ? ledger.cancelledLateAt
            : ledger.settledAt;
          const validKind = settlementKind === "success"
            || settlementKind === "failure"
            || settlementKind === "cancelled_late";
          const expectedPageCount = settlementKind === "success" ? 1 : 0;
          if (!validKind
            || accountingEvidenceRows.length !== 1
            || !accountingEvidence
            || pages.length !== expectedPageCount
            || !settlementAt
            || ledger.settlementHash !== prospectProviderSettlementHash({
              contractVersion: ledger.contractVersion,
              teamId: ledger.teamId,
              ownerId: ledger.ownerId,
              runId: ledger.runId,
              ledgerId: ledger.id,
              requestHash: ledger.requestHash,
              idempotencyKey: ledger.idempotencyKey,
              externalRequestId: ledger.externalRequestId,
              responseHash: ledger.responseHash,
              dispatchId: dispatch.id,
              attemptId: attempt.id,
              settlementKind,
              settlementAt,
              attempt,
              accountingEvidence,
              page: page || null
            })) {
            throw new ProspectExecutionKernelError(
              "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
              "Provider 响应已有结算事实不完整或摘要不一致"
            );
          }
          const rawBatch = page
            ? this.appendSettledProviderRawFacts({
                ledger,
                attempt,
                page,
                response,
                requireExisting: true
              })
            : undefined;
          if (settlementKind === "success" && page) {
            if (response.step.kind !== "success") {
              throw new ProspectExecutionKernelError(
                "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
                "Provider 成功结算与响应结果不一致"
              );
            }
            this.upsertSourcePosition({
              run,
              shard,
              page,
              connectionId: ledger.connectionId,
              cursor: response.step.cursor,
              hasMore: response.step.hasMore,
              now: settlementAt,
              onlyIfMissing: true
            });
          }
          return {
            value: {
              kind: settlementKind,
              idempotent: true,
              ledger: structuredClone(ledger),
              attempt: structuredClone(attempt),
              accountingEvidence: structuredClone(accountingEvidence),
              ...(page ? { page: structuredClone(page) } : {}),
              ...(rawBatch ? { rawBatch } : {}),
              retryScheduled: settlementKind === "failure"
                && Boolean(attempt.retryAfterAt),
              retryAfterAt: settlementKind === "failure"
                ? attempt.retryAfterAt
                : "",
              runStatus: run.status,
              shardStatus: shard.status
            },
            rollback: () => restore(this.store, before)
          };
        }

        if (ledger.status !== "response_received"
          || accountingEvidenceRows.length
          || pages.length
          || !["request_started", "request_outcome_unknown"].includes(
            attempt.status
          )) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_STATE_INVALID",
            "Provider 响应尚未进入可结算状态或已存在冲突事实"
          );
        }
        const normalSettlement = attempt.status === "request_started"
          && (run.status === "running"
            || run.status === "pause_requested");
        const lateSettlement = attempt.status === "request_outcome_unknown"
          || run.status === "cancel_requested"
          || [
            "cancelled",
            "failed",
            "partial_success",
            "succeeded",
            "succeeded_empty"
          ].includes(run.status);
        if (!normalSettlement && !lateSettlement) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_STATE_INVALID",
            "Provider 响应与当前运行状态不允许结算"
          );
        }

        const evidenceHash =
          prospectProviderAccountingEvidenceHash(response.step);
        if (evidenceHash !== ledger.responseAccountingEvidenceHash) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
            "Provider 成本证据摘要与响应组件不一致"
          );
        }
        const accountingEvidence: ProspectProviderRequestAccountingEvidence = {
          id: `pprae_${randomUUID()}`,
          ledgerId: ledger.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          sequence: 1,
          provenance: response.step.cost.kind === "actual"
            ? "provider_reported"
            : response.step.cost.kind,
          usageJson: canonicalJsonStringify(response.step.usage),
          costAmount: response.step.cost.amount,
          currency: response.step.cost.currency,
          evidenceRef: prospectProviderAccountingEvidenceRef({
            ledgerId: ledger.id,
            responseHash: ledger.responseHash,
            accountingEvidenceHash: evidenceHash
          }),
          evidenceHash,
          estimationMethodVersion:
            response.step.cost.kind === "estimated"
              ? "fake-provider-estimate-v1"
              : "",
          createdAt: now
        };
        this.store.prospectProviderRequestAccountingEvidence.push(
          accountingEvidence
        );
        attempt.responseHash = ledger.responseHash;
        attempt.usageJson = accountingEvidence.usageJson;
        attempt.costKind = response.step.cost.kind;
        attempt.costAmount = response.step.cost.amount;
        attempt.currency = response.step.cost.currency;
        attempt.finishedAt = now;
        attempt.retryAfterAt = "";
        attempt.version += 1;

        let kind: SettlePersistedProviderResponseResult["kind"];
        let page: ProspectExecutionPage | undefined;
        let retryScheduled = false;
        let retryAfterAt = "";
        if (lateSettlement) {
          kind = "cancelled_late";
          attempt.status = "cancelled_late";
          attempt.errorCode = response.step.kind === "failure"
            ? response.step.errorCode.slice(0, 80)
            : "CANCELLED_BY_USER";
          attempt.errorMessage = response.step.kind === "failure"
            ? response.step.errorMessage.slice(0, 500)
            : "运行已终止，迟到响应仅保留审计与成本事实";
          attempt.retryable = false;
          if (run.status === "cancel_requested") {
            shard.status = "cancelled";
            shard.updatedAt = now;
            job.status = "cancelled";
            job.nextAttemptAt = "";
            job.finishedAt = now;
            job.errorCode = "CANCELLED_BY_USER";
            job.errorMessage = "任务已由用户取消";
            this.finishRunIfTerminal(run, now);
          }
        } else if (response.step.kind === "success") {
          kind = "success";
          attempt.status = "succeeded";
          attempt.errorCode = "";
          attempt.errorMessage = "";
          attempt.retryable = false;
          const runAcceptedBeforePage = this.runAcceptedCount(run);
          const globalRemaining = run.executionSnapshot.globalResultLimit === undefined
            ? Number.MAX_SAFE_INTEGER
            : Math.max(
                0,
                this.runGlobalResultLimit(run) - runAcceptedBeforePage
              );
          const remaining = Math.max(
            0,
            Math.min(
              shard.resultLimit - checkpoint.acceptedCount,
              requestedResultLimit,
              globalRemaining
            )
          );
          const acceptedCount = Math.min(
            remaining,
            Math.trunc(response.step.acceptedCount)
          );
          const partial = response.step.partial
            || (run.executionSnapshot.globalResultLimit === undefined
              && acceptedCount !== response.step.acceptedCount);
          page = {
            id: `pexpg_${randomUUID()}`,
            teamId: run.teamId,
            ownerId: run.ownerId,
            runId: run.id,
            shardId: shard.id,
            jobId: job.id,
            attemptId: attempt.id,
            providerCode: shard.providerCode,
            checkpointNo: attempt.checkpointNo,
            pageSequence: checkpoint.pageSequence + 1,
            payloadHash: ledger.responseHash,
            acceptedCount,
            rawCount: Math.trunc(response.step.rawCount),
            invalidCount: Math.trunc(response.step.invalidCount),
            duplicateCount: Math.trunc(response.step.duplicateCount),
            partial,
            createdAt: now
          };
          this.store.prospectExecutionPages.push(page);
          checkpoint.pageSequence = page.pageSequence;
          checkpoint.acceptedCount += page.acceptedCount;
          checkpoint.rawCount += page.rawCount;
          checkpoint.invalidCount += page.invalidCount;
          checkpoint.duplicateCount += page.duplicateCount;
          checkpoint.partial ||= page.partial;
          checkpoint.lastErrorCode = "";
          checkpoint.lastErrorMessage = "";
          checkpoint.retryAfterAt = "";
          const reachedLimit = checkpoint.pageSequence >= shard.pageLimit
            || checkpoint.acceptedCount >= shard.resultLimit
            || (run.executionSnapshot.globalResultLimit !== undefined
              && this.runAcceptedCount(run) >= this.runGlobalResultLimit(run));
          const naturalEnd = !response.step.hasMore || reachedLimit;
          if (!naturalEnd) {
            const nextCheckpointNo = checkpoint.checkpointNo + 1;
            const encryptedCursor = this.encryptCursor(
              response.step.cursor,
              {
                teamId: run.teamId,
                runId: run.id,
                shardId: shard.id,
                providerCode: shard.providerCode,
                runEpoch: run.executionEpoch,
                checkpointNo: nextCheckpointNo
              }
            );
            checkpoint.checkpointNo = nextCheckpointNo;
            checkpoint.checkpointCallCount = 0;
            checkpoint.encryptedCursor = encryptedCursor.encrypted;
            checkpoint.cursorHash = encryptedCursor.hash;
          } else {
            checkpoint.encryptedCursor = "";
            checkpoint.cursorHash = "";
            checkpoint.completionReason = reachedLimit
              ? "SEARCH_LIMIT_REACHED"
              : "PROVIDER_EXHAUSTED";
          }
          checkpoint.updatedAt = now;
          checkpoint.version += 1;
          appendExecutionEvent(this.store, {
            teamId: run.teamId,
            ownerId: run.ownerId,
            runId: run.id,
            shardId: shard.id,
            jobId: job.id,
            eventType: "page_accepted",
            kernelEpoch: this.kernelEpoch,
            runEpoch: run.executionEpoch,
            fenceToken: ledger.fenceTokenAtPrepare,
            detail: {
              pageSequence: page.pageSequence,
              acceptedCount: page.acceptedCount,
              rawCount: page.rawCount,
              payloadHash: page.payloadHash,
              partial: page.partial
            },
            createdAt: now
          });
          if (naturalEnd) {
            const status = checkpoint.partial
              ? "partial_success"
              : checkpoint.acceptedCount > 0
                ? "succeeded"
                : "succeeded_empty";
            this.finishShardAfterPersistedResponse({
              run,
              shard,
              job,
              checkpointAcceptedCount: checkpoint.acceptedCount,
              fenceToken: ledger.fenceTokenAtPrepare,
              now,
              status
            });
            this.finishQueuedShardsAtGlobalLimit(run, now);
            this.settlePauseIfReady(run, now);
          } else if (run.status === "pause_requested") {
            shard.status = "paused";
            shard.updatedAt = now;
            job.status = "queued";
            job.nextAttemptAt = "";
            this.settlePauseIfReady(run, now);
          } else {
            shard.status = "queued";
            shard.updatedAt = now;
            job.status = "queued";
            job.nextAttemptAt = "";
          }
        } else {
          kind = "failure";
          attempt.status = "failed";
          attempt.errorCode = response.step.errorCode.slice(0, 80);
          attempt.errorMessage = response.step.errorMessage.slice(0, 500);
          attempt.retryable = response.step.retryable;
          const exhausted = checkpoint.checkpointCallCount >= 3;
          if (response.step.retryable && !exhausted) {
            const providerRetryAt = response.step.retryAfterAt
              && validIso(response.step.retryAfterAt) > validIso(now)
              ? response.step.retryAfterAt
              : "";
            retryAfterAt = providerRetryAt || this.fallbackRetryAt({
              runId: run.id,
              shardId: shard.id,
              checkpointNo: checkpoint.checkpointNo,
              checkpointCallNo: checkpoint.checkpointCallCount,
              now
            });
            retryScheduled = true;
            attempt.retryAfterAt = retryAfterAt;
            checkpoint.retryAfterAt = retryAfterAt;
            checkpoint.lastErrorCode = attempt.errorCode;
            checkpoint.lastErrorMessage = attempt.errorMessage;
            checkpoint.updatedAt = now;
            checkpoint.version += 1;
            job.status = "retry_scheduled";
            job.nextAttemptAt = retryAfterAt;
            job.finishedAt = "";
            job.errorCode = attempt.errorCode;
            job.errorMessage = attempt.errorMessage;
            shard.status = run.status === "pause_requested"
              ? "paused"
              : "retry_scheduled";
            shard.updatedAt = now;
            appendExecutionEvent(this.store, {
              teamId: run.teamId,
              ownerId: run.ownerId,
              runId: run.id,
              shardId: shard.id,
              jobId: job.id,
              eventType: "retry_scheduled",
              kernelEpoch: this.kernelEpoch,
              runEpoch: run.executionEpoch,
              fenceToken: ledger.fenceTokenAtPrepare,
              detail: {
                checkpointNo: checkpoint.checkpointNo,
                checkpointCallNo: checkpoint.checkpointCallCount,
                retryAfterAt,
                errorCode: attempt.errorCode
              },
              createdAt: now
            });
            this.settlePauseIfReady(run, now);
          } else {
            checkpoint.lastErrorCode = attempt.errorCode;
            checkpoint.lastErrorMessage = attempt.errorMessage;
            checkpoint.retryAfterAt = "";
            checkpoint.partial = checkpoint.acceptedCount > 0;
            checkpoint.completionReason = exhausted
              ? "CHECKPOINT_ATTEMPTS_EXHAUSTED"
              : "NON_RETRYABLE_FAILURE";
            checkpoint.updatedAt = now;
            checkpoint.version += 1;
            const status = checkpoint.acceptedCount > 0
              ? "partial_success"
              : "failed";
            this.finishShardAfterPersistedResponse({
              run,
              shard,
              job,
              checkpointAcceptedCount: checkpoint.acceptedCount,
              fenceToken: ledger.fenceTokenAtPrepare,
              now,
              status,
              errorCode: attempt.errorCode,
              errorMessage: attempt.errorMessage
            });
            this.settlePauseIfReady(run, now);
          }
        }

        const previousStatus = ledger.status;
        const settlementAt = now;
        ledger.status = kind === "cancelled_late"
          ? "cancelled_late"
          : "settled";
        ledger.settlementKind = kind;
        ledger.errorCode = kind === "success"
          ? ""
          : attempt.errorCode;
        ledger.settledAt = kind === "cancelled_late" ? "" : settlementAt;
        ledger.cancelledLateAt =
          kind === "cancelled_late" ? settlementAt : "";
        ledger.updatedAt = settlementAt;
        ledger.version += 1;
        ledger.settlementHash = prospectProviderSettlementHash({
          contractVersion: ledger.contractVersion,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          runId: ledger.runId,
          ledgerId: ledger.id,
          requestHash: ledger.requestHash,
          idempotencyKey: ledger.idempotencyKey,
          externalRequestId: ledger.externalRequestId,
          responseHash: ledger.responseHash,
          dispatchId: dispatch.id,
          attemptId: attempt.id,
          settlementKind: kind,
          settlementAt,
          attempt,
          accountingEvidence,
          page: page || null
        });
        this.store.prospectProviderRequestEvents.push({
          id: `ppre_${randomUUID()}`,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          attemptId: attempt.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          sequence: ledger.version,
          eventType: ledger.status,
          fromStatus: previousStatus,
          toStatus: ledger.status,
          detailHash: ledger.settlementHash,
          createdAt: settlementAt
        });
        const rawBatch = page
          ? this.appendSettledProviderRawFacts({
              ledger,
              attempt,
              page,
              response,
              requireExisting: false
            })
          : undefined;
        if (kind === "success" && page) {
          if (response.step.kind !== "success") {
            throw new ProspectExecutionKernelError(
              "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
              "Provider 成功结算与响应结果不一致"
            );
          }
          this.upsertSourcePosition({
            run,
            shard,
            page,
            connectionId: ledger.connectionId,
            cursor: response.step.cursor,
            hasMore: response.step.hasMore,
            now: settlementAt
          });
        }
        return {
          value: {
            kind,
            idempotent: false,
            ledger: structuredClone(ledger),
            attempt: structuredClone(attempt),
            accountingEvidence: structuredClone(accountingEvidence),
            ...(page ? { page: structuredClone(page) } : {}),
            ...(rawBatch ? { rawBatch } : {}),
            retryScheduled,
            retryAfterAt,
            runStatus: run.status,
            shardStatus: shard.status
          },
          rollback: () => restore(this.store, before)
        };
      }
    );
  }

export async function persistSettledProviderRawBatchImpl(this: ProspectExecutionKernel, input: {
    teamId: string;
    ownerId: string;
    runId: string;
    ledgerId: string;
    expectedResponseHash: string;
    expectedSettlementHash: string;
  }): Promise<AppendProspectSourceRawBatchResult> {
    this.assertStarted();
    await this.store.readBarrier();
    const run = this.store.prospectSearchRuns.find((item) =>
      item.id === input.runId
      && item.teamId === input.teamId
      && item.ownerId === input.ownerId
      && this.isRunAllowed(item.id)
    );
    const ledger = run
      ? this.store.prospectProviderRequestLedgers.find((item) =>
          item.id === input.ledgerId
          && item.teamId === input.teamId
          && item.ownerId === input.ownerId
          && item.runId === input.runId
        )
      : null;
    if (!run || !ledger) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_SCOPE_INVALID",
        "Provider 原始批次不在当前团队、业务员或运行作用域内"
      );
    }
    if (!/^[a-f0-9]{64}$/.test(input.expectedResponseHash)
      || !/^[a-f0-9]{64}$/.test(input.expectedSettlementHash)
      || ledger.responseHash !== input.expectedResponseHash
      || ledger.settlementHash !== input.expectedSettlementHash) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_CONFLICT",
        "Provider 原始批次摘要与持久化响应或结算不一致"
      );
    }
    const dispatches =
      this.store.prospectProviderRequestDispatches.filter((item) =>
        item.ledgerId === ledger.id
        && item.teamId === ledger.teamId
        && item.ownerId === ledger.ownerId
        && item.runId === ledger.runId
        && item.shardId === ledger.shardId
        && item.status === "response_received"
      );
    const dispatch = dispatches.length === 1 ? dispatches[0] : null;
    const attempt = dispatch
      ? this.store.prospectExecutionAttempts.find((item) =>
          item.id === dispatch.attemptId
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.runId === ledger.runId
          && item.shardId === ledger.shardId
          && item.jobId === ledger.jobId
          && item.providerCode === ledger.providerCode
        )
      : null;
    const pages = attempt
      ? this.store.prospectExecutionPages.filter((item) =>
          item.attemptId === attempt.id
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.runId === ledger.runId
          && item.shardId === ledger.shardId
        )
      : [];
    const accountingEvidenceRows =
      this.store.prospectProviderRequestAccountingEvidence.filter((item) =>
        item.ledgerId === ledger.id
        && item.teamId === ledger.teamId
        && item.ownerId === ledger.ownerId
      );
    const page = pages.length === 1 ? pages[0] : null;
    const accountingEvidence = accountingEvidenceRows.length === 1
      ? accountingEvidenceRows[0]
      : null;
    if (!dispatch
      || !attempt
      || !page
      || !accountingEvidence
      || ledger.status !== "settled"
      || ledger.settlementKind !== "success"
      || attempt.status !== "succeeded"
      || page.payloadHash !== ledger.responseHash
      || !ledger.settledAt
      || ledger.settlementHash !== prospectProviderSettlementHash({
        contractVersion: ledger.contractVersion,
        teamId: ledger.teamId,
        ownerId: ledger.ownerId,
        runId: ledger.runId,
        ledgerId: ledger.id,
        requestHash: ledger.requestHash,
        idempotencyKey: ledger.idempotencyKey,
        externalRequestId: ledger.externalRequestId,
        responseHash: ledger.responseHash,
        dispatchId: dispatch.id,
        attemptId: attempt.id,
        settlementKind: "success",
        settlementAt: ledger.settledAt,
        attempt,
        accountingEvidence,
        page
      })) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_STATE_INVALID",
        "Provider 原始批次引用的成功结算事实不完整或已被篡改"
      );
    }
    const response = this.verifiedProviderResponse(ledger, dispatch);
    const result = this.appendSettledProviderRawFacts({
      ledger,
      attempt,
      page,
      response,
      requireExisting: true
    });
    if (!result) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_UNAVAILABLE",
        "该 Provider 成功响应未声明逐条原始记录合同"
      );
    }
    return result;
  }

export function persistedProviderResponseImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
  }): DispatchPreparedProviderRequestResponseReceived | null {
    this.assertStarted();
    const lease = this.store.prospectExecutionLeases.find((item) =>
      item.id === input.leaseId
      && this.isRunAllowed(item.runId)
    );
    if (!lease) return null;
    this.assertClaimToken(lease, input.claimToken);
    const ledger = this.store.prospectProviderRequestLedgers.find((item) =>
      item.id === input.ledgerId
      && item.teamId === lease.teamId
      && item.ownerId === lease.ownerId
      && item.runId === lease.runId
      && item.shardId === lease.shardId
      && item.jobId === lease.jobId
      && item.leaseIdAtPrepare === lease.id
      && item.status === "response_received"
    );
    if (!ledger) return null;
    const attempt = this.store.prospectExecutionAttempts.find((item) =>
      item.leaseId === lease.id
      && item.teamId === lease.teamId
      && item.ownerId === lease.ownerId
      && item.runId === lease.runId
      && item.shardId === lease.shardId
      && item.jobId === lease.jobId
    );
    const dispatch = attempt
      ? this.store.prospectProviderRequestDispatches.find((item) =>
          item.ledgerId === ledger.id
          && item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.attemptId === attempt.id
          && item.status === "response_received"
        )
      : null;
    const leaseReleaseMatchesAttempt =
      attempt?.status === "request_started"
        ? lease.releaseReason === "RESPONSE_RECEIVED_PENDING_SETTLEMENT"
        : attempt?.status === "request_outcome_unknown"
          && [
            "REQUEST_OUTCOME_UNKNOWN",
            "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
          ].includes(lease.releaseReason);
    if (!attempt
      || !dispatch
      || dispatch.requestHash !== ledger.requestHash
      || dispatch.idempotencyKey !== ledger.idempotencyKey
      || dispatch.externalRequestId !== ledger.externalRequestId
      || dispatch.responseHash !== ledger.responseHash
      || !["released", "expired"].includes(lease.status)
      || !leaseReleaseMatchesAttempt) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_SCOPE_INVALID",
        "Provider 响应与租约、账本或派发作用域不一致"
      );
    }
    const response = this.verifiedProviderResponse(ledger, dispatch);
    return {
      kind: "response_received",
      ledger: structuredClone(ledger),
      dispatch: structuredClone(dispatch),
      response: structuredClone(response)
    };
  }

export function verifiedProviderResponseImpl(this: ProspectExecutionKernel, ledger: ProspectProviderRequestLedger,
    dispatch: ProspectProviderRequestDispatch) {
    const envelope = this.decryptProviderResponseEnvelope(ledger, dispatch);
    const response: FakeProspectProviderResponse = {
      step: envelope.step,
      externalRequestId: envelope.externalRequestId,
      httpStatus: envelope.httpStatus,
      rawResponseHash: envelope.rawResponseHash,
      normalizedResultHash: envelope.normalizedResultHash,
      accountingEvidenceHash: envelope.accountingEvidenceHash,
      responseHash: envelope.responseHash,
      replayed: dispatch.replayed
    };
    const dispatchRequest: FakeProspectProviderDispatchRequest = {
      teamId: ledger.teamId,
      ownerId: ledger.ownerId,
      runId: ledger.runId,
      shardId: ledger.shardId,
      providerCode: ledger.providerCode,
      connectionId: ledger.connectionId,
      endpointCode: ledger.endpointCode,
      adapterVersion: ledger.adapterVersion,
      contractVersion: ledger.contractVersion,
      requestHash: ledger.requestHash,
      idempotencyKey: ledger.idempotencyKey
    };
    const facts = this.providerResponseFacts(dispatchRequest, response);
    const expectedConfirmationRef =
      prospectProviderDispatchConfirmationRef({
        ledgerId: ledger.id,
        dispatchId: dispatch.id,
        externalRequestId: ledger.externalRequestId,
        responseHash: ledger.responseHash
      });
    const expectedEvidenceRef = prospectProviderResponseEvidenceRef({
      ledgerId: ledger.id,
      dispatchId: dispatch.id,
      requestHash: ledger.requestHash,
      idempotencyKey: ledger.idempotencyKey,
      externalRequestId: ledger.externalRequestId,
      responseHash: ledger.responseHash
    });
    if (envelope.providerOutcomeCode !== facts.providerOutcomeCode
      || ledger.providerOutcomeCode !== facts.providerOutcomeCode
      || ledger.rawResponseHash !== facts.rawResponseHash
      || ledger.normalizedResultHash !== facts.normalizedResultHash
      || ledger.responseAccountingEvidenceHash
        !== facts.accountingEvidenceHash
      || ledger.httpStatus !== response.httpStatus
      || ledger.dispatchConfirmationRef !== expectedConfirmationRef
      || ledger.responseEvidenceRef !== expectedEvidenceRef) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_CONFLICT",
        "Provider 响应证据与持久化摘要不一致"
      );
    }
    return response;
  }

export function providerResponseFactsImpl(this: ProspectExecutionKernel, dispatchRequest: FakeProspectProviderDispatchRequest,
    response: FakeProspectProviderResponse) {
    validateProviderResponseStep(response.step);
    if (!response.externalRequestId.trim()
      || !Number.isInteger(response.httpStatus)
      || response.httpStatus < 100
      || response.httpStatus > 599) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_INVALID",
        "Provider 响应缺少有效外部请求编号或 HTTP 状态"
      );
    }
    const componentHashes =
      prospectProviderResponseComponentHashes(response.step);
    const responseHash = prospectProviderResponseHash({
      contractVersion: dispatchRequest.contractVersion,
      requestHash: dispatchRequest.requestHash,
      idempotencyKey: dispatchRequest.idempotencyKey,
      providerCode: dispatchRequest.providerCode,
      connectionId: dispatchRequest.connectionId,
      endpointCode: dispatchRequest.endpointCode,
      externalRequestId: response.externalRequestId,
      httpStatus: response.httpStatus,
      rawResponseHash: componentHashes.rawResponseHash,
      normalizedResultHash: componentHashes.normalizedResultHash,
      accountingEvidenceHash: componentHashes.accountingEvidenceHash
    });
    if (response.rawResponseHash !== componentHashes.rawResponseHash
      || response.normalizedResultHash
        !== componentHashes.normalizedResultHash
      || response.accountingEvidenceHash
        !== componentHashes.accountingEvidenceHash
      || response.responseHash !== responseHash) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_INVALID",
        "Provider 响应摘要与服务端复算结果不一致"
      );
    }
    return {
      ...componentHashes,
      responseHash,
      providerOutcomeCode: safeProviderOutcomeCode(response.step)
    };
  }

export function appendSettledProviderRawFactsImpl(this: ProspectExecutionKernel, input: {
    ledger: ProspectProviderRequestLedger;
    attempt: ProspectExecutionAttempt;
    page: ProspectExecutionPage;
    response: FakeProspectProviderResponse;
    requireExisting: boolean;
  }) {
    const { ledger, attempt, page, response } = input;
    if (!this.isRawCapableProviderSuccess(response.step)) {
      return undefined;
    }
    const policy = this.providerRawPolicies.get(ledger.providerCode);
    if (!policy) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_POLICY_REQUIRED",
        "Provider 原始记录未配置许可与保留策略，不能完成成功结算"
      );
    }
    const existingBatches = this.store.prospectSourceRawBatches.filter(
      (item) =>
        item.ledgerId === ledger.id
        && item.teamId === ledger.teamId
        && item.ownerId === ledger.ownerId
    );
    if (input.requireExisting && existingBatches.length !== 1) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_STATE_INVALID",
        "已成功结算的 Provider 响应缺少唯一原始批次"
      );
    }
    if (ledger.status !== "settled"
      || ledger.settlementKind !== "success"
      || !ledger.settlementHash
      || !ledger.settledAt
      || attempt.status !== "succeeded"
      || page.payloadHash !== ledger.responseHash
      || page.rawCount !== response.step.rawCount
      || response.step.sourceRecords.length !== response.step.rawCount) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_STATE_INVALID",
        "Provider 原始记录与成功结算、执行页或响应数量不一致"
      );
    }
    try {
      return appendProspectSourceRawBatch(this.store, {
        teamId: ledger.teamId,
        ownerId: ledger.ownerId,
        runId: ledger.runId,
        shardId: ledger.shardId,
        jobId: ledger.jobId,
        attemptId: attempt.id,
        ledgerId: ledger.id,
        pageId: page.id,
        providerCode: ledger.providerCode,
        connectionId: ledger.connectionId,
        endpointCode: ledger.endpointCode,
        adapterVersion: ledger.adapterVersion,
        responseSchemaVersion: response.step.responseSchemaVersion,
        responseHash: ledger.responseHash,
        settlementHash: ledger.settlementHash,
        rawArtifactHash: response.step.rawArtifactHash,
        sourceRecords: response.step.sourceRecords,
        policy,
        envelopeSecret: this.providerRawEnvelopeSecret,
        identitySecret: this.providerRawIdentitySecret,
        createdAt: ledger.settledAt
      });
    } catch (error) {
      if (error instanceof ProspectSourceRawError) {
        throw new ProspectExecutionKernelError(
          error.code === "PROSPECT_SOURCE_RAW_CONFLICT"
            ? "EXECUTION_PROVIDER_RAW_CONFLICT"
            : "EXECUTION_PROVIDER_RAW_INVALID",
          error.message
        );
      }
      throw error;
    }
  }

export function isRawCapableProviderSuccessImpl(this: ProspectExecutionKernel, step: FakeProspectProviderSuccess | FakeProspectProviderFailure): step is FakeProspectProviderSuccess & {
    responseSchemaVersion: typeof PROSPECT_SOURCE_RAW_SCHEMA_VERSION;
    rawArtifactHash: string;
    sourceRecords: ProspectProviderSourceRecordInput[];
  } {
    return step.kind === "success"
      && step.responseSchemaVersion === PROSPECT_SOURCE_RAW_SCHEMA_VERSION
      && typeof step.rawArtifactHash === "string"
      && Array.isArray(step.sourceRecords);
  }
