// prospect-execution-mysql-test 第 2/3 段：原 try 块第 853–1704 行，
// 153 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import type { RowDataPacket } from "mysql2/promise";
import { publicUser } from "../auth.js";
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
  PROSPECT_SOURCE_RAW_SCHEMA_VERSION
} from "../prospect-source-raw.js";
import {
  approveProspectStrategy,
  prospectStrategyEtag,
  updateProspectStrategy
} from "../prospect-strategies.js";
import { MysqlInspectingFakeProspectProvider, connectionOptions, expectRejectedMutation } from "./harness.js";
import { stage, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";
import { runPart1 } from "./part-01.js";

export async function runPart2(input: Awaited<ReturnType<typeof createSeeds>> & Awaited<ReturnType<typeof runPart1>>) {
  // >>> input（跨段变量注入）
  const abandonedStore = input.abandonedStore;
  const admin = input.admin;
  const claimSecret = input.claimSecret;
  const cursorSecret = input.cursorSecret;
  const databaseName = input.databaseName;
  const firstRunId = input.firstRunId;
  const owner = input.owner;
  const reclaimed = input.reclaimed;
  const recoveryKernel = input.recoveryKernel;
  const recoveryRunId = input.recoveryRunId;
  const resetSourcePositionMemoryForScenario = input.resetSourcePositionMemoryForScenario;
  const strategy = input.strategy;
  const testUrl = input.testUrl;
  const tick = input.tick;
  // <<< input
assert.equal(reclaimed.lease.fenceToken, 2);
const recoveryProvider = new DeterministicFakeProspectProvider({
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
        cost: { kind: "actual", amount: 0, currency: "USD" }
      }]
    });
const recoveredStarted = await recoveryKernel.beginRequest({
      leaseId: reclaimed.lease.id,
      claimToken: reclaimed.claimToken,
      now: tick()
    });
assert.equal(recoveredStarted.ready, true);
if (!recoveredStarted.ready) {
      throw new Error("recovered request was deferred");
    }
const recoveryResponse = await recoveryProvider.search(
      recoveredStarted.request
    );
if (recoveryResponse.step.kind !== "success") {
      throw new Error("recovery page must succeed");
    }
await recoveryKernel.completePage({
      leaseId: reclaimed.lease.id,
      claimToken: reclaimed.claimToken,
      result: recoveryResponse.step,
      responseHash: recoveryResponse.responseHash,
      now: tick()
    });
assert.equal(
      abandonedStore.prospectSearchRuns.find(
        (item) => item.id === recoveryRunId
      )?.status,
      "succeeded"
    );
setStage("stale kernel and checkpoint CAS");
const staleKernelStore = await createMysqlStore();
const staleKernelState = structuredClone(
      staleKernelStore.prospectExecutionKernelStates
    );
const freshKernelStore = await createMysqlStore();
const freshKernel = new ProspectExecutionKernel({
      store: freshKernelStore,
      workerId: "mysql-cas-worker",
      allowedRunIds: [firstRunId],
      claimSecret,
      cursorSecret
    });
await freshKernel.start(tick());
assert.ok(staleKernelStore.persistProspectExecutionMutation);
await assert.rejects(
      staleKernelStore.persistProspectExecutionMutation(() => {
        const refreshed = structuredClone(
          staleKernelStore.prospectExecutionKernelStates
        );
        staleKernelStore.prospectExecutionKernelStates.splice(
          0,
          staleKernelStore.prospectExecutionKernelStates.length,
          ...staleKernelState
        );
        return {
          value: undefined,
          rollback: () => {
            staleKernelStore.prospectExecutionKernelStates.splice(
              0,
              staleKernelStore.prospectExecutionKernelStates.length,
              ...refreshed
            );
          }
        };
      }),
      /搜索执行内核 epoch CAS 冲突/
    );
const staleCheckpointStore = await createMysqlStore();
const staleCheckpoint =
      staleCheckpointStore.prospectExecutionCheckpoints.find(
        (item) => item.runId === firstRunId
      );
assert.ok(staleCheckpoint);
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_execution_checkpoints
       SET version_no = version_no + 1 WHERE id = ?`,
      [staleCheckpoint.id]
    );
assert.ok(staleCheckpointStore.persistProspectExecutionMutation);
await assert.rejects(
      staleCheckpointStore.persistProspectExecutionMutation(() => {
        const refreshed = structuredClone(
          staleCheckpointStore.prospectExecutionCheckpoints
        );
        const checkpointIndex =
          staleCheckpointStore.prospectExecutionCheckpoints.findIndex(
            (item) => item.id === staleCheckpoint.id
          );
        assert.notEqual(checkpointIndex, -1);
        staleCheckpointStore.prospectExecutionCheckpoints.splice(
          checkpointIndex,
          1,
          staleCheckpoint
        );
        return {
          value: undefined,
          rollback: () => {
            staleCheckpointStore.prospectExecutionCheckpoints.splice(
              0,
              staleCheckpointStore.prospectExecutionCheckpoints.length,
              ...refreshed
            );
          }
        };
      }),
      /搜索执行 checkpoint CAS 冲突或作用域被修改/
    );
await admin.query(
      `UPDATE \`${databaseName}\`.prospect_execution_checkpoints
       SET version_no = ? WHERE id = ?`,
      [staleCheckpoint.version, staleCheckpoint.id]
    );
setStage("create active guard run");
const guardStore = await createMysqlStore();
const guardOwner = guardStore.users.find(
      (item) => item.id === owner.id
    );
const guardStrategy = guardStore.prospectStrategies.find(
      (item) => item.id === strategy.id
    );
assert.ok(guardOwner);
assert.ok(guardStrategy);
await resetSourcePositionMemoryForScenario(guardStore);
const guardRunResult = await createProspectRun({
      store: guardStore,
      user: publicUser(guardOwner),
      strategyId: guardStrategy.id,
      ifMatch: prospectStrategyEtag(guardStrategy),
      idempotencyKey: `execution-mysql-guard-${randomUUID()}`,
      body: { reason: "验证执行事实不可变与隔离约束" },
      requestId: "execution-mysql-guard-run"
    });
const guardRunId = guardRunResult.run.id;
const guardKernel = new ProspectExecutionKernel({
      store: guardStore,
      workerId: "mysql-guard-worker",
      allowedRunIds: [guardRunId],
      claimSecret,
      cursorSecret
    });
await guardKernel.start(tick());
const guardFirstProvider = new DeterministicFakeProspectProvider({
      gleif: [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "guard-private-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "estimated", amount: 0.01, currency: "USD" }
      }]
    });
assert.equal(
      (await guardKernel.executeNext(guardFirstProvider, tick())).kind,
      "success"
    );
await guardKernel.requestPause(guardRunId, tick());
await guardKernel.resume(guardRunId, tick());
const guardClaim = await guardKernel.claimNext(tick());
assert.ok(guardClaim);
const activeGuardLease = guardStore.prospectExecutionLeases.find(
      (item) => item.id === guardClaim.lease.id
    );
assert.ok(activeGuardLease);
assert.equal(activeGuardLease.runEpoch, 2);
setStage("reject checkpoint rollback and completed mutation");
await expectRejectedMutation(
      guardStore,
      () => {
        const checkpoint = guardStore.prospectExecutionCheckpoints.find(
          (item) => item.runId === guardRunId
        )!;
        const page = guardStore.prospectExecutionPages.find(
          (item) => item.runId === guardRunId
        )!;
        checkpoint.acceptedCount = 0;
        checkpoint.rawCount = 0;
        checkpoint.version += 1;
        checkpoint.updatedAt = tick();
        page.acceptedCount = 0;
        page.rawCount = 0;
      },
      /搜索执行 checkpoint 发生回退或终态被修改/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const checkpoint = guardStore.prospectExecutionCheckpoints.find(
          (item) => item.runId === firstRunId
        )!;
        checkpoint.lastErrorMessage = "试图修改已完成 checkpoint";
        checkpoint.version += 1;
        checkpoint.updatedAt = tick();
      },
      /搜索执行 checkpoint 发生回退或终态被修改/
    );
setStage("reject terminal lease and settled attempt mutation");
await expectRejectedMutation(
      guardStore,
      () => {
        const lease = guardStore.prospectExecutionLeases.find(
          (item) => item.runId === firstRunId
        )!;
        lease.releaseReason = "TAMPERED_RELEASE_REASON";
        lease.version += 1;
      },
      /搜索执行租约终态不允许修改/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const attempt = guardStore.prospectExecutionAttempts.find(
          (item) =>
            item.runId === firstRunId && item.status === "succeeded"
        )!;
        const page = guardStore.prospectExecutionPages.find(
          (item) => item.attemptId === attempt.id
        )!;
        const replacementHash = "e".repeat(64);
        attempt.responseHash = replacementHash;
        attempt.usageJson = JSON.stringify({
          requestUnits: 99,
          resultUnits: 99
        });
        attempt.costAmount = 999;
        attempt.version += 1;
        page.payloadHash = replacementHash;
      },
      /搜索执行尝试状态迁移无效或终态被修改/
    );
setStage("reject throttle rollback duplicate lease and stale epoch");
await expectRejectedMutation(
      guardStore,
      () => {
        const throttle =
          guardStore.prospectExecutionThrottleBuckets[0]!;
        throttle.availableAt = new Date(
          Date.parse(throttle.availableAt) - 1_000
        ).toISOString();
        throttle.updatedAt = tick();
        throttle.version += 1;
      },
      /搜索执行限流桶 CAS 冲突或作用域被修改/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const lease = guardStore.prospectExecutionLeases.find(
          (item) => item.id === guardClaim.lease.id
        )!;
        const attempt = guardStore.prospectExecutionAttempts.find(
          (item) => item.leaseId === lease.id
        )!;
        const duplicateLease = structuredClone(lease);
        duplicateLease.id = `pexls_${randomUUID()}`;
        duplicateLease.fenceToken += 1;
        duplicateLease.claimTokenHmac = "f".repeat(64);
        duplicateLease.version = 1;
        const duplicateAttempt = structuredClone(attempt);
        duplicateAttempt.id = `pexat_${randomUUID()}`;
        duplicateAttempt.leaseId = duplicateLease.id;
        duplicateAttempt.version = 1;
        guardStore.prospectExecutionLeases.push(duplicateLease);
        guardStore.prospectExecutionAttempts.push(duplicateAttempt);
      },
      /同一搜索运行或任务存在冲突的活动租约/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const lease = guardStore.prospectExecutionLeases.find(
          (item) => item.id === guardClaim.lease.id
        )!;
        lease.runEpoch -= 1;
        lease.version += 1;
      },
      /同一搜索运行或任务存在冲突的活动租约/
    );
setStage("reject team owner queue bridge and history tampering");
await expectRejectedMutation(
      guardStore,
      () => {
        const checkpoint = guardStore.prospectExecutionCheckpoints.find(
          (item) => item.runId === guardRunId
        )!;
        checkpoint.teamId = "cross-team";
      },
      /搜索执行 checkpoint 引用、计数或作用域无效/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const checkpoint = guardStore.prospectExecutionCheckpoints.find(
          (item) => item.runId === guardRunId
        )!;
        const otherOwner = guardStore.users.find(
          (item) => item.id !== checkpoint.ownerId
        );
        assert.ok(otherOwner);
        checkpoint.ownerId = otherOwner.id;
      },
      /搜索执行 checkpoint 引用、计数或作用域无效/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const parent =
          guardStore.prospectRunQueueParentBindings.find(
            (item) => item.runId === guardRunId
          )!;
        parent.bindingHash = "0".repeat(64);
      },
      /父桥接绑定完整性校验失败/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const index = guardStore.prospectRunQueueChildBindings.findIndex(
          (item) => item.runId === guardRunId
        );
        guardStore.prospectRunQueueChildBindings.splice(index, 1);
      },
      /搜索执行 checkpoint 引用、计数或作用域无效/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const event = guardStore.prospectExecutionEvents.find(
          (item) => item.runId === firstRunId
        )!;
        event.detailHash = "0".repeat(64);
      },
      /搜索执行事件不可变历史被删除或修改/
    );
await expectRejectedMutation(
      guardStore,
      () => {
        const index = guardStore.prospectExecutionEvents.findIndex(
          (item) => item.runId === firstRunId
        );
        guardStore.prospectExecutionEvents.splice(index, 1);
      },
      /搜索执行事件不可变历史被删除或修改/
    );
setStage("verify SQL team and owner tamper transaction rollback");
const transactionConnection = await mysql.createConnection({
      ...connectionOptions(testUrl),
      database: databaseName
    });
try {
      const [kernelRows] =
        await transactionConnection.query<Array<RowDataPacket>>(
          `SELECT instance_id AS instanceId
           FROM search_execution_kernel_state
           WHERE id = 'search_execution_kernel_v1'`
        );
      const originalInstanceId = String(kernelRows[0]?.instanceId || "");
      const guardCheckpoint =
        guardStore.prospectExecutionCheckpoints.find(
          (item) => item.runId === guardRunId
        )!;
      const otherOwner = guardStore.users.find(
        (item) => item.id !== guardCheckpoint.ownerId
      );
      assert.ok(otherOwner);
      for (const [column, value] of [
        ["team_id", "cross-team"],
        ["owner_id", otherOwner.id]
      ] as const) {
        await transactionConnection.beginTransaction();
        try {
          await transactionConnection.query(
            `UPDATE search_execution_kernel_state
             SET instance_id = 'must-rollback'
             WHERE id = 'search_execution_kernel_v1'`
          );
          await assert.rejects(
            transactionConnection.query(
              `UPDATE prospect_execution_checkpoints
               SET ${column} = ? WHERE id = ?`,
              [value, guardCheckpoint.id]
            )
          );
        } finally {
          await transactionConnection.rollback();
        }
        const [rolledBackRows] =
          await transactionConnection.query<Array<RowDataPacket>>(
            `SELECT instance_id AS instanceId
             FROM search_execution_kernel_state
             WHERE id = 'search_execution_kernel_v1'`
          );
        assert.equal(
          String(rolledBackRows[0]?.instanceId || ""),
          originalInstanceId
        );
      }
    } finally {
      await transactionConnection.end();
    }
setStage("finish guard run and verify final cold reload");
const guardFinalProvider = new DeterministicFakeProspectProvider({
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
        cost: { kind: "actual", amount: 0.01, currency: "USD" }
      }]
    });
const guardStarted = await guardKernel.beginRequest({
      leaseId: guardClaim.lease.id,
      claimToken: guardClaim.claimToken,
      now: tick()
    });
assert.equal(guardStarted.ready, true);
if (!guardStarted.ready) throw new Error("guard request was deferred");
assert.equal(guardStarted.request.cursor, "guard-private-cursor");
const guardResponse = await guardFinalProvider.search(
      guardStarted.request
    );
if (guardResponse.step.kind !== "success") {
      throw new Error("guard final page must succeed");
    }
await guardKernel.completePage({
      leaseId: guardClaim.lease.id,
      claimToken: guardClaim.claimToken,
      result: guardResponse.step,
      responseHash: guardResponse.responseHash,
      now: tick()
    });
const verifiedStore = await createMysqlStore();
assert.equal(
      verifiedStore.prospectSearchRuns.find(
        (item) => item.id === guardRunId
      )?.status,
      "succeeded"
    );
assert.equal(
      verifiedStore.prospectExecutionPages.filter(
        (item) => item.runId === guardRunId
      ).length,
      2
    );
assert.equal(
      JSON.stringify({
        checkpoints: verifiedStore.prospectExecutionCheckpoints,
        attempts: verifiedStore.prospectExecutionAttempts,
        pages: verifiedStore.prospectExecutionPages,
        events: verifiedStore.prospectExecutionEvents
      }).includes("guard-private-cursor"),
      false
    );
setStage("persist prepared request and physical dispatch facts");
const dispatchOwner = verifiedStore.users.find(
      (item) => item.id === owner.id
    );
const dispatchStrategy = verifiedStore.prospectStrategies.find(
      (item) => item.id === strategy.id
    );
assert.ok(dispatchOwner);
assert.ok(dispatchStrategy);
await resetSourcePositionMemoryForScenario(verifiedStore);
const dispatchRunResult = await createProspectRun({
      store: verifiedStore,
      user: publicUser(dispatchOwner),
      strategyId: dispatchStrategy.id,
      ifMatch: prospectStrategyEtag(dispatchStrategy),
      idempotencyKey: `execution-mysql-dispatch-${randomUUID()}`,
      body: { reason: "验证准备账本与物理派发分离持久化" },
      requestId: "execution-mysql-dispatch-run"
    });
const dispatchRunId = dispatchRunResult.run.id;
const providerRequestIdempotencySecret =
      "mysql-provider-idempotency-secret-at-least-32-characters";
const providerRequestEnvelopeSecret =
      "mysql-provider-envelope-secret-at-least-32-characters";
const providerRawEnvelopeSecret =
      "mysql-provider-raw-envelope-secret-at-least-32-characters";
const providerRawIdentitySecret =
      "mysql-provider-raw-identity-secret-at-least-32-characters";
const providerRawPolicies = {
      gleif: {
        licensePolicy: "mysql-test-public-api",
        retentionPolicy: "mysql-test-30-days",
        retentionDays: 30
      }
    };
const mysqlRawPlaintextMarker =
      "MYSQL_RAW_PLAINTEXT_MUST_NOT_APPEAR";
const mysqlRawCompanyName =
      `${mysqlRawPlaintextMarker} Industrial Lighting GmbH`;
const mysqlRawSourceRecord = {
      providerRecordId: "mysql-raw-company-001",
      sourceUrl: "https://example.test/mysql-raw-company-001",
      fetchedAt: tick(),
      payload: {
        companyName: mysqlRawCompanyName,
        country: "DE",
        website: "https://mysql-raw-company-001.example.test"
      }
    };
const dispatchKernel = new ProspectExecutionKernel({
      store: verifiedStore,
      workerId: "mysql-dispatch-worker",
      allowedRunIds: [dispatchRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await dispatchKernel.start(tick());
const dispatchClaim = await dispatchKernel.claimNext(tick());
assert.ok(dispatchClaim);
const prepared = await dispatchKernel.prepareProviderRequest({
      leaseId: dispatchClaim.lease.id,
      claimToken: dispatchClaim.claimToken,
      now: tick()
    });
const preparedStore = await createMysqlStore();
const persistedPrepared =
      preparedStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      );
assert.equal(persistedPrepared?.status, "prepared");
assert.match(
      persistedPrepared?.encryptedRequestEnvelope || "",
      /^provider-request-v1\./
    );
assert.equal(
      (persistedPrepared?.encryptedRequestEnvelope || "")
        .includes("工业照明"),
      false
    );
await expectRejectedMutation(
      verifiedStore,
      () => {
        const ledger = verifiedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        )!;
        ledger.status = "dispatch_started";
        ledger.dispatchStartedAt = tick();
        ledger.dispatchConfirmedAt = ledger.dispatchStartedAt;
        ledger.externalRequestId = "must-not-exist-before-confirmation";
        ledger.dispatchConfirmationRef = `sha256:${"0".repeat(64)}`;
        ledger.updatedAt = ledger.dispatchStartedAt;
        ledger.version += 1;
      },
      /Provider 请求账本身份、哈希、时间或状态无效/
    );
let durableDispatchObserved = false;
let dispatchProvider!: MysqlInspectingFakeProspectProvider;
dispatchProvider = new MysqlInspectingFakeProspectProvider({
      gleif: [{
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
        responseSchemaVersion: PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
        sourceRecords: [mysqlRawSourceRecord, mysqlRawSourceRecord]
      }]
    }, async (request): Promise<void> => {
      const startedStore = await createMysqlStore();
      const startedLedger =
        startedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        );
      const startedDispatch =
        startedStore.prospectProviderRequestDispatches.find(
          (item) => item.ledgerId === prepared.ledger.id
        );
      const startedAttempt = startedStore.prospectExecutionAttempts.find(
        (item) => item.id === dispatchClaim.attempt.id
      );
      assert.equal(startedLedger?.status, "dispatch_started");
      assert.equal(startedDispatch?.status, "started");
      assert.equal(startedDispatch?.requestHash, request.requestHash);
      assert.equal(startedAttempt?.status, "request_started");
      assert.equal(dispatchProvider.listPhysicalCalls().length, 0);
      durableDispatchObserved = true;
    });
const dispatchResult =
      await dispatchKernel.dispatchPreparedProviderRequest(
        dispatchProvider,
        {
          leaseId: dispatchClaim.lease.id,
          claimToken: dispatchClaim.claimToken,
          ledgerId: prepared.ledger.id,
          now: tick()
        }
      );
assert.equal(dispatchResult.kind, "response_received");
assert.equal(durableDispatchObserved, true);
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
assert.equal(
      dispatchProvider.listPhysicalCalls()
        .filter((item) => item.providerExecuted).length,
      1
    );
const confirmedStore = await createMysqlStore();
const confirmedLedger =
      confirmedStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      );
const confirmedDispatch =
      confirmedStore.prospectProviderRequestDispatches.find(
        (item) => item.ledgerId === prepared.ledger.id
      );
assert.equal(confirmedLedger?.status, "response_received");
assert.equal(confirmedDispatch?.status, "response_received");
assert.ok(confirmedLedger?.externalRequestId);
assert.equal(
      confirmedLedger?.responseHash,
      dispatchResult.response.responseHash
    );
assert.equal(
      confirmedLedger?.rawResponseHash,
      dispatchResult.response.rawResponseHash
    );
assert.equal(
      confirmedLedger?.normalizedResultHash,
      dispatchResult.response.normalizedResultHash
    );
assert.equal(
      confirmedLedger?.responseAccountingEvidenceHash,
      dispatchResult.response.accountingEvidenceHash
    );
assert.equal(confirmedLedger?.httpStatus, 200);
assert.equal(confirmedLedger?.providerOutcomeCode, "SUCCESS");
assert.match(
      confirmedLedger?.encryptedResponseEnvelope || "",
      /^provider-response-v1\./
    );
assert.match(
      confirmedLedger?.responseEvidenceRef || "",
      /^sha256:[a-f0-9]{64}$/
    );
assert.equal(
      (confirmedLedger?.encryptedResponseEnvelope || "")
        .includes("requestUnits"),
      false
    );
assert.equal(
      confirmedStore.prospectExecutionLeases.find(
        (item) => item.id === dispatchClaim.lease.id
      )?.releaseReason,
      "RESPONSE_RECEIVED_PENDING_SETTLEMENT"
    );
assert.equal(
      confirmedStore.prospectExecutionAttempts.find(
        (item) => item.id === dispatchClaim.attempt.id
      )?.status,
      "request_started"
    );
assert.equal(
      confirmedStore.prospectExecutionPages.some(
        (item) => item.runId === dispatchRunId
      ),
      false
    );
assert.equal(
      confirmedStore.prospectProviderRequestAccountingEvidence.some(
        (item) => item.ledgerId === prepared.ledger.id
      ),
      false
    );
assert.deepEqual(
      confirmedStore.prospectProviderRequestEvents
        .filter((item) => item.ledgerId === prepared.ledger.id)
        .map((item) => [item.sequence, item.eventType]),
      [
        [1, "prepared"],
        [2, "dispatch_started"],
        [3, "dispatch_confirmed"],
        [4, "response_received"]
      ]
    );
const dispatchRecoveryKernel = new ProspectExecutionKernel({
      store: confirmedStore,
      workerId: "mysql-dispatch-recovery-worker",
      allowedRunIds: [dispatchRunId],
      claimSecret,
      cursorSecret,
      providerRequestIdempotencySecret,
      providerRequestEnvelopeSecret,
      providerRawEnvelopeSecret,
      providerRawIdentitySecret,
      providerRawPolicies
    });
await dispatchRecoveryKernel.start(tick());
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
const replayedResponse =
      await dispatchRecoveryKernel.dispatchPreparedProviderRequest(
        dispatchProvider,
        {
          leaseId: dispatchClaim.lease.id,
          claimToken: dispatchClaim.claimToken,
          ledgerId: prepared.ledger.id,
          now: tick()
        }
      );
assert.equal(replayedResponse.kind, "response_received");
assert.equal(dispatchProvider.listPhysicalCalls().length, 1);
const mutableConfirmedLedger =
      confirmedStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      )!;
const originalResponseEnvelope =
      mutableConfirmedLedger.encryptedResponseEnvelope;
mutableConfirmedLedger.encryptedResponseEnvelope =
      `${originalResponseEnvelope.slice(0, -1)}${
        originalResponseEnvelope.endsWith("A") ? "B" : "A"
      }`;
await assert.rejects(
      dispatchRecoveryKernel.dispatchPreparedProviderRequest(
        dispatchProvider,
        {
          leaseId: dispatchClaim.lease.id,
          claimToken: dispatchClaim.claimToken,
          ledgerId: prepared.ledger.id,
          now: tick()
        }
      ),
      (error: unknown) =>
        error instanceof ProspectExecutionKernelError
        && error.code === "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID"
    );
mutableConfirmedLedger.encryptedResponseEnvelope =
      originalResponseEnvelope;
await expectRejectedMutation(
      confirmedStore,
      () => {
        const ledger = confirmedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        )!;
        ledger.rawResponseHash = "0".repeat(64);
      },
      /Provider 请求账本身份、哈希、时间或状态无效/
    );
await expectRejectedMutation(
      confirmedStore,
      () => {
        const ledger = confirmedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        )!;
        ledger.httpStatus = 201;
      },
      /Provider 请求账本身份、哈希、时间或状态无效/
    );
await expectRejectedMutation(
      confirmedStore,
      () => {
        const ledger = confirmedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        )!;
        ledger.providerOutcomeCode = "TAMPERED";
      },
      /Provider 响应接收事件摘要无效/
    );
await expectRejectedMutation(
      confirmedStore,
      () => {
        const responseEvent =
          confirmedStore.prospectProviderRequestEvents.find(
            (item) =>
              item.ledgerId === prepared.ledger.id
              && item.eventType === "response_received"
          )!;
        responseEvent.detailHash = "0".repeat(64);
      },
      /Provider 响应接收事件摘要无效/
    );
await expectRejectedMutation(
      confirmedStore,
      () => {
        const ledger = confirmedStore.prospectProviderRequestLedgers.find(
          (item) => item.id === prepared.ledger.id
        )!;
        ledger.ownerId = confirmedStore.users.find(
          (item) => item.id !== ledger.ownerId
            && item.teamId === ledger.teamId
        )?.id || "cross-owner";
      },
      /Provider 请求账本身份、哈希、时间或状态无效/
    );
const recoveredDispatchStore = await createMysqlStore();
assert.equal(
      recoveredDispatchStore.prospectProviderRequestLedgers.find(
        (item) => item.id === prepared.ledger.id
      )?.status,
      "response_received"
    );
assert.equal(
      recoveredDispatchStore.prospectProviderRequestDispatches.find(
        (item) => item.ledgerId === prepared.ledger.id
      )?.status,
      "response_received"
    );
assert.equal(
      recoveredDispatchStore.prospectExecutionAttempts.find(
        (item) => item.id === dispatchClaim.attempt.id
      )?.status,
      "request_started"
    );
setStage("persist late response after outcome unknown recovery");
  // >>> return（交棒给后面的段）
  return { dispatchClaim, dispatchRunId, mysqlRawCompanyName, mysqlRawPlaintextMarker, prepared, providerRawEnvelopeSecret, providerRawIdentitySecret, providerRawPolicies, providerRequestEnvelopeSecret, providerRequestIdempotencySecret, recoveredDispatchStore };
  // <<< return
}
