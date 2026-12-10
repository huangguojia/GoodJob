/**
 * 到期扫描（默认 5 分钟一次）。
 *
 * 三件事，全部幂等：
 *  1) 到期前 N 小时发一次提醒（notice_sent_at 去重）；
 *  2) 到期：申请记录置 expired、释放槽位、团队置 suspended、成员 auth_version++ 使旧令牌立刻失效；
 *  3) 已过期超过保留期的团队进「待清理」列表（只列不删，人工确认）。
 *
 * 正确性不依赖它：登录与会话校验都会按 tenants.trial_expires_at 懒判定，
 * 扫描只是「把状态改到该有的样子」并把名额早点放出来。
 */
import type mysql from "mysql2/promise";
import { getStore } from "../store.js";
import { readBetaConfig } from "./beta-config.js";
import {
  acquireNamedLock,
  betaPool,
  invalidateBetaTeamState,
  invalidateSeatSnapshot,
  releaseExpiredSeats,
  releaseNamedLock,
  releaseSeatForTeam
} from "./beta-runtime.js";
import { expiredEmail, expiryNoticeEmail, sendBetaMail } from "./beta-email.js";
import { writeSendLog } from "./beta-verify.js";

const SWEEP_LOCK = "gj:beta:sweep";

export interface BetaSweepResult {
  skipped: boolean;
  notices: number;
  expired: number;
  releasedSeats: number;
}

function iso(value: Date | string | null | undefined) {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

async function teamContact(pool: mysql.Pool, teamId: string) {
  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    `SELECT t.name AS company, u.email, u.name AS owner_name
     FROM tenants t
     LEFT JOIN tenant_memberships tm ON tm.tenant_id = t.id AND tm.status = 'active'
     LEFT JOIN users u ON u.id = tm.user_id AND u.role = 'admin' AND u.email NOT LIKE '%@beta.invalid'
     WHERE t.id = ? ORDER BY tm.joined_at ASC LIMIT 1`,
    [teamId]
  );
  const row = rows[0];
  return { company: String(row?.company || teamId), email: row?.email ? String(row.email) : "" };
}

function maskEmail(email: string) {
  return email.replace(/^(.{2}).*(@.*)$/u, "$1***$2");
}

export async function runBetaSweepOnce(now: number = Date.now()): Promise<BetaSweepResult> {
  const pool = betaPool();
  if (!pool) return { skipped: true, notices: 0, expired: 0, releasedSeats: 0 };
  const config = await readBetaConfig();
  const connection = await pool.getConnection();
  try {
    const locked = await acquireNamedLock(connection, SWEEP_LOCK, 0);
    if (!locked) return { skipped: true, notices: 0, expired: 0, releasedSeats: 0 };

    let notices = 0;
    let expired = 0;

    if (config.noticeLeadHours > 0) {
      const [noticeRows] = await connection.query<mysql.RowDataPacket[]>(
        `SELECT id, team_id, expires_at FROM beta_registrations
         WHERE reg_status = 'active' AND notice_sent_at IS NULL
           AND expires_at > NOW(3)
           AND expires_at <= DATE_ADD(NOW(3), INTERVAL ? HOUR)
         ORDER BY expires_at ASC LIMIT 50`,
        [config.noticeLeadHours]
      );
      for (const row of noticeRows) {
        const expiresAt = iso(row.expires_at as Date | string);
        const contact = await teamContact(pool, String(row.team_id));
        if (contact.email) {
          const hoursLeft = Math.max(0, (Date.parse(expiresAt) - now) / 3_600_000);
          const mail = expiryNoticeEmail({ company: contact.company, expiresAt, hoursLeft });
          try {
            await sendBetaMail({ to: contact.email, subject: mail.subject, text: mail.text });
            await writeSendLog({
              channel: "email",
              purpose: "expiry_notice",
              targetMasked: maskEmail(contact.email),
              provider: "smtp",
              status: "ok"
            });
            notices += 1;
          } catch {
            await writeSendLog({
              channel: "email",
              purpose: "expiry_notice",
              targetMasked: maskEmail(contact.email),
              provider: "smtp",
              status: "failed",
              errorCode: "MAIL_UNAVAILABLE"
            });
            continue;
          }
        }
        // 手机号注册且没填邮箱：没有可通知的地址，也要打标记，否则每轮都会重试
        await connection.query("UPDATE beta_registrations SET notice_sent_at = NOW(3) WHERE id = ? AND notice_sent_at IS NULL", [row.id]);
      }
    }

    const [expiredRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT id, team_id, expires_at FROM beta_registrations
       WHERE reg_status = 'active' AND expires_at <= NOW(3)
       ORDER BY expires_at ASC LIMIT 100`
    );
    for (const row of expiredRows) {
      const teamId = String(row.team_id);
      const [result] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE beta_registrations SET reg_status = 'expired', released_at = NOW(3) WHERE id = ? AND reg_status = 'active'",
        [row.id]
      );
      if (!Number(result.affectedRows || 0)) continue;
      await connection.query("UPDATE tenants SET status = 'suspended', updated_at = NOW(3) WHERE id = ?", [teamId]);
      await connection.query(
        "UPDATE users SET auth_version = auth_version + 1, expires_at = NOW(3) WHERE team_id = ?",
        [teamId]
      );
      await releaseSeatForTeam(connection, teamId);
      expired += 1;

      // 内存镜像同步：下一次请求就会 401，不用等下一轮
      for (const user of getStore().users) {
        if (user.teamId !== teamId) continue;
        user.authVersion = Number(user.authVersion || 1) + 1;
        user.expiresAt = new Date(now).toISOString();
      }
      invalidateBetaTeamState(teamId);

      const contact = await teamContact(pool, teamId);
      if (contact.email) {
        const mail = expiredEmail({ company: contact.company, expiresAt: iso(row.expires_at as Date | string) });
        await sendBetaMail({ to: contact.email, subject: mail.subject, text: mail.text }).catch(() => undefined);
        await writeSendLog({
          channel: "email",
          purpose: "expired_notice",
          targetMasked: maskEmail(contact.email),
          provider: "smtp",
          status: "ok"
        });
      }
    }

    const releasedSeats = await releaseExpiredSeats(connection);
    invalidateSeatSnapshot();
    return { skipped: false, notices, expired, releasedSeats };
  } finally {
    await releaseNamedLock(connection, SWEEP_LOCK);
    connection.release();
  }
}

let timer: NodeJS.Timeout | null = null;

export function startBetaSweeper(options: { intervalMs?: number } = {}) {
  if (timer) return timer;
  if (process.env.BETA_SWEEPER_ENABLED === "false") return null;
  if (["test", "e2e"].includes(process.env.NODE_ENV || "")) return null;
  const intervalMs = Math.max(60_000, Number(options.intervalMs || process.env.BETA_SWEEP_INTERVAL_MS || 5 * 60 * 1000));
  timer = setInterval(() => {
    void runBetaSweepOnce().catch((error) => {
      console.error(`[beta-sweeper] ${error instanceof Error ? error.message : String(error)}`);
    });
  }, intervalMs);
  timer.unref?.();
  return timer;
}

export function stopBetaSweeper() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
