// AI 配置、网站线索接入安全校验
import {
  extractWebsitePublicContactsWithAi,
  type WebsiteContactAiExtractor
} from "../website-contact-ai.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { computeOverrideFor, configSatisfiesNeeds, currentComputeNeeds, preferredComputeId } from "../ai-compute.js";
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
  // 这个请求对算力的硬性能力要求（识图 / 联网 / 工具调用）；后台任务没有请求上下文 → 空
  const needs = currentComputeNeeds();
  // 1. 本次请求里用户在弹窗点选的算力（不满足能力要求就跳过）
  const picked = computeOverrideFor(user.id);
  if (picked && configSatisfiesNeeds(picked, needs)) return picked;
  const configs = getAiConfigs(user);
  // 2. 算力中心里设的首选算力（仍要求勾了该用途，且满足本次请求的能力要求）
  const preferredId = preferredComputeId(user.id);
  const preferred = preferredId
    ? configs.find((item) => item.id === preferredId && item.enabled && item.apiKey && configSupportsUseCase(item, useCase) && configSatisfiesNeeds(item, needs))
    : undefined;
  if (preferred) return preferred;
  // 3. 原规则：先挑能力满足的，都没有就退回只按用途挑（宁可返回一条能解释失败的配置，也不要静默空转）
  return configs.find((item) => item.enabled && item.apiKey && configSupportsUseCase(item, useCase) && configSatisfiesNeeds(item, needs))
    || configs.find((item) => item.enabled && item.apiKey && configSupportsUseCase(item, useCase))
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
  // 桌面单机版没有公网入口：网站线索接入是可选功能，不作为启动前置条件
  const desktopSingle = process.env.GOODJOB_DESKTOP === "1" && process.env.GOODJOB_EDITION === "desktop-single";
  validateWebsiteLeadIngressSettings(process.env.NODE_ENV === "production" && !desktopSingle);
}
