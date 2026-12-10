// Agent 对外类型与常量
import {
  agentGoalModelPatchSchema,
  compileAgentGoalSpec,
  requiresDocumentFile,
  type AgentGoalSpec
} from "../agent-goal.js";
import {
  agentTurnDecisionModelSchema,
  agentTurnRequestKind,
  deterministicAgentTurnDecision,
  finalizeAgentTurnDecision,
  type AgentMissionContextSnapshot,
  type AgentTurnDecision
} from "../agent-turn-decision.js";
import type { AgentMissionCheckpointRecord, AgentRunEventRecord, AgentRunRecord, AgentRunStatus, AgentRunStepRecord, AiModelConfig, Customer, CustomerActivity, Lead, SessionUser, Todo, User } from "../types.js";

export type AgentActor = Pick<User, "id" | "teamId" | "role"> & Partial<Pick<SessionUser,
  "iamPermissions" | "iamRoleNames" | "iamSource" | "iamDataScope">>;

export type AgentRisk = "read" | "draft" | "write" | "external";

export type AgentStepStatus = "ready" | "needs_confirmation" | "queued" | "running" | "done" | "failed" | "skipped";

export interface AgentExecutionRuntime {
  draftDevelopmentEmail?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  sendDevelopmentEmail?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
  sendWhatsApp?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
  startProspectSearch?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
  getProspectSearchProgress?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listProspectCandidates?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  convertProspectToLead?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
  convertProspectToCustomer?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
  createOutreachSequence?: (user: AgentActor, input: Record<string, unknown>, executionId: string, missionRunId: string) => Promise<Record<string, unknown>>;
  getOutreachSequenceProgress?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  controlOutreachSequence?: (user: AgentActor, input: Record<string, unknown>, action: "pause" | "resume" | "cancel") => Promise<Record<string, unknown>>;
  previewCustomerMaintenance?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  createCustomerMaintenanceWatch?: (user: AgentActor, input: Record<string, unknown>, executionId: string, missionRunId: string) => Promise<Record<string, unknown>>;
  getCustomerMaintenanceProgress?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  controlCustomerMaintenanceWatch?: (user: AgentActor, input: Record<string, unknown>, action: "pause" | "resume" | "cancel") => Promise<Record<string, unknown>>;
  runBackgroundResearch?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  getCommunicationInbox?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listCrmApiCatalog?: (user: AgentActor, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
  requestCrmApi?: (user: AgentActor, input: Record<string, unknown>, tool: "api.read" | "api.write" | "api.external", executionId: string) => Promise<Record<string, unknown>>;
  listIntegrationTools?: (user: AgentActor) => Promise<Record<string, unknown>>;
  requestIntegrationRead?: (user: AgentActor, input: Record<string, unknown>, executionId: string) => Promise<Record<string, unknown>>;
}

export interface AgentPlanContext {
  conversationId?: string;
  activeView?: string;
  selectedCustomerId?: string;
  selectedDealId?: string;
  selectedLeadId?: string;
  selectedCustomerIds?: string[];
  automationPolicy?: "notify" | "internal" | "approval";
  evaluationMode?: boolean;
  turnDecision?: AgentTurnDecision;
  missionSnapshots?: AgentMissionContextSnapshot[];
}

export interface AgentPlanningProgress {
  phase: "understanding" | "intent" | "planning" | "ready";
  requestKind: "execute" | "query" | "conversation";
  message: string;
  detail: string;
}

export type AgentPlanningProgressHandler = (progress: AgentPlanningProgress) => void;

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
  approvedAt?: string;
}

export interface AgentRun {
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
  steps: AgentStep[];
  events: Array<{
    id: string;
    type: "plan" | "step" | "approval" | "result" | "error" | "assistant";
    message: string;
    createdAt: string;
  }>;
}

export const PLAN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const DEFAULT_MAX_MISSION_ITERATIONS = 12;
