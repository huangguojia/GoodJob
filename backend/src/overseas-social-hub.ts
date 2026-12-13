/**
 * 海外社媒多平台营销中心（Instagram / Facebook / TikTok / YouTube）：
 * 账号管理、一键多平台排期发布、AI 视频处理清单、评论意向识别与一键同步 CRM 线索。
 */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { encryptSecretValue } from "./credential-security.js";
import { readJsonSetting, writeJsonSetting } from "./json-settings.js";

export type OverseasPlatform = "instagram" | "facebook" | "tiktok" | "youtube";

export const OVERSEAS_PLATFORM_LABELS: Record<OverseasPlatform, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube"
};

export interface OverseasSocialAccount {
  id: string;
  platform: OverseasPlatform;
  handle: string;
  displayName: string;
  profileUrl: string;
  status: "connected" | "paused";
  encryptedToken?: string;
  ownerId: string;
  createdAt: string;
}

export interface OverseasScheduledPost {
  id: string;
  title: string;
  caption: string;
  mediaUrl: string;
  platforms: OverseasPlatform[];
  scheduledAt: string;
  status: "draft" | "scheduled" | "published";
  aiVideoOps: {
    autoSubtitle: boolean;
    smartRemix: boolean;
    deduplicate: boolean;
  };
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface OverseasCommentLead {
  id: string;
  platform: OverseasPlatform;
  postTitle: string;
  authorName: string;
  authorHandle: string;
  commentText: string;
  intentLevel: "high" | "medium" | "low";
  intentScore: number;
  matchedKeywords: string[];
  syncedLeadId?: string;
  createdAt: string;
}

export interface OverseasVideoJob {
  id: string;
  title: string;
  sourceUrl: string;
  trimStartSec: number;
  trimEndSec: number;
  remixClips: string[];
  subtitleLines: string[];
  deduplicateMode: "mirror_crop" | "speed_pitch" | "metadata_strip";
  srtPreview: string;
  ffmpegCommand: string;
  ffmpegAvailable: boolean;
  status: "ready" | "queued";
  ownerId: string;
  createdAt: string;
}

interface OverseasSocialStore {
  accounts: OverseasSocialAccount[];
  posts: OverseasScheduledPost[];
  comments: OverseasCommentLead[];
  videoJobs?: OverseasVideoJob[];
}

const HIGH_INTENT_KEYWORDS = [
  "price", "quote", "quotation", "how much", "moq", "catalog", "catalogue",
  "whatsapp", "email", "distributor", "agent", "order", "buy", "ship to",
  "报价", "多少钱", "代理", "采购", "发资料", "联系方式"
];

const MEDIUM_INTENT_KEYWORDS = [
  "interested", "info", "details", "spec", "model", "factory", "video", "warranty",
  "感兴趣", "参数", "型号", "工厂", "质保"
];

export function scoreCommentIntent(text: string): {
  intentLevel: "high" | "medium" | "low";
  intentScore: number;
  matchedKeywords: string[];
} {
  const lower = (text || "").toLowerCase();
  const highHits = HIGH_INTENT_KEYWORDS.filter((kw) => lower.includes(kw));
  const medHits = MEDIUM_INTENT_KEYWORDS.filter((kw) => lower.includes(kw));
  const matched = [...new Set([...highHits, ...medHits])];
  if (highHits.length >= 1) {
    return {
      intentLevel: "high",
      intentScore: Math.min(98, 72 + highHits.length * 10 + medHits.length * 4),
      matchedKeywords: matched
    };
  }
  if (medHits.length >= 1) {
    return {
      intentLevel: "medium",
      intentScore: Math.min(70, 45 + medHits.length * 10),
      matchedKeywords: matched
    };
  }
  return { intentLevel: "low", intentScore: 18, matchedKeywords: [] };
}

function storeKey(teamId: string) {
  return `social.overseas.hub:${teamId || "default"}`;
}

async function readStore(teamId: string): Promise<OverseasSocialStore> {
  return readJsonSetting<OverseasSocialStore>(storeKey(teamId), { accounts: [], posts: [], comments: [] });
}

async function writeStore(teamId: string, data: OverseasSocialStore) {
  await writeJsonSetting(storeKey(teamId), data);
}

export async function getOverseasSocialOverview(teamId: string) {
  const data = await readStore(teamId);
  return {
    accounts: data.accounts.map(({ encryptedToken, ...pub }) => ({ ...pub, hasToken: Boolean(encryptedToken) })),
    posts: data.posts,
    comments: data.comments,
    stats: {
      accountCount: data.accounts.length,
      scheduledPosts: data.posts.filter((p) => p.status === "scheduled").length,
      highIntentComments: data.comments.filter((c) => c.intentLevel === "high").length,
      syncedToCrm: data.comments.filter((c) => Boolean(c.syncedLeadId)).length
    }
  };
}

export async function addOverseasAccount(input: {
  teamId: string;
  ownerId: string;
  platform: OverseasPlatform;
  handle: string;
  displayName: string;
  profileUrl?: string;
  accessToken?: string;
}) {
  const data = await readStore(input.teamId);
  const acc: OverseasSocialAccount = {
    id: `osa_${randomUUID().slice(0, 10)}`,
    platform: input.platform,
    handle: input.handle.trim(),
    displayName: input.displayName.trim(),
    profileUrl: (input.profileUrl || "").trim(),
    status: "connected",
    encryptedToken: input.accessToken
      ? encryptSecretValue("overseas_social_token", `${input.teamId}:${input.platform}`, input.accessToken)
      : undefined,
    ownerId: input.ownerId,
    createdAt: new Date().toISOString()
  };
  data.accounts.unshift(acc);
  await writeStore(input.teamId, data);
  const { encryptedToken, ...pub } = acc;
  return { ...pub, hasToken: Boolean(encryptedToken) };
}

export async function removeOverseasAccount(teamId: string, id: string) {
  const data = await readStore(teamId);
  const before = data.accounts.length;
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.accounts.length === before) return false;
  await writeStore(teamId, data);
  return true;
}

export async function createOverseasPost(input: {
  teamId: string;
  ownerId: string;
  title: string;
  caption: string;
  mediaUrl?: string;
  platforms: OverseasPlatform[];
  scheduledAt?: string;
  aiVideoOps?: { autoSubtitle?: boolean; smartRemix?: boolean; deduplicate?: boolean };
}) {
  const data = await readStore(input.teamId);
  const now = new Date().toISOString();
  const post: OverseasScheduledPost = {
    id: `osp_${randomUUID().slice(0, 10)}`,
    title: input.title.trim(),
    caption: input.caption.trim(),
    mediaUrl: (input.mediaUrl || "").trim(),
    platforms: input.platforms,
    scheduledAt: (input.scheduledAt || "").trim(),
    status: input.scheduledAt ? "scheduled" : "draft",
    aiVideoOps: {
      autoSubtitle: Boolean(input.aiVideoOps?.autoSubtitle),
      smartRemix: Boolean(input.aiVideoOps?.smartRemix),
      deduplicate: Boolean(input.aiVideoOps?.deduplicate)
    },
    ownerId: input.ownerId,
    createdAt: now,
    updatedAt: now
  };
  data.posts.unshift(post);
  await writeStore(input.teamId, data);
  return post;
}

export async function updateOverseasPostStatus(teamId: string, id: string, status: OverseasScheduledPost["status"]) {
  const data = await readStore(teamId);
  const post = data.posts.find((p) => p.id === id);
  if (!post) return null;
  post.status = status;
  post.updatedAt = new Date().toISOString();
  await writeStore(teamId, data);
  return post;
}

export async function ingestOverseasComment(input: {
  teamId: string;
  platform: OverseasPlatform;
  postTitle: string;
  authorName: string;
  authorHandle?: string;
  commentText: string;
}) {
  const data = await readStore(input.teamId);
  const scored = scoreCommentIntent(input.commentText);
  const comment: OverseasCommentLead = {
    id: `osc_${randomUUID().slice(0, 10)}`,
    platform: input.platform,
    postTitle: input.postTitle.trim(),
    authorName: input.authorName.trim(),
    authorHandle: (input.authorHandle || "").trim(),
    commentText: input.commentText.trim(),
    intentLevel: scored.intentLevel,
    intentScore: scored.intentScore,
    matchedKeywords: scored.matchedKeywords,
    createdAt: new Date().toISOString()
  };
  data.comments.unshift(comment);
  await writeStore(input.teamId, data);
  return comment;
}

export async function markOverseasCommentSynced(teamId: string, commentId: string, leadId: string) {
  const data = await readStore(teamId);
  const comment = data.comments.find((c) => c.id === commentId);
  if (!comment) return null;
  comment.syncedLeadId = leadId;
  await writeStore(teamId, data);
  return comment;
}

export async function findOverseasComment(teamId: string, commentId: string) {
  const data = await readStore(teamId);
  return data.comments.find((c) => c.id === commentId) || null;
}

export function probeLocalFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function formatSrtTime(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss},000`;
}

export async function listOverseasVideoJobs(teamId: string) {
  const data = await readStore(teamId);
  return {
    ffmpegAvailable: probeLocalFfmpeg(),
    jobs: data.videoJobs || []
  };
}

export async function createOverseasVideoJob(input: {
  teamId: string;
  ownerId: string;
  title: string;
  sourceUrl?: string;
  trimStartSec?: number;
  trimEndSec?: number;
  remixClips?: string[];
  subtitleLines?: string[];
  deduplicateMode?: "mirror_crop" | "speed_pitch" | "metadata_strip";
}) {
  const data = await readStore(input.teamId);
  const start = Math.max(0, Number(input.trimStartSec || 0));
  const end = Math.max(start, Number(input.trimEndSec || 0));
  const subtitles = (input.subtitleLines || []).map((s) => s.trim()).filter(Boolean);
  const srtPreview = subtitles.map((line, i) => `${i + 1}\n${formatSrtTime(i * 3)} --> ${formatSrtTime((i + 1) * 3)}\n${line}\n`).join("\n");
  const mode = input.deduplicateMode || "metadata_strip";
  const vfFilter = mode === "mirror_crop"
    ? "hflip,crop=iw*0.96:ih*0.96"
    : mode === "speed_pitch"
      ? "setpts=0.97*PTS"
      : "scale=trunc(iw/2)*2:trunc(ih/2)*2";
  const trimArg = end > start ? `-ss ${start} -to ${end} ` : "";
  const ffmpegCommand = `ffmpeg -y ${trimArg}-i "${input.sourceUrl || "input.mp4"}" -vf "${vfFilter}" -map_metadata -1 -c:v libx264 -preset fast -c:a aac output_${Date.now()}.mp4`;
  const ffmpegAvailable = probeLocalFfmpeg();
  const job: OverseasVideoJob = {
    id: `osv_${randomUUID().slice(0, 10)}`,
    title: input.title.trim(),
    sourceUrl: (input.sourceUrl || "").trim(),
    trimStartSec: start,
    trimEndSec: end,
    remixClips: (input.remixClips || []).map((s) => s.trim()).filter(Boolean),
    subtitleLines: subtitles,
    deduplicateMode: mode,
    srtPreview,
    ffmpegCommand,
    ffmpegAvailable,
    status: "ready",
    ownerId: input.ownerId,
    createdAt: new Date().toISOString()
  };
  data.videoJobs = [job, ...(data.videoJobs || [])].slice(0, 50);
  await writeStore(input.teamId, data);
  return job;
}
