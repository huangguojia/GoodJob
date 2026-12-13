/**
 * WhatsApp 会话工作台。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { activateNavView, closeModal, confirmAction, openModal, state } from "../prototype-api";
import { type WhatsAppBinding, type WhatsAppMessage, type WhatsAppModes, type WhatsAppThread } from "./models";
import { customerContactDetails, normalizeWhatsAppPhone, reloadCustomerScopes } from "./customers";
import { escapeHtml, qs, qsa } from "./shared";
import { renderCustomerDetailPage } from "./customer-detail";
import { api, toast } from "./ui";
import { bindKnowledgeBatchAndWaSync, renderWaKnowledgeDrawerList } from "./knowledge";
import { waBubbleHtml, waDayKey, waDayLabel, waFailDotHtml, waTicksHtml } from "./whatsapp-bubble";

let whatsappRefreshTimer = 0;
let whatsappRefreshing = false;
// 导航栏未读角标：全局轮询，不依赖当前是否在 WhatsApp 视图，客户回消息立刻能在左侧看到数字。
let waNavUnreadTimer = 0;
let waNavUnreadInFlight = false;
let waNavUnreadValue = 0;

// ── 左侧全局导航折叠 ──────────────────────────────────────────────────────────
// 进聊天后会话列表（290px）和消息区都不够宽，用户想把左边那根 248px 的导航整块收掉。
// 收起状态记进 localStorage，下次进来还是收起的；CSS 用 body.is-whatsapp-view 双类限定，
// 所以切到别的页面导航会自动回来，不需要在 activateNavView 里做清理。
const GG_WA_NAV_FOLD_KEY = "goodjob_wa_nav_folded";
let ggWaNavFolded = false;

function paintGgWaNavFoldBtn() {
  const btn = qs<HTMLButtonElement>("#ggWaNavFoldBtn");
  if (!btn) return;
  btn.classList.toggle("is-folded", ggWaNavFolded);
  btn.setAttribute("aria-pressed", ggWaNavFolded ? "true" : "false");
  btn.title = ggWaNavFolded ? "展开左侧导航" : "收起左侧导航，给会话列表腾地方";
  const label = btn.querySelector<HTMLElement>(".gg-wa-navfold-txt");
  if (label) label.textContent = ggWaNavFolded ? "展开导航" : "收起导航";
}

export function setGgWaNavFolded(folded: boolean) {
  ggWaNavFolded = folded;
  document.body.classList.toggle("wa-nav-folded", folded);
  try {
    window.localStorage.setItem(GG_WA_NAV_FOLD_KEY, folded ? "1" : "0");
  } catch {
    // 隐私模式 / 存储被禁用：写不进去只影响记忆，不影响本次展开收起
  }
  paintGgWaNavFoldBtn();
}

function restoreGgWaNavFold() {
  let saved = false;
  try {
    saved = window.localStorage.getItem(GG_WA_NAV_FOLD_KEY) === "1";
  } catch {
    saved = false;
  }
  setGgWaNavFolded(saved);
}

// ===================== WhatsApp 会话工作台 =====================
type WhatsAppCustomerSummary = { id: string; company: string; country: string; contact: string };
type WhatsAppBindingMode = "manual" | "twilio-api" | "web-scan";

function waInitials(name: string) {
  const value = (name || "?").trim();
  return value ? value.slice(0, 2).toUpperCase() : "?";
}

function waFormatTime(iso: string, compact = false) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  if (compact && sameDay) return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return date.toLocaleString("zh-CN", compact
    ? { month: "2-digit", day: "2-digit" }
    : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

// 客户号码 → WhatsApp 网页版直链。
// 刻意不用 wa.me / api.whatsapp.com —— 那两者是 universal 链接，设备上装了 WhatsApp
// 桌面客户端就会被唤起 App，落到另一个关联设备，而不是使用者已扫码登录的浏览器会话。
export function whatsAppWebLink(phone: string, text = "") {
  const digits = (phone || "").replace(/[^0-9]/g, "");
  if (digits.length < 6) return "";
  // text 参数让 WhatsApp 打开会话时直接预填消息草稿（官方 send?phone&text= 用法）
  return text ? `https://web.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(text)}` : `https://web.whatsapp.com/send?phone=${digits}`;
}

// WhatsApp 入口统一可用性判定。判定源就是 openWhatsAppForContact() 用的那两个函数，
// 所以「灰」精确等于「点了必然打不开」——不会出现按钮亮着、点下去才弹错的落差。
export function whatsAppEntryHref(phone: string) {
  return whatsAppWebLink(normalizeWhatsAppPhone(phone));
}

export function whatsAppEntryClass(phone: string, base = "btn") {
  return `${base} wa-action ${whatsAppEntryHref(phone) ? "is-ready" : "is-empty"}`;
}

export function whatsAppEntryAttrs(phone: string, emptyTip = "该客户未维护 WhatsApp 号码，补齐国家码手机号后即可直接打开") {
  return whatsAppEntryHref(phone)
    ? `title="本机已绑定就直接进 CRM 聊天页；未绑定会问你要不要改用官方网页版"`
    : `disabled aria-disabled="true" title="${emptyTip}"`;
}

/**
 * 客户页 / 线索页点「WhatsApp」的统一入口。
 *
 * - 本机 WhatsApp 已绑定（扫过码、会话已保存）→ 直接切到聊天工作台，并打开这个客户的会话；
 *   处于休眠态就顺手发一次唤醒，让点下去真的能发消息。
 * - 未绑定（或状态接口读不到）→ 弹确认框问「本机未登录，是否改用网页版」，
 *   确认后才在新标签页打开 web.whatsapp.com 的该号码会话。
 *
 * 为什么不一律跳网页：业务员日常是本机绑定的，跳出去每次都要多一步登录/切换，
 * 而网页版只在「这台机器没登录」时才真正有用。
 */
export async function openWhatsAppEntry(input: { phone: string; displayName?: string; customerId?: string }) {
  const phone = normalizeWhatsAppPhone(input.phone || "");
  if (!phone) {
    toast("该联系人没有 WhatsApp 号码", "error");
    return;
  }
  // 「待维护 / 未知」是建档占位符，直接念出来很难看，退回号码
  const rawName = (input.displayName || "").trim();
  const hasName = Boolean(rawName) && !/^(待维护|未命名|未知|null)$/i.test(rawName);
  const label = hasName ? rawName : phone;

  let status: GgWaStatusResponse | null = null;
  try {
    status = await api<GgWaStatusResponse>("/api/whatsapp/gg/status");
  } catch {
    // 状态接口失败按「未绑定」走网页兜底，别让一次报错把入口堵死
    status = null;
  }
  const bound = Boolean(status && status.status === "connected" && status.mode !== "unbound");

  if (bound && status) {
    // 掉线了（登录态还在）：顺手接回，免得进去了发不出消息（后端也会自动接回，这里只是更快）
    if (status.liveStatus && status.liveStatus !== "connected" && !status.waking) {
      void api("/api/whatsapp/gg/wake", { method: "POST" }).catch(() => {});
    }
    const customerId =
      input.customerId ||
      state.customers.find((c) => normalizeWhatsAppPhone(c.whatsapp || c.phone || "") === phone)?.id ||
      "";
    activateNavView("whatsapp", () => {
      if (customerId) {
        selectGgWaThread(customerId);
        toast(`已打开与 ${label} 的 WhatsApp 会话`);
      } else {
        // 还没在 CRM 建档的号码：只开「新聊天」并预填，落客户档要用户自己确认
        openGgWaNewChat(phone);
      }
    });
    return;
  }

  const webUrl = whatsAppWebLink(phone);
  if (!webUrl) {
    toast("号码位数不足，无法打开 WhatsApp", "error");
    return;
  }
  const go = await confirmAction({
    title: "本机未登录 WhatsApp",
    description: "站内聊天需要本机先绑定 WhatsApp；也可以改用官方网页版",
    message: `这台机器上的 CRM 还没绑定 WhatsApp 账号，没法在站内直接开聊。要改用官方网页版打开与「${label}」的会话吗？`,
    consequences: ["在新标签页打开 web.whatsapp.com，并定位到该号码", "网页版未登录时，先用手机 WhatsApp 扫码登录"],
    detail: hasName ? `${label} · ${phone}` : phone,
    detailLabel: "会话对象",
    confirmLabel: "打开网页版",
    tone: "normal"
  });
  if (go) window.open(webUrl, "_blank", "noopener,noreferrer");
}

/**
 * 从别的页面（自动回复、线索、客户）直接打开某个客户的 WhatsApp 会话。
 *
 * 和 openWhatsAppEntry 的分工：那边认号码、本机没绑定会退到网页版；这里认 customerId，
 * 客户已经在 CRM 里，就一定落在站内聊天页。失败必须说清原因，不能静默停在空白消息区
 * （首屏直接落在自动回复页时客户表还没拉过，loadGgWaMessages 会因为找不到客户直接 return）。
 */
export async function openGgWaCustomerThread(customerId: string, displayName = ""): Promise<boolean> {
  if (!customerId) {
    toast("这条记录没有关联客户", "error");
    return false;
  }
  const label = (displayName || "").trim();
  activateNavView("whatsapp");
  if (!qs<HTMLElement>("#whatsapp")?.classList.contains("active")) return false;
  // 工作台首次进入才绑定按钮、起轮询；重复调用是幂等的
  await initGoldenGainWhatsAppWorkbench().catch(() => {});
  if (!state.customers.some((c) => c.id === customerId)) {
    const customers = await api<typeof state.customers>("/api/customers").catch(() => null);
    if (Array.isArray(customers)) state.customers.splice(0, state.customers.length, ...customers);
  }
  const customer = state.customers.find((c) => c.id === customerId);
  if (!customer) {
    toast("这位客户还没同步到本机客户表，先去「客户」刷新一次", "error");
    return false;
  }
  // 搜索词和「仅看未读」会把这行过滤掉：点进来却找不到那一行，等于没打开
  const search = qs<HTMLInputElement>("#ggWaThreadSearch");
  if (search && search.value) search.value = "";
  ggWaUnreadOnly = false;
  await loadGgWaThreads(true).catch(() => {});
  if (!ggWaThreadsCache.some((t) => t.customerId === customerId)) {
    // 不在最近 80 条里（或这个客户还没同步过消息）：补一条占位，保证左侧有高亮，
    // 而不是「打开了，但列表里找不到是谁」
    ggWaThreadsCache.unshift({
      customerId,
      company: customer.company,
      contact: customer.contact || "",
      country: customer.country || "",
      whatsapp: customer.whatsapp || "",
      phone: customer.phone || "",
      stage: customer.stage || "",
      grade: customer.grade || "",
      messageCount: 0,
      unreadCount: 0,
      lastMessageText: "",
      lastMessageAt: "",
      lastDirection: "inbound"
    });
  }
  selectGgWaThread(customerId);
  qs<HTMLElement>("#ggWaThreadList .gg-wa-item.active")?.scrollIntoView({ block: "nearest" });
  if (label) toast(`已打开与 ${label} 的 WhatsApp 会话`);
  return true;
}

/**
 * 会话列表的「最后一条消息」预览。
 * 落库时媒体消息的正文是 `[图片]` / `[语音] xxx.webm` 这种占位符，直接显示会很生硬，
 * 这里按 WhatsApp 的习惯换成「📷 照片 / 🎤 语音 / 📄 文件名」。
 */
function waPreviewText(text: string) {
  const raw = (text || "").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  const label: Record<string, string> = {
    图片: "📷 照片",
    视频: "🎬 视频",
    语音: "🎤 语音",
    文件: "📄 文件",
    附件: "📎 附件",
    PDF: "📄 PDF"
  };
  const m = raw.match(/^\[(图片|视频|语音|文件|附件|PDF)\]\s*(.*)$/);
  if (m) {
    const rest = m[2].trim();
    const head = label[m[1]] || m[1];
    return rest ? `${head} ${rest}` : head;
  }
  if (/^\[call_log\]$/i.test(raw)) return "📞 通话记录";
  if (/^\[e2e_notification\]$/i.test(raw)) return "🔒 系统消息";
  // 其余 WhatsApp 内部标记（[ciphertext] / [notification_template] / [protocol] …）
  // 都是给客户端看的占位符，对业务员没有意义，统一收成一句
  if (/^\[[a-z][a-z0-9_]*\]$/i.test(raw)) return "🔒 系统消息";
  return raw;
}

function waStatusLabel(status: string) {
  return status === "read" ? "✓✓ 已读"
    : status === "delivered" ? "✓✓ 已送达"
      : status === "queued" ? "⏳ 待唤醒发出"
        : status === "failed" ? "✕ 发送失败"
          : status === "recorded" ? "📝 仅本地记录"
            : status === "sent" ? "✓ 已发送" : status;
}

/** 把未读数画到左侧导航角标（统一入口：全局轮询与本地会话列表都走这里） */
let waNavLink: "online" | "connecting" | "offline" | "unbound" = "unbound";
export function paintWaNavUnread(unread: number, link?: typeof waNavLink) {
  waNavUnreadValue = Math.max(0, unread);
  if (link) waNavLink = link;
  const navUnread = qs<HTMLElement>("#waNavUnread");
  if (navUnread) {
    // 掉线 / 正在接回：角标变红；没有未读时显示「!」，让人一眼看到 WhatsApp 不在线
    const down = waNavLink === "offline" || waNavLink === "connecting";
    navUnread.classList.toggle("is-link-down", down);
    navUnread.hidden = waNavUnreadValue === 0 && !down;
    navUnread.textContent = waNavUnreadValue > 99 ? "99+" : waNavUnreadValue > 0 ? String(waNavUnreadValue) : "!";
    navUnread.title = waNavLink === "offline"
      ? "WhatsApp 已断线，正在自动重连"
      : waNavLink === "connecting" ? "WhatsApp 正在重新连接…" : "";
    // 导航按钮本身也挂上状态：导航收成图标时角标改成图标右上角的红点
    navUnread.closest("button")?.classList.toggle("wa-link-down", down);
  }
  // WhatsApp 页「收起导航」后整条导航看不见，把红点挂到「展开导航」按钮上
  const foldBtn = qs<HTMLElement>("#ggWaNavFoldBtn");
  if (foldBtn) foldBtn.classList.toggle("wa-link-down", waNavLink === "offline" || waNavLink === "connecting");
}
let waNavPollFails = 0;

/** 轻量拉取未读数：只回一个数字，任何页面都能高频轮询 */
async function pollWaNavUnread() {
  if (waNavUnreadInFlight || !document.body.classList.contains("is-authenticated")) return;
  waNavUnreadInFlight = true;
  try {
    const res = await api<{ total?: number; link?: typeof waNavLink }>("/api/whatsapp/gg/unread-count");
    waNavPollFails = 0;
    paintWaNavUnread(Number(res.total || 0), res.link || "unbound");
  } catch {
    // 连续两次拿不到状态（服务器重启 / 断网），WhatsApp 实际也收不到消息，按掉线标红
    waNavPollFails += 1;
    if (waNavPollFails >= 2 && waNavLink !== "unbound") paintWaNavUnread(waNavUnreadValue, "offline");
    // 未登录或网络抖动时保留上次数字，不清零，避免误报「没有新消息」。
  } finally {
    waNavUnreadInFlight = false;
  }
}

// ── 实时推送 ───────────────────────────────────────────────────────────────
// 后端 /api/whatsapp/gg/stream 用 SSE 推「哪些会话的消息变了」和「连接状态变了」。
// 推送通着时：当前会话 / 会话列表 / 导航角标都靠推送即时刷新，轮询降成 15~30 秒一次的兜底；
// 推送断了（后端重启、网络抖动）：EventSource 3 秒自动重连，期间轮询恢复原频率，不会漏消息。
let ggWaStream: EventSource | null = null;
let ggWaStreamOpen = false;
let ggWaThreadRefreshTimer = 0;
function ggWaViewVisible() {
  const grid = qs<HTMLElement>("#ggWaChatGrid");
  return Boolean(grid && grid.offsetParent !== null);
}
function scheduleGgWaThreadRefresh() {
  window.clearTimeout(ggWaThreadRefreshTimer);
  ggWaThreadRefreshTimer = window.setTimeout(() => {
    if (!ggWaViewVisible()) return;
    const list = qs<HTMLElement>("#ggWaThreadList");
    const scrollTop = list?.scrollTop || 0;
    void loadGgWaThreads(true).then(() => { if (list) list.scrollTop = scrollTop; });
  }, 200);
}
function startGgWaStream() {
  if (ggWaStream || typeof EventSource === "undefined") return;
  const es = new EventSource("/api/whatsapp/gg/stream");
  ggWaStream = es;
  es.addEventListener("hello", (ev) => {
    ggWaStreamOpen = true;
    try { const d = JSON.parse((ev as MessageEvent).data); paintWaNavUnread(waNavUnreadValue, d.link); } catch { /* ignore */ }
    // 重连后补一次：断开期间的变化推送收不到
    void pollWaNavUnread();
    if (ggWaViewVisible()) {
      scheduleGgWaThreadRefresh();
      if (ggWaActiveCustomerId) void loadGgWaMessages(ggWaActiveCustomerId, true);
    }
  });
  es.addEventListener("messages", (ev) => {
    let ids: string[] = [];
    try { ids = JSON.parse((ev as MessageEvent).data).customerIds || []; } catch { /* ignore */ }
    void pollWaNavUnread();
    if (!ggWaViewVisible()) return;
    if (ggWaActiveCustomerId && ids.includes(ggWaActiveCustomerId)) {
      void loadGgWaMessages(ggWaActiveCustomerId, true);
      // 正开着这个会话、页面在前台：像官方一样新消息直接算已读
      if (document.visibilityState === "visible") markGgWaChatRead(ggWaActiveCustomerId);
    }
    scheduleGgWaThreadRefresh();
  });
  es.addEventListener("link", (ev) => {
    try {
      const d = JSON.parse((ev as MessageEvent).data);
      paintWaNavUnread(waNavUnreadValue, d.link);
      if (d.wake !== undefined) paintGgWaWake(d.wake);
    } catch { /* ignore */ }
    if (ggWaViewVisible()) void refreshGgWaStatus();
  });
  es.onerror = () => {
    ggWaStreamOpen = false;
    // 未登录（401）时 EventSource 会一直重试，直接关掉，下次登录再开
    if (!document.body.classList.contains("is-authenticated")) stopGgWaStream();
  };
}
// 点开 / 正在看的会话：标为已读并同步到手机（同一会话 5 秒内只发一次）
const ggWaReadAt = new Map<string, number>();
function markGgWaChatRead(customerId: string) {
  const now = Date.now();
  if (now - (ggWaReadAt.get(customerId) || 0) < 5000) return;
  ggWaReadAt.set(customerId, now);
  void api(`/api/whatsapp/gg/threads/${encodeURIComponent(customerId)}/read`, { method: "POST" })
    .then(() => void pollWaNavUnread())
    .catch(() => {});
}
function stopGgWaStream() {
  ggWaStream?.close();
  ggWaStream = null;
  ggWaStreamOpen = false;
}

/** 登录成功后启动全局未读轮询 + 实时推送，退出登录后停止 */
export function startWaNavUnreadPolling(active: boolean) {
  window.clearInterval(waNavUnreadTimer);
  waNavUnreadTimer = 0;
  if (!active) { stopGgWaStream(); return; }
  void pollWaNavUnread();
  startGgWaStream();
  // 推送通着时 30 秒兜底一次，断开时 5 秒
  let tick = 0;
  waNavUnreadTimer = window.setInterval(() => {
    tick += 1;
    if (!ggWaStreamOpen || tick % 6 === 0) void pollWaNavUnread();
  }, 5000);
}

function updateWhatsAppStatus() {
  // 角标由全局轮询统一维护（服务端 bindings.unreadCount 是唯一真值），这里只画通道状态。
  const status = qs<HTMLElement>("#waChannelStatus");
  if (!status) return;
  const officialReady = Boolean(state.whatsappModes?.twilioApi.available);
  status.classList.toggle("is-ready", officialReady);
  const label = qs<HTMLElement>("span", status);
  if (label) label.textContent = officialReady ? "官方通道已连接" : "人工同步";
}

export function renderWhatsAppThreads() {
  const list = qs<HTMLElement>("#waThreadList");
  if (!list) return;
  const keyword = state.waThreadSearch.trim().toLowerCase();
  const threads = state.whatsappThreads.filter((item) => {
    const haystack = [item.company, item.country, item.contact, item.phoneNumber, item.lastMessage].join(" ").toLowerCase();
    return !keyword || haystack.includes(keyword);
  });
  if (!threads.length) {
    list.innerHTML = `<div class="wa-empty"><b>${state.whatsappThreads.length ? "没有匹配会话" : "暂无会话"}</b><span>${state.whatsappThreads.length ? "" : "点击新会话选择客户"}</span></div>`;
    updateWhatsAppStatus();
    return;
  }
  list.innerHTML = threads.map((item) => `
    <button class="wa-thread ${item.customerId === state.selectedWaCustomerId ? "active" : ""}" data-wa-customer="${escapeHtml(item.customerId)}" type="button">
      <span class="wa-avatar">${escapeHtml(waInitials(item.company))}</span>
      <span class="wa-thread-main">
        <span class="wa-thread-line"><b>${escapeHtml(item.company)}</b><time>${escapeHtml(waFormatTime(item.lastMessageAt, true))}</time></span>
        <span>${escapeHtml(item.lastMessage || item.phoneNumber || item.contact || "暂无消息")}</span>
      </span>
      ${item.unreadCount ? `<span class="wa-unread">${Math.min(item.unreadCount, 99)}</span>` : ""}
    </button>`).join("");
  qsa<HTMLButtonElement>("[data-wa-customer]", list).forEach((button) => {
    button.addEventListener("click", () => void openWhatsAppThread(button.dataset.waCustomer || ""));
  });
  updateWhatsAppStatus();
}

export function openWhatsAppCustomerPicker() {
  const renderList = (keyword = "") => {
    const list = qs<HTMLElement>("#waCustomerPickerList");
    if (!list) return;
    const query = keyword.trim().toLowerCase();
    const customers = state.customers.filter((customer) =>
      !query || [customer.company, customer.contact, customer.country].join(" ").toLowerCase().includes(query)
    );
    list.innerHTML = customers.length ? customers.map((customer) => `
      <button class="customer-picker-row" type="button" data-wa-pick-customer="${escapeHtml(customer.id)}">
        <span class="wa-avatar">${escapeHtml(waInitials(customer.company))}</span>
        <span><b>${escapeHtml(customer.company)}</b><small>${escapeHtml([customer.contact, customer.country].filter(Boolean).join(" · ") || "客户资料")}</small></span>
      </button>`).join("") : `<div class="empty-cell">没有匹配客户</div>`;
    qsa<HTMLButtonElement>("[data-wa-pick-customer]", list).forEach((button) => {
      button.addEventListener("click", () => {
        const customerId = button.dataset.waPickCustomer || "";
        closeModal();
        void openWhatsAppThread(customerId);
      });
    });
  };
  openModal("新建 WhatsApp 会话", `
    <div class="form-field"><label>客户</label><input id="waCustomerPickerSearch" placeholder="搜索客户或联系人"></div>
    <div class="customer-picker-list" id="waCustomerPickerList"></div>
  `, `<button class="btn" data-modal-close>关闭</button>`);
  renderList();
  qs<HTMLInputElement>("#waCustomerPickerSearch")?.addEventListener("input", (event) => renderList((event.currentTarget as HTMLInputElement).value));
}

async function openWhatsAppThread(customerId: string, quiet = false) {
  if (!customerId) return;
  state.selectedWaCustomerId = customerId;
  renderWhatsAppThreads();
  const layout = qs<HTMLElement>("#whatsapp .wa-layout");
  layout?.classList.add("wa-mobile-chat-open");
  qs<HTMLElement>("#waInfoCol")?.classList.remove("is-open");
  const chat = qs<HTMLElement>("#waChatCol");
  if (chat && !quiet) chat.innerHTML = `<div class="wa-empty"><b>正在读取会话</b></div>`;
  try {
    const data = await api<{ binding: WhatsAppBinding | null; messages: WhatsAppMessage[]; canManage: boolean; customer: WhatsAppCustomerSummary }>(`/api/whatsapp/customers/${encodeURIComponent(customerId)}/messages`);
    state.whatsappMessages = data.messages;
    state.whatsappBinding = data.binding;
    renderWhatsAppChat(data.customer, data.binding, data.messages, data.canManage);
    renderWhatsAppInfo(data.customer, data.binding, data.canManage);
    const thread = state.whatsappThreads.find((item) => item.customerId === customerId);
    if (thread?.unreadCount) {
      thread.unreadCount = 0;
      renderWhatsAppThreads();
      void api(`/api/whatsapp/customers/${encodeURIComponent(customerId)}/read`, { method: "POST" }).catch(() => null);
    }
  } catch (error) {
    if (chat) chat.innerHTML = `<div class="wa-empty"><b>会话读取失败</b><span>${escapeHtml(error instanceof Error ? error.message : "请稍后重试")}</span></div>`;
  }
}

function renderWhatsAppChat(customer: WhatsAppCustomerSummary, binding: WhatsAppBinding | null, messages: WhatsAppMessage[], canManage: boolean) {
  const chat = qs<HTMLElement>("#waChatCol");
  if (!chat) return;
  const bubbles = messages.map((message) => {
    const isChinese = /[一-鿿]/.test(message.content);
    const translated = message.contentTranslated
      ? `<span class="wa-translated">${escapeHtml(message.contentTranslated)}</span>`
      : (!isChinese && message.direction === "inbound" ? `<button class="wa-translate-btn" data-wa-translate="${escapeHtml(message.id)}" type="button">翻译</button>` : "");
    return `<div class="wa-msg ${message.direction === "inbound" ? "in" : "out"} ${message.status === "failed" ? "is-failed" : ""}" data-wa-msg="${escapeHtml(message.id)}">
      ${escapeHtml(message.content)}${translated}
      <span class="wa-time">${escapeHtml(waFormatTime(message.createdAt))}${message.direction === "outbound" ? ` · ${escapeHtml(waStatusLabel(message.status))}` : ""}</span>
    </div>`;
  }).join("");
  const mode = binding?.bindingMode || "manual";
  const integrated = mode !== "manual";
  const connected = mode === "twilio-api" || (mode === "web-scan" && binding?.connectionStatus === "connected");
  const canCompose = canManage && Boolean(binding) && (!integrated || connected);
  const customerRecord = state.customers.find((item) => item.id === customer.id);
  const masterWhatsapp = customerRecord ? customerContactDetails(customerRecord).whatsapp : "";
  const link = whatsAppWebLink(binding?.phoneNumber || masterWhatsapp);
  chat.innerHTML = `
    <div class="wa-chat-head">
      <button class="wa-icon-button wa-mobile-back" id="waMobileBackButton" type="button" title="返回会话" aria-label="返回会话"><svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg></button>
      <span class="wa-avatar">${escapeHtml(waInitials(customer.company))}</span>
      <span class="wa-chat-title"><b>${escapeHtml(customer.company)}</b><span>${escapeHtml(binding?.phoneNumber || masterWhatsapp || "未绑定号码")}</span></span>
      <span class="wa-chat-actions">
        ${link ? `<a class="wa-icon-button wa-open-link" href="${link}" target="_blank" rel="noopener" title="在 WhatsApp 打开" aria-label="在 WhatsApp 打开"><svg viewBox="0 0 24 24"><path d="M14 5h5v5"/><path d="m10 14 9-9"/><path d="M19 13v6H5V5h6"/></svg></a>` : ""}
        <button class="wa-icon-button wa-mobile-info" id="waMobileInfoButton" type="button" title="客户与通道" aria-label="客户与通道"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg></button>
      </span>
    </div>
    <div class="wa-messages" id="waMessages">${bubbles || `<div class="wa-empty"><b>暂无消息</b></div>`}</div>
    <div class="wa-compose">
      <select id="waDirection" ${integrated ? "disabled" : ""}>${integrated ? `<option value="outbound">发送消息</option>` : `<option value="inbound">收到消息</option><option value="outbound">发送消息</option>`}</select>
      <textarea id="waContentInput" placeholder="${!canManage ? "仅客户负责人可发送" : binding ? (canCompose ? "输入消息" : "通道未连接") : "先完成号码绑定"}" ${canCompose ? "" : "disabled"}></textarea>
      <button class="btn" id="waSendButton" type="button" ${canCompose ? "" : "disabled"}>${integrated ? "发送" : "记录"}</button>
    </div>`;
  const messageBox = qs<HTMLElement>("#waMessages", chat);
  if (messageBox) messageBox.scrollTop = messageBox.scrollHeight;
  qsa<HTMLButtonElement>("[data-wa-translate]", chat).forEach((button) => {
    button.addEventListener("click", () => void translateWhatsAppMessage(button.dataset.waTranslate || "", customer.id));
  });
  qs<HTMLButtonElement>("#waSendButton", chat)?.addEventListener("click", () => void addWhatsAppMessage(customer.id));
  qs<HTMLTextAreaElement>("#waContentInput", chat)?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void addWhatsAppMessage(customer.id);
    }
  });
  qs<HTMLButtonElement>("#waMobileBackButton", chat)?.addEventListener("click", () => layoutForWhatsApp()?.classList.remove("wa-mobile-chat-open"));
  qs<HTMLButtonElement>("#waMobileInfoButton", chat)?.addEventListener("click", () => qs<HTMLElement>("#waInfoCol")?.classList.add("is-open"));
}

function layoutForWhatsApp() {
  return qs<HTMLElement>("#whatsapp .wa-layout");
}

function renderWhatsAppInfo(customer: WhatsAppCustomerSummary, binding: WhatsAppBinding | null, canManage: boolean) {
  const info = qs<HTMLElement>("#waInfoCol");
  if (!info) return;
  const mode = binding?.bindingMode || "manual";
  const contact = state.customers.find((item) => item.id === customer.id);
  const details = contact ? customerContactDetails(contact) : { email: "", phone: "", whatsapp: "", wechat: "" };
  const modes = state.whatsappModes;
  const modeOptions: Array<{ id: WhatsAppBindingMode; label: string; available: boolean }> = [
    { id: "manual", label: "人工", available: true },
    { id: "twilio-api", label: "官方 API", available: Boolean(modes?.twilioApi.available) || mode === "twilio-api" },
    { id: "web-scan", label: "测试扫码", available: Boolean(modes?.webScan.available) || mode === "web-scan" }
  ];
  const link = whatsAppWebLink(binding?.phoneNumber || details.whatsapp || "");
  info.innerHTML = `
    <div class="wa-info-head">
      <div><h3>${escapeHtml(customer.company)}</h3><p class="wa-info-sub">${escapeHtml([customer.contact, customer.country].filter(Boolean).join(" · ") || "客户资料")}</p></div>
      <button class="wa-icon-button wa-info-close" id="waInfoCloseButton" type="button" title="关闭" aria-label="关闭"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </div>
    <div class="wa-contact-facts">
      <div class="info"><span>客户号码</span><b>${escapeHtml(binding?.phoneNumber || details.whatsapp || "未绑定")}</b></div>
      <div class="info"><span>联系人</span><b>${escapeHtml(customer.contact || binding?.waProfileName || "未填写")}</b></div>
    </div>
    <div class="wa-channel-panel">
      <label>通道</label>
      <div class="wa-mode-switch">${modeOptions.map((item) => `<button type="button" data-wa-mode="${item.id}" class="${item.id === mode ? "active" : ""}" ${item.available && canManage ? "" : "disabled"}>${item.label}</button>`).join("")}</div>
      <div class="wa-binding-content" id="waBindingModeContent">${renderBindingModeContent(mode, binding, details.whatsapp, canManage)}</div>
    </div>
    <div class="wa-info-footer">
      ${link ? `<a class="btn wa-open-link" href="${link}" target="_blank" rel="noopener">在 WhatsApp 打开</a>` : ""}
      <button class="btn" id="waOpenCustomerButton" type="button">客户全景</button>
    </div>`;
  setupBindingModeListeners(customer.id, binding, details.whatsapp, canManage);
  qs<HTMLButtonElement>("#waInfoCloseButton", info)?.addEventListener("click", () => info.classList.remove("is-open"));
  qs<HTMLButtonElement>("#waOpenCustomerButton", info)?.addEventListener("click", () => {
    if (!contact) return;
    state.selectedCustomerId = contact.id;
    renderCustomerDetailPage(contact);
    activateNavView("customer-detail");
  });
}

function renderBindingModeContent(mode: WhatsAppBindingMode, binding: WhatsAppBinding | null, fallbackPhone = "", canManage = true) {
  const disabled = canManage ? "" : "disabled";
  if (mode === "manual") {
    return `
      <div class="wa-binding-state"><i></i><span>${canManage ? "人工同步" : "仅查看"}</span></div>
      <div class="wa-bind-box">
        <input id="waBindPhone" placeholder="客户 WhatsApp 号码" value="${escapeHtml(binding?.phoneNumber || fallbackPhone)}" ${disabled}>
        <input id="waBindName" placeholder="WhatsApp 昵称" value="${escapeHtml(binding?.waProfileName || "")}" ${disabled}>
        <button class="btn" id="waBindButton" type="button" ${disabled}>保存绑定</button>
      </div>`;
  }
  if (mode === "twilio-api") {
    const available = Boolean(state.whatsappModes?.twilioApi.available);
    return `
      <div class="wa-binding-state ${binding?.connectionStatus === "connected" ? "is-connected" : ""}"><i></i><span>${binding?.connectionStatus === "connected" ? "官方通道已连接" : (available ? "官方通道可配置" : "管理员未配置官方通道")}</span></div>
      <div class="wa-bind-box">
        <input id="waOfficialCustomerPhone" placeholder="客户 WhatsApp 号码" value="${escapeHtml(binding?.phoneNumber || fallbackPhone)}" ${disabled}>
        <input id="waTwilioPhone" placeholder="企业 WhatsApp 发信号码" value="${escapeHtml(binding?.twilioPhoneNumber || "")}" ${disabled}>
        <button class="btn primary" id="waTwilioBindButton" type="button" ${available && canManage ? "" : "disabled"}>连接官方通道</button>
      </div>
      <div class="wa-safety wa-official-note">首次主动联系须使用已审核模板，客户回复后的会话窗口内可发送自由文本。</div>`;
  }
  const connected = binding?.connectionStatus === "connected";
  const pending = binding?.connectionStatus === "qr-pending";
  return `
    <div class="wa-binding-state ${connected ? "is-connected" : ""}"><i></i><span>${connected ? "测试设备已连接" : pending ? "等待扫码" : "测试通道未连接"}</span></div>
    ${connected
      ? `<div class="wa-bind-box"><input id="waWebCustomerPhone" placeholder="客户 WhatsApp 号码" value="${escapeHtml(binding?.phoneNumber || fallbackPhone)}" ${disabled}><button class="btn" id="waDisconnectButton" type="button" ${disabled}>断开测试设备</button></div>`
      : pending
        ? `<div class="wa-qr" id="waQrCodeContainer"><span>正在生成二维码</span></div>`
        : `<div class="wa-bind-box"><input id="waWebCustomerPhone" placeholder="客户 WhatsApp 号码" value="${escapeHtml(binding?.phoneNumber || fallbackPhone)}" ${disabled}><button class="btn" id="waStartScanButton" type="button" ${disabled}>启动测试扫码</button></div>`}
    <div class="wa-safety">非官方协议仅限隔离测试账号，生产环境不可启用。</div>`;
}

function setupBindingModeListeners(customerId: string, binding: WhatsAppBinding | null, fallbackPhone = "", canManage = true) {
  const content = qs<HTMLElement>("#waBindingModeContent");
  qsa<HTMLButtonElement>("[data-wa-mode]", qs<HTMLElement>("#waInfoCol") || document).forEach((button) => {
    button.addEventListener("click", () => {
      const mode = button.dataset.waMode as WhatsAppBindingMode;
      qsa<HTMLButtonElement>("[data-wa-mode]").forEach((item) => item.classList.toggle("active", item === button));
      if (content) content.innerHTML = renderBindingModeContent(mode, binding, fallbackPhone, canManage);
      setupBindingActions(customerId, mode);
    });
  });
  if (!canManage) return;
  setupBindingActions(customerId, binding?.bindingMode || "manual");
}

function setupBindingActions(customerId: string, mode: WhatsAppBindingMode) {
  if (mode === "manual") {
    qs<HTMLButtonElement>("#waBindButton")?.addEventListener("click", () => void bindWhatsAppManual(customerId));
  } else if (mode === "twilio-api") {
    qs<HTMLButtonElement>("#waTwilioBindButton")?.addEventListener("click", () => void bindWhatsAppTwilio(customerId));
  } else {
    qs<HTMLButtonElement>("#waStartScanButton")?.addEventListener("click", () => void startWebScanBinding(customerId));
    qs<HTMLButtonElement>("#waDisconnectButton")?.addEventListener("click", () => void disconnectWebScan(customerId));
  }
}

async function bindWhatsAppManual(customerId: string) {
  const phoneNumber = qs<HTMLInputElement>("#waBindPhone")?.value.trim() || "";
  const waProfileName = qs<HTMLInputElement>("#waBindName")?.value.trim() || "";
  if (phoneNumber.length < 5) { toast("请输入有效的客户号码", "error"); return; }
  try {
    await api(`/api/whatsapp/customers/${encodeURIComponent(customerId)}/binding`, { method: "POST", body: JSON.stringify({ phoneNumber, waProfileName }) });
    await reloadWhatsAppThreads(true);
    await openWhatsAppThread(customerId);
    toast("WhatsApp 号码已绑定");
  } catch (error) {
    toast(error instanceof Error ? error.message : "绑定失败", "error");
  }
}

async function bindWhatsAppTwilio(customerId: string) {
  const phoneNumber = qs<HTMLInputElement>("#waOfficialCustomerPhone")?.value.trim() || "";
  const twilioPhoneNumber = qs<HTMLInputElement>("#waTwilioPhone")?.value.trim() || "";
  if (phoneNumber.length < 5 || twilioPhoneNumber.length < 5) { toast("请填写客户号码和企业发信号码", "error"); return; }
  try {
    await api("/api/whatsapp/binding/twilio/start", { method: "POST", body: JSON.stringify({ customerId, phoneNumber, twilioPhoneNumber }) });
    await reloadWhatsAppThreads(true);
    await openWhatsAppThread(customerId);
    toast("官方通道已连接");
  } catch (error) {
    toast(error instanceof Error ? error.message : "官方通道连接失败", "error");
  }
}

async function startWebScanBinding(customerId: string) {
  const phoneNumber = qs<HTMLInputElement>("#waWebCustomerPhone")?.value.trim() || "";
  if (phoneNumber.length < 5) { toast("请输入客户 WhatsApp 号码", "error"); return; }
  try {
    await api(`/api/whatsapp/customers/${encodeURIComponent(customerId)}/binding`, { method: "POST", body: JSON.stringify({ phoneNumber, waProfileName: "" }) });
    const result = await api<{ clientId: string }>("/api/whatsapp/binding/web-scan/start", { method: "POST", body: JSON.stringify({ customerId }) });
    await openWhatsAppThread(customerId);
    void pollQrCode(result.clientId, customerId);
  } catch (error) {
    toast(error instanceof Error ? error.message : "测试扫码启动失败", "error");
  }
}

async function pollQrCode(clientId: string, customerId: string) {
  const container = qs<HTMLElement>("#waQrCodeContainer");
  if (!container) return;
  const eventSource = new EventSource(`/api/whatsapp/binding/web-scan/qr/${encodeURIComponent(clientId)}`);
  eventSource.onmessage = (event) => {
    const data = JSON.parse(event.data) as { qrDataUrl?: string; timeout?: boolean };
    if (data.qrDataUrl) container.innerHTML = `<img src="${escapeHtml(data.qrDataUrl)}" width="220" height="220" alt="WhatsApp 扫码二维码">`;
    if (data.timeout) {
      eventSource.close();
      container.innerHTML = `<span>二维码已过期</span>`;
    }
  };
  eventSource.onerror = () => {
    eventSource.close();
    if (!container.querySelector("img")) container.innerHTML = `<span>二维码读取失败</span>`;
  };
  let checks = 0;
  const timer = window.setInterval(async () => {
    checks += 1;
    try {
      const result = await api<{ status: string }>(`/api/whatsapp/binding/web-scan/status/${encodeURIComponent(clientId)}`);
      if (result.status === "connected") {
        window.clearInterval(timer);
        eventSource.close();
        await reloadWhatsAppThreads(true);
        await openWhatsAppThread(customerId);
        toast("测试设备已连接");
      } else if (result.status === "error" || checks >= 30) {
        window.clearInterval(timer);
      }
    } catch {
      window.clearInterval(timer);
    }
  }, 2000);
}

async function disconnectWebScan(customerId: string) {
  try {
    await api("/api/whatsapp/binding/web-scan/disconnect", { method: "POST", body: JSON.stringify({ customerId }) });
    await reloadWhatsAppThreads(true);
    await openWhatsAppThread(customerId);
    toast("测试设备已断开");
  } catch (error) {
    toast(error instanceof Error ? error.message : "断开失败", "error");
  }
}

async function reloadWhatsAppModes() {
  try {
    const data = await api<{ modes: WhatsAppModes }>("/api/whatsapp/binding-modes");
    state.whatsappModes = data.modes;
    updateWhatsAppStatus();
  } catch {
    state.whatsappModes = null;
    updateWhatsAppStatus();
  }
}

async function reloadWhatsAppThreads(quiet = false) {
  try {
    const data = await api<{ threads: WhatsAppThread[] }>("/api/whatsapp/threads");
    state.whatsappThreads = data.threads;
    renderWhatsAppThreads();
  } catch (error) {
    if (!quiet) toast(error instanceof Error ? error.message : "WhatsApp 会话加载失败", "error");
  }
}

export async function refreshWhatsAppWorkspace() {
  if (whatsappRefreshing) return;
  whatsappRefreshing = true;
  try {
    await Promise.all([reloadWhatsAppThreads(true), reloadWhatsAppModes()]);
    if (state.selectedWaCustomerId) await openWhatsAppThread(state.selectedWaCustomerId, true);
  } finally {
    whatsappRefreshing = false;
  }
}

export function syncWhatsAppRefresh(active: boolean) {
  window.clearInterval(whatsappRefreshTimer);
  whatsappRefreshTimer = 0;
  if (!active) return;
  whatsappRefreshTimer = window.setInterval(() => void refreshWhatsAppWorkspace(), 12000);
}

async function addWhatsAppMessage(customerId: string) {
  const direction = (qs<HTMLSelectElement>("#waDirection")?.value || "outbound") as "inbound" | "outbound";
  const input = qs<HTMLTextAreaElement>("#waContentInput");
  const content = input?.value.trim() || "";
  if (!content) { toast("请输入消息内容", "error"); return; }
  const button = qs<HTMLButtonElement>("#waSendButton");
  if (button) button.disabled = true;
  try {
    const result = await api<{ delivery: { mode: WhatsAppBindingMode; delivered: boolean } }>(`/api/whatsapp/customers/${encodeURIComponent(customerId)}/messages`, { method: "POST", body: JSON.stringify({ direction, content }) });
    if (input) input.value = "";
    await reloadWhatsAppThreads(true);
    await openWhatsAppThread(customerId, true);
    if (direction === "outbound" && result.delivery.mode !== "manual") {
      toast(result.delivery.delivered ? "消息已发送" : "消息发送失败，已保留失败记录", result.delivery.delivered ? "ok" : "error");
    } else {
      toast("消息已记录");
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "消息处理失败", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function translateWhatsAppMessage(messageId: string, customerId: string) {
  if (!messageId) return;
  try {
    const result = await api<{ skipped?: boolean }>(`/api/whatsapp/messages/${encodeURIComponent(messageId)}/translate`, { method: "POST" });
    if (result.skipped) { toast("中文消息无需翻译"); return; }
    await openWhatsAppThread(customerId, true);
    toast("翻译完成");
  } catch (error) {
    toast(error instanceof Error ? error.message : "翻译失败，请先配置 AI 模型", "error");
  }
}

// ===================== 移植自 GoldenGainCrm 的原生 WhatsApp 扫码/休眠/同步工作台 =====================
let ggWaBound = false;
let ggWaQrTimer = 0;
let ggWaActiveCustomerId = "";

// ===== 接回进度条 =====
type GgWaWake = {
  stage: string; label: string; startedAt: string; elapsedMs: number; percent: number;
  nextAt: string; nextInMs: number; error: string; lastOk: { at: string; ms: number } | null;
};
let ggWaWake: (GgWaWake & { recvAt: number }) | null = null;
let ggWaWakePrevStage = "";
let ggWaWakeSuccess: { until: number; secs: number } | null = null;
let ggWaWakeTicker = 0;
let ggWaWakeBusy = false;
const GG_WA_WAKE_ACTIVE = ["probing", "launching", "authenticated", "syncing", "scheduled"];
const GG_WA_WAKE_STEPS: Array<[string, string]> = [
  ["probing", "检测网络"], ["launching", "启动浏览器"], ["authenticated", "验证登录"], ["syncing", "同步会话"], ["connected", "已连接"]
];
function paintGgWaWake(wake: GgWaWake | null | undefined): void {
  if (wake === undefined) return;
  const prev = ggWaWakePrevStage;
  if (wake && wake.stage === "connected" && prev && prev !== "connected" && prev !== "idle") {
    const secs = wake.lastOk ? Math.max(1, Math.round(wake.lastOk.ms / 1000)) : 0;
    ggWaWakeSuccess = { until: Date.now() + 8000, secs };
    toast(secs ? `WhatsApp 已重新连接（用时 ${secs} 秒）` : "WhatsApp 已重新连接", "ok");
  }
  ggWaWakePrevStage = wake?.stage || "";
  ggWaWake = wake ? { ...wake, recvAt: Date.now() } : null;
  renderGgWaWakeBar();
  if (!ggWaWakeTicker) ggWaWakeTicker = window.setInterval(renderGgWaWakeBar, 1000);
}
function renderGgWaWakeBar(): void {
  const bar = qs<HTMLElement>("#ggWaWakeBar");
  if (!bar) return;
  const w = ggWaWake;
  const now = Date.now();
  const since = w ? now - w.recvAt : 0;
  const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));
  const retryBtn = `<button type="button" class="gg-wa-wake-btn" data-gg-wake="retry" ${ggWaWakeBusy ? "disabled" : ""}>${ggWaWakeBusy ? "检测中…" : "立即重试"}</button>`;
  let cls = "";
  let html = "";
  if (!w || w.stage === "idle" || w.stage === "connected") {
    if (ggWaWakeSuccess && now < ggWaWakeSuccess.until) {
      cls = "is-ok";
      html = `<span class="gg-wa-wake-msg"><b>✓ 已重新连接</b>${ggWaWakeSuccess.secs ? ` · 用时 ${ggWaWakeSuccess.secs} 秒` : ""} · 正在补齐断线期间的消息</span>`;
    } else {
      bar.hidden = true;
      return;
    }
  } else if (GG_WA_WAKE_ACTIVE.includes(w.stage)) {
    const order = GG_WA_WAKE_STEPS.map((s) => s[0]);
    const curIdx = w.stage === "scheduled" ? 0 : order.indexOf(w.stage);
    const steps = GG_WA_WAKE_STEPS.slice(0, 4).map(([key, label], i) => {
      const state = i < curIdx ? "is-done" : i === curIdx ? "is-cur" : "";
      const text = key === "syncing" && w.stage === "syncing" && w.percent ? `${label} ${w.percent}%` : label;
      return `<span class="gg-wa-wake-step ${state}"><i>${state === "is-done" ? "✓" : ""}</i>${text}</span>`;
    }).join("");
    const elapsed = secs(w.elapsedMs + since);
    const typical = w.lastOk ? ` · 上次 ${secs(w.lastOk.ms)} 秒` : "";
    const wait = w.stage === "scheduled" ? `${secs(w.nextInMs - since)} 秒后开始${w.label ? `（${w.label}）` : ""}` : `已用 ${elapsed} 秒${typical}`;
    const slow = w.stage !== "scheduled" && elapsed > 60
      ? `<span class="gg-wa-wake-hint">比平时慢，多半是网络慢。不用操作，超过 3 分钟会自动重来，登录信息不会丢。</span>` : "";
    html = `<span class="gg-wa-wake-msg"><b>正在接回 WhatsApp</b></span><span class="gg-wa-wake-steps">${steps}</span><span class="gg-wa-wake-meta">${wait}</span>${slow}`;
  } else if (w.stage === "waiting_network") {
    cls = "is-warn";
    html = `<span class="gg-wa-wake-msg"><b>网络不通，等网络恢复</b> · ${escapeHtml(w.error || "连不上 WhatsApp")}。恢复后会自动接回，不用重新扫码。</span>
      <span class="gg-wa-wake-meta">${secs(w.nextInMs - since)} 秒后再检测 ${retryBtn}</span>`;
  } else if (w.stage === "failed") {
    cls = "is-warn";
    html = `<span class="gg-wa-wake-msg"><b>这次没接上</b> · ${escapeHtml(w.error || "原因未知")}</span>
      <span class="gg-wa-wake-meta">${w.nextInMs ? `${secs(w.nextInMs - since)} 秒后自动重试` : "马上自动重试"} ${retryBtn}</span>`;
  } else if (w.stage === "needs_scan") {
    cls = "is-bad";
    html = `<span class="gg-wa-wake-msg"><b>需要重新扫码</b> · ${escapeHtml(w.error || "WhatsApp 不再接受旧的登录信息")}</span>
      <span class="gg-wa-wake-meta"><button type="button" class="gg-wa-wake-btn" data-gg-wake="scan">扫码重新登录</button></span>`;
  } else {
    bar.hidden = true;
    return;
  }
  bar.className = `gg-wa-wakebar ${cls}`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
  bar.hidden = false;
}
function bindGgWaWakeBar(): void {
  const bar = qs<HTMLElement>("#ggWaWakeBar");
  if (!bar || bar.dataset.bound) return;
  bar.dataset.bound = "1";
  bar.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-gg-wake]");
    if (!btn) return;
    if (btn.dataset.ggWake === "scan") { qs<HTMLButtonElement>("#ggWaStartScanBtn")?.click(); return; }
    if (ggWaWakeBusy) return;
    ggWaWakeBusy = true;
    renderGgWaWakeBar();
    try {
      const r = await api<{ ok: boolean; message?: string; wake?: GgWaWake }>("/api/whatsapp/gg/recover", { method: "POST" });
      if (r.wake) paintGgWaWake(r.wake);
      toast(r.message || "正在接回…");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      ggWaWakeBusy = false;
      renderGgWaWakeBar();
      void refreshGgWaStatus();
    }
  });
}

interface GgWaStatusResponse {
  mode: string;
  status: string;
  liveStatus: string;
  waking: boolean;
  hibernated: boolean;
  phoneNumber: string;
  clientId: string;
  proxyUrl: string;
  serverHealth?: { totalMb: number; availableMb: number; level: string; advice: string; activeWaClients: number };
  diagnostics?: {
    network?: { ok: boolean; checkedAt: string; error: string };
    wake?: GgWaWake;
    status: string;
    hasSavedSession: boolean;
    lastDisconnect: { at: string; reason: string; kind: string } | null;
    autoRestore: { attempts: number; nextAt: string | null; lastError: string } | null;
    quarantined: number;
  } | null;
  lastDisconnectAt?: string;
  lastDisconnectReason?: string;
  lastDisconnectKind?: string;
  quarantinedSessions?: number;
}

// ── 静默预唤醒 ────────────────────────────────────────────────────────────────
// 目标：「用的时候立即可用」。冷启动要 8-15 秒，所以不能等用户点开聊天才发现要唤醒——
// 应用一登录、进入 WhatsApp 视图时就先在后台把 Chrome 会话拉起来，把等待藏在用户操作之前。
// 三层保护：① 已连接直接跳过（幂等）；② 30 秒节流（状态轮询/多次切视图不重复打接口）；
// ③ 只唤醒「登录态还在、只是休眠/断连」的会话；需要重新扫码的不自动唤，交给用户。
let ggWaLastWarmAt = 0;
let ggWaWarmInFlight = false;
const GG_WA_WARM_COOLDOWN_MS = 30_000;

// ── 在线保活看门狗 ────────────────────────────────────────────────────────────
// 目标：「网页登录着，WhatsApp 就一直可用，不用手动点「立即恢复」」。
// 运行中断线（代理抖动 / Chrome 崩溃 / 手机短暂离线）时自动免扫码接回，把用户从反复点恢复里解放出来。
// 与后端自愈、与上面的进入视图预唤醒并存但互不打架：
//  - 周期 45 秒，比进入视图的 30 秒节流更长，避免高频打接口；
//  - 只在「已绑定 web-scan + 掉线 + 非唤醒中 + 非休眠 + 登录态未被拒」时才动手；
//  - 只动可见页面，切到别的标签页不折腾；复用 in-flight 防重入。
let ggWaKeepAliveTimer = 0;
let ggWaKeepAliveInFlight = false;
const GG_WA_KEEPALIVE_INTERVAL_MS = 20_000;

async function ggWaKeepAliveTick(): Promise<void> {
  // 登录着就保持连接：页面在后台也照样保活（不再跳过隐藏标签页）
  if (ggWaKeepAliveInFlight || !document.body.classList.contains("is-authenticated")) return;
  ggWaKeepAliveInFlight = true;
  try {
    const st = await api<GgWaStatusResponse>("/api/whatsapp/gg/status");
    // 只看 web-scan 已绑定、但实时连接掉线的会话
    if (st.mode !== "web-scan" || st.status !== "connected") return;
    if (st.liveStatus === "connected") return;
    if (st.waking) return; // 后端正在接回，别插手
    const kind = st.diagnostics?.lastDisconnect?.kind || st.lastDisconnectKind || "";
    if (kind === "reauth_required" || kind === "tos_block" || kind === "device_logout") return; // 要重扫，自动接不回
    // 登录态已被隔离到 quarantine 时 /wake 无能为力（它只认主目录里的 session），
    // 走 /recover 才能从隔离区捞回；否则用更轻的 /wake。
    const quarantined = Number(st.quarantinedSessions || st.diagnostics?.quarantined || 0);
    const hasSession = st.diagnostics?.hasSavedSession !== false;
    if (!hasSession && quarantined > 0) {
      await api("/api/whatsapp/gg/recover", { method: "POST" });
    } else {
      await api("/api/whatsapp/gg/wake", { method: "POST" });
    }
  } catch {
    // 保活是尽力而为：网络抖动 / 后端重启时静默失败，下个周期再来，不打扰用户。
  } finally {
    ggWaKeepAliveInFlight = false;
  }
}

/** 启动在线保活看门狗（幂等），工作台初始化时调用；页面不可见时自动跳过。 */
export function startGgWaKeepAlive(): void {
  if (ggWaKeepAliveTimer) return;
  ggWaKeepAliveTimer = window.setInterval(() => void ggWaKeepAliveTick(), GG_WA_KEEPALIVE_INTERVAL_MS);
}

/** 停止看门狗（预留：退出登录 / 切走模块时可清理）。 */
export function stopGgWaKeepAlive(): void {
  if (ggWaKeepAliveTimer) {
    window.clearInterval(ggWaKeepAliveTimer);
    ggWaKeepAliveTimer = 0;
  }
}

export async function warmUpGgWaConnection(force = false): Promise<boolean> {
  if (ggWaWarmInFlight) return false;
  const now = Date.now();
  if (!force && now - ggWaLastWarmAt < GG_WA_WARM_COOLDOWN_MS) return false;
  ggWaLastWarmAt = now;
  ggWaWarmInFlight = true;
  try {
    const st = await api<GgWaStatusResponse>("/api/whatsapp/gg/status");
    // 真正活着：什么都不用做
    if (st.liveStatus === "connected" && !st.hibernated) return false;
    // 没绑定 / 登录态被拒（要重扫）：自动唤醒无意义
    if (st.mode !== "web-scan" || st.status !== "connected") return false;
    if (st.diagnostics?.lastDisconnect?.kind === "reauth_required") return false;
    // 不用 hasSavedSession 诊断字段再挡一道：它在断连瞬间可能还没刷新，
    // 而后端 /wake 内部本就会检查磁盘登录态、没有就安全地什么都不做。宁可多打一次。
    // 后端有低内存守卫，唤醒失败是可预期的；这里静默，不弹 toast 打扰用户。
    await api("/api/whatsapp/gg/wake", { method: "POST" });
    return true;
  } catch {
    return false;
  } finally {
    ggWaWarmInFlight = false;
  }
}

/** 把后端的断开类别翻成人话，别让用户看到 UNPAIRED / REAUTH_REQUIRED 这种码 */
function ggWaDisconnectText(kind: string, reason: string): string {
  if (kind === "device_logout") return "手机端已退出该设备";
  if (kind === "tos_block") return "账号被 WhatsApp 限制";
  if (kind === "reauth_required") return "需要重新认证";
  if (/timeout/i.test(reason)) return "连接超时";
  if (/network|ECONN|ETIMEDOUT|socket/i.test(reason)) return "网络中断";
  return "连接中断";
}

function stopGgWaQrPolling() {
  if (ggWaQrTimer) {
    window.clearInterval(ggWaQrTimer);
    ggWaQrTimer = 0;
  }
}

async function refreshGgWaStatus() {
  try {
    const st = await api<GgWaStatusResponse>("/api/whatsapp/gg/status");
    bindGgWaWakeBar();
    paintGgWaWake(st.mode === "web-scan" && st.status === "connected" ? (st.diagnostics?.wake || null) : null);
    const statusText = qs<HTMLElement>("#ggWaStatusText");
    const healthBadge = qs<HTMLElement>("#ggWaHealthBadge");
    const proxyInput = qs<HTMLInputElement>("#ggWaProxyInput");
    const discBtn = qs<HTMLButtonElement>("#ggWaDisconnectBtn");
    if (proxyInput && !proxyInput.value && st.proxyUrl) proxyInput.value = st.proxyUrl;
    // 断线原因是「登录态被 WhatsApp 拒绝」时，免扫码恢复必然失败（实测每次都是回一张二维码），
    // 所以主入口应该是扫码，而不是让用户反复点一个注定失败的按钮。
    const needsScan =
      st.mode === "web-scan" &&
      st.status === "connected" &&
      st.liveStatus !== "connected" &&
      !st.waking &&
      st.diagnostics?.lastDisconnect?.kind === "reauth_required";
    const dot = qs<HTMLElement>("#ggWaDot");
    if (dot) {
      const linkLost = st.status === "connected" && st.liveStatus !== "connected" && !st.waking;
      const wakeActive = GG_WA_WAKE_ACTIVE.includes(st.diagnostics?.wake?.stage || "");
      dot.className = `gg-wa-dot ${st.status === "connected" && st.liveStatus === "connected" ? "is-online" : (st.waking || wakeActive || st.status === "qr-pending") ? "is-warn" : linkLost ? "is-down" : ""}`;
    }
    if (statusText) {
      if (st.status === "connected" && st.liveStatus === "connected") {
        statusText.textContent = `已连接：${st.phoneNumber || "WhatsApp Web"}`;
      } else if (st.status === "connected" && st.diagnostics?.network && !st.diagnostics.network.ok) {
        // 网络本身不通（代理 / VPN 挂了）：说清楚是网络问题，网络一恢复后台会在 15 秒内自动接回
        statusText.textContent = "网络不通，恢复后自动接回";
        statusText.title = st.diagnostics.network.error || "连不上 WhatsApp";
      } else if (st.waking || GG_WA_WAKE_ACTIVE.includes(st.diagnostics?.wake?.stage || "")) {
        statusText.textContent = "正在接回，进度见下方…";
      } else if (st.status === "qr-pending") {
        statusText.textContent = "等待手机扫码确认…";
      } else if (needsScan) {
        statusText.textContent = "登录态已被 WhatsApp 拒绝，需要用手机扫码重新关联";
      } else if (st.status === "connected" && st.lastDisconnectAt) {
        // 关键分支：数据库仍是「已绑定」，但浏览器会话不在了 —— 以前这里落到「未扫码绑定」，
        // 用户看到的却是绿点还在，以为一切正常，实际已经收不到消息。现在明确说清「断了、在自愈」。
        const label = ggWaDisconnectText(st.lastDisconnectKind || "", st.lastDisconnectReason || "");
        statusText.textContent = `连接已断（${label}），正在自动恢复`;
      } else {
        statusText.textContent = "未扫码绑定";
      }
    }
    const discHint = qs<HTMLElement>("#ggWaDiscHint");
    const detailMenu = qs<HTMLElement>("#ggWaDetailMenu");
    if (discHint) {
      const d = st.diagnostics;
      const disconnected = st.status === "connected" && st.liveStatus !== "connected" && !st.waking;
      if (disconnected && d?.lastDisconnect) {
        const at = new Date(d.lastDisconnect.at);
        const hhmm = Number.isFinite(at.getTime())
          ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`
          : "";
        const tries = d.autoRestore?.attempts || 0;
        const err = d.autoRestore?.lastError ? ` · 上次失败：${d.autoRestore.lastError}` : "";
        discHint.hidden = false;
        if (detailMenu) detailMenu.hidden = false;
        const keepNote = d.lastDisconnect.kind === "reauth_required"
          ? "登录态没删，但 WhatsApp 已拒绝，通常需要重新扫码（也可先点「免扫码恢复」再试一次）"
          : d.hasSavedSession
            ? "登录态已保留，本次不用重扫"
            : "登录态已丢失，需要重新扫码";
        discHint.textContent = `上次断开 ${hhmm}（${ggWaDisconnectText(d.lastDisconnect.kind, d.lastDisconnect.reason)}）· ${keepNote} · 已自动重试 ${tries} 次${err}`;
        discHint.title = `${d.lastDisconnect.reason || ""}${d.hasSavedSession ? "｜登录态仍在，可免扫码恢复" : "｜登录态已丢失，需要重新扫码"}`;
      } else {
        discHint.hidden = true;
        discHint.textContent = "";
        if (detailMenu) detailMenu.hidden = true;
      }
    }
    const recoverBtn = qs<HTMLButtonElement>("#ggWaRecoverBtn");
    const topRecoverBtn = qs<HTMLButtonElement>("#ggWaTopRecoverBtn");
    const canRecover =
      st.mode === "web-scan" &&
      st.status === "connected" &&
      st.liveStatus !== "connected" &&
      !st.waking &&
      !needsScan &&
      (Boolean(st.diagnostics?.hasSavedSession) || Number(st.quarantinedSessions || 0) > 0);
    if (recoverBtn) recoverBtn.hidden = !canRecover;
    if (topRecoverBtn) {
      // 一个按钮两种语义：能免扫码接回就走恢复，被拒绝就直达扫码，别让用户猜。
      topRecoverBtn.hidden = !(canRecover || needsScan);
      topRecoverBtn.dataset.action = needsScan ? "scan" : "recover";
      topRecoverBtn.textContent = needsScan ? "扫码重新登录" : "立即恢复";
      topRecoverBtn.title = needsScan
        ? "WhatsApp 已拒绝旧登录态，用手机扫码重新关联（约 40 秒出二维码）"
        : "登录态还在，免扫码接回会话";
    }
    if (healthBadge && st.serverHealth) {
      healthBadge.textContent = `可用内存 ${st.serverHealth.availableMb} MB · 活跃会话 ${st.serverHealth.activeWaClients}`;
      healthBadge.title = st.serverHealth.advice;
      healthBadge.className = `badge ${st.serverHealth.level === "danger" ? "red" : st.serverHealth.level === "warn" ? "amber" : "green"}`;
    }
    if (discBtn) discBtn.hidden = st.mode === "unbound";
    paintWaNavUnread(waNavUnreadValue, st.mode === "web-scan" && st.status === "connected"
      ? (st.liveStatus === "connected" ? "online" : st.waking || st.liveStatus === "authenticating" ? "connecting" : "offline")
      : "unbound");
  } catch {
    const statusText = qs<HTMLElement>("#ggWaStatusText");
    if (statusText) statusText.textContent = "WhatsApp 状态读取失败";
  }
}

// 头像色板：低饱和同色系（青灰 / 蓝灰 / 暖灰 / 梅灰 / 石墨），靠明度与轻微色相区分，
// 不再用黄/粉/紫/亮绿那种彩虹轮转，视觉上更像 WhatsApp 的克制灰阶。
// 头像配色：Telegram 的七色渐变（高饱和底 + 白字），不再是原来那套灰扑扑的浅底深字。
// 只借「渐变 + 白字」这套手法，色值按 Telegram 头像调色板取自视觉参考。
const GG_AVATAR_STYLES = [
  "background:linear-gradient(135deg,#ff885e,#ff516a);color:#fff;",
  "background:linear-gradient(135deg,#ffcd6a,#ffa85c);color:#fff;",
  "background:linear-gradient(135deg,#82b1ff,#665fff);color:#fff;",
  "background:linear-gradient(135deg,#a0de7e,#54cb68);color:#fff;",
  "background:linear-gradient(135deg,#53edd6,#28c9b7);color:#fff;",
  "background:linear-gradient(135deg,#72d5fd,#2a9ef1);color:#fff;",
  "background:linear-gradient(135deg,#e0a2f3,#d669ed);color:#fff;"
];

function ggAvatarStyle(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i += 1) h = ((h << 5) - h + name.charCodeAt(i)) | 0;
  return GG_AVATAR_STYLES[Math.abs(h) % GG_AVATAR_STYLES.length];
}

const GG_PHONE_TZ_PREFIXES: Array<[string, string, string]> = [
  ["852", "Asia/Hong_Kong", "中国香港"],
  ["853", "Asia/Macau", "中国澳门"],
  ["886", "Asia/Taipei", "中国台湾"],
  ["971", "Asia/Dubai", "阿联酋"],
  ["966", "Asia/Riyadh", "沙特"],
  ["992", "Asia/Dushanbe", "塔吉克斯坦"],
  ["254", "Africa/Nairobi", "肯尼亚"],
  ["212", "Africa/Casablanca", "摩洛哥"],
  ["264", "Africa/Windhoek", "纳米比亚"],
  ["234", "Africa/Lagos", "尼日利亚"],
  ["86", "Asia/Shanghai", "中国"],
  ["60", "Asia/Kuala_Lumpur", "马来西亚"],
  ["65", "Asia/Singapore", "新加坡"],
  ["81", "Asia/Tokyo", "日本"],
  ["82", "Asia/Seoul", "韩国"],
  ["66", "Asia/Bangkok", "泰国"],
  ["84", "Asia/Ho_Chi_Minh", "越南"],
  ["62", "Asia/Jakarta", "印尼"],
  ["63", "Asia/Manila", "菲律宾"],
  ["91", "Asia/Kolkata", "印度"],
  ["61", "Australia/Sydney", "澳大利亚"],
  ["44", "Europe/London", "英国"],
  ["49", "Europe/Berlin", "德国"],
  ["33", "Europe/Paris", "法国"],
  ["34", "Europe/Madrid", "西班牙"],
  ["39", "Europe/Rome", "意大利"],
  ["31", "Europe/Amsterdam", "荷兰"],
  ["46", "Europe/Stockholm", "瑞典"],
  ["48", "Europe/Warsaw", "波兰"],
  ["90", "Europe/Istanbul", "土耳其"],
  ["20", "Africa/Cairo", "埃及"],
  ["27", "Africa/Johannesburg", "南非"],
  ["55", "America/Sao_Paulo", "巴西"],
  ["52", "America/Mexico_City", "墨西哥"],
  ["7", "Europe/Moscow", "俄罗斯"],
  ["1", "America/New_York", "北美"]
];

function resolveCustomerTimeZone(country: string, phone: string): { tz: string; region: string } | null {
  const raw = String(phone || "").trim();
  const digits = raw.replace(/[^0-9]/g, "");
  // 中国大陆 11 位手机号（不带 +1 前缀的 13x~19x）优先归属中国，避免误判为北美 +1
  if (!raw.startsWith("+1") && /^1[3-9]\d{9}$/.test(digits)) {
    return { tz: "Asia/Shanghai", region: "中国" };
  }
  if (digits.length >= 6) {
    for (const [prefix, tz, region] of GG_PHONE_TZ_PREFIXES) {
      if (digits.startsWith(prefix)) return { tz, region };
    }
  }
  const c = String(country || "").toLowerCase();
  if (/瑞典|sweden/.test(c)) return { tz: "Europe/Stockholm", region: "瑞典" };
  if (/美|usa|united states|加拿大|canada/.test(c)) return { tz: "America/New_York", region: "美国" };
  if (/日本|japan/.test(c)) return { tz: "Asia/Tokyo", region: "日本" };
  if (/阿联酋|uae|迪拜|dubai/.test(c)) return { tz: "Asia/Dubai", region: "阿联酋" };
  if (/德|germany/.test(c)) return { tz: "Europe/Berlin", region: "德国" };
  if (/法|france/.test(c)) return { tz: "Europe/Paris", region: "法国" };
  if (/英|uk|britain/.test(c)) return { tz: "Europe/London", region: "英国" };
  if (/西班|spain/.test(c)) return { tz: "Europe/Madrid", region: "西班牙" };
  if (/中|china/.test(c)) return { tz: "Asia/Shanghai", region: "中国" };
  if (/澳|australia/.test(c)) return { tz: "Australia/Sydney", region: "澳大利亚" };
  if (/巴西|brazil/.test(c)) return { tz: "America/Sao_Paulo", region: "巴西" };
  if (/俄|russia/.test(c)) return { tz: "Europe/Moscow", region: "俄罗斯" };
  return null;
}

function formatWorldClockText(tz: string): { icon: string; hhmm: string; isDay: boolean } {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }).formatToParts(new Date());
    const hh = Number(parts.find((p) => p.type === "hour")?.value || "0");
    const mm = parts.find((p) => p.type === "minute")?.value || "00";
    const isDay = hh >= 8 && hh < 20;
    return {
      icon: isDay ? "☀️" : "🌙",
      hhmm: `${String(hh).padStart(2, "0")}:${mm}`,
      isDay
    };
  } catch {
    return { icon: "🕒", hhmm: "--:--", isDay: true };
  }
}

let ggWaClockTimer: number | null = null;

function ensureGgWaClockTicker() {
  if (ggWaClockTimer) return;
  ggWaClockTimer = window.setInterval(() => {
    const grid = qs<HTMLElement>("#ggWaChatGrid");
    if (!grid || grid.offsetParent === null) return;
    qsa<HTMLElement>("[data-gg-clock-tz]", grid).forEach((el) => {
      const tz = el.dataset.ggClockTz || "";
      if (!tz) return;
      const t = formatWorldClockText(tz);
      el.textContent = `${t.icon} ${t.hhmm}`;
    });
  }, 30000);
}

interface GgWaThreadItem {
  customerId: string;
  company: string;
  contact: string;
  country: string;
  whatsapp: string;
  phone: string;
  stage: string;
  grade: string;
  messageCount: number;
  unreadCount?: number;
  lastMessageText: string;
  lastMessageAt: string;
  lastDirection: "inbound" | "outbound";
  lastStatus?: string;
}

let ggWaThreadsCache: GgWaThreadItem[] = [];
let ggWaListMode: "chats" | "customers" = "chats";
let ggWaUnreadOnly = false;
let ggWaQuotedMsg: { id: string; waMessageId: string; senderName: string; preview: string } | null = null;

// ── 聊天窗口里的 Bot 草稿 ───────────────────────────────────────────────────
// 自动回复在「先出草稿」模式下生成的回复，以前只在自动回复页面里能看到，业务员聊天时根本不知道有。
// 现在直接挂在输入框上方：填入修改 / 直接发送（业务员亲手点的才发）/ 忽略。
let ggWaBotDraft: { id: string; replyText: string; customerId: string } | null = null;
let ggWaBotDraftInFlight = false;
async function loadGgWaBotDraft(customerId: string) {
  const bar = qs<HTMLElement>("#ggWaBotDraftBar");
  if (!bar || !customerId || ggWaBotDraftInFlight) return;
  ggWaBotDraftInFlight = true;
  try {
    const res = await api<{ entry: { id: string; replyText: string; reason?: string; at?: string } | null }>(`/api/auto-reply/customers/${encodeURIComponent(customerId)}/draft`);
    if (customerId !== ggWaActiveCustomerId) return;
    ggWaBotDraft = res.entry ? { id: res.entry.id, replyText: res.entry.replyText, customerId } : null;
    bar.hidden = !ggWaBotDraft;
    if (ggWaBotDraft) {
      const textEl = qs<HTMLElement>("#ggWaBotDraftText");
      const metaEl = qs<HTMLElement>("#ggWaBotDraftMeta");
      if (textEl) textEl.textContent = ggWaBotDraft.replyText;
      if (metaEl) metaEl.textContent = res.entry?.at ? waFormatTime(res.entry.at) : "";
    }
  } catch {
    bar.hidden = true;
  } finally {
    ggWaBotDraftInFlight = false;
  }
}
function bindGgWaBotDraftBar() {
  const bar = qs<HTMLElement>("#ggWaBotDraftBar");
  if (!bar || bar.dataset.bound) return;
  bar.dataset.bound = "1";
  bar.addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-gg-bot-draft]");
    if (!btn || !ggWaBotDraft) return;
    const draft = ggWaBotDraft;
    const action = btn.dataset.ggBotDraft;
    if (action === "edit") {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (input) {
        input.value = draft.replyText;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
      }
      bar.hidden = true;
      void api(`/api/auto-reply/entries/${encodeURIComponent(draft.id)}/dismiss`, { method: "POST" }).catch(() => {});
      ggWaBotDraft = null;
      return;
    }
    btn.disabled = true;
    try {
      if (action === "send") {
        const r = await api<{ ok: boolean; detail?: string }>(`/api/auto-reply/entries/${encodeURIComponent(draft.id)}/send`, { method: "POST" });
        if (!r.ok) throw new Error(r.detail || "发送失败");
        toast("Bot 草稿已发送", "ok");
        ggWaLastMsgSig = "";
        void loadGgWaMessages(draft.customerId, true);
      } else {
        await api(`/api/auto-reply/entries/${encodeURIComponent(draft.id)}/dismiss`, { method: "POST" });
      }
      ggWaBotDraft = null;
      bar.hidden = true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      btn.disabled = false;
    }
  });
}

function renderGgWaQuoteBar() {
  const bar = qs<HTMLElement>("#ggWaQuoteBar");
  const senderEl = qs<HTMLElement>("#ggWaQuoteSender");
  const textEl = qs<HTMLElement>("#ggWaQuoteText");
  if (!bar) return;
  if (!ggWaQuotedMsg) {
    bar.hidden = true;
    bar.style.display = "none";
    return;
  }
  if (senderEl) senderEl.textContent = `回复 ${ggWaQuotedMsg.senderName}`;
  if (textEl) textEl.textContent = ggWaQuotedMsg.preview;
  bar.hidden = false;
  bar.style.display = "flex";
}

/* --------------------------------------------------------------------------
 * 媒体气泡的运行时增强：语音波形、视频封面、图片/视频灯箱
 * 渲染阶段只出骨架（data-gg-voice / data-gg-lightbox），真正的取流、解码、
 * 播放控制都在这里挂，避免把 async 逻辑塞进字符串拼接。
 * ------------------------------------------------------------------------ */

type WaMediaResolver = (url: string) => Promise<string>;

/** 正在播放的那条语音，保证同一时刻只有一个声音 */
let ggWaActiveAudio: HTMLAudioElement | null = null;

function waMmSs(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "--:--";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** 解码音频取峰值，渲染成 WhatsApp 那种竖条波形；解码失败就退化成正弦条 */
async function waPeaksFromBlob(src: string, bars: number): Promise<number[]> {
  const fallback = Array.from({ length: bars }, (_, i) => 0.28 + 0.55 * Math.abs(Math.sin(i * 1.7)));
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return fallback;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctor();
    const raw = await fetch(src).then((r) => r.arrayBuffer());
    const decoded = await ctx.decodeAudioData(raw);
    const data = decoded.getChannelData(0);
    const block = Math.max(1, Math.floor(data.length / bars));
    const peaks: number[] = [];
    for (let i = 0; i < bars; i++) {
      let peak = 0;
      const from = i * block;
      // 每段按 64 采样抽点，够表达包络又不至于卡主线程
      for (let j = 0; j < block; j += 64) {
        const v = Math.abs(data[from + j] || 0);
        if (v > peak) peak = v;
      }
      peaks.push(peak);
    }
    const max = Math.max(...peaks, 0.0001);
    return peaks.map((p) => Math.max(0.14, Math.min(1, p / max)));
  } catch {
    return fallback;
  } finally {
    void ctx?.close().catch(() => {});
  }
}

function mountGgWaVoicePlayers(box: HTMLElement, resolve: WaMediaResolver) {
  qsa<HTMLElement>("[data-gg-voice]", box).forEach((host) => {
    const url = host.dataset.ggVoice || "";
    if (!url || host.dataset.ggVoiceReady) return;
    host.dataset.ggVoiceReady = "1";
    const btn = host.querySelector<HTMLButtonElement>("[data-gg-voice-toggle]");
    const wave = host.querySelector<HTMLElement>("[data-gg-voice-wave]");
    const durEl = host.querySelector<HTMLElement>("[data-gg-voice-dur]");
    if (!btn || !wave) return;
    void resolve(url).then(async (src) => {
      const audio = new Audio(src);
      audio.preload = "metadata";
      const peaks = await waPeaksFromBlob(src, 30);
      wave.innerHTML = peaks.map((p) => `<i style="height:${Math.round(p * 100)}%"></i>`).join("");
      const bars = Array.from(wave.querySelectorAll<HTMLElement>("i"));
      const paint = (ratio: number) => {
        const upto = Math.round(bars.length * ratio);
        bars.forEach((b, i) => { b.style.background = i < upto ? "var(--gg-wa-voice-on)" : "var(--gg-wa-voice-off)"; });
      };
      paint(0);
      const syncDuration = () => {
        if (durEl && Number.isFinite(audio.duration) && audio.duration > 0) durEl.textContent = waMmSs(audio.duration);
      };
      audio.addEventListener("loadedmetadata", syncDuration);
      audio.addEventListener("durationchange", syncDuration);
      // 有些 webm/opus 分段录音只在真正开始缓冲后才给出时长，metadata 阶段拿不到
      audio.addEventListener("canplay", syncDuration);
      audio.load();
      audio.addEventListener("timeupdate", () => {
        if (audio.duration > 0) paint(audio.currentTime / audio.duration);
      });
      const setPlaying = (playing: boolean) => host.classList.toggle("is-playing", playing);
      audio.addEventListener("play", () => setPlaying(true));
      audio.addEventListener("pause", () => setPlaying(false));
      audio.addEventListener("ended", () => { setPlaying(false); paint(0); audio.currentTime = 0; });
      audio.addEventListener("error", () => {
        host.classList.add("is-broken");
        if (durEl) durEl.textContent = "无法播放";
      });
      btn.addEventListener("click", () => {
        if (audio.paused) {
          if (ggWaActiveAudio && ggWaActiveAudio !== audio) ggWaActiveAudio.pause();
          ggWaActiveAudio = audio;
          void audio.play().catch(() => { host.classList.add("is-broken"); });
        } else {
          audio.pause();
        }
      });
      wave.addEventListener("click", (ev) => {
        const rect = wave.getBoundingClientRect();
        if (!rect.width || !audio.duration) return;
        const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
        audio.currentTime = ratio * audio.duration;
        paint(ratio);
      });
    }).catch(() => {
      host.classList.add("is-broken");
      if (durEl) durEl.textContent = "无法播放";
    });
  });
}

/** 视频气泡：等首帧可用后挑一个靠前的时间点，避免封面是纯黑 */
function mountGgWaVideoPosters(box: HTMLElement) {
  qsa<HTMLVideoElement>(".gg-wa-video-frame video", box).forEach((video) => {
    const seek = () => {
      try {
        if (video.currentTime < 0.01) video.currentTime = Math.min(0.3, (video.duration || 1) / 4);
      } catch { /* 元数据还没好就算了，保持首帧 */ }
    };
    if (video.readyState >= 2) seek();
    else video.addEventListener("loadeddata", seek, { once: true });
  });
}

/** 图片 / 视频灯箱：深色全屏，和 WhatsApp Web 点开媒体的观感一致 */
function openGgWaMediaLightbox(kind: "image" | "video", rawUrl: string, resolve: WaMediaResolver) {
  if (!rawUrl) return;
  void resolve(rawUrl).then((src) => {
    document.getElementById("ggWaMediaLightbox")?.remove();
    const box = document.createElement("div");
    box.id = "ggWaMediaLightbox";
    box.className = "gg-wa-lightbox";
    box.innerHTML = `<div class="gg-wa-lightbox-inner">
        ${kind === "video"
          ? `<video src="${escapeHtml(src)}" controls autoplay playsinline></video>`
          : `<img src="${escapeHtml(src)}" alt="图片">`}
      </div>
      <div class="gg-wa-lightbox-bar">
        <a class="gg-wa-lightbox-btn" href="${escapeHtml(src)}" download>下载</a>
        <button type="button" class="gg-wa-lightbox-btn" data-gg-lightbox-close>关闭 ✕</button>
      </div>`;
    const close = () => box.remove();
    box.addEventListener("click", (ev) => {
      if (ev.target === box || (ev.target as HTMLElement).closest("[data-gg-lightbox-close]")) close();
    });
    document.addEventListener("keydown", function onKey(ev) {
      if (ev.key === "Escape") { close(); document.removeEventListener("keydown", onKey); }
    });
    document.body.appendChild(box);
  }).catch((err) => {
    toast(`媒体加载失败：${err instanceof Error ? err.message : "请重试"}`, "error");
  });
}

async function loadGgWaThreads(silent = false) {
  try {
    const res = await api<{ threads?: GgWaThreadItem[] }>("/api/whatsapp/gg/threads");
    ggWaThreadsCache = Array.isArray(res.threads) ? res.threads : [];
    renderGgWaThreadList();
  } catch {
    if (!silent) renderGgWaThreadList();
  }
}

function renderGgWaThreadList() {
  const list = qs<HTMLElement>("#ggWaThreadList");
  const countEl = qs<HTMLElement>("#ggWaThreadCount");
  if (!list) return;
  ensureGgWaClockTicker();
  const q = (qs<HTMLInputElement>("#ggWaThreadSearch")?.value || "").trim().toLowerCase();

  if (ggWaListMode === "chats") {
    const totalUnread = ggWaThreadsCache.reduce((sum, t) => sum + Number(t.unreadCount || 0), 0);
    const unreadBtn = qs<HTMLButtonElement>("#ggWaUnreadFilterBtn");
    if (unreadBtn) {
      unreadBtn.textContent = totalUnread > 0 ? `未读 ${totalUnread}` : "仅看未读";
      // 颜色交给主题（.is-on / 有未读两种态），不再写内联色值
      unreadBtn.classList.toggle("is-on", ggWaUnreadOnly);
      unreadBtn.classList.toggle("has-unread", !ggWaUnreadOnly && totalUnread > 0);
    }
    const rows = ggWaThreadsCache.filter((t) => {
      if (ggWaUnreadOnly && Number(t.unreadCount || 0) <= 0) return false;
      if (!q) return true;
      return `${t.company} ${t.contact} ${t.country} ${t.whatsapp} ${t.phone} ${t.lastMessageText}`.toLowerCase().includes(q);
    }).slice(0, 80);
    if (countEl) countEl.textContent = `${rows.length} 个会话`;
    if (!rows.length) {
      list.innerHTML = `<div class="todo-history-empty" style="padding:18px 8px;display:flex;flex-direction:column;gap:8px;align-items:center;">
        <div>${ggWaUnreadOnly ? "暂无未读消息" : q ? "暂无匹配的 WhatsApp 会话" : "暂无 WhatsApp 会话记录"}</div>
        ${!q && !ggWaUnreadOnly ? `<button type="button" class="btn primary" id="ggWaEmptySyncBtn" style="font-size:12px;">↻ 同步 WhatsApp 会话</button>` : ""}
      </div>`;
      qs<HTMLButtonElement>("#ggWaEmptySyncBtn", list)?.addEventListener("click", () => {
        qs<HTMLButtonElement>("#ggWaSyncChatsBtn")?.click();
      });
      return;
    }
    if (!ggWaActiveCustomerId || !rows.some((r) => r.customerId === ggWaActiveCustomerId)) {
      if (!ggWaActiveCustomerId) ggWaActiveCustomerId = rows[0].customerId;
    }
    list.innerHTML = rows.map((t) => {
      const active = t.customerId === ggWaActiveCustomerId;
      const unread = Math.max(0, Number(t.unreadCount || 0));
      const phone = t.whatsapp || t.phone || "";
      const initial = waInitials(t.company || t.contact || phone);
      const tzInfo = resolveCustomerTimeZone(t.country || "", phone);
      const clock = tzInfo ? formatWorldClockText(tzInfo.tz) : null;
      const clockBadge = tzInfo && clock
        ? `<span class="gg-wa-clock ${clock.isDay ? "is-day" : "is-night"}" data-gg-clock-tz="${escapeHtml(tzInfo.tz)}" title="对方当地时间：${escapeHtml(tzInfo.region)} (${escapeHtml(tzInfo.tz)})">${clock.icon} ${clock.hhmm}</span>`
        : "";
      // 会话列表也显示最后一条的送达状态（WhatsApp Web 的行为）：
      // 出向消息在预览文字前放一个小勾，比「我: 」两个字更省地方也更好认。
      // 勾是 HTML，必须和转义后的纯文本分开插，拼进 preview 会被 escapeHtml 变成字符串。
      const draftText = !active ? (ggWaDrafts[t.customerId] || "").trim() : "";
      const lastTick = draftText ? `<span class="gg-wa-draft-tag">草稿：</span>` : t.lastDirection === "outbound" ? waTicksHtml(t.lastStatus, true) : "";
      const preview = draftText
        ? draftText.replace(/\s+/g, " ").slice(0, 32)
        : t.lastMessageText
        ? waPreviewText(t.lastMessageText).slice(0, 32)
        : `${tzInfo?.region || t.country || "海外"} · ${phone || "WhatsApp"}`;
      const timeLabel = t.lastMessageAt ? waFormatTime(t.lastMessageAt).replace(/^\d{2}\/\d{2}\s+/, "") : "";
      const unreadBadge = unread > 0
        ? `<span class="gg-wa-unread-pill" title="${unread} 条未读消息">${unread > 99 ? "99+" : unread}</span>`
        : "";
      return `<button type="button" class="gg-wa-item ${active ? "active" : ""}" data-gg-wa-cust="${escapeHtml(t.customerId)}">
        <div class="gg-wa-item-main">
          <span class="gg-wa-avatar" style="${ggAvatarStyle(t.company || phone)}">${escapeHtml(initial)}</span>
          <div class="gg-wa-item-body">
            <div class="gg-wa-item-top">
              <strong class="gg-wa-item-name">${escapeHtml(t.company || t.contact || phone)}</strong>
              ${timeLabel ? `<span class="gg-wa-item-time">${escapeHtml(timeLabel)}</span>` : ""}
            </div>
            <div class="gg-wa-item-bottom">
              <span class="gg-wa-item-preview ${unread > 0 ? "is-unread" : ""}">${lastTick}${escapeHtml(preview)}</span>
              <span class="gg-wa-item-tail">
                ${clockBadge}
                ${unreadBadge}
              </span>
            </div>
          </div>
        </div>
      </button>`;
    }).join("");
  } else {
    const customers = state.customers.filter((c) => {
      if (!q) return true;
      return `${c.company} ${c.contact} ${c.country} ${c.whatsapp || ""} ${c.phone || ""}`.toLowerCase().includes(q);
    }).slice(0, 60);
    if (countEl) countEl.textContent = `${customers.length} 位客户`;
    if (!customers.length) {
      list.innerHTML = `<div class="todo-history-empty" style="padding:12px 0;">暂无匹配客户</div>`;
      return;
    }
    if (!ggWaActiveCustomerId) ggWaActiveCustomerId = customers[0].id;
    list.innerHTML = customers.map((c) => {
      const active = c.id === ggWaActiveCustomerId;
      const phone = c.whatsapp || c.phone || "未留号码";
      const initial = waInitials(c.company);
      const tzInfo = resolveCustomerTimeZone(c.country || "", phone);
      const clock = tzInfo ? formatWorldClockText(tzInfo.tz) : null;
      const clockBadge = tzInfo && clock
        ? `<span class="gg-wa-clock ${clock.isDay ? "is-day" : "is-night"}" data-gg-clock-tz="${escapeHtml(tzInfo.tz)}" title="对方当地时间：${escapeHtml(tzInfo.region)} (${escapeHtml(tzInfo.tz)})">${clock.icon} ${clock.hhmm}</span>`
        : "";
      return `<button type="button" class="gg-wa-item ${active ? "active" : ""}" data-gg-wa-cust="${escapeHtml(c.id)}">
        <div class="gg-wa-item-main">
          <span class="gg-wa-avatar" style="${ggAvatarStyle(c.company)}">${escapeHtml(initial)}</span>
          <div class="gg-wa-item-body">
            <div class="gg-wa-item-top">
              <strong class="gg-wa-item-name">${escapeHtml(c.company)}</strong>
              ${c.stage ? `<span class="badge blue" style="font-size:10px;padding:1px 6px;flex-shrink:0;">${escapeHtml(c.stage)}</span>` : ""}
            </div>
            <div class="gg-wa-item-bottom">
              <span class="gg-wa-item-preview">${escapeHtml(tzInfo?.region || c.country || "海外")} · ${escapeHtml(phone)}</span>
              <span class="gg-wa-item-tail">${clockBadge}</span>
            </div>
          </div>
        </div>
      </button>`;
    }).join("");
  }
  qsa<HTMLButtonElement>("[data-gg-wa-cust]", list).forEach((btn) => {
    btn.addEventListener("click", () => {
      selectGgWaThread(btn.dataset.ggWaCust || "");
    });
  });
}

/** 选中并打开一个会话（列表点击、手机号点击、新建聊天都走这里） */
// ── 会话体验：草稿 / 未读分割线 / 回到底部 ──────────────────────────────────
// 和官方 WhatsApp Web 对齐的三个细节：
//  1) 每个会话的输入草稿独立保存，切会话不丢，刷新页面也还在；列表里显示「草稿：…」；
//  2) 打开有未读的会话，在第一条未读前插「N 条未读消息」分割线，并停在那里而不是直接跳到底；
//  3) 往上翻历史时来了新消息 / 回执变化，不再把人拽回底部，而是右下角出「↓」按钮（带新消息数）。
const GG_WA_DRAFTS_KEY = "gg_wa_drafts_v1";
let ggWaDrafts: Record<string, string> = (() => {
  try { return JSON.parse(window.localStorage.getItem(GG_WA_DRAFTS_KEY) || "{}") || {}; } catch { return {}; }
})();
let ggWaDraftSaveTimer = 0;
function saveGgWaDraft(customerId: string, text: string) {
  if (!customerId) return;
  if (text.trim()) ggWaDrafts[customerId] = text;
  else delete ggWaDrafts[customerId];
  window.clearTimeout(ggWaDraftSaveTimer);
  ggWaDraftSaveTimer = window.setTimeout(() => {
    try { window.localStorage.setItem(GG_WA_DRAFTS_KEY, JSON.stringify(ggWaDrafts)); } catch { /* ignore */ }
  }, 300);
}
let ggWaUnreadDivider: { customerId: string; count: number; firstId: string } | null = null;
let ggWaRenderedChatId = "";
let ggWaRenderedCount = 0;
let ggWaJumpNew = 0;
function ggWaJumpBtn(box: HTMLElement): HTMLButtonElement {
  let btn = document.getElementById("ggWaJumpBtn") as HTMLButtonElement | null;
  if (btn) return btn;
  btn = document.createElement("button");
  btn.id = "ggWaJumpBtn";
  btn.type = "button";
  btn.className = "gg-wa-jump";
  btn.hidden = true;
  btn.title = "回到最新消息";
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg><em hidden></em>`;
  btn.addEventListener("click", () => {
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight;
    box.scrollTo({ top: box.scrollHeight, behavior: dist > 2400 ? "auto" : "smooth" });
    ggWaJumpNew = 0;
    paintGgWaJump(box);
  });
  box.parentElement?.appendChild(btn);
  box.addEventListener("scroll", () => {
    const far = box.scrollHeight - box.scrollTop - box.clientHeight > 240;
    if (!far) ggWaJumpNew = 0;
    paintGgWaJump(box);
  }, { passive: true });
  return btn;
}
function paintGgWaJump(box: HTMLElement) {
  const btn = ggWaJumpBtn(box);
  const far = box.scrollHeight - box.scrollTop - box.clientHeight > 240;
  btn.hidden = !far && ggWaJumpNew === 0;
  const em = btn.querySelector("em");
  if (em) { em.hidden = ggWaJumpNew === 0; em.textContent = ggWaJumpNew > 99 ? "99+" : String(ggWaJumpNew); }
}

function selectGgWaThread(customerId: string) {
  if (!customerId) return;
  // 草稿：先存下当前会话没发出去的内容，再换成目标会话的草稿
  const composer = qs<HTMLTextAreaElement>("#ggWaComposerInput");
  const switching = Boolean(composer && ggWaActiveCustomerId && ggWaActiveCustomerId !== customerId);
  if (composer && switching) saveGgWaDraft(ggWaActiveCustomerId, composer.value);
  const unreadBefore = Number(ggWaThreadsCache.find((x) => x.customerId === customerId)?.unreadCount || 0);
  ggWaUnreadDivider = unreadBefore > 0 ? { customerId, count: unreadBefore, firstId: "" } : null;
  ggWaActiveCustomerId = customerId;
  // 先切换当前会话再填草稿：input 事件会按「当前会话」保存，顺序反了会把上一个会话的草稿清掉
  if (composer && switching) {
    composer.value = ggWaDrafts[customerId] || "";
    composer.dispatchEvent(new Event("input", { bubbles: true }));
  }
  ggWaBotDraft = null;
  const botBar = qs<HTMLElement>("#ggWaBotDraftBar");
  if (botBar) botBar.hidden = true;
  ggWaQuotedMsg = null;
  renderGgWaQuoteBar();
  const hit = ggWaThreadsCache.find((x) => x.customerId === customerId);
  if (hit && Number(hit.unreadCount || 0) > 0) {
    const cleared = Number(hit.unreadCount);
    hit.unreadCount = 0;
    // 角标立刻减掉这条，不等下一次轮询；服务端也会在轮询时给出权威总数。
    paintWaNavUnread(Math.max(0, waNavUnreadValue - cleared));
  }
  // 每次点开都标已读（即使 CRM 显示已读，手机上可能还是未读），服务端会同步到手机
  markGgWaChatRead(customerId);
  renderGgWaThreadList();
  void loadGgWaMessages(customerId);
}

/* ------------------------------------------------- 向新号码发起聊天 */

/**
 * 给一个「还不在 CRM 里」的号码开聊。
 * WhatsApp 允许直接对任意号码发消息，但本项目每个会话都挂在客户行上（消息表靠 customerId 关联），
 * 所以这里先查有没有同号客户：有就直接打开；没有就建一条最小客户档（source=WhatsApp，
 * 这样它会立刻出现在会话列表里，而不是等第一条消息发出去才冒泡）。
 */
async function startGgWaChatWithPhone(rawPhone: string, name = "", country = "") {
  const phone = normalizeWhatsAppPhone(rawPhone);
  if (!phone) {
    toast("号码请带国家码，例如 +8613800138000", "error");
    return false;
  }
  const existing = state.customers.find((c) => normalizeWhatsAppPhone(c.whatsapp || c.phone || "") === phone);
  if (existing) {
    closeModal();
    selectGgWaThread(existing.id);
    return true;
  }
  const displayName = name.trim();
  try {
    const created = await api<{ customer?: { id?: string } }>("/api/customers", {
      method: "POST",
      body: JSON.stringify({
        company: displayName || phone,
        contact: displayName || "待维护",
        country: country.trim() || "未知",
        whatsapp: phone,
        source: "WhatsApp",
        stage: "询盘",
        grade: "C",
        nextReminder: ""
      })
    });
    const newId = created?.customer?.id || "";
    closeModal();
    await reloadCustomerScopes().catch(() => {});
    await loadGgWaThreads(true).catch(() => {});
    if (newId) selectGgWaThread(newId);
    toast(`已为 ${phone} 建好会话，第一次发消息会被当作新客户首触`);
    return true;
  } catch (error) {
    const err = error as Error & { status?: number };
    // 409 = 同公司/同国家已存在：直接刷新列表并打开那条，不重复建档
    if (err.status === 409) {
      await reloadCustomerScopes().catch(() => {});
      const hit = state.customers.find((c) => normalizeWhatsAppPhone(c.whatsapp || c.phone || "") === phone);
      closeModal();
      if (hit) {
        selectGgWaThread(hit.id);
        return true;
      }
      toast(err.message || "客户已存在，请在左侧列表中选择");
      return false;
    }
    toast(err.message || "新建会话失败", "error");
    return false;
  }
}

/** 「＋ 新聊天」弹窗；手机号链接点击时也会带 prefill 复用同一个弹窗 */
export function openGgWaNewChat(prefillPhone = "") {
  openModal("向新号码发起聊天", `
    <div class="form-field">
      <label>WhatsApp 号码（含国家码）</label>
      <input id="ggWaNewChatPhone" type="tel" placeholder="+8613800138000" value="${escapeHtml(prefillPhone)}" autocomplete="off">
    </div>
    <div class="form-field">
      <label>称呼 / 公司（选填）</label>
      <input id="ggWaNewChatName" type="text" placeholder="客户姓名或公司名；不填就用号码当名字" autocomplete="off">
    </div>
    <div class="form-field">
      <label>国家 / 地区（选填）</label>
      <input id="ggWaNewChatCountry" type="text" placeholder="如 Brazil" autocomplete="off">
    </div>
    <p style="margin:2px 0 0;font-size:11.5px;line-height:1.6;color:#64748b;">
      号码里带 <code>+</code> 国家码即可。<br>
      已存在的客户会直接打开原会话；新号码会先建一条客户档（来源记成 WhatsApp），再打开聊天窗。
    </p>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="ggWaNewChatGo">开始聊天</button>`, {
    modalClass: "wa-newchat-modal",
    description: "给一个还没建档的号码开会话；已有客户会自动复用，不会重复建档"
  });

  const phoneInput = qs<HTMLInputElement>("#ggWaNewChatPhone");
  const submit = async () => {
    const btn = qs<HTMLButtonElement>("#ggWaNewChatGo");
    if (btn) btn.disabled = true;
    try {
      await startGgWaChatWithPhone(
        phoneInput?.value || "",
        qs<HTMLInputElement>("#ggWaNewChatName")?.value || "",
        qs<HTMLInputElement>("#ggWaNewChatCountry")?.value || ""
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  qs<HTMLButtonElement>("#ggWaNewChatGo")?.addEventListener("click", () => void submit());
  qs<HTMLInputElement>("#ggWaNewChatPhone")?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") void submit();
  });
  // 光标落到号码框，省一次点击
  window.setTimeout(() => phoneInput?.focus(), 60);
}

/** 消息里点手机号：已有客户直接开聊，没有就弹新建（号码已填好） */
async function handleGgWaPhoneClick(phone: string) {
  const target = normalizeWhatsAppPhone(phone);
  if (!target) return;
  const existing = state.customers.find((c) => normalizeWhatsAppPhone(c.whatsapp || c.phone || "") === target);
  if (existing) {
    selectGgWaThread(existing.id);
    toast(`已切换到与 ${target} 的会话`);
    return;
  }
  openGgWaNewChat(target);
}
let ggWaLastMsgSig = "";
let ggWaLivePollTimer: number | null = null;
let ggWaThreadPollTimer: number | null = null;
let ggWaLastDeepSyncAt = 0;
let ggWaSuggestReqSeq = 0;
/** 最近一次被「填入 / 直接发送」的推荐：发送成功后据此回报「原样发 / 改了再发」 */
let ggWaPendingSuggestion: null | { customerId: string; id: string; text: string; tag: string; engine: string; kbId?: string; kbTitle?: string } = null;
/** 当前会话最新一条客户消息：变了就自动重新推荐（以前只在切换会话时推荐，客户追问后面板还是旧话术） */
let ggWaLastInboundKey = "";

interface GgWaSuggestReply { id?: string; tag: string; text: string; kbTitle?: string; kbId?: string }
interface GgWaSuggestPayload {
  engine?: string;
  aiAvailable?: boolean;
  kbMs?: number;
  elapsedMs?: number;
  cached?: boolean;
  matchedKnowledge?: Array<{ id: string; title: string; productModel?: string; snippet: string }>;
  replies?: GgWaSuggestReply[];
  learning?: { winCount: number; boostedKnowledge: string[]; exemplarsUsed: number; dismissedFiltered: number };
}

interface GgWaSuggestStats {
  shownBatches: number;
  adopted: number;
  sent: number;
  sentEdited: number;
  replied: number;
  pending: number;
  adoptionRate: number;
  replyRate: number;
  avgReplyMinutes: number | null;
}

function postGgWaSuggestFeedback(customerId: string, action: "fill" | "copy" | "sent" | "sent_edited" | "dismiss", r: { id?: string; text: string; tag?: string; kbId?: string; kbTitle?: string }, engine = "") {
  if (!customerId || !r.text) return Promise.resolve();
  return api(`/api/whatsapp/gg/customers/${encodeURIComponent(customerId)}/suggest-feedback`, {
    method: "POST",
    body: JSON.stringify({ action, suggestionId: r.id || "", text: r.text, tag: r.tag || "", engine, kbId: r.kbId || "", kbTitle: r.kbTitle || "" })
  }).then(() => { void loadGgWaSuggestStats(); }).catch(() => {});
}

/** 粗略相似度（按词重合）：判断发出去的是不是推荐话术改过的版本 */
function ggWaTextSimilarity(a: string, b: string): number {
  const words = (t: string) => new Set(t.toLowerCase().split(/[\s,.;:!?，。；：！？]+/).filter((w) => w.length > 1));
  const wa = words(a);
  const wb = words(b);
  if (!wa.size || !wb.size) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common += 1;
  return common / Math.max(wa.size, wb.size);
}

async function loadGgWaSuggestStats() {
  const el = qs<HTMLElement>("#ggWaSuggestStats");
  if (!el) return;
  try {
    const st = await api<GgWaSuggestStats>("/api/whatsapp/gg/suggest-stats?days=30");
    if (!st.shownBatches && !st.sent) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.innerHTML = `近 30 天 · 采纳率 <b>${st.adoptionRate}%</b> · 发出 <b>${st.sent}</b> 条${st.sentEdited ? `（改后发 ${st.sentEdited}）` : ""} · 客户回复率 <b>${st.replyRate}%</b>${st.avgReplyMinutes !== null ? ` · 平均 ${st.avgReplyMinutes < 60 ? `${st.avgReplyMinutes} 分钟` : `${Math.round(st.avgReplyMinutes / 6) / 10} 小时`}回` : ""}${st.pending ? ` · ${st.pending} 条等回复` : ""}`;
  } catch {
    el.hidden = true;
  }
}

function renderGgWaSuggestions(data: GgWaSuggestPayload) {
  const chipsEl = qs<HTMLElement>("#ggWaAiChips");
  const statusEl = qs<HTMLElement>("#ggWaAiSpeedBadge");
  if (!chipsEl) return;

  /** 状态只在「动作反馈」时露一下，平时不占位（原来常驻的「知识库秒出 5ms」是纯噪音） */
  let statusTimer = 0;
  const flash = (text: string) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.hidden = false;
    window.clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => { statusEl.hidden = true; }, 1900);
  };
  if (statusEl) { statusEl.hidden = true; statusEl.textContent = ""; }

  const replies = data.replies || [];
  const engine = data.engine || "";
  const customerId = ggWaActiveCustomerId;
  const replyAt = (btn: HTMLElement) => replies[Number(btn.dataset.ggAiIdx || -1)];
  const remember = (r: GgWaSuggestReply) => {
    ggWaPendingSuggestion = { customerId, id: r.id || "", text: r.text, tag: r.tag, engine, kbId: r.kbId, kbTitle: r.kbTitle };
  };

  if (!replies.length) {
    chipsEl.innerHTML = `<div class="todo-history-empty" style="padding:12px 0;font-size:11.5px;">暂无推荐回复</div>`;
    return;
  }
  const kbHits = (data.matchedKnowledge || []).slice(0, 3);
  const learnNote = data.learning && (data.learning.boostedKnowledge.length || data.learning.exemplarsUsed)
    ? `<div class="gg-wa-learn-note">🧠 已参考历史效果${data.learning.boostedKnowledge.length ? `：「${escapeHtml(data.learning.boostedKnowledge[0])}」相关话术以前客户回复过` : ""}${data.learning.exemplarsUsed ? `；AI 参考了 ${data.learning.exemplarsUsed} 条客户回复过的话术` : ""}</div>`
    : "";
  chipsEl.innerHTML = learnNote + replies.map((r, idx) =>
    `<div class="gg-wa-reply-card">` +
    `<span class="gg-wa-reply-tag">${idx + 1} · ${escapeHtml(r.tag)}</span>` +
    `<div class="gg-wa-reply-text">${escapeHtml(r.text)}</div>` +
    `<div class="gg-wa-reply-acts">` +
    `<button type="button" class="btn primary" data-gg-ai-fill="${escapeHtml(r.text)}" data-gg-ai-idx="${idx}">填入</button>` +
    `<button type="button" class="btn" data-gg-ai-direct="${escapeHtml(r.text)}" data-gg-ai-idx="${idx}">直接发送</button>` +
    `<button type="button" class="btn" data-gg-ai-copy="${escapeHtml(r.text)}" data-gg-ai-idx="${idx}">复制</button>` +
    `<button type="button" class="btn gg-wa-reply-dismiss" data-gg-ai-dismiss="${idx}" data-gg-ai-idx="${idx}" title="这条不合适：以后不再给这个客户推荐，并降低相关素材的权重">不合适</button>` +
    `</div></div>`
  ).join("") + (kbHits.length ? `<div class="gg-wa-kb-hits"><div class="gg-wa-kb-hits-title">📎 推荐素材（可直接发图/视频给客户）</div>${kbHits.map((k) =>
    `<button type="button" class="gg-wa-kb-hit" data-gg-kb-open="${escapeHtml(k.title)}" title="${escapeHtml(k.snippet || "")}">${escapeHtml(k.title)}${k.productModel ? ` <small>${escapeHtml(k.productModel)}</small>` : ""}</button>`
  ).join("")}</div>` : "");
  qsa<HTMLButtonElement>("[data-gg-kb-open]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      qs<HTMLButtonElement>('[data-gg-side-tab="kb"]')?.click();
      const search = qs<HTMLInputElement>("#waKnowledgeSearchInput");
      if (search) {
        search.value = btn.dataset.ggKbOpen || "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        search.focus();
      }
    });
  });
  qsa<HTMLButtonElement>("[data-gg-ai-dismiss]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = replyAt(btn);
      if (!r) return;
      btn.closest(".gg-wa-reply-card")?.remove();
      flash("已记下：以后不再推荐这条");
      void postGgWaSuggestFeedback(customerId, "dismiss", r, engine);
    });
  });
  qsa<HTMLButtonElement>("[data-gg-ai-fill]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (!input) return;
      const r = replyAt(btn);
      if (r) {
        remember(r);
        void postGgWaSuggestFeedback(customerId, "fill", r, engine);
      }
      input.value = btn.dataset.ggAiFill || "";
      input.focus();
      input.style.boxShadow = "0 0 0 3px rgba(0,168,132,0.18)";
      setTimeout(() => { input.style.boxShadow = ""; }, 900);
      flash("✓ 已填入，可微调或 Enter 发送");
    });
  });
  qsa<HTMLButtonElement>("[data-gg-ai-direct]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (!input) return;
      input.value = btn.dataset.ggAiDirect || "";
      const r = replyAt(btn);
      if (r) remember(r);
      input.focus();
      qs<HTMLButtonElement>("#ggWaSendBtn")?.click();
    });
  });
  qsa<HTMLButtonElement>("[data-gg-ai-copy]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.ggAiCopy || "");
        flash("✓ 已复制");
        const r = replyAt(btn);
        if (r) void postGgWaSuggestFeedback(customerId, "copy", r, engine);
      } catch { flash("复制失败"); }
    });
  });
}

async function loadGgWaSuggestions(customerId: string, mode: "instant" | "ai" = "instant", force = false) {
  if (!customerId) return;
  const seq = ++ggWaSuggestReqSeq;
  try {
    const res = await api<GgWaSuggestPayload>(`/api/whatsapp/gg/customers/${encodeURIComponent(customerId)}/suggest-replies`, {
      method: "POST",
      body: JSON.stringify({ mode, force })
    });
    if (seq !== ggWaSuggestReqSeq) return;
    renderGgWaSuggestions(res);
    void loadGgWaSuggestStats();
    // 若首屏是 instant 秒出且系统已配置 AI 模型，后台静默升级为 AI 精修版
    if (mode === "instant" && res.aiAvailable) {
      void api<GgWaSuggestPayload>(`/api/whatsapp/gg/customers/${encodeURIComponent(customerId)}/suggest-replies`, {
        method: "POST",
        body: JSON.stringify({ mode: "ai", force: false })
      }).then((aiRes) => {
        if (seq === ggWaSuggestReqSeq && aiRes.replies?.length) {
          renderGgWaSuggestions(aiRes);
        }
      }).catch(() => {});
    }
  } catch {}
}


// ================= 发送队列（本地回显 + 进度 + 失败重试） =================
// 和常见聊天软件一样：点发送后消息先以「发送中」出现在对话里，图片/视频/文件显示上传进度，
// 成功后换成服务器里的真实消息（带勾），失败留在原地标红，可重试或删除。
// 同一个客户的消息严格按点击顺序发，大视频上传时后面的文字会排队等它，不会先到。
type GgWaOutboxStage = "queued" | "uploading" | "processing" | "failed";
interface GgWaOutboxItem {
  localId: string;
  customerId: string;
  kind: "text" | "media";
  text: string;
  file?: File;
  fileName?: string;
  mediaKind?: "image" | "video" | "audio" | "file";
  previewUrl?: string;
  progress: number;
  loaded: number;
  total: number;
  stage: GgWaOutboxStage;
  note?: string;
  error?: string;
  done?: boolean;
  createdAt: number;
  exec: (item: GgWaOutboxItem) => Promise<void>;
}
let ggWaOutbox: GgWaOutboxItem[] = [];
const ggWaOutboxChains = new Map<string, Promise<unknown>>();
const GG_WA_OUTBOX_TEXT_KEY = "gg_wa_outbox_text_v1";

function ggWaCookie(name: string) {
  const hit = document.cookie.split(";").map((x) => x.trim()).find((x) => x.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : "";
}

/** 带上传进度的 JSON POST（fetch 拿不到上传进度，只能用 XHR） */
function ggWaPostWithProgress<T>(path: string, body: string, onProgress: (loaded: number, total: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.timeout = 6 * 60 * 1000;
    xhr.setRequestHeader("content-type", "application/json");
    const csrf = ggWaCookie("gj_csrf");
    if (csrf) xhr.setRequestHeader("x-csrf-token", csrf);
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded, ev.total); };
    xhr.onload = () => {
      let json: unknown = {};
      try { json = JSON.parse(xhr.responseText || "{}"); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(json as T);
      else reject(new Error((json as { message?: string }).message || `请求失败（${xhr.status}）`));
    };
    xhr.onerror = () => reject(new Error("网络中断，未发出"));
    xhr.ontimeout = () => reject(new Error("超时未完成，请重试"));
    xhr.send(body);
  });
}

function ggWaFmtSize(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`;
}

/** 刷新页面前把还没发出去的文字存起来，回来后以「未发出」状态出现，可一键重发 */
function ggWaPersistOutboxText() {
  try {
    const rows = ggWaOutbox.filter((i) => i.kind === "text" && !i.done).map((i) => ({ localId: i.localId, customerId: i.customerId, text: i.text, createdAt: i.createdAt }));
    if (rows.length) localStorage.setItem(GG_WA_OUTBOX_TEXT_KEY, JSON.stringify(rows));
    else localStorage.removeItem(GG_WA_OUTBOX_TEXT_KEY);
  } catch { /* 存不了只影响刷新后的恢复 */ }
}

function ggWaOutboxStatusText(i: GgWaOutboxItem) {
  if (i.stage === "failed") return "发送失败";
  if (i.stage === "queued") return "排队中";
  if (i.stage === "uploading") return i.total ? `上传中 ${i.progress}% · ${ggWaFmtSize(i.loaded)}/${ggWaFmtSize(i.total)}` : "上传中…";
  return i.note || "发送中…";
}

function ggWaOutboxRowHtml(i: GgWaOutboxItem) {
  const failed = i.stage === "failed";
  // 失败只在气泡外面留一个红色感叹号（微信位置），点它 = 重试；原因放悬停提示
  const tick = failed ? "" : waTicksHtml("sending", true);
  const pct = i.stage === "uploading" ? i.progress : i.stage === "processing" || failed ? 100 : 0;
  const ring = i.kind === "media" && (i.mediaKind === "image" || i.mediaKind === "video")
    ? `<div class="gg-wa-ob-ring${failed ? " failed" : ""}${i.stage === "processing" ? " spin" : ""}" style="--p:${pct}"><span>${failed ? "!" : i.stage === "uploading" ? `${pct}%` : i.stage === "queued" ? "…" : ""}</span></div>`
    : "";
  let media = "";
  if (i.kind === "media") {
    if (i.mediaKind === "image" && i.previewUrl) media = `<div class="gg-wa-ob-media"><img src="${i.previewUrl}" alt="">${ring}</div>`;
    else if (i.mediaKind === "video" && i.previewUrl) media = `<div class="gg-wa-ob-media"><video src="${i.previewUrl}" muted preload="metadata"></video>${ring}</div>`;
    else {
      const ext = (i.fileName?.split(".").pop() || "FILE").toUpperCase().slice(0, 4);
      media = `<div class="gg-wa-file-card gg-wa-ob-file"><div class="gg-wa-file-main"><div class="gg-wa-file-icon file">${escapeHtml(i.mediaKind === "audio" ? "♪" : ext)}</div><div class="gg-wa-file-meta"><div class="gg-wa-file-name" title="${escapeHtml(i.fileName || "")}">${escapeHtml(i.fileName || "文件")}</div><div class="gg-wa-file-sub">${ggWaFmtSize(i.total || i.file?.size || 0)}</div></div></div></div>`;
    }
    media += `<div class="gg-wa-ob-bar${failed ? " failed" : ""}${i.stage === "processing" ? " busy" : ""}"><i style="width:${pct}%"></i></div>`;
  }
  const text = i.text ? `<div class="gg-wa-bubble-text">${escapeHtml(i.text)}</div>` : "";
  // 失败态不再显示「发送失败 + 重试 + 删除」那一行：红点即重试；删除只在悬停时露一个 ×
  const drop = failed
    ? `<button type="button" class="gg-wa-ob-drop" data-ob-drop="${i.localId}" title="删除这条没发出去的消息" aria-label="删除这条没发出去的消息">×</button>`
    : "";
  const statusText = failed ? "" : ggWaOutboxStatusText(i);
  return `<div class="gg-wa-row out gg-wa-ob-row${failed ? " is-failed" : ""}" data-outbox-id="${i.localId}">
    <div class="gg-wa-bubble-wrap">
      ${failed ? waFailDotHtml(i.localId, { attribute: "data-ob-retry", error: i.error }) : ""}
      <div class="gg-wa-bubble out${i.kind === "media" && (i.mediaKind === "image" || i.mediaKind === "video") ? " is-media-bubble" : ""}">${media}${text}<div class="gg-wa-bubble-timerow"><span class="gg-wa-bubble-time"><span class="gg-wa-ob-status">${escapeHtml(statusText)}</span>${tick}</span></div></div>
      ${drop}
    </div>
  </div>`;
}

/** 把当前会话的待发消息挂到消息列表最底部（消息列表重绘后也会调这里补回来） */
function renderGgWaOutbox() {
  const box = qs<HTMLElement>("#ggWaMessagesList");
  if (!box) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  box.querySelector(".gg-wa-outbox")?.remove();
  const items = ggWaOutbox.filter((i) => i.customerId === ggWaActiveCustomerId && !i.done);
  if (!items.length) return;
  box.querySelector(":scope > .todo-history-empty")?.remove();
  const wrap = document.createElement("div");
  wrap.className = "gg-wa-outbox";
  wrap.innerHTML = items.map(ggWaOutboxRowHtml).join("");
  box.appendChild(wrap);
  qsa<HTMLButtonElement>("[data-ob-retry]", wrap).forEach((b) => b.addEventListener("click", () => {
    const it = ggWaOutbox.find((x) => x.localId === b.dataset.obRetry);
    // 已经重新排队/在发了就不再重复入队（红点会被下一次渲染换回时钟）
    if (it && it.stage === "failed") void ggWaOutboxEnqueue(it);
  }));
  qsa<HTMLButtonElement>("[data-ob-drop]", wrap).forEach((b) => b.addEventListener("click", () => {
    const it = ggWaOutbox.find((x) => x.localId === b.dataset.obDrop);
    if (it) ggWaOutboxRemove(it);
  }));
  if (nearBottom) box.scrollTop = box.scrollHeight;
}

/** 进度变化只改这一行的状态字和进度条，不重建图片/视频，避免闪烁 */
function updateGgWaOutboxRow(i: GgWaOutboxItem) {
  const row = document.querySelector<HTMLElement>(`[data-outbox-id="${i.localId}"]`);
  if (!row) return;
  const st = row.querySelector<HTMLElement>(".gg-wa-ob-status");
  if (st) st.textContent = ggWaOutboxStatusText(i);
  const pct = i.stage === "uploading" ? i.progress : i.stage === "processing" ? 100 : 0;
  const bar = row.querySelector<HTMLElement>(".gg-wa-ob-bar");
  if (bar) {
    bar.classList.toggle("busy", i.stage === "processing");
    const fill = bar.querySelector<HTMLElement>("i");
    if (fill) fill.style.width = `${pct}%`;
  }
  const ring = row.querySelector<HTMLElement>(".gg-wa-ob-ring");
  if (ring) {
    ring.style.setProperty("--p", String(pct));
    ring.classList.toggle("spin", i.stage === "processing");
    const label = ring.querySelector("span");
    if (label) label.textContent = i.stage === "uploading" ? `${pct}%` : i.stage === "queued" ? "…" : "";
  }
}

function ggWaOutboxRemove(i: GgWaOutboxItem) {
  ggWaOutbox = ggWaOutbox.filter((x) => x !== i);
  if (i.previewUrl) setTimeout(() => URL.revokeObjectURL(i.previewUrl!), 3000);
  ggWaPersistOutboxText();
  renderGgWaOutbox();
}

function ggWaOutboxAdd(i: GgWaOutboxItem): Promise<boolean> {
  ggWaOutbox.push(i);
  ggWaPersistOutboxText();
  renderGgWaOutbox();
  const box = qs<HTMLElement>("#ggWaMessagesList");
  if (box && i.customerId === ggWaActiveCustomerId) box.scrollTop = box.scrollHeight;
  return ggWaOutboxEnqueue(i);
}

/** 进队：同一客户串行执行。返回是否最终发送成功 */
function ggWaOutboxEnqueue(i: GgWaOutboxItem): Promise<boolean> {
  i.stage = "queued";
  i.error = undefined;
  i.progress = 0;
  i.loaded = 0;
  renderGgWaOutbox();
  const prev = ggWaOutboxChains.get(i.customerId) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    if (!ggWaOutbox.includes(i)) return false; // 排队期间被删了
    try {
      await i.exec(i);
      i.done = true;
      ggWaPersistOutboxText();
      // 先标完成再刷新：刷新出来的真实消息直接顶替这条，不会出现两条也不会出现空档
      if (i.customerId === ggWaActiveCustomerId) {
        ggWaLastMsgSig = "";
        await loadGgWaMessages(i.customerId, true).catch(() => {});
      }
      ggWaOutboxRemove(i);
      return true;
    } catch (err) {
      i.stage = "failed";
      i.error = err instanceof Error ? err.message : "发送失败";
      renderGgWaOutbox();
      return false;
    }
  });
  ggWaOutboxChains.set(i.customerId, run);
  return run;
}

function ggWaOutboxRestore(exec: (item: GgWaOutboxItem) => Promise<void>) {
  try {
    const rows = JSON.parse(localStorage.getItem(GG_WA_OUTBOX_TEXT_KEY) || "[]") as Array<{ localId: string; customerId: string; text: string; createdAt: number }>;
    for (const r of rows) {
      if (!r.text || ggWaOutbox.some((x) => x.localId === r.localId)) continue;
      ggWaOutbox.push({ localId: r.localId, customerId: r.customerId, kind: "text", text: r.text, progress: 0, loaded: 0, total: 0, stage: "failed", error: "页面刷新前没发出去，点重试再发", createdAt: r.createdAt, exec });
    }
  } catch { /* ignore */ }
}

window.addEventListener("beforeunload", (ev) => {
  if (ggWaOutbox.some((i) => !i.done && i.stage !== "failed")) {
    ev.preventDefault();
    ev.returnValue = "还有消息正在发送，离开会中断发送";
  }
});

async function loadGgWaMessages(customerId: string, silent = false) {
  const box = qs<HTMLElement>("#ggWaMessagesList");
  const titleEl = qs<HTMLElement>("#ggWaActiveTitle");
  const metaEl = qs<HTMLElement>("#ggWaActiveMeta");
  const webLink = qs<HTMLAnchorElement>("#ggWaOpenWebLink");
  const customer = state.customers.find((c) => c.id === customerId);
  if (!customer || !box) return;
  const phone = customer.whatsapp || customer.phone || "";
  if (!silent) {
    ggWaLastMsgSig = "";
    const avatarEl = qs<HTMLElement>("#ggWaActiveAvatar");
    const stageEl = qs<HTMLElement>("#ggWaActiveStage");
    if (avatarEl) {
      avatarEl.textContent = waInitials(customer.company);
      avatarEl.setAttribute("style", `${ggAvatarStyle(customer.company)}width:42px;height:42px;font-size:15px;`);
    }
    if (stageEl) {
      stageEl.hidden = !customer.stage;
      stageEl.textContent = customer.stage || "";
    }
    // 导入的客户常把联系人写成公司名，拼出来就是「XX · XX」看着像重复；重合时只留一个
    if (titleEl) titleEl.textContent = customer.contact && customer.contact !== customer.company
      ? `${customer.company} · ${customer.contact}`
      : customer.company;
    const headTz = resolveCustomerTimeZone(customer.country || "", phone);
    const headClock = headTz ? formatWorldClockText(headTz.tz) : null;
    if (metaEl) {
      metaEl.textContent = `${headTz?.region || customer.country || "海外"}${headClock ? ` · 当地 ${headClock.icon} ${headClock.hhmm}` : ""} · ${phone || "暂未维护 WhatsApp 号码"}${customer.email ? ` · ${customer.email}` : ""}`;
    }
    const crmSide = qs<HTMLElement>("#ggWaSideCrm");
    if (crmSide) {
      const custDeals = state.deals.filter((d) => d.customerId === customer.id);
      const totalAmount = custDeals.reduce((sum, d) => sum + Number(d.amount || 0), 0) || Number(customer.amount || 0);
      const recentActs = (customer.activities || []).slice(0, 3);
      const waDirect = whatsAppWebLink(normalizeWhatsAppPhone(phone));
      const initial = waInitials(customer.company);
      crmSide.innerHTML = `
        <div class="gg-wa-box" style="display:flex;align-items:center;gap:10px;">
          <span class="gg-wa-avatar" style="${ggAvatarStyle(customer.company)}width:40px;height:40px;font-size:15px;">${escapeHtml(initial)}</span>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:13.5px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(customer.company)}</div>
            <div style="font-size:11.5px;color:#64748b;margin-top:2px;">${escapeHtml([customer.contact, customer.country || "海外"].filter(Boolean).join(" · "))}</div>
            <div style="display:flex;gap:4px;margin-top:4px;flex-wrap:wrap;">
              <span class="badge blue" style="font-size:10px;padding:1px 6px;">${escapeHtml(customer.stage || "已联系")}</span>
              <span class="badge green" style="font-size:10px;padding:1px 6px;">${escapeHtml(customer.grade || "B")} 级</span>
              <span class="badge" style="font-size:10px;padding:1px 6px;">来源：${escapeHtml(customer.source || "WhatsApp")}</span>
            </div>
          </div>
        </div>
        <div class="gg-wa-box" style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;">
          <div><div style="color:#94a3b8;font-size:11px;">客户号码</div><div style="font-weight:600;color:#0f172a;word-break:break-all;">${escapeHtml(phone || "未绑定")}</div></div>
          <div><div style="color:#94a3b8;font-size:11px;">联系人</div><div style="font-weight:600;color:#0f172a;">${escapeHtml(customer.contact || "未填写")}</div></div>
          <div><div style="color:#94a3b8;font-size:11px;">邮箱</div><div style="color:#334155;word-break:break-all;">${escapeHtml(customer.email || "未填写")}</div></div>
          <div><div style="color:#94a3b8;font-size:11px;">商机 / 金额</div><div style="font-weight:600;color:#0f172a;">${custDeals.length} 个 · \$${totalAmount.toLocaleString()}</div></div>
        </div>
        <div class="gg-wa-box">
          <div style="font-weight:700;font-size:12px;margin-bottom:4px;color:#0f172a;">下次跟进提醒</div>
          <div style="color:#475569;font-size:12px;">${escapeHtml(customer.nextReminder || "暂无提醒")}</div>
        </div>
        <div class="gg-wa-box">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;">
            <strong style="font-size:12px;color:#0f172a;">跟进自动同步 & 建档</strong>
            <label style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:#475569;cursor:pointer;">
              <input id="ggWaAutoSyncFollowup" type="checkbox" checked style="margin:0;accent-color:#4f46e5;">
              <span>自动同步</span>
            </label>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
            <button class="btn primary" id="ggWaSyncSingleFollowupBtn" type="button" style="flex:1;font-size:11.5px;padding:4px 8px;">🔄 同步本会话跟进</button>
            <button class="btn" id="ggWaTogglePromoteBtn" type="button" style="font-size:11.5px;padding:4px 8px;">➕ 建档/生成新客户</button>
          </div>
          <div id="ggWaPromoteForm" hidden style="display:none;flex-direction:column;gap:6px;padding-top:6px;border-top:1px dashed #e2e8f0;">
            <input id="ggWaPromoCompany" placeholder="公司名称（必填）" value="${escapeHtml(customer.company)}" style="font-size:11.5px;padding:5px 8px;border-radius:6px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
              <input id="ggWaPromoContact" placeholder="联系人" value="${escapeHtml(customer.contact || "")}" style="font-size:11.5px;padding:5px 8px;border-radius:6px;">
              <input id="ggWaPromoCountry" placeholder="国家/地区" value="${escapeHtml(customer.country || "海外")}" style="font-size:11.5px;padding:5px 8px;border-radius:6px;">
            </div>
            <div style="display:grid;grid-template-columns:1fr 74px;gap:6px;">
              <input id="ggWaPromoEmail" placeholder="邮箱（选填）" value="${escapeHtml(customer.email || "")}" style="font-size:11.5px;padding:5px 8px;border-radius:6px;">
              <select id="ggWaPromoGrade" style="font-size:11.5px;padding:4px;border-radius:6px;">
                <option value="A" ${customer.grade === "A" ? "selected" : ""}>A 级</option>
                <option value="B" ${!customer.grade || customer.grade === "B" ? "selected" : ""}>B 级</option>
                <option value="C" ${customer.grade === "C" ? "selected" : ""}>C 级</option>
              </select>
            </div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button class="btn primary" id="ggWaSaveUpdateCustBtn" type="button" style="flex:1;font-size:11px;padding:4px 6px;">💾 完善当前客户</button>
              <button class="btn" id="ggWaCreateNewCustBtn" type="button" style="flex:1;font-size:11px;padding:4px 6px;">➕ 生成新客户</button>
              <button class="btn" id="ggWaCreateLeadBtn" type="button" style="flex:1;font-size:11px;padding:4px 6px;">🎯 生成线索</button>
            </div>
          </div>
        </div>
        <div class="gg-wa-box">
          <div style="font-weight:700;font-size:12px;margin-bottom:6px;color:#0f172a;">最近跟进记录 (${recentActs.length})</div>
          ${recentActs.length
            ? recentActs.map((a) => `<div style="font-size:11.5px;color:#475569;padding:4px 0;border-bottom:1px dashed #e2e8f0;"><div style="color:#94a3b8;font-size:10.5px;">${escapeHtml(a.createdAt || "")}</div><div style="margin-top:1px;word-break:break-word;">${escapeHtml((a.content || "").slice(0, 90))}</div></div>`).join("")
            : `<div style="font-size:11.5px;color:#94a3b8;">点击上方「同步本会话跟进」生成 AI 摘要记录</div>`}
        </div>
        <div style="display:flex;gap:8px;margin-top:auto;padding-top:4px;">
          <button class="btn primary" id="ggWaOpenCustomerDetailBtn" type="button" style="flex:1;font-size:12px;">客户全景</button>
          ${waDirect ? `<a class="btn" href="${escapeHtml(waDirect)}" target="_blank" rel="noopener noreferrer" style="flex:1;font-size:12px;text-align:center;">在 WhatsApp 打开</a>` : ""}
        </div>
      `;
      qs<HTMLButtonElement>("#ggWaOpenCustomerDetailBtn", crmSide)?.addEventListener("click", () => {
        state.selectedCustomerId = customer.id;
        renderCustomerDetailPage(customer);
        activateNavView("customer-detail");
      });
      const promoForm = qs<HTMLElement>("#ggWaPromoteForm", crmSide);
      qs<HTMLButtonElement>("#ggWaTogglePromoteBtn", crmSide)?.addEventListener("click", () => {
        if (!promoForm) return;
        const show = promoForm.hidden || promoForm.style.display === "none";
        promoForm.hidden = !show;
        promoForm.style.display = show ? "flex" : "none";
      });
      qs<HTMLInputElement>("#ggWaAutoSyncFollowup", crmSide)?.addEventListener("change", (ev) => {
        const checked = (ev.currentTarget as HTMLInputElement).checked;
        void api("/api/whatsapp/gg/followup-settings", {
          method: "PUT",
          body: JSON.stringify({ autoSyncFollowup: checked })
        }).then(() => toast(checked ? "已开启：WhatsApp 对话自动同步跟进" : "已关闭：自动同步跟进")).catch(() => {});
      });
      qs<HTMLButtonElement>("#ggWaSyncSingleFollowupBtn", crmSide)?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        btn.textContent = "同步中…";
        try {
          const res = await api<{ writtenCustomers?: number; writtenLeads?: number; refineQueued?: number; message?: string }>("/api/whatsapp/gg/followup-sync", {
            method: "POST",
            body: JSON.stringify({ customerId: customer.id, append: true })
          });
          const refreshed = await api<{ customers?: typeof state.customers } | typeof state.customers>("/api/customers");
          const list = Array.isArray(refreshed) ? refreshed : (refreshed.customers || []);
          if (list.length) state.customers.splice(0, state.customers.length, ...list);
          toast(res.message || `跟进已同步（客户跟进 ${res.writtenCustomers || 0} 条 · 线索 ${res.writtenLeads || 0} 条${res.refineQueued ? " · AI 进展总结补全中" : ""}）`);
          ggWaLastMsgSig = "";
          void loadGgWaMessages(customer.id);
        } catch (err) {
          toast(err instanceof Error ? err.message : "跟进同步失败", "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "🔄 同步本会话跟进";
        }
      });
      const submitPromote = async (action: "update-customer" | "create-new-customer" | "create-lead") => {
        const company = qs<HTMLInputElement>("#ggWaPromoCompany", crmSide)?.value.trim() || "";
        if (!company) { toast("请填写公司名称", "error"); return; }
        const contact = qs<HTMLInputElement>("#ggWaPromoContact", crmSide)?.value.trim() || "";
        const country = qs<HTMLInputElement>("#ggWaPromoCountry", crmSide)?.value.trim() || "海外";
        const email = qs<HTMLInputElement>("#ggWaPromoEmail", crmSide)?.value.trim() || "";
        const grade = (qs<HTMLSelectElement>("#ggWaPromoGrade", crmSide)?.value || "B") as "A" | "B" | "C";
        try {
          const res = await api<{ kind: string; created?: boolean; duplicate?: boolean; customer?: { id: string; company: string } }>(
            `/api/whatsapp/gg/customers/${encodeURIComponent(customer.id)}/promote-or-create`,
            { method: "POST", body: JSON.stringify({ action, company, contact, country, email, grade }) }
          );
          const refreshed = await api<{ customers?: typeof state.customers } | typeof state.customers>("/api/customers");
          const list = Array.isArray(refreshed) ? refreshed : (refreshed.customers || []);
          if (list.length) state.customers.splice(0, state.customers.length, ...list);
          if (action === "create-lead") {
            toast(res.duplicate ? "该号码线索已存在（幂等防重）" : `已生成新线索「${company}」`);
          } else if (action === "create-new-customer") {
            toast(`已生成新正式客户「${company}」`);
            if (res.customer?.id) ggWaActiveCustomerId = res.customer.id;
          } else {
            toast(`已完善并保存客户档案「${company}」`);
          }
          renderGgWaThreadList();
          ggWaLastMsgSig = "";
          void loadGgWaMessages(ggWaActiveCustomerId);
        } catch (err) {
          toast(err instanceof Error ? err.message : "建档失败", "error");
        }
      };
      qs<HTMLButtonElement>("#ggWaSaveUpdateCustBtn", crmSide)?.addEventListener("click", () => void submitPromote("update-customer"));
      qs<HTMLButtonElement>("#ggWaCreateNewCustBtn", crmSide)?.addEventListener("click", () => void submitPromote("create-new-customer"));
      qs<HTMLButtonElement>("#ggWaCreateLeadBtn", crmSide)?.addEventListener("click", () => void submitPromote("create-lead"));
    }
    if (webLink) {
      const href = whatsAppWebLink(normalizeWhatsAppPhone(phone));
      webLink.hidden = !href;
      if (href) webLink.href = href;
    }
  }
  try {
    const data = await api<{ messages: WhatsAppMessage[] }>(`/api/whatsapp/gg/customers/${encodeURIComponent(customerId)}/messages`);
    const msgs = data.messages || [];
    const sig = `${customerId}|${msgs.length}|${msgs.map((m) => `${m.id}:${m.contentTranslated ? 1 : 0}:${m.status}`).join(",")}`;
    if (silent && sig === ggWaLastMsgSig) return;
    ggWaLastMsgSig = sig;
    const sameChat = ggWaRenderedChatId === customerId;
    const wasNearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const prevScrollTop = box.scrollTop;
    const prevLen = sameChat ? ggWaRenderedCount : msgs.length;
    ggWaRenderedChatId = customerId;
    ggWaRenderedCount = msgs.length;
    if (!sameChat) ggWaJumpNew = 0;
    // 客户来了新消息（后台同步进来的）→ 自动换一批推荐，不用再手点
    const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
    const inboundKey = `${customerId}|${lastInbound?.id || ""}`;
    if (silent && ggWaLastInboundKey && inboundKey !== ggWaLastInboundKey && lastInbound) {
      void loadGgWaSuggestions(customerId, "instant", false);
      void loadGgWaSuggestStats();
    }
    ggWaLastInboundKey = inboundKey;
    if (!msgs.length) {
      box.innerHTML = `<div class="todo-history-empty">暂无历史消息，可在下方输入并发送，或点顶部「同步真实对话」拉取手机记录</div>`;
      renderGgWaOutbox();
      return;
    }
    const waMediaBlobCache = ((window as unknown as { __ggWaMediaBlobCache?: Map<string, string> }).__ggWaMediaBlobCache ||= new Map<string, string>());
    const resolveAuthMediaUrl = async (url: string): Promise<string> => {
      if (!url || /^(?:blob:|data:|https?:)/i.test(url)) return url;
      const hit = waMediaBlobCache.get(url);
      if (hit) return hit;
      const token = window.localStorage.getItem("goodjob_crm_token") || "";
      const resp = await fetch(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      if (waMediaBlobCache.size >= 120) {
        const oldestKey = waMediaBlobCache.keys().next().value;
        if (oldestKey) {
          const oldestUrl = waMediaBlobCache.get(oldestKey);
          waMediaBlobCache.delete(oldestKey);
          if (oldestUrl) URL.revokeObjectURL(oldestUrl);
        }
      }
      waMediaBlobCache.set(url, blobUrl);
      return blobUrl;
    };

    const openGgWaFilePreview = async (url: string, fileName: string, ext: string, downloadOnly = false) => {
      try {
        const token = window.localStorage.getItem("goodjob_crm_token") || "";
        const resp = await fetch(url, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const blobUrl = URL.createObjectURL(blob);
        if (downloadOnly) {
          const a = document.createElement("a");
          a.href = blobUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
          return;
        }
        document.getElementById("ggWaFilePreviewBackdrop")?.remove();
        const backdrop = document.createElement("div");
        backdrop.id = "ggWaFilePreviewBackdrop";
        backdrop.className = "gg-wa-preview-backdrop";
        let bodyContent = "";
        if (ext === "pdf") {
          bodyContent = `<iframe src="${blobUrl}" style="width:100%;height:72vh;border:0;border-radius:8px;background:#fff;"></iframe>`;
        } else if (["txt", "csv", "json", "md", "log"].includes(ext)) {
          const txt = await blob.text();
          bodyContent = `<pre style="width:100%;max-height:72vh;overflow:auto;margin:0;padding:16px;background:#fff;border:1px solid #e2e8f0;border-radius:8px;font-size:12.5px;line-height:1.6;color:#0f172a;white-space:pre-wrap;word-break:break-word;">${escapeHtml(txt.slice(0, 80000))}</pre>`;
        } else if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) {
          bodyContent = `<img src="${blobUrl}" alt="${escapeHtml(fileName)}" style="max-width:100%;max-height:74vh;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12);">`;
        } else {
          bodyContent = `<div style="text-align:center;padding:36px;color:#475569;"><div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:8px;">${escapeHtml(fileName)}</div><div style="font-size:12.5px;margin-bottom:16px;">该格式暂不支持浏览器内直接渲染，请点击下方按钮下载查看</div><a class="btn primary" href="${blobUrl}" download="${escapeHtml(fileName)}">⬇ 下载文件</a></div>`;
        }
        backdrop.innerHTML = `<div class="gg-wa-preview-dialog">
          <div class="gg-wa-preview-head">
            <div style="min-width:0;"><strong style="font-size:13.5px;color:#0f172a;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(fileName)}</strong></div>
            <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
              <a class="btn" href="${blobUrl}" download="${escapeHtml(fileName)}" style="font-size:12px;padding:4px 10px;">⬇ 下载</a>
              <button type="button" id="ggWaPreviewCloseBtn" class="btn" style="font-size:12px;padding:4px 10px;">关闭 ✕</button>
            </div>
          </div>
          <div class="gg-wa-preview-body">${bodyContent}</div>
        </div>`;
        const close = () => { backdrop.remove(); setTimeout(() => URL.revokeObjectURL(blobUrl), 2000); };
        backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) close(); });
        backdrop.querySelector("#ggWaPreviewCloseBtn")?.addEventListener("click", close);
        document.body.appendChild(backdrop);
      } catch (err) {
        toast(`文件加载失败：${err instanceof Error ? err.message : "请重试"}`, "error");
      }
    };

    // 连续同侧消息合并成一组：只给整组外侧留大圆角，中间接缝收小（WhatsApp 的分组语言）
    const groups = msgs.map((m, i) => {
      const sameAs = (j: number) => j >= 0 && j < msgs.length && (msgs[j].direction === "outbound") === (m.direction === "outbound");
      const prevSame = sameAs(i - 1);
      const nextSame = sameAs(i + 1);
      if (!prevSame && !nextSame) return "single" as const;
      if (!prevSame) return "first" as const;
      if (!nextSame) return "last" as const;
      return "middle" as const;
    });
    const bubbleParts: string[] = [];
    let lastDayKey = "";
    msgs.forEach((m, i) => {
      const dayKey = waDayKey(m.createdAt);
      if (dayKey && dayKey !== lastDayKey) {
        bubbleParts.push(`<div class="gg-wa-day"><span>${escapeHtml(waDayLabel(m.createdAt))}</span></div>`);
        lastDayKey = dayKey;
      }
      bubbleParts.push(waBubbleHtml(m, {
        out: m.direction === "outbound",
        cachedSrc: waMediaBlobCache.get(m.mediaUrl || "") || "",
        group: groups[i]
      }, { customerLabel: customer.contact || customer.company }).html);
    });
    box.innerHTML = bubbleParts.join("");
    renderGgWaOutbox();
    mountGgWaVoicePlayers(box, resolveAuthMediaUrl);
    mountGgWaVideoPosters(box);
    qsa<HTMLButtonElement>("[data-gg-file-preview]", box).forEach((btn) => {
      btn.addEventListener("click", () => {
        void openGgWaFilePreview(btn.dataset.ggFilePreview || "", btn.dataset.ggFileName || "文件", btn.dataset.ggFileExt || "pdf", false);
      });
    });
    // 图片 / 视频走灯箱（深色全屏），文件仍走带预览/下载的弹窗
    qsa<HTMLElement>("[data-gg-lightbox]", box).forEach((el) => {
      el.addEventListener("click", () => {
        openGgWaMediaLightbox(el.dataset.ggLightbox === "video" ? "video" : "image", el.dataset.ggMediaUrl || "", resolveAuthMediaUrl);
      });
    });
    // 鉴权拉取图片/语音/视频并缓存为 Blob URL，彻底解决 <img>/<audio>/<video> 直连 401 无法显示的问题
    qsa<HTMLImageElement | HTMLAudioElement | HTMLVideoElement>("[data-gg-auth-media]", box).forEach((el) => {
      const mediaPath = el.dataset.ggAuthMedia || "";
      if (!mediaPath) return;
      void resolveAuthMediaUrl(mediaPath)
        .then((blobUrl) => {
          el.src = blobUrl;
          el.removeAttribute("data-gg-auth-media");
        })
        .catch(() => {
          if (el instanceof HTMLImageElement) {
            el.alt = "图片加载失败";
          }
        });
    });
    qsa<HTMLButtonElement>("[data-gg-file-download]", box).forEach((btn) => {
      btn.addEventListener("click", () => {
        void openGgWaFilePreview(btn.dataset.ggFileDownload || "", btn.dataset.ggFileName || "文件", btn.dataset.ggFileExt || "file", true);
      });
    });
    qsa<HTMLButtonElement>("[data-gg-quote-id]", box).forEach((btn) => {
      btn.addEventListener("click", () => {
        ggWaQuotedMsg = {
          id: btn.dataset.ggQuoteId || "",
          waMessageId: btn.dataset.ggQuoteWa || "",
          senderName: btn.dataset.ggQuoteSender || "客户",
          preview: btn.dataset.ggQuoteText || "[消息]"
        };
        renderGgWaQuoteBar();
        qs<HTMLTextAreaElement>("#ggWaComposerInput")?.focus();
      });
    });
    qsa<HTMLButtonElement>("[data-gg-resend]", box).forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (btn.disabled) return;
        // 按钮里是红色感叹号的 svg，不能改 textContent（会把图标擦掉），用忙碌态表现
        btn.disabled = true;
        btn.classList.add("is-busy");
        btn.title = "正在重发…";
        try {
          await api(`/api/whatsapp/gg/messages/${encodeURIComponent(btn.dataset.ggResend || "")}/resend`, { method: "POST" });
          ggWaLastMsgSig = "";
          void loadGgWaMessages(customerId, true);
        } catch (err) {
          toast(err instanceof Error ? err.message : "重发失败", "error");
          btn.disabled = false;
          btn.classList.remove("is-busy");
        }
      });
    });
    qsa<HTMLButtonElement>("[data-gg-copy-msg]", box).forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.ggCopyMsg || "");
          toast("消息内容已复制");
        } catch {
          toast("复制失败，请手动选中复制", "error");
        }
      });
    });
    qsa<HTMLButtonElement>("[data-gg-trans-msg]", box).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mid = btn.dataset.ggTransMsg || "";
        if (!mid) return;
        btn.disabled = true;
        btn.textContent = "翻译中…";
        try {
          await api(`/api/whatsapp/messages/${encodeURIComponent(mid)}/translate`, { method: "POST" });
          toast("翻译完成");
          ggWaLastMsgSig = "";
          void loadGgWaMessages(customerId);
        } catch (err) {
          toast(err instanceof Error ? err.message : "翻译失败（可在设置中配置 AI 翻译）", "error");
          btn.disabled = false;
          btn.textContent = "翻译";
        }
      });
    });
    // 未读分割线：打开会话那一刻记住第一条未读，之后静默刷新也一直保留，直到切走
    let dividerEl: HTMLElement | null = null;
    if (ggWaUnreadDivider && ggWaUnreadDivider.customerId === customerId) {
      if (!ggWaUnreadDivider.firstId) {
        const inbound = msgs.filter((m) => m.direction === "inbound");
        ggWaUnreadDivider.firstId = inbound[Math.max(0, inbound.length - ggWaUnreadDivider.count)]?.id || "";
      }
      const row = ggWaUnreadDivider.firstId ? box.querySelector<HTMLElement>(`[data-gg-msg-row="${CSS.escape(ggWaUnreadDivider.firstId)}"]`) : null;
      if (row) {
        row.insertAdjacentHTML("beforebegin", `<div class="gg-wa-unread-divider"><span>${ggWaUnreadDivider.count} 条未读消息</span></div>`);
        dividerEl = row.previousElementSibling as HTMLElement | null;
      }
    }
    const keepPosition = silent && sameChat && !wasNearBottom;
    if (keepPosition) {
      // 用户在往上翻：原地不动，新来的客户消息计数到「↓」按钮上
      box.scrollTop = prevScrollTop;
      const added = msgs.slice(prevLen).filter((m) => m.direction === "inbound").length;
      if (added > 0) ggWaJumpNew += added;
      paintGgWaJump(box);
    } else if (!silent && dividerEl) {
      box.scrollTop = Math.max(0, dividerEl.offsetTop - 80);
      paintGgWaJump(box);
    } else {
      box.scrollTop = box.scrollHeight;
      ggWaJumpNew = 0;
      paintGgWaJump(box);
    }
    // 图片/视频要等元数据到了才有真实高度，上面那次贴底会被后到的高度挤掉，
    // 表现为「打开会话看不到最新一条，最后一条被输入框压住」。这里在 1 秒内补几次贴底，
    // 一旦用户自己滚过滚轮/滑过屏就立刻收手，不跟用户抢滚动条。
    if (!silent && !dividerEl) {
      let userMoved = false;
      const flag = () => { userMoved = true; };
      box.addEventListener("wheel", flag, { passive: true, once: true });
      box.addEventListener("touchmove", flag, { passive: true, once: true });
      const pin = () => { if (!userMoved) box.scrollTop = box.scrollHeight; };
      requestAnimationFrame(pin);
      window.setTimeout(pin, 260);
      window.setTimeout(pin, 900);
      window.setTimeout(() => {
        box.removeEventListener("wheel", flag);
        box.removeEventListener("touchmove", flag);
      }, 1400);
    }
    if (!silent) {
      void loadGgWaSuggestions(customerId, "instant", false);
    }
    bindGgWaBotDraftBar();
    void loadGgWaBotDraft(customerId);
  } catch (err) {
    // 不要静默吞错：渲染期异常（如 decodeURIComponent 遇到非法 %xx）与网络失败要能区分，
    // 否则界面只留一句「消息加载失败」，排查时无从下手。
    console.error("[ggWa] 消息渲染失败", err);
    if (!silent) {
      const detail = err instanceof Error ? err.message : String(err || "未知错误");
      box.innerHTML = `<div class="todo-history-empty">消息加载失败：${escapeHtml(detail)}</div>`;
    }
  }
}

/** 拉起工作台时补一次深同步：把昨晚手机上聊过、不在最近几十条里的历史拉回来。 */
async function catchUpGgWaHistory() {
  // 每次会话只自动深同步一次（10 分钟内不重复），避免切视图就重扫 100 个会话。
  if (Date.now() - ggWaLastDeepSyncAt < 10 * 60 * 1000) return;
  try {
    const st = await api<{ liveStatus?: string }>("/api/whatsapp/gg/status");
    if (st.liveStatus !== "connected") return;
    ggWaLastDeepSyncAt = Date.now();
    const res = await api<{ syncedChats?: number; syncedMessages?: number }>("/api/whatsapp/gg/sync-chats", {
      method: "POST",
      body: JSON.stringify({ deep: true })
    });
    await loadGgWaThreads(true);
    void pollWaNavUnread();
    if ((res.syncedMessages || 0) > 0) {
      toast(`已补同步 ${res.syncedMessages} 条历史消息（含手机端昨晚对话）`, "ok");
    }
  } catch {
    // 补同步失败不阻断工作台；后台 fast 同步仍在跑。
  }
}

export async function initGoldenGainWhatsAppWorkbench() {
  if (!qs<HTMLElement>("#ggWaChatGrid")) return;
  if (!ggWaBound) {
    ggWaBound = true;
    restoreGgWaNavFold();
    qs<HTMLButtonElement>("#ggWaNavFoldBtn")?.addEventListener("click", () => setGgWaNavFolded(!ggWaNavFolded));
    qs<HTMLButtonElement>("#ggWaNewChatBtn")?.addEventListener("click", () => openGgWaNewChat());
    // 手机号链接是渲染时动态生成的，只能委托；捕获阶段拿不到就先冒泡处理
    qs<HTMLElement>("#ggWaMessagesList")?.addEventListener("click", (ev) => {
      const link = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-gg-wa-phone]");
      if (!link) return;
      ev.preventDefault();
      void handleGgWaPhoneClick(link.dataset.ggWaPhone || "");
    });
    qs<HTMLInputElement>("#ggWaThreadSearch")?.addEventListener("input", renderGgWaThreadList);
    qsa<HTMLButtonElement>("[data-gg-list-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ggWaListMode = (btn.dataset.ggListMode === "customers" ? "customers" : "chats");
        qsa<HTMLButtonElement>("[data-gg-list-mode]").forEach((b) => b.classList.toggle("active", b === btn));
        renderGgWaThreadList();
      });
    });
    qs<HTMLButtonElement>("#ggWaStartScanBtn")?.addEventListener("click", async () => {
      const proxyUrl = qs<HTMLInputElement>("#ggWaProxyInput")?.value.trim() || "";
      const qrBox = qs<HTMLElement>("#ggWaQrBox");
      const qrWrap = qs<HTMLElement>("#ggWaQrImgWrap");
      const qrHint = qs<HTMLElement>("#ggWaQrHint");
      try {
        if (qrBox) { qrBox.hidden = false; qrBox.style.display = "flex"; }
        if (qrWrap) qrWrap.innerHTML = `<span style="font-size:12px;color:var(--muted,#64748b);">正在启动无头浏览器生成二维码…</span>`;
        const res = await api<{ clientId: string }>("/api/whatsapp/gg/web-scan/start", {
          method: "POST",
          body: JSON.stringify({ proxyUrl })
        });
        stopGgWaQrPolling();
        const poll = async () => {
          try {
            const q = await api<{ status: string; hasQr: boolean; qrDataUrl: string; loadingInfo?: string; error?: string; phoneNumber?: string }>(`/api/whatsapp/gg/qr/${encodeURIComponent(res.clientId)}`);
            if (q.status === "connected") {
              stopGgWaQrPolling();
              if (qrBox) { qrBox.hidden = true; qrBox.style.display = "none"; }
              toast(`WhatsApp 已扫码连接：${q.phoneNumber || "成功"}`);
              void refreshGgWaStatus();
              return;
            }
            if (q.hasQr && q.qrDataUrl && qrWrap) {
              qrWrap.innerHTML = `<img src="${q.qrDataUrl}" alt="WhatsApp QR" style="width:210px;height:210px;object-fit:contain;">`;
            }
            if (qrHint) {
              qrHint.textContent = q.error
                ? `连接异常：${q.error}`
                : q.loadingInfo
                  ? `加载进度：${q.loadingInfo}`
                  : "打开手机 WhatsApp → 设置 → 已关联的设备 → 关联新设备，扫描左侧二维码。";
            }
          } catch {}
        };
        void poll();
        ggWaQrTimer = window.setInterval(() => void poll(), 2500);
      } catch (error) {
        toast(error instanceof Error ? error.message : "启动扫码失败", "error");
      }
    });
    qs<HTMLButtonElement>("#ggWaAiRefreshBtn")?.addEventListener("click", async (ev) => {
      if (!ggWaActiveCustomerId) { toast("请先选择左侧会话", "error"); return; }
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = "生成中…";
      try {
        await loadGgWaSuggestions(ggWaActiveCustomerId, "ai", true);
      } finally {
        btn.disabled = false;
        btn.textContent = "↻ AI 精修";
      }
    });
    qs<HTMLButtonElement>("#ggWaCancelScanBtn")?.addEventListener("click", () => {
      stopGgWaQrPolling();
      const qrBox = qs<HTMLElement>("#ggWaQrBox");
      if (qrBox) { qrBox.hidden = true; qrBox.style.display = "none"; }
    });
    qs<HTMLButtonElement>("#ggWaSyncChatsBtn")?.addEventListener("click", async () => {
      try {
        const res = await api<{ syncedChats?: number; syncedMessages?: number; waking?: boolean; message?: string }>("/api/whatsapp/gg/sync-chats", { method: "POST" });
        toast(res.waking ? (res.message || "正在免扫码唤醒会话…") : `已同步 ${res.syncedChats || 0} 个会话、${res.syncedMessages || 0} 条消息`);
        const refreshed = await api<{ customers?: typeof state.customers } | typeof state.customers>("/api/customers");
        const list = Array.isArray(refreshed) ? refreshed : (refreshed.customers || []);
        if (list.length) state.customers.splice(0, state.customers.length, ...list);
        await loadGgWaThreads();
        if (ggWaActiveCustomerId) void loadGgWaMessages(ggWaActiveCustomerId);
      } catch (error) {
        toast(error instanceof Error ? error.message : "同步对话失败", "error");
      }
    });
    // 全量同步最近一周：后端分批后台跑（每批 12 个会话，批间让出给实时同步），这里轮询进度。
    // 页面刷新后再进来，若任务还在跑会自动接上进度显示。
    type GgWaHistoryJob = { state: "running" | "done" | "failed"; totalChats: number; doneChats: number; syncedMessages: number; mediaBackfilled: number; failedBatches: number; message: string; reason: string };
    const historyBtn = qs<HTMLButtonElement>("#ggWaSyncHistoryBtn");
    const historyIdleLabel = historyBtn?.textContent || "全量同步一周";
    let historyPollTimer = 0;
    const paintHistoryJob = (job: GgWaHistoryJob) => {
      if (!historyBtn) return;
      historyBtn.disabled = job.state === "running";
      historyBtn.textContent = job.state === "running"
        ? (job.totalChats ? `同步中 ${job.doneChats}/${job.totalChats} 会话 · 新增 ${job.syncedMessages} 条` : "同步中 · 准备中…")
        : historyIdleLabel;
      historyBtn.title = job.message || "";
    };
    const pollHistoryJob = (announce: boolean) => {
      window.clearInterval(historyPollTimer);
      historyPollTimer = window.setInterval(async () => {
        try {
          const { job } = await api<{ job: GgWaHistoryJob | null }>("/api/whatsapp/gg/sync-history/status");
          if (!job) { window.clearInterval(historyPollTimer); if (historyBtn) { historyBtn.disabled = false; historyBtn.textContent = historyIdleLabel; } return; }
          paintHistoryJob(job);
          if (job.state === "running") return;
          window.clearInterval(historyPollTimer);
          if (announce) toast(job.state === "done" ? job.message : `全量同步中断：${job.message}`, job.state === "done" ? "ok" : "error");
          const refreshed = await api<{ customers?: typeof state.customers } | typeof state.customers>("/api/customers");
          const list = Array.isArray(refreshed) ? refreshed : (refreshed.customers || []);
          if (list.length) state.customers.splice(0, state.customers.length, ...list);
          await loadGgWaThreads();
          if (ggWaActiveCustomerId) { ggWaLastMsgSig = ""; void loadGgWaMessages(ggWaActiveCustomerId); }
        } catch {
          // 网络抖动：下一轮再查
        }
      }, 1500);
    };
    void api<{ job: GgWaHistoryJob | null }>("/api/whatsapp/gg/sync-history/status").then(({ job }) => {
      if (job && job.state === "running" && job.reason === "manual") { paintHistoryJob(job); pollHistoryJob(true); }
    }).catch(() => {});
    historyBtn?.addEventListener("click", async () => {
      const ok = await confirmAction({
        title: "全量同步最近一周的对话？",
        message: "后台从手机端补拉最近 7 天所有私聊的消息，按钮上会显示进度。同步期间可以正常聊天、也可以离开这个页面。",
        confirmLabel: "开始同步"
      });
      if (!ok) return;
      try {
        const res = await api<{ job: GgWaHistoryJob }>("/api/whatsapp/gg/sync-history", { method: "POST", body: JSON.stringify({ days: 7 }) });
        paintHistoryJob(res.job);
        toast(res.job.reason === "manual" ? "全量同步已在后台开始" : "正在进行重连补同步，完成后会显示结果");
        pollHistoryJob(true);
      } catch (error) {
        toast(error instanceof Error ? error.message : "全量同步启动失败", "error");
      }
    });
    qs<HTMLButtonElement>("#ggWaFollowupSyncAllBtn")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = "同步跟进中…";
      try {
        const res = await api<{ writtenCustomers?: number; writtenLeads?: number; conflicts?: number; refineQueued?: number; message?: string }>("/api/whatsapp/gg/followup-sync", {
          method: "POST",
          body: JSON.stringify({ append: false })
        });
        const refreshed = await api<{ customers?: typeof state.customers } | typeof state.customers>("/api/customers");
        const list = Array.isArray(refreshed) ? refreshed : (refreshed.customers || []);
        if (list.length) state.customers.splice(0, state.customers.length, ...list);
        toast(res.message || `批量跟进同步完成：写入客户跟进 ${res.writtenCustomers || 0} 条 · 线索 ${res.writtenLeads || 0} 条${res.conflicts ? ` · 重号冲突 ${res.conflicts} 个` : ""}${res.refineQueued ? "（AI 后台补全总结中）" : ""}`);
        if (ggWaActiveCustomerId) { ggWaLastMsgSig = ""; void loadGgWaMessages(ggWaActiveCustomerId); }
      } catch (err) {
        toast(err instanceof Error ? err.message : "批量同步跟进失败", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "同步跟进";
      }
    });
    // 免扫码恢复：登录态还在（或在隔离区）就不用重扫，直接接回
    // 两个入口共用（顶栏一级按钮 + 连接设置菜单里的按钮），避免两套逻辑走偏
    const runGgWaRecover = async (btn: HTMLButtonElement | null) => {
      const label = btn?.textContent || "↻ 免扫码恢复";
      if (btn) { btn.disabled = true; btn.textContent = "↻ 恢复中…"; }
      try {
        const res = await api<{ ok: boolean; message?: string; fromQuarantine?: boolean; wake?: GgWaWake }>("/api/whatsapp/gg/recover", { method: "POST" });
        if (res.wake) paintGgWaWake(res.wake);
        toast(res.fromQuarantine ? "已从隔离区捞回登录态，正在恢复…" : (res.message || "正在免扫码恢复…"));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toast(msg.includes("NEED_SCAN") || msg.includes("重新扫码") ? "登录态已不在了，需要重新扫码登录" : `恢复失败：${msg}`, "error");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = label; }
        void refreshGgWaStatus();
      }
    };
    qs<HTMLButtonElement>("#ggWaRecoverBtn")?.addEventListener("click", (e) => {
      void runGgWaRecover(e.currentTarget as HTMLButtonElement);
    });
    qs<HTMLButtonElement>("#ggWaTopRecoverBtn")?.addEventListener("click", (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      if (btn.dataset.action === "scan") {
        // 复用现有扫码面板（会新起一个客户端）；旧登录态留在磁盘上不删，扫完即接回
        qs<HTMLButtonElement>("#ggWaStartScanBtn")?.click();
        return;
      }
      void runGgWaRecover(btn);
    });
    qs<HTMLButtonElement>("#ggWaDisconnectBtn")?.addEventListener("click", async () => {
      // 断开是不可逆的（要重新扫码），必须二次确认；以前点一下就真删登录态
      const ok = window.confirm("断开后必须用手机重新扫码才能再次连接，确定要断开吗？");
      if (!ok) return;
      stopGgWaQrPolling();
      await api("/api/whatsapp/gg/disconnect", { method: "POST" });
      toast("已断开 WhatsApp 绑定");
      void refreshGgWaStatus();
    });
    qs<HTMLButtonElement>("#ggWaUnreadFilterBtn")?.addEventListener("click", () => {
      ggWaUnreadOnly = !ggWaUnreadOnly;
      renderGgWaThreadList();
    });
    qs<HTMLButtonElement>("#ggWaQuoteCancelBtn")?.addEventListener("click", () => {
      ggWaQuotedMsg = null;
      renderGgWaQuoteBar();
    });
    /** 文字消息真正发出去的那一步（排队执行、失败可重试；刷新恢复的也走这里） */
    const execGgWaText = (extra: Record<string, unknown> = {}) => async (item: GgWaOutboxItem) => {
      item.stage = "processing";
      item.note = "发送中…";
      updateGgWaOutboxRow(item);
      const autoTranslate = Boolean(qs<HTMLInputElement>("#ggWaAutoTransOut")?.checked);
      const targetLang = qs<HTMLSelectElement>("#ggWaTargetLang")?.value || "auto";
      const res = await api<{ delivery: { mode: string; delivered: boolean; queued?: boolean }; translatedEngine?: string }>("/api/whatsapp/gg/send", {
        method: "POST",
        body: JSON.stringify({ customerId: item.customerId, content: item.text, autoTranslate, targetLang, ...extra })
      });
      const transNote = res.translatedEngine && res.translatedEngine !== "none" ? "（已自动翻译发送）" : "";
      // 成功不再弹提示：气泡上的勾就是结果。只有「没真正发出去」的情况才提醒
      if (!res.delivery.delivered) {
        if (res.delivery.queued) toast(`WhatsApp 正在重连，消息已入待发队列（连上后自动发出）${transNote}`, "warn");
        else toast(`仅本地记录并同步至客户跟进（未绑定号码）${transNote}`);
      }
      void loadGgWaThreads(true);
    };
    ggWaOutboxRestore(execGgWaText());

    qs<HTMLButtonElement>("#ggWaSendBtn")?.addEventListener("click", () => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      const content = input?.value.trim() || "";
      if (!ggWaActiveCustomerId) { toast("请先选择左侧客户", "error"); return; }
      if (!content) { toast("请输入消息内容", "error"); return; }
      const customerId = ggWaActiveCustomerId;
      const quotePayload = ggWaQuotedMsg
        ? { quotedMessageId: ggWaQuotedMsg.waMessageId, quotedSender: ggWaQuotedMsg.senderName, quotedText: ggWaQuotedMsg.preview }
        : {};
      // 点了就清空输入框、先上屏，不等服务器（像微信/WhatsApp 一样可以连着发）
      if (input) input.value = "";
      ggWaQuotedMsg = null;
      renderGgWaQuoteBar();
      const pending = ggWaPendingSuggestion;
      ggWaPendingSuggestion = null;
      void ggWaOutboxAdd({
        localId: `ob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        customerId, kind: "text", text: content, progress: 0, loaded: 0, total: 0, stage: "queued", createdAt: Date.now(),
        exec: execGgWaText(quotePayload)
      }).then((ok) => {
        // 推荐闭环：发出去的是不是推荐话术（原样 / 改过）。完全不像的不算，避免把手打的消息记到推荐头上
        if (!ok || !pending || pending.customerId !== customerId) return;
        const exact = content.trim() === pending.text.trim();
        const similar = exact || ggWaTextSimilarity(content, pending.text) >= 0.35;
        if (similar) {
          void postGgWaSuggestFeedback(customerId, exact ? "sent" : "sent_edited", { id: pending.id, text: content, tag: pending.tag, kbId: pending.kbId, kbTitle: pending.kbTitle }, pending.engine);
        }
      });
    });

    const saveTranslateSettings = async () => {
      try {
        await api("/api/whatsapp/gg/translate-settings", {
          method: "PUT",
          body: JSON.stringify({
            autoTranslateInbound: Boolean(qs<HTMLInputElement>("#ggWaAutoTransIn")?.checked),
            autoTranslateOutbound: Boolean(qs<HTMLInputElement>("#ggWaAutoTransOut")?.checked),
            outboundTargetLang: qs<HTMLSelectElement>("#ggWaTargetLang")?.value || "auto"
          })
        });
      } catch {}
    };
    qs<HTMLInputElement>("#ggWaAutoTransIn")?.addEventListener("change", () => {
      void saveTranslateSettings();
      if (qs<HTMLInputElement>("#ggWaAutoTransIn")?.checked && ggWaActiveCustomerId) {
        void api(`/api/whatsapp/gg/customers/${encodeURIComponent(ggWaActiveCustomerId)}/auto-translate`, { method: "POST" })
          .then(() => { ggWaLastMsgSig = ""; void loadGgWaMessages(ggWaActiveCustomerId); })
          .catch(() => {});
      }
    });
    qs<HTMLInputElement>("#ggWaAutoTransOut")?.addEventListener("change", () => {
      void saveTranslateSettings();
      toast(qs<HTMLInputElement>("#ggWaAutoTransOut")?.checked ? "已开启：发送中文时自动译成外语" : "已关闭：发送前自动翻译");
    });
    qs<HTMLSelectElement>("#ggWaTargetLang")?.addEventListener("change", () => {
      void saveTranslateSettings();
    });

    qs<HTMLButtonElement>("#ggWaTransAllBtn")?.addEventListener("click", async (event) => {
      if (!ggWaActiveCustomerId) { toast("请先选择左侧客户", "error"); return; }
      const btn = event.currentTarget as HTMLButtonElement;
      btn.disabled = true;
      btn.textContent = "翻译中…";
      try {
        const res = await api<{ translatedCount?: number }>(`/api/whatsapp/gg/customers/${encodeURIComponent(ggWaActiveCustomerId)}/auto-translate`, { method: "POST" });
        toast(res.translatedCount ? `已自动翻译 ${res.translatedCount} 条外语消息` : "当前会话外语消息已全部翻译完成");
        ggWaLastMsgSig = "";
        void loadGgWaMessages(ggWaActiveCustomerId);
        void loadGgWaThreads(true);
      } catch (err) {
        toast(err instanceof Error ? err.message : "批量翻译失败", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "译本会话";
      }
    });

    qs<HTMLButtonElement>("#ggWaPreviewTransBtn")?.addEventListener("click", async (event) => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      const text = input?.value.trim() || "";
      if (!text) { toast("请先输入要翻译的内容", "error"); return; }
      const btn = event.currentTarget as HTMLButtonElement;
      const targetLang = qs<HTMLSelectElement>("#ggWaTargetLang")?.value || "auto";
      btn.disabled = true;
      btn.textContent = "翻译中…";
      try {
        const res = await api<{ translated: string; targetLang: string }>("/api/whatsapp/gg/translate-preview", {
          method: "POST",
          body: JSON.stringify({ text, targetLang, customerId: ggWaActiveCustomerId })
        });
        if (input && res.translated) {
          input.value = res.translated;
          input.focus();
          toast(`已翻译为 ${res.targetLang}，可直接编辑或按 Enter 发送`);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : "翻译失败", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "🌐 译成外语";
      }
    });

    /**
     * 发送单个文件。
     * captionOverride：undefined = 用输入框里的文字（发完清空，单选/粘贴/按钮都走这条）；
     * null = 强制不带说明；字符串 = 用指定说明。批量拖拽时只有第一条带输入框说明。
     */
    const uploadMediaFile = async (file: File, _busyBtn?: HTMLButtonElement | null, captionOverride?: string | null, _quiet = false): Promise<boolean> => {
      if (!ggWaActiveCustomerId) { toast("请先选择左侧客户", "error"); return false; }
      // 统一口径：图片、文件、视频、音频一律 30MB 上限（后端同口径校验）。
      // 视频超过 16MB 时后端会用 ffmpeg 压到 15MB 以内再发。
      const t = file.type || "";
      const mediaKind: "image" | "video" | "audio" | "file" = t.startsWith("image/") ? "image" : t.startsWith("video/") ? "video" : t.startsWith("audio/") ? "audio" : "file";
      if (file.size > 30 * 1024 * 1024) {
        toast(`${file.name}：${(file.size / 1024 / 1024).toFixed(1)}MB 超过 30 MB 上限，请压缩后再发`, "error");
        return false;
      }
      const needsCompress = mediaKind === "video" && file.size > 16 * 1024 * 1024;
      const fromComposer = captionOverride === undefined;
      const caption = fromComposer ? (qs<HTMLTextAreaElement>("#ggWaComposerInput")?.value.trim() || "") : (captionOverride || "");
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (input && fromComposer && caption) input.value = "";
      return ggWaOutboxAdd({
        localId: `ob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        customerId: ggWaActiveCustomerId,
        kind: "media",
        text: caption,
        file,
        fileName: file.name,
        mediaKind,
        previewUrl: mediaKind === "image" || mediaKind === "video" ? URL.createObjectURL(file) : undefined,
        progress: 0,
        loaded: 0,
        total: file.size,
        stage: "queued",
        createdAt: Date.now(),
        exec: async (item) => {
          item.stage = "uploading";
          updateGgWaOutboxRow(item);
          const base64Data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("读取文件失败"));
            reader.readAsDataURL(file);
          });
          const body = JSON.stringify({ customerId: item.customerId, fileName: file.name, mimetype: file.type || "application/octet-stream", base64Data, caption: item.text });
          // base64 比原文件大约 1/3，进度按实际字节比例折回原文件大小展示
          const res = await ggWaPostWithProgress<{ delivery: { delivered: boolean } }>("/api/whatsapp/gg/send-media", body, (loaded, total) => {
            const ratio = total ? loaded / total : 0;
            item.progress = Math.min(99, Math.round(ratio * 100));
            item.loaded = Math.round(file.size * ratio);
            if (ratio >= 0.999) {
              item.stage = "processing";
              item.note = needsCompress ? "压缩并发送中…" : "发送到 WhatsApp…";
            }
            updateGgWaOutboxRow(item);
          });
          if (!res.delivery?.delivered) toast(`附件「${file.name}」已上传记录，但没有实时发出（WhatsApp 未连接）`, "warn");
          void loadGgWaThreads(true);
        }
      });
    };

    const bindPicker = (btnSel: string, inputSel: string) => {
      const inp = qs<HTMLInputElement>(inputSel);
      const btn = qs<HTMLButtonElement>(btnSel);
      btn?.addEventListener("click", () => inp?.click());
      inp?.addEventListener("change", () => {
        const files = Array.from(inp.files || []);
        inp.value = "";
        if (files.length) openGgWaSendPreview(files);
      });
    };
    const emojiCatalog: Record<string, string[]> = {
      frequent: ["😊", "👍", "🤝", "🙏", "👌", "🎉", "✅", "🔥", "😄", "😁", "😉", "🫡", "💪", "❤️", "✨", "🚀", "📦", "🚢", "✈️", "📄", "💰", "⏰", "📞", "🌍"],
      faces: ["😀", "😃", "😄", "😁", "😊", "😉", "😍", "🥰", "🤩", "😎", "🤗", "🤔", "😅", "😂", "🤣", "🙂", "😌", "😇", "🥹", "😮", "😢", "😭", "😤", "🙏"],
      business: ["🤝", "💼", "📊", "📈", "📄", "📑", "🧾", "💰", "💳", "🏭", "⚙️", "🔬", "📦", "🚚", "🚢", "✈️", "🌍", "📍", "📅", "⏰", "☎️", "📧", "🔒", "🏆"],
      gestures: ["👍", "👎", "👏", "🙌", "🤝", "🙏", "👌", "✌️", "🤞", "💪", "👉", "👇", "☝️", "👋", "🎉", "🎊", "✅", "☑️", "⭐", "🌟", "🔥", "💯", "❤️", "💚"]
    };
    const emojiBtn = qs<HTMLButtonElement>("#ggWaEmojiBtn");
    const emojiPop = qs<HTMLElement>("#ggWaEmojiPopover");
    const emojiGrid = qs<HTMLElement>("#ggWaEmojiGrid");
    const renderEmojiCat = (cat: string) => {
      if (!emojiGrid) return;
      const list = emojiCatalog[cat] || emojiCatalog.frequent;
      emojiGrid.innerHTML = list.map((em) => `<button type="button" class="gg-wa-emoji-item" data-emoji-val="${em}" title="${em}">${em}</button>`).join("");
      qsa<HTMLButtonElement>("[data-emoji-val]", emojiGrid).forEach((b) => {
        b.addEventListener("click", () => {
          const val = b.dataset.emojiVal || "";
          const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
          if (input && val) {
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? input.value.length;
            input.value = input.value.slice(0, start) + val + input.value.slice(end);
            const pos = start + val.length;
            input.focus();
            input.setSelectionRange(pos, pos);
          }
          if (emojiPop) emojiPop.hidden = true;
        });
      });
    };
    renderEmojiCat("frequent");
    qsa<HTMLButtonElement>("#ggWaEmojiTabs [data-emoji-cat]").forEach((tab) => {
      tab.addEventListener("click", (ev) => {
        ev.stopPropagation();
        qsa<HTMLButtonElement>("#ggWaEmojiTabs [data-emoji-cat]").forEach((t) => t.classList.toggle("active", t === tab));
        renderEmojiCat(tab.dataset.emojiCat || "frequent");
      });
    });
    emojiBtn?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (emojiPop) emojiPop.hidden = !emojiPop.hidden;
    });
    document.addEventListener("click", (ev) => {
      if (!emojiPop || emojiPop.hidden) return;
      const target = ev.target as Node | null;
      if (target && (emojiPop.contains(target) || emojiBtn?.contains(target))) return;
      emojiPop.hidden = true;
    });

    bindPicker("#ggWaPickImageBtn", "#ggWaImageInput");
    bindPicker("#ggWaPickAudioBtn", "#ggWaAudioInput");
    bindPicker("#ggWaPickVideoBtn", "#ggWaVideoInput");
    bindPicker("#ggWaPickFileBtn", "#ggWaFileInput");

    let activeRecorder: MediaRecorder | null = null;
    let recordedChunks: Blob[] = [];
    qs<HTMLButtonElement>("#ggWaRecordVoiceBtn")?.addEventListener("click", async (event) => {
      const btn = event.currentTarget as HTMLButtonElement;
      if (activeRecorder && activeRecorder.state === "recording") {
        activeRecorder.stop();
        if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
        btn.style.color = "";
        btn.title = "按住/点击录音";
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        toast("当前浏览器不支持麦克风录音，请改用「发送语音」上传音频文件", "error");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        recordedChunks = [];
        activeRecorder = new MediaRecorder(stream);
        activeRecorder.ondataavailable = (e) => { if (e.data.size > 0) recordedChunks.push(e.data); };
        activeRecorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(recordedChunks, { type: "audio/webm" });
          const voiceFile = new File([blob], `voice_${Date.now()}.webm`, { type: "audio/webm" });
          void uploadMediaFile(voiceFile);
        };
        activeRecorder.start();
        if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
        btn.innerHTML = `<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#ef4444;"></span>`;
        btn.style.color = "#ef4444";
        btn.title = "停止录音并发送";
        toast("正在录音… 再次点击即可停止并发送");
      } catch {
        toast("未获取到麦克风权限", "error");
      }
    });

    // 右侧四标签页切换（推荐回复 / 客户档案 / 知识库素材 / 快捷话术）
    qsa<HTMLButtonElement>("[data-gg-side-tab]").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const target = tabBtn.dataset.ggSideTab || "reply";
        qsa<HTMLButtonElement>("[data-gg-side-tab]").forEach((b) => b.classList.toggle("active", b === tabBtn));
        const reply = qs<HTMLElement>("#ggWaSideReply");
        const kb = qs<HTMLElement>("#ggWaSideKb");
        const crm = qs<HTMLElement>("#ggWaSideCrm");
        const tpl = qs<HTMLElement>("#ggWaSideTpl");
        if (reply) { reply.hidden = target !== "reply"; reply.style.display = target === "reply" ? "flex" : "none"; }
        if (kb) { kb.hidden = target !== "kb"; kb.style.display = target === "kb" ? "flex" : "none"; }
        if (crm) { crm.hidden = target !== "crm"; crm.style.display = target === "crm" ? "flex" : "none"; }
        if (tpl) { tpl.hidden = target !== "tpl"; tpl.style.display = target === "tpl" ? "flex" : "none"; }
      });
    });

    // 快捷话术一键填入输入框
    qsa<HTMLButtonElement>("[data-gg-tpl-fill]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const composer = qs<HTMLTextAreaElement>("#ggWaComposerInput");
        if (!composer) return;
        const text = btn.dataset.ggTplFill || "";
        composer.value = composer.value.trim() ? `${composer.value.trim()}\n${text}` : text;
        composer.focus();
        toast("快捷话术已填入发送框");
      });
    });

    // Enter 直接发送，Shift+Enter 换行
    const composerEl = qs<HTMLTextAreaElement>("#ggWaComposerInput");
    // 草稿：输入即存；发送后输入框被清空（不触发 input 事件），用 1 秒一次的轻量比对兜住
    composerEl?.addEventListener("input", () => saveGgWaDraft(ggWaActiveCustomerId, composerEl.value));
    window.setInterval(() => {
      if (!composerEl || !ggWaActiveCustomerId) return;
      if ((ggWaDrafts[ggWaActiveCustomerId] || "") !== composerEl.value) {
        saveGgWaDraft(ggWaActiveCustomerId, composerEl.value);
        renderGgWaThreadList();
      }
    }, 1000);
    composerEl?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        qs<HTMLButtonElement>("#ggWaSendBtn")?.click();
      }
    });

    // 支持 Ctrl+V / Cmd+V 直接粘贴截图或文件发送
    composerEl?.addEventListener("paste", (event) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) {
            event.preventDefault();
            // 截图粘贴过来没有文件名，补一个，预览和客户那边都好认
            const named = f.name && f.name !== "image.png" ? f : new File([f], `截图_${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type });
            openGgWaSendPreview([named]);
            break;
          }
        }
      }
    });

    // ===== 拖拽发送 =====
    // 旧实现只挂在 #ggWaMessagesList 上、且只取 files[0]：拖到输入框 / 标题栏 / 卡片留白，
    // 落点就跑到 body，浏览器直接把文件当页面打开，整个 CRM 被顶掉。
    // 现在整个会话面板都是投放区，多文件按顺序发，并对页面级落点做兜底。
    const chatPanelEl = qs<HTMLElement>("#ggWaChatPanel");
    const dropMaskEl = qs<HTMLElement>("#ggWaDropMask");
    const dropTitleEl = qs<HTMLElement>("#ggWaDropTitle");
    const dropSubEl = qs<HTMLElement>("#ggWaDropSub");
    const dragHasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes("Files");

    const showDropMask = () => {
      if (!dropMaskEl) return;
      // 会话标题里带「· 待维护 / · 未命名」这类占位后缀，投放提示只留客户名
      const raw = (qs<HTMLElement>("#ggWaActiveTitle")?.textContent || "").trim();
      const name = (raw.split("·")[0].trim() || raw).slice(0, 22);
      if (dropTitleEl) {
        dropTitleEl.textContent = ggWaActiveCustomerId && name ? `松开即可发送给 ${name}` : "松开即可发送";
      }
      if (dropSubEl) {
        dropSubEl.textContent = ggWaActiveCustomerId
          ? "图片 / 视频 / PDF / Office / ZIP · 单个 ≤30MB · 可一次拖多个"
          : "请先在左侧选中客户，拖入才会发送";
      }
      dropMaskEl.hidden = false;
    };
    const hideDropMask = () => { if (dropMaskEl) dropMaskEl.hidden = true; };

    /** 多文件顺序发送：只有第一条带输入框里的说明，避免同一段话术被复制到每个附件上 */
    const sendDroppedFiles = async (files: File[], caption?: string) => {
      if (!ggWaActiveCustomerId) { toast("请先在左侧选择客户，再拖入文件", "error"); return; }
      const list = files.filter((f) => f.size > 0).slice(0, 10);
      if (!list.length) return;
      if (files.length > list.length) {
        toast(`一次最多 10 个文件，已忽略多出的 ${files.length - list.length} 个`, "error");
      }
      // 一次全部进队：所有文件立刻以「排队中」出现在对话里，按顺序逐个上传
      const results = await Promise.all(list.map((f, i) => uploadMediaFile(f, null, i === 0 ? caption : null, true)));
      const sent = results.filter(Boolean).length;
      if (list.length > 1 && sent < list.length) toast(`${list.length - sent} 个文件发送失败，可在对话里点「重试」`, "error");
    };

    /**
     * 发送前预览（和 WhatsApp 一样）：选文件 / 粘贴截图 / 拖进来都先弹这个窗，
     * 看清楚是哪个文件、写好说明，点「发送」才真的发。以前是选中即发，发错了收不回来。
     */
    const openGgWaSendPreview = (incoming: File[]) => {
      if (!ggWaActiveCustomerId) { toast("请先在左侧选择客户", "error"); return; }
      const MAX = 30 * 1024 * 1024;
      let files = incoming.filter((f) => f.size > 0).slice(0, 10);
      if (incoming.length > 10) toast(`一次最多 10 个文件，已忽略多出的 ${incoming.length - 10} 个`, "error");
      if (!files.length) return;
      const customerId = ggWaActiveCustomerId;
      const rawTitle = (qs<HTMLElement>("#ggWaActiveTitle")?.textContent || "").trim();
      const who = (rawTitle.split("·")[0].trim() || rawTitle).slice(0, 26);
      const composer = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      const urls = new Map<File, string>();
      const urlOf = (f: File) => { let u = urls.get(f); if (!u) { u = URL.createObjectURL(f); urls.set(f, u); } return u; };
      const extOf = (f: File) => (f.name.split(".").pop() || "").toLowerCase();
      const kindOf = (f: File) => {
        const t = f.type || "";
        const ext = extOf(f);
        if (t.startsWith("image/")) return "image";
        if (t.startsWith("video/")) return "video";
        if (t.startsWith("audio/")) return "audio";
        if (ext === "pdf" || t === "application/pdf") return "pdf";
        if (["txt", "csv", "json", "md", "log"].includes(ext)) return "text";
        return "file";
      };
      const sizeLabel = (n: number) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
      const badgeOf = (f: File) => (extOf(f) || "FILE").toUpperCase().slice(0, 4);
      let active = 0;

      document.getElementById("ggWaSendPreviewBackdrop")?.remove();
      const backdrop = document.createElement("div");
      backdrop.id = "ggWaSendPreviewBackdrop";
      backdrop.className = "gg-wa-preview-backdrop";
      backdrop.innerHTML = `<div class="gg-wa-preview-dialog gg-wa-send-preview" role="dialog" aria-label="发送前预览">
        <div class="gg-wa-preview-head">
          <div style="min-width:0;"><strong class="gg-wa-sp-title"></strong><div class="gg-wa-sp-sub"></div></div>
          <button type="button" class="btn" data-sp-close style="font-size:12px;padding:4px 10px;">取消 ✕</button>
        </div>
        <div class="gg-wa-preview-body gg-wa-sp-stage"></div>
        <div class="gg-wa-sp-strip"></div>
        <div class="gg-wa-sp-foot">
          <textarea class="gg-wa-sp-caption" rows="2" placeholder="添加说明（可选），Enter 发送，Shift+Enter 换行"></textarea>
          <button type="button" class="btn primary gg-wa-sp-send" data-sp-send>发送</button>
        </div>
      </div>`;
      const stage = backdrop.querySelector<HTMLElement>(".gg-wa-sp-stage")!;
      const strip = backdrop.querySelector<HTMLElement>(".gg-wa-sp-strip")!;
      const caption = backdrop.querySelector<HTMLTextAreaElement>(".gg-wa-sp-caption")!;
      const sendBtn = backdrop.querySelector<HTMLButtonElement>("[data-sp-send]")!;
      caption.value = composer?.value.trim() || "";

      const close = () => {
        backdrop.remove();
        document.removeEventListener("keydown", onKey, true);
        setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 1500);
      };
      const sendable = () => files.filter((f) => f.size <= MAX);

      const renderStage = () => {
        const f = files[active];
        if (!f) return;
        const k = kindOf(f);
        const tooBig = f.size > MAX ? `<div class="gg-wa-sp-warn">超过 30 MB 上限，这个文件不会发送</div>` : "";
        if (k === "image") stage.innerHTML = `<img src="${urlOf(f)}" alt="${escapeHtml(f.name)}" class="gg-wa-sp-media">${tooBig}`;
        else if (k === "video") stage.innerHTML = `<video src="${urlOf(f)}" controls playsinline class="gg-wa-sp-media"></video>${f.size > 16 * 1024 * 1024 && f.size <= MAX ? `<div class="gg-wa-sp-note">超过 16 MB，发送时会自动压缩</div>` : ""}${tooBig}`;
        else if (k === "audio") stage.innerHTML = `<div class="gg-wa-sp-filecard"><div class="gg-wa-file-icon">♪</div><div class="gg-wa-sp-fname">${escapeHtml(f.name)}</div><audio src="${urlOf(f)}" controls style="width:100%;max-width:420px;"></audio></div>${tooBig}`;
        else if (k === "pdf") stage.innerHTML = `<iframe src="${urlOf(f)}" class="gg-wa-sp-pdf" title="${escapeHtml(f.name)}"></iframe>${tooBig}`;
        else if (k === "text") {
          stage.innerHTML = `<pre class="gg-wa-sp-text">读取中…</pre>${tooBig}`;
          void f.slice(0, 40000).text().then((t) => { const pre = stage.querySelector("pre"); if (pre && files[active] === f) pre.textContent = t; });
        } else {
          stage.innerHTML = `<div class="gg-wa-sp-filecard"><div class="gg-wa-file-icon">${escapeHtml(badgeOf(f))}</div><div class="gg-wa-sp-fname">${escapeHtml(f.name)}</div><div class="gg-wa-sp-fmeta">${sizeLabel(f.size)} · 此格式浏览器无法直接预览，客户收到的是原文件</div></div>${tooBig}`;
        }
      };
      const renderChrome = () => {
        const n = sendable().length;
        backdrop.querySelector<HTMLElement>(".gg-wa-sp-title")!.textContent = who ? `发送给 ${who}` : "发送文件";
        const f = files[active];
        backdrop.querySelector<HTMLElement>(".gg-wa-sp-sub")!.textContent = f ? `${f.name} · ${sizeLabel(f.size)}${files.length > 1 ? `  （${active + 1}/${files.length}，说明只附在第一个文件上）` : ""}` : "";
        sendBtn.textContent = n > 1 ? `发送 ${n} 个` : "发送";
        sendBtn.disabled = n === 0;
        strip.hidden = files.length < 2;
        strip.innerHTML = files.map((x, i) => {
          const k = kindOf(x);
          const inner = k === "image" ? `<img src="${urlOf(x)}" alt="">` : k === "video" ? `<video src="${urlOf(x)}" muted preload="metadata"></video>` : `<span>${escapeHtml(badgeOf(x))}</span>`;
          return `<div class="gg-wa-sp-thumb${i === active ? " active" : ""}${x.size > MAX ? " bad" : ""}" data-sp-idx="${i}" title="${escapeHtml(x.name)}">${inner}<button type="button" class="gg-wa-sp-rm" data-sp-rm="${i}" aria-label="移除">×</button></div>`;
        }).join("");
        qsa<HTMLElement>("[data-sp-idx]", strip).forEach((el) => el.addEventListener("click", () => { active = Number(el.dataset.spIdx); renderAll(); }));
        qsa<HTMLButtonElement>("[data-sp-rm]", strip).forEach((b) => b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const i = Number(b.dataset.spRm);
          files = files.filter((_, j) => j !== i);
          if (!files.length) { close(); return; }
          active = Math.min(active, files.length - 1);
          renderAll();
        }));
      };
      const renderAll = () => { renderStage(); renderChrome(); };

      const doSend = () => {
        const list = sendable();
        if (!list.length) return;
        if (ggWaActiveCustomerId !== customerId) { toast("会话已切换，请重新选择文件", "error"); close(); return; }
        const text = caption.value.trim();
        // 说明已经搬进预览窗了，输入框里那段不要再留着重复发
        if (composer && text && composer.value.trim() === text) composer.value = "";
        close();
        void sendDroppedFiles(list, text);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") { ev.preventDefault(); close(); }
      };
      caption.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); doSend(); }
      });
      sendBtn.addEventListener("click", doSend);
      backdrop.querySelector("[data-sp-close]")?.addEventListener("click", close);
      backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) close(); });
      document.addEventListener("keydown", onKey, true);
      document.body.appendChild(backdrop);
      renderAll();
      caption.focus();
    };

    if (chatPanelEl) {
      chatPanelEl.addEventListener("dragenter", (event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        showDropMask();
      });
      chatPanelEl.addEventListener("dragover", (event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        showDropMask();
      });
      // dragleave 会在子元素之间反复触发：只有真正离开面板才收遮罩
      chatPanelEl.addEventListener("dragleave", (event) => {
        const to = event.relatedTarget as Node | null;
        if (to && chatPanelEl.contains(to)) return;
        hideDropMask();
      });
      chatPanelEl.addEventListener("drop", (event) => {
        if (!dragHasFiles(event)) return;
        event.preventDefault();
        hideDropMask();
        const files = Array.from(event.dataTransfer?.files || []);
        if (files.length) openGgWaSendPreview(files);
      });
    }

    // 页面级兜底：在 WhatsApp 页把文件丢到面板外时，别让浏览器把文件当页面打开
    const waDragGuard = (event: DragEvent) => {
      if (!dragHasFiles(event)) return;
      const view = qs<HTMLElement>("#whatsapp");
      if (!view || view.offsetParent === null) return;
      event.preventDefault();
      if (event.type === "dragover" && event.dataTransfer) {
        const inside = !!chatPanelEl && !!event.target && chatPanelEl.contains(event.target as Node);
        event.dataTransfer.dropEffect = inside ? "copy" : "none";
      }
    };
    window.addEventListener("dragover", waDragGuard);
    window.addEventListener("drop", waDragGuard);

    // 每 1.5 秒静默轮询当前对话新消息（防重叠，仅在消息或译文变化时刷新，不打断语音/视频播放）
    if (!ggWaLivePollTimer) {
      let pollBusy = false;
      let liveTick = 0;
      ggWaLivePollTimer = window.setInterval(async () => {
        if (pollBusy) return;
        // 推送通着时新消息会即时推过来，这里降成 15 秒兜底一次
        liveTick += 1;
        // Bot 草稿是收到消息后延时生成的，不会引起消息变化，20 秒查一次
        if (liveTick % 13 === 0 && ggWaActiveCustomerId) void loadGgWaBotDraft(ggWaActiveCustomerId);
        if (ggWaStreamOpen && liveTick % 10 !== 0) return;
        const grid = qs<HTMLElement>("#ggWaChatGrid");
        if (!grid || grid.offsetParent === null || !ggWaActiveCustomerId) return;
        pollBusy = true;
        try {
          await loadGgWaMessages(ggWaActiveCustomerId, true);
        } finally {
          pollBusy = false;
        }
      }, 1500);
    }

    // 每 10 秒静默刷新左侧会话列表：后台增量同步把手机端发出/收到的消息补进库里之后，
    // 列表的预览、未读角标、排序都得跟着动，不能只刷新当前打开的那一个会话。
    if (!ggWaThreadPollTimer) {
      let listBusy = false;
      let listTick = 0;
      ggWaThreadPollTimer = window.setInterval(async () => {
        if (listBusy) return;
        listTick += 1;
        if (ggWaStreamOpen && listTick % 3 !== 0) return;
        const list = qs<HTMLElement>("#ggWaThreadList");
        if (!list || list.offsetParent === null) return;
        listBusy = true;
        const scrollTop = list.scrollTop;
        try {
          await loadGgWaThreads(true);
          list.scrollTop = scrollTop;
        } finally {
          listBusy = false;
        }
      }, 10000);
    }
  }
  bindKnowledgeBatchAndWaSync();
  renderWaKnowledgeDrawerList();
  void loadGgWaThreads().then(() => {
    if (!ggWaActiveCustomerId && ggWaThreadsCache.length) {
      ggWaActiveCustomerId = ggWaThreadsCache[0].customerId;
      renderGgWaThreadList();
    }
    if (ggWaActiveCustomerId) {
      const c = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (c && !c.value && ggWaDrafts[ggWaActiveCustomerId]) c.value = ggWaDrafts[ggWaActiveCustomerId];
      void loadGgWaMessages(ggWaActiveCustomerId);
    }
  });
  void refreshGgWaStatus();
  // 进入视图即静默预唤醒：把 8-15 秒冷启动藏在用户浏览会话列表的时间里
  void warmUpGgWaConnection();
  // 在线保活：网页开着期间定期检测，掉线自动免扫码接回，不用手动点「立即恢复」
  startGgWaKeepAlive();
  void catchUpGgWaHistory();
  void api<{ settings?: { autoTranslateInbound: boolean; autoTranslateOutbound: boolean; outboundTargetLang: string } }>("/api/whatsapp/gg/translate-settings")
    .then((res) => {
      const s = res.settings;
      if (!s) return;
      const inEl = qs<HTMLInputElement>("#ggWaAutoTransIn");
      const outEl = qs<HTMLInputElement>("#ggWaAutoTransOut");
      const langEl = qs<HTMLSelectElement>("#ggWaTargetLang");
      if (inEl) inEl.checked = Boolean(s.autoTranslateInbound);
      if (outEl) outEl.checked = Boolean(s.autoTranslateOutbound);
      if (langEl && s.outboundTargetLang) langEl.value = s.outboundTargetLang;
    })
    .catch(() => {});
}
