// Agent 运行/记忆/知识/触发/训练与蒸馏
import { Role } from "./identity.js";
import type { AgentGoalSpec } from "../agent-goal.js";

export type AgentRisk = "read" | "draft" | "write" | "external";

export type AgentStepStatus = "ready" | "needs_confirmation" | "queued" | "running" | "done" | "failed" | "skipped";

export type AgentRunStatus = "planning" | "awaiting_confirmation" | "running" | "paused" | "waiting_user" | "completed" | "failed" | "cancelled";

export type AgentEventType = "plan" | "step" | "approval" | "result" | "error" | "assistant";

export interface AgentRunRecord {
  id: string;
  conversationId: string;
  ownerId: string;
  teamId: string;
  goal: string;
  goalSpec?: AgentGoalSpec;
  summary: string;
  status: AgentRunStatus;
  iteration: number;
  maxIterations: number;
  progress: number;
  currentAction: string;
  stopReason: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface AgentRunStepRecord {
  id: string;
  key: string;
  dependsOn: string[];
  runId: string;
  ownerId: string;
  teamId: string;
  tool: string;
  risk: AgentRisk;
  status: AgentStepStatus;
  title: string;
  input: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: string;
  signature: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunEventRecord {
  id: string;
  runId: string;
  ownerId: string;
  teamId: string;
  type: AgentEventType;
  message: string;
  createdAt: string;
}

export interface AgentMissionCheckpointRecord {
  id: string;
  runId: string;
  ownerId: string;
  teamId: string;
  iteration: number;
  status: AgentRunStatus;
  reason: string;
  stateHash: string;
  snapshot: {
    run: AgentRunRecord;
    steps: AgentRunStepRecord[];
    events: AgentRunEventRecord[];
  };
  createdAt: string;
}

export type AgentMemoryType = "user_preference" | "company_knowledge" | "customer_memory" | "team_playbook";

export type AgentMemoryStatus = "proposed" | "active" | "archived";

export type AgentMemoryScope = "personal" | "team" | "customer" | "company";

export interface AgentMemoryRecord {
  id: string;
  ownerId: string;
  teamId: string;
  type: AgentMemoryType;
  scope: AgentMemoryScope;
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

export type AgentKnowledgeKind = "system" | "module" | "workflow" | "policy" | "field" | "playbook" | "failure_case";

export type AgentKnowledgeScope = "system" | "team" | "company";

export type AgentKnowledgeStatus = "draft" | "review" | "published" | "archived";

export type AgentKnowledgeSourceType = "system_file" | "manual" | "agent_feedback" | "distillation";

export type AgentKnowledgeTrustLevel = "system" | "reviewed" | "candidate";

export interface AgentKnowledgeDocument {
  id: string;
  ownerId: string;
  teamId: string;
  kind: AgentKnowledgeKind;
  scope: AgentKnowledgeScope;
  module: string;
  title: string;
  summary: string;
  content: string;
  keywords: string[];
  roles: Role[];
  permissionCodes: string[];
  toolRefs: string[];
  successCriteria: string[];
  failureCases: string[];
  sourceType: AgentKnowledgeSourceType;
  sourceId: string;
  status: AgentKnowledgeStatus;
  trustLevel: AgentKnowledgeTrustLevel;
  version: string;
  revision: number;
  checksum: string;
  publishedBy: string;
  publishedAt: string;
  usageCount: number;
  lastUsedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type AgentTriggerEventType = "lead_overdue" | "customer_reply" | "stalled_deal" | "next_action_due" | "health_decline" | "communication_unread" | "prospect_completed";

export type AgentTriggerMode = "notify" | "internal" | "approval";

export type AgentTriggerRuleStatus = "active" | "paused";

export interface AgentTriggerRuleRecord {
  id: string;
  ownerId: string;
  teamId: string;
  name: string;
  eventType: AgentTriggerEventType;
  mode: AgentTriggerMode;
  status: AgentTriggerRuleStatus;
  intervalMinutes: number;
  thresholdDays: number;
  healthBelow: number;
  maxPerScan: number;
  lastScanAt: string;
  lastTriggeredAt: string;
  nextScanAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentTriggerEventRecord {
  id: string;
  ruleId: string;
  ownerId: string;
  teamId: string;
  factKey: string;
  entityType: "lead" | "customer" | "deal" | "communication" | "prospect_run";
  entityId: string;
  title: string;
  message: string;
  missionRunId: string;
  status: "mission_created" | "skipped" | "failed";
  createdAt: string;
}

export type AgentModelCallPurpose = "planning" | "evaluation";

export interface AgentModelCallRecord {
  id: string;
  runId: string;
  ownerId: string;
  teamId: string;
  purpose: AgentModelCallPurpose;
  configId: string;
  provider: string;
  model: string;
  routeIndex: number;
  success: boolean;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  error: string;
  createdAt: string;
}

export interface AgentEvaluationRunRecord {
  id: string;
  ownerId: string;
  teamId: string;
  version: string;
  passed: number;
  total: number;
  results: Array<{ id: string; name: string; passed: boolean; detail: string }>;
  createdAt: string;
}

export type SalesDistillationStatus = "draft" | "published";

export interface SalesDistillationMetrics {
  customerCount: number;
  leadCount: number;
  activeDealCount: number;
  wonDealCount: number;
  wonAmount: number;
  followupCount: number;
  completedTodoCount: number;
  reportCount: number;
}

export interface SalesDistillationPlaybookItem {
  stage: string;
  action: string;
  evidence: string;
  /** W6 · 可选的客户等级定向：缺省视为通配（对所有等级生效），向后兼容旧数据 */
  targetGrades?: Array<"A" | "B" | "C" | "D">;
}

export interface SalesDistillation {
  id: string;
  sourceUserId: string;
  sourceUserName: string;
  teamId: string;
  periodDays: number;
  metrics: SalesDistillationMetrics;
  patterns: string[];
  playbook: SalesDistillationPlaybookItem[];
  coachingActions: string[];
  modelLabel: string;
  status: SalesDistillationStatus;
  createdBy: string;
  createdAt: string;
  publishedBy?: string;
  publishedAt?: string;
  trainingRunId?: string;
  version?: number;
  maturity?: SalesTrainingMaturity;
  evaluationScore?: number;
  sampleCount?: number;
}

export type SalesTrainingStatus = "queued" | "collecting" | "cleaning" | "labeling" | "training" | "evaluating" | "awaiting_review" | "published" | "paused" | "failed" | "cancelled";

export type SalesTrainingMaturity = "observation" | "trial" | "production" | "stable";

export type SalesTrainingSampleLabel = "positive" | "negative" | "neutral";

export interface SalesTrainingSample {
  id: string;
  entityType: "customer" | "lead" | "deal";
  entityId: string;
  title: string;
  market: string;
  stage: string;
  outcome: string;
  label: SalesTrainingSampleLabel;
  included: boolean;
  activityCount: number;
  todoCount: number;
  evidenceIds: string[];
  summary: string;
  managerNote: string;
}

export interface SalesTrainingRound {
  id: string;
  index: number;
  name: string;
  status: "pending" | "running" | "completed" | "failed";
  summary: string;
  startedAt: string;
  completedAt: string;
}

export interface SalesTrainingEvaluation {
  coverage: number;
  balance: number;
  traceability: number;
  strategy: number;
  safety: number;
  overall: number;
  passed: boolean;
  blockers: string[];
}

export interface SalesTrainingEvent {
  id: string;
  stage: SalesTrainingStatus;
  message: string;
  createdAt: string;
}

export interface SalesTrainingRun {
  id: string;
  sourceUserId: string;
  sourceUserName: string;
  teamId: string;
  createdBy: string;
  parentRunId: string;
  version: number;
  periodDays: number;
  status: SalesTrainingStatus;
  resumeStatus: SalesTrainingStatus;
  progress: number;
  currentAction: string;
  maturity: SalesTrainingMaturity;
  metrics: SalesDistillationMetrics;
  sampleStats: { source: number; valid: number; rejected: number; positive: number; negative: number; neutral: number; holdout: number };
  samples: SalesTrainingSample[];
  rounds: SalesTrainingRound[];
  events: SalesTrainingEvent[];
  patterns: string[];
  playbook: SalesDistillationPlaybookItem[];
  coachingActions: string[];
  evaluation: SalesTrainingEvaluation;
  modelLabel: string;
  candidateDistillationId: string;
  error: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string;
  publishedAt: string;
}

export interface SalesPlaybookActivation {
  id: string;
  distillationId: string;
  ownerId: string;
  teamId: string;
  status: "active" | "paused";
  applicationCount: number;
  taskCount: number;
  lastUsedAt: string;
  activatedBy: string;
  activatedAt: string;
  updatedAt: string;
}

export type AgentJobStatus =
  | "queued"
  | "running"
  | "retry_scheduled"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "dead_letter";

export interface AgentJob {
  id: string;
  teamId: string;
  ownerId: string;
  jobType: string;
  aggregateType: string;
  aggregateId: string;
  parentJobId: string;
  status: AgentJobStatus;
  priority: number;
  idempotencyKey: string;
  policyVersion: string;
  inputJsonEncrypted: string;
  outputJsonEncrypted: string;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  errorCode: string;
  errorMessage: string;
  traceId: string;
  startedAt: string;
  finishedAt: string;
  createdAt: string;
}

export interface AgentJobIdempotencyAlias {
  id: string;
  jobId: string;
  teamId: string;
  jobType: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface AiModelConfig {
  id: string;
  provider: string;
  protocol: "openai-compatible" | "anthropic" | "gemini";
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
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
  ownerId: string;
  teamId: string;
  updatedAt: string;
}
