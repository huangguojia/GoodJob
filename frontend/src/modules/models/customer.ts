/**
 * 领域模型 · 客户、背调、销售训练与开发信
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import type { Role } from "./account";

export interface Customer {
  id: string;
  company: string;
  companyFullName?: string;
  country: string;
  contact: string;
  whatsapp?: string;
  wechat?: string;
  otherNotes?: string;
  stage: string;
  amount: number;
  health: number;
  source?: string;
  grade?: "A" | "B" | "C" | "D";
  nextReminder: string;
  wecomBound: boolean;
  billingName?: string;
  billingAddress?: string;
  documentContact?: string;
  contactRemark?: string;
  phone?: string;
  email?: string;
  website?: string;
  defaultPortDischarge?: string;
  defaultIncoterm?: string;
  defaultPaymentTerm?: string;
  pipelineStage?: string;
  pipelineAmount?: number;
  activeDealCount?: number;
  ownerId?: string;
  ownerName?: string;
  activities?: CustomerActivity[];
  lastActivityAt?: string;
  pendingIntelligence?: CustomerIntelligenceSuggestion[];
  pendingIntelligenceCount?: number;
  hasWonDeal?: boolean;
  lifecycleStatus?: "open" | "won";
  wonDealCount?: number;
  wonDealAmount?: number;
  lastWonAt?: string;
  whatsappPhone?: string;
  /** owned=有归属；public=团队公池 */
  poolStatus?: "owned" | "public";
  previousOwnerName?: string;
  releasedByName?: string;
  releasedAt?: string;
  releaseReason?: string;
  claimedAt?: string;
  ownershipVersion?: number;
}

export type CustomerIntelligenceFieldKey =
  | "company"
  | "country"
  | "contact"
  | "documentContact";

interface CustomerIntelligenceField {
  key: CustomerIntelligenceFieldKey;
  label: string;
  currentValue: string;
  suggestedValue: string;
  evidenceSummary: string;
}

interface CustomerIntelligenceSuggestion {
  id: string;
  sourceLabel: string;
  sourceUrl: string;
  suggestedFields: CustomerIntelligenceField[];
  website: string;
  business: string;
  contactInfo: string;
  evidenceSummary: string;
  evidenceRefs: string[];
  createdAt: string;
}

export type BackgroundResearchEntity = "lead" | "customer";

export interface BackgroundResearch {
  id: string;
  entityType: BackgroundResearchEntity;
  entityId: string;
  company: string;
  country: string;
  score: number;
  verdict: string;
  summary: string;
  facts: Array<{ label: string; value: string; group?: string; sourceUrl?: string; sourceTitle?: string }>;
  opportunities: string[];
  talkTracks?: string[];
  risks: Array<{ level: "high" | "medium" | "low"; title: string; detail: string }>;
  contacts: Array<{ channel: string; value: string }>;
  /** 关键人：公开页面上具名的人（姓名、岗位、邮箱、出处） */
  keyPeople?: Array<{ name: string; title: string; email: string; phone: string; sourceUrl: string }>;
  sources: Array<{ title: string; url: string; observedAt: string; detail?: string; authority?: string }>;
  sourceChecks?: Array<{ providerId: string; providerName: string; status: "matched" | "empty" | "failed" | "skipped"; matchCount: number; message: string }>;
  nextAction: string;
  engine: string;
  scoreReason?: string;
  crmOnly?: boolean;
  completedAt: string;
}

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

export interface SalesDistillation {
  id: string;
  sourceUserId: string;
  sourceUserName: string;
  teamId: string;
  periodDays: number;
  metrics: SalesDistillationMetrics;
  patterns: string[];
  playbook: Array<{ stage: string; action: string; evidence: string }>;
  coachingActions: string[];
  modelLabel: string;
  status: "draft" | "published";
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
  samples: Array<{ id: string; entityType: "customer" | "lead" | "deal"; entityId: string; title: string; market: string; stage: string; outcome: string; label: SalesTrainingSampleLabel; included: boolean; activityCount: number; todoCount: number; evidenceIds: string[]; summary: string; managerNote: string }>;
  rounds: Array<{ id: string; index: number; name: string; status: "pending" | "running" | "completed" | "failed"; summary: string; startedAt: string; completedAt: string }>;
  events: Array<{ id: string; stage: SalesTrainingStatus; message: string; createdAt: string }>;
  patterns: string[];
  playbook: Array<{ stage: string; action: string; evidence: string }>;
  coachingActions: string[];
  evaluation: { coverage: number; balance: number; traceability: number; strategy: number; safety: number; overall: number; passed: boolean; blockers: string[] };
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
  activatedAt: string;
  updatedAt: string;
}

export interface SalesDistillationSource {
  id: string;
  name: string;
  role: Role;
  teamId: string;
}

export interface DevelopmentEmailDraft {
  entityType: BackgroundResearchEntity;
  entityId: string;
  recipientCompany: string;
  recipientName: string;
  to: string;
  subject: string;
  body: string;
  from: string;
  senderName: string;
  engine: string;
}

export type DevelopmentEmailScenario = "first_touch" | "daily_contact" | "holiday_greeting" | "new_product" | "custom_goal";

export interface DevelopmentEmailReadiness {
  personalReady: boolean;
  companyReady: boolean;
  personalMissing: string[];
  companyMissing: string[];
  aiReady: boolean;
  aiGenerated: boolean;
  aiConfigName: string;
  aiError: string;
}

export interface DevelopmentEmailStageInfo {
  key: string;
  label: string;
  objective: string;
  angle: string;
  cta: string;
  maxWords: number;
  /** 这一阶段按设计要不要用背调；老后端没有这个字段 → 按"要用"处理 */
  personalizes?: boolean;
  nextStepLabel: string;
  canSend: boolean;
  blockReason: string;
}

interface DevelopmentEmailReasonInfo {
  part: string;
  /** 这一段的实际写法（主题原文 / 正文摘录；空串 = 这封没有这一段） */
  text: string;
  why: string;
  /** true = 这不是"依据"，而是"这封没写好"的如实说明 */
  weak?: boolean;
}

interface DevelopmentEmailPersonalizationInfo {
  hook: string;
  relevance: string;
  subjectAngle: string;
  ask: string;
  factsUsed: Array<{ label: string; value: string }>;
  angles: string[];
  trace: string[];
  difference: string;
  /** 逐段说明「为什么这么写」；老后端可能没有这个字段 */
  reasons?: DevelopmentEmailReasonInfo[];
  personalized: boolean;
}

export interface DevelopmentEmailBriefInfo {
  role: { key: string; label: string; authority: string; emphasis: string };
  evidence: string[];
  missing: string[];
  angles: Array<{ keyword: string; angle: string; short?: string }>;
  /** 个性化依据（逐条「为什么这么写」）；老后端可能没有这个字段，渲染时按可空处理 */
  personalization?: DevelopmentEmailPersonalizationInfo;
  researchUsed: boolean;
  researchId: string;
  researchScore: number | null;
  researchCreatedAt: string;
  researchEngine: string;
  researchVerdict: string;
}

export interface DevelopmentEmailQuality {
  ok: boolean;
  issues: string[];
  /** 正文是否真的引用了背调（后端判定，不靠猜） */
  researchUsed?: boolean;
  researchSignals?: string[];
}

interface CustomerActivity {
  id: string;
  customerId: string;
  type: string;
  content: string;
  operatorId: string;
  operatorName?: string;
  nextReminder: string;
  createdAt: string;
}

export interface CustomerImportRow {
  customerId: string;
  company: string;
  companyFullName: string;
  country: string;
  contact: string;
  whatsapp: string;
  stage: string;
  amount: number;
  health: number;
  source: string;
  lifecycleStatus?: "open" | "won";
  nextReminder: string;
  phone: string;
  email: string;
  contactRemark: string;
  website: string;
  wecomBound: boolean;
}

export interface LeadConversionMatch {
  customer: Customer;
  score: number;
  reasons: string[];
  activeDealCount: number;
}

export interface CustomerMaintenanceFinding {
  customerId: string;
  customerName: string;
  dealId: string;
  reasonCodes: string[];
  reason: string;
  priority: "high" | "medium" | "normal";
  triggerKey?: string;
  playbookActivationId?: string;
  playbookName?: string;
  playbookAction?: string;
}

interface CustomerMaintenanceTodoRef {
  id: string;
  title: string;
  customerId: string;
  dealId: string;
  priority: "high" | "medium" | "normal";
  done: boolean;
  dueAt: string;
  related: string;
  createdAt: string;
  triggerKey: string;
}

export interface CustomerMaintenanceFindingsView {
  watchId: string;
  name: string;
  status: "active" | "paused" | "cancelled" | "error";
  lastRunAt: string;
  lastMatchedCount: number;
  lastCreatedCount: number;
  lastSkippedCount: number;
  totalCreatedCount: number;
  findings: CustomerMaintenanceFinding[];
  todos: CustomerMaintenanceTodoRef[];
}

export interface CustomerMaintenancePreview {
  matchedCount: number;
  creatableCount: number;
  findings: CustomerMaintenanceFinding[];
  rules: CustomerMaintenanceWatch["rules"];
}

export interface CustomerMaintenanceWatch {
  id: string;
  missionRunId: string;
  name: string;
  status: "active" | "paused" | "cancelled" | "error";
  rules: {
    intervalHours: number;
    inactivityDays: number;
    healthBelow: number;
    includeOverdueReminder: boolean;
    includeMissingNextAction: boolean;
    grades: Array<"A" | "B" | "C" | "D">;
    maxTodosPerRun: number;
  };
  nextRunAt: string;
  lastRunAt: string;
  lastMatchedCount: number;
  lastCreatedCount: number;
  lastSkippedCount: number;
  totalCreatedCount: number;
  lastFindings: CustomerMaintenanceFinding[];
  lastError: string;
  createdAt: string;
}
