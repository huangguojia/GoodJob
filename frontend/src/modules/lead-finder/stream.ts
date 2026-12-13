/**
 * 线索工作台 · 任务事件流
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { leadFinderJobs, loadProspectRuns, state } from "../../prototype-api";
import { type LeadFinderJob, type LeadTaskStreamLog, type ProspectLiveEventApiRecord, type ProspectRunApiStatus } from "../models";
import { primaryLeadFinderLiveJob } from "../prospecting";
import { leadFinderDisplayText, leadFinderStreamCursors, qs } from "../shared";
import { api } from "../ui";
import { prospectRunStatusLabel, prospectRunTerminalStatuses, refreshLeadFinderOpportunities, renderLeadFinderLiveOverview, stopLeadFinderRunPolling, syncLeadFinderRunPolling } from "./jobs";
import { activeLeadFinderJobId, renderLeadTaskStream, syncLeadTaskStreamStateUi } from "./detail";

let leadFinderStreamAbort: AbortController | null = null;

export let leadFinderStreamRunId = "";

export let leadFinderStreamConnected = false;

let leadFinderStreamRefreshTimer = 0;

let leadFinderOpportunityRefreshPending = false;

function leadTaskLiveEventPhases(event: ProspectLiveEventApiRecord, providerName: string): string[] {
  const sourceLabel = providerName || "数据源";
  const pageLimit = Number(event.metrics.pageLimit || 0);
  const pageSequence = Number(event.metrics.pageSequence || 0);
  const accepted = Number(event.metrics.acceptedCount || 0);
  const raw = Number(event.metrics.rawCount || 0);
  const copy: Record<string, string[]> = {
    "execution.claimed": [
      `正在领取 ${sourceLabel} 执行任务`,
      "正在加载数据源凭据与限额",
      "正在建立检索连接"
    ],
    "attempt.claimed": [
      `正在领取 ${sourceLabel} 执行任务`,
      "正在准备检索参数"
    ],
    "execution.request_started": [
      `已向 ${sourceLabel} 发出请求，等待返回`,
      "正在等待数据源响应",
      "正在保持执行租约心跳"
    ],
    "attempt.request_started": [
      `已向 ${sourceLabel} 发出请求，等待返回`,
      "正在等待数据源响应"
    ],
    "execution.page_accepted": [
      `正在验收 ${sourceLabel} 返回的数据页`,
      "正在解析原始条目并校验有效性",
      "正在与候选池去重比对"
    ],
    "page.persisted": [
      pageSequence ? `第 ${pageSequence} 页已保存：原始 ${raw} · 接受 ${accepted}` : `正在保存 ${sourceLabel} 数据页`,
      accepted > 0 ? `已入库 ${accepted} 条有效条目，继续检索下一页` : "本页暂无有效条目，继续检索",
      pageLimit ? `检索持续推进中（上限 ${pageLimit} 页）` : "正在检索下一页"
    ],
    "candidate.persisted": [
      "候选已写入候选池",
      "正在继续累积有效候选"
    ],
    "candidate.rejected": [
      "候选未通过校验，已记录原因",
      "正在继续处理后续条目"
    ],
    "cell.planned": [
      "查询单元已规划完成，等待领取",
      "正在排队等待数据源执行"
    ],
    "mission.ai_planning_started": [
      "AI 正在生成查询矩阵",
      "正在校验市场与语言覆盖缺口",
      "正在生成查询单元"
    ],
    "run.started": [
      "任务开始执行，正在分发数据源",
      "正在并行推进各查询单元"
    ]
  };
  return copy[event.type] || [];
}

export function leadTaskLiveEventLog(event: ProspectLiveEventApiRecord): LeadTaskStreamLog {
  const providerId = typeof event.metrics.providerId === "string"
    ? event.metrics.providerId
    : "";
  const source = providerId
    ? state.leadProviders.find((item) => item.id === providerId)?.name || providerId
    : event.stage === "deep_mining" ? "深挖"
      : event.entityType === "run" ? "任务"
      : event.entityType === "mission" ? "超级搜客"
        : event.entityType === "query_cell" ? "查询单元"
          : event.entityType === "candidate" ? "候选"
            : "执行器";
  let result = event.status || "已记录";
  if (event.type === "page.persisted") {
    result = `接受 ${Number(event.metrics.acceptedCount || 0)} / 原始 ${Number(event.metrics.rawCount || 0)}`;
  } else if (event.type === "candidate.persisted") {
    result = "已入候选池";
  } else if (event.type === "candidate.rejected") {
    result = "未入池";
  } else if (event.type.startsWith("run.")) {
    result = prospectRunStatusLabel(event.status as ProspectRunApiStatus);
  } else if (event.type === "cell.completed") {
    result = `${Number(event.metrics.candidateCount || 0)} 候选`;
  } else if (event.type.startsWith("attempt.")) {
    result = event.failureCode ? event.retryable ? "失败，可重试" : "失败" : "请求已结算";
  } else if (event.type === "mission.deep_evidence_found") {
    result = `${Number(event.metrics.evidenceCount || 0)} 条证据`;
  } else if (event.type === "mission.deep_relation_found") {
    result = `${Number(event.metrics.relationCount || 0)} 条关系`;
  } else if (event.type.startsWith("mission.deep_")) {
    result = event.type.endsWith("completed") ? "已归档" : "研究中";
  } else if (event.type === "mission.ai_planning_started") {
    result = "规划中";
  } else if (event.type === "mission.ai_planning_completed") {
    result = "已完成";
  } else if (event.type === "mission.ai_planning_fallback") {
    result = "规则已接管";
  }
  const failed = Boolean(event.failureCode)
    || ["failed", "rejected", "request_outcome_unknown"].includes(event.status);
  const gained = event.type === "candidate.persisted"
    || Number(event.metrics.acceptedCount || 0) > 0
    || Number(event.metrics.candidateCount || 0) > 0;
  const shardDetail = (() => {
    if (event.entityType !== "shard") return "";
    const providerName = typeof event.metrics.providerId === "string" && event.metrics.providerId
      ? state.leadProviders.find((item) => item.id === event.metrics.providerId)?.name || event.metrics.providerId
      : "";
    const parts = [
      providerName ? `数据源 ${providerName}` : "",
      Number(event.metrics.shardTotal || 0) > 0 ? `分片 ${Number(event.metrics.shardPosition || 0)}/${Number(event.metrics.shardTotal)}` : "",
      Number(event.metrics.pageLimit || 0) > 0 ? `限 ${Number(event.metrics.pageLimit)} 页 / ${Number(event.metrics.resultLimit || 0)} 条` : ""
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : `分片 ${event.entityId}`;
  })();
  return {
    key: `feed:${event.id}`,
    at: event.occurredAt,
    source,
    title: shardDetail
      ? leadFinderDisplayText(event.message.split("：")[0])
      : leadFinderDisplayText(event.message),
    detail: event.failureCode
      ? `${event.failureCode}${event.retryable ? " · 系统允许重试" : " · 不自动重试"}`
      : event.stage === "deep_mining"
        ? `候选级证据图谱 · ${event.entityId}`
        : shardDetail || `${event.stage} · ${event.entityType} ${event.entityId}`,
    result,
    tone: failed ? "is-failed" : gained ? "is-gain" : event.retryable ? "is-review" : "",
    phases: leadTaskLiveEventPhases(
      event,
      typeof event.metrics.providerId === "string" && event.metrics.providerId
        ? state.leadProviders.find((item) => item.id === event.metrics.providerId)?.name || event.metrics.providerId
        : ""
    )
  };
}

export function stopLeadTaskEventStream(enablePolling = true) {
  leadFinderStreamAbort?.abort();
  leadFinderStreamAbort = null;
  leadFinderStreamRunId = "";
  leadFinderStreamConnected = false;
  if (leadFinderStreamRefreshTimer) window.clearTimeout(leadFinderStreamRefreshTimer);
  leadFinderStreamRefreshTimer = 0;
  if (enablePolling) syncLeadFinderRunPolling();
}

function scheduleLeadTaskEventRefresh(event: ProspectLiveEventApiRecord) {
  const job = leadFinderJobs.find((item) => item.backendRunId === event.runId);
  if (["page.persisted", "candidate.persisted", "candidate.rejected"].includes(event.type)) {
    leadFinderOpportunityRefreshPending = true;
  }
  if (job && event.type === "candidate.persisted" && event.entityType === "candidate" && event.entityId) {
    job.resultIds = [...new Set([...(job.resultIds || []), event.entityId])];
    job.resultCount = Math.max(job.resultCount, job.resultIds.length);
    if (job.incrementalStats) job.incrementalStats.newCount = Math.max(job.incrementalStats.newCount, job.resultIds.length);
    if (job.cleaningReport) job.cleaningReport.summary.candidateCount = Math.max(job.cleaningReport.summary.candidateCount, job.resultIds.length);
  }
  if (job && event.progress !== null) job.progress = event.progress;
  if (job && activeLeadFinderJobId === job.id) {
    renderLeadTaskStream(job);
    syncLeadTaskStreamStateUi();
  }
  if (job && primaryLeadFinderLiveJob()?.id === job.id && qs<HTMLElement>(".view.active")?.id === "lead-finder") {
    renderLeadFinderLiveOverview();
  }
  if (leadFinderStreamRefreshTimer) return;
  leadFinderStreamRefreshTimer = window.setTimeout(() => {
    leadFinderStreamRefreshTimer = 0;
    const refreshOpportunities = leadFinderOpportunityRefreshPending;
    leadFinderOpportunityRefreshPending = false;
    void (async () => {
      await loadProspectRuns(true);
      if (refreshOpportunities) await refreshLeadFinderOpportunities();
    })();
  }, 350);
}

async function consumeLeadTaskEventStream(
  response: Response,
  onEvent: (event: ProspectLiveEventApiRecord) => void
) {
  if (!response.body) throw new Error("当前浏览器不支持流式任务事件");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const consume = (block: string) => {
    const eventName = block.split("\n").find((line) => line.startsWith("event:"))?.slice(6).trim() || "message";
    if (eventName !== "prospect") return;
    const dataText = block.split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!dataText) return;
    onEvent(JSON.parse(dataText) as ProspectLiveEventApiRecord);
  };
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/gu, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      consume(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
    }
    if (done) break;
  }
  if (buffer.trim()) consume(buffer.trim());
}

export async function startLeadTaskEventStream(job: LeadFinderJob) {
  const runId = job.backendRunId;
  if (!runId || !state.user) return;
  if (leadFinderStreamRunId === runId && leadFinderStreamAbort) return;
  stopLeadTaskEventStream(false);
  const controller = new AbortController();
  leadFinderStreamAbort = controller;
  leadFinderStreamRunId = runId;
  const cursor = leadFinderStreamCursors.get(runId) || "0";
  try {
    const response = await fetch(`/api/prospect-runs/${encodeURIComponent(runId)}/events/stream`, {
      method: "GET",
      credentials: "same-origin",
      headers: cursor !== "0" ? { "Last-Event-ID": cursor } : {},
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`实时事件连接失败：HTTP ${response.status}`);
    if (leadFinderStreamAbort !== controller) return;
    leadFinderStreamConnected = true;
    stopLeadFinderRunPolling();
    syncLeadTaskStreamStateUi();
    renderLeadFinderLiveOverview();
    await consumeLeadTaskEventStream(response, (event) => {
      if (leadFinderStreamAbort !== controller || event.runId !== runId) return;
      const current = leadFinderJobs.find((item) => item.backendRunId === runId);
      if (!current) return;
      current.liveEvents ||= [];
      if (!current.liveEvents.some((item) => item.id === event.id)) {
        current.liveEvents.push(event);
        current.liveEvents.sort((left, right) => left.sequence - right.sequence);
        if (current.liveEvents.length > 500) current.liveEvents.splice(0, current.liveEvents.length - 500);
      }
      leadFinderStreamCursors.set(runId, event.id);
      scheduleLeadTaskEventRefresh(event);
    });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError") && leadFinderStreamAbort === controller) {
      console.warn("[prospect-events]", error);
    }
  } finally {
    if (leadFinderStreamAbort !== controller) return;
    leadFinderStreamAbort = null;
    leadFinderStreamRunId = "";
    leadFinderStreamConnected = false;
    await loadProspectRuns(true);
    syncLeadFinderRunPolling();
    renderLeadFinderLiveOverview();
    const current = leadFinderJobs.find((item) => item.backendRunId === runId);
    if (current && !prospectRunTerminalStatuses.has(current.backendRunStatus || "queued")
      && ["lead-finder", "lead-task-detail"].includes(qs<HTMLElement>(".view.active")?.id || "")
      && (qs<HTMLElement>(".view.active")?.id === "lead-finder" || activeLeadFinderJobId === current.id)) {
      window.setTimeout(() => void startLeadTaskEventStream(current), 1_500);
    }
  }
}

export function syncLeadFinderLiveTransport(view = qs<HTMLElement>(".view.active")?.id || "") {
  if (document.hidden || !state.user || !["lead-finder", "lead-task-detail"].includes(view)) {
    stopLeadTaskEventStream(false);
    return;
  }
  const job = view === "lead-task-detail"
    ? leadFinderJobs.find((item) => item.id === activeLeadFinderJobId) || null
    : primaryLeadFinderLiveJob();
  if (view === "lead-finder") renderLeadFinderLiveOverview();
  if (!job?.backendRunId || prospectRunTerminalStatuses.has(job.backendRunStatus || "queued")) {
    if (leadFinderStreamAbort) stopLeadTaskEventStream(true);
    else syncLeadFinderRunPolling();
    return;
  }
  void startLeadTaskEventStream(job);
}
