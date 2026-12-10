/**
 * 内测计划的数据结构：5 张表 + 审计表 + users 增列。
 *
 * 全部幂等：空库、老库各跑两次都不报错（迁移和启动都会调用）。
 * 时间列统一 DATETIME(3)，SQL 里一律用 NOW(3) 取当前时间，避免 JS 与 MySQL 时区口径打架。
 */
import type mysql from "mysql2/promise";

export const BETA_SCHEMA_VERSION = "beta-program-v1";
export const BETA_TABLES = [
  "beta_identity_registry",
  "beta_registrations",
  "beta_seat_slots",
  "beta_verify_codes",
  "beta_send_logs",
  "beta_audit_logs"
] as const;

const CHARSET = "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

async function hasTable(pool: mysql.Pool, table: string) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT 1 AS ok FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1`,
    [table]
  );
  return rows.length > 0;
}

async function hasColumn(pool: mysql.Pool, table: string, column: string) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT 1 AS ok FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return rows.length > 0;
}

async function hasIndex(pool: mysql.Pool, table: string, index: string) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT 1 AS ok FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, index]
  );
  return rows.length > 0;
}

/** 名额池按容量铺行：只补缺、只删「超出容量的空行」，已占用的不动 */
export async function ensureSeatCapacity(pool: mysql.Pool, capacity: number) {
  const target = Math.max(1, Math.min(500, Math.round(capacity)));
  const values: string[] = [];
  for (let slot = 1; slot <= target; slot += 1) values.push(`(${slot})`);
  if (values.length) {
    await pool.query(`INSERT IGNORE INTO beta_seat_slots (slot_no) VALUES ${values.join(",")}`);
  }
  await pool.query("DELETE FROM beta_seat_slots WHERE slot_no > ? AND team_id IS NULL", [target]);
}

export async function ensureBetaProgramSchema(pool: mysql.Pool): Promise<{ addedUserColumns: string[] }> {
  await pool.query(`CREATE TABLE IF NOT EXISTS beta_identity_registry (
    identity_type      VARCHAR(16)  NOT NULL,
    identity_value     VARCHAR(255) NOT NULL,
    first_registered   DATETIME(3)  NOT NULL,
    last_registered    DATETIME(3)  NOT NULL,
    register_count     INT          NOT NULL DEFAULT 1,
    reapply_allowed_at DATETIME(3)  NULL,
    note               VARCHAR(255) NOT NULL DEFAULT '',
    PRIMARY KEY (identity_type, identity_value),
    KEY idx_beta_identity_first (first_registered)
  ) ${CHARSET}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS beta_registrations (
    id              VARCHAR(64)  PRIMARY KEY,
    identity_type   VARCHAR(16)  NOT NULL,
    identity_value  VARCHAR(255) NOT NULL,
    identity_masked VARCHAR(255) NOT NULL,
    team_id         VARCHAR(64)  NOT NULL,
    user_id         VARCHAR(64)  NOT NULL,
    slot_no         INT          NOT NULL,
    reg_status      VARCHAR(20)  NOT NULL,
    registered_at   DATETIME(3)  NOT NULL,
    expires_at      DATETIME(3)  NOT NULL,
    released_at     DATETIME(3)  NULL,
    notice_sent_at  DATETIME(3)  NULL,
    register_ip     VARCHAR(64)  NOT NULL DEFAULT '',
    user_agent      VARCHAR(255) NOT NULL DEFAULT '',
    KEY idx_beta_reg_status (reg_status, expires_at),
    KEY idx_beta_reg_team (team_id),
    KEY idx_beta_reg_identity (identity_type, identity_value)
  ) ${CHARSET}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS beta_seat_slots (
    slot_no     INT          PRIMARY KEY,
    team_id     VARCHAR(64)  NULL,
    assigned_at DATETIME(3)  NULL,
    released_at DATETIME(3)  NULL,
    UNIQUE KEY uk_beta_slot_team (team_id)
  ) ${CHARSET}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS beta_verify_codes (
    id          VARCHAR(64)  PRIMARY KEY,
    channel     VARCHAR(16)  NOT NULL,
    target      VARCHAR(255) NOT NULL,
    code_hash   VARCHAR(64)  NOT NULL,
    salt        VARCHAR(64)  NOT NULL,
    purpose     VARCHAR(32)  NOT NULL,
    expires_at  DATETIME(3)  NOT NULL,
    attempts    INT          NOT NULL DEFAULT 0,
    consumed_at DATETIME(3)  NULL,
    created_ip  VARCHAR(64)  NOT NULL DEFAULT '',
    created_at  DATETIME(3)  NOT NULL,
    KEY idx_beta_code_target (target, created_at),
    KEY idx_beta_code_channel (channel, created_at)
  ) ${CHARSET}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS beta_send_logs (
    id            VARCHAR(64)  PRIMARY KEY,
    channel       VARCHAR(16)  NOT NULL,
    purpose       VARCHAR(32)  NOT NULL,
    target_masked VARCHAR(255) NOT NULL,
    provider      VARCHAR(32)  NOT NULL DEFAULT '',
    send_status   VARCHAR(16)  NOT NULL,
    error_code    VARCHAR(64)  NOT NULL DEFAULT '',
    latency_ms    INT          NOT NULL DEFAULT 0,
    created_ip    VARCHAR(64)  NOT NULL DEFAULT '',
    created_at    DATETIME(3)  NOT NULL,
    KEY idx_beta_send_channel (channel, created_at),
    KEY idx_beta_send_purpose (purpose, created_at)
  ) ${CHARSET}`);

  await pool.query(`CREATE TABLE IF NOT EXISTS beta_audit_logs (
    id          VARCHAR(64)  PRIMARY KEY,
    actor_id    VARCHAR(64)  NOT NULL,
    actor_name  VARCHAR(120) NOT NULL DEFAULT '',
    action      VARCHAR(80)  NOT NULL,
    target      VARCHAR(255) NOT NULL DEFAULT '',
    before_json TEXT         NULL,
    after_json  TEXT         NULL,
    created_at  DATETIME(3)  NOT NULL,
    KEY idx_beta_audit_created (created_at)
  ) ${CHARSET}`);

  const addedUserColumns: string[] = [];
  // 空库首次迁移时 users 还没建（ensureSchema 先跑）——此时跳过增列，交给下一次调用补
  if (await hasTable(pool, "users")) {
    const userColumns: Array<[string, string]> = [
      ["phone", "VARCHAR(32) NULL"],
      ["phone_verified_at", "DATETIME(3) NULL"],
      ["email_verified_at", "DATETIME(3) NULL"]
    ];
    for (const [column, definition] of userColumns) {
      if (await hasColumn(pool, "users", column)) continue;
      await pool.query(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
      addedUserColumns.push(column);
    }
    if (!(await hasIndex(pool, "users", "uk_users_phone"))) {
      await pool.query("ALTER TABLE users ADD UNIQUE KEY uk_users_phone (phone)");
    }
  }

  await ensureSeatCapacity(pool, 50);
  return { addedUserColumns };
}
