import {
  acquisitionOutcomeFeedback,
  agentJobIdempotencyAliases,
  agentJobs,
  aiModelConfigs,
  caseStudies,
  commissionCalculations,
  commissionExports,
  commissionItems,
  commissionProducts,
  commissionRules,
  companyProfiles,
  competitors,
  customerActivities,
  customers,
  dailyReportComments,
  dailyReports,
  dealEvents,
  deals,
  examAttempts,
  examAssignments,
  examQuestionLinks,
  examQuestions,
  examRunnerGrants,
  examSnapshots,
  exams,
  importExportJobs,
  internalMessages,
  knowledgeAssets,
  skillResources,
  leadActivities,
  leadSourceConfigs,
  leadSourceEvents,
  leads,
  memos,
  monthlySalesRecords,
  ocrJobs,
  planTemplates,
  planTasks,
  problems,
  providerCatalog,
  providerConnections,
  providerRequestLogs,
  providerResponseCache,
  prospectCampaignEvents,
  prospectCampaigns,
  prospectCampaignVersions,
  prospectExecutionAttempts,
  prospectExecutionCheckpoints,
  prospectExecutionEvents,
  prospectExecutionKernelStates,
  prospectExecutionLeases,
  prospectExecutionPages,
  prospectExecutionThrottleBuckets,
  prospectStrategySourcePositions,
  prospectProviderRequestAccountingEvidence,
  prospectProviderRequestAttemptBindings,
  prospectProviderRequestDispatches,
  prospectProviderRequestEvents,
  prospectProviderRequestLedgers,
  prospectSourceRawBatches,
  prospectSourceRawHits,
  prospectSourceRawRecords,
  organizations,
  organizationAcceptedIdentifiers,
  organizationIdentityClaims,
  organizationIdentityConflicts,
  organizationIdentityConflictReviews,
  organizationIdentityEvents,
  organizationIdentityResolutions,
  organizationAliasFacts,
  organizationCanonicalMappings,
  organizationRelationFacts,
  organizationSourceBindings,
  companyVerificationSnapshots,
  prospectContactChannels,
  prospectContactVerificationSnapshots,
  prospectContactabilityDecisions,
  prospectCandidateQualificationCheckpoints,
  prospectCandidateQualificationRevisions,
  prospectContacts,
  prospectCoverageEvents,
  prospectEvidence,
  prospectIcpAssessmentSnapshots,
  prospectIcpPolicySnapshots,
  prospectSuppressionEvents,
  prospectTouchpoints,
  outboundEmailLogs,
  procurementSignals,
  dealRecommendations,
  customerIntelligenceSuggestions,
  tenantProspects,
  prospectRunEvents,
  prospectRunQueueChildBindings,
  prospectRunQueueParentBindings,
  prospectRunShards,
  prospectSearchRuns,
  prospectSuperSearchEvents,
  prospectSuperSearchMissions,
  prospectSuperSearchRounds,
  prospectSchedules,
  prospectStrategies,
  prospectStrategyEvents,
  prospectStrategySuggestions,
  marketTradeObservations,
  marketOpportunityBatches,
  marketOpportunitySnapshots,
  marketOpportunityCalculationEvents,
  reminders,
  salesRecordAudits,
  todos,
  tradeDocuments,
  users,
  wecomMessages,
  wecomCommandEndpoints,
  wecomMemberBindings,
  wecomCommandReceipts,
  websiteOpportunities,
  whatsappBindings,
  whatsappMessages
} from "./data.js";
import type {
  ResolveOrganizationStrongIdentityPersistedInput,
  ResolveOrganizationStrongIdentityResult
} from "./organization-strong-identity.js";
import type {
  ReviewOrganizationIdentityConflictInput,
  ReviewOrganizationIdentityConflictResult
} from "./organization-identity-conflict-review.js";
import type {
  RecordOrganizationAliasInput,
  RecordOrganizationAliasResult,
  RecordOrganizationRelationInput,
  RecordOrganizationRelationResult
} from "./organization-relations.js";
import type {
  RecordProspectCoveragePersistedInput,
  RecordProspectCoverageResult,
  SetTenantProspectDispositionPersistedInput,
  SetTenantProspectDispositionResult
} from "./prospect-coverage-memory.js";
import {
  convertProspectToCustomer
} from "./prospect-customer-conversion.js";
import type {
  ConvertProspectToCustomerPersistedInput,
  ConvertProspectToCustomerResult
} from "./prospect-customer-conversion.js";
import {
  convertProspectToLead
} from "./prospect-lead-conversion.js";
import type {
  ConvertProspectToLeadPersistedInput,
  ConvertProspectToLeadResult
} from "./prospect-lead-conversion.js";
import {
  applyProspectQualificationCommand
} from "./prospect-qualification.js";
import {
  ensureProspectVerificationReport
} from "./prospect-verification.js";
import type {
  ProspectQualificationCommand,
  ProspectQualificationCommandResult
} from "./prospect-qualification.js";
import {
  readProspectRunFeedMemory,
  type ProspectRunFeedReadInput,
  type ProspectRunFeedReadResult
} from "./prospect-live-events.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AgentMemoryRecord, AgentMissionCheckpointRecord, AgentRunEventRecord, AgentRunRecord, AgentRunStepRecord, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerMaintenanceWatch, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, DailyReport, DailyReportComment, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamRunnerGrant, ExamSnapshot, ImportExportJob, InternalMessage, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Organization, OutboundEmailLog, OrganizationAcceptedIdentifier, OrganizationAliasFact, OrganizationCanonicalMapping, OrganizationIdentityClaim, OrganizationIdentityConflict, OrganizationIdentityConflictReview, OrganizationIdentityEvent, OrganizationIdentityResolution, OrganizationRelationFact, OrganizationSourceBinding, OutreachSequence, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectCoverageEvent, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, Peer, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SalesTrainingRun, SessionUser, SkillResource, TenantProspect, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity, WhatsAppMessage, WhatsAppBinding } from "./types.js";
import { mutateCustomerOwnershipMemory } from "./customer-public-pool.js";
import type { SalesDistillation, SalesPlaybookActivation } from "./types.js";
import type { ProspectOutreachBatch, ProspectOutreachPlan } from "./types.js";
import type { TradeDocumentRecognitionTemplate } from "./types.js";
import type { AgentTriggerEventRecord, AgentTriggerRuleRecord } from "./types.js";
import type { AgentEvaluationRunRecord, AgentModelCallRecord } from "./types.js";
import type { AgentKnowledgeDocument } from "./types.js";
import type { Order, OrderEvent, OrderFile, OrderItem } from "./types.js";
import type {
  CompanyVerificationSnapshot,
  ProspectCandidateQualificationCheckpoint,
  ProspectCandidateQualificationRevision,
  ProspectContact,
  ProspectContactChannel,
  ProspectContactVerificationSnapshot,
  ProspectContactabilityDecision,
  ProspectEvidence,
  ProspectIcpAssessmentSnapshot,
  ProspectIcpPolicySnapshot,
  ProspectSuppressionEvent
} from "./types.js";
import type { CompanyProfile, DocumentDefaultProfile, DocumentLetterhead, DocumentSignature, DocumentStamp, LogEntry, Product, Shipment, TeamSystemSettings } from "./types.js";
import type { IamCapabilitySnapshot } from "./iam/iam-capabilities.js";
import { buildLegacyCapabilitySnapshot } from "./iam/iam-capabilities.js";
import type { IamManagementService } from "./iam/iam-management-service.js";
import type { PlatformOperationsService } from "./iam/platform-operations-service.js";
import type { PlatformMfaService } from "./iam/platform-mfa.js";
import { createMemoryApprovalService, type ApprovalService } from "./iam/approval-service.js";

export interface PersistedStoreMutation<T> {
  value: T;
  rollback(): void;
}

export interface CrmStore {
  mode: "memory" | "mysql";
  users: User[];
  companyProfiles: CompanyProfile[];
  documentLetterheads: DocumentLetterhead[];
  documentStamps: DocumentStamp[];
  documentSignatures: DocumentSignature[];
  documentDefaultProfiles: DocumentDefaultProfile[];
  teamSystemSettings: TeamSystemSettings[];
  dailyReports: DailyReport[];
  dailyReportComments: DailyReportComment[];
  internalMessages: InternalMessage[];
  customers: Customer[];
  customerOwnershipEvents: CustomerOwnershipEvent[];
  customerActivities: CustomerActivity[];
  customerAcquisitionSourceEvents: CustomerAcquisitionSourceEvent[];
  customerIntelligenceSuggestions: CustomerIntelligenceSuggestion[];
  leads: Lead[];
  leadActivities: LeadActivity[];
  leadSourceEvents: LeadSourceEvent[];
  todos: Todo[];
  deals: Deal[];
  dealEvents: DealEvent[];
  quoteHistory: QuoteHistoryRecord[];
  reminders: Reminder[];
  knowledgeAssets: KnowledgeAsset[];
  skillResources: SkillResource[];
  exams: Exam[];
  examQuestions: ExamQuestion[];
  examQuestionLinks: ExamQuestionLink[];
  examAttempts: ExamAttempt[];
  examAssignments: ExamAssignment[];
  examRunnerGrants: ExamRunnerGrant[];
  examSnapshots: ExamSnapshot[];
  importExportJobs: ImportExportJob[];
  tradeDocuments: TradeDocument[];
  orders: Order[];
  orderItems: OrderItem[];
  orderEvents: OrderEvent[];
  orderFiles: OrderFile[];
  tradeDocumentImportAnalyses: TradeDocumentImportAnalysis[];
  tradeDocumentRecognitionTemplates: TradeDocumentRecognitionTemplate[];
  wecomMessages: WecomMessage[];
  wecomCommandEndpoints?: WecomCommandEndpoint[];
  wecomMemberBindings?: WecomMemberBinding[];
  wecomCommandReceipts?: WecomCommandReceipt[];
  ocrJobs: OcrJob[];
  websiteOpportunities: WebsiteOpportunity[];
  aiModelConfigs: AiModelConfig[];
  products: Product[];
  shipments: Shipment[];
  logs: LogEntry[];
  providerCatalog: ProviderCatalogItem[];
  providerConnections: ProviderConnection[];
  providerRequestLogs: ProviderRequestLog[];
  providerResponseCache: ProviderResponseCache[];
  marketTradeObservations: MarketTradeObservation[];
  marketOpportunityBatches: MarketOpportunityBatch[];
  marketOpportunitySnapshots: MarketOpportunitySnapshot[];
  marketOpportunityCalculationEvents: MarketOpportunityCalculationEvent[];
  agentJobs: AgentJob[];
  agentJobIdempotencyAliases: AgentJobIdempotencyAlias[];
  agentRuns: AgentRunRecord[];
  agentRunSteps: AgentRunStepRecord[];
  agentRunEvents: AgentRunEventRecord[];
  agentMissionCheckpoints: AgentMissionCheckpointRecord[];
  agentMemories: AgentMemoryRecord[];
  agentKnowledgeDocuments: AgentKnowledgeDocument[];
  agentTriggerRules: AgentTriggerRuleRecord[];
  agentTriggerEvents: AgentTriggerEventRecord[];
  agentModelCalls: AgentModelCallRecord[];
  agentEvaluationRuns: AgentEvaluationRunRecord[];
  outreachSequences: OutreachSequence[];
  prospectOutreachBatches: ProspectOutreachBatch[];
  prospectOutreachPlans: ProspectOutreachPlan[];
  customerMaintenanceWatches: CustomerMaintenanceWatch[];
  salesDistillations: SalesDistillation[];
  salesPlaybookActivations: SalesPlaybookActivation[];
  salesTrainingRuns: SalesTrainingRun[];
  prospectCampaigns: ProspectCampaign[];
  prospectCampaignVersions: ProspectCampaignVersion[];
  prospectCampaignEvents: ProspectCampaignEvent[];
  prospectStrategies: ProspectStrategy[];
  prospectStrategyEvents: ProspectStrategyEvent[];
  prospectSchedules: ProspectSchedule[];
  prospectSearchRuns: ProspectSearchRun[];
  prospectSuperSearchMissions: ProspectSuperSearchMission[];
  prospectSuperSearchRounds: ProspectSuperSearchRound[];
  prospectSuperSearchEvents: ProspectSuperSearchEvent[];
  prospectRunShards: ProspectRunShard[];
  prospectRunEvents: ProspectRunEvent[];
  prospectRunQueueParentBindings: ProspectRunQueueParentBinding[];
  prospectRunQueueChildBindings: ProspectRunQueueChildBinding[];
  prospectExecutionKernelStates: ProspectExecutionKernelState[];
  prospectExecutionCheckpoints: ProspectExecutionCheckpoint[];
  prospectStrategySourcePositions: ProspectStrategySourcePosition[];
  prospectExecutionLeases: ProspectExecutionLease[];
  prospectExecutionAttempts: ProspectExecutionAttempt[];
  prospectProviderRequestLedgers: ProspectProviderRequestLedger[];
  prospectProviderRequestDispatches: ProspectProviderRequestDispatch[];
  prospectProviderRequestEvents: ProspectProviderRequestEvent[];
  prospectProviderRequestAttemptBindings: ProspectProviderRequestAttemptBinding[];
  prospectProviderRequestAccountingEvidence: ProspectProviderRequestAccountingEvidence[];
  prospectSourceRawBatches: ProspectSourceRawBatch[];
  prospectSourceRawRecords: ProspectSourceRawRecord[];
  prospectSourceRawHits: ProspectSourceRawHit[];
  prospectCandidateProcessingStates?: ProspectCandidateProcessingState[];
  organizations: Organization[];
  organizationIdentityClaims: OrganizationIdentityClaim[];
  organizationAcceptedIdentifiers: OrganizationAcceptedIdentifier[];
  organizationIdentityResolutions: OrganizationIdentityResolution[];
  organizationSourceBindings: OrganizationSourceBinding[];
  organizationIdentityConflicts: OrganizationIdentityConflict[];
  organizationIdentityConflictReviews: OrganizationIdentityConflictReview[];
  organizationCanonicalMappings: OrganizationCanonicalMapping[];
  organizationAliasFacts: OrganizationAliasFact[];
  organizationRelationFacts: OrganizationRelationFact[];
  organizationIdentityEvents: OrganizationIdentityEvent[];
  tenantProspects: TenantProspect[];
  prospectCoverageEvents: ProspectCoverageEvent[];
  prospectEvidence: ProspectEvidence[];
  prospectCandidateQualificationRevisions:
    ProspectCandidateQualificationRevision[];
  prospectCandidateQualificationCheckpoints:
    ProspectCandidateQualificationCheckpoint[];
  companyVerificationSnapshots: CompanyVerificationSnapshot[];
  prospectIcpPolicySnapshots: ProspectIcpPolicySnapshot[];
  prospectIcpAssessmentSnapshots: ProspectIcpAssessmentSnapshot[];
  prospectContacts: ProspectContact[];
  prospectContactChannels: ProspectContactChannel[];
  prospectContactVerificationSnapshots:
    ProspectContactVerificationSnapshot[];
  prospectSuppressionEvents: ProspectSuppressionEvent[];
  prospectContactabilityDecisions: ProspectContactabilityDecision[];
  prospectTouchpoints: ProspectTouchpoint[];
  outboundEmailLogs: OutboundEmailLog[];
  procurementSignals: ProcurementSignal[];
  dealRecommendations: DealRecommendation[];
  acquisitionOutcomeFeedback: AcquisitionOutcomeFeedback[];
  prospectStrategySuggestions: ProspectStrategySuggestion[];
  prospectExecutionPages: ProspectExecutionPage[];
  prospectExecutionEvents: ProspectExecutionEvent[];
  prospectExecutionThrottleBuckets: ProspectExecutionThrottleBucket[];
  leadSourceConfigs: LeadSourceConfig[];
  planTasks: PlanTask[];
  planTemplates: PlanTemplate[];
  problems: ProblemItem[];
  memos: Memo[];
  competitors: Competitor[];
  peers: Peer[];
  caseStudies: CaseStudy[];
  whatsappMessages: WhatsAppMessage[];
  whatsappBindings: WhatsAppBinding[];
  commissionProducts: CommissionProduct[];
  commissionRules: CommissionRule[];
  monthlySalesRecords: MonthlySalesRecord[];
  salesRecordAudits: SalesRecordAudit[];
  commissionCalculations: CommissionCalculation[];
  commissionItems: CommissionItem[];
  commissionExports: CommissionExport[];
  persist(): Promise<void>;
  persistProducts(): Promise<void>;
  persistShipments(): Promise<void>;
  persistLogs(): Promise<void>;
  persistMutation?<T>(
    mutation: () => PersistedStoreMutation<T>
  ): Promise<T>;
  persistProspectExecutionMutation?<T>(
    mutation: () => PersistedStoreMutation<T>
  ): Promise<T>;
  persistProspectCampaignMutation?<T>(
    mutation: () => PersistedStoreMutation<T>
  ): Promise<T>;
  persistProspectSuperSearches?(): Promise<void>;
  persistProspectCandidateMutation?<T>(
    mutation: () => PersistedStoreMutation<T>
  ): Promise<T>;
  persistProspectCandidates?(candidateIds: string[]): Promise<void>;
  mutateCustomerOwnership?(
    input: CustomerOwnershipMutationInput
  ): Promise<CustomerOwnershipMutationResult>;
  reloadProspectCandidates?(): Promise<void>;
  reloadProspectRuns?(): Promise<void>;
  resolveOrganizationStrongIdentity?(
    input: ResolveOrganizationStrongIdentityPersistedInput
  ): Promise<ResolveOrganizationStrongIdentityResult>;
  reloadOrganizationIdentityTeam?(teamId: string): Promise<void>;
  reviewOrganizationIdentityConflict?(
    input: ReviewOrganizationIdentityConflictInput
  ): Promise<ReviewOrganizationIdentityConflictResult>;
  reloadOrganizationIdentityConflictReviewTeam?(teamId: string): Promise<void>;
  recordOrganizationAlias?(
    input: RecordOrganizationAliasInput
  ): Promise<RecordOrganizationAliasResult>;
  recordOrganizationRelation?(
    input: RecordOrganizationRelationInput
  ): Promise<RecordOrganizationRelationResult>;
  reloadOrganizationRelationsTeam?(teamId: string): Promise<void>;
  recordProspectCoverage?(
    input: RecordProspectCoveragePersistedInput
  ): Promise<RecordProspectCoverageResult>;
  setTenantProspectDisposition?(
    input: SetTenantProspectDispositionPersistedInput
  ): Promise<SetTenantProspectDispositionResult>;
  convertProspectToLead?(
    input: ConvertProspectToLeadPersistedInput
  ): Promise<ConvertProspectToLeadResult>;
  convertProspectToCustomer?(
    input: ConvertProspectToCustomerPersistedInput
  ): Promise<ConvertProspectToCustomerResult>;
  reloadProspectCoverageTeam?(teamId: string): Promise<void>;
  applyProspectQualification?(
    input: ProspectQualificationCommand
  ): Promise<ProspectQualificationCommandResult>;
  reloadProspectQualificationTeam?(teamId: string): Promise<void>;
  readProspectRunFeed?(
    input: ProspectRunFeedReadInput
  ): Promise<ProspectRunFeedReadResult>;
  /**
   * 把 MySQL 里的探索执行状态重新读进内存（30 张表）。
   *
   * maxAgeMs > 0 时允许「复用刚读过的结果」：距离上一次重载完成不足 maxAgeMs
   * 就直接返回，不再重复读表。只给进度轮询这类「差 1 秒无所谓」的读接口用，
   * 写路径与调度路径一律不传，保持每次都读。
   */
  readBarrier(maxAgeMs?: number): Promise<void>;
  getIamCapabilitySnapshot?(actor: SessionUser): Promise<IamCapabilitySnapshot>;
  validateIamSession?(actor: SessionUser): Promise<{ valid: boolean; message?: string }>;
  resolveIamDataScope?(actor: SessionUser, permissionCode: string): Promise<{ tenantWide: boolean; ownerIds: string[] }>;
  iamManagement?: IamManagementService;
  platformOperations?: PlatformOperationsService;
  platformMfa?: PlatformMfaService;
  approvalOperations?: ApprovalService;
  reloadIamUsers?(): Promise<void>;
  close?(): Promise<void>;
}

export const memoryStore: CrmStore = {
  mode: "memory",
  getIamCapabilitySnapshot: async (actor) => buildLegacyCapabilitySnapshot(actor),
  approvalOperations: createMemoryApprovalService(),
  users,
  companyProfiles,
  documentLetterheads: [],
  documentStamps: [],
  documentSignatures: [],
  documentDefaultProfiles: [],
  teamSystemSettings: [],
  dailyReports,
  dailyReportComments,
  internalMessages,
  customers,
  customerOwnershipEvents: [],
  customerActivities,
  customerAcquisitionSourceEvents: [],
  customerIntelligenceSuggestions,
  leads,
  leadActivities,
  leadSourceEvents,
  todos,
  deals,
  dealEvents,
  quoteHistory: [],
  reminders,
  knowledgeAssets,
  skillResources,
  exams,
  examQuestions,
  examQuestionLinks,
  examAttempts,
  examAssignments,
  examRunnerGrants,
  examSnapshots,
  importExportJobs,
  tradeDocuments,
  tradeDocumentImportAnalyses: [],
  tradeDocumentRecognitionTemplates: [],
  wecomMessages,
  wecomCommandEndpoints,
  wecomMemberBindings,
  wecomCommandReceipts,
  ocrJobs,
  websiteOpportunities: websiteOpportunities.map((item) =>
    ensureProspectVerificationReport(item)
  ),
  aiModelConfigs,
  providerCatalog,
  providerConnections,
  providerRequestLogs,
  providerResponseCache,
  marketTradeObservations,
  marketOpportunityBatches,
  marketOpportunitySnapshots,
  marketOpportunityCalculationEvents,
  agentJobs,
  agentJobIdempotencyAliases,
  agentRuns: [],
  products: [],
  shipments: [],
  orders: [],
  orderItems: [],
  orderEvents: [],
  orderFiles: [],
  logs: [],
  agentRunSteps: [],
  agentRunEvents: [],
  agentMissionCheckpoints: [],
  agentMemories: [],
  agentKnowledgeDocuments: [],
  agentTriggerRules: [],
  agentTriggerEvents: [],
  agentModelCalls: [],
  agentEvaluationRuns: [],
  outreachSequences: [],
  prospectOutreachBatches: [],
  prospectOutreachPlans: [],
  customerMaintenanceWatches: [],
  salesDistillations: [],
  salesPlaybookActivations: [],
  salesTrainingRuns: [],
    prospectCampaigns,
    prospectCampaignVersions,
    prospectCampaignEvents,
    prospectStrategies,
    prospectStrategyEvents,
    prospectSchedules,
    prospectSearchRuns,
    prospectSuperSearchMissions,
    prospectSuperSearchRounds,
    prospectSuperSearchEvents,
    prospectRunShards,
    prospectRunEvents,
    prospectRunQueueParentBindings,
    prospectRunQueueChildBindings,
    prospectExecutionKernelStates,
    prospectExecutionCheckpoints,
    prospectStrategySourcePositions,
    prospectExecutionLeases,
    prospectExecutionAttempts,
    prospectProviderRequestLedgers,
    prospectProviderRequestDispatches,
    prospectProviderRequestEvents,
    prospectProviderRequestAttemptBindings,
    prospectProviderRequestAccountingEvidence,
    prospectSourceRawBatches,
    prospectSourceRawRecords,
    prospectSourceRawHits,
    prospectCandidateProcessingStates: [],
    organizations,
    organizationIdentityClaims,
    organizationAcceptedIdentifiers,
    organizationIdentityResolutions,
    organizationSourceBindings,
    organizationIdentityConflicts,
    organizationIdentityConflictReviews,
    organizationCanonicalMappings,
    organizationAliasFacts,
    organizationRelationFacts,
    organizationIdentityEvents,
    tenantProspects,
    prospectCoverageEvents,
    prospectEvidence,
    prospectCandidateQualificationRevisions,
    prospectCandidateQualificationCheckpoints,
    companyVerificationSnapshots,
    prospectIcpPolicySnapshots,
    prospectIcpAssessmentSnapshots,
    prospectContacts,
    prospectContactChannels,
    prospectContactVerificationSnapshots,
    prospectSuppressionEvents,
    prospectContactabilityDecisions,
    prospectTouchpoints,
    outboundEmailLogs,
    procurementSignals,
    dealRecommendations,
    acquisitionOutcomeFeedback,
    prospectStrategySuggestions,
    prospectExecutionPages,
    prospectExecutionEvents,
    prospectExecutionThrottleBuckets,
  leadSourceConfigs,
  planTasks,
  planTemplates,
  problems,
  memos,
  competitors,
  peers: [],
  caseStudies,
  whatsappMessages,
  whatsappBindings,
  commissionProducts,
  commissionRules,
  monthlySalesRecords,
  salesRecordAudits,
  commissionCalculations,
  commissionItems,
  commissionExports,
  async persist() {
    // Memory mode intentionally keeps current in-process state only.
  },
  async persistProducts() {
    // Memory mode intentionally keeps current in-process state only.
  },
  async persistShipments() {
    // Memory mode intentionally keeps current in-process state only.
  },
  async persistLogs() {
    // Memory mode intentionally keeps current in-process state only.
  },
  async mutateCustomerOwnership(input) {
    return mutateCustomerOwnershipMemory(memoryStore, input);
  },
  async reloadOrganizationIdentityTeam() {
    // Memory mode already reads the current in-process identity state.
  },
  async reloadOrganizationIdentityConflictReviewTeam() {
    // Memory mode already reads the current in-process review state.
  },
  async reloadOrganizationRelationsTeam() {
    // Memory mode already reads the current in-process organization facts.
  },
  async reloadProspectCoverageTeam() {
    // Memory mode already reads the current in-process coverage state.
  },
  async convertProspectToLead(input) {
    const coverageSecret =
      process.env.PROSPECT_COVERAGE_MASTER_SECRET
      || process.env.ORGANIZATION_IDENTITY_MASTER_SECRET
      || "";
    return convertProspectToLead(memoryStore, {
      ...input,
      coverageSecret
    });
  },
  async convertProspectToCustomer(input) {
    const coverageSecret =
      process.env.PROSPECT_COVERAGE_MASTER_SECRET
      || process.env.ORGANIZATION_IDENTITY_MASTER_SECRET
      || "";
    return convertProspectToCustomer(memoryStore, {
      ...input,
      coverageSecret
    });
  },
  async applyProspectQualification(input) {
    return applyProspectQualificationCommand(memoryStore, input);
  },
  async reloadProspectQualificationTeam() {
    // Memory mode already reads the current in-process qualification state.
  },
  async readProspectRunFeed(input) {
    return readProspectRunFeedMemory(memoryStore, input);
  },
  async readBarrier(_maxAgeMs?: number) {
    // Memory mode has no asynchronous persistence queue.
  },
  async close() {
    // Memory mode has no external resources.
  }
};

let activeStore: CrmStore = memoryStore;

export function getStore() {
  return activeStore;
}

export function setStore(store: CrmStore) {
  activeStore = store;
}
