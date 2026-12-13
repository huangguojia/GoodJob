// kernel 方法实现（第 4/5 组）：run 的启动、领取、请求开始/完成/失败、暂停恢复取消与心跳。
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
import {
  PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
} from "../agent-jobs.js";
import {
  validateProspectRunQueueBridge
} from "../prospect-run-queue-bridge.js";
import { canonicalJsonStringify } from "../canonical-json.js";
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
import { KERNEL_STATE_ID, appendExecutionEvent, appendRunStartedEvent, appendRunTransitionEvent, detailHash, persistMutation, plusMilliseconds, restore, snapshot, validIso } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";
import type { BeginRequestResult, CompletePageResult, FailRequestResult, ProspectExecutionClaim } from "./types.js";

export async function startImpl(this: ProspectExecutionKernel, now = new Date().toISOString()) {
    validIso(now);
    this.verifyAllowedRunsExist();
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const previousEpoch = this.store.prospectExecutionKernelStates.reduce(
        (highest, state) => Math.max(highest, state.kernelEpoch),
        0
      );
      this.kernelEpoch = previousEpoch + 1;
      const state = {
        id: KERNEL_STATE_ID,
        kernelEpoch: this.kernelEpoch,
        instanceId: this.instanceId,
        startedAt: now,
        updatedAt: now
      } as const;
      this.store.prospectExecutionKernelStates.splice(
        0,
        this.store.prospectExecutionKernelStates.length,
        state
      );
      this.recoverLeasesInMutation(now, true);
      return {
        value: structuredClone(state),
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function claimNextImpl(this: ProspectExecutionKernel, now = new Date().toISOString()) {
    this.assertStarted();
    validIso(now);
    // 空闲短路：没有可领取的候选时不进事务，避免每个轮询周期都全量重读 + 深拷贝。
    if (!this.claimableCandidates(now).length) return null;
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const candidates = this.claimableCandidates(now);
      for (const selected of candidates) {
        if (selected.run.status !== "queued" && selected.run.status !== "running") {
          continue;
        }
        if (selected.run.executionSnapshot.globalResultLimit !== undefined
          && this.runAcceptedCount(selected.run)
            >= this.runGlobalResultLimit(selected.run)) {
          this.finishQueuedShardsAtGlobalLimit(selected.run, now);
          continue;
        }
        validateProspectRunQueueBridge(this.store, selected.run);
        let checkpoint = this.store.prospectExecutionCheckpoints.find(
          (item) =>
            item.teamId === selected.run.teamId
            && item.runId === selected.run.id
            && item.shardId === selected.shard.id
        );
        let initialCursor = "";
        if (!checkpoint) {
          const connectionId = this.providerConnectionId({
            teamId: selected.run.teamId,
            ownerId: selected.run.ownerId,
            providerCode: selected.shard.providerCode
          });
          const sourcePosition = this.sourcePositionScope({
            run: selected.run,
            shard: selected.shard,
            connectionId
          }).position;
          if (sourcePosition?.status === "exhausted") {
            checkpoint = this.createCheckpoint({
              run: selected.run,
              shard: selected.shard,
              job: selected.job,
              now,
              completionReason: "SOURCE_POSITION_EXHAUSTED"
            });
            selected.shard.status = "succeeded_empty";
            selected.shard.updatedAt = now;
            selected.job.status = "succeeded";
            selected.job.startedAt = selected.job.startedAt || now;
            selected.job.finishedAt = now;
            selected.job.nextAttemptAt = "";
            selected.job.errorCode = "";
            selected.job.errorMessage = "";
            appendExecutionEvent(this.store, {
              teamId: selected.run.teamId,
              ownerId: selected.run.ownerId,
              runId: selected.run.id,
              shardId: selected.shard.id,
              jobId: selected.job.id,
              eventType: "shard_completed",
              kernelEpoch: this.kernelEpoch,
              runEpoch: selected.run.executionEpoch,
              fenceToken: 0,
              detail: {
                status: "succeeded_empty",
                acceptedCount: 0,
                errorCode: ""
              },
              createdAt: now
            });
            this.finishRunIfTerminal(selected.run, now);
            validateProspectRunQueueBridge(this.store, selected.run);
            continue;
          }
          if (sourcePosition?.status === "continuable") {
            initialCursor =
              this.decryptSourcePositionCursor(sourcePosition);
          }
        }

        const previousStatus = selected.run.status;
        const previousRevision = selected.run.revision;
        if (selected.run.status === "queued") {
          selected.run.status = "running";
          selected.run.revision += 1;
          selected.run.updatedAt = now;
          appendRunStartedEvent(
            this.store,
            selected.run,
            previousStatus,
            previousRevision,
            now
          );
        }
        selected.shard.status = "running";
        selected.shard.updatedAt = now;
        selected.job.status = "running";
        selected.job.startedAt = selected.job.startedAt || now;
        selected.job.finishedAt = "";
        selected.job.nextAttemptAt = "";
        selected.job.errorCode = "";
        selected.job.errorMessage = "";

        checkpoint ||= this.createCheckpoint({
          run: selected.run,
          shard: selected.shard,
          job: selected.job,
          now,
          cursor: initialCursor
        });
        const localRemaining = Math.max(
          0,
          selected.shard.resultLimit - checkpoint.acceptedCount
        );
        if (selected.run.executionSnapshot.globalResultLimit !== undefined
          && this.providerRequestQuota({
            run: selected.run,
            shard: selected.shard,
            checkpoint
          }) <= 0) {
          if (localRemaining === 0) {
            checkpoint.completionReason = "SEARCH_LIMIT_REACHED";
            checkpoint.updatedAt = now;
            checkpoint.version += 1;
            selected.shard.status = checkpoint.acceptedCount > 0
              ? "succeeded"
              : "succeeded_empty";
            selected.shard.updatedAt = now;
            selected.job.status = "succeeded";
            selected.job.nextAttemptAt = "";
            selected.job.finishedAt = now;
            selected.job.startedAt = selected.job.startedAt || now;
            selected.job.errorCode = "";
            selected.job.errorMessage = "";
            this.finishRunIfTerminal(selected.run, now);
            continue;
          }
          // This source has no share in the current round. Let the source
          // with a positive share run first; a failed/empty source will then
          // naturally return the unused quota to this source.
          selected.shard.status = "queued";
          selected.shard.updatedAt = now;
          selected.job.status = "queued";
          selected.job.nextAttemptAt = "";
          selected.job.startedAt = "";
          selected.job.finishedAt = "";
          continue;
        }
        const fenceToken = this.store.prospectExecutionLeases.reduce(
          (highest, lease) =>
            lease.teamId === selected.run.teamId
              && lease.jobId === selected.job.id
              ? Math.max(highest, lease.fenceToken)
              : highest,
          0
        ) + 1;
        const claimToken = randomBytes(32).toString("hex");
        const lease: ProspectExecutionLease = {
          id: `pexls_${randomUUID()}`,
          teamId: selected.run.teamId,
          ownerId: selected.run.ownerId,
          runId: selected.run.id,
          shardId: selected.shard.id,
          jobId: selected.job.id,
          kernelEpoch: this.kernelEpoch,
          runEpoch: selected.run.executionEpoch,
          fenceToken,
          claimTokenHmac: "",
          workerId: this.workerId,
          status: "active",
          claimedAt: now,
          heartbeatAt: now,
          expiresAt: plusMilliseconds(now, this.leaseMs),
          deadlineAt: plusMilliseconds(now, this.deadlineMs),
          requestStartedAt: "",
          releasedAt: "",
          releaseReason: "",
          version: 1
        };
        lease.claimTokenHmac = this.claimTokenHmac(lease, claimToken);
        this.store.prospectExecutionLeases.push(lease);
        const attempt: ProspectExecutionAttempt = {
          id: `pexat_${randomUUID()}`,
          teamId: lease.teamId,
          ownerId: lease.ownerId,
          runId: lease.runId,
          shardId: lease.shardId,
          jobId: lease.jobId,
          leaseId: lease.id,
          providerCode: selected.shard.providerCode,
          checkpointNo: checkpoint.checkpointNo,
          checkpointCallNo: 0,
          providerAttemptNo: 0,
          status: "claimed",
          requestHash: "",
          responseHash: "",
          errorCode: "",
          errorMessage: "",
          retryable: false,
          retryAfterAt: "",
          usageJson: "",
          costKind: "unknown",
          costAmount: null,
          currency: "",
          startedAt: "",
          finishedAt: "",
          createdAt: now,
          version: 1
        };
        this.store.prospectExecutionAttempts.push(attempt);
        appendExecutionEvent(this.store, {
          teamId: lease.teamId,
          ownerId: lease.ownerId,
          runId: lease.runId,
          shardId: lease.shardId,
          jobId: lease.jobId,
          eventType: "lease_claimed",
          kernelEpoch: lease.kernelEpoch,
          runEpoch: lease.runEpoch,
          fenceToken: lease.fenceToken,
          detail: {
            workerId: lease.workerId,
            expiresAt: lease.expiresAt,
            deadlineAt: lease.deadlineAt
          },
          createdAt: now
        });
        validateProspectRunQueueBridge(this.store, selected.run);
        return {
          value: {
            lease: structuredClone(lease),
            attempt: structuredClone(attempt),
            claimToken,
            run: structuredClone(selected.run),
            shard: structuredClone(selected.shard),
            job: structuredClone(selected.job)
          } satisfies ProspectExecutionClaim,
          rollback: () => restore(this.store, before)
        };
      }
      return {
        value: null,
        rollback: () => restore(this.store, before)
      };
    });
  }

export function claimableCandidatesImpl(this: ProspectExecutionKernel, now: string) {
    return this.store.prospectRunQueueChildBindings
        .map((binding) => {
          const run = this.store.prospectSearchRuns.find((item) =>
            item.id === binding.runId
            && item.teamId === binding.teamId
            && item.ownerId === binding.ownerId
          );
          const shard = this.store.prospectRunShards.find((item) =>
            item.id === binding.shardId
            && item.runId === binding.runId
            && item.teamId === binding.teamId
          );
          const job = this.store.agentJobs.find((item) =>
            item.id === binding.jobId
            && item.teamId === binding.teamId
            && item.ownerId === binding.ownerId
            && item.jobType === PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
          );
          return run && shard && job ? { binding, run, shard, job } : null;
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .filter(({ run, shard, job }) =>
          this.isRunAllowed(run.id)
          && (run.status === "queued" || run.status === "running")
          && (shard.status === "queued"
            || shard.status === "retry_scheduled")
          && (job.status === "queued" || job.status === "retry_scheduled")
          && (!job.nextAttemptAt
            || validIso(job.nextAttemptAt) <= validIso(now))
          && !this.store.prospectExecutionLeases.some((lease) =>
            lease.runId === run.id && lease.status === "active"
          )
        )
        .sort((left, right) => {
          const leftCheckpoint = this.store.prospectExecutionCheckpoints.find((item) =>
            item.teamId === left.run.teamId
            && item.runId === left.run.id
            && item.shardId === left.shard.id
          );
          const rightCheckpoint = this.store.prospectExecutionCheckpoints.find((item) =>
            item.teamId === right.run.teamId
            && item.runId === right.run.id
            && item.shardId === right.shard.id
          );
          const roundRobinOrder = left.run.executionSnapshot.globalResultLimit !== undefined
            ? (leftCheckpoint?.totalCallCount || 0)
              - (rightCheckpoint?.totalCallCount || 0)
            : 0;
          return left.run.createdAt.localeCompare(right.run.createdAt)
            || roundRobinOrder
            || left.shard.position - right.shard.position
            || left.job.id.localeCompare(right.job.id);
        });
  }

export async function beginRequestImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<BeginRequestResult>(this.store, () => {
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
          "暂停请求已生效，不能再发起新的 Provider 请求"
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
      const connectionId = `fake:${scope.shard.providerCode}`;
      const throttleId = createHash("sha256").update([
        scope.run.teamId,
        scope.shard.providerCode,
        connectionId
      ].join("\u001f")).digest("hex");
      let throttle = this.store.prospectExecutionThrottleBuckets.find(
        (item) =>
          item.id === throttleId
          && item.teamId === scope.run.teamId
          && item.providerCode === scope.shard.providerCode
          && item.connectionId === connectionId
      );
      if (!throttle) {
        throttle = {
          id: throttleId,
          teamId: scope.run.teamId,
          providerCode: scope.shard.providerCode,
          connectionId,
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
        this.releaseLease(scope.lease, now, "PROVIDER_THROTTLE_DEFERRED");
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
      const requestHash = detailHash({
        executionSnapshotHash: scope.run.executionSnapshotHash,
        providerCode: scope.shard.providerCode,
        checkpointNo: scope.checkpoint.checkpointNo,
        checkpointCallNo: scope.checkpoint.checkpointCallCount,
        cursorHash: scope.checkpoint.cursorHash,
        runEpoch: scope.run.executionEpoch
      });
      scope.attempt.status = "request_started";
      scope.attempt.checkpointNo = scope.checkpoint.checkpointNo;
      scope.attempt.checkpointCallNo =
        scope.checkpoint.checkpointCallCount;
      scope.attempt.providerAttemptNo = scope.job.attemptCount;
      scope.attempt.requestHash = requestHash;
      scope.attempt.startedAt = now;
      scope.lease.requestStartedAt = now;
      scope.attempt.version += 1;
      scope.lease.version += 1;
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
          requestHash
        },
        createdAt: now
      });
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
      return {
        value: {
          ready: true as const,
          request: {
            runId: scope.run.id,
            shardId: scope.shard.id,
            providerCode: scope.shard.providerCode,
            checkpointNo: scope.attempt.checkpointNo,
            checkpointCallNo: scope.attempt.checkpointCallNo,
            cursor,
            requestHash
          },
          attempt: structuredClone(scope.attempt)
        },
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function completePageImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    result: FakeProspectProviderSuccess;
    responseHash: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<CompletePageResult>(this.store, () => {
      const before = snapshot(this.store);
      const scope = this.activeLease({
        leaseId: input.leaseId,
        claimToken: input.claimToken,
        now,
        allowCancelledEpoch: true
      });
      if (scope.attempt.status !== "request_started") {
        throw new ProspectExecutionKernelError(
          "EXECUTION_REQUEST_NOT_STARTED",
          "Provider 请求尚未开始或已经结算"
        );
      }
      scope.attempt.responseHash = input.responseHash;
      scope.attempt.usageJson = canonicalJsonStringify(input.result.usage);
      scope.attempt.costKind = input.result.cost.kind;
      scope.attempt.costAmount = input.result.cost.amount;
      scope.attempt.currency = input.result.cost.currency;
      scope.attempt.finishedAt = now;
      scope.attempt.version += 1;
      if (scope.cancelledEpoch) {
        scope.attempt.status = "cancelled_late";
        scope.attempt.errorCode = "CANCELLED_BY_USER";
        scope.attempt.errorMessage = "取消已生效，迟到响应仅保留审计事实";
        scope.job.status = "cancelled";
        scope.job.nextAttemptAt = "";
        scope.job.finishedAt = now;
        scope.job.errorCode = "CANCELLED_BY_USER";
        scope.job.errorMessage = "任务已由用户取消";
        scope.shard.status = "cancelled";
        scope.shard.updatedAt = now;
        this.releaseLease(scope.lease, now, "CANCELLED_LATE_RESPONSE");
        this.finishRunIfTerminal(scope.run, now);
        return {
          value: {
            accepted: false,
            lateCancellation: true,
            runStatus: scope.run.status,
            shardStatus: scope.shard.status
          },
          rollback: () => restore(this.store, before)
        };
      }

      const requestedResultLimit = this.providerRequestQuota({
        run: scope.run,
        shard: scope.shard,
        checkpoint: scope.checkpoint
      });
      const globalRemaining = scope.run.executionSnapshot.globalResultLimit === undefined
        ? Number.MAX_SAFE_INTEGER
        : Math.max(
            0,
            this.runGlobalResultLimit(scope.run) - this.runAcceptedCount(scope.run)
          );
      const remaining = Math.max(
        0,
        Math.min(
          scope.shard.resultLimit - scope.checkpoint.acceptedCount,
          requestedResultLimit,
          globalRemaining
        )
      );
      const acceptedCount = Math.min(
        remaining,
        Math.trunc(input.result.acceptedCount)
      );
      const partial = input.result.partial
        || (scope.run.executionSnapshot.globalResultLimit === undefined
          && acceptedCount !== input.result.acceptedCount);
      scope.attempt.status = "succeeded";
      const page: ProspectExecutionPage = {
        id: `pexpg_${randomUUID()}`,
        teamId: scope.run.teamId,
        ownerId: scope.run.ownerId,
        runId: scope.run.id,
        shardId: scope.shard.id,
        jobId: scope.job.id,
        attemptId: scope.attempt.id,
        providerCode: scope.shard.providerCode,
        checkpointNo: scope.attempt.checkpointNo,
        pageSequence: scope.checkpoint.pageSequence + 1,
        payloadHash: input.responseHash,
        acceptedCount,
        rawCount: Math.trunc(input.result.rawCount),
        invalidCount: Math.trunc(input.result.invalidCount),
        duplicateCount: Math.trunc(input.result.duplicateCount),
        partial,
        createdAt: now
      };
      this.store.prospectExecutionPages.push(page);
      scope.checkpoint.pageSequence = page.pageSequence;
      scope.checkpoint.acceptedCount += page.acceptedCount;
      scope.checkpoint.rawCount += page.rawCount;
      scope.checkpoint.invalidCount += page.invalidCount;
      scope.checkpoint.duplicateCount += page.duplicateCount;
      scope.checkpoint.partial ||= page.partial;
      scope.checkpoint.lastErrorCode = "";
      scope.checkpoint.lastErrorMessage = "";
      scope.checkpoint.retryAfterAt = "";
      const reachedLimit = scope.checkpoint.pageSequence
          >= scope.shard.pageLimit
        || scope.checkpoint.acceptedCount >= scope.shard.resultLimit
        || (scope.run.executionSnapshot.globalResultLimit !== undefined
          && this.runAcceptedCount(scope.run)
            >= this.runGlobalResultLimit(scope.run));
      const naturalEnd = !input.result.hasMore || reachedLimit;
      if (!naturalEnd) {
        const nextCheckpointNo = scope.checkpoint.checkpointNo + 1;
        const encryptedCursor = this.encryptCursor(
          input.result.cursor,
          {
            teamId: scope.run.teamId,
            runId: scope.run.id,
            shardId: scope.shard.id,
            providerCode: scope.shard.providerCode,
            runEpoch: scope.run.executionEpoch,
            checkpointNo: nextCheckpointNo
          }
        );
        scope.checkpoint.checkpointNo = nextCheckpointNo;
        scope.checkpoint.checkpointCallCount = 0;
        scope.checkpoint.encryptedCursor = encryptedCursor.encrypted;
        scope.checkpoint.cursorHash = encryptedCursor.hash;
      } else {
        scope.checkpoint.encryptedCursor = "";
        scope.checkpoint.cursorHash = "";
        scope.checkpoint.completionReason = reachedLimit
          ? "SEARCH_LIMIT_REACHED"
          : "PROVIDER_EXHAUSTED";
      }
      scope.checkpoint.updatedAt = now;
      scope.checkpoint.version += 1;
      appendExecutionEvent(this.store, {
        teamId: scope.run.teamId,
        ownerId: scope.run.ownerId,
        runId: scope.run.id,
        shardId: scope.shard.id,
        jobId: scope.job.id,
        eventType: "page_accepted",
        kernelEpoch: scope.lease.kernelEpoch,
        runEpoch: scope.lease.runEpoch,
        fenceToken: scope.lease.fenceToken,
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
        const status = scope.checkpoint.partial
          ? "partial_success"
          : scope.checkpoint.acceptedCount > 0
            ? "succeeded"
            : "succeeded_empty";
        this.finishShard({
          run: scope.run,
          shard: scope.shard,
          job: scope.job,
          lease: scope.lease,
          checkpointAcceptedCount: scope.checkpoint.acceptedCount,
          now,
          status
        });
        this.finishQueuedShardsAtGlobalLimit(scope.run, now);
        this.settlePauseIfReady(scope.run, now);
      } else if (scope.run.status === "pause_requested") {
        scope.shard.status = "paused";
        scope.shard.updatedAt = now;
        scope.job.status = "queued";
        scope.job.nextAttemptAt = "";
        this.releaseLease(scope.lease, now, "PAUSED_AFTER_PAGE");
        this.settlePauseIfReady(scope.run, now);
      } else {
        scope.shard.status = "queued";
        scope.shard.updatedAt = now;
        scope.job.status = "queued";
        scope.job.nextAttemptAt = "";
        this.releaseLease(scope.lease, now, "PAGE_ACCEPTED");
      }
      this.upsertSourcePosition({
        run: scope.run,
        shard: scope.shard,
        page,
        connectionId: this.providerConnectionId({
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          providerCode: scope.shard.providerCode
        }),
        cursor: input.result.cursor,
        hasMore: input.result.hasMore,
        now
      });
      return {
        value: {
          accepted: true,
          lateCancellation: false,
          page: structuredClone(page),
          runStatus: scope.run.status,
          shardStatus: scope.shard.status
        },
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function failRequestImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    result: FakeProspectProviderFailure;
    responseHash: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    validIso(now);
    return persistMutation<FailRequestResult>(this.store, () => {
      const before = snapshot(this.store);
      const scope = this.activeLease({
        leaseId: input.leaseId,
        claimToken: input.claimToken,
        now,
        allowCancelledEpoch: true
      });
      if (scope.attempt.status !== "request_started") {
        throw new ProspectExecutionKernelError(
          "EXECUTION_REQUEST_NOT_STARTED",
          "Provider 请求尚未开始或已经结算"
        );
      }
      scope.attempt.responseHash = input.responseHash;
      scope.attempt.usageJson = canonicalJsonStringify(input.result.usage);
      scope.attempt.costKind = input.result.cost.kind;
      scope.attempt.costAmount = input.result.cost.amount;
      scope.attempt.currency = input.result.cost.currency;
      scope.attempt.finishedAt = now;
      scope.attempt.version += 1;
      if (scope.cancelledEpoch) {
        scope.attempt.status = "cancelled_late";
        scope.attempt.errorCode = input.result.errorCode;
        scope.attempt.errorMessage = input.result.errorMessage;
        scope.attempt.retryable = false;
        scope.job.status = "cancelled";
        scope.job.nextAttemptAt = "";
        scope.job.finishedAt = now;
        scope.job.errorCode = "CANCELLED_BY_USER";
        scope.job.errorMessage = "任务已由用户取消";
        scope.shard.status = "cancelled";
        scope.shard.updatedAt = now;
        this.releaseLease(scope.lease, now, "CANCELLED_LATE_FAILURE");
        this.finishRunIfTerminal(scope.run, now);
        return {
          value: {
            retryScheduled: false,
            lateCancellation: true,
            runStatus: scope.run.status,
            shardStatus: scope.shard.status
          },
          rollback: () => restore(this.store, before)
        };
      }
      scope.attempt.status = "failed";
      scope.attempt.errorCode = input.result.errorCode.slice(0, 80);
      scope.attempt.errorMessage = input.result.errorMessage.slice(0, 500);
      scope.attempt.retryable = input.result.retryable;
      const exhausted = scope.checkpoint.checkpointCallCount >= 3;
      if (input.result.retryable && !exhausted) {
        const providerRetryAt = input.result.retryAfterAt
          && validIso(input.result.retryAfterAt) > validIso(now)
          ? input.result.retryAfterAt
          : "";
        const retryAfterAt = providerRetryAt || this.fallbackRetryAt({
          runId: scope.run.id,
          shardId: scope.shard.id,
          checkpointNo: scope.checkpoint.checkpointNo,
          checkpointCallNo: scope.checkpoint.checkpointCallCount,
          now
        });
        scope.attempt.retryAfterAt = retryAfterAt;
        scope.checkpoint.retryAfterAt = retryAfterAt;
        scope.checkpoint.lastErrorCode = scope.attempt.errorCode;
        scope.checkpoint.lastErrorMessage = scope.attempt.errorMessage;
        scope.checkpoint.updatedAt = now;
        scope.checkpoint.version += 1;
        scope.job.status = "retry_scheduled";
        scope.job.nextAttemptAt = retryAfterAt;
        scope.job.finishedAt = "";
        scope.job.errorCode = scope.attempt.errorCode;
        scope.job.errorMessage = scope.attempt.errorMessage;
        scope.shard.status = scope.run.status === "pause_requested"
          ? "paused"
          : "retry_scheduled";
        scope.shard.updatedAt = now;
        this.releaseLease(scope.lease, now, "RETRY_SCHEDULED");
        appendExecutionEvent(this.store, {
          teamId: scope.run.teamId,
          ownerId: scope.run.ownerId,
          runId: scope.run.id,
          shardId: scope.shard.id,
          jobId: scope.job.id,
          eventType: "retry_scheduled",
          kernelEpoch: scope.lease.kernelEpoch,
          runEpoch: scope.lease.runEpoch,
          fenceToken: scope.lease.fenceToken,
          detail: {
            checkpointNo: scope.checkpoint.checkpointNo,
            checkpointCallNo: scope.checkpoint.checkpointCallCount,
            retryAfterAt,
            errorCode: scope.attempt.errorCode
          },
          createdAt: now
        });
        this.settlePauseIfReady(scope.run, now);
        return {
          value: {
            retryScheduled: true,
            lateCancellation: false,
            retryAfterAt,
            runStatus: scope.run.status,
            shardStatus: scope.shard.status
          },
          rollback: () => restore(this.store, before)
        };
      }
      scope.checkpoint.lastErrorCode = scope.attempt.errorCode;
      scope.checkpoint.lastErrorMessage = scope.attempt.errorMessage;
      scope.checkpoint.retryAfterAt = "";
      scope.checkpoint.partial = scope.checkpoint.acceptedCount > 0;
      scope.checkpoint.completionReason = exhausted
        ? "CHECKPOINT_ATTEMPTS_EXHAUSTED"
        : "NON_RETRYABLE_FAILURE";
      scope.checkpoint.updatedAt = now;
      scope.checkpoint.version += 1;
      const status = scope.checkpoint.acceptedCount > 0
        ? "partial_success"
        : "failed";
      this.finishShard({
        run: scope.run,
        shard: scope.shard,
        job: scope.job,
        lease: scope.lease,
        checkpointAcceptedCount: scope.checkpoint.acceptedCount,
        now,
        status,
        errorCode: scope.attempt.errorCode,
        errorMessage: scope.attempt.errorMessage
      });
      this.settlePauseIfReady(scope.run, now);
      return {
        value: {
          retryScheduled: false,
          lateCancellation: false,
          retryAfterAt: "",
          runStatus: scope.run.status,
          shardStatus: scope.shard.status
        },
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function requestPauseImpl(this: ProspectExecutionKernel, runId: string,
    now = new Date().toISOString()) {
    this.assertStarted();
    validIso(now);
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const run = this.store.prospectSearchRuns.find((item) =>
        item.id === runId && this.isRunAllowed(item.id)
      );
      if (!run || (run.status !== "queued" && run.status !== "running")) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PAUSE_STATE_INVALID",
          "当前搜索运行状态不能暂停"
        );
      }
      validateProspectRunQueueBridge(this.store, run);
      const activeLeases = this.store.prospectExecutionLeases.filter((item) =>
        item.teamId === run.teamId
        && item.runId === run.id
        && item.status === "active"
      );
      if (activeLeases.length > 1) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_ACTIVE_LEASE_CONFLICT",
          "同一搜索运行存在多个活动租约"
        );
      }
      const activeLease = activeLeases[0];
      const pendingResponseLedgers =
        this.store.prospectProviderRequestLedgers.filter((item) =>
          item.teamId === run.teamId
          && item.ownerId === run.ownerId
          && item.runId === run.id
          && item.status === "response_received"
        );
      if (pendingResponseLedgers.length > 1
        || (activeLease && pendingResponseLedgers.length)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
          "同一搜索运行存在冲突的活动租约或待结算响应"
        );
      }
      const pendingResponseLedger = pendingResponseLedgers[0];
      const activeRequestInFlight = Boolean(activeLease?.requestStartedAt);
      const settlementOutstanding = Boolean(pendingResponseLedger);
      const requestInFlight =
        activeRequestInFlight || settlementOutstanding;
      if (activeLease && !activeRequestInFlight) {
        const attempt = this.store.prospectExecutionAttempts.find((item) =>
          item.teamId === activeLease.teamId
          && item.leaseId === activeLease.id
          && item.jobId === activeLease.jobId
        );
        if (!attempt || attempt.status !== "claimed") {
          throw new ProspectExecutionKernelError(
            "EXECUTION_ATTEMPT_SCOPE_INVALID",
            "暂停前的执行尝试状态或作用域无效"
          );
        }
        this.releaseLease(activeLease, now, "PAUSED_BEFORE_REQUEST");
        attempt.status = "failed";
        attempt.errorCode = "PAUSED_BEFORE_REQUEST";
        attempt.errorMessage = "Provider 请求尚未发出，租约已安全释放";
        attempt.retryable = true;
        attempt.finishedAt = now;
        attempt.version += 1;
        const activeJob = this.store.agentJobs.find((item) =>
          item.id === activeLease.jobId
          && item.teamId === activeLease.teamId
          && item.ownerId === activeLease.ownerId
        );
        if (!activeJob) {
          throw new ProspectExecutionKernelError(
            "EXECUTION_CHILD_JOB_MISSING",
            "暂停前的执行租约缺少子任务"
          );
        }
        activeJob.status = "queued";
        activeJob.startedAt = "";
        activeJob.nextAttemptAt = "";
        activeJob.finishedAt = "";
        activeJob.errorCode = "";
        activeJob.errorMessage = "";
      }
      const previousStatus = run.status;
      const previousRevision = run.revision;
      const activeShardId = requestInFlight
        ? pendingResponseLedger?.shardId || activeLease?.shardId || ""
        : "";
      for (const shard of this.store.prospectRunShards.filter((item) =>
        item.teamId === run.teamId && item.runId === run.id
      )) {
        if ([
          "cancelled",
          "succeeded",
          "succeeded_empty",
          "partial_success",
          "failed"
        ].includes(shard.status)) {
          continue;
        }
        if (shard.id === activeShardId) {
          shard.status = "pause_requested";
        } else {
          shard.status = "paused";
        }
        shard.updatedAt = now;
      }
      run.status = requestInFlight ? "pause_requested" : "paused";
      run.revision += 1;
      run.updatedAt = now;
      run.pausedAt = requestInFlight ? "" : now;
      appendRunTransitionEvent(this.store, {
        run,
        previousStatus,
        previousRevision,
        eventType: requestInFlight ? "pause_requested" : "paused",
        reason: requestInFlight
          ? "等待当前在途页结算后暂停"
          : "搜索运行已暂停",
        now
      });
      validateProspectRunQueueBridge(this.store, run);
      return {
        value: structuredClone(run),
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function resumeImpl(this: ProspectExecutionKernel, runId: string, now = new Date().toISOString()) {
    this.assertStarted();
    validIso(now);
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const run = this.store.prospectSearchRuns.find((item) =>
        item.id === runId && this.isRunAllowed(item.id)
      );
      if (!run || run.status !== "paused") {
        throw new ProspectExecutionKernelError(
          "EXECUTION_RESUME_STATE_INVALID",
          "只有完全暂停的搜索运行可以恢复"
        );
      }
      if (this.store.prospectExecutionLeases.some((item) =>
        item.teamId === run.teamId
        && item.runId === run.id
        && item.status === "active"
      )) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_RESUME_LEASE_ACTIVE",
          "存在活动租约时不能恢复搜索运行"
        );
      }
      validateProspectRunQueueBridge(this.store, run);
      const previousStatus = run.status;
      const previousRevision = run.revision;
      const previousExecutionEpoch = run.executionEpoch;
      run.status = "queued";
      run.revision += 1;
      run.executionEpoch += 1;
      run.updatedAt = now;
      run.pausedAt = "";
      for (const shard of this.store.prospectRunShards.filter((item) =>
        item.teamId === run.teamId
        && item.runId === run.id
        && item.status === "paused"
      )) {
        const checkpoint = this.store.prospectExecutionCheckpoints.find(
          (item) =>
            item.teamId === run.teamId
            && item.runId === run.id
            && item.shardId === shard.id
        );
        const job = this.childJob(run, shard);
        if (checkpoint?.encryptedCursor) {
          const cursor = this.decryptCursor(
            checkpoint.encryptedCursor,
            checkpoint.cursorHash,
            {
              teamId: run.teamId,
              runId: run.id,
              shardId: shard.id,
              providerCode: shard.providerCode,
              runEpoch: previousExecutionEpoch,
              checkpointNo: checkpoint.checkpointNo
            }
          );
          const encryptedCursor = this.encryptCursor(cursor, {
            teamId: run.teamId,
            runId: run.id,
            shardId: shard.id,
            providerCode: shard.providerCode,
            runEpoch: run.executionEpoch,
            checkpointNo: checkpoint.checkpointNo
          });
          checkpoint.encryptedCursor = encryptedCursor.encrypted;
          checkpoint.cursorHash = encryptedCursor.hash;
        }
        if (checkpoint) {
          checkpoint.runEpoch = run.executionEpoch;
          checkpoint.updatedAt = now;
          checkpoint.version += 1;
        }
        if (checkpoint?.retryAfterAt
          && validIso(checkpoint.retryAfterAt) > validIso(now)) {
          shard.status = "retry_scheduled";
          job.status = "retry_scheduled";
          job.nextAttemptAt = checkpoint.retryAfterAt;
        } else {
          shard.status = "queued";
          job.status = "queued";
          job.nextAttemptAt = "";
          if (checkpoint) checkpoint.retryAfterAt = "";
        }
        shard.updatedAt = now;
      }
      appendRunTransitionEvent(this.store, {
        run,
        previousStatus,
        previousRevision,
        eventType: "resumed",
        reason: "搜索运行已恢复，保留原 checkpoint 与重试时间",
        now
      });
      validateProspectRunQueueBridge(this.store, run);
      return {
        value: structuredClone(run),
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function requestCancelImpl(this: ProspectExecutionKernel, runId: string,
    now = new Date().toISOString()) {
    this.assertStarted();
    validIso(now);
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const run = this.store.prospectSearchRuns.find((item) =>
        item.id === runId && this.isRunAllowed(item.id)
      );
      if (!run || ![
        "queued",
        "running",
        "pause_requested",
        "paused"
      ].includes(run.status)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_CANCEL_STATE_INVALID",
          "当前搜索运行状态不能取消"
        );
      }
      validateProspectRunQueueBridge(this.store, run);
      const activeLeases = this.store.prospectExecutionLeases.filter((item) =>
        item.teamId === run.teamId
        && item.runId === run.id
        && item.status === "active"
      );
      if (activeLeases.length > 1) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_ACTIVE_LEASE_CONFLICT",
          "同一搜索运行存在多个活动租约"
        );
      }
      const activeLease = activeLeases[0];
      const pendingResponseLedgers =
        this.store.prospectProviderRequestLedgers.filter((item) =>
          item.teamId === run.teamId
          && item.ownerId === run.ownerId
          && item.runId === run.id
          && item.status === "response_received"
        );
      if (pendingResponseLedgers.length > 1
        || (activeLease && pendingResponseLedgers.length)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT",
          "同一搜索运行存在冲突的活动租约或待结算响应"
        );
      }
      const pendingResponseLedger = pendingResponseLedgers[0];
      const activeRequestInFlight = Boolean(activeLease?.requestStartedAt);
      const settlementOutstanding = Boolean(pendingResponseLedger);
      const requestInFlight =
        activeRequestInFlight || settlementOutstanding;
      if (!requestInFlight) {
        this.settlePreparedProviderRequestsBeforeDispatch(run, now);
      }
      if (activeLease && !activeRequestInFlight) {
        const attempt = this.store.prospectExecutionAttempts.find((item) =>
          item.teamId === activeLease.teamId
          && item.leaseId === activeLease.id
          && item.jobId === activeLease.jobId
        );
        if (!attempt || attempt.status !== "claimed") {
          throw new ProspectExecutionKernelError(
            "EXECUTION_ATTEMPT_SCOPE_INVALID",
            "取消前的执行尝试状态或作用域无效"
          );
        }
        this.releaseLease(activeLease, now, "CANCELLED_BEFORE_REQUEST");
        attempt.status = "failed";
        attempt.errorCode = "CANCELLED_BEFORE_REQUEST";
        attempt.errorMessage = "Provider 请求尚未发出，搜索运行已取消";
        attempt.retryable = false;
        attempt.finishedAt = now;
        attempt.version += 1;
      }
      const previousStatus = run.status;
      const previousRevision = run.revision;
      run.executionEpoch += 1;
      run.status = requestInFlight ? "cancel_requested" : "cancelled";
      run.revision += 1;
      run.updatedAt = now;
      run.cancelledAt = requestInFlight ? "" : now;
      const activeShardId = requestInFlight
        ? pendingResponseLedger?.shardId || activeLease?.shardId || ""
        : "";
      for (const shard of this.store.prospectRunShards.filter((item) =>
        item.teamId === run.teamId && item.runId === run.id
      )) {
        const job = this.childJob(run, shard);
        const checkpoint = this.store.prospectExecutionCheckpoints.find(
          (item) =>
            item.teamId === run.teamId
            && item.runId === run.id
            && item.shardId === shard.id
        );
        if (checkpoint && !checkpoint.completionReason) {
          checkpoint.encryptedCursor = "";
          checkpoint.cursorHash = "";
          checkpoint.retryAfterAt = "";
          checkpoint.lastErrorCode = "CANCELLED_BY_USER";
          checkpoint.lastErrorMessage = "搜索运行已由用户取消";
          checkpoint.completionReason = "CANCELLED_BY_USER";
          checkpoint.updatedAt = now;
          checkpoint.version += 1;
        }
        if (shard.id === activeShardId) {
          shard.status = "cancel_requested";
          shard.updatedAt = now;
          continue;
        }
        shard.status = "cancelled";
        shard.updatedAt = now;
        job.status = "cancelled";
        job.nextAttemptAt = "";
        job.finishedAt = now;
        job.errorCode = "CANCELLED_BY_USER";
        job.errorMessage = "任务已由用户取消";
      }
      if (requestInFlight) {
        appendRunTransitionEvent(this.store, {
          run,
          previousStatus,
          previousRevision,
          eventType: "cancel_requested",
          reason: "取消已生效，等待在途请求只记录审计事实",
          now
        });
      } else {
        const parent = this.parentJob(run);
        parent.status = "cancelled";
        parent.finishedAt = now;
        parent.errorCode = "CANCELLED_BY_USER";
        parent.errorMessage = "任务已由用户取消";
        appendRunTransitionEvent(this.store, {
          run,
          previousStatus,
          previousRevision,
          eventType: "cancelled",
          reason: "搜索运行已取消",
          now
        });
      }
      validateProspectRunQueueBridge(this.store, run);
      return {
        value: structuredClone(run),
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function heartbeatImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    this.assertStarted();
    const now = input.now || new Date().toISOString();
    const nowTime = validIso(now);
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const lease = this.store.prospectExecutionLeases.find((item) =>
        item.id === input.leaseId
      );
      if (!lease
        || lease.status !== "active"
        || !this.isRunAllowed(lease.runId)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_LEASE_NOT_ACTIVE",
          "执行租约不存在、已失效或不在白名单内"
        );
      }
      this.assertClaimToken(lease, input.claimToken);
      const run = this.store.prospectSearchRuns.find((item) =>
        item.id === lease.runId
        && item.teamId === lease.teamId
        && item.ownerId === lease.ownerId
      );
      if (!run
        || lease.kernelEpoch !== this.kernelEpoch
        || lease.runEpoch !== run.executionEpoch
        || validIso(lease.expiresAt) <= nowTime
        || validIso(lease.deadlineAt) <= nowTime) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_LEASE_FENCE_INVALID",
          "执行租约 epoch、fence 或有效期校验失败"
        );
      }
      lease.heartbeatAt = now;
      lease.expiresAt = new Date(Math.min(
        nowTime + this.leaseMs,
        validIso(lease.deadlineAt)
      )).toISOString();
      lease.version += 1;
      appendExecutionEvent(this.store, {
        teamId: lease.teamId,
        ownerId: lease.ownerId,
        runId: lease.runId,
        shardId: lease.shardId,
        jobId: lease.jobId,
        eventType: "lease_heartbeat",
        kernelEpoch: lease.kernelEpoch,
        runEpoch: lease.runEpoch,
        fenceToken: lease.fenceToken,
        detail: { expiresAt: lease.expiresAt },
        createdAt: now
      });
      return {
        value: structuredClone(lease),
        rollback: () => restore(this.store, before)
      };
    });
  }

export async function executeNextImpl(this: ProspectExecutionKernel, provider: {
      search(request: {
        runId: string;
        shardId: string;
        providerCode: string;
        checkpointNo: number;
        checkpointCallNo: number;
        cursor: string;
        requestHash: string;
      }): Promise<{
        step: FakeProspectProviderSuccess | FakeProspectProviderFailure;
        responseHash: string;
      }>;
    },
    now = new Date().toISOString()) {
    const startedAtMonotonic = performance.now();
    const claim = await this.claimNext(now);
    if (!claim) return { kind: "idle" as const };
    const started = await this.beginRequest({
      leaseId: claim.lease.id,
      claimToken: claim.claimToken,
      now
    });
    if (!started.ready) {
      return {
        kind: "throttled" as const,
        retryAfterAt: started.retryAfterAt
      };
    }
    const response = await provider.search(started.request);
    const settlementNow = plusMilliseconds(
      now,
      Math.max(1, Math.ceil(performance.now() - startedAtMonotonic))
    );
    if (response.step.kind === "success") {
      return {
        kind: "success" as const,
        result: await this.completePage({
          leaseId: claim.lease.id,
          claimToken: claim.claimToken,
          result: response.step,
          responseHash: response.responseHash,
          now: settlementNow
        })
      };
    }
    return {
      kind: "failure" as const,
      result: await this.failRequest({
        leaseId: claim.lease.id,
        claimToken: claim.claimToken,
        result: response.step,
        responseHash: response.responseHash,
        now: settlementNow
      })
    };
  }
