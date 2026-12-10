import { getAppSetting, setAppSetting } from "./app-settings.js";

// ---------------------------------------------------------------------------
// AI 执行来源（引擎）设置
//
// 设计目标（用户 2026-10-06 要求）：
// 「背调」「开发信」不再只有一条固定链路，而是可以选择由谁来干：
//   - crm / template：只用 CRM 自己的资料与规则模板（不联网、不调模型，永远可用）
//   - ai：调用用户在「AI 配置」里配好的模型 API（原有行为）
//   - cli：交给本机已配对的 Runner 上的 CLI（WorkBuddy CLI / Codex CLI）执行
//
// CRM 在这里的角色是「稳定框架」：它负责准备事实、冻结提示词、留档结果、
// 做质量自检与权限判定；具体是谁产出结论可以随时替换。
//
// 设置按团队存：app_settings 的 KV 表（key = ai_engine_settings:<teamId>），
// 不需要新增业务表，也不参与 persistAll 全表重写。
// ---------------------------------------------------------------------------

export type ResearchEngineSource = "crm" | "ai" | "cli";
export type EmailEngineSource = "template" | "ai" | "cli";
export type AiEngineAdapter = "workbuddy" | "codex" | "muse" | "antigravity";

// ---------------------------------------------------------------------------
// CLI 模型与思考档位
//
// 为什么需要它（2026-10-10 实测）：CLI 没配过模型时，会落到**它自己那档由账号决定的默认**
// （同一台机器上实测见过 fast-model，也见过 hy4-preview-f）——所有走 CLI 的背调 / 开发信 /
// 获客 / 资料识别都在用它，结果是「能用，但明显不如以前聪明」，且换账号后表现不可复现。
// 因此本文件既提供显式开关，也把**出厂默认**固定成 AI_ENGINE_CLI_MODEL_DEFAULT：
// 不配置的团队也会显式传 `--model`，不再受登录账号影响。
//
// 三处白名单必须一致：本文件 / CLI 的 `--help`（supported list）/ Runner 的 MODEL_IDS
// （goodjob-runner/src/workbuddy-adapter.ts）。Runner 侧对非法取值静默忽略，
// 所以这里也要挡一道，避免用户存下一个永远不生效的值。
// ---------------------------------------------------------------------------
export interface AiEngineCliModelOption {
  id: string;
  label: string;
  note: string;
}

export const AI_ENGINE_CLI_MODELS: AiEngineCliModelOption[] = [
  { id: "fast-model", label: "fast-model · 最快", note: "CLI 最轻的一档，响应最快、思考最少" },
  { id: "balanced-model", label: "balanced-model · 均衡", note: "速度与质量折中，日常任务够用" },
  { id: "deep-model", label: "deep-model · 深度", note: "思考最充分，适合背调、写开发信这类需要判断力的任务" },
  { id: "deepseek-v4-pro", label: "deepseek-v4-pro", note: "强推理，长文分析与结论归纳稳" },
  { id: "deepseek-v4.1-flash", label: "deepseek-v4.1-flash · 系统默认", note: "快而稳的通用档；系统的出厂默认模型，未配置时即用它" },
  { id: "hy4-preview", label: "hy4-preview（混元）", note: "混元最新预览版，中文理解好" },
  { id: "hy4-preview-f", label: "hy4-preview-f（混元快版）", note: "混元预览的快版本" },
  { id: "hy3", label: "hy3（混元 3）", note: "上一代混元，稳定" },
  { id: "hy3-x", label: "hy3-x（混元 3 加强）", note: "hy3 的加强档" },
  { id: "space-bunny", label: "space-bunny", note: "长上下文场景" },
  { id: "glm-5.3", label: "glm-5.3（智谱）", note: "智谱新一代，指令跟随好" },
  { id: "glm-5.3-flash", label: "glm-5.3-flash", note: "glm-5.3 的快版本" },
  { id: "glm-5.2", label: "glm-5.2", note: "智谱上一代" },
  { id: "glm-5.1", label: "glm-5.1", note: "智谱较早版本" },
  { id: "glm-5v-turbo", label: "glm-5v-turbo（视觉）", note: "带视觉能力，适合图片/扫描件识别" },
  { id: "minimax-m3", label: "minimax-m3", note: "长文本与结构化输出" },
  { id: "kimi-k3-1", label: "kimi-k3-1", note: "超长上下文，适合大文件" },
  { id: "kimi-k2.8-preview", label: "kimi-k2.8-preview", note: "Kimi 预览版" },
  { id: "kimi-k2.7", label: "kimi-k2.7", note: "Kimi 稳定版" },
  { id: "kimi-k2.6", label: "kimi-k2.6", note: "Kimi 较早版本" }
];

export const AI_ENGINE_CLI_MODEL_IDS = new Set(AI_ENGINE_CLI_MODELS.map((item) => item.id));

/**
 * 出厂默认模型（2026-10-10 用户指定）。
 * 未配置过 AI 执行设置的团队会直接用它，而不是落到 CLI 那档「随登录账号变化」的默认。
 * 必须落在 AI_ENGINE_CLI_MODEL_IDS 内，否则 sanitize 会把它当非法值回落成空串。
 */
export const AI_ENGINE_CLI_MODEL_DEFAULT = "deepseek-v4.1-flash";

// ---------------------------------------------------------------------------
// Codex CLI 的模型（2026-11-05 用户指定默认 gpt-5.6-sol）
//
// WorkBuddy 与 Codex 的模型命名完全不同，必须分开存：选了 Codex 时用 codexModel，
// 选了 WorkBuddy 时用 cliModel。Codex 模型名随版本变化，所以除了下面的候选，
// 也接受符合安全字符规则的自定义名（Runner 侧按同样的规则再挡一道）。
// ---------------------------------------------------------------------------
export const AI_ENGINE_CODEX_MODELS: AiEngineCliModelOption[] = [
  { id: "gpt-5.6-sol", label: "gpt-5.6-sol · 系统默认", note: "团队指定的 Codex 默认模型；未配置时即用它" }
];
export const AI_ENGINE_CODEX_MODEL_DEFAULT = "gpt-5.6-sol";
export const AI_ENGINE_CODEX_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
/** Codex 支持的思考档位；CRM 里更高的 xhigh / max 在 Runner 侧按 high 执行 */
export const AI_ENGINE_CODEX_EFFORTS = ["minimal", "low", "medium", "high"] as const;

// ---------------------------------------------------------------------------
// Muse Code（Meta 的 `muse` CLI）
//
// 第三个执行引擎，与 WorkBuddy / Codex 并列。模型命名是 Meta 自己的一套：
//   muse-spark-1.3（默认，成本低）/ muse-wonder-1.0（最强，适合长任务）
// 官方 CLI 的模型名随版本变化，所以除了候选清单也接受安全字符内的自定义名。
//
// 档位：`muse exec --reasoning-effort` 支持 none|minimal|low|medium|high|xhigh|max|ultra
// 共八档，比 WorkBuddy 多 none / ultra，比 Antigravity 多 none / minimal / ultra。
// 老版本 CLI 没有这个开关时由适配器自动跳过（Runner 侧按 `muse exec --help` 探测结果决定）。
// ---------------------------------------------------------------------------
export const AI_ENGINE_MUSE_MODELS: AiEngineCliModelOption[] = [
  { id: "muse-spark-1.3", label: "muse-spark-1.3 · 系统默认", note: "Meta 通用档：快、便宜，背调与开发信足够" },
  { id: "muse-wonder-1.0", label: "muse-wonder-1.0（预览）", note: "Meta 最强档：长任务、复杂判断更稳，速度较慢" }
];
export const AI_ENGINE_MUSE_MODEL_DEFAULT = "muse-spark-1.3";
export const AI_ENGINE_MUSE_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
/** Muse 的思考档位白名单（`--reasoning-effort` 全量取值，含 none / ultra） */
export const AI_ENGINE_MUSE_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

/**
 * Antigravity CLI（`agy`）的模型与档位。
 *
 * 模型清单**随登录账号的套餐变化**（`agy models` 实时返回），所以这里只做三件事：
 *   1. 给一个出厂默认（本机实测可用：Gemini 4 Neon 高思考档）；
 *   2. 用与 Codex / Muse 相同的安全字符规则挡非法值（会作为 `--model` 传进 argv）；
 *   3. 给前端一份常见档位做建议，不当作硬白名单 —— 账号真有别的模型时也要能填。
 *
 * 档位是独立白名单：agy 只认 low/medium/high/xhigh/max，没有 WorkBuddy 的 minimal。
 */
export const AI_ENGINE_ANTIGRAVITY_MODEL_DEFAULT = "gemini-4-neon-high";
export const AI_ENGINE_ANTIGRAVITY_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
export const AI_ENGINE_ANTIGRAVITY_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** 常见档位建议（2026-12-01 `agy models` 实测，Google AI Pro 账号）；不是白名单 */
export const AI_ENGINE_ANTIGRAVITY_MODELS: AiEngineCliModelOption[] = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon · 高", note: "综合最稳，背调与写作的默认档" },
  { id: "gemini-4-neon-xhigh", label: "Gemini 4 Neon · 超高", note: "思考最充分，适合复杂判断，较慢" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon · 中", note: "速度与质量的折中" },
  { id: "gemini-4-neon-low", label: "Gemini 4 Neon · 低", note: "最快，适合格式整理类任务" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon · 高", note: "长上下文能力强" },
  { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon · 中", note: "长上下文 + 较快" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen · 高", note: "偏重推理" },
  { id: "gemini-pro-orchestrator", label: "Orchestrator", note: "由 Antigravity 自动调度底层模型" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 · 高", note: "中文写作与结构化输出好" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 · 高", note: "最强推理档，成本与耗时最高" }
];

/** 思考档位（与 Runner 的 EFFORT_LEVELS 一致）；留空 = 跟随 CLI 默认 */
export const AI_ENGINE_CLI_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export const aiEngineCliEffortLabels: Record<string, string> = {
  minimal: "minimal · 几乎不思考（最快）",
  low: "low · 轻量",
  medium: "medium · 标准",
  high: "high · 深入",
  xhigh: "xhigh · 很深入",
  max: "max · 最深（最慢）"
};

export interface TeamAiEngineSettings {
  teamId: string;
  /** 默认背调来源 */
  researchSource: ResearchEngineSource;
  /** 默认开发信撰写来源 */
  emailSource: EmailEngineSource;
  /** 走 CLI 时用哪个 CLI */
  cliAdapter: AiEngineAdapter;
  /**
   * 走 CLI 时用哪个模型。留空 = 不传 `--model`，由 CLI 按其**当前登录账号**的默认模型执行。
   * ⚠️ 不要假设默认值：实测同一台机器上会随 `workbuddy switch` 切账号而变（见过 fast-model、
   * 也见过 hy4-preview-f）。要让全团队行为稳定，就显式指定模型。
   */
  cliModel: string;
  /** 走 CLI 时的思考档位（minimal…max）。留空 = 跟随 CLI 默认 */
  cliEffort: string;
  /** 选用 Codex CLI 时的模型（Codex 自己的命名）。留空 = 跟随本机 ~/.codex/config.toml */
  codexModel: string;
  /** 选用 Codex CLI 时的思考档位（minimal / low / medium / high）。留空 = 跟随 Codex 默认 */
  codexEffort: string;
  /** 选用 Muse Code 时的模型（Meta 的 muse-* 命名）。留空 = 跟随 Muse 账号默认 */
  museModel: string;
  /** 选用 Muse Code 时的思考档位（none / minimal / low / medium / high / xhigh / max / ultra）。留空 = 跟随 Muse 默认 */
  museEffort: string;
  /** 选用 Antigravity CLI 时的模型（agy 的 gemini-4-* / claude-* 命名）。留空 = 跟随 agy 账号默认 */
  antigravityModel: string;
  /** 选用 Antigravity CLI 时的思考档位（low / medium / high / xhigh / max）。留空 = 跟随 agy 默认 */
  antigravityEffort: string;
  /** 走 CLI 时在哪个工作目录里执行（必须是 Runner 已授权的目录） */
  cliWorkspace: string;
  /** 走 CLI 时的最长执行时间（秒） */
  cliTimeoutSeconds: number;
  /** 指定 Runner；留空表示自动挑选一台在线且带该 CLI 能力的 Runner */
  runnerId: string;
  updatedBy: string;
  updatedAt: string;
}

export const RESEARCH_ENGINE_SOURCES: ResearchEngineSource[] = ["crm", "ai", "cli"];
export const EMAIL_ENGINE_SOURCES: EmailEngineSource[] = ["template", "ai", "cli"];
export const AI_ENGINE_ADAPTERS: AiEngineAdapter[] = ["workbuddy", "codex", "muse", "antigravity"];

/** CLI 任务的默认与边界（秒）：默认 15 分钟，最长 24 小时，与 Runner 任务上限一致 */
export const AI_ENGINE_CLI_TIMEOUT_DEFAULT = 900;
export const AI_ENGINE_CLI_TIMEOUT_MAX = 86_400;
export const AI_ENGINE_CLI_TIMEOUT_MIN = 60;

export const aiEngineSourceLabels: Record<string, string> = {
  crm: "CRM 本地证据",
  ai: "AI API",
  cli: "本机 CLI",
  template: "规则模板"
};

export function aiEngineSourceLabel(source: string) {
  return aiEngineSourceLabels[source] || source;
}

export function aiEngineAdapterLabel(adapter: AiEngineAdapter) {
  return adapter === "codex" ? "Codex CLI"
    : adapter === "muse" ? "Muse Code"
      : adapter === "antigravity" ? "Antigravity CLI"
        : "WorkBuddy CLI";
}

export function clampAiEngineTimeout(value: number) {
  if (!Number.isFinite(value)) return AI_ENGINE_CLI_TIMEOUT_DEFAULT;
  return Math.max(AI_ENGINE_CLI_TIMEOUT_MIN, Math.min(AI_ENGINE_CLI_TIMEOUT_MAX, Math.floor(value)));
}

export function defaultTeamAiEngineSettings(teamId: string): TeamAiEngineSettings {
  return {
    teamId,
    // 默认保持既有行为：背调走 AI（配好就用），开发信走规则模板 + AI（有 AI 就用 AI）
    researchSource: "ai",
    emailSource: "ai",
    cliAdapter: "workbuddy",
    // 出厂默认模型：显式指定，避免落到 CLI 那档随登录账号变化的默认（见文件头说明）
    cliModel: AI_ENGINE_CLI_MODEL_DEFAULT,
    cliEffort: "",
    codexModel: AI_ENGINE_CODEX_MODEL_DEFAULT,
    codexEffort: "",
    museModel: AI_ENGINE_MUSE_MODEL_DEFAULT,
    museEffort: "",
    antigravityModel: AI_ENGINE_ANTIGRAVITY_MODEL_DEFAULT,
    antigravityEffort: "",
    cliWorkspace: "",
    cliTimeoutSeconds: AI_ENGINE_CLI_TIMEOUT_DEFAULT,
    runnerId: "",
    updatedBy: "",
    updatedAt: ""
  };
}

export function aiEngineSettingsKey(teamId: string) {
  return `ai_engine_settings:${teamId || "default"}`;
}

export function sanitizeTeamAiEngineSettings(
  teamId: string,
  input: (Partial<TeamAiEngineSettings> & Record<string, unknown>) | TeamAiEngineSettings | null | undefined,
  base?: TeamAiEngineSettings
): TeamAiEngineSettings {
  const fallback = base && base.teamId === teamId ? base : defaultTeamAiEngineSettings(teamId);
  const raw = (input || {}) as Record<string, unknown>;
  const researchSource = RESEARCH_ENGINE_SOURCES.includes(raw.researchSource as ResearchEngineSource)
    ? raw.researchSource as ResearchEngineSource
    : fallback.researchSource;
  const emailSource = EMAIL_ENGINE_SOURCES.includes(raw.emailSource as EmailEngineSource)
    ? raw.emailSource as EmailEngineSource
    : fallback.emailSource;
  const cliAdapter = AI_ENGINE_ADAPTERS.includes(raw.cliAdapter as AiEngineAdapter)
    ? raw.cliAdapter as AiEngineAdapter
    : fallback.cliAdapter;
  // 模型 / 档位：空串是合法值（= 跟随 CLI 默认）；非空必须在白名单内，否则回落到上一次的值。
  // 挡在这里的原因：Runner 对非法取值是「静默忽略」，存下去会变成一个永远不生效的假设置。
  const cliModelRaw = typeof raw.cliModel === "string" ? raw.cliModel.trim() : fallback.cliModel;
  const cliModel = !cliModelRaw || AI_ENGINE_CLI_MODEL_IDS.has(cliModelRaw) ? cliModelRaw : fallback.cliModel;
  const cliEffortRaw = typeof raw.cliEffort === "string" ? raw.cliEffort.trim().toLowerCase() : fallback.cliEffort;
  const cliEffort = !cliEffortRaw || (AI_ENGINE_CLI_EFFORTS as readonly string[]).includes(cliEffortRaw)
    ? cliEffortRaw
    : fallback.cliEffort;
  // Codex 模型：空串 = 跟随 Codex 本机配置；非空必须符合安全字符规则（会作为 -m 参数传给 CLI）。
  // 老数据没有这个字段时落到出厂默认 gpt-5.6-sol。
  const codexModelRaw = typeof raw.codexModel === "string" ? raw.codexModel.trim() : (fallback.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT);
  const codexModel = !codexModelRaw || AI_ENGINE_CODEX_MODEL_PATTERN.test(codexModelRaw)
    ? codexModelRaw
    : (fallback.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT);
  const codexEffortRaw = typeof raw.codexEffort === "string" ? raw.codexEffort.trim().toLowerCase() : (fallback.codexEffort ?? "");
  const codexEffort = !codexEffortRaw || (AI_ENGINE_CODEX_EFFORTS as readonly string[]).includes(codexEffortRaw)
    ? codexEffortRaw
    : (fallback.codexEffort ?? "");
  // Muse 模型：与 Codex 同样的安全字符规则（会作为 --model 传给 muse），空串 = 跟随 Muse 账号默认
  const museModelRaw = typeof raw.museModel === "string" ? raw.museModel.trim() : (fallback.museModel ?? AI_ENGINE_MUSE_MODEL_DEFAULT);
  const museModel = !museModelRaw || AI_ENGINE_MUSE_MODEL_PATTERN.test(museModelRaw)
    ? museModelRaw
    : (fallback.museModel ?? AI_ENGINE_MUSE_MODEL_DEFAULT);
  // Muse 档位：八档白名单（含 none / ultra），非法值回落团队上次的值，再回落空（跟随 CLI 默认）
  const museEffortRaw = typeof raw.museEffort === "string" ? raw.museEffort.trim().toLowerCase() : (fallback.museEffort ?? "");
  const museEffort = !museEffortRaw || (AI_ENGINE_MUSE_EFFORTS as readonly string[]).includes(museEffortRaw)
    ? museEffortRaw
    : (fallback.museEffort ?? "");
  // Antigravity 模型：同上规则；档位用它自己的白名单（没有 minimal）
  const antigravityModelRaw = typeof raw.antigravityModel === "string"
    ? raw.antigravityModel.trim()
    : (fallback.antigravityModel ?? AI_ENGINE_ANTIGRAVITY_MODEL_DEFAULT);
  const antigravityModel = !antigravityModelRaw || AI_ENGINE_ANTIGRAVITY_MODEL_PATTERN.test(antigravityModelRaw)
    ? antigravityModelRaw
    : (fallback.antigravityModel ?? AI_ENGINE_ANTIGRAVITY_MODEL_DEFAULT);
  const antigravityEffortRaw = typeof raw.antigravityEffort === "string"
    ? raw.antigravityEffort.trim().toLowerCase()
    : (fallback.antigravityEffort ?? "");
  const antigravityEffort = !antigravityEffortRaw || (AI_ENGINE_ANTIGRAVITY_EFFORTS as readonly string[]).includes(antigravityEffortRaw)
    ? antigravityEffortRaw
    : (fallback.antigravityEffort ?? "");
  const cliWorkspace = typeof raw.cliWorkspace === "string"
    ? raw.cliWorkspace.trim().slice(0, 1000)
    : fallback.cliWorkspace;
  const runnerId = typeof raw.runnerId === "string" ? raw.runnerId.trim().slice(0, 80) : fallback.runnerId;
  const cliTimeoutSeconds = typeof raw.cliTimeoutSeconds === "number"
    ? clampAiEngineTimeout(raw.cliTimeoutSeconds)
    : fallback.cliTimeoutSeconds;
  return {
    teamId,
    researchSource,
    emailSource,
    cliAdapter,
    cliModel,
    cliEffort,
    codexModel,
    codexEffort,
    museModel,
    museEffort,
    antigravityModel,
    antigravityEffort,
    cliWorkspace,
    cliTimeoutSeconds,
    runnerId,
    updatedBy: typeof raw.updatedBy === "string" ? raw.updatedBy.slice(0, 64) : fallback.updatedBy,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : fallback.updatedAt
  };
}

/**
 * 本次实际选用的 CLI 对应的模型 / 思考档位。
 * WorkBuddy 与 Codex 的模型命名互不相通，所以必须按「实际派给哪个 CLI」取值，
 * 不能把 WorkBuddy 的 deepseek-v4.1-flash 之类传给 Codex。
 */
export function engineCliProfile(settings: TeamAiEngineSettings, adapter: AiEngineAdapter): { model: string; effort: string } {
  if (adapter === "codex") return { model: settings.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT, effort: settings.codexEffort ?? "" };
  // Muse 有自己的档位参数（--reasoning-effort，八档），空串 = 跟随 muse 默认（high）
  if (adapter === "muse") return { model: settings.museModel ?? AI_ENGINE_MUSE_MODEL_DEFAULT, effort: settings.museEffort ?? "" };
  // Antigravity 有独立的模型命名与档位取值范围（没有 minimal）
  if (adapter === "antigravity") {
    return { model: settings.antigravityModel ?? AI_ENGINE_ANTIGRAVITY_MODEL_DEFAULT, effort: settings.antigravityEffort ?? "" };
  }
  return { model: settings.cliModel, effort: settings.cliEffort };
}

/**
 * 首选 CLI 在执行机上不可用时的替代顺序。
 * 历史行为必须保留：WorkBuddy 与 Codex 互为第一替补（谁先装谁用），Muse 排在其后。
 * Antigravity 排最后：它是后接入的，不能挤掉老用户已经习惯的替补关系。
 */
export function aiEngineFallbackAdapters(preferred: AiEngineAdapter): AiEngineAdapter[] {
  return (["workbuddy", "codex", "muse", "antigravity"] as AiEngineAdapter[]).filter((item) => item !== preferred);
}

/** 另一个 CLI（首选的 CLI 在执行机上不可用时自动改用它） */
export function otherAiEngineAdapter(adapter: AiEngineAdapter): AiEngineAdapter {
  return aiEngineFallbackAdapters(adapter)[0]!;
}

/**
 * 请求里显式指定的 CLI → 实际派单用的 CLI。
 *
 * 搜客 / 自动流的界面上允许本次任务临时换引擎（不写回团队设置）。
 * 解析顺序：
 *   1. 指定值在白名单内、且目标机器装了它 → 用它；
 *   2. 否则回到**团队首选**（用户没特意选别的，就该按团队默认走）；
 *   3. 团队首选也没装 → 按历史替补顺序找一个装着的；
 *   4. 一台都没有 → 仍返回团队首选，让下游如实报「未检测到 CLI」，不静默换机器或换引擎。
 */
export function resolveRequestedAdapter(
  requested: string | null | undefined,
  preferred: AiEngineAdapter,
  runnerCapabilities: string[]
): AiEngineAdapter {
  const wanted = requested && AI_ENGINE_ADAPTERS.includes(requested as AiEngineAdapter)
    ? requested as AiEngineAdapter
    : preferred;
  if (runnerCapabilities.includes(wanted)) return wanted;
  if (runnerCapabilities.includes(preferred)) return preferred;
  return aiEngineFallbackAdapters(preferred).find((item) => runnerCapabilities.includes(item)) || preferred;
}

export async function readTeamAiEngineSettings(teamId: string): Promise<TeamAiEngineSettings> {
  const defaults = defaultTeamAiEngineSettings(teamId);
  const stored = await getAppSetting(aiEngineSettingsKey(teamId));
  if (!stored) return defaults;
  try {
    const parsed = JSON.parse(stored) as Record<string, unknown>;
    return sanitizeTeamAiEngineSettings(teamId, parsed, defaults);
  } catch {
    // 存量数据损坏：按默认值处理，不阻断功能
    return defaults;
  }
}

export async function writeTeamAiEngineSettings(settings: TeamAiEngineSettings): Promise<TeamAiEngineSettings> {
  const sanitized = sanitizeTeamAiEngineSettings(settings.teamId, settings, defaultTeamAiEngineSettings(settings.teamId));
  await setAppSetting(aiEngineSettingsKey(sanitized.teamId), JSON.stringify(sanitized));
  return sanitized;
}

/**
 * 本次操作实际使用的来源：
 * 请求显式指定则用请求的；否则用团队默认。返回值始终落在允许集合内。
 */
export function resolveEngineSource<T extends string>(
  requested: unknown,
  fallback: T,
  allowed: readonly T[]
): T {
  return typeof requested === "string" && allowed.includes(requested as T) ? requested as T : fallback;
}
