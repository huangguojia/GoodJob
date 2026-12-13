// 客户/线索共用逻辑：归属、去重、建线索、健康分级
import { notifyNewLead } from "./notifications.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { isPublicCustomer } from "../customer-public-pool.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import { entityDuplicateKey } from "../entity-duplicates.js";

export function ownedCustomersFor(user: SessionUser, scope: "mine" | "team" = "mine") {
  return getStore().customers.filter((customer) => {
    if (isPublicCustomer(customer)) return false;
    return canSeeOwner(user, customer.ownerId, customer.teamId);
  });
}

export function findWritableCustomer(
  user: SessionUser,
  customerId: string,
  res: Response
) {
  const customer = getStore().customers.find((item) => item.id === customerId);
  if (!customer) {
    res.status(404).json({ message: "客户不存在" });
    return null;
  }
  if (isPublicCustomer(customer)) {
    if (!isPlatformIdentity(user) && customer.teamId === user.teamId) {
      res.status(409).json({ message: "公池客户为只读，请先领取后再操作" });
    } else {
      res.status(404).json({ message: "客户不存在" });
    }
    return null;
  }
  if (!canSeeOwner(user, customer.ownerId, customer.teamId)) {
    res.status(404).json({ message: "客户不存在" });
    return null;
  }
  return customer;
}

const leadSourceTypes = ["outbound", "inbound", "offline", "referral", "import"] as const;

export function findDuplicateLead(store: ReturnType<typeof getStore>, teamId: string, company: string, country: string, excludeId = "") {
  const key = entityDuplicateKey(company, country);
  return store.leads.find((item) =>
    item.id !== excludeId
    && item.teamId === teamId
    && entityDuplicateKey(item.company, item.country) === key
  );
}

export const leadWritableSchema = z.object({
  company: z.string().min(1),
  contact: z.string().optional().default(""),
  country: z.string().optional().default(""),
  email: z.string().optional().default(""),
  phone: z.string().optional().default(""),
  wechat: z.string().optional().default(""),
  source: z.string().optional().default("手动录入"),
  intent: z.enum(["高", "中", "低"]).optional().default("中"),
  stage: z.string().optional().default("新线索"),
  estimatedAmount: z.number().nonnegative().optional().default(0),
  nextFollowAt: z.string().optional().default(""),
  remark: z.string().optional().default(""),
  inquiryContent: z.string().max(20_000).optional().default(""),
  sourceType: z.enum(leadSourceTypes).optional().default("outbound"),
  sourceChannel: z.string().max(80).optional().default("manual"),
  sourceCampaign: z.string().max(120).optional().default(""),
  externalId: z.string().max(180).optional().default(""),
  sourceUrl: z.string().max(500).optional().default("")
});

export type LeadIntake = z.infer<typeof leadWritableSchema> & {
  occurredAt?: string;
  rawPayload?: unknown;
};

export function createLeadFromSource(user: SessionUser, input: LeadIntake) {
  const store = getStore();
  const sourceChannel = input.sourceChannel.trim() || "manual";
  const externalId = input.externalId.trim();
  if (externalId) {
    const priorEvent = store.leadSourceEvents.find((event) =>
      event.ownerId === user.id && event.channel === sourceChannel && event.externalId === externalId
    );
    const priorLead = priorEvent ? store.leads.find((lead) => lead.id === priorEvent.leadId) : undefined;
    if (priorEvent && priorLead) return { lead: priorLead, sourceEvent: priorEvent, duplicate: true };
  }

  const receivedAt = new Date().toISOString();
  const uniquePart = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const lead: Lead = {
    id: `lead_${uniquePart}`,
    company: input.company,
    contact: input.contact,
    country: input.country,
    email: input.email,
    phone: input.phone,
    wechat: input.wechat,
    source: input.source,
    sourceType: input.sourceType,
    sourceChannel,
    sourceCampaign: input.sourceCampaign,
    externalId,
    sourceUrl: input.sourceUrl,
    intent: input.intent,
    stage: input.stage,
    status: "new",
    ownerId: user.id,
    teamId: user.teamId,
    estimatedAmount: input.estimatedAmount,
    nextFollowAt: input.nextFollowAt,
    lastActivityAt: "刚刚",
    remark: input.remark,
    inquiryContent: input.inquiryContent,
    convertedCustomerId: "",
    convertedDealId: "",
    createdAt: receivedAt
  };
  const sourceEvent: LeadSourceEvent = {
    id: `lse_${uniquePart}`,
    leadId: lead.id,
    sourceType: input.sourceType,
    channel: sourceChannel,
    campaign: input.sourceCampaign,
    externalId: externalId || lead.id,
    sourceUrl: input.sourceUrl,
    occurredAt: input.occurredAt || receivedAt,
    receivedAt,
    rawPayload: JSON.stringify(input.rawPayload ?? input),
    ownerId: user.id,
    teamId: user.teamId
  };
  store.leads.unshift(lead);
  store.leadSourceEvents.unshift(sourceEvent);
  store.leadActivities.unshift({
    id: `la_${uniquePart}`,
    leadId: lead.id,
    type: "system",
    content: `线索创建（来源：${lead.source} / ${sourceChannel}）`,
    operatorId: user.id,
    nextFollowAt: lead.nextFollowAt,
    createdAt: receivedAt
  });
  notifyNewLead(lead);
  return { lead, sourceEvent, duplicate: false };
}

const pipelineStageRank: Record<string, number> = { "询盘": 1, "已联系": 2, "已报价": 3, "样品": 4, "谈判": 5, "成交": 6 };

export function customerGradeFromHealth(health: number) {
  if (health >= 85) return "A" as const;
  if (health >= 70) return "B" as const;
  if (health >= 55) return "C" as const;
  return "D" as const;
}

export function customerWithPipeline(customer: Customer, viewer?: SessionUser) {
  const store = getStore();
  const activeDeals = store.deals.filter((deal) => deal.customerId === customer.id && !deal.archivedAt && deal.stage !== "丢单" && deal.stage !== "成交");
  const wonDeals = store.deals.filter((deal) => deal.customerId === customer.id && deal.stage === "成交");
  const activities = store.customerActivities
    .filter((activity) => activity.customerId === customer.id)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const pipelineStage = activeDeals.reduce((best, deal) =>
    (pipelineStageRank[deal.stage] || 0) > (pipelineStageRank[best] || 0) ? deal.stage : best, ""
  );
  const pendingIntelligence = store.customerIntelligenceSuggestions
    .filter((item) =>
      item.teamId === customer.teamId
      && item.ownerId === customer.ownerId
      && item.customerId === customer.id
      && item.status === "pending"
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const response = {
    ...customer,
    whatsappPhone: customer.whatsapp || store.whatsappBindings.find((binding) => binding.customerId === customer.id)?.phoneNumber || "",
    ownerName: store.users.find((user) => user.id === customer.ownerId)?.name || "未分配",
    previousOwnerName: store.users.find((user) => user.id === customer.previousOwnerId)?.name || "",
    releasedByName: store.users.find((user) => user.id === customer.releasedBy)?.name || "",
    activities: activities.map((activity) => ({
      ...activity,
      operatorName: store.users.find((user) => user.id === activity.operatorId)?.name || "未知操作人"
    })),
    lastActivityAt: activities[0]?.createdAt || "",
    grade: customer.grade || customerGradeFromHealth(customer.health),
    hasWonDeal: customer.lifecycleStatus === "won",
    lifecycleStatus: customer.lifecycleStatus || "open",
    wonDealCount: wonDeals.length,
    wonDealAmount: wonDeals.reduce((sum, deal) => sum + deal.amount, 0),
    lastWonAt: customer.wonAt || wonDeals
      .map((deal) => deal.closedAt || deal.stageChangedAt || "")
      .filter(Boolean)
      .sort((left, right) => right.localeCompare(left))[0] || "",
    pipelineStage: pipelineStage || "暂无活跃商机",
    pipelineAmount: activeDeals.reduce((sum, deal) => sum + deal.amount, 0),
    activeDealCount: activeDeals.length,
    pendingIntelligence,
    pendingIntelligenceCount: pendingIntelligence.length
  };
  // 这里的 whatsapp / whatsappPhone 都是**客户自己**的号码（whatsappPhone 只是把 WhatsApp
  // 绑定里的来电号码补进来做兜底），和 email / phone 同级，属于客户资料而不是业务员的个人账号。
  // 因此凡是有权查看这个客户的人（管理员、同团队主管、共享池接手人）都能看到，不做字段裁剪。
  //
  // 历史坑（3.5.7 及以前）：这里曾经 `delete whatsapp / whatsappPhone`，注释把客户号码误当成
  // 「个人账号数据」。后果有两个：一是业务员登记的号码在管理员端整条消失；二是管理员打开编辑弹窗
  // 时输入框是空的，随手保存其它字段就会把业务员登记的号码 PATCH 成空串（写库前是 Object.assign）。
  return response;
}
