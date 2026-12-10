/**
 * 内测接口：公开申请链路 + 已登录状态 + 管理端。
 *
 * 公开写在 `/api/beta` 下，已进 Agent 拒绝清单（Agent 不能自助注册或改名额）。
 * 错误统一 `{ message, code }`，message 可直接显示给用户。
 */
import type { Express, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { BetaError } from "../beta/beta-errors.js";
import { readBetaConfig, updateBetaConfig } from "../beta/beta-config.js";
import { createCaptcha, verifyCaptcha } from "../beta/beta-captcha.js";
import { betaRuntimeReady, readSeatSnapshot, readBetaTeamState, betaPool } from "../beta/beta-runtime.js";
import { issueVerifyCode } from "../beta/beta-verify.js";
import { resolveIdentity } from "../beta/beta-identity.js";
import { registerBetaAccount } from "../beta/beta-register.js";
import { ensureSeatCapacity } from "../beta/beta-schema.js";
import {
  betaAdminOverview,
  extendBetaTeam,
  listBetaSendLogs,
  purgeExpiredTeams,
  releaseBetaIdentity,
  releaseBetaTeam,
  resendBetaNotice,
  suspendBetaTeam
} from "../beta/beta-admin.js";
import { runBetaSweepOnce } from "../beta/beta-sweeper.js";
import { writeBetaAudit } from "../beta/beta-audit.js";
import { sendLoginSession } from "./auth.js";

const testMode = ["test", "e2e"].includes(process.env.NODE_ENV || "");

export const betaCodeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: testMode ? 10_000 : 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "操作太频繁，请稍后再试", code: "RATE_LIMITED" }
});

export const betaRegisterLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: testMode ? 10_000 : 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "申请太频繁，请一小时后再试", code: "RATE_LIMITED" }
});

function clientIp(req: Request) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (forwarded || req.ip || req.socket.remoteAddress || "").slice(0, 64);
}

function sendBetaError(res: Response, error: unknown) {
  if (error instanceof BetaError) {
    const body = error.toBody();
    res.setHeader("Cache-Control", "no-store");
    res.status(error.status).json(body);
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({ message: error.issues[0]?.message || "提交内容不完整", code: "INVALID_TARGET" });
    return;
  }
  console.error(`[beta] ${error instanceof Error ? error.stack || error.message : String(error)}`);
  res.status(500).json({ message: "服务器开小差了，请稍后重试", code: "REGISTER_FAILED" });
}

/**
 * 管理端权限：平台级管理员（super_admin / 平台运维）+ 明确列入 BETA_ADMIN_USER_IDS 的账号。
 * 刻意不放开给「任意公司管理员」——名额池是全站共用的，租户管理员不该看见别家的申请。
 */
function betaAdminAllowlist() {
  return new Set(
    String(process.env.BETA_ADMIN_USER_IDS || "u_superadmin")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

function requireBetaAdmin(req: Request, res: Response): boolean {
  const user = req.user;
  const allowed = Boolean(user) && (
    user!.role === "super_admin"
    || user!.iamSource === "platform"
    || betaAdminAllowlist().has(user!.id)
  );
  if (!allowed) {
    res.status(403).json({ message: "只有平台管理员可以管理内测名额", code: "FORBIDDEN" });
    return false;
  }
  return true;
}

const verifyCodeSchema = z.object({
  channel: z.enum(["email", "sms"]),
  target: z.string().trim().min(3).max(180),
  captchaToken: z.string().trim().min(8).max(600),
  captchaAnswer: z.string().trim().min(1).max(12)
});

const registerSchema = z.object({
  channel: z.enum(["email", "sms"]),
  target: z.string().trim().min(3).max(180),
  code: z.string().trim().min(4).max(10),
  name: z.string().trim().min(2).max(60),
  company: z.string().trim().min(2).max(80),
  // 长度不在这里卡：交给 assertPasswordStrength，才能回 PASSWORD_WEAK 这种能告诉用户原因的错误码
  password: z.string().min(1).max(128),
  phone: z.string().trim().max(32).optional().default(""),
  email: z.string().trim().max(180).optional().default(""),
  agreed: z.boolean()
});

/**
 * 运行时装配：建池、按容量铺名额、起扫描器。
 * 由 mysql-store 在 schema 建好后调用；内存模式下永远不会被调用。
 */
export { bootstrapBetaRuntime } from "../beta/beta-bootstrap.js";

export function registerBetaRoutes(app: Express) {
  app.get("/api/beta/status", asyncRoute(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const config = await readBetaConfig();
    const ready = betaRuntimeReady();
    if (!ready) {
      res.json({
        capacity: config.capacity,
        active: 0,
        remaining: 0,
        accepting: false,
        nextReleaseAt: null,
        serverTime: new Date().toISOString(),
        trialHours: config.trialHours,
        maxMembersPerTeam: config.maxMembersPerTeam,
        channels: { email: false, sms: false },
        enabled: false,
        reason: "未启用"
      });
      return;
    }
    const snapshot = await readSeatSnapshot();
    const enabled = config.enabled;
    res.json({
      capacity: snapshot.capacity,
      active: snapshot.active,
      remaining: snapshot.remaining,
      accepting: enabled && snapshot.remaining > 0 && (config.channels.email.enabled || config.channels.sms.enabled),
      nextReleaseAt: snapshot.nextReleaseAt,
      serverTime: new Date().toISOString(),
      trialHours: config.trialHours,
      maxMembersPerTeam: config.maxMembersPerTeam,
      channels: { email: config.channels.email.enabled, sms: config.channels.sms.enabled },
      enabled
    });
  }));

  app.get("/api/beta/captcha", asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const challenge = createCaptcha(clientIp(req));
    res.json(challenge);
  }));

  app.post("/api/beta/verify-code", betaCodeLimiter, asyncRoute(async (req, res) => {
    try {
      const body = verifyCodeSchema.parse(req.body);
      const config = await readBetaConfig();
      if (!config.enabled || !betaRuntimeReady()) {
        throw new BetaError(503, "BETA_DISABLED", "内测申请暂未开放");
      }
      if (!config.channels[body.channel]?.enabled) {
        throw new BetaError(503, "CHANNEL_OFF", "该方式暂未开放，请用邮箱申请");
      }
      const ip = clientIp(req);
      if (!verifyCaptcha({ token: body.captchaToken, answer: body.captchaAnswer, clientIp: ip })) {
        throw new BetaError(400, "CAPTCHA_INVALID", "验证码图片已过期，请刷新后重试");
      }
      const identity = await resolveIdentity(body.channel, body.target, {
        normalizeAlias: config.emailGuard.normalizeAlias,
        blockDisposable: config.emailGuard.blockDisposable,
        checkMx: config.emailGuard.checkMx && body.channel === "email"
      });
      const result = await issueVerifyCode({ channel: body.channel, identity, clientIp: ip, config });
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true, masked: result.masked, cooldownSeconds: result.cooldownSeconds, ...(result.debugCode ? { debugCode: result.debugCode } : {}) });
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/register", betaRegisterLimiter, asyncRoute(async (req, res) => {
    try {
      const body = registerSchema.parse(req.body);
      const result = await registerBetaAccount({
        channel: body.channel,
        target: body.target,
        code: body.code,
        name: body.name,
        company: body.company,
        password: body.password,
        phone: body.phone,
        email: body.email,
        agreed: body.agreed,
        clientIp: clientIp(req),
        userAgent: String(req.headers["user-agent"] || "")
      });
      // 注册成功即登录：Cookie 与登录接口同一套，body 里额外带上名额信息
      sendLoginSession(res, result.user, false, {
        extra: {
          beta: {
            seatNo: result.seatNo,
            expiresAt: result.expiresAt,
            members: 1,
            memberLimit: result.memberLimit,
            identityMasked: result.identityMasked
          }
        }
      });
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.get("/api/beta/me", requireAuth, asyncRoute(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const teamId = req.user!.teamId;
    const pool = betaPool();
    if (!pool) {
      res.json({ beta: false });
      return;
    }
    const [rows] = await pool.query<import("mysql2/promise").RowDataPacket[]>(
      `SELECT r.identity_type, r.identity_masked, r.expires_at, r.slot_no, r.reg_status, t.name AS company, t.seat_limit,
              (SELECT COUNT(*) FROM tenant_memberships tm WHERE tm.tenant_id = r.team_id AND tm.status = 'active') AS member_count
       FROM beta_registrations r LEFT JOIN tenants t ON t.id = r.team_id
       WHERE r.team_id = ? ORDER BY r.registered_at DESC LIMIT 1`,
      [teamId]
    );
    const row = rows[0];
    if (!row) {
      res.json({ beta: false });
      return;
    }
    const expiresAt = row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at || "");
    const team = await readBetaTeamState(teamId);
    res.json({
      beta: true,
      seatNo: Number(row.slot_no || 0),
      identityType: String(row.identity_type || ""),
      identityMasked: String(row.identity_masked || ""),
      expiresAt,
      hoursLeft: Number(((Date.parse(expiresAt) - Date.now()) / 3_600_000).toFixed(1)),
      memberCount: Number(row.member_count || 0),
      memberLimit: Number(row.seat_limit || 0),
      company: String(row.company || ""),
      status: String(row.reg_status || ""),
      expired: team.expired
    });
  }));

  // ---- 管理端 ----
  app.get("/api/beta/admin/overview", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    res.setHeader("Cache-Control", "no-store");
    try {
      res.json(await betaAdminOverview());
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.put("/api/beta/admin/config", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      const patch = z.record(z.string(), z.unknown()).parse(req.body || {});
      const { before, after } = await updateBetaConfig(patch);
      const pool = betaPool();
      if (pool) await ensureSeatCapacity(pool, after.capacity);
      await writeBetaAudit({
        actorId: req.user!.id,
        actorName: req.user!.name,
        action: "beta.config.update",
        target: "beta.program",
        before,
        after
      });
      res.json({ ok: true, config: after });
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/teams/:id/extend", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      const hours = Number(z.object({ hours: z.number().min(1).max(720).optional() }).parse(req.body || {}).hours || 24);
      res.json(await extendBetaTeam(req.params.id, hours, { id: req.user!.id, name: req.user!.name }));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/teams/:id/release", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      const reason = String((req.body?.reason as string) || "管理员手动释放");
      res.json(await releaseBetaTeam(req.params.id, { id: req.user!.id, name: req.user!.name }, reason));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/teams/:id/suspend", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      const reason = String((req.body?.reason as string) || "管理员手动封禁");
      res.json(await suspendBetaTeam(req.params.id, { id: req.user!.id, name: req.user!.name }, reason));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/identities/:type/:value/release", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      res.json(await releaseBetaIdentity(req.params.type, decodeURIComponent(req.params.value), {
        id: req.user!.id,
        name: req.user!.name
      }));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/teams/:id/resend-notice", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      res.json(await resendBetaNotice(req.params.id, { id: req.user!.id, name: req.user!.name }));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.get("/api/beta/admin/send-logs", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      res.json(await listBetaSendLogs({
        channel: String(req.query.channel || ""),
        page: Number(req.query.page || 1)
      }));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/purge", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      const ids = z.object({ teamIds: z.array(z.string().min(1)).max(50) }).parse(req.body || {}).teamIds;
      res.json(await purgeExpiredTeams(ids, { id: req.user!.id, name: req.user!.name }));
    } catch (error) {
      sendBetaError(res, error);
    }
  }));

  app.post("/api/beta/admin/sweep", requireAuth, asyncRoute(async (req, res) => {
    if (!requireBetaAdmin(req, res)) return;
    try {
      res.json(await runBetaSweepOnce());
    } catch (error) {
      sendBetaError(res, error);
    }
  }));
}
