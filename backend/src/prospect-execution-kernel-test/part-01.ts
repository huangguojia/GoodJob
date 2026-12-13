// prospect-execution-kernel-test 第 1/3 段：原 try 块第 2–1222 行，
// 281 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import {
  ProspectExecutionKernel,
  ProspectExecutionKernelError
} from "../prospect-execution-kernel.js";
import {
  DeterministicFakeProspectProvider
} from "../prospect-fake-provider.js";
import {
  prospectProviderResponseComponentHashes,
  prospectProviderResponseHash
} from "../prospect-provider-request-ledger.js";
import {
  registerProspectRunQueueBridge,
  validateProspectRunQueueBridge
} from "../prospect-run-queue-bridge.js";
import { InspectingFakeProspectProvider, clearExecutionState, createRun, executionStateSnapshot, owner, store } from "./harness.js";

export async function runPart1() {
clearExecutionState();
const runOwner = owner();
const run = createRun(runOwner, ["fake.alpha", "fake.beta"]);
assert.throws(
    () => new ProspectExecutionKernel({
      store,
      workerId: "worker-1",
      allowedRunIds: [],
      claimSecret: "s".repeat(32)
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_ALLOWED_RUNS_REQUIRED"
  );
assert.throws(
    () => new ProspectExecutionKernel({
      store,
      workerId: "worker-1",
      allowedRunIds: [run.id],
      claimSecret: "s".repeat(32),
      providerRequestIdempotencySecret: "weak"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_IDEMPOTENCY_SECRET_WEAK"
  );
assert.throws(
    () => new ProspectExecutionKernel({
      store,
      workerId: "worker-1",
      allowedRunIds: [run.id],
      claimSecret: "s".repeat(32),
      providerRequestEnvelopeSecret: "weak"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_ENVELOPE_SECRET_WEAK"
  );
assert.throws(
    () => new ProspectExecutionKernel({
      store,
      workerId: "worker-1",
      allowedRunIds: [run.id],
      claimSecret: "s".repeat(32),
      providerResponseEnvelopeSecret: "weak"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_SECRET_WEAK"
  );
const kernel = new ProspectExecutionKernel({
    store,
    workerId: "worker-1",
    allowedRunIds: [run.id],
    claimSecret: "s".repeat(32),
    leaseMs: 5_000,
    deadlineMs: 20_000
  });
const state = await kernel.start("2026-07-14T00:00:01.000Z");
assert.equal(state.kernelEpoch, 1);
const first = await kernel.claimNext("2026-07-14T00:00:02.000Z");
assert.ok(first);
assert.equal(first.shard.providerCode, "fake.alpha");
assert.equal(first.job.status, "running");
assert.equal(store.prospectSearchRuns[0]?.status, "running");
assert.equal(store.prospectExecutionAttempts.length, 1);
assert.equal(store.prospectExecutionAttempts[0]?.status, "claimed");
assert.equal(store.prospectExecutionAttempts[0]?.providerAttemptNo, 0);
assert.equal(store.prospectExecutionLeases.length, 1);
assert.equal(store.prospectExecutionLeases[0]?.claimTokenHmac.includes(
    first.claimToken
  ), false);
assert.equal(
    await kernel.claimNext("2026-07-14T00:00:03.000Z"),
    null,
    "同一 Run 有活动租约时不能领取第二个子任务"
  );
const heartbeat = await kernel.heartbeat({
    leaseId: first.lease.id,
    claimToken: first.claimToken,
    now: "2026-07-14T00:00:04.000Z"
  });
assert.equal(heartbeat.expiresAt, "2026-07-14T00:00:09.000Z");
await assert.rejects(
    kernel.heartbeat({
      leaseId: first.lease.id,
      claimToken: "invalid-token",
      now: "2026-07-14T00:00:05.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_CLAIM_TOKEN_INVALID"
  );
const restarted = new ProspectExecutionKernel({
    store,
    workerId: "worker-2",
    allowedRunIds: [run.id],
    claimSecret: "s".repeat(32)
  });
const restartedState = await restarted.start("2026-07-14T00:00:06.000Z");
assert.equal(restartedState.kernelEpoch, 2);
assert.equal(store.prospectExecutionLeases[0]?.status, "expired");
assert.equal(store.prospectRunShards[0]?.status, "queued");
assert.equal(store.agentJobs.find((item) =>
    item.id === first.job.id
  )?.status, "queued");
const reclaimed = await restarted.claimNext(
    "2026-07-14T00:00:07.000Z"
  );
assert.ok(reclaimed);
assert.equal(reclaimed.job.id, first.job.id);
assert.equal(reclaimed.lease.fenceToken, 2);
assert.equal(store.prospectExecutionAttempts.length, 2);
assert.equal(store.prospectExecutionAttempts[0]?.status, "failed");
assert.equal(store.prospectExecutionAttempts[0]?.providerAttemptNo, 0);
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, run));
const executionKernel = new ProspectExecutionKernel({
    store,
    workerId: "worker-3",
    allowedRunIds: [run.id],
    claimSecret: "s".repeat(32)
  });
await executionKernel.start("2026-07-14T00:00:08.000Z");
const provider = new DeterministicFakeProspectProvider({
    "fake.alpha": [
      {
        kind: "success",
        acceptedCount: 2,
        rawCount: 3,
        invalidCount: 1,
        duplicateCount: 0,
        hasMore: true,
        cursor: "secret-alpha-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 3 },
        cost: { kind: "estimated", amount: 0.01, currency: "USD" }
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
        cost: { kind: "actual", amount: 0.02, currency: "USD" }
      }
    ],
    "fake.beta": [
      {
        kind: "failure",
        errorCode: "PROVIDER_RATE_LIMITED",
        errorMessage: "rate limited",
        retryable: true,
        retryAfterAt: "2026-07-14T00:00:20.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "unknown", amount: null, currency: "" }
      },
      {
        kind: "failure",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "timeout",
        retryable: true,
        retryAfterAt: "2026-07-14T00:00:30.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "estimated", amount: 0.01, currency: "USD" }
      },
      {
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
      }
    ]
  });
assert.equal(
    (await executionKernel.executeNext(
      provider,
      "2026-07-14T00:00:09.000Z"
    )).kind,
    "success"
  );
const alphaCheckpoint = store.prospectExecutionCheckpoints.find((item) =>
    item.runId === run.id && item.providerCode === "fake.alpha"
  )!;
assert.equal(alphaCheckpoint.checkpointNo, 2);
assert.equal(alphaCheckpoint.checkpointCallCount, 0);
assert.equal(alphaCheckpoint.acceptedCount, 2);
assert.ok(alphaCheckpoint.encryptedCursor);
assert.equal(
    alphaCheckpoint.encryptedCursor.includes("secret-alpha-cursor"),
    false
  );
assert.equal(
    (await executionKernel.executeNext(
      provider,
      "2026-07-14T00:00:10.000Z"
    )).kind,
    "success"
  );
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === run.id && item.providerCode === "fake.alpha"
    )?.status,
    "succeeded"
  );
const firstBeta = await executionKernel.executeNext(
    provider,
    "2026-07-14T00:00:11.000Z"
  );
assert.equal(firstBeta.kind, "failure");
assert.equal(
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === run.id && item.providerCode === "fake.beta"
    )?.checkpointCallCount,
    1
  );
assert.equal(
    (await executionKernel.executeNext(
      provider,
      "2026-07-14T00:00:12.000Z"
    )).kind,
    "idle",
    "retryAfterAt 到达前不能再次调用 Provider"
  );
assert.equal(
    (await executionKernel.executeNext(
      provider,
      "2026-07-14T00:00:20.000Z"
    )).kind,
    "failure"
  );
assert.equal(
    (await executionKernel.executeNext(
      provider,
      "2026-07-14T00:00:30.000Z"
    )).kind,
    "success"
  );
const betaCheckpoint = store.prospectExecutionCheckpoints.find((item) =>
    item.runId === run.id && item.providerCode === "fake.beta"
  )!;
assert.equal(betaCheckpoint.checkpointCallCount, 3);
assert.equal(store.prospectSearchRuns[0]?.status, "succeeded");
assert.equal(store.prospectExecutionPages.length, 3);
assert.equal(
    store.prospectExecutionPages.reduce(
      (sum, item) => sum + item.acceptedCount,
      0
    ),
    3
  );
assert.equal(
    store.prospectExecutionAttempts.filter((item) =>
      item.providerAttemptNo > 0
    ).length,
    5
  );
assert.equal(JSON.stringify(store.prospectExecutionPages).includes(
    "secret-alpha-cursor"
  ), false);
assert.doesNotThrow(() => validateProspectRunQueueBridge(store, run));
const prepareRun = createRun(runOwner, ["fake.prepare"]);
const prepareKernel = new ProspectExecutionKernel({
    store,
    workerId: "prepare-worker",
    allowedRunIds: [prepareRun.id],
    claimSecret: "g".repeat(32),
    providerRequestIdempotencySecret: "i".repeat(32),
    providerRequestEnvelopeSecret: "e".repeat(32)
  });
await prepareKernel.start("2026-07-14T00:10:00.000Z");
const prepareProvider = new DeterministicFakeProspectProvider({
    "fake.prepare": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "unknown", amount: null, currency: "" }
    }]
  });
const prepareClaim = await prepareKernel.claimNext(
    "2026-07-14T00:10:01.000Z"
  );
assert.ok(prepareClaim);
const prepareCheckpoint =
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === prepareRun.id
    )!;
const prepareJob = store.agentJobs.find((item) =>
    item.id === prepareClaim.job.id
  )!;
const throttleCountBeforePrepare =
    store.prospectExecutionThrottleBuckets.length;
const prepared = await prepareKernel.prepareProviderRequest({
    leaseId: prepareClaim.lease.id,
    claimToken: prepareClaim.claimToken,
    now: "2026-07-14T00:10:02.000Z"
  });
assert.equal(prepared.ledger.status, "prepared");
assert.equal(prepared.ledger.teamId, runOwner.teamId);
assert.equal(prepared.ledger.ownerId, runOwner.id);
assert.equal(prepared.ledger.originAttemptId, prepareClaim.attempt.id);
assert.equal(prepared.ledger.logicalRequestNo, 1);
assert.equal(prepared.providerRequest.checkpointCallNo, 1);
assert.equal(prepared.dispatchRequest.connectionId, "fake:fake.prepare");
assert.equal(
    prepared.dispatchRequest.endpointCode,
    "company-search"
  );
assert.equal(
    store.prospectProviderRequestLedgers.filter((item) =>
      item.runId === prepareRun.id
    ).length,
    1
  );
assert.equal(
    store.prospectProviderRequestAttemptBindings.filter((item) =>
      item.ledgerId === prepared.ledger.id
    ).length,
    1
  );
assert.deepEqual(
    store.prospectProviderRequestEvents
      .filter((item) => item.ledgerId === prepared.ledger.id)
      .map((item) => [item.sequence, item.eventType]),
    [[1, "prepared"]]
  );
assert.equal(prepareProvider.listPhysicalCalls().length, 0);
assert.equal(prepareClaim.attempt.status, "claimed");
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.id === prepareClaim.attempt.id
    )?.status,
    "claimed"
  );
assert.equal(
    store.prospectExecutionLeases.find((item) =>
      item.id === prepareClaim.lease.id
    )?.requestStartedAt,
    ""
  );
assert.equal(prepareCheckpoint.totalCallCount, 0);
assert.equal(prepareCheckpoint.checkpointCallCount, 0);
assert.equal(prepareJob.attemptCount, 0);
assert.equal(
    store.prospectExecutionThrottleBuckets.length,
    throttleCountBeforePrepare
  );
assert.equal(
    prepared.ledger.encryptedRequestEnvelope.includes(
      "industrial lighting"
    ),
    false
  );
const preparedAgain = await prepareKernel.prepareProviderRequest({
    leaseId: prepareClaim.lease.id,
    claimToken: prepareClaim.claimToken,
    now: "2026-07-14T00:10:03.000Z"
  });
assert.equal(preparedAgain.ledger.id, prepared.ledger.id);
assert.equal(
    store.prospectProviderRequestLedgers.filter((item) =>
      item.runId === prepareRun.id
    ).length,
    1
  );
assert.equal(
    store.prospectProviderRequestAttemptBindings.filter((item) =>
      item.ledgerId === prepared.ledger.id
    ).length,
    1
  );
assert.equal(
    store.prospectProviderRequestEvents.filter((item) =>
      item.ledgerId === prepared.ledger.id
    ).length,
    1
  );
await prepareKernel.requestPause(
    prepareRun.id,
    "2026-07-14T00:10:04.000Z"
  );
assert.equal(prepareRun.status, "paused");
assert.equal(
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === prepared.ledger.id
    )?.status,
    "prepared"
  );
await assert.rejects(
    prepareKernel.dispatchPreparedProviderRequest(prepareProvider, {
      leaseId: prepareClaim.lease.id,
      claimToken: prepareClaim.claimToken,
      ledgerId: prepared.ledger.id,
      now: "2026-07-14T00:10:04.500Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_NOT_ACTIVE"
  );
assert.equal(prepareProvider.listPhysicalCalls().length, 0);
await prepareKernel.resume(
    prepareRun.id,
    "2026-07-14T00:10:05.000Z"
  );
const resumedPrepareClaim = await prepareKernel.claimNext(
    "2026-07-14T00:10:06.000Z"
  );
assert.ok(resumedPrepareClaim);
const reboundPrepared = await prepareKernel.prepareProviderRequest({
    leaseId: resumedPrepareClaim.lease.id,
    claimToken: resumedPrepareClaim.claimToken,
    now: "2026-07-14T00:10:07.000Z"
  });
assert.equal(reboundPrepared.ledger.id, prepared.ledger.id);
assert.deepEqual(
    store.prospectProviderRequestAttemptBindings
      .filter((item) => item.ledgerId === prepared.ledger.id)
      .map((item) => item.bindingNo),
    [1, 2]
  );
await prepareKernel.requestCancel(
    prepareRun.id,
    "2026-07-14T00:10:08.000Z"
  );
const cancelledPreparedLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === prepared.ledger.id
    )!;
assert.equal(cancelledPreparedLedger.status, "settled");
assert.equal(
    cancelledPreparedLedger.settlementKind,
    "cancelled_before_dispatch"
  );
assert.equal(cancelledPreparedLedger.dispatchStartedAt, "");
assert.ok(cancelledPreparedLedger.settlementHash);
assert.deepEqual(
    store.prospectProviderRequestEvents
      .filter((item) => item.ledgerId === prepared.ledger.id)
      .map((item) => [item.sequence, item.fromStatus, item.toStatus]),
    [
      [1, "", "prepared"],
      [2, "prepared", "settled"]
    ]
  );
await assert.rejects(
    prepareKernel.dispatchPreparedProviderRequest(prepareProvider, {
      leaseId: resumedPrepareClaim.lease.id,
      claimToken: resumedPrepareClaim.claimToken,
      ledgerId: prepared.ledger.id,
      now: "2026-07-14T00:10:09.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_NOT_ACTIVE"
  );
assert.equal(prepareProvider.listPhysicalCalls().length, 0);
const cursorPrepareRun = createRun(
    runOwner,
    ["fake.prepare-cursor"]
  );
const cursorPrepareKernel = new ProspectExecutionKernel({
    store,
    workerId: "prepare-cursor-worker",
    allowedRunIds: [cursorPrepareRun.id],
    claimSecret: "h".repeat(32),
    cursorSecret: "c".repeat(32),
    providerRequestEnvelopeSecret: "n".repeat(32)
  });
await cursorPrepareKernel.start("2026-07-14T00:20:00.000Z");
const cursorPrepareProvider = new DeterministicFakeProspectProvider({
    "fake.prepare-cursor": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: true,
      cursor: "prepare-private-cursor",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "unknown", amount: null, currency: "" }
    }]
  });
assert.equal(
    (
      await cursorPrepareKernel.executeNext(
        cursorPrepareProvider,
        "2026-07-14T00:20:01.000Z"
      )
    ).kind,
    "success"
  );
const cursorPrepareClaim = await cursorPrepareKernel.claimNext(
    "2026-07-14T00:20:02.000Z"
  );
assert.ok(cursorPrepareClaim);
const cursorCheckpoint =
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === cursorPrepareRun.id
    )!;
const cursorJob = store.agentJobs.find((item) =>
    item.id === cursorPrepareClaim.job.id
  )!;
const cursorCountsBefore = {
    total: cursorCheckpoint.totalCallCount,
    checkpoint: cursorCheckpoint.checkpointCallCount,
    attempts: cursorJob.attemptCount
  };
const cursorPrepared =
    await cursorPrepareKernel.prepareProviderRequest({
      leaseId: cursorPrepareClaim.lease.id,
      claimToken: cursorPrepareClaim.claimToken,
      now: "2026-07-14T00:20:03.000Z"
    });
assert.equal(
    cursorPrepared.providerRequest.cursor,
    "prepare-private-cursor"
  );
assert.equal(
    cursorPrepared.ledger.encryptedRequestEnvelope.includes(
      "prepare-private-cursor"
    ),
    false
  );
assert.equal(
    cursorPrepared.ledger.encryptedRequestEnvelope.includes(
      "industrial lighting"
    ),
    false
  );
assert.deepEqual({
    total: cursorCheckpoint.totalCallCount,
    checkpoint: cursorCheckpoint.checkpointCallCount,
    attempts: cursorJob.attemptCount
  }, cursorCountsBefore);
assert.equal(cursorPrepareProvider.listPhysicalCalls().length, 0);
await cursorPrepareKernel.requestCancel(
    cursorPrepareRun.id,
    "2026-07-14T00:20:04.000Z"
  );
const prepareRollbackRun = createRun(
    runOwner,
    ["fake.prepare-rollback"]
  );
const prepareRollbackKernel = new ProspectExecutionKernel({
    store,
    workerId: "prepare-rollback-worker",
    allowedRunIds: [prepareRollbackRun.id],
    claimSecret: "j".repeat(32)
  });
await prepareRollbackKernel.start("2026-07-14T00:30:00.000Z");
const prepareRollbackClaim = await prepareRollbackKernel.claimNext(
    "2026-07-14T00:30:01.000Z"
  );
assert.ok(prepareRollbackClaim);
const beforePreparePersistenceFailure = executionStateSnapshot();
const originalPersist = store.persist;
store.persist = async () => {
    throw new Error("forced Provider preparation persistence failure");
  };
try {
    await assert.rejects(
      prepareRollbackKernel.prepareProviderRequest({
        leaseId: prepareRollbackClaim.lease.id,
        claimToken: prepareRollbackClaim.claimToken,
        now: "2026-07-14T00:30:02.000Z"
      }),
      /forced Provider preparation persistence failure/
    );
  } finally {
    store.persist = originalPersist;
  }
assert.deepEqual(
    executionStateSnapshot(),
    beforePreparePersistenceFailure
  );
await prepareRollbackKernel.requestCancel(
    prepareRollbackRun.id,
    "2026-07-14T00:30:03.000Z"
  );
const dispatchRollbackRun = createRun(
    runOwner,
    ["fake.dispatch-rollback"]
  );
const dispatchRollbackKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-rollback-worker",
    allowedRunIds: [dispatchRollbackRun.id],
    claimSecret: "k".repeat(32)
  });
await dispatchRollbackKernel.start("2026-07-14T00:31:00.000Z");
const dispatchRollbackClaim = await dispatchRollbackKernel.claimNext(
    "2026-07-14T00:31:01.000Z"
  );
assert.ok(dispatchRollbackClaim);
const dispatchRollbackPrepared =
    await dispatchRollbackKernel.prepareProviderRequest({
      leaseId: dispatchRollbackClaim.lease.id,
      claimToken: dispatchRollbackClaim.claimToken,
      now: "2026-07-14T00:31:02.000Z"
    });
const dispatchRollbackProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-rollback": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "unknown", amount: null, currency: "" }
      }]
    });
const beforeDispatchPersistenceFailure = executionStateSnapshot();
store.persist = async () => {
    throw new Error("forced Provider dispatch persistence failure");
  };
try {
    await assert.rejects(
      dispatchRollbackKernel.dispatchPreparedProviderRequest(
        dispatchRollbackProvider,
        {
          leaseId: dispatchRollbackClaim.lease.id,
          claimToken: dispatchRollbackClaim.claimToken,
          ledgerId: dispatchRollbackPrepared.ledger.id,
          now: "2026-07-14T00:31:03.000Z"
        }
      ),
      /forced Provider dispatch persistence failure/
    );
  } finally {
    store.persist = originalPersist;
  }
assert.deepEqual(
    executionStateSnapshot(),
    beforeDispatchPersistenceFailure
  );
assert.equal(dispatchRollbackProvider.listPhysicalCalls().length, 0);
await dispatchRollbackKernel.requestCancel(
    dispatchRollbackRun.id,
    "2026-07-14T00:31:04.000Z"
  );
const dispatchRun = createRun(
    runOwner,
    ["fake.dispatch-confirmed"]
  );
const dispatchKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-worker",
    allowedRunIds: [dispatchRun.id],
    claimSecret: "m".repeat(32),
    providerRequestIdempotencySecret: "q".repeat(32),
    providerRequestEnvelopeSecret: "r".repeat(32),
    providerRawEnvelopeSecret: "v".repeat(32),
    providerRawIdentitySecret: "w".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-confirmed": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-30-days",
        retentionDays: 30
      }
    }
  });
await dispatchKernel.start("2026-07-14T00:32:00.000Z");
const dispatchClaim = await dispatchKernel.claimNext(
    "2026-07-14T00:32:01.000Z"
  );
assert.ok(dispatchClaim);
const dispatchPrepared =
    await dispatchKernel.prepareProviderRequest({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      now: "2026-07-14T00:32:02.000Z"
    });
const dispatchCheckpoint =
    store.prospectExecutionCheckpoints.find((item) =>
      item.runId === dispatchRun.id
    )!;
const dispatchJob = store.agentJobs.find((item) =>
    item.id === dispatchClaim.job.id
  )!;
const dispatchCountersBefore = {
    total: dispatchCheckpoint.totalCallCount,
    checkpoint: dispatchCheckpoint.checkpointCallCount,
    attempts: dispatchJob.attemptCount
  };
let observedDurableDispatchStart = false;
const dispatchProvider = new InspectingFakeProspectProvider({
    "fake.dispatch-confirmed": [{
      kind: "success",
      acceptedCount: 2,
      rawCount: 2,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 2 },
      cost: { kind: "actual", amount: 0.02, currency: "USD" },
      responseSchemaVersion: "fake-provider-source-records-v1",
      sourceRecords: [
        {
          providerRecordId: "company-001",
          sourceUrl: "https://example.test/company/001",
          fetchedAt: "2026-07-14T00:31:58.000Z",
          payload: {
            companyName: "Example Industrial Lighting GmbH",
            country: "DE"
          }
        },
        {
          providerRecordId: "company-002",
          sourceUrl: "https://example.test/company/002",
          fetchedAt: "2026-07-14T00:31:59.000Z",
          payload: {
            companyName: "Example Warehouse Systems AG",
            country: "DE"
          }
        }
      ]
    }]
  }, (request) => {
    const persistedLedger =
      store.prospectProviderRequestLedgers.find((item) =>
        item.id === dispatchPrepared.ledger.id
      );
    const persistedDispatch =
      store.prospectProviderRequestDispatches.find((item) =>
        item.ledgerId === dispatchPrepared.ledger.id
      );
    const persistedAttempt =
      store.prospectExecutionAttempts.find((item) =>
        item.id === dispatchClaim.attempt.id
      );
    const persistedLease =
      store.prospectExecutionLeases.find((item) =>
        item.id === dispatchClaim.lease.id
      );
    assert.equal(persistedLedger?.status, "dispatch_started");
    assert.equal(persistedDispatch?.status, "started");
    assert.equal(persistedAttempt?.status, "request_started");
    assert.equal(persistedAttempt?.requestHash, request.requestHash);
    assert.equal(
      persistedLease?.requestStartedAt,
      "2026-07-14T00:32:03.000Z"
    );
    observedDurableDispatchStart = true;
  });
const dispatchResult =
    await dispatchKernel.dispatchPreparedProviderRequest(
      dispatchProvider,
      {
        leaseId: dispatchClaim.lease.id,
        claimToken: dispatchClaim.claimToken,
        ledgerId: dispatchPrepared.ledger.id,
        now: "2026-07-14T00:32:03.000Z"
      }
    );
assert.equal(dispatchResult.kind, "response_received");
assert.equal(observedDurableDispatchStart, true);
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
assert.equal(
    dispatchProvider.listPhysicalCalls()
      .filter((item) => item.providerExecuted).length,
    1
  );
const confirmedLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === dispatchPrepared.ledger.id
    )!;
const confirmedDispatch =
    store.prospectProviderRequestDispatches.find((item) =>
      item.ledgerId === dispatchPrepared.ledger.id
    )!;
assert.equal(confirmedLedger.status, "response_received");
assert.equal(confirmedDispatch.status, "response_received");
assert.ok(confirmedLedger.externalRequestId);
assert.equal(
    confirmedLedger.externalRequestId,
    confirmedDispatch.externalRequestId
  );
assert.equal(
    confirmedLedger.responseHash,
    dispatchResult.response.responseHash
  );
assert.equal(
    confirmedLedger.rawResponseHash,
    dispatchResult.response.rawResponseHash
  );
assert.equal(
    confirmedLedger.normalizedResultHash,
    dispatchResult.response.normalizedResultHash
  );
assert.equal(
    confirmedLedger.responseAccountingEvidenceHash,
    dispatchResult.response.accountingEvidenceHash
  );
assert.equal(confirmedLedger.httpStatus, 200);
assert.equal(confirmedLedger.providerOutcomeCode, "SUCCESS");
assert.match(
    confirmedLedger.encryptedResponseEnvelope,
    /^provider-response-v1\./
  );
assert.match(
    confirmedLedger.responseEvidenceRef,
    /^sha256:[a-f0-9]{64}$/
  );
assert.equal(
    confirmedLedger.encryptedResponseEnvelope.includes("requestUnits"),
    false
  );
assert.equal(
    confirmedLedger.encryptedResponseEnvelope.includes("USD"),
    false
  );
assert.equal(
    confirmedDispatch.responseHash,
    confirmedLedger.responseHash
  );
assert.ok(
    confirmedLedger.dispatchConfirmedAt
      < confirmedLedger.responseReceivedAt
  );
assert.equal(
    store.prospectExecutionLeases.find((item) =>
      item.id === dispatchClaim.lease.id
    )?.releaseReason,
    "RESPONSE_RECEIVED_PENDING_SETTLEMENT"
  );
const pendingAttempt = store.prospectExecutionAttempts.find((item) =>
    item.id === dispatchClaim.attempt.id
  )!;
assert.equal(pendingAttempt.status, "request_started");
assert.equal(pendingAttempt.responseHash, "");
assert.equal(pendingAttempt.usageJson, "");
assert.equal(pendingAttempt.costKind, "unknown");
assert.equal(pendingAttempt.costAmount, null);
assert.equal(
    store.prospectExecutionPages.some((item) =>
      item.runId === dispatchRun.id
    ),
    false
  );
assert.equal(
    store.prospectProviderRequestAccountingEvidence.some((item) =>
      item.ledgerId === confirmedLedger.id
    ),
    false
  );
assert.deepEqual({
    total: dispatchCheckpoint.totalCallCount,
    checkpoint: dispatchCheckpoint.checkpointCallCount,
    attempts: dispatchJob.attemptCount
  }, {
    total: dispatchCountersBefore.total + 1,
    checkpoint: dispatchCountersBefore.checkpoint + 1,
    attempts: dispatchCountersBefore.attempts + 1
  });
assert.deepEqual(
    store.prospectProviderRequestEvents
      .filter((item) => item.ledgerId === dispatchPrepared.ledger.id)
      .map((item) => [item.sequence, item.eventType]),
    [
      [1, "prepared"],
      [2, "dispatch_started"],
      [3, "dispatch_confirmed"],
      [4, "response_received"]
    ]
  );
const responseState = executionStateSnapshot();
const replayedPersisted =
    await dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    });
assert.equal(replayedPersisted.kind, "response_received");
assert.deepEqual(executionStateSnapshot(), responseState);
const conflictingStep = {
    ...dispatchResult.response.step,
    acceptedCount: 1
  };
assert.equal(conflictingStep.kind, "success");
const conflictingHashes =
    prospectProviderResponseComponentHashes(conflictingStep);
const conflictingResponseHash = prospectProviderResponseHash({
    contractVersion: confirmedLedger.contractVersion,
    requestHash: confirmedLedger.requestHash,
    idempotencyKey: confirmedLedger.idempotencyKey,
    providerCode: confirmedLedger.providerCode,
    connectionId: confirmedLedger.connectionId,
    endpointCode: confirmedLedger.endpointCode,
    externalRequestId: confirmedLedger.externalRequestId,
    httpStatus: 200,
    rawResponseHash: conflictingHashes.rawResponseHash,
    normalizedResultHash: conflictingHashes.normalizedResultHash,
    accountingEvidenceHash: conflictingHashes.accountingEvidenceHash
  });
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: {
        step: conflictingStep,
        externalRequestId: confirmedLedger.externalRequestId,
        httpStatus: 200,
        ...conflictingHashes,
        responseHash: conflictingResponseHash,
        replayed: true
      },
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_CONFLICT"
  );
assert.deepEqual(executionStateSnapshot(), responseState);
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: "wrong-claim-token",
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_CLAIM_TOKEN_INVALID"
  );
const originalResponseEnvelope =
    confirmedLedger.encryptedResponseEnvelope;
confirmedLedger.encryptedResponseEnvelope =
    `${originalResponseEnvelope.slice(0, -1)}${
      originalResponseEnvelope.endsWith("A") ? "B" : "A"
    }`;
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID"
  );
confirmedLedger.encryptedResponseEnvelope = originalResponseEnvelope;
const originalRawResponseHash = confirmedLedger.rawResponseHash;
confirmedLedger.rawResponseHash = "0".repeat(64);
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_CONFLICT"
  );
confirmedLedger.rawResponseHash = originalRawResponseHash;
const originalHttpStatus = confirmedLedger.httpStatus;
confirmedLedger.httpStatus = 201;
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_CONFLICT"
  );
confirmedLedger.httpStatus = originalHttpStatus;
const originalProviderOutcomeCode =
    confirmedLedger.providerOutcomeCode;
confirmedLedger.providerOutcomeCode = "TAMPERED";
await assert.rejects(
    dispatchKernel.persistPreparedProviderResponse({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      ledgerId: dispatchPrepared.ledger.id,
      response: dispatchResult.response,
      now: "2026-07-14T00:32:04.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RESPONSE_CONFLICT"
  );
confirmedLedger.providerOutcomeCode = originalProviderOutcomeCode;
assert.deepEqual(executionStateSnapshot(), responseState);
const dispatchRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-recovery-worker",
    allowedRunIds: [dispatchRun.id],
    claimSecret: "m".repeat(32),
    providerRequestIdempotencySecret: "q".repeat(32),
    providerRequestEnvelopeSecret: "r".repeat(32),
    providerRawEnvelopeSecret: "v".repeat(32),
    providerRawIdentitySecret: "w".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-confirmed": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-30-days",
        retentionDays: 30
      }
    }
  });
await dispatchRecoveryKernel.start("2026-07-14T00:32:04.000Z");
assert.equal(confirmedLedger.status, "response_received");
assert.equal(confirmedDispatch.status, "response_received");
assert.equal(dispatchRun.status, "running");
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
const replayedAfterRestart =
    await dispatchRecoveryKernel.dispatchPreparedProviderRequest(
      dispatchProvider,
      {
        leaseId: dispatchClaim.lease.id,
        claimToken: dispatchClaim.claimToken,
        ledgerId: dispatchPrepared.ledger.id,
        now: "2026-07-14T00:32:05.000Z"
      }
    );
assert.equal(replayedAfterRestart.kind, "response_received");
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
assert.equal(
    await dispatchRecoveryKernel.claimNext(
      "2026-07-14T00:32:06.000Z"
    ),
    null
  );
await assert.rejects(
    dispatchRecoveryKernel.completePage({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      result: dispatchResult.response.step.kind === "success"
        ? dispatchResult.response.step
        : assert.fail("expected success response"),
      responseHash: confirmedLedger.responseHash,
      now: "2026-07-14T00:32:07.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_LEASE_NOT_ACTIVE"
  );
await assert.rejects(
    dispatchRecoveryKernel.settlePersistedProviderResponse({
      teamId: "other-team",
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: confirmedLedger.responseHash,
      now: "2026-07-14T00:32:07.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID"
  );
await assert.rejects(
    dispatchRecoveryKernel.settlePersistedProviderResponse({
      teamId: confirmedLedger.teamId,
      ownerId: "other-owner",
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: confirmedLedger.responseHash,
      now: "2026-07-14T00:32:07.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID"
  );
await assert.rejects(
    dispatchRecoveryKernel.settlePersistedProviderResponse({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: "0".repeat(64),
      now: "2026-07-14T00:32:07.000Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT"
  );
const crmCountsBeforeSettlement = {
    leads: store.leads.length,
    customers: store.customers.length,
    deals: store.deals.length,
    websiteOpportunities: store.websiteOpportunities.length
  };
const responseLeaseBeforeSettlement = structuredClone(
    store.prospectExecutionLeases.find((item) =>
      item.id === dispatchClaim.lease.id
    )!
  );
const successfulSettlement =
    await dispatchRecoveryKernel.settlePersistedProviderResponse({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: confirmedLedger.responseHash,
      now: "2026-07-14T00:32:07.000Z"
    });
assert.equal(successfulSettlement.kind, "success");
assert.equal(successfulSettlement.idempotent, false);
assert.equal(successfulSettlement.ledger.status, "settled");
assert.equal(successfulSettlement.ledger.settlementKind, "success");
assert.match(
    successfulSettlement.ledger.settlementHash,
    /^[a-f0-9]{64}$/
  );
assert.equal(successfulSettlement.attempt.status, "succeeded");
assert.equal(
    successfulSettlement.accountingEvidence.provenance,
    "provider_reported"
  );
assert.equal(successfulSettlement.accountingEvidence.costAmount, 0.02);
assert.equal(successfulSettlement.accountingEvidence.currency, "USD");
assert.equal(successfulSettlement.page?.acceptedCount, 2);
assert.equal(successfulSettlement.page?.payloadHash, confirmedLedger.responseHash);
assert.equal(successfulSettlement.rawBatch?.idempotent, false);
assert.equal(
    successfulSettlement.rawBatch?.batch.ledgerId,
    confirmedLedger.id
  );
assert.equal(successfulSettlement.rawBatch?.batch.recordCount, 2);
assert.equal(dispatchRun.status, "succeeded");
assert.deepEqual(
    store.prospectExecutionLeases.find((item) =>
      item.id === dispatchClaim.lease.id
    ),
    responseLeaseBeforeSettlement
  );
assert.deepEqual({
    leads: store.leads.length,
    customers: store.customers.length,
    deals: store.deals.length,
    websiteOpportunities: store.websiteOpportunities.length
  }, crmCountsBeforeSettlement);
const rawBatch =
    await dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    });
assert.equal(rawBatch.idempotent, true);
assert.equal(rawBatch.batch.ledgerId, confirmedLedger.id);
assert.equal(rawBatch.batch.recordCount, 2);
assert.equal(rawBatch.records.length, 2);
assert.deepEqual(
    rawBatch.hits.map((item) => item.ordinal),
    [1, 2]
  );
assert.equal(
    rawBatch.records.some((item) =>
      item.encryptedEnvelope.includes("Example Industrial Lighting")
    ),
    false
  );
assert.deepEqual({
    leads: store.leads.length,
    customers: store.customers.length,
    deals: store.deals.length,
    websiteOpportunities: store.websiteOpportunities.length
  }, crmCountsBeforeSettlement);
assert.deepEqual(rawBatch.batch, successfulSettlement.rawBatch?.batch);
assert.deepEqual(rawBatch.records, successfulSettlement.rawBatch?.records);
assert.deepEqual(rawBatch.hits, successfulSettlement.rawBatch?.hits);
const replayedRawBatch =
    await dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    });
assert.equal(replayedRawBatch.idempotent, true);
assert.deepEqual(replayedRawBatch.batch, rawBatch.batch);
  // >>> return（交棒给后面的段）
  return { confirmedLedger, dispatchRecoveryKernel, dispatchRun, heartbeat, originalPersist, provider, rawBatch, replayedRawBatch, run, runOwner, successfulSettlement };
  // <<< return
}
