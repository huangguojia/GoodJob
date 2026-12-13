// organization-strong-identity-mysql-test 第 3/3 段：原 try 块第 1788–2668 行，
// 223 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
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
import { createRawFixture, databaseIdentityFactSnapshot, databaseIdentitySnapshot, insertRawRecord, instrumentPool, isIdentityError, isInsertInto, mysqlDuplicateError, namedDuplicateRacePool, persistedInput, registration, snapshotBusinessArrays } from "./harness.js";
import { exitCode, stage, setExitCode, setStage } from "./harness.js";
import { runPart1 } from "./part-01.js";
import { runPart2 } from "./part-02.js";

export async function runPart3(input: Awaited<ReturnType<typeof runPart1>> & Awaited<ReturnType<typeof runPart2>>) {
  // >>> input（跨段变量注入）
  const businessBefore = input.businessBefore;
  const concurrentColdStore = input.concurrentColdStore;
  const database = input.database;
  const namedDuplicateStore = input.namedDuplicateStore;
  const pool = input.pool;
  const primaryStore = input.primaryStore;
  // <<< input
const secondDuplicateLoserRaw = createRawFixture(
      "identity-duplicate-second-team",
      "owner-loser"
    );
const secondDuplicateWinnerRaw = createRawFixture(
      "identity-duplicate-second-team",
      "owner-winner"
    );
await insertRawRecord(database, secondDuplicateLoserRaw);
await insertRawRecord(database, secondDuplicateWinnerRaw);
const secondDuplicateClaims = [
      registration("DUPLICATE-SECOND-100")
    ];
const secondDuplicateLoserInput = persistedInput(
      secondDuplicateLoserRaw,
      secondDuplicateClaims
    );
const secondDuplicateWinnerInput = persistedInput(
      secondDuplicateWinnerRaw,
      secondDuplicateClaims
    );
let firstDuplicateInjected = false;
let secondDuplicateInjected = false;
let secondDuplicateWinnerCommitted = false;
let secondDuplicateWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const secondDuplicatePool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!firstDuplicateInjected
            && isInsertInto(
              sql,
              "organization_accepted_identifiers"
            )) {
            firstDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_accepted_identifiers"
              + ".uk_oi_identifier_lookup"
            );
          }
          if (firstDuplicateInjected
            && secondDuplicateWinnerCommitted
            && !secondDuplicateInjected
            && isInsertInto(sql, "organization_identity_resolutions")) {
            secondDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_identity_resolutions"
              + ".uk_oi_resolution_processing"
            );
          }
          return proceed();
        },
        async rollback(proceed) {
          await proceed();
          if (firstDuplicateInjected && !secondDuplicateWinnerCommitted) {
            await resolveOrganizationStrongIdentityMysql(
              pool,
              namedDuplicateStore,
              secondDuplicateWinnerInput
            );
            secondDuplicateWinnerSnapshot =
              await databaseIdentityFactSnapshot(database);
            secondDuplicateWinnerCommitted = true;
          }
        }
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        secondDuplicatePool,
        namedDuplicateStore,
        secondDuplicateLoserInput
      ),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
assert.equal(firstDuplicateInjected, true);
assert.equal(secondDuplicateInjected, true);
assert.equal(secondDuplicateWinnerCommitted, true);
assert.ok(secondDuplicateWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      secondDuplicateWinnerSnapshot
    );
setStage("named duplicate recovery rollback failure destroys connection");
const recoveryRollbackLoserRaw = createRawFixture(
      "identity-duplicate-recovery-rollback-team",
      "owner-loser"
    );
const recoveryRollbackWinnerRaw = createRawFixture(
      "identity-duplicate-recovery-rollback-team",
      "owner-winner"
    );
await insertRawRecord(database, recoveryRollbackLoserRaw);
await insertRawRecord(database, recoveryRollbackWinnerRaw);
const recoveryRollbackClaims = [
      registration("DUPLICATE-RECOVERY-ROLLBACK-100")
    ];
const recoveryRollbackLoserInput = persistedInput(
      recoveryRollbackLoserRaw,
      recoveryRollbackClaims
    );
const recoveryRollbackWinnerInput = persistedInput(
      recoveryRollbackWinnerRaw,
      recoveryRollbackClaims
    );
let recoveryRollbackFirstDuplicate = false;
let recoveryRollbackSecondDuplicate = false;
let recoveryRollbackWinnerCommitted = false;
let recoveryRollbackCalls = 0;
let recoveryRollbackDestroyCalls = 0;
let recoveryRollbackReleaseCalls = 0;
let recoveryRollbackWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const recoveryRollbackPool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!recoveryRollbackFirstDuplicate
            && isInsertInto(
              sql,
              "organization_accepted_identifiers"
            )) {
            recoveryRollbackFirstDuplicate = true;
            throw mysqlDuplicateError(
              "organization_accepted_identifiers"
              + ".uk_oi_identifier_lookup"
            );
          }
          if (recoveryRollbackWinnerCommitted
            && !recoveryRollbackSecondDuplicate
            && isInsertInto(sql, "organization_identity_resolutions")) {
            recoveryRollbackSecondDuplicate = true;
            throw mysqlDuplicateError(
              "organization_identity_resolutions"
              + ".uk_oi_resolution_processing"
            );
          }
          return proceed();
        },
        async rollback(proceed) {
          recoveryRollbackCalls += 1;
          if (recoveryRollbackCalls === 1) {
            await proceed();
            await resolveOrganizationStrongIdentityMysql(
              pool,
              namedDuplicateStore,
              recoveryRollbackWinnerInput
            );
            recoveryRollbackWinnerSnapshot =
              await databaseIdentityFactSnapshot(database);
            recoveryRollbackWinnerCommitted = true;
            return;
          }
          throw new Error("forced recovery rollback failure");
        },
        destroy() {
          recoveryRollbackDestroyCalls += 1;
          throw new Error("forced recovery destroy failure");
        },
        release() {
          recoveryRollbackReleaseCalls += 1;
        }
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        recoveryRollbackPool,
        namedDuplicateStore,
        recoveryRollbackLoserInput
      ),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
assert.equal(recoveryRollbackFirstDuplicate, true);
assert.equal(recoveryRollbackSecondDuplicate, true);
assert.equal(recoveryRollbackWinnerCommitted, true);
assert.equal(recoveryRollbackCalls, 2);
assert.equal(recoveryRollbackDestroyCalls, 1);
assert.equal(recoveryRollbackReleaseCalls, 1);
assert.ok(recoveryRollbackWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      recoveryRollbackWinnerSnapshot
    );
setStage("named duplicate recovery database error is redacted");
const recoveryRedactionLoserRaw = createRawFixture(
      "identity-duplicate-recovery-redaction-team",
      "owner-loser"
    );
const recoveryRedactionWinnerRaw = createRawFixture(
      "identity-duplicate-recovery-redaction-team",
      "owner-winner"
    );
await insertRawRecord(database, recoveryRedactionLoserRaw);
await insertRawRecord(database, recoveryRedactionWinnerRaw);
const recoveryRedactionClaims = [
      registration("DUPLICATE-RECOVERY-REDACTION-100")
    ];
const recoveryRedactionLoserInput = persistedInput(
      recoveryRedactionLoserRaw,
      recoveryRedactionClaims
    );
const recoveryRedactionWinnerInput = persistedInput(
      recoveryRedactionWinnerRaw,
      recoveryRedactionClaims
    );
let recoveryRedactionDuplicateInjected = false;
let recoveryRedactionWinnerCommitted = false;
let recoveryRedactionDatabaseErrorInjected = false;
let recoveryRedactionWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const recoveryRedactionPool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!recoveryRedactionDuplicateInjected
            && isInsertInto(
              sql,
              "organization_accepted_identifiers"
            )) {
            recoveryRedactionDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_accepted_identifiers"
              + ".uk_oi_identifier_lookup"
            );
          }
          if (recoveryRedactionWinnerCommitted
            && !recoveryRedactionDatabaseErrorInjected
            && isInsertInto(sql, "organization_identity_resolutions")) {
            recoveryRedactionDatabaseErrorInjected = true;
            throw Object.assign(
              new Error("sensitive-value organization_identity_resolutions"),
              {
                code: "ER_BAD_FIELD_ERROR",
                errno: 1054,
                sql: "INSERT INTO secret_table VALUES ('sensitive-value')",
                sqlMessage:
                  "Unknown column 'private_column' in 'secret_table'"
              }
            );
          }
          return proceed();
        },
        async rollback(proceed) {
          await proceed();
          if (recoveryRedactionDuplicateInjected
            && !recoveryRedactionWinnerCommitted) {
            await resolveOrganizationStrongIdentityMysql(
              pool,
              namedDuplicateStore,
              recoveryRedactionWinnerInput
            );
            recoveryRedactionWinnerSnapshot =
              await databaseIdentityFactSnapshot(database);
            recoveryRedactionWinnerCommitted = true;
          }
        }
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        recoveryRedactionPool,
        namedDuplicateStore,
        recoveryRedactionLoserInput
      ),
      (error: unknown) => {
        if (!(error instanceof OrganizationStrongIdentityError)
          || error.code !== "IDENTITY_DATA_INTEGRITY_VIOLATION") {
          return false;
        }
        assert.equal(error.message.includes("sensitive-value"), false);
        assert.equal(
          error.message.includes("organization_identity_resolutions"),
          false
        );
        assert.equal(error.message.includes("secret_table"), false);
        assert.equal(error.message.includes("private_column"), false);
        return true;
      }
    );
assert.equal(recoveryRedactionDuplicateInjected, true);
assert.equal(recoveryRedactionWinnerCommitted, true);
assert.equal(recoveryRedactionDatabaseErrorInjected, true);
assert.ok(recoveryRedactionWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      recoveryRedactionWinnerSnapshot
    );
setStage("named duplicate recovery commit response loss converges");
const recoveryCommitLoserRaw = createRawFixture(
      "identity-duplicate-recovery-commit-team",
      "owner-loser"
    );
const recoveryCommitWinnerRaw = createRawFixture(
      "identity-duplicate-recovery-commit-team",
      "owner-winner"
    );
await insertRawRecord(database, recoveryCommitLoserRaw);
await insertRawRecord(database, recoveryCommitWinnerRaw);
const recoveryCommitClaims = [
      registration("DUPLICATE-RECOVERY-COMMIT-100")
    ];
const recoveryCommitLoserInput = persistedInput(
      recoveryCommitLoserRaw,
      recoveryCommitClaims
    );
const recoveryCommitWinnerInput = persistedInput(
      recoveryCommitWinnerRaw,
      recoveryCommitClaims
    );
let recoveryCommitDuplicateInjected = false;
let recoveryCommitWinnerCommitted = false;
let recoveryCommitResponseLost = false;
let recoveryCommitDestroyCalls = 0;
const recoveryCommitPool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!recoveryCommitDuplicateInjected
            && isInsertInto(
              sql,
              "organization_accepted_identifiers"
            )) {
            recoveryCommitDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_accepted_identifiers"
              + ".uk_oi_identifier_lookup"
            );
          }
          return proceed();
        },
        async rollback(proceed) {
          await proceed();
          if (recoveryCommitDuplicateInjected
            && !recoveryCommitWinnerCommitted) {
            await resolveOrganizationStrongIdentityMysql(
              pool,
              namedDuplicateStore,
              recoveryCommitWinnerInput
            );
            recoveryCommitWinnerCommitted = true;
          }
        },
        async commit(proceed) {
          await proceed();
          if (!recoveryCommitResponseLost) {
            recoveryCommitResponseLost = true;
            throw new Error("forced named duplicate recovery commit loss");
          }
        },
        destroy() {
          recoveryCommitDestroyCalls += 1;
        }
      }
    });
const recoveryCommitResult =
      await resolveOrganizationStrongIdentityMysql(
        recoveryCommitPool,
        namedDuplicateStore,
        recoveryCommitLoserInput
      );
assert.equal(
      recoveryCommitResult.resolution.result,
      "exact_match"
    );
assert.equal(recoveryCommitResult.idempotent, true);
assert.equal(recoveryCommitDuplicateInjected, true);
assert.equal(recoveryCommitWinnerCommitted, true);
assert.equal(recoveryCommitResponseLost, true);
assert.equal(recoveryCommitDestroyCalls, 1);
const recoveryCommitState = await loadOrganizationIdentityState(
      pool,
      undefined,
      recoveryCommitLoserRaw.teamId
    );
assert.equal(recoveryCommitState.organizations.length, 1);
assert.equal(recoveryCommitState.organizationIdentityResolutions.length, 2);
setStage("named duplicate recovery absent commit retries frozen command");
const recoveryAbsentLoserRaw = createRawFixture(
      "identity-duplicate-recovery-absent-team",
      "owner-loser"
    );
const recoveryAbsentWinnerRaw = createRawFixture(
      "identity-duplicate-recovery-absent-team",
      "owner-winner"
    );
await insertRawRecord(database, recoveryAbsentLoserRaw);
await insertRawRecord(database, recoveryAbsentWinnerRaw);
const recoveryAbsentClaims = [
      registration("DUPLICATE-RECOVERY-ABSENT-100")
    ];
const recoveryAbsentLoserInput = persistedInput(
      recoveryAbsentLoserRaw,
      recoveryAbsentClaims
    );
const recoveryAbsentWinnerInput = persistedInput(
      recoveryAbsentWinnerRaw,
      recoveryAbsentClaims
    );
let recoveryAbsentDuplicateInjected = false;
let recoveryAbsentWinnerCommitted = false;
let recoveryAbsentCommitFailed = false;
let recoveryAbsentCommitCalls = 0;
let recoveryAbsentDestroyCalls = 0;
const recoveryAbsentPool = instrumentPool(pool, {
      connection: {
        query(sql, proceed) {
          if (!recoveryAbsentDuplicateInjected
            && isInsertInto(
              sql,
              "organization_accepted_identifiers"
            )) {
            recoveryAbsentDuplicateInjected = true;
            throw mysqlDuplicateError(
              "organization_accepted_identifiers"
              + ".uk_oi_identifier_lookup"
            );
          }
          return proceed();
        },
        async rollback(proceed) {
          await proceed();
          if (recoveryAbsentDuplicateInjected
            && !recoveryAbsentWinnerCommitted) {
            await resolveOrganizationStrongIdentityMysql(
              pool,
              namedDuplicateStore,
              recoveryAbsentWinnerInput
            );
            recoveryAbsentWinnerCommitted = true;
          }
        },
        async commit(proceed) {
          recoveryAbsentCommitCalls += 1;
          if (!recoveryAbsentCommitFailed) {
            recoveryAbsentCommitFailed = true;
            recoveryAbsentLoserInput.claims[0]!.value =
              "DUPLICATE-RECOVERY-ABSENT-MUTATED-100";
            recoveryAbsentLoserInput.claims[0]!.normalizedValue =
              "DUPLICATE-RECOVERY-ABSENT-MUTATED-100";
            throw new Error(
              "forced named duplicate recovery commit before persistence"
            );
          }
          await proceed();
        },
        destroy() {
          recoveryAbsentDestroyCalls += 1;
        }
      }
    });
const recoveryAbsentResult =
      await resolveOrganizationStrongIdentityMysql(
        recoveryAbsentPool,
        namedDuplicateStore,
        recoveryAbsentLoserInput
      );
assert.equal(recoveryAbsentResult.resolution.result, "exact_match");
assert.equal(recoveryAbsentResult.idempotent, false);
assert.equal(recoveryAbsentDuplicateInjected, true);
assert.equal(recoveryAbsentWinnerCommitted, true);
assert.equal(recoveryAbsentCommitFailed, true);
assert.equal(recoveryAbsentCommitCalls >= 3, true);
assert.equal(recoveryAbsentDestroyCalls, 1);
const recoveryAbsentState = await loadOrganizationIdentityState(
      pool,
      undefined,
      recoveryAbsentLoserRaw.teamId
    );
assert.equal(recoveryAbsentState.organizations.length, 1);
assert.equal(
      recoveryAbsentState.organizationAcceptedIdentifiers[0]?.normalizedValue,
      "DUPLICATE-RECOVERY-ABSENT-100"
    );
assert.equal(
      recoveryAbsentState.organizationIdentityResolutions.length,
      2
    );
assert.equal(
      recoveryAbsentState.organizationIdentityResolutions.filter((item) =>
        item.rawRecordId === recoveryAbsentLoserRaw.record.id
      ).length,
      1
    );
setStage("named duplicate cross team non leakage");
const crossTeamDuplicateLoserRaw = createRawFixture(
      "identity-duplicate-isolated-loser-team",
      "owner-a"
    );
const crossTeamDuplicateWinnerRaw = createRawFixture(
      "identity-duplicate-isolated-winner-team",
      "owner-a"
    );
await insertRawRecord(database, crossTeamDuplicateLoserRaw);
await insertRawRecord(database, crossTeamDuplicateWinnerRaw);
const crossTeamDuplicateClaims = [
      registration("DUPLICATE-CROSS-TEAM-100")
    ];
const crossTeamDuplicateLoserInput = persistedInput(
      crossTeamDuplicateLoserRaw,
      crossTeamDuplicateClaims
    );
const crossTeamDuplicateWinnerInput = persistedInput(
      crossTeamDuplicateWinnerRaw,
      crossTeamDuplicateClaims
    );
let crossTeamDuplicateWinnerSnapshot:
      Awaited<ReturnType<typeof databaseIdentityFactSnapshot>> | null = null;
const crossTeamDuplicateRace = namedDuplicateRacePool(pool, {
      table: "organization_accepted_identifiers",
      key: "organization_accepted_identifiers.uk_oi_identifier_lookup",
      async afterRollback() {
        await resolveOrganizationStrongIdentityMysql(
          pool,
          namedDuplicateStore,
          crossTeamDuplicateWinnerInput
        );
        crossTeamDuplicateWinnerSnapshot =
          await databaseIdentityFactSnapshot(database);
      }
    });
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        crossTeamDuplicateRace.pool,
        namedDuplicateStore,
        crossTeamDuplicateLoserInput
      ),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
assert.equal(crossTeamDuplicateRace.state.duplicateInjected, true);
assert.equal(crossTeamDuplicateRace.state.winnerCommitted, true);
assert.ok(crossTeamDuplicateWinnerSnapshot);
assert.deepEqual(
      await databaseIdentityFactSnapshot(database),
      crossTeamDuplicateWinnerSnapshot
    );
assert.equal(
      namedDuplicateStore.organizations.some((item) =>
        item.teamId === crossTeamDuplicateLoserRaw.teamId
      ),
      false
    );
assert.equal(
      namedDuplicateStore.organizations.some((item) =>
        item.teamId === crossTeamDuplicateWinnerRaw.teamId
      ),
      true
    );
setStage("unknown commit before persistence retries frozen command");
const absentCommitRaw = createRawFixture(
      "identity-absent-commit-team",
      "owner-a"
    );
await insertRawRecord(database, absentCommitRaw);
const absentCommitInput = persistedInput(
      absentCommitRaw,
      [registration("ABSENT-COMMIT-100")]
    );
let absentCommitFaultInjected = false;
let absentCommitDestroyCalls = 0;
const absentCommitPool = instrumentPool(pool, {
      connection: {
        async commit(proceed) {
          if (!absentCommitFaultInjected) {
            absentCommitFaultInjected = true;
            absentCommitInput.claims[0]!.value =
              "ABSENT-COMMIT-MUTATED-100";
            absentCommitInput.claims[0]!.normalizedValue =
              "ABSENT-COMMIT-MUTATED-100";
            throw new Error("forced commit failure before persistence");
          }
          await proceed();
        },
        destroy() {
          absentCommitDestroyCalls += 1;
        }
      }
    });
const absentCommitResult =
      await resolveOrganizationStrongIdentityMysql(
        absentCommitPool,
        concurrentColdStore,
        absentCommitInput
      );
assert.equal(absentCommitFaultInjected, true);
assert.equal(absentCommitDestroyCalls, 1);
assert.equal(absentCommitResult.idempotent, false);
assert.equal(absentCommitResult.resolution.result, "new_entity");
const absentCommitState = await loadOrganizationIdentityState(
      pool,
      undefined,
      absentCommitRaw.teamId
    );
assert.equal(
      absentCommitState.organizationAcceptedIdentifiers[0]?.normalizedValue,
      "ABSENT-COMMIT-100"
    );
assert.equal(
      absentCommitState.organizationIdentityResolutions.length,
      1
    );
setStage("unknown commit after persistence recovers frozen command");
const unknownCommitRaw = createRawFixture(
      "identity-unknown-commit-team",
      "owner-a"
    );
await insertRawRecord(database, unknownCommitRaw);
const unknownCommitInput = persistedInput(
      unknownCommitRaw,
      [registration("UNKNOWN-COMMIT-100")]
    );
let commitFaultInjected = false;
let unknownCommitDestroyCalls = 0;
const unknownCommitPool = instrumentPool(pool, {
      connection: {
        async commit(proceed) {
          await proceed();
          if (!commitFaultInjected) {
            commitFaultInjected = true;
            unknownCommitInput.claims[0]!.value =
              "UNKNOWN-COMMIT-MUTATED-100";
            unknownCommitInput.claims[0]!.normalizedValue =
              "UNKNOWN-COMMIT-MUTATED-100";
            throw new Error("forced unknown commit outcome");
          }
        },
        destroy() {
          unknownCommitDestroyCalls += 1;
        }
      }
    });
const recovered = await resolveOrganizationStrongIdentityMysql(
      unknownCommitPool,
      concurrentColdStore,
      unknownCommitInput
    );
assert.equal(commitFaultInjected, true);
assert.equal(unknownCommitDestroyCalls, 1);
assert.equal(recovered.idempotent, true);
assert.equal(recovered.resolution.result, "new_entity");
const recoveredState = await loadOrganizationIdentityState(
      pool,
      undefined,
      unknownCommitRaw.teamId
    );
assert.equal(
      recoveredState.organizationAcceptedIdentifiers[0]?.normalizedValue,
      "UNKNOWN-COMMIT-100"
    );
setStage("guard version rejects stale cache refresh");
const cacheVersionRawA = createRawFixture(
      "identity-cache-version-team",
      "owner-a"
    );
const cacheVersionRawB = createRawFixture(
      "identity-cache-version-team",
      "owner-b"
    );
await insertRawRecord(database, cacheVersionRawA);
await insertRawRecord(database, cacheVersionRawB);
const cacheVersionStore = await createMysqlStore();
let cacheCommitOrdinal = 0;
let newerRefreshCompleted = false;
const cacheVersionPool = instrumentPool(pool, {
      connection: {
        async commit(proceed) {
          cacheCommitOrdinal += 1;
          await proceed();
          if (cacheCommitOrdinal === 2) {
            const newer = await resolveOrganizationStrongIdentityMysql(
              pool,
              cacheVersionStore,
              persistedInput(
                cacheVersionRawB,
                [registration("CACHE-VERSION-B-100")]
              )
            );
            assert.equal(newer.resolution.result, "new_entity");
            newerRefreshCompleted = true;
          }
        }
      }
    });
const older = await resolveOrganizationStrongIdentityMysql(
      cacheVersionPool,
      cacheVersionStore,
      persistedInput(
        cacheVersionRawA,
        [registration("CACHE-VERSION-A-100")]
      )
    );
assert.equal(older.resolution.result, "new_entity");
assert.equal(newerRefreshCompleted, true);
assert.equal(
      cacheVersionStore.organizations.filter(
        (item) => item.teamId === cacheVersionRawA.teamId
      ).length,
      2
    );
assert.equal(
      cacheVersionStore.organizationIdentityResolutions.filter(
        (item) => item.teamId === cacheVersionRawA.teamId
      ).length,
      2
    );
setStage("cache refresh transient failure retries before success");
const refreshRaw = createRawFixture(
      "identity-refresh-failure-team",
      "owner-a"
    );
await insertRawRecord(database, refreshRaw);
let committed = false;
let refreshFaultInjected = false;
const refreshFailurePool = instrumentPool(pool, {
      connection: {
        beforeQuery(sql) {
          if (committed
            && !refreshFaultInjected
            && sql.includes("prospect_source_raw_records")) {
            refreshFaultInjected = true;
            throw new Error("forced cache refresh failure");
          }
        },
        async commit(proceed) {
          await proceed();
          committed = true;
        }
      }
    });
const refreshResult = await resolveOrganizationStrongIdentityMysql(
      refreshFailurePool,
      concurrentColdStore,
      persistedInput(refreshRaw, [registration("REFRESH-100")])
    );
assert.equal(refreshResult.resolution.result, "new_entity");
assert.equal(refreshFaultInjected, true);
assert.equal(
      concurrentColdStore.organizations.some(
        (item) => item.teamId === refreshRaw.teamId
      ),
      true
    );
assert.equal(
      concurrentColdStore.organizationIdentityResolutions.filter(
        (item) => item.teamId === refreshRaw.teamId
      ).length,
      1
    );
setStage("cache unavailable preserves snapshot and idempotent retry");
const persistentRefreshStore = await createMysqlStore();
const persistentRefreshRawA = createRawFixture(
      "identity-refresh-persistent-team",
      "owner-a"
    );
const persistentRefreshRawB = createRawFixture(
      "identity-refresh-persistent-team",
      "owner-b"
    );
await insertRawRecord(database, persistentRefreshRawA);
await insertRawRecord(database, persistentRefreshRawB);
await resolveOrganizationStrongIdentityMysql(
      pool,
      persistentRefreshStore,
      persistedInput(
        persistentRefreshRawA,
        [registration("REFRESH-PERSISTENT-100")]
      )
    );
assert.equal(
      persistentRefreshStore.organizations.filter(
        (item) => item.teamId === persistentRefreshRawA.teamId
      ).length,
      1
    );
let persistentRefreshCommitted = false;
let persistentRefreshFailures = 0;
const persistentRefreshPool = instrumentPool(pool, {
      connection: {
        beforeQuery(sql) {
          if (persistentRefreshCommitted
            && sql.includes("prospect_source_raw_records")) {
            persistentRefreshFailures += 1;
            throw new Error("forced persistent cache refresh failure");
          }
        },
        async commit(proceed) {
          await proceed();
          persistentRefreshCommitted = true;
        }
      }
    });
const persistentRefreshInput = persistedInput(
      persistentRefreshRawB,
      [registration("REFRESH-PERSISTENT-200")]
    );
await assert.rejects(
      resolveOrganizationStrongIdentityMysql(
        persistentRefreshPool,
        persistentRefreshStore,
        persistentRefreshInput
      ),
      isIdentityError("IDENTITY_CACHE_UNAVAILABLE")
    );
assert.equal(persistentRefreshFailures, 2);
assert.equal(
      persistentRefreshStore.organizations.filter(
        (item) => item.teamId === persistentRefreshRawA.teamId
      ).length,
      1
    );
const persistentDatabaseState = await loadOrganizationIdentityState(
      pool,
      undefined,
      persistentRefreshRawA.teamId
    );
assert.equal(persistentDatabaseState.organizations.length, 2);
assert.deepEqual(
      new Set(
        persistentDatabaseState.organizationIdentityClaims.map(
          (item) => item.ownerId
        )
      ),
      new Set(["owner-a", "owner-b"])
    );
const persistentRefreshRetry =
      await resolveOrganizationStrongIdentityMysql(
        pool,
        persistentRefreshStore,
        persistentRefreshInput
      );
assert.equal(persistentRefreshRetry.idempotent, true);
assert.equal(
      persistentRefreshStore.organizations.filter(
        (item) => item.teamId === persistentRefreshRawA.teamId
      ).length,
      2
    );
assert.equal(
      (await loadOrganizationIdentityState(
        pool,
        undefined,
        persistentRefreshRawA.teamId
      )).organizations.length,
      2
    );
setStage("persistAll identity zero write");
const identityBeforePersist = await databaseIdentitySnapshot(database);
const persistStore = await createMysqlStore();
persistStore.organizations.splice(0);
persistStore.organizationIdentityClaims.splice(0);
persistStore.organizationAcceptedIdentifiers.splice(0);
persistStore.organizationIdentityResolutions.splice(0);
persistStore.organizationSourceBindings.splice(0);
persistStore.organizationIdentityConflicts.splice(0);
persistStore.organizationIdentityEvents.splice(0);
await persistStore.persist();
assert.deepEqual(
      await databaseIdentitySnapshot(database),
      identityBeforePersist
    );
setStage("business arrays remain unchanged");
assert.deepEqual(
      snapshotBusinessArrays(primaryStore),
      businessBefore
    );
await database.end();
await pool.end();
console.log(
      "Organization Identity MySQL schema, persistence, isolation, "
      + "replay, conflict, tamper, retry and cache tests passed"
    );
setExitCode(0);
}
