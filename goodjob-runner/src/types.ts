export interface RunnerConfig {
  serverUrl: string;
  runnerId: string;
  token: string;
  displayName: string;
  workspaces: string[];
  createdAt: string;
}

export type RunnerAdapter = "codex" | "workbuddy" | "muse" | "antigravity";

export interface RunnerIdentity {
  hostname: string;
  platform: string;
  runnerVersion: string;
  codexVersion: string;
  workbuddyVersion: string;
  /** Muse Code（Meta 的 `muse` CLI）版本；未安装时为空串，能力自动关闭 */
  museVersion: string;
  /** Google Antigravity CLI（`agy`）版本；未安装时为空串，能力自动关闭 */
  antigravityVersion: string;
  capabilities: string[];
  workspaces: string[];
}

export interface ClaimedTask {
  id: string;
  runnerId: string;
  adapter: RunnerAdapter;
  prompt: string;
  workspace: string;
  /** read_only=plan（只规划不执行）；workspace_write=acceptEdits（可改文件仍需确认）；trusted=bypassPermissions（无人值守可执行命令） */
  executionMode: "read_only" | "workspace_write" | "trusted";
  timeoutSeconds: number;
  status: string;
}

export interface RunnerClaim {
  task: ClaimedTask;
  leaseToken: string;
}

export interface TaskEventInput {
  eventType: "status" | "progress" | "output" | "warning" | "error";
  message: string;
  payload?: Record<string, unknown>;
}
