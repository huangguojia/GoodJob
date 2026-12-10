// kernel 的文件级 helper：时间/哈希/校验补丁、快照与恢复、run 事件追加。
// 与拆分前（r99）逐字一致，仅补 export 供各实现文件共享。
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
import type { CrmStore, PersistedStoreMutation } from "../store.js";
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
import { ProspectExecutionKernelError } from "./types.js";

export const KERNEL_STATE_ID = "search_execution_kernel_v1";

export const DEFAULT_LEASE_MS = 30_000;

export const DEFAULT_DEADLINE_MS = 120_000;

export const PROVIDER_REQUEST_SCHEMA_VERSION = "provider-search-request-v1";

export const PROVIDER_ENDPOINT_CODE = "company-search";

export function plusMilliseconds(iso: string, amount: number) {
  return new Date(new Date(iso).getTime() + amount).toISOString();
}

export function latestIso(...values: string[]) {
  const candidates = values.filter(Boolean);
  if (!candidates.length) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_TIME_INVALID",
      "执行内核缺少可比较的时间"
    );
  }
  return new Date(Math.max(...candidates.map(validIso))).toISOString();
}

export function validIso(value: string) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_TIME_INVALID",
      "执行内核时间格式无效"
    );
  }
  return time;
}

export function safeProviderOutcomeCode(
  step: FakeProspectProviderSuccess | FakeProspectProviderFailure
) {
  if (step.kind === "success") return "SUCCESS";
  const code = step.errorCode.trim()
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .slice(0, 100);
  if (!code) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_PROVIDER_RESPONSE_INVALID",
      "Provider 失败响应缺少安全结果码"
    );
  }
  return code;
}

export function validateProviderResponseStep(
  step: FakeProspectProviderSuccess | FakeProspectProviderFailure
) {
  if (!step || typeof step !== "object"
    || (step.kind !== "success" && step.kind !== "failure")) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_PROVIDER_RESPONSE_INVALID",
      "Provider 响应结果结构无效"
    );
  }
  const usage = step.usage;
  const cost = step.cost;
  if (!usage
    || !Number.isFinite(usage.requestUnits)
    || usage.requestUnits < 0
    || !Number.isFinite(usage.resultUnits)
    || usage.resultUnits < 0
    || !cost
    || !["actual", "estimated", "unknown"].includes(cost.kind)
    || (cost.amount !== null
      && (!Number.isFinite(cost.amount) || cost.amount < 0))
    || (cost.kind === "unknown" && cost.amount !== null)
    || (cost.amount === null
      ? Boolean(cost.currency)
      : !/^[A-Z]{3}$/.test(cost.currency))) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_PROVIDER_RESPONSE_INVALID",
      "Provider 响应用量或费用结构无效"
    );
  }
  if (step.kind === "success") {
    const counts = [
      step.acceptedCount,
      step.rawCount,
      step.invalidCount,
      step.duplicateCount
    ];
    if (counts.some((item) => !Number.isInteger(item) || item < 0)
      || step.acceptedCount + step.invalidCount + step.duplicateCount
        > step.rawCount
      || step.hasMore !== Boolean(step.cursor)
      || typeof step.partial !== "boolean") {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_INVALID",
        "Provider 成功响应计数或游标结构无效"
      );
    }
    const hasRawFields = step.responseSchemaVersion !== undefined
      || step.rawArtifactHash !== undefined
      || step.sourceRecords !== undefined;
    if (hasRawFields) {
      try {
        if (step.responseSchemaVersion
            !== PROSPECT_SOURCE_RAW_SCHEMA_VERSION
          || typeof step.rawArtifactHash !== "string"
          || !Array.isArray(step.sourceRecords)) {
          throw new Error("raw contract incomplete");
        }
        const sourceRecords = normalizeProspectProviderSourceRecords(
          step.sourceRecords,
          step.rawCount
        );
        if (!isDeepStrictEqual(sourceRecords, step.sourceRecords)
          || prospectProviderRawArtifactHash(sourceRecords)
            !== step.rawArtifactHash) {
          throw new Error("raw contract mismatch");
        }
      } catch {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_RESPONSE_INVALID",
          "Provider 成功响应的原始记录合同或工件摘要无效"
        );
      }
    }
    return;
  }
  if (!step.errorCode.trim()
    || !step.errorMessage.trim()
    || typeof step.retryable !== "boolean"
    || (step.retryAfterAt
      && !Number.isFinite(new Date(step.retryAfterAt).getTime()))) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_PROVIDER_RESPONSE_INVALID",
      "Provider 失败响应错误事实无效"
    );
  }
}

export function detailHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function safeMessage(code: string) {
  if (code === "REQUEST_OUTCOME_UNKNOWN") {
    return "请求已发出但结果未知，为避免重复获客已停止自动重试";
  }
  return "搜索执行未完成，请查看执行审计";
}

export function persistedSourcePositionIdentity(
  position: ProspectStrategySourcePosition
) {
  return {
    teamId: position.teamId,
    ownerId: position.ownerId,
    campaignId: position.campaignId,
    campaignVersion: position.campaignVersion,
    strategyId: position.strategyId,
    providerCode: position.providerCode,
    queryFingerprint: position.queryFingerprint,
    connectionId: position.connectionId,
    endpointCode: position.endpointCode,
    adapterVersion: position.adapterVersion,
    contractVersion: position.contractVersion,
    catalogVersion: position.catalogVersion,
    timeWindowMode: position.timeWindowMode,
    timeWindowFrom: position.timeWindowFrom,
    timeWindowTo: position.timeWindowTo
  };
}

export function snapshot(store: CrmStore) {
  return {
    runs: structuredClone(store.prospectSearchRuns),
    shards: structuredClone(store.prospectRunShards),
    runEvents: structuredClone(store.prospectRunEvents),
    jobs: structuredClone(store.agentJobs),
    kernelStates: structuredClone(store.prospectExecutionKernelStates),
    checkpoints: structuredClone(store.prospectExecutionCheckpoints),
    sourcePositions:
      structuredClone(store.prospectStrategySourcePositions),
    leases: structuredClone(store.prospectExecutionLeases),
    attempts: structuredClone(store.prospectExecutionAttempts),
    providerRequestLedgers:
      structuredClone(store.prospectProviderRequestLedgers),
    providerRequestDispatches:
      structuredClone(store.prospectProviderRequestDispatches),
    providerRequestEvents:
      structuredClone(store.prospectProviderRequestEvents),
    providerRequestAttemptBindings:
      structuredClone(store.prospectProviderRequestAttemptBindings),
    providerRequestAccountingEvidence:
      structuredClone(store.prospectProviderRequestAccountingEvidence),
    sourceRawBatches: structuredClone(store.prospectSourceRawBatches),
    sourceRawRecords: structuredClone(store.prospectSourceRawRecords),
    sourceRawHits: structuredClone(store.prospectSourceRawHits),
    pages: structuredClone(store.prospectExecutionPages),
    events: structuredClone(store.prospectExecutionEvents),
    throttles: structuredClone(store.prospectExecutionThrottleBuckets)
  };
}

export function restore(store: CrmStore, before: ReturnType<typeof snapshot>) {
  store.prospectSearchRuns.splice(
    0,
    store.prospectSearchRuns.length,
    ...before.runs
  );
  store.prospectRunShards.splice(
    0,
    store.prospectRunShards.length,
    ...before.shards
  );
  store.prospectRunEvents.splice(
    0,
    store.prospectRunEvents.length,
    ...before.runEvents
  );
  store.agentJobs.splice(0, store.agentJobs.length, ...before.jobs);
  store.prospectExecutionKernelStates.splice(
    0,
    store.prospectExecutionKernelStates.length,
    ...before.kernelStates
  );
  store.prospectExecutionCheckpoints.splice(
    0,
    store.prospectExecutionCheckpoints.length,
    ...before.checkpoints
  );
  store.prospectStrategySourcePositions.splice(
    0,
    store.prospectStrategySourcePositions.length,
    ...before.sourcePositions
  );
  store.prospectExecutionLeases.splice(
    0,
    store.prospectExecutionLeases.length,
    ...before.leases
  );
  store.prospectExecutionAttempts.splice(
    0,
    store.prospectExecutionAttempts.length,
    ...before.attempts
  );
  store.prospectProviderRequestLedgers.splice(
    0,
    store.prospectProviderRequestLedgers.length,
    ...before.providerRequestLedgers
  );
  store.prospectProviderRequestDispatches.splice(
    0,
    store.prospectProviderRequestDispatches.length,
    ...before.providerRequestDispatches
  );
  store.prospectProviderRequestEvents.splice(
    0,
    store.prospectProviderRequestEvents.length,
    ...before.providerRequestEvents
  );
  store.prospectProviderRequestAttemptBindings.splice(
    0,
    store.prospectProviderRequestAttemptBindings.length,
    ...before.providerRequestAttemptBindings
  );
  store.prospectProviderRequestAccountingEvidence.splice(
    0,
    store.prospectProviderRequestAccountingEvidence.length,
    ...before.providerRequestAccountingEvidence
  );
  store.prospectSourceRawBatches.splice(
    0,
    store.prospectSourceRawBatches.length,
    ...before.sourceRawBatches
  );
  store.prospectSourceRawRecords.splice(
    0,
    store.prospectSourceRawRecords.length,
    ...before.sourceRawRecords
  );
  store.prospectSourceRawHits.splice(
    0,
    store.prospectSourceRawHits.length,
    ...before.sourceRawHits
  );
  store.prospectExecutionPages.splice(
    0,
    store.prospectExecutionPages.length,
    ...before.pages
  );
  store.prospectExecutionEvents.splice(
    0,
    store.prospectExecutionEvents.length,
    ...before.events
  );
  store.prospectExecutionThrottleBuckets.splice(
    0,
    store.prospectExecutionThrottleBuckets.length,
    ...before.throttles
  );
}

export async function persistMutation<T>(
  store: CrmStore,
  mutation: () => PersistedStoreMutation<T>
) {
  const guardedMutation = () => {
    const before = snapshot(store);
    try {
      return mutation();
    } catch (error) {
      if (!isDeepStrictEqual(snapshot(store), before)) {
        restore(store, before);
      }
      throw error;
    }
  };
  if (store.persistProspectExecutionMutation) {
    return store.persistProspectExecutionMutation(guardedMutation);
  }
  if (store.persistMutation) {
    return store.persistMutation(guardedMutation);
  }
  const applied = guardedMutation();
  try {
    await store.persist();
    return applied.value;
  } catch (error) {
    applied.rollback();
    throw error;
  }
}

export function nextRunEventSequence(store: CrmStore, run: ProspectSearchRun) {
  return store.prospectRunEvents.reduce(
    (highest, event) =>
      event.teamId === run.teamId && event.runId === run.id
        ? Math.max(highest, event.sequence)
        : highest,
    0
  ) + 1;
}

export function appendRunStartedEvent(
  store: CrmStore,
  run: ProspectSearchRun,
  previousStatus: ProspectSearchRun["status"],
  previousRevision: number,
  now: string
) {
  const event: ProspectRunEvent = {
    id: `pre_${randomUUID()}`,
    teamId: run.teamId,
    runId: run.id,
    sequence: nextRunEventSequence(store, run),
    eventType: "started",
    actorId: "system:search-execution-kernel",
    requestId: `kernel:${run.id}:${run.executionEpoch}`,
    fromStatus: previousStatus,
    toStatus: run.status,
    fromRevision: previousRevision,
    toRevision: run.revision,
    reason: "测试执行内核领取首个数据源分片",
    createdAt: now
  };
  store.prospectRunEvents.push(event);
}

export function appendRunTransitionEvent(
  store: CrmStore,
  input: {
    run: ProspectSearchRun;
    previousStatus: ProspectSearchRun["status"];
    previousRevision: number;
    eventType: ProspectRunEvent["eventType"];
    reason: string;
    now: string;
  }
) {
  const event: ProspectRunEvent = {
    id: `pre_${randomUUID()}`,
    teamId: input.run.teamId,
    runId: input.run.id,
    sequence: nextRunEventSequence(store, input.run),
    eventType: input.eventType,
    actorId: "system:search-execution-kernel",
    requestId: `kernel:${input.run.id}:${input.run.executionEpoch}:${input.run.revision}`,
    fromStatus: input.previousStatus,
    toStatus: input.run.status,
    fromRevision: input.previousRevision,
    toRevision: input.run.revision,
    reason: input.reason,
    createdAt: input.now
  };
  store.prospectRunEvents.push(event);
}

export function appendExecutionEvent(
  store: CrmStore,
  input: Omit<ProspectExecutionEvent, "id" | "detailHash"> & {
    detail: unknown;
  }
) {
  const event: ProspectExecutionEvent = {
    id: `pexe_${randomUUID()}`,
    teamId: input.teamId,
    ownerId: input.ownerId,
    runId: input.runId,
    shardId: input.shardId,
    jobId: input.jobId,
    eventType: input.eventType,
    kernelEpoch: input.kernelEpoch,
    runEpoch: input.runEpoch,
    fenceToken: input.fenceToken,
    detailHash: detailHash(input.detail),
    createdAt: input.createdAt
  };
  store.prospectExecutionEvents.push(event);
  return event;
}
