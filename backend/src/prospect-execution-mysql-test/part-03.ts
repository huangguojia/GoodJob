// prospect-execution-mysql-test 第 3/3 段：原 try 块第 1705–2547 行，
// 196 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { publicUser } from "../auth.js";
import {
  activateProspectCampaign,
  createProspectCampaign,
  prospectCampaignEtag
} from "../prospect-campaigns.js";
import {
  ProspectExecutionKernel,
  ProspectExecutionKernelError
} from "../prospect-execution-kernel.js";
import {
  DeterministicFakeProspectProvider
} from "../prospect-fake-provider.js";
import { createMysqlStore } from "../mysql-store.js";
import { createProspectRun } from "../prospect-runs.js";
import {
  approveProspectStrategy,
  prospectStrategyEtag,
  updateProspectStrategy
} from "../prospect-strategies.js";
import { MysqlInspectingFakeProspectProvider, expectRejectedMutation, fullSnapshot } from "./harness.js";
import { exitCode, stage, setExitCode, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";
import { runPart1 } from "./part-01.js";
import { runPart2 } from "./part-02.js";

export async function runPart3(input: Awaited<ReturnType<typeof createSeeds>> & Awaited<ReturnType<typeof runPart1>> & Awaited<ReturnType<typeof runPart2>>) {
  // >>> input（跨段变量注入）
  const admin = input.admin;
  const claimSecret = input.claimSecret;
  const cursorSecret = input.cursorSecret;
  const databaseName = input.databaseName;
  const dispatchClaim = input.dispatchClaim;
  const dispatchRunId = input.dispatchRunId;
  const mysqlRawCompanyName = input.mysqlRawCompanyName;
  const mysqlRawPlaintextMarker = input.mysqlRawPlaintextMarker;
  const owner = input.owner;
  const prepared = input.prepared;
  const providerRawEnvelopeSecret = input.providerRawEnvelopeSecret;
  const providerRawIdentitySecret = input.providerRawIdentitySecret;
  const providerRawPolicies = input.providerRawPolicies;
  const providerRequestEnvelopeSecret = input.providerRequestEnvelopeSecret;
  const providerRequestIdempotencySecret = input.providerRequestIdempotencySecret;
  const recoveredDispatchStore = input.recoveredDispatchStore;
  const resetSourcePositionMemoryForScenario = input.resetSourcePositionMemoryForScenario;
  const strategy = input.strategy;
  const tick = input.tick;
  const timelineStart = input.timelineStart;
  // <<< input
const lateResponseOwner = recoveredDispatchStore.users.find(
      (item) => item.id === owner.id
    );
assert.ok(lateResponseOwner);
const lateResponseCampaign = await createProspectCampaign({
      store: recoveredDispatchStore,
      user: publicUser(lateResponseOwner),
      body: {
        name: "MySQL 迟到响应恢复项目",
        snapshot: {
          ...fullSnapshot,
          markets: ["France"]
        }
      },
      requestId: "execution-mysql-late-response-campaign-create"
    });
const lateResponseStrategy =
      recoveredDispatchStore.prospectStrategies.find(
        (item) => item.campaignId === lateResponseCampaign.campaign.id
      );
assert.ok(lateResponseStrategy);
const updatedLateResponseStrategy = await updateProspectStrategy({
      store: recoveredDispatchStore,
      user: publicUser(lateResponseOwner),
      strategyId: lateResponseStrategy.id,
      ifMatch: prospectStrategyEtag(lateResponseStrategy),
      body: {
        providerPlan: [{
          providerId: "gleif",
          priority: 20,
          pageLimit: 3,
          resultLimit: 20,
          budgetLimit: null,
          currency: ""
        }],
        reason: "冻结 MySQL 迟到响应测试数据源计划"
      },
      requestId: "execution-mysql-late-response-strategy-update"
    });
const approvedLateResponseStrategy = await approveProspectStrategy({
      store: recoveredDispatchStore,
      user: publicUser(lateResponseOwner),
      strategyId: lateResponseStrategy.id,
      ifMatch: prospectStrategyEtag(updatedLateResponseStrategy.strategy),
      reason: "MySQL 迟到响应恢复测试审批",
      requestId: "execution-mysql-late-response-strategy-approve"
    });
await activateProspectCampaign({
      store: recoveredDispatchStore,
      user: publicUser(lateResponseOwner),
      campaignId: lateResponseCampaign.campaign.id,
      ifMatch: prospectCampaignEtag(lateResponseCampaign.campaign),
      requestId: "execution-mysql-late-response-campaign-activate"
    });
await resetSourcePositionMemoryForScenario(recoveredDispatchStore);
const lateResponseRunResult = await createProspectRun({
      store: recoveredDispatchStore,
      user: publicUser(lateResponseOwner),
      strategyId: lateResponseStrategy.id,
      ifMatch: prospectStrategyEtag(approvedLateResponseStrategy.strategy),
      idempotencyKey: `execution-mysql-late-response-${randomUUID()}`,
      body: { reason: "验证结果未知后迟到响应仍可安全落库" },
      requestId: "execution-mysql-late-response-run"
    });
const lateResponseRunId = lateResponseRunResult.run.id;
const lateResponseKernel = new ProspectExecutionKernel({
      store: recoveredDispatchStore,
      workerId: "mysql-late-response-worker",
      allowedRunIds: [lateResponseRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await lateResponseKernel.start(tick());
const lateResponseClaim = await lateResponseKernel.claimNext(tick());
assert.ok(lateResponseClaim);
const lateResponsePrepared =
      await lateResponseKernel.prepareProviderRequest({
        leaseId: lateResponseClaim.lease.id,
        claimToken: lateResponseClaim.claimToken,
        now: tick()
      });
let releaseLateResponse!: () => void;
let observeDurableDispatch!: () => void;
const lateResponseGate = new Promise<void>((resolve) => {
      releaseLateResponse = resolve;
    });
const durableDispatchGate = new Promise<void>((resolve) => {
      observeDurableDispatch = resolve;
    });
const lateResponseProvider =
      new MysqlInspectingFakeProspectProvider({
        gleif: [{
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
      }, async () => {
        observeDurableDispatch();
        await lateResponseGate;
      });
const lateResponseInFlight =
      lateResponseKernel.dispatchPreparedProviderRequest(
        lateResponseProvider,
        {
          leaseId: lateResponseClaim.lease.id,
          claimToken: lateResponseClaim.claimToken,
          ledgerId: lateResponsePrepared.ledger.id,
          now: tick()
        }
      );
await durableDispatchGate;
const lateResponseRecoveryKernel = new ProspectExecutionKernel({
      store: recoveredDispatchStore,
      workerId: "mysql-late-response-recovery-worker",
      allowedRunIds: [lateResponseRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await lateResponseRecoveryKernel.start(tick());
const unknownResponseStore = await createMysqlStore();
const unknownResponseLedger =
      unknownResponseStore.prospectProviderRequestLedgers.find(
        (item) => item.id === lateResponsePrepared.ledger.id
      );
assert.equal(unknownResponseLedger?.status, "outcome_unknown");
assert.ok(unknownResponseLedger?.unknownAt);
assert.ok(unknownResponseLedger?.unknownReason);
const unknownResponseLease =
      unknownResponseStore.prospectExecutionLeases.find(
        (item) => item.id === lateResponseClaim.lease.id
      );
assert.ok(unknownResponseLease);
const unknownResponseLeaseSnapshot = structuredClone(
      unknownResponseLease
    );
assert.equal(
      unknownResponseStore.prospectProviderRequestDispatches.find(
        (item) => item.ledgerId === lateResponsePrepared.ledger.id
      )?.status,
      "outcome_unknown"
    );
releaseLateResponse();
const lateResponseResult = await lateResponseInFlight;
assert.equal(lateResponseResult.kind, "response_received");
assert.equal(lateResponseProvider.listPhysicalCalls().length, 1);
const persistedLateResponseStore = await createMysqlStore();
const persistedLateResponseLedger =
      persistedLateResponseStore.prospectProviderRequestLedgers.find(
        (item) => item.id === lateResponsePrepared.ledger.id
      );
const persistedLateResponseDispatch =
      persistedLateResponseStore.prospectProviderRequestDispatches.find(
        (item) => item.ledgerId === lateResponsePrepared.ledger.id
      );
assert.equal(persistedLateResponseLedger?.status, "response_received");
assert.equal(
      persistedLateResponseDispatch?.status,
      "response_received"
    );
assert.ok(persistedLateResponseLedger?.unknownAt);
assert.ok(persistedLateResponseLedger?.unknownReason);
assert.equal(persistedLateResponseLedger?.errorCode, "");
assert.equal(persistedLateResponseDispatch?.errorCode, "");
assert.deepEqual(
      persistedLateResponseStore.prospectExecutionLeases.find(
        (item) => item.id === lateResponseClaim.lease.id
      ),
      unknownResponseLeaseSnapshot
    );
assert.equal(
      persistedLateResponseStore.prospectExecutionAttempts.find(
        (item) => item.id === lateResponseClaim.attempt.id
      )?.status,
      "request_outcome_unknown"
    );
assert.equal(
      persistedLateResponseStore.prospectExecutionPages.some(
        (item) => item.runId === lateResponseRunId
      ),
      false
    );
assert.equal(
      persistedLateResponseStore
        .prospectProviderRequestAccountingEvidence.some(
          (item) => item.ledgerId === lateResponsePrepared.ledger.id
        ),
      false
    );
assert.deepEqual(
      persistedLateResponseStore.prospectProviderRequestEvents
        .filter((item) => item.ledgerId === lateResponsePrepared.ledger.id)
        .map((item) => [item.sequence, item.eventType]),
      [
        [1, "prepared"],
        [2, "dispatch_started"],
        [3, "outcome_unknown"],
        [4, "dispatch_confirmed"],
        [5, "response_received"]
      ]
    );
const replayedLateResponse =
      await lateResponseRecoveryKernel.dispatchPreparedProviderRequest(
        lateResponseProvider,
        {
          leaseId: lateResponseClaim.lease.id,
          claimToken: lateResponseClaim.claimToken,
          ledgerId: lateResponsePrepared.ledger.id,
          now: tick()
        }
      );
assert.equal(replayedLateResponse.kind, "response_received");
assert.equal(lateResponseProvider.listPhysicalCalls().length, 1);
setStage("cold-start concurrent Provider response settlement");
const settlementStoreA = await createMysqlStore();
const settlementLedgerA =
      settlementStoreA.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      );
assert.ok(settlementLedgerA);
assert.equal(settlementLedgerA.status, "response_received");
const settlementLeaseBefore = structuredClone(
      settlementStoreA.prospectExecutionLeases.find(
        (item) => item.id === dispatchClaim.lease.id
      )!
    );
const crmFactsBeforeSettlement = {
      leads: settlementStoreA.leads.length,
      customers: settlementStoreA.customers.length,
      deals: settlementStoreA.deals.length,
      websiteOpportunities:
        settlementStoreA.websiteOpportunities.length
    };
const settlementKernelA = new ProspectExecutionKernel({
      store: settlementStoreA,
      workerId: "mysql-settlement-race-worker-a",
      allowedRunIds: [dispatchRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await settlementKernelA.start(tick());
const settlementStoreB = await createMysqlStore();
const settlementKernelB = new ProspectExecutionKernel({
      store: settlementStoreB,
      workerId: "mysql-settlement-race-worker-b",
      allowedRunIds: [dispatchRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await settlementKernelB.start(tick());
await settlementStoreA.reloadProspectRuns?.();
const settlementLedgerB =
      settlementStoreB.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      )!;
const otherSettlementOwner = settlementStoreB.users.find(
      (item) => item.id !== settlementLedgerB.ownerId
    );
assert.ok(otherSettlementOwner);
await assert.rejects(
      settlementKernelB.settlePersistedProviderResponse({
        teamId: "cross-team",
        ownerId: settlementLedgerB.ownerId,
        runId: settlementLedgerB.runId,
        ledgerId: settlementLedgerB.id,
        expectedResponseHash: settlementLedgerB.responseHash,
        now: tick()
      }),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID"
    );
await assert.rejects(
      settlementKernelB.settlePersistedProviderResponse({
        teamId: settlementLedgerB.teamId,
        ownerId: otherSettlementOwner.id,
        runId: settlementLedgerB.runId,
        ledgerId: settlementLedgerB.id,
        expectedResponseHash: settlementLedgerB.responseHash,
        now: tick()
      }),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_SETTLEMENT_SCOPE_INVALID"
    );
await assert.rejects(
      settlementKernelB.settlePersistedProviderResponse({
        teamId: settlementLedgerB.teamId,
        ownerId: settlementLedgerB.ownerId,
        runId: settlementLedgerB.runId,
        ledgerId: settlementLedgerB.id,
        expectedResponseHash: "0".repeat(64),
        now: tick()
      }),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_SETTLEMENT_CONFLICT"
    );
const originalSettlementEnvelope =
      settlementLedgerB.encryptedResponseEnvelope;
const tamperedSettlementEnvelope =
      `${originalSettlementEnvelope.slice(0, -1)}${
        originalSettlementEnvelope.endsWith("A") ? "B" : "A"
      }`;
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_provider_request_ledgers
       SET encrypted_response_envelope = ? WHERE id = ?`,
      [tamperedSettlementEnvelope, settlementLedgerB.id]
    );
await assert.rejects(
      settlementKernelB.settlePersistedProviderResponse({
        teamId: settlementLedgerB.teamId,
        ownerId: settlementLedgerB.ownerId,
        runId: settlementLedgerB.runId,
        ledgerId: settlementLedgerB.id,
        expectedResponseHash: settlementLedgerB.responseHash,
        now: tick()
      }),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID"
    );
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_provider_request_ledgers
       SET encrypted_response_envelope = ? WHERE id = ?`,
      [originalSettlementEnvelope, settlementLedgerB.id]
    );
settlementStoreB.prospectProviderRequestLedgers.find(
      (item) => item.id === prepared.ledger.id
    )!.encryptedResponseEnvelope = originalSettlementEnvelope;
const settlementAt = tick();
const concurrentSettlements = await Promise.allSettled([
      settlementKernelA.settlePersistedProviderResponse({
        teamId: settlementLedgerA.teamId,
        ownerId: settlementLedgerA.ownerId,
        runId: settlementLedgerA.runId,
        ledgerId: settlementLedgerA.id,
        expectedResponseHash: settlementLedgerA.responseHash,
        now: settlementAt
      }),
      settlementKernelB.settlePersistedProviderResponse({
        teamId: settlementLedgerB.teamId,
        ownerId: settlementLedgerB.ownerId,
        runId: settlementLedgerB.runId,
        ledgerId: settlementLedgerB.id,
        expectedResponseHash: settlementLedgerB.responseHash,
        now: settlementAt
      })
    ]);
const fulfilledSettlements = concurrentSettlements.filter(
      (item) => item.status === "fulfilled"
    );
const rejectedSettlements = concurrentSettlements.filter(
      (item) => item.status === "rejected"
    );
assert.equal(fulfilledSettlements.length, 2);
assert.equal(rejectedSettlements.length, 0);
const settlementResults = concurrentSettlements.map((item) =>
      (item as PromiseFulfilledResult<Awaited<ReturnType<
        typeof settlementKernelA.settlePersistedProviderResponse
      >>>).value
    );
assert.deepEqual(
      settlementResults.map((item) => item.idempotent).sort(),
      [false, true]
    );
const winnerIndex = concurrentSettlements.findIndex(
      (item) => item.status === "fulfilled" && !item.value.idempotent
    );
assert.notEqual(winnerIndex, -1);
const winningKernel = winnerIndex === 0
      ? settlementKernelA
      : settlementKernelB;
const winningSettlement =
      (concurrentSettlements[winnerIndex] as PromiseFulfilledResult<
        Awaited<ReturnType<
          typeof settlementKernelA.settlePersistedProviderResponse
        >>
      >).value;
assert.equal(winningSettlement.kind, "success");
assert.equal(winningSettlement.idempotent, false);
const winningSettlementStore = winnerIndex === 0
      ? settlementStoreA
      : settlementStoreB;
const winningRawState = {
      batches: structuredClone(
        winningSettlementStore.prospectSourceRawBatches
      ),
      records: structuredClone(
        winningSettlementStore.prospectSourceRawRecords
      ),
      hits: structuredClone(
        winningSettlementStore.prospectSourceRawHits
      )
    };
const settledDispatchStore = await createMysqlStore();
assert.deepEqual(
      settledDispatchStore.prospectSourceRawBatches,
      winningRawState.batches
    );
assert.deepEqual(
      settledDispatchStore.prospectSourceRawRecords,
      winningRawState.records
    );
assert.deepEqual(
      settledDispatchStore.prospectSourceRawHits,
      winningRawState.hits
    );
const settledDispatchLedger =
      settledDispatchStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      );
assert.equal(settledDispatchLedger?.status, "settled");
assert.equal(settledDispatchLedger?.settlementKind, "success");
assert.equal(
      settledDispatchStore.prospectExecutionAttempts.find(
        (item) => item.id === dispatchClaim.attempt.id
      )?.status,
      "succeeded"
    );
assert.equal(
      settledDispatchStore.prospectExecutionPages.filter(
        (item) => item.attemptId === dispatchClaim.attempt.id
      ).length,
      1
    );
assert.equal(
      settledDispatchStore.prospectProviderRequestAccountingEvidence
        .filter((item) => item.ledgerId === prepared.ledger.id).length,
      1
    );
assert.deepEqual(
      settledDispatchStore.prospectExecutionLeases.find(
        (item) => item.id === dispatchClaim.lease.id
      ),
      settlementLeaseBefore
    );
assert.deepEqual(
      {
        leads: settledDispatchStore.leads.length,
        customers: settledDispatchStore.customers.length,
        deals: settledDispatchStore.deals.length,
        websiteOpportunities:
          settledDispatchStore.websiteOpportunities.length
      },
      crmFactsBeforeSettlement
    );
const settledRawBatch =
      settledDispatchStore.prospectSourceRawBatches.find(
        (item) => item.ledgerId === prepared.ledger.id
      );
assert.ok(settledRawBatch);
assert.equal(settledRawBatch.recordCount, 2);
assert.equal(
      settledDispatchStore.prospectSourceRawRecords.filter(
        (item) =>
          item.teamId === settledRawBatch.teamId
          && item.ownerId === settledRawBatch.ownerId
          && item.providerCode === settledRawBatch.providerCode
          && item.connectionId === settledRawBatch.connectionId
          && item.endpointCode === settledRawBatch.endpointCode
      ).length,
      1
    );
const settledRawHits =
      settledDispatchStore.prospectSourceRawHits.filter(
        (item) => item.batchId === settledRawBatch.id
      );
assert.deepEqual(
      settledRawHits.map((item) => item.ordinal),
      [1, 2]
    );
assert.equal(settledRawHits[0]?.recordId, settledRawHits[1]?.recordId);
const restoredRawState = {
      batches: structuredClone(
        settledDispatchStore.prospectSourceRawBatches
      ),
      records: structuredClone(
        settledDispatchStore.prospectSourceRawRecords
      ),
      hits: structuredClone(settledDispatchStore.prospectSourceRawHits)
    };
settledDispatchStore.prospectSourceRawBatches.length = 0;
settledDispatchStore.prospectSourceRawRecords.length = 0;
settledDispatchStore.prospectSourceRawHits.length = 0;
await settledDispatchStore.reloadProspectRuns?.();
assert.deepEqual(
      settledDispatchStore.prospectSourceRawBatches,
      restoredRawState.batches
    );
assert.deepEqual(
      settledDispatchStore.prospectSourceRawRecords,
      restoredRawState.records
    );
assert.deepEqual(
      settledDispatchStore.prospectSourceRawHits,
      restoredRawState.hits
    );
const [rawRecordRows] = await admin.query<Array<RowDataPacket>>(
      `SELECT *
       FROM \`${databaseName}\`.prospect_source_raw_records
       WHERE team_id = ? AND id = ?`,
      [settledRawBatch.teamId, settledRawHits[0]?.recordId]
    );
assert.equal(rawRecordRows.length, 1);
assert.match(
      String(rawRecordRows[0]?.encrypted_envelope || ""),
      /^provider-raw-v1\./
    );
const [rawBatchRows] = await admin.query<Array<RowDataPacket>>(
      `SELECT *
       FROM \`${databaseName}\`.prospect_source_raw_batches
       WHERE team_id = ? AND id = ?`,
      [settledRawBatch.teamId, settledRawBatch.id]
    );
const [rawHitRows] = await admin.query<Array<RowDataPacket>>(
      `SELECT *
       FROM \`${databaseName}\`.prospect_source_raw_hits
       WHERE team_id = ? AND batch_id = ?
       ORDER BY ordinal`,
      [settledRawBatch.teamId, settledRawBatch.id]
    );
const persistedRawText = JSON.stringify({
      records: rawRecordRows,
      batches: rawBatchRows,
      hits: rawHitRows
    });
assert.equal(persistedRawText.includes(mysqlRawPlaintextMarker), false);
assert.equal(persistedRawText.includes(mysqlRawCompanyName), false);
const replayedSettlement =
      await winningKernel.settlePersistedProviderResponse({
        teamId: winningSettlement.ledger.teamId,
        ownerId: winningSettlement.ledger.ownerId,
        runId: winningSettlement.ledger.runId,
        ledgerId: winningSettlement.ledger.id,
        expectedResponseHash: winningSettlement.ledger.responseHash,
        now: tick()
      });
assert.equal(replayedSettlement.kind, "success");
assert.equal(replayedSettlement.idempotent, true);
setStage("reject settled Provider response tampering");
const settlementAuditKernel = new ProspectExecutionKernel({
      store: settledDispatchStore,
      workerId: "mysql-settlement-audit-worker",
      allowedRunIds: [dispatchRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await settlementAuditKernel.start(tick());
const auditLedger =
      settledDispatchStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      )!;
const originalAuditEnvelope = auditLedger.encryptedResponseEnvelope;
const tamperedAuditEnvelope =
      `${originalAuditEnvelope.slice(0, -1)}${
        originalAuditEnvelope.endsWith("A") ? "B" : "A"
      }`;
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_provider_request_ledgers
       SET encrypted_response_envelope = ? WHERE id = ?`,
      [tamperedAuditEnvelope, auditLedger.id]
    );
await assert.rejects(
      settlementAuditKernel.settlePersistedProviderResponse({
        teamId: auditLedger.teamId,
        ownerId: auditLedger.ownerId,
        runId: auditLedger.runId,
        ledgerId: auditLedger.id,
        expectedResponseHash: auditLedger.responseHash,
        now: tick()
      }),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID"
    );
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_provider_request_ledgers
       SET encrypted_response_envelope = ? WHERE id = ?`,
      [originalAuditEnvelope, auditLedger.id]
    );
settledDispatchStore.prospectProviderRequestLedgers.find(
      (item) => item.id === prepared.ledger.id
    )!.encryptedResponseEnvelope = originalAuditEnvelope;
await expectRejectedMutation(
      settledDispatchStore,
      () => {
        const evidence =
          settledDispatchStore
            .prospectProviderRequestAccountingEvidence.find(
              (item) => item.ledgerId === prepared.ledger.id
            )!;
        evidence.evidenceHash = "0".repeat(64);
      },
      /Provider 响应结算成本证据来源、摘要或引用无效/
    );
await expectRejectedMutation(
      settledDispatchStore,
      () => {
        const evidence =
          settledDispatchStore
            .prospectProviderRequestAccountingEvidence.find(
              (item) => item.ledgerId === prepared.ledger.id
            )!;
        evidence.provenance = "invoice_confirmed";
      },
      /Provider 响应结算成本证据来源、摘要或引用无效/
    );
await expectRejectedMutation(
      settledDispatchStore,
      () => {
        const ledger =
          settledDispatchStore.prospectProviderRequestLedgers.find(
            (item) => item.id === prepared.ledger.id
          )!;
        ledger.settlementHash = "0".repeat(64);
      },
      /Provider 响应结算事件或不可变摘要无效/
    );
await expectRejectedMutation(
      settledDispatchStore,
      () => {
        const page = settledDispatchStore.prospectExecutionPages.find(
          (item) => item.attemptId === dispatchClaim.attempt.id
        )!;
        page.acceptedCount += 1;
      },
      /页摘要引用、哈希或计数无效|checkpoint 与调用或页摘要聚合不一致|结算事件或不可变摘要无效/
    );
setStage("cold-start cancelled-late response settlement");
const lateSettlementStore = await createMysqlStore();
const lateSettlementLedger =
      lateSettlementStore.prospectProviderRequestLedgers.find(
        (item) => item.id === lateResponsePrepared.ledger.id
      );
assert.ok(lateSettlementLedger);
const lateSettlementLeaseBefore = structuredClone(
      lateSettlementStore.prospectExecutionLeases.find(
        (item) => item.id === lateResponseClaim.lease.id
      )!
    );
const lateSettlementKernel = new ProspectExecutionKernel({
      store: lateSettlementStore,
      workerId: "mysql-late-settlement-worker",
      allowedRunIds: [lateResponseRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret
    });
await lateSettlementKernel.start(tick());
const lateSettlement =
      await lateSettlementKernel.settlePersistedProviderResponse({
        teamId: lateSettlementLedger.teamId,
        ownerId: lateSettlementLedger.ownerId,
        runId: lateSettlementLedger.runId,
        ledgerId: lateSettlementLedger.id,
        expectedResponseHash: lateSettlementLedger.responseHash,
        now: tick()
      });
assert.equal(lateSettlement.kind, "cancelled_late");
assert.equal(lateSettlement.attempt.status, "cancelled_late");
assert.equal(lateSettlement.accountingEvidence.provenance, "unknown");
assert.equal(
      lateSettlementStore.prospectExecutionPages.some(
        (item) => item.attemptId === lateResponseClaim.attempt.id
      ),
      false
    );
assert.deepEqual(
      lateSettlementStore.prospectExecutionLeases.find(
        (item) => item.id === lateResponseClaim.lease.id
      ),
      lateSettlementLeaseBefore
    );
setStage("cold-start failed Provider response settlement");
const failureOwner = lateSettlementStore.users.find(
      (item) => item.id === owner.id
    );
const failureStrategy = lateSettlementStore.prospectStrategies.find(
      (item) => item.id === strategy.id
    );
assert.ok(failureOwner);
assert.ok(failureStrategy);
await resetSourcePositionMemoryForScenario(lateSettlementStore);
const failureRunResult = await createProspectRun({
      store: lateSettlementStore,
      user: publicUser(failureOwner),
      strategyId: failureStrategy.id,
      ifMatch: prospectStrategyEtag(failureStrategy),
      idempotencyKey: `execution-mysql-settlement-failure-${randomUUID()}`,
      body: { reason: "验证 Provider 失败响应冷启动结算" },
      requestId: "execution-mysql-settlement-failure-run"
    });
const failureRunId = failureRunResult.run.id;
const failureDispatchKernel = new ProspectExecutionKernel({
      store: lateSettlementStore,
      workerId: "mysql-failure-dispatch-worker",
      allowedRunIds: [failureRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret
    });
await failureDispatchKernel.start(tick());
const failureClaim = await failureDispatchKernel.claimNext(tick());
assert.ok(failureClaim);
const failurePrepared =
      await failureDispatchKernel.prepareProviderRequest({
        leaseId: failureClaim.lease.id,
        claimToken: failureClaim.claimToken,
        now: tick()
      });
const failureRetryAt = new Date(
      timelineStart + 60 * 60_000
    ).toISOString();
const failureProvider = new DeterministicFakeProspectProvider({
      gleif: [{
        kind: "failure",
        errorCode: "PROVIDER_RATE_LIMITED",
        errorMessage: "rate limited",
        retryable: true,
        retryAfterAt: failureRetryAt,
        usage: { requestUnits: 1, resultUnits: 0 },
        cost: { kind: "estimated", amount: 0.005, currency: "USD" }
      }]
    });
const failureResponse =
      await failureDispatchKernel.dispatchPreparedProviderRequest(
        failureProvider,
        {
          leaseId: failureClaim.lease.id,
          claimToken: failureClaim.claimToken,
          ledgerId: failurePrepared.ledger.id,
          now: tick()
        }
      );
assert.equal(failureResponse.kind, "response_received");
const failurePendingStore = await createMysqlStore();
const failurePendingLedger =
      failurePendingStore.prospectProviderRequestLedgers.find(
        (item) => item.id === failurePrepared.ledger.id
      );
assert.ok(failurePendingLedger);
const failureSettlementKernel = new ProspectExecutionKernel({
      store: failurePendingStore,
      workerId: "mysql-failure-settlement-worker",
      allowedRunIds: [failureRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret
    });
await failureSettlementKernel.start(tick());
const failureSettlement =
      await failureSettlementKernel.settlePersistedProviderResponse({
        teamId: failurePendingLedger.teamId,
        ownerId: failurePendingLedger.ownerId,
        runId: failurePendingLedger.runId,
        ledgerId: failurePendingLedger.id,
        expectedResponseHash: failurePendingLedger.responseHash,
        now: tick()
      });
assert.equal(failureSettlement.kind, "failure");
assert.equal(failureSettlement.retryScheduled, true);
assert.equal(failureSettlement.retryAfterAt, failureRetryAt);
assert.equal(
      failureSettlement.accountingEvidence.provenance,
      "estimated"
    );
assert.equal(
      failureSettlement.accountingEvidence.estimationMethodVersion,
      "fake-provider-estimate-v1"
    );
assert.equal(
      failurePendingStore.prospectExecutionPages.some(
        (item) => item.attemptId === failureClaim.attempt.id
      ),
      false
    );
const coldFailureStore = await createMysqlStore();
assert.equal(
      coldFailureStore.prospectProviderRequestLedgers.find(
        (item) => item.id === failurePrepared.ledger.id
      )?.settlementKind,
      "failure"
    );
assert.equal(
      coldFailureStore.prospectProviderRequestAccountingEvidence.filter(
        (item) => item.ledgerId === failurePrepared.ledger.id
      ).length,
      1
    );
assert.equal(
      coldFailureStore.prospectExecutionPages.some(
        (item) => item.attemptId === failureClaim.attempt.id
      ),
      false
    );
console.log(
      "Prospect execution MySQL persistence, CAS, recovery, "
      + "settlement, immutability and isolation tests passed"
    );
setExitCode(0);
}
