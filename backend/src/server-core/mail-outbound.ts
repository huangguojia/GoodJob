// 外发邮件：配置校验、发送、原始报文、日志、域名认证
import { outboundEmailDispatchObserver } from "./permissions.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { createHash, randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { resolveTxt } from "node:dns/promises";
import { archiveMessageToSentFolder } from "../sent-folder-archive.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { buildOutboundMessageId, buildTrackedEmailHtml, buildTrackedHtmlBody, normalizeMessageIdValue, setEmailTrackingRuntimeBaseUrl, validateEmailTrackingSecurity } from "../email-tracking.js";

function validateOutboundEmailConfiguration(user: ReturnType<typeof getStore>["users"][number]) {
  if (!user.outboundEmail || !user.smtpHost || !user.smtpUser || !user.smtpPassword) {
    throw new Error("请先在个人信息页完整配置发件邮箱、SMTP服务器、账号和授权码");
  }
  const smtpPort = Number(user.smtpPort || 465);
  const smtpSecure = user.smtpSecure ?? true;
  if (smtpPort === 587 && smtpSecure) {
    throw new Error("SMTP配置不匹配：端口 587 通常应选择 STARTTLS/普通；如果要使用 SSL/TLS，请把端口改为 465。");
  }
  if (smtpPort === 465 && !smtpSecure) {
    throw new Error("SMTP配置不匹配：端口 465 通常应选择 SSL/TLS；如果要使用 STARTTLS/普通，请把端口改为 587。");
  }
  return { smtpPort, smtpSecure };
}

export async function sendOutboundEmail(user: ReturnType<typeof getStore>["users"][number], payload: { to: string; cc?: string; bcc?: string; subject: string; body: string; html?: string; attachments?: Array<{ filename: string; content: Buffer; contentType?: string; cid?: string }>; messageId?: string; inReplyTo?: string; references?: string; appendOptOut?: boolean; htmlAlways?: boolean }) {
  outboundEmailDispatchObserver?.({
    userId: user.id,
    to: payload.to,
    subject: payload.subject
  });
  const { smtpPort, smtpSecure } = validateOutboundEmailConfiguration(user);
  const streamTransport = ["test", "e2e"].includes(process.env.NODE_ENV || "");
  const transport = streamTransport
    ? nodemailer.createTransport({ streamTransport: true, newline: "unix", buffer: true })
    : nodemailer.createTransport({
      host: user.smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: {
        user: user.smtpUser,
        pass: user.smtpPassword
      }
    });
  const messageId = payload.messageId || buildOutboundMessageId();
  // 退订提示是「营销群发」的合规尾缀；邮件中心手工写信走 appendOptOut:false，别给客户添堵。
  const appendOptOut = payload.appendOptOut !== false && process.env.OUTBOUND_EMAIL_APPEND_OPTOUT !== "false";
  const optOutBody = appendOptOut
    ? `${payload.body.trim()}\n\nIf you prefer not to receive further emails, reply with "unsubscribe".`
    : payload.body;
  // htmlAlways（邮件中心手工写信）：没开追踪也要带 HTML 版式，所见即所得；
  // 群发管线维持原样（开了追踪才有 HTML），避免影响投递习惯。
  // 富文本正文（payload.html）走 buildTrackedHtmlBody：同样的链接改写 + 像素 + 版式包装。
  const tracked = payload.html
    ? buildTrackedHtmlBody(payload.html, messageId, { trackingOptional: payload.htmlAlways === true })
    : buildTrackedEmailHtml(optOutBody, messageId, { trackingOptional: payload.htmlAlways === true });
  const mailOptions = {
    messageId,
    from: `"${user.emailSenderName || user.name}" <${user.outboundEmail}>`,
    replyTo: user.outboundEmail,
    to: payload.to,
    ...(payload.cc ? { cc: payload.cc } : {}),
    ...(payload.bcc ? { bcc: payload.bcc } : {}),
    subject: payload.subject,
    text: optOutBody,
    // 会话线程头：回复/转发时带上，邮件客户端才能把这封信归进原会话
    ...(payload.inReplyTo ? { inReplyTo: payload.inReplyTo } : {}),
    ...(payload.references ? { references: payload.references } : {}),
    ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    headers: {
      "List-Unsubscribe": `<mailto:${user.outboundEmail}?subject=unsubscribe>`
    },
    // DKIM 签名（可选）：在编译阶段由 nodemailer 生成 DKIM-Signature 头，
    // streamTransport 编译出的原文与最终投递的 raw 逐字节一致，签名随之生效。
    ...(user.dkimDomain && user.dkimSelector && user.dkimPrivateKey ? {
      dkim: {
        domainName: user.dkimDomain,
        keySelector: user.dkimSelector,
        privateKey: user.dkimPrivateKey
      }
    } : {}),
    ...(tracked ? { html: tracked.html } : {})
  };
  /**
   * 自己编译原始 MIME 再投递，有两个原因：
   * 1) 归档到「已发送」需要**完整原文**，而 SMTP 模式下发完就取不到了；
   * 2) 保证「投出去的」与「留在已发送里的」是逐字节同一封。
   * （用内存流 transport 编译：这是 nodemailer 的公开 API，不必去碰它的内部子路径。）
   */
  const raw = streamTransport
    ? null
    : await compileOutboundRawMessage(mailOptions);
  const info = raw
    ? await transport.sendMail({
      envelope: { from: user.outboundEmail, to: [payload.to, payload.cc, payload.bcc].filter(Boolean).join(",") },
      raw
    })
    : await transport.sendMail(mailOptions);
  /**
   * 把副本写进发件账号的「已发送」。
   * 腾讯企业邮等在网页端未勾选「保存已发送至服务器」时，SMTP 投递的邮件不会出现在
   * 用户邮箱的「已发送」里（用户会以为信没发出去）。这里由 CRM 补上这一步。
   * best-effort：失败只记一行日志，**绝不改变「信已发出」这个既成事实**。
   */
  if (raw) {
    const archive = await archiveMessageToSentFolder(user, raw, { date: new Date() });
    if (!archive.ok && !archive.skipped) {
      console.warn(`[outbound-email] 归档到已发送失败（不影响本次发送）：${archive.error || "未知原因"}`);
    }
  }
  // 必须回我们自己写进邮件头的 messageId：raw 模式下 nodemailer 会按 transport 名另造一个
  // info.messageId（如 <xxx@local.test>），与追踪像素里的 token 不是同一个 → 打开事件匹配不到台账。
  return { ...info, messageId };
}

async function compileOutboundRawMessage(mailOptions: nodemailer.SendMailOptions) {
  const compiler = nodemailer.createTransport({ streamTransport: true, newline: "unix", buffer: true });
  const compiled = await compiler.sendMail(mailOptions);
  if (!Buffer.isBuffer(compiled.message)) throw new Error("编译邮件原文失败");
  return compiled.message;
}

export function recordOutboundEmailLog(
  store: ReturnType<typeof getStore>,
  input: {
    messageId: unknown;
    teamId: string;
    ownerId: string;
    entityType: OutboundEmailLog["entityType"];
    entityId: string;
    to: string;
    subject: string;
    source: string;
    sequenceId?: string;
    executionId?: string;
    requestId?: string;
    payloadHash?: string;
    dispatchStatus?: OutboundEmailLog["dispatchStatus"];
    dispatchError?: string;
    senderEmail?: string;
    sentAt: string;
  }
) {
  const messageId = normalizeMessageIdValue(String(input.messageId || ""));
  if (!messageId) return undefined;
  const existing = store.outboundEmailLogs.find((item) => item.messageId === messageId);
  if (existing) return existing;
  const log: OutboundEmailLog = {
    id: `oel_${randomUUID()}`,
    teamId: input.teamId,
    ownerId: input.ownerId,
    messageId,
    entityType: input.entityType,
    entityId: input.entityId || "",
    to: input.to || "",
    subject: input.subject || "",
    source: input.source || "",
    sequenceId: input.sequenceId || undefined,
    executionId: input.executionId || undefined,
    requestId: input.requestId || undefined,
    payloadHash: input.payloadHash || undefined,
    dispatchStatus: input.dispatchStatus || "sent",
    dispatchError: input.dispatchError || "",
    senderEmail: input.senderEmail || "",
    sentAt: input.sentAt,
    openCount: 0,
    clickCount: 0,
    createdAt: new Date().toISOString()
  };
  store.outboundEmailLogs.unshift(log);
  if (store.outboundEmailLogs.length > 20000) {
    store.outboundEmailLogs.length = 20000;
  }
  return log;
}

function positiveEnvironmentNumber(name: string, fallback: number) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export async function emailDomainAuthentication(user: ReturnType<typeof getStore>["users"][number]) {
  const domain = (user.outboundEmail || "").trim().toLowerCase().split("@")[1] || "";
  if (!domain) throw new Error("请先填写有效的发件邮箱");
  const txt = async (name: string) => {
    try {
      return (await resolveTxt(name)).map((parts) => parts.join(""));
    } catch {
      return [] as string[];
    }
  };
  const configuredSelectors = (process.env.EMAIL_DKIM_SELECTORS || "")
    .split(",").map((item) => item.trim()).filter(Boolean);
  const selectors = configuredSelectors.length
    ? configuredSelectors
    : ["default", "selector1", "selector2", "google", "s1", "mail"];
  const [rootRecords, dmarcRecords, ...dkimRecords] = await Promise.all([
    txt(domain),
    txt(`_dmarc.${domain}`),
    ...selectors.map((selector) => txt(`${selector}._domainkey.${domain}`))
  ]);
  const spfRecord = rootRecords.find((record) => /^v=spf1\b/i.test(record)) || "";
  const dmarcRecord = dmarcRecords.find((record) => /^v=dmarc1\b/i.test(record)) || "";
  const dkimIndex = dkimRecords.findIndex((records) =>
    records.some((record) => /^v=dkim1\b/i.test(record) || /\bp=/i.test(record))
  );
  return {
    domain,
    ready: Boolean(spfRecord && dmarcRecord && dkimIndex >= 0),
    spf: { ok: Boolean(spfRecord), record: spfRecord },
    dmarc: { ok: Boolean(dmarcRecord), record: dmarcRecord },
    dkim: {
      ok: dkimIndex >= 0,
      selector: dkimIndex >= 0 ? selectors[dkimIndex] : "",
      checkedSelectors: selectors,
      definitive: configuredSelectors.length > 0
    }
  };
}

function assertOutboundEmailRiskPolicy(
  store: ReturnType<typeof getStore>,
  user: ReturnType<typeof getStore>["users"][number],
  recipient: string
) {
  const now = Date.now();
  const sentLogs = store.outboundEmailLogs.filter((item) =>
    item.ownerId === user.id
    && (item.dispatchStatus || "sent") === "sent"
  );
  const dailyLimit = positiveEnvironmentNumber(
    "OUTBOUND_EMAIL_DAILY_LIMIT",
    ["test", "e2e"].includes(process.env.NODE_ENV || "") ? 10_000 : 50
  );
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  if (sentLogs.filter((item) => new Date(item.sentAt).getTime() >= dayStart.getTime()).length >= dailyLimit) {
    throw new Error(`发信保护：今天已达到每邮箱 ${dailyLimit} 封上限`);
  }
  const domain = recipient.trim().toLowerCase().split("@")[1] || "";
  const domainWindowMinutes = positiveEnvironmentNumber("OUTBOUND_EMAIL_DOMAIN_WINDOW_MINUTES", 10);
  const domainLimit = positiveEnvironmentNumber("OUTBOUND_EMAIL_DOMAIN_WINDOW_LIMIT", 5);
  const domainSince = now - domainWindowMinutes * 60_000;
  const domainCount = sentLogs.filter((item) =>
    item.to.toLowerCase().endsWith(`@${domain}`)
    && new Date(item.sentAt).getTime() >= domainSince
  ).length;
  if (domain && domainCount >= domainLimit) {
    throw new Error(`发信保护：同一收件域名 ${domainWindowMinutes} 分钟内最多发送 ${domainLimit} 封`);
  }
  const bounceWindowDays = positiveEnvironmentNumber("OUTBOUND_EMAIL_BOUNCE_WINDOW_DAYS", 7);
  const recent = sentLogs.filter((item) => new Date(item.sentAt).getTime() >= now - bounceWindowDays * 86_400_000);
  const minSample = positiveEnvironmentNumber("OUTBOUND_EMAIL_BOUNCE_MIN_SAMPLE", 20);
  const maxBouncePercent = positiveEnvironmentNumber("OUTBOUND_EMAIL_MAX_BOUNCE_PERCENT", 10);
  if (recent.length >= minSample) {
    const bouncePercent = recent.filter((item) => item.bouncedAt).length * 100 / recent.length;
    if (bouncePercent >= maxBouncePercent) {
      throw new Error(`发信保护：近 ${bounceWindowDays} 天退信率 ${bouncePercent.toFixed(1)}%，已暂停外发`);
    }
  }
}

class OutboundEmailDispatchError extends Error {
  constructor(message: string, readonly errorCode: string, readonly statusCode = 409) {
    super(message);
  }
}

export async function dispatchOutboundEmail(
  store: ReturnType<typeof getStore>,
  user: ReturnType<typeof getStore>["users"][number],
  input: {
    requestId: string;
    entityType: OutboundEmailLog["entityType"];
    entityId: string;
    to: string;
    subject: string;
    body: string;
    source: string;
    sequenceId?: string;
    executionId?: string;
    messageId?: string;
  }
) {
  validateOutboundEmailConfiguration(user);
  const requestId = input.requestId.trim();
  if (!requestId) throw new OutboundEmailDispatchError("缺少发信请求编号", "OUTBOUND_EMAIL_REQUEST_ID_REQUIRED", 400);
  const payloadHash = createHash("sha256").update(JSON.stringify({
    entityType: input.entityType,
    entityId: input.entityId,
    to: input.to.trim().toLowerCase(),
    subject: input.subject,
    body: input.body
  })).digest("hex");
  const existing = store.outboundEmailLogs.find((item) =>
    item.ownerId === user.id && item.requestId === requestId
  );
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new OutboundEmailDispatchError("该 requestId 已用于不同邮件内容", "OUTBOUND_EMAIL_IDEMPOTENCY_CONFLICT");
    }
    if ((existing.dispatchStatus || "sent") === "sent") {
      return { log: existing, replayed: true };
    }
    throw new OutboundEmailDispatchError(
      "上一请求的 SMTP 结果尚不能安全确认，系统已阻止重复发送；请先到已发送邮箱核对",
      "OUTBOUND_EMAIL_DISPATCH_UNCERTAIN"
    );
  }
  if (process.env.OUTBOUND_EMAIL_REQUIRE_DNS_AUTH === "true"
    && !["test", "e2e"].includes(process.env.NODE_ENV || "")) {
    const authentication = await emailDomainAuthentication(user);
    if (!authentication.spf.ok || !authentication.dmarc.ok
      || (authentication.dkim.definitive && !authentication.dkim.ok)) {
      throw new Error("发信保护：发件域名未通过 SPF、DMARC 或已配置 DKIM selector 检查");
    }
  }
  assertOutboundEmailRiskPolicy(store, user, input.to);
  const createdAt = new Date().toISOString();
  const log = recordOutboundEmailLog(store, {
    messageId: input.messageId || buildOutboundMessageId(),
    teamId: user.teamId,
    ownerId: user.id,
    entityType: input.entityType,
    entityId: input.entityId,
    to: input.to,
    subject: input.subject,
    source: input.source,
    sequenceId: input.sequenceId,
    executionId: input.executionId,
    requestId,
    payloadHash,
    dispatchStatus: "pending",
    senderEmail: user.outboundEmail || "",
    sentAt: createdAt
  })!;
  await store.persist();
  try {
    await sendOutboundEmail(user, {
      to: input.to,
      subject: input.subject,
      body: input.body,
      messageId: `<${log.messageId}>`
    });
    log.dispatchStatus = "sent";
    log.dispatchError = "";
    log.sentAt = new Date().toISOString();
    await store.persist();
    return { log, replayed: false };
  } catch (error) {
    log.dispatchStatus = "uncertain";
    log.dispatchError = outboundEmailError(error, user).slice(0, 1000);
    await store.persist().catch(() => undefined);
    throw error;
  }
}

export function outboundEmailError(error: unknown, user: ReturnType<typeof getStore>["users"][number]) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (message.startsWith("请先") || message.startsWith("SMTP配置不匹配") || message.startsWith("发信保护")) return message;
  const code = typeof error === "object" && error && "code" in error ? String((error as { code?: unknown }).code || "") : "";
  const response = typeof error === "object" && error && "response" in error ? String((error as { response?: unknown }).response || "") : "";
  const raw = `${message} ${response}`.trim();
  const lower = raw.toLowerCase();
  if (code === "EAUTH" || raw.includes("535") || lower.includes("invalid login") || lower.includes("authentication")) {
    return "SMTP认证失败：请确认 SMTP账号 是完整邮箱，授权码不是网页登录密码，并且邮箱后台已开启 SMTP 服务。QQ邮箱请使用“授权码/客户端专用密码”。";
  }
  if (code === "ESOCKET" || code === "ECONNECTION" || code === "ETIMEDOUT" || lower.includes("wrong version number") || lower.includes("ssl")) {
    return `SMTP连接失败：请检查服务器、端口和加密方式。当前配置为 ${user.smtpHost}:${user.smtpPort || 465}，${user.smtpSecure ?? true ? "SSL/TLS" : "STARTTLS/普通"}。`;
  }
  if (raw.includes("550") || lower.includes("sender")) {
    return "SMTP发件人被拒绝：请确认发件邮箱、SMTP账号属于同一个邮箱账号，且服务商允许该账号外发。";
  }
  return `邮件发送失败：${message || "SMTP服务未返回明确原因"}`;
}

export function sendOutboundEmailFailure(
  res: Response,
  error: unknown,
  user: ReturnType<typeof getStore>["users"][number]
) {
  if (error instanceof OutboundEmailDispatchError) {
    res.status(error.statusCode).json({ message: error.message, errorCode: error.errorCode });
    return;
  }
  res.status(400).json({ message: outboundEmailError(error, user) });
}
