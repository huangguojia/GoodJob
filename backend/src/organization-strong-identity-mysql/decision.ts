// 身份判定闭包发现（discoverIdentityDecisionClosure）
import { integrityError, queryRows } from "./crypto.js";
import { EMPTY_STATE, IdentityDecisionClosure, IdentitySecrets, IdentityStateSelection, OrganizationIdentityState, QuerySource, RawRecordScope } from "./schema/sql.js";
import { loadOrganizationIdentityState, loadRawRecordsByScopes } from "./state.js";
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

export function memorySnapshot(
  store: CrmStore,
  rawRecords: ProspectSourceRawRecord[],
  state: OrganizationIdentityState
): CrmStore {
  return {
    ...store,
    mode: "memory",
    prospectSourceRawRecords: structuredClone(rawRecords),
    organizations: structuredClone(state.organizations),
    organizationIdentityClaims:
      structuredClone(state.organizationIdentityClaims),
    organizationAcceptedIdentifiers:
      structuredClone(state.organizationAcceptedIdentifiers),
    organizationIdentityResolutions:
      structuredClone(state.organizationIdentityResolutions),
    organizationSourceBindings:
      structuredClone(state.organizationSourceBindings),
    organizationIdentityConflicts:
      structuredClone(state.organizationIdentityConflicts),
    organizationIdentityEvents:
      structuredClone(state.organizationIdentityEvents),
    async persist() {
      // Transaction-local Resolver snapshots never persist generically.
    },
    async readBarrier() {
      // Transaction-local state is already consistent.
    }
  };
}

export function persistedResolverInput(
  input: ResolveOrganizationStrongIdentityPersistedInput,
  profile: OrganizationIdentityAuthorityProfile,
  secrets: IdentitySecrets
) {
  return {
    ...input,
    envelopeSecret: secrets.rawEnvelopeSecret,
    identitySecret: secrets.deterministicIdSecret,
    processingSecret: secrets.processingSecret,
    deterministicIdSecret: secrets.deterministicIdSecret,
    identifierLookupSecret: secrets.identifierLookupSecret,
    factIntegritySecret: secrets.factIntegritySecret,
    authorityProfile: profile
  };
}

function prepareIdentityDecision(
  store: CrmStore,
  rawRecordValue: ProspectSourceRawRecord,
  input: ResolveOrganizationStrongIdentityPersistedInput,
  profile: OrganizationIdentityAuthorityProfile,
  secrets: IdentitySecrets
) {
  const local = memorySnapshot(store, [rawRecordValue], EMPTY_STATE);
  return resolveOrganizationStrongIdentity(
    local,
    persistedResolverInput(input, profile, secrets)
  );
}

function addText(target: Set<string>, value: unknown) {
  const text = String(value || "");
  if (text) target.add(text);
}

function addRawScope(
  target: Map<string, RawRecordScope>,
  ownerId: unknown,
  recordId: unknown
) {
  const owner = String(ownerId || "");
  const record = String(recordId || "");
  if (!owner || !record) return;
  target.set(`${owner}\u0000${record}`, {
    ownerId: owner,
    recordId: record
  });
}

async function rowsByIds(
  source: QuerySource,
  table: string,
  teamId: string,
  ids: ReadonlySet<string>,
  columns: string
) {
  if (!ids.size) return [] as Record<string, unknown>[];
  return queryRows<Record<string, unknown>>(
    source,
    `SELECT ${columns} FROM \`${table}\`
     WHERE team_id = ? AND id IN (${[...ids].map(() => "?").join(",")})`,
    [teamId, ...ids]
  );
}

async function relationRowsByParentIds(
  source: QuerySource,
  table: string,
  teamId: string,
  parentColumn: "resolution_id" | "conflict_id",
  parentIds: ReadonlySet<string>,
  columns: string
) {
  if (!parentIds.size) return [] as Record<string, unknown>[];
  return queryRows<Record<string, unknown>>(
    source,
    `SELECT ${columns} FROM \`${table}\`
     WHERE team_id = ? AND ${parentColumn} IN (${
       [...parentIds].map(() => "?").join(",")
     })`,
    [teamId, ...parentIds]
  );
}

export async function discoverIdentityDecisionClosure(
  source: QuerySource,
  store: CrmStore,
  currentRaw: ProspectSourceRawRecord,
  input: ResolveOrganizationStrongIdentityPersistedInput,
  profile: OrganizationIdentityAuthorityProfile,
  secrets: IdentitySecrets
): Promise<IdentityDecisionClosure> {
  const prepared = prepareIdentityDecision(
    store,
    currentRaw,
    input,
    profile,
    secrets
  );
  const organizationIds = new Set<string>();
  const claimIds = new Set<string>();
  const identifierIds = new Set<string>();
  const resolutionIds = new Set<string>();
  const bindingIds = new Set<string>();
  const conflictIds = new Set<string>();
  const rawScopes = new Map<string, RawRecordScope>();
  const targetOrganizationIds = new Set<string>();

  addText(resolutionIds, prepared.resolution.id);
  addText(organizationIds, prepared.createdOrganization?.id);
  addText(targetOrganizationIds, prepared.createdOrganization?.id);
  for (const claim of prepared.claims) addText(claimIds, claim.id);
  for (const identifier of prepared.createdIdentifiers) {
    addText(identifierIds, identifier.id);
  }
  addText(bindingIds, prepared.binding?.id);
  addText(conflictIds, prepared.conflict?.id);
  addRawScope(rawScopes, currentRaw.ownerId, currentRaw.id);

  const processingRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT id FROM organization_identity_resolutions
     WHERE team_id = ? AND owner_id = ?
       AND (processing_key_hash = ? OR id = ?)`,
    [
      input.teamId,
      input.ownerId,
      prepared.resolution.processingKeyHash,
      prepared.resolution.id
    ]
  );
  for (const row of processingRows) addText(resolutionIds, row.id);

  const predictedBindingId = prepared.binding?.id || "";
  const initialBindingRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT id,organization_id,resolution_id,owner_id,raw_record_id
     FROM organization_source_bindings
     WHERE team_id = ? AND (
       (owner_id = ? AND raw_record_id = ? AND status = 'active')
       ${predictedBindingId ? "OR id = ?" : ""}
     )`,
    [
      input.teamId,
      input.ownerId,
      input.rawRecordId,
      ...(predictedBindingId ? [predictedBindingId] : [])
    ]
  );
  for (const row of initialBindingRows) {
    addText(bindingIds, row.id);
    addText(resolutionIds, row.resolution_id);
    addText(organizationIds, row.organization_id);
    addText(targetOrganizationIds, row.organization_id);
    addRawScope(rawScopes, row.owner_id, row.raw_record_id);
  }

  const incomingIdentifiers = prepared.createdIdentifiers;
  const identifierPredicates: string[] = [];
  const identifierValues: unknown[] = [input.teamId];
  if (identifierIds.size) {
    identifierPredicates.push(
      `id IN (${[...identifierIds].map(() => "?").join(",")})`
    );
    identifierValues.push(...identifierIds);
  }
  if (incomingIdentifiers.length) {
    identifierPredicates.push(`(status = 'active' AND (${
      incomingIdentifiers.map(() =>
        "(kind = ? AND scheme = ? AND jurisdiction = ? "
        + "AND normalized_value_hash = ?)"
      ).join(" OR ")
    }))`);
    for (const identifier of incomingIdentifiers) {
      identifierValues.push(
        identifier.kind,
        identifier.scheme,
        identifier.jurisdiction,
        identifier.normalizedValueHash
      );
    }
  }
  if (identifierPredicates.length) {
    const initialIdentifierRows = await queryRows<Record<string, unknown>>(
      source,
      `SELECT id,organization_id,source_claim_id,source_owner_id,
              source_raw_record_id
       FROM organization_accepted_identifiers
       WHERE team_id = ? AND (${identifierPredicates.join(" OR ")})`,
      identifierValues
    );
    for (const row of initialIdentifierRows) {
      addText(identifierIds, row.id);
      addText(organizationIds, row.organization_id);
      addText(targetOrganizationIds, row.organization_id);
      addText(claimIds, row.source_claim_id);
      addRawScope(
        rawScopes,
        row.source_owner_id,
        row.source_raw_record_id
      );
    }
  }

  if (targetOrganizationIds.size && incomingIdentifiers.length) {
    const slotPredicates = incomingIdentifiers.map(() =>
      "(kind = ? AND scheme = ? AND jurisdiction = ?)"
    );
    const sameSlotRows = await queryRows<Record<string, unknown>>(
      source,
      `SELECT id FROM organization_accepted_identifiers
       WHERE team_id = ? AND status = 'active'
         AND organization_id IN (${
           [...targetOrganizationIds].map(() => "?").join(",")
         })
         AND (${slotPredicates.join(" OR ")})`,
      [
        input.teamId,
        ...targetOrganizationIds,
        ...incomingIdentifiers.flatMap((identifier) => [
          identifier.kind,
          identifier.scheme,
          identifier.jurisdiction
        ])
      ]
    );
    for (const row of sameSlotRows) addText(identifierIds, row.id);
  }

  let previousSize = -1;
  let converged = false;
  for (let pass = 0; pass < 128; pass += 1) {
    const totalSize = organizationIds.size
      + claimIds.size
      + identifierIds.size
      + resolutionIds.size
      + bindingIds.size
      + conflictIds.size
      + rawScopes.size;
    if (totalSize === previousSize) {
      converged = true;
      break;
    }
    previousSize = totalSize;

    const [
      resolutions,
      claims,
      identifiers,
      bindings,
      conflicts,
      resolutionIdentifierRelations,
      resolutionBindingRelations,
      conflictOrganizationRelations
    ] = await Promise.all([
      rowsByIds(
        source,
        "organization_identity_resolutions",
        input.teamId,
        resolutionIds,
        "id,owner_id,raw_record_id,organization_id,binding_id,conflict_id"
      ),
      queryRows<Record<string, unknown>>(
        source,
        `SELECT id,resolution_id,owner_id,raw_record_id
         FROM organization_identity_claims
         WHERE team_id = ? AND (${
           resolutionIds.size
             ? `resolution_id IN (${
                 [...resolutionIds].map(() => "?").join(",")
               })`
             : "1 = 0"
         }${claimIds.size
           ? ` OR id IN (${[...claimIds].map(() => "?").join(",")})`
           : ""})`,
        [input.teamId, ...resolutionIds, ...claimIds]
      ),
      rowsByIds(
        source,
        "organization_accepted_identifiers",
        input.teamId,
        identifierIds,
        "id,organization_id,source_claim_id,source_owner_id,"
        + "source_raw_record_id"
      ),
      rowsByIds(
        source,
        "organization_source_bindings",
        input.teamId,
        bindingIds,
        "id,organization_id,resolution_id,owner_id,raw_record_id"
      ),
      rowsByIds(
        source,
        "organization_identity_conflicts",
        input.teamId,
        conflictIds,
        "id,resolution_id,owner_id,raw_record_id"
      ),
      relationRowsByParentIds(
        source,
        "organization_identity_resolution_identifiers",
        input.teamId,
        "resolution_id",
        resolutionIds,
        "identifier_id"
      ),
      relationRowsByParentIds(
        source,
        "organization_identity_resolution_bindings",
        input.teamId,
        "resolution_id",
        resolutionIds,
        "binding_id"
      ),
      relationRowsByParentIds(
        source,
        "organization_identity_conflict_organizations",
        input.teamId,
        "conflict_id",
        conflictIds,
        "organization_id"
      )
    ]);

    for (const row of resolutions) {
      addText(resolutionIds, row.id);
      addText(organizationIds, row.organization_id);
      addText(bindingIds, row.binding_id);
      addText(conflictIds, row.conflict_id);
      addRawScope(rawScopes, row.owner_id, row.raw_record_id);
    }
    for (const row of claims) {
      addText(claimIds, row.id);
      addText(resolutionIds, row.resolution_id);
      addRawScope(rawScopes, row.owner_id, row.raw_record_id);
    }
    for (const row of identifiers) {
      addText(identifierIds, row.id);
      addText(organizationIds, row.organization_id);
      addText(claimIds, row.source_claim_id);
      addRawScope(
        rawScopes,
        row.source_owner_id,
        row.source_raw_record_id
      );
    }
    for (const row of bindings) {
      addText(bindingIds, row.id);
      addText(organizationIds, row.organization_id);
      addText(resolutionIds, row.resolution_id);
      addRawScope(rawScopes, row.owner_id, row.raw_record_id);
    }
    for (const row of conflicts) {
      addText(conflictIds, row.id);
      addText(resolutionIds, row.resolution_id);
      addRawScope(rawScopes, row.owner_id, row.raw_record_id);
    }
    for (const row of resolutionIdentifierRelations) {
      addText(identifierIds, row.identifier_id);
    }
    for (const row of resolutionBindingRelations) {
      addText(bindingIds, row.binding_id);
    }
    for (const row of conflictOrganizationRelations) {
      addText(organizationIds, row.organization_id);
    }
  }
  if (!converged) {
    integrityError("企业身份决策闭包未在安全上限内收敛");
  }

  const selection: IdentityStateSelection = {
    organizationIds: [...organizationIds],
    claimIds: [...claimIds],
    identifierIds: [...identifierIds],
    resolutionIds: [...resolutionIds],
    bindingIds: [...bindingIds],
    conflictIds: [...conflictIds]
  };
  const rawRecords = await loadRawRecordsByScopes(
    source,
    input.teamId,
    [...rawScopes.values()]
  );
  const state = await loadOrganizationIdentityState(
    source,
    rawRecords,
    input.teamId,
    selection
  );
  return { rawRecords, state };
}
