/**
 * GoodJob CRM · CLI Runtime Gateway（Orca 级丝滑 CLI 调用网关）
 *
 * 核心能力：
 * 1. Smart PATH 补全：自动合并 Homebrew / nvm / fnm / npm-global / volta / .local/bin / zsh login PATH，彻底解决 macOS 漏检。
 * 2. 三态精准体检：ready（已装+已登录/免登录） / needs_auth（已装未登录，附登录命令） / missing（未安装，附安装命令）。
 * 3. 统一 Adapter 协议：针对 claude / codex / gemini / python3 / node / custom 自动走 stdin 传参、stream-json 解析与 ANSI 清洗。
 * 4. 双超时熔断（TTFT 首字 6 秒 + 总超时）+ 无感降级兜底，绝不让界面死等卡顿。
 * 5. SSE 实时事件流 + 随时中断（Abort）+ missionId ↔ sessionId 续聊复用。
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CliPresetId = "claude" | "codex" | "gemini" | "python" | "node" | "custom";
export type CliAuthState = "ready" | "needs_auth" | "missing";

export interface CliRuntimeInfo {
  id: CliPresetId;
  label: string;
  command: string;
  resolvedPath?: string;
  available: boolean;
  authState: CliAuthState;
  version: string;
  installHint?: string;
  loginHint?: string;
}

export interface CliStreamEvent {
  runId: string;
  missionId: string;
  botId: string;
  botName: string;
  command: string;
  type: "start" | "status" | "chunk" | "stderr" | "fallback" | "done" | "aborted";
  text: string;
  elapsedMs: number;
  ts: string;
}

export interface CliGatewayRunOptions {
  missionId: string;
  botId: string;
  botName: string;
  preset: CliPresetId;
  command: string;
  args: string[];
  promptOrPayload: Record<string, unknown>;
  workdir: string;
  ttftTimeoutMs?: number;
  totalTimeoutMs?: number;
}

export interface CliGatewayRunResult {
  runId: string;
  ok: boolean;
  stdout: string;
  stderr: string;
  cleanOutput: string;
  elapsedMs: number;
  ttftMs?: number;
  timedOutReason?: "ttft" | "total";
  aborted?: boolean;
  sessionId?: string;
  logs: string[];
}

// ============================================================================
// 1. Smart PATH 解析与缓存（合并 Homebrew / nvm / fnm / volta / zsh login PATH）
// ============================================================================
let cachedSmartPath: { value: string; expiresAt: number } | null = null;

export function getSmartPath(): string {
  const now = Date.now();
  if (cachedSmartPath && cachedSmartPath.expiresAt > now) {
    return cachedSmartPath.value;
  }
  const home = os.homedir();
  const extraDirs = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    path.join(home, ".local/bin"),
    path.join(home, ".npm-global/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, ".fnm/current/bin"),
    path.join(home, ".pnpm-global/bin"),
    path.join(home, "Library/pnpm")
  ];

  // 扫描 ~/.nvm/versions/node/*/bin（取最新版本放前面）
  try {
    const nvmDir = path.join(home, ".nvm/versions/node");
    if (fs.existsSync(nvmDir)) {
      const vers = fs.readdirSync(nvmDir).sort().reverse();
      for (const v of vers.slice(0, 4)) {
        extraDirs.unshift(path.join(nvmDir, v, "bin"));
      }
    }
  } catch {
    // ignore
  }

  // 尝试读取一次用户的 login shell PATH（最多 1.5s）
  let shellPath = "";
  try {
    shellPath = execFileSync("/bin/zsh", ["-lc", "printf %s \"$PATH\""], {
      timeout: 1500,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    // fallback to process.env.PATH
  }

  const parts = [
    ...(process.env.PATH || "").split(":"),
    ...shellPath.split(":"),
    ...extraDirs
  ]
    .map((p) => p.trim())
    .filter(Boolean);

  const unique = Array.from(new Set(parts));
  const merged = unique.join(":");
  cachedSmartPath = { value: merged, expiresAt: now + 10 * 60 * 1000 };
  return merged;
}

export function resolveCliBinary(command: string): string | null {
  const cmd = command.trim();
  if (!cmd) return null;
  if (path.isAbsolute(cmd)) {
    return fs.existsSync(cmd) ? cmd : null;
  }
  const dirs = getSmartPath().split(":");
  for (const dir of dirs) {
    const candidate = path.join(dir, cmd);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

// ============================================================================
// 2. 三态精准体检（ready / needs_auth / missing）
// ============================================================================
const CLI_META: Array<{
  id: CliPresetId;
  label: string;
  command: string;
  installHint: string;
  loginHint?: string;
}> = [
  { id: "python", label: "Python 3（算价 / PDF / 数据脚本）", command: "python3", installHint: "brew install python3" },
  { id: "node", label: "Node.js（采集 / API 桥接）", command: "node", installHint: "brew install node" },
  {
    id: "claude",
    label: "Claude Code CLI",
    command: "claude",
    installHint: "npm i -g @anthropic-ai/claude-code",
    loginHint: "claude login（或设置 ANTHROPIC_API_KEY）"
  },
  {
    id: "codex",
    label: "OpenAI Codex CLI",
    command: "codex",
    installHint: "npm i -g @openai/codex",
    loginHint: "codex login（或设置 OPENAI_API_KEY）"
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    command: "gemini",
    installHint: "npm i -g @google/gemini-cli",
    loginHint: "gemini（或设置 GEMINI_API_KEY）"
  }
];

function checkCliAuthState(id: CliPresetId): "ready" | "needs_auth" {
  const home = os.homedir();
  if (id === "python" || id === "node" || id === "custom") return "ready";
  if (id === "claude") {
    if (process.env.ANTHROPIC_API_KEY) return "ready";
    if (fs.existsSync(path.join(home, ".claude.json")) || fs.existsSync(path.join(home, ".claude"))) return "ready";
    return "needs_auth";
  }
  if (id === "codex") {
    if (process.env.OPENAI_API_KEY) return "ready";
    if (fs.existsSync(path.join(home, ".codex/auth.json")) || fs.existsSync(path.join(home, ".codex/config.toml"))) return "ready";
    return "needs_auth";
  }
  if (id === "gemini") {
    if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) return "ready";
    if (fs.existsSync(path.join(home, ".gemini/oauth_creds.json")) || fs.existsSync(path.join(home, ".gemini/settings.json"))) return "ready";
    return "needs_auth";
  }
  return "ready";
}

export function detectSmartCliRuntimes(): CliRuntimeInfo[] {
  const smartPath = getSmartPath();
  return CLI_META.map((c) => {
    const resolvedPath = resolveCliBinary(c.command);
    if (!resolvedPath) {
      return {
        id: c.id,
        label: c.label,
        command: c.command,
        available: false,
        authState: "missing",
        version: "未安装",
        installHint: c.installHint,
        loginHint: c.loginHint
      };
    }
    try {
      const out = execFileSync(resolvedPath, ["--version"], {
        timeout: 2200,
        encoding: "utf8",
        env: { ...process.env, PATH: smartPath },
        stdio: ["ignore", "pipe", "pipe"]
      }).trim();
      const authState = checkCliAuthState(c.id);
      return {
        id: c.id,
        label: c.label,
        command: c.command,
        resolvedPath,
        available: true,
        authState,
        version: out.split("\n")[0].slice(0, 64) || "已就绪",
        installHint: c.installHint,
        loginHint: c.loginHint
      };
    } catch {
      return {
        id: c.id,
        label: c.label,
        command: c.command,
        resolvedPath,
        available: false,
        authState: "missing",
        version: "不可执行",
        installHint: c.installHint,
        loginHint: c.loginHint
      };
    }
  });
}

// ============================================================================
// 3. ANSI 清洗 + SSE 事件总线 + 活动进程管理（支持随时 Abort）+ Session 缓存
// ============================================================================
const ANSI_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]|\x1B\][^\x07]*\x07/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

const gatewayBus = new EventEmitter();
gatewayBus.setMaxListeners(100);

const activeProcesses = new Map<string, { child: ChildProcess; abort: () => void }>();
const missionSessionCache = new Map<string, string>(); // key: `${missionId}:${botId}` -> sessionId
const missionLogHistory = new Map<string, CliStreamEvent[]>(); // 保留最近 60 条流事件，方便重连回放

export function subscribeMissionCliStream(missionId: string, listener: (ev: CliStreamEvent) => void): () => void {
  const ch = `mission:${missionId}`;
  gatewayBus.on(ch, listener);
  return () => {
    gatewayBus.off(ch, listener);
  };
}

export function getMissionCliHistory(missionId: string): CliStreamEvent[] {
  return missionLogHistory.get(missionId) || [];
}

export function abortCliRun(runId: string): boolean {
  const entry = activeProcesses.get(runId);
  if (!entry) return false;
  entry.abort();
  return true;
}

function emitStream(ev: CliStreamEvent): void {
  const list = missionLogHistory.get(ev.missionId) || [];
  list.push(ev);
  if (list.length > 80) list.splice(0, list.length - 80);
  missionLogHistory.set(ev.missionId, list);
  gatewayBus.emit(`mission:${ev.missionId}`, ev);
}

// ============================================================================
// 4. 统一 Adapter 执行引擎（stdin 传参 + 双超时熔断 TTFT 6s + 实时推流）
// ============================================================================
function buildAdapterInvocation(opts: CliGatewayRunOptions, resolvedBin: string): {
  bin: string;
  args: string[];
  stdinData: string;
  isJsonStream: boolean;
} {
  const payloadJson = JSON.stringify(opts.promptOrPayload);
  const promptText =
    typeof opts.promptOrPayload.goal === "string"
      ? `${opts.promptOrPayload.goal}\n\n[CRM 上下文 JSON]:\n${payloadJson}`
      : payloadJson;
  const sessionKey = `${opts.missionId}:${opts.botId}`;
  const prevSession = missionSessionCache.get(sessionKey);

  // 如果是用户自定义了明确 python/node 脚本 args（如 ["-c", "..."]），保持兼容并同时提供 stdin
  if (opts.preset === "python" || opts.command.includes("python")) {
    const userArgs = opts.args.length ? opts.args : ["-c", "import json,sys; print(json.dumps({'ok':True,'echo':sys.stdin.read()[:200]}))"];
    return { bin: resolvedBin, args: [...userArgs, payloadJson], stdinData: payloadJson, isJsonStream: false };
  }
  if (opts.preset === "node" || opts.command === "node") {
    const userArgs = opts.args.length ? opts.args : ["-e", "const fs=require('fs'); console.log(JSON.stringify({ok:true,input:fs.readFileSync(0,'utf8').slice(0,200)}))"];
    return { bin: resolvedBin, args: [...userArgs, payloadJson], stdinData: payloadJson, isJsonStream: false };
  }
  if (opts.preset === "claude" || opts.command === "claude") {
    const args = ["-p", "--output-format", "stream-json", "--verbose"];
    if (prevSession) args.push("--resume", prevSession);
    return { bin: resolvedBin, args, stdinData: promptText, isJsonStream: true };
  }
  if (opts.preset === "codex" || opts.command === "codex") {
    const args = prevSession ? ["exec", "--json", "resume", prevSession, "-"] : ["exec", "--json", "-"];
    return { bin: resolvedBin, args, stdinData: promptText, isJsonStream: true };
  }
  if (opts.preset === "gemini" || opts.command === "gemini") {
    const args = ["-p", promptText, "--output-format", "stream-json"];
    return { bin: resolvedBin, args, stdinData: "", isJsonStream: true };
  }
  // Custom CLI
  return { bin: resolvedBin, args: [...opts.args, payloadJson], stdinData: payloadJson, isJsonStream: false };
}

function parseStreamJsonLine(line: string): { text?: string; sessionId?: string } {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return { text: trimmed };
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const sid = typeof obj.session_id === "string" ? obj.session_id : typeof obj.thread_id === "string" ? obj.thread_id : undefined;
    if (typeof obj.result === "string") return { text: obj.result, sessionId: sid };
    if (typeof obj.text === "string") return { text: obj.text, sessionId: sid };
    if (typeof obj.delta === "string") return { text: obj.delta, sessionId: sid };
    if (obj.message && typeof (obj.message as Record<string, unknown>).content === "string") {
      return { text: String((obj.message as Record<string, unknown>).content), sessionId: sid };
    }
    if (obj.item && typeof (obj.item as Record<string, unknown>).text === "string") {
      return { text: String((obj.item as Record<string, unknown>).text), sessionId: sid };
    }
    return { sessionId: sid };
  } catch {
    return { text: trimmed };
  }
}

export async function runCliThroughGateway(opts: CliGatewayRunOptions): Promise<CliGatewayRunResult> {
  const start = Date.now();
  const runId = `clirun_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const logs: string[] = [];

  const emit = (type: CliStreamEvent["type"], text: string) => {
    const clean = stripAnsi(text).trim();
    if (clean) logs.push(clean);
    emitStream({
      runId,
      missionId: opts.missionId,
      botId: opts.botId,
      botName: opts.botName,
      command: opts.command,
      type,
      text: clean,
      elapsedMs: Date.now() - start,
      ts: new Date().toISOString()
    });
  };

  const resolvedBin = resolveCliBinary(opts.command);
  if (!resolvedBin) {
    emit("fallback", `未在本机找到 ${opts.command}（已检索 Homebrew / nvm / zsh PATH），将由兜底引擎接管`);
    return {
      runId,
      ok: false,
      stdout: "",
      stderr: `CLI binary not found: ${opts.command}`,
      cleanOutput: "",
      elapsedMs: Date.now() - start,
      logs
    };
  }

  fs.mkdirSync(opts.workdir, { recursive: true });
  const inv = buildAdapterInvocation(opts, resolvedBin);
  const ttftTimeoutMs = Math.min(Math.max(opts.ttftTimeoutMs ?? 6000, 1500), 20000);
  const totalTimeoutMs = Math.min(Math.max(opts.totalTimeoutMs ?? 25000, 3000), 60000);

  emit("start", `启动 ${opts.command}（Adapter: ${opts.preset} · 首字熔断 ${Math.round(ttftTimeoutMs / 1000)}s）`);

  // 写入上下文文件供复杂脚本直接读取
  try {
    fs.writeFileSync(path.join(opts.workdir, "input.json"), JSON.stringify(opts.promptOrPayload, null, 2), "utf8");
  } catch {
    // ignore
  }

  const safeEnv: Record<string, string> = {
    PATH: getSmartPath(),
    HOME: os.homedir(),
    LANG: "en_US.UTF-8",
    NO_COLOR: "1",
    GOODJOB_MISSION_ID: opts.missionId,
    GOODJOB_BOT_ID: opts.botId,
    GOODJOB_INPUT_FILE: path.join(opts.workdir, "input.json")
  };
  // 透传必要的本机 CLI 鉴权环境变量（不暴露 CRM 内部机密）
  for (const k of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    if (process.env[k]) safeEnv[k] = process.env[k]!;
  }

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let cleanParts: string[] = [];
    let finished = false;
    let firstTokenAt: number | undefined;
    let sessionId: string | undefined;
    let wasAborted = false;

    const child = spawn(inv.bin, inv.args, {
      cwd: opts.workdir,
      env: safeEnv,
      stdio: ["pipe", "pipe", "pipe"]
    });

    const cleanup = () => {
      clearTimeout(ttftTimer);
      clearTimeout(totalTimer);
      activeProcesses.delete(runId);
    };

    const finish = (result: Partial<CliGatewayRunResult> & { ok: boolean }) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (sessionId) {
        missionSessionCache.set(`${opts.missionId}:${opts.botId}`, sessionId);
      }
      const cleanOutput = (cleanParts.join("\n").trim() || stripAnsi(stdout).trim()).slice(0, 8000);
      resolve({
        runId,
        ok: result.ok,
        stdout: stripAnsi(stdout).trim(),
        stderr: stripAnsi(stderr).trim(),
        cleanOutput,
        elapsedMs: Date.now() - start,
        ttftMs: firstTokenAt ? firstTokenAt - start : undefined,
        timedOutReason: result.timedOutReason,
        aborted: wasAborted,
        sessionId,
        logs
      });
    };

    activeProcesses.set(runId, {
      child,
      abort: () => {
        wasAborted = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        emit("aborted", `用户已手动中断 ${opts.command}`);
        finish({ ok: false, aborted: true });
      }
    });

    // 首字熔断定时器（TTFT Circuit Breaker）
    const ttftTimer = setTimeout(() => {
      if (!finished && !firstTokenAt) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        emit("fallback", `⚡ ${opts.command} 超过 ${Math.round(ttftTimeoutMs / 1000)}s 无首包响应，已触发首字熔断并切至兜底引擎`);
        finish({ ok: false, timedOutReason: "ttft" });
      }
    }, ttftTimeoutMs);

    // 总超时保护
    const totalTimer = setTimeout(() => {
      if (!finished) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        emit("fallback", `⚡ ${opts.command} 超过总时限 ${Math.round(totalTimeoutMs / 1000)}s，已终止并切至兜底引擎`);
        finish({ ok: false, timedOutReason: "total" });
      }
    }, totalTimeoutMs);

    if (inv.stdinData && child.stdin) {
      try {
        child.stdin.write(inv.stdinData);
        child.stdin.end();
      } catch {
        // ignore broken pipe
      }
    } else if (child.stdin) {
      child.stdin.end();
    }

    let lineBuf = "";
    child.stdout.on("data", (chunk) => {
      const str = String(chunk);
      if (!firstTokenAt) {
        firstTokenAt = Date.now();
        clearTimeout(ttftTimer);
      }
      if (stdout.length < 48000) stdout += str;
      lineBuf += str;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() || "";
      for (const line of lines) {
        const cleanLine = stripAnsi(line).trim();
        if (!cleanLine) continue;
        if (inv.isJsonStream) {
          const parsed = parseStreamJsonLine(cleanLine);
          if (parsed.sessionId) sessionId = parsed.sessionId;
          if (parsed.text) {
            cleanParts.push(parsed.text);
            emit("chunk", parsed.text.slice(0, 240));
          }
        } else {
          cleanParts.push(cleanLine);
          emit("chunk", cleanLine.slice(0, 240));
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      const str = stripAnsi(String(chunk));
      if (stderr.length < 16000) stderr += str;
      if (str.trim()) emit("stderr", str.trim().slice(0, 200));
    });

    child.on("error", (err) => {
      emit("fallback", `启动 ${opts.command} 异常：${err.message}`);
      finish({ ok: false });
    });

    child.on("close", (code) => {
      if (lineBuf.trim()) {
        const cleanLast = stripAnsi(lineBuf).trim();
        if (inv.isJsonStream) {
          const parsed = parseStreamJsonLine(cleanLast);
          if (parsed.sessionId) sessionId = parsed.sessionId;
          if (parsed.text) cleanParts.push(parsed.text);
        } else {
          cleanParts.push(cleanLast);
        }
      }
      const ok = code === 0;
      emit(ok ? "done" : "fallback", ok ? `完成（耗时 ${Date.now() - start}ms）` : `退出码 ${code}，将自动切至兜底引擎`);
      finish({ ok });
    });
  });
}
