// 搜客主线（活动/策略/计划/运行/超级搜索/深挖/市场/服务商/网站发现）
import { ProspectOutreachChannel, ProspectOutreachState, ProspectReplyClassification } from "./outreach.js";
import { ProspectContactEnrichmentAttempt, ProspectContactEvidenceSourceKind, ProspectContactEvidenceVerification, ProspectCoverageClassification, ProspectVerificationReport, TenantProspectQueueState } from "./prospect-qualification.js";

export type ProspectStatus = "preview" | "contactable" | "contacted" | "synced" | "excluded";

export type ProspectStrategySuggestionType =
  | "refine_targeting_keywords"
  | "increase_provider_priority"
  | "decrease_provider_priority"
  | "review_icp_exclusions"
  | "review_icp_weights";

export type ProspectStrategySuggestionStatus =
  | "pending"
  | "accepted"
  | "rejected";

export interface ProspectStrategySuggestion {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  suggestionType: ProspectStrategySuggestionType;
  sampleMetrics: Record<string, unknown>;
  proposedAdjustments: Record<string, unknown>;
  rationale: string;
  reasonCodes: string[];
  sampleFrom: string;
  sampleTo: string;
  payloadHash: string;
  status: ProspectStrategySuggestionStatus;
  reviewedBy: string;
  reviewedAt: string;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderEvidenceSnapshot {
  providerId: string;
  providerRecordId: string;
  officialWebsite: string;
  sourceUrl: string;
  recordType: string;
  fetchedAt: string;
  payloadHash: string;
  evidenceSummary: string;
  matchedFields: string[];
  adapterVersion: string;
  catalogPolicyVersion: string;
  sourceLevel: string;
  fieldAuthority?: Partial<Record<string, ProviderFieldAuthorityLevel>>;
  retentionPolicyRef: string;
}

export type ProspectIdentityAuthorityProvider =
  | "gleif"
  | "companies_house"
  | "sec_edgar"
  | "fr_company_search";

export type ProspectIdentityBootstrapStage =
  | "validation"
  | "campaign"
  | "provider"
  | "identity"
  | "coverage"
  | "binding";

export interface ProspectIdentityBootstrapEvent {
  id: string;
  sequence: number;
  stage: ProspectIdentityBootstrapStage;
  status: "completed" | "failed";
  label: string;
  detail: string;
  createdAt: string;
}

export interface ProspectIdentityBootstrapAttempt {
  id: string;
  version: "prospect-identity-bootstrap-v1";
  requestIdHash: string;
  providerId: ProspectIdentityAuthorityProvider;
  registrationNumber: string;
  normalizedIdentifier: string;
  taskStatus: "running" | "ended";
  outcome:
    | "pending"
    | "linked"
    | "not_found"
    | "identity_conflict"
    | "failed";
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  runId: string;
  sourceCandidateId: string;
  sourceRawRecordId: string;
  sourceHitId: string;
  resolutionId: string;
  conflictId: string;
  organizationId: string;
  tenantProspectId: string;
  errorCode: string;
  errorMessage: string;
  events: ProspectIdentityBootstrapEvent[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string;
}

export type WebsiteProbeStage =
  | "queued"
  | "dns"
  | "robots"
  | "head"
  | "body"
  | "contact_page"
  | "ai_extract"
  | "evidence"
  | "completed"
  | "failed";

export interface WebsiteProbeEvent {
  id: string;
  sequence: number;
  stage: WebsiteProbeStage;
  status: "started" | "completed" | "skipped" | "failed";
  message: string;
  metrics: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface WebsiteProbeEvidence {
  canonicalDomain: string;
  pageTitle: string;
  language: string;
  organizationName: string;
  legalName: string;
  addressCountry: string;
  businessCategory: string;
  publicContactEmail: string;
  publicContactPhones?: string[];
  publicContactNames?: Array<{ name: string; title: string }>;
  aiStructuredContacts?: ExtractedWebsiteContact[];
  sourceUrl: string;
  payloadHash: string;
  observedAt: string;
}

export interface WebsiteProbeAttempt {
  id: string;
  candidateId: string;
  teamId: string;
  ownerId: string;
  domain: string;
  sourceUrl: string;
  purpose: "company_evidence_enrichment";
  accessMode: "controlled_probe";
  policyVersion:
    | "website-probe-policy-v1"
    | "website-probe-policy-v2"
    | "website-probe-policy-v3"
    | "website-probe-policy-v4-foreign-only"
    | "website-probe-policy-v5-foreign-only";
  status: "queued" | "running" | "completed" | "failed";
  outcome:
    | "pending"
    | "evidence_found"
    | "no_evidence"
    | "robots_denied"
    | "unreachable"
    | "policy_blocked"
    | "rate_limited"
    | "circuit_open"
    | "interrupted";
  robotsDecision: "pending" | "allowed" | "denied" | "unavailable";
  httpStatus: number;
  responseBytes: number;
  redirected: boolean;
  evidence: WebsiteProbeEvidence | null;
  events: WebsiteProbeEvent[];
  failureCode: string;
  failureMessage: string;
  startedAt: string;
  completedAt: string;
  createdAt: string;
}

export type ProviderFieldAuthorityLevel =
  | "official"
  | "corroborated"
  | "discovery"
  | "assisted";

export interface ProspectSearchReportSource {
  url: string;
  title: string;
  authenticity:
    | "official"
    | "registry"
    | "reputable_directory"
    | "search_result"
    | "weak";
  verifiedFields: string[];
  finding: string;
}

export interface ProspectSearchReport {
  summary: string;
  sourceAuthenticity:
    | "official_confirmed"
    | "multi_source_supported"
    | "single_source_supported"
    | "weak"
    | "unknown";
  verifiedFields: string[];
  checkedSources: ProspectSearchReportSource[];
  contactFinding: {
    status: "source_confirmed" | "missing" | "conflicting" | "unverified";
    value: string;
    sourceUrl: string;
  };
  nextAction: string;
}

export interface ProspectScoreComponent {
  score: number;
  status: "verified" | "partial" | "unverified" | "blocked";
  reasonCodes: string[];
  evidenceRefs: string[];
}

export interface ProspectScorecard {
  version: "prospect-scorecard-v1";
  generatedAt: string;
  enterpriseConfidence: ProspectScoreComponent;
  icpMatch: ProspectScoreComponent;
  contactReadiness: ProspectScoreComponent;
  actionPriority: ProspectScoreComponent;
  vqa: {
    qualified: boolean;
    reasonCodes: string[];
  };
}

export interface ExtractedWebsiteContact {
  kind: "company" | "person";
  name: string;
  title: string;
  emails: string[];
  phones: string[];
  whatsapp: string[];
  source: string;
  sourceLabel?: string;
  sourceKind?: ProspectContactEvidenceSourceKind;
  confidence?: number;
  verificationStatus?: ProspectContactEvidenceVerification;
  observedAt?: string;
  reasonCodes?: string[];
  evidenceExcerpt?: string;
  corroboratedSources?: Array<{
    sourceId: string;
    sourceLabel: string;
    evidenceUrl: string;
  }>;
  evidenceUrl: string;
}

export interface ProspectWebsiteDiscoveryCandidate {
  website: string;
  title: string;
  score: number;
  reasons: string[];
}

export interface ProspectWebsiteDiscoveryEvent {
  id: string;
  stage: "queued" | "source" | "search" | "ranking" | "completed" | "failed";
  status: "started" | "completed" | "failed";
  message: string;
  createdAt: string;
}

export interface ProspectWebsiteDiscoveryAttempt {
  id: string;
  runId: string;
  candidateId: string;
  teamId: string;
  ownerId: string;
  providerId: string;
  status: "completed" | "failed";
  outcome:
    | "source_provided"
    | "discovered"
    | "not_found"
    | "provider_unavailable"
    | "provider_failed";
  query: string;
  selectedWebsite: string;
  reasonCode: string;
  reason: string;
  candidates: ProspectWebsiteDiscoveryCandidate[];
  events: ProspectWebsiteDiscoveryEvent[];
  createdAt: string;
  completedAt: string;
}

export interface WebsiteOpportunity {
  id: string;
  company: string;
  business: string;
  country: string;
  website: string;
  contact: string;
  contactInfo: string;
  description: string;
  ownerId: string;
  teamId: string;
  status: ProspectStatus;
  createdAt: string;
  customerId?: string;
  dealId?: string;
  leadId?: string;
  parseMode?: "rule" | "ai" | "fallback" | "reference";
  source?: string;
  sourceLabel?: string;
  sourceEvidence?: ProviderEvidenceSnapshot[];
  verificationReport?: ProspectVerificationReport;
  searchReport?: ProspectSearchReport;
  scorecard?: ProspectScorecard;
  confidence?: number;
  lastDevelopmentEmailAt?: string;
  lastDevelopmentEmailSubject?: string;
  lastDevelopmentEmailTo?: string;
  verifiedAt?: string;
  statusChangedAt?: string;
  excludedReason?: string;
  shortlistedAt?: string;
  shortlistedBy?: string;
  shortlistSourceRunId?: string;
  tenantProspectId?: string;
  organizationId?: string;
  coverageClassification?: ProspectCoverageClassification;
  coverageQueueState?: TenantProspectQueueState;
  coverageReasonCode?: string;
  lastTouchpointAt?: string;
  lastTouchpointChannel?: ProspectOutreachChannel;
  lastReplyClassification?: ProspectReplyClassification;
  nextFollowAt?: string;
  outreachState?: ProspectOutreachState;
  lastOpenedAt?: string;
  lastClickedAt?: string;
  openCount?: number;
  clickCount?: number;
  invalidContactChannels?: ProspectOutreachChannel[];
  websiteProbeAttempts?: WebsiteProbeAttempt[];
  websiteDiscoveryAttempts?: ProspectWebsiteDiscoveryAttempt[];
  identityBootstrapAttempts?: ProspectIdentityBootstrapAttempt[];
  extractedContacts?: ExtractedWebsiteContact[];
  contactEnrichmentAttempts?: ProspectContactEnrichmentAttempt[];
}

export type ProviderAccessMode = "api" | "bulk_file" | "website_controlled" | "manual_assisted" | "disabled";

export interface ProviderCatalogItem {
  id: string;
  code: string;
  name: string;
  category: string;
  sourceLevel: string;
  accessMode: ProviderAccessMode;
  baseUrl: string;
  officialDocsUrl: string;
  capabilities: string[];
  allowedFields: string[];
  fieldAuthority?: Record<string, ProviderFieldAuthorityLevel>;
  licensePolicy: Record<string, unknown>;
  defaultRatePolicy: Record<string, unknown>;
  retentionPolicy: Record<string, unknown>;
  status: "active" | "review" | "disabled";
  version: string;
  reviewedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderConnection {
  id: string;
  providerId: string;
  scope: "personal" | "team" | "platform";
  credentialRef: string;
  configurationEncrypted: string;
  status: "active" | "disabled" | "error";
  quotaPolicy: Record<string, unknown>;
  budgetPolicy: Record<string, unknown>;
  lastHealthAt: string;
  lastHealthStatus: "untested" | "passed" | "failed";
  lastErrorCode: string;
  lastHealthMessage: string;
  usage: string;
  ownerId: string;
  teamId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderResponseCache {
  id: string;
  providerId: string;
  providerVersion: string;
  requestFingerprint: string;
  payloadEncrypted: string;
  payloadHash: string;
  fetchedAt: string;
  expiresAt: string;
  licenseScope: string;
  status: "active" | "invalid";
}

export interface ProviderRequestLog {
  id: string;
  teamId: string;
  ownerId: string;
  providerId: string;
  connectionId: string;
  runId: string;
  runShardId: string;
  requestFingerprint: string;
  endpointCode: string;
  httpStatus: number;
  attempt: number;
  quotaUnits: number;
  costAmount: number;
  currency: string;
  durationMs: number;
  responseSize: number;
  errorCode: string;
  requestedAt: string;
}

export interface MarketTradeObservation {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  providerId: string;
  reporterCountry: string;
  partnerCountry: string;
  reporterCode: string;
  partnerCode: string;
  tradeFlow: "IMPORT" | "EXPORT";
  classification: string;
  commodityCode: string;
  commodityDescription: string;
  period: string;
  tradeValueUsd: number | null;
  netWeightKg: number | null;
  quantity: number | null;
  quantityUnit: string;
  isAggregate: boolean;
  suppressed: boolean;
  statusFlags: string[];
  rawRecordId: string;
  payloadHash: string;
  adapterVersion: string;
  sourceRevision: string;
  observedAt: string;
  createdAt: string;
}

export type ProspectCampaignStatus =
  | "draft"
  | "active"
  | "paused"
  | "completed"
  | "archived";

export interface ProspectCampaignVersionSnapshot {
  goal: string;
  products: string[];
  markets: string[];
  customerTypes: string[];
  applicationScenarios: string[];
  icpRules: string[];
  exclusionRules: string[];
  sourceProviderIds: string[];
}

export interface ProspectCampaign {
  id: string;
  teamId: string;
  ownerId: string;
  name: string;
  status: ProspectCampaignStatus;
  currentVersion: number;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string;
}

export interface ProspectCampaignVersion {
  id: string;
  teamId: string;
  campaignId: string;
  version: number;
  snapshot: ProspectCampaignVersionSnapshot;
  contentHash: string;
  changeSummary: string;
  createdBy: string;
  createdAt: string;
}

export type ProspectCampaignEventType =
  | "created"
  | "updated"
  | "owner_transferred"
  | "strategy_created"
  | "version_created"
  | "status_changed";

export interface ProspectCampaignEvent {
  id: string;
  teamId: string;
  campaignId: string;
  eventType: ProspectCampaignEventType;
  actorId: string;
  requestId: string;
  fromStatus: ProspectCampaignStatus | "";
  toStatus: ProspectCampaignStatus | "";
  fromOwnerId: string;
  toOwnerId: string;
  fromVersion: number;
  toVersion: number;
  revision: number;
  reason: string;
  createdAt: string;
}

export type ProspectStrategyStatus = "draft" | "approved" | "disabled";

export interface ProspectStrategyQuery {
  keywordMode: "campaign_products" | "specific";
  positiveKeywords: string[];
  synonyms: string[];
  industryTerms: string[];
  purchaseScenarioTerms: string[];
  countryMode: "campaign_markets" | "global" | "specific";
  countries: string[];
  languages: string[];
  customerTypeMode: "campaign_customer_types" | "all" | "specific";
  customerTypes: string[];
  exclusionKeywords: string[];
  exclusionDomains: string[];
  timeWindow: {
    mode: "all" | "fixed";
    from: string;
    to: string;
  };
}

export interface ProspectStrategyProviderPlanItem {
  providerId: string;
  priority: number;
  pageLimit: number;
  resultLimit: number;
  budgetLimit: number | null;
  currency: string;
}

export interface ProspectStrategy {
  id: string;
  teamId: string;
  campaignId: string;
  campaignVersion: number;
  name: string;
  status: ProspectStrategyStatus;
  revision: number;
  query: ProspectStrategyQuery;
  providerPlan: ProspectStrategyProviderPlanItem[];
  queryFingerprint: string;
  fingerprintVersion: "v1";
  ownerId: string;
  createdBy: string;
  approvedBy: string;
  approvedAt: string;
  disabledBy: string;
  disabledAt: string;
  disableReason: string;
  createdAt: string;
  updatedAt: string;
}

export type ProspectStrategyEventType =
  | "created"
  | "updated"
  | "approved"
  | "disabled"
  | "owner_transferred";

export interface ProspectStrategyEvent {
  id: string;
  teamId: string;
  campaignId: string;
  strategyId: string;
  eventType: ProspectStrategyEventType;
  actorId: string;
  requestId: string;
  fromStatus: ProspectStrategyStatus | "";
  toStatus: ProspectStrategyStatus;
  fromRevision: number;
  toRevision: number;
  reason: string;
  createdAt: string;
}

export type ProspectScheduleFrequency = "daily" | "weekly" | "monthly";

export type ProspectScheduleStatus = "active" | "paused";

export interface ProspectSchedule {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  frequency: ProspectScheduleFrequency;
  status: ProspectScheduleStatus;
  timezone: string;
  nextRunAt: string;
  lastRunAt: string;
  lastRunId: string;
  lastPlannedAt: string;
  lastFailureCode: string;
  lastFailureReason: string;
  recurringCostApproved: boolean;
  revision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ProspectSearchRunStatus =
  | "queued"
  | "running"
  | "pause_requested"
  | "paused"
  | "cancel_requested"
  | "cancelled"
  | "succeeded"
  | "succeeded_empty"
  | "partial_success"
  | "failed";

export type ProspectRunShardStatus =
  | "queued"
  | "running"
  | "retry_scheduled"
  | "pause_requested"
  | "paused"
  | "cancel_requested"
  | "cancelled"
  | "succeeded"
  | "succeeded_empty"
  | "partial_success"
  | "failed";

export interface ProspectResolvedQuerySnapshot {
  positiveKeywords: string[];
  synonyms: string[];
  industryTerms: string[];
  purchaseScenarioTerms: string[];
  countries: string[];
  languages: string[];
  customerTypes: string[];
  exclusionKeywords: string[];
  exclusionDomains: string[];
  timeWindow: {
    mode: "all" | "fixed";
    from: string;
    to: string;
  };
}

export interface ProspectRunProviderSnapshot {
  providerCode: string;
  position: number;
  priority: number;
  pageLimit: number;
  resultLimit: number;
  budgetLimit: number | null;
  currency: string;
  adapterVersion: string;
  contractVersion: string;
  catalogVersion: string;
  capabilities: string[];
  accessMode: ProviderAccessMode;
}

export interface ProspectSearchQueryPlanMetadata {
  source: "super_search";
  plannerVersion: string;
  missionId: string;
  roundNo: number;
  theme: string;
  planningMode?: "rules" | "ai_enhanced";
  fingerprint: string;
  providerQueriesFingerprint?: string;
}

export interface ProspectSearchQueryCell {
  market: string;
  language: string;
  customerType: string;
  queryTheme: string;
  providerId: string;
  queryText: string;
  fingerprint: string;
  status: "planned" | "succeeded" | "succeeded_empty" | "partial_success" | "failed" | "cancelled";
  rawCount?: number;
  invalidCount?: number;
  duplicateCount?: number;
  candidateCount?: number;
  costAmount?: number;
  costUnknownCount?: number;
  currency?: string;
  errorCode?: string;
  errorMessage?: string;
  completedAt?: string;
}

export interface ProspectRunExecutionSnapshot {
  contractVersion: "search_run_control_plane_v1";
  /**
   * Total accepted-result target for the run. Optional for backwards
   * compatibility with snapshots created before global quota scheduling.
   */
  globalResultLimit?: number;
  campaign: {
    id: string;
    name: string;
    version: number;
    contentHash: string;
    snapshot: ProspectCampaignVersionSnapshot;
  };
  strategy: {
    id: string;
    name: string;
    revision: number;
    fingerprintVersion: "v1";
    queryFingerprint: string;
    query: ProspectStrategyQuery;
  };
  resolvedQuery: ProspectResolvedQuerySnapshot;
  providerResolvedQueries?: Record<string, ProspectResolvedQuerySnapshot>;
  queryPlan?: ProspectSearchQueryPlanMetadata;
  providerPlan: ProspectRunProviderSnapshot[];
}

export interface ProspectSearchRun {
  id: string;
  teamId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  ownerId: string;
  status: ProspectSearchRunStatus;
  revision: number;
  executionEpoch: number;
  operationCode: "create_search_run_v1";
  idempotencyKeyHash: string;
  requestHash: string;
  queryFingerprint: string;
  executionSnapshot: ProspectRunExecutionSnapshot;
  executionSnapshotHash: string;
  queueBridgeVersion: "v1" | null;
  parentRunId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  pausedAt: string;
  cancelledAt: string;
}

export type ProspectSuperSearchStatus =
  | "queued"
  | "running"
  | "paused"
  | "cancelled"
  | "succeeded"
  | "partial_success"
  | "failed";

export type ProspectSuperSearchDepth = "balanced" | "deep" | "extreme";

export type ProspectDeepMiningRelationType =
  | "parent_subsidiary"
  | "brand_distributor"
  | "buyer_supplier"
  | "project_owner_contractor"
  | "procurement_award"
  | "certified_partner"
  | "regional_representative"
  | "contact_channel"
  | "related_company";

export interface ProspectDeepMiningEvidence {
  id: string;
  nodeId: string;
  candidateId: string;
  providerId: string;
  sourceUrl: string;
  summary: string;
  queryText: string;
  authority: ProviderFieldAuthorityLevel;
  observedAt: string;
  payloadHash: string;
}

export interface ProspectDeepMiningNode {
  id: string;
  rootCandidateId: string;
  candidateId: string;
  parentNodeId: string;
  company: string;
  country: string;
  website: string;
  depth: number;
  evidenceIds: string[];
  enterpriseVerificationScore: number;
  contactReadinessScore: number;
  actionPriorityScore: number;
  verificationStatus: "unverified" | "partial" | "verified" | "blocked";
  conflict: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProspectDeepMiningEdge {
  id: string;
  rootCandidateId: string;
  fromNodeId: string;
  toNodeId: string;
  relationType: ProspectDeepMiningRelationType;
  confidence: number;
  evidenceIds: string[];
  sourceUrls: string[];
  verified: boolean;
  conflict: boolean;
  createdAt: string;
}

export interface ProspectDeepMiningTask {
  id: string;
  rootCandidateId: string;
  candidateId: string;
  nodeId: string;
  parentNodeId: string;
  depth: number;
  status: "queued" | "searching" | "verifying" | "completed" | "failed" | "stopped";
  runId: string;
  roundNo: number;
  websiteProbeAttemptId: string;
  queryText: string;
  newNodeCount: number;
  evidenceCount: number;
  duplicateCount: number;
  stopReason: string;
  createdAt: string;
  startedAt: string;
  completedAt: string;
}

export interface ProspectDeepMiningState {
  version: "prospect-deep-mining-v1";
  status: "queued" | "searching" | "verifying" | "completed" | "failed";
  maxDepth: number;
  maxRootCandidates: number;
  maxQueries: number;
  maxWebsiteProbes: number;
  queriesUsed: number;
  websiteProbesUsed: number;
  activeTaskId: string;
  tasks: ProspectDeepMiningTask[];
  nodes: ProspectDeepMiningNode[];
  edges: ProspectDeepMiningEdge[];
  evidence: ProspectDeepMiningEvidence[];
  summary: {
    rootCandidateCount: number;
    researchedCandidateCount: number;
    relationCount: number;
    evidenceCount: number;
    verifiedCompanyCount: number;
    contactReadyCount: number;
    researchReadyCount: number;
    stoppedTaskCount: number;
  };
  stopReason: string;
  startedAt: string;
  endedAt: string;
}

export interface ProspectSuperSearchMission {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  strategyId: string;
  status: ProspectSuperSearchStatus;
  targetCandidateCount: number;
  maxDurationMinutes: number;
  depth: ProspectSuperSearchDepth;
  maxRounds: number;
  costLimit: number;
  currency: string;
  aiMode: "auto" | "off";
  currentRound: number;
  currentRunId: string;
  totalCost: number;
  rawCount: number;
  uniqueCount: number;
  candidateCount: number;
  reviewReadyCount?: number;
  vqaCount?: number;
  pendingCount: number;
  filteredCount: number;
  revision: number;
  startedAt: string;
  deadlineAt: string;
  stopReason: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  deepMining?: ProspectDeepMiningState;
}

export interface ProspectSuperSearchRound {
  id: string;
  missionId: string;
  teamId: string;
  ownerId: string;
  roundNo: number;
  roundKind?: "discovery" | "deep_mining";
  focusCandidateId?: string;
  focusNodeId?: string;
  miningDepth?: number;
  runId: string;
  queryPlanSnapshot: ProspectResolvedQuerySnapshot;
  plannerVersion?: string;
  planningMode?: "rules" | "ai_enhanced";
  queryTheme?: string;
  queryPlanFingerprint?: string;
  coverageGaps?: string[];
  queryCells?: ProspectSearchQueryCell[];
  rawCount: number;
  uniqueCount: number;
  candidateCount: number;
  reviewReadyCount?: number;
  vqaCount?: number;
  duplicateCount: number;
  filteredCount: number;
  pendingCount: number;
  duplicateRate: number;
  yieldRate: number;
  cost: number;
  costUnknownCount?: number;
  costIntegrityStatus?: "complete" | "unknown" | "currency_mismatch";
  decision: "pending" | "continue" | "converged" | "limit_reached" | "manual_stop" | "failed";
  decisionReason: string;
  createdAt: string;
  completedAt: string;
}

export interface ProspectSuperSearchEvent {
  id: string;
  missionId: string;
  teamId: string;
  ownerId: string;
  sequence: number;
  type: "created" | "round_started" | "round_completed" | "paused" | "resumed" | "cancelled" | "completed" | "failed"
    | "ai_planning_started" | "ai_planning_completed" | "ai_planning_fallback"
    | "deep_mining_started" | "deep_query_started" | "deep_evidence_found"
    | "deep_relation_found" | "deep_probe_queued" | "deep_probe_completed"
    | "deep_candidate_converged" | "deep_mining_completed";
  message: string;
  metadata?: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface ProspectRunShard {
  id: string;
  teamId: string;
  runId: string;
  providerCode: string;
  position: number;
  status: ProspectRunShardStatus;
  pageLimit: number;
  resultLimit: number;
  budgetLimit: number | null;
  currency: string;
  adapterVersion: string;
  contractVersion: string;
  catalogVersion: string;
  capabilities: string[];
  accessMode: ProviderAccessMode;
  hasCursor: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ProspectRunEventType =
  | "created"
  | "started"
  | "pause_requested"
  | "paused"
  | "resumed"
  | "cancel_requested"
  | "cancelled"
  | "completed"
  | "failed";

export interface ProspectRunEvent {
  id: string;
  teamId: string;
  runId: string;
  sequence: number;
  eventType: ProspectRunEventType;
  actorId: string;
  requestId: string;
  fromStatus: ProspectSearchRunStatus | "";
  toStatus: ProspectSearchRunStatus;
  fromRevision: number;
  toRevision: number;
  reason: string;
  createdAt: string;
}

export interface ProspectRunQueueParentBinding {
  id: string;
  teamId: string;
  runId: string;
  ownerId: string;
  jobId: string;
  jobType: "prospect.orchestrate";
  parentJobId: "";
  bridgeVersion: "v1";
  executionSnapshotHash: string;
  bindingHash: string;
  createdAt: string;
}

export interface ProspectRunQueueChildBinding {
  id: string;
  teamId: string;
  runId: string;
  shardId: string;
  ownerId: string;
  jobId: string;
  jobType: "prospect.provider.fetch";
  parentJobId: string;
  bridgeVersion: "v1";
  executionSnapshotHash: string;
  bindingHash: string;
  createdAt: string;
}

export type ProspectProviderAccountingProvenance =
  | "unknown"
  | "estimated"
  | "provider_reported"
  | "portal_export"
  | "invoice_confirmed";

export interface ProspectCandidateProcessingState {
  hitId: string;
  teamId: string;
  ownerId: string;
  runId: string;
  ledgerId: string;
  status: "completed" | "rejected";
  failureCode: string;
  candidateId?: string;
  sourceRecordId?: string;
  sourceCompany?: string;
  sourceCountry?: string;
  sourceDomain?: string;
  processedAt: string;
  updatedAt: string;
}

export type MarketOpportunityBatchStatus =
  | "metrics_ready"
  | "partial"
  | "insufficient_data";

export type MarketOpportunitySnapshotStatus =
  | "metrics_ready"
  | "insufficient_data";

export interface MarketOpportunityEvidence {
  observationId: string;
  payloadHash: string;
  providerId: string;
  adapterVersion: string;
  sourceRevision: string;
  period: string;
  reporterCountry: string;
  reporterCode: string;
  partnerCountry: string;
  partnerCode: string;
  tradeFlow: "IMPORT";
  classification: string;
  commodityCode: string;
  tradeValueUsd: number | null;
  suppressed: boolean;
  statusFlags: string[];
}

export interface MarketOpportunityValuePoint {
  period: string;
  tradeValueUsd: number;
  evidence: MarketOpportunityEvidence;
}

export interface MarketOpportunityRateChange {
  fromPeriod: string;
  toPeriod: string;
  value: number | null;
  reason: string;
}

export interface MarketOpportunityMetrics {
  metricVersion: "market_opportunity_facts_v1";
  reportedImportValueSeries: MarketOpportunityValuePoint[];
  yoyChanges: MarketOpportunityRateChange[];
  twoYearCagr: number | null;
  twoYearCagrReason: string;
  chinaMainlandSupplyShare: number | null;
  chinaMainlandSupplyShareReason: string;
  chinaMainlandEvidence: MarketOpportunityEvidence | null;
}

export interface MarketOpportunityBatch {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  providerId: "un_comtrade";
  datasetFingerprint: string;
  policyVersion: "market_opportunity_facts_v1";
  status: MarketOpportunityBatchStatus;
  emptyReason: string;
  candidateCount: number;
  readyCount: number;
  comparisonPeriods: string[];
  firstTriggerJobId: string;
  observationCutoffAt: string | null;
  createdAt: string;
}

export interface MarketOpportunitySnapshot {
  id: string;
  batchId: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  providerId: "un_comtrade";
  reporterCountry: string;
  reporterCode: string;
  classification: string;
  commodityCode: string;
  commodityDescription: string;
  comparisonPeriod: string;
  snapshotStatus: MarketOpportunitySnapshotStatus;
  insufficiencyReasons: string[];
  metrics: MarketOpportunityMetrics;
  marketScore: number | null;
  growthScore: number | null;
  chinaSupplyScore: number | null;
  createdAt: string;
}

export interface MarketOpportunityCalculationEvent {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  triggerJobId: string;
  batchId: string;
  datasetFingerprint: string;
  policyVersion: "market_opportunity_facts_v1";
  outcome: MarketOpportunityBatchStatus;
  reusedBatch: boolean;
  sequence: number;
  calculatedAt: string;
}
