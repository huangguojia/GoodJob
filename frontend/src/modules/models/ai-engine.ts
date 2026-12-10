/**
 * 领域模型 · AI 引擎与 OCR 任务
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
export interface TradeDocumentOcrProviderConfig {
  provider: "none" | "baidu" | "siliconflow";
  enabled: boolean;
  hasApiKey: boolean;
  hasSecretKey: boolean;
  model: string;
  baseUrl: string;
}

export type ResearchEngineSource = "crm" | "ai" | "cli";

export type EmailEngineSource = "template" | "ai" | "cli";

type AiEngineAdapter = "workbuddy" | "codex" | "muse" | "antigravity";

export interface TeamAiEngineSettings {
  teamId: string;
  researchSource: ResearchEngineSource;
  emailSource: EmailEngineSource;
  cliAdapter: AiEngineAdapter;
  /** 走 CLI 时用的模型；留空 = 跟随 CLI 默认（由 CLI 当前登录账号决定，会随账号变化） */
  cliModel: string;
  /** 走 CLI 时的思考档位；留空 = 跟随 CLI 默认 */
  cliEffort: string;
  /** 选用 Codex CLI 时的模型（Codex 自己的命名，出厂默认 gpt-5.6-sol；留空 = 跟随本机 ~/.codex/config.toml） */
  codexModel?: string;
  /** 选用 Codex CLI 时的思考档位（minimal / low / medium / high；留空 = 跟随 Codex 默认） */
  codexEffort?: string;
  /** 选用 Muse Code（Meta 的 muse CLI）时的模型（muse-spark-1.3 等；留空 = 跟随 Muse 账号默认） */
  museModel?: string;
  /** Muse 的思考档位（none|minimal|low|medium|high|xhigh|max|ultra），空 = 跟随 muse 默认 */
  museEffort?: string;
  /** 选用 Antigravity CLI（agy）时的模型（gemini-4-* / claude-* 等；留空 = 跟随 agy 账号默认） */
  antigravityModel?: string;
  /** 选用 Antigravity CLI 时的思考档位（low / medium / high / xhigh / max；留空 = 跟随 agy 默认） */
  antigravityEffort?: string;
  cliWorkspace: string;
  cliTimeoutSeconds: number;
  runnerId: string;
  updatedBy: string;
  updatedAt: string;
}

export interface AiEngineCliModelOption {
  id: string;
  label: string;
  note: string;
}

export interface AiEngineRunnerSummary {
  id: string;
  displayName: string;
  ownerId: string;
  online: boolean;
  capabilities: string[];
  workspaces: string[];
  workbuddyVersion: string;
  codexVersion: string;
  museVersion?: string;
  antigravityVersion?: string;
}

export interface AiEngineJobView {
  id: string;
  kind: "research" | "email";
  entityType: string;
  entityId: string;
  source: string;
  adapter: AiEngineAdapter | "";
  adapterLabel: string;
  runnerId: string;
  cliTaskId: string;
  status: "running" | "succeeded" | "failed";
  engine: string;
  errorMessage: string;
  createdAt: string;
  finishedAt: string;
}

export interface OcrJob {
  id: string;
  status: string;
  confidence: number;
  fields: Record<string, string>;
  batchId?: string;
  sourceFileName?: string;
  errorMessage?: string;
  createdAt?: string;
  ownerId: string;
  teamId: string;
  hasImage?: boolean;
  imageUrl?: string;
}

export interface AiModelConfig {
  id: string;
  provider: string;
  protocol: "openai-compatible" | "anthropic" | "gemini";
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasApiKey: boolean;
  enabled: boolean;
  temperature: number;
  useLeadFinder: boolean;
  useWebsiteParse: boolean;
  useScoring: boolean;
  useEmailDraft: boolean;
  useExam: boolean;
  lastTestAt?: string;
  lastTestStatus?: "untested" | "passed" | "failed";
  lastTestMessage?: string;
  webSearchStatus?: "untested" | "passed" | "failed" | "unsupported";
  webSearchTestAt?: string;
  webSearchTestMessage?: string;
  webSearchCitationCount?: number;
  updatedAt: string;
}
