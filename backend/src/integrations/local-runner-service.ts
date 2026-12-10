import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { canSeeOwner } from "../auth.js";
import type { SessionUser } from "../types.js";
import type { LocalRunnerRepository, LocalRunnerVisibility } from "./local-runner-repository.js";
import type {
  LocalRunner,
  LocalRunnerAdapter,
  LocalRunnerExecutionMode,
  LocalRunnerTask,
  LocalRunnerTaskEvent
} from "./local-runner-types.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const now = () => new Date().toISOString();
const future = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();

/**
 * 配对码有效期。默认 30 分钟：用户要「在网页生成 → 切到本机终端执行」，中间还要装包/检测 CLI，
 * 10 分钟经常不够；要更严可以设 LOCAL_RUNNER_PAIRING_TTL_MINUTES（最小 10 分钟）。
 */
function pairingTtlMilliseconds() {
  const configured = Number(process.env.LOCAL_RUNNER_PAIRING_TTL_MINUTES || 30);
  const minutes = Number.isFinite(configured) ? Math.min(7 * 24 * 60, Math.max(10, Math.floor(configured))) : 30;
  return minutes * 60_000;
}

function serviceError(code: string, message: string, status = 400): never {
  throw Object.assign(new Error(message), { code, status });
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizedWorkspaces(input: string[]) {
  return [...new Set(input.map((item) => item.trim()).filter((item) => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/u.test(item) && item.length <= 1000))].slice(0, 20);
}

/** 本地 Runner 支持的能力：codex（含独立浏览器）、workbuddy（WorkBuddy CLI）、muse（Muse Code） */
const knownCapabilities = (input: string[]) => [
  ...new Set(input.filter((item) => item === "codex" || item === "browser" || item === "workbuddy" || item === "muse" || item === "antigravity"))
];

/** 任务适配器 → 展示名 */
const adapterLabel = (adapter: LocalRunnerAdapter) =>
  adapter === "workbuddy" ? "WorkBuddy CLI"
    : adapter === "muse" ? "Muse Code"
      : adapter === "antigravity" ? "Antigravity CLI"
        : "Codex CLI";

const adapterUnavailable = (adapter: LocalRunnerAdapter) => ({
  workbuddy: { code: "LOCAL_RUNNER_WORKBUDDY_UNAVAILABLE", message: "该 Runner 未检测到 WorkBuddy CLI" },
  muse: { code: "LOCAL_RUNNER_MUSE_UNAVAILABLE", message: "该 Runner 未检测到 Muse Code（muse CLI）" },
  antigravity: { code: "LOCAL_RUNNER_ANTIGRAVITY_UNAVAILABLE", message: "该 Runner 未检测到 Antigravity CLI（agy）" },
  codex: { code: "LOCAL_RUNNER_CODEX_UNAVAILABLE", message: "该 Runner 未检测到 Codex CLI" }
}[adapter]);

function publicRunner(runner: LocalRunner) {
  const online = runner.status === "active" && Boolean(runner.lastSeenAt)
    && Date.now() - new Date(runner.lastSeenAt).getTime() < 30_000;
  return {
    id: runner.id, teamId: runner.teamId, ownerId: runner.ownerId, displayName: runner.displayName,
    status: runner.status, online, hostname: runner.hostname, platform: runner.platform,
    runnerVersion: runner.runnerVersion, codexVersion: runner.codexVersion,
    workbuddyVersion: runner.workbuddyVersion,
    museVersion: runner.museVersion,
    antigravityVersion: runner.antigravityVersion,
    capabilities: runner.capabilities, workspaces: runner.workspaces, lastSeenAt: runner.lastSeenAt,
    lastError: runner.lastError, createdAt: runner.createdAt, updatedAt: runner.updatedAt,
    revokedAt: runner.revokedAt
  };
}

function publicTask(task: LocalRunnerTask) {
  const { leaseHash: _leaseHash, ...safe } = task;
  return safe;
}

/**
 * 单次任务提示词上限。
 *
 * 原先是 2 万字符，但获客提示词要带 CRM 查重名录（客户 + 线索 + 历史候选），
 * 名录一涨就整单被拒；报错又写成「不能为空」，看起来像前端漏传参数（2026-11-22 实际故障）。
 * 提示词是通过 stdin 交给 CLI 的，不受 argv 长度限制，放宽到 20 万字符只作安全阀。
 */
export const LOCAL_RUNNER_PROMPT_MAX_CHARS = 200_000;

export class LocalRunnerService {
  constructor(private readonly repository: LocalRunnerRepository) {}

  private visibility(actor: SessionUser): LocalRunnerVisibility {
    if (actor.iamDataScope?.tenantWide) return { teamId: actor.teamId };
    const ownerIds = actor.iamDataScope?.ownerIds?.filter(Boolean) || [actor.id];
    return { teamId: actor.teamId, ownerIds: [...new Set([actor.id, ...ownerIds])] };
  }

  private canAccess(actor: SessionUser, ownerId: string, teamId: string) {
    if (teamId !== actor.teamId) return false;
    if (ownerId === actor.id) return true;
    if (actor.iamDataScope?.tenantWide) return true;
    if (actor.iamDataScope?.ownerIds?.includes(ownerId)) return true;
    return actor.iamDataScope ? false : canSeeOwner(actor, ownerId, teamId);
  }

  async createPairing(actor: SessionUser, deviceName: string) {
    const raw = randomBytes(6).toString("hex").toUpperCase();
    const code = `GJ-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
    const createdAt = now();
    const ttl = pairingTtlMilliseconds();
    const expiresAt = future(ttl);
    await this.repository.createPairing({
      id: `lrp_${randomUUID()}`, codeHash: sha256(code), teamId: actor.teamId,
      ownerId: actor.id, createdBy: actor.id, deviceName: deviceName.trim() || "我的电脑",
      expiresAt, consumedAt: "", runnerId: "", createdAt
    });
    // expiresInSeconds 让前端倒计时不必依赖浏览器时钟（本机时间偏了也能算对）
    return { pairingCode: code, expiresAt, expiresInSeconds: Math.round(ttl / 1000) };
  }

  async pair(input: {
    code: string; displayName: string; hostname: string; platform: string; runnerVersion: string;
    codexVersion: string; workbuddyVersion: string; museVersion?: string; antigravityVersion?: string; capabilities: string[]; workspaces: string[];
  }) {
    const runnerId = `lrr_${randomUUID()}`;
    const secret = randomBytes(32).toString("base64url");
    const token = `gjr_${runnerId}.${secret}`;
    const createdAt = now();
    const runner: LocalRunner = {
      id: runnerId, teamId: "", ownerId: "", displayName: input.displayName.trim().slice(0, 160) || "GoodJob Runner",
      status: "active", tokenHash: sha256(token), tokenFingerprint: sha256(token).slice(0, 12),
      hostname: input.hostname.slice(0, 200), platform: input.platform.slice(0, 80),
      runnerVersion: input.runnerVersion.slice(0, 40), codexVersion: input.codexVersion.slice(0, 80),
      workbuddyVersion: input.workbuddyVersion.slice(0, 80),
      museVersion: (input.museVersion || "").slice(0, 80),
      antigravityVersion: (input.antigravityVersion || "").slice(0, 80),
      capabilities: knownCapabilities(input.capabilities),
      workspaces: normalizedWorkspaces(input.workspaces), lastSeenAt: createdAt, lastError: "",
      createdAt, updatedAt: createdAt, revokedAt: ""
    };
    if (!runner.workspaces.length) serviceError("LOCAL_RUNNER_WORKSPACE_REQUIRED", "至少需要授权一个绝对路径工作目录");
    const pairing = await this.repository.consumePairing({ codeHash: sha256(input.code.trim().toUpperCase()), runner });
    if (!pairing) serviceError("LOCAL_RUNNER_PAIRING_INVALID", "配对码无效、已使用或已过期", 401);
    return { runner: publicRunner({ ...runner, teamId: pairing.teamId, ownerId: pairing.ownerId }), token };
  }

  async authenticate(rawToken: string) {
    const match = rawToken.match(/^gjr_(lrr_[0-9a-f-]{36})\.([A-Za-z0-9_-]{32,})$/u);
    if (!match) serviceError("LOCAL_RUNNER_TOKEN_INVALID", "Runner 凭证无效", 401);
    const runner = await this.repository.getRunner(match[1]);
    if (!runner || runner.status !== "active" || !runner.tokenHash || !safeEqual(runner.tokenHash, sha256(rawToken))) {
      serviceError("LOCAL_RUNNER_TOKEN_INVALID", "Runner 凭证无效或已撤销", 401);
    }
    return runner;
  }

  async runners(actor: SessionUser) {
    return (await this.repository.listRunners(this.visibility(actor))).map(publicRunner);
  }

  /**
   * 本团队里可见的 Runner —— 用于「借用同事/管理员的 CLI 改卷」。
   * 只暴露展示信息（不含令牌、租约），队友能知道有哪台机器可以申请，而不是靠猜。
   */
  async teamRunners(actor: SessionUser) {
    return (await this.repository.listRunners({ teamId: actor.teamId })).map(publicRunner);
  }

  async revoke(actor: SessionUser, id: string) {
    const runner = await this.repository.getRunner(id);
    if (!runner || !this.canAccess(actor, runner.ownerId, runner.teamId)) serviceError("LOCAL_RUNNER_NOT_FOUND", "Runner 不存在或无权访问", 404);
    await this.repository.revokeRunner(id);
    return publicRunner({ ...runner, status: "revoked", revokedAt: now(), updatedAt: now(), tokenHash: "" });
  }

  async heartbeat(runner: LocalRunner, input: {
    hostname?: string; platform?: string; runnerVersion?: string; codexVersion?: string; workbuddyVersion?: string; museVersion?: string; antigravityVersion?: string;
    capabilities?: string[]; workspaces?: string[]; lastError?: string; taskId?: string; leaseToken?: string;
  }) {
    const reportedWorkspaces = input.workspaces ? normalizedWorkspaces(input.workspaces) : undefined;
    const reducedWorkspaces = reportedWorkspaces?.filter((workspace) => runner.workspaces.includes(workspace));
    const reportedCapabilities = input.capabilities ? knownCapabilities(input.capabilities) : undefined;
    await this.repository.touchRunner(runner.id, {
      hostname: input.hostname?.slice(0, 200), platform: input.platform?.slice(0, 80),
      runnerVersion: input.runnerVersion?.slice(0, 40), codexVersion: input.codexVersion?.slice(0, 80),
      workbuddyVersion: input.workbuddyVersion?.slice(0, 80),
      museVersion: input.museVersion?.slice(0, 80),
      antigravityVersion: input.antigravityVersion?.slice(0, 80),
      capabilities: reportedCapabilities,
      workspaces: reducedWorkspaces?.length ? reducedWorkspaces : undefined,
      lastError: input.lastError?.slice(0, 1000)
    });
    if (!input.taskId || !input.leaseToken) return { ok: true, cancelRequested: false };
    return this.repository.heartbeatTask(input.taskId, runner.id, sha256(input.leaseToken), future(30_000));
  }

  async createTask(actor: SessionUser, input: {
    runnerId: string; prompt: string; workspace: string; executionMode: LocalRunnerExecutionMode;
    timeoutSeconds: number; adapter?: LocalRunnerAdapter;
  }) {
    const runner = await this.repository.getRunner(input.runnerId);
    if (!runner || runner.status !== "active" || !this.canAccess(actor, runner.ownerId, runner.teamId)) {
      serviceError("LOCAL_RUNNER_NOT_FOUND", "Runner 不存在、已停用或无权访问", 404);
    }
    if (!runner.workspaces.includes(input.workspace)) {
      serviceError("LOCAL_RUNNER_WORKSPACE_DENIED", "该工作目录未在本机 Runner 授权范围内", 403);
    }
    const adapter: LocalRunnerAdapter = input.adapter === "workbuddy" ? "workbuddy"
      : input.adapter === "muse" ? "muse"
        : input.adapter === "antigravity" ? "antigravity"
          : "codex";
    if (!runner.capabilities.includes(adapter)) {
      const unavailable = adapterUnavailable(adapter);
      serviceError(unavailable.code, unavailable.message, 409);
    }
    const createdAt = now();
    const task: LocalRunnerTask = {
      id: `lrt_${randomUUID()}`, runnerId: runner.id, teamId: runner.teamId, ownerId: runner.ownerId,
      createdBy: actor.id, adapter, prompt: input.prompt.trim(), workspace: input.workspace,
      executionMode: input.executionMode, timeoutSeconds: Math.max(30, Math.min(86_400, input.timeoutSeconds)),
      status: "queued", attemptCount: 0, leaseHash: "", leaseExpiresAt: "", cancelRequestedAt: "",
      resultText: "", errorMessage: "", outputTruncated: false, codexThreadId: "",
      createdAt, queuedAt: createdAt, startedAt: "", finishedAt: "", updatedAt: createdAt
    };
    if (!task.prompt) serviceError("LOCAL_RUNNER_PROMPT_EMPTY", "任务内容不能为空");
    if (task.prompt.length > LOCAL_RUNNER_PROMPT_MAX_CHARS) {
      serviceError(
        "LOCAL_RUNNER_PROMPT_TOO_LONG",
        `任务内容 ${task.prompt.length} 字符，超过 ${LOCAL_RUNNER_PROMPT_MAX_CHARS} 字符上限，已拒绝派单`
      );
    }
    await this.repository.createTask(task);
    await this.repository.appendEvent({
      taskId: task.id, runnerId: task.runnerId, teamId: task.teamId, ownerId: task.ownerId,
      eventType: "status", message: `任务已进入本地执行队列（${adapterLabel(adapter)}）`, payload: { adapter }, createdAt
    });
    return publicTask(task);
  }

  async tasks(actor: SessionUser, runnerId = "") {
    await this.repository.recoverStaleTasks();
    return (await this.repository.listTasks(this.visibility(actor), runnerId, 100)).map(publicTask);
  }

  async task(actor: SessionUser, id: string) {
    await this.repository.recoverStaleTasks();
    const task = await this.repository.getTask(id);
    if (!task || !this.canAccess(actor, task.ownerId, task.teamId)) serviceError("LOCAL_RUNNER_TASK_NOT_FOUND", "任务不存在或无权访问", 404);
    return { task: publicTask(task), events: await this.repository.listTaskEvents(id, 300) };
  }

  /**
   * 轻量任务摘要：给「本机 CLI 健康检查 / 排队诊断」用。
   * 不返回 prompt_text / result_text，避免健康检查把几十 KB 的正文拉回浏览器。
   */
  async taskBriefs(actor: SessionUser, runnerId: string, limit = 8) {
    const runner = await this.repository.getRunner(runnerId);
    if (!runner || runner.status !== "active") serviceError("LOCAL_RUNNER_NOT_FOUND", "Runner 不存在或已停用", 404);
    if (!this.canAccess(actor, runner.ownerId, runner.teamId)) serviceError("LOCAL_RUNNER_NOT_FOUND", "Runner 不存在或无权访问", 404);
    await this.repository.recoverStaleTasks(runnerId);
    return this.repository.listTaskBriefs(runnerId, limit);
  }

  /** 该 Runner 当前是否有任务在跑（Runner 同时只执行一个任务，排队时长基本由它决定） */
  async activeTaskCount(actor: SessionUser, runnerId: string) {
    const runner = await this.repository.getRunner(runnerId);
    if (!runner || runner.status !== "active" || !this.canAccess(actor, runner.ownerId, runner.teamId)) return 0;
    return this.repository.countActiveTasks(runnerId);
  }

  async cancel(actor: SessionUser, id: string) {
    const task = await this.repository.getTask(id);
    if (!task || !this.canAccess(actor, task.ownerId, task.teamId)) serviceError("LOCAL_RUNNER_TASK_NOT_FOUND", "任务不存在或无权访问", 404);
    if (!["queued", "running"].includes(task.status)) return publicTask(task);
    const updated = await this.repository.cancelTask(id);
    if (!updated) serviceError("LOCAL_RUNNER_TASK_CONFLICT", "任务状态已变化，请刷新后重试", 409);
    await this.repository.appendEvent({
      taskId: task.id, runnerId: task.runnerId, teamId: task.teamId, ownerId: task.ownerId,
      eventType: "status", message: task.status === "queued" ? "任务已取消" : "已请求本机停止任务",
      payload: {}, createdAt: now()
    });
    return publicTask(updated);
  }

  async claim(runner: LocalRunner) {
    await this.repository.touchRunner(runner.id, {});
    await this.repository.recoverStaleTasks(runner.id);
    const leaseToken = randomBytes(32).toString("base64url");
    const task = await this.repository.claimTask(runner.id, sha256(leaseToken), future(30_000));
    if (!task) return null;
    await this.repository.appendEvent({
      taskId: task.id, runnerId: task.runnerId, teamId: task.teamId, ownerId: task.ownerId,
      eventType: "status", message: "本地 Runner 已领取任务", payload: { attempt: task.attemptCount }, createdAt: now()
    });
    return { task: publicTask(task), leaseToken };
  }

  async appendEvent(runner: LocalRunner, taskId: string, leaseToken: string, input: {
    eventType: LocalRunnerTaskEvent["eventType"]; message: string; payload?: Record<string, unknown>;
  }) {
    return this.appendEvents(runner, taskId, leaseToken, [input]);
  }

  async appendEvents(runner: LocalRunner, taskId: string, leaseToken: string, inputs: Array<{
    eventType: LocalRunnerTaskEvent["eventType"]; message: string; payload?: Record<string, unknown>;
  }>) {
    const task = await this.repository.getTask(taskId);
    if (!task || task.runnerId !== runner.id || !task.leaseHash || !safeEqual(task.leaseHash, sha256(leaseToken))) {
      serviceError("LOCAL_RUNNER_LEASE_INVALID", "任务租约无效或已过期", 409);
    }
    const createdAt = Date.now();
    await this.repository.appendEvents(inputs.slice(0, 50).map((input, index) => ({
      taskId, runnerId: runner.id, teamId: task.teamId, ownerId: task.ownerId,
      eventType: input.eventType, message: input.message.slice(0, 8000), payload: input.payload || {},
      createdAt: new Date(createdAt + index).toISOString()
    })));
    return { ok: true };
  }

  async complete(runner: LocalRunner, taskId: string, leaseToken: string, input: {
    status: "succeeded" | "failed" | "cancelled"; resultText: string; errorMessage: string;
    outputTruncated: boolean; codexThreadId: string;
  }) {
    const task = await this.repository.getTask(taskId);
    if (!task || task.runnerId !== runner.id) serviceError("LOCAL_RUNNER_TASK_NOT_FOUND", "任务不存在", 404);
    const status = task.status === "cancelling" ? "cancelled" : input.status;
    const completed = await this.repository.completeTask({
      taskId, runnerId: runner.id, leaseHash: sha256(leaseToken), status,
      resultText: input.resultText.slice(0, 200_000), errorMessage: input.errorMessage.slice(0, 4000),
      outputTruncated: input.outputTruncated || input.resultText.length > 200_000,
      codexThreadId: input.codexThreadId.slice(0, 100)
    });
    if (!completed) serviceError("LOCAL_RUNNER_LEASE_INVALID", "任务租约无效或任务状态已变化", 409);
    await this.repository.appendEvent({
      taskId, runnerId: runner.id, teamId: task.teamId, ownerId: task.ownerId,
      eventType: status === "succeeded" ? "status" : status === "cancelled" ? "warning" : "error",
      message: status === "succeeded" ? `${adapterLabel(task.adapter)} 已完成任务` : status === "cancelled" ? "任务已停止" : `${adapterLabel(task.adapter)} 执行失败`,
      payload: { status }, createdAt: now()
    });
    return { ok: true, status };
  }
}
