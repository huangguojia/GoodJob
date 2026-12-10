/**
 * 自动改卷内核。
 *
 * 判分口径、批阅落库、以及「本地 CLI → 模型 → 采分点启发式」这条降级链都在这里，
 * 路由和后台 worker 共用同一份实现 —— 算分规则只允许有一个真相。
 *
 * 设计原则：
 * - 每次自动改卷都必须写清 `gradingEngine` 与 `gradingRef`，卷面据此决定要不要提示复核；
 * - 本地 CLI 派单是异步的：先占位（pending + taskId），结果由 worker 回收；
 * - 任何一环失败都往下退，绝不让卷子无声无息地卡在待批阅。
 */
import { getStore } from "./store.js";
import { createInternalNotification, examQuestionsFor, isSubmittedExamAttempt } from "./server-core.js";
import { callAiModelResilient, extractJsonObject } from "./ai-model-runtime.js";
import { getLocalRunnerService } from "./integrations/integration-runtime.js";
import type {
  AiModelConfig,
  Exam,
  ExamAssignment,
  ExamAttempt,
  ExamGradingEngine,
  ExamQuestion,
  SessionUser
} from "./types.js";

/** 本地执行器超过这个时长没心跳就算离线，不再派单（publicRunner 的 online 是 30 秒，这里留点余量）。 */
const RUNNER_OFFLINE_MS = 120_000;
/** 派出去的任务最多等这么久，超时就降级，不让考生一直看不到成绩。 */
/** 回收侧的兜底阈值；正常以答卷上记录的 gradingTimeoutSec 为准。 */
const LOCAL_CLI_TIMEOUT_MS = 8 * 60_000;

/**
 * 派给本地 CLI 的时长预算。
 *
 * 简答题越多，模型需要读的题面越长，300 秒对 codex 这类执行器并不够 —— 实测单题也可能跑超 5 分钟。
 * 口径：60 秒打底 + 每题 60 秒，夹在 **180**~900 秒之间；执行器冷启动时再补 60 秒余量。
 * 下限从 120 提到 180 是因为实测「首轮 130s 左右被判超时、紧接着重批 22s 成功」——
 * 差的那点时间全在 codex 首次拉会话上，不该让考生为冷启动付一次降级。
 * 环境变量 EXAM_GRADING_TIMEOUT_SEC 可整体覆盖（覆盖时不再叠加冷启动余量）。
 * 派单时把这个值写进答卷，回收时按同一个值判超时，避免「派 600 秒、5 分钟就降级」的口径错位。
 */
export function gradingTimeoutSeconds(shortCount: number, coldStart = false) {
  const override = Number(process.env.EXAM_GRADING_TIMEOUT_SEC);
  if (Number.isFinite(override) && override >= 30) return Math.min(1800, Math.round(override));
  const base = Math.max(180, 60 + 60 * Math.max(1, shortCount));
  return Math.min(900, base + (coldStart ? 60 : 0));
}

/** 冷启动窗口：15 分钟内没给这台执行器派过单，就按冷启动算。 */
const COLD_START_WINDOW_MS = 15 * 60_000;
const lastDispatchAt = new Map<string, number>();

function isColdRunner(runnerId: string) {
  return Date.now() - (lastDispatchAt.get(runnerId) || 0) > COLD_START_WINDOW_MS;
}

function markRunnerDispatched(runnerId: string) {
  lastDispatchAt.set(runnerId, Date.now());
}
/** 模型改卷单次超时。 */
const MODEL_TIMEOUT_MS = 60_000;

const ADAPTER_PREFERENCE = ["codex", "antigravity", "workbuddy", "muse"] as const;

export function isShortQuestion(question: ExamQuestion) {
  return question.questionType === "short";
}

/** 已出分的作答：排除仍在批阅中的卷子，保证通过率、均分、最佳分不被 0 分污染。 */
export function isGradedAttempt(attempt: ExamAttempt) {
  return isSubmittedExamAttempt(attempt) && attempt.reviewStatus !== "pending";
}

/** 取考卷发布时的题目快照；没有快照就退回实时题库。 */
export function examQuestionsAtPublish(examId: string, user?: SessionUser) {
  const snapshot = getStore().examSnapshots.find((item) => item.examId === examId);
  const questions = snapshot?.questions?.length ? snapshot.questions : examQuestionsFor(examId, user);
  return user ? questions.filter((question) => !question.teamId || question.teamId === "all" || question.teamId === user.teamId) : questions;
}

export function examAssignmentFor(examId: string, userId: string) {
  return getStore().examAssignments.find((item) => item.examId === examId && item.userId === userId);
}

export function uniqueSortedIndexes(values: number[]) {
  return [...new Set(values)].sort((left, right) => left - right);
}

export function correctIndexesFor(question: ExamQuestion) {
  return uniqueSortedIndexes(question.answerIndexes?.length ? question.answerIndexes : [question.answerIndex]);
}

export function indexesEqual(left: number[], right: number[]) {
  const a = uniqueSortedIndexes(left);
  const b = uniqueSortedIndexes(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/**
 * 算分：等权与加权两种口径。
 *
 * 只有「每道题都显式设了正分」才走加权，否则按题数等权 —— 这样历史题库（points 全为 0）
 * 算出来的分数与改造前完全一致，不会让旧成绩漂移。
 */
export function scoreExamAnswers(
  questions: ExamQuestion[],
  answers: ExamAttempt["answers"],
  reviews: ExamAttempt["reviews"]
) {
  const weighted = questions.length > 0 && questions.every((question) => Number(question.points || 0) > 0);
  let earned = 0;
  let weightSum = 0;
  let correctCount = 0;
  let pending = false;
  for (const question of questions) {
    const weight = weighted ? Number(question.points || 0) : 1;
    weightSum += weight;
    if (isShortQuestion(question)) {
      const entry = reviews?.[question.id];
      const ratio = Number(entry?.score);
      if (entry && Number.isFinite(ratio)) {
        earned += (Math.min(100, Math.max(0, ratio)) / 100) * weight;
      } else {
        pending = true;
      }
      continue;
    }
    const rawAnswer = answers[question.id];
    const selectedIndexes = Array.isArray(rawAnswer) ? rawAnswer : rawAnswer == null ? [] : [rawAnswer as number];
    if (indexesEqual(selectedIndexes.filter((item) => typeof item === "number"), correctIndexesFor(question))) {
      earned += weight;
      correctCount += 1;
    }
  }
  const score = weightSum ? Math.round((earned / weightSum) * 100) : 0;
  return { score, correctCount, pending };
}

export function refreshExamAssignment(assignment: ExamAssignment) {
  const attempts = getStore().examAttempts
    .filter((item) => item.examId === assignment.examId && item.userId === assignment.userId && isSubmittedExamAttempt(item));
  const graded = attempts.filter(isGradedAttempt);
  const inProgress = getStore().examAttempts.find((item) => item.examId === assignment.examId && item.userId === assignment.userId && !isSubmittedExamAttempt(item));
  // 已交卷即计一次机会（含待批阅）；分数与通过判定只看已出分的卷子
  assignment.attemptCount = attempts.length;
  assignment.bestScore = graded.length ? Math.max(...graded.map((item) => item.score)) : 0;
  assignment.latestAttemptId = (inProgress || attempts[0])?.id || "";
  assignment.status = inProgress
    ? "in_progress"
    : graded.some((item) => item.passed)
      ? "passed"
      : graded.length
        ? "failed"
        : attempts.length
          // 只有待批阅的卷子：候选状态用 submitted 表达「已交卷待出分」
          ? "submitted"
          : "pending";
  assignment.updatedAt = new Date().toISOString();
}

export function refreshExamStats(exam: Exam) {
  const store = getStore();
  const attempts = store.examAttempts.filter((attempt) => attempt.examId === exam.id && isSubmittedExamAttempt(attempt));
  const questionCount = examQuestionsAtPublish(exam.id).length;
  exam.questionCount = questionCount || exam.questionCount;
  exam.passRate = attempts.length ? Math.round((attempts.filter((attempt) => attempt.passed).length / attempts.length) * 100) : exam.passRate;
  exam.updatedAt = new Date().toISOString();
}

/**
 * 批阅落库后重算：分数、通过判定、指派状态、考试统计一次补齐。
 * `gradeExamAttempt` 与自动改卷共用，保证「谁批的都走同一套算分」。
 */
export function applyAttemptReview(
  exam: Exam,
  attempt: ExamAttempt,
  reviewerId: string,
  meta?: { engine?: ExamGradingEngine; ref?: string; note?: string; keepTaskId?: boolean }
) {
  const questions = examQuestionsAtPublish(exam.id);
  const { score, correctCount, pending } = scoreExamAnswers(questions, attempt.answers, attempt.reviews);
  const now = new Date().toISOString();
  attempt.score = score;
  attempt.correctCount = correctCount;
  attempt.totalQuestions = questions.length;
  attempt.reviewStatus = pending ? "pending" : "reviewed";
  attempt.passed = !pending && score >= (exam.passScore || 80);
  attempt.reviewedById = reviewerId;
  attempt.reviewedAt = now;
  attempt.updatedAt = now;
  if (meta?.engine) attempt.gradingEngine = meta.engine;
  if (meta?.ref !== undefined) attempt.gradingRef = meta.ref;
  if (meta?.note !== undefined) attempt.gradingNote = meta.note;
  if (!meta?.keepTaskId) attempt.gradingTaskId = "";
  const assignment = examAssignmentFor(exam.id, attempt.userId);
  if (assignment) refreshExamAssignment(assignment);
  refreshExamStats(exam);
  return attempt;
}

/**
 * 简答题的启发式建议分。
 *
 * 口径写死在这里，是为了让"凭什么给这个分"可解释：
 * - 有采分点：命中率占 85 分，剩下的 15 分看有没有把话说清（只堆关键词的短答案要扣）；
 * - 没采分点：按作答完整度给档，明确标注需要人工对照参考答案确认。
 */
export function heuristicShortReview(question: ExamQuestion, answer: string) {
  const text = String(answer ?? "").trim();
  const keywords = (question.keywords || []).map((item) => String(item).trim()).filter(Boolean);
  const hits = keywords.filter((keyword) => text.includes(keyword));
  const misses = keywords.filter((keyword) => !text.includes(keyword));
  const chars = text.replace(/\s+/g, "").length;
  if (!text) {
    return { score: 0, comment: "未作答。", hits, misses };
  }
  if (!keywords.length) {
    const score = chars >= 120 ? 85 : chars >= 60 ? 75 : chars >= 20 ? 62 : 45;
    return { score, comment: `本题未设采分点，按作答完整度（${chars} 字）给建议分，请对照参考答案确认。`, hits, misses };
  }
  const coverage = hits.length / keywords.length;
  const depth = chars >= 60 ? 1 : chars >= 25 ? 0.7 : 0.45;
  const score = Math.round(100 * (coverage * 0.85 + depth * 0.15));
  const comment = misses.length
    ? `命中 ${hits.length}/${keywords.length} 个采分点，缺：${misses.join("、")}。`
    : `采分点全部覆盖（${keywords.join("、")}）。`;
  return { score, comment, hits, misses };
}

export function buildExamReviewPrompt(exam: Exam, items: Array<{ question: ExamQuestion; answer: string }>) {
  const blocks = items.map((item, index) => [
    `【第 ${index + 1} 题】id=${item.question.id}`,
    `题目：${item.question.stem}`,
    `参考答案：${item.question.referenceAnswer || "（未提供）"}`,
    `采分点：${(item.question.keywords || []).join("、") || "（未提供）"}`,
    `考生作答：${item.answer.trim().slice(0, 1500) || "（空白）"}`
  ].join("\n"));
  return [
    "你是外贸销售培训的阅卷老师。只依据题目给出的参考答案与采分点判分，不得补充题库之外的事实，也不得因为字数多就给高分。",
    "评分档：采分点全覆盖且表述准确 90-100；覆盖多数 70-89；覆盖一半 50-69；明显跑题或漏掉关键点 20-49；空白或完全错误 0-19。",
    "评语一句话，指出漏掉的采分点或表述问题，不写鼓励套话，不超过 60 字。",
    "严格只输出 JSON，不要 Markdown、不要解释：",
    '{"reviews":[{"id":"题目id","score":85,"comment":"..."}]}',
    `考试：${exam.title}（及格线 ${exam.passScore || 80} 分）`,
    ...blocks
  ].join("\n\n");
}

// ---------------------------------------------------------------------------
// 派单与降级
// ---------------------------------------------------------------------------

export interface AutoGradingOutcome {
  engine: ExamGradingEngine;
  ref: string;
  /** true = 已派给本地 CLI，结果等 worker 回收；false = 当场出分。 */
  deferred: boolean;
  note: string;
}

function shortAnswerItems(exam: Exam, attempt: ExamAttempt) {
  return examQuestionsAtPublish(exam.id)
    .filter(isShortQuestion)
    .map((question) => {
      const raw = attempt.answers[question.id];
      return { question, answer: typeof raw === "string" ? raw : "" };
    });
}

/**
 * 考试判分可用的模型配置（按优先级排好，最多取前几个尝试）。
 *
 * 顺序：发布人自己勾了「考试」用途的 → 发布人其它可用配置 → 本团队管理角色勾了「考试」的
 * → 本团队管理角色的其它配置。判分是系统动作，不该因为发卷人没配模型就整条链路掉到启发式；
 * 业务员的私有 key 不参与借用，借来的配置会写进 gradingNote，账目留痕。
 *
 * 返回列表而不是单个配置：某一家模型回一段散文、解析不出 JSON 时，换下一家再试，
 * 别让一个不听话的供应商把「模型兜底」这层直接废掉。
 */
function examAiConfigCandidates(exam: Exam): Array<{ config: AiModelConfig; borrowedFrom: string }> {
  const store = getStore();
  const usable = store.aiModelConfigs.filter((item) => item.enabled && item.apiKey && item.baseUrl && item.model);
  const newest = (list: AiModelConfig[]) => list.slice().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const ordered = (list: AiModelConfig[]) => [...newest(list.filter((item) => item.useExam)), ...newest(list.filter((item) => !item.useExam))];

  const own = ordered(usable.filter((item) => item.ownerId === exam.ownerId)).map((config) => ({ config, borrowedFrom: "" }));
  if (own.length) return own.slice(0, 3);

  const managers = new Set(store.users
    .filter((item) => item.teamId === exam.teamId && ["manager", "admin", "super_admin"].includes(item.role))
    .map((item) => item.id));
  return ordered(usable.filter((item) => item.teamId === exam.teamId && managers.has(item.ownerId)))
    .slice(0, 2)
    .map((config) => ({
      config,
      borrowedFrom: store.users.find((item) => item.id === config.ownerId)?.name || config.ownerId
    }));
}

function gradingActor(exam: Exam, fallback?: SessionUser): SessionUser | undefined {
  const store = getStore();
  const owner = store.users.find((item) => item.id === exam.ownerId);
  if (owner) return owner as unknown as SessionUser;
  return fallback;
}

/**
 * 某考生当前生效的借用授权。
 *
 * 授权跟着人走（管理员同意的是「这个人可以用我的机器」），不跟着某张卷子走 ——
 * 24 小时内他交的任何一场简答题都可以用；到期、被撤销即失效。
 */
export function activeRunnerGrants(requesterId: string) {
  const now = Date.now();
  return getStore().examRunnerGrants.filter((grant) =>
    grant.requesterId === requesterId
    && grant.status === "approved"
    && Boolean(grant.expiresAt)
    && Date.parse(grant.expiresAt) > now);
}

/**
 * 挑一台可用于改卷的执行器（系统代派：任务用 Runner 主人身份创建）。
 *
 * 优先级：
 *   1. 考生自己绑的 Runner（自己的机器自己批，最省钱也最合规）
 *   2. 管理员同意借给他的 Runner（一次性授权，默认 24 小时）
 *   3. 发布人绑的 Runner
 *   4. 同团队管理员/主管绑的 Runner（发布人本机没跑时的兜底）
 * 跨团队一律不用；离线超过阈值的不用。
 */
async function pickLocalRunner(exam: Exam, attempt: ExamAttempt, actor: SessionUser) {
  const service = getLocalRunnerService();
  if (!service) return null;
  const store = getStore();
  const teamId = exam.teamId || actor.teamId;
  const runners = await service.teamRunners(actor).catch(() => []);
  const grants = activeRunnerGrants(attempt.userId);
  const grantByRunner = new Map(grants.map((grant) => [grant.runnerId, grant]));
  const managers = new Set(
    store.users
      .filter((user) => user.status === "active" && user.teamId === teamId
        && (user.role === "admin" || user.role === "manager" || user.role === "super_admin"))
      .map((user) => user.id)
  );
  const usable = runners
    .filter((runner) => runner.status === "active")
    .filter((runner) => {
      const seen = runner.lastSeenAt ? Date.parse(runner.lastSeenAt) : NaN;
      return Number.isFinite(seen) && Date.now() - seen < RUNNER_OFFLINE_MS;
    })
    .filter((runner) => runner.teamId === teamId && runner.workspaces.length > 0);
  const tierOf = (runner: (typeof usable)[number]) => {
    if (runner.ownerId === attempt.userId) return 0;
    if (grantByRunner.has(runner.id)) return 1;
    if (runner.ownerId === exam.ownerId) return 2;
    if (managers.has(runner.ownerId)) return 3;
    return -1;
  };
  // 适配器健康度：看这台机器上每个适配器「最近一单」的结果。
  // 静态偏好（codex > antigravity > …）不能覆盖现实 —— 实测 codex 会卡在等待输入上跑不出结果，
  // 而同一台机器的 antigravity 22 秒就跑完。不按近期结果调整的话，简答题会被固定派给卡住的那个，
  // 每次都拖到超时才降级。
  const health = new Map<string, number>();
  await Promise.all(usable.map(async (runner) => {
    // 必须用 Runner 主人身份查：任务可见性按 owner 收口，用发卷人查会拿到空列表，
    // 健康度全部未知 → 又退回静态偏好，等于没改。
    const owner = store.users.find((user) => user.id === runner.ownerId) as unknown as SessionUser | undefined;
    const recent = await service.tasks(owner || actor, runner.id).catch(() => []);
    const latest = new Map<string, { status: string; startedAt: string; queuedAt: string }>();
    for (const task of recent) if (!latest.has(task.adapter)) latest.set(task.adapter, task);
    for (const [adapter, task] of latest) {
      const ageMs = Date.now() - Date.parse(task.startedAt || task.queuedAt || "");
      const stuck = (task.status === "running" || task.status === "queued") && ageMs > 5 * 60_000;
      const bad = task.status === "failed" || task.status === "cancelled" || stuck;
      health.set(`${runner.id}:${adapter}`, task.status === "succeeded" ? 0 : bad ? 2 : 1);
    }
  }));
  // 按「优先级 → 适配器近期健康度 → 静态偏好」三层排序
  const candidates: { runner: (typeof usable)[number]; tier: number; adapter: string }[] = [];
  for (const runner of usable) {
    const tier = tierOf(runner);
    if (tier < 0) continue;
    // 一台机器有几个可用的执行器就都作为候选，让近期健康度参与选择
    for (const adapter of ADAPTER_PREFERENCE) {
      if (!runner.capabilities.includes(adapter)) continue;
      candidates.push({ runner, tier, adapter });
    }
  }
  const healthOf = (runnerId: string, adapter: string) => health.get(`${runnerId}:${adapter}`) ?? 1;
  candidates.sort((left, right) => left.tier - right.tier
    || healthOf(left.runner.id, left.adapter) - healthOf(right.runner.id, right.adapter)
    || ADAPTER_PREFERENCE.indexOf(left.adapter as typeof ADAPTER_PREFERENCE[number]) - ADAPTER_PREFERENCE.indexOf(right.adapter as typeof ADAPTER_PREFERENCE[number]));
  const hit = candidates[0];
  if (!hit) return null;
  const adapter = hit.adapter as (typeof ADAPTER_PREFERENCE)[number];
  const owner = store.users.find((user) => user.id === hit.runner.ownerId);
  return {
    runner: hit.runner,
    adapter,
    workspace: hit.runner.workspaces[0],
    actor: (owner as unknown as SessionUser) || actor,
    grantId: grantByRunner.get(hit.runner.id)?.id || "",
    borrowed: Boolean(grantByRunner.get(hit.runner.id))
  };
}

/**
 * 交卷后的自动改卷入口。
 *
 * 顺序：本地 CLI（异步派单）→ 模型（同步）→ 启发式。每一步失败都把原因写进 gradingNote，
 * 最后由调用方统一 persist 与发站内信。
 */
export async function startAttemptGrading(
  exam: Exam,
  attempt: ExamAttempt,
  fallbackActor?: SessionUser
): Promise<AutoGradingOutcome> {
  const items = shortAnswerItems(exam, attempt);
  if (!items.length) {
    // 纯客观卷：选择题已由系统按标准答案判完，这里不该有任何批阅器介入
    attempt.gradingEngine = "system";
    return { engine: "system", ref: "", deferred: false, note: "这份卷子没有简答题，选择题已由系统判分" };
  }
  // 轮次从 1 起：交卷即第一轮批阅，之后每次「重新批阅」+1（审计与通知去重都靠它）
  attempt.gradingRound = Number(attempt.gradingRound || 1);
  const actor = gradingActor(exam, fallbackActor);
  if (actor) {
    try {
      const picked = await pickLocalRunner(exam, attempt, actor);
      if (picked) {
        const service = getLocalRunnerService();
        // 用跑手绑定人的身份派单：Runner 只接受自己可见的任务
        const coldStart = isColdRunner(picked.runner.id);
        const budget = gradingTimeoutSeconds(items.length, coldStart);
        const task = await service!.createTask(picked.actor, {
          runnerId: picked.runner.id,
          prompt: [
            "请批阅下面这份外贸销售培训考试的主观题答卷，只输出 JSON，不要写文件、不要改代码。",
            buildExamReviewPrompt(exam, items)
          ].join("\n\n"),
          workspace: picked.workspace,
          executionMode: "read_only",
          timeoutSeconds: budget,
          adapter: picked.adapter
        });
        attempt.gradingTaskId = task.id;
        attempt.gradingEngine = "local-cli";
        attempt.gradingRef = picked.runner.displayName;
        attempt.gradingRunnerId = picked.runner.id;
        attempt.gradingGrantId = picked.grantId;
        attempt.gradingStartedAt = new Date().toISOString();
        attempt.gradingTimeoutSec = budget;
        attempt.gradingNote = "";
        markRunnerDispatched(picked.runner.id);
        // 借用来的授权记一次使用：管理员由此能看出授权有没有真被用上
        if (picked.grantId) {
          const grant = getStore().examRunnerGrants.find((item) => item.id === picked.grantId);
          if (grant) {
            grant.usedCount = Number(grant.usedCount || 0) + 1;
            grant.lastUsedAt = attempt.gradingStartedAt;
            grant.lastUsedAttemptId = attempt.id;
            grant.updatedAt = attempt.gradingStartedAt;
          }
        }
        return {
          engine: "local-cli",
          ref: picked.runner.displayName,
          deferred: true,
          note: `已派给 ${picked.runner.displayName}（${picked.adapter}${coldStart ? "，冷启动 +60s" : ""}）${picked.borrowed ? "，借用授权" : ""}`
        };
      }
    } catch (error) {
      attempt.gradingNote = `本地 CLI 派单失败：${error instanceof Error ? error.message : "未知错误"}`;
    }
  }
  return autoGradeWithModelOrHeuristic(exam, attempt, attempt.gradingNote || "");
}

/**
 * 重新批阅：把这一卷打回待批阅，重走「本地 CLI → 模型 → 采分点」。
 *
 * 为什么需要它：CLI 超时或输出坏掉会降级成采分点建议分（来源标 heuristic）。
 * 没有回头路的话，管理员只能逐题手填。这里允许原地重批：
 * - 只清简答题的批阅结果，客观题分数永远由系统按标准答案重算，不受影响；
 * - 轮次 `gradingRound` +1，用于审计和站内信去重（重批后考生会重新收到成绩通知）。
 */
export async function regradeExamAttempt(exam: Exam, attempt: ExamAttempt, actor: SessionUser): Promise<AutoGradingOutcome> {
  const items = shortAnswerItems(exam, attempt);
  const now = new Date().toISOString();
  attempt.reviews = {};
  attempt.reviewStatus = "pending";
  attempt.gradingRound = Number(attempt.gradingRound || 1) + 1;
  attempt.regradedById = actor.id;
  attempt.regradedAt = now;
  attempt.gradingTaskId = "";
  attempt.gradingEngine = undefined;
  attempt.gradingRef = "";
  attempt.gradingNote = "";
  attempt.gradingStartedAt = "";
  attempt.gradingTimeoutSec = 0;
  attempt.gradingRunnerId = "";
  attempt.gradingGrantId = "";
  attempt.updatedAt = now;
  // 分数先回落到「只算客观题」的状态；简答批完再由 applyAttemptReview 重算总分
  const { score, correctCount } = scoreExamAnswers(examQuestionsAtPublish(exam.id), attempt.answers, {});
  attempt.score = score;
  attempt.correctCount = correctCount;
  attempt.passed = false;
  const assignment = examAssignmentFor(exam.id, attempt.userId);
  if (assignment) refreshExamAssignment(assignment);
  refreshExamStats(exam);
  if (!items.length) {
    attempt.reviewStatus = "none";
    attempt.gradingEngine = "system";
    return { engine: "system", ref: "", deferred: false, note: "这份卷子没有简答题，选择题已由系统判分" };
  }
  return startAttemptGrading(exam, attempt, actor);
}

/** 模型优先、失败退启发式，当场出分。 */
export async function autoGradeWithModelOrHeuristic(
  exam: Exam,
  attempt: ExamAttempt,
  carryNote = ""
): Promise<AutoGradingOutcome> {
  const items = shortAnswerItems(exam, attempt);
  const configs = examAiConfigCandidates(exam).slice(0, 2);
  const allowed = new Set(items.map((item) => item.question.id));
  let note = carryNote;
  if (!configs.length) note = [note, "没有可用的 AI 模型配置"].filter(Boolean).join("；");
  for (const { config, borrowedFrom } of configs) {
    const source = borrowedFrom ? `（借用 ${borrowedFrom} 的配置）` : "";
    try {
      const result = await callAiModelResilient(
        config,
        buildExamReviewPrompt(exam, items),
        16_000,
        MODEL_TIMEOUT_MS
      );
      const parsed = extractJsonObject(result.content) as Record<string, unknown> | null;
      const rawList = parsed && Array.isArray(parsed.reviews) ? parsed.reviews : Array.isArray(parsed) ? parsed : [];
      const reviews = { ...(attempt.reviews || {}) };
      let accepted = 0;
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const id = String(record.id ?? "").trim();
        const score = Number(record.score);
        if (!allowed.has(id) || !Number.isFinite(score)) continue;
        reviews[id] = {
          score: Math.min(100, Math.max(0, Math.round(score))),
          comment: String(record.comment ?? "").trim().slice(0, 300) || "模型未给出评语。",
          reviewedAt: new Date().toISOString()
        };
        accepted += 1;
      }
      if (!accepted) throw new Error("返回内容里没有可用的题目评分");
      attempt.reviews = reviews;
      const tried = note ? `${note}；` : "";
      applyAttemptReview(exam, attempt, "system", {
        engine: "model",
        ref: result.model,
        note: `${tried}已由模型 ${result.model} 批出${source}${accepted < items.length ? `，只返回 ${accepted}/${items.length} 题，其余按采分点补齐` : ""}`
      });
      return { engine: "model", ref: result.model, deferred: false, note: attempt.gradingNote || "" };
    } catch (error) {
      note = [note, `模型 ${config.model} 未参与：${error instanceof Error ? error.message : "未知错误"}${source}`].filter(Boolean).join("；");
    }
  }
  const reviews = { ...(attempt.reviews || {}) };
  for (const item of items) {
    if (reviews[item.question.id]) continue;
    const draft = heuristicShortReview(item.question, item.answer);
    reviews[item.question.id] = { score: draft.score, comment: draft.comment, reviewedAt: new Date().toISOString() };
  }
  attempt.reviews = reviews;
  applyAttemptReview(exam, attempt, "system", { engine: "heuristic", ref: "", note });
  return { engine: "heuristic", ref: "", deferred: false, note };
}

/**
 * 回收一份派给本地 CLI 的卷子。
 * 返回 true 表示这次调用把状态推进了（出分或降级），调用方需要 persist。
 */
export async function settleGradingAttempt(exam: Exam, attempt: ExamAttempt): Promise<boolean> {
  if (attempt.reviewStatus !== "pending" || !attempt.gradingTaskId) return false;
  const service = getLocalRunnerService();
  if (!service) {
    await autoGradeWithModelOrHeuristic(exam, attempt, "本地执行器服务不可用");
    return true;
  }
  const actor = gradingActor(exam);
  if (!actor) {
    await autoGradeWithModelOrHeuristic(exam, attempt, "找不到可用的发布人身份");
    return true;
  }
  let task;
  try {
    task = (await service.task(actor, attempt.gradingTaskId)).task;
  } catch (error) {
    await autoGradeWithModelOrHeuristic(exam, attempt, `查不到本地任务：${error instanceof Error ? error.message : "未知错误"}`);
    return true;
  }
  const startedAt = Date.parse(attempt.gradingStartedAt || task.queuedAt || "");
  const budgetMs = attempt.gradingTimeoutSec ? attempt.gradingTimeoutSec * 1000 : LOCAL_CLI_TIMEOUT_MS;
  const timedOut = Number.isFinite(startedAt) && Date.now() - startedAt > budgetMs + 30_000;
  // 执行器半路掉线：任务挂在 queued/running 上不会有人领，等满预算纯属让考生干等。
  // 离线超过 2 分钟就直接走模型/启发式，把「一直待批阅」缩到约 2 分钟。
  if (task.status === "queued" || task.status === "running") {
    const runnerId = attempt.gradingRunnerId || task.runnerId;
    const runner = await service.teamRunners(actor)
      .then((list) => list.find((item) => item.id === runnerId) || null)
      .catch(() => null);
    const seenAt = runner?.lastSeenAt ? Date.parse(runner.lastSeenAt) : NaN;
    if (runner && Number.isFinite(seenAt) && Date.now() - seenAt > RUNNER_OFFLINE_MS) {
      await service.cancel(actor, attempt.gradingTaskId).catch(() => undefined);
      await autoGradeWithModelOrHeuristic(exam, attempt, `执行器「${attempt.gradingRef || runner.displayName}」已离线，任务没有跑起来，已改走模型兜底`);
      return true;
    }
  }
  if (task.status === "succeeded") {
    try {
      const parsed = extractJsonObject(task.resultText) as Record<string, unknown> | null;
      const rawList = parsed && Array.isArray(parsed.reviews) ? parsed.reviews : Array.isArray(parsed) ? parsed : [];
      const allowed = new Set(shortAnswerItems(exam, attempt).map((item) => item.question.id));
      const reviews = { ...(attempt.reviews || {}) };
      let accepted = 0;
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object") continue;
        const record = entry as Record<string, unknown>;
        const id = String(record.id ?? "").trim();
        const score = Number(record.score);
        if (!allowed.has(id) || !Number.isFinite(score)) continue;
        reviews[id] = {
          score: Math.min(100, Math.max(0, Math.round(score))),
          comment: String(record.comment ?? "").trim().slice(0, 300) || "本地 CLI 未给出评语。",
          reviewedAt: new Date().toISOString()
        };
        accepted += 1;
      }
      if (!accepted) throw new Error("本地 CLI 输出里没有可用评分");
      attempt.reviews = reviews;
      applyAttemptReview(exam, attempt, "system", {
        engine: "local-cli",
        ref: attempt.gradingRef || "",
        note: accepted < allowed.size ? `本地 CLI 只返回 ${accepted}/${allowed.size} 题，其余按采分点补齐` : ""
      });
      return true;
    } catch (error) {
      await autoGradeWithModelOrHeuristic(exam, attempt, `本地 CLI 输出无法解析：${error instanceof Error ? error.message : "未知错误"}`);
      return true;
    }
  }
  if (task.status === "failed" || task.status === "cancelled") {
    await autoGradeWithModelOrHeuristic(exam, attempt, `本地 CLI 任务${task.status === "failed" ? "失败" : "被取消"}：${task.errorMessage || "无详细信息"}`);
    return true;
  }
  if (timedOut) {
    await service.cancel(actor, attempt.gradingTaskId).catch(() => undefined);
    await autoGradeWithModelOrHeuristic(exam, attempt, "本地 CLI 超时未返回，已自动降级");
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 站内信
// ---------------------------------------------------------------------------

/** 交卷时通知发布人与团队主管：卷子进来了，正在/已经批。 */
export function notifyExamSubmitted(exam: Exam, attempt: ExamAttempt, outcome: AutoGradingOutcome) {
  const store = getStore();
  const candidate = store.users.find((item) => item.id === attempt.userId);
  const teamId = exam.teamId || candidate?.teamId || "";
  const recipients = new Set<string>();
  if (exam.ownerId) recipients.add(exam.ownerId);
  for (const user of store.users) {
    if (user.status !== "active" || user.teamId !== teamId) continue;
    if (user.role === "admin" || user.role === "manager") recipients.add(user.id);
  }
  const engineText = outcome.deferred
    ? `已派给本地 CLI「${outcome.ref}」自动批阅`
    : outcome.engine === "model"
      ? `已由 AI 模型「${outcome.ref || "默认模型"}」批出`
      : "已按采分点给出建议分，建议人工复核";
  const subject = outcome.deferred ? "有试卷交给 CLI 批阅" : "有试卷已自动出分";
  const content = `${candidate?.name || "考生"}提交了《${exam.title}》，${engineText}。${outcome.note ? `备注：${outcome.note}` : ""}`;
  return [...recipients]
    .filter((id) => id !== attempt.userId)
    .map((recipientId) => createInternalNotification({
      senderId: "system",
      recipientId,
      teamId,
      subject,
      content,
      relatedType: "exam",
      relatedId: exam.id,
      idempotencyKey: `exam-submitted:${attempt.id}:${recipientId}`
    }))
    .filter(Boolean);
}

/** 出分后通知考生本人（以及发布人）。 */
export function notifyExamGraded(exam: Exam, attempt: ExamAttempt) {
  const store = getStore();
  const reviewNote = attempt.gradingEngine === "local-cli"
    ? `由本地 CLI「${attempt.gradingRef || "执行器"}」批阅`
    : attempt.gradingEngine === "model"
      ? `由 AI 模型「${attempt.gradingRef || "默认模型"}」批阅`
      : attempt.gradingEngine === "manual"
        ? "由主管人工批阅"
        : "按采分点自动给出建议分，建议复核";
  const teamId = exam.teamId || store.users.find((item) => item.id === attempt.userId)?.teamId || "";
  const content = `《${exam.title}》成绩已出：${attempt.score} 分，${attempt.passed ? "已通过" : "未通过"}（及格线 ${exam.passScore || 80} 分）。${reviewNote}。`;
  const targets = new Set<string>([attempt.userId]);
  if (exam.ownerId) targets.add(exam.ownerId);
  return [...targets]
    .map((recipientId) => createInternalNotification({
      senderId: "system",
      recipientId,
      teamId,
      subject: "考试成绩已出",
      content,
      relatedType: "exam",
      relatedId: exam.id,
      idempotencyKey: `exam-graded:${attempt.id}:${attempt.gradingRound || 1}:${recipientId}`
    }))
    .filter(Boolean);
}
