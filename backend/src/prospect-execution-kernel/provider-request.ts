// kernel 方法实现（第 2/5 组）：provider 请求的组装、派发、派发前结算与 outcome-unknown 迁移。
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
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";
import {
  PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
} from "../agent-jobs.js";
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
import type {
  FakeProspectProviderDispatchRequest,
  FakeProspectProviderFailure,
  FakeProspectProviderRequest,
  FakeProspectProviderResponse,
  FakeProspectProviderSuccess
} from "../prospect-fake-provider.js";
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
import { PROVIDER_ENDPOINT_CODE, PROVIDER_REQUEST_SCHEMA_VERSION, appendExecutionEvent, detailHash, persistMutation, plusMilliseconds, restore, safeMessage, snapshot, validIso } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";
import type { DispatchPreparedProviderRequestDeferred, ProspectExecutionProviderDispatcher, ProspectPreparedProviderRequest, StartPreparedProviderDispatchResult } from "./types.js";

export async function prepareProviderRequestImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<ProspectPreparedProviderRequest>(
      this.store,
      () => {
        const before = snapshot(this.store);
        const scope = this.activeLease({
          leaseId: input.leaseId,
          claimToken: input.claimToken,
          now
        });
        if (scope.run.status === "pause_requested"
          || scope.shard.status === "pause_requested") {
          throw new ProspectExecutionKernelError(
            "EXECUTION_REQUEST_BLOCKED_BY_PAUSE",
            "暂停请求已生效，不能准备新的 Provider 请求"
          );
        }
        if (scope.attempt.status !== "claimed"
          || scope.lease.requestStartedAt) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_REQUEST_ALREADY_STARTED",
            "当前租约已经开始或完成 Provider 请求"
          );
        }
        if (scope.checkpoint.checkpointCallCount >= 3) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_CHECKPOINT_ATTEMPTS_EXHAUSTED",
            "当前 checkpoint 的三次总调用已耗尽"
          );
        }
        const providerSnapshot =
          scope.run.executionSnapshot.providerPlan.find((item) =>
            item.providerCode === scope.shard.providerCode
          );
        if (!providerSnapshot
          || providerSnapshot.adapterVersion !== scope.shard.adapterVersion
          || providerSnapshot.contractVersion
            !== scope.shard.contractVersion
          || providerSnapshot.catalogVersion !== scope.shard.catalogVersion
          || providerSnapshot.pageLimit !== scope.shard.pageLimit
          || providerSnapshot.resultLimit !== scope.shard.resultLimit) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SNAPSHOT_INVALID",
            "Provider 执行快照与分片配置不一致"
          );
        }
        const cursor = this.decryptCursor(
          scope.checkpoint.encryptedCursor,
          scope.checkpoint.cursorHash,
          {
            teamId: scope.run.teamId,
            runId: scope.run.id,
            shardId: scope.shard.id,
            providerCode: scope.shard.providerCode,
            runEpoch: scope.run.executionEpoch,
            checkpointNo: scope.checkpoint.checkpointNo
          }
        );
        const logicalRequestNo = scope.checkpoint.totalCallCount + 1;
        const checkpointCallNo =
          scope.checkpoint.checkpointCallCount + 1;
        const requestedResultLimit = this.providerRequestQuota({
          run: scope.run,
          shard: scope.shard,
          checkpoint: scope.checkpoint
        });
        if (requestedResultLimit <= 0) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_GLOBAL_RESULT_LIMIT_REACHED",
            "当前搜索运行已没有可分配的来源配额"
          );
        }
        const connectionId = this.providerConnectionId({
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          providerCode: scope.shard.providerCode
        });
        const connectionRevision = scope.shard.catalogVersion;
        const connectionConfigHash = sha256CanonicalJson({
          providerCode: scope.shard.providerCode,
          connectionId,
          connectionRevision,
          endpointCode: PROVIDER_ENDPOINT_CODE,
          adapterVersion: scope.shard.adapterVersion,
          contractVersion: scope.shard.contractVersion,
          accessMode: scope.shard.accessMode,
          capabilities: scope.shard.capabilities
        });
        const providerPayload = {
          query: structuredClone(scope.run.executionSnapshot.resolvedQuery),
          cursor,
          checkpoint: {
            checkpointNo: scope.checkpoint.checkpointNo,
            checkpointCallNo,
            logicalRequestNo
          },
          limits: {
            pageLimit: scope.shard.pageLimit,
            resultLimit: scope.shard.resultLimit,
            ...(scope.run.executionSnapshot.globalResultLimit !== undefined
              ? { requestedResultLimit }
              : {}),
            ...(scope.run.executionSnapshot.globalResultLimit !== undefined
              ? { globalResultLimit: this.runGlobalResultLimit(scope.run) }
              : {}),
            remainingResultLimit: Math.max(
              0,
              Math.min(
                scope.shard.resultLimit - scope.checkpoint.acceptedCount,
                requestedResultLimit
              )
            )
          }
        };
        const requestHash = prospectProviderRequestHash({
          contractVersion: scope.shard.contractVersion,
          requestSchemaVersion: PROVIDER_REQUEST_SCHEMA_VERSION,
          adapterVersion: scope.shard.adapterVersion,
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          runId: scope.run.id,
          shardId: scope.shard.id,
          checkpointNo: scope.checkpoint.checkpointNo,
          logicalRequestNo,
          providerCode: scope.shard.providerCode,
          connectionId,
          connectionRevision,
          endpointCode: PROVIDER_ENDPOINT_CODE,
          providerPayload
        });
        const idempotencyKey = prospectProviderRequestIdempotencyKey({
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          connectionId,
          endpointCode: PROVIDER_ENDPOINT_CODE,
          requestHash
        }, this.providerRequestIdempotencySecret);
        const dispatchRequest: FakeProspectProviderDispatchRequest = {
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          runId: scope.run.id,
          shardId: scope.shard.id,
          providerCode: scope.shard.providerCode,
          connectionId,
          endpointCode: PROVIDER_ENDPOINT_CODE,
          adapterVersion: scope.shard.adapterVersion,
          contractVersion: scope.shard.contractVersion,
          requestHash,
          idempotencyKey
        };
        const providerRequest: FakeProspectProviderRequest = {
          runId: scope.run.id,
          shardId: scope.shard.id,
          providerCode: scope.shard.providerCode,
          checkpointNo: scope.checkpoint.checkpointNo,
          checkpointCallNo,
          cursor,
          requestHash,
          ...(scope.run.executionSnapshot.globalResultLimit !== undefined
            ? { requestedResultLimit }
            : {})
        };
        const existing =
          this.store.prospectProviderRequestLedgers.find((item) =>
            item.teamId === scope.run.teamId
            && item.runId === scope.run.id
            && item.shardId === scope.shard.id
            && item.checkpointNo === scope.checkpoint.checkpointNo
            && item.logicalRequestNo === logicalRequestNo
          );
        if (existing) {
          const envelope = this.decryptProviderRequestEnvelope(existing);
          if (existing.status !== "prepared"
            || existing.ownerId !== scope.run.ownerId
            || existing.jobId !== scope.job.id
            || existing.providerCode !== scope.shard.providerCode
            || existing.connectionId !== connectionId
            || existing.connectionRevision !== connectionRevision
            || existing.connectionConfigHash !== connectionConfigHash
            || existing.endpointCode !== PROVIDER_ENDPOINT_CODE
            || existing.adapterVersion !== scope.shard.adapterVersion
            || existing.contractVersion !== scope.shard.contractVersion
            || existing.requestSchemaVersion
              !== PROVIDER_REQUEST_SCHEMA_VERSION
            || existing.requestHash !== requestHash
            || existing.idempotencyKey !== idempotencyKey
            || !isDeepStrictEqual(envelope.providerPayload, providerPayload)
            || !isDeepStrictEqual(
              envelope.dispatchRequest,
              dispatchRequest
            )
            || !isDeepStrictEqual(
              envelope.providerRequest,
              providerRequest
            )) {
            throw new ProspectExecutionKernelError(
              "EXECUTION_PROVIDER_PREPARED_REQUEST_CONFLICT",
              "已准备的 Provider 请求与当前逻辑请求不一致"
            );
          }
          const existingBinding =
            this.store.prospectProviderRequestAttemptBindings.find((item) =>
              item.teamId === existing.teamId
              && item.ownerId === existing.ownerId
              && item.ledgerId === existing.id
              && item.attemptId === scope.attempt.id
            );
          if (!existingBinding) {
            const bindingNo =
              this.store.prospectProviderRequestAttemptBindings.reduce(
                (highest, item) =>
                  item.teamId === existing.teamId
                    && item.ledgerId === existing.id
                    ? Math.max(highest, item.bindingNo)
                    : highest,
                0
              ) + 1;
            const binding: ProspectProviderRequestAttemptBinding = {
              id: `pprb_${randomUUID()}`,
              ledgerId: existing.id,
              attemptId: scope.attempt.id,
              teamId: existing.teamId,
              ownerId: existing.ownerId,
              bindingNo,
              createdAt: now
            };
            this.store.prospectProviderRequestAttemptBindings.push(binding);
          }
          return {
            value: {
              ledger: structuredClone(existing),
              dispatchRequest: structuredClone(dispatchRequest),
              providerRequest: structuredClone(providerRequest)
            },
            rollback: () => restore(this.store, before)
          };
        }
        const ledger: ProspectProviderRequestLedger = {
          id: `pprl_${randomUUID()}`,
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          runId: scope.run.id,
          shardId: scope.shard.id,
          jobId: scope.job.id,
          originAttemptId: scope.attempt.id,
          checkpointNo: scope.checkpoint.checkpointNo,
          logicalRequestNo,
          providerCode: scope.shard.providerCode,
          connectionId,
          connectionRevision,
          connectionConfigHash,
          endpointCode: PROVIDER_ENDPOINT_CODE,
          adapterVersion: scope.shard.adapterVersion,
          contractVersion: scope.shard.contractVersion,
          requestSchemaVersion: PROVIDER_REQUEST_SCHEMA_VERSION,
          idempotencyKey,
          requestHash,
          encryptedRequestEnvelope: "",
          requestEvidenceRef: `sha256:${requestHash}`,
          status: "prepared",
          externalRequestId: "",
          dispatchConfirmationRef: "",
          encryptedResponseEnvelope: "",
          responseEvidenceRef: "",
          responseHash: "",
          rawResponseHash: "",
          normalizedResultHash: "",
          responseAccountingEvidenceHash: "",
          httpStatus: null,
          providerOutcomeCode: "",
          settlementKind: "",
          settlementHash: "",
          unknownReason: "",
          errorCode: "",
          kernelEpochAtPrepare: scope.lease.kernelEpoch,
          runEpochAtPrepare: scope.lease.runEpoch,
          fenceTokenAtPrepare: scope.lease.fenceToken,
          leaseIdAtPrepare: scope.lease.id,
          preparedAt: now,
          dispatchStartedAt: "",
          dispatchConfirmedAt: "",
          responseReceivedAt: "",
          unknownAt: "",
          settledAt: "",
          cancelledLateAt: "",
          updatedAt: now,
          version: 1
        };
        ledger.encryptedRequestEnvelope =
          this.encryptProviderRequestEnvelope(ledger, {
            providerPayload,
            dispatchRequest,
            providerRequest
          });
        const binding: ProspectProviderRequestAttemptBinding = {
          id: `pprb_${randomUUID()}`,
          ledgerId: ledger.id,
          attemptId: scope.attempt.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          bindingNo: 1,
          createdAt: now
        };
        const preparedDetail = {
          contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
          ledgerId: ledger.id,
          requestHash: ledger.requestHash,
          idempotencyKey: ledger.idempotencyKey,
          requestEvidenceRef: ledger.requestEvidenceRef,
          status: ledger.status
        };
        const event: ProspectProviderRequestEvent = {
          id: `ppre_${randomUUID()}`,
          ledgerId: ledger.id,
          dispatchId: "",
          attemptId: scope.attempt.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          sequence: 1,
          eventType: "prepared",
          fromStatus: "",
          toStatus: "prepared",
          detailHash: sha256CanonicalJson(preparedDetail),
          createdAt: now
        };
        this.store.prospectProviderRequestLedgers.push(ledger);
        this.store.prospectProviderRequestAttemptBindings.push(binding);
        this.store.prospectProviderRequestEvents.push(event);
        return {
          value: {
            ledger: structuredClone(ledger),
            dispatchRequest: structuredClone(dispatchRequest),
            providerRequest: structuredClone(providerRequest)
          },
          rollback: () => restore(this.store, before)
        };
      }
    );
  }

export async function startPreparedProviderDispatchImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<StartPreparedProviderDispatchResult>(
      this.store,
      () => {
        const before = snapshot(this.store);
        const scope = this.activeLease({
          leaseId: input.leaseId,
          claimToken: input.claimToken,
          now
        });
        if (scope.run.status === "pause_requested"
          || scope.shard.status === "pause_requested") {
          throw new ProspectExecutionKernelError(
            "EXECUTION_REQUEST_BLOCKED_BY_PAUSE",
            "暂停请求已生效，不能派发 Provider 请求"
          );
        }
        if (scope.attempt.status !== "claimed"
          || scope.lease.requestStartedAt) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_REQUEST_ALREADY_STARTED",
            "当前租约已经开始或完成 Provider 请求"
          );
        }
        if (scope.checkpoint.checkpointCallCount >= 3) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_CHECKPOINT_ATTEMPTS_EXHAUSTED",
            "当前 checkpoint 的三次总调用已耗尽"
          );
        }
        const ledger = this.store.prospectProviderRequestLedgers.find(
          (item) =>
            item.id === input.ledgerId
            && item.teamId === scope.run.teamId
            && item.ownerId === scope.run.ownerId
            && item.runId === scope.run.id
            && item.shardId === scope.shard.id
            && item.jobId === scope.job.id
        );
        const binding =
          this.store.prospectProviderRequestAttemptBindings.find((item) =>
            item.teamId === scope.run.teamId
            && item.ownerId === scope.run.ownerId
            && item.ledgerId === input.ledgerId
            && item.attemptId === scope.attempt.id
          );
        if (!ledger || !binding || ledger.status !== "prepared") {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_PREPARED_REQUEST_INVALID",
            "Provider 请求账本不存在、未绑定当前尝试或已离开准备状态"
          );
        }
        if (validIso(ledger.preparedAt) > validIso(now)
          || ledger.checkpointNo !== scope.checkpoint.checkpointNo
          || ledger.logicalRequestNo !== scope.checkpoint.totalCallCount + 1
          || ledger.providerCode !== scope.shard.providerCode
          || ledger.adapterVersion !== scope.shard.adapterVersion
          || ledger.contractVersion !== scope.shard.contractVersion
          || ledger.connectionRevision !== scope.shard.catalogVersion
          || ledger.endpointCode !== PROVIDER_ENDPOINT_CODE
          || ledger.requestSchemaVersion
            !== PROVIDER_REQUEST_SCHEMA_VERSION) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_PREPARED_REQUEST_CONFLICT",
            "Provider 请求账本与当前 checkpoint 或执行快照不一致"
          );
        }
        if (this.store.prospectProviderRequestDispatches.some((item) =>
          item.teamId === ledger.teamId && item.ledgerId === ledger.id
        )) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_DISPATCH_ALREADY_EXISTS",
            "当前 Provider 请求已经存在派发事实"
          );
        }
        const providerSnapshot =
          scope.run.executionSnapshot.providerPlan.find((item) =>
            item.providerCode === scope.shard.providerCode
          );
        if (!providerSnapshot
          || providerSnapshot.adapterVersion !== ledger.adapterVersion
          || providerSnapshot.contractVersion !== ledger.contractVersion
          || providerSnapshot.catalogVersion !== ledger.connectionRevision
          || providerSnapshot.pageLimit !== scope.shard.pageLimit
          || providerSnapshot.resultLimit !== scope.shard.resultLimit) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_SNAPSHOT_INVALID",
            "Provider 执行快照与已准备请求不一致"
          );
        }
        const envelope = this.decryptProviderRequestEnvelope(ledger);
        const checkpointCallNo =
          scope.checkpoint.checkpointCallCount + 1;
        const cursor = this.decryptCursor(
          scope.checkpoint.encryptedCursor,
          scope.checkpoint.cursorHash,
          {
            teamId: scope.run.teamId,
            runId: scope.run.id,
            shardId: scope.shard.id,
            providerCode: scope.shard.providerCode,
            runEpoch: scope.run.executionEpoch,
            checkpointNo: scope.checkpoint.checkpointNo
          }
        );
        const expectedPayload = {
          query: structuredClone(scope.run.executionSnapshot.resolvedQuery),
          cursor,
          checkpoint: {
            checkpointNo: scope.checkpoint.checkpointNo,
            checkpointCallNo,
            logicalRequestNo: ledger.logicalRequestNo
          },
          limits: {
            pageLimit: scope.shard.pageLimit,
            resultLimit: scope.shard.resultLimit,
            ...(scope.run.executionSnapshot.globalResultLimit !== undefined
              ? {
                  requestedResultLimit: this.providerRequestQuota({
                    run: scope.run,
                    shard: scope.shard,
                    checkpoint: scope.checkpoint
                  })
                }
              : {}),
            ...(scope.run.executionSnapshot.globalResultLimit !== undefined
              ? { globalResultLimit: this.runGlobalResultLimit(scope.run) }
              : {}),
            remainingResultLimit: Math.max(
              0,
              Math.min(
                scope.shard.resultLimit - scope.checkpoint.acceptedCount,
                this.providerRequestQuota({
                  run: scope.run,
                  shard: scope.shard,
                  checkpoint: scope.checkpoint
                })
              )
            )
          }
        };
        const expectedConnectionConfigHash = sha256CanonicalJson({
          providerCode: scope.shard.providerCode,
          connectionId: ledger.connectionId,
          connectionRevision: ledger.connectionRevision,
          endpointCode: ledger.endpointCode,
          adapterVersion: scope.shard.adapterVersion,
          contractVersion: scope.shard.contractVersion,
          accessMode: scope.shard.accessMode,
          capabilities: scope.shard.capabilities
        });
        const expectedRequestHash = prospectProviderRequestHash({
          contractVersion: ledger.contractVersion,
          requestSchemaVersion: ledger.requestSchemaVersion,
          adapterVersion: ledger.adapterVersion,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          runId: ledger.runId,
          shardId: ledger.shardId,
          checkpointNo: ledger.checkpointNo,
          logicalRequestNo: ledger.logicalRequestNo,
          providerCode: ledger.providerCode,
          connectionId: ledger.connectionId,
          connectionRevision: ledger.connectionRevision,
          endpointCode: ledger.endpointCode,
          providerPayload: envelope.providerPayload
        });
        const expectedIdempotencyKey =
          prospectProviderRequestIdempotencyKey({
            teamId: ledger.teamId,
            ownerId: ledger.ownerId,
            connectionId: ledger.connectionId,
            endpointCode: ledger.endpointCode,
            requestHash: ledger.requestHash
          }, this.providerRequestIdempotencySecret);
        const expectedDispatchRequest: FakeProspectProviderDispatchRequest = {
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
        const expectedProviderRequest: FakeProspectProviderRequest = {
          runId: ledger.runId,
          shardId: ledger.shardId,
          providerCode: ledger.providerCode,
          checkpointNo: ledger.checkpointNo,
          checkpointCallNo,
          cursor,
          requestHash: ledger.requestHash,
          ...(scope.run.executionSnapshot.globalResultLimit !== undefined
            ? {
                requestedResultLimit: this.providerRequestQuota({
                  run: scope.run,
                  shard: scope.shard,
                  checkpoint: scope.checkpoint
                })
              }
            : {})
        };
        if (ledger.connectionConfigHash !== expectedConnectionConfigHash
          || ledger.requestHash !== expectedRequestHash
          || ledger.idempotencyKey !== expectedIdempotencyKey
          || !isDeepStrictEqual(envelope.providerPayload, expectedPayload)
          || !isDeepStrictEqual(
            envelope.dispatchRequest,
            expectedDispatchRequest
          )
          || !isDeepStrictEqual(
            envelope.providerRequest,
            expectedProviderRequest
          )) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_PROVIDER_PREPARED_REQUEST_CONFLICT",
            "Provider 请求信封与持久化身份、游标或哈希不一致"
          );
        }

        const throttleId = createHash("sha256").update([
          scope.run.teamId,
          ledger.providerCode,
          ledger.connectionId
        ].join("\u001f")).digest("hex");
        let throttle = this.store.prospectExecutionThrottleBuckets.find(
          (item) =>
            item.id === throttleId
            && item.teamId === scope.run.teamId
            && item.providerCode === ledger.providerCode
            && item.connectionId === ledger.connectionId
        );
        if (!throttle) {
          throttle = {
            id: throttleId,
            teamId: scope.run.teamId,
            providerCode: ledger.providerCode,
            connectionId: ledger.connectionId,
            availableAt: now,
            version: 1,
            updatedAt: now
          };
          this.store.prospectExecutionThrottleBuckets.push(throttle);
        }
        if (validIso(throttle.availableAt) > validIso(now)) {
          scope.attempt.status = "failed";
          scope.attempt.errorCode = "PROVIDER_THROTTLE_DEFERRED";
          scope.attempt.errorMessage = "Provider 调用窗口尚未开放";
          scope.attempt.retryable = true;
          scope.attempt.retryAfterAt = throttle.availableAt;
          scope.attempt.finishedAt = now;
          scope.attempt.version += 1;
          scope.checkpoint.retryAfterAt = throttle.availableAt;
          scope.checkpoint.updatedAt = now;
          scope.checkpoint.version += 1;
          scope.job.status = "retry_scheduled";
          scope.job.nextAttemptAt = throttle.availableAt;
          scope.job.errorCode = scope.attempt.errorCode;
          scope.job.errorMessage = scope.attempt.errorMessage;
          scope.shard.status = "retry_scheduled";
          scope.shard.updatedAt = now;
          this.releaseLease(
            scope.lease,
            now,
            "PROVIDER_THROTTLE_DEFERRED"
          );
          return {
            value: {
              ready: false as const,
              retryAfterAt: throttle.availableAt
            },
            rollback: () => restore(this.store, before)
          };
        }

        throttle.availableAt = plusMilliseconds(
          now,
          this.throttleIntervalMs
        );
        throttle.version += 1;
        throttle.updatedAt = now;
        scope.checkpoint.checkpointCallCount += 1;
        scope.checkpoint.totalCallCount += 1;
        scope.checkpoint.retryAfterAt = "";
        scope.checkpoint.updatedAt = now;
        scope.checkpoint.version += 1;
        scope.job.attemptCount += 1;
        scope.attempt.status = "request_started";
        scope.attempt.checkpointNo = ledger.checkpointNo;
        scope.attempt.checkpointCallNo = checkpointCallNo;
        scope.attempt.providerAttemptNo = scope.job.attemptCount;
        scope.attempt.requestHash = ledger.requestHash;
        scope.attempt.startedAt = now;
        scope.attempt.version += 1;
        scope.lease.requestStartedAt = now;
        scope.lease.version += 1;
        const dispatchNo =
          this.store.prospectProviderRequestDispatches.reduce(
            (highest, item) =>
              item.teamId === ledger.teamId
                && item.ledgerId === ledger.id
                ? Math.max(highest, item.dispatchNo)
                : highest,
            0
          ) + 1;
        const dispatch: ProspectProviderRequestDispatch = {
          id: `pprd_${randomUUID()}`,
          ledgerId: ledger.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          runId: ledger.runId,
          shardId: ledger.shardId,
          attemptId: scope.attempt.id,
          dispatchNo,
          operation: "dispatch",
          status: "started",
          idempotencyKey: ledger.idempotencyKey,
          requestHash: ledger.requestHash,
          replayed: false,
          providerExecuted: false,
          externalRequestId: "",
          responseHash: "",
          errorCode: "",
          startedAt: now,
          confirmedAt: "",
          finishedAt: "",
          version: 1
        };
        const previousStatus = ledger.status;
        ledger.status = "dispatch_started";
        ledger.dispatchStartedAt = now;
        ledger.updatedAt = now;
        ledger.version += 1;
        const dispatchDetail = {
          contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          requestHash: ledger.requestHash,
          idempotencyKey: ledger.idempotencyKey,
          dispatchNo,
          status: ledger.status
        };
        this.store.prospectProviderRequestDispatches.push(dispatch);
        this.store.prospectProviderRequestEvents.push({
          id: `ppre_${randomUUID()}`,
          ledgerId: ledger.id,
          dispatchId: dispatch.id,
          attemptId: scope.attempt.id,
          teamId: ledger.teamId,
          ownerId: ledger.ownerId,
          sequence: ledger.version,
          eventType: "dispatch_started",
          fromStatus: previousStatus,
          toStatus: ledger.status,
          detailHash: sha256CanonicalJson(dispatchDetail),
          createdAt: now
        });
        appendExecutionEvent(this.store, {
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          runId: scope.run.id,
          shardId: scope.shard.id,
          jobId: scope.job.id,
          eventType: "request_started",
          kernelEpoch: scope.lease.kernelEpoch,
          runEpoch: scope.lease.runEpoch,
          fenceToken: scope.lease.fenceToken,
          detail: {
            checkpointNo: scope.attempt.checkpointNo,
            checkpointCallNo: scope.attempt.checkpointCallNo,
            providerAttemptNo: scope.attempt.providerAttemptNo,
            requestHash: ledger.requestHash,
            ledgerId: ledger.id,
            dispatchId: dispatch.id
          },
          createdAt: now
        });
        return {
          value: {
            ready: true as const,
            ledger: structuredClone(ledger),
            dispatch: structuredClone(dispatch),
            dispatchRequest: structuredClone(expectedDispatchRequest),
            providerRequest: structuredClone(expectedProviderRequest)
          },
          rollback: () => restore(this.store, before)
        };
      }
    );
  }

export async function dispatchPreparedProviderRequestImpl(this: ProspectExecutionKernel, provider: ProspectExecutionProviderDispatcher,
    input: {
      leaseId: string;
      claimToken: string;
      ledgerId: string;
      now?: string;
    }) {
    const now = input.now || new Date().toISOString();
    const persisted = this.persistedProviderResponse(input);
    if (persisted) return persisted;
    const startedAtMonotonic = performance.now();
    const started = await this.startPreparedProviderDispatch({
      ...input,
      now
    });
    if (!started.ready) {
      return {
        kind: "throttled" as const,
        retryAfterAt: started.retryAfterAt
      } satisfies DispatchPreparedProviderRequestDeferred;
    }
    let response: FakeProspectProviderResponse;
    try {
      response = await provider.dispatch(
        started.dispatchRequest,
        started.providerRequest
      );
    } catch (error) {
      const unknownAt = plusMilliseconds(
        now,
        Math.max(1, Math.ceil(performance.now() - startedAtMonotonic))
      );
      const providerErrorCode = typeof error === "object"
        && error !== null
        && "code" in error
        ? String((error as { code?: unknown }).code || "UNCLASSIFIED")
          .replace(/[^a-zA-Z0-9_.-]/g, "_")
          .slice(0, 80)
        : "UNCLASSIFIED";
      await persistMutation(this.store, () => {
        const before = snapshot(this.store);
        this.terminateProviderRequestAsOutcomeUnknown({
          leaseId: input.leaseId,
          claimToken: input.claimToken,
          now: unknownAt,
          reason: `provider_dispatch_exception:${providerErrorCode}`
        });
        return {
          value: undefined,
          rollback: () => restore(this.store, before)
        };
      });
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_OUTCOME_UNKNOWN",
        "Provider 请求已派发但结果无法安全确认，系统不会自动重试"
      );
    }
    const confirmedAt = plusMilliseconds(
      now,
      Math.max(1, Math.ceil(performance.now() - startedAtMonotonic))
    );
    return this.persistPreparedProviderResponse({
      leaseId: input.leaseId,
      claimToken: input.claimToken,
      ledgerId: input.ledgerId,
      response,
      now: confirmedAt
    });
  }

export function settlePreparedProviderRequestsBeforeDispatchImpl(this: ProspectExecutionKernel, run: ProspectSearchRun,
    now: string) {
    for (const ledger of this.store.prospectProviderRequestLedgers) {
      if (ledger.teamId !== run.teamId
        || ledger.ownerId !== run.ownerId
        || ledger.runId !== run.id
        || ledger.status !== "prepared") {
        continue;
      }
      const bindings = this.store.prospectProviderRequestAttemptBindings
        .filter((item) =>
          item.teamId === ledger.teamId
          && item.ownerId === ledger.ownerId
          && item.ledgerId === ledger.id
        )
        .sort((left, right) => left.bindingNo - right.bindingNo);
      const attemptId = bindings.at(-1)?.attemptId
        || ledger.originAttemptId;
      const settlement = {
        contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
        ledgerId: ledger.id,
        requestHash: ledger.requestHash,
        settlementKind: "cancelled_before_dispatch",
        settledAt: now
      } as const;
      const previousStatus = ledger.status;
      ledger.status = "settled";
      ledger.settlementKind = "cancelled_before_dispatch";
      ledger.settlementHash = sha256CanonicalJson(settlement);
      ledger.errorCode = "CANCELLED_BY_USER";
      ledger.settledAt = now;
      ledger.updatedAt = now;
      ledger.version += 1;
      const event: ProspectProviderRequestEvent = {
        id: `ppre_${randomUUID()}`,
        ledgerId: ledger.id,
        dispatchId: "",
        attemptId,
        teamId: ledger.teamId,
        ownerId: ledger.ownerId,
        sequence: ledger.version,
        eventType: "settled",
        fromStatus: previousStatus,
        toStatus: ledger.status,
        detailHash: sha256CanonicalJson(settlement),
        createdAt: now
      };
      this.store.prospectProviderRequestEvents.push(event);
    }
  }

export function transitionProviderDispatchOutcomeUnknownImpl(this: ProspectExecutionKernel, input: {
    lease: ProspectExecutionLease;
    attempt: ProspectExecutionAttempt;
    now: string;
    reason: string;
  }) {
    const dispatches = this.store.prospectProviderRequestDispatches.filter(
      (item) =>
        item.teamId === input.lease.teamId
        && item.ownerId === input.lease.ownerId
        && item.runId === input.lease.runId
        && item.shardId === input.lease.shardId
        && item.attemptId === input.attempt.id
        && (item.status === "started" || item.status === "confirmed")
    );
    if (!dispatches.length) return false;
    if (dispatches.length !== 1) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_DISPATCH_CONFLICT",
        "同一执行尝试存在多个未结算的 Provider 派发"
      );
    }
    const dispatch = dispatches[0]!;
    const ledger = this.store.prospectProviderRequestLedgers.find((item) =>
      item.id === dispatch.ledgerId
      && item.teamId === dispatch.teamId
      && item.ownerId === dispatch.ownerId
      && item.runId === dispatch.runId
      && item.shardId === dispatch.shardId
      && (item.status === "dispatch_started"
        || item.status === "dispatch_confirmed")
    );
    const binding =
      this.store.prospectProviderRequestAttemptBindings.find((item) =>
        item.teamId === dispatch.teamId
        && item.ownerId === dispatch.ownerId
        && item.ledgerId === dispatch.ledgerId
        && item.attemptId === input.attempt.id
      );
    if (!ledger || !binding
      || ledger.requestHash !== dispatch.requestHash
      || ledger.idempotencyKey !== dispatch.idempotencyKey) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_DISPATCH_SCOPE_INVALID",
        "Provider 派发记录与请求账本或执行尝试不一致"
      );
    }
    const previousStatus = ledger.status;
    const unknownReason = input.reason.slice(0, 500);
    dispatch.status = "outcome_unknown";
    dispatch.errorCode = "REQUEST_OUTCOME_UNKNOWN";
    dispatch.finishedAt = input.now;
    dispatch.version += 1;
    ledger.status = "outcome_unknown";
    ledger.unknownReason = unknownReason;
    ledger.errorCode = "REQUEST_OUTCOME_UNKNOWN";
    ledger.unknownAt = input.now;
    ledger.updatedAt = input.now;
    ledger.version += 1;
    const detail = {
      contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
      ledgerId: ledger.id,
      dispatchId: dispatch.id,
      requestHash: ledger.requestHash,
      previousStatus,
      status: ledger.status,
      reason: unknownReason
    };
    this.store.prospectProviderRequestEvents.push({
      id: `ppre_${randomUUID()}`,
      ledgerId: ledger.id,
      dispatchId: dispatch.id,
      attemptId: input.attempt.id,
      teamId: ledger.teamId,
      ownerId: ledger.ownerId,
      sequence: ledger.version,
      eventType: "outcome_unknown",
      fromStatus: previousStatus,
      toStatus: "outcome_unknown",
      detailHash: sha256CanonicalJson(detail),
      createdAt: input.now
    });
    return true;
  }

export function terminateProviderRequestAsOutcomeUnknownImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    now: string;
    reason: string;
  }) {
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
    if (lease.status !== "active") {
      const attempt = this.store.prospectExecutionAttempts.find((item) =>
        item.leaseId === lease.id
        && item.teamId === lease.teamId
        && item.jobId === lease.jobId
      );
      const dispatch =
        this.store.prospectProviderRequestDispatches.find((item) =>
          item.teamId === lease.teamId
          && item.ownerId === lease.ownerId
          && item.runId === lease.runId
          && item.shardId === lease.shardId
          && item.attemptId === attempt?.id
          && item.status === "outcome_unknown"
        );
      const ledger = dispatch
        ? this.store.prospectProviderRequestLedgers.find((item) =>
            item.id === dispatch.ledgerId
            && item.teamId === dispatch.teamId
            && item.ownerId === dispatch.ownerId
            && item.status === "outcome_unknown"
          )
        : null;
      if (attempt?.status === "request_outcome_unknown"
        && dispatch
        && ledger) {
        return;
      }
      throw new ProspectExecutionKernelError(
        "EXECUTION_LEASE_NOT_ACTIVE",
        "执行租约已经失效且不存在可复用的结果未知事实"
      );
    }
    const run = this.store.prospectSearchRuns.find((item) =>
      item.id === lease.runId
      && item.teamId === lease.teamId
      && item.ownerId === lease.ownerId
    );
    const shard = this.store.prospectRunShards.find((item) =>
      item.id === lease.shardId
      && item.runId === lease.runId
      && item.teamId === lease.teamId
    );
    const job = this.store.agentJobs.find((item) =>
      item.id === lease.jobId
      && item.teamId === lease.teamId
      && item.ownerId === lease.ownerId
      && item.jobType === PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
    );
    const attempt = this.store.prospectExecutionAttempts.find((item) =>
      item.leaseId === lease.id
      && item.teamId === lease.teamId
      && item.jobId === lease.jobId
    );
    const checkpoint = this.store.prospectExecutionCheckpoints.find((item) =>
      item.teamId === lease.teamId
      && item.runId === lease.runId
      && item.shardId === lease.shardId
      && item.jobId === lease.jobId
    );
    if (!run || !shard || !job || !attempt || !checkpoint
      || attempt.status !== "request_started"
      || !lease.requestStartedAt) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_DISPATCH_SCOPE_INVALID",
        "Provider 派发中断时的运行、分片或尝试状态无效"
      );
    }
    if (!this.transitionProviderDispatchOutcomeUnknown({
      lease,
      attempt,
      now: input.now,
      reason: input.reason
    })) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_DISPATCH_MISSING",
        "Provider 派发中断时缺少持久化派发事实"
      );
    }
    const cancelled = run.status === "cancel_requested"
      && run.executionEpoch === lease.runEpoch + 1;
    lease.status = "released";
    lease.releasedAt = input.now;
    lease.releaseReason = cancelled
      ? "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
      : "REQUEST_OUTCOME_UNKNOWN";
    lease.version += 1;
    attempt.status = "request_outcome_unknown";
    attempt.errorCode = "REQUEST_OUTCOME_UNKNOWN";
    attempt.errorMessage = safeMessage(attempt.errorCode);
    attempt.retryable = false;
    attempt.finishedAt = input.now;
    attempt.version += 1;
    job.status = cancelled ? "cancelled" : "failed";
    job.nextAttemptAt = "";
    job.finishedAt = input.now;
    job.errorCode = cancelled
      ? "CANCELLED_BY_USER"
      : "REQUEST_OUTCOME_UNKNOWN";
    job.errorMessage = cancelled
      ? "任务已由用户取消"
      : safeMessage(job.errorCode);
    shard.status = cancelled
      ? "cancelled"
      : checkpoint.acceptedCount > 0
        ? "partial_success"
        : "failed";
    shard.updatedAt = input.now;
    appendExecutionEvent(this.store, {
      teamId: lease.teamId,
      ownerId: lease.ownerId,
      runId: lease.runId,
      shardId: lease.shardId,
      jobId: lease.jobId,
      eventType: "lease_recovered",
      kernelEpoch: this.kernelEpoch,
      runEpoch: run.executionEpoch,
      fenceToken: lease.fenceToken,
      detail: {
        reason: lease.releaseReason,
        source: "provider_dispatch_exception"
      },
      createdAt: input.now
    });
    this.finishRunIfTerminal(run, input.now);
    this.settlePauseIfReady(run, input.now);
  }

export function providerConnectionIdImpl(this: ProspectExecutionKernel, input: {
    teamId: string;
    ownerId: string;
    providerCode: string;
  }) {
    if (!this.allowPersistedRuns) {
      return `fake:${input.providerCode}`;
    }
    return this.store.providerConnections.find((item) =>
      item.providerId === input.providerCode
      && item.teamId === input.teamId
      && item.ownerId === input.ownerId
      && item.scope === "personal"
      && item.status === "active"
    )?.id || `builtin:${input.providerCode}`;
  }

export function providerRequestQuotaImpl(this: ProspectExecutionKernel, input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    checkpoint: ProspectExecutionCheckpoint;
  }) {
    const localRemaining = Math.max(
      0,
      input.shard.resultLimit - input.checkpoint.acceptedCount
    );
    // Preserve the old per-source behaviour for legacy snapshots that do not
    // carry a frozen run-level target.
    if (input.run.executionSnapshot.globalResultLimit === undefined) {
      return localRemaining;
    }
    const target = this.runGlobalResultLimit(input.run);
    const globalRemaining = Math.max(
      0,
      target - this.runAcceptedCount(input.run)
    );
    if (!globalRemaining || !localRemaining) return 0;

    const allShards = this.store.prospectRunShards
      .filter((item) => item.teamId === input.run.teamId && item.runId === input.run.id);
    // Retry-scheduled sources are temporarily left out of the split. They can
    // rejoin on their next attempt and receive whatever quota remains then.
    const eligible = allShards
      .filter((item) =>
        item.id === input.shard.id
        || item.status === "queued"
        || item.status === "running"
      )
      .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id));
    const index = eligible.findIndex((item) => item.id === input.shard.id);
    if (index < 0) return 0;
    const base = Math.floor(globalRemaining / eligible.length);
    const remainder = globalRemaining % eligible.length;
    const fairShare = base + (index < remainder ? 1 : 0);
    return Math.min(localRemaining, fairShare);
  }
