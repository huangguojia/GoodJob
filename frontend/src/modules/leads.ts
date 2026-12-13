/**
 * 线索。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { activateNavView, closeModal, isResearchInFlight, markResearchInFlight, openBackgroundResearch, openModal, renderProspectList, state, viewBackgroundResearch } from "../prototype-api";
import {
  type AiEngineJobView, type BackgroundResearch, type Customer, type Deal, type DealRecommendation, type Lead, type LeadActivity, type LeadConversionMatch,
  type LeadSourceEvent, type ProcurementContext
} from "./models";
import {
  LEAD_ACTIVITY_LABEL, LEAD_PAGE_SIZE, LEAD_STAGES, LEAD_STATUS_LABEL, LEAD_STATUS_TONE, leadFollowState,
  leadSourceLabel, leadStageTone, refreshDashboardOnly
} from "./dashboard";
import { renderCustomers } from "./customers";
import {
  PROSPECT_PAGE_SIZE, bindProcurementContextActions, prospectFilteredRows, prospectRequestId,
  renderProcurementContextPanel
} from "./prospecting";
import { amount, badge, escapeHtml, qs, qsa } from "./shared";
import { countryFlag, isContactDockRowAction, leadContactDockSubject, refreshContactDock, selectLeadForContact } from "./customer-detail";
import { openDevelopmentEmail, openWhatsAppForContact, researchButtonIcon } from "./development-email";
import { awaitAiEngineJob } from "./ai-engine-settings";
import { openLeadTouchModal, touchEntryLabel } from "./lead-touch";
import { whatsAppEntryAttrs, whatsAppEntryClass } from "./whatsapp";
import { api, toast } from "./ui";
import { defaultFutureDate, renderPipeline } from "./deals";
import { startWorldClock, tickWorldClocks, worldClockCell, worldClockField, worldClockMeta } from "./world-clock";

/** 分页条上可选的每页条数。默认仍是 LEAD_PAGE_SIZE（10），用户切换只影响本页会话。 */
const LEAD_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

/**
 * 订阅背调进行中状态：批量派单 / 单条背调开始与结束时重绘列表，
 * 让对应行从「未背调」切到转圈的「进行中」，跑完再切回分数。
 * 只绑一次——renderLeads 本身会被这个事件触发，重复绑会指数级重绘。
 */
let researchStateBound = false;
let researchReloadTimer = 0;
function bindResearchStateListener() {
  if (researchStateBound) return;
  researchStateBound = true;
  window.addEventListener("gj:research-state-change", (event) => {
    if (!qs("#leadsTableBody")) return;
    renderLeads();
    const detail = (event as CustomEvent<{ inFlight?: boolean }>).detail;
    // 跑完只把图标摘掉是不够的：state.leads 里还是旧数据（没有 research），
    // 必须回服务端重读一次，否则格子会从「进行中」直接掉回「未背调」。
    if (detail?.inFlight === false) {
      window.clearTimeout(researchReloadTimer);
      researchReloadTimer = window.setTimeout(() => void reloadLeads().catch(() => undefined), 300);
    }
  });
}

function leadPageSize() {
  const size = Number(state.leadPageSize);
  return LEAD_PAGE_SIZE_OPTIONS.includes(size) ? size : LEAD_PAGE_SIZE;
}

function leadResearchTone(score: number) {
  if (score >= 75) return "green";
  if (score >= 50) return "amber";
  return "red";
}

/**
 * 列表里的「背调」单元格。
 *
 * 没背调过也要明确写「未背调」——空着会被当成「不适用」，用户就不知道这里
 * 到底能不能看背调结果（这也是原来「界面没有展示背调信息的地方」的根因之一）。
 */
function leadResearchCell(lead: Lead) {
  // 在跑的先给个转圈图标：背调可能要等几分钟，只显示「未背调」会被当成没反应
  if (isResearchInFlight("lead", lead.id)) {
    return `<span class="lead-research-chip is-running" title="AI 背调进行中，出结果后自动回填分数">
      <i class="lead-research-spinner" aria-hidden="true"></i>
      <span>背调中</span>
    </span>`;
  }
  const research = lead.research;
  if (!research) return `<span class="lead-research-empty">未背调</span>`;
  const summary = research.verdict || research.summary || "已背调";
  return `<button class="lead-research-chip" type="button" data-lead-research="${escapeHtml(lead.id)}" title="${escapeHtml(summary)}（${escapeHtml(formatLeadDate(research.at))}）">
    ${badge(`${Math.round(research.score)}分`, leadResearchTone(research.score))}
    <span>${escapeHtml(summary)}</span>
    <small>${escapeHtml(formatLeadDate(research.at))}</small>
  </button>`;
}

/**
 * 线索列表的批量操作条。
 *
 * 行首复选框原本只服务「生成发信批次」，没有全选、也没有计数提示，用户根本
 * 不知道勾了没勾；这里把「全选本页 / 已选 N 条 / 批量背调 / 清空」集中到一条
 * 工具条上，和客户列表（#customerBulkToolbar）保持同一套交互。
 */
function renderLeadBulkBar(pageRows: Lead[]) {
  const toolbar = qs<HTMLElement>("#leadBulkToolbar");
  if (!toolbar) return;
  const selectedCount = state.selectedLeadIds.length;
  const pageIds = pageRows.map((lead) => lead.id);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => state.selectedLeadIds.includes(id));
  toolbar.innerHTML = `
    <label class="lead-select-all"><input type="checkbox" id="leadSelectAll" ${allSelected ? "checked" : ""} ${pageIds.length ? "" : "disabled"}>全选本页</label>
    <span class="filter">已选 ${selectedCount} 条</span>
    <button class="btn primary" id="leadBatchResearchButton" type="button" ${selectedCount ? "" : "disabled"} title="对勾选的线索逐个发起 AI 背调">批量背调${selectedCount ? `（${selectedCount}）` : ""}</button>
    <button class="btn" id="leadBatchTouchButton" type="button" data-selected="${selectedCount}" title="对勾选的线索排队发送 WhatsApp 触达消息">${escapeHtml(touchEntryLabel(selectedCount))}</button>
    <button class="btn" id="leadBatchClearButton" type="button" ${selectedCount ? "" : "disabled"}>清空勾选</button>
  `;
  qs<HTMLInputElement>("#leadSelectAll", toolbar)?.addEventListener("change", (event) => {
    const pageIdSet = new Set(pageIds);
    state.selectedLeadIds = (event.currentTarget as HTMLInputElement).checked
      ? Array.from(new Set([...state.selectedLeadIds, ...pageIds]))
      : state.selectedLeadIds.filter((id) => !pageIdSet.has(id));
    renderLeads();
  });
  qs<HTMLButtonElement>("#leadBatchClearButton", toolbar)?.addEventListener("click", () => {
    state.selectedLeadIds = [];
    renderLeads();
  });
  qs<HTMLButtonElement>("#leadBatchResearchButton", toolbar)?.addEventListener("click", () => void runLeadBatchResearch());
  qs<HTMLButtonElement>("#leadBatchTouchButton", toolbar)?.addEventListener("click", () => void openLeadTouchModal(state.selectedLeadIds));
}

/**
 * 批量背调：按勾选顺序逐个派单，等这条真正出结果再派下一条。
 *
 * 串行而不是并发——本机引擎/CLI 一次只跑一个作业，同时发出去只会互相排队，
 * 还把进度条搅乱。走 AI API 时接口同步返回报告；走本机 CLI 时只回 202 +
 * engineJob，要一直轮询到作业结束才算完成（否则「进行中」会提前消失，
 * 格子掉回「未背调」）。每完成一条就回读列表，分数逐条出现。
 */
async function runLeadBatchResearch() {
  const targets = state.leads.filter((lead) => state.selectedLeadIds.includes(lead.id) && !lead.deletedAt);
  if (!targets.length) {
    toast("先勾选要背调的线索", "error");
    return;
  }
  const confirmed = window.confirm(`将对 ${targets.length} 条线索逐个发起 AI 背调。\n背调会调用外部模型或本机引擎，条数多时比较慢，期间请保持页面打开。\n\n继续？`);
  if (!confirmed) return;
  // 每派一条都会触发列表重绘（行内「进行中」图标），所以按钮不能缓存引用，只能每次重新取
  const setBatchLabel = (label: string, disabled: boolean) => {
    const button = qs<HTMLButtonElement>("#leadBatchResearchButton");
    if (!button) return;
    button.disabled = disabled;
    button.textContent = label;
  };
  let finished = 0;
  let engineDone = 0;
  let failed = 0;
  for (const [index, lead] of targets.entries()) {
    markResearchInFlight("lead", lead.id, true);
    setBatchLabel(`背调中 ${index + 1}/${targets.length}…`, true);
    try {
      const result = await api<{
        research: unknown | null;
        pending?: boolean;
        engineJob?: AiEngineJobView;
        runnerName?: string;
        engine?: string;
      }>("/api/ai-background-research", {
        method: "POST",
        body: JSON.stringify({ entityType: "lead", entityId: lead.id })
      });
      if (result.pending && result.engineJob) {
        // 本机 CLI 只回 202，真正跑完要几分钟。这里必须等作业结束再摘「进行中」，
        // 否则图标转一圈就消失、格子掉回「未背调」，看起来像什么都没发生。
        setBatchLabel(`背调中 ${index + 1}/${targets.length}（本机引擎执行中）…`, true);
        await awaitAiEngineJob(result.engineJob);
        engineDone += 1;
      } else if (result.research) {
        finished += 1;
      } else {
        failed += 1;
      }
    } catch (error) {
      failed += 1;
      console.error("批量背调失败", lead.id, error);
    } finally {
      markResearchInFlight("lead", lead.id, false);
    }
  }
  setBatchLabel(`批量背调（${targets.length}）`, false);
  const parts = [`完成 ${finished + engineDone} 条`];
  if (engineDone) parts.push(`其中本机引擎 ${engineDone} 条`);
  if (failed) parts.push(`失败 ${failed} 条`);
  toast(`批量背调：${parts.join("，")}`, failed ? "error" : "success");
  await reloadLeads();
}

/** 点列表里的背调结果：取回留档报告直接展示，不重新执行背调。 */
async function openLeadResearchReport(leadId: string) {
  const lead = [...state.leads, ...state.leadTrash].find((item) => item.id === leadId);
  if (!lead) return;
  try {
    const result = await api<{ research: BackgroundResearch | null }>(`/api/leads/${leadId}/background-research`);
    if (!result.research) {
      toast("这条线索还没有背调记录", "error");
      return;
    }
    viewBackgroundResearch(result.research, "lead", lead.id, lead.company, "leads");
  } catch (error) {
    toast(error instanceof Error ? error.message : "背调记录读取失败", "error");
  }
}

export function renderLeads() {
  bindResearchStateListener();
  const tbody = qs<HTMLElement>("#leadsTableBody");
  const cards = qs<HTMLElement>("#leadMobileList");
  if (!tbody || !cards) return;
  const chipsWrap = qs<HTMLElement>("#leadStageChips");
  const canAssign = canAssignLeads();
  const canAssignAny = canAssignAnyTeamLead();
  const userId = state.user?.id || "";
  const assignableLead = (lead: Lead) => canAssign && (canAssignAny || lead.ownerId === userId || lead.assignedBy === userId);
  const activeLeads = state.leadView === "trash" ? state.leadTrash : state.leads;
  const q = state.leadSearch.trim().toLowerCase();
  const sourceOptions = [...new Set(activeLeads.map(leadSourceLabel))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const sourceSelect = qs<HTMLSelectElement>("#leadSourceFilter");
  if (sourceSelect) {
    const selected = sourceOptions.includes(state.leadSourceFilter) ? state.leadSourceFilter : "all";
    state.leadSourceFilter = selected;
    sourceSelect.innerHTML = `<option value="all">全部来源</option>${sourceOptions.map((source) => `<option value="${escapeHtml(source)}">${escapeHtml(source)}</option>`).join("")}`;
    sourceSelect.value = selected;
  }
  // 「已回复」维度：聊天 + 邮件统一口径，选项上带条数，一眼看出有多少客户回话了
  const hasReply = (lead: { lastReplyAt?: string; lastEmailReplyAt?: string }) => Boolean(lead.lastReplyAt || lead.lastEmailReplyAt);
  const replySelect = qs<HTMLSelectElement>("#leadReplyFilter");
  if (replySelect) {
    const repliedCount = activeLeads.filter(hasReply).length;
    replySelect.innerHTML = `<option value="all">全部回复 ${activeLeads.length}</option>`
      + `<option value="replied">已回复 ${repliedCount}</option>`
      + `<option value="none">未回复 ${activeLeads.length - repliedCount}</option>`;
    replySelect.value = state.leadReplyFilter;
  }
  // 「触达」维度：只看一键触达的发送记录，与「跟进」的人工活动流是两条口径
  const isTouched = (lead: { touch?: { count: number } }) => (lead.touch?.count || 0) > 0;
  const touchSelect = qs<HTMLSelectElement>("#leadTouchFilter");
  if (touchSelect) {
    const touchedCount = activeLeads.filter(isTouched).length;
    touchSelect.innerHTML = `<option value="all">全部触达任务 ${activeLeads.length}</option>`
      + `<option value="touched">已发触达 ${touchedCount}</option>`
      + `<option value="untouched">未发触达 ${activeLeads.length - touchedCount}</option>`;
    touchSelect.value = state.leadTouchFilter;
  }
  const filtered = activeLeads.filter((lead) => {
    const matchStage = state.leadStageFilter === "all" || lead.stage === state.leadStageFilter;
    const matchIntent = state.leadIntentFilter === "all" || lead.intent === state.leadIntentFilter;
    const matchSource = state.leadSourceFilter === "all" || leadSourceLabel(lead) === state.leadSourceFilter;
    const matchFollow = state.leadFollowFilter === "all"
      || (state.leadFollowFilter === "done" || state.leadFollowFilter === "pending"
        ? (leadFollowUpView(lead).done === (state.leadFollowFilter === "done"))
        : leadFollowState(lead) === state.leadFollowFilter);
    const matchReply = state.leadReplyFilter === "all"
      || (state.leadReplyFilter === "replied" ? hasReply(lead) : !hasReply(lead));
    const matchTouch = state.leadTouchFilter === "all"
      || (state.leadTouchFilter === "touched" ? isTouched(lead) : !isTouched(lead));
    const haystack = [lead.company, lead.contact, lead.country, lead.email, lead.phone, lead.source, lead.sourceChannel, lead.externalId, lead.inquiryContent]
      .filter(Boolean).join(" ").toLowerCase();
    return matchStage && matchIntent && matchSource && matchFollow && matchReply && matchTouch && (!q || haystack.includes(q));
  });
  const pageSize = leadPageSize();
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  state.leadPage = Math.min(state.leadPage, totalPages);
  const pageRows = filtered.slice((state.leadPage - 1) * pageSize, state.leadPage * pageSize);

  if (chipsWrap) {
    const counts = LEAD_STAGES.map((stage) => [stage, activeLeads.filter((lead) => lead.stage === stage).length] as const);
    chipsWrap.innerHTML = `<button class="filter lead-chip ${state.leadStageFilter === "all" ? "active" : ""}" data-lead-stage="all">全部 ${activeLeads.length}</button>` +
      counts.filter(([, count]) => count > 0).map(([stage, count]) => `<button class="filter lead-chip ${state.leadStageFilter === stage ? "active" : ""}" data-lead-stage="${escapeHtml(stage)}">${escapeHtml(stage)} ${count}</button>`).join("");
    qsa<HTMLElement>(".lead-chip", chipsWrap).forEach((chip) => {
      chip.addEventListener("click", () => {
        state.leadStageFilter = chip.dataset.leadStage || "all";
        state.leadPage = 1;
        renderLeads();
      });
    });
  }

  // 「已回复」标记：聊天（💬）与邮件（✉）统一口径，回复监测写入的 lastReplyAt 优先
  const replyFlag = (lead: { lastEmailReplyAt?: string; lastReplyAt?: string; lastReplyChannel?: "whatsapp" | "email"; replyCount?: number }) => {
    const at = lead.lastReplyAt || lead.lastEmailReplyAt;
    if (!at) return "";
    const channel = lead.lastReplyChannel || "email";
    const icon = channel === "whatsapp" ? "💬" : "✉";
    const when = new Date(at).toLocaleString("zh-CN");
    const extra = lead.replyCount && lead.replyCount > 1 ? ` · 共 ${lead.replyCount} 条` : "";
    return `<span class="lead-reply-flag is-${channel}" title="客户已回复（${channel === "whatsapp" ? "聊天" : "邮件"}）：${escapeHtml(when)}${extra}">${icon}</span>`;
  };
  tbody.innerHTML = pageRows.length ? pageRows.map((lead) => `<tr data-lead-id="${lead.id}" class="${lead.id === state.selectedLeadId ? "selected" : ""}">
    <td><div class="company"><input type="checkbox" class="lead-row-check" data-lead-check="${lead.id}" ${state.selectedLeadIds.includes(lead.id) ? "checked" : ""} title="勾选加入发信批次">${countryFlag(lead.country)}<div><button class="lead-name" data-open-lead="${lead.id}">${escapeHtml(lead.company)}</button>${replyFlag(lead)}<span>${escapeHtml(lead.contact || "联系人待补充")} · ${escapeHtml(lead.country || "国家待补充")}${lead.email ? ` · ${escapeHtml(lead.email)}` : ""}</span></div></div></td>
    <td><div class="lead-decision-cell">${badge("意向" + lead.intent, lead.intent === "高" ? "red" : lead.intent === "中" ? "amber" : "gray")}${badge(lead.stage, leadStageTone(lead.stage))}</div></td>
    <td><div class="lead-follow-cell"><b>${escapeHtml(lead.nextFollowAt || "未安排")}</b><span>${leadFollowState(lead) === "overdue" ? "已逾期" : leadFollowState(lead) === "unset" ? "待安排" : "已计划"}</span></div></td>
    <td>${worldClockCell(lead)}</td>
    <td>${leadFollowUpCell(lead)}</td>
    <td><div class="lead-source-cell"><b>${escapeHtml(leadSourceLabel(lead))}</b><span>${escapeHtml(lead.sourceCampaign || lead.externalId || "无活动编号")}</span></div></td>
    <td><div class="lead-created-cell"><b>${escapeHtml(formatLeadDate(lead.createdAt))}</b></div></td>
    <td>${leadResearchCell(lead)}</td>
    <td>${badge(state.leadView === "trash" ? "垃圾箱" : (LEAD_STATUS_LABEL[lead.status] || lead.status), state.leadView === "trash" ? "red" : (LEAD_STATUS_TONE[lead.status] || ""))}</td>
    <td><div class="lead-row-actions">${state.leadView === "trash"
      ? `<button class="btn tiny" type="button" data-lead-row-action="restore" data-lead-row-id="${lead.id}">恢复</button>${lead.convertedCustomerId ? "" : `<button class="btn tiny danger" type="button" data-lead-row-action="permanent" data-lead-row-id="${lead.id}">永久删除</button>`}`
      : `${assignableLead(lead) ? `<button class="btn tiny" type="button" data-lead-row-action="assign" data-lead-row-id="${lead.id}">指派</button>` : ""}<button class="btn tiny danger subtle" type="button" data-lead-row-action="trash" data-lead-row-id="${lead.id}">删除</button>`}</div></td>
  </tr>`).join("") : `<tr><td colspan="10" class="empty-cell">${state.leadView === "trash" ? "垃圾箱中没有符合条件的线索" : "暂无符合条件的线索"}</td></tr>`;

  cards.innerHTML = pageRows.length ? pageRows.map((lead) => {
    const followed = leadFollowUpView(lead);
    return `
    <article class="lead-mobile-card ${lead.id === state.selectedLeadId ? "selected" : ""}" data-lead-id="${lead.id}">
      <span class="lead-mobile-top"><button class="lead-name" data-open-lead="${lead.id}">${escapeHtml(lead.company)}</button>${replyFlag(lead)}${badge("意向" + lead.intent, lead.intent === "高" ? "red" : lead.intent === "中" ? "amber" : "gray")}</span>
      <span>${escapeHtml(lead.contact || "联系人待补充")} · ${escapeHtml(lead.country || "国家待补充")}${lead.email ? ` · ${escapeHtml(lead.email)}` : ""}</span>
      <span class="lead-mobile-meta"><i>${escapeHtml(lead.stage)}</i><i>${escapeHtml(leadSourceLabel(lead))}</i><i class="${followed.done ? "is-followed" : ""}">${followed.done ? `已跟进 · ${escapeHtml(formatFollowUpAt(followed.at))}` : "未跟进"}</i>${worldClockMeta(lead)}<i>${escapeHtml(lead.nextFollowAt || "待安排跟进")}</i><i>${escapeHtml(formatLeadDate(lead.createdAt))}</i></span>
      <span class="lead-mobile-actions">${state.leadView === "trash"
        ? `<button class="btn tiny" type="button" data-lead-row-action="restore" data-lead-row-id="${lead.id}">恢复</button>${lead.convertedCustomerId ? "" : `<button class="btn tiny danger" type="button" data-lead-row-action="permanent" data-lead-row-id="${lead.id}">永久删除</button>`}`
        : `${assignableLead(lead) ? `<button class="btn tiny" type="button" data-lead-row-action="assign" data-lead-row-id="${lead.id}">指派</button>` : ""}<button class="btn tiny danger subtle" type="button" data-lead-row-action="trash" data-lead-row-id="${lead.id}">删除</button>`}</span>
    </article>`;
  }).join("") : `<div class="empty-cell">${state.leadView === "trash" ? "垃圾箱中没有符合条件的线索" : "暂无符合条件的线索"}</div>`;

  qsa<HTMLButtonElement>("[data-open-lead]", qs("#leads")!).forEach((button) => button.addEventListener("click", () => {
    const id = button.dataset.openLead || "";
    if (id) void openLead(id);
  }));
  qsa<HTMLElement>("tr[data-lead-id]", tbody).forEach((row) => {
    row.addEventListener("click", (event) => {
      if (isContactDockRowAction(event.target)) return;
      const lead = activeLeads.find((item) => item.id === row.dataset.leadId);
      if (lead) selectLeadForContact(lead);
    });
  });
  qsa<HTMLElement>("[data-lead-id]", cards).forEach((card) => {
    card.addEventListener("click", (event) => {
      if (isContactDockRowAction(event.target)) return;
      const lead = activeLeads.find((item) => item.id === card.dataset.leadId);
      if (lead) selectLeadForContact(lead);
    });
  });
  refreshContactDock("leads", (id) => {
    const lead = [...state.leads, ...state.leadTrash].find((item) => item.id === id);
    return lead ? leadContactDockSubject(lead) : null;
  });
  qsa<HTMLButtonElement>("[data-lead-row-action]", qs("#leads")!).forEach((button) => button.addEventListener("click", () => {
    const lead = activeLeads.find((item) => item.id === button.dataset.leadRowId);
    if (!lead) return;
    const action = button.dataset.leadRowAction;
    if (action === "trash") openLeadTrashModal(lead);
    if (action === "assign") void openLeadAssignModal([lead.id]);
    if (action === "restore") void restoreLead(lead.id);
    if (action === "permanent") openLeadPermanentModal(lead);
  }));
  qsa<HTMLInputElement>(".lead-row-check", qs("#leads")!).forEach((box) => box.addEventListener("change", () => {
    const id = box.dataset.leadCheck || "";
    if (!id) return;
    if (box.checked && !state.selectedLeadIds.includes(id)) state.selectedLeadIds.push(id);
    if (!box.checked) state.selectedLeadIds = state.selectedLeadIds.filter((item) => item !== id);
    const createButton = qs<HTMLButtonElement>("#leadCreateOutreachBatchButton");
    if (createButton) createButton.textContent = state.selectedLeadIds.length ? `✉ 生成发信批次（${state.selectedLeadIds.length}）` : "✉ 生成发信批次";
    // 勾单行也要让上面的批量条跟着变（原来只改了发信按钮，已选/批量背调一直是旧数字）
    renderLeadBulkBar(pageRows);
  }));
  qsa<HTMLButtonElement>("[data-lead-research]", tbody).forEach((button) => button.addEventListener("click", (event) => {
    // 行点击会选中联系条，背调是独立动作，别被行事件吃掉
    event.stopPropagation();
    void openLeadResearchReport(button.dataset.leadResearch || "");
  }));
  renderLeadBulkBar(pageRows);
  // 「当地时刻」靠自己每分钟走字，不靠整表重绘；首次渲染后先对齐一次真实时间
  startWorldClock();
  tickWorldClocks();

  const pagination = qs<HTMLElement>("#leadPagination");
  if (pagination) {
    const sizeOptions = LEAD_PAGE_SIZE_OPTIONS
      .map((size) => `<option value="${size}" ${size === pageSize ? "selected" : ""}>每页 ${size} 条</option>`)
      .join("");
    pagination.innerHTML = `<span>共 ${filtered.length} 条 · 第 ${state.leadPage}/${totalPages} 页</span><div><select id="leadPageSizeSelect" aria-label="每页条数" title="每页显示条数">${sizeOptions}</select><button class="btn tiny" id="leadPrevPage" ${state.leadPage <= 1 ? "disabled" : ""}>上一页</button><button class="btn tiny" id="leadNextPage" ${state.leadPage >= totalPages ? "disabled" : ""}>下一页</button></div>`;
    qs<HTMLSelectElement>("#leadPageSizeSelect", pagination)?.addEventListener("change", (event) => {
      const next = Number((event.currentTarget as HTMLSelectElement).value);
      state.leadPageSize = LEAD_PAGE_SIZE_OPTIONS.includes(next) ? next : LEAD_PAGE_SIZE;
      state.leadPage = 1;
      renderLeads();
    });
    qs<HTMLButtonElement>("#leadPrevPage", pagination)?.addEventListener("click", () => { state.leadPage -= 1; renderLeads(); });
    qs<HTMLButtonElement>("#leadNextPage", pagination)?.addEventListener("click", () => { state.leadPage += 1; renderLeads(); });
  }

  qs("#leadActiveTab")?.classList.toggle("active", state.leadView === "active");
  qs("#leadTrashTab")?.classList.toggle("active", state.leadView === "trash");
  const activeCount = qs("#leadActiveCount");
  const trashCount = qs("#leadTrashCount");
  if (activeCount) activeCount.textContent = String(state.leads.length);
  if (trashCount) trashCount.textContent = String(state.leadTrash.length);
}

export async function openLead(id: string) {
  state.selectedLeadId = id;
  qsa<HTMLElement>("#leadsTableBody tr[data-lead-id]").forEach((row) => row.classList.toggle("selected", row.dataset.leadId === id));
  const drawer = qs<HTMLElement>("#leadDrawer");
  if (!drawer) return;
  drawer.classList.add("open");
  qs("#leadDrawerBackdrop")?.classList.add("active");
  document.body.classList.add("lead-drawer-open");
  drawer.innerHTML = `<div class="drawer-head"><div><h2>加载中…</h2></div></div>`;
  try {
    const data = await api<{
      lead: Lead;
      activities: LeadActivity[];
      sourceEvents: LeadSourceEvent[];
      procurement: ProcurementContext;
    }>(`/api/leads/${id}`);
    renderLeadDrawer(
      data.lead,
      data.activities,
      data.sourceEvents || [],
      data.procurement
    );
  } catch (error) {
    drawer.innerHTML = `<div class="drawer-head"><div><h2>加载失败</h2><p>${escapeHtml(error instanceof Error ? error.message : "")}</p></div><button class="btn icon-only" id="leadDrawerClose" title="关闭">×</button></div>`;
    qs("#leadDrawerClose", drawer)?.addEventListener("click", closeLeadDrawer);
  }
}

export function closeLeadDrawer() {
  qs("#leadDrawer")?.classList.remove("open");
  qs("#leadDrawerBackdrop")?.classList.remove("active");
  document.body.classList.remove("lead-drawer-open");
}

export function formatLeadDate(value?: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

/**
 * 触达型活动类型白名单，与后端 routes/leads.ts 的同名常量保持一致。
 * 系统留痕（线索创建 system、阶段变更 stage）不计入跟进。
 */
const LEAD_FOLLOW_UP_TYPES = new Set(["call", "wechat", "whatsapp", "linkedin", "email", "meeting", "note"]);

/**
 * 「跟进状态」列的取值。
 *
 * 已跟进的唯一依据是后端聚合的触达型活动（电话/微信/WhatsApp/邮件…），
 * 不拿 lastActivityAt 猜——新建线索、阶段变更也会把它写成「刚刚」，
 * 用它判断会让刚同步进来的线索一上来就显示「已跟进」。
 */
function leadFollowUpView(lead: Lead) {
  const count = lead.followUp?.count || 0;
  return {
    done: count > 0,
    count,
    at: lead.followUp?.lastAt || "",
    channel: lead.followUp ? (LEAD_ACTIVITY_LABEL[lead.followUp.lastType] || lead.followUp.lastType) : ""
  };
}

/** 抽屉里拿详情接口返回的完整活动流现算，口径与列表一致（只认触达型） */
function leadFollowUpFromActivities(activities: LeadActivity[]) {
  let count = 0;
  let at = "";
  let type = "";
  for (const activity of activities) {
    if (!LEAD_FOLLOW_UP_TYPES.has(activity.type)) continue;
    count += 1;
    if (String(activity.createdAt) > at) {
      at = String(activity.createdAt);
      type = activity.type;
    }
  }
  return { done: count > 0, count, at, channel: type ? (LEAD_ACTIVITY_LABEL[type] || type) : "" };
}

/** 抽屉头部的小胶囊：已跟进（实心绿点 + 最近时间）/ 未跟进（空心灰点） */
function followUpPill(view: { done: boolean; at: string }) {
  return `<span class="lead-followup-pill ${view.done ? "is-done" : "is-pending"}"><i></i>${view.done ? `已跟进 · ${escapeHtml(formatFollowUpAt(view.at))}` : "未跟进"}</span>`;
}

/** 跟进时间走相对口径：刚刚 / 12 分钟前 / 今天 10:16 / 昨天 09:20 / 3 天前 / 11-28 10:12 */
export function formatFollowUpAt(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (value2: number) => String(value2).padStart(2, "0");
  const now = new Date();
  const startOfDay = (input: Date) => new Date(input.getFullYear(), input.getMonth(), input.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (dayDiff <= 0) {
    const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return `${minutes} 分钟前`;
    return `今天 ${clock}`;
  }
  if (dayDiff === 1) return `昨天 ${clock}`;
  if (dayDiff < 7) return `${dayDiff} 天前`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

/** 跟进渠道简写：列宽只有 13%，"WhatsApp" 摆不下，"WA" 够用且不歧义 */
const LEAD_FOLLOW_CHANNEL_SHORT: Record<string, string> = {
  call: "电话", wechat: "微信", whatsapp: "WA", linkedin: "LI", email: "邮件", meeting: "会面", note: "备注"
};

/** 跟进状态单元格：已跟进=实心绿点+相对时间+渠道次数；未跟进=空心灰点 */
function leadFollowUpCell(lead: Lead) {
  const view = leadFollowUpView(lead);
  if (!view.done) {
    return `<div class="lead-followup-cell is-pending"><b>未跟进</b><span>尚未触达客户</span></div>`;
  }
  const channel = LEAD_FOLLOW_CHANNEL_SHORT[lead.followUp?.lastType || ""] || lead.followUp?.lastType || "";
  const detail = [channel, view.count > 1 ? `${view.count} 次` : ""].filter(Boolean).join(" · ");
  const exact = new Date(view.at).toLocaleString("zh-CN", { hour12: false });
  const title = `最近一次跟进：${exact}${view.channel ? ` · ${view.channel}` : ""}${view.count > 1 ? ` · 共 ${view.count} 次` : ""}`;
  return `<div class="lead-followup-cell is-done"><b>已跟进</b><span title="${escapeHtml(title)}">${escapeHtml(formatFollowUpAt(view.at))}${detail ? ` · ${escapeHtml(detail)}` : ""}</span></div>`;
}

function sourceTypeText(value?: string) {
  const labels: Record<string, string> = { outbound: "主动开发", inbound: "主动询盘", offline: "线下活动", referral: "转介绍", import: "批量导入" };
  return labels[value || ""] || value || "未标注";
}

function renderLeadDrawer(
  lead: Lead,
  activities: LeadActivity[],
  sourceEvents: LeadSourceEvent[],
  procurement?: ProcurementContext
) {
  const drawer = qs<HTMLElement>("#leadDrawer");
  if (!drawer) return;
  const sourceProspect = state.websiteOpportunities.find((item) => item.leadId === lead.id);
  const inTrash = Boolean(lead.deletedAt);
  const sourceEvent = sourceEvents[0];
  const fields: Array<[string, string]> = [
    ["联系人", lead.contact || "—"], ["国家/地区", lead.country || "—"], ["邮箱", lead.email || "—"],
    ["电话", lead.phone || "—"], ["微信", lead.wechat || "—"], ["预估金额", amount(lead.estimatedAmount || 0)]
  ];
  const sourceFields: Array<[string, string]> = [
    ["来源类型", sourceTypeText(sourceEvent?.sourceType || lead.sourceType)],
    ["来源渠道", sourceEvent?.channel || lead.sourceChannel || lead.source || "—"],
    ["来源活动", sourceEvent?.campaign || lead.sourceCampaign || "—"],
    ["外部编号", sourceEvent?.externalId || lead.externalId || "—"],
    ["来源地址", sourceEvent?.sourceUrl || lead.sourceUrl || "—"],
    ["平台发生时间", formatLeadDate(sourceEvent?.occurredAt)],
    ["系统接收时间", formatLeadDate(sourceEvent?.receivedAt || lead.createdAt)]
  ];
  const dedupeBasis = sourceEvent?.externalId
    ? `按业务员 + ${sourceEvent.channel} + ${sourceEvent.externalId} 去重`
    : "未提供平台外部编号，本次以系统线索编号留档";
  const followUp = leadFollowUpFromActivities(activities);
  drawer.innerHTML = `
    <div class="drawer-head">
      <div><h2>${escapeHtml(lead.company)}</h2><p>${escapeHtml(lead.country || "—")} · ${escapeHtml(lead.contact || "—")}${followUpPill(followUp)}</p></div>
      <div class="lead-drawer-head-actions">${inTrash ? "" : `<button class="${whatsAppEntryClass(lead.phone || "")}" id="leadWhatsAppButton" ${whatsAppEntryAttrs(lead.phone || "", "该线索未维护电话 / WhatsApp 号码，补齐后再联系")}>WhatsApp</button><button class="btn" id="leadDevelopmentEmailButton">写开发信</button><button class="btn primary ai-entry-button" id="leadAiResearchButton">${researchButtonIcon()}AI 背调</button>`}${badge(inTrash ? "垃圾箱" : (LEAD_STATUS_LABEL[lead.status] || lead.status), inTrash ? "red" : (LEAD_STATUS_TONE[lead.status] || ""))}<button class="btn icon-only" id="leadDrawerClose" title="关闭">×</button></div>
    </div>
    ${lead.remark ? `<p class="lead-remark">${escapeHtml(lead.remark)}</p>` : ""}
    ${inTrash ? `
      <div class="lead-delete-audit">
        <div><span>删除原因</span><b>${escapeHtml(lead.deletedReason || "未填写")}</b></div>
        <div><span>删除时间</span><b>${escapeHtml(formatLeadDate(lead.deletedAt))}</b></div>
        <div><span>操作账号</span><b>${escapeHtml(lead.deletedBy || "—")}</b></div>
        <div><span>计划清理</span><b>${escapeHtml(formatLeadDate(lead.purgeAt))}</b></div>
      </div>
      <div class="lead-drawer-actions"><button class="btn primary" id="leadRestoreButton">恢复线索</button>${lead.convertedCustomerId ? `<span class="lead-retention-note">关联客户和商机仍在使用，不能永久删除来源记录</span>` : `<button class="btn danger" id="leadPermanentButton">永久删除</button>`}</div>
    ` : `
      <div class="lead-compose">
        <select id="leadNoteType"><option value="call">电话</option><option value="wechat">微信</option><option value="whatsapp">WhatsApp</option><option value="linkedin">LinkedIn</option><option value="email">邮件</option><option value="meeting">会面</option><option value="note">备注</option></select>
        <input id="leadNoteInput" placeholder="填写本次跟进内容" />
        <input id="leadNoteNext" placeholder="下次跟进时间（可选）" />
        <button class="btn primary" id="leadNoteButton">记录跟进</button>
      </div>
      <div class="lead-drawer-actions">
        <label>阶段<select id="leadStageSelect">${LEAD_STAGES.map((stage) => `<option ${stage === lead.stage ? "selected" : ""}>${stage}</option>`).join("")}</select></label>
        <div>
          ${lead.convertedCustomerId
            ? `${badge("已转客户", "green")}${lead.convertedDealId ? badge("已建商机", "green") : ""}`
            : `<button class="btn primary" id="leadConvertButton">转为客户</button>`}
          <button class="btn danger subtle" id="leadTrashButton">移入垃圾箱</button>
          ${sourceProspect ? `<button class="btn" id="leadBackToProspectButton">返回来源候选</button>` : ""}
        </div>
      </div>
    `}
    ${sourceProspect ? renderProcurementContextPanel(procurement, sourceProspect) : ""}
    <section class="lead-detail-section"><h3>联系与需求</h3><div class="info-grid">${fields.map(([label, value]) => `<div class="info"><span>${label}</span><b>${escapeHtml(value)}</b></div>`).join("")}${worldClockField(lead)}</div></section>
    <section class="lead-detail-section lead-inquiry-section"><div class="lead-section-head"><h3>询盘内容</h3><span>保存客户发来的原始需求，和内部备注分开管理</span></div><textarea id="leadInquiryContentInput" rows="7" placeholder="粘贴客户发来的询盘、邮件或平台留言">${escapeHtml(lead.inquiryContent || "")}</textarea><div class="lead-section-actions"><button class="btn" id="leadInquiryContentSaveButton">保存询盘内容</button></div></section>
    <section class="lead-detail-section" id="leadReplySection">
      <div class="lead-section-head"><h3>客户回复</h3><span>聊天 / 邮件的回信自动记到这里</span></div>
      <div class="lead-reply-loading">正在读取回复…</div>
    </section>
    <section class="lead-detail-section">
      <h3>来源证据</h3>
      <div class="info-grid">${sourceFields.map(([label, value]) => `<div class="info"><span>${label}</span><b>${escapeHtml(value)}</b></div>`).join("")}</div>
      <div class="lead-dedupe"><span>去重依据</span><b>${escapeHtml(dedupeBasis)}</b><small>同一业务员、同一平台渠道和同一外部编号会复用原线索；不同业务员数据相互隔离。</small></div>
      ${sourceEvent?.rawPayload ? `<details class="lead-raw-payload"><summary>查看平台原始载荷</summary><pre>${escapeHtml(sourceEvent.rawPayload)}</pre></details>` : ""}
    </section>
    <section class="lead-detail-section" id="leadDevEmailSection">
      <div class="lead-section-head"><h3>开发信历史</h3><span>发出去的每一封、打开与回复</span></div>
      <div class="lead-dev-email-loading">正在读取开发信记录…</div>
    </section>
    <section class="lead-detail-section"><div class="lead-section-head"><h3>跟进记录</h3><span>${followUp.done ? `已跟进 ${followUp.count} 次 · 最近 ${escapeHtml(formatFollowUpAt(followUp.at))}` : "还没有触达记录，记一条就变成「已跟进」"}</span></div>
    <div class="timeline">
      ${activities.length ? activities.map((activity) => `<div class="timeline-item"><b>${LEAD_ACTIVITY_LABEL[activity.type] || activity.type}</b><span>${escapeHtml(activity.content)}</span><small>${new Date(activity.createdAt).toLocaleString("zh-CN")}${activity.nextFollowAt ? " · 下次：" + escapeHtml(activity.nextFollowAt) : ""}</small></div>`).join("") : `<div class="timeline-item"><span>暂无跟进记录</span></div>`}
    </div></section>`;

  qs("#leadDrawerClose", drawer)?.addEventListener("click", closeLeadDrawer);
  qs<HTMLButtonElement>("#leadWhatsAppButton", drawer)?.addEventListener("click", () => {
    void openWhatsAppForContact({ phone: lead.phone || "", displayName: lead.contact || lead.company });
  });
  qs<HTMLButtonElement>("#leadDevelopmentEmailButton", drawer)?.addEventListener("click", () => openDevelopmentEmail("lead", lead.id, lead.company, "leads", lead.phone || ""));
  qs<HTMLButtonElement>("#leadAiResearchButton", drawer)?.addEventListener("click", () => openBackgroundResearch("lead", lead.id, lead.company, "leads"));
  qs<HTMLSelectElement>("#leadStageSelect", drawer)?.addEventListener("change", (event) => {
    void changeLeadStage(lead.id, (event.target as HTMLSelectElement).value);
  });
  qs<HTMLButtonElement>("#leadConvertButton", drawer)?.addEventListener("click", () => void openLeadConversion(lead.id));
  qs<HTMLButtonElement>("#leadNoteButton", drawer)?.addEventListener("click", () => void addLeadActivity(lead.id));
  qs<HTMLButtonElement>("#leadInquiryContentSaveButton", drawer)?.addEventListener("click", () => void saveLeadInquiryContent(lead.id));
  qs<HTMLButtonElement>("#leadTrashButton", drawer)?.addEventListener("click", () => openLeadTrashModal(lead));
  qs<HTMLButtonElement>("#leadRestoreButton", drawer)?.addEventListener("click", () => void restoreLead(lead.id));
  qs<HTMLButtonElement>("#leadPermanentButton", drawer)?.addEventListener("click", () => openLeadPermanentModal(lead));
  qs<HTMLButtonElement>("#leadBackToProspectButton", drawer)?.addEventListener("click", () => {
    if (!sourceProspect) return;
    state.selectedProspectId = sourceProspect.id;
    state.prospectFilter = "all";
    const index = prospectFilteredRows().findIndex((item) => item.id === sourceProspect.id);
    state.prospectPage = index >= 0 ? Math.floor(index / PROSPECT_PAGE_SIZE) + 1 : 1;
    activateNavView("prospect-list", renderProspectList);
  });
  if (sourceProspect) {
    bindProcurementContextActions(drawer, sourceProspect, procurement);
  }
  void loadLeadDevEmailHistory(lead);
  void loadLeadReplySection(lead);
}

// ── 线索抽屉里的「客户回复」：回复监测自动入库的聊天 / 邮件回信 ──
interface LeadReplyRow {
  id: string;
  channel: "whatsapp" | "email";
  counterpart: string;
  subject: string;
  content: string;
  taskId: string;
  autoReply: boolean;
  occurredAt: string;
}

interface LeadReplyView {
  replies: LeadReplyRow[];
  monitor: { lookbackDays: number; pollSeconds: number; lastScanAt: string };
}

async function loadLeadReplySection(lead: Lead) {
  const box = qs<HTMLElement>("#leadReplySection");
  if (!box) return;
  let data: LeadReplyView | null = null;
  try {
    data = await api<LeadReplyView>(`/api/lead-replies?leadId=${encodeURIComponent(lead.id)}`);
  } catch {
    data = null;
  }
  if (!box.isConnected) return;
  if (!data) {
    box.innerHTML = `<div class="lead-section-head"><h3>客户回复</h3><span>读取失败</span></div>
      <div class="lead-reply-empty">回复监测暂时读不到（需要 MySQL 持久化档位）。客户的聊天回信仍可在「即刻沟通」里看到。</div>`;
    return;
  }
  const replies = data.replies || [];
  const head = `<div class="lead-section-head"><h3>客户回复</h3><span>${replies.length
    ? `共 ${replies.length} 条 · 最近 ${escapeHtml(new Date(replies[0].occurredAt).toLocaleString("zh-CN"))}`
    : `每 ${data.monitor?.pollSeconds || 60} 秒检查一次「即刻沟通」与收件箱`}</span></div>`;
  if (!replies.length) {
    box.innerHTML = `${head}<div class="lead-reply-empty">还没有收到回复。触达发出后，客户在 WhatsApp 或邮件里回话会自动记到这里，并取消这条线索剩余的自动触达。</div>`;
    return;
  }
  box.innerHTML = `${head}<div class="lead-reply-list">${replies.map((reply) => {
    const body = (reply.content || "").trim();
    return `<article class="lead-reply-item is-${reply.channel}">
      <header>
        <b>${reply.channel === "whatsapp" ? "聊天" : "邮件"}</b>
        <span>${escapeHtml(new Date(reply.occurredAt).toLocaleString("zh-CN"))}</span>
        ${reply.autoReply ? badge("自动回复", "gray") : ""}
        ${reply.taskId ? badge("自动触达", "blue") : ""}
      </header>
      ${reply.subject ? `<strong>${escapeHtml(reply.subject)}</strong>` : ""}
      <p>${escapeHtml(body.length > 600 ? `${body.slice(0, 600)}…` : body || "（空正文）")}</p>
      <small>${escapeHtml(reply.counterpart || "")}</small>
    </article>`;
  }).join("")}</div>`;
}

// ── 线索抽屉里的「开发信历史」：与客户详情同一口径（/api/outreach-journey）──
interface LeadDevEmailLite {
  subject: string;
  sentAt: string;
  openCount: number;
  clickCount: number;
  repliedAt: string;
  bouncedAt: string;
  dispatchStatus: string;
}
interface LeadDevEmailView {
  emails: LeadDevEmailLite[];
  stats: { outboundCount: number; replyCount: number; openCount: number; clickCount: number; bounceCount: number };
}

async function loadLeadDevEmailHistory(lead: Lead) {
  const box = qs<HTMLElement>("#leadDevEmailSection");
  if (!box) return;
  if (!lead.email) {
    box.innerHTML = `<div class="lead-section-head"><h3>开发信历史</h3><span>补齐邮箱后就能发开发信</span></div>
      <div class="lead-dev-email-empty">这条线索还没有邮箱，发出第一封后打开与回复会记在这里。</div>`;
    return;
  }
  try {
    const view = await api<LeadDevEmailView>(
      `/api/outreach-journey?entityType=lead&entityId=${encodeURIComponent(lead.id)}`
    );
    if (!box.isConnected || state.selectedLeadId !== lead.id) return;
    const stats = view.stats;
    const emails = (view.emails || []).slice().reverse();
    const hasTracked = (stats.outboundCount || 0) > 0;
    box.innerHTML = `<div class="lead-section-head"><h3>开发信历史</h3><span>发出去的每一封、打开与回复</span></div>
      ${hasTracked ? `<div class="lead-dev-email-summary">
        <span><small>已发</small><b>${stats.outboundCount} 封</b></span>
        <span class="is-open"><small>打开</small><b>${stats.openCount || 0} 次</b></span>
        <span class="is-reply"><small>回复</small><b>${stats.replyCount || 0} 条</b></span>
        <span><small>点击</small><b>${stats.clickCount || 0} 次</b></span>
        ${stats.bounceCount ? `<span class="is-bad"><small>退信</small><b>${stats.bounceCount} 封</b></span>` : ""}
      </div>` : ""}
      ${emails.length ? `<div class="lead-dev-email-list">${emails.slice(0, 6).map((email) => {
        const flags = [
          email.openCount ? badge(`打开 ${email.openCount}`, "blue") : "",
          email.clickCount ? badge(`点击 ${email.clickCount}`, "blue") : "",
          email.repliedAt ? badge("已回复", "green") : "",
          email.bouncedAt ? badge("已退信", "red") : "",
          email.dispatchStatus && email.dispatchStatus !== "sent" ? badge("结果待确认", "amber") : ""
        ].filter(Boolean).join("");
        return `<div class="lead-dev-email-row">
          <b>${escapeHtml(email.subject || "(无主题)")}</b>
          <small>${escapeHtml(formatLeadDate(email.sentAt))}</small>
          <span>${flags}</span>
        </div>`;
      }).join("")}</div>` : `<div class="lead-dev-email-empty">还没有发过开发信。点右上角「写开发信」发出第一封，打开与回复会记在这里。</div>`}`;
  } catch (error) {
    if (!box.isConnected || state.selectedLeadId !== lead.id) return;
    const message = error instanceof Error ? error.message : "开发信历史加载失败";
    box.innerHTML = `<div class="lead-section-head"><h3>开发信历史</h3></div>
      <div class="lead-dev-email-empty">${escapeHtml(message)}</div>`;
  }
}

export async function reloadLeads() {
  const [active, trash] = await Promise.all([
    api<{ leads: Lead[] }>("/api/leads"),
    api<{ leads: Lead[] }>("/api/leads?trash=true")
  ]);
  state.leads = active.leads;
  state.leadTrash = trash.leads;
  renderLeads();
  await refreshDashboardOnly();
}

// ── 线索指派（上级 → 员工） ────────────────────────────────────────────────

const LEAD_ROLE_LABEL: Record<string, string> = {
  sales: "业务员",
  manager: "主管",
  admin: "管理员",
  super_admin: "平台管理员"
};

/**
 * 当前账号能否指派线索。
 * legacy 角色走 role 判断，IAM 走能力快照——两条路后端都是同一个 `lead.assign` 权限码。
 */
export function canAssignLeads() {
  const user = state.user;
  if (!user) return false;
  if (state.iamCapabilities) return Boolean(state.iamCapabilities.permissions["lead.assign"]?.length);
  if (user.iamPermissions) return Boolean(user.iamPermissions["lead.assign"]?.length);
  return user.role === "admin" || user.role === "manager";
}

/**
 * 是否属于「上级」口径（能指派本团队任意线索）。
 * 与后端 `isSupervisorAssigner` 同口径：legacy admin/manager，或 IAM 授权范围不是 self。
 */
export function canAssignAnyTeamLead() {
  const user = state.user;
  if (!user || !canAssignLeads()) return false;
  const scopes = state.iamCapabilities?.permissions["lead.assign"] || user.iamPermissions?.["lead.assign"];
  if (scopes?.length) return scopes.some((scope) => scope !== "self");
  return user.role === "admin" || user.role === "manager";
}

interface LeadAssignMember {
  id: string;
  name: string;
  role: string;
}

interface LeadAssignmentRow {
  leadId: string;
  company: string;
  country: string;
  stage: string;
  status: string;
  ownerId: string;
  ownerName: string;
  fromOwnerName: string;
  assignedByName: string;
  assignedAt: string;
  note: string;
}

function assignmentTimeText(value: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}

/** 打开指派弹窗；leadIds 多条时走批量接口 */
export async function openLeadAssignModal(leadIds: string[], presetAssignee = "") {
  if (!canAssignLeads()) {
    toast("没有指派线索的权限", "error");
    return;
  }
  if (!leadIds.length) {
    toast("先勾选要指派的线索", "error");
    return;
  }
  let members: LeadAssignMember[] = [];
  try {
    const result = await api<{ members: LeadAssignMember[] }>("/api/leads/assignable-members");
    members = result.members;
  } catch (error) {
    toast(error instanceof Error ? error.message : "可指派员工读取失败", "error");
    return;
  }
  if (!members.length) {
    toast("团队里没有可指派的在职员工", "error");
    return;
  }
  const bulk = leadIds.length > 1;
  openModal(bulk ? `指派 ${leadIds.length} 条线索` : "指派线索", `
    <div class="form-grid">
      <div class="form-field full"><label>指派给</label><select id="leadAssignTarget">${members.map((item) => `<option value="${item.id}" ${item.id === presetAssignee ? "selected" : ""}>${escapeHtml(item.name)} · ${escapeHtml(LEAD_ROLE_LABEL[item.role] || item.role)}</option>`).join("")}<option value="${escapeHtml(state.user?.id || "")}" ${presetAssignee === state.user?.id ? "selected" : ""}>我自己 · 收回名下</option></select><small class="form-hint">接收人须为本团队在职员工；确认后线索负责人立即变更，原负责人可在跟进记录里看到指派留痕。</small></div>
      <div class="form-field full"><label>备注（可选）</label><input id="leadAssignNote" maxlength="500" placeholder="例如：德国区优先跟进 / 展会名单"></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="leadAssignConfirm">确认指派</button>`);
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  qs<HTMLButtonElement>("#leadAssignConfirm")?.addEventListener("click", async () => {
    const button = qs<HTMLButtonElement>("#leadAssignConfirm");
    if (button?.disabled) return;
    const toOwnerId = qs<HTMLSelectElement>("#leadAssignTarget")?.value || "";
    const note = qs<HTMLInputElement>("#leadAssignNote")?.value.trim() || "";
    if (!toOwnerId) {
      toast("请选择接收人", "error");
      return;
    }
    if (button) {
      button.disabled = true;
      button.textContent = "指派中…";
    }
    try {
      if (bulk) {
        const result = await api<{ assigned: string[]; skipped: Array<{ leadId: string; reason: string }> }>("/api/leads/bulk-assign", {
          method: "POST",
          body: JSON.stringify({ ids: leadIds, toOwnerId, note })
        });
        toast(
          result.skipped.length
            ? `已指派 ${result.assigned.length} 条，${result.skipped.length} 条未处理：${result.skipped[0].reason}`
            : `已指派 ${result.assigned.length} 条线索`,
          result.skipped.length ? "warn" : "ok"
        );
      } else {
        const result = await api<{ message: string }>(`/api/leads/${encodeURIComponent(leadIds[0])}/assign`, {
          method: "POST",
          body: JSON.stringify({ toOwnerId, note })
        });
        toast(result.message);
      }
      closeModal();
      state.selectedLeadIds = [];
      await reloadLeads();
    } catch (error) {
      toast(error instanceof Error ? error.message : "指派失败", "error");
      if (button) {
        button.disabled = false;
        button.textContent = "确认指派";
      }
    }
  });
}

/** 指派一览：当前账号有权看到的指派记录，支持逐条改派 */
export async function openLeadAssignmentsModal() {
  if (!canAssignLeads()) {
    toast("没有查看线索指派的权限", "error");
    return;
  }
  let rows: LeadAssignmentRow[] = [];
  try {
    const result = await api<{ assignments: LeadAssignmentRow[] }>("/api/leads/assignments");
    rows = result.assignments;
  } catch (error) {
    toast(error instanceof Error ? error.message : "指派记录读取失败", "error");
    return;
  }
  openModal("线索指派一览", `
    <div class="lead-assignment-summary">共 ${rows.length} 条指派记录 · 改派会保留历史留痕</div>
    <div class="table-wrap lead-assignment-table-wrap">
      <table style="min-width:0">
        <thead><tr><th>线索</th><th>原负责人</th><th>现负责人</th><th>指派人</th><th>指派时间</th><th>备注</th><th>操作</th></tr></thead>
        <tbody>${rows.length ? rows.map((row) => `<tr>
          <td><button class="lead-name" data-open-assigned-lead="${escapeHtml(row.leadId)}">${escapeHtml(row.company)}</button><small>${escapeHtml(row.country || "国家待补充")} · ${escapeHtml(row.stage || "阶段待定")}</small></td>
          <td>${escapeHtml(row.fromOwnerName || "未分配")}</td>
          <td><b>${escapeHtml(row.ownerName)}</b></td>
          <td>${escapeHtml(row.assignedByName || "—")}</td>
          <td>${escapeHtml(assignmentTimeText(row.assignedAt))}</td>
          <td>${escapeHtml(row.note || "—")}</td>
          <td><button class="btn tiny" type="button" data-reassign-lead="${escapeHtml(row.leadId)}" data-reassign-owner="${escapeHtml(row.ownerId)}">改派</button></td>
        </tr>`).join("") : `<tr><td colspan="7" class="empty-cell">还没有指派记录。在线索列表里勾选线索后点「指派」即可。</td></tr>`}</tbody>
      </table>
    </div>
  `, `<button class="btn" data-modal-close>关闭</button>`);
  qs("#appModal .modal")?.classList.add("lead-assignment-modal");
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  qsa<HTMLButtonElement>("[data-reassign-lead]").forEach((button) => button.addEventListener("click", () => {
    void openLeadAssignModal([button.dataset.reassignLead || ""], button.dataset.reassignOwner || "");
  }));
  qsa<HTMLButtonElement>("[data-open-assigned-lead]").forEach((button) => button.addEventListener("click", () => {
    closeModal();
    void openLead(button.dataset.openAssignedLead || "");
  }));
}

function openLeadTrashModal(lead: Lead) {
  openModal("移入垃圾箱", `
    <p class="modal-note">线索将退出日常跟进列表，并保留 30 天来源与删除审计。${lead.convertedCustomerId ? "已生成的客户和商机不会被删除，仍可在对应模块继续使用。" : "需要时可从垃圾箱恢复。"}</p>
    <div class="form-field full"><label>删除原因</label><textarea id="leadDeleteReason" rows="3" placeholder="例如：联系方式无效、非目标市场、重复询盘"></textarea></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn danger" id="confirmLeadTrashButton">确认移入</button>`);
  qs<HTMLButtonElement>("#confirmLeadTrashButton")?.addEventListener("click", () => void trashLead(lead.id));
}

async function trashLead(id: string) {
  const reason = qs<HTMLTextAreaElement>("#leadDeleteReason")?.value.trim() || "";
  if (!reason) { toast("请填写删除原因", "error"); return; }
  try {
    await api(`/api/leads/${id}`, { method: "DELETE", body: JSON.stringify({ reason }) });
    closeModal();
    closeLeadDrawer();
    state.selectedLeadId = null;
    await reloadLeads();
    toast("线索已移入垃圾箱");
  } catch (error) {
    toast(error instanceof Error ? error.message : "移入垃圾箱失败", "error");
  }
}

async function restoreLead(id: string) {
  try {
    await api(`/api/leads/${id}/restore`, { method: "POST" });
    closeLeadDrawer();
    state.selectedLeadId = null;
    await reloadLeads();
    toast("线索已恢复到处理中");
  } catch (error) {
    toast(error instanceof Error ? error.message : "恢复失败", "error");
  }
}

function openLeadPermanentModal(lead: Lead) {
  openModal("永久删除线索", `
    <div class="delete-warning"><b>${escapeHtml(lead.company)}</b><span>此操作会同时删除来源事件和全部跟进记录，且无法恢复。</span></div>
    <div class="form-field full"><label>输入“永久删除”进行二次确认</label><input id="leadPermanentConfirmInput" autocomplete="off"></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn danger" id="confirmLeadPermanentButton">永久删除</button>`);
  qs<HTMLButtonElement>("#confirmLeadPermanentButton")?.addEventListener("click", () => void permanentlyDeleteLead(lead.id));
}

async function permanentlyDeleteLead(id: string) {
  if (qs<HTMLInputElement>("#leadPermanentConfirmInput")?.value.trim() !== "永久删除") {
    toast("请输入“永久删除”完成二次确认", "error");
    return;
  }
  try {
    await api(`/api/leads/${id}/permanent`, { method: "DELETE" });
    closeModal();
    closeLeadDrawer();
    state.selectedLeadId = null;
    await reloadLeads();
    toast("线索及来源记录已永久删除");
  } catch (error) {
    toast(error instanceof Error ? error.message : "永久删除失败", "error");
  }
}

async function changeLeadStage(id: string, stage: string) {
  try {
    await api(`/api/leads/${id}`, { method: "PATCH", body: JSON.stringify({ stage }) });
    await reloadLeads();
    await openLead(id);
    toast("阶段已更新");
  } catch (error) {
    toast(error instanceof Error ? error.message : "更新失败", "error");
  }
}

async function addLeadActivity(id: string) {
  const type = qs<HTMLSelectElement>("#leadNoteType")?.value || "note";
  const content = qs<HTMLInputElement>("#leadNoteInput")?.value.trim() || "";
  const nextFollowAt = qs<HTMLInputElement>("#leadNoteNext")?.value.trim() || "";
  if (!content) { toast("请填写跟进内容", "error"); return; }
  try {
    await api(`/api/leads/${id}/activities`, { method: "POST", body: JSON.stringify({ type, content, nextFollowAt }) });
    await reloadLeads();
    await openLead(id);
    toast("跟进已记录");
  } catch (error) {
    toast(error instanceof Error ? error.message : "记录失败", "error");
  }
}

async function saveLeadInquiryContent(id: string) {
  const content = qs<HTMLTextAreaElement>("#leadInquiryContentInput")?.value || "";
  try {
    await api(`/api/leads/${id}`, { method: "PATCH", body: JSON.stringify({ inquiryContent: content }) });
    await reloadLeads();
    await openLead(id);
    toast("询盘内容已保存");
  } catch (error) {
    toast(error instanceof Error ? error.message : "询盘内容保存失败", "error");
  }
}

function renderLeadConversionDealFields(visible: boolean) {
  const fields = qs<HTMLElement>("#leadConversionDealFields");
  if (fields) fields.classList.toggle("is-hidden", !visible);
}

export async function openLeadConversion(
  id: string,
  recommendation?: DealRecommendation
) {
  try {
    const preview = await api<{ lead: Lead; customerMatches: LeadConversionMatch[] }>(`/api/leads/${id}/conversion-preview`);
    const { lead, customerMatches } = preview;
    const conversionRequestId = prospectRequestId("prospect-customer");
    const suggestedQuantity = Number(recommendation?.suggestedQuantity || 0);
    const suggestedUnitPrice = Number(recommendation?.suggestedUnitPrice || 0);
    const suggestedAmount = Number(
      recommendation?.suggestedAmount
      || suggestedQuantity * suggestedUnitPrice
      || lead.estimatedAmount
      || 0
    );
    const matchRows = customerMatches.map((match, index) => `
      <label class="conversion-customer-option">
        <input type="radio" name="leadCustomerMode" value="existing:${escapeHtml(match.customer.id)}" ${index === 0 ? "checked" : ""}>
        <span><b>${escapeHtml(match.customer.company)}</b><small>${escapeHtml(match.customer.country)} · ${escapeHtml(match.customer.contact)} · ${match.activeDealCount} 个活跃商机</small><em>${escapeHtml(match.reasons.join("、"))} · 匹配 ${match.score} 分</em></span>
      </label>
    `).join("");
    openModal("转为客户", `
      <input id="leadConversionRequestId" type="hidden" value="${escapeHtml(conversionRequestId)}">
      <input id="leadConversionRecommendationId" type="hidden" value="${escapeHtml(recommendation?.id || "")}">
      <input id="leadConversionDealQuantity" type="hidden" value="${suggestedQuantity}">
      <input id="leadConversionDealUnitPrice" type="hidden" value="${suggestedUnitPrice}">
      <input id="leadConversionDealCurrency" type="hidden" value="${escapeHtml(recommendation?.currency || "USD")}">
      <input id="leadConversionDealNextActionAt" type="hidden" value="${escapeHtml(recommendation?.nextActionAt || defaultFutureDate(2))}">
      <input id="leadConversionDealExpectedCloseAt" type="hidden" value="${escapeHtml(recommendation?.expectedCloseAt || defaultFutureDate(21))}">
      <div class="conversion-lead-summary">
        <b>${escapeHtml(lead.company)}</b>
        <span>${escapeHtml(lead.contact || "联系人待补充")} · ${escapeHtml(lead.country || "国家待补充")} · ${escapeHtml(lead.sourceChannel || lead.source || "来源待确认")}</span>
        ${recommendation ? `<em>已带入采购信号建议，商机仍由你自主决定是否创建。</em>` : ""}
      </div>
      <div class="form-field full">
        <label>客户归属</label>
        <div class="conversion-customer-list" id="leadConversionCustomerList">
          ${matchRows || `<div class="conversion-no-match">未发现明显重复客户，可新建客户。</div>`}
          <label class="conversion-customer-option">
            <input type="radio" name="leadCustomerMode" value="create" ${customerMatches.length ? "" : "checked"}>
            <span><b>新建客户</b><small>以当前线索资料建立一条客户档案</small></span>
          </label>
        </div>
      </div>
      <label class="conversion-deal-toggle"><input id="leadCreateDealInput" type="checkbox" ${recommendation ? "checked" : ""}>同时创建商机</label>
      <div class="form-grid ${recommendation ? "" : "is-hidden"}" id="leadConversionDealFields">
        <div class="form-field full"><label>商机标题</label><input id="leadDealTitleInput" value="${escapeHtml(recommendation?.suggestedTitle || `${lead.company} 采购需求`)}"></div>
        <div class="form-field"><label>产品/需求</label><input id="leadDealProductInput" value="${escapeHtml(recommendation?.suggestedProduct || "")}" placeholder="请输入产品、数量或规格需求"></div>
        <div class="form-field"><label>预计金额</label><input id="leadDealAmountInput" type="number" min="0" value="${suggestedAmount}"></div>
        <div class="form-field full"><label>下一步动作</label><input id="leadDealNextActionInput" value="${escapeHtml(recommendation?.nextAction || lead.nextFollowAt || "确认产品、数量与报价要求")}"></div>
      </div>
    `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="confirmLeadConversionButton" data-lead-id="${escapeHtml(id)}">确认转为客户</button>`);
    qs<HTMLInputElement>("#leadCreateDealInput")?.addEventListener("change", (event) => {
      renderLeadConversionDealFields((event.currentTarget as HTMLInputElement).checked);
    });
    qs<HTMLButtonElement>("#confirmLeadConversionButton")?.addEventListener("click", () => void confirmLeadConversion(id));
  } catch (error) {
    toast(error instanceof Error ? error.message : "加载入库信息失败", "error");
  }
}

async function confirmLeadConversion(id: string) {
  const selected = qs<HTMLInputElement>('input[name="leadCustomerMode"]:checked')?.value || "create";
  const createDeal = Boolean(qs<HTMLInputElement>("#leadCreateDealInput")?.checked);
  const button = qs<HTMLButtonElement>("#confirmLeadConversionButton");
  const customerMode = selected.startsWith("existing:") ? "existing" : "create";
  const sourceProspect = state.websiteOpportunities.find((item) =>
    item.leadId === id && Boolean(item.tenantProspectId)
  );
  const recommendationId = qs<HTMLInputElement>("#leadConversionRecommendationId")?.value.trim() || "";
  const dealTitle = qs<HTMLInputElement>("#leadDealTitleInput")?.value.trim() || "";
  const dealProduct = qs<HTMLInputElement>("#leadDealProductInput")?.value.trim() || "";
  const dealAmount = Number(qs<HTMLInputElement>("#leadDealAmountInput")?.value || 0);
  const dealNextAction = qs<HTMLInputElement>("#leadDealNextActionInput")?.value.trim() || "";
  const payload = {
    customerMode,
    customerId: customerMode === "existing" ? selected.slice("existing:".length) : "",
    createDeal,
    deal: createDeal ? {
      title: dealTitle,
      product: dealProduct,
      amount: dealAmount,
      nextAction: dealNextAction
    } : undefined
  };
  if (createDeal && (!dealTitle || !dealProduct || !dealNextAction)) {
    toast("请补齐商机标题、产品需求和下一步动作", "error");
    return;
  }
  try {
    if (button) {
      button.disabled = true;
      button.textContent = "入库中";
    }
    let result: { customer: Customer; deal?: Deal };
    if (sourceProspect?.tenantProspectId) {
      const conversionRequestId = qs<HTMLInputElement>("#leadConversionRequestId")?.value.trim()
        || prospectRequestId("prospect-customer");
      const conversion = await api<{ customer: Customer }>(
        `/api/prospects/${encodeURIComponent(sourceProspect.tenantProspectId)}/convert-to-customer`,
        {
          method: "POST",
          headers: { "Idempotency-Key": conversionRequestId },
          body: JSON.stringify({
            operationCode: "convert_prospect_to_customer_v1",
            leadId: id,
            mode: customerMode === "existing" ? "link_existing" : "create_new",
            existingCustomerId: customerMode === "existing"
              ? selected.slice("existing:".length)
              : undefined,
            company: customerMode === "create" ? previewLeadValue(id, "company") : undefined,
            contact: customerMode === "create" ? previewLeadValue(id, "contact") : undefined,
            country: customerMode === "create" ? previewLeadValue(id, "country") : undefined,
            nextReminder: customerMode === "create"
              ? previewLeadValue(id, "nextFollowAt")
              : undefined
          })
        }
      );
      sourceProspect.customerId = conversion.customer.id;
      result = { customer: conversion.customer };
      if (createDeal) {
        const suggestedQuantity = Number(qs<HTMLInputElement>("#leadConversionDealQuantity")?.value || 0);
        const suggestedUnitPrice = Number(qs<HTMLInputElement>("#leadConversionDealUnitPrice")?.value || 0);
        const quantity = suggestedQuantity > 0 ? suggestedQuantity : dealAmount > 0 ? 1 : 0;
        const unitPrice = suggestedUnitPrice > 0 ? suggestedUnitPrice : quantity > 0 ? dealAmount / quantity : 0;
        const dealResult = await api<{ deal: Deal }>("/api/deals", {
          method: "POST",
          body: JSON.stringify({
            customerId: conversion.customer.id,
            title: dealTitle,
            product: dealProduct,
            quantity,
            unitPrice,
            amount: dealAmount,
            currency: qs<HTMLInputElement>("#leadConversionDealCurrency")?.value || "USD",
            nextAction: dealNextAction,
            nextActionAt: qs<HTMLInputElement>("#leadConversionDealNextActionAt")?.value || defaultFutureDate(2),
            expectedCloseAt: qs<HTMLInputElement>("#leadConversionDealExpectedCloseAt")?.value || defaultFutureDate(21),
            recommendationId
          })
        });
        result.deal = dealResult.deal;
      }
    } else {
      result = await api<{ customer: Customer; deal?: Deal }>(`/api/leads/${id}/convert`, {
        method: "POST",
        body: JSON.stringify(payload)
      });
    }
    const [leads, customers, deals] = await Promise.all([
      api<{ leads: Lead[] }>("/api/leads"),
      api<{ customers: Customer[] }>("/api/customers"),
      api<{ deals: Deal[] }>("/api/deals")
    ]);
    state.leads = leads.leads;
    state.customers = customers.customers;
    state.deals = deals.deals;
    renderLeads();
    renderCustomers(state.customers);
    renderPipeline(state.deals);
    closeModal();
    await openLead(id);
    void refreshDashboardOnly();
    toast(result.deal ? `已入客户并创建商机：${result.customer.company}` : `已入客户：${result.customer.company}`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "入库失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "确认转为客户";
    }
  }
}

function previewLeadValue(
  id: string,
  field: "company" | "contact" | "country" | "nextFollowAt"
) {
  const lead = state.leads.find((item) => item.id === id)
    || state.leadTrash.find((item) => item.id === id);
  return lead?.[field] || "";
}

export async function createLead(form: HTMLFormElement) {
  const data = new FormData(form);
  const company = String(data.get("company") || "").trim();
  if (!company) { toast("请填写客户/公司名", "error"); return; }
  const payload = {
    company,
    contact: String(data.get("contact") || ""),
    country: String(data.get("country") || ""),
    email: String(data.get("email") || ""),
    phone: String(data.get("phone") || ""),
    wechat: String(data.get("wechat") || ""),
    source: String(data.get("source") || "手动录入"),
    sourceType: String(data.get("sourceType") || "outbound"),
    sourceChannel: String(data.get("sourceChannel") || "manual"),
    sourceCampaign: String(data.get("sourceCampaign") || ""),
    externalId: String(data.get("externalId") || ""),
    sourceUrl: String(data.get("sourceUrl") || ""),
    intent: String(data.get("intent") || "中"),
    estimatedAmount: Number(data.get("estimatedAmount") || 0),
    nextFollowAt: String(data.get("nextFollowAt") || ""),
    remark: String(data.get("remark") || ""),
    inquiryContent: String(data.get("inquiryContent") || "")
  };
  try {
    await api<{ lead: Lead }>("/api/leads", { method: "POST", body: JSON.stringify(payload) });
    form.reset();
    qs<HTMLElement>("#leadCreateForm")?.classList.add("is-hidden");
    state.selectedLeadId = null;
    closeLeadDrawer();
    await reloadLeads();
    toast("线索已创建");
  } catch (error) {
    toast(error instanceof Error ? error.message : "创建失败", "error");
  }
}

export function customerGradeValue(customer: Customer) {
  if (customer.grade && ["A", "B", "C", "D"].includes(customer.grade)) return customer.grade;
  if (customer.health >= 85) return "A";
  if (customer.health >= 70) return "B";
  if (customer.health >= 55) return "C";
  return "D";
}

export function customerDocumentName(customer: Customer) {
  return customer.companyFullName?.trim() || customer.billingName?.trim() || customer.company;
}

export function customerGradeLabel(grade: string) {
  return ({ A: "核心", B: "重点", C: "常规", D: "低优先" } as Record<string, string>)[grade] || "常规";
}

export function customerGradeHtml(customer: Customer) {
  const grade = customerGradeValue(customer);
  return `<span class="customer-grade customer-grade-${grade.toLowerCase()}"><b>${grade}</b><small>${customerGradeLabel(grade)}</small></span>`;
}

export function filteredCustomers(customers: Customer[]) {
  const query = state.customerSearch.trim().toLowerCase();
  return customers.filter((customer) => {
    const matchesQuery = !query || [customer.company, customer.companyFullName, customer.contact, customer.whatsapp, customer.country, customer.ownerName, customer.source, customer.id].some((value) => (value || "").toLowerCase().includes(query));
    const matchesOutcome = state.customerOutcomeFilter === "won" ? customer.hasWonDeal === true : customer.hasWonDeal !== true;
    const matchesQueue = state.customerQueueFilter === "all"
      || (state.customerQueueFilter === "overdue" && customer.nextReminder.includes("逾期"))
      || (state.customerQueueFilter === "no-activity" && !customer.lastActivityAt)
      || (state.customerQueueFilter === "no-deal" && !customer.activeDealCount);
    return matchesQuery && matchesOutcome && matchesQueue;
  });
}
