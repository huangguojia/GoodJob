// 解析入口、团队缓存、命名重复恢复
import { configuredSecrets, integrityError, isDuplicateEntry, isRetryable, namedDuplicateRecoveryRule, queryRows, trustedProfile } from "./crypto.js";
import { discoverIdentityDecisionClosure, memorySnapshot, persistedResolverInput } from "./decision.js";
import { IdentitySecrets, NamedDuplicateRecoveryRule, OrganizationIdentityTeamCacheStatus, frozenAuthorityProfile, frozenPersistedInput, identityCacheStatuses, identityCacheVersions } from "./schema/sql.js";
import { initializeMetadata, loadOrganizationIdentityState, loadRawRecords, rawRecord, registerProfile } from "./state.js";
import { appendResult, replaceTeamIdentityState } from "./storage.js";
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

function currentTeamCacheVersion(store: CrmStore, teamId: string) {
  return identityCacheVersions.get(store)?.get(teamId) || 0;
}

function invalidateTeamCache(
  store: CrmStore,
  teamId: string,
  maximumVersion?: number
) {
  const versions = identityCacheVersions.get(store) || new Map<string, number>();
  const currentVersion = versions.get(teamId) || 0;
  if (maximumVersion !== undefined && currentVersion > maximumVersion) {
    return false;
  }
  const highWaterVersion = Math.max(
    currentVersion,
    maximumVersion || 0
  );
  if (highWaterVersion > 0) {
    versions.set(teamId, highWaterVersion);
    identityCacheVersions.set(store, versions);
  }
  const statuses = identityCacheStatuses.get(store)
    || new Map<string, OrganizationIdentityTeamCacheStatus>();
  statuses.set(teamId, "unavailable");
  identityCacheStatuses.set(store, statuses);
  return true;
}

async function recoverCommittedResult(
  pool: mysql.Pool,
  store: CrmStore,
  input: ResolveOrganizationStrongIdentityPersistedInput,
  profile: OrganizationIdentityAuthorityProfile,
  secrets: IdentitySecrets
): Promise<
  | {
      status: "committed";
      result: ResolveOrganizationStrongIdentityResult;
    }
  | { status: "absent" }
> {
  let connection: mysql.PoolConnection | null = null;
  let destroyed = false;
  let transactionStarted = false;
  let commitStarted = false;
  try {
    connection = await pool.getConnection();
    await connection.query(
      "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
    );
    await connection.beginTransaction();
    transactionStarted = true;
    await connection.query(
      `INSERT INTO organization_identity_team_guards (
         team_id,guard_version,updated_at
       ) VALUES (?,1,?)
       ON DUPLICATE KEY UPDATE team_id = VALUES(team_id)`,
      [input.teamId, new Date(input.resolvedAt)]
    );
    const guardRows = await queryRows<{ team_id: string }>(
      connection,
      `SELECT team_id FROM organization_identity_team_guards
       WHERE team_id = ? FOR UPDATE`,
      [input.teamId]
    );
    if (guardRows.length !== 1) {
      integrityError("未知 COMMIT 恢复无法建立团队事务保护记录");
    }
    const rawRows = await queryRows<Record<string, unknown>>(
      connection,
      `SELECT * FROM prospect_source_raw_records
       WHERE team_id = ? AND owner_id = ? AND id = ?`,
      [input.teamId, input.ownerId, input.rawRecordId]
    );
    if (rawRows.length !== 1) {
      integrityError("未知 COMMIT 恢复无法确认 Provider 原始记录");
    }
    const closure = await discoverIdentityDecisionClosure(
      connection,
      store,
      rawRecord(rawRows[0]!),
      input,
      profile,
      secrets
    );
    const local = memorySnapshot(
      store,
      closure.rawRecords,
      closure.state
    );
    const replay = resolveOrganizationStrongIdentity(local, {
      ...persistedResolverInput(input, profile, secrets)
    });
    commitStarted = true;
    await connection.commit();
    transactionStarted = false;
    return replay.idempotent
      ? { status: "committed", result: replay }
      : { status: "absent" };
  } catch (error) {
    let rollbackSucceeded = true;
    if (connection && transactionStarted) {
      if (commitStarted) {
        destroyed = true;
        try {
          connection.destroy();
        } catch {
          // A connection with uncertain transaction state is never reused.
        }
      } else {
        try {
          await connection.rollback();
        } catch {
          rollbackSucceeded = false;
          destroyed = true;
          try {
            connection.destroy();
          } catch {
            // A connection with uncertain transaction state is never reused.
          }
        }
      }
    }
    if (!commitStarted
      && rollbackSucceeded
      && error instanceof OrganizationStrongIdentityError) {
      throw error;
    }
    throw new OrganizationStrongIdentityError(
      "IDENTITY_COMMIT_OUTCOME_UNKNOWN",
      "企业身份事务 COMMIT 结果仍无法确认"
    );
  } finally {
    if (connection && !destroyed) connection.release();
  }
}

async function refreshTeamCacheGuarded(
  pool: mysql.Pool,
  store: CrmStore,
  teamId: string
): Promise<OrganizationIdentityTeamCacheStatus> {
  let connection: mysql.PoolConnection | null = null;
  let transactionStarted = false;
  let commitStarted = false;
  let destroyed = false;
  const startingVersion = currentTeamCacheVersion(store, teamId);
  let observedVersion = startingVersion;
  try {
    connection = await pool.getConnection();
    await connection.query(
      "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
    );
    await connection.beginTransaction();
    transactionStarted = true;
    const guards = await queryRows<{
      team_id: string;
      guard_version: number | string;
    }>(
      connection,
      `SELECT team_id,guard_version FROM organization_identity_team_guards
       WHERE team_id = ? FOR UPDATE`,
      [teamId]
    );
    if (guards.length !== 1) {
      integrityError("刷新企业身份缓存时缺少团队事务保护记录");
    }
    observedVersion = Number(guards[0]!.guard_version);
    if (!Number.isSafeInteger(observedVersion) || observedVersion < 1) {
      integrityError("刷新企业身份缓存时团队事务版本无效");
    }
    const rawRecords = await loadRawRecords(connection, teamId);
    const state = await loadOrganizationIdentityState(
      connection,
      rawRecords,
      teamId
    );
    commitStarted = true;
    await connection.commit();
    transactionStarted = false;
    return replaceTeamIdentityState(
      store,
      teamId,
      state,
      observedVersion
    )
      ? "fresh"
      : "stale";
  } catch {
    if (connection && transactionStarted) {
      if (commitStarted) {
        destroyed = true;
        try {
          connection.destroy();
        } catch {
          // A failed cache transaction connection remains quarantined.
        }
      } else {
        try {
          await connection.rollback();
        } catch {
          destroyed = true;
          try {
            connection.destroy();
          } catch {
            // A failed cache transaction connection remains quarantined.
          }
        }
      }
    }
    return invalidateTeamCache(store, teamId, observedVersion)
      ? "unavailable"
      : "stale";
  } finally {
    if (connection && !destroyed) connection.release();
  }
}

export async function ensureOrganizationIdentityTeamCache(
  pool: mysql.Pool,
  store: CrmStore,
  teamId: string
) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const status = await refreshTeamCacheGuarded(pool, store, teamId);
    if (status !== "unavailable") return status;
  }
  throw new OrganizationStrongIdentityError(
    "IDENTITY_CACHE_UNAVAILABLE",
    "企业身份已保存，但当前实例暂时无法刷新团队数据，请重试"
  );
}

function assertNamedDuplicateRecoveryResult(
  rule: NamedDuplicateRecoveryRule,
  result: ResolveOrganizationStrongIdentityResult
) {
  if (rule.action === "processing_key") {
    if (!result.idempotent) {
      integrityError("企业身份处理键重复无法由完整重放图解释");
    }
    return;
  }
  if (result.idempotent) {
    integrityError("企业身份命名重复键恢复结果与约束类型不一致");
  }
  if (rule.action === "identifier_lookup") {
    if (!["exact_match", "conflict"].includes(result.resolution.result)) {
      integrityError("企业强标识重复无法重分类为精确匹配或冲突");
    }
    return;
  }
  const reused = result.resolution.result === "exact_match"
    && result.resolution.bindingRelationRole === "reused_existing";
  const bindingConflict = result.resolution.result === "conflict"
    && result.conflict?.conflictType === "binding_conflict";
  if (!reused && !bindingConflict) {
    integrityError("活动来源绑定重复无法重分类为复用或绑定冲突");
  }
}

async function resolveNamedDuplicateInNewTransaction(
  pool: mysql.Pool,
  store: CrmStore,
  input: ResolveOrganizationStrongIdentityPersistedInput,
  profile: OrganizationIdentityAuthorityProfile,
  secrets: IdentitySecrets,
  rule: NamedDuplicateRecoveryRule,
  commitAttempt = 1
): Promise<ResolveOrganizationStrongIdentityResult> {
  const connection = await pool.getConnection();
  let destroyed = false;
  let commitStarted = false;
  let commitCompleted = false;
  try {
    await connection.query(
      "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
    );
    await connection.beginTransaction();
    await initializeMetadata(connection, secrets, input.resolvedAt);
    await registerProfile(connection, profile, input.resolvedAt, secrets);
    await connection.query(
      `INSERT INTO organization_identity_team_guards (
         team_id,guard_version,updated_at
       ) VALUES (?,1,?)
       ON DUPLICATE KEY UPDATE team_id = VALUES(team_id)`,
      [input.teamId, new Date(input.resolvedAt)]
    );
    await connection.query(
      `SELECT team_id FROM organization_identity_team_guards
       WHERE team_id = ? FOR UPDATE`,
      [input.teamId]
    );
    const lockedRaw = await queryRows<Record<string, unknown>>(
      connection,
      `SELECT * FROM prospect_source_raw_records
       WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
      [input.teamId, input.ownerId, input.rawRecordId]
    );
    if (lockedRaw.length !== 1) {
      throw new OrganizationStrongIdentityError(
        "IDENTITY_INVALID",
        "Provider 原始记录不存在或不属于当前业务员"
      );
    }
    const closure = await discoverIdentityDecisionClosure(
      connection,
      store,
      rawRecord(lockedRaw[0]!),
      input,
      profile,
      secrets
    );
    const local = memorySnapshot(
      store,
      closure.rawRecords,
      closure.state
    );
    const result = resolveOrganizationStrongIdentity(
      local,
      persistedResolverInput(input, profile, secrets)
    );
    assertNamedDuplicateRecoveryResult(rule, result);
    await appendResult(connection, result, closure.state, secrets);
    await connection.query(
      `UPDATE organization_identity_team_guards
       SET guard_version = guard_version + 1, updated_at = ?
       WHERE team_id = ?`,
      [new Date(input.resolvedAt), input.teamId]
    );
    commitStarted = true;
    await connection.commit();
    commitCompleted = true;
    await ensureOrganizationIdentityTeamCache(pool, store, input.teamId);
    return result;
  } catch (error) {
    if (commitCompleted) throw error;
    if (commitStarted) {
      destroyed = true;
      try {
        connection.destroy();
      } catch {
        // A write connection with an unknown COMMIT result is quarantined.
      }
      const recovered = await recoverCommittedResult(
        pool,
        store,
        input,
        profile,
        secrets
      );
      if (recovered.status === "committed") {
        await ensureOrganizationIdentityTeamCache(pool, store, input.teamId);
        return recovered.result;
      }
      if (commitAttempt < 3) {
        return resolveNamedDuplicateInNewTransaction(
          pool,
          store,
          input,
          profile,
          secrets,
          rule,
          commitAttempt + 1
        );
      }
      throw new OrganizationStrongIdentityError(
        "IDENTITY_CONCURRENCY_RETRY_EXHAUSTED",
        "企业身份命名重复键恢复事务已确认未提交，重跑次数已耗尽"
      );
    }
    let rollbackSucceeded = false;
    try {
      await connection.rollback();
      rollbackSucceeded = true;
    } catch {
      destroyed = true;
      try {
        connection.destroy();
      } catch {
        // The connection remains quarantined even if destroy fails.
      }
    }
    if (!rollbackSucceeded) {
      integrityError("企业身份命名重复键恢复事务回滚结果无法确认");
    }
    if (isDuplicateEntry(error)) {
      integrityError("企业身份命名重复键恢复未在一次新事务内收敛");
    }
    if (error instanceof OrganizationStrongIdentityError) {
      throw error;
    }
    return integrityError("企业身份命名重复键恢复失败");
  } finally {
    if (!destroyed) connection.release();
  }
}

export async function resolveOrganizationStrongIdentityMysql(
  pool: mysql.Pool,
  store: CrmStore,
  input: ResolveOrganizationStrongIdentityPersistedInput
): Promise<ResolveOrganizationStrongIdentityResult> {
  const secrets = configuredSecrets(true)!;
  const frozenInput = frozenPersistedInput(input);
  const profile = frozenAuthorityProfile(trustedProfile(
    frozenInput.authorityProfileCode,
    frozenInput.authorityProfileVersion
  ));
  let lastRetryable: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await pool.getConnection();
    let commitStarted = false;
    let commitCompleted = false;
    let connectionClosed = false;
    try {
      await connection.query(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
      );
      await connection.beginTransaction();
      await initializeMetadata(connection, secrets, frozenInput.resolvedAt);
      await registerProfile(
        connection,
        profile,
        frozenInput.resolvedAt,
        secrets
      );
      await connection.query(
        `INSERT INTO organization_identity_team_guards (
           team_id,guard_version,updated_at
         ) VALUES (?,1,?)
         ON DUPLICATE KEY UPDATE team_id = VALUES(team_id)`,
        [frozenInput.teamId, new Date(frozenInput.resolvedAt)]
      );
      await connection.query(
        `SELECT team_id FROM organization_identity_team_guards
         WHERE team_id = ? FOR UPDATE`,
        [frozenInput.teamId]
      );
      const lockedRaw = await queryRows<Record<string, unknown>>(
        connection,
        `SELECT * FROM prospect_source_raw_records
         WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
        [
          frozenInput.teamId,
          frozenInput.ownerId,
          frozenInput.rawRecordId
        ]
      );
      if (lockedRaw.length !== 1) {
        throw new OrganizationStrongIdentityError(
          "IDENTITY_INVALID",
          "Provider 原始记录不存在或不属于当前业务员"
        );
      }
      const closure = await discoverIdentityDecisionClosure(
        connection,
        store,
        rawRecord(lockedRaw[0]!),
        frozenInput,
        profile,
        secrets
      );
      const local = memorySnapshot(
        store,
        closure.rawRecords,
        closure.state
      );
      const result = resolveOrganizationStrongIdentity(
        local,
        persistedResolverInput(frozenInput, profile, secrets)
      );
      await appendResult(connection, result, closure.state, secrets);
      await connection.query(
        `UPDATE organization_identity_team_guards
         SET guard_version = guard_version + 1, updated_at = ?
         WHERE team_id = ?`,
        [new Date(frozenInput.resolvedAt), frozenInput.teamId]
      );
      commitStarted = true;
      await connection.commit();
      commitCompleted = true;
      await ensureOrganizationIdentityTeamCache(
        pool,
        store,
        frozenInput.teamId
      );
      return result;
    } catch (error) {
      if (commitCompleted) throw error;
      if (commitStarted) {
        connectionClosed = true;
        try {
          connection.destroy();
        } catch {
          // A write connection with an unknown COMMIT result is quarantined.
        }
        const recovered = await recoverCommittedResult(
          pool,
          store,
          frozenInput,
          profile,
          secrets
        );
        if (recovered.status === "committed") {
          await ensureOrganizationIdentityTeamCache(
            pool,
            store,
            frozenInput.teamId
          );
          return recovered.result;
        }
        if (attempt < 3) {
          continue;
        }
        throw new OrganizationStrongIdentityError(
          "IDENTITY_COMMIT_OUTCOME_UNKNOWN",
          "企业身份事务 COMMIT 结果无法在重跑后确认"
        );
      }
      let rollbackSucceeded = false;
      try {
        await connection.rollback();
        rollbackSucceeded = true;
      } catch {
        connectionClosed = true;
        try {
          connection.destroy();
        } catch {
          // Never return a connection with an uncertain transaction state.
        }
      }
      if (!rollbackSucceeded) {
        integrityError("企业身份事务回滚结果无法确认");
      }
      if (isRetryable(error)) {
        lastRetryable = error;
        if (attempt < 3) continue;
        throw new OrganizationStrongIdentityError(
          "IDENTITY_CONCURRENCY_RETRY_EXHAUSTED",
          "企业身份事务并发重试次数已耗尽"
        );
      }
      if (isDuplicateEntry(error)) {
        const rule = namedDuplicateRecoveryRule(error);
        if (!rule) {
          integrityError("企业身份数据库唯一约束冲突");
        }
        connection.release();
        connectionClosed = true;
        return await resolveNamedDuplicateInNewTransaction(
          pool,
          store,
          frozenInput,
          profile,
          secrets,
          rule
        );
      }
      throw error;
    } finally {
      if (!connectionClosed) connection.release();
    }
  }
  throw lastRetryable;
}
