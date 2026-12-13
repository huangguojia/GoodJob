// MySQL 仓储
import { normalizeMessageId } from "./journey.js";
import { MAIL_BODY_LIMIT, MAIL_FOLDER_KINDS } from "./schema.js";
import { iso, normalizeAddress, threadSubjectPrefix, toMysqlDate } from "./text.js";
import { MailFolderKind, MailListQuery, MailMessage } from "./types.js";
import type { Pool } from "mysql2/promise";
import { bumpMailboxSyncCache, getMailboxSyncEpoch } from "../sender-mailbox.js";

class MysqlMailCenterRepository {
  constructor(private readonly pool: Pool) {}

  async upsertMessage(message: Omit<MailMessage, "id" | "createdAt"> & { id?: string }) {
    const id = message.id || `mcm_${message.mailboxId.slice(0, 12)}_${message.folder.slice(0, 6)}_${message.uid}`;
    await this.pool.execute(
      `INSERT INTO mail_center_messages
        (id, owner_id, team_id, mailbox_id, mailbox_email, folder, folder_kind, uid, uid_validity, direction,
         message_id, in_reply_to, thread_key, subject, from_address, from_name, to_addresses, cc_addresses,
         sent_at, snippet, body_text, has_attachments, size_bytes, entity_type, entity_id, match_source,
         read_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         mailbox_email = VALUES(mailbox_email), folder_kind = VALUES(folder_kind), uid_validity = VALUES(uid_validity),
         direction = VALUES(direction),
         message_id = VALUES(message_id), in_reply_to = VALUES(in_reply_to), thread_key = VALUES(thread_key),
         subject = VALUES(subject), from_address = VALUES(from_address), from_name = VALUES(from_name),
         to_addresses = VALUES(to_addresses), cc_addresses = VALUES(cc_addresses), sent_at = VALUES(sent_at),
         snippet = VALUES(snippet), body_text = VALUES(body_text), has_attachments = VALUES(has_attachments),
         size_bytes = VALUES(size_bytes), entity_type = VALUES(entity_type), entity_id = VALUES(entity_id),
         match_source = VALUES(match_source), updated_at = VALUES(updated_at)`,
      [
        id, message.ownerId, message.teamId, message.mailboxId, message.mailboxEmail, message.folder,
        message.folderKind, message.uid, message.uidValidity, message.direction, message.messageId, message.inReplyTo,
        message.threadKey, message.subject.slice(0, 500), message.fromAddress, message.fromName.slice(0, 200),
        JSON.stringify(message.toAddresses || []), JSON.stringify(message.ccAddresses || []),
        toMysqlDate(message.sentAt), message.snippet, (message.bodyText || "").slice(0, MAIL_BODY_LIMIT),
        message.hasAttachments ? 1 : 0, message.sizeBytes || 0, message.entityType, message.entityId,
        message.matchSource, toMysqlDate(message.readAt), new Date(), new Date()
      ]
    );
    return id;
  }

  /** uidValidity 变化（邮箱重建）→ 旧 uid 全部失效，先清空该文件夹 */
  async resetFolder(mailboxId: string, folder: string) {
    await this.pool.execute(
      "DELETE FROM mail_center_messages WHERE mailbox_id = ? AND folder = ?",
      [mailboxId, folder]
    );
  }

  /** 已入库的最大 uid：用来发现「游标跑在库前面」的数据缺口 */
  async maxStoredUid(mailboxId: string, folder: string) {
    const [rows] = await this.pool.query(
      "SELECT MAX(uid) AS maxUid FROM mail_center_messages WHERE mailbox_id = ? AND folder = ?",
      [mailboxId, folder]
    );
    return Number((rows as Array<Record<string, unknown>>)[0]?.maxUid || 0);
  }

  private rowToMessage(row: Record<string, unknown>): MailMessage {
    const parseList = (raw: unknown): string[] => {
      const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || "");
      if (!text.trim()) return [];
      try {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    };
    return {
      id: String(row.id || ""),
      ownerId: String(row.owner_id || ""),
      teamId: String(row.team_id || ""),
      mailboxId: String(row.mailbox_id || ""),
      mailboxEmail: String(row.mailbox_email || ""),
      folder: String(row.folder || ""),
      folderKind: (String(row.folder_kind || "inbox") as MailFolderKind) || "inbox",
      uid: Number(row.uid || 0),
      uidValidity: String(row.uid_validity || ""),
      direction: String(row.direction || "inbound") === "outbound" ? "outbound" : "inbound",
      messageId: String(row.message_id || ""),
      inReplyTo: String(row.in_reply_to || ""),
      threadKey: String(row.thread_key || ""),
      subject: String(row.subject || ""),
      fromAddress: String(row.from_address || ""),
      fromName: String(row.from_name || ""),
      toAddresses: parseList(row.to_addresses),
      ccAddresses: parseList(row.cc_addresses),
      sentAt: iso(row.sent_at),
      snippet: String(row.snippet || ""),
      bodyText: String(row.body_text || ""),
      hasAttachments: Boolean(row.has_attachments),
      sizeBytes: Number(row.size_bytes || 0),
      entityType: (String(row.entity_type || "") as MailMessage["entityType"]) || "",
      entityId: String(row.entity_id || ""),
      matchSource: (String(row.match_source || "") as MailMessage["matchSource"]) || "",
      readAt: iso(row.read_at),
      createdAt: iso(row.created_at)
    };
  }

  async listMessages(ownerId: string, teamId: string, query: MailListQuery) {
    const where: string[] = ["owner_id = ?", "team_id = ?"];
    const params: unknown[] = [ownerId, teamId];
    if (query.mailboxId) { where.push("mailbox_id = ?"); params.push(query.mailboxId); }
    if (query.entityType) { where.push("entity_type = ?"); params.push(query.entityType); }
    if (query.entityId) { where.push("entity_id = ?"); params.push(query.entityId); }
    if (query.direction === "inbound" || query.direction === "outbound") {
      where.push("direction = ?"); params.push(query.direction);
    }
    // 文件夹过滤：默认为空时只看收件箱，避免收件箱列表里混进自己发出的信；
    // `all` 表示不限（搜索场景用）。
    const folderRaw = String(query.folder || "").trim().toLowerCase();
    if (folderRaw !== "all") {
      const kinds = folderRaw
        ? folderRaw.split(",").map((item) => item.trim()).filter((item) => MAIL_FOLDER_KINDS.includes(item as MailFolderKind))
        : ["inbox"];
      if (kinds.length) {
        where.push(`folder_kind IN (${kinds.map(() => "?").join(",")})`);
        params.push(...kinds);
      }
    }
    const keyword = (query.q || "").trim();
    if (keyword) {
      where.push("(subject LIKE ? OR from_address LIKE ? OR from_name LIKE ? OR snippet LIKE ?)");
      const like = `%${keyword.replace(/[%_]/g, (m) => `\\${m}`)}%`;
      params.push(like, like, like, like);
    }
    const limit = Math.min(Math.max(Number(query.limit) || 30, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);
    const [rows] = await this.pool.query(
      `SELECT * FROM mail_center_messages WHERE ${where.join(" AND ")}
       ORDER BY sent_at DESC, created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      params
    );
    const [countRows] = await this.pool.query(
      `SELECT COUNT(*) AS total FROM mail_center_messages WHERE ${where.join(" AND ")}`,
      params
    );
    const messages = (rows as Record<string, unknown>[]).map((row) => this.rowToMessage(row));
    const focusId = String(query.focusId || "").trim();
    if (focusId && !messages.some((message) => message.id === focusId)) {
      // 独立查、单独校验归属：不把它塞进 where，否则关键词/邮箱筛选会把它一起挡掉
      const [focusRows] = await this.pool.query(
        "SELECT * FROM mail_center_messages WHERE id = ? AND owner_id = ? AND team_id = ?",
        [focusId, ownerId, teamId]
      );
      const focusRow = (focusRows as Record<string, unknown>[])[0];
      if (focusRow) messages.unshift(this.rowToMessage(focusRow));
    }
    return { messages, total: Number((countRows as Array<{ total: number }>)[0]?.total || 0) };
  }

  async getMessage(ownerId: string, teamId: string, id: string) {
    const [rows] = await this.pool.query(
      "SELECT * FROM mail_center_messages WHERE id = ? AND owner_id = ? AND team_id = ?",
      [id, ownerId, teamId]
    );
    const row = (rows as Record<string, unknown>[])[0];
    return row ? this.rowToMessage(row) : null;
  }

  async markRead(ownerId: string, teamId: string, id: string) {
    await this.pool.execute(
      "UPDATE mail_center_messages SET read_at = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND team_id = ?",
      [new Date(), new Date(), id, ownerId, teamId]
    );
  }

  /** 标记为未读：清掉 read_at，列表里重新亮未读样式 */
  async markUnread(ownerId: string, teamId: string, id: string) {
    await this.pool.execute(
      "UPDATE mail_center_messages SET read_at = NULL, updated_at = ? WHERE id = ? AND owner_id = ? AND team_id = ?",
      [new Date(), id, ownerId, teamId]
    );
  }

  /** 按邮箱地址找往来邮件（客户速查的核心查询） */
  async messagesForAddresses(ownerId: string, teamId: string, addresses: string[], limit = 40) {
    const list = addresses.map(normalizeAddress).filter(Boolean);
    if (!list.length) return [] as MailMessage[];
    const placeholders = list.map(() => "?").join(",");
    const likeClauses = list.map(() => "(to_addresses LIKE ? OR cc_addresses LIKE ?)").join(" OR ");
    const likeParams = list.flatMap((address) => [`%"${address}"%`, `%"${address}"%`]);
    const [rows] = await this.pool.query(
      `SELECT * FROM mail_center_messages
       WHERE owner_id = ? AND team_id = ?
         AND folder_kind IN ('inbox', 'sent')
         AND (LOWER(from_address) IN (${placeholders}) OR ${likeClauses})
       ORDER BY sent_at DESC LIMIT ${Math.min(Math.max(limit, 1), 200)}`,
      [ownerId, teamId, ...list, ...likeParams]
    );
    return (rows as Record<string, unknown>[]).map((row) => this.rowToMessage(row));
  }

  /**
   * 同一线程的全部邮件：先从这封出发沿回复头向上/向下走，再按主题补齐。
   *
   * 两个证据缺一不可：
   * - thread_key 存的是「直接父信」的 Message-ID，A→B→C 里 B、C 的 key 不同，按 key 分组会把线截断；
   * - 客户来信常常根本没有 In-Reply-To（实测整条 AIR 线程全空），只走回复头只剩一封。
   * 主题补齐时会同时要求「同主题 + 同一个人/同域」，避免把别的客户的 "Re: inquiry" 串进来。
   */
  async messagesForThread(
    ownerId: string,
    teamId: string,
    seed: MailMessage,
    options: { counterpart?: string; subjectPrefix?: string } = {},
    limit = 200
  ) {
    const max = Math.min(Math.max(limit, 1), 500);
    const seen = new Map<string, MailMessage>([[seed.id, seed]]);
    const knownIds = new Set<string>();
    const collect = (message: MailMessage) => {
      for (const value of [message.messageId, message.inReplyTo]) {
        const id = normalizeMessageId(value || "");
        if (id) knownIds.add(id);
      }
    };
    collect(seed);
    let frontier = Array.from(knownIds);
    // 表里存的是原始 Message-ID（可能带尖括号、大小写不一），比较前必须同口径归一
    const colMessage = "LOWER(REPLACE(REPLACE(message_id, '<', ''), '>', ''))";
    const colReply = "LOWER(REPLACE(REPLACE(in_reply_to, '<', ''), '>', ''))";
    for (let round = 0; round < 8 && frontier.length && seen.size < max; round++) {
      const placeholders = frontier.map(() => "?").join(",");
      const [rows] = await this.pool.query(
        `SELECT * FROM mail_center_messages
         WHERE owner_id = ? AND team_id = ? AND folder_kind IN ('inbox', 'sent')
           AND (${colMessage} IN (${placeholders}) OR ${colReply} IN (${placeholders}))
         ORDER BY sent_at ASC LIMIT ${max}`,
        [ownerId, teamId, ...frontier, ...frontier]
      );
      const next: string[] = [];
      for (const row of rows as Record<string, unknown>[]) {
        const message = this.rowToMessage(row);
        if (seen.has(message.id)) continue;
        seen.set(message.id, message);
        for (const value of [message.messageId, message.inReplyTo]) {
          const id = normalizeMessageId(value || "");
          if (id && !knownIds.has(id)) {
            knownIds.add(id);
            next.push(id);
          }
        }
      }
      frontier = next;
    }

    const counterpart = normalizeAddress(options.counterpart || "");
    const subjectPrefix = String(options.subjectPrefix || "");
    if (counterpart && subjectPrefix && seen.size < max) {
      const domain = counterpart.split("@")[1] || "";
      // SQL 只做粗筛（%主题指纹%），精确认定在下面按同一个指纹函数做
      const core = subjectPrefix.slice(0, 18).replace(/[\\%_]/g, "\\$&");
      const [rows] = await this.pool.query(
        `SELECT * FROM mail_center_messages
         WHERE owner_id = ? AND team_id = ? AND folder_kind IN ('inbox', 'sent')
           AND LOWER(REPLACE(subject, ' ', '')) LIKE ?
         ORDER BY sent_at ASC LIMIT ${max}`,
        [ownerId, teamId, `%${core}%`]
      );
      for (const row of rows as Record<string, unknown>[]) {
        const message = this.rowToMessage(row);
        if (seen.has(message.id) || threadSubjectPrefix(message.subject) !== subjectPrefix) continue;
        const participants = [message.fromAddress, ...message.toAddresses, ...message.ccAddresses]
          .map((value) => normalizeAddress(value || ""));
        const samePerson = participants.includes(counterpart);
        const sameDomain = !!domain && participants.some((address) => address.endsWith(`@${domain}`));
        if (!samePerson && !sameDomain) continue;
        seen.set(message.id, message);
      }
    }

    return Array.from(seen.values())
      .sort((left, right) => String(left.sentAt || "").localeCompare(String(right.sentAt || "")));
  }

  async messagesForEntity(ownerId: string, teamId: string, entityType: string, entityId: string, limit = 200) {
    // 垃圾箱/垃圾邮件不进客户往来与旅程：客户把信扔进垃圾箱，不代表关系进展。
    const [rows] = await this.pool.query(
      `SELECT * FROM mail_center_messages
       WHERE owner_id = ? AND team_id = ? AND entity_type = ? AND entity_id = ?
         AND folder_kind IN ('inbox', 'sent')
       ORDER BY sent_at ASC LIMIT ${Math.min(Math.max(limit, 1), 500)}`,
      [ownerId, teamId, entityType, entityId]
    );
    return (rows as Record<string, unknown>[]).map((row) => this.rowToMessage(row));
  }

  /** 每个文件夹有多少封 / 多少未读，给界面的文件夹切换用 */
  async folderStats(ownerId: string, teamId: string, mailboxId = "") {
    const where = ["owner_id = ?", "team_id = ?"];
    const params: unknown[] = [ownerId, teamId];
    if (mailboxId) { where.push("mailbox_id = ?"); params.push(mailboxId); }
    const [rows] = await this.pool.query(
      `SELECT folder_kind,
              COUNT(*) AS total,
              SUM(CASE WHEN read_at IS NULL AND direction = 'inbound' THEN 1 ELSE 0 END) AS unread
         FROM mail_center_messages
        WHERE ${where.join(" AND ")}
        GROUP BY folder_kind`,
      params
    );
    const map = new Map<MailFolderKind, { total: number; unread: number }>();
    for (const row of rows as Record<string, unknown>[]) {
      map.set(String(row.folder_kind || "inbox") as MailFolderKind, {
        total: Number(row.total || 0),
        unread: Number(row.unread || 0)
      });
    }
    return map;
  }

  async accountStats(ownerId: string, teamId: string, mailboxIds: string[]) {
    const result = new Map<string, {
      total: number; unread: number; inbound: number; matched: number; lastAt: string;
      sent: number; trash: number; junk: number;
    }>();
    if (!mailboxIds.length) return result;
    const placeholders = mailboxIds.map(() => "?").join(",");
    const [rows] = await this.pool.query(
      `SELECT mailbox_id,
              SUM(CASE WHEN folder_kind = 'inbox' THEN 1 ELSE 0 END) AS total,
              SUM(CASE WHEN folder_kind = 'inbox' AND read_at IS NULL AND direction = 'inbound' THEN 1 ELSE 0 END) AS unread,
              SUM(CASE WHEN folder_kind = 'inbox' AND direction = 'inbound' THEN 1 ELSE 0 END) AS inbound,
              SUM(CASE WHEN folder_kind IN ('inbox', 'sent') AND entity_type <> '' THEN 1 ELSE 0 END) AS matched,
              SUM(CASE WHEN folder_kind = 'sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN folder_kind = 'trash' THEN 1 ELSE 0 END) AS trash,
              SUM(CASE WHEN folder_kind = 'junk' THEN 1 ELSE 0 END) AS junk,
              MAX(sent_at) AS last_at
         FROM mail_center_messages
        WHERE owner_id = ? AND team_id = ? AND mailbox_id IN (${placeholders})
        GROUP BY mailbox_id`,
      [ownerId, teamId, ...mailboxIds]
    );
    for (const row of rows as Record<string, unknown>[]) {
      result.set(String(row.mailbox_id), {
        total: Number(row.total || 0),
        unread: Number(row.unread || 0),
        inbound: Number(row.inbound || 0),
        matched: Number(row.matched || 0),
        sent: Number(row.sent || 0),
        trash: Number(row.trash || 0),
        junk: Number(row.junk || 0),
        lastAt: iso(row.last_at)
      });
    }
    return result;
  }

  async countByEntity(ownerId: string, teamId: string, entityType: string, entityIds: string[]) {
    const map = new Map<string, { total: number; inbound: number; lastAt: string }>();
    if (!entityIds.length) return map;
    const placeholders = entityIds.map(() => "?").join(",");
    const [rows] = await this.pool.query(
      `SELECT entity_id, COUNT(*) AS total,
              SUM(CASE WHEN direction = 'inbound' THEN 1 ELSE 0 END) AS inbound,
              MAX(sent_at) AS last_at
         FROM mail_center_messages
        WHERE owner_id = ? AND team_id = ? AND entity_type = ? AND entity_id IN (${placeholders})
          AND folder_kind IN ('inbox', 'sent')
        GROUP BY entity_id`,
      [ownerId, teamId, entityType, ...entityIds]
    );
    for (const row of rows as Record<string, unknown>[]) {
      map.set(String(row.entity_id), {
        total: Number(row.total || 0),
        inbound: Number(row.inbound || 0),
        lastAt: iso(row.last_at)
      });
    }
    return map;
  }

  async updateSyncState(mailboxId: string, state: {
    lastSyncAt: string;
    lastSyncStatus: string;
    lastSyncError: string;
    lastSyncScanned: number;
    lastSyncSaved: number;
    syncCursor: Record<string, { uidValidity: string; lastUid: number }>;
  }) {
    await this.pool.execute(
      `UPDATE sender_mailboxes SET last_sync_at = ?, last_sync_status = ?, last_sync_error = ?,
        last_sync_scanned = ?, last_sync_saved = ?, sync_cursor_json = ?, updated_at = ?
       WHERE id = ?`,
      [
        toMysqlDate(state.lastSyncAt), state.lastSyncStatus, state.lastSyncError.slice(0, 2000),
        state.lastSyncScanned, state.lastSyncSaved, JSON.stringify(state.syncCursor), new Date(), mailboxId
      ]
    );
    bumpMailboxSyncCache();
  }

  async setSyncSettings(mailboxId: string, syncEnabled: boolean, syncIntervalMinutes: number) {
    await this.pool.execute(
      "UPDATE sender_mailboxes SET sync_enabled = ?, sync_interval_minutes = ?, updated_at = ? WHERE id = ?",
      [syncEnabled ? 1 : 0, syncIntervalMinutes, new Date(), mailboxId]
    );
    bumpMailboxSyncCache();
  }

  async listAccountsForSync() {
    const [rows] = await this.pool.query(
      `SELECT id, owner_id, team_id, label, email, from_name, smtp_host, smtp_port, smtp_secure,
              smtp_user, imap_host, imap_port, imap_user, enabled, sync_enabled,
              sync_interval_minutes, last_sync_at, last_sync_status, sync_cursor_json
         FROM sender_mailboxes
        WHERE enabled = 1 AND sync_enabled = 1
        ORDER BY last_sync_at ASC`
    );
    return rows as Array<Record<string, unknown>>;
  }

  async listAccounts(ownerId: string, teamId: string) {
    const [rows] = await this.pool.query(
      `SELECT * FROM sender_mailboxes WHERE owner_id = ? AND team_id = ? ORDER BY created_at ASC`,
      [ownerId, teamId]
    );
    return rows as Array<Record<string, unknown>>;
  }
}

export let mailCenterRepository: MysqlMailCenterRepository | null = null;

export function setMailCenterRepository(repository: MysqlMailCenterRepository | null) {
  mailCenterRepository = repository;
}

export function getMailCenterRepository() {
  return mailCenterRepository;
}

export function createMysqlMailCenterRepository(pool: Pool) {
  return new MysqlMailCenterRepository(pool);
}
