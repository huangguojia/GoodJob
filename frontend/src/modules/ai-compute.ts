/** 算力中心：算力健康、功能对照、最近调用。数据来自 GET /api/ai-compute/report。 */
import { api, toast } from "./ui";
import { capabilityTags, healthText, type ComputeOption } from "./compute-switch";

interface ComputeRow extends ComputeOption {
  enabled: boolean;
  hasKey: boolean;
  lastTestAt: string;
  lastTestMessage: string;
  webSearchStatus: string;
  health: ComputeOption["health"] & { calls: number; successes: number; failures: number; avgLatencyMs: number | null; lastOkAt: string; lastFailAt: string };
}

interface FeatureRow {
  key: string; name: string; group: string; mode: "interactive" | "background" | "mixed";
  onFailure: string; note: string; needs: string[]; gaps: string[];
  status: "ready" | "warn" | "down"; computeId: string; computeName: string; computeModel: string;
}

interface ComputeEventRow {
  at: string; configId: string; label: string; model: string; ok: boolean; latencyMs: number;
  error: string; feature: string; mode: "interactive" | "background" | "blocked" | "override";
}

interface Report {
  generatedAt: string;
  preferredId: string;
  summary: { computes: number; usable: number; calls24h: number; failures24h: number; successRate24h: number | null; pendingConfirmations24h: number; backgroundCalls24h: number };
  computes: ComputeRow[];
  features: FeatureRow[];
  engine: { researchSource: string; emailSource: string; cliAdapter: string } | null;
  events: ComputeEventRow[];
}

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"\x27]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "\x27": "&#39;" }[ch]!));
const NEED_LABEL: Record<string, string> = { vision: "识图", webSearch: "联网搜索", tools: "工具调用" };

let report: Report | null = null;
let loading = false;
let bound = false;

function root() { return document.getElementById("aiComputeRoot"); }

function timeText(iso: string) {
  if (!iso) return "—";
  const diff = Date.now() - Date.parse(iso);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(iso).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

function clockText(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function seconds(ms: number | null) {
  if (ms === null) return "—";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function kpis(data: Report) {
  const s = data.summary;
  const rate = s.successRate24h;
  return `<div class="acx-kpis">
    <div class="acx-kpi ${s.usable ? "" : "is-bad"}"><span>可用算力</span><b>${s.usable}<small>/ ${s.computes}</small></b></div>
    <div class="acx-kpi"><span>近 24 小时调用</span><b>${s.calls24h}</b></div>
    <div class="acx-kpi ${rate === null ? "" : rate >= 90 ? "is-good" : rate >= 60 ? "is-warn" : "is-bad"}"><span>成功率</span><b>${rate === null ? "—" : `${rate}<small>%</small>`}</b></div>
    <div class="acx-kpi ${s.failures24h ? "is-bad" : ""}"><span>失败次数</span><b>${s.failures24h}</b></div>
    <div class="acx-kpi ${s.pendingConfirmations24h ? "is-warn" : ""}"><span>等待你确认切换</span><b>${s.pendingConfirmations24h}</b></div>
  </div>`;
}

function computeCard(row: ComputeRow) {
  const usable = row.enabled && row.hasKey;
  const health = healthText(row.health, row.lastTestStatus);
  const dot = !usable ? "" : health.cls.replace("is-idle", "");
  const rate = row.health.successRate;
  const barClass = rate === null ? "" : rate >= 90 ? "" : rate >= 60 ? "is-warn" : "is-bad";
  const showError = row.health.status !== "ok" && (row.health.lastError || (row.lastTestStatus === "failed" ? row.lastTestMessage : ""));
  return `<article class="acx-card ${row.preferred ? "is-preferred" : ""} ${usable ? "" : "is-off"}">
    <div class="acx-card-top"><span class="acx-dot ${dot}"></span><span class="acx-card-name" title="${esc(row.name)}">${esc(row.name)}</span>
      ${row.preferred ? `<span class="acx-badge">首选</span>` : ""}
      ${!row.enabled ? `<span class="acx-badge is-muted">未启用</span>` : !row.hasKey ? `<span class="acx-badge is-muted">缺 API Key</span>` : ""}</div>
    <div class="acx-model" title="${esc(row.provider)} · ${esc(row.model)}">${esc(row.provider)} · ${esc(row.model)}</div>
    <div class="gjcs-tags">${capabilityTags(row)}${row.protocol === "openai-compatible" && !row.capabilities.webSearch ? `<span class="gjcs-tag">${row.webSearchStatus === "failed" || row.webSearchStatus === "unsupported" ? "不支持联网" : "联网未测试"}</span>` : ""}</div>
    <div class="acx-meter">
      <div class="acx-meter-stats"><span>近 24 小时 <b>${row.health.calls}</b> 次</span><span class="gjcs-health ${health.cls}" style="padding:1px 8px">${health.text}</span></div>
      <div class="acx-meter-bar"><i class="${barClass}" style="width:${rate === null ? 0 : Math.max(4, rate)}%"></i></div>
      <div class="acx-meter-stats"><span>平均耗时 <b>${seconds(row.health.avgLatencyMs)}</b></span><span>最近成功 <b>${timeText(row.health.lastOkAt)}</b></span></div>
    </div>
    ${showError ? `<div class="acx-error">${esc(String(showError).slice(0, 180))}</div>` : ""}
    <div class="acx-card-foot">
      ${row.preferred
        ? `<button class="acx-btn" type="button" data-acx="unprefer">取消首选</button>`
        : `<button class="acx-btn is-primary" type="button" data-acx="prefer" data-id="${esc(row.id)}" ${usable ? "" : "disabled"}>设为首选</button>`}
      <button class="acx-btn" type="button" data-acx="test" data-id="${esc(row.id)}" ${usable ? "" : "disabled"}>测试连通</button>
    </div>
  </article>`;
}

function featureTable(data: Report) {
  const groups = new Map<string, FeatureRow[]>();
  for (const row of data.features) groups.set(row.group, [...(groups.get(row.group) || []), row]);
  const body = [...groups.entries()].map(([group, rows]) => `
    <tr class="acx-group"><td colspan="5">${esc(group)}</td></tr>
    ${rows.map((row) => {
      const chip = row.status === "ready" ? `<span class="acx-chip is-ok">就绪</span>`
        : row.status === "warn" ? `<span class="acx-chip is-warn">需留意</span>` : `<span class="acx-chip is-bad">不可用</span>`;
      const gapText = row.gaps.length && row.computeId ? `<span class="acx-note">当前算力缺少：${row.gaps.map((g) => NEED_LABEL[g] || g).join("、")}</span>` : "";
      const mode = row.mode === "interactive" ? `<span class="acx-mode is-ui">界面操作</span>` : row.mode === "background" ? `<span class="acx-mode">后台任务</span>` : `<span class="acx-mode is-ui">界面 + 后台</span>`;
      return `<tr>
        <td><span class="acx-fname">${esc(row.name)}</span>${row.note ? `<span class="acx-note">${esc(row.note)}</span>` : ""}</td>
        <td>${row.computeId ? `<span class="acx-compute">${esc(row.computeName)}</span><span class="acx-note">${esc(row.computeModel)}</span>` : `<span class="acx-compute is-none">未配置可用算力</span>`}${gapText}</td>
        <td>${mode}</td>
        <td>${esc(row.onFailure)}</td>
        <td>${chip}</td></tr>`;
    }).join("")}`).join("");
  return `<div class="acx-panel acx-table-wrap"><table class="acx-table">
    <thead><tr><th style="width:24%">功能</th><th style="width:22%">当前使用的算力</th><th>运行方式</th><th style="width:30%">主算力不可用时</th><th>状态</th></tr></thead>
    <tbody>${body}</tbody></table></div>`;
}

function eventList(data: Report) {
  if (!data.events.length) {
    return `<div class="acx-panel"><div class="acx-empty"><b>还没有调用记录</b>使用开发信、背调、翻译等 AI 功能后，这里会实时记录用了哪条算力、是否成功。</div></div>`;
  }
  const chipFor = (event: ComputeEventRow) => event.mode === "blocked" ? `<span class="acx-chip is-warn">等待确认</span>`
    : !event.ok ? `<span class="acx-chip is-bad">失败</span>`
    : event.mode === "override" ? `<span class="acx-chip is-ok">已切换</span>`
    : event.mode === "background" ? `<span class="acx-chip is-idle">后台成功</span>` : `<span class="acx-chip is-ok">成功</span>`;
  return `<div class="acx-panel acx-events">${data.events.slice(0, 25).map((event) => `
    <div class="acx-event"><time title="${esc(new Date(event.at).toLocaleString("zh-CN"))}">${clockText(event.at)}</time>
      <div class="acx-event-main"><b>${esc(event.feature)}</b> <span>· ${esc(event.label)}${event.ok ? ` · ${seconds(event.latencyMs)}` : ""}</span>
        ${!event.ok && event.error ? `<p title="${esc(event.error)}">${esc(event.error)}</p>` : ""}</div>
      ${chipFor(event)}</div>`).join("")}</div>`;
}

function render() {
  const el = root();
  if (!el || !report) return;
  const data = report;
  const engine = data.engine
    ? `<span class="acx-engine">团队引擎：背调 <b>${esc(data.engine.researchSource)}</b> · 开发信 <b>${esc(data.engine.emailSource)}</b> · 本机 CLI <b>${esc(data.engine.cliAdapter)}</b></span>`
    : "";
  el.innerHTML = `
    <section class="acx-hero">
      <div><h2>算力中心</h2><p>每个 AI 功能现在用哪条算力、是否健康、不可用时怎么处理，都在这里。主算力出问题时系统不会自动切换，会先问你。</p></div>
      <div class="acx-hero-actions">
        <button class="acx-hbtn" type="button" data-acx="refresh">刷新</button>
        <button class="acx-hbtn is-primary" type="button" data-acx="config">管理 AI 配置</button>
      </div>
    </section>
    <div class="acx-rule"><span class="acx-rule-icon"><svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.6-2.8 8.2-7 10-4.2-1.8-7-5.4-7-10V6l7-3Z"/><path d="M9 12l2 2 4-4"/></svg></span>
      <div><b>切换必须由你确认。</b>界面操作里主算力调不通时，系统会暂停并弹窗，列出其他可用算力让你选，点「切换并重试」才会换。
      「设为首选」后，所有勾选了对应用途的功能都会优先使用它。后台任务（定时搜客、跟进摘要）没人可以确认，按原有逻辑运行，结果都记在下方。</div></div>
    ${kpis(data)}
    <section class="acx-section">
      <div class="acx-section-head"><h3>我的算力</h3><span>健康度按近 24 小时实际调用统计 · 更新于 ${clockText(data.generatedAt)}</span></div>
      ${data.computes.length
        ? `<div class="acx-grid">${data.computes.map(computeCard).join("")}</div>`
        : `<div class="acx-panel"><div class="acx-empty"><b>还没有配置算力</b>到「AI 配置」添加一个模型（OpenAI 兼容 / Anthropic / Gemini 均可），AI 功能就能使用。<br><br><button class="acx-btn is-primary" type="button" data-acx="config">去添加</button></div></div>`}
    </section>
    <section class="acx-section">
      <div class="acx-section-head"><h3>功能与算力对照</h3>${engine}</div>
      ${featureTable(data)}
    </section>
    <section class="acx-section">
      <div class="acx-section-head"><h3>最近调用</h3><span>近 24 小时后台调用 ${data.summary.backgroundCalls24h} 次 · 服务重启后重新统计</span></div>
      ${eventList(data)}
    </section>`;
}

async function load(silent = false) {
  if (loading) return;
  loading = true;
  try {
    report = await api<Report>("/api/ai-compute/report");
    render();
  } catch (error) {
    if (!silent) toast(error instanceof Error ? error.message : "算力报告加载失败", "error");
    const el = root();
    if (el && !report) el.innerHTML = `<div class="acx-panel"><div class="acx-empty"><b>报告加载失败</b>${esc(error instanceof Error ? error.message : "请稍后重试")}<br><br><button class="acx-btn" type="button" data-acx="refresh">重试</button></div></div>`;
  } finally {
    loading = false;
  }
}

async function setPreferred(id: string) {
  try {
    await api("/api/ai-compute/preferred", { method: "POST", body: JSON.stringify({ id: id || null }) });
    toast(id ? "已设为首选算力" : "已取消首选，按默认规则选择", "success");
    await load(true);
  } catch (error) {
    toast(error instanceof Error ? error.message : "设置失败", "error");
  }
}

async function testCompute(id: string, button: HTMLButtonElement) {
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "测试中…";
  try {
    const result = await api<{ ok: boolean; message: string }>("/api/tools/ai-config/test", { method: "POST", body: JSON.stringify({ id }) });
    toast(result.ok ? `连通正常：${result.message}` : `测试未通过：${result.message}`, result.ok ? "success" : "error");
  } catch (error) {
    toast(error instanceof Error ? error.message : "测试失败", "error");
  } finally {
    button.disabled = false;
    button.textContent = label;
    await load(true);
  }
}

export function initAiCompute() {
  const el = root();
  if (!el) return;
  if (!bound) {
    bound = true;
    el.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-acx]");
      if (!button || button.disabled) return;
      const action = button.dataset.acx;
      if (action === "refresh") void load();
      if (action === "prefer") void setPreferred(button.dataset.id || "");
      if (action === "unprefer") void setPreferred("");
      if (action === "test") void testCompute(button.dataset.id || "", button);
      if (action === "config") void import("../prototype-api").then((m) => m.activateNavView("ai-config"));
    });
  }
  void load(Boolean(report));
}
