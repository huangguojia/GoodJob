// 客户与客户活动
import { Role } from "./identity.js";

export type CustomerGrade = "A" | "B" | "C" | "D";

export type CustomerLifecycleStatus = "open" | "won";

export interface Customer {
  id: string;
  company: string;
  country: string;
  contact: string;
  whatsapp?: string;
  wechat?: string;
  otherNotes?: string;
  ownerId: string;
  teamId: string;
  stage: string;
  amount: number;
  health: number;
  source?: string;
  grade?: CustomerGrade;
  lifecycleStatus?: CustomerLifecycleStatus;
  wonAt?: string;
  wonByDealId?: string;
  nextReminder: string;
  wecomBound: boolean;
  billingName: string;
  companyFullName?: string;
  billingAddress: string;
  documentContact: string;
  contactRemark?: string;
  phone?: string;
  email?: string;
  website?: string;
  defaultPortDischarge: string;
  defaultIncoterm: string;
  defaultPaymentTerm: string;
  /** owned=有归属；public=团队公池 */
  poolStatus?: "owned" | "public";
  previousOwnerId?: string;
  releasedBy?: string;
  releasedAt?: string;
  releaseReason?: string;
  claimedAt?: string;
  ownershipVersion?: number;
  // ---- 客户池（米欧试点）表单字段，统一存在 customers.pool_profile_json ----
  /** 客户类型（必填项，如「直客」「同行」）；送仓加价口径按它匹配 */
  customerType?: string;
  /** 员工人数（如 1-10） */
  employeeCount?: string;
  /** 联系人职位 */
  contactTitle?: string;
  /** 电话（多条，带类型：办公室 / 手机）；优先第一条手机同步到 phone，没有手机则取第一条 */
  phoneNumbers?: CustomerPhoneNumber[];
  /** 电子邮件（多条）；第一条同步到 email */
  emailAddresses?: string[];
  /** 座机 */
  landline?: string;
  qq?: string;
  /** 名片照片（客户池图片表的 id） */
  businessCardImageId?: string;
  /** 外部来源，例如 espocrm:Account:5f1c...（导入去重用） */
  externalRef?: string;
  /** 公海「未成交」延长：已申请次数 / 延长到期时间 */
  poolExtensionCount?: number;
  poolExtendedUntil?: string;
  /** 延长是在哪一次认领里申请的（= 当时的 claimedAt）；换人认领后旧的延长不再算数 */
  poolExtensionClaimedAt?: string;
  /** 建档时间（老数据没有，回收判定时用 id 里的时间戳兜底） */
  createdAt?: string;
}

export type CustomerPhoneType = "office" | "mobile" | "other";

export interface CustomerPhoneNumber {
  type: CustomerPhoneType;
  number: string;
}

/** 存进 pool_profile_json 的字段（读写两侧共用这一份清单，避免漏字段） */
export const CUSTOMER_POOL_PROFILE_KEYS = [
  "customerType",
  "employeeCount",
  "contactTitle",
  "phoneNumbers",
  "emailAddresses",
  "landline",
  "qq",
  "businessCardImageId",
  "externalRef",
  "poolExtensionCount",
  "poolExtendedUntil",
  "poolExtensionClaimedAt",
  "createdAt"
] as const;

export interface CustomerOwnershipEvent {
  id: string;
  customerId: string;
  teamId: string;
  fromOwnerId: string;
  toOwnerId: string;
  action: "released" | "claimed";
  reason: string;
  operatorId: string;
  createdAt: string;
}

export interface CustomerOwnershipMutationInput {
  action: "release" | "claim";
  customerId: string;
  actorId: string;
  actorRole: Role;
  actorTeamId: string;
  reason?: string;
  expectedVersion?: number;
  occurredAt: string;
  authorization?: {
    canRelease: boolean;
    canClaim: boolean;
  };
}

export interface CustomerOwnershipMutationResult {
  customer: Customer;
  event: CustomerOwnershipEvent;
  cancelledTodoIds: string[];
}

export type CustomerActivityType = "call" | "email" | "whatsapp" | "wechat" | "meeting" | "note";

export interface CustomerActivity {
  id: string;
  customerId: string;
  type: CustomerActivityType;
  content: string;
  operatorId: string;
  nextReminder: string;
  createdAt: string;
  /**
   * 最近一次编辑时间。从未编辑过则为 undefined（老数据也是）。
   *
   * 为什么要有这两个字段：WhatsApp 自动同步会**自动**写入跟进记录，
   * 人修正它是常态。没有留痕就分不清「机器写的」和「人改过的」，
   * 出问题时无法追溯——而自动写入恰恰是最需要能追溯的那一类数据。
   */
  updatedAt?: string;
  /** 最近一次编辑人。注意与 `operatorId`（**记录创建人**）是两回事。 */
  editedBy?: string;
}

export interface CustomerAcquisitionSourceEvent {
  id: string;
  teamId: string;
  ownerId: string;
  customerId: string;
  leadId: string;
  leadSourceEventId: string;
  prospectId: string;
  organizationId: string;
  sourceChannel: string;
  sourceCampaign: string;
  sourceUrl: string;
  mode: "create_new" | "link_existing";
  processingKeyHash: string;
  requestHash: string;
  createdAt: string;
}

export type CustomerIntelligenceStatus =
  | "pending"
  | "accepted"
  | "rejected";

export type CustomerIntelligenceFieldKey =
  | "company"
  | "country"
  | "contact"
  | "documentContact";

export interface CustomerIntelligenceField {
  key: CustomerIntelligenceFieldKey;
  label: string;
  currentValue: string;
  suggestedValue: string;
  evidenceSummary: string;
}

export interface CustomerIntelligenceSuggestion {
  id: string;
  teamId: string;
  ownerId: string;
  customerId: string;
  prospectCandidateId: string;
  tenantProspectId?: string;
  organizationId?: string;
  leadId?: string;
  sourceEventId?: string;
  sourceLabel: string;
  sourceUrl: string;
  suggestedFields: CustomerIntelligenceField[];
  website: string;
  business: string;
  contactInfo: string;
  evidenceSummary: string;
  evidenceRefs: string[];
  payloadHash: string;
  status: CustomerIntelligenceStatus;
  acceptedFields: CustomerIntelligenceFieldKey[];
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  createdAt: string;
  updatedAt: string;
}
