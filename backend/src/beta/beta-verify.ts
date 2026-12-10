/**
 * 验证码：签发、校验、频控、发送审计（邮箱与短信共用一套）。
 *
 * 只存 HMAC-SHA256(code, salt + target + 服务端密钥)，不存明文；
 * 一次性 + 5 次错误锁死 + 60 秒重发冷却 + 每通道日预算。
 *
 * 「先占位、事务成功才落 consumed_at」：
 * 名额被抢走导致注册事务回滚时，这张码在有效期内仍可用一次（否则用户要重新收码）。
 */
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { BetaError } from "./beta-errors.js";
import { requireBetaPool } from "./beta-runtime.js";
import { type BetaConfig } from "./beta-config.js";
import { type BetaChannel, type NormalizedIdentity, maskIdentity } from "./beta-identity.js";
import { sendBetaMail, verifyCodeEmail } from "./beta-email.js";
import { resolveSmsProvider } from "./beta-sms.js";

const RESEND_COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const RESERVATION_TTL_MS = 5 * 60 * 1000;

const reservations = new Map<string, number>();

function secret() {
  return String(process.env.BETA_VERIFY_SECRET || process.env.JWT_SECRET || "goodjob-beta-verify-dev-secret");
}

function hashCode(code: string, salt: string, target: string) {
  return createHmac("sha256", secret()).update(`${salt}|${target}|${code}`).digest("hex");
}

function ttlMinutes(channel: BetaChannel, config: BetaConfig) {
  return channel === "sms" ? config.verify.smsTtlMinutes : config.verify.emailTtlMinutes;
}

function cleanupReservations() {
  const now = Date.now();
  for (const [id, expiresAt] of reservations) {
    if (expiresAt <= now) reservations.delete(id);
  }
}

export interface IssueVerifyCodeResult {
  masked: string;
  cooldownSeconds: number;
  channel: BetaChannel;
  /** 仅测试/开发可读：真发信时永远不返回 */
  debugCode?: string;
}

export async function issueVerifyCode(input: {
  channel: BetaChannel;
  identity: NormalizedIdentity;
  clientIp: string;
  config: BetaConfig;
}): Promise<IssueVerifyCodeResult> {
  const pool = requireBetaPool();
  const { channel, identity, config } = input;
  const budget = channel === "sms" ? config.channels.sms.dailyBudget : config.channels.email.dailyBudget;

  const [recentRows] = await pool.query<import("mysql2/promise").RowDataPacket[]>(
    `SELECT TIMESTAMPDIFF(SECOND, created_at, NOW(3)) AS elapsed
     FROM beta_verify_codes
     WHERE channel = ? AND target = ?
     ORDER BY created_at DESC LIMIT 1`,
    [channel, identity.value]
  );
  const elapsed = Number(recentRows[0]?.elapsed ?? RESEND_COOLDOWN_SECONDS);
  if (recentRows.length && elapsed < RESEND_COOLDOWN_SECONDS) {
    throw new BetaError(429, "RATE_LIMITED", `请 ${RESEND_COOLDOWN_SECONDS - Math.max(0, elapsed)} 秒后再获取验证码`, {
      retryAfter: RESEND_COOLDOWN_SECONDS - Math.max(0, elapsed)
    });
  }

  const [budgetRows] = await pool.query<import("mysql2/promise").RowDataPacket[]>(
    "SELECT COUNT(*) AS used FROM beta_verify_codes WHERE channel = ? AND created_at >= CURDATE()",
    [channel]
  );
  if (Number(budgetRows[0]?.used || 0) >= budget) {
    throw new BetaError(429, "RATE_LIMITED", "今日验证码发送量已达上限，请明天再试或联系管理员", { retryAfter: 3600 });
  }

  const codeLength = config.verify.codeLength;
  const code = Array.from({ length: codeLength }, () => String(randomInt(0, 10))).join("");
  const salt = randomUUID().replaceAll("-", "");
  const id = `bcode-${randomUUID()}`;
  const minutes = ttlMinutes(channel, config);

  await pool.query(
    `INSERT INTO beta_verify_codes
      (id, channel, target, code_hash, salt, purpose, expires_at, attempts, created_ip, created_at)
     VALUES (?, ?, ?, ?, ?, 'register', DATE_ADD(NOW(3), INTERVAL ? MINUTE), 0, ?, NOW(3))`,
    [id, channel, identity.value, hashCode(code, salt, identity.value), salt, minutes, input.clientIp]
  );

  const startedAt = Date.now();
  try {
    if (channel === "sms") {
      const provider = resolveSmsProvider(config.channels.sms.provider);
      await provider.send({
        phone: identity.value,
        code,
        templateId: config.channels.sms.templateId,
        signName: config.channels.sms.signName
      });
    } else {
      const mail = verifyCodeEmail({ code, ttlMinutes: minutes });
      await sendBetaMail({ to: identity.value, subject: mail.subject, text: mail.text });
    }
    await writeSendLog({
      channel,
      purpose: "verify",
      targetMasked: maskIdentity(identity.type, identity.value),
      provider: channel === "sms" ? config.channels.sms.provider : "smtp",
      status: "ok",
      latencyMs: Date.now() - startedAt,
      clientIp: input.clientIp
    });
  } catch (error) {
    await writeSendLog({
      channel,
      purpose: "verify",
      targetMasked: maskIdentity(identity.type, identity.value),
      provider: channel === "sms" ? config.channels.sms.provider : "smtp",
      status: "failed",
      errorCode: error instanceof BetaError ? error.code : "SEND_FAILED",
      latencyMs: Date.now() - startedAt,
      clientIp: input.clientIp
    });
    // 发不出去就把这张码作废，避免占着冷却时间还不让重发
    await pool.query("UPDATE beta_verify_codes SET consumed_at = NOW(3) WHERE id = ?", [id]).catch(() => undefined);
    throw error instanceof BetaError
      ? error
      : new BetaError(503, "MAIL_UNAVAILABLE", "验证码发送失败，请稍后重试");
  }

  return {
    masked: identity.masked,
    cooldownSeconds: RESEND_COOLDOWN_SECONDS,
    channel,
    ...(process.env.NODE_ENV === "test" || process.env.BETA_MAIL_CONSOLE === "true" ? { debugCode: code } : {})
  };
}

export interface VerifyCodeRow {
  id: string;
  expiresAt: Date | string;
}

/** 校验验证码并在内存里占位；成功不代表已消耗，事务提交后要 commit */
export async function reserveVerifyCode(input: {
  channel: BetaChannel;
  target: string;
  code: string;
}): Promise<VerifyCodeRow> {
  cleanupReservations();
  const pool = requireBetaPool();
  const [rows] = await pool.query<import("mysql2/promise").RowDataPacket[]>(
    `SELECT id, code_hash, salt, expires_at, attempts, consumed_at
     FROM beta_verify_codes
     WHERE channel = ? AND target = ? AND purpose = 'register' AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [input.channel, input.target]
  );
  const row = rows[0];
  if (!row) throw new BetaError(400, "CODE_INVALID", "验证码不正确，请重新获取");
  if (row.consumed_at) throw new BetaError(400, "CODE_INVALID", "验证码已使用，请重新获取");
  const expiresAt = row.expires_at instanceof Date ? row.expires_at : new Date(String(row.expires_at));
  if (expiresAt.getTime() <= Date.now()) {
    throw new BetaError(400, "CODE_EXPIRED", "验证码已过期，请重新获取");
  }
  if (Number(row.attempts || 0) >= MAX_ATTEMPTS) {
    throw new BetaError(429, "CODE_TOO_MANY", "验证码错误次数过多，请重新获取");
  }
  if (reservations.has(String(row.id))) {
    throw new BetaError(429, "RATE_LIMITED", "该验证码正在提交中，请稍候", { retryAfter: 3 });
  }
  const expected = String(row.code_hash || "");
  const actual = hashCode(String(input.code || "").trim(), String(row.salt || ""), input.target);
  if (expected !== actual) {
    await pool.query("UPDATE beta_verify_codes SET attempts = attempts + 1 WHERE id = ?", [row.id]);
    const nextAttempts = Number(row.attempts || 0) + 1;
    if (nextAttempts >= MAX_ATTEMPTS) {
      throw new BetaError(429, "CODE_TOO_MANY", "验证码错误次数过多，请重新获取");
    }
    throw new BetaError(400, "CODE_INVALID", "验证码不正确");
  }
  reservations.set(String(row.id), Date.now() + RESERVATION_TTL_MS);
  return { id: String(row.id), expiresAt };
}

export async function commitVerifyCode(reservation: VerifyCodeRow) {
  const pool = requireBetaPool();
  await pool.query("UPDATE beta_verify_codes SET consumed_at = NOW(3) WHERE id = ? AND consumed_at IS NULL", [reservation.id]);
  reservations.delete(reservation.id);
}

export async function releaseVerifyCode(reservation: VerifyCodeRow) {
  reservations.delete(reservation.id);
}

export async function writeSendLog(input: {
  channel: BetaChannel | "email";
  purpose: string;
  targetMasked: string;
  provider?: string;
  status: "ok" | "failed";
  errorCode?: string;
  latencyMs?: number;
  clientIp?: string;
}) {
  const pool = requireBetaPool();
  await pool.query(
    `INSERT INTO beta_send_logs
      (id, channel, purpose, target_masked, provider, send_status, error_code, latency_ms, created_ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))`,
    [
      `blog-${randomUUID()}`,
      input.channel,
      input.purpose,
      input.targetMasked,
      input.provider || "",
      input.status,
      input.errorCode || "",
      Math.max(0, Math.round(input.latencyMs || 0)),
      input.clientIp || ""
    ]
  ).catch(() => undefined);
}
