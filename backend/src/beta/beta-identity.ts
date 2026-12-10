/**
 * 身份归一化与校验：邮箱 / 手机号。
 *
 * 归一化是防刷的第一道闸：
 *  - `a.b+1@gmail.com` 与 `ab@gmail.com` 是同一个收件箱 → 必须判同，否则一个人能刷满 50 个名额；
 *  - 一次性邮箱域名直接拒（否则名额被临时邮箱占掉，到期后连人都找不到）。
 *
 * 归一化只用于「判重与登记」，登录仍用用户输入的原样值（邮箱不区分大小写）。
 */
import { createHash } from "node:crypto";
import { promises as dns } from "node:dns";
import { BetaError } from "./beta-errors.js";

export type BetaChannel = "email" | "sms";
export type BetaIdentityType = "email" | "phone";

export function channelToIdentityType(channel: BetaChannel): BetaIdentityType {
  return channel === "sms" ? "phone" : "email";
}

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "10minutemail.com", "20minutemail.com", "33mail.com", "anonaddy.me", "burnermail.io",
  "discard.email", "dispostable.com", "dropmail.me", "emailondeck.com", "fakeinbox.com",
  "getairmail.com", "getnada.com", "guerrillamail.biz", "guerrillamail.com", "guerrillamail.de",
  "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com", "harakirimail.com",
  "inboxkitten.com", "incognitomail.com", "jetable.org", "mail-temporaire.fr", "mailcatch.com",
  "maildrop.cc", "mailexpire.com", "mailforspam.com", "mailinator.com", "mailinator.net",
  "mailinator2.com", "mailnesia.com", "mintemail.com", "moakt.com", "mohmal.com",
  "mytemp.email", "sharklasers.com", "spam4.me", "spambox.us", "spamgourmet.com",
  "temp-mail.io", "temp-mail.org", "tempail.com", "tempinbox.com", "tempmail.com",
  "tempmail.dev", "tempmailo.com", "tempr.email", "throwawaymail.com", "trashmail.com",
  "trashmail.de", "yopmail.com", "yopmail.fr", "yopmail.net", "zetmail.com"
]);

export function normalizeEmail(raw: string, options: { normalizeAlias?: boolean } = {}): string {
  const value = String(raw || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return value;
  let local = value.slice(0, at);
  const domain = value.slice(at + 1).replace(/\.+$/u, "");
  if (options.normalizeAlias !== false) {
    if (GMAIL_DOMAINS.has(domain)) {
      local = local.split("+")[0].replaceAll(".", "");
    } else {
      local = local.split("+")[0];
    }
  }
  return `${local}@${domain}`;
}

/** 手机号只保留 E.164 里用得到的部分：+ 与国家码/号码；中国大陆号码统一存 11 位 */
export function normalizePhone(raw: string): string {
  const digits = String(raw || "").replace(/[^\d+]/gu, "");
  if (digits.startsWith("+")) {
    const body = digits.slice(1).replace(/\D/gu, "");
    if (body.startsWith("86") && body.length === 13) return body.slice(2);
    return `+${body}`;
  }
  if (digits.startsWith("0086")) return digits.slice(4);
  if (digits.length === 13 && digits.startsWith("86")) return digits.slice(2);
  return digits;
}

const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const CN_MOBILE_PATTERN = /^1[3-9]\d{9}$/u;
const INTL_MOBILE_PATTERN = /^\+\d{7,15}$/u;

export function isDisposableEmail(email: string) {
  const domain = String(email || "").split("@")[1] || "";
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // 子域也算：mail.mailinator.com 之类
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

/** 发码前做 MX 预检：域名没有 MX 就别浪费配额，也避免「发了但永远收不到」 */
export async function domainHasMx(domain: string, timeoutMs = 2_000): Promise<boolean | null> {
  if (!domain) return false;
  if (process.env.BETA_SKIP_MX_CHECK === "true" || process.env.NODE_ENV === "test") return null;
  try {
    const records = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("MX 查询超时")), timeoutMs);
        timer.unref?.();
      })
    ]);
    return Array.isArray(records) && records.length > 0;
  } catch {
    return null;
  }
}

export function maskIdentity(type: BetaIdentityType, value: string) {
  const raw = String(value || "");
  if (type === "phone") {
    if (raw.length <= 4) return raw;
    return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
  }
  const at = raw.lastIndexOf("@");
  if (at <= 0) return raw;
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}***@${domain}`;
}

/** 手机号注册时 users.email 是 NOT NULL UNIQUE，只能造一个永不可达的占位邮箱 */
export function placeholderEmailForPhone(phone: string) {
  const digest = createHash("sha256").update(phone).digest("hex").slice(0, 16);
  return `beta+${digest}@beta.invalid`;
}

export interface NormalizedIdentity {
  type: BetaIdentityType;
  /** 归一化后的值：判重、登记、发码都用它 */
  value: string;
  /** 占位邮箱（手机号注册时给 users.email 用；邮箱注册时等于 value） */
  accountEmail: string;
  masked: string;
  domain: string;
}

export async function resolveIdentity(
  channel: BetaChannel,
  rawTarget: string,
  options: { normalizeAlias?: boolean; checkMx?: boolean; blockDisposable?: boolean } = {}
): Promise<NormalizedIdentity> {
  const type = channelToIdentityType(channel);
  if (type === "email") {
    const value = normalizeEmail(rawTarget, { normalizeAlias: options.normalizeAlias });
    if (value.length > 180 || !EMAIL_PATTERN.test(value)) {
      throw new BetaError(400, "INVALID_TARGET", "请输入有效的邮箱地址");
    }
    // 一次性邮箱要在「发码前」就拦：不然白花一封邮件，还让临时邮箱白占 60 秒冷却
    if (options.blockDisposable && isDisposableEmail(value)) {
      throw new BetaError(400, "DISPOSABLE_EMAIL", "请使用常用邮箱，临时邮箱无法参与内测");
    }
    const domain = value.split("@")[1] || "";
    if (options.checkMx) {
      const hasMx = await domainHasMx(domain);
      if (hasMx === false) {
        throw new BetaError(400, "INVALID_TARGET", "该邮箱域名无法接收邮件，请换一个常用邮箱");
      }
    }
    return { type, value, accountEmail: value, masked: maskIdentity(type, value), domain };
  }
  const value = normalizePhone(rawTarget);
  if (!CN_MOBILE_PATTERN.test(value) && !INTL_MOBILE_PATTERN.test(value)) {
    throw new BetaError(400, "INVALID_TARGET", "请输入有效的手机号");
  }
  return { type, value, accountEmail: placeholderEmailForPhone(value), masked: maskIdentity(type, value), domain: "" };
}

export function assertPasswordStrength(password: string, identity: NormalizedIdentity, company: string) {
  const value = String(password || "");
  if (value.length < 8 || value.length > 128) {
    throw new BetaError(400, "PASSWORD_WEAK", "密码至少 8 位，最多 128 位");
  }
  const lowered = value.toLowerCase();
  const localPart = identity.type === "email" ? identity.value.split("@")[0] : identity.value;
  if (lowered === localPart.toLowerCase() || lowered === identity.value.toLowerCase()) {
    throw new BetaError(400, "PASSWORD_WEAK", "密码不能与邮箱或手机号相同");
  }
  if (company && lowered === company.trim().toLowerCase()) {
    throw new BetaError(400, "PASSWORD_WEAK", "密码不能与公司名相同");
  }
}
