// 外呼批次小结与扫描器
import { sendOutboundEmail } from "./mail-outbound.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../outreach-journey.js";
import { getSenderMailboxRepository, pickSenderMailbox, senderMailboxOverrides } from "../sender-mailbox.js";
import { emitCrmEvent } from "../crm-events.js";
import {
  buildOutreachSummaryEmail,
  collectOutreachSummaryGroups,
  readOutreachSummarySettings,
  readOutreachSummaryState,
  renderOutreachSummaryWorkbook,
  summaryFileName,
  writeOutreachSummaryState,
  type OutreachSummaryDelivery,
  type SummaryEntityDetail
} from "../outreach-send-summary.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { getStore, setStore, type CrmStore } from "../store.js";

let outreachSummarySweeping = false;

let outreachSummarySweeperTimer: NodeJS.Timeout | null = null;

const outreachSummaryRetryAt = new Map<string, number>();

const outreachSummaryDoneIds = new Set<string>();

export interface OutreachSummaryRunResult {
  batchId: string;
  deliveries: OutreachSummaryDelivery[];
  groups: Array<{ senderEmail: string; customers: number; letters: number }>;
  /** 本次真正发出去的数量（0 = 这批早就发过了） */
  sentNow: number;
  message: string;
}

function summaryEntityDetailOf(
  store: ReturnType<typeof getStore>,
  kind: "candidate" | "lead" | "customer",
  entityId: string
): SummaryEntityDetail | null {
  if (kind === "lead") {
    const lead = store.leads.find((row) => row.id === entityId && !row.deletedAt);
    if (!lead) return null;
    return {
      company: lead.company,
      country: lead.country,
      website: lead.sourceUrl || "",
      business: lead.intent || lead.remark || "",
      contact: lead.contact,
      contactInfo: [lead.email, lead.phone, lead.wechat].filter(Boolean).join(" / "),
      description: lead.inquiryContent || lead.remark || "",
      source: lead.sourceChannel || lead.source || ""
    };
  }
  if (kind === "customer") {
    const customer = store.customers.find((row) => row.id === entityId);
    if (!customer) return null;
    return {
      company: customer.companyFullName || customer.company,
      country: customer.country,
      website: "",
      business: customer.stage || "",
      contact: customer.contact || customer.documentContact || "",
      contactInfo: [customer.phone, customer.whatsapp, customer.wechat].filter(Boolean).join(" / "),
      description: customer.otherNotes || "",
      source: customer.source || ""
    };
  }
  const candidate = store.websiteOpportunities.find((row) => row.id === entityId);
  if (!candidate) return null;
  return {
    company: candidate.company,
    country: candidate.country,
    website: candidate.website,
    business: candidate.business,
    contact: candidate.contact,
    contactInfo: candidate.contactInfo,
    description: candidate.description,
    source: candidate.sourceLabel || candidate.source || ""
  };
}

async function loadSummaryResearchPayload(teamId: string, kind: "candidate" | "lead" | "customer", entityId: string) {
  const repository = getBackgroundResearchRepository();
  if (!repository) return null;
  const entityTypes = kind === "candidate" ? ["prospect", "prospect_candidate"] : [kind];
  for (const entityType of entityTypes) {
    try {
      const rows = await repository.list(teamId, entityType, entityId, 1);
      const record = rows[0];
      if (!record) continue;
      try {
        return JSON.parse(record.payloadJson || "{}") as unknown;
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function sendOutreachSummaryForBatch(
  batch: ProspectOutreachBatch,
  options: { force?: boolean; onlyEmail?: string; teamLogs?: OutboundEmailLog[] } = {}
): Promise<OutreachSummaryRunResult> {
  const store = getStore();
  if (!options.force) {
    const settings = await readOutreachSummarySettings(batch.teamId);
    if (!settings.autoSend) {
      return { batchId: batch.id, deliveries: [], groups: [], sentNow: 0, message: "团队已关闭自动发送总结" };
    }
  }
  const owner = store.users.find((row) => row.id === batch.ownerId && row.teamId === batch.teamId);
  if (!owner) {
    return { batchId: batch.id, deliveries: [], groups: [], sentNow: 0, message: "批次负责人不存在，无法生成总结" };
  }
  const mailboxRepository = getSenderMailboxRepository();
  const mailboxes = mailboxRepository
    ? await mailboxRepository.list(owner.id, owner.teamId).catch(() => [])
    : [];
  const mailboxByEmail = new Map(mailboxes.map((row) => [row.email.trim().toLowerCase(), row]));

  const groups = await collectOutreachSummaryGroups({
    batch,
    logs: options.teamLogs ?? store.outboundEmailLogs.filter((log) => log.teamId === batch.teamId),
    primarySenderEmail: owner.outboundEmail || owner.email,
    ownerName: owner.name,
    mailboxLabelFor: (email) => mailboxByEmail.get(email.trim().toLowerCase())?.label || "",
    loadEntity: async (kind, entityId) => summaryEntityDetailOf(store, kind, entityId),
    loadResearch: async (kind, entityId) => loadSummaryResearchPayload(batch.teamId, kind, entityId)
  });
  if (!groups.length) {
    return { batchId: batch.id, deliveries: [], groups: [], sentNow: 0, message: "这批还没有成功发出的邮件，没有可总结的内容" };
  }

  const state = await readOutreachSummaryState(batch.teamId, batch.id);
  const deliveries = [...state.deliveries];
  const results: Array<{ senderEmail: string; customers: number; letters: number }> = [];
  let sentNow = 0;

  for (const group of groups) {
    const emailKey = group.senderEmail.trim().toLowerCase();
    if (options.onlyEmail && emailKey !== options.onlyEmail.trim().toLowerCase()) continue;
    const previousIndex = deliveries.findIndex((row) => row.senderEmail.trim().toLowerCase() === emailKey);
    const previous = previousIndex >= 0 ? deliveries[previousIndex] : undefined;
    if (!options.force && previous) {
      if (previous.status === "sent") {
        results.push({ senderEmail: group.senderEmail, customers: group.totals.customers, letters: group.totals.letters });
        continue;
      }
      if (previous.attempts >= 3) {
        results.push({ senderEmail: group.senderEmail, customers: group.totals.customers, letters: group.totals.letters });
        continue;
      }
    }

    const generatedAt = new Date().toISOString();
    const fileName = summaryFileName(group.senderEmail, batch.id);
    const content = buildOutreachSummaryEmail({ batch, group, ownerName: owner.name, fileName, generatedAt });
    let delivery: OutreachSummaryDelivery;
    try {
      const workbook = renderOutreachSummaryWorkbook({ batch, group, ownerName: owner.name, generatedAt });
      if (workbook.byteLength > 20 * 1024 * 1024) {
        throw new Error(`附件 ${(workbook.byteLength / 1024 / 1024).toFixed(1)}MB，超过单封邮件建议上限，请拆批发送`);
      }
      const mailbox = mailboxByEmail.get(emailKey);
      // 用这台邮箱自己的 SMTP 发给自己：总结落在它自己的收件箱与已发送里，谁发的一目了然
      const sender = mailbox ? { ...owner, ...senderMailboxOverrides(mailbox) } : owner;
      const info = await sendOutboundEmail(sender, {
        to: group.senderEmail,
        subject: content.subject,
        body: content.text,
        html: content.html,
        htmlAlways: true,
        appendOptOut: false,
        attachments: [{
          filename: fileName,
          content: workbook,
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        }]
      });
      sentNow += 1;
      delivery = {
        senderEmail: group.senderEmail,
        status: "sent",
        at: new Date().toISOString(),
        fileName,
        messageId: String(info?.messageId || ""),
        error: "",
        attempts: (previous?.attempts || 0) + 1,
        customers: group.totals.customers,
        letters: group.totals.letters
      };
    } catch (error) {
      delivery = {
        senderEmail: group.senderEmail,
        status: "failed",
        at: new Date().toISOString(),
        fileName,
        messageId: "",
        error: error instanceof Error ? error.message : "总结邮件发送失败",
        attempts: (previous?.attempts || 0) + 1,
        customers: group.totals.customers,
        letters: group.totals.letters
      };
    }
    if (previousIndex >= 0) deliveries[previousIndex] = delivery;
    else deliveries.push(delivery);
    results.push({ senderEmail: group.senderEmail, customers: group.totals.customers, letters: group.totals.letters });
    try {
      await writeOutreachSummaryState(batch.teamId, batch.id, { batchId: batch.id, updatedAt: delivery.at, deliveries });
    } catch (error) {
      console.warn(`[outreach-summary] 保存总结发送状态失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const sent = deliveries.filter((row) => row.status === "sent").length;
  const failed = deliveries.filter((row) => row.status === "failed").length;
  const message = sent || failed
    ? `总结已发给 ${sent} 个发件邮箱${failed ? `，${failed} 个失败` : ""}`
    : "没有需要发送的邮箱";
  return { batchId: batch.id, deliveries, groups: results, sentNow, message };
}

function summaryBatchViewOfPlan(plan: ProspectOutreachPlan): ProspectOutreachBatch {
  return {
    id: plan.id,
    ownerId: plan.ownerId,
    teamId: plan.teamId,
    status: "completed",
    targetType: plan.items[0]?.entityType === "lead" ? "lead" : "candidate",
    policy: plan.policy,
    items: plan.items,
    counts: { total: plan.items.length, frozen: plan.items.length, skipped: 0 },
    frozenPayload: null,
    frozenHash: "",
    approvedBy: plan.ownerId,
    approvedAt: plan.createdAt,
    pauseReason: "",
    nextSendAt: "",
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt
  };
}

export async function sweepOutreachSummaries() {
  if (outreachSummarySweeping) return;
  outreachSummarySweeping = true;
  try {
    const store = getStore();
    const now = Date.now();
    const pending: Array<{ batch: ProspectOutreachBatch; label: string }> = [];
    for (const batch of store.prospectOutreachBatches) {
      if (batch.status !== "completed" || outreachSummaryDoneIds.has(batch.id)) continue;
      if (!batch.items.some((item) => item.steps.some((step) => step.status === "sent"))) {
        outreachSummaryDoneIds.add(batch.id);
        continue;
      }
      if (now < (outreachSummaryRetryAt.get(batch.id) || 0)) continue;
      pending.push({ batch, label: `批次 ${batch.id.slice(-8)}` });
    }
    for (const plan of store.prospectOutreachPlans) {
      if (plan.status !== "completed" || outreachSummaryDoneIds.has(plan.id)) continue;
      if (!plan.items.some((item) => item.steps.some((step) => step.status === "sent"))) {
        outreachSummaryDoneIds.add(plan.id);
        continue;
      }
      if (now < (outreachSummaryRetryAt.get(plan.id) || 0)) continue;
      pending.push({ batch: summaryBatchViewOfPlan(plan), label: `方案「${plan.name || plan.id.slice(-8)}」` });
    }
    if (!pending.length) return;

    // 仅在存在待处理批次时按 teamId 预分组一次日志，避免 N 个批次重复全表扫描 outboundEmailLogs
    const logsByTeam = new Map<string, typeof store.outboundEmailLogs>();
    for (const { batch } of pending) {
      if (!logsByTeam.has(batch.teamId)) {
        logsByTeam.set(batch.teamId, store.outboundEmailLogs.filter((log) => log.teamId === batch.teamId));
      }
    }

    for (const { batch, label } of pending) {
      // 先按 10 分钟节流占位：失败都不会每分钟重算
      outreachSummaryRetryAt.set(batch.id, Date.now() + 10 * 60_000);
      const state = await readOutreachSummaryState(batch.teamId, batch.id);
      const exhausted = state.deliveries.length > 0
        && state.deliveries.every((row) => row.status === "sent" || row.attempts >= 3);
      if (exhausted) {
        outreachSummaryDoneIds.add(batch.id);
        outreachSummaryRetryAt.delete(batch.id);
        continue;
      }
      const result = await sendOutreachSummaryForBatch(batch, { teamLogs: logsByTeam.get(batch.teamId) });
      if (result.deliveries.length > 0 && result.deliveries.every((row) => row.status === "sent" || row.attempts >= 3)) {
        outreachSummaryDoneIds.add(batch.id);
        outreachSummaryRetryAt.delete(batch.id);
      } else if (!result.groups.length && result.message === "这批还没有成功发出的邮件，没有可总结的内容") {
        outreachSummaryDoneIds.add(batch.id);
        outreachSummaryRetryAt.delete(batch.id);
      }
      if (result.deliveries.some((row) => row.status === "sent")) {
        // 推送一条企业微信通知：总结已发到各发件邮箱（失败也一并说清）
        emitCrmEvent({
          type: "outreach.summary",
          teamId: batch.teamId,
          ownerId: batch.ownerId,
          batchId: batch.id,
          batchLabel: label,
          deliveries: result.deliveries.length,
          sentEmails: result.deliveries.filter((row) => row.status === "sent").length,
          failedEmails: result.deliveries.filter((row) => row.status === "failed").length,
          customers: result.deliveries.reduce((sum, row) => sum + row.customers, 0),
          letters: result.deliveries.reduce((sum, row) => sum + row.letters, 0),
          occurredAt: new Date().toISOString()
        });
      }
    }
  } catch (error) {
    console.warn(`[outreach-summary] 扫描失败：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    outreachSummarySweeping = false;
  }
}

export function startOutreachSummarySweeper() {
  if (outreachSummarySweeperTimer) return;
  const intervalMs = Math.max(15_000, Number(process.env.OUTREACH_SUMMARY_POLL_MS || 60_000));
  outreachSummarySweeperTimer = setInterval(() => void sweepOutreachSummaries(), intervalMs);
  outreachSummarySweeperTimer.unref?.();
  setTimeout(() => void sweepOutreachSummaries(), 20_000).unref?.();
}
