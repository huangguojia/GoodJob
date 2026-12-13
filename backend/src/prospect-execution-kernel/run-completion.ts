// kernel 方法实现（第 5/5 组）：租约回收、shard 收尾、全局上限与作业树查询。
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
import { appendExecutionEvent, appendRunTransitionEvent, persistMutation, plusMilliseconds, restore, safeMessage, snapshot, validIso } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";

export function recoverLeasesInMutationImpl(this: ProspectExecutionKernel, now: string, previousKernelOnly: boolean) {
    const nowTime = validIso(now);
    let recovered = 0;
    for (const lease of this.store.prospectExecutionLeases) {
      if (lease.status !== "active"
        || !this.isRunAllowed(lease.runId)
        || (previousKernelOnly && lease.kernelEpoch === this.kernelEpoch)
        || (!previousKernelOnly && validIso(lease.expiresAt) > nowTime)) {
        continue;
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
      if (!run || !shard || !job) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_LEASE_SCOPE_INVALID",
          "执行租约引用了不存在或跨团队的运行、分片或任务"
        );
      }
      const attempt = this.store.prospectExecutionAttempts.find((item) =>
        item.leaseId === lease.id
        && item.teamId === lease.teamId
        && item.jobId === lease.jobId
      );
      if (!attempt) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_ATTEMPT_MISSING",
          "执行租约缺少对应尝试事实"
        );
      }
      if (lease.requestStartedAt) {
        const responseDispatch =
          this.store.prospectProviderRequestDispatches.find((item) =>
            item.teamId === lease.teamId
            && item.ownerId === lease.ownerId
            && item.runId === lease.runId
            && item.shardId === lease.shardId
            && item.attemptId === attempt.id
            && item.status === "response_received"
          );
        const responseLedger = responseDispatch
          ? this.store.prospectProviderRequestLedgers.find((item) =>
              item.id === responseDispatch.ledgerId
              && item.teamId === responseDispatch.teamId
              && item.ownerId === responseDispatch.ownerId
              && item.runId === responseDispatch.runId
              && item.shardId === responseDispatch.shardId
              && item.status === "response_received"
              && item.responseHash === responseDispatch.responseHash
              && item.externalRequestId
                === responseDispatch.externalRequestId
            )
          : null;
        if (responseDispatch && responseLedger) {
          lease.status = "expired";
          lease.releasedAt = now;
          lease.releaseReason =
            "RESPONSE_RECEIVED_PENDING_SETTLEMENT";
          lease.version += 1;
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
            detail: { reason: lease.releaseReason },
            createdAt: now
          });
          recovered += 1;
          continue;
        }
        this.transitionProviderDispatchOutcomeUnknown({
          lease,
          attempt,
          now,
          reason: run.status === "cancel_requested"
            ? "cancelled_with_provider_request_in_flight"
            : previousKernelOnly
              ? "kernel_restart_before_response_settlement"
              : "lease_expired_before_response_settlement"
        });
      }
      lease.status = "expired";
      lease.releasedAt = now;
      lease.version += 1;
      if (run.status === "cancel_requested"
        && run.executionEpoch === lease.runEpoch + 1) {
        lease.releaseReason = lease.requestStartedAt
          ? "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
          : "CANCELLED_BEFORE_REQUEST";
        attempt.status = lease.requestStartedAt
          ? "request_outcome_unknown"
          : "failed";
        attempt.errorCode = lease.releaseReason;
        attempt.errorMessage = "取消恢复已生效，未接受任何迟到业务数据";
        attempt.retryable = false;
        attempt.finishedAt = now;
        attempt.version += 1;
        job.status = "cancelled";
        job.nextAttemptAt = "";
        job.finishedAt = now;
        job.errorCode = "CANCELLED_BY_USER";
        job.errorMessage = "任务已由用户取消";
        shard.status = "cancelled";
        shard.updatedAt = now;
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
          detail: { reason: lease.releaseReason },
          createdAt: now
        });
        this.finishRunIfTerminal(run, now);
        recovered += 1;
        continue;
      }
      if (!lease.requestStartedAt) {
        lease.releaseReason = "LEASE_RECOVERED_BEFORE_REQUEST";
        job.status = "queued";
        job.startedAt = "";
        job.finishedAt = "";
        job.nextAttemptAt = "";
        job.errorCode = "";
        job.errorMessage = "";
        shard.status = run.status === "pause_requested"
          ? "paused"
          : "queued";
        shard.updatedAt = now;
        attempt.status = "failed";
        attempt.errorCode = "LEASE_RECOVERED_BEFORE_REQUEST";
        attempt.errorMessage = "请求尚未发出，租约已安全回收";
        attempt.retryable = true;
        attempt.finishedAt = now;
        attempt.version += 1;
      } else {
        lease.releaseReason = "REQUEST_OUTCOME_UNKNOWN";
        job.status = "failed";
        job.nextAttemptAt = "";
        job.finishedAt = now;
        job.errorCode = "REQUEST_OUTCOME_UNKNOWN";
        job.errorMessage = safeMessage(job.errorCode);
        attempt.status = "request_outcome_unknown";
        attempt.errorCode = job.errorCode;
        attempt.errorMessage = job.errorMessage;
        attempt.retryable = false;
        attempt.finishedAt = now;
        attempt.version += 1;
        const checkpoint = this.store.prospectExecutionCheckpoints.find(
          (item) =>
            item.teamId === lease.teamId
            && item.runId === lease.runId
            && item.shardId === lease.shardId
        );
        shard.status = (checkpoint?.acceptedCount || 0) > 0
          ? "partial_success"
          : "failed";
        shard.updatedAt = now;
      }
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
        detail: { reason: lease.releaseReason },
        createdAt: now
      });
      if (lease.requestStartedAt) {
        this.finishRunIfTerminal(run, now);
      }
      this.settlePauseIfReady(run, now);
      recovered += 1;
    }
    return recovered;
  }

export async function recoverExpiredLeasesImpl(this: ProspectExecutionKernel, now = new Date().toISOString()) {
    this.assertStarted();
    // 空闲短路：没有过期租约时不做任何写事务。否则每个轮询周期都会
    // 「加锁 + 全量重读执行状态 + 深拷贝整个 store + 写回」，纯空转。
    const nowTime = validIso(now);
    const hasExpired = this.store.prospectExecutionLeases.some((lease) =>
      lease.status === "active"
      && this.isRunAllowed(lease.runId)
      && validIso(lease.expiresAt) <= nowTime
    );
    if (!hasExpired) return 0;
    return persistMutation(this.store, () => {
      const before = snapshot(this.store);
      const recovered = this.recoverLeasesInMutation(now, false);
      return {
        value: recovered,
        rollback: () => restore(this.store, before)
      };
    });
  }

export function activeLeaseImpl(this: ProspectExecutionKernel, input: {
    leaseId: string;
    claimToken: string;
    now: string;
    allowCancelledEpoch?: boolean;
  }) {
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
    if (!run || !shard || !job || !attempt || !checkpoint) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_LEASE_SCOPE_INVALID",
        "执行租约引用了不存在或跨团队的执行事实"
      );
    }
    const cancelledEpoch = input.allowCancelledEpoch
      && run.status === "cancel_requested"
      && run.executionEpoch === lease.runEpoch + 1;
    if (lease.kernelEpoch !== this.kernelEpoch
      || (!cancelledEpoch && lease.runEpoch !== run.executionEpoch)
      || validIso(lease.expiresAt) <= validIso(input.now)
      || validIso(lease.deadlineAt) <= validIso(input.now)) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_LEASE_FENCE_INVALID",
        "执行租约 epoch、fence 或有效期校验失败"
      );
    }
    return { lease, run, shard, job, attempt, checkpoint, cancelledEpoch };
  }

export function releaseLeaseImpl(this: ProspectExecutionKernel, lease: ProspectExecutionLease,
    now: string,
    reason: string) {
    lease.status = "released";
    lease.releasedAt = now;
    lease.releaseReason = reason;
    lease.version += 1;
  }

export function assertStartedImpl(this: ProspectExecutionKernel) {
    if (this.kernelEpoch < 1) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_KERNEL_NOT_STARTED",
        "执行内核尚未启动"
      );
    }
  }

export function verifyAllowedRunsExistImpl(this: ProspectExecutionKernel) {
    for (const runId of this.allowedRunIds) {
      if (!this.store.prospectSearchRuns.some((item) => item.id === runId)) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_ALLOWED_RUN_NOT_FOUND",
          `allowedRunIds 包含不存在的搜索运行：${runId}`
        );
      }
    }
  }

export function isRunAllowedImpl(this: ProspectExecutionKernel, runId: string) {
    if (this.allowedRunIds.has(runId)) return true;
    if (!this.allowPersistedRuns) return false;
    const run = this.store.prospectSearchRuns.find((item) =>
      item.id === runId
    );
    if (!run || run.queueBridgeVersion !== "v1") return false;
    const binding = this.store.prospectRunQueueParentBindings.find((item) =>
      item.runId === run.id
      && item.teamId === run.teamId
      && item.ownerId === run.ownerId
      && item.bridgeVersion === "v1"
    );
    return Boolean(binding && this.store.agentJobs.some((item) =>
      item.id === binding.jobId
      && item.teamId === run.teamId
      && item.ownerId === run.ownerId
      && item.jobType === "prospect.orchestrate"
    ));
  }

export function settlePauseIfReadyImpl(this: ProspectExecutionKernel, run: ProspectSearchRun, now: string) {
    if (run.status !== "pause_requested"
      || this.store.prospectExecutionLeases.some((item) =>
        item.teamId === run.teamId
        && item.runId === run.id
        && item.status === "active"
      )) {
      return false;
    }
    const shards = this.store.prospectRunShards.filter((item) =>
      item.teamId === run.teamId && item.runId === run.id
    );
    const allowed = new Set<ProspectRunShard["status"]>([
      "paused",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]);
    if (!shards.some((item) => item.status === "paused")
      || shards.some((item) => !allowed.has(item.status))) {
      return false;
    }
    const previousStatus = run.status;
    const previousRevision = run.revision;
    run.status = "paused";
    run.revision += 1;
    run.pausedAt = now;
    run.updatedAt = now;
    appendRunTransitionEvent(this.store, {
      run,
      previousStatus,
      previousRevision,
      eventType: "paused",
      reason: "当前在途页已结算，搜索运行进入暂停状态",
      now
    });
    appendExecutionEvent(this.store, {
      teamId: run.teamId,
      ownerId: run.ownerId,
      runId: run.id,
      shardId: "",
      jobId: this.parentJob(run).id,
      eventType: "pause_settled",
      kernelEpoch: this.kernelEpoch,
      runEpoch: run.executionEpoch,
      fenceToken: 0,
      detail: { status: run.status },
      createdAt: now
    });
    return true;
  }

export function finishRunIfTerminalImpl(this: ProspectExecutionKernel, run: ProspectSearchRun, now: string) {
    const shards = this.store.prospectRunShards.filter((item) =>
      item.teamId === run.teamId && item.runId === run.id
    );
    const terminalStatuses = new Set<ProspectRunShard["status"]>([
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]);
    if (!shards.length
      || shards.some((item) => !terminalStatuses.has(item.status))) {
      return false;
    }
    const previousStatus = run.status;
    const previousRevision = run.revision;
    if (run.status === "cancel_requested"
      || shards.every((item) => item.status === "cancelled")) {
      for (const shard of shards) shard.status = "cancelled";
      run.status = "cancelled";
      run.cancelledAt = now;
    } else {
      const failedCount = shards.filter((item) =>
        item.status === "failed"
      ).length;
      const partialCount = shards.filter((item) =>
        item.status === "partial_success"
      ).length;
      const completedCount = shards.filter((item) =>
        item.status === "succeeded"
        || item.status === "succeeded_empty"
        || item.status === "partial_success"
      ).length;
      const acceptedCount = this.store.prospectExecutionCheckpoints
        .filter((item) =>
          item.teamId === run.teamId && item.runId === run.id
        )
        .reduce((sum, item) => sum + item.acceptedCount, 0);
      if (failedCount === shards.length) {
        run.status = "failed";
      } else if (failedCount > 0 || partialCount > 0) {
        run.status = "partial_success";
      } else if (completedCount === shards.length && acceptedCount > 0) {
        run.status = "succeeded";
      } else {
        run.status = "succeeded_empty";
      }
    }
    run.revision += 1;
    run.updatedAt = now;
    const parent = this.parentJob(run);
    parent.finishedAt = now;
    parent.nextAttemptAt = "";
    if (run.status === "cancelled") {
      parent.status = "cancelled";
      parent.errorCode = "CANCELLED_BY_USER";
      parent.errorMessage = "任务已由用户取消";
    } else if (run.status === "failed") {
      parent.status = "failed";
      parent.errorCode = "ALL_SOURCES_FAILED";
      parent.errorMessage = "所有数据源均执行失败";
    } else {
      parent.status = "succeeded";
      parent.errorCode = "";
      parent.errorMessage = "";
    }
    appendRunTransitionEvent(this.store, {
      run,
      previousStatus,
      previousRevision,
      eventType: run.status === "failed"
        ? "failed"
        : run.status === "cancelled"
          ? "cancelled"
          : "completed",
      reason: run.status === "cancelled"
        ? "搜索运行已取消"
        : run.status === "failed"
          ? "搜索运行的全部数据源均失败"
          : "搜索运行执行完成",
      now
    });
    appendExecutionEvent(this.store, {
      teamId: run.teamId,
      ownerId: run.ownerId,
      runId: run.id,
      shardId: "",
      jobId: parent.id,
      eventType: "run_completed",
      kernelEpoch: this.kernelEpoch,
      runEpoch: run.executionEpoch,
      fenceToken: 0,
      detail: { status: run.status },
      createdAt: now
    });
    return true;
  }

export function finishShardImpl(this: ProspectExecutionKernel, input: {
      run: ProspectSearchRun;
      shard: ProspectRunShard;
      job: AgentJob;
      lease: ProspectExecutionLease;
      checkpointAcceptedCount: number;
      now: string;
      status: "succeeded" | "succeeded_empty" | "partial_success" | "failed";
      errorCode?: string;
      errorMessage?: string;
    }) {
    input.shard.status = input.status;
    input.shard.updatedAt = input.now;
    input.job.status = input.status === "failed"
      ? (input.job.attemptCount >= input.job.maxAttempts
          ? "dead_letter"
          : "failed")
      : "succeeded";
    input.job.nextAttemptAt = "";
    input.job.finishedAt = input.now;
    input.job.errorCode = input.errorCode || "";
    input.job.errorMessage = input.errorMessage || "";
    this.releaseLease(input.lease, input.now, input.status);
    appendExecutionEvent(this.store, {
      teamId: input.run.teamId,
      ownerId: input.run.ownerId,
      runId: input.run.id,
      shardId: input.shard.id,
      jobId: input.job.id,
      eventType: "shard_completed",
      kernelEpoch: this.kernelEpoch,
      runEpoch: input.run.executionEpoch,
      fenceToken: input.lease.fenceToken,
      detail: {
        status: input.status,
        acceptedCount: input.checkpointAcceptedCount,
        errorCode: input.errorCode || ""
      },
      createdAt: input.now
    });
    this.finishRunIfTerminal(input.run, input.now);
  }

export function finishShardAfterPersistedResponseImpl(this: ProspectExecutionKernel, input: {
      run: ProspectSearchRun;
      shard: ProspectRunShard;
      job: AgentJob;
      checkpointAcceptedCount: number;
      fenceToken: number;
      now: string;
      status: "succeeded" | "succeeded_empty" | "partial_success" | "failed";
      errorCode?: string;
      errorMessage?: string;
    }) {
    input.shard.status = input.status;
    input.shard.updatedAt = input.now;
    input.job.status = input.status === "failed"
      ? (input.job.attemptCount >= input.job.maxAttempts
          ? "dead_letter"
          : "failed")
      : "succeeded";
    input.job.nextAttemptAt = "";
    input.job.finishedAt = input.now;
    input.job.errorCode = input.errorCode || "";
    input.job.errorMessage = input.errorMessage || "";
    appendExecutionEvent(this.store, {
      teamId: input.run.teamId,
      ownerId: input.run.ownerId,
      runId: input.run.id,
      shardId: input.shard.id,
      jobId: input.job.id,
      eventType: "shard_completed",
      kernelEpoch: this.kernelEpoch,
      runEpoch: input.run.executionEpoch,
      fenceToken: input.fenceToken,
      detail: {
        status: input.status,
        acceptedCount: input.checkpointAcceptedCount,
        errorCode: input.errorCode || ""
      },
      createdAt: input.now
    });
    this.finishRunIfTerminal(input.run, input.now);
  }

export function finishQueuedShardsAtGlobalLimitImpl(this: ProspectExecutionKernel, run: ProspectSearchRun, now: string) {
    if (run.executionSnapshot.globalResultLimit === undefined
      || this.runAcceptedCount(run) < this.runGlobalResultLimit(run)) {
      return false;
    }
    let changed = false;
    const terminalStatuses = new Set<ProspectRunShard["status"]>([
      "cancelled",
      "succeeded",
      "succeeded_empty",
      "partial_success",
      "failed"
    ]);
    const shards = this.store.prospectRunShards.filter((item) =>
      item.teamId === run.teamId && item.runId === run.id
    );
    for (const shard of shards) {
      if (terminalStatuses.has(shard.status)) continue;
      if (this.store.prospectExecutionLeases.some((lease) =>
        lease.runId === run.id && lease.shardId === shard.id && lease.status === "active"
      )) continue;
      const binding = this.store.prospectRunQueueChildBindings.find((item) =>
        item.teamId === run.teamId && item.runId === run.id && item.shardId === shard.id
      );
      const job = binding
        ? this.store.agentJobs.find((item) =>
            item.id === binding.jobId
            && item.teamId === run.teamId
            && item.ownerId === run.ownerId
            && item.jobType === PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
          )
        : undefined;
      if (!job) continue;
      let checkpoint = this.store.prospectExecutionCheckpoints.find((item) =>
        item.teamId === run.teamId && item.runId === run.id && item.shardId === shard.id
      );
      checkpoint ||= this.createCheckpoint({
        run,
        shard,
        job,
        now,
        completionReason: "GLOBAL_RESULT_LIMIT_REACHED"
      });
      if (!checkpoint.completionReason) {
        checkpoint.completionReason = "GLOBAL_RESULT_LIMIT_REACHED";
        checkpoint.updatedAt = now;
        checkpoint.version += 1;
      }
      shard.status = "succeeded_empty";
      shard.updatedAt = now;
      job.status = "succeeded";
      job.nextAttemptAt = "";
      job.finishedAt = now;
      job.errorCode = "";
      job.errorMessage = "";
      appendExecutionEvent(this.store, {
        teamId: run.teamId,
        ownerId: run.ownerId,
        runId: run.id,
        shardId: shard.id,
        jobId: job.id,
        eventType: "shard_completed",
        kernelEpoch: this.kernelEpoch,
        runEpoch: run.executionEpoch,
        fenceToken: 0,
        detail: {
          status: shard.status,
          acceptedCount: checkpoint.acceptedCount,
          errorCode: "GLOBAL_RESULT_LIMIT_REACHED"
        },
        createdAt: now
      });
      changed = true;
    }
    if (changed) this.finishRunIfTerminal(run, now);
    return changed;
  }

export function fallbackRetryAtImpl(this: ProspectExecutionKernel, input: {
    runId: string;
    shardId: string;
    checkpointNo: number;
    checkpointCallNo: number;
    now: string;
  }) {
    const exponential = Math.min(
      60_000,
      1_000 * (2 ** Math.max(0, input.checkpointCallNo - 1))
    );
    const jitterHex = createHash("sha256").update([
      input.runId,
      input.shardId,
      input.checkpointNo,
      input.checkpointCallNo
    ].join("\u001f")).digest("hex").slice(0, 4);
    const jitter = Number.parseInt(jitterHex, 16) % 251;
    return plusMilliseconds(input.now, exponential + jitter);
  }

export function runGlobalResultLimitImpl(this: ProspectExecutionKernel, run: ProspectSearchRun) {
    const configured = run.executionSnapshot.globalResultLimit;
    if (typeof configured === "number"
      && Number.isInteger(configured)
      && configured > 0) {
      return configured;
    }
    return run.executionSnapshot.providerPlan.reduce(
      (sum, provider) => sum + Math.max(0, Math.trunc(provider.resultLimit)),
      0
    );
  }

export function runAcceptedCountImpl(this: ProspectExecutionKernel, run: ProspectSearchRun) {
    return this.store.prospectExecutionCheckpoints
      .filter((item) => item.teamId === run.teamId && item.runId === run.id)
      .reduce((sum, item) => sum + Math.max(0, Math.trunc(item.acceptedCount)), 0);
  }

export function parentJobImpl(this: ProspectExecutionKernel, run: ProspectSearchRun) {
    const binding = this.store.prospectRunQueueParentBindings.find((item) =>
      item.teamId === run.teamId && item.runId === run.id
    );
    const job = binding
      ? this.store.agentJobs.find((item) =>
          item.id === binding.jobId
          && item.teamId === binding.teamId
          && item.ownerId === binding.ownerId
        )
      : null;
    if (!binding || !job) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PARENT_JOB_MISSING",
        "搜索运行缺少父聚合任务"
      );
    }
    return job;
  }

export function childJobImpl(this: ProspectExecutionKernel, run: ProspectSearchRun, shard: ProspectRunShard) {
    const binding = this.store.prospectRunQueueChildBindings.find((item) =>
      item.teamId === run.teamId
      && item.runId === run.id
      && item.shardId === shard.id
    );
    const job = binding
      ? this.store.agentJobs.find((item) =>
          item.id === binding.jobId
          && item.teamId === binding.teamId
          && item.ownerId === binding.ownerId
          && item.jobType === PROSPECT_RUN_PROVIDER_FETCH_JOB_TYPE
        )
      : null;
    if (!binding || !job) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CHILD_JOB_MISSING",
        "搜索运行分片缺少子执行任务"
      );
    }
    return job;
  }
