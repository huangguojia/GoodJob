/**
 * 外贸单证 · 单据历史与报价历史
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { activateNavView, closeModal, openModal, state } from "../../prototype-api";
import { type Customer, type Deal, type QuoteHistoryItem, type QuoteHistoryRecord, type QuoteHistoryResponse, type QuoteProductAnalysisRow, type TradeDocument, type TradeDocumentHistoryResponse } from "../models";
import { badge, escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { closeDealDrawer, formatDateTime } from "../deals";
import { documentStatusText, documentTotal, documentTypeLabel, formatDocumentMoney, renderTradeDocuments, setDocumentWorkspaceMode } from "./editor";

export function populateDocumentHistoryFilters() {
  const customer = qs<HTMLSelectElement>("#documentHistoryCustomer");
  const deal = qs<HTMLSelectElement>("#documentHistoryDeal");
  if (customer) {
    const current = customer.value;
    customer.innerHTML = `<option value="">全部客户</option>${state.customers.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.company)}</option>`).join("")}`;
    customer.value = current;
  }
  if (deal) {
    const current = deal.value;
    deal.innerHTML = `<option value="">全部商机</option>${state.deals.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.title)}</option>`).join("")}`;
    deal.value = current;
  }
}

function documentHistoryParams() {
  const params = new URLSearchParams({ page: String(state.documentHistoryPage), pageSize: "20" });
  const fields: Array<[string, string]> = [
    ["q", qs<HTMLInputElement>("#documentHistoryKeyword")?.value.trim() || ""],
    ["type", qs<HTMLSelectElement>("#documentHistoryType")?.value || ""],
    ["status", qs<HTMLSelectElement>("#documentHistoryStatus")?.value || ""],
    ["customerId", qs<HTMLSelectElement>("#documentHistoryCustomer")?.value || ""],
    ["dealId", qs<HTMLSelectElement>("#documentHistoryDeal")?.value || ""],
    ["from", qs<HTMLInputElement>("#documentHistoryFrom")?.value || ""],
    ["to", qs<HTMLInputElement>("#documentHistoryTo")?.value || ""]
  ];
  fields.forEach(([key, value]) => { if (value) params.set(key, value); });
  return params;
}

export async function loadDocumentHistory() {
  const rows = qs<HTMLElement>("#documentHistoryRows");
  if (rows) rows.innerHTML = `<tr><td colspan="8" class="empty-cell">正在查询历史单据</td></tr>`;
  try {
    const result = await api<TradeDocumentHistoryResponse>(`/api/trade-documents/history?${documentHistoryParams().toString()}`);
    state.documentHistoryPage = result.page;
    state.documentHistoryPageCount = result.pageCount;
    state.documentHistoryTotal = result.total;
    renderDocumentHistory(result.documents);
  } catch (error) {
    if (rows) rows.innerHTML = `<tr><td colspan="8" class="empty-cell">${escapeHtml(error instanceof Error ? error.message : "历史单据加载失败")}</td></tr>`;
  }
}

function renderDocumentHistory(documents: TradeDocument[]) {
  const rows = qs<HTMLElement>("#documentHistoryRows");
  const summary = qs<HTMLElement>("#documentHistorySummary");
  const page = qs<HTMLElement>("#documentHistoryPageText");
  const prev = qs<HTMLButtonElement>("#documentHistoryPrevButton");
  const next = qs<HTMLButtonElement>("#documentHistoryNextButton");
  if (summary) summary.textContent = `共 ${state.documentHistoryTotal} 份历史单据`;
  if (page) page.textContent = `第 ${state.documentHistoryPage} / ${state.documentHistoryPageCount} 页`;
  if (prev) prev.disabled = state.documentHistoryPage <= 1;
  if (next) next.disabled = state.documentHistoryPage >= state.documentHistoryPageCount;
  if (!rows) return;
  rows.innerHTML = documents.length ? documents.map((document) => {
    const customer = state.customers.find((item) => item.id === document.customerId);
    const deal = state.deals.find((item) => item.id === document.dealId);
    const amountText = ["PL", "COO", "SHIPPING", "CUSTOMS", "MARKS"].includes(document.type) ? "-" : formatDocumentMoney(documentTotal(document), document.currency);
    return `<tr><td><div class="document-history-title"><b>${escapeHtml(document.title)}</b><span>${escapeHtml(document.number)} · v${document.revision || 1}</span>${document.derivedFromDocumentId ? `<small>由 ${escapeHtml(document.derivedFromType || "源单据")} 转换</small>` : ""}</div></td><td><div class="document-history-title"><b>${escapeHtml(customer?.company || document.buyer || "未关联客户")}</b><span>${escapeHtml(deal?.title || "未关联商机")}</span></div></td><td>${escapeHtml(documentTypeLabel(document.type))}</td><td>${escapeHtml(amountText)}</td><td>${badge(documentStatusText(document.status), document.status === "approved" || document.status === "exported" ? "green" : document.status === "rejected" || document.status === "void" ? "red" : document.status === "pending_approval" ? "amber" : "blue")}</td><td>${escapeHtml(document.issueDate || "-")}</td><td>${escapeHtml(formatDateTime(document.updatedAt))}</td><td><button class="btn" type="button" data-document-history-open="${escapeHtml(document.id)}">打开</button></td></tr>`;
  }).join("") : `<tr><td colspan="8" class="empty-cell">没有符合条件的历史单据</td></tr>`;
  qsa<HTMLButtonElement>("[data-document-history-open]", rows).forEach((button) => button.addEventListener("click", () => {
    const document = documents.find((item) => item.id === button.dataset.documentHistoryOpen);
    if (!document) return;
    state.tradeDocuments = [document, ...state.tradeDocuments.filter((item) => item.id !== document.id)].slice(0, 9);
    state.selectedDocumentId = document.id;
    setDocumentWorkspaceMode("studio");
    renderTradeDocuments(state.tradeDocuments);
  }));
}

export function resetDocumentHistoryFilters() {
  ["documentHistoryKeyword", "documentHistoryFrom", "documentHistoryTo"].forEach((id) => { const input = qs<HTMLInputElement>(`#${id}`); if (input) input.value = ""; });
  ["documentHistoryType", "documentHistoryStatus", "documentHistoryCustomer", "documentHistoryDeal"].forEach((id) => { const select = qs<HTMLSelectElement>(`#${id}`); if (select) select.value = ""; });
  state.documentHistoryPage = 1;
  void loadDocumentHistory();
}

export function populateQuoteHistoryFilters() {
  const customerOptions = qs<HTMLDataListElement>("#quoteHistoryCustomerOptions");
  const dealOptions = qs<HTMLDataListElement>("#quoteHistoryDealOptions");
  const countryOptions = qs<HTMLDataListElement>("#quoteHistoryCountryOptions");
  if (customerOptions) customerOptions.innerHTML = state.customers.map((item) => `<option value="${escapeHtml(quoteHistoryCustomerLabel(item))}">${escapeHtml(item.company)}</option>`).join("");
  if (dealOptions) dealOptions.innerHTML = quoteHistoryDeals().map((item) => `<option value="${escapeHtml(quoteHistoryDealLabel(item))}">${escapeHtml(item.title)}</option>`).join("");
  if (countryOptions) {
    const countries = [...new Set(state.customers.map((item) => item.country.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right));
    countryOptions.innerHTML = countries.map((item) => `<option value="${escapeHtml(item)}"></option>`).join("");
  }
}

function quoteHistoryDeals() {
  return [...state.deals, ...state.closedDeals].filter((item, index, list) => list.findIndex((entry) => entry.id === item.id) === index);
}

function quoteHistoryCustomerLabel(customer: Customer) {
  return [customer.company, customer.country].filter(Boolean).join(" · ");
}

function quoteHistoryDealLabel(deal: Deal) {
  const customer = state.customers.find((item) => item.id === deal.customerId);
  return [deal.title, customer?.company].filter(Boolean).join(" · ");
}

function quoteHistoryParams() {
  const params = new URLSearchParams({ page: String(state.quoteHistoryPage), pageSize: "20", mode: state.quoteHistoryMode });
  const customerText = qs<HTMLInputElement>("#quoteHistoryCustomer")?.value.trim() || "";
  const dealText = qs<HTMLInputElement>("#quoteHistoryDeal")?.value.trim() || "";
  const customer = state.customers.find((item) => quoteHistoryCustomerLabel(item) === customerText || item.company === customerText);
  const deal = quoteHistoryDeals().find((item) => quoteHistoryDealLabel(item) === dealText || item.title === dealText);
  const fields: Array<[string, string]> = [
    ["q", qs<HTMLInputElement>("#quoteHistoryKeyword")?.value.trim() || ""],
    ["customerId", customer?.id || ""],
    ["customerSearch", customer ? "" : customerText],
    ["dealId", deal?.id || ""],
    ["dealSearch", deal ? "" : dealText],
    ["country", qs<HTMLInputElement>("#quoteHistoryCountry")?.value.trim() || ""],
    ["product", qs<HTMLInputElement>("#quoteHistoryProduct")?.value.trim() || ""],
    ["documentType", qs<HTMLSelectElement>("#quoteHistoryDocumentType")?.value || ""],
    ["currency", qs<HTMLSelectElement>("#quoteHistoryCurrency")?.value || ""],
    ["from", qs<HTMLInputElement>("#quoteHistoryFrom")?.value || ""],
    ["to", qs<HTMLInputElement>("#quoteHistoryTo")?.value || ""],
    ["recordId", state.quoteHistoryFocusId]
  ];
  fields.forEach(([key, value]) => { if (value) params.set(key, value); });
  return params;
}

export function setQuoteHistoryMode(mode: "records" | "product", reload = true) {
  state.quoteHistoryMode = mode;
  const recordsButton = qs<HTMLButtonElement>("#quoteHistoryRecordsModeButton");
  const productButton = qs<HTMLButtonElement>("#quoteHistoryProductModeButton");
  if (recordsButton) {
    recordsButton.classList.toggle("active", mode === "records");
    recordsButton.setAttribute("aria-selected", String(mode === "records"));
  }
  if (productButton) {
    productButton.classList.toggle("active", mode === "product");
    productButton.setAttribute("aria-selected", String(mode === "product"));
  }
  const label = qs<HTMLElement>("#quoteHistoryProductLabel");
  if (label) label.textContent = mode === "product" ? "单款产品 / 型号" : "产品 / 型号";
  const input = qs<HTMLInputElement>("#quoteHistoryProduct");
  if (input) input.placeholder = mode === "product" ? "输入产品名或型号，查看报价范围" : "产品或型号";
  if (reload) {
    state.quoteHistoryPage = 1;
    void loadQuoteHistory();
  }
}

function quoteHistoryProductSummary(record: QuoteHistoryRecord) {
  const names = record.items.slice(0, 2).map((item) => [item.product, item.model].filter(Boolean).join(" / "));
  return `${names.join("、")}${record.items.length > 2 ? ` 等 ${record.items.length} 项` : ""}`;
}

function openQuoteHistoryDetail(record: QuoteHistoryRecord) {
  openModal("报价变化详情", `
    <div class="quote-history-detail-head">
      <div><span>${record.documentType === "PI" ? "PI" : "报价单"} · ${escapeHtml(record.documentNumber)} · v${record.documentRevision}</span><h2>${escapeHtml(record.customerName)}</h2><p>${escapeHtml(record.dealTitle)} · ${escapeHtml(formatDateTime(record.quotedAt))} · ${escapeHtml(record.operatorName)}</p></div>
      <strong>${escapeHtml(formatDocumentMoney(record.totalAmount, record.currency))}</strong>
    </div>
    <div class="quote-history-change-list">${record.changes.map((change) => `<div><i></i><span>${escapeHtml(change)}</span></div>`).join("")}</div>
    <div class="table-wrap quote-history-detail-table"><table><thead><tr><th>产品</th><th>型号</th><th>数量</th><th>单价</th><th>小计</th></tr></thead><tbody>${record.items.map((item) => `<tr><td>${escapeHtml(item.product)}</td><td>${escapeHtml(item.model || "-")}</td><td>${item.quantity} ${escapeHtml(item.unit)}</td><td>${escapeHtml(formatDocumentMoney(item.unitPrice, record.currency))}</td><td><b>${escapeHtml(formatDocumentMoney(item.lineTotal, record.currency))}</b></td></tr>`).join("")}</tbody></table></div>
    <div class="quote-history-detail-foot"><span>${record.exportedAt ? `已于 ${escapeHtml(formatDateTime(record.exportedAt))} 正式导出` : "尚未正式导出"}</span><span>成交后仍永久保留此报价快照</span></div>
  `, `<button class="btn" id="quoteHistoryOpenDocument">打开原单据</button><button class="btn primary" data-modal-close>关闭</button>`);
  qs<HTMLButtonElement>("#quoteHistoryOpenDocument")?.addEventListener("click", () => {
    closeModal();
    const existing = state.tradeDocuments.find((item) => item.id === record.documentId);
    if (existing) {
      state.selectedDocumentId = existing.id;
      setDocumentWorkspaceMode("studio");
      renderTradeDocuments(state.tradeDocuments);
      return;
    }
    toast("原单据不在最近列表，可在历史单据中按编号查询");
    const keyword = qs<HTMLInputElement>("#documentHistoryKeyword");
    if (keyword) keyword.value = record.documentNumber;
    setDocumentWorkspaceMode("history");
  });
}

function openQuoteProductAnalysisDetail(row: QuoteProductAnalysisRow) {
  const records = (state.quoteProductAnalysis?.detailRecords || []).filter((record) => row.recordIds.includes(record.id));
  const itemMatches = (item: QuoteHistoryItem) => row.productId
    ? item.productId === row.productId
    : item.product.trim().toLowerCase() === row.product.trim().toLowerCase() && item.model.trim().toLowerCase() === row.model.trim().toLowerCase();
  openModal("单款产品报价明细", `
    <div class="quote-history-detail-head">
      <div><span>产品分析 · ${escapeHtml(row.country)} · ${escapeHtml(row.currency)}</span><h2>${escapeHtml([row.product, row.model].filter(Boolean).join(" / "))}</h2><p>共 ${row.quoteCount} 次报价 · 最近客户 ${escapeHtml(row.latestCustomerName || "未填写")}</p></div>
      <strong>${escapeHtml(formatDocumentMoney(row.minUnitPrice, row.currency))} - ${escapeHtml(formatDocumentMoney(row.maxUnitPrice, row.currency))}</strong>
    </div>
    <div class="quote-history-change-list"><div><i></i><span>平均单价：${escapeHtml(formatDocumentMoney(row.averageUnitPrice, row.currency))} · 最近单价：${escapeHtml(formatDocumentMoney(row.latestUnitPrice, row.currency))}</span></div><div><i></i><span>报价范围按 ${escapeHtml(row.country)} / ${escapeHtml(row.currency)} 单独统计，未混合不同国家或币种。</span></div></div>
    <div class="table-wrap quote-history-detail-table"><table><thead><tr><th>报价时间</th><th>客户 / 商机</th><th>单据</th><th>数量</th><th>单价</th><th>小计</th><th></th></tr></thead><tbody>${records.length ? records.map((record) => {
      const item = record.items.find(itemMatches);
      if (!item) return "";
      return `<tr><td>${escapeHtml(formatDateTime(record.quotedAt))}</td><td><div class="document-history-title"><b>${escapeHtml(record.customerName)}</b><span>${escapeHtml(record.dealTitle)}</span></div></td><td>${escapeHtml(record.documentNumber)}</td><td>${item.quantity} ${escapeHtml(item.unit)}</td><td>${escapeHtml(formatDocumentMoney(item.unitPrice, record.currency))}</td><td>${escapeHtml(formatDocumentMoney(item.lineTotal, record.currency))}</td><td><button class="btn" type="button" data-product-analysis-record="${escapeHtml(record.id)}">查看</button></td></tr>`;
    }).join("") : `<tr><td colspan="7" class="empty-cell">暂无可展开的报价明细</td></tr>`}</tbody></table></div>
    <div class="quote-history-detail-foot"><span>最近报价：${escapeHtml(row.latestQuotedAt ? formatDateTime(row.latestQuotedAt) : "-")}</span><span>单据号：${escapeHtml(row.latestDocumentNumber || "-")}</span></div>
  `, `<button class="btn primary" data-modal-close>关闭</button>`);
  qsa<HTMLButtonElement>("[data-product-analysis-record]").forEach((button) => button.addEventListener("click", () => {
    const record = records.find((item) => item.id === button.dataset.productAnalysisRecord);
    if (!record) return;
    closeModal();
    openQuoteHistoryDetail(record);
  }));
}

export async function loadQuoteHistory() {
  const rows = qs<HTMLElement>("#quoteHistoryRows");
  const productRows = qs<HTMLElement>("#quoteHistoryProductRows");
  if (rows) rows.innerHTML = `<tr><td colspan="8" class="empty-cell">正在查询报价历史</td></tr>`;
  if (productRows) productRows.innerHTML = `<tr><td colspan="9" class="empty-cell">正在分析单款产品报价</td></tr>`;
  try {
    const result = await api<QuoteHistoryResponse>(`/api/quote-history?${quoteHistoryParams().toString()}`);
    state.quoteHistoryPage = result.page;
    state.quoteHistoryPageCount = result.pageCount;
    state.quoteHistoryTotal = result.total;
    state.quoteProductAnalysis = result.productAnalysis;
    renderQuoteHistory(result);
    if (state.quoteHistoryFocusId && result.records[0]) {
      const record = result.records[0];
      state.quoteHistoryFocusId = "";
      openQuoteHistoryDetail(record);
    }
  } catch (error) {
    const message = escapeHtml(error instanceof Error ? error.message : "报价历史加载失败");
    if (rows) rows.innerHTML = `<tr><td colspan="8" class="empty-cell">${message}</td></tr>`;
    if (productRows) productRows.innerHTML = `<tr><td colspan="9" class="empty-cell">${message}</td></tr>`;
  }
}

function renderQuoteHistory(result: QuoteHistoryResponse) {
  const recordsPanel = qs<HTMLElement>("#quoteHistoryRecordsPanel");
  const productPanel = qs<HTMLElement>("#quoteHistoryProductPanel");
  if (recordsPanel) recordsPanel.hidden = state.quoteHistoryMode !== "records";
  if (productPanel) productPanel.hidden = state.quoteHistoryMode !== "product";
  if (state.quoteHistoryMode === "product") {
    renderQuoteProductAnalysis(result.productAnalysis);
    return;
  }
  const rows = qs<HTMLElement>("#quoteHistoryRows");
  const summary = qs<HTMLElement>("#quoteHistorySummary");
  const page = qs<HTMLElement>("#quoteHistoryPageText");
  const prev = qs<HTMLButtonElement>("#quoteHistoryPrevButton");
  const next = qs<HTMLButtonElement>("#quoteHistoryNextButton");
  const totals = Object.entries(result.summary.totals).map(([currency, amount]) => formatDocumentMoney(amount, currency)).join(" · ");
  if (summary) summary.innerHTML = `<b>${result.summary.recordCount}</b> 次报价 · ${result.summary.customerCount} 个客户 · ${result.summary.dealCount} 个商机 · ${result.summary.productCount} 个产品${totals ? `<span>历史报价累计（含版本）${escapeHtml(totals)}</span>` : ""}`;
  if (page) page.textContent = `第 ${state.quoteHistoryPage} / ${state.quoteHistoryPageCount} 页`;
  if (prev) prev.disabled = state.quoteHistoryPage <= 1;
  if (next) next.disabled = state.quoteHistoryPage >= state.quoteHistoryPageCount;
  if (!rows) return;
  rows.innerHTML = result.records.length ? result.records.map((record) => `<tr>
    <td><div class="document-history-title"><b>${escapeHtml(formatDateTime(record.quotedAt))}</b><span>${record.exportedAt ? "已正式导出" : "已保存"}</span></div></td>
    <td><div class="document-history-title"><b>${escapeHtml(record.customerName)}</b><span>${escapeHtml(record.dealTitle)}</span></div></td>
    <td><div class="document-history-title"><b>${record.documentType === "PI" ? "PI" : "报价单"}</b><span>${escapeHtml(record.documentNumber)} · v${record.documentRevision}</span></div></td>
    <td><div class="quote-history-product"><b>${escapeHtml(quoteHistoryProductSummary(record))}</b><span>${record.items.length} 项产品</span></div></td>
    <td><strong>${escapeHtml(formatDocumentMoney(record.totalAmount, record.currency))}</strong></td>
    <td>${escapeHtml(record.operatorName)}</td>
    <td><div class="quote-history-change"><b>${escapeHtml(record.changes[0] || "报价明细已同步")}</b>${record.changes.length > 1 ? `<span>另有 ${record.changes.length - 1} 项变化</span>` : ""}</div></td>
    <td><button class="btn" type="button" data-quote-history-open="${escapeHtml(record.id)}">详情</button></td>
  </tr>`).join("") : `<tr><td colspan="8" class="empty-cell">没有符合条件的报价记录</td></tr>`;
  qsa<HTMLButtonElement>("[data-quote-history-open]", rows).forEach((button) => button.addEventListener("click", () => {
    const record = result.records.find((item) => item.id === button.dataset.quoteHistoryOpen);
    if (record) openQuoteHistoryDetail(record);
  }));
}

function renderQuoteProductAnalysis(analysis: QuoteHistoryResponse["productAnalysis"]) {
  const summary = qs<HTMLElement>("#quoteHistoryProductSummary");
  const overview = qs<HTMLElement>("#quoteHistoryProductOverview");
  const rows = qs<HTMLElement>("#quoteHistoryProductRows");
  const items = analysis?.rows || [];
  if (summary) summary.innerHTML = `<b>${items.length}</b> 个产品 / 国家 / 币种组合 · ${analysis?.totalRecords || 0} 次报价<span>最低、最高、平均和最近单价均按币种独立统计</span>`;
  if (overview) {
    const overall = analysis?.overall || [];
    const countryRanges = analysis?.countryRanges || [];
    overview.innerHTML = `<div class="quote-analysis-overall"><span>当前筛选结果 · 整体报价范围</span>${overall.length ? overall.map((range) => `<div><b>${escapeHtml(formatDocumentMoney(range.minUnitPrice, range.currency))} - ${escapeHtml(formatDocumentMoney(range.maxUnitPrice, range.currency))}</b><small>${escapeHtml(range.currency)} · ${range.quoteCount} 次报价 · 覆盖 ${range.countryCount} 个国家 · 平均 ${escapeHtml(formatDocumentMoney(range.averageUnitPrice, range.currency))}</small></div>`).join("") : `<strong>暂无整体报价范围</strong>`}</div><div class="quote-analysis-countries"><span>不同国家报价范围</span>${countryRanges.length ? countryRanges.map((range) => `<div><b>${escapeHtml(range.country || "未填写国家")}</b><strong>${escapeHtml(formatDocumentMoney(range.minUnitPrice, range.currency))} - ${escapeHtml(formatDocumentMoney(range.maxUnitPrice, range.currency))}</strong><small>${escapeHtml(range.currency)} · ${range.quoteCount} 次 · 平均 ${escapeHtml(formatDocumentMoney(range.averageUnitPrice, range.currency))}</small></div>`).join("") : `<strong>暂无国家报价范围</strong>`}</div>`;
  }
  if (!rows) return;
  rows.innerHTML = items.length ? items.map((row, index) => `<tr>
    <td><div class="quote-history-product"><b>${escapeHtml([row.product, row.model].filter(Boolean).join(" / "))}</b><span>${row.quoteCount} 次历史报价</span></div></td>
    <td>${escapeHtml(row.country)}</td>
    <td>${escapeHtml(row.currency)}</td>
    <td>${row.quoteCount}</td>
    <td><strong>${escapeHtml(formatDocumentMoney(row.minUnitPrice, row.currency))}</strong></td>
    <td><strong>${escapeHtml(formatDocumentMoney(row.maxUnitPrice, row.currency))}</strong></td>
    <td>${escapeHtml(formatDocumentMoney(row.averageUnitPrice, row.currency))}</td>
    <td><div class="quote-history-product"><b>${escapeHtml(formatDocumentMoney(row.latestUnitPrice, row.currency))}</b><span>${escapeHtml(row.latestQuotedAt ? formatDateTime(row.latestQuotedAt) : "-")}</span></div></td>
    <td><button class="btn" type="button" data-quote-product-analysis-open="${index}">明细</button></td>
  </tr>`).join("") : `<tr><td colspan="9" class="empty-cell">请输入产品名或型号，再查询单款产品的历史报价范围</td></tr>`;
  qsa<HTMLButtonElement>("[data-quote-product-analysis-open]", rows).forEach((button) => button.addEventListener("click", () => {
    const row = items[Number(button.dataset.quoteProductAnalysisOpen)];
    if (row) openQuoteProductAnalysisDetail(row);
  }));
}

export function resetQuoteHistoryFilters() {
  ["quoteHistoryKeyword", "quoteHistoryProduct", "quoteHistoryFrom", "quoteHistoryTo", "quoteHistoryCustomer", "quoteHistoryDeal", "quoteHistoryCountry"].forEach((id) => { const input = qs<HTMLInputElement>(`#${id}`); if (input) input.value = ""; });
  ["quoteHistoryDocumentType", "quoteHistoryCurrency"].forEach((id) => { const select = qs<HTMLSelectElement>(`#${id}`); if (select) select.value = ""; });
  state.quoteHistoryFocusId = "";
  state.quoteHistoryPage = 1;
  void loadQuoteHistory();
}

export function openQuoteHistoryForDeal(dealId: string) {
  closeDealDrawer();
  activateNavView("documents");
  populateQuoteHistoryFilters();
  const deal = qs<HTMLInputElement>("#quoteHistoryDeal");
  const selectedDeal = quoteHistoryDeals().find((item) => item.id === dealId);
  if (deal) deal.value = selectedDeal ? quoteHistoryDealLabel(selectedDeal) : "";
  setQuoteHistoryMode("records", false);
  state.quoteHistoryPage = 1;
  state.quoteHistoryFocusId = "";
  setDocumentWorkspaceMode("quote-history");
}
