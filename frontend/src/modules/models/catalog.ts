/**
 * 领域模型 · 产品、发货、供应商、包装、案例
 *
 * 由 models.ts 逐字拆出：只搬位置，未改任何定义。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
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
  imageUrl: string;
  /** 内部货号 / SKU 编码；留空则视为用 model 当编码。 */
  sku?: string;
  /** 材质，PI / CI 商品描述常用。 */
  material?: string;
  /** 颜色。 */
  color?: string;
  /** 产品本体尺寸，自由文本（如 φ100×250 mm）。 */
  sizeSpec?: string;
  /** 单件净重 kg（N.W.）。 */
  netWeight?: number;
  /** 单件毛重 kg（G.W.），装柜与运费按它算。 */
  packWeight?: number;
  /** 外箱长 / cm。 */
  packLength?: number;
  /** 外箱宽 / cm。 */
  packWidth?: number;
  /** 外箱高 / cm。 */
  packHeight?: number;
  /** 每箱装箱数 pcs/ctn。 */
  unitsPerCarton?: number;
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

export type ShipmentStatus = "draft" | "shipped" | "in_transit" | "delivered" | "exception";

export interface ShipmentItem {
  id: string;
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
  /** 关联订单：有它才能从发货单跳回履约主档。 */
  orderId?: string;
  customerName: string;
  destinationCountry?: string;
  destinationPort?: string;
  destinationAddress?: string;
  courier: string;
  trackingCode: string;
  trackingImageUrl: string;
  status: ShipmentStatus;
  statusSource: "local" | "carrier";
  lastSyncedAt?: string;
  syncError?: string;
  trackingEvents?: TrackingEvent[];
  shippedAt: string;
  estimatedArrival: string;
  note: string;
  items: ShipmentItem[];
  ownerId: string;
  teamId: string;
  updatedAt: string;
}

interface TrackingEvent {
  id: string;
  time: string;
  status: ShipmentStatus;
  location: string;
  description: string;
}

export interface ProblemItem {
  id: string;
  title: string;
  category: string;
  severity: string;
  status: string;
  relatedCustomer: string;
  rootCause: string;
  solution: string;
  nextAction: string;
  dueAt: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface Competitor {
  id: string;
  company: string;
  country: string;
  segment: string;
  threatLevel: string;
  website: string;
  strengths: string;
  weaknesses: string;
  competingProducts: string;
  ourStrategy: string;
  marketPositioning?: "高端" | "中端" | "低端";
  priceRange?: string;
  referencePrice?: number;
  previousPrice?: number;
  priceUpdatedAt?: string;
  latestModel?: string;
  latestModelAt?: string;
  brandStrength?: string;
  productStrength?: string;
  customerPainPoints?: string;
  ourOpportunity?: string;
  updatedAt: string;
}

export type PeerRelation = "互补" | "竞争" | "互相推荐";

export interface Peer {
  id: string;
  company: string;
  country: string;
  industry: string;
  relations: PeerRelation[];
  contact: string;
  phone: string;
  email: string;
  wechat: string;
  website: string;
  remark: string;
  source: string;
  ownerId: string;
  /** 后端有、前端列表按需展示；老数据可能没有 */
  teamId?: string;
  /** private=只在自己同行池；shared=已推到全公司共享池（归属不变） */
  poolStatus?: "private" | "shared";
  sharedBy?: string;
  sharedAt?: string;
  shareReason?: string;
  sharedFromTeamId?: string;
  adoptedFromPeerId?: string;
  createdAt: string;
  updatedAt: string;
}

export type SupplierStatus = "active" | "evaluating" | "paused";

export type SupplierGrade = "A" | "B" | "C" | "D";

export interface Supplier {
  id: string;
  ownerId: string;
  teamId: string;
  /** 团队内唯一的供应商编码（SUP-0001 形式，可人工改写） */
  code: string;
  company: string;
  companyFullName: string;
  country: string;
  category: string;
  contact: string;
  phone: string;
  email: string;
  wechat: string;
  website: string;
  address: string;
  paymentTerm: string;
  leadTimeDays: number;
  grade: SupplierGrade;
  status: SupplierStatus;
  source: string;
  remark: string;
  createdAt: string;
  updatedAt: string;
}

export const SUPPLIER_STATUS_META: Record<SupplierStatus, { label: string; tone: string }> = {
  active: { label: "合作中", tone: "green" },
  evaluating: { label: "考察中", tone: "amber" },
  paused: { label: "已停用", tone: "gray" }
};

export const SUPPLIER_GRADE_LABEL: Record<SupplierGrade, string> = {
  A: "A · 核心供应",
  B: "B · 重点供应",
  C: "C · 常规供应",
  D: "D · 备选"
};

export const SUPPLIER_STATUS_VALUES: SupplierStatus[] = ["active", "evaluating", "paused"];

export const SUPPLIER_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

export type PackagingPlanScope = "general" | "product";

export interface PackagingPlanItem {
  id: string;
  /** 包装类型：加固出口木箱 / 纸箱 / 托盘 */
  label: string;
  /** 箱内物品：主机框架 / Main frame */
  contents: string;
  /** 归属设备 / 货号：JW-T7 PRO #1 */
  model: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  netWeightKg: number;
  grossWeightKg: number;
}

export interface PackagingPlan {
  id: string;
  ownerId: string;
  teamId: string;
  /** 团队内唯一编码（PKG-0001 形式，可人工改写） */
  code: string;
  name: string;
  scope: PackagingPlanScope;
  productId: string;
  productName: string;
  productModel: string;
  summary: string;
  remark: string;
  items: PackagingPlanItem[];
  createdAt: string;
  updatedAt: string;
}

export const PACKAGING_SCOPE_META: Record<PackagingPlanScope, { label: string; tone: string }> = {
  general: { label: "通用方案", tone: "blue" },
  product: { label: "物料方案", tone: "green" }
};

export function packagingItemVolumeCbm(item: Pick<PackagingPlanItem, "lengthCm" | "widthCm" | "heightCm">) {
  const length = Number(item.lengthCm) || 0;
  const width = Number(item.widthCm) || 0;
  const height = Number(item.heightCm) || 0;
  if (length <= 0 || width <= 0 || height <= 0) return 0;
  return Math.round((length * width * height) / 1000) / 1000;
}

export function packagingPlanSummary(plan: Pick<PackagingPlan, "items">) {
  const items = plan.items || [];
  return {
    packages: items.length,
    netWeightKg: Math.round(items.reduce((sum, item) => sum + (Number(item.netWeightKg) || 0), 0) * 1000) / 1000,
    grossWeightKg: Math.round(items.reduce((sum, item) => sum + (Number(item.grossWeightKg) || 0), 0) * 1000) / 1000,
    volumeCbm: Math.round(items.reduce((sum, item) => sum + packagingItemVolumeCbm(item), 0) * 1000) / 1000
  };
}

export const PACKAGING_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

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
  status: string;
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
  bindingMode?: "web-scan" | "twilio-api" | "manual";
  userId?: string;
  sessionData?: string;
  twilioPhoneNumber?: string;
  connectionStatus?: "connected" | "disconnected" | "qr-pending" | "error";
  lastConnectedAt?: string;
}

export interface WhatsAppThread {
  customerId: string;
  company: string;
  country: string;
  contact: string;
  phoneNumber: string;
  waProfileName: string;
  unreadCount: number;
  lastMessage: string;
  lastMessageAt: string;
  messageCount: number;
  bindingMode: "web-scan" | "twilio-api" | "manual";
  connectionStatus: "connected" | "disconnected" | "qr-pending" | "error";
  canManage: boolean;
}

export interface WhatsAppModes {
  manual: { available: boolean; name: string; risk: string };
  webScan: { available: boolean; name: string; risk: string };
  twilioApi: { available: boolean; name: string; risk: string };
}
