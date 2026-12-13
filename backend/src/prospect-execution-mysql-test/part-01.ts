// prospect-execution-mysql-test 第 1/3 段：原 try 块第 2–852 行，
// 260 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mysql from "mysql2/promise";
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
import type { CrmStore } from "../store.js";
import { comparableExecutionStateSnapshot, connectionOptions, fullSnapshot, sqlString } from "./harness.js";
import { databaseCreated, grantedAccount, stage, setDatabaseCreated, setGrantedAccount, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";

export async function runPart1(seed: Awaited<ReturnType<typeof createSeeds>>) {
  // >>> input（跨段变量注入）
  const admin = seed.admin;
  const appUrl = seed.appUrl;
  const applicationUrl = seed.applicationUrl;
  const databaseName = seed.databaseName;
  const tick = seed.tick;
  // <<< input
await admin.query(
      `CREATE DATABASE \`${databaseName}\`
       CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
setDatabaseCreated(true);
const appProbe = await mysql.createConnection(connectionOptions(appUrl));
const [accountRows] = await appProbe.query<Array<RowDataPacket>>(
      "SELECT CURRENT_USER() AS account"
    );
await appProbe.end();
setGrantedAccount(String(accountRows[0]?.account || ""));
const separator = grantedAccount.lastIndexOf("@");
if (separator <= 0) {
      throw new Error("Cannot resolve MySQL application account");
    }
const accountUser = grantedAccount.slice(0, separator);
const accountHost = grantedAccount.slice(separator + 1);
await admin.query(
      `GRANT ALL PRIVILEGES ON \`${databaseName}\`.* TO ${
        sqlString(accountUser)
      }@${sqlString(accountHost)}`
    );
const testUrl = new URL(applicationUrl);
testUrl.pathname = `/${databaseName}`;
process.env.DATABASE_URL = testUrl.toString();
delete process.env.MYSQL_URL;
setStage("import deployment baseline schema");
const schemaConnection = await mysql.createConnection({
      ...connectionOptions(testUrl),
      database: databaseName,
      multipleStatements: true
    });
try {
      const schemaSql = await readFile(
        new URL("../../schema.mysql.sql", import.meta.url),
        "utf8"
      );
      await schemaConnection.query(schemaSql);
    } finally {
      await schemaConnection.end();
    }
const [executionTables] = await admin.query<Array<RowDataPacket>>(
      `SELECT table_name AS tableName
       FROM information_schema.tables
       WHERE table_schema = ?
         AND table_name IN (
           'search_execution_kernel_state',
           'prospect_execution_checkpoints',
           'prospect_execution_leases',
           'prospect_execution_attempts',
           'prospect_execution_pages',
           'prospect_execution_events',
           'prospect_execution_throttles',
           'prospect_strategy_source_positions',
           'prospect_source_raw_batches',
           'prospect_source_raw_records',
           'prospect_source_raw_hits'
         )
       ORDER BY table_name`,
      [databaseName]
    );
assert.deepEqual(
      executionTables.map((row) => String(row.tableName)),
      [
        "prospect_execution_attempts",
        "prospect_execution_checkpoints",
        "prospect_execution_events",
        "prospect_execution_leases",
        "prospect_execution_pages",
        "prospect_execution_throttles",
        "prospect_source_raw_batches",
        "prospect_source_raw_hits",
        "prospect_source_raw_records",
        "prospect_strategy_source_positions",
        "search_execution_kernel_state"
      ]
    );
setStage("create ready campaign and first run");
const setupStore = await createMysqlStore();
const owner = setupStore.users.find(
      (item) => item.id === "u_sales_shirley"
    );
assert.ok(owner);
const createdCampaign = await createProspectCampaign({
      store: setupStore,
      user: publicUser(owner),
      body: {
        name: "MySQL 搜索执行内核项目",
        snapshot: fullSnapshot
      },
      requestId: "execution-mysql-campaign-create"
    });
const strategy = setupStore.prospectStrategies.find(
      (item) => item.campaignId === createdCampaign.campaign.id
    );
assert.ok(strategy);
const updatedStrategy = await updateProspectStrategy({
      store: setupStore,
      user: publicUser(owner),
      strategyId: strategy.id,
      ifMatch: prospectStrategyEtag(strategy),
      body: {
        providerPlan: [{
          providerId: "gleif",
          priority: 20,
          pageLimit: 3,
          resultLimit: 20,
          budgetLimit: null,
          currency: ""
        }],
        reason: "冻结 MySQL 执行测试数据源计划"
      },
      requestId: "execution-mysql-strategy-update"
    });
const approvedStrategy = await approveProspectStrategy({
      store: setupStore,
      user: publicUser(owner),
      strategyId: strategy.id,
      ifMatch: prospectStrategyEtag(updatedStrategy.strategy),
      reason: "MySQL 搜索执行测试审批",
      requestId: "execution-mysql-strategy-approve"
    });
await activateProspectCampaign({
      store: setupStore,
      user: publicUser(owner),
      campaignId: createdCampaign.campaign.id,
      ifMatch: prospectCampaignEtag(createdCampaign.campaign),
      requestId: "execution-mysql-campaign-activate"
    });
const firstRunResult = await createProspectRun({
      store: setupStore,
      user: publicUser(owner),
      strategyId: strategy.id,
      ifMatch: prospectStrategyEtag(approvedStrategy.strategy),
      idempotencyKey: `execution-mysql-first-${randomUUID()}`,
      body: { reason: "验证执行事实持久化" },
      requestId: "execution-mysql-first-run"
    });
const firstRunId = firstRunResult.run.id;
setStage("persist encrypted cursor and pause");
const claimSecret = "mysql-execution-claim-secret-at-least-32-characters";
const cursorSecret =
      "mysql-execution-cursor-secret-at-least-32-characters";
const firstKernel = new ProspectExecutionKernel({
      store: setupStore,
      workerId: "mysql-worker-1",
      allowedRunIds: [firstRunId],
      claimSecret,
      cursorSecret
    });
setStage("start first execution kernel");
const firstKernelState = await firstKernel.start(tick());
assert.equal(firstKernelState.kernelEpoch, 1);
setStage("claim first execution lease");
const firstClaim = await firstKernel.claimNext(tick());
assert.ok(firstClaim);
setStage("begin first provider request");
const firstStarted = await firstKernel.beginRequest({
      leaseId: firstClaim.lease.id,
      claimToken: firstClaim.claimToken,
      now: tick()
    });
assert.equal(firstStarted.ready, true);
if (!firstStarted.ready) throw new Error("first request was deferred");
setStage("request pause during first provider request");
await firstKernel.requestPause(firstRunId, tick());
const firstProvider = new DeterministicFakeProspectProvider({
      gleif: [{
        kind: "success",
        acceptedCount: 2,
        rawCount: 3,
        invalidCount: 1,
        duplicateCount: 0,
        hasMore: true,
        cursor: "mysql-private-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 3 },
        cost: { kind: "estimated", amount: 0.01, currency: "USD" }
      }]
    });
const firstResponse = await firstProvider.search(firstStarted.request);
if (firstResponse.step.kind !== "success") {
      throw new Error("first page must succeed");
    }
setStage("settle first provider page while pausing");
const firstSettlement = await firstKernel.completePage({
      leaseId: firstClaim.lease.id,
      claimToken: firstClaim.claimToken,
      result: firstResponse.step,
      responseHash: firstResponse.responseHash,
      now: tick()
    });
assert.equal(firstSettlement.accepted, true);
assert.equal(firstSettlement.runStatus, "paused");
setStage("cold reload encrypted execution facts");
const pausedStore = await createMysqlStore();
const pausedRun = pausedStore.prospectSearchRuns.find(
      (item) => item.id === firstRunId
    );
assert.ok(pausedRun);
assert.equal(pausedRun.status, "paused");
const pausedCheckpoint = pausedStore.prospectExecutionCheckpoints.find(
      (item) => item.runId === firstRunId
    );
assert.ok(pausedCheckpoint);
assert.equal(pausedCheckpoint.checkpointNo, 2);
assert.equal(pausedCheckpoint.pageSequence, 1);
assert.equal(pausedCheckpoint.acceptedCount, 2);
assert.match(pausedCheckpoint.encryptedCursor, /^v1\./);
assert.match(pausedCheckpoint.cursorHash, /^[a-f0-9]{64}$/);
assert.equal(
      pausedCheckpoint.encryptedCursor.includes("mysql-private-cursor"),
      false
    );
const pausedSourcePosition =
      pausedStore.prospectStrategySourcePositions.find((item) =>
        item.sourceRunId === firstRunId
      );
assert.ok(pausedSourcePosition);
assert.equal(pausedSourcePosition.status, "continuable");
assert.equal(pausedSourcePosition.version, 1);
assert.match(pausedSourcePosition.encryptedCursor, /^v1\./);
assert.match(pausedSourcePosition.cursorHash, /^[a-f0-9]{64}$/);
assert.equal(
      pausedSourcePosition.encryptedCursor.includes(
        "mysql-private-cursor"
      ),
      false
    );
const [cursorRows] = await admin.query<Array<RowDataPacket>>(
      `SELECT encrypted_cursor, cursor_hash, 'checkpoint' AS cursor_type
       FROM \`${databaseName}\`.prospect_execution_checkpoints
       WHERE run_id = ?
       UNION ALL
       SELECT encrypted_cursor, cursor_hash, 'source_position' AS cursor_type
       FROM \`${databaseName}\`.prospect_strategy_source_positions
       WHERE source_run_id = ?`,
      [firstRunId, firstRunId]
    );
assert.equal(cursorRows.length, 2);
assert.equal(
      cursorRows.every((row) =>
        /^v1\./.test(String(row.encrypted_cursor))
        && /^[a-f0-9]{64}$/.test(String(row.cursor_hash))
      ),
      true
    );
assert.equal(
      JSON.stringify(cursorRows).includes("mysql-private-cursor"),
      false
    );
setStage("resume with epoch advancement and finish");
const resumedKernel = new ProspectExecutionKernel({
      store: pausedStore,
      workerId: "mysql-worker-2",
      allowedRunIds: [firstRunId],
      claimSecret,
      cursorSecret
    });
const resumedKernelState = await resumedKernel.start(tick());
assert.equal(resumedKernelState.kernelEpoch, 2);
const runBeforeResume = pausedStore.prospectSearchRuns.find(
      (item) => item.id === firstRunId
    );
assert.ok(runBeforeResume);
const previousRunEpoch = runBeforeResume.executionEpoch;
await resumedKernel.resume(firstRunId, tick());
const resumedRun = pausedStore.prospectSearchRuns.find(
      (item) => item.id === firstRunId
    );
const resumedCheckpoint = pausedStore.prospectExecutionCheckpoints.find(
      (item) => item.runId === firstRunId
    );
assert.ok(resumedRun);
assert.ok(resumedCheckpoint);
assert.equal(resumedRun.executionEpoch, previousRunEpoch + 1);
assert.equal(resumedCheckpoint.runEpoch, resumedRun.executionEpoch);
const resumedProvider = new DeterministicFakeProspectProvider({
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
        cost: { kind: "actual", amount: 0.02, currency: "USD" }
      }]
    });
const resumedResult = await resumedKernel.executeNext(
      resumedProvider,
      tick()
    );
assert.equal(resumedResult.kind, "success");
assert.equal(
      pausedStore.prospectSearchRuns.find((item) => item.id === firstRunId)?.status,
      "succeeded"
    );
setStage("verify costs usage hashes pages events and leases after reload");
const finishedStore = await createMysqlStore();
const finishedCheckpoint =
      finishedStore.prospectExecutionCheckpoints.find(
        (item) => item.runId === firstRunId
      );
assert.ok(finishedCheckpoint);
assert.equal(finishedCheckpoint.acceptedCount, 3);
assert.equal(finishedCheckpoint.rawCount, 4);
assert.equal(finishedCheckpoint.invalidCount, 1);
assert.equal(finishedCheckpoint.pageSequence, 2);
assert.equal(finishedCheckpoint.totalCallCount, 2);
assert.equal(finishedCheckpoint.completionReason, "PROVIDER_EXHAUSTED");
assert.equal(finishedCheckpoint.encryptedCursor, "");
const finishedSourcePosition =
      finishedStore.prospectStrategySourcePositions.find((item) =>
        item.id === pausedSourcePosition.id
      );
assert.ok(finishedSourcePosition);
assert.equal(finishedSourcePosition.status, "exhausted");
assert.equal(finishedSourcePosition.version, 2);
assert.equal(finishedSourcePosition.encryptedCursor, "");
assert.equal(finishedSourcePosition.cursorHash, "");
const finishedAttempts = finishedStore.prospectExecutionAttempts
      .filter((item) => item.runId === firstRunId)
      .sort((left, right) =>
        left.providerAttemptNo - right.providerAttemptNo
      );
assert.equal(finishedAttempts.length, 2);
assert.deepEqual(
      finishedAttempts.map((item) => item.status),
      ["succeeded", "succeeded"]
    );
assert.deepEqual(
      finishedAttempts.map((item) => item.costAmount),
      [0.01, 0.02]
    );
assert.deepEqual(
      finishedAttempts.map((item) => JSON.parse(item.usageJson)),
      [
        { requestUnits: 1, resultUnits: 3 },
        { requestUnits: 1, resultUnits: 1 }
      ]
    );
assert.equal(
      finishedAttempts.every((item) =>
        /^[a-f0-9]{64}$/.test(item.requestHash)
        && /^[a-f0-9]{64}$/.test(item.responseHash)
      ),
      true
    );
assert.equal(
      finishedStore.prospectExecutionPages.filter(
        (item) => item.runId === firstRunId
      ).length,
      2
    );
assert.equal(
      finishedStore.prospectExecutionLeases.filter(
        (item) => item.runId === firstRunId
      ).every((item) =>
        item.status === "released"
        && Boolean(item.releasedAt)
        && Boolean(item.releaseReason)
      ),
      true
    );
const firstRunEventTypes = finishedStore.prospectExecutionEvents
      .filter((item) => item.runId === firstRunId)
      .map((item) => item.eventType);
assert.equal(
      firstRunEventTypes.filter((item) => item === "page_accepted").length,
      2
    );
assert.equal(firstRunEventTypes.includes("pause_settled"), true);
assert.equal(firstRunEventTypes.includes("run_completed"), true);
const [secretScanRows] = await admin.query<Array<RowDataPacket>>(
      `SELECT
         (SELECT GROUP_CONCAT(encrypted_cursor SEPARATOR '')
          FROM \`${databaseName}\`.prospect_execution_checkpoints
          WHERE run_id = ?) AS cursors,
         (SELECT GROUP_CONCAT(encrypted_cursor SEPARATOR '')
          FROM \`${databaseName}\`.prospect_strategy_source_positions
          WHERE source_run_id = ?) AS sourcePositionCursors,
         (SELECT GROUP_CONCAT(COALESCE(usage_json, '') SEPARATOR '')
          FROM \`${databaseName}\`.prospect_execution_attempts
          WHERE run_id = ?) AS usageFacts,
         (SELECT GROUP_CONCAT(detail_hash SEPARATOR '')
          FROM \`${databaseName}\`.prospect_execution_events
          WHERE run_id = ?) AS eventFacts`,
      [firstRunId, firstRunId, firstRunId, firstRunId]
    );
assert.equal(
      JSON.stringify(secretScanRows).includes("mysql-private-cursor"),
      false
    );
setStage("cold-start lease recovery and fence advancement");
const finishedOwner = finishedStore.users.find(
      (item) => item.id === owner.id
    );
const finishedStrategy = finishedStore.prospectStrategies.find(
      (item) => item.id === strategy.id
    );
assert.ok(finishedOwner);
assert.ok(finishedStrategy);
const resetSourcePositionMemoryForScenario = async (
      store: CrmStore
    ) => {
      await admin.query(
        `DELETE FROM \`${databaseName}\`.prospect_strategy_source_positions`
      );
      store.prospectStrategySourcePositions.splice(
        0,
        store.prospectStrategySourcePositions.length
      );
    };
setStage("pause claimed work before provider request");
await resetSourcePositionMemoryForScenario(finishedStore);
const pauseBeforeRequestRunResult = await createProspectRun({
      store: finishedStore,
      user: publicUser(finishedOwner),
      strategyId: finishedStrategy.id,
      ifMatch: prospectStrategyEtag(finishedStrategy),
      idempotencyKey: `execution-mysql-pause-before-${randomUUID()}`,
      body: { reason: "验证请求前暂停不会调用 Provider" },
      requestId: "execution-mysql-pause-before-run"
    });
const pauseBeforeRequestRunId = pauseBeforeRequestRunResult.run.id;
const pauseBeforeRequestKernel = new ProspectExecutionKernel({
      store: finishedStore,
      workerId: "mysql-pause-before-worker",
      allowedRunIds: [pauseBeforeRequestRunId],
      claimSecret,
      cursorSecret
    });
await pauseBeforeRequestKernel.start(tick());
const pauseBeforeRequestClaim =
      await pauseBeforeRequestKernel.claimNext(tick());
assert.ok(pauseBeforeRequestClaim);
const pausedBeforeRequest = await pauseBeforeRequestKernel.requestPause(
      pauseBeforeRequestRunId,
      tick()
    );
assert.equal(pausedBeforeRequest.status, "paused");
const pauseBeforeRequestStore = await createMysqlStore();
const persistedPauseRun =
      pauseBeforeRequestStore.prospectSearchRuns.find(
        (item) => item.id === pauseBeforeRequestRunId
      );
const persistedPauseCheckpoint =
      pauseBeforeRequestStore.prospectExecutionCheckpoints.find(
        (item) => item.runId === pauseBeforeRequestRunId
      );
const persistedPauseLease =
      pauseBeforeRequestStore.prospectExecutionLeases.find(
        (item) => item.id === pauseBeforeRequestClaim.lease.id
      );
const persistedPauseAttempt =
      pauseBeforeRequestStore.prospectExecutionAttempts.find(
        (item) => item.leaseId === pauseBeforeRequestClaim.lease.id
      );
const persistedPauseShard =
      pauseBeforeRequestStore.prospectRunShards.find(
        (item) => item.runId === pauseBeforeRequestRunId
      );
assert.equal(persistedPauseRun?.status, "paused");
assert.equal(persistedPauseShard?.status, "paused");
assert.equal(persistedPauseCheckpoint?.totalCallCount, 0);
assert.equal(persistedPauseCheckpoint?.checkpointCallCount, 0);
assert.equal(persistedPauseLease?.status, "released");
assert.equal(
      persistedPauseLease?.releaseReason,
      "PAUSED_BEFORE_REQUEST"
    );
assert.equal(persistedPauseAttempt?.status, "failed");
assert.equal(
      persistedPauseAttempt?.errorCode,
      "PAUSED_BEFORE_REQUEST"
    );
const pauseCleanupKernel = new ProspectExecutionKernel({
      store: pauseBeforeRequestStore,
      workerId: "mysql-pause-cleanup-worker",
      allowedRunIds: [pauseBeforeRequestRunId],
      claimSecret,
      cursorSecret
    });
await pauseCleanupKernel.start(tick());
assert.equal(
      (
        await pauseCleanupKernel.requestCancel(
          pauseBeforeRequestRunId,
          tick()
        )
      ).status,
      "cancelled"
    );
setStage("cancel checkpoint before next provider request");
await resetSourcePositionMemoryForScenario(pauseBeforeRequestStore);
const cancelBeforeRequestRunResult = await createProspectRun({
      store: pauseBeforeRequestStore,
      user: publicUser(
        pauseBeforeRequestStore.users.find(
          (item) => item.id === owner.id
        )!
      ),
      strategyId: finishedStrategy.id,
      ifMatch: prospectStrategyEtag(
        pauseBeforeRequestStore.prospectStrategies.find(
          (item) => item.id === finishedStrategy.id
        )!
      ),
      idempotencyKey: `execution-mysql-cancel-before-${randomUUID()}`,
      body: { reason: "验证取消清理游标与重试检查点" },
      requestId: "execution-mysql-cancel-before-run"
    });
const cancelBeforeRequestRunId =
      cancelBeforeRequestRunResult.run.id;
const cancelBeforeRequestKernel = new ProspectExecutionKernel({
      store: pauseBeforeRequestStore,
      workerId: "mysql-cancel-before-worker",
      allowedRunIds: [cancelBeforeRequestRunId],
      claimSecret,
      cursorSecret
    });
await cancelBeforeRequestKernel.start(tick());
const checkpointProvider = new DeterministicFakeProspectProvider({
      gleif: [{
        kind: "success",
        acceptedCount: 1,
        rawCount: 1,
        invalidCount: 0,
        duplicateCount: 0,
        hasMore: true,
        cursor: "mysql-cancel-private-cursor",
        partial: false,
        usage: { requestUnits: 1, resultUnits: 1 },
        cost: { kind: "estimated", amount: 0, currency: "USD" }
      }]
    });
assert.equal(
      (
        await cancelBeforeRequestKernel.executeNext(
          checkpointProvider,
          tick()
        )
      ).kind,
      "success"
    );
const cancelClaim = await cancelBeforeRequestKernel.claimNext(tick());
assert.ok(cancelClaim);
const cancelledBeforeRequest =
      await cancelBeforeRequestKernel.requestCancel(
        cancelBeforeRequestRunId,
        tick()
      );
assert.equal(cancelledBeforeRequest.status, "cancelled");
const cancelledBeforeRequestStore = await createMysqlStore();
const persistedCancelledRun =
      cancelledBeforeRequestStore.prospectSearchRuns.find(
        (item) => item.id === cancelBeforeRequestRunId
      );
const persistedCancelledCheckpoint =
      cancelledBeforeRequestStore.prospectExecutionCheckpoints.find(
        (item) => item.runId === cancelBeforeRequestRunId
      );
const persistedCancelledLease =
      cancelledBeforeRequestStore.prospectExecutionLeases.find(
        (item) => item.id === cancelClaim.lease.id
      );
const persistedCancelledAttempt =
      cancelledBeforeRequestStore.prospectExecutionAttempts.find(
        (item) => item.leaseId === cancelClaim.lease.id
      );
assert.equal(persistedCancelledRun?.status, "cancelled");
assert.equal(persistedCancelledCheckpoint?.encryptedCursor, "");
assert.equal(persistedCancelledCheckpoint?.cursorHash, "");
assert.equal(persistedCancelledCheckpoint?.retryAfterAt, "");
assert.equal(
      persistedCancelledCheckpoint?.completionReason,
      "CANCELLED_BY_USER"
    );
assert.equal(
      persistedCancelledCheckpoint?.lastErrorCode,
      "CANCELLED_BY_USER"
    );
assert.equal(persistedCancelledLease?.status, "released");
assert.equal(
      persistedCancelledLease?.releaseReason,
      "CANCELLED_BEFORE_REQUEST"
    );
assert.equal(persistedCancelledAttempt?.status, "failed");
assert.equal(
      persistedCancelledAttempt?.errorCode,
      "CANCELLED_BEFORE_REQUEST"
    );
assert.equal(
      JSON.stringify({
        checkpoint: persistedCancelledCheckpoint,
        attempts:
          cancelledBeforeRequestStore.prospectExecutionAttempts.filter(
            (item) => item.runId === cancelBeforeRequestRunId
          )
      }).includes("mysql-cancel-private-cursor"),
      false
    );
setStage("rollback wrong cursor key before MySQL persistence");
const cursorRollbackOwner =
      cancelledBeforeRequestStore.users.find(
        (item) => item.id === owner.id
      );
const cursorRollbackStrategy =
      cancelledBeforeRequestStore.prospectStrategies.find(
        (item) => item.id === finishedStrategy.id
      );
assert.ok(cursorRollbackOwner);
assert.ok(cursorRollbackStrategy);
await resetSourcePositionMemoryForScenario(cancelledBeforeRequestStore);
const cursorRollbackRunResult = await createProspectRun({
      store: cancelledBeforeRequestStore,
      user: publicUser(cursorRollbackOwner),
      strategyId: cursorRollbackStrategy.id,
      ifMatch: prospectStrategyEtag(cursorRollbackStrategy),
      idempotencyKey: `execution-mysql-cursor-rollback-${randomUUID()}`,
      body: { reason: "验证游标解密失败的内存与数据库原子回滚" },
      requestId: "execution-mysql-cursor-rollback-run"
    });
const cursorRollbackRunId = cursorRollbackRunResult.run.id;
const cursorRollbackWriter = new ProspectExecutionKernel({
      store: cancelledBeforeRequestStore,
      workerId: "mysql-cursor-rollback-writer",
      allowedRunIds: [cursorRollbackRunId],
      claimSecret,
      cursorSecret
    });
await cursorRollbackWriter.start(tick());
const cursorRollbackProvider =
      new DeterministicFakeProspectProvider({
        gleif: [{
          kind: "success",
          acceptedCount: 1,
          rawCount: 1,
          invalidCount: 0,
          duplicateCount: 0,
          hasMore: true,
          cursor: "mysql-rollback-private-cursor",
          partial: false,
          usage: { requestUnits: 1, resultUnits: 1 },
          cost: { kind: "estimated", amount: 0, currency: "USD" }
        }]
      });
assert.equal(
      (
        await cursorRollbackWriter.executeNext(
          cursorRollbackProvider,
          tick()
        )
      ).kind,
      "success"
    );
const cursorRollbackReader = new ProspectExecutionKernel({
      store: cancelledBeforeRequestStore,
      workerId: "mysql-cursor-rollback-reader",
      allowedRunIds: [cursorRollbackRunId],
      claimSecret,
      cursorSecret: `${cursorSecret}-wrong`
    });
await cursorRollbackReader.start(tick());
const cursorRollbackClaim =
      await cursorRollbackReader.claimNext(tick());
assert.ok(cursorRollbackClaim);
const beforeCursorRollback =
      comparableExecutionStateSnapshot(cancelledBeforeRequestStore);
await assert.rejects(
      cursorRollbackReader.beginRequest({
        leaseId: cursorRollbackClaim.lease.id,
        claimToken: cursorRollbackClaim.claimToken,
        now: tick()
      }),
      /执行游标完整性校验失败/
    );
assert.deepEqual(
      comparableExecutionStateSnapshot(cancelledBeforeRequestStore),
      beforeCursorRollback
    );
const cursorRollbackColdStore = await createMysqlStore();
const cursorRollbackCheckpoint =
      cursorRollbackColdStore.prospectExecutionCheckpoints.find(
        (item) => item.runId === cursorRollbackRunId
      );
const cursorRollbackAttempt =
      cursorRollbackColdStore.prospectExecutionAttempts.find(
        (item) => item.leaseId === cursorRollbackClaim.lease.id
      );
const cursorRollbackLease =
      cursorRollbackColdStore.prospectExecutionLeases.find(
        (item) => item.id === cursorRollbackClaim.lease.id
      );
assert.equal(cursorRollbackCheckpoint?.totalCallCount, 1);
assert.equal(cursorRollbackCheckpoint?.checkpointCallCount, 0);
assert.equal(cursorRollbackAttempt?.status, "claimed");
assert.equal(cursorRollbackAttempt?.requestHash, "");
assert.equal(cursorRollbackLease?.status, "active");
assert.equal(cursorRollbackLease?.requestStartedAt, "");
await cursorRollbackReader.requestCancel(
      cursorRollbackRunId,
      tick()
    );
setStage("serialize concurrent claims in one MySQL kernel");
const concurrentClaimOwner =
      cancelledBeforeRequestStore.users.find(
        (item) => item.id === owner.id
      );
const concurrentClaimStrategy =
      cancelledBeforeRequestStore.prospectStrategies.find(
        (item) => item.id === finishedStrategy.id
      );
assert.ok(concurrentClaimOwner);
assert.ok(concurrentClaimStrategy);
await resetSourcePositionMemoryForScenario(cursorRollbackColdStore);
const concurrentClaimRunResult = await createProspectRun({
      store: cancelledBeforeRequestStore,
      user: publicUser(concurrentClaimOwner),
      strategyId: concurrentClaimStrategy.id,
      ifMatch: prospectStrategyEtag(concurrentClaimStrategy),
      idempotencyKey: `execution-mysql-concurrent-claim-${randomUUID()}`,
      body: { reason: "验证单实例内并发领取仅生成一个活动租约" },
      requestId: "execution-mysql-concurrent-claim-run"
    });
const concurrentClaimRunId = concurrentClaimRunResult.run.id;
const concurrentClaimKernel = new ProspectExecutionKernel({
      store: cancelledBeforeRequestStore,
      workerId: "mysql-concurrent-claim-worker",
      allowedRunIds: [concurrentClaimRunId],
      claimSecret,
      cursorSecret
    });
await concurrentClaimKernel.start(tick());
const concurrentClaimTimes = [tick(), tick()];
const concurrentClaims = await Promise.all(
      concurrentClaimTimes.map((claimAt) =>
        concurrentClaimKernel.claimNext(claimAt)
      )
    );
const acceptedConcurrentClaims =
      concurrentClaims.filter((item) => item !== null);
assert.equal(acceptedConcurrentClaims.length, 1);
assert.equal(
      concurrentClaims.filter((item) => item === null).length,
      1
    );
const acceptedConcurrentClaim = acceptedConcurrentClaims[0]!;
const concurrentClaimColdStore = await createMysqlStore();
assert.equal(
      concurrentClaimColdStore.prospectExecutionLeases.filter(
        (item) =>
          item.runId === concurrentClaimRunId
          && item.status === "active"
      ).length,
      1
    );
assert.equal(
      concurrentClaimColdStore.prospectExecutionAttempts.filter(
        (item) => item.runId === concurrentClaimRunId
      ).length,
      1
    );
assert.equal(
      concurrentClaimColdStore.prospectExecutionLeases.find(
        (item) => item.runId === concurrentClaimRunId
      )?.id,
      acceptedConcurrentClaim.lease.id
    );
await concurrentClaimKernel.requestCancel(
      concurrentClaimRunId,
      tick()
    );
await resetSourcePositionMemoryForScenario(concurrentClaimColdStore);
const recoveryRunResult = await createProspectRun({
      store: cancelledBeforeRequestStore,
      user: publicUser(
        cancelledBeforeRequestStore.users.find(
          (item) => item.id === owner.id
        )!
      ),
      strategyId: finishedStrategy.id,
      ifMatch: prospectStrategyEtag(
        cancelledBeforeRequestStore.prospectStrategies.find(
          (item) => item.id === finishedStrategy.id
        )!
      ),
      idempotencyKey: `execution-mysql-recovery-${randomUUID()}`,
      body: { reason: "验证冷启动租约回收" },
      requestId: "execution-mysql-recovery-run"
    });
const recoveryRunId = recoveryRunResult.run.id;
const recoveryClaimKernel = new ProspectExecutionKernel({
      store: cancelledBeforeRequestStore,
      workerId: "mysql-recovery-worker-1",
      allowedRunIds: [recoveryRunId],
      claimSecret,
      cursorSecret
    });
await recoveryClaimKernel.start(tick());
const abandonedClaim = await recoveryClaimKernel.claimNext(tick());
assert.ok(abandonedClaim);
const abandonedStore = await createMysqlStore();
assert.equal(
      abandonedStore.prospectExecutionLeases.find(
        (item) => item.id === abandonedClaim.lease.id
      )?.status,
      "active"
    );
const recoveryKernel = new ProspectExecutionKernel({
      store: abandonedStore,
      workerId: "mysql-recovery-worker-2",
      allowedRunIds: [recoveryRunId],
      claimSecret,
      cursorSecret
    });
await recoveryKernel.start(tick());
const recoveredLease = abandonedStore.prospectExecutionLeases.find(
      (item) => item.id === abandonedClaim.lease.id
    );
const recoveredAttempt = abandonedStore.prospectExecutionAttempts.find(
      (item) => item.leaseId === abandonedClaim.lease.id
    );
assert.equal(recoveredLease?.status, "expired");
assert.equal(
      recoveredLease?.releaseReason,
      "LEASE_RECOVERED_BEFORE_REQUEST"
    );
assert.equal(recoveredAttempt?.status, "failed");
assert.equal(recoveredAttempt?.retryable, true);
const reclaimed = await recoveryKernel.claimNext(tick());
assert.ok(reclaimed);
assert.equal(reclaimed.job.id, abandonedClaim.job.id);
  // >>> return（交棒给后面的段）
  return { abandonedStore, claimSecret, cursorSecret, firstRunId, owner, reclaimed, recoveryKernel, recoveryRunId, resetSourcePositionMemoryForScenario, strategy, testUrl };
  // <<< return
}
