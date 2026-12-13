import type {
  ChatMessage,
  Conversation,
  FollowupSyncEngine,
  FollowupSyncItem,
  FollowupSyncRun,
  FollowupSyncRunResult
} from "../../shared/types.js";
import { Repository } from "../db/repository.js";
import { crmIdentityToken, normalizePhone } from "./crm-client.js";
import { localDate, nextDaily } from "./time-zone.js";

/**
 * WhatsApp 对话 → CRM 客户跟进自动同步（docs/WHATSAPP-FOLLOWUP-SYNC-DESIGN.md）。
 *
 * 2026-10-15 用户拍板「**结论在 CRM 做**」后，这个服务瘦身为三件事：
 * 扫描会话库 → 打包当天消息推给 CRM → 记录运行明细。
 * 客户匹配、跟进结论生成（CRM 自己配置的 AI 模型）、写跟进/线索、站内信
 * 全部在 CRM 侧 `POST /api/whatsapp/followup-sync` 完成（见
 * `backend/src/whatsapp-followup-sync.ts`）——插件不再自己调模型，也不再写 CRM。
 *
 * 不变的约束：
 * 1. **只传库里的消息，原文不落 CRM 库**（CRM 只写整理过的结论）；
 * 2. **单个会话失败不拖垮整轮**，每个会话都有明细（含跳过）；
 * 3. 同一天重跑仍是「改写」：priorActivityId 随包带上，CRM 走 PATCH；
 * 4. 定时仍由插件 tick 驱动（常驻进程可靠，扩展的 chrome.alarms 不可靠）。
 */

/** 单次运行最多处理多少个会话。防某天消息爆量时一轮跑几十分钟。 */
const MAX_CONVERSATIONS_PER_RUN = 30;
/** 每批推给 CRM 的会话数：单批请求时长有界，批内失败不跨批。 */
const CONVERSATIONS_PER_BATCH = 5;
/** 单批请求超时。CRM 侧逐会话调模型（各 45s 上限），本机进程给足余量。 */
const DISPATCH_TIMEOUT_MS = 180_000;

/** CRM 返回的逐会话明细（backend/src/whatsapp-followup-sync.ts 的 FollowupSyncOutcome）。 */
export interface FollowupSyncDispatchOutcome {
  conversationId: string;
  contactName: string;
  contactPhone: string;
  messageCount: number;
  kind: FollowupSyncItem["kind"];
  status: FollowupSyncItem["status"];
  customerId: string | null;
  leadId: string | null;
  activityId: string | null;
  summary: string;
  error: string | null;
  ambiguousWith: number;
  /** true = 基础跟进已写入、AI 总结在 CRM 后台补全中（两段式，2026-10-15 起）。 */
  pending?: boolean;
  /** true = 这条是「已同步过、又被勾选后新增」的记录（CRM 回传）。 */
  appended?: boolean;
  uncurated: boolean;
}

export interface FollowupSyncDispatchResult {
  engine: FollowupSyncEngine;
  model: string;
  failures: string[];
  /** 兼容旧字段：恒 0（占位口径已废弃）。 */
  uncurated: number;
  curationReason: string;
  notificationSent: boolean;
  /** 本轮进入 CRM 后台补全队列的会话数。 */
  refineQueued?: number;
  outcomes: FollowupSyncDispatchOutcome[];
}

export type FollowupSyncDispatcher = (payload: {
  runId: string;
  runDate: string;
  /** 区间起点。等于 `runDate` 时就是「当天」（默认语义）。 */
  from: string;
  to: string;
  timezone: string;
  conversations: Array<{
    conversationId: string;
    contactName: string;
    contactPhone: string;
    priorActivityId?: string;
    /** true = 这一条是用户主动勾选的已同步会话，CRM 要**新增**一条跟进而不是改写。 */
    append?: boolean;
    messages: Array<{ direction: "inbound" | "outbound"; occurredAt: string; body: string }>;
  }>;
}) => Promise<FollowupSyncDispatchResult>;

/** 回测注入点：默认实现把包 POST 给 CRM。 */
export interface FollowupSyncOptions {
  dispatch?: FollowupSyncDispatcher;
}

/** 系统消息、空消息、已撤回都不进摘要 —— 它们不是「聊了什么」。 */
export function isSummarizable(message: ChatMessage): boolean {
  if (message.messageType === "system") return false;
  if (message.revokedAt) return false;
  return Boolean(String(message.body ?? "").trim());
}

/** 挑出「业务员所在时区里的那一天」的消息。 */
export function selectDayMessages(messages: ChatMessage[], timezone: string, runDate: string): ChatMessage[] {
  return selectRangeMessages(messages, timezone, runDate, runDate);
}

/** 日期区间（含首尾，`YYYY-MM-DD`，业务员时区的自然日）。 */
export interface FollowupSyncRange {
  from: string;
  to: string;
  /**
   * 这一轮按哪个时区划自然日（可选）。
   *
   * 为什么让扩展可以指定：扩展侧是**按浏览器时区**筛消息的（它看到的行内时刻就是本机墙上时间），
   * 而这里默认按 `settings.timezone`（写死的 Asia/Shanghai）归类。两边不一致时，
   * 边界那几个小时的消息会在扩展里算「今天」、到这里算「昨天」，被静默丢掉 ——
   * 正好是「明明聊了却没进清单」的一种。让它传、由这里夹一次，两边口径才对得上。
   */
  timezone?: string;
}

/** 区间上限：再宽就不像「补今天」，而像抓全库了。扩展侧也有同样的上限，这里再兜一次。 */
const MAX_RANGE_DAYS = 31;

/**
 * 只接受能被 `Intl` 真正解析的时区名，否则退回设置里的那个。
 *
 * 扩展是客户端，传一个 `"Mars/Base"` 不该让整轮同步 500；截断到 64 字符是防着有人拿它当信道。
 */
export function resolveTimezone(candidate: unknown, fallback: string): string {
  const text = String(candidate ?? "").trim().slice(0, 64);
  if (!text) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: text }).format(new Date());
    return text;
  } catch {
    return fallback;
  }
}

/**
 * 把外部传来的两个日期夹成合法区间。
 *
 * 三条底线：只认 `YYYY-MM-DD`（非法就退回今天）、颠倒的自动换回来、跨度超 31 天截到 31 天。
 * 夹在服务端做，是因为**扩展是客户端**——它传什么都不能成为「扫全库」的理由。
 */
export function normalizeRange(from: unknown, to: unknown, today: string): FollowupSyncRange {
  const shape = /^\d{4}-\d{2}-\d{2}$/u;
  // 形状对不等于日期存在：`2026-13-01` 能过正则，回读一次才知道它是不是真的一天。
  const valid = (value: unknown) => {
    const text = String(value ?? "").trim();
    if (!shape.test(text)) return false;
    const at = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
  };
  if (!valid(from) || !valid(to)) return { from: today, to: today };
  const left = String(from).trim();
  const right = String(to).trim();
  const [start, end] = left <= right ? [left, right] : [right, left];
  const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
  if (!Number.isFinite(span) || span <= MAX_RANGE_DAYS) return { from: start, to: end };
  const clipped = new Date(Date.parse(`${end}T00:00:00Z`) - MAX_RANGE_DAYS * 86_400_000);
  return { from: clipped.toISOString().slice(0, 10), to: end };
}

/** 挑出「业务员所在时区里、落在区间内」的消息。 */
export function selectRangeMessages(messages: ChatMessage[], timezone: string, from: string, to: string): ChatMessage[] {
  return messages.filter((message) => {
    if (!isSummarizable(message)) return false;
    const day = localDate(timezone, new Date(message.occurredAt));
    return day >= from && day <= to;
  });
}

/** 一次会话推给 CRM 前的打包结果。 */
interface PreparedConversation {
  conversation: Conversation;
  messages: ChatMessage[];
}

/** 预览列表里的一条会话。字段全部来自本地会话库，消息正文只取「最后一条」给人确认。 */
export interface FollowupSyncPreviewItem {
  conversationId: string;
  contactName: string;
  contactPhone: string;
  messageCount: number;
  inboundCount: number;
  outboundCount: number;
  lastMessageAt: string;
  /** 最后一条**客户**消息（列表里最有信息量的一行）；当天没有客户消息时为空串。 */
  lastInbound: string;
  /** 这条同步后会变成什么。unknown = CRM 未配置或预演失败，现场才能判断。 */
  match: "customer" | "lead" | "ambiguous" | "unknown";
  customerName: string;
  note: string;
  /**
   * 这一轮（`run_date = to`）**已经写过**这条会话的跟进/线索。
   *
   * 有了它，「今天聊了三个为什么只同步一个」这类问题才不用靠猜：
   * 界面可以直接说「已同步 1 个、待同步 2 个」，而不是让人对着同一个清单反复点。
   * 已同步的仍然可以勾 —— 勾了就是**新增一条跟进记录**（`append`），不是把原来那条盖掉。
   */
  synced: boolean;
  /** 上一次同步的时间（`followup_sync_items.created_at`）；没同步过为空串。 */
  syncedAt: string;
  /** 上一次同步落到哪里（写进客户跟进 / 建了新线索 / 线索本来就在）。 */
  syncedNote: string;
}

/** 预览结果：给扩展侧边栏画勾选列表用。 */
export interface FollowupSyncPreview {
  runDate: string;
  /** 这一轮读的是哪一段（`runDate === to`）。扩展用它把标题写成「11-23 ~ 11-25」。 */
  from: string;
  to: string;
  timezone: string;
  total: number;
  /** CRM 不可用时的原因（非空则每条的 match 都是 unknown）。 */
  crmNote: string;
  items: FollowupSyncPreviewItem[];
}

/** 预览里「最后一条消息」的截断长度：一行放得下，又不至于只剩省略号。 */
const PREVIEW_TEXT_CHARS = 140;

/**
 * 「已经同步过」那一行怎么写给人看。
 *
 * 只描述**已经发生的事**：时间 + 落到哪。不写「无需重复同步」这种指导语 ——
 * 已同步的仍然可以勾（改写同一条跟进），那是用户的选择，界面不该替他决定。
 */
function describeSyncedItem(item: FollowupSyncItem): string {
  const at = new Date(item.createdAt);
  const stamp = Number.isNaN(at.getTime())
    ? ""
    : ` ${at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
  // 追加过就照实说「追加」：它和「今天第一条」是两种历史，混着写会让人以为只有一条记录。
  if (item.status === "appended") {
    return item.kind === "lead"
      ? `已同步${stamp}：线索本来就在，追加了一条跟进`
      : `已同步${stamp}：追加了一条客户跟进`;
  }
  if (item.kind === "lead") return item.status === "existing" ? `已同步${stamp}：线索本来就在` : `已同步${stamp}：建了新线索`;
  if (item.kind === "customer") return `已同步${stamp}：写进客户跟进`;
  return `已同步${stamp}`;
}

export class FollowupSyncService {
  constructor(
    private readonly repository: Repository,
    private readonly crmBaseUrl: string,
    private readonly crmJwtSecret?: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly options: FollowupSyncOptions = {}
  ) {}

  get configured(): boolean {
    return Boolean(this.crmJwtSecret);
  }

  /** 读设置（含跟进同步那几列）。 */
  async settings(ownerUserId: string): Promise<import("../../shared/types.js").AutomationSettings> {
    return this.repository.getAutomationSettings(ownerUserId);
  }

  /**
   * 保存跟进同步设置。`enabled` 默认是关的，这里只负责存，不负责劝用户开。
   *
   * 关闭时把 `nextFollowupSyncAt` 一并置空：留着一个未来时刻会让界面显示
   * 「下次同步 19:00」而实际永远不会跑，是最容易让人误判状态的一种假信息。
   */
  async updateSettings(ownerUserId: string, input: { enabled: boolean; hour: number; minute: number; timezone: string }): Promise<import("../../shared/types.js").AutomationSettings> {
    // 先读一次：设置行是懒建的（`getAutomationSettings` 在缺行时才插），
    // 不读就直接 UPDATE 会更新 0 行——保存看起来成功、其实什么都没写。
    await this.repository.getAutomationSettings(ownerUserId);
    await this.repository.saveFollowupSyncSettings(ownerUserId, {
      enabled: input.enabled,
      hour: input.hour,
      minute: input.minute,
      nextAt: input.enabled ? nextDaily(input.hour, input.minute, input.timezone) : null
    });
    return this.repository.getAutomationSettings(ownerUserId);
  }

  /**
   * 定时入口（由 AutomationRhythmService 每分钟调一次）。
   *
   * 触发条件两个，任一成立即跑：
   * - `nextFollowupSyncAt` 已到期；
   * - 从未跑过（`lastFollowupSyncAt` 为空）且**本地时间已过设定时点** —— 这条是为了
   *   「用户下午 3 点才把开关打开、时点是 19:00 之前的 9:00」这种情况不至于要等到明天。
   */
  async runIfDue(ownerUserId: string): Promise<FollowupSyncRunResult | null> {
    const settings = await this.repository.getAutomationSettings(ownerUserId);
    if (!settings.followupSyncEnabled) return null;
    const now = this.clock();
    const due = Boolean(settings.nextFollowupSyncAt && new Date(settings.nextFollowupSyncAt).getTime() <= now.getTime())
      || (!settings.lastFollowupSyncAt && this.localHour(settings.timezone, now) >= settings.followupSyncHour);
    if (!due) return null;
    return this.run(ownerUserId, { trigger: "scheduled" });
  }

  private localHour(timezone: string, value: Date): number {
    return Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", hour12: false }).format(value));
  }

  async listRuns(ownerUserId: string, limit = 20): Promise<FollowupSyncRun[]> {
    return this.repository.listFollowupSyncRuns(ownerUserId, limit);
  }

  async listItems(runId: string, ownerUserId: string): Promise<FollowupSyncItem[]> {
    return this.repository.listFollowupSyncItems(runId, ownerUserId);
  }

  /**
   * 按 CRM activityId 取当次同步的对话文字版（跟进/旅程上点图标的供给端）。
   *
   * 原文一直在插件会话库里（这是唯一持久化的地方），这里只是按「那轮同步的
   * runDate + 时区」把当天消息挑出来回给 CRM —— 不新存一份数据。
   * 附件消息正文为空时用媒体文件名/类型占位，看的人知道「这里有个文件」。
   */
  async transcriptByActivity(ownerUserId: string, activityId: string): Promise<{
    activityId: string;
    runDate: string;
    timezone: string;
    contactName: string;
    contactPhone: string;
    messages: Array<{ direction: "inbound" | "outbound"; occurredAt: string; body: string; kind: string }>;
  } | null> {
    const item = await this.repository.findFollowupSyncItemByActivity(activityId, ownerUserId);
    if (!item) return null;
    const run = await this.repository.getFollowupSyncRun(item.runId, ownerUserId);
    const timezone = run?.timezone || "Asia/Shanghai";
    const runDate = run?.runDate || "";
    const all = await this.repository.listMessages(item.conversationKey, ownerUserId);
    const messages = selectDayMessages(all, timezone, runDate);
    return {
      activityId,
      runDate,
      timezone,
      contactName: item.contactName,
      contactPhone: item.contactPhone,
      messages: messages.map((message) => ({
        direction: message.direction,
        occurredAt: message.occurredAt,
        body: message.media?.fileName && !String(message.body ?? "").trim()
          ? `[${message.messageType === "file" || message.messageType === "image" || message.messageType === "video" || message.messageType === "audio" ? "文件" : "附件"}] ${message.media.fileName}`
          : String(message.body ?? ""),
        kind: message.messageType
      }))
    };
  }

  /**
   * 「同步今天」的第一步：**只读**列出今天有消息的会话。
   *
   * 原来点一下就把当天所有会话全写进 CRM，结果只有一句「写入跟进 3 · 新线索 2」——
   * 用户既没机会看清是哪几条，也没机会只要其中几条。这里先把「要同步什么」摊开，
   * 写入交给 `run(..., { conversationIds })`。
   *
   * 真正调 CRM 的只有一次（批量问「这些号码各自会变成客户还是线索」），
   * CRM 不可达时不阻断预览 —— 列表照样能勾，`match` 记 unknown 让界面说清楚。
   */
  async preview(ownerUserId: string, range?: { from?: string; to?: string; timezone?: string }): Promise<FollowupSyncPreview> {
    const settings = await this.repository.getAutomationSettings(ownerUserId);
    // 扩展按浏览器时区划的日期，这里就得按同一个时区归类，否则边界小时会被双方各算一天。
    const timezone = resolveTimezone(range?.timezone, settings.timezone);
    const today = localDate(timezone, this.clock());
    const { from, to } = normalizeRange(range?.from, range?.to, today);
    const runDate = to;
    const conversations = (await this.repository.listAutomationConversations(ownerUserId)).slice(0, MAX_CONVERSATIONS_PER_RUN);
    /*
     * 先读「这一轮已经写过谁」。
     *
     * 读失败**不拦预览**（列表本身还有用），但绝不能默默当成「都没同步过」——
     * 那会让人把已经写过的又勾一遍，还解释不清「为什么只有 1 个」。
     * 所以失败时留一句 `syncedNote`（见下），界面照实说「查不到同步记录」。
     */
    let priorByKey = new Map<string, FollowupSyncItem>();
    let syncedLookupError = "";
    try {
      const prior = await this.repository.listFollowupSyncItemsByRunDate(ownerUserId, runDate);
      priorByKey = new Map(prior.map((item) => [item.conversationKey, item]));
    } catch (error) {
      syncedLookupError = error instanceof Error ? error.message : "读取同步记录失败";
    }
    const items: FollowupSyncPreviewItem[] = [];
    for (const conversation of conversations) {
      const messages = selectRangeMessages(await this.repository.listMessages(conversation.id, ownerUserId), timezone, from, to);
      if (!messages.length) continue;
      const ordered = [...messages].sort((left, right) => new Date(left.occurredAt).getTime() - new Date(right.occurredAt).getTime());
      const inbound = ordered.filter((message) => message.direction === "inbound");
      const lastInbound = String(inbound.at(-1)?.body ?? "").trim();
      const conversationKey = this.conversationKey(conversation);
      const prior = priorByKey.get(conversationKey);
      // skipped / failed 都不算「已同步」：那一轮压根没写进去，界面不该说写好了。
      // appended 算 —— 那条确实写成功了，只是它是当天第二条。
      const done = Boolean(prior && (prior.status === "written" || prior.status === "existing" || prior.status === "appended"));
      items.push({
        conversationId: conversationKey,
        contactName: conversation.contactName || conversation.contactPhone,
        contactPhone: conversation.contactPhone,
        messageCount: ordered.length,
        inboundCount: inbound.length,
        outboundCount: ordered.length - inbound.length,
        lastMessageAt: ordered.at(-1)?.occurredAt ?? "",
        lastInbound: lastInbound.length > PREVIEW_TEXT_CHARS ? `${lastInbound.slice(0, PREVIEW_TEXT_CHARS)}…` : lastInbound,
        match: "unknown",
        customerName: "",
        note: "",
        synced: done,
        syncedAt: done ? prior!.createdAt : "",
        syncedNote: done ? describeSyncedItem(prior!) : ""
      });
    }
    if (!items.length) {
      return { runDate, from, to, timezone, total: 0, crmNote: syncedLookupError ? `同步记录读不到（${syncedLookupError}），下面不计「已同步」` : "", items };
    }
    const matched = await this.matchInCrm(ownerUserId, runDate, items, { from, to });
    const crmNote = [syncedLookupError ? `同步记录读不到（${syncedLookupError}），下面不计「已同步」` : "", matched.crmNote].filter(Boolean).join("；");
    return { runDate, from, to, timezone, total: items.length, crmNote, items: matched.items };
  }

  /**
   * 批量问 CRM：这些号码各自会写成客户跟进、新线索，还是因歧义跳过。
   *
   * 失败**不抛**：预演挂了不该让人连列表都看不到。fallback 是把每条的 match 记成
   * unknown 并附上原因 —— 同步时 CRM 还会自己判断一次，不是猜。
   */
  private async matchInCrm(
    ownerUserId: string,
    runDate: string,
    items: FollowupSyncPreviewItem[],
    range?: FollowupSyncRange
  ): Promise<{ items: FollowupSyncPreviewItem[]; crmNote: string }> {
    if (!this.crmJwtSecret) {
      return { items: items.map((item) => ({ ...item, note: "CRM 未配置签名密钥，无法预判" })), crmNote: "CRM 服务签名密钥未配置，无法预判客户/线索" };
    }
    try {
      const response = await fetch(`${this.crmBaseUrl}/api/whatsapp/followup-sync/preview`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${crmIdentityToken(this.crmJwtSecret, ownerUserId)}` },
        body: JSON.stringify({
          runDate,
          from: range?.from ?? runDate,
          to: range?.to ?? runDate,
          conversations: items.map((item) => ({
            conversationId: item.conversationId,
            contactName: item.contactName,
            contactPhone: item.contactPhone
          }))
        }),
        signal: AbortSignal.timeout(30_000)
      });
      const data = (await response.json().catch(() => ({}))) as { items?: Array<Record<string, unknown>>; message?: string };
      if (!response.ok) throw new Error(typeof data.message === "string" ? data.message : `HTTP ${response.status}`);
      const byId = new Map((data.items ?? []).map((row) => [String(row.conversationId ?? ""), row]));
      return {
        items: items.map((item) => {
          const row = byId.get(item.conversationId);
          if (!row) return { ...item, note: "CRM 没返回这条的判断，同步时现场判断" };
          const match = row.match === "customer" || row.match === "lead" || row.match === "ambiguous" ? row.match : "unknown";
          return {
            ...item,
            match,
            customerName: String(row.customerName ?? ""),
            note: String(row.note ?? "")
          };
        }),
        crmNote: ""
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "预演失败";
      return {
        items: items.map((item) => ({ ...item, note: "CRM 暂时连不上，同步时现场判断" })),
        crmNote: `CRM 预演失败（${message}），同步时会由 CRM 现场判断`
      };
    }
  }

  /**
   * 跑一次同步。**永不因为单个会话失败而整轮失败** ——
   * 一个号码写崩了不该让另外二十个客户的跟进也丢掉。失败逐条记进明细，整轮状态置 `partial`。
   *
   * `options.conversationIds` 非空时只同步这些会话（侧边栏勾选列表用）；不传 = 今天全部，
   * 定时任务走这条。先按勾选过滤再截断上限，所以勾选的会话不会被 30 个的名额挤掉。
   */
  async run(
    ownerUserId: string,
    options: { trigger: "scheduled" | "manual"; conversationIds?: string[]; range?: { from?: string; to?: string; timezone?: string } }
  ): Promise<FollowupSyncRunResult> {
    const settings = await this.repository.getAutomationSettings(ownerUserId);
    const now = this.clock();
    // 与 preview 同一口径：扩展按浏览器时区挑的消息，这里也按那个时区归类。
    // 时区还要跟着 run 存下去 —— 事后按 activityId 取原文时靠它把「那一天」再切一次。
    const timezone = resolveTimezone(options.range?.timezone, settings.timezone);
    const today = localDate(timezone, now);
    const { from, to } = normalizeRange(options.range?.from, options.range?.to, today);
    // run_date 记区间末日：同一天再同步就是改写那一轮（唯一键不变，不需要加列）。
    const runDate = to;
    const run = await this.repository.claimFollowupSyncRun({ ownerUserId, runDate, trigger: options.trigger, timezone });
    const failures: string[] = [];
    try {
      const libraryConversations = await this.repository.listAutomationConversations(ownerUserId);
      const only = new Set((options.conversationIds ?? []).map((id) => String(id ?? "").trim()).filter(Boolean));
      // 先按勾选过滤再截断：勾中的会话不该被「最多 30 个」的名额挤掉。
      const wanted = only.size
        ? libraryConversations.filter((conversation) => only.has(this.conversationKey(conversation)))
        : libraryConversations;
      const conversations = wanted.slice(0, MAX_CONVERSATIONS_PER_RUN);
      // 先把「今天有对话」的会话连消息一起挑出来，再决定要不要连 CRM。
      // 一个消息都没有的日子不该产生任何 CRM 请求，也不该建线索。
      const prepared: PreparedConversation[] = [];
      for (const conversation of conversations) {
        const messages = selectRangeMessages(await this.repository.listMessages(conversation.id, ownerUserId), timezone, from, to);
        if (messages.length) prepared.push({ conversation, messages });
      }

      /**
       * 已存在的今日明细：定时重跑时把 priorActivityId 带给 CRM，改写而不是再写一条。
       *
       * 但**用户勾选**是另一回事：清单里一个已同步的会话被勾上，意思是
       * 「这一条我还要再记一次」。这时给 `append: true`，CRM 新建一条跟进 / 线索跟进记录，
       * 原来那条一个字都不动。两者共用同一轮记录，靠 status=appended 区分。
       */
      const priorItems = new Map((await this.repository.listFollowupSyncItems(run.id, ownerUserId)).map((item) => [item.conversationKey, item]));
      const isDone = (item: FollowupSyncItem | undefined) =>
        Boolean(item && (item.status === "written" || item.status === "existing" || item.status === "appended"));
      const outcomes: FollowupSyncDispatchOutcome[] = [];
      let engine: FollowupSyncEngine = "none";
      let model = "";
      let notificationSent = false;
      let pendingCount = 0;
      let curationReason = "";

      if (prepared.length) {
        for (let offset = 0; offset < prepared.length; offset += CONVERSATIONS_PER_BATCH) {
          const batch = prepared.slice(offset, offset + CONVERSATIONS_PER_BATCH);
          try {
            const result = await this.dispatch(ownerUserId, {
              runId: run.id,
              runDate,
              from,
              to,
              timezone,
              conversations: batch.map(({ conversation, messages }) => {
                const key = this.conversationKey(conversation);
                const prior = priorItems.get(key);
                const done = isDone(prior);
                // 只有「明确勾选」+「今天已经同步过」才追加。定时任务不传 conversationIds，
                // 它踩的是改写那条路 —— 每晚重跑一次就多一条跟进，没人想要。
                const append = done && only.has(key);
                return {
                  conversationId: key,
                  contactName: conversation.contactName,
                  contactPhone: conversation.contactPhone,
                  // 追加不需要旧 id：给了反而要 CRM 再判断一次以谁为准。
                  priorActivityId: done && !append ? prior?.activityId ?? undefined : undefined,
                  append,
                  messages: messages.map((message) => ({
                    direction: message.direction === "outbound" ? "outbound" as const : "inbound" as const,
                    // 出站一律是带 Z 的真实时刻（仓库层读 DATETIME 时已经补好 Z）：
                    // CRM 拿它写线索/跟进的「发生时间」，裸字面量到了对面会被按另一套时区再解释一次。
                    occurredAt: message.occurredAt,
                    body: String(message.body ?? "")
                  }))
                };
              })
            });
            for (const incoming of result.outcomes) {
              /*
               * CRM 只回 written/existing/failed/skipped ——「追加」是它回的 `appended` 布尔。
               * 在这一层换成 `status: "appended"`：纪录表里一眼能分出「今天第一条」和「今天第二条」，
               * 也才能让下一轮预览继续把这条算成「已同步」而不是「跳过」。
               */
              const outcome = incoming.appended
                ? { ...incoming, status: (incoming.status === "failed" ? "failed" : "appended") as FollowupSyncDispatchOutcome["status"] }
                : incoming;
              outcomes.push(outcome);
              // 每个会话都要落一条明细，**包括被跳过和占位的** —— 这是「同步记录」的核心价值。
              await this.repository.saveFollowupSyncItem({
                runId: run.id,
                ownerUserId,
                conversationKey: outcome.conversationId,
                contactName: outcome.contactName,
                contactPhone: outcome.contactPhone,
                kind: outcome.kind,
                status: outcome.status,
                customerId: outcome.customerId,
                leadId: outcome.leadId,
                activityId: outcome.activityId,
                messageCount: outcome.messageCount,
                summary: outcome.summary,
                error: outcome.error
              });
            }
            if (result.engine !== "none") engine = result.engine;
            if (result.model) model = result.model;
            notificationSent = notificationSent || result.notificationSent;
            pendingCount += result.outcomes.filter((outcome) => outcome.pending).length;
            curationReason = result.curationReason || curationReason;
            failures.push(...result.failures);
          } catch (error) {
            // 整批失败（CRM 不可达/500）：批内每个会话都留一条失败明细，下一批继续。
            const message = error instanceof Error ? error.message : "同步失败";
            for (const { conversation, messages } of batch) {
              const conversationKey = this.conversationKey(conversation);
              const outcome: FollowupSyncDispatchOutcome = {
                conversationId: conversationKey,
                contactName: conversation.contactName,
                contactPhone: conversation.contactPhone,
                messageCount: messages.length,
                kind: "skipped",
                status: "failed",
                customerId: null,
                leadId: null,
                activityId: null,
                summary: "",
                error: message,
                ambiguousWith: 0,
                uncurated: false
              };
              outcomes.push(outcome);
              failures.push(`${conversation.contactName || conversation.contactPhone}：${message}`);
              await this.repository.saveFollowupSyncItem({
                runId: run.id,
                ownerUserId,
                conversationKey,
                contactName: conversation.contactName,
                contactPhone: conversation.contactPhone,
                kind: outcome.kind,
                status: outcome.status,
                customerId: null,
                leadId: null,
                activityId: null,
                messageCount: outcome.messageCount,
                summary: "",
                error: message
              });
            }
          }
        }
      }

      const result = this.tally(run, outcomes);
      const status = failures.length ? "partial" : "success";
      // 「扫描 0 个」必须说明**为什么**是 0：库是空的（用户不知道同步只扫插件库）和
      // 库里有会话但今天没消息，是两件完全不同的事。前者曾经让用户对着
      // 「扫描 0 个会话；更新 0 条」的记录完全无法自查。
      const summary = outcomes.length
        ? this.describe(result, status, failures.length, pendingCount, curationReason)
        : only.size && !wanted.length
          ? `勾选的 ${only.size} 个会话在插件库里找不到，可能已被删除或换了会话 id`
          : libraryConversations.length === 0
          ? "插件库里还没有任何 WhatsApp 会话，没有可归纳的内容（网页版的聊天要先送进插件库：侧边栏「同步今天 → CRM」会自动带上当前打开的会话，或在插件控制台手动导入）"
          : `插件库里的 ${libraryConversations.length} 个会话在 ${runDate} 当天都没有可归纳的消息`;
      await this.repository.updateFollowupSyncRun(run.id, {
        status,
        conversationsScanned: result.conversationsScanned,
        messageCount: result.messageCount,
        customersMatched: result.customersMatched,
        activitiesWritten: result.activitiesWritten,
        leadsCreated: result.leadsCreated,
        leadsExisting: result.leadsExisting,
        skipped: result.skipped,
        ambiguous: result.ambiguous,
        engine,
        model: model || null,
        notificationSent,
        error: failures.length ? failures.slice(0, 3).join("；") : null,
        summary,
        finishedAt: new Date().toISOString()
      });
      // 下一次时点必须在**这一轮跑完之后**才算，否则同一次 tick 会连跑两轮。
      await this.repository.updateFollowupSyncState(ownerUserId, {
        lastFollowupSyncAt: this.clock().toISOString(),
        nextFollowupSyncAt: nextDaily(settings.followupSyncHour, settings.followupSyncMinute, settings.timezone)
      });
      return { ...this.zeroResult(run.id, runDate), ...result, status, summary, notificationSent, engine, ranAt: this.clock().toISOString() };
    } catch (error) {
      const message = error instanceof Error ? error.message : "同步失败";
      await this.repository.updateFollowupSyncRun(run.id, { status: "failed", error: message, summary: message, finishedAt: new Date().toISOString() });
      // 失败也必须推进下次时点，否则 tick 每 60 秒重试一次，把 CRM 打爆。
      await this.repository.updateFollowupSyncState(ownerUserId, {
        lastFollowupSyncAt: this.clock().toISOString(),
        nextFollowupSyncAt: nextDaily(settings.followupSyncHour, settings.followupSyncMinute, settings.timezone)
      });
      throw error;
    }
  }

  /** 会话在记录表里的稳定键。用会话 id 而不是号码：同一号码理论上可能有两条会话。 */
  private conversationKey(conversation: Conversation): string {
    return conversation.id || normalizePhone(conversation.contactPhone) || conversation.contactId;
  }

  private zeroResult(runId: string, runDate: string): FollowupSyncRunResult {
    return {
      runId,
      runDate,
      status: "success",
      conversationsScanned: 0,
      messageCount: 0,
      customersMatched: 0,
      activitiesWritten: 0,
      leadsCreated: 0,
      leadsExisting: 0,
      skipped: 0,
      appended: 0,
      ambiguous: 0,
      engine: "none",
      notificationSent: false,
      summary: "",
      ranAt: this.clock().toISOString()
    };
  }

  private tally(run: FollowupSyncRun, outcomes: FollowupSyncDispatchOutcome[]): Omit<FollowupSyncRunResult, "status" | "summary" | "notificationSent" | "ranAt" | "engine"> {
    return {
      runId: run.id,
      runDate: run.runDate,
      conversationsScanned: outcomes.length,
      messageCount: outcomes.reduce((total, outcome) => total + outcome.messageCount, 0),
      customersMatched: outcomes.filter((outcome) => outcome.kind === "customer").length,
      // 追加也算「更新了客户跟进」—— 它确实在跟进历史里多了一条，只是不是今天第一条。
      activitiesWritten: outcomes.filter((outcome) => outcome.kind === "customer" && (outcome.status === "written" || outcome.status === "appended")).length,
      leadsCreated: outcomes.filter((outcome) => outcome.kind === "lead" && outcome.status === "written").length,
      leadsExisting: outcomes.filter((outcome) => outcome.kind === "lead" && outcome.status === "existing").length,
      // 跳过**不含** appended：那条写成功了，说成跳过会让用户以为勾了没用。
      skipped: outcomes.filter((outcome) => outcome.status === "skipped" || outcome.status === "existing").length,
      appended: outcomes.filter((outcome) => outcome.status === "appended").length,
      ambiguous: outcomes.filter((outcome) => outcome.ambiguousWith > 1).length
    };
  }

  private describe(result: { conversationsScanned: number; customersMatched: number; activitiesWritten: number; leadsCreated: number; leadsExisting: number; skipped: number; appended?: number; ambiguous: number }, status: string, failureCount: number, pendingCount: number, curationReason: string): string {
    const head = `扫描 ${result.conversationsScanned} 个会话；更新客户跟进 ${result.activitiesWritten} 条（匹配 ${result.customersMatched} 个客户）；新建线索 ${result.leadsCreated} 条（已有 ${result.leadsExisting} 条）；跳过 ${result.skipped} 个`;
    // 「追加」单独说：它既不是新建线索也不是跳过，混进任何一边都会让数字对不上。
    const appendedNote = result.appended ? `；${result.appended} 个已同步过的会话按勾选新增了跟进记录` : "";
    const tail = result.ambiguous ? `；${result.ambiguous} 个号码在 CRM 里对应多个客户，未写入` : "";
    // 两段式：跟进即时写入（基础信息），AI 总结由 CRM 后台补全。「补全中」必须说出来，
    // 否则用户会以为基础统计就是最终内容。
    const pendingNote = pendingCount ? `；${pendingCount} 个已入库、AI 进展总结后台补全中（${curationReason || "完成后自动更新跟进"}）` : "";
    const fail = failureCount ? `；${failureCount} 项失败` : "";
    return `${head}${appendedNote}${tail}${pendingNote}${fail}（${status}）`;
  }

  /** 默认的推送实现：自签 owner 身份 JWT，与插件其它 CRM 调用同一套口径。 */
  private async dispatch(ownerUserId: string, payload: Parameters<FollowupSyncDispatcher>[0]): Promise<FollowupSyncDispatchResult> {
    if (this.options.dispatch) return this.options.dispatch(payload);
    if (!this.crmJwtSecret) throw new Error("CRM 服务签名密钥尚未配置");
    const response = await fetch(`${this.crmBaseUrl}/api/whatsapp/followup-sync`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${crmIdentityToken(this.crmJwtSecret, ownerUserId)}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS)
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof data.message === "string" ? data.message : typeof data.error === "string" ? data.error : `HTTP ${response.status}`;
      throw new Error(message);
    }
    return data as unknown as FollowupSyncDispatchResult;
  }
}
