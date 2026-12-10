// prospect-execution-kernel-test 第 2/3 段：原 try 块第 1223–2454 行，
// 276 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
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
  registerProspectRunQueueBridge,
  validateProspectRunQueueBridge
} from "../prospect-run-queue-bridge.js";
import { createRun, executionStateSnapshot, store } from "./harness.js";
import { runPart1 } from "./part-01.js";

export async function runPart2(input: Awaited<ReturnType<typeof runPart1>>) {
  // >>> input（跨段变量注入）
  const confirmedLedger = input.confirmedLedger;
  const dispatchRecoveryKernel = input.dispatchRecoveryKernel;
  const dispatchRun = input.dispatchRun;
  const originalPersist = input.originalPersist;
  const rawBatch = input.rawBatch;
  const replayedRawBatch = input.replayedRawBatch;
  const runOwner = input.runOwner;
  const successfulSettlement = input.successfulSettlement;
  // <<< input
assert.deepEqual(replayedRawBatch.records, rawBatch.records);
assert.deepEqual(replayedRawBatch.hits, rawBatch.hits);
const storedRawBatch = store.prospectSourceRawBatches.find((item) =>
    item.id === rawBatch.batch.id
  )!;
const originalRawBatchHash = storedRawBatch.batchHash;
storedRawBatch.batchHash = "0".repeat(64);
const tamperedBatchState = executionStateSnapshot();
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_CONFLICT"
  );
assert.deepEqual(executionStateSnapshot(), tamperedBatchState);
storedRawBatch.batchHash = originalRawBatchHash;
const storedRawRecord = store.prospectSourceRawRecords.find((item) =>
    item.id === rawBatch.records[0]?.id
  )!;
const originalRawRecordHash = storedRawRecord.recordHash;
storedRawRecord.recordHash = "0".repeat(64);
const tamperedRecordState = executionStateSnapshot();
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_CONFLICT"
  );
assert.deepEqual(executionStateSnapshot(), tamperedRecordState);
storedRawRecord.recordHash = originalRawRecordHash;
const storedRawHit = store.prospectSourceRawHits.find((item) =>
    item.id === rawBatch.hits[0]?.id
  )!;
const originalRawHitHash = storedRawHit.hitHash;
storedRawHit.hitHash = "0".repeat(64);
const tamperedHitState = executionStateSnapshot();
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_CONFLICT"
  );
assert.deepEqual(executionStateSnapshot(), tamperedHitState);
storedRawHit.hitHash = originalRawHitHash;
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: "other-team",
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_SCOPE_INVALID"
  );
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: "other-owner",
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: successfulSettlement.ledger.settlementHash
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_SCOPE_INVALID"
  );
await assert.rejects(
    dispatchRecoveryKernel.persistSettledProviderRawBatch({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: successfulSettlement.ledger.responseHash,
      expectedSettlementHash: "0".repeat(64)
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_CONFLICT"
  );
const successfulSettlementState = executionStateSnapshot();
const replayedSettlement =
    await dispatchRecoveryKernel.settlePersistedProviderResponse({
      teamId: confirmedLedger.teamId,
      ownerId: confirmedLedger.ownerId,
      runId: confirmedLedger.runId,
      ledgerId: confirmedLedger.id,
      expectedResponseHash: confirmedLedger.responseHash,
      now: "2026-07-14T00:32:08.000Z"
    });
assert.equal(replayedSettlement.kind, "success");
assert.equal(replayedSettlement.idempotent, true);
assert.deepEqual(executionStateSnapshot(), successfulSettlementState);
assert.doesNotThrow(
    () => validateProspectRunQueueBridge(store, dispatchRun)
  );
const rawRollbackRun = createRun(
    runOwner,
    ["fake.dispatch-raw-rollback"]
  );
const rawRollbackKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-raw-rollback-worker",
    allowedRunIds: [rawRollbackRun.id],
    claimSecret: "a".repeat(32),
    providerRawEnvelopeSecret: "b".repeat(32),
    providerRawIdentitySecret: "d".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-raw-rollback": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-30-days",
        retentionDays: 30
      }
    }
  });
await rawRollbackKernel.start("2026-07-14T00:32:08.100Z");
const rawRollbackClaim = await rawRollbackKernel.claimNext(
    "2026-07-14T00:32:08.200Z"
  );
assert.ok(rawRollbackClaim);
const rawRollbackPrepared =
    await rawRollbackKernel.prepareProviderRequest({
      leaseId: rawRollbackClaim.lease.id,
      claimToken: rawRollbackClaim.claimToken,
      now: "2026-07-14T00:32:08.300Z"
    });
const rawRollbackProvider = new DeterministicFakeProspectProvider({
    "fake.dispatch-raw-rollback": [{
      kind: "success",
      acceptedCount: 1,
      rawCount: 1,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 1 },
      cost: { kind: "unknown", amount: null, currency: "" },
      responseSchemaVersion: "fake-provider-source-records-v1",
      sourceRecords: [{
        providerRecordId: "rollback-company-001",
        sourceUrl: "https://example.test/company/rollback-001",
        fetchedAt: "2026-07-14T00:32:08.050Z",
        payload: { companyName: "Rollback Example Ltd" }
      }]
    }]
  });
const rawRollbackResponse =
    await rawRollbackKernel.dispatchPreparedProviderRequest(
      rawRollbackProvider,
      {
        leaseId: rawRollbackClaim.lease.id,
        claimToken: rawRollbackClaim.claimToken,
        ledgerId: rawRollbackPrepared.ledger.id,
        now: "2026-07-14T00:32:08.400Z"
      }
    );
assert.equal(rawRollbackResponse.kind, "response_received");
const beforeRawSettlementFailure = executionStateSnapshot();
store.persist = async () => {
    throw new Error("forced raw settlement persistence failure");
  };
try {
    await assert.rejects(
      rawRollbackKernel.settlePersistedProviderResponse({
        teamId: rawRollbackPrepared.ledger.teamId,
        ownerId: rawRollbackPrepared.ledger.ownerId,
        runId: rawRollbackPrepared.ledger.runId,
        ledgerId: rawRollbackPrepared.ledger.id,
        expectedResponseHash: rawRollbackResponse.response.responseHash,
        now: "2026-07-14T00:32:08.500Z"
      }),
      /forced raw settlement persistence failure/
    );
  } finally {
    store.persist = originalPersist;
  }
assert.deepEqual(executionStateSnapshot(), beforeRawSettlementFailure);
assert.equal(
    store.prospectSourceRawBatches.some((item) =>
      item.ledgerId === rawRollbackPrepared.ledger.id
    ),
    false
  );
const rawRollbackSettlement =
    await rawRollbackKernel.settlePersistedProviderResponse({
      teamId: rawRollbackPrepared.ledger.teamId,
      ownerId: rawRollbackPrepared.ledger.ownerId,
      runId: rawRollbackPrepared.ledger.runId,
      ledgerId: rawRollbackPrepared.ledger.id,
      expectedResponseHash: rawRollbackResponse.response.responseHash,
      now: "2026-07-14T00:32:08.600Z"
    });
assert.equal(rawRollbackSettlement.kind, "success");
assert.equal(rawRollbackSettlement.rawBatch?.idempotent, false);
assert.equal(
    store.prospectSourceRawBatches.filter((item) =>
      item.ledgerId === rawRollbackPrepared.ledger.id
    ).length,
    1
  );
const emptyRawRun = createRun(
    runOwner,
    ["fake.dispatch-empty-raw"]
  );
const emptyRawKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-empty-raw-worker",
    allowedRunIds: [emptyRawRun.id],
    claimSecret: "e".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-empty-raw": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-7-days",
        retentionDays: 7
      }
    }
  });
await emptyRawKernel.start("2026-07-14T00:32:09.000Z");
const emptyRawClaim = await emptyRawKernel.claimNext(
    "2026-07-14T00:32:09.100Z"
  );
assert.ok(emptyRawClaim);
const emptyRawPrepared = await emptyRawKernel.prepareProviderRequest({
    leaseId: emptyRawClaim.lease.id,
    claimToken: emptyRawClaim.claimToken,
    now: "2026-07-14T00:32:09.200Z"
  });
const emptyRawProvider = new DeterministicFakeProspectProvider({
    "fake.dispatch-empty-raw": [{
      kind: "success",
      acceptedCount: 0,
      rawCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      hasMore: false,
      cursor: "",
      partial: false,
      usage: { requestUnits: 1, resultUnits: 0 },
      cost: { kind: "actual", amount: 0, currency: "USD" },
      responseSchemaVersion: "fake-provider-source-records-v1",
      sourceRecords: []
    }]
  });
const emptyRawResponse =
    await emptyRawKernel.dispatchPreparedProviderRequest(
      emptyRawProvider,
      {
        leaseId: emptyRawClaim.lease.id,
        claimToken: emptyRawClaim.claimToken,
        ledgerId: emptyRawPrepared.ledger.id,
        now: "2026-07-14T00:32:09.300Z"
      }
    );
assert.equal(emptyRawResponse.kind, "response_received");
const emptyRawSettlement =
    await emptyRawKernel.settlePersistedProviderResponse({
      teamId: emptyRawPrepared.ledger.teamId,
      ownerId: emptyRawPrepared.ledger.ownerId,
      runId: emptyRawPrepared.ledger.runId,
      ledgerId: emptyRawPrepared.ledger.id,
      expectedResponseHash: emptyRawResponse.response.responseHash,
      now: "2026-07-14T00:32:09.400Z"
    });
assert.equal(emptyRawSettlement.kind, "success");
assert.equal(emptyRawSettlement.runStatus, "succeeded_empty");
assert.equal(emptyRawSettlement.rawBatch?.batch.recordCount, 0);
assert.deepEqual(emptyRawSettlement.rawBatch?.records, []);
assert.deepEqual(emptyRawSettlement.rawBatch?.hits, []);
const missingRawPolicyRun = createRun(
    runOwner,
    ["fake.dispatch-missing-raw-policy"]
  );
const missingRawPolicyKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-missing-raw-policy-worker",
    allowedRunIds: [missingRawPolicyRun.id],
    claimSecret: "h".repeat(32)
  });
await missingRawPolicyKernel.start("2026-07-14T00:32:09.500Z");
const missingRawPolicyClaim =
    await missingRawPolicyKernel.claimNext(
      "2026-07-14T00:32:09.600Z"
    );
assert.ok(missingRawPolicyClaim);
const missingRawPolicyPrepared =
    await missingRawPolicyKernel.prepareProviderRequest({
      leaseId: missingRawPolicyClaim.lease.id,
      claimToken: missingRawPolicyClaim.claimToken,
      now: "2026-07-14T00:32:09.700Z"
    });
const missingRawPolicyProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-missing-raw-policy": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "unknown", amount: null, currency: "" },
        responseSchemaVersion: "fake-provider-source-records-v1",
        sourceRecords: [{
          providerRecordId: "missing-policy-company-001",
          sourceUrl: "https://example.test/company/missing-policy-001",
          fetchedAt: "2026-07-14T00:32:09.450Z",
          payload: { companyName: "Missing Policy Example Ltd" }
        }]
      }]
    });
const missingRawPolicyResponse =
    await missingRawPolicyKernel.dispatchPreparedProviderRequest(
      missingRawPolicyProvider,
      {
        leaseId: missingRawPolicyClaim.lease.id,
        claimToken: missingRawPolicyClaim.claimToken,
        ledgerId: missingRawPolicyPrepared.ledger.id,
        now: "2026-07-14T00:32:09.800Z"
      }
    );
assert.equal(missingRawPolicyResponse.kind, "response_received");
const beforeMissingRawPolicySettlement = executionStateSnapshot();
await assert.rejects(
    missingRawPolicyKernel.settlePersistedProviderResponse({
      teamId: missingRawPolicyPrepared.ledger.teamId,
      ownerId: missingRawPolicyPrepared.ledger.ownerId,
      runId: missingRawPolicyPrepared.ledger.runId,
      ledgerId: missingRawPolicyPrepared.ledger.id,
      expectedResponseHash:
        missingRawPolicyResponse.response.responseHash,
      now: "2026-07-14T00:32:09.900Z"
    }),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_RAW_POLICY_REQUIRED"
  );
assert.deepEqual(
    executionStateSnapshot(),
    beforeMissingRawPolicySettlement
  );
assert.equal(
    store.prospectSourceRawBatches.some((item) =>
      item.ledgerId === missingRawPolicyPrepared.ledger.id
    ),
    false
  );
const failureResponseRun = createRun(
    runOwner,
    ["fake.dispatch-failure-response"]
  );
const failureResponseKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-failure-response-worker",
    allowedRunIds: [failureResponseRun.id],
    claimSecret: "f".repeat(32)
  });
await failureResponseKernel.start("2026-07-14T00:32:10.000Z");
const failureResponseClaim = await failureResponseKernel.claimNext(
    "2026-07-14T00:32:11.000Z"
  );
assert.ok(failureResponseClaim);
const failureResponsePrepared =
    await failureResponseKernel.prepareProviderRequest({
      leaseId: failureResponseClaim.lease.id,
      claimToken: failureResponseClaim.claimToken,
      now: "2026-07-14T00:32:12.000Z"
    });
const failureResponseProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-failure-response": [{
        kind: "failure",
        errorCode: "PROVIDER_RATE_LIMITED",
        errorMessage: "rate limited",
        retryable: true,
        retryAfterAt: "2026-07-14T00:33:00.000Z",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "actual", amount: 0.01, currency: "USD" }
      }]
    });
const failureResponseResult =
    await failureResponseKernel.dispatchPreparedProviderRequest(
      failureResponseProvider,
      {
        leaseId: failureResponseClaim.lease.id,
        claimToken: failureResponseClaim.claimToken,
        ledgerId: failureResponsePrepared.ledger.id,
        now: "2026-07-14T00:32:13.000Z"
      }
    );
assert.equal(failureResponseResult.kind, "response_received");
assert.equal(failureResponseResult.response.step.kind, "failure");
const failureResponseLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === failureResponsePrepared.ledger.id
    )!;
assert.equal(failureResponseLedger.status, "response_received");
assert.equal(
    failureResponseLedger.providerOutcomeCode,
    "PROVIDER_RATE_LIMITED"
  );
assert.equal(failureResponseLedger.httpStatus, 503);
assert.match(
    failureResponseLedger.encryptedResponseEnvelope,
    /^provider-response-v1\./
  );
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.id === failureResponseClaim.attempt.id
    )?.status,
    "request_started"
  );
assert.equal(failureResponseRun.status, "running");
assert.equal(
    store.prospectExecutionPages.some((item) =>
      item.runId === failureResponseRun.id
    ),
    false
  );
assert.equal(
    store.prospectProviderRequestAccountingEvidence.some((item) =>
      item.ledgerId === failureResponseLedger.id
    ),
    false
  );
const failureSettlement =
    await failureResponseKernel.settlePersistedProviderResponse({
      teamId: failureResponseLedger.teamId,
      ownerId: failureResponseLedger.ownerId,
      runId: failureResponseLedger.runId,
      ledgerId: failureResponseLedger.id,
      expectedResponseHash: failureResponseLedger.responseHash,
      now: "2026-07-14T00:32:14.000Z"
    });
assert.equal(failureSettlement.kind, "failure");
assert.equal(failureSettlement.retryScheduled, true);
assert.equal(
    failureSettlement.retryAfterAt,
    "2026-07-14T00:33:00.000Z"
  );
assert.equal(failureSettlement.attempt.status, "failed");
assert.equal(failureSettlement.ledger.status, "settled");
assert.equal(failureSettlement.ledger.settlementKind, "failure");
assert.equal(
    failureSettlement.accountingEvidence.provenance,
    "provider_reported"
  );
assert.equal(
    store.prospectExecutionPages.some((item) =>
      item.runId === failureResponseRun.id
    ),
    false
  );
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === failureResponseRun.id
    )?.status,
    "retry_scheduled"
  );
assert.equal(failureSettlement.rawBatch, undefined);
assert.equal(
    store.prospectSourceRawBatches.some((item) =>
      item.ledgerId === failureResponseLedger.id
    ),
    false
  );
const terminalFailureRun = createRun(
    runOwner,
    ["fake.dispatch-terminal-failure"]
  );
const terminalFailureKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-terminal-failure-worker",
    allowedRunIds: [terminalFailureRun.id],
    claimSecret: "v".repeat(32)
  });
await terminalFailureKernel.start("2026-07-14T00:32:20.000Z");
const terminalFailureClaim = await terminalFailureKernel.claimNext(
    "2026-07-14T00:32:21.000Z"
  );
assert.ok(terminalFailureClaim);
const terminalFailurePrepared =
    await terminalFailureKernel.prepareProviderRequest({
      leaseId: terminalFailureClaim.lease.id,
      claimToken: terminalFailureClaim.claimToken,
      now: "2026-07-14T00:32:22.000Z"
    });
const terminalFailureProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-terminal-failure": [{
        kind: "failure",
        errorCode: "PROVIDER_AUTH_FAILED",
        errorMessage: "authentication failed",
        retryable: false,
        retryAfterAt: "",
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "estimated", amount: 0.005, currency: "USD" }
      }]
    });
const terminalFailureResponse =
    await terminalFailureKernel.dispatchPreparedProviderRequest(
      terminalFailureProvider,
      {
        leaseId: terminalFailureClaim.lease.id,
        claimToken: terminalFailureClaim.claimToken,
        ledgerId: terminalFailurePrepared.ledger.id,
        now: "2026-07-14T00:32:23.000Z"
      }
    );
assert.equal(terminalFailureResponse.kind, "response_received");
const terminalFailureSettlement =
    await terminalFailureKernel.settlePersistedProviderResponse({
      teamId: terminalFailurePrepared.ledger.teamId,
      ownerId: terminalFailurePrepared.ledger.ownerId,
      runId: terminalFailurePrepared.ledger.runId,
      ledgerId: terminalFailurePrepared.ledger.id,
      expectedResponseHash: terminalFailureResponse.response.responseHash,
      now: "2026-07-14T00:32:24.000Z"
    });
assert.equal(terminalFailureSettlement.kind, "failure");
assert.equal(terminalFailureSettlement.retryScheduled, false);
assert.equal(terminalFailureRun.status, "failed");
assert.equal(
    terminalFailureSettlement.accountingEvidence.provenance,
    "estimated"
  );
assert.equal(
    terminalFailureSettlement.accountingEvidence.estimationMethodVersion,
    "fake-provider-estimate-v1"
  );
const pendingPauseRun = createRun(
    runOwner,
    ["fake.dispatch-pending-pause"]
  );
const pendingPauseKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-pending-pause-worker",
    allowedRunIds: [pendingPauseRun.id],
    claimSecret: "w".repeat(32)
  });
await pendingPauseKernel.start("2026-07-14T00:32:30.000Z");
const pendingPauseClaim = await pendingPauseKernel.claimNext(
    "2026-07-14T00:32:31.000Z"
  );
assert.ok(pendingPauseClaim);
const pendingPausePrepared =
    await pendingPauseKernel.prepareProviderRequest({
      leaseId: pendingPauseClaim.lease.id,
      claimToken: pendingPauseClaim.claimToken,
      now: "2026-07-14T00:32:32.000Z"
    });
const pendingPauseProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-pending-pause": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "pending-pause-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "unknown", amount: null, currency: "" }
      }]
    });
const pendingPauseResponse =
    await pendingPauseKernel.dispatchPreparedProviderRequest(
      pendingPauseProvider,
      {
        leaseId: pendingPauseClaim.lease.id,
        claimToken: pendingPauseClaim.claimToken,
        ledgerId: pendingPausePrepared.ledger.id,
        now: "2026-07-14T00:32:33.000Z"
      }
    );
assert.equal(pendingPauseResponse.kind, "response_received");
await pendingPauseKernel.requestPause(
    pendingPauseRun.id,
    "2026-07-14T00:32:34.000Z"
  );
assert.equal(pendingPauseRun.status, "pause_requested");
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === pendingPauseRun.id
    )?.status,
    "pause_requested"
  );
const pendingPauseSettlement =
    await pendingPauseKernel.settlePersistedProviderResponse({
      teamId: pendingPausePrepared.ledger.teamId,
      ownerId: pendingPausePrepared.ledger.ownerId,
      runId: pendingPausePrepared.ledger.runId,
      ledgerId: pendingPausePrepared.ledger.id,
      expectedResponseHash: pendingPauseResponse.response.responseHash,
      now: "2026-07-14T00:32:35.000Z"
    });
assert.equal(pendingPauseSettlement.kind, "success");
assert.equal(pendingPauseSettlement.rawBatch, undefined);
assert.equal(
    store.prospectSourceRawBatches.some((item) =>
      item.ledgerId === pendingPausePrepared.ledger.id
    ),
    false
  );
assert.equal(pendingPauseRun.status, "paused");
assert.equal(
    store.prospectRunShards.find((item) =>
      item.runId === pendingPauseRun.id
    )?.status,
    "paused"
  );
const startedRecoveryRun = createRun(
    runOwner,
    ["fake.dispatch-started-recovery"]
  );
const startedRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-started-worker",
    allowedRunIds: [startedRecoveryRun.id],
    claimSecret: "n".repeat(32)
  });
await startedRecoveryKernel.start("2026-07-14T00:33:00.000Z");
const startedRecoveryClaim = await startedRecoveryKernel.claimNext(
    "2026-07-14T00:33:01.000Z"
  );
assert.ok(startedRecoveryClaim);
const startedRecoveryPrepared =
    await startedRecoveryKernel.prepareProviderRequest({
      leaseId: startedRecoveryClaim.lease.id,
      claimToken: startedRecoveryClaim.claimToken,
      now: "2026-07-14T00:33:02.000Z"
    });
const startedRecoveryProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-started-recovery": [{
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
const durableStart =
    await startedRecoveryKernel.startPreparedProviderDispatch({
      leaseId: startedRecoveryClaim.lease.id,
      claimToken: startedRecoveryClaim.claimToken,
      ledgerId: startedRecoveryPrepared.ledger.id,
      now: "2026-07-14T00:33:03.000Z"
    });
assert.equal(durableStart.ready, true);
assert.equal(startedRecoveryProvider.listPhysicalCalls().length, 0);
const startedRestartKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-started-restart-worker",
    allowedRunIds: [startedRecoveryRun.id],
    claimSecret: "n".repeat(32)
  });
await startedRestartKernel.start("2026-07-14T00:33:04.000Z");
const unknownStartedLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === startedRecoveryPrepared.ledger.id
    )!;
const unknownStartedDispatch =
    store.prospectProviderRequestDispatches.find((item) =>
      item.ledgerId === startedRecoveryPrepared.ledger.id
    )!;
assert.equal(unknownStartedLedger.status, "outcome_unknown");
assert.equal(unknownStartedDispatch.status, "outcome_unknown");
assert.equal(unknownStartedDispatch.providerExecuted, false);
assert.equal(startedRecoveryProvider.listPhysicalCalls().length, 0);
assert.equal(startedRecoveryRun.status, "failed");
const concurrentDispatchRun = createRun(
    runOwner,
    ["fake.dispatch-concurrent"]
  );
const concurrentDispatchKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-concurrent-worker",
    allowedRunIds: [concurrentDispatchRun.id],
    claimSecret: "o".repeat(32)
  });
await concurrentDispatchKernel.start("2026-07-14T00:34:00.000Z");
const concurrentDispatchClaim =
    await concurrentDispatchKernel.claimNext(
      "2026-07-14T00:34:01.000Z"
    );
assert.ok(concurrentDispatchClaim);
const concurrentDispatchPrepared =
    await concurrentDispatchKernel.prepareProviderRequest({
      leaseId: concurrentDispatchClaim.lease.id,
      claimToken: concurrentDispatchClaim.claimToken,
      now: "2026-07-14T00:34:02.000Z"
    });
const concurrentDispatchProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-concurrent": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "unknown", amount: null, currency: "" },
        fakeDelayMs: 10
      }]
    });
const concurrentDispatchResults = await Promise.allSettled([
    concurrentDispatchKernel.dispatchPreparedProviderRequest(
      concurrentDispatchProvider,
      {
        leaseId: concurrentDispatchClaim.lease.id,
        claimToken: concurrentDispatchClaim.claimToken,
        ledgerId: concurrentDispatchPrepared.ledger.id,
        now: "2026-07-14T00:34:03.000Z"
      }
    ),
    concurrentDispatchKernel.dispatchPreparedProviderRequest(
      concurrentDispatchProvider,
      {
        leaseId: concurrentDispatchClaim.lease.id,
        claimToken: concurrentDispatchClaim.claimToken,
        ledgerId: concurrentDispatchPrepared.ledger.id,
        now: "2026-07-14T00:34:03.000Z"
      }
    )
  ]);
assert.equal(
    concurrentDispatchResults.filter(
      (item) => item.status === "fulfilled"
    ).length,
    1
  );
assert.equal(
    concurrentDispatchResults.filter(
      (item) =>
        item.status === "rejected"
        && item.reason instanceof ProspectExecutionKernelError
        && item.reason.code === "EXECUTION_REQUEST_ALREADY_STARTED"
    ).length,
    1
  );
assert.equal(concurrentDispatchProvider.listPhysicalCalls().length, 1);
assert.equal(
    concurrentDispatchProvider.listPhysicalCalls()
      .filter((item) => item.providerExecuted).length,
    1
  );
const concurrentRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-concurrent-recovery-worker",
    allowedRunIds: [concurrentDispatchRun.id],
    claimSecret: "o".repeat(32)
  });
await concurrentRecoveryKernel.start("2026-07-14T00:34:05.000Z");
assert.equal(concurrentDispatchProvider.listPhysicalCalls().length, 1);
const dispatchRaceRun = createRun(
    runOwner,
    ["fake.dispatch-recovery-race"]
  );
const dispatchRaceKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-race-worker",
    allowedRunIds: [dispatchRaceRun.id],
    claimSecret: "z".repeat(32)
  });
await dispatchRaceKernel.start("2026-07-14T00:34:10.000Z");
const dispatchRaceClaim = await dispatchRaceKernel.claimNext(
    "2026-07-14T00:34:11.000Z"
  );
assert.ok(dispatchRaceClaim);
const dispatchRacePrepared =
    await dispatchRaceKernel.prepareProviderRequest({
      leaseId: dispatchRaceClaim.lease.id,
      claimToken: dispatchRaceClaim.claimToken,
      now: "2026-07-14T00:34:12.000Z"
    });
const dispatchRaceProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-recovery-race": [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "unknown", amount: null, currency: "" },
        fakeDelayMs: 30
      }]
    });
const racingDispatch =
    dispatchRaceKernel.dispatchPreparedProviderRequest(
      dispatchRaceProvider,
      {
        leaseId: dispatchRaceClaim.lease.id,
        claimToken: dispatchRaceClaim.claimToken,
        ledgerId: dispatchRacePrepared.ledger.id,
        now: "2026-07-14T00:34:13.000Z"
      }
    );
const dispatchRacePageCount =
    store.prospectExecutionPages.length;
const dispatchRaceAccountingCount =
    store.prospectProviderRequestAccountingEvidence.length;
await new Promise((resolve) => setTimeout(resolve, 5));
assert.equal(
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === dispatchRacePrepared.ledger.id
    )?.status,
    "dispatch_started"
  );
const dispatchRaceRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-race-recovery-worker",
    allowedRunIds: [dispatchRaceRun.id],
    claimSecret: "z".repeat(32)
  });
await dispatchRaceRecoveryKernel.start("2026-07-14T00:34:14.000Z");
const dispatchRaceTerminalLease = structuredClone(
    store.prospectExecutionLeases.find((item) =>
      item.id === dispatchRaceClaim.lease.id
    )!
  );
const racingResult = await racingDispatch;
assert.equal(racingResult.kind, "response_received");
assert.equal(dispatchRaceProvider.listPhysicalCalls().length, 1);
const dispatchRaceLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === dispatchRacePrepared.ledger.id
    )!;
const dispatchRaceDispatch =
    store.prospectProviderRequestDispatches.find((item) =>
      item.ledgerId === dispatchRacePrepared.ledger.id
    )!;
const dispatchRaceAttempt =
    store.prospectExecutionAttempts.find((item) =>
      item.id === dispatchRaceClaim.attempt.id
    )!;
const dispatchRaceLease =
    store.prospectExecutionLeases.find((item) =>
      item.id === dispatchRaceClaim.lease.id
    )!;
assert.equal(dispatchRaceLedger.status, "response_received");
assert.equal(dispatchRaceDispatch.status, "response_received");
assert.equal(dispatchRaceAttempt.status, "request_outcome_unknown");
assert.equal(dispatchRaceRun.status, "failed");
assert.ok(dispatchRaceLedger.unknownAt);
assert.ok(dispatchRaceLedger.unknownReason);
assert.ok(
    dispatchRaceLedger.responseReceivedAt > dispatchRaceLedger.unknownAt
  );
assert.equal(dispatchRaceLease.releaseReason, "REQUEST_OUTCOME_UNKNOWN");
assert.deepEqual(dispatchRaceLease, dispatchRaceTerminalLease);
assert.equal(
    store.prospectExecutionPages.length,
    dispatchRacePageCount
  );
assert.equal(
    store.prospectProviderRequestAccountingEvidence.length,
    dispatchRaceAccountingCount
  );
assert.deepEqual(
    store.prospectProviderRequestEvents
      .filter((item) => item.ledgerId === dispatchRaceLedger.id)
      .map((item) => [item.sequence, item.eventType]),
    [
      [1, "prepared"],
      [2, "dispatch_started"],
      [3, "outcome_unknown"],
      [4, "dispatch_confirmed"],
      [5, "response_received"]
    ]
  );
const dispatchRacePersistedState = executionStateSnapshot();
const dispatchRaceReplayed =
    await dispatchRaceRecoveryKernel.dispatchPreparedProviderRequest(
      dispatchRaceProvider,
      {
        leaseId: dispatchRaceClaim.lease.id,
        claimToken: dispatchRaceClaim.claimToken,
        ledgerId: dispatchRacePrepared.ledger.id,
        now: "2026-07-14T00:34:15.000Z"
      }
    );
assert.equal(dispatchRaceReplayed.kind, "response_received");
assert.equal(dispatchRaceProvider.listPhysicalCalls().length, 1);
assert.deepEqual(executionStateSnapshot(), dispatchRacePersistedState);
const cancelledResponseRun = createRun(
    runOwner,
    ["fake.dispatch-cancelled-response"]
  );
const cancelledResponseKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-cancelled-response-worker",
    allowedRunIds: [cancelledResponseRun.id],
    claimSecret: "c".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-cancelled-response": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-7-days",
        retentionDays: 7
      }
    }
  });
await cancelledResponseKernel.start("2026-07-14T00:34:20.000Z");
const cancelledResponseClaim =
    await cancelledResponseKernel.claimNext(
      "2026-07-14T00:34:21.000Z"
    );
assert.ok(cancelledResponseClaim);
const cancelledResponsePrepared =
    await cancelledResponseKernel.prepareProviderRequest({
      leaseId: cancelledResponseClaim.lease.id,
      claimToken: cancelledResponseClaim.claimToken,
      now: "2026-07-14T00:34:22.000Z"
    });
const cancelledResponseProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-cancelled-response": [{
        kind: "success",
        acceptedCount: 2,
        rawCount: 2,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 2 },
        cost: { kind: "unknown", amount: null, currency: "" },
        responseSchemaVersion: "fake-provider-source-records-v1",
        sourceRecords: [
          {
            providerRecordId: "cancelled-company-001",
            sourceUrl: "https://example.test/company/cancelled-001",
            fetchedAt: "2026-07-14T00:34:22.000Z",
            payload: { companyName: "Cancelled Example One Ltd" }
          },
          {
            providerRecordId: "cancelled-company-002",
            sourceUrl: "https://example.test/company/cancelled-002",
            fetchedAt: "2026-07-14T00:34:22.500Z",
            payload: { companyName: "Cancelled Example Two Ltd" }
          }
        ],
        fakeDelayMs: 30
      }]
    });
const cancelledResponseDispatch =
    cancelledResponseKernel.dispatchPreparedProviderRequest(
      cancelledResponseProvider,
      {
        leaseId: cancelledResponseClaim.lease.id,
        claimToken: cancelledResponseClaim.claimToken,
        ledgerId: cancelledResponsePrepared.ledger.id,
        now: "2026-07-14T00:34:23.000Z"
      }
    );
await new Promise((resolve) => setTimeout(resolve, 5));
await cancelledResponseKernel.requestCancel(
    cancelledResponseRun.id,
    "2026-07-14T00:34:24.000Z"
  );
assert.equal(cancelledResponseRun.status, "cancel_requested");
const cancelledResponseRecoveryKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-cancelled-response-recovery-worker",
    allowedRunIds: [cancelledResponseRun.id],
    claimSecret: "c".repeat(32),
    providerRawPolicies: {
      "fake.dispatch-cancelled-response": {
        licensePolicy: "test-public-api",
        retentionPolicy: "test-7-days",
        retentionDays: 7
      }
    }
  });
await cancelledResponseRecoveryKernel.start(
    "2026-07-14T00:34:25.000Z"
  );
const cancelledResponseTerminalLease = structuredClone(
    store.prospectExecutionLeases.find((item) =>
      item.id === cancelledResponseClaim.lease.id
    )!
  );
const cancelledResponseResult = await cancelledResponseDispatch;
assert.equal(cancelledResponseResult.kind, "response_received");
const cancelledResponseLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === cancelledResponsePrepared.ledger.id
    )!;
assert.equal(cancelledResponseLedger.status, "response_received");
assert.match(
    cancelledResponseLedger.unknownReason,
    /cancelled_with_provider_request_in_flight/
  );
assert.equal(cancelledResponseRun.status, "cancelled");
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.id === cancelledResponseClaim.attempt.id
    )?.status,
    "request_outcome_unknown"
  );
assert.equal(
    store.prospectExecutionPages.some((item) =>
      item.runId === cancelledResponseRun.id
    ),
    false
  );
assert.equal(
    store.prospectProviderRequestAccountingEvidence.some((item) =>
      item.ledgerId === cancelledResponseLedger.id
    ),
    false
  );
const cancelledResponseLease = store.prospectExecutionLeases.find((item) =>
    item.id === cancelledResponseClaim.lease.id
  );
assert.equal(
    cancelledResponseLease?.releaseReason,
    "CANCELLED_REQUEST_OUTCOME_UNKNOWN"
  );
assert.deepEqual(cancelledResponseLease, cancelledResponseTerminalLease);
const cancelledLateSettlement =
    await cancelledResponseRecoveryKernel.settlePersistedProviderResponse({
      teamId: cancelledResponseLedger.teamId,
      ownerId: cancelledResponseLedger.ownerId,
      runId: cancelledResponseLedger.runId,
      ledgerId: cancelledResponseLedger.id,
      expectedResponseHash: cancelledResponseLedger.responseHash,
      now: "2026-07-14T00:34:26.000Z"
    });
assert.equal(cancelledLateSettlement.kind, "cancelled_late");
assert.equal(cancelledLateSettlement.ledger.status, "cancelled_late");
assert.equal(
    cancelledLateSettlement.ledger.settlementKind,
    "cancelled_late"
  );
assert.equal(cancelledLateSettlement.attempt.status, "cancelled_late");
assert.equal(
    cancelledLateSettlement.accountingEvidence.provenance,
    "unknown"
  );
assert.equal(cancelledResponseRun.status, "cancelled");
assert.equal(cancelledLateSettlement.rawBatch, undefined);
assert.equal(
    store.prospectSourceRawBatches.some((item) =>
      item.ledgerId === cancelledResponseLedger.id
    ),
    false
  );
assert.equal(
    store.prospectExecutionPages.some((item) =>
      item.runId === cancelledResponseRun.id
    ),
    false
  );
assert.deepEqual(
    store.prospectExecutionLeases.find((item) =>
      item.id === cancelledResponseClaim.lease.id
    ),
    cancelledResponseTerminalLease
  );
const interruptedDispatchRun = createRun(
    runOwner,
    ["fake.dispatch-interrupted"]
  );
const interruptedDispatchKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-interrupted-worker",
    allowedRunIds: [interruptedDispatchRun.id],
    claimSecret: "t".repeat(32)
  });
await interruptedDispatchKernel.start("2026-07-14T00:35:00.000Z");
const interruptedDispatchClaim =
    await interruptedDispatchKernel.claimNext(
      "2026-07-14T00:35:01.000Z"
    );
assert.ok(interruptedDispatchClaim);
const interruptedDispatchPrepared =
    await interruptedDispatchKernel.prepareProviderRequest({
      leaseId: interruptedDispatchClaim.lease.id,
      claimToken: interruptedDispatchClaim.claimToken,
      now: "2026-07-14T00:35:02.000Z"
    });
const interruptedDispatchProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-interrupted": [{
        kind: "success",
        acceptedCount: 3,
        rawCount: 3,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: false,
        cursor: "",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 3 },
        cost: { kind: "actual", amount: 0.03, currency: "USD" },
        fakeFaultAfter: "response_generated"
      }]
    });
await assert.rejects(
    interruptedDispatchKernel.dispatchPreparedProviderRequest(
      interruptedDispatchProvider,
      {
        leaseId: interruptedDispatchClaim.lease.id,
        claimToken: interruptedDispatchClaim.claimToken,
        ledgerId: interruptedDispatchPrepared.ledger.id,
        now: "2026-07-14T00:35:03.000Z"
      }
    ),
    (error: unknown) =>
      error instanceof ProspectExecutionKernelError
      && error.code === "EXECUTION_PROVIDER_OUTCOME_UNKNOWN"
  );
const interruptedLedger =
    store.prospectProviderRequestLedgers.find((item) =>
      item.id === interruptedDispatchPrepared.ledger.id
    )!;
const interruptedDispatch =
    store.prospectProviderRequestDispatches.find((item) =>
      item.ledgerId === interruptedDispatchPrepared.ledger.id
    )!;
assert.equal(interruptedDispatchProvider.listPhysicalCalls().length, 1);
assert.equal(
    interruptedDispatchProvider.listPhysicalCalls()
      .filter((item) => item.providerExecuted).length,
    1
  );
assert.equal(interruptedLedger.status, "outcome_unknown");
assert.equal(interruptedDispatch.status, "outcome_unknown");
assert.equal(interruptedDispatchRun.status, "failed");
assert.equal(
    store.prospectExecutionAttempts.find((item) =>
      item.id === interruptedDispatchClaim.attempt.id
    )?.status,
    "request_outcome_unknown"
  );
assert.equal(
    await interruptedDispatchKernel.claimNext(
      "2026-07-14T00:35:04.000Z"
    ),
    null,
    "结果未知的 Provider 请求不得自动重发"
  );
const throttledDispatchRun = createRun(
    runOwner,
    ["fake.dispatch-throttled"]
  );
const throttledDispatchKernel = new ProspectExecutionKernel({
    store,
    workerId: "dispatch-throttled-worker",
    allowedRunIds: [throttledDispatchRun.id],
    claimSecret: "x".repeat(32)
  });
await throttledDispatchKernel.start("2026-07-14T00:36:00.000Z");
const throttledDispatchClaim =
    await throttledDispatchKernel.claimNext(
      "2026-07-14T00:36:01.000Z"
    );
assert.ok(throttledDispatchClaim);
const throttledDispatchPrepared =
    await throttledDispatchKernel.prepareProviderRequest({
      leaseId: throttledDispatchClaim.lease.id,
      claimToken: throttledDispatchClaim.claimToken,
      now: "2026-07-14T00:36:02.000Z"
    });
const throttledDispatchProvider =
    new DeterministicFakeProspectProvider({
      "fake.dispatch-throttled": [{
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
  // >>> return（交棒给后面的段）
  return { throttledDispatchClaim, throttledDispatchKernel, throttledDispatchPrepared, throttledDispatchProvider, throttledDispatchRun };
  // <<< return
}
