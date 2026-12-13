/**
 * 领域模型 · AI 员工与自动化序列
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
export type AgentRisk = "read" | "draft" | "write" | "external";

export type AgentStepStatus = "ready" | "needs_confirmation" | "queued" | "running" | "done" | "failed" | "skipped";

export interface AgentStep {
  id: string;
  key: string;
  dependsOn: string[];
  tool: string;
  risk: AgentRisk;
  status: AgentStepStatus;
  title: string;
  input: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  signature: string;
}

export interface AgentRun {
  id: string;
  conversationId: string;
  ownerId: string;
  teamId: string;
  goal: string;
  goalSpec?: {
    primaryAction: "navigate" | "read" | "analyze" | "create" | "update" | "record" | "search" | "draft" | "export" | "send" | "manage" | "unknown";
    primaryDomain: string;
    subject: string;
    objectives: Array<{ id: string; action: string; domain: string; description: string; completionCriteria: string[] }>;
    constraints: string[];
    completionCriteria: string[];
    compiledBy: "rules" | "model+rules";
  };
  summary: string;
  status: "planning" | "awaiting_confirmation" | "running" | "paused" | "waiting_user" | "completed" | "failed" | "cancelled";
  iteration: number;
  maxIterations: number;
  progress: number;
  currentAction: string;
  stopReason: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  steps: AgentStep[];
  events: Array<{ id: string; type: "plan" | "step" | "approval" | "result" | "error" | "assistant"; message: string; createdAt: string }>;
}

export interface AgentPlanningProgress {
  phase: "understanding" | "intent" | "planning" | "ready";
  requestKind: "execute" | "query" | "conversation";
  message: string;
  detail: string;
}

export interface AgentConversation {
  id: string;
  title: string;
  updatedAt: string;
  status: AgentRun["status"];
  turnCount: number;
}

export interface AgentMissionCheckpoint {
  id: string;
  runId: string;
  iteration: number;
  status: AgentRun["status"];
  reason: string;
  stateHash: string;
  createdAt: string;
  stepCount: number;
}

export type AgentMemoryStatus = "proposed" | "active" | "archived";

export interface AgentMemory {
  id: string;
  ownerId: string;
  teamId: string;
  type: "user_preference" | "company_knowledge" | "customer_memory" | "team_playbook";
  scope: "personal" | "team" | "customer" | "company";
  subjectId: string;
  title: string;
  content: string;
  sourceType: "crm" | "manual" | "agent" | "playbook";
  sourceId: string;
  status: AgentMemoryStatus;
  confidence: number;
  expiresAt: string;
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type AgentKnowledgeStatus = "draft" | "review" | "published" | "archived";

export type AgentKnowledgeKind = "system" | "module" | "workflow" | "policy" | "field" | "playbook" | "failure_case";

export interface AgentKnowledgeDocument {
  id: string;
  ownerId: string;
  teamId: string;
  kind: AgentKnowledgeKind;
  scope: "system" | "team" | "company";
  module: string;
  title: string;
  summary: string;
  content: string;
  keywords: string[];
  roles: Array<"sales" | "manager" | "admin" | "super_admin">;
  permissionCodes: string[];
  toolRefs: string[];
  successCriteria: string[];
  failureCases: string[];
  sourceType: "system_file" | "manual" | "agent_feedback" | "distillation";
  sourceId: string;
  status: AgentKnowledgeStatus;
  trustLevel: "system" | "reviewed" | "candidate";
  version: string;
  revision: number;
  checksum: string;
  publishedBy: string;
  publishedAt: string;
  usageCount: number;
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
  canEdit?: boolean;
}

export interface AgentKnowledgeOverview {
  systemCount: number;
  managedCount: number;
  publishedCount: number;
  reviewCount: number;
  distillationCount: number;
  modules: string[];
  loadedAt: string;
  directory: string;
  errors: string[];
  retrievalMode: string;
  vectorEnabled: boolean;
  canPublish: boolean;
}

export interface AgentSkill {
  id: string;
  name: string;
  version: string;
  category: string;
  description: string;
  status: "active" | "published" | "draft" | "archived";
  priority: number;
  triggers: string[];
  keywords: string[];
  modules: string[];
  toolRefs: string[];
  sourceType: "builtin" | "download" | "repository" | "marketplace" | "manual";
  acquisitionMethod: string;
  downloadUrl: string;
  extractionCode: string;
  installCommand: string;
  acquisitionInstructions: string;
  homepageUrl: string;
  author: string;
  license: string;
  directory: string;
  instructions?: string;
  matched?: boolean;
  resourceKind?: "system" | "download";
  usageGuide?: string;
  trainingGuide?: string;
  optimizationAdvice?: string;
  accessCount?: number;
  ownerId?: string;
  teamId?: string;
  createdAt?: string;
  updatedAt?: string;
  downloadAvailable?: boolean;
}

export interface AgentTuningInspection {
  goalSpec: {
    primaryAction: string;
    primaryDomain: string;
    subject: string;
    completionCriteria: string[];
    authorization: {
      readOnly: boolean;
      directExecution: boolean;
      delegatedFieldSynthesis: boolean;
      externalConfirmationRequired: boolean;
      destructiveConfirmationRequired: boolean;
    };
  };
  skills: Array<{ id: string; name: string; version: string; score: number; reasons: string[]; toolRefs: string[] }>;
  knowledge: Array<{ id: string; title: string; module: string; version: string; score: number; reasons: string[] }>;
  toolRefs: string[];
}

export type AgentTriggerEventType = "lead_overdue" | "customer_reply" | "stalled_deal" | "next_action_due" | "health_decline" | "communication_unread" | "prospect_completed";

export interface AgentTriggerRule {
  id: string;
  name: string;
  eventType: AgentTriggerEventType;
  mode: "notify" | "internal" | "approval";
  status: "active" | "paused";
  intervalMinutes: number;
  thresholdDays: number;
  healthBelow: number;
  maxPerScan: number;
  lastScanAt: string;
  lastTriggeredAt: string;
  nextScanAt: string;
}

export interface AgentTriggerEvent {
  id: string;
  ruleId: string;
  title: string;
  message: string;
  missionRunId: string;
  status: "mission_created" | "skipped" | "failed";
  createdAt: string;
}

export interface AgentGovernance {
  last24Hours: { calls: number; successes: number; failures: number; fallbackCalls: number; successRate: number; averageLatencyMs: number; totalTokens: number; estimatedCostUsd: number };
  budgets: { dailyUsd: number; missionUsd: number };
  routes: { planning: string; evaluation: string; fallbackEnabled: boolean };
  recentCalls: Array<{ id: string; purpose: "planning" | "evaluation"; provider: string; model: string; routeIndex: number; success: boolean; inputTokens: number; outputTokens: number; estimatedCostUsd: number; latencyMs: number; error: string; createdAt: string }>;
  evaluations: Array<{ id: string; version: string; passed: number; total: number; results: Array<{ id: string; name: string; passed: boolean; detail: string }>; createdAt: string }>;
}

interface OutreachSequenceStep {
  index: number;
  delayHours: number;
  subject: string;
  body: string;
  status: "pending" | "sending" | "sent" | "skipped" | "failed";
  scheduledAt: string;
  sentAt: string;
  error: string;
}

export interface OutreachSequence {
  id: string;
  missionRunId: string;
  entityName: string;
  recipient: string;
  channel: "email" | "communication";
  status: "active" | "paused" | "completed" | "stopped" | "cancelled" | "failed";
  currentStep: number;
  maxSends: number;
  steps: OutreachSequenceStep[];
  nextExecutionAt: string;
  lastSentAt: string;
  stopReason: string;
  createdAt: string;
}

export interface AgentUiAction {
  type: "navigate" | "open_customer" | "open_lead" | "open_development_email" | "open_communication" | "open_research" | "refresh";
  view?: string;
  customerId?: string;
  leadId?: string;
  entityType?: "customer" | "lead";
  entityId?: string;
}
