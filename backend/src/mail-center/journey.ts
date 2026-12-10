// 往来旅程（线程归并、统计、游标）
import { deriveImapHost } from "./imap.js";
import { DEFAULT_SYNC_INTERVAL_MINUTES } from "./service.js";
import { addressDomain, mailBodyPreview, normalizeAddress } from "./text.js";
import { ContactIndex, ContactIndexEntry, JourneySourceInput, MailAccountOverview, MailJourneyEvent, MailJourneyStats } from "./types.js";
import type { SenderMailbox } from "../types.js";

export function buildContactIndex(
  customers: Array<{ id: string; company: string; email: string }>,
  leads: Array<{ id: string; company: string; email: string }>
): ContactIndex {
  const byEmail = new Map<string, ContactIndexEntry>();
  const domains = new Map<string, ContactIndexEntry | null>();
  const push = (entityType: "customer" | "lead", entityId: string, company: string, email: string) => {
    const address = normalizeAddress(email);
    if (!address || !address.includes("@")) return;
    if (!byEmail.has(address)) byEmail.set(address, { entityType, entityId, company });
    const domain = addressDomain(address);
    if (!domain) return;
    const existing = domains.get(domain);
    if (existing === undefined) domains.set(domain, { entityType, entityId, company });
    else if (existing && existing.entityId !== entityId) domains.set(domain, null);
  };
  for (const customer of customers) push("customer", customer.id, customer.company, customer.email || "");
  for (const lead of leads) push("lead", lead.id, lead.company, lead.email || "");
  return { byEmail, byDomain: domains };
}

export function resolveMailEntity(index: ContactIndex, fromAddress: string, toAddresses: string[]) {
  const candidates = [fromAddress, ...toAddresses].map(normalizeAddress).filter(Boolean);
  for (const address of candidates) {
    const hit = index.byEmail.get(address);
    if (hit) return { ...hit, matchSource: "address" as const };
  }
  for (const address of candidates) {
    const domain = addressDomain(address);
    if (!domain) continue;
    // 常见公共邮箱域名不做域名关联（否则 gmail 会把所有客户串成一个）
    if (/^(gmail|googlemail|outlook|hotmail|live|yahoo|qq|163|126|sina|foxmail|aol|icloud|mail)\./.test(domain)
      || ["gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "qq.com", "163.com", "126.com", "foxmail.com", "icloud.com"].includes(domain)) {
      continue;
    }
    const hit = index.byDomain.get(domain);
    if (hit) return { ...hit, matchSource: "domain" as const };
  }
  return null;
}

export function parseCursor(raw: unknown): Record<string, { uidValidity: string; lastUid: number }> {  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || "");
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, { uidValidity: string; lastUid: number }> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const item = value as { uidValidity?: unknown; lastUid?: unknown };
      result[key] = {
        uidValidity: String(item?.uidValidity || ""),
        lastUid: Number(item?.lastUid || 0) || 0
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function mailAccountOverview(
  mailbox: SenderMailbox,
  stats?: {
    total: number; unread: number; inbound: number; matched: number; lastAt: string;
    sent?: number; trash?: number; junk?: number;
  }
): MailAccountOverview {
  return {
    id: mailbox.id,
    label: mailbox.label || mailbox.email,
    email: mailbox.email,
    fromName: mailbox.fromName,
    signature: mailbox.signature || "",
    smtpHost: mailbox.smtpHost,
    smtpPort: mailbox.smtpPort || 465,
    smtpSecure: mailbox.smtpSecure ?? true,
    imapHost: mailbox.imapHost || deriveImapHost(mailbox.smtpHost),
    imapPort: mailbox.imapPort || 993,
    imapUser: mailbox.imapUser || mailbox.smtpUser,
    enabled: mailbox.enabled,
    syncEnabled: mailbox.syncEnabled !== false,
    syncIntervalMinutes: Number(mailbox.syncIntervalMinutes || DEFAULT_SYNC_INTERVAL_MINUTES),
    lastSyncAt: mailbox.lastSyncAt || "",
    lastSyncStatus: mailbox.lastSyncStatus || "",
    lastSyncError: mailbox.lastSyncError || "",
    lastSyncScanned: Number(mailbox.lastSyncScanned || 0),
    lastSyncSaved: Number(mailbox.lastSyncSaved || 0),
    totalMessages: stats?.total || 0,
    unreadMessages: stats?.unread || 0,
    inboundMessages: stats?.inbound || 0,
    matchedMessages: stats?.matched || 0,
    sentMessages: stats?.sent || 0,
    trashMessages: stats?.trash || 0,
    junkMessages: stats?.junk || 0,
    lastMessageAt: stats?.lastAt || ""
  };
}

const JOURNEY_DEDUPE = (key: string) => key;

export function mergeJourneyEvents(input: JourneySourceInput): MailJourneyEvent[] {
  const events: MailJourneyEvent[] = [];
  const loggedMessageIds = new Set<string>();
  const bouncedMessageIds = new Set<string>();
  let hasInboundMail = false;

  // 邮件本体索引：台账事件只有 messageId，没有正文也没有行 id，
  // 「悬浮看内容 / 点击定位」都得回这张表补（同一封在台账与邮件表各占一条是真的）。
  const mailIndex = new Map<string, { id: string; preview: string }>();
  for (const message of input.messages || []) {
    const key = normalizeMessageId(message.messageId);
    if (!key || mailIndex.has(key)) continue;
    mailIndex.set(key, {
      id: message.id,
      preview: mailBodyPreview(message.bodyText || message.snippet || "")
    });
  }

  for (const log of input.outboundLogs || []) {
    const key = normalizeMessageId(log.messageId);
    if (key) loggedMessageIds.add(key);
    if (log.bouncedAt && key) bouncedMessageIds.add(key);
    const mail = key ? mailIndex.get(key) : undefined;
    events.push({
      id: `log:${log.id || log.messageId}`,
      kind: log.bouncedAt ? "bounce" : "outbound",
      at: log.bouncedAt || log.sentAt,
      title: log.bouncedAt ? "开发信退信" : "发出开发信",
      detail: log.to || "",
      subject: log.subject || "",
      channel: "email",
      direction: "outbound",
      status: log.dispatchStatus || "",
      classification: "",
      messageId: key,
      source: "outbound_log",
      preview: mail?.preview || "",
      mailId: mail?.id || ""
    });
  }

  for (const message of input.messages || []) {
    const key = normalizeMessageId(message.messageId);
    // 发件方向的权威记录是 outbound_email_logs；邮件表里若也有一份，跳过避免数成两封
    if (message.direction === "outbound" && key && loggedMessageIds.has(key)) continue;
    if (message.direction === "inbound") hasInboundMail = true;
    events.push({
      id: `mail:${message.id}`,
      kind: message.direction === "inbound" ? "inbound" : "outbound",
      at: message.sentAt || message.createdAt,
      title: message.direction === "inbound" ? "收到客户来信" : "发出邮件",
      detail: message.fromName || message.fromAddress,
      subject: message.subject,
      channel: "email",
      direction: message.direction,
      status: message.entityType ? "matched" : "unmatched",
      classification: "",
      messageId: key,
      source: "mail_center",
      preview: mailBodyPreview(message.bodyText || message.snippet || ""),
      mailId: message.id
    });
  }

  for (const point of input.touchpoints || []) {
    const messageId = normalizeMessageId(point.messageId || "");
    const eventType = String(point.eventType || point.direction || "touch");
    const isInbound = point.direction === "inbound";
    // 客户回复已被「邮件本体」完整记录（含正文），触达里的 reply 只是同一个事实的摘要
    if (eventType === "reply" && isInbound && hasInboundMail) continue;
    // 退信已被 outbound_log 的 bouncedAt 记录
    if (eventType === "bounce" && messageId && bouncedMessageIds.has(messageId)) continue;
    // 发件已被 outbound_log 记录
    if (!isInbound && eventType !== "open" && eventType !== "click"
      && messageId && loggedMessageIds.has(messageId)) continue;
    events.push({
      id: `tp:${point.id}`,
      kind: eventType === "bounce" ? "bounce" : isInbound ? "inbound" : "outbound",
      at: point.occurredAt || point.createdAt || "",
      title: eventType === "bounce" ? "退信" : eventType === "reply" ? "客户回复" : eventType === "open"
        ? "客户打开邮件" : eventType === "click" ? "客户点击链接" : isInbound ? "收到消息" : "触达",
      detail: (point.content || "").slice(0, 200),
      subject: point.subject || "",
      channel: (point.channel === "whatsapp" ? "whatsapp" : point.channel === "phone" ? "phone" : "email"),
      direction: isInbound ? "inbound" : "outbound",
      status: "",
      classification: String(point.replyClassification || ""),
      messageId,
      source: "touchpoint",
      // 触点本身没有正文（打开/点击这类事件压根没有信），内容已经在 detail 里
      preview: "",
      mailId: messageId ? mailIndex.get(messageId)?.id || "" : ""
    });
  }

  for (const activity of input.activities || []) {
    events.push({
      id: `act:${activity.id}`,
      kind: "activity",
      at: activity.createdAt || "",
      title: activityTitle(activity.type),
      detail: (activity.content || "").slice(0, 300),
      subject: "",
      channel: activity.type === "whatsapp" ? "whatsapp" : activity.type === "phone" ? "phone" : "system",
      direction: "internal",
      status: "",
      classification: "",
      messageId: "",
      source: "customer_activity",
      preview: "",
      mailId: ""
    });
  }

  for (const todo of input.todos || []) {
    events.push({
      id: `todo:${todo.id}`,
      kind: "todo",
      at: todo.createdAt || todo.dueAt || "",
      title: todo.done ? "已完成跟进任务" : "待跟进任务",
      detail: todo.title,
      subject: "",
      channel: "system",
      direction: "internal",
      status: todo.done ? "done" : "pending",
      classification: "",
      messageId: "",
      source: "todo",
      preview: "",
      mailId: ""
    });
  }

  const seen = new Set<string>();
  return events
    .filter((event) => !!event.at && Number.isFinite(new Date(event.at).getTime()))
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .filter((event) => {
      const key = JOURNEY_DEDUPE(event.id);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function activityTitle(type?: string) {
  switch (type) {
    case "email": return "客户跟进 · 邮件";
    case "whatsapp": return "客户跟进 · WhatsApp";
    case "phone": return "客户跟进 · 电话";
    case "meeting": return "客户跟进 · 会面";
    default: return "客户活动";
  }
}

export function normalizeMessageId(value: string) {
  return String(value || "").trim().replace(/^<|>$/g, "").toLowerCase();
}

export function journeyStats(events: MailJourneyEvent[]): MailJourneyStats {
  const outbound = events.filter((item) => item.direction === "outbound");
  const inbound = events.filter((item) => item.direction === "inbound");
  const replies = inbound.filter((item) => item.kind === "inbound").length;
  const bounces = events.filter((item) => item.kind === "bounce").length;
  const times = events.map((item) => new Date(item.at).getTime()).filter(Number.isFinite);
  const firstAt = times.length ? new Date(Math.min(...times)).toISOString() : "";
  const lastAt = times.length ? new Date(Math.max(...times)).toISOString() : "";
  const days = times.length ? Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 86_400_000)) : 0;
  const firstOutbound = outbound.find((item) => item.kind === "outbound");
  const firstReply = firstOutbound
    ? inbound.find((item) => new Date(item.at).getTime() >= new Date(firstOutbound.at).getTime())
    : undefined;
  const avgReplyHours = firstOutbound && firstReply
    ? Math.round(((new Date(firstReply.at).getTime() - new Date(firstOutbound.at).getTime()) / 3_600_000) * 10) / 10
    : 0;
  return {
    total: events.length,
    outbound: outbound.length,
    inbound: inbound.length,
    replies,
    bounces,
    days,
    firstAt,
    lastAt,
    avgReplyHours,
    replyRate: outbound.length ? Math.min(100, Math.round((replies / outbound.length) * 100)) : 0
  };
}
