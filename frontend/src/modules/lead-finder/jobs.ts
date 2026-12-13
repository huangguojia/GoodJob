/**
 * 线索工作台 · 任务列表、运行状态与日程
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { confirmAction, createLeadFinderJob, leadFinderJobs, loadProspectRuns, renderLeadFinderResultView, renderProspectList, state } from "../../prototype-api";
import { type LeadFinderIncrementalStats, type LeadFinderJob, type LeadFinderSourceStat, type OrganizationIdentityConflictItem, type ProspectRunApiRecord, type ProspectRunApiStatus, type ProspectRunDetailApiResponse, type ProspectRunShardApiRecord, type ProspectScheduleApiRecord, type ProspectStrategySuggestionType, type ProspectSuperSearchMissionApi, type WebsiteOpportunity } from "../models";
import { buildLeadFinderJobDetails, buildProspectPoolRadarModel, currentLeadFinderTitle, isLeadFinderJobTerminal, leadFinderJobStatusText, leadFinderJobStatusTone, leadFinderLiveElapsed, leadFinderLiveStage, leadFinderLiveTransportLabel, leadFinderScore, leadFinderWaitState, openProspectPoolRadar, openProspectRadar, primaryLeadFinderLiveJob, prospectRadarActiveJobId, prospectRadarController, renderProspectPoolRadarMetrics, renderWebsiteOpportunities, syncProspectRadar, websiteDomain } from "../prospecting";
import { badge, escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { hasIamCapability } from "../auth";
import { dealMoney } from "../deals";
import { renderLeadFinder } from "../lead-sources";
import { activeLeadFinderJobId, leadTaskDetailDateTime, leadTaskDetailLogs, leadTaskDetailTime, openLeadTaskDetail, renderLeadTaskDetail, transitionLeadFinderRun } from "./detail";
import { openLeadFinderVerificationDrawer } from "./verify";
import { leadFinderStreamConnected } from "./stream";
import { scheduleWebsiteProbeRefresh } from "./probe";

let leadFinderRunPollTimer = 0;

export function renderLeadFinderLiveOverview() {
  const box = qs<HTMLElement>("#leadFinderLiveOverview");
  if (!box) return;
  const job = primaryLeadFinderLiveJob();
  if (!job) {
    box.innerHTML = `
      <div class="lead-live-empty">
        <div class="lead-live-empty-mark" aria-hidden="true">AI</div>
        <div>
          <span>搜客助手</span>
          <h2>从一份客户简报开始</h2>
          <p>任务启动后，检索、验证、清洗和候选入池会在这里按事实持续打印。</p>
          <div class="lead-live-empty-actions">
            <button class="lead-live-empty-action" type="button" data-lead-empty-start>新建搜客任务</button>
            <button class="lead-live-empty-action" type="button" data-lead-empty-cli data-permission="prospect.execute">CLI 获客</button>
            <button class="lead-radar-launch" type="button" data-lead-pool-radar><span aria-hidden="true">▶</span>${state.websiteOpportunities.length ? "回放候选池" : "打开全球雷达"}</button>
          </div>
        </div>
      </div>`;
    qs<HTMLButtonElement>("[data-lead-pool-radar]", box)?.addEventListener("click", () => void openProspectPoolRadar());
    return;
  }
  const pipeline = job.cleaningReport?.summary;
  const rawCount = pipeline?.providerRawCount ?? job.incrementalStats?.rawCount ?? 0;
  const cleaningCount = pipeline
    ? pipeline.providerInvalidCount + pipeline.providerDuplicateCount + pipeline.rejectedCount + pipeline.suppressedCount + pipeline.mergedCount
    : job.incrementalStats?.deduplicatedCount ?? 0;
  const candidateCount = pipeline?.candidateCount ?? job.incrementalStats?.newCount ?? job.resultCount ?? 0;
  const sourceCount = job.sourceStats?.length || job.channelCount;
  const settledSourceCount = (job.sourceStats || []).filter((source) =>
    ["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled", "success", "success_empty"].includes(source.status || "")
  ).length;
  const stage = leadFinderLiveStage(job);
  const waitState = leadFinderWaitState(job);
  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  const transport = leadFinderLiveTransportLabel(job);
  const allLogs = leadTaskDetailLogs(job);
  const logs = allLogs.slice(-12);
  const hiddenLogCount = Math.max(0, allLogs.length - logs.length);
  const lastUpdatedAt = logs[logs.length - 1]?.at || job.createdAt;
  const statusText = leadFinderJobStatusText(job);
  const terminal = isLeadFinderJobTerminal(job);
  const sourceFact = job.backendRunId
    ? `${settledSourceCount}/${sourceCount} 来源结束`
    : terminal
      ? `${candidateCount} 条链接已解析`
      : `${sourceCount} 个搜索入口`;
  const requestLines = (job.detailLines || [job.subtitle])
    .filter(Boolean)
    .slice(0, 5)
    .map((line) => line === "客户类型：*" ? "客户类型：全部客户类型" : line);
  const discoveries = (job.resultIds || [])
    .map((id) => state.websiteOpportunities.find((item) => item.id === id))
    .filter(Boolean) as WebsiteOpportunity[];
  const deepMining = job.deepMining;
  const activeDeepTask = deepMining?.tasks.find((item) => item.id === deepMining.activeTaskId)
    || [...(deepMining?.tasks || [])].reverse().find((item) => ["searching", "verifying", "completed"].includes(item.status));
  const activeDeepNode = activeDeepTask
    ? deepMining?.nodes.find((item) => item.id === activeDeepTask.nodeId)
    : undefined;
  const latestDeepEvidence = deepMining?.evidence[deepMining.evidence.length - 1];
  const previousThread = qs<HTMLElement>(".lead-live-thread", box);
  const previousConsole = qs<HTMLElement>(".lead-live-console", box);
  const sameJob = previousConsole?.dataset.leadLiveJobId === job.id;
  const previousScrollTop = sameJob ? previousThread?.scrollTop || 0 : 0;
  const wasFollowing = !sameJob
    || previousThread?.dataset.follow !== "false"
    || Boolean(previousThread && previousThread.scrollHeight - previousThread.scrollTop - previousThread.clientHeight < 72);
  const previousLastEventKey = sameJob ? previousThread?.dataset.lastEventKey || "" : "";
  const lastEventKey = logs[logs.length - 1]?.key || "";
  const hasNewEvent = Boolean(lastEventKey && lastEventKey !== previousLastEventKey);
  box.innerHTML = `
    <div class="lead-live-console" data-lead-live-job-id="${escapeHtml(job.id)}">
      <div class="lead-live-console-head">
        <div>
          <div class="lead-live-kicker"><span>${terminal ? "最近一次执行" : "当前任务"}</span><span class="lead-live-connection ${transport.tone}" id="leadFinderLiveConnection">${escapeHtml(transport.text)}</span></div>
          <div class="lead-live-title-line"><h2>${escapeHtml(job.title)}</h2>${terminal ? "" : badge(statusText, leadFinderJobStatusTone(job))}</div>
          <div class="lead-live-meta"><span>${job.superSearchMissionId ? "超级搜索" : "标准搜索"}</span><span>开始于 ${escapeHtml(leadTaskDetailDateTime(job.createdAt))}</span><span>已耗时 ${escapeHtml(leadFinderLiveElapsed(job))}</span><span>更新于 ${escapeHtml(leadTaskDetailTime(lastUpdatedAt))}</span></div>
        </div>
        <div class="lead-live-actions">
          <button class="lead-radar-launch" type="button" data-lead-live-radar><span aria-hidden="true">▶</span>${terminal ? "重新演示" : "实时回放"}</button>
          <button class="btn" type="button" data-lead-live-open>查看详情</button>
          ${job.backendRunId && job.backendRunStatus === "queued" ? `<button class="btn" type="button" data-lead-live-action="pause">暂停</button>` : ""}
          ${job.backendRunId && job.backendRunStatus === "paused" ? `<button class="btn primary" type="button" data-lead-live-action="resume">恢复</button>` : ""}
          ${job.backendRunId && ["queued", "paused"].includes(job.backendRunStatus || "") ? `<button class="btn danger" type="button" data-lead-live-action="cancel">取消</button>` : ""}
        </div>
      </div>
      <div class="lead-live-thread" role="log" tabindex="0" aria-label="任务执行动态" aria-live="polite" aria-relevant="additions text" data-follow="${wasFollowing ? "true" : "false"}" data-last-event-key="${escapeHtml(lastEventKey)}">
        <article class="lead-live-message is-request">
          <div class="lead-live-avatar" aria-hidden="true">你</div>
          <div class="lead-live-bubble">
            <div class="lead-live-message-meta"><b>本次搜索目标</b><time>${escapeHtml(leadTaskDetailTime(job.createdAt))}</time></div>
            <div class="lead-live-request-copy">${requestLines.map((line) => `<span>${escapeHtml(line)}</span>`).join("")}</div>
          </div>
        </article>
        <article class="lead-live-message is-assistant ${terminal ? "is-terminal" : "is-active"}">
          <div class="lead-live-avatar" aria-hidden="true">AI</div>
          <div class="lead-live-bubble">
            <div class="lead-live-message-meta"><b>${terminal ? "任务已结束" : escapeHtml(stage.name)}</b>${terminal ? "" : `<span>${progress}%</span>`}</div>
            ${terminal ? "" : `<p>${escapeHtml(stage.result || "等待事实回传")}</p>`}
            ${waitState ? `<div class="lead-live-wait-reason ${escapeHtml(waitState.tone)}" role="status"><i aria-hidden="true"></i><span><b>${escapeHtml(waitState.title)}</b><small>${escapeHtml(waitState.detail)}</small></span></div>` : ""}
            ${terminal ? `<span class="lead-live-terminal-progress" role="progressbar" aria-label="${escapeHtml(job.title)}执行进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100"></span>` : `<div class="lead-live-progress" role="progressbar" aria-label="${escapeHtml(job.title)}执行进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}">
              <div class="lead-live-progress-track"><i style="--p:${progress}%"></i></div>
            </div>`}
            <div class="lead-live-facts" aria-label="本次搜索事实摘要">
              <span><b>${escapeHtml(sourceFact.split(" ")[0])}</b> ${escapeHtml(sourceFact.split(" ").slice(1).join(" "))}</span>
              <span><b>${rawCount}</b> 原始命中</span>
              <span><b>${cleaningCount}</b> 清洗去除</span>
              <span><b>${candidateCount}</b> 候选入池</span>
              <span><b>${job.deepMining?.summary.researchReadyCount || 0}</b> 研究就绪</span>
              <span><b>${job.deepMining?.summary.evidenceCount || 0}</b> 来源证据</span>
            </div>
          </div>
        </article>
        ${deepMining && deepMining.summary.rootCandidateCount ? `
          <article class="lead-live-message is-deep-mining ${deepMining.status === "completed" ? "is-complete" : "is-active"}">
            <div class="lead-live-avatar" aria-hidden="true">研</div>
            <div class="lead-live-bubble">
              <div class="lead-live-message-meta"><b>候选关系深挖</b><span>${deepMining.status === "completed" ? "已归档" : activeDeepTask?.status === "verifying" ? "官网验证中" : "证据搜索中"}</span></div>
              <p><strong>${escapeHtml(activeDeepNode?.company || "正在选择高优先级候选")}</strong><span>${activeDeepTask ? `第 ${activeDeepTask.depth + 1}/${deepMining.maxDepth} 层 · 查询 ${deepMining.queriesUsed}/${deepMining.maxQueries}` : `根候选 ${deepMining.summary.rootCandidateCount} 个`}</span></p>
              <em>${escapeHtml(latestDeepEvidence?.summary || deepMining.stopReason || "仅归档带真实来源的企业、关系与公开联系证据")}</em>
              <div class="lead-live-deep-line"><span>${deepMining.summary.researchedCandidateCount} 个研究节点</span><span>${deepMining.summary.relationCount} 条关系</span><span>${deepMining.summary.evidenceCount} 条证据</span><span>${deepMining.summary.researchReadyCount} 个研究就绪</span></div>
            </div>
          </article>` : ""}
        <div class="lead-live-event-stream" aria-label="搜索过程">
          ${hiddenLogCount ? `<p class="lead-live-history-note">较早的 ${hiddenLogCount} 条事实记录已收纳在执行详情</p>` : ""}
          ${logs.length ? logs.map((log, index) => `
            <article class="lead-live-message is-event ${log.tone} ${hasNewEvent && index === logs.length - 1 ? "is-latest" : ""}" data-lead-event-key="${escapeHtml(log.key)}">
              <div class="lead-live-avatar" aria-hidden="true">${escapeHtml((log.source || "搜").slice(0, 1))}</div>
              <div class="lead-live-bubble">
                <div class="lead-live-message-meta"><b>${escapeHtml(log.source)}</b><time>${escapeHtml(leadTaskDetailTime(log.at))}</time></div>
                <p><strong>${escapeHtml(log.title)}</strong><span>${escapeHtml(log.detail)}</span></p>
                <em>${escapeHtml(log.result)}</em>
              </div>
            </article>
          `).join("") : `
            <article class="lead-live-message is-event is-latest">
              <div class="lead-live-avatar" aria-hidden="true">搜</div>
              <div class="lead-live-bubble">
                <div class="lead-live-message-meta"><b>任务调度</b><time>--:--:--</time></div>
                <p><strong>任务已建立</strong><span>等待来源与清洗事件回传</span></p>
                <em>等待中</em>
              </div>
            </article>`}
        </div>
        ${discoveries.length ? `
          <article class="lead-live-message is-discovery">
            <div class="lead-live-avatar" aria-hidden="true">客</div>
            <div class="lead-live-bubble">
              <div class="lead-live-message-meta"><b>新候选已进入池</b><span>${discoveries.length} 条查得结果（全部展示）</span></div>
              <div class="lead-live-discoveries">
                ${discoveries.map((item) => `
                  <button type="button" data-lead-live-candidate="${escapeHtml(item.id)}">
                    <span><b>${escapeHtml(item.company || websiteDomain(item.website || "") || "公司待确认")}</b><small>${escapeHtml([item.country, item.sourceLabel || item.source, item.contactInfo, `加入 ${leadTaskDetailDateTime(item.createdAt)}`].filter(Boolean).join(" / "))}</small></span>
                    <em>${leadFinderScore(item)} 分</em>
                  </button>
                `).join("")}
              </div>
            </div>
          </article>` : ""}
        ${terminal ? "" : `
          <div class="lead-live-stream-tail" role="status">
            <i aria-hidden="true"></i>
            <span><b>任务进行中</b><small>${escapeHtml(stage.name)} · 新事件将在这里继续追加</small></span>
          </div>`}
      </div>
      <button class="lead-live-jump-latest" type="button" data-lead-live-follow ${wasFollowing ? "hidden" : ""}>回到最新</button>
    </div>`;
  const thread = qs<HTMLElement>(".lead-live-thread", box);
  const jumpLatest = qs<HTMLButtonElement>("[data-lead-live-follow]", box);
  if (thread) {
    let programmaticScroll = false;
    const atBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 72;
    const followLatest = () => {
      programmaticScroll = true;
      const previousBehavior = thread.style.scrollBehavior;
      thread.style.scrollBehavior = "auto";
      thread.dataset.follow = "true";
      thread.scrollTop = thread.scrollHeight;
      if (jumpLatest) jumpLatest.hidden = true;
      requestAnimationFrame(() => { thread.style.scrollBehavior = previousBehavior; });
      window.setTimeout(() => { programmaticScroll = false; }, 80);
    };
    if (wasFollowing) {
      followLatest();
      requestAnimationFrame(() => followLatest());
    } else {
      thread.scrollTop = Math.min(previousScrollTop, Math.max(0, thread.scrollHeight - thread.clientHeight));
    }
    // 滚动位置是跟随状态的唯一事实源：贴底=持续跟随（流式打印）；向上翻=暂停；回到贴底=自动恢复。
    // 不用 wheel/touchmove 判定——触控板惯性、页面滚动手势、横向触摸滑动都会误置 follow=false，
    // 且该状态会跨重渲染持久化，导致视图永久卡在顶部。
    thread.addEventListener("scroll", () => {
      if (programmaticScroll) return;
      const following = atBottom();
      thread.dataset.follow = following ? "true" : "false";
      if (jumpLatest) jumpLatest.hidden = following;
    }, { passive: true });
    thread.addEventListener("keydown", (event) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) {
        event.preventDefault();
        const top = event.key === "Home"
          ? 0
          : Math.max(0, thread.scrollTop - (event.key === "PageUp" ? thread.clientHeight * 0.8 : 48));
        const previousBehavior = thread.style.scrollBehavior;
        thread.style.scrollBehavior = "auto";
        thread.scrollTop = top;
        thread.style.scrollBehavior = previousBehavior;
        thread.dataset.follow = "false";
        if (jumpLatest) jumpLatest.hidden = false;
      } else if (event.key === "End") {
        event.preventDefault();
        followLatest();
      }
    });
    jumpLatest?.addEventListener("click", (event) => {
      event.preventDefault();
      followLatest();
    });
  }
  qs<HTMLButtonElement>("[data-lead-live-radar]", box)?.addEventListener("click", () => void openProspectRadar(job));
  qs<HTMLButtonElement>("[data-lead-live-open]", box)?.addEventListener("click", () => openLeadTaskDetail(job));
  qsa<HTMLButtonElement>("[data-lead-live-candidate]", box).forEach((button) => {
    button.addEventListener("click", () => {
      const item = state.websiteOpportunities.find((candidate) => candidate.id === button.dataset.leadLiveCandidate);
      if (item) openLeadFinderVerificationDrawer(item);
    });
  });
  qsa<HTMLButtonElement>("[data-lead-live-action]", box).forEach((button) => {
    button.addEventListener("click", () => void transitionLeadFinderRun(job, button.dataset.leadLiveAction as "pause" | "resume" | "cancel", button));
  });
  syncProspectRadar(job);
}

function renderLeadFinderJobDetails(job: LeadFinderJob) {
  const found = (job.resultIds || [])
    .map((id) => state.websiteOpportunities.find((item) => item.id === id))
    .filter(Boolean) as WebsiteOpportunity[];
  const foundHtml = found.length ? `
    <div class="lead-job-found-head"><b>本次候选公司</b><span>${found.length} 条，可滚动查看</span></div>
    <div class="lead-job-found-list">
      ${found.map((item) => `
        <button type="button" data-lead-job-pick="${escapeHtml(item.id)}">
          <b>${escapeHtml(item.company || "公司待确认")}</b>
          <span>${escapeHtml(item.country || "国家待确认")} · ${escapeHtml(websiteDomain(item.website || ""))}</span>
          <em>${leadFinderScore(item)}分</em>
        </button>
      `).join("")}
    </div>
  ` : `<div class="lead-job-loading">${job.backendRunId
    ? job.status === "running"
      ? "后台获客任务正在执行，结果将进入统一候选客户池。"
      : "后台任务已保存，候选结果将在搜客清单中统一核验。"
    : job.status === "running"
      ? "正在解析导入网址并等待候选结果..."
      : "本次任务暂无候选结果，可导入官网或平台链接继续解析。"}</div>`;
  const pipeline = job.cleaningReport?.summary;
  const incrementalHtml = pipeline ? `
    <div class="lead-job-detail-lines">
      <span>原始命中 ${pipeline.providerRawCount} 条</span>
      <span>进入候选池 ${pipeline.candidateCount} 条</span>
      <span>来源内重复 ${pipeline.providerDuplicateCount} 条</span>
      <span>身份合并 ${pipeline.mergedCount} 条</span>
      <span>抑制 ${pipeline.suppressedCount} 条</span>
      <span>待处理 ${pipeline.pendingCount} 条</span>
    </div>
  ` : job.incrementalStats ? `
    <div class="lead-job-detail-lines">
      <span>原始命中 ${job.incrementalStats.rawCount} 条</span>
      <span>净新增 ${job.incrementalStats.newCount} 条</span>
      <span>新证据 ${job.incrementalStats.evidenceUpdatedCount} 条</span>
      <span>历史未变化 ${job.incrementalStats.unchangedCount} 条</span>
      <span>同批去重 ${job.incrementalStats.deduplicatedCount} 条</span>
      ${job.incrementalStats.existingFilteredCount ? `<span>已有客户/线索过滤 ${job.incrementalStats.existingFilteredCount} 条</span>` : ""}
      ${job.incrementalStats.multiSourceMergedCount ? `<span>多来源合并 ${job.incrementalStats.multiSourceMergedCount} 条</span>` : ""}
      ${job.incrementalStats.excludedCount ? `<span>已排除 ${job.incrementalStats.excludedCount} 条</span>` : ""}
    </div>
  ` : "";
  const sourceStatsHtml = job.sourceStats?.length ? `
    <div class="lead-job-source-list">
      ${job.sourceStats.map((source) => {
        const failed = Boolean(source.error || source.status === "failed");
        const retryAt = source.retryAfterAt ? new Date(source.retryAfterAt) : null;
        const retryHint = retryAt && !Number.isNaN(retryAt.getTime())
          ? ` · ${retryAt.toLocaleString("zh-CN", { hour12: false })} 后可重试`
          : source.retryable ? " · 可重试" : "";
        const successText = source.statusLabel
          || (source.count === undefined
            ? "执行完成"
            : `${source.count} 条 · ${source.status === "success_empty" ? "成功无结果" : "执行成功"}`);
        return `<div class="${failed ? "is-failed" : "is-success"}"><b>${escapeHtml(source.name)}</b><span>${failed ? escapeHtml(source.error || "执行失败") : escapeHtml(successText)}${escapeHtml(retryHint)}</span></div>`;
      }).join("")}
    </div>
  ` : "";
  return `
    <div class="lead-job-detail" ${job.expanded ? "" : "hidden"}>
      ${incrementalHtml}
      ${sourceStatsHtml}
      <div class="lead-job-detail-lines">${(job.detailLines || buildLeadFinderJobDetails(job.resultIds)).map((line) => `<span>${escapeHtml(line)}</span>`).join("")}</div>
      ${foundHtml}
    </div>
  `;
}

export function renderLeadFinderJobs() {
  const box = qs<HTMLElement>("#leadFinderJobList");
  renderLeadFinderLiveOverview();
  renderLeadFinderResultView();
  if (!box) return;
  if (!leadFinderJobs.length) {
    box.innerHTML = `<div class="empty-cell">暂无搜客任务</div>`;
    return;
  }
  box.innerHTML = leadFinderJobs.map((job) => `
    <article class="lead-job-card" data-lead-job-id="${escapeHtml(job.id)}">
      <div class="lead-job-top">
        <button class="lead-job-toggle" type="button" data-lead-job-toggle aria-label="${job.expanded ? "收起任务详情" : "展开任务详情"}">${job.expanded ? "▾" : "▸"}</button>
        <div><h3>${escapeHtml(job.title)}</h3><p>${escapeHtml(job.subtitle)}</p></div>
        ${badge(leadFinderJobStatusText(job), leadFinderJobStatusTone(job))}
      </div>
      <div class="lead-job-metrics">
        <div><span>${escapeHtml(job.metricLabel || (job.incrementalStats ? "净新增 / 命中" : "线索进度"))}</span><b>${escapeHtml(job.metricValue || (job.incrementalStats ? `${job.incrementalStats.newCount} / ${job.incrementalStats.returnedCount}` : `${job.resultCount}/目标`))}</b></div>
        <div><span>已耗时</span><b>${escapeHtml(job.elapsedText)}</b></div>
        <div><span>启用渠道</span><b>${job.channelCount} 个</b></div>
        <div><span>${escapeHtml(job.progressLabel || "预计进度")}</span><b>${escapeHtml(job.progressValue || `${job.progress}%`)}</b></div>
      </div>
      <div class="lead-job-progress"><i style="--p:${job.progress}%"></i></div>
      <div class="lead-job-steps">${job.steps.map((step, index) => `<span>${index + 1} ${escapeHtml(step)}</span>`).join("")}</div>
      ${renderLeadFinderJobDetails(job)}
      <div class="lead-job-actions">
        <button class="lead-job-open-hint" type="button" data-lead-job-open><span><svg viewBox="0 0 24 24"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg></span>查看详情</button>
        ${job.backendRunId && job.backendRunStatus === "queued" ? `<button class="btn" data-lead-run-action="pause">暂停任务</button>` : ""}
        ${job.backendRunId && job.backendRunStatus === "paused" ? `<button class="btn primary" data-lead-run-action="resume">恢复任务</button>` : ""}
        ${job.backendRunId && ["queued", "paused"].includes(job.backendRunStatus || "") ? `<button class="btn danger" data-lead-run-action="cancel">取消任务</button>` : ""}
      </div>
    </article>
  `).join("");
  qsa<HTMLButtonElement>("[data-lead-job-open]", box).forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.closest<HTMLElement>("[data-lead-job-id]")?.dataset.leadJobId;
      const job = leadFinderJobs.find((item) => item.id === id);
      if (job) openLeadTaskDetail(job);
    });
  });
  qsa<HTMLButtonElement>("[data-lead-job-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.closest<HTMLElement>("[data-lead-job-id]")?.dataset.leadJobId;
      const job = leadFinderJobs.find((item) => item.id === id);
      if (!job) return;
      job.expanded = !job.expanded;
      renderLeadFinderJobs();
    });
  });
  qsa<HTMLButtonElement>("[data-lead-job-pick]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedLeadFinderId = button.dataset.leadJobPick || null;
      renderLeadFinder(state.websiteOpportunities);
    });
  });
  qsa<HTMLButtonElement>("[data-lead-run-action]").forEach((button) => {
    button.addEventListener("click", () => {
      const id = button.closest<HTMLElement>("[data-lead-job-id]")?.dataset.leadJobId;
      const job = leadFinderJobs.find((item) => item.id === id);
      const action = button.dataset.leadRunAction as "pause" | "resume" | "cancel";
      if (job) void transitionLeadFinderRun(job, action, button);
    });
  });
}

export function prospectSuggestionLabel(type: ProspectStrategySuggestionType) {
  const labels: Record<ProspectStrategySuggestionType, string> = {
    refine_targeting_keywords: "优化目标关键词",
    increase_provider_priority: "提高来源优先级",
    decrease_provider_priority: "降低来源优先级",
    review_icp_exclusions: "复核 ICP 排除条件",
    review_icp_weights: "复核 ICP 评分权重"
  };
  return labels[type];
}

export function prospectRevenueText(rows: Array<{ currency: string; amount: number }>) {
  if (!rows.length) return "暂无";
  return rows.map((row) => dealMoney(row.amount, row.currency)).join(" + ");
}

export function recordLeadFinderLaunchFailure(phase: string, error: unknown) {
  const reason = error instanceof Error ? error.message : "请检查网络、AI 配置和数据源状态后重试";
  const job = createLeadFinderJob("failed");
  job.title = `搜客启动失败 · ${currentLeadFinderTitle()}`;
  job.subtitle = "任务未获得后台执行确认，请按失败原因调整后重试";
  job.elapsedText = "已结束";
  job.progress = 100;
  job.steps = ["解析搜索目标", "校验来源与权限", "提交后台任务", "根据原因重试"];
  job.expanded = true;
  job.detailLines = [
    ...buildLeadFinderJobDetails(),
    `失败阶段：${phase}`,
    `失败原因：${reason}`,
    "调整建议：先处理上面的失败原因，再重新点击新建搜客任务；本条记录不会伪装成已启动。"
  ];
  renderLeadFinderJobs();
}

export function updateLeadFinderJob(
  jobId: string,
  resultIds: string[],
  status: LeadFinderJob["status"],
  incrementalStats?: LeadFinderIncrementalStats,
  sourceStats?: LeadFinderSourceStat[]
) {
  const job = leadFinderJobs.find((item) => item.id === jobId);
  if (!job) return;
  job.status = status;
  job.resultCount = resultIds.length;
  job.elapsedText = ["done", "partial", "failed"].includes(status) ? "已结束" : "待导入";
  job.progress = ["done", "partial", "failed"].includes(status) ? 100 : 52;
  job.steps = status === "done"
    ? ["生成搜索语法", "检索公开API", "提取公司资料", "等待同步"]
    : status === "partial"
      ? ["生成搜索语法", "检索公开API", "保留成功结果", "重试失败来源"]
      : status === "failed"
        ? ["生成搜索语法", "来源执行失败", "检查配置或网络", "重新运行任务"]
        : ["生成搜索语法", "打开平台入口", "导入官网/询盘链接"];
  job.resultIds = resultIds;
  job.incrementalStats = incrementalStats;
  job.sourceStats = sourceStats;
  job.detailLines = buildLeadFinderJobDetails(resultIds);
  renderLeadFinderJobs();
  if (qs<HTMLElement>(".view.active")?.id === "lead-task-detail" && activeLeadFinderJobId === job.id) {
    renderLeadTaskDetail();
  }
}

export const prospectRunTerminalStatuses = new Set<ProspectRunApiStatus>([
  "cancelled",
  "succeeded",
  "succeeded_empty",
  "partial_success",
  "failed"
]);

export const prospectRunActiveStatuses = new Set<ProspectRunApiStatus>([
  "queued",
  "running",
  "pause_requested",
  "paused",
  "cancel_requested"
]);

function prospectRunJobStatus(status: ProspectRunApiStatus): LeadFinderJob["status"] {
  if (status === "succeeded" || status === "succeeded_empty") return "done";
  if (status === "partial_success") return "partial";
  if (status === "failed") return "failed";
  if (status === "paused") return "paused";
  if (status === "cancelled") return "cancelled";
  return "running";
}

export function prospectRunStatusLabel(status: ProspectRunApiStatus) {
  const labels: Record<ProspectRunApiStatus, string> = {
    queued: "等待中",
    running: "执行中",
    pause_requested: "执行中",
    paused: "已暂停",
    cancel_requested: "正在结束",
    cancelled: "已结束",
    succeeded: "已结束",
    succeeded_empty: "已结束",
    partial_success: "已结束",
    failed: "已结束"
  };
  return labels[status];
}

function prospectRunActivityLabel(status: ProspectRunApiStatus) {
  if (prospectRunTerminalStatuses.has(status)) return "执行已结束";
  if (["paused", "pause_requested"].includes(status)) return "执行已暂停";
  if (status === "cancel_requested") return "正在取消";
  return "后台持续执行";
}

function prospectShardStatusLabel(status: ProspectRunShardApiRecord["status"]) {
  const labels: Record<ProspectRunShardApiRecord["status"], string> = {
    queued: "等待执行",
    running: "正在执行",
    retry_scheduled: "等待重试",
    pause_requested: "正在暂停",
    paused: "已暂停",
    cancel_requested: "正在取消",
    cancelled: "已取消",
    succeeded: "执行完成",
    succeeded_empty: "完成无结果",
    partial_success: "结果已保存",
    failed: "执行失败"
  };
  return labels[status];
}

function prospectRunElapsedText(run: ProspectRunApiRecord) {
  const startedAt = new Date(run.createdAt).getTime();
  const finishedAt = prospectRunTerminalStatuses.has(run.status)
    ? new Date(run.updatedAt).getTime()
    : Date.now();
  const seconds = Math.max(0, Math.round((finishedAt - startedAt) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

function prospectRunProgress(shards: ProspectRunShardApiRecord[], run: ProspectRunApiRecord) {
  if (prospectRunTerminalStatuses.has(run.status)) return 100;
  if (!shards.length) return 0;
  const progressUnits = shards.reduce((total, shard) => {
    if (["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled"].includes(shard.status)) return total + 1;
    if (["running", "pause_requested", "cancel_requested"].includes(shard.status)) return total + 0.5;
    return total;
  }, 0);
  return Math.round((progressUnits / shards.length) * 100);
}

function prospectRunSteps(run: ProspectRunApiRecord, shards: ProspectRunShardApiRecord[]) {
  const completed = shards.filter((shard) => ["succeeded", "succeeded_empty", "partial_success"].includes(shard.status)).length;
  const failed = shards.filter((shard) => shard.status === "failed").length;
  if (run.status === "failed") return ["项目与策略已保存", "数据源执行失败", "查看来源配置", "可重新发起任务"];
  if (run.status === "partial_success") return ["项目与策略已保存", "数据源并行执行", `成功 ${completed} 个来源`, `失败 ${failed} 个来源`];
  if (run.status === "succeeded" || run.status === "succeeded_empty") return ["项目与策略已保存", "数据源执行完成", "结果已清洗入池", "等待业务核验"];
  if (run.status === "paused" || run.status === "pause_requested") return ["项目与策略已保存", "任务已进入队列", "执行暂停", "等待恢复"];
  if (run.status === "cancelled" || run.status === "cancel_requested") return ["项目与策略已保存", "任务已进入队列", "执行已取消", "可重新发起"];
  return ["项目与策略已保存", "任务已进入队列", "数据源后台执行", "结果清洗入池"];
}

export function prospectRunJob(detail: ProspectRunDetailApiResponse): LeadFinderJob {
  const run = detail.run;
  const snapshot = run.executionSnapshot;
  const campaign = snapshot?.campaign;
  const query = snapshot?.resolvedQuery;
  const settled = detail.shards.filter((shard) =>
    ["succeeded", "succeeded_empty", "partial_success", "failed", "cancelled"].includes(shard.status)
  ).length;
  const existingJob = leadFinderJobs.find((job) => job.backendRunId === run.id);
  const expanded = existingJob?.expanded || false;
  const providerName = (providerId: string) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId;
  const diagnosticsBySource = new Map((detail.diagnostics?.sources || []).map((item) => [item.shardId, item]));
  const cleaningBySource = new Map((detail.diagnostics?.cleaningReport?.sources || []).map((item) => [item.providerCode, item]));
  const processSummary = detail.diagnostics?.summary;
  const products = campaign?.snapshot.products || query?.positiveKeywords || [];
  const markets = campaign?.snapshot.markets || query?.countries || [];
  const industries = campaign?.snapshot.applicationScenarios || query?.industryTerms || [];
  const customerTypes = campaign?.snapshot.customerTypes || query?.customerTypes || [];
  return {
    id: run.id,
    backendRunId: run.id,
    backendRunRevision: run.revision,
    backendRunStatus: run.status,
    title: campaign?.name || `获客任务 ${run.id.slice(-8)}`,
    subtitle: `${industries.join("、") || "行业待补充"} · ${markets.join("、") || "目标市场"} · ${prospectRunActivityLabel(run.status)}`,
    status: prospectRunJobStatus(run.status),
    resultCount: processSummary?.accepted || 0,
    channelCount: detail.shards.length,
    elapsedText: prospectRunElapsedText(run),
    progress: prospectRunProgress(detail.shards, run),
    progressLabel: "执行状态",
    progressValue: prospectRunStatusLabel(run.status),
    metricLabel: processSummary ? "候选入池" : "分片进度",
    metricValue: processSummary ? String(processSummary.accepted) : `${settled} / ${detail.shards.length}`,
    steps: prospectRunSteps(run, detail.shards),
    createdAt: run.createdAt,
    runEvents: detail.events || [],
    processPhases: detail.diagnostics?.phases || [],
    cleaningReport: detail.diagnostics?.cleaningReport,
    acceptance: detail.diagnostics?.acceptance,
    pendingCandidates: existingJob?.pendingCandidates,
    selectedPendingHitIds: existingJob?.selectedPendingHitIds,
    pendingCandidatesLoaded: existingJob?.pendingCandidatesLoaded,
    liveEvents: existingJob?.liveEvents || [],
    expanded,
    resultIds: processSummary?.candidateIds || [],
    incrementalStats: processSummary ? {
      rawCount: processSummary.rawHits,
      returnedCount: processSummary.accepted + processSummary.rejected,
      deduplicatedCount: 0,
      newCount: processSummary.accepted,
      evidenceUpdatedCount: 0,
      multiSourceMergedCount: 0,
      unchangedCount: 0,
      excludedCount: processSummary.rejected
    } : undefined,
    detailLines: [
      `产品：${products.join("、") || "未填写"}`,
      `市场：${markets.join("、") || "未填写"}`,
      `行业：${industries.join("、") || "未填写"}`,
      `客户类型：${customerTypes.join("、") || "未填写"}`,
      `任务编号：${run.id}`
    ],
    sourceStats: detail.shards.map((shard) => {
      const diagnostics = diagnosticsBySource.get(shard.id);
      const cleaning = cleaningBySource.get(shard.providerCode);
      return {
        id: shard.providerCode,
        name: providerName(shard.providerCode),
        count: cleaning?.rawCount,
        rawCount: cleaning?.rawCount,
        invalidCount: cleaning?.invalidCount,
        duplicateCount: cleaning?.duplicateCount,
        processedCount: cleaning?.processedCount,
        rejectedCount: cleaning?.rejectedCount,
        candidateCount: cleaning?.candidateCount,
        status: shard.status,
        statusLabel: prospectShardStatusLabel(shard.status),
        error: diagnostics?.failure?.errorMessage || (shard.status === "failed" ? "执行失败，点击查看失败报文" : undefined),
        errorCode: diagnostics?.failure?.errorCode,
        retryable: diagnostics?.failure?.retryable ?? shard.status === "retry_scheduled",
        retryAfterAt: diagnostics?.failure?.retryAfterAt,
        createdAt: shard.createdAt,
        updatedAt: shard.updatedAt,
        failure: diagnostics?.failure,
        job: diagnostics?.job,
        checkpoint: diagnostics?.checkpoint,
        attempts: diagnostics?.attempts || [],
        requests: diagnostics?.requests || []
      };
    })
  };
}

function superSearchStatusLabel(status: ProspectSuperSearchMissionApi["status"]) {
  const labels: Record<ProspectSuperSearchMissionApi["status"], string> = {
    queued: "等待中",
    running: "执行中",
    paused: "已暂停",
    cancelled: "已结束",
    succeeded: "已结束",
    partial_success: "已结束",
    failed: "已结束"
  };
  return labels[status];
}

export function superSearchThemeLabel(theme = "") {
  const labels: Record<string, string> = {
    baseline: "基础覆盖",
    local_channel: "当地语言渠道",
    procurement: "采购与招标",
    project_engineering: "项目与工程",
    trade_channel: "进口与批发渠道",
    oem_integration: "OEM 与系统集成",
    vendor_registration: "供应商准入",
    directory_association: "行业协会与目录",
    aftermarket_service: "售后与 MRO",
    contract_award: "中标与框架合同",
    expansion_signal: "扩产与新建项目",
    certification_ecosystem: "认证与授权生态",
    regional_long_tail: "区域长尾渠道",
    application_specialist: "应用方案商",
    replacement_demand: "改造与替换需求",
    coverage_recovery: "覆盖缺口恢复",
    deep_candidate: "候选关系深挖"
  };
  return labels[theme] || theme || "覆盖规划";
}

export function applySuperSearchMission(job: LeadFinderJob, mission: ProspectSuperSearchMissionApi) {
  // Older launch responses may omit the embedded round list; keep the first
  // render usable while the normal polling request refreshes the full mission.
  const rounds = Array.isArray(mission.rounds) ? mission.rounds : [];
  const maxRounds = Math.max(1, Number(mission.maxRounds) || rounds.length || 1);
  const active = ["queued", "running"].includes(mission.status);
  const status: LeadFinderJob["status"] = active
    ? "running"
    : mission.status === "paused" ? "paused"
      : mission.status === "cancelled" ? "cancelled"
        : mission.status === "failed" ? "failed"
          : mission.status === "partial_success" ? "partial" : "done";
  job.id = mission.id;
  job.title = `超级搜索 · ${job.title}`;
  job.subtitle = `第 ${mission.currentRound}/${maxRounds} 轮 · ${superSearchStatusLabel(mission.status)}`;
  job.status = status;
  job.resultCount = mission.candidateCount;
  job.progress = mission.status === "succeeded" || mission.status === "partial_success" || mission.status === "failed" || mission.status === "cancelled"
    ? 100
    : Math.round((Math.max(0, mission.currentRound - 1) / maxRounds) * 100 + 100 / maxRounds * (job.progress / 100));
  job.progressLabel = "轮次进度";
  job.progressValue = `${mission.currentRound} / ${mission.maxRounds} 轮`;
  job.metricLabel = "候选目标";
  job.metricValue = `${mission.candidateCount || 0} / ${mission.targetCandidateCount}`;
  job.acceptance = mission.acceptance;
  const currentRound = rounds.find((item) => item.roundNo === mission.currentRound)
    || rounds[rounds.length - 1];
  const query = currentRound?.queryPlanSnapshot;
  const theme = superSearchThemeLabel(currentRound?.queryTheme);
  const gaps = currentRound?.coverageGaps || [];
  const deepSummary = mission.deepMining?.summary;
  const webProviderNames = (mission.webProviderIds || []).map((providerId) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId
  );
  const mapProviderNames = (mission.mapProviderIds || []).map((providerId) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId
  );
  const aiDiscoveryProviderNames = (mission.aiDiscoveryProviderIds || []).map((providerId) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId
  );
  job.steps = ["生成覆盖矩阵", `${theme}检索`, "清洗与身份归一", "候选关系深挖", active ? "等待下一步事实" : "执行报告已生成"];
  job.detailLines = [
    ...(job.detailLines || []),
    `超级搜索：${superSearchStatusLabel(mission.status)}`,
    `本轮主题：${theme}`,
    `规划方式：${currentRound?.planningMode === "ai_enhanced" ? "AI 增强 + 规则校验" : "规则规划"}`,
    `本轮市场：${query?.countries?.join("、") || "全球"}`,
    `查询语言：${query?.languages?.join("、") || "自动"}`,
    `买家角色：${query?.customerTypes?.join("、") || "不限"}`,
    `覆盖缺口：${gaps.join("；") || "正在建立覆盖基线"}`,
    `查询矩阵：${currentRound?.queryCells?.length || job.channelCount} 个执行单元`,
    `实时网页搜索：${mission.webSearchMode === "api" ? webProviderNames.join("、") || "已启用" : "未启用"}`,
    `地图企业搜索：${mission.mapSearchMode === "google_places" ? mapProviderNames.join("、") || "Google Places" : "未启用"}`,
    `AI 查询辅助：${mission.aiDiscoveryMode === "model" ? aiDiscoveryProviderNames.join("、") || "AI 搜索" : "未启用"}`,
    `候选深挖：${deepSummary ? `${deepSummary.researchedCandidateCount || 0} 个节点 · ${deepSummary.relationCount || 0} 条关系 · ${deepSummary.evidenceCount || 0} 条证据` : "等待根候选"}`,
    `累计原始命中：${mission.rawCount} · 已过滤：${mission.filteredCount} · 待清洗：${mission.pendingCount}`,
    `轮次：${mission.currentRound}/${maxRounds} · 目标：${mission.targetCandidateCount}`,
    mission.stopReason ? `结束原因：${mission.stopReason}` : "任务会在达到目标、时长、预算或收敛条件后结束"
  ];
  job.superSearchMissionId = mission.id;
  job.superSearchRevision = mission.revision;
  job.superSearchStatus = mission.status;
  job.superSearchRound = mission.currentRound;
  job.superSearchMaxRounds = mission.maxRounds;
  job.superSearchTarget = mission.targetCandidateCount;
  job.superSearchRounds = rounds;
  job.deepMining = mission.deepMining;
  job.resultIds = mission.candidateIds || job.resultIds || [];
  return job;
}

export function stopLeadFinderRunPolling() {
  if (!leadFinderRunPollTimer) return;
  window.clearInterval(leadFinderRunPollTimer);
  leadFinderRunPollTimer = 0;
}

export function syncLeadFinderRunPolling() {
  if (leadFinderStreamConnected) {
    stopLeadFinderRunPolling();
    return;
  }
  const hasActiveRun = leadFinderJobs.some((job) =>
    job.backendRunId && ["running", "paused"].includes(job.status)
  );
  const hasActiveSchedule = state.prospectSchedules.some((schedule) =>
    schedule.status === "active"
  );
  if (!hasActiveRun && !hasActiveSchedule) {
    stopLeadFinderRunPolling();
    return;
  }
  if (leadFinderRunPollTimer) return;
  leadFinderRunPollTimer = window.setInterval(() => {
    if (!state.user || document.hidden) return;
    void loadProspectRuns(true);
    void loadProspectSchedules(true);
  }, 5_000);
}

export async function refreshLeadFinderOpportunities() {
  const result = await api<{ opportunities: WebsiteOpportunity[] }>(
    "/api/tools/website-opportunities"
  );
  const selectedIds = new Set(state.websiteOpportunities
    .filter((item) => item.selected)
    .map((item) => item.id));
  state.websiteOpportunities = (result.opportunities || []).map((item) => ({
    ...item,
    selected: selectedIds.has(item.id)
  }));
  renderWebsiteOpportunities(state.websiteOpportunities);
  renderLeadFinder(state.websiteOpportunities);
  renderProspectList();
  renderLeadFinderJobs();
  if (activeLeadFinderJobId && qs<HTMLElement>(".view.active")?.id === "lead-task-detail") {
    renderLeadTaskDetail();
  }
  if (prospectRadarActiveJobId === "prospect-pool" && prospectRadarController) {
    const model = buildProspectPoolRadarModel();
    renderProspectPoolRadarMetrics(model);
    prospectRadarController.update(model);
  } else if (prospectRadarActiveJobId) {
    const activeJob = leadFinderJobs.find((item) => item.id === prospectRadarActiveJobId);
    if (activeJob) syncProspectRadar(activeJob);
  }
  scheduleWebsiteProbeRefresh();
}

export function prospectScheduleFrequencyLabel(frequency: ProspectScheduleApiRecord["frequency"]) {
  return frequency === "daily" ? "每天" : frequency === "weekly" ? "每周" : "每月";
}

export function renderProspectSchedules() {
  const box = qs<HTMLElement>("#leadFinderScheduleList");
  const count = qs<HTMLElement>("#leadFinderScheduleCount");
  if (!box || !count) return;
  const activeCount = state.prospectSchedules.filter((item) => item.status === "active").length;
  count.textContent = `${activeCount} 个启用中`;
  if (!state.prospectSchedules.length) {
    box.innerHTML = `<div class="empty-cell">暂无定期搜索计划。</div>`;
    return;
  }
  box.innerHTML = state.prospectSchedules.map((schedule) => {
    const mine = schedule.ownerId === state.user?.id;
    const nextRunAt = new Date(schedule.nextRunAt);
    const nextText = Number.isNaN(nextRunAt.getTime())
      ? "执行时间待刷新"
      : nextRunAt.toLocaleString("zh-CN", { hour12: false });
    const failure = schedule.lastFailureReason
      ? ` · ${schedule.lastFailureReason}`
      : "";
    const orchestration = schedule.orchestrationMode === "campaign_rotation_v1"
      ? ` · 轮换 ${schedule.rotatableStrategyCount || 0}/${schedule.approvedStrategyCount || 0} 个策略`
      : "";
    const review = schedule.dueReviewCount
      ? ` · 待复查 ${schedule.dueReviewCount} 个`
      : "";
    return `
      <article class="lead-schedule-row" data-prospect-schedule-id="${escapeHtml(schedule.id)}">
        <div class="lead-schedule-row-main">
          <b>${escapeHtml(prospectScheduleFrequencyLabel(schedule.frequency))}继续搜索 · ${schedule.status === "active" ? "运行中" : "已暂停"}</b>
          <span>下次 ${escapeHtml(nextText)}${escapeHtml(orchestration)}${escapeHtml(review)}${escapeHtml(failure)}</span>
        </div>
        ${badge(schedule.status === "active" ? "启用" : "暂停", schedule.status === "active" ? "green" : "gray")}
        <div class="lead-schedule-row-actions">
          ${mine ? `<button class="btn" type="button" data-prospect-schedule-action="${schedule.status === "active" ? "pause" : "resume"}">${schedule.status === "active" ? "暂停" : "恢复"}</button><button class="btn" type="button" data-prospect-schedule-action="delete">删除</button>` : `<span class="badge gray">团队计划</span>`}
        </div>
      </article>
    `;
  }).join("");
  qsa<HTMLButtonElement>("[data-prospect-schedule-action]", box).forEach((button) => {
    button.addEventListener("click", () => {
      const row = button.closest<HTMLElement>("[data-prospect-schedule-id]");
      const schedule = state.prospectSchedules.find((item) =>
        item.id === row?.dataset.prospectScheduleId
      );
      const action = button.dataset.prospectScheduleAction as "pause" | "resume" | "delete";
      if (schedule) void mutateProspectSchedule(schedule, action, button);
    });
  });
}

export async function loadProspectSchedules(quiet = false) {
  if (!state.user) return;
  try {
    const result = await api<{ schedules: ProspectScheduleApiRecord[] }>(
      "/api/prospect-schedules"
    );
    state.prospectSchedules = result.schedules || [];
    renderProspectSchedules();
    syncLeadFinderRunPolling();
  } catch (error) {
    state.prospectSchedules = [];
    renderProspectSchedules();
    if (!quiet && state.iamCapabilities?.source !== "platform") {
      toast(error instanceof Error ? error.message : "定期搜索计划加载失败", "error");
    }
  }
}

function canReviewOrganizationIdentityConflicts() {
  return hasIamCapability("prospect.execute");
}

function organizationIdentityConflictTypeLabel(
  type: OrganizationIdentityConflictItem["conflictType"]
) {
  const labels: Record<
    OrganizationIdentityConflictItem["conflictType"],
    string
  > = {
    identifier_split: "多个企业命中同一身份标识",
    identifier_slot_conflict: "企业身份标识位置冲突",
    binding_conflict: "来源记录归属冲突"
  };
  return labels[type];
}

function renderIdentityConflicts() {
  const section = qs<HTMLElement>("#identityConflictReviewSection");
  const list = qs<HTMLElement>("#identityConflictReviewList");
  const count = qs<HTMLElement>("#identityConflictReviewCount");
  if (!section || !list || !count) return;
  const allowed = canReviewOrganizationIdentityConflicts();
  section.hidden = !allowed;
  if (!allowed) {
    state.identityConflicts = [];
    return;
  }
  count.textContent = `${state.identityConflicts.length} 条待处理`;
  if (!state.identityConflicts.length) {
    list.innerHTML =
      `<div class="empty-cell">暂无待复核的企业身份冲突。</div>`;
    return;
  }
  list.innerHTML = state.identityConflicts.map((conflict) => {
    const options = conflict.organizations.map((organization, index) => `
      <label class="identity-conflict-option">
        <input type="radio"
          name="identity-conflict-${escapeHtml(conflict.id)}"
          value="${escapeHtml(organization.id)}"
          ${index === 0 ? "checked" : ""}>
        <span>${escapeHtml(organization.name)}</span>
      </label>
    `).join("");
    return `
      <article class="identity-conflict-row"
        data-identity-conflict-id="${escapeHtml(conflict.id)}">
        <div class="identity-conflict-row-head">
          <div>
            <b>${escapeHtml(organizationIdentityConflictTypeLabel(conflict.conflictType))}</b>
            <span>${conflict.organizations.length} 个企业主体 · ${conflict.identifierCount} 个身份标识 · 影响 ${conflict.candidateCount} 条候选</span>
          </div>
          ${badge("待人工判断", "orange")}
        </div>
        <div class="identity-conflict-options">${options}</div>
        <textarea class="identity-conflict-note"
          maxlength="1000"
          placeholder="填写判断依据，例如：官网、企业注册信息或来源记录核验结果"></textarea>
        <div class="identity-conflict-actions">
          <button class="btn" type="button"
            data-identity-conflict-action="keep_separate">保持独立</button>
          <button class="btn primary" type="button"
            data-identity-conflict-action="merge">合并企业</button>
        </div>
      </article>
    `;
  }).join("");
  qsa<HTMLButtonElement>(
    "[data-identity-conflict-action]",
    list
  ).forEach((button) => {
    button.addEventListener("click", () => {
      const row = button.closest<HTMLElement>(
        "[data-identity-conflict-id]"
      );
      const action = button.dataset.identityConflictAction === "merge"
        ? "merge"
        : "keep_separate";
      if (row?.dataset.identityConflictId) {
        void reviewIdentityConflict(
          row.dataset.identityConflictId,
          action,
          button
        );
      }
    });
  });
}

export async function loadIdentityConflicts(quiet = false) {
  if (!canReviewOrganizationIdentityConflicts()) {
    state.identityConflicts = [];
    renderIdentityConflicts();
    return;
  }
  try {
    const result = await api<{
      conflicts: OrganizationIdentityConflictItem[];
    }>("/api/organization-identity-conflicts?status=open");
    state.identityConflicts = result.conflicts || [];
    renderIdentityConflicts();
  } catch (error) {
    state.identityConflicts = [];
    renderIdentityConflicts();
    if (!quiet) {
      toast(
        error instanceof Error
          ? `企业身份复核加载失败：${error.message}`
          : "企业身份复核加载失败",
        "error"
      );
    }
  }
}

async function reviewIdentityConflict(
  conflictId: string,
  action: "keep_separate" | "merge",
  button: HTMLButtonElement
) {
  const conflict = state.identityConflicts.find(
    (item) => item.id === conflictId
  );
  const row = button.closest<HTMLElement>("[data-identity-conflict-id]");
  const note = qs<HTMLTextAreaElement>(
    ".identity-conflict-note",
    row || undefined
  )?.value.trim() || "";
  const canonicalOrganizationId = qs<HTMLInputElement>(
    ".identity-conflict-option input:checked",
    row || undefined
  )?.value || "";
  if (!conflict) {
    toast("冲突记录已变化，请刷新后重试", "error");
    return;
  }
  if (note.length < 2) {
    toast("请先填写至少 2 个字的复核依据", "error");
    return;
  }
  if (action === "merge" && !canonicalOrganizationId) {
    toast("请选择要保留的规范企业", "error");
    return;
  }
  const buttons = qsa<HTMLButtonElement>(
    "[data-identity-conflict-action]",
    row || undefined
  );
  buttons.forEach((item) => {
    item.disabled = true;
  });
  try {
    await api(
      `/api/organization-identity-conflicts/${encodeURIComponent(conflict.id)}/review`,
      {
        method: "POST",
        headers: { "If-Match": conflict.etag },
        body: JSON.stringify({
          action,
          canonicalOrganizationId:
            action === "merge" ? canonicalOrganizationId : "",
          note
        })
      }
    );
    await loadIdentityConflicts();
    if (action === "merge") {
      const result = await api<{ opportunities: WebsiteOpportunity[] }>(
        "/api/tools/website-opportunities"
      );
      state.websiteOpportunities = result.opportunities || [];
      renderWebsiteOpportunities(state.websiteOpportunities);
      renderLeadFinder(state.websiteOpportunities);
      renderProspectList();
    }
    toast(action === "merge" ? "企业归一映射已保存" : "已记录保持独立");
  } catch (error) {
    toast(
      error instanceof Error ? error.message : "企业身份复核失败",
      "error"
    );
  } finally {
    buttons.forEach((item) => {
      item.disabled = false;
    });
  }
}

async function mutateProspectSchedule(
  schedule: ProspectScheduleApiRecord,
  action: "pause" | "resume" | "delete",
  button: HTMLButtonElement
) {
  if (action === "delete" && !await confirmAction({
    title: "删除定期搜索计划",
    message: "该计划将停止后续自动搜客。",
    consequences: ["定期执行配置会被删除", "已产生的搜客任务和结果会保留"],
    confirmLabel: "删除计划"
  })) return;
  button.disabled = true;
  try {
    const path = action === "delete"
      ? `/api/prospect-schedules/${encodeURIComponent(schedule.id)}`
      : `/api/prospect-schedules/${encodeURIComponent(schedule.id)}/${action}`;
    await api(path, {
      method: action === "delete" ? "DELETE" : "POST",
      headers: { "If-Match": `"${schedule.id}:${schedule.revision}"` },
      ...(action === "delete" ? {} : { body: JSON.stringify({}) })
    });
    await loadProspectSchedules();
    toast(action === "delete" ? "定期搜索计划已删除" : action === "pause" ? "定期搜索计划已暂停" : "定期搜索计划已恢复");
  } catch (error) {
    toast(error instanceof Error ? error.message : "定期搜索计划操作失败", "error");
  } finally {
    button.disabled = false;
  }
}
