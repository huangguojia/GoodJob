/**
 * 移植自 GoldenGainCrm 的原生 WhatsApp 通道路由（/api/whatsapp/gg/*）：
 * - 每业务员独立 LocalAuth 会话（互不串号）
 * - 支持代理 URL + PNG 二维码轮询 + 实时加载进度
 * - 内存安全阀（低于 350MB 保护）+ 智能休眠（释放 Chrome 内存）+ 免扫码秒级唤醒
 * - 真实聊天与媒体附件同步到 GoodJob store.whatsappMessages & 客户跟进
 * - 文本与媒体消息实发 + Twilio 官方通道双模切换
 */
import type { Express, Response as ExpressResponse } from "express";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { z } from "zod";
import { callAiModel, extractJsonObject } from "../ai-model-runtime.js";
import { canSeeOwner, publicUser, requireAuth } from "../auth.js";
import { readJsonSetting, writeJsonSetting } from "../json-settings.js";
import { scheduleAutoReply } from "../auto-reply-service.js";
import { captureWhatsappInboundReply } from "../lead-reply.js";
import { asyncRoute, createLeadFromSource, currentMinuteText, getAiConfig, ownedCustomersFor } from "../server-core.js";
import { getStore } from "../store.js";
import { runWhatsappFollowupSync } from "../whatsapp-followup-sync.js";
import { computeSuggestStats, learningSignals, readSuggestEvents, recordSuggestEvent, suggestionIdFor } from "../whatsapp-suggest-loop.js";
import { WA_AUTH_DIR, WA_IMAGE_MIN_REAL_BYTES, WA_MEDIA_DIR, waMediaRetryAllowed, waMediaRetryStats, ackRank, ackToStatus, classifyDisconnect, saveWaMediaBuffer, twilioManager, whatsappWebManager } from "../whatsapp-service.js";
import {
  DEFAULT_WA_TRANSLATE_SETTINGS,
  type WaTranslateSettings,
  inferTargetLangByCountry,
  isMostlyChinese,
  translateWhatsappText
} from "../whatsapp-translate.js";

interface GgWaBinding {
  mode: "unbound" | "web-scan" | "twilio";
  status: "unbound" | "qr-pending" | "connected";
  ownerUserId: string;
  ownerUserName: string;
  phoneNumber: string;
  clientId: string;
  teamId: string;
  proxyUrl: string;
  twilioSid: string;
  twilioAuthToken: string;
  updatedAt: string;
  /** 最近一次断开：持久化下来，重启后前端仍能说清「为什么断的」 */
  lastDisconnectAt?: string;
  lastDisconnectReason?: string;
  lastDisconnectKind?: string;
  /** 最近一次自动恢复尝试的结果 */
  lastRestoreError?: string;
}

interface WaFollowupSettings {
  autoSyncFollowup: boolean;
  createNewCustomerMode: "lead" | "customer";
}

/**
 * 话术标签截断：只在词边界断开。
 * 之前是裸的 slice(0, 12)，把 "Online Analyzer" 硬切成 "Online Analy"，
 * 标签读起来像缺字；这里优先在空格处断，实在没有空格（中文/型号串）才硬切。
 */
function waTagShort(text: string, max = 16): string {
  const clean = String(text || "").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space >= Math.floor(max * 0.6) ? cut.slice(0, space) : cut).trim()}…`;
}

function waFollowupKey(userId: string) {
  return `whatsapp.gg.followup:${userId}`;
}

async function loadWaFollowupSettings(userId: string): Promise<WaFollowupSettings> {
  return readJsonSetting<WaFollowupSettings>(waFollowupKey(userId), {
    autoSyncFollowup: true,
    createNewCustomerMode: "lead"
  });
}

async function saveWaFollowupSettings(userId: string, settings: WaFollowupSettings) {
  await writeJsonSetting(waFollowupKey(userId), settings);
}

function waTranslateKey(userId: string) {
  return `whatsapp.gg.translate:${userId}`;
}

async function loadWaTranslateSettings(userId: string): Promise<WaTranslateSettings> {
  return readJsonSetting<WaTranslateSettings>(waTranslateKey(userId), { ...DEFAULT_WA_TRANSLATE_SETTINGS });
}

async function saveWaTranslateSettings(userId: string, settings: WaTranslateSettings) {
  await writeJsonSetting(waTranslateKey(userId), settings);
}

function waKey(userId: string) {
  return `whatsapp.gg.binding:${userId}`;
}

function ownerMarkerPath(clientId: string) {
  return path.join(WA_AUTH_DIR, `session-${clientId}`, ".goodjob_owner");
}

function writeOwnerMarker(clientId: string, userId: string) {
  if (!clientId || !userId) return;
  try {
    const p = ownerMarkerPath(clientId);
    const dir = path.dirname(p);
    if (fs.existsSync(dir)) {
      fs.writeFileSync(p, userId, "utf8");
    }
  } catch {}
}

async function loadWaBinding(userId: string, userName: string, teamId: string): Promise<GgWaBinding> {
  const existing = await readJsonSetting<GgWaBinding>(waKey(userId), {
    mode: "unbound",
    status: "unbound",
    ownerUserId: userId,
    ownerUserName: userName,
    phoneNumber: "",
    clientId: "",
    teamId,
    proxyUrl: "",
    twilioSid: "",
    twilioAuthToken: "",
    updatedAt: ""
  });
  if (existing.mode === "unbound" && !existing.clientId) {
    try {
      const authDir = WA_AUTH_DIR;
      if (fs.existsSync(authDir)) {
        const dirs = fs.readdirSync(authDir)
          .filter((name) => name.startsWith("session-wa_web_"))
          .map((name) => ({
            name,
            mtimeMs: fs.statSync(path.join(authDir, name)).mtimeMs
          }))
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of dirs) {
          const recoveredClientId = item.name.replace(/^session-/, "");
          const markerFile = ownerMarkerPath(recoveredClientId);
          let owner = "";
          if (fs.existsSync(markerFile)) {
            owner = fs.readFileSync(markerFile, "utf8").trim();
          } else if (userId === "u_admin") {
            // 兼容此前未写归属标记的本地开发会话：仅首次归属给 u_admin，防止其他账号串号
            owner = "u_admin";
            writeOwnerMarker(recoveredClientId, "u_admin");
          }
          if (owner !== userId) continue;
          if (whatsappWebManager.hasSavedSession(recoveredClientId)) {
            const recovered: GgWaBinding = {
              ...existing,
              mode: "web-scan",
              status: "connected",
              clientId: recoveredClientId,
              updatedAt: new Date(item.mtimeMs).toISOString()
            };
            await saveWaBinding(userId, recovered);
            return recovered;
          }
        }
      }
    } catch {}
  }
  return existing;
}

async function saveWaBinding(userId: string, binding: GgWaBinding) {
  if (binding.clientId && binding.mode === "web-scan") {
    writeOwnerMarker(binding.clientId, userId);
  }
  await writeJsonSetting(waKey(userId), binding);
}

export function getWhatsappServerHealth() {
  const totalMb = Math.round(os.totalmem() / (1024 * 1024));
  let availableMb = Math.round(os.freemem() / (1024 * 1024));
  try {
    if (process.platform === "linux" && fs.existsSync("/proc/meminfo")) {
      const raw = fs.readFileSync("/proc/meminfo", "utf8");
      const m = raw.match(/MemAvailable:\s+(\d+)\s+kB/i);
      if (m) availableMb = Math.round(Number(m[1]) / 1024);
    } else if (process.platform === "darwin") {
      // macOS 下 os.freemem() 不含可立即回收的 inactive/purgeable 缓存页，会误报仅剩一两百 MB；
      // 用 vm_stat 统计真正可用内存（free + inactive + speculative + purgeable）。
      const raw = execFileSync("vm_stat", [], { encoding: "utf8", timeout: 1000 });
      const pageSizeMatch = raw.match(/page size of (\d+) bytes/i);
      const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384;
      const pagesOf = (label: string) => {
        const m = raw.match(new RegExp(`${label}:\\s+(\\d+)\\.`, "i"));
        return m ? Number(m[1]) : 0;
      };
      const availPages = pagesOf("Pages free")
        + pagesOf("Pages inactive")
        + pagesOf("Pages speculative")
        + pagesOf("Pages purgeable");
      if (availPages > 0) {
        availableMb = Math.round((availPages * pageSize) / (1024 * 1024));
      }
    }
  } catch {}
  const usedMb = Math.max(0, totalMb - availableMb);
  const usedPct = totalMb > 0 ? Math.min(100, Math.round((usedMb / totalMb) * 100)) : 0;
  const activeWaClients = whatsappWebManager.getActiveClients().length;
  const recommendedMax = Math.max(1, Math.floor(Math.max(0, totalMb - 900) / 450));

  let level: "good" | "warn" | "danger" = "good";
  let canBind = true;
  let advice = `服务器可用内存充足（剩余 ${availableMb} MB / 总计 ${totalMb} MB），可正常扫码绑定。`;
  if (availableMb < 450) {
    level = "danger";
    canBind = false;
    advice = `服务器可用内存偏低（仅剩 ${availableMb} MB），建议先休眠闲置账号再绑定新号。`;
  } else if (availableMb < 750) {
    level = "warn";
    canBind = true;
    advice = `服务器可用内存偏紧（剩余 ${availableMb} MB），绑定高峰期建议留意内存。`;
  }
  return { totalMb, availableMb, usedMb, usedPct, activeWaClients, recommendedMax, level, canBind, advice };
}

function normDigits(value: string) {
  return String(value || "").replace(/[^0-9]/g, "");
}

/** 比对内容时去掉手机导出文件带的前缀「[12/10 04:25] +54 9 351 614-4216: 」和多余空白 */
function normalizeWaContent(value: string) {
  return String(value || "")
    .replace(/^\s*\[\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\]\s*/u, "")
    .replace(/^\s*\+?\d[\d\s\-().]{5,}\d\s*[:：]\s*/u, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

/**
 * 清掉「同一条消息存了两份」的脏数据。
 *
 * 导出文件导入（in_ 开头）、实时事件、页面同步三者 id 互不相同，同一条消息会被画成两个气泡。
 * 这里以 WA 原生 id（true_/false_ 前缀）为准，把本地占位 id 的那条并过去（译文等字段不丢），
 * 只对同方向 + 归一化正文相同 + 时间相差 ≤5 分钟的记录动手。
 */
/** `[图片]/[视频]…` 前缀里的媒体类型，非媒体消息返回空串 */
function waMediaTagOf(content: string): string {
  return String(content || "").match(/^\s*\[(图片|视频|语音|文件|附件|PDF|文档)\]/u)?.[1] || "";
}

/** 本地占位 id：只有这些才可能是「同一条消息的另一份」，WA 原生 id 一律不参与合并 */
function isLocalPlaceholderWaId(id: string | undefined) {
  const v = String(id || "");
  return !/^(?:true|false)_/.test(v) && /^(?:in_|gg_|sync_|wam_)/.test(v);
}

function mergePlaceholderDuplicates(customerId: string): boolean {
  const store = getStore();
  const list = store.whatsappMessages.filter((m) => m.customerId === customerId);
  const natives = list.filter((m) => /^(?:true|false)_/.test(m.waMessageId || ""));
  if (!natives.length) return false;
  let changed = false;
  for (const local of list) {
    if (/^(?:true|false)_/.test(local.waMessageId || "")) continue;
    const body = normalizeWaContent(local.content);
    if (!body) continue;
    const t = Date.parse(local.createdAt || "");
    let twin = natives.find((n) => {
      if (n.direction !== local.direction) return false;
      if (normalizeWaContent(n.content) !== body) return false;
      const nt = Date.parse(n.createdAt || "");
      return Number.isFinite(t) && Number.isFinite(nt) && Math.abs(t - nt) <= 5 * 60 * 1000;
    });
    // 媒体消息另走一条认亲逻辑：本地落库的是「[视频] 文件名\ncaption」，
    // 页面反射回来只剩 caption（或干脆只有 [图片]），正文永远对不上；
    // 结果是每发一个视频、每收一张图都会多出一条没有预览的空占位。
    // 这里按「同方向 + 同媒体类型 + 一方有原图一方没有 + 占位时间不晚于原生」认，
    // 时间窗放到 30 分钟——入站图片常常要等页面重新加载才能拿到真实 id。
    if (!twin) {
      const tag = waMediaTagOf(local.content);
      if (tag && isLocalPlaceholderWaId(local.waMessageId)) {
                        twin = natives.find((n) => {
          if (n.direction !== local.direction) return false;
          if (waMediaTagOf(n.content) !== tag) return false;
          const nt = Date.parse(n.createdAt || "");
          if (!Number.isFinite(t) || !Number.isFinite(nt)) return false;
          const gap = nt - t;
          if (gap < -60_000 || gap > 30 * 60 * 1000) return false;
          // 两边都已经有原图时，只有时间几乎重合（发送后几秒内的回声）才算同一份，
          // 避免把客户在半小时内发的两张图并成一张。
          if (local.mediaUrl && n.mediaUrl && Math.abs(gap) > 2 * 60 * 1000) return false;
          return true;
        });
      }
    }
    if (!twin) continue;
    if (!twin.contentTranslated && local.contentTranslated) twin.contentTranslated = local.contentTranslated;
    if (!twin.mediaUrl && local.mediaUrl) twin.mediaUrl = local.mediaUrl;
    // 本地那条带 caption、反射那条只有占位时，把能读的正文留给原生记录
    if (twin.content && local.content && local.content.length > twin.content.length && waMediaTagOf(local.content)) {
      twin.content = local.content;
    }
    const idx = store.whatsappMessages.indexOf(local);
    if (idx >= 0) store.whatsappMessages.splice(idx, 1);
    changed = true;
  }
  return changed;
}

/**
 * 发送接口落库前先认一下：本账号发消息时 message_create 会同时触发，
 * 同一 waMessageId 可能已经被出站回调写进库里了，再 push 一次就会变成两个气泡。
 * 已经存在就地合并（补译文/媒体，状态只前进），否则才新增。
 */
function pushOrMergeOutboundMessage(
  store: ReturnType<typeof getStore>,
  msg: ReturnType<typeof getStore>["whatsappMessages"][number]
) {
  const dup = /^(?:true|false)_/.test(msg.waMessageId || "")
    ? store.whatsappMessages.find((m) => m.waMessageId === msg.waMessageId)
    : undefined;
  if (!dup) {
    store.whatsappMessages.push(msg);
    return;
  }
  dup.content = msg.content;
  if (!dup.contentTranslated) dup.contentTranslated = msg.contentTranslated;
  if (!dup.mediaUrl && msg.mediaUrl) dup.mediaUrl = msg.mediaUrl;
  if (ackRank(msg.status) > ackRank(dup.status)) dup.status = msg.status;
}

/** 页面已经不可用（不是一时忙）的错误：detached frame / 目标关闭 / 会话关闭 / 执行上下文被销毁 */
const WA_FATAL_PAGE_ERROR_RE = /detached Frame|Target closed|Session closed|Execution context was destroyed|Protocol error.*closed/i;
/** WhatsApp 系统消息（通话记录、加密提示、模板通知……），不是聊天内容，不入库 */
const WA_SYSTEM_JUNK_RE = /^\[[a-z][a-z0-9_]*\]$/u;

export async function syncChatsIntoGoodJobStore(
  clientId: string,
  user: NonNullable<Express.Request["user"]>,
  opts: { fast?: boolean; deep?: boolean; history?: boolean; days?: number; skip?: number; batch?: number } = {}
) {
  // fast 通道（后台每 8 秒一轮）只反射页面、不下媒体，开大也不拖慢。
  // deep 通道在「今天登录 / 唤醒后」跑一次，窗口 60 会话 × 60 条，
  // 把昨晚在手机上聊、但不在最近几十条里的历史也补回来。
  // 每条路径都必须带超时：页面反射/逐个 fetchMessages 都要经 CDP，页面一忙就可能长时间不返回，
  // 没有超时会把同步锁永久占住（见 releaseSyncLock 注释），整条同步链就此静默停摆。
  const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} 超时 ${Math.round(ms / 1000)}s`)), ms);
      p.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); }
      );
    });
  let chats: Awaited<ReturnType<typeof whatsappWebManager.getRecentChats>> = [];
  try {
    if (opts.history) {
      // 全量历史：放大到 300 个会话 × 每会话最多 500 条，并按「最近 N 天」时间戳过滤，
      // 一次性把一周内活跃过的会话与消息全捞出来落库（用于补开发/测试期间漏同步的对话）。
      const days = Math.min(30, Math.max(1, Math.round(Number(opts.days) || 7)));
      const sinceSec = Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 1000);
      // 分批：每批只处理 batch 个会话，页面内自带 50 秒截止，外层 70 秒兜底——
      // 以前一次性 300 会话 × 600 次往前翻，页面里的调用取消不了，一卡就把后面所有同步堵死
      const batch = Math.max(1, Math.min(300, Number(opts.batch) || 300));
      chats = await withTimeout(
        whatsappWebManager.getRecentChats(clientId, batch, 500, { sinceSec, skip: opts.skip || 0, deadlineMs: 50_000 }),
        70_000,
        "全量历史同步反射"
      );
    } else if (opts.fast) {
      chats = await withTimeout(whatsappWebManager.getRecentChats(clientId, 60, 25, { fast: true }), 20_000, "fast 页面反射");
    } else if (opts.deep) {
      chats = await withTimeout(whatsappWebManager.getRecentChats(clientId, 60, 60), 90_000, "deep 历史反射");
    } else {
      chats = await withTimeout(whatsappWebManager.getRecentChats(clientId, 60, 40), 45_000, "常规同步反射");
    }
  } catch (err) {
    // 超时/异常按「本轮没有可同步内容」处理，让调用方正常释放锁，下一轮再试。
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[whatsapp] 拉取会话超时或失败，跳过本轮:", message);
    // 页面已经 detached / 浏览器目标关闭：再怎么重试也读不到，交给调用方触发免扫码自愈
    const fatal = WA_FATAL_PAGE_ERROR_RE.test(message) ? message : "";
    return { syncedChats: 0, syncedMessages: 0, mediaBackfilled: 0, fatal, failed: true };
  }
  if (!chats.length) return { syncedChats: 0, syncedMessages: 0, mediaBackfilled: 0, fatal: "", failed: false };
  const store = getStore();
  let syncedChats = 0;
  let syncedMessages = 0;
  let mediaBackfilled = 0;
  let mutated = false;

  for (const chat of chats) {
    const digits = normDigits(chat.phone || chat.waChatId.replace(/@.*$/, ""));
    if (digits.length < 6 && !chat.waChatId) continue;
    let customer = store.customers.find(
      (c) =>
        canSeeOwner(user, c.ownerId, c.teamId) &&
        ((chat.waChatId && c.whatsapp === chat.waChatId)
          || (digits.length >= 6 && (normDigits(c.whatsapp || "") === digits || normDigits(c.phone || "") === digits)))
    );
    const displayContact = chat.phone || chat.waChatId || `+${digits}`;
    if (!customer) {
      customer = {
        id: `c_wa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        company: chat.customerName || displayContact,
        contact: chat.customerName || displayContact,
        country: "海外",
        whatsapp: displayContact,
        phone: chat.phone || (digits.length >= 6 && !chat.waChatId.endsWith("@lid") ? `+${digits}` : ""),
        email: "",
        source: "WhatsApp",
        grade: "B",
        stage: "已联系",
        health: 75,
        amount: 0,
        nextReminder: "跟进 WhatsApp 客户消息",
        wecomBound: false,
        billingName: chat.customerName || displayContact,
        billingAddress: "",
        documentContact: chat.customerName || displayContact,
        defaultPortDischarge: "",
        defaultIncoterm: "FOB",
        defaultPaymentTerm: "",
        ownerId: user.id,
        teamId: user.teamId
      };
      store.customers.unshift(customer);
      mutated = true;
    }
    syncedChats += 1;

    // 同步手机端真实未读数到 whatsappBindings，供左侧会话列表展示未读角标
    const chatUnread = Math.max(0, Number(chat.unread || 0));
    let binding = store.whatsappBindings.find((b) => b.customerId === customer!.id);
    if (!binding) {
      binding = {
        id: `wab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        customerId: customer.id,
        ownerId: user.id,
        teamId: user.teamId,
        phoneNumber: customer.whatsapp || customer.phone || "",
        waProfileName: customer.contact || customer.company || "",
        bindingMode: "web-scan",
        connectionStatus: "connected",
        unreadCount: chatUnread,
        lastMessageAt: new Date().toISOString(),
        createdAt: new Date().toISOString()
      } as unknown as (typeof store.whatsappBindings)[number];
      store.whatsappBindings.push(binding);
      mutated = true;
    } else {
      // 未读以手机端为准，双向同步：
      //  · 手机上已读（chatUnread=0）→ CRM 清零，入站消息改为已读；以前只在 >0 时同步，手机读了 CRM 永远不清。
      //  · 手机上未读 → 如果 CRM 刚标过已读（lastReadAt 之后没有新的入站消息），说明是 WhatsApp 那边还没收到
      //    已读回执的旧快照，不抄回来，并补发一次已读回执；否则才更新未读数。
      const b = binding as { unreadCount?: number; lastReadAt?: string; lastSeenRetryAt?: number };
      const cur = Number(b.unreadCount || 0);
      if (chatUnread === 0) {
        if (cur > 0) { b.unreadCount = 0; mutated = true; }
        for (const m of store.whatsappMessages) {
          if (m.customerId === customer.id && m.direction === "inbound" && m.status === "received") { m.status = "read"; mutated = true; }
        }
      } else if (cur !== chatUnread) {
        const readAt = Date.parse(b.lastReadAt || "") || 0;
        const newerInbound = !readAt || store.whatsappMessages.some((m) =>
          m.customerId === customer!.id && m.direction === "inbound" && (Date.parse(m.createdAt || "") || 0) > readAt);
        if (newerInbound) {
          b.unreadCount = chatUnread;
          binding.lastMessageAt = new Date().toISOString();
          mutated = true;
        } else if (Date.now() - Number(b.lastSeenRetryAt || 0) > 60_000) {
          b.lastSeenRetryAt = Date.now();
          const target = chat.waChatId || customer.whatsapp || customer.phone || "";
          if (target) void whatsappWebManager.markChatSeen(clientId, target).catch(() => false);
        }
      }
    }

    // 同步消息只带 HH:mm，没有日期。以前一律写 new Date()，导致补进来的历史消息
    // 全挤在「现在」这一刻，聊天顺序整体错乱。这里以会话最后活动时间为锚，
    // 把 HH:mm 还原成具体日期（时间晚于锚点则视为前一天）。
    const chatAnchor = new Date(chat.updatedAt || Date.now());
    const atChatTime = (hhmm: string): string => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
      if (!m) return new Date().toISOString();
      const d = new Date(chatAnchor);
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      if (d.getTime() > chatAnchor.getTime() + 60_000) d.setDate(d.getDate() - 1);
      return d.toISOString();
    };
    // 早期同步把整批历史消息的 createdAt 全写成同一个「现在」，按时间排序时顺序全乱。
    // 找出这些「同一时刻 ≥3 条」的批量时间戳，本次同步顺手纠正成真实分钟。
    const bulkStamps = new Set<string>();
    {
      const counter = new Map<string, number>();
      for (const m of store.whatsappMessages) {
        if (m.customerId !== customer!.id) continue;
        const k = m.createdAt || "";
        counter.set(k, (counter.get(k) || 0) + 1);
      }
      for (const [k, n] of counter) if (n >= 3) bulkStamps.add(k);
    }
    for (const msg of chat.messages || []) {
      // 系统消息（[e2e_notification] 等）以前会先当「新消息」入库、同一轮末尾又被当垃圾删掉，
      // 于是每 8 秒都报告「新消息 2 条」并整库保存一次。直接在入口跳过。
      if (WA_SYSTEM_JUNK_RE.test(String(msg.text || "").trim()) && !msg.mediaUrl) continue;
      const waMsgId = msg.waMessageId || `gg_${chat.waChatId}_${msg.time}`;
      const isMe = msg.sender === "me";
      const syncedStatus = isMe ? ackToStatus(msg.ack) : "received";
      // 页面反射带回了 epoch 秒，直接用它，比 HH:mm 精确到分钟、不会把同一分钟的消息压平
      const exactIso = Number(msg.ts || 0) > 0 ? new Date(Number(msg.ts) * 1000).toISOString() : "";
      let existingMsg = store.whatsappMessages.find((m) => m.waMessageId === waMsgId && m.customerId === customer!.id);
      if (!existingMsg && isMe) {
        // 早期出站消息只存了本地占位 id（gg_out_ / gg_media_ / gg_touch_），
        // 回执按真实 id 匹配，永远对不上，所以界面一直是单灰勾。
        // 同步手机记录时按「同客户 + 出向 + 正文相同」把真实 id 回填进去，
        // 顺带用 ack 校准历史消息的已送达 / 已读状态。
        existingMsg = store.whatsappMessages.find((m) => {
          if (m.customerId !== customer!.id || m.direction !== "outbound") return false;
          if (!/^gg_(?:out|media|touch)_/.test(m.waMessageId || "")) return false;
          if ((m.content || "").trim() === (msg.text || "").trim()) return true;
          // 媒体消息：反射回来只剩 caption，跟本地「[视频] 文件名\ncaption」永远不相等，
          // 只按类型 + 3 分钟内就近认亲，否则每发一个视频都会多出一条没有预览的空占位。
          const tag = waMediaTagOf(m.content);
          if (!tag) return false;
          const reflectedTag = waMediaTagOf(msg.text || "");
          if (reflectedTag && reflectedTag !== tag) return false;
          const mt = Date.parse(m.createdAt || "");
          const ot = Date.parse(exactIso || atChatTime(msg.time));
          return Number.isFinite(mt) && Number.isFinite(ot) && Math.abs(ot - mt) <= 3 * 60 * 1000;
        });
        if (existingMsg) {
          existingMsg.waMessageId = waMsgId;
          mutated = true;
        }
      }
      if (!existingMsg) {
        // 同一个客户的三条来源会撞车：手机导出文件导入、实时 message 事件、页面同步。
        // 它们的 id 互不相同（in_ / 本地时间戳 / 真实 WA id），同一条消息就会被画成两个气泡。
        // 这里按「同方向 + 正文相同 + 时间相差 ≤5 分钟」认亲，把本地占位 id 换成真实 WA id。
        existingMsg = store.whatsappMessages.find((m) => {
          if (m.customerId !== customer!.id) return false;
          if (m.waMessageId === waMsgId) return false;
          if (m.direction !== (isMe ? "outbound" : "inbound")) return false;
          // 已经是 WA 原生 id（true_/false_ 前缀）的记录不参与合并，避免把两条真消息并成一条
          if (/^(?:true|false)_/.test(m.waMessageId || "")) return false;
          if ((m.content || "").trim() !== (msg.text || "").trim()) return false;
          const t = Date.parse(m.createdAt || "");
          const other = Date.parse(exactIso || atChatTime(msg.time));
          return Number.isFinite(t) && Number.isFinite(other) && Math.abs(t - other) <= 5 * 60 * 1000;
        });
        if (existingMsg) {
          existingMsg.waMessageId = waMsgId;
          if (exactIso) existingMsg.createdAt = exactIso;
          mutated = true;
        }
      }
      if (existingMsg) {
        if (!existingMsg.mediaUrl && msg.mediaUrl) {
          existingMsg.mediaUrl = msg.mediaUrl;
          mutated = true;
          // 只是给已有消息补上媒体地址，不是「新消息」；单独计数，避免日志把回填当成新增刷屏。
          mediaBackfilled += 1;
        }
        if (isMe && ackRank(syncedStatus) > ackRank(existingMsg.status)) {
          existingMsg.status = syncedStatus;
          mutated = true;
        }
        if (existingMsg.createdAt && bulkStamps.has(existingMsg.createdAt)) {
          existingMsg.createdAt = exactIso || atChatTime(msg.time);
          mutated = true;
        }
        continue;
      }
      store.whatsappMessages.push({
        id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        customerId: customer.id,
        direction: isMe ? "outbound" : "inbound",
        content: msg.text || (msg.fileName ? `[附件] ${msg.fileName}` : ""),
        contentTranslated: "",
        mediaUrl: msg.mediaUrl || "",
        status: syncedStatus,
        waMessageId: waMsgId,
        createdAt: exactIso || atChatTime(msg.time)
      });
      syncedMessages += 1;
    }
    if (mergePlaceholderDuplicates(customer.id)) mutated = true;
  }
  // fast 通道不下媒体，图片/视频消息先以「[图片]」占位入库。这里每轮补 5 张原图，
  // 让手机端刚发的图也能在几十秒内显示出来，而不是等到用户手点「同步对话」。
  if (opts.fast) {
    // 早期同步把 [call_log] / [notification_template] / [e2e_notification] 这类系统消息也写进了聊天记录，
    // 顺带清掉（中文的 [图片] / [语音] 不受影响）。注意 e2e_notification 里带数字，字母类正则会漏。
    const junkRe = WA_SYSTEM_JUNK_RE;
    const before = store.whatsappMessages.length;
    for (let i = store.whatsappMessages.length - 1; i >= 0; i--) {
      if (junkRe.test(store.whatsappMessages[i].content || "")) store.whatsappMessages.splice(i, 1);
    }
    if (store.whatsappMessages.length !== before) mutated = true;

    const pendingMedia = store.whatsappMessages
      .filter(
        (m) =>
          !m.mediaUrl &&
          /^(?:\[图片\]|\[视频\]|\[附件\])/.test(m.content || "") &&
          /^(?:true|false)_/.test(m.waMessageId || "") &&
          // 退避中 / 已放弃的（服务器已回收的旧图）不再占这 5 个名额，否则永远轮不到新图
          waMediaRetryAllowed(m.waMessageId || "")
      )
      .slice(0, 5);
    // 媒体补拉总预算 25 秒：超出就留到下一轮，绝不让补图把同步锁占住
    const mediaDeadline = Date.now() + 25_000;
    for (const msg of pendingMedia) {
      if (Date.now() > mediaDeadline) break;
      const saved = await whatsappWebManager.repairMediaThumbnail(clientId, msg.waMessageId);
      if (!saved) continue;
      msg.mediaUrl = saved.mediaUrl;
      mutated = true;
    }
  }
  if (syncedMessages > 0 || mediaBackfilled > 0 || mutated) {
    await store.persist();
  }
  return { syncedChats, syncedMessages, mediaBackfilled, fatal: "", failed: false };
}

export function registerGoldenGainWhatsAppRoutes(app: Express) {
  const attachedClients = new Set<string>();
  // clientId → 用户上下文：后台增量同步要知道用哪个账号的权限去匹配客户
  const attachedUsers = new Map<string, { user: NonNullable<Express.Request["user"]>; proxyUrl: string }>();

  function waLastSyncKey(clientId: string) { return `whatsapp.gg.lastSyncOk:${clientId}`; }
  // 把「最后一次成功同步」落库（5 分钟最多写一次），重启 / 断线后据此决定要补多少天
  const waLastSyncPersistAt = new Map<string, number>();
  function persistLastSyncOk(clientId: string) {
    const now = Date.now();
    if (now - (waLastSyncPersistAt.get(clientId) || 0) < 5 * 60_000) return;
    waLastSyncPersistAt.set(clientId, now);
    void writeJsonSetting(waLastSyncKey(clientId), { at: new Date(now).toISOString() }).catch(() => {});
  }
  function attachListeners(clientId: string, user: NonNullable<Express.Request["user"]>, proxyUrl: string) {
    if (attachedClients.has(clientId)) return;
    attachedClients.add(clientId);
    attachedUsers.set(clientId, { user, proxyUrl });
    whatsappWebManager.onReady(clientId, async (phone) => {
      const prev = await loadWaBinding(user.id, user.name, user.teamId);
      await saveWaBinding(user.id, {
        ...prev,
        mode: "web-scan",
        status: "connected",
        phoneNumber: phone || prev.phoneNumber,
        clientId,
        proxyUrl,
        updatedAt: new Date().toISOString()
      });
      // 今天登录/唤醒后客户端就绪：立刻深同步一次，把昨晚在手机上聊的历史补回来，
      // 之后交给每 8 秒的 fast 增量同步兜底。deep 只在这条就绪路径跑，不会高频重。
      // 以前这里跑一次不拿锁的深同步，会和 8 秒增量同步同时读页面。现在改成走分批补同步任务（拿锁、可看进度），
      // 把断线 / 重启期间漏掉的消息按最近 2 天补齐
      // 补齐范围 = 上次成功同步到现在（断了 5 天就补 5 天），至少 2 天、最多 30 天
      const lastOk = await readJsonSetting<{ at?: string }>(waLastSyncKey(clientId), {});
      const gapMs = Date.now() - (Date.parse(lastOk.at || "") || Date.now());
      const days = Math.max(2, Math.min(30, Math.ceil(gapMs / 86_400_000) + 1));
      void startHistoryJob(clientId, user, days, "reconnect");
    });
    // 断线落库 + 自愈注册。
    // 之前这里完全没有监听：客户端没了，数据库里 binding 还是 "connected"，
    // 前端只能靠轮询猜，用户看到的是「绿点还在、消息收不到」。
    // 现在的口径：网络/待重新认证 → 保持 connected（正在自愈，不吓用户）；
    // 手机端明确登出 / 账号被封 → 才置 unbound 并要求重新扫码。
    whatsappWebManager.onDisconnect(clientId, (reason) => {
      void (async () => {
        try {
          const kind = classifyDisconnect(reason);
          const mustRelink = kind === "device_logout" || kind === "tos_block";
          const prev = await loadWaBinding(user.id, user.name, user.teamId);
          if (prev.clientId && prev.clientId !== clientId) return;
          await saveWaBinding(user.id, {
            ...prev,
            status: mustRelink ? "unbound" : "connected",
            lastDisconnectAt: new Date().toISOString(),
            lastDisconnectReason: String(reason || ""),
            lastDisconnectKind: kind,
            updatedAt: new Date().toISOString()
          });
          if (!mustRelink) {
            whatsappWebManager.registerRestoreTarget(clientId, user.id, proxyUrl);
          }
          attachedClients.delete(clientId);
        } catch (err) {
          console.warn("[whatsapp] 断线落库失败:", err instanceof Error ? err.message : String(err));
        }
      })();
    });
    // 送达回执落库：WhatsApp 每条出站消息会先回 sent，再回 delivered / read。
    // 状态只前进不后退（event 可能乱序），前端 1.5s 轮询会把新状态刷到气泡右下角的勾上。
    whatsappWebManager.onMessageAck(clientId, (ev) => {
      void (async () => {
        const store = getStore();
        const target = store.whatsappMessages.find((m) => m.waMessageId === ev.waMessageId);
        if (!target) return;
        if (ackRank(ev.status) <= ackRank(target.status)) return;
        target.status = ev.status;
        await store.persist();
      })().catch((err) => {
        console.warn("[whatsapp] 回执写入失败:", err instanceof Error ? err.message : String(err));
      });
    });
    // 出站消息落库：手机端（或其他设备）发出的消息不会触发 message 事件，
    // 只有 message_create 能拿到。手机发完 → 这里落库 → 前端 1.5s 轮询立刻出气泡。
    whatsappWebManager.onOutboundMessage(clientId, async (ev) => {
      try {
        const store = getStore();
        const digits = normDigits(ev.phone || ev.waChatId.replace(/@.*$/, ""));
        const customer = store.customers.find(
          (c) =>
            canSeeOwner(user, c.ownerId, c.teamId) &&
            ((digits.length >= 6 && (normDigits(c.whatsapp || "") === digits || normDigits(c.phone || "") === digits))
              || (ev.waChatId && c.whatsapp === ev.waChatId))
        );
        // CRM 里没有这个客户就不凭空建档（可能只是回了陌生人），
        // 交给下一轮增量同步按同一套规则处理，免得这里建出带 LID 的脏客户。
        if (!customer) return;
        if (store.whatsappMessages.some((m) => m.waMessageId === ev.waMessageId && m.customerId === customer.id)) return;
        store.whatsappMessages.push({
          id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          customerId: customer.id,
          direction: "outbound",
          content: ev.body,
          contentTranslated: "",
          mediaUrl: ev.mediaUrl || "",
          status: ackToStatus(ev.ack),
          waMessageId: ev.waMessageId,
          createdAt: ev.timestampIso || new Date().toISOString()
        });
        await store.persist();
        console.log(`[whatsapp] 手机端出站消息入库: ${customer.company || customer.whatsapp} ← ${ev.body.slice(0, 40)}`);
      } catch (err) {
        console.warn("[whatsapp] 出站消息落库失败:", err instanceof Error ? err.message : String(err));
      }
    });
    whatsappWebManager.onInboundMessage(clientId, async (ev) => {
      const store = getStore();
      const digits = normDigits(ev.phone || ev.waChatId.replace(/@.*$/, ""));
      let customer = store.customers.find(
        (c) =>
          canSeeOwner(user, c.ownerId, c.teamId) &&
          ((digits.length >= 6 && (normDigits(c.whatsapp || "") === digits || normDigits(c.phone || "") === digits))
            || (ev.waChatId && c.whatsapp === ev.waChatId))
      );
      if (!customer) {
        const displayName = ev.senderName || ev.phone || ev.waChatId;
        customer = {
          id: `c_wa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          company: displayName,
          contact: displayName,
          country: "海外",
          whatsapp: ev.phone || ev.waChatId,
          phone: ev.phone || "",
          email: "",
          source: "WhatsApp",
          grade: "B",
          stage: "已联系",
          health: 78,
          amount: 0,
          nextReminder: "回复 WhatsApp 新消息",
          wecomBound: false,
          billingName: displayName,
          billingAddress: "",
          documentContact: displayName,
          defaultPortDischarge: "",
          defaultIncoterm: "FOB",
          defaultPaymentTerm: "",
          ownerId: user.id,
          teamId: user.teamId
        };
        store.customers.unshift(customer);
      }
      // 附件晚到：同一条消息先以占位文字上屏，下载完第二次回调只补附件，不重复建消息
      const lateTwin = ev.mediaUrl ? store.whatsappMessages.find((m) => m.waMessageId === ev.waMessageId && m.customerId === customer!.id) : undefined;
      if (lateTwin) {
        if (!lateTwin.mediaUrl) {
          lateTwin.mediaUrl = ev.mediaUrl || "";
          if (/^\[(图片|视频|语音|文件|贴纸|媒体\/附件)\]$/.test(lateTwin.content || "") && ev.body) lateTwin.content = ev.body;
          await store.persist();
        }
        return;
      }
      if (!store.whatsappMessages.some((m) => m.waMessageId === ev.waMessageId && m.customerId === customer!.id)) {
        const rawBody = ev.body || (ev.fileName ? `[附件] ${ev.fileName}` : "");
        const newMsg = {
          id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          customerId: customer.id,
          direction: "inbound" as const,
          content: rawBody,
          contentTranslated: "",
          mediaUrl: ev.mediaUrl || "",
          status: "received",
          waMessageId: ev.waMessageId || `in_${Date.now()}`,
          createdAt: ev.timestampIso || new Date().toISOString()
        };
        // 零延迟立即入库上屏，同步递增未读数，自动翻译异步后台补全
        store.whatsappMessages.push(newMsg);
        let inBinding = store.whatsappBindings.find((b) => b.customerId === customer!.id);
        if (!inBinding) {
          inBinding = {
            id: `wab_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            customerId: customer.id,
            ownerId: user.id,
            teamId: user.teamId,
            phoneNumber: customer.whatsapp || customer.phone || "",
            waProfileName: customer.contact || customer.company || "",
            bindingMode: "web-scan",
            connectionStatus: "connected",
            unreadCount: 1,
            lastMessageAt: newMsg.createdAt,
            createdAt: newMsg.createdAt
          } as unknown as (typeof store.whatsappBindings)[number];
          store.whatsappBindings.push(inBinding);
        } else {
          inBinding.unreadCount = Number(inBinding.unreadCount || 0) + 1;
          inBinding.lastMessageAt = newMsg.createdAt;
        }
        await store.persist();
        // 客户回话了：立刻按号码找回线索记账（后台定时扫描会再兜一次，这里只是让「已回复」即时可见）
        void captureWhatsappInboundReply({
          phone: ev.phone || customer.phone || customer.whatsapp || "",
          body: rawBody,
          externalId: ev.waMessageId || newMsg.waMessageId,
          occurredAt: newMsg.createdAt,
          teamId: user.teamId,
          counterpartName: ev.senderName
        }).catch(() => undefined);
        // 客户回话已入库：交给自动回复 Bot 排期（等 delaySeconds 后判断要不要替业务员先回）
        scheduleAutoReply(user, customer!.id);
        if (rawBody && !isMostlyChinese(rawBody)) {
          void (async () => {
            try {
              const tCfg = await loadWaTranslateSettings(user.id);
              if (!tCfg.autoTranslateInbound) return;
              const tr = await translateWhatsappText(user, rawBody, "zh-CN");
              if (tr.translated) {
                newMsg.contentTranslated = tr.translated;
                await store.persist();
              }
            } catch {}
          })();
        }
      }
    });
  }

  app.get("/api/whatsapp/gg/server-health", requireAuth, (_req, res) => {
    res.json(getWhatsappServerHealth());
  });

  app.get("/api/whatsapp/gg/status", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const cid = String(wa.clientId || "").trim();
    if (cid) whatsappWebManager.touchActivity(cid);
    const liveStatus = cid ? whatsappWebManager.getClientStatus(cid) : "disconnected";
    const waking = Boolean(cid && wa.mode === "web-scan" && wa.status === "connected" && liveStatus === "authenticating");
    // 没有休眠了：已绑定但掉线就直接在后台免扫码接回，不等用户点
    const hibernated = false;
    if (cid && wa.mode === "web-scan" && wa.status === "connected" && liveStatus !== "connected" && !waking) {
      void ensureWaConnected(user, cid, wa.proxyUrl || "");
    }
    if (cid && liveStatus === "connected" && pendingOutbox.some((x) => x.clientId === cid)) {
      void flushOutboxForClient(cid);
    }
    const queuedOutboxCount = pendingOutbox.filter((x) => x.userId === user.id).length;
    res.json({
      mode: wa.mode,
      status: wa.status,
      liveStatus,
      waking,
      hibernated,
      queuedOutboxCount,
      ownerUserId: user.id,
      ownerUserName: user.name,
      phoneNumber: wa.phoneNumber || "",
      clientId: cid,
      proxyUrl: wa.proxyUrl || "",
      hasTwilioToken: Boolean(wa.twilioAuthToken),
      updatedAt: wa.updatedAt || "",
      // 断线诊断：前端用它说明「为什么断的、还能不能自己回来」
      diagnostics: cid ? whatsappWebManager.getDiagnostics(cid) : null,
      // 同步健康：最近一次后台同步成功的时间 + 媒体退避情况（服务器已回收的旧图不再反复重试）
      syncHealth: {
        lastOkAt: cid && waClientLastOk.has(cid) && waClientFatalStreak.get(cid) === undefined ? new Date(waClientLastOk.get(cid)!).toISOString() : "",
        fatalStreak: cid ? waClientFatalStreak.get(cid) || 0 : 0,
        lastReconcile: cid ? (() => { const j = historyJobs.get(cid); return j ? { reason: j.reason, state: j.state, finishedAt: j.finishedAt, message: j.message } : null; })() : null,
        media: waMediaRetryStats()
      },
      lastDisconnectAt: wa.lastDisconnectAt || "",
      lastDisconnectReason: wa.lastDisconnectReason || "",
      lastDisconnectKind: wa.lastDisconnectKind || "",
      lastRestoreError: wa.lastRestoreError || "",
      quarantinedSessions: cid ? whatsappWebManager.listQuarantinedSessions(cid).length : 0,
      serverHealth: getWhatsappServerHealth()
    });
  }));

  // R3-01: 严格代理 URL 校验（防 Chromium 命令行参数注入与非法协议）
  function validateProxyUrl(raw: string): { ok: boolean; value: string; message?: string } {
    const val = String(raw || "").trim();
    if (!val) return { ok: true, value: "" };
    if (/[\s"'`\\<>|;&$]/.test(val) || val.includes("--")) {
      return { ok: false, value: "", message: "代理地址包含非法空白或注入字符，仅支持 http/https/socks4/socks5 协议" };
    }
    try {
      const u = new URL(val);
      if (!["http:", "https:", "socks4:", "socks5:"].includes(u.protocol) || !u.hostname) {
        return { ok: false, value: "", message: "仅支持 http://、https://、socks4://、socks5:// 代理地址" };
      }
      return { ok: true, value: val };
    } catch {
      return { ok: false, value: "", message: "代理地址格式无效，示例：http://127.0.0.1:7890" };
    }
  }
  const syncingClients = new Set<string>();
  // 同步锁的起始时间：深同步无超时会把锁永久占住（await 不返回 → finally 不执行），
  // 之后手动同步和 8 秒后台增量全部被 202 挡掉，表面上「连接正常」其实一条消息都不进。
  const syncingSince = new Map<string, number>();
  const SYNC_LOCK_STALE_MS = 5 * 60 * 1000;
  // 全量同步"排队"标志：置位期间后台 fast 轮询让路，把锁空出来给全量同步抢，
  // 否则 8 秒一轮的 fast 几乎连续持锁，全量同步永远抢不到（20 秒等锁窗口撞不上空档）。
  const historyQueuedClients = new Set<string>();
  // 释放锁的统一入口：任何超时/异常路径都必须能走到，避免锁泄漏。
  const releaseSyncLock = (clientId: string) => {
    if (process.env.WA_SYNC_DEBUG === "1" && syncingClients.has(clientId)) {
      console.log(`[whatsapp][lock] release ${clientId.slice(-8)} after ${Math.round((Date.now() - (syncingSince.get(clientId) || Date.now())) / 1000)}s`);
    }
    syncingClients.delete(clientId);
    syncingSince.delete(clientId);
  };
  // 抢锁：已被占用且未超龄 → 返回 false；占着超过 5 分钟视为泄漏，强制回收并接管。
  const acquireSyncLock = (clientId: string): boolean => {
    if (syncingClients.has(clientId)) {
      const since = syncingSince.get(clientId) || 0;
      if (Date.now() - since < SYNC_LOCK_STALE_MS) return false;
      console.warn(`[whatsapp] 同步锁已占用 ${Math.round((Date.now() - since) / 1000)} 秒，判定为泄漏，强制回收后重试`);
      releaseSyncLock(clientId);
    }
    syncingClients.add(clientId);
    syncingSince.set(clientId, Date.now());
    if (process.env.WA_SYNC_DEBUG === "1") console.log(`[whatsapp][lock] acquire ${clientId.slice(-8)}`);
    return true;
  };
  // 手动同步专用：后台每 8 秒一轮会短暂持锁，用户点「同步对话」撞上就返回「正在进行中」体验很差。
  // 这里最多等 maxWaitMs，等后台那一轮跑完就接着跑，等不到才放弃。
  const waitForSyncLock = async (clientId: string, maxWaitMs: number): Promise<boolean> => {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      if (acquireSyncLock(clientId)) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    const held = Date.now() - (syncingSince.get(clientId) || 0);
    console.warn(`[whatsapp] 手动同步等待 ${Math.round(maxWaitMs / 1000)}s 仍未拿到锁，锁已持有 ${Math.round(held / 1000)}s`);
    return acquireSyncLock(clientId);
  };

  app.post("/api/whatsapp/gg/web-scan/start", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const health = getWhatsappServerHealth();
    if (health.availableMb < 350 && !whatsappWebManager.hasUserActiveClient(user.id)) {
      res.status(503).json({
        message: `当前服务器可用内存不足（仅剩 ${health.availableMb} MB），请先休眠闲置账号或释放内存后再扫码`
      });
      return;
    }
    const proxyCheck = validateProxyUrl(String(req.body?.proxyUrl || ""));
    if (!proxyCheck.ok) {
      res.status(400).json({ ok: false, errorCode: "INVALID_PROXY_URL", message: proxyCheck.message });
      return;
    }
    const proxyUrl = proxyCheck.value;
    const clientId = await whatsappWebManager.createClient(user.id, proxyUrl);
    await saveWaBinding(user.id, {
      mode: "web-scan",
      status: "qr-pending",
      ownerUserId: user.id,
      ownerUserName: user.name,
      phoneNumber: "",
      clientId,
      teamId: user.teamId,
      proxyUrl,
      twilioSid: "",
      twilioAuthToken: "",
      updatedAt: new Date().toISOString()
    });
    attachListeners(clientId, user, proxyUrl);
    res.status(201).json({ clientId, status: "qr-pending", ownerUserId: user.id, ownerUserName: user.name });
  }));

  app.get("/api/whatsapp/gg/qr/:clientId", requireAuth, asyncRoute(async (req, res) => {
    const clientId = req.params.clientId;
    const owner = whatsappWebManager.getClientOwner(clientId);
    // R3-04: 严格归属校验（当 owner 未登记时交叉核验当前用户绑定，防止越权枚举任意 clientId）
    if (owner !== req.user!.id) {
      const wa = await loadWaBinding(req.user!.id, req.user!.name, req.user!.teamId);
      if (wa.clientId !== clientId) {
        res.status(403).json({ errorCode: "FORBIDDEN_CLIENT_ACCESS", message: "无权查看其他账号的 WhatsApp 二维码" });
        return;
      }
    }
    const status = whatsappWebManager.getClientStatus(clientId);
    const rawQr = whatsappWebManager.getLatestQr(clientId);
    const error = whatsappWebManager.getLastError(clientId);
    const loadingInfo = whatsappWebManager.getLoadingInfo(clientId);
    const phoneNumber = whatsappWebManager.getConnectedPhone(clientId);
    const qrAttempt = whatsappWebManager.getQrAttempt(clientId);
    const qrDataUrl = rawQr ? await QRCode.toDataURL(rawQr, { width: 240, margin: 1 }) : "";
    res.json({ clientId, status, hasQr: Boolean(qrDataUrl), qrDataUrl, qrAttempt, error, loadingInfo, phoneNumber });
  }));

  app.get("/api/whatsapp/gg/media/:fileName", asyncRoute(async (req, res) => {
    const safeName = path.basename(String(req.params.fileName || ""));
    if (!safeName || safeName.includes("..")) {
      res.status(400).json({ message: "非法文件名" });
      return;
    }
    const fullPath = path.join(WA_MEDIA_DIR, safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ message: "附件不存在或已清理" });
      return;
    }
    // R3-02: 强制 nosniff + CSP sandbox 阻断恶意 HTML/SVG 同源 Stored XSS，非安全媒体强制附件下载
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Cache-Control", "private, max-age=86400");
    const ext = path.extname(safeName).toLowerCase();
    const safeInlineExts = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".ogg", ".mp3", ".m4a", ".wav", ".aac", ".mp4", ".webm", ".mov", ".pdf"]);
    if (!safeInlineExts.has(ext)) {
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(safeName)}"`);
    }
    res.sendFile(fullPath);
  }));

  // 休眠功能已取消：登录着就保持连接。旧前端万一还调这个接口，明确告诉它不再支持，而不是真去关浏览器
  app.post("/api/whatsapp/gg/hibernate", requireAuth, (_req, res) => {
    res.status(410).json({ ok: false, message: "休眠功能已取消，WhatsApp 会一直保持连接" });
  });

  /**
   * 手动「恢复绑定」：不走重新扫码。
   *
   * 三种情况由重到轻依次尝试：
   *  1. 磁盘上还有登录态 → 直接接回（等同唤醒）
   *  2. 登录态被早先的逻辑隔离了 → 从隔离区捞回再接回
   *  3. 都没有 → 明确告诉用户需要重新扫码，而不是悄悄把状态改成未绑定
   */
  app.post("/api/whatsapp/gg/recover", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const cid = String(wa.clientId || "").trim();
    if (!cid || wa.mode !== "web-scan") {
      res.status(400).json({ ok: false, errorCode: "NOT_BOUND", message: "当前账号没有 WhatsApp Web 绑定记录" });
      return;
    }
    const live = whatsappWebManager.getClientStatus(cid);
    if (live === "connected") {
      res.json({ ok: true, recovered: false, status: "connected", message: "当前已连接" });
      return;
    }
    let recoveredFromQuarantine = false;
    if (!whatsappWebManager.hasSavedSession(cid)) {
      recoveredFromQuarantine = whatsappWebManager.restoreQuarantinedSession(cid);
    }
    if (!whatsappWebManager.hasSavedSession(cid)) {
      res.status(409).json({
        ok: false,
        errorCode: "NEED_SCAN",
        message: "本地登录态已不存在（手机端可能已解绑），需要重新扫码登录",
        diagnostics: whatsappWebManager.getDiagnostics(cid)
      });
      return;
    }
    attachListeners(cid, user, wa.proxyUrl || "");
    try {
      // 统一走自愈入口：先探网（1~3 秒），网络不通直接告诉用户原因，不白起浏览器
      await whatsappWebManager.kickRestore(cid, user.id, wa.proxyUrl || "", { force: true });
      const wake = whatsappWebManager.getWake(cid);
      if (wake.stage === "waiting_network" || wake.stage === "needs_scan") {
        res.status(wake.stage === "needs_scan" ? 409 : 503).json({
          ok: false,
          errorCode: wake.stage === "needs_scan" ? "NEED_SCAN" : "NETWORK_DOWN",
          message: wake.stage === "needs_scan" ? wake.error : `网络不通：${wake.error}。网络恢复后会自动接回`,
          wake,
          diagnostics: whatsappWebManager.getDiagnostics(cid)
        });
        return;
      }
      await saveWaBinding(user.id, {
        ...wa,
        status: "connected",
        lastRestoreError: "",
        updatedAt: new Date().toISOString()
      });
      res.json({
        ok: true,
        recovered: true,
        fromQuarantine: recoveredFromQuarantine,
        status: "authenticating",
        wake: whatsappWebManager.getWake(cid),
        message: "网络正常，正在免扫码接回，进度见顶部"
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await saveWaBinding(user.id, { ...wa, lastRestoreError: msg, updatedAt: new Date().toISOString() });
      res.status(500).json({
        ok: false,
        errorCode: "RESTORE_FAILED",
        message: `恢复失败：${msg}`,
        diagnostics: whatsappWebManager.getDiagnostics(cid)
      });
    }
  }));

  app.post("/api/whatsapp/gg/wake", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    let waking = false;
    if (wa.mode === "web-scan" && wa.status === "connected" && wa.clientId) {
      const live = whatsappWebManager.getClientStatus(wa.clientId);
      if (live === "connected" || live === "authenticating") {
        whatsappWebManager.touchActivity(wa.clientId);
        waking = true;
      } else if (whatsappWebManager.hasSavedSession(wa.clientId)) {
        // R3-05: 唤醒前低内存 OOM 准入保护
        const health = getWhatsappServerHealth();
        if (health.availableMb < 350 && !whatsappWebManager.hasUserActiveClient(user.id)) {
          res.status(503).json({
            ok: false,
            errorCode: "LOW_MEMORY_GUARD",
            message: `当前服务器可用内存不足（仅剩 ${health.availableMb} MB），暂无法唤醒 Chrome 会话`
          });
          return;
        }
        attachListeners(wa.clientId, user, wa.proxyUrl || "");
        // 不再直接起浏览器（页面每 20 秒保活一次，网络断着时会反复白起）；交给自愈入口按网络和退避决定
        void whatsappWebManager.kickRestore(wa.clientId, user.id, wa.proxyUrl || "");
        waking = true;
      }
    }
    res.json({ ok: true, waking, wake: wa.clientId ? whatsappWebManager.getWake(wa.clientId) : null, serverHealth: getWhatsappServerHealth() });
  }));

  /**
   * 早期同步把 WhatsApp 的预览缩略图（几百字节到几 KB）当成原图存了下来，
   * 聊天里一放大就是马赛克。同步只补「缺媒体」的消息，不会重拉已有的，
   * 所以这里单独扫一遍图片消息，把磁盘上明显偏小的按 waMessageId 重新下载原图覆盖。
   * 单次最多补 60 张（每张要解密一次），没轮到的下次同步继续。
   */
  async function repairThumbnailMedia(clientId: string, user: Parameters<typeof canSeeOwner>[0]) {
    const store = getStore();
    const candidates = store.whatsappMessages.filter((m) => {
      if (!m.mediaUrl || !/\.(?:jpe?g|png|webp)$/iu.test(m.mediaUrl)) return false;
      if (!m.waMessageId || !waMediaRetryAllowed(m.waMessageId)) return false;
      const customer = store.customers.find((c) => c.id === m.customerId);
      if (!customer || !canSeeOwner(user, customer.ownerId, customer.teamId)) return false;
      const storedName = decodeURIComponent(m.mediaUrl.split("/").pop() || "");
      if (!storedName) return false;
      try {
        return fs.statSync(path.join(WA_MEDIA_DIR, storedName)).size < WA_IMAGE_MIN_REAL_BYTES;
      } catch {
        return false;
      }
    }).slice(0, 60);
    if (!candidates.length) return { checked: 0, repaired: 0 };
    let repaired = 0;
    let mutated = false;
    for (const msg of candidates) {
      const saved = await whatsappWebManager.repairMediaThumbnail(clientId, msg.waMessageId);
      if (!saved) continue;
      repaired += 1;
      // 扩展名变了（缩略图 jpg → 原图 png）时消息要跟着换地址
      if (saved.mediaUrl !== msg.mediaUrl) {
        msg.mediaUrl = saved.mediaUrl;
        mutated = true;
      }
    }
    if (mutated) await store.persist();
    console.log(`[whatsapp] 补拉原图完成：候选 ${candidates.length} 张，成功 ${repaired} 张`);
    return { checked: candidates.length, repaired };
  }

  app.post("/api/whatsapp/gg/sync-chats", requireAuth, asyncRoute(async (req, res) => {    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    if (!wa.clientId) {
      res.status(400).json({ message: "当前账号尚未扫码绑定 WhatsApp，请先点击「手机扫码绑定」" });
      return;
    }
    // 并发同步防重入：不在这里早退，统一交给下面的 waitForSyncLock。
    // 早退会让「后台每 8 秒一轮」几乎每次都把用户的手动同步挡掉，点了没反应。
    const live = whatsappWebManager.getClientStatus(wa.clientId);
    if (live !== "connected") {
      if (whatsappWebManager.hasSavedSession(wa.clientId)) {
        // 正在认证（authentication in progress）：绝对不能再调 restoreClient。
        // 每次调用都会「关旧客户端 + 起新浏览器」，用户多点两次同步就把会话反复重启，
        // 最终以 auth timeout 收场、永远连不上。这里只回「正在唤醒」，让它在后台自己完成。
        if (live === "authenticating") {
          res.status(202).json({
            ok: true,
            waking: true,
            syncedChats: 0,
            syncedMessages: 0,
            message: "会话正在唤醒中（约 8–15 秒就绪），就绪后会自动同步，请稍候…"
          });
          return;
        }
        const health = getWhatsappServerHealth();
        if (health.availableMb < 350 && !whatsappWebManager.hasUserActiveClient(user.id)) {
          res.status(503).json({
            ok: false,
            errorCode: "LOW_MEMORY_GUARD",
            message: `当前服务器可用内存不足（仅剩 ${health.availableMb} MB），暂无法唤醒同步`
          });
          return;
        }
        attachListeners(wa.clientId, user, wa.proxyUrl || "");
        await whatsappWebManager.kickRestore(wa.clientId, user.id, wa.proxyUrl || "", { force: true });
        const wake = whatsappWebManager.getWake(wa.clientId);
        res.status(202).json({ ok: true, waking: true, syncedChats: 0, syncedMessages: 0, wake,
          message: wake.stage === "waiting_network" ? `网络不通：${wake.error}，恢复后自动接回并同步` : "正在免扫码接回（进度见顶部），就绪后自动同步对话" });
        return;
      }
      res.status(400).json({ message: "WhatsApp 尚未连接，请先扫码登录" });
      return;
    }
    // 确认已连接，再抢锁；最多等 12 秒让后台那一轮跑完，仍拿不到才按「正在进行中」返回。
    if (!(await waitForSyncLock(wa.clientId, 12_000))) {
      res.status(202).json({ ok: true, syncing: true, syncedChats: 0, syncedMessages: 0, message: "对话同步正在进行中，请勿重复点击…" });
      return;
    }
    try {
      whatsappWebManager.touchActivity(wa.clientId);
      // 今天登录 / 唤醒后的首次同步走 deep：把昨晚手机端聊过、不在最近几十条里的历史也补回来。
      const result = await syncChatsIntoGoodJobStore(wa.clientId, user, { deep: req.body?.deep === true });
      res.json({ ok: true, ...result });
      // 同步只补「缺媒体」的消息，不会重拉已有的；早期存成预览缩略图的图片要单独补一次。
      // 放到响应之后跑，不拖慢用户等待。
      void repairThumbnailMedia(wa.clientId, user).catch((err) => {
        console.warn("[whatsapp] 补拉原图失败:", err instanceof Error ? err.message : err);
      });
    } finally {
      releaseSyncLock(wa.clientId);
    }
  }));

  // 全量历史同步：补开发/测试期间漏同步的对话。放大会话与消息窗口，按最近 N 天时间戳过滤。
  // 与常规同步共用同一把锁，避免和后台 fast 轮询、手动同步互相踩踏。
  /**
   * 掉线自动接回（取代以前的「休眠 + 手动唤醒」）：已绑定、登录态还在、但浏览器会话不在 → 后台免扫码接回。
   * 每个账号 30 秒内最多发起一次，正在接回中不重复发起。
   */
  const lastEnsureAt = new Map<string, number>();
  async function ensureWaConnected(user: NonNullable<Express.Request["user"]>, clientId: string, proxyUrl: string) {
    const live = whatsappWebManager.getClientStatus(clientId);
    if (live === "connected" || live === "authenticating" || live === "qr-pending") return;
    if (!whatsappWebManager.hasSavedSession(clientId)) return;
    const now = Date.now();
    if (now - (lastEnsureAt.get(clientId) || 0) < 30_000) return;
    lastEnsureAt.set(clientId, now);
    // 统一交给自愈 watchdog：先探网，网络通了才起 Chrome，避免网络断着时每 30 秒白起一次浏览器
    attachListeners(clientId, user, proxyUrl);
    whatsappWebManager.kickRestore(clientId, user.id, proxyUrl);
  }

  /**
   * 全量同步（后台任务 + 进度）。
   * 以前是一个请求同步跑完：一次页面调用里最多往前翻 600 次历史，最长卡 3 分钟，外层超时取消不了页面调用，
   * 超时后锁一放、8 秒增量同步又排到同一个卡住的页面后面——全量同步一跑，整个同步链跟着卡。
   * 现在：先数出要处理多少会话，每批 12 个，每批拿锁、页面内 50 秒截止；批与批之间把锁让给增量同步；
   * 某批失败重试一次，再失败记下来继续下一批；前端轮询进度。
   */
  interface HistoryJob {
    clientId: string;
    userId: string;
    days: number;
    reason: string;
    state: "running" | "done" | "failed";
    totalChats: number;
    doneChats: number;
    syncedMessages: number;
    mediaBackfilled: number;
    failedBatches: number;
    startedAt: string;
    finishedAt: string;
    message: string;
  }
  const historyJobs = new Map<string, HistoryJob>();
  const HISTORY_BATCH = 12;
  function startHistoryJob(clientId: string, user: NonNullable<Express.Request["user"]>, days: number, reason: string): HistoryJob {
    const running = historyJobs.get(clientId);
    if (running && running.state === "running") {
      // 后台对账 / 重连补同步正在跑时用户点了全量同步：排在它后面，跑完立刻开始，不能被吞掉
      if (reason === "manual" && running.reason !== "manual") waPendingManual.set(clientId, { user, days });
      return running;
    }
    const job: HistoryJob = {
      clientId, userId: user.id, days, reason, state: "running", totalChats: 0, doneChats: 0, syncedMessages: 0,
      mediaBackfilled: 0, failedBatches: 0, startedAt: new Date().toISOString(), finishedAt: "", message: "准备中…"
    };
    historyJobs.set(clientId, job);
    void (async () => {
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
      try {
        // 刚接回时页面还在加载会话表：最多等 90 秒连上
        for (let i = 0; i < 45 && whatsappWebManager.getClientStatus(clientId) !== "connected"; i++) await sleep(2000);
        if (whatsappWebManager.getClientStatus(clientId) !== "connected") throw new Error("WhatsApp 还没连上，稍后再试");
        await sleep(reason === "reconnect" ? 5000 : 0);
        const sinceSec = Math.floor((Date.now() - days * 24 * 60 * 60 * 1000) / 1000);
        job.totalChats = await whatsappWebManager.countHistoryChats(clientId, sinceSec);
        job.message = job.totalChats ? `共 ${job.totalChats} 个会话` : "这段时间没有活跃会话";
        console.log(`[whatsapp] ${waJobLabel(reason)}开始：最近 ${days} 天 ${job.totalChats} 个私聊会话，每批 ${HISTORY_BATCH} 个`);
        for (let skip = 0; skip < job.totalChats; skip += HISTORY_BATCH) {
          let ok = false;
          for (let attempt = 0; attempt < 2 && !ok; attempt++) {
            if (whatsappWebManager.getClientStatus(clientId) !== "connected") {
              for (let i = 0; i < 30 && whatsappWebManager.getClientStatus(clientId) !== "connected"; i++) await sleep(2000);
              if (whatsappWebManager.getClientStatus(clientId) !== "connected") throw new Error("同步途中 WhatsApp 掉线，已同步的部分已保存");
            }
            historyQueuedClients.add(clientId);
            const got = await waitForSyncLock(clientId, 30_000);
            if (!got) { historyQueuedClients.delete(clientId); continue; }
            try {
              const r = await syncChatsIntoGoodJobStore(clientId, user, { history: true, days, skip, batch: HISTORY_BATCH });
              if (!r.failed) {
                ok = true;
                job.syncedMessages += r.syncedMessages;
                job.mediaBackfilled += r.mediaBackfilled;
                // 全量同步本身就是一次成功的同步，别让卡顿看门狗误判成「4 分钟没同步」去重启浏览器
                waClientLastOk.set(clientId, Date.now());
              }
            } finally {
              releaseSyncLock(clientId);
              historyQueuedClients.delete(clientId);
            }
          }
          if (!ok) job.failedBatches += 1;
          job.doneChats = Math.min(job.totalChats, skip + HISTORY_BATCH);
          job.message = `已处理 ${job.doneChats}/${job.totalChats} 个会话，新增 ${job.syncedMessages} 条消息`;
          // 批与批之间让增量同步跑一轮，实时消息不被全量同步挡住
          await sleep(1500);
        }
        job.state = "done";
        job.message = `完成：${job.totalChats} 个会话，新增 ${job.syncedMessages} 条消息${job.failedBatches ? `，${job.failedBatches} 批超时未完成（可再点一次补上）` : ""}`;
        console.log(`[whatsapp] ${waJobLabel(reason)}${job.message}（用时 ${Math.round((Date.now() - Date.parse(job.startedAt)) / 1000)} 秒）`);
        void repairThumbnailMedia(clientId, user).catch(() => {});
      } catch (err) {
        job.state = "failed";
        job.message = err instanceof Error ? err.message : String(err);
        console.warn(`[whatsapp] ${waJobLabel(reason)}中断:`, job.message);
      } finally {
        job.finishedAt = new Date().toISOString();
        const pending = waPendingManual.get(clientId);
        if (pending) {
          waPendingManual.delete(clientId);
          startHistoryJob(clientId, pending.user, pending.days, "manual");
        }
      }
    })();
    return job;
  }

  app.post("/api/whatsapp/gg/sync-history", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    if (!wa.clientId) {
      res.status(400).json({ message: "当前账号尚未扫码绑定 WhatsApp，请先点击「手机扫码绑定」" });
      return;
    }
    const live = whatsappWebManager.getClientStatus(wa.clientId);
    if (live !== "connected" && live !== "authenticating" && !whatsappWebManager.hasSavedSession(wa.clientId)) {
      res.status(400).json({ message: "WhatsApp 尚未连接，请先扫码登录" });
      return;
    }
    if (live !== "connected") void ensureWaConnected(user, wa.clientId, wa.proxyUrl || "");
    const days = Math.min(30, Math.max(1, Number(req.body?.days) || 7));
    const job = startHistoryJob(wa.clientId, user, days, "manual");
    res.status(202).json({ ok: true, job });
  }));

  app.get("/api/whatsapp/gg/sync-history/status", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const job = wa.clientId ? historyJobs.get(wa.clientId) : undefined;
    res.json({ job: job && job.userId === user.id ? job : null });
  }));

  /** 会话列表数据（含未读）统一从这里出，导航栏角标复用同一口径，避免两处算法漂移。 */
  function collectWaThreads(user: NonNullable<Express.Request["user"]>) {
    const store = getStore();
    const visibleCustomers = store.customers.filter((c) => canSeeOwner(user, c.ownerId, c.teamId));
    const msgByCustomer = new Map<string, typeof store.whatsappMessages>();
    for (const m of store.whatsappMessages) {
      const arr = msgByCustomer.get(m.customerId);
      if (arr) arr.push(m);
      else msgByCustomer.set(m.customerId, [m]);
    }
    const bindingByCustomer = new Map<string, (typeof store.whatsappBindings)[number]>();
    for (const b of store.whatsappBindings) {
      bindingByCustomer.set(b.customerId, b);
    }
    return visibleCustomers
      .filter((c) => {
        const msgs = msgByCustomer.get(c.id);
        return (msgs && msgs.length > 0) || c.source === "WhatsApp" || c.id.startsWith("c_wa_");
      })
      .map((c) => {
        const msgs = (msgByCustomer.get(c.id) || []).sort(
          (a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || "")
        );
        const last = msgs[msgs.length - 1];
        const binding = bindingByCustomer.get(c.id);
        // 优先取 binding.unreadCount；若为 0 且末尾有未读 inbound (status === "received")，补计末尾连续未读数
        let unreadCount = Math.max(0, Number(binding?.unreadCount || 0));
        if (unreadCount === 0 && last?.direction === "inbound" && last.status === "received") {
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].direction === "inbound" && msgs[i].status === "received") unreadCount += 1;
            else break;
          }
        }
        return {
          customerId: c.id,
          company: c.company,
          contact: c.contact,
          country: c.country || "海外",
          whatsapp: c.whatsapp || "",
          phone: c.phone || "",
          stage: c.stage || "",
          grade: c.grade || "B",
          messageCount: msgs.length,
          unreadCount,
          lastMessageText: last ? (last.content || (last.mediaUrl ? "[媒体附件]" : "")) : "",
          lastMessageAt: last?.createdAt || "",
          lastDirection: last?.direction || "inbound",
          lastStatus: last?.status || ""
        };
      })
      .sort((a, b) => {
        const ta = Date.parse(a.lastMessageAt || "") || 0;
        const tb = Date.parse(b.lastMessageAt || "") || 0;
        if (tb !== ta) return tb - ta;
        return b.messageCount - a.messageCount;
      });
  }

  /**
   * 实时推送（SSE）：以前前端靠轮询——当前会话 1.5 秒拉一次全量消息、会话列表 10 秒拉一次，
   * 别的会话来了新消息最多要等 10 秒才在列表里冒出来，这是「比官网慢」最直观的来源。
   * 现在后端每 600ms 比对一次各会话的消息指纹（条数 / 最后一条 / 送达已读状态 / 译文），
   * 有变化就把变了的会话 id 推给有权限看的页面，页面只刷新变了的部分；连接状态变化也一并推。
   * 不依赖在每个写消息的地方埋点，所以全量同步、增量同步、实时事件、发送、回执都自动覆盖。
   */
  type WaStreamClient = { user: NonNullable<Express.Request["user"]>; res: ExpressResponse; cid: string; mode: string; link: string; wakeSig?: string; bindingAt: number };
  const waStreamClients = new Set<WaStreamClient>();
  let waStreamSigs = new Map<string, string>();
  let waStreamTimer: NodeJS.Timeout | null = null;
  const WA_STATUS_RANK: Record<string, number> = { queued: 1, recorded: 2, sent: 3, delivered: 4, read: 5, failed: 7, received: 11, seen: 13 };
  function computeWaStreamSigs() {
    const acc = new Map<string, { n: number; last: string; st: number; tr: number }>();
    for (const m of getStore().whatsappMessages) {
      let a = acc.get(m.customerId);
      if (!a) { a = { n: 0, last: "", st: 0, tr: 0 }; acc.set(m.customerId, a); }
      a.n += 1;
      a.last = m.id;
      a.st += WA_STATUS_RANK[String(m.status || "")] || 17;
      a.tr += String(m.contentTranslated || "").length + String(m.mediaUrl || "").length;
    }
    const out = new Map<string, string>();
    for (const [k, a] of acc) out.set(k, `${a.n}|${a.last}|${a.st}|${a.tr}`);
    // 未读数也算变化：手机上读了 / 别处标了已读，角标和列表要立刻跟着变
    for (const b of getStore().whatsappBindings) {
      const u = Number(b.unreadCount || 0);
      out.set(b.customerId, `${out.get(b.customerId) || ""}|u${u}`);
    }
    return out;
  }
  function waLinkFor(c: WaStreamClient) {
    if (c.mode !== "web-scan" || !c.cid) return "unbound";
    const live = whatsappWebManager.getClientStatus(c.cid);
    return live === "connected" ? "online" : (live === "authenticating" || live === "qr-pending") ? "connecting" : "offline";
  }
  function waStreamWrite(c: WaStreamClient, event: string, data: unknown) {
    try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* 连接已断，close 回调会清理 */ }
  }
  function waStreamTick() {
    if (!waStreamClients.size) return;
    const next = computeWaStreamSigs();
    const changed: string[] = [];
    for (const [k, v] of next) if (waStreamSigs.get(k) !== v) changed.push(k);
    waStreamSigs = next;
    const store = getStore();
    const custById = changed.length ? new Map(store.customers.map((c) => [c.id, c])) : null;
    const now = Date.now();
    for (const c of waStreamClients) {
      if (changed.length && custById) {
        const mine = changed.filter((id) => { const cu = custById.get(id); return cu && canSeeOwner(c.user, cu.ownerId, cu.teamId); });
        if (mine.length) waStreamWrite(c, "messages", { customerIds: mine });
      }
      // 绑定信息 30 秒刷一次（扫码换号 / 解绑后能跟上）
      if (now - c.bindingAt > 30_000) {
        c.bindingAt = now;
        void loadWaBinding(c.user.id, c.user.name, c.user.teamId).then((wa) => { c.cid = String(wa.clientId || ""); c.mode = wa.mode; }).catch(() => {});
      }
      const link = waLinkFor(c);
      const wake = c.cid ? whatsappWebManager.getWake(c.cid) : null;
      const wakeSig = wake ? `${wake.stage}|${wake.percent}|${wake.error}|${wake.nextAt}` : "";
      if (link !== c.link || wakeSig !== c.wakeSig) { c.link = link; c.wakeSig = wakeSig; waStreamWrite(c, "link", { link, wake }); }
    }
  }
  app.get("/api/whatsapp/gg/stream", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    res.status(200);
    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", "no-cache, no-transform");
    res.setHeader("connection", "keep-alive");
    res.setHeader("x-accel-buffering", "no");
    res.flushHeaders?.();
    res.write("retry: 3000\n\n");
    if (!waStreamClients.size) waStreamSigs = computeWaStreamSigs();
    const client: WaStreamClient = { user, res, cid: String(wa.clientId || ""), mode: wa.mode, link: "", bindingAt: Date.now() };
    client.link = waLinkFor(client);
    waStreamWrite(client, "hello", { link: client.link });
    waStreamClients.add(client);
    if (!waStreamTimer) {
      waStreamTimer = setInterval(waStreamTick, 600);
      waStreamTimer.unref?.();
    }
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* ignore */ } }, 20_000);
    ping.unref?.();
    req.on("close", () => {
      clearInterval(ping);
      waStreamClients.delete(client);
      if (!waStreamClients.size && waStreamTimer) { clearInterval(waStreamTimer); waStreamTimer = null; }
    });
  }));

  /**
   * 导航栏未读角标的轻量数据源：与会话列表同口径，只返回数字，前端可高频轮询而不必拉整份列表。
   */
  app.get("/api/whatsapp/gg/unread-count", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const threads = collectWaThreads(user);
    const total = threads.reduce((sum, t) => sum + Math.max(0, t.unreadCount), 0);
    // 连接状态一起回：导航栏角标据此变红。online=在线；connecting=正在接回；offline=掉线；unbound=没绑定（不提示）
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const cid = String(wa.clientId || "");
    let link: "online" | "connecting" | "offline" | "unbound" = "unbound";
    // 只要绑定过（扫码登录过、有 clientId）就算数：包括被 WhatsApp 踢下线需要重扫的情况，
    // 这时绑定状态已不是 connected，但对业务员来说同样是「掉线」，角标必须变红
    if (wa.mode === "web-scan" && cid) {
      const live = whatsappWebManager.getClientStatus(cid);
      link = live === "connected" ? "online" : (live === "authenticating" || live === "qr-pending") ? "connecting" : "offline";
      if (link === "offline" && wa.status === "connected") void ensureWaConnected(user, cid, wa.proxyUrl || "");
    }
    res.json({ total, unreadChats: threads.filter((t) => t.unreadCount > 0).length, link });
  }));

  app.get("/api/whatsapp/gg/threads", requireAuth, (req, res) => {
    res.json({ threads: collectWaThreads(req.user!) });
  });

  app.get("/api/whatsapp/gg/customers/:customerId/messages", requireAuth, (req, res) => {
    const store = getStore();
    const customer = store.customers.find(
      (c) => c.id === req.params.customerId && canSeeOwner(req.user!, c.ownerId, c.teamId)
    );
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    const messages = store.whatsappMessages
      .filter((m) => m.customerId === customer.id)
      .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
    res.json({ messages });
  });

  app.get("/api/whatsapp/gg/translate-settings", requireAuth, asyncRoute(async (req, res) => {
    const settings = await loadWaTranslateSettings(req.user!.id);
    res.json({ settings });
  }));

  app.put("/api/whatsapp/gg/translate-settings", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      autoTranslateInbound: z.boolean().optional(),
      autoTranslateOutbound: z.boolean().optional(),
      outboundTargetLang: z.string().trim().min(2).max(16).optional()
    }).parse(req.body || {});
    const cur = await loadWaTranslateSettings(req.user!.id);
    const next: WaTranslateSettings = {
      autoTranslateInbound: body.autoTranslateInbound ?? cur.autoTranslateInbound,
      autoTranslateOutbound: body.autoTranslateOutbound ?? cur.autoTranslateOutbound,
      outboundTargetLang: body.outboundTargetLang ?? cur.outboundTargetLang
    };
    await saveWaTranslateSettings(req.user!.id, next);
    res.json({ ok: true, settings: next });
  }));

  app.post("/api/whatsapp/gg/translate-preview", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      text: z.string().trim().min(1).max(4000),
      targetLang: z.string().trim().min(2).max(16).optional().default("auto"),
      customerId: z.string().trim().optional().default("")
    }).parse(req.body || {});
    let targetLang = body.targetLang;
    if (targetLang === "auto") {
      const store = getStore();
      const customer = body.customerId
        ? store.customers.find((c) => c.id === body.customerId && canSeeOwner(req.user!, c.ownerId, c.teamId))
        : undefined;
      if (isMostlyChinese(body.text)) {
        const inferred = inferTargetLangByCountry(customer?.country || "");
        targetLang = /^zh/i.test(inferred) ? "en" : inferred;
      } else {
        targetLang = "zh-CN";
      }
    }
    const result = await translateWhatsappText(req.user!, body.text, targetLang);
    if (!result.translated) {
      res.status(400).json({ message: "暂无可用译文（原文可能已是目标语言或网络暂时不可达）" });
      return;
    }
    res.json({ ok: true, ...result });
  }));

  app.post("/api/whatsapp/gg/customers/:customerId/auto-translate", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const customer = store.customers.find(
      (c) => c.id === req.params.customerId && canSeeOwner(user, c.ownerId, c.teamId)
    );
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    const candidates = store.whatsappMessages
      .filter((m) => m.customerId === customer.id && !m.contentTranslated && m.content && !isMostlyChinese(m.content))
      .slice(-8);
    let translatedCount = 0;
    await Promise.all(
      candidates.map(async (msg) => {
        const tr = await translateWhatsappText(user, msg.content, "zh-CN");
        if (tr.translated) {
          msg.contentTranslated = tr.translated;
          translatedCount += 1;
        }
      })
    );
    if (translatedCount > 0) await store.persist();
    res.json({ ok: true, translatedCount });
  }));

  // ── D02 防封号频控 + 15s 幂等防重发 + D15/D16/R2-01/R2-04 并发安全 Outbox 补偿队列 ──
  const recentSendDedup = new Map<string, number>();
  const userSendTimestamps = new Map<string, number[]>();
  const flushingClients = new Set<string>();
  const WA_DEDUP_WINDOW_MS = 15_000;
  const WA_RATE_WINDOW_MS = 60_000;
  const WA_RATE_MAX_PER_MIN = 15;
  const WA_MAX_OUTBOX_ATTEMPTS = 3;
  const WA_MAX_OUTBOX_ITEMS = 200;
  // 统一口径：图片/音频/文档/视频原片一律放行到 30MB，前后端同一个数字。
  // 视频超 16MB 由 sendMediaMessage 用 ffmpeg 压到 15MB 以内；压不下来再降级成文档发。
  const WA_MEDIA_MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
  const WA_SAFE_MEDIA_MIME_RE = /^(image\/(jpeg|jpg|png|gif|webp)|audio\/(ogg|mpeg|mp3|mp4|wav|aac|webm|x-m4a)|video\/(mp4|webm|quicktime|3gpp|x-matroska|x-msvideo|hevc)|application\/(pdf|zip|x-zip-compressed|msword|vnd\.openxmlformats-officedocument\.[a-z0-9.\-]+|vnd\.ms-excel|vnd\.ms-powerpoint)|text\/(plain|csv))$/i;
  const WA_FORBIDDEN_EXT_RE = /\.(exe|bat|cmd|sh|bash|ps1|js|mjs|cjs|html|htm|svg|php|jsp|dll|msi|scr)$/i;

  function checkAndRecordUserRateLimit(userId: string, nowMs: number): { ok: boolean; remaining: number } {
    const recentList = (userSendTimestamps.get(userId) || []).filter((ts) => nowMs - ts < WA_RATE_WINDOW_MS);
    if (recentList.length >= WA_RATE_MAX_PER_MIN) {
      userSendTimestamps.set(userId, recentList);
      return { ok: false, remaining: 0 };
    }
    recentList.push(nowMs);
    userSendTimestamps.set(userId, recentList);
    // R2-09: 定期淘汰过期用户桶防长期内存泄漏
    if (userSendTimestamps.size > 500) {
      for (const [uid, arr] of userSendTimestamps.entries()) {
        const alive = arr.filter((ts) => nowMs - ts < WA_RATE_WINDOW_MS);
        if (!alive.length) userSendTimestamps.delete(uid);
        else userSendTimestamps.set(uid, alive);
      }
    }
    return { ok: true, remaining: WA_RATE_MAX_PER_MIN - recentList.length };
  }

  interface QueuedOutboxItem {
    msgId: string;
    customerId: string;
    targetPhone: string;
    content: string;
    clientId: string;
    userId: string;
    createdAt: number;
    attempts: number;
    nextRetryAt: number;
  }
  const pendingOutbox: QueuedOutboxItem[] = [];
  // 待发队列以前只在内存里：后端一重启，排队的消息就丢了，但库里还标着 queued，
  // 界面一直显示小时钟，业务员以为「等会儿会发」，实际永远不会发。现在落盘，重启后接着发。
  const WA_OUTBOX_KEY = "wa.outbox.pending";
  const WA_OUTBOX_STALE_MS = 24 * 60 * 60 * 1000;
  let outboxSaveTimer: ReturnType<typeof setTimeout> | null = null;
  function savePendingOutboxSoon() {
    if (outboxSaveTimer) return;
    outboxSaveTimer = setTimeout(() => {
      outboxSaveTimer = null;
      void writeJsonSetting(WA_OUTBOX_KEY, pendingOutbox.slice(-WA_MAX_OUTBOX_ITEMS)).catch(() => {});
    }, 500);
    outboxSaveTimer.unref?.();
  }
  /** 启动后恢复队列，并把「库里是 queued 但队列里已经没有」的孤儿消息如实标成 failed（可在界面上点重发） */
  async function restorePendingOutbox() {
    const saved = await readJsonSetting<QueuedOutboxItem[]>(WA_OUTBOX_KEY, []).catch(() => [] as QueuedOutboxItem[]);
    const store = getStore();
    const now = Date.now();
    let mutated = false;
    for (const item of Array.isArray(saved) ? saved : []) {
      if (!item?.msgId || pendingOutbox.some((x) => x.msgId === item.msgId)) continue;
      const m = store.whatsappMessages.find((x) => x.id === item.msgId);
      if (!m || m.status !== "queued") continue;
      // 隔了一天才补发会很奇怪（客户早就换话题了），这种交给业务员决定要不要重发
      if (now - item.createdAt > WA_OUTBOX_STALE_MS) { m.status = "failed"; mutated = true; continue; }
      pendingOutbox.push({ ...item, attempts: 0, nextRetryAt: now });
    }
    for (const m of store.whatsappMessages) {
      if (m.direction === "outbound" && m.status === "queued" && !pendingOutbox.some((x) => x.msgId === m.id)) {
        m.status = "failed";
        mutated = true;
      }
    }
    if (mutated) await store.persist();
    savePendingOutboxSoon();
    if (pendingOutbox.length) console.log(`[whatsapp] 恢复待发队列 ${pendingOutbox.length} 条，连接后自动发出`);
  }
  setTimeout(() => { void restorePendingOutbox().catch((err) => console.warn("[whatsapp] 恢复待发队列失败:", err instanceof Error ? err.message : err)); }, 15_000).unref?.();

  async function flushOutboxForClient(clientId: string): Promise<number> {
    if (!clientId || whatsappWebManager.getClientStatus(clientId) !== "connected") return 0;
    // R2-01: 并发重入锁，彻底杜绝多标签页/2s 轮询重叠触发双发
    if (flushingClients.has(clientId)) return 0;
    const nowMs = Date.now();
    const targets = pendingOutbox.filter((item) => item.clientId === clientId && item.nextRetryAt <= nowMs);
    if (!targets.length) return 0;
    flushingClients.add(clientId);
    const store = getStore();
    let flushed = 0;
    let mutated = false;
    try {
      for (const item of targets) {
        item.attempts += 1;
        let ok = false;
        let realId = "";
        try {
          const sent = await whatsappWebManager.sendMessage(clientId, item.targetPhone, item.content);
          ok = sent.ok;
          realId = sent.waMessageId;
        } catch {
          ok = false;
        }
        const m = store.whatsappMessages.find((x) => x.id === item.msgId);
        if (ok) {
          flushed += 1;
          mutated = true;
          if (m) {
            m.status = "sent";
            // 补回真实 waMessageId：排队时只有本地 id，回执要靠真实 id 才匹配得上
            if (realId) m.waMessageId = realId;
          }
          const idx = pendingOutbox.indexOf(item);
          if (idx >= 0) pendingOutbox.splice(idx, 1);
        } else if (item.attempts >= WA_MAX_OUTBOX_ATTEMPTS) {
          // R2-04: 达到最大重试上限即转 failed 并移出队列，防止无限重试风暴触发封号
          mutated = true;
          if (m) m.status = "failed";
          const idx = pendingOutbox.indexOf(item);
          if (idx >= 0) pendingOutbox.splice(idx, 1);
        } else {
          item.nextRetryAt = Date.now() + item.attempts * 15_000;
        }
      }
      if (mutated) await store.persist();
    } finally {
      flushingClients.delete(clientId);
      savePendingOutboxSoon();
    }
    return flushed;
  }

  app.post("/api/whatsapp/gg/outbox/flush", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const flushed = wa.clientId ? await flushOutboxForClient(wa.clientId) : 0;
    const remaining = pendingOutbox.filter((x) => x.userId === user.id).length;
    res.json({ ok: true, flushed, remaining });
  }));

  app.post("/api/whatsapp/gg/threads/:customerId/read", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const customer = store.customers.find((c) => c.id === req.params.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    let changed = false;
    const binding = store.whatsappBindings.find((b) => b.customerId === customer.id);
    if (binding && Number(binding.unreadCount || 0) > 0) {
      binding.unreadCount = 0;
      changed = true;
    }
    if (binding) {
      // 记下 CRM 的已读时间：同步时手机端旧快照的未读数不会再把它改回未读
      // 内存里立即生效；只有真的清了未读才整库保存，避免每次点开都写库
      (binding as { lastReadAt?: string }).lastReadAt = new Date().toISOString();
    }
    // 同步到手机：在 WhatsApp 上把这个会话标为已读（只发已读回执，不发消息）
    let seenSynced = false;
    try {
      const wa = await loadWaBinding(user.id, user.name, user.teamId);
      const target = customer.whatsapp || customer.phone || "";
      if (wa.mode === "web-scan" && wa.clientId && target && whatsappWebManager.getClientStatus(wa.clientId) === "connected") {
        seenSynced = await whatsappWebManager.markChatSeen(wa.clientId, target);
      }
    } catch { /* 离线时下一轮同步会补发 */ }
    for (const m of store.whatsappMessages) {
      if (m.customerId === customer.id && m.direction === "inbound" && m.status === "received") {
        m.status = "read";
        changed = true;
      }
    }
    if (changed) await store.persist();
    res.json({ ok: true, unreadCount: 0, seenSynced });
  }));

  app.post("/api/whatsapp/gg/send", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      customerId: z.string().trim().min(1),
      content: z.string().min(1).max(4000),
      autoTranslate: z.boolean().optional(),
      targetLang: z.string().trim().min(2).max(16).optional(),
      bypassGuard: z.boolean().optional(),
      quotedMessageId: z.string().trim().max(240).optional().default(""),
      quotedSender: z.string().trim().max(120).optional().default(""),
      quotedText: z.string().trim().max(500).optional().default("")
    }).parse(req.body || {});
    // R2-06: 剔除零宽字符/BOM，拦截空白幽灵气泡
    const cleanContent = body.content.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (!cleanContent) {
      res.status(400).json({ ok: false, errorCode: "EMPTY_CONTENT_GUARD", message: "消息内容不能为空或仅包含不可见空白字符" });
      return;
    }
    const user = req.user!;
    const nowMs = Date.now();

    // 1. D02 幂等防重复连点保护（15s 内相同客户+相同正文拦截）
    const dedupKey = `${user.id}:${body.customerId}:${cleanContent}`;
    if (!body.bypassGuard) {
      const lastAt = recentSendDedup.get(dedupKey) || 0;
      if (nowMs - lastAt < WA_DEDUP_WINDOW_MS) {
        res.status(429).json({
          ok: false,
          errorCode: "DUPLICATE_SEND_GUARD",
          message: "15 秒内请勿重复发送相同内容（已拦截防误发）"
        });
        return;
      }
      // 2. D02 滑动窗口防封号频控（单账号每分钟上限 15 条）
      if (!checkAndRecordUserRateLimit(user.id, nowMs).ok) {
        res.status(429).json({
          ok: false,
          errorCode: "RATE_LIMIT_GUARD",
          message: `已触发防封号频控保护（每分钟最多 ${WA_RATE_MAX_PER_MIN} 条），请稍候几秒再发`
        });
        return;
      }
      recentSendDedup.set(dedupKey, nowMs);
      if (recentSendDedup.size > 500) {
        for (const [k, v] of recentSendDedup.entries()) {
          if (nowMs - v > WA_DEDUP_WINDOW_MS) recentSendDedup.delete(k);
        }
      }
    }

    const store = getStore();
    const customer = store.customers.find((c) => c.id === body.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }

    const tCfg = await loadWaTranslateSettings(user.id);
    const shouldAutoTranslate = body.autoTranslate ?? tCfg.autoTranslateOutbound;
    let outboundText = cleanContent;
    let contentTranslated = "";
    let translatedEngine = "none";

    const tStart = Date.now();
    let tTranslateMs = 0;
    if (shouldAutoTranslate && isMostlyChinese(cleanContent)) {
      const reqLang = body.targetLang || tCfg.outboundTargetLang || "auto";
      let resolvedLang = reqLang === "auto" ? inferTargetLangByCountry(customer.country || "") : reqLang;
      if (reqLang === "auto" && /^zh/i.test(resolvedLang)) resolvedLang = "en";
      const tTr = Date.now();
      const tr = await translateWhatsappText(user, cleanContent, resolvedLang);
      tTranslateMs = Date.now() - tTr;
      if (tr.translated) {
        outboundText = tr.translated;
        contentTranslated = `原文：${cleanContent}`;
        translatedEngine = tr.engine;
      }
    }

    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const targetPhone = customer.whatsapp || customer.phone || "";
    let delivered = false;
    let queued = false;
    let deliveryMode = "manual";
    let sentWaMessageId = "";

    if (wa.mode === "web-scan" && wa.clientId && targetPhone) {
      const liveSt = whatsappWebManager.getClientStatus(wa.clientId);
      if (liveSt === "connected") {
        whatsappWebManager.touchActivity(wa.clientId);
        const tWa = Date.now();
        const sent = await whatsappWebManager.sendMessage(
          wa.clientId,
          targetPhone,
          outboundText,
          body.quotedMessageId ? { quotedMessageId: body.quotedMessageId } : undefined
        );
        // 发送耗时拆开记：翻译 / 交给 WhatsApp / 总计，慢在哪一段一眼能看出来
        console.log(`[whatsapp] 发送耗时 总 ${Date.now() - tStart}ms（翻译 ${tTranslateMs}ms · WhatsApp ${Date.now() - tWa}ms）${sent.ok ? "" : " 失败"}`);
        delivered = sent.ok;
        sentWaMessageId = sent.waMessageId;
        deliveryMode = "web-scan";
      } else {
        // 断线时明确标记 queued 并进入待发队列，同时立刻在后台接回连接，连上后自动发出
        queued = true;
        deliveryMode = "queued";
        void ensureWaConnected(user, wa.clientId, wa.proxyUrl || "");
      }
    } else if (wa.mode === "twilio" && twilioManager.isInitialized() && targetPhone) {
      delivered = await twilioManager.sendMessage(wa.phoneNumber || "", targetPhone, outboundText);
      deliveryMode = "twilio";
    }

    // WhatsApp 在线但没发出去（页面没响应等）：以前记成 recorded、界面显示单灰勾「已发送」，
    // 业务员以为发了其实没发。现在直接返回失败、不入库，前端气泡标红可重试；同时放开防重复，重试不会被拦
    if (deliveryMode === "web-scan" && !delivered) {
      recentSendDedup.delete(dedupKey);
      res.status(502).json({ ok: false, errorCode: "WA_SEND_FAILED", message: "WhatsApp 没有发出去（页面无响应），请点重试" });
      return;
    }
    const msgStatus = delivered ? "sent" : queued ? "queued" : "recorded";
    const storedContent = body.quotedText
      ? `> ${body.quotedSender || "引用"}: ${body.quotedText.replace(/\s+/g, " ").slice(0, 140)}\n${outboundText}`
      : outboundText;
    const msg = {
      id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      customerId: customer.id,
      direction: "outbound" as const,
      content: storedContent,
      contentTranslated,
      mediaUrl: "",
      status: msgStatus,
      waMessageId: sentWaMessageId || `gg_out_${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    if (queued && wa.clientId) {
      if (pendingOutbox.length >= WA_MAX_OUTBOX_ITEMS) pendingOutbox.shift();
      pendingOutbox.push({
        msgId: msg.id,
        customerId: customer.id,
        targetPhone,
        content: outboundText,
        clientId: wa.clientId,
        userId: user.id,
        createdAt: nowMs,
        attempts: 0,
        nextRetryAt: nowMs
      });
      savePendingOutboxSoon();
    }
    pushOrMergeOutboundMessage(store, msg);
    store.customerActivities.unshift({
      id: `ca_wa_${Date.now()}`,
      customerId: customer.id,
      type: "whatsapp",
      content: `[WhatsApp ${delivered ? "已发送" : queued ? "待唤醒发出" : "已记录"}] ${outboundText}${contentTranslated ? ` (${contentTranslated})` : ""}`,
      operatorId: user.id,
      nextReminder: customer.nextReminder || "",
      createdAt: currentMinuteText()
    });
    await store.persist();
    res.json({ ok: true, message: msg, delivery: { mode: deliveryMode, delivered, queued }, translatedEngine });
  }));

  /** 重发一条没发出去的文字消息（failed / 孤儿 queued / recorded）：原消息原地更新，不新增一条 */
  app.post("/api/whatsapp/gg/messages/:messageId/resend", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const m = store.whatsappMessages.find((x) => x.id === req.params.messageId);
    const customer = m ? store.customers.find((c) => c.id === m.customerId && canSeeOwner(user, c.ownerId, c.teamId)) : undefined;
    if (!m || !customer || m.direction !== "outbound") {
      res.status(404).json({ message: "消息不存在或无权访问" });
      return;
    }
    if (!["failed", "queued", "recorded"].includes(m.status)) {
      res.status(409).json({ message: "这条消息已经发出去了，不用重发" });
      return;
    }
    if (pendingOutbox.some((x) => x.msgId === m.id)) {
      res.status(409).json({ message: "这条消息已在待发队列里，WhatsApp 连上后会自动发出" });
      return;
    }
    if (m.mediaUrl) {
      res.status(400).json({ message: "附件请重新选择文件发送" });
      return;
    }
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const targetPhone = customer.whatsapp || customer.phone || "";
    if (wa.mode !== "web-scan" || !wa.clientId || !targetPhone) {
      res.status(400).json({ message: "当前没有绑定 WhatsApp 或客户没有号码，无法重发" });
      return;
    }
    if (whatsappWebManager.getClientStatus(wa.clientId) !== "connected") {
      res.status(503).json({ message: "WhatsApp 正在休眠或重连，稍后再点重发" });
      return;
    }
    // 存的正文可能带引用前缀「> 某某: …」，重发只发正文
    const text = String(m.content || "").replace(/^> [^\n]*\n/, "").trim();
    if (!text) {
      res.status(400).json({ message: "消息内容为空，无法重发" });
      return;
    }
    whatsappWebManager.touchActivity(wa.clientId);
    const sent = await whatsappWebManager.sendMessage(wa.clientId, targetPhone, text);
    if (!sent.ok) {
      res.status(502).json({ ok: false, errorCode: "WA_SEND_FAILED", message: "WhatsApp 仍然没有发出去，请稍后再试" });
      return;
    }
    m.status = "sent";
    if (sent.waMessageId) m.waMessageId = sent.waMessageId;
    // 重发成功按实际发出时间排到最后，和手机上看到的顺序一致
    m.createdAt = new Date().toISOString();
    await store.persist();
    res.json({ ok: true, message: m });
  }));

  app.post("/api/whatsapp/gg/send-media", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      customerId: z.string().trim().min(1),
      fileName: z.string().trim().min(1).max(255),
      mimetype: z.string().trim().min(1).max(160),
      // base64 膨胀 4/3：30MB 原片约 40MB 字符。这里留 15% 余量（46M 字符 ≈ 34.5MB 原片），
      // 让「刚超 30MB」的请求能走到下面的业务校验，回一句人话，而不是 zod 的「参数格式错误」。
      base64Data: z.string().min(1).max(46_000_000),
      caption: z.string().trim().max(2000).optional().default("")
    }).parse(req.body || {});

    const user = req.user!;
    const nowMs = Date.now();
    // R2-02: 危险文件/MIME 白名单拦截（阻断 .exe/.html/.svg/.js 等高危载荷）
    let cleanMime = body.mimetype.split(";")[0].trim().toLowerCase();
    // 浏览器给不出类型时（iPhone 的 .mov、安卓的 .3gp/.mkv 常见）按扩展名补一个，
    // 别在入口就把手机拍的视频挡回去——这是「视频发不了」最常见的假故障。
    if (!cleanMime || cleanMime === "application/octet-stream" || cleanMime === "binary/octet-stream") {
      const ext = (body.fileName.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
      const byExt: Record<string, string> = {
        mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", "3gp": "video/3gpp",
        mkv: "video/x-matroska", webm: "video/webm", avi: "video/x-msvideo",
        jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
        ogg: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
        pdf: "application/pdf", zip: "application/zip", csv: "text/csv", txt: "text/plain"
      };
      cleanMime = byExt[ext] || cleanMime;
    }
    if (WA_FORBIDDEN_EXT_RE.test(body.fileName) || !WA_SAFE_MEDIA_MIME_RE.test(cleanMime)) {
      res.status(400).json({
        ok: false,
        errorCode: "UNSAFE_MEDIA_TYPE",
        message: `不支持发送此类型附件（${body.fileName} / ${cleanMime}），仅允许图片、音频、视频、PDF 及常见办公文档`
      });
      return;
    }
    // R2-02: 接入同账号频控保护
    if (!checkAndRecordUserRateLimit(user.id, nowMs).ok) {
      res.status(429).json({
        ok: false,
        errorCode: "RATE_LIMIT_GUARD",
        message: `已触发防封号频控保护（每分钟最多 ${WA_RATE_MAX_PER_MIN} 条），请稍候几秒再发附件`
      });
      return;
    }

    const store = getStore();
    const customer = store.customers.find((c) => c.id === body.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }

    const cleanBase64 = body.base64Data.includes(",") ? body.base64Data.split(",").pop() || "" : body.base64Data;
    const buffer = Buffer.from(cleanBase64, "base64");
    const isVideoUpload = cleanMime.startsWith("video/");
    if (buffer.length > WA_MEDIA_MAX_UPLOAD_BYTES) {
      res.status(413).json({
        ok: false,
        errorCode: "MEDIA_TOO_LARGE",
        message: `${isVideoUpload ? "视频" : "附件"} ${(buffer.length / 1024 / 1024).toFixed(1)}MB 超过 30MB 上传上限，请压缩后再发`
      });
      return;
    }
    const saved = saveWaMediaBuffer(buffer, cleanMime, body.fileName);

    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    const targetPhone = customer.whatsapp || customer.phone || "";
    let delivered = false;
    let deliveryMode = "manual";
    let sentMediaWaId = "";

    if (wa.mode === "web-scan" && wa.clientId && targetPhone) {
      if (whatsappWebManager.getClientStatus(wa.clientId) === "connected") {
        whatsappWebManager.touchActivity(wa.clientId);
        const sent = await whatsappWebManager.sendMediaMessage(wa.clientId, targetPhone, {
          base64Data: cleanBase64,
          mimetype: cleanMime,
          fileName: body.fileName,
          caption: body.caption || undefined
        });
        delivered = sent.ok;
        sentMediaWaId = sent.waMessageId;
        deliveryMode = "web-scan";
      } else {
        deliveryMode = "offline";
      }
    }

    const kindLabel = cleanMime.startsWith("image/")
      ? "图片"
      : cleanMime.startsWith("audio/")
        ? "语音"
        : cleanMime.startsWith("video/")
          ? "视频"
          : "文件";
    const displayContent = body.caption
      ? `[${kindLabel}] ${body.fileName}\n${body.caption}`
      : `[${kindLabel}] ${body.fileName}`;

    // 附件没发出去同样直接报错，不再记一条「已记录」假装成功；前端气泡标红，点重试即可
    if (deliveryMode === "web-scan" && !delivered) {
      res.status(502).json({ ok: false, errorCode: "WA_SEND_FAILED", message: "WhatsApp 没有发出去（页面无响应），请点重试" });
      return;
    }
    if (deliveryMode === "offline") {
      res.status(503).json({ ok: false, errorCode: "WA_OFFLINE", message: "WhatsApp 正在休眠或重连，附件没有发出，稍后点重试" });
      return;
    }
    const msgStatus = delivered ? "sent" : "recorded";
    const msg = {
      id: `wam_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      customerId: customer.id,
      direction: "outbound" as const,
      content: displayContent,
      contentTranslated: "",
      mediaUrl: saved.mediaUrl,
      status: msgStatus,
      waMessageId: sentMediaWaId || `gg_media_${Date.now()}`,
      createdAt: new Date().toISOString()
    };
    pushOrMergeOutboundMessage(store, msg);
    store.customerActivities.unshift({
      id: `ca_wa_${Date.now()}`,
      customerId: customer.id,
      type: "whatsapp",
      content: `[WhatsApp ${kindLabel}${delivered ? "已发送" : deliveryMode === "offline" ? "未发送(已休眠)" : "已记录"}] ${body.fileName}`,
      operatorId: user.id,
      nextReminder: customer.nextReminder || "",
      createdAt: currentMinuteText()
    });
    await store.persist();
    res.json({ ok: true, message: msg, media: saved, delivery: { mode: deliveryMode, delivered } });
  }));

  app.post("/api/whatsapp/gg/disconnect", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    if (wa.clientId) {
      await whatsappWebManager.disconnectClient(wa.clientId).catch(() => {});
      attachedClients.delete(wa.clientId);
      flushingClients.delete(wa.clientId);
    }
    // R2-05: 断开绑定时清空该用户残留 Outbox、防重发与推荐缓存
    for (let i = pendingOutbox.length - 1; i >= 0; i--) {
      if (pendingOutbox[i].userId === user.id) pendingOutbox.splice(i, 1);
    }
    savePendingOutboxSoon();
    userSendTimestamps.delete(user.id);
    for (const k of recentSendDedup.keys()) {
      if (k.startsWith(`${user.id}:`)) recentSendDedup.delete(k);
    }
    for (const k of suggestReplyCache.keys()) {
      if (k.startsWith(`${user.id}:`)) suggestReplyCache.delete(k);
    }
    await saveWaBinding(user.id, {
      mode: "unbound",
      status: "unbound",
      ownerUserId: user.id,
      ownerUserName: user.name,
      phoneNumber: "",
      clientId: "",
      teamId: user.teamId,
      proxyUrl: "",
      twilioSid: "",
      twilioAuthToken: "",
      updatedAt: new Date().toISOString()
    });
    res.json({ ok: true, status: "unbound" });
  }));

  app.put("/api/whatsapp/gg/config", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const body = z.object({
      mode: z.enum(["unbound", "web-scan", "twilio"]),
      status: z.enum(["unbound", "qr-pending", "connected"]).default("unbound"),
      phoneNumber: z.string().trim().optional().default(""),
      proxyUrl: z.string().trim().optional().default(""),
      twilioSid: z.string().trim().optional().default(""),
      twilioAuthToken: z.string().trim().optional().default("")
    }).parse(req.body || {});
    const proxyCheck = validateProxyUrl(body.proxyUrl);
    if (!proxyCheck.ok) {
      res.status(400).json({ ok: false, errorCode: "INVALID_PROXY_URL", message: proxyCheck.message });
      return;
    }
    const prev = await loadWaBinding(user.id, user.name, user.teamId);
    const tok = body.twilioAuthToken || prev.twilioAuthToken;
    if (body.mode === "twilio" && body.twilioSid && tok) {
      twilioManager.initialize(body.twilioSid, tok, "");
    }
    const next: GgWaBinding = {
      ...prev,
      mode: body.mode,
      status: body.status,
      phoneNumber: body.phoneNumber,
      proxyUrl: proxyCheck.value,
      twilioSid: body.twilioSid,
      twilioAuthToken: tok,
      updatedAt: new Date().toISOString()
    };
    await saveWaBinding(user.id, next);
    res.json({ mode: next.mode, status: next.status, phoneNumber: next.phoneNumber, hasTwilioToken: Boolean(tok), updatedAt: next.updatedAt });
  }));

  // ── 翻译插件同款：跟进自动同步 & 生成新客户/线索 ──────────────────────────────
  app.get("/api/whatsapp/gg/followup-settings", requireAuth, asyncRoute(async (req, res) => {
    const settings = await loadWaFollowupSettings(req.user!.id);
    res.json({ settings });
  }));

  app.put("/api/whatsapp/gg/followup-settings", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      autoSyncFollowup: z.boolean().optional(),
      createNewCustomerMode: z.enum(["lead", "customer"]).optional()
    }).parse(req.body || {});
    const cur = await loadWaFollowupSettings(req.user!.id);
    const next: WaFollowupSettings = {
      autoSyncFollowup: body.autoSyncFollowup ?? cur.autoSyncFollowup,
      createNewCustomerMode: body.createNewCustomerMode ?? cur.createNewCustomerMode
    };
    await saveWaFollowupSettings(req.user!.id, next);
    res.json({ ok: true, settings: next });
  }));

  app.post("/api/whatsapp/gg/followup-sync", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      customerId: z.string().trim().optional().default(""),
      append: z.boolean().optional().default(true)
    }).parse(req.body || {});
    const user = req.user!;
    const store = getStore();
    const runDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());

    const targetCustomers = body.customerId
      ? store.customers.filter((c) => c.id === body.customerId && canSeeOwner(user, c.ownerId, c.teamId))
      : store.customers.filter((c) => canSeeOwner(user, c.ownerId, c.teamId) && Boolean(c.whatsapp || c.phone));

    const conversations = targetCustomers
      .map((c) => {
        const msgs = store.whatsappMessages
          .filter((m) => m.customerId === c.id && (m.content || "").trim())
          .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""))
          .slice(-40);
        const contactPhone = (c.whatsapp || c.phone || "").trim();
        if (!msgs.length || !contactPhone) return null;
        return {
          conversationId: c.id,
          contactName: c.contact || c.company || contactPhone,
          contactPhone,
          append: body.append,
          messages: msgs.map((m) => ({
            direction: m.direction === "outbound" ? ("outbound" as const) : ("inbound" as const),
            body: m.content || "",
            occurredAt: m.createdAt || new Date().toISOString()
          }))
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .slice(0, 30);

    if (!conversations.length) {
      res.json({ ok: true, syncedCount: 0, outcomes: [], message: "当前没有可汇总的 WhatsApp 对话记录" });
      return;
    }

    const result = await runWhatsappFollowupSync(user, {
      runId: `gg_sync_${Date.now()}`,
      runDate,
      timezone: "Asia/Shanghai",
      conversations
    }, {
      customersOf: (u) => ownedCustomersFor(u, "mine").map((customer) => ({
        id: customer.id,
        whatsapp: customer.whatsapp || "",
        whatsappPhone: customer.whatsapp || store.whatsappBindings.find((b) => b.customerId === customer.id)?.phoneNumber || ""
      })),
      leadsOf: (u) => store.leads.filter((lead) => lead.ownerId === u.id).map((lead) => ({
        id: lead.id,
        phone: lead.phone || "",
        whatsapp: "",
        externalId: lead.externalId || "",
        convertedCustomerId: lead.convertedCustomerId || "",
        ownerId: lead.ownerId
      })),
      aiConfig: (u) => getAiConfig(u),
      createLead: (u, input) => createLeadFromSource(u, input as Parameters<typeof createLeadFromSource>[1])
    });

    const writtenCustomers = result.outcomes.filter((o) => o.kind === "customer" && o.status === "written").length;
    const writtenLeads = result.outcomes.filter((o) => o.kind === "lead" && (o.status === "written" || o.appended)).length;
    const conflicts = result.outcomes.filter((o) => o.kind === "skipped").length;

    res.json({
      ok: true,
      runDate,
      writtenCustomers,
      writtenLeads,
      conflicts,
      refineQueued: result.refineQueued,
      curationReason: result.curationReason,
      outcomes: result.outcomes
    });
  }));

  app.post("/api/whatsapp/gg/customers/:customerId/promote-or-create", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      action: z.enum(["update-customer", "create-new-customer", "create-lead"]).default("update-customer"),
      company: z.string().trim().min(1).max(160),
      contact: z.string().trim().max(120).optional().default(""),
      country: z.string().trim().max(80).optional().default("海外"),
      email: z.string().trim().max(160).optional().default(""),
      grade: z.enum(["A", "B", "C"]).optional().default("B"),
      stage: z.string().trim().max(40).optional().default("已联系"),
      nextReminder: z.string().trim().max(240).optional().default("")
    }).parse(req.body || {});
    const user = req.user!;
    const store = getStore();
    const existing = store.customers.find((c) => c.id === req.params.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!existing) {
      res.status(404).json({ message: "会话对应客户不存在或无权访问" });
      return;
    }

    if (body.action === "create-lead") {
      const created = createLeadFromSource(user, {
        company: body.company,
        contact: body.contact || existing.contact || body.company,
        country: body.country || existing.country || "海外",
        email: body.email || existing.email || "",
        phone: existing.whatsapp || existing.phone || "",
        wechat: "",
        stage: "新线索",
        source: "WhatsApp 即刻沟通",
        sourceType: "outbound",
        sourceChannel: "whatsapp",
        sourceCampaign: "",
        sourceUrl: "",
        externalId: `whatsapp:${(existing.whatsapp || existing.phone || existing.id).replace(/\s+/g, "")}`,
        intent: body.grade === "A" ? "高" : body.grade === "B" ? "中" : "低",
        estimatedAmount: 0,
        nextFollowAt: body.nextReminder || "明天 10:00",
        inquiryContent: body.nextReminder || "由 WhatsApp 即刻沟通一键生成线索",
        remark: body.nextReminder || "由 WhatsApp 即刻沟通一键生成线索"
      } as Parameters<typeof createLeadFromSource>[1]);
      await store.persist();
      res.json({ ok: true, kind: "lead", duplicate: Boolean(created.duplicate), lead: created.lead });
      return;
    }

    if (body.action === "create-new-customer") {
      const createdCustomer = {
        id: `c_wa_new_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        company: body.company,
        contact: body.contact || existing.contact || body.company,
        country: body.country || existing.country || "海外",
        whatsapp: existing.whatsapp || existing.phone || "",
        phone: existing.phone || existing.whatsapp || "",
        email: body.email || "",
        source: "WhatsApp",
        grade: body.grade,
        stage: body.stage || "已联系",
        health: 82,
        amount: 0,
        nextReminder: body.nextReminder || "跟进 WhatsApp 建档新客户",
        wecomBound: false,
        billingName: body.company,
        billingAddress: "",
        documentContact: body.contact || body.company,
        defaultPortDischarge: "",
        defaultIncoterm: "FOB",
        defaultPaymentTerm: "",
        ownerId: user.id,
        teamId: user.teamId
      };
      store.customers.unshift(createdCustomer);
      store.customerActivities.unshift({
        id: `ca_wa_new_${Date.now()}`,
        customerId: createdCustomer.id,
        type: "whatsapp",
        content: `[WhatsApp 生成新客户] 由 WhatsApp 会话（${createdCustomer.whatsapp || "未留号码"}）建档为正式客户`,
        operatorId: user.id,
        nextReminder: createdCustomer.nextReminder,
        createdAt: currentMinuteText()
      });
      await store.persist();
      res.json({ ok: true, kind: "customer", created: true, customer: createdCustomer });
      return;
    }

    // update-customer: 完善并转正当前 WhatsApp 同步客户
    existing.company = body.company;
    if (body.contact) existing.contact = body.contact;
    if (body.country) existing.country = body.country;
    if (body.email) existing.email = body.email;
    existing.grade = body.grade;
    if (body.stage) existing.stage = body.stage;
    if (body.nextReminder) existing.nextReminder = body.nextReminder;
    existing.billingName = body.company;
    existing.documentContact = body.contact || existing.contact;
    store.customerActivities.unshift({
      id: `ca_wa_upd_${Date.now()}`,
      customerId: existing.id,
      type: "whatsapp",
      content: `[WhatsApp 客户建档完善] 公司：${existing.company} · 国家：${existing.country} · 等级：${existing.grade}`,
      operatorId: user.id,
      nextReminder: existing.nextReminder || "",
      createdAt: currentMinuteText()
    });
    await store.persist();
    res.json({ ok: true, kind: "customer", created: false, customer: existing });
  }));

  // ── 极速 AI 推荐回复 + 毫秒级知识库关联引擎（首屏 <15ms 秒出 + AI 精修 LRU 缓存） ──
  const suggestReplyCache = new Map<string, { at: number; payload: Record<string, unknown> }>();
  const SUGGEST_CACHE_TTL_MS = 10 * 60 * 1000;

  function scoreKnowledgeAsset(asset: Record<string, any>, queryLower: string, tokens: string[]) {
    const hay = [
      asset.title,
      asset.productModel,
      asset.description,
      asset.productAdvantages,
      asset.mediaDescription,
      asset.salesUsageGuide,
      asset.summary,
      asset.category,
      Array.isArray(asset.tags) ? asset.tags.join(" ") : ""
    ].filter(Boolean).join(" ").toLowerCase();
    if (!hay) return 0;
    let score = 0;

    // 1. 精确型号匹配加权（单型号专属手册权重最高，避免总览/多型号手册抢占精确型号首位）
    const modelStr = String(asset.productModel || "").toLowerCase();
    const modelList = modelStr.split(/[/,，\s]+/).map((m) => m.trim()).filter((m) => m.length >= 3);
    const uniqueModelRoots = new Set(modelList.map((m) => m.replace(/-[a-z0-9]+$/i, "")));
    const isDedicatedModel = uniqueModelRoots.size <= 2 && modelList.length <= 2 && !/选型|标定|安装/.test(String(asset.title || ""));
    for (const m of modelList) {
      if (queryLower.includes(m)) {
        if (m === "ud66") {
          score += 36;
        } else if (isDedicatedModel) {
          score += 36;
        } else {
          score += 12;
        }
      }
    }

    // 2. 常规词元匹配
    for (const tk of tokens) {
      if (tk.length >= 2 && hay.includes(tk)) score += tk.length >= 4 ? 4 : 2;
    }

    // 3. 长陆分析仪器专属工况与应用场景多语种同义词加权（中/英/西/德/俄/法/阿全覆盖，修复 D27 小语种盲选召回）
    const isBenchtopQuery = /benchtop|lab\b|at-line|protein|fat\b|starch|constituent|multi-component|spectro|za1000|im1000|台式|实验室|蛋白|脂肪|淀粉|成分分析|光谱|лаборатор|протеин|laboratorio|labor\b|مختبر/.test(queryLower);
    if (/calibrat|scraper|install|curve|2-point|4-point|10-point|linear|标定|校准|刮板|安装|定标|曲线|calibración|kalibrierung|étalonnage|калибровк/.test(queryLower) && !isBenchtopQuery) {
      if (/标定|安装实操|scraper|2-point|10-point/.test(hay)) score += 32;
    }
    if (/coat|gsm|film|thick|adhesive|label|glue|涂布|涂层|克重|测厚|薄膜|不干胶|控胶|recubrimiento|espesor|beschichtung|schichtdicke|revêtement|épaisseur|покрыти|толщин|طلاء|سماكة/.test(queryLower)) {
      if (/im1500|涂布|测厚|600\s*gsm/.test(hay)) score += 26;
    }
    if (/coal|sinter|tobacco|wood|chip|pellet|sawdust|dark\s*material|nir|infrared|conveyor|煤粉|烧结|烟草|木屑|颗粒|深色|红外水分|carbón|kohle|уголь|угольн|инфракрасн|конвейер|влагомер|charbon/.test(queryLower)) {
      if (/im2000b/.test(modelStr) && isDedicatedModel) score += 20;
    }
    if (/silo|hopper|chute|ceramic|ip67|6\s*bar|0\.1%|radar|capacitive|penetration|multi-point|dusty|steamy|料仓|溜槽|陶瓷|雷达|电容|穿透|高压|一箱多点|0\.1%|staubig|dampfig|keramik|feuchtesensor|радар|керамик|бункер/.test(queryLower)) {
      if (/hv200/.test(modelStr) && isDedicatedModel) score += 26;
    }
    if (/bale|plastic|waste\s*paper|recycl|nut|grain|500\s*cm|10-500|塑料砖|废纸|打包|坚果|粮食|变频微波|balles|plastique|recyclé|тюк|пластик|макулатур|pacas/.test(queryLower)) {
      if (/rf5000/.test(modelStr) && isDedicatedModel) score += 26;
    }
    if (/2-6\s*ghz|\bph\b|conductiv|density|300\s*mm|rf6000|密度|导电|酸碱|对射式微波|densidad|dichte|плотност|микроволн/.test(queryLower)) {
      if (/rf6000/.test(modelStr) && isDedicatedModel) score += 26;
    }
    if (isBenchtopQuery) {
      if (/za1000|im1000/.test(modelStr)) score += 30;
    }
    if (/which\s+model|compare|selection|recommend|portfolio|difference|plc|modbus|siemens|rockwell|dcs|4-20ma|rs485|选型|对比|推荐哪款|区别|plc|modbus/.test(queryLower)) {
      if (/选型对比|portfolio/.test(hay)) score += 22;
      if (/modbus\s*tcp/.test(queryLower) && /modbus\s*tcp/.test(hay)) score += 12;
    }

    // 4. 常见外贸商务意图双语同义词加权
    if (/quote|price|fob|cif|moq|报价|价格|单价|多少钱/.test(queryLower) && /报价|price|quote|模板|fob|选型/.test(hay)) score += 5;
    if (/cert|ce\b|ul\b|rohs|iso|认证|证书/.test(queryLower) && /ce|cert|认证|证书|安全合规/.test(hay)) score += 6;
    if (/drawing|spec|size|param|manual|datasheet|参数|尺寸|图纸|手册|型号/.test(queryLower) && /参数|手册|型号|spec|manual/.test(hay)) score += 4;
    if (/sample|video|test|demo|样品|视频|试机/.test(queryLower) && /视频|样品|优势|video|sample|实操/.test(hay)) score += 4;
    return score;
  }

  function formatCleanEnglishSpecs(snippet: string, maxBullets = 3): string[] {
    const clean = String(snippet || "")
      .replace(/[\u4e00-\u9fa5（）【】《》：；，。！？]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return [];
    const sentences = clean
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 16);
    if (sentences.length >= 2) {
      return sentences.slice(0, maxBullets);
    }
    const base = sentences[0] || clean;
    const colonIdx = base.indexOf(":");
    if (colonIdx > 10 && colonIdx < 80) {
      const rest = base.slice(colonIdx + 1).trim();
      const parts = rest.split(/,\s+(?=[A-Z0-9±(])|;\s+/).map((p) => p.trim().replace(/\.$/, "")).filter((p) => p.length >= 10);
      if (parts.length >= 2) {
        return parts.slice(0, maxBullets).map((p) => p.endsWith(".") ? p : `${p}.`);
      }
    }
    return [base.length > 340 ? `${base.slice(0, 337).replace(/\s+\S*$/, "")}.` : base];
  }

  // 长陆分析仪器标准 3 点式高颜值英文要点模板（移动端一屏扫完，杜绝 6 行长段）
  const MODEL_STRUCTURED_SPECS: Record<string, string[]> = {
    im2000b: [
      "Range & Accuracy: 0–50% moisture, ±0.2–0.3% accuracy, 1s real-time response.",
      "Non-Contact Optics: Dual-beam zero-drift NIR at 300±50mm, reliable even on dark coal & sinter.",
      "PLC Integration: 4–20mA + RS485 Modbus RTU, air-purge lens with 10,000h+ lamp life."
    ],
    im1500: [
      "Coating & Moisture: 0–600 gsm coating weight & 0–50% moisture simultaneously (±0.2–0.3%).",
      "Optical Core: Dual-beam 4-wavelength 8-ray NIR with TE-cooled InGaAs at 150–200mm.",
      "Native Networking: Built-in Modbus TCP Ethernet + RS485 Modbus RTU for closed-loop coating control."
    ],
    hv200: [
      "Core Accuracy: ±0.1% high-precision radar with 80–160mm penetration depth.",
      "Harsh Environments: Wear-resistant ceramic face, 304 SS IP67, 6 Bar pressure — immune to dust & steam.",
      "Multi-Point Economy: One display unit supports up to 10 probes for silos, hoppers & chutes."
    ],
    rf5000: [
      "Deep Penetration: 1000–5000MHz swept microwave measures surface + core total moisture (0.2–0.5%).",
      "Extra-Wide Span: 10–500cm measurement distance for plastic bales, waste paper, grain & nuts.",
      "Safe & Maintenance-Free: Non-contact, no radioactive source, immune to color, dust & steam."
    ],
    rf6000: [
      "Moisture + Density: 2–6GHz attenuation + phase dual algorithm (0–50%, 0.2–0.5% resolution).",
      "Thick Conveyor Beds: 50–300mm standard (RF6000-B for >300mm), insensitive to pH & conductivity.",
      "Industrial Grade: IP65, zero moving parts, no radioactive source, zero-drift stability."
    ],
    za1000: [
      "Multi-Component NIR: Rapid non-destructive testing of moisture, protein, fat & starch simultaneously.",
      "Lab-Grade Consistency: Built-in wavelength repeatability calibration & dark/reference self-check.",
      "Flexible Modeling: Supports custom calibration models and 10+ point USB batch calibration import."
    ],
    ud66: [
      "Online Composition & Moisture: Part of Longtec's full NIR analyzer portfolio for real-time process QC.",
      "Industrial Output: Standard 4–20mA + RS485 Modbus RTU compatible with Siemens, Rockwell & DCS.",
      "Complete Selection: Also backed by IM2000B (NIR), HV200 (±0.1% radar) & RF5000/RF6000 (microwave)."
    ],
    calibration: [
      "Flexible Calibration: Supports 2-point quick, 4-point standard, and 10-point curve calibration.",
      "Scraper Installation: Mount a wear-resistant scraper 250–700mm before the sensor for uniform inner readings.",
      "Stable Output: Default 16s averaging time (adjustable 1–64s) smooths out material flow fluctuations."
    ]
  };

  function resolveStructuredSpecs(kb?: { productModel?: string; title?: string; snippet?: string }, queryLower = ""): string[] {
    if (!kb) return [];
    const title = String(kb.title || "");
    const pm = String(kb.productModel || "").toLowerCase();
    if (/标定|安装实操/.test(title)) return MODEL_STRUCTURED_SPECS.calibration;
    if (/ud66/.test(queryLower)) return MODEL_STRUCTURED_SPECS.ud66;
    if (/im2000b/.test(pm) && !pm.includes("rf5000")) return MODEL_STRUCTURED_SPECS.im2000b;
    if (/im1500/.test(pm) && !pm.includes("rf5000")) return MODEL_STRUCTURED_SPECS.im1500;
    if (/hv200/.test(pm) && !pm.includes("rf5000")) return MODEL_STRUCTURED_SPECS.hv200;
    if (/rf5000/.test(pm) && !pm.includes("hv200")) return MODEL_STRUCTURED_SPECS.rf5000;
    if (/rf6000/.test(pm) && !pm.includes("hv200")) return MODEL_STRUCTURED_SPECS.rf6000;
    if (/za1000|im1000/.test(pm)) return MODEL_STRUCTURED_SPECS.za1000;
    return formatCleanEnglishSpecs(kb.snippet || "", 3);
  }

  function getModelLabel(kb?: { productModel?: string; title?: string }, queryLower = ""): string {
    if (/ud66/.test(queryLower)) return "Longtec UD66";
    if (!kb) return "Longtec Analyzer";
    const pm = String(kb.productModel || "").trim();
    if (pm && !/[\u4e00-\u9fa5]/.test(pm)) {
      const parts = pm.split(/[/,]/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 4) return "Longtec Online Analyzer Series";
      return `Longtec ${parts.slice(0, 2).join(" / ")}`;
    }
    return "Longtec Online Analyzer";
  }

  function buildInstantReplies(
    customerName: string,
    latestInbound: string,
    kbHits: Array<{ id: string; title: string; productModel?: string; snippet: string; advantages?: string }>
  ) {
    const q = latestInbound.toLowerCase();
    const firstKb = kbHits[0];
    const secondKb = kbHits[1];
    const greetName = customerName && !/^\+?\d/.test(customerName) ? customerName : "there";
    const cjkCount = (latestInbound.match(/[\u4e00-\u9fa5]/g) || []).length;
    const latinCount = (latestInbound.match(/[a-zA-Z]/g) || []).length;
    const preferChinese = cjkCount >= 6 && cjkCount > latinCount * 1.2;

    const modelLabel = getModelLabel(firstKb, q);
    const specBullets = resolveStructuredSpecs(firstKb, q);
    const bulletBlock = specBullets.length > 0
      ? specBullets.map((b) => `• ${b}`).join("\n")
      : "";

    const replies: Array<{ tag: string; text: string; kbTitle?: string }> = [];

    if (preferChinese) {
      const cnTitle = firstKb ? firstKb.title.replace(/技术与销售手册|操作手册/g, "").trim() : "长陆在线分析仪器";
      const advItems = String(firstKb?.advantages || "")
        .split(/[,\n，；;]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 8)
        .slice(0, 3);
      const cnBullets = advItems.length >= 2
        ? advItems.map((s) => `• ${s}`).join("\n")
        : "• 核心能力：在线实时高精度监测，适配工业现场连续稳定运行。\n• 接口兼容：标配 4–20mA 及 RS485 Modbus，可直接对接主流 PLC 与 DCS。";
      replies.push({
        tag: firstKb ? `匹配「${waTagShort((firstKb.productModel || "产品方案").split("/")[0].trim())}」` : "专业选型应答",
        text: `您好 ${greetName}，非常感谢咨询！针对您的工况需求，重点为您推荐 ${cnTitle}：\n\n${cnBullets}\n\n方便告知您的具体物料名称、含水率范围和皮带/料仓尺寸吗？我马上为您发对应选型表与英文规格书。`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
      replies.push({
        tag: "发规格书与测试视频",
        text: `您好 ${greetName}，我先发您 ${modelLabel} 的完整 PDF 技术手册和同行业现场运行视频供评估。\n\n如需进一步验证精度，也支持寄送少量物料到我们实验室免费试测并出具对比报告，您看先发资料给您吗？`,
        ...(secondKb ? { kbTitle: secondKb.title } : firstKb ? { kbTitle: firstKb.title } : {})
      });
      replies.push({
        tag: "报价与交期推进",
        text: `您好 ${greetName}，常规机型均有现货备件，标准交期约 7–15 个工作日，支持 CE/出口包装及远程调试指导。\n\n您确认一下预计采购数量和目的港，我 30 分钟内把正式 FOB/CIF 报价单整理发您！`
      });
      return replies.slice(0, 3);
    }

    const shortTagModel = modelLabel === "Longtec Online Analyzer Series"
      ? "全系选型"
      : waTagShort(modelLabel.replace("Longtec ", "").split("/")[0].trim());

    // 纯正地道英文多段排版（零中文标题泄露，每条要点 1–2 行极易扫读）
    if (/calibrat|scraper|install|curve|标定|校准|刮板|安装/.test(q) && !/za1000|benchtop|lab\b/.test(q)) {
      replies.push({
        tag: "标定与安装实操答复",
        text: `Hi ${greetName},\n\nCalibration and installation for ${modelLabel} are very straightforward:\n\n${bulletBlock}\n\nWould you like me to send our step-by-step English calibration PDF and installation diagram?`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
    } else if (/plc|modbus|4-20ma|rs485|siemens|rockwell|dcs|protocol|output/.test(q)) {
      replies.push({
        tag: "PLC/Modbus 接口答复",
        text: `Hi ${greetName},\n\nYes, ${modelLabel} integrates seamlessly with Siemens, Rockwell, Mitsubishi, and standard DCS/PLC systems:\n\n${bulletBlock}\n\nCould you share your PLC protocol and target material so I can send the wiring & Modbus register guide?`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
    } else if (/which\s+model|compare|selection|recommend|difference|portfolio|选型|对比/.test(q)) {
      replies.push({
        tag: "全系选型对比答复",
        text: `Hi ${greetName},\n\nHere is a quick guide to choosing the right Longtec online analyzer for your line:\n\n• IM2000B (NIR): Non-contact belt surface moisture (0–50%, ±0.2–0.3%, ideal for coal, wood, tobacco).\n• IM1500 (NIR): Non-contact coating weight (0–600 gsm) & film moisture with Modbus TCP.\n• HV200 (Radar): ±0.1% core moisture in dusty/steamy silos (ceramic IP67, 6 Bar).\n• RF5000 / RF6000 (Microwave): Through-beam total moisture for thick beds (50–300mm+) or bales (up to 500cm).\n\nWhat material and thickness are you measuring? I'll pinpoint the best fit and quote right away.`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
    } else if (/\b(quote|quotation|price|pricing|fob|cif|moq)\b|报价|价格/.test(q)) {
      replies.push({
        tag: `精准报价 · ${shortTagModel}`,
        text: `Hi ${greetName},\n\nThanks for your inquiry on ${modelLabel}!\n\n${bulletBlock}\n\nTo prepare our best FOB/CIF quotation right away, could you confirm your required quantity, material type, and destination port?`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
    } else if (/cert|ce\b|ul\b|rohs|iso|认证|证书/.test(q)) {
      replies.push({
        tag: "认证与安全合规答复",
        text: `Hi ${greetName},\n\nYes! ${modelLabel} is CE compliant and completely free of radioactive sources, making it safe and maintenance-free for industrial plants.\n\n${bulletBlock}\n\nI can share our CE certificate and full English datasheet right now—would you like me to send them here?`,
        ...(firstKb ? { kbTitle: firstKb.title } : {})
      });
    } else if (firstKb) {
      replies.push({
        tag: `推荐 ${shortTagModel}`,
        text: `Hi ${greetName},\n\nFor your application, we recommend the ${modelLabel}:\n\n${bulletBlock}\n\nCould you share your material moisture range and conveyor/silo dimensions so we can confirm the exact configuration & FOB quote?`,
        kbTitle: firstKb.title
      });
    } else {
      replies.push({
        tag: "热情响应推进",
        text: `Hi ${greetName},\n\nThanks for reaching out to Longtec! Please share your material type, target moisture/thickness range, and line setup so our engineer can recommend the best analyzer model right away.`
      });
    }

    // 第 2 条：简洁高转化资料与试测推进
    replies.push({
      tag: "发手册与测试视频",
      text: `Hi ${greetName},\n\nI can share the complete English PDF datasheet and a live factory testing video for ${modelLabel} right now.\n\nYou are also welcome to send a small material sample for a free lab accuracy test report—would you like the PDF & video first?`,
      ...(secondKb && secondKb.id !== firstKb?.id ? { kbTitle: secondKb.title } : firstKb ? { kbTitle: firstKb.title } : {})
    });

    // 第 3 条：商务交期与报价临门一脚
    replies.push({
      tag: "确认交期与正式报价",
      text: `Hi ${greetName},\n\nStandard lead time for ${modelLabel} is 10–15 working days (core accessories in stock, remote engineer commissioning included).\n\nShall I prepare an official FOB/CIF quotation and proforma invoice for your review?`
    });

    return replies.slice(0, 3);
  }

  app.post("/api/whatsapp/gg/customers/:customerId/suggest-replies", requireAuth, asyncRoute(async (req, res) => {
    const t0 = Date.now();
    const body = z.object({
      mode: z.enum(["instant", "ai"]).optional().default("instant"),
      force: z.boolean().optional().default(false)
    }).parse(req.body || {});
    const user = req.user!;
    const store = getStore();
    const customer = store.customers.find((c) => c.id === req.params.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }

    const recentMsgs = store.whatsappMessages
      .filter((m) => m.customerId === customer.id && (m.content || "").trim())
      .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""))
      .slice(-6);
    const lastMsg = recentMsgs[recentMsgs.length - 1];
    const inboundMsgs = recentMsgs.filter((m) => m.direction === "inbound");
    const latestInboundMsg = inboundMsgs[inboundMsgs.length - 1];
    const latestInbound = latestInboundMsg?.content || lastMsg?.content || "";
    const latestTranslated = String(latestInboundMsg?.contentTranslated || "").replace(/^原文：/, "").trim();
    const kbAssets = Array.isArray(store.knowledgeAssets) ? store.knowledgeAssets : [];
    // R2-07 & R2-08: 将知识库版本号 + 异步译文就绪状态纳入 cacheKey，知识库更新或译文补全瞬间自动失效旧缓存
    const kbLatestTs = kbAssets.reduce((mx, a) => {
      const t = Date.parse(String(a.updatedAt || a.createdAt || "")) || 0;
      return t > mx ? t : mx;
    }, 0);
    const kbVersion = `${kbAssets.length}_${kbLatestTs}`;
    // 闭环学习信号：哪些素材带来过回复、这个客户否掉过哪些话术、哪些话术发出去客户回了
    const loopEvents = await readSuggestEvents(user.teamId);
    const signals = learningSignals(loopEvents, store.whatsappMessages, customer.id);
    const loopVersion = loopEvents.filter((e) => e.action !== "shown").length;
    const cacheKey = `${user.id}:${customer.id}:${latestInboundMsg?.id || lastMsg?.id || "empty"}:${body.mode}:${kbVersion}:${latestTranslated ? "tr1" : "tr0"}:L${loopVersion}`;
    // 给每条推荐打上稳定 id 和来源素材，过滤掉这个客户点过「不合适」的；全被过滤时保留原样，不让面板空掉
    const decorateReplies = (list: Array<{ tag: string; text: string; kbTitle?: string }>, kbList: Array<{ id: string; title: string }>) => {
      const tagged = list.map((r) => {
        const kb = r.kbTitle ? kbList.find((k) => k.title === r.kbTitle) : undefined;
        return { ...r, id: suggestionIdFor(r.text), ...(kb ? { kbId: kb.id } : {}) };
      });
      const kept = tagged.filter((r) => !signals.dismissed.has(r.id));
      return kept.length ? kept : tagged;
    };
    const learningInfo = (kbList: Array<{ id: string; title: string }>) => ({
      winCount: signals.winCount,
      boostedKnowledge: kbList.filter((k) => (signals.kbBoost.get(k.id) || 0) > 0).map((k) => k.title),
      exemplarsUsed: 0,
      dismissedFiltered: signals.dismissed.size
    });
    const markShown = (payload: { engine: string; replies: Array<{ id?: string; tag: string; text: string }> }) => {
      // 首屏 instant 记一批；后台静默的 AI 升级不重复记，只有手动「AI 精修」(force) 才算新的一批
      if (body.mode !== "instant" && !body.force) return;
      const first = payload.replies[0];
      if (!first) return;
      void recordSuggestEvent(user.teamId, {
        userId: user.id, customerId: customer.id, action: "shown",
        suggestionId: first.id || suggestionIdFor(first.text), tag: first.tag, text: first.text,
        engine: payload.engine, count: payload.replies.length
      }).catch(() => {});
    };

    // R2-03: 有界 LRU 缓存写入，防止长期运行内存泄漏
    const putSuggestCache = (key: string, payload: Record<string, unknown>) => {
      const now = Date.now();
      if (suggestReplyCache.size >= 400) {
        for (const [k, v] of suggestReplyCache.entries()) {
          if (now - v.at >= SUGGEST_CACHE_TTL_MS || suggestReplyCache.size >= 380) {
            suggestReplyCache.delete(k);
            if (suggestReplyCache.size < 350) break;
          }
        }
      }
      suggestReplyCache.set(key, { at: now, payload });
    };

    if (!body.force) {
      const hit = suggestReplyCache.get(cacheKey);
      if (hit && Date.now() - hit.at < SUGGEST_CACHE_TTL_MS) {
        res.json({ ...hit.payload, cached: true, elapsedMs: Date.now() - t0 });
        return;
      }
    }

    // 1. 毫秒级知识库检索（< 2ms）：以客户最新收信（+自动译文，覆盖全球小语种 D27）为核心，杜绝我方历史长回复污染
    const kbStart = Date.now();
    const prevInbound = inboundMsgs.length >= 2 ? inboundMsgs[inboundMsgs.length - 2]?.content || "" : "";
    const baseQuery = latestInbound.trim().length >= 12 ? latestInbound : `${prevInbound} ${latestInbound}`.trim();
    const queryText = latestTranslated ? `${baseQuery} ${latestTranslated}` : baseQuery;
    const queryLower = queryText.toLowerCase();
    const tokens = Array.from(new Set(queryLower.split(/[\s,.;:!?/\\()[\]{}"'，。；：！？]+/).filter((w) => w.length >= 2))).slice(0, 20);
    const scoredKb = kbAssets
      .map((a) => {
        const base = scoreKnowledgeAsset(a as Record<string, any>, queryLower, tokens);
        // 只给本来就相关（score>0）的素材按历史效果加减分：效果好的往前排，被否掉的往后排
        const boost = base > 0 ? signals.kbBoost.get(String(a.id)) || 0 : 0;
        return { asset: a, score: Math.max(base > 0 ? 1 : 0, base + boost) };
      })
      .sort((a, b) => b.score - a.score);
    const matchedKb = (scoredKb.some((x) => x.score > 0) ? scoredKb.filter((x) => x.score > 0) : scoredKb)
      .slice(0, 3)
      .map(({ asset, score }) => ({
        id: asset.id,
        title: asset.title,
        productModel: asset.productModel || "",
        snippet: String(asset.salesUsageGuide || asset.productAdvantages || asset.mediaDescription || asset.title).trim(),
        advantages: String(asset.productAdvantages || "").trim(),
        score
      }));
    const kbMs = Date.now() - kbStart;

    const instantReplies = decorateReplies(buildInstantReplies(customer.contact || customer.company, latestInbound, matchedKb), matchedKb);

    const aiCfg = getAiConfig(user);
    const aiAvailable = Boolean(aiCfg?.enabled && aiCfg.apiKey);

    if (body.mode === "instant" || !aiAvailable) {
      const payload = {
        ok: true,
        engine: "instant-kb",
        aiAvailable,
        kbMs,
        matchedKnowledge: matchedKb,
        replies: instantReplies,
        learning: learningInfo(matchedKb)
      };
      putSuggestCache(cacheKey, payload);
      markShown(payload);
      res.json({ ...payload, cached: false, elapsedMs: Date.now() - t0 });
      return;
    }

    // 2. AI 精修（极简 Prompt + 4.5s 超时保护 + 失败回退秒出）
    const convLines = recentMsgs.slice(-4).map((m) => `${m.direction === "outbound" ? "我方" : "客户"}: ${(m.content || "").slice(0, 160)}`).join("\n");
    const kbLines = matchedKb.slice(0, 2).map((k) => `- ${k.title}: ${k.snippet.slice(0, 120)}`).join("\n");
    const prompt = `你是外贸 WhatsApp 销售助手。根据对话和知识库，输出3条简短、自然、可直接发送的英文回复（JSON数组格式：{"replies":[{"tag":"4字标签","text":"回复正文"}]}）。
客户：${customer.company} (${customer.country || "海外"})
知识库：\n${kbLines || "无"}
最近对话：\n${convLines || "客户刚打招呼"}${signals.exemplars.length ? `
以下是我方以前发出后客户有回复的话术，参考它们的语气和长度（不要照抄内容）：\n${signals.exemplars.map((t) => `- ${t.slice(0, 220)}`).join("\n")}` : ""}`;

    let finalReplies: Array<{ tag: string; text: string; kbTitle?: string; id?: string; kbId?: string }> = instantReplies;
    let engine = "instant-kb";
    try {
      const raw = await callAiModel(aiCfg!, prompt, 4500);
      const parsed = extractJsonObject(raw) as { replies?: Array<{ tag?: string; text?: string }> } | null;
      if (Array.isArray(parsed?.replies) && parsed.replies.length > 0) {
        const cleaned = parsed.replies
          .filter((r) => typeof r?.text === "string" && r.text.trim().length > 2)
          .slice(0, 3)
          .map((r, idx) => {
            // 前端 chip 已能省略号收尾，这里别再硬切；切也要切在词尾并带 …
            const rawTag = String(r.tag || `AI 建议 ${idx + 1}`).trim();
            const tag = rawTag.length > 22 ? `${rawTag.slice(0, 22).trim()}…` : rawTag;
            return { tag, text: String(r.text || "").trim() };
          });
        if (cleaned.length > 0) {
          // AI 话术按首选素材归因，这样“发出去客户回了”也能反哺到素材权重
          finalReplies = decorateReplies(cleaned.map((r) => ({ ...r, ...(matchedKb[0] ? { kbTitle: matchedKb[0].title } : {}) })), matchedKb);
          engine = "ai";
        }
      }
    } catch {}

    const payload = {
      ok: true,
      engine,
      aiAvailable,
      kbMs,
      matchedKnowledge: matchedKb,
      replies: finalReplies,
      learning: { ...learningInfo(matchedKb), exemplarsUsed: engine === "ai" ? signals.exemplars.length : 0 }
    };
    markShown(payload as { engine: string; replies: Array<{ id?: string; tag: string; text: string }> });
    if (suggestReplyCache.size > 200) {
      const firstKey = suggestReplyCache.keys().next().value;
      if (firstKey) suggestReplyCache.delete(firstKey);
    }
    suggestReplyCache.set(cacheKey, { at: Date.now(), payload });
    res.json({ ...payload, cached: false, elapsedMs: Date.now() - t0 });
  }));

  /** 推荐闭环：前端在「填入 / 复制 / 发送 / 不合适」时回报，发送后的客户回复由系统按消息记录自动判定 */
  app.post("/api/whatsapp/gg/customers/:customerId/suggest-feedback", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      action: z.enum(["fill", "copy", "sent", "sent_edited", "dismiss"]),
      suggestionId: z.string().trim().max(40).optional().default(""),
      text: z.string().trim().min(1).max(4000),
      tag: z.string().trim().max(80).optional().default(""),
      engine: z.string().trim().max(30).optional().default(""),
      kbId: z.string().trim().max(80).optional().default(""),
      kbTitle: z.string().trim().max(200).optional().default("")
    }).parse(req.body || {});
    const user = req.user!;
    const customer = getStore().customers.find((c) => c.id === req.params.customerId && canSeeOwner(user, c.ownerId, c.teamId));
    if (!customer) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    const event = await recordSuggestEvent(user.teamId, {
      userId: user.id,
      customerId: customer.id,
      action: body.action,
      suggestionId: body.suggestionId || suggestionIdFor(body.text),
      text: body.text,
      tag: body.tag,
      engine: body.engine,
      kbId: body.kbId || undefined,
      kbTitle: body.kbTitle || undefined
    });
    // 学习信号变了，旧缓存里可能还有刚被否掉的话术
    if (body.action === "dismiss") {
      for (const k of Array.from(suggestReplyCache.keys())) if (k.startsWith(`${user.id}:${customer.id}:`)) suggestReplyCache.delete(k);
    }
    res.json({ ok: true, event });
  }));

  app.get("/api/whatsapp/gg/suggest-stats", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const days = Math.max(1, Math.min(180, Number(req.query.days) || 30));
    // 默认看自己的；scope=team 看全团队（只统计自己能看到的客户）
    const teamScope = String(req.query.scope || "") === "team";
    const visible = new Set(store.customers.filter((c) => canSeeOwner(user, c.ownerId, c.teamId)).map((c) => c.id));
    const events = (await readSuggestEvents(user.teamId)).filter((e) => visible.has(e.customerId));
    const customerId = String(req.query.customerId || "").trim();
    const scoped = customerId ? events.filter((e) => e.customerId === customerId) : events;
    const stats = computeSuggestStats(scoped, store.whatsappMessages, { sinceDays: days, userId: teamScope ? undefined : user.id });
    const nameOf = (id: string) => store.customers.find((c) => c.id === id)?.company || id;
    res.json({ ...stats, recent: stats.recent.map((r) => ({ ...r, customerName: nameOf(r.customerId) })) });
  }));

  /**
   * 后台增量同步：每 20 秒把 WhatsApp 页面里的会话扫一遍，把手机端发/收的消息补进 CRM。
   *
   * 之前只有「扫码就绪」和用户手点「同步对话」才同步，用户在手机上聊完，CRM 里要等到
   * 下次手点才出现——这就是「同步效果太差」的根因。手机端发出的消息不会触发 message
   * 事件，唯一的兜底就是这条轮询。走 fast 通道（单次页面反射、不下媒体），
   * 60 个会话 × 25 条 ≈ 一次 evaluate，代价可以忽略。
   */
  /**
   * 定时对账：8 秒增量只看最近 60 个会话 × 25 条，实时事件也可能因页面抖动漏掉。
   * 所以每 30 分钟把最近 1 天的所有会话完整对一遍，每 24 小时对最近 7 天，按 waMessageId 去重，只补缺的。
   */
  const waReconcileAt = new Map<string, { short: number; long: number }>();
  function maybeStartReconcile(clientId: string, user: NonNullable<Express.Request["user"]>) {
    const running = historyJobs.get(clientId);
    if (running && running.state === "running") return;
    const now = Date.now();
    let r = waReconcileAt.get(clientId);
    // 首次见到：错开 10 分钟再做第一次短对账（刚接回时已经有补同步在跑）
    if (!r) { r = { short: now - 20 * 60_000, long: now }; waReconcileAt.set(clientId, r); return; }
    if (now - r.long > 24 * 60 * 60_000) {
      r.long = now; r.short = now;
      startHistoryJob(clientId, user, 7, "reconcile");
    } else if (now - r.short > 30 * 60_000) {
      r.short = now;
      startHistoryJob(clientId, user, 1, "reconcile");
    }
  }
  const waPendingManual = new Map<string, { user: NonNullable<Express.Request["user"]>; days: number }>();
  function waJobLabel(reason: string) {
    return reason === "reconnect" ? "重连补同步" : reason === "reconcile" ? "定时对账" : "全量同步";
  }
  let waAutoSyncTimer: ReturnType<typeof setInterval> | null = null;
  let waAutoSyncTicks = 0;
  let waLastSyncOkAt = Date.now();
  let waSyncStallWarned = false;
  // 每个客户端单独记：上次成功同步时间、连续致命失败次数（页面 detached 等）
  const waClientLastOk = new Map<string, number>();
  const waClientFatalStreak = new Map<string, number>();
  async function waAutoSyncTick() {
    waAutoSyncTicks += 1;
    for (const [clientId, ctx] of Array.from(attachedUsers.entries())) {
      if (whatsappWebManager.getClientStatus(clientId) !== "connected") {
        waClientLastOk.delete(clientId);
        waClientFatalStreak.delete(clientId);
        continue;
      }
      if (!waClientLastOk.has(clientId)) waClientLastOk.set(clientId, Date.now());
      // 已连接但 4 分钟没有一轮成功（锁被卡、页面无响应）：不再只是打告警，直接免扫码自愈
      const stalledMs = Date.now() - (waClientLastOk.get(clientId) || Date.now());
      if (stalledMs > 240_000) {
        const healed = await whatsappWebManager.healStuckClient(clientId, `已连接但 ${Math.round(stalledMs / 1000)} 秒没有成功同步`);
        if (healed) {
          releaseSyncLock(clientId);
          waClientLastOk.delete(clientId);
          continue;
        }
      }
      // 全量同步已排队：本轮让路，把锁空出来给它抢，避免 8s 快轮询连续持锁把它饿死。
      if (historyQueuedClients.has(clientId)) continue;
      // 复用同一把锁：被手动同步占用时本轮跳过；锁超龄会被自动回收，不会被深同步永久卡死。
      if (!acquireSyncLock(clientId)) continue;
      try {
        const r = await syncChatsIntoGoodJobStore(clientId, ctx.user, { fast: true });
        if (r.failed) {
          if (r.fatal) {
            const streak = (waClientFatalStreak.get(clientId) || 0) + 1;
            waClientFatalStreak.set(clientId, streak);
            // 连续 3 轮页面不可用（约 24 秒）就自愈，不再等 60 秒巡检或 2 分钟告警
            if (streak >= 3) {
              const healed = await whatsappWebManager.healStuckClient(clientId, `页面连续 ${streak} 轮不可用：${r.fatal.slice(0, 80)}`);
              if (healed) {
                waClientFatalStreak.delete(clientId);
                waClientLastOk.delete(clientId);
              }
            }
          }
          continue;
        }
        waClientFatalStreak.delete(clientId);
        waClientLastOk.set(clientId, Date.now());
        waLastSyncOkAt = Date.now();
        waSyncStallWarned = false;
        persistLastSyncOk(clientId);
        maybeStartReconcile(clientId, ctx.user);
        if (r.syncedMessages > 0) {
          console.log(`[whatsapp] 自动增量同步：新消息 ${r.syncedMessages} 条（扫描 ${r.syncedChats} 个会话）`);
        } else if (r.mediaBackfilled > 0) {
          // 只补了媒体、没有新消息：单独说明，不再伪装成「新增 N 条」刷屏。
          console.log(`[whatsapp] 自动增量同步：无新消息，补媒体 ${r.mediaBackfilled} 条（扫描 ${r.syncedChats} 个会话）`);
        } else if (waAutoSyncTicks % 30 === 0) {
          console.log(`[whatsapp] 自动增量同步心跳：无新消息（扫描 ${r.syncedChats} 个会话）`);
        }
      } catch (err) {
        console.warn("[whatsapp] 自动增量同步失败:", err instanceof Error ? err.message : String(err));
      } finally {
        releaseSyncLock(clientId);
      }
    }
    // 看门狗：已连接却连续 2 分钟没有任何一轮同步成功，说明链路卡住（锁泄漏/页面无响应），
    // 主动告警，避免「绿点还在、消息不进」的静默停摆。
    const hasConnected = Array.from(attachedUsers.keys()).some(
      (id) => whatsappWebManager.getClientStatus(id) === "connected"
    );
    if (hasConnected && waLastSyncOkAt > 0 && Date.now() - waLastSyncOkAt > 120_000 && !waSyncStallWarned) {
      waSyncStallWarned = true;
      console.error(
        `[whatsapp] 同步停摆告警：已连接但 ${Math.round((Date.now() - waLastSyncOkAt) / 1000)} 秒无成功同步，请检查是否锁泄漏或页面无响应`
      );
    }
  }
  if (!waAutoSyncTimer) {
    // 同步间隔默认 8 秒（可用 WA_SYNC_INTERVAL_SECONDS 调）：手机端发出的消息不触发 message 事件，
    // 全靠这条路补。间隔越短越不容易漏；fast 通道只做一次页面反射，不做媒体下载，可以高频跑。
    const everyMs = Math.max(3, Math.min(60, Number(process.env.WA_SYNC_INTERVAL_SECONDS || 8))) * 1000;
    console.log(`[whatsapp] 后台增量同步间隔 ${everyMs / 1000}s`);
    waAutoSyncTimer = setInterval(() => void waAutoSyncTick(), everyMs);
    waAutoSyncTimer.unref?.();
  }

  /**
   * 后端重启后自动免扫码接回已绑定的 WhatsApp 会话。
   *
   * 以前重启（发版、改代码、机器重启）之后 Chrome 会话就断了，用户不点「唤醒」的话，
   * 既收不到实时消息、后台同步也没有客户端可读——表现就是「手机聊了半天，CRM 一条没有」。
   * 这里在服务起来后按 .wwebjs_auth 里的会话目录把客户端接回来。
   * 2026-12：延迟从 8s 降到 2s、内存门槛从 450MB 降到 250MB——冷启动本来就要 8-15s，
   * 再压 8s 纯属白等；门槛放到 250MB 是为了避免机器稍一紧张就整批跳过、逼用户手动唤醒。
   */
  setTimeout(() => {
    void (async () => {
      try {
        // 测试进程和正式后端共用同一个会话目录：测试里绝不能去接回正式会话（会清锁文件、抢同一个 Chrome profile）
        if (process.env.NODE_ENV === "test" || process.env.CRM_STORE === "memory") return;
        const authDir = WA_AUTH_DIR;
        if (!fs.existsSync(authDir)) return;
        const health = getWhatsappServerHealth();
        // 内存紧张时不再整批放弃：照样登记自愈目标，watchdog 会在内存 / 网络允许时自动接回
        const lowMem = health.availableMb < 250;
        if (lowMem) console.log(`[whatsapp] 重启时可用内存仅 ${health.availableMb} MB，交给自愈 watchdog 稍后接回`);
        for (const dir of fs.readdirSync(authDir).filter((n) => n.startsWith("session-wa_web_"))) {
          const clientId = dir.replace(/^session-/, "");
          if (attachedClients.has(clientId)) continue;
          const marker = ownerMarkerPath(clientId);
          if (!fs.existsSync(marker)) continue;
          const ownerId = fs.readFileSync(marker, "utf8").trim();
          const owner = getStore().users.find((u) => u.id === ownerId);
          if (!owner) continue;
          const binding = await loadWaBinding(owner.id, owner.name, owner.teamId);
          if (binding.clientId !== clientId || binding.status !== "connected") continue;
          attachListeners(clientId, publicUser(owner), binding.proxyUrl || "");
          // 同时登记长期自愈：就算这次接回失败（Chrome 起得慢、网络没通），watchdog 也会继续按退避重试，
          // 而不是让用户第二天回来发现「绑定没了、要重扫码」。
          // 走 watchdog：先探网再起 Chrome；网络不通就等网络恢复，内存紧张就稍后
          whatsappWebManager.kickRestore(clientId, owner.id, binding.proxyUrl || "");
          console.log(`[whatsapp] 重启后安排接回会话 ${clientId}（${binding.phoneNumber || owner.name}）${lowMem ? "（内存紧张，稍后）" : ""}`);
        }
      } catch (err) {
        console.warn("[whatsapp] 重启自动接回会话失败:", err instanceof Error ? err.message : String(err));
      }
    })();
  }, 300).unref?.();
}
