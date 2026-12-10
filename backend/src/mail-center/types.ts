// 邮件中心对外类型
export type MailDirection = "inbound" | "outbound";

export type MailFolderKind = "inbox" | "sent" | "trash" | "junk" | "drafts" | "other";

export interface MailMessage {
  id: string;
  ownerId: string;
  teamId: string;
  mailboxId: string;
  mailboxEmail: string;
  folder: string;
  folderKind: MailFolderKind;
  uid: number;
  uidValidity: string;
  direction: MailDirection;
  messageId: string;
  inReplyTo: string;
  threadKey: string;
  subject: string;
  fromAddress: string;
  fromName: string;
  toAddresses: string[];
  ccAddresses: string[];
  sentAt: string;
  snippet: string;
  bodyText: string;
  hasAttachments: boolean;
  sizeBytes: number;
  entityType: "" | "customer" | "lead";
  entityId: string;
  matchSource: "" | "address" | "domain";
  readAt: string;
  createdAt: string;
}

export interface MailAccountOverview {
  id: string;
  label: string;
  email: string;
  fromName: string;
  /** 该邮箱专属署名尾缀；空 = 沿用账号级邮件签名 */
  signature?: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  enabled: boolean;
  syncEnabled: boolean;
  syncIntervalMinutes: number;
  lastSyncAt: string;
  lastSyncStatus: string;
  lastSyncError: string;
  lastSyncScanned: number;
  lastSyncSaved: number;
  totalMessages: number;
  unreadMessages: number;
  inboundMessages: number;
  matchedMessages: number;
  sentMessages: number;
  trashMessages: number;
  junkMessages: number;
  lastMessageAt: string;
}

export interface MailJourneyEvent {
  id: string;
  kind: "outbound" | "inbound" | "bounce" | "activity" | "todo" | "deal";
  at: string;
  title: string;
  detail: string;
  subject: string;
  channel: "email" | "whatsapp" | "phone" | "system";
  direction: "outbound" | "inbound" | "internal";
  status: string;
  classification: string;
  messageId: string;
  source: string;
  /**
   * 这封信的正文摘要（去引用历史、去签名尾巴），给旅程里的悬浮卡用。
   * 界面上「这条到底说了什么」必须能就地看到——只给主题等于让人再点一次。
   */
  preview: string;
  /**
   * 对应的 mail_center_messages.id，用于「点一下定位到邮件列表」。
   * 发件台账（outbound_logs）本身没有正文，靠 messageId 回查邮件表补上；
   * 查不到（还没同步到已发送副本）就留空，前端据此不给「定位」入口。
   */
  mailId: string;
}

export interface MailJourneyStats {
  total: number;
  outbound: number;
  inbound: number;
  replies: number;
  bounces: number;
  days: number;
  firstAt: string;
  lastAt: string;
  avgReplyHours: number;
  replyRate: number;
}

export interface MailJourney {
  entityType: "customer" | "lead";
  entityId: string;
  company: string;
  email: string;
  events: MailJourneyEvent[];
  stats: MailJourneyStats;
}

export interface MailProbeInput {
  email: string;
  password?: string;
  smtpHost?: string;
  smtpPort?: number;
  imapHost?: string;
  imapPort?: number;
}

export interface MailProbeTarget {
  email: string;
  password: string;
  smtp: { host: string; port: number; secure: boolean };
  imap: { host: string; port: number; secure: boolean; user: string };
}

export interface ContactIndexEntry {
  entityType: "customer" | "lead";
  entityId: string;
  company: string;
}

export type ContactIndex = {
  byEmail: Map<string, ContactIndexEntry>;
  byDomain: Map<string, ContactIndexEntry | null>;
};

export interface MailListQuery {
  mailboxId?: string;
  entityType?: string;
  entityId?: string;
  direction?: string;
  /** 文件夹类别，逗号分隔；空=收件箱，all=不限 */
  folder?: string;
  q?: string;
  limit?: number;
  offset?: number;
  /**
   * 必须出现在返回结果里的某一封（「从交互旅程定位过来」用）。
   * 这封信可能排在 200 名开外，不特殊照顾就永远看不到——定位过去却是空白列表，
   * 比不定位更糟。只补这一行，不改 total，也不越过 owner/team 边界。
   */
  focusId?: string;
}

export interface MailCenterSyncOptions {
  tickMs?: number;
  lookbackDays?: number;
  maxMessagesPerSync?: number;
  maxSourceBytes?: number;
  /** 单账号同步最短间隔（分钟），防止设置成 1 分钟把 IMAP 打爆 */
  minIntervalMinutes?: number;
}

export interface JourneySourceInput {
  messages: Array<Pick<
    MailMessage,
    "id" | "direction" | "sentAt" | "createdAt" | "messageId" | "subject" | "fromAddress" | "fromName" | "entityType"
  > & {
    /** 可选：老测试/老调用方不给正文，摘要就是空 */
    snippet?: string;
    bodyText?: string;
  }>;
  outboundLogs: Array<{
    id?: string; messageId: string; subject: string; sentAt: string;
    dispatchStatus?: string; repliedAt?: string; bouncedAt?: string; to?: string;
  }>;
  touchpoints: Array<{
    id: string; direction?: string; eventType?: string; subject?: string; content?: string;
    occurredAt?: string; createdAt?: string; channel?: string; messageId?: string;
    replyClassification?: string;
  }>;
  activities: Array<{
    id: string; type?: string; content?: string; createdAt?: string;
  }>;
  todos?: Array<{ id: string; title: string; createdAt?: string; dueAt?: string; done?: boolean }>;
}

export type MailAssistAction = "draft" | "summarize" | "polish" | "continue" | "translate" | "optimize";

export interface MailAssistInput {
  action: MailAssistAction;
  text: string;
  subject?: string;
  company?: string;
  contact?: string;
  /** 目标语言，draft 用；只认 zh / en，空则跟随素材语言 */
  lang?: string;
}

export interface MailPersonalizeResearch {
  summary?: string;
  verdict?: string;
  facts?: Array<{ label: string; value: string }>;
  opportunities?: string[];
  talkTracks?: string[];
}

export interface MailPersonalizeInput {
  to: string;
  company?: string;
  contact?: string;
  subject?: string;
  /** 现有邮件内容；为空 = 直接写一封全新的千人千面开发信 */
  content: string;
  lang?: string;
  research?: MailPersonalizeResearch | null;
}
