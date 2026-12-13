// 用户、会话、团队设置、组织主体身份
export type Role = "sales" | "manager" | "admin" | "super_admin";

export interface User {
  id: string;
  name: string;
  email: string;
  password: string;
  role: Role;
  teamId: string;
  avatar: string;
  status: "active" | "disabled";
  authVersion?: number;
  /** 手机号（内测允许手机号注册时写入；邮箱注册的用户通常为空） */
  phone?: string;
  /** 账号有效期截止时间（ISO 字符串；空 = 永久有效）。过期后登录与既有会话都会被拒。 */
  expiresAt?: string;
  outboundEmail?: string;
  emailSenderName?: string;
  emailSignature?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPassword?: string;
  hasSmtpPassword?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  imapUser?: string;
  imapPassword?: string;
  hasImapPassword?: boolean;
  mailCredentialMigrationRequired?: boolean;
  /** DKIM 签名（可选）：配置后该账号发出的邮件由 CRM 在编译阶段完成 DKIM-Signature 签名 */
  dkimDomain?: string;
  dkimSelector?: string;
  dkimPrivateKey?: string;
  inboundSyncEnabled?: boolean;
  lastInboundSyncAt?: string;
  lastInboundSyncStatus?: "ok" | "error" | "";
  lastInboundSyncError?: string;
  lastInboundUid?: number;
  inboundUidValidity?: string;
  lastDevelopmentEmailAt?: string;
  lastDevelopmentEmailTo?: string;
  lastDevelopmentEmailSubject?: string;
  reportNote?: string;
  theme?: string;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  iamPermissions?: Record<string, Array<"self" | "org_unit" | "org_subtree" | "tenant" | "public_pool">>;
  iamRoleNames?: string[];
  dkimDomain?: string;
  dkimSelector?: string;
  dkimPrivateKey?: string;
  hasDkimPrivateKey?: boolean;
  iamSource?: "iam" | "legacy_compatibility" | "platform";
  iamDataScope?: {
    permissionCode: string;
    tenantWide: boolean;
    ownerIds: string[];
  };
  teamId: string;
  avatar: string;
  authVersion: number;
  outboundEmail?: string;
  emailSenderName?: string;
  emailSignature?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  hasSmtpPassword?: boolean;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  imapUser?: string;
  hasImapPassword?: boolean;
  inboundSyncEnabled?: boolean;
  lastInboundSyncAt?: string;
  lastInboundSyncStatus?: "ok" | "error" | "";
  lastInboundSyncError?: string;
  lastInboundUid?: number;
  inboundUidValidity?: string;
  lastDevelopmentEmailAt?: string;
  lastDevelopmentEmailTo?: string;
  lastDevelopmentEmailSubject?: string;
  theme?: string;
}

export interface CompanyProfile {
  teamId: string;
  companyName: string;
  website: string;
  productSummary: string;
  address: string;
  phone: string;
  email: string;
  updatedBy: string;
  updatedAt: string;
}

export interface TeamSystemSettings {
  teamId: string;
  requireDocumentExcelApproval: boolean;
  productCategories?: string[];
  ocrProviderConfigEncrypted?: string;
  updatedBy: string;
  updatedAt: string;
}

export type OrganizationIdentityClaimKind =
  | "legal_name"
  | "official_domain"
  | "lei"
  | "registration_number"
  | "vat";

export type OrganizationStrongIdentifierKind =
  | "lei"
  | "registration_number"
  | "vat";

export type OrganizationIdentityEntityType =
  | "legal_entity"
  | "branch"
  | "establishment"
  | "vat_group"
  | "tax_representative"
  | "unknown";

export type OrganizationIdentityResolutionResult =
  | "new_entity"
  | "exact_match"
  | "insufficient_identity"
  | "conflict";

export interface Organization {
  id: string;
  teamId: string;
  scopeType: "team";
  scopeId: string;
  status: "active";
  legalName: string;
  normalizedName: string;
  organizationHash: string;
  createdAt: string;
}

export interface OrganizationIdentityClaim {
  id: string;
  resolutionId: string;
  teamId: string;
  ownerId: string;
  rawRecordId: string;
  ordinal: number;
  kind: OrganizationIdentityClaimKind;
  originalValue: string;
  normalizedValue: string;
  scheme: string;
  jurisdiction: string;
  entityType: OrganizationIdentityEntityType;
  subjectRef: string;
  classification:
    | "association_fact"
    | "strong_identifier_eligible"
    | "strong_identifier_unverified";
  normalizerVersion: string;
  validatorVersion: string;
  authorityProfileCode: string;
  observedAt: string;
  claimHash: string;
  claimFactHash: string;
  createdAt: string;
}

export interface OrganizationAcceptedIdentifier {
  id: string;
  organizationId: string;
  teamId: string;
  kind: OrganizationStrongIdentifierKind;
  scheme: string;
  jurisdiction: string;
  normalizedValue: string;
  normalizedValueHash: string;
  sourceClaimId: string;
  sourceRawRecordId: string;
  sourceOwnerId: string;
  authorityProfileCode: string;
  authorityProfileVersion: string;
  status: "active";
  identifierHash: string;
  createdAt: string;
}

export interface OrganizationIdentityResolution {
  id: string;
  teamId: string;
  ownerId: string;
  rawRecordId: string;
  rawArtifactHash: string;
  processingKeyHash: string;
  claimHash: string;
  resolverContractVersion: "organization-strong-identity-v1";
  parserVersion: string;
  normalizerVersion: string;
  authorityProfileCode: string;
  authorityProfileVersion: string;
  authorityProfileHash: string;
  result: OrganizationIdentityResolutionResult;
  decisionReasonCode: string;
  organizationId: string;
  bindingId: string;
  conflictId: string;
  matchedIdentifierIds: string[];
  acceptedIdentifierIds: string[];
  bindingRelationRole: "" | "reused_existing" | "created_new";
  relationHash: string;
  eventCount: number;
  eventTailHash: string;
  resolutionHash: string;
  createdAt: string;
}

export interface OrganizationSourceBinding {
  id: string;
  organizationId: string;
  resolutionId: string;
  teamId: string;
  ownerId: string;
  rawRecordId: string;
  status: "active";
  bindingHash: string;
  createdAt: string;
}

export interface OrganizationIdentityConflict {
  id: string;
  resolutionId: string;
  teamId: string;
  ownerId: string;
  rawRecordId: string;
  conflictType:
    | "identifier_split"
    | "identifier_slot_conflict"
    | "binding_conflict";
  organizationIds: string[];
  identifierKeys: string[];
  status: "open";
  relationHash: string;
  conflictHash: string;
  createdAt: string;
}

export interface OrganizationIdentityConflictReview {
  id: string;
  conflictId: string;
  teamId: string;
  action: "keep_separate" | "merge";
  canonicalOrganizationId: string;
  note: string;
  reviewedBy: string;
  reviewHash: string;
  createdAt: string;
}

export interface OrganizationCanonicalMapping {
  id: string;
  conflictId: string;
  teamId: string;
  sourceOrganizationId: string;
  canonicalOrganizationId: string;
  createdBy: string;
  mappingHash: string;
  createdAt: string;
}

export type OrganizationAliasType =
  | "legal_name"
  | "trading_name"
  | "brand"
  | "previous_name"
  | "localized_name";

export interface OrganizationAliasFact {
  id: string;
  teamId: string;
  organizationId: string;
  aliasType: OrganizationAliasType;
  aliasName: string;
  normalizedAlias: string;
  locale: string;
  jurisdiction: string;
  sourceLabel: string;
  sourceReference: string;
  evidenceSummary: string;
  verificationStatus: "reported" | "verified";
  observedAt: string;
  createdBy: string;
  factKeyHash: string;
  factHash: string;
  createdAt: string;
}

export type OrganizationRelationType =
  | "direct_parent"
  | "ultimate_parent"
  | "branch_of"
  | "brand_of"
  | "affiliate";

export interface OrganizationRelationFact {
  id: string;
  teamId: string;
  sourceOrganizationId: string;
  targetOrganizationId: string;
  relationType: OrganizationRelationType;
  sourceLabel: string;
  sourceReference: string;
  evidenceSummary: string;
  verificationStatus: "reported" | "verified";
  observedAt: string;
  createdBy: string;
  factKeyHash: string;
  factHash: string;
  createdAt: string;
}

export interface OrganizationIdentityEvent {
  id: string;
  resolutionId: string;
  teamId: string;
  ownerId: string;
  sequence: number;
  eventType:
    | "organization_created"
    | "organization_matched"
    | "identifier_accepted"
    | "source_bound"
    | "identity_insufficient"
    | "identity_conflict_recorded"
    | "resolution_recorded";
  organizationId: string;
  detailHash: string;
  previousEventHash: string;
  eventHash: string;
  createdAt: string;
}
