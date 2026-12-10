/**
 * 内测管理端：名额总览、续期、释放、封禁、允许身份重新申请、重发通知、发送日志。
 *
 * 所有写操作都走同一个级联（见开发文档 8.4）：
 * 改 beta_registrations → 改 tenants → 改 users（auth_version++ 让旧令牌立刻失效）→ 释放/重占槽位 → 写审计。
 */
import { randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
import { BetaError } from "./beta-errors.js";
import {
  betaPool,
  invalidateBetaTeamState,
  invalidateSeatSnapshot,
  readSeatSnapshot,
  releaseSeatForTeam,
  claimSeat,
  requireBetaPool
} from "./beta-runtime.js";
import { writeBetaAudit } from "./beta-audit.js";
import { sendBetaMail, expiryNoticeEmail, expiredEmail } from "./beta-email.js";
import { readBetaConfig } from "./beta-config.js";
import { writeSendLog } from "./beta-verify.js";
import { getStore } from "../store.js";

interface RegistrationRow {
  id: string;
  team_id: string;
  identity_type: string;
  identity_value: string;
  identity_masked: string;
  slot_no: number;
  reg_status: string;
  registered_at: Date | string;
  expires_at: Date | string;
  released_at: Date | string | null;
  notice_sent_at: Date | string | null;
  register_ip: string;
}

function iso(value: Date | string | null | undefined) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

async function loadRegistration(teamId: string): Promise<RegistrationRow> {
  const pool = requireBetaPool();
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT * FROM beta_registrations WHERE team_id = ? ORDER BY registered_at DESC LIMIT 1",
    [teamId]
  );
  const row = rows[0] as RegistrationRow | undefined;
  if (!row) throw new BetaError(404, "TEAM_NOT_FOUND", "找不到该内测团队");
  return row;
}

/**
 * 管理端写完库必须同步内存镜像。
 *
 * 为什么：登录与鉴权读的是 store.users（内存），不读 beta_registrations。只改库不同步，
 * 会出现「后台已经续期 24 小时，用户仍然被 403」这种最难查的故障；反过来释放名额后
 * 旧令牌还能继续用，等于封禁没生效。
 */
async function syncStoreUsers(teamId: string) {
  try {
    const pool = requireBetaPool();
    const [rows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT id, status, auth_version, expires_at FROM users WHERE team_id = ?",
      [teamId]
    );
    const store = getStore();
    for (const row of rows) {
      const user = store.users.find((item) => item.id === String(row.id));
      if (!user) continue;
      user.authVersion = Number(row.auth_version || 1);
      user.status = String(row.status || "active") as typeof user.status;
      const expiresAt = iso(row.expires_at as Date | string | null);
      user.expiresAt = expiresAt || undefined;
    }
  } catch {
    // 同步失败不回滚已提交事务：最坏是等下一轮扫描/重启，不能让事务白做
  }
}

async function loadTeamName(teamId: string) {
  const pool = requireBetaPool();
  const [rows] = await pool.query<mysql.RowDataPacket[]>("SELECT name FROM tenants WHERE id = ? LIMIT 1", [teamId]);
  return String(rows[0]?.name || teamId);
}

async function loadTeamAdminEmail(teamId: string) {
  const pool = requireBetaPool();
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT u.email, u.name FROM users u
     JOIN tenant_memberships tm ON tm.user_id = u.id AND tm.tenant_id = u.team_id AND tm.status = 'active'
     WHERE u.team_id = ? AND u.role = 'admin' AND u.email NOT LIKE '%@beta.invalid'
     ORDER BY tm.joined_at ASC LIMIT 1`,
    [teamId]
  );
  return rows[0] ? { email: String(rows[0].email), name: String(rows[0].name || "") } : null;
}

async function bumpTeamSessions(connection: mysql.PoolConnection, teamId: string, expireNow: boolean) {
  await connection.query(
    `UPDATE users SET auth_version = auth_version + 1${expireNow ? ", expires_at = NOW(3)" : ""} WHERE team_id = ?`,
    [teamId]
  );
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT id FROM users WHERE team_id = ?",
    [teamId]
  );
  for (const row of rows) {
    const user = getStore().users.find((item) => item.id === String(row.id));
    if (!user) continue;
    user.authVersion = Number(user.authVersion || 1) + 1;
    if (expireNow) user.expiresAt = new Date().toISOString();
  }
}

export interface BetaAdminOverview {
  snapshot: { capacity: number; active: number; remaining: number; nextReleaseAt: string | null };
  config: Awaited<ReturnType<typeof readBetaConfig>>;
  slots: Array<{
    slotNo: number;
    teamId: string | null;
    expiresAt: string | null;
    assignedAt: string | null;
    state: "idle" | "occupied" | "releasing";
  }>;
  teams: Array<{
    teamId: string;
    company: string;
    tenantStatus: string;
    identityType: string;
    identityMasked: string;
    slotNo: number;
    status: string;
    registeredAt: string | null;
    expiresAt: string | null;
    hoursLeft: number;
    memberCount: number;
    memberLimit: number;
    noticeSentAt: string | null;
    registerIp: string;
  }>;
  duplicates: Array<{ key: string; kind: "ip" | "company"; teamIds: string[] }>;
  purgeDue: Array<{ teamId: string; company: string; expiresAt: string | null }>;
}

export async function betaAdminOverview(): Promise<BetaAdminOverview> {
  const pool = requireBetaPool();
  const config = await readBetaConfig({ force: true });
  const snapshot = await readSeatSnapshot({ force: true });
  const [slotRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT s.slot_no, s.team_id, s.assigned_at, r.expires_at, r.reg_status
     FROM beta_seat_slots s
     LEFT JOIN beta_registrations r
       ON r.team_id = s.team_id AND r.reg_status = 'active' AND r.expires_at > NOW(3)
     ORDER BY s.slot_no`
  );
  const slots = slotRows.map((row) => {
    const expiresAt = iso(row.expires_at as Date | string | null);
    const state: "idle" | "occupied" | "releasing" = !row.team_id
      ? "idle"
      : (expiresAt && Date.parse(expiresAt) - Date.now() < 30 * 60 * 1000 ? "releasing" : "occupied");
    return {
      slotNo: Number(row.slot_no),
      teamId: row.team_id ? String(row.team_id) : null,
      expiresAt,
      assignedAt: iso(row.assigned_at as Date | string | null),
      state
    };
  });

  const [teamRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT r.team_id, r.identity_type, r.identity_masked, r.slot_no, r.reg_status,
            r.registered_at, r.expires_at, r.notice_sent_at, r.register_ip,
            t.name AS company, t.status AS tenant_status, t.seat_limit,
            (SELECT COUNT(*) FROM tenant_memberships tm WHERE tm.tenant_id = r.team_id AND tm.status = 'active') AS member_count
     FROM beta_registrations r
     LEFT JOIN tenants t ON t.id = r.team_id
     ORDER BY r.registered_at DESC`
  );
  const teams = teamRows.map((row) => {
    const expiresAt = iso(row.expires_at as Date | string | null);
    return {
      teamId: String(row.team_id),
      company: String(row.company || row.team_id),
      tenantStatus: String(row.tenant_status || ""),
      identityType: String(row.identity_type || ""),
      identityMasked: String(row.identity_masked || ""),
      slotNo: Number(row.slot_no || 0),
      status: String(row.reg_status || ""),
      registeredAt: iso(row.registered_at as Date | string | null),
      expiresAt,
      hoursLeft: expiresAt ? Number(((Date.parse(expiresAt) - Date.now()) / 3_600_000).toFixed(1)) : 0,
      memberCount: Number(row.member_count || 0),
      memberLimit: Number(row.seat_limit || config.maxMembersPerTeam),
      noticeSentAt: iso(row.notice_sent_at as Date | string | null),
      registerIp: String(row.register_ip || "")
    };
  });

  const byIp = new Map<string, string[]>();
  const byCompany = new Map<string, string[]>();
  for (const team of teams) {
    if (team.status !== "active") continue;
    if (team.registerIp) byIp.set(team.registerIp, [...(byIp.get(team.registerIp) || []), team.teamId]);
    const key = team.company.trim().toLowerCase();
    if (key) byCompany.set(key, [...(byCompany.get(key) || []), team.teamId]);
  }
  const duplicates = [
    ...[...byIp.entries()].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key, kind: "ip" as const, teamIds: ids })),
    ...[...byCompany.entries()].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key, kind: "company" as const, teamIds: ids }))
  ];

  const [purgeRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT r.team_id, r.expires_at, t.name AS company
     FROM beta_registrations r LEFT JOIN tenants t ON t.id = r.team_id
     WHERE r.reg_status IN ('expired','revoked')
       AND r.expires_at <= DATE_SUB(NOW(3), INTERVAL ? DAY)
     ORDER BY r.expires_at ASC LIMIT 100`,
    [config.retentionDays]
  );

  return {
    snapshot,
    config,
    slots,
    teams,
    duplicates,
    purgeDue: purgeRows.map((row) => ({
      teamId: String(row.team_id),
      company: String(row.company || row.team_id),
      expiresAt: iso(row.expires_at as Date | string | null)
    }))
  };
}

export async function extendBetaTeam(teamId: string, hours: number, actor: { id: string; name: string }) {
  const pool = requireBetaPool();
  const delta = Math.max(1, Math.min(720, Math.round(hours || 24)));
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const registration = await loadRegistration(teamId);
    await connection.query(
      `UPDATE beta_registrations
       SET expires_at = DATE_ADD(GREATEST(expires_at, NOW(3)), INTERVAL ? HOUR),
           reg_status = 'active', released_at = NULL, notice_sent_at = NULL
       WHERE id = ?`,
      [delta, registration.id]
    );
    await connection.query(
      `UPDATE tenants SET status = 'trial', trial_expires_at = DATE_ADD(GREATEST(COALESCE(trial_expires_at, NOW(3)), NOW(3)), INTERVAL ? HOUR), updated_at = NOW(3)
       WHERE id = ?`,
      [delta, teamId]
    );
    await connection.query(
      `UPDATE users SET expires_at = DATE_ADD(GREATEST(COALESCE(expires_at, NOW(3)), NOW(3)), INTERVAL ? HOUR) WHERE team_id = ?`,
      [delta, teamId]
    );
    await bumpTeamSessions(connection, teamId, false);
    const [seatRows] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT slot_no FROM beta_seat_slots WHERE team_id = ? LIMIT 1",
      [teamId]
    );
    if (!seatRows.length) {
      const slot = await claimSeat(connection, teamId);
      if (!slot) throw new BetaError(409, "BETA_FULL", "名额已满，无法恢复该团队，请先释放其它团队");
    }
    await connection.commit();
    invalidateSeatSnapshot();
    invalidateBetaTeamState(teamId);
    await syncStoreUsers(teamId);
    await writeBetaAudit({
      actorId: actor.id,
      actorName: actor.name,
      action: "beta.extend",
      target: teamId,
      before: { expiresAt: iso(registration.expires_at) },
      after: { addedHours: delta }
    });
    return { ok: true, addedHours: delta };
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

async function endTeam(input: {
  teamId: string;
  actor: { id: string; name: string };
  action: "beta.release" | "beta.suspend";
  revoke: boolean;
  notify: boolean;
  reason: string;
}) {
  const pool = requireBetaPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const registration = await loadRegistration(input.teamId);
    await connection.query(
      `UPDATE beta_registrations SET reg_status = ?, released_at = NOW(3) WHERE id = ?`,
      [input.revoke ? "revoked" : "expired", registration.id]
    );
    await connection.query(
      `UPDATE tenants SET status = 'suspended', updated_at = NOW(3) WHERE id = ?`,
      [input.teamId]
    );
    await bumpTeamSessions(connection, input.teamId, true);
    await releaseSeatForTeam(connection, input.teamId);
    await connection.commit();
    invalidateBetaTeamState(input.teamId);
    await syncStoreUsers(input.teamId);
    await writeBetaAudit({
      actorId: input.actor.id,
      actorName: input.actor.name,
      action: input.action,
      target: input.teamId,
      before: { status: registration.reg_status, expiresAt: iso(registration.expires_at) },
      after: { reason: input.reason }
    });
    if (input.notify) {
      const [admin, company] = await Promise.all([loadTeamAdminEmail(input.teamId), loadTeamName(input.teamId)]);
      if (admin) {
        const mail = expiredEmail({ company, expiresAt: iso(registration.expires_at) || "" });
        await sendBetaMail({ to: admin.email, subject: mail.subject, text: mail.text }).catch(() => undefined);
        await writeSendLog({
          channel: "email",
          purpose: "expired_notice",
          targetMasked: admin.email.replace(/^(.{2}).*(@.*)$/u, "$1***$2"),
          provider: "smtp",
          status: "ok"
        });
      }
    }
    return { ok: true };
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

export function releaseBetaTeam(teamId: string, actor: { id: string; name: string }, reason = "") {
  return endTeam({ teamId, actor, action: "beta.release", revoke: false, notify: true, reason });
}

export function suspendBetaTeam(teamId: string, actor: { id: string; name: string }, reason = "") {
  return endTeam({ teamId, actor, action: "beta.suspend", revoke: true, notify: false, reason });
}

export async function releaseBetaIdentity(
  identityType: string,
  identityValue: string,
  actor: { id: string; name: string }
) {
  const pool = requireBetaPool();
  const type = identityType === "phone" ? "phone" : "email";
  const [result] = await pool.query<mysql.ResultSetHeader>(
    "UPDATE beta_identity_registry SET reapply_allowed_at = NOW(3), note = ? WHERE identity_type = ? AND identity_value = ?",
    [`由 ${actor.name || actor.id} 于 ${new Date().toISOString()} 允许重新申请`, type, identityValue]
  );
  if (!Number(result.affectedRows || 0)) {
    throw new BetaError(404, "TEAM_NOT_FOUND", "找不到该身份登记");
  }
  await writeBetaAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: "beta.identity.release",
    target: `${type}:${identityValue}`
  });
  return { ok: true };
}

export async function resendBetaNotice(teamId: string, actor: { id: string; name: string }) {
  const registration = await loadRegistration(teamId);
  const [admin, company] = await Promise.all([loadTeamAdminEmail(teamId), loadTeamName(teamId)]);
  if (!admin) throw new BetaError(404, "TEAM_NOT_FOUND", "该团队没有可用的收件邮箱（手机号注册且未填邮箱）");
  const expiresAt = iso(registration.expires_at) || "";
  const hoursLeft = Math.max(0, (Date.parse(expiresAt) - Date.now()) / 3_600_000);
  const mail = expiryNoticeEmail({ company, expiresAt, hoursLeft });
  await sendBetaMail({ to: admin.email, subject: mail.subject, text: mail.text });
  const pool = requireBetaPool();
  await pool.query("UPDATE beta_registrations SET notice_sent_at = NOW(3) WHERE id = ?", [registration.id]);
  await writeSendLog({
    channel: "email",
    purpose: "expiry_notice",
    targetMasked: admin.email.replace(/^(.{2}).*(@.*)$/u, "$1***$2"),
    provider: "smtp",
    status: "ok"
  });
  await writeBetaAudit({
    actorId: actor.id,
    actorName: actor.name,
    action: "beta.notice.resend",
    target: teamId
  });
  return { ok: true };
}

export async function listBetaSendLogs(input: { channel?: string; page?: number; pageSize?: number }) {
  const pool = requireBetaPool();
  const page = Math.max(1, Number(input.page || 1));
  const pageSize = Math.min(100, Math.max(10, Number(input.pageSize || 50)));
  const where = input.channel === "email" || input.channel === "sms" ? "WHERE channel = ?" : "";
  const params = where ? [input.channel] : [];
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT * FROM beta_send_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  );
  const [countRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM beta_send_logs ${where}`,
    params
  );
  const [todayRows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT channel, COUNT(*) AS total, SUM(send_status = 'failed') AS failed
     FROM beta_send_logs WHERE created_at >= CURDATE() GROUP BY channel`
  );
  return {
    page,
    pageSize,
    total: Number(countRows[0]?.total || 0),
    today: todayRows.map((row) => ({
      channel: String(row.channel),
      total: Number(row.total || 0),
      failed: Number(row.failed || 0)
    })),
    items: rows.map((row) => ({
      id: String(row.id),
      channel: String(row.channel),
      purpose: String(row.purpose),
      targetMasked: String(row.target_masked || ""),
      provider: String(row.provider || ""),
      status: String(row.send_status || ""),
      errorCode: String(row.error_code || ""),
      latencyMs: Number(row.latency_ms || 0),
      createdAt: iso(row.created_at as Date | string)
    }))
  };
}

export async function purgeExpiredTeams(teamIds: string[], actor: { id: string; name: string }) {
  const pool = requireBetaPool();
  let closed = 0;
  for (const teamId of teamIds.slice(0, 50)) {
    const [result] = await pool.query<mysql.ResultSetHeader>(
      "UPDATE tenants SET status = 'closed', updated_at = NOW(3) WHERE id = ? AND status = 'suspended'",
      [teamId]
    );
    closed += Number(result.affectedRows || 0);
    await writeBetaAudit({
      actorId: actor.id,
      actorName: actor.name,
      action: "beta.purge.close",
      target: teamId
    });
  }
  return { ok: true, closed };
}

/** 内测数据的一次性检查：给运维脚本用 */
export async function betaHealthCheck() {
  const pool = betaPool();
  if (!pool) return { ready: false };
  const snapshot = await readSeatSnapshot({ force: true });
  const [codeRows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT COUNT(*) AS pending FROM beta_verify_codes WHERE consumed_at IS NULL AND expires_at > NOW(3)"
  );
  return {
    ready: true,
    snapshot,
    pendingCodes: Number(codeRows[0]?.pending || 0),
    checkedAt: new Date().toISOString(),
    traceId: randomUUID()
  };
}
