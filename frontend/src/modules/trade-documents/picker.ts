/**
 * 外贸单证 · 产品选择器
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { closeModal, openModal, state } from "../../prototype-api";
import { type Product } from "../models";
import { escapeHtml, qs, qsa } from "../shared";
import { toast } from "../ui";
import { controlledDocumentImageUrl } from "../deals";
import { collectDocumentDraft, collectDocumentItems, renderDocumentItems } from "./editor";
import { renderDocumentPreview } from "./preview";

export function openProductPicker() {
  const products = state.products || [];
  if (!products.length) {
    toast("产品库暂无可选产品，请先维护产品", "error");
    return;
  }
  const selected = new Set<string>(collectDocumentItems().map((item) => item.productId).filter((id): id is string => Boolean(id)));
  openModal("选择产品明细", `<div class="document-product-picker"><input id="documentProductSearch" placeholder="搜索产品名称、型号或 HS Code"><div id="documentProductChoices">${renderDocumentProductChoices(products, selected)}</div></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="documentProductApply">加入已选明细</button>`);
  const bindChoices = () => {
    qsa<HTMLInputElement>("#documentProductChoices input[type=checkbox]").forEach((input) => input.addEventListener("change", () => {
      if (input.checked) selected.add(input.value);
      else selected.delete(input.value);
    }));
  };
  bindChoices();
  const search = qs<HTMLInputElement>("#documentProductSearch");
  search?.addEventListener("input", () => {
    const keyword = search.value.trim().toLowerCase();
    const filtered = products.filter((product) => `${product.nameZh} ${product.nameEn} ${product.model} ${product.hsCode}`.toLowerCase().includes(keyword));
    const box = qs<HTMLElement>("#documentProductChoices");
    if (box) {
      box.innerHTML = renderDocumentProductChoices(filtered, selected);
      bindChoices();
    }
  });
  qs<HTMLButtonElement>("#documentProductApply")?.addEventListener("click", () => {
    const items = collectDocumentItems().filter((item) => item.product.trim() || item.productId);
    const existingIds = new Set(items.map((item) => item.productId).filter(Boolean));
    products.filter((product) => selected.has(product.id) && !existingIds.has(product.id)).forEach((product) => items.push({
      id: `item_${Date.now()}_${product.id}`,
      productId: product.id,
      imageUrl: controlledDocumentImageUrl(product.imageUrl),
      product: product.nameEn || product.nameZh,
      model: product.model || "",
      hsCode: product.hsCode || "",
      quantity: 1,
      unit: product.unit || "PCS",
      unitPrice: product.price || 0,
      originCountry: "China",
      weightKg: product.packWeight || 0,
      packageCount: 0
    }));
    renderDocumentItems(items);
    renderDocumentPreview(collectDocumentDraft());
    closeModal();
    toast(`已加入 ${selected.size} 项产品`);
  });
}

function renderDocumentProductChoices(products: Product[], selected: Set<string>) {
  return products.length ? products.map((product) => `<label class="document-product-choice"><input type="checkbox" value="${escapeHtml(product.id)}" ${selected.has(product.id) ? "checked" : ""}><span><b>${escapeHtml(product.nameEn || product.nameZh)}</b><small>${escapeHtml([product.nameZh, product.model, product.hsCode, `${product.price || 0} ${product.currency || "USD"}`].filter(Boolean).join(" · "))}</small></span></label>`).join("") : `<p class="empty-cell">没有匹配产品</p>`;
}
