// 存储写入：主体/声明/标识/解析/绑定/冲突/事件
import { encryptField, fieldAad, integrityError, isDuplicateEntry, rowMac, sha256 } from "./crypto.js";
import { IdentitySecrets, OrganizationIdentityState, OrganizationIdentityTeamCacheStatus, duplicateWriteTables, identityCacheStatuses, identityCacheVersions } from "./schema/sql.js";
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

function storageOrganization(
  item: Organization,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    team_id: item.teamId,
    scope_type: item.scopeType,
    scope_id: item.scopeId,
    status: item.status,
    legal_name_encrypted: encryptField(
      item.legalName,
      secrets.fieldEncryptionKey,
      fieldAad({
        table: "organizations",
        teamId: item.teamId,
        rowId: item.id,
        field: "legal_name"
      })
    ),
    normalized_name_encrypted: encryptField(
      item.normalizedName,
      secrets.fieldEncryptionKey,
      fieldAad({
        table: "organizations",
        teamId: item.teamId,
        rowId: item.id,
        field: "normalized_name"
      })
    ),
    organization_hash: item.organizationHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac("organizations", base, secrets.factIntegrityKey)
  };
}

function storageClaim(
  item: OrganizationIdentityClaim,
  secrets: IdentitySecrets
) {
  const aad = (field: string) => fieldAad({
    table: "organization_identity_claims",
    teamId: item.teamId,
    ownerId: item.ownerId,
    rowId: item.id,
    parentId: item.resolutionId,
    field,
    ordinal: item.ordinal
  });
  const base = {
    id: item.id,
    resolution_id: item.resolutionId,
    team_id: item.teamId,
    owner_id: item.ownerId,
    raw_record_id: item.rawRecordId,
    ordinal: item.ordinal,
    kind: item.kind,
    original_value_encrypted: encryptField(
      item.originalValue,
      secrets.fieldEncryptionKey,
      aad("original_value")
    ),
    normalized_value_encrypted: encryptField(
      item.normalizedValue,
      secrets.fieldEncryptionKey,
      aad("normalized_value")
    ),
    scheme: item.scheme,
    jurisdiction: item.jurisdiction,
    entity_type: item.entityType,
    subject_ref_encrypted: encryptField(
      item.subjectRef,
      secrets.fieldEncryptionKey,
      aad("subject_ref")
    ),
    classification: item.classification,
    normalizer_version: item.normalizerVersion,
    validator_version: item.validatorVersion,
    authority_profile_code: item.authorityProfileCode,
    observed_at: item.observedAt,
    claim_hash: item.claimHash,
    claim_fact_hash: item.claimFactHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_identity_claims",
      base,
      secrets.factIntegrityKey
    )
  };
}

function storageIdentifier(
  item: OrganizationAcceptedIdentifier,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    organization_id: item.organizationId,
    team_id: item.teamId,
    kind: item.kind,
    scheme: item.scheme,
    jurisdiction: item.jurisdiction,
    normalized_value_encrypted: encryptField(
      item.normalizedValue,
      secrets.fieldEncryptionKey,
      fieldAad({
        table: "organization_accepted_identifiers",
        teamId: item.teamId,
        ownerId: item.sourceOwnerId,
        rowId: item.id,
        parentId: item.organizationId,
        field: "normalized_value",
        role: item.kind
      })
    ),
    normalized_value_hash: item.normalizedValueHash,
    source_claim_id: item.sourceClaimId,
    source_raw_record_id: item.sourceRawRecordId,
    source_owner_id: item.sourceOwnerId,
    authority_profile_code: item.authorityProfileCode,
    authority_profile_version: item.authorityProfileVersion,
    status: item.status,
    identifier_hash: item.identifierHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_accepted_identifiers",
      base,
      secrets.factIntegrityKey
    )
  };
}

function storageResolution(
  item: OrganizationIdentityResolution,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    team_id: item.teamId,
    owner_id: item.ownerId,
    raw_record_id: item.rawRecordId,
    raw_artifact_hash: item.rawArtifactHash,
    processing_key_hash: item.processingKeyHash,
    claim_hash: item.claimHash,
    resolver_contract_version: item.resolverContractVersion,
    parser_version: item.parserVersion,
    normalizer_version: item.normalizerVersion,
    authority_profile_code: item.authorityProfileCode,
    authority_profile_version: item.authorityProfileVersion,
    authority_profile_hash: item.authorityProfileHash,
    result: item.result,
    decision_reason_code: item.decisionReasonCode,
    organization_id: item.organizationId,
    binding_id: item.bindingId,
    conflict_id: item.conflictId,
    relation_hash: item.relationHash,
    event_count: item.eventCount,
    event_tail_hash: item.eventTailHash,
    resolution_hash: item.resolutionHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_identity_resolutions",
      base,
      secrets.factIntegrityKey
    )
  };
}

function storageBinding(
  item: OrganizationSourceBinding,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    organization_id: item.organizationId,
    resolution_id: item.resolutionId,
    team_id: item.teamId,
    owner_id: item.ownerId,
    raw_record_id: item.rawRecordId,
    status: item.status,
    binding_hash: item.bindingHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_source_bindings",
      base,
      secrets.factIntegrityKey
    )
  };
}

function storageConflict(
  item: OrganizationIdentityConflict,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    resolution_id: item.resolutionId,
    team_id: item.teamId,
    owner_id: item.ownerId,
    raw_record_id: item.rawRecordId,
    conflict_type: item.conflictType,
    status: item.status,
    relation_hash: item.relationHash,
    conflict_hash: item.conflictHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_identity_conflicts",
      base,
      secrets.factIntegrityKey
    )
  };
}

function storageEvent(
  item: OrganizationIdentityEvent,
  secrets: IdentitySecrets
) {
  const base = {
    id: item.id,
    resolution_id: item.resolutionId,
    team_id: item.teamId,
    owner_id: item.ownerId,
    sequence_no: item.sequence,
    event_type: item.eventType,
    organization_id: item.organizationId,
    detail_hash: item.detailHash,
    previous_event_hash: item.previousEventHash,
    event_hash: item.eventHash,
    created_at: item.createdAt
  };
  return {
    ...base,
    row_mac: rowMac(
      "organization_identity_events",
      base,
      secrets.factIntegrityKey
    )
  };
}

async function insertRow(
  connection: mysql.PoolConnection,
  table: string,
  row: Record<string, unknown>
) {
  const columns = Object.keys(row);
  try {
    await connection.query(
      `INSERT INTO \`${table}\` (${
        columns.map((column) => `\`${column}\``).join(",")
      }) VALUES (${columns.map(() => "?").join(",")})`,
      columns.map((column) =>
        column.endsWith("_at") ? new Date(String(row[column])) : row[column]
      )
    );
  } catch (error) {
    if (isDuplicateEntry(error) && error && typeof error === "object") {
      duplicateWriteTables.set(error, table);
    }
    throw error;
  }
}

async function insertResolutionRelations(
  connection: mysql.PoolConnection,
  resolution: OrganizationIdentityResolution,
  secrets: IdentitySecrets
) {
  const relations = organizationIdentityResolutionRelations(resolution);
  if (resolution.relationHash
    !== organizationIdentityResolutionRelationHash(
      resolution,
      secrets.factIntegritySecret
    )) {
    integrityError("待提交 Resolution 关系摘要无效");
  }
  for (const item of relations.identifiers) {
    const base = {
      resolution_id: resolution.id,
      team_id: resolution.teamId,
      owner_id: resolution.ownerId,
      ordinal: item.ordinal,
      identifier_id: item.identifierId,
      relation_role: item.role
    };
    await insertRow(
      connection,
      "organization_identity_resolution_identifiers",
      {
        ...base,
        row_mac: rowMac(
          "organization_identity_resolution_identifiers",
          base,
          secrets.factIntegrityKey
        )
      }
    );
  }
  for (const item of relations.bindings) {
    const base = {
      resolution_id: resolution.id,
      team_id: resolution.teamId,
      owner_id: resolution.ownerId,
      ordinal: item.ordinal,
      binding_id: item.bindingId,
      relation_role: item.role
    };
    await insertRow(
      connection,
      "organization_identity_resolution_bindings",
      {
        ...base,
        row_mac: rowMac(
          "organization_identity_resolution_bindings",
          base,
          secrets.factIntegrityKey
        )
      }
    );
  }
}

async function insertConflictRelations(
  connection: mysql.PoolConnection,
  conflict: OrganizationIdentityConflict,
  matchedOrganizationIds: string[],
  existingBindingOrganizationId: string,
  secrets: IdentitySecrets
) {
  const relations = organizationIdentityConflictRelations(
    conflict,
    matchedOrganizationIds,
    existingBindingOrganizationId
  );
  if (conflict.relationHash
    !== organizationIdentityConflictRelationHash(
      relations,
      secrets.factIntegritySecret
    )) {
    integrityError("待提交 Conflict 关系摘要无效");
  }
  for (const item of relations.organizations) {
    const base = {
      conflict_id: conflict.id,
      team_id: conflict.teamId,
      owner_id: conflict.ownerId,
      ordinal: item.ordinal,
      organization_id: item.organizationId,
      relation_role: item.role
    };
    await insertRow(
      connection,
      "organization_identity_conflict_organizations",
      {
        ...base,
        row_mac: rowMac(
          "organization_identity_conflict_organizations",
          base,
          secrets.factIntegrityKey
        )
      }
    );
  }
  for (const item of relations.keys) {
    const encrypted = encryptField(
      item.identifierKey,
      secrets.fieldEncryptionKey,
      fieldAad({
        table: "organization_identity_conflict_keys",
        teamId: conflict.teamId,
        ownerId: conflict.ownerId,
        rowId: conflict.id,
        parentId: conflict.id,
        field: "identifier_key",
        role: item.keyType,
        ordinal: item.ordinal
      })
    );
    const base = {
      conflict_id: conflict.id,
      team_id: conflict.teamId,
      owner_id: conflict.ownerId,
      ordinal: item.ordinal,
      key_type: item.keyType,
      identifier_key_encrypted: encrypted,
      identifier_key_hash: sha256({
        contract: "organization-identity-conflict-key-v1",
        teamId: conflict.teamId,
        ownerId: conflict.ownerId,
        conflictId: conflict.id,
        keyType: item.keyType,
        identifierKey: item.identifierKey
      })
    };
    await insertRow(connection, "organization_identity_conflict_keys", {
      ...base,
      row_mac: rowMac(
        "organization_identity_conflict_keys",
        base,
        secrets.factIntegrityKey
      )
    });
  }
}

export async function appendResult(
  connection: mysql.PoolConnection,
  result: ResolveOrganizationStrongIdentityResult,
  before: OrganizationIdentityState,
  secrets: IdentitySecrets
) {
  if (result.idempotent) return;
  if (result.createdOrganization) {
    await insertRow(
      connection,
      "organizations",
      storageOrganization(result.createdOrganization, secrets)
    );
  }
  await insertRow(
    connection,
    "organization_identity_resolutions",
    storageResolution(result.resolution, secrets)
  );
  for (const claim of result.claims) {
    await insertRow(
      connection,
      "organization_identity_claims",
      storageClaim(claim, secrets)
    );
  }
  for (const identifier of result.createdIdentifiers) {
    await insertRow(
      connection,
      "organization_accepted_identifiers",
      storageIdentifier(identifier, secrets)
    );
  }
  const bindingIsNew = result.binding
    && !before.organizationSourceBindings.some((item) =>
      item.id === result.binding!.id
    );
  if (bindingIsNew && result.binding) {
    await insertRow(
      connection,
      "organization_source_bindings",
      storageBinding(result.binding, secrets)
    );
  }
  if (result.conflict) {
    await insertRow(
      connection,
      "organization_identity_conflicts",
      storageConflict(result.conflict, secrets)
    );
  }
  await insertResolutionRelations(connection, result.resolution, secrets);
  if (result.conflict) {
    const identifiersById = new Map(
      before.organizationAcceptedIdentifiers.map((item) => [item.id, item])
    );
    const matchedOrganizationIds = result.resolution.matchedIdentifierIds
      .map((id) => identifiersById.get(id)?.organizationId || "")
      .filter(Boolean);
    const existingBinding = before.organizationSourceBindings.find((item) =>
      item.teamId === result.resolution.teamId
      && item.ownerId === result.resolution.ownerId
      && item.rawRecordId === result.resolution.rawRecordId
      && item.status === "active"
    );
    await insertConflictRelations(
      connection,
      result.conflict,
      matchedOrganizationIds,
      existingBinding?.organizationId || "",
      secrets
    );
  }
  for (const event of result.events) {
    await insertRow(
      connection,
      "organization_identity_events",
      storageEvent(event, secrets)
    );
  }
}

function replaceIdentityState(
  store: CrmStore,
  state: OrganizationIdentityState
) {
  const names = Object.keys(state) as Array<keyof OrganizationIdentityState>;
  for (const name of names) {
    const target = store[name] as unknown[];
    target.splice(0, target.length, ...structuredClone(state[name]));
  }
}

export function replaceTeamIdentityState(
  store: CrmStore,
  teamId: string,
  state: OrganizationIdentityState,
  guardVersion?: number
) {
  const versions = identityCacheVersions.get(store) || new Map<string, number>();
  const currentVersion = versions.get(teamId) || 0;
  if (guardVersion !== undefined && guardVersion < currentVersion) return false;
  const names = Object.keys(state) as Array<keyof OrganizationIdentityState>;
  for (const name of names) {
    const target = store[name] as Array<{ teamId: string }>;
    target.splice(
      0,
      target.length,
      ...target.filter((item) => item.teamId !== teamId),
      ...structuredClone(
        state[name] as Array<{ teamId: string }>
      )
    );
  }
  if (guardVersion !== undefined) {
    versions.set(teamId, guardVersion);
    identityCacheVersions.set(store, versions);
  }
  const statuses = identityCacheStatuses.get(store)
    || new Map<string, OrganizationIdentityTeamCacheStatus>();
  statuses.set(teamId, "fresh");
  identityCacheStatuses.set(store, statuses);
  return true;
}
