// 引擎 CLI 任务：执行、收尾、恢复与定时器
import { syncAcquisitionCandidates, syncAcquisitionFindingsFromEvents } from "./acquisition.js";
import { BackgroundResearchPayload, persistBackgroundResearchRecord } from "./research/background.js";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { assembleDevelopmentEmailBrief, buildDevelopmentEmailFallback, buildDevelopmentEmailPrompt, checkDevelopmentEmailDraft, type DevelopmentEmailBrief, developmentEmailSignature, ensureDevelopmentEmailSignature, finalizePersonalization } from "../development-email-skill.js";
import { AI_ENGINE_ADAPTERS, aiEngineAdapterLabel, clampAiEngineTimeout, engineCliProfile, readTeamAiEngineSettings, RESEARCH_ENGINE_SOURCES, resolveEngineSource, type AiEngineAdapter } from "../ai-engine-settings.js";
import { acquisitionExtractedContacts, acquisitionPrimaryContact, applyResearchEnginePatch, buildEmailCliPrompt, buildResearchCliPrompt, type EngineAcquisitionCompany, extractAcquisitionFindings, extractEngineJson, normalizeAcquisitionCompanies, normalizeEmailPatch, normalizeKeyPeople, normalizeTenderReport, type ResearchKeyPerson, type TenderDailyReport } from "../ai-engine-prompts.js";
import { getAiEngineJobRepository, type AiEngineJob } from "../ai-engine-jobs.js";
import { ingestLeadSyncLeads, normalizeLeadSyncLeads } from "../lead-sync.js";
import { cliTaskDone, engineInlineWaitMilliseconds, EngineUnavailableError, enqueueEngineCliTask, pickEngineRunner, readEngineCliTask, waitForEngineCliTask } from "../ai-engine-service.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export function publicEngineJob(job: AiEngineJob) {
  return {
    id: job.id,
    kind: job.kind,
    entityType: job.entityType,
    entityId: job.entityId,
    source: job.source,
    adapter: job.adapter,
    adapterLabel: job.adapter ? aiEngineAdapterLabel(job.adapter) : "",
    runnerId: job.runnerId,
    cliTaskId: job.cliTaskId,
    status: job.status,
    engine: job.engine,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt
  };
}

export function engineJobRepositoryOrNull() {
  return getAiEngineJobRepository();
}

type EngineCliOutcome =
  | { pending: false; payload: Record<string, unknown> }
  | { pending: true; engineJob: ReturnType<typeof publicEngineJob>; cliTaskId: string; runnerName: string; engine: string };

export async function runEngineCliJob(user: SessionUser, input: {
  kind: "research" | "email" | "search" | "tender";
  entityType: string;
  entityId: string;
  request: Record<string, unknown>;
  prompt: string;
  runnerId?: string;
  /**
   * 本次任务临时指定的 CLI（搜客 / 自动流界面上的「执行引擎」下拉）。
   * 只影响这一次派单，不写回团队设置；目标机器没装该 CLI 时按替补顺序自动改用别的。
   */
  adapter?: string;
  /**
   * 请求内的等待窗口；缺省用 engineInlineWaitMilliseconds()（HTTP 请求场景，75 秒）。
   * 后台补写工序会传更大的值——它不在 HTTP 请求里，等久一点比"没等到就降级"更划算。
   */
  waitMs?: number;
}): Promise<EngineCliOutcome> {
  const repository = engineJobRepositoryOrNull();
  if (!repository) {
    throw new EngineUnavailableError("AI_ENGINE_REPOSITORY_UNAVAILABLE", "背调/开发信走 CLI 需要 MySQL 持久化档位", 503);
  }
  const settings = await readTeamAiEngineSettings(user.teamId);
  // 请求指定的引擎优先于团队首选；白名单外的值直接忽略，避免脏值把派单带偏。
  const requested = input.adapter && AI_ENGINE_ADAPTERS.includes(input.adapter as AiEngineAdapter)
    ? input.adapter as AiEngineAdapter
    : settings.cliAdapter;
  const choice = await pickEngineRunner(user, { ...settings, cliAdapter: requested, runnerId: input.runnerId?.trim() || settings.runnerId });
  const jobId = await repository.create({
    id: "",
    teamId: user.teamId,
    ownerId: user.id,
    createdBy: user.id,
    kind: input.kind,
    entityType: input.entityType,
    entityId: input.entityId,
    source: "cli",
    adapter: choice.adapter,
    runnerId: choice.runnerId,
    cliTaskId: "",
    status: "running",
    engine: choice.cliVersion ? `${aiEngineAdapterLabel(choice.adapter)} ${choice.cliVersion}` : aiEngineAdapterLabel(choice.adapter),
    requestJson: JSON.stringify(input.request),
    resultJson: "",
    errorMessage: ""
  });
  const enqueued = await enqueueEngineCliTask(user, choice, input.prompt, clampAiEngineTimeout(settings.cliTimeoutSeconds),
    // 按实际派给的 CLI 取模型 / 档位（首选不可用时 choice.adapter 可能是另一个 CLI）
    engineCliProfile(settings, choice.adapter),
    // 线索同步必须让 CLI 真正执行 skill 的命令（登录态读取、node 脚本、取数），
    // plan 档下 Bash 会被硬拒，这些任务只会返回一句「我准备加载技能」然后结束。
    input.entityType === "lead-sync" ? "trusted" : "read_only");
  await repository.setCliTask(jobId, enqueued.runnerId, enqueued.taskId, enqueued.engine);
  const job = await repository.get(jobId);
  if (!job) throw new EngineUnavailableError("AI_ENGINE_JOB_MISSING", "引擎作业创建失败", 500);

  const snapshot = await waitForEngineCliTask(user, enqueued.taskId, input.waitMs ?? engineInlineWaitMilliseconds(), 2_000,
    // 获客作业：请求内等待窗口也做增量入池——搜到一家就同步一家，不等任务结束。
    // 终态快照不同步（收尾函数会全量同步），避免两条路径竞争。
    (tick) => {
      if (input.kind === "search" && tick && !["succeeded", "failed", "cancelled"].includes(tick.status)) {
        void syncAcquisitionFindingsFromEvents(job, [...tick.events.map((event) => event.message), tick.resultText || ""])
          .catch(() => undefined);
      }
    });
  if (snapshot && snapshot.status !== "queued" && snapshot.status !== "claimed" && snapshot.status !== "running") {
    const payload = await finalizeEngineCliJob(user, job, snapshot);
    if (payload) return { pending: false, payload };
  }
  return {
    pending: true,
    engineJob: publicEngineJob(job),
    cliTaskId: enqueued.taskId,
    runnerName: enqueued.runnerName,
    engine: enqueued.engine
  };
}

async function finalizeEngineCliJobWithoutJson(
  user: SessionUser,
  job: AiEngineJob,
  snapshot: {
    resultText: string;
    outputTruncated?: boolean;
    events?: Array<{ eventType: string; message: string }>;
  }
): Promise<Record<string, unknown> | null> {
  const repository = engineJobRepositoryOrNull();
  if (!repository) return null;
  const finishedAt = new Date().toISOString();
  const context = (() => {
    try {
      return JSON.parse(job.requestJson || "{}") as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  // 原文摘要：即使结构读不出来，也要让用户能看到 CLI 到底说了什么
  const rawPreview = String(snapshot.resultText || "").replace(/\s+/gu, " ").trim().slice(0, 600);
  const cause = snapshot.outputTruncated
    ? "CLI 输出太长被截断，没能拿到完整 JSON"
    : rawPreview
      ? "CLI 返回的内容不是结构化 JSON（可能是 Markdown 表格或说明文字）"
      : "CLI 结束时没有返回任何内容";

  if (job.kind === "search") {
    const query = (context.query || {}) as Record<string, unknown>;
    await syncAcquisitionFindingsFromEvents(job, [
      ...(snapshot.events || []).map((event) => event.message),
      snapshot.resultText || ""
    ]);
    const since = String(job.createdAt || "");
    const rescued = getStore().websiteOpportunities.filter((item) =>
      item.ownerId === job.ownerId
      && item.source === "cli_acquisition"
      && (!since || item.createdAt >= since)
    ).length;
    const message = rescued > 0
      ? `${cause}；但执行过程中的流式输出里已有 ${rescued} 家企业入池，可在候选清单查看`
      : `${cause}，本次没有可用的获客结果，建议重新查询`;
    const succeeded = rescued > 0;
    const payload = {
      acquisition: { rawCount: rescued, created: rescued, evidenceUpdated: 0, unchanged: 0, excluded: 0, query },
      engineJob: publicEngineJob({ ...job, status: succeeded ? "succeeded" : "failed", finishedAt, errorMessage: succeeded ? "" : message }),
      degraded: true,
      rawPreview,
      message,
      pending: false
    };
    await repository.finish(job.id, succeeded ? "succeeded" : "failed", succeeded ? JSON.stringify(payload) : "", succeeded ? "" : message);
    return payload;
  }

  if (job.kind === "research") {
    const skeleton = context.skeleton as BackgroundResearchPayload | undefined;
    if (skeleton) {
      const research: BackgroundResearchPayload = {
        ...skeleton,
        engine: job.engine || skeleton.engine,
        completedAt: finishedAt,
        summary: skeleton.summary || `本机 CLI 未返回可解析的结论（${cause}），以下为 CRM 侧已核实的证据。`
      };
      await persistBackgroundResearchRecord(user, research);
      const payload = {
        research,
        applied: [],
        degraded: true,
        rawPreview,
        message: `背调已按 CRM 侧证据落档；${cause}`,
        engineJob: publicEngineJob({ ...job, status: "succeeded", finishedAt, errorMessage: "" }),
        pending: false
      };
      await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
      return payload;
    }
  }

  if (job.kind === "tender") {
    const report: TenderDailyReport = normalizeTenderReport(null, {
      engine: job.engine || "本机 CLI",
      completedAt: finishedAt,
      reportDate: typeof context.reportDate === "string" ? context.reportDate : finishedAt.slice(0, 10)
    });
    report.notes = [`${cause}${rawPreview ? `；返回内容摘要：${rawPreview.slice(0, 200)}` : ""}`];
    const payload = {
      report,
      degraded: true,
      rawPreview,
      message: cause,
      engineJob: publicEngineJob({ ...job, status: "succeeded", finishedAt, errorMessage: "" }),
      pending: false
    };
    await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
    return payload;
  }

  // 开发信：模板兜底的那份草稿仍然可用，用户要的是「有信可改」而不是「任务失败」
  const template = (context.response || {}) as Record<string, unknown>;
  const draft = { ...((template.draft || {}) as Record<string, unknown>) };
  const fallbackBody = String(draft.body || "");
  const brief = context.brief as DevelopmentEmailBrief | undefined;
  const message = `${cause}，已改用基础模板草稿，请人工润色后发送`;
  if (!fallbackBody) {
    await repository.finish(job.id, "failed", "", message);
    return {
      pending: false,
      failed: true,
      engineJob: publicEngineJob({ ...job, status: "failed", finishedAt, errorMessage: message }),
      message,
      rawPreview
    };
  }
  const finalSubject = String(draft.subject || "").slice(0, 160);
  const finalBody = ensureDevelopmentEmailSignature(fallbackBody.slice(0, 5600), String(context.signatureText || "")).slice(0, 6000);
  const payload: Record<string, unknown> = recalibrateDevelopmentEmailPayload({
    ...template,
    draft: { ...draft, subject: finalSubject, body: finalBody },
    quality: brief ? checkDevelopmentEmailDraft({ subject: finalSubject, body: finalBody }, brief) : null,
    degraded: true,
    rawPreview,
    message,
    engineJob: publicEngineJob({ ...job, status: "succeeded", finishedAt, errorMessage: "" }),
    pending: false
  }, brief, finalSubject, finalBody);
  await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
  return payload;
}

function recalibrateDevelopmentEmailPayload(
  payload: Record<string, unknown>,
  brief: DevelopmentEmailBrief | undefined,
  subject: string,
  body: string
): Record<string, unknown> {
  if (!brief) return payload;
  const current = payload.brief;
  if (!current || typeof current !== "object") return payload;
  const calibrated = finalizePersonalization(brief.personalization, { subject, body }, brief);
  return {
    ...payload,
    brief: {
      ...(current as Record<string, unknown>),
      personalization: {
        hook: calibrated.hook,
        relevance: calibrated.relevance,
        subjectAngle: calibrated.subjectAngle,
        ask: calibrated.ask,
        factsUsed: calibrated.factsUsed,
        angles: calibrated.angles,
        trace: calibrated.trace,
        difference: calibrated.difference,
        reasons: calibrated.reasons,
        personalized: calibrated.personalized
      }
    }
  };
}

export async function finalizeEngineCliJob(
  user: SessionUser,
  job: AiEngineJob,
  snapshot: {
    status: string;
    resultText: string;
    errorMessage: string;
    outputTruncated?: boolean;
    events?: Array<{ eventType: string; message: string }>;
  }
): Promise<Record<string, unknown> | null> {
  const repository = engineJobRepositoryOrNull();
  if (!repository) return null;
  const context = (() => {
    try {
      return JSON.parse(job.requestJson || "{}") as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();

  if (snapshot.status !== "succeeded") {
    const reason = snapshot.status === "cancelled"
      ? "本机 CLI 任务已被取消"
      : snapshot.errorMessage || "本机 CLI 执行失败";
    await repository.finish(job.id, "failed", "", reason);
    return {
      pending: false,
      failed: true,
      engineJob: publicEngineJob({ ...job, status: "failed", errorMessage: reason, finishedAt: new Date().toISOString() }),
      message: reason
    };
  }

  const parsed = extractEngineJson(snapshot.resultText);
  if (!parsed) {
    // 抠不出 JSON ≠ 挖不到东西。见 finalizeEngineCliJobWithoutJson 的说明。
    return finalizeEngineCliJobWithoutJson(user, job, snapshot);
  }

  const finishedAt = new Date().toISOString();
  const doneJob = { ...job, status: "succeeded" as const, finishedAt };
  // 线索同步：CLI 只负责取数，写库统一走 createLeadFromSource（幂等）。
  // 必须放在 kind === "search" 分支之前——它的 kind 也是 search，但产物是线索不是候选清单。
  if (job.entityType === "lead-sync") {
    const query = (context.query || {}) as Record<string, unknown>;
    const leads = normalizeLeadSyncLeads(parsed);
    const summary = ingestLeadSyncLeads(user, leads, {
      sourceLabel: String(query.sourceLabel || "Skill 同步"),
      skillName: String(query.skillName || "")
    });
    const notes = parsed && typeof parsed === "object" && typeof (parsed as Record<string, unknown>).notes === "string"
      ? String((parsed as Record<string, unknown>).notes)
      : "";
    await getStore().persist();
    const payload = { leadSync: { ...summary, notes }, engineJob: publicEngineJob(doneJob), pending: false };
    await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
    return payload;
  }
  if (job.kind === "search") {
    // 获客作业收尾：把 CLI 找到的公司直接同步进候选清单（website_opportunities）。
    // 无论用户还在不在页面上，这一步都必须发生——补收工序也会走这里。
    const query = (context.query || {}) as Record<string, unknown>;
    const companies = normalizeAcquisitionCompanies(parsed);
    const acquisition = await syncAcquisitionCandidates(user, query, companies);
    const payload = { acquisition: { ...acquisition, query }, engineJob: publicEngineJob(doneJob), pending: false };
    await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
    return payload;
  }
  if (job.kind === "research") {
    const skeleton = context.skeleton as BackgroundResearchPayload | undefined;
    if (!skeleton) {
      const reason = "引擎作业缺少背调骨架，无法回填结果";
      await repository.finish(job.id, "failed", "", reason);
      return { pending: false, failed: true, engineJob: publicEngineJob({ ...job, status: "failed", errorMessage: reason, finishedAt }), message: reason };
    }
    const { research, applied } = applyResearchEnginePatch(skeleton, parsed);
    research.engine = job.engine || research.engine;
    research.completedAt = finishedAt;
    await persistBackgroundResearchRecord(user, research);
    const payload = { research, engineJob: publicEngineJob(doneJob), applied, pending: false };
    await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
    return payload;
  }
  if (job.kind === "tender") {
    // 海外竞标日报收尾：规范化 CLI 的 JSON 结果并落档（ai_engine_jobs 即留档，
    // 不另建表）；空清单是合法结果——「宁空勿假」契约，前端会渲染空态。
    const report: TenderDailyReport = normalizeTenderReport(parsed, {
      engine: job.engine || "本机 CLI",
      completedAt: finishedAt,
      reportDate: typeof context.reportDate === "string" ? context.reportDate : finishedAt.slice(0, 10)
    });
    const payload = { report, engineJob: publicEngineJob(doneJob), pending: false };
    await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
    return payload;
  }

  const template = (context.response || {}) as Record<string, unknown>;
  const brief = context.brief as DevelopmentEmailBrief | undefined;
  const patch = normalizeEmailPatch(parsed);
  const draft = { ...((template.draft || {}) as Record<string, unknown>) };
  const fallbackBody = String(draft.body || "");
  if (!patch.body && !fallbackBody) {
    const reason = "引擎返回的开发信缺少正文，已丢弃";
    await repository.finish(job.id, "failed", "", reason);
    return { pending: false, failed: true, engineJob: publicEngineJob({ ...job, status: "failed", errorMessage: reason, finishedAt }), message: reason };
  }
  // 模型 / CLI 整段省略落款是实测发生过的，落款属于「按我的身份写信」的一部分 → 硬兜底补上
  const signatureText = String(context.signatureText || "");
  const finalSubject = (patch.subject || String(draft.subject || "")).slice(0, 160);
  const finalBody = ensureDevelopmentEmailSignature((patch.body || fallbackBody).slice(0, 5600), signatureText).slice(0, 6000);
  const finalDraft = { ...draft, subject: finalSubject, body: finalBody, engine: job.engine || String(draft.engine || "") };
  const payload: Record<string, unknown> = recalibrateDevelopmentEmailPayload({
    ...template,
    draft: finalDraft,
    quality: brief ? checkDevelopmentEmailDraft({ subject: finalSubject, body: finalBody }, brief) : null,
    engineJob: publicEngineJob(doneJob),
    pending: false
  }, brief, finalSubject, finalBody);
  const readiness = payload.readiness as Record<string, unknown> | undefined;
  if (readiness && typeof readiness === "object") {
    readiness.aiGenerated = true;
    readiness.aiConfigName = job.engine || (job.adapter ? aiEngineAdapterLabel(job.adapter) : "本机 CLI");
    readiness.aiError = "";
  }
  await repository.finish(job.id, "succeeded", JSON.stringify(payload), "");
  return payload;
}

/** 同一作业的按需收尾互斥：前端轮询和后台清扫器可能同时到达。 */
const settlingEngineJobs = new Set<string>();

/**
 * 按需收尾：浏览器还在盯着这条作业时，别等 5 分钟一次的后台清扫器。
 *
 * 后台清扫器（startAiEngineRecoveryScheduler）只在没人看的时候兜底；
 * 只要前端还在轮询，就应该在任务结束后的下一次轮询里把线索落库，
 * 否则用户会看到「已完成」却要等几分钟线索才出现。
 */
export async function settleEngineCliJobIfDone(user: SessionUser, job: AiEngineJob): Promise<boolean> {
  if (job.status !== "running" || !job.cliTaskId || settlingEngineJobs.has(job.id)) return false;
  settlingEngineJobs.add(job.id);
  try {
    const snapshot = await readEngineCliTask(user, job.cliTaskId);
    if (!snapshot || !cliTaskDone(snapshot.status)) return false;
    // 后台清扫器可能刚好抢先收掉：落库前再确认一次，别重复入库
    const latest = await engineJobRepositoryOrNull()?.get(job.id);
    if (latest && latest.status !== "running") return false;
    await finalizeEngineCliJob(user, job, snapshot);
    return true;
  } catch {
    // 收尾失败交给清扫器重试，不要把只读接口打成 500
    return false;
  } finally {
    settlingEngineJobs.delete(job.id);
  }
}

let aiEngineRecoveryTimer: NodeJS.Timeout | null = null;

let aiEngineRecoveryBusy = false;

async function recoverEngineCliJobs(reason: string) {
  const repository = engineJobRepositoryOrNull();
  if (!repository || aiEngineRecoveryBusy) return;
  aiEngineRecoveryBusy = true;
  try {
    const running = await repository.listRunning(50);
    let recovered = 0;
    for (const job of running) {
      const age = Date.now() - new Date(job.createdAt).getTime();
      if (!Number.isFinite(age) || age < 120_000) continue;
      const owner = getStore().users.find((item) => item.id === job.ownerId);
      if (!owner) {
        await repository.finish(job.id, "failed", "", "作业归属账号已不存在，无法收尾");
        recovered += 1;
        continue;
      }
      // 用「作业归属人」的身份读任务，避免越权；读不到（任务被清理）就留给人工核查。
      const snapshot = await readEngineCliTask(publicUser(owner), job.cliTaskId);
      // 关页面也不丢实时性：清扫器顺路把事件流里的 @@FOUND@@ 发现补同步进候选清单
      if (job.kind === "search" && snapshot) {
        void syncAcquisitionFindingsFromEvents(job, [
          ...snapshot.events.map((event) => event.message),
          snapshot.resultText || ""
        ]).catch(() => undefined);
      }
      if (!snapshot || !cliTaskDone(snapshot.status)) continue;
      await finalizeEngineCliJob(publicUser(owner), job, snapshot);
      recovered += 1;
    }
    if (recovered) console.log(`GoodJob CRM recovered ${recovered} unfinished AI engine job(s) (${reason})`);
  } catch (error) {
    console.error("AI engine job recovery failed", error);
  } finally {
    aiEngineRecoveryBusy = false;
  }
}

export function startAiEngineRecoveryScheduler() {
  if (process.env.AI_ENGINE_RECOVERY === "false") {
    console.log("GoodJob CRM AI engine job recovery disabled (AI_ENGINE_RECOVERY=false)");
    return;
  }
  const pollMs = Math.max(60_000, Number(process.env.AI_ENGINE_RECOVERY_POLL_MS || 300_000) || 300_000);
  aiEngineRecoveryTimer = setInterval(() => void recoverEngineCliJobs("scheduled"), pollMs);
  void recoverEngineCliJobs("startup");
}

export function stopAiEngineRecoveryScheduler() {
  if (aiEngineRecoveryTimer) clearInterval(aiEngineRecoveryTimer);
  aiEngineRecoveryTimer = null;
}

export function engineRequestWaitMs() {
  // CLI 任务动辄 1-5 分钟：内联等待只用来「给任务创建 + 前几秒执行留时间」，
  // 到点一律返回 202+jobId 交给前端轮询。以前默认等 75~180 秒——HTTP 请求挂死、
  // 界面像同步阻塞，等待动画要等响应回来才出现（2026-10-07 用户复盘：获客先改，
  // 背调/写信入口同日跟进）。需要旧行为可用环境变量调回（ACQUIRE 为兼容旧名保留）。
  const configured = Number(process.env.AI_ENGINE_REQUEST_WAIT_MS || process.env.AI_ENGINE_ACQUIRE_WAIT_MS || 10_000);
  if (!Number.isFinite(configured)) return 10_000;
  return Math.max(5_000, Math.min(600_000, Math.floor(configured)));
}
