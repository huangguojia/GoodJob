/**
 * 外贸单证 · 导入识别与客户导入导出
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { loadXlsx } from "../xlsx-loader";
import { activateNavView, closeModal, openModal, state, tradeDocumentOcrProvider } from "../../prototype-api";
import { type Customer, type CustomerImportRow, type ImportExportJob, type TradeDocument, type TradeDocumentImportAnalysis, type TradeDocumentImportDraft, type TradeDocumentItem, type TradeDocumentRecognitionTemplate } from "../models";
import { refreshDashboardOnly } from "../dashboard";
import { normalizeWhatsAppPhone, renderCustomers } from "../customers";
import { rowValue } from "../exams";
import { badge, cookieValue, escapeHtml, qs, qsa } from "../shared";
import { api, setButtonPending, toast } from "../ui";
import { customerDocumentName } from "../leads";
import { renderTopbarStats } from "../navigation";
import { documentTypeLabel, formatDocumentMoney, renderJobs, renderTradeDocuments } from "./editor";

export async function downloadAdvancedExcel(tradeDocument: TradeDocument, templateId: string, button: HTMLButtonElement) {
  if (!templateId) return;
  setButtonPending(button, true, "导出 Excel", "生成中");
  try {
    const response = await fetch(`/api/trade-documents/${encodeURIComponent(tradeDocument.id)}/export-xlsx`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...(cookieValue("gj_csrf") ? { "x-csrf-token": cookieValue("gj_csrf") } : {}) },
      body: JSON.stringify({ templateId })
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({ message: "Excel 导出失败" }));
      throw new Error(body.message || "Excel 导出失败");
    }
    const blob = await response.blob();
    const disposition = response.headers.get("content-disposition") || "";
    const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const fileName = encoded ? decodeURIComponent(encoded) : `${tradeDocument.number}.xlsx`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
    closeModal();
    toast("高级 Excel 已下载", "success");
  } catch (error) {
    setButtonPending(button, false, "导出 Excel", "生成中");
    toast(error instanceof Error ? error.message : "高级 Excel 导出失败", "error");
  }
}

const tradeDocumentImportFieldLabels: Record<string, string> = {
  type: "单据类型", title: "单据标题", number: "单据编号", issueDate: "签发日期", buyer: "买方公司", buyerAddress: "买方地址", buyerContact: "买方联系人", seller: "卖方公司", sellerAddress: "卖方地址", currency: "币种", incoterm: "贸易条款", paymentTerm: "付款条款", shippingMethod: "运输方式", portLoading: "装运港", portDischarge: "目的港", validityDate: "有效期", bankInfo: "银行信息", notes: "备注"
};

function tradeDocumentImportPercent(value: number) {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

function importDocumentFieldValue(id: string) {
  return qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`)?.value || "";
}

function importDocumentDraftFromReview(analysis: TradeDocumentImportAnalysis): TradeDocumentImportDraft {
  const draft = structuredClone(analysis.extractedDocument);
  draft.customerId = importDocumentFieldValue("tradeImportCustomer");
  draft.dealId = importDocumentFieldValue("tradeImportDeal");
  const mapping: Array<[keyof TradeDocumentImportDraft, string]> = [
    ["type", "tradeImportType"], ["title", "tradeImportTitle"], ["number", "tradeImportNumber"], ["issueDate", "tradeImportIssueDate"], ["buyer", "tradeImportBuyer"], ["buyerAddress", "tradeImportBuyerAddress"], ["buyerContact", "tradeImportBuyerContact"], ["seller", "tradeImportSeller"], ["sellerAddress", "tradeImportSellerAddress"], ["currency", "tradeImportCurrency"], ["incoterm", "tradeImportIncoterm"], ["paymentTerm", "tradeImportPayment"], ["shippingMethod", "tradeImportShipping"], ["portLoading", "tradeImportPortLoading"], ["portDischarge", "tradeImportPortDischarge"], ["validityDate", "tradeImportValidity"], ["bankInfo", "tradeImportBank"], ["notes", "tradeImportNotes"]
  ];
  mapping.forEach(([field, id]) => { (draft as unknown as Record<string, unknown>)[field] = importDocumentFieldValue(id); });
  draft.items = qsa<HTMLElement>("[data-trade-import-item]").map((row) => ({
    id: row.dataset.tradeImportItem || `import_item_${Date.now()}`,
    imageUrl: row.dataset.importImageUrl || "",
    product: qs<HTMLInputElement>("[data-import-field='product']", row)?.value.trim() || "",
    model: qs<HTMLInputElement>("[data-import-field='model']", row)?.value.trim() || "",
    material: qs<HTMLInputElement>("[data-import-field='material']", row)?.value.trim() || "",
    finish: qs<HTMLInputElement>("[data-import-field='finish']", row)?.value.trim() || "",
    hsCode: qs<HTMLInputElement>("[data-import-field='hsCode']", row)?.value.trim() || "",
    quantity: Number(qs<HTMLInputElement>("[data-import-field='quantity']", row)?.value || 0) || 0,
    unit: qs<HTMLInputElement>("[data-import-field='unit']", row)?.value.trim() || "PCS",
    unitPrice: Number(qs<HTMLInputElement>("[data-import-field='unitPrice']", row)?.value || 0) || 0,
    originCountry: qs<HTMLInputElement>("[data-import-field='originCountry']", row)?.value.trim() || "",
    weightKg: Number(qs<HTMLInputElement>("[data-import-field='weightKg']", row)?.value || 0) || 0,
    packageCount: Math.round(Number(qs<HTMLInputElement>("[data-import-field='packageCount']", row)?.value || 0) || 0)
  }));
  return draft;
}

function renderTradeDocumentImportItem(item: TradeDocumentItem, index: number) {
  const imageUrl = item.imageUrl || "";
  return `<div class="trade-document-import-item" data-trade-import-item="${escapeHtml(item.id || `import_item_${index + 1}`)}" data-import-image-url="${escapeHtml(imageUrl)}">
    <div class="trade-document-import-item-image">${imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(item.product || `商品 ${index + 1}`)}">` : `<span>无图片</span>`}</div>
    <label data-import-size="product"><span>品名</span><input data-import-field="product" value="${escapeHtml(item.product)}" placeholder="必须填写"></label>
    <label><span>型号</span><input data-import-field="model" value="${escapeHtml(item.model)}"></label>
    <label><span>材质 Material</span><input data-import-field="material" value="${escapeHtml(item.material || "")}"></label>
    <label><span>后处理 Finish</span><input data-import-field="finish" value="${escapeHtml(item.finish || "")}"></label>
    <label><span>HS Code</span><input data-import-field="hsCode" value="${escapeHtml(item.hsCode)}"></label>
    <label data-import-size="small"><span>数量</span><input type="number" min="0" step="any" data-import-field="quantity" value="${String(item.quantity || 0)}"></label>
    <label data-import-size="small"><span>单位</span><input data-import-field="unit" value="${escapeHtml(item.unit || "PCS")}"></label>
    <label><span>单价</span><input type="number" min="0" step="any" data-import-field="unitPrice" value="${String(item.unitPrice || 0)}"></label>
    <label data-import-size="origin"><span>原产地</span><input data-import-field="originCountry" value="${escapeHtml(item.originCountry)}"></label>
    <label><span>重量 kg</span><input type="number" min="0" step="any" data-import-field="weightKg" value="${String(item.weightKg || 0)}"></label>
    <label><span>箱数</span><input type="number" min="0" step="1" data-import-field="packageCount" value="${String(item.packageCount || 0)}"></label>
    <button type="button" data-trade-import-remove title="删除明细">×</button>
  </div>`;
}

async function renderTradeDocumentRecognitionTemplateLibrary() {
  const target = qs<HTMLElement>("#tradeRecognitionTemplateLibrary");
  if (!target) return;
  target.hidden = false;
  target.innerHTML = `<span class="trade-recognition-template-loading">正在读取本团队模板...</span>`;
  try {
    const result = await api<{ templates: TradeDocumentRecognitionTemplate[] }>("/api/trade-document-recognition-templates?includeArchived=true");
    const active = result.templates.filter((item) => item.status === "active");
    const archived = result.templates.filter((item) => item.status === "archived");
    const row = (item: TradeDocumentRecognitionTemplate) => `<div class="trade-recognition-template-row">
      <div><b>${escapeHtml(item.name)} <small>V${item.version}</small></b><span>${documentTypeLabel(item.documentType)} · ${item.sourceKind === "ocr" ? "图片 OCR" : "文件导入"} · ${item.status === "active" ? "当前启用" : "历史归档"}</span></div>
      <button class="btn" type="button" data-recognition-template-action="${item.status === "active" ? "archive" : "restore"}" data-recognition-template-id="${escapeHtml(item.id)}">${item.status === "active" ? "归档" : "恢复为新版本"}</button>
    </div>`;
    target.innerHTML = `<div class="trade-recognition-template-library-head"><div><b>识别模板库</b><span>识别时只读取启用版本，归档版本仅供审计和恢复。</span></div><button type="button" title="收起模板库" data-close-recognition-library>×</button></div>
      <div class="trade-recognition-template-group"><h4>启用中 <span>${active.length}</span></h4>${active.length ? active.map(row).join("") : "<p>暂无启用模板，当前识别继续使用通用规则。</p>"}</div>
      <details class="trade-recognition-template-group"><summary>历史归档 <span>${archived.length}</span></summary>${archived.length ? archived.map(row).join("") : "<p>暂无归档版本。</p>"}</details>`;
    qs<HTMLButtonElement>("[data-close-recognition-library]", target)?.addEventListener("click", () => { target.hidden = true; });
    qsa<HTMLButtonElement>("[data-recognition-template-action]", target).forEach((button) => button.addEventListener("click", async () => {
      const action = button.dataset.recognitionTemplateAction || "archive";
      setButtonPending(button, true, action === "archive" ? "归档" : "恢复为新版本", "处理中");
      try {
        await api(`/api/trade-document-recognition-templates/${encodeURIComponent(button.dataset.recognitionTemplateId || "")}/${action}`, { method: "POST" });
        toast(action === "archive" ? "模板已归档，后续识别不再匹配该版本" : "已恢复为新的启用版本", "success");
        await renderTradeDocumentRecognitionTemplateLibrary();
      } catch (error) {
        toast(error instanceof Error ? error.message : "模板操作失败", "error");
        setButtonPending(button, false, action === "archive" ? "归档" : "恢复为新版本", "处理中");
      }
    }));
  } catch (error) {
    target.innerHTML = `<span class="trade-recognition-template-loading is-error">${escapeHtml(error instanceof Error ? error.message : "模板库读取失败")}</span>`;
  }
}

function renderTradeDocumentImportReview(analysis: TradeDocumentImportAnalysis) {
  const draft = analysis.extractedDocument;
  const evidence = analysis.fieldEvidence || [];
  const warningHtml = analysis.warnings.length
    ? analysis.warnings.map((warning) => `<div class="trade-document-import-warning">${escapeHtml(warning)}</div>`).join("")
    : `<div class="trade-document-import-warning" style="border-color:#3b8c75;color:#28634f;background:#effaf5;">暂未发现结构性问题，确认前仍请核对原文件。</div>`;
  const field = (id: string, label: string, value: string, type = "text", cls = "") => `<label class="${cls}"><span>${label}</span><input id="${id}" type="${type}" value="${escapeHtml(value || "")}"></label>`;
  const textarea = (id: string, label: string, value: string, cls = "") => `<label class="${cls}"><span>${label}</span><textarea id="${id}">${escapeHtml(value || "")}</textarea></label>`;
  const evidenceHtml = evidence.length
    ? evidence.map((item) => `<div><span>${escapeHtml(tradeDocumentImportFieldLabels[item.field] || item.field)}</span><span>${escapeHtml(item.value)}</span><span>${tradeDocumentImportPercent(item.confidence)}</span></div>`).join("")
    : `<p>没有逐字段证据，建议按原文件逐项核对。</p>`;
  const typeOptions = ["PI", "CI", "PO", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "CUSTOMS"].map((type) => `<option value="${type}" ${draft.type === type ? "selected" : ""}>${type} · ${documentTypeLabel(type)}</option>`).join("");
  const customerOptions = `<option value="">暂不关联客户</option>${state.customers.map((customer) => `<option value="${escapeHtml(customer.id)}" ${customer.id === draft.customerId ? "selected" : ""}>${escapeHtml(customerDocumentName(customer))}</option>`).join("")}`;
  const availableDeals = state.deals.filter((deal) => !draft.customerId || deal.customerId === draft.customerId);
  const dealOptions = `<option value="">暂不关联商机</option>${availableDeals.map((deal) => `<option value="${escapeHtml(deal.id)}" ${deal.id === draft.dealId ? "selected" : ""}>${escapeHtml(deal.title)} · ${escapeHtml(deal.stage)}</option>`).join("")}`;
  const recognitionLabel = analysis.recognitionTemplate ? `${analysis.recognitionTemplate.name} V${analysis.recognitionTemplate.version}` : "通用识别";
  const suggestedTemplateName = `${draft.seller || draft.buyer || analysis.sourceFileName.replace(/\.[^.]+$/u, "")} ${documentTypeLabel(draft.type)}`.trim().slice(0, 120);
  openModal("导入分析 · 审核后生成单据", `<div class="trade-document-import-shell">
    <div class="trade-document-import-summary"><div><b>${escapeHtml(analysis.sourceFileName)}</b><span>识别类型：${escapeHtml(draft.type)} · ${documentTypeLabel(draft.type)} · ${(analysis.sourceSize / 1024).toFixed(1)} KB</span></div><div class="trade-document-import-score"><span>识别可信度 ${tradeDocumentImportPercent(analysis.confidence)}</span><i style="--score:${tradeDocumentImportPercent(analysis.confidence)}"></i></div><span class="doc-status-badge">${analysis.status === "confirmed" ? "已生成" : "待审核"}</span></div>
    <div class="trade-document-import-layout">
      <aside class="trade-document-import-source"><div><h3>原文件与风险</h3><p>左侧只展示本团队受控存储的原文摘要；右侧修改的是待生成草稿。</p></div><div class="trade-document-import-warnings">${warningHtml}</div><div class="trade-document-import-evidence"><h3 style="margin-bottom:6px;">识别证据</h3>${evidenceHtml}<details style="margin-top:10px;"><summary style="cursor:pointer;color:var(--muted);font-size:10px;">查看原文摘要</summary><pre style="max-height:180px;overflow:auto;white-space:pre-wrap;color:var(--muted);font:10px/1.5 ui-monospace,monospace;">${escapeHtml(analysis.sourcePreview.join("\n"))}</pre></details></div></aside>
      <section class="trade-document-import-review"><div class="trade-document-import-review-head"><div><h3>确认导入内容</h3><p style="margin:4px 0 0;color:var(--muted);font-size:10px;">修改后确认，将创建一份草稿单据；不会自动审批或覆盖原单据。</p></div><button class="btn" id="tradeImportOpenSourceButton" type="button">打开原文件</button></div>
        <div class="trade-recognition-template-bar"><div><span>本次规则</span><b id="tradeRecognitionTemplateState">${escapeHtml(recognitionLabel)}</b><small>${analysis.recognitionTemplate ? `匹配度 ${tradeDocumentImportPercent(analysis.recognitionTemplate.matchScore)}，历史单据不会重新识别` : "未命中模板，继续使用现有通用识别"}</small></div><label><span>模板名称</span><input id="tradeRecognitionTemplateName" value="${escapeHtml(analysis.recognitionTemplate?.name || suggestedTemplateName)}" maxlength="120"></label><button class="btn" type="button" id="tradeRecognitionTemplateSave">${analysis.recognitionTemplate ? "更新模板" : "保存为模板"}</button><button class="btn" type="button" id="tradeRecognitionTemplateLibraryButton">模板库</button></div>
        <div class="trade-recognition-template-library" id="tradeRecognitionTemplateLibrary" hidden></div>
        <div class="trade-document-import-form"><label class="wide"><span>关联客户</span><select id="tradeImportCustomer">${customerOptions}</select></label><label class="wide"><span>关联商机</span><select id="tradeImportDeal">${dealOptions}</select></label><label><span>单据类型</span><select id="tradeImportType">${typeOptions}</select></label>${field("tradeImportTitle", "单据标题", draft.title, "text", "wide")}${field("tradeImportNumber", "单据编号", draft.number)}${field("tradeImportIssueDate", "签发日期", draft.issueDate, "date")}${field("tradeImportBuyer", "买方公司", draft.buyer)}${field("tradeImportBuyerContact", "买方联系人", draft.buyerContact)}${field("tradeImportSeller", "卖方公司", draft.seller)}${field("tradeImportCurrency", "币种", draft.currency)}${field("tradeImportIncoterm", "贸易条款", draft.incoterm)}${field("tradeImportShipping", "运输方式", draft.shippingMethod)}${field("tradeImportPortLoading", "装运港", draft.portLoading)}${field("tradeImportPortDischarge", "目的港", draft.portDischarge)}${field("tradeImportValidity", "有效期", draft.validityDate, "date")}${textarea("tradeImportBuyerAddress", "买方地址", draft.buyerAddress, "wide")}${textarea("tradeImportSellerAddress", "卖方地址", draft.sellerAddress, "wide")}${textarea("tradeImportPayment", "付款条款", draft.paymentTerm, "wide")}${textarea("tradeImportBank", "银行信息", draft.bankInfo, "wide")}${textarea("tradeImportNotes", "备注", draft.notes, "full")}</div>
        <div class="trade-document-import-items-head"><h3>商品明细</h3><button class="btn" type="button" id="tradeImportAddItem">增加明细</button></div><div class="trade-document-import-items" id="tradeImportItems">${draft.items.map(renderTradeDocumentImportItem).join("")}</div><div class="trade-document-import-total"><span>明细计算合计</span><b id="tradeImportTotal">${formatDocumentMoney(draft.items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0), draft.currency)}</b>${analysis.declaredTotal === undefined ? "" : `<span>原单合计 ${formatDocumentMoney(analysis.declaredTotal, draft.currency)}</span>`}</div>
      </section>
    </div>
  </div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="tradeImportConfirmButton">确认并生成草稿单据</button>`, { closeOnBackdrop: false });
  qs<HTMLElement>("#appModal .modal")?.classList.add("trade-document-import-modal");
  qs<HTMLSelectElement>("#tradeImportCustomer")?.addEventListener("change", (event) => {
    const customerId = (event.currentTarget as HTMLSelectElement).value;
    const dealSelect = qs<HTMLSelectElement>("#tradeImportDeal");
    if (dealSelect) dealSelect.innerHTML = `<option value="">暂不关联商机</option>${state.deals.filter((deal) => !customerId || deal.customerId === customerId).map((deal) => `<option value="${escapeHtml(deal.id)}">${escapeHtml(deal.title)} · ${escapeHtml(deal.stage)}</option>`).join("")}`;
  });
  const total = () => {
    const items = qsa<HTMLElement>("[data-trade-import-item]");
    const amount = items.reduce((sum, row) => sum + (Number(qs<HTMLInputElement>("[data-import-field='quantity']", row)?.value || 0) || 0) * (Number(qs<HTMLInputElement>("[data-import-field='unitPrice']", row)?.value || 0) || 0), 0);
    const target = qs<HTMLElement>("#tradeImportTotal");
    if (target) target.textContent = formatDocumentMoney(amount, importDocumentFieldValue("tradeImportCurrency") || "USD");
  };
  qsa<HTMLInputElement>("#tradeImportItems input").forEach((input) => input.addEventListener("input", total));
  qsa<HTMLButtonElement>("[data-trade-import-remove]").forEach((button) => button.addEventListener("click", () => { button.closest<HTMLElement>("[data-trade-import-item]")?.remove(); total(); }));
  qs<HTMLButtonElement>("#tradeImportAddItem")?.addEventListener("click", () => {
    const box = qs<HTMLElement>("#tradeImportItems");
    if (!box) return;
    box.insertAdjacentHTML("beforeend", renderTradeDocumentImportItem({ id: `import_item_${Date.now()}`, product: "", model: "", hsCode: "", quantity: 1, unit: "PCS", unitPrice: 0, originCountry: "", weightKg: 0, packageCount: 0 }, box.children.length));
    const row = box.lastElementChild;
    qsa<HTMLInputElement>("input", row as HTMLElement).forEach((input) => input.addEventListener("input", total));
    qs<HTMLButtonElement>("[data-trade-import-remove]", row as HTMLElement)?.addEventListener("click", (event) => { (event.currentTarget as HTMLButtonElement).closest<HTMLElement>("[data-trade-import-item]")?.remove(); total(); });
  });
  qs<HTMLButtonElement>("#tradeImportOpenSourceButton")?.addEventListener("click", () => window.open(`/api/trade-document-imports/${encodeURIComponent(analysis.id)}/source`, "_blank", "noopener,noreferrer"));
  qs<HTMLButtonElement>("#tradeRecognitionTemplateLibraryButton")?.addEventListener("click", () => { void renderTradeDocumentRecognitionTemplateLibrary(); });
  qs<HTMLButtonElement>("#tradeRecognitionTemplateSave")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const name = qs<HTMLInputElement>("#tradeRecognitionTemplateName")?.value.trim() || "";
    if (!name) { toast("请填写模板名称", "error"); qs<HTMLInputElement>("#tradeRecognitionTemplateName")?.focus(); return; }
    setButtonPending(button, true, analysis.recognitionTemplate ? "更新模板" : "保存为模板", "保存中");
    try {
      const result = await api<{ template: TradeDocumentRecognitionTemplate }>(`/api/trade-document-imports/${encodeURIComponent(analysis.id)}/recognition-template`, {
        method: "POST",
        body: JSON.stringify({ name, familyId: analysis.recognitionTemplate?.familyId, document: importDocumentDraftFromReview(analysis) })
      });
      analysis.recognitionTemplate = { templateId: result.template.id, familyId: result.template.familyId, name: result.template.name, version: result.template.version, matchScore: 1, matchedAt: new Date().toISOString() };
      const stateLabel = qs<HTMLElement>("#tradeRecognitionTemplateState");
      if (stateLabel) stateLabel.textContent = `${result.template.name} V${result.template.version}`;
      button.textContent = "更新模板";
      button.disabled = false;
      toast(`识别模板已保存为 V${result.template.version}，旧版本已自动归档`, "success");
      if (!qs<HTMLElement>("#tradeRecognitionTemplateLibrary")?.hidden) await renderTradeDocumentRecognitionTemplateLibrary();
    } catch (error) {
      toast(error instanceof Error ? error.message : "识别模板保存失败", "error");
      setButtonPending(button, false, analysis.recognitionTemplate ? "更新模板" : "保存为模板", "保存中");
    }
  });
  qs<HTMLButtonElement>("#tradeImportConfirmButton")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const next = importDocumentDraftFromReview(analysis);
    const requiredFields: Array<[string, string, string]> = [
      ["tradeImportTitle", "单据标题", next.title], ["tradeImportNumber", "单据编号", next.number], ["tradeImportIssueDate", "签发日期", next.issueDate],
      ["tradeImportSeller", "卖方公司", next.seller]
    ];
    qsa<HTMLElement>("#tradeImportTitle, #tradeImportNumber, #tradeImportIssueDate, #tradeImportSeller, [data-import-field='product']").forEach((field) => field.style.borderColor = "");
    const missing = requiredFields.find(([, , value]) => !value.trim());
    if (missing) {
      const field = qs<HTMLInputElement>(`#${missing[0]}`);
      if (field) { field.style.borderColor = "#c94b4b"; field.focus(); }
      toast(`${missing[1]}不能为空`, "error");
      return;
    }
    if (!next.items.length) { toast("请至少保留一条商品明细", "error"); return; }
    const invalidItemIndex = next.items.findIndex((item) => !item.product.trim());
    if (invalidItemIndex >= 0) {
      const field = qsa<HTMLInputElement>("[data-import-field='product']")[invalidItemIndex];
      if (field) { field.style.borderColor = "#c94b4b"; field.focus(); }
      toast(`第 ${invalidItemIndex + 1} 条商品名称不能为空`, "error");
      return;
    }
    setButtonPending(button, true, "确认并生成草稿单据", "生成中");
    try {
      const result = await api<{ analysis: TradeDocumentImportAnalysis; document: TradeDocument }>(`/api/trade-document-imports/${encodeURIComponent(analysis.id)}/confirm`, { method: "POST", body: JSON.stringify({ document: next }) });
      closeModal();
      state.tradeDocuments = [result.document, ...state.tradeDocuments].slice(0, 9);
      state.selectedDocumentId = result.document.id;
      renderTradeDocuments(state.tradeDocuments);
      toast("已生成草稿单据，可继续预览、打印或生成其它单据", "success");
    } catch (error) { toast(error instanceof Error ? error.message : "导入确认失败", "error"); setButtonPending(button, false, "确认并生成草稿单据", "生成中"); }
  });
}

export function openTradeDocumentImport() {
  openModal("导入单据并分析", `<div class="trade-document-import-upload"><div style="padding:22px;border:1px dashed #b8d2cc;border-radius:8px;background:#f7fbfa;text-align:center;"><h3 style="margin:0;color:var(--ink);font-size:16px;">选择一份已有单据</h3><p style="margin:7px 0 14px;color:var(--muted);font-size:11px;line-height:1.6;">支持 XLSX、XLS、CSV 和可提取文本的 PDF，单文件不超过 8 MB。扫描图片 PDF 会明确提示，不会猜测内容。</p><input id="tradeDocumentImportFile" type="file" accept=".xlsx,.xls,.csv,.pdf,application/pdf,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><div id="tradeDocumentImportFileMeta" style="margin-top:10px;color:var(--muted);font-size:10px;"></div></div><div style="display:grid;gap:7px;margin-top:12px;"><b style="font-size:12px;color:var(--ink);">闭环</b><span style="font-size:10px;color:var(--muted);">上传分析 → 人工校正 → 生成单据草稿 → 现有预览 / 打印 / 转单</span></div><div id="tradeDocumentRecentImports" style="display:grid;gap:6px;margin-top:10px;"><span style="color:var(--muted);font-size:10px;">正在读取最近分析...</span></div></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="tradeDocumentAnalyzeButton" disabled>开始分析</button>`);
  const input = qs<HTMLInputElement>("#tradeDocumentImportFile");
  const button = qs<HTMLButtonElement>("#tradeDocumentAnalyzeButton");
  const meta = qs<HTMLElement>("#tradeDocumentImportFileMeta");
  input?.addEventListener("change", () => { const file = input.files?.[0]; if (!file) return; if (file.size > 8 * 1024 * 1024) { toast("单据文件不能超过 8 MB", "error"); input.value = ""; return; } if (meta) meta.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB`; if (button) button.disabled = false; });
  button?.addEventListener("click", async () => {
    const file = input?.files?.[0];
    if (!file) return;
    setButtonPending(button, true, "开始分析", "解析中");
    try {
      const response = await fetch("/api/trade-document-imports/analyze", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name), "x-file-type": file.type || "application/octet-stream", ...(cookieValue("gj_csrf") ? { "x-csrf-token": cookieValue("gj_csrf") } : {}) }, body: await file.arrayBuffer() });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message || "单据分析失败");
      closeModal();
      renderTradeDocumentImportReview(body.analysis);
    } catch (error) { toast(error instanceof Error ? error.message : "单据分析失败", "error"); setButtonPending(button, false, "开始分析", "解析中"); }
  });
  void api<{ analyses: TradeDocumentImportAnalysis[] }>("/api/trade-document-imports").then(({ analyses }) => {
    const box = qs<HTMLElement>("#tradeDocumentRecentImports");
    if (!box) return;
    box.innerHTML = analyses.length ? `<b style="font-size:11px;color:var(--ink);">最近分析</b>${analyses.slice(0, 5).map((item) => `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;"><button class="btn" type="button" data-reopen-trade-import="${escapeHtml(item.id)}" style="display:flex;justify-content:space-between;min-width:0;"><span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(item.sourceFileName)}</span><small>${item.status === "confirmed" ? "已生成" : "待审核"}</small></button>${item.status === "needs_review" ? `<button class="btn" type="button" data-delete-trade-import="${escapeHtml(item.id)}" title="删除待审核分析">删除</button>` : ""}</div>`).join("")}` : `<span style="color:var(--muted);font-size:10px;">暂无分析记录</span>`;
    qsa<HTMLButtonElement>("[data-reopen-trade-import]", box).forEach((recentButton) => recentButton.addEventListener("click", async () => {
      try {
        const result = await api<{ analysis: TradeDocumentImportAnalysis }>(`/api/trade-document-imports/${encodeURIComponent(recentButton.dataset.reopenTradeImport || "")}`);
        closeModal();
        renderTradeDocumentImportReview(result.analysis);
      } catch (error) { toast(error instanceof Error ? error.message : "分析记录读取失败", "error"); }
    }));
    qsa<HTMLButtonElement>("[data-delete-trade-import]", box).forEach((deleteButton) => deleteButton.addEventListener("click", async () => {
      try {
        await api(`/api/trade-document-imports/${encodeURIComponent(deleteButton.dataset.deleteTradeImport || "")}`, { method: "DELETE" });
        deleteButton.closest("div")?.remove();
        toast("待审核分析已删除", "success");
      } catch (error) { toast(error instanceof Error ? error.message : "分析删除失败", "error"); }
    }));
  }).catch(() => { const box = qs<HTMLElement>("#tradeDocumentRecentImports"); if (box) box.innerHTML = `<span style="color:var(--muted);font-size:10px;">最近分析暂时无法读取</span>`; });
}

async function tradeDocumentOcrDataUrl(file: File) {
  const supported = ["image/png", "image/jpeg", "image/webp"];
  if (!supported.includes(file.type)) throw new Error("请选择 PNG、JPG/JPEG 或 WEBP 图片");
  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
  if (raw.length <= 2_700_000) return { dataUrl: raw, mime: file.type };
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("图片无法解码，请换用常见格式的原图"));
    element.src = raw;
  });
  const maxSide = 2_200;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  canvas.height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前浏览器无法处理图片，请更换浏览器后重试");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const compressed = canvas.toDataURL("image/jpeg", 0.82);
  if (compressed.length > 2_900_000) throw new Error("图片压缩后仍过大，请裁剪到单据主体后重试");
  return { dataUrl: compressed, mime: "image/jpeg" };
}

export function openTradeDocumentOcr() {
  const providerHint = tradeDocumentOcrProvider.enabled
    ? (tradeDocumentOcrProvider.provider === "baidu" ? "已配置百度 OCR 优先识别，结构不足时自动由 AI 复核" : "已配置硅基流动视觉模型优先识别")
    : "当前使用已启用的 AI 视觉模型";
  openModal("OCR识别单据", `<div class="trade-document-ocr-upload"><div style="padding:24px 20px;border:1px dashed #b8d2cc;border-radius:10px;background:#f7fbfa;text-align:center;"><div style="display:grid;place-items:center;width:44px;height:44px;margin:0 auto 10px;border-radius:12px;color:#0f766e;background:#e4f5ef;font-size:20px;">◎</div><h3 style="margin:0;color:var(--ink);font-size:16px;">上传单据照片</h3><p style="margin:8px auto 15px;max-width:440px;color:var(--muted);font-size:11px;line-height:1.7;">适用于清晰、正向的 PI、报价单、商业发票、装箱单等图片。识别结果只生成待审核草稿，不会直接覆盖或提交正式单据。</p><input id="tradeDocumentOcrFile" type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"><div id="tradeDocumentOcrMeta" style="min-height:18px;margin-top:10px;color:var(--muted);font-size:10px;"></div></div><div style="display:grid;gap:7px;margin-top:14px;padding:11px 12px;border:1px solid #e2ece9;border-radius:8px;background:#fbfdfc;"><b style="font-size:11px;color:var(--ink);">识别链路</b><span style="font-size:10px;color:var(--muted);line-height:1.6;">图片质量检查 → OCR/视觉识别 → 字段置信度与风险提示 → 人工审核 → 生成单据草稿</span><span style="font-size:10px;color:#8b641f;line-height:1.6;">${providerHint}；图片中的模糊、遮挡、反光和手写内容可能需要人工修正。</span></div><button class="btn" type="button" id="tradeDocumentOcrConfigButton" style="margin-top:12px;">配置 OCR 来源</button></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="tradeDocumentOcrStartButton" disabled>开始识别</button>`, { closeOnBackdrop: false });
  const input = qs<HTMLInputElement>("#tradeDocumentOcrFile");
  const start = qs<HTMLButtonElement>("#tradeDocumentOcrStartButton");
  const meta = qs<HTMLElement>("#tradeDocumentOcrMeta");
  input?.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    if (!/^image\/(?:png|jpeg|webp)$/u.test(file.type)) { toast("请选择 PNG、JPG/JPEG 或 WEBP 图片", "error"); input.value = ""; return; }
    if (meta) meta.textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB（过大图片会在浏览器内压缩）`;
    if (start) start.disabled = false;
  });
  qs<HTMLButtonElement>("#tradeDocumentOcrConfigButton")?.addEventListener("click", () => { closeModal(); activateNavView("ai-config"); });
  start?.addEventListener("click", async () => {
    const file = input?.files?.[0];
    if (!file) return;
    setButtonPending(start, true, "开始识别", "正在识别");
    if (meta) meta.textContent = "正在检查图片并提交视觉模型，请保持页面打开…";
    try {
      const prepared = await tradeDocumentOcrDataUrl(file);
      const result = await api<{ analysis: TradeDocumentImportAnalysis; duplicate: boolean }>("/api/trade-document-imports/analyze-ocr", { method: "POST", body: JSON.stringify({ image: prepared.dataUrl, mime: prepared.mime, fileName: file.name }) });
      closeModal();
      renderTradeDocumentImportReview(result.analysis);
    } catch (error) {
      toast(error instanceof Error ? error.message : "单据图片识别失败", "error");
      if (meta) meta.textContent = "识别未完成，请根据提示调整图片或 AI 配置后重试。";
      setButtonPending(start, false, "开始识别", "正在识别");
    }
  });
}

function parseNumberCell(value: unknown, fallback = 0) {
  const text = String(value ?? "").replace(/[,$￥¥\s]/g, "");
  const number = Number(text);
  return Number.isFinite(number) ? number : fallback;
}

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;

const ALLOWED_IMPORT_EXTENSIONS = new Set(["xlsx", "xls", "csv"]);

export function assertImportFile(file: File) {
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  if (!ALLOWED_IMPORT_EXTENSIONS.has(extension)) {
    throw new Error("仅支持 XLSX、XLS 或 CSV 文件");
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error("导入文件不能超过 5 MB");
  }
}

async function parseCustomerImportFile(file: File): Promise<CustomerImportRow[]> {
  const XLSX = await loadXlsx();
  assertImportFile(file);
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array", dense: true, sheetRows: 2002 });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" });
  if (rows.length > 2000) throw new Error("客户导入单次最多支持 2000 行");
  return rows.map((row, index) => {
    const customerId = String(rowValue(row, ["客户ID", "客户 ID", "customerId", "Customer ID", "id", "ID"]) || "").trim();
    const company = String(rowValue(row, ["公司简称", "公司名", "客户", "客户名称", "公司", "客户公司", "company", "Company"])).trim();
    const whatsappInput = String(rowValue(row, ["WhatsApp", "Whatsapp", "whatsapp", "WA号码", "WhatsApp号码"]) || "").trim();
    const whatsapp = whatsappInput ? normalizeWhatsAppPhone(whatsappInput) : "";
    if (whatsappInput && !whatsapp) throw new Error(`第 ${index + 2} 行 WhatsApp 号码无效，请填写含国家码的号码`);
    const lifecycleText = String(rowValue(row, ["成交状态", "客户状态", "状态", "Lifecycle Status", "lifecycleStatus"]) || "").trim().toLowerCase();
    const lifecycleStatus = ["已成交", "成交", "won", "closed won", "yes", "是"].includes(lifecycleText)
      ? "won" as const
      : ["未成交", "open", "active", "no", "否"].includes(lifecycleText)
        ? "open" as const
        : undefined;
    if (lifecycleText && !lifecycleStatus) throw new Error(`第 ${index + 2} 行成交状态无效，请填写“已成交”或“未成交”`);
    return {
      customerId,
      company,
      companyFullName: String(rowValue(row, ["公司全名", "公司全称", "正式公司名", "法定公司名", "单据公司全名", "Company Full Name", "companyFullName", "legalName"]) || "").trim(),
      country: String(rowValue(row, ["国家", "市场", "country", "Country"]) || "未知").trim(),
      contact: String(rowValue(row, ["联系人", "联系人姓名", "contact", "Contact"]) || "待维护").trim(),
      whatsapp,
      stage: String(rowValue(row, ["阶段", "客户阶段", "stage", "Stage"]) || "询盘").trim(),
      amount: parseNumberCell(rowValue(row, ["预计金额", "金额", "商机金额", "amount", "Amount"])),
      health: Math.max(0, Math.min(100, Math.round(parseNumberCell(rowValue(row, ["健康度", "评分", "health", "Health"]), 70)))),
      source: String(rowValue(row, ["客户来源", "来源", "获客渠道", "来源渠道", "Customer Source", "source", "Source"]) || "批量导入").trim(),
      lifecycleStatus,
      nextReminder: String(rowValue(row, ["下一提醒", "提醒", "下次跟进", "nextReminder", "Next Reminder"]) || "待跟进").trim(),
      phone: String(rowValue(row, ["电话", "手机号", "联系电话", "Phone", "Tel", "phone", "Telephone"]) || "").trim(),
      email: String(rowValue(row, ["邮箱", "电子邮件", "Email", "email", "E-mail"]) || "").trim(),
      contactRemark: String(rowValue(row, ["联系方式备注", "联系方式说明", "其它渠道", "其他渠道", "Contact Remark", "contactRemark", "contact_note"]) || "").trim(),
      website: String(rowValue(row, ["官网", "网站", "Website", "website", "URL", "主页"]) || "").trim(),
      wecomBound: false
    };
  }).filter((row) => row.company);
}

export async function importCustomersFromFile(button?: HTMLButtonElement) {
  const input = qs<HTMLInputElement>("#customerImportInput");
  const file = input?.files?.[0];
  if (!file) {
    toast("请先选择 Excel 或 CSV 客户文件", "error");
    return;
  }
  try {
    if (button) {
      button.disabled = true;
      button.textContent = "导入中";
    }
    const rows = await parseCustomerImportFile(file);
    if (!rows.length) {
      toast("未识别到有效客户，请检查公司名表头", "error");
      return;
    }
    const result = await api<{ result: { created: number; updated: number; skipped: number; total: number }; job: ImportExportJob; customers: Customer[] }>("/api/import-export/customers/import", {
      method: "POST",
      body: JSON.stringify({ fileName: file.name, rows })
    });
    state.customers = result.customers;
    state.jobs.unshift(result.job);
    state.selectedCustomerId = result.customers[0]?.id || state.selectedCustomerId;
    renderCustomers(state.customers);
    renderJobs(state.jobs);
    renderTopbarStats();
    void refreshDashboardOnly();
    toast(`导入完成：新增 ${result.result.created}，更新 ${result.result.updated}，共 ${result.result.total} 行`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "客户导入失败", "error");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "导入客户";
    }
  }
}

export async function exportCustomers() {
  const XLSX = await loadXlsx();
  try {
    const result = await api<{ customers: Customer[]; job: ImportExportJob }>("/api/import-export/customers/export", { method: "POST" });
    const rows = result.customers.map((customer) => ({
      客户ID: customer.id,
      公司简称: customer.company,
      公司全名: customerDocumentName(customer),
      国家: customer.country,
      联系人: customer.contact,
      WhatsApp: customer.whatsapp || customer.whatsappPhone || "",
      最高活跃商机阶段: customer.pipelineStage || "暂无活跃商机",
      活跃商机数: customer.activeDealCount || 0,
      在手商机额: customer.pipelineAmount || 0,
      健康度: customer.health,
      客户来源: customer.source || "未登记",
      成交状态: customer.hasWonDeal ? "已成交" : "未成交",
      下一提醒: customer.nextReminder,
      电话: customer.phone || "",
      邮箱: customer.email || "",
      "联系方式备注（其它渠道）": customer.contactRemark || "",
      官网: customer.website || "",
      通讯接入: "待接入"
    }));
    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "客户清单");
    XLSX.writeFile(workbook, `GoodJob客户清单-${Date.now()}.xlsx`);
    state.jobs.unshift(result.job);
    renderJobs(state.jobs);
    toast(`客户已导出：${rows.length} 行`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "客户导出失败", "error");
  }
}

export async function downloadCustomerTemplate() {
  const XLSX = await loadXlsx();
  const worksheet = XLSX.utils.aoa_to_sheet([["客户ID", "公司简称", "公司全名", "国家", "联系人", "电话", "邮箱", "联系方式备注（其它渠道）", "官网", "客户来源", "成交状态", "阶段", "预计金额", "健康度", "下一提醒"]]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "客户导入模板");
  XLSX.writeFile(workbook, "GoodJob客户导入模板.xlsx");
  toast("客户导入模板已下载");
}
