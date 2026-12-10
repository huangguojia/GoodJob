/**
 * 内测运行时：数据库连接、名额池原子操作、名额快照、团队到期判定。
 *
 * 只有 MySQL 模式才有内测功能（名额要跨进程原子占位）。内存模式（纯开发/自检）
 * 下表结构不存在，所有接口按「未开放」处理，不会抛 500。
 */
import type mysql from "mysql2/promise";

let poolRef: mysql.Pool | null = null;

export function setBetaPool(pool: mysql.Pool | null) {
  poolRef = pool;
  snapshotCache = null;
  teamCache.clear();
}

export function betaPool(): mysql.Pool | null {
  return poolRef;
}

export function betaRuntimeReady() {
  return Boolean(poolRef);
}

export function requireBetaPool(): mysql.Pool {
  if (!poolRef) throw new Error("内测功能未初始化（需要 MySQL 持久化）");
  return poolRef;
}

/** 快照缓存 2 秒：登录页 10 秒轮询 × 多人同时打开，不必每次都打库 */
let snapshotCache: { readAt: number; value: BetaSnapshot } | null = null;
const SNAPSHOT_CACHE_MS = 2_000;

export interface BetaSnapshot {
  capacity: number;
  active: number;
  remaining: number;
  nextReleaseAt: string | null;
}

export async function readSeatSnapshot(options: { force?: boolean } = {}): Promise<BetaSnapshot> {
  if (!options.force && snapshotCache && Date.now() - snapshotCache.readAt < SNAPSHOT_CACHE_MS) {
    return snapshotCache.value;
  }
  const pool = requireBetaPool();
  const [[slotRows], [regRows]] = await Promise.all([
    pool.query<mysql.RowDataPacket[]>("SELECT COUNT(*) AS capacity FROM beta_seat_slots"),
    pool.query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS active, MIN(expires_at) AS next_release
       FROM beta_registrations WHERE reg_status = 'active' AND expires_at > NOW(3)`
    )
  ]);
  const capacity = Number(slotRows[0]?.capacity || 0);
  const active = Number(regRows[0]?.active || 0);
  const nextRelease = regRows[0]?.next_release;
  const value: BetaSnapshot = {
    capacity,
    active,
    remaining: Math.max(0, capacity - active),
    nextReleaseAt: nextRelease instanceof Date ? nextRelease.toISOString() : (nextRelease || null)
  };
  snapshotCache = { readAt: Date.now(), value };
  return value;
}

export function invalidateSeatSnapshot() {
  snapshotCache = null;
}

/**
 * 释放「已经没有任何有效申请」的占位。
 * 以 beta_registrations 为权威口径：槽位只是占位用的账本。
 */
export async function releaseExpiredSeats(connection: mysql.Pool | mysql.PoolConnection) {
  const [result] = await connection.query<mysql.ResultSetHeader>(
    `UPDATE beta_seat_slots s
     LEFT JOIN beta_registrations r
       ON r.team_id = s.team_id AND r.reg_status = 'active' AND r.expires_at > NOW(3)
     SET s.team_id = NULL, s.released_at = NOW(3)
     WHERE s.team_id IS NOT NULL AND r.id IS NULL`
  );
  if (Number(result.affectedRows || 0) > 0) invalidateSeatSnapshot();
  return Number(result.affectedRows || 0);
}

/** 取一个空槽位（调用方必须已在事务里持有命名锁） */
export async function claimSeat(
  connection: mysql.Pool | mysql.PoolConnection,
  teamId: string
): Promise<number | null> {
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT slot_no FROM beta_seat_slots WHERE team_id IS NULL ORDER BY slot_no LIMIT 1 FOR UPDATE"
  );
  const slotNo = Number(rows[0]?.slot_no || 0);
  if (!slotNo) return null;
  await connection.query(
    "UPDATE beta_seat_slots SET team_id = ?, assigned_at = NOW(3), released_at = NULL WHERE slot_no = ?",
    [teamId, slotNo]
  );
  invalidateSeatSnapshot();
  return slotNo;
}

export async function releaseSeatForTeam(
  connection: mysql.Pool | mysql.PoolConnection,
  teamId: string
) {
  await connection.query(
    "UPDATE beta_seat_slots SET team_id = NULL, released_at = NOW(3) WHERE team_id = ?",
    [teamId]
  );
  invalidateSeatSnapshot();
}

export async function findSeatForTeam(teamId: string): Promise<number | null> {
  const pool = requireBetaPool();
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT slot_no FROM beta_seat_slots WHERE team_id = ? LIMIT 1",
    [teamId]
  );
  return rows[0] ? Number(rows[0].slot_no) : null;
}

export interface BetaTeamState {
  teamId: string;
  exists: boolean;
  status: string;
  trialExpiresAt: string | null;
  expired: boolean;
  /** 只有内测团队才受内测到期规则约束，正式客户的历史 trial 日期不能被误伤 */
  isBeta: boolean;
}

const teamCache = new Map<string, { readAt: number; value: BetaTeamState }>();
const TEAM_CACHE_MS = 30_000;

/**
 * 团队是否还活着。到期判定以 tenants.trial_expires_at 为准，
 * 不依赖 sweeper 是否跑过——扫描挂了也不会放人进来。
 */
export async function readBetaTeamState(teamId: string, options: { force?: boolean } = {}): Promise<BetaTeamState> {
  if (!teamId) return { teamId, exists: false, status: "", trialExpiresAt: null, expired: false, isBeta: false };
  const cached = teamCache.get(teamId);
  if (!options.force && cached && Date.now() - cached.readAt < TEAM_CACHE_MS) return cached.value;
  const pool = betaPool();
  if (!pool) return { teamId, exists: false, status: "", trialExpiresAt: null, expired: false, isBeta: false };
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT t.id, t.status, t.trial_expires_at,
            EXISTS(SELECT 1 FROM beta_registrations r WHERE r.team_id = t.id) AS is_beta
     FROM tenants t WHERE t.id = ? LIMIT 1`,
    [teamId]
  );
  const row = rows[0];
  if (!row) {
    const value: BetaTeamState = { teamId, exists: false, status: "", trialExpiresAt: null, expired: false, isBeta: false };
    teamCache.set(teamId, { readAt: Date.now(), value });
    return value;
  }
  const expires = row.trial_expires_at instanceof Date
    ? row.trial_expires_at.toISOString()
    : (row.trial_expires_at ? String(row.trial_expires_at) : null);
  const isBeta = Number(row.is_beta || 0) === 1;
  const expired = isBeta && Boolean(expires) && Date.parse(expires as string) <= Date.now();
  const value: BetaTeamState = {
    teamId,
    exists: true,
    status: String(row.status || ""),
    trialExpiresAt: expires,
    expired,
    isBeta
  };
  teamCache.set(teamId, { readAt: Date.now(), value });
  return value;
}

export function invalidateBetaTeamState(teamId?: string) {
  if (teamId) teamCache.delete(teamId);
  else teamCache.clear();
}

export async function withBetaTransaction<T>(handler: (connection: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const pool = requireBetaPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await handler(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

/** 取命名锁：多实例下名额池与扫描都靠它串行 */
export async function acquireNamedLock(
  connection: mysql.Pool | mysql.PoolConnection,
  name: string,
  timeoutSeconds: number
) {
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT GET_LOCK(?, ?) AS acquired",
    [name, timeoutSeconds]
  );
  return Number(rows[0]?.acquired || 0) === 1;
}

export async function releaseNamedLock(
  connection: mysql.Pool | mysql.PoolConnection,
  name: string
) {
  await connection.query("SELECT RELEASE_LOCK(?)", [name]).catch(() => undefined);
}
