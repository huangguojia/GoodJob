/**
 * 抖音工作台 · 接口类型与请求封装
 *
 * 约束：所有请求走 ui.ts 的 api<T>()，不要在模块里手写 fetch ——
 * 那个封装统一处理了 401 跳登录、错误消息提取和 base path。
 */
import { api } from "../ui";

export type DouyinAuthStatus = "unknown" | "valid" | "expired" | "invalid";

export interface DouyinOverview {
  account: { nickname: string; avatarUrl: string; followers: number; videos: number; landingDomain: string };
  auth: { status: DouyinAuthStatus; expiresAt: string | null; scopeCount: number };
  kpi: { interactions7d: number; pendingDrafts: number; unrepliedComments: number; sentToday: number };
  trend: Array<{ date: string; digg: number; comment: number; collect: number }>;
  attribution: { leadsFromVideos: number; dealsFromVideos: number; amountFromVideos: number; coveredLeadCount: number };
  permissions: { canReply: boolean; canPublish: boolean };
  lastSyncAt: string | null;
  cli: { installed: boolean; version: string };
}

export interface DouyinMonitorSnapshot {
  authStatus: DouyinAuthStatus;
  authExpiresAt: string | null;
  secondsLeft: number | null;
  account: { nickname: string; avatarUrl: string; followerCount: number };
  counts: { videos: number; pendingDrafts: number; unrepliedComments: number; sentToday: number };
  cli: { installed: boolean; version: string; recentFailureRate: number };
  refreshedAt: string;
}

export interface DouyinVideoItem {
  itemId: string;
  title: string;
  coverUrl: string;
  shareUrl: string;
  mediaType: string;
  publishedAt: string | null;
  digg: number;
  comment: number;
  collect: number;
  share: number;
  interactions: number;
  playCount: number | null;
  finishRate: number | null;
  engagementRate: number | null;
  leads: number;
  deals: number;
  amount: number;
}

export interface DouyinCommentItem {
  commentId: string;
  videoItemId: string;
  parentId: string;
  authorName: string;
  text: string;
  likeCount: number;
  replyCount: number;
  publishedAt: string | null;
  intentScore: number | null;
  intentLabel: string;
  replied: boolean;
  convertedLeadId: string;
}

export interface DouyinDraftItem {
  id: string;
  ruleId: string;
  commentId: string;
  videoItemId: string;
  text: string;
  status: "pending" | "approved" | "sent" | "failed" | "rejected";
  draftSeq: number;
  dryRunOk: boolean;
  approvedBy: string;
  sentAt: string | null;
  errorText: string;
  createdAt: string;
}

export interface DouyinRuleItem {
  id: string;
  name: string;
  enabled: boolean;
  matchType: "keyword" | "regex" | "ai_intent";
  matchValue: string;
  template: string;
  mode: string;
  dailyLimit: number;
  lastRunAt: string | null;
}

export interface DouyinJobItem {
  id: string;
  kind: "publish" | "batch_reply" | "radar_scan";
  status: "pending" | "running" | "succeeded" | "failed" | "cancelled";
  stage: string;
  progress: number;
  errorText: string;
  result: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface DouyinHealth {
  ok?: boolean;
  code?: string;
  message?: string;
  cli: { installed: boolean; version: string; binary?: string; recentFailureRate: number };
  moduleEnabled?: boolean;
  configDir?: string;
  install?: { hint: string; env: string };
}

/** 抖音侧的统一错误形状：{ code, message } */
export interface DouyinErrorPayload {
  code?: string;
  message?: string;
}

// ---------------------------------------------------------------------------
// 请求封装
// ---------------------------------------------------------------------------

export const douyinApi = {
  overview: () => api<DouyinOverview>("/api/douyin/overview"),
  monitor: () => api<DouyinMonitorSnapshot>("/api/douyin/monitor"),
  health: () => api<DouyinHealth>("/api/douyin/health"),

  authBegin: () =>
    api<{ sessionId: string; qr: { kind: "image" | "ascii" | "link"; dataUrl?: string; text?: string; url?: string }; expiresInSec: number }>(
      "/api/douyin/auth/begin",
      { method: "POST", body: JSON.stringify({}) }
    ),
  authComplete: (sessionId: string) =>
    api<{ authStatus: DouyinAuthStatus; expiresAt: string | null }>("/api/douyin/auth/complete", {
      method: "POST",
      body: JSON.stringify({ sessionId })
    }),
  authLogout: () => api<{ ok: boolean }>("/api/douyin/auth/logout", { method: "POST", body: JSON.stringify({}) }),

  setAccount: (payload: { landingDomain?: string; refreshProfile?: boolean }) =>
    api<{ ok: boolean; account: { landingDomain: string; nickname: string }; profileError?: string }>(
      "/api/douyin/account",
      { method: "PATCH", body: JSON.stringify(payload) }
    ),

  videos: (query: { limit?: number; cursor?: string; refresh?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (query.limit) params.set("limit", String(query.limit));
    if (query.cursor) params.set("cursor", query.cursor);
    if (query.refresh) params.set("refresh", "1");
    const suffix = params.toString();
    return api<{ items: DouyinVideoItem[]; nextCursor: string | null; refreshError?: string }>(
      `/api/douyin/videos${suffix ? `?${suffix}` : ""}`
    );
  },
  videoDetail: (itemId: string) =>
    api<{ item: DouyinVideoItem; topComments: Array<{ commentId: string; authorName: string; text: string; likeCount: number; intentLabel: string; replied: boolean }> }>(
      `/api/douyin/videos/${encodeURIComponent(itemId)}`
    ),
  syncVideos: () => api<{ ok: boolean; fetched: number; written: number }>("/api/douyin/videos/sync", { method: "POST", body: JSON.stringify({}) }),

  comments: (query: { videoItemId?: string; intentLabel?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (query.videoItemId) params.set("videoItemId", query.videoItemId);
    if (query.intentLabel) params.set("intentLabel", query.intentLabel);
    if (query.limit) params.set("limit", String(query.limit));
    const suffix = params.toString();
    return api<{ items: DouyinCommentItem[]; nextCursor: string | null }>(`/api/douyin/comments${suffix ? `?${suffix}` : ""}`);
  },
  syncComments: (videoItemId: string) =>
    api<{ ok: boolean; fetched: number; written: number }>("/api/douyin/comments/sync", {
      method: "POST",
      body: JSON.stringify({ videoItemId })
    }),

  rules: () => api<{ items: DouyinRuleItem[] }>("/api/douyin/reply/rules"),
  createRule: (payload: { name: string; matchType: string; matchValue: string; template: string; dailyLimit: number }) =>
    api<{ ok: boolean }>("/api/douyin/reply/rules", { method: "POST", body: JSON.stringify(payload) }),
  patchRule: (id: string, payload: Record<string, unknown>) =>
    api<{ ok: boolean }>(`/api/douyin/reply/rules/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteRule: (id: string) =>
    api<{ ok: boolean }>(`/api/douyin/reply/rules/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({}) }),

  generateDrafts: (ruleId?: string) =>
    api<{ ok: boolean; generated: number; skippedByLimit: number; matchedComments: number; note: string }>(
      "/api/douyin/reply/drafts/generate",
      { method: "POST", body: JSON.stringify(ruleId ? { ruleId } : {}) }
    ),
  drafts: (status?: string) =>
    api<{ items: DouyinDraftItem[] }>(`/api/douyin/reply/drafts${status ? `?status=${encodeURIComponent(status)}` : ""}`),
  approveDraft: (id: string) =>
    api<{ ok: boolean; status: string; commentId: string; durationMs: number }>(
      `/api/douyin/reply/drafts/${encodeURIComponent(id)}/approve`,
      { method: "POST", body: JSON.stringify({}) }
    ),
  rejectDraft: (id: string, reason: string) =>
    api<{ ok: boolean }>(`/api/douyin/reply/drafts/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),
  batchApprove: (ids: string[]) =>
    api<{ taskId: string; status: string; count: number }>("/api/douyin/reply/drafts/batch-approve", {
      method: "POST",
      body: JSON.stringify({ ids })
    }),

  preflight: (localPath: string) =>
    api<{ ok: boolean; resolvedPath: string; attribution: { ready: boolean; landingDomain: string; hint: string } }>(
      "/api/douyin/publish/preflight",
      { method: "POST", body: JSON.stringify({ localPath }) }
    ),
  createPublishTask: (payload: { localPath: string; title: string; coverPath?: string; topics?: string[] }) =>
    api<{ taskId: string; status: string; attributionLinkHint: string }>("/api/douyin/publish/tasks", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  approvePublish: (taskId: string) =>
    api<{ taskId: string; status: string }>(`/api/douyin/publish/tasks/${encodeURIComponent(taskId)}/approve`, {
      method: "POST",
      body: JSON.stringify({})
    }),

  job: (id: string) => api<DouyinJobItem>(`/api/douyin/jobs/${encodeURIComponent(id)}`),

  radarSearch: (keyword: string, sortType: string) =>
    api<{ ok: boolean; keyword: string; raw: unknown }>(
      `/api/douyin/radar/search?keyword=${encodeURIComponent(keyword)}&sortType=${encodeURIComponent(sortType)}`
    ),
  radarScan: (videoItemIds: string[]) =>
    api<{ taskId: string }>("/api/douyin/radar/scan", { method: "POST", body: JSON.stringify({ videoItemIds }) }),
  toLead: (commentId: string) =>
    api<{ ok: boolean; leadId: string; duplicate: boolean; note: string }>("/api/douyin/radar/to-lead", {
      method: "POST",
      body: JSON.stringify({ commentId })
    }),

  importMetrics: (payload: {
    periodStart: string;
    periodEnd: string;
    rows: Array<{ itemId: string; playCount: number; finishRate: number; avgDuration: number }>;
  }) => api<{ ok: boolean; imported: number }>("/api/douyin/metrics/import", { method: "POST", body: JSON.stringify(payload) })
};
