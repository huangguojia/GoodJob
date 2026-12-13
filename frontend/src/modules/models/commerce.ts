/**
 * 领域模型 · 提成、看板、报表、考试
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import type { Role } from "./account";

export type DashboardPeriod = "today" | "week" | "month";

export const DASHBOARD_LIVE_REFRESH_MS = 30_000;

export const EXCHANGE_RATE_REFRESH_MS = 15 * 60 * 1000;

interface ExchangeRateItem {
  pair: string;
  value: number;
  decimals: number;
}

export interface TodayExchangeRates {
  date: string;
  rates: ExchangeRateItem[];
  source: string;
  fetchedAt: string;
}

export type CommissionRuleType = "rate" | "fixed" | "tier" | "gross_profit" | "none";

export interface CommissionProduct {
  id: string;
  name: string;
  category: string;
  model: string;
  currency: string;
  defaultPrice: number;
  costPrice: number;
  status: "active" | "disabled";
  remark: string;
  updatedAt: string;
}

export interface CommissionRule {
  id: string;
  productId: string;
  ruleType: CommissionRuleType;
  rate: number;
  fixedAmount: number;
  tierJson: string;
  grossProfitRate: number;
  effectiveFrom: string;
  effectiveTo: string;
  enabled: boolean;
  remark: string;
  createdAt: string;
}

export interface MonthlySalesRecord {
  id: string;
  month: string;
  ownerId: string;
  teamId: string;
  customerId: string;
  customerName: string;
  dealId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  salesAmount: number;
  currency: string;
  exchangeRate: number;
  exchangeRateDate: string;
  exchangeRateSource: "pending" | "manual" | "finance";
  settlementCurrency: string;
  settlementAmount: number;
  basisType: "deal_amount" | "receipt";
  basisDate: string;
  dealArchivedAt: string;
  sourceType: "deal" | "manual" | "adjusted";
  status: "draft" | "confirmed" | "reviewed" | "locked";
  edited: boolean;
  editNote: string;
  lastEditedBy: string;
  lastEditedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SalesRecordAudit {
  id: string;
  recordId: string;
  fieldName: string;
  oldValue: string;
  newValue: string;
  reason: string;
  operatorName: string;
  createdAt: string;
}

export interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  teamId: string;
  salesAmount: number;
  autoCommission: number;
  manualAdjustment: number;
  finalCommission: number;
  status: "pending" | "calculated" | "reviewed" | "locked";
  version: number;
  isCurrent: boolean;
  calculatedAt: string;
  reviewedBy: string;
  reviewedAt: string;
  lockedBy: string;
  lockedAt: string;
  unlockReason: string;
}

export interface CommissionItem {
  id: string;
  calculationId: string;
  recordId: string;
  productId: string;
  itemType: "auto" | "bonus" | "deduction" | "subsidy" | "refund" | "special" | "other";
  sourceType: "auto" | "manual";
  ruleSnapshotJson: string;
  salesAmount: number;
  autoAmount: number;
  manualAmount: number;
  finalAmount: number;
  remark: string;
  createdAt: string;
}

export interface CommissionOwner {
  id: string;
  name: string;
  email: string;
  role: Role;
  teamId: string;
}

export interface KnowledgeAsset {
  id: string;
  title: string;
  category: string;
  status: string;
  ownerId: string;
  version: string;
  teamId?: string;
  sourceType?: "external_url" | "baidu_share" | "legacy";
  sourceUrl?: string;
  shareCode?: string;
  fileType?: "pdf" | "word" | "excel" | "image" | "video" | "archive" | "link" | "other";
  description?: string;
  productModel?: string;
  productAdvantages?: string[];
  mediaDescription?: string;
  salesUsageGuide?: string;
  tags?: string[];
  accessCount?: number;
  lastAccessedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  /** 反向索引：这份资料被哪些订单引用（服务端按订单可见性过滤）。 */
  linkedOrders?: Array<{ id: string; orderNo: string; companyOrderNo?: string; status: string; kind: string }>;
  linkedOrderCount?: number;
}

export interface Exam {
  id: string;
  title: string;
  category: string;
  status: string;
  passRate: number;
  questionCount: number;
  durationMinutes?: number;
  passScore?: number;
  targetRole?: "all" | "sales" | "manager";
  instructions?: string;
  startAt?: string;
  endAt?: string;
  maxAttempts?: number;
  allowReview?: boolean;
  /** "assigned" = 点名指派；"library" = 投到试卷库，考生自主选考 */
  publishTarget?: "assigned" | "library";
  publishedAt?: string;
  closedAt?: string;
  runtimeStatus?: "draft" | "upcoming" | "open" | "expired" | "closed";
  assignedCount?: number;
  completedCount?: number;
  /** 含简答题且尚未批阅完的卷子数量。 */
  pendingReviewCount?: number;
  attemptsUsed?: number;
  bestScore?: number;
  inProgressAttemptId?: string;
  assignment?: ExamAssignment | null;
  updatedAt?: string;
}

export interface ExamAssignment {
  id: string;
  examId: string;
  userId: string;
  assignedById: string;
  teamId: string;
  status: "pending" | "in_progress" | "submitted" | "passed" | "failed";
  attemptCount: number;
  bestScore: number;
  latestAttemptId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExamCandidate {
  id: string;
  name: string;
  role: Role;
  avatar: string;
}

export type ExamQuestionType = "single" | "multiple" | "short";
export type ExamReviewStatus = "none" | "pending" | "reviewed";
/** 批阅来源：本地 CLI / AI 模型 / 采分点启发式 / 人工。 */
export type ExamGradingEngine = "system" | "local-cli" | "model" | "heuristic" | "manual";

export interface ExamReviewEntry {
  score: number;
  comment?: string;
  reviewedAt?: string;
}

export interface ExamQuestion {
  id: string;
  examId?: string;
  category: string;
  stem: string;
  options: string[];
  answerIndex: number;
  answerIndexes?: number[];
  questionType?: ExamQuestionType;
  tags?: string[];
  explanation: string;
  difficulty: "easy" | "medium" | "hard";
  /** 简答题参考答案，仅出题人与批阅人可见。 */
  referenceAnswer?: string;
  /** 简答题采分点。 */
  keywords?: string[];
  /** 题目分值：全部题目都设了正分才按分值加权。 */
  points?: number;
}

export interface ExamAttempt {
  id: string;
  examId: string;
  userId: string;
  score: number;
  passed: boolean;
  /** 客观题存选项序号，简答题存作答文本。 */
  answers: Record<string, number | number[] | string>;
  correctCount: number;
  totalQuestions: number;
  status?: "in_progress" | "submitted" | "auto_submitted";
  reviewStatus?: ExamReviewStatus;
  reviews?: Record<string, ExamReviewEntry>;
  reviewedById?: string;
  reviewedAt?: string;
  /** 这一份卷子最后是谁批的，卷面据此提示要不要复核。 */
  gradingEngine?: ExamGradingEngine;
  /** 批阅轮次：交卷自动批为 1，每次「重新批阅」+1。 */
  gradingRound?: number;
  regradedById?: string;
  regradedAt?: string;
  gradingTimeoutSec?: number;
  gradingRef?: string;
  gradingTaskId?: string;
  gradingStartedAt?: string;
  gradingNote?: string;
  startedAt?: string;
  expiresAt?: string;
  updatedAt?: string;
  submittedAt: string;
  examTitle?: string;
  category?: string;
  userName?: string;
}

export interface ExamReport {
  totalAttempts: number;
  passedAttempts: number;
  retakeAttempts: number;
  averageScore: number;
  questionCount: number;
  categoryRows: Array<{ examId: string; title: string; category: string; participants: number; passRate: number; avgScore: number }>;
  difficultyRows: Array<{ difficulty: string; label: string; count: number; ratio: number }>;
  latestAttempts: ExamAttempt[];
}

export interface ExamImportQuestion {
  stem: string;
  category: string;
  options: string[];
  answerIndex: number;
  answerIndexes: number[];
  questionType: ExamQuestionType;
  tags: string[];
  explanation: string;
  difficulty: "easy" | "medium" | "hard";
  referenceAnswer?: string;
  keywords?: string[];
  points?: number;
}

export interface DashboardSummary {
  scope: string;
  scopeLabels: {
    business: string;
    todos: string;
  };
  updatedAt: string;
  periods: Record<DashboardPeriod, {
    label: string;
    start: string;
    end: string;
    expectedDeals: number;
    expectedAmounts: Array<{ currency: string; amount: number }>;
    pendingTodos: number;
    highPriorityTodos: number;
    newLeads: number;
    briefing: {
      title: string;
      description: string;
      basis: string;
      action: string;
      impact: string;
    };
  }>;
  briefing: {
    title: string;
    description: string;
    basis: string;
    action: string;
    impact: string;
    riskAmount: number;
    riskLabel: string;
    closableDeals: number;
    closableAmount: number;
    unreadWecom: number;
  };
  metrics: {
    customers: number;
    riskCustomers: number;
    todos: number;
    overdueTodos: number;
    forecastAmount: number;
    wecomBoundRate: number;
    pendingKnowledge: number;
    examPassRate: number;
    unfinishedExams: number;
    customerCompleteness: number;
  };
  schedule: Array<{ time: string; title: string; subtitle: string; tone: string }>;
  quality: {
    followHealth: number;
    overdueRate: number;
    avgResponseHours: number;
  };
  leadFunnel: {
    stages: Array<{ key: string; label: string; count: number; conversionRate: number }>;
    todayAdded: number;
    filteredOut: number;
    dealConversionRate: number;
  };
  pipelineHealth: Array<{ stage: string; count: number; amount: number; riskCount: number; width: number; tone: string }>;
  todoInsights: {
    total: number;
    overdue: number;
    completionRate: number;
    impactAmount: number;
    typeRows: Array<{ type: string; label: string; count: number; risk: string }>;
    weekLoad: Array<{ day: string; count: number }>;
    historyCount: number;
    historyAmount: number;
  };
  priorityTasks: Array<{ id: string; customerId: string; title: string; subtitle: string; score: number; reason: string; action: string; tone: string; badge: string }>;
}

export interface ReportMoneyRow {
  currency: string;
  amount: number;
}

export interface ExecutiveReport {
  title: string;
  scope: { key: "self" | "team" | "global"; label: string };
  period: {
    label: string;
    start: string;
    end: string;
    forecastEnd: string;
    asOf: string;
    timezone: string;
  };
  amountBasis: {
    label: string;
    currencies: string[];
    exchangeRateApplied: boolean;
  };
  dataStatus: string;
  headline: string;
  note: string;
  reportNote: string;
  metrics: {
    activeDealCount: number;
    activePipeline: ReportMoneyRow[];
    weightedForecast: ReportMoneyRow[];
    expectedThisMonth: ReportMoneyRow[];
    wonThisMonth: ReportMoneyRow[];
    riskAmounts: ReportMoneyRow[];
    riskDealCount: number;
    winRate: number | null;
    closedCount: number;
  };
  conclusions: Array<{ title: string; detail: string }>;
  funnel: Array<{
    stage: string;
    count: number;
    amounts: ReportMoneyRow[];
    riskCount: number;
    weight: number;
    width: number;
  }>;
  market: Array<{
    region: string;
    count: number;
    share: number;
    amounts: ReportMoneyRow[];
    riskCount: number;
  }>;
  forecastByStage: Array<{
    stage: string;
    count: number;
    weight: number;
    weightedAmounts: ReportMoneyRow[];
  }>;
  performanceTitle: string;
  performance: Array<{
    ownerId: string;
    owner: string;
    customerCount: number;
    followUpCount: number;
    activeDealCount: number;
    forecastAmounts: ReportMoneyRow[];
    riskCount: number;
    riskLabel: string;
  }>;
  riskRows: Array<{
    id: string;
    customerId: string;
    title: string;
    customer: string;
    owner: string;
    stage: string;
    amount: number;
    currency: string;
    riskReasons: string[];
    nextAction: string;
    expectedCloseAt: string;
  }>;
  actions: Array<{ dealId: string; customerId: string; title: string; detail: string }>;
  definitions: string[];
}
