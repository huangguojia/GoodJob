// organization-strong-identity-mysql-test 第 2/3 段：原 try 块第 901–1787 行，
// 203 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import type { RowDataPacket } from "mysql2/promise";
import {
  ORGANIZATION_STRONG_IDENTITY_CONTRACT,
  OrganizationStrongIdentityError,
  resolveOrganizationStrongIdentity
} from "../organization-strong-identity.js";
import {
  ensureOrganizationIdentitySchema,
  loadOrganizationIdentityState,
  resolveOrganizationStrongIdentityMysql
} from "../organization-strong-identity-mysql.js";
import { createMysqlStore } from "../mysql-store.js";
import { assertColdStartRejected, createRawFixture, databaseIdentityFactSnapshot, databaseTableSnapshot, identityFactTables, insertRawRecord, instrumentPool, isIdentityError, isInsertInto, lei, mysqlDuplicateError, namedDuplicateRacePool, persistedInput, registration, resolvePersisted, rewriteIdentifierNormalizedValue } from "./harness.js";
import { stage, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";
import { runPart1 } from "./part-01.js";

export async function runPart2(input: Awaited<ReturnType<typeof createSeeds>> & Awaited<ReturnType<typeof runPart1>>) {
  // >>> input（跨段变量注入）
  const bindingStructuralTables = input.bindingStructuralTables;
  const database = input.database;
  const databaseName = input.databaseName;
  const encryptedName = input.encryptedName;
  const organizationRows = input.organizationRows;
  const pool = input.pool;
  const tamperOrganizationId = input.tamperOrganizationId;
  // <<< input
const organizationRowMac = String(organizationRows[0]?.rowMac || "");
await database.query(
      "UPDATE organizations SET legal_name_encrypted = ? WHERE id = ?",
      [`${encryptedName}A`, tamperOrganizationId]
    );
await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
await database.query(
      `UPDATE organizations
       SET legal_name_encrypted = ?,row_mac = ? WHERE id = ?`,
      [encryptedName, organizationRowMac, tamperOrganizationId]
    );
setStage("row mac tamper rejection");
await database.query(
      "UPDATE organizations SET row_mac = ? WHERE id = ?",
      ["f".repeat(64), tamperOrganizationId]
    );
await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
await database.query(
      "UPDATE organizations SET row_mac = ? WHERE id = ?",
      [organizationRowMac, tamperOrganizationId]
    );
setStage("relation tamper rejection");
const [relationRows] = await database.query<Array<RowDataPacket>>(
      `SELECT team_id AS teamId,owner_id AS ownerId,
         resolution_id AS resolutionId,ordinal,relation_role AS role,
         row_mac AS rowMac
       FROM organization_identity_resolution_identifiers
       ORDER BY resolution_id,ordinal LIMIT 1`
    );
const relation = relationRows[0]!;
const changedRole = relation.role === "accepted_new"
      ? "accepted_existing"
      : "accepted_new";
await database.query(
      `UPDATE organization_identity_resolution_identifiers
       SET relation_role = ?
       WHERE team_id = ? AND owner_id = ?
         AND resolution_id = ? AND ordinal = ?`,
      [
        changedRole,
        relation.teamId,
        relation.ownerId,
        relation.resolutionId,
        relation.ordinal
      ]
    );
await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
await database.query(
      `UPDATE organization_identity_resolution_identifiers
       SET relation_role = ?,row_mac = ?
       WHERE team_id = ? AND owner_id = ?
         AND resolution_id = ? AND ordinal = ?`,
      [
        relation.role,
        relation.rowMac,
        relation.teamId,
        relation.ownerId,
        relation.resolutionId,
        relation.ordinal
      ]
    );
setStage("event chain tamper rejection");
const [eventRows] = await database.query<Array<RowDataPacket>>(
      `SELECT id,event_hash AS eventHash,row_mac AS rowMac
       FROM organization_identity_events
       ORDER BY created_at,id LIMIT 1`
    );
const event = eventRows[0]!;
await database.query(
      "UPDATE organization_identity_events SET event_hash = ? WHERE id = ?",
      ["e".repeat(64), event.id]
    );
await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
await database.query(
      `UPDATE organization_identity_events
       SET event_hash = ?,row_mac = ? WHERE id = ?`,
      [event.eventHash, event.rowMac, event.id]
    );
setStage("two stale stores serialize same team identity");
const concurrentRawA = createRawFixture(
      "identity-concurrent-team",
      "owner-a"
    );
const concurrentRawB = createRawFixture(
      "identity-concurrent-team",
      "owner-b"
    );
await insertRawRecord(database, concurrentRawA);
await insertRawRecord(database, concurrentRawB);
const staleStoreA = await createMysqlStore();
const staleStoreB = await createMysqlStore();
const concurrentResults = await Promise.all([
      resolvePersisted(staleStoreA, concurrentRawA, [
        lei("213800D1EI4B9WTWWD28")
      ]),
      resolvePersisted(staleStoreB, concurrentRawB, [
        lei("213800D1EI4B9WTWWD28")
      ])
    ]);
assert.deepEqual(
      concurrentResults.map((item) => item.resolution.result).sort(),
      ["exact_match", "new_entity"]
    );
const concurrentColdStore = await createMysqlStore();
assert.equal(
      concurrentColdStore.organizations.filter(
        (item) => item.teamId === "identity-concurrent-team"
      ).length,
      1
    );
setStage("deadlock retry and retry ceiling");
const retryRaw = createRawFixture("identity-retry-team", "owner-a");
await insertRawRecord(database, retryRaw);
let retryFailures = 0;
let retryInputMutated = false;
const retryInput = persistedInput(
      retryRaw,
      [registration("RETRY-100")]
    );
const retryPool = instrumentPool(pool, {
      connection: {
        beforeQuery(sql) {
          if (sql.startsWith("SET TRANSACTION") && retryFailures < 2) {
            retryFailures += 1;
            if (!retryInputMutated) {
              retryInput.claims[0]!.value = "RETRY-MUTATED-100";
              retryInput.claims[0]!.normalizedValue =
                "RETRY-MUTATED-100";
              retryInputMutated = true;
            }
            throw Object.assign(new Error("forced deadlock"), {
              code: "ER_LOCK_DEADLOCK",
              errno: 1213
            });
          }
        }
      }
    });
const retryResult = await resolveOrganizationStrongIdentityMysql(
      retryPool,
      concurrentColdStore,
      retryInput
    );
assert.equal(retryFailures, 2);
assert.equal(retryInputMutated, true);
assert.equal(retryResult.resolution.result, "new_entity");
const retryState = await loadOrganizationIdentityState(
      pool,
      undefined,
      retryRaw.teamId
    );
assert.equal(
      retryState.organizationAcceptedIdentifiers[0]?.normalizedValue,
      "RETRY-100"
    );
const retryCeilingRaw = createRawFixture(
      "identity-retry-ceiling-team",
      "owner-a"
    );
await insertRawRecord(database, retryCeilingRaw);
let ceilingFailures = 0;
const ceilingPool = instrumentPool(pool, {
      connection: {
        beforeQuery(sql) {
          if (sql.startsWith("SET TRANSACTION")) {
            ceilingFailures += 1;
            throw Object.assign(new Error("forced lock timeout"), {
              code: "ER_LOCK_WAIT_TIMEOUT",
              errno: 1205
            });
          }
        }
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        ceilingPool,
        concurrentColdStore,
        persistedInput(retryCeilingRaw, [registration("RETRY-CEILING-100")])
      ),
      isIdentityError("IDENTITY_CONCURRENCY_RETRY_EXHAUSTED")
    );
assert.equal(ceilingFailures, 3);
setStage("decision closure stays team scoped and selection bound");
const closureRaw = createRawFixture(
      "identity-decision-closure-team",
      "owner-a"
    );
await insertRawRecord(database, closureRaw);
const decisionFactSelects = new Map<string, string[]>();
let decisionWriteCommitted = false;
const closurePool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          const normalizedSql = sql.replace(/\s+/g, " ").trim();
          if (!decisionWriteCommitted) {
            const table = identityFactTables.find((candidate) =>
              normalizedSql.startsWith(`SELECT * FROM ${candidate} `)
            );
            if (table) {
              decisionFactSelects.set(table, [
                ...(decisionFactSelects.get(table) || []),
                normalizedSql
              ]);
            }
          }
          return proceed();
        },
        async commit(proceed) {
          await proceed();
          decisionWriteCommitted = true;
        }
      }
    });
const closureResult = await resolveOrganizationStrongIdentityMysql(
      closurePool,
      concurrentColdStore,
      persistedInput(closureRaw, [registration("CLOSURE-100")])
    );
assert.equal(closureResult.resolution.result, "new_entity");
assert.deepEqual(
      [...decisionFactSelects.keys()].sort(),
      [...identityFactTables].sort()
    );
for (const queries of decisionFactSelects.values()) {
      assert.equal(
        queries.every((sql) =>
          sql.includes(" WHERE team_id = ? AND ")
        ),
        true
      );
    }
const namedDuplicateStore = await createMysqlStore();
setStage("named duplicate processing key replay");
const processingReplayRaw = createRawFixture(
      "identity-duplicate-processing-replay-team",
      "owner-a"
    );
await insertRawRecord(database, processingReplayRaw);
const processingReplayInput = persistedInput(
      processingReplayRaw,
      [registration("DUPLICATE-PROCESSING-REPLAY-100")]
    );
let processingReplayWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const processingReplayRace = namedDuplicateRacePool(pool, {
      table: "organization_identity_resolutions",
      key: "organization_identity_resolutions.uk_oi_resolution_processing",
      async afterRollback() {
        const winner = await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          processingReplayInput
        );
        assert.equal(winner.resolution.result, "new_entity");
        processingReplayWinnerSnapshot =
          await databaseIdentityFactSnapshot(database);
      }
    });
const processingReplayResult =
      await resolveOrganizationStrongIdentityMysql(
        processingReplayRace.pool,
        namedDuplicateStore,
        processingReplayInput
      );
assert.equal(processingReplayRace.state.duplicateInjected, true);
assert.equal(processingReplayRace.state.winnerCommitted, true);
assert.equal(processingReplayResult.idempotent, true);
assert.ok(processingReplayWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      processingReplayWinnerSnapshot
    );
setStage("named duplicate processing key changed claim conflict");
const processingConflictRaw = createRawFixture(
      "identity-duplicate-processing-conflict-team",
      "owner-a"
    );
await insertRawRecord(database, processingConflictRaw);
const processingConflictWinnerInput = persistedInput(
      processingConflictRaw,
      [registration("DUPLICATE-PROCESSING-WINNER-100")]
    );
const processingConflictLoserInput = {
      ...processingConflictWinnerInput,
      claims: [registration("DUPLICATE-PROCESSING-LOSER-200")]
    };
let processingConflictWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const processingConflictRace = namedDuplicateRacePool(pool, {
      table: "organization_identity_resolutions",
      key: "uk_oi_resolution_processing",
      async afterRollback() {
        await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          processingConflictWinnerInput
        );
        processingConflictWinnerSnapshot =
          await databaseIdentityFactSnapshot(database);
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        processingConflictRace.pool,
        namedDuplicateStore,
        processingConflictLoserInput
      ),
      isIdentityError("IDENTITY_CLAIM_REPLAY_CONFLICT")
    );
assert.equal(processingConflictRace.state.duplicateInjected, true);
assert.equal(processingConflictRace.state.winnerCommitted, true);
assert.ok(processingConflictWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      processingConflictWinnerSnapshot
    );
setStage("named duplicate identifier exact match and owner isolation");
const identifierExactLoserRaw = createRawFixture(
      "identity-duplicate-identifier-exact-team",
      "owner-loser"
    );
const identifierExactWinnerRaw = createRawFixture(
      "identity-duplicate-identifier-exact-team",
      "owner-winner"
    );
await insertRawRecord(database, identifierExactLoserRaw);
await insertRawRecord(database, identifierExactWinnerRaw);
const identifierExactClaims = [
      registration("DUPLICATE-IDENTIFIER-EXACT-100")
    ];
const identifierExactLoserInput = persistedInput(
      identifierExactLoserRaw,
      identifierExactClaims
    );
const identifierExactWinnerInput = persistedInput(
      identifierExactWinnerRaw,
      identifierExactClaims
    );
let identifierExactWinnerOrganizationId = "";
const identifierExactRace = namedDuplicateRacePool(pool, {
      table: "organization_accepted_identifiers",
      key: "uk_oi_identifier_lookup",
      async afterRollback() {
        const winner = await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          identifierExactWinnerInput
        );
        identifierExactWinnerOrganizationId =
          winner.resolution.organizationId;
      }
    });
const identifierExactResult =
      await resolveOrganizationStrongIdentityMysql(
        identifierExactRace.pool,
        namedDuplicateStore,
        identifierExactLoserInput
      );
assert.equal(identifierExactRace.state.duplicateInjected, true);
assert.equal(identifierExactRace.state.winnerCommitted, true);
assert.equal(identifierExactResult.resolution.result, "exact_match");
assert.equal(
      identifierExactResult.resolution.organizationId,
      identifierExactWinnerOrganizationId
    );
assert.equal(identifierExactResult.createdOrganization, null);
assert.equal(identifierExactResult.createdIdentifiers.length, 0);
assert.ok(identifierExactResult.claims.every((item) =>
      item.ownerId === identifierExactLoserRaw.ownerId
    ));
assert.ok(identifierExactResult.events.every((item) =>
      item.ownerId === identifierExactLoserRaw.ownerId
    ));
assert.equal(
      identifierExactResult.binding?.ownerId,
      identifierExactLoserRaw.ownerId
    );
assert.equal(
      namedDuplicateStore.organizations.filter((item) =>
        item.teamId === identifierExactLoserRaw.teamId
      ).length,
      1
    );
assert.equal(
      namedDuplicateStore.organizationIdentityResolutions.filter(
        (item) => item.teamId === identifierExactLoserRaw.teamId
      ).length,
      2
    );
setStage("named duplicate identifier binding conflict");
const identifierBindingRaw = createRawFixture(
      "identity-duplicate-identifier-binding-team",
      "owner-binding"
    );
const identifierBindingTargetRaw = createRawFixture(
      "identity-duplicate-identifier-binding-team",
      "owner-target"
    );
const identifierBindingWinnerRaw = createRawFixture(
      "identity-duplicate-identifier-binding-team",
      "owner-winner"
    );
await insertRawRecord(database, identifierBindingRaw);
await insertRawRecord(database, identifierBindingTargetRaw);
await insertRawRecord(database, identifierBindingWinnerRaw);
const identifierBindingSeed = await resolvePersisted(
      namedDuplicateStore,
      identifierBindingRaw,
      [lei("529900T8BM49AURSDO55")]
    );
const identifierBindingTarget = await resolvePersisted(
      namedDuplicateStore,
      identifierBindingTargetRaw,
      [lei("213800D1EI4B9WTWWD28")]
    );
assert.notEqual(
      identifierBindingSeed.resolution.organizationId,
      identifierBindingTarget.resolution.organizationId
    );
const identifierBindingLoserInput = persistedInput(
      identifierBindingRaw,
      [registration("DUPLICATE-IDENTIFIER-BINDING-B-200")],
      { parserVersion: "identity-parser-v2" }
    );
const identifierBindingWinnerInput = persistedInput(
      identifierBindingWinnerRaw,
      [
        lei("213800D1EI4B9WTWWD28"),
        registration("DUPLICATE-IDENTIFIER-BINDING-B-200")
      ]
    );
let identifierBindingStructuralAfterWinner:
      Awaited<ReturnType<typeof databaseTableSnapshot>> | null = null;
const identifierBindingRace = namedDuplicateRacePool(pool, {
      table: "organization_accepted_identifiers",
      key: "organization_accepted_identifiers.uk_oi_identifier_lookup",
      async afterRollback() {
        const winner = await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          identifierBindingWinnerInput
        );
        assert.equal(winner.resolution.result, "exact_match");
        identifierBindingStructuralAfterWinner =
          await databaseTableSnapshot(database, bindingStructuralTables);
      }
    });
const identifierBindingConflict =
      await resolveOrganizationStrongIdentityMysql(
        identifierBindingRace.pool,
        namedDuplicateStore,
        identifierBindingLoserInput
      );
assert.equal(identifierBindingRace.state.duplicateInjected, true);
assert.equal(identifierBindingRace.state.winnerCommitted, true);
assert.equal(
      identifierBindingConflict.resolution.result,
      "conflict"
    );
assert.equal(
      identifierBindingConflict.conflict?.conflictType,
      "binding_conflict"
    );
assert.equal(identifierBindingConflict.binding, null);
assert.equal(identifierBindingConflict.createdIdentifiers.length, 0);
assert.ok(identifierBindingStructuralAfterWinner);
assert.deepEqual(
      await databaseTableSnapshot(database, bindingStructuralTables),
      identifierBindingStructuralAfterWinner
    );
setStage("named duplicate identifier hash collision");
const identifierCollisionLoserRaw = createRawFixture(
      "identity-duplicate-identifier-collision-team",
      "owner-loser"
    );
const identifierCollisionWinnerRaw = createRawFixture(
      "identity-duplicate-identifier-collision-team",
      "owner-winner"
    );
await insertRawRecord(database, identifierCollisionLoserRaw);
await insertRawRecord(database, identifierCollisionWinnerRaw);
const identifierCollisionClaims = [
      registration("DUPLICATE-IDENTIFIER-COLLISION-100")
    ];
const identifierCollisionLoserInput = persistedInput(
      identifierCollisionLoserRaw,
      identifierCollisionClaims
    );
const identifierCollisionWinnerInput = persistedInput(
      identifierCollisionWinnerRaw,
      identifierCollisionClaims
    );
let identifierCollisionWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const identifierCollisionRace = namedDuplicateRacePool(pool, {
      table: "organization_accepted_identifiers",
      key: "uk_oi_identifier_lookup",
      async afterRollback() {
        const winner = await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          identifierCollisionWinnerInput
        );
        assert.equal(winner.createdIdentifiers.length, 1);
        await rewriteIdentifierNormalizedValue(
          database,
          winner.createdIdentifiers[0]!.id,
          "DIFFERENT-FULL-VALUE"
        );
        identifierCollisionWinnerSnapshot =
          await databaseIdentityFactSnapshot(database);
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        identifierCollisionRace.pool,
        namedDuplicateStore,
        identifierCollisionLoserInput
      ),
      isIdentityError("IDENTITY_IDENTIFIER_HASH_COLLISION")
    );
assert.equal(identifierCollisionRace.state.duplicateInjected, true);
assert.equal(identifierCollisionRace.state.winnerCommitted, true);
assert.ok(identifierCollisionWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      identifierCollisionWinnerSnapshot
    );
setStage("named duplicate active binding reuse");
const bindingReuseSeedRaw = createRawFixture(
      "identity-duplicate-binding-reuse-team",
      "owner-seed"
    );
const bindingReuseRaw = createRawFixture(
      "identity-duplicate-binding-reuse-team",
      "owner-binding"
    );
await insertRawRecord(database, bindingReuseSeedRaw);
await insertRawRecord(database, bindingReuseRaw);
await resolvePersisted(
      namedDuplicateStore,
      bindingReuseSeedRaw,
      [registration("DUPLICATE-BINDING-REUSE-100")]
    );
const bindingReuseLoserInput = persistedInput(
      bindingReuseRaw,
      [registration("DUPLICATE-BINDING-REUSE-100")]
    );
const bindingReuseWinnerInput = persistedInput(
      bindingReuseRaw,
      [registration("DUPLICATE-BINDING-REUSE-100")],
      { parserVersion: "identity-parser-v2" }
    );
let bindingReuseWinnerBindingId = "";
let bindingReuseStructuralAfterWinner:
      Awaited<ReturnType<typeof databaseTableSnapshot>> | null = null;
const bindingReuseRace = namedDuplicateRacePool(pool, {
      table: "organization_source_bindings",
      key: `${databaseName}.organization_source_bindings`
        + ".uk_oi_binding_active_raw",
      async afterRollback() {
        const winner = await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          bindingReuseWinnerInput
        );
        bindingReuseWinnerBindingId = winner.binding?.id || "";
        bindingReuseStructuralAfterWinner =
          await databaseTableSnapshot(database, bindingStructuralTables);
      }
    });
const bindingReuseResult = await resolveOrganizationStrongIdentityMysql(
      bindingReuseRace.pool,
      namedDuplicateStore,
      bindingReuseLoserInput
    );
assert.equal(bindingReuseRace.state.duplicateInjected, true);
assert.equal(bindingReuseRace.state.winnerCommitted, true);
assert.equal(bindingReuseResult.resolution.result, "exact_match");
assert.equal(
      bindingReuseResult.resolution.bindingRelationRole,
      "reused_existing"
    );
assert.equal(bindingReuseResult.binding?.id, bindingReuseWinnerBindingId);
assert.ok(bindingReuseStructuralAfterWinner);
assert.deepEqual(
      await databaseTableSnapshot(database, bindingStructuralTables),
      bindingReuseStructuralAfterWinner
    );
setStage("named duplicate active binding conflict");
const bindingConflictSeedARaw = createRawFixture(
      "identity-duplicate-binding-conflict-team",
      "owner-seed-a"
    );
const bindingConflictSeedBRaw = createRawFixture(
      "identity-duplicate-binding-conflict-team",
      "owner-seed-b"
    );
const bindingConflictRaceRaw = createRawFixture(
      "identity-duplicate-binding-conflict-team",
      "owner-binding"
    );
await insertRawRecord(database, bindingConflictSeedARaw);
await insertRawRecord(database, bindingConflictSeedBRaw);
await insertRawRecord(database, bindingConflictRaceRaw);
await resolvePersisted(
      namedDuplicateStore,
      bindingConflictSeedARaw,
      [registration("DUPLICATE-BINDING-CONFLICT-A-100")]
    );
await resolvePersisted(
      namedDuplicateStore,
      bindingConflictSeedBRaw,
      [registration("DUPLICATE-BINDING-CONFLICT-B-200")]
    );
const bindingConflictLoserInput = persistedInput(
      bindingConflictRaceRaw,
      [registration("DUPLICATE-BINDING-CONFLICT-A-100")]
    );
const bindingConflictWinnerInput = persistedInput(
      bindingConflictRaceRaw,
      [registration("DUPLICATE-BINDING-CONFLICT-B-200")],
      { parserVersion: "identity-parser-v2" }
    );
let bindingConflictStructuralAfterWinner:
      Awaited<ReturnType<typeof databaseTableSnapshot>> | null = null;
const bindingConflictRace = namedDuplicateRacePool(pool, {
      table: "organization_source_bindings",
      key: "organization_source_bindings.uk_oi_binding_active_raw",
      async afterRollback() {
        await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          bindingConflictWinnerInput
        );
        bindingConflictStructuralAfterWinner =
          await databaseTableSnapshot(database, bindingStructuralTables);
      }
    });
const namedBindingConflict =
      await resolveOrganizationStrongIdentityMysql(
        bindingConflictRace.pool,
        namedDuplicateStore,
        bindingConflictLoserInput
      );
assert.equal(bindingConflictRace.state.duplicateInjected, true);
assert.equal(bindingConflictRace.state.winnerCommitted, true);
assert.equal(namedBindingConflict.resolution.result, "conflict");
assert.equal(
      namedBindingConflict.conflict?.conflictType,
      "binding_conflict"
    );
assert.equal(namedBindingConflict.binding, null);
assert.ok(bindingConflictStructuralAfterWinner);
assert.deepEqual(
      await databaseTableSnapshot(database, bindingStructuralTables),
      bindingConflictStructuralAfterWinner
    );
setStage("named duplicate fail closed matrix");
const failClosedCases = [
      {
        label: "claim ordinal",
        table: "organization_identity_claims",
        duplicate: mysqlDuplicateError(
          "organization_identity_claims.uk_oi_claim_resolution_ordinal"
        )
      },
      {
        label: "event ordinal",
        table: "organization_identity_events",
        duplicate: mysqlDuplicateError(
          "organization_identity_events.uk_oi_event_resolution_sequence"
        )
      },
      {
        label: "relation ordinal",
        table: "organization_identity_resolution_identifiers",
        duplicate: mysqlDuplicateError("PRIMARY")
      },
      {
        label: "primary",
        table: "organizations",
        duplicate: mysqlDuplicateError("PRIMARY")
      },
      {
        label: "unknown constraint",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_unknown")
      },
      {
        label: "malformed message",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          sqlMessage:
            "Duplicate entry 'sensitive-value' "
            + "for key 'uk_oi_resolution_processing"
        })
      },
      {
        label: "nonstandard message prefix",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          sqlMessage:
            "Synthetic duplicate 'sensitive-value' "
            + "for key 'uk_oi_resolution_processing'"
        })
      },
      {
        label: "plain object",
        table: "organization_identity_resolutions",
        duplicate: {
          code: "ER_DUP_ENTRY",
          errno: 1062,
          sqlState: "23000",
          sqlMessage:
            "Duplicate entry 'sensitive-value' "
            + "for key 'uk_oi_resolution_processing'"
        }
      },
      {
        label: "wrong case",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("UK_OI_RESOLUTION_PROCESSING")
      },
      {
        label: "table mismatch",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError(
          "organization_accepted_identifiers.uk_oi_identifier_lookup"
        )
      },
      {
        label: "control character",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          sqlMessage:
            "Duplicate entry 'sensitive-value'\n"
            + "for key 'uk_oi_resolution_processing'"
        })
      },
      {
        label: "missing sql state",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          sqlState: ""
        })
      },
      {
        label: "wrong errno",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          errno: 9999
        })
      },
      {
        label: "string errno",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          errno: "1062" as unknown as number
        })
      },
      {
        label: "wrong code",
        table: "organization_identity_resolutions",
        duplicate: mysqlDuplicateError("uk_oi_resolution_processing", {
          code: "ER_OTHER"
        })
      }
    ] as const;
for (const [index, item] of failClosedCases.entries()) {
      setStage(`named duplicate fail closed ${item.label}`);
      const raw = createRawFixture(
        `identity-duplicate-fail-closed-${index}`,
        "owner-a"
      );
      await insertRawRecord(database, raw);
      const before = await databaseIdentityFactSnapshot(database);
      let injected = false;
      const failClosedPool = instrumentPool(pool, {
        connection: {
          query(sql, proceed) {
            if (!injected && isInsertInto(sql, item.table)) {
              injected = true;
              throw item.duplicate;
            }
            return proceed();
          }
        }
      });
      await assert.rejects(
        resolveOrganizationStrongIdentityMysql(
          failClosedPool,
          namedDuplicateStore,
          persistedInput(raw, [
            registration(`DUPLICATE-FAIL-CLOSED-${index}`)
          ])
        ),
        (error: unknown) => {
          if (!(error instanceof OrganizationStrongIdentityError)
            || error.code !== "IDENTITY_DATA_INTEGRITY_VIOLATION") {
            return false;
          }
          assert.equal(error.message.includes("sensitive-value"), false);
          assert.equal(error.message.includes(item.table), false);
          assert.equal(error.message.includes("uk_oi_"), false);
          return true;
        }
      );
      assert.equal(injected, true);
      assert.deepEqual(
        await databaseIdentityFactSnapshot(database),
        before
      );
    }
setStage("named duplicate rollback failure destroys connection");
const rollbackFailureRaw = createRawFixture(
      "identity-duplicate-rollback-failure-team",
      "owner-a"
    );
await insertRawRecord(database, rollbackFailureRaw);
const rollbackFailureBefore =
      await databaseIdentityFactSnapshot(database);
let rollbackDuplicateInjected = false;
let rollbackConnectionDestroyed = false;
let rollbackConnectionReleased = false;
const rollbackFailurePool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!rollbackDuplicateInjected
            && isInsertInto(sql, "organization_identity_resolutions")) {
            rollbackDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_identity_resolutions"
              + ".uk_oi_resolution_processing"
            );
          }
          return proceed();
        },
        async rollback() {
          throw new Error("forced rollback outcome uncertainty");
        },
        destroy() {
          rollbackConnectionDestroyed = true;
          throw new Error("forced destroy failure");
        },
        release() {
          rollbackConnectionReleased = true;
        }
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        rollbackFailurePool,
        namedDuplicateStore,
        persistedInput(rollbackFailureRaw, [
          registration("DUPLICATE-ROLLBACK-FAILURE-100")
        ])
      ),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
assert.equal(rollbackDuplicateInjected, true);
assert.equal(rollbackConnectionDestroyed, true);
assert.equal(rollbackConnectionReleased, false);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      rollbackFailureBefore
    );
setStage("named duplicate recovery second duplicate fails closed");
  // >>> return（交棒给后面的段）
  return { concurrentColdStore, namedDuplicateStore };
  // <<< return
}
