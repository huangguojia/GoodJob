// organization-strong-identity-mysql-test 的共享夹层：模块级 fixture、辅助函数与假实现。
// 声明逐字搬自拆分前（r100），仅补 export；跨段被赋值又被 catch/finally 读取的
// 状态变量补 setter（读到的永远是模块级变量的最新值，语义与直接赋值一致）。
import assert from "node:assert/strict";
import {
  createCipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID
} from "node:crypto";
import mysql from "mysql2/promise";
import type { RowDataPacket } from "mysql2/promise";
import { canonicalJsonStringify } from "../canonical-json.js";
import {
  ORGANIZATION_STRONG_IDENTITY_CONTRACT,
  OrganizationStrongIdentityError,
  resolveOrganizationStrongIdentity
} from "../organization-strong-identity.js";
import type {
  OrganizationIdentityAuthorityProfile,
  OrganizationIdentityClaimInput,
  ResolveOrganizationStrongIdentityPersistedInput
} from "../organization-strong-identity.js";
import {
  PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
  appendProspectSourceRawBatch,
  prospectProviderRawArtifactHash
} from "../prospect-source-raw.js";
import type {
  ProspectProviderSourceRecordInput
} from "../prospect-source-raw.js";
import { createMysqlStore } from "../mysql-store.js";
import { getStore } from "../store.js";
import type { CrmStore } from "../store.js";
import type { ProspectSourceRawRecord } from "../types.js";

export const masterSecret =
  "organization-identity-mysql-master-secret-v1-".repeat(2);

export const rawEnvelopeSecret =
  "organization-identity-mysql-raw-envelope-v1-".repeat(2);

export const rawIdentitySecret =
  "organization-identity-mysql-raw-id-v1-".repeat(2);

export const persistenceSchemaVersion = "organization-identity-mysql-v1";

export const fieldEnvelopeVersion = "organization-identity-field-v1";

export const fieldKeyVersion = "v1";

export const identityHkdfSalt = Buffer.from(
  "goodjob-organization-identity-v1",
  "utf8"
);

export const identityTables = [
  "organization_identity_contract_metadata",
  "organization_identity_team_guards",
  "organization_identity_authority_profiles",
  "organizations",
  "organization_identity_resolutions",
  "organization_identity_claims",
  "organization_accepted_identifiers",
  "organization_source_bindings",
  "organization_identity_conflicts",
  "organization_identity_events",
  "organization_identity_resolution_identifiers",
  "organization_identity_resolution_bindings",
  "organization_identity_conflict_organizations",
  "organization_identity_conflict_keys"
] as const;

export const identityFactTables = identityTables.filter((table) =>
  ![
    "organization_identity_contract_metadata",
    "organization_identity_team_guards",
    "organization_identity_authority_profiles"
  ].includes(table)
);

export const protectedBusinessArrays = [
  "leads",
  "customers",
  "deals",
  "websiteOpportunities"
] as const;

export const coverageTables = [
  "prospect_coverage_events",
  "tenant_prospects",
  "prospect_coverage_team_guards",
  "prospect_coverage_contract_metadata"
] as const;

export type RawFixture = {
  teamId: string;
  ownerId: string;
  record: ProspectSourceRawRecord;
};

export let rawSequence = 0;

export let resolutionSequence = 0;

export function connectionOptions(databaseUrl: URL) {
  return {
    host: databaseUrl.hostname,
    port: Number(databaseUrl.port || 3306),
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password)
  };
}

export function sqlString(value: string) {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

export function canonical(value: unknown) {
  const result = canonicalJsonStringify(value);
  assert.equal(typeof result, "string");
  return result;
}

export function identityTestKey(info: string) {
  return Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(masterSecret, "utf8"),
    identityHkdfSalt,
    Buffer.from(info, "utf8"),
    32
  ));
}

export function testHmac(key: Buffer | string, value: unknown) {
  return createHmac("sha256", key)
    .update(canonical(value))
    .digest("hex");
}

export function testFieldAad(input: {
  table: string;
  teamId: string;
  ownerId?: string;
  rowId: string;
  parentId?: string;
  field: string;
  role?: string;
  ordinal?: number;
}) {
  return {
    contract: persistenceSchemaVersion,
    envelopeVersion: fieldEnvelopeVersion,
    keyVersion: fieldKeyVersion,
    table: input.table,
    teamId: input.teamId,
    ownerId: input.ownerId || "",
    rowId: input.rowId,
    parentId: input.parentId || "",
    field: input.field,
    role: input.role || "",
    ordinal: input.ordinal || 0
  };
}

export function encryptTestField(
  value: string,
  key: Buffer,
  aad: ReturnType<typeof testFieldAad>
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(canonical(aad), "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final()
  ]);
  const envelope = canonical({
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    keyVersion: fieldKeyVersion,
    tag: cipher.getAuthTag().toString("base64url"),
    version: fieldEnvelopeVersion
  });
  return `${fieldEnvelopeVersion}.${Buffer.from(envelope, "utf8")
    .toString("base64url")}`;
}

export function mysqlDuplicateError(
  key: string,
  overrides: Partial<{
    code: string;
    errno: number;
    sqlState: string;
    sqlMessage: string;
  }> = {}
) {
  return Object.assign(new Error("synthetic mysql duplicate"), {
    code: "ER_DUP_ENTRY",
    errno: 1062,
    sqlState: "23000",
    sqlMessage: `Duplicate entry 'sensitive-value' for key '${key}'`,
    ...overrides
  });
}

export function isInsertInto(sql: string, table: string) {
  return sql.startsWith(`INSERT INTO \`${table}\``);
}

export function namedDuplicateRacePool(
  base: mysql.Pool,
  options: {
    table: string;
    key: string;
    duplicate?: ReturnType<typeof mysqlDuplicateError>;
    afterRollback(): Promise<void>;
  }
) {
  const state = {
    duplicateInjected: false,
    winnerCommitted: false
  };
  const pool = instrumentPool(base, {
    connection: {
      async query(sql, proceed) {
        if (!state.duplicateInjected && isInsertInto(sql, options.table)) {
          state.duplicateInjected = true;
          throw options.duplicate || mysqlDuplicateError(options.key);
        }
        return proceed();
      },
      async rollback(proceed) {
        await proceed();
        if (state.duplicateInjected && !state.winnerCommitted) {
          await options.afterRollback();
          state.winnerCommitted = true;
        }
      }
    }
  });
  return { pool, state };
}

export async function rewriteIdentifierNormalizedValue(
  connection: mysql.Connection,
  identifierId: string,
  normalizedValue: string
) {
  const [rows] = await connection.query<Array<RowDataPacket>>(
    `SELECT * FROM organization_accepted_identifiers
     WHERE id = ?`,
    [identifierId]
  );
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  const integrityKey = identityTestKey("fact-integrity-hmac-v1");
  const encryptionKey = identityTestKey("field-encryption-aes256gcm-v1");
  const createdAt = new Date(String(row.created_at)).toISOString();
  const acceptedIdentifier = {
    id: String(row.id),
    organizationId: String(row.organization_id),
    teamId: String(row.team_id),
    kind: String(row.kind),
    scheme: String(row.scheme),
    jurisdiction: String(row.jurisdiction),
    normalizedValue,
    normalizedValueHash: String(row.normalized_value_hash),
    sourceClaimId: String(row.source_claim_id),
    sourceRawRecordId: String(row.source_raw_record_id),
    sourceOwnerId: String(row.source_owner_id),
    authorityProfileCode: String(row.authority_profile_code),
    authorityProfileVersion: String(row.authority_profile_version),
    status: "active",
    createdAt
  };
  const identifierHash = testHmac(integrityKey.toString("base64url"), {
    contract: ORGANIZATION_STRONG_IDENTITY_CONTRACT,
    fact: "accepted_identifier",
    ...acceptedIdentifier
  });
  const base = {
    id: acceptedIdentifier.id,
    organization_id: acceptedIdentifier.organizationId,
    team_id: acceptedIdentifier.teamId,
    kind: acceptedIdentifier.kind,
    scheme: acceptedIdentifier.scheme,
    jurisdiction: acceptedIdentifier.jurisdiction,
    normalized_value_encrypted: encryptTestField(
      normalizedValue,
      encryptionKey,
      testFieldAad({
        table: "organization_accepted_identifiers",
        teamId: acceptedIdentifier.teamId,
        ownerId: acceptedIdentifier.sourceOwnerId,
        rowId: acceptedIdentifier.id,
        parentId: acceptedIdentifier.organizationId,
        field: "normalized_value",
        role: acceptedIdentifier.kind
      })
    ),
    normalized_value_hash: acceptedIdentifier.normalizedValueHash,
    source_claim_id: acceptedIdentifier.sourceClaimId,
    source_raw_record_id: acceptedIdentifier.sourceRawRecordId,
    source_owner_id: acceptedIdentifier.sourceOwnerId,
    authority_profile_code: acceptedIdentifier.authorityProfileCode,
    authority_profile_version: acceptedIdentifier.authorityProfileVersion,
    status: acceptedIdentifier.status,
    identifier_hash: identifierHash,
    created_at: createdAt
  };
  const rowMac = testHmac(integrityKey, {
    contract: persistenceSchemaVersion,
    table: "organization_accepted_identifiers",
    row: base
  });
  await connection.query(
    `UPDATE organization_accepted_identifiers
     SET normalized_value_encrypted = ?,identifier_hash = ?,row_mac = ?
     WHERE id = ?`,
    [
      base.normalized_value_encrypted,
      base.identifier_hash,
      rowMac,
      identifierId
    ]
  );
}

export function authorityProfile(): OrganizationIdentityAuthorityProfile {
  return {
    profileCode: "identity-authority-test",
    profileVersion: "v1",
    providerCode: "identity.test-provider",
    endpointCode: "company-identity",
    allowMultiIdentifierSubjectBinding: true,
    rules: [
      {
        kind: "lei",
        scheme: "iso-17442",
        jurisdictions: ["GLOBAL"],
        entityTypes: ["legal_entity"],
        normalizerVersions: ["claim-norm-v1"],
        validatorVersions: ["claim-validator-v1"]
      },
      {
        kind: "registration_number",
        scheme: "registry-a",
        jurisdictions: ["DE", "FR"],
        entityTypes: ["legal_entity"],
        normalizerVersions: ["claim-norm-v1"],
        validatorVersions: ["claim-validator-v1"]
      },
      {
        kind: "registration_number",
        scheme: "registry-b",
        jurisdictions: ["DE"],
        entityTypes: ["legal_entity"],
        normalizerVersions: ["claim-norm-v1"],
        validatorVersions: ["claim-validator-v1"]
      },
      {
        kind: "vat",
        scheme: "eu-vat",
        jurisdictions: ["DE"],
        entityTypes: ["legal_entity"],
        normalizerVersions: ["claim-norm-v1"],
        validatorVersions: ["claim-validator-v1"]
      }
    ]
  };
}

export function baseClaim(
  claim: Omit<
    OrganizationIdentityClaimInput,
    "normalizerVersion" | "validatorVersion" | "observedAt"
  >
): OrganizationIdentityClaimInput {
  return {
    ...claim,
    normalizerVersion: "claim-norm-v1",
    validatorVersion: "claim-validator-v1",
    observedAt: "2026-07-14T02:00:00.000Z"
  };
}

export function lei(
  value: string,
  subjectRef = "company"
): OrganizationIdentityClaimInput {
  return baseClaim({
    kind: "lei",
    value,
    entityType: "legal_entity",
    subjectRef
  });
}

export function registration(
  value: string,
  scheme = "registry-a",
  subjectRef = "company"
): OrganizationIdentityClaimInput {
  return baseClaim({
    kind: "registration_number",
    value,
    normalizedValue: value,
    scheme,
    jurisdiction: "DE",
    entityType: "legal_entity",
    subjectRef
  });
}

export function legalName(value: string): OrganizationIdentityClaimInput {
  return baseClaim({
    kind: "legal_name",
    value,
    jurisdiction: "DE",
    entityType: "legal_entity",
    subjectRef: "company"
  });
}

export function officialDomain(value: string): OrganizationIdentityClaimInput {
  return baseClaim({
    kind: "official_domain",
    value,
    entityType: "legal_entity",
    subjectRef: "company"
  });
}

export function createRawFixture(
  teamId: string,
  ownerId: string,
  payload: unknown = {}
): RawFixture {
  rawSequence += 1;
  const suffix = String(rawSequence).padStart(4, "0");
  const fetchedAt = new Date(
    Date.UTC(2026, 6, 14, 2, 0, rawSequence)
  ).toISOString();
  const sourceRecords: ProspectProviderSourceRecordInput[] = [{
    providerRecordId: `identity-mysql-record-${suffix}`,
    sourceUrl: `https://identity.example.test/mysql/${suffix}`,
    fetchedAt,
    payload
  }];
  const baseStore = getStore();
  const generatorStore: CrmStore = {
    ...baseStore,
    mode: "memory",
    prospectSourceRawBatches: [],
    prospectSourceRawRecords: [],
    prospectSourceRawHits: [],
    async persist() {
      // Raw fixtures are inserted into MySQL explicitly below.
    },
    async readBarrier() {
      // Fixture generation is synchronous.
    }
  };
  const result = appendProspectSourceRawBatch(generatorStore, {
    teamId,
    ownerId,
    runId: `identity-mysql-run-${suffix}`,
    shardId: `identity-mysql-shard-${suffix}`,
    jobId: `identity-mysql-job-${suffix}`,
    attemptId: `identity-mysql-attempt-${suffix}`,
    ledgerId: `identity-mysql-ledger-${suffix}`,
    pageId: `identity-mysql-page-${suffix}`,
    providerCode: "identity.test-provider",
    connectionId: "identity.test-provider:default",
    endpointCode: "company-identity",
    adapterVersion: "identity-mysql-adapter-v1",
    responseSchemaVersion: PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
    responseHash: rawSequence.toString(16).padStart(64, "0"),
    settlementHash: (rawSequence + 10_000)
      .toString(16)
      .padStart(64, "0"),
    rawArtifactHash: prospectProviderRawArtifactHash(sourceRecords),
    sourceRecords,
    policy: {
      licensePolicy: "identity-mysql-public-api",
      retentionPolicy: "identity-mysql-30-days",
      retentionDays: 30
    },
    envelopeSecret: rawEnvelopeSecret,
    identitySecret: rawIdentitySecret,
    createdAt: fetchedAt
  });
  return {
    teamId,
    ownerId,
    record: result.records[0]!
  };
}

export async function insertRawRecord(
  connection: mysql.Connection,
  fixture: RawFixture
) {
  const record = fixture.record;
  await connection.query(
    `INSERT INTO prospect_source_raw_records (
       id,team_id,owner_id,provider_code,connection_id,endpoint_code,
       source_identity_hash,artifact_hash,envelope_version,
       encrypted_envelope,envelope_hash,first_observed_at,record_hash,
       created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      record.id,
      record.teamId,
      record.ownerId,
      record.providerCode,
      record.connectionId,
      record.endpointCode,
      record.sourceIdentityHash,
      record.artifactHash,
      record.envelopeVersion,
      record.encryptedEnvelope,
      record.envelopeHash,
      new Date(record.firstObservedAt),
      record.recordHash,
      new Date(record.createdAt)
    ]
  );
}

export function persistedInput(
  raw: RawFixture,
  claims: OrganizationIdentityClaimInput[],
  overrides: Partial<ResolveOrganizationStrongIdentityPersistedInput> = {}
): ResolveOrganizationStrongIdentityPersistedInput {
  resolutionSequence += 1;
  return {
    teamId: raw.teamId,
    ownerId: raw.ownerId,
    rawRecordId: raw.record.id,
    resolverVersion: ORGANIZATION_STRONG_IDENTITY_CONTRACT,
    parserVersion: "identity-parser-v1",
    normalizerVersion: "identity-normalizer-v1",
    resolvedAt: new Date(
      Date.UTC(2026, 6, 14, 3, 0, resolutionSequence)
    ).toISOString(),
    authorityProfileCode: "identity-authority-test",
    authorityProfileVersion: "v1",
    claims,
    ...overrides
  };
}

export async function resolvePersisted(
  store: CrmStore,
  raw: RawFixture,
  claims: OrganizationIdentityClaimInput[],
  overrides: Partial<ResolveOrganizationStrongIdentityPersistedInput> = {}
) {
  assert.ok(store.resolveOrganizationStrongIdentity);
  return store.resolveOrganizationStrongIdentity(
    persistedInput(raw, claims, overrides)
  );
}

export function isIdentityError(
  code: OrganizationStrongIdentityError["code"]
) {
  return (error: unknown) =>
    error instanceof OrganizationStrongIdentityError
    && error.code === code;
}

export async function identityFactCount(connection: mysql.Connection) {
  let count = 0;
  for (const table of identityFactTables) {
    const [rows] = await connection.query<Array<RowDataPacket>>(
      `SELECT COUNT(*) AS count FROM \`${table}\``
    );
    count += Number(rows[0]?.count || 0);
  }
  return count;
}

export function snapshotBusinessArrays(store: CrmStore) {
  return Object.fromEntries(protectedBusinessArrays.map((name) => [
    name,
    structuredClone(store[name])
  ]));
}

export function snapshotTeamIdentity(store: CrmStore, teamId: string) {
  return {
    organizations: structuredClone(
      store.organizations.filter((item) => item.teamId === teamId)
    ),
    claims: structuredClone(
      store.organizationIdentityClaims.filter(
        (item) => item.teamId === teamId
      )
    ),
    identifiers: structuredClone(
      store.organizationAcceptedIdentifiers.filter(
        (item) => item.teamId === teamId
      )
    ),
    resolutions: structuredClone(
      store.organizationIdentityResolutions.filter(
        (item) => item.teamId === teamId
      )
    ),
    bindings: structuredClone(
      store.organizationSourceBindings.filter(
        (item) => item.teamId === teamId
      )
    ),
    conflicts: structuredClone(
      store.organizationIdentityConflicts.filter(
        (item) => item.teamId === teamId
      )
    ),
    events: structuredClone(
      store.organizationIdentityEvents.filter(
        (item) => item.teamId === teamId
      )
    )
  };
}

export async function databaseIdentitySnapshot(connection: mysql.Connection) {
  return databaseTableSnapshot(connection, identityTables);
}

export async function databaseIdentityFactSnapshot(connection: mysql.Connection) {
  return databaseTableSnapshot(connection, identityFactTables);
}

export async function databaseTableSnapshot(
  connection: mysql.Connection,
  tables: readonly string[]
) {
  const snapshot: Record<string, string> = {};
  for (const table of tables) {
    const [rows] = await connection.query<Array<RowDataPacket>>(
      `SELECT * FROM \`${table}\``
    );
    snapshot[table] = JSON.stringify(
      rows.map((row) => JSON.stringify(row)).sort()
    );
  }
  return snapshot;
}

export async function assertColdStartRejected(
  code: OrganizationStrongIdentityError["code"]
) {
  await assert.rejects(createMysqlStore(), isIdentityError(code));
}

export async function assertSchemaMutationRejected(
  mutate: () => Promise<void>,
  restore: () => Promise<void>
) {
  await mutate();
  try {
    await assertColdStartRejected("IDENTITY_DATA_INTEGRITY_VIOLATION");
  } finally {
    await restore();
  }
}

export async function dropIdentitySchema(connection: mysql.Connection) {
  await connection.query("SET FOREIGN_KEY_CHECKS = 0");
  try {
    for (const table of coverageTables) {
      await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
    for (const table of [...identityTables].reverse()) {
      await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
  } finally {
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  }
}

export type ConnectionHooks = {
  beforeQuery?(sql: string): void;
  query?(
    sql: string,
    proceed: () => Promise<unknown>
  ): Promise<unknown>;
  commit?(proceed: () => Promise<void>): Promise<void>;
  rollback?(proceed: () => Promise<void>): Promise<void>;
  destroy?(): void;
  release?(): void;
};

export type PoolHooks = {
  connection?: ConnectionHooks;
  beforeQuery?(sql: string): void;
};

export function instrumentPool(base: mysql.Pool, hooks: PoolHooks): mysql.Pool {
  return new Proxy(base, {
    get(target, property) {
      if (property === "getConnection") {
        return async () => {
          const connection = await target.getConnection();
          return new Proxy(connection, {
            get(connectionTarget, connectionProperty) {
              if (connectionProperty === "query") {
                return (...args: unknown[]) => {
                  const sql = String(args[0] || "");
                  hooks.connection?.beforeQuery?.(sql);
                  const operation = Reflect.get(
                    connectionTarget,
                    connectionProperty
                  ) as (...values: unknown[]) => unknown;
                  const proceed = () => Promise.resolve(
                    Reflect.apply(operation, connectionTarget, args)
                  );
                  return hooks.connection?.query
                    ? hooks.connection.query(sql, proceed)
                    : proceed();
                };
              }
              if (connectionProperty === "commit" && hooks.connection?.commit) {
                return () => hooks.connection!.commit!(async () => {
                  await connectionTarget.commit();
                });
              }
              if (connectionProperty === "rollback"
                && hooks.connection?.rollback) {
                return () => hooks.connection!.rollback!(async () => {
                  await connectionTarget.rollback();
                });
              }
              if (connectionProperty === "destroy"
                && hooks.connection?.destroy) {
                return () => {
                  try {
                    hooks.connection!.destroy!();
                  } finally {
                    connectionTarget.destroy();
                  }
                };
              }
              if (connectionProperty === "release"
                && hooks.connection?.release) {
                return () => {
                  hooks.connection!.release!();
                  connectionTarget.release();
                };
              }
              const value = Reflect.get(connectionTarget, connectionProperty);
              return typeof value === "function"
                ? value.bind(connectionTarget)
                : value;
            }
          });
        };
      }
      if (property === "query") {
        return (...args: unknown[]) => {
          hooks.beforeQuery?.(String(args[0] || ""));
          const operation = Reflect.get(target, property) as
            (...values: unknown[]) => unknown;
          return Reflect.apply(operation, target, args);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

export let databaseCreated = false;
export function setDatabaseCreated(value: typeof databaseCreated) {
  databaseCreated = value;
}

export let grantedAccount = "";
export function setGrantedAccount(value: typeof grantedAccount) {
  grantedAccount = value;
}

export let exitCode = 1;
export function setExitCode(value: typeof exitCode) {
  exitCode = value;
}

export let stage = "create database";
export function setStage(value: typeof stage) {
  stage = value;
}
