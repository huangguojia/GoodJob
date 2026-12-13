/**
 * 邮件中心 · 邮件旅程（时间轴与节点气泡）
 *
 * 由 mail-center.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { state } from "../../prototype-api";
import { escapeHtml, qs } from "../shared";
import { api, toast } from "../ui";
import { MC_REPLY_CLASSIFICATION, MC_SOURCE_LABEL, type MailCenterJourney, type MailCenterJourneyEndpoint, type MailCenterJourneyEvent, type MailCenterMessage, mailCenterState, mcAvatar, mcDateTime, mcEmpty, mcIcon, mcRelativeTime } from "../email-return-flow";
import { loadMailCenterMessages, mcPlainText, renderMailCenterPage, renderMailSectionNav } from "./page";
import { loadMailCenterLookup, openMailCenterMessage, refreshMailCenterJourneyHint } from "./detail";

export function mailCenterJourneyHint() {
  const journey = mailCenterState.journey;
  if (!journey) return "从右侧选一个客户，或在邮件阅读栏点「旅程」按发信人 / 本线程看";
  if (journey.source === "thread") {
    return `线程 · ${journey.thread?.origin?.subject || journey.anchorSubject || "这封邮件"}（起源 → 最新）`;
  }
  if (journey.source === "person") {
    // 旅程的主体是「人」，不是那封信：抬头先报发信人/收件人，邮件只说明从哪儿进来
    const who = journey.counterpartName || journey.counterpart || journey.email || "对方";
    return `与${journey.anchorDirection === "outbound" ? "收件人" : "发信人"} ${who} 的旅程`;
  }
  return `已选 ${journey.company || ""}`;
}

export function renderMailCenterJourneyList() {
  const list = qs<HTMLElement>("#mcJourneyList");
  if (!list) return;
  if (!mailCenterState.lookupItems.length) {
    list.innerHTML = mcEmpty("还没有客户可展示", "先在上方搜索客户；也可以打开任意一封邮件，在「旅程」里按发信人或按线程看");
    return;
  }
  list.innerHTML = mailCenterState.lookupItems.map((item, index) => {
    const key = `entity:${item.entityType}:${item.entityId}`;
    return `<button class="mc-person ${mailCenterState.journeyKey === key ? "is-active" : ""}" type="button" data-mc-journey="${escapeHtml(key)}" style="--mc-i:${index}">
      <span class="mc-person-main">
        ${mcAvatar(item.company || item.contact || "?", item.email || item.entityId)}
        <span class="mc-person-text">
          <b>${escapeHtml(item.company || "（未命名）")}</b>
          <small>${escapeHtml(item.email || "未登记邮箱")}</small>
        </span>
      </span>
      <span class="mc-person-side"><em>${item.mailTotal}</em><span>${item.lastMailAt ? mcRelativeTime(item.lastMailAt) : "无往来"}</span></span>
    </button>`;
  }).join("");
}

type McJourneyBucket = {
  key: string;
  label: string;
  up: MailCenterJourneyEvent[];
  down: MailCenterJourneyEvent[];
};

const MC_JOURNEY_STACK_LIMIT = 5;

function mcJourneySortedEvents(journey: MailCenterJourney) {
  return journey.events
    .filter((event) => Number.isFinite(new Date(event.at).getTime()))
    .slice()
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

function mcJourneyBuckets(events: MailCenterJourneyEvent[]): McJourneyBucket[] {
  const buckets: McJourneyBucket[] = [];
  const byKey = new Map<string, McJourneyBucket>();
  for (const event of events) {
    const date = new Date(event.at);
    const pad = (value: number) => String(value).padStart(2, "0");
    const key = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = { key, label: key.slice(5), up: [], down: [] };
      byKey.set(key, bucket);
      buckets.push(bucket);
    }
    (event.kind === "inbound" ? bucket.down : bucket.up).push(event);
  }
  return buckets;
}

const MC_JOURNEY_GLYPHS = {
  out: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
  in: '<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>',
  rose: '<path d="M12 7v6.4"/><path d="M12 17.2v.01"/>',
  soft: '<path d="M5 12.5l4.4 4.4L19 7.2"/>',
  plain: '<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>'
};

function mcJourneyGlyph(path: string) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

function mcJourneyTone(event: MailCenterJourneyEvent) {
  if (event.kind === "bounce") return { cls: "is-rose", glyph: mcJourneyGlyph(MC_JOURNEY_GLYPHS.rose) };
  if (event.kind === "inbound") return { cls: "is-in", glyph: mcJourneyGlyph(MC_JOURNEY_GLYPHS.in) };
  if (event.kind === "outbound") return { cls: "is-out", glyph: mcJourneyGlyph(MC_JOURNEY_GLYPHS.out) };
  if (event.kind === "todo") return { cls: "is-soft", glyph: mcJourneyGlyph(MC_JOURNEY_GLYPHS.soft) };
  return { cls: "is-soft", glyph: mcJourneyGlyph(MC_JOURNEY_GLYPHS.plain) };
}

function mcJourneyKindLabel(event: MailCenterJourneyEvent) {
  if (event.kind === "bounce") return "退信";
  if (event.kind === "inbound") return "客户来信";
  if (event.kind === "outbound") return "我们发出";
  if (event.kind === "todo") return "跟进任务";
  if (event.kind === "deal") return "商机";
  return "客户活动";
}

function mcJourneyGapLabel(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

function mcJourneyCellsHtml(list: MailCenterJourneyEvent[], orderOf: Map<string, number>) {
  const shown = list.length > MC_JOURNEY_STACK_LIMIT ? list.slice(0, MC_JOURNEY_STACK_LIMIT - 1) : list;
  const rest = list.slice(shown.length);
  const cells = shown.map((event) => {
    const tone = mcJourneyTone(event);
    const at = mcDateTime(event.at);
    const active = mailCenterState.journeyEventId === event.id;
    return `<div class="mc-node-cell">
      <button class="mc-node ${tone.cls}${active ? " is-active" : ""}" type="button"
        data-mc-journey-event="${escapeHtml(event.id)}" style="--mc-order:${orderOf.get(event.id) ?? 0}"
        aria-label="${escapeHtml(`${event.title}，${at}`)}"
        aria-pressed="${active}">${tone.glyph}</button>
      <span class="mc-node-time">${escapeHtml(at.slice(11))}</span>
    </div>`;
  }).join("");
  // 折叠掉的那些仍然让人知道有：悬停能看到标题，不至于是个哑数字
  const more = rest.length
    ? `<span class="mc-node-more" title="${escapeHtml(rest.map((event) => `${event.title} · ${mcDateTime(event.at)}`).join("\n"))}">+${rest.length}</span>`
    : "";
  return cells + more;
}

function mcJourneyColumnHtml(bucket: McJourneyBucket, orderOf: Map<string, number>, showDate: boolean) {
  // 选中节点所在的那一天整列提亮，图上的点与下方的详情卡才对得上
  const current = [...bucket.up, ...bucket.down].some((event) => event.id === mailCenterState.journeyEventId);
  return `<div class="mc-flow-col${current ? " is-current" : ""}">
    <span class="mc-flow-spine" aria-hidden="true"></span>
    <div class="mc-flow-up">${mcJourneyCellsHtml(bucket.up, orderOf)}</div>
    <div class="mc-flow-down">${mcJourneyCellsHtml(bucket.down, orderOf)}</div>
    <span class="mc-flow-date">${showDate ? escapeHtml(bucket.label) : ""}</span>
  </div>`;
}

function mcJourneyFocusHtml(journey: MailCenterJourney) {
  const events = mcJourneySortedEvents(journey);
  if (!events.length) return "";
  let index = events.findIndex((event) => event.id === mailCenterState.journeyEventId);
  if (index < 0) index = events.length - 1;
  const event = events[index];
  const tone = mcJourneyTone(event);
  const prev = index > 0 ? events[index - 1] : null;
  const gap = prev ? mcJourneyGapLabel(new Date(event.at).getTime() - new Date(prev.at).getTime()) : "";
  const tags = [
    MC_SOURCE_LABEL[event.source] || "",
    MC_REPLY_CLASSIFICATION[event.classification] || "",
    event.channel === "whatsapp" ? "WhatsApp" : event.channel === "phone" ? "电话" : ""
  ].filter(Boolean).map((tag) => `<span class="mc-focus-tag">${escapeHtml(tag)}</span>`).join("");
  const preview = String(event.preview || "").trim();
  const mailId = String(event.mailId || "");
  // 正文先给个能读的摘要；被截断时点「展开」再去取全文，避免每换一个节点都拉一次正文
  const longBody = preview.length > 80 || preview.split("\n").length > 3;
  const body = preview
    ? `<div class="mc-focus-body" data-mc-focus-body>
        <pre class="mc-focus-text" data-mc-focus-text>${escapeHtml(preview)}</pre>
        ${longBody ? `<button class="mc-focus-more" type="button" data-mc-focus-more="${escapeHtml(event.id)}">展开正文</button>` : ""}
      </div>`
    : "";
  // 整张卡可点：用户要的是「点一下就带我去那封信」，不必先找按钮；
  // 卡片里的翻页/展开按钮各自有 stopPropagation 之外的判断，不会误触
  return `<div class="mc-focus ${tone.cls}${mailId ? " is-openable" : ""}"${mailId ? ` data-mc-locate-event="${escapeHtml(event.id)}" role="button" tabindex="0" title="点击在邮件列表中定位这封邮件"` : ""}>
    <span class="mc-focus-icon">${tone.glyph}</span>
    <div class="mc-focus-main">
      <div class="mc-focus-top">
        <b>${escapeHtml(event.title)}</b>
        <span class="mc-focus-kind">${escapeHtml(mcJourneyKindLabel(event))}</span>
        <time>${escapeHtml(mcDateTime(event.at))}</time>
      </div>
      ${event.subject ? `<div class="mc-focus-subject">${escapeHtml(event.subject)}</div>` : ""}
      ${body}
      ${event.detail ? `<div class="mc-focus-detail">${escapeHtml(event.detail)}</div>` : ""}
      ${tags ? `<div class="mc-focus-tags">${tags}</div>` : ""}
    </div>
    <div class="mc-focus-side">
      <div class="mc-focus-gap">${gap ? `<b>${gap}</b><span>距上一条</span>` : `<b>首条</b><span>旅程起点</span>`}</div>
      ${mailId ? `<button class="mc-focus-open" type="button" data-mc-locate-event="${escapeHtml(event.id)}">${mcIcon("mail")}<span>定位邮件</span></button>` : ""}
      <div class="mc-focus-nav">
        <button type="button" data-mc-journey-step="-1" ${index <= 0 ? "disabled" : ""} aria-label="上一条事件">‹</button>
        <span>${index + 1} / ${events.length}</span>
        <button type="button" data-mc-journey-step="1" ${index >= events.length - 1 ? "disabled" : ""} aria-label="下一条事件">›</button>
      </div>
    </div>
  </div>`;
}

export function renderMailCenterJourneyDetail() {
  const detail = qs<HTMLElement>("#mcJourneyDetail");
  if (!detail) return;
  if (mailCenterState.journeyLoading) {
    detail.innerHTML = `<div class="mc-detail-empty">正在汇总交互记录…</div>`;
    return;
  }
  const journey = mailCenterState.journey;
  if (!journey) {
    detail.innerHTML = `<div class="mc-detail-empty">选择左侧客户<br><span style="color:#9aa9bb;font-size:11px">旅程会合并发信、来信、打开/点击、跟进与待办</span></div>`;
    return;
  }
  const events = mcJourneySortedEvents(journey);
  const source = journey.source || "entity";
  // person = 和这个发信人的全部往来；thread = 这封邮件所在线程（起源 → 最新）
  const mailOrigin = source === "person" || source === "thread";
  const threadView = source === "thread";
  const anchorEvent = mailOrigin
    ? events.find((event) => event.id === journey.anchorEventId)
      || events.find((event) => event.mailId === journey.anchorMailId)
      || null
    : null;
  // 邮件进来的旅程：抬头的主体是「这个人」，邮件只作为入口说明
  const personSide = journey.anchorDirection === "outbound" ? "收件人" : "发信人";
  const personName = mailOrigin
    ? (journey.counterpartName
      || (journey.matched ? journey.company : "")
      || journey.counterpart
      || journey.email
      || `这位${personSide}`)
    : "";
  const personAddress = mailOrigin ? (journey.counterpart || journey.email || "") : "";
  const companyChip = mailOrigin && journey.matched && journey.company && journey.company !== personName
    ? journey.company
    : "";
  const matchState = journey.matched
    ? `${journey.matchSource === "email" ? "按发信邮箱匹配到客户" : "已归属客户"}${journey.company ? ` · ${escapeHtml(journey.company)}` : ""}`
    : `未建档 · 按${personSide}地址归集`;
  const threadOrigin = journey.thread?.origin || null;
  const threadEnd = journey.thread?.end || null;
  const threadEndpoint = (label: string, endpoint: MailCenterJourneyEndpoint | null) => endpoint
    ? `<span class="mc-thread-endpoint">
        <i>${label}</i>
        <b>${escapeHtml(mcDateTime(endpoint.at))}</b>
        <span>${endpoint.direction === "inbound" ? "客户来信" : "我们发出"} · ${escapeHtml(mcPlainText(endpoint.from) || "—")}</span>
      </span>`
    : `<span class="mc-thread-endpoint is-empty"><i>${label}</i><b>—</b><span>没有同步到</span></span>`;
  if (!events.length) {
    detail.innerHTML = threadView
      ? mcEmpty("这条线程只有这一封", "没找到更早的父信或后续回复；同一个人其他线程可以看「发信人全部往来」")
      : mailOrigin
        ? mcEmpty(`还没看到与这位${personSide}的往来`, "这封信可能是唯一一封，或同步范围还没覆盖到更早的邮件")
        : mcEmpty("还没有可展示的交互", "这个客户在 CRM 里既没有发信记录，也没有同步到邮件");
    return;
  }
  if (!events.some((event) => event.id === mailCenterState.journeyEventId)) {
    // 默认落在最近一条：打开就能看到「现在谈到哪了」
    mailCenterState.journeyEventId = events[events.length - 1].id;
  }
  const buckets = mcJourneyBuckets(events);
  const orderOf = new Map(events.map((event, index) => [event.id, index] as const));
  const stack = Math.min(MC_JOURNEY_STACK_LIMIT, Math.max(1, ...buckets.map((bucket) => Math.max(bucket.up.length, bucket.down.length))));
  const step = Math.ceil(buckets.length / 6);
  const columns = buckets.map((bucket, index) => {
    const showDate = index === 0 || index === buckets.length - 1 || index % step === 0;
    return mcJourneyColumnHtml(bucket, orderOf, showDate);
  }).join("");
  detail.innerHTML = `
    <div class="mc-detail-head mc-journey-head">
      ${threadView ? `<div class="mc-journey-origin is-thread">
        <span class="mc-origin-tag">${mcIcon("route")}线程全貌</span>
        <span class="mc-thread-range">
          ${threadEndpoint("起源", threadOrigin)}
          <span class="mc-thread-arrow" aria-hidden="true">→</span>
          ${threadEndpoint("最新", threadEnd)}
          <span class="mc-thread-count">共 ${journey.thread?.count || events.length} 封</span>
        </span>
        <span class="mc-grow"></span>
        ${journey.matched && journey.entityType && journey.entityId
          ? `<button class="mc-origin-link" type="button" data-mc-journey-entity="${escapeHtml(journey.entityType + ":" + journey.entityId)}">按客户查看</button>`
          : ""}
        <button class="mc-origin-link" type="button" data-mc-journey-person="${escapeHtml(journey.anchorMailId || "")}">看${personSide}全部往来</button>
        <button class="mc-origin-link" type="button" data-mc-journey-mail-back>回到这封邮件</button>
      </div>` : mailOrigin ? `<div class="mc-journey-origin">
        <span class="mc-origin-tag">${mcIcon("mail")}从这封信进来</span>
        <span class="mc-origin-text">
          <b>${escapeHtml(journey.anchorSubject || anchorEvent?.subject || "（无主题）")}</b>
          <span>${escapeHtml(journey.anchorAt ? mcDateTime(journey.anchorAt) : anchorEvent ? mcDateTime(anchorEvent.at) : "")}</span>
        </span>
        <span class="mc-origin-state ${journey.matched ? "is-matched" : ""}">${matchState}</span>
        <span class="mc-grow"></span>
        ${journey.matched && journey.entityType && journey.entityId
          ? `<button class="mc-origin-link" type="button" data-mc-journey-entity="${escapeHtml(journey.entityType + ":" + journey.entityId)}">按客户查看</button>`
          : ""}
        <button class="mc-origin-link" type="button" data-mc-journey-thread="${escapeHtml(journey.anchorMailId || "")}">看这封邮件的线程</button>
        <button class="mc-origin-link" type="button" data-mc-journey-mail-back>回到这封邮件</button>
      </div>` : ""}
      <div class="mc-journey-title">
        ${mcAvatar(mailOrigin ? personName : journey.company || journey.email || "?", mailOrigin ? (personAddress || personName) : (journey.email || journey.company || ""))}
        <div class="mc-journey-title-text">
          ${threadView ? `
            <b class="mc-journey-subject">${escapeHtml(threadOrigin?.subject || journey.anchorSubject || "（无主题）")}</b>
            ${personAddress && personAddress !== personName ? `<span class="mc-mailbox-chip">${escapeHtml(personAddress)}</span>` : ""}
            ${companyChip ? `<span class="mc-mailbox-chip is-company">${escapeHtml(companyChip)}</span>` : ""}
            <span class="mc-journey-span">${journey.thread?.count || events.length} 封邮件 · ${journey.stats.days ? `跨度 ${journey.stats.days} 天` : "同一天"} · ${matchState}</span>` : mailOrigin ? `
            <b>${escapeHtml(personName)}</b>
            ${personAddress && personAddress !== personName ? `<span class="mc-mailbox-chip">${escapeHtml(personAddress)}</span>` : ""}
            ${companyChip ? `<span class="mc-mailbox-chip is-company">${escapeHtml(companyChip)}</span>` : ""}
            <span class="mc-journey-span">与这位${personSide}的全部往来 · ${journey.stats.days ? `跨度 ${journey.stats.days} 天` : "同一天"} · ${events.length} 个节点</span>` : `
            <b>${escapeHtml(journey.company || "（未命名）")}</b>
            ${journey.email ? `<span class="mc-mailbox-chip">${escapeHtml(journey.email)}</span>` : ""}
            <span class="mc-journey-span">${journey.stats.days ? `跨度 ${journey.stats.days} 天` : "同一天"} · ${events.length} 个节点</span>`}
        </div>
      </div>
      <div class="mc-journey-stats">
        <div class="mc-jstat"><b>${journey.stats.total}</b><span>交互事件</span></div>
        <div class="mc-jstat is-brand"><b>${journey.stats.outbound}</b><span>我们发出</span></div>
        <div class="mc-jstat is-teal"><b>${journey.stats.inbound}</b><span>客户回应</span></div>
        <div class="mc-jstat"><b>${journey.stats.outbound ? `${journey.stats.replyRate}%` : "—"}</b><span>回复率</span></div>
        <div class="mc-jstat ${journey.stats.bounces ? "is-rose" : ""}"><b>${journey.stats.bounces}</b><span>退信</span></div>
      </div>
    </div>
    <div class="mc-flow">
      <div class="mc-flow-tools">
        <div class="mc-journey-legend">
          <span class="is-out"><i></i>我们发出</span>
          <span class="is-in"><i></i>客户来信</span>
          <span class="is-soft"><i></i>跟进/系统</span>
          <span class="is-rose"><i></i>退信</span>
        </div>
        <button class="mc-journey-replay" type="button" data-mc-journey-replay>${mcIcon("sync")}重播</button>
      </div>
      <div class="mc-flow-scroll" data-mc-flow-scroll>
        <div class="mc-flow-canvas" data-mc-flow-canvas style="--mc-stack:${stack}">
          <span class="mc-flow-axis" aria-hidden="true"></span>
          ${columns}
        </div>
      </div>
    </div>
    <div id="mcJourneyFocus">${mcJourneyFocusHtml(journey)}</div>`;
  // 客户可能聊了两个月，默认停在最近的一列，而不是让人自己拖到最右边
  const scroller = qs<HTMLElement>("[data-mc-flow-scroll]");
  if (scroller && scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft = scroller.scrollWidth;
  // 从某封信进来时，锚点可能在一个月前：默认停在最右就等于没锚定，得把这封信带到眼前。
  // ⚠️ 只挪横向滚动，不用 scrollIntoView —— 后者会连带滚外层页面，一进来页头就没了。
  if (mailOrigin && mailCenterState.journeyEventId && scroller) {
    const anchorNode = Array.from(document.querySelectorAll<HTMLElement>("[data-mc-journey-event]"))
      .find((node) => node.dataset.mcJourneyEvent === mailCenterState.journeyEventId);
    if (anchorNode) {
      const box = scroller.getBoundingClientRect();
      const target = anchorNode.getBoundingClientRect();
      scroller.scrollLeft += (target.left + target.width / 2) - (box.left + box.width / 2);
    }
  }
}

export function selectMailCenterJourneyEvent(id: string) {
  const journey = mailCenterState.journey;
  if (!journey || !id) return;
  mailCenterState.journeyEventId = id;
  const focus = qs<HTMLElement>("#mcJourneyFocus");
  if (focus) focus.innerHTML = mcJourneyFocusHtml(journey);
  const nodes = document.querySelectorAll<HTMLElement>("[data-mc-journey-event]");
  nodes.forEach((node) => {
    const active = node.dataset.mcJourneyEvent === id;
    node.classList.toggle("is-active", active);
    node.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll<HTMLElement>(".mc-flow-col.is-current").forEach((col) => col.classList.remove("is-current"));
  const activeNode = document.querySelector<HTMLElement>(`[data-mc-journey-event="${id.replace(/"/g, '\\"')}"]`);
  activeNode?.closest<HTMLElement>(".mc-flow-col")?.classList.add("is-current");
}

export function stepMailCenterJourney(delta: number) {
  const journey = mailCenterState.journey;
  if (!journey || !delta) return;
  const events = mcJourneySortedEvents(journey);
  const current = events.findIndex((event) => event.id === mailCenterState.journeyEventId);
  const next = Math.min(events.length - 1, Math.max(0, (current < 0 ? events.length - 1 : current) + delta));
  const target = events[next];
  if (!target || target.id === mailCenterState.journeyEventId) return;
  selectMailCenterJourneyEvent(target.id);
  const node = document.querySelector<HTMLElement>(`[data-mc-journey-event="${target.id.replace(/"/g, '\\"')}"]`);
  node?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
}

export function replayMailCenterJourney() {
  const canvas = qs<HTMLElement>("[data-mc-flow-canvas]");
  if (!canvas) return;
  canvas.classList.remove("is-playing");
  void canvas.offsetWidth;
  canvas.classList.add("is-playing");
  window.setTimeout(() => canvas.classList.remove("is-playing"), 2600);
}

let mcNodeTipEl: HTMLElement | null = null;

let mcNodeTipAnchor: HTMLElement | null = null;

let mcNodeTipId = "";

let mcNodeTipTimer = 0;

let mcNodeTipBound = false;

function mcJourneyEventOf(id: string) {
  return mailCenterState.journey?.events.find((event) => event.id === id) || null;
}

function mcNodeTipHtml(event: MailCenterJourneyEvent) {
  const tone = mcJourneyTone(event);
  const preview = String(event.preview || "").trim();
  const mailId = String(event.mailId || "");
  const lines = preview ? preview.split("\n").slice(0, 12).join("\n") : "";
  return `<div class="mc-tip-head">
      <span class="mc-tip-dot ${tone.cls}">${tone.glyph}</span>
      <div class="mc-tip-title">
        <b>${escapeHtml(event.title)}</b>
        <span>${escapeHtml(mcJourneyKindLabel(event))} · ${escapeHtml(mcDateTime(event.at))}</span>
      </div>
    </div>
    ${event.subject ? `<div class="mc-tip-subject">${escapeHtml(event.subject)}</div>` : ""}
    ${lines
      ? `<pre class="mc-tip-body">${escapeHtml(lines)}</pre>`
      : `<div class="mc-tip-body is-empty">${escapeHtml(event.detail || "这条事件没有邮件正文")}</div>`}
    ${mailId
      ? `<button class="mc-tip-go" type="button" data-mc-tip-locate="${escapeHtml(event.id)}">在邮件列表中打开 <span aria-hidden="true">→</span></button>`
      : `<div class="mc-tip-none">这条没有邮件原文${event.channel === "email" ? "" : "（跟进记录 / 系统事件）"}</div>`}`;
}

function ensureMcNodeTip() {
  if (mcNodeTipEl) return mcNodeTipEl;
  const tip = document.createElement("div");
  tip.className = "mc-node-tip";
  tip.hidden = true;
  // 鼠标从节点移到浮卡上时要留着（不然去点「打开」的途中就消失了）
  tip.addEventListener("mouseenter", () => window.clearTimeout(mcNodeTipTimer));
  tip.addEventListener("mouseleave", () => hideMcNodeTip());
  tip.onclick = (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-mc-tip-locate]");
    if (!button) return;
    const id = button.dataset.mcTipLocate || "";
    hideMcNodeTip(0);
    void locateMailCenterJourneyEvent(id);
  };
  document.body.appendChild(tip);
  mcNodeTipEl = tip;
  return tip;
}

function placeMcNodeTip(node: HTMLElement) {
  const tip = mcNodeTipEl;
  if (!tip) return;
  const rect = node.getBoundingClientRect();
  const width = Math.min(360, Math.max(220, window.innerWidth - 24));
  tip.style.width = `${width}px`;
  const height = tip.offsetHeight || 180;
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
  // 优先往上弹（节点在图里，上方空间更富裕）；贴着顶边时改弹到下方
  const above = rect.top - height - 14;
  const top = above >= 8 ? above : Math.min(rect.bottom + 14, Math.max(8, window.innerHeight - height - 12));
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

export function showMcNodeTip(node: HTMLElement, id: string) {
  const event = mcJourneyEventOf(id);
  if (!event) return;
  window.clearTimeout(mcNodeTipTimer);
  const tip = ensureMcNodeTip();
  if (mcNodeTipId !== id) {
    mcNodeTipId = id;
    tip.innerHTML = mcNodeTipHtml(event);
  }
  mcNodeTipAnchor = node;
  tip.hidden = false;
  placeMcNodeTip(node);
}

export function hideMcNodeTip(delay = 150) {
  window.clearTimeout(mcNodeTipTimer);
  mcNodeTipTimer = window.setTimeout(() => {
    if (mcNodeTipEl) mcNodeTipEl.hidden = true;
    mcNodeTipId = "";
    mcNodeTipAnchor = null;
  }, delay);
}

export function bindMcNodeTipGlobal() {
  if (mcNodeTipBound) return;
  mcNodeTipBound = true;
  document.addEventListener("scroll", () => {
    if (!mcNodeTipEl || mcNodeTipEl.hidden) return;
    const anchor = mcNodeTipAnchor;
    if (!anchor || !anchor.isConnected) { hideMcNodeTip(0); return; }
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
      hideMcNodeTip(0);
      return;
    }
    placeMcNodeTip(anchor);
  }, true);
  window.addEventListener("resize", () => {
    if (mcNodeTipEl && !mcNodeTipEl.hidden && mcNodeTipAnchor?.isConnected) placeMcNodeTip(mcNodeTipAnchor);
    else hideMcNodeTip(0);
  });
}

export async function toggleMailCenterJourneyBody(eventId: string, button: HTMLElement) {
  const box = button.closest<HTMLElement>("[data-mc-focus-body]");
  const text = box?.querySelector<HTMLElement>("[data-mc-focus-text]");
  if (!box || !text) return;
  const open = box.classList.toggle("is-open");
  button.textContent = open ? "收起" : "展开正文";
  if (!open || box.dataset.fullLoaded === "1") return;
  const event = mcJourneyEventOf(eventId);
  if (!event?.mailId || !String(event.preview || "").endsWith("…")) return;
  box.dataset.fullLoaded = "1";
  try {
    const result = await api<{ message: MailCenterMessage }>(`/api/mail-center/messages/${encodeURIComponent(event.mailId)}`);
    const body = String(result.message?.bodyText || "").trim().replace(/\n{3,}/g, "\n\n");
    // 正文可能比卡片高得多，给个上限：这里要看的是「信里说了什么」，不是归档原件
    if (body) text.textContent = body.length > 4000 ? `${body.slice(0, 4000)}…` : body;
  } catch {
    /* 取不到就保持摘要，别把卡片变成一个红叉 */
  }
}

export async function locateMailCenterJourneyEvent(eventId: string) {
  const event = mcJourneyEventOf(eventId);
  if (!event) return;
  const mailId = String(event.mailId || "");
  if (!mailId) {
    toast("这条没有邮件原文（跟进记录 / 待办 / 打开点击），定位不了邮件列表", "warn");
    return;
  }
  mailCenterState.tab = "inbox";
  mailCenterState.folder = event.direction === "inbound" ? "inbox" : "sent";
  mailCenterState.direction = "";
  mailCenterState.keyword = "";
  mailCenterState.activeMessageId = "";
  mailCenterState.activeMessage = null;
  mailCenterState.locatedMessageId = mailId;
  renderMailCenterPage();
  renderMailSectionNav();
  await loadMailCenterMessages({ silent: true, focusId: mailId });
  await openMailCenterMessage(mailId);
  focusLocatedMessageRow(mailId);
}

function focusLocatedMessageRow(id: string) {
  const row = document.querySelector<HTMLElement>(`.mc-msg[data-mc-message="${CSS.escape(id)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: "center", inline: "nearest" });
  row.classList.remove("is-located");
  void row.offsetWidth;
  row.classList.add("is-located");
  window.setTimeout(() => row.classList.remove("is-located"), 2400);
  mailCenterState.locatedMessageId = "";
}

export async function loadMailCenterMessageJourney(messageId: string, scope: "person" | "thread" = "person") {
  if (!messageId) return;
  // 两个视角各自缓存键：切回「发信人」时不会被线程请求的返回盖掉
  const key = `${scope}:${messageId}`;
  mailCenterState.tab = "journey";
  mailCenterState.journeyMenuOpen = false;
  mailCenterState.journeyKey = key;
  mailCenterState.journeyLoading = true;
  mailCenterState.journey = null;
  mailCenterState.journeyEventId = "";
  mailCenterState.lookupKeyword = "";
  renderMailCenterPage();
  renderMailSectionNav();
  renderMailCenterJourneyList();
  renderMailCenterJourneyDetail();
  // 左侧客户名单顺手补一次：旅程页签的骨架是「左选主体、右看时间线」
  void loadMailCenterLookup({ silent: true });
  try {
    const result = await api<MailCenterJourney>(
      `/api/mail-center/journey/message/${encodeURIComponent(messageId)}?scope=${scope}`
    );
    if (mailCenterState.journeyKey !== key) return;
    mailCenterState.journey = result;
    mailCenterState.journeyEventId = result.anchorEventId
      || result.events.find((event) => event.mailId === messageId)?.id
      || "";
    refreshMailCenterJourneyHint();
  } catch (error) {
    toast(error instanceof Error ? error.message : "旅程加载失败", "error");
  } finally {
    if (mailCenterState.journeyKey === key) {
      mailCenterState.journeyLoading = false;
      renderMailCenterJourneyDetail();
      scrollMailCenterJourneyIntoView();
    }
  }
}

function scrollMailCenterJourneyIntoView() {
  const panel = qs<HTMLElement>("#mcJourneyDetail");
  if (!panel || !panel.isConnected) return;
  const rect = panel.getBoundingClientRect();
  if (rect.top >= 0 && rect.top < window.innerHeight * 0.55) return;
  const scroller = document.querySelector<HTMLElement>(".main");
  if (scroller && scroller.contains(panel)) {
    const offset = rect.top - scroller.getBoundingClientRect().top + scroller.scrollTop - 12;
    scroller.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
    return;
  }
  window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - 12), behavior: "smooth" });
}

export function backToJourneySourceMail() {
  const journey = mailCenterState.journey;
  const anchorId = journey?.anchorEventId
    || journey?.events.find((event) => event.mailId === journey?.anchorMailId)?.id
    || "";
  if (anchorId) {
    void locateMailCenterJourneyEvent(anchorId);
    return;
  }
  const mailId = journey?.anchorMailId || "";
  if (!mailId) return;
  mailCenterState.tab = "inbox";
  mailCenterState.folder = "inbox";
  mailCenterState.direction = "";
  mailCenterState.keyword = "";
  mailCenterState.locatedMessageId = mailId;
  renderMailCenterPage();
  renderMailSectionNav();
  void loadMailCenterMessages({ silent: true, focusId: mailId }).then(() => openMailCenterMessage(mailId));
}
