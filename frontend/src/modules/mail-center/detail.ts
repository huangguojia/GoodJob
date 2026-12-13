/**
 * 邮件中心 · 消息详情与联系人查找
 *
 * 由 mail-center.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { type MailCenterCustomerDetail, type MailCenterCustomerItem, type MailCenterJourney, type MailCenterMessage, mailCenterState, mcAvatar, mcDateTime, mcEmpty, mcIcon, mcRelativeTime } from "../email-return-flow";
import { MC_SOURCE_LIMIT, loadMailCenterAccounts, mcPlainText, renderMailCenterMessageList } from "./page";
import { McComposeMode, closeComposeDrawer, openMailCenterInlineCompose } from "./compose";
import { mailCenterJourneyHint, renderMailCenterJourneyDetail, renderMailCenterJourneyList } from "./journey";

/** 翻译类型三档（默认机翻），与后端 translateMail 的 engine 参数一一对应。 */
export const MC_TRANSLATE_ENGINES: Record<"mt" | "api" | "cli", { label: string; title: string }> = {
  mt: { label: "机翻", title: "MyMemory 免费机器翻译：默认选项，秒出、无需任何配置" },
  api: { label: "API", title: "API 翻译：用 AI 配置页启用的 OpenAI 兼容模型翻译；没配置会明确提示，不会悄悄换成别的引擎" },
  cli: { label: "CLI", title: "本机 CLI 翻译：走团队设置里的 CLI 引擎" }
};

export function mcThreadSubject(subject: string, prefix: "Re" | "Fwd") {
  const base = subject.trim();
  if (!base) return prefix === "Re" ? "(无主题)" : base;
  if (prefix === "Re") return /^re(\[\d+\])?\s*:/i.test(base) ? base : `Re: ${base}`;
  return /^fw[d]?(\[\d+\])?\s*:/i.test(base) ? base : `Fwd: ${base}`;
}

function mcQuoteBodyHtml(message: MailCenterMessage) {
  const lines = String(message.bodyText || message.snippet || "").replace(/\r/g, "").split("\n");
  const html = lines.map((line) => (line.trim() ? `${escapeHtml(line)}<br>` : "<br>")).join("");
  return `<div style="margin-top:8px;padding:2px 0 2px 12px;border-left:3px solid #dfe7f2;color:#3d4d66">${html || "<br>"}</div>`;
}

export function mcReplyQuoteHtml(message: MailCenterMessage) {
  const who = message.fromName || message.fromAddress;
  return `<div style="margin-top:14px;padding-top:8px;border-top:1px solid #dfe7f2;font-size:13px;color:#7b8aa0">在 ${escapeHtml(mcDateTime(message.sentAt))}，${escapeHtml(who)} &lt;${escapeHtml(message.fromAddress)}&gt; 写道：</div>${mcQuoteBodyHtml(message)}`;
}

export function mcForwardQuoteHtml(message: MailCenterMessage) {
  const row = (label: string, value: string) => `<div style="margin:2px 0"><span style="color:#7b8aa0">${label}</span>${escapeHtml(value || "—")}</div>`;
  return `<div style="margin-top:14px;padding-top:8px;border-top:1px solid #dfe7f2;font-size:13px;color:#3d4d66"><div style="color:#7b8aa0;margin-bottom:4px">---------- 转发邮件 ----------</div>${row("发件人：", `${message.fromName || ""} ${message.fromAddress}`.trim())}${row("日期：", mcDateTime(message.sentAt))}${row("主题：", message.subject || "(无主题)")}${row("收件人：", message.toAddresses.join(", "))}${message.ccAddresses.length ? row("抄送：", message.ccAddresses.join(", ")) : ""}${mcQuoteBodyHtml(message)}</div>`;
}

function mcLinkifyPlainText(text: string) {
  return text.replace(/(https?:\/\/[^\s<>"')\]]+|[\w.+-]+@[\w-]+\.[\w.-]{2,})/g, (match) => {
    if (/^https?:/i.test(match)) return `<a href="${match}" target="_blank" rel="noopener noreferrer">${match}</a>`;
    return `<a href="mailto:${match}">${match}</a>`;
  });
}

export function renderMailCenterMessageDetail() {
  const detail = qs<HTMLElement>("#mcMessageDetail");
  if (!detail) return;
  // 写邮件占着阅读栏时，后台刷新（同步/未读角标/列表重载）不能把写信区抹掉；
  // 主动关闭或换信都会先走 closeComposeDrawer，那时这里已经没有 pane。
  if (document.getElementById("mcComposePane")) return;
  const message = mailCenterState.activeMessage;
  // 就地回复开着时：同一封信的静默重渲染别把编辑器抹了；换了信就收起回复
  const inline = document.getElementById("mcComposeInline");
  if (inline) {
    if (message && inline.dataset.mcForMessage === message.id) return;
    inline.remove();
    detail.classList.remove("is-replying");
  }
  if (!message) {
    detail.innerHTML = `<div class="mc-detail-empty">选择左侧一封邮件查看正文<br><span style="color:#9aa9bb;font-size:11px">邮件只在本机数据库，不会外传</span></div>`;
    return;
  }
  // 收件人超过 3 个折叠成 +N，点开展开（别让收件人列表把正文顶下去）
  const recipients = message.toAddresses.filter(Boolean);
  const shownRecipients = recipients.slice(0, 3);
  const hiddenCount = recipients.length - shownRecipients.length;
  const recipientPills = shownRecipients.map((addr) => `<span class="mc-meta-pill">${escapeHtml(addr)}</span>`).join("")
    + (hiddenCount > 0 ? `<button type="button" class="mc-meta-pill mc-meta-more" data-mc-expand-to title="展开全部收件人">+${hiddenCount}</button>` : "")
    + recipients.slice(3).map((addr) => `<span class="mc-meta-pill" data-mc-hidden-to hidden>${escapeHtml(addr)}</span>`).join("");
  // 这封邮件自己的打开/点击/回复：只要台账里认得出这封（engagement 非空）就显示。
  // 不按 direction 过滤 —— 自己发的信在「已发送」和对方「收件箱」各有一份，
  // 用户点开哪一份都该看到同一组数字（对外收到的新信没有台账，自然是空）。
  const engagement = message.engagement;
  const engagementStrip = engagement ? (() => {
    const opened = Number(engagement.openCount || 0);
    const clicked = Number(engagement.clickCount || 0);
    const lastOpen = engagement.lastOpenedAt || engagement.firstOpenedAt;
    return `<div class="mc-engage" aria-label="这封邮件的打开与回复统计">
        <span class="mc-engage-chip is-open${opened ? "" : " is-zero"}">打开 ${opened} 次</span>
        ${clicked ? `<span class="mc-engage-chip is-click">点击 ${clicked} 次</span>` : ""}
        ${engagement.repliedAt
          ? `<span class="mc-engage-chip is-reply">已回复 ${escapeHtml(mcDateTime(engagement.repliedAt))}</span>`
          : `<span class="mc-engage-chip is-zero">尚未回复</span>`}
        ${engagement.bouncedAt ? `<span class="mc-engage-chip is-bounce">退信</span>` : ""}
        <small class="mc-engage-note">${lastOpen
          ? `最近打开 ${escapeHtml(mcDateTime(lastOpen))}`
          : "还没有打开信号（对方客户端可能拦截了远程图片）"}</small>
      </div>`;
  })() : "";
  detail.innerHTML = `
    <div class="mc-detail-scroll">
    <div class="mc-detail-head">
      <h2>${escapeHtml(message.subject || "(无主题)")}</h2>
      <div class="mc-detail-from">
        ${mcAvatar(message.fromName || message.fromAddress, message.fromAddress)}
        <div class="mc-detail-from-text">
          <b>${escapeHtml(message.fromName || message.fromAddress)}</b>
          <span>${escapeHtml(message.fromAddress)}</span>
        </div>
        <time>${mcDateTime(message.sentAt)}</time>
      </div>
      <div class="mc-detail-meta">
        ${recipientPills || `<span class="mc-meta-pill">收件人 —</span>`}
        <span class="mc-meta-pill">${message.direction === "outbound" ? "发出邮箱" : "收件邮箱"} ${escapeHtml(message.mailboxEmail)}</span>
      </div>
      <div class="mc-detail-actions">
        <button type="button" class="btn primary" data-mc-compose-mode="reply">回复</button>
        <button type="button" class="btn" data-mc-compose-mode="replyAll">全部回复</button>
        <button type="button" class="btn" data-mc-compose-mode="forward">转发</button>
        <button type="button" class="btn mc-btn-journey ${mailCenterState.journeyMenuOpen ? "is-open" : ""}" data-mc-journey-toggle aria-expanded="${mailCenterState.journeyMenuOpen ? "true" : "false"}" title="按${message.direction === "inbound" ? "发信人" : "收件人"}或按这封邮件的线程看往来">${mcIcon("route")}旅程</button>
        <span class="mc-tr-seg" role="radiogroup" aria-label="翻译类型" title="选这次翻译用哪款引擎：机翻默认秒出、无需配置；API 用 AI 配置页启用的模型；CLI 走本机命令行">${(["mt", "api", "cli"] as const).map((key) => {
          const seg = MC_TRANSLATE_ENGINES[key];
          const active = mailCenterState.translateEngine === key;
          return `<button type="button" class="mc-tr-seg-btn ${active ? "is-active" : ""}" data-mc-translate-engine="${key}" aria-pressed="${active ? "true" : "false"}" title="${seg.title}">${seg.label}</button>`;
        }).join("")}</span>
        <button type="button" class="btn mc-btn-ghost" data-mc-translate title="把正文翻译出来，直接显示在原文下方">${mcIcon("translate")}${mailCenterState.translationLoading && mailCenterState.translationMessageId === message.id ? "翻译中…" : "翻译"}</button>
        <button type="button" class="btn mc-btn-ghost" data-mc-mark-unread title="列表里重新显示为未读">标记为未读</button>
      </div>
      ${engagementStrip}
      ${mailCenterState.journeyMenuOpen ? `<div class="mc-journey-entry">
        <button type="button" data-mc-mail-journey="${escapeHtml(message.id)}" data-mc-journey-scope="person">
          <b>与${message.direction === "inbound" ? "发信人" : "收件人"}的全部往来</b>
          <small>${escapeHtml(message.direction === "inbound" ? (message.fromName || message.fromAddress) : (message.toAddresses[0] || "对方"))} 的所有线程 + CRM 跟进、待办与商机</small>
        </button>
        <button type="button" data-mc-mail-journey="${escapeHtml(message.id)}" data-mc-journey-scope="thread">
          <b>这封邮件的前后往来</b>
          <small>顺着回复链找到这条线程的第一封和最新一封</small>
        </button>
      </div>` : ""}
    </div>
    ${message.hasAttachments ? `<div class="mc-attach-note"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>这封邮件带有附件。附件原件保存在你的邮箱服务器上，请到邮箱网页端下载；本机索引只同步了文字正文。</div>` : ""}
    <div class="mc-detail-body">${mcLinkifyPlainText(escapeHtml(mcPlainText(message.bodyText || message.snippet) || "（这封邮件没有可显示的纯文本正文）"))}</div>
    ${mcTranslationHtml(message)}
    ${Number(message.sizeBytes || 0) > MC_SOURCE_LIMIT ? `<div class="mc-detail-note">这封邮件 ${(Number(message.sizeBytes) / 1048576).toFixed(1)}MB，正文只同步了前 ${Math.round(MC_SOURCE_LIMIT / 1048576)}MB（多为附件体积）；完整原文请在邮箱网页端查看。</div>` : ""}
    </div>`;
  qsa<HTMLElement>("[data-mc-compose-mode]", detail).forEach((node) => {
    node.addEventListener("click", () => {
      const mode = (node.dataset.mcComposeMode || "reply") as McComposeMode;
      // 回复/全部回复/转发 = 就地回复（原信就在上面）；新写信才开右下浮窗
      openMailCenterInlineCompose(message, mode);
    });
  });
  // 展开全部收件人
  detail.querySelector("[data-mc-expand-to]")?.addEventListener("click", () => {
    qsa<HTMLElement>("[data-mc-hidden-to]", detail).forEach((node) => { node.hidden = false; });
    detail.querySelector("[data-mc-expand-to]")?.remove();
  });
  // 标记为未读：本机索引清已读，回列表重新亮蓝点
  detail.querySelector("[data-mc-mark-unread]")?.addEventListener("click", () => {
    void (async () => {
      try {
        await api(`/api/mail-center/messages/${encodeURIComponent(message.id)}/unread`, { method: "POST" });
        message.readAt = "";
        const inList = mailCenterState.messages.find((item) => item.id === message.id);
        if (inList) inList.readAt = "";
        mailCenterState.activeMessage = null;
        renderMailCenterMessageList();
        renderMailCenterMessageDetail();
        toast("已标记为未读", "success");
      } catch (error) {
        toast(error instanceof Error ? error.message : "操作失败", "error");
      }
    })();
  });
  // 直接翻译：译文原地显示在原文下方，并标注本次是哪款翻译的
  detail.querySelector("[data-mc-translate]")?.addEventListener("click", () => {
    void runMailTranslation(message);
  });
  // 切翻译类型：立即高亮；译文已显示时自动按新引擎重译，不用再点一次
  qsa<HTMLElement>("[data-mc-translate-engine]", detail).forEach((node) => {
    node.addEventListener("click", () => {
      const key = (node.dataset.mcTranslateEngine || "mt") as "mt" | "api" | "cli";
      if (mailCenterState.translateEngine === key) return;
      mailCenterState.translateEngine = key;
      const alreadyShown = mailCenterState.translationMessageId === message.id
        && (mailCenterState.translationResult || mailCenterState.translationError);
      if (alreadyShown && !mailCenterState.translationLoading) {
        void runMailTranslation(message);
      } else {
        renderMailCenterMessageDetail();
      }
    });
  });
  detail.querySelector("[data-mc-translate-close]")?.addEventListener("click", () => {
    mailCenterState.translationMessageId = "";
    mailCenterState.translationResult = null;
    mailCenterState.translationError = "";
    renderMailCenterMessageDetail();
  });
}

/** 译文面板：有报错显示报错，翻译中显示等待，有结果显示译文 + 引擎标注。 */
function mcTranslationHtml(message: MailCenterMessage) {
  const isForThis = mailCenterState.translationMessageId === message.id;
  if (!isForThis) return "";
  if (mailCenterState.translationLoading) {
    const chosen = mailCenterState.translateEngine;
    const engine = chosen === "api" || chosen === "cli" ? MC_TRANSLATE_ENGINES[chosen] : MC_TRANSLATE_ENGINES.mt;
    return `<div class="mc-translation is-loading"><span class="mc-tr-tier">翻译中…</span><span class="mc-tr-note">正在用「${engine.label}」翻译；本机后端偶有调度繁忙时段，最长可能等半分钟</span></div>`;
  }
  if (mailCenterState.translationError) {
    return `<div class="mc-translation is-error"><span class="mc-tr-tier is-err">翻译失败</span><span class="mc-tr-note">${escapeHtml(mailCenterState.translationError)}</span><button type="button" class="btn mc-btn-ghost" data-mc-translate>重试</button></div>`;
  }
  const result = mailCenterState.translationResult;
  if (!result) return "";
  const tierBadge = result.tier === "ai"
    ? `<span class="mc-tr-tier is-ai">AI 精修</span>`
    : result.tier === "cli"
      ? `<span class="mc-tr-tier is-cli">CLI 兜底</span>`
      : `<span class="mc-tr-tier is-mt">机器翻译</span>`;
  const seconds = result.durationMs > 0 ? `${(result.durationMs / 1000).toFixed(1)} 秒` : "";
  return `<div class="mc-translation">
      <div class="mc-translation-head">
        ${tierBadge}
        <b class="mc-tr-engine" title="本次译文由哪个引擎翻译">${escapeHtml(result.engine || "未知引擎")}</b>
        ${seconds ? `<span class="mc-tr-time">${seconds}</span>` : ""}
        <span class="mc-tr-spacer"></span>
        <button type="button" class="btn mc-btn-ghost" data-mc-translate title="重新翻译一次">重译</button>
        <button type="button" class="btn mc-btn-ghost" data-mc-translate-close title="收起译文">收起</button>
      </div>
      <div class="mc-translation-body">${mcLinkifyPlainText(escapeHtml(result.text))}</div>
      ${result.engineNote ? `<div class="mc-tr-note">${escapeHtml(result.engineNote)}</div>` : ""}
    </div>`;
}

/** 调翻译接口并把结果写进 state：换信/重渲染都不会丢（状态全在 mailCenterState 上）。 */
async function runMailTranslation(message: MailCenterMessage) {
  if (mailCenterState.translationLoading) return;
  mailCenterState.translationMessageId = message.id;
  mailCenterState.translationLoading = true;
  mailCenterState.translationError = "";
  mailCenterState.translationResult = null;
  renderMailCenterMessageDetail();
  try {
    const result = await api<{ text: string; tier: "ai" | "mt" | "cli"; engine: string; engineNote: string; durationMs: number }>(
      "/api/mail-center/translate",
      { method: "POST", body: JSON.stringify({ messageId: message.id, engine: mailCenterState.translateEngine }) }
    );
    mailCenterState.translationLoading = false;
    // 等待期间用户换了信：结果作废，不渲染
    if (mailCenterState.translationMessageId !== message.id) return;
    mailCenterState.translationResult = result;
    renderMailCenterMessageDetail();
  } catch (error) {
    mailCenterState.translationLoading = false;
    if (mailCenterState.translationMessageId !== message.id) return;
    mailCenterState.translationError = error instanceof Error ? error.message : "翻译失败";
    renderMailCenterMessageDetail();
  }
}

export function renderMailCenterLookupList() {
  const list = qs<HTMLElement>("#mcLookupList");
  if (!list) return;
  if (mailCenterState.lookupLoading) {
    list.innerHTML = mcEmpty("正在检索客户…", "");
    return;
  }
  if (!mailCenterState.lookupItems.length) {
    list.innerHTML = mcEmpty(
      mailCenterState.lookupKeyword ? "没有匹配的客户" : "输入关键词开始查找",
      mailCenterState.lookupKeyword ? "试试公司名的一部分、联系人姓名或邮箱" : "支持客户与线索，按邮件往来时间排序"
    );
    return;
  }
  list.innerHTML = mailCenterState.lookupItems.map((item, index) => {
    const key = `${item.entityType}:${item.entityId}`;
    return `<button class="mc-person ${mailCenterState.lookupActive === key ? "is-active" : ""}" type="button" data-mc-customer="${escapeHtml(key)}" style="--mc-i:${index}">
      <span class="mc-person-main">
        ${mcAvatar(item.company || item.contact || "?", item.email || item.entityId)}
        <span class="mc-person-text">
          <b>${escapeHtml(item.company || "（未命名）")}</b>
          <small>${escapeHtml(item.email || "未登记邮箱")}${item.contact ? ` · ${escapeHtml(item.contact)}` : ""}</small>
        </span>
      </span>
      <span class="mc-person-side">
        <em>${item.mailTotal}</em>
        <span>${item.lastMailAt ? mcRelativeTime(item.lastMailAt) : "无往来"}</span>
      </span>
    </button>`;
  }).join("");
}

export function renderMailCenterLookupDetail() {
  const detail = qs<HTMLElement>("#mcLookupDetail");
  if (!detail) return;
  const data = mailCenterState.lookupDetail;
  if (!data) {
    detail.innerHTML = `<div class="mc-detail-empty">选择左侧客户<br><span style="color:#9aa9bb;font-size:11px">这里会显示他的邮箱、来信数与最近回复</span></div>`;
    return;
  }
  const rows = data.messages.slice(0, 12).map((message) => `
    <button class="mc-msg is-compact" type="button" data-mc-open-message="${escapeHtml(message.id)}" style="--mc-i:0">
      <span class="mc-msg-av">
        ${mcAvatar(message.fromName || message.fromAddress, message.fromAddress)}
        <i class="mc-msg-dir ${message.direction === "inbound" ? "is-in" : "is-out"}">${message.direction === "inbound" ? "↓" : "↑"}</i>
      </span>
      <span class="mc-msg-main">
        <span class="mc-msg-subject"><b>${escapeHtml(message.subject || "(无主题)")}</b></span>
        <span class="mc-msg-snippet">${escapeHtml(mcPlainText(message.snippet))}</span>
      </span>
      <span class="mc-msg-time">${mcDateTime(message.sentAt).slice(5, 16)}</span>
    </button>`).join("");
  detail.innerHTML = `
    <div class="mc-detail-head mc-lookup-head">
      <div class="mc-lookup-title">
        ${mcAvatar(data.entity.company || data.entity.contact || "?", data.email || data.entity.entityId)}
        <div class="mc-lookup-title-text">
          <h2>${escapeHtml(data.entity.company || "（未命名）")}</h2>
          <div class="mc-detail-meta">
            ${data.email ? `<span class="mc-mailbox-chip">${escapeHtml(data.email)}</span>` : `<span style="color:#b23a57">未登记邮箱，无法归集邮件</span>`}
            <span>${escapeHtml(data.entity.contact || "未登记联系人")}</span>
            <span>负责人：${escapeHtml(data.entity.ownerName || "—")}</span>
          </div>
        </div>
      </div>
    </div>
    <div class="mc-lookup-summary">
      <div><b>${data.stats.total}</b><span>往来邮件</span></div>
      <div><b>${data.stats.inbound}</b><span>客户来信</span></div>
      <div><b>${data.stats.replies}</b><span>客户回信</span></div>
      <div><b>${data.stats.lastReplyAt ? mcRelativeTime(data.stats.lastReplyAt) : "—"}</b><span>最近回复</span></div>
    </div>
    <div class="mc-lookup-actions">
      <button class="btn primary" type="button" data-mc-action="open-journey" data-mc-entity="${escapeHtml(data.entity.entityType + ":" + data.entity.entityId)}">查看交互旅程</button>
      <button class="btn" type="button" data-mc-action="write-mail" data-mc-entity="${escapeHtml(data.entity.entityType + ":" + data.entity.entityId)}">去写信</button>
    </div>
    <div class="mc-lookup-rows">${rows || mcEmpty("还没有往来邮件", "这个客户名下没有同步到邮件记录")}</div>`;
}

export function refreshMailCenterJourneyHint() {
  const hint = document.querySelector<HTMLElement>("#mcJourneySearch")?.closest(".mc-searchbar")?.querySelector<HTMLElement>(".mc-hint");
  if (hint) hint.textContent = mailCenterJourneyHint();
}

export async function openMailCenterMessage(id: string) {
  if (!id) return;
  // 正在写邮件时点了另一封：先把草稿存掉、收起写信区，再打开新邮件
  if (document.getElementById("mcComposePane")) closeComposeDrawer();
  mailCenterState.activeMessageId = id;
  mailCenterState.journeyMenuOpen = false;
  // 换了信，上一封的译文/翻译报错就没意义了，清掉再渲染
  if (mailCenterState.translationMessageId !== id) {
    mailCenterState.translationMessageId = "";
    mailCenterState.translationResult = null;
    mailCenterState.translationError = "";
    mailCenterState.translationLoading = false;
  }
  const cached = mailCenterState.messages.find((message) => message.id === id) || null;
  mailCenterState.activeMessage = cached;
  renderMailCenterMessageList();
  renderMailCenterMessageDetail();
  try {
    const result = await api<{ message: MailCenterMessage }>(`/api/mail-center/messages/${encodeURIComponent(id)}`);
    if (mailCenterState.activeMessageId !== id) return;
    mailCenterState.activeMessage = result.message;
    renderMailCenterMessageDetail();
    const target = mailCenterState.messages.find((message) => message.id === id);
    if (target && !target.readAt) {
      target.readAt = new Date().toISOString();
      renderMailCenterMessageList();
      void api(`/api/mail-center/messages/${encodeURIComponent(id)}/read`, { method: "POST", body: "{}" })
        .then(() => loadMailCenterAccounts())
        .catch(() => undefined);
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "邮件加载失败", "error");
  }
}

export async function loadMailCenterLookup(options: { silent?: boolean } = {}) {
  mailCenterState.lookupLoading = true;
  renderMailCenterLookupList();
  renderMailCenterJourneyList();
  try {
    const params = new URLSearchParams({ q: mailCenterState.lookupKeyword.trim(), withMail: "1" });
    const result = await api<{ items: MailCenterCustomerItem[] }>(`/api/mail-center/customers?${params.toString()}`);
    mailCenterState.lookupItems = result.items || [];
  } catch (error) {
    if (!options.silent) toast(error instanceof Error ? error.message : "客户检索失败", "error");
  } finally {
    mailCenterState.lookupLoading = false;
    renderMailCenterLookupList();
    renderMailCenterJourneyList();
  }
}

export async function openMailCenterCustomer(entityType: string, entityId: string) {
  mailCenterState.lookupActive = `${entityType}:${entityId}`;
  mailCenterState.lookupDetail = null;
  renderMailCenterLookupList();
  renderMailCenterLookupDetail();
  try {
    const result = await api<MailCenterCustomerDetail>(
      `/api/mail-center/customer/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`
    );
    if (mailCenterState.lookupActive !== `${entityType}:${entityId}`) return;
    mailCenterState.lookupDetail = result;
    renderMailCenterLookupDetail();
  } catch (error) {
    toast(error instanceof Error ? error.message : "客户邮件加载失败", "error");
  }
}

export async function loadMailCenterJourney(entityType: string, entityId: string) {
  const key = `entity:${entityType}:${entityId}`;
  mailCenterState.journeyKey = key;
  mailCenterState.journeyLoading = true;
  mailCenterState.journey = null;
  // 换了客户，上一家选中的事件 id 就没意义了，让渲染自己落到最近一条
  mailCenterState.journeyEventId = "";
  renderMailCenterJourneyList();
  renderMailCenterJourneyDetail();
  try {
    const result = await api<MailCenterJourney>(
      `/api/mail-center/journey/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`
    );
    if (mailCenterState.journeyKey !== key) return;
    mailCenterState.journey = result;
    refreshMailCenterJourneyHint();
    renderMailCenterJourneyDetail();
  } catch (error) {
    mailCenterState.journeyLoading = false;
    toast(error instanceof Error ? error.message : "旅程加载失败", "error");
    renderMailCenterJourneyDetail();
  } finally {
    mailCenterState.journeyLoading = false;
    renderMailCenterJourneyDetail();
  }
}
