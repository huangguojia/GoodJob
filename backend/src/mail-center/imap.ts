// IMAP 主机推断与连通性探测
import { normalizeAddress } from "./text.js";
import { MailFolderKind, MailProbeInput, MailProbeTarget } from "./types.js";

export function classifyFolder(path: string, specialUse = ""): MailFolderKind {
  const flags = String(specialUse || "").toLowerCase();
  if (flags.includes("\\sent")) return "sent";
  if (flags.includes("\\trash")) return "trash";
  if (flags.includes("\\junk")) return "junk";
  if (flags.includes("\\drafts")) return "drafts";
  const raw = String(path || "").trim().toLowerCase();
  // 只取最后一段，避免 `[Gmail]/All Mail` 之类被 parent 名带偏
  const leaf = raw.split(/[\\/]/).pop() || raw;
  if (/^(sent|sent items|sent messages|sent mail|已发送|已发送邮件|已寄出)$/.test(leaf)) return "sent";
  if (/^(trash|deleted|deleted items|deleted messages|bin|已删除|已删除邮件|回收站)$/.test(leaf)) return "trash";
  if (/^(junk|spam|junk email|junk e-mail|bulk mail|垃圾邮件|垃圾箱|廣告郵件)$/.test(leaf)) return "junk";
  if (/^(drafts|draft|草稿|草稿箱)$/.test(leaf)) return "drafts";
  if (leaf === "inbox" || leaf === "收件箱") return "inbox";
  return "other";
}

const IMAP_HOST_RULES: Array<[RegExp, string]> = [
  [/^smtp\.exmail\.qq\.com$/i, "imap.exmail.qq.com"],
  [/^smtp\.qq\.com$/i, "imap.qq.com"],
  [/^smtp\.foxmail\.com$/i, "imap.qq.com"],
  [/^smtp\.163\.com$/i, "imap.163.com"],
  [/^smtp\.126\.com$/i, "imap.126.com"],
  [/^smtp\.aliyun\.com$/i, "imap.aliyun.com"],
  [/^smtp\.qiye\.aliyun\.com$/i, "imap.qiye.aliyun.com"],
  [/^smtp-mail\.outlook\.com$/i, "outlook.office365.com"],
  [/^smtp\.office365\.com$/i, "outlook.office365.com"],
  [/^smtp\.gmail\.com$/i, "imap.gmail.com"],
  [/^smtp\.yahoo\.com$/i, "imap.mail.yahoo.com"],
  [/^smtp\.yandex\.com$/i, "imap.yandex.com"],
  [/^smtp\.zoho\.com$/i, "imap.zoho.com"],
  [/^smtp\.zoho\.eu$/i, "imap.zoho.eu"]
];

export function deriveImapHost(smtpHost: string, smtpUser = ""): string {
  const host = (smtpHost || "").trim().toLowerCase();
  if (!host) return "";
  for (const [pattern, target] of IMAP_HOST_RULES) {
    if (pattern.test(host)) return target;
  }
  if (host.startsWith("smtp.")) return `imap.${host.slice(5)}`;
  // 企业邮箱常见写法：mail.company.com（SMTP/IMAP 同主机）
  if (host.startsWith("mail.") || host.startsWith("imap.")) return host.replace(/^smtp\./, "imap.");
  void smtpUser;
  return "";
}

export function mailProbeTarget(input: MailProbeInput): MailProbeTarget {
  const email = normalizeAddress(String(input.email || ""));
  if (!email || !email.includes("@")) throw new Error("请填写有效的邮箱地址");
  const password = String(input.password || "");
  if (!password) throw new Error("请填写授权码后再测试");
  const smtpHost = String(input.smtpHost || "").trim();
  if (!smtpHost) throw new Error("请填写 SMTP 主机");
  const smtpPort = Number(input.smtpPort || 465);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) throw new Error("SMTP 端口不合法");
  const imapHost = String(input.imapHost || "").trim() || deriveImapHost(smtpHost, email);
  if (!imapHost) throw new Error("无法确定 IMAP 主机，请手动填写");
  const imapPort = Number(input.imapPort || 993);
  if (!Number.isInteger(imapPort) || imapPort < 1 || imapPort > 65535) throw new Error("IMAP 端口不合法");
  return {
    email,
    password,
    // 587 是 STARTTLS，其余按隐式 SSL 处理（与 sendOutboundEmail 的口径一致）
    smtp: { host: smtpHost, port: smtpPort, secure: smtpPort !== 587 },
    imap: { host: imapHost, port: imapPort, secure: imapPort !== 143, user: email }
  };
}

export function mailProbeErrorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error || "");
  const code = String((error as { code?: string } | null)?.code || "");
  const text = `${code} ${raw}`;
  if (/EAUTH|Invalid login|authentication failed|535|LOGIN failed/i.test(text)) {
    return "账号或授权码被拒绝（QQ / 腾讯企业邮要填客户端「授权码」，不是登录密码）";
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) return "域名解析失败，主机名可能写错了";
  if (/ETIMEDOUT|ETIMEOUT|timeout/i.test(text)) return "连接超时，检查端口是否被封或网络不通";
  if (/ECONNREFUSED/i.test(text)) return "端口拒绝连接，换 465（SSL）或 587（STARTTLS）试试";
  if (/self.signed|certificate|CERT_/i.test(text)) return "服务器证书校验失败，确认主机名与端口是否匹配";
  return raw.trim() || "连接失败";
}
