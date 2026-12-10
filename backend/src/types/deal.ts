// 商机、报价历史、采购信号、转化反馈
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

export type ProcurementSignalStatus =
  | "needs_review"
  | "confirmed"
  | "dismissed"
  | "expired";

export interface ProcurementSignal {
  id: string;
  teamId: string;
  ownerId: string;
  prospectCandidateId: string;
  tenantProspectId?: string;
  organizationId?: string;
  leadId?: string;
  customerId?: string;
  sourceTouchpointId: string;
  sourceType: "buyer_reply" | "manual" | "provider";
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
  status: ProcurementSignalStatus;
  observedAt: string;
  validUntil: string;
  dismissedReason?: string;
  createdAt: string;
  updatedAt: string;
}

export type DealRecommendationStatus =
  | "generated"
  | "dismissed"
  | "linked_existing_deal"
  | "converted_by_user"
  | "expired";

export interface DealRecommendation {
  id: string;
  signalId: string;
  teamId: string;
  ownerId: string;
  prospectCandidateId: string;
  tenantProspectId?: string;
  organizationId?: string;
  leadId?: string;
  customerId?: string;
  suggestedTitle: string;
  suggestedProduct: string;
  suggestedQuantity: number;
  suggestedUnitPrice: number;
  suggestedAmount: number;
  currency: string;
  initialStage: "询盘";
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
  reasonCodes: string[];
  missingFields: string[];
  evidenceRefs: string[];
  recommendationScore: number;
  duplicateDealIds: string[];
  status: DealRecommendationStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewReason?: string;
  linkedDealId?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export type AcquisitionOutcome = "won" | "lost";

export interface AcquisitionOutcomeFeedback {
  id: string;
  teamId: string;
  ownerId: string;
  dealId: string;
  customerId: string;
  leadId: string;
  prospectCandidateId: string;
  tenantProspectId: string;
  organizationId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  runId: string;
  providerCodes: string[];
  icpAssessmentId: string;
  icpPolicyId: string;
  outcome: AcquisitionOutcome;
  amount: number;
  currency: string;
  reasonCategory: string;
  reason: string;
  closedAt: string;
  attributionConfidence: number;
  attributionReasonCodes: string[];
  payloadHash: string;
  createdAt: string;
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
  stage: "询盘" | "已联系" | "已报价" | "样品" | "谈判" | "成交" | "丢单";
  product: string;
  quantity: number;
  unitPrice: number;
  items?: DealItem[];
  amount: number;
  currency: string;
  amountType: "estimate" | "quoted" | "won";
  ownerId: string;
  teamId: string;
  nextAction: string;
  nextActionAt: string;
  expectedCloseAt: string;
  stageChangedAt: string;
  closedAt?: string;
  wonReason?: string;
  lostReason?: string;
  lostReasonCategory?: string;
  revisitAt?: string;
  archivedAt?: string;
  /** 成交后自动生成的订单 id（补偿锚点：为空即「成交未建单」）。 */
  orderId?: string;
  /** 关联的包装方案 id（packaging_plans.id）；为空表示尚未选定 */
  packagingPlanId?: string;
}

export type DealEventType = "created" | "updated" | "stage" | "follow_up" | "quote" | "sample" | "negotiation" | "payment" | "document" | "won" | "lost" | "archived" | "restored";

export interface DealEvent {
  id: string;
  dealId: string;
  type: DealEventType;
  content: string;
  operatorId: string;
  fromStage?: Deal["stage"];
  toStage?: Deal["stage"];
  nextAction?: string;
  nextActionAt?: string;
  relatedDocumentId?: string;
  createdAt: string;
}

export interface QuoteHistoryItem {
  productId: string;
  product: string;
  model: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  lineTotal: number;
}

export interface QuoteHistoryRecord {
  id: string;
  dealId: string;
  customerId: string;
  documentId: string;
  documentType: "PI" | "QUOTATION";
  documentNumber: string;
  documentRevision: number;
  issueDate: string;
  customerName: string;
  dealTitle: string;
  dealStage: Deal["stage"];
  currency: string;
  totalAmount: number;
  items: QuoteHistoryItem[];
  changes: string[];
  fingerprint: string;
  operatorId: string;
  operatorName: string;
  ownerId: string;
  teamId: string;
  quotedAt: string;
  exportedAt?: string;
}
