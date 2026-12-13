// ---------------------------------------------------------------------------
// 抖音工作台 · 建表 + MySQL Repository
//
// 建表口径：只新增 douyin_* 前缀表，不改任何既有表结构；全部 CREATE TABLE IF NOT EXISTS，
// 天然幂等。时间列一律 DATETIME(3) NOT NULL，由 JS 写显式 Date ——
// 这套仓库的数据库时钟与容器时钟曾经错位过（见 store-factory 的 reportDatabaseClockSkew），
// 所以凡是我们自己写的表，不依赖 DB 的 CURRENT_TIMESTAMP。
//
// 不变量：repository 只在 store-factory / bootstrap 里创建，路由通过
// getDouyinRepository() 取；拿不到就是"存储不支持"，路由返回 503。
// ---------------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type {
  DouyinAccountRow,
  DouyinAttribution,
  DouyinCliCallRow,
  DouyinCommentRow,
  DouyinIntentLabel,
  DouyinJobKind,
  DouyinJobRow,
  DouyinJobStatus,
  DouyinMetricsImportRow,
  DouyinMonitorSnapshot,
  DouyinReplyDraftRow,
  DouyinReplyRuleRow,
  DouyinVideoRow
} from "./douyin-types.js";

// ---------------------------------------------------------------------------
// 建表
// ---------------------------------------------------------------------------

export async function ensureDouyinSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_accounts (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      nickname VARCHAR(120) NOT NULL DEFAULT '',
      avatar_url VARCHAR(512) NOT NULL DEFAULT '',
      sec_uid VARCHAR(120) NOT NULL DEFAULT '',
      follower_count INT NOT NULL DEFAULT 0,
      cli_config_dir VARCHAR(255) NOT NULL DEFAULT '',
      landing_domain VARCHAR(255) NOT NULL DEFAULT '',
      auth_status VARCHAR(32) NOT NULL DEFAULT 'unknown',
      auth_expires_at DATETIME(3) NULL,
      granted_scopes_json JSON NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_douyin_account_team (team_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_videos (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      item_id VARCHAR(120) NOT NULL,
      title VARCHAR(500) NOT NULL DEFAULT '',
      cover_url VARCHAR(512) NOT NULL DEFAULT '',
      share_url VARCHAR(512) NOT NULL DEFAULT '',
      media_type VARCHAR(32) NOT NULL DEFAULT '',
      published_at DATETIME(3) NULL,
      digg_count INT NOT NULL DEFAULT 0,
      comment_count INT NOT NULL DEFAULT 0,
      share_count INT NOT NULL DEFAULT 0,
      collect_count INT NOT NULL DEFAULT 0,
      play_count INT NULL,
      raw_json JSON NULL,
      fetched_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_douyin_account_item (account_id, item_id),
      KEY idx_douyin_video_team_time (team_id, published_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_comments (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      video_item_id VARCHAR(120) NOT NULL,
      comment_id VARCHAR(120) NOT NULL,
      parent_id VARCHAR(120) NOT NULL DEFAULT '',
      author_name VARCHAR(120) NOT NULL DEFAULT '',
      author_uid VARCHAR(120) NOT NULL DEFAULT '',
      text TEXT NULL,
      like_count INT NOT NULL DEFAULT 0,
      reply_count INT NOT NULL DEFAULT 0,
      published_at DATETIME(3) NULL,
      intent_score TINYINT NULL,
      intent_label VARCHAR(32) NOT NULL DEFAULT '',
      converted_lead_id VARCHAR(64) NOT NULL DEFAULT '',
      replied_at DATETIME(3) NULL,
      raw_json JSON NULL,
      fetched_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_douyin_account_comment (account_id, comment_id),
      KEY idx_douyin_comment_video (team_id, video_item_id),
      KEY idx_douyin_comment_intent (team_id, intent_score)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_reply_rules (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      name VARCHAR(120) NOT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      match_type VARCHAR(32) NOT NULL DEFAULT 'keyword',
      match_value TEXT NULL,
      template TEXT NULL,
      mode VARCHAR(32) NOT NULL DEFAULT 'draft',
      daily_limit INT NOT NULL DEFAULT 20,
      last_run_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      KEY idx_douyin_rule_team (team_id, enabled)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_reply_drafts (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      rule_id VARCHAR(64) NOT NULL DEFAULT '',
      comment_id VARCHAR(120) NOT NULL,
      video_item_id VARCHAR(120) NOT NULL,
      draft_text TEXT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      draft_seq INT NOT NULL DEFAULT 1,
      dry_run_ok TINYINT(1) NOT NULL DEFAULT 0,
      approved_by VARCHAR(64) NOT NULL DEFAULT '',
      approved_at DATETIME(3) NULL,
      sent_at DATETIME(3) NULL,
      error_text VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_douyin_comment_seq (account_id, comment_id, draft_seq),
      KEY idx_douyin_draft_status (team_id, status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_cli_calls (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      actor_id VARCHAR(64) NOT NULL DEFAULT '',
      command VARCHAR(255) NOT NULL,
      argv_redacted TEXT NULL,
      write_operation TINYINT(1) NOT NULL DEFAULT 0,
      dry_run TINYINT(1) NOT NULL DEFAULT 0,
      exit_code INT NOT NULL DEFAULT 0,
      ok TINYINT(1) NOT NULL DEFAULT 0,
      error_code VARCHAR(64) NOT NULL DEFAULT '',
      duration_ms INT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      KEY idx_douyin_call_team_time (team_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_metrics_imports (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      source VARCHAR(64) NOT NULL DEFAULT 'creator_center_csv',
      rows_json JSON NOT NULL,
      imported_by VARCHAR(64) NOT NULL DEFAULT '',
      imported_at DATETIME(3) NOT NULL,
      KEY idx_douyin_metrics_team_period (team_id, period_start)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS douyin_jobs (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      account_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      kind VARCHAR(32) NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      stage VARCHAR(64) NOT NULL DEFAULT '',
      progress TINYINT NOT NULL DEFAULT 0,
      payload_json JSON NOT NULL,
      result_json JSON NULL,
      error_text VARCHAR(500) NOT NULL DEFAULT '',
      created_by VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_douyin_job_team_status (team_id, status, created_at),
      KEY idx_douyin_job_account_kind (account_id, kind)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

interface AccountDbRow extends RowDataPacket {
  id: string; team_id: string; owner_id: string; nickname: string; avatar_url: string;
  sec_uid: string; follower_count: number; cli_config_dir: string; landing_domain: string;
  auth_status: string; auth_expires_at: Date | null; granted_scopes_json: unknown;
  created_at: Date; updated_at: Date;
}

interface VideoDbRow extends RowDataPacket {
  id: string; account_id: string; team_id: string; item_id: string; title: string;
  cover_url: string; share_url: string; media_type: string; published_at: Date | null;
  digg_count: number; comment_count: number; share_count: number; collect_count: number;
  play_count: number | null; raw_json: unknown; fetched_at: Date;
}

interface CommentDbRow extends RowDataPacket {
  id: string; account_id: string; team_id: string; video_item_id: string; comment_id: string;
  parent_id: string; author_name: string; author_uid: string; text: string | null;
  like_count: number; reply_count: number; published_at: Date | null;
  intent_score: number | null; intent_label: string; converted_lead_id: string;
  replied_at: Date | null; raw_json: unknown; fetched_at: Date;
}

interface RuleDbRow extends RowDataPacket {
  id: string; account_id: string; team_id: string; name: string; enabled: number;
  match_type: string; match_value: string | null; template: string | null;
  mode: string; daily_limit: number; last_run_at: Date | null; created_at: Date;
}

interface DraftDbRow extends RowDataPacket {
  id: string; account_id: string; team_id: string; rule_id: string; comment_id: string;
  video_item_id: string; draft_text: string | null; status: string; draft_seq: number;
  dry_run_ok: number; approved_by: string; approved_at: Date | null; sent_at: Date | null;
  error_text: string; created_at: Date;
}

interface JobDbRow extends RowDataPacket {
  id: string; account_id: string; team_id: string; kind: string; status: string;
  stage: string; progress: number; payload_json: unknown; result_json: unknown;
  error_text: string; created_by: string; created_at: Date; updated_at: Date;
}

function jsonText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string" && value) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return [];
    }
  }
  return [];
}

function mapAccount(row: AccountDbRow): DouyinAccountRow {
  return {
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url,
    secUid: row.sec_uid,
    followerCount: Number(row.follower_count) || 0,
    cliConfigDir: row.cli_config_dir,
    landingDomain: row.landing_domain,
    authStatus: (row.auth_status || "unknown") as DouyinAccountRow["authStatus"],
    authExpiresAt: row.auth_expires_at,
    grantedScopes: parseStringArray(row.granted_scopes_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapVideo(row: VideoDbRow): DouyinVideoRow {
  return {
    id: row.id,
    accountId: row.account_id,
    teamId: row.team_id,
    itemId: row.item_id,
    title: row.title,
    coverUrl: row.cover_url,
    shareUrl: row.share_url,
    mediaType: row.media_type,
    publishedAt: row.published_at,
    diggCount: Number(row.digg_count) || 0,
    commentCount: Number(row.comment_count) || 0,
    shareCount: Number(row.share_count) || 0,
    collectCount: Number(row.collect_count) || 0,
    playCount: row.play_count === null ? null : Number(row.play_count),
    rawJson: jsonText(row.raw_json),
    fetchedAt: row.fetched_at
  };
}

function mapComment(row: CommentDbRow): DouyinCommentRow {
  return {
    id: row.id,
    accountId: row.account_id,
    teamId: row.team_id,
    videoItemId: row.video_item_id,
    commentId: row.comment_id,
    parentId: row.parent_id,
    authorName: row.author_name,
    authorUid: row.author_uid,
    text: row.text || "",
    likeCount: Number(row.like_count) || 0,
    replyCount: Number(row.reply_count) || 0,
    publishedAt: row.published_at,
    intentScore: row.intent_score === null ? null : Number(row.intent_score),
    intentLabel: (row.intent_label || "") as DouyinIntentLabel,
    convertedLeadId: row.converted_lead_id,
    repliedAt: row.replied_at,
    rawJson: jsonText(row.raw_json),
    fetchedAt: row.fetched_at
  };
}

function mapRule(row: RuleDbRow): DouyinReplyRuleRow {
  return {
    id: row.id,
    accountId: row.account_id,
    teamId: row.team_id,
    name: row.name,
    enabled: Boolean(row.enabled),
    matchType: (row.match_type || "keyword") as DouyinReplyRuleRow["matchType"],
    matchValue: row.match_value || "",
    template: row.template || "",
    mode: row.mode || "draft",
    dailyLimit: Number(row.daily_limit) || 20,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at
  };
}

function mapDraft(row: DraftDbRow): DouyinReplyDraftRow {
  return {
    id: row.id,
    accountId: row.account_id,
    teamId: row.team_id,
    ruleId: row.rule_id,
    commentId: row.comment_id,
    videoItemId: row.video_item_id,
    draftText: row.draft_text || "",
    status: (row.status || "pending") as DouyinReplyDraftRow["status"],
    draftSeq: Number(row.draft_seq) || 1,
    dryRunOk: Boolean(row.dry_run_ok),
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    sentAt: row.sent_at,
    errorText: row.error_text,
    createdAt: row.created_at
  };
}

function mapJob(row: JobDbRow): DouyinJobRow {
  return {
    id: row.id,
    accountId: row.account_id,
    teamId: row.team_id,
    kind: row.kind as DouyinJobKind,
    status: row.status as DouyinJobStatus,
    stage: row.stage,
    progress: Number(row.progress) || 0,
    payloadJson: jsonText(row.payload_json),
    resultJson: jsonText(row.result_json),
    errorText: row.error_text,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export interface VideoQuery {
  from?: Date;
  to?: Date;
  limit: number;
  /** base64url(JSON.stringify([publishedAtISO, id]))；不用 offset，避免分页期间插入新行导致重复/漏行 */
  cursor?: string;
}

export interface CommentQuery {
  videoItemId?: string;
  intentLabel?: string;
  limit: number;
  cursor?: string;
}

export function encodeCursor(sortKey: Date | null, id: string): string {
  return Buffer.from(JSON.stringify([sortKey ? sortKey.toISOString() : "", id]), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { at: Date | null; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [at, id] = parsed as [unknown, unknown];
    if (typeof id !== "string") return null;
    const date = typeof at === "string" && at ? new Date(at) : null;
    return { at: date && !Number.isNaN(date.getTime()) ? date : null, id };
  } catch {
    return null;
  }
}

export class MysqlDouyinRepository {
  constructor(private readonly pool: Pool) {}

  // -------------------------------------------------------------------------
  // 账号
  // -------------------------------------------------------------------------

  async getAccount(teamId: string): Promise<DouyinAccountRow | null> {
    const [rows] = await this.pool.query<AccountDbRow[]>(
      "SELECT * FROM douyin_accounts WHERE team_id = ? ORDER BY updated_at DESC LIMIT 1",
      [teamId]
    );
    return rows.length ? mapAccount(rows[0]) : null;
  }

  async getAccountById(id: string): Promise<DouyinAccountRow | null> {
    const [rows] = await this.pool.query<AccountDbRow[]>("SELECT * FROM douyin_accounts WHERE id = ? LIMIT 1", [id]);
    return rows.length ? mapAccount(rows[0]) : null;
  }

  async upsertAccount(row: DouyinAccountRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_accounts
        (id, team_id, owner_id, nickname, avatar_url, sec_uid, follower_count, cli_config_dir,
         landing_domain, auth_status, auth_expires_at, granted_scopes_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         nickname = VALUES(nickname),
         avatar_url = VALUES(avatar_url),
         sec_uid = VALUES(sec_uid),
         follower_count = VALUES(follower_count),
         cli_config_dir = VALUES(cli_config_dir),
         landing_domain = VALUES(landing_domain),
         auth_status = VALUES(auth_status),
         auth_expires_at = VALUES(auth_expires_at),
         granted_scopes_json = VALUES(granted_scopes_json),
         updated_at = VALUES(updated_at)`,
      [
        row.id, row.teamId, row.ownerId, row.nickname, row.avatarUrl, row.secUid, row.followerCount,
        row.cliConfigDir, row.landingDomain, row.authStatus, row.authExpiresAt,
        JSON.stringify(row.grantedScopes || []), row.createdAt, row.updatedAt
      ]
    );
  }

  /** 账号若不存在则用该 team 的第一条记录初始化，避免"必须先登录才能写授权状态"的先鸡后蛋 */
  async ensureAccount(teamId: string, ownerId: string, cliConfigDir: string): Promise<DouyinAccountRow> {
    const existing = await this.getAccount(teamId);
    if (existing) return existing;
    const now = new Date();
    const row: DouyinAccountRow = {
      id: `dya_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
      teamId,
      ownerId,
      nickname: "",
      avatarUrl: "",
      secUid: "",
      followerCount: 0,
      cliConfigDir,
      landingDomain: "",
      authStatus: "unknown",
      authExpiresAt: null,
      grantedScopes: [],
      createdAt: now,
      updatedAt: now
    };
    await this.upsertAccount(row);
    return row;
  }

  async updateAuth(
    teamId: string,
    status: string,
    expiresAt: Date | null,
    scopes: string[]
  ): Promise<void> {
    await this.pool.query(
      `UPDATE douyin_accounts
          SET auth_status = ?, auth_expires_at = ?, granted_scopes_json = ?, updated_at = ?
        WHERE team_id = ?`,
      [status, expiresAt, JSON.stringify(scopes || []), new Date(), teamId]
    );
  }

  async setLandingDomain(teamId: string, domain: string): Promise<void> {
    await this.pool.query("UPDATE douyin_accounts SET landing_domain = ?, updated_at = ? WHERE team_id = ?", [
      domain,
      new Date(),
      teamId
    ]);
  }

  async patchAccountProfile(
    teamId: string,
    patch: { nickname?: string; avatarUrl?: string; secUid?: string; followerCount?: number }
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.nickname !== undefined) {
      sets.push("nickname = ?");
      values.push(patch.nickname);
    }
    if (patch.avatarUrl !== undefined) {
      sets.push("avatar_url = ?");
      values.push(patch.avatarUrl);
    }
    if (patch.secUid !== undefined) {
      sets.push("sec_uid = ?");
      values.push(patch.secUid);
    }
    if (patch.followerCount !== undefined) {
      sets.push("follower_count = ?");
      values.push(patch.followerCount);
    }
    if (!sets.length) return;
    sets.push("updated_at = ?");
    values.push(new Date(), teamId);
    await this.pool.query(`UPDATE douyin_accounts SET ${sets.join(", ")} WHERE team_id = ?`, values);
  }

  // -------------------------------------------------------------------------
  // 作品
  // -------------------------------------------------------------------------

  async listVideos(teamId: string, query: VideoQuery): Promise<DouyinVideoRow[]> {
    const where: string[] = ["team_id = ?"];
    const values: unknown[] = [teamId];
    if (query.from) {
      where.push("published_at >= ?");
      values.push(query.from);
    }
    if (query.to) {
      where.push("published_at <= ?");
      values.push(query.to);
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      // (published_at, id) 复合降序翻页；NULL 时间统一排最后
      where.push("(COALESCE(published_at, '1970-01-01') < ? OR (COALESCE(published_at, '1970-01-01') = ? AND id < ?))");
      values.push(cursor.at ?? new Date(0), cursor.at ?? new Date(0), cursor.id);
    }
    values.push(Math.max(1, Math.min(200, query.limit)));
    const [rows] = await this.pool.query<VideoDbRow[]>(
      `SELECT * FROM douyin_videos WHERE ${where.join(" AND ")}
        ORDER BY COALESCE(published_at, '1970-01-01') DESC, id DESC LIMIT ?`,
      values
    );
    return rows.map(mapVideo);
  }

  async getVideo(teamId: string, itemId: string): Promise<DouyinVideoRow | null> {
    const [rows] = await this.pool.query<VideoDbRow[]>(
      "SELECT * FROM douyin_videos WHERE team_id = ? AND item_id = ? LIMIT 1",
      [teamId, itemId]
    );
    return rows.length ? mapVideo(rows[0]) : null;
  }

  async countVideos(teamId: string): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM douyin_videos WHERE team_id = ?",
      [teamId]
    );
    return Number(rows[0]?.total) || 0;
  }

  /** 作品 upsert 保留已有 play_count：播放量只能来自手工导入，同步不能把它冲成 NULL */
  async upsertVideos(teamId: string, accountId: string, rows: DouyinVideoRow[]): Promise<number> {
    if (!rows.length) return 0;
    let affected = 0;
    const now = new Date();
    for (const row of rows) {
      const [result] = await this.pool.query<ResultSetHeader>(
        `INSERT INTO douyin_videos
          (id, account_id, team_id, item_id, title, cover_url, share_url, media_type, published_at,
           digg_count, comment_count, share_count, collect_count, play_count, raw_json, fetched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
           title = VALUES(title),
           cover_url = VALUES(cover_url),
           share_url = VALUES(share_url),
           media_type = VALUES(media_type),
           published_at = VALUES(published_at),
           digg_count = VALUES(digg_count),
           comment_count = VALUES(comment_count),
           share_count = VALUES(share_count),
           collect_count = VALUES(collect_count),
           raw_json = VALUES(raw_json),
           fetched_at = VALUES(fetched_at)`,
        [
          row.id, accountId, teamId, row.itemId, row.title, row.coverUrl, row.shareUrl, row.mediaType,
          row.publishedAt, row.diggCount, row.commentCount, row.shareCount, row.collectCount,
          row.playCount, row.rawJson || null, now
        ]
      );
      affected += result.affectedRows || 0;
    }
    return affected;
  }

  /**
   * 询盘归因：只认落地页上的 gj_dy 标记。
   *
   * 注意这个方法的诚实边界：线索里的 source_url 是**用户自己落地页**的地址，
   * 不是抖音站内链接。所以必须有 §3.6 的「发布时把 ?gj_dy=<itemId> 编进落地页」，
   * 否则这里永远返回空 Map —— 界面上那一列就该显示 —，而不是 0。
   */
  async attributeLeads(teamId: string, itemIds: string[]): Promise<Map<string, DouyinAttribution>> {
    const out = new Map<string, DouyinAttribution>();
    if (!itemIds.length) return out;
    const placeholders = itemIds.map(() => "?").join(",");
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT v.item_id AS item_id,
              COUNT(DISTINCT l.id) AS leads,
              SUM(CASE WHEN l.converted_deal_id <> '' THEN 1 ELSE 0 END) AS deals,
              COALESCE(SUM(CASE WHEN l.converted_deal_id <> '' THEN l.estimated_amount ELSE 0 END), 0) AS amount
         FROM douyin_videos v
         LEFT JOIN leads l
           ON l.team_id = v.team_id
          AND l.deleted_at IS NULL
          AND l.source_url LIKE CONCAT('%gj_dy=', v.item_id, '%')
        WHERE v.team_id = ? AND v.item_id IN (${placeholders})
        GROUP BY v.item_id`,
      [teamId, ...itemIds]
    );
    for (const row of rows) {
      const itemId = String(row.item_id || "");
      if (!itemId) continue;
      out.set(itemId, {
        leads: Number(row.leads) || 0,
        deals: Number(row.deals) || 0,
        amount: Number(row.amount) || 0
      });
    }
    return out;
  }

  /** 全团队归因合计（概览用）。`coveredLeadCount` 让界面能诚实标注"仅统计带来源链接的线索" */
  async attributionSummary(
    teamId: string
  ): Promise<{ leadsFromVideos: number; dealsFromVideos: number; amountFromVideos: number }> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT l.id) AS leads,
              SUM(CASE WHEN l.converted_deal_id <> '' THEN 1 ELSE 0 END) AS deals,
              COALESCE(SUM(CASE WHEN l.converted_deal_id <> '' THEN l.estimated_amount ELSE 0 END), 0) AS amount
         FROM leads l
        WHERE l.team_id = ?
          AND l.deleted_at IS NULL
          AND l.source_url LIKE '%gj_dy=%'`,
      [teamId]
    );
    const row = rows[0];
    return {
      leadsFromVideos: Number(row?.leads) || 0,
      dealsFromVideos: Number(row?.deals) || 0,
      amountFromVideos: Number(row?.amount) || 0
    };
  }

  /** 近 N 天按发布日聚合互动数（概览折线的数据源；不是按抓取时间） */
  async interactionTrend(
    teamId: string,
    days: number
  ): Promise<Array<{ date: string; digg: number; comment: number; collect: number }>> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(published_at, '%Y-%m-%d') AS d,
              COALESCE(SUM(digg_count), 0) AS digg,
              COALESCE(SUM(comment_count), 0) AS comment,
              COALESCE(SUM(collect_count), 0) AS collect
         FROM douyin_videos
        WHERE team_id = ? AND published_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
        GROUP BY d ORDER BY d ASC`,
      [teamId, days]
    );
    return rows.map((row) => ({
      date: String(row.d || ""),
      digg: Number(row.digg) || 0,
      comment: Number(row.comment) || 0,
      collect: Number(row.collect) || 0
    }));
  }

  // -------------------------------------------------------------------------
  // 评论
  // -------------------------------------------------------------------------

  async listComments(teamId: string, query: CommentQuery): Promise<DouyinCommentRow[]> {
    const where: string[] = ["team_id = ?"];
    const values: unknown[] = [teamId];
    if (query.videoItemId) {
      where.push("video_item_id = ?");
      values.push(query.videoItemId);
    }
    if (query.intentLabel) {
      where.push("intent_label = ?");
      values.push(query.intentLabel);
    }
    const cursor = decodeCursor(query.cursor);
    if (cursor) {
      where.push("(COALESCE(published_at, '1970-01-01') < ? OR (COALESCE(published_at, '1970-01-01') = ? AND id < ?))");
      values.push(cursor.at ?? new Date(0), cursor.at ?? new Date(0), cursor.id);
    }
    values.push(Math.max(1, Math.min(200, query.limit)));
    const [rows] = await this.pool.query<CommentDbRow[]>(
      `SELECT * FROM douyin_comments WHERE ${where.join(" AND ")}
        ORDER BY COALESCE(published_at, '1970-01-01') DESC, id DESC LIMIT ?`,
      values
    );
    return rows.map(mapComment);
  }

  async getComment(teamId: string, commentId: string): Promise<DouyinCommentRow | null> {
    const [rows] = await this.pool.query<CommentDbRow[]>(
      "SELECT * FROM douyin_comments WHERE team_id = ? AND comment_id = ? LIMIT 1",
      [teamId, commentId]
    );
    return rows.length ? mapComment(rows[0]) : null;
  }

  async countTopComments(teamId: string, videoItemId: string, limit: number): Promise<DouyinCommentRow[]> {
    const [rows] = await this.pool.query<CommentDbRow[]>(
      `SELECT * FROM douyin_comments WHERE team_id = ? AND video_item_id = ?
        ORDER BY like_count DESC, COALESCE(published_at, '1970-01-01') DESC LIMIT ?`,
      [teamId, videoItemId, Math.max(1, Math.min(50, limit))]
    );
    return rows.map(mapComment);
  }

  async upsertComments(teamId: string, accountId: string, rows: DouyinCommentRow[]): Promise<number> {
    if (!rows.length) return 0;
    let affected = 0;
    const now = new Date();
    for (const row of rows) {
      const [result] = await this.pool.query<ResultSetHeader>(
        `INSERT INTO douyin_comments
          (id, account_id, team_id, video_item_id, comment_id, parent_id, author_name, author_uid, text,
           like_count, reply_count, published_at, intent_score, intent_label, converted_lead_id,
           replied_at, raw_json, fetched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE
           parent_id = VALUES(parent_id),
           author_name = VALUES(author_name),
           author_uid = VALUES(author_uid),
           text = VALUES(text),
           like_count = VALUES(like_count),
           reply_count = VALUES(reply_count),
           published_at = VALUES(published_at),
           raw_json = VALUES(raw_json),
           fetched_at = VALUES(fetched_at)`,
        [
          row.id, accountId, teamId, row.videoItemId, row.commentId, row.parentId, row.authorName,
          row.authorUid, row.text, row.likeCount, row.replyCount, row.publishedAt, row.intentScore,
          row.intentLabel || "", row.convertedLeadId, row.repliedAt, row.rawJson || null, now
        ]
      );
      affected += result.affectedRows || 0;
    }
    return affected;
  }

  async markCommentReplied(teamId: string, commentId: string): Promise<void> {
    await this.pool.query("UPDATE douyin_comments SET replied_at = ? WHERE team_id = ? AND comment_id = ?", [
      new Date(),
      teamId,
      commentId
    ]);
  }

  async setIntent(teamId: string, commentId: string, score: number, label: string): Promise<void> {
    await this.pool.query(
      "UPDATE douyin_comments SET intent_score = ?, intent_label = ? WHERE team_id = ? AND comment_id = ?",
      [Math.max(0, Math.min(100, Math.round(score))), label, teamId, commentId]
    );
  }

  async linkLead(teamId: string, commentId: string, leadId: string): Promise<void> {
    await this.pool.query(
      "UPDATE douyin_comments SET converted_lead_id = ? WHERE team_id = ? AND comment_id = ?",
      [leadId, teamId, commentId]
    );
  }

  async countUnrepliedComments(teamId: string): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM douyin_comments WHERE team_id = ? AND replied_at IS NULL",
      [teamId]
    );
    return Number(rows[0]?.total) || 0;
  }

  /** 出稿候选：未回复、且当前没有 pending 草稿的评论 */
  async listCommentsForDrafting(teamId: string, limit: number): Promise<DouyinCommentRow[]> {
    const [rows] = await this.pool.query<CommentDbRow[]>(
      `SELECT c.* FROM douyin_comments c
        WHERE c.team_id = ?
          AND c.replied_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM douyin_reply_drafts d
             WHERE d.team_id = c.team_id AND d.comment_id = c.comment_id AND d.status IN ('pending','approved')
          )
        ORDER BY c.like_count DESC, COALESCE(c.published_at, '1970-01-01') DESC
        LIMIT ?`,
      [teamId, Math.max(1, Math.min(200, limit))]
    );
    return rows.map(mapComment);
  }

  // -------------------------------------------------------------------------
  // 规则 / 草稿
  // -------------------------------------------------------------------------

  async listRules(teamId: string): Promise<DouyinReplyRuleRow[]> {
    const [rows] = await this.pool.query<RuleDbRow[]>(
      "SELECT * FROM douyin_reply_rules WHERE team_id = ? ORDER BY created_at ASC",
      [teamId]
    );
    return rows.map(mapRule);
  }

  async insertRule(row: DouyinReplyRuleRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_reply_rules
        (id, account_id, team_id, name, enabled, match_type, match_value, template, mode, daily_limit, last_run_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.id, row.accountId, row.teamId, row.name, row.enabled ? 1 : 0, row.matchType,
        row.matchValue, row.template, row.mode, row.dailyLimit, row.lastRunAt, row.createdAt
      ]
    );
  }

  async patchRule(teamId: string, id: string, patch: Partial<DouyinReplyRuleRow>): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.name !== undefined) {
      sets.push("name = ?");
      values.push(patch.name);
    }
    if (patch.enabled !== undefined) {
      sets.push("enabled = ?");
      values.push(patch.enabled ? 1 : 0);
    }
    if (patch.matchValue !== undefined) {
      sets.push("match_value = ?");
      values.push(patch.matchValue);
    }
    if (patch.template !== undefined) {
      sets.push("template = ?");
      values.push(patch.template);
    }
    if (patch.dailyLimit !== undefined) {
      sets.push("daily_limit = ?");
      values.push(patch.dailyLimit);
    }
    if (patch.lastRunAt !== undefined) {
      sets.push("last_run_at = ?");
      values.push(patch.lastRunAt);
    }
    if (!sets.length) return;
    values.push(teamId, id);
    await this.pool.query(`UPDATE douyin_reply_rules SET ${sets.join(", ")} WHERE team_id = ? AND id = ?`, values);
  }

  async deleteRule(teamId: string, id: string): Promise<void> {
    await this.pool.query("DELETE FROM douyin_reply_rules WHERE team_id = ? AND id = ?", [teamId, id]);
  }

  async getRule(teamId: string, id: string): Promise<DouyinReplyRuleRow | null> {
    const [rows] = await this.pool.query<RuleDbRow[]>(
      "SELECT * FROM douyin_reply_rules WHERE team_id = ? AND id = ? LIMIT 1",
      [teamId, id]
    );
    return rows.length ? mapRule(rows[0]) : null;
  }

  async nextDraftSeq(accountId: string, commentId: string): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT COALESCE(MAX(draft_seq), 0) AS seq FROM douyin_reply_drafts WHERE account_id = ? AND comment_id = ?",
      [accountId, commentId]
    );
    return (Number(rows[0]?.seq) || 0) + 1;
  }

  async insertDraft(row: DouyinReplyDraftRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_reply_drafts
        (id, account_id, team_id, rule_id, comment_id, video_item_id, draft_text, status, draft_seq,
         dry_run_ok, approved_by, approved_at, sent_at, error_text, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.id, row.accountId, row.teamId, row.ruleId, row.commentId, row.videoItemId, row.draftText,
        row.status, row.draftSeq, row.dryRunOk ? 1 : 0, row.approvedBy, row.approvedAt, row.sentAt,
        row.errorText, row.createdAt
      ]
    );
  }

  async getDraft(teamId: string, id: string): Promise<DouyinReplyDraftRow | null> {
    const [rows] = await this.pool.query<DraftDbRow[]>(
      "SELECT * FROM douyin_reply_drafts WHERE team_id = ? AND id = ? LIMIT 1",
      [teamId, id]
    );
    return rows.length ? mapDraft(rows[0]) : null;
  }

  async listDrafts(teamId: string, status: string, limit: number): Promise<DouyinReplyDraftRow[]> {
    const [rows] = await this.pool.query<DraftDbRow[]>(
      `SELECT * FROM douyin_reply_drafts WHERE team_id = ? AND status = ?
        ORDER BY created_at ASC LIMIT ?`,
      [teamId, status, Math.max(1, Math.min(200, limit))]
    );
    return rows.map(mapDraft);
  }

  async listPendingDrafts(teamId: string, limit: number): Promise<DouyinReplyDraftRow[]> {
    const [rows] = await this.pool.query<DraftDbRow[]>(
      // 含 sending：否则别人正在发的那条会从待办里"消失"，用户以为丢了
      `SELECT * FROM douyin_reply_drafts WHERE team_id = ? AND status IN ('pending','sending','approved','failed')
        ORDER BY created_at ASC LIMIT ?`,
      [teamId, Math.max(1, Math.min(200, limit))]
    );
    return rows.map(mapDraft);
  }

  async countPendingDrafts(teamId: string): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM douyin_reply_drafts WHERE team_id = ? AND status IN ('pending','approved')",
      [teamId]
    );
    return Number(rows[0]?.total) || 0;
  }

  async patchDraft(teamId: string, id: string, patch: Partial<DouyinReplyDraftRow>): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      values.push(patch.status);
    }
    if (patch.dryRunOk !== undefined) {
      sets.push("dry_run_ok = ?");
      values.push(patch.dryRunOk ? 1 : 0);
    }
    if (patch.approvedBy !== undefined) {
      sets.push("approved_by = ?");
      values.push(patch.approvedBy);
    }
    if (patch.approvedAt !== undefined) {
      sets.push("approved_at = ?");
      values.push(patch.approvedAt);
    }
    if (patch.sentAt !== undefined) {
      sets.push("sent_at = ?");
      values.push(patch.sentAt);
    }
    if (patch.errorText !== undefined) {
      sets.push("error_text = ?");
      values.push(patch.errorText);
    }
    if (!sets.length) return;
    values.push(teamId, id);
    await this.pool.query(`UPDATE douyin_reply_drafts SET ${sets.join(", ")} WHERE team_id = ? AND id = ?`, values);
  }

  /** 当日已发送计数：只数 sent，失败不消耗日限（方案 §3.5 第 4 步） */
  /**
   * 原子认领一条草稿准备发送。
   *
   * 为什么必须是"条件 UPDATE 看 affectedRows"而不是"先 getDraft 判断再 patch"：
   * 后者在两次并发确认下都会读到 pending，于是两条回复都发出去（DY-SM-03 实测复现）。
   * 判断与写入必须在同一条 SQL 里完成。
   */
  async claimDraftForSend(teamId: string, id: string): Promise<boolean> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE douyin_reply_drafts
          SET status = 'sending', error_text = ''
        WHERE team_id = ? AND id = ? AND status IN ('pending','failed')`,
      [teamId, id]
    );
    return Number(result.affectedRows || 0) === 1;
  }

  /**
   * 把"卡在 sending"的草稿放回可重试状态。
   *
   * 场景：进程在认领之后、发送完成之前被杀（或断电）。不回收的话这条草稿永远发不出去，
   * 也不会出现在待办里。阈值必须大于 CLI 写超时（10 分钟），否则会去抢一条正在发的。
   */
  async recoverStaleSendingDrafts(teamId: string, olderThanMinutes = 30): Promise<number> {
    const [result] = await this.pool.query<ResultSetHeader>(
      `UPDATE douyin_reply_drafts
          SET status = 'failed', error_text = '上次发送中断，可重新确认'
        WHERE team_id = ? AND status = 'sending' AND created_at < (NOW(3) - INTERVAL ? MINUTE)`,
      [teamId, Math.max(1, Math.trunc(olderThanMinutes))]
    );
    return Number(result.affectedRows || 0);
  }

  async countSentToday(teamId: string, ruleId: string): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM douyin_reply_drafts
        WHERE team_id = ? AND (? = '' OR rule_id = ?) AND status = 'sent' AND sent_at >= CURDATE()`,
      [teamId, ruleId, ruleId]
    );
    return Number(rows[0]?.total) || 0;
  }

  // -------------------------------------------------------------------------
  // 任务
  // -------------------------------------------------------------------------

  async insertJob(row: DouyinJobRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_jobs
        (id, account_id, team_id, kind, status, stage, progress, payload_json, result_json,
         error_text, created_by, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.id, row.accountId, row.teamId, row.kind, row.status, row.stage, row.progress,
        row.payloadJson, row.resultJson || null, row.errorText, row.createdBy, row.createdAt, row.updatedAt
      ]
    );
  }

  async getJob(teamId: string, id: string): Promise<DouyinJobRow | null> {
    const [rows] = await this.pool.query<JobDbRow[]>(
      "SELECT * FROM douyin_jobs WHERE team_id = ? AND id = ? LIMIT 1",
      [teamId, id]
    );
    return rows.length ? mapJob(rows[0]) : null;
  }

  async patchJob(id: string, patch: Partial<DouyinJobRow>): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.status !== undefined) {
      sets.push("status = ?");
      values.push(patch.status);
    }
    if (patch.stage !== undefined) {
      sets.push("stage = ?");
      values.push(patch.stage);
    }
    if (patch.progress !== undefined) {
      sets.push("progress = ?");
      values.push(Math.max(0, Math.min(100, Math.round(patch.progress))));
    }
    if (patch.resultJson !== undefined) {
      sets.push("result_json = ?");
      values.push(patch.resultJson || null);
    }
    if (patch.errorText !== undefined) {
      sets.push("error_text = ?");
      values.push(patch.errorText.slice(0, 500));
    }
    if (!sets.length) return;
    sets.push("updated_at = ?");
    values.push(new Date(), id);
    await this.pool.query(`UPDATE douyin_jobs SET ${sets.join(", ")} WHERE id = ?`, values);
  }

  /**
   * 原子取下一个待执行任务：SELECT ... FOR UPDATE 后立刻置 running，同一事务内完成。
   * 不做 ORDER BY + LIMIT 的裸 UPDATE —— 那样拿不到"取中的是哪一行"。
   */
  async claimNextJob(): Promise<DouyinJobRow | null> {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.query<JobDbRow[]>(
        "SELECT * FROM douyin_jobs WHERE status = 'pending' ORDER BY created_at ASC LIMIT 1 FOR UPDATE"
      );
      if (!rows.length) {
        await connection.commit();
        return null;
      }
      const row = rows[0];
      const now = new Date();
      await connection.query("UPDATE douyin_jobs SET status = 'running', updated_at = ? WHERE id = ?", [now, row.id]);
      await connection.commit();
      return mapJob({ ...row, status: "running", updated_at: now });
    } catch (error) {
      await connection.rollback().catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }

  async listRunningJobs(teamId: string): Promise<DouyinJobRow[]> {
    const [rows] = await this.pool.query<JobDbRow[]>(
      "SELECT * FROM douyin_jobs WHERE team_id = ? AND status = 'running' ORDER BY created_at ASC",
      [teamId]
    );
    return rows.map(mapJob);
  }

  async listJobs(teamId: string, limit: number): Promise<DouyinJobRow[]> {
    const [rows] = await this.pool.query<JobDbRow[]>(
      "SELECT * FROM douyin_jobs WHERE team_id = ? ORDER BY created_at DESC LIMIT ?",
      [teamId, Math.max(1, Math.min(100, limit))]
    );
    return rows.map(mapJob);
  }

  // -------------------------------------------------------------------------
  // 快照 / 审计 / 指标
  // -------------------------------------------------------------------------

  async monitorSnapshot(teamId: string): Promise<DouyinMonitorSnapshot> {
    const account = await this.getAccount(teamId);
    const [videos, pendingDrafts, unreplied, sentToday] = await Promise.all([
      this.countVideos(teamId),
      this.countPendingDrafts(teamId),
      this.countUnrepliedComments(teamId),
      this.countSentToday(teamId, "")
    ]);
    const failureRate = await this.recentFailureRate(teamId);
    const expiresAt = account?.authExpiresAt ?? null;
    return {
      authStatus: account?.authStatus ?? "unknown",
      authExpiresAt: expiresAt,
      secondsLeft: expiresAt ? Math.round((expiresAt.getTime() - Date.now()) / 1000) : null,
      account: {
        nickname: account?.nickname ?? "",
        avatarUrl: account?.avatarUrl ?? "",
        followerCount: account?.followerCount ?? 0
      },
      counts: { videos, pendingDrafts, unrepliedComments: unreplied, sentToday },
      cli: { installed: false, version: "", recentFailureRate: failureRate },
      refreshedAt: new Date()
    };
  }

  async recentFailureRate(teamId: string, days = 7): Promise<number> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed
         FROM douyin_cli_calls
        WHERE team_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
      [teamId, days]
    );
    const total = Number(rows[0]?.total) || 0;
    if (!total) return 0;
    return Math.round(((Number(rows[0]?.failed) || 0) / total) * 100) / 100;
  }

  async insertCliCall(row: DouyinCliCallRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_cli_calls
        (team_id, actor_id, command, argv_redacted, write_operation, dry_run, exit_code, ok, error_code, duration_ms, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.teamId, row.actorId, row.command.slice(0, 255), row.argvRedacted, row.writeOperation ? 1 : 0,
        row.dryRun ? 1 : 0, row.exitCode, row.ok ? 1 : 0, row.errorCode, row.durationMs, new Date()
      ]
    );
  }

  async insertMetricsImport(row: DouyinMetricsImportRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO douyin_metrics_imports
        (id, account_id, team_id, period_start, period_end, source, rows_json, imported_by, imported_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        row.id, row.accountId, row.teamId, row.periodStart, row.periodEnd, row.source,
        row.rowsJson, row.importedBy, row.importedAt
      ]
    );
  }

  /**
   * 把最近一次导入的播放层指标按 item 聚合出来。
   * 只补 play_count 到作品表：别的指标（完播率/时长）留在 imports 里由界面直读，
   * 因为它们不是"作品行"的属性，而是"某次统计周期"的属性。
   */
  async metricsByItem(teamId: string): Promise<Map<string, { playCount: number; finishRate: number; avgDuration: number }>> {
    const out = new Map<string, { playCount: number; finishRate: number; avgDuration: number }>();
    const [rows] = await this.pool.query<RowDataPacket[]>(
      "SELECT rows_json FROM douyin_metrics_imports WHERE team_id = ? ORDER BY imported_at DESC LIMIT 1",
      [teamId]
    );
    const raw = rows.length ? rows[0].rows_json : null;
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return out;
      }
    }
    if (!Array.isArray(parsed)) return out;
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const itemId = String(record.itemId || "");
      if (!itemId) continue;
      out.set(itemId, {
        playCount: Number(record.playCount) || 0,
        finishRate: Number(record.finishRate) || 0,
        avgDuration: Number(record.avgDuration) || 0
      });
    }
    return out;
  }

  async latestMetricsImport(teamId: string): Promise<{ periodStart: string; periodEnd: string; importedAt: Date } | null> {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT period_start, period_end, imported_at FROM douyin_metrics_imports
        WHERE team_id = ? ORDER BY imported_at DESC LIMIT 1`,
      [teamId]
    );
    if (!rows.length) return null;
    const row = rows[0];
    return {
      periodStart: row.period_start instanceof Date ? row.period_start.toISOString().slice(0, 10) : String(row.period_start || ""),
      periodEnd: row.period_end instanceof Date ? row.period_end.toISOString().slice(0, 10) : String(row.period_end || ""),
      importedAt: row.imported_at instanceof Date ? row.imported_at : new Date()
    };
  }

  async applyPlayCounts(teamId: string, rows: Array<{ itemId: string; playCount: number }>): Promise<void> {
    for (const row of rows) {
      await this.pool.query("UPDATE douyin_videos SET play_count = ? WHERE team_id = ? AND item_id = ?", [
        Math.max(0, Math.round(row.playCount)),
        teamId,
        row.itemId
      ]);
    }
  }
}

// ---------------------------------------------------------------------------
// 单例挂载（与 exchange / mail-center 同款）
// ---------------------------------------------------------------------------

let activeRepository: MysqlDouyinRepository | null = null;

export function setDouyinRepository(repository: MysqlDouyinRepository | null): void {
  activeRepository = repository;
}

export function getDouyinRepository(): MysqlDouyinRepository | null {
  return activeRepository;
}
