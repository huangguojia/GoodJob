/**
 * 领域模型 · 账号、权限、审批与协作
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
export type Role = "sales" | "manager" | "admin" | "super_admin";

export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  expiresAt?: string;
  expired?: boolean;
  daysLeft?: number | null;
  iamRoleNames?: string[];
  iamSource?: "iam" | "legacy_compatibility" | "platform";
  iamPermissions?: Record<string, string[]>;
  teamId: string;
  avatar: string;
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
  dkimDomain?: string;
  dkimSelector?: string;
  hasDkimPrivateKey?: boolean;
  inboundSyncEnabled?: boolean;
  lastInboundSyncAt?: string;
  lastInboundSyncStatus?: "ok" | "error" | "";
  lastInboundSyncError?: string;
  lastDevelopmentEmailAt?: string;
  lastDevelopmentEmailTo?: string;
  lastDevelopmentEmailSubject?: string;
  theme?: string;
}

export type AccessControlPage = "members" | "organization" | "roles" | "ui" | "authorization" | "audit";

export type AccessControlScope = "none" | "self" | "org_unit" | "org_subtree" | "tenant" | "public_pool" | "platform";

export interface AccessControlOverview {
  foundation: {
    schemaVersion: string;
    mode: "legacy_compatibility" | "iam";
    permissionCount: number;
  };
  companies: Array<{ id: string; name: string; memberCount: number }>;
  company: { id: string; name: string } | null;
  metrics: {
    memberCount: number;
    activeMemberCount: number;
    roleCount: number;
    organizationUnitCount: number;
    unassignedMemberCount: number;
  } | null;
  organizationUnits: Array<{
    id: string;
    parentId: string;
    name: string;
    type: "company" | "department" | "team" | "unassigned";
    memberCount: number;
    status?: "active" | "disabled";
    code?: string;
  }>;
  roles: Array<{
    id: string;
    code: string;
    name: string;
    summary?: string;
    description?: string;
    memberCount: number;
    permissionCount: number;
    moduleCount: number;
    source: string;
    status?: "draft" | "active" | "disabled";
    is_protected?: boolean;
  }>;
  permissions: Array<{
    code: string;
    module: string;
    name: string;
    riskLevel: "normal" | "sensitive" | "high" | "critical";
    scopeModes?: AccessControlScope[];
    introducedVersion?: string;
    grants: Record<string, AccessControlScope>;
    protectedScopes?: Record<string, AccessControlScope>;
  }>;
  members: Array<{
    id: string;
    membershipId?: string;
    name: string;
    email: string;
    avatar: string;
    status: "active" | "disabled";
    roleId: string;
    roleCode: string;
    roleName: string;
    employeeNo?: string;
    title?: string;
    organizationUnitId: string;
    organizationUnitName: string;
    roleIds?: string[];
    temporaryGrants?: Array<{ id: string; permissionCode: string; scopeMode: AccessControlScope; validUntil: string; reason: string }>;
  }>;
}

export interface AccessAuditEvent {
  id: string;
  actorIdentityId: string;
  targetType: string;
  targetId: string;
  actionCode: string;
  impactSummary: string;
  resultStatus: string;
  createdAt: string;
}

export interface IamCapabilitySnapshot {
  schemaVersion: string;
  tenantId: string;
  membershipId: string;
  revision: string;
  source: "iam" | "legacy_compatibility" | "platform";
  permissions: Record<string, Array<"self" | "org_unit" | "org_subtree" | "tenant" | "public_pool">>;
  roleNames: string[];
  generatedAt: string;
}

export interface PlatformTenant {
  id: string;
  code: string;
  name: string;
  status: "trial" | "active" | "suspended" | "closed";
  planCode: string;
  seatLimit: number;
  memberCount: number;
  activeMemberCount: number;
  authorizationRevision: number;
  trialExpiresAt: string;
  createdAt: string;
}

export interface PlatformSupportRequest {
  id: string;
  tenantId: string;
  tenantName: string;
  ticketNo: string;
  reason: string;
  permissionCodes: string[];
  requestedMinutes: number;
  status: "pending" | "approved" | "rejected" | "expired" | "cancelled";
  requestedByUserId: string;
  reviewedByUserId: string;
  reviewNote: string;
  createdAt: string;
  expiresAt: string;
  session: null | { id: string; status: "active" | "expired" | "terminated"; accessCount: number; startedAt: string; expiresAt: string };
}

export interface PlatformOperator {
  id: string;
  userId: string;
  name: string;
  email: string;
  status: string;
  mfaRequired: boolean;
  roleNames: string;
  updatedAt: string;
}

export interface PlatformAuditEvent {
  id: string;
  actionCode: string;
  targetType: string;
  targetId: string;
  tenantId: string;
  resultStatus: string;
  reason: string;
  requestId: string;
  actorName: string;
  createdAt: string;
}

export interface ApprovalWorkflow {
  id: string;
  code: string;
  name: string;
  businessType: string;
  status: "draft" | "active" | "disabled";
  currentVersionId: string;
  draftVersionId?: string;
  versionNo: number;
  allowParallel: boolean;
  priority?: number;
  isDefault?: boolean;
  triggerConfig?: Record<string, unknown>;
  formSchema?: Record<string, unknown>;
  nodeCount?: number;
  createdAt: string;
  updatedAt: string;
  nodes?: ApprovalWorkflowNode[];
  edges?: ApprovalWorkflowEdge[];
}

export type ApprovalWorkflowNodeType = "start" | "approval" | "condition" | "cc" | "automation" | "end";

export interface ApprovalWorkflowNode {
  id: string;
  type: ApprovalWorkflowNodeType;
  name: string;
  position: { x: number; y: number };
  approverStrategy: "specific_member" | "role_in_tenant" | "requester_manager" | "permission_holder";
  approverConfig: Record<string, unknown>;
  approvalMode: "single" | "all" | "any";
  config: Record<string, unknown>;
  sortOrder: number;
}

export interface ApprovalWorkflowEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  priority: number;
  condition?: { field: string; operator: "equals" | "not_equals" | "greater_than" | "greater_or_equal" | "less_than" | "less_or_equal" | "contains" | "in" | "exists"; value?: unknown };
}

export interface ApprovalInstance {
  id: string;
  workflowId: string;
  workflowName: string;
  businessType: string;
  businessId: string;
  title: string;
  summary: string;
  status: "draft" | "running" | "approved" | "rejected" | "withdrawn" | "cancelled" | "failed";
  version: number;
  applicantName: string;
  applicantMembershipId: string;
  submittedAt: string;
  completedAt: string;
  updatedAt: string;
}

export interface ApprovalTask {
  id: string;
  instance_id?: string;
  instanceId?: string;
  node_name?: string;
  title: string;
  summary: string;
  business_type?: string;
  business_id?: string;
  applicant_name?: string;
  status: string;
  version_no?: number;
  submitted_at?: string;
}

export interface ApprovalAction {
  id: string;
  action_type: string;
  actor_name: string;
  comment_text: string;
  created_at: string;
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
  updatedBy: string;
  updatedAt: string;
}

export interface WecomMessage {
  id: string;
  summary: string;
  status: string;
}

export interface CollaborationUser {
  id: string;
  name: string;
  avatar: string;
  role: Role;
  teamId: string;
}

export interface DailyReport {
  id: string;
  reportDate: string;
  completedWork: string;
  customerProgress: string;
  results: string;
  risks: string;
  nextPlan: string;
  supportNeeded: string;
  status: "submitted";
  ownerId: string;
  teamId: string;
  submittedAt: string;
  createdAt: string;
  updatedAt: string;
  owner: CollaborationUser;
  commentCount: number;
}

export interface DailyReportComment {
  id: string;
  reportId: string;
  parentId: string;
  content: string;
  authorId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
  author: CollaborationUser;
}

export interface InternalMessage {
  id: string;
  threadId: string;
  senderId: string;
  recipientId: string;
  teamId: string;
  type: "system" | "manual";
  subject: string;
  content: string;
  relatedType: "daily_report" | "message" | "lead" | "email_return" | "quote_history" | "exam" | "integration_approval" | "integration_call" | "integration_connection" | "integration_event" | "integration_connector" | "";
  relatedId: string;
  readAt: string;
  createdAt: string;
  updatedAt: string;
  sender: CollaborationUser;
  recipient: CollaborationUser;
}
