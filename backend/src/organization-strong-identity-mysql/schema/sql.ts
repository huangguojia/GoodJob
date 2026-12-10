// 表结构字面量与常量（SCHEMA_SQL / IDENTITY_SCHEMA / RAW_RECORD_SCHEMA）
import mysql from "mysql2/promise";
import type {
  OrganizationIdentityAuthorityProfile,
  ResolveOrganizationStrongIdentityPersistedInput,
  ResolveOrganizationStrongIdentityResult
} from "../../organization-strong-identity.js";
import type { CrmStore } from "../../store.js";
import type {
  Organization,
  OrganizationAcceptedIdentifier,
  OrganizationIdentityClaim,
  OrganizationIdentityConflict,
  OrganizationIdentityEvent,
  OrganizationIdentityResolution,
  OrganizationSourceBinding,
  ProspectSourceRawRecord
} from "../../types.js";

export const PERSISTENCE_SCHEMA_VERSION = "organization-identity-mysql-v1";

export const CANONICAL_VERSION = "canonical-json-v1";

export const ENVELOPE_VERSION = "organization-identity-field-v1";

export const HKDF_VERSION = "hkdf-sha256-v1";

export const KEY_VERSION = "v1";

export const SCHEMA_LOCK = "goodjob_organization_identity_schema_v1";

export const FROZEN_TABLE_ENGINE = "InnoDB";

export const HKDF_SALT = Buffer.from("goodjob-organization-identity-v1", "utf8");

export const IDENTITY_TABLES = [
  "organizations",
  "organization_identity_claims",
  "organization_accepted_identifiers",
  "organization_identity_resolutions",
  "organization_source_bindings",
  "organization_identity_conflicts",
  "organization_identity_events",
  "organization_identity_contract_metadata",
  "organization_identity_team_guards",
  "organization_identity_authority_profiles",
  "organization_identity_resolution_identifiers",
  "organization_identity_resolution_bindings",
  "organization_identity_conflict_organizations",
  "organization_identity_conflict_keys"
] as const;

export const IDENTITY_STATE_TABLES = IDENTITY_TABLES.filter(
  (table) => table !== "organization_identity_contract_metadata"
);

export type QuerySource = Pick<mysql.Pool | mysql.PoolConnection, "query">;

export type IdentitySecrets = {
  rawEnvelopeSecret: string;
  processingSecret: string;
  deterministicIdSecret: string;
  identifierLookupSecret: string;
  fieldEncryptionKey: Buffer;
  factIntegrityKey: Buffer;
  factIntegritySecret: string;
};

type NamedDuplicateRecoveryAction =
  | "processing_key"
  | "identifier_lookup"
  | "active_binding";

export type NamedDuplicateRecoveryRule = {
  table: string;
  constraint: string;
  action: NamedDuplicateRecoveryAction;
};

export const NAMED_DUPLICATE_RECOVERY_RULES: readonly NamedDuplicateRecoveryRule[] = [
  {
    table: "organization_identity_resolutions",
    constraint: "uk_oi_resolution_processing",
    action: "processing_key"
  },
  {
    table: "organization_accepted_identifiers",
    constraint: "uk_oi_identifier_lookup",
    action: "identifier_lookup"
  },
  {
    table: "organization_source_bindings",
    constraint: "uk_oi_binding_active_raw",
    action: "active_binding"
  }
];

export const duplicateWriteTables = new WeakMap<object, string>();

export const identityCacheVersions = new WeakMap<CrmStore, Map<string, number>>();

export type OrganizationIdentityTeamCacheStatus =
  | "fresh"
  | "stale"
  | "unavailable";

export const identityCacheStatuses = new WeakMap<
  CrmStore,
  Map<string, OrganizationIdentityTeamCacheStatus>
>();

export type OrganizationIdentityState = {
  organizations: Organization[];
  organizationIdentityClaims: OrganizationIdentityClaim[];
  organizationAcceptedIdentifiers: OrganizationAcceptedIdentifier[];
  organizationIdentityResolutions: OrganizationIdentityResolution[];
  organizationSourceBindings: OrganizationSourceBinding[];
  organizationIdentityConflicts: OrganizationIdentityConflict[];
  organizationIdentityEvents: OrganizationIdentityEvent[];
};

export type StoredRelationRows = {
  resolutionIdentifiers: Array<{
    resolutionId: string;
    teamId: string;
    ownerId: string;
    identifierId: string;
    role: "matched_existing" | "accepted_existing" | "accepted_new";
    ordinal: number;
  }>;
  resolutionBindings: Array<{
    resolutionId: string;
    teamId: string;
    ownerId: string;
    bindingId: string;
    role: "reused_existing" | "created_new";
    ordinal: number;
  }>;
  conflictOrganizations: Array<{
    conflictId: string;
    teamId: string;
    ownerId: string;
    organizationId: string;
    role: "identifier_match" | "existing_binding";
    ordinal: number;
  }>;
  conflictKeys: Array<{
    conflictId: string;
    teamId: string;
    ownerId: string;
    identifierKey: string;
    keyType: "identifier_exact" | "identifier_slot" | "raw_binding";
    ordinal: number;
  }>;
};

export const EMPTY_STATE: OrganizationIdentityState = {
  organizations: [],
  organizationIdentityClaims: [],
  organizationAcceptedIdentifiers: [],
  organizationIdentityResolutions: [],
  organizationSourceBindings: [],
  organizationIdentityConflicts: [],
  organizationIdentityEvents: []
};

export type IdentityStateSelection = {
  organizationIds: readonly string[];
  claimIds: readonly string[];
  identifierIds: readonly string[];
  resolutionIds: readonly string[];
  bindingIds: readonly string[];
  conflictIds: readonly string[];
};

export type RawRecordScope = {
  ownerId: string;
  recordId: string;
};

export type IdentityDecisionClosure = {
  rawRecords: ProspectSourceRawRecord[];
  state: OrganizationIdentityState;
};

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value as Record<string, unknown>)) {
    deepFreeze(nested);
  }
  return Object.freeze(value);
}

export function frozenPersistedInput(
  input: ResolveOrganizationStrongIdentityPersistedInput
) {
  const snapshot = structuredClone(input);
  const resolvedAt = new Date(snapshot.resolvedAt);
  if (Number.isFinite(resolvedAt.getTime())) {
    snapshot.resolvedAt = resolvedAt.toISOString();
  }
  return deepFreeze(snapshot);
}

export function frozenAuthorityProfile(
  profile: OrganizationIdentityAuthorityProfile
) {
  return deepFreeze(structuredClone(profile));
}

export const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS organization_identity_contract_metadata (
    id TINYINT PRIMARY KEY,
    resolver_contract_version VARCHAR(80) NOT NULL,
    persistence_schema_version VARCHAR(80) NOT NULL,
    canonical_version VARCHAR(40) NOT NULL,
    hash_algorithm VARCHAR(40) NOT NULL,
    encryption_algorithm VARCHAR(80) NOT NULL,
    envelope_version VARCHAR(80) NOT NULL,
    hkdf_version VARCHAR(80) NOT NULL,
    deterministic_id_version VARCHAR(80) NOT NULL,
    key_fingerprints_json TEXT NOT NULL,
    raw_key_fingerprint CHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    metadata_mac CHAR(64) NOT NULL,
    CONSTRAINT chk_oi_metadata_singleton CHECK (id = 1),
    CONSTRAINT chk_oi_metadata_status CHECK (status = 'active')
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_team_guards (
    team_id VARCHAR(64) PRIMARY KEY,
    guard_version BIGINT NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    CONSTRAINT chk_oi_team_guard_version CHECK (guard_version >= 1)
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_authority_profiles (
    profile_code VARCHAR(120) NOT NULL,
    profile_version VARCHAR(80) NOT NULL,
    canonical_json MEDIUMTEXT NOT NULL,
    profile_hash CHAR(64) NOT NULL,
    profile_mac CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    PRIMARY KEY (profile_code, profile_version)
  )`,
  `CREATE TABLE IF NOT EXISTS organizations (
    id VARCHAR(90) PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL,
    scope_type VARCHAR(20) NOT NULL,
    scope_id VARCHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL,
    legal_name_encrypted MEDIUMTEXT NOT NULL,
    normalized_name_encrypted MEDIUMTEXT NOT NULL,
    organization_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_organization_team_id(team_id, id),
    CONSTRAINT chk_oi_organization_scope
      CHECK (scope_type = 'team' AND scope_id = team_id),
    CONSTRAINT chk_oi_organization_status CHECK (status = 'active')
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_resolutions (
    id VARCHAR(90) PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    raw_record_id VARCHAR(90) NOT NULL,
    raw_artifact_hash CHAR(64) NOT NULL,
    processing_key_hash CHAR(64) NOT NULL,
    claim_hash CHAR(64) NOT NULL,
    resolver_contract_version VARCHAR(80) NOT NULL,
    parser_version VARCHAR(200) NOT NULL,
    normalizer_version VARCHAR(200) NOT NULL,
    authority_profile_code VARCHAR(120) NOT NULL,
    authority_profile_version VARCHAR(80) NOT NULL,
    authority_profile_hash CHAR(64) NOT NULL,
    result VARCHAR(40) NOT NULL,
    decision_reason_code VARCHAR(120) NOT NULL,
    organization_id VARCHAR(90) NOT NULL,
    binding_id VARCHAR(90) NOT NULL,
    conflict_id VARCHAR(90) NOT NULL,
    relation_hash CHAR(64) NOT NULL,
    event_count INT NOT NULL,
    event_tail_hash CHAR(64) NOT NULL,
    resolution_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_resolution_team_owner_id(team_id, owner_id, id),
    UNIQUE KEY uk_oi_resolution_processing(
      team_id, owner_id, processing_key_hash
    ),
    CONSTRAINT fk_oi_resolution_raw
      FOREIGN KEY (team_id, owner_id, raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_resolution_result CHECK (
      result IN ('new_entity','exact_match','insufficient_identity','conflict')
    ),
    CONSTRAINT chk_oi_resolution_events CHECK (event_count >= 1)
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_claims (
    id VARCHAR(90) PRIMARY KEY,
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    raw_record_id VARCHAR(90) NOT NULL,
    ordinal INT NOT NULL,
    kind VARCHAR(40) NOT NULL,
    original_value_encrypted MEDIUMTEXT NOT NULL,
    normalized_value_encrypted MEDIUMTEXT NOT NULL,
    scheme VARCHAR(200) NOT NULL,
    jurisdiction VARCHAR(40) NOT NULL,
    entity_type VARCHAR(40) NOT NULL,
    subject_ref_encrypted MEDIUMTEXT NOT NULL,
    classification VARCHAR(60) NOT NULL,
    normalizer_version VARCHAR(200) NOT NULL,
    validator_version VARCHAR(200) NOT NULL,
    authority_profile_code VARCHAR(120) NOT NULL,
    observed_at DATETIME(3) NOT NULL,
    claim_hash CHAR(64) NOT NULL,
    claim_fact_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_claim_team_owner_id(team_id, owner_id, id),
    UNIQUE KEY uk_oi_claim_resolution_ordinal(
      team_id, owner_id, resolution_id, ordinal
    ),
    CONSTRAINT fk_oi_claim_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_claim_raw
      FOREIGN KEY (team_id, owner_id, raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_claim_ordinal CHECK (ordinal >= 1)
  )`,
  `CREATE TABLE IF NOT EXISTS organization_accepted_identifiers (
    id VARCHAR(90) PRIMARY KEY,
    organization_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    kind VARCHAR(40) NOT NULL,
    scheme VARCHAR(200) NOT NULL,
    jurisdiction VARCHAR(40) NOT NULL,
    normalized_value_encrypted MEDIUMTEXT NOT NULL,
    normalized_value_hash CHAR(64) NOT NULL,
    source_claim_id VARCHAR(90) NOT NULL,
    source_raw_record_id VARCHAR(90) NOT NULL,
    source_owner_id VARCHAR(64) NOT NULL,
    authority_profile_code VARCHAR(120) NOT NULL,
    authority_profile_version VARCHAR(80) NOT NULL,
    status VARCHAR(20) NOT NULL,
    identifier_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_identifier_team_id(team_id, id),
    UNIQUE KEY uk_oi_identifier_lookup(
      team_id, kind, scheme, jurisdiction, normalized_value_hash
    ),
    CONSTRAINT fk_oi_identifier_organization
      FOREIGN KEY (team_id, organization_id)
      REFERENCES organizations(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_identifier_claim
      FOREIGN KEY (team_id, source_owner_id, source_claim_id)
      REFERENCES organization_identity_claims(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_identifier_raw
      FOREIGN KEY (team_id, source_owner_id, source_raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_identifier_status CHECK (status = 'active')
  )`,
  `CREATE TABLE IF NOT EXISTS organization_source_bindings (
    id VARCHAR(90) PRIMARY KEY,
    organization_id VARCHAR(90) NOT NULL,
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    raw_record_id VARCHAR(90) NOT NULL,
    status VARCHAR(20) NOT NULL,
    binding_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_binding_team_owner_id(team_id, owner_id, id),
    UNIQUE KEY uk_oi_binding_active_raw(
      team_id, owner_id, raw_record_id, status
    ),
    CONSTRAINT fk_oi_binding_organization
      FOREIGN KEY (team_id, organization_id)
      REFERENCES organizations(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_binding_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_binding_raw
      FOREIGN KEY (team_id, owner_id, raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_binding_status CHECK (status = 'active')
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_conflicts (
    id VARCHAR(90) PRIMARY KEY,
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    raw_record_id VARCHAR(90) NOT NULL,
    conflict_type VARCHAR(60) NOT NULL,
    status VARCHAR(20) NOT NULL,
    relation_hash CHAR(64) NOT NULL,
    conflict_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_conflict_team_owner_id(team_id, owner_id, id),
    UNIQUE KEY uk_oi_conflict_resolution(
      team_id, owner_id, resolution_id
    ),
    CONSTRAINT fk_oi_conflict_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_conflict_raw
      FOREIGN KEY (team_id, owner_id, raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_conflict_status CHECK (status = 'open')
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_events (
    id VARCHAR(90) PRIMARY KEY,
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    sequence_no INT NOT NULL,
    event_type VARCHAR(60) NOT NULL,
    organization_id VARCHAR(90) NOT NULL,
    detail_hash CHAR(64) NOT NULL,
    previous_event_hash CHAR(64) NOT NULL,
    event_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_oi_event_team_owner_id(team_id, owner_id, id),
    UNIQUE KEY uk_oi_event_resolution_sequence(
      team_id, owner_id, resolution_id, sequence_no
    ),
    CONSTRAINT fk_oi_event_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_event_sequence CHECK (sequence_no >= 1)
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_resolution_identifiers (
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    ordinal INT NOT NULL,
    identifier_id VARCHAR(90) NOT NULL,
    relation_role VARCHAR(40) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    PRIMARY KEY (team_id, owner_id, resolution_id, ordinal),
    UNIQUE KEY uk_oi_resolution_identifier_role(
      team_id, owner_id, resolution_id, identifier_id, relation_role
    ),
    CONSTRAINT fk_oi_resolution_identifier_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_resolution_identifier_identifier
      FOREIGN KEY (team_id, identifier_id)
      REFERENCES organization_accepted_identifiers(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_resolution_identifier_ordinal CHECK (ordinal >= 1),
    CONSTRAINT chk_oi_resolution_identifier_role CHECK (
      relation_role IN (
        'matched_existing','accepted_existing','accepted_new'
      )
    )
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_resolution_bindings (
    resolution_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    ordinal INT NOT NULL,
    binding_id VARCHAR(90) NOT NULL,
    relation_role VARCHAR(40) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    PRIMARY KEY (team_id, owner_id, resolution_id, ordinal),
    UNIQUE KEY uk_oi_resolution_binding_role(
      team_id, owner_id, resolution_id, binding_id, relation_role
    ),
    CONSTRAINT fk_oi_resolution_binding_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_resolution_binding_binding
      FOREIGN KEY (team_id, owner_id, binding_id)
      REFERENCES organization_source_bindings(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_resolution_binding_ordinal CHECK (ordinal >= 1),
    CONSTRAINT chk_oi_resolution_binding_role CHECK (
      relation_role IN ('reused_existing','created_new')
    )
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_conflict_organizations (
    conflict_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    ordinal INT NOT NULL,
    organization_id VARCHAR(90) NOT NULL,
    relation_role VARCHAR(40) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    PRIMARY KEY (team_id, owner_id, conflict_id, ordinal),
    CONSTRAINT fk_oi_conflict_organization_conflict
      FOREIGN KEY (team_id, owner_id, conflict_id)
      REFERENCES organization_identity_conflicts(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_oi_conflict_organization_organization
      FOREIGN KEY (team_id, organization_id)
      REFERENCES organizations(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_conflict_organization_ordinal CHECK (ordinal >= 1),
    CONSTRAINT chk_oi_conflict_organization_role CHECK (
      relation_role IN ('identifier_match','existing_binding')
    )
  )`,
  `CREATE TABLE IF NOT EXISTS organization_identity_conflict_keys (
    conflict_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    ordinal INT NOT NULL,
    key_type VARCHAR(40) NOT NULL,
    identifier_key_encrypted MEDIUMTEXT NOT NULL,
    identifier_key_hash CHAR(64) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    PRIMARY KEY (team_id, owner_id, conflict_id, ordinal),
    CONSTRAINT fk_oi_conflict_key_conflict
      FOREIGN KEY (team_id, owner_id, conflict_id)
      REFERENCES organization_identity_conflicts(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_oi_conflict_key_ordinal CHECK (ordinal >= 1),
    CONSTRAINT chk_oi_conflict_key_type CHECK (
      key_type IN ('identifier_exact','identifier_slot','raw_binding')
    )
  )`
].map((sql) => `${sql} ENGINE=${FROZEN_TABLE_ENGINE}`);

type SchemaIndex = {
  name: string;
  unique: boolean;
  columns: readonly string[];
};

type SchemaForeignKey = {
  name: string;
  columns: readonly string[];
  referencedTable: string;
  referencedColumns: readonly string[];
};

type SchemaCheck = {
  name: string;
  clause: string;
};

export type TableSchemaManifest = {
  columns: readonly (readonly [name: string, columnType: string])[];
  indexes: readonly SchemaIndex[];
  foreignKeys?: readonly SchemaForeignKey[];
  checks?: readonly SchemaCheck[];
};

function schemaIndex(
  name: string,
  unique: boolean,
  ...columns: string[]
): SchemaIndex {
  return { name, unique, columns };
}

function schemaForeignKey(
  name: string,
  columns: string[],
  referencedTable: string,
  referencedColumns: string[]
): SchemaForeignKey {
  return { name, columns, referencedTable, referencedColumns };
}

function schemaCheck(name: string, clause: string): SchemaCheck {
  return { name, clause };
}

export const RAW_RECORD_SCHEMA: TableSchemaManifest = {
  columns: [
    ["id", "varchar(90)"],
    ["team_id", "varchar(64)"],
    ["owner_id", "varchar(64)"],
    ["provider_code", "varchar(80)"],
    ["connection_id", "varchar(100)"],
    ["endpoint_code", "varchar(100)"],
    ["source_identity_hash", "char(64)"],
    ["artifact_hash", "char(64)"],
    ["envelope_version", "varchar(40)"],
    ["encrypted_envelope", "mediumtext"],
    ["envelope_hash", "char(64)"],
    ["first_observed_at", "datetime(3)"],
    ["record_hash", "char(64)"],
    ["created_at", "datetime(3)"]
  ],
  indexes: [
    schemaIndex("PRIMARY", true, "id"),
    schemaIndex("uk_ps_raw_record_team_id", true, "team_id", "id"),
    schemaIndex(
      "uk_ps_raw_record_team_owner_id",
      true,
      "team_id",
      "owner_id",
      "id"
    ),
    schemaIndex(
      "uk_ps_raw_record_version",
      true,
      "team_id",
      "owner_id",
      "provider_code",
      "connection_id",
      "endpoint_code",
      "source_identity_hash",
      "artifact_hash"
    )
  ],
  checks: [
    schemaCheck(
      "chk_ps_raw_record_envelope_version",
      "(envelope_version = 'provider-raw-v1')"
    )
  ]
};

export const IDENTITY_SCHEMA: Record<
  (typeof IDENTITY_TABLES)[number],
  TableSchemaManifest
> = {
  organization_identity_contract_metadata: {
    columns: [
      ["id", "tinyint"],
      ["resolver_contract_version", "varchar(80)"],
      ["persistence_schema_version", "varchar(80)"],
      ["canonical_version", "varchar(40)"],
      ["hash_algorithm", "varchar(40)"],
      ["encryption_algorithm", "varchar(80)"],
      ["envelope_version", "varchar(80)"],
      ["hkdf_version", "varchar(80)"],
      ["deterministic_id_version", "varchar(80)"],
      ["key_fingerprints_json", "text"],
      ["raw_key_fingerprint", "char(64)"],
      ["status", "varchar(20)"],
      ["created_at", "datetime(3)"],
      ["metadata_mac", "char(64)"]
    ],
    indexes: [schemaIndex("PRIMARY", true, "id")],
    checks: [
      schemaCheck("chk_oi_metadata_singleton", "(id = 1)"),
      schemaCheck("chk_oi_metadata_status", "(status = 'active')")
    ]
  },
  organization_identity_team_guards: {
    columns: [
      ["team_id", "varchar(64)"],
      ["guard_version", "bigint"],
      ["updated_at", "datetime(3)"]
    ],
    indexes: [schemaIndex("PRIMARY", true, "team_id")],
    checks: [
      schemaCheck("chk_oi_team_guard_version", "(guard_version >= 1)")
    ]
  },
  organization_identity_authority_profiles: {
    columns: [
      ["profile_code", "varchar(120)"],
      ["profile_version", "varchar(80)"],
      ["canonical_json", "mediumtext"],
      ["profile_hash", "char(64)"],
      ["profile_mac", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "profile_code", "profile_version")
    ]
  },
  organizations: {
    columns: [
      ["id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["scope_type", "varchar(20)"],
      ["scope_id", "varchar(64)"],
      ["status", "varchar(20)"],
      ["legal_name_encrypted", "mediumtext"],
      ["normalized_name_encrypted", "mediumtext"],
      ["organization_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex("uk_oi_organization_team_id", true, "team_id", "id")
    ],
    checks: [
      schemaCheck(
        "chk_oi_organization_scope",
        "((scope_type = 'team') AND (scope_id = team_id))"
      ),
      schemaCheck("chk_oi_organization_status", "(status = 'active')")
    ]
  },
  organization_identity_resolutions: {
    columns: [
      ["id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["raw_record_id", "varchar(90)"],
      ["raw_artifact_hash", "char(64)"],
      ["processing_key_hash", "char(64)"],
      ["claim_hash", "char(64)"],
      ["resolver_contract_version", "varchar(80)"],
      ["parser_version", "varchar(200)"],
      ["normalizer_version", "varchar(200)"],
      ["authority_profile_code", "varchar(120)"],
      ["authority_profile_version", "varchar(80)"],
      ["authority_profile_hash", "char(64)"],
      ["result", "varchar(40)"],
      ["decision_reason_code", "varchar(120)"],
      ["organization_id", "varchar(90)"],
      ["binding_id", "varchar(90)"],
      ["conflict_id", "varchar(90)"],
      ["relation_hash", "char(64)"],
      ["event_count", "int"],
      ["event_tail_hash", "char(64)"],
      ["resolution_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "fk_oi_resolution_raw",
        false,
        "team_id",
        "owner_id",
        "raw_record_id"
      ),
      schemaIndex(
        "uk_oi_resolution_processing",
        true,
        "team_id",
        "owner_id",
        "processing_key_hash"
      ),
      schemaIndex(
        "uk_oi_resolution_team_owner_id",
        true,
        "team_id",
        "owner_id",
        "id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_resolution_raw",
        ["team_id", "owner_id", "raw_record_id"],
        "prospect_source_raw_records",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [
      schemaCheck(
        "chk_oi_resolution_result",
        "(result IN ('new_entity','exact_match',"
          + "'insufficient_identity','conflict'))"
      ),
      schemaCheck("chk_oi_resolution_events", "(event_count >= 1)")
    ]
  },
  organization_identity_claims: {
    columns: [
      ["id", "varchar(90)"],
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["raw_record_id", "varchar(90)"],
      ["ordinal", "int"],
      ["kind", "varchar(40)"],
      ["original_value_encrypted", "mediumtext"],
      ["normalized_value_encrypted", "mediumtext"],
      ["scheme", "varchar(200)"],
      ["jurisdiction", "varchar(40)"],
      ["entity_type", "varchar(40)"],
      ["subject_ref_encrypted", "mediumtext"],
      ["classification", "varchar(60)"],
      ["normalizer_version", "varchar(200)"],
      ["validator_version", "varchar(200)"],
      ["authority_profile_code", "varchar(120)"],
      ["observed_at", "datetime(3)"],
      ["claim_hash", "char(64)"],
      ["claim_fact_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "fk_oi_claim_raw",
        false,
        "team_id",
        "owner_id",
        "raw_record_id"
      ),
      schemaIndex(
        "uk_oi_claim_resolution_ordinal",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "ordinal"
      ),
      schemaIndex(
        "uk_oi_claim_team_owner_id",
        true,
        "team_id",
        "owner_id",
        "id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_claim_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_claim_raw",
        ["team_id", "owner_id", "raw_record_id"],
        "prospect_source_raw_records",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [schemaCheck("chk_oi_claim_ordinal", "(ordinal >= 1)")]
  },
  organization_accepted_identifiers: {
    columns: [
      ["id", "varchar(90)"],
      ["organization_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["kind", "varchar(40)"],
      ["scheme", "varchar(200)"],
      ["jurisdiction", "varchar(40)"],
      ["normalized_value_encrypted", "mediumtext"],
      ["normalized_value_hash", "char(64)"],
      ["source_claim_id", "varchar(90)"],
      ["source_raw_record_id", "varchar(90)"],
      ["source_owner_id", "varchar(64)"],
      ["authority_profile_code", "varchar(120)"],
      ["authority_profile_version", "varchar(80)"],
      ["status", "varchar(20)"],
      ["identifier_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "fk_oi_identifier_claim",
        false,
        "team_id",
        "source_owner_id",
        "source_claim_id"
      ),
      schemaIndex(
        "fk_oi_identifier_organization",
        false,
        "team_id",
        "organization_id"
      ),
      schemaIndex(
        "fk_oi_identifier_raw",
        false,
        "team_id",
        "source_owner_id",
        "source_raw_record_id"
      ),
      schemaIndex(
        "uk_oi_identifier_lookup",
        true,
        "team_id",
        "kind",
        "scheme",
        "jurisdiction",
        "normalized_value_hash"
      ),
      schemaIndex("uk_oi_identifier_team_id", true, "team_id", "id")
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_identifier_organization",
        ["team_id", "organization_id"],
        "organizations",
        ["team_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_identifier_claim",
        ["team_id", "source_owner_id", "source_claim_id"],
        "organization_identity_claims",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_identifier_raw",
        ["team_id", "source_owner_id", "source_raw_record_id"],
        "prospect_source_raw_records",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [
      schemaCheck("chk_oi_identifier_status", "(status = 'active')")
    ]
  },
  organization_source_bindings: {
    columns: [
      ["id", "varchar(90)"],
      ["organization_id", "varchar(90)"],
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["raw_record_id", "varchar(90)"],
      ["status", "varchar(20)"],
      ["binding_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "fk_oi_binding_organization",
        false,
        "team_id",
        "organization_id"
      ),
      schemaIndex(
        "fk_oi_binding_resolution",
        false,
        "team_id",
        "owner_id",
        "resolution_id"
      ),
      schemaIndex(
        "uk_oi_binding_active_raw",
        true,
        "team_id",
        "owner_id",
        "raw_record_id",
        "status"
      ),
      schemaIndex(
        "uk_oi_binding_team_owner_id",
        true,
        "team_id",
        "owner_id",
        "id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_binding_organization",
        ["team_id", "organization_id"],
        "organizations",
        ["team_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_binding_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_binding_raw",
        ["team_id", "owner_id", "raw_record_id"],
        "prospect_source_raw_records",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [schemaCheck("chk_oi_binding_status", "(status = 'active')")]
  },
  organization_identity_conflicts: {
    columns: [
      ["id", "varchar(90)"],
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["raw_record_id", "varchar(90)"],
      ["conflict_type", "varchar(60)"],
      ["status", "varchar(20)"],
      ["relation_hash", "char(64)"],
      ["conflict_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "fk_oi_conflict_raw",
        false,
        "team_id",
        "owner_id",
        "raw_record_id"
      ),
      schemaIndex(
        "uk_oi_conflict_resolution",
        true,
        "team_id",
        "owner_id",
        "resolution_id"
      ),
      schemaIndex(
        "uk_oi_conflict_team_owner_id",
        true,
        "team_id",
        "owner_id",
        "id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_conflict_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_conflict_raw",
        ["team_id", "owner_id", "raw_record_id"],
        "prospect_source_raw_records",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [schemaCheck("chk_oi_conflict_status", "(status = 'open')")]
  },
  organization_identity_events: {
    columns: [
      ["id", "varchar(90)"],
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["sequence_no", "int"],
      ["event_type", "varchar(60)"],
      ["organization_id", "varchar(90)"],
      ["detail_hash", "char(64)"],
      ["previous_event_hash", "char(64)"],
      ["event_hash", "char(64)"],
      ["created_at", "datetime(3)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex("PRIMARY", true, "id"),
      schemaIndex(
        "uk_oi_event_resolution_sequence",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "sequence_no"
      ),
      schemaIndex(
        "uk_oi_event_team_owner_id",
        true,
        "team_id",
        "owner_id",
        "id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_event_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [schemaCheck("chk_oi_event_sequence", "(sequence_no >= 1)")]
  },
  organization_identity_resolution_identifiers: {
    columns: [
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["ordinal", "int"],
      ["identifier_id", "varchar(90)"],
      ["relation_role", "varchar(40)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex(
        "PRIMARY",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "ordinal"
      ),
      schemaIndex(
        "fk_oi_resolution_identifier_identifier",
        false,
        "team_id",
        "identifier_id"
      ),
      schemaIndex(
        "uk_oi_resolution_identifier_role",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "identifier_id",
        "relation_role"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_resolution_identifier_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_resolution_identifier_identifier",
        ["team_id", "identifier_id"],
        "organization_accepted_identifiers",
        ["team_id", "id"]
      )
    ],
    checks: [
      schemaCheck(
        "chk_oi_resolution_identifier_ordinal",
        "(ordinal >= 1)"
      ),
      schemaCheck(
        "chk_oi_resolution_identifier_role",
        "(relation_role IN "
          + "('matched_existing','accepted_existing','accepted_new'))"
      )
    ]
  },
  organization_identity_resolution_bindings: {
    columns: [
      ["resolution_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["ordinal", "int"],
      ["binding_id", "varchar(90)"],
      ["relation_role", "varchar(40)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex(
        "PRIMARY",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "ordinal"
      ),
      schemaIndex(
        "fk_oi_resolution_binding_binding",
        false,
        "team_id",
        "owner_id",
        "binding_id"
      ),
      schemaIndex(
        "uk_oi_resolution_binding_role",
        true,
        "team_id",
        "owner_id",
        "resolution_id",
        "binding_id",
        "relation_role"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_resolution_binding_resolution",
        ["team_id", "owner_id", "resolution_id"],
        "organization_identity_resolutions",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_resolution_binding_binding",
        ["team_id", "owner_id", "binding_id"],
        "organization_source_bindings",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [
      schemaCheck(
        "chk_oi_resolution_binding_ordinal",
        "(ordinal >= 1)"
      ),
      schemaCheck(
        "chk_oi_resolution_binding_role",
        "(relation_role IN ('reused_existing','created_new'))"
      )
    ]
  },
  organization_identity_conflict_organizations: {
    columns: [
      ["conflict_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["ordinal", "int"],
      ["organization_id", "varchar(90)"],
      ["relation_role", "varchar(40)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex(
        "PRIMARY",
        true,
        "team_id",
        "owner_id",
        "conflict_id",
        "ordinal"
      ),
      schemaIndex(
        "fk_oi_conflict_organization_organization",
        false,
        "team_id",
        "organization_id"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_conflict_organization_conflict",
        ["team_id", "owner_id", "conflict_id"],
        "organization_identity_conflicts",
        ["team_id", "owner_id", "id"]
      ),
      schemaForeignKey(
        "fk_oi_conflict_organization_organization",
        ["team_id", "organization_id"],
        "organizations",
        ["team_id", "id"]
      )
    ],
    checks: [
      schemaCheck(
        "chk_oi_conflict_organization_ordinal",
        "(ordinal >= 1)"
      ),
      schemaCheck(
        "chk_oi_conflict_organization_role",
        "(relation_role IN ('identifier_match','existing_binding'))"
      )
    ]
  },
  organization_identity_conflict_keys: {
    columns: [
      ["conflict_id", "varchar(90)"],
      ["team_id", "varchar(64)"],
      ["owner_id", "varchar(64)"],
      ["ordinal", "int"],
      ["key_type", "varchar(40)"],
      ["identifier_key_encrypted", "mediumtext"],
      ["identifier_key_hash", "char(64)"],
      ["row_mac", "char(64)"]
    ],
    indexes: [
      schemaIndex(
        "PRIMARY",
        true,
        "team_id",
        "owner_id",
        "conflict_id",
        "ordinal"
      )
    ],
    foreignKeys: [
      schemaForeignKey(
        "fk_oi_conflict_key_conflict",
        ["team_id", "owner_id", "conflict_id"],
        "organization_identity_conflicts",
        ["team_id", "owner_id", "id"]
      )
    ],
    checks: [
      schemaCheck("chk_oi_conflict_key_ordinal", "(ordinal >= 1)"),
      schemaCheck(
        "chk_oi_conflict_key_type",
        "(key_type IN "
          + "('identifier_exact','identifier_slot','raw_binding'))"
      )
    ]
  }
};
