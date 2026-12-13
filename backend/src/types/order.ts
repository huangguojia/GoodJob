// 产品/订单/发货/考试/知识库/文件/提成/杂项
import { DocumentAssetPlacement, DocumentAssetPlacementHorizontal, DocumentAssetPlacementVertical, DocumentLogoPlacements } from "./document.js";
import { ProspectOutreachChannel } from "./outreach.js";

export const defaultDocumentAssetPlacement: DocumentAssetPlacement = {
  horizontal: "template",
  vertical: "template",
  offsetX: 0,
  offsetY: 0,
  scale: 100
};

export function normalizeDocumentAssetPlacement(value: unknown): DocumentAssetPlacement {
  const parsed = typeof value === "string" ? (() => { try { return JSON.parse(value) as unknown; } catch { return {}; } })() : value;
  const source = parsed && typeof parsed === "object" ? parsed as Partial<DocumentAssetPlacement> : {};
  const horizontal = ["template", "left", "center", "right"].includes(String(source.horizontal))
    ? source.horizontal as DocumentAssetPlacementHorizontal
    : defaultDocumentAssetPlacement.horizontal;
  const vertical = ["template", "top", "middle", "bottom"].includes(String(source.vertical))
    ? source.vertical as DocumentAssetPlacementVertical
    : defaultDocumentAssetPlacement.vertical;
  const offsetX = Math.max(-200, Math.min(200, Number.isFinite(Number(source.offsetX)) ? Math.round(Number(source.offsetX)) : 0));
  const offsetY = Math.max(-200, Math.min(200, Number.isFinite(Number(source.offsetY)) ? Math.round(Number(source.offsetY)) : 0));
  const scale = Math.max(50, Math.min(150, Number.isFinite(Number(source.scale)) ? Math.round(Number(source.scale)) : 100));
  return { horizontal, vertical, offsetX, offsetY, scale };
}

export const documentLogoPlacementKeyPattern = /^[a-z0-9-]{1,24}:[A-Z]{1,12}$/;

export function normalizeDocumentLogoPlacements(value: unknown): DocumentLogoPlacements {
  const parsed = typeof value === "string" ? (() => { try { return JSON.parse(value) as unknown; } catch { return {}; } })() : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const result: DocumentLogoPlacements = {};
  let count = 0;
  for (const [key, placement] of Object.entries(parsed as Record<string, unknown>)) {
    if (count >= 16) break;
    if (!documentLogoPlacementKeyPattern.test(key)) continue;
    if (!placement || typeof placement !== "object") continue;
    result[key] = normalizeDocumentAssetPlacement(placement);
    count += 1;
  }
  return result;
}

export interface Todo {
  id: string;
  title: string;
  type: "customer" | "knowledge" | "exam" | "ocr" | "other";
  priority: "high" | "medium" | "normal";
  status?: "pending" | "in_progress";
  pinState?: "top" | "bottom" | "";
  sortOrder?: number;
  dueAt: string;
  ownerId: string;
  teamId: string;
  related: string;
  done: boolean;
  impactAmount?: number;
  createdAt?: string;
  historyAt?: string;
  customerId?: string;
  dealId?: string;
  reminderRuleId?: string;
  triggerKey?: string;
  snoozedFrom?: string;
  snoozeReason?: string;
  snoozeCount?: number;
  snoozedBy?: string;
  completedAt?: string;
  completedBy?: string;
  completionResult?: string;
  leadId?: string;
  prospectCandidateId?: string;
  tenantProspectId?: string;
  outreachChannel?: ProspectOutreachChannel;
  touchpointId?: string;
  cancelledAt?: string;
  cancellationReason?: string;
}

export interface PlanTask {
  id: string;
  title: string;
  phase: string;
  category: string;
  priority: "high" | "medium" | "normal";
  status: "planned" | "active" | "done" | "cancelled";
  dueAt: string;
  target: string;
  description: string;
  customerId?: string;
  leadId?: string;
  dealId?: string;
  completionResult?: string;
  completedAt?: string;
  cancellationReason?: string;
  cancelledAt?: string;
  rescheduledFrom?: string;
  rescheduledAt?: string;
  rescheduleReason?: string;
  ownerId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlanTemplate {
  id: string;
  section: "knowledge" | "persona" | "execution";
  title: string;
  summary: string;
  output: string;
  badge: string;
  badgeTone: string;
  phase: string;
  category: string;
  priority: "high" | "medium" | "normal";
  target: string;
  description: string;
  sortOrder: number;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export interface KnowledgeAsset {
  id: string;
  title: string;
  category: string;
  status: "published" | "draft" | "review" | "archived";
  ownerId: string;
  teamId?: string;
  version: string;
  sourceType?: "external_url" | "baidu_share" | "legacy";
  sourceUrl?: string;
  shareCode?: string;
  fileType?: "pdf" | "word" | "excel" | "image" | "video" | "archive" | "link" | "other";
  description?: string;
  /** 关联产品型号（用于按产品型号快速检索素材） */
  productModel?: string;
  /** 产品优势（多条标签化管理，一张图片/视频可关联多条优势） */
  productAdvantages?: string[];
  /** 照片/视频独立解释（结构、功能、技术细节、应用场景，每文件独立） */
  mediaDescription?: string;
  /** 销售使用说明（适用客户、适用阶段、推荐介绍话术） */
  salesUsageGuide?: string;
  tags?: string[];
  accessCount?: number;
  /** 人工校订标记（两池分层：核心池 verified ×1.0 / 长尾池 ×0.5）。默认 false。 */
  verified?: boolean;
  /** 归档原因（人工归档 / 批量归档 / 版本线性化覆盖），仅 status=archived 时有意义。 */
  archivedReason?: string;
  lastAccessedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SkillResource {
  id: string;
  name: string;
  category: string;
  version: string;
  summary: string;
  usageGuide: string;
  trainingGuide: string;
  optimizationAdvice: string;
  acquisitionInstructions: string;
  downloadUrl: string;
  extractionCode: string;
  tags: string[];
  author: string;
  license: string;
  status: "draft" | "published" | "archived";
  ownerId: string;
  teamId: string;
  accessCount: number;
  lastAccessedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Exam {
  id: string;
  title: string;
  category: string;
  status: "published" | "draft" | "scheduled" | "closed";
  passRate: number;
  questionCount: number;
  durationMinutes?: number;
  passScore?: number;
  targetRole?: "all" | "sales" | "manager";
  instructions?: string;
  startAt?: string;
  endAt?: string;
  maxAttempts?: number;
  allowReview?: boolean;
  /**
   * 发布目标：
   * - "assigned"（默认）：发布时点名，只有被指派的考生能考
   * - "library"：投到试卷库，同团队里符合 targetRole 的考生自己选着考（现场生成 assignment）
   */
  publishTarget?: ExamPublishTarget;
  publishedAt?: string;
  closedAt?: string;
  ownerId?: string;
  teamId?: string;
  updatedAt?: string;
}

/** 试卷发布目标：点名指派，还是公开到试卷库让人自己选。 */
export type ExamPublishTarget = "assigned" | "library";

/**
 * 借用他人 CLI 改卷的授权单。
 *
 * 考生默认只能用自己绑的 Runner；要用管理员的机器，必须先申请，管理员同意后
 * 在有效期内（默认 24 小时）系统才会把简答题派到那台 Runner 上。
 */
export interface ExamRunnerGrant {
  id: string;
  teamId: string;
  /** 申请人（考生）。 */
  requesterId: string;
  /** 被借用的 Runner 与其主人。 */
  runnerId: string;
  runnerOwnerId: string;
  runnerName: string;
  /** 关联考试（可为空，表示通用授权）。 */
  examId: string;
  reason: string;
  status: "pending" | "approved" | "rejected" | "revoked";
  expiresAt: string;
  decidedById: string;
  decidedAt: string;
  /** 这条授权实际被派单用了几次。管理员据此判断授权有没有真被用上。 */
  usedCount?: number;
  lastUsedAt?: string;
  lastUsedAttemptId?: string;
  createdAt: string;
  updatedAt: string;
}

/** 题型：单选、多选、简答（简答无选项，交卷后需人工批阅）。 */
export type ExamQuestionType = "single" | "multiple" | "short";

/** 批阅结果：得分率 0-100 + 评语，按题目 id 索引。 */
export interface ExamReviewEntry {
  score: number;
  comment?: string;
  reviewedAt?: string;
}

/**
 * 批阅状态：
 * - 缺省 / "none"：无主观题，交卷即出分
 * - "pending"：含简答题，已交卷待人工批阅（不计分、不进通过率）
 * - "reviewed"：已批阅，分数与通过判定已落地
 */
export type ExamReviewStatus = "none" | "pending" | "reviewed";

/** 批阅来源。自动链条是 本地 CLI → 模型 → 采分点启发式，人工批阅随时可覆盖。 */
/**
 * 判分来源：
 * - system：选择题由系统按发布快照里的标准答案直接判分（不经过任何批阅器）
 * - local-cli / model / heuristic / manual：简答题的四种批阅通道
 */
export type ExamGradingEngine = "system" | "local-cli" | "model" | "heuristic" | "manual";

export interface ExamQuestion {
  id: string;
  examId?: string;
  category: string;
  stem: string;
  options: string[];
  answerIndex: number;
  answerIndexes?: number[];
  questionType?: ExamQuestionType;
  tags?: string[];
  explanation: string;
  difficulty: "easy" | "medium" | "hard";
  /** 简答题参考答案（对考生保密，仅批阅人与出题人可见）。 */
  referenceAnswer?: string;
  /** 简答题采分点，批阅时提示用。 */
  keywords?: string[];
  /** 题目权重分；全部题目都为 0 时按题数等权，保持历史算分方式不变。 */
  points?: number;
  ownerId?: string;
  teamId?: string;
  updatedAt?: string;
}

export interface ExamQuestionLink {
  examId: string;
  questionId: string;
  sortOrder: number;
}

export interface ExamAssignment {
  id: string;
  examId: string;
  userId: string;
  assignedById: string;
  teamId: string;
  status: "pending" | "in_progress" | "submitted" | "passed" | "failed";
  attemptCount: number;
  bestScore: number;
  latestAttemptId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExamSnapshot {
  examId: string;
  questions: ExamQuestion[];
  rules: {
    durationMinutes: number;
    passScore: number;
    maxAttempts: number;
    allowReview: boolean;
  };
  createdAt: string;
}

export interface ExamAttempt {
  id: string;
  examId: string;
  userId: string;
  score: number;
  passed: boolean;
  /** 客观题存选项序号（单选 number / 多选 number[]），简答题存作答文本 string。 */
  answers: Record<string, number | number[] | string>;
  correctCount: number;
  totalQuestions: number;
  status?: "in_progress" | "submitted" | "auto_submitted";
  reviewStatus?: ExamReviewStatus;
  /** 逐题批阅结果，仅简答题有记录。 */
  reviews?: Record<string, ExamReviewEntry>;
  reviewedById?: string;
  reviewedAt?: string;
  /**
   * 这一份卷子最后是谁批的：本地 CLI / 模型 / 采分点启发式 / 人工。
   * 自动改卷失败降级时必须写清来源 —— 卷面要让人知道该不该复核。
   */
  gradingEngine?: ExamGradingEngine;
  /** 执行批阅的具体对象：Runner 名称或模型名。 */
  gradingRef?: string;
  /**
   * 批阅轮次：第 1 次自动批阅为 1，之后每次「重新批阅」+1。
   * 站内信幂等键带上它，重批后能重新通知，而不会把同一轮重复推送。
   */
  gradingRound?: number;
  /** 上一次重新批阅是谁发起的（审计用）。 */
  regradedById?: string;
  regradedAt?: string;
  /**
   * 本轮派单允许的执行时长（秒）。派单时写死在这一卷上，
   * 回收时按同一个值判超时，避免「派单 600 秒、回收 300 秒就降级」的口径错位。
   */
  gradingTimeoutSec?: number;
  /** 本地执行器任务 id，results 回收时用。 */
  gradingTaskId?: string;
  /** 实际承担改卷的 Runner（考生自绑 / 借用管理员），审计用。 */
  gradingRunnerId?: string;
  /** 借用管理员 Runner 时命中的授权单 id。 */
  gradingGrantId?: string;
  gradingStartedAt?: string;
  /** 降级原因、模型报错等，给管理员看的备注。 */
  gradingNote?: string;
  startedAt?: string;
  expiresAt?: string;
  updatedAt?: string;
  submittedAt: string;
}

export interface Product {
  id: string;
  nameZh: string;
  nameEn: string;
  model: string;
  category: string;
  unit: string;
  price: number;
  currency: string;
  hsCode: string;
  descriptionZh: string;
  descriptionEn: string;
  tags: string[];
  /** 内部货号 / SKU 编码。留空时视为用 model 当编码，不强制填。 */
  sku?: string;
  /** 材质，PI / CI 的商品描述常用（如 SUS304、ABS）。 */
  material?: string;
  /** 颜色，用于 PI / CI 的商品描述与客户选色。 */
  color?: string;
  /** 产品本体尺寸，自由文本（如 φ100×250 mm），与包装尺寸分开记。 */
  sizeSpec?: string;
  /** 单件净重 kg（N.W.），报关 / 提单必填项。 */
  netWeight?: number;
  /** 单件毛重 kg（G.W.），装柜与运费按它算。 */
  packWeight?: number;
  /** 外箱长 cm。 */
  packLength?: number;
  /** 外箱宽 cm。 */
  packWidth?: number;
  /** 外箱高 cm。 */
  packHeight?: number;
  /** 每箱装箱数（pcs/ctn），装柜量与订舱用。 */
  unitsPerCarton?: number;
  imageUrl: string;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export type ShipmentStatus = "draft" | "shipped" | "in_transit" | "delivered" | "exception";

export interface ShipmentItem {
  id: string;
  /** 关联订单明细行；有它就能精确回写 shipped_qty，无需靠品名猜。 */
  orderItemId?: string;
  productName: string;
  model: string;
  hsCode: string;
  quantity: number;
  unit: string;
  netWeight: number;
  grossWeight: number;
  length: number;
  width: number;
  height: number;
  volume: number;
  note: string;
}

export interface Shipment {
  id: string;
  shipmentNo: string;
  dealId: string;
  dealTitle: string;
  customerName: string;
  /** 运输单自身的目的地信息；地图和物流视图优先使用这些字段。 */
  destinationCountry?: string;
  destinationPort?: string;
  destinationAddress?: string;
  courier: string;
  trackingCode: string;
  trackingImageUrl: string;
  status: ShipmentStatus;
  /** 状态来源：草稿/本地手填为 local；交运后由承运商官网同步为 carrier */
  statusSource: "local" | "carrier";
  /** 最近一次物流同步时间(ISO) */
  lastSyncedAt?: string;
  /** 同步错误信息(无轨迹/官网异常等) */
  syncError?: string;
  /** 官网轨迹节点(承运商返回) */
  trackingEvents?: TrackingEvent[];
  shippedAt: string;
  estimatedArrival: string;
  note: string;
  items: ShipmentItem[];
  /** 关联订单（可空：历史发货单只挂商机）。 */
  orderId?: string;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export type OrderStatus =
  | "pending"
  | "confirmed"
  | "in_production"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "completed"
  | "cancelled";

export interface OrderItem {
  id: string;
  /** 扁平数组存储，必须自带归属；不靠外层 order 隐式绑定。 */
  orderId: string;
  lineNo: number;
  product: string;
  spec: string;
  qty: number;
  unit: string;
  unitPrice: number;
  amount: number;
  /** 已发数量：由发货单回写，用于派生履约进度（不是状态）。 */
  shippedQty: number;
  remark: string;
}

export interface Order {
  id: string;
  /** CRM 系统编号（`GJ-SO-YYMM-NNNN`），自动生成、不可改，只用于系统内定位。 */
  orderNo: string;
  /**
   * 公司自己的订单号（合同号 / 生产单号 / 财务单号一类），业务员手工录入。
   * `orderNo` 是系统流水号，不等于公司对外用的真实单号 —— 两者必须分开存、分开显示。
   * 可以为空：成交自动建单时还没拿到公司单号，后续补录。
   */
  companyOrderNo: string;
  dealId: string;
  /** 同一商机拆单时的序号；自动建单固定为 1。 */
  splitSeq: number;
  customerId: string;
  /** 客户名快照：客户改名后订单仍显示签约时的抬头。 */
  customerName: string;
  status: OrderStatus;
  currency: string;
  amount: number;
  incoterm: string;
  paymentTerm: string;
  portLoading: string;
  portDischarge: string;
  buyerPoNo: string;
  productionRequired: boolean;
  expectedShipAt: string;
  confirmedAt: string;
  shippedAt: string;
  deliveredAt: string;
  completedAt: string;
  cancelledAt: string;
  cancelReason: string;
  erpOrderNo: string;
  erpSyncStatus: "none" | "pending" | "synced" | "conflict";
  source: "deal_auto" | "manual" | "backfill";
  ownerId: string;
  teamId: string;
  remark: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type OrderEventType =
  | "created"
  | "status"
  | "note"
  | "file"
  | "shipment"
  | "document"
  | "payment"
  | "sync";

export interface OrderEvent {
  id: string;
  orderId: string;
  type: OrderEventType;
  fromStatus?: OrderStatus;
  toStatus?: OrderStatus;
  content: string;
  operatorId: string;
  refType?: string;
  refId?: string;
  createdAt: string;
}

export interface OrderFile {
  id: string;
  orderId: string;
  /** 指向文件中心 knowledge_assets.id；订单不存文件本体。 */
  assetId: string;
  kind: "contract" | "pi" | "ci" | "pl" | "inspection" | "other";
  note: string;
  createdBy: string;
  createdAt: string;
  /**
   * M6 收编：这一行已经对应到文件中心的具体文件（files.id）。
   * 非空时订单详情不再读这条旧记录，而是读 files 那条 —— 双读要能收敛成单读。
   */
  supersededByFileId?: string;
}

export interface TrackingEvent {
  id: string;
  time: string;
  status: ShipmentStatus;
  location: string;
  description: string;
}

export type LogLevel = "info" | "success" | "warning" | "error";

export type LogCategory = "auth" | "product" | "shipment" | "system";

export interface LogEntry {
  id: string;
  level: LogLevel;
  category: LogCategory;
  action: string;
  message: string;
  actorId: string;
  actorName: string;
  meta: Record<string, unknown>;
  createdAt: string;
  ownerId: string;
  teamId: string;
}

export interface Reminder {
  id: string;
  title: string;
  rule: string;
  dueAt: string;
  ownerId: string;
  teamId: string;
  channel: "站内" | "邮件" | "企业微信";
  status: "enabled" | "disabled";
  ruleType?: "quote_no_reply" | "sample_feedback" | "inactive_customer" | "high_value_revisit" | "custom_due";
  targetStage?: string;
  days?: number;
  timeUnit?: "minute" | "day" | "hour" | "week";
  targetCustomerIds?: string[];
  /**
   * 是否在待办中心生成待办（界面上是「生成待办中心任务」勾选项）。
   * - false：规则照周期匹配，只更新命中/跳过统计，不产生任何待办；
   * - 未设置/true：命中且无「活的」待办时生成待办。
   * 新建规则由界面默认不勾选；历史规则迁移时按 true 保留原有行为。
   */
  generateTodo?: boolean;
  priority?: "high" | "medium" | "normal";
  enabled?: boolean;
  generatedCount?: number;
  targetOwnerId?: string;
  lastRunBy?: string;
  lastRunAt?: string;
  lastMatchedCount?: number;
  lastCreatedCount?: number;
  lastSkippedCount?: number;
  lastFailedCount?: number;
  lastError?: string;
  /**
   * 最近一次运行「为什么没生成待办」的原因聚合，供界面直接显示（而不只是"跳过 1"）。
   * 原因枚举：
   * - `generate-disabled`：规则未勾选「生成待办中心任务」，只统计不生成；
   * - `active-todo`：该客户已有未完成的提醒待办，先不重复催办；
   * - `cooldown`：上一条待办已完成，但还没到规则阈值的重新计时点。
   */
  lastSkipReasons?: ReminderSkipReasonBucket[];
}

export type ReminderSkipReason = "generate-disabled" | "active-todo" | "cooldown";

export interface ReminderSkipReasonBucket {
  reason: ReminderSkipReason;
  count: number;
  /** 被跳过的客户名样本（最多 3 个），让用户一眼看出是谁被跳过。 */
  customers?: string[];
}

export interface ImportExportJob {
  id: string;
  name: string;
  type: "import" | "export";
  rows: number;
  status: "done" | "review" | "failed";
  operatorId: string;
  createdAt: string;
}

export interface ProblemItem {
  id: string;
  title: string;
  category: string;
  severity: "high" | "medium" | "low";
  status: "open" | "solving" | "resolved";
  ownerId: string;
  teamId: string;
  relatedCustomer: string;
  rootCause: string;
  solution: string;
  nextAction: string;
  dueAt: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface Memo {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string;
  customerId: string;
  dealId: string;
  ownerId: string;
  teamId: string;
  pinned: boolean;
  archived: boolean;
  deletedAt: string;
  updatedAt: string;
}

export interface Competitor {
  id: string;
  company: string;
  country: string;
  segment: string;
  threatLevel: "high" | "medium" | "low";
  website: string;
  strengths: string;
  weaknesses: string;
  competingProducts: string;
  ourStrategy: string;
  /** 市场定位：高端 / 中端 / 低端 */
  marketPositioning?: "高端" | "中端" | "低端";
  /** 参考价格区间 */
  priceRange?: string;
  /** 当前基准参考价（用于降价/调价预警） */
  referencePrice?: number;
  /** 上次基准参考价 */
  previousPrice?: number;
  /** 报价最近更新时间 */
  priceUpdatedAt?: string;
  /** 竞品最新型号 */
  latestModel?: string;
  /** 新型号记录时间 */
  latestModelAt?: string;
  /** 品牌实力 */
  brandStrength?: string;
  /** 产品实力 */
  productStrength?: string;
  /** 客户选择竞品的痛点/原因 */
  customerPainPoints?: string;
  /** 我方突破机会 */
  ourOpportunity?: string;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export type PeerRelation = "互补" | "竞争" | "互相推荐";

export const PEER_RELATIONS: PeerRelation[] = ["互补", "竞争", "互相推荐"];

export interface Peer {
  id: string;
  company: string;
  country: string;
  /** 行业介绍：主营业务、产品线、规模等 */
  industry: string;
  /** 与我方关系（可多选） */
  relations: PeerRelation[];
  contact: string;
  phone: string;
  email: string;
  wechat: string;
  website: string;
  remark: string;
  source: string;
  ownerId: string;
  teamId: string;
  /**
   * 同行池状态：
   * - private：只在自己的「我的同行」池里（默认）
   * - shared：已推送到全公司共享池，归属与 teamId 都不变，只是对所有人可见
   */
  poolStatus?: "private" | "shared";
  /** 推送人 id */
  sharedBy?: string;
  sharedAt?: string;
  shareReason?: string;
  /** 推送时所在团队，用于共享池展示来源（teamId 不因推送改变） */
  sharedFromTeamId?: string;
  /** 从共享池收录时记录来源同行 id，便于溯源；自己新建的为空 */
  adoptedFromPeerId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CaseStudy {
  id: string;
  title: string;
  customer: string;
  country: string;
  product: string;
  industry: string;
  result: string;
  story: string;
  reusablePoints: string;
  status: "draft" | "published";
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export type CommissionRuleType = "rate" | "fixed" | "tier" | "gross_profit" | "none";

export type CommissionRecordStatus = "draft" | "confirmed" | "reviewed" | "locked";

export type CommissionCalculationStatus = "pending" | "calculated" | "reviewed" | "locked";

export interface CommissionProduct {
  id: string;
  name: string;
  category: string;
  model: string;
  currency: string;
  defaultPrice: number;
  costPrice: number;
  status: "active" | "disabled";
  remark: string;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export interface CommissionRule {
  id: string;
  productId: string;
  ruleType: CommissionRuleType;
  rate: number;
  fixedAmount: number;
  tierJson: string;
  grossProfitRate: number;
  effectiveFrom: string;
  effectiveTo: string;
  enabled: boolean;
  remark: string;
  createdBy: string;
  createdAt: string;
}

export interface MonthlySalesRecord {
  id: string;
  month: string;
  ownerId: string;
  teamId: string;
  customerId: string;
  customerName: string;
  dealId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  salesAmount: number;
  currency: string;
  exchangeRate: number;
  exchangeRateDate: string;
  exchangeRateSource: "pending" | "manual" | "finance";
  settlementCurrency: string;
  settlementAmount: number;
  basisType: "deal_amount" | "receipt";
  basisDate: string;
  dealArchivedAt: string;
  sourceType: "deal" | "manual" | "adjusted";
  status: CommissionRecordStatus;
  edited: boolean;
  editNote: string;
  lastEditedBy: string;
  lastEditedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SalesRecordAudit {
  id: string;
  recordId: string;
  fieldName: string;
  oldValue: string;
  newValue: string;
  reason: string;
  operatorId: string;
  operatorName: string;
  createdAt: string;
}

export interface CommissionCalculation {
  id: string;
  month: string;
  ownerId: string;
  teamId: string;
  salesAmount: number;
  autoCommission: number;
  manualAdjustment: number;
  finalCommission: number;
  status: CommissionCalculationStatus;
  version: number;
  isCurrent: boolean;
  calculatedAt: string;
  reviewedBy: string;
  reviewedAt: string;
  lockedBy: string;
  lockedAt: string;
  unlockReason: string;
}

export interface CommissionItem {
  id: string;
  calculationId: string;
  recordId: string;
  productId: string;
  itemType: "auto" | "bonus" | "deduction" | "subsidy" | "refund" | "special" | "other";
  sourceType: "auto" | "manual";
  ruleSnapshotJson: string;
  salesAmount: number;
  autoAmount: number;
  manualAmount: number;
  finalAmount: number;
  remark: string;
  createdBy: string;
  createdAt: string;
}

export interface CommissionExport {
  id: string;
  month: string;
  scopeType: "self" | "team" | "all";
  scopeOwnerId: string;
  fileType: "xlsx" | "csv";
  rows: number;
  exportedBy: string;
  createdAt: string;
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
  idempotencyKey?: string;
  readAt: string;
  createdAt: string;
  updatedAt: string;
}
