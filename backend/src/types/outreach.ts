// 外呼序列/客户维护/开发信批次/触达与消息渠道
import { CustomerGrade } from "./customer.js";

export type OutreachSequenceChannel = "email" | "communication";

export type OutreachSequenceStatus = "active" | "paused" | "completed" | "stopped" | "cancelled" | "failed";

export interface OutreachSequenceStepSnapshot {
  index: number;
  delayHours: number;
  subject: string;
  body: string;
  status: "pending" | "sending" | "sent" | "skipped" | "failed";
  scheduledAt: string;
  sentAt: string;
  error: string;
}

export interface OutreachSequence {
  id: string;
  missionRunId: string;
  approvalStepId: string;
  ownerId: string;
  teamId: string;
  entityType: "customer" | "lead";
  entityId: string;
  entityName: string;
  recipient: string;
  channel: OutreachSequenceChannel;
  accountId: string;
  status: OutreachSequenceStatus;
  currentStep: number;
  maxSends: number;
  steps: OutreachSequenceStepSnapshot[];
  approvedBy: string;
  approvedAt: string;
  nextExecutionAt: string;
  lastSentAt: string;
  stopReason: string;
  createdAt: string;
  updatedAt: string;
}

export type CustomerMaintenanceWatchStatus = "active" | "paused" | "cancelled" | "error";

export interface CustomerMaintenanceRuleSnapshot {
  intervalHours: number;
  inactivityDays: number;
  healthBelow: number;
  includeOverdueReminder: boolean;
  includeMissingNextAction: boolean;
  grades: CustomerGrade[];
  maxTodosPerRun: number;
}

export interface CustomerMaintenanceFinding {
  customerId: string;
  customerName: string;
  dealId: string;
  reasonCodes: string[];
  reason: string;
  priority: "high" | "medium" | "normal";
  triggerKey: string;
  playbookActivationId?: string;
  playbookName?: string;
  playbookAction?: string;
}

export interface CustomerMaintenanceWatch {
  id: string;
  missionRunId: string;
  approvalStepId: string;
  ownerId: string;
  teamId: string;
  name: string;
  status: CustomerMaintenanceWatchStatus;
  rules: CustomerMaintenanceRuleSnapshot;
  nextRunAt: string;
  lastRunAt: string;
  lastMatchedCount: number;
  lastCreatedCount: number;
  lastSkippedCount: number;
  totalCreatedCount: number;
  lastFindings: CustomerMaintenanceFinding[];
  lastError: string;
  approvedBy: string;
  approvedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface WhatsAppMessage {
  id: string;
  customerId: string;
  direction: "inbound" | "outbound";
  content: string;
  contentTranslated: string;
  mediaUrl: string;
  status: string;
  waMessageId: string;
  createdAt: string;
}

export interface WhatsAppBinding {
  id: string;
  customerId: string;
  phoneNumber: string;
  waProfileName: string;
  lastMessageAt: string;
  unreadCount: number;
  createdAt: string;
  bindingMode?: "web-scan" | "twilio-api" | "manual";  // 绑定模式
  userId?: string;  // 绑定此账号的用户ID（web-scan 模式用）
  sessionData?: string;  // WhatsApp Web 会话数据（web-scan 模式用）
  twilioPhoneNumber?: string;  // Twilio 分配的号码（twilio-api 模式用）
  connectionStatus?: "connected" | "disconnected" | "qr-pending" | "error";  // 连接状态
  lastConnectedAt?: string;  // 最后连接时间
}

export type ProspectOutreachChannel = "email" | "whatsapp" | "call";

export type ProspectTouchpointDirection = "outbound" | "inbound";

export type ProspectReplyClassification =
  | "clear_demand"
  | "interested_nurture"
  | "referral"
  | "no_current_demand"
  | "rejected"
  | "unsubscribed"
  | "bounced"
  | "auto_unknown";

export type ProspectOutreachState =
  | "uncontacted"
  | "awaiting_reply"
  | "replied"
  | "suppressed"
  | "contact_invalid";

export interface ProspectTouchpoint {
  id: string;
  teamId: string;
  ownerId: string;
  prospectCandidateId: string;
  tenantProspectId?: string;
  organizationId?: string;
  leadId?: string;
  customerId?: string;
  channel: ProspectOutreachChannel;
  direction: ProspectTouchpointDirection;
  contactValue: string;
  subject: string;
  content: string;
  replyClassification?: ProspectReplyClassification;
  requestId: string;
  occurredAt: string;
  createdAt: string;
  messageId?: string;
  eventType?: ProspectTouchpointEventType;
}

export type ProspectTouchpointEventType = "send" | "open" | "click" | "reply" | "bounce";

export type OutboundEmailEntityType =
  | "prospect_candidate"
  | "lead"
  | "customer"
  | "unknown";

export interface OutboundEmailLog {
  id: string;
  teamId: string;
  ownerId: string;
  messageId: string;
  entityType: OutboundEmailEntityType;
  entityId: string;
  to: string;
  subject: string;
  source: string;
  sequenceId?: string;
  executionId?: string;
  requestId?: string;
  payloadHash?: string;
  dispatchStatus?: "pending" | "sent" | "uncertain";
  dispatchError?: string;
  /** 实际投递所用的发件邮箱（未启用邮箱池时 = 账号主发件邮箱）；用于池内单账号日限额统计 */
  senderEmail?: string;
  sentAt: string;
  openCount?: number;
  clickCount?: number;
  firstOpenedAt?: string;
  lastOpenedAt?: string;
  lastClickedAt?: string;
  lastClickedUrl?: string;
  repliedAt?: string;
  bouncedAt?: string;
  createdAt: string;
}

export type ProspectOutreachBatchStatus =
  | "draft" | "approved" | "paused" | "completed" | "cancelled";

export type OutreachStageKey =
  | "not_contacted"
  | "first_touch_sent"
  | "following_up"
  | "replied_interested"
  | "replied_negative"
  | "bounced"
  | "converted";

export interface ProspectOutreachBatchPolicy {
  /** 每个自然日、每个发件账号的最大发送数 */
  dailyLimit: number;
  /** 相邻两步的间隔小时数 */
  stepIntervalHours: number;
  /** 发送窗口（本地小时，含起点不含终点） */
  sendWindowStartHour: number;
  sendWindowEndHour: number;
  /** 候选回复后自动停止该候选剩余步骤 */
  stopOnReply: boolean;
  /** 每 N 封切换到「发件邮箱池」里的下一个邮箱（0/缺省 = 不轮换，只用主发件邮箱） */
  rotateMailboxEvery?: number;
  /**
   * 目标还没有背调留档时，是否允许后台补跑一次背调、再据此重写正文。
   * 缺省 true（=「先背调、再写」自动补）。关掉则只用阶段蓝图兜底成稿。
   */
  autoResearch?: boolean;
}

export interface SenderMailbox {
  id: string;
  ownerId: string;
  teamId: string;
  label: string;
  /** 发件邮箱（From 地址） */
  email: string;
  /** 发件人显示名（空 = 沿用账号的发件人名称） */
  fromName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  /** 内存中为明文；落库为 mail-v1 密文 */
  smtpPassword: string;
  /** 可选：已发送归档用 IMAP 覆盖；空 = 从 SMTP 主机名推导 */
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapPassword: string;
  /** 署名尾缀（可选）：该发件邮箱专属的落款，写信/回复时自动带在正文末尾。
   *  空 = 回落账号级「邮件签名」。 */
  signature?: string;
  /** DKIM 签名（可选）：配置后该池内邮箱发出的邮件在编译阶段完成 DKIM-Signature 签名 */
  dkimDomain?: string;
  dkimSelector?: string;
  dkimPrivateKey?: string;
  /** 单账号每日外发上限（轮换时超过即跳过该账号），默认 50 */
  dailyLimit?: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  // ── 邮件中心：收件同步状态（sender_mailboxes 同表扩列，不另建账号体系）──
  /** 是否参与定时收件同步 */
  syncEnabled?: boolean;
  /** 同步间隔（分钟），默认 60 */
  syncIntervalMinutes?: number;
  lastSyncAt?: string;
  /** idle | running | ok | partial | error */
  lastSyncStatus?: string;
  lastSyncError?: string;
  lastSyncScanned?: number;
  lastSyncSaved?: number;
  /** folder -> 增量游标 */
  syncCursor?: Record<string, { uidValidity: string; lastUid: number }>;
}

export interface ProspectOutreachBatchStep {
  index: number;
  delayHours: number;
  subject: string;
  body: string;
  status: "pending" | "sending" | "sent" | "failed" | "skipped";
  scheduledAt: string;
  sentAt: string;
  error: string;
  /** 发这一封时收件人所处的开发阶段（= 该用哪份阶段蓝图）；历史数据没有此字段 */
  stageKey?: OutreachStageKey;
  stageLabel?: string;
}

export interface ProspectOutreachBatchItem {
  id: string;
  candidateId: string;
  /** targetType=lead 时记录对应线索 id */
  leadId?: string;
  /** 方案手动名单模式的来源类型（批次不发此字段；缺省 = candidate） */
  entityType?: ProspectOutreachPlanEntryType;
  company: string;
  recipient: string;
  /** ready=进冻结快照；skipped=不合格（带原因）；removed=用户勾选移除 */
  status: "ready" | "skipped" | "removed" | "sending" | "sent" | "failed" | "stopped";
  skipReason: string;
  steps: ProspectOutreachBatchStep[];
  sentAt: string;
  convertedLeadId: string;
  /**
   * ── 阶段感知发信（2026-10-06）──
   * 下面这些字段都落在 items_json / policy_json 里，属于 JSON 载荷扩展，
   * **不需要数据库迁移**；缺省时按「未推导阶段」处理，向后兼容历史批次。
   */
  /** 这条目标「此刻处在哪个开发阶段」——决定本次序列从哪一封接着发 */
  stageKey?: OutreachStageKey;
  stageLabel?: string;
  /** derived=由触达记录自动推导；manual=业务员在界面上临时改过 */
  stageSource?: "derived" | "manual";
  /** 本条依据的背调留档（id + 评分），界面上用来展示「凭什么是这封信」 */
  researchId?: string;
  researchScore?: number;
  /**
   * 正文补写进度：
   *   pending = 后台还要补背调 / 用引擎重写，此时**不允许发送**（避免把半成品发出去）
   *   ready   = 已是最终形态（模板或引擎产物）
   *   failed  = 补写失败，但正文可用（阶段模板版），照常可发
   */
  letterStatus?: "pending" | "ready" | "failed";
  /** 置为 pending 的时间；发送端据此做兜底（补写长时间没完成就不能永远卡住整批） */
  letterPendingAt?: string;
  /** 后台补写尝试次数；超过上限就保留现有正文、标记 failed，不再反复重试 */
  letterAttempts?: number;
  /** 正文出具方：固定模板 / AI 模型名 / 本机 CLI 名 */
  letterEngine?: string;
  /** 一句话依据（如「依据：背调（…）、3 个可引用的应用角度」） */
  letterBasis?: string;
  /** 补写失败或降级的原因 */
  letterNote?: string;
}

export type ProspectOutreachBatchTargetType = "candidate" | "lead";

export interface ProspectOutreachBatch {
  id: string;
  ownerId: string;
  teamId: string;
  status: ProspectOutreachBatchStatus;
  /** 发送对象类型：candidate=搜客候选（默认，向后兼容）；lead=正式线索 */
  targetType?: ProspectOutreachBatchTargetType;
  policy: ProspectOutreachBatchPolicy;
  items: ProspectOutreachBatchItem[];
  counts: { total: number; frozen: number; skipped: number };
  /** 冻结的发送载荷（approve 时一次性写入，之后只读） */
  frozenPayload: {
    approvedAt: string;
    approvedBy: string;
    items: Array<{
      itemId: string;
      candidateId: string;
      recipient: string;
      steps: Array<{ index: number; subject: string; body: string }>;
    }>;
  } | null;
  frozenHash: string;
  approvedBy: string;
  approvedAt: string;
  pauseReason: string;
  nextSendAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ProspectOutreachPlanStatus = "running" | "paused" | "stopped" | "completed";

export type ProspectOutreachPlanEntryType = "candidate" | "lead" | "customer";

export interface ProspectOutreachPlanEntry {
  entityType: ProspectOutreachPlanEntryType;
  entityId: string;
}

export interface ProspectOutreachPlanTarget {
  /** 国家白名单（精确匹配，空 = 不限） */
  countries: string[];
  /** 公司/业务关键词（子串匹配，空 = 不限） */
  keyword: string;
  /** 方案总目标人数上限（含不合格跳过占位） */
  maxTargets: number;
  /** 目标模式：rules=按国家/关键词筛候选池（默认，兼容老数据）；manual=显式名单 */
  mode?: "rules" | "manual";
  /** manual 模式的显式名单（按勾选顺序投递） */
  entries?: ProspectOutreachPlanEntry[];
}

export interface ProspectOutreachPlan {
  id: string;
  ownerId: string;
  teamId: string;
  name: string;
  target: ProspectOutreachPlanTarget;
  policy: ProspectOutreachBatchPolicy;
  /** 自定义每步邮件内容（缺省/空 = 用系统默认序列模板）；subject/body 支持 {{company}} {{contact}} {{country}} 占位 */
  steps?: Array<{ subject: string; body: string }>;
  /** 已入场目标（含跳过占位），按入场顺序 */
  items: ProspectOutreachBatchItem[];
  status: ProspectOutreachPlanStatus;
  pauseReason: string;
  /** 下一次允许发送的时间（ISO） */
  nextRunAt: string;
  lastRunAt: string;
  /** 最近一次 tick 的人类可读状态（后台线程在做什么） */
  lastMessage: string;
  createdAt: string;
  updatedAt: string;
}

export interface WecomMessage {
  id: string;
  customerId: string;
  summary: string;
  ownerId: string;
  teamId: string;
  status: "archived" | "pending";
}

export type WecomCommandEndpointStatus = "active" | "disabled";

export interface WecomCommandEndpoint {
  id: string;
  connectionId: string;
  callbackPublicId: string;
  teamId: string;
  ownerId: string;
  corpId: string;
  callbackTokenEncrypted: string;
  encodingAesKeyEncrypted: string;
  status: WecomCommandEndpointStatus;
  createdAt: string;
  updatedAt: string;
}

export type WecomMemberBindingStatus = "active" | "revoked";

export interface WecomMemberBinding {
  id: string;
  connectionId: string;
  teamId: string;
  wecomUserId: string;
  crmUserId: string;
  status: WecomMemberBindingStatus;
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface WecomCommandReceipt {
  id: string;
  endpointId: string;
  connectionId: string;
  teamId: string;
  messageKey: string;
  wecomUserId: string;
  responseHash: string;
  receivedAt: string;
}
