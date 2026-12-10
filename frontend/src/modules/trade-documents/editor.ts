/**
 * 外贸单证 · 编辑区（工作流、明细、包装、草稿保存）
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { closeModal, confirmAction, openModal, state } from "../../prototype-api";
import { type Deal, type ImportExportJob, type QuoteHistoryRecord, type TradeDocument, type TradeDocumentItem, type TradeDocumentPackage, type TradeDocumentTemplateData, packagingPlanSummary, type PackagingPlan } from "../models";
import { badge, escapeHtml, qs, qsa } from "../shared";
import { api, setButtonPending, toast } from "../ui";
import { customerDocumentName } from "../leads";
import { controlledDocumentImageUrl, refreshDealsData } from "../deals";
import { ensurePackagingPlansLoaded, openPackagingPlanPicker, packagingPlanById } from "../packaging-plans";
import { applyDocumentCustomerDefaults, applyFallbackSellerToEditor, applyMatchedSellerToEditor, applySellerProfileToEditor, companyNamesMatch, defaultTradeDocument, loadDocumentDefaultsWorkspace } from "./defaults";
import { loadDocumentHistory, loadQuoteHistory, populateDocumentHistoryFilters, populateQuoteHistoryFilters } from "./history";
import { CUSTOM_C_COVERED_TYPES, renderDocumentPreview } from "./preview";
import { openProductPicker } from "./picker";

export function renderJobs(jobs: ImportExportJob[]) {
  const tbody = qs<HTMLElement>("#imports tbody");
  if (!tbody) return;
  tbody.innerHTML = jobs.length ? jobs.map((job) => `<tr><td>${escapeHtml(job.name)}</td><td>${job.type === "import" ? "导入" : "导出"}</td><td>${job.rows.toLocaleString("en-US")} 行</td><td>${badge(job.status === "done" ? "完成" : job.status === "failed" ? "失败" : "待审批", job.status === "done" ? "green" : job.status === "failed" ? "red" : "amber")}</td><td>当前账号</td><td>${escapeHtml(job.createdAt)}</td></tr>`).join("") : `<tr><td colspan="6" class="empty-cell">暂无导入导出任务</td></tr>`;
}

export function documentStatusText(status: string) {
  const map: Record<string, string> = {
    draft: "草稿",
    ready: "已配置",
    pending_approval: "待审批",
    approved: "已审批",
    rejected: "已驳回",
    exported: "已导出",
    void: "已作废"
  };
  return map[status] || "草稿";
}

export function documentTotal(document: TradeDocument) {
  return document.items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
}

export function formatDocumentMoney(value: number, currency = "USD") {
  return `${currency} ${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatDocumentTableMoney(value: number) {
  return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function todayDateInput() {
  return new Date().toISOString().slice(0, 10);
}

export function activeTradeDocument() {
  return state.tradeDocuments.find((document) => document.id === state.selectedDocumentId) || state.tradeDocuments[0] || defaultTradeDocument();
}

export function renderTradeDocuments(documents: TradeDocument[]) {
  const list = qs<HTMLElement>("#documentList");
  if (!list) return;
  const active = documents.find((document) => document.id === state.selectedDocumentId) || documents[0] || defaultTradeDocument();
  state.selectedDocumentId = active.id;
  list.innerHTML = `
    <div class="section-title"><h2>最近单据</h2><span>最多显示 9 份</span></div>
    ${documents.length ? documents.map((document) => `
      <article class="doc-list-card ${document.id === active.id ? "active" : ""}" data-document-id="${escapeHtml(document.id)}">
        <b>${escapeHtml(document.title)}</b>
        <span>${escapeHtml(document.number)} · ${document.type}</span>
        <small>${documentStatusText(document.status)}${["PL","COO","SHIPPING","CUSTOMS"].includes(document.type) ? "" : " · " + formatDocumentMoney(documentTotal(document), document.currency)}</small>
      </article>
    `).join("") : `<div class="empty-cell">暂无单据</div>`}
  `;
  qsa<HTMLElement>("[data-document-id]", list).forEach((card) => {
    card.addEventListener("click", () => {
      state.selectedDocumentId = card.dataset.documentId || null;
      renderTradeDocuments(state.tradeDocuments);
    });
  });
  fillDocumentEditor(active);
}

export function documentTypeLabel(type: string) {
  return ({ PI: "形式发票", CI: "商业发票", PO: "采购订单", CUSTOMS: "报关资料", PL: "装箱单", CONTRACT: "销售合同", QUOTATION: "报价单", COO: "原产地证", SHIPPING: "装运通知", MARKS: "运输唛头" } as Record<string, string>)[type] || type;
}

export interface AdvancedDocumentTemplate {
  id: string;
  name: string;
  category: "sales" | "shipping" | "procurement";
  description: string;
  fileName: string;
  recommendedTypes: TradeDocument["type"][];
  maxItems: number;
  dynamicItems?: boolean;
  compatibility: "full" | "partial";
  warnings: string[];
  assetCapabilities: Array<"letterhead" | "productImages" | "stamp" | "signature">;
}

export const advancedDocumentCategoryLabels: Record<AdvancedDocumentTemplate["category"], string> = {
  sales: "销售单据",
  shipping: "物流单据",
  procurement: "采购协同"
};

export async function uploadDocumentImage(file: File, kind: "letterhead-logo" | "stamp" | "signature" | "product" | "item") {
  if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error("只支持 PNG 或 JPEG 图片");
  if (file.size > 2 * 1024 * 1024) throw new Error("图片不能超过 2 MB");
  const image = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
  return api<{ imageUrl: string }>("/api/document-assets/upload", {
    method: "POST",
    body: JSON.stringify({ image, mime: file.type, kind })
  });
}

function documentConversionTargets(type: TradeDocument["type"]) {
  const map: Record<TradeDocument["type"], TradeDocument["type"][]> = {
    QUOTATION: ["PI", "CONTRACT"],
    PI: ["CI", "PL", "CONTRACT", "CUSTOMS"],
    CI: ["PL", "CUSTOMS", "SHIPPING"],
    // 采购订单（PO）是我方对供应商下的单，与销售侧单据不是同一条链路，
    // 不做自动转换，避免把供应商单据混进客户单据流。
    PO: [],
    CONTRACT: ["PI", "CI", "PL"],
    PL: ["CI", "CUSTOMS", "MARKS"],
    CUSTOMS: ["CI", "PL"],
    COO: ["CUSTOMS"],
    SHIPPING: ["CI", "CUSTOMS"],
    // 运输唛头是包装件标签，不参与单据互转
    MARKS: []
  };
  return map[type] || [];
}

export function openDocumentConversion() {
  const source = activeTradeDocument();
  if (!source.id || source.id === "__new__") {
    toast("请先保存当前单据，再生成其它单据", "error");
    return;
  }
  const targets = documentConversionTargets(source.type);
  if (!targets.length) {
    toast("当前单据没有可转换的类型", "error");
    return;
  }
  openModal("由当前单据生成", `<div class="document-convert-modal"><p>将复制客户、商机、条款和商品明细，生成一份独立草稿。原单据不会被修改。</p><div class="document-convert-options">${targets.map((type) => `<button class="document-convert-option" type="button" data-document-convert-type="${type}"><b>${type}</b><span>${documentTypeLabel(type)}</span></button>`).join("")}</div></div>`, `<button class="btn" data-modal-close>取消</button>`);
  qsa<HTMLButtonElement>("[data-document-convert-type]").forEach((button) => button.addEventListener("click", async () => {
    const targetType = button.dataset.documentConvertType || "";
    button.disabled = true;
    try {
      const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${source.id}/convert`, { method: "POST", body: JSON.stringify({ targetType }) });
      closeModal();
      state.tradeDocuments = [result.document, ...state.tradeDocuments].slice(0, 9);
      state.selectedDocumentId = result.document.id;
      renderTradeDocuments(state.tradeDocuments);
      toast(`${documentTypeLabel(targetType)}草稿已生成`);
    } catch (error) {
      toast(error instanceof Error ? error.message : "单据转换失败", "error");
      button.disabled = false;
    }
  }));
}

export function setDocumentWorkspaceMode(mode: "studio" | "history" | "quote-history" | "defaults") {
  const studio = qs<HTMLElement>("#documentStudioWorkspace");
  const history = qs<HTMLElement>("#documentHistoryWorkspace");
  const quoteHistory = qs<HTMLElement>("#quoteHistoryWorkspace");
  const defaults = qs<HTMLElement>("#documentDefaultsWorkspace");
  if (studio) studio.hidden = mode !== "studio";
  if (history) history.hidden = mode !== "history";
  if (quoteHistory) quoteHistory.hidden = mode !== "quote-history";
  if (defaults) defaults.hidden = mode !== "defaults";
  if (mode === "history") {
    populateDocumentHistoryFilters();
    void loadDocumentHistory();
  }
  if (mode === "quote-history") {
    populateQuoteHistoryFilters();
    void loadQuoteHistory();
  }
  if (mode === "defaults") void loadDocumentDefaultsWorkspace();
}

export function fillDocumentEditor(document: TradeDocument) {
  setDocumentType(document.type);
  renderDocumentWorkflow(document);
  const values: Record<string, string> = {
    docTitleInput: document.title,
    docNumberInput: document.number,
    docIssueDateInput: document.issueDate,
    docTemplateInput: document.templateStyle,
    docLanguageInput: document.language || "EN",
    docThemeInput: DOC_PINNED_TEMPLATE_STYLES.has(document.templateStyle) ? "rose" : (document.templateStyle || "rose"),
    docBuyerInput: document.buyer,
    docBuyerContactInput: document.buyerContact,
    docBuyerAddressInput: document.buyerAddress,
    docSellerInput: document.seller,
    docBrandMarkTextInput: document.brandMarkText || "",
    docSellerContactInput: document.sellerContact || "",
    docSellerPhoneInput: document.sellerPhone || "",
    docSellerEmailInput: document.sellerEmail || "",
    docSellerWebsiteInput: document.sellerWebsite || "",
    docSellerTaxNoInput: document.sellerTaxNo || "",
    docCurrencyInput: document.currency,
    docSellerAddressInput: document.sellerAddress,
    docIncotermInput: document.incoterm,
    docShippingInput: document.shippingMethod,
    docPortLoadingInput: document.portLoading,
    docPortDischargeInput: document.portDischarge,
    docValidityInput: document.validityDate,
    docPaymentInput: document.paymentTerm,
    docBankInput: document.bankInfo,
    docNotesInput: document.notes,
    docOrderNoInput: document.templateData?.orderNo || "",
    docPurchaseRefInput: document.templateData?.purchaseRef || "",
    docBuyerPhoneInput: document.templateData?.buyerPhone || "",
    docBuyerEmailInput: document.templateData?.buyerEmail || "",
    docBuyerTaxNoInput: document.templateData?.buyerTaxNo || "",
    docConsigneeAddressInput: document.templateData?.consigneeAddress || "",
    docDeliveryTimeInput: document.templateData?.deliveryTime || "",
    docDepositPercentInput: document.templateData?.depositPercent ? String(document.templateData.depositPercent) : "",
    docDiscountInput: document.templateData?.discount ? String(document.templateData.discount) : ""
  };
  const shippingCost = document.items.find((item) => item.lineType === "shipping_cost")?.unitPrice || 0;
  values.docShippingCostInput = shippingCost ? String(shippingCost) : "";
  Object.entries(values).forEach(([id, value]) => {
    const input = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`);
    if (input) input.value = value || "";
  });
  renderDocumentItems(document.items);
  renderDocumentPackages(document.templateData?.packages || []);
  syncDocumentPackagingPlan(document.templateData?.packagingPlanId || "", document.templateData?.packagingPlanName || "");
  syncCustomCFieldsVisibility();
  syncShippingCostLabel();
  renderDocThemeSwatches(document.templateStyle);
  renderDocumentPreview(collectDocumentDraft());
}

function renderDocumentWorkflow(document: TradeDocument) {
  const customerSelect = qs<HTMLSelectElement>("#docCustomerInput");
  const dealSelect = qs<HTMLSelectElement>("#docDealInput");
  const sellerSelect = qs<HTMLSelectElement>("#docSellerProfileInput");
  if (customerSelect) {
    customerSelect.innerHTML = `<option value="">未关联客户</option>${state.customers.map((customer) => `<option value="${escapeHtml(customer.id)}">${escapeHtml(customer.company)}${customer.country ? ` · ${escapeHtml(customer.country)}` : ""}</option>`).join("")}`;
    customerSelect.value = document.customerId || "";
  }
  if (dealSelect) {
    const visibleDeals = state.deals.filter((deal) => !document.customerId || deal.customerId === document.customerId);
    dealSelect.innerHTML = `<option value="">未关联商机</option>${visibleDeals.map((deal) => `<option value="${escapeHtml(deal.id)}">${escapeHtml(deal.title)} · ${escapeHtml(deal.stage)}</option>`).join("")}`;
    dealSelect.value = document.dealId || "";
  }
  // 客户与商机是单据创建那一天就钉死的关系（后端 PATCH 也只认原值）。锁定态下先把这件事说在界面上，
  // 而不是等人改完客户、抬头条款被顺手改写之后，导出时才甩一句"请先恢复原关联"。
  const relationLocked = document.status === "approved" || document.status === "exported";
  [customerSelect, dealSelect].forEach((select) => {
    if (!select) return;
    if (relationLocked) select.dataset.relationLocked = "1";
    else delete select.dataset.relationLocked;
    select.title = relationLocked ? "已审批或已导出的单据不能更换客户或商机；如需换客户请新建单据" : "";
  });
  const relationLockHint = qs<HTMLElement>("#docRelationLockHint");
  if (relationLockHint) relationLockHint.hidden = !relationLocked;
  if (sellerSelect) {
    const selected = state.documentAssets.letterheads.find((item) => item.id === document.letterheadId);
    sellerSelect.innerHTML = `<option value="">使用兜底卖方资料</option>${selected && !selected.enabled ? `<option value="${escapeHtml(selected.id)}">${escapeHtml(selected.name)} · 已停用历史档案</option>` : ""}${state.documentAssets.letterheads.filter((item) => item.enabled).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.companyName)}</option>`).join("")}`;
    sellerSelect.value = document.letterheadId || "";
    sellerSelect.onchange = () => {
      const profile = state.documentAssets.letterheads.find((item) => item.id === sellerSelect.value && item.enabled);
      if (profile) applySellerProfileToEditor(profile, "已人工选择卖方公司");
      else applyFallbackSellerToEditor();
    };
  }
  const stampInput = qs<HTMLInputElement>("#docStampIdInput");
  const signatureInput = qs<HTMLInputElement>("#docSignatureIdInput");
  if (stampInput) stampInput.value = document.stampId || "";
  if (signatureInput) signatureInput.value = document.signatureId || "";
  const selectedProfile = state.documentAssets.letterheads.find((item) => item.id === document.letterheadId);
  const matchHint = qs<HTMLElement>("#docSellerMatchHint");
  if (matchHint) {
    // 档案和卖方公司不是同一家时要说清楚：Logo 不会被用上，免得用户以为印的是别人家的东西
    const mismatched = selectedProfile && !companyNamesMatch(selectedProfile.companyName || "", document.seller || "");
    matchHint.textContent = !selectedProfile
      ? "使用团队兜底卖方资料"
      : mismatched
        ? `档案「${selectedProfile.name}」与卖方公司不是同一家，这张单据不会用它的 Logo`
        : `当前卖方 · ${selectedProfile.name}`;
  }
  const status = qs<HTMLElement>("#docStatusBadge");
  if (status) status.textContent = `${documentStatusText(document.status)} · v${document.revision || 1}`;
  const locked = document.status === "approved" || document.status === "exported";
  const voided = document.status === "void";
  const pending = document.status === "pending_approval";
  const buttonState: Record<string, boolean> = {
    documentSubmitApprovalButton: locked || pending || voided,
    documentApproveButton: !pending,
    documentRejectButton: !pending,
    documentVoidButton: document.id === "__new__" || voided,
    documentSendButton: document.id === "__new__" || voided,
    documentNewRevisionButton: !locked && !voided
  };
  Object.entries(buttonState).forEach(([id, disabled]) => {
    const button = qs<HTMLButtonElement>(`#${id}`);
    if (button) button.disabled = disabled;
  });
  const history = qs<HTMLElement>("#documentHistory");
  if (history) {
    const rows = [
      ...(document.audits || []).slice(-12).reverse().map((audit) => `<div class="doc-history-item"><span><b>${escapeHtml(audit.field)}</b>：${escapeHtml(audit.oldValue || "空")} → ${escapeHtml(audit.newValue || "空")}</span><small>${escapeHtml(audit.operatorName)} · ${escapeHtml(audit.createdAt.slice(0, 16).replace("T", " "))}</small></div>`),
      ...(document.sendRecords || []).slice(-8).reverse().map((record) => `<div class="doc-history-item"><span><b>发送</b>：${escapeHtml(record.channel)} · ${escapeHtml(record.recipient)}</span><small>${escapeHtml(record.operatorName)} · ${escapeHtml(record.createdAt.slice(0, 16).replace("T", " "))}</small></div>`)
    ];
    history.innerHTML = rows.length ? `<div class="doc-history-list">${rows.join("")}</div>` : `<p>暂无记录</p>`;
  }
}

export function updateActiveDocument(document: TradeDocument) {
  state.tradeDocuments = state.tradeDocuments.map((item) => item.id === document.id ? document : item);
  state.selectedDocumentId = document.id;
  renderTradeDocuments(state.tradeDocuments);
}

export function submitDocumentApproval() {
  const document = activeTradeDocument();
  if (!document.id || document.id === "__new__") {
    toast("请先保存单据，再提交审批", "error");
    return;
  }
  openModal("提交单据审批", `
    <div class="form-field full"><label>审批说明</label><textarea id="documentApprovalSubmitNote" rows="4">请确认客户、付款条款和交期</textarea><small>说明将随单据版本进入审批记录。</small></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="confirmDocumentApprovalSubmitButton">提交审批</button>`);
  qs<HTMLButtonElement>("#confirmDocumentApprovalSubmitButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const note = qs<HTMLTextAreaElement>("#documentApprovalSubmitNote")?.value.trim() || "";
    setButtonPending(button, true, "提交审批", "提交中");
    try {
      const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/submit-approval`, { method: "POST", body: JSON.stringify({ note }) });
      closeModal();
      updateActiveDocument(result.document);
      toast("单据已提交审批");
    } catch (error) {
      setButtonPending(button, false, "提交审批", "提交中");
      toast(error instanceof Error ? error.message : "提交审批失败", "error");
    }
  });
}

export async function approveActiveDocument() {
  const document = activeTradeDocument();
  if (!document.id || document.status !== "pending_approval") return;
  const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/approve`, { method: "POST", body: JSON.stringify({}) });
  updateActiveDocument(result.document);
  toast("单据已审批通过");
}

export function rejectActiveDocument() {
  const document = activeTradeDocument();
  if (!document.id || document.status !== "pending_approval") return;
  openModal("驳回单据审批", `
    <div class="form-field full"><label>驳回原因</label><textarea id="documentApprovalRejectNote" rows="4" placeholder="例如：请补充付款条款并确认交期"></textarea><small>业务员修改单据后可以重新提交审批。</small></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn danger" id="confirmDocumentApprovalRejectButton">确认驳回</button>`);
  qs<HTMLButtonElement>("#confirmDocumentApprovalRejectButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const note = qs<HTMLTextAreaElement>("#documentApprovalRejectNote")?.value.trim() || "";
    if (!note) {
      toast("驳回必须填写原因", "error");
      qs<HTMLTextAreaElement>("#documentApprovalRejectNote")?.focus();
      return;
    }
    setButtonPending(button, true, "确认驳回", "处理中");
    try {
      const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/reject`, { method: "POST", body: JSON.stringify({ note }) });
      closeModal();
      updateActiveDocument(result.document);
      toast("单据已驳回，业务员可修改后重新提交");
    } catch (error) {
      setButtonPending(button, false, "确认驳回", "处理中");
      toast(error instanceof Error ? error.message : "驳回审批失败", "error");
    }
  });
}

export function voidActiveDocument() {
  const document = activeTradeDocument();
  if (!document.id || document.id === "__new__" || document.status === "void") return;
  openModal("作废单据", `
    <div class="form-field full"><label>作废原因</label><textarea id="documentVoidNote" rows="3" placeholder="例如：客户变更出货方案、改港或换单重出"></textarea><small>作废后单据会保留完整审计记录，不会被删除；如需重出可点击「另存新版本」。</small></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn danger" id="confirmDocumentVoidButton">确认作废</button>`);
  qs<HTMLButtonElement>("#confirmDocumentVoidButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const note = qs<HTMLTextAreaElement>("#documentVoidNote")?.value.trim() || "单据作废";
    setButtonPending(button, true, "确认作废", "处理中");
    try {
      const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/void`, { method: "POST", body: JSON.stringify({ note }) });
      closeModal();
      updateActiveDocument(result.document);
      toast("单据已作废");
    } catch (error) {
      setButtonPending(button, false, "确认作废", "处理中");
      toast(error instanceof Error ? error.message : "作废失败", "error");
    }
  });
}

export async function sendActiveDocument() {
  const document = activeTradeDocument();
  if (!document.id || document.id === "__new__") {
    toast("请先保存单据，再记录发送", "error");
    return;
  }
  openModal("记录发送单据", `
    <div class="form-grid">
      <div class="form-field"><label>发送渠道</label><select id="documentSendChannelInput"><option value="email">Email</option><option value="whatsapp">WhatsApp</option><option value="wechat">微信</option><option value="manual">人工发送</option></select></div>
      <div class="form-field"><label>发送对象</label><input id="documentSendRecipientInput" value="${escapeHtml(document.buyerContact || document.buyer)}" placeholder="邮箱、手机号或联系人"></div>
      <div class="form-field full"><label>发送说明</label><textarea id="documentSendMessageInput" placeholder="例如：Please review the attached PI."></textarea></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="confirmDocumentSendButton">保存发送记录</button>`);
  qs("#confirmDocumentSendButton")?.addEventListener("click", async () => {
    const recipient = qs<HTMLInputElement>("#documentSendRecipientInput")?.value.trim() || "";
    const channel = qs<HTMLSelectElement>("#documentSendChannelInput")?.value || "manual";
    const message = qs<HTMLTextAreaElement>("#documentSendMessageInput")?.value.trim() || "";
    if (!recipient) {
      toast("请填写发送对象", "error");
      return;
    }
    const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/send`, { method: "POST", body: JSON.stringify({ channel, recipient, message }) });
    closeModal();
    updateActiveDocument(result.document);
    toast("发送记录已保存");
  });
}

export async function createDocumentRevision() {
  const document = activeTradeDocument();
  if (!document.id || document.id === "__new__") {
    toast("请先保存单据，再另存新版本", "error");
    return;
  }
  const result = await api<{ document: TradeDocument }>(`/api/trade-documents/${document.id}/revision`, { method: "POST", body: JSON.stringify({}) });
  state.tradeDocuments = [result.document, ...state.tradeDocuments];
  state.selectedDocumentId = result.document.id;
  renderTradeDocuments(state.tradeDocuments);
  toast(`已创建 v${result.document.revision} 新版本`);
}

export function setDocumentType(type: "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING" | "MARKS") {
  qsa<HTMLButtonElement>("#documentTypeTabs button").forEach((button) => {
    button.classList.toggle("active", button.dataset.docType === type);
  });
}

export function currentDocumentType(): "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING" | "MARKS" {
  const activeButton = qs<HTMLButtonElement>("#documentTypeTabs button.active");
  const docType = activeButton?.dataset.docType as "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING" | "MARKS" | undefined;
  return docType || "PI";
}

export function renderDocumentItems(items: TradeDocumentItem[]) {
  const box = qs<HTMLElement>("#documentItemsEditor");
  if (!box) return;
  items = items.filter((item) => item.lineType !== "shipping_cost");
  const productOptions = (selectedId = "") => `<option value="">手工填写</option>${state.products.map((product) => `<option value="${escapeHtml(product.id)}" ${product.id === selectedId ? "selected" : ""}>${escapeHtml(product.nameEn || product.nameZh)}${product.model ? ` · ${escapeHtml(product.model)}` : ""}</option>`).join("")}`;
  box.innerHTML = items.map((item, index) => {
    const resolved = resolveDocumentItemImage(item);
    const imageUrl = resolved.imageUrl;
    const productId = item.productId || resolved.productId;
    const alt = escapeHtml(item.product || `商品 ${index + 1}`);
    // 有图才给 src：空 src 会被浏览器当成当前页面地址再请求一次。
    const previewImg = `<img data-doc-item-preview${imageUrl ? ` src="${escapeHtml(imageUrl)}"` : ""} alt="${alt}"${imageUrl ? "" : " hidden"} onerror="this.hidden=true;const hint=this.nextElementSibling;if(hint){hint.hidden=false;hint.textContent='图片失效';}this.parentElement.classList.add('is-broken');">`;
    return `
    <div class="doc-item-grid" data-doc-item="${escapeHtml(item.id || `item_${index}`)}" data-product-id="${escapeHtml(productId)}" data-image-url="${escapeHtml(imageUrl)}">
      <div class="doc-item-image${imageUrl ? "" : " is-empty"}" role="button" tabindex="0" title="${imageUrl ? "点击更换图片" : "点击上传图片"}">
        ${previewImg}
        <span data-doc-item-hint${imageUrl ? " hidden" : ""}>＋ 图片</span>
        <input type="file" accept="image/png,image/jpeg" data-doc-item-image-input hidden>
      </div>
      <label data-doc-size="product-select"><span>产品库</span><select data-doc-product-select>${productOptions(item.productId || "")}</select></label>
      <label data-doc-size="name"><span>品名</span><input data-doc-field="product" value="${escapeHtml(item.product)}"></label>
      <label data-doc-size="model"><span>型号</span><input data-doc-field="model" value="${escapeHtml(item.model)}"></label>
      <label data-doc-size="model"><span>货号 SKU</span><input data-doc-field="sku" value="${escapeHtml(item.sku || "")}"></label>
      <label data-doc-size="material"><span>材质 Material</span><input data-doc-field="material" value="${escapeHtml(item.material || "")}"></label>
      <label data-doc-size="finish"><span>后处理 Finish</span><input data-doc-field="finish" value="${escapeHtml(item.finish || "")}"></label>
      <label data-doc-size="code"><span>HS Code</span><input data-doc-field="hsCode" value="${escapeHtml(item.hsCode)}"></label>
      <label data-doc-size="short"><span>数量</span><input data-doc-field="quantity" type="number" min="0" value="${item.quantity}"></label>
      <label data-doc-size="short"><span>单位</span><input data-doc-field="unit" value="${escapeHtml(item.unit)}"></label>
      <label data-doc-size="price"><span>单价</span><input data-doc-field="unitPrice" type="number" min="0" step="0.01" value="${item.unitPrice}"></label>
      <label data-doc-size="country"><span>原产国</span><input data-doc-field="originCountry" value="${escapeHtml(item.originCountry)}"></label>
      <label data-doc-size="short"><span>重量kg</span><input data-doc-field="weightKg" type="number" min="0" step="0.01" value="${item.weightKg}"></label>
      <label data-doc-size="short"><span>包装</span><input data-doc-field="packageCount" type="number" min="0" value="${item.packageCount}"></label>
      <button class="doc-item-remove" type="button" title="删除明细">×</button>
    </div>`;
  }).join("");
  qsa<HTMLSelectElement>("[data-doc-product-select]", box).forEach((select) => select.addEventListener("change", () => {
    const row = select.closest<HTMLElement>(".doc-item-grid");
    const product = state.products.find((item) => item.id === select.value);
    if (!row) return;
    row.dataset.productId = product?.id || "";
    const imageUrl = controlledDocumentImageUrl(product?.imageUrl);
    row.dataset.imageUrl = imageUrl;
    const cell = row.querySelector<HTMLElement>(".doc-item-image");
    const img = cell?.querySelector<HTMLImageElement>("[data-doc-item-preview]");
    const hint = cell?.querySelector<HTMLElement>("[data-doc-item-hint]");
    if (cell && img && hint) {
      if (imageUrl) {
        img.src = imageUrl;
        img.alt = product?.nameEn || product?.nameZh || "商品";
        img.hidden = false;
        hint.hidden = true;
      } else {
        img.hidden = true;
        img.removeAttribute("src");
        hint.hidden = false;
        hint.textContent = "＋ 图片";
      }
      cell.classList.toggle("is-empty", !imageUrl);
      cell.classList.remove("is-broken");
      cell.title = imageUrl ? "点击更换图片" : "点击上传图片";
    }
    if (product) {
      const set = (name: string, value: string | number) => {
        const input = row.querySelector<HTMLInputElement>(`[data-doc-field="${name}"]`);
        if (input) input.value = String(value ?? "");
      };
      set("product", product.nameEn || product.nameZh);
      set("model", product.model || "");
      set("hsCode", product.hsCode || "");
      set("unit", product.unit || "PCS");
      set("unitPrice", product.price || 0);
      set("weightKg", product.packWeight || 0);
    }
    renderDocumentPreview(collectDocumentDraft());
  }));
  qsa<HTMLInputElement>("[data-doc-field]", box).forEach((input) => input.addEventListener("input", () => renderDocumentPreview(collectDocumentDraft())));
  // 明细图片位：点一下就换图/补图。图跟着这一行走（dataset.imageUrl → 保存落库），
  // 不依赖产品库，所以手写的明细行也能配图。
  qsa<HTMLElement>(".doc-item-image", box).forEach((cell) => {
    const row = cell.closest<HTMLElement>(".doc-item-grid");
    const picker = cell.querySelector<HTMLInputElement>("[data-doc-item-image-input]");
    if (!row || !picker) return;
    const openPicker = () => { if (!cell.classList.contains("is-busy")) picker.click(); };
    cell.addEventListener("click", openPicker);
    cell.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      openPicker();
    });
    picker.addEventListener("change", async () => {
      const file = picker.files?.[0];
      if (!file) return;
      cell.classList.add("is-busy");
      try {
        const { imageUrl } = await uploadDocumentImage(file, "item");
        row.dataset.imageUrl = imageUrl;
        const img = cell.querySelector<HTMLImageElement>("[data-doc-item-preview]");
        const hint = cell.querySelector<HTMLElement>("[data-doc-item-hint]");
        if (img) { img.src = imageUrl; img.hidden = false; }
        if (hint) hint.hidden = true;
        cell.classList.remove("is-empty", "is-broken");
        cell.title = "点击更换图片";
        renderDocumentPreview(collectDocumentDraft());
      } catch (error) {
        toast(error instanceof Error ? error.message : "图片上传失败", "error");
      } finally {
        cell.classList.remove("is-busy");
        picker.value = "";
      }
    });
  });
  qsa<HTMLButtonElement>(".doc-item-remove", box).forEach((button) => {
    button.addEventListener("click", () => {
      button.closest(".doc-item-grid")?.remove();
      if (!qsa(".doc-item-grid", box).length) addDocumentItem();
      renderDocumentPreview(collectDocumentDraft());
    });
  });
}

export function collectDocumentItems(): TradeDocumentItem[] {
  return qsa<HTMLElement>("#documentItemsEditor .doc-item-grid").map((row, index) => {
    const field = (name: string) => row.querySelector<HTMLInputElement>(`[data-doc-field="${name}"]`)?.value.trim() || "";
    const numberField = (name: string) => Number(row.querySelector<HTMLInputElement>(`[data-doc-field="${name}"]`)?.value || 0);
    return {
      id: row.dataset.docItem || `item_${index}`,
      lineType: "product" as const,
      productId: row.dataset.productId || "",
      imageUrl: row.dataset.imageUrl || "",
      product: field("product"),
      model: field("model"),
      sku: field("sku"),
      material: field("material"),
      finish: field("finish"),
      hsCode: field("hsCode"),
      quantity: numberField("quantity"),
      unit: field("unit") || "PCS",
      unitPrice: numberField("unitPrice"),
      originCountry: field("originCountry"),
      weightKg: numberField("weightKg"),
      packageCount: Math.round(numberField("packageCount"))
    };
  });
}

function emptyDocumentPackage(id: string): TradeDocumentPackage {
  return { id, label: "", contents: "", model: "", netWeight: 0, grossWeight: 0, dimensions: "", destination: "" };
}

function parsePackageCbm(dimensions: string) {
  const raw = (dimensions || "").trim();
  if (!raw) return 0;
  const nums = raw.match(/\d+(?:\.\d+)?/g)?.map(Number).filter((n) => Number.isFinite(n) && n > 0) || [];
  if (nums.length < 3) return 0;
  const [l, w, h] = nums;
  const lower = raw.toLowerCase();
  if (lower.includes("mm")) return (l * w * h) / 1_000_000_000;
  if (/\bm\b/.test(lower) && !lower.includes("cm")) return l * w * h;
  return (l * w * h) / 1_000_000;
}

function updateDocumentPackagesSummary(box: HTMLElement) {
  const summaryEl = box.querySelector<HTMLElement>("[data-doc-packages-summary]");
  if (!summaryEl) return;
  const pkgs = collectDocumentPackages();
  const totalNet = pkgs.reduce((sum, p) => sum + Number(p.netWeight || 0), 0);
  const totalGross = pkgs.reduce((sum, p) => sum + Number(p.grossWeight || 0), 0);
  const totalCbm = pkgs.reduce((sum, p) => sum + parsePackageCbm(p.dimensions || ""), 0);
  summaryEl.innerHTML = `<span>总箱数 <b>${pkgs.length}</b> 箱</span><span>总净重 <b>${totalNet.toFixed(1)}</b> kg</span><span>总毛重 <b>${totalGross.toFixed(1)}</b> kg</span><span>总体积 <b>${totalCbm.toFixed(3)}</b> CBM</span>`;
}

export function renderDocumentPackages(packages: TradeDocumentPackage[]) {
  const box = qs<HTMLElement>("#documentPackagesEditor");
  if (!box) return;
  const list = packages.length ? packages : [emptyDocumentPackage(`pkg_${Date.now()}`)];
  box.innerHTML = `
    <div data-doc-packages-summary style="display:flex;gap:14px;flex-wrap:wrap;padding:8px 12px;margin-bottom:8px;border-radius:8px;background:rgba(15,118,110,.06);border:1px solid rgba(15,118,110,.16);font-size:12px;color:#0f172a;"></div>
    ${list.map((pkg, index) => `
    <div class="doc-package-row" data-doc-package="${escapeHtml(pkg.id || `pkg_${index + 1}`)}">
      <span class="doc-package-index">${index + 1}</span>
      <label><span>包装类型 / 归属设备</span><input data-pkg-field="label" value="${escapeHtml(pkg.label || "")}" placeholder="主机框架 / Main frame"></label>
      <label><span>箱内物品</span><input data-pkg-field="contents" value="${escapeHtml(pkg.contents || "")}" placeholder="可选，补充说明"></label>
      <label><span>型号 / 件号</span><input data-pkg-field="model" value="${escapeHtml(pkg.model || "")}" placeholder="JW-T7 PRO #1"></label>
      <label><span>净重 kg</span><input data-pkg-field="netWeight" type="number" min="0" step="0.01" value="${Number(pkg.netWeight || 0)}"></label>
      <label><span>毛重 kg</span><input data-pkg-field="grossWeight" type="number" min="0" step="0.01" value="${Number(pkg.grossWeight || 0)}"></label>
      <label><span>外尺寸 cm</span><input data-pkg-field="dimensions" value="${escapeHtml(pkg.dimensions || "")}" placeholder="420 × 220 × 260 CM"></label>
      <label><span>目的地</span><input data-pkg-field="destination" value="${escapeHtml(pkg.destination || "")}" placeholder="留空沿用目的港"></label>
      <div class="doc-package-actions">
        <button class="btn" type="button" data-pkg-action="duplicate">复制</button>
        <button class="btn" type="button" data-pkg-action="remove">删除</button>
      </div>
    </div>`).join("")}`;
  updateDocumentPackagesSummary(box);
  qsa<HTMLInputElement>("input[data-pkg-field]", box).forEach((input) => {
    input.addEventListener("input", () => updateDocumentPackagesSummary(box));
  });
  qsa<HTMLButtonElement>("[data-pkg-action]", box).forEach((button) => {
    button.addEventListener("click", () => {
      const row = button.closest<HTMLElement>(".doc-package-row");
      const current = collectDocumentPackages();
      const index = qsa<HTMLElement>(".doc-package-row", box).indexOf(row as HTMLElement);
      if (index < 0) return;
      if (button.dataset.pkgAction === "remove") {
        if (current.length <= 1) {
          renderDocumentPackages([emptyDocumentPackage(`pkg_${Date.now()}`)]);
        } else {
          renderDocumentPackages(current.filter((_, at) => at !== index));
        }
      } else {
        const copy = { ...current[index], id: `pkg_${Date.now()}` };
        const next = [...current];
        next.splice(index + 1, 0, copy);
        renderDocumentPackages(next);
      }
      renderDocumentPreview(collectDocumentDraft());
    });
  });
}

function collectDocumentPackages(): TradeDocumentPackage[] {
  const rows = qsa<HTMLElement>("#documentPackagesEditor .doc-package-row").map((row, index) => {
    const field = (name: string) => row.querySelector<HTMLInputElement>(`[data-pkg-field="${name}"]`)?.value.trim() || "";
    const numberField = (name: string) => Number(row.querySelector<HTMLInputElement>(`[data-pkg-field="${name}"]`)?.value || 0);
    return {
      id: row.dataset.docPackage || `pkg_${index + 1}`,
      label: field("label"),
      contents: field("contents"),
      model: field("model"),
      netWeight: numberField("netWeight"),
      grossWeight: numberField("grossWeight"),
      dimensions: field("dimensions"),
      destination: field("destination")
    };
  });
  // 编辑器为了好输入总会留一行空壳；一个字没填的空壳不该写进 templateData
  return rows.filter((pkg) =>
    Boolean(pkg.label || pkg.contents || pkg.model || pkg.dimensions || pkg.destination)
    || Number(pkg.netWeight || 0) > 0
    || Number(pkg.grossWeight || 0) > 0
  );
}

function documentPlanBlock() {
  return qs<HTMLElement>("#docPackagingPlanBlock");
}

function documentPlanIdentity() {
  const block = documentPlanBlock();
  if (!block) return { id: "", name: "" };
  return { id: block.dataset.planId || "", name: block.dataset.planName || "" };
}

let documentPlanRetryId = "";

export function renderDocumentPackagingPlanSummary() {
  const host = qs<HTMLElement>("#docPackagingPlanSummary");
  const hint = qs<HTMLElement>("#docPackagingPlanHint");
  const clear = qs<HTMLButtonElement>("#docClearPackagingPlanButton");
  const { id, name } = documentPlanIdentity();
  if (clear) clear.hidden = !id;
  if (!host || !hint) return;
  if (!id) {
    host.hidden = true;
    host.innerHTML = "";
    hint.textContent = "从方案库带入一套包装件；带进来后仍可逐件改";
    return;
  }
  const plan = packagingPlanById(id);
  const title = plan?.name || name || "已选包装方案";
  if (!plan) {
    // 方案库还没加载完（或方案已删除）：只给快照名，不编造件数与重量
    host.hidden = false;
    host.innerHTML = `<div class="doc-plan-summary-head"><b>${escapeHtml(title)}</b><span>方案明细已带入下方「包装件」</span></div>`;
    hint.textContent = "已从方案库带入，可逐件修改";
    // 只在「还没加载过」时补一次；方案确实被删掉时再挂 .then 会无限自我重渲染。
    if (!state.packagingPlansLoaded && documentPlanRetryId !== id) {
      documentPlanRetryId = id;
      void ensurePackagingPlansLoaded().then(() => {
        if (documentPlanIdentity().id === id) renderDocumentPackagingPlanSummary();
      });
    }
    return;
  }
  const stats = packagingPlanSummary(plan);
  const rows = plan.items.map((item, index) => `<tr>
    <td>${index + 1}</td>
    <td>${escapeHtml(item.label || "—")}${item.model ? `<small>${escapeHtml(item.model)}</small>` : ""}</td>
    <td>${escapeHtml(item.contents || "—")}</td>
    <td>${item.lengthCm && item.widthCm && item.heightCm ? `${item.lengthCm}×${item.widthCm}×${item.heightCm}` : "—"}</td>
    <td>${item.netWeightKg || 0} / ${item.grossWeightKg || 0}</td>
  </tr>`).join("");
  host.hidden = false;
  host.innerHTML = `
    <div class="doc-plan-summary-head">
      <b>${escapeHtml(plan.name)}</b>
      <span>${plan.code ? `${escapeHtml(plan.code)} · ` : ""}${stats.packages} 件${stats.grossWeightKg > 0 ? ` · 毛重 ${stats.grossWeightKg} kg` : ""}${stats.volumeCbm > 0 ? ` · ${stats.volumeCbm} m³` : ""}</span>
      <em>已带入下方包装件</em>
    </div>
    ${rows ? `<table class="doc-plan-table">
      <thead><tr><th style="width:26px">#</th><th>包装类型 / 归属设备</th><th>箱内物品</th><th style="width:96px">外尺寸 cm</th><th style="width:78px">净 / 毛 kg</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>` : `<div class="doc-plan-summary-head"><span>这个方案还没有包装件</span></div>`}
  `;
  hint.textContent = "已从方案库带入，可逐件修改";
}

export function syncDocumentPackagingPlan(planId: string, planName = "") {
  const block = documentPlanBlock();
  if (!block) return;
  block.dataset.planId = planId;
  block.dataset.planName = planName;
  renderDocumentPackagingPlanSummary();
}

export function applyPackagingPlanToDocument(plan: PackagingPlan) {
  const packages: TradeDocumentPackage[] = plan.items.map((item, index) => ({
    id: `pkg_${Date.now()}_${index + 1}`,
    label: item.label,
    contents: item.contents,
    model: item.model,
    netWeight: Number(item.netWeightKg || 0),
    grossWeight: Number(item.grossWeightKg || 0),
    dimensions: item.lengthCm && item.widthCm && item.heightCm
      ? `${item.lengthCm} × ${item.widthCm} × ${item.heightCm} CM`
      : "",
    destination: ""
  }));
  renderDocumentPackages(packages);
  syncDocumentPackagingPlan(plan.id, plan.name);
  renderDocumentPreview(collectDocumentDraft());
  toast(`已带入「${plan.name}」的 ${packages.length} 个包装件`);
}

export function pickDocumentPackagingPlan() {
  const current = documentPlanIdentity().id;
  void ensurePackagingPlansLoaded();
  openPackagingPlanPicker({
    selectedId: current,
    title: "选择包装方案",
    onSelect: (plan) => {
      if (!plan) return;
      const existing = collectDocumentPackages();
      if (existing.length) {
        const stats = packagingPlanSummary(plan);
        void confirmReplaceDocumentPackages(plan, stats.packages).then((ok) => {
          if (ok) applyPackagingPlanToDocument(plan);
        });
        return;
      }
      applyPackagingPlanToDocument(plan);
    }
  });
}

function confirmReplaceDocumentPackages(plan: PackagingPlan, count: number) {
  return confirmAction({
    title: "替换现有包装件",
    message: `当前单据已经有包装件，换成「${plan.name}」的 ${count} 件？`,
    detail: plan.name,
    detailLabel: "本次选用",
    consequences: ["当前编辑区里的包装件会被方案明细整体替换", "单据编号、金额与其它字段不受影响"],
    confirmLabel: "替换包装件"
  });
}

export function clearDocumentPackagingPlan() {
  syncDocumentPackagingPlan("", "");
  toast("已解除包装方案关联，包装件保持当前内容");
}

function collectDocumentTemplateData(): TradeDocumentTemplateData {
  const value = (id: string) => qs<HTMLInputElement>(`#${id}`)?.value.trim() || "";
  const numberValue = (id: string) => Number(qs<HTMLInputElement>(`#${id}`)?.value || 0);
  return {
    orderNo: value("docOrderNoInput"),
    purchaseRef: value("docPurchaseRefInput"),
    buyerPhone: value("docBuyerPhoneInput"),
    buyerEmail: value("docBuyerEmailInput"),
    buyerTaxNo: value("docBuyerTaxNoInput"),
    consigneeAddress: value("docConsigneeAddressInput"),
    deliveryTime: value("docDeliveryTimeInput"),
    depositPercent: numberValue("docDepositPercentInput"),
    discount: numberValue("docDiscountInput"),
    packages: collectDocumentPackages(),
    packagingPlanId: documentPlanIdentity().id,
    packagingPlanName: documentPlanIdentity().name
  };
}

export function addDocumentPackage() {
  renderDocumentPackages([...collectDocumentPackages(), emptyDocumentPackage(`pkg_${Date.now()}`)]);
  renderDocumentPreview(collectDocumentDraft());
}

export function fillDocumentPackagesFromItems() {
  const items = collectDocumentItems().filter((item) => item.product || item.model);
  const generated: TradeDocumentPackage[] = [];
  let matchedCatalogCount = 0;
  items.forEach((item) => {
    const prod = state.products.find((p) =>
      (item.productId && p.id === item.productId)
      || (item.model && p.model && p.model.toLowerCase() === item.model.toLowerCase())
      || (item.product && (p.nameZh === item.product || p.nameEn === item.product))
    );
    const hasDims = Boolean(prod?.packLength && prod?.packWidth && prod?.packHeight);
    if (prod && (hasDims || prod.packWeight || prod.netWeight)) matchedCatalogCount += 1;
    const count = Math.max(1, Math.round(item.packageCount || 1));
    const fallbackNet = item.weightKg ? Math.round((item.weightKg / count) * 100) / 100 : 0;
    const netEach = prod?.netWeight != null ? Number(prod.netWeight) : fallbackNet;
    const grossEach = prod?.packWeight != null ? Number(prod.packWeight) : (fallbackNet || netEach);
    const dimensions = hasDims ? `${prod!.packLength} × ${prod!.packWidth} × ${prod!.packHeight} CM` : "";
    for (let index = 1; index <= count; index++) {
      generated.push({
        id: `pkg_${Date.now()}_${generated.length}`,
        label: item.product,
        contents: prod?.unitsPerCarton ? `${prod.unitsPerCarton} ${item.unit || "PCS"}/ctn` : "",
        model: `${item.model || item.product}${count > 1 ? ` #${index}` : ""}`,
        netWeight: netEach,
        grossWeight: grossEach,
        dimensions,
        destination: ""
      });
    }
  });
  if (!generated.length) {
    toast("明细里没有可生成包装件的商品", "error");
    return;
  }
  renderDocumentPackages(generated);
  renderDocumentPreview(collectDocumentDraft());
  toast(`已按明细生成 ${generated.length} 个包装件${matchedCatalogCount ? `（已自动带出 ${matchedCatalogCount} 项产品库默认包装尺寸与毛重）` : ""}`);
}

export function syncCustomCFieldsVisibility() {
  const box = qs<HTMLDetailsElement>("#docCustomCFields");
  if (!box) return;
  const selected = qs<HTMLSelectElement>("#docTemplateInput")?.value === "custom-c";
  box.open = selected;
  // 包装方案是定制C 专属：别的模板连入口都不出现，免得选了却没有版式承接
  const planBlock = qs<HTMLElement>("#docPackagingPlanBlock");
  if (planBlock) planBlock.hidden = !selected;
}

export function syncCustomCCoverageHint(document: TradeDocument) {
  const hint = qs<HTMLElement>("#docTemplateCoverageHint");
  if (!hint) return;
  hint.hidden = !(document.templateStyle === "custom-c" && !CUSTOM_C_COVERED_TYPES.includes(document.type));
}

function shippingCostLabel(language = qs<HTMLSelectElement>("#docLanguageInput")?.value || "EN") {  return ({
    EN: "Shipping Cost",
    ES: "Coste de envío",
    RU: "Стоимость доставки",
    AR: "تكلفة الشحن",
    ZH: "运费"
  } as Record<string, string>)[language] || "Shipping Cost";
}

export function syncShippingCostLabel() {
  const label = qs<HTMLElement>("#docShippingCostLabel");
  if (label) label.textContent = shippingCostLabel();
}

export function documentItemDisplayName(document: TradeDocument, item: TradeDocumentItem) {
  return item.lineType === "shipping_cost" ? shippingCostLabel(document.language) : item.product;
}

function normalizeItemMatchKey(value: string) {
  return value.trim().toLowerCase().replace(/[\s_-]+/gu, " ");
}

export function resolveDocumentItemImage(item: TradeDocumentItem): { imageUrl: string; productId: string } {
  if (item.lineType === "shipping_cost") return { imageUrl: "", productId: "" };
  const direct = controlledDocumentImageUrl(item.imageUrl);
  if (direct) return { imageUrl: direct, productId: item.productId || "" };
  const byId = item.productId ? state.products.find((product) => product.id === item.productId) : undefined;
  const byIdImage = controlledDocumentImageUrl(byId?.imageUrl);
  if (byId && byIdImage) return { imageUrl: byIdImage, productId: byId.id };
  const keys = [item.model, item.product, item.sku]
    .map((value) => normalizeItemMatchKey(value || ""))
    .filter((value) => value.length >= 3);
  if (!keys.length) return { imageUrl: "", productId: item.productId || "" };
  const matched = state.products.find((product) => Boolean(controlledDocumentImageUrl(product.imageUrl))
    && [product.model, product.nameZh, product.nameEn, product.sku]
      .map((value) => normalizeItemMatchKey(value || ""))
      .some((value) => keys.includes(value)));
  if (!matched) return { imageUrl: "", productId: item.productId || "" };
  return { imageUrl: controlledDocumentImageUrl(matched.imageUrl), productId: matched.id };
}

export function documentItemImageUrl(item: TradeDocumentItem) {
  return resolveDocumentItemImage(item).imageUrl;
}

export function documentHasItemImages(document: TradeDocument) {
  return document.items.some((item) => Boolean(documentItemImageUrl(item)));
}

export function documentItemImageCell(document: TradeDocument, item: TradeDocumentItem, size = 44) {
  const imageUrl = documentItemImageUrl(item);
  const cell = (content: string) => `<td style="padding:4px;text-align:center;vertical-align:middle;width:${size + 10}px;">${content}</td>`;
  if (!imageUrl) return cell("");
  const alt = escapeHtml(documentItemDisplayName(document, item) || "item");
  // 图文件丢了就留白：正式单据上不能印出「图片失效」这种字样，但也不能显示破图标。
  return cell(`<img src="${escapeHtml(imageUrl)}" alt="${alt}" style="display:block;margin:0 auto;width:${size}px;height:${size}px;object-fit:contain;background:#fff;border-radius:3px;" onerror="this.style.visibility='hidden'">`);
}

export function collectDocumentDraft(): TradeDocument {
  const existing = state.tradeDocuments.find((document) => document.id === state.selectedDocumentId);
  const items = collectDocumentItems();
  const shippingCost = Number(qs<HTMLInputElement>("#docShippingCostInput")?.value || 0);
  if (shippingCost > 0) {
    items.push({
      id: "shipping_cost",
      lineType: "shipping_cost",
      product: shippingCostLabel(),
      model: "",
      hsCode: "",
      quantity: 1,
      unit: "LOT",
      unitPrice: shippingCost,
      originCountry: "",
      weightKg: 0,
      packageCount: 0
    });
  }
  return {
    id: existing?.id || state.selectedDocumentId || "__new__",
    customerId: qs<HTMLSelectElement>("#docCustomerInput")?.value || existing?.customerId || "",
    dealId: qs<HTMLSelectElement>("#docDealInput")?.value || existing?.dealId || "",
    revision: existing?.revision || 1,
    derivedFromDocumentId: existing?.derivedFromDocumentId,
    derivedFromType: existing?.derivedFromType,
    type: currentDocumentType(),
    title: qs<HTMLInputElement>("#docTitleInput")?.value.trim() || "未命名单据",
    number: qs<HTMLInputElement>("#docNumberInput")?.value.trim() || `DOC-${Date.now()}`,
    issueDate: qs<HTMLInputElement>("#docIssueDateInput")?.value || todayDateInput(),
    buyer: qs<HTMLInputElement>("#docBuyerInput")?.value.trim() || "",
    buyerAddress: qs<HTMLInputElement>("#docBuyerAddressInput")?.value.trim() || "",
    buyerContact: qs<HTMLInputElement>("#docBuyerContactInput")?.value.trim() || "",
    seller: qs<HTMLInputElement>("#docSellerInput")?.value.trim() || "",
    brandMarkText: qs<HTMLInputElement>("#docBrandMarkTextInput")?.value.trim() || "",
    sellerAddress: qs<HTMLInputElement>("#docSellerAddressInput")?.value.trim() || "",
    sellerContact: qs<HTMLInputElement>("#docSellerContactInput")?.value.trim() || "",
    sellerPhone: qs<HTMLInputElement>("#docSellerPhoneInput")?.value.trim() || "",
    sellerEmail: qs<HTMLInputElement>("#docSellerEmailInput")?.value.trim() || "",
    sellerWebsite: qs<HTMLInputElement>("#docSellerWebsiteInput")?.value.trim() || "",
    sellerTaxNo: qs<HTMLInputElement>("#docSellerTaxNoInput")?.value.trim() || "",
    currency: qs<HTMLSelectElement>("#docCurrencyInput")?.value || "USD",
    incoterm: qs<HTMLSelectElement>("#docIncotermInput")?.value || "DAP",
    paymentTerm: qs<HTMLInputElement>("#docPaymentInput")?.value.trim() || "",
    shippingMethod: qs<HTMLSelectElement>("#docShippingInput")?.value || "Sea freight",
    portLoading: qs<HTMLInputElement>("#docPortLoadingInput")?.value.trim() || "",
    portDischarge: qs<HTMLInputElement>("#docPortDischargeInput")?.value.trim() || "",
    validityDate: qs<HTMLInputElement>("#docValidityInput")?.value || "",
    bankInfo: qs<HTMLTextAreaElement>("#docBankInput")?.value.trim() || "",
    notes: qs<HTMLTextAreaElement>("#docNotesInput")?.value.trim() || "",
    templateStyle: (qs<HTMLSelectElement>("#docTemplateInput")?.value as TradeDocument["templateStyle"]) || (qs<HTMLSelectElement>("#docThemeInput")?.value as TradeDocument["templateStyle"]) || "rose",
    templateData: collectDocumentTemplateData(),
    language: (qs<HTMLSelectElement>("#docLanguageInput")?.value as TradeDocument["language"]) || "EN",
    status: existing?.status || "draft",
    audits: existing?.audits || [],
    sendRecords: existing?.sendRecords || [],
    letterheadId: qs<HTMLSelectElement>("#docSellerProfileInput")?.value ?? existing?.letterheadId ?? "",
    stampId: qs<HTMLInputElement>("#docStampIdInput")?.value ?? existing?.stampId ?? "",
    signatureId: qs<HTMLInputElement>("#docSignatureIdInput")?.value ?? existing?.signatureId ?? "",
    includeProductImages: existing?.includeProductImages || false,
    letterheadSnapshot: existing?.letterheadSnapshot,
    stampSnapshot: existing?.stampSnapshot,
    signatureSnapshot: existing?.signatureSnapshot,
    updatedAt: new Date().toISOString(),
    items
  };
}

function documentEditableSnapshot(document: TradeDocument) {
  return {
    customerId: document.customerId || "",
    dealId: document.dealId || "",
    type: document.type,
    title: document.title || "",
    number: document.number || "",
    issueDate: document.issueDate || "",
    buyer: document.buyer || "",
    buyerAddress: document.buyerAddress || "",
    buyerContact: document.buyerContact || "",
    seller: document.seller || "",
    brandMarkText: document.brandMarkText || "",
    sellerAddress: document.sellerAddress || "",
    sellerContact: document.sellerContact || "",
    sellerPhone: document.sellerPhone || "",
    sellerEmail: document.sellerEmail || "",
    sellerWebsite: document.sellerWebsite || "",
    sellerTaxNo: document.sellerTaxNo || "",
    currency: document.currency || "",
    incoterm: document.incoterm || "",
    paymentTerm: document.paymentTerm || "",
    shippingMethod: document.shippingMethod || "",
    portLoading: document.portLoading || "",
    portDischarge: document.portDischarge || "",
    validityDate: document.validityDate || "",
    bankInfo: document.bankInfo || "",
    notes: document.notes || "",
    language: document.language || "EN",
    templateStyle: document.templateStyle || "rose",
    letterheadId: document.letterheadId || "",
    stampId: document.stampId || "",
    signatureId: document.signatureId || "",
    includeProductImages: Boolean(document.includeProductImages),
    items: (document.items || []).map((item) => ({
      id: item.id || "",
      lineType: item.lineType || "product",
      productId: item.productId || "",
      imageUrl: item.imageUrl || "",
      product: item.product || "",
      model: item.model || "",
      material: item.material || "",
      finish: item.finish || "",
      hsCode: item.hsCode || "",
      quantity: Number(item.quantity) || 0,
      unit: item.unit || "",
      unitPrice: Number(item.unitPrice) || 0,
      originCountry: item.originCountry || "",
      weightKg: Number(item.weightKg) || 0,
      packageCount: Number(item.packageCount) || 0
    }))
  };
}

export function documentDraftHasChanges(draft: TradeDocument, source: TradeDocument) {
  return JSON.stringify(documentEditableSnapshot(draft)) !== JSON.stringify(documentEditableSnapshot(source));
}

export function restoreLockedDocumentRelation(): boolean {
  const document = activeTradeDocument();
  if (!document || document.id === "__new__") return false;
  if (document.status !== "approved" && document.status !== "exported") return false;
  const customerSelect = qs<HTMLSelectElement>("#docCustomerInput");
  const dealSelect = qs<HTMLSelectElement>("#docDealInput");
  if (customerSelect) customerSelect.value = document.customerId || "";
  if (dealSelect) {
    const visibleDeals = state.deals.filter((deal) => !document.customerId || deal.customerId === document.customerId);
    dealSelect.innerHTML = `<option value="">未关联商机</option>${visibleDeals.map((deal) => `<option value="${escapeHtml(deal.id)}">${escapeHtml(deal.title)} · ${escapeHtml(deal.stage)}</option>`).join("")}`;
    dealSelect.value = document.dealId || "";
  }
  toast("已审批或已导出的单据不能更换客户或商机；如需换客户请先新建单据", "error");
  return true;
}

export async function saveLockedDocumentDraftAsRevision(source: TradeDocument, draft: TradeDocument) {
  // 兜底：正常路径上已被 restoreLockedDocumentRelation 拦下，这里只可能是界面残留的旧值。
  // 不再抛错把人卡死，直接按原关联纠正后继续导出 —— 客户/商机本来就不随修改走。
  if (draft.customerId !== source.customerId || draft.dealId !== source.dealId) {
    draft = {
      ...draft,
      customerId: source.customerId,
      dealId: source.dealId,
      // 换客户时抬头与条款是被联动改写的，一并还原，免得单据出现"新客户抬头 + 原客户关联"的错配。
      buyer: source.buyer,
      buyerAddress: source.buyerAddress,
      buyerContact: source.buyerContact
    };
    toast("已审批或已导出的单据不能更换客户或商机，已按原关联另存新版本", "error");
  }
  const revisionResult = await api<{ document: TradeDocument }>(`/api/trade-documents/${source.id}/revision`, {
    method: "POST",
    body: JSON.stringify({})
  });
  const revision = revisionResult.document;
  const saved = await api<{
    document: TradeDocument;
    dealSync?: { deal: Deal; history: QuoteHistoryRecord; changes: string[]; changed: boolean } | null;
  }>(`/api/trade-documents/${revision.id}`, {
    method: "PATCH",
    body: JSON.stringify({
      ...draft,
      customerId: revision.customerId,
      dealId: revision.dealId,
      revision: revision.revision,
      number: revision.number,
      title: draft.title === source.title ? revision.title : draft.title,
      status: "ready"
    })
  });
  state.tradeDocuments = [saved.document, ...state.tradeDocuments.filter((document) => document.id !== saved.document.id)];
  state.selectedDocumentId = saved.document.id;
  if (saved.dealSync?.deal) {
    state.deals = state.deals.map((deal) => deal.id === saved.dealSync!.deal.id ? saved.dealSync!.deal : deal);
    await refreshDealsData(false);
    toast(`新版本已保存，商机已同步 ${saved.dealSync.deal.items?.length || 0} 项产品及 ${formatDocumentMoney(saved.dealSync.deal.amount, saved.dealSync.deal.currency)}`);
  }
  renderTradeDocuments(state.tradeDocuments);
  return saved.document;
}

const DOC_I18N: Record<string, Record<string, string>> = {
  EN: { seller:"Seller", buyer:"Buyer", incoterm:"Incoterm", payment:"Payment", shipment:"Shipment", validity:"Validity", portLoading:"Port of Loading", portDischarge:"Port of Discharge", docType:"Document Type", status:"Status", description:"Description", image:"Image", model:"Model", hsCode:"HS Code", qty:"Qty", unitPrice:"Unit Price", amount:"Amount", origin:"Origin", weight:"Weight", pkgs:"Pkgs", shippingCost:"Shipping Cost", subTotal:"Subtotal", vat:"VAT", totalAmount:"Total Amount", bankNotes:"Bank / Notes", authorized:"AUTHORIZED", no:"No.", date:"Date", currency:"Currency", netWeight:"Net Weight", grossWeight:"Gross Weight", totalPackages:"Total Packages", totalWeight:"Total Weight", countryOfOrigin:"Country of Origin", signedBy:"Signed By", dateOfIssue:"Date of Issue", vessel:"Vessel", blNo:"B/L No.", container:"Container", eta:"ETA", etd:"ETD", marks:"Marks & Numbers", descriptionOfGoods:"Description of Goods", quantity:"Quantity", unit:"Unit", packageType:"Package Type", terms:"Terms & Conditions", signatures:"Signatures", sellerSign:"For and on behalf of Seller", buyerSign:"For and on behalf of Buyer", thisIsToCertify:"This is to certify that the goods mentioned in this invoice originated in", issuedUnder:"Issued under", referenceNo:"Reference No.", subject:"Subject", dearSirs:"Dear Sirs,", weArePleased:"We are pleased to inform you that the following shipment has been dispatched:", regards:"Best Regards", packingListDesc:"Packing List", contractDesc:"Sales Contract", quotationDesc:"Quotation", quoteValidUntil:"Quote Valid Until", quotedBy:"Quoted By", acceptedBy:"Accepted By", quoteTerms:"Quotation Terms", priceSubjectToChange:"Prices are subject to final confirmation. This quotation expires after the validity date.", revisionLabel:"Rev.", quoteNumber:"Quote No.", cooDesc:"Certificate of Origin", shippingDesc:"Shipping Advice", proformaDesc:"Proforma Invoice", poDesc:"Purchase Order", commercialDesc:"Commercial Invoice", customsTitle:"Customs Clearance Documents", customsSub:"Customs Declaration Package", exportDate:"Export Date", customsDecl:"Customs Declaration", declElements:"Declaration Elements", invoice:"Invoice", packingListShort:"Packing List", contractDoc:"Contract", authorization:"Power of Attorney", fillingGuide:"Filing Guide", shipperInfo:"Shipper Information", consigneeInfo:"Consignee Information", companyName:"Company Name", companyAddress:"Company Address", contactInfo:"Contact", transportInfo:"Transport & Logistics", totalGrossWeight:"Total Gross Weight", packageCount:"Package Count", tradeTerms:"Trade Terms", goodsList:"Goods Detail List", itemsUnit:"items", goodsName:"Goods Name", paymentTradeTerms:"Payment & Trade Terms", paymentCondition:"Payment Terms", customsNotice:"Please verify HS codes, brand/model, weight and other customs declaration elements" },
  ES: { seller:"Vendedor", buyer:"Comprador", incoterm:"Incoterm", payment:"Pago", shipment:"Envío", validity:"Validez", portLoading:"Puerto de Carga", portDischarge:"Puerto de Descarga", docType:"Tipo de Documento", status:"Estado", description:"Descripción", image:"Imagen", model:"Modelo", hsCode:"Código HS", qty:"Cant.", unitPrice:"Precio Unit.", amount:"Importe", origin:"Origen", weight:"Peso", pkgs:"Bultos", shippingCost:"Coste de envío", subTotal:"Subtotal", vat:"IVA", totalAmount:"Total", bankNotes:"Banco / Notas", authorized:"AUTORIZADO", no:"Nº", date:"Fecha", currency:"Moneda", netWeight:"Peso Neto", grossWeight:"Peso Bruto", totalPackages:"Total Bultos", totalWeight:"Peso Total", countryOfOrigin:"País de Origen", signedBy:"Firmado por", dateOfIssue:"Fecha de Emisión", vessel:"Buque", blNo:"Nº B/L", container:"Contenedor", eta:"ETA", etd:"ETD", marks:"Marcas y Números", descriptionOfGoods:"Descripción de Mercancías", quantity:"Cantidad", unit:"Unidad", packageType:"Tipo de Embalaje", terms:"Términos y Condiciones", signatures:"Firmas", sellerSign:"En nombre del Vendedor", buyerSign:"En nombre del Comprador", thisIsToCertify:"Por la presente se certifica que las mercancías mencionadas en esta factura son originarias de", issuedUnder:"Emitido bajo", referenceNo:"Nº de Referencia", subject:"Asunto", dearSirs:"Estimados Señores,", weArePleased:"Nos complace informarle que el siguiente envío ha sido despachado:", regards:"Saludos Cordiales", packingListDesc:"Lista de Empaque", contractDesc:"Contrato de Venta", quotationDesc:"Cotización", quoteValidUntil:"Oferta válida hasta", quotedBy:"Cotizado por", acceptedBy:"Aceptado por", quoteTerms:"Términos de la Cotización", priceSubjectToChange:"Los precios están sujetos a confirmación final. Esta cotización expira después de la fecha de validez.", revisionLabel:"Rev.", quoteNumber:"Nº de Cotización", cooDesc:"Certificado de Origen", shippingDesc:"Aviso de Embarque", proformaDesc:"Factura Proforma", poDesc:"Orden de Compra", commercialDesc:"Factura Comercial", customsTitle:"Documentos de Despacho Aduanero", customsSub:"Paquete de Declaración Aduanera", exportDate:"Fecha de Exportación", customsDecl:"Declaración Aduanera", declElements:"Elementos de Declaración", invoice:"Factura", packingListShort:"Lista de Empaque", contractDoc:"Contrato", authorization:"Carta Poder", fillingGuide:"Guía de Declaración", shipperInfo:"Información del Exportador", consigneeInfo:"Información del Consignatario", companyName:"Nombre de la Empresa", companyAddress:"Dirección de la Empresa", contactInfo:"Contacto", transportInfo:"Transporte y Logística", totalGrossWeight:"Peso Total Bruto", packageCount:"Número de Bultos", tradeTerms:"Términos Comerciales", goodsList:"Lista Detallada de Mercancías", itemsUnit:"artículos", goodsName:"Nombre del Producto", paymentTradeTerms:"Pago y Términos Comerciales", paymentCondition:"Condiciones de Pago", customsNotice:"Verifique códigos HS, marca/modelo, peso y otros elementos de declaración aduanera" },
  RU: { seller:"Продавец", buyer:"Покупатель", incoterm:"Инкотермс", payment:"Оплата", shipment:"Отгрузка", validity:"Срок действия", portLoading:"Порт погрузки", portDischarge:"Порт выгрузки", docType:"Тип документа", status:"Статус", description:"Описание", image:"Изображение", model:"Модель", hsCode:"Код ТН ВЭД", qty:"Кол-во", unitPrice:"Цена за ед.", amount:"Сумма", origin:"Происхождение", weight:"Вес", pkgs:"Мест", subTotal:"Подытог", vat:"НДС", totalAmount:"Итого", bankNotes:"Банк / Примечания", authorized:"АВТОРИЗОВАНО", no:"№", date:"Дата", currency:"Валюта", netWeight:"Чистый вес", grossWeight:"Брутто вес", totalPackages:"Всего мест", totalWeight:"Общий вес", countryOfOrigin:"Страна происхождения", signedBy:"Подписано", dateOfIssue:"Дата выдачи", vessel:"Судно", blNo:"№ коносамента", container:"Контейнер", eta:"ETA", etd:"ETD", marks:"Марки и номера", descriptionOfGoods:"Описание товаров", quantity:"Количество", unit:"Единица", packageType:"Тип упаковки", terms:"Условия", signatures:"Подписи", sellerSign:"От имени Продавца", buyerSign:"От имени Покупателя", thisIsToCertify:"Настоящим удостоверяется, что товары, указанные в этом счете, происхождением из", issuedUnder:"Выдано в соответствии с", referenceNo:"Референс №", subject:"Тема", dearSirs:"Уважаемые господа,", weArePleased:"С удовольствием сообщаем вам, что следующая партия товара была отгружена:", regards:"С уважением", packingListDesc:"Упаковочный лист", contractDesc:"Договор купли-продажи", quotationDesc:"Коммерческое предложение", quoteValidUntil:"Предложение действует до", quotedBy:"Подготовил", acceptedBy:"Принято", quoteTerms:"Условия предложения", priceSubjectToChange:"Цены подлежат окончательному подтверждению. Предложение утрачивает силу после истечения срока действия.", revisionLabel:"Ред.", quoteNumber:"№ предложения", cooDesc:"Сертификат происхождения", shippingDesc:"Извещение об отгрузке", proformaDesc:"Проформа-счет", poDesc:"Заказ на закупку", commercialDesc:"Коммерческий счет", customsTitle:"Таможенные документы", customsSub:"Таможенный пакет декларации", exportDate:"Дата экспорта", customsDecl:"Таможенная декларация", declElements:"Элементы декларации", invoice:"Счет-фактура", packingListShort:"Упаковочный лист", contractDoc:"Договор", authorization:"Доверенность", fillingGuide:"Руководство по заполнению", shipperInfo:"Информация об отправителе", consigneeInfo:"Информация о получателе", companyName:"Название компании", companyAddress:"Адрес компании", contactInfo:"Контакт", transportInfo:"Транспорт и логистика", totalGrossWeight:"Общий брутто вес", packageCount:"Количество мест", tradeTerms:"Торговые термины", goodsList:"Подробный перечень товаров", itemsUnit:"позиций", goodsName:"Наименование товара", paymentTradeTerms:"Оплата и торговые условия", paymentCondition:"Условия оплаты", customsNotice:"Проверьте коды ТН ВЭД, марку/модель, вес и другие элементы таможенной декларации" },
  AR: { seller:"البائع", buyer:"المشتري", incoterm:"إنكوترمز", payment:"الدفع", shipment:"الشحن", validity:"الصلاحية", portLoading:"ميناء التحميل", portDischarge:"ميناء التفريغ", docType:"نوع المستند", status:"الحالة", description:"الوصف", image:"صورة", model:"الموديل", hsCode:"رمز HS", qty:"الكمية", unitPrice:"سعر الوحدة", amount:"المبلغ", origin:"المنشأ", weight:"الوزن", pkgs:"العبوات", subTotal:"المجموع الفرعي", vat:"الضريبة", totalAmount:"المجموع", bankNotes:"البنك / الملاحظات", authorized:"معتمد", no:"رقم", date:"التاريخ", currency:"العملة", netWeight:"الوزن الصافي", grossWeight:"الوزن الإجمالي", totalPackages:"إجمالي العبوات", totalWeight:"الوزن الكلي", countryOfOrigin:"بلد المنشأ", signedBy:"موقّع من", dateOfIssue:"تاريخ الإصدار", vessel:"السفينة", blNo:"رقم بوليصة الشحن", container:"الحاوية", eta:"ETA", etd:"ETD", marks:"العلامات والأرقام", descriptionOfGoods:"وصف البضائع", quantity:"الكمية", unit:"الوحدة", packageType:"نوع التعبئة", terms:"الشروط والأحكام", signatures:"التوقيعات", sellerSign:"نيابة عن البائع", buyerSign:"نيابة عن المشتري", thisIsToCertify:"نشهد بأن البضائع المذكورة في هذه الفاتورة منشأها", issuedUnder:"صدر بموجب", referenceNo:"رقم المرجع", subject:"الموضوع", dearSirs:"السادة المحترمون،", weArePleased:"يسعدنا إعلامكم بأن الشحنة التالية قد تم إرسالها:", regards:"مع خالص التحيات", packingListDesc:"قائمة التعبئة", contractDesc:"عقد البيع", quotationDesc:"عرض سعر", quoteValidUntil:"العرض ساري حتى", quotedBy:"مُعد من قبل", acceptedBy:"مقبول من قبل", quoteTerms:"شروط العرض", priceSubjectToChange:"الأسعار قابلة للتأكيد النهائي. ينتهي هذا العرض بعد تاريخ الصلاحية.", revisionLabel:"إصدار", quoteNumber:"رقم العرض", cooDesc:"شهادة المنشأ", shippingDesc:"إشعار الشحن", proformaDesc:"فاتورة مبدئية", poDesc:"أمر شراء", commercialDesc:"فاتورة تجارية", customsTitle:"وثائق التخليص الجمركي", customsSub:"حزمة الإقرار الجمركي", exportDate:"تاريخ التصدير", customsDecl:"الإقرار الجمركي", declElements:"عناصر الإقرار", invoice:"فاتورة", packingListShort:"قائمة التعبئة", contractDoc:"عقد", authorization:"وكالة", fillingGuide:"دليل التعبئة", shipperInfo:"معلومات المُصدّر", consigneeInfo:"معلومات المُستلم", companyName:"اسم الشركة", companyAddress:"عنوان الشركة", contactInfo:"جهة الاتصال", transportInfo:"النقل والخدمات اللوجستية", totalGrossWeight:"إجمالي الوزن الإجمالي", packageCount:"عدد العبوات", tradeTerms:"الشروط التجارية", goodsList:"قائمة تفصيلية للبضائع", itemsUnit:"أصناف", goodsName:"اسم المنتج", paymentTradeTerms:"الدفع والشروط التجارية", paymentCondition:"شروط الدفع", customsNotice:"يرجى التحقق من رموز HS والعلامة/الموديل والوزن وعناصر الإقرار الجمركي الأخرى" },
  ZH: { seller:"卖方", buyer:"买方", incoterm:"贸易条款", payment:"付款条款", shipment:"运输方式", validity:"有效期", portLoading:"装运港", portDischarge:"目的港", docType:"单据类型", status:"状态", description:"品名", image:"图片", model:"型号", hsCode:"HS编码", qty:"数量", unitPrice:"单价", amount:"金额", origin:"原产国", weight:"重量", pkgs:"包装", subTotal:"小计", vat:"增值税", totalAmount:"合计金额", bankNotes:"银行信息/备注", authorized:"授权签字", no:"编号", date:"日期", currency:"币种", netWeight:"净重", grossWeight:"毛重", totalPackages:"总包装数", totalWeight:"总重量", countryOfOrigin:"原产国", signedBy:"签字人", dateOfIssue:"签发日期", vessel:"船名", blNo:"提单号", container:"集装箱号", eta:"预计到港", etd:"预计开船", marks:"唛头", descriptionOfGoods:"货物描述", quantity:"数量", unit:"单位", packageType:"包装类型", terms:"条款与条件", signatures:"签字", sellerSign:"卖方代表签字", buyerSign:"买方代表签字", thisIsToCertify:"兹证明本发票所列货物原产于", issuedUnder:"签发依据", referenceNo:"参考号", subject:"事由", dearSirs:"敬启者：", weArePleased:"兹通知贵方，以下货物已发运：", regards:"此致敬礼", packingListDesc:"装箱单", contractDesc:"销售合同", quotationDesc:"报价单", quoteValidUntil:"报价有效期至", quotedBy:"报价方签字", acceptedBy:"客户确认签字", quoteTerms:"报价条款", priceSubjectToChange:"价格以最终确认为准，报价有效期后自动失效。", revisionLabel:"版本", quoteNumber:"报价编号", cooDesc:"原产地证书", shippingDesc:"装运通知", proformaDesc:"形式发票", poDesc:"采购订单", commercialDesc:"商业发票", customsTitle:"报关资料", customsSub:"Customs Clearance Documents", exportDate:"出口日期", customsDecl:"报关单", declElements:"申报要素", invoice:"发票", packingListShort:"箱单", contractDoc:"合同", authorization:"委托书", fillingGuide:"填制规范", shipperInfo:"发货人信息", consigneeInfo:"收货人信息", companyName:"公司名称", companyAddress:"公司地址", contactInfo:"联系方式", transportInfo:"运输与物流信息", totalGrossWeight:"总毛重", packageCount:"包装件数", tradeTerms:"贸易术语", goodsList:"货物明细清单", itemsUnit:"项商品", goodsName:"货物名称", paymentTradeTerms:"支付与贸易条款", paymentCondition:"付款条件", customsNotice:"请核对 HS 编码、品牌型号、重量等海关申报要素" }
};

export const DOC_THEMES: Record<string, { primary: string; light: string; text: string }> = {
  indigo: { primary: "#3157d5", light: "#eef2ff", text: "#1e293b" },
  emerald: { primary: "#059669", light: "#ecfdf5", text: "#1e293b" },
  rose: { primary: "#e11d48", light: "#fff1f2", text: "#1e293b" },
  slate: { primary: "#475569", light: "#f1f5f9", text: "#1e293b" },
  amber: { primary: "#d97706", light: "#fffbeb", text: "#1e293b" },
  executive: { primary: "#1e293b", light: "#f1f5f9", text: "#1e293b" },
  classic: { primary: "#374151", light: "#f9fafb", text: "#1e293b" },
  compact: { primary: "#6b7280", light: "#f3f4f6", text: "#1e293b" },
  longtec: { primary: "#111111", light: "#d9fbfb", text: "#111111" },
  // 定制B 是黑白制式单据（不跟随主题色），这里只用于兜底取色
  "custom-b": { primary: "#111111", light: "#ededed", text: "#111111" },
  // 定制C（湛蓝制式）同样固定配色，色板只做兜底
  "custom-c": { primary: "#1d4ed8", light: "#eff6ff", text: "#1b2736" }
};

export const DOC_PINNED_TEMPLATE_STYLES = new Set<string>(["longtec", "custom-b", "custom-c"]);

export const DOC_TEMPLATE_LABELS: Record<string, string> = {
  rose: "Rose 玫红",
  indigo: "Indigo 深靛蓝",
  emerald: "Emerald 翡翠绿",
  slate: "Slate 石板灰",
  amber: "Amber 琥珀金",
  executive: "Executive 高级汇报风",
  classic: "Classic 经典贸易风",
  compact: "Compact 紧凑清关风",
  longtec: "定制A",
  "custom-b": "定制B",
  "custom-c": "定制C"
};

export function docTemplateLabel(style: string): string {
  return DOC_TEMPLATE_LABELS[style] || style;
}

export function docLabel(document: TradeDocument, key: string): string {
  const lang = document.language || "EN";
  return (DOC_I18N[lang] || DOC_I18N.EN)[key] || (DOC_I18N.EN)[key] || key;
}

export function docTypeTitle(document: TradeDocument): string {
  const map: Record<string, string> = { PI: "proformaDesc", CI: "commercialDesc", PO: "poDesc", PL: "packingListDesc", CONTRACT: "contractDesc", QUOTATION: "quotationDesc", COO: "cooDesc", SHIPPING: "shippingDesc" };
  return docLabel(document, map[document.type] || "proformaDesc");
}

export function addDocumentItem() {
  const draft = collectDocumentDraft();
  draft.items.push({ id: `item_${Date.now()}`, product: "", model: "", hsCode: "", quantity: 1, unit: "PCS", unitPrice: 0, originCountry: "", weightKg: 0, packageCount: 0 });
  renderDocumentItems(draft.items);
  renderDocumentPreview(draft);
}

export function openNewDocument() {
  state.selectedDocumentId = "__new__";
  fillDocumentEditor(defaultTradeDocument(currentDocumentType()));
  qsa<HTMLElement>(".doc-list-card").forEach((card) => card.classList.remove("active"));
  toast("已创建单据草稿，保存后写入数据库");
}

export function renderDocThemeSwatches(activeTheme?: string) {
  const wrap = qs<HTMLElement>("#docThemeSwatches");
  if (!wrap) return;
  const themes = [
    { id: "indigo", color: "#3157d5" }, { id: "emerald", color: "#059669" },
    { id: "rose", color: "#e11d48" }, { id: "slate", color: "#475569" },
    { id: "amber", color: "#d97706" }
  ];
  const current = activeTheme || qs<HTMLSelectElement>("#docThemeInput")?.value || "rose";
  wrap.innerHTML = themes.map((t) =>
    `<button type="button" class="doc-swatch-btn${t.id === current ? " active" : ""}" data-theme-swatch="${t.id}" title="${t.id}" style="background:${t.color};color:${t.color};"></button>`
  ).join("");
  qsa<HTMLButtonElement>("[data-theme-swatch]", wrap).forEach((btn) => {
    btn.addEventListener("click", () => {
      const themeId = btn.dataset.themeSwatch || "rose";
      const th = qs<HTMLSelectElement>("#docThemeInput");
      const tpl = qs<HTMLSelectElement>("#docTemplateInput");
      if (th) th.value = themeId;
      if (tpl && !DOC_PINNED_TEMPLATE_STYLES.has(tpl.value)) tpl.value = themeId;
      renderDocThemeSwatches(themeId);
      renderDocumentPreview(collectDocumentDraft());
    });
  });
}

export function applyDataSource(source: string) {
  if (source === "manual") return;
  const draft = collectDocumentDraft();
  if (source === "deal") {
    const dealId = qs<HTMLSelectElement>("#docDealInput")?.value;
    const deal = state.deals.find((d) => d.id === dealId);
    if (!deal) { toast("请先选择关联商机", "error"); return; }
    const customer = state.customers.find((c) => c.id === deal.customerId);
    if (customer) {
      const vals: Record<string, string> = {
        docBuyerInput: customerDocumentName(customer),
        docBuyerAddressInput: customer.billingAddress?.trim() || "",
        docBuyerContactInput: customer.documentContact?.trim() || customer.contact,
        docIncotermInput: customer.defaultIncoterm?.trim() || "DAP",
        docPaymentInput: customer.defaultPaymentTerm?.trim() || "T/T 100% in advance",
        docPortDischargeInput: customer.defaultPortDischarge?.trim() || ""
      };
      Object.entries(vals).forEach(([id, v]) => { const el = qs<HTMLInputElement | HTMLSelectElement>(`#${id}`); if (el) el.value = v; });
    }
    if (deal.currency) { const c = qs<HTMLSelectElement>("#docCurrencyInput"); if (c) c.value = deal.currency; }
    applyMatchedSellerToEditor(customer, deal);
    // 从商机关联的产品填充行项目
    const dealProducts = (state as any).dealProducts?.filter((dp: any) => dp.dealId === deal.id) || [];
    if (dealProducts.length) {
      draft.items = dealProducts.map((dp: any, i: number) => {
        const product = (state as any).products?.find((p: any) => p.id === dp.productId);
        return {
          id: `item_${Date.now()}_${i}`, productId: product?.id || dp.productId || "", product: product?.name || dp.productName || "",
          model: product?.model || dp.model || "", hsCode: product?.hsCode || "",
          quantity: dp.quantity || 1, unit: dp.unit || product?.unit || "PCS",
          unitPrice: dp.unitPrice || product?.unitPrice || 0,
          originCountry: product?.originCountry || "China",
          weightKg: product?.weightKg || 0, packageCount: product?.packageCount || 0
        };
      });
    }
    toast("已从商机填充单据信息");
  } else if (source === "customer") {
    const customerId = qs<HTMLSelectElement>("#docCustomerInput")?.value;
    const customer = state.customers.find((c) => c.id === customerId);
    if (!customer) { toast("请先选择关联客户", "error"); return; }
    applyDocumentCustomerDefaults(customerId || "");
    toast("已从客户填充单据信息");
  } else if (source === "product") {
    openProductPicker();
  }
  renderDocumentPreview(collectDocumentDraft());
  // 重置为手动
  const ds = qs<HTMLSelectElement>("#docDataSourceInput");
  if (ds) ds.value = "manual";
}
