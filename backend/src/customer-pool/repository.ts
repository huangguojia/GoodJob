import type { Pool } from "mysql2/promise";

// ---------------------------------------------------------------------------
// 客户池（米欧试点）的独立存储：加价口径、拜访记录、联系人、DDP 报价、话术模板、
// 名片照片、团队设置、导入记录。
//
// 为什么不进 store / persistAll：和 supplier-repository 同一个理由 —— persistAll 是
// 「整表 DELETE + 全量 INSERT」，新模块背上去会拖慢每一次写请求。
//
// 为什么是一张文档表（kind + payload JSON）而不是七张表：这些实体都按「团队 + 类型」
// 整批读、按 id 单行写，没有跨表 JOIN，也不需要按字段过滤（客户维度用 customer_id 列）。
// 一张表让 MySQL 和内存两个档位的实现保持同一套语义，试点阶段字段还会变，
// 不必每改一个字段就写一次 ALTER。
// ---------------------------------------------------------------------------

export type PoolRecordKind =
  | "markup_rule"
  | "visit_record"
  | "contact"
  | "ddp_quote"
  | "script_template"
  | "card_image"
  | "settings"
  | "import_run";

export interface PoolRecordBase {
  id: string;
  teamId: string;
  customerId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PoolRecordRepository {
  readonly mode: "memory" | "mysql";
  list<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, filter?: { customerId?: string }): Promise<T[]>;
  get<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, id: string): Promise<T | null>;
  put<T extends PoolRecordBase>(kind: PoolRecordKind, record: T): Promise<T>;
  remove(teamId: string, kind: PoolRecordKind, id: string): Promise<boolean>;
  removeByCustomer(teamId: string, customerId: string): Promise<number>;
}

function byUpdatedDesc(a: PoolRecordBase, b: PoolRecordBase) {
  return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
}

export class MemoryPoolRecordRepository implements PoolRecordRepository {
  readonly mode = "memory" as const;
  private readonly rows = new Map<string, { kind: PoolRecordKind; record: PoolRecordBase }>();

  private key(teamId: string, kind: PoolRecordKind, id: string) {
    return `${teamId}\u0000${kind}\u0000${id}`;
  }

  async list<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, filter?: { customerId?: string }) {
    const out: T[] = [];
    for (const row of this.rows.values()) {
      if (row.kind !== kind || row.record.teamId !== teamId) continue;
      if (filter?.customerId && row.record.customerId !== filter.customerId) continue;
      out.push(structuredClone(row.record) as T);
    }
    return out.sort(byUpdatedDesc);
  }

  async get<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, id: string) {
    const row = this.rows.get(this.key(teamId, kind, id));
    return row ? structuredClone(row.record) as T : null;
  }

  async put<T extends PoolRecordBase>(kind: PoolRecordKind, record: T) {
    this.rows.set(this.key(record.teamId, kind, record.id), { kind, record: structuredClone(record) });
    return structuredClone(record);
  }

  async remove(teamId: string, kind: PoolRecordKind, id: string) {
    return this.rows.delete(this.key(teamId, kind, id));
  }

  async removeByCustomer(teamId: string, customerId: string) {
    let removed = 0;
    for (const [key, row] of this.rows) {
      if (row.record.teamId === teamId && row.record.customerId === customerId && row.kind !== "ddp_quote") {
        this.rows.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export async function ensurePoolRecordSchema(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_pool_records (
    id VARCHAR(80) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    kind VARCHAR(32) NOT NULL,
    customer_id VARCHAR(64) NOT NULL DEFAULT '',
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (team_id, kind, id),
    INDEX idx_customer_pool_records_customer (team_id, customer_id, kind),
    INDEX idx_customer_pool_records_updated (team_id, kind, updated_at)
  )`);
}

function mysqlDate(value: string) {
  const parsed = Date.parse(value);
  return new Date(Number.isFinite(parsed) ? parsed : Date.now());
}

function parsePayload(raw: unknown) {
  if (raw && typeof raw === "object" && !Buffer.isBuffer(raw)) return raw as PoolRecordBase;
  return JSON.parse(String(raw)) as PoolRecordBase;
}

export class MysqlPoolRecordRepository implements PoolRecordRepository {
  readonly mode = "mysql" as const;
  constructor(private readonly pool: Pool) {}

  async list<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, filter?: { customerId?: string }) {
    const [rows] = filter?.customerId
      ? await this.pool.query(
        `SELECT payload FROM customer_pool_records WHERE team_id = ? AND kind = ? AND customer_id = ? ORDER BY updated_at DESC, id DESC`,
        [teamId, kind, filter.customerId]
      )
      : await this.pool.query(
        `SELECT payload FROM customer_pool_records WHERE team_id = ? AND kind = ? ORDER BY updated_at DESC, id DESC`,
        [teamId, kind]
      );
    return (rows as Array<{ payload: unknown }>).map((row) => parsePayload(row.payload) as T);
  }

  async get<T extends PoolRecordBase>(teamId: string, kind: PoolRecordKind, id: string) {
    const [rows] = await this.pool.query(
      `SELECT payload FROM customer_pool_records WHERE team_id = ? AND kind = ? AND id = ? LIMIT 1`,
      [teamId, kind, id]
    );
    const row = (rows as Array<{ payload: unknown }>)[0];
    return row ? parsePayload(row.payload) as T : null;
  }

  async put<T extends PoolRecordBase>(kind: PoolRecordKind, record: T) {
    await this.pool.execute(
      `INSERT INTO customer_pool_records (id, team_id, kind, customer_id, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE customer_id = VALUES(customer_id), payload = VALUES(payload), updated_at = VALUES(updated_at)`,
      [record.id, record.teamId, kind, record.customerId || "", JSON.stringify(record), mysqlDate(record.createdAt), mysqlDate(record.updatedAt)]
    );
    return record;
  }

  async remove(teamId: string, kind: PoolRecordKind, id: string) {
    const [result] = await this.pool.execute(
      `DELETE FROM customer_pool_records WHERE team_id = ? AND kind = ? AND id = ?`,
      [teamId, kind, id]
    );
    return Number((result as { affectedRows?: number }).affectedRows || 0) > 0;
  }

  /** 客户删除时清掉挂在它名下的拜访 / 联系人 / 名片；报价保留（是经营记录） */
  async removeByCustomer(teamId: string, customerId: string) {
    const [result] = await this.pool.execute(
      `DELETE FROM customer_pool_records WHERE team_id = ? AND customer_id = ? AND kind <> 'ddp_quote'`,
      [teamId, customerId]
    );
    return Number((result as { affectedRows?: number }).affectedRows || 0);
  }
}

let repository: PoolRecordRepository = new MemoryPoolRecordRepository();

/** mysql 档位启动时由 store-factory 换成 MySQL 实现；关闭时换回内存实现 */
export function setPoolRecordRepository(next: PoolRecordRepository | null) {
  repository = next || new MemoryPoolRecordRepository();
}

export function getPoolRecordRepository() {
  return repository;
}
