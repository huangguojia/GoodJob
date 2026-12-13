/**
 * 算力调度：失败记录、切换确认、首选算力、健康报告。
 *
 * 规则（用户确认过的口径）：
 * - 界面发起的请求里，主算力 A 调不通时**不自动换算力**：本次请求里其余算力一律不调用，
 *   响应头带上 X-GJ-Compute-Issue（失败原因 + 可选算力），前端弹窗让人点「切换并重试」，
 *   重试请求带 X-GJ-Compute: <配置 id>，整次请求都改用这一条算力。
 * - 响应已经发出后的后台续跑（以及定时任务、Worker）没有人可以确认，沿用原有逻辑，
 *   但每次调用都记进健康报告，界面能看到「后台自动切换过几次」。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, Response } from "express";
import { getStore } from "./store.js";
import { getAppSetting, setAppSetting } from "./app-settings.js";
import type { AiModelConfig } from "./types.js";

export interface ComputeFailure {
  configId: string;
  label: string;
  model: string;
  reason: string;
}

interface ComputeContext {
  path: string;
  method: string;
  userId: string;
  override: string;
  /** false：这个请求不参与切换确认（连通性测试、算力中心自身接口） */
  interactive: boolean;
  failures: ComputeFailure[];
  res: Response;
}

export interface ComputeEvent {
  at: string;
  userId: string;
  configId: string;
  label: string;
  model: string;
  ok: boolean;
  latencyMs: number;
  error: string;
  feature: string;
  /** interactive=界面请求；background=后台续跑/定时任务；blocked=已暂停等待确认 */
  mode: "interactive" | "background" | "blocked" | "override";
}

interface ComputeHealth {
  calls: Array<{ at: number; ok: boolean; latencyMs: number }>;
  lastOkAt: string;
  lastFailAt: string;
  lastError: string;
}

const als = new AsyncLocalStorage<ComputeContext>();
const health = new Map<string, ComputeHealth>();
const events: ComputeEvent[] = [];
const MAX_EVENTS = 400;
const HEALTH_WINDOW_MS = 24 * 3_600_000;
const NON_INTERACTIVE_PATHS = [/^\/api\/tools\/ai-config\/test/u, /^\/api\/ai-compute\//u];
const PREFERENCES_KEY = "ai.compute.preferences";
let preferences: Record<string, string> = {};
let preferencesLoaded = false;

/** 请求路径 → 人能看懂的功能名（弹窗和报告里用） */
const FEATURE_BY_PATH: Array<[RegExp, string]> = [
  [/^\/api\/development-email|^\/api\/outbound-emails/u, "开发信"],
  [/^\/api\/ai-background-research/u, "AI 背调"],
  [/^\/api\/lead-touch/u, "线索触达写稿"],
  [/^\/api\/lead-finder/u, "AI 搜客"],
  [/^\/api\/prospect/u, "超级搜客"],
  [/^\/api\/customers/u, "客户 AI 写信"],
  [/^\/api\/mail-center\/translate/u, "邮件翻译"],
  [/\/translate|auto-translate|translate-preview/u, "消息翻译"],
  [/^\/api\/mail-center|^\/api\/mail/u, "邮件中心"],
  [/^\/api\/whatsapp/u, "即刻沟通"],
  [/^\/api\/communication/u, "通讯会话结论"],
  [/^\/api\/agent/u, "AI 智能体"],
  [/^\/api\/knowledge|^\/api\/exams|^\/api\/kb-training/u, "知识库与考试"],
  [/^\/api\/sales-distillation|^\/api\/sales-training/u, "销售训练"],
  [/^\/api\/tools\/business-card/u, "名片识别"],
  [/^\/api\/tools\/shipment|^\/api\/shipments/u, "物流单号识别"],
  [/^\/api\/trade-document/u, "外贸单据识别"],
  [/^\/api\/tools/u, "AI 工具"],
  [/^\/api\/auto-reply/u, "自动回复"]
];

export function featureForPath(path: string): string {
  return FEATURE_BY_PATH.find(([pattern]) => pattern.test(path))?.[1] || "AI 功能";
}

export type ComputeNeed = "vision" | "webSearch" | "tools";

/**
 * 请求路径 → 必须具备的算力能力。
 * 首选算力、弹窗点选的算力都必须满足这些能力，否则会被跳过——否则把一条纯文本模型设为首选，
 * 名片 / 单证识别（要 vision）和背调 / 搜客（要联网）会稳定失败。
 */
const NEEDS_BY_PATH: Array<[RegExp, ComputeNeed[]]> = [
  [/^\/api\/tools\/business-card/u, ["vision"]],
  [/^\/api\/tools\/shipment|^\/api\/shipments/u, ["vision"]],
  [/^\/api\/trade-document/u, ["vision"]],
  [/^\/api\/ai-background-research|^\/api\/lead-finder|^\/api\/prospect/u, ["webSearch"]],
];

export function needsForPath(path: string): ComputeNeed[] {
  return NEEDS_BY_PATH.find(([pattern]) => pattern.test(path))?.[1] || [];
}

/** 当前请求（AsyncLocalStorage 上下文）的硬性能力要求；后台任务没有请求上下文 → 空 */
export function currentComputeNeeds(): ComputeNeed[] {
  const path = als.getStore()?.path;
  return path ? needsForPath(path) : [];
}

export function configSatisfiesNeeds(config: AiModelConfig, needs: ComputeNeed[]): boolean {
  if (!needs.length) return true;
  return needs.every((need) => {
    // 联网只要求协议支持：刚加的配置还没跑联网测试，不该因为「未测试」被排除
    if (need === "webSearch") return (config.protocol || "openai-compatible") === "openai-compatible";
    return computeCapabilities(config)[need];
  });
}

export function configLabel(config: Pick<AiModelConfig, "name" | "model">): string {
  return (config.name || config.model || "未命名算力").slice(0, 60);
}

function usableFor(config: AiModelConfig | undefined, userId: string): config is AiModelConfig {
  return Boolean(config && config.enabled && config.apiKey && config.baseUrl && config.model && config.ownerId === userId);
}

// ---------------------------------------------------------------- 请求上下文

export function computeContextMiddleware(req: Request, res: Response, next: NextFunction) {
  const path = String(req.originalUrl || req.url || "").split("?")[0];
  if (!path.startsWith("/api/")) { next(); return; }
  const override = String(req.get("x-gj-compute") || "").trim().slice(0, 80);
  const ctx: ComputeContext = {
    path,
    method: req.method,
    userId: "",
    override: /^[A-Za-z0-9_.:-]+$/u.test(override) ? override : "",
    interactive: !NON_INTERACTIVE_PATHS.some((pattern) => pattern.test(path)),
    failures: [],
    res
  };
  const originalWriteHead = res.writeHead;
  res.writeHead = function patchedWriteHead(this: Response, ...args: unknown[]) {
    try {
      const status = typeof args[0] === "number" ? args[0] : this.statusCode;
      // 只在失败响应上带报告头：已经用兜底内容成功返回（例如开发信退成模板）时不再弹窗，
      // 避免「页面上已有 aiError 提示 + 又弹一次确认」的双重打扰，也避免重试重复执行。
      if (ctx.interactive && ctx.failures.length && !this.headersSent && status >= 400) {
        const issue = buildComputeIssue(ctx);
        if (issue) this.setHeader("X-GJ-Compute-Issue", Buffer.from(JSON.stringify(issue), "utf8").toString("base64"));
      }
    } catch {
      // 报告头失败不能影响业务响应
    }
    return (originalWriteHead as (...a: unknown[]) => Response).apply(this, args);
  } as typeof res.writeHead;
  als.run(ctx, next);
}

/** requireAuth 通过后调用：把当前用户挂进上下文（切换候选只取本人配置） */
export function bindComputeUser(userId: string) {
  const ctx = als.getStore();
  if (ctx && !ctx.userId) ctx.userId = userId;
}

function liveContext(): ComputeContext | null {
  const ctx = als.getStore();
  if (!ctx) return null;
  // 响应已经发出：没人能点确认了，按后台任务处理
  if (ctx.res.headersSent) return null;
  return ctx;
}

/** 本次请求是否允许「同一通道内自动换模型」这类隐式兜底（界面请求一律不允许） */
export function computeAutoSwitchAllowed(): boolean {
  const ctx = liveContext();
  return !ctx || !ctx.interactive;
}

export class ComputeSwitchPendingError extends Error {
  readonly code = "AI_COMPUTE_SWITCH_PENDING";
  constructor(message: string) {
    super(message);
    this.name = "ComputeSwitchPendingError";
  }
}

/**
 * 每次真正发起模型调用前调用。
 * - 请求带了 X-GJ-Compute：整次请求改用用户点选的那条算力；
 * - 本次请求里已有算力失败、又想换另一条：暂停，等人确认。
 */
export function resolveComputeForCall(config: AiModelConfig): AiModelConfig {
  const ctx = liveContext();
  if (!ctx) return config;
  if (ctx.override) {
    const picked = getStore().aiModelConfigs.find((item) => item.id === ctx.override);
    const owner = ctx.userId || config.ownerId;
    // 点选的算力也得满足本次请求的能力要求（例如识图请求不能选纯文本模型）
    if (picked && usableFor(picked, owner) && configSatisfiesNeeds(picked, needsForPath(ctx.path))) return picked;
  }
  if (ctx.interactive && ctx.failures.length && !ctx.failures.some((item) => item.configId === config.id)) {
    const first = ctx.failures[0];
    recordEvent(config, { ok: false, latencyMs: 0, error: `等待确认：${first.label} 不可用`, mode: "blocked" });
    throw new ComputeSwitchPendingError(`${first.label} 暂不可用，已暂停，等待你确认是否切换到其他算力`);
  }
  return config;
}

export function recordComputeCall(config: AiModelConfig, result: { ok: boolean; latencyMs: number; error?: unknown }) {
  if (result.error instanceof ComputeSwitchPendingError) return;
  // 协议本身不支持（例如非 OpenAI 协议没有原生联网搜索）不是「算力不可用」，不触发切换
  if ((result.error as { code?: string } | undefined)?.code === "PROVIDER_POLICY_BLOCKED") return;
  const live = liveContext();
  const reason = result.ok ? "" : errorText(result.error);
  const mode: ComputeEvent["mode"] = !live ? "background" : live.override ? "override" : "interactive";
  recordEvent(config, { ok: result.ok, latencyMs: result.latencyMs, error: reason, mode });
  if (!result.ok && live?.interactive && !live.failures.some((item) => item.configId === config.id)) {
    live.failures.push({ configId: config.id, label: configLabel(config), model: config.model, reason });
  }
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error || "调用失败");
  return text.replace(/\s+/gu, " ").trim().slice(0, 240) || "调用失败";
}

function recordEvent(config: AiModelConfig, input: { ok: boolean; latencyMs: number; error: string; mode: ComputeEvent["mode"] }) {
  const ctx = als.getStore();
  const now = Date.now();
  if (input.mode !== "blocked") {
    const item = health.get(config.id) || { calls: [], lastOkAt: "", lastFailAt: "", lastError: "" };
    item.calls.push({ at: now, ok: input.ok, latencyMs: input.latencyMs });
    item.calls = item.calls.filter((call) => now - call.at < HEALTH_WINDOW_MS).slice(-500);
    if (input.ok) item.lastOkAt = new Date(now).toISOString();
    else { item.lastFailAt = new Date(now).toISOString(); item.lastError = input.error; }
    health.set(config.id, item);
  }
  events.unshift({
    at: new Date(now).toISOString(),
    userId: ctx?.userId || config.ownerId,
    configId: config.id,
    label: configLabel(config),
    model: config.model,
    ok: input.ok,
    latencyMs: input.latencyMs,
    error: input.error,
    feature: ctx ? featureForPath(ctx.path) : "后台任务",
    mode: input.mode
  });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  schedulePersist();
}

// ---------------------------------------------------------------- 健康状态持久化
// health / events 原本只在内存里，后端一重启「24 小时成功率」就归零，算力中心的报表没法当运维依据。
// 这里按 5 秒合并写一次快照到 app_settings（写库失败静默降级为纯内存）。

const STATE_KEY = "ai.compute.state";
const STATE_VERSION = 1;
const PERSIST_DEBOUNCE_MS = 5_000;
let persistTimer: NodeJS.Timeout | null = null;

function stateSnapshot() {
  const now = Date.now();
  const healthOut: Record<string, { calls: Array<{ at: number; ok: boolean; latencyMs: number }>; lastOkAt: string; lastFailAt: string; lastError: string }> = {};
  for (const [id, item] of health) {
    const calls = item.calls.filter((call) => now - call.at < HEALTH_WINDOW_MS).slice(-200);
    if (!calls.length && !item.lastOkAt && !item.lastFailAt) continue;
    healthOut[id] = { calls, lastOkAt: item.lastOkAt, lastFailAt: item.lastFailAt, lastError: item.lastError.slice(0, 240) };
  }
  return { v: STATE_VERSION, health: healthOut, events: events.slice(0, 120) };
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistComputeState();
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

async function persistComputeState() {
  try {
    await setAppSetting(STATE_KEY, JSON.stringify(stateSnapshot()));
  } catch {
    // 内存档位或库不可用：退化为纯内存统计
  }
}

/** 进程退出前把还没落盘的统计写掉（容器收到 SIGTERM 时调用） */
export async function flushComputeState() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  await persistComputeState();
}

export async function loadComputeState() {
  try {
    const raw = await getAppSetting(STATE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { v?: number; health?: Record<string, { calls?: Array<{ at: number; ok: boolean; latencyMs: number }>; lastOkAt?: string; lastFailAt?: string; lastError?: string }>; events?: ComputeEvent[] };
    if (parsed?.v !== STATE_VERSION) return;
    for (const [id, item] of Object.entries(parsed.health || {})) {
      const calls = Array.isArray(item.calls) ? item.calls.filter((call) => Number.isFinite(call?.at)) : [];
      health.set(id, {
        calls,
        lastOkAt: String(item.lastOkAt || ""),
        lastFailAt: String(item.lastFailAt || ""),
        lastError: String(item.lastError || "")
      });
    }
    if (Array.isArray(parsed.events)) {
      const restored = parsed.events.filter((item) => item && typeof item.at === "string" && typeof item.configId === "string");
      events.length = 0;
      events.push(...restored.slice(0, MAX_EVENTS));
    }
  } catch {
    // 状态坏了当没有，不影响启动
  }
}

// ---------------------------------------------------------------- 首选算力

export async function loadComputePreferences() {
  try {
    const raw = await getAppSetting(PREFERENCES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    preferences = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch {
    preferences = {};
  }
  preferencesLoaded = true;
}

export function preferredComputeId(userId: string): string {
  if (!preferencesLoaded) void loadComputePreferences();
  return preferences[userId] || "";
}

export async function setPreferredCompute(userId: string, configId: string) {
  if (!preferencesLoaded) await loadComputePreferences();
  if (configId) preferences[userId] = configId;
  else delete preferences[userId];
  await setAppSetting(PREFERENCES_KEY, JSON.stringify(preferences));
}

/** 界面点选的算力（本次请求）→ 首选算力 → 原规则；供 getAiConfig 使用 */
export function computeOverrideFor(userId: string): AiModelConfig | null {
  const ctx = liveContext();
  if (!ctx?.override) return null;
  const picked = getStore().aiModelConfigs.find((item) => item.id === ctx.override);
  return usableFor(picked, userId) ? picked : null;
}

// ---------------------------------------------------------------- 报告

export function computeCapabilities(config: AiModelConfig) {
  const model = `${config.provider} ${config.model}`.toLowerCase();
  const protocol = config.protocol || "openai-compatible";
  const vision = protocol !== "openai-compatible"
    || /vision|vl\b|-vl|4o|gpt-4\.1|gpt-5|claude|gemini|glm-4v|glm-4\.\dv|doubao.*vision|qwen.*vl|qvq|llava|pixtral|step-1v/u.test(model);
  return {
    vision,
    webSearch: protocol === "openai-compatible" && config.webSearchStatus === "passed",
    webSearchUnknown: protocol === "openai-compatible" && (!config.webSearchStatus || config.webSearchStatus === "untested"),
    tools: protocol !== "gemini"
  };
}

export function computeHealthOf(configId: string) {
  const now = Date.now();
  const item = health.get(configId);
  const calls = (item?.calls || []).filter((call) => now - call.at < HEALTH_WINDOW_MS);
  const ok = calls.filter((call) => call.ok);
  const recent = calls.slice(-3);
  const status: "ok" | "failing" | "degraded" | "idle" = !calls.length
    ? "idle"
    : recent.every((call) => !call.ok) ? "failing" : calls.some((call) => !call.ok) ? "degraded" : "ok";
  return {
    status,
    calls: calls.length,
    successes: ok.length,
    failures: calls.length - ok.length,
    successRate: calls.length ? Math.round(ok.length / calls.length * 100) : null,
    avgLatencyMs: ok.length ? Math.round(ok.reduce((sum, call) => sum + call.latencyMs, 0) / ok.length) : null,
    lastOkAt: item?.lastOkAt || "",
    lastFailAt: item?.lastFailAt || "",
    lastError: item?.lastError || ""
  };
}

export function computeOption(config: AiModelConfig, preferredId: string) {
  return {
    id: config.id,
    name: configLabel(config),
    provider: config.provider,
    model: config.model,
    protocol: config.protocol || "openai-compatible",
    preferred: config.id === preferredId,
    lastTestStatus: config.lastTestStatus || "untested",
    capabilities: computeCapabilities(config),
    health: computeHealthOf(config.id)
  };
}

function buildComputeIssue(ctx: ComputeContext) {
  const userId = ctx.userId;
  if (!userId) return null;
  const failedIds = new Set(ctx.failures.map((item) => item.configId));
  const needs = needsForPath(ctx.path);
  const preferredId = preferredComputeId(userId);
  const rank = { ok: 0, idle: 1, degraded: 2, failing: 3 } as const;
  const options = getStore().aiModelConfigs
    .filter((item) => usableFor(item, userId) && !failedIds.has(item.id) && configSatisfiesNeeds(item, needs))
    .map((item) => computeOption(item, preferredId))
    .sort((a, b) => Number(b.preferred) - Number(a.preferred) || rank[a.health.status] - rank[b.health.status])
    .slice(0, 8)
    .map((item) => ({ ...item, health: { status: item.health.status, successRate: item.health.successRate, lastError: item.health.lastError.slice(0, 80) } }));
  return {
    feature: featureForPath(ctx.path),
    method: ctx.method,
    failed: ctx.failures.slice(0, 3).map((item) => ({ ...item, reason: item.reason.slice(0, 160) })),
    options
  };
}

export function computeEventsFor(userId: string, limit = 40) {
  return events.filter((item) => item.userId === userId).slice(0, limit);
}

/** 不经过 callAiModel 的直连调用（名片、运单识别等视觉请求）也纳入调度与报告 */
export async function trackCompute<T>(config: AiModelConfig, run: (effective: AiModelConfig) => Promise<T>): Promise<T> {
  const effective = resolveComputeForCall(config);
  const startedAt = Date.now();
  try {
    const result = await run(effective);
    recordComputeCall(effective, { ok: true, latencyMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    recordComputeCall(effective, { ok: false, latencyMs: Date.now() - startedAt, error });
    throw error;
  }
}
