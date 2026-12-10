/**
 * 外贸单证 · 默认值与卖家档案
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { state } from "../../prototype-api";
import { type Customer, type Deal, type DocumentAssetsResponse, type DocumentDefaultProfile, type DocumentLetterhead, type TradeDocument, type TradeDocumentAudit, type TradeDocumentSendRecord } from "../models";
import { escapeHtml, qs, qsa } from "../shared";
import { api, setButtonPending, toast } from "../ui";
import { customerDocumentName } from "../leads";
import { matchedSellerProfile, sellerProfileMatchReason } from "../deals";
import { collectDocumentDraft, currentDocumentType, documentTypeLabel, todayDateInput } from "./editor";
import { renderDocumentDefaultsPreview, renderDocumentPreview } from "./preview";

export function defaultTradeDocument(type: "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING" | "MARKS" = "PI"): TradeDocument {
  const date = todayDateInput();
  const docTypeNames: Record<string, string> = {
    PI: "新建形式发票 PI", CI: "新建商业发票 CI", PO: "新建采购订单 Purchase Order", CUSTOMS: "新建报关资料",
    PL: "新建装箱单 Packing List", CONTRACT: "新建销售合同 Sales Contract",
    QUOTATION: "新建报价单 Quotation", COO: "新建原产地证 Certificate of Origin",
    SHIPPING: "新建装运通知 Shipping Advice", MARKS: "新建运输唛头 Shipping Marks"
  };
  const profile = state.documentDefaultProfile;
  const sellerProfile = matchedSellerProfile(undefined, profile?.currency || "USD", type);
  const validityDate = profile?.validityDays ? new Date(Date.now() + profile.validityDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) : "";
  const baseDoc = {
    id: "__new__",
    customerId: "",
    dealId: "",
    revision: 1,
    type,
    issueDate: date,
    buyer: "",
    buyerAddress: "",
    buyerContact: "",
    seller: sellerProfile?.companyName || profile?.seller || "",
    brandMarkText: profile?.brandMarkText || "",
    sellerAddress: sellerProfile?.address || profile?.sellerAddress || "",
    sellerContact: sellerProfile?.contact || profile?.sellerContact || "",
    sellerPhone: sellerProfile?.phone || profile?.sellerPhone || "",
    sellerEmail: sellerProfile?.email || profile?.sellerEmail || "",
    sellerWebsite: sellerProfile?.website || profile?.sellerWebsite || "",
    sellerTaxNo: sellerProfile?.taxNo || profile?.sellerTaxNo || "",
    currency: profile?.currency || "USD",
    incoterm: profile?.incoterm || "DAP",
    paymentTerm: profile?.paymentTerm || "T/T 100% in advance",
    shippingMethod: profile?.shippingMethod || "Sea freight",
    portLoading: profile?.portLoading || "",
    portDischarge: "",
    validityDate,
    bankInfo: sellerProfile?.bankInfo || profile?.bankInfo || "",
    notes: profile?.notes || "",
    language: profile?.language || "EN" as const,
    templateStyle: profile?.templateStyle || "rose" as const,
    status: "draft" as const,
    audits: [] as TradeDocumentAudit[],
    sendRecords: [] as TradeDocumentSendRecord[],
    letterheadId: sellerProfile?.id || profile?.letterheadId || "",
    stampId: sellerProfile?.stampId || profile?.stampId || "",
    signatureId: sellerProfile?.signatureId || profile?.signatureId || "",
    includeProductImages: profile?.includeProductImages || false,
    updatedAt: new Date().toISOString(),
    items: [
      { id: "new_item_1", product: "", model: "", hsCode: "", quantity: 1, unit: "PCS", unitPrice: 0, originCountry: "", weightKg: 0, packageCount: 0 }
    ]
  };
  return {
    ...baseDoc,
    title: docTypeNames[type] || "新建单据",
    number: `${type}-${date.replace(/-/g, "")}-${Math.floor(Date.now() / 1000).toString().slice(-4)}`,
    ...(type === "QUOTATION" ? {
      validityDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      incoterm: "EXW",
      // 报价单默认全款预付。30% 定金那条只适合量产订单，报价阶段写上去会让客户
      // 以为要压款，谈的时候还得回头改；真需要分期的客户在客户资料里配 defaultPaymentTerm。
      paymentTerm: "T/T 100% in advance",
    } : {}),
  };
}

export function sellerProfileRuleText(profile: DocumentLetterhead) {
  const parts = [
    profile.matchCountries?.length ? `国家：${profile.matchCountries.join("、")}` : "",
    profile.matchCurrencies?.length ? `币种：${profile.matchCurrencies.join("、")}` : "",
    profile.matchDocumentTypes?.length ? `单据：${profile.matchDocumentTypes.map(documentTypeLabel).join("、")}` : ""
  ].filter(Boolean);
  return parts.join(" · ") || "通用规则";
}

function documentDefaultValue(id: string) {
  return qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`)?.value.trim() || "";
}

export function collectDocumentDefaultProfile(): DocumentDefaultProfile {
  const current = state.documentDefaultProfile;
  return {
    teamId: current?.teamId || "",
    seller: documentDefaultValue("documentDefaultSeller"),
    brandMarkText: documentDefaultValue("documentDefaultBrandMarkText"),
    sellerAddress: documentDefaultValue("documentDefaultSellerAddress"),
    sellerContact: documentDefaultValue("documentDefaultSellerContact"),
    sellerPhone: documentDefaultValue("documentDefaultSellerPhone"),
    sellerEmail: documentDefaultValue("documentDefaultSellerEmail"),
    sellerWebsite: documentDefaultValue("documentDefaultSellerWebsite"),
    sellerTaxNo: documentDefaultValue("documentDefaultSellerTaxNo"),
    bankInfo: documentDefaultValue("documentDefaultBankInfo"),
    currency: documentDefaultValue("documentDefaultCurrency") || "USD",
    incoterm: documentDefaultValue("documentDefaultIncoterm") || "DAP",
    paymentTerm: documentDefaultValue("documentDefaultPaymentTerm") || "T/T 100% in advance",
    shippingMethod: documentDefaultValue("documentDefaultShippingMethod") || "Sea freight",
    portLoading: documentDefaultValue("documentDefaultPortLoading"),
    validityDays: Number(documentDefaultValue("documentDefaultValidityDays") || 0),
    notes: documentDefaultValue("documentDefaultNotes"),
    language: (documentDefaultValue("documentDefaultLanguage") || "EN") as TradeDocument["language"],
    templateStyle: (documentDefaultValue("documentDefaultTemplateStyle") || "rose") as TradeDocument["templateStyle"],
    letterheadId: documentDefaultValue("documentDefaultLetterhead"),
    stampId: documentDefaultValue("documentDefaultStamp"),
    signatureId: documentDefaultValue("documentDefaultSignature"),
    includeProductImages: Boolean(qs<HTMLInputElement>("#documentDefaultProductImages")?.checked),
    updatedBy: current?.updatedBy || "",
    updatedAt: current?.updatedAt || ""
  };
}

export function renderSellerProfilesInDefaults(assets = state.documentAssets) {
  const box = qs<HTMLElement>("#documentSellerProfilesList");
  if (!box) return;
  const editable = state.documentDefaultsCanManage;
  const profiles = [...assets.letterheads].sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || Number(right.enabled) - Number(left.enabled) || (right.matchPriority || 0) - (left.matchPriority || 0));
  box.innerHTML = profiles.length ? profiles.map((profile) => {
    const stamp = assets.stamps.find((item) => item.id === profile.stampId);
    const signature = assets.signatures.find((item) => item.id === profile.signatureId);
    const assetsText = [stamp ? `印章：${stamp.name}` : "", signature ? `签名：${signature.name}` : ""].filter(Boolean).join(" · ");
    const bankConfigured = Boolean((profile.bankInfo || "").trim());
    return `<article class="document-seller-profile-card${profile.enabled ? "" : " is-disabled"}">
      <header><div><b>${escapeHtml(profile.name)}</b><small>${escapeHtml(profile.companyName)}</small></div>${profile.isDefault ? `<em>默认公司</em>` : profile.enabled ? `<em>已启用</em>` : `<em>已停用</em>`}</header>
      <small>${escapeHtml(sellerProfileRuleText(profile))}</small>
      <small>${escapeHtml(assetsText || "使用团队默认印章与签名")} · 优先级 ${profile.matchPriority || 0}</small>
      <label class="document-seller-bank"><span>银行资料 <em class="${bankConfigured ? "is-set" : "is-empty"}">${bankConfigured ? "已配置" : "未配置"}</em><small>选中该卖方公司时自动带入单据</small></span><textarea rows="3" data-seller-bank-input="${escapeHtml(profile.id)}" ${editable ? "" : "disabled"} placeholder="如：Beneficiary / Bank name / Account No. / SWIFT / Address">${escapeHtml(profile.bankInfo || "")}</textarea></label>
      ${editable ? `<div class="document-seller-bank-actions"><button class="btn" type="button" data-save-seller-bank="${escapeHtml(profile.id)}">保存银行资料</button></div>` : ""}
    </article>`;
  }).join("") : `<p class="empty-cell">尚未配置卖方公司。新建单据将使用下方兜底资料。</p>`;
  qsa<HTMLButtonElement>("[data-save-seller-bank]").forEach((button) => {
    button.addEventListener("click", async () => {
      const id = button.dataset.saveSellerBank || "";
      const profile = state.documentAssets.letterheads.find((item) => item.id === id);
      const input = qs<HTMLTextAreaElement>(`[data-seller-bank-input="${id}"]`);
      if (!profile || !input) return;
      setButtonPending(button, true, "保存银行资料", "保存中");
      try {
        await api("/api/document-assets/letterheads", { method: "POST", body: JSON.stringify({ ...profile, bankInfo: input.value.trim() }) });
        state.documentAssets = await api<DocumentAssetsResponse>("/api/document-assets");
        renderSellerProfilesInDefaults(state.documentAssets);
        toast(`${profile.name} 银行资料已保存`);
      } catch (error) {
        toast(error instanceof Error ? error.message : "银行资料保存失败", "error");
        setButtonPending(button, false, "保存银行资料", "保存中");
      }
    });
  });
}

function fillDocumentDefaultsWorkspace(profile: DocumentDefaultProfile, assets: DocumentAssetsResponse) {
  const values: Record<string, string> = {
    documentDefaultSeller: profile.seller, documentDefaultBrandMarkText: profile.brandMarkText || "", documentDefaultSellerAddress: profile.sellerAddress, documentDefaultSellerContact: profile.sellerContact,
    documentDefaultSellerPhone: profile.sellerPhone, documentDefaultSellerEmail: profile.sellerEmail, documentDefaultSellerWebsite: profile.sellerWebsite,
    documentDefaultSellerTaxNo: profile.sellerTaxNo, documentDefaultBankInfo: profile.bankInfo, documentDefaultCurrency: profile.currency,
    documentDefaultIncoterm: profile.incoterm || "DAP", documentDefaultPaymentTerm: profile.paymentTerm || "T/T 100% in advance", documentDefaultShippingMethod: profile.shippingMethod,
    documentDefaultPortLoading: profile.portLoading, documentDefaultValidityDays: String(profile.validityDays || 0), documentDefaultNotes: profile.notes,
    documentDefaultLanguage: profile.language, documentDefaultTemplateStyle: profile.templateStyle
  };
  Object.entries(values).forEach(([id, value]) => { const input = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`); if (input) input.value = value || ""; });
  const options = <T extends { id: string; name: string; enabled: boolean }>(items: T[], selected: string, empty: string) => `<option value="">${empty}</option>${items.filter((item) => item.enabled).map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selected ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}`;
  const letterhead = qs<HTMLSelectElement>("#documentDefaultLetterhead"); if (letterhead) letterhead.innerHTML = options(assets.letterheads, profile.letterheadId, "使用单据卖方资料");
  const stamp = qs<HTMLSelectElement>("#documentDefaultStamp"); if (stamp) stamp.innerHTML = options(assets.stamps, profile.stampId, "默认不盖章");
  const signature = qs<HTMLSelectElement>("#documentDefaultSignature"); if (signature) signature.innerHTML = options(assets.signatures, profile.signatureId, "默认不签名");
  const productImages = qs<HTMLInputElement>("#documentDefaultProductImages"); if (productImages) productImages.checked = profile.includeProductImages;
  const editable = state.documentDefaultsCanManage;
  qsa<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("#documentDefaultsWorkspace input, #documentDefaultsWorkspace select, #documentDefaultsWorkspace textarea").forEach((field) => { field.disabled = !editable; });
  const save = qs<HTMLButtonElement>("#documentDefaultsSaveButton"); if (save) save.hidden = !editable;
  const manage = qs<HTMLButtonElement>("#documentDefaultsManageAssets"); if (manage) manage.hidden = !editable;
  const manageSellers = qs<HTMLButtonElement>("#documentSellerProfilesManage"); if (manageSellers) manageSellers.hidden = !editable;
  qsa<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("#documentDefaultsWorkspace input, #documentDefaultsWorkspace select, #documentDefaultsWorkspace textarea").forEach((field) => { field.oninput = () => renderDocumentDefaultsPreview(); field.onchange = () => renderDocumentDefaultsPreview(); });
  renderSellerProfilesInDefaults(assets);
  renderDocumentDefaultsPreview(profile);
}

export async function loadDocumentDefaultsWorkspace() {
  try {
    const [defaults, assets] = await Promise.all([api<{ profile: DocumentDefaultProfile; canManage: boolean }>("/api/document-defaults"), api<DocumentAssetsResponse>("/api/document-assets")]);
    state.documentDefaultProfile = defaults.profile;
    state.documentDefaultsCanManage = defaults.canManage;
    state.documentAssets = assets;
    fillDocumentDefaultsWorkspace(defaults.profile, assets);
  } catch (error) { toast(error instanceof Error ? error.message : "默认配置加载失败", "error"); }
}

export async function saveDocumentDefaults() {
  const button = qs<HTMLButtonElement>("#documentDefaultsSaveButton");
  if (!button || !state.documentDefaultsCanManage) return;
  setButtonPending(button, true, "保存团队配置", "保存中");
  try {
    const profile = collectDocumentDefaultProfile();
    const result = await api<{ profile: DocumentDefaultProfile }>("/api/document-defaults", { method: "PUT", body: JSON.stringify(profile) });
    state.documentDefaultProfile = result.profile;
    fillDocumentDefaultsWorkspace(result.profile, state.documentAssets);
    toast("团队单据默认配置已保存");
  } catch (error) { toast(error instanceof Error ? error.message : "默认配置保存失败", "error"); }
  finally { setButtonPending(button, false, "保存团队配置", "保存中"); }
}

export function applySellerProfileToEditor(profile: DocumentLetterhead, reason: string) {
  // PO（采购订单）里的公司档案代表「我方抬头」：Logo / 公司名 / 印章 / 签字；
  // 而 seller 字段是 Vendor（供应商）。PO 下切档案不能把供应商名字覆盖成我方资料。
  if (currentDocumentType() === "PO") {
    const select = qs<HTMLSelectElement>("#docSellerProfileInput");
    if (select) select.value = profile.id;
    const stamp = qs<HTMLInputElement>("#docStampIdInput");
    if (stamp) stamp.value = profile.stampId || "";
    const signature = qs<HTMLInputElement>("#docSignatureIdInput");
    if (signature) signature.value = profile.signatureId || "";
    const hint = qs<HTMLElement>("#docSellerMatchHint");
    if (hint) hint.textContent = `${reason} · PO 只用它取抬头 Logo 与签章`;
    renderDocumentPreview(collectDocumentDraft());
    return;
  }
  const values: Record<string, string> = {
    docSellerInput: profile.companyName,
    docSellerAddressInput: profile.address,
    docSellerContactInput: profile.contact || "",
    docSellerPhoneInput: profile.phone,
    docSellerEmailInput: profile.email,
    docSellerWebsiteInput: profile.website,
    docSellerTaxNoInput: profile.taxNo || "",
    docBankInput: profile.bankInfo || state.documentDefaultProfile?.bankInfo || "",
    docStampIdInput: profile.stampId || "",
    docSignatureIdInput: profile.signatureId || ""
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = qs<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
    if (input) input.value = value;
  });
  const select = qs<HTMLSelectElement>("#docSellerProfileInput");
  if (select) select.value = profile.id;
  const hint = qs<HTMLElement>("#docSellerMatchHint");
  if (hint) hint.textContent = reason;
  renderDocumentPreview(collectDocumentDraft());
}

export function applyFallbackSellerToEditor(reason = "使用团队兜底卖方资料") {
  // 同 applySellerProfileToEditor：PO 下 Vendor 是供应商，不能被兜底资料覆盖。
  if (currentDocumentType() === "PO") {
    const select = qs<HTMLSelectElement>("#docSellerProfileInput");
    if (select) select.value = "";
    const brandMark = qs<HTMLInputElement>("#docBrandMarkTextInput");
    if (brandMark) brandMark.value = state.documentDefaultProfile?.brandMarkText || "";
    const hint = qs<HTMLElement>("#docSellerMatchHint");
    if (hint) hint.textContent = `${reason} · PO 只用兜底资料取抬头 Logo 与签章`;
    renderDocumentPreview(collectDocumentDraft());
    return;
  }
  const profile = state.documentDefaultProfile;
  const values: Record<string, string> = {
    docSellerInput: profile?.seller || "",
    docBrandMarkTextInput: profile?.brandMarkText || "",
    docSellerAddressInput: profile?.sellerAddress || "",
    docSellerContactInput: profile?.sellerContact || "",
    docSellerPhoneInput: profile?.sellerPhone || "",
    docSellerEmailInput: profile?.sellerEmail || "",
    docSellerWebsiteInput: profile?.sellerWebsite || "",
    docSellerTaxNoInput: profile?.sellerTaxNo || "",
    docBankInput: profile?.bankInfo || "",
    docStampIdInput: profile?.stampId || "",
    docSignatureIdInput: profile?.signatureId || ""
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = qs<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
    if (input) input.value = value;
  });
  const select = qs<HTMLSelectElement>("#docSellerProfileInput");
  if (select) select.value = "";
  const hint = qs<HTMLElement>("#docSellerMatchHint");
  if (hint) hint.textContent = reason;
  renderDocumentPreview(collectDocumentDraft());
}

export function applyMatchedSellerToEditor(customer?: Customer, deal?: Deal, type = currentDocumentType()) {
  const currency = qs<HTMLSelectElement>("#docCurrencyInput")?.value || deal?.currency || state.documentDefaultProfile?.currency || "USD";
  const profile = matchedSellerProfile(customer, currency, type);
  if (!profile) {
    applyFallbackSellerToEditor("未命中卖方公司规则，已使用兜底卖方资料");
    return;
  }
  applySellerProfileToEditor(profile, `已自动匹配 · ${sellerProfileMatchReason(profile, customer, currency, type)}`);
}

export function applyDocumentCustomerDefaults(customerId: string, deal?: Deal) {
  const customer = state.customers.find((item) => item.id === customerId);
  if (!customer) {
    applyMatchedSellerToEditor(undefined, deal);
    return;
  }
  const values: Record<string, string> = {
    docBuyerInput: customerDocumentName(customer),
    docBuyerAddressInput: customer.billingAddress?.trim() || "",
    docBuyerContactInput: customer.documentContact?.trim() || customer.contact,
    docIncotermInput: customer.defaultIncoterm?.trim() || "DAP",
    docPaymentInput: customer.defaultPaymentTerm?.trim() || "T/T 100% in advance",
    docPortDischargeInput: customer.defaultPortDischarge?.trim() || ""
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = qs<HTMLInputElement | HTMLSelectElement>(`#${id}`);
    if (input) input.value = value;
  });
  applyMatchedSellerToEditor(customer, deal);
  renderDocumentPreview(collectDocumentDraft());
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
