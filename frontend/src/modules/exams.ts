/**
 * 在线考试与题库。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { loadXlsx } from "./xlsx-loader";
import { type MysqlDumpPlan } from "../mysql-dump-import";
import { activateNavView, closeModal, confirmAction, openModal, state } from "../prototype-api";
import {
  type Exam, type ExamAssignment, type ExamAttempt, type ExamCandidate, type ExamImportQuestion, type ExamQuestion,
  type ExamReport
} from "./models";
import { renderDashboardKnowledgePanels } from "./dashboard";
import { type AppState, badge, escapeHtml, qs, qsa } from "./shared";
import { api, setButtonPending, toast } from "./ui";
import { assertImportFile } from "./trade-documents";
import { correctIndexesForQuestion, difficultyTone, examStatusText, examStatusTone, formatExamDate, isSubjectiveQuestion, questionTypeText } from "./kb-training";
import { downloadExamPoster, type ExamPosterData } from "./exam-poster";
import { openExamRevealCard } from "./exam-reveal-card";

let examTimerHandle: number | null = null;

function examRuntimeText(exam: Exam) {
  return ({ draft: "草稿", upcoming: "未开始", open: "进行中", expired: "已截止", closed: "已关闭" } as Record<string, string>)[exam.runtimeStatus || exam.status] || examStatusText(exam.status);
}

function examRuntimeTone(exam: Exam) {
  return ({ draft: "", upcoming: "amber", open: "green", expired: "red", closed: "red" } as Record<string, string>)[exam.runtimeStatus || exam.status] || examStatusTone(exam.status);
}

export function renderExams(exams: Exam[]) {
  const root = qs<HTMLElement>("#examWorkspace");
  if (!root) return;
  const canManage = state.examCanManage;
  if (!canManage) state.examWorkspaceMode = "mine";
  const mode = state.examWorkspaceMode;
  const activeExam = exams.find((item) => item.id === state.selectedExamId) || exams[0];
  state.selectedExamId = activeExam?.id || null;
  const tabs = canManage ? `<div class="exam-view-tabs" role="tablist"><button class="${mode === "manage" ? "active" : ""}" data-exam-mode="manage">考试管理</button><button class="${mode === "mine" ? "active" : ""}" data-exam-mode="mine">我的考试</button><button class="${mode === "results" ? "active" : ""}" data-exam-mode="results">成绩分析</button></div>` : "";
  const actions = canManage && mode === "manage" ? `<button class="btn" data-exam-bank>题库维护</button><button class="btn primary" data-exam-create>创建考试</button>` : "";
  root.innerHTML = `<div class="exam-workspace-head"><div><h1>${mode === "manage" ? "考试管理" : mode === "results" ? "成绩分析" : "我的考试"}</h1><span>${mode === "manage" ? "组卷、发布并跟踪团队考试" : mode === "results" ? "查看参考、通过与补考情况" : "查看分配给你的考试任务与成绩"}</span></div><div class="head-actions">${actions}</div></div>${tabs}<div id="examWorkspaceBody"></div>`;
  if (mode === "manage") {
    renderExamManagement(exams, state.examReport);
    const manageBody = qs<HTMLElement>("#examWorkspaceBody");
    manageBody?.insertAdjacentHTML("afterbegin", `<div id="examCliStrip" class="exam-cli-strip"><span>改卷 CLI 状态加载中…</span></div>`);
    void hydrateRunnerCliStrip();
  }
  else if (mode === "results") renderExamResultsWorkspace(exams);
  else renderMyExams(exams);
  qsa<HTMLButtonElement>("[data-exam-mode]", root).forEach((button) => button.addEventListener("click", () => {
    state.examWorkspaceMode = (button.dataset.examMode || "mine") as AppState["examWorkspaceMode"];
    renderExams(state.exams);
  }));
  qs("[data-exam-bank]", root)?.addEventListener("click", () => void openQuestionBankPage());
  qs("[data-exam-create]", root)?.addEventListener("click", () => void openExamCreateModal());
}

function renderExamManagement(exams: Exam[], report: ExamReport | null) {
  const body = qs<HTMLElement>("#examWorkspaceBody");
  if (!body) return;
  const selected = exams.find((item) => item.id === state.selectedExamId) || exams[0];
  body.innerHTML = `<div class="exam-metric-strip"><div><span>草稿</span><b>${exams.filter((item) => item.runtimeStatus === "draft").length}</b></div><div><span>进行中</span><b>${exams.filter((item) => item.runtimeStatus === "open").length}</b></div><div><span>累计参考</span><b>${report?.totalAttempts || 0}</b></div><div><span>平均通过率</span><b>${report?.totalAttempts ? Math.round(((report.passedAttempts || 0) / report.totalAttempts) * 100) : 0}%</b></div></div><div class="exam-ops-layout"><section class="panel exam-list-panel"><div class="exam-table-head"><span>考试</span><span>发布规则</span><span>参考进度</span><span>状态</span><span></span></div><div class="exam-table-body">${exams.length ? exams.map((exam) => `<article class="exam-table-row ${exam.id === selected?.id ? "selected" : ""}" data-manage-exam="${escapeHtml(exam.id)}"><div><b>${escapeHtml(exam.title)}</b><span>${escapeHtml(exam.category)} · ${exam.questionCount} 题 · ${exam.passScore || 80} 分及格</span></div><div><b>${exam.durationMinutes || 20} 分钟</b><span>${exam.startAt || exam.endAt ? `${formatExamDate(exam.startAt)} 至 ${formatExamDate(exam.endAt)}` : "长期有效"}</span></div><div><b>${exam.completedCount || 0} / ${exam.assignedCount || 0}</b><span>${exam.assignedCount ? Math.round(((exam.completedCount || 0) / exam.assignedCount) * 100) : 0}% 已参考</span></div><div>${badge(examRuntimeText(exam), examRuntimeTone(exam))}</div><button class="exam-row-more" title="查看考试">›</button></article>`).join("") : `<div class="empty-state"><b>还没有考试</b><span>从题库选择题目创建第一场考试。</span></div>`}</div></section><aside class="panel exam-inspector" id="examInspector"></aside></div>`;
  qsa<HTMLElement>("[data-manage-exam]", body).forEach((row) => row.addEventListener("click", () => { state.selectedExamId = row.dataset.manageExam || null; renderExamManagement(state.exams, state.examReport); }));
  renderExamInspector(selected);
}

function renderExamInspector(exam?: Exam) {
  const panel = qs<HTMLElement>("#examInspector");
  if (!panel) return;
  if (!exam) return void (panel.innerHTML = `<div class="empty-state"><b>选择一场考试</b></div>`);
  panel.innerHTML = `<div class="exam-inspector-head"><div><span>${escapeHtml(exam.category)}</span><h2>${escapeHtml(exam.title)}</h2></div>${badge(examRuntimeText(exam), examRuntimeTone(exam))}</div><p class="exam-instructions">${escapeHtml(exam.instructions || "尚未填写考试说明")}</p><dl class="exam-rule-grid"><div><dt>题量</dt><dd>${exam.questionCount} 题</dd></div><div><dt>时长</dt><dd>${exam.durationMinutes || 20} 分钟</dd></div><div><dt>及格线</dt><dd>${exam.passScore || 80} 分</dd></div><div><dt>作答次数</dt><dd>${exam.maxAttempts || 1} 次</dd></div></dl><div class="exam-inspector-actions">${exam.runtimeStatus === "draft" || exam.runtimeStatus === "upcoming" ? `<button class="btn primary" data-publish-exam>发布配置</button>` : ""}${exam.runtimeStatus === "open" || exam.runtimeStatus === "upcoming" ? `<button class="btn" data-close-exam>关闭考试</button>` : ""}<button class="btn" data-view-results>查看成绩</button><button class="btn danger" data-delete-exam>删除</button></div>`;
  qs("[data-publish-exam]", panel)?.addEventListener("click", () => void publishExam(exam.id));
  qs("[data-close-exam]", panel)?.addEventListener("click", () => void closeExam(exam.id));
  qs("[data-view-results]", panel)?.addEventListener("click", () => { state.examWorkspaceMode = "results"; renderExams(state.exams); });
  qs("[data-delete-exam]", panel)?.addEventListener("click", () => void deleteExam(exam.id));
}

function renderMyExams(exams: Exam[]) {
  const body = qs<HTMLElement>("#examWorkspaceBody");
  if (!body) return;
  const mine = exams.filter((exam) => exam.assignment || !state.examCanManage);
  // 待批阅的卷子已交卷、不需要考生再动手，只统计真正待完成的
  const pending = mine.filter((exam) => exam.runtimeStatus === "open" && exam.assignment?.status !== "passed" && exam.assignment?.status !== "submitted");
  body.innerHTML = `<div id="examCliStrip" class="exam-cli-strip"><span>改卷 CLI 状态加载中…</span></div><div class="exam-metric-strip candidate"><div><span>待完成</span><b>${pending.length}</b></div><div><span>进行中</span><b>${mine.filter((item) => item.assignment?.status === "in_progress").length}</b></div><div><span>已通过</span><b>${mine.filter((item) => item.assignment?.status === "passed").length}</b></div><div><span>个人最佳</span><b>${Math.max(0, ...mine.map((item) => item.bestScore || 0))}</b></div></div><section class="exam-candidate-section"><div class="exam-section-label"><h2>考试任务</h2><span>${pending.length} 场待处理</span></div><div class="exam-task-grid">${mine.length ? mine.map((exam) => {
    const status = exam.assignment?.status;
    const awaitingReview = status === "submitted";
    const canStart = exam.runtimeStatus === "open" && status !== "passed" && (exam.attemptsUsed || 0) < (exam.maxAttempts || 1);
    const hasResult = status === "passed" || (exam.attemptsUsed || 0) > 0;
    const action = exam.inProgressAttemptId ? "继续考试" : awaitingReview ? "查看批阅进度" : canStart ? (exam.publishTarget === "library" && !status ? "我要考这张" : "开始考试") : hasResult ? "查看结果" : exam.runtimeStatus === "upcoming" ? "尚未开始" : "已结束";
    return `<article class="exam-task-card"><div class="exam-task-top"><span>${escapeHtml(exam.category)}${exam.publishTarget === "library" ? " · 试卷库" : ""}</span>${badge(status === "passed" ? "已通过" : awaitingReview ? "待批阅" : exam.publishTarget === "library" && !status ? "自主选考" : examRuntimeText(exam), status === "passed" ? "green" : awaitingReview ? "amber" : exam.publishTarget === "library" && !status ? "amber" : examRuntimeTone(exam))}</div><h3>${escapeHtml(exam.title)}</h3><p>${escapeHtml(exam.instructions || "请在规定时间内完成考试。")}</p><div class="exam-task-facts"><span>${exam.questionCount} 题</span><span>${exam.durationMinutes || 20} 分钟</span><span>${exam.passScore || 80} 分及格</span><span>剩余 ${Math.max(0, (exam.maxAttempts || 1) - (exam.attemptsUsed || 0))} 次</span></div><div class="exam-task-deadline"><span>${exam.runtimeStatus === "upcoming" ? "开始" : "截止"}</span><b>${formatExamDate(exam.runtimeStatus === "upcoming" ? exam.startAt : exam.endAt)}</b></div><button class="btn ${canStart || exam.inProgressAttemptId ? "primary" : ""}" data-candidate-exam="${escapeHtml(exam.id)}" data-result-only="${(hasResult || awaitingReview) && !canStart && !exam.inProgressAttemptId ? "true" : "false"}" ${!canStart && !exam.inProgressAttemptId && !hasResult && !awaitingReview ? "disabled" : ""}>${action}</button></article>`;
  }).join("") : `<div class="empty-state"><b>还没有待考的卷子</b><span>管理员单独指派的考试、和试卷库放出来让你自选的卷子，都会显示在这里。如果管理员刚发卷，刷新一下就能看到。</span></div>`}</div></section>`;
  qsa<HTMLButtonElement>("[data-candidate-exam]", body).forEach((button) => button.addEventListener("click", () => button.dataset.resultOnly === "true" ? void openExamResult(button.dataset.candidateExam || "") : void openExamModal(button.dataset.candidateExam || "")));
  void hydrateRunnerCliStrip();
}

/* ------------------------------------------------------------------ *
 * 改卷 CLI：自己绑 / 借管理员的
 * ------------------------------------------------------------------ */

interface RunnerGrantView {
  id: string;
  runnerId: string;
  runnerName: string;
  runnerOwnerName: string;
  status: "pending" | "approved" | "rejected" | "revoked";
  expiresAt: string;
  examId: string;
  reason: string;
  expired: boolean;
  requesterName?: string;
  usedCount?: number;
  lastUsedAt?: string;
}
interface RunnerGrantPayload {
  grants: RunnerGrantView[];
  /** 已经生效、还没到期的授权（管理员看自己发出去的）。 */
  active?: RunnerGrantView[];
  borrowable: { id: string; displayName: string; ownerId: string; ownerName: string }[];
  activeRunnerIds: string[];
  pendingForMe: number;
  canManage: boolean;
}

const GRANT_STATUS_TEXT: Record<RunnerGrantView["status"], string> = {
  pending: "待管理员同意",
  approved: "已生效",
  rejected: "未同意",
  revoked: "已撤销"
};

async function hydrateRunnerCliStrip() {
  const strip = qs<HTMLElement>("#examCliStrip");
  if (!strip) return;
  let payload: RunnerGrantPayload;
  try {
    payload = await api<RunnerGrantPayload>("/api/exam-runner-grants");
  } catch {
    strip.innerHTML = `<span>改卷 CLI 状态暂时读不到，稍后重试。</span>`;
    return;
  }
  const approved = payload.grants.filter((grant) => grant.status === "approved" && !grant.expired);
  const pending = payload.grants.filter((grant) => grant.status === "pending");
  const ownCount = payload.borrowable.length;
  const stateText = approved.length
    ? `已借到「${approved.map((grant) => grant.runnerName).join("、")}」，简答题会优先用它批`
    : pending.length
      ? `已申请「${pending.map((grant) => grant.runnerName).join("、")}」，等管理员同意`
      : ownCount
        ? "简答题默认用你自己绑的 CLI；借管理员的需要申请"
        : "还没有可用的改卷 CLI，建议先在自己的电脑上绑一台";
  const actions = [
    `<button class="btn ghost" id="examBindRunner">绑定我的 CLI</button>`,
    ownCount ? `<button class="btn" id="examGrantApply">申请借用管理员的 CLI</button>` : "",
    approved.length ? `<button class="btn ghost" id="examGrantRevoke">撤销借用</button>` : "",
    payload.canManage ? `<button class="btn ${payload.pendingForMe ? "primary" : "ghost"}" id="examGrantReview">CLI 借用${payload.pendingForMe ? `（待批 ${payload.pendingForMe}）` : "管理"}</button>` : ""
  ].filter(Boolean).join("");
  strip.innerHTML = `<div><b>改卷 CLI</b><span>${escapeHtml(stateText)}</span></div><div class="exam-cli-actions">${actions}</div>`;
  qs("#examBindRunner")?.addEventListener("click", () => void openRunnerBind());
  qs("#examGrantApply")?.addEventListener("click", () => openRunnerGrantApply(payload));
  qs("#examGrantRevoke")?.addEventListener("click", () => void revokeRunnerGrant(approved[0]));
  qs("#examGrantReview")?.addEventListener("click", () => void openRunnerGrantReview());
}

/**
 * 考生绑自己的 CLI：生成一次性配对码 + 可复制命令。
 * 配对成功后简答题优先派到考生自己的机器，不必借管理员的。
 */
async function openRunnerBind() {
  let pairing: { pairingCode: string; expiresAt: string; command: string };
  try {
    const result = await api<{ data: { pairingCode: string; expiresAt: string; command: string } }>(
      "/api/integrations/local-runners/pairings",
      { method: "POST", body: JSON.stringify({ deviceName: "我的改卷 CLI" }) });
    pairing = result.data;
  } catch (error) {
    return void toast(error instanceof Error ? error.message : "配对码生成失败", "error");
  }
  const command = pairing.command.replace(/--workspace\s+"?\/path\/to\/workspace"?/u, "--workspace <你的工作目录>");
  openModal("绑定我的 CLI 改卷", `<div class="exam-grant-form">
    <p class="exam-grant-hint">在自己电脑上装好 GoodJob Runner 后执行下面这条命令，配对成功后简答题会优先派到你这台机器批。</p>
    <div class="form-field"><label>配对命令（${new Date(pairing.expiresAt).toLocaleString("zh-CN")} 前有效，只能用一次）</label>
      <pre class="exam-pair-command">${escapeHtml(command)}</pre>
    </div>
    <p class="exam-grant-hint">配好后状态条会变成「已用自己的 CLI」；本机没有 CLI 时，可以申请借用管理员的。</p>
  </div>`, `<button class="btn" data-modal-close>关闭</button><button class="btn primary" id="examCopyPairCommand">复制命令</button>`);
  qs("#examCopyPairCommand")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast("配对命令已复制", "success");
    } catch {
      toast("复制失败，请手动选中命令", "error");
    }
  });
}

function openRunnerGrantApply(payload: RunnerGrantPayload) {
  if (!payload.borrowable.length) return void toast("同团队没有在线可借的 Runner", "error");
  openModal("借用管理员的 CLI 改卷", `<div class="exam-grant-form"><p class="exam-grant-hint">借用后将用对方的机器批你的简答题，授权 24 小时有效，可随时撤销。选择题仍由系统判分。</p><div class="form-field"><label>用哪台 Runner</label><select id="examGrantRunner">${payload.borrowable.map((runner) => `<option value="${escapeHtml(runner.id)}">${escapeHtml(runner.displayName)} · ${escapeHtml(runner.ownerName)}</option>`).join("")}</select></div><div class="form-field"><label>申请理由（可选）</label><textarea id="examGrantReason" rows="2" placeholder="例如：我这台机器没装 codex，想借管理员那台批一次"></textarea></div></div>`,
    `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="examGrantSubmit">提交申请</button>`);
  qs<HTMLButtonElement>("#examGrantSubmit")?.addEventListener("click", async () => {
    const button = qs<HTMLButtonElement>("#examGrantSubmit")!;
    const runnerId = qs<HTMLSelectElement>("#examGrantRunner")?.value || "";
    try {
      setButtonPending(button, true, "提交申请", "提交中");
      await api("/api/exam-runner-grants", { method: "POST", body: JSON.stringify({ runnerId, reason: qs<HTMLTextAreaElement>("#examGrantReason")?.value.trim() || "" }) });
      closeModal();
      toast("申请已发出，管理员同意后简答题会自动用那台 CLI");
      await hydrateRunnerCliStrip();
    } catch (error) {
      setButtonPending(button, false, "提交申请", "提交中");
      toast(error instanceof Error ? error.message : "申请失败", "error");
    }
  });
}

async function revokeRunnerGrant(grant?: RunnerGrantView) {
  if (!grant) return;
  if (!await confirmAction({
    title: "撤销 CLI 借用",
    message: `将停止借用「${grant.runnerName}」。`,
    consequences: ["之后交卷的简答题改回用你自己的 CLI", "已经批完的分数不受影响"],
    confirmLabel: "撤销"
  })) return;
  try {
    await api(`/api/exam-runner-grants/${grant.id}`, { method: "PATCH", body: JSON.stringify({ action: "revoke" }) });
    toast("已撤销借用");
    await hydrateRunnerCliStrip();
  } catch (error) {
    toast(error instanceof Error ? error.message : "撤销失败", "error");
  }
}

async function openRunnerGrantReview() {
  const payload = await api<RunnerGrantPayload>("/api/exam-runner-grants?scope=review");
  const active = payload.active || [];
  const pendingRows = payload.grants.map((grant) => `<tr><td><b>${escapeHtml(grant.requesterName || "")}</b></td><td>${escapeHtml(grant.runnerName)}</td><td>${escapeHtml(grant.reason || "—")}</td><td class="exam-grant-actions"><button class="btn primary" data-grant-approve="${escapeHtml(grant.id)}">同意</button><button class="btn" data-grant-reject="${escapeHtml(grant.id)}">拒绝</button></td></tr>`).join("");
  const activeRows = active.map((grant) => {
    // 先归一到分钟再拆，否则 59 分 40 秒会被四舍五入成「60 分」
    const totalMinutes = Math.max(0, Math.floor((Date.parse(grant.expiresAt || "") - Date.now()) / 60_000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const used = Number(grant.usedCount || 0);
    return `<tr><td><b>${escapeHtml(grant.requesterName || "")}</b></td><td>${escapeHtml(grant.runnerName)}</td><td>${used ? `已用 ${used} 次` : "还没用过"}</td><td>剩 ${hours} 小时 ${minutes} 分</td><td class="exam-grant-actions"><button class="btn" data-grant-revoke="${escapeHtml(grant.id)}">提前收回</button></td></tr>`;
  }).join("");

  openModal("CLI 借用审批", `<div class="exam-grant-review">
    <p class="exam-grant-hint">同意后 24 小时内，对方的简答题会派到这台上批阅；到期自动失效，也可以提前收回。</p>
    <h3 class="exam-grant-section">待审批${payload.grants.length ? `（${payload.grants.length}）` : ""}</h3>
    ${payload.grants.length ? `<table><thead><tr><th>申请人</th><th>Runner</th><th>理由</th><th></th></tr></thead><tbody>${pendingRows}</tbody></table>` : `<div class="empty-state"><b>没有待审批的申请</b></div>`}
    <h3 class="exam-grant-section">已生效${active.length ? `（${active.length}）` : ""}</h3>
    ${active.length ? `<table><thead><tr><th>申请人</th><th>Runner</th><th>使用情况</th><th>剩余时间</th><th></th></tr></thead><tbody>${activeRows}</tbody></table>` : `<div class="empty-state"><b>当前没有生效中的授权</b></div>`}
  </div>`, `<button class="btn" data-modal-close>关闭</button>`);

  const decide = async (id: string, action: "approve" | "reject" | "revoke") => {
    try {
      await api(`/api/exam-runner-grants/${id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast(action === "approve" ? "已同意，24 小时内有效" : action === "reject" ? "已拒绝" : "已收回授权");
      closeModal();
      await hydrateRunnerCliStrip();
      await openRunnerGrantReview();
    } catch (error) {
      toast(error instanceof Error ? error.message : "处理失败", "error");
    }
  };
  qsa<HTMLButtonElement>("[data-grant-approve]").forEach((button) => button.addEventListener("click", () => void decide(button.dataset.grantApprove || "", "approve")));
  qsa<HTMLButtonElement>("[data-grant-reject]").forEach((button) => button.addEventListener("click", () => void decide(button.dataset.grantReject || "", "reject")));
  qsa<HTMLButtonElement>("[data-grant-revoke]").forEach((button) => button.addEventListener("click", () => void decide(button.dataset.grantRevoke || "", "revoke")));
}

function renderExamResultsWorkspace(exams: Exam[]) {
  const body = qs<HTMLElement>("#examWorkspaceBody");
  if (!body) return;
  const selected = exams.find((item) => item.id === state.selectedExamId) || exams[0];
  body.innerHTML = `<div class="exam-results-layout"><aside class="panel exam-result-exams">${exams.map((exam) => `<button class="${exam.id === selected?.id ? "active" : ""}" data-result-exam="${escapeHtml(exam.id)}"><span>${escapeHtml(exam.title)}</span><small>${exam.completedCount || 0}/${exam.assignedCount || 0} 已参考</small></button>`).join("")}</aside><section class="panel exam-result-detail" id="examResultDetail"><div class="exam-workspace-loading"><b>成绩加载中</b></div></section></div>`;
  qsa<HTMLButtonElement>("[data-result-exam]", body).forEach((button) => button.addEventListener("click", () => { state.selectedExamId = button.dataset.resultExam || null; renderExamResultsWorkspace(state.exams); }));
  if (selected) void loadExamResults(selected.id);
}

async function loadExamResults(id: string) {
  const panel = qs<HTMLElement>("#examResultDetail");
  if (!panel) return;
  try {
    const result = await api<{
      exam: Exam;
      assignments: Array<ExamAssignment & { userName: string; attempts: ExamAttempt[]; attemptTotal?: number }>;
      total?: number;
      summary?: { assigned: number; submitted: number; passed: number; passRate: number; pendingReview: number };
      pendingReviewCount: number;
    }>(`/api/exams/${id}/results`);
    const assignedTotal = result.summary?.assigned ?? result.total ?? result.assignments.length;
    const passed = result.summary?.passed ?? result.assignments.filter((item) => item.status === "passed").length;
    const passRate = result.summary?.passRate ?? (assignedTotal ? Math.round((passed / assignedTotal) * 100) : 0);
    const pendingReviewCount = result.summary?.pendingReview ?? result.pendingReviewCount ?? 0;
    const statusText = (status: string) => status === "passed" ? "已通过" : status === "submitted" ? "待批阅" : status === "pending" ? "未参考" : status === "in_progress" ? "答题中" : "未通过";
    const statusTone = (status: string) => status === "passed" ? "green" : status === "failed" ? "red" : status === "submitted" ? "amber" : "";
    panel.innerHTML = `<div class="exam-result-head"><div><span>${escapeHtml(result.exam.category)}</span><h2>${escapeHtml(result.exam.title)}</h2></div><div class="exam-result-kpi"><div><b>${passRate}%</b><span>通过率 · ${assignedTotal} 人</span></div>${pendingReviewCount ? `<div class="pending"><b>${pendingReviewCount}</b><span>待批阅</span></div>` : ""}</div></div>${pendingReviewCount ? `<div class="exam-review-banner"><b>有 ${pendingReviewCount} 份答卷等待批阅</b><span>简答题批阅完成后自动出总分，不批阅不会计入通过率。</span></div>` : ""}<div class="exam-result-table"><div class="exam-result-row head"><span>成员</span><span>状态</span><span>次数</span><span>最高分</span><span>最近提交</span></div>${result.assignments.length ? result.assignments.map((item) => {
      const pendingAttempt = item.attempts.find((attempt) => attempt.reviewStatus === "pending");
      // 已出分的卷子也要能进批阅弹窗：里面有「重新批阅」，否则降级成建议分后没有回头路
      const gradedAttempt = pendingAttempt ? null : item.attempts.find((attempt) => attempt.reviewStatus === "reviewed");
      const reviewEntry = pendingAttempt
        ? `<button class="exam-review-entry" data-review-attempt="${escapeHtml(pendingAttempt.id)}" data-review-exam="${escapeHtml(id)}">去批阅</button>`
        : gradedAttempt
          ? `<button class="exam-review-entry ghost" data-review-attempt="${escapeHtml(gradedAttempt.id)}" data-review-exam="${escapeHtml(id)}" title="查看批阅详情或重新批阅">复核</button>`
          : "";
      return `<div class="exam-result-row"><b>${escapeHtml(item.userName)}${reviewEntry}</b><span>${badge(statusText(item.status), statusTone(item.status))}</span><span>${item.attemptCount}</span><strong>${item.bestScore}</strong><span>${formatExamDate(item.attempts[0]?.submittedAt)}</span></div>`;
    }).join("") : `<div class="empty-state"><b>尚未指派考生</b></div>`}</div>`;
    qsa<HTMLButtonElement>("[data-review-attempt]", panel).forEach((button) => button.addEventListener("click", () => void openExamReviewModal(button.dataset.reviewExam || id, button.dataset.reviewAttempt || "")));
  } catch (error) {
    panel.innerHTML = `<div class="empty-state"><b>成绩加载失败</b><span>${escapeHtml(error instanceof Error ? error.message : "请稍后重试")}</span></div>`;
  }
}

/**
 * 批阅弹窗：逐题对照参考答案打分。
 *
 * 分数用 0-100 的得分率，避免不同题目分值口径不一致；后端按权重换算成最终分。
 */
async function openExamReviewModal(examId: string, attemptId: string) {
  if (!examId || !attemptId) return;
  try {
    const detail = await api<{
      exam: Exam;
      attempt: ExamAttempt;
      candidate: { id: string; name: string } | null;
      questions: Array<ExamQuestion & { subjective?: boolean }>;
    }>(`/api/exams/${examId}/attempts/${attemptId}/review`);
    const subjective = detail.questions.filter((question) => question.subjective);
    if (!subjective.length) {
      toast("这份答卷没有需要人工批阅的题目", "error");
      return;
    }
    const objective = detail.questions.filter((question) => !question.subjective);
    const objectiveHit = objective.filter((question) => {
      const raw = detail.attempt.answers[question.id];
      const selected = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
      return selected.slice().sort((a, b) => a - b).join(",") === correctIndexesForQuestion(question).join(",");
    }).length;
    const machineGraded = ["local-cli", "model", "heuristic"].includes(String(detail.attempt.gradingEngine || ""));
    const regradeButton = machineGraded
      ? `<button class="btn ghost" id="regradeExamAttempt" title="清空机器给出的草稿分，重新走一遍 CLI 批阅">重新批阅（第 ${detail.attempt.gradingRound || 1} 轮 · ${escapeHtml(gradingEngineLabel(detail.attempt))}）</button>`
      : "";
    openModal(`${detail.exam.title} · 批阅`, `
      <div class="exam-review-head"><div><h2>${escapeHtml(detail.candidate?.name || "未知考生")}</h2><span>${formatExamDate(detail.attempt.submittedAt)} 交卷 · ${detail.questions.length} 题，其中简答 ${subjective.length} 题</span></div>${objective.length ? `<div class="exam-review-objective"><b>${objectiveHit} / ${objective.length}</b><span>客观题答对</span></div>` : ""}</div>
      <div class="exam-review-sheet">
        ${subjective.map((question, index) => {
          const answerText = typeof detail.attempt.answers[question.id] === "string" ? String(detail.attempt.answers[question.id]).trim() : "";
          const saved = detail.attempt.reviews?.[question.id];
          return `<section class="exam-review-question" data-review-question="${escapeHtml(question.id)}">
            <div class="exam-review-question-head"><span>主观题 ${index + 1}</span>${badge(questionTypeText(question), "amber")}${question.points ? badge(`${question.points} 分权重`, "") : ""}</div>
            <h3>${escapeHtml(question.stem)}</h3>
            <div class="exam-review-answer"><span>考生作答</span><p>${answerText ? escapeHtml(answerText) : "（未作答）"}</p></div>
            <div class="exam-review-reference"><span>参考答案</span><p>${escapeHtml(question.referenceAnswer || "题库未填写参考答案")}</p>${(question.keywords || []).length ? `<div class="exam-review-keywords">${(question.keywords || []).map((keyword) => `<i>${escapeHtml(keyword)}</i>`).join("")}</div>` : ""}</div>
            <div class="exam-review-score"><label>得分率</label><input type="number" min="0" max="100" step="1" data-review-score value="${saved ? saved.score : ""}" placeholder="0-100"><span>%</span><input type="text" data-review-comment placeholder="评语（可选）" value="${escapeHtml(saved?.comment || "")}"></div>
          </section>`;
        }).join("")}
      </div>
    `, `${regradeButton}<button class="btn" data-modal-close>取消</button><button class="btn primary" id="submitExamReviewButton">提交批阅</button>`);
    qs<HTMLButtonElement>("#regradeExamAttempt")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      const confirmed = await confirmAction({
        title: "重新批阅这份答卷",
        message: "会清空当前的机器评分，重新走一遍「本地 CLI → 模型 → 采分点」。",
        consequences: ["客观题分数不受影响，每次都按标准答案重算", "简答题若派到 CLI，批完会给考生重新发一次成绩通知", "重批期间这份卷子会短暂回到待批阅"],
        confirmLabel: "重新批阅"
      });
      if (!confirmed) return;
      try {
        setButtonPending(button, true, "重新批阅", "派单中");
        const result = await api<{ attempt: ExamAttempt; outcome: { deferred: boolean; note: string } }>(`/api/exam-attempts/${attemptId}/regrade`, { method: "POST", body: "{}" });
        closeModal();
        toast(result.outcome?.deferred ? `已重新派单：${result.outcome.note}` : `已重新批阅：${result.attempt.score} 分`);
        await refreshExamData();
      } catch (error) {
        setButtonPending(button, false, "重新批阅", "派单中");
        toast(error instanceof Error ? error.message : "重新批阅失败", "error");
      }
    });

    qs<HTMLButtonElement>("#submitExamReviewButton")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      const reviews: Record<string, { score: number; comment: string }> = {};
      for (const section of qsa<HTMLElement>("[data-review-question]")) {
        const questionId = section.dataset.reviewQuestion || "";
        const raw = qs<HTMLInputElement>("[data-review-score]", section)?.value.trim() || "";
        if (!raw) {
          toast("请为每道简答题打分，0 分也要显式填写", "error");
          return;
        }
        const score = Number(raw);
        if (!Number.isFinite(score) || score < 0 || score > 100) {
          toast("得分率需在 0-100 之间", "error");
          return;
        }
        reviews[questionId] = { score, comment: qs<HTMLInputElement>("[data-review-comment]", section)?.value.trim() || "" };
      }
      try {
        button.disabled = true;
        button.textContent = "提交中";
        const result = await api<{ attempt: ExamAttempt; exam: Exam }>(`/api/exam-attempts/${attemptId}/review`, {
          method: "PATCH",
          body: JSON.stringify({ reviews })
        });
        closeModal();
        await refreshExamData();
        if (state.examWorkspaceMode === "results" && state.selectedExamId) void loadExamResults(state.selectedExamId);
        toast(`批阅完成：${result.attempt.score} 分，${result.attempt.passed ? "已通过" : "未通过"}`);
      } catch (error) {
        button.disabled = false;
        button.textContent = "提交批阅";
        toast(error instanceof Error ? error.message : "批阅提交失败", "error");
      }
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : "批阅详情加载失败", "error");
  }
}

async function renderExamPreview(exam?: Exam) {
  const paper = qs<HTMLElement>("#exam .exam-grid > .panel .exam-paper");
  const headBadge = qs<HTMLElement>("#exam .exam-grid > .panel .section-head .badge");
  const progressPanel = qs<HTMLElement>("#exam .exam-sidebar .panel:first-child");
  if (!paper) return;
  if (!exam) {
    paper.innerHTML = `<div class="empty-state"><b>暂无考试预览</b><span>创建考试后这里会展示真实题目。</span></div>`;
    return;
  }
  try {
    const detail = await api<{ exam: Exam; questions: ExamQuestion[]; latestAttempt: ExamAttempt | null; report: ExamReport }>(`/api/exams/${exam.id}/detail`);
    Object.assign(exam, detail.exam);
    state.examReport = detail.report;
    const answered = detail.latestAttempt?.totalQuestions || 0;
    const correct = detail.latestAttempt?.correctCount || 0;
    if (headBadge) headBadge.textContent = `${detail.exam.durationMinutes || 20} 分钟 · ${detail.exam.passScore || 80} 分及格`;
    paper.innerHTML = detail.questions.length ? detail.questions.slice(0, 4).map((question, index) => `
      <div class="question-card" data-preview-question="${escapeHtml(question.id)}">
        <div class="question-meta"><span>${escapeHtml(question.category)} · ${questionTypeText(question)}</span>${badge(question.difficulty === "hard" ? "高阶" : question.difficulty === "easy" ? "基础" : "应用", difficultyTone(question.difficulty))}</div>
        <h3>${index + 1}. ${escapeHtml(question.stem)}</h3>
        ${isSubjectiveQuestion(question)
          ? `<div class="option-row"><span class="active">参考答案：${escapeHtml(question.referenceAnswer || "未填写")}</span></div>`
          : `<div class="option-row">${question.options.map((option, optionIndex) => `<span class="${correctIndexesForQuestion(question).includes(optionIndex) ? "active" : ""}">${String.fromCharCode(65 + optionIndex)}. ${escapeHtml(option)}</span>`).join("")}</div>`}
      </div>`).join("") : `<div class="empty-state"><b>题库为空</b></div>`;
    if (progressPanel) {
      progressPanel.innerHTML = `
        <div class="progress-ring" style="background:conic-gradient(var(--brand) 0 ${detail.exam.passRate}%, #e7edf6 ${detail.exam.passRate}% 100%)"><b>${detail.exam.passRate}%</b></div>
        <div class="section-head"><div class="section-title"><div><h2>考试进度</h2><span>${escapeHtml(detail.exam.title)}</span></div></div>${badge(`${detail.exam.questionCount} 题`, "")}</div>
        <table class="mini-table"><tbody><tr><td>最近已答</td><td>${answered}/${detail.exam.questionCount}</td></tr><tr><td>最近正确</td><td>${correct}</td></tr><tr><td>及格线</td><td>${detail.exam.passScore || 80} 分</td></tr><tr><td>最近成绩</td><td>${detail.latestAttempt ? `${detail.latestAttempt.score} 分` : "未参加"}</td></tr></tbody></table>`;
    }
  } catch (error) {
    paper.innerHTML = `<div class="empty-state"><b>考试预览加载失败</b><span>${escapeHtml(error instanceof Error ? error.message : "请稍后重试")}</span></div>`;
  }
}

function renderExamReport() {
  const report = state.examReport;
  const sections = qsa<HTMLElement>("#exam .matrix-grid .panel");
  if (!report || sections.length < 3) return;
  const [stats, retakes, types] = sections;
  const statBody = qs<HTMLElement>("tbody", stats);
  if (statBody) {
    statBody.innerHTML = report.categoryRows.length ? report.categoryRows.slice(0, 5).map((row) => `<tr><td>${escapeHtml(row.title)}</td><td>${row.participants}</td><td>${row.passRate}%</td><td>${row.avgScore}</td></tr>`).join("") : `<tr><td colspan="4">暂无成绩记录</td></tr>`;
  }
  const retakeBody = qs<HTMLElement>("tbody", retakes);
  if (retakeBody) {
    const rows = report.latestAttempts.filter((item) => !item.passed).slice(0, 5);
    retakeBody.innerHTML = rows.length ? rows.map((attempt) => `<tr><td>${escapeHtml(attempt.userName || "未知")}</td><td>${escapeHtml(attempt.category || "未分类")}</td><td>${badge(`${attempt.score} 分 · 待补考`, "red")}</td></tr>`).join("") : `<tr><td colspan="3">暂无补考人员</td></tr>`;
  }
  const typeBody = qs<HTMLElement>("tbody", types);
  if (typeBody) {
    typeBody.innerHTML = report.difficultyRows.map((row) => `<tr><td>${escapeHtml(row.label)}</td><td>${row.count}</td><td>${row.ratio}%</td></tr>`).join("");
  }
}

function examAnswersFromUi() {
  const answers: Record<string, number | number[] | string> = {};
  qsa<HTMLElement>("#appModal [data-question]").forEach((question) => {
    const questionId = question.dataset.question || "";
    const text = qs<HTMLTextAreaElement>("[data-answer-text]", question);
    if (text) {
      const value = text.value.trim();
      if (value) answers[questionId] = value.slice(0, 8000);
      return;
    }
    const row = qs<HTMLElement>(".exam-answer-options", question);
    const active = qsa<HTMLElement>("[data-option-index].active", question);
    if (!active.length) return;
    const selected = active.map((item) => Number(item.dataset.optionIndex || 0));
    answers[questionId] = row?.dataset.questionType === "multiple" ? selected : selected[0];
  });
  return answers;
}

function questionAnswered(question: HTMLElement) {
  const text = qs<HTMLTextAreaElement>("[data-answer-text]", question);
  if (text) return text.value.trim().length > 0;
  return qsa("[data-option-index].active", question).length > 0;
}

function refreshExamTakingProgress() {
  const questions = qsa<HTMLElement>("#appModal [data-question]");
  const answered = questions.filter(questionAnswered).length;
  const value = qs<HTMLElement>("#examAnsweredCount");
  const fill = qs<HTMLElement>("#examAnswerProgress");
  if (value) value.textContent = `${answered} / ${questions.length}`;
  if (fill) fill.style.width = `${Math.round((answered / Math.max(questions.length, 1)) * 100)}%`;
  questions.forEach((question) => qs<HTMLElement>(`[data-exam-nav="${CSS.escape(question.dataset.question || "")}"]`)?.classList.toggle("answered", questionAnswered(question)));
}

async function openExamModal(id: string) {
  try {
    const result = await api<{ exam: Exam; attempt: ExamAttempt; questions: ExamQuestion[]; resumed: boolean }>(`/api/exams/${id}/start`, { method: "POST", body: "{}" });
    const answers = { ...result.attempt.answers };
    openModal(result.exam.title, `<div class="exam-taking-shell"><header class="exam-taking-head"><div><span>${escapeHtml(result.exam.category)}</span><b>${result.questions.length} 题 · ${result.exam.passScore || 80} 分及格</b></div><div class="exam-save-state" id="examSaveState">${result.resumed ? "已恢复上次进度" : "答案自动保存"}</div><div class="exam-countdown"><span>剩余时间</span><b id="examCountdown">--:--</b></div></header><div class="exam-taking-layout"><aside class="exam-question-nav"><div><span>答题进度</span><b id="examAnsweredCount">0 / ${result.questions.length}</b></div><div class="exam-answer-track"><i id="examAnswerProgress"></i></div><div class="exam-nav-grid">${result.questions.map((question, index) => `<button data-exam-nav="${escapeHtml(question.id)}">${index + 1}</button>`).join("")}</div><small>答案变更后自动保存</small></aside><main class="exam-question-stage">${result.questions.map((question, index) => {
      const selectedRaw = answers[question.id];
      const type = question.questionType || "single";
      if (type === "short") {
        const textValue = typeof selectedRaw === "string" ? selectedRaw : "";
        return `<section class="exam-live-question" data-question="${escapeHtml(question.id)}"><div class="exam-live-meta"><span>第 ${index + 1} 题 / 共 ${result.questions.length} 题</span>${badge(questionTypeText(question), "amber")}</div><h2>${escapeHtml(question.stem)}</h2><div class="exam-answer-text-wrap"><textarea class="exam-answer-text" data-answer-text rows="6" maxlength="8000" placeholder="请在此作答，交卷后由主管批阅">${escapeHtml(textValue)}</textarea><div class="exam-answer-text-foot"><span>简答题，交卷后进入人工批阅</span><b data-answer-length>${textValue.length}</b></div></div></section>`;
      }
      const selected = Array.isArray(selectedRaw) ? selectedRaw : typeof selectedRaw === "number" ? [selectedRaw] : [];
      return `<section class="exam-live-question" data-question="${escapeHtml(question.id)}"><div class="exam-live-meta"><span>第 ${index + 1} 题 / 共 ${result.questions.length} 题</span>${badge(questionTypeText(question), type === "multiple" ? "amber" : "")}</div><h2>${escapeHtml(question.stem)}</h2><div class="exam-answer-options" data-question-type="${type}">${question.options.map((option, optionIndex) => `<button type="button" class="${selected.includes(optionIndex) ? "active" : ""}" data-option-index="${optionIndex}"><i>${String.fromCharCode(65 + optionIndex)}</i><span>${escapeHtml(option)}</span></button>`).join("")}</div></section>`;
    }).join("")}</main></div></div>`, `<button class="btn" data-modal-close>暂时离开</button><button class="btn primary" id="submitExamButton">确认交卷</button>`, { closeOnBackdrop: false });
    const modal = qs<HTMLElement>("#appModal .modal");
    modal?.classList.add("exam-taking-modal");
    const modalBody = qs<HTMLElement>("#appModal .modal-body");
    if (modalBody) modalBody.scrollTop = 0;
    let saveTimer: number | null = null;
    const saveAnswers = async () => {
      const saveState = qs<HTMLElement>("#examSaveState");
      try {
        if (saveState) saveState.textContent = "保存中";
        await api(`/api/exam-attempts/${result.attempt.id}/answers`, { method: "PATCH", body: JSON.stringify({ answers: examAnswersFromUi() }) });
        if (saveState) saveState.textContent = `已保存 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}`;
      } catch (error) {
        if (saveState) saveState.textContent = "保存失败，请重试";
        toast(error instanceof Error ? error.message : "答案保存失败", "error");
      }
    };
    qsa<HTMLButtonElement>("#appModal .exam-answer-options [data-option-index]").forEach((option) => option.addEventListener("click", () => {
      const row = option.closest<HTMLElement>(".exam-answer-options")!;
      if (row.dataset.questionType === "multiple") option.classList.toggle("active");
      else {
        qsa<HTMLElement>("[data-option-index]", row).forEach((item) => item.classList.remove("active"));
        option.classList.add("active");
      }
      if (modalBody) modalBody.scrollTop = 0;
      refreshExamTakingProgress();
      if (saveTimer) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => void saveAnswers(), 450);
    }));
    qsa<HTMLTextAreaElement>("#appModal .exam-answer-text[data-answer-text]").forEach((textarea) => textarea.addEventListener("input", () => {
      const counter = textarea.closest<HTMLElement>(".exam-answer-text-wrap")?.querySelector<HTMLElement>("[data-answer-length]");
      if (counter) counter.textContent = String(textarea.value.trim().length);
      refreshExamTakingProgress();
      if (saveTimer) window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => void saveAnswers(), 600);
    }));
    const questionStage = qs<HTMLElement>(".exam-question-stage");
    qsa<HTMLButtonElement>("[data-exam-nav]").forEach((button) => button.addEventListener("click", () => {
      const target = qs<HTMLElement>(`[data-question="${CSS.escape(button.dataset.examNav || "")}"]`);
      if (target && questionStage) questionStage.scrollTo({ top: Math.max(0, target.offsetTop - 16), behavior: "smooth" });
    }));
    refreshExamTakingProgress();
    if (examTimerHandle) window.clearInterval(examTimerHandle);
    const updateTimer = () => {
      const node = qs<HTMLElement>("#examCountdown");
      if (!node) {
        if (examTimerHandle) window.clearInterval(examTimerHandle);
        examTimerHandle = null;
        return;
      }
      const remaining = Math.max(0, new Date(result.attempt.expiresAt || "").getTime() - Date.now());
      const minutes = Math.floor(remaining / 60_000);
      const seconds = Math.floor((remaining % 60_000) / 1000);
      node.textContent = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
      node.classList.toggle("urgent", remaining <= 5 * 60_000);
      if (remaining <= 0) void submitExam(result.attempt.id, true);
    };
    updateTimer();
    examTimerHandle = window.setInterval(updateTimer, 1000);
    qs("#submitExamButton")?.addEventListener("click", () => void submitExam(result.attempt.id));
  } catch (error) {
    toast(error instanceof Error ? error.message : "无法开始考试", "error");
    if (/最大作答次数|已经交卷/.test(error instanceof Error ? error.message : "")) void openExamResult(id);
  }
}

async function submitExam(attemptId: string, automatic = false) {
  const answers = examAnswersFromUi();
  const total = qsa<HTMLElement>("#appModal [data-question]").length;
  const unanswered = Math.max(0, total - Object.keys(answers).length);
  if (!automatic && !window.confirm(unanswered ? `还有 ${unanswered} 题未作答，仍要交卷吗？` : "确认提交试卷吗？提交后本次作答不能修改。")) return;
  const button = qs<HTMLButtonElement>("#submitExamButton");
  if (button) { button.disabled = true; button.textContent = automatic ? "超时交卷中" : "交卷中"; }
  try {
    const result = await api<{ attempt: ExamAttempt; exam: Exam; report: ExamReport; canReview: boolean }>(`/api/exam-attempts/${attemptId}/submit`, { method: "POST", body: JSON.stringify({ answers }) });
    if (examTimerHandle) window.clearInterval(examTimerHandle);
    examTimerHandle = null;
    state.examReport = result.report;
    await refreshExamData();
    closeModal();
    openExamScoreResult(result.attempt, result.exam, result.canReview);
  } catch (error) {
    toast(error instanceof Error ? error.message : "交卷失败", "error");
    if (button) { button.disabled = false; button.textContent = "确认交卷"; }
  }
}

/** 打卡图按钮：仅出分后可用（待批阅没有最终分数，不生成）。 */
function posterButton() {
  return `<button class="btn exam-poster-btn" data-exam-poster="1" title="生成一张可分享的今日考神打卡图">生成打卡图</button>`;
}

/** 考神卡片按钮：翻开动效卡片揭晓成绩，与打卡图并排。 */
function revealCardButton() {
  return `<button class="btn exam-reveal-btn" data-exam-reveal="1" title="翻开「今日考神」卡片，动效揭晓成绩">考神卡片</button>`;
}

/** 把结果弹窗里的成绩拼成打卡图/卡片共用的数据。 */
function examPosterData(exam: Exam, attempt: ExamAttempt): ExamPosterData {
  const durationSec = attempt.startedAt && attempt.submittedAt
    ? Math.max(0, Math.round((new Date(attempt.submittedAt).getTime() - new Date(attempt.startedAt).getTime()) / 1000))
    : undefined;
  return {
    examTitle: exam.title,
    candidateName: state.user?.name || "同学",
    score: attempt.score,
    correctCount: attempt.correctCount,
    totalQuestions: attempt.totalQuestions,
    passScore: exam.passScore || 80,
    passed: attempt.passed,
    submittedAt: attempt.submittedAt,
    attemptId: attempt.id,
    durationSec
  };
}

/** 绑定结果弹窗里的「生成打卡图」与「考神卡片」。 */
function bindPosterButton(exam: Exam, attempt: ExamAttempt) {
  const button = qs<HTMLButtonElement>("#appModal [data-exam-poster]");
  if (button) {
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      setButtonPending(button, true, "生成打卡图", "生成中…");
      try {
        const fileName = await downloadExamPoster(examPosterData(exam, attempt));
        toast(`打卡图已下载：${fileName}`);
      } catch (error) {
        toast(error instanceof Error ? error.message : "打卡图生成失败", "error");
      } finally {
        setButtonPending(button, false, "生成打卡图", "生成中…");
      }
    });
  }
  const reveal = qs<HTMLButtonElement>("#appModal [data-exam-reveal]");
  if (reveal) {
    reveal.addEventListener("click", () => openExamRevealCard(examPosterData(exam, attempt)));
  }
}

function openExamScoreResult(attempt: ExamAttempt, exam: Exam, canReview: boolean) {
  const pending = attempt.reviewStatus === "pending";
  const posterFoot = pending ? "" : posterButton();
  openModal("考试结果", `<div class="exam-score-result ${pending ? "pending" : attempt.passed ? "passed" : "failed"}"><div class="exam-score-ring">${pending ? `<b class="pending-mark">待批</b>` : `<b>${attempt.score}</b><span>分</span>`}</div><div><span>${pending ? "已交卷，等待批阅" : attempt.passed ? "考试通过" : "暂未通过"}</span><h2>${escapeHtml(exam.title)}</h2><p>${pending ? `客观题答对 ${attempt.correctCount} 题，简答题需主管批阅后出总分` : `答对 ${attempt.correctCount} / ${attempt.totalQuestions} 题`} · 及格线 ${exam.passScore || 80} 分</p>${canReview && !pending ? `<small>本场考试允许查看答案解析，可在“我的考试”中打开结果。</small>` : pending ? `<small>批阅完成后可在“我的考试”查看最终成绩。</small>` : `<small>本场考试暂不开放标准答案与解析。</small>`}</div></div>`, `${posterFoot}${pending ? "" : revealCardButton()}<button class="btn primary" data-modal-close>完成</button>`);
  if (!pending) bindPosterButton(exam, attempt);
}

/** 批阅来源的人话说明：考生看到「谁批的」，管理员据此判断要不要复核。 */
function gradingEngineLabel(attempt: ExamAttempt) {
  if (attempt.gradingEngine === "system" || (!attempt.gradingEngine && attempt.reviewStatus === "none")) return "选择题由系统按标准答案判分";
  if (attempt.gradingEngine === "local-cli") return `本地 CLI「${attempt.gradingRef || "执行器"}」自动批阅`;
  if (attempt.gradingEngine === "model") return `AI 模型「${attempt.gradingRef || "默认模型"}」自动批阅`;
  if (attempt.gradingEngine === "heuristic") return "自动给出建议分（未经模型）";
  if (attempt.gradingEngine === "manual") return "主管人工批阅";
  return "批阅来源未知";
}

function gradingEngineTone(attempt: ExamAttempt) {
  if (attempt.gradingEngine === "system" || (!attempt.gradingEngine && attempt.reviewStatus === "none")) return "green";
  if (attempt.gradingEngine === "local-cli" || attempt.gradingEngine === "model") return "green";
  if (attempt.gradingEngine === "manual") return "";
  return "amber";
}

/** 单题得分：简答按得分率折成题面分值，客观题全对或 0 分。 */
function questionScoreText(question: ExamQuestion, attempt: ExamAttempt) {
  const points = Number(question.points || 0);
  if (isSubjectiveQuestion(question)) {
    const review = attempt.reviews?.[question.id];
    if (!review) return "待批阅";
    const ratio = `${review.score}%`;
    return points ? `${Math.round((review.score / 100) * points)} / ${points} 分（得分率 ${ratio}）` : `得分率 ${ratio}`;
  }
  const raw = attempt.answers[question.id];
  const selected = Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : [];
  const hit = selected.length > 0 && selected.slice().sort().join(",") === correctIndexesForQuestion(question).join(",");
  return `${hit ? "答对" : "答错"}${points ? ` · ${hit ? points : 0} / ${points} 分` : ""}`;
}

async function openExamResult(id: string) {
  try {
    const detail = await api<{ exam: Exam; questions: ExamQuestion[]; latestAttempt: ExamAttempt | null; canReview: boolean }>(`/api/exams/${id}/detail`);
    if (!detail.latestAttempt || detail.latestAttempt.status === "in_progress") return void openExamModal(id);
    const attempt = detail.latestAttempt;
    if (attempt.reviewStatus === "pending") {
      const where = attempt.gradingEngine === "local-cli"
        ? `已交给本地 CLI「${attempt.gradingRef || "执行器"}」` : "已交卷";
      openModal(`${detail.exam.title} · 考试结果`, `<div class="exam-review-summary"><div class="exam-score-ring"><b class="pending-mark">待批</b></div><div><h2>已交卷，正在批阅</h2><p>客观题答对 ${attempt.correctCount} 题 · ${formatExamDate(attempt.submittedAt)} 提交</p><small>${escapeHtml(where)}，出分后会给您发站内信，无需重新作答。</small></div></div>`, `<button class="btn primary" data-modal-close>关闭</button>`);
      return;
    }
    const answered = detail.questions.map((question, index) => {
      const raw = attempt.answers[question.id];
      const subjective = isSubjectiveQuestion(question);
      const mineText = subjective
        ? (typeof raw === "string" && raw.trim() ? raw.trim() : "")
        : (Array.isArray(raw) ? raw : typeof raw === "number" ? [raw] : []).map((item) => String.fromCharCode(65 + Number(item))).join("、");
      const correctText = subjective
        ? (question.referenceAnswer || "")
        : correctIndexesForQuestion(question).map((item) => String.fromCharCode(65 + item)).join("、");
      const review = attempt.reviews?.[question.id];
      const rightSide = detail.canReview
        ? `<div class="exam-result-answer"><span>${subjective ? "参考答案" : "正确答案"}</span><p>${correctText ? escapeHtml(correctText) : "未提供"}</p></div>`
        : `<div class="exam-result-answer locked"><span>${subjective ? "参考答案" : "正确答案"}</span><p>发布人未开放答案解析</p></div>`;
      return `<article class="exam-result-question ${subjective ? "subjective" : "objective"}">
        <header><span>第 ${index + 1} 题</span>${badge(subjective ? "简答" : "客观", subjective ? "amber" : "")}<b>${escapeHtml(questionScoreText(question, attempt))}</b></header>
        <h3>${escapeHtml(question.stem)}</h3>
        <div class="exam-result-answers">
          <div class="exam-result-answer"><span>我的答案</span><p>${mineText ? escapeHtml(mineText) : "未作答"}</p></div>
          ${rightSide}
        </div>
        ${detail.canReview && question.explanation ? `<div class="exam-result-explain"><span>解析</span><p>${escapeHtml(question.explanation)}</p></div>` : ""}
        ${review?.comment ? `<div class="exam-result-comment"><span>批阅评语</span><p>${escapeHtml(review.comment)}</p></div>` : ""}
      </article>`;
    }).join("");
    const head = `<div class="exam-result-hero ${attempt.passed ? "passed" : "failed"}">
      <div class="exam-score-ring"><b>${attempt.score}</b><span>分</span></div>
      <div class="exam-result-hero-body">
        <h2>${attempt.passed ? "已通过" : "未通过"}</h2>
        <p>${escapeHtml(detail.exam.title)} · 及格线 ${detail.exam.passScore || 80} 分 · 答对 ${attempt.correctCount} / ${attempt.totalQuestions} 题</p>
        <div class="exam-result-chips">
          ${badge(gradingEngineLabel(attempt), gradingEngineTone(attempt))}
          <span>${formatExamDate(attempt.reviewedAt || attempt.submittedAt)} 出分</span>
        </div>
        ${attempt.gradingNote ? `<small class="exam-result-note">${escapeHtml(attempt.gradingNote)}</small>` : ""}
      </div>
    </div>`;
    const body = detail.canReview
      ? `<div class="exam-result-questions">${answered}</div>`
      : `<div class="exam-result-questions">${answered}</div><div class="exam-review-locked"><b>答案解析未开放</b><span>本次只展示您的作答与得分，需要复盘请让发布人开启「交卷后开放答案解析」。</span></div>`;
    openModal(`${detail.exam.title} · 考试结果`, `${head}${body}`, `${posterButton()}${revealCardButton()}<button class="btn primary" data-modal-close>关闭</button>`);
    bindPosterButton(detail.exam, attempt);
  } catch (error) {
    toast(error instanceof Error ? error.message : "结果加载失败", "error");
  }
}

async function closeExam(id: string) {
  const exam = state.exams.find((item) => item.id === id);
  if (!exam || !await confirmAction({ title: "关闭考试", message: `关闭「${exam.title}」后将不再允许开考。`, consequences: ["进行中的作答将按已保存答案自动交卷", "成绩与指派记录会保留"], confirmLabel: "关闭考试", tone: "warning" })) return;
  try {
    await api(`/api/exams/${id}/close`, { method: "PATCH", body: "{}" });
    await refreshExamData();
    toast("考试已关闭");
  } catch (error) {
    toast(error instanceof Error ? error.message : "关闭考试失败", "error");
  }
}

async function submitExamLegacy(id: string) {
  const answers: Record<string, number | number[]> = {};
  qsa<HTMLElement>("#appModal [data-question]").forEach((question) => {
    const optionRow = qs<HTMLElement>(".option-row", question);
    const active = qsa<HTMLElement>(".option-row span.active", question);
    if (!active.length) return;
    const selected = active.map((item) => Number(item.dataset.optionIndex || 0));
    answers[question.dataset.question || ""] = optionRow?.dataset.questionType === "multiple" ? selected : selected[0];
  });
  const total = qsa<HTMLElement>("#appModal [data-question]").length;
  if (Object.keys(answers).length < total) {
    toast("还有题目未作答", "error");
    return;
  }
  const result = await api<{ attempt: ExamAttempt; exam: Exam; report: ExamReport }>(`/api/exams/${id}/submit`, {
    method: "POST",
    body: JSON.stringify({ answers })
  });
  const exam = state.exams.find((item) => item.id === id);
  if (exam) Object.assign(exam, result.exam);
  state.examReport = result.report;
  renderExams(state.exams);
  closeModal();
  toast(`交卷成功：${result.attempt.score} 分，${result.attempt.passed ? "已通过" : "需补考"}`);
}

function examDateTimeInput(value?: string, fallbackHours = 0) {
  const date = value ? new Date(value) : new Date(Date.now() + fallbackHours * 60 * 60 * 1000);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

async function publishExam(id: string) {
  const exam = state.exams.find((item) => item.id === id);
  if (!exam) return;
  const candidates = state.examCandidates;
  openModal("发布考试", `<div class="exam-publish-layout"><section><div class="exam-publish-paper"><span>${escapeHtml(exam.category)}</span><h2>${escapeHtml(exam.title)}</h2><p>${exam.questionCount} 题 · ${exam.durationMinutes || 20} 分钟 · ${exam.passScore || 80} 分及格</p></div><div class="form-grid"><div class="form-field full"><label>考试说明</label><textarea id="examPublishInstructions" rows="3">${escapeHtml(exam.instructions || "请在规定时间内独立完成考试。")}</textarea></div><div class="form-field"><label>开始时间</label><input type="datetime-local" id="examPublishStart" value="${examDateTimeInput(exam.startAt)}"></div><div class="form-field"><label>截止时间</label><input type="datetime-local" id="examPublishEnd" value="${examDateTimeInput(exam.endAt, 168)}"></div><div class="form-field"><label>答题时长（分钟）</label><input type="number" min="1" max="240" id="examPublishDuration" value="${exam.durationMinutes || 20}"></div><div class="form-field"><label>及格分</label><input type="number" min="1" max="100" id="examPublishPass" value="${exam.passScore || 80}"></div><div class="form-field"><label>最多作答次数</label><input type="number" min="1" max="10" id="examPublishAttempts" value="${exam.maxAttempts || 1}"></div><label class="exam-review-toggle"><input type="checkbox" id="examPublishReview" ${exam.allowReview === false ? "" : "checked"}><span><b>交卷后开放答案解析</b><small>默认开启：考生交卷后能看到每题自己的答案、正确答案与解析。关闭后只能看到自己的作答与得分。</small></span></label></div></section><aside class="exam-assignee-picker"><div class="exam-publish-target"><label><input type="radio" name="examPublishTarget" value="assigned" checked><span><b>指定考生</b><small>发布时点名，只有名单里的人能考</small></span></label><label><input type="radio" name="examPublishTarget" value="library"><span><b>投到试卷库</b><small>不点名，同团队符合角色的人自己选着考</small></span></label></div><div class="exam-assignee-section"><div><h3>选择考生</h3><button class="btn" type="button" id="examSelectAllCandidates">全选</button></div><span>发布时固定应考名单，后续新成员不会自动加入。</span><div>${candidates.length ? candidates.map((candidate) => `<label><input type="checkbox" data-exam-candidate="${escapeHtml(candidate.id)}" checked><i>${escapeHtml(candidate.avatar || candidate.name.slice(0, 2))}</i><span><b>${escapeHtml(candidate.name)}</b><small>${candidate.role === "manager" ? "经理" : candidate.role === "admin" ? "管理员" : "业务员"}</small></span></label>`).join("") : `<div class="empty-state"><b>没有可指派成员</b></div>`}</div></div><div class="exam-library-note" hidden><b>投到试卷库后不点名</b><span>同团队里角色符合的人在「我的考试」里能看到这场卷，自己选择开考，每人最多作答 ${exam.maxAttempts || 1} 次。上面的名单和勾选都不生效。</span></div></aside></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="confirmPublishExam" ${candidates.length ? "" : "disabled"}>确认发布</button>`);
  const syncPublishTarget = () => {
    const library = (qs<HTMLInputElement>('input[name="examPublishTarget"]:checked')?.value || "assigned") === "library";
    qsa<HTMLInputElement>("[data-exam-candidate]").forEach((box) => { box.disabled = library; });
    const selectAll = qs<HTMLButtonElement>("#examSelectAllCandidates");
    if (selectAll) selectAll.disabled = library;
    qs(".exam-assignee-picker")?.classList.toggle("library-mode", library);
  };
  qsa<HTMLInputElement>('input[name="examPublishTarget"]').forEach((radio) => radio.addEventListener("change", syncPublishTarget));

  qs("#examSelectAllCandidates")?.addEventListener("click", () => {
    const boxes = qsa<HTMLInputElement>("[data-exam-candidate]");
    const shouldCheck = boxes.some((item) => !item.checked);
    boxes.forEach((item) => { item.checked = shouldCheck; });
  });
  qs<HTMLButtonElement>("#confirmPublishExam")?.addEventListener("click", async () => {
    const button = qs<HTMLButtonElement>("#confirmPublishExam")!;
    const publishTarget = (qs<HTMLInputElement>('input[name="examPublishTarget"]:checked')?.value || "assigned") === "library" ? "library" : "assigned";
    const assigneeIds = publishTarget === "library" ? [] : qsa<HTMLInputElement>("[data-exam-candidate]:checked").map((item) => item.dataset.examCandidate || "").filter(Boolean);
    if (publishTarget === "assigned" && !assigneeIds.length) return void toast("请至少选择 1 名考生，或改为投到试卷库", "error");
    const startValue = qs<HTMLInputElement>("#examPublishStart")?.value || "";
    const endValue = qs<HTMLInputElement>("#examPublishEnd")?.value || "";
    try {
      button.disabled = true;
      button.textContent = "发布中";
      await api(`/api/exams/${id}/publish`, { method: "PATCH", body: JSON.stringify({
        publishTarget,
        assigneeIds,
        startAt: new Date(startValue).toISOString(),
        endAt: new Date(endValue).toISOString(),
        durationMinutes: Number(qs<HTMLInputElement>("#examPublishDuration")?.value || 20),
        passScore: Number(qs<HTMLInputElement>("#examPublishPass")?.value || 80),
        maxAttempts: Number(qs<HTMLInputElement>("#examPublishAttempts")?.value || 1),
        allowReview: Boolean(qs<HTMLInputElement>("#examPublishReview")?.checked),
        instructions: qs<HTMLTextAreaElement>("#examPublishInstructions")?.value.trim() || ""
      }) });
      closeModal();
      await refreshExamData();
      toast(publishTarget === "library" ? "已投到试卷库，考生可自主选卷" : "考试已发布并完成考生指派");
    } catch (error) {
      button.disabled = false;
      button.textContent = "确认发布";
      toast(error instanceof Error ? error.message : "发布失败", "error");
    }
  });
}

async function deleteExam(id: string) {
  const exam = state.exams.find((item) => item.id === id);
  if (!exam) return;
  if (!await confirmAction({
    title: "删除考试",
    message: `将删除「${exam.title}」。`,
    consequences: ["该考试的组卷关系会被清理", "已有考试成绩记录会同步删除"],
    confirmLabel: "删除考试"
  })) return;
  const deleteButton = qs<HTMLButtonElement>(`#exam [data-exam-id="${CSS.escape(id)}"] [data-delete-exam]`);
  try {
    if (deleteButton) {
      deleteButton.disabled = true;
      deleteButton.textContent = "删除中";
    }
    const result = await api<{ exam: Exam; exams: Exam[]; report: ExamReport }>(`/api/exams/${id}`, { method: "DELETE" });
    state.exams = result.exams;
    state.examReport = result.report;
    state.selectedExamIds = state.selectedExamIds.filter((selectedId) => selectedId !== id);
    state.selectedExamId = state.exams[0]?.id || null;
    renderExams(state.exams);
    renderDashboardKnowledgePanels();
    toast(`考试已删除：${result.exam.title}`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "删除考试失败", "error");
  } finally {
    if (deleteButton) {
      deleteButton.disabled = false;
      deleteButton.textContent = "删除";
    }
  }
}

async function bulkDeleteExams() {
  const ids = state.selectedExamIds.filter((id) => state.exams.some((exam) => exam.id === id));
  if (!ids.length) {
    toast("请先勾选要删除的考试", "error");
    return;
  }
  const titles = state.exams.filter((exam) => ids.includes(exam.id)).map((exam) => exam.title);
  if (!await confirmAction({
    title: `批量删除 ${ids.length} 场考试`,
    message: "这是一项不可恢复的批量操作。",
    detail: `${titles.slice(0, 5).join("、")}${titles.length > 5 ? `等 ${ids.length} 场` : ""}`,
    consequences: ["相关组卷关系会被清理", "已有考试成绩记录会同步删除"],
    confirmLabel: `删除 ${ids.length} 场考试`,
    verificationText: String(ids.length)
  })) return;
  const button = qs<HTMLButtonElement>("#exam [data-bulk-delete-exams]");
  try {
    setButtonPending(button, true, "批量删除", `正在删除 ${ids.length} 场`);
    const result = await api<{ deleted: Exam[]; exams: Exam[]; report: ExamReport }>("/api/exams/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ ids })
    });
    state.exams = result.exams;
    state.examReport = result.report;
    state.selectedExamIds = [];
    state.selectedExamId = state.exams.find((exam) => exam.id === state.selectedExamId)?.id || state.exams[0]?.id || null;
    renderExams(state.exams);
    renderDashboardKnowledgePanels();
    toast(`已批量删除 ${result.deleted.length} 场考试`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "批量删除考试失败", "error");
  } finally {
    setButtonPending(button, false, "批量删除", "删除中");
  }
}

function questionTagsText(question: ExamQuestion) {
  return (question.tags || []).join("、") || "未打标签";
}

function selectedQuestionIdsFromModal() {
  return qsa<HTMLInputElement>("#examQuestionPicker input[data-question-id]:checked").map((input) => input.dataset.questionId || "").filter(Boolean);
}

function updateExamCreateSelectionSummary() {
  const summary = qs<HTMLElement>("#examCreateSelectionSummary");
  if (!summary) return;
  const ids = selectedQuestionIdsFromModal();
  const selected = state.examQuestions.filter((question) => ids.includes(question.id));
  const multiple = selected.filter((question) => questionTypeText(question) === "多选").length;
  const short = selected.filter(isSubjectiveQuestion).length;
  const hard = selected.filter((question) => question.difficulty === "hard").length;
  summary.innerHTML = `已选 <b>${selected.length}</b> 题 · 多选 ${multiple} 题${short ? ` · 简答 ${short} 题（需人工批阅）` : ""} · 高阶 ${hard} 题`;
}

function renderExamQuestionPicker(filterCategory = "") {
  const picker = qs<HTMLElement>("#examQuestionPicker");
  if (!picker) return;
  const questions = filterCategory ? state.examQuestions.filter((question) => question.category === filterCategory) : state.examQuestions;
  picker.innerHTML = questions.length ? questions.map((question) => `
    <label class="exam-bank-row">
      <input type="checkbox" data-question-id="${escapeHtml(question.id)}">
      <span><b>${escapeHtml(question.stem)}</b><small>${escapeHtml(question.category)} · ${questionTypeText(question)} · ${escapeHtml(questionTagsText(question))}</small></span>
      ${badge(question.difficulty === "hard" ? "高阶" : question.difficulty === "easy" ? "基础" : "应用", difficultyTone(question.difficulty))}
    </label>`).join("") : `<div class="empty-state"><b>当前筛选下没有题目</b></div>`;
  qsa<HTMLInputElement>("input[data-question-id]", picker).forEach((input) => input.addEventListener("change", updateExamCreateSelectionSummary));
  updateExamCreateSelectionSummary();
}

async function ensureExamQuestionsLoaded() {
  const result = await api<{ questions: ExamQuestion[]; report: ExamReport }>("/api/exam-questions");
  state.examQuestions = result.questions;
  state.examReport = result.report;
  return result.questions;
}

export async function openExamCreateModal(category = "产品知识") {
  await ensureExamQuestionsLoaded();
  const categories = Array.from(new Set([...state.examQuestions.map((question) => question.category), category, "产品知识", "认证资料", "报价规则"]));
  openModal("创建考试草稿", `
    <div class="form-grid exam-create-grid">
      <div class="form-field full"><label>考试名称</label><input id="examTitleInput" value="${escapeHtml(category)}新品知识抽考"></div>
      <div class="form-field"><label>类目</label><select id="examCategoryInput">${categories.map((item) => `<option ${item === category ? "selected" : ""}>${escapeHtml(item)}</option>`).join("")}</select></div>
      <div class="form-field"><label>考试时长</label><input id="examDurationInput" type="number" value="20" min="5" max="180"></div>
      <div class="form-field"><label>及格分</label><input id="examPassInput" type="number" value="80" min="1" max="100"></div>
      <div class="form-field full"><label>考试说明</label><textarea id="examInstructionsInput" rows="2">请在规定时间内独立完成考试。</textarea></div>
      <div class="form-field full"><label>从基础题库勾选试题</label><div class="exam-bank-toolbar"><span id="examCreateSelectionSummary">已选 0 题</span><button class="btn" type="button" id="selectCategoryQuestionsButton">选中当前类目</button></div><div class="exam-bank-list" id="examQuestionPicker"></div></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveExamButton">保存草稿</button>`);
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  renderExamQuestionPicker(category);
  qs<HTMLSelectElement>("#examCategoryInput")?.addEventListener("change", (event) => renderExamQuestionPicker((event.currentTarget as HTMLSelectElement).value));
  qs<HTMLButtonElement>("#selectCategoryQuestionsButton")?.addEventListener("click", () => {
    qsa<HTMLInputElement>("#examQuestionPicker input[data-question-id]").forEach((input) => { input.checked = true; });
    updateExamCreateSelectionSummary();
  });
  qs("#saveExamButton")?.addEventListener("click", (event) => void saveExam(event.currentTarget as HTMLButtonElement));
}

async function saveExam(button?: HTMLButtonElement) {
  const title = qs<HTMLInputElement>("#examTitleInput")?.value.trim() || "";
  const questionIds = selectedQuestionIdsFromModal();
  if (!title) {
    toast("请填写考试名称", "error");
    return;
  }
  if (!questionIds.length) {
    toast("请至少勾选 1 道题目", "error");
    return;
  }
  try {
    if (button) {
      button.disabled = true;
      button.textContent = "创建中";
    }
    const result = await api<{ exam: Exam; questions: ExamQuestion[]; report: ExamReport }>("/api/exams", {
      method: "POST",
      body: JSON.stringify({
        title,
        category: qs<HTMLSelectElement>("#examCategoryInput")?.value || "产品知识",
        questionIds,
        durationMinutes: Number(qs<HTMLInputElement>("#examDurationInput")?.value || 20),
        passScore: Number(qs<HTMLInputElement>("#examPassInput")?.value || 80),
        targetRole: "all",
        instructions: qs<HTMLTextAreaElement>("#examInstructionsInput")?.value.trim() || ""
      })
    });
    state.exams.unshift(result.exam);
    state.selectedExamId = result.exam.id;
    state.examReport = result.report;
    await refreshExamData();
    closeModal();
    toast(`考试草稿已保存，已组卷 ${result.questions.length} 道题`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "创建考试失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存草稿";
    }
  }
}

function questionBankCategories() {
  return Array.from(new Set([...state.examQuestions.map((question) => question.category), "产品知识", "认证资料", "报价规则"])).filter(Boolean);
}

function refreshQuestionBankCategoryOptions() {
  const categories = questionBankCategories();
  const filter = qs<HTMLSelectElement>("#questionBankCategoryFilter");
  const editor = qs<HTMLSelectElement>("#questionCategoryInput");
  const currentFilter = filter?.value || "";
  const currentEditor = editor?.value || "";
  if (filter) {
    filter.innerHTML = `<option value="">全部类目</option>${categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")}`;
    filter.value = categories.includes(currentFilter) ? currentFilter : "";
  }
  if (editor) {
    editor.innerHTML = categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
    editor.value = categories.includes(currentEditor) ? currentEditor : categories[0] || "产品知识";
  }
}

function filteredQuestionBankRows() {
  const category = qs<HTMLSelectElement>("#questionBankCategoryFilter")?.value || "";
  const type = qs<HTMLSelectElement>("#questionBankTypeFilter")?.value || "";
  const keyword = qs<HTMLInputElement>("#questionBankSearchInput")?.value.trim().toLowerCase() || "";
  return state.examQuestions.filter((question) => {
    const matchesCategory = !category || question.category === category;
    const matchesType = !type || (question.questionType || (correctIndexesForQuestion(question).length > 1 ? "multiple" : "single")) === type;
    const haystack = `${question.stem} ${question.category} ${questionTagsText(question)} ${question.options.join(" ")}`.toLowerCase();
    return matchesCategory && matchesType && (!keyword || haystack.includes(keyword));
  });
}

function renderQuestionBankStats() {
  const total = state.examQuestions.length;
  const multi = state.examQuestions.filter((question) => questionTypeText(question) === "多选").length;
  const short = state.examQuestions.filter(isSubjectiveQuestion).length;
  const categories = questionBankCategories().filter((category) => state.examQuestions.some((question) => question.category === category));
  const selected = state.examQuestions.find((question) => question.id === state.selectedQuestionId);
  const totalCard = qs<HTMLElement>("#questionBankTotalCard");
  const multiCard = qs<HTMLElement>("#questionBankMultiCard");
  const categoryCard = qs<HTMLElement>("#questionBankCategoryCard");
  const selectedCard = qs<HTMLElement>("#questionBankSelectedCard");
  if (totalCard) totalCard.innerHTML = `<span>题库总量</span><b>${total}</b><small>真实基础题库</small>`;
  if (multiCard) multiCard.innerHTML = `<span>多选 / 简答</span><b>${multi} / ${short}</b><small>简答题交卷后需人工批阅</small>`;
  if (categoryCard) categoryCard.innerHTML = `<span>类目数</span><b>${categories.length}</b><small>产品知识分类</small>`;
  if (selectedCard) selectedCard.innerHTML = `<span>当前题目</span><b>${selected ? questionTypeText(selected) : "未选择"}</b>${selected ? `<small>${escapeHtml(selected.category)}</small>` : ""}`;
}

export function renderQuestionBankRows(_questions = state.examQuestions) {
  const list = qs<HTMLElement>("#questionBankList");
  if (!list) return;
  refreshQuestionBankCategoryOptions();
  if (!state.selectedQuestionId && state.examQuestions.length) state.selectedQuestionId = state.examQuestions[0].id;
  const filtered = filteredQuestionBankRows();
  if (state.selectedQuestionId !== "__new__" && !filtered.some((question) => question.id === state.selectedQuestionId) && filtered[0]) state.selectedQuestionId = filtered[0].id;
  list.innerHTML = filtered.length ? filtered.map((question, index) => `
    <article class="question-bank-row ${question.id === state.selectedQuestionId ? "active" : ""}" data-bank-question="${escapeHtml(question.id)}">
      <div class="question-bank-row-meta"><span>#${index + 1}</span>${badge(questionTypeText(question), questionTypeText(question) === "多选" ? "amber" : "")}${badge(question.difficulty === "hard" ? "高阶" : question.difficulty === "easy" ? "基础" : "应用", difficultyTone(question.difficulty))}</div>
      <h3>${escapeHtml(question.stem)}</h3>
      <div class="question-bank-row-foot"><span>${escapeHtml(question.category)}</span><span>${escapeHtml(questionTagsText(question))}</span><span>${isSubjectiveQuestion(question) ? "人工批阅" : `${question.options.length} 个选项`}</span>${question.points ? `<span>${question.points} 分</span>` : ""}</div>
    </article>`).join("") : `<div class="empty-state"><b>暂无匹配题目</b></div>`;
  qsa<HTMLElement>("[data-bank-question]", list).forEach((row) => {
    row.addEventListener("click", () => {
      state.selectedQuestionId = row.dataset.bankQuestion || null;
      renderQuestionBankRows(state.examQuestions);
      fillQuestionEditor(state.examQuestions.find((question) => question.id === state.selectedQuestionId));
    });
  });
  renderQuestionBankStats();
  fillQuestionEditor(state.selectedQuestionId === "__new__" ? undefined : state.examQuestions.find((question) => question.id === state.selectedQuestionId));
}

function emptyQuestionDraft(): ExamQuestion {
  return {
    id: "",
    examId: "bank",
    stem: "",
    category: "产品知识",
    options: ["", "", "", ""],
    answerIndex: 0,
    answerIndexes: [0],
    questionType: "single",
    tags: [],
    explanation: "",
    difficulty: "medium",
    referenceAnswer: "",
    keywords: [],
    points: 0
  };
}

/** 按题型切换编辑器：简答题隐藏选项与答案序号，露出参考答案与采分点。 */
export function syncQuestionTypeFields() {
  const isShort = (qs<HTMLSelectElement>("#questionTypeInput")?.value || "single") === "short";
  qsa<HTMLElement>("[data-question-objective-only]").forEach((node) => { node.hidden = isShort; });
  qsa<HTMLElement>("[data-question-short-only]").forEach((node) => { node.hidden = !isShort; });
}

function fillQuestionEditor(question?: ExamQuestion) {
  const draft = question || emptyQuestionDraft();
  const hint = qs<HTMLElement>("#questionEditorHint");
  if (hint) hint.textContent = question ? `正在编辑：${draft.category} · ${questionTypeText(draft)}` : "新增题目，保存后进入基础题库";
  const stem = qs<HTMLTextAreaElement>("#questionStemInput");
  if (stem) stem.value = draft.stem;
  refreshQuestionBankCategoryOptions();
  const category = qs<HTMLSelectElement>("#questionCategoryInput");
  if (category) category.value = draft.category;
  const type = qs<HTMLSelectElement>("#questionTypeInput");
  if (type) type.value = draft.questionType || (correctIndexesForQuestion(draft).length > 1 ? "multiple" : "single");
  qsa<HTMLInputElement>(".question-option-input").forEach((input, index) => { input.value = draft.options[index] || ""; });
  const answer = qs<HTMLInputElement>("#questionAnswerInput");
  if (answer) answer.value = correctIndexesForQuestion(draft).map((index) => String.fromCharCode(65 + index)).join(",");
  const reference = qs<HTMLTextAreaElement>("#questionReferenceInput");
  if (reference) reference.value = draft.referenceAnswer || "";
  const keywords = qs<HTMLInputElement>("#questionKeywordsInput");
  if (keywords) keywords.value = (draft.keywords || []).join("，");
  const points = qs<HTMLInputElement>("#questionPointsInput");
  if (points) points.value = String(draft.points || 0);
  const difficulty = qs<HTMLSelectElement>("#questionDifficultyInput");
  if (difficulty) difficulty.value = draft.difficulty || "medium";
  const tags = qs<HTMLInputElement>("#questionTagsInput");
  if (tags) tags.value = questionTagsText(draft) === "未打标签" ? "" : questionTagsText(draft);
  const explain = qs<HTMLTextAreaElement>("#questionExplainInput");
  if (explain) explain.value = draft.explanation || "";
  const deleteButton = qs<HTMLButtonElement>("#deleteQuestionButton");
  if (deleteButton) deleteButton.disabled = !question;
  syncQuestionTypeFields();
  renderQuestionBankStats();
}

export async function openQuestionBankPage(id = "") {
  await ensureExamQuestionsLoaded();
  const exam = state.exams.find((item) => item.id === id);
  const preferred = exam ? state.examQuestions.find((question) => question.category === exam.category) : null;
  state.selectedQuestionId = preferred?.id || state.selectedQuestionId || state.examQuestions[0]?.id || null;
  activateNavView("question-bank");
  renderQuestionBankRows(state.examQuestions);
}

export function newQuestionDraft() {
  state.selectedQuestionId = "__new__";
  fillQuestionEditor(undefined);
  renderQuestionBankRows(state.examQuestions);
  qs<HTMLTextAreaElement>("#questionStemInput")?.focus();
}

function parseTags(value: string) {
  return value.split(/[，,、\s]+/).map((item) => item.trim()).filter(Boolean);
}

export async function saveQuestion(button?: HTMLButtonElement) {
  const stem = qs<HTMLTextAreaElement>("#questionStemInput")?.value.trim() || qs<HTMLInputElement>("#questionStemInput")?.value.trim() || "";
  const selectedType = qs<HTMLSelectElement>("#questionTypeInput")?.value || "single";
  const isShort = selectedType === "short";
  const options = qsa<HTMLInputElement>(".question-option-input").map((input) => input.value.trim()).filter(Boolean);
  const answerIndexes = normalizeAnswerIndexes(qs<HTMLInputElement>("#questionAnswerInput")?.value || "A");
  const questionType: ExamQuestion["questionType"] = isShort
    ? "short"
    : selectedType === "multiple" || answerIndexes.length > 1 ? "multiple" : "single";
  const referenceAnswer = qs<HTMLTextAreaElement>("#questionReferenceInput")?.value.trim() || "";
  const keywords = parseTags(qs<HTMLInputElement>("#questionKeywordsInput")?.value || "");
  const points = Math.max(0, Math.min(100, Number(qs<HTMLInputElement>("#questionPointsInput")?.value || 0) || 0));
  const editingId = state.selectedQuestionId && state.selectedQuestionId !== "__new__" ? state.selectedQuestionId : "";
  if (!stem) {
    toast("请填写题干", "error");
    return;
  }
  if (isShort && !referenceAnswer) {
    toast("简答题请填写参考答案，批阅时要对照", "error");
    return;
  }
  if (!isShort && options.length < 2) {
    toast("客观题请填写题干和至少两个选项", "error");
    return;
  }
  if (!isShort && (!answerIndexes.length || answerIndexes.some((answerIndex) => answerIndex >= options.length))) {
    toast("正确答案超出选项范围", "error");
    return;
  }
  try {
    if (button) {
      button.disabled = true;
      button.textContent = "保存中";
    }
    const result = await api<{ question: ExamQuestion; report: ExamReport }>(editingId ? `/api/exam-questions/${editingId}` : "/api/exam-questions", {
      method: editingId ? "PATCH" : "POST",
      body: JSON.stringify({
        stem,
        category: qs<HTMLSelectElement>("#questionCategoryInput")?.value || "产品知识",
        options: isShort ? [] : options,
        answerIndex: isShort ? 0 : answerIndexes[0],
        answerIndexes: isShort ? [] : answerIndexes,
        questionType,
        referenceAnswer: isShort ? referenceAnswer : "",
        keywords: isShort ? keywords : [],
        points,
        tags: parseTags(qs<HTMLInputElement>("#questionTagsInput")?.value || ""),
        explanation: qs<HTMLTextAreaElement>("#questionExplainInput")?.value.trim() || qs<HTMLInputElement>("#questionExplainInput")?.value.trim() || "请补充解析",
        difficulty: qs<HTMLSelectElement>("#questionDifficultyInput")?.value || "medium"
      })
    });
    if (editingId) {
      state.examQuestions = state.examQuestions.map((question) => question.id === result.question.id ? result.question : question);
    } else {
      state.examQuestions.unshift(result.question);
    }
    state.selectedQuestionId = result.question.id;
    state.examReport = result.report;
    renderQuestionBankRows(state.examQuestions);
    renderExams(state.exams);
    toast(editingId ? "题目已保存" : "题目已加入基础题库");
  } catch (error) {
    toast(error instanceof Error ? error.message : "保存题目失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "保存题目";
    }
  }
}

function normalizeAnswerIndexes(value: unknown) {
  const text = String(value ?? "").trim().toUpperCase();
  if (!text) return [0];
  const tokens = text.includes(",") || text.includes("，") || text.includes("/") || /\s/.test(text)
    ? text.split(/[,\s，/、]+/).filter(Boolean)
    : /^[A-F]{2,}$/.test(text) ? text.split("") : [text];
  const indexes = tokens.map((token) => {
    if (/^[A-F]$/.test(token)) return token.charCodeAt(0) - 65;
    const numeric = Number(token);
    return Number.isFinite(numeric) ? Math.max(0, numeric - 1) : 0;
  });
  return [...new Set(indexes)].sort((left, right) => left - right);
}

function normalizeQuestionType(value: unknown, answerIndexes: number[], referenceAnswer = ""): "single" | "multiple" | "short" {
  const text = String(value ?? "").trim().toLowerCase();
  if (["short", "text", "essay", "简答", "简答题", "问答", "论述"].includes(text)) return "short";
  if (["multiple", "multi", "多选", "多选题"].includes(text)) return "multiple";
  if (["single", "单选", "单选题"].includes(text)) return "single";
  if (!answerIndexes.length && referenceAnswer) return "short";
  return answerIndexes.length > 1 ? "multiple" : "single";
}

function normalizeDifficulty(value: unknown): "easy" | "medium" | "hard" {
  const text = String(value ?? "").trim().toLowerCase();
  if (["easy", "基础", "简单"].includes(text)) return "easy";
  if (["hard", "困难", "高阶"].includes(text)) return "hard";
  return "medium";
}

export function rowValue(row: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim()) return row[key];
  }
  return "";
}

async function parseQuestionFile(file: File): Promise<ExamImportQuestion[]> {
  const XLSX = await loadXlsx();
  assertImportFile(file);
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array", dense: true, sheetRows: 502 });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
  if (rows.length > 500) throw new Error("题库导入单次最多支持 500 行");
  return rows.map((row) => {
    const options = [
      rowValue(row, ["选项A", "选项 A", "A", "optionA", "Option A"]),
      rowValue(row, ["选项B", "选项 B", "B", "optionB", "Option B"]),
      rowValue(row, ["选项C", "选项 C", "C", "optionC", "Option C"]),
      rowValue(row, ["选项D", "选项 D", "D", "optionD", "Option D"])
    ].map((item) => String(item).trim()).filter(Boolean);
    const answerIndexes = normalizeAnswerIndexes(rowValue(row, ["正确答案", "答案", "answer", "Answer"]));
    const referenceAnswer = String(rowValue(row, ["参考答案", "参考要点", "referenceAnswer", "reference"])).trim();
    const questionType = normalizeQuestionType(rowValue(row, ["题型", "类型", "questionType", "type"]), options.length ? answerIndexes : [], referenceAnswer);
    // 导入时答案列留空的简答题不产生假答案序号
    const effectiveAnswerIndexes = questionType === "short" ? [] : answerIndexes;
    return {
      stem: String(rowValue(row, ["题干", "题目", "问题", "stem", "question"])).trim(),
      category: String(rowValue(row, ["类目", "分类", "category", "Category"]) || "产品知识").trim(),
      options: questionType === "short" ? [] : options,
      answerIndex: effectiveAnswerIndexes[0] ?? 0,
      answerIndexes: effectiveAnswerIndexes,
      questionType,
      referenceAnswer: questionType === "short" ? referenceAnswer : "",
      keywords: questionType === "short" ? parseTags(String(rowValue(row, ["采分点", "关键词", "keywords"]) || "")) : [],
      points: Number(rowValue(row, ["分值", "题目分值", "points"]) || 0) || 0,
      tags: parseTags(String(rowValue(row, ["标签", "tags", "Tags"]) || "")),
      explanation: String(rowValue(row, ["解析", "说明", "explanation", "Explanation"]) || "Excel题库导入题目，请补充解析。").trim(),
      difficulty: normalizeDifficulty(rowValue(row, ["难度", "difficulty", "Difficulty"]))
    };
  }).filter((item) => item.stem && (item.questionType === "short" ? Boolean(item.referenceAnswer) : item.options.length >= 2));
}

export async function importQuestionBank(button?: HTMLButtonElement) {
  const file = qs<HTMLInputElement>("#questionImportInput")?.files?.[0];
  if (!file) {
    toast("请选择 Excel 或 CSV 题库文件", "error");
    return;
  }
  try {
    if (button) {
      button.disabled = true;
      button.textContent = "导入中";
    }
    const questions = await parseQuestionFile(file);
    if (!questions.length) {
      toast("未识别到有效题目，请检查表头和选项", "error");
      return;
    }
    const result = await api<{ importedCount: number; questions: ExamQuestion[]; report: ExamReport }>("/api/exam-questions/import", {
      method: "POST",
      body: JSON.stringify({ questions })
    });
    state.examQuestions.unshift(...result.questions);
    state.examReport = result.report;
    renderQuestionBankRows(state.examQuestions);
    renderExams(state.exams);
    toast(`题库导入成功：${result.importedCount} 道题`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "题库导入失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "导入";
    }
  }
}

export async function exportQuestionBank() {
  const XLSX = await loadXlsx();
  try {
    const result = await api<{ questions: ExamQuestion[] }>("/api/exam-questions/export");
    const rows = result.questions.map((question) => ({
      题干: question.stem,
      类目: question.category,
      题型: questionTypeText(question),
      标签: questionTagsText(question),
      选项A: question.options[0] || "",
      选项B: question.options[1] || "",
      选项C: question.options[2] || "",
      选项D: question.options[3] || "",
      正确答案: correctIndexesForQuestion(question).map((index) => String.fromCharCode(65 + index)).join(","),
      参考答案: question.referenceAnswer || "",
      采分点: (question.keywords || []).join("，"),
      分值: question.points || 0,
      难度: question.difficulty === "hard" ? "高阶" : question.difficulty === "easy" ? "基础" : "应用",
      解析: question.explanation
    }));
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "基础题库");
    XLSX.writeFile(workbook, `GoodJob基础题库-${Date.now()}.xlsx`);
    toast(`题库已导出：${rows.length} 道题`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "题库导出失败", "error");
  }
}

export async function deleteBankQuestion(id: string) {
  if (!id) return;
  if (!await confirmAction({
    title: "删除题库题目",
    message: "这道题将从题库中删除。",
    consequences: ["相关考试中的题目引用会同步移除", "已有考试结构可能发生变化"],
    confirmLabel: "删除题目"
  })) return;
  try {
    const result = await api<{ question: ExamQuestion; report: ExamReport }>(`/api/exam-questions/${id}`, { method: "DELETE" });
    state.examQuestions = state.examQuestions.filter((question) => question.id !== result.question.id);
    state.examReport = result.report;
    renderQuestionBankRows(state.examQuestions);
    await refreshExamData();
    toast("题目已删除");
  } catch (error) {
    toast(error instanceof Error ? error.message : "删除题目失败", "error");
  }
}

export function openExamCategoryModal() {
  const categories = Array.from(new Set([...state.exams.map((exam) => exam.category), "产品知识", "认证资料", "报价规则"]));
  openModal("分类目考试维护", `
    <div class="form-grid">
      <div class="form-field full"><label>选择类目</label><select id="categoryExamInput">${categories.map((category) => `<option>${escapeHtml(category)}</option>`).join("")}</select></div>
      <div class="form-field"><label>默认题量</label><input id="categoryExamCountInput" type="number" value="3" min="1"></div>
      <div class="form-field"><label>及格分</label><input id="categoryExamPassInput" type="number" value="80" min="1" max="100"></div>
      <div class="form-field full"><label>命名规则</label><input id="categoryExamTitleInput" value="类目专项考试"></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="createCategoryExamButton">生成分类考试</button>`);
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  qs("#createCategoryExamButton")?.addEventListener("click", async () => {
    const category = qs<HTMLSelectElement>("#categoryExamInput")?.value || "产品知识";
    const titleRule = qs<HTMLInputElement>("#categoryExamTitleInput")?.value.trim() || "专项考试";
    const passValue = qs<HTMLInputElement>("#categoryExamPassInput")?.value || "80";
    closeModal();
    await openExamCreateModal(category);
    const title = qs<HTMLInputElement>("#examTitleInput");
    const pass = qs<HTMLInputElement>("#examPassInput");
    if (title) title.value = `${category}${titleRule}`;
    if (pass) pass.value = passValue;
    qsa<HTMLInputElement>("#examQuestionPicker input[data-question-id]").forEach((input) => { input.checked = true; });
    updateExamCreateSelectionSummary();
  });
}

async function refreshExamData() {
  const result = await api<{ exams: Exam[]; report: ExamReport; canManage: boolean; candidates: ExamCandidate[] }>("/api/exams");
  state.exams = result.exams;
  state.examReport = result.report;
  state.examCanManage = result.canManage;
  state.examCandidates = result.candidates || [];
  if (!state.examCanManage && state.examWorkspaceMode !== "mine") state.examWorkspaceMode = "mine";
  state.selectedExamId = state.selectedExamId || result.exams[0]?.id || null;
  renderExams(state.exams);
  renderDashboardKnowledgePanels();
}

/**
 * 站内信「查看考试」落地：刷新考试数据并定位到这条通知对应的考试。
 * 管理员直接进成绩分析（要处理待批阅），考生直接打开自己的成绩详情。
 */
export async function openExamFromNotice(examId: string) {
  try {
    const result = await api<{ exams: Exam[]; report: ExamReport; canManage: boolean; candidates: ExamCandidate[] }>("/api/exams");
    state.exams = result.exams;
    state.examReport = result.report;
    state.examCanManage = result.canManage;
    state.examCandidates = result.candidates || [];
    state.selectedExamId = examId;
    state.examWorkspaceMode = result.canManage ? "results" : "mine";
    renderExams(state.exams);
    if (!result.canManage) void openExamResult(examId);
  } catch (error) {
    toast(error instanceof Error ? error.message : "考试加载失败", "error");
  }
}

export interface MysqlImportSelection {
  file: File;
  plan: MysqlDumpPlan;
  sha256: string;
}

export interface DatabaseMaintenanceEvent {
  id: string;
  at: string;
  level: "info" | "success" | "warning" | "error";
  stage: string;
  table: string;
  message: string;
}

export interface DatabaseTableStat {
  status?: "pending" | "running" | "completed" | "failed";
  total?: number;
  rows?: number;
  imported?: number;
  skipped?: number;
  failed?: number;
  bytes?: number;
}

export interface DatabaseMaintenanceJob {
  id: string;
  type: "migration" | "backup";
  status: "running" | "queued" | "completed" | "failed" | "cancelled" | "expired";
  phase: string;
  currentTable: string;
  totalTables: number;
  processedTables: number;
  totalRows?: number;
  processedRows?: number;
  importedRows?: number;
  skippedRows?: number;
  failedRows?: number;
  estimatedRows?: number;
  fileName: string;
  fileSize: number;
  fileSha256: string;
  errorMessage: string;
  tableStats: Record<string, DatabaseTableStat>;
  events: DatabaseMaintenanceEvent[];
  createdAt: string;
  completedAt: string;
}

export interface DatabaseMaintenanceStatus {
  store: string;
  migration: { enabled: boolean; sourceStoredOnServer: boolean; maxFileSize: number; maxBatchRows: number };
  backup: { enabled: boolean; retentionDays: number; reason: string };
  latest: (DatabaseMaintenanceJob & { type: "migration" | "backup" }) | null;
}

export function mysqlImportHeaders() {
  return { "x-database-import-token": qs<HTMLInputElement>("#mysqlImportToken")?.value.trim() || "" };
}

export function formatFileSize(value: number) {
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

export function setMysqlImportProgress(processed: number, total: number, text: string, indeterminate = false) {
  const percent = total ? Math.min(100, Math.round(processed / total * 100)) : 0;
  const bar = qs<HTMLElement>("#mysqlImportProgressBar");
  const track = bar?.parentElement;
  if (bar) bar.style.width = `${percent}%`;
  track?.classList.toggle("is-indeterminate", indeterminate);
  const label = qs<HTMLElement>("#mysqlImportProgressText");
  const percentLabel = qs<HTMLElement>("#mysqlImportProgressPercent");
  if (label) label.textContent = text;
  if (percentLabel) percentLabel.textContent = indeterminate ? "进行中" : `${percent}%`;
}

export function databaseJobStatusLabel(status: DatabaseMaintenanceJob["status"]) {
  return ({ queued: "等待执行", running: "执行中", completed: "已完成", failed: "执行失败", cancelled: "已取消", expired: "已清理" } as Record<DatabaseMaintenanceJob["status"], string>)[status];
}

export function databaseJobTypeLabel(type: DatabaseMaintenanceJob["type"]) {
  return type === "backup" ? "本地备份" : "数据迁移";
}
