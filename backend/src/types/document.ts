// 单据与资产（信纸/印章/签名/识别模板/OCR）
export type DocumentAssetPlacementHorizontal = "template" | "left" | "center" | "right";

export type DocumentAssetPlacementVertical = "template" | "top" | "middle" | "bottom";

export interface DocumentAssetPlacement {
  horizontal: DocumentAssetPlacementHorizontal;
  vertical: DocumentAssetPlacementVertical;
  offsetX: number;
  offsetY: number;
  scale: number;
}

export type DocumentLogoPlacements = Record<string, DocumentAssetPlacement>;

export interface DocumentLetterhead {
  id: string;
  teamId: string;
  name: string;
  companyName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  bankInfo: string;
  contact: string;
  taxNo: string;
  logoUrl: string;
  logoPlacement?: DocumentAssetPlacement;
  logoPlacements?: DocumentLogoPlacements;
  matchCountries: string[];
  matchCurrencies: string[];
  matchDocumentTypes: TradeDocument["type"][];
  matchPriority: number;
  stampId: string;
  signatureId: string;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface DocumentStamp {
  id: string;
  teamId: string;
  name: string;
  imageUrl: string;
  placement?: DocumentAssetPlacement;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface DocumentSignature {
  id: string;
  teamId: string;
  name: string;
  signerName: string;
  signerTitle: string;
  imageUrl: string;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface DocumentLetterheadSnapshot {
  name: string;
  companyName: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  bankInfo: string;
  contact: string;
  taxNo: string;
  logoUrl: string;
  logoPlacement?: DocumentAssetPlacement;
  logoPlacements?: DocumentLogoPlacements;
}

export interface DocumentStampSnapshot {
  name: string;
  imageUrl: string;
  placement?: DocumentAssetPlacement;
}

export interface DocumentSignatureSnapshot {
  name: string;
  signerName: string;
  signerTitle: string;
  imageUrl: string;
}

export interface DocumentDefaultProfile {
  teamId: string;
  seller: string;
  brandMarkText: string;
  sellerAddress: string;
  sellerContact: string;
  sellerPhone: string;
  sellerEmail: string;
  sellerWebsite: string;
  sellerTaxNo: string;
  bankInfo: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  shippingMethod: string;
  portLoading: string;
  validityDays: number;
  notes: string;
  language: TradeDocument["language"];
  templateStyle: TradeDocument["templateStyle"];
  letterheadId: string;
  stampId: string;
  signatureId: string;
  includeProductImages: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface OcrJob {
  id: string;
  status: "waiting" | "uploaded" | "recognized" | "synced" | "failed";
  confidence: number;
  fields: Record<string, string>;
  batchId?: string;
  sourceFileName?: string;
  errorMessage?: string;
  createdAt?: string;
  ownerId: string;
  teamId: string;
}

export interface TradeDocumentItem {
  id: string;
  lineType?: "product" | "shipping_cost";
  productId?: string;
  imageUrl?: string;
  product: string;
  model: string;
  material?: string;
  finish?: string;
  hsCode: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  originCountry: string;
  weightKg: number;
  packageCount: number;
  // 报关资料相关扩展字段
  brand?: string;
  brandType?: string;
  exportBenefit?: string;
  inspectionCode?: string;
  productEnglish?: string;
}

export interface TradeDocumentImportEvidence {
  field: string;
  value: string;
  source: string;
  confidence: number;
}

export type TradeDocumentRecognitionSource = "import" | "ocr";

export interface TradeDocumentRecognitionFieldRule {
  field: Exclude<keyof TradeDocumentImportDraft, "items" | "type" | "language" | "templateStyle" | "customerId" | "dealId" | "title">;
  labels: string[];
}

export interface TradeDocumentRecognitionTemplate {
  id: string;
  familyId: string;
  version: number;
  name: string;
  documentType: TradeDocument["type"];
  sourceKind: TradeDocumentRecognitionSource;
  status: "active" | "archived";
  fingerprint: {
    anchors: string[];
    sellerHint?: string;
  };
  fieldRules: TradeDocumentRecognitionFieldRule[];
  itemColumnRules: Partial<Record<"product" | "model" | "material" | "finish" | "hsCode" | "quantity" | "unit" | "unitPrice" | "amount" | "originCountry" | "weightKg" | "packageCount", string[]>>;
  sampleAnalysisId: string;
  createdBy: string;
  teamId: string;
  createdAt: string;
  archivedAt?: string;
}

export interface TradeDocumentRecognitionTemplateSnapshot {
  templateId: string;
  familyId: string;
  name: string;
  version: number;
  matchScore: number;
  matchedAt: string;
}

export interface TradeDocumentImportDraft {
  customerId: string;
  dealId: string;
  type: TradeDocument["type"];
  title: string;
  number: string;
  issueDate: string;
  buyer: string;
  buyerAddress: string;
  buyerContact: string;
  seller: string;
  sellerAddress: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  shippingMethod: string;
  portLoading: string;
  portDischarge: string;
  validityDate: string;
  bankInfo: string;
  notes: string;
  language: TradeDocument["language"];
  templateStyle: TradeDocument["templateStyle"];
  items: TradeDocumentItem[];
}

export interface TradeDocumentImportAnalysis {
  id: string;
  sourceFileName: string;
  sourceMime: string;
  sourceStorageKey: string;
  sourceSha256: string;
  sourceSize: number;
  status: "needs_review" | "confirmed" | "failed";
  detectedType: TradeDocument["type"];
  confidence: number;
  extractedDocument: TradeDocumentImportDraft;
  fieldEvidence: TradeDocumentImportEvidence[];
  warnings: string[];
  sourcePreview: string[];
  calculatedTotal: number;
  declaredTotal?: number;
  totalDifference?: number;
  recognitionSource?: TradeDocumentRecognitionSource;
  recognitionTemplate?: TradeDocumentRecognitionTemplateSnapshot;
  createdDocumentId?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  ownerId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomsDocument {
  id: string;
  customerId: string;
  dealId: string;
  tradeDocumentId?: string;
  number: string;
  issueDate: string;
  // 发货人信息
  shipper: string;
  shipperAddress: string;
  shipperTaxNo: string;
  // 收货人信息
  consignee: string;
  consigneeAddress: string;
  // 生产销售单位
  manufacturer: string;
  manufacturerTaxNo: string;
  // 运输信息
  transportMode: string;
  vesselName: string;
  exitPort: string;
  exitDate: string;
  tradeMode: string;
  supervisionMode: string;
  // 贸易信息
  tradeCountry: string;
  destinationCountry: string;
  packageType: string;
  packageCount: number;
  grossWeight: number;
  netWeight: number;
  tradeMethod: string;
  contractNo: string;
  // 支付信息
  currency: string;
  incoterm: string;
  paymentTerm: string;
  // 其他信息
  notes: string;
  status: "draft" | "ready" | "exported";
  ownerId: string;
  teamId: string;
  updatedAt: string;
  items: TradeDocumentItem[];
}

export interface TradeDocumentAudit {
  id: string;
  field: string;
  oldValue: string;
  newValue: string;
  operatorId: string;
  operatorName: string;
  createdAt: string;
}

export interface TradeDocumentSendRecord {
  id: string;
  channel: "email" | "whatsapp" | "wechat" | "manual";
  recipient: string;
  message: string;
  operatorId: string;
  operatorName: string;
  createdAt: string;
}

export interface TradeDocumentTemplateData {
  /** 客户订单号（参考件的 PEDIDO Nº / ORDER NO.） */
  orderNo?: string;
  /** 客户采购参考号（PURCHASE REF.） */
  purchaseRef?: string;
  buyerPhone?: string;
  buyerEmail?: string;
  buyerTaxNo?: string;
  /** 独立收货方地址：为空时沿用买方地址 */
  consigneeAddress?: string;
  /** 交期，例如「定金到账后 45 天」 */
  deliveryTime?: string;
  /** 定金比例（百分比，0~100） */
  depositPercent?: number;
  /** 整单折扣金额（正数，从合计里减） */
  discount?: number;
  /** 运输唛头用：逐件包装信息 */
  packages?: TradeDocumentPackage[];
  /** 选用的包装方案 id（只记引用；包装件本体逐件落在 packages） */
  packagingPlanId?: string;
  /** 包装方案名称快照：方案库删除后单据仍显示当初的名字 */
  packagingPlanName?: string;
}

export interface TradeDocumentPackage {
  id: string;
  /** 包装类型 / 归属设备，例如「主机框架 / Main frame」 */
  label?: string;
  /** 箱内物品说明 */
  contents?: string;
  /** 设备型号 + 件号，例如「JW-T7 PRO #1」 */
  model?: string;
  netWeight?: number;
  grossWeight?: number;
  /** 外尺寸，例如「420 × 220 × 260 CM」 */
  dimensions?: string;
  /** 该包装件的目的地，留空沿用目的港 */
  destination?: string;
}

export interface TradeDocument {
  id: string;
  customerId: string;
  dealId: string;
  revision: number;
  derivedFromDocumentId?: string;
  derivedFromType?: TradeDocument["type"];
  /** 关联订单（可空：历史单证只挂商机/客户）。 */
  orderId?: string;
  importAnalysisId?: string;
  importSourceFileName?: string;
  importSourceSha256?: string;
  type: "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING" | "MARKS";
  title: string;
  number: string;
  issueDate: string;
  buyer: string;
  buyerAddress: string;
  buyerContact: string;
  seller: string;
  brandMarkText?: string;
  sellerAddress: string;
  sellerContact?: string;
  sellerPhone?: string;
  sellerEmail?: string;
  sellerWebsite?: string;
  sellerTaxNo?: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  shippingMethod: string;
  portLoading: string;
  portDischarge: string;
  validityDate: string;
  bankInfo: string;
  notes: string;
  language: "EN" | "ES" | "RU" | "AR" | "ZH";
  templateStyle: "executive" | "classic" | "compact" | "indigo" | "emerald" | "rose" | "slate" | "amber" | "longtec" | "custom-b" | "custom-c";
  /**
   * 定制C 的补充字段（湛蓝制式单据）。
   * 只有一个 JSON 列承载，避免为每家客户的制式单据往 trade_documents 上加一排空列；
   * 标准字段（买方/卖方/条款/明细）仍然走原有列，这里只放参考件多出来的格子。
   */
  templateData?: TradeDocumentTemplateData;
  status: "draft" | "ready" | "pending_approval" | "approved" | "rejected" | "exported" | "void";
  approvalNote?: string;
  approvedAt?: string;
  approvedBy?: string;
  audits: TradeDocumentAudit[];
  sendRecords: TradeDocumentSendRecord[];
  letterheadId?: string;
  stampId?: string;
  signatureId?: string;
  includeProductImages?: boolean;
  letterheadSnapshot?: DocumentLetterheadSnapshot;
  stampSnapshot?: DocumentStampSnapshot;
  signatureSnapshot?: DocumentSignatureSnapshot;
  ownerId: string;
  teamId: string;
  updatedAt: string;
  items: TradeDocumentItem[];
  // 报关资料特有字段
  customsData?: CustomsDocument;
}
