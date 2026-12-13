// ---------------------------------------------------------------------------
// 抖音工作台 · 长任务执行器（串行、单例）
//
// 为什么要任务化：20 条批量确认 = 40 次串行 CLI 调用 ≈ 80~200 秒，
// nginx 默认 60 秒就断，前端会得到"请求失败"但服务端其实发了一半。
// 所以批量确认与发布都只落库 + 立刻返回 taskId，真正的执行在这里排队跑。
//
// 并发规则：全局单例，一次只跑一个任务。不新开线程 —— 沿用项目
// "监控类只许一条线程"的硬规则（CLI 本身也只有一个登录态）。
//
// 进程重启后 running 任务保持 running，不自动重跑：重复上传/重复发评论
// 的代价远高于"用户看到上次中断、自己点重试"。
// ---------------------------------------------------------------------------
import { getDouyinRepository } from "./douyin-repository.js";
import { approveDraft, runPublish, syncComments, type PublishPayload } from "./douyin-service.js";
import type { DouyinAccountRow, DouyinJobRow } from "./douyin-types.js";

let runnerPromise: Promise<void> | null = null;

export function isJobRunnerActive(): boolean {
  return runnerPromise !== null;
}

/** 有新任务时调一次；空队列时执行器自己退出，下次再调重新起 */
export function ensureJobRunner(): void {
  if (runnerPromise) return;
  runnerPromise = loop().finally(() => {
    runnerPromise = null;
  });
}

async function loop(): Promise<void> {
  const repository = getDouyinRepository();
  if (!repository) return;
  for (;;) {
    let job: DouyinJobRow | null = null;
    try {
      job = await repository.claimNextJob();
    } catch {
      return; // 取队列失败（库连接抖动）：退出，等下次触发
    }
    if (!job) return;
    try {
      await runJob(job);
    } catch (error) {
      await repository
        .patchJob(job.id, { status: "failed", errorText: String(error).slice(0, 500) })
        .catch(() => undefined);
    }
  }
}

async function resolveAccount(accountId: string): Promise<DouyinAccountRow | null> {
  const repository = getDouyinRepository();
  if (!repository) return null;
  return repository.getAccountById(accountId);
}

async function runJob(job: DouyinJobRow): Promise<void> {
  const repository = getDouyinRepository();
  if (!repository) return;
  const account = await resolveAccount(job.accountId);
  if (!account) {
    await repository.patchJob(job.id, { status: "failed", errorText: "账号已被删除" });
    return;
  }
  const context = { repository, account, teamId: job.teamId, actorId: job.createdBy };
  const patch = (value: Parameters<typeof repository.patchJob>[1]) => repository.patchJob(job.id, value);

  if (job.kind === "publish") {
    const raw = parsePayload<PublishPayload>(job.payloadJson);
    if (!raw.localPath || !raw.title) {
      await patch({ status: "failed", errorText: "任务参数缺失：localPath / title" });
      return;
    }
    const payload: PublishPayload = { ...raw, localPath: raw.localPath, title: raw.title };
    const previous = parsePayload<{ videoId?: string }>(job.resultJson);
    const result = await runPublish(context, payload, previous, async (update) => {
      await patch({ stage: update.stage, progress: update.progress });
    });
    await patch({ status: "succeeded", stage: "succeeded", progress: 100, resultJson: JSON.stringify(result) });
    return;
  }

  if (job.kind === "batch_reply") {
    const payload = parsePayload<{ ids?: string[] }>(job.payloadJson);
    const ids = Array.isArray(payload.ids) ? payload.ids.filter((id): id is string => typeof id === "string") : [];
    const results: Array<Record<string, unknown>> = [];
    let index = 0;
    for (const id of ids) {
      index += 1;
      try {
        const outcome = await approveDraft(context, id);
        results.push({ id, ...outcome });
      } catch (error) {
        // 单条失败不中断其余条目
        results.push({ id, ok: false, code: "exception", message: String(error).slice(0, 300) });
      }
      await patch({
        stage: `sent ${index}/${ids.length}`,
        progress: Math.min(99, Math.round((index / Math.max(1, ids.length)) * 100)),
        resultJson: JSON.stringify({ items: results })
      });
    }
    const failed = results.filter((item) => item.ok === false).length;
    await patch({
      status: failed === results.length && results.length > 0 ? "failed" : "succeeded",
      stage: "succeeded",
      progress: 100,
      resultJson: JSON.stringify({ items: results, failed }),
      errorText: failed ? `${failed} 条失败，详见结果明细` : ""
    });
    return;
  }

  if (job.kind === "radar_scan") {
    const payload = parsePayload<{ videoItemIds?: string[] }>(job.payloadJson);
    const videoItemIds = Array.isArray(payload.videoItemIds)
      ? payload.videoItemIds.filter((id): id is string => typeof id === "string")
      : [];
    const results: Array<Record<string, unknown>> = [];
    let index = 0;
    for (const itemId of videoItemIds) {
      index += 1;
      try {
        const synced = await syncComments(context, itemId, 50);
        results.push({ itemId, ...synced });
      } catch (error) {
        results.push({ itemId, ok: false, message: String(error).slice(0, 300) });
      }
      await patch({
        stage: `scanned ${index}/${videoItemIds.length}`,
        progress: Math.min(99, Math.round((index / Math.max(1, videoItemIds.length)) * 100)),
        resultJson: JSON.stringify({ items: results })
      });
    }
    await patch({ status: "succeeded", stage: "succeeded", progress: 100, resultJson: JSON.stringify({ items: results }) });
    return;
  }

  await patch({ status: "failed", errorText: `未知任务类型：${job.kind}` });
}

function parsePayload<T extends object>(raw: string): Partial<T> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Partial<T>) : {};
  } catch {
    return {};
  }
}

/**
 * 评论意图打分（确定性启发式）。
 *
 * 为什么不用大模型：这一层的产出会驱动"转线索"，模型漂移会让同一批评论
 * 今天判 80 分明天判 40 分，用户会认为数据是编的。关键词归因虽然粗糙，
 * 但可解释、可复核、零调用成本，且用户可以自己改关键词表。
 */
const PURCHASE_SIGNALS = ["多少钱", "价格", "报价", "怎么买", "想买", "采购", "批发", "代理", "经销", "联系方式", "电话", "微信", "加我"];
const QUESTION_SIGNALS = ["怎么", "如何", "能不能", "可以吗", "请问", "求解", "区别", "哪个好", "选型", "参数"];
const COMPETITOR_SIGNALS = ["我们也是", "同行", "厂家", "厂家直销", "我们家", "本公司"];

export function scoreCommentIntent(text: string): { score: number; label: "purchase" | "question" | "competitor" | "irrelevant" } {
  const value = (text || "").toLowerCase();
  if (!value.trim()) return { score: 0, label: "irrelevant" };
  const purchaseHits = PURCHASE_SIGNALS.filter((signal) => value.includes(signal)).length;
  const questionHits = QUESTION_SIGNALS.filter((signal) => value.includes(signal)).length;
  const competitorHits = COMPETITOR_SIGNALS.filter((signal) => value.includes(signal)).length;

  if (purchaseHits >= 2) return { score: 92, label: "purchase" };
  if (purchaseHits === 1) return { score: 78, label: "purchase" };
  if (questionHits >= 2) return { score: 62, label: "question" };
  if (questionHits === 1) return { score: 45, label: "question" };
  if (competitorHits >= 1) return { score: 20, label: "competitor" };
  return { score: 10, label: "irrelevant" };
}
