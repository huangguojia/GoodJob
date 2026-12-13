/**
 * AI 日报草稿生成器。
 *
 * 与路由解耦：抓当天真实活动 → 组提示词 → 调本机 WorkBuddy CLI 写四段式日报。
 * 只产出草稿文本、不写库；CLI 不可用/失败时降级为结构化本地草稿，绝不抛给上层造成 500。
 *
 * 通道说明：刻意走 WorkBuddy CLI（runCliSummary），不接 Magpie(3425) 或外网模型 key——
 * 复用桌面端已登录态，避免本地网关没起 / 外网 key 失效时日报永远只能降级。
 */
import { getStore } from "./store.js";
import { runCliSummary } from "./cli-ai.js";
import { extractJsonObject } from "./ai-model-runtime.js";
import type { SessionUser } from "./types.js";

export interface DailyDraftSections {
  todayMain: string;
  todaySecondary: string;
  tomorrowPlan: string;
  reflection: string;
}

export interface DailyDraftResult {
  date: string;
  text: string;
  sections: DailyDraftSections;
  counts: Record<string, number>;
  usedAi: boolean;
  model: string;
  warning: string;
}

/**
 * 抓取指定日期、指定用户名下的真实活动，汇总成结构化素材。
 * 数据源都带时间戳与负责人，按「本人 + 当天」过滤，避免把别人的操作写进我的日报。
 */
export function collectDailyActivity(userId: string, dateStr: string) {
  const store = getStore();
  const day = (value: string | undefined) => (value || "").slice(0, 10) === dateStr;
  const lines: string[] = [];
  const counts: Record<string, number> = {};

  // 客户跟进记录（operatorId 可能为空，退而用所属客户的 ownerId 判定）
  const customerById = new Map(store.customers.map((c) => [c.id, c]));
  const custActs = store.customerActivities.filter((a) => day(a.createdAt) && (
    a.operatorId === userId || (customerById.get(a.customerId)?.ownerId === userId)
  ));
  if (custActs.length) {
    counts.customerFollowups = custActs.length;
    const refs = custActs.slice(0, 12).map((a) => {
      const name = customerById.get(a.customerId)?.company || a.customerId;
      return `· 跟进客户「${name}」：${String(a.content || "").slice(0, 120)}`;
    });
    lines.push(`【客户跟进 ${custActs.length} 条】\n${refs.join("\n")}`);
  }

  // 线索动态
  const leadById = new Map(store.leads.map((l) => [l.id, l]));
  const leadActs = store.leadActivities.filter((a) => day(a.createdAt) && (
    a.operatorId === userId || (leadById.get(a.leadId)?.ownerId === userId)
  ));
  if (leadActs.length) {
    counts.leadActivities = leadActs.length;
    const refs = leadActs.slice(0, 12).map((a) => {
      const name = leadById.get(a.leadId)?.company || a.leadId;
      return `· 线索「${name}」：${String(a.content || "").slice(0, 120)}`;
    });
    lines.push(`【线索动态 ${leadActs.length} 条】\n${refs.join("\n")}`);
  }

  // WhatsApp 消息（本人名下客户会话，当天发出/收到的）
  const waMsgs = store.whatsappMessages.filter((m) => day(m.createdAt) && (
    customerById.get(m.customerId)?.ownerId === userId
  ));
  if (waMsgs.length) {
    counts.whatsappMessages = waMsgs.length;
    const outbound = waMsgs.filter((m) => m.direction === "outbound").length;
    const names = new Set(waMsgs.map((m) => customerById.get(m.customerId)?.company).filter(Boolean));
    lines.push(`【WhatsApp 沟通 ${waMsgs.length} 条（发出 ${outbound} 条）】\n· 涉及客户：${Array.from(names).slice(0, 10).join("、") || "未建档会话"}`);
  }

  // 当天完成的待办
  const doneTodos = store.todos.filter((t) => t.ownerId === userId && t.done && (
    day(t.historyAt) || day(t.createdAt)
  ));
  if (doneTodos.length) {
    counts.todosDone = doneTodos.length;
    lines.push(`【完成待办 ${doneTodos.length} 项】\n${doneTodos.slice(0, 10).map((t) => `· ${t.title}`).join("\n")}`);
  }

  // 当天成交/商机推进事件
  const dealById = new Map(store.deals.map((d) => [d.id, d]));
  const dealEvents = store.dealEvents.filter((e) => day(e.createdAt) && (
    e.operatorId === userId || (dealById.get(e.dealId)?.ownerId === userId)
  ));
  if (dealEvents.length) {
    counts.dealEvents = dealEvents.length;
    lines.push(`【商机推进 ${dealEvents.length} 项】\n${dealEvents.slice(0, 10).map((e) => `· ${e.content}`).join("\n")}`);
  }

  // 当天发出的邮件
  const emails = store.outboundEmailLogs.filter((e) => day(e.sentAt) && e.ownerId === userId);
  if (emails.length) {
    counts.emailsSent = emails.length;
    lines.push(`【发出邮件 ${emails.length} 封】\n${emails.slice(0, 8).map((e) => `· ${e.subject || "(无主题)"} → ${e.to}`).join("\n")}`);
  }

  // 当天新建的客户 / 线索
  const newCustomers = store.customers.filter((c) => c.ownerId === userId && day(c.claimedAt));
  const newLeads = store.leads.filter((l: { ownerId: string; createdAt: string }) => l.ownerId === userId && day(l.createdAt));
  if (newCustomers.length || newLeads.length) {
    counts.newCustomers = newCustomers.length;
    counts.newLeads = newLeads.length;
    lines.push(`【新建档案】\n· 新增客户 ${newCustomers.length} 家：${newCustomers.slice(0, 8).map((c) => c.company).join("、") || "无"}\n· 新增线索 ${newLeads.length} 条：${newLeads.slice(0, 8).map((l) => l.company).join("、") || "无"}`);
  }

  // 明天到期的待办（供「明天计划」参考）
  const tomorrow = new Date(`${dateStr}T00:00:00`);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  const nextTodos = store.todos.filter((t) => t.ownerId === userId && !t.done && (
    (t.dueAt || "").slice(0, 10) === tomorrowStr || (t.dueAt || "").slice(0, 10) === dateStr
  ));

  return { lines, counts, nextTodos: nextTodos.slice(0, 10).map((t) => t.title) };
}

const DAILY_AI_PROMPT = `你是销售 daily report 助手。根据下面的「今日真实活动素材」，写一份简洁的中文日报。

严格输出一个 JSON 对象，包含 4 个字段，每个字段是一段话（1-4 句，口语化、实事求是、不夸大）：
- "todayMain": 今天干了什么——当天最重要、最主要的成交/跟进/推进事项。
- "todaySecondary": 今天次要干了什么——常规维护、内部事务、次要沟通等。
- "tomorrowPlan": 明天计划——基于明天到期的待办和今天未完成的事项，写明天的具体安排。
- "reflection": 今日反思——基于今天的推进情况写一句务实的反思或提醒（哪里做得好、哪里要改进、要注意什么），不要空话。

要求：
1. 只能用素材里出现的事实，不许编造客户名、金额、数字或结果。
2. 素材为空的维度，写「今日暂无相关记录」之类的大实话，不要编。
3. 用第一人称视角，语气自然，像写给同事看的简短日报。
4. 每个字段控制在 120 字以内。
5. 只输出 JSON，不要 markdown 代码块，不要解释。

今日日期：{DATE}

今日活动素材：
{MATERIAL}

明天的待办（供参考）：
{NEXT}`;

/** 完全不依赖 AI 的降级草稿 */
function fallbackSections(collected: ReturnType<typeof collectDailyActivity>): DailyDraftSections {
  const hasActivity = collected.lines.length > 0;
  return {
    todayMain: hasActivity
      ? `今天主要推进了 ${Object.values(collected.counts).reduce((a, b) => a + b, 0)} 项工作：${collected.lines[0]?.split("\n")[0]?.replace(/^【[^】]*】/, "") || "详见系统记录"}。`
      : "今日暂无系统操作记录。",
    todaySecondary: "今日没有需要单独列出的次要事项。",
    tomorrowPlan: collected.nextTodos.length
      ? `明天继续推进：${collected.nextTodos.slice(0, 3).join("；")}。`
      : "明天梳理待跟进的客户与线索，安排优先顺序。",
    reflection: "今日工作按计划推进，保持对重点客户的跟进节奏。"
  };
}

/** 生成 AI 日报草稿（可独立调用，供路由与自测复用） */
export async function generateDailyReportDraft(user: SessionUser, dateStr: string): Promise<DailyDraftResult> {
  const collected = collectDailyActivity(user.id, dateStr);
  const material = collected.lines.length
    ? collected.lines.join("\n\n")
    : "（今日暂无客户跟进、线索动态、消息、待办、商机或邮件等操作记录）";
  const nextText = collected.nextTodos.length
    ? collected.nextTodos.map((t) => `· ${t}`).join("\n")
    : "（暂无明确到期的待办）";

  let sections = fallbackSections(collected);
  let usedAi = false;
  let model = "";
  let warning = "";

  // 直连本机 WorkBuddy CLI：不依赖 ai_model_configs 的外网 key，也不接 Magpie(3425)。
  // 强制 adapter="workbuddy"（用户明确指定），超时放宽到 90 秒容纳首启。
  const prompt = DAILY_AI_PROMPT
    .replace("{DATE}", dateStr)
    .replace("{MATERIAL}", material.slice(0, 12000))
    .replace("{NEXT}", nextText);
  try {
    const answer = await runCliSummary(prompt, { adapter: "workbuddy", timeoutMs: 90_000 });
    const parsed = extractJsonObject(answer.text) as Record<string, unknown> | null;
    if (parsed) {
      const pick = (key: string) => typeof parsed[key] === "string" ? String(parsed[key]).trim() : "";
      const merged: DailyDraftSections = {
        todayMain: pick("todayMain"),
        todaySecondary: pick("todaySecondary"),
        tomorrowPlan: pick("tomorrowPlan"),
        reflection: pick("reflection")
      };
      if (merged.todayMain || merged.tomorrowPlan) {
        const base = fallbackSections(collected);
        sections = {
          todayMain: merged.todayMain || base.todayMain,
          todaySecondary: merged.todaySecondary || base.todaySecondary,
          tomorrowPlan: merged.tomorrowPlan || base.tomorrowPlan,
          reflection: merged.reflection || base.reflection
        };
        usedAi = true;
        model = answer.model;
      } else {
        warning = "CLI 未返回有效内容，已用本地草稿";
      }
    } else {
      warning = "CLI 返回格式无法解析，已用本地草稿";
    }
  } catch (error) {
    warning = `WorkBuddy CLI 生成失败，已用本地草稿：${error instanceof Error ? error.message.slice(0, 80) : String(error).slice(0, 80)}`;
  }

  const text = [
    `今天干了什么：${sections.todayMain}`,
    `今天次要干了什么：${sections.todaySecondary}`,
    `明天计划：${sections.tomorrowPlan}`,
    `今日反思：${sections.reflection}`
  ].join("\n");

  return { date: dateStr, text, sections, counts: collected.counts, usedAi, model, warning };
}
