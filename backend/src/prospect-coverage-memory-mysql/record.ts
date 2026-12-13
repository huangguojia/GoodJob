// 覆盖事实写入、租约锁与处置更新
import { crmReferenceRows } from "./conversion.js";
import { CoverageSecrets, canonical, configuredSecrets, integrityError, rowMac } from "./crypto.js";
import { ProspectCoverageState, ensureProspectCoverageTeamCache, initializeMetadata } from "./schema.js";
import { dbDate, iso, loadProspectCoverageState, queryRows } from "./state.js";
import mysql from "mysql2/promise";
import {
  PROSPECT_COVERAGE_MEMORY_CONTRACT,
  ProspectCoverageMemoryError,
  prospectCoverageEventFactHash,
  recordProspectCoverage,
  setTenantProspectDisposition,
  tenantProspectFactHash
} from "../prospect-coverage-memory.js";
import type {
  RecordProspectCoveragePersistedInput,
  RecordProspectCoverageResult,
  SetTenantProspectDispositionPersistedInput,
  SetTenantProspectDispositionResult
} from "../prospect-coverage-memory.js";
import {
  loadOrganizationIdentityState
} from "../organization-strong-identity-mysql.js";
import type { CrmStore } from "../store.js";
import type {
  Customer,
  CustomerAcquisitionSourceEvent,
  CustomerActivity,
  Lead,
  LeadActivity,
  LeadSourceEvent,
  ProspectCoverageEvent,
  ProspectRunShard,
  ProspectSearchRun,
  ProspectSourceRawHit,
  ProspectSourceRawRecord,
  TenantProspect
} from "../types.js";

export async function persistProspectAndEvent(
  connection: mysql.PoolConnection,
  prospect: TenantProspect,
  event: ProspectCoverageEvent,
  secrets: CoverageSecrets
) {
  await connection.query(
    `INSERT INTO tenant_prospects (
       id,team_id,organization_id,lifecycle_status,last_classification,
       queue_state,queue_reason_code,first_seen_at,last_seen_at,
       last_material_change_at,last_queued_at,last_reviewed_at,
       next_review_at,hit_count,source_count,evidence_count,
       source_key_hashes_json,material_evidence_key_hashes_json,
       exclusion_scope,exclusion_mode,exclusion_reason_code,
       excluded_until,lead_id,customer_id,deal_id,version_no,
       event_count,event_tail_hash,prospect_hash,created_at,updated_at,row_mac
     ) VALUES (
       ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
     )
     ON DUPLICATE KEY UPDATE
       lifecycle_status=VALUES(lifecycle_status),
       last_classification=VALUES(last_classification),
       queue_state=VALUES(queue_state),
       queue_reason_code=VALUES(queue_reason_code),
       first_seen_at=VALUES(first_seen_at),
       last_seen_at=VALUES(last_seen_at),
       last_material_change_at=VALUES(last_material_change_at),
       last_queued_at=VALUES(last_queued_at),
       last_reviewed_at=VALUES(last_reviewed_at),
       next_review_at=VALUES(next_review_at),
       hit_count=VALUES(hit_count),
       source_count=VALUES(source_count),
       evidence_count=VALUES(evidence_count),
       source_key_hashes_json=VALUES(source_key_hashes_json),
       material_evidence_key_hashes_json=
         VALUES(material_evidence_key_hashes_json),
       exclusion_scope=VALUES(exclusion_scope),
       exclusion_mode=VALUES(exclusion_mode),
       exclusion_reason_code=VALUES(exclusion_reason_code),
       excluded_until=VALUES(excluded_until),
       lead_id=VALUES(lead_id),
       customer_id=VALUES(customer_id),
       deal_id=VALUES(deal_id),
       version_no=VALUES(version_no),
       event_count=VALUES(event_count),
       event_tail_hash=VALUES(event_tail_hash),
       prospect_hash=VALUES(prospect_hash),
       updated_at=VALUES(updated_at),
       row_mac=VALUES(row_mac)`,
    [
      prospect.id,
      prospect.teamId,
      prospect.organizationId,
      prospect.status,
      prospect.latestClassification,
      prospect.queueState,
      prospect.queueReasonCode,
      new Date(prospect.firstSeenAt),
      new Date(prospect.lastSeenAt),
      new Date(prospect.lastMaterialChangeAt),
      dbDate(prospect.lastQueuedAt),
      dbDate(prospect.lastReviewedAt),
      dbDate(prospect.nextReviewAt),
      prospect.hitCount,
      prospect.sourceCount,
      prospect.evidenceCount,
      canonical(prospect.sourceKeyHashes),
      canonical(prospect.materialEvidenceKeyHashes),
      prospect.exclusionScope,
      prospect.exclusionMode,
      prospect.exclusionReasonCode,
      dbDate(prospect.excludedUntil),
      prospect.leadId,
      prospect.customerId,
      prospect.dealId,
      prospect.version,
      prospect.eventCount,
      prospect.eventTailHash,
      prospect.prospectHash,
      new Date(prospect.createdAt),
      new Date(prospect.updatedAt),
      rowMac("tenant_prospects", prospect, secrets)
    ]
  );
  await connection.query(
    `INSERT INTO prospect_coverage_events (
       id,prospect_id,team_id,owner_id,organization_id,resolution_id,
       raw_record_id,source_hit_id,campaign_id,strategy_id,run_id,shard_id,
       sequence_no,event_type,disposition_action,classification,
       queue_action,reason_code,processing_key_hash,request_hash,
       new_evidence_key_hashes_json,new_source_key_hashes_json,
       evidence_snapshot_hash,source_snapshot_hash,previous_event_hash,
       event_hash,created_at,row_mac
     ) VALUES (
       ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
     )`,
    [
      event.id,
      event.prospectId,
      event.teamId,
      event.ownerId,
      event.organizationId,
      event.resolutionId || null,
      event.rawRecordId || null,
      event.sourceHitId || null,
      event.campaignId || null,
      event.strategyId || null,
      event.runId || null,
      event.shardId || null,
      event.sequence,
      event.eventType,
      event.dispositionAction,
      event.classification,
      event.queueAction,
      event.reasonCode,
      event.processingKeyHash,
      event.requestHash,
      canonical(event.newEvidenceKeyHashes),
      canonical(event.newSourceKeyHashes),
      event.evidenceSnapshotHash,
      event.sourceSnapshotHash,
      event.previousEventHash,
      event.eventHash,
      new Date(event.createdAt),
      rowMac("prospect_coverage_events", event, secrets)
    ]
  );
}

function rawRecordFromRow(
  row: Record<string, unknown>
): ProspectSourceRawRecord {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    ownerId: String(row.owner_id),
    providerCode: String(row.provider_code),
    connectionId: String(row.connection_id),
    endpointCode: String(row.endpoint_code),
    sourceIdentityHash: String(row.source_identity_hash),
    artifactHash: String(row.artifact_hash),
    envelopeVersion: String(
      row.envelope_version
    ) as ProspectSourceRawRecord["envelopeVersion"],
    encryptedEnvelope: String(row.encrypted_envelope),
    envelopeHash: String(row.envelope_hash),
    firstObservedAt: iso(row.first_observed_at),
    recordHash: String(row.record_hash),
    createdAt: iso(row.created_at)
  };
}

function rawHitFromRow(
  row: Record<string, unknown>
): ProspectSourceRawHit {
  return {
    id: String(row.id),
    batchId: String(row.batch_id),
    recordId: String(row.record_id),
    teamId: String(row.team_id),
    ownerId: String(row.owner_id),
    runId: String(row.run_id),
    shardId: String(row.shard_id),
    jobId: String(row.job_id),
    attemptId: String(row.attempt_id),
    ledgerId: String(row.ledger_id),
    pageId: String(row.page_id),
    ordinal: Number(row.ordinal),
    fetchedAt: iso(row.fetched_at),
    hitHash: String(row.hit_hash),
    createdAt: iso(row.created_at)
  };
}

async function lockCoverageContext(
  connection: mysql.PoolConnection,
  input: RecordProspectCoveragePersistedInput
) {
  const hits = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM prospect_source_raw_hits
     WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
    [input.teamId, input.ownerId, input.sourceHitId]
  );
  if (hits.length !== 1) {
    throw new ProspectCoverageMemoryError(
      "PROSPECT_COVERAGE_INVALID",
      "Provider 来源命中不存在或不属于当前业务员"
    );
  }
  const hit = rawHitFromRow(hits[0]!);
  const rawRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM prospect_source_raw_records
     WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
    [input.teamId, input.ownerId, hit.recordId]
  );
  const resolutionRows = await queryRows<{ id: string }>(
    connection,
    `SELECT id FROM organization_identity_resolutions
     WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
    [input.teamId, input.ownerId, input.resolutionId]
  );
  const runRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT id,team_id,owner_id,campaign_id,strategy_id
     FROM prospect_search_runs
     WHERE team_id = ? AND owner_id = ? AND id = ? FOR UPDATE`,
    [input.teamId, input.ownerId, hit.runId]
  );
  const shardRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT id,team_id,run_id
     FROM prospect_run_shards
     WHERE team_id = ? AND run_id = ? AND id = ? FOR UPDATE`,
    [input.teamId, hit.runId, hit.shardId]
  );
  if (rawRows.length !== 1 || resolutionRows.length !== 1
    || runRows.length !== 1 || shardRows.length !== 1) {
    integrityError("覆盖记忆来源、身份或搜索运行上下文不完整");
  }
  return {
    rawRecord: rawRecordFromRow(rawRows[0]!),
    hit,
    run: {
      id: String(runRows[0]!.id),
      teamId: String(runRows[0]!.team_id),
      ownerId: String(runRows[0]!.owner_id),
      campaignId: String(runRows[0]!.campaign_id),
      strategyId: String(runRows[0]!.strategy_id)
    } as unknown as ProspectSearchRun,
    shard: {
      id: String(shardRows[0]!.id),
      teamId: String(shardRows[0]!.team_id),
      runId: String(shardRows[0]!.run_id)
    } as unknown as ProspectRunShard
  };
}

export function transactionStore(
  store: CrmStore,
  coverageState: ProspectCoverageState,
  overrides: Partial<CrmStore> = {}
): CrmStore {
  return {
    ...store,
    ...overrides,
    mode: "memory",
    tenantProspects: structuredClone(coverageState.tenantProspects),
    prospectCoverageEvents:
      structuredClone(coverageState.prospectCoverageEvents),
    async persist() {
      // Dedicated transaction persists the generated event and projection.
    },
    async readBarrier() {
      // Transaction-local snapshot is already consistent.
    }
  };
}

export async function lockTeamGuard(
  connection: mysql.PoolConnection,
  teamId: string,
  at: string
) {
  await connection.query(
    `INSERT INTO prospect_coverage_team_guards (
       team_id,guard_version,updated_at
     ) VALUES (?,1,?)
     ON DUPLICATE KEY UPDATE team_id = VALUES(team_id)`,
    [teamId, new Date(at)]
  );
  const rows = await queryRows<{ guard_version: number | string }>(
    connection,
    `SELECT guard_version FROM prospect_coverage_team_guards
     WHERE team_id = ? FOR UPDATE`,
    [teamId]
  );
  if (rows.length !== 1) integrityError("无法锁定团队覆盖记忆 Guard");
}

export function mysqlErrorNumber(error: unknown) {
  if (!error || typeof error !== "object") return 0;
  const details = error as { errno?: number; code?: string };
  if (details.errno) return Number(details.errno);
  if (details.code === "ER_LOCK_DEADLOCK") return 1213;
  if (details.code === "ER_LOCK_WAIT_TIMEOUT") return 1205;
  return 0;
}

function normalizeRecordInput(
  input: RecordProspectCoveragePersistedInput
) {
  const normalized = structuredClone(input);
  normalized.coveredAt = iso(normalized.coveredAt);
  if (normalized.nextReviewAt) {
    normalized.nextReviewAt = iso(normalized.nextReviewAt);
  }
  normalized.evidence = normalized.evidence?.map((item) => ({
    ...item,
    observedAt: iso(item.observedAt),
    expiresAt: item.expiresAt ? iso(item.expiresAt) : undefined
  }));
  return normalized;
}

function normalizeDispositionInput(
  input: SetTenantProspectDispositionPersistedInput
) {
  const normalized = structuredClone(input);
  normalized.effectiveAt = iso(normalized.effectiveAt);
  if (normalized.excludedUntil) {
    normalized.excludedUntil = iso(normalized.excludedUntil);
  }
  if (normalized.nextReviewAt) {
    normalized.nextReviewAt = iso(normalized.nextReviewAt);
  }
  return normalized;
}

export async function recordProspectCoverageMysql(
  pool: mysql.Pool,
  store: CrmStore,
  rawInput: RecordProspectCoveragePersistedInput
): Promise<RecordProspectCoverageResult> {
  const input = normalizeRecordInput(rawInput);
  const secrets = configuredSecrets(true)!;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    let commitStarted = false;
    let destroyed = false;
    try {
      await connection.query(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
      );
      await connection.beginTransaction();
      transactionStarted = true;
      await initializeMetadata(connection, secrets, input.coveredAt);
      await lockTeamGuard(connection, input.teamId, input.coveredAt);
      const context = await lockCoverageContext(connection, input);
      const coverageState = await loadProspectCoverageState(
        connection,
        input.teamId
      );
      const identityState = await loadOrganizationIdentityState(
        connection,
        undefined,
        input.teamId
      );
      const local = transactionStore(store, coverageState, {
        ...identityState,
        prospectSourceRawRecords: [context.rawRecord],
        prospectSourceRawHits: [context.hit],
        prospectSearchRuns: [context.run],
        prospectRunShards: [context.shard]
      });
      const result = recordProspectCoverage(local, {
        ...input,
        coverageSecret: secrets.stateSecret
      });
      if (!result.idempotent) {
        await persistProspectAndEvent(
          connection,
          result.prospect,
          result.event,
          secrets
        );
        await connection.query(
          `UPDATE prospect_coverage_team_guards
           SET guard_version = guard_version + 1, updated_at = ?
           WHERE team_id = ?`,
          [new Date(input.coveredAt), input.teamId]
        );
      }
      commitStarted = true;
      await connection.commit();
      transactionStarted = false;
      await ensureProspectCoverageTeamCache(pool, store, input.teamId);
      return result;
    } catch (error) {
      if (commitStarted) {
        destroyed = true;
        connection.destroy();
        if (attempt < 3) continue;
        throw new ProspectCoverageMemoryError(
          "PROSPECT_COVERAGE_COMMIT_OUTCOME_UNKNOWN",
          "覆盖记忆事务 COMMIT 结果无法确认"
        );
      }
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch {
          destroyed = true;
          connection.destroy();
          integrityError("覆盖记忆事务回滚结果无法确认");
        }
      }
      if ([1205, 1213].includes(mysqlErrorNumber(error))) {
        if (attempt < 3) continue;
        throw new ProspectCoverageMemoryError(
          "PROSPECT_COVERAGE_CONCURRENCY_RETRY_EXHAUSTED",
          "覆盖记忆并发重试次数已耗尽"
        );
      }
      throw error;
    } finally {
      if (!destroyed) connection.release();
    }
  }
  integrityError("覆盖记忆事务未返回结果");
}

export async function setTenantProspectDispositionMysql(
  pool: mysql.Pool,
  store: CrmStore,
  rawInput: SetTenantProspectDispositionPersistedInput
): Promise<SetTenantProspectDispositionResult> {
  const input = normalizeDispositionInput(rawInput);
  const secrets = configuredSecrets(true)!;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    let commitStarted = false;
    let destroyed = false;
    try {
      await connection.query(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
      );
      await connection.beginTransaction();
      transactionStarted = true;
      await initializeMetadata(connection, secrets, input.effectiveAt);
      await lockTeamGuard(connection, input.teamId, input.effectiveAt);
      const coverageState = await loadProspectCoverageState(
        connection,
        input.teamId
      );
      const crm = await crmReferenceRows(connection, input);
      const local = transactionStore(store, coverageState, crm);
      const result = setTenantProspectDisposition(local, {
        ...input,
        coverageSecret: secrets.stateSecret
      });
      if (!result.idempotent) {
        await persistProspectAndEvent(
          connection,
          result.prospect,
          result.event,
          secrets
        );
        await connection.query(
          `UPDATE prospect_coverage_team_guards
           SET guard_version = guard_version + 1, updated_at = ?
           WHERE team_id = ?`,
          [new Date(input.effectiveAt), input.teamId]
        );
      }
      commitStarted = true;
      await connection.commit();
      transactionStarted = false;
      await ensureProspectCoverageTeamCache(pool, store, input.teamId);
      return result;
    } catch (error) {
      if (commitStarted) {
        destroyed = true;
        connection.destroy();
        if (attempt < 3) continue;
        throw new ProspectCoverageMemoryError(
          "PROSPECT_COVERAGE_COMMIT_OUTCOME_UNKNOWN",
          "候选处置事务 COMMIT 结果无法确认"
        );
      }
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch {
          destroyed = true;
          connection.destroy();
          integrityError("候选处置事务回滚结果无法确认");
        }
      }
      if ([1205, 1213].includes(mysqlErrorNumber(error))) {
        if (attempt < 3) continue;
        throw new ProspectCoverageMemoryError(
          "PROSPECT_COVERAGE_CONCURRENCY_RETRY_EXHAUSTED",
          "候选处置并发重试次数已耗尽"
        );
      }
      throw error;
    } finally {
      if (!destroyed) connection.release();
    }
  }
  integrityError("候选处置事务未返回结果");
}
