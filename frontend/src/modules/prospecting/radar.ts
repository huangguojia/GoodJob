/**
 * 搜客 · 雷达视图
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { type ProspectRadarCandidate, type ProspectRadarController, type ProspectRadarFrame, type ProspectRadarFrameTone, type ProspectRadarModel, type ProspectRadarRelation } from "../../prospect-radar";
import { state } from "../../prototype-api";
import { type LeadFinderJob, type LeadTaskStreamLog, type WebsiteOpportunity } from "../models";
import { escapeHtml, qs } from "../shared";
import { leadTaskDetailLogs, leadTaskDetailTime } from "../lead-finder";
import { leadFinderScore, websiteDomain } from "./list";
import { isLeadFinderJobTerminal } from "./live";

export let prospectRadarController: ProspectRadarController | null = null;

export let prospectRadarActiveJobId = "";

let prospectRadarLoading = false;

function prospectRadarTone(value: string): ProspectRadarFrameTone {
  if (value.includes("failed")) return "failed";
  if (value.includes("gain")) return "gain";
  if (value.includes("review")) return "review";
  return "live";
}

function prospectRadarFrameKind(log: LeadTaskStreamLog): ProspectRadarFrame["kind"] {
  const text = `${log.source} ${log.title} ${log.detail}`;
  if (/关系/u.test(text)) return "relation";
  if (/证据|深挖/u.test(text)) return "evidence";
  if (/验证|官网/u.test(text)) return "verification";
  if (/候选|入池/u.test(text)) return "candidate";
  return "source";
}

function buildProspectRadarModel(job: LeadFinderJob): ProspectRadarModel {
  const opportunities = (job.resultIds || [])
    .map((id) => state.websiteOpportunities.find((item) => item.id === id))
    .filter((item): item is WebsiteOpportunity => Boolean(item));
  const opportunityById = new Map(opportunities.map((item) => [item.id, item]));
  const candidates: ProspectRadarCandidate[] = [];
  const candidateRadarIdByCandidateId = new Map<string, string>();

  (job.deepMining?.nodes || []).forEach((node) => {
    const opportunity = opportunityById.get(node.candidateId);
    const score = node.enterpriseVerificationScore || opportunity?.scorecard?.enterpriseConfidence.score || 0;
    candidates.push({
      id: node.id,
      candidateId: node.candidateId,
      company: node.company || opportunity?.company || "企业名称待确认",
      country: node.country || opportunity?.country || "",
      website: node.website || opportunity?.website || "",
      createdAt: node.createdAt || opportunity?.createdAt || job.createdAt,
      kind: node.depth > 0 ? "related" : "candidate",
      verificationScore: Math.max(0, Math.min(100, Math.round(score)))
    });
    candidateRadarIdByCandidateId.set(node.candidateId, node.id);
  });

  opportunities.forEach((item) => {
    if (candidateRadarIdByCandidateId.has(item.id)) return;
    const radarId = `candidate:${item.id}`;
    candidates.push({
      id: radarId,
      candidateId: item.id,
      company: item.company || websiteDomain(item.website || "") || "企业名称待确认",
      country: item.country || "",
      website: item.website || "",
      createdAt: item.createdAt || job.createdAt,
      kind: "candidate",
      verificationScore: Math.max(0, Math.min(100, Math.round(item.scorecard?.enterpriseConfidence.score || item.confidence || 0)))
    });
    candidateRadarIdByCandidateId.set(item.id, radarId);
  });

  const relations: ProspectRadarRelation[] = (job.deepMining?.edges || []).map((edge) => ({
    id: edge.id,
    fromId: edge.fromNodeId,
    toId: edge.toNodeId,
    relationType: edge.relationType || "企业关系",
    confidence: Math.max(0, Math.min(100, edge.confidence <= 1 ? Math.round(edge.confidence * 100) : Math.round(edge.confidence))),
    verified: edge.verified,
    createdAt: edge.createdAt || job.createdAt
  }));
  const candidateById = new Map(candidates.map((item) => [item.id, item]));
  const frames: ProspectRadarFrame[] = leadTaskDetailLogs(job).map((log) => ({
    id: `log:${log.key}`,
    at: log.at || job.createdAt,
    kind: prospectRadarFrameKind(log),
    tone: prospectRadarTone(log.tone),
    source: log.source,
    title: log.title,
    detail: log.detail,
    result: log.result
  }));

  candidates.forEach((candidate) => {
    frames.push({
      id: `discovery:${candidate.id}`,
      at: candidate.createdAt || job.createdAt,
      kind: "candidate",
      tone: "gain",
      source: candidate.kind === "related" ? "深挖关系图" : "候选池",
      title: candidate.kind === "related" ? "发现关联企业" : "新候选已进入搜索视野",
      detail: [candidate.company, candidate.country, candidate.website].filter(Boolean).join(" / "),
      result: candidate.verificationScore ? `企业验证 ${candidate.verificationScore} 分` : "等待验证",
      country: candidate.country,
      candidateId: candidate.id
    });
  });

  (job.deepMining?.evidence || []).forEach((evidence) => {
    const candidate = candidateById.get(evidence.nodeId);
    frames.push({
      id: `evidence:${evidence.id}`,
      at: evidence.observedAt || job.createdAt,
      kind: "evidence",
      tone: evidence.authority === "official" || evidence.authority === "corroborated" ? "gain" : "review",
      source: evidence.providerId || "证据搜索",
      title: evidence.authority === "official" ? "发现官方来源证据" : "发现可核验来源",
      detail: evidence.summary || evidence.sourceUrl || "来源已写入证据图谱",
      result: evidence.authority === "official" ? "官方来源" : evidence.authority === "corroborated" ? "交叉印证" : "待验证",
      country: candidate?.country,
      candidateId: evidence.nodeId
    });
  });

  relations.forEach((relation) => {
    const target = candidateById.get(relation.toId);
    frames.push({
      id: `relation:${relation.id}`,
      at: relation.createdAt || job.createdAt,
      kind: "relation",
      tone: relation.verified ? "gain" : "review",
      source: "关系验证",
      title: relation.relationType || "发现企业关系",
      detail: relation.verified ? "关系已有来源证据支持" : "关系已记录，等待更多来源交叉验证",
      result: `${relation.confidence} 分置信度`,
      country: target?.country,
      relationId: relation.id
    });
  });

  opportunities.forEach((item) => {
    if (!item.verificationReport && !item.verifiedAt) return;
    const radarId = candidateRadarIdByCandidateId.get(item.id);
    frames.push({
      id: `verification:${item.id}:${item.verifiedAt || item.verificationReport?.generatedAt || item.createdAt}`,
      at: item.verifiedAt || item.verificationReport?.generatedAt || item.createdAt || job.createdAt,
      kind: "verification",
      tone: item.verificationReport?.level === "L0" ? "review" : "gain",
      source: "官网验证",
      title: `${item.company || "候选企业"}：验证已更新`,
      detail: item.verificationReport?.conclusion || "验证结果已写入候选档案",
      result: item.verificationReport?.levelLabel || item.verificationReport?.level || "已验证",
      country: item.country,
      candidateId: radarId
    });
  });

  if (isLeadFinderJobTerminal(job)) {
    const lastAt = [
      job.deepMining?.endedAt,
      ...frames.map((item) => item.at)
    ].filter(Boolean).sort().at(-1) || job.createdAt;
    frames.push({
      id: `complete:${job.id}:${job.status}`,
      at: lastAt,
      kind: "complete",
      tone: job.status === "failed" ? "failed" : "complete",
      source: "任务报告",
      title: "任务已结束",
      detail: `候选 ${opportunities.length || job.resultCount || 0} 家，证据 ${job.deepMining?.summary.evidenceCount || 0} 条，关系 ${job.deepMining?.summary.relationCount || 0} 条`,
      result: job.status === "failed" ? "查看详细失败项" : "结果已归档"
    });
  }

  const frameOrder: Record<ProspectRadarFrame["kind"], number> = {
    source: 0,
    candidate: 1,
    evidence: 2,
    relation: 3,
    verification: 4,
    complete: 5
  };
  frames.sort((left, right) => {
    const byTime = new Date(left.at).getTime() - new Date(right.at).getTime();
    return (Number.isFinite(byTime) && byTime !== 0 ? byTime : 0)
      || frameOrder[left.kind] - frameOrder[right.kind]
      || left.id.localeCompare(right.id);
  });
  if (!frames.length) {
    frames.push({
      id: `ready:${job.id}`,
      at: job.createdAt,
      kind: "source",
      tone: "live",
      source: "任务调度",
      title: "搜索任务已建立",
      detail: "等待真实来源事件回传",
      result: "等待中"
    });
  }

  const focusCountries = new Set(candidates.map((item) => item.country).filter(Boolean));
  (job.detailLines || []).forEach((line) => {
    const match = line.match(/^(?:市场|本轮市场)：(.+)$/u);
    if (!match) return;
    match[1].split(/[、,，/]/u).map((item) => item.trim()).filter((item) => item && item !== "全球").forEach((item) => focusCountries.add(item));
  });
  return {
    title: job.title,
    live: !isLeadFinderJobTerminal(job),
    frames,
    candidates,
    relations,
    focusCountries: [...focusCountries]
  };
}

function renderProspectRadarMetrics(job: LeadFinderJob, model: ProspectRadarModel) {
  const pipeline = job.cleaningReport?.summary;
  const values: Record<string, string> = {
    prospectRadarSourceCount: String(job.sourceStats?.length || job.channelCount || 0),
    prospectRadarCandidateCount: String(model.candidates.filter((item) => item.kind === "candidate").length || job.resultCount || 0),
    prospectRadarEvidenceCount: String(job.deepMining?.summary.evidenceCount || 0),
    prospectRadarReadyCount: String(job.deepMining?.summary.researchReadyCount || 0),
    prospectRadarRemovedCount: String(pipeline
      ? pipeline.providerInvalidCount + pipeline.providerDuplicateCount + pipeline.rejectedCount + pipeline.suppressedCount + pipeline.mergedCount
      : job.incrementalStats?.deduplicatedCount || 0)
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = qs<HTMLElement>(`#${id}`);
    if (element) element.textContent = value;
  });
}

export function buildProspectPoolRadarModel(): ProspectRadarModel {
  const opportunities = [...state.websiteOpportunities]
    .filter((item) => item.createdAt)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const candidates: ProspectRadarCandidate[] = opportunities.map((item) => ({
    id: `candidate:${item.id}`,
    candidateId: item.id,
    company: item.company || websiteDomain(item.website || "") || "企业名称待确认",
    country: item.country || "",
    website: item.website || "",
    createdAt: item.createdAt,
    kind: "candidate",
    verificationScore: leadFinderScore(item)
  }));
  const frames: ProspectRadarFrame[] = [];
  opportunities.forEach((item) => {
    const candidateId = `candidate:${item.id}`;
    frames.push({
      id: `pool:${item.id}`,
      at: item.createdAt,
      kind: "candidate",
      tone: "gain",
      source: item.sourceLabel || item.source || "候选池",
      title: "候选企业加入记录",
      detail: [item.company, item.country, item.business, item.website].filter(Boolean).join(" / "),
      result: `搜索验证 ${leadFinderScore(item)} 分`,
      country: item.country,
      candidateId
    });
    (item.sourceEvidence || []).forEach((evidence, index) => {
      frames.push({
        id: `pool-evidence:${item.id}:${evidence.payloadHash || index}`,
        at: evidence.fetchedAt || item.createdAt,
        kind: "evidence",
        tone: evidence.sourceLevel === "official" ? "gain" : "review",
        source: evidence.providerId || item.sourceLabel || "来源证据",
        title: evidence.sourceLevel === "official" ? "官方来源已归档" : "来源记录已归档",
        detail: evidence.evidenceSummary || evidence.sourceUrl || "来源记录已写入候选档案",
        result: evidence.sourceLevel || "可核验来源",
        country: item.country,
        candidateId
      });
    });
    if (item.verificationReport || item.verifiedAt) {
      frames.push({
        id: `pool-verification:${item.id}:${item.verifiedAt || item.verificationReport?.generatedAt || item.createdAt}`,
        at: item.verifiedAt || item.verificationReport?.generatedAt || item.createdAt,
        kind: "verification",
        tone: item.verificationReport?.level === "L0" ? "review" : "gain",
        source: "搜索验证",
        title: `${item.company || "候选企业"}：验证已更新`,
        detail: item.verificationReport?.conclusion || "验证结果已写入候选档案",
        result: item.verificationReport?.levelLabel || item.verificationReport?.level || "已验证",
        country: item.country,
        candidateId
      });
    }
  });
  frames.sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id));
  // 空候选池也保留一个真实的“待命”帧，让雷达入口始终可用；不生成虚假的企业点位。
  if (!frames.length) {
    frames.push({
      id: "pool:ready",
      at: new Date().toISOString(),
      kind: "source",
      tone: "live",
      source: "全球雷达",
      title: "全球雷达已就绪",
      detail: "候选池暂时为空，新的搜索结果会在任务完成后按真实事件显示",
      result: "等待首个候选"
    });
  }
  return {
    title: "当前候选池探索图",
    live: false,
    frames,
    candidates,
    relations: [],
    focusCountries: [...new Set(candidates.map((item) => item.country).filter(Boolean))]
  };
}

export function renderProspectPoolRadarMetrics(model: ProspectRadarModel) {
  const opportunities = state.websiteOpportunities;
  const values: Record<string, string> = {
    prospectRadarSourceCount: String(new Set(opportunities.map((item) => item.sourceLabel || item.source).filter(Boolean)).size),
    prospectRadarCandidateCount: String(model.candidates.length),
    prospectRadarEvidenceCount: String(opportunities.reduce((sum, item) => sum + (item.sourceEvidence?.length || 0), 0)),
    prospectRadarReadyCount: String(opportunities.filter((item) => item.scorecard?.vqa.qualified).length),
    prospectRadarRemovedCount: "--"
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = qs<HTMLElement>(`#${id}`);
    if (element) element.textContent = value;
  });
}

function renderProspectRadarFrame(frame: ProspectRadarFrame, index: number, total: number) {
  const dialog = qs<HTMLDialogElement>("#prospectRadarDialog");
  if (!dialog) return;
  dialog.dataset.tone = frame.tone;
  const values: Record<string, string> = {
    prospectRadarFrameSource: frame.source,
    prospectRadarFrameTitle: frame.title,
    prospectRadarFrameDetail: frame.detail,
    prospectRadarFrameResult: frame.result,
    prospectRadarFrameTime: leadTaskDetailTime(frame.at),
    prospectRadarFrameCount: `${index + 1} / ${total}`
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = qs<HTMLElement>(`#${id}`);
    if (element) element.textContent = value;
  });
  const progress = qs<HTMLElement>("#prospectRadarTimelineProgress");
  if (progress) progress.style.transform = `scaleX(${total > 1 ? index / (total - 1) : 1})`;
}

function setProspectRadarPlaybackUi(playing: boolean) {
  const button = qs<HTMLButtonElement>("#prospectRadarPlayButton");
  if (!button) return;
  button.dataset.playing = String(playing);
  button.textContent = playing ? "暂停" : "继续";
  button.setAttribute("aria-label", playing ? "暂停动画" : "继续动画");
}

export function destroyProspectRadar() {
  prospectRadarController?.destroy();
  prospectRadarController = null;
  qs<HTMLElement>("#prospectRadarGlobe")?.replaceChildren();
  prospectRadarActiveJobId = "";
  prospectRadarLoading = false;
  document.body.classList.remove("prospect-radar-open");
}

export function closeProspectRadar() {
  const dialog = qs<HTMLDialogElement>("#prospectRadarDialog");
  if (dialog?.open) dialog.close();
  else destroyProspectRadar();
}

async function openProspectRadarStage(
  stageId: string,
  model: ProspectRadarModel,
  labels: { title: string; mode: string; state: string },
  renderMetrics: () => void
) {
  const dialog = qs<HTMLDialogElement>("#prospectRadarDialog");
  const host = qs<HTMLElement>("#prospectRadarGlobe");
  if (!dialog || !host || prospectRadarLoading) return;
  prospectRadarActiveJobId = stageId;
  renderMetrics();
  qs<HTMLElement>("#prospectRadarTaskTitle")!.textContent = labels.title;
  qs<HTMLElement>("#prospectRadarTaskMode")!.textContent = labels.mode;
  qs<HTMLElement>("#prospectRadarLiveState")!.textContent = labels.state;
  host.innerHTML = `<div class="prospect-radar-loading"><i></i><b>正在建立全球搜索视图</b><span>只读取真实候选、来源证据和已记录关系</span></div>`;
  if (!dialog.open) dialog.showModal();
  document.body.classList.add("prospect-radar-open");
  prospectRadarLoading = true;
  try {
    const { createProspectRadar } = await import("../../prospect-radar");
    if (!dialog.open || prospectRadarActiveJobId !== stageId) return;
    prospectRadarController?.destroy();
    host.innerHTML = "";
    prospectRadarController = createProspectRadar({
      host,
      model,
      onFrameChange: renderProspectRadarFrame,
      onPlaybackChange: setProspectRadarPlaybackUi
    });
  } catch (error) {
    host.innerHTML = `<div class="prospect-radar-error"><b>动画加载失败</b><span>${escapeHtml(error instanceof Error ? error.message : "当前浏览器不支持 WebGL")}</span><button type="button" data-prospect-radar-close>关闭</button></div>`;
    qs<HTMLButtonElement>("[data-prospect-radar-close]", host)?.addEventListener("click", closeProspectRadar);
  } finally {
    prospectRadarLoading = false;
  }
}

export async function openProspectRadar(job: LeadFinderJob) {
  const model = buildProspectRadarModel(job);
  await openProspectRadarStage(job.id, model, {
    title: job.title,
    mode: job.superSearchMissionId ? "超级搜索实况" : "标准搜索实况",
    state: isLeadFinderJobTerminal(job) ? "任务记录回放" : "正在跟随实时事件"
  }, () => renderProspectRadarMetrics(job, model));
}

export async function openProspectPoolRadar() {
  const model = buildProspectPoolRadarModel();
  await openProspectRadarStage("prospect-pool", model, {
    title: model.title,
    mode: model.candidates.length ? "候选池历史数据" : "全球雷达待命",
    state: model.candidates.length ? "按真实加入时间回放" : "等待首个真实候选"
  }, () => renderProspectPoolRadarMetrics(model));
}

export function syncProspectRadar(job: LeadFinderJob) {
  const dialog = qs<HTMLDialogElement>("#prospectRadarDialog");
  if (!dialog?.open || prospectRadarActiveJobId !== job.id || !prospectRadarController) return;
  const model = buildProspectRadarModel(job);
  renderProspectRadarMetrics(job, model);
  qs<HTMLElement>("#prospectRadarLiveState")!.textContent = isLeadFinderJobTerminal(job) ? "任务记录回放" : "正在跟随实时事件";
  prospectRadarController.update(model);
}
