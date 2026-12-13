/**
 * 线索回复监测（自动触达的闭环）。
 *
 * 触达发出去以后，客户的回音要能回到「线索」里，而不是只在「即刻沟通」或
 * 「邮件中心」里自生自灭。这里做三件事：
 *
 * 1. 采集：WhatsApp 走两个来源——入站事件即时登记（whatsapp-gg 收到消息时立刻调），
 *    以及每 60 秒把 store.whatsappMessages 里最近的入站消息重扫一遍（补上掉线/重连
 *    期间漏掉的事件）；邮件走「邮件中心」的 mail_center_messages（收件同步本来就
 *    在跑，这里只读它已经落库的收件箱行），所以不需要另开一套 IMAP。
 * 2. 匹配：按手机号（尾部 9 位容错，兼容带/不带国家码）与邮箱地址找回线索；
 *    邮箱匹配不上时，退而用邮件中心自己的 entity_type='lead' 关联。
 * 3. 落账：写 lead_replies（去重靠 channel + external_id 唯一键）、写一条线索跟进
 *    记录、把线索状态从「新线索」推进到「跟进中」，并把这条线索剩下还没发的触达
 *    排期取消——客户都回话了，再按模板继续轰炸就是事故。
 *
 * 设计边界：
 * - 只读邮件中心已有的收件行，不自己连 IMAP、不改收件同步频率；
 * - 退信（mailer-daemon / postmaster / 投递失败）不算回复，直接跳过；
 * - 自动回复（休假、auto-reply）照样记录，但不取消后续触达、不改线索状态；
 * - 邮件中心没开同步、或「即刻沟通」离线，这里就扫不到东西——不伪造、不猜。
 */

import { createHash, randomUUID } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getStore } from "./store.js";
import type { Lead } from "./types.js";

export const LEAD_REPLY_LOOKBACK_DAYS = 14;
export const LEAD_REPLY_POLL_MS = 60_000;
export const LEAD_REPLY_MAIL_SCAN_LIMIT = 500;
export const LEAD_REPLY_WA_SCAN_LIMIT = 5_000;
/** 同一串对话的合并窗口：窗口内连发多条，跟进记录只留一条，回复明细仍全部保留 */
const LEAD_REPLY_BURST_WINDOW_MS = 30 * 60_000;
const LEAD_REPLY_CONTENT_LIMIT = 4_000;
const LEAD_REPLY_ACTIVITY_LIMIT = 400;

export type LeadReplyChannel = "whatsapp" | "email";
export type LeadReplyMatchedBy = "phone" | "email" | "entity" | "manual";

export interface LeadReply {
  id: string;
  leadId: string;
  teamId: string;
  ownerId: string;
  taskId: string;
  itemId: string;
  channel: LeadReplyChannel;
  counterpart: string;
  subject: string;
  content: string;
  externalId: string;
  matchedBy: LeadReplyMatchedBy;
  autoReply: boolean;
  occurredAt: string;
  createdAt: string;
}

export interface LeadReplySummary {
  lastAt: string;
  channel: LeadReplyChannel;
  count: number;
}

// ---------------------------------------------------------------------------
// 建表
// ---------------------------------------------------------------------------

export async function ensureLeadReplySchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_replies (
      id VARCHAR(80) NOT NULL PRIMARY KEY,
      lead_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL DEFAULT '',
      owner_id VARCHAR(64) NOT NULL DEFAULT '',
      task_id VARCHAR(80) NOT NULL DEFAULT '',
      item_id VARCHAR(80) NOT NULL DEFAULT '',
      channel VARCHAR(16) NOT NULL DEFAULT 'email',
      counterpart VARCHAR(200) NOT NULL DEFAULT '',
      subject VARCHAR(300) NOT NULL DEFAULT '',
      content TEXT NULL,
      external_id VARCHAR(255) NOT NULL DEFAULT '',
      matched_by VARCHAR(16) NOT NULL DEFAULT '',
      auto_reply TINYINT(1) NOT NULL DEFAULT 0,
      occurred_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_lead_reply_external (channel, external_id),
      KEY idx_lead_reply_lead (lead_id, occurred_at),
      KEY idx_lead_reply_scope (team_id, owner_id, occurred_at),
      KEY idx_lead_reply_task (task_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

// ---------------------------------------------------------------------------
// 匹配用的规整函数
// ---------------------------------------------------------------------------

export function normalizePhoneDigits(value: string): string {
  return String(value || "").replace(/[^0-9]/g, "");
}

/** 手机号比对：全等，或尾部 9 位相同（+86 138… 与 0138… 这类写法混用时仍能命中） */
export function phoneMatches(a: string, b: string): boolean {
  const left = normalizePhoneDigits(a);
  const right = normalizePhoneDigits(b);
  if (left.length < 6 || right.length < 6) return false;
  if (left === right) return true;
  const tail = Math.min(9, left.length, right.length);
  return left.slice(-tail) === right.slice(-tail);
}

export function phoneIndexKey(value: string): string {
  const digits = normalizePhoneDigits(value);
  if (digits.length >= 9) return digits.slice(-9);
  return digits.length >= 6 ? digits : "";
}

export function normalizeEmailAddress(value: string): string {
  const raw = String(value || "").trim();
  const bracketed = raw.match(/<([^>]+)>/);
  return (bracketed ? bracketed[1] : raw).trim().toLowerCase();
}

const BOUNCE_SENDER = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i;
const BOUNCE_SUBJECT =
  /(undeliverable|delivery status notification|delivery (has )?failed|failure notice|returned mail|mail delivery (failed|subsystem)|退信|无法投递|投递失败)/i;
const AUTO_REPLY_SUBJECT =
  /(out of (the )?office|auto[- ]?reply|automatic reply|autoreply|vacation|annual leave|abwesenheit|自动回复|自动答复|休假)/i;

export function isBounceMail(fromAddress: string, subject: string): boolean {
  return BOUNCE_SENDER.test(normalizeEmailAddress(fromAddress)) || BOUNCE_SUBJECT.test(String(subject || ""));
}

export function isAutoReplyMail(subject: string, content: string): boolean {
  const head = `${subject || ""}\n${String(content || "").slice(0, 400)}`;
  return AUTO_REPLY_SUBJECT.test(head);
}

// ---------------------------------------------------------------------------
// 仓储
// ---------------------------------------------------------------------------

interface ReplyRow extends RowDataPacket {
  id: string;
  lead_id: string;
  team_id: string;
  owner_id: string;
  task_id: string;
  item_id: string;
  channel: string;
  counterpart: string;
  subject: string;
  content: string | null;
  external_id: string;
  matched_by: string;
  auto_reply: number;
  occurred_at: Date | string | null;
  created_at: Date | string;
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

function toReply(row: ReplyRow): LeadReply {
  return {
    id: row.id,
    leadId: row.lead_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    taskId: row.task_id || "",
    itemId: row.item_id || "",
    channel: row.channel === "whatsapp" ? "whatsapp" : "email",
    counterpart: row.counterpart || "",
    subject: row.subject || "",
    content: row.content || "",
    externalId: row.external_id || "",
    matchedBy: (row.matched_by as LeadReplyMatchedBy) || "manual",
    autoReply: Boolean(row.auto_reply),
    occurredAt: toIso(row.occurred_at),
    createdAt: toIso(row.created_at)
  };
}

export interface NewLeadReplyRow {
  leadId: string;
  teamId: string;
  ownerId: string;
  channel: LeadReplyChannel;
  counterpart: string;
  subject: string;
  content: string;
  externalId: string;
  matchedBy: LeadReplyMatchedBy;
  autoReply: boolean;
  occurredAt: Date;
}

export class MysqlLeadReplyRepository {
  constructor(private readonly pool: Pool) {}

  /** 唯一键挡住重复：INSERT IGNORE 命中已有行时 affectedRows = 0 */
  async insert(row: NewLeadReplyRow): Promise<string> {
    const id = `lr_${randomUUID()}`;
    const now = new Date();
    const [result] = await this.pool.query<ResultSetHeader>(
      `INSERT IGNORE INTO lead_replies
        (id, lead_id, team_id, owner_id, task_id, item_id, channel, counterpart, subject, content,
         external_id, matched_by, auto_reply, occurred_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, row.leadId, row.teamId, row.ownerId, row.channel,
        row.counterpart.slice(0, 200), row.subject.slice(0, 300), row.content.slice(0, LEAD_REPLY_CONTENT_LIMIT),
        row.externalId.slice(0, 255), row.matchedBy, row.autoReply ? 1 : 0, row.occurredAt, now, now
      ]
    );
    return result.affectedRows > 0 ? id : "";
  }

  /**
   * 邮件回复还有一条保险：同一封回信可能因为 message-id 缺失而被算出不同的 external_id，
   * 这里再用 (lead_id, channel, occurred_at 分钟级) 兜一次，避免一条回复记两遍。
   */
  async existsNear(leadId: string, channel: LeadReplyChannel, occurredAt: Date): Promise<boolean> {
    const from = new Date(occurredAt.getTime() - 60_000);
    const to = new Date(occurredAt.getTime() + 60_000);
    const [rows] = await this.pool.query<(RowDataPacket & { n: number })[]>(
      "SELECT COUNT(*) AS n FROM lead_replies WHERE lead_id = ? AND channel = ? AND occurred_at BETWEEN ? AND ?",
      [leadId, channel, from, to]
    );
    return Number(rows[0]?.n || 0) > 0;
  }

  async existingExternalIds(channel: LeadReplyChannel, externalIds: string[]): Promise<Set<string>> {
    if (!externalIds.length) return new Set();
    const [rows] = await this.pool.query<(RowDataPacket & { external_id: string })[]>(
      "SELECT external_id FROM lead_replies WHERE channel = ? AND external_id IN (?)",
      [channel, externalIds.map((item) => item.slice(0, 255))]
    );
    return new Set(rows.map((row) => row.external_id));
  }

  /**
   * 把回复挂到「这条线索最近一次已发出的触达」上，进度面板才能按任务统计回复数。
   * 优先同通道（聊天回聊天、邮件回邮件），同通道没有已发记录时退到任意已发的那条——
   * 客户用邮件回了一封 WhatsApp 触达，也是这一轮触达带来的回复。
   */
  async attachTouchItem(replyId: string, leadId: string, channel: LeadReplyChannel): Promise<void> {
    const [rows] = await this.pool.query<(RowDataPacket & { id: string; task_id: string })[]>(
      `SELECT id, task_id FROM lead_touch_items
        WHERE lead_id = ? AND status = 'sent'
        ORDER BY (channel = ?) DESC, sent_at DESC LIMIT 1`,
      [leadId, channel]
    );
    const hit = rows[0];
    if (!hit) return;
    await this.pool.query(
      "UPDATE lead_replies SET task_id = ?, item_id = ?, updated_at = ? WHERE id = ?",
      [hit.task_id, hit.id, new Date(), replyId]
    );
  }

  /** 这条线索上一条回复的时间（用来判断是不是「同一串对话」，避免跟进记录被刷屏） */
  async lastOccurredAt(leadId: string): Promise<Date | null> {
    const [rows] = await this.pool.query<(RowDataPacket & { last_at: Date | string | null })[]>(
      "SELECT MAX(occurred_at) AS last_at FROM lead_replies WHERE lead_id = ?",
      [leadId]
    );
    const raw = rows[0]?.last_at;
    if (!raw) return null;
    const value = raw instanceof Date ? raw : new Date(raw);
    return Number.isNaN(value.getTime()) ? null : value;
  }

  async listForLead(leadId: string, limit = 30): Promise<LeadReply[]> {    const [rows] = await this.pool.query<ReplyRow[]>(
      "SELECT * FROM lead_replies WHERE lead_id = ? ORDER BY occurred_at DESC LIMIT ?",
      [leadId, Math.max(1, Math.min(100, limit))]
    );
    return rows.map(toReply);
  }

  async listForTask(taskId: string, limit = 20): Promise<LeadReply[]> {
    const [rows] = await this.pool.query<ReplyRow[]>(
      "SELECT * FROM lead_replies WHERE task_id = ? ORDER BY occurred_at DESC LIMIT ?",
      [taskId, Math.max(1, Math.min(100, limit))]
    );
    return rows.map(toReply);
  }

  async recent(teamId: string, ownerIds: string[], limit = 20): Promise<LeadReply[]> {
    if (!ownerIds.length) return [];
    const [rows] = await this.pool.query<ReplyRow[]>(
      `SELECT * FROM lead_replies WHERE team_id = ? AND owner_id IN (?)
        ORDER BY occurred_at DESC LIMIT ?`,
      [teamId, ownerIds, Math.max(1, Math.min(100, limit))]
    );
    return rows.map(toReply);
  }

  /** 线索列表的回复标记：一次批量 GROUP BY，不做 N+1 */
  async summaryForLeads(leadIds: string[]): Promise<Map<string, LeadReplySummary>> {
    const result = new Map<string, LeadReplySummary>();
    if (!leadIds.length) return result;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT lead_id, MAX(occurred_at) AS last_at, COUNT(*) AS total,
              SUBSTRING_INDEX(GROUP_CONCAT(channel ORDER BY occurred_at DESC), ',', 1) AS last_channel
         FROM lead_replies WHERE lead_id IN (?) GROUP BY lead_id`,
      [leadIds]
    );
    for (const row of rows) {
      result.set(String(row.lead_id), {
        lastAt: toIso(row.last_at as Date | string | null),
        channel: String(row.last_channel || "") === "whatsapp" ? "whatsapp" : "email",
        count: Number(row.total || 0)
      });
    }
    return result;
  }

  async countsForTasks(taskIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (!taskIds.length) return result;
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT task_id, COUNT(*) AS n FROM lead_replies WHERE task_id IN (?) GROUP BY task_id",
      [taskIds]
    );
    for (const row of rows) result.set(String(row.task_id), Number(row.n || 0));
    return result;
  }

  /**
   * 客户已经回话：这条线索还没发的触达排期全部作废。
   * 只动 pending，已发/失败/跳过的历史保持原样，方便回看「发了几条才收到回复」。
   */
  async cancelPendingForLead(leadId: string, reason: string): Promise<number> {
    const now = new Date();
    const [result] = await this.pool.query<ResultSetHeader>(
      "UPDATE lead_touch_items SET status = 'skipped', error_message = ?, updated_at = ? WHERE lead_id = ? AND status = 'pending'",
      [reason.slice(0, 480), now, leadId]
    );
    if (result.affectedRows) {
      await this.pool.query(
        `UPDATE lead_touch_tasks t
           JOIN (SELECT task_id, COUNT(*) AS n FROM lead_touch_items
                  WHERE lead_id = ? AND status = 'skipped' AND error_message = ?
                  GROUP BY task_id) x ON x.task_id = t.id
            SET t.skipped_count = t.skipped_count + x.n, t.updated_at = ?`,
        [leadId, reason.slice(0, 480), now]
      );
    }
    // 无论这次有没有取消到 pending，都顺手扫一遍「已经没有待发的任务」——
    // 客户回复时任务可能刚好被暂停、或者明细早就发完了，别让任务牌挂在「进行中」
    await this.finishTasksWithoutPending(now);
    return result.affectedRows;
  }

  /** 没有待发明细的任务直接收尾（含掉线被暂停的），别让任务牌一直挂着「进行中 / 已暂停」 */
  async finishTasksWithoutPending(now = new Date()): Promise<void> {
    // 注意：派生表别名不能叫 empty（MySQL 保留字），否则 1064 语法错误
    await this.pool.query(
      `UPDATE lead_touch_tasks SET status = 'completed', finished_at = ?, next_run_at = NULL, updated_at = ?
        WHERE status IN ('running', 'paused') AND id IN (
          SELECT id FROM (
            SELECT t.id FROM lead_touch_tasks t
              LEFT JOIN lead_touch_items i ON i.task_id = t.id AND i.status = 'pending'
             WHERE t.status IN ('running', 'paused')
             GROUP BY t.id HAVING COUNT(i.id) = 0
          ) no_pending
        )`,
      [now, now]
    );
  }

  /** 邮件中心已落库的收件（只读收件箱入站行，不碰发件/垃圾箱） */
  async inboundMailSince(since: Date, limit = LEAD_REPLY_MAIL_SCAN_LIMIT) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id, owner_id, team_id, from_address, from_name, subject, snippet, body_text,
              message_id, sent_at, entity_type, entity_id
         FROM mail_center_messages
        WHERE direction = 'inbound' AND folder_kind = 'inbox' AND sent_at >= ?
        ORDER BY sent_at DESC LIMIT ?`,
      [since, Math.max(1, Math.min(2_000, limit))]
    );
    return rows;
  }
}

let leadReplyRepository: MysqlLeadReplyRepository | null = null;

export function setLeadReplyRepository(value: MysqlLeadReplyRepository | null) {
  leadReplyRepository = value;
}

export function getLeadReplyRepository(): MysqlLeadReplyRepository | null {
  return leadReplyRepository;
}

// ---------------------------------------------------------------------------
// 落账：一条回复 → 线索
// ---------------------------------------------------------------------------

function fallbackExternalId(channel: LeadReplyChannel, counterpart: string, occurredAt: Date, content: string): string {
  return `hash:${createHash("sha1")
    .update(`${channel}|${counterpart}|${occurredAt.toISOString()}|${content.slice(0, 200)}`)
    .digest("hex")}`;
}

export interface CaptureLeadReplyInput {
  lead: Lead;
  channel: LeadReplyChannel;
  counterpart: string;
  subject?: string;
  content: string;
  externalId: string;
  occurredAt: string | Date;
  matchedBy?: LeadReplyMatchedBy;
  autoReply?: boolean;
}

/**
 * 记一条客户回复。返回值 null 表示没记（重复、或者线索已删除）。
 * 副作用全部在这里收口：lead_replies 行、跟进记录、线索状态、后续触达取消。
 */
export async function captureLeadReply(input: CaptureLeadReplyInput): Promise<LeadReply | null> {
  const repository = getLeadReplyRepository();
  const lead = input.lead;
  if (!repository || !lead || lead.deletedAt) return null;

  const occurred = input.occurredAt instanceof Date ? input.occurredAt : new Date(input.occurredAt);
  if (Number.isNaN(occurred.getTime())) return null;
  const content = String(input.content || "").trim().slice(0, LEAD_REPLY_CONTENT_LIMIT);
  const subject = String(input.subject || "").trim();
  const counterpart = String(input.counterpart || "").trim();
  const rawExternalId = String(input.externalId || "").trim();
  const externalId = rawExternalId || fallbackExternalId(input.channel, counterpart, occurred, content);
  // 邮件中心偶尔拿不到 message-id，退回内容哈希；这时再用「同一分钟同通道」兜一次重复
  if (!rawExternalId && input.channel === "email" && await repository.existsNear(lead.id, input.channel, occurred)) {
    return null;
  }

  // 上一条回复的时间：同一串对话（30 分钟内连发几条）只在跟进记录里留一条，
  // 否则客户连发 15 句，线索时间线就被同一个人刷满。
  const previousReplyAt = await repository.lastOccurredAt(lead.id).catch(() => null);

  const replyId = await repository.insert({
    leadId: lead.id,
    teamId: lead.teamId,
    ownerId: lead.ownerId,
    channel: input.channel,
    counterpart,
    subject,
    content,
    externalId,
    matchedBy: input.matchedBy || (input.channel === "whatsapp" ? "phone" : "email"),
    autoReply: Boolean(input.autoReply),
    occurredAt: occurred
  });
  if (!replyId) return null;

  await repository.attachTouchItem(replyId, lead.id, input.channel);

  const store = getStore();
  const snippet = content.replace(/\s+/g, " ").slice(0, 200);
  const channelLabel = input.channel === "whatsapp" ? "WhatsApp" : "邮件";
  const head = subject ? `收到客户回信：${subject}` : `收到客户 ${channelLabel} 回复`;
  const sameBurst = Boolean(
    previousReplyAt && occurred.getTime() - previousReplyAt.getTime() < LEAD_REPLY_BURST_WINDOW_MS && occurred.getTime() >= previousReplyAt.getTime()
  );
  if (!sameBurst) {
    store.leadActivities.unshift({
      id: `la_reply_${randomUUID()}`,
      leadId: lead.id,
      type: input.channel === "whatsapp" ? "whatsapp" : "email",
      content: `${head}${input.autoReply ? "（自动回复）" : ""}${snippet ? ` · ${snippet}` : ""}`.slice(0, LEAD_REPLY_ACTIVITY_LIMIT),
      operatorId: lead.ownerId,
      nextFollowAt: "",
      createdAt: new Date().toISOString()
    });
  }
  lead.lastActivityAt = "刚刚";
  if (input.channel === "email" && !input.autoReply) lead.lastEmailReplyAt = occurred.toISOString();
  if (!input.autoReply) {
    // 客户真的回话了：未联系过的一步到「已触达」，我方只发过消息的（已联系）也升级到「已触达」。
    // 已经在跟进中/已转化的不回退，保持人工推进的结果。
    if (lead.status === "new" || lead.status === "contacted") lead.status = "reached";
    const cancelled = await repository.cancelPendingForLead(
      lead.id,
      `客户已通过${channelLabel}回复，后续自动触达已取消`
    ).catch((error) => {
      console.warn(`[lead-reply] 取消后续触达失败（lead ${lead.id}）：${error instanceof Error ? error.message : String(error)}`);
      return 0;
    });
    if (cancelled) {
      store.leadActivities.unshift({
        id: `la_reply_stop_${randomUUID()}`,
        leadId: lead.id,
        type: "system",
        content: `客户已回复，取消剩余 ${cancelled} 条自动触达排期`,
        operatorId: lead.ownerId,
        nextFollowAt: "",
        createdAt: new Date().toISOString()
      });
    }
  }
  await store.persist();

  return {
    id: replyId,
    leadId: lead.id,
    teamId: lead.teamId,
    ownerId: lead.ownerId,
    taskId: "",
    itemId: "",
    channel: input.channel,
    counterpart,
    subject,
    content,
    externalId,
    matchedBy: input.matchedBy || "manual",
    autoReply: Boolean(input.autoReply),
    occurredAt: occurred.toISOString(),
    createdAt: new Date().toISOString()
  };
}

// ---------------------------------------------------------------------------
// 扫描：WhatsApp 入站 + 邮件中心收件
// ---------------------------------------------------------------------------

export interface LeadReplyScanStats {
  whatsapp: { scanned: number; matched: number; recorded: number };
  email: { scanned: number; matched: number; recorded: number };
  at: string;
}

export interface LeadIndexes {
  byEmail: Map<string, Lead>;
  byPhone: Map<string, Lead>;
}

export function buildLeadIndexes(leads: Lead[]): LeadIndexes {
  const byEmail = new Map<string, Lead>();
  const byPhone = new Map<string, Lead>();
  for (const lead of leads) {
    if (!lead || lead.deletedAt) continue;
    const email = normalizeEmailAddress(lead.email || "");
    if (email && !byEmail.has(email)) byEmail.set(email, lead);
    const key = phoneIndexKey(lead.phone || "");
    if (key && !byPhone.has(key)) byPhone.set(key, lead);
  }
  return { byEmail, byPhone };
}

export function matchLeadByPhone(index: LeadIndexes, phone: string): Lead | undefined {
  const digits = normalizePhoneDigits(phone);
  if (digits.length < 6) return undefined;
  const full = index.byPhone.get(digits);
  if (full) return full;
  const tail9 = digits.length >= 9 ? digits.slice(-9) : "";
  if (tail9) {
    const hit = index.byPhone.get(tail9);
    if (hit) return hit;
  }
  // 索引没命中时兜底全量比对（线索量不大，且只在少数消息上走这条路）
  for (const lead of index.byPhone.values()) {
    if (phoneMatches(lead.phone || "", phone)) return lead;
  }
  return undefined;
}

export function matchLeadByEmail(index: LeadIndexes, address: string): Lead | undefined {
  const email = normalizeEmailAddress(address);
  if (!email) return undefined;
  return index.byEmail.get(email);
}

/**
 * WhatsApp 入站即时登记：由 whatsapp-gg 的入站回调直接调用。
 * 只做「按号码找线索」这一件事，找不到就安静返回——定时扫描还会再兜一次。
 */
export async function captureWhatsappInboundReply(input: {
  phone: string;
  body: string;
  externalId: string;
  occurredAt: string;
  teamId?: string;
  counterpartName?: string;
}): Promise<LeadReply | null> {
  const store = getStore();
  const index = buildLeadIndexes(store.leads.filter((lead) => !input.teamId || lead.teamId === input.teamId));
  const lead = matchLeadByPhone(index, input.phone);
  if (!lead) return null;
  return captureLeadReply({
    lead,
    channel: "whatsapp",
    counterpart: input.phone || input.counterpartName || "",
    content: input.body || "",
    externalId: input.externalId,
    occurredAt: input.occurredAt,
    matchedBy: "phone"
  });
}

export async function scanWhatsappReplies(lookbackDays = LEAD_REPLY_LOOKBACK_DAYS) {
  const store = getStore();
  const repository = getLeadReplyRepository();
  const stats = { scanned: 0, matched: 0, recorded: 0 };
  if (!repository) return stats;
  const since = Date.now() - lookbackDays * 24 * 60 * 60_000;
  const customers = new Map(store.customers.map((customer) => [customer.id, customer]));
  const index = buildLeadIndexes(store.leads);

  const pending: Array<{ lead: Lead; msg: { content: string; waMessageId: string; createdAt: string }; phone: string }> = [];
  const messages = store.whatsappMessages;
  const stopAt = Math.max(0, messages.length - LEAD_REPLY_WA_SCAN_LIMIT);
  for (let i = messages.length - 1; i >= stopAt; i -= 1) {
    const msg = messages[i];
    if (msg.direction !== "inbound") continue;
    const at = new Date(msg.createdAt).getTime();
    if (!Number.isFinite(at) || at < since) continue;
    const customer = customers.get(msg.customerId);
    const phone = customer?.whatsapp || customer?.phone || "";
    if (!phone || !msg.waMessageId) continue;
    stats.scanned += 1;
    const lead = matchLeadByPhone(index, phone);
    if (!lead) continue;
    stats.matched += 1;
    pending.push({ lead, msg: { content: msg.content || "", waMessageId: msg.waMessageId, createdAt: msg.createdAt }, phone });
  }
  if (!pending.length) return stats;

  const existing = await repository.existingExternalIds("whatsapp", pending.map((item) => item.msg.waMessageId));
  for (const item of pending) {
    if (existing.has(item.msg.waMessageId.slice(0, 255))) continue;
    const reply = await captureLeadReply({
      lead: item.lead,
      channel: "whatsapp",
      counterpart: item.phone,
      content: item.msg.content,
      externalId: item.msg.waMessageId,
      occurredAt: item.msg.createdAt,
      matchedBy: "phone"
    });
    if (reply) stats.recorded += 1;
  }
  return stats;
}

export async function scanEmailReplies(lookbackDays = LEAD_REPLY_LOOKBACK_DAYS) {
  const store = getStore();
  const repository = getLeadReplyRepository();
  const stats = { scanned: 0, matched: 0, recorded: 0 };
  if (!repository) return stats;
  const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60_000);
  const rows = await repository.inboundMailSince(since).catch(() => []);
  if (!rows.length) return stats;
  const index = buildLeadIndexes(store.leads);

  const pending: Array<{ lead: Lead; row: (typeof rows)[number]; externalId: string }> = [];
  for (const row of rows) {
    const from = normalizeEmailAddress(String(row.from_address || ""));
    const subject = String(row.subject || "");
    if (!from || isBounceMail(from, subject)) continue;
    stats.scanned += 1;
    let lead = matchLeadByEmail(index, from);
    let matchedBy: LeadReplyMatchedBy = "email";
    if (!lead && String(row.entity_type || "") === "lead" && row.entity_id) {
      lead = store.leads.find((item) => item.id === String(row.entity_id) && !item.deletedAt);
      matchedBy = "entity";
    }
    if (!lead) continue;
    stats.matched += 1;
    const externalId = String(row.message_id || "").trim() || `mail_center:${String(row.id || "")}`;
    pending.push({ lead, row, externalId });
  }
  if (!pending.length) return stats;

  const existing = await repository.existingExternalIds("email", pending.map((item) => item.externalId));
  for (const item of pending) {
    if (existing.has(item.externalId.slice(0, 255))) continue;
    const content = String(item.row.body_text || item.row.snippet || "").trim();
    const reply = await captureLeadReply({
      lead: item.lead,
      channel: "email",
      counterpart: String(item.row.from_address || ""),
      subject: String(item.row.subject || ""),
      content,
      externalId: item.externalId,
      occurredAt: item.row.sent_at ? new Date(item.row.sent_at as string) : new Date(),
      matchedBy: "email",
      autoReply: isAutoReplyMail(String(item.row.subject || ""), content)
    });
    if (reply) stats.recorded += 1;
  }
  return stats;
}

let scanBusy = false;
let lastScan: LeadReplyScanStats | null = null;

/** 跑一轮监测（WhatsApp + 邮件）。并发调用直接返回上一轮结果，不叠加扫描 */
export async function scanLeadRepliesNow(reason = "scheduled"): Promise<LeadReplyScanStats> {
  if (scanBusy && lastScan) return lastScan;
  scanBusy = true;
  try {
    const [whatsapp, email] = await Promise.all([scanWhatsappReplies(), scanEmailReplies()]);
    lastScan = { whatsapp, email, at: new Date().toISOString() };
    const total = whatsapp.recorded + email.recorded;
    if (total > 0) {
      console.log(
        `[lead-reply] ${reason}: 新回复 ${total} 条（聊天 ${whatsapp.recorded} / 邮件 ${email.recorded}）`
      );
    }
    return lastScan;
  } catch (error) {
    console.error(`[lead-reply] scan failed (${reason}): ${error instanceof Error ? error.message : String(error)}`);
    return lastScan || { whatsapp: { scanned: 0, matched: 0, recorded: 0 }, email: { scanned: 0, matched: 0, recorded: 0 }, at: new Date().toISOString() };
  } finally {
    scanBusy = false;
  }
}

export function lastLeadReplyScan(): LeadReplyScanStats | null {
  return lastScan;
}

let replyTimer: NodeJS.Timeout | null = null;
let replyRunning = false;

export function startLeadReplyScheduler(): void {
  if (process.env.LEAD_REPLY_MONITOR === "false") {
    console.log("GoodJob CRM lead reply monitor disabled (LEAD_REPLY_MONITOR=false)");
    return;
  }
  if (replyRunning) return;
  replyRunning = true;
  replyTimer = setInterval(() => void scanLeadRepliesNow("scheduled"), LEAD_REPLY_POLL_MS);
  replyTimer.unref?.();
  console.log(`GoodJob CRM lead reply monitor enabled (poll ${LEAD_REPLY_POLL_MS}ms)`);
  void scanLeadRepliesNow("startup");
}

export async function stopLeadReplyScheduler(): Promise<void> {
  if (replyTimer) clearInterval(replyTimer);
  replyTimer = null;
  replyRunning = false;
  while (scanBusy) await new Promise((resolve) => setTimeout(resolve, 25));
}
