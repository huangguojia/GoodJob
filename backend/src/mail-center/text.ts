// 正文/引用/签名切分与地址解析
import { MAIL_PREVIEW_LIMIT, MAIL_SNIPPET_LIMIT, MAIL_SOURCE_LIMIT } from "./schema.js";
import { simpleParser, type ParsedMail } from "mailparser";

function htmlToText(html: unknown) {
  if (typeof html !== "string") return "";
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parsedBodyText(parsed: ParsedMail) {
  const text = (parsed.text || "").trim();
  if (text) return text;
  return htmlToText(parsed.html);
}

const HTML_ENTITY_MAP: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", mdash: "—",
  ndash: "–", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·"
};

export function decodeHtmlEntities(value: string) {
  return String(value || "").replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith("#")) {
      const hex = name[1] === "x" || name[1] === "X";
      const code = Number.parseInt(hex ? name.slice(2) : name.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return HTML_ENTITY_MAP[name.toLowerCase()] ?? whole;
  });
}

export function mailSnippet(  body: string,
  meta: { truncated?: boolean; sizeBytes?: number; limitBytes?: number } = {}
) {
  const text = decodeHtmlEntities(body || "").replace(/\s+/g, " ").trim().slice(0, MAIL_SNIPPET_LIMIT);
  if (!meta.truncated) return text;
  // 提示放**开头**：列表里摘要会被省略号截断，放结尾等于没写
  const mb = ((Number(meta.sizeBytes) || 0) / 1048576).toFixed(1);
  const limitMb = Math.round((Number(meta.limitBytes) || MAIL_SOURCE_LIMIT) / 1048576);
  return `〔大附件 ${mb}MB，正文仅同步前 ${limitMb}MB〕${text}`;
}

const MAIL_QUOTE_CUT = [
  /^on .{4,}wrote:?$/i,
  /^在.{2,}写道[:：]?$/,
  /^-{2,}\s*(original message|forwarded message|原始邮件|转发邮件)/i,
  /^(发件人|寄件者|from)\s*[:：]\s*\S/i,
  /^_{8,}$/,
  /^-{8,}$/
];

const MAIL_SIGNATURE_CUT = /^--\s*$/;

const MAIL_CONTACT_LINE = /@|https?:\/\/|^\+?[\d\s()-]{7,}$/;

export const MAIL_QUOTE_PREVIEW_MARK = "〔以下为引用的原邮件〕";

function trimPreviewBlanks(list: string[]) {
  const out = list.slice();
  while (out.length && !out[out.length - 1]) out.pop();
  while (out.length && !out[0]) out.shift();
  return out;
}

function looksLikeProse(lines: string[]) {
  return lines.some((line) => !MAIL_CONTACT_LINE.test(line) && (line.length >= 40 || /[。！？，；.,:;!?]/.test(line)));
}

function clampPreview(text: string, limit: number) {
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
}

export function mailBodyPreview(body: string, limit = MAIL_PREVIEW_LIMIT) {
  const raw = decodeHtmlEntities(body || "").replace(/\r\n?/g, "\n");
  const head: string[] = [];
  const quote: string[] = [];
  let inQuote = false;
  for (const original of raw.split("\n")) {
    const line = original.replace(/[ \t\u00a0]+/g, " ").trim();
    if (inQuote) {
      const text = line.replace(/^>+\s?/, "").trim();
      if (text) quote.push(text);
      continue;
    }
    if (/^>/.test(line)) {
      inQuote = true;
      const text = line.replace(/^>+\s?/, "").trim();
      if (text) quote.push(text);
      continue;
    }
    if (line && MAIL_QUOTE_CUT.some((pattern) => pattern.test(line))) { inQuote = true; continue; }
    if (!line) {
      // 连续空行压成一个，段落结构还在
      if (head.length && head[head.length - 1] !== "") head.push("");
      continue;
    }
    head.push(line);
  }

  // 签名总在正文之后：`--` 出现时可以整段切；但它落在第一行说明签名被插在引用前，只丢这一行
  const sigIndex = head.findIndex((line) => MAIL_SIGNATURE_CUT.test(line));
  if (sigIndex > 0) head.length = sigIndex;
  else if (sigIndex === 0) head.shift();

  const bodyLines = trimPreviewBlanks(head);
  const text = bodyLines.join("\n");
  if (looksLikeProse(bodyLines)) return clampPreview(text, limit);
  const quoted = trimPreviewBlanks(quote).join("\n");
  if (quoted.length >= 12) return clampPreview(`${MAIL_QUOTE_PREVIEW_MARK}\n${quoted}`, limit);
  return clampPreview(text, limit);
}

export function parseAddressList(raw: unknown) {
  const list = raw as { value?: Array<{ address?: string; name?: string }> } | undefined;
  return (list?.value || [])
    .map((item) => (item.address || "").trim().toLowerCase())
    .filter(Boolean);
}

export function normalizeAddress(value: string) {
  return (value || "").trim().toLowerCase();
}

export function addressDomain(value: string) {
  const at = value.lastIndexOf("@");
  return at >= 0 ? value.slice(at + 1).trim().toLowerCase() : "";
}

export function isOwnMailboxAddress(ownAddresses: string[], ownDomains: string[], address: string) {
  const target = normalizeAddress(address);
  if (!target || !target.includes("@")) return false;
  if (ownAddresses.map((item) => normalizeAddress(item)).includes(target)) return true;
  const domain = addressDomain(target);
  if (!domain) return false;
  return ownDomains.map((item) => item.trim().toLowerCase()).includes(domain);
}

export function mailAddressesIn(value: string) {
  const list = String(value || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
  return Array.from(new Set(list.map((item) => item.trim().toLowerCase()).filter(Boolean)));
}

export function journeyCounterpartAddress(
  message: { direction: string; fromAddress: string; toAddresses: string[]; ccAddresses?: string[] },
  ownAddresses: string[] = []
) {
  const own = new Set(ownAddresses.map((item) => normalizeAddress(item)).filter(Boolean));
  const usable = (value: string) => {
    const address = normalizeAddress(value);
    return !!address && address.includes("@") && !own.has(address);
  };
  const pick = (list: string[] = []) => list.map((item) => normalizeAddress(item)).find(usable) || "";
  const from = normalizeAddress(message.fromAddress || "");
  if (message.direction === "inbound" && usable(from)) return from;
  return pick(message.toAddresses) || pick(message.ccAddresses || []);
}

export function threadSubjectKey(subject: string) {
  let value = String(subject || "").replace(/\s+/g, " ").trim();
  const prefix = /^(?:re|fw|fwd|回复|答复|回覆|转发)\s*(?:\[\d+\])?\s*[:：]\s*/iu;
  // 多层往返会叠成 "Re: Re: 回复："，逐层剥，但设上限防病态主题
  for (let round = 0; round < 8 && prefix.test(value); round += 1) {
    value = value.replace(prefix, "").trim();
  }
  return value.toLowerCase();
}

export function threadSubjectPrefix(subject: string) {
  const key = threadSubjectKey(subject).replace(/\s+/gu, "");
  // 太短的标题（"hi" / "答复"）没有区分度，宁可不合并
  return key.length >= 6 ? key.slice(0, 18) : "";
}

export function journeyCounterpartName(message: { direction: string; fromName?: string }) {
  if (message.direction !== "inbound") return "";
  const name = String(message.fromName || "").trim();
  // 不少邮箱把显示名直接填成地址：再当名字用，抬头就会出现「地址 + 同一个地址」两遍
  if (!name || (!/\s/u.test(name) && name.includes("@"))) return "";
  return name;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function toMysqlDate(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function iso(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  return String(value || "");
}
