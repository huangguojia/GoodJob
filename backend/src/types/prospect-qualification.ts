// 搜客资格（覆盖/证据/ICP/联系人/可触达/验证/租户潜客）
export type ProspectVerificationCheckStatus =
  | "passed"
  | "partial"
  | "unverified"
  | "manual_required";

export interface ProspectVerificationCheck {
  code: string;
  label: string;
  status: ProspectVerificationCheckStatus;
  summary: string;
  source: string;
  checkedAt: string;
}

export interface ProspectVerificationReport {
  level: "L0" | "L1" | "L2" | "L3" | "L4" | "L5";
  levelLabel: string;
  conclusion: string;
  generatedAt: string;
  crawlerFree: boolean;
  accessMode: "reference_only" | "controlled_probe";
  checks: ProspectVerificationCheck[];
}

export type ProspectContactEvidenceSourceKind =
  | "source_record"
  | "contact_provider"
  | "web_search"
  | "official_website"
  | "local_runner"
  | "manual";

export type ProspectContactEvidenceVerification =
  | "verified"
  | "source_confirmed"
  | "syntax_valid"
  | "unverified";

export type ProspectContactEnrichmentSourceStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "blocked"
  | "skipped";

export interface ProspectContactEnrichmentSourceResult {
  id: string;
  sourceId: string;
  sourceLabel: string;
  sourceKind: ProspectContactEvidenceSourceKind;
  status: ProspectContactEnrichmentSourceStatus;
  outcome:
    | "pending"
    | "contact_found"
    | "no_contact"
    | "not_needed"
    | "not_configured"
    | "policy_blocked"
    | "timed_out"
    | "provider_failed";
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
}

export interface ProspectContactRecommendation {
  contactName: string;
  contactTitle: string;
  channelType: "email" | "phone" | "whatsapp";
  channelValue: string;
  sourceId: string;
  sourceLabel: string;
  confidence: number;
  verificationStatus: ProspectContactEvidenceVerification;
  reason: string;
}

export interface ProspectContactEnrichmentAttempt {
  id: string;
  runId: string;
  candidateId: string;
  teamId: string;
  ownerId: string;
  status: "queued" | "running" | "completed" | "partial" | "failed";
  sources: ProspectContactEnrichmentSourceResult[];
  recommendedContact: ProspectContactRecommendation | null;
  contactCount: number;
  summary: string;
  deadlineAt?: string;
  lastProgressAt?: string;
  createdAt: string;
  startedAt: string;
  completedAt: string;
}

export type ProspectCoverageClassification =
  | "net_new"
  | "new_intelligence"
  | "due_review"
  | "duplicate"
  | "excluded";

export type TenantProspectStatus =
  | "active"
  | "excluded"
  | "do_not_contact"
  | "converted";

export type TenantProspectQueueState =
  | "none"
  | "pending"
  | "suppressed"
  | "converted";

export interface TenantProspect {
  id: string;
  teamId: string;
  organizationId: string;
  status: TenantProspectStatus;
  latestClassification: ProspectCoverageClassification;
  queueState: TenantProspectQueueState;
  queueReasonCode: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastMaterialChangeAt: string;
  lastQueuedAt: string;
  lastReviewedAt: string;
  nextReviewAt: string;
  hitCount: number;
  sourceCount: number;
  evidenceCount: number;
  sourceKeyHashes: string[];
  materialEvidenceKeyHashes: string[];
  exclusionScope: "none" | "organization" | "team";
  exclusionMode: "none" | "temporary" | "permanent";
  exclusionReasonCode: string;
  excludedUntil: string;
  leadId: string;
  customerId: string;
  dealId: string;
  version: number;
  eventCount: number;
  eventTailHash: string;
  prospectHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProspectCoverageEvent {
  id: string;
  prospectId: string;
  teamId: string;
  ownerId: string;
  organizationId: string;
  resolutionId: string;
  rawRecordId: string;
  sourceHitId: string;
  campaignId: string;
  strategyId: string;
  runId: string;
  shardId: string;
  sequence: number;
  eventType: "coverage_classified" | "disposition_changed";
  dispositionAction:
    | ""
    | "exclude_temporary"
    | "exclude_permanent"
    | "do_not_contact"
    | "resume"
    | "mark_reviewed"
    | "link_crm";
  classification: ProspectCoverageClassification | "";
  queueAction: "enqueue" | "suppress" | "none";
  reasonCode: string;
  processingKeyHash: string;
  requestHash: string;
  newEvidenceKeyHashes: string[];
  newSourceKeyHashes: string[];
  evidenceSnapshotHash: string;
  sourceSnapshotHash: string;
  previousEventHash: string;
  eventHash: string;
  createdAt: string;
}

export type ProspectEvidenceKind =
  | "company_verification"
  | "icp"
  | "contact";

export type ProspectEvidenceField =
  | "legal_name"
  | "registration_number"
  | "operating_status"
  | "jurisdiction"
  | "official_domain"
  | "product_match"
  | "customer_type"
  | "market_match"
  | "purchasing_capability"
  | "contact_source"
  | "freshness";

export type ProspectEvidenceSourceType =
  | "authoritative_registry"
  | "official_website"
  | "licensed_data"
  | "public_directory"
  | "manual_import"
  | "crm_manual";

export interface ProspectEvidence {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  kind: ProspectEvidenceKind;
  field: ProspectEvidenceField;
  normalizedValue: string;
  valueHash: string;
  sourceType: ProspectEvidenceSourceType;
  providerCode: string;
  sourceRef: string;
  excerpt: string;
  authorityCode: string;
  observedAt: string;
  expiresAt: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectCandidateQualificationField =
  | "company"
  | "business"
  | "country"
  | "website"
  | "contact"
  | "contactInfo"
  | "description";

export type ProspectCandidateQualificationStage =
  | "company"
  | "icp"
  | "channel"
  | "contactability";

export interface ProspectCandidateQualificationRevision {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  candidateId: string;
  revision: number;
  changedFields: ProspectCandidateQualificationField[];
  beforeBasisHash: string;
  afterBasisHash: string;
  changedBy: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export interface ProspectCandidateQualificationCheckpoint {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  candidateId: string;
  stage: ProspectCandidateQualificationStage;
  revision: number;
  sourceFactId: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type CompanyVerificationStatus =
  | "verified_active"
  | "verified_inactive"
  | "partially_verified"
  | "conflicting"
  | "unverified";

export interface CompanyVerificationSnapshot {
  id: string;
  teamId: string;
  prospectId: string;
  organizationId: string;
  status: CompanyVerificationStatus;
  reasonCodes: string[];
  authorityCodes: string[];
  evidenceSnapshotHash: string;
  reviewStatus:
    | "not_required"
    | "pending_review"
    | "approved"
    | "rejected";
  reviewedBy: string;
  reviewedAt: string;
  validUntil: string;
  previousSnapshotId: string;
  contractVersion: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectIcpDimension =
  | "productApplicationMatch"
  | "customerType"
  | "marketCountry"
  | "companyAuthenticity"
  | "purchasingChannelCapability"
  | "contactability"
  | "freshness";

export type ProspectIcpWeights = Record<ProspectIcpDimension, number>;

export type ProspectIcpDimensionScores =
  Record<ProspectIcpDimension, number>;

export interface ProspectIcpPolicySnapshot {
  id: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  campaignVersion: number;
  campaignContentHash: string;
  weights: ProspectIcpWeights;
  qualifiedThreshold: number;
  borderlineThreshold: number;
  productMinimum: number;
  hardExclusions: string[];
  scoringContractVersion: string;
  policyHash: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectIcpResult =
  | "qualified"
  | "borderline"
  | "not_qualified"
  | "blocked";

export interface ProspectIcpAssessmentSnapshot {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  policyId: string;
  campaignId: string;
  campaignVersion: number;
  dimensionScores: ProspectIcpDimensionScores;
  totalScore: number;
  result: ProspectIcpResult;
  hardGateReasonCodes: string[];
  evidenceIds: string[];
  evidenceSnapshotHash: string;
  reviewStatus: "pending_review" | "approved" | "rejected";
  reviewedBy: string;
  reviewedAt: string;
  previousAssessmentId: string;
  scoringContractVersion: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectContactType =
  | "named_person"
  | "department"
  | "company_public";

export interface ProspectContact {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  contactType: ProspectContactType;
  name: string;
  department: string;
  title: string;
  identityStatus: "unconfirmed" | "source_confirmed" | "human_confirmed";
  sourceEvidenceId: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectContactChannelType =
  | "email"
  | "phone"
  | "whatsapp"
  | "website_form";

export type ProspectContactVerificationStatus =
  | "discovered"
  | "syntax_valid"
  | "domain_valid"
  | "verified"
  | "bounced"
  | "opted_out"
  | "invalid";

export interface ProspectContactChannel {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  contactId: string;
  channelType: ProspectContactChannelType;
  value: string;
  normalizedValueHash: string;
  sourceEvidenceId: string;
  acquiredAt: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export interface ProspectContactVerificationSnapshot {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  contactId: string;
  channelId: string;
  status: ProspectContactVerificationStatus;
  providerCode: string;
  reasonCode: string;
  verifiedAt: string;
  expiresAt: string;
  previousVerificationId: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectSuppressionScope =
  | "contact_channel"
  | "contact_all"
  | "organization_channel"
  | "organization_all";

export interface ProspectSuppressionEvent {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  contactId: string;
  channelId: string;
  channelType: ProspectContactChannelType | "";
  scope: ProspectSuppressionScope;
  scopeKeyHash: string;
  action: "imposed" | "revoked";
  reasonCode: string;
  reasonNote: string;
  effectiveAt: string;
  expiresAt: string;
  createdBy: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}

export type ProspectContactabilityStatus =
  | "blocked"
  | "review_required"
  | "eligible"
  | "approved_contactable"
  | "stale";

export interface ProspectContactabilityDecision {
  id: string;
  teamId: string;
  ownerId: string;
  prospectId: string;
  organizationId: string;
  campaignId: string;
  campaignVersion: number;
  channelId: string;
  status: ProspectContactabilityStatus;
  reasonCodes: string[];
  dependencyHash: string;
  approvedBy: string;
  approvedAt: string;
  previousDecisionId: string;
  contractVersion: string;
  idempotencyKeyHash: string;
  requestHash: string;
  recordHash: string;
  createdAt: string;
}
