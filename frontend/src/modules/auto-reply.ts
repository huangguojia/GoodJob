/**
 * 自动回复 Bot 界面。
 *
 * 只做三件事：把规则讲清楚、把「等回复的客户」摊开、把每条回复为什么发/为什么没发写明白。
 * 所有判断都在后端（auto-reply-service.ts），这里不重复算一遍，避免界面和后端各说各话。
 */
import { escapeHtml, qs, qsa } from "./shared.js";
import { api, toast } from "./ui.js";

interface Settings {
  enabled: boolean;
  mode: "draft" | "auto";
  delaySeconds: number;
  activeHoursStart: number;
  activeHoursEnd: number;
  timezone: string;
  dailyLimit: number;
  minIntervalMinutes: number;
  escalateKeywords: string[];
  escalatePrice: boolean;
  maxChars: number;
  signature: string;
  model: string;
  styleGuard: boolean;
  minStyleScore: number;
  alertAfterMinutes?: number;
}

interface Entry {
  id: string;
  customerId: string;
  customerName: string;
  inboundText: string;
  replyText: string;
  status: "sent" | "draft" | "skipped" | "stopped" | "failed";
  reason: string;
  model: string;
  confidence: number;
  latencyMs: number;
  styleScore?: number;
  styleIssues?: string[];
  styleIntents?: string[];
  /** 结构化意图（spec / price / complaint …） */
  intents?: string[];
  /** 事实红线命中项：error 级已停发，warn 级落草稿 */
  factIssues?: string[];
  /** 首版被打回重写过（一次通过率就看它） */
  styleRewritten?: boolean;
  /** 这次引用的库内资料（标题 + 来源库） */
  kbUsed?: Array<{ title: string; kbName: string; score: number }>;
  at: string;
}

interface Pending {
  customerId: string;
  customerName: string;
  country: string;
  inboundText: string;
  inboundAt: string;
  waitSeconds: number;
  ageSeconds?: number;
}

interface KbMatch {
  title: string;
  snippet: string;
  score: number;
  kind: string;
  kbName: string;
  matched: string[];
}

interface KbCoverage {
  level: "good" | "thin" | "none";
  signals: string[];
  covered: string[];
  missing: string[];
  unmatchedModels?: string[];
  note: string;
}

interface KbResult {
  customerId: string;
  customerName: string;
  inboundText: string;
  matches: KbMatch[];
  coverage: KbCoverage | null;
  librarySize: number;
  message?: string;
}

interface GapItem {
  signal: string;
  kind: "model" | "topic";
  count: number;
  customerName: string;
  sample: string;
}

interface GapReport {
  items: GapItem[];
  scanned: number;
  windowDays: number;
  librarySize: number;
  note: string;
}

interface Alert {
  id: string;
  kind: "channel" | "model" | "pending" | "stopped" | "draft";
  level: "error" | "warn";
  title: string;
  detail: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt?: string;
}

interface Metrics {
  days: number;
  sampleSize: number;
  passRate: number | null;
  avgStyleScore: number | null;
  autoSendRate: number | null;
  handoffRate: number | null;
  p95LatencyMs: number | null;
  kbCoverage: number | null;
  factBlocks: number;
  generated: number;
}

interface State {
  settings: Settings;
  intelligence: { ready: boolean; detail: string; coolingDownMs: number };
  channel: { ready: boolean; detail: string };
  stats: { todaySent: number; todayDraft: number; todaySkipped: number; todayStopped: number; pendingCustomers: number };
  entries: Entry[];
  pending: Pending[];
  style?: { version: string; techniques: number; outbound: number; handwritten: number; medianChars: number };
  alerts?: Alert[];
  metrics?: Metrics;
}

let state: State | null = null;
let busy = false;
let inited = false;
/** 知识库推荐当前看的是哪个客户（刷新后保持选择，不跳回去） */
let kbCustomerId = "";
let kbResult: KbResult | null = null;

const KIND_TEXT: Record<string, string> = {
  qa: "问答",
  snippet: "原文片段",
  policy: "商务口径",
  asset: "知识资产"
};

const COVERAGE_CLASS: Record<KbCoverage["level"], string> = {
  good: "is-good",
  thin: "is-thin",
  none: "is-none"
};

const STATUS_TEXT: Record<Entry["status"], string> = {
  sent: "已自动发出",
  draft: "待人工确认",
  skipped: "转人工 / 未回",
  stopped: "智能不可用·已停",
  failed: "发送失败"
};

// 时间一律用服务端算好的 ageSeconds：消息时间由数据库写入，
// 与本机浏览器时区存在 8 小时偏差，前端用 Date.now() 减 inboundAt 会显示成「8 小时前」。
function secondsAgo(seconds: number | undefined, iso: string): string {
  if (typeof seconds === "number" && Number.isFinite(seconds)) return humanize(seconds);
  const ms = Date.now() - Date.parse(iso || "");
  if (!Number.isFinite(ms) || ms < 0) return "";
  return humanize(ms / 1000);
}

function humanize(rawSeconds: number): string {
  const min = Math.round(rawSeconds / 60);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fillHourSelects(settings: Settings) {
  for (const id of ["#arStart", "#arEnd"]) {
    const select = qs<HTMLSelectElement>(id);
    if (!select) continue;
    const current = id === "#arStart" ? settings.activeHoursStart : settings.activeHoursEnd;
    select.innerHTML = Array.from({ length: 24 }, (_, hour) => `<option value="${hour}"${hour === current ? " selected" : ""}>${String(hour).padStart(2, "0")}:00</option>`).join("");
  }
}

function renderHeader(settings: Settings) {
  const toggle = qs<HTMLInputElement>("#arEnabled");
  if (toggle) toggle.checked = settings.enabled;
  const text = qs<HTMLElement>("#arEnabledText");
  if (text) text.textContent = settings.enabled ? "已开启" : "未开启";
  qsa<HTMLElement>("[data-ar-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.arMode === settings.mode);
  });
}

function renderChips(data: State) {
  const intel = qs<HTMLElement>("#arChipIntel");
  if (intel) {
    intel.className = `ar-chip ${data.intelligence.ready ? "is-ok" : "is-bad"}`;
    const span = intel.querySelector("span");
    if (span) span.textContent = `模型：${data.intelligence.detail}`;
  }
  const channel = qs<HTMLElement>("#arChipChannel");
  if (channel) {
    channel.className = `ar-chip ${data.channel.ready ? "is-ok" : "is-warn"}`;
    const span = channel.querySelector("span");
    if (span) span.textContent = `通道：${data.channel.detail}`;
  }
  const style = qs<HTMLElement>("#arChipStyle");
  if (style && data.style) {
    style.className = "ar-chip is-ok";
    const span = style.querySelector("span");
    if (span) span.textContent = `风格：kevinsale v${data.style.version} · ${data.style.techniques} 条技巧 · ${data.style.outbound} 条语料`;
  }
  const stats = qs<HTMLElement>("#arChipStats");
  if (stats) {
    const s = data.stats;
    stats.className = "ar-chip";
    const span = stats.querySelector("span");
    if (span) span.textContent = `今日：已回 ${s.todaySent} · 待批 ${s.todayDraft} · 转人工 ${s.todaySkipped} · 停机 ${s.todayStopped}`;
  }
}

/** 告警：通道断 / 停发 / 客户等太久 / 草稿没人批。页面打开就能看见，不靠人猜。 */
function renderAlerts(alerts: Alert[] = []) {
  const box = qs<HTMLElement>("#arAlerts");
  if (!box) return;
  const open = alerts.filter((alert) => !alert.resolvedAt);
  if (!open.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  box.innerHTML = open
    .map((alert) => {
      const minutes = Math.max(0, Math.round((Date.now() - Date.parse(alert.firstSeenAt || "")) / 60000));
      const since = Number.isFinite(minutes) && minutes > 0 ? `已持续 ${minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时`}` : "刚刚出现";
      return `<div class="ar-alert${alert.level === "warn" ? " is-warn" : ""}">
        <i></i>
        <div><b>${escapeHtml(alert.title)}</b>${alert.detail ? `<span> · ${escapeHtml(alert.detail)}</span>` : ""}<br><span>${since} · 处理后自动恢复</span></div>
      </div>`;
    })
    .join("");
}

/** 七个指标：一次通过率、风格均分、自动发送、转人率、P95、引用覆盖、事实拦截 */
function renderMetrics(metrics?: Metrics) {
  const box = qs<HTMLElement>("#arMetrics");
  if (!box) return;
  if (!metrics) {
    box.innerHTML = "";
    return;
  }
  const pct = (value: number | null, digits = 0) => (typeof value === "number" ? `${(value * 100).toFixed(digits)}%` : "—");
  const tone = (value: number | null, good: number, bad: number, invert = false) => {
    if (typeof value !== "number") return "";
    if (invert) return value <= good ? "is-good" : value >= bad ? "is-bad" : "";
    return value >= good ? "is-good" : value <= bad ? "is-bad" : "";
  };
  const cards = [
    { label: "一次通过率", value: pct(metrics.passRate), cls: tone(metrics.passRate, 0.8, 0.6) },
    { label: "风格均分", value: typeof metrics.avgStyleScore === "number" ? metrics.avgStyleScore.toFixed(1) : "—", cls: tone(metrics.avgStyleScore, 95, 85) },
    { label: "自动发送占比", value: pct(metrics.autoSendRate), cls: tone(metrics.autoSendRate, 0.6, 0.3) },
    { label: "转人率", value: pct(metrics.handoffRate), cls: tone(metrics.handoffRate, 0.35, 0.6, true) },
    {
      label: "P95 出稿",
      value: typeof metrics.p95LatencyMs === "number" ? `${(metrics.p95LatencyMs / 1000).toFixed(1)}s` : "—",
      cls: tone(metrics.p95LatencyMs, 60000, 120000, true)
    },
    { label: "引用覆盖率", value: pct(metrics.kbCoverage), cls: tone(metrics.kbCoverage, 0.7, 0.4) },
    { label: "事实拦截", value: String(metrics.factBlocks), cls: metrics.factBlocks > 3 ? "is-bad" : "" }
  ];
  box.innerHTML = cards
    .map((card) => `<div class="ar-metric ${card.cls}" title="最近 ${metrics.days} 天 · 样本 ${metrics.sampleSize} 条"><b>${card.value}</b><span>${card.label}</span></div>`)
    .join("");
}

function renderSettings(settings: Settings) {
  const set = (id: string, value: string) => {
    const el = qs<HTMLInputElement | HTMLTextAreaElement>(id);
    if (el) el.value = value;
  };
  set("#arDelay", String(settings.delaySeconds));
  set("#arInterval", String(settings.minIntervalMinutes));
  set("#arLimit", String(settings.dailyLimit));
  set("#arMaxChars", String(settings.maxChars));
  set("#arStyleMin", String(settings.minStyleScore));
  set("#arAlertAfter", String(settings.alertAfterMinutes ?? 5));
  set("#arSignature", settings.signature);
  set("#arKeywords", settings.escalateKeywords.join(", "));
  set("#arModel", settings.model);
  const price = qs<HTMLInputElement>("#arEscalatePrice");
  if (price) price.checked = settings.escalatePrice;
  fillHourSelects(settings);
}

function renderPending(pending: Pending[]) {
  const list = qs<HTMLElement>("#arPendingList");
  const count = qs<HTMLElement>("#arPendingCount");
  if (count) count.textContent = String(pending.length);
  if (!list) return;
  if (!pending.length) {
    list.innerHTML = '<li class="ar-empty">没有等回复的客户。客户来消息后会自动出现在这里。</li>';
    return;
  }
  list.innerHTML = pending
    .map((item) => {
      const wait = item.waitSeconds > 0 ? `再等 ${item.waitSeconds} 秒进入自动回复` : "已到回复窗口";
      return `<li class="ar-item" data-customer="${escapeHtml(item.customerId)}">
        <div class="ar-item-head"><button type="button" class="ar-name-link" data-ar-chat="${escapeHtml(item.customerId)}" data-ar-name="${escapeHtml(item.customerName)}" title="打开这个客户的 WhatsApp 会话">${escapeHtml(item.customerName)}</button><span class="ar-tag">${escapeHtml(item.country || "—")}</span><time>${escapeHtml(secondsAgo(item.ageSeconds, item.inboundAt))}</time></div>
        <p class="ar-quote"><b>客户：</b>${escapeHtml(item.inboundText || "（附件）")}</p>
        <p class="ar-quote">${escapeHtml(wait)}</p>
        <div class="ar-item-actions">
          <button type="button" class="ar-ghost" data-ar-chat="${escapeHtml(item.customerId)}" data-ar-name="${escapeHtml(item.customerName)}">打开聊天</button>
          <button type="button" class="ar-ghost" data-ar-try="${escapeHtml(item.customerId)}">试生成一条（不发送）</button>
          <button type="button" class="ar-ghost" data-ar-kb="${escapeHtml(item.customerId)}">看推荐资料</button>
        </div>
      </li>`;
    })
    .join("");
}

function renderEntries(entries: Entry[]) {
  const list = qs<HTMLElement>("#arLogList");
  if (!list) return;
  if (!entries.length) {
    list.innerHTML = '<li class="ar-empty">还没有记录。开启后，每条自动回复（或为什么没回）都会记在这里。</li>';
    return;
  }
  list.innerHTML = entries
    .map((entry) => {
      const bad = entry.status === "stopped" || entry.status === "failed";
      const reason = entry.reason
        ? `<p class="ar-note${bad ? " is-bad" : ""}">${escapeHtml(entry.reason)}</p>`
        : "";
      const styleTag = typeof entry.styleScore === "number"
        ? `<span class="ar-tag ${entry.styleScore >= 75 ? "" : "is-warn"}" title="${escapeHtml((entry.styleIssues || []).join("；"))}">风格 ${entry.styleScore}</span>`
        : "";
      const factTag = entry.factIssues?.length
        ? `<span class="ar-tag ${entry.status === "stopped" ? "stopped" : "is-warn"}" title="${escapeHtml(entry.factIssues.join("；"))}">事实 ${entry.factIssues.length}</span>`
        : "";
      const intentTag = entry.intents?.length
        ? `<span class="ar-tag" title="本轮意图">${escapeHtml(entry.intents.slice(0, 2).join(" / "))}</span>`
        : "";
      const bubbles = entry.replyText ? entry.replyText.split(/\n+/).filter(Boolean) : [];
      const chatAction = entry.customerId
        ? `<button type="button" class="ar-ghost" data-ar-chat="${escapeHtml(entry.customerId)}" data-ar-name="${escapeHtml(entry.customerName)}">打开聊天</button>`
        : "";
      const nameMarkup = entry.customerId
        ? `<button type="button" class="ar-name-link" data-ar-chat="${escapeHtml(entry.customerId)}" data-ar-name="${escapeHtml(entry.customerName)}" title="打开这个客户的 WhatsApp 会话">${escapeHtml(entry.customerName)}</button>`
        : `<b>${escapeHtml(entry.customerName)}</b>`;
      const actions =
        entry.status === "draft"
          ? `<div class="ar-item-actions">
               <button type="button" class="ar-primary" data-ar-send="${escapeHtml(entry.id)}">发送这条</button>
               <button type="button" class="ar-ghost" data-ar-dismiss="${escapeHtml(entry.id)}">放弃</button>
               ${chatAction}
             </div>`
          : chatAction ? `<div class="ar-item-actions">${chatAction}</div>` : "";
      return `<li class="ar-item" data-entry="${escapeHtml(entry.id)}">
        <div class="ar-item-head">
          ${nameMarkup}
          <span class="ar-tag ${entry.status}">${STATUS_TEXT[entry.status]}</span>
          ${entry.model ? `<span class="ar-tag">${escapeHtml(entry.model)}</span>` : ""}
          ${styleTag}
          ${factTag}
          ${intentTag}
          ${entry.kbUsed?.length ? `<span class="ar-tag" title="${escapeHtml(entry.kbUsed.map((k) => `${k.title}${k.kbName ? ` · ${k.kbName}` : ""}`).join("；"))}">引用 ${entry.kbUsed.length} 条</span>` : ""}
          <time>${escapeHtml(clock(entry.at))}</time>
        </div>
        <p class="ar-quote"><b>客户：</b>${escapeHtml(entry.inboundText || "（附件）")}</p>
        ${bubbles.length > 1
          ? `<div class="ar-bubbles">${bubbles.map((b) => `<p class="ar-reply">${escapeHtml(b)}</p>`).join("")}</div>`
          : entry.replyText ? `<p class="ar-reply">${escapeHtml(entry.replyText)}</p>` : ""}
        ${reason}
        ${actions}
      </li>`;
    })
    .join("");
}

/** 知识库推荐列：一条资料一张卡，写清「命中什么」「来自哪个库」。 */
function renderKnowledge(result: KbResult | null) {
  kbResult = result;
  const list = qs<HTMLElement>("#arKbList");
  const count = qs<HTMLElement>("#arKbCount");
  const inbound = qs<HTMLElement>("#arKbInbound");
  const coverage = qs<HTMLElement>("#arKbCoverage");
  if (!list) return;

  if (!result || !result.customerId) {
    if (count) count.textContent = "0";
    if (inbound) inbound.textContent = result?.message || "现在没有等回复的客户。";
    if (coverage) {
      coverage.className = "ar-cover";
      coverage.textContent = "";
    }
    list.innerHTML = '<li class="ar-empty">有客户来信后，这里会列出该引用的库内资料。</li>';
    return;
  }

  if (count) count.textContent = String(result.matches.length);
  if (inbound) inbound.textContent = `${result.customerName}：${result.inboundText || "（附件）"}`;
  if (coverage) {
    coverage.className = `ar-cover ${result.coverage ? COVERAGE_CLASS[result.coverage.level] : ""}`;
    coverage.textContent = result.coverage ? result.coverage.note : "";
  }
  if (!result.matches.length) {
    list.innerHTML = `<li class="ar-empty">库里 ${result.librarySize} 条事实，没有一条对得上这句。可以按下面的「缺什么」补训练。</li>`;
    return;
  }
  list.innerHTML = result.matches
    .map((match, index) => `<li class="ar-item">
        <div class="ar-item-head">
          <b>${escapeHtml(match.title.slice(0, 60))}</b>
          <span class="ar-tag">${escapeHtml(KIND_TEXT[match.kind] || match.kind)}</span>
          <span class="ar-tag">${escapeHtml(match.kbName || "未命名库")}</span>
        </div>
        ${match.matched.length ? `<div class="ar-match">${match.matched.map((m) => `<span class="ar-chip-sm">${escapeHtml(m)}</span>`).join("")}</div>` : ""}
        <p class="ar-snippet" data-ar-snippet="${index}">${escapeHtml(match.snippet)}</p>
      </li>`)
    .join("");
}

/** 缺口榜：客户真问过、库里没有的型号/话题。这是「该补什么」的依据，不是猜的。 */
function renderGaps(report: GapReport | null) {
  const list = qs<HTMLElement>("#arGapList");
  const count = qs<HTMLElement>("#arGapCount");
  const note = qs<HTMLElement>("#arGapNote");
  if (!list) return;
  if (!report) {
    list.innerHTML = '<li class="ar-empty">正在统计…</li>';
    return;
  }
  if (count) count.textContent = String(report.items.length);
  if (note) note.textContent = report.note;
  if (!report.items.length) {
    list.innerHTML = '<li class="ar-empty">最近没有发现缺口。</li>';
    return;
  }
  list.innerHTML = report.items
    .map((item) => `<li class="ar-gap">
        <b>${escapeHtml(item.signal)}</b>
        <span>${escapeHtml(item.kind === "model" ? "型号" : "话题")} · ${escapeHtml(item.customerName || "")}</span>
        <em>${item.count} 个客户</em>
      </li>`)
    .join("");
}

function fillKbWho(pending: Pending[]) {
  const select = qs<HTMLSelectElement>("#arKbWho");
  if (!select) return;
  if (!pending.length) {
    select.innerHTML = '<option value="">（没有等回复的客户）</option>';
    select.value = "";
    kbCustomerId = "";
    return;
  }
  const keep = pending.some((item) => item.customerId === kbCustomerId) ? kbCustomerId : pending[0].customerId;
  kbCustomerId = keep;
  select.innerHTML = pending
    .map((item) => `<option value="${escapeHtml(item.customerId)}">${escapeHtml(item.customerName)}</option>`)
    .join("");
  select.value = keep;
}

async function refreshKnowledge() {
  if (!kbCustomerId) {
    renderKnowledge(null);
    return;
  }
  try {
    const result = await api<KbResult & { ok: boolean }>(`/api/auto-reply/knowledge?customerId=${encodeURIComponent(kbCustomerId)}`);
    renderKnowledge(result);
  } catch (error) {
    renderKnowledge(null);
    toast(error instanceof Error ? error.message : "知识库推荐加载失败", "error");
  }
}

async function refreshGaps() {
  try {
    const report = await api<GapReport & { ok: boolean }>("/api/auto-reply/knowledge/gaps");
    renderGaps(report);
  } catch {
    renderGaps(null);
  }
}

function render() {
  if (!state) return;
  renderHeader(state.settings);
  renderChips(state);
  renderAlerts(state.alerts);
  renderMetrics(state.metrics);
  renderSettings(state.settings);
  renderPending(state.pending);
  fillKbWho(state.pending);
  renderEntries(state.entries);
}

async function load(showToast = false) {
  const data = await api<State & { ok: boolean }>("/api/auto-reply/state");
  state = data;
  render();
  void refreshKnowledge();
  void refreshGaps();
  if (showToast) toast("已刷新", "success");
}

async function withBusy<T>(fn: () => Promise<T>, message = "处理中…") {
  if (busy) return;
  busy = true;
  const button = qs<HTMLButtonElement>("#arRunBtn");
  const original = button?.textContent || "";
  if (button) {
    button.disabled = true;
    button.textContent = message;
  }
  try {
    return await fn();
  } finally {
    busy = false;
    if (button) {
      button.disabled = false;
      button.textContent = original || "现在检查一遍";
    }
  }
}

async function saveSettings() {
  const keywords = (qs<HTMLTextAreaElement>("#arKeywords")?.value || "")
    .split(/[,，\n]/)
    .map((k) => k.trim())
    .filter(Boolean);
  const payload = {
    delaySeconds: Number(qs<HTMLInputElement>("#arDelay")?.value || 120),
    minIntervalMinutes: Number(qs<HTMLInputElement>("#arInterval")?.value || 30),
    dailyLimit: Number(qs<HTMLInputElement>("#arLimit")?.value || 40),
    maxChars: Number(qs<HTMLInputElement>("#arMaxChars")?.value || 480),
    minStyleScore: Number(qs<HTMLInputElement>("#arStyleMin")?.value || 75),
    alertAfterMinutes: Number(qs<HTMLInputElement>("#arAlertAfter")?.value || 5),
    activeHoursStart: Number(qs<HTMLSelectElement>("#arStart")?.value || 8),
    activeHoursEnd: Number(qs<HTMLSelectElement>("#arEnd")?.value || 22),
    signature: qs<HTMLInputElement>("#arSignature")?.value.trim() || "",
    escalateKeywords: keywords,
    escalatePrice: Boolean(qs<HTMLInputElement>("#arEscalatePrice")?.checked),
    model: qs<HTMLInputElement>("#arModel")?.value.trim() || ""
  };
  await api("/api/auto-reply/settings", { method: "PUT", body: JSON.stringify(payload) });
  const hint = qs<HTMLElement>("#arSaveHint");
  if (hint) hint.textContent = "规则已保存";
  toast("规则已保存", "success");
  await load();
}

async function toggleEnabled(enabled: boolean) {
  await api("/api/auto-reply/settings", { method: "PUT", body: JSON.stringify({ enabled }) });
  const text = qs<HTMLElement>("#arEnabledText");
  if (text) text.textContent = enabled ? "已开启" : "未开启";
  await load();
  toast(enabled ? "自动回复已开启" : "自动回复已关闭", enabled ? "success" : "info");
}

async function setMode(mode: "draft" | "auto") {
  await api("/api/auto-reply/settings", { method: "PUT", body: JSON.stringify({ mode }) });
  await load();
  toast(mode === "auto" ? "已切换：通过守卫后直接发送" : "已切换：先出草稿待批", "info");
}

/**
 * 从自动回复页跳到「即刻沟通」里这个客户的会话。
 *
 * 这里用动态 import：whatsapp 模块很大，自动回复页平时用不着它；
 * 只有真要打开聊天时才加载，避免把整块工作台拖进这一页的首屏。
 */
function openCustomerChat(customerId: string, name: string) {
  if (!customerId) {
    toast("这条记录没有关联客户", "error");
    return;
  }
  void import("./whatsapp.js")
    .then((mod) => mod.openGgWaCustomerThread(customerId, name))
    .catch((error) => toast(error instanceof Error ? error.message : "打开会话失败", "error"));
}

export function initAutoReply() {
  if (inited) {
    void load();
    return;
  }
  inited = true;

  qs<HTMLInputElement>("#arEnabled")?.addEventListener("change", (event) => {
    const target = event.currentTarget as HTMLInputElement;
    void withBusy(() => toggleEnabled(target.checked));
  });

  qsa<HTMLElement>("[data-ar-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.arMode === "auto" ? "auto" : "draft";
      void withBusy(() => setMode(mode));
    });
  });

  qs<HTMLButtonElement>("#arSaveBtn")?.addEventListener("click", () => {
    void withBusy(() => saveSettings(), "保存中…");
  });

  qs<HTMLButtonElement>("#arRefreshBtn")?.addEventListener("click", () => {
    void withBusy(() => load(true), "刷新中…");
  });

  qs<HTMLButtonElement>("#arRunBtn")?.addEventListener("click", () => {
    void withBusy(async () => {
      const result = await api<{ handled: string[] }>("/api/auto-reply/run", { method: "POST" });
      await load();
      if (!result.handled.length) toast("没有需要处理的会话（或模型不可用，见记录）", "info");
      else toast(`处理了 ${result.handled.length} 个客户：${result.handled.join("；")}`, "success");
    }, "检查中…");
  });

  // 事件委托：列表是动态渲染的，逐个绑会漏掉后刷出来的行
  qs<HTMLElement>("#arPendingList")?.addEventListener("click", (event) => {
    const chatBtn = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-chat]");
    if (chatBtn) {
      openCustomerChat(chatBtn.dataset.arChat || "", chatBtn.dataset.arName || "");
      return;
    }
    const kbBtn = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-kb]");
    if (kbBtn) {
      kbCustomerId = kbBtn.dataset.arKb || "";
      const select = qs<HTMLSelectElement>("#arKbWho");
      if (select) select.value = kbCustomerId;
      void refreshKnowledge();
      return;
    }
    const btn = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-try]");
    if (!btn) return;
    const customerId = btn.dataset.arTry || "";
    void withBusy(async () => {
      const result = await api<{ entry: Entry | null; message?: string }>(`/api/auto-reply/customers/${encodeURIComponent(customerId)}/try`, {
        method: "POST",
        body: JSON.stringify({ send: false })
      });
      await load();
      if (!result.entry) toast(result.message || "这次没有生成草稿（原因见记录）", "info");
      else toast("已生成草稿，往下看「回复记录」", "success");
    }, "生成中…");
  });

  qs<HTMLSelectElement>("#arKbWho")?.addEventListener("change", (event) => {
    kbCustomerId = (event.currentTarget as HTMLSelectElement).value;
    void refreshKnowledge();
  });

  // 摘要点开看全文：推荐的第一屏只放三行，别让人以为资料就这么多
  qs<HTMLElement>("#arKbList")?.addEventListener("click", (event) => {
    const snippet = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-snippet]");
    if (!snippet) return;
    snippet.classList.toggle("is-open");
  });

  qs<HTMLButtonElement>("#arGapBtn")?.addEventListener("click", () => {
    void withBusy(async () => {
      await refreshGaps();
      toast("缺口已重算", "success");
    }, "统计中…");
  });

  qs<HTMLElement>("#arLogList")?.addEventListener("click", (event) => {
    const chatBtn = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-chat]");
    if (chatBtn) {
      openCustomerChat(chatBtn.dataset.arChat || "", chatBtn.dataset.arName || "");
      return;
    }
    const send = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-send]");
    const dismiss = (event.target as HTMLElement).closest<HTMLElement>("[data-ar-dismiss]");
    if (send) {
      const id = send.dataset.arSend || "";
      void withBusy(async () => {
        try {
          const result = await api<{ ok: boolean; detail: string }>(`/api/auto-reply/entries/${encodeURIComponent(id)}/send`, { method: "POST" });
          toast(result.ok ? "已发送" : `没发出去：${result.detail}`, result.ok ? "success" : "error");
        } catch (error) {
          toast(error instanceof Error ? error.message : "发送失败", "error");
        }
        await load();
      }, "发送中…");
      return;
    }
    if (dismiss) {
      const id = dismiss.dataset.arDismiss || "";
      void withBusy(async () => {
        await api(`/api/auto-reply/entries/${encodeURIComponent(id)}/dismiss`, { method: "POST" });
        await load();
        toast("已放弃这条草稿", "info");
      });
    }
  });

  void load().catch((error) => {
    toast(error instanceof Error ? error.message : "自动回复状态加载失败", "error");
  });
}
