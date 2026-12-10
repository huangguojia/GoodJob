/**
 * 线索工作台 · 任务详情（日志、候选、清理报告）
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { activateNavView, leadFinderCleaningFilter, leadFinderJobs, loadProspectRuns, renderProspectList, shortlistLeadFinderRows, state } from "../../prototype-api";
import { type LeadFinderJob, type LeadTaskStreamLog, type ProspectAcceptanceApi, type ProspectDeepMiningApi, type ProspectPendingCandidatePreview, type ProspectRunCleaningReport, type ProspectRunDetailApiResponse, type ProspectRunEventApiRecord, type ProspectSuperSearchMissionApi, type ResearchEngineSource, type WebsiteOpportunity } from "../models";
import { formatTime, ownerName } from "../dashboard";
import { currentLeadFinderResults, fillProspectResearchSourceSelect, isLeadFinderJobTerminal, latestWebsiteProbe, leadFinderDuplicateState, leadFinderJobStatusText, leadFinderScore, leadFinderSourceWaitText, loadProspectResearchHistory, normalizeWebsiteLink, openProspectLead, primaryLeadFinderLiveJob, prospectResearchRunning, prospectStatusMeta, renderExtractedContactsPanel, renderProspectLookupDiagnosis, renderWebsiteDiscoveryPanel, renderWebsiteProbePanel, researchRunningBadgeHtml, runProspectBackgroundResearch, startContactEnrichment, startWebsiteProbe, websiteContactDisplay, websiteContactPersonDisplay, websiteDomain } from "../prospecting";
import { badge, escapeHtml, leadFinderDisplayText, qs, qsa } from "../shared";
import { cliWaitPanelHtml, effectiveResearchSource, startCliWaitTicker } from "../ai-engine-settings";
import { api, toast } from "../ui";
import { canSelectLeadFinderItem, openLeadSourceCenter, renderLeadFinder, syncLeadRowFields } from "../lead-sources";
import { leadTaskLiveEventLog, startLeadTaskEventStream } from "./stream";
import { prospectRunStatusLabel, refreshLeadFinderOpportunities, superSearchThemeLabel } from "./jobs";
import { closeLeadFinderVerificationDrawer, openLeadCandidateResearch, renderLeadSearchReportPanel, renderProspectScorecard, saveLeadFinderVerification, verificationCheckMeta, verificationLevelTone } from "./verify";
import { loadProspectFeedback, renderProspectFeedback } from "./feedback";

export let activeLeadFinderJobId: string | null = null;

let leadTaskDetailClockTimer = 0;

function leadFinderCleaningOutcomeLabel(outcome: ProspectRunCleaningReport["records"][number]["outcome"]) {
  if (outcome === "merged") return "已归并";
  if (outcome === "suppressed") return "规则排除";
  if (outcome === "rejected") return "数据无效";
  if (outcome === "accepted") return "已入池";
  return "待处理";
}

export function leadFinderRemovedTotal(report?: ProspectRunCleaningReport | null) {
  const data = report?.summary;
  if (!data) return 0;
  return data.providerInvalidCount
    + data.providerDuplicateCount
    + data.rejectedCount
    + data.suppressedCount
    + data.mergedCount;
}

export function leadFinderRemovalSummary(report?: ProspectRunCleaningReport | null) {
  const data = report?.summary;
  if (!data) return "";
  return [
    data.providerInvalidCount ? `字段无效 ${data.providerInvalidCount} 条` : "",
    data.providerDuplicateCount ? `来源内重复 ${data.providerDuplicateCount} 条` : "",
    data.rejectedCount ? `数据无效 ${data.rejectedCount} 条` : "",
    data.suppressedCount ? `历史或规则排除 ${data.suppressedCount} 条` : "",
    data.mergedCount ? `身份归并 ${data.mergedCount} 条` : ""
  ].filter(Boolean).join("；");
}

export function renderLeadFinderCleaningLedger() {
  const job = primaryLeadFinderLiveJob();
  const report = job?.cleaningReport;
  const rows = qs<HTMLElement>("#leadFinderCleaningRows");
  const summary = qs<HTMLElement>("#leadFinderCleaningSummary");
  const scope = qs<HTMLElement>("#leadFinderCleaningScope");
  const count = qs<HTMLElement>("#leadFinderCleaningCount");
  if (!rows || !summary || !scope || !count) return;
  const removedRecords = (report?.records || []).filter((record) => ["merged", "suppressed", "rejected"].includes(record.outcome));
  const filtered = leadFinderCleaningFilter === "all"
    ? removedRecords
    : removedRecords.filter((record) => record.outcome === leadFinderCleaningFilter);
  const removedTotal = leadFinderRemovedTotal(report);
  count.textContent = String(removedTotal);
  scope.textContent = job ? `${isLeadFinderJobTerminal(job) ? "最近任务" : (job.superSearchMissionId ? "当前超级搜索轮次" : "当前任务")} · ${removedTotal} 条已分流` : "等待任务数据";
  qsa<HTMLButtonElement>("[data-lead-cleaning-filter]").forEach((button) => {
    const active = button.dataset.leadCleaningFilter === leadFinderCleaningFilter;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const data = report?.summary;
  summary.innerHTML = data ? `
    <div><span>原始命中</span><b>${data.providerRawCount}</b></div>
    <div><span>解析无效</span><b>${data.providerInvalidCount}</b></div>
    <div><span>来源内重复</span><b>${data.providerDuplicateCount}</b></div>
    <div><span>已归并</span><b>${data.mergedCount}</b></div>
    <div><span>规则排除</span><b>${data.suppressedCount}</b></div>
    <div><span>数据无效</span><b>${data.rejectedCount}</b></div>
  ` : `<div class="empty-cell">等待清洗统计</div>`;
  const sourceAggregates = (report?.sources || []).flatMap((source) => [
    ...(source.invalidCount > 0 ? [{
      providerCode: source.providerCode,
      count: source.invalidCount,
      title: "来源字段不完整",
      reason: "来源记录缺少企业名称、国家或可识别的主体信息，未进入候选清洗管线。",
      code: "PROVIDER_INVALID_RECORD",
      tone: "rejected"
    }] : []),
    ...(source.duplicateCount > 0 ? [{
      providerCode: source.providerCode,
      count: source.duplicateCount,
      title: "来源内重复",
      reason: "同一数据源本批返回了重复主体，系统按来源记录标识或企业身份去重，仅保留一条继续处理。",
      code: "PROVIDER_DUPLICATE_RECORD",
      tone: "merged"
    }] : [])
  ]);
  const visibleAggregates = leadFinderCleaningFilter === "all" ? sourceAggregates : [];
  const aggregateHtml = visibleAggregates.map((record) => {
    const provider = state.leadProviders.find((item) => item.id === record.providerCode);
    return `
      <article class="lead-cleaning-row is-source-summary">
        <div class="lead-cleaning-source"><b>${escapeHtml(provider?.name || record.providerCode || "未知来源")}</b><span>${escapeHtml(record.providerCode || "未标记来源")}</span></div>
        <div class="lead-cleaning-record"><b>${escapeHtml(record.title)}</b><span>来源预处理阶段按数量汇总</span></div>
        <span class="lead-cleaning-outcome is-${record.tone}">${escapeHtml(record.title)} × ${record.count}</span>
        <div class="lead-cleaning-reason"><b>${escapeHtml(record.reason)}</b><span>${record.code} · 此阶段未保存无效或重复记录的公司名称</span></div>
      </article>`;
  }).join("");
  const detailHtml = filtered.map((record) => {
    const provider = state.leadProviders.find((item) => item.id === record.providerCode);
    const recordTitle = record.sourceCompany || record.candidateName || "未识别企业";
    const sourceFacts = [record.sourceCountry, record.sourceDomain].filter(Boolean).join(" / ") || "未提供国家或官网域名";
    const sourceRecordId = record.sourceRecordId || record.hitId;
    return `
      <article class="lead-cleaning-row">
        <div class="lead-cleaning-source"><b>${escapeHtml(provider?.name || record.providerCode || "未知来源")}</b><span>${escapeHtml(record.providerCode || "未标记来源")}</span></div>
        <div class="lead-cleaning-record"><b>${escapeHtml(recordTitle)}</b><span title="${escapeHtml(sourceFacts)}">${escapeHtml(sourceFacts)}</span><span title="${escapeHtml(sourceRecordId)}">来源记录 ${escapeHtml(sourceRecordId)}</span></div>
        <span class="lead-cleaning-outcome is-${escapeHtml(record.outcome)}">${escapeHtml(leadFinderCleaningOutcomeLabel(record.outcome))}</span>
        <div class="lead-cleaning-reason"><b>${escapeHtml(record.reason || "未提供清洗原因")}</b><span>${escapeHtml(record.reasonCode || "未标记原因码")}</span>${record.candidateId ? `<button class="lead-cleaning-candidate" type="button" data-lead-cleaning-candidate="${escapeHtml(record.candidateId)}">查看关联候选 ${escapeHtml(record.candidateName || "")}</button>` : ""}</div>
        <time class="lead-cleaning-time" datetime="${escapeHtml(record.processedAt)}">${escapeHtml(leadTaskDetailDateTime(record.processedAt))}</time>
      </article>`;
  }).join("");
  rows.innerHTML = aggregateHtml || detailHtml
    ? `${aggregateHtml}${detailHtml}`
    : `<div class="empty-cell">${job ? "当前筛选下暂无清洗去除记录" : "暂无任务清洗记录"}</div>`;
  qsa<HTMLButtonElement>("[data-lead-cleaning-candidate]", rows).forEach((button) => {
    button.addEventListener("click", () => {
      const candidateId = button.dataset.leadCleaningCandidate || "";
      if (!state.websiteOpportunities.some((item) => item.id === candidateId)) return;
      state.selectedProspectId = candidateId;
      activateNavView("prospect-list", renderProspectList);
    });
  });
}

function leadTaskDetailStatusClass(job: LeadFinderJob) {
  if (job.status === "done") return "is-done";
  if (["partial", "paused", "cancelled", "needs_input"].includes(job.status)) return "is-warning";
  if (job.status === "failed") return "is-failed";
  return "is-running";
}

export function leadTaskJobIsLive(job?: LeadFinderJob | null) {
  return job?.status === "running";
}

function leadTaskDetailEventText(event: ProspectRunEventApiRecord) {
  const copy: Record<ProspectRunEventApiRecord["eventType"], [string, string]> = {
    created: ["任务创建完成", "搜索策略与来源计划已冻结，等待执行器接管"],
    started: ["后台执行已启动", "多个数据源开始并行搜索目标企业"],
    pause_requested: ["已提交暂停请求", event.reason || "将在安全检查点暂停任务"],
    paused: ["任务已暂停", event.reason || "已有结果和执行位置均已保留"],
    resumed: ["任务已恢复", event.reason || "从上次安全检查点继续执行"],
    cancel_requested: ["已提交取消请求", event.reason || "正在停止未完成的数据源"],
    cancelled: ["任务已取消", event.reason || "已保留取消前的有效结果"],
    completed: ["任务执行完成", event.reason || "来源结果已进入清洗与候选归并流程"],
    failed: ["任务执行失败", event.reason || "请检查数据源连接或任务配置"]
  };
  return copy[event.eventType];
}

export function leadTaskDetailTime(value?: string) {
  if (!value) return "--:--:--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function leadTaskDetailDateTime(value?: string) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--";
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function leadTaskDetailLogs(job: LeadFinderJob): LeadTaskStreamLog[] {
  if (job.backendRunId) {
    if (job.liveEvents?.length) {
      return job.liveEvents.map(leadTaskLiveEventLog);
    }
    return (job.runEvents || []).map((event) => {
      const [title, detail] = leadTaskDetailEventText(event);
      return {
        key: event.id,
        at: event.createdAt,
        source: "任务",
        title,
        detail,
        result: prospectRunStatusLabel(event.toStatus),
        tone: event.eventType === "failed"
          ? "is-failed"
          : ["pause_requested", "paused", "cancel_requested", "cancelled"].includes(event.eventType)
            ? "is-review"
            : ""
      };
    });
  }
  const logs: LeadTaskStreamLog[] = [{
    key: `${job.id}:strategy`,
    at: job.createdAt,
    source: "策略",
    title: "客户画像与检索条件已解析",
    detail: "产品、市场、行业和排除条件已载入本次任务",
    result: "已就绪",
    tone: ""
  }];
  (job.superSearchRounds || []).forEach((round) => {
    const query = round.queryPlanSnapshot;
    const scope = [
      query?.countries.join("、") || "全球",
      query?.languages.join("、") || "自动语言",
      query?.customerTypes.join("、") || "不限买家类型"
    ].join(" · ");
    logs.push({
      key: `${job.id}:plan:${round.roundNo}:${round.queryPlanFingerprint || "legacy"}`,
      at: round.createdAt,
      source: "规划器",
      title: `第 ${round.roundNo} 轮 · ${superSearchThemeLabel(round.queryTheme)}`,
      detail: `${scope}；${round.coverageGaps?.join("；") || "建立覆盖基线"}`,
      result: round.completedAt
        ? `原始 ${round.rawCount} / 候选 ${round.candidateCount}`
        : `${round.queryCells?.length || job.channelCount} 单元执行中`,
      tone: round.candidateCount ? "is-gain" : round.completedAt ? "is-review" : "is-live"
    });
  });
  const currentSuperRound = (job.superSearchRounds || []).find((round) =>
    round.roundNo === job.superSearchRound
  );
  const currentSuperRoundCreatedAt = currentSuperRound?.createdAt || job.createdAt;
  (currentSuperRound?.queryCells || []).forEach((cell) => {
    const sourceName = state.leadProviders.find((item) => item.id === cell.providerId)?.name || cell.providerId;
    const failed = cell.status === "failed";
    const settled = cell.status !== "planned";
    logs.push({
      key: `${job.id}:cell:${cell.fingerprint}:${cell.status}`,
      at: cell.completedAt || currentSuperRoundCreatedAt,
      source: sourceName,
      title: failed
        ? "查询单元执行失败"
        : cell.status === "succeeded_empty"
          ? "查询单元完成，无返回"
          : settled
            ? "查询单元已完成"
            : "查询单元正在执行",
      detail: failed
        ? `${cell.errorCode || "PROVIDER_EXECUTION_FAILED"} · ${cell.errorMessage || "查看来源失败报文"}`
        : `${cell.market} · ${cell.language} · 原始 ${cell.rawCount || 0} · 无效 ${cell.invalidCount || 0} · 重复 ${cell.duplicateCount || 0}`,
      result: failed ? "失败" : settled ? `${cell.candidateCount || 0} 候选` : "执行中",
      tone: failed ? "is-failed" : cell.candidateCount ? "is-gain" : settled ? "is-review" : "is-live"
    });
  });
  (job.processPhases || []).forEach((phase, index) => {
    logs.push({
      key: `${job.id}:phase:${phase.id}:${phase.status}:${phase.result}`,
      at: job.runEvents?.[Math.min(index, Math.max(0, job.runEvents.length - 1))]?.createdAt || job.createdAt,
      source: "流程",
      title: phase.name,
      detail: phase.result,
      result: phase.status === "succeeded" ? "完成" : phase.status === "partial" ? "有产出" : phase.status === "failed" ? "失败" : phase.status === "blocked" ? "受阻" : phase.status === "running" ? "进行中" : "等待",
      tone: phase.status === "failed" || phase.status === "blocked" ? "is-failed" : phase.status === "succeeded" ? "is-gain" : phase.status === "partial" ? "is-review" : ""
    });
  });
  (job.runEvents || []).forEach((event) => {
    const [title, detail] = leadTaskDetailEventText(event);
    logs.push({
      key: event.id,
      at: event.createdAt,
      source: "任务",
      title,
      detail,
      result: prospectRunStatusLabel(event.toStatus),
      tone: event.eventType === "failed" ? "is-failed" : event.eventType === "completed" ? "is-gain" : ["pause_requested", "paused", "cancel_requested", "cancelled"].includes(event.eventType) ? "is-review" : ""
    });
  });
  (job.sourceStats || []).forEach((source) => {
    const status = source.status || "queued";
    const failed = Boolean(source.error || status === "failed");
    const succeeded = ["succeeded", "succeeded_empty", "partial_success", "success", "success_empty"].includes(status);
    const title = failed
      ? `${source.name} 返回异常`
      : succeeded
        ? `${source.name} 已完成本轮检索`
        : status === "running"
          ? `${source.name} 正在检索与解析`
          : status === "retry_scheduled"
            ? `${source.name} 等待自动重试`
            : `${source.name} 已进入执行队列`;
    logs.push({
      key: `${job.id}:${source.id}:${status}:${source.updatedAt || ""}`,
      at: source.updatedAt || source.createdAt || job.createdAt,
      source: source.name,
      title,
      detail: failed ? source.error || "来源执行失败" : source.statusLabel || "等待状态更新",
      result: source.count === undefined ? (source.statusLabel || "进行中") : `${source.count} 条`,
      tone: failed ? "is-failed" : succeeded ? "is-gain" : status === "retry_scheduled" ? "is-review" : ""
    });
  });
  logs.sort((left, right) => left.at.localeCompare(right.at) || left.key.localeCompare(right.key));
  return logs;
}

function leadTaskStreamLogHtml(log: LeadTaskStreamLog) {
  const livePhases = log.live && log.phases?.length ? log.phases : null;
  const tone = log.live ? (log.tone ? `${log.tone} is-live` : "is-live") : log.tone;
  const detailHtml = livePhases
    ? `<span class="task-run-log-live-text" data-live-phases="${escapeHtml(JSON.stringify(livePhases))}" data-live-detail="${escapeHtml(log.detail)}" data-live-index="0">${escapeHtml(livePhases[0] || log.detail)}</span>`
    : `<span>${escapeHtml(log.detail)}</span>`;
  return `
    <div class="task-run-log ${tone}" data-task-log-key="${escapeHtml(log.key)}">
      <time>${escapeHtml(leadTaskDetailTime(log.at))}</time>
      <span class="task-run-log-source" title="${escapeHtml(log.source)}">${escapeHtml(log.source)}</span>
      <div class="task-run-log-copy"><b>${escapeHtml(log.title)}</b>${detailHtml}</div>
      <strong class="task-run-log-result">${escapeHtml(log.result)}</strong>
    </div>
  `;
}

let leadTaskLiveTickerTimer: ReturnType<typeof setInterval> | undefined;

function stopLeadTaskLiveTicker() {
  if (leadTaskLiveTickerTimer !== undefined) {
    clearInterval(leadTaskLiveTickerTimer);
    leadTaskLiveTickerTimer = undefined;
  }
}

function leadTaskLiveTickerTick() {
  const nodes = qsa<HTMLElement>("#leadTaskStream [data-live-phases]");
  if (!nodes.length) {
    stopLeadTaskLiveTicker();
    return;
  }
  nodes.forEach((node) => {
    let phases: string[] = [];
    try {
      phases = JSON.parse(node.dataset.livePhases || "[]") as string[];
    } catch {
      return;
    }
    if (phases.length < 2) return;
    const next = (Number(node.dataset.liveIndex || "0") + 1) % phases.length;
    node.dataset.liveIndex = String(next);
    node.textContent = phases[next] || "";
  });
}

function ensureLeadTaskLiveTicker() {
  if (leadTaskLiveTickerTimer === undefined) {
    leadTaskLiveTickerTimer = setInterval(leadTaskLiveTickerTick, 2600);
  }
}

function demoteLeadTaskLiveLogNodes(stream: HTMLElement) {
  qsa<HTMLElement>("[data-live-phases]", stream).forEach((node) => {
    node.textContent = node.dataset.liveDetail || node.textContent;
    node.classList.remove("task-run-log-live-text");
    node.removeAttribute("data-live-phases");
    node.removeAttribute("data-live-index");
    node.removeAttribute("data-live-detail");
  });
}

export function syncLeadTaskStreamStateUi() {
  const job = leadFinderJobs.find((item) => item.id === activeLeadFinderJobId);
  const live = leadTaskJobIsLive(job);
  const stateNode = qs<HTMLElement>("#leadTaskStreamState");
  if (stateNode) {
    stateNode.textContent = live ? "事实事件同步" : job?.status === "paused" ? "执行已暂停" : "记录已归档";
    stateNode.classList.toggle("is-terminal", !live);
  }
}

export function renderLeadTaskStream(job: LeadFinderJob) {
  const stream = qs<HTMLElement>("#leadTaskStream");
  if (!stream) return;
  stream.classList.remove("is-verbose");
  stream.dataset.streamMode = "facts";
  const logs = leadTaskDetailLogs(job);
  const live = leadTaskJobIsLive(job);
  if (live && logs.length && logs[logs.length - 1].phases?.length) {
    logs[logs.length - 1].live = true;
  }
  const signature = `${logs.map((item) => item.key).join("|")}#${live ? "live" : "done"}`;
  if (stream.dataset.signature === signature) return;
  const wasFollowing = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 72;
  const previousCount = Number(stream.dataset.logCount || 0);
  const existingKeys = qsa<HTMLElement>("[data-task-log-key]", stream).map((item) => item.dataset.taskLogKey || "");
  const canAppend = existingKeys.length > 0
    && existingKeys.length <= logs.length
    && existingKeys.every((key, index) => logs[index]?.key === key);
  if (canAppend) {
    demoteLeadTaskLiveLogNodes(stream);
    logs.slice(existingKeys.length).forEach((log) => stream.insertAdjacentHTML("beforeend", leadTaskStreamLogHtml(log)));
  } else {
    stream.innerHTML = logs.map(leadTaskStreamLogHtml).join("");
  }
  stream.dataset.signature = signature;
  stream.dataset.logCount = String(logs.length);
  if (logs.some((log) => log.live)) ensureLeadTaskLiveTicker();
  const newEventsButton = qs<HTMLButtonElement>("#leadTaskNewEvents");
  if (wasFollowing || !previousCount) {
    stream.scrollTop = stream.scrollHeight;
    requestAnimationFrame(() => stream.scrollTo({ top: stream.scrollHeight, behavior: previousCount ? "smooth" : "auto" }));
    if (newEventsButton) newEventsButton.hidden = true;
  } else if (newEventsButton && logs.length > previousCount) {
    newEventsButton.textContent = `${logs.length - previousCount} 条新动态`;
    newEventsButton.hidden = false;
  }
  syncLeadTaskStreamStateUi();
}

function leadTaskDetailSourceStep(status = "queued") {
  if (["succeeded", "succeeded_empty", "partial_success", "success", "success_empty"].includes(status)) return 5;
  if (["failed", "cancelled"].includes(status)) return 4;
  if (["running", "pause_requested", "paused", "retry_scheduled", "cancel_requested"].includes(status)) return 1;
  return 0;
}

function renderLeadTaskSources(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskSources");
  const summary = qs<HTMLElement>("#leadTaskSourcesSummary");
  if (!box || !summary) return;
  const sources = job.sourceStats || [];
  const settled = sources.filter((source) => ["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled", "success", "success_empty"].includes(source.status || "")).length;
  summary.textContent = `${settled} / ${sources.length || job.channelCount} 个来源已结束`;
  if (!sources.length) {
    box.innerHTML = `<div class="task-run-insight-empty">任务正在建立来源连接，执行矩阵会随状态回传自动展开。</div>`;
    return;
  }
  const stepLabels = ["搜索", "解析", "清洗", "入池", "完成"];
  box.innerHTML = sources.map((source) => {
    const current = leadTaskDetailSourceStep(source.status);
    const terminal = current === 5;
    const returned = source.rawCount ?? source.count;
    const waitText = leadFinderSourceWaitText(source, job);
    const resultText = returned === undefined
      ? "等待来源返回"
      : returned === 0
        ? terminal || ["failed", "cancelled"].includes(source.status || "") ? "无返回" : "暂未返回"
        : `返回 ${returned} 条 · 入池 ${source.candidateCount || 0} 条`;
    return `
      <div class="task-run-source-row">
        <div class="task-run-source-name"><b>${escapeHtml(source.name)}</b><span>${escapeHtml(source.id)}</span></div>
        <div class="task-run-source-steps">${stepLabels.map((label, index) => `<span class="task-run-source-step ${terminal || index < current ? "is-done" : index === current ? "is-current" : ""}">${label}</span>`).join("")}</div>
        <div class="task-run-source-result">
          <span class="task-run-source-status">${escapeHtml(source.statusLabel || "等待执行")}</span>
          <span class="task-run-source-count">${escapeHtml(resultText)}</span>
          ${waitText ? `<span class="task-run-source-wait ${/响应超时/u.test(waitText) ? "is-timeout" : source.id === "ai_search" ? "is-ai" : ""}">${escapeHtml(waitText)}</span>` : ""}
          ${source.failure ? `<button type="button" data-lead-source-failure="${escapeHtml(source.id)}">查看失败报文</button>` : ""}
        </div>
        <time class="task-run-source-time">${escapeHtml(leadTaskDetailTime(source.updatedAt || source.createdAt))}</time>
      </div>
    `;
  }).join("");
  qsa<HTMLButtonElement>("[data-lead-source-failure]", box).forEach((button) => {
    button.addEventListener("click", () => openLeadTaskFailureReport(job, button.dataset.leadSourceFailure || ""));
  });
}

function renderLeadTaskPhases(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskPhases");
  const summary = qs<HTMLElement>("#leadTaskPhasesSummary");
  if (!box || !summary) return;
  const phases = job.processPhases?.length
    ? job.processPhases
    : job.steps.map((name, index) => ({ id: `local-${index}`, name, status: index === 0 ? "succeeded" as const : job.status === "failed" ? "blocked" as const : "pending" as const, result: index === 0 ? "任务条件已生成" : "等待后台结果" }));
  const done = phases.filter((item) => item.status === "succeeded").length;
  const failed = phases.filter((item) => ["failed", "blocked"].includes(item.status)).length;
  summary.textContent = failed ? `${failed} 个流程异常` : `${done} / ${phases.length} 已完成`;
  box.innerHTML = phases.map((phase, index) => `
    <article class="task-run-phase is-${escapeHtml(phase.status)}">
      <span>${String(index + 1).padStart(2, "0")}</span>
      <div><b>${escapeHtml(phase.name)}</b><small>${escapeHtml(phase.result)}</small></div>
      <em>${phase.status === "succeeded" ? "完成" : phase.status === "partial" ? "有产出" : phase.status === "failed" ? "失败" : phase.status === "blocked" ? "受阻" : phase.status === "running" ? "进行中" : "等待"}</em>
    </article>
  `).join("");
}

function openLeadTaskFailureReport(job: LeadFinderJob, sourceId: string) {
  const source = (job.sourceStats || []).find((item) => item.id === sourceId);
  const dialog = qs<HTMLDialogElement>("#leadTaskFailureDialog");
  const title = qs<HTMLElement>("#leadTaskFailureTitle");
  const summary = qs<HTMLElement>("#leadTaskFailureSummary");
  const body = qs<HTMLElement>("#leadTaskFailureBody");
  if (!source?.failure || !dialog || !title || !summary || !body) return;
  title.textContent = `${source.name} · 失败报文`;
  summary.textContent = `${source.failure.stage} · ${source.failure.errorCode}`;
  const failureText = `${source.failure.errorCode} ${source.failure.errorMessage}`;
  const advice = /429|quota|rate|额度|限流/iu.test(failureText)
    ? "检查接口额度和限流时间，稍后重试，并减少单次返回数量。"
    : /401|403|auth|key|认证|密钥/iu.test(failureText)
      ? "检查 API Key、账号权限、Base URL 和模型名称，然后在数据源中心重新测试连接。"
      : /timeout|timed|超时|network|fetch|连接/iu.test(failureText)
        ? "检查网络与上游服务状态；减少同时启用的数据源，确认后台 Worker 正常运行后重试。"
        : "根据错误码检查对应数据源配置；不要反复提交相同任务，可先调整一个搜索条件后重试。";
  body.textContent = `失败原因\n${source.failure.errorMessage || source.error || "来源执行失败"}\n\n调整建议\n${advice}\n\n技术记录\n${JSON.stringify({
    taskId: job.backendRunId || job.id,
    provider: source.id,
    status: source.status,
    failure: source.failure,
    job: source.job,
    checkpoint: source.checkpoint,
    attempts: source.attempts || [],
    requests: source.requests || []
  }, null, 2)}`;
  if (!dialog.open) dialog.showModal();
}

function leadFinderNoResultReasons(job: LeadFinderJob) {
  const reasons: string[] = [];
  (job.sourceStats || []).forEach((source) => {
    const returned = source.rawCount ?? source.count;
    const candidateCount = source.candidateCount || 0;
    if (source.status === "failed" || source.failure) {
      reasons.push(`${source.name}：${source.error || source.failure?.errorMessage || "来源执行失败，未返回可用记录"}`);
    } else if ((returned || 0) > 0 && candidateCount === 0) {
      reasons.push(`${source.name}：返回 ${returned} 条原始记录，但清洗后没有形成新候选。`);
    } else if (["succeeded_empty", "success_empty"].includes(source.status || "") || returned === 0) {
      reasons.push(`${source.name}：本次没有返回匹配当前条件的记录。`);
    }
  });
  (job.cleaningReport?.reasons || []).filter((reason) => reason.count > 0).forEach((reason) => {
    reasons.push(`清洗规则“${reason.label}”处理 ${reason.count} 条。`);
  });
  (job.processPhases || []).filter((phase) => ["failed", "blocked", "partial"].includes(phase.status)).forEach((phase) => {
    reasons.push(`${phase.name}：${phase.result}`);
  });
  if (job.status === "cancelled") reasons.push("任务在完成全部来源前被取消。");
  if (!reasons.length) reasons.push("已启用来源没有返回可识别的新企业，或返回内容与历史企业重复。 ");
  return [...new Set(reasons)];
}

export function openLeadFinderNoResultReport(job: LeadFinderJob) {
  const dialog = qs<HTMLDialogElement>("#leadTaskFailureDialog");
  const title = qs<HTMLElement>("#leadTaskFailureTitle");
  const summary = qs<HTMLElement>("#leadTaskFailureSummary");
  const body = qs<HTMLElement>("#leadTaskFailureBody");
  if (!dialog || !title || !summary || !body) return;
  const reasons = leadFinderNoResultReasons(job);
  title.textContent = "本次未找到候选的原因";
  summary.textContent = `${job.title} · ${leadTaskDetailTime(job.createdAt)}`;
  body.textContent = [
    "本次结果",
    "没有形成可加入搜客清单的新候选。",
    "",
    "系统记录到的原因",
    ...reasons.map((reason, index) => `${index + 1}. ${reason}`),
    "",
    "建议下一步",
    "1. 放宽一个条件，例如市场、客户类型或排除词，不要同时大范围改动。",
    "2. 查看清洗去除记录，确认结果是否因历史重复或 ICP 条件被过滤。",
    "3. 来源失败时可稍后重试；系统不会通过绕过网站规则的方式补数据。"
  ].join("\n");
  if (!dialog.open) dialog.showModal();
}

function renderLeadTaskInsights(job: LeadFinderJob) {
  const gains = qs<HTMLElement>("#leadTaskGains");
  const cleaned = qs<HTMLElement>("#leadTaskCleaned");
  const gainSummary = qs<HTMLElement>("#leadTaskGainSummary");
  const cleanSummary = qs<HTMLElement>("#leadTaskCleanSummary");
  if (!gains || !cleaned || !gainSummary || !cleanSummary) return;
  const live = leadTaskJobIsLive(job);
  const found = (job.resultIds || [])
    .map((id) => state.websiteOpportunities.find((item) => item.id === id))
    .filter(Boolean) as WebsiteOpportunity[];
  const stats = job.incrementalStats;
  gainSummary.textContent = stats ? `净新增 ${stats.newCount} 条` : found.length ? `${found.length} 条候选` : live ? "持续更新" : "本轮无新增";
  if (found.length) {
    gains.innerHTML = found.map((item) => `
      <div class="task-run-insight-row is-gain"><div><b>${escapeHtml(item.company || "公司待确认")}</b><span>${escapeHtml(item.country || "国家待确认")} · ${escapeHtml(websiteDomain(item.website || ""))}</span></div><em>${leadFinderScore(item)} 分</em></div>
    `).join("");
  } else if (stats && (stats.newCount || stats.evidenceUpdatedCount)) {
    gains.innerHTML = `
      <div class="task-run-insight-row is-gain"><div><b>新增候选企业</b><span>通过本轮身份归一与去重</span></div><em>+${stats.newCount}</em></div>
      <div class="task-run-insight-row is-gain"><div><b>已有企业新增证据</b><span>补充来源或联系线索</span></div><em>+${stats.evidenceUpdatedCount}</em></div>
    `;
  } else {
    gains.innerHTML = `<div class="task-run-insight-empty">${live ? "来源正在检索与归并。发现可核验企业后，会在这里持续追加当前收获。" : "本轮任务已结束，未形成可入池的候选企业。"}</div>`;
  }
  const cleanRows: Array<[string, string, number | null]> = [
    ["域名或企业身份重复", "同批候选只保留一条主记录", stats?.deduplicatedCount ?? null],
    ["已有客户或线索", "客户库/有效线索已存在的企业不再入搜客清单", stats?.existingFilteredCount ?? null],
    ["命中排除条件", "按排除词与业务规则停止入池", stats?.excludedCount ?? null],
    ["历史记录无新增证据", "避免重复进入人工核验队列", stats?.unchangedCount ?? null],
    ["多来源身份合并", "来源证据归并到同一企业", stats?.multiSourceMergedCount ?? null]
  ];
  const cleanedTotal = stats ? stats.deduplicatedCount + (stats.existingFilteredCount || 0) + stats.excludedCount + stats.unchangedCount : null;
  cleanSummary.textContent = cleanedTotal === null ? live ? "规则监测中" : "本轮已结束" : `已分流 ${cleanedTotal} 条`;
  cleaned.innerHTML = cleanRows.map(([title, detail, count]) => `
    <div class="task-run-insight-row"><div><b>${escapeHtml(title)}</b><span>${escapeHtml(detail)}</span></div><em>${count === null ? "监测中" : `${count} 条`}</em></div>
  `).join("");
}

function renderLeadTaskCleaningReport(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskCleaningReport");
  const summary = qs<HTMLElement>("#leadTaskCleaningSummary");
  const importButton = qs<HTMLButtonElement>("#leadTaskImportPending");
  if (!box || !summary || !importButton) return;
  const report = job.cleaningReport;
  if (!report) {
    summary.textContent = "等待清洗记录";
    importButton.hidden = true;
    importButton.style.display = "none";
    box.innerHTML = `<div class="task-run-insight-empty">清洗流水尚未回传。</div>`;
    return;
  }
  const providerName = (code: string) =>
    state.leadProviders.find((item) => item.id === code)?.name || code;
  const pendingCandidates = job.pendingCandidates || [];
  const selectedPending = new Set(job.selectedPendingHitIds || []);
  summary.textContent = `${report.summary.processedCount}/${report.summary.pipelineHitCount} 已处理 · ${report.summary.candidateCount} 条入池 · 官网 ${report.summary.websiteResolvedCount || 0}/${report.summary.candidateCount}${job.superSearchMissionId && job.pendingCandidatesLoaded ? ` · 全任务待决定 ${pendingCandidates.length}` : ""}`;
  const showImportButton = Boolean(
    job.backendRunId
    && (pendingCandidates.length > 0 || (!job.pendingCandidatesLoaded && report.summary.pendingCount > 0))
  );
  importButton.hidden = !showImportButton;
  importButton.style.display = showImportButton ? "" : "none";
  importButton.disabled = leadTaskJobIsLive(job) || Boolean(job.pendingCandidatesLoaded && !selectedPending.size);
  importButton.textContent = leadTaskJobIsLive(job)
    ? `等待任务结束（${pendingCandidates.length || report.summary.pendingCount}）`
    : job.pendingCandidatesLoaded
      ? `纳入候选池（${selectedPending.size}）`
      : "查看待决定记录";
  importButton.onclick = () => {
    if (job.pendingCandidatesLoaded) void importPendingLeadTaskResults(job, importButton);
    else void loadLeadTaskPendingCandidates(job);
  };
  const stages = report.stages.map((stage) => `
    <div class="task-run-clean-stage">
      <span>${escapeHtml(stage.name)}</span>
      <b>${stage.input} → ${stage.output}</b>
      <small>${escapeHtml(stage.result)}</small>
    </div>
  `).join("");
  const sources = report.sources.length ? report.sources.map((source) => `
    <div class="task-run-clean-reason">
      <div><b>${escapeHtml(providerName(source.providerCode))}</b><code>返回 ${source.rawCount} · 无效 ${source.invalidCount} · 重复 ${source.duplicateCount} · 拒绝 ${source.rejectedCount}</code></div>
      <strong>${source.candidateCount} 入池</strong>
    </div>
  `).join("") : `<div class="task-run-insight-empty">暂无来源清洗统计。</div>`;
  const reasons = report.reasons.length ? report.reasons.map((reason) => `
    <div class="task-run-clean-reason">
      <div><b>${escapeHtml(reason.label)}</b><code>${escapeHtml(reason.code)}</code></div>
      <strong>${reason.count} 条</strong>
    </div>
  `).join("") : `<div class="task-run-insight-empty">本轮没有淘汰、合并或分流记录。</div>`;
  const outcomeLabels: Record<ProspectRunCleaningReport["records"][number]["outcome"], string> = {
    pending: "等待清洗",
    accepted: "进入候选池",
    merged: "合并到已有候选",
    suppressed: "规则分流",
    rejected: "清洗淘汰"
  };
  const processedRecords = report.records.filter((record) => record.outcome !== "pending");
  const processedRows = processedRecords.map((record) => `
    <tr>
      <td><span>--</span></td>
      <td><b>${escapeHtml(providerName(record.providerCode))}</b><span title="${escapeHtml(record.hitId)}">${escapeHtml(record.hitId.slice(-12))}</span></td>
      <td><span class="task-run-clean-outcome is-${escapeHtml(record.outcome)}">${escapeHtml(outcomeLabels[record.outcome])}</span></td>
      <td><b>${escapeHtml(record.reason)}</b><span>${escapeHtml(record.reasonCode)}</span></td>
      <td><b>${escapeHtml(record.candidateName || "未进入候选池")}</b><span>${escapeHtml(record.website || record.websiteReason || (record.candidateId ? "官网发现待处理" : "无候选记录"))}${record.websiteProvider ? ` · ${escapeHtml(record.websiteProvider)}` : ""}</span></td>
      <td>${escapeHtml(leadTaskDetailTime(record.processedAt))}</td>
    </tr>
  `).join("");
  const pendingRows = pendingCandidates.map((record) => `
    <tr class="task-run-pending-row">
      <td><input type="checkbox" data-pending-hit-id="${escapeHtml(record.hitId)}" ${selectedPending.has(record.hitId) ? "checked" : ""} aria-label="选择 ${escapeHtml(record.company)}"></td>
      <td><b>${escapeHtml(providerName(record.providerCode))}</b><span title="${escapeHtml(record.hitId)}">${escapeHtml(record.hitId.slice(-12))}</span></td>
      <td><span class="task-run-clean-outcome is-pending">等待决定</span></td>
      <td><b>${escapeHtml(record.company || "公司名待确认")}</b><span>${escapeHtml([record.country, record.business].filter(Boolean).join(" · ") || record.previewError || "资料待核验")}</span></td>
      <td><b>${escapeHtml(record.contact || "联系人待确认")}</b><span>${escapeHtml(record.contactInfo || record.website || record.sourceUrl || "暂无联系方式")}</span></td>
      <td>${escapeHtml(leadTaskDetailTime(record.fetchedAt))}</td>
    </tr>
  `).join("");
  const records = pendingRows || processedRows
    ? `${pendingRows}${processedRows}`
    : `<tr><td colspan="6" class="empty-cell">暂无逐条处理记录</td></tr>`;
  box.innerHTML = `
    <div class="task-run-clean-stages">${stages}</div>
    <div class="task-run-clean-body">
      <div class="task-run-clean-reasons">
        <div class="task-run-clean-subhead"><span>按来源核对</span><span>${report.sources.length} 个来源</span></div>
        <div class="task-run-clean-reason-list">${sources}</div>
        <div class="task-run-clean-subhead"><span>淘汰与合并原因</span><span>${report.reasons.reduce((sum, item) => sum + item.count, 0)} 条</span></div>
        <div class="task-run-clean-reason-list">${reasons}</div>
      </div>
      <div>
        <div class="task-run-clean-subhead"><span>逐条去向与人工决定</span><span>最近 ${report.records.length} 条</span></div>
        <div class="task-run-clean-table-wrap">
          <table class="task-run-clean-table">
            <thead><tr><th>选择</th><th>来源 / 记录</th><th>处理结果</th><th>公司 / 业务</th><th>联系线索</th><th>时间</th></tr></thead>
            <tbody>${records}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
  qsa<HTMLInputElement>("[data-pending-hit-id]", box).forEach((input) => {
    input.onchange = () => {
      const selected = new Set(job.selectedPendingHitIds || []);
      if (input.checked) selected.add(input.dataset.pendingHitId || "");
      else selected.delete(input.dataset.pendingHitId || "");
      selected.delete("");
      job.selectedPendingHitIds = [...selected];
      renderLeadTaskCleaningReport(job);
    };
  });
}

function leadTaskResultCandidates(job: LeadFinderJob) {
  const resultIds = new Set(job.resultIds || []);
  return state.websiteOpportunities.filter((item) => resultIds.has(item.id));
}

function renderLeadTaskCandidates(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskCandidates");
  const summary = qs<HTMLElement>("#leadTaskCandidatesSummary");
  const selectAll = qs<HTMLInputElement>("#leadTaskSelectAllCandidates");
  const syncButton = qs<HTMLButtonElement>("#leadTaskSyncCandidates");
  const openButton = qs<HTMLButtonElement>("#leadTaskOpenCandidateList");
  if (!box || !summary || !selectAll || !syncButton || !openButton) return;
  const candidates = leadTaskResultCandidates(job);
  const available = candidates.filter(canSelectLeadFinderItem);
  const availableIds = new Set(available.map((item) => item.id));
  const selected = new Set((job.selectedResultIds || []).filter((id) => availableIds.has(id)));
  job.selectedResultIds = [...selected];
  summary.textContent = `${available.length} 条可选 · 已选 ${selected.size} 条`;
  syncButton.disabled = selected.size === 0;
  syncButton.textContent = selected.size ? `加入搜客清单（${selected.size}）` : "加入搜客清单";
  selectAll.disabled = available.length === 0;
  selectAll.checked = available.length > 0 && selected.size === available.length;
  selectAll.indeterminate = selected.size > 0 && selected.size < available.length;
  openButton.onclick = () => activateNavView("prospect-list", () => {
    state.prospectFilter = "all";
    state.prospectPage = 1;
    renderProspectList();
  });
  syncButton.onclick = () => void syncSelectedLeadTaskCandidates(job, syncButton);
  selectAll.onchange = () => {
    job.selectedResultIds = selectAll.checked ? available.map((item) => item.id) : [];
    renderLeadTaskCandidates(job);
  };
  if (!candidates.length) {
    const missingCount = job.resultIds?.length || 0;
    box.innerHTML = `<div class="task-run-insight-empty">${missingCount
      ? "正在读取本任务候选资料。"
      : leadTaskJobIsLive(job)
        ? "任务仍在搜索和清洗，形成候选后会显示在这里。"
        : `本任务未形成可加入搜客清单的候选。<br><button class="lead-no-result-action" type="button" data-task-empty-report>查看未找到原因</button>`}</div>`;
    qs<HTMLButtonElement>("[data-task-empty-report]", box)?.addEventListener("click", () => openLeadFinderNoResultReport(job));
    return;
  }
  box.innerHTML = `<div class="task-run-candidate-list">${candidates.map((item) => {
    const selectable = canSelectLeadFinderItem(item);
    const duplicate = leadFinderDuplicateState(item);
    const status = prospectStatusMeta(item);
    const stateText = selectable
      ? "可加入搜客清单"
      : item.shortlistedAt
        ? "已在搜客清单"
        : item.status === "synced"
          ? "已加入线索"
        : duplicate.text !== "新候选"
          ? duplicate.text
          : status.label;
    const contactPerson = websiteContactPersonDisplay(item);
    const contactDisplay = websiteContactDisplay(item);
    return `
      <label class="task-run-candidate-row ${selectable ? "" : "is-disabled"}">
        <input type="checkbox" data-task-candidate-id="${escapeHtml(item.id)}" ${selected.has(item.id) ? "checked" : ""} ${selectable ? "" : "disabled"} aria-label="选择 ${escapeHtml(item.company)}">
        <div><b>${escapeHtml(item.company || "公司待确认")}</b><span>${escapeHtml(item.country || "国家待确认")} · ${escapeHtml(websiteDomain(item.website) || "官网待补充")}</span></div>
        <div><b>${escapeHtml(item.sourceLabel || state.leadProviders.find((provider) => provider.id === item.source)?.name || item.source || "来源待确认")}</b><span>${escapeHtml(item.business || "业务待核验")}</span></div>
        <div><b>${escapeHtml(contactPerson.value)}</b><span>${escapeHtml(contactDisplay.value)}</span></div>
        <strong class="task-run-candidate-score">${leadFinderScore(item)} 分</strong>
        <em class="task-run-candidate-state ${selectable ? "" : "is-disabled"}">${escapeHtml(stateText)}</em>
        ${prospectResearchRunning(item) ? researchRunningBadgeHtml() : ""}
        <button class="btn lead-task-research-btn" type="button" data-task-research-id="${escapeHtml(item.id)}" title="对该候选执行 AI 背调">背调</button>
      </label>
    `;
  }).join("")}</div>`;
  qsa<HTMLInputElement>("[data-task-candidate-id]", box).forEach((input) => {
    input.onchange = () => {
      const next = new Set(job.selectedResultIds || []);
      const id = input.dataset.taskCandidateId || "";
      if (input.checked) next.add(id);
      else next.delete(id);
      next.delete("");
      job.selectedResultIds = [...next];
      renderLeadTaskCandidates(job);
    };
  });
  // 行内「背调」：外层是 label，必须阻止默认行为，否则会误触勾选框
  qsa<HTMLButtonElement>("[data-task-research-id]", box).forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const item = state.websiteOpportunities.find((row) => row.id === button.dataset.taskResearchId);
      if (item) openLeadCandidateResearch(item);
    });
  });
}

async function syncSelectedLeadTaskCandidates(job: LeadFinderJob, button: HTMLButtonElement) {
  const selectedIds = [...new Set(job.selectedResultIds || [])];
  if (!selectedIds.length) return;
  const completed = await shortlistLeadFinderRows(button, selectedIds, job.backendRunId || job.id);
  if (!completed) return;
  job.selectedResultIds = [];
  renderLeadTaskCandidates(job);
}

async function loadLeadTaskPendingCandidates(job: LeadFinderJob) {
  if (!job.backendRunId || job.pendingCandidatesLoaded) return;
  const path = job.superSearchMissionId
    ? `/api/prospect-super-search/${encodeURIComponent(job.superSearchMissionId)}/pending-candidates`
    : `/api/prospect-runs/${encodeURIComponent(job.backendRunId)}/pending-candidates`;
  try {
    const result = await api<{ candidates: ProspectPendingCandidatePreview[] }>(path);
    job.pendingCandidates = result.candidates || [];
    job.selectedPendingHitIds = (job.selectedPendingHitIds || []).filter((id) =>
      job.pendingCandidates?.some((item) => item.hitId === id)
    );
    job.pendingCandidatesLoaded = true;
    if (activeLeadFinderJobId === job.id) renderLeadTaskCleaningReport(job);
  } catch (error) {
    if (!leadTaskJobIsLive(job)) {
      toast(error instanceof Error ? error.message : "待清洗结果读取失败", "error");
    }
  }
}

async function importPendingLeadTaskResults(
  job: LeadFinderJob,
  button: HTMLButtonElement
) {
  const hitIds = [...new Set(job.selectedPendingHitIds || [])];
  if (!job.backendRunId || !hitIds.length) return;
  const original = button.textContent || "纳入候选池";
  button.disabled = true;
  button.textContent = "正在处理";
  try {
    const path = job.superSearchMissionId
      ? `/api/prospect-super-search/${encodeURIComponent(job.superSearchMissionId)}/import-pending`
      : `/api/prospect-runs/${encodeURIComponent(job.backendRunId)}/import-pending`;
    const response = await api<{
      result: {
        attempted: number;
        processed: number;
        created: number;
        updated: number;
        suppressed: number;
        skipped: number;
        failures: Array<{ code: string }>;
      };
      detail: ProspectRunDetailApiResponse | { mission: ProspectSuperSearchMissionApi };
    }>(path, {
      method: "POST",
      body: JSON.stringify({ hitIds })
    });
    job.pendingCandidatesLoaded = false;
    job.pendingCandidates = [];
    job.selectedPendingHitIds = [];
    await loadProspectRuns(true);
    const refreshedJob = leadFinderJobs.find((item) => item.id === activeLeadFinderJobId);
    if (refreshedJob) await loadLeadTaskPendingCandidates(refreshedJob);
    const opportunities = await api<{ opportunities: WebsiteOpportunity[] }>("/api/tools/website-opportunities");
    state.websiteOpportunities = opportunities.opportunities || [];
    renderLeadFinder(state.websiteOpportunities);
    renderProspectList();
    renderLeadTaskDetail();
    toast(
      response.result.failures.length
        ? `已处理 ${response.result.processed} 条，${response.result.failures.length} 条仍未完成`
        : `已选记录已纳入候选池：新增 ${response.result.created} 条，合并更新 ${response.result.updated} 条；可在下方选择并加入线索`
    );
  } catch (error) {
    toast(error instanceof Error ? error.message : "纳入候选池失败", "error");
    button.disabled = false;
    button.textContent = original;
  }
}

function renderLeadTaskStrategy(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskStrategyGrid");
  if (!box) return;
  const pairs = (job.detailLines || []).map((line) => {
    const separator = line.indexOf("：");
    return separator > 0 ? [line.slice(0, separator), line.slice(separator + 1)] : ["任务条件", line];
  });
  box.innerHTML = pairs.map(([label, value]) => `
    <div class="task-run-strategy-item"><span>${escapeHtml(label)}</span><b title="${escapeHtml(value)}">${escapeHtml(value)}</b></div>
  `).join("");
}

function updateLeadTaskDetailClock() {
  if (qs<HTMLElement>(".view.active")?.id !== "lead-task-detail") return;
  const job = leadFinderJobs.find((item) => item.id === activeLeadFinderJobId);
  if (!job) return;
  const elapsed = qs<HTMLElement>("[data-task-run-elapsed]");
  if (elapsed) {
    if (["done", "partial", "failed", "cancelled"].includes(job.status)) {
      elapsed.textContent = job.elapsedText;
      return;
    }
    const start = new Date(job.createdAt).getTime();
    const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    elapsed.textContent = `${hours ? `${hours}:` : ""}${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
}

export function syncLeadTaskDetailClock(active: boolean) {
  const job = leadFinderJobs.find((item) => item.id === activeLeadFinderJobId);
  const shouldRun = active && leadTaskJobIsLive(job);
  if (!shouldRun) {
    if (leadTaskDetailClockTimer) window.clearInterval(leadTaskDetailClockTimer);
    leadTaskDetailClockTimer = 0;
    updateLeadTaskDetailClock();
    return;
  }
  if (!leadTaskDetailClockTimer) {
    leadTaskDetailClockTimer = window.setInterval(updateLeadTaskDetailClock, 1_000);
  }
  updateLeadTaskDetailClock();
}

function renderLeadTaskAcceptance(job: LeadFinderJob) {
  const box = qs<HTMLElement>("#leadTaskAcceptance");
  if (!box) return;
  const acceptance = job.acceptance;
  if (!acceptance) {
    box.innerHTML = `<div class="task-run-insight-empty">正在等待任务验收数据。</div>`;
    return;
  }
  const labels: Record<ProspectAcceptanceApi["outcome"], string> = {
    running: "执行中",
    success: "成功",
    partial_success: "部分成功",
    failed: "失败",
    empty: "无有效结果",
    cancelled: "已取消"
  };
  const costs = acceptance.costs?.length
    ? acceptance.costs.map((item) =>
        `${item.currency} ${item.amount.toFixed(4)}`
      ).join(" + ")
    : acceptance.totalCost
      ? `${acceptance.currency || ""} ${acceptance.totalCost.toFixed(4)}`.trim()
      : "0";
  box.innerHTML = `
    <div class="task-acceptance-result is-${escapeHtml(acceptance.outcome)}"><span>验收结论</span><b>${escapeHtml(labels[acceptance.outcome])}</b></div>
    <div><span>来源返回 / 候选池 / 待审核 / 审核通过 · 深挖研究就绪</span><b>${acceptance.sourceReturnedCount || 0} / ${acceptance.candidateCount} / ${acceptance.reviewReadyCount || 0} / ${acceptance.vqaCount} · ${acceptance.researchReadyCount || 0}${acceptance.targetCandidateCount ? ` / 候选目标 ${acceptance.targetCandidateCount}` : acceptance.targetVqaCount ? ` / 审核目标 ${acceptance.targetVqaCount}` : ""}</b></div>
    <div><span>来源成功 / 失败 / 跳过</span><b>${acceptance.sourceSuccessCount} / ${acceptance.sourceFailureCount} / ${acceptance.sourceSkippedCount}</b></div>
    <div><span>实际费用</span><b>${escapeHtml(costs)}${acceptance.costUnknownCount ? ` · ${acceptance.costUnknownCount} 笔未知` : ""}</b></div>
    <div class="task-acceptance-wide"><span>结束原因</span><b>${escapeHtml(acceptance.stopReason || (acceptance.outcome === "running" ? "任务仍在执行" : "执行器已结束"))}</b></div>
    <div class="task-acceptance-wide"><span>建议下一步</span><b>${escapeHtml(acceptance.recommendedNextAction)}</b></div>
  `;
}

function deepRelationLabel(type = "") {
  const labels: Record<string, string> = {
    parent_subsidiary: "母子公司",
    brand_distributor: "品牌与经销",
    buyer_supplier: "买卖方",
    project_owner_contractor: "业主与承包商",
    procurement_award: "采购中标",
    certified_partner: "认证伙伴",
    regional_representative: "区域代表",
    contact_channel: "公开联系渠道",
    related_company: "来源关联企业"
  };
  return labels[type] || "待核验关系";
}

function renderLeadTaskDeepMining(job: LeadFinderJob) {
  const section = qs<HTMLElement>("#leadTaskDeepMiningSection");
  const box = qs<HTMLElement>("#leadTaskDeepMining");
  const summaryBox = qs<HTMLElement>("#leadTaskDeepMiningSummary");
  if (!section || !box || !summaryBox) return;
  const mining = job.deepMining;
  section.hidden = !mining;
  if (!mining) return;
  summaryBox.textContent = mining.status === "completed"
    ? "深挖已归档"
    : mining.status === "verifying" ? "官网验证中" : "深挖执行中";
  const nodes = [...mining.nodes].sort((left, right) =>
    left.rootCandidateId.localeCompare(right.rootCandidateId)
    || left.depth - right.depth
    || left.createdAt.localeCompare(right.createdAt)
  );
  box.innerHTML = `
    <div class="task-deep-summary-line">
      <span>根候选<b>${mining.summary.rootCandidateCount}</b></span>
      <span>研究节点<b>${mining.summary.researchedCandidateCount}</b></span>
      <span>关系<b>${mining.summary.relationCount}</b></span>
      <span>来源证据<b>${mining.summary.evidenceCount}</b></span>
      <span>研究就绪<b>${mining.summary.researchReadyCount}</b></span>
      <span>查询预算<b>${mining.queriesUsed}/${mining.maxQueries}</b></span>
    </div>
    ${nodes.length ? `<div class="task-deep-list">${nodes.map((node) => {
      const parent = mining.nodes.find((item) => item.id === node.parentNodeId);
      const edge = mining.edges.find((item) => item.toNodeId === node.id);
      const evidence = node.evidenceIds
        .map((id) => mining.evidence.find((item) => item.id === id))
        .filter((item): item is ProspectDeepMiningApi["evidence"][number] => Boolean(item));
      const latestEvidence = evidence[evidence.length - 1];
      const task = mining.tasks.find((item) => item.nodeId === node.id);
      const source = latestEvidence ? normalizeWebsiteLink(latestEvidence.sourceUrl) : "#";
      return `<article class="task-deep-row">
        <div><b>${escapeHtml(node.company || "企业名称待确认")}</b><span>${escapeHtml(node.country || "国家待确认")} · 第 ${node.depth} 层</span><small>加入研究 ${escapeHtml(leadTaskDetailDateTime(node.createdAt))}</small></div>
        <div><span>${node.depth === 0 ? "根候选" : escapeHtml(deepRelationLabel(edge?.relationType))}</span><b>${escapeHtml(parent?.company || (node.depth === 0 ? "本次研究起点" : "父节点待恢复"))}</b><small>${edge ? `关系验证 ${edge.confidence} 分${edge.verified ? " · 已交叉佐证" : " · 待复核"}` : "等待关系证据"}</small></div>
        <div class="task-deep-scores"><span>企业验证 ${node.enterpriseVerificationScore}</span><span>联系就绪 ${node.contactReadinessScore}</span><span>行动优先 ${node.actionPriorityScore}</span><small>${node.conflict ? "存在证据冲突" : escapeHtml(node.verificationStatus)}</small></div>
        <div><span>${latestEvidence ? escapeHtml(latestEvidence.providerId) : "尚无来源证据"}</span><b>${escapeHtml(latestEvidence?.summary || task?.stopReason || "等待带来源的搜索结果")}</b>${source !== "#" ? `<a href="${escapeHtml(source)}" target="_blank" rel="noreferrer">打开原始来源</a>` : ""}<small>${escapeHtml(task?.stopReason || (task ? `状态：${task.status}` : "仅作为关系节点归档"))}</small></div>
      </article>`;
    }).join("")}</div>` : `<div class="task-run-insight-empty">候选入池后会自动选择高优先级根候选开始深挖。</div>`}
    ${mining.stopReason ? `<div class="task-deep-summary-line"><span>深挖停止原因<b>${escapeHtml(mining.stopReason)}</b></span></div>` : ""}
  `;
}

export function renderLeadTaskDetail() {
  const job = leadFinderJobs.find((item) => item.id === activeLeadFinderJobId);
  if (!job) {
    activeLeadFinderJobId = leadFinderJobs[0]?.id || null;
    if (!activeLeadFinderJobId) {
      activateNavView("lead-finder");
      return;
    }
    return renderLeadTaskDetail();
  }
  const live = leadTaskJobIsLive(job);
  const status = qs<HTMLElement>("#leadTaskDetailStatus");
  const title = qs<HTMLElement>("#leadTaskDetailTitle");
  const meta = qs<HTMLElement>("#leadTaskDetailMeta");
  const actions = qs<HTMLElement>("#leadTaskDetailActions");
  const stage = qs<HTMLElement>("#leadTaskDetailStage");
  const metrics = qs<HTMLElement>("#leadTaskDetailMetrics");
  if (!status || !title || !meta || !actions || !stage || !metrics) return;
  title.textContent = job.title;
  status.className = `task-run-status ${leadTaskDetailStatusClass(job)}`;
  status.innerHTML = `<i class="task-run-status-dot"></i><span>${escapeHtml(leadFinderJobStatusText(job))}</span>`;
  meta.innerHTML = `
    <span>任务编号 <code>${escapeHtml(job.backendRunId || job.id)}</code></span>
    <span>开始于 ${escapeHtml(leadTaskDetailDateTime(job.createdAt))}</span>
    <span>已持续 <b data-task-run-elapsed>00:00</b></span>
  `;
  actions.innerHTML = `
    ${job.backendRunId && job.backendRunStatus === "queued" ? `<button class="btn" data-lead-detail-action="pause">暂停</button>` : ""}
    ${job.backendRunId && job.backendRunStatus === "paused" ? `<button class="btn primary" data-lead-detail-action="resume">恢复</button>` : ""}
    ${job.backendRunId && ["queued", "paused"].includes(job.backendRunStatus || "") ? `<button class="btn danger" data-lead-detail-action="cancel">取消任务</button>` : ""}
  `;
  const currentStep = job.steps[Math.min(job.steps.length - 1, Math.floor((Math.max(job.progress, 1) / 100) * job.steps.length))] || "准备执行";
  stage.innerHTML = `
    <div><small>当前执行阶段</small><b>${escapeHtml(currentStep)}</b><p>${live ? "任务在后台持续推进，离开此页面不会中断执行。" : "任务状态与过程记录已保存，可随时返回查看。"}</p></div>
    <span class="task-run-progress-text">${escapeHtml(job.progressValue || leadFinderJobStatusText(job))}</span>
    <div class="task-run-progress-track ${live ? "is-running" : ""}"><i style="--p:${Math.max(2, job.progress)}%"></i></div>
  `;
  const stats = job.incrementalStats;
  const cleaningSummary = job.cleaningReport?.summary;
  const metricRows: Array<[string, string, string, string]> = [
    ["来源返回", cleaningSummary ? String(cleaningSummary.providerRawCount) : stats ? String(stats.rawCount) : "--", "所有来源原始命中", ""],
    ["进入候选池", cleaningSummary ? String(cleaningSummary.candidateCount) : String(job.resultIds?.length || 0), "已通过清洗，可继续核验", "is-gain"],
    ["研究就绪", String(job.deepMining?.summary.researchReadyCount || 0), "企业验证和来源证据达到研究门槛", job.deepMining?.summary.researchReadyCount ? "is-gain" : ""],
    ["关系 / 证据", job.deepMining ? `${job.deepMining.summary.relationCount} / ${job.deepMining.summary.evidenceCount}` : "0 / 0", "候选级证据图谱累计", job.deepMining?.summary.evidenceCount ? "is-gain" : ""],
  ];
  metrics.innerHTML = metricRows.map(([label, value, hint, tone]) => `<div class="task-run-metric ${tone}"><span>${label}</span><b>${escapeHtml(value)}</b><small>${hint}</small></div>`).join("");
  renderLeadTaskAcceptance(job);
  renderLeadTaskDeepMining(job);
  renderLeadTaskStream(job);
  renderLeadTaskPhases(job);
  renderLeadTaskInsights(job);
  renderLeadTaskSources(job);
  renderLeadTaskCleaningReport(job);
  renderLeadTaskCandidates(job);
  renderLeadTaskStrategy(job);
  // 获客效果复盘与搜索入口已移入任务详情，打开/刷新详情时同步最新内容
  renderProspectFeedback();
  renderLeadFinderSearchLinks();
  void loadProspectFeedback(true);
  qs<HTMLButtonElement>("#leadTaskDetailBack")!.onclick = () => activateNavView("lead-finder");
  qs<HTMLButtonElement>("#leadTaskNewEvents")!.onclick = () => {
    const stream = qs<HTMLElement>("#leadTaskStream");
    if (stream) stream.scrollTop = stream.scrollHeight;
    const button = qs<HTMLButtonElement>("#leadTaskNewEvents");
    if (button) {
      button.hidden = true;
      button.dataset.pending = "0";
    }
  };
  qsa<HTMLButtonElement>("[data-lead-detail-action]", actions).forEach((button) => {
    button.addEventListener("click", () => void transitionLeadFinderRun(job, button.dataset.leadDetailAction as "pause" | "resume" | "cancel", button));
  });
  const failureDialog = qs<HTMLDialogElement>("#leadTaskFailureDialog");
  const closeFailureDialog = qs<HTMLButtonElement>("#leadTaskFailureClose");
  if (failureDialog && closeFailureDialog) closeFailureDialog.onclick = () => failureDialog.close();
  syncLeadTaskDetailClock(qs<HTMLElement>(".view.active")?.id === "lead-task-detail");
  if (job.backendRunId && qs<HTMLElement>(".view.active")?.id === "lead-task-detail") {
    void startLeadTaskEventStream(job);
  }
}

export function openLeadTaskDetail(job: LeadFinderJob) {
  activeLeadFinderJobId = job.id;
  activateNavView("lead-task-detail", () => {
    renderLeadTaskDetail();
    void startLeadTaskEventStream(job);
  });
  void Promise.all([
    loadLeadTaskPendingCandidates(job),
    refreshLeadFinderOpportunities()
  ]).then(() => {
    if (activeLeadFinderJobId === job.id) renderLeadTaskDetail();
  });
}

export async function transitionLeadFinderRun(
  job: LeadFinderJob,
  action: "pause" | "resume" | "cancel",
  button: HTMLButtonElement
) {
  if (!job.backendRunId || !job.backendRunRevision) return;
  const original = button.textContent || "";
  button.disabled = true;
  button.textContent = action === "pause" ? "暂停中" : action === "resume" ? "恢复中" : "取消中";
  try {
    const path = job.superSearchMissionId
      ? `/api/prospect-super-search/${encodeURIComponent(job.superSearchMissionId)}/${action}`
      : `/api/prospect-runs/${encodeURIComponent(job.backendRunId)}/${action}`;
    const revision = job.superSearchMissionId ? job.superSearchRevision : job.backendRunRevision;
    await api(path, {
      method: "POST",
      headers: { "If-Match": `"${job.superSearchMissionId || job.backendRunId}:${revision}"` },
      body: JSON.stringify({
        reason: action === "pause" ? "用户从获客任务队列暂停" : action === "resume" ? "用户从获客任务队列恢复" : "用户从获客任务队列取消"
      })
    });
    await loadProspectRuns(false);
    toast(action === "pause" ? "获客任务已暂停" : action === "resume" ? "获客任务已恢复" : "获客任务已取消");
  } catch (error) {
    await loadProspectRuns(true);
    toast(error instanceof Error ? error.message : "任务状态变更失败", "error");
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

export function renderLeadFinderSearchLinks() {
  const box = qs<HTMLElement>("#leadFinderSearchLinks");
  if (!box) return;
  const keywords = qs<HTMLInputElement>("#leadProductKeywords")?.value.trim() || "product supplier";
  const countries = (qs<HTMLInputElement>("#leadCountries")?.value.trim() || "Germany").split(/,|，/).map((item) => item.trim()).filter(Boolean).slice(0, 3);
  const industries = (qs<HTMLInputElement>("#leadIndustryInput")?.value.trim() || "").split(/,|，/).map((item) => item.trim()).filter(Boolean).slice(0, 2);
  const customerTypeValue = qs<HTMLSelectElement>("#leadCustomerTypes")?.value || "*";
  const customerType = customerTypeValue === "*" ? "" : customerTypeValue.split("/")[1]?.trim() || customerTypeValue;
  const exclude = (qs<HTMLInputElement>("#leadExcludeKeywords")?.value.trim() || "").split(/,|，/).map((item) => item.trim()).filter(Boolean).map((item) => `-${item}`).join(" ");
  // 免费搜索入口：读取用户勾选的平台开关
  const enabledSources = qsa<HTMLButtonElement>(".lead-entry-chip.active").map((item) => item.dataset.leadEntry || "google");
  const activeSources = enabledSources.length ? enabledSources : ["google"];
  const countryList = countries.length ? countries : ["Germany", "UK", "Turkey"];
  const industryText = industries.length ? industries.join(" ") : "";
  const sourceTemplates: Record<string, { label: string; query: (country: string) => string }> = {
    google: { label: "Google/Web", query: (country) => `${keywords} ${industryText} ${customerType} ${country} company website ${exclude}` },
    alibaba: { label: "Alibaba询盘", query: (country) => `site:alibaba.com/rfq ${keywords} ${industryText} ${country} buyer inquiry ${exclude}` },
    madein: { label: "Made-in-China询盘", query: (country) => `site:made-in-china.com ${keywords} ${industryText} ${country} sourcing request buyer ${exclude}` },
    globalsources: { label: "Global Sources", query: (country) => `site:globalsources.com ${keywords} ${industryText} ${country} buyer request ${exclude}` },
    europages: { label: "Europages", query: (country) => `site:europages.com ${keywords} ${industryText} ${customerType} ${country} ${exclude}` }
  };
  const rows = countryList.flatMap((country) => activeSources.map((source) => {
    const template = sourceTemplates[source] || sourceTemplates.google;
    const query = template.query(country).replace(/\s+/g, " ").trim();
    const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    return `<a href="${url}" target="_blank" rel="noreferrer"><b>${escapeHtml(template.label)}</b><span>${escapeHtml(query)}</span></a>`;
  })).slice(0, 6);
  box.innerHTML = rows.length ? rows.join("") : `<span class="empty-inline">勾选上方“免费搜索入口”后生成检索链接。</span>`;
}

export function collectLeadFinderRows() {
  qsa<HTMLTableRowElement>("#leadFinderResultRows tr[data-lead-id]").forEach(syncLeadRowFields);
  return currentLeadFinderResults()
    .filter((item) => item.selected)
    .map((item) => ({
      id: item.id,
      company: item.company,
      business: item.business,
      country: item.country,
      website: item.website,
      contact: item.contact,
      contactInfo: item.contactInfo,
      description: item.description,
      source: item.source,
      sourceLabel: item.sourceLabel
    }))
    .filter((item) => item.company && item.website);
}

export function renderLeadFinderDetail(item?: WebsiteOpportunity) {
  const box = qs<HTMLElement>("#leadFinderDetail");
  if (!box) return;
  if (!item) {
    box.innerHTML = "";
    return;
  }
  const score = leadFinderScore(item);
  const duplicate = leadFinderDuplicateState(item);
  const domain = websiteDomain(item.website);
  const owner = item.ownerId ? ownerName(item.ownerId) : (state.user?.name || "当前账号");
  const externalId = item.id || `website_${domain}`;
  const status = prospectStatusMeta(item);
  const evidence = item.sourceEvidence || [];
  const report = item.verificationReport;
  const websiteProbe = latestWebsiteProbe(item);
  const contactDisplay = websiteContactDisplay(item);
  const controlledWebsiteAccess = Boolean(
    websiteProbe || report?.accessMode === "controlled_probe"
  );
  const readonly = item.status === "synced" ? "disabled" : "";
  const canResearch = !item.ownerId || item.ownerId === state.user?.id;
  const reportChecks = report?.checks?.length
    ? report.checks.map((entry) => {
      const meta = verificationCheckMeta(entry.status);
      return `
        <div class="lead-report-check">
          <div><b>${escapeHtml(leadFinderDisplayText(entry.label))}</b>${badge(meta.label, meta.tone)}</div>
          <p>${escapeHtml(leadFinderDisplayText(entry.summary))}</p>
          <small>${escapeHtml(leadFinderDisplayText(entry.source || "待补充来源"))} · ${escapeHtml(entry.checkedAt ? formatTime(entry.checkedAt) : "时间待确认")}</small>
        </div>
      `;
    }).join("")
    : `<div class="lead-report-empty">校验报告待刷新，请重新执行搜索或刷新清单。</div>`;
  const evidenceHtml = evidence.length
    ? evidence.map((entry, index) => {
      const sourceUrl = normalizeWebsiteLink(entry.sourceUrl || entry.officialWebsite);
      const fetchedAt = entry.fetchedAt ? formatTime(entry.fetchedAt) : "时间待确认";
      const matched = entry.matchedFields?.length ? entry.matchedFields.join("、") : "企业基础信息";
      return `
        <div class="lead-evidence-row">
          <div>
            <b>${escapeHtml(entry.providerId || item.sourceLabel || item.source || `来源 ${index + 1}`)}</b>
            <small>${escapeHtml(fetchedAt)} · 命中 ${escapeHtml(matched)}</small>
          </div>
          <p>${escapeHtml(entry.evidenceSummary || "公开来源记录，需人工复核。")}</p>
          ${sourceUrl !== "#" ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer">打开原始来源</a>` : ""}
        </div>
      `;
    }).join("")
    : `
      <div class="lead-evidence-row">
        <div><b>${escapeHtml(item.sourceLabel || item.source || "链接登记")}</b><small>当前候选暂无结构化 Provider 证据</small></div>
        <p>${websiteProbe ? "系统已完成官网公开资料核验；执行过程与结果见下方核验记录。" : "官网公开资料尚待补全。请等待后台处理或由业务员人工核对企业主体、业务范围和联系方式。"}</p>
        ${item.website ? `<a href="${escapeHtml(normalizeWebsiteLink(item.website))}" target="_blank" rel="noreferrer">人工打开参考链接</a>` : ""}
      </div>
    `;
  box.innerHTML = `
    <div class="lead-verification-drawer-head">
      <div>
        <span class="lead-verification-kicker">候选校验报告</span>
        <h2>${escapeHtml(item.company)}</h2>
        <p>${escapeHtml(item.country || "国家待确认")} · ${escapeHtml(domain || "官网待补")} · ${escapeHtml(item.business || "业务待维护")}</p>
      </div>
      <button class="btn icon-only" id="leadFinderVerificationClose" type="button" title="关闭">×</button>
    </div>
    ${renderProspectLookupDiagnosis(item)}
    <section class="lead-report-summary">
      <div class="lead-report-level">
        ${badge(report?.level || "L0", verificationLevelTone(report?.level))}
        <div><b>${escapeHtml(report?.levelLabel || "报告待生成")}</b><small>${escapeHtml(report?.generatedAt ? `生成于 ${formatTime(report.generatedAt)}` : "刷新后生成")}</small></div>
      </div>
      ${badge(controlledWebsiteAccess ? "官网资料已核验" : "官网资料待补全", controlledWebsiteAccess ? "amber" : "green")}
      <p>${escapeHtml(report?.conclusion || "当前仅展示候选资料，企业真实性和联系方式需要人工确认。")}</p>
      <div class="lead-report-policy"><b>资料范围</b><span>${controlledWebsiteAccess ? "仅核验境外 HTTPS 官网中的公开企业资料与业务联系方式，不处理受限内容，也不保存原始页面内容。" : "当前仅完成官网链接登记，公开资料尚待补全。"}</span></div>
    </section>
    ${renderProspectScorecard(item)}
    ${renderLeadSearchReportPanel(item)}
    ${renderExtractedContactsPanel(item)}
    <section class="lead-report-checks">
      <div class="lead-evidence-head"><span>校验检查</span><b>${report?.checks?.length || 0} 项</b></div>
      ${reportChecks}
    </section>
    ${renderWebsiteDiscoveryPanel(item)}
    ${renderWebsiteProbePanel(item, "leadFinderWebsiteProbeButton")}
    <div class="lead-profile-head">
      <div><h3>人工核验资料</h3><p>人工修正会保存到当前团队候选记录</p></div>
      <div class="lead-profile-score" title="行动优先级">${score}</div>
    </div>
    <div class="lead-verification-grid">
      <label><span>公司</span><input id="leadFinderDetailCompany" value="${escapeHtml(item.company)}" ${readonly}></label>
      <label><span>官网</span><input id="leadFinderDetailWebsite" value="${escapeHtml(item.website)}" ${readonly}></label>
      <label><span>业务方向</span><input id="leadFinderDetailBusiness" value="${escapeHtml(item.business)}" ${readonly}></label>
      <label><span>国家/地区</span><input id="leadFinderDetailCountry" value="${escapeHtml(item.country)}" ${readonly}></label>
      <label><span>联系人</span><input id="leadFinderDetailContact" value="${escapeHtml(item.contact)}" ${readonly}></label>
      <label><span>联系方式</span><input id="leadFinderDetailContactInfo" value="${escapeHtml(item.contactInfo)}" ${readonly}></label>
      <label class="full"><span>核验说明</span><textarea id="leadFinderDetailDescription" ${readonly}>${escapeHtml(item.description || "")}</textarea></label>
    </div>
    <div class="lead-detail-stack">
      <div class="lead-detail-card"><span>ICP 判断</span><b>${item.scorecard?.icpMatch.status === "verified" ? `已通过正式 ICP 评估（${item.scorecard.icpMatch.score}）` : `未通过正式 ICP 门禁（${item.scorecard?.icpMatch.score || 0}）`}</b></div>
      <div class="lead-detail-card"><span>联系方式</span><b title="${escapeHtml(contactDisplay.detail)}">${escapeHtml(contactDisplay.value)}</b></div>
      <div class="lead-detail-card"><span>来源与外部编号</span><b>${escapeHtml(item.sourceLabel || item.source || "链接登记")} · ${escapeHtml(externalId)} · ${evidence.length || 1} 个核验入口</b></div>
      <div class="lead-detail-card"><span>重复与归属</span><b>${badge(duplicate.text, duplicate.tone)} ${escapeHtml(owner)}</b></div>
      <div class="lead-detail-card"><span>行动优先级</span><b>${badge(item.parseMode === "reference" ? "链接登记" : item.parseMode === "ai" ? "AI辅助" : "规则归纳", item.parseMode === "ai" ? "green" : "")} ${badge(`${score}分`, score >= 76 ? "green" : score >= 60 ? "amber" : "gray")} · AI 结论不作为事实门禁</b></div>
      <div class="lead-detail-card"><span>当前状态与下一步</span><b>${badge(status.label, status.tone)} ${escapeHtml(status.action)}</b></div>
    </div>
    <div class="lead-evidence-section">
      <div class="lead-evidence-head"><span>来源证据</span><b>${evidence.length ? `${evidence.length} 条证据记录` : "官网人工核验"}</b></div>
      ${evidenceHtml}
    </div>
    <section class="lead-report-checks">
      <div class="lead-evidence-head"><span>AI 背调</span><b>联网证据 + 本库资料</b></div>
      <div id="leadFinderResearchResult" class="prospect-research-body">正在读取背调记录…</div>
      ${canResearch ? `<div class="prospect-action-row">
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#4a5a70">执行方式
          <select id="leadFinderResearchSourceSelect" class="engine-source-select" title="选择这次背调由谁执行"></select>
        </label>
        <button class="btn primary" id="leadFinderResearchButton">一键背调</button>
      </div>` : `<small class="prospect-research-note">该候选归属其他业务员，仅可查看。</small>`}
      ${canResearch ? `<div class="prospect-action-row" style="margin-top:-6px"><button class="btn" id="leadFinderWriteEmailButton">用本机 CLI 写开发信</button><small class="prospect-research-note">跳到搜客清单并自动按 CLI 口径生成草稿</small></div>` : ""}
    </section>
    <div class="lead-detail-actions">
      ${item.status !== "synced" ? `<button class="btn" id="leadFinderDetailSaveButton">保存核验资料</button>` : ""}
      ${canSelectLeadFinderItem(item) ? `<button class="btn primary" id="leadFinderDetailShortlistButton">加入搜客清单</button>` : ""}
      ${item.shortlistedAt && item.status !== "synced" ? `<button class="btn primary" id="leadFinderDetailOpenShortlistButton">去搜客清单</button>` : ""}
      ${item.status === "synced" && item.leadId ? `<button class="btn primary" id="leadFinderDetailOpenLeadButton">查看线索</button>` : ""}
    </div>
  `;
  qs<HTMLButtonElement>("#leadFinderVerificationClose", box)?.addEventListener("click", closeLeadFinderVerificationDrawer);
  qsa<HTMLButtonElement>("[data-website-source-config]", box).forEach((button) => {
    button.addEventListener("click", () => openLeadSourceCenter(button.dataset.websiteSourceConfig || ""));
  });
  qs<HTMLButtonElement>("#leadFinderWebsiteProbeButton", box)?.addEventListener("click", (event) => {
    void startWebsiteProbe(item, event.currentTarget as HTMLButtonElement);
  });
  qs<HTMLButtonElement>("#prospectContactEnrichmentButton", box)?.addEventListener("click", (event) => {
    void startContactEnrichment(item, event.currentTarget as HTMLButtonElement);
  });
  qs<HTMLButtonElement>("#leadFinderDetailSaveButton", box)?.addEventListener("click", (event) => {
    void saveLeadFinderVerification(item, event.currentTarget as HTMLButtonElement);
  });
  qs<HTMLButtonElement>("#leadFinderDetailShortlistButton", box)?.addEventListener("click", (event) => {
    void shortlistLeadFinderRows(event.currentTarget as HTMLButtonElement, [item.id]);
  });
  qs<HTMLButtonElement>("#leadFinderDetailOpenShortlistButton", box)?.addEventListener("click", () => {
    closeLeadFinderVerificationDrawer();
    state.selectedProspectId = item.id;
    activateNavView("prospect-list", () => {
      renderProspectList();
    });
  });
  qs<HTMLButtonElement>("#leadFinderDetailOpenLeadButton", box)?.addEventListener("click", () => {
    void openProspectLead(item);
  });
  qs<HTMLButtonElement>("#leadFinderResearchButton", box)?.addEventListener("click", (event) => {
    const source = (qs<HTMLSelectElement>("#leadFinderResearchSourceSelect", box)?.value || effectiveResearchSource()) as ResearchEngineSource;
    void runProspectBackgroundResearch(item, event.currentTarget as HTMLButtonElement, qs<HTMLElement>("#leadFinderResearchResult"), source);
  });
  fillProspectResearchSourceSelect(box, "leadFinderResearchSourceSelect");
  // 抽屉直达开发信：切到搜客清单选中该候选，写信区按 CLI 口径自动生成
  qs<HTMLButtonElement>("#leadFinderWriteEmailButton", box)?.addEventListener("click", () => {
    closeLeadFinderVerificationDrawer();
    state.selectedProspectId = item.id;
    activateNavView("prospect-list", () => {
      renderProspectList();
      const select = qs<HTMLSelectElement>("#prospectMailSourceSelect");
      if (select) select.value = "cli";
      const workspace = qs<HTMLDetailsElement>("#prospectMailWorkspace");
      if (workspace) workspace.open = true;
      qs<HTMLButtonElement>("#prospectGenerateMailButton")?.click();
    });
  });
  const drawerResearchBox = qs<HTMLElement>("#leadFinderResearchResult");
  if (prospectResearchRunning(item) && drawerResearchBox) {
    drawerResearchBox.innerHTML = `${cliWaitPanelHtml("research", "本机 CLI")}
      <p class="research-progress-note">正在调研 ${escapeHtml(item.company)}，完成后自动显示证据卡…</p>`;
    startCliWaitTicker("research");
  } else {
    void loadProspectResearchHistory(item, drawerResearchBox);
  }
}
