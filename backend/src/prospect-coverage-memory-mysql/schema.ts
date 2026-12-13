// 覆盖记忆的建表、去重索引、owner 外键与团队缓存
import { CoverageSecrets, canonical, configurationError, integrityError, metadataBase, metadataMac } from "./crypto.js";
import { iso, loadProspectCoverageState, queryRows } from "./state.js";
import mysql from "mysql2/promise";
import {
  PROSPECT_COVERAGE_MEMORY_CONTRACT,
  ProspectCoverageMemoryError,
  prospectCoverageEventFactHash,
  recordProspectCoverage,
  setTenantProspectDisposition,
  tenantProspectFactHash
} from "../prospect-coverage-memory.js";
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

export const PERSISTENCE_SCHEMA_VERSION = "prospect-coverage-mysql-v1";

export const CANONICAL_VERSION = "canonical-json-v1";

export const HKDF_VERSION = "hkdf-sha256-v1";

const SCHEMA_LOCK = "goodjob_prospect_coverage_schema_v1";

export const HKDF_SALT = Buffer.from("goodjob-prospect-coverage-v1", "utf8");

export const HASH_PATTERN = /^[a-f0-9]{64}$/u;

const coverageCacheVersions =
  new WeakMap<CrmStore, Map<string, number>>();

export type QuerySource = Pick<mysql.Pool | mysql.PoolConnection, "query">;

export type ProspectCoverageState = {
  tenantProspects: TenantProspect[];
  prospectCoverageEvents: ProspectCoverageEvent[];
};

export const EMPTY_STATE: ProspectCoverageState = {
  tenantProspects: [],
  prospectCoverageEvents: []
};

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS prospect_coverage_contract_metadata (
    id TINYINT PRIMARY KEY,
    contract_version VARCHAR(80) NOT NULL,
    persistence_schema_version VARCHAR(80) NOT NULL,
    canonical_version VARCHAR(40) NOT NULL,
    hash_algorithm VARCHAR(40) NOT NULL,
    hkdf_version VARCHAR(40) NOT NULL,
    key_fingerprint CHAR(64) NOT NULL,
    status VARCHAR(20) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    metadata_mac CHAR(64) NOT NULL,
    CONSTRAINT chk_pc_metadata_singleton CHECK (id = 1),
    CONSTRAINT chk_pc_metadata_status CHECK (status = 'active')
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS prospect_coverage_team_guards (
    team_id VARCHAR(64) PRIMARY KEY,
    guard_version BIGINT NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    CONSTRAINT chk_pc_guard_version CHECK (guard_version >= 1)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS tenant_prospects (
    id VARCHAR(90) PRIMARY KEY,
    team_id VARCHAR(64) NOT NULL,
    organization_id VARCHAR(90) NOT NULL,
    lifecycle_status VARCHAR(30) NOT NULL,
    last_classification VARCHAR(40) NOT NULL,
    queue_state VARCHAR(30) NOT NULL,
    queue_reason_code VARCHAR(200) NOT NULL,
    first_seen_at DATETIME(3) NOT NULL,
    last_seen_at DATETIME(3) NOT NULL,
    last_material_change_at DATETIME(3) NOT NULL,
    last_queued_at DATETIME(3) NULL,
    last_reviewed_at DATETIME(3) NULL,
    next_review_at DATETIME(3) NULL,
    hit_count BIGINT NOT NULL,
    source_count BIGINT NOT NULL,
    evidence_count BIGINT NOT NULL,
    source_key_hashes_json MEDIUMTEXT NOT NULL,
    material_evidence_key_hashes_json MEDIUMTEXT NOT NULL,
    exclusion_scope VARCHAR(30) NOT NULL,
    exclusion_mode VARCHAR(30) NOT NULL,
    exclusion_reason_code VARCHAR(200) NOT NULL,
    excluded_until DATETIME(3) NULL,
    lead_id VARCHAR(64) NOT NULL,
    customer_id VARCHAR(64) NOT NULL,
    deal_id VARCHAR(64) NOT NULL,
    version_no BIGINT NOT NULL,
    event_count BIGINT NOT NULL,
    event_tail_hash CHAR(64) NOT NULL,
    prospect_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_pc_prospect_team_id(team_id, id),
    UNIQUE KEY uk_pc_prospect_team_organization(team_id, organization_id),
    CONSTRAINT fk_pc_prospect_organization
      FOREIGN KEY (team_id, organization_id)
      REFERENCES organizations(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_pc_prospect_status CHECK (
      lifecycle_status IN ('active','excluded','do_not_contact','converted')
    ),
    CONSTRAINT chk_pc_prospect_classification CHECK (
      last_classification IN (
        'net_new','new_intelligence','due_review','duplicate','excluded'
      )
    ),
    CONSTRAINT chk_pc_prospect_queue CHECK (
      queue_state IN ('none','pending','suppressed','converted')
    ),
    CONSTRAINT chk_pc_prospect_exclusion_scope CHECK (
      exclusion_scope IN ('none','organization','team')
    ),
    CONSTRAINT chk_pc_prospect_exclusion_mode CHECK (
      exclusion_mode IN ('none','temporary','permanent')
    ),
    CONSTRAINT chk_pc_prospect_counts CHECK (
      hit_count >= 1 AND source_count >= 1 AND evidence_count >= 0
      AND version_no >= 1 AND event_count >= 1
    )
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS prospect_coverage_events (
    id VARCHAR(90) PRIMARY KEY,
    prospect_id VARCHAR(90) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    organization_id VARCHAR(90) NOT NULL,
    resolution_id VARCHAR(90) NULL,
    raw_record_id VARCHAR(90) NULL,
    source_hit_id VARCHAR(90) NULL,
    campaign_id VARCHAR(80) NULL,
    strategy_id VARCHAR(80) NULL,
    run_id VARCHAR(80) NULL,
    shard_id VARCHAR(90) NULL,
    sequence_no BIGINT NOT NULL,
    event_type VARCHAR(40) NOT NULL,
    disposition_action VARCHAR(40) NOT NULL,
    classification VARCHAR(40) NOT NULL,
    queue_action VARCHAR(30) NOT NULL,
    reason_code VARCHAR(200) NOT NULL,
    processing_key_hash CHAR(64) NOT NULL,
    request_hash CHAR(64) NOT NULL,
    new_evidence_key_hashes_json MEDIUMTEXT NOT NULL,
    new_source_key_hashes_json MEDIUMTEXT NOT NULL,
    evidence_snapshot_hash CHAR(64) NOT NULL,
    source_snapshot_hash CHAR(64) NOT NULL,
    previous_event_hash CHAR(64) NOT NULL,
    event_hash CHAR(64) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    row_mac CHAR(64) NOT NULL,
    UNIQUE KEY uk_pc_event_team_id(team_id, id),
    UNIQUE KEY uk_pc_event_processing(team_id, processing_key_hash),
    UNIQUE KEY uk_pc_event_prospect_sequence(
      team_id, prospect_id, sequence_no
    ),
    CONSTRAINT fk_pc_event_prospect
      FOREIGN KEY (team_id, prospect_id)
      REFERENCES tenant_prospects(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_pc_event_organization
      FOREIGN KEY (team_id, organization_id)
      REFERENCES organizations(team_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_pc_event_resolution
      FOREIGN KEY (team_id, owner_id, resolution_id)
      REFERENCES organization_identity_resolutions(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_pc_event_raw
      FOREIGN KEY (team_id, owner_id, raw_record_id)
      REFERENCES prospect_source_raw_records(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_pc_event_hit
      FOREIGN KEY (team_id, owner_id, source_hit_id)
      REFERENCES prospect_source_raw_hits(team_id, owner_id, id)
      ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT chk_pc_event_sequence CHECK (sequence_no >= 1),
    CONSTRAINT chk_pc_event_type CHECK (
      event_type IN ('coverage_classified','disposition_changed')
    ),
    CONSTRAINT chk_pc_event_queue_action CHECK (
      queue_action IN ('enqueue','suppress','none')
    )
  ) ENGINE=InnoDB`
];

async function coverageFactCount(source: QuerySource) {
  const prospects = await queryRows<{ count: number | string }>(
    source,
    "SELECT COUNT(*) AS count FROM tenant_prospects"
  );
  const events = await queryRows<{ count: number | string }>(
    source,
    "SELECT COUNT(*) AS count FROM prospect_coverage_events"
  );
  return Number(prospects[0]?.count || 0)
    + Number(events[0]?.count || 0);
}

export async function validateMetadata(
  source: QuerySource,
  secrets: CoverageSecrets | null,
  lockForUpdate = false
) {
  const rows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM prospect_coverage_contract_metadata
     WHERE id = 1${lockForUpdate ? " FOR UPDATE" : ""}`
  );
  if (!rows.length) {
    if (await coverageFactCount(source)) {
      integrityError("覆盖记忆事实存在但缺少 Contract Metadata");
    }
    return false;
  }
  if (rows.length !== 1) integrityError("覆盖记忆 Metadata 不唯一");
  if (!secrets) {
    configurationError("已有覆盖记忆数据，但服务端覆盖密钥未配置");
  }
  const row = rows[0]!;
  const createdAt = iso(row.created_at);
  const expected = metadataBase(secrets, createdAt);
  for (const [key, value] of Object.entries(expected)) {
    const actual = key === "created_at" ? createdAt : row[key];
    if (String(actual ?? "") !== String(value)) {
      configurationError("覆盖记忆 Metadata 与当前合同或密钥不一致");
    }
  }
  if (String(row.metadata_mac || "")
    !== metadataMac(expected, secrets)) {
    integrityError("覆盖记忆 Metadata MAC 校验失败");
  }
  return true;
}

export async function initializeMetadata(
  connection: mysql.PoolConnection,
  secrets: CoverageSecrets,
  createdAt: string
) {
  if (await validateMetadata(connection, secrets, true)) return;
  const expected = metadataBase(secrets, createdAt);
  await connection.query(
    `INSERT INTO prospect_coverage_contract_metadata (
       id,contract_version,persistence_schema_version,canonical_version,
       hash_algorithm,hkdf_version,key_fingerprint,status,created_at,
       metadata_mac
     ) VALUES (?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE id = VALUES(id)`,
    [
      expected.id,
      expected.contract_version,
      expected.persistence_schema_version,
      expected.canonical_version,
      expected.hash_algorithm,
      expected.hkdf_version,
      expected.key_fingerprint,
      expected.status,
      new Date(expected.created_at),
      metadataMac(expected, secrets)
    ]
  );
  if (!await validateMetadata(connection, secrets, true)) {
    integrityError("覆盖记忆 Metadata 初始化失败");
  }
}

async function ensureUniqueIndex(
  pool: mysql.Pool,
  table: string,
  index: string,
  columns: string[]
) {
  const rows = await queryRows<{
    columnName: string;
    nonUnique: number | string;
  }>(
    pool,
    `SELECT column_name AS columnName, non_unique AS nonUnique
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = ? AND index_name = ?
     ORDER BY seq_in_index`,
    [table, index]
  );
  const matches = rows.length === columns.length
    && rows.every((row, position) =>
      Number(row.nonUnique) === 0
      && row.columnName === columns[position]
    );
  if (matches) return;
  if (rows.length) {
    await pool.query(
      `ALTER TABLE \`${table}\` DROP INDEX \`${index}\``
    );
  }
  await pool.query(
    `ALTER TABLE \`${table}\`
     ADD UNIQUE KEY \`${index}\` (
       ${columns.map((column) => `\`${column}\``).join(",")}
     )`
  );
}

async function ensureOwnerForeignKey(
  pool: mysql.Pool,
  input: {
    constraint: string;
    columns: string[];
    referencedTable: string;
    referencedColumns: string[];
  }
) {
  const rows = await queryRows<{
    columnName: string;
    referencedTable: string;
    referencedColumn: string;
  }>(
    pool,
    `SELECT column_name AS columnName,
            referenced_table_name AS referencedTable,
            referenced_column_name AS referencedColumn
     FROM information_schema.key_column_usage
     WHERE table_schema = DATABASE()
       AND table_name = 'prospect_source_raw_hits'
       AND constraint_name = ?
     ORDER BY ordinal_position`,
    [input.constraint]
  );
  const matches = rows.length === input.columns.length
    && rows.every((row, position) =>
      row.columnName === input.columns[position]
      && row.referencedTable === input.referencedTable
      && row.referencedColumn === input.referencedColumns[position]
    );
  if (matches) return;
  if (rows.length) {
    await pool.query(
      `ALTER TABLE prospect_source_raw_hits
       DROP FOREIGN KEY \`${input.constraint}\``
    );
  }
  await pool.query(
    `ALTER TABLE prospect_source_raw_hits
     ADD CONSTRAINT \`${input.constraint}\`
     FOREIGN KEY (${input.columns.map((item) => `\`${item}\``).join(",")})
     REFERENCES \`${input.referencedTable}\` (
       ${input.referencedColumns.map((item) => `\`${item}\``).join(",")}
     )
     ON UPDATE RESTRICT ON DELETE RESTRICT`
  );
}

async function strengthenRawOwnerSchema(pool: mysql.Pool) {
  const mismatches = await queryRows<{ count: number | string }>(
    pool,
    `SELECT COUNT(*) AS count
     FROM prospect_source_raw_hits hit
     INNER JOIN prospect_source_raw_batches batch
       ON batch.team_id = hit.team_id AND batch.id = hit.batch_id
     INNER JOIN prospect_source_raw_records record
       ON record.team_id = hit.team_id AND record.id = hit.record_id
     WHERE hit.owner_id <> batch.owner_id
        OR hit.owner_id <> record.owner_id`
  );
  if (Number(mismatches[0]?.count || 0) > 0) {
    integrityError("Provider Raw Hit 已存在跨 Owner 引用，拒绝升级");
  }
  await ensureUniqueIndex(
    pool,
    "prospect_source_raw_batches",
    "uk_ps_raw_batch_team_owner_id",
    ["team_id", "owner_id", "id"]
  );
  await ensureUniqueIndex(
    pool,
    "prospect_source_raw_hits",
    "uk_ps_raw_hit_team_owner_id",
    ["team_id", "owner_id", "id"]
  );
  await ensureOwnerForeignKey(pool, {
    constraint: "fk_ps_raw_hit_batch",
    columns: ["team_id", "owner_id", "batch_id"],
    referencedTable: "prospect_source_raw_batches",
    referencedColumns: ["team_id", "owner_id", "id"]
  });
  await ensureOwnerForeignKey(pool, {
    constraint: "fk_ps_raw_hit_record",
    columns: ["team_id", "owner_id", "record_id"],
    referencedTable: "prospect_source_raw_records",
    referencedColumns: ["team_id", "owner_id", "id"]
  });
}

export async function ensureProspectCoverageSchema(pool: mysql.Pool) {
  const connection = await pool.getConnection();
  let acquired = false;
  try {
    const lock = await queryRows<{ acquired: number | string }>(
      connection,
      "SELECT GET_LOCK(?, 30) AS acquired",
      [SCHEMA_LOCK]
    );
    acquired = Number(lock[0]?.acquired || 0) === 1;
    if (!acquired) configurationError("无法获取覆盖记忆 Schema 锁");
    await strengthenRawOwnerSchema(pool);
    for (const sql of SCHEMA_SQL) await connection.query(sql);
    const engines = await queryRows<{
      tableName: string;
      engineName: string;
    }>(
      connection,
      `SELECT table_name AS tableName, engine AS engineName
       FROM information_schema.tables
       WHERE table_schema = DATABASE()
         AND table_name IN (
           'prospect_coverage_contract_metadata',
           'prospect_coverage_team_guards',
           'tenant_prospects',
           'prospect_coverage_events'
         )`
    );
    if (engines.length !== 4
      || engines.some((row) =>
        String(row.engineName || "").toLowerCase() !== "innodb"
      )) {
      configurationError(
        "覆盖记忆 Schema 必须完整使用 InnoDB，当前为 "
          + canonical(engines)
      );
    }
  } finally {
    if (acquired) {
      await connection.query("SELECT RELEASE_LOCK(?)", [SCHEMA_LOCK]);
    }
    connection.release();
  }
}

function replaceTeamState(
  store: CrmStore,
  teamId: string,
  state: ProspectCoverageState,
  version: number
) {
  const versions = coverageCacheVersions.get(store)
    || new Map<string, number>();
  const current = versions.get(teamId) || 0;
  if (version < current) return false;
  store.tenantProspects.splice(
    0,
    store.tenantProspects.length,
    ...store.tenantProspects.filter((item) => item.teamId !== teamId),
    ...structuredClone(state.tenantProspects)
  );
  store.prospectCoverageEvents.splice(
    0,
    store.prospectCoverageEvents.length,
    ...store.prospectCoverageEvents.filter((item) => item.teamId !== teamId),
    ...structuredClone(state.prospectCoverageEvents)
  );
  versions.set(teamId, version);
  coverageCacheVersions.set(store, versions);
  return true;
}

async function refreshTeamCache(
  pool: mysql.Pool,
  store: CrmStore,
  teamId: string
) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  let destroyed = false;
  try {
    await connection.query(
      "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
    );
    await connection.beginTransaction();
    transactionStarted = true;
    const guards = await queryRows<{ guard_version: number | string }>(
      connection,
      `SELECT guard_version
       FROM prospect_coverage_team_guards
       WHERE team_id = ? FOR UPDATE`,
      [teamId]
    );
    if (guards.length !== 1) {
      integrityError("刷新覆盖记忆缓存时缺少团队 Guard");
    }
    const version = Number(guards[0]!.guard_version);
    const state = await loadProspectCoverageState(connection, teamId);
    await connection.commit();
    transactionStarted = false;
    replaceTeamState(store, teamId, state, version);
  } catch {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch {
        destroyed = true;
        connection.destroy();
      }
    }
    throw new ProspectCoverageMemoryError(
      "PROSPECT_COVERAGE_CACHE_UNAVAILABLE",
      "覆盖记忆已保存，但当前实例暂时无法刷新团队缓存，请重试"
    );
  } finally {
    if (!destroyed) connection.release();
  }
}

export async function ensureProspectCoverageTeamCache(
  pool: mysql.Pool,
  store: CrmStore,
  teamId: string
) {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await refreshTeamCache(pool, store, teamId);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
