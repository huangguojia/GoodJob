// AI 配置、网站线索接入安全校验
import {
  extractWebsitePublicContactsWithAi,
  type WebsiteContactAiExtractor
} from "../website-contact-ai.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { validateWebsiteLeadIngressSettings } from "../website-lead-ingress-settings.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export function currentMinuteText() {
  return localMinuteText(new Date());
}

export function localMinuteText(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

type AiUseCase = "leadFinder" | "websiteParse" | "scoring" | "emailDraft" | "exam";

export function getAiConfigs(user: SessionUser) {
  return getStore().aiModelConfigs
    .filter((item) => item.ownerId === user.id)
    .sort((left, right) => Number(right.enabled) - Number(left.enabled) || new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime());
}

export function configSupportsUseCase(config: AiModelConfig, useCase?: AiUseCase) {
  if (!useCase) return true;
  const map: Record<AiUseCase, keyof AiModelConfig> = {
    leadFinder: "useLeadFinder",
    websiteParse: "useWebsiteParse",
    scoring: "useScoring",
    emailDraft: "useEmailDraft",
    exam: "useExam"
  };
  return Boolean(config[map[useCase]]);
}

export function getAiConfig(user: SessionUser, useCase?: AiUseCase) {
  const configs = getAiConfigs(user);
  return configs.find((item) => item.enabled && item.apiKey && configSupportsUseCase(item, useCase))
    || configs.find((item) => configSupportsUseCase(item, useCase))
    || configs[0]
    || null;
}

export function websiteContactAiExtractor(user: SessionUser): WebsiteContactAiExtractor | undefined {
  const config = getAiConfig(user, "websiteParse");
  if (!config?.enabled || !config.apiKey || !config.baseUrl || !config.model) return undefined;
  return (input) => extractWebsitePublicContactsWithAi(config, input);
}

export function normalizeWebsite(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function validateWebsiteLeadIngressSecurity() {
  validateWebsiteLeadIngressSettings(process.env.NODE_ENV === "production");
}
