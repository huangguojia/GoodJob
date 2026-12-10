// Twilio 配置、商机事件、金额取整、Agent 输入工具
import { getAiConfig } from "./ai-config.js";
import { companyProfileForTeam, developmentEmailEnglishContext, developmentEmailEntity, developmentEmailReadiness } from "./shared-settings.js";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import {
  callAiModel,
  callAiModelResilient,
  callAiModelWithWebSearch,
  extractJsonObject
} from "../ai-model-runtime.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import { twilioManager } from "../whatsapp-service.js";

const twilioAccountSid = process.env.TWILIO_ACCOUNT_SID || "";

const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN || "";

export const twilioWebhookUrl = process.env.TWILIO_WEBHOOK_URL || "";

if (twilioAccountSid && twilioAuthToken) {
  twilioManager.initialize(twilioAccountSid, twilioAuthToken, twilioWebhookUrl);
  console.log("✅ Twilio WhatsApp initialized");
}

export function dealProductSummary(items: Array<{ product: string }>) {
  const names = [...new Set(items.map((item) => item.product.trim()).filter(Boolean))];
  if (names.length <= 2) return names.join("、").slice(0, 200);
  return `${names.slice(0, 2).join("、")} 等 ${names.length} 项`.slice(0, 200);
}

export function createDealEvent(input: Omit<DealEvent, "id" | "createdAt"> & { createdAt?: string }) {
  const store = getStore();
  const event: DealEvent = {
    ...input,
    id: `de_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: input.createdAt || new Date().toISOString()
  };
  store.dealEvents.unshift(event);
  return event;
}

export function roundMoneyValue(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function agentInputText(input: Record<string, unknown>, key: string, fallback = "") {
  const value = input[key];
  return typeof value === "string" ? value.trim() : fallback;
}

export function agentInputList(input: Record<string, unknown>, key: string) {
  const value = input[key];
  const items = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/,|，|、|\n/u)
      : [];
  return [...new Set(items
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean))];
}

export function agentSessionUser(actor: { id: string } & Partial<SessionUser>) {
  const stored = getStore().users.find((item) => item.id === actor.id && item.status === "active");
  if (!stored) throw new Error("Agent 执行账号不存在或已停用");
  const session = publicUser(stored);
  session.iamPermissions = actor.iamPermissions;
  session.iamRoleNames = actor.iamRoleNames;
  session.iamSource = actor.iamSource;
  session.iamDataScope = actor.iamDataScope;
  return { stored, session };
}

export async function buildAgentDevelopmentEmail(actor: { id: string }, input: Record<string, unknown>) {
  const { stored, session } = agentSessionUser(actor);
  const entityTypeInput = agentInputText(input, "entityType");
  const entityType = entityTypeInput === "lead" ? "lead" : entityTypeInput === "prospect" ? "prospect" : "customer";
  const entityId = agentInputText(input, "entityId");
  const entity = developmentEmailEntity(session, entityType, entityId);
  if (!entity) throw new Error("开发信对象不存在或当前账号无权访问");
  const profile = companyProfileForTeam(session.teamId);
  const readiness = developmentEmailReadiness(stored, profile);
  const senderName = stored.emailSenderName || stored.name;
  const signature = stored.emailSignature?.trim() || `Best regards,\n${senderName}`;
  const requestedSubject = agentInputText(input, "subject");
  const requestedBody = agentInputText(input, "body");
  const requestedTo = agentInputText(input, "to");
  let subject = requestedSubject || `Potential cooperation with ${entity.company}`;
  let body = requestedBody || [
    `Dear ${entity.contactName},`,
    "",
    `I am ${senderName} from ${profile.companyName || "our company"}. We specialize in ${profile.productSummary || "products for international buyers"}.`,
    "",
    `I am reaching out to ${entity.company} regarding ${developmentEmailEnglishContext(entity.context)}. Would you be available for a brief conversation this week?`,
    "",
    signature,
    profile.website ? `Website: ${profile.website}` : ""
  ].filter(Boolean).join("\n");
  const config = getAiConfig(session, "emailDraft");
  if (!requestedSubject && !requestedBody && config?.enabled && config.apiKey) {
    try {
      const prompt = [
        "Write one concise B2B cold outreach email in English using only the supplied facts.",
        "Do not invent certifications, customers, prices, capabilities or contact history.",
        "Return JSON only: {\"subject\":\"\",\"body\":\"\"}.",
        JSON.stringify({
          instruction: agentInputText(input, "instruction"),
          tone: agentInputText(input, "tone", "professional"),
          recipient: { company: entity.company, contact: entity.contactName, country: entity.country, context: entity.context },
          sender: { name: senderName, company: profile.companyName, products: profile.productSummary, website: profile.website },
          signature
        })
      ].join("\n");
      const parsed = extractJsonObject(await callAiModel(config, prompt, 12_000)) as Record<string, unknown>;
      if (typeof parsed.subject === "string" && parsed.subject.trim()) subject = parsed.subject.trim().slice(0, 160);
      if (typeof parsed.body === "string" && parsed.body.trim()) body = parsed.body.trim().slice(0, 6_000);
    } catch {
      // 模型不可用时保留基于真实 CRM 数据生成的安全模板。
    }
  }
  return {
    stored,
    session,
    entity,
    readiness,
    draft: {
      entityType,
      entityId,
      recipientCompany: entity.company,
      recipientName: entity.contactName,
      to: requestedTo || entity.email,
      subject,
      body,
      from: stored.outboundEmail || "",
      senderName,
      engine: config?.enabled && config.apiKey ? (config.name || config.model) : "安全模板"
    }
  };
}
