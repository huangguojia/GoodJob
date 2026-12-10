// organization-strong-identity-mysql-test 第 1/3 段：原 try 块第 2–900 行，
// 239 条语句搬自 r100（顺序不变）。跨段变量通过「上一段 return、
// 本段从入参取」传递，类型由 Awaited<ReturnType<typeof runPartN>> 自动带过来。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import mysql from "mysql2/promise";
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
import {
  ensureProspectCoverageSchema
} from "../prospect-coverage-memory-mysql.js";
import { createMysqlStore } from "../mysql-store.js";
import { assertColdStartRejected, assertSchemaMutationRejected, authorityProfile, connectionOptions, createRawFixture, databaseIdentitySnapshot, databaseTableSnapshot, dropIdentitySchema, identityFactCount, identityTables, insertRawRecord, instrumentPool, isIdentityError, legalName, lei, masterSecret, officialDomain, persistedInput, rawEnvelopeSecret, registration, resolvePersisted, snapshotBusinessArrays, snapshotTeamIdentity, sqlString } from "./harness.js";
import { databaseCreated, grantedAccount, stage, setDatabaseCreated, setGrantedAccount, setStage } from "./harness.js";
import { createSeeds } from "./seeds.js";

export async function runPart1(seed: Awaited<ReturnType<typeof createSeeds>>) {
  // >>> input（跨段变量注入）
  const admin = seed.admin;
  const appUrl = seed.appUrl;
  const applicationUrl = seed.applicationUrl;
  const databaseName = seed.databaseName;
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
delete process.env.ORGANIZATION_IDENTITY_MASTER_SECRET;
delete process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET;
setStage("import deployment schema");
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
const database = await mysql.createConnection({
      ...connectionOptions(testUrl),
      database: databaseName
    });
const pool = mysql.createPool({
      uri: testUrl.toString(),
      connectionLimit: 4
    });
setStage("validate deployment schema");
await ensureOrganizationIdentitySchema(pool);
const [tableRows] = await database.query<Array<RowDataPacket>>(
      `SELECT table_name AS tableName
       FROM information_schema.tables
       WHERE table_schema = ?
         AND table_name IN (${identityTables.map(() => "?").join(",")})
       ORDER BY table_name`,
      [databaseName, ...identityTables]
    );
assert.deepEqual(
      tableRows.map((row) => String(row.tableName)),
      [...identityTables].sort()
    );
const expectedUniqueIndexes = new Map<string, string>([
      ["organizations:uk_oi_organization_team_id", "team_id,id"],
      [
        "organization_identity_resolutions:uk_oi_resolution_processing",
        "team_id,owner_id,processing_key_hash"
      ],
      [
        "organization_identity_claims:uk_oi_claim_resolution_ordinal",
        "team_id,owner_id,resolution_id,ordinal"
      ],
      [
        "organization_accepted_identifiers:uk_oi_identifier_lookup",
        "team_id,kind,scheme,jurisdiction,normalized_value_hash"
      ],
      [
        "organization_source_bindings:uk_oi_binding_active_raw",
        "team_id,owner_id,raw_record_id,status"
      ],
      [
        "organization_identity_events:uk_oi_event_resolution_sequence",
        "team_id,owner_id,resolution_id,sequence_no"
      ]
    ]);
const [indexRows] = await database.query<Array<RowDataPacket>>(
      `SELECT table_name AS tableName,index_name AS indexName,
         GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columnsList,
         MAX(non_unique) AS nonUnique
       FROM information_schema.statistics
       WHERE table_schema = ?
         AND table_name IN (${identityTables.map(() => "?").join(",")})
       GROUP BY table_name,index_name`,
      [databaseName, ...identityTables]
    );
for (const [key, columns] of expectedUniqueIndexes) {
      const [table, index] = key.split(":");
      const row = indexRows.find((item) =>
        item.tableName === table && item.indexName === index
      );
      assert.ok(row, `Missing identity index ${index}`);
      assert.equal(Number(row.nonUnique), 0);
      assert.equal(String(row.columnsList), columns);
    }
const expectedForeignKeys = [
      "fk_oi_resolution_raw",
      "fk_oi_claim_resolution",
      "fk_oi_claim_raw",
      "fk_oi_identifier_organization",
      "fk_oi_identifier_claim",
      "fk_oi_identifier_raw",
      "fk_oi_binding_organization",
      "fk_oi_binding_resolution",
      "fk_oi_binding_raw",
      "fk_oi_conflict_resolution",
      "fk_oi_conflict_raw",
      "fk_oi_event_resolution",
      "fk_oi_resolution_identifier_resolution",
      "fk_oi_resolution_identifier_identifier",
      "fk_oi_resolution_binding_resolution",
      "fk_oi_resolution_binding_binding",
      "fk_oi_conflict_organization_conflict",
      "fk_oi_conflict_organization_organization",
      "fk_oi_conflict_key_conflict"
    ];
const [foreignKeyRows] = await database.query<Array<RowDataPacket>>(
      `SELECT constraint_name AS constraintName,
         update_rule AS updateRule,delete_rule AS deleteRule
       FROM information_schema.referential_constraints
       WHERE constraint_schema = ?
         AND constraint_name IN (${
           expectedForeignKeys.map(() => "?").join(",")
         })`,
      [databaseName, ...expectedForeignKeys]
    );
assert.equal(foreignKeyRows.length, expectedForeignKeys.length);
assert.ok(foreignKeyRows.every((row) =>
      row.updateRule === "RESTRICT" && row.deleteRule === "RESTRICT"
    ));
const expectedChecks = [
      "chk_oi_metadata_singleton",
      "chk_oi_metadata_status",
      "chk_oi_team_guard_version",
      "chk_oi_organization_scope",
      "chk_oi_organization_status",
      "chk_oi_resolution_result",
      "chk_oi_resolution_events",
      "chk_oi_claim_ordinal",
      "chk_oi_identifier_status",
      "chk_oi_binding_status",
      "chk_oi_conflict_status",
      "chk_oi_event_sequence",
      "chk_oi_resolution_identifier_ordinal",
      "chk_oi_resolution_identifier_role",
      "chk_oi_resolution_binding_ordinal",
      "chk_oi_resolution_binding_role",
      "chk_oi_conflict_organization_ordinal",
      "chk_oi_conflict_organization_role",
      "chk_oi_conflict_key_ordinal",
      "chk_oi_conflict_key_type"
    ];
const [checkRows] = await database.query<Array<RowDataPacket>>(
      `SELECT constraint_name AS constraintName
       FROM information_schema.table_constraints
       WHERE constraint_schema = ?
         AND constraint_type = 'CHECK'
         AND constraint_name IN (${
           expectedChecks.map(() => "?").join(",")
         })`,
      [databaseName, ...expectedChecks]
    );
assert.deepEqual(
      checkRows.map((row) => String(row.constraintName)).sort(),
      expectedChecks.sort()
    );
const [guardDefinitionRows] =
      await database.query<Array<RowDataPacket>>(
        "SHOW CREATE TABLE organization_identity_team_guards"
      );
const guardDefinition = String(
      guardDefinitionRows[0]?.["Create Table"] || ""
    );
assert.ok(guardDefinition);
setStage("partial exact empty schema completes");
await dropIdentitySchema(database);
await database.query(guardDefinition);
const [partialEmptyBeforeRows] =
      await database.query<Array<RowDataPacket>>(
        "SHOW CREATE TABLE organization_identity_team_guards"
      );
const partialEmptyBefore = String(
      partialEmptyBeforeRows[0]?.["Create Table"] || ""
    );
await ensureOrganizationIdentitySchema(pool);
const [partialEmptyAfterRows] =
      await database.query<Array<RowDataPacket>>(
        "SHOW CREATE TABLE organization_identity_team_guards"
      );
assert.equal(
      String(partialEmptyAfterRows[0]?.["Create Table"] || ""),
      partialEmptyBefore
    );
const [completedPartialRows] =
      await database.query<Array<RowDataPacket>>(
        `SELECT table_name AS tableName
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_name IN (${
             identityTables.map(() => "?").join(",")
           })
         ORDER BY table_name`,
        [databaseName, ...identityTables]
      );
assert.deepEqual(
      completedPartialRows.map((row) => String(row.tableName)),
      [...identityTables].sort()
    );
const [completedGuardRows] =
      await database.query<Array<RowDataPacket>>(
        `SELECT COUNT(*) AS count
         FROM organization_identity_team_guards`
      );
assert.equal(Number(completedGuardRows[0]?.count || 0), 0);
setStage("partial exact schema with state rejects");
await dropIdentitySchema(database);
await database.query(guardDefinition);
await database.query(
      `INSERT INTO organization_identity_team_guards (
         team_id,guard_version,updated_at
       ) VALUES ('identity-partial-state',1,UTC_TIMESTAMP(3))`
    );
await assert.rejects(
      ensureOrganizationIdentitySchema(pool),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
const [rejectedPartialRows] =
      await database.query<Array<RowDataPacket>>(
        `SELECT table_name AS tableName
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_name IN (${
             identityTables.map(() => "?").join(",")
           })`,
        [databaseName, ...identityTables]
      );
assert.deepEqual(
      rejectedPartialRows.map((row) => String(row.tableName)),
      ["organization_identity_team_guards"]
    );
const [preservedGuardRows] =
      await database.query<Array<RowDataPacket>>(
        `SELECT team_id AS teamId,guard_version AS guardVersion
         FROM organization_identity_team_guards`
      );
assert.deepEqual(
      preservedGuardRows.map((row) => ({
        teamId: String(row.teamId),
        guardVersion: Number(row.guardVersion)
      })),
      [{ teamId: "identity-partial-state", guardVersion: 1 }]
    );
await database.query(
      `DELETE FROM organization_identity_team_guards
       WHERE team_id = 'identity-partial-state'`
    );
await ensureOrganizationIdentitySchema(pool);
setStage("partial schema rejects before creating missing tables");
await dropIdentitySchema(database);
await database.query(
      `ALTER TABLE prospect_source_raw_hits
       DROP FOREIGN KEY fk_ps_raw_hit_record`
    );
await database.query(
      `ALTER TABLE prospect_source_raw_records
       DROP INDEX uk_ps_raw_record_team_owner_id`
    );
await database.query(
      `CREATE TABLE organizations (
         id VARCHAR(91) PRIMARY KEY
       )`
    );
await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
const [partialTableRows] = await database.query<Array<RowDataPacket>>(
      `SELECT table_name AS tableName
       FROM information_schema.tables
       WHERE table_schema = ?
         AND table_name IN (${identityTables.map(() => "?").join(",")})`,
      [databaseName, ...identityTables]
    );
assert.deepEqual(
      partialTableRows.map((row) => String(row.tableName)),
      ["organizations"]
    );
const [rawOwnerIndexRows] = await database.query<Array<RowDataPacket>>(
      `SELECT column_name AS columnName,non_unique AS nonUnique
       FROM information_schema.statistics
       WHERE table_schema = ?
         AND table_name = 'prospect_source_raw_records'
         AND index_name = 'uk_ps_raw_record_team_owner_id'
       ORDER BY seq_in_index`,
      [databaseName]
    );
assert.deepEqual(
      rawOwnerIndexRows.map((row) => String(row.columnName)),
      ["team_id", "owner_id", "id"]
    );
assert.ok(rawOwnerIndexRows.every(
      (row) => Number(row.nonUnique) === 0
    ));
await database.query("DROP TABLE organizations");
await ensureOrganizationIdentitySchema(pool);
await ensureProspectCoverageSchema(pool);
setStage("raw record column drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE prospect_source_raw_records
           MODIFY provider_code VARCHAR(81) NOT NULL`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE prospect_source_raw_records
           MODIFY provider_code VARCHAR(80) NOT NULL`
        );
      }
    );
setStage("identity storage engine drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards ENGINE=MyISAM`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards ENGINE=InnoDB`
        );
      }
    );
setStage("identity column drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards
           MODIFY guard_version INT NOT NULL`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards
           MODIFY guard_version BIGINT NOT NULL`
        );
      }
    );
setStage("identity check drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards
           DROP CHECK chk_oi_team_guard_version`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_team_guards
           ADD CONSTRAINT chk_oi_team_guard_version
           CHECK (guard_version >= 1)`
        );
      }
    );
setStage("identity foreign key scope drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_claims
           DROP FOREIGN KEY fk_oi_claim_resolution`
        );
        await database.query(
          `ALTER TABLE organization_identity_claims
           ADD CONSTRAINT fk_oi_claim_resolution
           FOREIGN KEY (resolution_id)
           REFERENCES organization_identity_resolutions(id)
           ON UPDATE RESTRICT ON DELETE RESTRICT`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_claims
           DROP FOREIGN KEY fk_oi_claim_resolution`
        );
        await database.query(
          `ALTER TABLE organization_identity_claims
           DROP INDEX fk_oi_claim_resolution`
        );
        await database.query(
          `ALTER TABLE organization_identity_claims
           ADD CONSTRAINT fk_oi_claim_resolution
           FOREIGN KEY (team_id,owner_id,resolution_id)
           REFERENCES organization_identity_resolutions(team_id,owner_id,id)
           ON UPDATE RESTRICT ON DELETE RESTRICT`
        );
      }
    );
setStage("identity index order drift rejection");
await assertSchemaMutationRejected(
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_events
           DROP INDEX uk_oi_event_team_owner_id,
           ADD UNIQUE KEY uk_oi_event_team_owner_id(owner_id,team_id,id)`
        );
      },
      async () => {
        await database.query(
          `ALTER TABLE organization_identity_events
           DROP INDEX uk_oi_event_team_owner_id,
           ADD UNIQUE KEY uk_oi_event_team_owner_id(team_id,owner_id,id)`
        );
      }
    );
setStage("team guard without metadata rejection");
await database.query(
      `INSERT INTO organization_identity_team_guards (
         team_id,guard_version,updated_at
       ) VALUES ('identity-orphan-guard',1,UTC_TIMESTAMP(3))`
    );
try {
      await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
    } finally {
      await database.query(
        `DELETE FROM organization_identity_team_guards
         WHERE team_id = 'identity-orphan-guard'`
      );
    }
setStage("authority profile without metadata rejection");
await database.query(
      `INSERT INTO organization_identity_authority_profiles (
         profile_code,profile_version,canonical_json,profile_hash,
         profile_mac,created_at,row_mac
       ) VALUES (?,?,?,REPEAT('a',64),REPEAT('b',64),
         UTC_TIMESTAMP(3),REPEAT('c',64))`,
      ["identity-orphan-profile", "v1", "{}"]
    );
try {
      await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
    } finally {
      await database.query(
        `DELETE FROM organization_identity_authority_profiles
         WHERE profile_code = 'identity-orphan-profile'
           AND profile_version = 'v1'`
      );
    }
setStage("schema lock acquisition response loss destroys connection");
let acquisitionConnectionDestroyed = false;
let acquisitionConnectionReleased = false;
const acquisitionFailurePool = instrumentPool(pool, {
      connection: {
        async query(sql, proceed) {
          const result = await proceed();
          if (sql.startsWith("SELECT GET_LOCK")) {
            throw new Error("forced schema lock acquisition response loss");
          }
          return result;
        },
        destroy() {
          acquisitionConnectionDestroyed = true;
        },
        release() {
          acquisitionConnectionReleased = true;
        }
      }
    });
await assert.rejects(
      ensureOrganizationIdentitySchema(acquisitionFailurePool),
      /forced schema lock acquisition response loss/
    );
assert.equal(acquisitionConnectionDestroyed, true);
assert.equal(acquisitionConnectionReleased, false);
await ensureOrganizationIdentitySchema(pool);
setStage("schema lock release failure destroys connection");
let schemaConnectionDestroyed = false;
let schemaConnectionReleased = false;
const releaseFailurePool = instrumentPool(pool, {
      connection: {
        beforeQuery(sql) {
          if (sql.startsWith("SELECT RELEASE_LOCK")) {
            throw new Error("forced schema lock release failure");
          }
        },
        destroy() {
          schemaConnectionDestroyed = true;
        },
        release() {
          schemaConnectionReleased = true;
        }
      }
    });
await assert.rejects(
      ensureOrganizationIdentitySchema(releaseFailurePool),
      isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
    );
assert.equal(schemaConnectionDestroyed, true);
assert.equal(schemaConnectionReleased, false);
await ensureOrganizationIdentitySchema(pool);
for (const released of [0, null] as const) {
      setStage(`schema lock release result ${String(released)} destroys connection`);
      let uncertainConnectionDestroyed = false;
      let uncertainConnectionReleased = false;
      const uncertainReleasePool = instrumentPool(pool, {
        connection: {
          query(sql, proceed) {
            if (sql.startsWith("SELECT RELEASE_LOCK")) {
              return Promise.resolve([[{ released }], []]);
            }
            return proceed();
          },
          destroy() {
            uncertainConnectionDestroyed = true;
          },
          release() {
            uncertainConnectionReleased = true;
          }
        }
      });
      await assert.rejects(
        ensureOrganizationIdentitySchema(uncertainReleasePool),
        isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
      );
      assert.equal(uncertainConnectionDestroyed, true);
      assert.equal(uncertainConnectionReleased, false);
      await ensureOrganizationIdentitySchema(pool);
    }
setStage("empty startup without identity secrets");
const primaryStore = await createMysqlStore();
assert.equal(await identityFactCount(database), 0);
for (const table of identityTables) {
      const [emptyRows] = await database.query<Array<RowDataPacket>>(
        `SELECT COUNT(*) AS count FROM \`${table}\``
      );
      assert.equal(
        Number(emptyRows[0]?.count || 0),
        0,
        `Expected empty identity table before first DML: ${table}`
      );
    }
setStage("synchronous resolver rejection and zero writes");
const syncRaw = createRawFixture("identity-sync-team", "owner-a");
assert.throws(
      () => resolveOrganizationStrongIdentity(primaryStore, {
        ...persistedInput(syncRaw, [registration("SYNC-100")]),
        envelopeSecret: rawEnvelopeSecret,
        identitySecret: masterSecret,
        authorityProfile: authorityProfile()
      }),
      isIdentityError("IDENTITY_MYSQL_TRANSACTION_REQUIRED")
    );
assert.equal(await identityFactCount(database), 0);
process.env.ORGANIZATION_IDENTITY_MASTER_SECRET = masterSecret;
process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET = rawEnvelopeSecret;
const businessBefore = snapshotBusinessArrays(primaryStore);
setStage("insufficient identity");
const weakRaw = createRawFixture("identity-weak-team", "owner-a");
await insertRawRecord(database, weakRaw);
const weakResult = await resolvePersisted(primaryStore, weakRaw, [
      legalName("Association Facts GmbH"),
      officialDomain("association.example.test")
    ]);
assert.equal(weakResult.resolution.result, "insufficient_identity");
assert.equal(weakResult.createdOrganization, null);
assert.equal(weakResult.binding, null);
setStage("new entity and cold restart");
const sharedRawA = createRawFixture("identity-shared-team", "owner-a");
await insertRawRecord(database, sharedRawA);
const sharedClaims = [
      legalName("Shared Lighting GmbH"),
      lei("5493001KJTIIGC8Y1R12")
    ];
const first = await resolvePersisted(
      primaryStore,
      sharedRawA,
      sharedClaims
    );
assert.equal(first.resolution.result, "new_entity");
assert.ok(first.createdOrganization);
assert.equal(first.createdIdentifiers.length, 1);
const firstTeamSnapshot = snapshotTeamIdentity(
      primaryStore,
      sharedRawA.teamId
    );
const coldStore = await createMysqlStore();
assert.deepEqual(
      snapshotTeamIdentity(coldStore, sharedRawA.teamId),
      firstTeamSnapshot
    );
setStage("runtime metadata deletion fails closed");
const [metadataRows] = await database.query<Array<RowDataPacket>>(
      `SELECT * FROM organization_identity_contract_metadata
       WHERE id = 1`
    );
assert.equal(metadataRows.length, 1);
const metadataRow = metadataRows[0]!;
await database.query(
      "DELETE FROM organization_identity_contract_metadata WHERE id = 1"
    );
const missingMetadataRaw = createRawFixture(
      "identity-metadata-missing-team",
      "owner-a"
    );
await insertRawRecord(database, missingMetadataRaw);
const missingMetadataSnapshot =
      await databaseIdentitySnapshot(database);
try {
      await assert.rejects(
        resolvePersisted(coldStore, missingMetadataRaw, [
          registration("METADATA-MISSING-100")
        ]),
        isIdentityError("IDENTITY_DATA_INTEGRITY_VIOLATION")
      );
      assert.deepEqual(
        await databaseIdentitySnapshot(database),
        missingMetadataSnapshot
      );
    } finally {
      await database.query(
        `INSERT INTO organization_identity_contract_metadata (
           id,resolver_contract_version,persistence_schema_version,
           canonical_version,hash_algorithm,encryption_algorithm,
           envelope_version,hkdf_version,deterministic_id_version,
           key_fingerprints_json,raw_key_fingerprint,status,created_at,
           metadata_mac
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          metadataRow.id,
          metadataRow.resolver_contract_version,
          metadataRow.persistence_schema_version,
          metadataRow.canonical_version,
          metadataRow.hash_algorithm,
          metadataRow.encryption_algorithm,
          metadataRow.envelope_version,
          metadataRow.hkdf_version,
          metadataRow.deterministic_id_version,
          metadataRow.key_fingerprints_json,
          metadataRow.raw_key_fingerprint,
          metadataRow.status,
          metadataRow.created_at,
          metadataRow.metadata_mac
        ]
      );
    }
setStage("same owner replay and changed claim rejection");
const replay = await resolvePersisted(coldStore, sharedRawA, [
      lei("5493001KJTIIGC8Y1R12"),
      legalName("Shared Lighting GmbH"),
      lei("5493001KJTIIGC8Y1R12")
    ]);
assert.equal(replay.idempotent, true);
const factsBeforeReplayConflict = await databaseIdentitySnapshot(database);
await assert.rejects(
      resolvePersisted(coldStore, sharedRawA, [
        ...sharedClaims,
        legalName("Changed Parser Output GmbH")
      ]),
      isIdentityError("IDENTITY_CLAIM_REPLAY_CONFLICT")
    );
assert.deepEqual(
      await databaseIdentitySnapshot(database),
      factsBeforeReplayConflict
    );
setStage("same team cross owner shared organization");
const sharedRawB = createRawFixture("identity-shared-team", "owner-b");
await insertRawRecord(database, sharedRawB);
const secondOwner = await resolvePersisted(coldStore, sharedRawB, [
      legalName("Shared Lighting GmbH"),
      lei("5493001KJTIIGC8Y1R12")
    ]);
assert.equal(secondOwner.resolution.result, "exact_match");
assert.equal(
      secondOwner.resolution.organizationId,
      first.resolution.organizationId
    );
assert.ok(secondOwner.claims.every((claim) =>
      claim.ownerId === "owner-b"
    ));
assert.equal(
      coldStore.organizations.filter(
        (item) => item.teamId === "identity-shared-team"
      ).length,
      1
    );
await assert.rejects(
      resolvePersisted(
        coldStore,
        { ...sharedRawA, ownerId: "owner-b" },
        [lei("5493001KJTIIGC8Y1R12")]
      ),
      isIdentityError("IDENTITY_INVALID")
    );
setStage("cross team isolation");
const crossTeamRaw = createRawFixture("identity-cross-team", "owner-a");
await insertRawRecord(database, crossTeamRaw);
const crossTeam = await resolvePersisted(coldStore, crossTeamRaw, [
      lei("5493001KJTIIGC8Y1R12")
    ]);
assert.equal(crossTeam.resolution.result, "new_entity");
assert.notEqual(
      crossTeam.resolution.organizationId,
      first.resolution.organizationId
    );
setStage("parser version binding reuse");
const parserRaw = createRawFixture("identity-parser-team", "owner-a");
await insertRawRecord(database, parserRaw);
const parserFirst = await resolvePersisted(coldStore, parserRaw, [
      registration("PARSER-100")
    ]);
const parserSecond = await resolvePersisted(coldStore, parserRaw, [
      registration("PARSER-100")
    ], {
      parserVersion: "identity-parser-v2"
    });
assert.equal(parserSecond.resolution.result, "exact_match");
assert.equal(parserSecond.binding?.id, parserFirst.binding?.id);
assert.equal(
      coldStore.organizationSourceBindings.filter(
        (item) => item.rawRecordId === parserRaw.record.id
      ).length,
      1
    );
setStage("binding conflict without partial structural writes");
const bindingSourceRaw = createRawFixture(
      "identity-binding-team",
      "owner-source"
    );
const bindingTargetRaw = createRawFixture(
      "identity-binding-team",
      "owner-target"
    );
await insertRawRecord(database, bindingSourceRaw);
await insertRawRecord(database, bindingTargetRaw);
const bindingSource = await resolvePersisted(
      coldStore,
      bindingSourceRaw,
      [registration("BINDING-SOURCE-100")]
    );
const bindingTarget = await resolvePersisted(
      coldStore,
      bindingTargetRaw,
      [registration("BINDING-TARGET-200")]
    );
const bindingStructuralTables = [
      "organizations",
      "organization_accepted_identifiers",
      "organization_source_bindings"
    ] as const;
const bindingStructuralDatabaseBefore = await databaseTableSnapshot(
      database,
      bindingStructuralTables
    );
const bindingConflict = await resolvePersisted(
      coldStore,
      bindingSourceRaw,
      [registration("BINDING-TARGET-200")],
      { parserVersion: "identity-parser-v2" }
    );
assert.equal(bindingConflict.resolution.result, "conflict");
assert.equal(bindingConflict.conflict?.conflictType, "binding_conflict");
assert.equal(bindingConflict.resolution.bindingId, "");
assert.equal(bindingConflict.resolution.bindingRelationRole, "");
assert.equal(bindingConflict.binding, null);
assert.notEqual(
      bindingSource.resolution.organizationId,
      bindingTarget.resolution.organizationId
    );
assert.deepEqual(
      await databaseTableSnapshot(database, bindingStructuralTables),
      bindingStructuralDatabaseBefore
    );
const bindingConflictColdStore = await createMysqlStore();
assert.ok(bindingConflictColdStore.organizationIdentityConflicts.some(
      (item) => item.id === bindingConflict.conflict?.id
    ));
const bindingConflictReplay = await resolvePersisted(
      bindingConflictColdStore,
      bindingSourceRaw,
      [registration("BINDING-TARGET-200")],
      { parserVersion: "identity-parser-v2" }
    );
assert.equal(bindingConflictReplay.idempotent, true);
assert.equal(bindingConflictReplay.binding, null);
assert.deepEqual(
      bindingConflictReplay.resolution,
      bindingConflict.resolution
    );
assert.deepEqual(bindingConflictReplay.conflict, bindingConflict.conflict);
setStage("identifier split conflict without partial structural writes");
const splitRawA = createRawFixture("identity-split-team", "owner-a");
const splitRawB = createRawFixture("identity-split-team", "owner-b");
const splitRawC = createRawFixture("identity-split-team", "owner-c");
await insertRawRecord(database, splitRawA);
await insertRawRecord(database, splitRawB);
await insertRawRecord(database, splitRawC);
await resolvePersisted(coldStore, splitRawA, [
      lei("529900T8BM49AURSDO55")
    ]);
await resolvePersisted(coldStore, splitRawB, [
      registration("SPLIT-200")
    ]);
const splitStructuralBefore = await databaseTableSnapshot(
      database,
      bindingStructuralTables
    );
const splitConflict = await resolvePersisted(coldStore, splitRawC, [
      lei("529900T8BM49AURSDO55"),
      registration("SPLIT-200")
    ]);
assert.equal(splitConflict.resolution.result, "conflict");
assert.equal(splitConflict.conflict?.conflictType, "identifier_split");
assert.deepEqual(
      await databaseTableSnapshot(database, bindingStructuralTables),
      splitStructuralBefore
    );
const splitConflictColdStore = await createMysqlStore();
assert.ok(splitConflictColdStore.organizationIdentityConflicts.some(
      (item) => item.id === splitConflict.conflict?.id
    ));
setStage("authority profile drift rejection");
const [profileRows] = await database.query<Array<RowDataPacket>>(
      `SELECT canonical_json AS canonicalJson
       FROM organization_identity_authority_profiles
       WHERE profile_code = ? AND profile_version = ?`,
      ["identity-authority-test", "v1"]
    );
const canonicalProfile = String(profileRows[0]?.canonicalJson || "");
await database.query(
      `UPDATE organization_identity_authority_profiles
       SET canonical_json = CONCAT(canonical_json, ' ')
       WHERE profile_code = ? AND profile_version = ?`,
      ["identity-authority-test", "v1"]
    );
await assertColdStartRejected("IDENTITY_CONFIGURATION_INVALID");
await database.query(
      `UPDATE organization_identity_authority_profiles
       SET canonical_json = ?
       WHERE profile_code = ? AND profile_version = ?`,
      [canonicalProfile, "identity-authority-test", "v1"]
    );
setStage("missing and wrong secrets");
delete process.env.ORGANIZATION_IDENTITY_MASTER_SECRET;
delete process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET;
await assertColdStartRejected("IDENTITY_CONFIGURATION_INVALID");
process.env.ORGANIZATION_IDENTITY_MASTER_SECRET =
      "wrong-organization-identity-master-secret-".repeat(2);
process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET = rawEnvelopeSecret;
await assertColdStartRejected("IDENTITY_CONFIGURATION_INVALID");
process.env.ORGANIZATION_IDENTITY_MASTER_SECRET = masterSecret;
process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET =
      "wrong-organization-identity-raw-secret-".repeat(2);
await assertColdStartRejected("IDENTITY_CONFIGURATION_INVALID");
process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET = rawEnvelopeSecret;
setStage("ciphertext tamper rejection");
const [organizationRows] = await database.query<Array<RowDataPacket>>(
      `SELECT id,legal_name_encrypted AS encrypted,row_mac AS rowMac
       FROM organizations ORDER BY created_at,id LIMIT 1`
    );
const tamperOrganizationId = String(organizationRows[0]?.id || "");
const encryptedName = String(organizationRows[0]?.encrypted || "");
  // >>> return（交棒给后面的段）
  return { bindingStructuralTables, businessBefore, database, encryptedName, organizationRows, pool, primaryStore, tamperOrganizationId };
  // <<< return
}
