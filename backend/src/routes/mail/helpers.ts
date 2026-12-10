// 跟踪解析、发件箱关联、可见性辅助
import { type Request } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../../outreach-journey.js";
import { assembleDevelopmentEmailBrief, buildDevelopmentEmailFallback, buildDevelopmentEmailPrompt, checkDevelopmentEmailDraft, developmentEmailMarketName, developmentEmailSignature, developmentEmailStagePlan, ensureDevelopmentEmailSignature, finalizePersonalization } from "../../development-email-skill.js";
import { type OutboundEmailLog } from "../../types.js";
import { getStore } from "../../store.js";
import { findOutboundTouchpointByMessageId, recordProspectEngagementEvent } from "../../prospect-outreach.js";
import { emailTrackingSecret, emailTrackingStatus, extractInlineDataImages, messageIdDomain, normalizeMessageIdValue, sanitizeEmailHtml, setEmailTrackingRuntimeBaseUrl, TRANSPARENT_GIF, verifyClickToken, verifyOpenToken } from "../../email-tracking.js";
import { recordCrmEmailTouchpoint } from "../../email-touchpoints.js";
import { emitCrmEvent } from "../../crm-events.js";
import { outboundLogCompany } from "../../wecom-push.js";

export function resolveTrackedCandidate(
  store: ReturnType<typeof getStore>,
  log: OutboundEmailLog | undefined,
  messageId: string
) {
  if (log?.entityType === "prospect_candidate" && log.entityId) {
    return store.websiteOpportunities.find((item) => item.id === log.entityId);
  }
  const touchpoint = findOutboundTouchpointByMessageId(store, messageId);
  if (!touchpoint) return undefined;
  return store.websiteOpportunities.find(
    (item) => item.id === touchpoint.prospectCandidateId
  );
}

export async function applyEmailEngagement(
  messageId: string,
  eventType: "open" | "click",
  targetUrl: string
) {
  const store = getStore();
  const log = store.outboundEmailLogs.find((item) => item.messageId === messageId);
  const occurredAt = new Date().toISOString();
  const previousOpenAt = log?.lastOpenedAt || "";
  if (log) {
    if (eventType === "open") {
      log.openCount = (log.openCount || 0) + 1;
      log.firstOpenedAt = log.firstOpenedAt || occurredAt;
      log.lastOpenedAt = occurredAt;
    } else {
      log.clickCount = (log.clickCount || 0) + 1;
      log.lastClickedAt = occurredAt;
      log.lastClickedUrl = targetUrl.slice(0, 900);
    }
  }
  if (log) {
    // 推送中心：首次打开必推；再次打开要隔 6 小时以上才算（同一个人反复点开不刷屏）；点击每个链接推一次
    const reopenWorthy = eventType === "open" && (log.openCount || 0) > 1
      && previousOpenAt && Date.parse(occurredAt) - Date.parse(previousOpenAt) > 6 * 3600_000;
    if (eventType === "open" && ((log.openCount || 0) === 1 || reopenWorthy)) {
      emitCrmEvent({ type: "email.opened", teamId: log.teamId, ownerId: log.ownerId, logId: log.id, messageId: log.messageId, to: log.to || "", subject: log.subject || "", company: outboundLogCompany(log), openCount: log.openCount || 1, occurredAt });
    } else if (eventType === "click") {
      emitCrmEvent({ type: "email.clicked", teamId: log.teamId, ownerId: log.ownerId, logId: log.id, messageId: log.messageId, to: log.to || "", subject: log.subject || "", company: outboundLogCompany(log), url: targetUrl.slice(0, 300), occurredAt });
    }
  }
  const candidate = resolveTrackedCandidate(store, log, messageId);
  if (candidate) {
    recordProspectEngagementEvent(store, {
      candidate,
      eventType,
      messageId,
      contactValue: log?.to || "",
      subject: eventType === "open"
        ? `邮件被打开：${log?.subject || ""}`.trim()
        : `邮件链接被点击：${log?.subject || ""}`.trim(),
      content: eventType === "click" ? targetUrl : "",
      occurredAt
    });
  } else if (log) {
    const shouldRecord = eventType === "click" || log.openCount === 1;
    if (shouldRecord) {
      recordCrmEmailTouchpoint(store, log, {
        eventType,
        direction: "inbound",
        occurredAt,
        subject: eventType === "open"
          ? `邮件打开追踪信号：${log.subject}`
          : `邮件点击追踪信号：${log.subject}`,
        content: eventType === "click" ? targetUrl : "",
        requestId: eventType === "open"
          ? `track:open:${messageId}`
          : `track:click:${messageId}:${log.clickCount || 1}`
      });
    }
  }
  if (!candidate && log && log.entityType === "lead" && log.entityId) {
    const shouldLog = eventType === "click" || log.openCount === 1;
    if (shouldLog) {
      store.leadActivities.unshift({
        id: `la_track_${randomUUID()}`,
        leadId: log.entityId,
        type: "email",
        content: eventType === "open"
          ? `对方打开了开发信：${log.subject}`
          : `对方点击了开发信链接：${targetUrl}`,
        operatorId: log.ownerId,
        nextFollowAt: "",
        createdAt: occurredAt
      });
    }
  } else if (!candidate && log && log.entityType === "customer" && log.entityId) {
    const shouldLog = eventType === "click" || log.openCount === 1;
    if (shouldLog) {
      store.customerActivities.unshift({
        id: `ca_track_${randomUUID()}`,
        customerId: log.entityId,
        type: "email",
        content: eventType === "open"
          ? `对方打开了开发信：${log.subject}`
          : `对方点击了开发信链接：${targetUrl}`,
        operatorId: log.ownerId,
        nextReminder: "",
        createdAt: occurredAt
      });
    }
  }
  if (log || candidate) {
    await store.persist();
  }
  return Boolean(log || candidate);
}

export function outboundLogForMailMessage(
  store: ReturnType<typeof getStore>,
  teamId: string,
  rfcMessageId: string
): OutboundEmailLog | undefined {
  const target = normalizeMessageIdValue(rfcMessageId);
  if (!target) return undefined;
  const scoped = store.outboundEmailLogs.filter((item) => item.teamId === teamId);
  const own = (item: OutboundEmailLog) => normalizeMessageIdValue(item.messageId);
  const exact = scoped.find((item) => own(item) === target);
  if (exact) return exact;
  return scoped.find((item) => {
    const id = own(item);
    return Boolean(id) && (target.endsWith(`+${id}`) || target.includes(id));
  });
}

export interface MailMessageEngagement {
  logId: string;
  source: string;
  openCount: number;
  clickCount: number;
  firstOpenedAt: string;
  lastOpenedAt: string;
  lastClickedAt: string;
  lastClickedUrl: string;
  repliedAt: string;
  bouncedAt: string;
  entityType: string;
  entityId: string;
}

export function outboundEngagementFor(
  store: ReturnType<typeof getStore>,
  teamId: string,
  rfcMessageId: string
): MailMessageEngagement | null {
  const log = outboundLogForMailMessage(store, teamId, rfcMessageId);
  if (!log) return null;
  return {
    logId: log.id,
    source: log.source || "",
    openCount: log.openCount || 0,
    clickCount: log.clickCount || 0,
    firstOpenedAt: log.firstOpenedAt || "",
    lastOpenedAt: log.lastOpenedAt || "",
    lastClickedAt: log.lastClickedAt || "",
    lastClickedUrl: log.lastClickedUrl || "",
    repliedAt: log.repliedAt || "",
    bouncedAt: log.bouncedAt || "",
    entityType: log.entityType || "",
    entityId: log.entityId || ""
  };
}

export function enrichOutboundLogEntity(store: ReturnType<typeof getStore>, log: OutboundEmailLog): OutboundEmailLog & { entityName?: string } {
  const enriched = { ...log } as OutboundEmailLog & { entityName?: string };
  try {
    if (log.entityType === "prospect_candidate" && log.entityId) {
      const candidate = store.websiteOpportunities.find((item) => item.id === log.entityId);
      if (candidate) enriched.entityName = candidate.company;
    } else if (log.entityType === "lead" && log.entityId) {
      const lead = store.leads.find((item) => item.id === log.entityId);
      if (lead) enriched.entityName = lead.company || lead.contact || lead.id;
    } else if (log.entityType === "customer" && log.entityId) {
      const customer = store.customers.find((item) => item.id === log.entityId);
      if (customer) enriched.entityName = customer.company;
    }
  } catch {
    /* 关联对象缺失时不影响台账返回 */
  }
  return enriched;
}

export function emailTrackingConfigView() {
  const status = emailTrackingStatus();
  return {
    ...status,
    messageIdDomain: messageIdDomain(),
    secretConfigured: (() => {
      try { emailTrackingSecret(); return true; } catch { return false; }
    })()
  };
}

export function assertSenderMailboxPortMatch(port: number, secure: boolean) {
  if (port === 587 && secure) {
    throw Object.assign(new Error("SMTP配置不匹配：端口 587 通常应选择 STARTTLS/普通；如果要使用 SSL/TLS，请把端口改为 465。"), { statusCode: 400 });
  }
  if (port === 465 && !secure) {
    throw Object.assign(new Error("SMTP配置不匹配：端口 465 通常应选择 SSL/TLS；如果要使用 STARTTLS/普通，请把端口改为 587。"), { statusCode: 400 });
  }
}

export const senderMailboxBaseSchema = {
  label: z.string().trim().max(120).default(""),
  email: z.string().trim().email("发件邮箱格式不正确"),
  fromName: z.string().trim().max(120).default(""),
  smtpHost: z.string().trim().min(1, "SMTP服务器不能为空").max(200),
  smtpPort: z.coerce.number().int().min(1).max(65535).default(465),
  smtpSecure: z.coerce.boolean().default(true),
  smtpUser: z.string().trim().min(1, "SMTP账号不能为空").max(200),
  imapHost: z.string().trim().max(200).default(""),
  imapPort: z.coerce.number().int().min(1).max(65535).default(993),
  imapUser: z.string().trim().max(200).default(""),
  imapPassword: z.string().max(400).default(""),
  // 署名尾缀（可选）：update 时不传 = 保留原值，不能给 default("")，否则只改端口就会清空落款。
  signature: z.string().max(2000).optional(),
  // DKIM 签名（可选）：update 时不传 = 保留原值（与私钥/日限额同语义）。
  // 不能给 default("")：PUT 只改日限额时会把 selector/域名清空，留下「有私钥无 selector」的半残配置，
  // 表现就是签名静默失效。
  dkimDomain: z.string().trim().max(180).optional(),
  dkimSelector: z.string().trim().max(63).optional(),
  dkimPrivateKey: z.string().max(12000).optional(),
  dailyLimit: z.coerce.number().int().min(1).max(500).optional(),
  enabled: z.coerce.boolean().default(true)
};

export function mailCenterAddressOf(value: string) {
  const match = String(value || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : "";
}

export function mailCenterVisibleOwner(req: Request, ownerId: string, teamId: string) {
  const user = req.user;
  return !!user && canSeeOwner(user, ownerId, teamId);
}

export function mailCenterEntity(req: Request, entityType: string, entityId: string) {
  const store = getStore();
  if (entityType === "customer") {
    return store.customers.find((item) => item.id === entityId) || null;
  }
  if (entityType === "lead") {
    return store.leads.find((item) => item.id === entityId) || null;
  }
  return null;
}

export function developmentEmailMarket(value: string) {
  return developmentEmailMarketName(value);
}

export type DevelopmentEmailScenario = "first_touch" | "daily_contact" | "holiday_greeting" | "new_product" | "custom_goal";

export function developmentEmailBaseTemplate(input: {
  scenario: DevelopmentEmailScenario;
  recipientCompany: string;
  recipientName: string;
  senderName: string;
  senderCompany: string;
  productSummary: string;
  outreachContext: string;
  outreachMarket: string;
  signature: string;
  websiteLine: string;
}) {
  const greeting = `Dear ${input.recipientName},`;
  const senderLine = `I am ${input.senderName} from ${input.senderCompany}. We specialize in ${input.productSummary}.`;
  const close = `${input.signature}${input.websiteLine}`;
  switch (input.scenario) {
    case "daily_contact":
      return {
        subject: `Following up with ${input.recipientCompany}`,
        content: [greeting, "", `I wanted to follow up with ${input.recipientCompany} regarding ${input.outreachContext}.`, "", `Please let me know if there is any product information or sourcing detail I can provide for your plans in ${input.outreachMarket}.`, "", close].join("\n")
      };
    case "holiday_greeting":
      return {
        subject: `Warm greetings from ${input.senderCompany}`,
        content: [greeting, "", `Warm greetings from everyone at ${input.senderCompany}. We hope you and your team are doing well.`, "", `We value the opportunity to stay connected with ${input.recipientCompany} and wish your team continued success.`, "", close].join("\n")
      };
    case "new_product":
      return {
        subject: `Product update from ${input.senderCompany}`,
        content: [greeting, "", senderLine, "", `I would like to share a product update that may be relevant to ${input.recipientCompany}. We can provide further specifications and availability for ${input.productSummary} based on your requirements.`, "", "Would you be interested in receiving the latest product information?", "", close].join("\n")
      };
    case "custom_goal":
      return {
        subject: `A note for ${input.recipientCompany}`,
        content: [greeting, "", senderLine, "", `I am writing to ${input.recipientCompany} regarding ${input.outreachContext}.`, "", "I would welcome the opportunity to discuss how we may support your current priorities.", "", close].join("\n")
      };
    default:
      return {
        subject: `Potential cooperation with ${input.recipientCompany}`,
        content: [greeting, "", senderLine, "", `I am reaching out to ${input.recipientCompany} regarding ${input.outreachContext}. I would like to explore whether our products could support your current sourcing plans in ${input.outreachMarket}.`, "", "Would you be available for a brief conversation this week?", "", close].join("\n")
      };
  }
}

export function developmentEmailJourneyEntityType(entityType: "lead" | "customer" | "prospect"): OutreachJourneyEntityType {
  return entityType === "prospect" ? "prospect_candidate" : entityType;
}
