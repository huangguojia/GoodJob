// 单据请求体 schema
import { z } from "zod";

const documentItemSchema = z.object({
  id: z.string().max(64).optional().default(""),
  lineType: z.enum(["product", "shipping_cost"]).optional().default("product"),
  productId: z.string().max(64).optional().default(""),
  imageUrl: z.string().trim().max(512).optional().default("").refine((value) => !value || /^\/uploads\/[A-Za-z0-9._-]+\.(?:png|jpe?g)$/iu.test(value), "商品图片必须来自本系统"),
  product: z.string().min(1).max(500),
  model: z.string().max(200).optional().default(""),
  /** 货号（定制C 单据在品名下显示 SKU 小字） */
  sku: z.string().max(80).optional().default(""),
  material: z.string().max(200).optional().default(""),
  finish: z.string().max(200).optional().default(""),
  hsCode: z.string().max(40).optional().default(""),
  quantity: z.number().nonnegative().default(1),
  unit: z.string().max(40).optional().default("PCS"),
  unitPrice: z.number().nonnegative().default(0),
  originCountry: z.string().max(80).optional().default(""),
  weightKg: z.number().nonnegative().default(0),
  packageCount: z.number().int().nonnegative().default(0)
});

const documentPackageSchema = z.object({
  id: z.string().max(64).optional().default(""),
  label: z.string().max(200).optional().default(""),
  contents: z.string().max(300).optional().default(""),
  model: z.string().max(120).optional().default(""),
  netWeight: z.number().nonnegative().default(0),
  grossWeight: z.number().nonnegative().default(0),
  dimensions: z.string().max(120).optional().default(""),
  destination: z.string().max(120).optional().default("")
});

const documentTemplateDataSchema = z.object({
  orderNo: z.string().max(80).optional().default(""),
  purchaseRef: z.string().max(80).optional().default(""),
  buyerPhone: z.string().max(120).optional().default(""),
  buyerEmail: z.string().max(180).optional().default(""),
  buyerTaxNo: z.string().max(160).optional().default(""),
  consigneeAddress: z.string().max(4_000).optional().default(""),
  deliveryTime: z.string().max(200).optional().default(""),
  depositPercent: z.number().min(0).max(100).optional().default(0),
  discount: z.number().min(0).optional().default(0),
  packages: z.array(documentPackageSchema).max(60).optional().default([]),
  /** 选用的包装方案（仅记 id + 名称快照；包装件本体已逐件落在 packages 里）。 */
  packagingPlanId: z.string().trim().max(80).optional().default(""),
  packagingPlanName: z.string().trim().max(200).optional().default("")
}).optional();

export const documentBodySchema = z.object({
  customerId: z.string().trim().max(64).optional().default(""),
  dealId: z.string().trim().max(64).optional().default(""),
  /** 关联订单：单据可由订单预填，但单据金额不回写订单（两份口径允许有差）。 */
  orderId: z.string().trim().max(64).optional().default(""),
  revision: z.coerce.number().int().positive().optional(),
  derivedFromDocumentId: z.string().max(64).optional().default(""),
  derivedFromType: z.enum(["PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"]).optional(),
  type: z.enum(["PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"]).default("PI"),
  title: z.string().min(1).max(255),
  number: z.string().min(1).max(80),
  issueDate: z.string().min(1).max(40),
  buyer: z.string().max(200).optional().default(""),
  buyerAddress: z.string().max(4_000).optional().default(""),
  buyerContact: z.string().max(200).optional().default(""),
  seller: z.string().max(200).optional().default(""),
  brandMarkText: z.string().trim().max(8).optional(),
  sellerAddress: z.string().max(4_000).optional().default(""),
  sellerContact: z.string().max(200).optional().default(""),
  sellerPhone: z.string().max(120).optional().default(""),
  sellerEmail: z.string().max(180).optional().default(""),
  sellerWebsite: z.string().max(500).optional().default(""),
  sellerTaxNo: z.string().max(160).optional().default(""),
  currency: z.string().max(12).optional().default(""),
  incoterm: z.string().max(80).optional().default(""),
  paymentTerm: z.string().max(255).optional().default(""),
  shippingMethod: z.string().max(120).optional().default(""),
  portLoading: z.string().max(120).optional().default(""),
  portDischarge: z.string().max(120).optional().default(""),
  validityDate: z.string().max(40).optional().default(""),
  bankInfo: z.string().max(8_000).optional().default(""),
  notes: z.string().max(8_000).optional().default(""),
  language: z.enum(["EN", "ES", "RU", "AR", "ZH"]).optional().default("EN"),
  templateStyle: z.enum(["executive", "classic", "compact", "indigo", "emerald", "rose", "slate", "amber", "longtec", "custom-b", "custom-c"]).default("rose"),
  templateData: documentTemplateDataSchema,
  status: z.enum(["draft", "ready", "pending_approval", "approved", "rejected", "exported", "void"]).optional().default("draft"),
  approvalNote: z.string().max(2_000).optional().default(""),
  approvedAt: z.string().max(100).optional(),
  approvedBy: z.string().max(64).optional(),
  audits: z.array(z.any()).optional().default([]),
  sendRecords: z.array(z.any()).optional().default([]),
  letterheadId: z.string().trim().max(64).optional().default(""),
  stampId: z.string().trim().max(64).optional().default(""),
  signatureId: z.string().trim().max(64).optional().default(""),
  includeProductImages: z.boolean().optional().default(false),
  items: z.array(documentItemSchema).min(1).max(80)
});

export const recognitionTemplateBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  familyId: z.string().trim().max(64).optional(),
  document: documentBodySchema
});

const documentAssetPlacementSchema = z.object({
  horizontal: z.enum(["template", "left", "center", "right"]).default("template"),
  vertical: z.enum(["template", "top", "middle", "bottom"]).default("template"),
  offsetX: z.coerce.number().int().min(-200).max(200).default(0),
  offsetY: z.coerce.number().int().min(-200).max(200).default(0),
  scale: z.coerce.number().int().min(50).max(150).default(100)
});

export const documentLetterheadSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(160),
  companyName: z.string().trim().min(1).max(240),
  address: z.string().trim().max(4_000).default(""),
  phone: z.string().trim().max(120).default(""),
  email: z.string().trim().max(180).default(""),
  website: z.string().trim().max(500).default(""),
  bankInfo: z.string().trim().max(8_000).default(""),
  contact: z.string().trim().max(200).default(""),
  taxNo: z.string().trim().max(160).default(""),
  logoUrl: z.string().trim().max(512).default(""),
  logoPlacement: documentAssetPlacementSchema.optional(),
  logoPlacements: z.record(z.string().trim().min(3).max(40), documentAssetPlacementSchema).optional(),
  matchCountries: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  matchCurrencies: z.array(z.string().trim().regex(/^[A-Z]{3}$/)).max(20).default([]),
  matchDocumentTypes: z.array(z.enum(["PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"])).max(9).default([]),
  matchPriority: z.coerce.number().int().min(0).max(100).default(0),
  stampId: z.string().trim().max(64).default(""),
  signatureId: z.string().trim().max(64).default(""),
  isDefault: z.boolean().default(false),
  enabled: z.boolean().default(true)
});

export const documentStampSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(160),
  imageUrl: z.string().trim().min(1).max(512),
  placement: z.object({
    horizontal: z.enum(["template", "left", "center", "right"]).default("template"),
    vertical: z.enum(["template", "top", "middle", "bottom"]).default("template"),
    offsetX: z.coerce.number().int().min(-200).max(200).default(0),
    offsetY: z.coerce.number().int().min(-200).max(200).default(0),
    scale: z.coerce.number().int().min(50).max(150).default(100)
  }).optional(),
  isDefault: z.boolean().default(false),
  enabled: z.boolean().default(true)
});

export const documentSignatureSchema = z.object({
  id: z.string().trim().max(64).optional(),
  name: z.string().trim().min(1).max(160),
  signerName: z.string().trim().max(160).default(""),
  signerTitle: z.string().trim().max(160).default(""),
  imageUrl: z.string().trim().min(1).max(512),
  isDefault: z.boolean().default(false),
  enabled: z.boolean().default(true)
});

export const documentDefaultProfileSchema = z.object({
  seller: z.string().trim().max(240).default(""),
  brandMarkText: z.string().trim().max(8).default(""),
  sellerAddress: z.string().trim().max(4_000).default(""),
  sellerContact: z.string().trim().max(200).default(""),
  sellerPhone: z.string().trim().max(120).default(""),
  sellerEmail: z.string().trim().max(180).default(""),
  sellerWebsite: z.string().trim().max(500).default(""),
  sellerTaxNo: z.string().trim().max(160).default(""),
  bankInfo: z.string().trim().max(8_000).default(""),
  currency: z.string().trim().max(12).default("USD"),
  incoterm: z.string().trim().max(80).default("DAP"),
  paymentTerm: z.string().trim().max(255).default("T/T 100% in advance"),
  shippingMethod: z.string().trim().max(120).default("Sea freight"),
  portLoading: z.string().trim().max(120).default(""),
  validityDays: z.coerce.number().int().min(0).max(365).default(0),
  notes: z.string().trim().max(8_000).default(""),
  language: z.enum(["EN", "ES", "RU", "AR", "ZH"]).default("EN"),
  templateStyle: z.enum(["executive", "classic", "compact", "indigo", "emerald", "rose", "slate", "amber", "longtec", "custom-b", "custom-c"]).default("rose"),
  letterheadId: z.string().trim().max(64).default(""),
  stampId: z.string().trim().max(64).default(""),
  signatureId: z.string().trim().max(64).default(""),
  includeProductImages: z.boolean().default(false)
});

export const documentAssetUploadSchema = z.object({
  image: z.string().min(1),
  mime: z.enum(["image/png", "image/jpeg"]),
  kind: z.enum(["letterhead-logo", "stamp", "signature", "product", "item"])
});
