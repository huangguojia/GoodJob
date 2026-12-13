// 单据规范化、默认值、模板与审计
import { documentBodySchema } from "./../schemas.js";
import { z } from "zod";
import { createTradeDocumentImportAnalysis, parseTradeDocumentImport, TRADE_DOCUMENT_IMPORT_MAX_BYTES, tradeDocumentImportSha256 } from "../../../trade-document-import.js";
import { applyTradeDocumentRecognitionTemplate, buildTradeDocumentRecognitionTemplate, matchTradeDocumentRecognitionTemplate } from "../../../trade-document-recognition-template.js";
import { canSeeOwner, hasIamPermission, requireAuth } from "../../../auth.js";
import { type Customer, type Deal, type DocumentDefaultProfile, type DocumentLetterhead, type DocumentSignature, type DocumentStamp, normalizeDocumentAssetPlacement, normalizeDocumentLogoPlacements, type QuoteHistoryItem, type QuoteHistoryRecord, type SessionUser, type TradeDocument, type TradeDocumentImportAnalysis, type TradeDocumentSendRecord } from "../../../types.js";
import { getStore } from "../../../store.js";
import {
  asyncRoute,
  createDealEvent,
  createInternalNotification,
  currentMinuteText,
  dealProductSummary,
  documentAssetUrlForLocalFile,
  getAiConfig,
  teamSystemSettingsForTeam,
  tradeDocumentOcrProviderForTeam,
  uploadsDir
} from "../../../server-core.js";

function documentLetterheadSnapshot(asset: DocumentLetterhead) {
  return {
    name: asset.name,
    companyName: asset.companyName,
    address: asset.address,
    phone: asset.phone,
    email: asset.email,
    website: asset.website,
    bankInfo: asset.bankInfo,
    contact: asset.contact || "",
    taxNo: asset.taxNo || "",
    logoUrl: documentAssetUrlForLocalFile(asset.logoUrl),
    logoPlacement: normalizeDocumentAssetPlacement(asset.logoPlacement),
    logoPlacements: normalizeDocumentLogoPlacements(asset.logoPlacements)
  };
}

function documentStampSnapshot(asset: DocumentStamp) {
  return { name: asset.name, imageUrl: documentAssetUrlForLocalFile(asset.imageUrl), placement: normalizeDocumentAssetPlacement(asset.placement) };
}

function documentSignatureSnapshot(asset: DocumentSignature) {
  return {
    name: asset.name,
    signerName: asset.signerName,
    signerTitle: asset.signerTitle,
    imageUrl: documentAssetUrlForLocalFile(asset.imageUrl)
  };
}

export function applyDocumentAssetSelection(document: TradeDocument, user: SessionUser, previous?: TradeDocument) {
  const store = getStore();
  if (document.letterheadId) {
    // 每次保存都用档案的当前值刷新快照：档案改了公司名 / 地址 / Logo，单据跟着更新，
    // 不再留一份改档前的旧抬头（那正是单据上「印着别人公司」的来源）。
    const asset = store.documentLetterheads.find((item) => item.id === document.letterheadId && item.teamId === user.teamId && item.enabled);
    if (asset) document.letterheadSnapshot = documentLetterheadSnapshot(asset);
    else if (previous?.letterheadSnapshot) document.letterheadSnapshot = previous.letterheadSnapshot;
    else throw new Error("所选卖方公司不存在、已停用或不属于当前团队");
  } else {
    document.letterheadSnapshot = undefined;
  }
  if (document.stampId) {
    if (previous?.stampId === document.stampId && previous.stampSnapshot) {
      document.stampSnapshot = previous.stampSnapshot;
    } else {
      const asset = store.documentStamps.find((item) => item.id === document.stampId && item.teamId === user.teamId && item.enabled);
      if (!asset) throw new Error("所选印章不存在、已停用或不属于当前团队");
      document.stampSnapshot = documentStampSnapshot(asset);
    }
  } else {
    document.stampSnapshot = undefined;
  }
  if (document.signatureId) {
    if (previous?.signatureId === document.signatureId && previous.signatureSnapshot) {
      document.signatureSnapshot = previous.signatureSnapshot;
    } else {
      const asset = store.documentSignatures.find((item) => item.id === document.signatureId && item.teamId === user.teamId && item.enabled);
      if (!asset) throw new Error("所选签名不存在、已停用或不属于当前团队");
      document.signatureSnapshot = documentSignatureSnapshot(asset);
    }
  } else {
    document.signatureSnapshot = undefined;
  }
  for (const item of document.items) {
    if (!item.productId) continue;
    const product = store.products.find((candidate) => candidate.id === item.productId && candidate.teamId === user.teamId && canSeeOwner(user, candidate.ownerId, candidate.teamId));
    if (!product) throw new Error(`明细“${item.product}”关联的产品不存在或无权访问`);
  }
  return document;
}

export function normalizeDocument(body: z.infer<typeof documentBodySchema>, user: SessionUser, existing?: TradeDocument): TradeDocument {
  const status = existing
    ? (["draft", "ready", "rejected"].includes(existing.status) && ["draft", "ready"].includes(body.status) ? body.status : existing.status)
    : (body.status === "ready" ? "ready" : "draft");
  return applyDocumentAssetSelection({
    ...body,
    brandMarkText: body.brandMarkText ?? existing?.brandMarkText ?? "",
    id: existing?.id || `td_${Date.now()}`,
    customerId: body.customerId || existing?.customerId || "",
    dealId: body.dealId || existing?.dealId || "",
    orderId: body.orderId || existing?.orderId || "",
    revision: body.revision || existing?.revision || 1,
    derivedFromDocumentId: body.derivedFromDocumentId || existing?.derivedFromDocumentId || undefined,
    derivedFromType: body.derivedFromType || existing?.derivedFromType || undefined,
    importAnalysisId: existing?.importAnalysisId,
    importSourceFileName: existing?.importSourceFileName,
    importSourceSha256: existing?.importSourceSha256,
    ownerId: existing?.ownerId || user.id,
    teamId: existing?.teamId || user.teamId,
    status,
    approvalNote: existing?.approvalNote || "",
    approvedAt: existing?.approvedAt,
    approvedBy: existing?.approvedBy,
    audits: existing?.audits || [],
    sendRecords: existing?.sendRecords || [],
    updatedAt: new Date().toISOString(),
    items: body.items.map((item, index) => ({ ...item, id: item.id || `tdi_${Date.now()}_${index}` }))
  }, user, existing);
}

export function appendDocumentAudit(document: TradeDocument, field: string, oldValue: unknown, newValue: unknown, user: SessionUser) {
  if (String(oldValue ?? "") === String(newValue ?? "")) return;
  document.audits = [...(document.audits || []), {
    id: `tda_${Date.now()}_${document.audits?.length || 0}`,
    field,
    oldValue: String(oldValue ?? ""),
    newValue: String(newValue ?? ""),
    operatorId: user.id,
    operatorName: user.name,
    createdAt: new Date().toISOString()
  }];
}

function documentBusinessDefaults(customer?: Customer, deal?: Deal) {
  if (!customer) return {};
  return {
    buyer: customer.companyFullName || customer.billingName || customer.company,
    buyerAddress: customer.billingAddress || "",
    buyerContact: customer.documentContact || customer.contact,
    incoterm: customer.defaultIncoterm || "",
    paymentTerm: customer.defaultPaymentTerm || "",
    portDischarge: customer.defaultPortDischarge || "",
    currency: deal?.currency || ""
  };
}

function sellerProfileMatchScore(
  profile: DocumentLetterhead,
  customer: Customer | undefined,
  currency: string,
  documentType: TradeDocument["type"]
) {
  if (!profile.enabled) return -1;
  const normalize = (value: string) => value.trim().toLocaleLowerCase();
  const country = normalize(customer?.country || "");
  const countries = (profile.matchCountries || []).map(normalize).filter(Boolean);
  const currencies = (profile.matchCurrencies || []).map((value) => value.trim().toUpperCase()).filter(Boolean);
  const types = profile.matchDocumentTypes || [];
  if (countries.length && !countries.includes(country)) return -1;
  if (currencies.length && !currencies.includes(currency.trim().toUpperCase())) return -1;
  if (types.length && !types.includes(documentType)) return -1;
  return (countries.length ? 1000 : 0)
    + (currencies.length ? 200 : 0)
    + (types.length ? 50 : 0)
    + Math.max(0, Math.min(100, profile.matchPriority || 0))
    + (profile.isDefault ? 1 : 0);
}

function matchedSellerProfile(
  user: SessionUser,
  customer: Customer | undefined,
  currency: string,
  documentType: TradeDocument["type"],
  explicitId = "",
  sellerName = ""
) {
  const available = getStore().documentLetterheads.filter((item) => item.teamId === user.teamId && item.enabled);
  if (explicitId) return available.find((item) => item.id === explicitId);
  const normalizedSeller = sellerName.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  if (normalizedSeller) {
    const namedProfile = available.find((item) => item.companyName.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") === normalizedSeller);
    if (namedProfile) return namedProfile;
  }
  return available
    .map((item) => ({ item, score: sellerProfileMatchScore(item, customer, currency, documentType) }))
    .filter((entry) => entry.score >= 0)
    .sort((left, right) => right.score - left.score || right.item.updatedAt.localeCompare(left.item.updatedAt))[0]?.item;
}

function defaultDocumentProfile(teamId: string): DocumentDefaultProfile {
  const now = new Date().toISOString();
  return {
    teamId,
    seller: "",
    brandMarkText: "",
    sellerAddress: "",
    sellerContact: "",
    sellerPhone: "",
    sellerEmail: "",
    sellerWebsite: "",
    sellerTaxNo: "",
    bankInfo: "",
    currency: "USD",
    incoterm: "DAP",
    paymentTerm: "T/T 100% in advance",
    shippingMethod: "Sea freight",
    portLoading: "",
    validityDays: 0,
    notes: "",
    language: "EN",
    templateStyle: "rose",
    letterheadId: "",
    stampId: "",
    signatureId: "",
    includeProductImages: false,
    updatedBy: "",
    updatedAt: now
  };
}

export function documentDefaultProfileForTeam(teamId: string) {
  const store = getStore();
  const saved = store.documentDefaultProfiles.find((item) => item.teamId === teamId);
  if (saved) return { ...saved, brandMarkText: saved.brandMarkText || "" };
  const company = store.companyProfiles.find((item) => item.teamId === teamId);
  const letterhead = store.documentLetterheads.find((item) => item.teamId === teamId && item.enabled && item.isDefault)
    || store.documentLetterheads.find((item) => item.teamId === teamId && item.enabled);
  const stamp = store.documentStamps.find((item) => item.teamId === teamId && item.enabled && item.isDefault);
  const signature = store.documentSignatures.find((item) => item.teamId === teamId && item.enabled && item.isDefault);
  const profile = defaultDocumentProfile(teamId);
  return {
    ...profile,
    seller: letterhead?.companyName || company?.companyName || "",
    sellerAddress: letterhead?.address || company?.address || "",
    sellerContact: letterhead?.contact || "",
    sellerPhone: letterhead?.phone || company?.phone || "",
    sellerEmail: letterhead?.email || company?.email || "",
    sellerWebsite: letterhead?.website || company?.website || "",
    sellerTaxNo: letterhead?.taxNo || "",
    bankInfo: letterhead?.bankInfo || "",
    letterheadId: letterhead?.id || "",
    stampId: letterhead?.stampId || stamp?.id || "",
    signatureId: letterhead?.signatureId || signature?.id || ""
  };
}

export function nonEmpty(value: unknown) {
  return typeof value === "string" ? Boolean(value.trim()) : value !== undefined && value !== null;
}

function validityDateFromDays(issueDate: string, days: number) {
  if (!issueDate || days <= 0) return "";
  const date = new Date(`${issueDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function applyDocumentCreationDefaults(
  body: z.infer<typeof documentBodySchema>,
  user: SessionUser,
  customer?: Customer,
  deal?: Deal,
  sourceFields?: Set<string>
) {
  const profile = documentDefaultProfileForTeam(user.teamId);
  const customerDefaults = documentBusinessDefaults(customer, deal);
  const resolvedCurrency = String(body.currency || deal?.currency || profile.currency || "USD").toUpperCase();
  const sellerProfile = matchedSellerProfile(user, customer, resolvedCurrency, body.type, body.letterheadId || "", body.seller || "");
  const sourceOwns = (field: string, value: unknown) => nonEmpty(value) && (!sourceFields || sourceFields.has(field));
  const choose = (field: string, sourceValue: unknown, customerValue: unknown, profileValue: unknown, systemValue = "") => {
    if (sourceOwns(field, sourceValue)) return sourceValue;
    if (nonEmpty(customerValue)) return customerValue;
    if (nonEmpty(profileValue)) return profileValue;
    return systemValue;
  };
  const issueDate = body.issueDate || new Date().toISOString().slice(0, 10);
  return {
    ...body,
    buyer: choose("buyer", body.buyer, customerDefaults.buyer, "") as string,
    buyerAddress: choose("buyerAddress", body.buyerAddress, customerDefaults.buyerAddress, "") as string,
    buyerContact: choose("buyerContact", body.buyerContact, customerDefaults.buyerContact, "") as string,
    seller: choose("seller", body.seller, "", sellerProfile?.companyName || profile.seller) as string,
    brandMarkText: choose("brandMarkText", body.brandMarkText, "", profile.brandMarkText || "") as string,
    sellerAddress: choose("sellerAddress", body.sellerAddress, "", sellerProfile?.address || profile.sellerAddress) as string,
    sellerContact: choose("sellerContact", body.sellerContact, "", sellerProfile?.contact || profile.sellerContact) as string,
    sellerPhone: choose("sellerPhone", body.sellerPhone, "", sellerProfile?.phone || profile.sellerPhone) as string,
    sellerEmail: choose("sellerEmail", body.sellerEmail, "", sellerProfile?.email || profile.sellerEmail) as string,
    sellerWebsite: choose("sellerWebsite", body.sellerWebsite, "", sellerProfile?.website || profile.sellerWebsite) as string,
    sellerTaxNo: choose("sellerTaxNo", body.sellerTaxNo, "", sellerProfile?.taxNo || profile.sellerTaxNo) as string,
    currency: choose("currency", body.currency, customerDefaults.currency, profile.currency, "USD") as string,
    incoterm: choose("incoterm", body.incoterm, customerDefaults.incoterm, profile.incoterm, "DAP") as string,
    paymentTerm: choose("paymentTerm", body.paymentTerm, customerDefaults.paymentTerm, profile.paymentTerm, "T/T 100% in advance") as string,
    shippingMethod: choose("shippingMethod", body.shippingMethod, "", profile.shippingMethod, "Sea freight") as string,
    portLoading: choose("portLoading", body.portLoading, "", profile.portLoading) as string,
    portDischarge: choose("portDischarge", body.portDischarge, customerDefaults.portDischarge, "") as string,
    validityDate: choose("validityDate", body.validityDate, "", validityDateFromDays(issueDate, profile.validityDays)) as string,
    bankInfo: choose("bankInfo", body.bankInfo, "", sellerProfile?.bankInfo || profile.bankInfo) as string,
    notes: choose("notes", body.notes, "", profile.notes) as string,
    language: choose("language", body.language, "", profile.language, "EN") as TradeDocument["language"],
    templateStyle: choose("templateStyle", body.templateStyle, "", profile.templateStyle, "rose") as TradeDocument["templateStyle"],
    letterheadId: choose("letterheadId", body.letterheadId, "", sellerProfile?.id || profile.letterheadId) as string,
    stampId: choose("stampId", body.stampId, "", sellerProfile?.stampId || profile.stampId) as string,
    signatureId: choose("signatureId", body.signatureId, "", sellerProfile?.signatureId || profile.signatureId) as string,
    includeProductImages: sourceOwns("includeProductImages", body.includeProductImages) ? body.includeProductImages : profile.includeProductImages
  };
}

export function documentTypeLabelForApi(type: TradeDocument["type"]) {
  return ({
    PI: "形式发票", CI: "商业发票", PO: "采购订单", CUSTOMS: "报关资料", PL: "装箱单",
    CONTRACT: "合同", QUOTATION: "报价单", COO: "原产地证", SHIPPING: "装运通知"
  } as Record<TradeDocument["type"], string>)[type] || type;
}

function normalizeCompanyName(value: string) {
  return (value || "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, " ").trim();
}

export function companyNamesMatch(left: string, right: string) {
  const a = normalizeCompanyName(left);
  const b = normalizeCompanyName(right);
  if (!a || !b) return true;
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 4 && longer.includes(shorter);
}

export function currentLetterheadForDocument(document: TradeDocument) {
  if (!document.letterheadId) return undefined;
  const store = getStore();
  const candidates = store.documentLetterheads.filter((item) => item.teamId === document.teamId && item.enabled);
  const selected = candidates.find((item) => item.id === document.letterheadId);
  if (!selected) return undefined;
  const seller = (document.seller || "").trim();
  if (!seller) return selected;
  if (companyNamesMatch(selected.companyName || "", seller)) return selected;
  return candidates.find((item) => companyNamesMatch(item.companyName || "", seller));
}

export function documentForAdvancedExcel(document: TradeDocument) {
  const letterhead = currentLetterheadForDocument(document);
  const snapshot = document.letterheadSnapshot;
  const firstFilled = (...values: Array<string | undefined>) => values.map((value) => (value || "").trim()).find(Boolean) || "";
  return {
    ...document,
    seller: firstFilled(document.seller, letterhead?.companyName, snapshot?.companyName),
    sellerAddress: firstFilled(document.sellerAddress, letterhead?.address, snapshot?.address),
    sellerContact: firstFilled(document.sellerContact, letterhead?.contact, snapshot?.contact),
    sellerPhone: firstFilled(document.sellerPhone, letterhead?.phone, snapshot?.phone),
    sellerEmail: firstFilled(document.sellerEmail, letterhead?.email, snapshot?.email),
    sellerWebsite: firstFilled(document.sellerWebsite, letterhead?.website, snapshot?.website),
    sellerTaxNo: firstFilled(document.sellerTaxNo, letterhead?.taxNo, snapshot?.taxNo),
    bankInfo: firstFilled(document.bankInfo, letterhead?.bankInfo, snapshot?.bankInfo)
  };
}

export function publicTradeDocumentImportAnalysis(analysis: TradeDocumentImportAnalysis) {
  const { sourceStorageKey: _sourceStorageKey, ...publicAnalysis } = analysis;
  return publicAnalysis;
}

export function visibleTradeDocumentImportAnalysis(id: string, user: SessionUser) {
  return getStore().tradeDocumentImportAnalyses.find((item) => item.id === id && canSeeOwner(user, item.ownerId, item.teamId));
}

export function applyActiveTradeDocumentRecognitionTemplate(
  parsed: Awaited<ReturnType<typeof parseTradeDocumentImport>>,
  user: SessionUser,
  sourceKind: "import" | "ocr"
) {
  const match = matchTradeDocumentRecognitionTemplate({
    templates: getStore().tradeDocumentRecognitionTemplates,
    teamId: user.teamId,
    sourceKind,
    parsed
  });
  if (!match) return { parsed, recognitionTemplate: undefined };
  const applied = applyTradeDocumentRecognitionTemplate(parsed, match.template, match.score);
  return { parsed: applied.parsed, recognitionTemplate: applied.snapshot };
}

export function editableRecognitionTemplate(id: string, user: SessionUser) {
  const template = getStore().tradeDocumentRecognitionTemplates.find((item) => item.id === id && item.teamId === user.teamId);
  if (!template) return null;
  if (template.createdBy !== user.id && !hasIamPermission(user, "system.settings.manage")) return null;
  return template;
}
