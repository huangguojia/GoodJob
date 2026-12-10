/**
 * 内测计划配置（app_settings: `beta.program`，值是 JSON 字符串）。
 *
 * 表是 KV 字符串（app-settings.ts），所以整份配置序列化成一条记录；
 * 读取时与默认值深合并 + 逐字段夹取，避免后台改坏一个字段把整站打挂。
 * 缓存 30 秒，写配置后立即失效（多实例各自缓存，误差可接受）。
 */
import { getAppSetting, setAppSetting } from "../app-settings.js";

export interface BetaChannelConfig {
  enabled: boolean;
  dailyBudget: number;
  provider: string;
  signName: string;
  templateId: string;
}

export interface BetaConfig {
  enabled: boolean;
  capacity: number;
  trialHours: number;
  maxMembersPerTeam: number;
  maxTotalUsers: number;
  seatUnit: "team";
  reapplyPolicy: "never" | "cooldown";
  reapplyCooldownDays: number;
  retentionDays: number;
  noticeLeadHours: number;
  requireInviteCode: boolean;
  channels: { email: BetaChannelConfig; sms: BetaChannelConfig };
  verify: { codeLength: number; emailTtlMinutes: number; smsTtlMinutes: number };
  emailGuard: { normalizeAlias: boolean; blockDisposable: boolean; checkMx: boolean };
}

export const BETA_CONFIG_KEY = "beta.program";
export const BETA_CONFIG_CACHE_MS = 30_000;

export function defaultBetaConfig(): BetaConfig {
  return {
    enabled: true,
    capacity: 50,
    trialHours: 24,
    maxMembersPerTeam: 3,
    maxTotalUsers: 150,
    seatUnit: "team",
    reapplyPolicy: "never",
    reapplyCooldownDays: 90,
    retentionDays: 30,
    noticeLeadHours: 2,
    requireInviteCode: false,
    channels: {
      email: { enabled: true, dailyBudget: 300, provider: "smtp", signName: "", templateId: "" },
      sms: { enabled: false, dailyBudget: 300, provider: "tencent", signName: "", templateId: "" }
    },
    verify: { codeLength: 6, emailTtlMinutes: 10, smsTtlMinutes: 5 },
    emailGuard: { normalizeAlias: true, blockDisposable: true, checkMx: true }
  };
}

function bool(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function int(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function text(value: unknown, fallback: string, maxLength = 120) {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, maxLength);
}

function channel(raw: unknown, fallback: BetaChannelConfig): BetaChannelConfig {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: bool(source.enabled, fallback.enabled),
    dailyBudget: int(source.dailyBudget, fallback.dailyBudget, 1, 100_000),
    provider: text(source.provider, fallback.provider, 32),
    signName: text(source.signName, fallback.signName),
    templateId: text(source.templateId, fallback.templateId, 64)
  };
}

/** 与默认值合并并逐字段校验；任何非法值都退回默认，不抛错（配置坏了也不能让登录页 500） */
export function normalizeBetaConfig(raw: unknown): BetaConfig {
  const base = defaultBetaConfig();
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const channels = (source.channels && typeof source.channels === "object" ? source.channels : {}) as Record<string, unknown>;
  const verify = (source.verify && typeof source.verify === "object" ? source.verify : {}) as Record<string, unknown>;
  const guard = (source.emailGuard && typeof source.emailGuard === "object" ? source.emailGuard : {}) as Record<string, unknown>;
  const maxMembers = int(source.maxMembersPerTeam, base.maxMembersPerTeam, 1, 200);
  const capacity = int(source.capacity, base.capacity, 1, 500);
  return {
    enabled: bool(source.enabled, base.enabled),
    capacity,
    trialHours: int(source.trialHours, base.trialHours, 1, 720),
    maxMembersPerTeam: maxMembers,
    // 全站账号上限不会比「名额 × 每团人数」小，否则名额是假的
    maxTotalUsers: int(source.maxTotalUsers, Math.max(base.maxTotalUsers, capacity * maxMembers), 1, 100_000),
    seatUnit: "team",
    reapplyPolicy: source.reapplyPolicy === "cooldown" ? "cooldown" : "never",
    reapplyCooldownDays: int(source.reapplyCooldownDays, base.reapplyCooldownDays, 1, 3650),
    retentionDays: int(source.retentionDays, base.retentionDays, 0, 365),
    noticeLeadHours: int(source.noticeLeadHours, base.noticeLeadHours, 0, 72),
    requireInviteCode: bool(source.requireInviteCode, base.requireInviteCode),
    channels: {
      email: channel(channels.email, base.channels.email),
      sms: channel(channels.sms, base.channels.sms)
    },
    verify: {
      codeLength: int(verify.codeLength, base.verify.codeLength, 4, 8),
      emailTtlMinutes: int(verify.emailTtlMinutes, base.verify.emailTtlMinutes, 1, 60),
      smsTtlMinutes: int(verify.smsTtlMinutes, base.verify.smsTtlMinutes, 1, 60)
    },
    emailGuard: {
      normalizeAlias: bool(guard.normalizeAlias, base.emailGuard.normalizeAlias),
      blockDisposable: bool(guard.blockDisposable, base.emailGuard.blockDisposable),
      checkMx: bool(guard.checkMx, base.emailGuard.checkMx)
    }
  };
}

let cache: { readAt: number; value: BetaConfig } | null = null;

export function invalidateBetaConfigCache() {
  cache = null;
}

export async function readBetaConfig(options: { force?: boolean } = {}): Promise<BetaConfig> {
  if (!options.force && cache && Date.now() - cache.readAt < BETA_CONFIG_CACHE_MS) return cache.value;
  const raw = await getAppSetting(BETA_CONFIG_KEY);
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  const value = normalizeBetaConfig(parsed);
  cache = { readAt: Date.now(), value };
  return value;
}

/**
 * 后台改配置：先读旧值（不读缓存，避免拿脏旧值当审计基线），合并补丁，落库，清缓存。
 * 只允许改白名单字段，其余忽略。
 */
export async function updateBetaConfig(patch: Record<string, unknown>): Promise<{ before: BetaConfig; after: BetaConfig }> {
  const before = await readBetaConfig({ force: true });
  const merged = normalizeBetaConfig({
    ...before,
    ...(patch && typeof patch === "object" ? patch : {}),
    channels: {
      ...before.channels,
      ...((patch?.channels as Record<string, unknown>) || {})
    },
    verify: {
      ...before.verify,
      ...((patch?.verify as Record<string, unknown>) || {})
    },
    emailGuard: {
      ...before.emailGuard,
      ...((patch?.emailGuard as Record<string, unknown>) || {})
    }
  });
  await setAppSetting(BETA_CONFIG_KEY, JSON.stringify(merged));
  cache = { readAt: Date.now(), value: merged };
  return { before, after: merged };
}
