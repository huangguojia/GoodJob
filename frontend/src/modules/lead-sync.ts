/**
 * 线索同步（Skill + Agent）。
 *
 * 交互：线索页「同步线索」→ 配置弹窗（左配置 / 右本次同步 + 历史）→ 立即同步。
 *
 * 状态归属是「页面级」而不是「弹窗级」：派单成功后由模块自己轮询到结束，
 * 关掉弹窗、切到别的视图、刷新页面都不会丢进度——
 * 入口按钮就地变成「同步中 · 已用时」，跑完再弹结果并刷新线索列表。
 */
import { openModal } from "../prototype-api";
import { qs } from "./shared";
import { api, setButtonPending, toast } from "./ui";

type AdapterId = "workbuddy" | "codex" | "muse" | "antigravity" | "";

const ADAPTER_LABELS: Record<string, string> = {
  workbuddy: "WorkBuddy CLI",
  codex: "Codex CLI",
  muse: "Muse Code",
  antigravity: "Antigravity CLI"
};

const SKILL_SUGGESTIONS = ["lxing", "lfind", "lstarttalk", "lcompare"];

interface LeadSyncSettings {
  skillName: string;
  adapter: string;
  sourceLabel: string;
  limit: number;
  runnerId: string;
  updatedAt: string;
}

interface LeadSyncRun {
  id: string;
  status: "running" | "succeeded" | "failed";
  adapter: string;
  engine: string;
  skillName: string;
  sourceLabel: string;
  synced: number;
  duplicates: number;
  skipped: number;
  notes: string;
  errorMessage: string;
  createdAt: string;
  finishedAt: string;
}

interface EngineSettings {
  settings?: { cliAdapter?: string };
  adapters?: string[];
  adapterAvailability?: Record<string, boolean>;
}

/** 正在跑的作业存在 localStorage：刷新页面、切走再回来都能接上同一台作业 */
const ACTIVE_RUN_KEY = "gj.lead-sync.active-run";
const POLL_INTERVAL_MS = 3_000;

let pollTimer: number | null = null;
let activeRunId = "";
let runStartedAt = 0;
let pollFailures = 0;

function stopPolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPollingLoop() {
  stopPolling();
  pollTimer = window.setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
}

function persistActiveRun(id: string, startedAt: number) {
  try {
    if (id) localStorage.setItem(ACTIVE_RUN_KEY, JSON.stringify({ id, startedAt }));
    else localStorage.removeItem(ACTIVE_RUN_KEY);
  } catch {
    // 隐身模式写不进去：只影响刷新后续接，不影响本次会话
  }
}

function readPersistedActiveRun(): { id: string; startedAt: number } | null {
  try {
    const raw = localStorage.getItem(ACTIVE_RUN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown; startedAt?: unknown };
    const id = typeof parsed?.id === "string" ? parsed.id : "";
    if (!id) return null;
    const startedAt = Number(parsed?.startedAt);
    return { id, startedAt: Number.isFinite(startedAt) && startedAt > 0 ? startedAt : Date.now() };
  } catch {
    return null;
  }
}

function modalOpen() {
  return Boolean(document.querySelector("#appModal.active #leadSyncRunPanel"));
}

/**
 * 入口按钮就是后台进度牌：同步在跑时一直显示「同步中 · 已用时」。
 * 注意不能复用 setButtonPending —— 它是 textContent 赋值，会把按钮里的 svg 图标一起清掉。
 */
function renderEntryButton() {
  const button = qs<HTMLButtonElement>("#leadSyncButton");
  if (!button) return;
  const running = Boolean(activeRunId);
  const label = button.querySelector("span");
  if (label) label.textContent = running ? `同步中 · ${elapsedText()}` : "同步线索";
  button.classList.toggle("is-syncing", running);
  if (running) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  button.title = running
    ? `同步在后台进行（已用时 ${elapsedText()}），点击查看进度`
    : "按指定的 Skill 与 Agent 拉取线索";
}

/** 弹窗里的「立即同步」：有作业在跑就锁住，避免同一时刻开两条 */
function renderRunButton() {
  const button = qs<HTMLButtonElement>("#leadSyncRunButton");
  if (!button) return;
  const running = Boolean(activeRunId);
  button.disabled = running;
  button.classList.toggle("is-loading", running);
  if (running) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  button.textContent = running ? "同步进行中…" : "立即同步";
}

function trackRun(id: string, startedAt = Date.now()) {
  activeRunId = id;
  runStartedAt = startedAt;
  pollFailures = 0;
  persistActiveRun(id, startedAt);
  renderEntryButton();
  renderRunButton();
  startPollingLoop();
  void pollOnce();
}

function clearRun() {
  stopPolling();
  activeRunId = "";
  runStartedAt = 0;
  pollFailures = 0;
  persistActiveRun("", 0);
  renderEntryButton();
  renderRunButton();
}

function fmtTime(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function elapsedText() {
  if (!runStartedAt) return "";
  const seconds = Math.max(0, Math.round((Date.now() - runStartedAt) / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function statusBadge(status: string) {
  if (status === "succeeded") return `<span class="lsync-badge is-ok">已完成</span>`;
  if (status === "failed") return `<span class="lsync-badge is-bad">失败</span>`;
  if (status === "running") return `<span class="lsync-badge is-live"><i></i>执行中</span>`;
  return `<span class="lsync-badge">待开始</span>`;
}

function stepsHtml(status: "idle" | "running" | "succeeded" | "failed") {
  const done = (label: string, note: string) => `<li class="is-done"><span class="lsync-step-dot"></span><div><strong>${label}</strong><small>${note}</small></div></li>`;
  const active = (label: string, note: string) => `<li class="is-active"><span class="lsync-step-dot"></span><div><strong>${label}</strong><small>${note}</small></div></li>`;
  const pending = (label: string, note: string) => `<li><span class="lsync-step-dot"></span><div><strong>${label}</strong><small>${note}</small></div></li>`;
  if (status === "idle") {
    return `${pending("派发给本机 Runner", "任务进入队列")}${pending("Agent 执行 Skill", "按配置取数并核实")}${pending("线索去重入库", "写入后即时出现在列表")}`;
  }
  if (status === "running") {
    return `${done("派发给本机 Runner", "任务已被接收")}${active("Agent 执行 Skill", "正在取数，通常 30 秒到 3 分钟")}${pending("线索去重入库", "完成后自动写入")}`;
  }
  if (status === "failed") {
    return `${done("派发给本机 Runner", "任务已被接收")}<li class="is-error"><span class="lsync-step-dot"></span><div><strong>Agent 执行 Skill</strong><small>执行失败，详见右侧说明</small></div></li>${pending("线索去重入库", "未执行")}`;
  }
  return `${done("派发给本机 Runner", "任务已被接收")}${done("Agent 执行 Skill", "Skill 已返回结果")}${done("线索去重入库", "已写入处理中列表")}`;
}

function runSummaryHtml(run: LeadSyncRun | null) {
  if (!run) {
    return `<div class="lsync-empty"><strong>还没有同步记录</strong><span>配置好 Skill 与 Agent 后点「立即同步」。</span></div>`;
  }
  if (run.status === "running") {
    return `<div class="lsync-live"><span class="lsync-pulse"></span><div><strong>同步进行中</strong><small>已用时 ${elapsedText()} · ${run.engine || ADAPTER_LABELS[run.adapter] || "Agent"}</small></div></div>`;
  }
  if (run.status === "failed") {
    return `<div class="lsync-failed"><strong>本次同步失败</strong><span>${run.errorMessage || "Agent 未返回可用结果"}</span></div>`;
  }
  return `<div class="lsync-result">
    <div class="lsync-result-main"><strong>${run.synced}</strong><span>条新线索已入库</span></div>
    <div class="lsync-result-meta"><span>重复 ${run.duplicates}</span><span>跳过 ${run.skipped}</span><span>${fmtTime(run.finishedAt || run.createdAt)}</span></div>
    ${run.notes ? `<p class="lsync-notes">${run.notes}</p>` : ""}
  </div>`;
}

function renderRunPanel(run: LeadSyncRun | null) {
  const box = qs<HTMLElement>("#leadSyncRunPanel");
  if (!box) return;
  box.innerHTML = runSummaryHtml(run);
  const steps = qs<HTMLElement>("#leadSyncSteps");
  if (steps) steps.innerHTML = stepsHtml(run ? run.status : "idle");
  const badge = qs<HTMLElement>("#leadSyncStatusBadge");
  if (badge) badge.innerHTML = run ? statusBadge(run.status) : `<span class="lsync-badge">待开始</span>`;
}

function historyHtml(runs: LeadSyncRun[]) {
  if (!runs.length) return `<div class="lsync-history-empty">还没有同步记录</div>`;
  return runs.map((run) => `
    <div class="lsync-history-row">
      <span class="lsync-history-dot is-${run.status}"></span>
      <div class="lsync-history-main"><strong>${run.skillName || "未命名 Skill"}</strong><small>${fmtTime(run.createdAt)} · ${run.engine || ADAPTER_LABELS[run.adapter] || "Agent"}</small></div>
      <span class="lsync-history-count">${run.status === "succeeded" ? `+${run.synced}` : run.status === "failed" ? "失败" : "…"}</span>
    </div>`).join("");
}

function renderHistory(runs: LeadSyncRun[]) {
  const box = qs<HTMLElement>("#leadSyncHistory");
  if (box) box.innerHTML = historyHtml(runs);
}

async function loadRuns(): Promise<LeadSyncRun[]> {
  try {
    const data = await api<{ runs: LeadSyncRun[] }>("/api/lead-sync/runs");
    return data.runs || [];
  } catch {
    return [];
  }
}

function agentOptionsHtml(engine: EngineSettings | null, selected: string) {
  const availability = engine?.adapterAvailability || {};
  const teamDefault = engine?.settings?.cliAdapter || "";
  const adapters = engine?.adapters || ["workbuddy", "codex", "muse", "antigravity"];
  const options = [`<option value="">跟随团队设置${teamDefault ? `（${ADAPTER_LABELS[teamDefault] || teamDefault}）` : ""}</option>`];
  for (const adapter of adapters) {
    const online = availability[adapter] !== false;
    options.push(`<option value="${adapter}" ${adapter === selected ? "selected" : ""}>${ADAPTER_LABELS[adapter] || adapter}${online ? "" : "（当前不在线）"}</option>`);
  }
  return options.join("");
}

function skillOptionsHtml() {
  return SKILL_SUGGESTIONS.map((name) => `<option value="${name}"></option>`).join("");
}

export async function openLeadSyncModal() {
  const [settingsResult, engineResult, runs] = await Promise.all([
    api<{ settings: LeadSyncSettings; saved: boolean }>("/api/lead-sync/settings").catch(() => null),
    api<EngineSettings>("/api/ai-engine/settings").catch(() => null),
    loadRuns()
  ]);
  // 以服务端为准：最近一条还在跑就接管过来（换标签页、清过 localStorage 也能接上）
  const runningRun = runs.find((run) => run.status === "running") || null;
  if (runningRun) {
    if (activeRunId !== runningRun.id) {
      activeRunId = runningRun.id;
      runStartedAt = new Date(runningRun.createdAt).getTime() || Date.now();
      persistActiveRun(activeRunId, runStartedAt);
    }
    startPollingLoop();
  } else if (activeRunId) {
    clearRun();
  }
  renderEntryButton();
  const settings: LeadSyncSettings = settingsResult?.settings || {
    skillName: "", adapter: "", sourceLabel: "Skill 同步", limit: 50, runnerId: "", updatedAt: ""
  };
  const body = `
    <div class="lsync">
      <div class="lsync-grid">
        <section class="lsync-pane">
          <header class="lsync-pane-head">
            <span class="lsync-index">01</span>
            <div><strong>同步配置</strong><small>Skill 负责取数，CRM 负责去重入库</small></div>
          </header>
          <label class="lsync-field">
            <span>Skill 同步名称 <em>必填</em></span>
            <input id="leadSyncSkillInput" list="leadSyncSkillList" value="${settings.skillName}" placeholder="例如 lxing（星谷云）" autocomplete="off" />
            <datalist id="leadSyncSkillList">${skillOptionsHtml()}</datalist>
            <small>填本机已安装的 skill 名称，Agent 会按它执行取数</small>
          </label>
          <label class="lsync-field">
            <span>执行 Agent</span>
            <select id="leadSyncAgentSelect">${agentOptionsHtml(engineResult, settings.adapter)}</select>
            <small id="leadSyncAgentHint">只影响本次派单，不写回团队设置</small>
          </label>
          <div class="lsync-field-row">
            <label class="lsync-field"><span>来源标签</span><input id="leadSyncSourceInput" value="${settings.sourceLabel || "Skill 同步"}" maxlength="80" /></label>
            <label class="lsync-field"><span>单次上限</span><input id="leadSyncLimitInput" type="number" min="1" max="200" value="${settings.limit || 50}" /></label>
          </div>
          <div class="lsync-hint">
            <span class="lsync-hint-mark">i</span>
            <span>重复线索按公司 + 邮箱生成稳定编号，重复同步不会翻倍；已存在但信息更全的记录不会被覆盖。</span>
          </div>
        </section>
        <aside class="lsync-pane lsync-run-pane">
          <header class="lsync-pane-head">
            <span class="lsync-index">02</span>
            <div><strong>本次同步</strong><small>同一时刻只允许一个同步在跑</small></div>
          </header>
          <div class="lsync-run-head"><div id="leadSyncRunPanel"></div><div id="leadSyncStatusBadge"></div></div>
          <ol class="lsync-steps" id="leadSyncSteps"></ol>
          <div class="lsync-history-head">最近同步</div>
          <div class="lsync-history" id="leadSyncHistory"></div>
          <p class="lsync-footnote">Agent 由本机 Runner 执行；任务长时间停在「执行中」时，先确认 Runner 在线、CLI 已登录。</p>
        </aside>
      </div>
    </div>`;
  const foot = `
    <button class="btn" data-modal-close type="button">关闭</button>
    <button class="btn" id="leadSyncSaveButton" type="button">保存配置</button>
    <button class="btn primary" id="leadSyncRunButton" type="button">立即同步</button>`;
  openModal("同步线索", body, foot, {
    modalClass: "lead-sync-modal",
    description: "按指定的 Skill 与 Agent 拉取线索；重复线索自动去重"
  });
  // 有在跑的就显示进行中；否则显示上一次结果（而不是永远「待开始」）
  renderRunPanel(runningRun ? { ...runningRun, status: "running" } : runs[0] || null);
  renderHistory(runs);
  renderRunButton();

  qs<HTMLButtonElement>("#leadSyncSaveButton")?.addEventListener("click", () => void saveSettings());
  qs<HTMLButtonElement>("#leadSyncRunButton")?.addEventListener("click", () => void startRun());
}

function readForm(): LeadSyncSettings | null {
  const skillName = qs<HTMLInputElement>("#leadSyncSkillInput")?.value.trim() || "";
  if (!skillName) {
    toast("请先填写 Skill 同步名称", "error");
    qs<HTMLInputElement>("#leadSyncSkillInput")?.focus();
    return null;
  }
  return {
    skillName,
    adapter: qs<HTMLSelectElement>("#leadSyncAgentSelect")?.value || "",
    sourceLabel: qs<HTMLInputElement>("#leadSyncSourceInput")?.value.trim() || "Skill 同步",
    limit: Math.min(200, Math.max(1, Number(qs<HTMLInputElement>("#leadSyncLimitInput")?.value) || 50)),
    runnerId: "",
    updatedAt: ""
  };
}

async function saveSettings(silent = false) {
  const settings = readForm();
  if (!settings) return;
  const button = qs<HTMLButtonElement>("#leadSyncSaveButton");
  setButtonPending(button, true, "保存配置", "保存中…");
  try {
    await api("/api/lead-sync/settings", { method: "PUT", body: JSON.stringify(settings) });
    if (!silent) toast("同步配置已保存", "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "保存失败", "error");
  } finally {
    setButtonPending(button, false, "保存配置", "保存中…");
  }
}

async function startRun() {
  const settings = readForm();
  if (!settings) return;
  if (activeRunId) {
    toast("已有同步在进行中，等它跑完再派下一条", "info");
    return;
  }
  const button = qs<HTMLButtonElement>("#leadSyncRunButton");
  setButtonPending(button, true, "立即同步", "派单中…");
  try {
    await saveSettings(true);
    const result = await api<{ pending?: boolean; engineJob?: { id: string }; leadSync?: LeadSyncRun }>("/api/lead-sync/run", {
      method: "POST",
      body: JSON.stringify(settings)
    });
    if (result.leadSync) {
      // 请求内就跑完了（<5 秒），没有后台作业可跟
      const inline = result.leadSync as unknown as Record<string, unknown>;
      await completeRun({
        ...emptyRun("inline"),
        status: "succeeded",
        synced: Number(inline.synced || 0),
        duplicates: Number(inline.duplicates || 0),
        skipped: Number(inline.skipped || 0),
        notes: String(inline.notes || ""),
        finishedAt: new Date().toISOString()
      });
      return;
    }
    const id = result.engineJob?.id || "";
    if (!id) throw new Error("派单未返回任务编号");
    // 从这里开始进度归模块管：关弹窗、换视图都不影响
    trackRun(id);
    renderRunPanel({ ...emptyRun(id), status: "running" });
    toast("已派给本机 Runner，后台执行中", "info");
  } catch (error) {
    toast(error instanceof Error ? error.message : "同步派单失败", "error");
    runStartedAt = 0;
  } finally {
    // 派单结束就还按钮，真正的「进行中」状态由 renderRunButton 决定
    setButtonPending(button, false, "立即同步", "派单中…");
    renderRunButton();
  }
}

function emptyRun(id: string): LeadSyncRun {
  return {
    id, status: "running", adapter: "", engine: "", skillName: "", sourceLabel: "",
    synced: 0, duplicates: 0, skipped: 0, notes: "", errorMessage: "",
    createdAt: new Date().toISOString(), finishedAt: ""
  };
}

async function pollOnce() {
  const id = activeRunId;
  if (!id) {
    stopPolling();
    return;
  }
  try {
    const data = await api<{ run: LeadSyncRun; leadSync: Record<string, unknown> | null }>(`/api/lead-sync/runs/${id}`);
    if (activeRunId !== id) return; // 期间被别的作业接管了，这一轮作废
    pollFailures = 0;
    const run = data.run;
    if (run.status === "running") {
      renderEntryButton(); // 刷新按钮上的已用时
      if (modalOpen()) {
        renderRunPanel({ ...run, status: "running" });
        const steps = qs<HTMLElement>("#leadSyncSteps");
        if (steps) steps.innerHTML = stepsHtml("running");
      }
      return;
    }
    await completeRun({
      ...run,
      synced: Number((data.leadSync as Record<string, unknown> | null)?.synced ?? run.synced ?? 0),
      duplicates: Number((data.leadSync as Record<string, unknown> | null)?.duplicates ?? run.duplicates ?? 0),
      skipped: Number((data.leadSync as Record<string, unknown> | null)?.skipped ?? run.skipped ?? 0),
      notes: String((data.leadSync as Record<string, unknown> | null)?.notes ?? run.notes ?? "")
    });
  } catch {
    // 网络抖动不终止同步，下一轮继续；但作业被清理/换账号后不能无限轮询
    pollFailures += 1;
    if (pollFailures >= 5) clearRun();
  }
}

async function completeRun(run: LeadSyncRun) {
  clearRun();
  if (modalOpen()) {
    renderRunPanel(run);
    renderHistory(await loadRuns());
  }
  if (run.status === "succeeded") {
    toast(run.synced > 0 ? `同步完成：新增 ${run.synced} 条线索` : "同步完成：没有新增线索", run.synced > 0 ? "success" : "info");
    window.dispatchEvent(new CustomEvent("gj:lead-sync-done"));
  } else if (run.status === "failed") {
    toast(run.errorMessage || "同步失败", "error");
  }
}

export function bindLeadSyncEvents() {
  const button = qs<HTMLButtonElement>("#leadSyncButton");
  if (!button) return;
  button.onclick = () => void openLeadSyncModal();
  renderEntryButton();
  // 刷新页面 / 重新进入应用后，把还在跑的那条接回来
  const persisted = readPersistedActiveRun();
  if (!persisted) return;
  activeRunId = persisted.id;
  runStartedAt = persisted.startedAt;
  renderEntryButton();
  startPollingLoop();
  void pollOnce();
}
