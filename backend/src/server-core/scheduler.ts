// 待办归档、提醒规则与资源事件清理（含定时器）
import { currentMinuteText, localMinuteText } from "./ai-config.js";
import { nextTodoSortOrder } from "./provider-runtime.js";
import { getResourceHubRepository, knowledgeAssetTeamId, RESOURCE_RETENTION_DAYS, type ResourceEventInput } from "../resource-hub.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";
import type { ReminderSkipReason, ReminderSkipReasonBucket } from "../types.js";

function reminderRuleDurationMs(rule: { days?: number; timeUnit?: string }) {
  const unitMs = rule.timeUnit === "minute" ? 60_000 : rule.timeUnit === "hour" ? 3_600_000 : rule.timeUnit === "week" ? 604_800_000 : 86_400_000;
  return (rule.days ?? 3) * unitMs;
}

export function matchReminderRule(targetOwnerId: string, rule: { ruleType?: string; targetStage?: string; days?: number; timeUnit?: string; targetCustomerIds?: string[]; priority?: string }) {
  const store = getStore();
  const targetIdSet = rule.targetCustomerIds && rule.targetCustomerIds.length ? new Set(rule.targetCustomerIds) : null;
  const scopedCustomers = store.customers.filter((customer) => customer.ownerId === targetOwnerId && (!targetIdSet || targetIdSet.has(customer.id)));
  const customerMap = new Map(scopedCustomers.map((customer) => [customer.id, customer]));
  const scopedDeals = store.deals.filter((deal) => deal.ownerId === targetOwnerId && customerMap.has(deal.customerId) && !deal.archivedAt);
  const stage = rule.targetStage || "已报价";
  const ruleType = rule.ruleType || "quote_no_reply";
  const durationMs = reminderRuleDurationMs(rule);
  const unitKey = `${rule.days ?? 3}${rule.timeUnit || "day"}`;
  const now = new Date();
  const result: Array<{ customer: Customer; deal?: Deal; dueAt: string; triggerKey: string }> = [];
  const addDealMatches = (deals: Deal[], dateValue: (deal: Deal) => string) => {
    deals.forEach((deal) => {
      const customer = customerMap.get(deal.customerId);
      const baseText = dateValue(deal);
      const base = new Date(baseText);
      if (!customer || !baseText || Number.isNaN(base.getTime())) return;
      const due = new Date(base.getTime() + durationMs);
      if (due > now) return;
      result.push({ customer, deal, dueAt: localMinuteText(due), triggerKey: `${deal.id}:${baseText}:${unitKey}` });
    });
  };
  if (ruleType === "sample_feedback") {
    addDealMatches(scopedDeals.filter((deal) => deal.stage === "样品"), (deal) => deal.stageChangedAt);
    return result;
  }
  if (ruleType === "custom_due") {
    addDealMatches(scopedDeals.filter((deal) => deal.stage === stage && Boolean(deal.nextActionAt)), (deal) => deal.nextActionAt);
    return result;
  }
  if (ruleType === "quote_no_reply") {
    addDealMatches(scopedDeals.filter((deal) => deal.stage === "已报价" || deal.stage === stage), (deal) => deal.stageChangedAt);
    return result;
  }
  scopedCustomers.forEach((customer) => {
    if (ruleType === "high_value_revisit" && customer.amount < 30000 && customer.health >= 65) return;
    const activities = store.customerActivities
      .filter((activity) => activity.customerId === customer.id)
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
    const baseText = activities[0]?.createdAt;
    if (!baseText) {
      // 从未跟进过的客户（没有任何活动记录）：视为已逾期，立即生成提醒；固定触发标识避免每次运行重复生成
      result.push({ customer, dueAt: currentMinuteText(), triggerKey: `${customer.id}:never:${unitKey}` });
      return;
    }
    const due = new Date(new Date(baseText).getTime() + durationMs);
    if (Number.isNaN(due.getTime()) || due > now) return;
    result.push({ customer, dueAt: localMinuteText(due), triggerKey: `${customer.id}:${baseText}:${unitKey}` });
  });
  return result;
}

type ReminderRuleRunOptions = {
  /**
   * 手工运行（用户点「手工运行」）需要把 lastRunAt 一并落库，所以即使没新建也要持久化；
   * 定时调度每分钟都跑，空转时持久化等于每分钟做一次全表重写，所以默认不写。
   */
  persistWhenNoChanges?: boolean;
};

type ReminderRuleRunResult = {
  reminder: Reminder;
  matchedCount: number;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  todos: Todo[];
};

export function reminderSkipReason(reminder: Reminder, triggerKey: string, now = Date.now()): ReminderSkipReason | "" {
  // ⓪ 未勾选「生成待办中心任务」→ 一律不建待办（规则仍跑，只更新命中/跳过统计）。
  //    放在最前面，让手工运行接口与 preview 预检接口对同一件事给出同一答案。
  if (reminder.generateTodo === false) return "generate-disabled";
  const store = getStore();
  const sameKey = store.todos.filter((todo) => todo.triggerKey === triggerKey);
  if (!sameKey.length) return "";
  const active = sameKey.find((todo) => !todo.done && !todo.historyAt && !todo.cancelledAt);
  if (active) return "active-todo";
  const lastClosedAt = sameKey.reduce((latest, todo) => {
    const raw = todo.completedAt || todo.historyAt || todo.createdAt;
    const ts = raw ? new Date(raw).getTime() : 0;
    return Number.isFinite(ts) && ts > latest ? ts : latest;
  }, 0);
  if (!lastClosedAt) return "";
  return now - lastClosedAt < reminderRuleDurationMs(reminder) ? "cooldown" : "";
}

export async function runReminderRuleNow(
  reminder: Reminder,
  actorId: string,
  options: ReminderRuleRunOptions = {}
): Promise<ReminderRuleRunResult> {
  const store = getStore();
  const matched = matchReminderRule(reminder.targetOwnerId || reminder.ownerId, reminder);
  const created: Todo[] = [];
  const skipBuckets = new Map<ReminderSkipReason, ReminderSkipReasonBucket>();
  let skippedCount = 0;
  let failedCount = 0;
  let lastError = "";
  for (const match of matched) {
    const triggerKey = `${reminder.id}:${match.triggerKey}`;
    const skipReason = reminderSkipReason(reminder, triggerKey);
    if (skipReason) {
      // 记下「为什么没生成」，界面直接显示原因，而不是只给一个"跳过 1"的数字。
      skippedCount += 1;
      const bucket = skipBuckets.get(skipReason) || { reason: skipReason, count: 0, customers: [] as string[] };
      bucket.count += 1;
      const company = match.customer.company;
      if (company && bucket.customers!.length < 3 && !bucket.customers!.includes(company)) bucket.customers!.push(company);
      skipBuckets.set(skipReason, bucket);
      continue;
    }
    const customer = match.customer;
    if (!customer.ownerId) {
      failedCount += 1;
      lastError = `${customer.company} 未分配负责人`;
      continue;
    }
    created.push({
      id: `t_rem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      title: `${reminder.title}：${customer.company}`,
      type: "customer",
      priority: reminder.priority || "medium",
      status: "pending",
      pinState: "",
      sortOrder: nextTodoSortOrder(store.todos, customer.ownerId),
      dueAt: match.dueAt,
      ownerId: customer.ownerId,
      teamId: customer.teamId,
      related: customer.company,
      done: false,
      impactAmount: customer.amount,
      createdAt: new Date().toISOString(),
      customerId: customer.id,
      dealId: match.deal?.id,
      reminderRuleId: reminder.id,
      triggerKey
    });
  }
  if (created.length) store.todos.unshift(...created);
  reminder.generatedCount = matched.length;
  reminder.lastRunBy = actorId;
  reminder.lastRunAt = new Date().toISOString();
  reminder.lastMatchedCount = matched.length;
  reminder.lastCreatedCount = created.length;
  reminder.lastSkippedCount = skippedCount;
  reminder.lastFailedCount = failedCount;
  reminder.lastError = lastError;
  reminder.lastSkipReasons = [...skipBuckets.values()];
  reminder.status = "enabled";
  if (created.length || options.persistWhenNoChanges) await store.persist();
  return { reminder, matchedCount: matched.length, createdCount: created.length, skippedCount, failedCount, todos: created };
}

const REMINDER_RULE_MIN_POLL_MS = 5_000;

let reminderRuleSchedulerTimer: NodeJS.Timeout | null = null;

let reminderRuleSchedulerBusy = false;

function enabledReminderRules() {
  return getStore().reminders.filter((item) => item.enabled !== false && item.status === "enabled");
}

async function tickReminderRules(reason: string) {
  if (reminderRuleSchedulerBusy) return;
  reminderRuleSchedulerBusy = true;
  try {
    for (const rule of enabledReminderRules()) {
      try {
        const result = await runReminderRuleNow(rule, rule.targetOwnerId || rule.ownerId, { persistWhenNoChanges: false });
        if (result.createdCount) {
          console.log(`GoodJob CRM reminder rule「${rule.title}」created ${result.createdCount} todo(s) [${reason}] matched=${result.matchedCount} skipped=${result.skippedCount} failed=${result.failedCount}`);
        }
      } catch (error) {
        console.error(`GoodJob CRM reminder rule「${rule.title}」failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } finally {
    reminderRuleSchedulerBusy = false;
  }
}

export function startReminderRuleScheduler() {
  if (process.env.REMINDER_RULE_SCHEDULER === "false") {
    console.log("GoodJob CRM reminder rule scheduler disabled (REMINDER_RULE_SCHEDULER=false)");
    return;
  }
  const pollMs = Math.max(REMINDER_RULE_MIN_POLL_MS, Number(process.env.REMINDER_RULE_POLL_MS || 30_000) || 30_000);
  reminderRuleSchedulerTimer = setInterval(() => void tickReminderRules("scheduled"), pollMs);
  console.log(`GoodJob CRM reminder rule scheduler enabled (poll ${pollMs}ms, ${enabledReminderRules().length} enabled rule(s))`);
  void tickReminderRules("startup");
}

export async function stopReminderRuleScheduler() {
  if (reminderRuleSchedulerTimer) clearInterval(reminderRuleSchedulerTimer);
  reminderRuleSchedulerTimer = null;
  while (reminderRuleSchedulerBusy) await new Promise((resolve) => setTimeout(resolve, 25));
}

const RESOURCE_EVENT_PRUNE_MIN_INTERVAL_MS = 3_600_000;

let resourceEventPruneTimer: NodeJS.Timeout | null = null;

async function tickPruneResourceEvents(reason: string) {
  try {
    const removed = await getResourceHubRepository().pruneEvents(RESOURCE_RETENTION_DAYS);
    if (removed > 0) {
      console.log(`GoodJob CRM resource retrieval events pruned ${removed} row(s) [${reason}] (retention ${RESOURCE_RETENTION_DAYS}d)`);
    }
  } catch (error) {
    // 清理失败只记日志：它是保洁工序，不能反过来把主流程带下水
    console.error(`GoodJob CRM resource event prune failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function startResourceEventPruneScheduler() {
  if (process.env.RESOURCE_EVENT_PRUNE === "false") {
    console.log("GoodJob CRM resource event prune scheduler disabled (RESOURCE_EVENT_PRUNE=false)");
    return;
  }
  const intervalMs = Math.max(
    RESOURCE_EVENT_PRUNE_MIN_INTERVAL_MS,
    Number(process.env.RESOURCE_EVENT_PRUNE_MS || 86_400_000) || 86_400_000
  );
  resourceEventPruneTimer = setInterval(() => void tickPruneResourceEvents("scheduled"), intervalMs);
  console.log(`GoodJob CRM resource event prune scheduler enabled (every ${intervalMs}ms, retention ${RESOURCE_RETENTION_DAYS}d)`);
  void tickPruneResourceEvents("startup");
}

export async function stopResourceEventPruneScheduler() {
  if (resourceEventPruneTimer) clearInterval(resourceEventPruneTimer);
  resourceEventPruneTimer = null;
}
