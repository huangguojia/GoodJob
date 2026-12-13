/**
 * 领域模型入口（类型中枢）。
 *
 * 定义按业务域拆到同目录各文件；这里只做 re-export，导出面与拆分前逐个相同，
 * 因此全仓 `from "./models"` 的引用路径无需任何改动。
 */

export type {
  Role,
  User,
  AccessControlPage,
  AccessControlScope,
  AccessControlOverview,
  AccessAuditEvent,
  IamCapabilitySnapshot,
  PlatformTenant,
  PlatformSupportRequest,
  PlatformOperator,
  PlatformAuditEvent,
  ApprovalWorkflow,
  ApprovalWorkflowNodeType,
  ApprovalWorkflowNode,
  ApprovalWorkflowEdge,
  ApprovalInstance,
  ApprovalTask,
  ApprovalAction,
  CompanyProfile,
  TeamSystemSettings,
  WecomMessage,
  CollaborationUser,
  DailyReport,
  DailyReportComment,
  InternalMessage
} from "./account";

export {
  DASHBOARD_LIVE_REFRESH_MS,
  EXCHANGE_RATE_REFRESH_MS
} from "./commerce";

export type {
  DashboardPeriod,
  TodayExchangeRates,
  CommissionRuleType,
  CommissionProduct,
  CommissionRule,
  MonthlySalesRecord,
  SalesRecordAudit,
  CommissionCalculation,
  CommissionItem,
  CommissionOwner,
  KnowledgeAsset,
  Exam,
  ExamAssignment,
  ExamCandidate,
  ExamQuestion,
  ExamAttempt,
  ExamReport,
  ExamImportQuestion,
  DashboardSummary,
  ReportMoneyRow,
  ExecutiveReport
} from "./commerce";

export type {
  Customer,
  CustomerIntelligenceFieldKey,
  BackgroundResearchEntity,
  BackgroundResearch,
  SalesDistillationMetrics,
  SalesDistillation,
  SalesTrainingStatus,
  SalesTrainingMaturity,
  SalesTrainingSampleLabel,
  SalesTrainingRun,
  SalesPlaybookActivation,
  SalesDistillationSource,
  DevelopmentEmailDraft,
  DevelopmentEmailScenario,
  DevelopmentEmailReadiness,
  DevelopmentEmailStageInfo,
  DevelopmentEmailBriefInfo,
  DevelopmentEmailQuality,
  CustomerImportRow,
  LeadConversionMatch,
  CustomerMaintenanceFinding,
  CustomerMaintenanceFindingsView,
  CustomerMaintenancePreview,
  CustomerMaintenanceWatch
} from "./customer";

export type {
  TradeDocumentOcrProviderConfig,
  ResearchEngineSource,
  EmailEngineSource,
  TeamAiEngineSettings,
  AiEngineCliModelOption,
  AiEngineRunnerSummary,
  AiEngineJobView,
  OcrJob,
  AiModelConfig
} from "./ai-engine";

export type {
  Todo,
  DealItem,
  Deal,
  DealEvent,
  Reminder,
  ProcurementEvidenceType,
  ProcurementSignal,
  DealRecommendation,
  ProcurementContext,
  Memo,
  MemoDraft,
  PlanTask,
  PlanTemplate
} from "./deal";

export {
  DOCUMENT_LOGO_TEMPLATE_SLOTS,
  documentLogoPlacementKey
} from "./document";

export type {
  ImportExportJob,
  TradeDocumentItem,
  TradeDocumentImportDraft,
  TradeDocumentImportAnalysis,
  TradeDocumentRecognitionTemplate,
  CustomsDocument,
  CustomsGenerationSource,
  TradeDocumentAudit,
  TradeDocumentSendRecord,
  TradeDocumentTemplateData,
  TradeDocumentPackage,
  TradeDocument,
  DocumentLetterheadSnapshot,
  DocumentAssetPlacement,
  DocumentLogoPlacements,
  DocumentLetterhead,
  DocumentStamp,
  DocumentSignature,
  DocumentDefaultProfile,
  DocumentAssetsResponse,
  TradeDocumentHistoryResponse,
  QuoteHistoryItem,
  QuoteHistoryRecord,
  QuoteHistoryResponse,
  QuoteProductAnalysisRow
} from "./document";

export type {
  ProspectOutreachChannel,
  ProspectReplyClassification,
  ProspectTouchpoint,
  ProspectPerformance,
  ProspectStrategySuggestionType,
  ProspectStrategySuggestion,
  WebsiteProbeStage,
  WebsiteProbeEvent,
  WebsiteProbeAttempt,
  ProspectIdentityAuthorityProvider,
  ProspectIdentityBootstrapAttempt,
  ProspectIdentityBootstrapProviderGuide,
  ProspectIdentityBootstrapView,
  ProspectIdentityBootstrapProgress,
  WebsiteOpportunity,
  ProspectQualificationViewApi,
  ProspectScoreComponentApi,
  OrganizationIdentityConflictItem,
  ProspectAssignee,
  ProspectPendingCandidatePreview,
  ProspectRunProcessPhase,
  ProspectRunCleaningReport,
  ProspectLiveEventApiRecord,
  ProspectRunApiStatus,
  ProspectRunApiRecord,
  ProspectRunShardApiRecord,
  ProspectRunEventApiRecord,
  ProspectAcceptanceApi,
  ProspectRunDetailApiResponse,
  ProspectDeepMiningApi,
  ProspectSuperSearchMissionApi,
  ProspectScheduleApiRecord
} from "./prospect";

export type {
  LeadProviderStatus,
  LeadFinderJob,
  LeadFinderSourceStat,
  LeadFinderIncrementalStats,
  LfindTask,
  LfindTaskResponse,
  LeadTaskStreamLog,
  LeadFinderLaunchResult,
  LeadResearchSummary,
  Lead,
  LeadSourceEvent,
  LeadSyncResult,
  LeadActivity
} from "./lead";

export {
  SUPPLIER_STATUS_META,
  SUPPLIER_GRADE_LABEL,
  SUPPLIER_STATUS_VALUES,
  SUPPLIER_PAGE_SIZE_OPTIONS,
  PACKAGING_SCOPE_META,
  packagingItemVolumeCbm,
  packagingPlanSummary,
  PACKAGING_PAGE_SIZE_OPTIONS
} from "./catalog";

export type {
  Product,
  ShipmentStatus,
  ShipmentItem,
  Shipment,
  ProblemItem,
  Competitor,
  PeerRelation,
  Peer,
  SupplierStatus,
  SupplierGrade,
  Supplier,
  PackagingPlanScope,
  PackagingPlanItem,
  PackagingPlan,
  CaseStudy,
  WhatsAppMessage,
  WhatsAppBinding,
  WhatsAppThread,
  WhatsAppModes
} from "./catalog";

export type {
  AgentRisk,
  AgentStepStatus,
  AgentStep,
  AgentRun,
  AgentPlanningProgress,
  AgentConversation,
  AgentMissionCheckpoint,
  AgentMemoryStatus,
  AgentMemory,
  AgentKnowledgeStatus,
  AgentKnowledgeKind,
  AgentKnowledgeDocument,
  AgentKnowledgeOverview,
  AgentSkill,
  AgentTuningInspection,
  AgentTriggerEventType,
  AgentTriggerRule,
  AgentTriggerEvent,
  AgentGovernance,
  OutreachSequence,
  AgentUiAction
} from "./agent";
