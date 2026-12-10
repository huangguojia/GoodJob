// 建表辅助：ensureColumn/Index/Check、widen、peers
import { MysqlQuerySource } from "./../loaders/trade.js";
import mysql from "mysql2/promise";

export async function rows<T>(pool: MysqlQuerySource, sql: string): Promise<T[]> {
  const [result] = await pool.query(sql);
  return result as T[];
}

export async function ensurePeersTable(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS peers (
    id VARCHAR(64) PRIMARY KEY,
    company VARCHAR(200) NOT NULL,
    country VARCHAR(80) DEFAULT '',
    industry TEXT,
    relations VARCHAR(120) DEFAULT '',
    contact VARCHAR(120) DEFAULT '',
    phone VARCHAR(80) DEFAULT '',
    email VARCHAR(160) DEFAULT '',
    wechat VARCHAR(80) DEFAULT '',
    website VARCHAR(255) DEFAULT '',
    remark TEXT,
    source VARCHAR(120) DEFAULT '',
    owner_id VARCHAR(64) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_peers_owner(owner_id),
    INDEX idx_peers_team(team_id)
  )`);
}

export async function ensureColumn(pool: mysql.Pool, table: string, column: string, definition: string) {
  const [result] = await pool.query(
    "SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
    [table, column]
  );
  const exists = Number((result as Array<{ count: number }>)[0]?.count || 0) > 0;
  if (!exists) {
    try {
      await pool.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    } catch (err: any) {
      if (err?.errno !== 1060 && err?.code !== 'ER_DUP_FIELDNAME') throw err;
    }
  }
}

export async function widenColumn(pool: mysql.Pool, table: string, column: string, definition: string) {
  const [result] = await pool.query(
    "SELECT COLUMN_TYPE FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
    [table, column]
  );
  const current = String((result as Array<{ COLUMN_TYPE?: string }>)[0]?.COLUMN_TYPE || "").toLowerCase().replace(/\s+/g, "");
  const target = definition.toLowerCase().replace(/\s+/g, "");
  if (!current || current === target) return;
  await pool.query(`ALTER TABLE ${table} MODIFY COLUMN ${column} ${definition}`);
}

export async function ensureIndex(pool: mysql.Pool, table: string, indexName: string, definition: string) {
  const [result] = await pool.query(
    "SELECT COUNT(*) AS count FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?",
    [table, indexName]
  );
  const exists = Number((result as Array<{ count: number }>)[0]?.count || 0) > 0;
  if (exists) return;
  try {
    await pool.query(`ALTER TABLE ${table} ADD INDEX ${indexName} ${definition}`);
  } catch (err: any) {
    if (err?.errno !== 1061 && err?.code !== "ER_DUP_KEYNAME") throw err;
  }
}

export async function ensureDatetimePrecision(
  pool: mysql.Pool,
  table: string,
  column: string,
  nullable: boolean
) {
  const [result] = await pool.query(
    `SELECT data_type AS dataType,
            datetime_precision AS datetimePrecision,
            is_nullable AS isNullable
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = ?
       AND column_name = ?`,
    [table, column]
  );
  const current = (result as Array<{
    dataType: string;
    datetimePrecision: number | null;
    isNullable: "YES" | "NO";
  }>)[0];
  if (
    current?.dataType === "datetime"
    && Number(current.datetimePrecision || 0) === 3
    && (current.isNullable === "YES") === nullable
  ) return;
  await pool.query(
    `ALTER TABLE \`${table}\`
     MODIFY COLUMN \`${column}\` DATETIME(3) ${nullable ? "NULL" : "NOT NULL"}`
  );
}

export async function ensureUniqueIndex(pool: mysql.Pool, table: string, index: string, columns: string[]) {
  const [result] = await pool.query(
    "SELECT column_name AS columnName, non_unique AS nonUnique FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? ORDER BY seq_in_index",
    [table, index]
  );
  const indexRows = result as Array<{ columnName: string; nonUnique: number }>;
  const current = indexRows.map((row) => row.columnName);
  const isUnique = indexRows.length > 0
    && indexRows.every((row) => Number(row.nonUnique) === 0);
  if (isUnique
    && current.length === columns.length
    && current.every((column, position) => column === columns[position])) return;
  if (current.length) await pool.query(`ALTER TABLE \`${table}\` DROP INDEX \`${index}\``);
  await pool.query(`ALTER TABLE \`${table}\` ADD UNIQUE KEY \`${index}\` (${columns.map((column) => `\`${column}\``).join(", ")})`);
}

export async function ensureCheckConstraint(
  pool: mysql.Pool,
  table: string,
  constraint: string,
  expression: string
) {
  const [result] = await pool.query(
    `SELECT COUNT(*) AS count
     FROM information_schema.table_constraints
     WHERE table_schema = DATABASE()
       AND table_name = ?
       AND constraint_name = ?
       AND constraint_type = 'CHECK'`,
    [table, constraint]
  );
  const exists = Number(
    (result as Array<{ count: number }>)[0]?.count || 0
  ) > 0;
  if (!exists) {
    await pool.query(
      `ALTER TABLE \`${table}\`
       ADD CONSTRAINT \`${constraint}\` CHECK (${expression})`
    );
  }
}

export async function replaceCheckConstraint(
  pool: mysql.Pool,
  table: string,
  constraint: string,
  expression: string
) {
  const [result] = await pool.query(
    `SELECT COUNT(*) AS count
     FROM information_schema.table_constraints
     WHERE table_schema = DATABASE()
       AND table_name = ?
       AND constraint_name = ?
       AND constraint_type = 'CHECK'`,
    [table, constraint]
  );
  const exists = Number(
    (result as Array<{ count: number }>)[0]?.count || 0
  ) > 0;
  if (exists) {
    await pool.query(
      `ALTER TABLE \`${table}\` DROP CHECK \`${constraint}\``
    );
  }
  await pool.query(
    `ALTER TABLE \`${table}\`
     ADD CONSTRAINT \`${constraint}\` CHECK (${expression})`
  );
}

export async function repairAgentJobIdempotencyIntegrity(pool: mysql.Pool) {
  await pool.query(
    `DELETE alias
     FROM agent_job_idempotency_aliases alias
     LEFT JOIN agent_jobs job ON job.id = alias.job_id
     WHERE job.id IS NULL`
  );

  const scopeMismatch = await rows<{ count: number }>(
    pool,
    `SELECT COUNT(*) AS count
     FROM agent_job_idempotency_aliases alias
     INNER JOIN agent_jobs job ON job.id = alias.job_id
     WHERE alias.team_id <> job.team_id OR alias.job_type <> job.job_type`
  );
  if (Number(scopeMismatch[0]?.count || 0) > 0) {
    throw new Error("智能任务幂等别名与目标任务的团队或任务类型不一致");
  }

  const duplicatePrimary = await rows<{ count: number }>(
    pool,
    `SELECT COUNT(*) AS count
     FROM (
       SELECT team_id, job_type, idempotency_key
       FROM agent_jobs
       GROUP BY team_id, job_type, idempotency_key
       HAVING COUNT(*) > 1
     ) duplicate_keys`
  );
  if (Number(duplicatePrimary[0]?.count || 0) > 0) {
    throw new Error("智能任务主幂等键存在重复绑定");
  }

  const duplicateAlias = await rows<{ count: number }>(
    pool,
    `SELECT COUNT(*) AS count
     FROM (
       SELECT team_id, job_type, idempotency_key
       FROM agent_job_idempotency_aliases
       GROUP BY team_id, job_type, idempotency_key
       HAVING COUNT(*) > 1
     ) duplicate_keys`
  );
  if (Number(duplicateAlias[0]?.count || 0) > 0) {
    throw new Error("智能任务别名幂等键存在重复绑定");
  }

  await pool.query(
    `DELETE alias
     FROM agent_job_idempotency_aliases alias
     INNER JOIN agent_jobs job
       ON job.id = alias.job_id
      AND job.team_id = alias.team_id
      AND job.job_type = alias.job_type
      AND job.idempotency_key = alias.idempotency_key`
  );

  const crossTableConflict = await rows<{ count: number }>(
    pool,
    `SELECT COUNT(*) AS count
     FROM agent_job_idempotency_aliases alias
     INNER JOIN agent_jobs job
       ON job.team_id = alias.team_id
      AND job.job_type = alias.job_type
      AND job.idempotency_key = alias.idempotency_key
     WHERE job.id <> alias.job_id`
  );
  if (Number(crossTableConflict[0]?.count || 0) > 0) {
    throw new Error("智能任务幂等键在主任务与别名之间存在冲突绑定");
  }
}
