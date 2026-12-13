// prospect-execution-kernel-test 第 3/3 段：原 try 块第 2455–3677 行，
// 275 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  ProspectExecutionKernel,
  ProspectExecutionKernelError
} from "../prospect-execution-kernel.js";
import {
  DeterministicFakeProspectProvider
} from "../prospect-fake-provider.js";
import {
  registerProspectRunQueueBridge,
  validateProspectRunQueueBridge
} from "../prospect-run-queue-bridge.js";
import type {
  ProspectRunExecutionSnapshot,
  ProspectSearchRun,
  ProspectStrategyQuery,
  User
} from "../types.js";
import { DelayedFakeProspectProvider, createRun, executionStateSnapshot, repeatedRun, snapshot, store } from "./harness.js";
import { runPart1 } from "./part-01.js";
import { runPart2 } from "./part-02.js";

export async function runPart3(input: Awaited<ReturnType<typeof runPart1>> & Awaited<ReturnType<typeof runPart2>>) {
  // >>> input（跨段变量注入）
  const heartbeat = input.heartbeat;
  const provider = input.provider;
  const run = input.run;
  const runOwner = input.runOwner;
  const throttledDispatchClaim = input.throttledDispatchClaim;
  const throttledDispatchKernel = input.throttledDispatchKernel;
  const throttledDispatchPrepared = input.throttledDispatchPrepared;
  const throttledDispatchProvider = input.throttledDispatchProvider;
  const throttledDispatchRun = input.throttledDispatchRun;
  // <<< input
const throttleId = createHash("sha256").update([
    throttledDispatchPrepared.ledger.teamId,
    throttledDispatchPrepared.ledger.providerCode,
    throttledDispatchPrepared.ledger.connectionId
  ].join("\u001f")).digest("hex");
store.prospectExecutionThrottleBuckets.push({
    id: throttleId,
    teamId: throttledDispatchPrepared.ledger.teamId,
    providerCode: throttledDispatchPrepared.ledger.providerCode,
    connectionId: throttledDispatchPrepared.ledger.connectionId,
    availableAt: "2026-07-14T00:36:10.000Z",
    version: 1,
    updatedAt: "2026-07-14T00:36:02.000Z"
  });
const throttledDispatchResult =
    await throttledDispatchKernel.dispatchPreparedProviderRequest(
      throttledDispatchProvider,
      {
        leaseId: throttledDispatchClaim.lease.id,
        claimToken: throttledDispatchClaim.claimToken,
        ledgerId: throttledDispatchPrepared.ledger.id,
        now: "2026-07-14T00:36:03.000Z"
      }
    );
assert.equal(throttledDispatchResult.kind, "throttled");
assert.equal(throttledDispatchProvider.listPhysicalCalls().length, 0);
assert.equal(
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === throttledDispatchPrepared.ledger.id
    )?.status,
    "prepared"
  );
assert.equal(
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === throttledDispatchRun.id
    )?.totalCallCount,
    0
  );
assert.equal(
    store.agentJobs.find((item) =>
      item.id === throttledDispatchClaim.job.id
    )?.attemptCount,
    0
  );
await throttledDispatchKernel.requestCancel(
    throttledDispatchRun.id,
    "2026-07-14T00:36:04.000Z"
  );
const pauseRun = createRun(runOwner, ["fake.pause"]);
const pauseKernel = new ProspectExecutionKernel({
    store,
    workerId: "pause-worker",
    allowedRunIds: [pauseRun.id],
    claimSecret: "p".repeat(32)
  });
await pauseKernel.start("2026-07-14T01:00:00.000Z");
const pauseProvider = new DeterministicFakeProspectProvider({
    "fake.pause": [
      {
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "pause-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "actual", amount: 0.01, currency: "USD" }
      },
      {
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "actual", amount: 0.01, currency: "USD" }
      }
    ]
  });
const pauseClaim = await pauseKernel.claimNext(
    "2026-07-14T01:00:01.000Z"
  );
assert.ok(pauseClaim);
const pauseStarted = await pauseKernel.beginRequest({
    leaseId: pauseClaim.lease.id,
    claimToken: pauseClaim.claimToken,
    now: "2026-07-14T01:00:02.000Z"
  });
assert.equal(pauseStarted.ready, true);
await pauseKernel.requestPause(
    pauseRun.id,
    "2026-07-14T01:00:03.000Z"
  );
assert.equal(pauseRun.status, "pause_requested");
if (!pauseStarted.ready) throw new Error("pause request did not start");
const pauseResponse = await pauseProvider.search(pauseStarted.request);
if (pauseResponse.step.kind !== "success") {
    throw new Error("pause test expected success");
  }
const pauseSettled = await pauseKernel.completePage({
    leaseId: pauseClaim.lease.id,
    claimToken: pauseClaim.claimToken,
    result: pauseResponse.step,
    responseHash: pauseResponse.responseHash,
    now: "2026-07-14T01:00:04.000Z"
  });
assert.equal(pauseSettled.accepted, true);
assert.equal(pauseRun.status, "paused");
assert.equal(
    store.prospectRunShards.find((item) => item.runId === pauseRun.id)
      ?.status,
    "paused"
  );
const pauseEpoch = pauseRun.executionEpoch;
await pauseKernel.resume(pauseRun.id, "2026-07-14T01:00:05.000Z");
assert.equal(pauseRun.executionEpoch, pauseEpoch + 1);
assert.equal(
    (await pauseKernel.executeNext(
      pauseProvider,
      "2026-07-14T01:00:06.000Z"
    )).kind,
    "success"
  );
assert.equal(pauseRun.status, "succeeded");
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, pauseRun));
const pauseBeforeRequestRun = createRun(runOwner, ["fake.pause-before"]);
const pauseBeforeRequestKernel = new ProspectExecutionKernel({
    store,
    workerId: "pause-before-worker",
    allowedRunIds: [pauseBeforeRequestRun.id],
    claimSecret: "q".repeat(32)
  });
await pauseBeforeRequestKernel.start("2026-07-14T01:10:00.000Z");
const pauseBeforeClaim = await pauseBeforeRequestKernel.claimNext(
    "2026-07-14T01:10:01.000Z"
  );
assert.ok(pauseBeforeClaim);
await pauseBeforeRequestKernel.requestPause(
    pauseBeforeRequestRun.id,
    "2026-07-14T01:10:02.000Z"
  );
assert.equal(pauseBeforeRequestRun.status, "paused");
assert.equal(
    store.prospectExecutionLeases.find((item) =>
      item.id === pauseBeforeClaim.lease.id
    )?.releaseReason,
    "PAUSED_BEFORE_REQUEST"
  );
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.leaseId === pauseBeforeClaim.lease.id
    )?.errorCode,
    "PAUSED_BEFORE_REQUEST"
  );
await assert.rejects(
    pauseBeforeRequestKernel.beginRequest({
      leaseId: pauseBeforeClaim.lease.id,
      claimToken: pauseBeforeClaim.claimToken,
      now: "2026-07-14T01:10:03.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_NOT_ACTIVE"
  );
assert.doesNotThrow(
    () => validateProspectRunQueueBridge(store, pauseBeforeRequestRun)
  );
const pauseRecoveryRun = createRun(
    runOwner,
    ["fake.pause-recovery-active", "fake.pause-recovery-waiting"]
  );
const pauseRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "pause-recovery-worker-1",
    allowedRunIds: [pauseRecoveryRun.id],
    claimSecret: "r".repeat(32)
  });
await pauseRecoveryKernel.start("2026-07-14T01:20:00.000Z");
const pauseRecoveryClaim = await pauseRecoveryKernel.claimNext(
    "2026-07-14T01:20:01.000Z"
  );
assert.ok(pauseRecoveryClaim);
const pauseRecoveryStarted = await pauseRecoveryKernel.beginRequest({
    leaseId: pauseRecoveryClaim.lease.id,
    claimToken: pauseRecoveryClaim.claimToken,
    now: "2026-07-14T01:20:02.000Z"
  });
assert.equal(pauseRecoveryStarted.ready, true);
await pauseRecoveryKernel.requestPause(
    pauseRecoveryRun.id,
    "2026-07-14T01:20:03.000Z"
  );
assert.equal(pauseRecoveryRun.status, "pause_requested");
const pauseRecoveryRestarted = new ProspectExecutionKernel({
    store,
    workerId: "pause-recovery-worker-2",
    allowedRunIds: [pauseRecoveryRun.id],
    claimSecret: "r".repeat(32)
  });
await pauseRecoveryRestarted.start("2026-07-14T01:20:04.000Z");
assert.equal(pauseRecoveryRun.status, "paused");
assert.equal(
    store.prospectRunShards.find((item) =>
      item.id === pauseRecoveryClaim.shard.id
    )?.status,
    "failed"
  );
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === pauseRecoveryRun.id
      && item.id !== pauseRecoveryClaim.shard.id
    )?.status,
    "paused"
  );
assert.doesNotThrow(
    () => validateProspectRunQueueBridge(store, pauseRecoveryRun)
  );
const cancelRun = createRun(runOwner, ["fake.cancel"]);
const cancelKernel = new ProspectExecutionKernel({
    store,
    workerId: "cancel-worker",
    allowedRunIds: [cancelRun.id],
    claimSecret: "x".repeat(32)
  });
await cancelKernel.start("2026-07-14T02:00:00.000Z");
const cancelProvider = new DeterministicFakeProspectProvider({
    "fake.cancel": [{
      kind: "success",
      acceptedCount: 9,
      rawCount: 9,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 9 },
      cost: { kind: "actual", amount: 0.03, currency: "USD" }
    }]
  });
const cancelClaim = await cancelKernel.claimNext(
    "2026-07-14T02:00:01.000Z"
  );
assert.ok(cancelClaim);
const cancelStarted = await cancelKernel.beginRequest({
    leaseId: cancelClaim.lease.id,
    claimToken: cancelClaim.claimToken,
    now: "2026-07-14T02:00:02.000Z"
  });
if (!cancelStarted.ready) throw new Error("cancel request did not start");
const pageCountBeforeCancel = store.prospectExecutionPages.length;
await cancelKernel.requestCancel(
    cancelRun.id,
    "2026-07-14T02:00:03.000Z"
  );
assert.equal(cancelRun.status, "cancel_requested");
await assert.rejects(
    cancelKernel.heartbeat({
      leaseId: cancelClaim.lease.id,
      claimToken: cancelClaim.claimToken,
      now: "2026-07-14T02:00:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_FENCE_INVALID"
  );
const cancelResponse = await cancelProvider.search(cancelStarted.request);
if (cancelResponse.step.kind !== "success") {
    throw new Error("cancel test expected success");
  }
const cancelledLate = await cancelKernel.completePage({
    leaseId: cancelClaim.lease.id,
    claimToken: cancelClaim.claimToken,
    result: cancelResponse.step,
    responseHash: cancelResponse.responseHash,
    now: "2026-07-14T02:00:05.000Z"
  });
assert.equal(cancelledLate.accepted, false);
assert.equal(cancelledLate.lateCancellation, true);
assert.equal(cancelRun.status, "cancelled");
assert.equal(store.prospectExecutionPages.length, pageCountBeforeCancel);
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.leaseId === cancelClaim.lease.id
    )?.status,
    "cancelled_late"
  );
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, cancelRun));
const cancelBeforeRequestRun = createRun(
    runOwner,
    ["fake.cancel-before"]
  );
const cancelBeforeRequestKernel = new ProspectExecutionKernel({
    store,
    workerId: "cancel-before-worker",
    allowedRunIds: [cancelBeforeRequestRun.id],
    claimSecret: "y".repeat(32)
  });
await cancelBeforeRequestKernel.start("2026-07-14T02:10:00.000Z");
const cancelBeforeClaim = await cancelBeforeRequestKernel.claimNext(
    "2026-07-14T02:10:01.000Z"
  );
assert.ok(cancelBeforeClaim);
await cancelBeforeRequestKernel.requestCancel(
    cancelBeforeRequestRun.id,
    "2026-07-14T02:10:02.000Z"
  );
assert.equal(cancelBeforeRequestRun.status, "cancelled");
assert.equal(
    store.prospectExecutionLeases.find((item) =>
      item.id === cancelBeforeClaim.lease.id
    )?.releaseReason,
    "CANCELLED_BEFORE_REQUEST"
  );
assert.equal(
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === cancelBeforeRequestRun.id
    )?.completionReason,
    "CANCELLED_BY_USER"
  );
assert.doesNotThrow(
    () => validateProspectRunQueueBridge(store, cancelBeforeRequestRun)
  );
const unknownRun = createRun(runOwner, ["fake.unknown"]);
const unknownKernel = new ProspectExecutionKernel({
    store,
    workerId: "unknown-worker-1",
    allowedRunIds: [unknownRun.id],
    claimSecret: "u".repeat(32)
  });
await unknownKernel.start("2026-07-14T03:00:00.000Z");
const unknownClaim = await unknownKernel.claimNext(
    "2026-07-14T03:00:01.000Z"
  );
assert.ok(unknownClaim);
const unknownStarted = await unknownKernel.beginRequest({
    leaseId: unknownClaim.lease.id,
    claimToken: unknownClaim.claimToken,
    now: "2026-07-14T03:00:02.000Z"
  });
assert.equal(unknownStarted.ready, true);
const recoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "unknown-worker-2",
    allowedRunIds: [unknownRun.id],
    claimSecret: "u".repeat(32)
  });
await recoveryKernel.start("2026-07-14T03:00:03.000Z");
assert.equal(unknownRun.status, "failed");
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.leaseId === unknownClaim.lease.id
    )?.status,
    "request_outcome_unknown"
  );
assert.equal(
    await recoveryKernel.claimNext("2026-07-14T03:00:04.000Z"),
    null,
    "REQUEST_OUTCOME_UNKNOWN 不得自动重试"
  );
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, unknownRun));
const partialRun = createRun(runOwner, ["fake.fail", "fake.continue"]);
const partialKernel = new ProspectExecutionKernel({
    store,
    workerId: "partial-worker",
    allowedRunIds: [partialRun.id],
    claimSecret: "f".repeat(32)
  });
await partialKernel.start("2026-07-14T04:00:00.000Z");
const partialProvider = new DeterministicFakeProspectProvider({
    "fake.fail": [
      {
        kind: "failure",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "timeout-1",
        retryable: true,
        retryAfterAt: "2026-07-14T04:00:02.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "unknown", amount: null, currency: "" }
      },
      {
        kind: "failure",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "timeout-2",
        retryable: true,
        retryAfterAt: "2026-07-14T04:00:03.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "unknown", amount: null, currency: "" }
      },
      {
        kind: "failure",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "timeout-3",
        retryable: true,
        retryAfterAt: "2026-07-14T04:00:04.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "unknown", amount: null, currency: "" }
      }
    ],
    "fake.continue": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "actual", amount: 0.01, currency: "USD" }
    }]
  });
await partialKernel.executeNext(
    partialProvider,
    "2026-07-14T04:00:01.000Z"
  );
await partialKernel.executeNext(
    partialProvider,
    "2026-07-14T04:00:02.000Z"
  );
await partialKernel.executeNext(
    partialProvider,
    "2026-07-14T04:00:03.000Z"
  );
assert.equal(
    store.agentJobs.find((item) =>
      item.id === store.prospectRunQueueChildBindings.find((binding) =>
        binding.runId === partialRun.id
        && store.prospectRunShards.find((shard) =>
          shard.id === binding.shardId
        )?.providerCode === "fake.fail"
      )?.jobId
    )?.status,
    "dead_letter"
  );
assert.equal(partialRun.status, "running");
await partialKernel.executeNext(
    partialProvider,
    "2026-07-14T04:00:04.000Z"
  );
assert.equal(partialRun.status, "partial_success");
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, partialRun));
const rollbackRun = createRun(runOwner, ["fake.rollback"]);
const rollbackWriterKernel = new ProspectExecutionKernel({
    store,
    workerId: "rollback-writer",
    allowedRunIds: [rollbackRun.id],
    claimSecret: "v".repeat(32),
    cursorSecret: "a".repeat(32)
  });
await rollbackWriterKernel.start("2026-07-14T05:00:00.000Z");
const rollbackProvider = new DeterministicFakeProspectProvider({
    "fake.rollback": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: true,
      cursor: "rollback-private-cursor",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  });
assert.equal(
    (
      await rollbackWriterKernel.executeNext(
        rollbackProvider,
        "2026-07-14T05:00:01.000Z"
      )
    ).kind,
    "success"
  );
const rollbackReaderKernel = new ProspectExecutionKernel({
    store,
    workerId: "rollback-reader",
    allowedRunIds: [rollbackRun.id],
    claimSecret: "v".repeat(32),
    cursorSecret: "b".repeat(32)
  });
await rollbackReaderKernel.start("2026-07-14T05:00:02.000Z");
const rollbackClaim = await rollbackReaderKernel.claimNext(
    "2026-07-14T05:00:03.000Z"
  );
assert.ok(rollbackClaim);
const beforeRejectedBegin = executionStateSnapshot();
await assert.rejects(
    rollbackReaderKernel.beginRequest({
      leaseId: rollbackClaim.lease.id,
      claimToken: rollbackClaim.claimToken,
      now: "2026-07-14T05:00:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_CURSOR_INVALID"
  );
assert.deepEqual(executionStateSnapshot(), beforeRejectedBegin);
assert.doesNotThrow(
    () => validateProspectRunQueueBridge(store, rollbackRun)
  );
await rollbackReaderKernel.requestCancel(
    rollbackRun.id,
    "2026-07-14T05:00:05.000Z"
  );
const shortTagRun = createRun(runOwner, ["fake.short-tag"]);
const shortTagWriterKernel = new ProspectExecutionKernel({
    store,
    workerId: "short-tag-writer",
    allowedRunIds: [shortTagRun.id],
    claimSecret: "w".repeat(32),
    cursorSecret: "c".repeat(32)
  });
await shortTagWriterKernel.start("2026-07-14T05:10:00.000Z");
const shortTagProvider = new DeterministicFakeProspectProvider({
    "fake.short-tag": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: true,
      cursor: "short-tag-private-cursor",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  });
assert.equal(
    (
      await shortTagWriterKernel.executeNext(
        shortTagProvider,
        "2026-07-14T05:10:01.000Z"
      )
    ).kind,
    "success"
  );
const shortTagReaderKernel = new ProspectExecutionKernel({
    store,
    workerId: "short-tag-reader",
    allowedRunIds: [shortTagRun.id],
    claimSecret: "w".repeat(32),
    cursorSecret: "c".repeat(32)
  });
await shortTagReaderKernel.start("2026-07-14T05:10:02.000Z");
const shortTagClaim = await shortTagReaderKernel.claimNext(
    "2026-07-14T05:10:03.000Z"
  );
assert.ok(shortTagClaim);
const shortTagCheckpoint =
    store.prospectExecutionCheckpoints.find(
      (item) => item.runId === shortTagRun.id
    )!;
const shortTagParts = shortTagCheckpoint.encryptedCursor.split(".");
shortTagParts[2] = Buffer.from(
    shortTagParts[2]!,
    "base64url"
  ).subarray(0, 15).toString("base64url");
shortTagCheckpoint.encryptedCursor = shortTagParts.join(".");
const beforeShortTagRejection = executionStateSnapshot();
await assert.rejects(
    shortTagReaderKernel.beginRequest({
      leaseId: shortTagClaim.lease.id,
      claimToken: shortTagClaim.claimToken,
      now: "2026-07-14T05:10:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_CURSOR_INVALID"
  );
assert.deepEqual(executionStateSnapshot(), beforeShortTagRejection);
await shortTagReaderKernel.requestCancel(
    shortTagRun.id,
    "2026-07-14T05:10:05.000Z"
  );
const cursorHashRun = createRun(runOwner, ["fake.cursor-hash"]);
const cursorHashWriterKernel = new ProspectExecutionKernel({
    store,
    workerId: "cursor-hash-writer",
    allowedRunIds: [cursorHashRun.id],
    claimSecret: "z".repeat(32),
    cursorSecret: "d".repeat(32)
  });
await cursorHashWriterKernel.start("2026-07-14T05:20:00.000Z");
const cursorHashProvider = new DeterministicFakeProspectProvider({
    "fake.cursor-hash": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: true,
      cursor: "hash-private-cursor",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  });
assert.equal(
    (
      await cursorHashWriterKernel.executeNext(
        cursorHashProvider,
        "2026-07-14T05:20:01.000Z"
      )
    ).kind,
    "success"
  );
const cursorHashReaderKernel = new ProspectExecutionKernel({
    store,
    workerId: "cursor-hash-reader",
    allowedRunIds: [cursorHashRun.id],
    claimSecret: "z".repeat(32),
    cursorSecret: "d".repeat(32)
  });
await cursorHashReaderKernel.start("2026-07-14T05:20:02.000Z");
const cursorHashClaim = await cursorHashReaderKernel.claimNext(
    "2026-07-14T05:20:03.000Z"
  );
assert.ok(cursorHashClaim);
const cursorHashCheckpoint =
    store.prospectExecutionCheckpoints.find(
      (item) => item.runId === cursorHashRun.id
    )!;
cursorHashCheckpoint.cursorHash = "0".repeat(64);
const beforeCursorHashRejection = executionStateSnapshot();
await assert.rejects(
    cursorHashReaderKernel.beginRequest({
      leaseId: cursorHashClaim.lease.id,
      claimToken: cursorHashClaim.claimToken,
      now: "2026-07-14T05:20:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_CURSOR_INVALID"
  );
assert.deepEqual(executionStateSnapshot(), beforeCursorHashRejection);
await cursorHashReaderKernel.requestCancel(
    cursorHashRun.id,
    "2026-07-14T05:20:05.000Z"
  );
const crossRunSnapshot = snapshot(["fake.cross-run-position"]);
crossRunSnapshot.providerPlan[0]!.pageLimit = 1;
const crossRunSource = createRun(
    runOwner,
    ["fake.cross-run-position"],
    crossRunSnapshot
  );
const crossRunCursorSecret = "x".repeat(32);
const crossRunSourceKernel = new ProspectExecutionKernel({
    store,
    workerId: "cross-run-source-worker",
    allowedRunIds: [crossRunSource.id],
    claimSecret: "y".repeat(32),
    cursorSecret: crossRunCursorSecret
  });
await crossRunSourceKernel.start("2026-07-14T05:25:00.000Z");
const crossRunSourceProvider =
    new DeterministicFakeProspectProvider({
      "fake.cross-run-position": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "cross-run-page-2",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
assert.equal(
    (
      await crossRunSourceKernel.executeNext(
        crossRunSourceProvider,
        "2026-07-14T05:25:01.000Z"
      )
    ).kind,
    "success"
  );
const continuablePosition =
    store.prospectStrategySourcePositions.find((item) =>
      item.sourceRunId === crossRunSource.id
    );
assert.ok(continuablePosition);
assert.equal(continuablePosition.status, "continuable");
assert.equal(continuablePosition.version, 1);
assert.equal(
    continuablePosition.encryptedCursor.includes("cross-run-page-2"),
    false
  );
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === crossRunSource.id
    )?.hasCursor,
    false
  );
assert.equal(
    JSON.stringify(store.prospectExecutionEvents.filter((item) =>
      item.runId === crossRunSource.id
    )).includes("cross-run-page-2"),
    false
  );
const crossRunResume = repeatedRun(runOwner, crossRunSource);
const crossRunResumeKernel = new ProspectExecutionKernel({
    store,
    workerId: "cross-run-resume-worker",
    allowedRunIds: [crossRunResume.id],
    claimSecret: "y".repeat(32),
    cursorSecret: crossRunCursorSecret
  });
await crossRunResumeKernel.start("2026-07-14T05:25:02.000Z");
const crossRunResumeProvider =
    new DeterministicFakeProspectProvider({
      "fake.cross-run-position": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
let resumedCursor = "";
assert.equal(
    (
      await crossRunResumeKernel.executeNext({
        search: async (request) => {
          resumedCursor = request.cursor;
          return crossRunResumeProvider.search(request);
        }
      }, "2026-07-14T05:25:03.000Z")
    ).kind,
    "success"
  );
assert.equal(resumedCursor, "cross-run-page-2");
const exhaustedPosition =
    store.prospectStrategySourcePositions.find((item) =>
      item.id === continuablePosition.id
    );
assert.ok(exhaustedPosition);
assert.equal(exhaustedPosition.status, "exhausted");
assert.equal(exhaustedPosition.version, 2);
assert.equal(exhaustedPosition.encryptedCursor, "");
assert.equal(exhaustedPosition.sourceRunId, crossRunResume.id);
const crossRunExhausted = repeatedRun(runOwner, crossRunSource);
const crossRunExhaustedKernel = new ProspectExecutionKernel({
    store,
    workerId: "cross-run-exhausted-worker",
    allowedRunIds: [crossRunExhausted.id],
    claimSecret: "y".repeat(32),
    cursorSecret: crossRunCursorSecret
  });
await crossRunExhaustedKernel.start("2026-07-14T05:25:04.000Z");
let exhaustedProviderCalls = 0;
assert.equal(
    (
      await crossRunExhaustedKernel.executeNext({
        search: async () => {
          exhaustedProviderCalls += 1;
          throw new Error("exhausted position must not call Provider");
        }
      }, "2026-07-14T05:25:05.000Z")
    ).kind,
    "idle"
  );
assert.equal(exhaustedProviderCalls, 0);
assert.equal(crossRunExhausted.status, "succeeded_empty");
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === crossRunExhausted.id
    )?.status,
    "succeeded_empty"
  );
assert.equal(
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === crossRunExhausted.id
    )?.completionReason,
    "SOURCE_POSITION_EXHAUSTED"
  );
const failedResumeSnapshot = snapshot(["fake.failed-resume"]);
failedResumeSnapshot.providerPlan[0]!.pageLimit = 1;
const failedResumeSource = createRun(
    runOwner,
    ["fake.failed-resume"],
    failedResumeSnapshot
  );
const failedResumeCursorSecret = "f".repeat(32);
const failedResumeSourceKernel = new ProspectExecutionKernel({
    store,
    workerId: "failed-resume-source-worker",
    allowedRunIds: [failedResumeSource.id],
    claimSecret: "g".repeat(32),
    cursorSecret: failedResumeCursorSecret
  });
await failedResumeSourceKernel.start("2026-07-14T05:26:00.000Z");
const failedResumeSourceProvider =
    new DeterministicFakeProspectProvider({
      "fake.failed-resume": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "retry-this-page",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
await failedResumeSourceKernel.executeNext(
    failedResumeSourceProvider,
    "2026-07-14T05:26:01.000Z"
  );
const positionBeforeFailure = structuredClone(
    store.prospectStrategySourcePositions.find((item) =>
      item.sourceRunId === failedResumeSource.id
    )
  );
assert.ok(positionBeforeFailure);
const failedResumeRun = repeatedRun(runOwner, failedResumeSource);
const failedResumeKernel = new ProspectExecutionKernel({
    store,
    workerId: "failed-resume-worker",
    allowedRunIds: [failedResumeRun.id],
    claimSecret: "g".repeat(32),
    cursorSecret: failedResumeCursorSecret
  });
await failedResumeKernel.start("2026-07-14T05:26:02.000Z");
const failedResumeProvider =
    new DeterministicFakeProspectProvider({
      "fake.failed-resume": [{
        kind: "failure",
        errorCode: "PROVIDER_REJECTED",
        errorMessage: "request rejected",
        retryable: false,
        retryAfterAt: "",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "unknown", amount: null, currency: "" }
      }]
    });
let failedResumeCursor = "";
assert.equal(
    (
      await failedResumeKernel.executeNext({
        search: async (request) => {
          failedResumeCursor = request.cursor;
          return failedResumeProvider.search(request);
        }
      }, "2026-07-14T05:26:03.000Z")
    ).kind,
    "failure"
  );
assert.equal(failedResumeCursor, "retry-this-page");
assert.deepEqual(
    store.prospectStrategySourcePositions.find((item) =>
      item.id === positionBeforeFailure.id
    ),
    positionBeforeFailure
  );
const changedQueryRun = repeatedRun(
    runOwner,
    failedResumeSource,
    (executionSnapshot) => {
      executionSnapshot.strategy.queryFingerprint = "e".repeat(64);
    }
  );
const changedQueryKernel = new ProspectExecutionKernel({
    store,
    workerId: "changed-query-worker",
    allowedRunIds: [changedQueryRun.id],
    claimSecret: "g".repeat(32),
    cursorSecret: failedResumeCursorSecret
  });
await changedQueryKernel.start("2026-07-14T05:26:04.000Z");
const changedQueryProvider =
    new DeterministicFakeProspectProvider({
      "fake.failed-resume": [{
        kind: "success",
        acceptedCount: 0,
        rawCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
let changedQueryCursor = "not-observed";
await changedQueryKernel.executeNext({
    search: async (request) => {
      changedQueryCursor = request.cursor;
      return changedQueryProvider.search(request);
    }
  }, "2026-07-14T05:26:05.000Z");
assert.equal(changedQueryCursor, "");
const isolatedOwner: User = {
    ...runOwner,
    id: `u_isolated_${randomUUID()}`,
    name: "Isolated Owner",
    email: `isolated-${randomUUID()}@example.test`
  };
store.users.push(isolatedOwner);
const isolatedOwnerRun = repeatedRun(isolatedOwner, failedResumeSource);
const isolatedOwnerKernel = new ProspectExecutionKernel({
    store,
    workerId: "isolated-owner-worker",
    allowedRunIds: [isolatedOwnerRun.id],
    claimSecret: "g".repeat(32),
    cursorSecret: failedResumeCursorSecret
  });
await isolatedOwnerKernel.start("2026-07-14T05:26:06.000Z");
const isolatedOwnerProvider =
    new DeterministicFakeProspectProvider({
      "fake.failed-resume": [{
        kind: "success",
        acceptedCount: 0,
        rawCount: 0,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
let isolatedOwnerCursor = "not-observed";
await isolatedOwnerKernel.executeNext({
    search: async (request) => {
      isolatedOwnerCursor = request.cursor;
      return isolatedOwnerProvider.search(request);
    }
  }, "2026-07-14T05:26:07.000Z");
assert.equal(isolatedOwnerCursor, "");
const slowResponseRun = createRun(runOwner, ["fake.slow-response"]);
const slowResponseKernel = new ProspectExecutionKernel({
    store,
    workerId: "slow-response-worker",
    allowedRunIds: [slowResponseRun.id],
    claimSecret: "l".repeat(32),
    leaseMs: 1_000,
    deadlineMs: 1_000
  });
await slowResponseKernel.start("2026-07-14T05:30:00.000Z");
const slowResponseProvider = new DelayedFakeProspectProvider({
    "fake.slow-response": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  }, 1_100);
await assert.rejects(
    slowResponseKernel.executeNext(
      slowResponseProvider,
      "2026-07-14T05:30:01.000Z"
    ),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_FENCE_INVALID"
  );
assert.equal(
    store.prospectExecutionPages.some(
      (item) => item.runId === slowResponseRun.id
    ),
    false
  );
assert.equal(
    store.prospectExecutionAttempts.find(
      (item) => item.runId === slowResponseRun.id
    )?.status,
    "request_started"
  );
assert.equal(
    await slowResponseKernel.recoverExpiredLeases(
      "2026-07-14T05:30:03.000Z"
    ),
    1
  );
assert.equal(slowResponseRun.status, "failed");
assert.equal(
    store.prospectExecutionAttempts.find(
      (item) => item.runId === slowResponseRun.id
    )?.status,
    "request_outcome_unknown"
  );
const quotaRun = repeatedRun(runOwner, run, (value) => {
    value.strategy.id = `pstr_${randomUUID()}`;
    value.strategy.queryFingerprint = "e".repeat(64);
    value.globalResultLimit = 5;
    value.providerPlan.forEach((provider) => {
      provider.pageLimit = 10;
      provider.resultLimit = 20;
    });
  });
const quotaKernel = new ProspectExecutionKernel({
    store,
    workerId: "quota-worker",
    allowedRunIds: [quotaRun.id],
    claimSecret: "q".repeat(32)
  });
await quotaKernel.start("2026-07-14T06:00:00.000Z");
const quotaProvider = new DeterministicFakeProspectProvider({
    "fake.alpha": [{
      kind: "success",
      acceptedCount: 3,
      rawCount: 3,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 3 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }],
    "fake.beta": [{
      kind: "success",
      acceptedCount: 20,
      rawCount: 20,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 20 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  });
const quotaFirst = await quotaKernel.claimNext("2026-07-14T06:00:01.000Z");
assert.ok(quotaFirst);
const quotaPrepared = await quotaKernel.prepareProviderRequest({
    leaseId: quotaFirst.lease.id,
    claimToken: quotaFirst.claimToken,
    now: "2026-07-14T06:00:02.000Z"
  });
assert.equal(quotaPrepared.providerRequest.requestedResultLimit, 3);
const quotaFirstResponse = await quotaKernel.dispatchPreparedProviderRequest(quotaProvider, {
    leaseId: quotaFirst.lease.id,
    claimToken: quotaFirst.claimToken,
    ledgerId: quotaPrepared.ledger.id,
    now: "2026-07-14T06:00:03.000Z"
  });
assert.equal(quotaFirstResponse.kind, "response_received");
await quotaKernel.settlePersistedProviderResponse({
    teamId: quotaRun.teamId,
    ownerId: quotaRun.ownerId,
    runId: quotaRun.id,
    ledgerId: quotaPrepared.ledger.id,
    expectedResponseHash: quotaFirstResponse.response.responseHash,
    now: "2026-07-14T06:00:03.500Z"
  });
const quotaSecond = await quotaKernel.claimNext("2026-07-14T06:00:04.000Z");
assert.ok(quotaSecond);
const quotaSecondPrepared = await quotaKernel.prepareProviderRequest({
    leaseId: quotaSecond.lease.id,
    claimToken: quotaSecond.claimToken,
    now: "2026-07-14T06:00:05.000Z"
  });
assert.equal(quotaSecondPrepared.providerRequest.requestedResultLimit, 2);
const quotaSecondResponse = await quotaKernel.dispatchPreparedProviderRequest(quotaProvider, {
    leaseId: quotaSecond.lease.id,
    claimToken: quotaSecond.claimToken,
    ledgerId: quotaSecondPrepared.ledger.id,
    now: "2026-07-14T06:00:06.000Z"
  });
assert.equal(quotaSecondResponse.kind, "response_received");
await quotaKernel.settlePersistedProviderResponse({
    teamId: quotaRun.teamId,
    ownerId: quotaRun.ownerId,
    runId: quotaRun.id,
    ledgerId: quotaSecondPrepared.ledger.id,
    expectedResponseHash: quotaSecondResponse.response.responseHash,
    now: "2026-07-14T06:00:06.500Z"
  });
assert.equal(quotaRun.status, "succeeded");
assert.equal(
    store.prospectExecutionCheckpoints
      .filter((item) => item.runId === quotaRun.id)
      .reduce((sum, item) => sum + item.acceptedCount, 0),
    5
  );
const failureRun = repeatedRun(runOwner, run, (value) => {
    value.strategy.id = `pstr_${randomUUID()}`;
    value.strategy.queryFingerprint = "f".repeat(64);
    value.globalResultLimit = 6;
    value.providerPlan.push({
      ...value.providerPlan[0]!,
      providerCode: "fake.gamma",
      position: value.providerPlan.length + 1
    });
    value.providerPlan.forEach((provider) => {
      provider.pageLimit = 10;
      provider.resultLimit = 20;
    });
  });
const failureKernel = new ProspectExecutionKernel({
    store,
    workerId: "quota-failure-worker",
    allowedRunIds: [failureRun.id],
    claimSecret: "r".repeat(32)
  });
await failureKernel.start("2026-07-14T06:10:00.000Z");
const failureProvider = new DeterministicFakeProspectProvider({
    "fake.alpha": [{
      kind: "failure",
      errorCode: "SOURCE_DOWN",
      errorMessage: "source unavailable",
      retryable: false,
      retryAfterAt: "",
      usage: { requestUnits: 1, resultUnits: 0 },
      cost: { kind: "unknown", amount: null, currency: "" }
    }],
    "fake.beta": [{
      kind: "success",
      acceptedCount: 20,
      rawCount: 20,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 20 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }],
    "fake.gamma": [{
      kind: "success",
      acceptedCount: 20,
      rawCount: 20,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 20 },
      cost: { kind: "actual", amount: 0, currency: "USD" }
    }]
  });
assert.equal(
    (await failureKernel.executeNext(
      failureProvider,
      "2026-07-14T06:10:01.000Z"
    )).kind,
    "failure"
  );
assert.equal(
    (await failureKernel.executeNext(
      failureProvider,
      "2026-07-14T06:10:02.000Z"
    )).kind,
    "success"
  );
assert.equal(
    (await failureKernel.executeNext(
      failureProvider,
      "2026-07-14T06:10:03.000Z"
    )).kind,
    "success"
  );
assert.equal(failureRun.status, "partial_success");
assert.equal(
    store.prospectExecutionCheckpoints
      .filter((item) => item.runId === failureRun.id)
      .reduce((sum, item) => sum + item.acceptedCount, 0),
    6
  );
const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
assert.throws(
    () => new ProspectExecutionKernel({
      store,
      workerId: "production-worker",
      allowedRunIds: [run.id],
      claimSecret: "s".repeat(32)
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PERSISTED_RUN_SCOPE_REQUIRED"
  );
process.env.NODE_ENV = previousNodeEnv;
console.log("Prospect execution claim/lease tests passed");
}
