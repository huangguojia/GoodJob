// ---------------------------------------------------------------------------
// 公海回收规则（客户池 · 米欧试点）
//
// 来自 2026-12-07 录屏里丁总口述的规则（06:37–07:12）：
//   ① 认领以后超过 N 天（他举例 3 天）没联系客人 → 收回公海；
//   ② 一个月没跟进 → 取消跟进资格，回公海给其他业务员；
//   ③ 三个月不成交 → 有**一次**申请延长的机会；延长到期仍未成交 → 回公海。
//
// 这里只做**判定**（纯函数，喂客户 + 跟进时间就出结论），真正的释放走现有的
// `store.mutateCustomerOwnership`（和手动释放同一条路径，留同样的归属事件）。
// ---------------------------------------------------------------------------

export interface PoolRecoverySettings {
  /** ① 认领后首次联系的期限（天）；0 = 不启用 */
  firstContactDays: number;
  /** ② 最近一次跟进距今超过（天）回收；0 = 不启用 */
  followUpDays: number;
  /** ③ 认领后多少天未成交回收；0 = 不启用 */
  noDealDays: number;
  /** ③ 申请一次延长，延长多少天 */
  extensionDays: number;
  /** ③ 最多能申请几次延长（丁总口径：一次） */
  maxExtensions: number;
}

export const DEFAULT_POOL_RECOVERY_SETTINGS: PoolRecoverySettings = {
  firstContactDays: 3,
  followUpDays: 30,
  noDealDays: 90,
  extensionDays: 30,
  maxExtensions: 1
};

export function normalizeRecoverySettings(input: Partial<PoolRecoverySettings> | undefined | null): PoolRecoverySettings {
  const pick = (key: keyof PoolRecoverySettings, max: number) => {
    const raw = input?.[key];
    const value = Math.floor(Number(raw ?? DEFAULT_POOL_RECOVERY_SETTINGS[key]));
    if (!Number.isFinite(value) || value < 0) return DEFAULT_POOL_RECOVERY_SETTINGS[key];
    return Math.min(value, max);
  };
  return {
    firstContactDays: pick("firstContactDays", 365),
    followUpDays: pick("followUpDays", 365),
    noDealDays: pick("noDealDays", 3650),
    extensionDays: pick("extensionDays", 365),
    maxExtensions: pick("maxExtensions", 5)
  };
}

export interface RecoveryCustomerFacts {
  id: string;
  company: string;
  ownerId: string;
  poolStatus?: "owned" | "public";
  lifecycleStatus?: "open" | "won";
  /** 认领时间；没有（老数据 / 自己新建）时用 createdAt 兜底 */
  claimedAt?: string;
  createdAt?: string;
  /** 延长记录 */
  poolExtensionCount?: number;
  poolExtendedUntil?: string;
  poolExtensionClaimedAt?: string;
}

export type RecoveryRuleCode = "first_contact" | "follow_up" | "no_deal";

export interface RecoveryVerdict {
  customerId: string;
  company: string;
  ownerId: string;
  due: boolean;
  rule: RecoveryRuleCode | null;
  /** 回收原因（写进释放事件，2 字以上） */
  reason: string;
  /** 还剩几天到期（未到期时给提醒用）；负数 = 已超期天数 */
  daysLeft: number | null;
  canExtend: boolean;
}

const DAY = 24 * 60 * 60 * 1000;

/** 本次认领的起点（claimedAt，老数据退回 createdAt） */
function claimBasis(customer: RecoveryCustomerFacts) {
  return customer.claimedAt || customer.createdAt || "";
}

/**
 * 当前认领名下的延长。延长按「哪一次认领」记：手动释放 / 重新认领后 claimedAt 变了，
 * 上一任用掉的次数和延长期都不再算到新跟进人头上。没记过认领起点的老数据视为本次认领。
 */
function currentExtension(customer: RecoveryCustomerFacts) {
  const sameClaim = !customer.poolExtensionClaimedAt || customer.poolExtensionClaimedAt === claimBasis(customer);
  return sameClaim
    ? { count: Math.max(0, Number(customer.poolExtensionCount || 0)), until: customer.poolExtendedUntil }
    : { count: 0, until: undefined };
}

function time(value: string | undefined) {
  if (!value) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function wholeDays(ms: number) {
  return Math.floor(ms / DAY);
}

/**
 * 判定一个客户是否该回收。
 * @param followUps 该客户在认领之后的跟进时间（跟进记录 + 拜访记录，ISO 字符串）
 */
export function evaluateRecovery(
  customer: RecoveryCustomerFacts,
  followUps: string[],
  settings: PoolRecoverySettings,
  now: Date
): RecoveryVerdict {
  const base = {
    customerId: customer.id,
    company: customer.company,
    ownerId: customer.ownerId
  };
  if (customer.poolStatus === "public" || !customer.ownerId) {
    return { ...base, due: false, rule: null, reason: "已在公海", daysLeft: null, canExtend: false };
  }
  if (customer.lifecycleStatus === "won") {
    return { ...base, due: false, rule: null, reason: "已成交，不回收", daysLeft: null, canExtend: false };
  }
  const nowMs = now.getTime();
  const claimedMs = Number.isFinite(time(customer.claimedAt)) ? time(customer.claimedAt) : time(customer.createdAt);
  if (!Number.isFinite(claimedMs)) {
    return { ...base, due: false, rule: null, reason: "没有认领时间，无法判定", daysLeft: null, canExtend: false };
  }
  const contacts = followUps.map(time).filter((ms) => Number.isFinite(ms) && ms >= claimedMs).sort((a, b) => b - a);
  const lastContact = contacts[0];
  const extension = currentExtension(customer);
  const extensionCount = extension.count;
  const canExtend = extensionCount < settings.maxExtensions;
  const candidates: Array<{ rule: RecoveryRuleCode; deadline: number; reason: string }> = [];

  if (settings.firstContactDays > 0 && !Number.isFinite(lastContact)) {
    candidates.push({
      rule: "first_contact",
      deadline: claimedMs + settings.firstContactDays * DAY,
      reason: `认领后 ${settings.firstContactDays} 天内没有联系客户，自动收回公海`
    });
  }
  if (settings.followUpDays > 0 && Number.isFinite(lastContact)) {
    candidates.push({
      rule: "follow_up",
      deadline: lastContact + settings.followUpDays * DAY,
      reason: `超过 ${settings.followUpDays} 天没有跟进，取消跟进资格，收回公海`
    });
  }
  if (settings.noDealDays > 0) {
    const extendedUntil = time(extension.until);
    const deadline = Number.isFinite(extendedUntil)
      ? Math.max(extendedUntil, claimedMs + settings.noDealDays * DAY)
      : claimedMs + settings.noDealDays * DAY;
    candidates.push({
      rule: "no_deal",
      deadline,
      reason: Number.isFinite(extendedUntil)
        ? `认领 ${settings.noDealDays} 天未成交，延长期也已到期，收回公海`
        : `认领 ${settings.noDealDays} 天未成交，收回公海`
    });
  }
  if (!candidates.length) {
    return { ...base, due: false, rule: null, reason: "回收规则未启用", daysLeft: null, canExtend };
  }
  // 最早到期的那条说了算
  candidates.sort((a, b) => a.deadline - b.deadline);
  const first = candidates[0];
  const daysLeft = first.deadline - nowMs >= 0
    ? Math.ceil((first.deadline - nowMs) / DAY)
    : -wholeDays(nowMs - first.deadline);
  if (nowMs >= first.deadline) {
    return { ...base, due: true, rule: first.rule, reason: first.reason, daysLeft, canExtend };
  }
  return { ...base, due: false, rule: first.rule, reason: `${first.reason}（还剩 ${daysLeft} 天）`, daysLeft, canExtend };
}

/**
 * 申请延长（③）：只延长「未成交」那条时钟，次数受 maxExtensions 限制。
 * 返回新的延长截止时间；不允许时抛错。
 */
export function applyExtension(
  customer: RecoveryCustomerFacts,
  settings: PoolRecoverySettings,
  now: Date
) {
  if (customer.poolStatus === "public") throw new Error("客户已在公海，不能申请延长");
  if (customer.lifecycleStatus === "won") throw new Error("客户已成交，不需要延长");
  const extension = currentExtension(customer);
  const count = extension.count;
  if (count >= settings.maxExtensions) {
    throw new Error(`每个客户最多申请 ${settings.maxExtensions} 次延长，已经用完`);
  }
  const claimedMs = Number.isFinite(time(customer.claimedAt)) ? time(customer.claimedAt) : time(customer.createdAt);
  const currentDeadline = Math.max(
    Number.isFinite(time(extension.until)) ? time(extension.until) : 0,
    Number.isFinite(claimedMs) ? claimedMs + settings.noDealDays * DAY : now.getTime(),
    now.getTime()
  );
  return {
    poolExtensionCount: count + 1,
    poolExtendedUntil: new Date(currentDeadline + settings.extensionDays * DAY).toISOString(),
    poolExtensionClaimedAt: claimBasis(customer)
  };
}
