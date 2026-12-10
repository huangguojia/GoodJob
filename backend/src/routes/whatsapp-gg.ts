/**
 * 移植自 GoldenGainCrm 的原生 WhatsApp 通道路由（/api/whatsapp/gg/*）：
 * - 每业务员独立 LocalAuth 会话（互不串号）
 * - 支持代理 URL + PNG 二维码轮询 + 实时加载进度
 * - 内存安全阀（低于 350MB 保护）+ 智能休眠（释放 Chrome 内存）+ 免扫码秒级唤醒
 * - 真实聊天与媒体附件同步到 GoodJob store.whatsappMessages & 客户跟进
 * - 文本与媒体消息实发 + Twilio 官方通道双模切换
 */
import type { Express } from "express";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import QRCode from "qrcode";
import { z } from "zod";
import { callAiModel, extractJsonObject } from "../ai-model-runtime.js";
import { canSeeOwner, publicUser, requireAuth } from "../auth.js";
import { readJsonSetting, writeJsonSetting } from "../json-settings.js";
import { captureWhatsappInboundReply } from "../lead-reply.js";
import { asyncRoute, createLeadFromSource, currentMinuteText, getAiConfig, ownedCustomersFor } from "../server-core.js";
import { getStore } from "../store.js";
import { runWhatsappFollowupSync } from "../whatsapp-followup-sync.js";
import { WA_IMAGE_MIN_REAL_BYTES, WA_MEDIA_DIR, ackRank, ackToStatus, saveWaMediaBuffer, twilioManager, whatsappWebManager } from "../whatsapp-service.js";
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
  return path.resolve(process.cwd(), ".wwebjs_auth", `session-${clientId}`, ".goodjob_owner");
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
      const authDir = path.resolve(process.cwd(), ".wwebjs_auth");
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

async function syncChatsIntoGoodJobStore(
  clientId: string,
  user: NonNullable<Express.Request["user"]>,
  opts: { fast?: boolean } = {}
) {
  // 25/15 → 60/25：会话窗口太小会导致更早的会话既拿不到回执、也纠不了批量写坏的 createdAt。
  // fast 通道（后台每 20 秒一轮）只反射页面，不下媒体，所以开得比手动同步更大也不会拖慢。
  const chats = opts.fast
    ? await whatsappWebManager.getRecentChats(clientId, 60, 25, { fast: true })
    : await whatsappWebManager.getRecentChats(clientId, 40, 20);
  if (!chats.length) return { syncedChats: 0, syncedMessages: 0 };
  const store = getStore();
  let syncedChats = 0;
  let syncedMessages = 0;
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
    } else if (chatUnread > 0) {
      binding.unreadCount = chatUnread;
      binding.lastMessageAt = new Date().toISOString();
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
          syncedMessages += 1;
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
    const junkRe = /^\[[a-z][a-z0-9_]*\]$/u;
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
          /^(?:true|false)_/.test(m.waMessageId || "")
      )
      .slice(0, 5);
    for (const msg of pendingMedia) {
      const saved = await whatsappWebManager.repairMediaThumbnail(clientId, msg.waMessageId);
      if (!saved) continue;
      msg.mediaUrl = saved.mediaUrl;
      mutated = true;
    }
  }
  if (syncedMessages > 0 || syncedChats > 0 || mutated) {
    await store.persist();
  }
  return { syncedChats, syncedMessages };
}

export function registerGoldenGainWhatsAppRoutes(app: Express) {
  const attachedClients = new Set<string>();
  // clientId → 用户上下文：后台增量同步要知道用哪个账号的权限去匹配客户
  const attachedUsers = new Map<string, { user: NonNullable<Express.Request["user"]>; proxyUrl: string }>();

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
      void syncChatsIntoGoodJobStore(clientId, user).catch((err) => {
        console.warn("[whatsapp] 扫码就绪自动同步对话异常:", err instanceof Error ? err.message : String(err));
      });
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
    const hibernated = Boolean(
      cid &&
      wa.mode === "web-scan" &&
      wa.status === "connected" &&
      !waking &&
      (whatsappWebManager.isHibernated(cid) || (liveStatus === "disconnected" && whatsappWebManager.hasSavedSession(cid)))
    );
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

  app.post("/api/whatsapp/gg/hibernate", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const wa = await loadWaBinding(user.id, user.name, user.teamId);
    if (wa.clientId && wa.mode === "web-scan") {
      await whatsappWebManager.hibernateClient(wa.clientId, `user_${user.id}_manual`);
    }
    res.json({ ok: true, hibernated: true, serverHealth: getWhatsappServerHealth() });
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
        await whatsappWebManager.restoreClient(wa.clientId, wa.proxyUrl || "", user.id);
        waking = true;
      }
    }
    res.json({ ok: true, waking, serverHealth: getWhatsappServerHealth() });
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
      if (!m.waMessageId) return false;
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
    // R3-03: 并发同步防重入锁
    if (syncingClients.has(wa.clientId)) {
      res.status(202).json({ ok: true, syncing: true, syncedChats: 0, syncedMessages: 0, message: "对话同步正在进行中，请勿重复点击…" });
      return;
    }
    const live = whatsappWebManager.getClientStatus(wa.clientId);
    if (live !== "connected") {
      if (whatsappWebManager.hasSavedSession(wa.clientId)) {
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
        await whatsappWebManager.restoreClient(wa.clientId, wa.proxyUrl || "", user.id);
        res.status(202).json({ ok: true, waking: true, syncedChats: 0, syncedMessages: 0, message: "正在免扫码唤醒已休眠会话（约 8–15 秒就绪），就绪后将自动同步对话" });
        return;
      }
      res.status(400).json({ message: "WhatsApp 尚未连接，请先扫码登录" });
      return;
    }
    syncingClients.add(wa.clientId);
    try {
      whatsappWebManager.touchActivity(wa.clientId);
      const result = await syncChatsIntoGoodJobStore(wa.clientId, user);
      res.json({ ok: true, ...result });
      // 同步只补「缺媒体」的消息，不会重拉已有的；早期存成预览缩略图的图片要单独补一次。
      // 放到响应之后跑，不拖慢用户等待。
      void repairThumbnailMedia(wa.clientId, user).catch((err) => {
        console.warn("[whatsapp] 补拉原图失败:", err instanceof Error ? err.message : err);
      });
    } finally {
      syncingClients.delete(wa.clientId);
    }
  }));

  app.get("/api/whatsapp/gg/threads", requireAuth, (req, res) => {
    const user = req.user!;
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
    const threads = visibleCustomers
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
    res.json({ threads });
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
    for (const m of store.whatsappMessages) {
      if (m.customerId === customer.id && m.direction === "inbound" && m.status === "received") {
        m.status = "read";
        changed = true;
      }
    }
    if (changed) await store.persist();
    res.json({ ok: true, unreadCount: 0 });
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
    if (!body.bypassGuard) {
      const dedupKey = `${user.id}:${body.customerId}:${cleanContent}`;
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

    if (shouldAutoTranslate && isMostlyChinese(cleanContent)) {
      const reqLang = body.targetLang || tCfg.outboundTargetLang || "auto";
      let resolvedLang = reqLang === "auto" ? inferTargetLangByCountry(customer.country || "") : reqLang;
      if (reqLang === "auto" && /^zh/i.test(resolvedLang)) resolvedLang = "en";
      const tr = await translateWhatsappText(user, cleanContent, resolvedLang);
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
        const sent = await whatsappWebManager.sendMessage(
          wa.clientId,
          targetPhone,
          outboundText,
          body.quotedMessageId ? { quotedMessageId: body.quotedMessageId } : undefined
        );
        delivered = sent.ok;
        sentWaMessageId = sent.waMessageId;
        deliveryMode = "web-scan";
      } else {
        // D15/D16: 休眠/断线时明确标记 queued 并进入 Outbox，杜绝伪装成“已记录/已发”误导业务员
        queued = true;
        deliveryMode = "queued";
      }
    } else if (wa.mode === "twilio" && twilioManager.isInitialized() && targetPhone) {
      delivered = await twilioManager.sendMessage(wa.phoneNumber || "", targetPhone, outboundText);
      deliveryMode = "twilio";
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

    const msgStatus = delivered ? "sent" : deliveryMode === "offline" ? "failed" : "recorded";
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
    const cacheKey = `${user.id}:${customer.id}:${latestInboundMsg?.id || lastMsg?.id || "empty"}:${body.mode}:${kbVersion}:${latestTranslated ? "tr1" : "tr0"}`;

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
      .map((a) => ({ asset: a, score: scoreKnowledgeAsset(a as Record<string, any>, queryLower, tokens) }))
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

    const instantReplies = buildInstantReplies(customer.contact || customer.company, latestInbound, matchedKb);

    const aiCfg = getAiConfig(user);
    const aiAvailable = Boolean(aiCfg?.enabled && aiCfg.apiKey);

    if (body.mode === "instant" || !aiAvailable) {
      const payload = {
        ok: true,
        engine: "instant-kb",
        aiAvailable,
        kbMs,
        matchedKnowledge: matchedKb,
        replies: instantReplies
      };
      putSuggestCache(cacheKey, payload);
      res.json({ ...payload, cached: false, elapsedMs: Date.now() - t0 });
      return;
    }

    // 2. AI 精修（极简 Prompt + 4.5s 超时保护 + 失败回退秒出）
    const convLines = recentMsgs.slice(-4).map((m) => `${m.direction === "outbound" ? "我方" : "客户"}: ${(m.content || "").slice(0, 160)}`).join("\n");
    const kbLines = matchedKb.slice(0, 2).map((k) => `- ${k.title}: ${k.snippet.slice(0, 120)}`).join("\n");
    const prompt = `你是外贸 WhatsApp 销售助手。根据对话和知识库，输出3条简短、自然、可直接发送的英文回复（JSON数组格式：{"replies":[{"tag":"4字标签","text":"回复正文"}]}）。
客户：${customer.company} (${customer.country || "海外"})
知识库：\n${kbLines || "无"}
最近对话：\n${convLines || "客户刚打招呼"}`;

    let finalReplies = instantReplies;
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
          finalReplies = cleaned;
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
      replies: finalReplies
    };
    if (suggestReplyCache.size > 200) {
      const firstKey = suggestReplyCache.keys().next().value;
      if (firstKey) suggestReplyCache.delete(firstKey);
    }
    suggestReplyCache.set(cacheKey, { at: Date.now(), payload });
    res.json({ ...payload, cached: false, elapsedMs: Date.now() - t0 });
  }));

  /**
   * 后台增量同步：每 20 秒把 WhatsApp 页面里的会话扫一遍，把手机端发/收的消息补进 CRM。
   *
   * 之前只有「扫码就绪」和用户手点「同步对话」才同步，用户在手机上聊完，CRM 里要等到
   * 下次手点才出现——这就是「同步效果太差」的根因。手机端发出的消息不会触发 message
   * 事件，唯一的兜底就是这条轮询。走 fast 通道（单次页面反射、不下媒体），
   * 60 个会话 × 25 条 ≈ 一次 evaluate，代价可以忽略。
   */
  let waAutoSyncTimer: ReturnType<typeof setInterval> | null = null;
  let waAutoSyncTicks = 0;
  async function waAutoSyncTick() {
    waAutoSyncTicks += 1;
    for (const [clientId, ctx] of Array.from(attachedUsers.entries())) {
      if (syncingClients.has(clientId)) continue;
      if (whatsappWebManager.getClientStatus(clientId) !== "connected") continue;
      syncingClients.add(clientId);
      try {
        const r = await syncChatsIntoGoodJobStore(clientId, ctx.user, { fast: true });
        if (r.syncedMessages > 0) {
          console.log(`[whatsapp] 自动增量同步：新增 ${r.syncedMessages} 条消息（${r.syncedChats} 个会话）`);
        } else if (waAutoSyncTicks % 30 === 0) {
          // 每 10 分钟留一条心跳，方便排查「同步线程到底在不在跑」
          console.log(`[whatsapp] 自动增量同步心跳：无新消息（扫描 ${r.syncedChats} 个会话）`);
        }
      } catch (err) {
        console.warn("[whatsapp] 自动增量同步失败:", err instanceof Error ? err.message : String(err));
      } finally {
        syncingClients.delete(clientId);
      }
    }
  }
  if (!waAutoSyncTimer) {
    waAutoSyncTimer = setInterval(() => void waAutoSyncTick(), 20 * 1000);
    waAutoSyncTimer.unref?.();
  }

  /**
   * 后端重启后自动免扫码接回已绑定的 WhatsApp 会话。
   *
   * 以前重启（发版、改代码、机器重启）之后 Chrome 会话就断了，用户不点「唤醒」的话，
   * 既收不到实时消息、后台同步也没有客户端可读——表现就是「手机聊了半天，CRM 一条没有」。
   * 这里在服务起来 8 秒后按 .wwebjs_auth 里的会话目录把客户端接回来。
   */
  setTimeout(() => {
    void (async () => {
      try {
        const authDir = path.resolve(process.cwd(), ".wwebjs_auth");
        if (!fs.existsSync(authDir)) return;
        const health = getWhatsappServerHealth();
        if (health.availableMb < 450) {
          console.log(`[whatsapp] 重启自动接回跳过：可用内存仅 ${health.availableMb} MB，需要时再手动唤醒`);
          return;
        }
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
          await whatsappWebManager.restoreClient(clientId, binding.proxyUrl || "", owner.id);
          console.log(`[whatsapp] 重启后自动接回会话 ${clientId}（${binding.phoneNumber || owner.name}）`);
        }
      } catch (err) {
        console.warn("[whatsapp] 重启自动接回会话失败:", err instanceof Error ? err.message : String(err));
      }
    })();
  }, 8000).unref?.();
}
