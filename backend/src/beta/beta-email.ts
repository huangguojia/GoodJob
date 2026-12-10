/**
 * 内测系统发信器。
 *
 * 与现有 `sendOutboundEmail(user, ...)` 的区别：那个用的是「每个员工自己的 SMTP」，
 * 验证码不能用某个员工的账号发。这里走独立的系统发信配置（BETA_SMTP_*）。
 *
 * 三种运行形态：
 *  - 配了 BETA_SMTP_HOST：真发（nodemailer）；
 *  - NODE_ENV=test/e2e 或 BETA_MAIL_CONSOLE=true：不真发，落到内存 outbox 并打日志（自测用这个读验证码）；
 *  - 生产环境没配 SMTP：直接 503，宁可不发也不假装发了。
 */
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { BetaError } from "./beta-errors.js";

export interface BetaMailRecord {
  id: string;
  to: string;
  subject: string;
  text: string;
  createdAt: string;
  delivery: "smtp" | "outbox";
}

const outbox: BetaMailRecord[] = [];
const OUTBOX_LIMIT = 200;

export function getBetaMailOutbox(): BetaMailRecord[] {
  return outbox.slice(-OUTBOX_LIMIT);
}

export function clearBetaMailOutbox() {
  outbox.length = 0;
}

export function latestBetaMailTo(to: string): BetaMailRecord | undefined {
  const target = String(to || "").toLowerCase();
  for (let index = outbox.length - 1; index >= 0; index -= 1) {
    if (outbox[index].to.toLowerCase() === target) return outbox[index];
  }
  return undefined;
}

export function betaMailerConfigured() {
  return Boolean(String(process.env.BETA_SMTP_HOST || "").trim());
}

function consoleMode() {
  if (["test", "e2e"].includes(process.env.NODE_ENV || "")) return true;
  if (process.env.BETA_MAIL_CONSOLE === "true") return true;
  return !betaMailerConfigured() && process.env.NODE_ENV !== "production";
}

function maskForLog(value: string) {
  const at = value.lastIndexOf("@");
  if (at <= 1) return value.slice(0, 2) + "***";
  return `${value.slice(0, 2)}***${value.slice(at)}`;
}

function transport() {
  const host = String(process.env.BETA_SMTP_HOST || "").trim();
  const port = Number(process.env.BETA_SMTP_PORT || 465);
  const secure = String(process.env.BETA_SMTP_SECURE ?? "true") !== "false";
  if (["test", "e2e"].includes(process.env.NODE_ENV || "")) {
    return nodemailer.createTransport({ streamTransport: true, newline: "unix", buffer: true });
  }
  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: {
      user: String(process.env.BETA_SMTP_USER || ""),
      pass: String(process.env.BETA_SMTP_PASS || "")
    }
  });
}

export async function sendBetaMail(input: { to: string; subject: string; text: string }): Promise<BetaMailRecord> {
  const record: BetaMailRecord = {
    id: `betamail-${randomUUID()}`,
    to: input.to,
    subject: input.subject,
    text: input.text,
    createdAt: new Date().toISOString(),
    delivery: consoleMode() ? "outbox" : "smtp"
  };
  if (consoleMode()) {
    outbox.push(record);
    if (outbox.length > OUTBOX_LIMIT) outbox.splice(0, outbox.length - OUTBOX_LIMIT);
    console.log(`[beta-mail] to=${maskForLog(input.to)} subject=${input.subject}\n${input.text}`);
    return record;
  }
  if (!betaMailerConfigured()) {
    throw new BetaError(503, "MAIL_UNAVAILABLE", "验证码邮件服务未配置，请联系管理员");
  }
  const fromAddress = String(process.env.BETA_MAIL_FROM || process.env.BETA_SMTP_USER || "").trim();
  const fromName = String(process.env.BETA_MAIL_FROM_NAME || "GoodJob 内测").trim();
  try {
    await transport().sendMail({
      from: `"${fromName}" <${fromAddress}>`,
      to: input.to,
      subject: input.subject,
      text: input.text
    });
  } catch (error) {
    throw new BetaError(
      503,
      "MAIL_UNAVAILABLE",
      "验证码发送失败，请稍后重试",
      { detail: error instanceof Error ? error.message.slice(0, 200) : "smtp error" }
    );
  }
  outbox.push(record);
  if (outbox.length > OUTBOX_LIMIT) outbox.splice(0, outbox.length - OUTBOX_LIMIT);
  return record;
}

export function verifyCodeEmail(input: { code: string; ttlMinutes: number }) {
  return {
    subject: `【GoodJob 内测】验证码 ${input.code}`,
    text: [
      `您的内测申请验证码是 ${input.code}，${input.ttlMinutes} 分钟内有效。`,
      "若非本人操作，请忽略本邮件。",
      "—— GoodJob CRM 内测"
    ].join("\n")
  };
}

export function expiryNoticeEmail(input: { company: string; expiresAt: string; hoursLeft: number }) {
  return {
    subject: "【GoodJob 内测】体验期还剩不到 2 小时",
    text: [
      `${input.company} 的 GoodJob 内测体验将在 ${input.expiresAt} 到期（约 ${input.hoursLeft.toFixed(1)} 小时后）。`,
      "到期后团队将无法继续登录，已录入的客户与单据会保留 30 天，不会立即删除。",
      "如需继续使用，请联系内测管理员为你续期。",
      "—— GoodJob CRM 内测"
    ].join("\n")
  };
}

export function expiredEmail(input: { company: string; expiresAt: string }) {
  return {
    subject: "【GoodJob 内测】体验期已结束",
    text: [
      `${input.company} 的 GoodJob 内测体验已于 ${input.expiresAt} 结束，名额已释放给下一位申请人。`,
      "已录入的数据保留 30 天，如需继续使用请联系内测管理员续期或转为正式客户。",
      "—— GoodJob CRM 内测"
    ].join("\n")
  };
}
