/**
 * 邮件中心 · 页面骨架、导航与收件箱列表
 *
 * 由 mail-center.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { activateNavView, closeModal, openModal, state } from "../../prototype-api";
import { escapeHtml, qs, qsa } from "../shared";
import { openCustomerDetailPage } from "../customer-detail";
import { api, toast } from "../ui";
import { openLead } from "../leads";
import { MC_FOLDERS, type MailAssistAction, type MailCenterAccount, type MailCenterMessage, type MailCenterTab, mailCenterState, mcAvatar, mcEmpty, mcIcon, mcRelativeTime, mcSyncIntervalLabel, mcSyncTone } from "../email-return-flow";
import { loadMailCenterJourney, loadMailCenterLookup, openMailCenterCustomer, openMailCenterMessage, renderMailCenterLookupDetail, renderMailCenterLookupList, renderMailCenterMessageDetail } from "./detail";
import { MC_TOOL_RECENT_KEY, closeMailCenterAssist, copyMailCenterAssistResult, mailCenterToolSections, mcToolRemember, pullMailCenterAssistMessage, renderMailCenterAssist, renderMailCenterToolResults, renderMailCenterToolbox, runMailCenterAssist } from "./toolbox";
import { mcComposeDraftSaveNow, mcFocusWriting, openMailCenterCompose } from "./compose";
import { backToJourneySourceMail, bindMcNodeTipGlobal, hideMcNodeTip, loadMailCenterMessageJourney, locateMailCenterJourneyEvent, mailCenterJourneyHint, renderMailCenterJourneyDetail, renderMailCenterJourneyList, replayMailCenterJourney, selectMailCenterJourneyEvent, showMcNodeTip, stepMailCenterJourney, toggleMailCenterJourneyBody } from "./journey";
import { openMailCenterAccountModal } from "./accounts";

type MailSectionItem = {
  key: string;
  label: string;
  icon: string;
  view: string;
  /** 只有 view 是 mail-center 时才有：定位到哪个内部页签 */
  tab?: MailCenterTab;
  /** 收尾的齿轮位（配置类，不在主流程里） */
  gear?: boolean;
};

export const MAIL_SECTION_ITEMS: MailSectionItem[] = [
  { key: "inbox", label: "收件箱", icon: "inbox", view: "mail-center", tab: "inbox" },
  { key: "outreach-batches", label: "自动发信", icon: "send", view: "outreach-batches" },
  { key: "outreach-journey", label: "发信明细", icon: "chart", view: "outreach-journey" },
  { key: "email-return-flow", label: "回流分析", icon: "reply", view: "email-return-flow" },
  { key: "lookup", label: "客户速查", icon: "user", view: "mail-center", tab: "lookup" },
  { key: "journey", label: "交互旅程", icon: "route", view: "mail-center", tab: "journey" },
  { key: "toolbox", label: "工具箱", icon: "grid", view: "mail-center", tab: "toolbox" },
  { key: "mail-settings", label: "邮箱设置", icon: "gear", view: "mail-settings", gear: true }
];

function mailSectionKey(): string {
  const activeView = qs<HTMLElement>(".view.active")?.id || "";
  if (activeView === "mail-center") return mailCenterState.tab;
  return activeView;
}

export function renderMailSectionNav() {
  const current = mailSectionKey();
  qsa<HTMLElement>(".mail-section-nav").forEach((nav) => {
    const tabs = MAIL_SECTION_ITEMS.filter((item) => !item.gear).map((item) => {
      const unread = item.key === "inbox" ? mcInboxTotal() : 0;
      return `<button type="button" class="msn-tab ${item.key === current ? "is-active" : ""}" data-msn="${item.key}" role="tab" aria-selected="${item.key === current}">${mcIcon(item.icon)}${escapeHtml(item.label)}${unread ? `<em>${unread > 99 ? "99+" : unread}</em>` : ""}</button>`;
    }).join("");
    const gear = MAIL_SECTION_ITEMS.find((item) => item.gear)!;
    nav.innerHTML = `<div class="msn-tabs" role="tablist" aria-label="邮件中心">${tabs}</div><span class="msn-spacer"></span><button type="button" class="msn-gear ${gear.key === current ? "is-active" : ""}" data-msn="${gear.key}">${mcIcon(gear.icon)}${escapeHtml(gear.label)}</button>`;
    // 用 onclick 赋值而不是 addEventListener：导航每次切页都会重渲染，
    // addEventListener 会一层层叠上去，点一次触发 N 次
    nav.onclick = (event) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-msn]");
      if (!button) return;
      openMailSection(button.dataset.msn || "");
    };
  });
}

function openMailSection(key: string) {
  const item = MAIL_SECTION_ITEMS.find((entry) => entry.key === key);
  if (!item) return;
  if (item.view === "mail-center") {
    openMailCenterTab(item.tab || "inbox");
    return;
  }
  activateNavView(item.view);
}

function openMailCenterTab(tab: MailCenterTab) {
  const inMailCenter = qs<HTMLElement>(".view.active")?.id === "mail-center";
  if (!inMailCenter) {
    mailCenterState.tab = tab;
    activateNavView("mail-center");
    return;
  }
  if (mailCenterState.tab === tab) {
    renderMailSectionNav();
    return;
  }
  mailCenterState.tab = tab;
  renderMailCenterPage();
  renderMailSectionNav();
  if (tab === "inbox") void loadMailCenterMessages({ silent: true });
  if (tab === "lookup" || tab === "journey") void loadMailCenterLookup({ silent: true });
}

export function renderMailCenterPage() {
  const page = qs<HTMLElement>("#mailCenterPage");
  if (!page) return;
  // 只有收件箱以外的页签才有悬浮「看邮箱」，也才需要给它留 96px 底边距；
  // 收件箱无条件留 96px 就是纯空白（用户截图吐槽过「下面留这么多空白」）。
  page.className = mailCenterState.tab === "inbox" ? "mc-page" : "mc-page has-fab";
  page.innerHTML = `
    <header class="mc-head">
      <div class="mc-head-main">
        <span class="mc-head-badge">${mcIcon("mail")}</span>
        <div class="mc-head-text">
          <h1>邮件中心</h1>
          <p>收邮件、发开发信、查客户往来、配发件邮箱——都在这一节里</p>
        </div>
      </div>
      <div class="mc-head-actions">
        <span class="mc-sync-state ${mailCenterState.syncing ? "is-warn" : ""}"><i></i>${mailCenterState.syncing ? "正在同步邮箱…" : "自动同步已开启"}</span>
        <button class="btn primary" type="button" data-mc-action="compose">${mcIcon("pen")} 写邮件</button>
        <button class="btn" type="button" data-mc-action="add-account">绑定邮箱</button>
        <button class="btn" type="button" data-mc-action="sync-all" ${mailCenterState.syncing ? "disabled" : ""}>立即同步全部</button>
      </div>
    </header>
    <div class="mc-accounts" id="mcAccountList">${renderMailCenterAccounts()}</div>
    <div id="mcTabBody"></div>
    <div id="mcAssistant"></div>
    ${mailCenterState.tab === "inbox" ? "" : `<button class="mc-mail-fab" type="button" data-mc-action="open-mailbox" aria-label="看邮箱，回到收件箱">
      <span class="mc-mail-fab-mark">${mcIcon("inbox")}${mcInboxUnread() ? `<i>${mcInboxUnread() > 99 ? "99+" : mcInboxUnread()}</i>` : ""}</span>
      <span class="mc-mail-fab-text">看邮箱</span>
    </button>`}
  `;
  renderMailCenterTabBody();
  renderMailCenterAssist();
  bindMailCenterPage();
  // 页签栏已经上移到视图顶部（跨视图共用的二级导航），这里只管把选中态刷新一下
  renderMailSectionNav();
}

function openMailCenterMailbox() {
  const reset = mailCenterState.tab !== "inbox"
    || mailCenterState.folder !== "inbox"
    || Boolean(mailCenterState.direction || mailCenterState.keyword || mailCenterState.activeMessageId);
  mailCenterState.tab = "inbox";
  mailCenterState.folder = "inbox";
  mailCenterState.direction = "";
  mailCenterState.keyword = "";
  mailCenterState.activeMessageId = "";
  mailCenterState.activeMessage = null;
  if (reset) renderMailCenterPage();
  void loadMailCenterMessages({ silent: true }).then(() => {
    // 从工具箱/旅程跳回来时页面往往停在下方，把列表带回视野
    qs<HTMLElement>("#mcMessageList")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

function renderMailCenterAccounts() {
  if (!mailCenterState.accounts.length) {
    return `<div class="mc-account-add is-first" data-mc-action="add-account" role="button" tabindex="0">
      <b>+</b><span>绑定第一个邮箱，开始同步收件</span>
    </div>`;
  }
  const cards = mailCenterState.accounts.map((account, index) => {
    const tone = mcSyncTone(account);
    const active = mailCenterState.activeAccountId === account.id;
    const error = account.lastSyncStatus === "error" && account.lastSyncError
      ? `<div class="mc-account-error">${escapeHtml(account.lastSyncError.slice(0, 160))}</div>` : "";
    return `<article class="mc-account ${account.syncEnabled ? "" : "is-off"} ${active ? "is-active" : ""}" style="--mc-i:${index}"
      data-mc-account-select="${escapeHtml(account.id)}" role="button" tabindex="0"
      aria-pressed="${active ? "true" : "false"}"
      title="${active ? "再点一次回到全部邮箱" : "只看这个邮箱的邮件"}">
      <div class="mc-account-top">
        <span class="mc-account-face">
          ${mcAvatar(account.label || account.email, account.email)}
          <i class="mc-account-dot ${tone.cls}"></i>
        </span>
        <div class="mc-account-name">
          <b>${escapeHtml(account.label || account.email)}</b>
          <span>${escapeHtml(account.email)}</span>
        </div>
        <button class="mc-acc-edit" type="button" data-mc-account-action="edit" data-mc-account="${escapeHtml(account.id)}" title="编辑账号" aria-label="编辑账号">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h3.6L18 9.6a2.4 2.4 0 0 0-3.6-3.6L4 16.4z"/><path d="m13.4 7 3.6 3.6"/></svg>
          <span>编辑</span>
        </button>
      </div>
      <div class="mc-account-figs">
        <span><b>${account.totalMessages}</b><i>邮件</i></span>
        <span class="${account.unreadMessages ? "is-hot" : ""}"><b>${account.unreadMessages}</b><i>未读</i></span>
        <span><b>${account.matchedMessages}</b><i>已归属</i></span>
      </div>
      ${error}
      <div class="mc-account-foot">
        <span>${account.syncEnabled ? mcSyncIntervalLabel(account.syncIntervalMinutes) : "已暂停同步"} · ${escapeHtml(tone.text)}</span>
        <span class="mc-mini">
          <button type="button" data-mc-account-action="sync" data-mc-account="${escapeHtml(account.id)}" ${mailCenterState.syncing === account.id ? "disabled" : ""}>同步</button>
          <button type="button" data-mc-account-action="check" data-mc-account="${escapeHtml(account.id)}" ${mailCenterState.syncing === account.id ? "disabled" : ""}>体检</button>
        </span>
      </div>
    </article>`;
  }).join("");
  const add = mailCenterState.accounts.length < 10
    ? `<div class="mc-account-add" data-mc-action="add-account" role="button" tabindex="0"><b>+</b><span>再绑定一个邮箱</span></div>`
    : "";
  return cards + add;
}

function mcFolderLabel(kind: string) {
  return MC_FOLDERS.find((item) => item.kind === kind)?.label || "收件箱";
}

export const MC_SOURCE_LIMIT = 2 * 1024 * 1024;

const MC_ENTITY_MAP: Record<string, string> = {  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", mdash: "—",
  ndash: "–", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·"
};

export function mcPlainText(value: string) {
  return String(value || "").replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith("#")) {
      const hex = name[1] === "x" || name[1] === "X";
      const code = Number.parseInt(hex ? name.slice(2) : name.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try { return String.fromCodePoint(code); } catch { return whole; }
    }
    return MC_ENTITY_MAP[name.toLowerCase()] ?? whole;
  });
}

function mcInboxTotal() {  const inbox = mailCenterState.folders.find((folder) => folder.kind === "inbox");
  return Number(inbox?.total ?? 0);
}

function mcInboxUnread() {
  const inbox = mailCenterState.folders.find((folder) => folder.kind === "inbox");
  return Number(inbox?.unread ?? 0);
}

function refreshMailCenterInboxTab() {
  // 收件箱数字现在挂在二级导航上（页签栏已上移），同步完只重画导航和悬浮角标，
  // 不能整页重绘——那会把用户正在读的那封信、滚动位置全清掉。
  renderMailSectionNav();
  const mark = qs<HTMLElement>(".mc-mail-fab-mark");
  if (mark) {
    const unread = mcInboxUnread();
    mark.innerHTML = `${mcIcon("inbox")}${unread ? `<i>${unread > 99 ? "99+" : unread}</i>` : ""}`;
  }
}

function renderMailCenterFolderTabs() {
  return MC_FOLDERS.map((item) => {
    const stat = mailCenterState.folders.find((folder) => folder.kind === item.kind);
    const total = Number(stat?.total || 0);
    const unread = Number(stat?.unread || 0);
    return `<button class="mc-folder ${mailCenterState.folder === item.kind ? "is-active" : ""}" type="button"
      role="tab" aria-selected="${mailCenterState.folder === item.kind}" data-mc-folder="${item.kind}">
      ${mcIcon(item.icon)}<span>${item.label}</span>${total ? `<em>${total}</em>` : ""}${unread ? `<i class="mc-folder-dot" title="${unread} 封未读"></i>` : ""}
    </button>`;
  }).join("");
}

let mailCenterHeightBound = false;

function mailCenterBottomInset(from: HTMLElement, stop: HTMLElement): number {
  let inset = 0;
  let node: HTMLElement | null = from;
  while (node && node !== stop) {
    const style = getComputedStyle(node);
    inset += (Number.parseFloat(style.paddingBottom) || 0) + (Number.parseFloat(style.marginBottom) || 0);
    node = node.parentElement;
  }
  if (node === stop) inset += Number.parseFloat(getComputedStyle(stop).paddingBottom) || 0;
  return inset;
}

export function syncMailCenterColumnHeight() {
  const inbox = qs<HTMLElement>(".mc-inbox");
  const main = qs<HTMLElement>(".main");
  if (!inbox || !main) return;
  // 整行高度 = 可视高度 − 这一行顶部在滚动容器里的位置 − 下方全部留白。
  // 用「相对滚动容器」的偏移，页面已经往下滚过也不会算错。
  const topInMain = inbox.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
  const inset = mailCenterBottomInset(inbox, main);
  // 下限 240：再往下两栏都只剩一条缝；窗口实在太矮时宁可整页滚一点
  const available = Math.max(240, Math.round(main.clientHeight - topInMain - inset));
  inbox.style.setProperty("--mc-inbox-h", `${available}px`);
}

function bindMailCenterHeightSync() {
  if (mailCenterHeightBound) return;
  mailCenterHeightBound = true;
  window.addEventListener("resize", () => {
    if (mailCenterState.tab !== "inbox") return;
    // 窗口一变宽账号卡会重新换行，量第一帧拿到的是回流前的旧高度（实测差 23px，
    // 多出来的就成了底部空白），所以跟首次渲染一样补量一次
    syncMailCenterColumnHeight();
    window.setTimeout(syncMailCenterColumnHeight, 350);
  });
}

function renderMailCenterTabBody() {
  const body = qs<HTMLElement>("#mcTabBody");
  if (!body) return;
  // 重绘页签体会连阅读栏一起重建：正在写的信先落一次草稿，别丢最后几百毫秒的输入
  // （就地回复和阅读栏写信区都算——两者都长在这个会被换掉的 body 里）
  if (document.getElementById("mcComposePane") || document.getElementById("mcComposeInline")) mcComposeDraftSaveNow();
  // 重建会把写信界面整个抹掉，专注态必须同时撤：不然账号统计条一直藏着不回来（实测切「已发送」后复现）
  mcFocusWriting(false);
  if (mailCenterState.tab === "inbox") {
    const scope = mailCenterState.activeAccountId
      ? mailCenterState.accounts.find((account) => account.id === mailCenterState.activeAccountId)
      : null;
    body.innerHTML = `
      <div class="mc-inbox">
        <section class="mc-panel">
          <div class="mc-panel-head">
            <b id="mcFolderTitle">${escapeHtml(mcFolderLabel(mailCenterState.folder))}</b>
            <span class="mc-panel-count" id="mcInboxCount">${mailCenterState.total} 封</span>
            ${scope ? `<button class="mc-scope" type="button" data-mc-action="clear-account" title="清除邮箱筛选，回到全部邮箱">
              <i></i><span class="mc-scope-name">只看 ${escapeHtml(scope.label || scope.email)}</span><span class="mc-scope-x" aria-hidden="true">×</span>
            </button>` : ""}
            <span class="mc-grow"></span>
            <button class="mc-mini" type="button" data-mc-action="refresh">刷新</button>
          </div>
          <div class="mc-folders" role="tablist" aria-label="邮件文件夹">
            ${renderMailCenterFolderTabs()}
          </div>
          <div class="mc-filters">
            <select data-mc-filter="mailbox" aria-label="邮箱账号">
              <option value="">全部邮箱</option>
              ${mailCenterState.accounts.map((account) => `<option value="${escapeHtml(account.id)}" ${mailCenterState.activeAccountId === account.id ? "selected" : ""}>${escapeHtml(account.label || account.email)}</option>`).join("")}
            </select>
            ${mailCenterState.folder === "sent" ? "" : `<select data-mc-filter="direction" aria-label="收发方向">
              <option value="">全部方向</option>
              <option value="inbound" ${mailCenterState.direction === "inbound" ? "selected" : ""}>只看客户来信</option>
              <option value="outbound" ${mailCenterState.direction === "outbound" ? "selected" : ""}>只看发出</option>
            </select>`}
            <input id="mcMessageSearch" placeholder="搜主题、发件人、正文摘要" value="${escapeHtml(mailCenterState.keyword)}" autocomplete="off">
          </div>
          <div class="mc-msg-list" id="mcMessageList"></div>
        </section>
        <section class="mc-panel mc-detail" id="mcMessageDetail"></section>
      </div>`;
    renderMailCenterMessageList();
    renderMailCenterMessageDetail();
    bindMailCenterHeightSync();
    // 量两次：账号卡 / 邮件行排完版后高度会再变一次（1280 宽时尤其明显），
    // 只量一帧会差出几十像素，正好把整页顶出一条滚动条
    requestAnimationFrame(() => {
      syncMailCenterColumnHeight();
      window.setTimeout(syncMailCenterColumnHeight, 350);
    });
    return;
  }
  if (mailCenterState.tab === "lookup") {
    body.innerHTML = `
      <div class="mc-lookup">
        <div class="mc-searchbar">
          ${mcIcon("search")}
          <input id="mcLookupSearch" placeholder="输入客户公司、联系人或邮箱，例如 longtec、alice@…" value="${escapeHtml(mailCenterState.lookupKeyword)}" autocomplete="off">
          <span class="mc-hint">选中客户即可看到邮箱与全部回复</span>
        </div>
        <div class="mc-lookup-grid">
          <section class="mc-panel">
            <div class="mc-panel-head"><b>客户</b><span class="mc-grow"></span><span style="color:#94a3b6;font-size:11px">有往来优先</span></div>
            <div id="mcLookupList"></div>
          </section>
          <section class="mc-panel" id="mcLookupDetail"></section>
        </div>
      </div>`;
    renderMailCenterLookupList();
    renderMailCenterLookupDetail();
    return;
  }
  if (mailCenterState.tab === "journey") {
    body.innerHTML = `
      <div class="mc-lookup">
        <div class="mc-searchbar">
          ${mcIcon("route")}
          <input id="mcJourneySearch" placeholder="搜索客户，生成与他的完整交互时间线" value="${escapeHtml(mailCenterState.lookupKeyword)}" autocomplete="off">
          <span class="mc-hint">${escapeHtml(mailCenterJourneyHint())}</span>
        </div>
        <div class="mc-lookup-grid">
          <section class="mc-panel">
            <div class="mc-panel-head"><b>选择客户</b><span class="mc-grow"></span></div>
            <div id="mcJourneyList"></div>
          </section>
          <section class="mc-panel" id="mcJourneyDetail"></section>
        </div>
      </div>`;
    renderMailCenterJourneyList();
    renderMailCenterJourneyDetail();
    return;
  }
  renderMailCenterToolbox();
}

export function renderMailCenterMessageList() {
  const list = qs<HTMLElement>("#mcMessageList");
  if (!list) return;
  if (mailCenterState.loading) {
    list.innerHTML = mcEmpty("正在加载邮件…", "首次同步需要连接邮箱服务器，稍等几秒");
    return;
  }
  if (!mailCenterState.messages.length) {
    if (!mailCenterState.accounts.length) {
      list.innerHTML = mcEmpty(
        "还没有绑定邮箱",
        "绑定后每个邮箱会按自己的频率自动收件",
        `<button class="btn primary" type="button" data-mc-action="add-account">绑定邮箱</button>`
      );
      return;
    }
    // 文件夹是空的很正常（比如从没删过信），别拿「还没同步」去糊弄
    const empty: Record<string, [string, string]> = {
      inbox: ["收件箱还没有邮件", "点上方「刷新」，或检查同步频率与 IMAP 配置"],
      sent: ["已发送还没有邮件", "同步只拉最近 7 天；更早的信可在邮箱网页端查看"],
      trash: ["垃圾箱是空的", "同步只拉最近 7 天；更早删除的信可在邮箱网页端查看"],
      junk: ["没有垃圾邮件", "被邮箱判为垃圾的来信会出现在这里"]
    };
    const [title, hint] = empty[mailCenterState.folder] || ["这个文件夹没有邮件", "换个文件夹看看"];
    list.innerHTML = mcEmpty(title, hint);
    return;
  }
  list.innerHTML = mailCenterState.messages.map((message, index) => {
    const isInbound = message.direction === "inbound";
    const matched = message.entityType ? `<span class="mc-chip">已归属客户</span>` : "";
    const faceText = isInbound ? (message.fromName || message.fromAddress) : (message.toAddresses[0] || "我");
    const faceSeed = isInbound ? (message.fromAddress || faceText) : (message.toAddresses[0] || message.mailboxEmail);
    return `<button class="mc-msg ${mailCenterState.activeMessageId === message.id ? "is-active" : ""} ${mailCenterState.locatedMessageId === message.id ? "is-located" : ""} ${message.readAt ? "" : "is-unread"}" type="button" data-mc-message="${escapeHtml(message.id)}" style="--mc-i:${index}">
      <span class="mc-msg-av">
        ${mcAvatar(faceText, faceSeed)}
        <i class="mc-msg-dir ${isInbound ? "is-in" : "is-out"}">${isInbound ? "↓" : "↑"}</i>
      </span>
      <span class="mc-msg-main">
        <span class="mc-msg-subject"><b>${escapeHtml(message.subject || "(无主题)")}</b></span>
        <span class="mc-msg-meta">${escapeHtml(isInbound ? (message.fromName || message.fromAddress) : `发给 ${message.toAddresses[0] || "—"}`)}${matched}</span>
        <span class="mc-msg-snippet">${escapeHtml(mcPlainText(message.snippet) || "（无正文摘要）")}</span>
      </span>
      <span class="mc-msg-time">${mcRelativeTime(message.sentAt)}</span>
    </button>`;
  }).join("");
}

let mcNodeTipFocusBound = false;

export async function loadMailCenter(options: { silent?: boolean } = {}) {
  const page = qs<HTMLElement>("#mailCenterPage");
  if (!page) return;
  if (!mailCenterState.loaded) {
    page.innerHTML = `<div class="mc-empty"><b>正在加载邮件中心…</b><span>读取邮箱账号与收件索引</span></div>`;
  }
  try {
    await loadMailCenterAccounts();
    await loadMailCenterFolders().catch(() => undefined);
    if (!mailCenterState.loaded) mailCenterState.loaded = true;
    renderMailCenterPage();
    if (mailCenterState.tab === "inbox") await loadMailCenterMessages({ silent: true });
    if (mailCenterState.tab === "lookup" || mailCenterState.tab === "journey") await loadMailCenterLookup({ silent: true });
    if (mailCenterState.journeyKey) {
      // 键里带视角前缀：entity=客户档案 / person=发信人 / thread=单封线程
      const [kind, ...rest] = mailCenterState.journeyKey.split(":");
      if (kind === "entity" && rest.length > 1) {
        await loadMailCenterJourney(rest[0], rest.slice(1).join(":"));
      } else if ((kind === "person" || kind === "thread") && rest.length) {
        await loadMailCenterMessageJourney(rest.join(":"), kind);
      }
    }
    updateMailCenterNavBadge();
  } catch (error) {
    if (!options.silent) toast(error instanceof Error ? error.message : "邮件中心加载失败", "error");
    page.innerHTML = `<div class="mc-empty"><b>邮件中心加载失败</b><span>${escapeHtml(error instanceof Error ? error.message : "未知错误")}</span><button class="btn" type="button" data-mc-action="reload">重试</button></div>`;
    bindMailCenterPage();
  }
}

export async function loadMailCenterAccounts() {
  const result = await api<{ accounts: MailCenterAccount[] }>("/api/mail-center/accounts");
  mailCenterState.accounts = result.accounts || [];
  // 账号被删掉后筛选条件还留着，会让收件箱永远空着（且界面上找不到原因）
  if (mailCenterState.activeAccountId
    && !mailCenterState.accounts.some((account) => account.id === mailCenterState.activeAccountId)) {
    mailCenterState.activeAccountId = "";
  }
  const list = qs<HTMLElement>("#mcAccountList");
  if (list) list.innerHTML = renderMailCenterAccounts();
  updateMailCenterNavBadge();
}

function updateMailCenterNavBadge() {
  const badge = qs<HTMLElement>("#mailCenterNavUnread");
  if (!badge) return;
  const unread = mailCenterState.accounts.reduce((sum, account) => sum + Number(account.unreadMessages || 0), 0);
  badge.textContent = unread > 99 ? "99+" : String(unread);
  badge.hidden = unread <= 0;
}

export async function loadMailCenterFolders() {
  const params = new URLSearchParams();
  if (mailCenterState.activeAccountId) params.set("mailboxId", mailCenterState.activeAccountId);
  const result = await api<{ folders: Array<{ kind: string; label: string; total: number; unread: number }> }>(
    `/api/mail-center/folders?${params.toString()}`
  );
  mailCenterState.folders = result.folders || [];
  const tabs = qs<HTMLElement>(".mc-folders");
  if (tabs) tabs.innerHTML = renderMailCenterFolderTabs();
  refreshMailCenterInboxTab();
}

export async function loadMailCenterMessages(options: { silent?: boolean; focusId?: string } = {}) {
  mailCenterState.loading = true;
  renderMailCenterMessageList();
  try {
    const params = new URLSearchParams({ limit: "40", folder: mailCenterState.folder || "inbox" });
    if (mailCenterState.activeAccountId) params.set("mailboxId", mailCenterState.activeAccountId);
    // 已发送里全是自己发出的信，方向筛选没有意义
    if (mailCenterState.folder !== "sent" && mailCenterState.direction) params.set("direction", mailCenterState.direction);
    if (mailCenterState.keyword.trim()) params.set("q", mailCenterState.keyword.trim());
    // 从交互旅程定位过来：这封信可能排在第 200 位，让服务端把这一行补进首屏
    if (options.focusId) params.set("focusId", options.focusId);
    const result = await api<{ messages: MailCenterMessage[]; total: number }>(`/api/mail-center/messages?${params.toString()}`);
    mailCenterState.messages = result.messages || [];
    mailCenterState.total = Number(result.total || 0);
    if (mailCenterState.activeMessageId
      && !mailCenterState.messages.some((message) => message.id === mailCenterState.activeMessageId)) {
      mailCenterState.activeMessage = null;
      mailCenterState.activeMessageId = "";
    }
    const count = qs<HTMLElement>("#mcInboxCount");
    if (count) count.textContent = `${mailCenterState.total} 封`;
    const title = qs<HTMLElement>("#mcFolderTitle");
    if (title) title.textContent = mcFolderLabel(mailCenterState.folder);
    // 首屏 folders 请求先于列表返回，这里再校一次页签数字，避免刚进来显示 0
    if (!mailCenterState.folders.length) {
      void loadMailCenterFolders().catch(() => undefined);
    }
    refreshMailCenterInboxTab();
  } catch (error) {
    if (!options.silent) toast(error instanceof Error ? error.message : "邮件列表加载失败", "error");
  } finally {
    mailCenterState.loading = false;
    renderMailCenterMessageList();
    renderMailCenterMessageDetail();
  }
}

function selectMailCenterAccount(id: string) {
  const next = mailCenterState.activeAccountId === id ? "" : id;
  const account = mailCenterState.accounts.find((item) => item.id === next);
  mailCenterState.activeAccountId = next;
  // 换账号等于换了一份数据源：右边那封详情不能还挂着上一个邮箱的正文
  mailCenterState.activeMessageId = "";
  mailCenterState.activeMessage = null;
  const list = qs<HTMLElement>("#mcAccountList");
  if (list) list.innerHTML = renderMailCenterAccounts();
  if (mailCenterState.tab === "inbox") {
    // 范围徽章 / 筛选下拉 / 列表占位都在 tabBody 里
    renderMailCenterTabBody();
  }
  toast(next
    ? `已切到「${account?.label || account?.email}」，只看这个邮箱的邮件`
    : "已切回全部邮箱", "info");
  void loadMailCenterFolders().catch(() => undefined);
  if (mailCenterState.tab === "inbox") void loadMailCenterMessages({ silent: true });
}

export async function runMailCenterSync(accountId: string) {
  const targets = accountId
    ? mailCenterState.accounts.filter((account) => account.id === accountId)
    : mailCenterState.accounts.filter((account) => account.syncEnabled);
  if (!targets.length) {
    toast("还没有可同步的邮箱，先绑定一个账号", "error");
    return;
  }
  mailCenterState.syncing = accountId || "all";
  const list = qs<HTMLElement>("#mcAccountList");
  if (list) list.innerHTML = renderMailCenterAccounts();
  toast(accountId ? "正在连接邮箱并拉取收件…" : `正在依次同步 ${targets.length} 个邮箱…`, "info");
  let saved = 0;
  let failed = 0;
  let lastError = "";
  for (const account of targets) {
    try {
      const result = await api<{ summary: { saved: number } }>(`/api/mail-center/accounts/${encodeURIComponent(account.id)}/sync`, {
        method: "POST",
        body: "{}"
      });
      saved += Number(result.summary?.saved || 0);
    } catch (error) {
      failed += 1;
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  mailCenterState.syncing = "";
  await loadMailCenterAccounts();
  await loadMailCenterFolders().catch(() => undefined);
  if (mailCenterState.tab === "inbox") await loadMailCenterMessages({ silent: true });
  if (failed) {
    toast(`${targets.length - failed} 个邮箱同步完成，${failed} 个失败：${lastError}`, "error");
  } else {
    toast(`同步完成，新增 ${saved} 封邮件`, "success");
  }
}

async function runMailCenterCheck(accountId: string) {
  const account = mailCenterState.accounts.find((item) => item.id === accountId);
  if (!account) return;
  mailCenterState.syncing = accountId;
  const list = qs<HTMLElement>("#mcAccountList");
  if (list) list.innerHTML = renderMailCenterAccounts();
  try {
    const result = await api<{ ok: boolean; host: string; inboxMessages: number; folders: Array<{ path: string }> }>(
      `/api/mail-center/accounts/${encodeURIComponent(accountId)}/check`,
      { method: "POST", body: "{}" }
    );
    openModal("邮箱体检结果", `
      <div class="mc-form-note" style="margin-bottom:10px">
        <b>${escapeHtml(account.email)}</b> 连接正常。<br>
        IMAP 主机：${escapeHtml(result.host)} · 收件箱 ${result.inboxMessages} 封 · 可见文件夹 ${result.folders.length} 个
      </div>
      <div style="max-height:220px;overflow:auto;font-size:12px;color:#5b7591;line-height:1.9">
        ${result.folders.slice(0, 20).map((folder) => `<div>${escapeHtml(folder.path)}</div>`).join("")}
      </div>`, `<button class="btn primary" data-modal-close>知道了</button>`);
    qsa<HTMLElement>("[data-modal-close]", qs("#appModal") || document).forEach((node) => {
      node.addEventListener("click", closeModal);
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : "邮箱体检失败", "error");
  } finally {
    mailCenterState.syncing = "";
    if (list) list.innerHTML = renderMailCenterAccounts();
  }
}

function bindMailCenterPage() {
  const page = qs<HTMLElement>("#mailCenterPage");
  if (!page) return;

  page.onclick = (event) => {
    const target = event.target as HTMLElement;
    // AI 助手抽屉：先于工具卡判断，抽屉里的按钮不带 data-mc-tool
    if (target.closest("[data-mc-assist-close]")) { closeMailCenterAssist(); return; }
    const assistAction = target.closest<HTMLElement>("[data-mc-assist-action]");
    if (assistAction?.dataset.mcAssistAction) {
      mailCenterState.assistAction = assistAction.dataset.mcAssistAction as MailAssistAction;
      // 换动作等于换任务，上一轮的结果必须清掉，否则会误当成新动作的输出
      mailCenterState.assistResult = "";
      mailCenterState.assistError = "";
      renderMailCenterAssist();
      return;
    }
    const assistLang = target.closest<HTMLElement>("[data-mc-assist-lang]");
    if (assistLang?.dataset.mcAssistLang) {
      mailCenterState.assistLang = assistLang.dataset.mcAssistLang === "zh" ? "zh" : "en";
      renderMailCenterAssist();
      return;
    }
    if (target.closest("[data-mc-assist-run]")) { void runMailCenterAssist(); return; }
    if (target.closest("[data-mc-assist-pull]")) { pullMailCenterAssistMessage(); return; }
    if (target.closest("[data-mc-assist-copy]")) { void copyMailCenterAssistResult(); return; }
    if (target.closest("[data-mc-assist-write]")) {
      const message = mailCenterState.activeMessage
        || mailCenterState.messages.find((item) => item.id === mailCenterState.assistMessageId);
      if (!message?.entityType || !message.entityId) {
        toast("这封邮件还没归属客户，先把它绑到客户名下再写信", "error");
        return;
      }
      closeMailCenterAssist();
      if (message.entityType === "customer") {
        const customer = state.customers.find((item) => item.id === message.entityId);
        if (!customer) { toast("客户不存在或无权访问", "error"); return; }
        activateNavView("customers", () => openCustomerDetailPage(customer));
      } else {
        activateNavView("leads", () => void openLead(message.entityId));
      }
      return;
    }
    const toolSuggest = target.closest<HTMLElement>("[data-mc-tool-suggest]");
    if (toolSuggest) {
      mailCenterState.toolKeyword = toolSuggest.dataset.mcToolSuggest || "";
      renderMailCenterToolbox();
      qs<HTMLInputElement>("#mcToolSearch")?.focus();
      return;
    }
    if (target.closest("[data-mc-tool-clear-search]")) {
      mailCenterState.toolKeyword = "";
      renderMailCenterToolbox();
      qs<HTMLInputElement>("#mcToolSearch")?.focus();
      return;
    }
    if (target.closest("[data-mc-tool-clear]")) {
      try {
        localStorage.removeItem(MC_TOOL_RECENT_KEY);
      } catch {
        /* 清不掉也无所谓，下次点击会重新写 */
      }
      const results = qs<HTMLElement>("#mcToolResults");
      if (results) results.innerHTML = renderMailCenterToolResults();
      return;
    }
    const tool = target.closest<HTMLElement>("[data-mc-tool]");
    if (tool) {
      const key = tool.dataset.mcTool || "";
      const item = mailCenterToolSections().flatMap((section) => section.items).find((entry) => entry.key === key);
      // 先记最近使用再执行：有些工具会跳走页面，跳走后就写不进去了
      mcToolRemember(key);
      item?.run();
      // 还在工具箱里的（同步、体检、绑定）就地刷新一下最近使用，别等用户切走再回来
      if (mailCenterState.tab === "toolbox") {
        const results = qs<HTMLElement>("#mcToolResults");
        if (results) results.innerHTML = renderMailCenterToolResults();
      }
      return;
    }
    const tab = target.closest<HTMLElement>("[data-mc-tab]");
    if (tab) {
      openMailCenterTab((tab.dataset.mcTab || "inbox") as MailCenterTab);
      return;
    }
    const folder = target.closest<HTMLElement>("[data-mc-folder]");
    if (folder) {
      const next = folder.dataset.mcFolder || "inbox";
      if (mailCenterState.folder === next) return;
      mailCenterState.folder = next;
      // 切换文件夹等于换了一份数据源：清空详情，别让上一封的内容挂在右边
      mailCenterState.activeMessageId = "";
      mailCenterState.activeMessage = null;
      mailCenterState.direction = "";
      renderMailCenterTabBody();
      void loadMailCenterMessages({ silent: true });
      return;
    }
    const accountAction = target.closest<HTMLElement>("[data-mc-account-action]");
    if (accountAction) {
      const id = accountAction.dataset.mcAccount || "";
      const action = accountAction.dataset.mcAccountAction;
      const account = mailCenterState.accounts.find((item) => item.id === id);
      if (!account) return;
      if (action === "sync") void runMailCenterSync(id);
      if (action === "check") void runMailCenterCheck(id);
      if (action === "edit") openMailCenterAccountModal(account);
      return;
    }
    // 卡片本体 = 按邮箱筛选（卡片里的按钮在上面已经先拦截了）
    const accountSelect = target.closest<HTMLElement>("[data-mc-account-select]");
    if (accountSelect?.dataset.mcAccountSelect) {
      selectMailCenterAccount(accountSelect.dataset.mcAccountSelect);
      return;
    }
    const action = target.closest<HTMLElement>("[data-mc-action]")?.dataset.mcAction;
    if (action) {
      if (action === "compose") { openMailCenterCompose(); return; }
      if (action === "add-account") { openMailCenterAccountModal(); return; }
      if (action === "clear-account") { selectMailCenterAccount(mailCenterState.activeAccountId); return; }
      if (action === "open-mailbox") { openMailCenterMailbox(); return; }
      if (action === "sync-all") { void runMailCenterSync(""); return; }
      if (action === "refresh") { void loadMailCenterMessages(); void loadMailCenterAccounts(); void loadMailCenterFolders(); return; }
      if (action === "reload") { void loadMailCenter({ silent: false }); return; }
      if (action === "open-journey") {
        const [entityType, ...rest] = (target.closest<HTMLElement>("[data-mc-entity]")?.dataset.mcEntity || "").split(":");
        if (!entityType) return;
        mailCenterState.tab = "journey";
        mailCenterState.lookupKeyword = "";
        renderMailCenterPage();
        void loadMailCenterLookup({ silent: true }).then(() => loadMailCenterJourney(entityType, rest.join(":")));
        return;
      }
      if (action === "write-mail") {
        const [entityType, ...rest] = (target.closest<HTMLElement>("[data-mc-entity]")?.dataset.mcEntity || "").split(":");
        const entityId = rest.join(":");
        // 速查列表的数据源是 /api/mail-center/customers（含邮箱）；state.customers 在邮件中心页可能根本没加载，别依赖它
        const item = mailCenterState.lookupItems.find((entry) => entry.entityType === entityType && entry.entityId === entityId)
          || (entityType === "customer"
            ? state.customers.find((entry) => entry.id === entityId)
            : state.leads.find((entry) => entry.id === entityId));
        if (!item) { openMailCenterCompose(); return; }
        const email = ("email" in item ? item.email : "") || "";
        openMailCenterCompose({ to: email });
        if (!email) toast("该档案还没有维护邮箱，已打开写邮件；请先在资料里补上", "warn");
        return;
      }
    }
    const message = target.closest<HTMLElement>("[data-mc-message]");
    if (message?.dataset.mcMessage) { void openMailCenterMessage(message.dataset.mcMessage); return; }
    const openMessage = target.closest<HTMLElement>("[data-mc-open-message]");
    if (openMessage?.dataset.mcOpenMessage) {
      mailCenterState.tab = "inbox";
      renderMailCenterPage();
      void loadMailCenterMessages({ silent: true }).then(() => openMailCenterMessage(openMessage.dataset.mcOpenMessage || ""));
      return;
    }
    const customer = target.closest<HTMLElement>("[data-mc-customer]");
    if (customer?.dataset.mcCustomer) {
      const [entityType, ...rest] = customer.dataset.mcCustomer.split(":");
      void openMailCenterCustomer(entityType, rest.join(":"));
      return;
    }
    const journeyNode = target.closest<HTMLElement>("[data-mc-journey-event]");
    if (journeyNode?.dataset.mcJourneyEvent) {
      selectMailCenterJourneyEvent(journeyNode.dataset.mcJourneyEvent);
      return;
    }
    const journeyStep = target.closest<HTMLElement>("[data-mc-journey-step]");
    if (journeyStep) {
      stepMailCenterJourney(Number(journeyStep.dataset.mcJourneyStep) || 0);
      return;
    }
    if (target.closest<HTMLElement>("[data-mc-journey-replay]")) {
      replayMailCenterJourney();
      return;
    }
    // 详情卡上的「展开正文」必须先于整卡定位判断：它也在卡里
    const focusMore = target.closest<HTMLElement>("[data-mc-focus-more]");
    if (focusMore) {
      void toggleMailCenterJourneyBody(focusMore.dataset.mcFocusMore || "", focusMore);
      return;
    }
    const locate = target.closest<HTMLElement>("[data-mc-locate-event]");
    if (locate?.dataset.mcLocateEvent) {
      void locateMailCenterJourneyEvent(locate.dataset.mcLocateEvent);
      return;
    }
    const journey = target.closest<HTMLElement>("[data-mc-journey]");
    if (journey?.dataset.mcJourney) {
      // 键带视角前缀：entity:<客户|线索>:<id>；列表里的按钮以后还会加别的视角
      const [kind, entityType, ...rest] = journey.dataset.mcJourney.split(":");
      if (kind === "entity" && entityType) void loadMailCenterJourney(entityType, rest.join(":"));
      return;
    }
    // 阅读栏的「旅程」：先展开两个入口（发信人 / 本线程），都不要求这封信已归属客户
    if (target.closest("[data-mc-journey-toggle]")) {
      mailCenterState.journeyMenuOpen = !mailCenterState.journeyMenuOpen;
      renderMailCenterMessageDetail();
      return;
    }
    const mailJourneyButton = target.closest<HTMLElement>("[data-mc-mail-journey]");
    if (mailJourneyButton) {
      const scope = mailJourneyButton.dataset.mcJourneyScope === "thread" ? "thread" : "person";
      void loadMailCenterMessageJourney(
        mailJourneyButton.dataset.mcMailJourney || mailCenterState.activeMessageId,
        scope
      );
      return;
    }
    // 旅程抬头上的两个切换口：从线程切回发信人、或从发信人切到本线程
    const journeyPerson = target.closest<HTMLElement>("[data-mc-journey-person]");
    if (journeyPerson) {
      void loadMailCenterMessageJourney(journeyPerson.dataset.mcJourneyPerson || "", "person");
      return;
    }
    const journeyThread = target.closest<HTMLElement>("[data-mc-journey-thread]");
    if (journeyThread) {
      void loadMailCenterMessageJourney(journeyThread.dataset.mcJourneyThread || "", "thread");
      return;
    }
    // 邮件起点的旅程抬头：回到那封信 / 换成客户视角
    if (target.closest("[data-mc-journey-mail-back]")) {
      backToJourneySourceMail();
      return;
    }
    const journeyEntity = target.closest<HTMLElement>("[data-mc-journey-entity]");
    if (journeyEntity?.dataset.mcJourneyEntity) {
      const [entityType, ...rest] = journeyEntity.dataset.mcJourneyEntity.split(":");
      if (entityType) void loadMailCenterJourney(entityType, rest.join(":"));
      return;
    }
  };

  // 节点悬浮卡：鼠标扫过就能读正文，点浮卡上的按钮直接定位到邮件列表
  bindMcNodeTipGlobal();
  page.onmouseover = (event) => {
    const target = event.target as HTMLElement;
    const node = target.closest<HTMLElement>("[data-mc-journey-event]");
    if (node?.dataset.mcJourneyEvent) {
      showMcNodeTip(node, node.dataset.mcJourneyEvent);
      return;
    }
    if (!target.closest(".mc-node-tip")) hideMcNodeTip();
  };
  page.onmouseout = (event) => {
    const node = (event.target as HTMLElement).closest<HTMLElement>("[data-mc-journey-event]");
    if (!node) return;
    const to = event.relatedTarget as HTMLElement | null;
    // 在节点内部移动（svg/path 之间），或者直接移进浮卡，都别收
    if (to && (to.closest("[data-mc-journey-event]") === node || to.closest(".mc-node-tip"))) return;
    hideMcNodeTip();
  };
  // 键盘也要能用：Tab 到节点看内容，Enter/空格 执行定位
  if (!mcNodeTipFocusBound) {
    mcNodeTipFocusBound = true;
    // focusin/focusout 只能走 addEventListener（HTMLElement 上没有这两个属性），
    // 而 #mailCenterPage 这个壳子在重绘时不会被换掉，所以只绑一次
    page.addEventListener("focusin", (event) => {
      const node = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-mc-journey-event]");
      if (node?.dataset.mcJourneyEvent) showMcNodeTip(node, node.dataset.mcJourneyEvent);
    });
    page.addEventListener("focusout", () => hideMcNodeTip(0));
  }
  page.onkeydown = (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target as HTMLElement;
    if (target.closest("button")) return;
    const accountCard = target.closest<HTMLElement>(".mc-account[data-mc-account-select]");
    if (accountCard?.dataset.mcAccountSelect) {
      event.preventDefault();
      selectMailCenterAccount(accountCard.dataset.mcAccountSelect);
      return;
    }
    const card = target.closest<HTMLElement>(".mc-focus[data-mc-locate-event]");
    if (!card) return;
    event.preventDefault();
    void locateMailCenterJourneyEvent(card.dataset.mcLocateEvent || "");
  };

  page.onchange = (event) => {
    const target = event.target as HTMLElement;
    const filter = target.closest<HTMLSelectElement>("[data-mc-filter]")?.dataset.mcFilter;
    if (!filter) return;
    if (filter === "mailbox") {
      mailCenterState.activeAccountId = (target as HTMLSelectElement).value;
      // 账号换了，各文件夹的数量也要跟着换
      void loadMailCenterFolders();
    }
    if (filter === "direction") mailCenterState.direction = (target as HTMLSelectElement).value;
    void loadMailCenterMessages();
  };

  let messageTimer = 0;
  let lookupTimer = 0;
  page.oninput = (event) => {
    const target = event.target as HTMLInputElement;
    // 抽屉正文只写 state、不重绘：重绘会把光标顶回开头
    if (target.id === "mcAssistSource") {
      mailCenterState.assistSource = target.value;
      const run = qs<HTMLButtonElement>("[data-mc-assist-run]");
      if (run) run.disabled = !target.value.trim();
      return;
    }
    if (target.id === "mcMessageSearch") {
      mailCenterState.keyword = target.value;
      window.clearTimeout(messageTimer);
      messageTimer = window.setTimeout(() => void loadMailCenterMessages({ silent: true }), 320);
      return;
    }
    if (target.id === "mcLookupSearch" || target.id === "mcJourneySearch") {
      mailCenterState.lookupKeyword = target.value;
      window.clearTimeout(lookupTimer);
      lookupTimer = window.setTimeout(() => void loadMailCenterLookup({ silent: true }), 320);
      return;
    }
    if (target.id === "mcToolSearch") {
      mailCenterState.toolKeyword = target.value;
      // 只换结果区：整块重画会把输入框连同焦点、光标位置一起换掉
      const results = qs<HTMLElement>("#mcToolResults");
      if (results) results.innerHTML = renderMailCenterToolResults();
      return;
    }
  };

  page.onkeydown = (event) => {
    const target = event.target as HTMLElement;
    if (event.key !== "Enter") return;
    // 抽屉里是多行文本，Enter 必须留给换行；只有 ⌘/Ctrl+Enter 才提交
    if (target.id === "mcAssistSource") {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        void runMailCenterAssist();
      }
      return;
    }
    if (target.id === "mcLookupSearch" || target.id === "mcJourneySearch") {
      event.preventDefault();
      void loadMailCenterLookup();
    }
  };
}
