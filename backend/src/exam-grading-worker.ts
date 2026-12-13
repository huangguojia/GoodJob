/**
 * 自动改卷回收器。
 *
 * 交卷时如果能把卷子派给本地 CLI，结果不会当场回来 —— 这个 worker 负责定期去要：
 * 批完了就落分并发通知；失败、超时或任务丢了就按降级链退到模型/启发式。
 *
 * 另外它还兜住两类「没人管」的卷子：
 * - 超时自动交卷（过期路径不走提交接口，不会触发派单）；
 * - 派单中途失败或服务重启导致 gradingTaskId 丢失的。
 * 这两类只要还挂在 pending 上，就会被这里补批，不会永远卡住考生。
 */
import { getStore } from "./store.js";
import { isSubmittedExamAttempt } from "./server-core.js";
import { notifyExamGraded, notifyExamSubmitted, settleGradingAttempt, startAttemptGrading } from "./exam-grading.js";

export interface ExamGradingWorkerOptions {
  pollMs?: number;
}

export class ExamGradingWorker {
  private readonly pollMs: number;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(options: ExamGradingWorkerOptions = {}) {
    const requested = Number(options.pollMs);
    this.pollMs = Number.isFinite(requested) && requested > 0 ? Math.max(500, Math.trunc(requested)) : 15_000;
  }

  async start() {
    if (this.timer) return;
    await this.tick();
    this.timer = setInterval(() => void this.tick(), this.pollMs);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const store = getStore();
      const pending = store.examAttempts.filter((attempt) =>
        attempt.reviewStatus === "pending" && isSubmittedExamAttempt(attempt));
      let changed = false;
      for (const attempt of pending) {
        const exam = store.exams.find((item) => item.id === attempt.examId);
        if (!exam) continue;
        try {
          if (attempt.gradingTaskId) {
            const settled = await settleGradingAttempt(exam, attempt);
            if (settled) {
              changed = true;
              notifyExamGraded(exam, attempt);
            }
            continue;
          }
          // 没有任务号：超时交卷、历史数据或派单失败，补一次自动改卷
          const outcome = await startAttemptGrading(exam, attempt);
          changed = true;
          notifyExamSubmitted(exam, attempt, outcome);
          if (!outcome.deferred) notifyExamGraded(exam, attempt);
        } catch (error) {
          console.error(`GoodJob CRM exam grading skipped (${attempt.id}): ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (changed) await store.persist();
    } catch (error) {
      console.error(`GoodJob CRM exam grading worker failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.ticking = false;
    }
  }
}
