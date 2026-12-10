/**
 * 搜客 · 任务实时状态
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { leadFinderJobs } from "../../prototype-api";
import { type LeadFinderJob, type LeadFinderSourceStat } from "../models";
import { qs } from "../shared";
import { leadFinderStreamConnected, leadFinderStreamRunId } from "../lead-finder";
import { currentLeadFinderSources } from "./super-search";

export function buildLeadFinderJobDetails(resultIds: string[] = []) {
  const product = qs<HTMLInputElement>("#leadProductKeywords")?.value.trim() || "未填写产品";
  const countries = qs<HTMLInputElement>("#leadCountries")?.value.trim() || "未填写市场";
  const industry = qs<HTMLInputElement>("#leadIndustryInput")?.value.trim() || "未填写行业";
  const customerTypeValue = qs<HTMLSelectElement>("#leadCustomerTypes")?.value || "*";
  const customerType = customerTypeValue === "*" ? "全部客户类型" : customerTypeValue;
  const sourceText = currentLeadFinderSources().join("、") || "默认公开源";
  const lines = [
    `产品：${product}`,
    `市场：${countries}`,
    `行业：${industry}`,
    `客户类型：${customerType}`,
    `渠道：${sourceText}`
  ];
  if (resultIds.length) lines.unshift(`本次已搜到 ${resultIds.length} 条候选，展开可查看公司、国家和官网。`);
  return lines;
}

export function leadFinderJobStatusText(job: LeadFinderJob) {
  if (["done", "partial", "failed", "cancelled"].includes(job.status)) return "已结束";
  if (job.status === "paused") return "已暂停";
  if (job.status === "needs_input" || job.status === "ready") return "等待中";
  return "执行中";
}

export function leadFinderJobStatusTone(job: LeadFinderJob) {
  if (["done", "partial", "failed", "cancelled"].includes(job.status)) return "";
  if (job.status === "paused") return "amber";
  if (job.status === "needs_input") return "amber";
  if (job.status === "running") return "blue";
  return "";
}

export function isLeadFinderJobTerminal(job: LeadFinderJob) {
  return ["done", "partial", "failed", "cancelled"].includes(job.status);
}

export function primaryLeadFinderLiveJob() {
  const active = leadFinderJobs.find((job) => ["running", "paused", "needs_input", "ready"].includes(job.status));
  return active || leadFinderJobs[0] || null;
}

export function leadFinderLiveStage(job: LeadFinderJob) {
  const phases = job.processPhases || [];
  const current = phases.find((phase) => phase.status === "running")
    || phases.find((phase) => ["failed", "blocked", "partial"].includes(phase.status))
    || [...phases].reverse().find((phase) => phase.status === "succeeded");
  if (current) return { name: current.name, result: current.result };
  if (job.superSearchRound) return {
    name: `超级搜索第 ${job.superSearchRound}/${job.superSearchMaxRounds || job.superSearchRound} 轮`,
    result: job.progressValue || "等待当前轮次回传"
  };
  return {
    name: ["done", "partial", "failed", "cancelled"].includes(job.status) ? "任务已结束" : "正在建立搜索任务",
    result: job.progressValue || job.subtitle
  };
}

export function leadFinderLiveElapsed(job: LeadFinderJob) {
  if (["done", "partial", "failed", "cancelled"].includes(job.status)) return job.elapsedText;
  const startedAt = new Date(job.createdAt).getTime();
  if (!Number.isFinite(startedAt)) return job.elapsedText;
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours ? `${hours} 小时 ` : ""}${minutes} 分钟`;
}

function leadFinderWaitElapsed(value?: string) {
  const startedAt = new Date(value || "").getTime();
  if (!Number.isFinite(startedAt)) return "";
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

export function leadFinderSourceWaitText(source: LeadFinderSourceStat, job: LeadFinderJob) {
  const status = source.status || "queued";
  const candidateCount = Math.max(source.candidateCount || 0, job.resultIds?.length || 0);
  const waitStartedAt = source.updatedAt || source.createdAt || job.createdAt;
  const waited = leadFinderWaitElapsed(waitStartedAt);
  const waitedMs = Date.now() - new Date(waitStartedAt || "").getTime();
  const waitSuffix = waited ? ` · 已等待 ${waited}` : "";
  if (["queued", "running", "retry_scheduled", "pause_requested"].includes(status)
    && Number.isFinite(waitedMs)
    && waitedMs >= 130_000) {
    return source.id === "ai_search"
      ? `响应超时：AI 模型超过 2 分钟没有新返回，后台应结束本次调用。调整建议：检查 API Key、额度、Base URL 与模型联网能力，并减少单次结果数量${waitSuffix}`
      : `响应超时：数据源超过 2 分钟没有新返回，后台应结束本次调用。调整建议：检查数据源连接、限流状态，或减少同时启用的来源${waitSuffix}`;
  }
  if (status === "retry_scheduled") {
    return source.id === "ai_search"
      ? `模型服务限流或临时失败，等待自动重试${waitSuffix}`
      : `来源暂时不可用，等待自动重试${waitSuffix}`;
  }
  if (["queued", "pause_requested"].includes(status)) {
    return source.id === "ai_search"
      ? "AI 搜索正在等待空闲执行通道"
      : "正在等待空闲执行通道";
  }
  if (status === "running") {
    if (source.id === "ai_search") {
      return candidateCount
        ? `已有 ${candidateCount} 个候选先展示，AI 模型仍在补充${waitSuffix}`
        : `AI 模型正在生成候选${waitSuffix}`;
    }
    return candidateCount
      ? `已有 ${candidateCount} 个候选先展示，仍在等待该来源补充${waitSuffix}`
      : `正在等待来源返回${waitSuffix}`;
  }
  if (status === "failed") return source.error || "来源执行失败，可在失败报文中查看原因";
  return "";
}

export function leadFinderWaitState(job: LeadFinderJob) {
  if (isLeadFinderJobTerminal(job) || job.status === "paused") return null;
  const planningEvent = [...(job.liveEvents || [])].reverse().find((event) =>
    ["mission.ai_planning_started", "mission.ai_planning_completed", "mission.ai_planning_fallback"].includes(event.type)
  );
  if (planningEvent?.type === "mission.ai_planning_started") {
    const waited = leadFinderWaitElapsed(planningEvent.occurredAt);
    return {
      tone: "is-ai",
      title: job.resultIds?.length ? `已先展示 ${job.resultIds.length} 个候选，AI 正在规划下一轮` : "AI 正在规划下一轮搜索",
      detail: `${waited ? `AI 规划已等待 ${waited}；` : ""}其他来源结果和已入池客户会继续实时展示`
    };
  }
  const activeSources = (job.sourceStats || []).filter((source) =>
    ["queued", "running", "retry_scheduled", "pause_requested"].includes(source.status || "queued")
  );
  const aiSource = activeSources.find((source) => source.id === "ai_search");
  const source = aiSource || activeSources.find((item) => item.status === "retry_scheduled") || activeSources[0];
  if (!source) {
    return {
      tone: "is-queued",
      title: "正在分配搜索执行通道",
      detail: "任务不会阻塞页面，来源结果会在保存后立即出现"
    };
  }
  const detail = leadFinderSourceWaitText(source, job);
  return {
    tone: source.status === "retry_scheduled" ? "is-retry" : source.id === "ai_search" ? "is-ai" : "is-source",
    title: source.id === "ai_search"
      ? source.status === "queued" ? "AI 搜索正在排队" : source.status === "retry_scheduled" ? "AI 搜索准备重试" : "AI 模型响应中"
      : source.status === "retry_scheduled" ? `${source.name} 准备重试` : `等待 ${source.name} 返回`,
    detail
  };
}

export function leadFinderLiveTransportLabel(job: LeadFinderJob) {
  const live = leadFinderStreamConnected && leadFinderStreamRunId === job.backendRunId;
  if (live) return { text: "事实事件实时连接", tone: "is-live" };
  if (["done", "partial", "failed", "cancelled"].includes(job.status)) return { text: "任务记录已归档", tone: "" };
  if (!job.backendRunId) return { text: "本地解析自动更新", tone: "is-live" };
  return { text: "实时连接中断，5 秒自动刷新", tone: "is-fallback" };
}

export function scrollLeadFinderLiveToLatest() {
  const thread = qs<HTMLElement>("#leadFinderLiveOverview .lead-live-thread");
  const button = qs<HTMLButtonElement>("#leadFinderLiveOverview [data-lead-live-follow]");
  if (!thread) return;
  const previousBehavior = thread.style.scrollBehavior;
  thread.style.scrollBehavior = "auto";
  thread.dataset.follow = "true";
  thread.scrollTop = thread.scrollHeight;
  if (button) button.hidden = true;
  requestAnimationFrame(() => { thread.style.scrollBehavior = previousBehavior; });
}
