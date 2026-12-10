// ---------------------------------------------------------------------------
// 抖音工作台 · CLI 执行器（唯一边界层）
//
// 为什么所有平台调用都必须走这里：
// 1. 单机单登录态 + CLI 自身可能有文件锁 → 并发必须为 1，这里用 Promise 链串行化；
// 2. 写操作超时 10 分钟、读操作 30 秒，超时必须能真的杀掉子进程（SIGTERM → SIGKILL），
//    否则发布大视频时会留下僵尸 douyin-open-cli 进程；
// 3. 每次调用都落 douyin_cli_calls 审计（谁、什么时候、跑了什么、花多久、成没成）；
// 4. 二进制不存在时不抛 500，统一抛 code=cli_not_installed，由路由层翻译成 503。
//
// 写法参照 backend/src/cli-ai.ts 的既有 spawn 封装。
// ---------------------------------------------------------------------------
import { spawn } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, sep } from "node:path";
import { getDouyinRepository } from "./douyin-repository.js";

export type DouyinCliErrorCode =
  | "cli_not_installed"
  | "cli_timeout"
  | "cli_failed"
  | "cli_bad_json"
  | "auth_expired"
  | "rate_limited"
  | "module_disabled"
  | "platform_api_offline";

export class DouyinCliFailure extends Error {
  constructor(
    public code: DouyinCliErrorCode,
    message: string,
    public stdout = "",
    public stderr = ""
  ) {
    super(message);
    this.name = "DouyinCliFailure";
  }
}

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 10 * 60_000;

/** 只在进程内缓存"找不到"的结论 30 秒，避免每次请求都 stat 磁盘；装好 CLI 后无需重启后端 */
let missingUntil = 0;

/** 功能开关：DOUYIN_CLI_ENABLED=0 时整块停用（方案 §7 回滚第 1 条，不删表不回滚代码） */
export function isDouyinModuleEnabled(): boolean {
  const raw = (process.env.DOUYIN_CLI_ENABLED || "").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export function resolveDouyinBinary(): string | null {
  if (Date.now() < missingUntil) return null;
  const candidates = [
    process.env.DOUYIN_CLI_BIN,
    join(homedir(), ".local/bin/douyin-open-cli"),
    "/usr/local/bin/douyin-open-cli",
    "/opt/homebrew/bin/douyin-open-cli"
  ].filter((item): item is string => Boolean(item));
  const hit = candidates.find((path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
  if (!hit) missingUntil = Date.now() + 30_000;
  return hit || null;
}

/** 在测试里换过 DOUYIN_CLI_BIN 之后需要清掉"找不到"的负缓存 */
export function resetDouyinBinaryCache(): void {
  missingUntil = 0;
}

// ---------------------------------------------------------------------------
// 子进程环境：只给白名单，不继承整个 process.env
//
// 为什么不能 `...process.env`：douyin-open-cli 是第三方二进制，它会把环境里的东西
// 写进自己的日志/崩溃报告，也会传给它的子进程。而本进程里躺着 OPENAI_API_KEY、
// WORKBUDDY_VLM_AUTH_TOKEN、各库口令——这些跟抖音毫无关系，没有理由让它看见。
// （单测 DY-CLI-20 就是拿一个会回显环境变量名的假 CLI 验这条。）
//
// 但也不能只给 PATH：清华/企业网里的机器走 HTTP(S)_PROXY，不给就全连不上。
// 折中：代理由白名单放行，并且**剥掉 userinfo**（`http://user:pass@host` → `http://host`）。
// ---------------------------------------------------------------------------
const CLI_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "USER",
  "LOGNAME",
  "SHELL",
  // 企业网 / 抓包代理下的自签 CA：是路径不是密钥，不给会出现莫名其妙的 TLS 失败
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR"
] as const;

const CLI_PROXY_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy"
] as const;

/** 代理地址里可能带 `user:pass@`，不能原样交给第三方二进制 */
export function stripUrlCredentials(value: string): string {
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return value;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    // 不是合法 URL（例如 NO_PROXY 的逗号列表）就原样返回
    return value;
  }
}

export function douyinCliEnv(configDir?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of CLI_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined && value !== "") env[key] = value;
  }
  // ⚠️ 默认**不**把本机代理交给 CLI：抖音 API 是国内域名，直连可达；
  // 2026-12-05 实测本机 127.0.0.1:52051 已停止监听，但 HTTP_PROXY 等变量还在，
  // 透传后 CLI 每个请求都报 `proxyconnect tcp: dial tcp ... connection refused`
  //（后端只看到 cli_failed，界面表现为「同步失败」）。
  // 只有显式设 DOUYIN_CLI_USE_PROXY=1 才透传，供确实必须走代理的机器使用。
  if (process.env.DOUYIN_CLI_USE_PROXY === "1") {
    for (const key of CLI_PROXY_KEYS) {
      const value = process.env[key];
      if (value) env[key] = stripUrlCredentials(value);
    }
  }
  // 不设这条，stderr 会掺入版本更新提示，导致错误信息难读
  env.DOUYIN_OPEN_CLI_NO_UPDATE_NOTIFIER = "1";
  if (configDir) env.DOUYIN_OPEN_CLI_CONFIG_DIR = configDir;
  return env;
}

export interface RunDouyinCliOptions {
  timeoutMs?: number;
  configDir?: string;
  teamId?: string;
  actorId?: string;
  write?: boolean;
  dryRun?: boolean;
}

/** 串行队列：单机单登录态 + CLI 内部文件锁，并发必须为 1 */
let chain: Promise<unknown> = Promise.resolve();
let pending = 0;

/** 只用于观诊：当前队列里还有几个在跑/在等（限流页与健康页会用） */
export function douyinCliQueueDepth(): number {
  return pending;
}

function serial<T>(task: () => Promise<T>): Promise<T> {
  pending += 1;
  const next = chain.then(task, task).finally(() => {
    pending = Math.max(0, pending - 1);
  });
  chain = next.catch(() => undefined);
  return next;
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnFailed: boolean;
}

export async function runDouyinCli<T = unknown>(
  args: string[],
  options: RunDouyinCliOptions = {}
): Promise<T> {
  if (!isDouyinModuleEnabled()) {
    throw new DouyinCliFailure("module_disabled", "抖音模块已停用（DOUYIN_CLI_ENABLED=0）");
  }
  const binary = resolveDouyinBinary();
  if (!binary) {
    throw new DouyinCliFailure("cli_not_installed", "未检测到 douyin-open-cli，请先安装");
  }
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? (options.write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);

  return serial(async () => {
    const result = await spawnOnce(binary, args, options, timeoutMs);
    await audit(options, args, result, started);

    if (result.spawnFailed) {
      // 二进制在 stat 之后被删/被替换：当成未安装处理，不要报 500
      missingUntil = Date.now() + 30_000;
      throw new DouyinCliFailure("cli_not_installed", "抖音 CLI 无法执行，请重新安装", result.stdout, result.stderr);
    }
    if (result.timedOut) {
      throw new DouyinCliFailure(
        "cli_timeout",
        `抖音 CLI 执行超过 ${Math.round(timeoutMs / 1000)} 秒`,
        result.stdout,
        result.stderr
      );
    }
    if (result.code !== 0) {
      const expired = /401|授权|未登录|expired|login required/i.test(result.stderr);
      // 平台把部分能力 API 整体下线（2026-12-04 实测：comment list / user profile /
      // follower-count 都返回 err_no 28001056「该能力API已下线」）。
      // 这不是调用错误，必须给界面一个明确的「暂时没有数据来源」信号，别显示成 CLI 故障。
      const offline = /28001056/u.test(result.stdout);
      throw new DouyinCliFailure(
        expired ? "auth_expired" : offline ? "platform_api_offline" : "cli_failed",
        expired
          ? "抖音授权已过期，请重新扫码"
          : offline
            ? "该能力在抖音开放平台已下线（28001056），暂时没有数据来源"
            : `抖音 CLI 返回码 ${result.code}`,
        result.stdout,
        result.stderr
      );
    }
    const text = result.stdout.trim();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      // 只解析 stdout；stderr 是提示行，不参与解析。解析失败把原文带出去便于排查。
      throw new DouyinCliFailure("cli_bad_json", "抖音 CLI 返回的不是 JSON", text, result.stderr);
    }
  });
}

function spawnOnce(
  binary: string,
  args: string[],
  options: RunDouyinCliOptions,
  timeoutMs: number
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    let settled = false;
    const finish = (value: RunResult) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const child = spawn(binary, args, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
      env: douyinCliEnv(options.configDir)
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString("utf8")).slice(0, 2_000_000);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(0, 20_000);
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.exitCode !== null) return;
      child.kill("SIGTERM");
      const force = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 3_000);
      force.unref();
    }, timeoutMs);
    timer.unref();

    child.once("error", () => {
      clearTimeout(timer);
      finish({ code: null, stdout, stderr, timedOut, spawnFailed: true });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      finish({ code, stdout, stderr, timedOut, spawnFailed: false });
    });
  });
}

async function audit(
  options: RunDouyinCliOptions,
  args: string[],
  result: RunResult,
  started: number
): Promise<void> {
  const repository = getDouyinRepository();
  if (!repository || !options.teamId) return;
  await repository
    .insertCliCall({
      teamId: options.teamId,
      actorId: options.actorId || "",
      command: args.slice(0, 3).join(" "),
      // 脱敏：超长参数截断（sec_uid / 正文都可能很长），避免审计表变成数据副本
      argvRedacted: args
        .map((item) => (item.length > 80 ? `${item.slice(0, 20)}…` : item))
        .join(" ")
        .slice(0, 1000),
      writeOperation: Boolean(options.write),
      dryRun: Boolean(options.dryRun),
      exitCode: result.code ?? -1,
      ok: result.code === 0 && !result.timedOut && !result.spawnFailed,
      errorCode:
        result.code === 0 && !result.timedOut && !result.spawnFailed
          ? ""
          : result.spawnFailed
            ? "cli_not_installed"
            : result.timedOut
              ? "cli_timeout"
              : /401|授权|未登录/i.test(result.stderr)
                ? "auth_expired"
                : "cli_failed",
      durationMs: Date.now() - started
    })
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// 本地文件读取白名单（本模块唯一的本地文件读入口）
//
// 不校验的后果很具体：前端传什么路径，后端就原样拼给 `publish --file`，
// 于是任何登录用户都能让服务端把 /etc/passwd（改名 .mp4）提交给平台，
// 或者读取同机其他用户的私人视频。
// ---------------------------------------------------------------------------
const ALLOWED_VIDEO_EXT = new Set([".mp4", ".mov", ".m4v"]);
const FORBIDDEN_PATH = /(^|\/)(\.ssh|\.aws|\.config|\.gnupg|Library\/Keychains)(\/|$)/u;

export function allowedUploadRoots(): string[] {
  return [homedir(), "/Volumes", process.env.GOODJOB_DOUYIN_UPLOAD_DIR || ""].filter(
    (item): item is string => Boolean(item)
  );
}

export function assertPublishablePath(input: string): string {
  const trimmed = String(input || "").trim();
  if (!trimmed) throw new Error("请选择要发布的视频文件");
  let resolved: string;
  try {
    resolved = realpathSync(trimmed); // 解析符号链接，防 ../ 与软链绕过
  } catch {
    throw new Error("视频文件不存在或不可读");
  }
  if (!ALLOWED_VIDEO_EXT.has(extname(resolved).toLowerCase())) {
    throw new Error("只允许上传 mp4 / mov / m4v 视频文件");
  }
  const roots = allowedUploadRoots();
  if (!roots.some((root) => resolved === root || resolved.startsWith(root.endsWith(sep) ? root : root + sep))) {
    throw new Error("视频文件必须在允许的目录内（用户目录 / 外接盘 / 专用上传目录）");
  }
  if (FORBIDDEN_PATH.test(resolved)) {
    throw new Error("该路径不允许上传");
  }
  const stat = statSync(resolved);
  if (!stat.isFile()) throw new Error("目标不是文件");
  if (stat.size <= 0) throw new Error("视频文件是空的");
  return resolved;
}

// ---------------------------------------------------------------------------
// CLI 版本（用于健康页；只在进程内缓存，失败不缓存，装好即可见）
// ---------------------------------------------------------------------------
let cachedVersion: string | null = null;

export async function readDouyinCliVersion(): Promise<string> {
  if (cachedVersion) return cachedVersion;
  const binary = resolveDouyinBinary();
  if (!binary) return "";
  const version = await runDouyinCliText(["--version"]);
  cachedVersion = version.slice(0, 40);
  return cachedVersion;
}

/** 有些命令（--version / auth status 的人类可读输出）不是 JSON，用这个跑 */
export async function runDouyinCliText(args: string[], options: RunDouyinCliOptions = {}): Promise<string> {
  const binary = resolveDouyinBinary();
  if (!binary) throw new DouyinCliFailure("cli_not_installed", "未检测到 douyin-open-cli，请先安装");
  if (!isDouyinModuleEnabled()) {
    throw new DouyinCliFailure("module_disabled", "抖音模块已停用（DOUYIN_CLI_ENABLED=0）");
  }
  return serial(async () => {
    const result = await spawnOnce(binary, args, options, options.timeoutMs ?? READ_TIMEOUT_MS);
    if (result.spawnFailed) {
      throw new DouyinCliFailure("cli_not_installed", "抖音 CLI 无法执行，请重新安装", result.stdout, result.stderr);
    }
    if (result.timedOut) {
      throw new DouyinCliFailure("cli_timeout", "抖音 CLI 执行超时", result.stdout, result.stderr);
    }
    return (result.stdout || result.stderr).trim();
  });
}

/** 把 CLI 失败翻译成 HTTP：路由层统一调用，保证错误码一致 */
export function douyinFailureStatus(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof DouyinCliFailure) {
    const map: Record<DouyinCliErrorCode, number> = {
      cli_not_installed: 503,
      module_disabled: 503,
      cli_timeout: 504,
      cli_bad_json: 502,
      auth_expired: 401,
      rate_limited: 429,
      cli_failed: 502,
      platform_api_offline: 503
    };
    return { status: map[error.code], code: error.code, message: error.message };
  }
  return { status: 500, code: "internal_error", message: error instanceof Error ? error.message : "未知错误" };
}
