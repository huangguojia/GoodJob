/**
 * 领域模型 · 线索与 Lfind 任务
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import type { ProspectAcceptanceApi, ProspectDeepMiningApi, ProspectLiveEventApiRecord, ProspectPendingCandidatePreview, ProspectRunApiStatus, ProspectRunCleaningReport, ProspectRunDetailApiResponse, ProspectRunEventApiRecord, ProspectRunFailureReport, ProspectRunProcessPhase, ProspectScheduleApiRecord, ProspectSuperSearchMissionApi, ProspectSuperSearchRoundApi, WebsiteOpportunity } from "./prospect";

export interface LeadProviderStatus {
  id: string;
  name: string;
  tier: "free" | "byok_free" | "paid" | "ai";
  category: "web" | "company" | "email" | "ai";
  requiresKey: boolean;
  optionalKey?: boolean;
  capabilities: string[];
  docsUrl: string;
  keyHint: string;
  defaultBaseUrl: string;
  costNote: string;
  accessMode: "api" | "bulk_file" | "website_controlled" | "manual_assisted" | "disabled";
  recommended: boolean;
  hasApiKey: boolean;
  ready: boolean;
  enabled: boolean;
  lastTestStatus: "untested" | "passed" | "failed";
  lastTestMessage: string;
  lastTestAt: string;
  usage: string;
}

export interface LeadFinderJob {
  id: string;
  title: string;
  subtitle: string;
  status: "ready" | "running" | "done" | "partial" | "failed" | "needs_input" | "paused" | "cancelled";
  resultCount: number;
  channelCount: number;
  elapsedText: string;
  progress: number;
  steps: string[];
  createdAt: string;
  expanded?: boolean;
  resultIds?: string[];
  detailLines?: string[];
  incrementalStats?: LeadFinderIncrementalStats;
  sourceStats?: LeadFinderSourceStat[];
  backendRunId?: string;
  backendRunRevision?: number;
  backendRunStatus?: ProspectRunApiStatus;
  /** CLI 获客对应的引擎作业 id：历史重建 / 去重 / 防重复跟踪的锚点 */
  cliEngineJobId?: string;
  metricLabel?: string;
  metricValue?: string;
  progressLabel?: string;
  progressValue?: string;
  runEvents?: ProspectRunEventApiRecord[];
  processPhases?: ProspectRunProcessPhase[];
  cleaningReport?: ProspectRunCleaningReport;
  superSearchMissionId?: string;
  superSearchRevision?: number;
  superSearchStatus?: ProspectSuperSearchMissionApi["status"];
  superSearchRound?: number;
  superSearchMaxRounds?: number;
  superSearchTarget?: number;
  superSearchRounds?: ProspectSuperSearchRoundApi[];
  pendingCandidates?: ProspectPendingCandidatePreview[];
  selectedPendingHitIds?: string[];
  pendingCandidatesLoaded?: boolean;
  selectedResultIds?: string[];
  liveEvents?: ProspectLiveEventApiRecord[];
  acceptance?: ProspectAcceptanceApi;
  deepMining?: ProspectDeepMiningApi;
  lfindTaskId?: string;
  lfindEvents?: LfindTaskEvent[];
  lfindSynced?: boolean;
  lfindSkipped?: Array<{ company: string; reason: string }>;
  lfindFailures?: Array<{ stage: string; reason: string; suggestion: string }>;
}

export interface LeadFinderSourceStat {
  id: string;
  name: string;
  count?: number;
  rawCount?: number;
  invalidCount?: number;
  duplicateCount?: number;
  processedCount?: number;
  rejectedCount?: number;
  candidateCount?: number;
  status?: string;
  statusLabel?: string;
  error?: string;
  errorCode?: string;
  retryable?: boolean;
  retryAfterAt?: string | null;
  usage?: string;
  createdAt?: string;
  updatedAt?: string;
  failure?: ProspectRunFailureReport | null;
  job?: Record<string, unknown> | null;
  checkpoint?: Record<string, unknown> | null;
  attempts?: Array<Record<string, unknown>>;
  requests?: Array<Record<string, unknown>>;
}

export interface LeadFinderIncrementalStats {
  rawCount: number;
  returnedCount: number;
  deduplicatedCount: number;
  existingFilteredCount?: number;
  newCount: number;
  evidenceUpdatedCount: number;
  multiSourceMergedCount: number;
  unchangedCount: number;
  excludedCount: number;
}

interface LfindTaskEvent {
  id: number;
  eventType: "status" | "progress" | "output" | "warning" | "error";
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface LfindTask {
  id: string;
  status: "queued" | "running" | "cancelling" | "succeeded" | "failed" | "cancelled";
  errorMessage: string;
  resultText: string;
  createdAt: string;
  startedAt: string;
  finishedAt: string;
}

export interface LfindTaskResponse {
  task: LfindTask;
  events?: LfindTaskEvent[];
  synced?: boolean;
  opportunities?: WebsiteOpportunity[];
  incrementalStats?: LeadFinderIncrementalStats | null;
  skipped?: Array<{ company: string; reason: string }>;
  lfind?: {
    summary?: {
      target?: string;
      rawFound?: number;
      accepted?: number;
      skipped?: number;
      noResultReason?: string;
    };
    failures?: Array<{ stage: string; reason: string; suggestion: string }>;
  } | null;
}

export interface LeadTaskStreamLog {
  key: string;
  at: string;
  source: string;
  title: string;
  detail: string;
  result: string;
  tone: string;
  live?: boolean;
  phases?: string[];
}

export interface LeadFinderLaunchResult extends ProspectRunDetailApiResponse {
  schedule?: ProspectScheduleApiRecord;
  scheduleError?: string;
  superSearch?: ProspectSuperSearchMissionApi;
  launchReplayed?: boolean;
  launchTimings?: {
    campaignMs: number;
    strategyMs: number;
    approvalMs: number;
    activationMs: number;
    runMs: number;
    scheduleMs: number;
    queueMs: number;
    totalMs: number;
  };
}

export interface LeadResearchSummary {
  score: number;
  verdict: string;
  summary: string;
  engine: string;
  /** 背调完成时间（ISO） */
  at: string;
  createdBy?: string;
}

export interface LeadFollowUpSummary {
  /** 触达型跟进记录条数（电话/微信/WhatsApp/LinkedIn/邮件/会面/备注） */
  count: number;
  /** 最近一次跟进时间（ISO） */
  lastAt: string;
  /** 最近一次跟进的渠道类型 */
  lastType: string;
  /** 最近一次跟进的经手人 id */
  lastBy: string;
}

/**
 * 「已触达」汇总（列表接口 /api/leads 附带；没被一键触达发过则无此字段）。
 * 与 followUp 是两条口径：followUp 看活动流（人工跟进记录），touch 看触达任务的发送明细。
 */
export interface LeadTouchSummary {
  /** 一键触达成功发出去的条数 */
  count: number;
  /** 最近一次发送时间（ISO） */
  lastAt: string;
  /** 最近一次发送走的通道 */
  lastChannel: "whatsapp" | "email";
}

export interface Lead {
  id: string;
  company: string;
  contact: string;
  country: string;
  email: string;
  phone: string;
  wechat: string;
  source: string;
  sourceType?: string;
  sourceChannel?: string;
  sourceCampaign?: string;
  externalId?: string;
  sourceUrl?: string;
  intent: string;
  stage: string;
  status: "new" | "contacted" | "reached" | "following" | "converted" | "invalid";
  ownerId: string;
  teamId: string;
  estimatedAmount: number;
  nextFollowAt: string;
  lastActivityAt: string;
  remark: string;
  inquiryContent?: string;
  /** 客户最近一次邮件回复时间（IMAP 监听自动写入；有值显示绿色邮箱图标） */
  lastEmailReplyAt?: string;
  /** 最近一次客户回复时间（回复监测：聊天/邮件都算；列表「已回复」标记的数据源） */
  lastReplyAt?: string;
  /** 最近一次回复走的通道 */
  lastReplyChannel?: "whatsapp" | "email";
  /** 累计收到的回复条数 */
  replyCount?: number;
  /** 最近一次 AI 背调摘要（列表接口 /api/leads 附带；从未背调则无此字段） */
  research?: LeadResearchSummary;
  /**
   * 跟进汇总（列表接口 /api/leads 附带；从未真正触达过客户则无此字段）。
   * 只统计触达型记录，系统留痕（线索创建/阶段变更）不计入。
   */
  followUp?: LeadFollowUpSummary;
  /** 一键触达发送汇总（列表筛「已触达 / 未触达」的数据源） */
  touch?: LeadTouchSummary;
  convertedCustomerId: string;
  convertedDealId?: string;
  createdAt: string;
  deletedAt?: string;
  deletedReason?: string;
  deletedBy?: string;
  purgeAt?: string;
  statusBeforeDelete?: "new" | "following" | "converted" | "invalid";
  /** 最近一次线索指派：指派人、时间、改派前负责人、备注 */
  assignedBy?: string;
  assignedAt?: string;
  assignmentFrom?: string;
  assignmentNote?: string;
}

export interface LeadSourceEvent {
  id: string;
  leadId: string;
  sourceType: string;
  channel: string;
  campaign: string;
  externalId: string;
  sourceUrl: string;
  occurredAt: string;
  receivedAt: string;
  rawPayload: string;
}

export interface LeadSyncResult {
  lead: Lead;
  sourceEvent: unknown;
  opportunity: WebsiteOpportunity;
  duplicate: boolean;
}

export interface LeadActivity {
  id: string;
  leadId: string;
  type: string;
  content: string;
  operatorId: string;
  nextFollowAt: string;
  createdAt: string;
}
