import { z } from "zod";
import { randomUUID } from "node:crypto";
import { callAiModel, extractJsonObject } from "./ai-model-runtime.js";
import { CLI_SUMMARY_MODEL, runCliSummary } from "./cli-ai.js";
import { getStore } from "./store.js";
import type { AiModelConfig, SessionUser } from "./types.js";

// ---------------------------------------------------------------------------
// WhatsApp 跟进同步 · CRM 侧「大脑」（2026-10-15 从 whatsapp-plugin 搬入）。
//
// 用户拍板「结论在 CRM 做」：插件只保留会话库与触发（定时 tick / 扩展按钮），
// 把当天消息打包 POST 到 /api/whatsapp/followup-sync；这里完成
// 客户匹配 → 直写跟进/线索 → 站内信 → 逐会话明细。
//
// 2026-10-15 二次改版（用户拍板「先接进来，CLI 总结后再补全」）：
//  **两段式写入**。同步请求里**只做零延迟的基础写入**（统计性内容：条数/收发/最后互动），
//  跟进与客户旅程立即可见；AI 进展总结全部走**后台补全**——本机 CLI 优先
//  （cli-ai.ts，deepseek-v4.1-flash），失败退 CRM 配置的 AI 模型，再失败保留基础内容
//  （绝不用干瘪占位句覆盖统计内容）。这样既有即时性，又能被 AI 补足，
//  外部模型挂了（实测 52token key 401）也不再拖累同步。
//
// 插件时代的硬约束原样保留（docs/WHATSAPP-FOLLOWUP-SYNC-DESIGN.md）：
//  1. **只写整理过的内容，绝不写原文。** 原文只在请求体里路过，不落 CRM 库；
//     基础内容是纯统计（条数/收发/时间），同样没有原文。
//  2. **匹配不上就不猜。** 号码命中 0 个客户 → 建线索；命中 2 个以上 → 什么都不写，
//     只报警。绝不「取第一个」——写错客户的跟进比不写严重得多。
//  3. **每个自动写入都带可识别前缀** `[WhatsApp 自动同步 YYYY-MM-DD]`。
//  4. **同一天重跑默认「改写」，用户主动勾选则「追加」。**
//     插件把 priorActivityId 带回来，定时重跑走改写（一条跟进只留一份当天汇总）；
//     但用户在清单里**明确勾了一个已同步的会话**再推，语义是「我要再加一条」——
//     这时带 `append: true`，基础写入新建一条跟进 / 线索跟进记录，原来那条一个字都不动。
//     线索本身仍按 `(owner, channel, externalId)` 幂等（人只有一个），追加的是跟进记录。
//  5. **后台总结是 best-effort**：CLI/模型都失败时保留基础内容并在服务端日志留痕，
//     绝不把「当天有跟进」这种干瘪占位写进跟进历史。
//  6. **只读绝不发送。** 这条链不向 WhatsApp 发任何东西。
//  7. **单个会话失败不拖垮整轮**，每个会话都有一条明细（含跳过）。
// ---------------------------------------------------------------------------

/** 进跟进历史的正文前缀。用户按它区分「机器写的」与「人写的」，撤销也按它筛。 */
export const FOLLOWUP_MARKER_PREFIX = "WhatsApp 自动同步";
/** 线索来源名。 */
export const FOLLOWUP_LEAD_SOURCE = "WhatsApp 自动同步";
/** 线索渠道，同时是线索幂等键的一半：`(owner, channel, externalId)`。 */
export const FOLLOWUP_LEAD_CHANNEL = "whatsapp";

/** `customerActivities.content` 的上限（与 POST /api/customers/{id}/activities 一致）。 */
const MAX_ACTIVITY_CHARS = 2_000;
/** 站内信 content 上限。 */
const MAX_NOTIFICATION_CHARS = 5_000;
/** 单次请求最多处理多少个会话（插件侧会分批，这里再兜一道）。 */
const MAX_CONVERSATIONS_PER_BATCH = 30;
/** 喂给模型的对话上限（取最后 N 条）。 */
const MAX_MESSAGES_PER_CONVERSATION = 40;
/** 单条消息进提示词的字符上限。 */
const MAX_MESSAGE_CHARS = 500;
/** 单次摘要的模型超时。逐会话调用，不能让它拖住整批。 */
const SUMMARY_TIMEOUT_MS = 45_000;

/** `[WhatsApp 自动同步 2026-10-15]` */
export function followupMarker(runDate: string): string {
  return `[${FOLLOWUP_MARKER_PREFIX} ${runDate}]`;
}

/** 跟进记录正文：marker + 摘要。marker 必须打头，批量识别才靠得住。 */
export function buildActivityContent(runDate: string, summary: string): string {
  const marker = followupMarker(runDate);
  const body = summary.trim().slice(0, MAX_ACTIVITY_CHARS - marker.length - 1);
  return `${marker} ${body}`.trim().slice(0, MAX_ACTIVITY_CHARS);
}

/**
 * 线索的幂等键。**刻意不带日期**：线索描述「这个人是谁」，一个号码只该有一条。
 * 把 `+49…` 与 `0049…` 两种写法归一，同一个人的两种形态落到同一条线索。
 */
export function leadExternalId(phone: string): string {
  const digits = `+${String(phone ?? "").replace(/\D/gu, "")}`.replace(/^\+0+/u, "+");
  return `${FOLLOWUP_LEAD_CHANNEL}:${digits}`;
}

/** CRM 库里的号码统一成 `+数字`；空号返回空串。 */
export function normalizePhone(value: string | null | undefined): string {
  const digits = String(value ?? "").replace(/\D/gu, "");
  return digits ? `+${digits}` : "";
}

/** 没有模型通道时写进跟进历史的正文（沿用插件时代用户指定的口径，逐字不改）。 */
export const CURATION_PLACEHOLDER = "当天有跟进（未配置AI，未整理具体内容）";
/** 记录与站内信里给「为什么没整理」的说明。 */
export const CURATION_UNAVAILABLE_REASON = "CRM 没有已启用的 AI 模型配置";
/** 基础跟进的收尾说明：告诉看的人这条会被 AI 自动补全。 */
export const BASIC_PENDING_NOTE = "AI 进展总结生成中，完成后自动补全本条";

/**
 * 消息时间 → 「业务员所在时区」的 `HH:MM`。
 *
 * 以前是拿正则从原始串里抠 `\d{1,2}:\d{2}`：插件发来的是 UTC 的 ISO 串（`...T07:32:00.000Z`），
 * 抠出来就是 07:32，而销售在 WhatsApp 上看到的是 15:32 —— 跟进里写的「最后互动」和
 * 客户旅程上的时间对不上，用户第一反应就是「时间不对」。现在按载荷里的 timezone 换算。
 */
function clockInZone(raw: string, timezone: string): string {
  const date = new Date(String(raw ?? ""));
  if (Number.isNaN(date.getTime())) {
    // 老载荷 / 手写测试数据可能不是 ISO：退回原来的抠法，别把「最后互动」整个弄丢。
    const match = /(\d{1,2}:\d{2})/.exec(String(raw ?? ""));
    return match ? match[1] : "";
  }
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: timezone || "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  }
}

/** 这批消息里「最后一条」的真实时刻（ISO）；一条都解析不出来时返回空串。 */
function lastMessageAt(messages: FollowupSyncConversationInput["messages"]): string {
  let latest = 0;
  for (const message of messages) {
    const stamp = new Date(String(message.occurredAt ?? "")).getTime();
    if (Number.isFinite(stamp) && stamp > latest) latest = stamp;
  }
  return latest ? new Date(latest).toISOString() : "";
}

/** 区间标签（`11/23 ~ 11/25`）。只给同一天的区间返回空串 —— 那样仍是「当日」。 */
function rangeSpanLabel(range?: { from?: string; to?: string }): string {
  const shape = /^\d{4}-\d{2}-\d{2}$/u;
  const from = String(range?.from ?? "");
  const to = String(range?.to ?? "");
  if (!shape.test(from) || !shape.test(to) || from === to) return "";
  const short = (value: string) => `${value.slice(5, 7)}/${value.slice(8, 10)}`;
  return `${short(from)} ~ ${short(to)}`;
}

/**
 * 两段式的第一段：**零延迟基础跟进**。纯统计（条数/收发/最后互动），不调任何模型、
 * 不含消息原文 —— 它保证「接进来」的瞬间跟进与客户旅程就有内容可看。
 */
export function basicFollowupSummary(
  conversation: FollowupSyncConversationInput,
  timezone = "Asia/Shanghai",
  range?: { from?: string; to?: string }
): string {
  if (!hasRecordableContent(conversation.messages)) {
    return greetingTouchSummary(conversation.messages);
  }
  const inbound = conversation.messages.filter((message) => message.direction === "inbound").length;
  const outbound = conversation.messages.length - inbound;
  const times = conversation.messages
    .map((message) => clockInZone(message.occurredAt, timezone))
    .filter(Boolean)
    .sort();
  const last = times.at(-1) ?? "";
  /*
   * 「当日互动」只在真的只读一天时成立。面板上选了 3 天/自选区间时这里必须跟着改口，
   * 否则跟进上写着「当日互动 7 条」，而客户在那三天里其实各聊了几轮 —— 数字对，说法错。
   */
  const span = rangeSpanLabel(range);
  const parts = [
    `${span ? `${span} 互动` : "当日互动"} ${conversation.messages.length} 条（接收 ${inbound} · 发出 ${outbound}）`,
    last ? `最后互动 ${last}` : ""
  ].filter(Boolean);
  return `${parts.join("，")}；${BASIC_PENDING_NOTE}`;
}

/**
 * 寒暄日的轻互动记录（2026-10-15 用户拍板：问好也算维护旅程）。
 * 固定模板：只报条数，不生成任何业务内容——它不是摘要，没有编造空间。
 */
export function greetingTouchSummary(messages: Array<{ body: string }>): string {
  return `当日仅寒暄类互动（${messages.length} 条），无具体业务内容，保持联系中`;
}

const GREETING_PATTERN = /^(?:(?:hi+|hello+|hey+|okay|ok|k|thanks|thank you|thx|ty|good (?:morning|afternoon|evening|night)|noted|got it|well received|收到|好的|好|嗯|哦|噢|你好|您好|哈喽|嗨|谢谢|多谢|感谢|在吗|在么|稍等|可以|没问题|明白|了解)[\s!！。．.,，~～👍🙏😊😀]*)+$/iu;

export function isGreetingLike(body: string): boolean {
  const text = String(body ?? "").replace(/\s+/gu, " ").trim();
  if (!text) return true;
  if (!/[\p{L}\p{N}]/u.test(text)) return true;
  return GREETING_PATTERN.test(text);
}

/** 当天有没有值得记录的对话（模型不在时的规则判据）。 */
export function hasRecordableContent(messages: Array<{ body: string }>): boolean {
  return messages.some((message) => !isGreetingLike(message.body));
}

const summarySchema = z.object({
  summary: z.string().max(600).optional().default(""),
  /** 模型自评：这条对话值不值得进跟进历史（系统通知/撤回的日子 → false）。 */
  worthRecording: z.boolean().optional()
});

/**
 * 摘要提示词。**一整段**（CRM 的 `callAiModel` 把整段当 user 消息发，系统提示是它自己拼的），
 * 与插件时代 `SUMMARY_PROMPT_SYSTEM + user JSON` 逐字同源，只换了拼法。
 * 禁令不是洁癖：摘要会写进业绩报表旁边的跟进历史，一句被模型擅自复述的
 * 「客户同意 30% 预付」就足以变成一次错误的商务承诺。
 */
export function buildSummaryPrompt(input: {
  contactName: string;
  contactPhone: string;
  day: string;
  messages: Array<{ direction: "inbound" | "outbound"; occurredAt: string; body: string }>;
}): string {
  const transcript = input.messages.slice(-MAX_MESSAGES_PER_CONVERSATION).map((message) => ({
    who: message.direction === "inbound" ? "customer" : "us",
    at: message.occurredAt,
    text: String(message.body ?? "").replace(/\r\n?/gu, "\n").slice(0, MAX_MESSAGE_CHARS)
  }));
  return [
    "Task: write ONE short Chinese follow-up note for a CRM record, from a day of WhatsApp messages.",
    'Return one JSON object only, exactly this shape: {"summary":string,"worthRecording":boolean}',
    "- `summary`: 1-2 sentences in Chinese: what the customer wants, what is still open, what the next step is. Max 120 characters. Write it as a note a salesperson would file.",
    "- A greeting or short small talk still counts as a lightweight touch (the relationship is alive): set `worthRecording` true and write e.g. 客户今日寒暄互动，暂无具体业务内容，保持联系中.",
    "- `worthRecording`: false only when there was no real interaction at all (system notices only, or messages the customer then deleted). Then `summary` must be \"\".",
    "- NEVER repeat prices, discounts, payment percentages, lead times or stock numbers. If the customer raised commercial terms, write only: 客户提到商务条件，需人工确认。",
    "- Do not invent facts that are not in the messages. Do not mention the channel, the phone number, or that this note is automated.",
    "- Do not call any tool. Do not search the workspace. Do not explain. Output JSON only.",
    "",
    JSON.stringify({ customer: input.contactName, customerPhone: input.contactPhone, day: input.day, messages: transcript })
  ].join("\n");
}

/** 模型有时会把数字顺手复述出来。守不住「不复述商务条件」这条，宁可整条不要。 */
export function sanitizeSummary(value: string): string {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (!text) return "";
  const risky = /(\d+(?:\.\d+)?\s*%|\d[\d,]{2,}\s*(?:件|台|个|美元|美金|欧元|元|usd|eur)|预付|折扣|交期|账期|单价|报价)/iu;
  return risky.test(text) ? "客户提到商务条件，需人工确认。" : text.slice(0, 300);
}

export interface FollowupSyncConversationInput {
  conversationId: string;
  contactName: string;
  contactPhone: string;
  /** 上一次写入的跟进记录 id：带着它重跑就是改写，不带就是新建。 */
  priorActivityId?: string;
  /**
   * 用户在清单里**主动勾了一个已同步的会话**：这次不要改写原来那条，追加一条新的。
   *
   * 与 priorActivityId 同时存在时 `append` 优先（追加是新记录，不需要旧 id）；
   * 只给 append 不给 priorActivityId 也一样成立，别写成互斥校验 ——
   * 插件那边两个字段来自不同的判断，硬绑一起会让「想追加但拿不到旧 id」直接报错。
   */
  append?: boolean;
  messages: Array<{ direction: "inbound" | "outbound"; occurredAt: string; body: string }>;
}

export interface FollowupSyncPayload {
  runId: string;
  /** 区间末日。等于 `from` 时就是「当天同步」。 */
  runDate: string;
  /** 区间起点（可选）：扩展面板上选了「最近 3 天 / 自选」才会有，缺省 = runDate。 */
  from?: string;
  to?: string;
  timezone: string;
  conversations: FollowupSyncConversationInput[];
}

export const followupSyncPayloadSchema = z.object({
  runId: z.string().min(1).max(128),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "runDate 必须是 YYYY-MM-DD"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "from 必须是 YYYY-MM-DD").optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "to 必须是 YYYY-MM-DD").optional(),
  timezone: z.string().min(1).max(64),
  conversations: z.array(z.object({
    conversationId: z.string().min(1).max(180),
    contactName: z.string().max(180).default(""),
    contactPhone: z.string().max(40).default(""),
    priorActivityId: z.string().max(180).optional(),
    append: z.boolean().optional(),
    messages: z.array(z.object({
      direction: z.enum(["inbound", "outbound"]),
      occurredAt: z.string().min(1).max(40),
      body: z.string().max(8_000).default("")
    })).max(500).default([])
  })).max(MAX_CONVERSATIONS_PER_BATCH).default([])
});

export interface FollowupSyncOutcome {
  conversationId: string;
  contactName: string;
  contactPhone: string;
  messageCount: number;
  kind: "customer" | "lead" | "skipped";
  status: "written" | "existing" | "failed" | "skipped";
  customerId: string | null;
  leadId: string | null;
  activityId: string | null;
  /** 写进跟进的内容（基础统计，或补全已完成的 AI 摘要）。 */
  summary: string;
  error: string | null;
  /** 号码命中了几个客户；>1 = 歧义未写入。 */
  ambiguousWith: number;
  /** true = 基础跟进已写入、AI 总结在后台补全中（两段式的第一段完成）。 */
  pending: boolean;
  /**
   * true = 这条是**追加**的新记录（用户勾了一个已同步的会话），不是改写原来那条。
   * 计数上它不能算「跳过」，否则界面会显示「已同步的又被跳过」，正好和用户的动作相反。
   */
  appended?: boolean;
  /** 兼容旧字段：语义并入 pending（基础内容不算「未整理」，它有统计价值）。恒 false。 */
  uncurated: boolean;
}

export interface FollowupSyncDispatchResult {
  /** 本轮基础写入使用的引擎标识；后台补全由 CLI（优先）或 CRM 配置模型接手。 */
  engine: "cli" | "ai" | "none";
  /** 后台补全将使用的模型（CLI 档即 CLI_SUMMARY_MODEL）。 */
  model: string;
  /** 整轮级失败原因（只有基础写入失败这类硬故障），插件据此把整轮标 partial。 */
  failures: string[];
  /** 语义并入 pending：恒 0，保留字段兼容插件旧展示。 */
  uncurated: number;
  curationReason: string;
  notificationSent: boolean;
  /** 本轮进入后台补全队列的会话数。 */
  refineQueued: number;
  outcomes: FollowupSyncOutcome[];
}

export interface FollowupSyncDeps {
  /**
   * 「我的」客户列表（与 GET /api/customers scope=mine 同口径，由 server.ts 注入 ownedCustomersFor）。
   * `company` 只给预演用（列表里要显示「→ 客户 某某公司」），不参与匹配。
   */
  customersOf: (user: SessionUser) => Array<{ id: string; company?: string; whatsapp?: string; whatsappPhone?: string }>;
  /**
   * 「我的」线索列表。可选 —— 不注入时预览/run 认不出手动加的线索（退回原来的建线索逻辑），
   * 但绝不因此报错。server.ts 注入时要带上 phone / externalId 供按号码比对。
   */
  leadsOf?: (user: SessionUser) => Array<{ id: string; phone?: string; whatsapp?: string; externalId?: string; convertedCustomerId?: string; ownerId?: string }>;
  /** 该用户启用的 AI 模型配置（server.ts 注入 getAiConfig(user)），null = 没配。后台补全的降级档。 */
  aiConfig: (user: SessionUser) => AiModelConfig | null;
  /** 线索创建（server.ts 注入 createLeadFromSource 的包装，保持幂等语义）。 */
  createLead: (user: SessionUser, input: Record<string, unknown>) => { lead: { id: string }; duplicate: boolean };
  /** 本机 CLI 调用（默认 cli-ai.ts::runCliSummary；回测注入假实现，可直接回字符串）。 */
  cliRun?: (prompt: string) => Promise<string | { text: string; model?: string }>;
  /** CRM 配置模型调用（回测注入点）。 */
  aiCall?: typeof callAiModel;
  /** 后台补全调度（默认内存队列异步跑；回测传同步执行器以便断言终态）。 */
  enqueueRefine?: (task: RefineTask) => void;
  clock?: () => Date;
}

/** 一条后台补全任务：基础跟进已写入，等 AI 摘要回来改写同一条记录。 */
export interface RefineTask {
  user: SessionUser;
  runDate: string;
  conversation: FollowupSyncConversationInput;
  /**
   * 改写目标：customer → customerActivities[recordId]；
   * lead → leads[recordId].inquiryContent（当天首次建线索）；
   * lead_activity → leadActivities[recordId].content（已同步线索上追加的那一条）。
   */
  kind: "customer" | "lead" | "lead_activity";
  recordId: string;
  config: AiModelConfig | null;
}

interface Refinement {
  summary: string;
  /** "cli" | "ai"：哪个引擎出了这份摘要；失败保留基础内容时不改写。 */
  engine: "cli" | "ai";
  model: string;
}

function recordOfPromptError(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}

/** 解析模型/CLI 返回的 JSON 摘要；worthRecording=false 或空摘要返回 null（保留基础内容）。 */
function parseRefinement(raw: string): Refinement | null {
  const parsed = summarySchema.parse(extractJsonObject(raw));
  const summary = sanitizeSummary(parsed.summary);
  if (parsed.worthRecording === false || !summary) return null;
  return { summary, engine: "ai", model: "" };
}

/**
 * 后台补全的单次尝试：**本机 CLI 优先**，失败退 CRM 配置的 AI 模型。
 * 两个引擎吃同一份提示词（buildSummaryPrompt 的 JSON 约定）。
 * 返回 null = 引擎判断无需补全（保留基础内容）；抛错 = 两个引擎都没出摘要。
 */
async function refineOnce(task: RefineTask, deps: FollowupSyncDeps): Promise<Refinement | null> {
  const prompt = buildSummaryPrompt({
    contactName: task.conversation.contactName,
    contactPhone: task.conversation.contactPhone,
    day: task.runDate,
    messages: task.conversation.messages
  });
  let cliFailure: unknown = null;
  try {
    // 默认按团队「AI 执行设置」选 CLI（WorkBuddy / Codex，首选的没装就用另一个）
    const output = deps.cliRun ? await deps.cliRun(prompt) : await runCliSummary(prompt, { teamId: task.user.teamId });
    const parsed = parseRefinement(typeof output === "string" ? output : output.text);
    const cliModel = typeof output === "string" ? CLI_SUMMARY_MODEL : output.model || CLI_SUMMARY_MODEL;
    return parsed ? { ...parsed, engine: "cli", model: cliModel } : null;
  } catch (error) {
    cliFailure = error;
  }
  const aiReady = Boolean(task.config?.enabled && task.config.apiKey && task.config.baseUrl && task.config.model);
  if (!aiReady || !task.config) {
    throw cliFailure instanceof Error ? cliFailure : new Error(String(cliFailure));
  }
  const raw = await (deps.aiCall ?? callAiModel)(task.config, prompt, 12_000, undefined, SUMMARY_TIMEOUT_MS);
  const parsed = parseRefinement(raw);
  return parsed ? { ...parsed, engine: "ai", model: task.config.model } : null;
}

/** 同一条基础跟进只允许一个补全在跑（重跑同步会复用 priorActivityId）。 */
const inFlightRefines = new Set<string>();

/**
 * 执行一条补全任务并**改写原记录**（跟进 content / 线索 inquiryContent）。
 * 失败只落日志：基础内容已经可用，绝不让后台故障倒灌同步结果。
 * 导出供回测同步驱动（生产路径走 defaultEnqueueRefine）。
 */
export async function executeRefineTask(task: RefineTask, deps: FollowupSyncDeps): Promise<void> {
  if (inFlightRefines.has(task.recordId)) return;
  inFlightRefines.add(task.recordId);
  try {
    const refinement = await refineOnce(task, deps);
    if (!refinement) {
      console.log(`[followup-refine] ${task.recordId} 引擎判断无需补全，保留基础内容`);
      return;
    }
    const store = getStore();
    const content = buildActivityContent(task.runDate, refinement.summary);
    if (task.kind === "customer") {
      const activity = store.customerActivities.find((item) => item.id === task.recordId);
      if (!activity) return;
      activity.content = content;
      activity.updatedAt = new Date().toISOString();
      activity.editedBy = task.user.id;
    } else if (task.kind === "lead_activity") {
      // 追加在**已有线索**上的那条跟进记录：只改这一条，线索的询盘内容不动。
      const activity = store.leadActivities.find((item) => item.id === task.recordId);
      if (!activity) return;
      activity.content = content;
    } else {
      const lead = store.leads.find((item) => item.id === task.recordId);
      if (!lead) return;
      lead.inquiryContent = content;
    }
    await store.persist().catch((error) => console.error("whatsapp followup refine persist failed:", error));
    console.log(`[followup-refine] ${task.recordId} 补全完成（${refinement.engine} ${refinement.model}，${refinement.summary.length} 字）`);
  } catch (error) {
    // 保留基础内容：跟进历史里已有统计信息，AI 失败只是「没有更漂亮的总结」，不是数据事故。
    console.error(`[followup-refine] ${task.recordId} 补全失败，保留基础内容：`, recordOfPromptError(error));
  } finally {
    inFlightRefines.delete(task.recordId);
  }
}

/**
 * 默认的补全调度：内存队列，逐条串行（CLI 单次 ~10s，一批 5 个会话一分钟内跑完）。
 * 队列在进程内存里——进程重启丢掉的是「补全」，不是「跟进」：基础内容已经落库。
 */
const refineQueue: RefineTask[] = [];
let refineDraining = false;

function defaultEnqueueRefine(task: RefineTask, deps: FollowupSyncDeps): void {
  refineQueue.push(task);
  if (refineDraining) return;
  refineDraining = true;
  setImmediate(() => {
    void (async () => {
      try {
        while (refineQueue.length) {
          const next = refineQueue.shift();
          if (!next) break;
          await executeRefineTask(next, deps);
        }
      } finally {
        refineDraining = false;
      }
    })();
  });
}

/** 客户在号码索引里的形状。`company` 只用于预演展示，不参与匹配。 */
export interface FollowupCustomerRef {
  id: string;
  company?: string;
  whatsapp?: string;
  whatsappPhone?: string;
}

/**
 * 号码（归一化 `+数字`）→ 客户。
 *
 * run 与 preview **共用这一份**：预演说「会更新客户 A」、实际却写成线索或跳过，
 * 是最伤信任的一种不一致 —— 两处各写一遍必然漂移。
 */
export function indexCustomersByPhone(customers: FollowupCustomerRef[]): Map<string, FollowupCustomerRef[]> {
  const index = new Map<string, FollowupCustomerRef[]>();
  for (const customer of customers) {
    for (const raw of [customer.whatsappPhone, customer.whatsapp]) {
      const key = normalizePhone(raw);
      if (!key) continue;
      const bucket = index.get(key) ?? [];
      if (!bucket.some((item) => item.id === customer.id)) bucket.push(customer);
      index.set(key, bucket);
    }
  }
  return index;
}

/**
 * 按号码找「用户已经加进 CRM 的线索」（手动建的 / 其它渠道来的）。
 *
 * 为什么不能只靠 createLead 的幂等键 `(owner, channel, externalId)`：那个键只认
 * 本同步器自己建的线索（`externalId = whatsapp:+号码`）。用户**手动加**的线索没有
 * 这个 externalId，createLead 会当成全新线索再建一条 —— 正是要避免的重复。
 * 所以退一步按号码归一后比对 `phone` / `whatsapp` / `externalId`，认出「这个人已经在线索里」。
 * 已转成客户的线索不算（customer 分支会先命中）。
 *
 * owner 一致才算「我的线索」；老数据/回测 mock 没有 ownerId 时放行（不能因此漏判）。
 */
export function findLeadByPhone(
  leads: Array<{ id: string; phone?: string; whatsapp?: string; externalId?: string; convertedCustomerId?: string; ownerId?: string }> | undefined,
  contactPhone: string,
  ownerId?: string
): { id: string } | null {
  const digits = normalizePhone(contactPhone).replace(/\D/gu, "");
  if (!digits) return null;
  const match = (leads ?? []).find((lead) => {
    if (lead.convertedCustomerId) return false;
    if (ownerId && lead.ownerId && lead.ownerId !== ownerId) return false;
    const leadDigits = normalizePhone(lead.phone || lead.whatsapp || "").replace(/\D/gu, "");
    if (leadDigits && leadDigits === digits) return true;
    const ext = String(lead.externalId || "");
    return ext.startsWith("whatsapp:") && ext.slice("whatsapp:".length).replace(/\D/gu, "") === digits;
  });
  return match ? { id: match.id } : null;
}

/**
 * 这条线索最后一次「自动同步」跟进的写入时刻（毫秒），没有则 0。
 *
 * 只认带 marker 前缀的记录 —— 人工跟进不能当「这批已同步过」，否则用户亲自跟过一次
 * 就把后续自动同步全挡掉了。用它和这批消息的最后时刻比对来去重：
 * 上次同步时间已经覆盖这批消息 → 不再追加，避免同一次聊天被写两遍。
 */
export function lastAutoSyncAt(
  leadId: string,
  leadActivities: Array<{ leadId: string; content: string; createdAt: string }> | undefined
): number {
  let last = 0;
  for (const activity of leadActivities ?? []) {
    if (activity.leadId !== leadId) continue;
    if (!String(activity.content || "").startsWith(`[${FOLLOWUP_MARKER_PREFIX}`)) continue;
    const stamp = new Date(activity.createdAt).getTime();
    if (Number.isFinite(stamp) && stamp > last) last = stamp;
  }
  return last;
}

/** 预演 payload：只有会话身份，没有消息正文 —— 「看一眼」不该把聊天记录再传一遍。 */
export const followupPreviewPayloadSchema = z.object({
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "runDate 必须是 YYYY-MM-DD"),
  conversations: z.array(z.object({
    conversationId: z.string().min(1).max(180),
    contactName: z.string().max(180).default(""),
    contactPhone: z.string().max(40).default("")
  })).max(MAX_CONVERSATIONS_PER_BATCH).default([])
});

/** 一个会话在 CRM 侧「会变成什么」。只读结论，不含任何正文。 */
export interface FollowupPreviewItem {
  conversationId: string;
  contactName: string;
  contactPhone: string;
  /** customer = 写入已有客户的跟进；lead = 新建线索；ambiguous = 号码对应多个客户，同步会跳过。 */
  match: "customer" | "lead" | "ambiguous";
  customerId: string | null;
  /** 命中客户时是客户公司名（客户没填公司则为空串）。 */
  customerName: string;
  /** 给人看的一句话，直接显示在列表行上。 */
  note: string;
  /**
   * match=lead 时，若这个号码其实已经是一条 CRM 线索（用户手动加的），这里带出它的 id。
   * 同步时据此走「追加线索跟进」而不是「新建线索」。空串 = 确实要新建线索。
   */
  existingLeadId?: string;
}

/**
 * 预演：只回答「这一条会写成客户跟进、已有线索上加跟进、还是新建线索」。
 *
 * **不写库、不调模型、不留对接日志**。判据与 `runWhatsappFollowupSync` 完全一致
 * （共用 `indexCustomersByPhone` 与 `findLeadByPhone`），只是把「写」换成「说」。
 * 客户优先：先按号码找客户；找不到再看是不是已有线索；都没有才是新建线索。
 */
export function previewWhatsappFollowupSync(
  user: SessionUser,
  payload: { runDate: string; conversations: Array<{ conversationId: string; contactName: string; contactPhone: string }> },
  deps: Pick<FollowupSyncDeps, "customersOf" | "leadsOf">
): FollowupPreviewItem[] {
  const index = indexCustomersByPhone(deps.customersOf(user));
  const leads = deps.leadsOf ? deps.leadsOf(user) : [];
  return payload.conversations.map((conversation) => {
    const matched = index.get(normalizePhone(conversation.contactPhone)) ?? [];
    const base = {
      conversationId: conversation.conversationId,
      contactName: conversation.contactName,
      contactPhone: conversation.contactPhone
    };
    if (matched.length > 1) {
      return { ...base, match: "ambiguous" as const, customerId: null, customerName: "", note: `CRM 里有 ${matched.length} 个客户用这个号码，同步会跳过，请先合并重复客户` };
    }
    if (matched.length === 1) {
      const customerName = String(matched[0].company || "").trim();
      return {
        ...base,
        match: "customer" as const,
        customerId: matched[0].id,
        customerName,
        note: customerName ? `写入客户「${customerName}」的跟进` : "写入已有客户的跟进"
      };
    }
    // 客户没命中，再看号码是不是已经是一条线索（用户手动加的那种）。
    // match 仍是 "lead" —— 插件侧只认 customer/lead/ambiguous，不能造新值；
    // 用 existingLeadId + note 把「加跟进、不新建」讲清楚。
    const existingLead = findLeadByPhone(leads, conversation.contactPhone, user.id);
    if (existingLead) {
      return {
        ...base, match: "lead" as const, customerId: null, customerName: "",
        existingLeadId: existingLead.id,
        note: "这个号码已经在 CRM 线索里，会追加一条线索跟进（不新建线索）"
      };
    }
    return { ...base, match: "lead" as const, customerId: null, customerName: "", note: "CRM 里没有这个号码，会新建一条线索" };
  });
}

function emptyOutcome(conversation: FollowupSyncConversationInput): FollowupSyncOutcome {
  return {
    conversationId: conversation.conversationId,
    contactName: conversation.contactName,
    contactPhone: conversation.contactPhone,
    messageCount: conversation.messages.length,
    kind: "skipped",
    status: "skipped",
    customerId: null,
    leadId: null,
    activityId: null,
    summary: "",
    error: null,
    ambiguousWith: 0,
    pending: false,
    uncurated: false
  };
}

function writeActivity(
  user: SessionUser,
  customerId: string,
  runDate: string,
  summary: string,
  priorActivityId: string | undefined,
  append = false
): { ok: boolean; activityId: string | null; error: string | null; appended: boolean } {
  const store = getStore();
  const customer = store.customers.find((item) => item.id === customerId);
  if (!customer) return { ok: false, activityId: null, error: "客户不存在", appended: false };
  const content = buildActivityContent(runDate, summary);
  /*
   * append 优先于改写。
   *
   * 定时任务的重跑必须改写（一条跟进只留一份当天汇总，否则每晚重跑一次就多一条）；
   * 但用户在清单里勾一个已同步的会话，意思是「这条我还要再记一次」，
   * 那时再把旧内容盖掉，等于他点了一下什么都没多出来。
   */
  if (priorActivityId && !append) {
    const activity = store.customerActivities.find(
      (item) => item.id === priorActivityId && item.customerId === customer.id
    );
    if (activity) {
      activity.content = content;
      activity.updatedAt = new Date().toISOString();
      activity.editedBy = user.id;
      return { ok: true, activityId: activity.id, error: null, appended: false };
    }
    // 记录可能已被人工撤销：退回新建，而不是把这一天的内容丢掉。
  }
  const activity = {
    id: `ca_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    customerId: customer.id,
    type: "whatsapp" as const,
    content,
    operatorId: user.id,
    nextReminder: "",
    createdAt: new Date().toISOString()
  };
  store.customerActivities.unshift(activity);
  return { ok: true, activityId: activity.id, error: null, appended: append };
}

/**
 * 未匹配到客户的号码 → 线索。幂等交给 `createLeadFromSource`（按 owner+channel+externalId）。
 * `externalId` 不带日期 —— 线索是「这个人是谁」，一个号码只该有一条。
 */
function leadInput(conversation: FollowupSyncConversationInput, runDate: string, summary: string): Record<string, unknown> {
  const phone = normalizePhone(conversation.contactPhone);
  return {
    company: conversation.contactName?.trim() || phone || "WhatsApp 未知联系人",
    contact: conversation.contactName?.trim() || "",
    phone: phone || conversation.contactPhone,
    source: FOLLOWUP_LEAD_SOURCE,
    sourceType: "inbound",
    sourceChannel: FOLLOWUP_LEAD_CHANNEL,
    externalId: leadExternalId(conversation.contactPhone),
    inquiryContent: `${followupMarker(runDate)} ${summary}`.slice(0, 20_000),
    // 「平台发生时间」用**这段对话最后一条消息的真实时刻**，而不是当天零点：
    // 线索详情里那一栏就在客户旅程旁边，用户拿它对照 WhatsApp 上的时间，差一小时以上
    // 都会被当成同步不准（原来写的是 runDate 00:00Z，东八区显示成 08:00，跟聊天时间对不上）。
    // 一条时间都解析不出来时退回当天零点，至少日期是对的。
    occurredAt: lastMessageAt(conversation.messages) || new Date(`${runDate}T00:00:00.000Z`).toISOString(),
    remark: `WhatsApp 自动同步生成，来源号码 ${phone || conversation.contactPhone}`
  };
}

/**
 * 给**已存在的线索**追加一条跟进记录。
 *
 * 与 `createLeadFromSource` 里那条「线索创建」系统记录不同：这条是沟通记录，
 * 用户在「线索详情 → 跟进记录」里看得到，撤销也是逐条删。
 * 内容同样带 `[WhatsApp 自动同步 YYYY-MM-DD]` 前缀，人工写的记录不会被混淆。
 */
function appendLeadActivity(
  user: SessionUser,
  leadId: string,
  runDate: string,
  summary: string
): { id: string; content: string } {
  const store = getStore();
  const lead = store.leads.find((item) => item.id === leadId);
  const activity = {
    id: `la_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    leadId,
    type: "whatsapp" as const,
    content: buildActivityContent(runDate, summary),
    operatorId: user.id,
    nextFollowAt: lead?.nextFollowAt ?? "",
    createdAt: new Date().toISOString()
  };
  store.leadActivities.unshift(activity);
  if (lead) lead.lastActivityAt = "刚刚";
  return { id: activity.id, content: activity.content };
}

/** 站内信（与 POST /api/internal-messages/system 同库同幂等键规则，直写省一次 HTTP）。 */
function notify(
  user: SessionUser,
  payload: FollowupSyncPayload,
  result: { outcomes: FollowupSyncOutcome[]; refineQueued: number; curationReason: string },
  clock: () => Date
): boolean {
  const store = getStore();
  const idempotencyKey = `whatsapp-followup-sync:${payload.runDate}`;
  if (store.internalMessages.some((item) => item.recipientId === user.id && item.idempotencyKey === idempotencyKey)) {
    return true;
  }
  const written = result.outcomes.filter((outcome) => outcome.status === "written" || outcome.status === "existing");
  const customers = written.filter((outcome) => outcome.kind === "customer");
  const newLeads = written.filter((outcome) => outcome.kind === "lead" && outcome.status === "written");
  // 已同步的线索被再勾一次时追加的跟进记录：它不是新线索，但确实是新记录，得让人看见。
  const appendedLeads = result.outcomes.filter((outcome) => outcome.kind === "lead" && outcome.appended);
  const warnings = result.outcomes.filter((outcome) => outcome.ambiguousWith > 1 || outcome.status === "failed");
  const pendingLines = result.outcomes.filter((outcome) => outcome.pending).slice(0, 20)
    .map((outcome) => ` · ${outcome.contactName || "（无联系人名）"}（${outcome.contactPhone || "号码未知"}） ${outcome.messageCount} 条消息`);

  const content = [
    `${rangeSpanLabel({ from: payload.from, to: payload.to }) ? `同步区间：${rangeSpanLabel({ from: payload.from, to: payload.to })}` : `同步时间：${payload.runDate}`}（${payload.timezone}）`,
    `扫描会话 ${result.outcomes.length} 个，共 ${result.outcomes.reduce((total, outcome) => total + outcome.messageCount, 0)} 条消息`,
    "",
    `已写入客户跟进（${customers.length}）`,
    ...(customers.slice(0, 20).map((outcome) => ` · ${outcome.contactName || "（无联系人名）"}（${outcome.contactPhone || "号码未知"}） ${outcome.messageCount} 条消息${outcome.appended ? "（已同步过，追加一条）" : ""}\n   ${outcome.summary}`)),
    "",
    `新建线索（${newLeads.length}）—— CRM 里没有对应客户，请认领或补充资料`,
    ...(newLeads.slice(0, 20).map((outcome) => ` · ${outcome.contactPhone || "号码未知"}（联系人 "${outcome.contactName || "无"}"） ${outcome.messageCount} 条消息\n   ${outcome.summary}`)),
    ...(appendedLeads.length
      ? ["", `已同步线索上追加跟进（${appendedLeads.length}）—— 线索不重复建，跟进记录多一条`, ...appendedLeads.slice(0, 20).map((outcome) => ` · ${outcome.contactName || "（无联系人名）"}（${outcome.contactPhone || "号码未知"}） ${outcome.messageCount} 条消息\n   ${outcome.summary}`)]
      : []),
    ...(result.refineQueued
      ? ["", `AI 进展总结后台补全中（${result.refineQueued}）—— ${result.curationReason}，完成后自动更新对应跟进/线索`, ...pendingLines]
      : []),
    ...(warnings.length
      ? ["", `需要注意（${warnings.length}）`, ...warnings.slice(0, 20).map((outcome) => outcome.ambiguousWith > 1
        ? ` · ${outcome.contactPhone} 同时匹配到 ${outcome.ambiguousWith} 个客户，已跳过未写入，请先合并 CRM 里的重复客户`
        : ` · ${outcome.contactName || outcome.contactPhone}：${outcome.error}`)]
      : [])
  ].join("\n").slice(0, MAX_NOTIFICATION_CHARS);

  const subject = result.refineQueued
    ? `WhatsApp 同步：${customers.length} 个客户已更新跟进（AI 总结补全中），${newLeads.length} 个新线索待认领`
    : `WhatsApp 同步：${customers.length} 个客户已更新跟进，${newLeads.length} 个新线索待认领`;

  const now = clock().toISOString();
  const message = {
    id: `msg_${randomUUID()}`,
    threadId: `communication_${randomUUID()}`,
    senderId: user.id,
    recipientId: user.id,
    teamId: user.teamId,
    type: "system" as const,
    subject: subject.slice(0, 180),
    content,
    relatedType: "message" as const,
    relatedId: "",
    idempotencyKey,
    readAt: "",
    createdAt: now,
    updatedAt: now
  };
  store.internalMessages.unshift(message);
  return true;
}

/**
 * 跑一批同步。**永不因为单个会话失败而整轮失败**；调用方（插件）负责 runs/items 记账。
 * 本函数只做零延迟的基础写入，AI 摘要交给后台补全队列——这是 2026-10-15 用户拍板的
 * 「先接进来（即时可见），CLI 总结后再补全」两段式体验。
 */
export async function runWhatsappFollowupSync(
  user: SessionUser,
  payload: FollowupSyncPayload,
  deps: FollowupSyncDeps
): Promise<FollowupSyncDispatchResult> {
  const clock = deps.clock ?? (() => new Date());
  const store = getStore();
  const customersByPhone = indexCustomersByPhone(deps.customersOf(user));

  const config = deps.aiConfig(user);
  const outcomes: FollowupSyncOutcome[] = [];
  const failures: string[] = [];
  let refineQueued = 0;

  for (const conversation of payload.conversations.slice(0, MAX_CONVERSATIONS_PER_BATCH)) {
    const outcome = emptyOutcome(conversation);
    try {
      const matched = customersByPhone.get(normalizePhone(conversation.contactPhone)) ?? [];
      if (matched.length > 1) {
        // 多命中是数据质量问题：暴露它而不是猜一个。
        outcome.ambiguousWith = matched.length;
        outcome.kind = "skipped";
        outcome.status = "skipped";
        outcome.error = `CRM 里有 ${matched.length} 个客户使用了这个号码，请先合并重复客户`;
      } else if (matched.length === 1) {
        // 第一段：零延迟基础写入（统计内容，不含原文、不调模型）。
        const basic = basicFollowupSummary(conversation, payload.timezone, { from: payload.from, to: payload.to });
        const written = writeActivity(user, matched[0].id, payload.runDate, basic, conversation.priorActivityId, conversation.append === true);
        outcome.kind = "customer";
        outcome.customerId = matched[0].id;
        outcome.activityId = written.activityId;
        outcome.status = written.ok ? "written" : "failed";
        outcome.appended = written.appended;
        outcome.summary = basic;
        if (!written.ok) outcome.error = written.error;
        // 第二段：有业务内容才进后台补全（寒暄的轻互动模板已是终态，没有编造空间）。
        if (written.ok && hasRecordableContent(conversation.messages) && written.activityId) {
          const task: RefineTask = {
            user, runDate: payload.runDate, conversation,
            kind: "customer", recordId: written.activityId, config
          };
          (deps.enqueueRefine ?? ((t: RefineTask) => defaultEnqueueRefine(t, deps)))(task);
          refineQueued += 1;
          outcome.pending = true;
        }
      } else {
        const basic = basicFollowupSummary(conversation, payload.timezone, { from: payload.from, to: payload.to });
        outcome.summary = basic;
        /*
         * 用户已经把这个号码手动加在 CRM 线索里 —— 这是同步前要先认出来的情况。
         *
         * 两条红线（用户 2026-11-30 拍板）：
         *   1. 不能再建线索 —— 人已经在线索里了，createLead 的幂等键认不出手动线索，
         *      会再建一条重复的；
         *   2. 不能写客户跟进 —— 它压根不是客户，是线索。
         * 正确动作只有一个：**追加一条线索跟进**（leadActivity），线索本身不动。
         *
         * 去重：比对这条线索最后一次自动同步的时间。若那次同步已经覆盖到这批消息
         * 的最后一条（lastSyncAt >= 最后消息时刻），说明同一次聊天已经记过，跳过；
         * 用户主动勾选（append）时例外 —— 那是明确要「再记一笔」。
         */
        const leadPool = deps.leadsOf ? deps.leadsOf(user) : (store.leads ?? []);
        const existingLead = findLeadByPhone(leadPool, conversation.contactPhone, user.id);
        if (existingLead) {
          outcome.kind = "lead";
          outcome.leadId = existingLead.id;
          const lastSyncAt = lastAutoSyncAt(existingLead.id, store.leadActivities);
          const lastMsgAt = new Date(lastMessageAt(conversation.messages)).getTime();
          const alreadyCovered = !conversation.append && lastSyncAt > 0
            && Number.isFinite(lastMsgAt) && lastSyncAt >= lastMsgAt;
          if (alreadyCovered) {
            outcome.status = "existing";
          } else {
            const activity = appendLeadActivity(user, existingLead.id, payload.runDate, basic);
            outcome.activityId = activity.id;
            outcome.status = "existing";
            outcome.appended = true;
            if (hasRecordableContent(conversation.messages)) {
              const task: RefineTask = {
                user, runDate: payload.runDate, conversation,
                kind: "lead_activity", recordId: activity.id, config
              };
              (deps.enqueueRefine ?? ((t: RefineTask) => defaultEnqueueRefine(t, deps)))(task);
              refineQueued += 1;
              outcome.pending = true;
            }
          }
        } else {
          // 号码既不是客户、也不是已有线索 → 维持原逻辑：新建线索（幂等键不带日期）。
          const ingested = deps.createLead(user, leadInput(conversation, payload.runDate, basic));
          outcome.kind = "lead";
          outcome.leadId = ingested.lead?.id ?? null;
          /*
           * 线索本身幂等（一个人只有一条线索），但「跟进记录」可以累积。
           *
           * 用户勾了一个已同步的线索再推，要的是「今天这次沟通再记一笔」，
           * 不是「把线索的询盘内容整段换掉」——所以这里追加一条 leadActivity，
           * 原有的 inquiryContent 与历史跟进一字不改。
           */
          const appended = Boolean(ingested.duplicate && conversation.append === true && ingested.lead?.id);
          if (appended && ingested.lead) {
            const activity = appendLeadActivity(user, ingested.lead.id, payload.runDate, basic);
            outcome.activityId = activity.id;
            outcome.status = "existing";
            outcome.appended = true;
            if (hasRecordableContent(conversation.messages)) {
              const task: RefineTask = {
                user, runDate: payload.runDate, conversation,
                kind: "lead_activity", recordId: activity.id, config
              };
              (deps.enqueueRefine ?? ((t: RefineTask) => defaultEnqueueRefine(t, deps)))(task);
              refineQueued += 1;
              outcome.pending = true;
            }
          } else {
            outcome.status = ingested.duplicate ? "existing" : "written";
            if (ingested.lead?.id && hasRecordableContent(conversation.messages)) {
              const task: RefineTask = {
                user, runDate: payload.runDate, conversation,
                kind: "lead", recordId: ingested.lead.id, config
              };
              (deps.enqueueRefine ?? ((t: RefineTask) => defaultEnqueueRefine(t, deps)))(task);
              refineQueued += 1;
              outcome.pending = true;
            }
          }
        }
      }
    } catch (error) {
      outcome.status = "failed";
      outcome.error = error instanceof Error ? error.message : "处理失败";
    }
    if (outcome.status === "failed" && outcome.error) {
      failures.push(`${conversation.contactName || conversation.contactPhone}：${outcome.error}`);
    }
    outcomes.push(outcome);
  }

  void store.persist().catch((error) => console.error("whatsapp followup sync persist failed:", error));
  const curationReason = refineQueued
    ? "AI 进展总结后台补全中（本机 CLI 优先，失败退 CRM 配置模型）"
    : "";
  const notificationSent = outcomes.length
    ? notify(user, payload, { outcomes, refineQueued, curationReason }, clock)
    : false;
  return {
    engine: refineQueued ? "cli" : "none",
    model: refineQueued ? CLI_SUMMARY_MODEL : "",
    failures,
    uncurated: 0,
    curationReason,
    notificationSent,
    refineQueued,
    outcomes
  };
}
