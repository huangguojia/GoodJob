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
import { waBubbleHtml, waDayKey, waDayLabel, waTicksHtml } from "./whatsapp-bubble";

let whatsappRefreshTimer = 0;
let whatsappRefreshing = false;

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
    // 休眠中（浏览器会话关了但登录态还在）：顺手唤醒，免得进去了发不出消息
    if (status.hibernated) {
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

function updateWhatsAppStatus() {
  const unread = state.whatsappThreads.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  const navUnread = qs<HTMLElement>("#waNavUnread");
  if (navUnread) {
    navUnread.hidden = unread === 0;
    navUnread.textContent = unread > 99 ? "99+" : String(unread);
  }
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
    const statusText = qs<HTMLElement>("#ggWaStatusText");
    const healthBadge = qs<HTMLElement>("#ggWaHealthBadge");
    const proxyInput = qs<HTMLInputElement>("#ggWaProxyInput");
    const wakeBtn = qs<HTMLButtonElement>("#ggWaWakeBtn");
    const discBtn = qs<HTMLButtonElement>("#ggWaDisconnectBtn");
    const hiberBtn = qs<HTMLButtonElement>("#ggWaHibernateBtn");
    if (proxyInput && !proxyInput.value && st.proxyUrl) proxyInput.value = st.proxyUrl;
    const dot = qs<HTMLElement>("#ggWaDot");
    if (dot) {
      dot.className = `gg-wa-dot ${st.status === "connected" && st.liveStatus === "connected" ? "is-online" : (st.waking || st.hibernated || st.status === "qr-pending") ? "is-warn" : ""}`;
    }
    if (statusText) {
      if (st.status === "connected" && st.liveStatus === "connected") {
        statusText.textContent = `已连接：${st.phoneNumber || "WhatsApp Web"}`;
      } else if (st.waking) {
        statusText.textContent = "正在免扫码唤醒会话…";
      } else if (st.hibernated) {
        const qCount = Number((st as { queuedOutboxCount?: number }).queuedOutboxCount || 0);
        statusText.textContent = qCount > 0
          ? `已休眠省内存（${st.phoneNumber || "已保存"} · ⏳ 待发 ${qCount} 条）`
          : `已休眠省内存（${st.phoneNumber || "已保存"}）`;
      } else if (st.status === "qr-pending") {
        statusText.textContent = "等待手机扫码确认…";
      } else {
        statusText.textContent = "未扫码绑定";
      }
    }
    if (healthBadge && st.serverHealth) {
      healthBadge.textContent = `可用内存 ${st.serverHealth.availableMb} MB · 活跃会话 ${st.serverHealth.activeWaClients}`;
      healthBadge.title = st.serverHealth.advice;
      healthBadge.className = `badge ${st.serverHealth.level === "danger" ? "red" : st.serverHealth.level === "warn" ? "amber" : "green"}`;
    }
    if (wakeBtn) wakeBtn.hidden = !st.hibernated;
    if (discBtn) discBtn.hidden = st.mode === "unbound";
    if (hiberBtn) hiberBtn.hidden = st.liveStatus !== "connected";
  } catch {
    const statusText = qs<HTMLElement>("#ggWaStatusText");
    if (statusText) statusText.textContent = "WhatsApp 状态读取失败";
  }
}

// 头像色板：低饱和同色系（青灰 / 蓝灰 / 暖灰 / 梅灰 / 石墨），靠明度与轻微色相区分，
// 不再用黄/粉/紫/亮绿那种彩虹轮转，视觉上更像 WhatsApp 的克制灰阶。
const GG_AVATAR_STYLES = [
  "background:#e3f0ee;color:#0f766e;",
  "background:#e6edf6;color:#33517d;",
  "background:#eef0f2;color:#556069;",
  "background:#f2efe8;color:#6b5a3c;",
  "background:#f3ecf0;color:#7c4a63;"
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
      unreadBtn.style.background = ggWaUnreadOnly ? "#10b981" : (totalUnread > 0 ? "#ecfdf5" : "#f8fafc");
      unreadBtn.style.color = ggWaUnreadOnly ? "#ffffff" : (totalUnread > 0 ? "#047857" : "#475569");
      unreadBtn.style.borderColor = ggWaUnreadOnly ? "#10b981" : (totalUnread > 0 ? "#a7f3d0" : "#e2e8f0");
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
        ? `<span data-gg-clock-tz="${escapeHtml(tzInfo.tz)}" title="对方当地时间：${escapeHtml(tzInfo.region)} (${escapeHtml(tzInfo.tz)})" style="font-size:10.5px;font-variant-numeric:tabular-nums;padding:1px 5px;border-radius:6px;flex-shrink:0;${clock.isDay ? "background:#fef9c3;color:#854d0e;" : "background:#e2e8f0;color:#475569;"}">${clock.icon} ${clock.hhmm}</span>`
        : "";
      // 会话列表也显示最后一条的送达状态（WhatsApp Web 的行为）：
      // 出向消息在预览文字前放一个小勾，比「我: 」两个字更省地方也更好认。
      // 勾是 HTML，必须和转义后的纯文本分开插，拼进 preview 会被 escapeHtml 变成字符串。
      const lastTick = t.lastDirection === "outbound" ? waTicksHtml(t.lastStatus, true) : "";
      const preview = t.lastMessageText
        ? waPreviewText(t.lastMessageText).slice(0, 32)
        : `${tzInfo?.region || t.country || "海外"} · ${phone || "WhatsApp"}`;
      const timeLabel = t.lastMessageAt ? waFormatTime(t.lastMessageAt).replace(/^\d{2}\/\d{2}\s+/, "") : "";
      const unreadBadge = unread > 0
        ? `<span class="gg-wa-unread-pill" title="${unread} 条未读消息">${unread > 99 ? "99+" : unread}</span>`
        : "";
      return `<button type="button" class="gg-wa-item ${active ? "active" : ""}" data-gg-wa-cust="${escapeHtml(t.customerId)}">
        <div style="display:flex;align-items:center;gap:9px;width:100%;">
          <span class="gg-wa-avatar" style="${ggAvatarStyle(t.company || phone)}">${escapeHtml(initial)}</span>
          <div style="min-width:0;flex:1;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
              <strong style="font-size:13px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.company || t.contact || phone)}</strong>
              ${clockBadge}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:2px;">
              <span style="font-size:11.5px;color:${unread > 0 ? "#0f172a" : "#64748b"};font-weight:${unread > 0 ? "600" : "400"};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${lastTick}${escapeHtml(preview)}</span>
              <span style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;">
                ${timeLabel ? `<span style="font-size:10.5px;color:#94a3b8;font-variant-numeric:tabular-nums;">${escapeHtml(timeLabel)}</span>` : ""}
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
        ? `<span data-gg-clock-tz="${escapeHtml(tzInfo.tz)}" title="对方当地时间：${escapeHtml(tzInfo.region)} (${escapeHtml(tzInfo.tz)})" style="font-size:10.5px;font-variant-numeric:tabular-nums;padding:1px 5px;border-radius:6px;flex-shrink:0;${clock.isDay ? "background:#fef9c3;color:#854d0e;" : "background:#e2e8f0;color:#475569;"}">${clock.icon} ${clock.hhmm}</span>`
        : "";
      return `<button type="button" class="gg-wa-item ${active ? "active" : ""}" data-gg-wa-cust="${escapeHtml(c.id)}">
        <div style="display:flex;align-items:center;gap:9px;width:100%;">
          <span class="gg-wa-avatar" style="${ggAvatarStyle(c.company)}">${escapeHtml(initial)}</span>
          <div style="min-width:0;flex:1;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
              <strong style="font-size:13px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.company)}</strong>
              ${clockBadge || (c.stage ? `<span class="badge blue" style="font-size:10px;padding:1px 6px;flex-shrink:0;">${escapeHtml(c.stage)}</span>` : "")}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;margin-top:2px;">
              <span style="font-size:11.5px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(tzInfo?.region || c.country || "海外")} · ${escapeHtml(phone)}</span>
              ${clockBadge && c.stage ? `<span class="badge blue" style="font-size:9.5px;padding:0 5px;flex-shrink:0;">${escapeHtml(c.stage)}</span>` : ""}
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
function selectGgWaThread(customerId: string) {
  if (!customerId) return;
  ggWaActiveCustomerId = customerId;
  ggWaQuotedMsg = null;
  renderGgWaQuoteBar();
  const hit = ggWaThreadsCache.find((x) => x.customerId === customerId);
  if (hit && Number(hit.unreadCount || 0) > 0) {
    hit.unreadCount = 0;
    void api(`/api/whatsapp/gg/threads/${encodeURIComponent(customerId)}/read`, { method: "POST" }).catch(() => {});
  }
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
let ggWaSuggestReqSeq = 0;

interface GgWaSuggestPayload {
  engine?: string;
  aiAvailable?: boolean;
  kbMs?: number;
  elapsedMs?: number;
  cached?: boolean;
  matchedKnowledge?: Array<{ id: string; title: string; productModel?: string; snippet: string }>;
  replies?: Array<{ tag: string; text: string; kbTitle?: string }>;
}

function renderGgWaSuggestions(data: GgWaSuggestPayload) {
  const chipsEl = qs<HTMLElement>("#ggWaAiChips");
  const kbHitsEl = qs<HTMLElement>("#ggWaAiKbHits");
  const kbSec = qs<HTMLElement>("#ggWaKbSec");
  const statusEl = qs<HTMLElement>("#ggWaAiSpeedBadge");
  const kbCountEl = qs<HTMLElement>("#ggWaKbCount");
  const summaryEl = qs<HTMLElement>("#ggWaAiMiniSummary");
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

  const hits = (data.matchedKnowledge || []).slice(0, 5);
  if (kbHitsEl) {
    kbHitsEl.innerHTML = hits.map((k) => {
      const model = String(k.productModel || "").trim();
      const snip = String(k.snippet || "").trim();
      // 素材没填说明时别留一行空白，直接给动作提示
      const sub = model && snip ? `${model} · ${snip.slice(0, 70)}` : (model || snip.slice(0, 80) || "点击插入要点");
      return `<button type="button" class="gg-wa-kb-item" data-gg-kb-insert="${escapeHtml(k.snippet || k.title)}" title="点击把这段要点填进输入框">` +
        `<b>${escapeHtml(k.title)}</b>` +
        `<small>${escapeHtml(sub)}</small>` +
        `</button>`;
    }).join("");
    qsa<HTMLButtonElement>("[data-gg-kb-insert]", kbHitsEl).forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
        if (!input) return;
        const txt = btn.dataset.ggKbInsert || "";
        input.value = input.value.trim() ? `${input.value.trim()}\n${txt}` : txt;
        input.focus();
        flash("✓ 已插入知识要点");
      });
    });
  }
  if (kbSec) kbSec.hidden = hits.length === 0;
  if (kbCountEl) kbCountEl.textContent = String(hits.length);

  const replies = data.replies || [];
  const syncSummary = (count: number) => {
    if (!summaryEl) return;
    summaryEl.textContent = count
      ? `${count} 条话术${hits.length ? ` · ${hits.length} 份资料` : ""}`
      : "暂无推荐，点右侧「AI 精修」重试";
  };

  if (!replies.length) {
    chipsEl.innerHTML = `<div class="todo-history-empty" style="padding:12px 0;font-size:11.5px;">暂无推荐回复</div>`;
    syncSummary(0);
    return;
  }
  chipsEl.innerHTML = replies.map((r, idx) =>
    `<div class="gg-wa-reply-card">` +
    `<span class="gg-wa-reply-tag">${idx + 1} · ${escapeHtml(r.tag)}</span>` +
    `<div class="gg-wa-reply-text">${escapeHtml(r.text)}</div>` +
    `<div class="gg-wa-reply-acts">` +
    `<button type="button" class="btn primary" data-gg-ai-fill="${escapeHtml(r.text)}">填入</button>` +
    `<button type="button" class="btn" data-gg-ai-direct="${escapeHtml(r.text)}">直接发送</button>` +
    `<button type="button" class="btn" data-gg-ai-copy="${escapeHtml(r.text)}">复制</button>` +
    `</div></div>`
  ).join("");
  qsa<HTMLButtonElement>("[data-gg-ai-fill]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (!input) return;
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
      input.focus();
      qs<HTMLButtonElement>("#ggWaSendBtn")?.click();
    });
  });
  qsa<HTMLButtonElement>("[data-gg-ai-copy]", chipsEl).forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.ggAiCopy || "");
        flash("✓ 已复制");
      } catch { flash("复制失败"); }
    });
  });
  syncSummary(replies.length);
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
      avatarEl.setAttribute("style", `${ggAvatarStyle(customer.company)}width:36px;height:36px;font-size:14px;`);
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
    if (!msgs.length) {
      box.innerHTML = `<div class="todo-history-empty">暂无历史消息，可在下方输入并发送，或点顶部「同步真实对话」拉取手机记录</div>`;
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
    box.scrollTop = box.scrollHeight;
    // 图片/视频要等元数据到了才有真实高度，上面那次贴底会被后到的高度挤掉，
    // 表现为「打开会话看不到最新一条，最后一条被输入框压住」。这里在 1 秒内补几次贴底，
    // 一旦用户自己滚过滚轮/滑过屏就立刻收手，不跟用户抢滚动条。
    if (!silent) {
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
    // 中间那一行入口：把右栏切到「推荐回复」；窄屏（右栏默认隐藏）切成浮层
    qs<HTMLButtonElement>("#ggWaAiOpenSide")?.addEventListener("click", () => {
      const drawer = qs<HTMLElement>("#waKnowledgeDrawer");
      const narrow = window.matchMedia("(max-width:1180px)").matches;
      if (narrow && drawer) {
        if (drawer.classList.contains("is-floating")) {
          drawer.classList.remove("is-floating");
          return;
        }
        drawer.classList.add("is-floating");
      }
      qs<HTMLButtonElement>('[data-gg-side-tab="reply"]')?.click();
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
        btn.textContent = "📝 同步跟进到CRM";
      }
    });
    qs<HTMLButtonElement>("#ggWaHibernateBtn")?.addEventListener("click", async () => {
      await api("/api/whatsapp/gg/hibernate", { method: "POST" });
      toast("WhatsApp 会话已休眠释放内存，下次免扫码唤醒");
      void refreshGgWaStatus();
    });
    qs<HTMLButtonElement>("#ggWaWakeBtn")?.addEventListener("click", async () => {
      await api("/api/whatsapp/gg/wake", { method: "POST" });
      toast("正在免扫码唤醒 WhatsApp 会话…");
      void refreshGgWaStatus();
      let tries = 0;
      const wakeTimer = window.setInterval(async () => {
        tries += 1;
        await refreshGgWaStatus();
        try {
          const st = await api<{ liveStatus?: string; phoneNumber?: string }>("/api/whatsapp/gg/status");
          if (st.liveStatus === "connected") {
            window.clearInterval(wakeTimer);
            toast(`WhatsApp 已免扫码唤醒：${st.phoneNumber || "已就绪"}`);
            const custs = await api<typeof state.customers>("/api/customers");
            if (Array.isArray(custs)) {
              state.customers.splice(0, state.customers.length, ...custs);
              renderGgWaThreadList();
            }
          } else if (tries >= 25) {
            window.clearInterval(wakeTimer);
          }
        } catch {
          if (tries >= 25) window.clearInterval(wakeTimer);
        }
      }, 2000);
    });
    qs<HTMLButtonElement>("#ggWaDisconnectBtn")?.addEventListener("click", async () => {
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
    qs<HTMLButtonElement>("#ggWaSendBtn")?.addEventListener("click", async () => {
      const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      const content = input?.value.trim() || "";
      if (!ggWaActiveCustomerId) { toast("请先选择左侧客户", "error"); return; }
      if (!content) { toast("请输入消息内容", "error"); return; }
      const autoTranslate = Boolean(qs<HTMLInputElement>("#ggWaAutoTransOut")?.checked);
      const targetLang = qs<HTMLSelectElement>("#ggWaTargetLang")?.value || "auto";
      const quotePayload = ggWaQuotedMsg
        ? { quotedMessageId: ggWaQuotedMsg.waMessageId, quotedSender: ggWaQuotedMsg.senderName, quotedText: ggWaQuotedMsg.preview }
        : {};
      try {
        const res = await api<{ delivery: { mode: string; delivered: boolean }; translatedEngine?: string }>("/api/whatsapp/gg/send", {
          method: "POST",
          body: JSON.stringify({ customerId: ggWaActiveCustomerId, content, autoTranslate, targetLang, ...quotePayload })
        });
        if (input) input.value = "";
        ggWaQuotedMsg = null;
        renderGgWaQuoteBar();
        const transNote = res.translatedEngine && res.translatedEngine !== "none" ? "（已自动翻译发送）" : "";
        if (res.delivery.delivered) {
          toast(`WhatsApp 消息已实时发送${transNote}`);
        } else if ((res.delivery as { queued?: boolean }).queued) {
          toast(`WhatsApp 当前休眠，消息已入待发队列（唤醒后自动发出）${transNote}`, "warn");
        } else {
          toast(`仅本地记录并同步至客户跟进（未绑定号码）${transNote}`);
        }
        ggWaLastMsgSig = "";
        void loadGgWaMessages(ggWaActiveCustomerId);
        void loadGgWaThreads(true);
      } catch (error) {
        toast(error instanceof Error ? error.message : "发送失败", "error");
      }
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
    const uploadMediaFile = async (file: File, busyBtn?: HTMLButtonElement | null, captionOverride?: string | null, quiet = false): Promise<boolean> => {
      if (!ggWaActiveCustomerId) { toast("请先选择左侧客户", "error"); return false; }
      // 统一口径：图片、文件、视频、音频一律 30MB 上限（后端同口径校验）。
      // 视频超过 16MB 时后端会用 ffmpeg 压到 15MB 以内再发，这里不再单独收紧。
      const isVideoFile = (file.type || "").startsWith("video/");
      const maxBytes = 30 * 1024 * 1024;
      if (file.size > maxBytes) {
        toast(`${file.name}：${(file.size / 1024 / 1024).toFixed(1)}MB 超过 30 MB 上限，请压缩后再发`, "error");
        return false;
      }
      const needsCompress = isVideoFile && file.size > 16 * 1024 * 1024;
      // 附件按钮是纯图标（没有文字节点），不能改 textContent，否则 SVG 会被抹掉
      const originalTitle = busyBtn?.getAttribute("title") || "";
      if (busyBtn) {
        busyBtn.disabled = true;
        if (needsCompress) {
          busyBtn.classList.add("is-busy");
          busyBtn.setAttribute("title", "视频压缩中，请稍候…");
        }
      }
      if (needsCompress) {
        toast(`视频 ${(file.size / 1024 / 1024).toFixed(0)}MB 超出 WhatsApp 16MB 上限，正在压缩后发送，请稍候…`);
      }
      try {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error("读取文件失败"));
          reader.readAsDataURL(file);
        });
        const fromComposer = captionOverride === undefined;
        const caption = fromComposer
          ? (qs<HTMLTextAreaElement>("#ggWaComposerInput")?.value.trim() || "")
          : (captionOverride || "");
        const res = await api<{ delivery: { delivered: boolean } }>("/api/whatsapp/gg/send-media", {
          method: "POST",
          body: JSON.stringify({
            customerId: ggWaActiveCustomerId,
            fileName: file.name,
            mimetype: file.type || "application/octet-stream",
            base64Data,
            caption
          })
        });
        const input = qs<HTMLTextAreaElement>("#ggWaComposerInput");
        if (input && fromComposer && caption) input.value = "";
        if (!quiet) {
          toast(res.delivery.delivered ? `附件「${file.name}」已实时发送` : `附件「${file.name}」已上传记录`);
        }
        void loadGgWaMessages(ggWaActiveCustomerId);
        return true;
      } catch (error) {
        toast(error instanceof Error ? `${file.name}：${error.message}` : `${file.name} 发送失败`, "error");
        return false;
      } finally {
        if (busyBtn) {
          busyBtn.disabled = false;
          busyBtn.classList.remove("is-busy");
          busyBtn.setAttribute("title", originalTitle);
        }
      }
    };

    const bindPicker = (btnSel: string, inputSel: string) => {
      const inp = qs<HTMLInputElement>(inputSel);
      const btn = qs<HTMLButtonElement>(btnSel);
      btn?.addEventListener("click", () => inp?.click());
      inp?.addEventListener("change", () => {
        const f = inp.files?.[0];
        inp.value = "";
        if (f) void uploadMediaFile(f, btn);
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
            void uploadMediaFile(f);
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
    const sendDroppedFiles = async (files: File[]) => {
      if (!ggWaActiveCustomerId) { toast("请先在左侧选择客户，再拖入文件", "error"); return; }
      const list = files.filter((f) => f.size > 0).slice(0, 10);
      if (!list.length) return;
      if (files.length > list.length) {
        toast(`一次最多 10 个文件，已忽略多出的 ${files.length - list.length} 个`, "error");
      }
      const fileBtn = qs<HTMLButtonElement>("#ggWaPickFileBtn");
      if (list.length === 1) { await uploadMediaFile(list[0], fileBtn); return; }
      const originalTitle = fileBtn?.getAttribute("title") || "";
      if (fileBtn) {
        fileBtn.disabled = true;
        fileBtn.classList.add("is-busy");
        fileBtn.setAttribute("title", "批量发送中…");
      }
      // 批量只留一条进度、一条结果，别为每个文件各弹两条把右上角堆满
      toast(`正在发送 ${list.length} 个文件…`);
      let sent = 0;
      try {
        for (let i = 0; i < list.length; i += 1) {
          const ok = await uploadMediaFile(list[i], null, i === 0 ? undefined : null, true);
          if (ok) sent += 1;
        }
      } finally {
        if (fileBtn) {
          fileBtn.disabled = false;
          fileBtn.classList.remove("is-busy");
          fileBtn.setAttribute("title", originalTitle);
        }
      }
      toast(sent === list.length ? `已发送 ${sent} 个文件` : `已发送 ${sent}/${list.length} 个文件，失败项见提示`);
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
        if (files.length) void sendDroppedFiles(files);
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
      ggWaLivePollTimer = window.setInterval(async () => {
        if (pollBusy) return;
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
      ggWaThreadPollTimer = window.setInterval(async () => {
        if (listBusy) return;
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
    if (ggWaActiveCustomerId) void loadGgWaMessages(ggWaActiveCustomerId);
  });
  void refreshGgWaStatus();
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
