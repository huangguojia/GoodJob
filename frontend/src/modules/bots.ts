import { qs, qsa, escapeHtml } from "./shared.js";
import { api, toast } from "./ui.js";
import { runUiAutopilot, type UiAutomationPlan } from "./bot-ui-autopilot.js";

interface BotItem {
  id: string;
  name: string;
  roleTitle: string;
  avatarText: string;
  avatarColor: string;
  tier: "commander" | "tier1" | "tier2";
  runtimeType: "api" | "cli";
  description: string;
  systemPrompt: string;
  apiConfig?: { baseUrl: string; apiKey: string; model: string; temperature: number };
  cliConfig?: { preset: string; command: string; args: string[]; timeoutMs: number };
  fallbackConfig?: { enabled: boolean; strategy: "crm_builtin" | "local_rule" | "secondary_api" };
  health?: { status: "healthy" | "degraded" | "offline" | "unchecked"; primaryOk: boolean; fallbackReady: boolean; latencyMs: number; detail: string; checkedAt: string };
  allowedTools: string[];
  assignedDomains?: string[];
  assignedCapabilityCount?: number;
  maxRiskLevel: "L0" | "L1" | "L2" | "L3";
  parentBotId?: string;
  enabled: boolean;
  stats: { runs: number; approvals: number; rejections: number; avgMs: number; candies?: number; slippers?: number };
}

interface CrmTool {
  id: string;
  name: string;
  category: string;
  riskLevel: "L0" | "L1" | "L2" | "L3";
  description: string;
}

interface CliRuntime {
  id: string;
  label: string;
  command: string;
  resolvedPath?: string;
  available: boolean;
  authState?: "ready" | "needs_auth" | "missing";
  version: string;
  installHint?: string;
  loginHint?: string;
}

interface WarRoomMsg {
  id: string;
  botId: string;
  botName: string;
  botTier: string;
  kind: string;
  content: string;
  elapsedMs?: number;
  createdAt: string;
}

interface HandoffItem {
  id: string;
  fromBotName: string;
  toBotName: string;
  taskGoal: string;
  verifiedFacts: string[];
  openRisks: string[];
  acceptanceCriteria: string[];
}

interface MissionParticipant {
  botId: string;
  botName: string;
  avatarText: string;
  avatarColor: string;
  tier: string;
  runtimeType: string;
  roleAction: string;
  elapsedMs: number;
  status: "waiting" | "working" | "done";
}

interface MissionItem {
  id: string;
  title: string;
  goal: string;
  customerId: string;
  customerName: string;
  complexity: string;
  enableRedBlue: boolean;
  status: string;
  participants?: MissionParticipant[];
  uiAction?: { type: "navigate"; view: string; label: string };
  uiPlan?: UiAutomationPlan;
  executionProvenance?: { tier: "platform_api" | "platform_ui" | "external_fallback"; badge: string; detail: string };
  blackboard: {
    facts: string[];
    artifacts: Array<{ type: string; title: string; content: string; fileName?: string; downloadUrl?: string; sizeBytes?: number }>;
    risks: string[];
    draftReply: string;
    quoteSummary: string;
    redTeamCritique?: string;
  };
  handoffs: HandoffItem[];
  warRoom: WarRoomMsg[];
  reworkCount: number;
  candies?: number;
  slippers?: number;
  createdAt: string;
}

interface ApprovalItem {
  id: string;
  missionId: string;
  botName: string;
  actionType: string;
  riskLevel: string;
  customerName: string;
  title: string;
  payload: { messageText: string; quoteAmountUsd?: number; summaryNote?: string };
  reviewScore: number;
  reviewNotes: string[];
  guardrailPassed: boolean;
  guardrailWarnings: string[];
  status: "pending" | "approved" | "rejected";
  decidedBy?: string;
  rejectReason?: string;
  createdAt: string;
}

interface SopStepItem {
  id: string;
  botId: string;
  botName: string;
  avatarText: string;
  avatarColor: string;
  runtimeType: "api" | "cli";
  deliverable: string;
  parallelWithPrev?: boolean;
}

interface SopWorkflowItem {
  id: string;
  name: string;
  icon: string;
  iconBg: string;
  description: string;
  enabled: boolean;
  triggerType: "whatsapp_inquiry" | "email_inquiry" | "schedule_daily" | "new_lead" | "manual";
  triggerLabel: string;
  triggerCondition: string;
  steps: SopStepItem[];
  reviewerBotId: string;
  reviewerBotName: string;
  redLines: string[];
  enableRedBlue: boolean;
  autonomyMode: "conservative" | "semi_auto" | "night_auto";
  runsCount: number;
}

interface DryRunResult {
  workflow: SopWorkflowItem;
  customerName: string;
  totalMs: number;
  reviewScore: number;
  guardrailPassed: boolean;
  trace: Array<{ step: string; detail: string; elapsedMs: number; ok: boolean }>;
  previewReply: string;
  redTeamHint: string;
}

interface OverviewData {
  bots: BotItem[];
  tools: CrmTool[];
  cliRuntimes: CliRuntime[];
  missions: MissionItem[];
  approvals: ApprovalItem[];
  workflows: SopWorkflowItem[];
  capabilitySummary?: {
    total: number;
    domains: Array<{ domain: string; domainLabel: string; total: number; readCount: number; writeCount: number; highRiskCount: number }>;
    lastLearnerReport?: { syncedAt: string; totalDiscovered: number; domainCount: number; newlyDiscoveredCount: number } | null;
  };
  pendingApprovals: number;
  customers: Array<{
    id: string;
    company: string;
    contact: string;
    country: string;
    stage: string;
    phone?: string;
    whatsapp?: string;
    waCount?: number;
    lastWaAt?: string;
  }>;
}

let initialized = false;
let currentData: OverviewData | null = null;
let activeMissionId = "";
let activeTab = "warroom";
let sopSubView: "library" | "studio" | "sandbox" = "library";
let activeSopId = "";
let lastDryRun: DryRunResult | null = null;
let crysOpinions: string[] = [];
let crysDraft: SopWorkflowItem | null = null;
let selectedCustomerId = "__all__";
let customerSearchKeyword = "";
let playbackTimer: number | null = null;
let playbackStep = -1; // -1 = show all completed; >= 0 = active animated step index

function buildMissionSquad(mission: MissionItem): MissionParticipant[] {
  if (Array.isArray(mission.participants) && mission.participants.length) {
    return mission.participants;
  }
  const seen = new Set<string>();
  const derived: MissionParticipant[] = [];
  for (const w of mission.warRoom || []) {
    if (w.botTier === "human" || w.botTier === "system" || seen.has(w.botName)) continue;
    seen.add(w.botName);
    derived.push({
      botId: w.botId,
      botName: w.botName,
      avatarText: w.botName.slice(0, 1),
      avatarColor: w.kind === "red_team" ? "#dc2626" : w.botTier === "commander" ? "#4f46e5" : w.botTier === "tier2" ? "#0f172a" : "#0284c7",
      tier: w.botTier,
      runtimeType: w.botName.includes("CLI") ? "cli" : "api",
      roleAction: w.kind === "dispatch" ? "任务拆解" : w.kind === "review_pass" ? "红线审核" : "协同执行",
      elapsedMs: w.elapsedMs || 40,
      status: "done"
    });
  }
  return derived;
}

function renderSquadStage(mission: MissionItem, activeIdx: number): void {
  const stage = qs<HTMLElement>("#bwLiveSquadStage");
  const track = qs<HTMLElement>("#bwSquadTrack");
  const head = qs<HTMLElement>("#bwSquadHeadline");
  const sub = qs<HTMLElement>("#bwSquadSub");
  const replayBtn = qs<HTMLButtonElement>("#bwReplayAnimBtn");
  if (!stage || !track) return;

  const squad = buildMissionSquad(mission);
  if (!squad.length) {
    stage.hidden = true;
    if (replayBtn) replayBtn.hidden = true;
    return;
  }
  stage.hidden = false;
  if (replayBtn) replayBtn.hidden = false;

  const isAnimating = activeIdx >= 0 && activeIdx < squad.length;
  if (head) {
    head.innerHTML = isAnimating
      ? `⚡ 本次参战 ${squad.length} 个 Bot · 正在干活：<span style="color:#4f46e5;">${escapeHtml(squad[activeIdx].botName)}</span>`
      : `✅ 本次共 ${squad.length} 个 Bot 参与协作 · 全部交接完成`;
  }
  if (sub) {
    const totalMs = squad.reduce((s, x) => s + (x.elapsedMs || 0), 0);
    sub.textContent = isAnimating ? `当前进度 ${activeIdx + 1} / ${squad.length}` : `累计执行 ${totalMs}ms`;
  }

  track.innerHTML = squad
    .map((p, idx) => {
      const state = isAnimating ? (idx < activeIdx ? "done" : idx === activeIdx ? "working" : "waiting") : "done";
      const statusHtml =
        state === "working"
          ? `<span style="color:#4f46e5;font-weight:700;">干活中<span class="bw-dots"><i></i><i></i><i></i></span></span>`
          : state === "done"
            ? `<span style="color:#059669;font-weight:600;">✓ ${p.elapsedMs || 30}ms</span>`
            : `<span style="color:#94a3b8;">待接力</span>`;
      const nodeHtml = `<div class="bw-squad-node is-${state}">
        <div class="bw-squad-ava-wrap">
          <span class="bw-msg-avatar" style="background:${escapeHtml(p.avatarColor)};width:30px;height:30px;font-size:11px;">${escapeHtml(p.avatarText)}</span>
        </div>
        <div style="min-width:0;">
          <div style="font-size:12px;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;">${escapeHtml(p.botName)}</div>
          <div style="font-size:10.5px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px;">${escapeHtml(p.roleAction)}</div>
          <div style="font-size:10.5px;margin-top:1px;">${statusHtml}</div>
        </div>
      </div>`;
      if (idx === squad.length - 1) return nodeHtml;
      const beamCls = isAnimating ? (idx < activeIdx ? "is-done" : idx === activeIdx ? "is-active" : "") : "is-done";
      return `${nodeHtml}<div class="bw-squad-beam ${beamCls}"></div>`;
    })
    .join("");
}

function startSquadPlayback(mission: MissionItem): void {
  if (playbackTimer) {
    window.clearInterval(playbackTimer);
    playbackTimer = null;
  }
  const squad = buildMissionSquad(mission);
  if (!squad.length) return;
  playbackStep = 0;
  renderAll();
  playbackTimer = window.setInterval(() => {
    playbackStep += 1;
    if (playbackStep >= squad.length) {
      if (playbackTimer) window.clearInterval(playbackTimer);
      playbackTimer = null;
      playbackStep = -1;
    }
    renderAll();
  }, 560);
}

async function botApi<T>(url: string, opts: RequestInit = {}): Promise<T> {
  return api(url, opts) as Promise<T>;
}

function tierLabel(tier: string): string {
  if (tier === "commander") return "总指挥";
  if (tier === "tier1") return "主管 / 审核";
  if (tier === "tier2") return "执行专员";
  if (tier === "human") return "老板插话";
  return "系统";
}

function tierBadgeClass(tier: string): string {
  if (tier === "commander") return "indigo";
  if (tier === "tier1") return "emerald";
  if (tier === "tier2") return "slate";
  if (tier === "human") return "amber";
  return "slate";
}

function riskBadgeClass(level: string): string {
  if (level === "L3") return "red";
  if (level === "L2") return "amber";
  if (level === "L1") return "indigo";
  return "emerald";
}

function fmtShortTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function switchTab(tab: string): void {
  activeTab = tab;
  qsa<HTMLButtonElement>("#bwTabs [data-bw-tab]").forEach((b) => b.classList.toggle("active", b.dataset.bwTab === tab));
  const map: Record<string, string> = {
    warroom: "#bwPanelWarroom",
    workflows: "#bwPanelWorkflows",
    registry: "#bwPanelRegistry",
    approvals: "#bwPanelApprovals"
  };
  Object.entries(map).forEach(([k, sel]) => {
    const el = qs<HTMLElement>(sel);
    if (el) el.hidden = k !== tab;
  });
}

function renderSopWorkflows(): void {
  if (!currentData) return;
  const workflows = currentData.workflows || [];
  const wfBadge = qs<HTMLElement>("#bwWfCountBadge");
  if (wfBadge) wfBadge.textContent = String(workflows.length);
  const box = qs<HTMLElement>("#bwSopContainer");
  if (!box) return;

  const modeLabel = (m: string) =>
    m === "conservative" ? "保守 · 我批准再发" : m === "semi_auto" ? "半自动 · 仅写档案" : "夜间自动值守";

  if (sopSubView === "sandbox" && lastDryRun) {
    const dr = lastDryRun;
    box.innerHTML = `<div class="bw-card" style="border-color:#a7f3d0;">
      <div style="padding:12px 16px;background:linear-gradient(90deg,#f0fdf4 0%,#f8fafc 100%);border-bottom:1px solid #dcfce7;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <span class="bw-badge emerald">🧪 模拟试跑完成 · 未向客户发送任何真实消息</span>
          <strong style="font-size:13.5px;color:#0f172a;">${escapeHtml(dr.workflow.name)} · 测试对象：${escapeHtml(dr.customerName)}</strong>
        </div>
        <div style="display:flex;gap:8px;">
          <button type="button" class="bw-btn" id="bwSopBackStudioBtn">← 返回编辑 SOP</button>
          <button type="button" class="bw-btn emerald" id="bwSopEnableAfterDryBtn">✓ 效果满意，开启此 SOP</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1.15fr 1fr;">
        <div style="padding:16px;border-right:1px solid #f1f5f9;display:flex;flex-direction:column;gap:10px;">
          <div style="font-size:12.5px;font-weight:700;color:#0f172a;">全链路推演轨迹（总耗时 ${dr.totalMs}ms · 审核 ${dr.reviewScore}/100）</div>
          ${dr.trace
            .map(
              (t) => `<div style="display:flex;gap:10px;padding:9px 11px;border-radius:10px;background:#fafbfd;border:1px solid #eef2f6;">
                <span style="width:20px;height:20px;border-radius:999px;background:#ecfdf5;color:#059669;border:1px solid #a7f3d0;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;flex-shrink:0;">✓</span>
                <div style="flex:1;">
                  <div style="display:flex;justify-content:space-between;font-size:12.5px;"><strong>${escapeHtml(t.step)}</strong><span style="color:#94a3b8;">${t.elapsedMs}ms</span></div>
                  <div style="font-size:12px;color:#64748b;margin-top:2px;">${escapeHtml(t.detail)}</div>
                </div>
              </div>`
            )
            .join("")}
        </div>
        <div style="padding:16px;background:#f8fafc;display:flex;flex-direction:column;gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:12.5px;color:#0f172a;">预览：将推送给你的待发草稿</strong>
            <span class="bw-badge indigo">风控 ${dr.reviewScore}/100</span>
          </div>
          <div style="background:#e3f8ec;border:1px solid rgba(16,185,129,.22);border-radius:14px 14px 4px 14px;padding:12px 14px;font-size:12.5px;line-height:1.58;color:#0f172a;white-space:pre-wrap;">${escapeHtml(dr.previewReply)}</div>
          ${dr.redTeamHint ? `<div style="padding:10px 12px;border-radius:10px;background:#fff1f2;border:1px solid #fecdd3;font-size:12px;color:#9f1239;line-height:1.5;">${escapeHtml(dr.redTeamHint)}</div>` : ""}
        </div>
      </div>
    </div>`;
    qs<HTMLButtonElement>("#bwSopBackStudioBtn")?.addEventListener("click", () => {
      sopSubView = "studio";
      renderSopWorkflows();
    });
    qs<HTMLButtonElement>("#bwSopEnableAfterDryBtn")?.addEventListener("click", async () => {
      if (!dr.workflow.enabled) {
        await botApi(`/api/bots/workflows/${encodeURIComponent(dr.workflow.id)}/toggle`, { method: "POST" });
      }
      toast(`已正式开启「${dr.workflow.name}」`, "success");
      sopSubView = "library";
      await refreshOverview();
    });
    return;
  }

  if (sopSubView === "studio") {
    const wf = workflows.find((w) => w.id === activeSopId) || workflows[0];
    if (!wf) {
      sopSubView = "library";
      renderSopWorkflows();
      return;
    }
    const triggers: Array<{ id: SopWorkflowItem["triggerType"]; title: string; sub: string }> = [
      { id: "whatsapp_inquiry", title: "💬 收到 WhatsApp 新询盘", sub: "包含 quote / price / 报价 / 型号" },
      { id: "email_inquiry", title: "📧 收到新询盘邮件", sub: "识别海外客户询价邮件" },
      { id: "schedule_daily", title: "⏰ 定时自动巡检", sub: "按日/周巡检沉睡商机与未读" },
      { id: "new_lead", title: "🕵️ 新建线索入库时", sub: "自动背调与破冰准备" },
      { id: "manual", title: "👆 仅手动一键触发", sub: "随时按需启动" }
    ];
    const modes: Array<{ id: SopWorkflowItem["autonomyMode"]; title: string; sub: string }> = [
      { id: "conservative", title: "🛡️ 保守（推荐）", sub: "全部放进「待我批准」，我点一下才发给客户" },
      { id: "semi_auto", title: "⚙️ 半自动", sub: "自动写跟进与草稿，仅对外发消息等我批" },
      { id: "night_auto", title: "🌙 夜间自动值守", sub: "评分 ≥ 90 且低风险时自动答疑，次日推战报" }
    ];

    box.innerHTML = `<div class="bw-card" style="padding:12px 16px;flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
      <div style="display:flex;align-items:center;gap:10px;">
        <button type="button" class="bw-btn" id="bwSopBackLibBtn">← 返回剧本库</button>
        <span style="width:32px;height:32px;border-radius:10px;background:${escapeHtml(wf.iconBg)};display:inline-flex;align-items:center;justify-content:center;font-size:16px;">${escapeHtml(wf.icon)}</span>
        <div>
          <strong style="font-size:14.5px;color:#0f172a;">${escapeHtml(wf.name)}</strong>
          <div style="font-size:11.5px;color:#64748b;">4 段乐高积木配置 · 点哪改哪 · 无需画复杂连线</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="bw-btn" id="bwSopStudioDryBtn">🧪 拿老客户试跑一遍（不真发）</button>
        <button type="button" class="bw-btn emerald" id="bwSopStudioSaveBtn">✓ 保存并${wf.enabled ? "保持开启" : "开启 SOP"}</button>
      </div>
    </div>

    <div class="bw-lego-grid">
      <!-- STEP 01 -->
      <div class="bw-stage-card">
        <div style="display:flex;justify-content:space-between;align-items:center;"><span class="bw-badge emerald">STEP 01</span><span class="bw-badge slate">触发器</span></div>
        <div><strong style="font-size:14px;">什么时候启动？</strong><div style="font-size:11.5px;color:#64748b;">满足条件自动唤醒总指挥</div></div>
        ${triggers
          .map(
            (tr) => `<button type="button" class="bw-opt-card ${wf.triggerType === tr.id ? "sel-green" : ""}" data-sop-trig="${tr.id}">
              <div style="font-size:12px;font-weight:700;color:#0f172a;">${tr.title}</div>
              <div style="font-size:11px;color:#64748b;margin-top:2px;">${tr.sub}</div>
            </button>`
          )
          .join("")}
      </div>

      <div class="bw-lego-beam"><div class="bw-squad-beam is-active" style="width:100%;"></div></div>

      <!-- STEP 02 -->
      <div class="bw-stage-card hl">
        <div style="display:flex;justify-content:space-between;align-items:center;"><span class="bw-badge indigo">STEP 02</span><span class="bw-badge indigo">Bot 接力棒</span></div>
        <div><strong style="font-size:14px;">派哪些 Bot 配合干活？</strong><div style="font-size:11.5px;color:#64748b;">每棒交出明确结果，自动打包交接单</div></div>
        ${wf.steps
          .map(
            (st, i) => `<div style="padding:9px 11px;border-radius:11px;border:1px solid #e2e8f0;background:#fff;display:flex;flex-direction:column;gap:5px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <div style="display:flex;align-items:center;gap:7px;">
                  <span class="bw-msg-avatar" style="background:${escapeHtml(st.avatarColor)};width:24px;height:24px;font-size:10px;">${escapeHtml(st.avatarText)}</span>
                  <strong style="font-size:12.5px;">${escapeHtml(st.botName)}</strong>
                </div>
                <div style="display:flex;gap:4px;align-items:center;">
                  <span class="bw-badge ${st.parallelWithPrev ? "emerald" : "indigo"}">${st.parallelWithPrev ? "⚡ 与上步并行" : st.runtimeType.toUpperCase()}</span>
                  ${wf.steps.length > 1 ? `<button type="button" data-sop-rm-step="${i}" style="border:none;background:none;color:#94a3b8;cursor:pointer;font-size:12px;">✕</button>` : ""}
                </div>
              </div>
              <div style="font-size:11.5px;color:#475569;background:#f8fafc;border-radius:7px;padding:5px 8px;border:1px dashed #cbd5e1;">交出：${escapeHtml(st.deliverable)}</div>
            </div>`
          )
          .join("")}
        <button type="button" class="bw-btn" id="bwSopAddStepBtn" style="justify-content:center;border-style:dashed;color:#4f46e5;">+ 添加一棒 Bot</button>
      </div>

      <div class="bw-lego-beam"><div class="bw-squad-beam is-active" style="width:100%;"></div></div>

      <!-- STEP 03 -->
      <div class="bw-stage-card">
        <div style="display:flex;justify-content:space-between;align-items:center;"><span class="bw-badge amber">STEP 03</span><span class="bw-badge amber">红线把关</span></div>
        <div><strong style="font-size:14px;">谁来审核防出错？</strong><div style="font-size:11.5px;color:#64748b;">不通过自动打回重写（最多 2 次）</div></div>
        <div style="padding:9px 11px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;font-size:12.5px;font-weight:700;color:#92400e;">🛡️ ${escapeHtml(wf.reviewerBotName)}</div>
        ${wf.redLines
          .map((rl) => `<div style="padding:7px 10px;border-radius:9px;background:#f8fafc;border:1px solid #eef2f6;font-size:12px;color:#1e293b;"><span style="color:#059669;font-weight:700;">✓</span> ${escapeHtml(rl)}</div>`)
          .join("")}
        <label style="display:flex;align-items:center;gap:6px;padding:8px 10px;border-radius:9px;background:#fff1f2;border:1px solid #fecdd3;font-size:12px;color:#be123c;cursor:pointer;">
          <input type="checkbox" id="bwSopRedBlueToggle" ${wf.enableRedBlue ? "checked" : ""} style="margin:0;accent-color:#e11d48;">
          <span>🔴 顺便用红方买家模拟砍价挑刺</span>
        </label>
      </div>

      <div class="bw-lego-beam"><div class="bw-squad-beam is-active" style="width:100%;"></div></div>

      <!-- STEP 04 -->
      <div class="bw-stage-card">
        <div style="display:flex;justify-content:space-between;align-items:center;"><span class="bw-badge slate">STEP 04</span><span class="bw-badge slate">落地方式</span></div>
        <div><strong style="font-size:14px;">最后怎么执行？</strong><div style="font-size:11.5px;color:#64748b;">随时可调自动驾驶信任档位</div></div>
        ${modes
          .map(
            (md) => `<button type="button" class="bw-opt-card ${wf.autonomyMode === md.id ? "sel" : ""}" data-sop-mode="${md.id}">
              <div style="font-size:12.5px;font-weight:700;color:#0f172a;">${md.title}</div>
              <div style="font-size:11.5px;color:#64748b;margin-top:2px;">${md.sub}</div>
            </button>`
          )
          .join("")}
      </div>
    </div>`;

    qs<HTMLButtonElement>("#bwSopBackLibBtn")?.addEventListener("click", () => {
      sopSubView = "library";
      renderSopWorkflows();
    });
    qsa<HTMLButtonElement>("[data-sop-trig]", box).forEach((b) => {
      b.addEventListener("click", () => {
        wf.triggerType = (b.dataset.sopTrig || "whatsapp_inquiry") as SopWorkflowItem["triggerType"];
        const found = triggers.find((x) => x.id === wf.triggerType);
        if (found) wf.triggerLabel = found.title.replace(/^[^\s]+\s*/, "");
        renderSopWorkflows();
      });
    });
    qsa<HTMLButtonElement>("[data-sop-mode]", box).forEach((b) => {
      b.addEventListener("click", () => {
        wf.autonomyMode = (b.dataset.sopMode || "conservative") as SopWorkflowItem["autonomyMode"];
        renderSopWorkflows();
      });
    });
    qs<HTMLInputElement>("#bwSopRedBlueToggle")?.addEventListener("change", (ev) => {
      wf.enableRedBlue = Boolean((ev.currentTarget as HTMLInputElement).checked);
    });
    qsa<HTMLButtonElement>("[data-sop-rm-step]", box).forEach((b) => {
      b.addEventListener("click", () => {
        const idx = Number(b.dataset.sopRmStep);
        if (!Number.isNaN(idx) && wf.steps.length > 1) {
          wf.steps.splice(idx, 1);
          renderSopWorkflows();
        }
      });
    });
    qs<HTMLButtonElement>("#bwSopAddStepBtn")?.addEventListener("click", () => {
      const pool = currentData?.bots || [];
      const nextBot = pool.find((b) => !wf.steps.some((s) => s.botId === b.id)) || pool[0];
      if (!nextBot) return;
      wf.steps.push({
        id: `st_${Date.now()}`,
        botId: nextBot.id,
        botName: nextBot.name,
        avatarText: nextBot.avatarText,
        avatarColor: nextBot.avatarColor,
        runtimeType: nextBot.runtimeType,
        deliverable: nextBot.description.slice(0, 32) || "完成本环节核查并打包交接单",
        parallelWithPrev: nextBot.runtimeType === "cli"
      });
      renderSopWorkflows();
    });
    qs<HTMLButtonElement>("#bwSopStudioSaveBtn")?.addEventListener("click", async () => {
      await botApi("/api/bots/workflows", { method: "POST", body: JSON.stringify({ ...wf, enabled: true }) });
      toast(`SOP「${wf.name}」已保存并开启`, "success");
      sopSubView = "library";
      await refreshOverview();
    });
    qs<HTMLButtonElement>("#bwSopStudioDryBtn")?.addEventListener("click", async () => {
      const btn = qs<HTMLButtonElement>("#bwSopStudioDryBtn");
      if (btn) { btn.disabled = true; btn.textContent = "模拟推演中…"; }
      try {
        await botApi("/api/bots/workflows", { method: "POST", body: JSON.stringify(wf) });
        const res = await botApi<DryRunResult>(`/api/bots/workflows/${encodeURIComponent(wf.id)}/dry-run`, {
          method: "POST",
          body: JSON.stringify({ customerId: selectedCustomerId !== "__all__" ? selectedCustomerId : undefined })
        });
        lastDryRun = res;
        sopSubView = "sandbox";
        renderSopWorkflows();
      } catch (err) {
        toast(err instanceof Error ? err.message : "试跑失败", "error");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "🧪 拿老客户试跑一遍（不真发）"; }
      }
    });
    return;
  }

  // Default: Bento SOP Library
  const enabledCnt = workflows.filter((w) => w.enabled).length;
  box.innerHTML = `<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
    <div>
      <strong style="font-size:15px;color:#0f172a;">已归档的 SOP 工作流库</strong>
      <div style="font-size:12px;color:#64748b;">工作流仅用于沉淀与归档；平时直接派任务默认由总控官自主拆解，仅当你明确指定或业务完全匹配时才会调用</div>
    </div>
    <span class="bw-badge emerald">● ${enabledCnt} 条可自动匹配 · 共归档 ${workflows.length} 套</span>
  </div>
  <div class="bw-bento-grid">
    ${workflows
      .map(
        (wf) => `<div class="bw-bento-card">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
            <div style="display:flex;gap:11px;">
              <span style="width:38px;height:38px;border-radius:11px;background:${escapeHtml(wf.iconBg)};display:inline-flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0;">${escapeHtml(wf.icon)}</span>
              <div>
                <div style="font-size:14.5px;font-weight:700;color:#0f172a;">${escapeHtml(wf.name)}</div>
                <div style="font-size:12px;color:#64748b;line-height:1.5;margin-top:2px;">${escapeHtml(wf.description)}</div>
              </div>
            </div>
            <button type="button" class="bw-switch ${wf.enabled ? "on" : ""}" data-sop-toggle="${escapeHtml(wf.id)}" title="开启/关闭此 SOP"></button>
          </div>
          <div class="bw-mini-flow">
            <span class="bw-mini-node">${escapeHtml(wf.triggerLabel.slice(0, 12))}</span>
            ${wf.steps.map((s) => `<span style="color:#94a3b8;font-size:11px;">→</span><span class="bw-mini-node">${escapeHtml(s.botName.split(" ")[0])}</span>`).join("")}
            <span style="color:#94a3b8;font-size:11px;">→</span>
            <span class="bw-mini-node">风控把关</span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding-top:8px;border-top:1px solid #f1f5f9;font-size:11.5px;color:#64748b;">
            <div style="display:flex;gap:6px;align-items:center;">
              <span class="bw-badge ${wf.enabled ? "emerald" : "slate"}">${modeLabel(wf.autonomyMode)}</span>
              <span>已运行 ${wf.runsCount} 次</span>
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="bw-btn" data-sop-dry="${escapeHtml(wf.id)}" style="height:28px;padding:0 10px;font-size:12px;">🧪 试跑</button>
              <button type="button" class="bw-btn primary" data-sop-edit="${escapeHtml(wf.id)}" style="height:28px;padding:0 10px;font-size:12px;">编辑 SOP</button>
            </div>
          </div>
        </div>`
      )
      .join("")}
  </div>`;

  qsa<HTMLButtonElement>("[data-sop-toggle]", box).forEach((b) => {
    b.addEventListener("click", async () => {
      const id = b.dataset.sopToggle || "";
      await botApi(`/api/bots/workflows/${encodeURIComponent(id)}/toggle`, { method: "POST" });
      await refreshOverview();
    });
  });
  qsa<HTMLButtonElement>("[data-sop-edit]", box).forEach((b) => {
    b.addEventListener("click", () => {
      activeSopId = b.dataset.sopEdit || "";
      sopSubView = "studio";
      renderSopWorkflows();
    });
  });
  qsa<HTMLButtonElement>("[data-sop-dry]", box).forEach((b) => {
    b.addEventListener("click", async () => {
      const id = b.dataset.sopDry || "";
      b.disabled = true;
      b.textContent = "试跑中…";
      try {
        const res = await botApi<DryRunResult>(`/api/bots/workflows/${encodeURIComponent(id)}/dry-run`, {
          method: "POST",
          body: JSON.stringify({ customerId: selectedCustomerId !== "__all__" ? selectedCustomerId : undefined })
        });
        activeSopId = id;
        lastDryRun = res;
        sopSubView = "sandbox";
        renderSopWorkflows();
      } catch (err) {
        toast(err instanceof Error ? err.message : "试跑失败", "error");
        b.disabled = false;
        b.textContent = "🧪 试跑";
      }
    });
  });
}

function updateNlSmartHint(): void {
  const hint = qs<HTMLElement>("#bwNlSmartHint");
  const goal = qs<HTMLInputElement>("#bwMissionGoal")?.value.trim() || "";
  if (!hint || !currentData) return;
  if (!goal) {
    hint.hidden = true;
    return;
  }
  const goalLower = goal.toLowerCase();
  const matchedCust =
    selectedCustomerId !== "__all__"
      ? currentData.customers.find((c) => c.id === selectedCustomerId)
      : currentData.customers.find((c) =>
          [c.company, c.contact, c.phone, c.whatsapp]
            .map((s) => String(s || "").trim())
            .filter((s) => s.length >= 2)
            .some((k) => goalLower.includes(k.toLowerCase()))
        );
  const qtyMatch = goal.match(/(\d+)\s*(?:台|套|件|pcs|units?|sets?)/i);
  const parts: string[] = [];
  if (matchedCust) {
    parts.push(`🎯 自动锁定客户：<strong>${escapeHtml(matchedCust.company)}</strong>`);
  } else {
    parts.push(`🌐 目标范围：<strong>全局多客户</strong>`);
  }
  if (qtyMatch) parts.push(`📦 数量：<strong>${qtyMatch[1]} 台</strong>`);
  const wfSelVal = qs<HTMLSelectElement>("#bwOptionalWorkflow")?.value || "";
  if (wfSelVal) {
    const wfName = (currentData?.workflows || []).find((w) => w.id === wfSelVal)?.name || "指定工作流";
    parts.push(`📂 路由：<strong>按指定归档工作流《${escapeHtml(wfName)}》</strong>`);
  } else {
    parts.push(`🧠 路由：<strong>总控官自主拆解</strong>`);
  }
  const isDocExport = /(导出|打印|pdf|pi\b|po\b|形式发票|报价单|下载|定制(?:模板)?\s*[abc])/i.test(goal);
  const hasUiOp = !isDocExport && /(打开|进入|跳转|切到|去[^，。]{0,8}(?:管理|平台|中心|漏斗|界面)|点击|点开|替我点|代我点|新建|新增|创建|填写)/i.test(goal) && /(客户|线索|商机|单据|文件|whatsapp|即刻沟通|邮件|知识库|订单|发货|报表|抖音|工作台)/i.test(goal);
  if (hasUiOp && /(金额最高|最大|最新|top\s*1|最重点)/i.test(goal)) {
    parts.push(`⚡ <strong>复合智能：先查 CRM 真实数据 → 再启动替身光标代点界面</strong>`);
  } else if (hasUiOp) {
    parts.push(`🖱️ <strong>启动界面替身：自动移动光标点击/输入</strong>`);
  } else if (isDocExport) {
    parts.push(`📄 <strong>自动检索目标商机并生成真实可下载 PDF</strong>`);
  } else if (/(报价|FOB|CIF|价格)/i.test(goal)) {
    parts.push(`💰 <strong>调用 CLI 算价 + 风控底价校验</strong>`);
  }
  if (/(砍价|红蓝|对抗|演练|谈判)/i.test(goal)) parts.push(`🔴 <strong>开启红方砍价预演</strong>`);
  const candyTotal = (currentData?.missions || []).reduce((acc, m) => acc + (m.candies || 0), 0);
  if (candyTotal > 0) parts.push(`🍬 <strong>已注入 ${candyTotal} 条老板偏好记忆</strong>`);
  hint.innerHTML = `<span style="font-weight:700;">✨ 智能意图预判：</span>${parts.join(" · ")}`;
  hint.hidden = false;
}

function renderApiProviderCards(currentBaseUrl: string): void {
  const box = qs<HTMLElement>("#bwApiProviderGrid");
  if (!box) return;
  const providers = [
    { id: "builtin", name: "CRM 内置引擎", tag: "零配置推荐", color: "#059669", baseUrl: "https://api.openai.com/v1", model: "crm-builtin", sub: "免填 Key，自动复用系统 AI" },
    { id: "deepseek", name: "DeepSeek", tag: "高性价比", color: "#2563eb", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", sub: "deepseek-chat / reasoner" },
    { id: "openai", name: "OpenAI", tag: "海外旗舰", color: "#0f172a", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", sub: "gpt-4o / gpt-4o-mini" },
    { id: "qwen", name: "通义千问 Qwen", tag: "国内直连", color: "#7c3aed", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", sub: "qwen-plus / qwen-max" },
    { id: "gemini", name: "Google Gemini", tag: "长文本强", color: "#0284c7", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", sub: "gemini-2.5-flash / pro" },
    { id: "ollama", name: "Ollama 本地", tag: "私有离线", color: "#d97706", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b", sub: "本机局域网零费用部署" }
  ];
  const curModel = qs<HTMLInputElement>("#bwFormModel")?.value.trim() || "";
  const activeId =
    curModel === "crm-builtin"
      ? "builtin"
      : providers.find((p) => p.id !== "builtin" && currentBaseUrl.toLowerCase().includes(p.baseUrl.replace(/^https?:\/\//, "").split("/")[0]))?.id || "openai";

  box.innerHTML = providers
    .map(
      (p) => `<button type="button" class="bw-provider-card ${activeId === p.id ? "active" : ""}" data-api-provider="${p.id}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
          <strong style="font-size:12px;color:#0f172a;">${p.name}</strong>
          <span style="font-size:10px;font-weight:700;color:${p.color};background:#f8fafc;border:1px solid #e2e8f0;padding:1px 6px;border-radius:999px;">${p.tag}</span>
        </div>
        <div style="font-size:10.5px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${p.sub}</div>
      </button>`
    )
    .join("");

  qsa<HTMLButtonElement>("[data-api-provider]", box).forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = providers.find((x) => x.id === btn.dataset.apiProvider);
      if (!p) return;
      const baseEl = qs<HTMLInputElement>("#bwFormBaseUrl");
      const modelEl = qs<HTMLInputElement>("#bwFormModel");
      const keyEl = qs<HTMLInputElement>("#bwFormApiKey");
      if (baseEl) baseEl.value = p.baseUrl;
      if (modelEl) modelEl.value = p.model;
      if (keyEl && p.id === "builtin") keyEl.value = "";
      renderApiProviderCards(p.baseUrl);
      const resEl = qs<HTMLElement>("#bwDraftTestResult");
      if (resEl) resEl.textContent = `已切换至「${p.name}」（模型：${p.model}），点右侧按钮可立即验通`;
    });
  });
}

function renderOrcaCliCards(selectedPreset: string): void {
  const box = qs<HTMLElement>("#bwOrcaCliCards");
  if (!box) return;
  const detected = new Map((currentData?.cliRuntimes || []).map((r) => [r.id, r]));
  const items = [
    { id: "claude", title: "Claude Code", sub: "深度标书与复杂方案", cmd: "claude", args: "-p" },
    { id: "codex", title: "Codex CLI", sub: "代码与自动化脚本", cmd: "codex", args: "exec" },
    { id: "gemini", title: "Gemini CLI", sub: "长文档与多模态分析", cmd: "gemini", args: "-p" },
    { id: "python", title: "Python 3", sub: "沙箱算价 / PDF / Excel", cmd: "python3", args: "-c\nimport json,sys; print(json.dumps({'ok':True,'echo':sys.argv[1]}))" },
    { id: "node", title: "Node.js", sub: "网页抓取与接口桥接", cmd: "node", args: "-e\nconsole.log(JSON.stringify({ok:true,input:process.argv[1]}))" },
    { id: "custom", title: "自定义 CLI", sub: "在下方高级设置自定义", cmd: "python3", args: "" }
  ];
  box.innerHTML = items
    .map((it) => {
      const rt = detected.get(it.id);
      const state = it.id === "custom" ? "custom" : rt?.authState || (rt?.available ? "ready" : "missing");
      const badgeCls = state === "ready" ? "emerald" : state === "needs_auth" ? "amber" : "slate";
      const badgeTxt =
        state === "custom"
          ? "自定义"
          : state === "ready"
            ? "● 已就绪"
            : state === "needs_auth"
              ? "◐ 待登录"
              : "○ 未装";
      return `<button type="button" class="bw-cli-card ${selectedPreset === it.id ? "active" : ""}" data-orca-cli="${it.id}" title="${escapeHtml(rt?.resolvedPath || rt?.version || "")}">
        <div class="bw-cli-card-top">
          <strong style="font-size:12.5px;color:#0f172a;">${it.title}</strong>
          <span class="bw-badge ${badgeCls}" style="font-size:10px;">${badgeTxt}</span>
        </div>
        <div style="font-size:11px;color:#64748b;">${it.sub}</div>
      </button>`;
    })
    .join("");

  qsa<HTMLButtonElement>("[data-orca-cli]", box).forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.orcaCli || "python";
      const found = items.find((x) => x.id === id) || items[3];
      const rt = detected.get(id);
      const pEl = qs<HTMLInputElement>("#bwFormCliPreset");
      const cEl = qs<HTMLInputElement>("#bwFormCliCmd");
      const aEl = qs<HTMLTextAreaElement>("#bwFormCliArgs");
      const nEl = qs<HTMLInputElement>("#bwFormName");
      const tipEl = qs<HTMLElement>("#bwCliInstallTip");
      if (pEl) pEl.value = found.id;
      if (cEl) cEl.value = found.cmd;
      if (aEl && found.args) aEl.value = found.args;
      if (nEl && !nEl.value.trim()) nEl.value = `${found.title} 专员`;
      if (tipEl) {
        if (id !== "custom" && rt?.authState === "needs_auth") {
          tipEl.hidden = false;
          tipEl.innerHTML = `🔑 <strong>${found.title}</strong> 已安装在 <code>${escapeHtml(rt.resolvedPath || found.cmd)}</code>，但尚未检测到登录态（请运行：<code>${escapeHtml(rt.loginHint || found.cmd)}</code>）— <strong>现在也可直接保存</strong>，未登录前自动由兜底引擎无缝接管！`;
        } else if (id !== "custom" && !rt?.available) {
          tipEl.hidden = false;
          tipEl.innerHTML = `💡 本机暂未安装 <strong>${found.title}</strong>${rt?.installHint ? `（安装命令：<code>${escapeHtml(rt.installHint)}</code>）` : ""} — <strong>依然可以直接保存上岗</strong>，下方自动兜底保护已开启，执行时会自动降级至 CRM 内置引擎，绝不报错！`;
        } else {
          tipEl.hidden = true;
        }
      }
      renderOrcaCliCards(found.id);
    });
  });
}

function renderCustomerPicker(): void {
  if (!currentData) return;
  const customers = currentData.customers || [];
  const hiddenInput = qs<HTMLInputElement>("#bwMissionCustomer");
  const labelEl = qs<HTMLElement>("#bwCustLabel");
  const listEl = qs<HTMLElement>("#bwCustList");
  const popEl = qs<HTMLElement>("#bwCustPop");

  // 如果之前选的客户不存在了，回退到“不限客户”
  if (selectedCustomerId !== "__all__" && !customers.some((c) => c.id === selectedCustomerId)) {
    selectedCustomerId = "__all__";
  }
  if (hiddenInput) hiddenInput.value = selectedCustomerId;
  if (labelEl) {
    if (selectedCustomerId === "__all__") {
      labelEl.textContent = "@ 可选：手动指定客户";
    } else {
      const c = customers.find((x) => x.id === selectedCustomerId);
      labelEl.textContent = c ? `@ 已指定：${c.company} ✕` : "@ 可选：手动指定客户";
    }
  }
  if (!listEl) return;
  const kw = customerSearchKeyword.trim().toLowerCase();
  const filtered = kw
    ? customers.filter((c) =>
        `${c.company} ${c.contact} ${c.country} ${c.phone || ""} ${c.whatsapp || ""} ${c.stage}`.toLowerCase().includes(kw)
      )
    : customers;
  const waActive = filtered.filter((c) => (c.waCount || 0) > 0);
  const crmOthers = filtered.filter((c) => !(c.waCount || 0));

  const renderOpt = (c: OverviewData["customers"][number]) => `<button type="button" class="bw-cust-opt ${c.id === selectedCustomerId ? "active" : ""}" data-bw-pick-cust="${escapeHtml(c.id)}">
    <div style="min-width:0;">
      <div style="font-size:12.5px;font-weight:600;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.company || c.contact || "未命名客户")}</div>
      <div style="font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(c.contact || "未填联系人")} · ${escapeHtml(c.country || "海外")}${c.stage ? ` · ${escapeHtml(c.stage)}` : ""}</div>
    </div>
    ${c.waCount ? `<span class="bw-badge emerald" style="flex-shrink:0;">WA ${c.waCount}</span>` : `<span class="bw-badge slate" style="flex-shrink:0;">CRM</span>`}
  </button>`;

  let html = `<button type="button" class="bw-cust-opt ${selectedCustomerId === "__all__" ? "active" : ""}" data-bw-pick-cust="__all__">
    <div>
      <div style="font-size:12.5px;font-weight:700;color:#4338ca;">🌐 不限客户（全局协同任务）</div>
      <div style="font-size:11px;color:#64748b;">适合盘点沉睡商机、汇总本周询盘、全盘巡检</div>
    </div>
  </button>`;

  if (waActive.length) {
    html += `<div class="bw-cust-group">💬 最近 WhatsApp 活跃会话（${waActive.length}）</div>` + waActive.map(renderOpt).join("");
  }
  if (crmOthers.length) {
    html += `<div class="bw-cust-group">👥 全部 CRM 客户（${crmOthers.length}）</div>` + crmOthers.slice(0, 80).map(renderOpt).join("");
  }
  if (!waActive.length && !crmOthers.length && kw) {
    html += `<div style="padding:16px;text-align:center;font-size:12px;color:#94a3b8;">未找到匹配「${escapeHtml(kw)}」的客户</div>`;
  }
  listEl.innerHTML = html;

  qsa<HTMLButtonElement>("[data-bw-pick-cust]", listEl).forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedCustomerId = btn.dataset.bwPickCust || "__all__";
      if (popEl) popEl.hidden = true;
      renderCustomerPicker();
      updateNlSmartHint();
  updateNlSmartHint();
    });
  });
}

function spawnThrowParticles(anchor: HTMLElement | null, emoji: "🍬" | "🩴"): void {
  const rect = anchor?.getBoundingClientRect() || { left: window.innerWidth / 2, top: 200, width: 40, height: 20 };
  for (let i = 0; i < 6; i++) {
    const p = document.createElement("span");
    p.className = "bw-fly-particle";
    p.textContent = emoji;
    const dx = Math.round((Math.random() - 0.5) * 110);
    const rot = Math.round((Math.random() - 0.5) * 90);
    p.style.left = `${rect.left + rect.width / 2 + (Math.random() - 0.5) * 24}px`;
    p.style.top = `${rect.top}px`;
    p.style.setProperty("--dx", `${dx}px`);
    p.style.setProperty("--rot", `${rot}deg`);
    p.style.animationDelay = `${i * 45}ms`;
    document.body.appendChild(p);
    setTimeout(() => p.remove(), 1100);
  }
}

async function sendBossFeedback(params: { missionId?: string; botId?: string; kind: "candy" | "slipper"; anchor?: HTMLElement | null }): Promise<void> {
  let note = "";
  if (params.kind === "slipper") {
    note = window.prompt("丢拖鞋顺便留一句避坑提醒（可留空直接丢）：", "回复太长或不够精准") || "";
  }
  spawnThrowParticles(params.anchor || null, params.kind === "candy" ? "🍬" : "🩴");
  try {
    await botApi("/api/bots/feedback", {
      method: "POST",
      body: JSON.stringify({ missionId: params.missionId, botId: params.botId, kind: params.kind, note })
    });
    toast(
      params.kind === "candy" ? "🍬 糖果已投喂！军团已记住你喜欢的风格" : "🩴 拖鞋已送达！已记入避坑黑名单，下次绝不再犯",
      params.kind === "candy" ? "success" : "info"
    );
    await refreshOverview();
  } catch (err) {
    toast(err instanceof Error ? err.message : "反馈记录失败", "error");
  }
}

async function refreshCrystallizePreview(save = false): Promise<void> {
  const customName = qs<HTMLInputElement>("#bwCrysNameInput")?.value.trim() || "";
  const res = await botApi<{ draft: SopWorkflowItem; saved: boolean; extractedOpinions: string[] }>("/api/bots/workflows/crystallize", {
    method: "POST",
    body: JSON.stringify({
      missionId: activeMissionId || undefined,
      opinions: crysOpinions,
      customName: customName || undefined,
      save
    })
  });
  crysDraft = res.draft;
  if (save) {
    const modal = qs<HTMLElement>("#bwCrystallizeBackdrop");
    if (modal) modal.hidden = true;
    toast(`✨ 已归集为 SOP Skill：「${res.draft.name}」`, "success");
    activeSopId = res.draft.id;
    sopSubView = "library";
    switchTab("workflows");
    await refreshOverview();
    return;
  }
  const nameInp = qs<HTMLInputElement>("#bwCrysNameInput");
  if (nameInp && !nameInp.value.trim()) nameInp.value = res.draft.name;

  const log = qs<HTMLElement>("#bwCrysChatLog");
  if (log) {
    const msgs: string[] = [
      `<div style="padding:8px 10px;border-radius:10px;background:#fff;border:1px solid #e2e8f0;font-size:12px;color:#334155;"><strong>🤖 归集助手：</strong>已从当前任务自动提取参战 Bot 与流程骨架${res.extractedOpinions.length ? `（已吸收 ${res.extractedOpinions.length} 条你的意见）` : ""}。你还可以继续直接告诉我怎么改，改满意了点右下角入库！</div>`
    ];
    for (const op of res.extractedOpinions) {
      msgs.push(`<div style="padding:8px 10px;border-radius:10px;background:#eef2ff;border:1px solid #c7d2fe;font-size:12px;color:#312e81;align-self:flex-end;max-width:90%;"><strong>老板意见：</strong>${escapeHtml(op)}</div>`);
    }
    log.innerHTML = msgs.join("");
    log.scrollTop = log.scrollHeight;
  }

  const preview = qs<HTMLElement>("#bwCrysPreviewBox");
  if (preview) {
    const d = res.draft;
    preview.innerHTML = `
      <div style="padding:9px 11px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;">
        <div style="font-size:11px;font-weight:700;color:#047857;">触发条件</div>
        <div style="font-weight:600;color:#0f172a;margin-top:2px;">${escapeHtml(d.triggerLabel)} · ${escapeHtml(d.triggerCondition)}</div>
      </div>
      <div style="padding:9px 11px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;">
        <div style="font-size:11px;font-weight:700;color:#4338ca;margin-bottom:5px;">归集的 Bot 接力步骤（${d.steps.length} 步）</div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${d.steps.map((s, i) => `<div><strong>${i + 1}. ${escapeHtml(s.botName)}</strong> <span style="color:#64748b;">— ${escapeHtml(s.deliverable)}</span></div>`).join("")}
        </div>
      </div>
      <div style="padding:9px 11px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;">
        <div style="font-size:11px;font-weight:700;color:#b45309;margin-bottom:4px;">沉淀的红线与偏好规范（${d.redLines.length} 条）</div>
        ${d.redLines.map((r) => `<div>✓ ${escapeHtml(r)}</div>`).join("")}
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <span class="bw-badge indigo">自动驾驶：${d.autonomyMode === "night_auto" ? "夜间自动值守" : d.autonomyMode === "semi_auto" ? "半自动" : "保守·我批准再发"}</span>
        ${d.enableRedBlue ? `<span class="bw-badge red">含红方模拟砍价</span>` : ""}
      </div>
    `;
  }
}

async function openCrystallizeModal(): Promise<void> {
  const modal = qs<HTMLElement>("#bwCrystallizeBackdrop");
  if (!modal) return;
  crysOpinions = [];
  const nameInp = qs<HTMLInputElement>("#bwCrysNameInput");
  if (nameInp) nameInp.value = "";
  modal.hidden = false;
  await refreshCrystallizePreview(false);
}

async function openBotArtifactFile(url: string, fileName: string, downloadOnly = false): Promise<void> {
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
      toast(`已开始下载 ${fileName}`, "success");
      return;
    }
    document.getElementById("bwPdfPreviewBackdrop")?.remove();
    const backdrop = document.createElement("div");
    backdrop.id = "bwPdfPreviewBackdrop";
    backdrop.className = "bw-modal-backdrop";
    backdrop.innerHTML = `<div class="bw-modal" style="width:min(920px,95vw);height:86vh;">
      <div style="padding:12px 18px;border-bottom:1px solid #eef2f6;display:flex;align-items:center;justify-content:space-between;gap:10px;">
        <strong style="font-size:14px;color:#0f172a;">📄 ${escapeHtml(fileName)}</strong>
        <div style="display:flex;gap:8px;">
          <a class="bw-btn primary" href="${blobUrl}" download="${escapeHtml(fileName)}" style="text-decoration:none;">⬇ 下载 PDF</a>
          <button type="button" class="bw-btn" id="bwPdfPreviewClose">关闭 ✕</button>
        </div>
      </div>
      <div style="flex:1;background:#f1f5f9;padding:10px;">
        <iframe src="${blobUrl}" style="width:100%;height:100%;border:0;border-radius:10px;background:#fff;"></iframe>
      </div>
    </div>`;
    const close = () => { backdrop.remove(); setTimeout(() => URL.revokeObjectURL(blobUrl), 2000); };
    backdrop.addEventListener("click", (ev) => { if (ev.target === backdrop) close(); });
    backdrop.querySelector("#bwPdfPreviewClose")?.addEventListener("click", close);
    document.body.appendChild(backdrop);
  } catch (err) {
    toast(`文件打开失败：${err instanceof Error ? err.message : "请重试"}`, "error");
  }
}

function renderAll(): void {
  if (!currentData) return;
  const { bots, tools, cliRuntimes, missions, approvals, pendingApprovals } = currentData;

  const botCountBadge = qs<HTMLElement>("#bwBotCountBadge");
  if (botCountBadge) botCountBadge.textContent = String(bots.length);

  const pendingBadge = qs<HTMLElement>("#bwPendingBadge");
  if (pendingBadge) {
    pendingBadge.textContent = String(pendingApprovals);
    pendingBadge.hidden = pendingApprovals <= 0;
  }
  const navBadge = qs<HTMLElement>("#botNavPending");
  if (navBadge) {
    navBadge.textContent = String(pendingApprovals);
    navBadge.hidden = pendingApprovals <= 0;
  }

  // Sync optional archived workflow selector (defaults to empty = autonomous decomposition)
  const wfSel = qs<HTMLSelectElement>("#bwOptionalWorkflow");
  if (wfSel) {
    const prev = wfSel.value;
    const wfs = currentData.workflows || [];
    wfSel.innerHTML =
      `<option value="">📂 工作流：默认自主拆解</option>` +
      wfs.map((w) => `<option value="${escapeHtml(w.id)}">📂 指定：${escapeHtml(w.name)}</option>`).join("");
    if (prev && wfs.some((w) => w.id === prev)) wfSel.value = prev;
  }

  renderCustomerPicker();
  updateNlSmartHint();
  renderSopWorkflows();

  // 1. Render Left Vertical Task List (each task = its own dedicated right-hand workspace)
  const tabsBar = qs<HTMLElement>("#bwMissionTabsBar");
  if (tabsBar) {
    if (!missions.length) {
      tabsBar.innerHTML = `<div style="padding:20px 8px;text-align:center;font-size:12px;color:#94a3b8;">暂无任务<br>在上方直接说一句任务即可开工</div>`;
    } else {
      if (!activeMissionId || !missions.some((m) => m.id === activeMissionId)) {
        activeMissionId = missions[0].id;
      }
      tabsBar.innerHTML = missions
        .slice(0, 20)
        .map((m) => {
          const isAct = m.id === activeMissionId;
          const dotCls =
            isAct && playbackStep >= 0
              ? "running"
              : m.status === "completed"
                ? "done"
                : m.status === "waiting_approval"
                  ? "waiting"
                  : "aborted";
          const stTxt =
            isAct && playbackStep >= 0
              ? "干活中"
              : m.status === "completed"
                ? "已完成"
                : m.status === "waiting_approval"
                  ? "待批准"
                  : "已驳回";
          const hasPdf = (m.blackboard.artifacts || []).some((a) => a.downloadUrl);
          return `<button type="button" class="bw-task-item ${isAct ? "active" : ""}" data-bw-mission="${escapeHtml(m.id)}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
              <span style="display:inline-flex;align-items:center;gap:6px;min-width:0;">
                <span class="bw-mtab-dot ${dotCls}"></span>
                <strong style="font-size:12.5px;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.goal.slice(0, 22))}${m.goal.length > 22 ? "…" : ""}</strong>
              </span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:#64748b;">
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hasPdf ? "📄 PDF 交付" : escapeHtml(m.customerName.slice(0, 14))}</span>
              <span style="flex-shrink:0;display:inline-flex;align-items:center;gap:4px;">
                ${m.candies ? `<span style="color:#be185d;font-weight:700;">🍬${m.candies}</span>` : ""}
                <span>${stTxt}</span>
              </span>
            </div>
          </button>`;
        })
        .join("");

      qsa<HTMLElement>("[data-bw-mission]", tabsBar).forEach((el) => {
        el.addEventListener("click", () => {
          if (playbackTimer) { window.clearInterval(playbackTimer); playbackTimer = null; playbackStep = -1; }
          activeMissionId = el.dataset.bwMission || "";
          renderAll();
        });
      });
    }
  }

  const activeMission = missions.find((m) => m.id === activeMissionId);
  const warStream = qs<HTMLElement>("#bwWarStream");
  const warPill = qs<HTMLElement>("#bwWarStatusPill");
  const warTitle = qs<HTMLElement>("#bwActiveMissionTitle");
  const bbBox = qs<HTMLElement>("#bwBlackboardBox");

  if (activeMission && warStream && bbBox) {
    if (warTitle) warTitle.textContent = `${activeMission.customerName} · ${activeMission.goal}`;
    const cCnt = qs<HTMLElement>("#bwMissionCandyCnt");
    const sCnt = qs<HTMLElement>("#bwMissionSlipperCnt");
    if (cCnt) cCnt.textContent = String(activeMission.candies || 0);
    if (sCnt) sCnt.textContent = String(activeMission.slippers || 0);
    renderSquadStage(activeMission, playbackStep);
    void refreshCliMiniTerminal(activeMission.id);
    if (warPill) {
      const label =
        playbackStep >= 0
          ? "⚡ 军团正在协同干活中…"
          : activeMission.status === "waiting_approval"
            ? "已推送待我批准"
            : activeMission.status === "completed"
              ? "已批准并外发"
              : activeMission.status === "aborted"
                ? "已驳回"
                : "协同执行中";
      warPill.textContent = label;
      warPill.className = `bw-badge ${playbackStep >= 0 ? "indigo" : activeMission.status === "completed" ? "emerald" : activeMission.status === "waiting_approval" ? "amber" : "indigo"}`;
    }
    const avatarBg = (tier: string, kind: string) => {
      if (kind === "red_team") return "#dc2626";
      if (tier === "commander") return "#4f46e5";
      if (tier === "tier1") return "#0284c7";
      if (tier === "tier2") return "#0f172a";
      if (tier === "human") return "#d97706";
      return "#059669";
    };
    const visibleWarMsgs = playbackStep >= 0 ? activeMission.warRoom.slice(0, playbackStep + 1) : activeMission.warRoom;
    warStream.innerHTML = visibleWarMsgs
      .map((msg) => {
        const extraCls =
          msg.kind === "human_intervene"
            ? "is-human"
            : msg.kind === "red_team"
              ? "is-red"
              : msg.kind === "review_pass"
                ? "is-pass"
                : msg.kind === "review_reject"
                  ? "is-reject"
                  : "";
        return `<div class="bw-msg ${extraCls}">
          <span class="bw-msg-avatar" style="background:${avatarBg(msg.botTier, msg.kind)};">${escapeHtml(msg.botName.slice(0, 1))}</span>
          <div class="bw-msg-body">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:6px;">
                <strong style="font-size:12.5px;color:#0f172a;">${escapeHtml(msg.botName)}</strong>
                <span class="bw-badge ${tierBadgeClass(msg.botTier)}">${tierLabel(msg.botTier)}</span>
              </div>
              <span style="font-size:11px;color:#94a3b8;">${fmtShortTime(msg.createdAt)}${msg.elapsedMs ? ` · ${msg.elapsedMs}ms` : ""}</span>
            </div>
            <div class="bw-msg-text">${escapeHtml(msg.content).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</div>
          </div>
        </div>`;
      })
      .join("");
    warStream.scrollTop = warStream.scrollHeight;

    const pendingApr = approvals.find((a) => a.missionId === activeMission.id && a.status === "pending");
    const pdfArtifacts = (activeMission.blackboard.artifacts || []).filter((a) => a.downloadUrl);
    const uiAct = activeMission.uiAction;
    const prov = activeMission.executionProvenance;
    bbBox.innerHTML = `
      ${
        prov
          ? `<div style="padding:9px 11px;border-radius:10px;background:${prov.tier === "external_fallback" ? "#fffbeb" : "#ecfdf5"};border:1px solid ${prov.tier === "external_fallback" ? "#fde68a" : "#6ee7b7"};display:flex;flex-direction:column;gap:3px;">
              <div style="font-size:12px;font-weight:800;color:${prov.tier === "external_fallback" ? "#92400e" : "#065f46"};">${escapeHtml(prov.badge)}</div>
              <div style="font-size:11px;color:${prov.tier === "external_fallback" ? "#b45309" : "#047857"};line-height:1.45;">${escapeHtml(prov.detail)}</div>
            </div>`
          : ""
      }
      ${
        activeMission.uiPlan
          ? `<div style="padding:12px;border-radius:12px;background:linear-gradient(135deg,#eef2ff 0%,#f5f3ff 100%);border:1.5px solid #818cf8;display:flex;flex-direction:column;gap:8px;">
              <div style="font-size:12.5px;font-weight:700;color:#3730a3;">🖱️ Bot 界面替身操作计划（${activeMission.uiPlan.steps.length} 步）</div>
              <ol style="margin:0;padding-left:18px;font-size:11.5px;color:#475569;display:flex;flex-direction:column;gap:3px;">
                ${activeMission.uiPlan.steps.map((s) => `<li>${escapeHtml(s.description)}</li>`).join("")}
              </ol>
              <button type="button" class="bw-btn primary" id="bwReplayUiPlanBtn" style="justify-content:center;width:100%;">🤖 让 Bot 替我在界面上重演点击 (${activeMission.uiPlan.steps.length} 步)</button>
            </div>`
          : uiAct
            ? `<div style="padding:12px;border-radius:12px;background:#eef2ff;border:1.5px solid #818cf8;display:flex;flex-direction:column;gap:8px;">
                <div style="font-size:12.5px;font-weight:700;color:#3730a3;">🧭 界面操控动作就绪</div>
                <div style="font-size:12px;color:#475569;">总控官已识别为页面跳转指令，无需拉起业务审批。</div>
                <button type="button" class="bw-btn primary" data-bw-nav-view="${escapeHtml(uiAct.view)}" style="justify-content:center;width:100%;">↗ 立即打开「${escapeHtml(uiAct.label)}」</button>
              </div>`
            : ""
      }
      ${
        pdfArtifacts.length
          ? pdfArtifacts
              .map(
                (art) => `<div style="padding:12px;border-radius:12px;background:#fff;border:1.5px solid #fecaca;box-shadow:0 2px 8px rgba(220,38,38,.06);display:flex;flex-direction:column;gap:8px;">
                  <div style="display:flex;align-items:center;gap:10px;">
                    <span style="width:36px;height:40px;border-radius:9px;background:linear-gradient(135deg,#fee2e2,#fecaca);color:#dc2626;font-size:10.5px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;">PDF</span>
                    <div style="min-width:0;flex:1;">
                      <div style="font-size:12.5px;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(art.fileName || art.title)}">${escapeHtml(art.fileName || art.title)}</div>
                      <div style="font-size:11px;color:#64748b;">${escapeHtml(art.content)}</div>
                    </div>
                  </div>
                  <div style="display:flex;gap:6px;">
                    <button type="button" class="bw-btn emerald" data-bw-art-preview="${escapeHtml(art.downloadUrl || "")}" data-bw-art-name="${escapeHtml(art.fileName || "export.pdf")}" style="flex:1;justify-content:center;height:30px;font-size:12px;">👁 预览 PDF</button>
                    <button type="button" class="bw-btn" data-bw-art-dl="${escapeHtml(art.downloadUrl || "")}" data-bw-art-name="${escapeHtml(art.fileName || "export.pdf")}" style="flex:1;justify-content:center;height:30px;font-size:12px;">⬇ 下载到本地</button>
                  </div>
                </div>`
              )
              .join("")
          : ""
      }
      <div style="padding:10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;">
        <div style="font-weight:700;color:#0f172a;margin-bottom:6px;">交付摘要</div>
        <div style="color:#059669;font-weight:600;">${escapeHtml(activeMission.blackboard.quoteSummary || "执行中")}</div>
      </div>
      <div style="padding:10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;">
        <div style="font-weight:700;color:#0f172a;margin-bottom:6px;">已验证事实（${activeMission.blackboard.facts.length}）</div>
        <ul style="margin:0;padding-left:16px;display:flex;flex-direction:column;gap:4px;">
          ${activeMission.blackboard.facts.slice(-5).map((f) => `<li>${escapeHtml(f)}</li>`).join("")}
        </ul>
      </div>
      <div style="padding:10px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;">
        <div style="font-weight:700;color:#92400e;margin-bottom:4px;">风险提示</div>
        <div>${activeMission.blackboard.risks.map((r) => `• ${escapeHtml(r)}`).join("<br>") || "无"}</div>
      </div>
      ${
        activeMission.handoffs.length
          ? `<div style="padding:10px;border-radius:10px;background:#eef2ff;border:1px solid #c7d2fe;">
              <div style="font-weight:700;color:#3730a3;margin-bottom:6px;">标准交接单（${activeMission.handoffs.length}）</div>
              ${activeMission.handoffs
                .slice(-2)
                .map(
                  (h) => `<div style="font-size:11.5px;margin-bottom:6px;"><strong>${escapeHtml(h.fromBotName)} → ${escapeHtml(h.toBotName)}</strong><br>${escapeHtml(h.taskGoal)}</div>`
                )
                .join("")}
            </div>`
          : ""
      }
      ${
        pendingApr
          ? `<button type="button" class="bw-btn emerald" id="bwJumpApprovalBtn" style="justify-content:center;width:100%;">前往审核中心一键拍板（${pendingApr.reviewScore} 分） →</button>`
          : ""
      }
    `;
    qs<HTMLButtonElement>("#bwJumpApprovalBtn")?.addEventListener("click", () => switchTab("approvals"));
    qsa<HTMLButtonElement>("[data-bw-art-preview]", bbBox).forEach((b) => {
      b.addEventListener("click", () => void openBotArtifactFile(b.dataset.bwArtPreview || "", b.dataset.bwArtName || "export.pdf", false));
    });
    qsa<HTMLButtonElement>("[data-bw-art-dl]", bbBox).forEach((b) => {
      b.addEventListener("click", () => void openBotArtifactFile(b.dataset.bwArtDl || "", b.dataset.bwArtName || "export.pdf", true));
    });
    qs<HTMLButtonElement>("#bwReplayUiPlanBtn")?.addEventListener("click", () => {
      if (activeMission?.uiPlan) void runUiAutopilot(activeMission.uiPlan);
    });
    qsa<HTMLButtonElement>("[data-bw-nav-view]", bbBox).forEach((b) => {
      b.addEventListener("click", () => {
        const targetView = b.dataset.bwNavView || "";
        const navBtn = document.querySelector<HTMLButtonElement>(`.sidebar button[data-view="${targetView}"]`);
        if (navBtn) navBtn.click();
      });
    });
  }

  // 2. Render Decoupled CRM Capability Hub Summary + CLI Runtimes + Bot Registry
  const capTotalEl = qs<HTMLElement>("#bwCapTotalLabel");
  const capDomainsBar = qs<HTMLElement>("#bwCapDomainsBar");
  const capSum = currentData.capabilitySummary;
  if (capTotalEl && capSum) {
    capTotalEl.textContent = `已自动发现 ${capSum.total} 个真实 CRM 能力（覆盖 ${capSum.domains.length} 个业务域）`;
  }
  if (capDomainsBar && capSum) {
    capDomainsBar.innerHTML = capSum.domains
      .slice(0, 18)
      .map((d) => `<span class="bw-badge indigo" title="只读 ${d.readCount} · 写入 ${d.writeCount} · 高危 ${d.highRiskCount}">${escapeHtml(d.domainLabel)} (${d.total})</span>`)
      .join("");
  }

  const healthBar = qs<HTMLElement>("#bwHealthSummaryBar");
  if (healthBar) {
    const healthyN = bots.filter((b) => b.health?.status === "healthy").length;
    const degradedN = bots.filter((b) => b.health?.status === "degraded").length;
    const offlineN = bots.filter((b) => b.health?.status === "offline").length;
    const uncheckedN = bots.length - healthyN - degradedN - offlineN;
    healthBar.innerHTML = `
      <span class="bw-badge emerald">🟢 正常可用 ${healthyN}</span>
      ${degradedN ? `<span class="bw-badge amber">🟡 兜底可用 ${degradedN}</span>` : ""}
      ${offlineN ? `<span class="bw-badge red">🔴 异常 ${offlineN}</span>` : ""}
      ${uncheckedN ? `<span class="bw-badge slate">⚪ 待检测 ${uncheckedN}</span>` : ""}
    `;
  }

  const cliBar = qs<HTMLElement>("#bwCliRuntimesBar");
  if (cliBar) {
    cliBar.innerHTML = cliRuntimes
      .map((rt) => {
        const st = rt.authState || (rt.available ? "ready" : "missing");
        const cls = st === "ready" ? "emerald" : st === "needs_auth" ? "amber" : "slate";
        const icon = st === "ready" ? "●" : st === "needs_auth" ? "◐" : "○";
        const tip = `${rt.version}${rt.resolvedPath ? ` · ${rt.resolvedPath}` : ""}${st === "needs_auth" && rt.loginHint ? ` · 登录：${rt.loginHint}` : ""}`;
        return `<span class="bw-badge ${cls}" title="${escapeHtml(tip)}">${icon} ${escapeHtml(rt.command)}</span>`;
      })
      .join("");
  }

  const botGrid = qs<HTMLElement>("#bwBotGrid");
  if (botGrid) {
    const healthPill = (b: BotItem) => {
      const st = b.health?.status || "unchecked";
      const ms = b.health?.latencyMs ?? 0;
      if (st === "healthy") return `<span class="bw-badge emerald" title="${escapeHtml(b.health?.detail || "")}">🟢 正常 · ${ms}ms</span>`;
      if (st === "degraded") return `<span class="bw-badge amber" title="${escapeHtml(b.health?.detail || "")}">🟡 兜底可用</span>`;
      if (st === "offline") return `<span class="bw-badge red" title="${escapeHtml(b.health?.detail || "")}">🔴 异常</span>`;
      return `<span class="bw-badge slate">⚪ 待检测</span>`;
    };
    botGrid.innerHTML = bots
      .map(
        (b) => `<div class="bw-bot-card">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;">
              <span class="bw-msg-avatar" style="background:${escapeHtml(b.avatarColor)};width:36px;height:36px;font-size:12px;">${escapeHtml(b.avatarText)}</span>
              <div style="min-width:0;">
                <div style="font-size:14px;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(b.name)}</div>
                <div style="font-size:11.5px;color:#64748b;">${escapeHtml(b.roleTitle)}</div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0;">
              ${healthPill(b)}
              <span class="bw-badge ${b.runtimeType === "cli" ? "slate" : "indigo"}">${b.runtimeType === "cli" ? "CLI 引擎" : "API 模型"}</span>
            </div>
          </div>
          ${
            b.health?.detail
              ? `<div style="font-size:11px;padding:6px 9px;border-radius:8px;background:${b.health.status === "healthy" ? "#f0fdf4" : b.health.status === "degraded" ? "#fffbeb" : "#fef2f2"};color:${b.health.status === "healthy" ? "#047857" : b.health.status === "degraded" ? "#92400e" : "#b91c1c"};border:1px solid ${b.health.status === "healthy" ? "#bbf7d0" : b.health.status === "degraded" ? "#fde68a" : "#fecaca"};line-height:1.45;">${escapeHtml(b.health.detail)}</div>`
              : ""
          }
          <div style="font-size:12px;color:#475569;line-height:1.5;min-height:36px;">${escapeHtml(b.description || "暂无描述")}</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <span class="bw-badge ${tierBadgeClass(b.tier)}">${tierLabel(b.tier)}</span>
            <span class="bw-badge ${riskBadgeClass(b.maxRiskLevel)}">最高权限 ${b.maxRiskLevel}</span>
            <span class="bw-badge slate">${b.runtimeType === "cli" ? escapeHtml(b.cliConfig?.command || "cli") : escapeHtml(b.apiConfig?.model || "api")}</span>
            ${b.assignedCapabilityCount ? `<span class="bw-badge indigo">已分配 ${b.assignedCapabilityCount} 项 CRM 能力</span>` : ""}
          </div>
          <div style="font-size:11.5px;color:#64748b;display:flex;justify-content:space-between;align-items:center;border-top:1px solid #f1f5f9;padding-top:8px;">
            <span>执行 ${b.stats.runs} 次 · 均耗 ${b.stats.avgMs}ms</span>
            <span style="display:inline-flex;gap:6px;font-weight:700;">
              <span style="color:#be185d;">🍬 ${b.stats.candies || 0}</span>
              <span style="color:#b45309;">🩴 ${b.stats.slippers || 0}</span>
            </span>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="bw-btn" data-bw-test="${escapeHtml(b.id)}" style="flex:1;justify-content:center;">⚡ 测试连通</button>
            <button type="button" class="bw-btn" data-bw-edit="${escapeHtml(b.id)}">编辑</button>
            <button type="button" class="bw-btn danger" data-bw-del="${escapeHtml(b.id)}">删除</button>
          </div>
        </div>`
      )
      .join("");

    qsa<HTMLButtonElement>("[data-bw-test]", botGrid).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.bwTest || "";
        const orig = btn.textContent;
        btn.textContent = "测试中…";
        btn.disabled = true;
        try {
          const res = await botApi<{ ok: boolean; latencyMs: number; detail: string }>(`/api/bots/${encodeURIComponent(id)}/test`, { method: "POST" });
          toast(`${res.detail} (${res.latencyMs}ms)`, res.ok ? "success" : "error");
          await refreshOverview();
        } catch (err) {
          toast(err instanceof Error ? err.message : "测试失败", "error");
        } finally {
          btn.textContent = orig;
          btn.disabled = false;
        }
      });
    });
    qsa<HTMLButtonElement>("[data-bw-edit]", botGrid).forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = bots.find((x) => x.id === btn.dataset.bwEdit);
        if (found) openBotModal(found);
      });
    });
    qsa<HTMLButtonElement>("[data-bw-del]", botGrid).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.bwDel || "";
        if (!window.confirm("确定删除该 Bot 吗？")) return;
        await botApi(`/api/bots/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast("已删除 Bot");
        await refreshOverview();
      });
    });
  }

  // 3. Render Organization Tree & Tool Matrix
  const orgTree = qs<HTMLElement>("#bwOrgTree");
  if (orgTree) {
    const groups: Array<{ title: string; sub: string; items: BotItem[] }> = [
      { title: "👑 指挥层（Tier 0 · Commander）", sub: "负责拆解目标、判定复杂度、动态拉群并最终汇总", items: bots.filter((b) => b.tier === "commander") },
      { title: "📌 一级主管与审核层（Tier 1 · Lead & Reviewer）", sub: "负责业务选型、商务报价、风控红线审核与打回返工", items: bots.filter((b) => b.tier === "tier1") },
      { title: "⚙️ 二级执行层（Tier 2 · Worker / CLI）", sub: "负责沙箱脚本算价、PDF/表格解析、网页情报与多语种执行", items: bots.filter((b) => b.tier === "tier2") }
    ];
    orgTree.innerHTML = groups
      .map(
        (g) => `<div class="bw-tree-layer">
          <div><strong style="font-size:13.5px;color:#0f172a;">${g.title}</strong> <span style="font-size:11.5px;color:#64748b;margin-left:6px;">${g.sub}</span></div>
          <div class="bw-tree-row">
            ${
              g.items.length
                ? g.items
                    .map(
                      (b) => `<div class="bw-node">
                        <span class="bw-msg-avatar" style="background:${escapeHtml(b.avatarColor)};">${escapeHtml(b.avatarText)}</span>
                        <div>
                          <div style="font-size:12.5px;font-weight:700;color:#0f172a;">${escapeHtml(b.name)}</div>
                          <div style="font-size:11px;color:#64748b;">${b.runtimeType.toUpperCase()} · 最高 ${b.maxRiskLevel}</div>
                        </div>
                      </div>`
                    )
                    .join("")
                : `<div style="font-size:12px;color:#94a3b8;">该职级暂未配置 Bot</div>`
            }
          </div>
        </div>`
      )
      .join("");
  }

  const toolMatrix = qs<HTMLElement>("#bwToolMatrix");
  if (toolMatrix) {
    toolMatrix.innerHTML = tools
      .map(
        (t) => `<div style="padding:10px 12px;border:1px solid #e2e8f0;border-radius:10px;background:#fafbfd;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;">
            <strong style="font-size:12.5px;color:#0f172a;">${escapeHtml(t.name)}</strong>
            <span class="bw-badge ${riskBadgeClass(t.riskLevel)}">${t.riskLevel}</span>
          </div>
          <div style="font-size:11.5px;color:#64748b;line-height:1.45;">${escapeHtml(t.description)}</div>
        </div>`
      )
      .join("");
  }

  // 4. Render Approval Queue
  const aprList = qs<HTMLElement>("#bwApprovalList");
  if (aprList) {
    if (!approvals.length) {
      aprList.innerHTML = `<div class="bw-card" style="padding:40px;text-align:center;color:#94a3b8;font-size:13px;">审核队列为空。当 Bot 军团产出涉及对外发送（L3）的报价或消息时，将自动进入此处等待你一键拍板。</div>`;
    } else {
      aprList.innerHTML = approvals
        .map((a) => {
          const isPending = a.status === "pending";
          return `<div class="bw-card" style="padding:16px 18px;gap:10px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span class="bw-badge ${a.riskLevel === "L3" ? "red" : "amber"}">${a.riskLevel} 审核闸门</span>
                <strong style="font-size:14px;color:#0f172a;">${escapeHtml(a.title)}</strong>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="bw-badge ${a.reviewScore >= 85 ? "emerald" : "red"}">风控评分 ${a.reviewScore}/100</span>
                <span class="bw-badge ${isPending ? "amber" : a.status === "approved" ? "emerald" : "slate"}">${isPending ? "待拍板" : a.status === "approved" ? "已批准外发" : "已驳回"}</span>
              </div>
            </div>
            <div style="font-size:12px;color:#475569;background:#f8fafc;border:1px solid #e2e8f0;border-radius:9px;padding:8px 12px;line-height:1.55;">
              ${a.reviewNotes.map((n) => `• ${escapeHtml(n)}`).join("<br>")}
              ${a.guardrailWarnings.length ? `<div style="color:#dc2626;margin-top:4px;font-weight:600;">⚠️ 硬风控提示：${escapeHtml(a.guardrailWarnings.join("；"))}</div>` : ""}
            </div>
            <div>
              <div style="font-size:11.5px;font-weight:600;color:#64748b;margin-bottom:4px;">待发送内容（批准前可直接微调）：</div>
              <textarea data-bw-apr-text="${escapeHtml(a.id)}" rows="4" ${isPending ? "" : "readonly"} style="width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.55;font-family:inherit;background:${isPending ? "#fff" : "#f8fafc"};">${escapeHtml(a.payload.messageText)}</textarea>
            </div>
            ${
              isPending
                ? `<div style="display:flex;justify-content:flex-end;gap:8px;">
                    <button type="button" class="bw-btn danger" data-bw-reject="${escapeHtml(a.id)}">✕ 驳回</button>
                    <button type="button" class="bw-btn emerald" data-bw-approve="${escapeHtml(a.id)}">✅ 批准并写入 WhatsApp / 客户跟进</button>
                  </div>`
                : `<div style="font-size:11.5px;color:#64748b;">处理人：${escapeHtml(a.decidedBy || "Admin")}${a.rejectReason ? ` · 驳回原因：${escapeHtml(a.rejectReason)}` : ""}</div>`
            }
          </div>`;
        })
        .join("");

      qsa<HTMLButtonElement>("[data-bw-approve]", aprList).forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.bwApprove || "";
          const ta = qs<HTMLTextAreaElement>(`[data-bw-apr-text="${id}"]`, aprList);
          btn.disabled = true;
          try {
            const res = await botApi<{ detail: string }>(`/api/bots/approvals/${encodeURIComponent(id)}/decide`, {
              method: "POST",
              body: JSON.stringify({ decision: "approve", editedMessage: ta?.value || "" })
            });
            toast(res.detail || "已批准执行", "success");
            await refreshOverview();
          } catch (err) {
            toast(err instanceof Error ? err.message : "审批失败", "error");
            btn.disabled = false;
          }
        });
      });
      qsa<HTMLButtonElement>("[data-bw-reject]", aprList).forEach((btn) => {
        btn.addEventListener("click", async () => {
          const id = btn.dataset.bwReject || "";
          const reason = window.prompt("请输入驳回原因（可选）：", "价格与交期需再微调") || "人工驳回";
          await botApi(`/api/bots/approvals/${encodeURIComponent(id)}/decide`, {
            method: "POST",
            body: JSON.stringify({ decision: "reject", rejectReason: reason })
          });
          toast("已驳回该外发请求");
          await refreshOverview();
        });
      });
    }
  }
}

function syncRuntimeFormVisibility(): void {
  const rt = qs<HTMLSelectElement>("#bwFormRuntime")?.value || "api";
  const apiSec = qs<HTMLElement>("#bwFormApiSection");
  const cliSec = qs<HTMLElement>("#bwFormCliSection");
  if (apiSec) apiSec.hidden = rt !== "api";
  if (cliSec) cliSec.hidden = rt !== "cli";
  qsa<HTMLButtonElement>("#bwModeSwitch [data-bw-mode]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.bwMode === rt);
  });
  const fbPrimary = qs<HTMLElement>("#bwFbPrimaryLabel");
  if (fbPrimary) {
    fbPrimary.textContent = rt === "cli" ? "1. 主通道：本机 CLI 沙箱" : "1. 主通道：云端 API 模型";
  }
}

function openBotModal(bot?: BotItem): void {
  const modal = qs<HTMLElement>("#bwBotModalBackdrop");
  if (!modal) return;
  const title = qs<HTMLElement>("#bwModalTitle");
  if (title) title.textContent = bot ? `编辑 Bot · ${bot.name}` : "新增数字员工 Bot（API / CLI）";
  (qs<HTMLInputElement>("#bwFormId")!).value = bot?.id || "";
  (qs<HTMLInputElement>("#bwFormName")!).value = bot?.name || "";
  (qs<HTMLInputElement>("#bwFormRole")!).value = bot?.roleTitle || "";
  (qs<HTMLSelectElement>("#bwFormTier")!).value = bot?.tier || "tier1";
  (qs<HTMLSelectElement>("#bwFormRuntime")!).value = bot?.runtimeType || "api";
  const baseUrlVal = bot?.apiConfig?.baseUrl || "https://api.openai.com/v1";
  (qs<HTMLInputElement>("#bwFormBaseUrl")!).value = baseUrlVal;
  (qs<HTMLInputElement>("#bwFormModel")!).value = bot?.apiConfig?.model || "crm-builtin";
  (qs<HTMLInputElement>("#bwFormApiKey")!).value = "";
  (qs<HTMLInputElement>("#bwFormCliPreset")!).value = bot?.cliConfig?.preset || "python";
  (qs<HTMLInputElement>("#bwFormCliCmd")!).value = bot?.cliConfig?.command || "python3";
  (qs<HTMLTextAreaElement>("#bwFormCliArgs")!).value = (bot?.cliConfig?.args || ["-c", "import json,sys; print(json.dumps({'ok':True,'input':sys.argv[1]}))"]).join("\n");
  const fbEn = qs<HTMLInputElement>("#bwFormFallbackEnabled");
  const fbSt = qs<HTMLSelectElement>("#bwFormFallbackStrategy");
  if (fbEn) fbEn.checked = bot?.fallbackConfig?.enabled !== false;
  if (fbSt) fbSt.value = bot?.fallbackConfig?.strategy || "crm_builtin";
  const draftRes = qs<HTMLElement>("#bwDraftTestResult");
  if (draftRes) draftRes.textContent = "保存前可一键验证「主通道 + 兜底链路」是否双保险就绪";
  const cliTip = qs<HTMLElement>("#bwCliInstallTip");
  if (cliTip) cliTip.hidden = true;
  renderApiProviderCards(baseUrlVal);
  renderOrcaCliCards(bot?.cliConfig?.preset || "python");
  (qs<HTMLInputElement>("#bwFormDesc")!).value = bot?.description || "";
  (qs<HTMLTextAreaElement>("#bwFormPrompt")!).value = bot?.systemPrompt || "";

  const toolsBox = qs<HTMLElement>("#bwFormToolsBox");
  const defaultAutoTools = (currentData?.tools || []).filter((t) => t.riskLevel !== "L3").map((t) => t.id);
  const selectedTools = new Set(bot?.allowedTools?.length ? bot.allowedTools : defaultAutoTools);
  if (toolsBox && currentData) {
    toolsBox.innerHTML = currentData.tools
      .map((t) => {
        const isL3 = t.riskLevel === "L3";
        const tagBg = isL3 ? "#fef2f2" : t.riskLevel === "L2" ? "#eff6ff" : "#ecfdf5";
        const tagCol = isL3 ? "#dc2626" : t.riskLevel === "L2" ? "#2563eb" : "#059669";
        const tagTxt = isL3 ? "L3 增删受控" : `${t.riskLevel} 自动`;
        return `<label style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:8px;border:1px solid ${isL3 ? "#fecaca" : "#e2e8f0"};background:${isL3 ? "#fffbfb" : "#fff"};font-size:11.5px;color:#1e293b;cursor:pointer;" title="${escapeHtml(t.description)}">
          <span style="display:flex;align-items:center;gap:6px;min-width:0;">
            <input type="checkbox" value="${escapeHtml(t.id)}" data-risk="${t.riskLevel}" ${selectedTools.has(t.id) ? "checked" : ""} style="margin:0;accent-color:${isL3 ? "#dc2626" : "#4f46e5"};flex-shrink:0;">
            <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(t.name)}</span>
          </span>
          <em style="font-style:normal;font-size:10px;font-weight:700;padding:1px 6px;border-radius:999px;background:${tagBg};color:${tagCol};flex-shrink:0;">${tagTxt}</em>
        </label>`;
      })
      .join("");
  }
  syncRuntimeFormVisibility();
  modal.hidden = false;
}

function closeBotModal(): void {
  const modal = qs<HTMLElement>("#bwBotModalBackdrop");
  if (modal) modal.hidden = true;
}

async function refreshOverview(): Promise<void> {
  try {
    currentData = await botApi<OverviewData>("/api/bots/overview");
    renderAll();
  } catch (err) {
    toast(`Bot 军团加载失败：${err instanceof Error ? err.message : "请重试"}`, "error");
  }
}

interface CatalogCapabilityItem {
  id: string;
  domain: string;
  domainLabel: string;
  method: string;
  path: string;
  riskLevel: "L0" | "L1" | "L2" | "L3";
  summary: string;
}

interface CatalogResponse {
  total: number;
  domains: Array<{ domain: string; domainLabel: string; total: number }>;
  capabilities: CatalogCapabilityItem[];
}

let cachedCatalogData: CatalogResponse | null = null;

function renderCapInspectorList(): void {
  const listEl = qs<HTMLElement>("#bwCapInspList");
  const countEl = qs<HTMLElement>("#bwCapInspCount");
  if (!listEl || !cachedCatalogData) return;

  const q = (qs<HTMLInputElement>("#bwCapInspSearch")?.value || "").trim().toLowerCase();
  const domain = qs<HTMLSelectElement>("#bwCapInspDomain")?.value || "";
  const risk = qs<HTMLSelectElement>("#bwCapInspRisk")?.value || "";

  const filtered = cachedCatalogData.capabilities.filter((c) => {
    if (domain && c.domain !== domain) return false;
    if (risk && c.riskLevel !== risk) return false;
    if (q) {
      const hay = `${c.domain} ${c.domainLabel} ${c.method} ${c.path} ${c.summary} ${c.id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (countEl) {
    countEl.textContent = `匹配 ${filtered.length} / ${cachedCatalogData.total} 项能力`;
  }

  const bots = currentData?.bots || [];
  const slice = filtered.slice(0, 120);
  if (!slice.length) {
    listEl.innerHTML = `<div style="padding:36px;text-align:center;color:#94a3b8;font-size:13px;">没有匹配的 CRM 能力，请换个关键词试试</div>`;
    return;
  }

  listEl.innerHTML =
    slice
      .map((c) => {
        const owners = bots
          .filter((b) => (b.assignedDomains || []).includes(c.domain))
          .map((b) => b.name.split("·")[0].trim())
          .slice(0, 4);
        const canQuickTest = c.method === "GET" && !c.path.includes(":");
        const methodColor =
          c.method === "GET"
            ? "background:#ecfdf5;color:#047857;border-color:#a7f3d0;"
            : c.method === "POST"
              ? "background:#eef2ff;color:#4338ca;border-color:#c7d2fe;"
              : c.method === "DELETE"
                ? "background:#fef2f2;color:#b91c1c;border-color:#fecaca;"
                : "background:#fffbeb;color:#b45309;border-color:#fde68a;";
        return `<div style="border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;background:#fff;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <div style="min-width:240px;flex:1;display:flex;flex-direction:column;gap:4px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-size:10.5px;font-weight:700;padding:1px 7px;border-radius:6px;border:1px solid;${methodColor}">${escapeHtml(c.method)}</span>
              <code style="font-size:12px;color:#0f172a;font-weight:600;background:#f8fafc;padding:1px 6px;border-radius:5px;">${escapeHtml(c.path)}</code>
              <span class="bw-badge indigo">${escapeHtml(c.domainLabel)}</span>
              <span class="bw-badge ${riskBadgeClass(c.riskLevel)}">${c.riskLevel}</span>
            </div>
            <div style="font-size:11.5px;color:#64748b;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>已分配给：${owners.length ? owners.map((n) => `<strong style="color:#334155;">${escapeHtml(n)}</strong>`).join("、") : "学习 Bot 托管中"}</span>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            <span data-bw-cap-res="${escapeHtml(c.id)}" style="font-size:11.5px;color:#64748b;"></span>
            ${
              canQuickTest
                ? `<button type="button" class="bw-btn" data-bw-cap-test="${escapeHtml(c.id)}" style="height:28px;font-size:11.5px;padding:0 10px;">⚡ 实测调用</button>`
                : `<span style="font-size:11px;color:#94a3b8;">${c.method === "GET" ? "需传参调用" : "写操作受风控保护"}</span>`
            }
          </div>
        </div>`;
      })
      .join("") +
    (filtered.length > 120
      ? `<div style="padding:10px;text-align:center;font-size:12px;color:#64748b;">当前展示前 120 条（共 ${filtered.length} 条），请输入关键词或选择业务域精确筛选</div>`
      : "");

  qsa<HTMLButtonElement>("[data-bw-cap-test]", listEl).forEach((btn) => {
    btn.addEventListener("click", async () => {
      const capId = btn.dataset.bwCapTest || "";
      const resEl = qs<HTMLElement>(`[data-bw-cap-res="${capId}"]`, listEl);
      btn.disabled = true;
      btn.textContent = "调用中…";
      try {
        const res = await botApi<{ ok: boolean; status: number; elapsedMs: number }>("/api/capabilities/invoke", {
          method: "POST",
          body: JSON.stringify({ capabilityId: capId })
        });
        if (resEl) {
          resEl.style.color = res.ok ? "#059669" : "#dc2626";
          resEl.textContent = `${res.ok ? "✅" : "⚠️"} HTTP ${res.status} · ${res.elapsedMs}ms`;
        }
      } catch (err) {
        if (resEl) {
          resEl.style.color = "#dc2626";
          resEl.textContent = `❌ ${err instanceof Error ? err.message : "调用失败"}`;
        }
      } finally {
        btn.disabled = false;
        btn.textContent = "⚡ 实测调用";
      }
    });
  });
}

async function openCapInspector(forceResync = false): Promise<void> {
  const modal = qs<HTMLElement>("#bwCapInspectorBackdrop");
  const sumEl = qs<HTMLElement>("#bwCapInspSummary");
  const domSel = qs<HTMLSelectElement>("#bwCapInspDomain");
  if (!modal) return;
  modal.hidden = false;
  if (sumEl) sumEl.textContent = forceResync ? "学习 Bot 正在重新扫描 CRM 全系统路由…" : "正在加载全系统能力目录…";
  try {
    if (forceResync) {
      await botApi("/api/bots/learner/sync", { method: "POST" });
      await refreshOverview();
    }
    cachedCatalogData = await botApi<CatalogResponse>("/api/capabilities/catalog");
    if (sumEl) {
      sumEl.textContent = `已 100% 扫描发现 ${cachedCatalogData.total} 项真实 CRM 能力 · 覆盖 ${cachedCatalogData.domains.length} 个业务域（均由学习 Bot 自动托管分配）`;
    }
    if (domSel) {
      const prev = domSel.value;
      domSel.innerHTML =
        `<option value="">全部业务域 (${cachedCatalogData.domains.length})</option>` +
        cachedCatalogData.domains
          .map((d) => `<option value="${escapeHtml(d.domain)}">${escapeHtml(d.domainLabel)} (${d.total})</option>`)
          .join("");
      if (prev) domSel.value = prev;
    }
    renderCapInspectorList();
  } catch (err) {
    if (sumEl) sumEl.textContent = `加载失败：${err instanceof Error ? err.message : "请重试"}`;
  }
}

let lastCliTermMissionId = "";

async function refreshCliMiniTerminal(missionId: string): Promise<void> {
  const wrap = qs<HTMLElement>("#bwCliMiniTerm");
  const sumEl = qs<HTMLElement>("#bwCliTermSummary");
  const bodyEl = qs<HTMLElement>("#bwCliTermBody");
  if (!wrap || !sumEl || !bodyEl) return;
  if (lastCliTermMissionId === missionId && !wrap.hidden) return;
  lastCliTermMissionId = missionId;
  try {
    const res = await botApi<{ logs: Array<{ command: string; botName: string; type: string; text: string; elapsedMs: number }> }>(
      `/api/bots/missions/${encodeURIComponent(missionId)}/cli-logs`
    );
    const logs = res.logs || [];
    if (!logs.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const latest = logs[logs.length - 1];
    sumEl.textContent = `$ ${latest.command} · ${latest.text.slice(0, 90)} (${latest.elapsedMs}ms)`;
    bodyEl.innerHTML = logs
      .map((ev) => {
        const color = ev.type === "done" ? "#34d399" : ev.type === "fallback" || ev.type === "stderr" ? "#fbbf24" : "#93c5fd";
        return `<div style="display:flex;gap:8px;line-height:1.45;">
          <span style="color:#64748b;flex-shrink:0;">[${String(ev.elapsedMs).padStart(4, " ")}ms]</span>
          <span style="color:${color};flex-shrink:0;">${escapeHtml(ev.type.toUpperCase())}</span>
          <span style="color:#e2e8f0;word-break:break-all;">${escapeHtml(ev.text)}</span>
        </div>`;
      })
      .join("");
  } catch {
    wrap.hidden = true;
  }
}

export async function initBotWorkforce(): Promise<void> {
  if (!initialized) {
    initialized = true;
    qsa<HTMLButtonElement>("#bwTabs [data-bw-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.bwTab || "warroom"));
    });
    qs<HTMLButtonElement>("#bwCustTrigger")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const pop = qs<HTMLElement>("#bwCustPop");
      if (!pop) return;
      pop.hidden = !pop.hidden;
      if (!pop.hidden) {
        const search = qs<HTMLInputElement>("#bwCustSearch");
        if (search) {
          search.value = customerSearchKeyword;
          setTimeout(() => search.focus(), 20);
        }
      }
    });
    qs<HTMLInputElement>("#bwCustSearch")?.addEventListener("input", (ev) => {
      customerSearchKeyword = (ev.currentTarget as HTMLInputElement).value || "";
      renderCustomerPicker();
    });
    document.addEventListener("click", (ev) => {
      const wrap = qs<HTMLElement>("#bwCustomerPicker");
      const pop = qs<HTMLElement>("#bwCustPop");
      if (!pop || pop.hidden) return;
      if (wrap && ev.target instanceof Node && wrap.contains(ev.target)) return;
      pop.hidden = true;
    });

    qs<HTMLButtonElement>("#bwLearnerSyncBtn")?.addEventListener("click", async () => {
      const btn = qs<HTMLButtonElement>("#bwLearnerSyncBtn");
      if (btn) { btn.disabled = true; btn.textContent = "🧠 学习 Bot 扫描分配中…"; }
      try {
        const res = await botApi<{ report: { totalDiscovered: number; domainCount: number; newlyDiscoveredCount: number } }>("/api/bots/learner/sync", { method: "POST" });
        toast(`🧠 学习完成！自动发现 ${res.report.totalDiscovered} 个 CRM 能力（${res.report.domainCount} 个业务域），已按岗位分配给各 Bot`, "success");
        await refreshOverview();
      } catch (err) {
        toast(err instanceof Error ? err.message : "能力同步失败", "error");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "🧠 启动学习 Bot 扫描并分配能力"; }
      }
    });
    qs<HTMLButtonElement>("#bwNewTaskLeftBtn")?.addEventListener("click", () => {
      const inp = qs<HTMLInputElement>("#bwMissionGoal");
      if (inp) { inp.value = ""; inp.focus(); updateNlSmartHint(); }
    });
    qs<HTMLButtonElement>("#bwOpenCrystallizeBtn")?.addEventListener("click", () => void openCrystallizeModal());
    qs<HTMLButtonElement>("#bwCrysCloseBtn")?.addEventListener("click", () => { const m = qs<HTMLElement>("#bwCrystallizeBackdrop"); if (m) m.hidden = true; });
    qs<HTMLButtonElement>("#bwCrysCancelBtn")?.addEventListener("click", () => { const m = qs<HTMLElement>("#bwCrystallizeBackdrop"); if (m) m.hidden = true; });
    qs<HTMLButtonElement>("#bwCrysAddOpinionBtn")?.addEventListener("click", async () => {
      const inp = qs<HTMLInputElement>("#bwCrysOpinionInput");
      const val = inp?.value.trim() || "";
      if (!val) return;
      crysOpinions.push(val);
      if (inp) inp.value = "";
      await refreshCrystallizePreview(false);
    });
    qs<HTMLInputElement>("#bwCrysOpinionInput")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        qs<HTMLButtonElement>("#bwCrysAddOpinionBtn")?.click();
      }
    });
    qs<HTMLButtonElement>("#bwCrysCommitBtn")?.addEventListener("click", () => void refreshCrystallizePreview(true));
    qs<HTMLButtonElement>("#bwThrowCandyBtn")?.addEventListener("click", (ev) => {
      if (!activeMissionId) { toast("请先选择一个任务再丢糖果", "error"); return; }
      void sendBossFeedback({ missionId: activeMissionId, kind: "candy", anchor: ev.currentTarget as HTMLElement });
    });
    qs<HTMLButtonElement>("#bwThrowSlipperBtn")?.addEventListener("click", (ev) => {
      if (!activeMissionId) { toast("请先选择一个任务再丢拖鞋", "error"); return; }
      void sendBossFeedback({ missionId: activeMissionId, kind: "slipper", anchor: ev.currentTarget as HTMLElement });
    });
    qs<HTMLButtonElement>("#bwSopMagicGenBtn")?.addEventListener("click", async () => {
      const inp = qs<HTMLInputElement>("#bwSopMagicInput");
      const prompt = inp?.value.trim() || "";
      if (!prompt) {
        toast("请先用一句话描述你想建的 SOP 流程", "error");
        return;
      }
      const res = await botApi<{ workflow: SopWorkflowItem }>("/api/bots/workflows", {
        method: "POST",
        body: JSON.stringify({ prompt })
      });
      if (inp) inp.value = "";
      activeSopId = res.workflow.id;
      sopSubView = "studio";
      toast("AI 已生成 4 段 SOP 剧本，可直接微调或试跑！", "success");
      await refreshOverview();
    });
    qs<HTMLButtonElement>("#bwReplayAnimBtn")?.addEventListener("click", () => {
      const m = currentData?.missions.find((x) => x.id === activeMissionId);
      if (m) startSquadPlayback(m);
    });
    qs<HTMLButtonElement>("#bwRefreshBtn")?.addEventListener("click", () => {
      lastCliTermMissionId = "";
      void refreshOverview();
    });
    qs<HTMLElement>("#bwCliTermToggle")?.addEventListener("click", () => {
      const body = qs<HTMLElement>("#bwCliTermBody");
      const chev = qs<HTMLElement>("#bwCliTermChevron");
      if (!body) return;
      body.hidden = !body.hidden;
      if (chev) chev.textContent = body.hidden ? "▾ 展开日志" : "▴ 收起日志";
    });
    qs<HTMLButtonElement>("#bwHealthCheckAllBtn")?.addEventListener("click", async () => {
      const btn = qs<HTMLButtonElement>("#bwHealthCheckAllBtn");
      if (btn) { btn.disabled = true; btn.textContent = "🩺 正在逐个检测…"; }
      try {
        const res = await botApi<{ summary: { total: number; healthy: number; degraded: number; offline: number } }>("/api/bots/health-check", { method: "POST" });
        const s = res.summary;
        toast(`全员体检完成：🟢 正常 ${s.healthy} · 🟡 兜底可用 ${s.degraded} · 🔴 异常 ${s.offline}`, s.offline > 0 ? "error" : "success");
        await refreshOverview();
      } catch (err) {
        toast(`体检失败：${err instanceof Error ? err.message : "请重试"}`, "error");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "🩺 一键全员体检"; }
      }
    });
    qs<HTMLButtonElement>("#bwOpenCreateBtn")?.addEventListener("click", () => openBotModal());
    qs<HTMLButtonElement>("#bwCapInspectBtn")?.addEventListener("click", () => void openCapInspector(false));
    qs<HTMLButtonElement>("#bwCapInspCloseBtn")?.addEventListener("click", () => {
      const m = qs<HTMLElement>("#bwCapInspectorBackdrop");
      if (m) m.hidden = true;
    });
    qs<HTMLButtonElement>("#bwCapInspResyncBtn")?.addEventListener("click", () => void openCapInspector(true));
    qs<HTMLInputElement>("#bwCapInspSearch")?.addEventListener("input", () => renderCapInspectorList());
    qs<HTMLSelectElement>("#bwCapInspDomain")?.addEventListener("change", () => renderCapInspectorList());
    qs<HTMLSelectElement>("#bwCapInspRisk")?.addEventListener("change", () => renderCapInspectorList());
    qsa<HTMLButtonElement>("[data-bw-quick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const goalInput = qs<HTMLInputElement>("#bwMissionGoal");
        if (goalInput && btn.dataset.bwQuick) {
          goalInput.value = btn.dataset.bwQuick;
          qs<HTMLButtonElement>("#bwLaunchMissionBtn")?.click();
        }
      });
    });
    qsa<HTMLButtonElement>("#bwTemplateBar [data-bw-tpl]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tpl = btn.dataset.bwTpl || "";
        const setVal = (sel: string, val: string) => {
          const el = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel);
          if (el) el.value = val;
        };
        if (tpl === "api_quote") {
          setVal("#bwFormName", "外贸报价主管");
          setVal("#bwFormTier", "tier1");
          setVal("#bwFormRuntime", "api");
          setVal("#bwFormDesc", "根据客户询盘核算 FOB 阶梯报价并起草专业英文回复，不低于 85 折");
        } else if (tpl === "api_review") {
          setVal("#bwFormName", "报价风控审核员");
          setVal("#bwFormTier", "tier1");
          setVal("#bwFormRuntime", "api");
          setVal("#bwFormDesc", "检查报价是否低于底价、参数是否匹配知识库、外语是否专业无误");
        } else if (tpl === "cli_python") {
          setVal("#bwFormName", "Python 算价与报表专员");
          setVal("#bwFormTier", "tier2");
          setVal("#bwFormRuntime", "cli");
          setVal("#bwFormCliPreset", "python");
          setVal("#bwFormCliCmd", "python3");
          setVal("#bwFormDesc", "在安全沙箱运行 Python 脚本，精准核算阶梯价、汇率与体积重");
        } else if (tpl === "cli_claude") {
          setVal("#bwFormName", "Claude Code 深度执行官");
          setVal("#bwFormTier", "tier2");
          setVal("#bwFormRuntime", "cli");
          setVal("#bwFormCliPreset", "claude");
          setVal("#bwFormCliCmd", "claude");
          setVal("#bwFormCliArgs", "-p");
          setVal("#bwFormDesc", "通过本机 CLI 深度解析客户标书 PDF 并生成定制技术方案");
        }
        syncRuntimeFormVisibility();
        renderOrcaCliCards(qs<HTMLInputElement>("#bwFormCliPreset")?.value || "python");
        toast("已套用模板，直接点「保存并上岗」即可");
      });
    });
    qs<HTMLButtonElement>("#bwModalCloseBtn")?.addEventListener("click", closeBotModal);
    qs<HTMLButtonElement>("#bwModalCancelBtn")?.addEventListener("click", closeBotModal);
    qs<HTMLInputElement>("#bwMissionGoal")?.addEventListener("input", updateNlSmartHint);
    qs<HTMLInputElement>("#bwMissionGoal")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        qs<HTMLButtonElement>("#bwLaunchMissionBtn")?.click();
      }
    });
    qs<HTMLSelectElement>("#bwFormRuntime")?.addEventListener("change", () => {
      syncRuntimeFormVisibility();
      renderOrcaCliCards(qs<HTMLInputElement>("#bwFormCliPreset")?.value || "python");
    });
    qsa<HTMLButtonElement>("#bwModeSwitch [data-bw-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.bwMode === "cli" ? "cli" : "api";
        const sel = qs<HTMLSelectElement>("#bwFormRuntime");
        if (sel) sel.value = mode;
        syncRuntimeFormVisibility();
        if (mode === "cli") {
          renderOrcaCliCards(qs<HTMLInputElement>("#bwFormCliPreset")?.value || "python");
        } else {
          renderApiProviderCards(qs<HTMLInputElement>("#bwFormBaseUrl")?.value || "https://api.openai.com/v1");
        }
      });
    });
    qs<HTMLButtonElement>("#bwDraftTestBtn")?.addEventListener("click", async () => {
      const btn = qs<HTMLButtonElement>("#bwDraftTestBtn");
      const resEl = qs<HTMLElement>("#bwDraftTestResult");
      const runtimeType = (qs<HTMLSelectElement>("#bwFormRuntime")?.value || "api") as "api" | "cli";
      if (btn) { btn.disabled = true; btn.textContent = "检测中…"; }
      if (resEl) resEl.textContent = "正在探测主通道与自动兜底链路…";
      try {
        const res = await botApi<{
          ok: boolean;
          primaryOk: boolean;
          fallbackReady: boolean;
          latencyMs: number;
          detail: string;
          installHint?: string;
        }>("/api/bots/test-draft", {
          method: "POST",
          body: JSON.stringify({
            name: qs<HTMLInputElement>("#bwFormName")?.value.trim() || "测试 Bot",
            runtimeType,
            apiConfig: {
              baseUrl: qs<HTMLInputElement>("#bwFormBaseUrl")?.value.trim() || "https://api.openai.com/v1",
              model: qs<HTMLInputElement>("#bwFormModel")?.value.trim() || "crm-builtin",
              apiKey: qs<HTMLInputElement>("#bwFormApiKey")?.value.trim() || ""
            },
            cliConfig: {
              preset: qs<HTMLInputElement>("#bwFormCliPreset")?.value || "python",
              command: qs<HTMLInputElement>("#bwFormCliCmd")?.value.trim() || "python3"
            },
            fallbackConfig: {
              enabled: qs<HTMLInputElement>("#bwFormFallbackEnabled")?.checked !== false,
              strategy: qs<HTMLSelectElement>("#bwFormFallbackStrategy")?.value || "crm_builtin"
            }
          })
        });
        if (resEl) {
          resEl.style.color = res.primaryOk ? "#047857" : res.fallbackReady ? "#b45309" : "#dc2626";
          resEl.textContent = `${res.detail} (${res.latencyMs}ms)`;
        }
        toast(res.primaryOk ? "主通道与兜底双保险就绪！" : res.fallbackReady ? "主通道暂不可用，但兜底已就绪！" : "连接失败且未开启兜底", res.ok ? "success" : "error");
      } catch (err) {
        if (resEl) {
          resEl.style.color = "#dc2626";
          resEl.textContent = `检测异常：${err instanceof Error ? err.message : "请重试"}`;
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "⚡ 保存前测连通 & 兜底"; }
      }
    });

    qsa<HTMLButtonElement>("#bwPermPresetBar [data-bw-perm-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.bwPermPreset || "auto_except_create_delete";
        qsa<HTMLInputElement>('#bwFormToolsBox input[type="checkbox"]').forEach((cb) => {
          const r = cb.dataset.risk || "L0";
          if (preset === "full_all") cb.checked = true;
          else if (preset === "readonly") cb.checked = r === "L0" || r === "L1";
          else cb.checked = r !== "L3"; // 除新增和删除外全自动
        });
        qsa<HTMLButtonElement>("#bwPermPresetBar [data-bw-perm-preset]").forEach((b) => {
          b.classList.toggle("primary", b === btn);
        });
      });
    });

    qs<HTMLButtonElement>("#bwModalSaveBtn")?.addEventListener("click", async () => {
      const id = qs<HTMLInputElement>("#bwFormId")?.value.trim() || "";
      const name = qs<HTMLInputElement>("#bwFormName")?.value.trim() || "";
      if (!name) {
        toast("请填写 Bot 名称", "error");
        return;
      }
      const runtimeType = (qs<HTMLSelectElement>("#bwFormRuntime")?.value || "api") as "api" | "cli";
      const tier = (qs<HTMLSelectElement>("#bwFormTier")?.value || "tier1") as "commander" | "tier1" | "tier2";
      const allowedTools = qsa<HTMLInputElement>('#bwFormToolsBox input[type="checkbox"]:checked').map((i) => i.value);
      const allowCreate = allowedTools.includes("crm.create_record");
      const allowDelete = allowedTools.includes("crm.delete_record");
      const hasL3 = allowedTools.some((t) => t === "crm.create_record" || t === "crm.delete_record" || t.includes("send_"));
      const hasL2 = allowedTools.some((t) => t === "crm.update_record" || t === "crm.write_followup" || t === "crm.sync_data");
      const payload: Record<string, unknown> = {
        name,
        roleTitle: qs<HTMLInputElement>("#bwFormRole")?.value.trim() || undefined,
        tier,
        runtimeType,
        description: qs<HTMLInputElement>("#bwFormDesc")?.value.trim() || "",
        systemPrompt: qs<HTMLTextAreaElement>("#bwFormPrompt")?.value.trim() || "",
        fallbackConfig: {
          enabled: qs<HTMLInputElement>("#bwFormFallbackEnabled")?.checked !== false,
          strategy: (qs<HTMLSelectElement>("#bwFormFallbackStrategy")?.value || "crm_builtin") as "crm_builtin" | "local_rule" | "secondary_api"
        },
        permissionPreset: allowCreate && allowDelete ? "full_all" : hasL2 ? "auto_except_create_delete" : "readonly",
        allowCreate,
        allowDelete,
        allowedTools: allowedTools.length ? allowedTools : ["crm.read_customer"],
        maxRiskLevel: hasL3 ? "L3" : hasL2 ? "L2" : "L1"
      };
      if (runtimeType === "api") {
        payload.apiConfig = {
          baseUrl: qs<HTMLInputElement>("#bwFormBaseUrl")?.value.trim() || "https://api.openai.com/v1",
          model: qs<HTMLInputElement>("#bwFormModel")?.value.trim() || "gpt-4o-mini",
          apiKey: qs<HTMLInputElement>("#bwFormApiKey")?.value.trim() || "",
          temperature: 0.3
        };
      } else {
        payload.cliConfig = {
          preset: qs<HTMLSelectElement>("#bwFormCliPreset")?.value || "python",
          command: qs<HTMLInputElement>("#bwFormCliCmd")?.value.trim() || "python3",
          args: (qs<HTMLTextAreaElement>("#bwFormCliArgs")?.value || "").split("\n").map((s) => s.trim()).filter(Boolean),
          timeoutMs: 15000
        };
      }
      try {
        await botApi(id ? `/api/bots/${encodeURIComponent(id)}` : "/api/bots", {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(payload)
        });
        toast(id ? "Bot 配置已更新" : "新 Bot 已上岗！", "success");
        closeBotModal();
        await refreshOverview();
      } catch (err) {
        toast(err instanceof Error ? err.message : "保存失败", "error");
      }
    });

    qs<HTMLButtonElement>("#bwLaunchMissionBtn")?.addEventListener("click", async () => {
      const btn = qs<HTMLButtonElement>("#bwLaunchMissionBtn");
      const goal = qs<HTMLInputElement>("#bwMissionGoal")?.value.trim() || "";
      const customerId = selectedCustomerId || "__all__";
      const workflowId = qs<HTMLSelectElement>("#bwOptionalWorkflow")?.value || undefined;
      const enableRedBlue = Boolean(qs<HTMLInputElement>("#bwEnableRedBlue")?.checked);
      if (!goal) {
        toast("请输入协同任务指令", "error");
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = "军团协同执行中…"; }
      try {
        const res = await botApi<{ mission: MissionItem }>("/api/bots/missions", {
          method: "POST",
          body: JSON.stringify({ goal, customerId, workflowId, enableRedBlue })
        });
        activeMissionId = res.mission.id;
        toast(workflowId ? "已按你指定的工作流启动执行！" : "总指挥已自主拆解任务并派发对应 Bot 开工！", "success");
        await refreshOverview();
        const latest = currentData?.missions.find((x) => x.id === activeMissionId);
        if (latest?.uiPlan?.autoStart) {
          const plan = latest.uiPlan;
          setTimeout(() => {
            void runUiAutopilot(plan);
          }, 420);
        } else if (latest?.uiAction?.view) {
          const targetView = latest.uiAction.view;
          setTimeout(() => {
            const navBtn = document.querySelector<HTMLButtonElement>(`.sidebar button[data-view="${targetView}"]`);
            if (navBtn) navBtn.click();
          }, 800);
        } else if (latest) {
          startSquadPlayback(latest);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : "任务派发失败", "error");
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "🚀 直接派任务"; }
        // 派发完自动清空手动指定客户与指定工作流，下一次依然是纯粹自主拆解
        selectedCustomerId = "__all__";
        const wfSelEl = qs<HTMLSelectElement>("#bwOptionalWorkflow");
        if (wfSelEl) wfSelEl.value = "";
        renderCustomerPicker();
      }
    });

    qs<HTMLButtonElement>("#bwInterveneBtn")?.addEventListener("click", async () => {
      const input = qs<HTMLInputElement>("#bwInterveneInput");
      const instruction = input?.value.trim() || "";
      if (!activeMissionId || !instruction) {
        toast("请先选择任务并输入插话纠偏指令", "error");
        return;
      }
      const btn = qs<HTMLButtonElement>("#bwInterveneBtn");
      if (btn) btn.disabled = true;
      try {
        await botApi(`/api/bots/missions/${encodeURIComponent(activeMissionId)}/intervene`, {
          method: "POST",
          body: JSON.stringify({ instruction })
        });
        if (input) input.value = "";
        toast("老板纠偏已下达，总控官已推翻旧路径重新思考并执行！", "success");
        await refreshOverview();
        const revised = currentData?.missions.find((x) => x.id === activeMissionId);
        if (revised?.uiPlan?.autoStart) {
          const plan = revised.uiPlan;
          setTimeout(() => {
            void runUiAutopilot(plan);
          }, 420);
        }
      } catch (err) {
        toast(err instanceof Error ? err.message : "插话失败", "error");
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }
  await refreshOverview();
  switchTab(activeTab);
}
