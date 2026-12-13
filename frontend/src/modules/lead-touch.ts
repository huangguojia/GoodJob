/**
 * 线索自动触达（WhatsApp 排队首触的前端）。
 *
 * 入口在线索列表的批量工具条上：勾选线索 → 「一键触达」→ 配置间隔与模板 →
 * 创建任务，之后由后端调度器每隔 N 分钟发一条，消息落在「即刻沟通」的会话里。
 *
 * 状态归属是「页面级」而不是「弹窗级」：关掉弹窗、切到别的视图、刷新页面都还能
 * 看到同一条任务在跑（activeTaskId 存 localStorage，进页面时以服务端 active 为准）。
 */
import { openModal } from "../prototype-api";
import { badge, escapeHtml, qs } from "./shared";
import { api, setButtonPending, toast } from "./ui";

type TaskStatus = "running" | "paused" | "completed" | "stopped";
type ItemStatus = "pending" | "sent" | "failed" | "skipped";
type Channel = "whatsapp" | "email";
type ChannelPolicy = "whatsapp" | "email" | "both" | "email_first" | "whatsapp_first";

const CHANNEL_POLICIES: { key: ChannelPolicy; label: string; hint: string }[] = [
  { key: "whatsapp", label: "只有聊天", hint: "只用 WhatsApp；没有号码的线索直接跳过" },
  { key: "email", label: "只有邮箱", hint: "只发邮件；没有邮箱的线索直接跳过" },
  { key: "both", label: "全发", hint: "两个都有就各发一条（占两个间隔），只有一个就发那个" },
  { key: "email_first", label: "优先邮箱", hint: "有邮箱发邮件，没邮箱的才发 WhatsApp" },
  { key: "whatsapp_first", label: "优先聊天", hint: "有号码发 WhatsApp，没号码的才发邮件" }
];

const DEFAULT_EMAIL_SUBJECT = "Online NIR moisture analyzer for {{company}}";

function policyUsesEmail(policy: ChannelPolicy) {
  return policy !== "whatsapp";
}

function policyLabel(policy: ChannelPolicy) {
  return CHANNEL_POLICIES.find((item) => item.key === policy)?.label || "只有聊天";
}

function channelLabel(channel: string) {
  return channel === "email" ? "邮箱" : "聊天";
}

interface TouchTask {
  id: string;
  name: string;
  status: TaskStatus;
  intervalMinutes: number;
  channelPolicy: ChannelPolicy;
  template: string;
  emailSubject: string;
  totalCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  nextRunAt: string;
  lastRunAt: string;
  lastError: string;
  createdAt: string;
  finishedAt: string;
  /** 这条任务触达后收到客户回复的条数（回复监测写入） */
  replyCount?: number;
}

interface TouchReply {
  id: string;
  leadId: string;
  channel: Channel;
  counterpart: string;
  subject: string;
  content: string;
  autoReply: boolean;
  occurredAt: string;
}

interface TouchItem {
  id: string;
  leadId: string;
  company: string;
  contact: string;
  phone: string;
  email: string;
  channel: Channel;
  seq: number;
  status: ItemStatus;
  renderedText: string;
  errorMessage: string;
  sentAt: string;
}

interface PreviewTarget {
  leadId: string;
  company: string;
  contact: string;
  country: string;
  phone: string;
  email: string;
  channels: Channel[];
  ok: boolean;
  reason: string;
  preview: string;
  /** 服务端拆好的模板槽位（含 first/pain/method/material/industry） */
  vars?: Record<string, string>;
}

const ACTIVE_KEY = "gj.lead-touch.active-task";
const POLL_MS = 4_000;
/** 默认话术与后端 LEAD_TOUCH_DEFAULT_TEMPLATE 保持一致：弹窗看到的就是真正会发出去的那三条 */
const DEFAULT_TEMPLATE = [
  "Hi {{first}},",
  "",
  "Thanks for your interest in our online NIR moisture analyzer. I know your pain point that {{pain}} and you use {{method}} now. I will follow up with you shortly. 😊"
].join("\n");

/** 默认间隔：后端 LEAD_TOUCH_DEFAULT_INTERVAL 也是 8，两边保持一致 */
const DEFAULT_INTERVAL = 8;
const INTERVAL_PRESETS = [1, 3, 5, 8];

let activeTask: TouchTask | null = null;
let activeItems: TouchItem[] = [];
let activeReplies: TouchReply[] = [];
let lastReplyScanAt = "";
let pollTimer: number | null = null;
let pollFailures = 0;
let modalLeadIds: string[] = [];
let previewTargets: PreviewTarget[] = [];
let previewTemplate = "";
let previewPolicy: ChannelPolicy = "whatsapp";
let previewEmailSubject = "";
let previewDuplicated: string[] = [];
/** 弹窗顶部「仅触达从未跟进的线索」，默认勾选：不勾才会把已联系 / 已跟进 / 已触达的人再发一遍 */
let previewSkipFollowed = true;
/** 本次预览被「仅触达从未跟进」挡掉的线索（后端返回，用于顶部显示「已排除 N 条」） */
let previewFollowed: string[] = [];
/** 挡掉的线索 → 原因：右侧名单按它默认取消勾选，并把原因写在行里 */
let previewBlocked: Record<string, string> = {};
/** 被默认取消勾选、但用户又亲手勾回来的线索：跟着走，照发 */
let previewForced = new Set<string>();
/** 默认可发、但用户亲手取消勾选的线索：这次不发 */
let previewDeselected = new Set<string>();
/** 模板里 {{me}} 的替换值：当前登录人的名字，服务端预览时带回来 */
let previewMe = "LONGTEC";
/** 本账号上次保存模板的时间（空 = 从没保存过，用的是默认话术） */
let savedTemplateAt = "";
/** 上次保存下来的模板正文：用来判断现在框里的是「已保存」还是「改了没保存」 */
let savedTemplateText = "";
/** 上次保存 / 上次生成时用的定制提示词：下次打开弹窗直接带出 */
let savedPrompt = "";
/** 本次 AI 写好的逐条话术：leadId → 文案，建任务时随请求一起提交 */
let aiDrafts = new Map<string, { message: string; source: "ai" | "template" }>();
let aiBusy = false;
/**
 * 这次的发送方式。只有两种，弹窗里同一时间只显示一块：
 * - template：所有人都发同一句，只替换变量（默认，最常用）
 * - ai：每条按各自的询盘 + 背调单独写一句
 * 默认每次打开都回到 template——不沿用上次，避免「这次到底用的哪个」说不清。
 */
let sendMode: "template" | "ai" = "template";

interface SavedTemplate {
  template: string;
  emailSubject: string;
  prompt: string;
  savedAt: string;
}

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function persistActive(id: string) {
  try {
    if (id) localStorage.setItem(ACTIVE_KEY, id);
    else localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // 隐身模式写不进去，只影响刷新后续接
  }
}

/** 任务还在跑的时候，批量工具条上的按钮就是进度牌 */
export function touchEntryLabel(selectedCount: number) {
  if (activeTask && (activeTask.status === "running" || activeTask.status === "paused")) {
    const done = activeTask.sentCount + activeTask.failedCount + activeTask.skippedCount;
    const head = activeTask.status === "running" ? "触达中" : "触达已暂停";
    return `${head} ${done}/${activeTask.totalCount}`;
  }
  return selectedCount ? `一键触达（${selectedCount}）` : "一键触达";
}

function syncEntryButton() {
  const button = qs<HTMLButtonElement>("#leadBatchTouchButton");
  if (!button) return;
  const selected = Number(button.dataset.selected || 0);
  button.textContent = touchEntryLabel(selected);
  const live = Boolean(activeTask && activeTask.status === "running");
  button.classList.toggle("is-touching", live);
  button.title = live
    ? `自动触达进行中（${activeTask?.intervalMinutes} 分钟一条），点击查看进度`
    : "对勾选的线索排队发送 WhatsApp 触达消息";
}

function startPolling(id: string) {
  stopPolling();
  pollFailures = 0;
  pollTimer = window.setInterval(() => void pollOnce(id), POLL_MS);
}

async function pollOnce(id: string) {
  if (activeTask?.id !== id) return;
  try {
    const data = await api<{
      task: TouchTask;
      items: TouchItem[];
      replies?: TouchReply[];
      monitor?: { lastScanAt: string };
    }>(`/api/lead-touch/tasks/${id}`);
    pollFailures = 0;
    activeTask = data.task;
    activeItems = data.items;
    activeReplies = data.replies || [];
    lastReplyScanAt = data.monitor?.lastScanAt || lastReplyScanAt;
    persistActive(data.task.status === "running" || data.task.status === "paused" ? id : "");
    syncEntryButton();
    renderModalProgress();
    if (data.task.status === "completed" || data.task.status === "stopped") {
      stopPolling();
      // 保留这次任务的结果供当前弹窗看完（关掉弹窗、下次打开时才回到新勾选名单）
      persistActive("");
      syncEntryButton();
      renderModalProgress();
      toast(
        data.task.status === "completed"
          ? `触达任务结束：已发 ${data.task.sentCount} 条`
          : `触达任务已停止：已发 ${data.task.sentCount} 条`,
        data.task.sentCount ? "success" : "info"
      );
      window.dispatchEvent(new CustomEvent("gj:lead-touch-done"));
    }
  } catch {
    pollFailures += 1;
    if (pollFailures >= 5) stopPolling();
  }
}

function statusBadge(status: TaskStatus | ItemStatus) {
  const map: Record<string, [string, string]> = {
    running: ["进行中", "blue"],
    paused: ["已暂停", "amber"],
    completed: ["已完成", "green"],
    stopped: ["已停止", "gray"],
    pending: ["待发送", "gray"],
    sent: ["已发送", "green"],
    failed: ["失败", "red"],
    skipped: ["跳过", "amber"]
  };
  const [text, tone] = map[status] || [status, "gray"];
  return badge(text, tone);
}

function intervalText(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function nextRunText(task: TouchTask) {
  if (task.status !== "running") return task.status === "paused" ? "暂停中，点「继续」后恢复" : "已结束";
  if (!task.nextRunAt) return "即将开始";
  const target = Date.parse(task.nextRunAt);
  if (!Number.isFinite(target)) return "";
  const diff = Math.max(0, Math.round((target - Date.now()) / 1000));
  return diff <= 1 ? "下一条马上发送" : `下一条约 ${diff} 秒后`;
}

// ---------------------------------------------------------------------------
// 弹窗
// ---------------------------------------------------------------------------

function listRow(index: number, target: {
  company: string;
  contact: string;
  phone: string;
  email?: string;
  channel?: Channel;
  channels?: Channel[];
  status?: ItemStatus;
  reason?: string;
  errorMessage?: string;
  /** 预览阶段才给：这一行能不能勾、当前勾没勾、属于哪条线索 */
  leadId?: string;
  selectable?: boolean;
  selected?: boolean;
  /** 被默认取消勾选的线索：行里点明「已自动取消勾选，要发就自己勾上」 */
  autoUnchecked?: boolean;
}) {
  const state = target.status || "pending";
  const reason = target.errorMessage || target.reason || "";
  const channels = target.channels?.length ? target.channels : target.channel ? [target.channel] : [];
  const tag = channels.length
    ? `<span class="ltouch-tag">${channels.map(channelLabel).join(" + ")}</span>`
    : "";
  // 行里只显示这条线索真正会用到的联系方式，免得「没邮箱的发邮件」看着莫名其妙
  const contact = target.contact || "联系人待补充";
  const reach =
    channels.includes("whatsapp") && target.phone
      ? target.phone
      : channels.includes("email") && target.email
        ? target.email
        : target.phone || target.email || "无联系方式";
  const company = target.company || "未命名线索";
  // 预览阶段每行一个勾选框：默认勾的是「能发且没被挡」的，被挡的那几行取消勾选但仍然可点，
  // 用户想重复发就自己勾回来——比让人去理解顶部那个总开关直观。
  const checkbox = target.leadId
    ? `<input type="checkbox" class="ltouch-row-check" data-ltouch-select="${escapeHtml(target.leadId)}"${target.selected ? " checked" : ""}${target.selectable === false ? " disabled" : ""} title="${target.selectable === false ? "这条这次发不了" : "勾上就发，取消就不发"}" />`
    : "";
  const hint = target.autoUnchecked && !target.selected
    ? `<em class="is-auto-off">已自动取消勾选 · 要再发就勾上这一行</em>`
    : "";
  return `<li class="ltouch-row is-${state}${target.autoUnchecked && !target.selected ? " is-auto-off" : ""}"${target.leadId ? ` data-ltouch-row="${escapeHtml(target.leadId)}"` : ""}>
    <span class="ltouch-row-pick">${checkbox}<span class="ltouch-row-no">${String(index).padStart(2, "0")}</span></span>
    <div class="ltouch-row-main">
      <div class="ltouch-row-title">
        <strong dir="auto" title="${escapeHtml(company)}">${escapeHtml(company)}</strong>
        ${tag}
      </div>
      <div class="ltouch-row-sub">
        <span dir="auto" title="${escapeHtml(contact)}">${escapeHtml(contact)}</span>
        <i>·</i>
        <span class="ltouch-row-reach" dir="auto" title="${escapeHtml(reach)}">${escapeHtml(reach)}</span>
      </div>
      ${reason ? `<em title="${escapeHtml(reason)}">${escapeHtml(reason)}</em>` : ""}
      ${hint}
    </div>
    <span class="ltouch-row-state">${statusBadge(state)}</span>
  </li>`;
}

function renderModalProgress() {
  const box = qs<HTMLElement>("#ltouchProgress");
  if (!box) return;
  if (!activeTask) {
    const ready = readyTargets().length;
    const blocked = previewTargets.length - ready;
    const followed = previewFollowed.length;
    box.innerHTML = `<div class="ltouch-empty">
      <strong>${ready} 条可触达${blocked ? `，${blocked} 条要跳过` : ""}</strong>
      <span>${previewSkipFollowed && followed ? `其中 ${followed} 条已跟进 / 已触达，按顶部设置排除 · ` : ""}渠道「${escapeHtml(policyLabel(previewPolicy))}」· 创建任务后后台按间隔逐条发送，关掉浏览器也不会中断。</span>
    </div>`;
  } else {
    const task = activeTask;
    const done = task.sentCount + task.failedCount + task.skippedCount;
    const pct = task.totalCount ? Math.min(100, Math.round((done / task.totalCount) * 100)) : 0;
    box.innerHTML = `
      <div class="ltouch-task-head">
        <div><strong>${escapeHtml(task.name)}</strong><small>${escapeHtml(policyLabel(task.channelPolicy))} · ${intervalText(task.intervalMinutes)} / 条 · ${nextRunText(task)}</small></div>
        <span>${statusBadge(task.status)}</span>
      </div>
      <div class="ltouch-meter"><i style="width:${pct}%"></i></div>
      <div class="ltouch-counts">
        <span><b>${task.sentCount}</b> 已发</span>
        <span><b>${Math.max(0, task.totalCount - done)}</b> 待发</span>
        <span><b>${task.skippedCount}</b> 跳过</span>
        <span><b>${task.failedCount}</b> 失败</span>
        <span class="is-reply"><b>${Math.max(task.replyCount || 0, activeReplies.length)}</b> 回复</span>
      </div>
      ${task.lastError ? `<p class="ltouch-error">${escapeHtml(task.lastError)}</p>` : ""}`;
  }
  // 顶部勾选条右侧的读数：勾着显示排除了几条，取消就明确写「不过滤」
  const scopeCount = qs<HTMLElement>("#ltouchScopeCount");
  if (scopeCount) {
    const followed = previewFollowed.length;
    scopeCount.textContent = previewSkipFollowed ? `已排除 ${followed} 条` : "不过滤";
    scopeCount.classList.toggle("is-off", !previewSkipFollowed);
    scopeCount.classList.toggle("is-hit", previewSkipFollowed && followed > 0);
  }
  renderModalReplies();
  const list = qs<HTMLElement>("#ltouchList");
  if (list) {
    if (activeTask) {
      list.innerHTML = activeItems.length
        ? activeItems.map((item, index) => listRow(index + 1, {
          company: item.company,
          contact: item.contact,
          phone: item.phone,
          email: item.email,
          channel: item.channel,
          status: item.status,
          errorMessage: item.errorMessage
        })).join("")
        : `<li class="ltouch-row-empty">名单正在加载…</li>`;
    } else {
      list.innerHTML = previewTargets.length
        ? previewTargets.map((item, index) => {
          const selected = leadSelected(item);
          // 被挡掉又被勾回来：明确告诉用户「这条是你要重复发的」，别还挂着跳过原因
          const forced = selected && !item.ok;
          return listRow(index + 1, {
            company: item.company,
            contact: item.contact,
            phone: item.phone,
            email: item.email,
            channels: item.channels,
            status: selected ? "pending" : "skipped",
            reason: forced ? "已手动勾选：这次会再发一次" : (item.ok ? "" : item.reason),
            leadId: item.leadId,
            selectable: leadSelectable(item),
            selected,
            autoUnchecked: Boolean(previewBlocked[item.leadId])
          });
        }).join("")
        : `<li class="ltouch-row-empty">没有勾选任何线索</li>`;
    }
  }
  const listCount = qs<HTMLElement>("#ltouchListCount");
  if (listCount) {
    if (activeTask) {
      const sent = activeItems.filter((item) => item.status === "sent").length;
      listCount.textContent = `${activeItems.length} 条 · 已发 ${sent}`;
    } else {
      const ready = readyTargets().length;
      listCount.textContent = `${previewTargets.length} 条 · 可发 ${ready}`;
    }
  }
  const counts = qs<HTMLElement>("#ltouchCounts");
  if (counts) {
    const total = activeTask?.totalCount ?? previewTargets.length;
    counts.textContent = activeTask ? `${done0(activeTask)}/${total} 已处理` : `${total} 条线索`;
  }
  renderFootButtons();
}

function done0(task: TouchTask) {
  return task.sentCount + task.failedCount + task.skippedCount;
}

/** 回复块：这是「触达 → 客户回话 → 回到线索」的闭环在面板上的落点 */
function renderModalReplies() {
  const box = qs<HTMLElement>("#ltouchReplies");
  if (!box) return;
  if (!activeTask) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;
  const count = Math.max(activeTask.replyCount || 0, activeReplies.length);
  const scanned = lastReplyScanAt ? new Date(lastReplyScanAt).toLocaleTimeString("zh-CN") : "待首次检查";
  const head = `<div class="ltouch-replies-head">
    <span><b>客户回复 ${count} 条</b> · 每分钟自动检查（最近 ${escapeHtml(scanned)}）</span>
    <button type="button" class="ltouch-reply-scan">立即检查</button>
  </div>`;
  if (!activeReplies.length) {
    box.innerHTML = `${head}<p class="ltouch-replies-empty">客户回话后会自动记进线索，并取消这条线索剩余的自动触达。回复读取「即刻沟通」的聊天记录与「邮件中心」的收件箱。</p>`;
    return;
  }
  const companyOf = (leadId: string) => activeItems.find((item) => item.leadId === leadId)?.company || "";
  box.innerHTML = `${head}<ul class="ltouch-replies-list">${activeReplies.map((reply) => `<li>
    <span>${reply.channel === "whatsapp" ? "聊天" : "邮件"} · ${escapeHtml(new Date(reply.occurredAt).toLocaleString("zh-CN"))}${reply.autoReply ? " · 自动回复" : ""}</span>
    <b>${escapeHtml(companyOf(reply.leadId) || reply.counterpart || "客户")}</b>
    <p>${escapeHtml(`${reply.subject ? `${reply.subject} · ` : ""}${(reply.content || "").replace(/\s+/g, " ").slice(0, 160)}`)}</p>
  </li>`).join("")}</ul>`;
}

async function scanRepliesNow(button?: HTMLButtonElement | null) {
  if (button) {
    button.disabled = true;
    button.textContent = "检查中…";
  }
  try {
    const result = await api<{ stats: { whatsapp: { recorded: number }; email: { recorded: number } } }>(
      "/api/lead-replies/scan",
      { method: "POST" }
    );
    const recorded = (result.stats?.whatsapp?.recorded || 0) + (result.stats?.email?.recorded || 0);
    toast(recorded ? `新记下 ${recorded} 条客户回复，已同步到线索` : "暂时没有新的客户回复", recorded ? "success" : "info");
    if (activeTask) await pollOnce(activeTask.id);
  } catch (error) {
    toast(error instanceof Error ? error.message : "检查回复失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "立即检查";
    }
  }
}

/** 这一批里真正会发的条数：右侧名单里勾着的那些 */
function readyTargets() {
  return previewTargets.filter((target) => leadSelected(target));
}

/**
 * 顶部那条「这次会这样发」：把发送方式 / 渠道 / 间隔 / 条数压成一句话。
 * 用户不必再猜自己用的是模板还是 AI——这一行就是答案。
 */
function renderNow() {
  const text = qs<HTMLElement>("#ltouchNowText");
  const sub = qs<HTMLElement>("#ltouchNowSub");
  const interval = Number(qs<HTMLInputElement>("#ltouchInterval")?.value) || DEFAULT_INTERVAL;
  const ready = readyTargets().length;
  if (text) {
    const modeText = sendMode === "ai"
      ? `每条单独写${aiDrafts.size ? `（已写 ${aiDrafts.size} 条）` : "（还没生成）"}`
      : "统一模板";
    text.textContent = `${modeText} · ${policyLabel(previewPolicy)} · 每 ${interval} 分钟一条`;
  }
  if (sub) {
    // 被默认排掉的条数要说清口径：这不是「发不出去」，是「已经联系过，先不打扰」
    const followed = previewSkipFollowed && previewFollowed.length
      ? `，已默认排除 ${previewFollowed.length} 条（已联系 / 已跟进）`
      : "";
    sub.textContent = `${ready} 条会发${followed}`;
  }
  const create = qs<HTMLButtonElement>("#ltouchCreateButton");
  if (create) {
    const label = sendMode === "ai" && aiDrafts.size ? `创建并开始 · ${aiDrafts.size} 条定制` : "创建并开始";
    create.dataset.label = label;
    create.textContent = label;
  }
}

/** 模板保存状态：一眼看出「框里这份是不是已经存下来的」 */
function renderTemplateNote() {
  const note = qs<HTMLElement>("#ltouchTemplateNote");
  if (!note) return;
  const area = qs<HTMLTextAreaElement>("#ltouchTemplate");
  const dirty = Boolean(area && savedTemplateText && area.value.trim() !== savedTemplateText.trim());
  note.classList.toggle("is-dirty", dirty);
  if (dirty) {
    note.textContent = "● 有改动，点「保存模板」才会留下";
    return;
  }
  note.textContent = savedTemplateAt
    ? `已保存 · ${new Date(savedTemplateAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}`
    : "还没保存过，现在是默认话术";
}

/** 骨架摘要取最长的那一行：第一行通常只有「Hi {{first}},」，看不出语气 */
function skeletonLine() {
  const lines = (qs<HTMLTextAreaElement>("#ltouchTemplate")?.value || "").split("\n").map((row) => row.trim()).filter(Boolean);
  if (!lines.length) return "（模板为空）";
  const line = lines.reduce((a, b) => (b.length > a.length ? b : a), lines[0]);
  return line.length > 72 ? `${line.slice(0, 72)}…` : line;
}

/** 二选一的切换：只显示选中的那块，并把「这次会这样发」同步刷新 */
function renderSendMode() {
  qsaModes().forEach((button) => {
    const on = button.dataset.mode === sendMode;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll<HTMLElement>("#appModal .ltouch-mode-pane").forEach((pane) => {
    pane.hidden = pane.dataset.pane !== sendMode;
  });
  const skeleton = qs<HTMLElement>("#ltouchAiSkeleton");
  if (skeleton) skeleton.textContent = skeletonLine();
  renderTemplateNote();
  renderAiDrafts();
  renderNow();
}

/** 渠道态：高亮哪个策略、要不要露出邮件主题、任务跑起来后锁住表单 */
function renderChannelState() {
  qsaChannels().forEach((button) => {
    const active = button.dataset.policy === previewPolicy;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  const hintBox = qs<HTMLElement>("#ltouchChannelHint");
  if (hintBox) hintBox.textContent = CHANNEL_POLICIES.find((item) => item.key === previewPolicy)?.hint || "";
  const subjectField = qs<HTMLElement>("#ltouchSubjectField");
  if (subjectField) subjectField.hidden = !policyUsesEmail(previewPolicy);
  renderTemplatePreview();
  renderModalProgress();
  renderNow();
}

function renderFootButtons() {
  const create = qs<HTMLButtonElement>("#ltouchCreateButton");
  const pause = qs<HTMLButtonElement>("#ltouchPauseButton");
  const resume = qs<HTMLButtonElement>("#ltouchResumeButton");
  const stop = qs<HTMLButtonElement>("#ltouchStopButton");
  const newTask = qs<HTMLButtonElement>("#ltouchNewButton");
  const running = activeTask?.status === "running";
  const paused = activeTask?.status === "paused";
  const live = running || paused;
  // 任务已结束（completed/stopped）时仍展示结果，但按钮要能直接开新任务
  if (create) create.hidden = Boolean(live);
  if (pause) pause.hidden = !running;
  if (resume) resume.hidden = !paused;
  if (stop) stop.hidden = !live;
  if (newTask) newTask.hidden = !paused;
  // 表单锁：任务在跑时策略已落库，这些控件一起锁，任务结束后自动解锁
  const intervalInput = qs<HTMLInputElement>("#ltouchInterval");
  const templateInput = qs<HTMLTextAreaElement>("#ltouchTemplate");
  const subjectInput = qs<HTMLInputElement>("#ltouchEmailSubject");
  const lockables: (HTMLElement | null)[] = [
    intervalInput,
    templateInput,
    subjectInput,
    qs<HTMLInputElement>("#ltouchSkipFollowed"),
    qs<HTMLTextAreaElement>("#ltouchAiPrompt"),
    qs<HTMLButtonElement>("#ltouchAiDraftBtn"),
    qs<HTMLButtonElement>("#ltouchSaveTemplate"),
    qs<HTMLButtonElement>("#ltouchResetTemplate"),
    ...qsaModes(),
    ...qsaChannels()
  ];
  lockables.forEach((element) => {
    if (!element) return;
    if (live) element.setAttribute("disabled", "disabled");
    else element.removeAttribute("disabled");
  });
}

function renderTemplatePreview() {
  const box = qs<HTMLElement>("#ltouchTemplatePreview");
  const area = qs<HTMLTextAreaElement>("#ltouchTemplate");
  if (!box || !area) return;
  const first = previewTargets[0];
  // 服务端已经把表单拆成槽位（vars）回来，前端直接用同一份，避免两边清洗规则跑偏
  const vars: Record<string, string> = {
    company: first?.vars?.company || first?.company || "your company",
    contact: first?.vars?.contact || first?.contact || "there",
    first: first?.vars?.first || "there",
    country: first?.vars?.country || first?.country || "",
    me: first?.vars?.me || previewMe,
    phone: first?.vars?.phone || first?.phone || "",
    email: first?.vars?.email || first?.email || "",
    pain: first?.vars?.pain || "accuracy is a challenge",
    method: first?.vars?.method || "your current method",
    material: first?.vars?.material || "your material",
    industry: first?.vars?.industry || "your industry"
  };
  const fill = (value: string) => value.replace(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? "");
  const rendered = fill(area.value).trim();
  const subjectInput = qs<HTMLInputElement>("#ltouchEmailSubject");
  const subject = subjectInput && policyUsesEmail(previewPolicy) ? fill(subjectInput.value).trim() : "";
  const parts: string[] = [];
  if (subject) parts.push(`主题：${subject}`);
  if (rendered) parts.push(rendered);
  box.textContent = parts.length ? parts.join("\n") : "模板为空，创建时会按默认模板发送";
  box.title = parts.join("\n");
  const who = qs<HTMLElement>("#ltouchPreviewWho");
  if (who) {
    const name = first?.company || first?.contact || "";
    who.textContent = name ? `给 ${name}` : "暂无名单";
  }
}

function fetchPreview(policy: ChannelPolicy) {
  return api<{
    targets: PreviewTarget[];
    readyCount: number;
    skippedCount: number;
    duplicatedLeadIds: string[];
    followedLeadIds?: string[];
    followedCount?: number;
    /** leadId → 「为什么默认不发」，右侧名单用它写提示 */
    blockedReasons?: Record<string, string>;
    me: string;
    template: string;
    emailSubject: string;
  }>("/api/lead-touch/preview", {
    method: "POST",
    body: JSON.stringify({
      leadIds: modalLeadIds,
      channelPolicy: policy,
      skipFollowed: previewSkipFollowed,
      // 用户亲手勾回来的那些，别让服务端又按「已联系」挡回去
      forceLeadIds: [...previewForced]
    })
  }).catch(() => null);
}

/** 这一行能不能被勾/取消：被别的任务排队的除外，其余都能动 */
function leadSelectable(target: PreviewTarget) {
  if (previewDuplicated.includes(target.leadId)) return false;
  return target.ok || Boolean(previewBlocked[target.leadId]);
}

/**
 * 这一行当前是否「会被发」。
 *
 * 默认值来自服务端判断（ok 就勾上，被「已联系 / 已跟进」挡掉的就取消勾选），
 * 用户的手动操作覆盖默认值：勾回来 = 强制发；取消勾 = 这次不发。
 */
function leadSelected(target: PreviewTarget) {
  if (previewDuplicated.includes(target.leadId)) return false;
  if (previewForced.has(target.leadId)) return true;
  return target.ok && !previewDeselected.has(target.leadId);
}

/** 用户故意要重发的（默认被挡、又被勾回来的）：建任务时作为 forceLeadIds 交给后端 */
function forcedLeadIds() {
  return previewTargets.filter((target) => leadSelected(target) && !target.ok).map((target) => target.leadId);
}

/** 读本账号保存的模板；null = 没保存过（或接口报错），调用方回落到默认话术 */
function fetchSavedTemplate() {
  return api<SavedTemplate>("/api/lead-touch/template").catch(() => null);
}

/** 切渠道策略：可发名单会变（没邮箱的线索「只有邮箱」就发不了），要重新问一次服务端 */
async function refreshPreview(policy: ChannelPolicy) {
  if (!modalLeadIds.length) return;
  const preview = await fetchPreview(policy);
  if (!preview) return;
  previewTargets = preview.targets;
  previewDuplicated = preview.duplicatedLeadIds || [];
  previewFollowed = preview.followedLeadIds || [];
  previewBlocked = preview.blockedReasons || {};
  if (preview.me) previewMe = preview.me;
  renderModalProgress();
  renderTemplatePreview();
}

/**
 * 保存模板：落到账号级设置（app_settings），下次打开弹窗自动带出。
 * 弹窗头部那句「保存后下次打开自动带出」就是这里的注脚——不保存就只是这一次生效。
 */
async function saveLeadTouchTemplate() {
  const area = qs<HTMLTextAreaElement>("#ltouchTemplate");
  const subjectInput = qs<HTMLInputElement>("#ltouchEmailSubject");
  const promptInput = qs<HTMLTextAreaElement>("#ltouchAiPrompt");
  const template = (area?.value || "").trim();
  if (!template) {
    toast("消息模板不能为空", "error");
    return;
  }
  const button = qs<HTMLButtonElement>("#ltouchSaveTemplate");
  const note = qs<HTMLElement>("#ltouchTemplateNote");
  if (button) {
    button.disabled = true;
    button.textContent = "保存中…";
  }
  try {
    const saved = await api<{ ok: boolean; savedAt: string }>("/api/lead-touch/template", {
      method: "PUT",
      body: JSON.stringify({
        template,
        emailSubject: (subjectInput?.value || "").trim(),
        prompt: (promptInput?.value || "").trim()
      })
    });
    savedTemplateAt = saved.savedAt || new Date().toISOString();
    savedTemplateText = template;
    savedPrompt = (promptInput?.value || "").trim();
    renderTemplateNote();
    toast("模板已保存，下次打开自动带出");
  } catch (error) {
    toast(error instanceof Error ? error.message : "保存模板失败", "error");
    if (note) note.textContent = "保存失败，检查网络后再试";
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存模板";
    }
  }
}

/** 一次 AI 写稿最多几条（与后端 LEAD_TOUCH_DRAFT_MAX_PER_CALL 对齐）：再多模型回得慢，大批量走 CLI */
const AI_DRAFT_MAX = 20;

/** 能写稿的线索：可发、且没被其它任务排队 */
function aiDraftLeadIds() {
  return readyTargets().map((target) => target.leadId);
}

function renderAiDrafts() {
  const list = qs<HTMLElement>("#ltouchAiList");
  const note = qs<HTMLElement>("#ltouchAiNote");
  const button = qs<HTMLButtonElement>("#ltouchAiDraftBtn");
  const ready = Math.min(aiDraftLeadIds().length, AI_DRAFT_MAX);
  if (button && !aiBusy) {
    button.textContent = ready ? `✨ 生成 ${ready} 条` : "✨ 生成专属话术";
    // 任务在跑时不能重新写稿：名单已落库，再生成只会和正在发的对不上
    const live = Boolean(activeTask && (activeTask.status === "running" || activeTask.status === "paused"));
    button.disabled = ready === 0 || live;
  }
  if (!list) return;
  const rows = [...aiDrafts.entries()];
  list.hidden = rows.length === 0;
  if (!rows.length) {
    list.innerHTML = "";
    if (note) note.textContent = ready
      ? `将给 ${ready} 条线索各写一句；模型写不成就整次停下，不会用模板补。`
      : "这批线索都发不了，先看右侧名单的原因。";
    return;
  }
  const companyOf = (leadId: string) => previewTargets.find((target) => target.leadId === leadId)?.company || leadId;
  list.innerHTML = rows.map(([leadId, draft]) => `
    <li class="ltouch-ai-item">
      <div class="ltouch-ai-item-head">
        <b>${escapeHtml(companyOf(leadId))}</b>
        <span class="ltouch-ai-tag${draft.source === "template" ? " is-fallback" : ""}">${draft.source === "template" ? "模板兜底" : "AI"}</span>
        <button type="button" class="ltouch-ai-drop" data-drop="${escapeHtml(leadId)}" title="这条不用 AI 稿">移除</button>
      </div>
      <p class="ltouch-ai-text">${escapeHtml(draft.message)}</p>
    </li>`).join("");
  if (note) note.textContent = `已写 ${rows.length} 条；创建任务时各发各的。`;
  // 生成后把结果滚进视野：左栏内容比可视区高，不滚用户会以为「点了没反应」
  list.scrollIntoView({ block: "nearest" });
}

/**
 * AI 写稿：把这批线索的询盘 + 背调 + 当前模板 + 提示词交给后端，
 * 拿回每条一份话术，存在内存里随建任务请求一起提交（不发、不落库）。
 */
async function runAiDraft() {
  if (aiBusy) return;
  const ready = aiDraftLeadIds();
  if (!ready.length) {
    toast("这批线索都发不了，先看右侧名单的原因", "error");
    return;
  }
  const ids = ready.slice(0, AI_DRAFT_MAX);
  if (ready.length > AI_DRAFT_MAX) toast(`一次最多写 ${AI_DRAFT_MAX} 条，多的按「统一模板」发`);
  const template = qs<HTMLTextAreaElement>("#ltouchTemplate")?.value.trim() || "";
  const prompt = qs<HTMLTextAreaElement>("#ltouchAiPrompt")?.value.trim() || "";
  const button = qs<HTMLButtonElement>("#ltouchAiDraftBtn");
  const note = qs<HTMLElement>("#ltouchAiNote");
  aiBusy = true;
  if (button) {
    button.disabled = true;
    button.textContent = "生成中…";
  }
  if (note) note.textContent = `正在分批写稿（每批 4 条），${ids.length} 条约需 ${Math.max(20, Math.ceil(ids.length / 4) * 20)} 秒…`;
  try {
    const result = await api<{
      drafts: Array<{ leadId: string; message: string; source: "ai" | "template" }>;
      model: string;
      aiCount: number;
      templateCount: number;
      warning?: string;
    }>("/api/lead-touch/draft", {
      method: "POST",
      body: JSON.stringify({
        leadIds: ids,
        channel: previewPolicy === "email" ? "email" : "whatsapp",
        template,
        prompt
      })
    });
    aiDrafts = new Map(result.drafts.map((draft) => [draft.leadId, { message: draft.message, source: draft.source }]));
    savedPrompt = prompt;
    renderAiDrafts();
    renderNow();
    if (result.warning) {
      // 模型没通时不装成功：把原因说清楚，稿子已经按模板兜底，照样能发
      if (note) note.textContent = `${result.warning}。可以直接按这些稿发，或再点一次重试。`;
      toast(result.warning, "info");
    } else {
      toast(
        result.templateCount
          ? `写好 ${result.aiCount} 条，另 ${result.templateCount} 条模型没写到，按模板兜底`
          : `已为 ${result.aiCount} 条写好专属话术（${result.model || "AI"}）`,
        "success"
      );
    }
  } catch (error) {
    // 后端判定「模型不可用」会回 503 + AI_UNAVAILABLE：这次一条稿都没有，也不存在模板兜底
    const code = (error as Error & { code?: string }).code;
    if (code === "AI_UNAVAILABLE") {
      aiDrafts = new Map();
      if (note) note.textContent = `智能不可用，已停止：${error instanceof Error ? error.message : "模型调不通"}（没有用模板顶替，一条稿都没生成）`;
      toast("Bot 失去智能能力，写稿已停止", "error");
      return;
    }
    if (note) note.textContent = "生成失败：可以重试，或切回「统一模板」直接发";
    toast(error instanceof Error ? error.message : "AI 写稿失败", "error");
  } finally {
    aiBusy = false;
    if (button) {
      button.disabled = false;
      button.textContent = "✨ 生成专属话术";
    }
    renderAiDrafts();
  }
}

export async function openLeadTouchModal(leadIds: string[]) {
  const ids = [...new Set(leadIds.filter(Boolean))];
  if (!ids.length && !activeTask) {
    toast("先勾选要触达的线索", "error");
    return;
  }
  modalLeadIds = ids;
  previewTargets = [];
  previewDuplicated = [];
  previewFollowed = [];
  previewBlocked = {};
  // 每次打开都回到「默认勾选」：这是防重复打扰的默认安全位，不沿用上次的手动勾选/取消
  previewForced = new Set();
  previewDeselected = new Set();
  previewSkipFollowed = true;
  const live = Boolean(activeTask && (activeTask.status === "running" || activeTask.status === "paused"));
  if (activeTask) {
    // 有任务就跟着任务的渠道走，别让表单显示的和实际在跑的不一致
    previewPolicy = activeTask.channelPolicy || previewPolicy;
    previewEmailSubject = activeTask.emailSubject || previewEmailSubject;
  }
  if (live) {
    previewTemplate = activeTask!.template;
  } else {
    // 上一轮任务已经结束：这次打开要按新勾选的名单来，不沿用旧结果
    activeTask = null;
    activeItems = [];
    activeReplies = [];
    previewTemplate = "";
  }

  // 没有任务在跑：用本账号保存过的话术（保存过就以它为准，没保存过回落后端默认模板）
  const savedTpl = live ? null : await fetchSavedTemplate();
  if (savedTpl) {
    savedTemplateAt = savedTpl.savedAt || "";
    if (savedTpl.emailSubject) previewEmailSubject = savedTpl.emailSubject;
    savedPrompt = savedTpl.prompt || "";
  }
  // 每次打开都回到「统一模板」：这是最常用的一条路，也避免用户搞不清这次用的是哪个
  sendMode = "template";
  // 每次打开都清掉上一轮的 AI 稿：换了名单还用旧稿，等于把 A 的话发给 B
  aiDrafts = new Map();

  const preview = await fetchPreview(previewPolicy);
  // 已有任务在跑：把它的名单也取回来，右侧直接看进度而不是空白
  if (activeTask) {
    const detail = await api<{ task: TouchTask; items: TouchItem[]; replies?: TouchReply[]; monitor?: { lastScanAt: string } }>(`/api/lead-touch/tasks/${activeTask.id}`).catch(() => null);
    if (detail) {
      activeTask = detail.task;
      activeItems = detail.items;
      activeReplies = detail.replies || [];
      lastReplyScanAt = detail.monitor?.lastScanAt || lastReplyScanAt;
    }
  }
  if (preview) {
    previewTargets = preview.targets;
    previewDuplicated = preview.duplicatedLeadIds || [];
    previewFollowed = preview.followedLeadIds || [];
    previewBlocked = preview.blockedReasons || {};
    previewTemplate = activeTask?.template || savedTpl?.template || preview.template || DEFAULT_TEMPLATE;
    if (!previewEmailSubject) previewEmailSubject = preview.emailSubject || DEFAULT_EMAIL_SUBJECT;
    if (preview.me) previewMe = preview.me;
  } else {
    previewTargets = ids.map((id) => ({ leadId: id, company: "", contact: "", country: "", phone: "", email: "", channels: [], ok: false, reason: "预览失败", preview: "" }));
  }
  // 记下「打开时这份」作为已保存基线：之后框里一改就能标出来
  savedTemplateText = previewTemplate;

  /** 有正在跑的任务就沿用它的节奏，否则回落到默认 8 分钟 */
  const intervalValue = activeTask?.intervalMinutes || DEFAULT_INTERVAL;

  const body = `
    <div class="ltouch">
      <label class="ltouch-scope" id="ltouchScope">
        <input type="checkbox" id="ltouchSkipFollowed" ${previewSkipFollowed ? "checked" : ""} />
        <span class="ltouch-scope-copy">
          <b>仅触达从未跟进的线索</b>
          <em>默认跳过状态已是「已联系 / 已触达」、有跟进记录、或被一键触达发过的线索；右侧名单里可以逐条勾回来再发</em>
        </span>
        <span class="ltouch-scope-count" id="ltouchScopeCount"></span>
      </label>
      <div class="ltouch-now">
        <div class="ltouch-now-main">
          <b id="ltouchNowText"></b>
          <small id="ltouchNowSub"></small>
        </div>
        <div class="ltouch-top-meta" id="ltouchCounts"></div>
      </div>
      <div class="ltouch-grid">
        <section class="ltouch-pane">
          <header class="ltouch-pane-head">
            <span class="ltouch-index">01</span>
            <div><strong>这次怎么发</strong><small>两种方式选一种，下面只显示你选中的那块</small></div>
          </header>

          <div class="ltouch-modes" id="ltouchModes" role="tablist" aria-label="发送方式">
            <button type="button" class="ltouch-mode" data-mode="template" role="tab">
              <b>统一模板</b>
              <em>所有人同一句，只换名字和痛点</em>
            </button>
            <button type="button" class="ltouch-mode" data-mode="ai" role="tab">
              <b>每条单独写</b>
              <em>AI 按各自的表单答案改一句</em>
            </button>
          </div>

          <div class="ltouch-mode-pane" data-pane="template">
            <label class="ltouch-field">
              <span>消息内容</span>
              <textarea id="ltouchTemplate" rows="5" maxlength="4000" placeholder="Hi {{first}}, this is {{me}} from LONGTEC...">${escapeHtml(previewTemplate || DEFAULT_TEMPLATE)}</textarea>
            </label>
            <div class="ltouch-preview-wrap">
              <div class="ltouch-preview-head">
                <b>第一位客户会收到</b>
                <span id="ltouchPreviewWho"></span>
              </div>
              <small id="ltouchTemplatePreview" class="ltouch-preview"></small>
            </div>
            <div class="ltouch-tpl-actions">
              <button type="button" class="ltouch-tpl-btn" id="ltouchSaveTemplate">保存模板</button>
              <button type="button" class="ltouch-tpl-btn is-ghost" id="ltouchResetTemplate">用回默认</button>
              <span class="ltouch-tpl-note" id="ltouchTemplateNote"></span>
            </div>
            <details class="ltouch-more">
              <summary>要插入变量？</summary>
              <div class="ltouch-vars">
                ${[
                  { v: "first", t: "称呼（表单姓名的第一个词）" },
                  { v: "contact", t: "全名" },
                  { v: "company", t: "公司" },
                  { v: "country", t: "国家" },
                  { v: "pain", t: "表单里的痛点原话" },
                  { v: "method", t: "他现在怎么测" },
                  { v: "material", t: "物料" },
                  { v: "industry", t: "行业" },
                  { v: "me", t: "我的名字" },
                  { v: "phone", t: "电话" },
                  { v: "email", t: "邮箱" }
                ].map((item) => `<button type="button" class="ltouch-var" data-var="${item.v}" title="${item.t}">{{${item.v}}}</button>`).join("")}
              </div>
            </details>
          </div>

          <div class="ltouch-mode-pane" data-pane="ai" hidden>
            <label class="ltouch-field">
              <span>这次想强调什么 <em>可不填</em></span>
              <textarea id="ltouchAiPrompt" rows="2" maxlength="2000" placeholder="例如：主推 IM2000B 水分仪，强调 25 天交期">${escapeHtml(savedPrompt)}</textarea>
            </label>
            <div class="ltouch-ai-run">
              <button type="button" class="ltouch-ai-btn" id="ltouchAiDraftBtn">✨ 生成专属话术</button>
              <small class="ltouch-ai-note" id="ltouchAiNote">点一下，按每条线索的询盘和背调各写一句；没写到的仍按模板发。</small>
            </div>
            <ol class="ltouch-ai-list" id="ltouchAiList" hidden></ol>
            <div class="ltouch-ai-skeleton">
              <span>照这个骨架改：<i id="ltouchAiSkeleton"></i></span>
              <button type="button" class="ltouch-link" id="ltouchAiEditSkeleton">改骨架</button>
            </div>
          </div>

          <div class="ltouch-sub">
            <strong>发送节奏</strong>
            <small>走哪条通道、隔多久一条</small>
          </div>
          <div class="ltouch-field">
            <span>触达渠道</span>
            <div class="ltouch-channels" id="ltouchChannels">
              ${CHANNEL_POLICIES.map((item) => `<button type="button" class="ltouch-channel${item.key === previewPolicy ? " active" : ""}" data-policy="${item.key}" title="${escapeHtml(item.hint)}">${item.label}</button>`).join("")}
            </div>
            <small id="ltouchChannelHint">${escapeHtml(CHANNEL_POLICIES.find((item) => item.key === previewPolicy)?.hint || "")}</small>
          </div>
          <label class="ltouch-field" id="ltouchSubjectField" ${policyUsesEmail(previewPolicy) ? "" : "hidden"}>
            <span>邮件主题</span>
            <input id="ltouchEmailSubject" type="text" maxlength="300" placeholder="Industrial weighing indicators for {{company}}" value="${escapeHtml(previewEmailSubject || DEFAULT_EMAIL_SUBJECT)}" />
          </label>
          <label class="ltouch-field">
            <span>每条间隔 <em>分钟</em></span>
            <div class="ltouch-interval">
              <input id="ltouchInterval" type="number" min="1" max="240" step="1" value="${intervalValue}" />
              <div class="ltouch-presets">
                ${INTERVAL_PRESETS.map((n) => `<button type="button" class="ltouch-preset${n === intervalValue ? " active" : ""}" data-interval="${n}">${n}</button>`).join("")}
              </div>
            </div>
            <small>默认 ${DEFAULT_INTERVAL} 分钟一条；建议 3 分钟以上，太快 WhatsApp 号容易被封。</small>
          </label>
          <details class="ltouch-more">
            <summary>消息是怎么发出去的？</summary>
            <p>聊天消息通过「即刻沟通」里你已登录的 WhatsApp 发出，保留在对应客户会话中；邮件走你账号自己的发件箱（SMTP），计入外发台账并受发信限额保护。未转化的线索会自动建为客户。</p>
          </details>
        </section>
        <aside class="ltouch-pane">
          <header class="ltouch-pane-head">
            <span class="ltouch-index">02</span>
            <div><strong>任务进度</strong><small>后台发送，关掉页面也会继续</small></div>
          </header>
          <div id="ltouchProgress"></div>
          <div id="ltouchReplies" class="ltouch-replies" hidden></div>
          <div class="ltouch-list-head"><span>触达名单</span><i id="ltouchListCount"></i></div>
          <ol class="ltouch-list" id="ltouchList"></ol>
        </aside>
      </div>
    </div>`;
  const foot = `
    <button class="btn" data-modal-close type="button">关闭</button>
    <button class="btn" id="ltouchNewButton" type="button" hidden>停止并新建</button>
    <button class="btn" id="ltouchPauseButton" type="button" hidden>暂停</button>
    <button class="btn" id="ltouchResumeButton" type="button" hidden>继续</button>
    <button class="btn" id="ltouchStopButton" type="button" hidden>停止</button>
    <button class="btn primary" id="ltouchCreateButton" type="button">创建并开始</button>`;
  openModal("线索触达", body, foot, {
    modalClass: "lead-touch-modal",
    description: "勾选线索排队发送触达消息（聊天 / 邮件）"
  });

  renderSendMode();
  renderChannelState();
  if (activeTask) startPolling(activeTask.id);

  qs<HTMLTextAreaElement>("#ltouchTemplate")?.addEventListener("input", renderTemplatePreview);
  qs<HTMLInputElement>("#ltouchEmailSubject")?.addEventListener("input", renderTemplatePreview);
  qs<HTMLButtonElement>("#ltouchSaveTemplate")?.addEventListener("click", () => void saveLeadTouchTemplate());
  qs<HTMLButtonElement>("#ltouchResetTemplate")?.addEventListener("click", () => {
    const area = qs<HTMLTextAreaElement>("#ltouchTemplate");
    if (area && !area.disabled) area.value = DEFAULT_TEMPLATE;
    const subject = qs<HTMLInputElement>("#ltouchEmailSubject");
    if (subject && !subject.disabled) subject.value = DEFAULT_EMAIL_SUBJECT;
    renderTemplatePreview();
    renderSendMode();
  });
  // 发送方式二选一：点哪块就只显示哪块，顶部的「这次会这样发」跟着换
  qsaModes().forEach((button) => {
    button.addEventListener("click", () => {
      if (button.disabled) return;
      const next = button.dataset.mode as "template" | "ai" | undefined;
      if (!next || next === sendMode) return;
      sendMode = next;
      renderSendMode();
    });
  });
  qs<HTMLButtonElement>("#ltouchAiEditSkeleton")?.addEventListener("click", () => {
    sendMode = "template";
    renderSendMode();
    qs<HTMLTextAreaElement>("#ltouchTemplate")?.focus();
  });
  qs<HTMLButtonElement>("#ltouchAiDraftBtn")?.addEventListener("click", () => void runAiDraft());
  qs<HTMLElement>("#ltouchAiList")?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest("[data-drop]") as HTMLElement | null;
    if (!button) return;
    aiDrafts.delete(button.dataset.drop || "");
    renderAiDrafts();
  });
  // 模板改了：保存状态、骨架摘要跟着换；旧的 AI 稿和当前语气对不上了，提示一句，别让它悄悄按旧稿发出去
  qs<HTMLTextAreaElement>("#ltouchTemplate")?.addEventListener("input", () => {
    renderTemplateNote();
    const skeleton = qs<HTMLElement>("#ltouchAiSkeleton");
    if (skeleton) skeleton.textContent = skeletonLine();
    if (!aiDrafts.size) return;
    const note = qs<HTMLElement>("#ltouchAiNote");
    if (note) note.textContent = "模板已改，已生成的稿还是旧的，建议重新生成。";
  });
  renderAiDrafts();
  qs<HTMLInputElement>("#ltouchSkipFollowed")?.addEventListener("change", (event) => {
    previewSkipFollowed = (event.target as HTMLInputElement).checked;
    if (!previewSkipFollowed) {
      previewFollowed = [];
      previewBlocked = {};
    }
    // 先后按本地状态重画读数（不等接口），再让服务端重算名单与跳过原因
    renderModalProgress();
    renderFootButtons();
    void refreshPreview(previewPolicy);
  });
  // 名单里逐行勾选：默认勾的是「能发且没被挡」的，被挡的那几行取消勾选但可以点回来（要重复发就勾上）
  qs<HTMLElement>("#ltouchList")?.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement | null;
    const leadId = input?.dataset?.ltouchSelect || "";
    if (!input || !leadId) return;
    if (input.checked) {
      previewDeselected.delete(leadId);
      // 本来被判「已联系 / 已跟进」的，勾回来就是要再发一次：记成强制发
      if (previewBlocked[leadId]) previewForced.add(leadId);
    } else {
      previewForced.delete(leadId);
      previewDeselected.add(leadId);
    }
    renderModalProgress();
    renderTemplatePreview();
    renderAiDrafts();
  });
  qsaChannels().forEach((button) => {
    button.addEventListener("click", () => {
      if (button.disabled) return;
      const next = button.dataset.policy as ChannelPolicy | undefined;
      if (!next || next === previewPolicy) return;
      previewPolicy = next;
      renderChannelState();
      void refreshPreview(next);
    });
  });
  qsaPresets().forEach((button) => {
    button.addEventListener("click", () => {
      const input = qs<HTMLInputElement>("#ltouchInterval");
      if (!input || input.disabled) return;
      input.value = button.dataset.interval || String(DEFAULT_INTERVAL);
      qsaPresets().forEach((item) => item.classList.toggle("active", item === button));
      renderNow();
    });
  });
  // 手输数字时也把预设高亮对上，避免「输入 8 但按钮还亮着 1」
  qs<HTMLInputElement>("#ltouchInterval")?.addEventListener("input", (event) => {
    const typed = Number((event.target as HTMLInputElement).value);
    qsaPresets().forEach((item) => item.classList.toggle("active", Number(item.dataset.interval) === typed));
    renderNow();
  });
  qsaVars().forEach((button) => {
    button.addEventListener("click", () => {
      const area = qs<HTMLTextAreaElement>("#ltouchTemplate");
      if (!area || area.disabled) return;
      const token = `{{${button.dataset.var || ""}}}`;
      const start = area.selectionStart ?? area.value.length;
      const end = area.selectionEnd ?? area.value.length;
      area.value = `${area.value.slice(0, start)}${token}${area.value.slice(end)}`;
      area.selectionStart = area.selectionEnd = start + token.length;
      area.focus();
      renderTemplatePreview();
    });
  });
  qs<HTMLButtonElement>("#ltouchCreateButton")?.addEventListener("click", () => void createTask());
  // 回复块每次轮询都整块重绘，所以按钮用事件委托，避免监听器丢在旧节点上
  qs<HTMLElement>("#ltouchReplies")?.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest(".ltouch-reply-scan") as HTMLButtonElement | null;
    if (!button) return;
    void scanRepliesNow(button);
  });
  qs<HTMLButtonElement>("#ltouchPauseButton")?.addEventListener("click", () => void taskAction("pause"));
  qs<HTMLButtonElement>("#ltouchResumeButton")?.addEventListener("click", () => void taskAction("resume"));
  qs<HTMLButtonElement>("#ltouchStopButton")?.addEventListener("click", () => void taskAction("stop"));
  // 暂停中想发另一批线索：先收掉当前任务，表单重新变为可编辑（留在弹窗里，不打断操作）
  qs<HTMLButtonElement>("#ltouchNewButton")?.addEventListener("click", () => void taskAction("stop", { keepOpen: true }));
}

function qsaChannels() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("#appModal .ltouch-channel"));
}

function qsaPresets() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("#appModal .ltouch-preset"));
}

function qsaModes() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("#appModal .ltouch-mode"));
}

function qsaVars() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("#appModal .ltouch-var"));
}

async function createTask() {
  const button = qs<HTMLButtonElement>("#ltouchCreateButton");
  const interval = Math.max(1, Math.min(240, Number(qs<HTMLInputElement>("#ltouchInterval")?.value) || DEFAULT_INTERVAL));
  const template = qs<HTMLTextAreaElement>("#ltouchTemplate")?.value.trim() || "";
  const emailSubject = qs<HTMLInputElement>("#ltouchEmailSubject")?.value.trim() || "";
  if (!template) {
    toast("先把消息模板写上", "error");
    return;
  }
  if (policyUsesEmail(previewPolicy) && !emailSubject) {
    toast("走邮件的任务要写邮件主题", "error");
    return;
  }
  // 发哪几条 = 右侧名单里当前勾着的那些（被「已联系 / 已跟进」挡掉又勾回来的算强制发）
  const selectedIds = readyTargets().map((target) => target.leadId);
  const forcedIds = forcedLeadIds();
  if (!selectedIds.length) {
    toast("右侧名单里一条都没勾，勾上要发的线索再试", "error");
    return;
  }
  // 选了「每条单独写」却还没生成：拦住，别让任务静默退化成模板（用户会以为发的是定制稿）
  if (sendMode === "ai" && !aiDrafts.size) {
    toast("先点「✨ 生成专属话术」，再创建任务", "error");
    return;
  }
  const drafts = sendMode === "ai" ? [...aiDrafts.entries()].map(([leadId, draft]) => ({ leadId, message: draft.message })) : [];
  const idleLabel = button?.dataset.label || "创建并开始";
  setButtonPending(button, true, idleLabel, "创建中…");
  try {
    const result = await api<{ task: TouchTask; items: TouchItem[]; pendingCount: number; skippedCount: number; draftedCount?: number }>(
      "/api/lead-touch/tasks",
      {
        method: "POST",
        body: JSON.stringify({
          leadIds: selectedIds,
          // 被默认取消勾选、用户又亲手勾回来的：照发
          forceLeadIds: forcedIds,
          intervalMinutes: interval,
          channelPolicy: previewPolicy,
          template,
          emailSubject,
          skipFollowed: previewSkipFollowed,
          // 只有「每条单独写」才带 AI 稿；统一模板模式一律不带，免得旧稿混进去
          drafts
        })
      }
    );
    activeTask = result.task;
    activeItems = result.items;
    previewPolicy = result.task.channelPolicy;
    persistActive(result.task.id);
    syncEntryButton();
    renderChannelState();
    startPolling(result.task.id);
    toast(
      `${policyLabel(result.task.channelPolicy)}：已排队 ${result.pendingCount} 条${result.skippedCount ? `（跳过 ${result.skippedCount} 条）` : ""}${result.draftedCount ? `，其中 ${result.draftedCount} 条用 AI 专属话术` : ""}，${interval} 分钟一条，正在后台发送`,
      "success"
    );
  } catch (error) {
    toast(error instanceof Error ? error.message : "创建触达任务失败", "error");
  } finally {
    setButtonPending(button, false, idleLabel, "创建中…");
    renderNow();
  }
}

async function taskAction(action: "pause" | "resume" | "stop", options: { keepOpen?: boolean } = {}) {
  if (!activeTask) return;
  const label = action === "pause" ? "暂停" : action === "resume" ? "继续" : "停止";
  const id = activeTask.id;
  try {
    const data = await api<{ task: TouchTask; items: TouchItem[] }>(`/api/lead-touch/tasks/${id}/${action}`, { method: "POST" });
    activeTask = data.task;
    activeItems = data.items;
    if (action === "stop") {
      activeTask = null;
      activeItems = [];
      persistActive("");
      stopPolling();
      window.dispatchEvent(new CustomEvent("gj:lead-touch-done"));
    } else {
      persistActive(id);
      startPolling(id);
    }
    syncEntryButton();
    renderModalProgress();
    renderTemplatePreview();
    toast(
      action === "pause"
        ? "已暂停，剩余的不会再发"
        : action === "resume"
          ? "已继续，马上发下一条"
          : options.keepOpen ? "当前任务已停止，可以配置新任务了" : "任务已停止",
      "success"
    );
  } catch (error) {
    toast(error instanceof Error ? error.message : `${label}失败`, "error");
  }
}

/** 进页面时的接续：服务端还有在跑的任务就挂上去轮询 */
export async function hydrateLeadTouch() {
  try {
    const data = await api<{ active: TouchTask | null }>("/api/lead-touch/tasks");
    if (data.active) {
      activeTask = data.active;
      persistActive(data.active.id);
      startPolling(data.active.id);
      void pollOnce(data.active.id);
    } else {
      activeTask = null;
      activeItems = [];
      persistActive("");
    }
  } catch {
    // 未登录 / 档位不支持：静默，等用户点按钮时再提示
  }
  syncEntryButton();
}

export function bindLeadTouchEvents() {
  void hydrateLeadTouch();
}
