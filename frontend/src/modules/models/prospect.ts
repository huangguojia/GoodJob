/**
 * 领域模型 · 搜客、背调与站点探测
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import type { LeadProviderStatus } from "./lead";

export type ProspectOutreachChannel = "email" | "whatsapp" | "call";

export type ProspectReplyClassification =
  | "clear_demand"
  | "interested_nurture"
  | "referral"
  | "no_current_demand"
  | "rejected"
  | "unsubscribed"
  | "bounced"
  | "auto_unknown";

export interface ProspectTouchpoint {
  id: string;
  channel: ProspectOutreachChannel;
  direction: "outbound" | "inbound";
  contactValue: string;
  subject: string;
  content: string;
  replyClassification?: ProspectReplyClassification;
  occurredAt: string;
}

export interface ProspectPerformance {
  scope: {
    teamId: string;
    ownerId: string;
  };
  metrics: {
    candidates: number;
    contacted: number;
    validReplies: number;
    validReplyRate: number;
    leads: number;
    customers: number;
    deals: number;
    won: number;
    lost: number;
    wonRevenue: Array<{ currency: string; amount: number }>;
    pendingSuggestions: number;
  };
}

export type ProspectStrategySuggestionType =
  | "refine_targeting_keywords"
  | "increase_provider_priority"
  | "decrease_provider_priority"
  | "review_icp_exclusions"
  | "review_icp_weights";

export interface ProspectStrategySuggestion {
  id: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  suggestionType: ProspectStrategySuggestionType;
  sampleMetrics: Record<string, unknown>;
  proposedAdjustments: Record<string, unknown>;
  rationale: string;
  status: "pending" | "accepted" | "rejected";
  sampleFrom: string;
  sampleTo: string;
  createdAt: string;
}

export type WebsiteProbeStage = "queued" | "dns" | "robots" | "head" | "body" | "contact_page" | "ai_extract" | "evidence" | "completed" | "failed";

export interface WebsiteProbeEvent {
  id: string;
  sequence: number;
  stage: WebsiteProbeStage;
  status: "started" | "completed" | "skipped" | "failed";
  message: string;
  metrics: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export interface WebsiteProbeAttempt {
  id: string;
  candidateId: string;
  domain: string;
  sourceUrl: string;
  purpose: "company_evidence_enrichment";
  accessMode: "controlled_probe";
  policyVersion: "website-probe-policy-v1" | "website-probe-policy-v2" | "website-probe-policy-v3" | "website-probe-policy-v4-foreign-only";
  status: "queued" | "running" | "completed" | "failed";
  outcome: "pending" | "evidence_found" | "no_evidence" | "robots_denied" | "unreachable" | "policy_blocked" | "rate_limited" | "circuit_open" | "interrupted";
  robotsDecision: "pending" | "allowed" | "denied" | "unavailable";
  httpStatus: number;
  responseBytes: number;
  redirected: boolean;
  evidence: null | {
    canonicalDomain: string;
    pageTitle: string;
    language: string;
    organizationName: string;
    legalName: string;
    addressCountry: string;
    businessCategory: string;
    publicContactEmail?: string;
    publicContactPhones?: string[];
    publicContactNames?: Array<{ name: string; title: string }>;
    sourceUrl: string;
    payloadHash: string;
    observedAt: string;
  };
  events: WebsiteProbeEvent[];
  failureCode: string;
  failureMessage: string;
  startedAt: string;
  completedAt: string;
  createdAt: string;
}

export type ProspectIdentityAuthorityProvider = "gleif" | "companies_house" | "sec_edgar" | "fr_company_search";

interface ProspectIdentityBootstrapEvent {
  id: string;
  sequence: number;
  stage: "validation" | "campaign" | "provider" | "identity" | "coverage" | "binding";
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
  outcome: "pending" | "linked" | "not_found" | "identity_conflict" | "failed";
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

export interface ProspectIdentityBootstrapProviderGuide {
  id: ProspectIdentityAuthorityProvider;
  name: string;
  jurisdiction: string;
  market: string;
  identifierLabel: string;
  example: string;
  profileCode: string;
  scheme: string;
  requiresKey: boolean;
  credentialKind: "none" | "api_key" | "fair_access_user_agent";
  setupNote: string;
  catalogStatus: string;
  docsUrl: string;
  runtime: LeadProviderStatus | null;
}

export interface ProspectIdentityBootstrapView {
  candidateId: string;
  formallyResolved: boolean;
  providers: ProspectIdentityBootstrapProviderGuide[];
  attempts: ProspectIdentityBootstrapAttempt[];
}

export interface ProspectIdentityBootstrapProgress {
  status: string;
  terminal: boolean;
  progress: number;
  currentAction: string;
  sourceCount: number;
  settledSources: number;
  candidateCount: number;
  verifiedCount: number;
  filteredCount: number;
  candidates: Array<{
    id: string;
    company: string;
    country: string;
    website: string;
    source: string;
    verificationLevel: string;
  }>;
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
  status: "preview" | "contactable" | "contacted" | "synced" | "excluded";
  researchRunning?: boolean;
  createdAt: string;
  customerId?: string;
  dealId?: string;
  leadId?: string;
  parseMode?: "rule" | "ai" | "fallback" | "reference";
  source?: string;
  sourceLabel?: string;
  sourceEvidence?: Array<{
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
    fieldAuthority?: Record<string, "official" | "corroborated" | "discovery" | "assisted">;
    retentionPolicyRef: string;
  }>;
  searchReport?: {
    summary: string;
    sourceAuthenticity: "official_confirmed" | "multi_source_supported" | "single_source_supported" | "weak" | "unknown";
    verifiedFields: string[];
    checkedSources: Array<{
      url: string;
      title: string;
      authenticity: "official" | "registry" | "reputable_directory" | "search_result" | "weak";
      verifiedFields: string[];
      finding: string;
    }>;
    contactFinding: {
      status: "source_confirmed" | "missing" | "conflicting" | "unverified";
      value: string;
      sourceUrl: string;
    };
    nextAction: string;
  };
  verificationReport?: {
    level: "L0" | "L1" | "L2" | "L3" | "L4" | "L5";
    levelLabel: string;
    conclusion: string;
    generatedAt: string;
    crawlerFree: boolean;
    accessMode: "reference_only" | "controlled_probe";
    checks: Array<{
      code: string;
      label: string;
      status: "passed" | "partial" | "unverified" | "manual_required";
      summary: string;
      source: string;
      checkedAt: string;
    }>;
  };
  scorecard?: {
    version: "prospect-scorecard-v1";
    generatedAt: string;
    enterpriseConfidence: ProspectScoreComponentApi;
    icpMatch: ProspectScoreComponentApi;
    contactReadiness: ProspectScoreComponentApi;
    actionPriority: ProspectScoreComponentApi;
    vqa: { qualified: boolean; reasonCodes: string[] };
  };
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
  coverageClassification?: string;
  coverageQueueState?: string;
  coverageReasonCode?: string;
  lastTouchpointAt?: string;
  lastTouchpointChannel?: ProspectOutreachChannel;
  lastReplyClassification?: ProspectReplyClassification;
  nextFollowAt?: string;
  outreachState?: "uncontacted" | "awaiting_reply" | "replied" | "suppressed" | "contact_invalid";
  invalidContactChannels?: ProspectOutreachChannel[];
  websiteProbeAttempts?: WebsiteProbeAttempt[];
  websiteDiscoveryAttempts?: Array<{
    id: string;
    runId: string;
    providerId: string;
    status: "completed" | "failed";
    outcome: "source_provided" | "discovered" | "not_found" | "provider_unavailable" | "provider_failed";
    selectedWebsite: string;
    reasonCode: string;
    reason: string;
    candidates: Array<{ website: string; title: string; score: number; reasons: string[] }>;
    events: Array<{ id: string; stage: string; status: string; message: string; createdAt: string }>;
    createdAt: string;
    completedAt: string;
  }>;
  identityBootstrapAttempts?: ProspectIdentityBootstrapAttempt[];
  extractedContacts?: Array<{
    kind: "company" | "person";
    name: string;
    title: string;
    emails: string[];
    phones: string[];
    whatsapp: string[];
    source: string;
    sourceLabel?: string;
    sourceKind?: "source_record" | "contact_provider" | "web_search" | "official_website" | "local_runner" | "manual";
    confidence?: number;
    verificationStatus?: "verified" | "source_confirmed" | "syntax_valid" | "unverified";
    observedAt?: string;
    reasonCodes?: string[];
    evidenceExcerpt?: string;
    corroboratedSources?: Array<{ sourceId: string; sourceLabel: string; evidenceUrl: string }>;
    evidenceUrl: string;
  }>;
  contactEnrichmentAttempts?: Array<{
    id: string;
    runId: string;
    status: "queued" | "running" | "completed" | "partial" | "failed";
    sources: Array<{
      id: string;
      sourceId: string;
      sourceLabel: string;
      sourceKind: "source_record" | "contact_provider" | "web_search" | "official_website" | "local_runner" | "manual";
      status: "queued" | "running" | "completed" | "failed" | "blocked" | "skipped";
      outcome: "pending" | "contact_found" | "no_contact" | "not_needed" | "not_configured" | "policy_blocked" | "timed_out" | "provider_failed";
      contactCount: number;
      message: string;
      errorCode?: string;
      retryable?: boolean;
      retryAfterAt?: string | null;
      suggestion?: string;
      taskId?: string;
      evidenceUrls?: string[];
      startedAt: string;
      completedAt: string;
    }>;
    recommendedContact: null | {
      contactName: string;
      contactTitle: string;
      channelType: "email" | "phone" | "whatsapp";
      channelValue: string;
      sourceId: string;
      sourceLabel: string;
      confidence: number;
      verificationStatus: "verified" | "source_confirmed" | "syntax_valid" | "unverified";
      reason: string;
    };
    contactCount: number;
    summary: string;
    deadlineAt?: string;
    lastProgressAt?: string;
    createdAt: string;
    startedAt: string;
    completedAt: string;
  }>;
  /** 发信资格灯：可发信 / 缺邮箱 / 已抑制（附原始原因码）。由 /api/tools/website-opportunities 下发。 */
  emailEligibility?: {
    ready: boolean;
    state: "ready" | "missing_email" | "blocked";
    label: string;
    code: string;
    message: string;
    recipient: string;
  };
  selected?: boolean;
  ownerId?: string;
  teamId?: string;
}

export interface ProspectQualificationViewApi {
  candidateId: string;
  prospectId: string;
  organizationId: string;
  campaign: null | {
    runId: string;
    campaignId: string;
    campaignVersion: number;
    campaignName: string;
    campaignSnapshot: {
      goal: string;
      products: string[];
      markets: string[];
      customerTypes: string[];
      applicationScenarios: string[];
      icpRules: string[];
      exclusionRules: string[];
      sourceProviderIds: string[];
    };
  };
  blockers: string[];
  qualification: null | {
    evidence: Array<{ id: string; field: string; sourceType: string; providerCode: string; sourceRef: string; observedAt: string; expiresAt: string }>;
    companyVerification: null | { id: string; status: string; reviewStatus: string; reasonCodes: string[]; validUntil: string; createdAt: string };
    icpPolicies: Array<{ id: string; campaignId: string; campaignVersion: number }>;
    icpAssessments: Array<{ id: string; totalScore: number; result: string; reviewStatus: string; hardGateReasonCodes: string[]; createdAt: string }>;
    contacts: Array<{ id: string; contactType: string; name: string; department: string; title: string }>;
    channels: Array<{ id: string; contactId: string; channelType: "email" | "phone" | "whatsapp" | "website_form"; value: string; sourceEvidenceId: string; createdAt: string }>;
    contactVerifications: Array<{ id: string; channelId: string; status: string; providerCode: string; reasonCode: string; verifiedAt: string; expiresAt: string; createdAt: string }>;
    suppressions: Array<{ id: string; scope: string; action: string; reasonCode: string; effectiveAt: string; expiresAt: string }>;
    contactabilityDecisions: Array<{ id: string; channelId: string; status: string; reasonCodes: string[]; approvedAt: string; createdAt: string }>;
  };
  approvedDecision: null | { id: string; channelId: string; status: string; approvedAt: string };
  approvedChannel: null | { id: string; channelType: "email" | "phone" | "whatsapp" | "website_form"; value: string };
  scorecard?: WebsiteOpportunity["scorecard"];
  stageCurrency: {
    company: boolean;
    icp: boolean;
    channel: boolean;
    contactability: boolean;
  };
  vqaQualified: boolean;
  nextStep: "resolve_identity" | "resolve_campaign" | "verify_company" | "assess_icp" | "approve_icp" | "verify_channel" | "evaluate_contactability" | "approve_contactability" | "ready";
}

export interface ProspectScoreComponentApi {
  score: number;
  status: "verified" | "partial" | "unverified" | "blocked";
  reasonCodes: string[];
  evidenceRefs: string[];
}

export interface OrganizationIdentityConflictItem {
  id: string;
  conflictType:
    | "identifier_split"
    | "identifier_slot_conflict"
    | "binding_conflict";
  createdAt: string;
  effectiveStatus: "open" | "resolved";
  revision: number;
  etag: string;
  identifierCount: number;
  candidateCount: number;
  organizations: Array<{
    id: string;
    name: string;
    canonicalOrganizationId: string;
  }>;
  review: {
    action: "keep_separate" | "merge";
    canonicalOrganizationId: string;
    note: string;
    reviewedBy: string;
    reviewedByName: string;
    createdAt: string;
  } | null;
}

export interface ProspectAssignee {
  id: string;
  name: string;
  role: string;
  teamId: string;
}

export interface ProspectPendingCandidatePreview {
  hitId: string;
  runId: string;
  providerCode: string;
  company: string;
  country: string;
  business: string;
  website: string;
  contact: string;
  contactInfo: string;
  evidenceSummary: string;
  sourceUrl: string;
  fetchedAt: string;
  previewError: string;
}

export interface ProspectRunProcessPhase {
  id: string;
  name: string;
  status: "pending" | "running" | "succeeded" | "partial" | "failed" | "blocked";
  result: string;
}

export interface ProspectRunFailureReport {
  stage: string;
  errorCode: string;
  errorMessage: string;
  httpStatus: number | null;
  providerOutcomeCode: string;
  retryable: boolean;
  retryAfterAt: string;
  occurredAt: string;
}

export interface ProspectRunCleaningReport {
  summary: {
    providerRawCount: number;
    providerInvalidCount: number;
    providerDuplicateCount: number;
    pipelineHitCount: number;
    processedCount: number;
    pendingCount: number;
    rejectedCount: number;
    suppressedCount: number;
    mergedCount: number;
    candidateCount: number;
    websiteResolvedCount?: number;
    websiteDiscoveredCount?: number;
    websiteDiscoveryFailedCount?: number;
    websiteDiscoveryPendingCount?: number;
  };
  stages: Array<{
    id: string;
    name: string;
    input: number;
    output: number;
    removed: number;
    result: string;
  }>;
  reasons: Array<{ code: string; label: string; count: number }>;
  sources: Array<{
    providerCode: string;
    rawCount: number;
    invalidCount: number;
    duplicateCount: number;
    processedCount: number;
    rejectedCount: number;
    candidateCount: number;
  }>;
  records: Array<{
    hitId: string;
    providerCode: string;
    sourceRecordId?: string;
    sourceCompany?: string;
    sourceCountry?: string;
    sourceDomain?: string;
    outcome: "pending" | "accepted" | "merged" | "suppressed" | "rejected";
    reasonCode: string;
    reason: string;
    candidateId: string;
    candidateName: string;
    website?: string;
    websiteOutcome?: string;
    websiteReasonCode?: string;
    websiteReason?: string;
    websiteProvider?: string;
    processedAt: string;
  }>;
}

export interface ProspectLiveEventApiRecord {
  id: string;
  runId: string;
  sequence: number;
  occurredAt: string;
  type: string;
  stage: string;
  entityType: string;
  entityId: string;
  status: string;
  progress: number | null;
  metrics: Record<string, number | string | boolean | null>;
  failureCode: string;
  retryable: boolean;
  message: string;
}

interface ProspectCampaignApiRecord {
  id: string;
  name: string;
  status: "draft" | "active" | "paused" | "completed" | "archived";
  currentVersion: number;
  revision: number;
}

interface ProspectStrategyApiRecord {
  id: string;
  campaignId: string;
  campaignVersion: number;
  name: string;
  status: "draft" | "approved" | "disabled";
  revision: number;
}

export type ProspectRunApiStatus =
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

export interface ProspectRunApiRecord {
  id: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  ownerId: string;
  status: ProspectRunApiStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  executionSnapshot?: {
    campaign: {
      id: string;
      name: string;
      version: number;
      snapshot: {
        goal: string;
        products: string[];
        markets: string[];
        customerTypes: string[];
        applicationScenarios: string[];
        exclusionRules: string[];
        sourceProviderIds: string[];
      };
    };
    resolvedQuery: {
      positiveKeywords: string[];
      industryTerms: string[];
      countries: string[];
      customerTypes: string[];
      exclusionKeywords: string[];
    };
  };
}

export interface ProspectRunShardApiRecord {
  id: string;
  providerCode: string;
  status: ProspectRunApiStatus | "retry_scheduled";
  createdAt: string;
  updatedAt: string;
}

export interface ProspectRunEventApiRecord {
  id: string;
  sequence: number;
  eventType: "created" | "started" | "pause_requested" | "paused" | "resumed" | "cancel_requested" | "cancelled" | "completed" | "failed";
  actorId: string;
  fromStatus: ProspectRunApiStatus | "";
  toStatus: ProspectRunApiStatus;
  reason: string;
  createdAt: string;
}

export interface ProspectAcceptanceApi {
  outcome: "running" | "success" | "partial_success" | "failed" | "empty" | "cancelled";
  sourceReturnedCount?: number;
  candidateCount: number;
  reviewReadyCount?: number;
  vqaCount: number;
  targetVqaCount?: number;
  targetReviewReadyCount?: number;
  targetCandidateCount?: number;
  researchReadyCount?: number;
  deepMiningStatus?: string;
  sourceSuccessCount: number;
  sourceFailureCount: number;
  sourceSkippedCount: number;
  costs?: Array<{ currency: string; amount: number }>;
  totalCost?: number;
  currency?: string;
  costUnknownCount?: number;
  costIntegrityStatus?: "complete" | "unknown" | "currency_mismatch";
  stopReason: string;
  recommendedNextAction: string;
  failedSources?: Array<{ providerId: string; errorCode: string; errorMessage: string }>;
}

export interface ProspectRunDetailApiResponse {
  run: ProspectRunApiRecord;
  shards: ProspectRunShardApiRecord[];
  events: ProspectRunEventApiRecord[];
  diagnostics?: {
    phases: ProspectRunProcessPhase[];
    sources: Array<{
      shardId: string;
      providerCode: string;
      status: string;
      failure: ProspectRunFailureReport | null;
      job: Record<string, unknown> | null;
      checkpoint: Record<string, unknown> | null;
      attempts: Array<Record<string, unknown>>;
      requests: Array<Record<string, unknown>>;
    }>;
    cleaningReport: ProspectRunCleaningReport;
    summary: { rawHits: number; pages: number; accepted: number; rejected: number; succeededSources: number; failedSources: number; candidateIds: string[] };
    acceptance: ProspectAcceptanceApi;
  };
}

export interface ProspectSuperSearchRoundApi {
  id: string;
  missionId: string;
  roundNo: number;
  runId: string;
  roundKind?: "discovery" | "deep_mining";
  focusCandidateId?: string;
  focusNodeId?: string;
  miningDepth?: number;
  queryPlanSnapshot?: {
    positiveKeywords: string[];
    synonyms: string[];
    industryTerms: string[];
    purchaseScenarioTerms: string[];
    countries: string[];
    languages: string[];
    customerTypes: string[];
  };
  plannerVersion?: string;
  planningMode?: "rules" | "ai_enhanced";
  queryTheme?: string;
  queryPlanFingerprint?: string;
  coverageGaps?: string[];
  queryCells?: Array<{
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
    errorCode?: string;
    errorMessage?: string;
    completedAt?: string;
  }>;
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
  decision: "pending" | "continue" | "converged" | "limit_reached" | "manual_stop" | "failed";
  decisionReason: string;
  createdAt: string;
  completedAt: string;
}

export interface ProspectDeepMiningApi {
  version: "prospect-deep-mining-v1";
  status: "queued" | "searching" | "verifying" | "completed" | "failed";
  maxDepth: number;
  maxRootCandidates: number;
  maxQueries: number;
  maxWebsiteProbes: number;
  queriesUsed: number;
  websiteProbesUsed: number;
  activeTaskId: string;
  tasks: Array<{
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
  }>;
  nodes: Array<{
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
  }>;
  edges: Array<{
    id: string;
    rootCandidateId: string;
    fromNodeId: string;
    toNodeId: string;
    relationType: string;
    confidence: number;
    evidenceIds: string[];
    sourceUrls: string[];
    verified: boolean;
    conflict: boolean;
    createdAt: string;
  }>;
  evidence: Array<{
    id: string;
    nodeId: string;
    candidateId: string;
    providerId: string;
    sourceUrl: string;
    summary: string;
    queryText: string;
    authority: "official" | "corroborated" | "discovery" | "assisted";
    observedAt: string;
    payloadHash: string;
  }>;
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

export interface ProspectSuperSearchMissionApi {
  id: string;
  campaignId: string;
  strategyId: string;
  ownerId: string;
  status: "queued" | "running" | "paused" | "cancelled" | "succeeded" | "partial_success" | "failed";
  targetCandidateCount: number;
  maxDurationMinutes: number;
  depth: "balanced" | "deep" | "extreme";
  maxRounds: number;
  costLimit: number;
  currency: string;
  currentRound: number;
  currentRunId: string;
  totalCost: number;
  rawCount: number;
  uniqueCount: number;
  candidateCount: number;
  reviewReadyCount: number;
  vqaCount: number;
  pendingCount: number;
  filteredCount: number;
  revision: number;
  deadlineAt: string;
  stopReason: string;
  webSearchMode?: "off" | "api";
  webProviderIds?: string[];
  mapSearchMode?: "off" | "google_places";
  mapProviderIds?: string[];
  aiDiscoveryMode?: "off" | "model";
  aiDiscoveryProviderIds?: string[];
  candidateIds?: string[];
  createdAt: string;
  updatedAt: string;
  deepMining?: ProspectDeepMiningApi;
  rounds: ProspectSuperSearchRoundApi[];
  acceptance?: ProspectAcceptanceApi;
}

export interface ProspectScheduleApiRecord {
  id: string;
  ownerId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  frequency: "daily" | "weekly" | "monthly";
  status: "active" | "paused";
  timezone: string;
  nextRunAt: string;
  lastRunAt: string;
  lastRunId: string;
  lastPlannedAt: string;
  lastFailureCode: string;
  lastFailureReason: string;
  recurringCostApproved: boolean;
  orchestrationMode?: "campaign_rotation_v1";
  approvedStrategyCount?: number;
  rotatableStrategyCount?: number;
  lastStrategyId?: string;
  dueReviewCount?: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
