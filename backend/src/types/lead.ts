// 线索与线索来源
/**
 * 线索状态。
 *
 * `contacted`（已联系）与 `reached`（已触达）是 2026-12 新增的两档，由
 * 「按 WhatsApp 对话校准状态」按真实消息自动写入：我方发出消息 = 已联系，
 * 客户回过消息 = 已触达。仍然保留 new/following 供人工推进，converted/invalid 是终态。
 */
export type LeadStatus = "new" | "contacted" | "reached" | "following" | "converted" | "invalid";

export type LeadActivityType = "call" | "wechat" | "whatsapp" | "linkedin" | "email" | "meeting" | "note" | "stage" | "system";

export type LeadSourceType = "outbound" | "inbound" | "offline" | "referral" | "import";

export interface Lead {
  id: string;
  company: string;
  contact: string;
  country: string;
  email: string;
  phone: string;
  wechat: string;
  source: string;
  intent: string;
  stage: string;
  status: LeadStatus;
  ownerId: string;
  teamId: string;
  estimatedAmount: number;
  nextFollowAt: string;
  lastActivityAt: string;
  remark: string;
  /** Original customer inquiry text, kept separately from internal remarks. */
  inquiryContent?: string;
  convertedCustomerId: string;
  convertedDealId: string;
  sourceType: LeadSourceType;
  sourceChannel: string;
  sourceCampaign: string;
  externalId: string;
  sourceUrl: string;
  createdAt: string;
  deletedAt?: string;
  /** 最近一次客户邮件回复时间（IMAP 监听自动写入，用于列表绿色图标与 stopOnReply） */
  lastEmailReplyAt?: string;
  deletedReason?: string;
  deletedBy?: string;
  purgeAt?: string;
  statusBeforeDelete?: LeadStatus;
  /**
   * 线索指派（上级把进入自己账号的线索派给员工）。
   * 只保留「最近一次」的指派信息用于一览表；完整改派历史写 leadActivities。
   */
  assignedBy?: string;
  assignedAt?: string;
  /** 最近一次指派前的负责人，用于展示「张三 → 李四」 */
  assignmentFrom?: string;
  assignmentNote?: string;
}

export interface LeadSourceEvent {
  id: string;
  leadId: string;
  sourceType: LeadSourceType;
  channel: string;
  campaign: string;
  externalId: string;
  sourceUrl: string;
  occurredAt: string;
  receivedAt: string;
  rawPayload: string;
  ownerId: string;
  teamId: string;
}

export interface LeadActivity {
  id: string;
  leadId: string;
  type: LeadActivityType;
  content: string;
  operatorId: string;
  nextFollowAt: string;
  createdAt: string;
}

export type LeadSourceTier = "free" | "byok_free" | "paid";

export interface LeadSourceConfig {
  id: string;
  provider: string;
  scope: "personal" | "team";
  apiKey: string;
  baseUrl?: string;
  enabled: boolean;
  lastTestAt?: string;
  lastTestStatus?: "untested" | "passed" | "failed";
  lastTestMessage?: string;
  usageJson?: string;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}
