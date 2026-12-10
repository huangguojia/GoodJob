/**
 * 图形验证码（无状态，不依赖 session）。
 *
 * token = base64url(`${ts}.${HMAC_SHA256(answer|ts|ip)}`)，校验时用用户答案重算比对，
 * 所以服务端不存任何东西；只用内存 LRU 记「用过的 token」，保证一次性。
 * 多实例下各实例内存不共享 → 同一张图可能在另一台机器上被复用一次，风险可接受（图上还有 IP 绑定）。
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

const TTL_SECONDS = 600;
const USED_LIMIT = 5_000;

const used = new Map<string, number>();

function secret() {
  return String(process.env.BETA_CAPTCHA_SECRET || process.env.JWT_SECRET || "goodjob-beta-captcha-dev-secret");
}

function sign(payload: string) {
  return createHmac("sha256", secret()).update(payload).digest("hex").slice(0, 32);
}

function base64url(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function cleanup() {
  const now = Date.now();
  for (const [token, expiresAt] of used) {
    if (expiresAt <= now) used.delete(token);
  }
  while (used.size > USED_LIMIT) {
    const first = used.keys().next();
    if (first.done) break;
    used.delete(first.value);
  }
}

function captchaSvg(text: string) {
  const chars = [...text];
  const items = chars.map((char, index) => {
    const x = 12 + index * 15;
    const y = 26 + randomInt(-3, 4);
    const rotate = randomInt(-16, 17);
    const color = ["#1f2937", "#334155", "#0f172a", "#3f3f46"][randomInt(0, 4)];
    return `<text x="${x}" y="${y}" fill="${color}" font-size="20" font-family="Menlo,Consolas,monospace" transform="rotate(${rotate} ${x} ${y})">${char === " " ? "&nbsp;" : char.replace("&", "&amp;").replace("<", "&lt;")}</text>`;
  }).join("");
  const lines = Array.from({ length: 4 }, () => {
    const x1 = randomInt(0, 120);
    const y1 = randomInt(4, 40);
    const x2 = randomInt(0, 120);
    const y2 = randomInt(4, 40);
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#94a3b8" stroke-width="1" opacity="0.55"/>`;
  }).join("");
  const dots = Array.from({ length: 18 }, () => {
    const cx = randomInt(2, 118);
    const cy = randomInt(4, 38);
    return `<circle cx="${cx}" cy="${cy}" r="1" fill="#64748b" opacity="0.5"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40" role="img" aria-label="图形验证码">`
    + `<rect width="120" height="40" rx="8" fill="#f8fafc"/>${dots}${lines}${items}</svg>`;
}

export interface CaptchaChallenge {
  token: string;
  svg: string;
  expiresIn: number;
}

export function createCaptcha(clientIp: string): CaptchaChallenge {
  cleanup();
  const a = randomInt(1, 10);
  const b = randomInt(1, 10);
  const plus = randomInt(0, 2) === 1;
  const answer = plus ? a + b : Math.abs(a - b);
  const text = plus ? `${a}+${b}=?` : `${Math.max(a, b)}-${Math.min(a, b)}=?`;
  const ts = Date.now();
  const token = base64url(`${ts}.${sign(`${answer}|${ts}|${clientIp}`)}`);
  return { token, svg: captchaSvg(text), expiresIn: TTL_SECONDS };
}

export function verifyCaptcha(input: { token: string; answer: string; clientIp: string }): boolean {
  cleanup();
  const token = String(input.token || "");
  if (!token) return false;
  if (used.has(token)) return false;
  let decoded = "";
  try {
    decoded = Buffer.from(token, "base64url").toString("utf8");
  } catch {
    return false;
  }
  const [rawTs, signature] = decoded.split(".");
  const ts = Number(rawTs);
  if (!Number.isFinite(ts) || !signature) return false;
  if (Date.now() - ts > TTL_SECONDS * 1000) return false;
  const answer = String(input.answer || "").trim();
  if (!answer) return false;
  const expected = sign(`${answer}|${ts}|${input.clientIp}`);
  if (expected.length !== signature.length) return false;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) return false;
  used.set(token, Date.now() + TTL_SECONDS * 1000);
  return true;
}

/** 仅测试用：清空一次性记录 */
export function resetCaptchaUsageForTest() {
  used.clear();
}
