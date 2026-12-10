/**
 * 领域模型 · 商机、报价明细、待办与计划
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import type { ProspectOutreachChannel } from "./prospect";

export interface Todo {
  id: string;
  title: string;
  type: string;
  priority: string;
  status?: string;
  pinState?: string;
  sortOrder?: number;
  dueAt: string;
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

export interface DealItem {
  id: string;
  productId?: string;
  product: string;
  model?: string;
  quantity: number;
  unitPrice: number;
}

export interface Deal {
  id: string;
  customerId: string;
  title: string;
  stage: string;
  product?: string;
  quantity?: number;
  unitPrice?: number;
  items?: DealItem[];
  amount: number;
  currency: string;
  amountType: "estimate" | "quoted" | "won";
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
  stageChangedAt: string;
  closedAt?: string;
  /** 成交自动建单后回写的订单 id：商机详情据此提供「查看订单」入口。 */
  orderId?: string;
  /** 关联的包装方案 id（packaging_plans.id）；为空表示未关联 */
  packagingPlanId?: string;
  wonReason?: string;
  lostReason?: string;
  lostReasonCategory?: string;
  revisitAt?: string;
  archivedAt?: string;
}

export interface DealEvent {
  id: string;
  dealId: string;
  type: string;
  content: string;
  operatorId: string;
  operatorName?: string;
  fromStage?: string;
  toStage?: string;
  nextAction?: string;
  nextActionAt?: string;
  relatedDocumentId?: string;
  createdAt: string;
}

export interface Reminder {
  id: string;
  title: string;
  rule: string;
  dueAt: string;
  channel: string;
  status: string;
  ruleType?: string;
  targetStage?: string;
  days?: number;
  timeUnit?: "minute" | "day" | "hour" | "week";
  targetCustomerIds?: string[];
  /** 是否在待办中心生成待办（表单里的「生成待办中心任务」勾选项）。不勾 = 只匹配统计，不产生待办。 */
  generateTodo?: boolean;
  /** 最近一次运行「为什么没生成」的原因聚合（后端 lastSkipReasons），用于在卡片上直接说明跳过原因。 */
  lastSkipReasons?: Array<{ reason: "generate-disabled" | "active-todo" | "cooldown"; count: number; customers?: string[] }>;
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
}

export type ProcurementEvidenceType =
  | "quote_request"
  | "product_requirement"
  | "quantity"
  | "sample_request"
  | "purchase_timeline"
  | "target_price"
  | "certification"
  | "delivery"
  | "project_tender"
  | "manual_confirmation";

export interface ProcurementSignal {
  id: string;
  evidenceTypes: ProcurementEvidenceType[];
  evidenceSummary: string;
  product: string;
  specification: string;
  quantity: number;
  quantityType: "unknown" | "sample" | "trial" | "forecast" | "order";
  targetPrice: number;
  currency: string;
  priceBasis: string;
  deliveryRequirement: string;
  certificationRequirement: string;
  purchaseTimeline: string;
  projectName: string;
  buyerRole: string;
  nextAction: string;
  confidence: number;
  status: "needs_review" | "confirmed" | "dismissed" | "expired";
  observedAt: string;
  validUntil: string;
}

export interface DealRecommendation {
  id: string;
  customerId?: string;
  suggestedTitle: string;
  suggestedProduct: string;
  suggestedQuantity: number;
  suggestedUnitPrice: number;
  suggestedAmount: number;
  currency: string;
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
  reasonTexts: string[];
  missingFields: string[];
  recommendationScore: number;
  status: "generated" | "dismissed" | "linked_existing_deal" | "converted_by_user" | "expired";
  linkedDealId?: string;
  duplicateDeals: Array<Pick<Deal, "id" | "title" | "product" | "stage" | "amount" | "currency">>;
}

export interface ProcurementContext {
  prospectCandidateId?: string;
  signals: ProcurementSignal[];
  recommendations: DealRecommendation[];
}

export interface Memo {
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string;
  customerId: string;
  dealId: string;
  pinned: boolean;
  archived: boolean;
  deletedAt: string;
  updatedAt: string;
}

export interface MemoDraft {
  title: string;
  content: string;
  category: string;
  tags: string;
  customerId: string;
  dealId: string;
  serverUpdatedAt: string;
  draftAt: string;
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
  updatedAt: string;
}
