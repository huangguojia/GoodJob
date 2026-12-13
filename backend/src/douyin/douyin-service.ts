// ---------------------------------------------------------------------------
// 抖音工作台 · 平台动作（路由与任务执行器共用）
//
// 为什么单独一层：路由只负责"鉴权 + 校验入参 + 翻译错误"，
// 真正调 CLI、写库、判三段的逻辑都在这里，这样 batch_reply 任务执行器
// 与单条 approve 路由走的是**同一段代码**——否则两处实现必然漂移，
// 而这是外发路径，漂移的代价是重复发评论。
// ---------------------------------------------------------------------------
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, resolve } from "node:path";
import {
  DouyinCliFailure,
  assertPublishablePath,
  readDouyinCliVersion,
  resolveDouyinBinary,
  runDouyinCli
} from "./douyin-cli.js";
import { type MysqlDouyinRepository } from "./douyin-repository.js";
import type {
  DouyinAccountRow,
  DouyinCliComment,
  DouyinCliProfile,
  DouyinCliQrPayload,
  DouyinCliVideo,
  DouyinCommentRow,
  DouyinReplyDraftRow,
  DouyinReplyRuleRow,
  DouyinVideoRow
} from "./douyin-types.js";

const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

/**
 * 规范化 key：小写、去 _ 与 -。
 * CLI 1.0.10 实测返回 AwemeList / CommentList（驼峰），而旧基线假设 aweme_list（蛇形）——
 * 规范化后两者相等，不用为每轮 CLI 改名重新登记。
 */
function normKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/gu, "");
}

/**
 * CLI 输出形状未定（P0-A 探测前没有人知道真实 JSON）。
 * 这里做的是"宽容提取 + 原文留档"：任何形状都先把列表捞出来，
 * 单条字段用多别名兜底，raw_json 全量存下，探测后只需收紧本文件。
 *
 * 深度递归找 keys 命中的数组：1.0.10 的真实路径是 data → data → AwemeList（三层），
 * 旧实现只看两层，永远返回空 —— 这正是「同步作品 0 条」的根因。
 * 纯标量数组（如 ItemIds）不算目标列表；keys 全 miss 时兜底取第一个 object 数组。
 */
export function extractList(payload: unknown, keys: string[]): Record<string, unknown>[] {
  const wanted = new Set(keys.map(normKey));
  const visit = (node: unknown, depth: number): Record<string, unknown>[] | null => {
    if (depth > 8) return null;
    if (Array.isArray(node)) {
      const items = node.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)
      );
      return items.length ? items : null;
    }
    if (!node || typeof node !== "object") return null;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (!wanted.has(normKey(key))) continue;
      const hit = visit(value, depth + 1);
      if (hit) return hit;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      const hit = visit(value, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return visit(payload, 0) || [];
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value) return value;
    if (typeof value === "number") return String(value);
  }
  return "";
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  }
  return 0;
}

function pickDate(record: Record<string, unknown>, keys: string[]): Date | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && value > 0) {
      // 秒级时间戳统一成毫秒；毫秒级原样用
      return new Date(value > 1e12 ? value : value * 1000);
    }
    if (typeof value === "string" && value) {
      if (/^\d+$/u.test(value)) {
        const numeric = Number(value);
        return new Date(numeric > 1e12 ? numeric : numeric * 1000);
      }
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
  }
  return null;
}

const VIDEO_LIST_KEYS = ["data", "items", "list", "video_list", "aweme_list", "videos", "item_list"];
const COMMENT_LIST_KEYS = ["data", "comments", "comment_list", "list", "items"];

/**
 * 深度展开嵌套对象为「全小写点路径」map（数组原样保留在扁平 map 里）。
 * 1.0.10 的作品条目字段全埋在 ItemInfo.BaseInfo / ItemInfo.StatisticsInfo 下 ——
 * 扁平化后点路径与旧顶层 key 两套都能找，CLI 改嵌套深度也不用重新登记。
 */
function flattenRecord(
  record: Record<string, unknown>,
  prefix = "",
  out: Record<string, unknown> = {}
): Record<string, unknown> {
  for (const [key, value] of Object.entries(record)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flattenRecord(value as Record<string, unknown>, path, out);
    } else {
      out[path.toLowerCase()] = value;
    }
  }
  return out;
}

function flatPick(flat: Record<string, unknown>, paths: string[]): unknown {
  for (const path of paths) {
    const value = flat[path.toLowerCase()];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

const VIDEO_ITEM_ID_PATHS = ["iteminfo.baseinfo.id", "iteminfo.baseinfo.groupid", "id", "item_id", "aweme_id", "awemeid"];

export function mapCliVideo(raw: Record<string, unknown>): Omit<DouyinVideoRow, "id" | "accountId" | "teamId" | "fetchedAt"> | null {
  const flat = flattenRecord(raw);
  const itemIdRaw = flatPick(flat, VIDEO_ITEM_ID_PATHS);
  const itemId = itemIdRaw === undefined ? "" : String(itemIdRaw);
  if (!itemId) return null;
  const coverRaw = flatPick(flat, ["iteminfo.videoinfo.cover.urllist"]);
  const coverFromArray = Array.isArray(coverRaw) && coverRaw.length > 0 && typeof coverRaw[0] === "string" ? coverRaw[0] : "";
  return {
    itemId,
    title: String(flatPick(flat, ["iteminfo.baseinfo.desc", "iteminfo.baseinfo.itemtitle", "title", "desc", "caption"]) ?? ""),
    coverUrl: coverFromArray || String(flatPick(flat, ["iteminfo.videoinfo.cover.uri", "cover_url", "coverurl", "cover"]) ?? ""),
    shareUrl: String(flatPick(flat, ["iteminfo.shareinfo.url", "share_url", "shareurl", "share_link"]) ?? ""),
    mediaType: String(flatPick(flat, ["iteminfo.baseinfo.itemtype", "media_type", "mediatype", "type"]) ?? ""),
    publishedAt: pickDate(flat, ["iteminfo.baseinfo.createtime", "published_at", "publishedat", "create_time", "createtime"]),
    diggCount:
      pickNumber(flat, ["iteminfo.statisticsinfo.diggcounti64", "iteminfo.statisticsinfo.diggcount", "statistics.digg_count"]) ||
      pickNumber(raw, ["digg_count", "diggCount"]),
    commentCount:
      pickNumber(flat, ["iteminfo.statisticsinfo.commentcounti64", "iteminfo.statisticsinfo.commentcount", "statistics.comment_count"]) ||
      pickNumber(raw, ["comment_count", "commentCount"]),
    shareCount:
      pickNumber(flat, ["iteminfo.statisticsinfo.sharecounti64", "iteminfo.statisticsinfo.sharecount", "statistics.share_count"]) ||
      pickNumber(raw, ["share_count", "shareCount"]),
    collectCount:
      pickNumber(flat, ["iteminfo.statisticsinfo.collectcount", "statistics.collect_count"]) ||
      pickNumber(raw, ["collect_count", "collectCount"]),
    playCount: null, // 平台不给；只有手工导入才有值，同步不许覆盖
    rawJson: JSON.stringify(raw).slice(0, 60_000)
  };
}

export function mapCliComment(
  raw: Record<string, unknown>,
  videoItemId: string
): Omit<DouyinCommentRow, "id" | "accountId" | "teamId" | "fetchedAt"> | null {
  const commentId = pickString(raw, ["comment_id", "commentId", "cid", "id"]);
  if (!commentId) return null;
  const user = (raw.user && typeof raw.user === "object" ? raw.user : {}) as Record<string, unknown>;
  return {
    videoItemId,
    commentId,
    parentId: pickString(raw, ["parent_id", "reply_id", "replyId", "parentId"]),
    authorName: pickString(user, ["nickname", "name"]) || pickString(raw, ["nickname", "author_name"]),
    authorUid: pickString(user, ["uid", "sec_uid", "open_id"]) || pickString(raw, ["uid", "author_uid"]),
    text: pickString(raw, ["text", "content", "comment"]),
    likeCount: pickNumber(raw, ["like_count", "likeCount", "digg_count"]),
    replyCount: pickNumber(raw, ["reply_count", "replyCount", "reply_total"]),
    publishedAt: pickDate(raw, ["published_at", "create_time", "createTime"]),
    intentScore: null,
    intentLabel: "",
    convertedLeadId: "",
    repliedAt: null,
    rawJson: JSON.stringify(raw).slice(0, 60_000)
  };
}

export interface CliContext {
  repository: MysqlDouyinRepository;
  account: DouyinAccountRow;
  teamId: string;
  actorId: string;
}

export function cliOptions(context: CliContext, extra: { write?: boolean; write_dry?: boolean } = {}) {
  return {
    configDir: context.account.cliConfigDir || undefined,
    teamId: context.teamId,
    actorId: context.actorId,
    write: Boolean(extra.write),
    dryRun: Boolean(extra.write_dry)
  };
}

// ---------------------------------------------------------------------------
// 账号资料 / 授权
// ---------------------------------------------------------------------------

export async function syncProfile(context: CliContext): Promise<void> {
  // ⚠️ 2026-12-04 实测：`user profile` 与 `user follower-count` 的平台 API 都已下线
  // （err_no 28001056「该能力API已下线，不再支持调用」）。这里保留调用 + 静默失败，
  // 是为了平台哪天恢复时昵称/头像/粉丝数能自动回来；失败不抛出，避免污染 health 的 recentFailureRate。
  try {
    const payload = await runDouyinCli<Record<string, unknown>>(["user", "profile"], cliOptions(context));
    const data = (payload?.data && typeof payload.data === "object" ? payload.data : payload || {}) as Record<string, unknown>;
    const profile = data as DouyinCliProfile & Record<string, unknown>;
    const nickname = pickString(data, ["nickname", "name", "unique_id"]);
    const avatarUrl = pickString(data, ["avatar_url", "avatarUrl", "avatar_thumb"]);
    const secUid = pickString(data, ["sec_uid", "secUid"]);
    const followerCount = pickNumber(data, ["follower_count", "followerCount", "fans_count"]);
    await context.repository.patchAccountProfile(context.teamId, {
      ...(nickname ? { nickname } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(secUid ? { secUid } : {}),
      ...(followerCount ? { followerCount } : {})
    });
    void profile;
  } catch {
    // 平台 API 已下线（见上注释）：静默放弃，昵称走作品 RelatedUserInfo 兜底
  }
}

/** auth status 的输出形态未知：JSON 就按键取，纯文本就按关键词判 */
export function interpretAuthStatus(stdout: string): { status: "valid" | "expired" | "invalid"; expiresAt: Date | null; scopes: string[] } {
  const text = (stdout || "").trim();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const data = (record.data && typeof record.data === "object" ? record.data : record) as Record<string, unknown>;
    const rawStatus = pickString(data, ["status", "auth_status", "state"]).toLowerCase();
    // CLI 1.0.10 的 `auth status` 不返回 status，给的是 credential_status + logged_in + missing_scopes。
    // 只认 status 会把「已登录」误判成 invalid（扫码成功也绑不上），所以两套口径都要读。
    const credentialStatus = pickString(data, ["credential_status", "credentialStatus"]).toLowerCase();
    const loggedIn = data.logged_in === true || data.loggedIn === true;
    const expiresAt = pickDate(data, ["expires_at", "expiresAt", "expire_time", "expired_at"]);
    const scopeSource = Array.isArray(data.scopes)
      ? data.scopes
      : Array.isArray(data.required_scopes)
        ? data.required_scopes
        : [];
    const scopes = (scopeSource as unknown[]).filter((item): item is string => typeof item === "string");
    const status = /expire|过期/u.test(rawStatus) || credentialStatus === "expired"
      ? "expired"
      : loggedIn
          || /valid|ok|authorized|active|正常|有效/u.test(rawStatus)
          || /^(valid|active|authorized)$/u.test(credentialStatus)
        ? "valid"
        : "invalid";
    return { status, expiresAt, scopes };
  }
  const lower = text.toLowerCase();
  if (/expire|过期/u.test(lower)) return { status: "expired", expiresAt: null, scopes: [] };
  if (/valid|authorized|ok|正常|有效/u.test(lower)) return { status: "valid", expiresAt: null, scopes: [] };
  return { status: "invalid", expiresAt: null, scopes: [] };
}

/** 抖音开放平台授权固定 24 小时（CLI 的 --help 写死 always requests all registered scopes） */
export const AUTH_TTL_MS = 24 * 60 * 60 * 1000;

export async function refreshAuthStatus(context: CliContext): Promise<"valid" | "expired" | "invalid"> {
  const binary = resolveDouyinBinary();
  if (!binary) throw new DouyinCliFailure("cli_not_installed", "未检测到 douyin-open-cli，请先安装");
  const stdout = await runDouyinCliTextSafe(["auth", "status"], context);
  const result = interpretAuthStatus(stdout);
  await context.repository.updateAuth(context.teamId, result.status, result.expiresAt, result.scopes);
  return result.status;
}

async function runDouyinCliTextSafe(args: string[], context: CliContext): Promise<string> {
  // auth status 可能是人类可读文本，用 text 通道；失败时按 expired 处理而不是抛 500
  const { runDouyinCliText } = await import("./douyin-cli.js");
  try {
    return await runDouyinCliText(args, cliOptions(context));
  } catch (error) {
    if (error instanceof DouyinCliFailure && error.code === "auth_expired") return "expired";
    throw error;
  }
}

export interface QrSession {
  sessionId: string;
  qr: { kind: "image"; dataUrl: string } | { kind: "ascii"; text: string } | { kind: "link"; url: string };
  expiresInSec: number;
}

const QR_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * CLI 1.0.10 的 `auth login --begin` 只给二维码 PNG 的**本地路径**（`qr_image_path`），不给 base64。
 * 要读成 data URL 前端才能直出 —— 但这是外部进程可控的路径，必须收紧边界：
 * 只读系统临时目录/家目录下、≤2MB、真 PNG/JPEG 的普通文件。
 */
export function readQrImageAsDataUrl(rawPath: string): string | null {
  try {
    if (!rawPath) return null;
    const resolved = resolve(rawPath);
    const roots = [tmpdir(), "/var/folders", "/private/var/folders", homedir()];
    if (!roots.some((root) => resolved === root || resolved.startsWith(`${root}/`))) return null;
    const stats = statSync(resolved);
    if (!stats.isFile() || stats.size === 0 || stats.size > QR_IMAGE_MAX_BYTES) return null;
    const buffer = readFileSync(resolved);
    const isPng = buffer.length > 8 && buffer.subarray(0, 8).equals(PNG_MAGIC);
    const isJpeg = buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!isPng && !isJpeg) return null;
    return `data:${isPng ? "image/png" : "image/jpeg"};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * 生成二维码。CLI 可能给图片、可能给终端字符画、可能只给一个链接 ——
 * 三种都转成前端能直出的形态，前端按 kind 分支，不需要二次改造。
 */
export async function beginAuth(context: CliContext): Promise<QrSession> {
  const payload = await runDouyinCli<DouyinCliQrPayload & Record<string, unknown>>(
    ["auth", "login", "--begin"],
    cliOptions(context, { write: true })
  );
  const record = (payload || {}) as Record<string, unknown>;
  const data = (record.data && typeof record.data === "object" ? record.data : record) as Record<string, unknown>;
  const sessionId = pickString(data, ["session_id", "sessionId", "id"]) || newId("auth");
  // 1.0.10 不给 expires_in_sec，只给绝对时刻 expires_at —— 换算成前端要的剩余秒数
  const expiresAtMs = Date.parse(pickString(data, ["expires_at", "expiresAt"]));
  const expiresInSec = pickNumber(data, ["expires_in_sec", "expiresInSec", "expires_in"])
    || (Number.isFinite(expiresAtMs) ? Math.max(30, Math.round((expiresAtMs - Date.now()) / 1000)) : 300);

  // 官方 1.0.10 的实际返回：只给本地 PNG 路径，先认这条
  const imagePath = pickString(data, ["qr_image_path", "qrImagePath", "image_path"]);
  if (imagePath) {
    const dataUrl = readQrImageAsDataUrl(imagePath);
    if (dataUrl) return { sessionId, qr: { kind: "image", dataUrl }, expiresInSec };
  }

  const base64 = pickString(data, ["qr_image_base64", "qrImageBase64", "qr_code", "qrCode", "image_base64"]);
  if (base64 && /^[A-Za-z0-9+/=\r\n]+$/u.test(base64.replace(/^data:[^,]+,/u, ""))) {
    const dataUrl = base64.startsWith("data:") ? base64 : `data:image/png;base64,${base64.replace(/\s/gu, "")}`;
    return { sessionId, qr: { kind: "image", dataUrl }, expiresInSec };
  }
  const ascii = pickString(data, ["ascii", "qr_ascii", "text"]);
  if (ascii) return { sessionId, qr: { kind: "ascii", text: ascii }, expiresInSec };
  const url = pickString(data, ["verification_url", "verificationUrl", "qr_url", "qrUrl", "url", "redirect_url"]);
  if (url) return { sessionId, qr: { kind: "link", url }, expiresInSec };
  throw new DouyinCliFailure("cli_bad_json", "抖音 CLI 未返回可用的二维码内容", JSON.stringify(record).slice(0, 2000));
}

export async function completeAuth(
  context: CliContext,
  sessionId: string
): Promise<{ authStatus: "valid" | "expired" | "invalid"; expiresAt: Date | null }> {
  // CLI 1.0.10 的 `auth login` **没有** `--session-id`（传了直接 INVALID_ARGUMENT），
  // `--complete` 的语义就是「查一次当前挂起的登录」。所以一律无参调用；
  // sessionId 仅作为前端关联凭据保留，接口形状不变。
  void sessionId;
  await runDouyinCli(["auth", "login", "--complete"], cliOptions(context, { write: true }));
  const stdout = await runDouyinCliTextSafe(["auth", "status"], context);
  const result = interpretAuthStatus(stdout);
  const expiresAt = result.expiresAt ?? (result.status === "valid" ? new Date(Date.now() + AUTH_TTL_MS) : null);
  await context.repository.updateAuth(context.teamId, result.status, expiresAt, result.scopes);
  if (result.status === "valid") await syncProfile(context).catch(() => undefined);
  return { authStatus: result.status, expiresAt };
}

export async function logoutAuth(context: CliContext): Promise<void> {
  await runDouyinCli(["auth", "logout"], cliOptions(context, { write: true })).catch((error: unknown) => {
    // 已经过期时退出登录会失败，这不是错误：目标状态（无登录态）已达成
    if (error instanceof DouyinCliFailure && error.code === "auth_expired") return undefined;
    throw error;
  });
  await context.repository.updateAuth(context.teamId, "unknown", null, []);
}

// ---------------------------------------------------------------------------
// 作品同步
// ---------------------------------------------------------------------------

export async function syncVideos(context: CliContext, count = 30): Promise<{ fetched: number; written: number }> {
  const payload = await runDouyinCli<Record<string, unknown>>(
    ["video", "list", "--count", String(Math.max(1, Math.min(30, count)))],
    cliOptions(context)
  );
  const list = extractList(payload, VIDEO_LIST_KEYS);
  const rows: DouyinVideoRow[] = [];
  const now = new Date();
  // user profile / follower-count 的平台 API 已下线（28001056）：
  // 昵称只能从作品条目的 RelatedUserInfo（OpenUserId 匹配上的那一支）兜底补
  let nicknameFallback = "";
  for (const entry of list) {
    if (!nicknameFallback) {
      const flat = flattenRecord(entry);
      const selfOpenId = String(flatPick(flat, ["iteminfo.baseinfo.openuserid"]) ?? "");
      if (selfOpenId) {
        for (const [key, value] of Object.entries(flat)) {
          if (key.endsWith(".baseinfo.openid") && String(value) === selfOpenId) {
            const nickPath = key.replace(/\.baseinfo\.openid$/u, ".baseinfo.nickname");
            const nick = flat[nickPath];
            if (typeof nick === "string" && nick) nicknameFallback = nick;
            break;
          }
        }
      }
    }
    const mapped = mapCliVideo(entry);
    if (!mapped) continue;
    rows.push({
      ...mapped,
      id: newId("dyv"),
      accountId: context.account.id,
      teamId: context.teamId,
      fetchedAt: now
    });
  }
  if (nicknameFallback && !context.account.nickname) {
    await context.repository.patchAccountProfile(context.teamId, { nickname: nicknameFallback }).catch(() => undefined);
  }
  const written = await context.repository.upsertVideos(context.teamId, context.account.id, rows);
  return { fetched: list.length, written };
}

export async function syncVideoDetail(context: CliContext, itemId: string): Promise<DouyinVideoRow | null> {
  const payload = await runDouyinCli<Record<string, unknown>>(
    ["video", "get", `--video-id=${itemId}`],
    cliOptions(context)
  );
  const record = (payload?.data && typeof payload.data === "object" ? payload.data : payload) as Record<string, unknown>;
  const mapped = mapCliVideo(record);
  if (!mapped) return null;
  const row: DouyinVideoRow = {
    ...mapped,
    itemId,
    id: newId("dyv"),
    accountId: context.account.id,
    teamId: context.teamId,
    fetchedAt: new Date()
  };
  await context.repository.upsertVideos(context.teamId, context.account.id, [row]);
  return context.repository.getVideo(context.teamId, itemId);
}

// ---------------------------------------------------------------------------
// 评论同步
// ---------------------------------------------------------------------------

export async function syncComments(
  context: CliContext,
  videoItemId: string,
  count = 50
): Promise<{ fetched: number; written: number }> {
  // 1.0.10 实测：comment list 没有 --count，分页是 --page-size (1-50) + --page-token
  const payload = await runDouyinCli<Record<string, unknown>>(
    ["comment", "list", `--video-id=${videoItemId}`, "--page-size", String(Math.max(1, Math.min(50, count)))],
    cliOptions(context)
  );
  const list = extractList(payload, COMMENT_LIST_KEYS);
  const rows: DouyinCommentRow[] = [];
  const now = new Date();
  for (const entry of list) {
    const mapped = mapCliComment(entry, videoItemId);
    if (!mapped) continue;
    rows.push({
      ...mapped,
      id: newId("dyc"),
      accountId: context.account.id,
      teamId: context.teamId,
      fetchedAt: now
    });
  }
  const written = await context.repository.upsertComments(context.teamId, context.account.id, rows);
  return { fetched: list.length, written };
}

// ---------------------------------------------------------------------------
// 规则匹配与出稿（绝不发送）
// ---------------------------------------------------------------------------

export function ruleMatches(rule: DouyinReplyRuleRow, comment: DouyinCommentRow): boolean {
  if (!rule.enabled) return false;
  const text = (comment.text || "").toLowerCase();
  if (rule.matchType === "keyword") {
    const keywords = rule.matchValue
      .split(/[,，\n;；]/u)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (!keywords.length) return false;
    return keywords.some((keyword) => text.includes(keyword));
  }
  if (rule.matchType === "regex") {
    if (!rule.matchValue.trim()) return false;
    try {
      return new RegExp(rule.matchValue, "u").test(comment.text || "");
    } catch {
      return false; // 用户写坏的正则只当作"不匹配"，不要让整批出稿失败
    }
  }
  // ai_intent：本期不接模型，退化成"已打分为购买/咨询意图"
  return comment.intentLabel === "purchase" || comment.intentLabel === "question";
}

export function renderTemplate(template: string, comment: DouyinCommentRow): string {
  return template
    .replace(/\{昵称\}|\{nickname\}/gu, comment.authorName || "朋友")
    .replace(/\{评论\}|\{comment\}/gu, (comment.text || "").slice(0, 40))
    .trim();
}

export interface DraftGenerateResult {
  generated: number;
  skippedByLimit: number;
  matchedComments: number;
}

export async function generateDrafts(
  context: CliContext,
  options: { ruleId?: string; limit: number }
): Promise<DraftGenerateResult> {
  const rules = (await context.repository.listRules(context.teamId)).filter((rule) => rule.enabled);
  const scoped = options.ruleId ? rules.filter((rule) => rule.id === options.ruleId) : rules;
  if (!scoped.length) return { generated: 0, skippedByLimit: 0, matchedComments: 0 };

  const comments = await context.repository.listCommentsForDrafting(context.teamId, options.limit);
  const now = new Date();
  let generated = 0;
  let skippedByLimit = 0;
  let matchedComments = 0;

  for (const comment of comments) {
    let hit = false;
    for (const rule of scoped) {
      if (!ruleMatches(rule, comment)) continue;
      hit = true;
      const sentToday = await context.repository.countSentToday(context.teamId, rule.id);
      if (sentToday >= rule.dailyLimit) {
        skippedByLimit += 1;
        break;
      }
      const text = renderTemplate(rule.template, comment);
      if (!text) continue;
      const seq = await context.repository.nextDraftSeq(context.account.id, comment.commentId);
      const draft: DouyinReplyDraftRow = {
        id: newId("dyd"),
        accountId: context.account.id,
        teamId: context.teamId,
        ruleId: rule.id,
        commentId: comment.commentId,
        videoItemId: comment.videoItemId,
        draftText: text,
        status: "pending",
        draftSeq: seq,
        dryRunOk: false,
        approvedBy: "",
        approvedAt: null,
        sentAt: null,
        errorText: "",
        createdAt: now
      };
      await context.repository.insertDraft(draft);
      generated += 1;
      break; // 一条评论只出一条草稿
    }
    if (hit) matchedComments += 1;
  }
  for (const rule of scoped) {
    await context.repository.patchRule(context.teamId, rule.id, { lastRunAt: now });
  }
  return { generated, skippedByLimit, matchedComments };
}

// ---------------------------------------------------------------------------
// 三段式闸门：dry-run → 确认 → --yes（唯一真外发路径）
// ---------------------------------------------------------------------------

export type ApproveOutcome =
  | { ok: true; status: "sent"; commentId: string; durationMs: number }
  | { ok: false; code: string; message: string };

export async function approveDraft(
  context: CliContext,
  draftId: string
): Promise<ApproveOutcome> {
  // 先把上次进程中断留下的 sending 放回可重试状态，否则这条草稿永远发不出去
  await context.repository.recoverStaleSendingDrafts(context.teamId).catch(() => 0);

  const draft = await context.repository.getDraft(context.teamId, draftId);
  if (!draft) return { ok: false, code: "draft_not_found", message: "草稿不存在" };
  if (draft.status !== "pending" && draft.status !== "failed") {
    return { ok: false, code: "draft_not_pending", message: `该草稿已处理（${draft.status}），不重复发送` };
  }
  const rule = draft.ruleId ? await context.repository.getRule(context.teamId, draft.ruleId) : null;
  if (rule) {
    const sentToday = await context.repository.countSentToday(context.teamId, rule.id);
    if (sentToday >= rule.dailyLimit) {
      return { ok: false, code: "daily_limit_reached", message: `该规则今日已达上限 ${rule.dailyLimit} 条` };
    }
  }
  const text = draft.draftText;
  if (!text.trim()) return { ok: false, code: "draft_empty", message: "草稿内容为空" };

  // 唯一裁决点：谁是这条草稿的发送者。
  // 放在这里而不是开头，是为了让"不存在/已处理/超限/空稿"这些不必抢锁就能返回；
  // 放在调用 CLI 之前，是为了让并发输的那一方在产生任何外发副作用之前就退出。
  if (!(await context.repository.claimDraftForSend(context.teamId, draftId))) {
    return {
      ok: false,
      code: "draft_not_pending",
      message: "该草稿正被另一次确认处理，本次不重复发送"
    };
  }

  const started = Date.now();
  // --text= 形式：文本以 - 或 -- 开头时不会被 CLI 当成 flag（spawn 不过 shell，无注入问题）
  const dryArgs = ["comment", "reply", `--comment-id=${draft.commentId}`, `--text=${text}`, "--dry-run"];
  try {
    await runDouyinCli(dryArgs, { ...cliOptions(context), write: true, dryRun: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "预演失败";
    await context.repository.patchDraft(context.teamId, draftId, { status: "failed", errorText: `dry-run: ${message}`.slice(0, 480) });
    return { ok: false, code: "dry_run_failed", message: `预演未通过，未发送：${message}` };
  }
  await context.repository.patchDraft(context.teamId, draftId, {
    dryRunOk: true,
    status: "approved",
    approvedBy: context.actorId,
    approvedAt: new Date(),
    errorText: ""
  });

  const writeArgs = ["comment", "reply", `--comment-id=${draft.commentId}`, `--text=${text}`, "--yes"];
  try {
    await runDouyinCli(writeArgs, { ...cliOptions(context), write: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "发送失败";
    // 失败不写 sent，因此不消耗当日日限（countSentToday 只数 sent）
    await context.repository.patchDraft(context.teamId, draftId, { status: "failed", errorText: message.slice(0, 480) });
    return { ok: false, code: "send_failed", message };
  }
  await context.repository.patchDraft(context.teamId, draftId, { status: "sent", sentAt: new Date(), errorText: "" });
  await context.repository.markCommentReplied(context.teamId, draft.commentId);
  return { ok: true, status: "sent", commentId: draft.commentId, durationMs: Date.now() - started };
}

// ---------------------------------------------------------------------------
// 发布（长任务，可续）
// ---------------------------------------------------------------------------

export interface PublishPayload {
  localPath: string;
  title: string;
  coverPath?: string;
  coverImageId?: string;
  topics?: string[];
}

/** 落地页归因链接：发布时把作品 id 编进链接，客户点进来后 source_url 会带上 gj_dy */
export function buildAttributionLink(landingDomain: string, itemId: string): string {
  const domain = (landingDomain || "").trim();
  if (!domain) return "";
  const base = /^https?:\/\//u.test(domain) ? domain : `https://${domain}`;
  return `${base.replace(/\/+$/u, "")}/?gj_dy=${encodeURIComponent(itemId)}`;
}

export function assertPublishPayload(payload: PublishPayload): string {
  const resolved = assertPublishablePath(payload.localPath);
  if (!payload.title.trim()) throw new Error("请填写作品标题");
  if (payload.title.length > 255) throw new Error("标题不能超过 255 字");
  if (payload.coverPath) {
    if (!existsSync(payload.coverPath)) throw new Error("封面图不存在");
    const stat = statSync(payload.coverPath);
    if (!stat.isFile()) throw new Error("封面图不是文件");
  }
  return resolved;
}

export interface PublishProgressUpdate {
  stage: string;
  progress: number;
}

/**
 * 执行发布。`videoId` 已存在时跳过上传 —— 这是"断点续传"的全部含义：
 * 上传过 80MB 再重来一次是用户不能接受的。
 */
export async function runPublish(
  context: CliContext,
  payload: PublishPayload,
  previous: { videoId?: string },
  onProgress: (update: PublishProgressUpdate) => Promise<void>
): Promise<{ videoId: string; published: boolean }> {
  let videoId = previous.videoId || "";

  if (!videoId) {
    await onProgress({ stage: "uploading", progress: 10 });
    const upload = await runDouyinCli<Record<string, unknown>>(
      ["video", "upload", `--file=${payload.localPath}`],
      { ...cliOptions(context), write: true }
    );
    const record = (upload?.data && typeof upload.data === "object" ? upload.data : upload || {}) as Record<string, unknown>;
    videoId = pickString(record, ["video_id", "videoId", "vid", "id"]);
    if (!videoId) throw new DouyinCliFailure("cli_bad_json", "上传成功但未返回 video_id", JSON.stringify(upload).slice(0, 2000));
    await onProgress({ stage: "uploaded", progress: 55 });
  } else {
    await onProgress({ stage: "uploaded", progress: 55 });
  }

  let coverImageId = payload.coverImageId || "";
  if (!coverImageId && payload.coverPath) {
    await onProgress({ stage: "uploading_cover", progress: 62 });
    const image = await runDouyinCli<Record<string, unknown>>(
      ["video", "upload-image", `--file=${payload.coverPath}`],
      { ...cliOptions(context), write: true }
    );
    const record = (image?.data && typeof image.data === "object" ? image.data : image || {}) as Record<string, unknown>;
    coverImageId = pickString(record, ["image_id", "imageId", "uri", "id"]);
  }

  await onProgress({ stage: "publishing", progress: 78 });
  const title = payload.topics?.length
    ? `${payload.title} ${payload.topics.map((topic) => (topic.startsWith("#") ? topic : `#${topic}`)).join(" ")}`
    : payload.title;
  const args = ["video", "publish", `--video-id=${videoId}`, `--title=${title}`, "--retries", "2"];
  if (coverImageId) args.push(`--image-id=${coverImageId}`);
  await runDouyinCli(args, { ...cliOptions(context), write: true });

  await onProgress({ stage: "syncing", progress: 92 });
  await syncVideos(context, 30).catch(() => undefined);
  await onProgress({ stage: "succeeded", progress: 100 });
  return { videoId, published: true };
}

// ---------------------------------------------------------------------------
// 健康信息
// ---------------------------------------------------------------------------

export async function cliHealth(): Promise<{ installed: boolean; version: string; binary: string }> {
  const binary = resolveDouyinBinary();
  if (!binary) return { installed: false, version: "", binary: "" };
  const version = await readDouyinCliVersion().catch(() => "");
  return { installed: true, version, binary };
}

export function publishFileName(localPath: string): string {
  try {
    return basename(localPath);
  } catch {
    return localPath;
  }
}
