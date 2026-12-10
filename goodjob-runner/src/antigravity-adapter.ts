import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { realpath } from "node:fs/promises";
import readline from "node:readline";
import type { ClaimedTask, TaskEventInput } from "./types.js";

const MAX_RESULT_BYTES = 200_000;
const MAX_EVENT_OUTPUT = 700;

/**
 * Google Antigravity CLI（命令 `agy`，官方 v1.2+）适配器。
 *
 * 设计依据（2026-12-01 本机实测，agy 1.5.20 / macOS arm64 / Google AI Pro 账号）：
 *   - headless 入口 `agy -p "<prompt>" --output-format stream-json`，stdout 是 NDJSON；
 *   - 事件只有三种：`init` / `step_update` / `result`，字段见 parseAntigravityEvent 注释；
 *   - 退出码 0 = 完成（含「跑完但没产出」的情况），失败信息多在 stdout 的 result 里而非 stderr；
 *   - 认证是 Google OAuth，凭证落在 agy 自己的目录，与 Antigravity 桌面端**不共享**；
 *     未登录时错误形如 `Authentication required`，需要人在那台机器上跑一次 `agy`。
 *
 * 与 WorkBuddy / Codex / Muse 的关键差异，以及这里的处理：
 *   1. **只读是内建行为，不是参数**。headless 没有 TTY，遇到需要写文件/执行命令的工具时
 *      agy 会自动拒绝（返回 `denied_actions`），而不是挂起等审批。所以：
 *        - 只读任务 **不传** `--dangerously-skip-permissions`，写入天然被挡；
 *        - 可写任务才传它。
 *      这比 Muse 的 `--approval-mode never` 更安全：不需要额外开关就能保证只读。
 *      代价是「模型想写但被拒」时会产出空结果且 status=SUCCESS —— 必须从 `denied_actions`
 *      识别出来并如实报错，否则 CRM 会收到一个"成功但空白"的结论。
 *   2. **`--mode plan` 不能拿来做只读**。实测它会给结果套一层「我先读文件再制定计划」的
 *      话术，并把单次调用从 8s 拖到 39s。只读靠上面的自动拒绝实现，不靠 plan。
 *   3. **模型名与档位是两套白名单**（`agy models` 的 id 形如 `gemini-4-neon-high`），
 *      所以仍然复用提示词首行的 `[[gj-cli-options {...}]]` 标记，只取 model / effort。
 *   4. **代理是硬约束**。agy 是 Go 程序，只认 HTTP(S)_PROXY 环境变量，不读 macOS 系统代理；
 *      而宿主环境里注入的会话级代理（WorkBuddy 的 127.0.0.1:50116 这类）访问 Google 会 502。
 *      因此这里**优先采用系统代理**（scutil 读出来），其次才是继承来的环境变量，
 *      并支持 GOODJOB_ANTIGRAVITY_PROXY 显式覆盖。
 */

export interface AntigravityExecutionOptions {
  allowedWorkspaces: string[];
  signal: AbortSignal;
  onEvent(event: TaskEventInput): Promise<void>;
  antigravityBinary?: string;
  /** 测试注入：跳过系统代理探测 */
  skipSystemProxy?: boolean;
}

export interface AntigravityExecutionResult {
  status: "succeeded" | "failed" | "cancelled";
  resultText: string;
  errorMessage: string;
  outputTruncated: boolean;
  /** 复用 Codex 的会话字段：存 agy 的 conversation_id，便于日志对齐 */
  codexThreadId: string;
}

/** `agy models` 里最常用的几档；完整清单随账号变化，所以只做展示默认值，不做硬白名单 */
export const ANTIGRAVITY_DEFAULT_MODEL = "gemini-4-neon-high";
const ANTIGRAVITY_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const ANTIGRAVITY_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

/** 与 Codex / Muse 适配器同源的档位标记前缀 */
const ANTIGRAVITY_PROFILE_PREFIX = "[[gj-cli-options";

export interface AntigravityCliProfile {
  model: string;
  effort: string;
}

/**
 * 解析提示词首行的 `[[gj-cli-options {"model":"...","effort":"..."}]]` 标记。
 * 标记行一定从正文里剥掉（只剥标记本身，同一行后面的正文保留）。
 */
export function parseAntigravityCliProfile(prompt: string): { prompt: string; profile: AntigravityCliProfile } {
  const profile: AntigravityCliProfile = { model: "", effort: "" };
  if (!prompt.startsWith(ANTIGRAVITY_PROFILE_PREFIX)) return { prompt, profile };
  const lineEnd = prompt.indexOf("\n");
  const header = lineEnd === -1 ? prompt : prompt.slice(0, lineEnd);
  const rest = lineEnd === -1 ? "" : prompt.slice(lineEnd + 1);
  let cut = header.indexOf("]]");
  cut = cut === -1 ? header.lastIndexOf("}") + 1 : cut + 2;
  const remainder = cut <= 0 ? "" : header.slice(cut).trim();
  const body = [remainder, rest].filter(Boolean).join("\n");
  const start = header.indexOf("{");
  const end = header.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(header.slice(start, end + 1)) as unknown;
      const value = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
      const model = String(value.model || "").trim();
      if (ANTIGRAVITY_MODEL_PATTERN.test(model)) profile.model = model;
      const effort = String(value.effort || "").trim().toLowerCase();
      if (ANTIGRAVITY_EFFORTS.has(effort)) profile.effort = effort;
    } catch {
      // 标记损坏：按没有标记处理，正文照常执行
    }
  }
  return { prompt: body, profile };
}

/** 解析可执行文件：GOODJOB_ANTIGRAVITY_BIN > 官方安装脚本默认落点 > 包管理器路径 */
export function resolveAntigravityBinary(configured = process.env.GOODJOB_ANTIGRAVITY_BIN || "") {
  if (configured) return configured;
  const candidates = [
    join(homedir(), ".local", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy"
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "agy";
}

/**
 * 读 macOS 系统代理（scutil --proxy）。agy 是 Go 程序，不认系统代理，只认环境变量；
 * 而宿主注入的会话级代理常常访问不了 Google，所以这里把系统代理转成环境变量喂给它。
 * 非 macOS / 没配系统代理 / 读取失败都返回空对象，调用方回退到继承来的环境变量。
 */
let systemProxyCache: { env: Record<string, string>; at: number } | null = null;
const SYSTEM_PROXY_TTL_MS = 60_000;

export function readSystemProxy(ttlMs = SYSTEM_PROXY_TTL_MS): Record<string, string> {
  if (process.platform !== "darwin") return {};
  const now = Date.now();
  if (systemProxyCache && now - systemProxyCache.at < ttlMs) return systemProxyCache.env;
  let env: Record<string, string> = {};
  try {
    const output = execFileSync("scutil", ["--proxy"], { timeout: 2_000, encoding: "utf8" });
    const enabled = (key: string) => new RegExp(`^\\s*${key}\\s*:\\s*1\\s*$`, "mu").test(output);
    const value = (key: string) => output.match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)\\s*$`, "mu"))?.[1] || "";
    const httpsOn = enabled("HTTPSEnable");
    const httpOn = enabled("HTTPEnable");
    const httpsHost = value("HTTPSProxy");
    const httpsPort = value("HTTPSPort");
    const httpHost = value("HTTPProxy");
    const httpPort = value("HTTPPort");
    const httpsUrl = httpsOn && httpsHost && httpsPort ? `http://${httpsHost}:${httpsPort}` : "";
    const httpUrl = httpOn && httpHost && httpPort ? `http://${httpHost}:${httpPort}` : "";
    const base = httpsUrl || httpUrl;
    if (base) {
      env = {
        HTTP_PROXY: httpUrl || base,
        HTTPS_PROXY: httpsUrl || base,
        http_proxy: httpUrl || base,
        https_proxy: httpsUrl || base
      };
    }
  } catch {
    env = {};
  }
  systemProxyCache = { env, at: now };
  return env;
}

/**
 * 子进程环境：
 * - 代理优先级：GOODJOB_ANTIGRAVITY_PROXY > 系统代理 > 继承的环境变量；
 * - PATH 补上官方安装落点，避免 Runner 以 launchd 启动时 PATH 太瘦找不到 agy；
 * - 关掉颜色，NDJSON 解析不受 ANSI 干扰。
 */
export function antigravityProcessEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const path = String(process.env.PATH || "").split(delimiter).filter(Boolean);
  const withLocalBin = [...new Set([join(homedir(), ".local", "bin"), ...path])].join(delimiter);
  const explicit = String(process.env.GOODJOB_ANTIGRAVITY_PROXY || "").trim();
  const system = readSystemProxy();
  const proxyEnv: Record<string, string> = explicit
    ? { HTTP_PROXY: explicit, HTTPS_PROXY: explicit, http_proxy: explicit, https_proxy: explicit }
    : system;
  return {
    ...process.env,
    ...proxyEnv,
    ...extra,
    PATH: withLocalBin,
    NO_COLOR: "1",
    TERM: "dumb"
  };
}

export interface AntigravityArgsInput {
  profile: AntigravityCliProfile;
  executionMode: "read_only" | "workspace_write" | "trusted";
  prompt: string;
}

/**
 * 组装 headless 参数。
 *
 * 只读与可写的差别只有一个开关（见文件头说明）：不传 `--dangerously-skip-permissions` 时，
 * agy 会把需要授权的写操作自动拒绝掉，这正是 CRM「只读」语义需要的。
 */
export function buildAntigravityArgs(input: AntigravityArgsInput): string[] {
  const args: string[] = ["-p", input.prompt, "--output-format", "stream-json"];
  if (input.profile.model) args.push("--model", input.profile.model);
  if (input.profile.effort) args.push("--effort", input.profile.effort);
  // trusted 与 workspace_write 在 agy 上是同一档：放开跳过授权（agy 没有第三档）
  if (input.executionMode !== "read_only") args.push("--dangerously-skip-permissions");
  return args;
}

function redact(value: string) {
  return value
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, "[REDACTED_API_KEY]")
    .replace(/\b(Bearer|Runner)\s+[A-Za-z0-9._-]{16,}\b/giu, "$1 [REDACTED]")
    .replace(/\bgjr_lrr_[A-Za-z0-9._-]+\b/gu, "[REDACTED_RUNNER_TOKEN]");
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function clipped(value: unknown, maximum = 800) {
  return String(value ?? "").replace(/\r\n?/gu, "\n").trim().slice(0, maximum);
}

function oneLine(value: unknown, maximum = 500) {
  return clipped(value, maximum * 2).replace(/\s+/gu, " ").slice(0, maximum);
}

/** 工具名 → 人话。agy 的工具名是蛇形（read_file / run_command / search_web）。 */
function toolLabel(toolName: string): { label: string; stage: string; isWeb: boolean } {
  const name = toolName.toLowerCase();
  if (/search_web|browser|read_url|search_marketplace/iu.test(name)) return { label: "联网检索", stage: "search", isWeb: true };
  if (/write_to_file|replace_file_content|multi_replace|sed_file|notebook_edit/iu.test(name)) return { label: "写入文件", stage: "edit", isWeb: false };
  if (/run_command|command_status|send_command_input/iu.test(name)) return { label: "执行命令", stage: "command", isWeb: false };
  if (/read_file|view_file|list_dir|find_by_name|grep_search/iu.test(name)) return { label: "读取文件", stage: "tool", isWeb: false };
  if (/generate_image/iu.test(name)) return { label: "生成图片", stage: "tool", isWeb: false };
  if (/subagent|workflow|task/iu.test(name)) return { label: "调度子任务", stage: "tool", isWeb: false };
  return { label: toolName || "工具", stage: "tool", isWeb: false };
}

/** 从 tool_info.parameters 里挑一个最有信息量的值作为展示目标 */
function toolTarget(parameters: Record<string, unknown>): string {
  for (const key of ["Path", "path", "file_path", "CommandLine", "command", "Query", "query", "url", "Url", "DirectoryPath"]) {
    const value = parameters[key];
    if (typeof value === "string" && value.trim()) return oneLine(value, 160);
  }
  return "";
}

export interface AntigravityEventSummary {
  event?: TaskEventInput;
  /** 完整助手文本（result 事件） */
  text?: string;
  /** 增量文本（step_update 的 text_delta） */
  delta?: string;
  sessionId?: string;
  usage?: Record<string, unknown>;
  failed?: string;
  /** 被 headless 自动拒绝的操作名（只读任务里出现即说明任务其实没做成） */
  denied?: string[];
  /** 是否收到最终 result 事件 */
  final?: boolean;
}

/**
 * 单行 NDJSON → 任务事件。三种事件形态（实测 1.5.20）：
 *
 *   {"event":"init","conversation_id":"...","init":{"cwd","tools":[],"permission_mode":"request-review"}}
 *   {"event":"step_update","step_update":{"step_index","state":"ACTIVE|DONE","step_type":"user_input|agent_response|tool",
 *                                          "text_delta"?, "tool_name"?, "tool_info"?{"name","parameters","output"},
 *                                          "duration_seconds"?, "usage"?}}
 *   {"event":"result","result":{"conversation_id","status":"SUCCESS|ERROR","response","usage","denied_actions"?}}
 *
 * 认不出的行不丢：作为 output 事件透传，方便在集成中心看到 CLI 到底在干什么。
 */
export function parseAntigravityEvent(line: string): AntigravityEventSummary {
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(line) as unknown;
    payload = record(parsed);
  } catch {
    return { event: { eventType: "output", message: line.slice(0, 8000) } };
  }

  const kind = String(payload.event || payload.type || "");
  const sessionId = String(payload.conversation_id || record(payload.init).conversation_id || "");

  if (kind === "init") {
    const init = record(payload.init);
    return {
      sessionId: sessionId || String(init.conversation_id || ""),
      event: {
        eventType: "status",
        message: `Antigravity 会话已建立${init.permission_mode ? `（权限：${String(init.permission_mode)}）` : ""}`,
        payload: { stage: "init", status: "running", cwd: String(init.cwd || "") }
      }
    };
  }

  if (kind === "step_update") {
    const step = record(payload.step_update);
    const stepSession = String(step.conversation_id || "") || sessionId;
    const state = String(step.state || "").toUpperCase();
    const stepType = String(step.step_type || "");

    // 助手正文：ACTIVE 阶段是增量，DONE 阶段可能补最后一截
    if (stepType === "agent_response") {
      const textDelta = typeof step.text_delta === "string" ? step.text_delta : "";
      const usage = record(step.usage);
      const usageEvent = state === "DONE" && Object.keys(usage).length
        ? {
          eventType: "progress" as const,
          message: `本轮处理完成${Number(usage.input_tokens || 0) || Number(usage.output_tokens || 0)
            ? ` · 输入 ${Number(usage.input_tokens || 0).toLocaleString("zh-CN")} / 输出 ${Number(usage.output_tokens || 0).toLocaleString("zh-CN")} tokens`
            : ""}`,
          payload: { stage: "usage", status: "completed", usage }
        }
        : undefined;
      return {
        sessionId: stepSession,
        delta: textDelta || undefined,
        usage: Object.keys(usage).length ? usage : undefined,
        event: usageEvent
      };
    }

    // 工具调用：ACTIVE 开始、DONE 结束
    if (stepType === "tool") {
      const toolName = String(step.tool_name || record(step.tool_info).name || "");
      const info = record(step.tool_info);
      const { label, stage, isWeb } = toolLabel(toolName);
      if (state === "ACTIVE") {
        const target = toolTarget(record(info.parameters));
        return {
          sessionId: stepSession,
          event: {
            eventType: "progress",
            message: `正在${label}：${oneLine(toolName || label, 80)}${target ? ` · ${target}` : ""}`,
            payload: { stage, status: "running", tool: toolName, isWeb }
          }
        };
      }
      const output = oneLine(info.output, 200);
      return output
        ? {
          sessionId: stepSession,
          event: { eventType: "progress", message: `${label}完成${output ? `：${output}` : ""}`, payload: { stage, status: "completed", tool: toolName } }
        }
        : { sessionId: stepSession };
    }

    if (stepType === "user_input") return { sessionId: stepSession };
    return { sessionId: stepSession };
  }

  if (kind === "result") {
    const result = record(payload.result);
    const status = String(result.status || "").toUpperCase();
    const response = typeof result.response === "string" ? result.response : "";
    const usage = record(result.usage);
    const denied = Array.isArray(result.denied_actions)
      ? result.denied_actions.map((item) => String(record(item).action || record(item).display_name || "unknown"))
      : [];
    return {
      sessionId: String(result.conversation_id || "") || sessionId,
      final: true,
      text: response,
      usage: Object.keys(usage).length ? usage : undefined,
      denied,
      failed: status && status !== "SUCCESS" ? clipped(result.error || result.response || `Antigravity 返回 ${status}`, 1200) : undefined,
      event: denied.length
        ? {
          eventType: "warning",
          message: `只读任务中有 ${denied.length} 个操作被拒绝：${denied.join("、")}`,
          payload: { stage: "permission", status: "denied", denied }
        }
        : undefined
    };
  }

  // 未知事件：原样透传，不吞
  return { event: { eventType: "output", message: line.slice(0, 8000) } };
}

/**
 * 认证 / 网络失败的识别。agy 的失败信息混在 stdout 的 result 里，stderr 常常是空的，
 * 所以两边都要看。
 */
function classifyFailure(text: string): string {
  if (/authentication required|not signed in|authentication failed|please sign in/iu.test(text)) {
    return "（agy 未登录：在那台机器执行一次 `agy` 完成 Google 授权）";
  }
  if (/bad gateway|\b502\b|dial tcp|connection refused|no such host|i\/o timeout|proxyconnect/iu.test(text)) {
    return "（连不上 Google：检查那台机器的代理，必要时设 GOODJOB_ANTIGRAVITY_PROXY）";
  }
  if (/eligibility check failed/iu.test(text)) {
    return "（账号资格校验失败：确认 agy 登录的账号有 Antigravity 权限，且代理可达 googleapis）";
  }
  return "";
}

export async function executeAntigravityTask(
  task: ClaimedTask,
  options: AntigravityExecutionOptions
): Promise<AntigravityExecutionResult> {
  if (task.adapter !== "antigravity") throw new Error("Runner 只允许执行 Antigravity 适配器任务");
  const workspace = await realpath(task.workspace);
  const allowed = await Promise.all(options.allowedWorkspaces.map((item) => realpath(item)));
  if (!allowed.includes(workspace)) throw new Error("任务工作目录不在本机 Runner 授权范围内");

  const binary = options.antigravityBinary || resolveAntigravityBinary();
  const { prompt: taskBody, profile } = parseAntigravityCliProfile(task.prompt);
  const args = buildAntigravityArgs({ profile, executionMode: task.executionMode, prompt: taskBody });

  const child = spawn(binary, args, {
    cwd: workspace,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: antigravityProcessEnvironment()
  });

  let finalText = "";
  let streamedText = "";
  let stderr = "";
  let fallbackOutput = "";
  let sessionId = "";
  let outputTruncated = false;
  let denyNote = "";
  let resultFailure = "";
  let eventQueue = Promise.resolve();
  const send = (event: TaskEventInput) => {
    eventQueue = eventQueue.then(() => options.onEvent({ ...event, message: redact(event.message) })).catch(() => undefined);
  };
  const append = (current: string, value: string) => {
    const next = `${current}${value}`;
    if (Buffer.byteLength(next, "utf8") <= MAX_RESULT_BYTES) return next;
    outputTruncated = true;
    return Buffer.from(next, "utf8").subarray(0, MAX_RESULT_BYTES).toString("utf8");
  };

  const output = readline.createInterface({ input: child.stdout });
  output.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // 非 JSON 行（警告横幅之类）也要留底：agy 的 "denied_actions" 提示就走 stdout 纯文本
    if (!trimmed.startsWith("{")) {
      fallbackOutput = append(fallbackOutput, `${line}\n`);
      if (/permission|denied|not signed in|authentication/iu.test(trimmed)) {
        send({ eventType: "warning", message: oneLine(trimmed, MAX_EVENT_OUTPUT), payload: { stage: "system", status: "warning" } });
      }
      return;
    }
    const summary = parseAntigravityEvent(trimmed);
    if (summary.sessionId) sessionId = summary.sessionId;
    if (summary.delta) streamedText = append(streamedText, summary.delta);
    if (summary.text !== undefined) finalText = summary.text;
    if (summary.denied?.length) denyNote = summary.denied.join("、");
    if (summary.failed) resultFailure = summary.failed;
    if (summary.event) send(summary.event);
  });
  child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk.toString("utf8")); });

  let timedOut = false;
  let cancelled = options.signal.aborted;
  const kill = () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    const force = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 3_000);
    force.unref();
  };
  const stop = () => { cancelled = true; kill(); };
  options.signal.addEventListener("abort", stop, { once: true });
  if (options.signal.aborted) stop();
  const timeout = setTimeout(() => { timedOut = true; kill(); }, Math.max(30, task.timeoutSeconds) * 1000);
  timeout.unref();

  send({
    eventType: "status",
    message: `Antigravity 执行档位：${profile.model || "跟随 agy 账号默认"}${profile.effort ? ` · ${profile.effort}` : ""}${task.executionMode === "read_only" ? " · 只读" : " · 可写"}`,
    payload: { stage: "profile", status: "running" }
  });

  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timeout);
  options.signal.removeEventListener("abort", stop);
  output.close();
  await eventQueue;

  const text = (finalText || streamedText || (exit.code === 0 ? fallbackOutput.trim() : "")).trim();
  const resultText = redact(text);
  const exitHint = exit.code === 2
    ? "Antigravity CLI 参数错误（agy --help 自查）"
    : exit.code === 130 || exit.code === 143
      ? "Antigravity 进程被信号终止"
      : `Antigravity CLI 退出码：${exit.code ?? exit.signal ?? "unknown"}`;

  // 「文件被拒」是只读语义下最容易被误判成成功的情况：退出码 0、status SUCCESS、response 为空。
  // 必须显式报出来，否则 CRM 会把空结论当答案入库。
  const deniedMessage = denyNote && !resultText
    ? `只读任务需要写权限（${denyNote}），headless 模式已自动拒绝，未产生结果。若确实要写，请把任务改成可写模式`
    : "";
  const failureHint = classifyFailure(`${resultFailure} ${stderr} ${fallbackOutput}`);
  let rawError = "";
  if (timedOut) rawError = `Antigravity 执行超过 ${task.timeoutSeconds} 秒，已停止`;
  else if (exit.error?.message) rawError = exit.error.message;
  else if (resultFailure) rawError = `${oneLine(resultFailure, 1200)}${failureHint}`;
  else if (deniedMessage) rawError = deniedMessage;
  else if (exit.code !== 0) rawError = `${oneLine(stderr || exitHint, 1200)}${failureHint}`;
  const errorMessage = redact(rawError);

  return {
    // 「被拒绝且没产出」不能算成功：CRM 会把空结论当答案入库，比报错更难排查
    status: cancelled ? "cancelled"
      : exit.code === 0 && !timedOut && !resultFailure && !(denyNote && !resultText) ? "succeeded" : "failed",
    resultText,
    errorMessage,
    outputTruncated,
    codexThreadId: sessionId
  };
}
