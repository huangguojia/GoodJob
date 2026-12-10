/**
 * 内测注册：唯一写入路径。
 *
 * 硬约束（见开发文档第 4 章）：
 *  - 名额与账号必须落在同一个事务里，否则并发下会超发；
 *  - `store` 是内存镜像 + 全表重写，所以事务直写 DB，提交后立刻 reload 内存，禁止调 persist()；
 *  - `users.email` NOT NULL UNIQUE → 手机号注册造占位邮箱 `beta+<hash>@beta.invalid`。
 */
import { randomInt, randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
import { getStore } from "../store.js";
import { hashPassword, publicUser } from "../auth.js";
import { type SessionUser } from "../types.js";
import { seedTenantRoles } from "../iam/platform-operations-service.js";
import { BetaError } from "./beta-errors.js";
import { readBetaConfig } from "./beta-config.js";
import {
  type BetaChannel,
  assertPasswordStrength,
  isDisposableEmail,
  normalizePhone,
  resolveIdentity
} from "./beta-identity.js";
import {
  acquireNamedLock,
  betaRuntimeReady,
  claimSeat,
  invalidateBetaTeamState,
  invalidateSeatSnapshot,
  releaseExpiredSeats,
  releaseNamedLock,
  requireBetaPool
} from "./beta-runtime.js";
import { commitVerifyCode, releaseVerifyCode, reserveVerifyCode } from "./beta-verify.js";
import { writeBetaAudit } from "./beta-audit.js";

const SEAT_LOCK = "gj:beta:seat";

export interface BetaRegisterInput {
  channel: BetaChannel;
  target: string;
  code: string;
  name: string;
  company: string;
  password: string;
  phone?: string;
  email?: string;
  agreed: boolean;
  clientIp: string;
  userAgent?: string;
}

export interface BetaRegisterResult {
  user: SessionUser;
  seatNo: number;
  expiresAt: string;
  memberLimit: number;
  identityMasked: string;
}

function teamIdFor(now: Date) {
  const stamp = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}`;
  return `beta-${stamp}-${randomUUID().replaceAll("-", "").slice(0, 6)}`;
}

function avatarFor(name: string) {
  const text = String(name || "").trim();
  if (!text) return "B";
  return [...text].slice(0, 2).join("").toUpperCase();
}

async function assertIdentityAvailable(
  connection: mysql.PoolConnection,
  identityType: string,
  identityValue: string
) {
  const [registryRows] = await connection.query<mysql.RowDataPacket[]>(
    "SELECT reapply_allowed_at FROM beta_identity_registry WHERE identity_type = ? AND identity_value = ? FOR UPDATE",
    [identityType, identityValue]
  );
  const registry = registryRows[0];
  if (registry) {
    const allowedAt = registry.reapply_allowed_at instanceof Date
      ? registry.reapply_allowed_at.getTime()
      : (registry.reapply_allowed_at ? new Date(String(registry.reapply_allowed_at)).getTime() : null);
    if (allowedAt === null || !Number.isFinite(allowedAt) || allowedAt > Date.now()) {
      throw new BetaError(409, "IDENTITY_USED", "该邮箱已申请过内测，不能重复申请。如需重新体验请联系管理员");
    }
  }
}

async function assertAccountFree(connection: mysql.PoolConnection, email: string, phone: string) {
  const [rows] = await connection.query<mysql.RowDataPacket[]>(
    `SELECT id FROM users WHERE email = ? ${phone ? "OR phone = ?" : ""} LIMIT 1`,
    phone ? [email, phone] : [email]
  );
  if (rows.length) {
    throw new BetaError(409, "IDENTITY_CONFLICT", "该邮箱已被系统其它账号占用，请换一个");
  }
}

export async function registerBetaAccount(input: BetaRegisterInput): Promise<BetaRegisterResult> {
  const config = await readBetaConfig();
  if (!config.enabled || !betaRuntimeReady()) {
    throw new BetaError(503, "BETA_DISABLED", "内测申请暂未开放");
  }
  if (!config.channels[input.channel]?.enabled) {
    throw new BetaError(503, "CHANNEL_OFF", "该方式暂未开放，请用邮箱申请");
  }
  if (!input.agreed) {
    throw new BetaError(400, "AGREEMENT_REQUIRED", "请先阅读并同意内测协议");
  }
  const name = String(input.name || "").trim().slice(0, 60);
  const company = String(input.company || "").trim().slice(0, 80);
  if (name.length < 2) throw new BetaError(400, "NAME_REQUIRED", "请填写真实姓名（至少 2 个字）");
  if (company.length < 2) throw new BetaError(400, "NAME_REQUIRED", "请填写公司名称（至少 2 个字）");

  const identity = await resolveIdentity(input.channel, input.target, {
    normalizeAlias: config.emailGuard.normalizeAlias,
    checkMx: config.emailGuard.checkMx && input.channel === "email"
  });
  if (config.emailGuard.blockDisposable && identity.type === "email" && isDisposableEmail(identity.value)) {
    throw new BetaError(400, "DISPOSABLE_EMAIL", "请使用常用邮箱，临时邮箱无法参与内测");
  }
  assertPasswordStrength(input.password, identity, company);

  const phone = identity.type === "phone"
    ? identity.value
    : normalizePhone(String(input.phone || "").trim());
  const phoneValue = /^\d{11}$/u.test(phone) || /^\+\d{7,15}$/u.test(phone) ? phone : "";

  const reservation = await reserveVerifyCode({
    channel: input.channel,
    target: identity.value,
    code: input.code
  });
  const passwordHash = await hashPassword(input.password);
  const pool = requireBetaPool();
  const connection = await pool.getConnection();
  const teamId = teamIdFor(new Date());
  try {
    await connection.beginTransaction();
    const locked = await acquireNamedLock(connection, SEAT_LOCK, 5);
    if (!locked) throw new BetaError(503, "BETA_BUSY", "当前申请人数较多，请十几秒后重试");

    await releaseExpiredSeats(connection);
    await assertIdentityAvailable(connection, identity.type, identity.value);
    await assertAccountFree(connection, identity.accountEmail, phoneValue);

    const seatNo = await claimSeat(connection, teamId);
    if (!seatNo) {
      const [nextRows] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT MIN(expires_at) AS next_release FROM beta_registrations WHERE reg_status = 'active' AND expires_at > NOW(3)"
      );
      const nextRelease = nextRows[0]?.next_release;
      throw new BetaError(409, "BETA_FULL", "刚才最后一个名额被占用了，稍后会有名额释放", {
        nextReleaseAt: nextRelease instanceof Date ? nextRelease.toISOString() : (nextRelease || null)
      });
    }

    await connection.query(
      `INSERT INTO tenants
        (id, code, name, status, plan_code, seat_limit, trial_expires_at, data_region, timezone, locale,
         authz_revision, created_at, updated_at)
       VALUES (?, ?, ?, 'trial', 'beta', ?, DATE_ADD(NOW(3), INTERVAL ? HOUR), '', 'Asia/Shanghai', 'zh-CN', 1, NOW(3), NOW(3))`,
      [teamId, teamId, company, config.maxMembersPerTeam, config.trialHours]
    );

    const rootOrgId = `org_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    await connection.query(
      `INSERT INTO organization_units
        (id, tenant_id, parent_id, name, code, unit_type, path, depth, sort_order, status, version_no, created_at, updated_at)
       VALUES (?, ?, NULL, ?, 'company-root', 'company', ?, 0, 0, 'active', 1, NOW(3), NOW(3))`,
      [rootOrgId, teamId, company, `/${rootOrgId}/`]
    );
    await seedTenantRoles(connection, teamId, "beta-program");
    const [roleRows] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT id FROM roles WHERE tenant_id = ? AND code IN ('company_admin','legacy_admin') ORDER BY code = 'company_admin' DESC LIMIT 1",
      [teamId]
    );
    const adminRoleId = String(roleRows[0]?.id || "");
    if (!adminRoleId) throw new Error("内测团队管理员角色初始化失败");

    const userId = `user_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    await connection.query(
      `INSERT INTO users
        (id, name, email, password_hash, role, team_id, avatar, status, auth_version,
         phone, phone_verified_at, email_verified_at, expires_at)
       VALUES (?, ?, ?, ?, 'admin', ?, ?, 'active', 1, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL ? HOUR))`,
      [
        userId,
        name,
        identity.accountEmail,
        passwordHash,
        teamId,
        avatarFor(name),
        phoneValue || null,
        identity.type === "phone" ? new Date() : null,
        identity.type === "email" ? new Date() : null,
        config.trialHours
      ]
    );

    const membershipId = `mem_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    await connection.query(
      `INSERT INTO tenant_memberships
        (id, tenant_id, user_id, employee_no, title, status, primary_org_unit_id,
         membership_auth_version, joined_at, created_at, updated_at)
       VALUES (?, ?, ?, '', '管理员', 'active', ?, 1, NOW(3), NOW(3), NOW(3))`,
      [membershipId, teamId, userId, rootOrgId]
    );
    await connection.query(
      `INSERT INTO organization_memberships
        (id, tenant_id, membership_id, org_unit_id, relation_type, is_leader, valid_from, created_at)
       VALUES (?, ?, ?, ?, 'primary', TRUE, NOW(3), NOW(3))`,
      [`om_${randomUUID().replaceAll("-", "").slice(0, 24)}`, teamId, membershipId, rootOrgId]
    );
    await connection.query(
      `INSERT INTO member_role_assignments
        (id, tenant_id, membership_id, role_id, scope_anchor_org_unit_id, status, reason, granted_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'active', '内测注册自动授予公司管理员', 'beta-program', NOW(3))`,
      [`mra_${randomUUID().replaceAll("-", "").slice(0, 24)}`, teamId, membershipId, adminRoleId, rootOrgId]
    );
    await connection.query(
      `INSERT INTO authorization_revisions (tenant_id, membership_id, revision, changed_at)
       VALUES (?, '', 1, NOW(3)), (?, ?, 1, NOW(3))
       ON DUPLICATE KEY UPDATE revision = VALUES(revision), changed_at = NOW(3)`,
      [teamId, teamId, membershipId]
    );

    const registrationId = `breg-${randomUUID()}`;
    await connection.query(
      `INSERT INTO beta_registrations
        (id, identity_type, identity_value, identity_masked, team_id, user_id, slot_no,
         reg_status, registered_at, expires_at, register_ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NOW(3), DATE_ADD(NOW(3), INTERVAL ? HOUR), ?, ?)`,
      [
        registrationId,
        identity.type,
        identity.value,
        identity.masked,
        teamId,
        userId,
        seatNo,
        config.trialHours,
        input.clientIp || "",
        String(input.userAgent || "").slice(0, 255)
      ]
    );
    await connection.query(
      `INSERT INTO beta_identity_registry
        (identity_type, identity_value, first_registered, last_registered, register_count, reapply_allowed_at, note)
       VALUES (?, ?, NOW(3), NOW(3), 1, NULL, '')
       ON DUPLICATE KEY UPDATE last_registered = NOW(3), register_count = register_count + 1`,
      [identity.type, identity.value]
    );

    await connection.commit();
    // 提交之后都是「尽力而为」：验证码落消耗、读回到期时间、同步内存镜像、写审计。
    // 任何一步失败都不能把已成功开通的用户报成失败（下次启动 reload 会补齐内存）。
    await commitVerifyCode(reservation).catch(() => undefined);
    invalidateSeatSnapshot();
    invalidateBetaTeamState(teamId);

    let expiresAt = "";
    await pool.query<mysql.RowDataPacket[]>(
      "SELECT expires_at FROM beta_registrations WHERE id = ?",
      [registrationId]
    ).then(([expiryRows]) => {
      const expiresAtRaw = expiryRows[0]?.expires_at;
      expiresAt = expiresAtRaw instanceof Date ? expiresAtRaw.toISOString() : String(expiresAtRaw || "");
    }).catch(() => undefined);

    // 内存镜像必须立刻跟上：登录是按 store.users 查的
    try {
      await getStore().reloadIamUsers?.();
    } catch {
      // 内存没跟上也不影响 DB 已提交；用户刷新/重启后自然可见
    }
    const stored = getStore().users.find((item) => item.id === userId);
    const sessionUser = stored
      ? publicUser(stored)
      : {
        id: userId,
        name,
        email: identity.accountEmail,
        role: "admin" as const,
        teamId
      } as SessionUser;

    await writeBetaAudit({
      actorId: userId,
      actorName: name,
      action: "beta.register",
      target: teamId,
      after: { seatNo, identityMasked: identity.masked, expiresAt, company }
    }).catch(() => undefined);

    return {
      user: sessionUser,
      seatNo,
      expiresAt,
      memberLimit: config.maxMembersPerTeam,
      identityMasked: identity.masked
    };
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    await releaseVerifyCode(reservation);
    invalidateSeatSnapshot();
    if (error instanceof BetaError) throw error;
    const detail = error instanceof Error ? error.message.slice(0, 200) : "unknown";
    throw new BetaError(500, "REGISTER_FAILED", "开通失败，请稍后重试或联系管理员", { detail });
  } finally {
    await releaseNamedLock(connection, SEAT_LOCK);
    connection.release();
  }
}
