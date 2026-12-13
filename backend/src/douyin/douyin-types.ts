// ---------------------------------------------------------------------------
// 抖音工作台 · 行类型与 CLI 返回类型
//
// 这里只放类型与常量，不放逻辑：逻辑在 douyin-cli / douyin-repository /
// douyin-job-runner 三个文件里。这样路由层 import 类型时不会拖进 spawn 依赖。
//
// 表的来源：docs/DOUYIN-SOCIAL-DEV-PLAN.md §2.2（8 张表）。
// CLI 返回结构的真实形状要等 P0-A 字段探测（docs/DOUYIN-CLI-FIELD-PROBE.md），
// 这里先用"只声明我们真正会读的字段 + 其余走 unknown"的写法，探测后只改本文件。
// ---------------------------------------------------------------------------

/** 授权状态：unknown=还没试过 / valid=可用 / expired=过期需重扫 / invalid=被平台拒绝 */
export type DouyinAuthStatus = "unknown" | "valid" | "expired" | "invalid";

/**
 * 草稿状态。
 *
 * `sending` 是"已被某次确认动作拿走"的占位：存在的唯一理由是防双击/并发重复发送。
 * 没有它的时候，两次并发确认都会读到 pending 然后各发一条（DY-SM-03 实测复现）。
 */
export type DouyinDraftStatus = "pending" | "sending" | "approved" | "sent" | "failed" | "rejected";

export type DouyinJobKind = "publish" | "batch_reply" | "radar_scan";

export type DouyinJobStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

/** 评论意图标签。'' = 还没打分（不是"无意图"） */
export type DouyinIntentLabel = "" | "purchase" | "question" | "irrelevant" | "competitor";

// ---------------------------------------------------------------------------
// 数据库行
// ---------------------------------------------------------------------------

export interface DouyinAccountRow {
  id: string;
  teamId: string;
  ownerId: string;
  nickname: string;
  avatarUrl: string;
  secUid: string;
  followerCount: number;
  /** 该账号实际使用的 CLI 配置目录（决定连的是哪一份登录态，见方案 §7.1） */
  cliConfigDir: string;
  /** 归因落地页域名；为空表示不做询盘归因（界面上那一列显示 —） */
  landingDomain: string;
  authStatus: DouyinAuthStatus;
  authExpiresAt: Date | null;
  grantedScopes: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface DouyinVideoRow {
  id: string;
  accountId: string;
  teamId: string;
  itemId: string;
  title: string;
  coverUrl: string;
  shareUrl: string;
  mediaType: string;
  publishedAt: Date | null;
  diggCount: number;
  commentCount: number;
  shareCount: number;
  collectCount: number;
  /** 平台不通过 CLI 提供播放量；只有手工导入创作者后台 CSV 才有值，否则 null */
  playCount: number | null;
  rawJson: string;
  fetchedAt: Date;
}

export interface DouyinCommentRow {
  id: string;
  accountId: string;
  teamId: string;
  videoItemId: string;
  commentId: string;
  parentId: string;
  authorName: string;
  authorUid: string;
  text: string;
  likeCount: number;
  replyCount: number;
  publishedAt: Date | null;
  intentScore: number | null;
  intentLabel: DouyinIntentLabel;
  convertedLeadId: string;
  repliedAt: Date | null;
  rawJson: string;
  fetchedAt: Date;
}

export interface DouyinReplyRuleRow {
  id: string;
  accountId: string;
  teamId: string;
  name: string;
  enabled: boolean;
  matchType: "keyword" | "regex" | "ai_intent";
  matchValue: string;
  template: string;
  /** 本期恒为 draft（只出草稿不自动发）；auto 不实现，字段保留是为了不改表 */
  mode: string;
  dailyLimit: number;
  lastRunAt: Date | null;
  createdAt: Date;
}

export interface DouyinReplyDraftRow {
  id: string;
  accountId: string;
  teamId: string;
  ruleId: string;
  commentId: string;
  videoItemId: string;
  draftText: string;
  status: DouyinDraftStatus;
  /** 同一评论第 N 次出稿：rejected 之后可以再出，唯一键是 (account, comment, seq) */
  draftSeq: number;
  dryRunOk: boolean;
  approvedBy: string;
  approvedAt: Date | null;
  sentAt: Date | null;
  errorText: string;
  createdAt: Date;
}

export interface DouyinCliCallRow {
  teamId: string;
  actorId: string;
  command: string;
  argvRedacted: string;
  writeOperation: boolean;
  dryRun: boolean;
  exitCode: number;
  ok: boolean;
  errorCode: string;
  durationMs: number;
}

export interface DouyinMetricsImportRow {
  id: string;
  accountId: string;
  teamId: string;
  /** DATE 列，用 YYYY-MM-DD 字符串写，避免时区把日期挪一天 */
  periodStart: string;
  periodEnd: string;
  source: string;
  rowsJson: string;
  importedBy: string;
  importedAt: Date;
}

export interface DouyinJobRow {
  id: string;
  accountId: string;
  teamId: string;
  kind: DouyinJobKind;
  status: DouyinJobStatus;
  stage: string;
  progress: number;
  payloadJson: string;
  resultJson: string;
  errorText: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// 聚合快照（monitor 唯一入口，方案 §3.5）
// ---------------------------------------------------------------------------

export interface DouyinMonitorSnapshot {
  authStatus: DouyinAuthStatus;
  authExpiresAt: Date | null;
  secondsLeft: number | null;
  account: { nickname: string; avatarUrl: string; followerCount: number };
  counts: {
    videos: number;
    pendingDrafts: number;
    unrepliedComments: number;
    sentToday: number;
  };
  cli: { installed: boolean; version: string; recentFailureRate: number };
  refreshedAt: Date;
}

/** 询盘归因：某条作品带来的线索数 / 成交数 / 成交金额 */
export interface DouyinAttribution {
  leads: number;
  deals: number;
  amount: number;
}

// ---------------------------------------------------------------------------
// CLI 返回类型（探测后按真实 JSON 收紧）
// ---------------------------------------------------------------------------

/** `douyin-open-cli user profile` 的可用子集 */
export interface DouyinCliProfile {
  nickname?: string;
  avatar_url?: string;
  avatarUrl?: string;
  sec_uid?: string;
  secUid?: string;
  follower_count?: number;
  followerCount?: number;
}

/** `video list` / `video get` 的单条作品 */
export interface DouyinCliVideo {
  item_id?: string;
  itemId?: string;
  aweme_id?: string;
  title?: string;
  desc?: string;
  cover_url?: string;
  coverUrl?: string;
  share_url?: string;
  shareUrl?: string;
  media_type?: string;
  create_time?: number;
  createTime?: number;
  published_at?: string;
  digg_count?: number;
  comment_count?: number;
  share_count?: number;
  collect_count?: number;
  statistics?: {
    digg_count?: number;
    comment_count?: number;
    share_count?: number;
    collect_count?: number;
    play_count?: number;
  };
}

/** `comment list` 的单条评论 */
export interface DouyinCliComment {
  comment_id?: string;
  commentId?: string;
  cid?: string;
  parent_id?: string;
  reply_id?: string;
  text?: string;
  content?: string;
  like_count?: number;
  reply_count?: number;
  create_time?: number;
  published_at?: string;
  user?: { nickname?: string; uid?: string; sec_uid?: string };
}

/** `auth login --begin` 的输出：二维码可能是图片也可能是终端字符画（P0-A 判定） */
export interface DouyinCliQrPayload {
  session_id?: string;
  sessionId?: string;
  expires_in_sec?: number;
  expiresInSec?: number;
  qr_code?: string;
  qrCode?: string;
  qr_url?: string;
  qrUrl?: string;
  /** base64 图片（含或不含 data: 前缀） */
  qr_image_base64?: string;
  qrImageBase64?: string;
  /** 终端字符画 */
  ascii?: string;
  qr_ascii?: string;
}

export const DOUYIN_SECTION_KEYS = [
  "overview",
  "videos",
  "publish",
  "comments",
  "reply",
  "radar",
  "avatar",
  "channels"
] as const;

export type DouyinSectionKey = (typeof DOUYIN_SECTION_KEYS)[number];
