// 邮件中心建表与列表常量
import { MailFolderKind } from "./types.js";
import type { Pool } from "mysql2/promise";

export const MAIL_FOLDER_KINDS: MailFolderKind[] = ["inbox", "sent", "trash", "junk", "drafts", "other"];

export const MAIL_BODY_LIMIT = 20_000;

export const MAIL_SNIPPET_LIMIT = 240;

export const MAIL_SOURCE_LIMIT = 2 * 1024 * 1024;

export function clampCursorLastUid(lastUid: number, storedMaxUid: number) {
  if (!Number.isFinite(lastUid) || lastUid <= 0) return 0;
  if (storedMaxUid > 0 && lastUid > storedMaxUid) return storedMaxUid;
  return lastUid;
}

export const SYNC_FOLDER_KINDS: MailFolderKind[] = ["inbox", "sent", "trash", "junk"];

export const FOLDER_LABELS: Record<MailFolderKind, string> = {
  inbox: "收件箱",
  sent: "已发送",
  trash: "垃圾箱",
  junk: "垃圾邮件",
  drafts: "草稿箱",
  other: "其他"
};

export function ensureMailCenterSchema(pool: Pool) {
  return pool.query(`CREATE TABLE IF NOT EXISTS mail_center_messages (
    id VARCHAR(80) PRIMARY KEY,
    owner_id VARCHAR(64) NOT NULL,
    team_id VARCHAR(64) NOT NULL,
    mailbox_id VARCHAR(80) NOT NULL,
    mailbox_email VARCHAR(200) NOT NULL DEFAULT '',
    folder VARCHAR(80) NOT NULL DEFAULT 'INBOX',
    folder_kind VARCHAR(16) NOT NULL DEFAULT 'inbox',
    uid INT NOT NULL DEFAULT 0,
    uid_validity VARCHAR(40) NOT NULL DEFAULT '',
    direction VARCHAR(16) NOT NULL DEFAULT 'inbound',
    message_id VARCHAR(255) NOT NULL DEFAULT '',
    in_reply_to VARCHAR(255) NOT NULL DEFAULT '',
    thread_key VARCHAR(255) NOT NULL DEFAULT '',
    subject VARCHAR(500) NOT NULL DEFAULT '',
    from_address VARCHAR(200) NOT NULL DEFAULT '',
    from_name VARCHAR(200) NOT NULL DEFAULT '',
    to_addresses TEXT,
    cc_addresses TEXT,
    sent_at DATETIME(3) NULL,
    snippet VARCHAR(500) NOT NULL DEFAULT '',
    body_text MEDIUMTEXT,
    has_attachments TINYINT(1) NOT NULL DEFAULT 0,
    size_bytes INT NOT NULL DEFAULT 0,
    entity_type VARCHAR(20) NOT NULL DEFAULT '',
    entity_id VARCHAR(80) NOT NULL DEFAULT '',
    match_source VARCHAR(16) NOT NULL DEFAULT '',
    read_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uk_mail_center_uid (mailbox_id, folder, uid),
    INDEX idx_mail_center_owner (owner_id, sent_at),
    INDEX idx_mail_center_folder (owner_id, team_id, folder_kind, sent_at),
    INDEX idx_mail_center_entity (entity_type, entity_id, sent_at),
    INDEX idx_mail_center_sender (from_address),
    INDEX idx_mail_center_thread (thread_key)
  )`).then(async () => {
    // 老库补列：1.4.23 建的表还没有 folder_kind。
    // 1060 = duplicate column，1061 = duplicate index，两者都表示"已经加过了"，直接吞掉。
    const swallow = (codes: string[]) => (error: unknown) => {
      const code = String((error as { code?: string })?.code || "");
      if (codes.includes(code)) return;
      throw error;
    };
    await pool.query(
      "ALTER TABLE mail_center_messages ADD COLUMN folder_kind VARCHAR(16) NOT NULL DEFAULT 'inbox' AFTER folder"
    ).catch(swallow(["ER_DUP_FIELDNAME", "1060"]));
    await pool.query(
      "ALTER TABLE mail_center_messages ADD INDEX idx_mail_center_folder (owner_id, team_id, folder_kind, sent_at)"
    ).catch(swallow(["ER_DUP_KEYNAME", "1061"]));
    // 老数据全是 INBOX，folder_kind 默认值已经对；这里只兜一次大小写不一致的历史行。
    await pool.query(
      "UPDATE mail_center_messages SET folder_kind = 'inbox' WHERE folder = 'INBOX' AND folder_kind <> 'inbox'"
    ).catch(() => undefined);
  });
}

export const MAIL_PREVIEW_LIMIT = 480;
