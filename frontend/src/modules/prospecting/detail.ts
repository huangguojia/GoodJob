/**
 * 搜客 · 搜客详情、背调与触达
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { closeModal, openModal, renderProspectList, state } from "../../prototype-api";
import { type AiEngineJobView, type DealRecommendation, type EmailEngineSource, type ProcurementSignal, type ProspectQualificationViewApi, type ProspectReplyClassification, type ProspectTouchpoint, type ResearchEngineSource, type Todo, type User, type WebsiteOpportunity } from "../models";
import { formatTime, renderTodos, updateTodoChips } from "../dashboard";
import { badge, escapeHtml, prospectQualificationLoading, qs, qsa } from "../shared";
import { renderProspectScorecard } from "../lead-finder";
import { aiEngineSourceHint, aiEngineSourceLabelValue, awaitAiEngineJob, cliWaitPanelHtml, effectiveEmailSource, effectiveResearchSource, engineSourceOptionsFor, startCliWaitTicker, stopCliWaitTicker } from "../ai-engine-settings";
import { api, toast } from "../ui";
import { updateStoredUser } from "../profile";
import { formatDateTime } from "../deals";
import { refreshCandidatesAfterAcquire, renderLeadFinder } from "../lead-sources";
import { localDateTimeValue } from "../plan-tasks";
import { PROSPECT_CHANNEL_LABELS, PROSPECT_REPLY_LABELS, createSelectedProspectTodo, formatProspectJoinedAt, leadFinderDuplicateState, leadFinderScore, openProspectLead, prospectRequestId, prospectStatusMeta, selectedProspect, syncProspectTodo, syncProspects, updateProspectBatch, websiteDomain } from "./list";
import { renderExtractedContactsPanel, renderWebsiteProbePanel, startContactEnrichment, startWebsiteProbe } from "./probe";
import { bindProcurementContextActions, loadProspectProcurementContext, renderProcurementContextPanel } from "./procurement";
import { bindProspectIdentityBootstrapActions, latestProspectIdentityBootstrap, loadProspectIdentityBootstrap, pollProspectIdentityBootstrap, prospectIdentityBootstrapLoading, prospectIdentityBootstrapViews } from "./bootstrap";

let prospectTechnicalAuditOpenId = "";

let prospectResearchOpenId = "";

const localResearchRunningIds = new Set<string>();

export function researchRunningBadgeHtml() {
  return `<span class="badge amber research-running-badge"><i aria-hidden="true"></i>背调中</span>`;
}

export function prospectResearchRunning(item: WebsiteOpportunity) {
  return Boolean(item.researchRunning) || localResearchRunningIds.has(item.id);
}

let prospectOutreachGateOpenId = "";

export function renderProspectMailPreview() {
  const preview = qs<HTMLElement>("#prospectMailPreview");
  const item = selectedProspect();
  if (!preview) return;
  const sender = state.user?.emailSenderName || state.user?.name || "GoodJob Sales";
  const from = state.user?.outboundEmail || "";
  preview.textContent = [
    `From: ${sender}${from ? ` <${from}>` : " <未绑定发件邮箱>"}`,
    `To: ${qs<HTMLInputElement>("#prospectMailTo")?.value.trim() || "未填写"}`,
    `Subject: ${qs<HTMLInputElement>("#prospectMailSubject")?.value.trim() || "未填写"}`,
    "",
    qs<HTMLTextAreaElement>("#prospectMailBody")?.value.trim() || "暂无开发信"
  ].join("\n");
}

function localProspectMailTemplate(item: WebsiteOpportunity) {
  const sender = state.user?.emailSenderName || state.user?.name || "GoodJob Sales";
  const signature = state.user?.emailSignature?.trim() || `Best regards,\n${sender}\nGoodJob Sales Team`;
  return {
    subject: `${item.business || "Product"} supplier support for ${item.company}`,
    body: [
      `Dear ${item.company} team,`,
      "",
      `I noticed your company is active in ${item.business || "international sourcing and distribution"}${item.country ? ` in ${item.country}` : ""}.`,
      "GoodJob supports overseas buyers with product selection, specifications, certificates, quotations and sample coordination.",
      "",
      "May I know which product categories you are currently sourcing, and whether you have any upcoming project requirements?",
      "",
      signature
    ].join("\n")
  };
}

export function prospectResearchButtonLabel(source: string) {
  if (source === "cli") return "CLI 一键背调";
  if (source === "ai") return "AI 一键背调";
  return "本地背调";
}

export function prospectMailGenerateLabel(source: string) {
  if (source === "cli") return "本机 CLI 生成";
  if (source === "ai") return "AI 生成";
  return "模板生成";
}

export function fillProspectResearchSourceSelect(root?: HTMLElement | null, selectId = "prospectResearchSourceSelect") {
  const select = qs<HTMLSelectElement>(`#${selectId}`, root || undefined);
  if (!select) return;
  const current = select.value || effectiveResearchSource();
  select.innerHTML = engineSourceOptionsFor("research")
    .map((value) => `<option value="${value}"${value === current ? " selected" : ""}>${escapeHtml(aiEngineSourceLabelValue(value))}</option>`)
    .join("");
  select.title = aiEngineSourceHint(current);
  const button = qs<HTMLButtonElement>(
    selectId === "prospectResearchSourceSelect" ? "#prospectBackgroundResearchButton" : "#leadFinderResearchButton",
    root || undefined
  );
  if (button) button.textContent = prospectResearchButtonLabel(current);
  // 面板/抽屉每次打开都会重建 DOM，这里的监听不会累积
  select.addEventListener("change", () => {
    if (button) button.textContent = prospectResearchButtonLabel(select.value);
    select.title = aiEngineSourceHint(select.value);
  });
}

function fillProspectMailSourceSelect() {
  const select = qs<HTMLSelectElement>("#prospectMailSourceSelect");
  if (!select) return;
  const current = select.value || effectiveEmailSource();
  select.innerHTML = engineSourceOptionsFor("email")
    .map((value) => `<option value="${value}"${value === current ? " selected" : ""}>${escapeHtml(aiEngineSourceLabelValue(value))}</option>`)
    .join("");
  // 生成按钮文案跟随来源：选本机 CLI 时按钮直接显示「本机 CLI 生成」
  const generateButton = qs<HTMLButtonElement>("#prospectGenerateMailButton");
  if (generateButton && !generateButton.disabled) generateButton.textContent = prospectMailGenerateLabel(current);
}

export async function generateProspectMailDraft(button?: HTMLButtonElement) {
  const item = selectedProspect();
  if (!item) {
    toast("请先选择一条搜客线索", "error");
    return;
  }
  const mailTo = qs<HTMLInputElement>("#prospectMailTo");
  const subject = qs<HTMLInputElement>("#prospectMailSubject");
  const body = qs<HTMLTextAreaElement>("#prospectMailBody");
  const approvedEmail = state.prospectQualifications[item.id]
    ?.approvedChannel?.channelType === "email"
    ? state.prospectQualifications[item.id]!.approvedChannel!.value
    : (item.emailEligibility?.recipient || "");
  if (mailTo && !mailTo.value.trim()) mailTo.value = approvedEmail;
  const source = (qs<HTMLSelectElement>("#prospectMailSourceSelect")?.value || effectiveEmailSource()) as EmailEngineSource;
  let draft = localProspectMailTemplate(item);
  let engineNote = "本地模板";
  if (button) button.disabled = true;
  const workspace = qs<HTMLElement>("#prospectMailWorkspace");
  // 选了本机 CLI 就立刻亮等待动画（点按钮即出现，不等接口返回）——
  // 后端约 10 秒才回 202+jobId，CLI 完整写作要 1-2 分钟。
  if (source === "cli" && workspace && !workspace.querySelector(".cli-wait")) {
    qs<HTMLElement>(".prospect-action-row", workspace)?.insertAdjacentHTML("beforebegin", cliWaitPanelHtml("email", "本机 CLI"));
    startCliWaitTicker("email");
  }
  try {
    const result = await api<{
      draft: { subject: string; body: string } | null;
      readiness?: { aiGenerated: boolean; aiError: string };
      pending?: boolean;
      engineJob?: AiEngineJobView;
      runnerName?: string;
      engine?: string;
    }>("/api/development-email/draft", {
      method: "POST",
      body: JSON.stringify({
        entityType: "prospect",
        entityId: item.id,
        scenario: "first_touch",
        source
      })
    });
    if (result.draft?.subject && result.draft?.body) {
      draft = { subject: result.draft.subject, body: result.draft.body };
      engineNote = result.readiness?.aiGenerated ? "AI 生成" : source === "cli" ? "本机 CLI" : "基础模板";
    } else if (result.pending && result.engineJob) {
      // 后端约 10 秒就返回 202+jobId：轮询到终态再回填正文。
      // 期间可切换页面，作业由后端留档，回到本页可重新点一次生成取回结果。
      toast("已形成后台任务，本机智能体正在撰写开发信；期间可以切换页面，写完自动回填", "info");
      const payload = await awaitAiEngineJob(result.engineJob, (job) => {
        qsa<HTMLElement>("#prospectMailWorkspace .cli-wait-found").forEach((node) => {
          node.textContent = job.status === "running" ? `本机 CLI 执行中 · 作业号 ${job.id.slice(-8)}` : "";
          node.toggleAttribute("hidden", !node.textContent);
        });
      });
      const written = (payload as { draft?: { subject: string; body: string } }).draft;
      if (written?.subject && written?.body) {
        draft = { subject: written.subject, body: written.body };
        engineNote = (payload as { readiness?: { aiGenerated?: boolean } }).readiness?.aiGenerated ? "AI 生成" : "本机 CLI";
      } else {
        engineNote = "本地模板（CLI 未返回草稿）";
        toast("本机 CLI 没有返回开发信正文，请到「集成中心 · 本地 Runner」查看执行日志", "error");
      }
    }
  } catch {
    engineNote = "本地模板（服务不可用）";
  } finally {
    stopCliWaitTicker("email");
    qs<HTMLElement>("#prospectMailWorkspace .cli-wait")?.remove();
    if (button) button.disabled = false;
  }
  if (subject) subject.value = draft.subject;
  if (body) body.value = draft.body;
  renderProspectMailPreview();
  toast(`开发信草稿已生成（${engineNote}）`);
}

export function prospectQualificationResult(
  result: { qualification: ProspectQualificationViewApi; opportunity: WebsiteOpportunity }
) {
  state.prospectQualifications[result.opportunity.id] = result.qualification;
  const existing = state.websiteOpportunities.find((item) =>
    item.id === result.opportunity.id
  );
  if (existing) Object.assign(existing, result.opportunity);
  renderProspectList();
  renderLeadFinder(state.websiteOpportunities);
}

export async function loadProspectQualification(
  item: WebsiteOpportunity,
  quiet = true,
  force = false
) {
  if (!force && state.prospectQualifications[item.id]) {
    return state.prospectQualifications[item.id];
  }
  if (prospectQualificationLoading.has(item.id)) return null;
  prospectQualificationLoading.add(item.id);
  if (state.selectedProspectId === item.id) renderProspectDetail(item);
  try {
    const result = await api<{
      qualification: ProspectQualificationViewApi;
      opportunity: WebsiteOpportunity;
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/qualification`);
    state.prospectQualifications[item.id] = result.qualification;
    Object.assign(item, result.opportunity);
    if (state.selectedProspectId === item.id) renderProspectDetail(item);
    return result.qualification;
  } catch (error) {
    if (!quiet) {
      toast(error instanceof Error ? error.message : "资格状态读取失败", "error");
    }
    return null;
  } finally {
    prospectQualificationLoading.delete(item.id);
  }
}

export function focusProspectQualification(item: WebsiteOpportunity, step?: ProspectQualificationViewApi["nextStep"]) {
  state.selectedProspectId = item.id;
  prospectOutreachGateOpenId = item.id;
  if (step === "resolve_identity") prospectTechnicalAuditOpenId = item.id;
  renderProspectList();
  window.requestAnimationFrame(() => {
    const detail = qs<HTMLElement>("#prospectDetail");
    const audit = detail?.querySelector<HTMLDetailsElement>(".prospect-technical-audit");
    if (step === "resolve_identity") audit?.setAttribute("open", "");
    const panel = detail?.querySelector<HTMLElement>("#prospectQualificationPanel");
    panel?.classList.add("is-attention");
    panel?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => panel?.classList.remove("is-attention"), 1600);
  });
}

export function renderProspectDetail(item?: WebsiteOpportunity | null) {
  const box = qs<HTMLElement>("#prospectDetail");
  const sender = qs<HTMLElement>("#prospectSenderStatus");
  const mailWorkspace = qs<HTMLDetailsElement>("#prospectMailWorkspace");
  if (sender) {
    sender.innerHTML = state.user?.outboundEmail
      ? `当前发件人：${escapeHtml(state.user.emailSenderName || state.user.name)} &lt;${escapeHtml(state.user.outboundEmail)}&gt;`
      : `请先到个人主页绑定发件邮箱，再发送开发信。`;
  }
  if (!box) return;
  if (!item) {
    box.innerHTML = `<div class="empty-cell">未选择线索</div>`;
    if (mailWorkspace) {
      mailWorkspace.open = false;
      delete mailWorkspace.dataset.prospectId;
    }
    renderProspectMailPreview();
    return;
  }
  fillProspectMailSourceSelect();
  const score = leadFinderScore(item);
  const duplicate = leadFinderDuplicateState(item);
  const status = prospectStatusMeta(item);
  const qualification = state.prospectQualifications[item.id];
  const owner = state.prospectAssignees.find((assignee) => assignee.id === item.ownerId);
  // 资格审核链已移除：触达补录/回复记录不再依赖资格审核结果。
  const canContact = true;
  const canWriteOutreach = item.ownerId === state.user?.id;
  const dnc = qualification?.blockers.includes("PROSPECT_DO_NOT_CONTACT");
  const readonly = item.status === "synced" ? "disabled" : "";
  const procurementContext = state.procurementContexts[item.id];
  box.innerHTML = `
    <div class="prospect-detail-hero">
      ${badge(status.label, status.tone)} ${badge(`行动优先 ${score}`, score >= 76 ? "green" : score >= 60 ? "amber" : "gray")} ${badge(duplicate.text, duplicate.tone)} ${prospectEmailEligibilityBadge(item)}${prospectResearchRunning(item) ? researchRunningBadgeHtml() : ""}
      <h2>${escapeHtml(item.company)}</h2>
      <p>${escapeHtml(item.country || "国家待确认")} · ${escapeHtml(item.business || "业务待维护")} · ${escapeHtml(websiteDomain(item.website || ""))}</p>
      <p>加入搜客清单：${escapeHtml(formatProspectJoinedAt(item.shortlistedAt || item.createdAt))}</p>
    </div>
    ${renderExtractedContactsPanel(item)}
    <div class="prospect-field-grid">
      <div class="form-field"><label>公司</label><input id="prospectEditCompany" value="${escapeHtml(item.company)}" ${readonly}></div>
      <div class="form-field"><label>官网</label><input id="prospectEditWebsite" value="${escapeHtml(item.website)}" ${readonly}></div>
      <div class="form-field"><label>业务方向</label><input id="prospectEditBusiness" value="${escapeHtml(item.business)}" ${readonly}></div>
      <div class="form-field"><label>国家/地区</label><input id="prospectEditCountry" value="${escapeHtml(item.country)}" ${readonly}></div>
      <div class="form-field"><label>联系人</label><input id="prospectEditContact" value="${escapeHtml(item.contact)}" ${readonly}></div>
      <div class="form-field"><label>联系方式</label><input id="prospectEditContactInfo" value="${escapeHtml(item.contactInfo)}" ${readonly}></div>
      <div class="prospect-field"><span>归属业务员</span><b>${escapeHtml(owner?.name || (item.ownerId === state.user?.id ? state.user?.name || "本人" : item.ownerId || "待分配"))}</b></div>
      <div class="prospect-field"><span>来源</span><b>${escapeHtml(item.sourceLabel || item.source || "自动获客")}</b></div>
      <div class="prospect-field"><span>最近开发信</span><b>${item.lastDevelopmentEmailAt ? `${formatTime(item.lastDevelopmentEmailAt)} · ${escapeHtml(item.lastDevelopmentEmailSubject || "开发信")}` : "尚未发送"}</b></div>
      <div class="prospect-field"><span>最近触达</span><b>${item.lastTouchpointAt ? `${formatTime(item.lastTouchpointAt)} · ${escapeHtml(PROSPECT_CHANNEL_LABELS[item.lastTouchpointChannel || "email"])}` : "尚未记录"}</b></div>
      <div class="prospect-field"><span>最近回复</span><b>${item.lastReplyClassification ? escapeHtml(PROSPECT_REPLY_LABELS[item.lastReplyClassification]) : "尚未记录"}</b></div>
      <div class="prospect-field"><span>下次跟进</span><b>${escapeHtml(item.nextFollowAt || "待安排")}</b></div>
      <div class="form-field" style="grid-column:1/-1"><label>候选备注</label><textarea id="prospectEditDescription" ${readonly}>${escapeHtml(item.description || "")}</textarea></div>
      ${item.excludedReason ? `<div class="prospect-field" style="grid-column:1/-1"><span>排除原因</span><b>${escapeHtml(item.excludedReason)}</b></div>` : ""}
    </div>
    <details class="prospect-technical-audit" ${prospectTechnicalAuditOpenId === item.id ? "open" : ""}>
      <summary><span>技术核验记录</span><small>企业身份、官网证据</small></summary>
      <div class="prospect-technical-audit-body">
        ${renderProspectScorecard(item)}
        ${renderWebsiteProbePanel(item)}
      </div>
    </details>
    <details class="prospect-ai-research" ${prospectResearchOpenId === item.id ? "open" : ""}>
      <summary><span>AI 背调</span><small>联网证据 + 本库资料；只作参考，写回需逐字段确认</small></summary>
      <div id="prospectResearchResult" class="prospect-research-body">正在读取背调记录…</div>
      <div class="prospect-action-row">
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#4a5a70">执行方式
          <select id="prospectResearchSourceSelect" class="engine-source-select" title="选择这次背调由谁执行"></select>
        </label>
        <button class="btn primary" id="prospectBackgroundResearchButton">一键背调</button>
      </div>
    </details>
    <div class="inline-alert"><b>下一步</b><span>${escapeHtml(status.action)}</span></div>
    ${renderProcurementContextPanel(procurementContext, item)}
    <div class="prospect-action-row">
      ${item.status !== "synced" ? `<button class="btn" id="prospectSaveButton">保存候选资料</button>` : ""}
      ${item.status === "excluded" && !dnc ? `<button class="btn" id="prospectRestoreButton">恢复待核验</button>` : ""}
      ${item.status !== "synced" ? `<button class="btn primary" id="prospectDetailSyncButton">转为线索</button>` : ""}
      ${item.status === "synced" && item.leadId ? `<button class="btn primary" id="prospectViewLeadButton">查看线索</button>` : ""}
      ${canWriteOutreach && canContact ? `<button class="btn" id="prospectTouchpointButton">补录历史触达</button><button class="btn" id="prospectReplyButton">记录回复</button>` : ""}
      ${item.lastTouchpointAt ? `<button class="btn" id="prospectTouchpointHistoryButton">查看记录</button>` : ""}
      ${canWriteOutreach && item.status === "synced" && item.leadId ? `<button class="btn" id="prospectTodoButton">生成待办</button>` : ""}
    </div>
  `;
  qs<HTMLButtonElement>("#prospectSaveButton", box)?.addEventListener("click", (event) => void saveProspectVerification(item, event.currentTarget as HTMLButtonElement));
  qs<HTMLButtonElement>("#prospectRestoreButton", box)?.addEventListener("click", (event) => void updateProspectBatch("restore", [item.id], event.currentTarget as HTMLButtonElement));
  qs<HTMLButtonElement>("#prospectDetailSyncButton", box)?.addEventListener("click", (event) => void syncProspects([item.id], event.currentTarget as HTMLButtonElement));
  qs<HTMLButtonElement>("#prospectViewLeadButton", box)?.addEventListener("click", () => void openProspectLead(item));
  qs<HTMLButtonElement>("#prospectTodoButton", box)?.addEventListener("click", (event) => void createSelectedProspectTodo(event.currentTarget as HTMLButtonElement));
  qs<HTMLButtonElement>("#prospectTouchpointButton", box)?.addEventListener("click", () => openProspectTouchpointModal(item));
  qs<HTMLButtonElement>("#prospectReplyButton", box)?.addEventListener("click", () => openProspectReplyModal(item));
  qs<HTMLButtonElement>("#prospectTouchpointHistoryButton", box)?.addEventListener("click", () => void openProspectTouchpointHistory(item));
  qs<HTMLDetailsElement>(".prospect-technical-audit", box)?.addEventListener("toggle", (event) => {
    prospectTechnicalAuditOpenId = (event.currentTarget as HTMLDetailsElement).open ? item.id : "";
  });
  qs<HTMLDetailsElement>(".prospect-ai-research", box)?.addEventListener("toggle", (event) => {
    prospectResearchOpenId = (event.currentTarget as HTMLDetailsElement).open ? item.id : "";
  });
  bindProspectIdentityBootstrapActions(box, item);
  qs<HTMLButtonElement>("#prospectContactEnrichmentButton", box)?.addEventListener("click", (event) => void startContactEnrichment(item, event.currentTarget as HTMLButtonElement));
  qs<HTMLButtonElement>("#prospectBackgroundResearchButton", box)?.addEventListener("click", (event) => {
    const source = (qs<HTMLSelectElement>("#prospectResearchSourceSelect", box)?.value || effectiveResearchSource()) as ResearchEngineSource;
    void runProspectBackgroundResearch(item, event.currentTarget as HTMLButtonElement, null, source);
  });
  fillProspectResearchSourceSelect(box);
  const researchResultBox = qs<HTMLElement>("#prospectResearchResult");
  if (prospectResearchRunning(item) && researchResultBox) {
    // 背调进行中：列表刷新重绘面板时保持等待动画，不打断（终态后 refresh 会带回结果卡）
    researchResultBox.innerHTML = `${cliWaitPanelHtml("research", "本机 CLI")}
      <p class="research-progress-note">正在调研 ${escapeHtml(item.company)}，完成后自动显示证据卡…</p>`;
    startCliWaitTicker("research");
  } else {
    void loadProspectResearchHistory(item, researchResultBox);
  }
  qs<HTMLButtonElement>("#prospectWebsiteProbeButton", box)?.addEventListener("click", (event) => void startWebsiteProbe(item, event.currentTarget as HTMLButtonElement));
  bindProcurementContextActions(box, item, procurementContext);
  if (!procurementContext) void loadProspectProcurementContext(item);
  if (!prospectIdentityBootstrapViews.has(item.id)
    && !prospectIdentityBootstrapLoading.has(item.id)) {
    void loadProspectIdentityBootstrap(item);
  }
  const identityAttempt = latestProspectIdentityBootstrap(item);
  if (identityAttempt?.taskStatus === "running") {
    pollProspectIdentityBootstrap(item, identityAttempt.id);
  }
  if (mailWorkspace && mailWorkspace.dataset.prospectId !== item.id) {
    mailWorkspace.open = Boolean(item.lastDevelopmentEmailAt);
    mailWorkspace.dataset.prospectId = item.id;
  }
  // 资格审核链已移除：收件邮箱不再锁定人工批准邮箱，按候选资料自动带入。
  const suggestedEmail = (item.contactInfo || "")
    .match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/iu)?.[0] || "";
  const mailTo = qs<HTMLInputElement>("#prospectMailTo");
  if (mailTo) {
    if (suggestedEmail && !mailTo.value) mailTo.value = suggestedEmail;
    mailTo.readOnly = false;
    mailTo.placeholder = "收件邮箱";
  }
  renderProspectMailPreview();
}

interface ProspectBackgroundResearchView {
  research: {
    id: string;
    company: string;
    country: string;
    score: number;
    verdict: string;
    summary: string;
    facts: Array<{ label: string; value: string }>;
    contacts: Array<{ channel: string; value: string }>;
    opportunities: string[];
    risks: Array<{ level: "high" | "medium" | "low"; title: string; detail: string }>;
    sources: Array<{ title: string; url: string; observedAt: string; detail?: string; authority?: string }>;
    sourceChecks: Array<{ providerName?: string; status: string; message: string }>;
    nextAction: string;
    engine: string;
    completedAt: string;
  };
}

const PROSPECT_RESEARCH_FACT_FIELD_MAP: Array<{ label: RegExp; field: "company" | "website" | "business" | "country" }> = [
  { label: /^主体$/u, field: "company" },
  { label: /^官网\s*\/\s*域名$/u, field: "website" },
  { label: /^业务$/u, field: "business" },
  { label: /^国家\s*\/\s*地区$/u, field: "country" }
];

function prospectResearchConfidence(authority?: string) {
  switch (authority) {
    case "controlled_website": return "高（受控官网）";
    case "native_web_search": return "中（联网检索引用）";
    default: return "参考";
  }
}

const prospectResearchCache = new Map<string, { at: number; research: ProspectBackgroundResearchView["research"] | null }>();

const prospectResearchDismissed = new Set<string>();

type ProspectResearchWriteBackField = { field: "company" | "website" | "business" | "country"; label: string; value: string; current: string };

function prospectResearchWriteBackFields(item: WebsiteOpportunity, research: ProspectBackgroundResearchView["research"]): ProspectResearchWriteBackField[] {
  return research.facts
    .map((fact) => {
      const mapped = PROSPECT_RESEARCH_FACT_FIELD_MAP.find((rule) => rule.label.test(fact.label));
      if (!mapped) return null;
      const current = (item[mapped.field] || "").trim();
      const value = fact.value.trim();
      if (!value || value === "待核实" || value === current) return null;
      return { field: mapped.field, label: fact.label, value, current };
    })
    .filter((row): row is ProspectResearchWriteBackField => Boolean(row));
}

function renderProspectResearchCard(item: WebsiteOpportunity, research: ProspectBackgroundResearchView["research"], box: HTMLElement, allowWriteback = true) {
  const writeBackFields = allowWriteback ? prospectResearchWriteBackFields(item, research) : [];
  const riskTone = { high: "red", medium: "amber", low: "gray" } as const;
  box.innerHTML = `
    <div class="prospect-research-card">
      <div class="prospect-research-head">
        ${badge(`背调评分 ${research.score}`, research.score >= 78 ? "green" : research.score >= 60 ? "amber" : "red")}
        ${badge(escapeHtml(research.verdict), research.score >= 60 ? "green" : "amber")}
        <small>引擎：${escapeHtml(research.engine)} · ${escapeHtml(formatDateTime(research.completedAt))}</small>
      </div>
      <p class="prospect-research-summary">${escapeHtml(research.summary)}</p>
      <dl class="prospect-research-facts">
        ${research.facts.map((fact) => `<div><dt>${escapeHtml(fact.label)}</dt><dd>${escapeHtml(fact.value)}</dd></div>`).join("")}
      </dl>
      ${research.contacts.length ? `<p class="prospect-research-line"><b>联系方式</b>${research.contacts.map((contact) => `${escapeHtml(contact.channel)}：${escapeHtml(contact.value)}`).join(" · ")}</p>` : ""}
      ${research.opportunities.length ? `<p class="prospect-research-line"><b>机会点</b>${research.opportunities.map((row) => escapeHtml(row)).join("；")}</p>` : ""}
      ${research.risks.map((risk) => `<p class="prospect-research-line">${badge(risk.title, riskTone[risk.level])}<span>${escapeHtml(risk.detail)}</span></p>`).join("")}
      <p class="prospect-research-line"><b>下一步</b>${escapeHtml(research.nextAction)}</p>
      <details class="prospect-research-sources">
        <summary>证据来源（${research.sources.length}）与检查记录（${research.sourceChecks.length}）</summary>
        <ul>
          ${research.sources.map((source) => `<li>
            <span>[${escapeHtml(prospectResearchConfidence(source.authority))}]</span>
            ${/^https?:\/\//i.test(source.url) ? `<a href="${escapeHtml(source.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(source.title || source.url)}</a>` : `<b>${escapeHtml(source.title)}</b>`}
            <small>${source.observedAt ? escapeHtml(formatDateTime(source.observedAt)) : ""}${source.detail ? ` · ${escapeHtml(source.detail)}` : ""}</small>
          </li>`).join("") || "<li>无外部来源</li>"}
          ${research.sourceChecks.map((check) => `<li><span>[${escapeHtml(check.providerName || "检查")} · ${escapeHtml(check.status)}]</span><small>${escapeHtml(check.message)}</small></li>`).join("")}
        </ul>
      </details>
      <div class="prospect-action-row">
        ${writeBackFields.length ? `<div class="prospect-research-writeback">
          ${writeBackFields.map((row, index) => `<label class="prospect-research-field"><input type="checkbox" data-research-field="${row.field}" data-research-value="${escapeHtml(row.value)}" ${index === 0 ? "checked" : ""}> ${escapeHtml(row.label)}：${escapeHtml(row.current || "（空）")} → <b>${escapeHtml(row.value)}</b></label>`).join("")}
        </div>` : `<small class="prospect-research-note">${allowWriteback ? "本次背调没有与候选字段冲突的可写回信息。" : "该候选归属其他业务员，背调结果仅供参考。"}</small>`}
        ${writeBackFields.length ? `<button class="btn" id="prospectResearchWritebackButton">采信并写回</button>` : ""}
        <button class="btn" id="prospectResearchDismissButton">仅参考</button>
      </div>
    </div>`;
  qs<HTMLButtonElement>("#prospectResearchDismissButton", box)?.addEventListener("click", () => {
    box.innerHTML = `<div class="empty-cell">已按「仅参考」关闭本次背调结果，未修改任何候选资料。</div>`;
    prospectResearchDismissed.add(item.id);
    toast("背调结果仅作参考，未写回任何字段");
  });
  qs<HTMLButtonElement>("#prospectResearchWritebackButton", box)?.addEventListener("click", (event) =>
    void applyProspectResearchWriteback(item, writeBackFields, event.currentTarget as HTMLButtonElement, box));
}

export async function loadProspectResearchHistory(item: WebsiteOpportunity, box: HTMLElement | null) {
  if (!box || box.dataset.researchBusy === "1") return;
  const allowWriteback = !item.ownerId || item.ownerId === state.user?.id;
  const cached = prospectResearchCache.get(item.id);
  if (cached && Date.now() - cached.at < 60_000) {
    if (cached.research && !prospectResearchDismissed.has(item.id)) {
      renderProspectResearchCard(item, cached.research, box, allowWriteback);
      box.closest<HTMLDetailsElement>("details") && (box.closest<HTMLDetailsElement>("details")!.open = true);
    }
    return;
  }
  try {
    const result = await api<{ research: ProspectBackgroundResearchView["research"] | null }>(
      `/api/prospect-list/${encodeURIComponent(item.id)}/background-research`
    );
    prospectResearchCache.set(item.id, { at: Date.now(), research: result.research || null });
    // 拉取期间用户可能已点了新背调（busy）或容器已换内容，避免覆盖
    if (box.isConnected && box.dataset.researchBusy !== "1" && !box.querySelector(".prospect-research-card")) {
      if (result.research && !prospectResearchDismissed.has(item.id)) {
        renderProspectResearchCard(item, result.research, box, allowWriteback);
        const details = box.closest<HTMLDetailsElement>("details");
        if (details) details.open = true;
      } else if (!result.research) {
        box.innerHTML = `<div class="empty-cell">暂无背调记录。点击下方按钮发起 AI 背调。</div>`;
      }
    }
  } catch {
    // 历史读取失败不打扰：占位文案保留，点击背调按钮仍可正常执行
  }
}

export async function runProspectBackgroundResearch(
  item: WebsiteOpportunity,
  button: HTMLButtonElement,
  resultBox?: HTMLElement | null,
  sourceOverride?: ResearchEngineSource
) {
  const box = resultBox || qs<HTMLElement>("#prospectResearchResult");
  const allowWriteback = !item.ownerId || item.ownerId === state.user?.id;
  const source = (sourceOverride || effectiveResearchSource()) as ResearchEngineSource;
  button.disabled = true;
  if (source === "cli") {
    // 立即登记「背调中」：所有相关列表的行内徽章在下一次重绘时亮起（后端 researchRunning 随后接管）
    localResearchRunningIds.add(item.id);
    item.researchRunning = true;
  }
  if (box) {
    box.dataset.researchBusy = "1";
    box.innerHTML = `<div class="empty-cell">背调执行中：正在汇集本库资料与合规联网证据…</div>`;
  }
  // 选了本机 CLI 就立刻亮等待动画（点按钮即出现，不等接口返回）——
  // 后端约 10 秒才回 202+jobId，CLI 完整调研要 1-2 分钟。
  if (source === "cli" && box) {
    box.innerHTML = `${cliWaitPanelHtml("research", "本机 CLI")}
      <p class="research-progress-note">正在派给本机 Runner 调研 ${escapeHtml(item.company)}…</p>`;
    startCliWaitTicker("research");
  }
  try {
    const result = await api<ProspectBackgroundResearchView & {
      pending?: boolean;
      engineJob?: AiEngineJobView;
      runnerName?: string;
      engine?: string;
    }>("/api/ai-background-research", {
      method: "POST",
      body: JSON.stringify({ entityType: "prospect", entityId: item.id, source })
    });
    let research: ProspectBackgroundResearchView["research"] | null = result.research;
    if (!research && result.pending && result.engineJob) {
      // 后端约 10 秒就返回 202+jobId：立即亮出 CLI 等待动画（点按钮即出现，不等响应），
      // 轮询到终态再渲染证据卡；期间可切换页面，作业结果由后端落档不会丢。
      if (box) {
        box.innerHTML = `${cliWaitPanelHtml("research", result.engine || "本机 CLI")}
          <p class="research-progress-note">已派给 ${escapeHtml(result.runnerName || "本机 Runner")}，正在调研 ${escapeHtml(item.company)}…</p>`;
        startCliWaitTicker("research");
      }
      toast("已形成后台任务，本机 CLI 正在调研；期间可以切换页面，结果不会丢", "info");
      const payload = await awaitAiEngineJob(result.engineJob, (job) => {
        qsa<HTMLElement>(".cli-wait-found", box || undefined).forEach((node) => {
          node.textContent = job.status === "running" ? `本机 CLI 执行中 · 作业号 ${job.id.slice(-8)}` : "";
          node.toggleAttribute("hidden", !node.textContent);
        });
      });
      research = (payload.research || null) as ProspectBackgroundResearchView["research"] | null;
    }
    if (!research) {
      throw new Error("本机 CLI 没有返回背调结果，请到「集成中心 · 本地 Runner」查看执行日志");
    }
    if (box) renderProspectResearchCard(item, research, box, allowWriteback);
    prospectResearchCache.set(item.id, { at: Date.now(), research });
    prospectResearchDismissed.delete(item.id);
    toast(research.sources.length ? `背调完成：${research.sources.length} 条来源证据` : "背调完成：暂无外部来源，结果仅基于本库资料");
  } catch (error) {
    if (box) box.innerHTML = `<div class="empty-cell">${escapeHtml(error instanceof Error ? error.message : "背调失败，请稍后重试")}</div>`;
    toast(error instanceof Error ? error.message : "背调失败", "error");
  } finally {
    stopCliWaitTicker("research");
    if (box) delete box.dataset.researchBusy;
    button.disabled = false;
    if (source === "cli") {
      // 终态：撤掉本会话「背调中」标记并刷新列表（徽章由后端 researchRunning=false 接管，历史结果卡从缓存回填）
      localResearchRunningIds.delete(item.id);
      item.researchRunning = false;
      void refreshCandidatesAfterAcquire();
    }
  }
}

async function applyProspectResearchWriteback(
  item: WebsiteOpportunity,
  fields: Array<{ field: "company" | "website" | "business" | "country"; label: string; value: string; current: string }>,
  button: HTMLButtonElement,
  root?: HTMLElement | null
) {
  const checked = qsa<HTMLInputElement>("input[data-research-field]", root || undefined)
    .filter((input) => input.checked);
  if (!checked.length) {
    toast("请至少勾选一个要写回的字段", "error");
    return;
  }
  const patch: Record<string, string> = {};
  checked.forEach((input) => {
    const field = input.dataset.researchField || "";
    const value = input.dataset.researchValue || "";
    if (field && value) patch[field] = value;
  });
  if (!patch.company || !patch.website) {
    if (!patch.company && !item.company) {
      toast("公司名不能为空，无法写回", "error");
      return;
    }
    if (!patch.website && !item.website) {
      toast("官网不能为空，无法写回", "error");
      return;
    }
    if (!patch.company) patch.company = item.company;
    if (!patch.website) patch.website = item.website;
  }
  button.disabled = true;
  try {
    const result = await api<{ opportunity: WebsiteOpportunity; qualificationInvalidated: boolean }>(
      `/api/prospect-list/${encodeURIComponent(item.id)}/details`,
      {
        method: "PATCH",
        body: JSON.stringify({
          ...patch,
          business: patch.business ?? item.business,
          country: patch.country ?? item.country,
          contact: item.contact,
          contactInfo: item.contactInfo,
          description: item.description,
          requestId: prospectRequestId("research-writeback")
        })
      }
    );
    Object.assign(item, result.opportunity);
    renderProspectList();
    renderProspectDetail();
    toast(`已采信写回 ${Object.keys(patch).length} 个字段${result.qualificationInvalidated ? "；受影响资格步骤已失效，请重新核验" : ""}`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "写回失败", "error");
  } finally {
    button.disabled = false;
  }
}

async function saveProspectVerification(item: WebsiteOpportunity, button?: HTMLButtonElement) {
  const value = (selector: string) => qs<HTMLInputElement | HTMLTextAreaElement>(selector)?.value.trim() || "";
  const payload = {
    company: value("#prospectEditCompany"),
    website: value("#prospectEditWebsite"),
    business: value("#prospectEditBusiness"),
    country: value("#prospectEditCountry"),
    contact: value("#prospectEditContact"),
    contactInfo: value("#prospectEditContactInfo"),
    description: value("#prospectEditDescription"),
    requestId: prospectRequestId("candidate-details")
  };
  if (!payload.company || !payload.website) {
    toast("公司和官网不能为空", "error");
    return;
  }
  if (button) button.disabled = true;
  try {
    const result = await api<{
      opportunity: WebsiteOpportunity;
      qualification: ProspectQualificationViewApi | null;
      qualificationInvalidated: boolean;
      changedFields: string[];
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/details`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
    Object.assign(item, result.opportunity);
    if (result.qualification) {
      state.prospectQualifications[item.id] = result.qualification;
    }
    renderProspectList();
    toast(result.qualificationInvalidated
      ? "资料已保存；受影响的资格步骤已失效，请按提示重新核验"
      : "核验资料已保存");
  } catch (error) {
    toast(error instanceof Error ? error.message : "保存核验资料失败", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

export function prospectEmailEligibilityBadge(item: WebsiteOpportunity) {
  const eligibility = item.emailEligibility;
  if (!eligibility) return "";
  const tone = eligibility.ready ? "green" : eligibility.state === "missing_email" ? "amber" : "red";
  const title = `[${eligibility.code}] ${eligibility.message}`;
  return `<span class="prospect-eligibility" title="${escapeHtml(title)}">${badge(eligibility.label, tone)}</span>`;
}

export async function syncSelectedProspects(button?: HTMLButtonElement) {
  await syncProspects(state.selectedProspectIds, button);
}

function openProspectTouchpointModal(item: WebsiteOpportunity) {
  openModal("补录历史触达", `
    <div class="form-grid">
      <div class="form-field"><label>触达方式</label><select id="prospectTouchChannel"><option value="email">邮件</option><option value="whatsapp">WhatsApp</option><option value="call">电话</option></select></div>
      <div class="form-field"><label>触达时间</label><input id="prospectTouchOccurredAt" type="datetime-local" value="${escapeHtml(localDateTimeValue())}"></div>
      <div class="form-field full"><label>联系方式</label><input id="prospectTouchContact" value="${escapeHtml(item.contactInfo || item.contact || "")}" placeholder="邮箱、WhatsApp 或电话号码"></div>
      <div class="form-field full"><label>主题/目的</label><input id="prospectTouchSubject" placeholder="例如：首次产品介绍"></div>
      <div class="form-field full"><label>沟通摘要</label><textarea id="prospectTouchContent" placeholder="记录发送内容、电话结论或下一步约定"></textarea></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveProspectTouchpointButton">保存历史记录</button>`);
  qs<HTMLButtonElement>("#saveProspectTouchpointButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const occurredValue = qs<HTMLInputElement>("#prospectTouchOccurredAt")?.value || "";
    button.disabled = true;
    try {
      const result = await api<{ touchpoint: ProspectTouchpoint; todo?: Todo; opportunity: WebsiteOpportunity }>(`/api/prospect-list/${encodeURIComponent(item.id)}/touchpoints`, {
        method: "POST",
        body: JSON.stringify({
          recordMode: "historical",
          channel: qs<HTMLSelectElement>("#prospectTouchChannel")?.value || "email",
          contactValue: qs<HTMLInputElement>("#prospectTouchContact")?.value.trim() || "",
          subject: qs<HTMLInputElement>("#prospectTouchSubject")?.value.trim() || "",
          content: qs<HTMLTextAreaElement>("#prospectTouchContent")?.value.trim() || "",
          occurredAt: occurredValue ? new Date(occurredValue).toISOString() : undefined,
          requestId: prospectRequestId("touchpoint")
        })
      });
      Object.assign(item, result.opportunity);
      closeModal();
      renderProspectList();
      toast("历史触达事实已保存，当前状态和待办未变更");
    } catch (error) {
      toast(error instanceof Error ? error.message : "保存触达失败", "error");
      button.disabled = false;
    }
  });
}

function openProspectReplyModal(item: WebsiteOpportunity) {
  openModal("记录客户回复", `
    <div class="form-grid">
      <div class="form-field"><label>回复渠道</label><select id="prospectReplyChannel"><option value="email">邮件</option><option value="whatsapp">WhatsApp</option><option value="call">电话</option></select></div>
      <div class="form-field"><label>回复结论</label><select id="prospectReplyClassification">
        <option value="clear_demand">明确需求</option>
        <option value="interested_nurture">有兴趣待培育</option>
        <option value="referral">转介绍</option>
        <option value="no_current_demand">当前无需求</option>
        <option value="auto_unknown">自动回复/待判断</option>
        <option value="rejected">明确拒绝</option>
        <option value="unsubscribed">要求退订</option>
        <option value="bounced">联系方式退信</option>
      </select></div>
      <div class="form-field"><label>回复时间</label><input id="prospectReplyOccurredAt" type="datetime-local" value="${escapeHtml(localDateTimeValue())}"></div>
      <div class="form-field"><label>联系方式</label><input id="prospectReplyContact" value="${escapeHtml(item.contactInfo || item.contact || "")}"></div>
      <div class="form-field full"><label>回复内容</label><textarea id="prospectReplyContent" placeholder="记录客户原意和关键需求"></textarea></div>
      <div class="form-grid" id="prospectProcurementFields" style="grid-column:1/-1">
        <div class="form-field full"><label>产品 / 应用</label><input id="prospectProcurementProduct" placeholder="客户明确提到的产品、型号或应用"></div>
        <div class="form-field full"><label>规格要求</label><input id="prospectProcurementSpecification" placeholder="材质、尺寸、包装或技术参数"></div>
        <div class="form-field"><label>数量</label><input id="prospectProcurementQuantity" type="number" min="0" step="1" value="0"></div>
        <div class="form-field"><label>数量口径</label><select id="prospectProcurementQuantityType"><option value="unknown">待确认</option><option value="sample">样品</option><option value="trial">试单</option><option value="forecast">预测用量</option><option value="order">正式订单</option></select></div>
        <div class="form-field"><label>目标单价</label><input id="prospectProcurementTargetPrice" type="number" min="0" step="0.01" value="0"></div>
        <div class="form-field"><label>币种</label><select id="prospectProcurementCurrency"><option>USD</option><option>EUR</option><option>GBP</option><option>CNY</option><option>JPY</option><option>AED</option></select></div>
        <div class="form-field"><label>采购时间</label><input id="prospectProcurementTimeline" placeholder="例如：8 月前完成首单"></div>
        <div class="form-field"><label>买方角色</label><input id="prospectProcurementBuyerRole" placeholder="采购经理、项目负责人等"></div>
        <div class="form-field"><label>交付要求</label><input id="prospectProcurementDelivery" placeholder="交期、目的港或贸易条款"></div>
        <div class="form-field"><label>认证要求</label><input id="prospectProcurementCertification" placeholder="CE、FDA、RoHS 等"></div>
        <div class="form-field full"><label>明确采购动作</label><div class="procurement-evidence-inputs">
          <label><input type="checkbox" value="quote_request">要求报价</label>
          <label><input type="checkbox" value="sample_request">具体样品</label>
          <label><input type="checkbox" value="project_tender">项目/招标</label>
          <label><input type="checkbox" value="manual_confirmation">业务员确认真实推进</label>
        </div></div>
        <div class="form-field full"><label>下一步动作</label><input id="prospectProcurementNextAction" placeholder="例如：明天下午发送正式报价并确认样品数量"></div>
      </div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveProspectReplyButton">保存回复</button>`);
  qs<HTMLSelectElement>("#prospectReplyChannel")!.value = item.lastTouchpointChannel || "email";
  const toggleProcurementFields = () => {
    const clearDemand = qs<HTMLSelectElement>("#prospectReplyClassification")?.value === "clear_demand";
    qs<HTMLElement>("#prospectProcurementFields")?.classList.toggle("is-hidden", !clearDemand);
  };
  qs<HTMLSelectElement>("#prospectReplyClassification")?.addEventListener("change", toggleProcurementFields);
  toggleProcurementFields();
  qs<HTMLButtonElement>("#saveProspectReplyButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const occurredValue = qs<HTMLInputElement>("#prospectReplyOccurredAt")?.value || "";
    const classification = (qs<HTMLSelectElement>("#prospectReplyClassification")?.value || "auto_unknown") as ProspectReplyClassification;
    const procurement = classification === "clear_demand" ? {
      product: qs<HTMLInputElement>("#prospectProcurementProduct")?.value.trim() || "",
      specification: qs<HTMLInputElement>("#prospectProcurementSpecification")?.value.trim() || "",
      quantity: Number(qs<HTMLInputElement>("#prospectProcurementQuantity")?.value || 0),
      quantityType: qs<HTMLSelectElement>("#prospectProcurementQuantityType")?.value || "unknown",
      targetPrice: Number(qs<HTMLInputElement>("#prospectProcurementTargetPrice")?.value || 0),
      currency: qs<HTMLSelectElement>("#prospectProcurementCurrency")?.value || "USD",
      purchaseTimeline: qs<HTMLInputElement>("#prospectProcurementTimeline")?.value.trim() || "",
      buyerRole: qs<HTMLInputElement>("#prospectProcurementBuyerRole")?.value.trim() || "",
      deliveryRequirement: qs<HTMLInputElement>("#prospectProcurementDelivery")?.value.trim() || "",
      certificationRequirement: qs<HTMLInputElement>("#prospectProcurementCertification")?.value.trim() || "",
      evidenceTypes: qsa<HTMLInputElement>("#prospectProcurementFields input[type=checkbox]:checked").map((input) => input.value),
      nextAction: qs<HTMLInputElement>("#prospectProcurementNextAction")?.value.trim() || ""
    } : undefined;
    button.disabled = true;
    try {
      const result = await api<{
        touchpoint: ProspectTouchpoint;
        todo?: Todo;
        cancelled?: Todo[];
        opportunity: WebsiteOpportunity;
        procurement?: {
          signal: ProcurementSignal;
          recommendation?: DealRecommendation;
          recommendationCreated: boolean;
        };
      }>(`/api/prospect-list/${encodeURIComponent(item.id)}/replies`, {
        method: "POST",
        body: JSON.stringify({
          channel: qs<HTMLSelectElement>("#prospectReplyChannel")?.value || "email",
          classification,
          contactValue: qs<HTMLInputElement>("#prospectReplyContact")?.value.trim() || "",
          content: qs<HTMLTextAreaElement>("#prospectReplyContent")?.value.trim() || "",
          occurredAt: occurredValue ? new Date(occurredValue).toISOString() : undefined,
          requestId: prospectRequestId("reply"),
          procurement
        })
      });
      Object.assign(item, result.opportunity);
      syncProspectTodo(result.todo);
      result.cancelled?.forEach(syncProspectTodo);
      closeModal();
      delete state.procurementContexts[item.id];
      void loadProspectProcurementContext(item, true);
      renderProspectList();
      renderTodos(state.todos);
      updateTodoChips(state.todos);
      const savedClassification = result.touchpoint.replyClassification;
      toast(
        result.procurement?.recommendationCreated
          ? "客户需求已保存，并生成可解释商机建议"
          : savedClassification === "rejected" || savedClassification === "unsubscribed"
          ? "客户回复已保存，相关跟进待办已取消"
          : savedClassification === "bounced"
            ? "退信已记录，请补充有效联系方式"
            : "客户回复已保存，下一次跟进已联动"
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : "保存回复失败", "error");
      button.disabled = false;
    }
  });
}

async function openProspectTouchpointHistory(item: WebsiteOpportunity) {
  try {
    const result = await api<{ touchpoints: ProspectTouchpoint[] }>(`/api/prospect-list/${encodeURIComponent(item.id)}/touchpoints`);
    openModal(`触达记录 · ${item.company}`, result.touchpoints.length ? `
      <div class="activity-list">
        ${result.touchpoints.map((touchpoint) => `
          <div class="activity-item">
            <b>${escapeHtml(PROSPECT_CHANNEL_LABELS[touchpoint.channel])} · ${touchpoint.direction === "inbound" ? "客户回复" : "主动触达"}</b>
            <span>${escapeHtml(formatTime(touchpoint.occurredAt))}${touchpoint.replyClassification ? ` · ${escapeHtml(PROSPECT_REPLY_LABELS[touchpoint.replyClassification])}` : ""}</span>
            <p>${escapeHtml(touchpoint.subject || touchpoint.content || "未填写摘要")}</p>
          </div>
        `).join("")}
      </div>
    ` : `<div class="empty-cell">暂无触达记录。</div>`, `<button class="btn primary" data-modal-close>关闭</button>`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "读取触达记录失败", "error");
  }
}

export async function sendProspectDevelopmentEmail(button?: HTMLButtonElement) {
  const item = selectedProspect();
  if (!item) {
    toast("请先选择一条搜客线索", "error");
    return;
  }
  // 资格审核链已移除：有发件邮箱即可发送。
  if (!state.user?.outboundEmail) {
    toast("请先在个人主页绑定发件邮箱", "error");
    return;
  }
  const to = qs<HTMLInputElement>("#prospectMailTo")?.value.trim() || "";
  const subject = qs<HTMLInputElement>("#prospectMailSubject")?.value.trim() || "";
  const body = qs<HTMLTextAreaElement>("#prospectMailBody")?.value.trim() || "";
  if (!to || !subject || body.length < 10) {
    toast("请补齐收件邮箱、主题和正文", "error");
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = "发送中";
  }
  try {
    const result = await api<{ sent: { simulated: boolean; replayed?: boolean }; opportunity: WebsiteOpportunity; user: User; todo?: Todo }>(`/api/prospect-list/${encodeURIComponent(item.id)}/send-development-email`, {
      method: "POST",
      body: JSON.stringify({ to, subject, body, requestId: prospectRequestId("development-email") })
    });
    updateStoredUser(result.user);
    syncProspectTodo(result.todo);
    const existing = state.websiteOpportunities.find((row) => row.id === result.opportunity.id);
    if (existing) Object.assign(existing, result.opportunity);
    renderProspectList();
    renderLeadFinder(state.websiteOpportunities);
    renderTodos(state.todos);
    updateTodoChips(state.todos);
    toast(result.sent.replayed ? "开发信发送结果已确认，无重复发送" : result.sent.simulated ? "开发信已发送（测试模拟记录）" : "开发信已发送");
  } catch (error) {
    toast(error instanceof Error ? error.message : "开发信发送失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "发送开发信";
    }
  }
}
