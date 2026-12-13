/**
 * 领域模型 · 外贸单证及其素材/历史
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
export interface ImportExportJob {
  id: string;
  name: string;
  type: string;
  rows: number;
  status: string;
  createdAt: string;
}

export interface TradeDocumentItem {
  id: string;
  lineType?: "product" | "shipping_cost";
  productId?: string;
  imageUrl?: string;
  product: string;
  model: string;
  /** 货号：定制C 单据在品名下显示 SKU 小字 */
  sku?: string;
  material?: string;
  finish?: string;
  hsCode: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  originCountry: string;
  weightKg: number;
  packageCount: number;
  brand?: string;
  brandType?: string;
  exportBenefit?: string;
  inspectionCode?: string;
  productEnglish?: string;
}

interface TradeDocumentImportEvidence {
  field: string;
  value: string;
  source: string;
  confidence: number;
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
  recognitionSource?: "import" | "ocr";
  recognitionTemplate?: {
    templateId: string;
    familyId: string;
    name: string;
    version: number;
    matchScore: number;
    matchedAt: string;
  };
  createdDocumentId?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TradeDocumentRecognitionTemplate {
  id: string;
  familyId: string;
  version: number;
  name: string;
  documentType: TradeDocument["type"];
  sourceKind: "import" | "ocr";
  status: "active" | "archived";
  createdBy: string;
  createdAt: string;
  archivedAt?: string;
}

export interface CustomsDocument {
  id: string;
  customerId: string;
  dealId: string;
  tradeDocumentId?: string;
  number: string;
  issueDate: string;
  shipper: string;
  shipperAddress: string;
  shipperTaxNo: string;
  consignee: string;
  consigneeAddress: string;
  manufacturer: string;
  manufacturerTaxNo: string;
  transportMode: string;
  vesselName: string;
  exitPort: string;
  exitDate: string;
  tradeMode: string;
  supervisionMode: string;
  tradeCountry: string;
  destinationCountry: string;
  packageType: string;
  packageCount: number;
  grossWeight: number;
  netWeight: number;
  tradeMethod: string;
  contractNo: string;
  currency: string;
  incoterm: string;
  paymentTerm: string;
  notes: string;
  status: "draft" | "ready" | "exported";
  ownerId: string;
  teamId: string;
  updatedAt: string;
  items: TradeDocumentItem[];
}

export interface CustomsGenerationSource {
  type: "trade_document" | "deal";
  label: string;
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
  orderNo?: string;
  purchaseRef?: string;
  buyerPhone?: string;
  buyerEmail?: string;
  buyerTaxNo?: string;
  /** 独立收货方地址：为空时沿用买方地址 */
  consigneeAddress?: string;
  /** 交期，例如「定金到账后 45 天」 */
  deliveryTime?: string;
  /** 定金比例（百分比 0~100） */
  depositPercent?: number;
  /** 整单折扣金额（正数，从合计里减） */
  discount?: number;
  /** 运输唛头：逐件包装信息 */
  packages?: TradeDocumentPackage[];
  /** 选用的包装方案（packaging_plans.id）；packages 可独立于它被手工调整 */
  packagingPlanId?: string;
  /** 方案名快照：方案被改名或删除后，单据上仍能看出当初选的是哪一版 */
  packagingPlanName?: string;
}

export interface TradeDocumentPackage {
  id: string;
  label?: string;
  contents?: string;
  model?: string;
  netWeight?: number;
  grossWeight?: number;
  dimensions?: string;
  destination?: string;
}

export interface TradeDocument {
  id: string;
  customerId: string;
  dealId: string;
  revision: number;
  derivedFromDocumentId?: string;
  derivedFromType?: TradeDocument["type"];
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
  /** 定制C（湛蓝制式）补充字段：参考件比标准单据多出来的格子，统一放一个 JSON。 */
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
  ownerId?: string;
  teamId?: string;
  updatedAt: string;
  items: TradeDocumentItem[];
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
  /** 按「模板风格:单据类型」分开记的 Logo 位置与大小（如 custom-b:PI） */
  logoPlacements?: DocumentLogoPlacements;
}

interface DocumentStampSnapshot {
  name: string;
  imageUrl: string;
  placement?: DocumentAssetPlacement;
}

export interface DocumentAssetPlacement {
  horizontal: "template" | "left" | "center" | "right";
  vertical: "template" | "top" | "middle" | "bottom";
  offsetX: number;
  offsetY: number;
  scale: number;
}

export type DocumentLogoPlacements = Record<string, DocumentAssetPlacement>;

export const DOCUMENT_LOGO_TEMPLATE_SLOTS: Array<{ key: string; label: string; hint: string; excel?: boolean }> = [
  { key: "custom-b:PI", label: "定制B · PI", hint: "定制B 的 PI 版式：Logo 在右上角，位移以右上角为原点", excel: false },
  { key: "custom-b:PO", label: "定制B · PO", hint: "定制B 的 PO 版式：Logo 在左上角，位移以左上角为原点", excel: false },
  { key: "", label: "通用（Excel 导出）", hint: "九宫格锚点 + 位移/缩放，作用于 Excel 模板导出", excel: true }
];

export function documentLogoPlacementKey(templateStyle: string | undefined, documentType: string) {
  return `${templateStyle || "rose"}:${documentType}`;
}

interface DocumentSignatureSnapshot {
  name: string;
  signerName: string;
  signerTitle: string;
  imageUrl: string;
}

export interface DocumentLetterhead extends DocumentLetterheadSnapshot {
  id: string;
  teamId: string;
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

export interface DocumentStamp extends DocumentStampSnapshot {
  id: string;
  teamId: string;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface DocumentSignature extends DocumentSignatureSnapshot {
  id: string;
  teamId: string;
  isDefault: boolean;
  enabled: boolean;
  updatedBy: string;
  updatedAt: string;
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

export interface DocumentAssetsResponse {
  letterheads: DocumentLetterhead[];
  stamps: DocumentStamp[];
  signatures: DocumentSignature[];
  canManage: boolean;
}

export interface TradeDocumentHistoryResponse {
  documents: TradeDocument[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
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
  dealStage: string;
  currency: string;
  totalAmount: number;
  items: QuoteHistoryItem[];
  changes: string[];
  operatorId: string;
  operatorName: string;
  quotedAt: string;
  exportedAt?: string;
}

export interface QuoteHistoryResponse {
  records: QuoteHistoryRecord[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  summary: {
    recordCount: number;
    customerCount: number;
    dealCount: number;
    productCount: number;
    totals: Record<string, number>;
  };
  productAnalysis?: {
    rows: QuoteProductAnalysisRow[];
    overall: QuoteProductRangeRow[];
    countryRanges: QuoteProductRangeRow[];
    detailRecords: QuoteHistoryRecord[];
    totalRecords: number;
  };
}

interface QuoteProductRangeRow {
  country: string;
  currency: string;
  quoteCount: number;
  countryCount: number;
  minUnitPrice: number;
  maxUnitPrice: number;
  averageUnitPrice: number;
  latestUnitPrice: number;
  latestQuotedAt: string;
}

export interface QuoteProductAnalysisRow {
  productId: string;
  product: string;
  model: string;
  country: string;
  currency: string;
  quoteCount: number;
  minUnitPrice: number;
  maxUnitPrice: number;
  averageUnitPrice: number;
  latestUnitPrice: number;
  latestQuotedAt: string;
  latestCustomerName: string;
  latestDocumentNumber: string;
  recordIds: string[];
}
