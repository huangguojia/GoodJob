// 批量发信、候选转线索、采购上下文
import { createLeadFromSource } from "./domain-shared.js";
import { persistCandidateChanges } from "./http.js";
import { dispatchOutboundEmail } from "./mail-outbound.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { PROSPECT_LEAD_SOURCE_CHANNEL, ProspectLeadConversionError } from "../prospect-lead-conversion.js";
import { assertCrmOutreachEligible, assertProspectEmailOutreachEligible, ProspectOutreachEligibilityError } from "../prospect-outreach-eligibility.js";
import { migrateProspectFollowUpTodos, recordProspectTouchpoint } from "../prospect-outreach.js";
import { linkProcurementContextToCustomer, linkProcurementContextToLead, recommendationReasonText } from "../procurement-signals.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export async function sendProspectBatchEmail(
  store: ReturnType<typeof getStore>,
  owner: ReturnType<typeof getStore>["users"][number],
  candidate: WebsiteOpportunity,
  recipient: string,
  subject: string,
  body: string,
  requestId: string
) {
  await store.reloadProspectQualificationTeam?.(owner.teamId);
  const eligibility = assertProspectEmailOutreachEligible(store, candidate, recipient, new Date().toISOString());
  const dispatch = await dispatchOutboundEmail(store, owner, {
    requestId,
    entityType: "prospect_candidate",
    entityId: candidate.id,
    to: eligibility.recipient,
    subject,
    body,
    source: "prospect_batch_send"
  });
  const sentAt = dispatch.log.sentAt;
  owner.lastDevelopmentEmailAt = sentAt;
  owner.lastDevelopmentEmailTo = eligibility.recipient;
  owner.lastDevelopmentEmailSubject = subject;
  candidate.lastDevelopmentEmailAt = sentAt;
  candidate.lastDevelopmentEmailTo = eligibility.recipient;
  candidate.lastDevelopmentEmailSubject = subject;
  await recordProspectTouchpoint(store, {
    candidate,
    actorId: owner.id,
    channel: "email",
    direction: "outbound",
    contactValue: eligibility.recipient,
    subject,
    content: body,
    requestId,
    occurredAt: sentAt,
    messageId: dispatch.log.messageId
  });
  await persistCandidateChanges(store, [candidate]);
  return { recipient: eligibility.recipient, sentAt, messageId: dispatch.log.messageId };
}

export async function convertBatchCandidateToLead(
  store: ReturnType<typeof getStore>,
  owner: ReturnType<typeof getStore>["users"][number],
  candidate: WebsiteOpportunity,
  requestIdPrefix: string
) {
  if (candidate.status === "synced" && candidate.leadId) return candidate.leadId;
  const convertedAt = new Date().toISOString();
  const candidateEmail = (candidate.contactInfo || "").match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0]
    || (candidate.extractedContacts || []).flatMap((item) => item.emails || [])[0]
    || candidate.lastDevelopmentEmailTo
    || "";
  const conversion = createLeadFromSource({
    ...owner,
    authVersion: owner.authVersion ?? 1
  } as SessionUser, {
    company: candidate.company,
    contact: candidate.contact,
    country: candidate.country,
    email: candidateEmail,
    phone: "",
    wechat: "",
    source: "智能获客人工确认",
    intent: "中",
    stage: "新线索",
    estimatedAmount: 0,
    nextFollowAt: "",
    remark: [candidate.business, candidate.description].filter(Boolean).join("；"),
    inquiryContent: "",
    sourceType: "outbound",
    sourceChannel: PROSPECT_LEAD_SOURCE_CHANNEL,
    sourceCampaign: (candidate.sourceLabel || "").slice(0, 120),
    externalId: candidate.id,
    sourceUrl: (candidate.website || "").slice(0, 500),
    occurredAt: convertedAt,
    rawPayload: {
      candidateId: candidate.id,
      tenantProspectId: candidate.tenantProspectId || "",
      organizationId: candidate.organizationId || "",
      convertedAt,
      via: requestIdPrefix,
      sourceEvidence: structuredClone(candidate.sourceEvidence || [])
    }
  });
  Object.assign(candidate, {
    status: "synced",
    leadId: conversion.lead.id,
    statusChangedAt: convertedAt,
    excludedReason: ""
  });
  migrateProspectFollowUpTodos(store, candidate, conversion.lead.id);
  await persistCandidateChanges(store, [candidate]);
  return conversion.lead.id;
}

export function batchOwnerFor(batch: ProspectOutreachBatch) {
  const owner = getStore().users.find((item) => item.id === batch.ownerId && item.status === "active");
  if (!owner) throw new Error("批次所属账号不存在或已停用");
  return owner;
}

export function procurementContextForCandidate(candidate: WebsiteOpportunity) {
  const store = getStore();
  const signals = store.procurementSignals
    .filter((item) =>
      item.teamId === candidate.teamId
      && item.ownerId === candidate.ownerId
      && item.prospectCandidateId === candidate.id
    )
    .sort((left, right) => right.observedAt.localeCompare(left.observedAt));
  const recommendations = store.dealRecommendations
    .filter((item) =>
      item.teamId === candidate.teamId
      && item.ownerId === candidate.ownerId
      && item.prospectCandidateId === candidate.id
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((recommendation) => {
      const duplicateIds = new Set(recommendation.duplicateDealIds);
      const duplicateDeals = store.deals
        .filter((deal) =>
          duplicateIds.has(deal.id)
          && deal.teamId === candidate.teamId
          && deal.ownerId === candidate.ownerId
          && !deal.archivedAt
        )
        .map((deal) => ({
          id: deal.id,
          title: deal.title,
          product: deal.product,
          stage: deal.stage,
          amount: deal.amount,
          currency: deal.currency
        }));
      return {
        ...recommendation,
        reasonTexts: recommendationReasonText(recommendation),
        duplicateDeals
      };
    });
  return { signals, recommendations };
}
