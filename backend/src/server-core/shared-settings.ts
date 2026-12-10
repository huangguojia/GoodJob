// 团队设置、OCR 服务商、开发信上下文
import { BackgroundResearchEntity } from "./research/background.js";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { type TradeDocumentOcrProviderConfig } from "../trade-document-ocr.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../outreach-journey.js";
import {
  buildStageAwareSequence,
  OUTREACH_SEQUENCE_DEFAULT_STEPS,
  type OutreachWritingRecipient,
  type OutreachWritingResearch,
  type OutreachWritingSender
} from "../outreach-email-sequencer.js";
import type { BackgroundResearchRecord } from "../outreach-journey.js";
import { decryptProviderConfiguration, validateProviderCredentialSecurity } from "../credential-security.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import { type CompanyProfile, type TeamSystemSettings } from "../types.js";

function blankCompanyProfile(teamId: string): CompanyProfile {
  return {
    teamId,
    companyName: "",
    website: "",
    productSummary: "",
    address: "",
    phone: "",
    email: "",
    updatedBy: "",
    updatedAt: ""
  };
}

export function companyProfileForTeam(teamId: string) {
  const explicit = getStore().companyProfiles.find((item) => item.teamId === teamId);
  const base = explicit || blankCompanyProfile(teamId);
  // 公司资料为空时，用本团队「默认抬头」补齐发件身份。
  // 原因：业务员通常已经维护过单证抬头，却不会再去填一份重复的公司资料
  // → 开发信里只能自称 "our company"、官网/地址全缺（实测困扰，信的说服力大打折扣）。
  // 严格只补空缺字段，绝不覆盖已填写的公司资料。
  const letterhead = (getStore().documentLetterheads || [])
    .filter((item) => item.teamId === teamId && item.enabled !== false && Boolean(item.companyName))
    .sort((left, right) => Number(Boolean(right.isDefault)) - Number(Boolean(left.isDefault)))[0];
  if (!letterhead) return base;
  return {
    ...base,
    companyName: base.companyName || letterhead.companyName,
    website: base.website || letterhead.website || "",
    address: base.address || letterhead.address || "",
    phone: base.phone || letterhead.phone || "",
    email: base.email || letterhead.email || ""
  };
}

function defaultTeamSystemSettings(teamId: string): TeamSystemSettings {
  return {
    teamId,
    requireDocumentExcelApproval: false,
    productCategories: [],
    ocrProviderConfigEncrypted: "",
    updatedBy: "",
    updatedAt: ""
  };
}

export function teamSystemSettingsForTeam(teamId: string) {
  const settings = getStore().teamSystemSettings.find((item) => item.teamId === teamId)
    || defaultTeamSystemSettings(teamId);
  settings.productCategories ||= [];
  return settings;
}

export function ocrProviderCredentialContext(teamId: string) {
  return { id: `ocr_team_${teamId}`, providerId: "trade-document-ocr", ownerId: teamId, teamId };
}

function defaultTradeDocumentOcrProvider(): TradeDocumentOcrProviderConfig {
  return { provider: "none", enabled: false, apiKey: "", secretKey: "", model: "", baseUrl: "" };
}

export function tradeDocumentOcrProviderForTeam(teamId: string) {
  const settings = teamSystemSettingsForTeam(teamId);
  if (!settings.ocrProviderConfigEncrypted) return defaultTradeDocumentOcrProvider();
  try {
    const decrypted = decryptProviderConfiguration(ocrProviderCredentialContext(teamId), settings.ocrProviderConfigEncrypted);
    const value = JSON.parse(decrypted.apiKey) as Partial<TradeDocumentOcrProviderConfig>;
    const provider = value.provider === "baidu" || value.provider === "siliconflow" ? value.provider : "none";
    return {
      provider,
      enabled: Boolean(value.enabled) && provider !== "none",
      apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
      secretKey: typeof value.secretKey === "string" ? value.secretKey : "",
      model: typeof value.model === "string" ? value.model : "",
      baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : ""
    } satisfies TradeDocumentOcrProviderConfig;
  } catch {
    return defaultTradeDocumentOcrProvider();
  }
}

export function developmentEmailEntity(user: SessionUser, entityType: BackgroundResearchEntity, entityId: string) {
  const store = getStore();
  if (entityType === "lead") {
    const lead = store.leads.find((item) => item.id === entityId && canSeeOwner(user, item.ownerId, item.teamId));
    if (!lead) return null;
    return {
      entityType,
      lead,
      customer: undefined,
      prospect: undefined,
      company: lead.company,
      companyFullName: lead.company,
      contactName: lead.contact || "there",
      email: lead.email || "",
      country: lead.country || "",
      context: lead.remark || `${lead.intent || ""} intent · ${lead.source || "CRM lead"}`
    };
  }
  if (entityType === "prospect") {
    const candidate = store.websiteOpportunities.find((item) => item.id === entityId && canSeeOwner(user, item.ownerId, item.teamId));
    if (!candidate) return null;
    const extractedEmails = (candidate.extractedContacts || []).flatMap((item) => item.emails || []).join(" ");
    const email = `${candidate.contactInfo} ${candidate.contact} ${extractedEmails}`
      .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
    return {
      entityType,
      lead: undefined,
      customer: undefined,
      prospect: candidate,
      company: candidate.company,
      companyFullName: candidate.company,
      contactName: candidate.contact || "there",
      email,
      country: candidate.country || "",
      context: candidate.business || candidate.description.slice(0, 200) || "product sourcing prospect"
    };
  }
  const customer = store.customers.find((item) => item.id === entityId && canSeeOwner(user, item.ownerId, item.teamId));
  if (!customer) return null;
  // 客户记录有独立的 email 列，且实测 17/17 有邮箱的客户其 contact 文本里并不含邮箱。
  // 只从文本正则抓 → 这些客户在开发信工作区会全部显示"缺收件邮箱"、发不出去（踩过）。
  const contactTextEmail = `${customer.documentContact || ""} ${customer.contact || ""}`.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
  const emailColumn = (customer.email || "").trim();
  const email = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(emailColumn) ? emailColumn : contactTextEmail;
  const deals = store.deals.filter((deal) => deal.customerId === customer.id);
  return {
    entityType,
    lead: undefined,
    customer,
    prospect: undefined,
    company: customer.company,
    contactName: customer.contact || "there",
    email,
    country: customer.country || "",
    context: deals[0]?.product || customer.defaultIncoterm || "existing business relationship"
  };
}

export function developmentEmailReadiness(user: ReturnType<typeof getStore>["users"][number], profile: CompanyProfile) {
  const personalMissing = [
    !user.outboundEmail ? "发件邮箱" : "",
    !user.emailSenderName ? "发件人名称" : "",
    !user.emailSignature ? "邮件签名" : "",
    !user.smtpHost ? "SMTP服务器" : "",
    !user.smtpUser ? "SMTP账号" : "",
    !user.smtpPassword ? "SMTP授权码" : ""
  ].filter(Boolean);
  const companyMissing = [
    !profile.companyName ? "公司名称" : "",
    !profile.productSummary ? "主营产品" : "",
    !profile.website ? "公司官网" : ""
  ].filter(Boolean);
  return {
    personalReady: personalMissing.length === 0,
    companyReady: companyMissing.length === 0,
    personalMissing,
    companyMissing
  };
}

export function developmentEmailEnglishContext(value: string) {
  const text = value.trim();
  return text && !/[\u3400-\u9fff]/u.test(text)
    ? text
    : "your sourcing and product development needs";
}

export async function latestBackgroundResearch(
  user: SessionUser,
  entityType: "lead" | "customer" | "prospect",
  entityId: string
): Promise<BackgroundResearchRecord | null> {
  const repository = getBackgroundResearchRepository();
  if (!repository) return null;
  try {
    const records = await repository.list(user.teamId, entityType, entityId, 1);
    return records[0] || null;
  } catch (error) {
    console.error("background research read failed:", error);
    return null;
  }
}

export function developmentEmailResearchInput(record: BackgroundResearchRecord | null) {
  if (!record) return null;
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(record.payloadJson || "{}") as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const strList = (value: unknown, limit: number) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, limit)
      : [];
  const facts = Array.isArray(payload.facts)
    ? payload.facts.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const raw = item as Record<string, unknown>;
      const label = typeof raw.label === "string" ? raw.label : "";
      const value = typeof raw.value === "string" ? raw.value : "";
      return label || value ? [{ label, value }] : [];
    }).slice(0, 18)
    : [];
  const risks = Array.isArray(payload.risks)
    ? payload.risks.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const raw = item as Record<string, unknown>;
      return [{
        level: typeof raw.level === "string" ? raw.level : "",
        title: typeof raw.title === "string" ? raw.title : "",
        detail: typeof raw.detail === "string" ? raw.detail : ""
      }];
    }).slice(0, 4)
    : [];
  return {
    verdict: record.verdict,
    summary: record.summary,
    score: record.score,
    engine: record.engine,
    nextAction: typeof payload.nextAction === "string" ? payload.nextAction : "",
    facts,
    opportunities: strList(payload.opportunities, 4),
    talkTracks: strList(payload.talkTracks, 4),
    risks
  };
}

export function outreachResearchEntityType(entityType: "candidate" | "lead" | "customer"): "lead" | "customer" | "prospect" {
  return entityType === "candidate" ? "prospect" : entityType;
}

export function outreachWritingSenderFor(user: SessionUser): OutreachWritingSender {
  const profile = companyProfileForTeam(user.teamId);
  const name = user.emailSenderName || user.name || "";
  return {
    name,
    company: profile.companyName,
    products: profile.productSummary,
    website: profile.website,
    signature: user.emailSignature?.trim() || `Best regards,\n${name || "Sales team"}`
  };
}

export function outreachLetterEnrichmentEnabled() {
  return process.env.OUTREACH_LETTER_ENRICH !== "false";
}

export function outreachLetterEngineWaitMs() {
  const configured = Number(process.env.OUTREACH_LETTER_ENGINE_WAIT_MS || 120_000);
  if (!Number.isFinite(configured)) return 120_000;
  return Math.max(10_000, Math.min(600_000, Math.floor(configured)));
}

export const OUTREACH_LETTER_MAX_ATTEMPTS = 3;
