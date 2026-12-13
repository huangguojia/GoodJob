/**
 * 线索自动触达（排队首触，支持 WhatsApp / 邮件两种通道）。
 *
 * 业务动作：在线索列表勾选若干条 → 一键触达 → CRM 生成一条「触达任务」，
 * 后台每隔 N 分钟（可配置，默认 1 分钟）挑一条尚未触达的线索，按渠道策略
 * 用当前用户已连接的 WhatsApp 或已配置的发件邮箱发一条模板消息。
 *
 * 渠道策略（建任务时选定，逐条线索解析成具体通道）：
 * - whatsapp      只有聊天：只用 WhatsApp，没号码的跳过；
 * - email         只有邮箱：只发邮件，没邮箱的跳过；
 * - both          全发：有哪个发哪个，两个都有就各排一条（占两个发送间隔）；
 * - email_first   优先邮箱：有邮箱发邮件，没邮箱才发 WhatsApp；
 * - whatsapp_first 优先聊天：有号码发 WhatsApp，没号码才发邮件。
 *
 * 设计边界（和 lead-sync 保持同一套风格）：
 * - 任务状态落 MySQL（lead_touch_tasks / lead_touch_items），后端重启后按 next_run_at 续跑；
 *   items 里一条 = 一次发送（同一线索「全发」时是两条，各自占一个间隔）；
 * - WhatsApp 只在「即刻沟通」在线时才发：离线不排队、不伪装成功，直接把任务暂停并写明原因；
 * - 线索没号码 / 没邮箱 / 已删除 / 模板渲染为空 → 记为 skipped（写明原因）；
 * - WhatsApp 消息写 store.whatsappMessages + customerActivities，与手工发送完全同源；
 *   邮件走 dispatchOutboundEmail（同一套发件箱、退信与发信限额保护、外发台账）；
 * - 未转化的线索在首次发送前自动建客户（source = 「线索触达」），否则消息无处挂载。
 */

import { randomUUID } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { currentMinuteText } from "./server-core/ai-config.js";
import { dispatchOutboundEmail, outboundEmailError } from "./server-core/mail-outbound.js";
import { readJsonSetting } from "./json-settings.js";
import { getStore } from "./store.js";
import type { Customer, Lead } from "./types.js";
import { whatsappWebManager } from "./whatsapp-service.js";

export const LEAD_TOUCH_MIN_INTERVAL = 1;
export const LEAD_TOUCH_MAX_INTERVAL = 240;
/** 弹窗里没选过间隔时的默认值：8 分钟一条，比 1 分钟更耐得住 WhatsApp 风控 */
export const LEAD_TOUCH_DEFAULT_INTERVAL = 8;
export const LEAD_TOUCH_MAX_TARGETS = 200;
/** 连续失败到这个数就自动暂停，避免掉线后整批线索全变成 failed */
const LEAD_TOUCH_MAX_CONSECUTIVE_FAILURES = 3;
const LEAD_TOUCH_POLL_MS = 5_000;
const LEAD_TOUCH_SOURCE_LABEL = "线索触达";

export const LEAD_TOUCH_TEMPLATE_VARS = ["company", "contact", "country", "me", "phone", "email"] as const;

export const LEAD_TOUCH_DEFAULT_TEMPLATE = [
  "Hi {{first}},",
  "",
  "Thanks for your interest in our online NIR moisture analyzer. I know your pain point that {{pain}} and you use {{method}} now. I will follow up with you shortly. 😊"
].join("\n");

/** 邮件的默认主题：和聊天正文分开写，邮件没有主题等于发不出去 */
export const LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT = "Online NIR moisture analyzer for {{company}}";

/** 触达通道：聊天（WhatsApp）/ 邮件 */
export type LeadTouchChannel = "whatsapp" | "email";
/** 渠道策略：只走单一通道、两个都发，或按线索手里有什么联系方式择优 */
export type LeadTouchChannelPolicy = "whatsapp" | "email" | "both" | "email_first" | "whatsapp_first";

export const LEAD_TOUCH_CHANNEL_POLICIES: { key: LeadTouchChannelPolicy; label: string; hint: string }[] = [
  { key: "whatsapp", label: "只有聊天", hint: "只用 WhatsApp；没有号码的线索直接跳过" },
  { key: "email", label: "只有邮箱", hint: "只发邮件；没有邮箱的线索直接跳过" },
  { key: "both", label: "全发", hint: "两个都有就各发一条（占两个间隔），只有一个就发那个" },
  { key: "email_first", label: "优先邮箱", hint: "有邮箱发邮件，没邮箱的才发 WhatsApp" },
  { key: "whatsapp_first", label: "优先聊天", hint: "有号码发 WhatsApp，没号码的才发邮件" }
];

export function normalizeChannelPolicy(value: unknown): LeadTouchChannelPolicy {
  const raw = String(value ?? "").trim();
  return (LEAD_TOUCH_CHANNEL_POLICIES.some((item) => item.key === raw) ? raw : "whatsapp") as LeadTouchChannelPolicy;
}

export type LeadTouchTaskStatus = "running" | "paused" | "completed" | "stopped";
export type LeadTouchItemStatus = "pending" | "sent" | "failed" | "skipped";

export interface LeadTouchTask {
  id: string;
  teamId: string;
  ownerId: string;
  createdBy: string;
  name: string;
  status: LeadTouchTaskStatus;
  intervalMinutes: number;
  channelPolicy: LeadTouchChannelPolicy;
  template: string;
  emailSubject: string;
  totalCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  consecutiveFailures: number;
  nextRunAt: string;
  lastRunAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
  finishedAt: string;
}

/**
 * 一条线索的「已触达」汇总：只统计真正发成功的触达明细。
 * 列表筛选（已触达 / 未触达）与「仅触达从未跟进的」默认选项都以它为准，
 * 避免同一批线索第二天被再发一遍。
 */
export interface LeadTouchSummary {
  count: number;
  lastAt: string;
  lastChannel: LeadTouchChannel;
}

export interface LeadTouchItem {
  id: string;
  taskId: string;
  leadId: string;
  customerId: string;
  company: string;
  contact: string;
  phone: string;
  email: string;
  channel: LeadTouchChannel;
  seq: number;
  status: LeadTouchItemStatus;
  renderedText: string;
  errorMessage: string;
  sentAt: string;
  createdAt: string;
}

/** 老库升级用：MySQL 不支持 ADD COLUMN IF NOT EXISTS，只能先问 information_schema */
async function ensureColumn(pool: Pool, table: string, column: string, definition: string): Promise<void> {
  const [rows] = await pool.query<(RowDataPacket & { n: number })[]>(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (Number(rows[0]?.n || 0) > 0) return;
  await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
}

export async function ensureLeadTouchSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_touch_tasks (
      id VARCHAR(80) NOT NULL PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL DEFAULT '',
      owner_id VARCHAR(64) NOT NULL DEFAULT '',
      created_by VARCHAR(64) NOT NULL DEFAULT '',
      name VARCHAR(200) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'running',
      interval_minutes INT NOT NULL DEFAULT 1,
      channel_policy VARCHAR(24) NOT NULL DEFAULT 'whatsapp',
      template TEXT NULL,
      email_subject VARCHAR(300) NOT NULL DEFAULT '',
      total_count INT NOT NULL DEFAULT 0,
      sent_count INT NOT NULL DEFAULT 0,
      failed_count INT NOT NULL DEFAULT 0,
      skipped_count INT NOT NULL DEFAULT 0,
      consecutive_failures INT NOT NULL DEFAULT 0,
      next_run_at DATETIME(3) NULL,
      last_run_at DATETIME(3) NULL,
      last_error VARCHAR(1000) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      finished_at DATETIME(3) NULL,
      KEY idx_lead_touch_due (status, next_run_at),
      KEY idx_lead_touch_scope (team_id, owner_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_touch_items (
      id VARCHAR(80) NOT NULL PRIMARY KEY,
      task_id VARCHAR(80) NOT NULL,
      team_id VARCHAR(64) NOT NULL DEFAULT '',
      owner_id VARCHAR(64) NOT NULL DEFAULT '',
      lead_id VARCHAR(64) NOT NULL DEFAULT '',
      customer_id VARCHAR(64) NOT NULL DEFAULT '',
      company VARCHAR(200) NOT NULL DEFAULT '',
      contact VARCHAR(100) NOT NULL DEFAULT '',
      phone VARCHAR(80) NOT NULL DEFAULT '',
      email VARCHAR(200) NOT NULL DEFAULT '',
      channel VARCHAR(16) NOT NULL DEFAULT 'whatsapp',
      seq INT NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      rendered_text TEXT NULL,
      error_message VARCHAR(500) NOT NULL DEFAULT '',
      sent_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_lead_touch_item_task (task_id, status, seq)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  // 老库升级：通道相关列是后加的，已存在的库不会走上面的 CREATE，这里逐列补齐
  await ensureColumn(pool, "lead_touch_tasks", "channel_policy", "channel_policy VARCHAR(24) NOT NULL DEFAULT 'whatsapp' AFTER interval_minutes");
  await ensureColumn(pool, "lead_touch_tasks", "email_subject", "email_subject VARCHAR(300) NOT NULL DEFAULT '' AFTER template");
  await ensureColumn(pool, "lead_touch_items", "email", "email VARCHAR(200) NOT NULL DEFAULT '' AFTER phone");
  await ensureColumn(pool, "lead_touch_items", "channel", "channel VARCHAR(16) NOT NULL DEFAULT 'whatsapp' AFTER email");
}

interface TaskRow extends RowDataPacket {
  id: string;
  team_id: string;
  owner_id: string;
  created_by: string;
  name: string;
  status: string;
  interval_minutes: number;
  channel_policy: string;
  template: string | null;
  email_subject: string;
  total_count: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  consecutive_failures: number;
  next_run_at: Date | string | null;
  last_run_at: Date | string | null;
  last_error: string;
  created_at: Date | string;
  updated_at: Date | string;
  finished_at: Date | string | null;
}

interface ItemRow extends RowDataPacket {
  id: string;
  task_id: string;
  lead_id: string;
  customer_id: string;
  company: string;
  contact: string;
  phone: string;
  email: string;
  channel: string;
  seq: number;
  status: string;
  rendered_text: string | null;
  error_message: string;
  sent_at: Date | string | null;
  created_at: Date | string;
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

function toTask(row: TaskRow): LeadTouchTask {
  return {
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    createdBy: row.created_by,
    name: row.name,
    status: (row.status as LeadTouchTaskStatus) || "running",
    intervalMinutes: Math.max(LEAD_TOUCH_MIN_INTERVAL, Number(row.interval_minutes) || LEAD_TOUCH_DEFAULT_INTERVAL),
    channelPolicy: normalizeChannelPolicy(row.channel_policy),
    template: row.template || "",
    emailSubject: row.email_subject || "",
    totalCount: Number(row.total_count) || 0,
    sentCount: Number(row.sent_count) || 0,
    failedCount: Number(row.failed_count) || 0,
    skippedCount: Number(row.skipped_count) || 0,
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    nextRunAt: toIso(row.next_run_at),
    lastRunAt: toIso(row.last_run_at),
    lastError: row.last_error || "",
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    finishedAt: toIso(row.finished_at)
  };
}

function toItem(row: ItemRow): LeadTouchItem {
  return {
    id: row.id,
    taskId: row.task_id,
    leadId: row.lead_id,
    customerId: row.customer_id,
    company: row.company,
    contact: row.contact,
    phone: row.phone,
    email: row.email || "",
    channel: (row.channel === "email" ? "email" : "whatsapp") as LeadTouchChannel,
    seq: Number(row.seq) || 0,
    status: (row.status as LeadTouchItemStatus) || "pending",
    renderedText: row.rendered_text || "",
    errorMessage: row.error_message || "",
    sentAt: toIso(row.sent_at),
    createdAt: toIso(row.created_at)
  };
}

export interface LeadTouchNewItem {
  leadId: string;
  customerId: string;
  company: string;
  contact: string;
  phone: string;
  email: string;
  channel: LeadTouchChannel;
  status: LeadTouchItemStatus;
  renderedText: string;
  errorMessage: string;
}

export class MysqlLeadTouchRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: {
    id: string;
    teamId: string;
    ownerId: string;
    createdBy: string;
    name: string;
    intervalMinutes: number;
    channelPolicy: LeadTouchChannelPolicy;
    template: string;
    emailSubject: string;
    items: LeadTouchNewItem[];
    initialSkipped: number;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO lead_touch_tasks
        (id, team_id, owner_id, created_by, name, status, interval_minutes, channel_policy, template, email_subject, total_count,
         sent_count, failed_count, skipped_count, consecutive_failures, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, 0, 0, ?, 0, ?, ?, ?)`,
      [
        input.id, input.teamId, input.ownerId, input.createdBy, input.name, input.intervalMinutes,
        input.channelPolicy, input.template, input.emailSubject, input.items.length,
        input.initialSkipped, new Date(), new Date(), new Date()
      ]
    );
    if (!input.items.length) return;
    const values = input.items.map((item, index) => [
      `lti_${randomUUID()}`,
      input.id,
      input.teamId,
      input.ownerId,
      item.leadId,
      item.customerId,
      item.company,
      item.contact,
      item.phone,
      item.email,
      item.channel,
      index + 1,
      item.status,
      item.renderedText,
      item.errorMessage
    ]);
    await this.pool.query(
      `INSERT INTO lead_touch_items
        (id, task_id, team_id, owner_id, lead_id, customer_id, company, contact, phone, email, channel, seq, status, rendered_text, error_message, created_at, updated_at)
       VALUES ?`,
      [values.map((row) => [...row, new Date(), new Date()])]
    );
  }

  async get(id: string): Promise<LeadTouchTask | null> {
    const [rows] = await this.pool.query<TaskRow[]>("SELECT * FROM lead_touch_tasks WHERE id = ? LIMIT 1", [id]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  async list(teamId: string, ownerId: string, limit = 20): Promise<LeadTouchTask[]> {
    const [rows] = await this.pool.query<TaskRow[]>(
      "SELECT * FROM lead_touch_tasks WHERE team_id = ? AND owner_id = ? ORDER BY created_at DESC LIMIT ?",
      [teamId, ownerId, Math.max(1, Math.min(100, limit))]
    );
    return rows.map(toTask);
  }

  /** 最近一条还在跑（或暂停待恢复）的任务：页面刷新后用它接续进度 */
  async active(teamId: string, ownerId: string): Promise<LeadTouchTask | null> {
    const [rows] = await this.pool.query<TaskRow[]>(
      `SELECT * FROM lead_touch_tasks
        WHERE team_id = ? AND owner_id = ? AND status IN ('running', 'paused')
        ORDER BY created_at DESC LIMIT 1`,
      [teamId, ownerId]
    );
    return rows[0] ? toTask(rows[0]) : null;
  }

  async items(taskId: string, limit = 60): Promise<LeadTouchItem[]> {
    const [rows] = await this.pool.query<ItemRow[]>(
      "SELECT * FROM lead_touch_items WHERE task_id = ? ORDER BY seq ASC LIMIT ?",
      [taskId, Math.max(1, Math.min(200, limit))]
    );
    return rows.map(toItem);
  }

  async dueTask(): Promise<LeadTouchTask | null> {
    // 时间列统一由 JS Date 写入（mysql2 按会话时区格式化/解析，往返一致），
    // 所以这里也必须用 JS 时间比较——拿 UTC_TIMESTAMP() 比会差出时区偏移。
    const [rows] = await this.pool.query<TaskRow[]>(
      `SELECT * FROM lead_touch_tasks
        WHERE status = 'running' AND next_run_at IS NOT NULL AND next_run_at <= ?
        ORDER BY next_run_at ASC LIMIT 1`,
      [new Date()]
    );
    return rows[0] ? toTask(rows[0]) : null;
  }

  async nextPendingItem(taskId: string): Promise<LeadTouchItem | null> {
    const [rows] = await this.pool.query<ItemRow[]>(
      "SELECT * FROM lead_touch_items WHERE task_id = ? AND status = 'pending' ORDER BY seq ASC LIMIT 1",
      [taskId]
    );
    return rows[0] ? toItem(rows[0]) : null;
  }

  /**
   * 回填逐条定制文案（CLI / AI 生成的那份）：只动还没发的明细。
   * 发送时 deliverTouchItem 优先用 rendered_text，为空才按模板渲染，
   * 所以这一步写完，任务照旧跑，只是每条发出去的话不一样了。
   */
  async updatePendingText(taskId: string, leadId: string, text: string): Promise<number> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE lead_touch_items SET rendered_text = ?, updated_at = ?
        WHERE task_id = ? AND lead_id = ? AND status = 'pending'`,
      [text.slice(0, 4000), new Date(), taskId, leadId]
    );
    return result.affectedRows;
  }

  /** 同一批线索是否已经排在别的任务里等着发（防重复建任务把同一条线索发两遍） */
  async pendingLeadIds(ownerId: string, leadIds: string[]): Promise<string[]> {
    if (!leadIds.length) return [];
    const [rows] = await this.pool.query<(RowDataPacket & { lead_id: string })[]>(
      `SELECT DISTINCT i.lead_id FROM lead_touch_items i
         JOIN lead_touch_tasks t ON t.id = i.task_id
        WHERE t.owner_id = ? AND t.status IN ('running', 'paused') AND i.status = 'pending'
          AND i.lead_id IN (?)`,
      [ownerId, leadIds]
    );
    return rows.map((row) => row.lead_id);
  }

  /**
   * 这批线索里哪些已经被「一键触达」真正发出去过（status='sent'）。
   * 一次 GROUP BY 取回，供列表筛选与创建任务时的默认防重发使用，不做 N+1。
   */
  async summaryForLeads(leadIds: string[]): Promise<Map<string, LeadTouchSummary>> {
    const map = new Map<string, LeadTouchSummary>();
    if (!leadIds.length) return map;
    const [rows] = await this.pool.query<(RowDataPacket & { lead_id: string; total: number; last_at: Date | string | null; channel: string })[]>(
      `SELECT i.lead_id, COUNT(*) AS total, MAX(i.sent_at) AS last_at,
              SUBSTRING_INDEX(GROUP_CONCAT(i.channel ORDER BY i.sent_at DESC, i.id DESC), ',', 1) AS channel
         FROM lead_touch_items i
        WHERE i.status = 'sent' AND i.lead_id IN (?)
        GROUP BY i.lead_id`,
      [leadIds]
    );
    for (const row of rows) {
      map.set(row.lead_id, {
        count: Number(row.total) || 0,
        lastAt: toIso(row.last_at),
        lastChannel: row.channel === "email" ? "email" : "whatsapp"
      });
    }
    return map;
  }

  async markItemSent(itemId: string, customerId: string): Promise<void> {
    const now = new Date();
    await this.pool.query(
      "UPDATE lead_touch_items SET status = 'sent', customer_id = ?, sent_at = ?, updated_at = ? WHERE id = ?",
      [customerId, now, now, itemId]
    );
  }

  async markItemFailed(itemId: string, reason: string): Promise<void> {
    await this.pool.query(
      "UPDATE lead_touch_items SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
      [reason.slice(0, 480), new Date(), itemId]
    );
  }

  async markItemSkipped(itemId: string, reason: string): Promise<void> {
    await this.pool.query(
      "UPDATE lead_touch_items SET status = 'skipped', error_message = ?, updated_at = ? WHERE id = ?",
      [reason.slice(0, 480), new Date(), itemId]
    );
  }

  /** 推进一轮：记数 + 把下一次执行时间推到 interval 之后 */
  private async advance(
    taskId: string,
    intervalMinutes: number,
    patch: { sent?: number; failed?: number; skipped?: number; error?: string; resetFailures?: boolean }
  ): Promise<void> {
    const now = new Date();
    const nextRunAt = new Date(now.getTime() + Math.max(1, intervalMinutes) * 60_000);
    await this.pool.query(
      `UPDATE lead_touch_tasks SET
         sent_count = sent_count + ?,
         failed_count = failed_count + ?,
         skipped_count = skipped_count + ?,
         consecutive_failures = ${patch.resetFailures ? "0" : "consecutive_failures + ?"},
         last_run_at = ?,
         next_run_at = ?,
         last_error = ?,
         updated_at = ?
       WHERE id = ?`,
      patch.resetFailures
        ? [patch.sent || 0, patch.failed || 0, patch.skipped || 0, now, nextRunAt, (patch.error || "").slice(0, 900), now, taskId]
        : [patch.sent || 0, patch.failed || 0, patch.skipped || 0, patch.failed ? 1 : 0, now, nextRunAt, (patch.error || "").slice(0, 900), now, taskId]
    );
  }

  async recordSent(taskId: string, intervalMinutes: number): Promise<void> {
    await this.advance(taskId, intervalMinutes, { sent: 1, resetFailures: true });
  }

  async recordFailed(taskId: string, intervalMinutes: number, reason: string): Promise<number> {
    await this.advance(taskId, intervalMinutes, { failed: 1, error: reason });
    const task = await this.get(taskId);
    return task?.consecutiveFailures || 0;
  }

  async recordSkipped(taskId: string, intervalMinutes: number, reason: string): Promise<void> {
    await this.advance(taskId, intervalMinutes, { skipped: 1, error: reason });
  }

  async pause(taskId: string, reason: string): Promise<void> {
    await this.pool.query(
      "UPDATE lead_touch_tasks SET status = 'paused', next_run_at = NULL, last_error = ?, updated_at = ? WHERE id = ? AND status = 'running'",
      [reason.slice(0, 900), new Date(), taskId]
    );
  }

  async resume(taskId: string): Promise<void> {
    const now = new Date();
    await this.pool.query(
      `UPDATE lead_touch_tasks SET status = 'running', consecutive_failures = 0, last_error = '',
         next_run_at = ?, finished_at = NULL, updated_at = ?
       WHERE id = ? AND status IN ('paused', 'stopped')`,
      [now, now, taskId]
    );
  }

  async finish(taskId: string, status: "completed" | "stopped"): Promise<void> {
    const now = new Date();
    await this.pool.query(
      "UPDATE lead_touch_tasks SET status = ?, next_run_at = NULL, finished_at = ?, updated_at = ? WHERE id = ?",
      [status, now, now, taskId]
    );
    if (status !== "stopped") return;
    const [result] = await this.pool.query<ResultSetHeader>(
      "UPDATE lead_touch_items SET status = 'skipped', error_message = '任务被停止，本条未发送', updated_at = ? WHERE task_id = ? AND status = 'pending'",
      [now, taskId]
    );
    if (result.affectedRows > 0) {
      await this.pool.query(
        "UPDATE lead_touch_tasks SET skipped_count = skipped_count + ?, updated_at = ? WHERE id = ?",
        [result.affectedRows, now, taskId]
      );
    }
  }
}

let leadTouchRepository: MysqlLeadTouchRepository | null = null;

export function setLeadTouchRepository(value: MysqlLeadTouchRepository | null) {
  leadTouchRepository = value;
}

export function getLeadTouchRepository(): MysqlLeadTouchRepository | null {
  return leadTouchRepository;
}

// ---------------------------------------------------------------------------
// 模板与线索
// ---------------------------------------------------------------------------

/** 线索有没有可用的 WhatsApp 号码（纯数字至少 6 位，太短的当脏数据） */
export function pickLeadPhone(lead: Pick<Lead, "phone">): string {
  const raw = String(lead.phone || "").trim();
  const digits = raw.replace(/[^0-9]/g, "");
  return digits.length >= 6 ? raw : "";
}

const LEAD_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

/** 线索有没有可用的邮箱（形如 a@b.cc 才认，明显不是邮箱的当脏数据） */
export function pickLeadEmail(lead: Pick<Lead, "email">): string {
  const raw = String(lead.email || "").trim();
  return LEAD_EMAIL_PATTERN.test(raw) ? raw : "";
}

/**
 * 把渠道策略解析成这条线索实际要走的通道（按发送顺序）。
 * 返回空数组 = 按当前策略这条线索发不出去，调用方要记 skipped 并写明原因。
 */
export function resolveTouchChannels(
  lead: Pick<Lead, "phone" | "email">,
  policy: LeadTouchChannelPolicy
): LeadTouchChannel[] {
  const hasPhone = Boolean(pickLeadPhone(lead));
  const hasEmail = Boolean(pickLeadEmail(lead));
  switch (policy) {
    case "email":
      return hasEmail ? ["email"] : [];
    case "both":
      return [
        ...(hasPhone ? (["whatsapp"] as LeadTouchChannel[]) : []),
        ...(hasEmail ? (["email"] as LeadTouchChannel[]) : [])
      ];
    case "email_first":
      return hasEmail ? ["email"] : hasPhone ? ["whatsapp"] : [];
    case "whatsapp_first":
      return hasPhone ? ["whatsapp"] : hasEmail ? ["email"] : [];
    default:
      return hasPhone ? ["whatsapp"] : [];
  }
}

/** 按策略发不出去时给用户看的理由 */
export function touchMissReason(policy: LeadTouchChannelPolicy): string {
  if (policy === "email") return "线索没有可用邮箱";
  if (policy === "whatsapp") return "缺少 WhatsApp 号码";
  return "线索既没有 WhatsApp 号码也没有邮箱";
}

export function renderTouchTemplate(template: string, vars: Record<string, string>): string {
  return String(template || "").replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (_match, key: string) => vars[key] ?? "");
}

/**
 * 表单线索的原始问答（"问题:回答" 逐行，来自官网 / 平台询盘表）拆成能直接进模板的几个槽位。
 * 不解析这一层，模板里就只能写 {{contact}} 这种通用变量，写不出「你现在的痛点 / 你现在怎么测」。
 */
export interface TouchFormVars {
  /** 表单 full name 的第一个词，称呼用 */
  first: string;
  pain: string;
  industry: string;
  material: string;
  method: string;
}

/** 表单里的答案常带下划线占位（oven_/_lab_sampling_），换成正常人话 */
function humanizeFormValue(value: string): string {
  return String(value || "")
    .replace(/_+/g, " ")
    // 表单里的 "*" 是勾选残留（feed_&*grain）：去掉后把 & 两边留一个空格
    .replace(/\*+/g, "")
    .replace(/\s*&\s*/g, " & ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyInquiryKey(rawKey: string): keyof TouchFormVars | "name" | "company" | "country" | "email" | "phone" | "" {
  const key = rawKey.toLowerCase().replace(/[?？\s]+$/g, "");
  if (key.includes("challenge") || key.includes("pain point") || key.includes("biggest problem")) return "pain";
  if (key.includes("industry")) return "industry";
  if (key.includes("material")) return "material";
  if (key.includes("how do you measure") || key.includes("measure moisture today")) return "method";
  if (key.includes("full name") || key === "name") return "name";
  if (key.includes("company")) return "company";
  if (key.includes("country")) return "country";
  if (key.includes("email") || key.includes("e-mail")) return "email";
  if (key.includes("phone") || key.includes("whatsapp")) return "phone";
  return "";
}

/** 解析询盘原文里的问答对；兼容 "询盘原文：" 前缀（同步时拼进去的）和 ｜ 分隔 */
export function parseInquiryForm(text: string): Record<string, string> {
  const raw = String(text || "");
  const body = raw.includes("询盘原文：") ? raw.slice(raw.indexOf("询盘原文：") + "询盘原文：".length) : raw;
  const form: Record<string, string> = {};
  for (const line of body.split(/\n+|｜/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const slot = classifyInquiryKey(line.slice(0, colon).trim());
    const value = line.slice(colon + 1).trim();
    if (slot && value && !form[slot]) form[slot] = value;
  }
  return form;
}

function firstName(fullName: string): string {
  const cleaned = String(fullName || "").replace(/^(mr|mrs|ms|miss|dr)\.?\s+/i, "").trim();
  return cleaned.split(/\s+/)[0] || "there";
}

/** 表单答案句首大写（"High maintenance"）塞进句子中间会突兀，改成小写；"I ..." 和缩写保持原样 */
function lowerFirst(text: string): string {
  if (!text) return text;
  if (/^I\b/.test(text)) return text;
  if (/^[A-Z]{2,}/.test(text)) return text;
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** 「你现在怎么测」放进 "you use ___ now" 这种句式里，先把明显的语法地雷拆掉 */
function methodPhrase(raw: string): string {
  const text = humanizeFormValue(raw);
  if (!text) return "your current method";
  const lower = text.toLowerCase();
  if (/^we (don't|do not|never)\b/.test(lower)) return "no regular measurement";
  // 表单里最常见的「烘箱 + 实验室」组合，直译成 oven / lab sampling 很生硬，收敛成口语说法
  if (lower.includes("oven") && lower.includes("lab")) return "lab oven testing";
  const body = /^we\s+/.test(lower) ? text.slice(3) : text;
  // 剩下带斜杠的答案（meter / handheld）换成 or，读起来才像人话
  return body.replace(/\s*\/\s*/g, " or ");
}

/**
 * 痛点放进 "I know your pain point that ___" 里。
 * 表单答案两种都有：整句（It is always to wet）和名词短语（high maintenance）——
 * 后者直接塞进去会缺谓语，补一个 "it is" 才成句。
 */
function painClause(raw: string): string {
  const text = lowerFirst(humanizeFormValue(raw));
  if (!text) return "accuracy is a challenge";
  const hasPredicate = /\b(is|are|was|were|it|we|i|always|too|can't|cannot|do|does|not)\b/i.test(text);
  return hasPredicate ? text : `it is ${text}`;
}

export function touchTemplateVars(
  lead: Pick<Lead, "company" | "contact" | "country" | "phone" | "email" | "inquiryContent" | "remark">,
  me: string
): Record<string, string> {
  const form = parseInquiryForm(lead.inquiryContent || lead.remark || "");
  const contact = String(lead.contact || "").trim();
  return {
    company: String(lead.company || "").trim() || "your company",
    contact: contact || "there",
    first: firstName(contact),
    country: String(lead.country || "").trim(),
    me: String(me || "").trim() || "your LONGTEC contact",
    phone: String(lead.phone || "").trim(),
    email: String(lead.email || "").trim(),
    /** 表单里的痛点：原话通常很口语（It is always to wet），AI 会改写成通顺英文 */
    pain: painClause(form.pain || ""),
    /** 现在怎么测：oven_/_lab_sampling → oven / lab sampling */
    method: methodPhrase(form.method || ""),
    material: humanizeFormValue(form.material || "") || "your material",
    industry: humanizeFormValue(form.industry || "") || "your industry"
  };
}

interface GgWaBindingLite {
  mode?: string;
  status?: string;
  clientId?: string;
}

/**
 * 发送前把线索落成客户：消息要挂在「即刻沟通」的会话上，没有客户就没有会话。
 * 已转化的线索直接复用原客户，只补齐缺失的号码。
 */
function ensureCustomerForLead(lead: Lead): Customer {
  const store = getStore();
  const existing = lead.convertedCustomerId
    ? store.customers.find((item) => item.id === lead.convertedCustomerId)
    : store.customers.find((item) => item.teamId === lead.teamId && item.ownerId === lead.ownerId && item.company === lead.company);
  const phone = pickLeadPhone(lead);
  if (existing) {
    if (!existing.whatsapp && phone) existing.whatsapp = phone;
    if (!existing.phone && phone) existing.phone = phone;
    if (!existing.email && lead.email) existing.email = String(lead.email).trim();
    if (!lead.convertedCustomerId) lead.convertedCustomerId = existing.id;
    return existing;
  }
  const customer: Customer = {
    id: `c_wa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    company: lead.company,
    country: lead.country || "未知",
    contact: lead.contact || "待维护",
    whatsapp: phone,
    phone,
    email: lead.email || "",
    ownerId: lead.ownerId,
    teamId: lead.teamId,
    stage: "已联系",
    amount: 0,
    health: 72,
    source: LEAD_TOUCH_SOURCE_LABEL,
    grade: "C",
    nextReminder: "跟进首次 WhatsApp 触达结果",
    wecomBound: false,
    billingName: lead.company,
    companyFullName: lead.company,
    billingAddress: "",
    documentContact: lead.contact || lead.email || "",
    defaultPortDischarge: "",
    defaultIncoterm: "",
    defaultPaymentTerm: ""
  };
  store.customers.unshift(customer);
  lead.convertedCustomerId = customer.id;
  return customer;
}

type TouchOutcome =
  | { kind: "sent"; customerId: string }
  | { kind: "failed"; reason: string }
  | { kind: "skipped"; reason: string }
  | { kind: "pause"; reason: string };

/**
 * WhatsApp 通道：必须是任务发起人自己的登录态，绝不用别人的号代发。
 * 掉线是「可以 30 秒修好」的瞬时问题，所以返回 pause（不消费这一条，恢复后从这里续发）。
 */
async function deliverWhatsappItem(
  task: LeadTouchTask,
  item: LeadTouchItem,
  lead: Lead,
  vars: Record<string, string>
): Promise<TouchOutcome> {
  const store = getStore();
  const phone = pickLeadPhone(lead) || item.phone;
  if (!phone) return { kind: "skipped", reason: "线索没有可用的 WhatsApp 号码" };

  const binding = await readJsonSetting<GgWaBindingLite | null>(`whatsapp.gg.binding:${task.ownerId}`, null);
  const clientId = String(binding?.clientId || "");
  if (binding?.mode !== "web-scan" || !clientId) {
    return { kind: "pause", reason: "「即刻沟通」尚未连接 WhatsApp，扫码登录后点「继续」即可续发" };
  }
  const status = whatsappWebManager.getClientStatus(clientId);
  if (status !== "connected") {
    return { kind: "pause", reason: `「即刻沟通」当前状态为 ${status}，请在「即刻沟通」里唤醒会话后点「继续」` };
  }

  const text = (item.renderedText || "").trim()
    || renderTouchTemplate(task.template || LEAD_TOUCH_DEFAULT_TEMPLATE, vars).trim();
  if (!text) return { kind: "skipped", reason: "模板渲染后为空，检查 {{变量}} 是否写错" };

  // 到这一步才建客户：掉线暂停不该顺手造出一条客户记录
  const customer = ensureCustomerForLead(lead);
  whatsappWebManager.touchActivity(clientId);
  let delivered = false;
  let waMessageId = "";
  try {
    const sent = await whatsappWebManager.sendMessage(clientId, phone, text);
    delivered = sent.ok;
    waMessageId = sent.waMessageId;
  } catch (error) {
    return { kind: "failed", reason: error instanceof Error ? error.message : "WhatsApp 发送异常" };
  }
  if (!delivered) return { kind: "failed", reason: "WhatsApp 返回发送失败（会话可能已掉线）" };

  const nowIso = new Date().toISOString();
  store.whatsappMessages.push({
    id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    customerId: customer.id,
    direction: "outbound" as const,
    content: text,
    contentTranslated: "",
    mediaUrl: "",
    status: "sent",
    waMessageId: waMessageId || `gg_touch_${Date.now()}`,
    createdAt: nowIso
  });
  store.customerActivities.unshift({
    id: `ca_wa_${Date.now()}`,
    customerId: customer.id,
    type: "whatsapp",
    content: `[WhatsApp 自动触达] ${text}`,
    operatorId: task.ownerId,
    nextReminder: customer.nextReminder || "",
    createdAt: currentMinuteText()
  });
  lead.lastActivityAt = "刚刚";
  await store.persist();
  return { kind: "sent", customerId: customer.id };
}

/**
 * 邮件通道：走 CRM 同一个发件箱（dispatchOutboundEmail），
 * 因此发信保护（日限额 / 同域名频率 / 退信率）、外发台账、已发送归档、打开追踪全都自动生效。
 * 没配 SMTP 属于「要去个人信息页填一次」的配置问题，返回 pause 不消费这一条。
 */
async function deliverEmailItem(
  task: LeadTouchTask,
  item: LeadTouchItem,
  lead: Lead,
  vars: Record<string, string>
): Promise<TouchOutcome> {
  const store = getStore();
  const to = pickLeadEmail(lead) || item.email;
  if (!to) return { kind: "skipped", reason: "线索没有可用邮箱" };
  const user = store.users.find((entry) => entry.id === task.ownerId);
  if (!user) return { kind: "skipped", reason: "发件账号不存在或已离职" };
  if (!user.outboundEmail || !user.smtpHost || !user.smtpUser || !user.smtpPassword) {
    return { kind: "pause", reason: "当前账号还没配置发件邮箱 / SMTP，到「个人信息」里填好后点「继续」即可续发" };
  }
  const body = (item.renderedText || "").trim()
    || renderTouchTemplate(task.template || LEAD_TOUCH_DEFAULT_TEMPLATE, vars).trim();
  if (!body) return { kind: "skipped", reason: "模板渲染后为空，检查 {{变量}} 是否写错" };
  const subject = renderTouchTemplate(task.emailSubject || LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT, vars).trim()
    || "LONGTEC";
  const customer = ensureCustomerForLead(lead);

  try {
    await dispatchOutboundEmail(store, user, {
      // 一条明细一个 requestId：重试同一条不会重复投递（撞上就是幂等回放）
      requestId: `lead-touch-${item.id}`,
      entityType: "lead",
      entityId: lead.id,
      to,
      subject,
      body,
      source: LEAD_TOUCH_SOURCE_LABEL
    });
  } catch (error) {
    return { kind: "failed", reason: outboundEmailError(error, user) };
  }

  store.customerActivities.unshift({
    id: `ca_mail_${Date.now()}`,
    customerId: customer.id,
    type: "email",
    content: `[邮件自动触达] ${subject}`,
    operatorId: task.ownerId,
    nextReminder: customer.nextReminder || "",
    createdAt: currentMinuteText()
  });
  lead.lastActivityAt = "刚刚";
  await store.persist();
  return { kind: "sent", customerId: customer.id };
}

async function deliverTouchItem(task: LeadTouchTask, item: LeadTouchItem): Promise<TouchOutcome> {
  const store = getStore();
  const lead = store.leads.find((entry) => entry.id === item.leadId && entry.teamId === task.teamId);
  if (!lead || lead.deletedAt) return { kind: "skipped", reason: "线索已删除" };
  const me = store.users.find((user) => user.id === task.ownerId)?.name || "";
  const vars = touchTemplateVars(lead, me);
  // 未转化的线索由各通道在「确认要发」之后落成客户：
  // 聊天要挂在会话上，邮件也要留在客户时间线上（暂停/跳过不该造客户）
  return item.channel === "email"
    ? deliverEmailItem(task, item, lead, vars)
    : deliverWhatsappItem(task, item, lead, vars);
}

// ---------------------------------------------------------------------------
// 调度器：每 5 秒看一眼有没有到期任务，一次只发一条
// ---------------------------------------------------------------------------

let leadTouchTimer: NodeJS.Timeout | null = null;
let leadTouchBusy = false;
let leadTouchRunning = false;

async function runOneDueTask(): Promise<void> {
  const repository = getLeadTouchRepository();
  if (!repository) return;
  const task = await repository.dueTask();
  if (!task) return;

  const item = await repository.nextPendingItem(task.id);
  if (!item) {
    await repository.finish(task.id, "completed");
    return;
  }

  const outcome = await deliverTouchItem(task, item);
  if (outcome.kind === "sent") {
    await repository.markItemSent(item.id, outcome.customerId);
    await repository.recordSent(task.id, task.intervalMinutes);
    return;
  }
  if (outcome.kind === "skipped") {
    await repository.markItemSkipped(item.id, outcome.reason);
    await repository.recordSkipped(task.id, task.intervalMinutes, outcome.reason);
    return;
  }
  if (outcome.kind === "pause") {
    // 暂停不动这一条：它还是 pending，恢复后从这里接着发，不丢线索
    await repository.pause(task.id, outcome.reason);
    return;
  }
  await repository.markItemFailed(item.id, outcome.reason);
  const failures = await repository.recordFailed(task.id, task.intervalMinutes, outcome.reason);
  if (failures >= LEAD_TOUCH_MAX_CONSECUTIVE_FAILURES) {
    await repository.pause(task.id, `连续 ${failures} 条发送失败，已暂停：${outcome.reason}`);
  }
}

export async function tickLeadTouch(reason = "scheduled"): Promise<void> {
  if (leadTouchBusy) return;
  leadTouchBusy = true;
  try {
    await runOneDueTask();
  } catch (error) {
    console.error(`GoodJob CRM lead touch tick (${reason}) failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    leadTouchBusy = false;
  }
}

export function startLeadTouchScheduler(): void {
  if (process.env.LEAD_TOUCH_SCHEDULER === "false") {
    console.log("GoodJob CRM lead touch scheduler disabled (LEAD_TOUCH_SCHEDULER=false)");
    return;
  }
  if (leadTouchRunning) return;
  leadTouchRunning = true;
  leadTouchTimer = setInterval(() => void tickLeadTouch(), LEAD_TOUCH_POLL_MS);
  leadTouchTimer.unref?.();
  console.log(`GoodJob CRM lead touch scheduler enabled (poll ${LEAD_TOUCH_POLL_MS}ms)`);
  void tickLeadTouch("startup");
}

export async function stopLeadTouchScheduler(): Promise<void> {
  if (leadTouchTimer) clearInterval(leadTouchTimer);
  leadTouchTimer = null;
  leadTouchRunning = false;
  while (leadTouchBusy) await new Promise((resolve) => setTimeout(resolve, 25));
}
