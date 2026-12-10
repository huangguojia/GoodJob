// 元数据校验、原始记录与关联读取、整体状态加载
import { canonical, configurationError, configuredSecrets, decryptField, fieldAad, hmac, integrityError, iso, metadataBase, metadataMac, queryRows, rowMac, sha256, trustedProfile } from "./crypto.js";
import { EMPTY_STATE, IDENTITY_STATE_TABLES, IdentitySecrets, IdentityStateSelection, OrganizationIdentityState, PERSISTENCE_SCHEMA_VERSION, QuerySource, RawRecordScope, StoredRelationRows } from "./schema/sql.js";
import mysql from "mysql2/promise";
import {
  ORGANIZATION_STRONG_IDENTITY_CONTRACT,
  OrganizationStrongIdentityError,
  normalizeOrganizationIdentityAuthorityProfile,
  organizationIdentityAuthorityProfileHash,
  organizationIdentityConflictRelationHash,
  organizationIdentityConflictRelations,
  organizationIdentityResolutionRelationHash,
  organizationIdentityResolutionRelations,
  resolveOrganizationStrongIdentity,
  validateOrganizationIdentityFacts
} from "../organization-strong-identity.js";
import type {
  OrganizationIdentityAuthorityProfile,
  ResolveOrganizationStrongIdentityPersistedInput,
  ResolveOrganizationStrongIdentityResult
} from "../organization-strong-identity.js";
import { PROSPECT_SOURCE_RAW_ENVELOPE_VERSION } from "../prospect-source-raw.js";
import type { CrmStore } from "../store.js";
import type {
  Organization,
  OrganizationAcceptedIdentifier,
  OrganizationIdentityClaim,
  OrganizationIdentityConflict,
  OrganizationIdentityEvent,
  OrganizationIdentityResolution,
  OrganizationSourceBinding,
  ProspectSourceRawRecord
} from "../types.js";

async function factRowCount(source: QuerySource) {
  let total = 0;
  for (const table of IDENTITY_STATE_TABLES) {
    const rows = await queryRows<{ count: number }>(
      source,
      `SELECT COUNT(*) AS count FROM \`${table}\``
    );
    total += Number(rows[0]?.count || 0);
  }
  return total;
}

async function validateMetadata(
  source: QuerySource,
  secrets: IdentitySecrets | null,
  lockForUpdate = false
) {
  const rows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM organization_identity_contract_metadata
     WHERE id = 1${lockForUpdate ? " FOR UPDATE" : ""}`
  );
  if (!rows.length) {
    if (await factRowCount(source)) {
      integrityError("身份事实存在但缺少不可变 Contract Metadata");
    }
    return false;
  }
  if (rows.length !== 1) integrityError("身份 Contract Metadata 不唯一");
  if (!secrets) {
    configurationError("已有身份 Metadata，但服务端身份密钥未配置");
  }
  const row = rows[0]!;
  const createdAt = iso(row.created_at);
  const expected = metadataBase(secrets, createdAt);
  for (const [key, value] of Object.entries(expected)) {
    const actual = key === "created_at" ? createdAt : row[key];
    if (String(actual ?? "") !== String(value)) {
      configurationError("身份 Metadata 与当前合同或密钥指纹不一致");
    }
  }
  if (String(row.metadata_mac || "") !== metadataMac(expected, secrets)) {
    integrityError("身份 Contract Metadata MAC 校验失败");
  }
  return true;
}

export async function initializeMetadata(
  connection: mysql.PoolConnection,
  secrets: IdentitySecrets,
  createdAt: string
) {
  if (await validateMetadata(connection, secrets, true)) return;
  const row = metadataBase(secrets, createdAt);
  await connection.query(
    `INSERT INTO organization_identity_contract_metadata (
       id,resolver_contract_version,persistence_schema_version,
       canonical_version,hash_algorithm,encryption_algorithm,
       envelope_version,hkdf_version,deterministic_id_version,
       key_fingerprints_json,raw_key_fingerprint,status,created_at,
       metadata_mac
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE id = VALUES(id)`,
    [
      row.id,
      row.resolver_contract_version,
      row.persistence_schema_version,
      row.canonical_version,
      row.hash_algorithm,
      row.encryption_algorithm,
      row.envelope_version,
      row.hkdf_version,
      row.deterministic_id_version,
      row.key_fingerprints_json,
      row.raw_key_fingerprint,
      row.status,
      new Date(row.created_at),
      metadataMac(row, secrets)
    ]
  );
  if (!await validateMetadata(connection, secrets, true)) {
    integrityError("身份 Contract Metadata 初始化失败");
  }
}

function profileStorage(
  profile: OrganizationIdentityAuthorityProfile,
  createdAt: string,
  secrets: IdentitySecrets
) {
  const normalized = normalizeOrganizationIdentityAuthorityProfile(profile);
  const base = {
    profile_code: normalized.profileCode,
    profile_version: normalized.profileVersion,
    canonical_json: canonical(normalized),
    profile_hash: organizationIdentityAuthorityProfileHash(normalized),
    created_at: createdAt
  };
  const profileMac = hmac(secrets.factIntegrityKey, {
    contract: PERSISTENCE_SCHEMA_VERSION,
    row: "authority_profile_content",
    ...base
  });
  const withProfileMac = { ...base, profile_mac: profileMac };
  return {
    ...withProfileMac,
    row_mac: rowMac(
      "organization_identity_authority_profiles",
      withProfileMac,
      secrets.factIntegrityKey
    )
  };
}

export async function registerProfile(
  connection: mysql.PoolConnection,
  profile: OrganizationIdentityAuthorityProfile,
  createdAt: string,
  secrets: IdentitySecrets
) {
  const expected = profileStorage(profile, createdAt, secrets);
  await connection.query(
    `INSERT INTO organization_identity_authority_profiles (
       profile_code,profile_version,canonical_json,profile_hash,
       profile_mac,created_at,row_mac
     ) VALUES (?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       profile_code = VALUES(profile_code)`,
    [
      expected.profile_code,
      expected.profile_version,
      expected.canonical_json,
      expected.profile_hash,
      expected.profile_mac,
      new Date(expected.created_at),
      expected.row_mac
    ]
  );
  const rows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM organization_identity_authority_profiles
     WHERE profile_code = ? AND profile_version = ? FOR UPDATE`,
    [expected.profile_code, expected.profile_version]
  );
  if (rows.length !== 1) integrityError("AuthorityProfile 注册结果不唯一");
  const persisted = rows[0]!;
  const persistedCreatedAt = iso(persisted.created_at);
  const actual = {
    profile_code: String(persisted.profile_code),
    profile_version: String(persisted.profile_version),
    canonical_json: String(persisted.canonical_json),
    profile_hash: String(persisted.profile_hash),
    created_at: persistedCreatedAt,
    profile_mac: String(persisted.profile_mac)
  };
  const trusted = profileStorage(profile, persistedCreatedAt, secrets);
  if (canonical(actual) !== canonical({
    profile_code: trusted.profile_code,
    profile_version: trusted.profile_version,
    canonical_json: trusted.canonical_json,
    profile_hash: trusted.profile_hash,
    created_at: trusted.created_at,
    profile_mac: trusted.profile_mac
  })
    || String(persisted.row_mac) !== trusted.row_mac) {
    configurationError("AuthorityProfile 内容漂移或 MAC 不匹配");
  }
}

function verifyStoredRow(
  table: string,
  row: Record<string, unknown>,
  secrets: IdentitySecrets
) {
  const { row_mac: persistedMac, ...base } = row;
  const normalizedBase = Object.fromEntries(
    Object.entries(base).map(([key, value]) => [
      key,
      key.endsWith("_at") ? iso(value) : value
    ])
  );
  if (String(persistedMac || "") !== rowMac(
    table,
    normalizedBase,
    secrets.factIntegrityKey
  )) {
    integrityError(`${table} Row MAC 校验失败`);
  }
  return normalizedBase;
}

export function rawRecord(row: Record<string, unknown>): ProspectSourceRawRecord {
  const envelopeVersion = String(row.envelope_version);
  if (envelopeVersion !== PROSPECT_SOURCE_RAW_ENVELOPE_VERSION) {
    integrityError("Provider 原始记录信封版本无效");
  }
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    ownerId: String(row.owner_id),
    providerCode: String(row.provider_code),
    connectionId: String(row.connection_id),
    endpointCode: String(row.endpoint_code),
    sourceIdentityHash: String(row.source_identity_hash),
    artifactHash: String(row.artifact_hash),
    envelopeVersion: PROSPECT_SOURCE_RAW_ENVELOPE_VERSION,
    encryptedEnvelope: String(row.encrypted_envelope),
    envelopeHash: String(row.envelope_hash),
    firstObservedAt: iso(row.first_observed_at),
    recordHash: String(row.record_hash),
    createdAt: iso(row.created_at)
  };
}

export async function loadRawRecords(
  source: QuerySource,
  teamId?: string
) {
  return (await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM prospect_source_raw_records${
      teamId ? " WHERE team_id = ?" : ""
    } ORDER BY team_id, owner_id, id`,
    teamId ? [teamId] : []
  )).map(rawRecord);
}

function scopedSelectionWhere(
  teamId: string | undefined,
  alternatives?: ReadonlyArray<{
    column: string;
    values: readonly string[];
  }>
) {
  if (!teamId) return { sql: "", values: [] as unknown[] };
  if (!alternatives) {
    return { sql: " WHERE team_id = ?", values: [teamId] as unknown[] };
  }
  const populated = alternatives.filter((item) => item.values.length);
  if (!populated.length) {
    return {
      sql: " WHERE team_id = ? AND 1 = 0",
      values: [teamId] as unknown[]
    };
  }
  const predicates = populated.map((item) =>
    `${item.column} IN (${item.values.map(() => "?").join(",")})`
  );
  return {
    sql: ` WHERE team_id = ? AND (${predicates.join(" OR ")})`,
    values: [
      teamId,
      ...populated.flatMap((item) => [...item.values])
    ] as unknown[]
  };
}

export async function loadRawRecordsByScopes(
  source: QuerySource,
  teamId: string,
  scopes: readonly RawRecordScope[]
) {
  if (!scopes.length) return [];
  const predicates = scopes.map(() => "(owner_id = ? AND id = ?)");
  const values = scopes.flatMap((scope) => [
    scope.ownerId,
    scope.recordId
  ]);
  return (await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM prospect_source_raw_records
     WHERE team_id = ? AND (${predicates.join(" OR ")})
     ORDER BY team_id, owner_id, id`,
    [teamId, ...values]
  )).map(rawRecord);
}

async function loadRelations(
  source: QuerySource,
  secrets: IdentitySecrets,
  teamId?: string,
  selection?: IdentityStateSelection
): Promise<StoredRelationRows> {
  const resolutionWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{
          column: "resolution_id",
          values: selection.resolutionIds
        }]
      : undefined
  );
  const conflictWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{
          column: "conflict_id",
          values: selection.conflictIds
        }]
      : undefined
  );
  const identifierRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM organization_identity_resolution_identifiers${
      resolutionWhere.sql
    }
     ORDER BY team_id, owner_id, resolution_id, ordinal`,
    resolutionWhere.values
  );
  const bindingRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM organization_identity_resolution_bindings${
      resolutionWhere.sql
    }
     ORDER BY team_id, owner_id, resolution_id, ordinal`,
    resolutionWhere.values
  );
  const organizationRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM organization_identity_conflict_organizations${
      conflictWhere.sql
    }
     ORDER BY team_id, owner_id, conflict_id, ordinal`,
    conflictWhere.values
  );
  const keyRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM organization_identity_conflict_keys${conflictWhere.sql}
     ORDER BY team_id, owner_id, conflict_id, ordinal`,
    conflictWhere.values
  );
  return {
    resolutionIdentifiers: identifierRows.map((row) => {
      const base = verifyStoredRow(
        "organization_identity_resolution_identifiers",
        row,
        secrets
      );
      return {
        resolutionId: String(base.resolution_id),
        teamId: String(base.team_id),
        ownerId: String(base.owner_id),
        identifierId: String(base.identifier_id),
        role: String(base.relation_role) as
          StoredRelationRows["resolutionIdentifiers"][number]["role"],
        ordinal: Number(base.ordinal)
      };
    }),
    resolutionBindings: bindingRows.map((row) => {
      const base = verifyStoredRow(
        "organization_identity_resolution_bindings",
        row,
        secrets
      );
      return {
        resolutionId: String(base.resolution_id),
        teamId: String(base.team_id),
        ownerId: String(base.owner_id),
        bindingId: String(base.binding_id),
        role: String(base.relation_role) as
          StoredRelationRows["resolutionBindings"][number]["role"],
        ordinal: Number(base.ordinal)
      };
    }),
    conflictOrganizations: organizationRows.map((row) => {
      const base = verifyStoredRow(
        "organization_identity_conflict_organizations",
        row,
        secrets
      );
      return {
        conflictId: String(base.conflict_id),
        teamId: String(base.team_id),
        ownerId: String(base.owner_id),
        organizationId: String(base.organization_id),
        role: String(base.relation_role) as
          StoredRelationRows["conflictOrganizations"][number]["role"],
        ordinal: Number(base.ordinal)
      };
    }),
    conflictKeys: keyRows.map((row) => {
      const base = verifyStoredRow(
        "organization_identity_conflict_keys",
        row,
        secrets
      );
      const team = String(base.team_id);
      const owner = String(base.owner_id);
      const conflictId = String(base.conflict_id);
      const ordinal = Number(base.ordinal);
      const keyType = String(base.key_type) as
        StoredRelationRows["conflictKeys"][number]["keyType"];
      const identifierKey = decryptField(
        String(base.identifier_key_encrypted),
        secrets.fieldEncryptionKey,
        fieldAad({
          table: "organization_identity_conflict_keys",
          teamId: team,
          ownerId: owner,
          rowId: conflictId,
          parentId: conflictId,
          field: "identifier_key",
          role: keyType,
          ordinal
        })
      );
      if (String(base.identifier_key_hash) !== sha256({
        contract: "organization-identity-conflict-key-v1",
        teamId: team,
        ownerId: owner,
        conflictId,
        keyType,
        identifierKey
      })) {
        integrityError("Conflict Key 明文摘要不匹配");
      }
      return {
        conflictId,
        teamId: team,
        ownerId: owner,
        identifierKey,
        keyType,
        ordinal
      };
    })
  };
}

export async function loadOrganizationIdentityState(
  source: QuerySource,
  rawRecords?: ProspectSourceRawRecord[],
  teamId?: string,
  selection?: IdentityStateSelection
): Promise<OrganizationIdentityState> {
  const secrets = configuredSecrets(false);
  const initialized = await validateMetadata(source, secrets);
  if (!initialized) return structuredClone(EMPTY_STATE);
  if (!secrets) configurationError("身份持久化密钥未初始化");
  if (selection && !teamId) {
    integrityError("企业身份决策闭包必须限定团队作用域");
  }
  const organizationWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "id", values: selection.organizationIds }]
      : undefined
  );
  const claimWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [
          { column: "id", values: selection.claimIds },
          { column: "resolution_id", values: selection.resolutionIds }
        ]
      : undefined
  );
  const identifierWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "id", values: selection.identifierIds }]
      : undefined
  );
  const resolutionWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "id", values: selection.resolutionIds }]
      : undefined
  );
  const bindingWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "id", values: selection.bindingIds }]
      : undefined
  );
  const conflictWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "id", values: selection.conflictIds }]
      : undefined
  );
  const eventWhere = scopedSelectionWhere(
    teamId,
    selection
      ? [{ column: "resolution_id", values: selection.resolutionIds }]
      : undefined
  );
  const [
    organizationRows,
    claimRows,
    identifierRows,
    resolutionRows,
    bindingRows,
    conflictRows,
    eventRows,
    relations,
    profileRows
  ] = await Promise.all([
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organizations${organizationWhere.sql}
       ORDER BY team_id, created_at, id`,
      organizationWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_identity_claims${claimWhere.sql}
       ORDER BY team_id, owner_id, resolution_id, ordinal`,
      claimWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_accepted_identifiers${identifierWhere.sql}
       ORDER BY team_id, created_at, id`,
      identifierWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_identity_resolutions${resolutionWhere.sql}
       ORDER BY team_id, owner_id, created_at, id`,
      resolutionWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_source_bindings${bindingWhere.sql}
       ORDER BY team_id, owner_id, created_at, id`,
      bindingWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_identity_conflicts${conflictWhere.sql}
       ORDER BY team_id, owner_id, created_at, id`,
      conflictWhere.values
    ),
    queryRows<Record<string, unknown>>(
      source,
      `SELECT * FROM organization_identity_events${eventWhere.sql}
       ORDER BY team_id, owner_id, resolution_id, sequence_no`,
      eventWhere.values
    ),
    loadRelations(source, secrets, teamId, selection),
    queryRows<Record<string, unknown>>(
      source,
      "SELECT * FROM organization_identity_authority_profiles"
    )
  ]);

  const profiles = new Map<string, OrganizationIdentityAuthorityProfile>();
  for (const row of profileRows) {
    const createdAt = iso(row.created_at);
    const code = String(row.profile_code);
    const version = String(row.profile_version);
    const profile = trustedProfile(code, version);
    const expected = profileStorage(profile, createdAt, secrets);
    const actual = {
      profile_code: code,
      profile_version: version,
      canonical_json: String(row.canonical_json),
      profile_hash: String(row.profile_hash),
      profile_mac: String(row.profile_mac),
      created_at: createdAt,
      row_mac: String(row.row_mac)
    };
    if (canonical(actual) !== canonical(expected)) {
      configurationError("持久化 AuthorityProfile 与受控注册表不一致");
    }
    profiles.set(`${code}\u0000${version}`, profile);
  }

  const organizations = organizationRows.map((row): Organization => {
    const base = verifyStoredRow("organizations", row, secrets);
    const team = String(base.team_id);
    const id = String(base.id);
    return {
      id,
      teamId: team,
      scopeType: String(base.scope_type) as "team",
      scopeId: String(base.scope_id),
      status: String(base.status) as "active",
      legalName: decryptField(
        String(base.legal_name_encrypted),
        secrets.fieldEncryptionKey,
        fieldAad({
          table: "organizations",
          teamId: team,
          rowId: id,
          field: "legal_name"
        })
      ),
      normalizedName: decryptField(
        String(base.normalized_name_encrypted),
        secrets.fieldEncryptionKey,
        fieldAad({
          table: "organizations",
          teamId: team,
          rowId: id,
          field: "normalized_name"
        })
      ),
      organizationHash: String(base.organization_hash),
      createdAt: iso(base.created_at)
    };
  });

  const claims = claimRows.map((row): OrganizationIdentityClaim => {
    const base = verifyStoredRow(
      "organization_identity_claims",
      row,
      secrets
    );
    const team = String(base.team_id);
    const owner = String(base.owner_id);
    const id = String(base.id);
    const resolutionId = String(base.resolution_id);
    const ordinal = Number(base.ordinal);
    const aad = (field: string) => fieldAad({
      table: "organization_identity_claims",
      teamId: team,
      ownerId: owner,
      rowId: id,
      parentId: resolutionId,
      field,
      ordinal
    });
    return {
      id,
      resolutionId,
      teamId: team,
      ownerId: owner,
      rawRecordId: String(base.raw_record_id),
      ordinal,
      kind: String(base.kind) as OrganizationIdentityClaim["kind"],
      originalValue: decryptField(
        String(base.original_value_encrypted),
        secrets.fieldEncryptionKey,
        aad("original_value")
      ),
      normalizedValue: decryptField(
        String(base.normalized_value_encrypted),
        secrets.fieldEncryptionKey,
        aad("normalized_value")
      ),
      scheme: String(base.scheme),
      jurisdiction: String(base.jurisdiction),
      entityType: String(base.entity_type) as
        OrganizationIdentityClaim["entityType"],
      subjectRef: decryptField(
        String(base.subject_ref_encrypted),
        secrets.fieldEncryptionKey,
        aad("subject_ref")
      ),
      classification: String(base.classification) as
        OrganizationIdentityClaim["classification"],
      normalizerVersion: String(base.normalizer_version),
      validatorVersion: String(base.validator_version),
      authorityProfileCode: String(base.authority_profile_code),
      observedAt: iso(base.observed_at),
      claimHash: String(base.claim_hash),
      claimFactHash: String(base.claim_fact_hash),
      createdAt: iso(base.created_at)
    };
  });

  const identifiers = identifierRows.map((
    row
  ): OrganizationAcceptedIdentifier => {
    const base = verifyStoredRow(
      "organization_accepted_identifiers",
      row,
      secrets
    );
    const team = String(base.team_id);
    const id = String(base.id);
    const owner = String(base.source_owner_id);
    return {
      id,
      organizationId: String(base.organization_id),
      teamId: team,
      kind: String(base.kind) as OrganizationAcceptedIdentifier["kind"],
      scheme: String(base.scheme),
      jurisdiction: String(base.jurisdiction),
      normalizedValue: decryptField(
        String(base.normalized_value_encrypted),
        secrets.fieldEncryptionKey,
        fieldAad({
          table: "organization_accepted_identifiers",
          teamId: team,
          ownerId: owner,
          rowId: id,
          parentId: String(base.organization_id),
          field: "normalized_value",
          role: String(base.kind)
        })
      ),
      normalizedValueHash: String(base.normalized_value_hash),
      sourceClaimId: String(base.source_claim_id),
      sourceRawRecordId: String(base.source_raw_record_id),
      sourceOwnerId: owner,
      authorityProfileCode: String(base.authority_profile_code),
      authorityProfileVersion: String(base.authority_profile_version),
      status: String(base.status) as "active",
      identifierHash: String(base.identifier_hash),
      createdAt: iso(base.created_at)
    };
  });

  const bindings = bindingRows.map((row): OrganizationSourceBinding => {
    const base = verifyStoredRow(
      "organization_source_bindings",
      row,
      secrets
    );
    return {
      id: String(base.id),
      organizationId: String(base.organization_id),
      resolutionId: String(base.resolution_id),
      teamId: String(base.team_id),
      ownerId: String(base.owner_id),
      rawRecordId: String(base.raw_record_id),
      status: String(base.status) as "active",
      bindingHash: String(base.binding_hash),
      createdAt: iso(base.created_at)
    };
  });

  const conflicts = conflictRows.map((row): OrganizationIdentityConflict => {
    const base = verifyStoredRow(
      "organization_identity_conflicts",
      row,
      secrets
    );
    const team = String(base.team_id);
    const owner = String(base.owner_id);
    const id = String(base.id);
    const organizationRelations = relations.conflictOrganizations.filter(
      (item) =>
        item.conflictId === id
        && item.teamId === team
        && item.ownerId === owner
    );
    const keyRelations = relations.conflictKeys.filter((item) =>
      item.conflictId === id
      && item.teamId === team
      && item.ownerId === owner
    );
    return {
      id,
      resolutionId: String(base.resolution_id),
      teamId: team,
      ownerId: owner,
      rawRecordId: String(base.raw_record_id),
      conflictType: String(base.conflict_type) as
        OrganizationIdentityConflict["conflictType"],
      organizationIds: [...new Set(
        organizationRelations.map((item) => item.organizationId)
      )].sort(),
      identifierKeys: keyRelations.map((item) => item.identifierKey).sort(),
      status: String(base.status) as "open",
      relationHash: String(base.relation_hash),
      conflictHash: String(base.conflict_hash),
      createdAt: iso(base.created_at)
    };
  });

  const resolutions = resolutionRows.map((
    row
  ): OrganizationIdentityResolution => {
    const base = verifyStoredRow(
      "organization_identity_resolutions",
      row,
      secrets
    );
    const team = String(base.team_id);
    const owner = String(base.owner_id);
    const id = String(base.id);
    const identifierRelations = relations.resolutionIdentifiers.filter(
      (item) =>
        item.resolutionId === id
        && item.teamId === team
        && item.ownerId === owner
    );
    const bindingRelations = relations.resolutionBindings.filter((item) =>
      item.resolutionId === id
      && item.teamId === team
      && item.ownerId === owner
    );
    const conflict = conflicts.find((item) =>
      item.resolutionId === id
      && item.teamId === team
      && item.ownerId === owner
    );
    return {
      id,
      teamId: team,
      ownerId: owner,
      rawRecordId: String(base.raw_record_id),
      rawArtifactHash: String(base.raw_artifact_hash),
      processingKeyHash: String(base.processing_key_hash),
      claimHash: String(base.claim_hash),
      resolverContractVersion: String(base.resolver_contract_version) as
        typeof ORGANIZATION_STRONG_IDENTITY_CONTRACT,
      parserVersion: String(base.parser_version),
      normalizerVersion: String(base.normalizer_version),
      authorityProfileCode: String(base.authority_profile_code),
      authorityProfileVersion: String(base.authority_profile_version),
      authorityProfileHash: String(base.authority_profile_hash),
      result: String(base.result) as OrganizationIdentityResolution["result"],
      decisionReasonCode: String(base.decision_reason_code),
      organizationId: String(base.organization_id),
      bindingId: bindingRelations[0]?.bindingId || "",
      conflictId: conflict?.id || "",
      matchedIdentifierIds: identifierRelations
        .filter((item) =>
          item.role === "matched_existing"
          || item.role === "accepted_existing"
        )
        .map((item) => item.identifierId)
        .sort(),
      acceptedIdentifierIds: identifierRelations
        .filter((item) =>
          item.role === "accepted_existing" || item.role === "accepted_new"
        )
        .map((item) => item.identifierId)
        .sort(),
      bindingRelationRole: bindingRelations[0]?.role || "",
      relationHash: String(base.relation_hash),
      eventCount: Number(base.event_count),
      eventTailHash: String(base.event_tail_hash),
      resolutionHash: String(base.resolution_hash),
      createdAt: iso(base.created_at)
    };
  });

  const events = eventRows.map((row): OrganizationIdentityEvent => {
    const base = verifyStoredRow(
      "organization_identity_events",
      row,
      secrets
    );
    return {
      id: String(base.id),
      resolutionId: String(base.resolution_id),
      teamId: String(base.team_id),
      ownerId: String(base.owner_id),
      sequence: Number(base.sequence_no),
      eventType: String(base.event_type) as
        OrganizationIdentityEvent["eventType"],
      organizationId: String(base.organization_id),
      detailHash: String(base.detail_hash),
      previousEventHash: String(base.previous_event_hash),
      eventHash: String(base.event_hash),
      createdAt: iso(base.created_at)
    };
  });

  for (const resolution of resolutions) {
    const profile = profiles.get(
      `${resolution.authorityProfileCode}\u0000`
      + resolution.authorityProfileVersion
    );
    if (!profile
      || organizationIdentityAuthorityProfileHash(profile)
        !== resolution.authorityProfileHash) {
      integrityError("Resolution AuthorityProfile 引用或摘要无效");
    }
    const expectedRelations = organizationIdentityResolutionRelations(
      resolution
    );
    const actualIdentifiers = relations.resolutionIdentifiers
      .filter((item) =>
        item.resolutionId === resolution.id
        && item.teamId === resolution.teamId
        && item.ownerId === resolution.ownerId
      )
      .map((item) => ({
        identifierId: item.identifierId,
        role: item.role,
        ordinal: item.ordinal
      }));
    const actualBindings = relations.resolutionBindings
      .filter((item) =>
        item.resolutionId === resolution.id
        && item.teamId === resolution.teamId
        && item.ownerId === resolution.ownerId
      )
      .map((item) => ({
        bindingId: item.bindingId,
        role: item.role,
        ordinal: item.ordinal
      }));
    if (canonical(expectedRelations) !== canonical({
      identifiers: actualIdentifiers,
      bindings: actualBindings
    })
      || resolution.relationHash
        !== organizationIdentityResolutionRelationHash(
          resolution,
          secrets.factIntegritySecret
        )) {
      integrityError("Resolution 关系角色或摘要不一致");
    }
  }

  for (const conflict of conflicts) {
    const actual = {
      organizations: relations.conflictOrganizations
        .filter((item) =>
          item.conflictId === conflict.id
          && item.teamId === conflict.teamId
          && item.ownerId === conflict.ownerId
        )
        .map((item) => ({
          organizationId: item.organizationId,
          role: item.role,
          ordinal: item.ordinal
        })),
      keys: relations.conflictKeys
        .filter((item) =>
          item.conflictId === conflict.id
          && item.teamId === conflict.teamId
          && item.ownerId === conflict.ownerId
        )
        .map((item) => ({
          identifierKey: item.identifierKey,
          keyType: item.keyType,
          ordinal: item.ordinal
        }))
    };
    if (conflict.relationHash
      !== organizationIdentityConflictRelationHash(
        actual,
        secrets.factIntegritySecret
      )) {
      integrityError("Conflict 关系摘要不一致");
    }
  }

  const state = {
    organizations,
    organizationIdentityClaims: claims,
    organizationAcceptedIdentifiers: identifiers,
    organizationIdentityResolutions: resolutions,
    organizationSourceBindings: bindings,
    organizationIdentityConflicts: conflicts,
    organizationIdentityEvents: events
  };
  validateOrganizationIdentityFacts({
    ...(state as CrmStore),
    prospectSourceRawRecords: rawRecords
      || await loadRawRecords(source, teamId)
  }, secrets.factIntegritySecret);
  return state;
}
