/**
 * 外贸单证 · 文档素材（抬头/印章/签名/图片摆位）
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { DOCUMENT_LOGO_INLINE_KEYS, openModal, state } from "../../prototype-api";
import { DOCUMENT_LOGO_TEMPLATE_SLOTS, type DocumentAssetPlacement, type DocumentAssetsResponse, type DocumentLetterhead, type DocumentLetterheadSnapshot, type DocumentLogoPlacements, type DocumentSignature, type DocumentStamp, type TradeDocument, documentLogoPlacementKey } from "../models";
import { escapeHtml, qs, qsa } from "../shared";
import { api, setButtonPending, toast } from "../ui";
import { renderDocumentPreview } from "./preview";
import { collectDocumentDraft, documentTypeLabel, uploadDocumentImage } from "./editor";
import { companyNamesMatch, renderSellerProfilesInDefaults, sellerProfileRuleText } from "./defaults";

function documentAssetPlacementValue(placement?: DocumentAssetPlacement): DocumentAssetPlacement {
  return {
    horizontal: placement?.horizontal || "template",
    vertical: placement?.vertical || "template",
    offsetX: Math.max(-200, Math.min(200, Number(placement?.offsetX) || 0)),
    offsetY: Math.max(-200, Math.min(200, Number(placement?.offsetY) || 0)),
    scale: Math.max(50, Math.min(150, Number(placement?.scale) || 100))
  };
}

export function documentLogoPlacementStyle(placement: DocumentAssetPlacement | undefined, anchor: "left" | "right") {
  const value = documentAssetPlacementValue(placement);
  if (!value.offsetX && !value.offsetY && value.scale === 100) return "";
  return ` style="transform:translate(${value.offsetX}px, ${value.offsetY}px) scale(${value.scale / 100});transform-origin:${anchor} top"`;
}

export function documentLogoPlacementFor(
  letterhead: DocumentLetterhead | undefined,
  snapshot: DocumentLetterheadSnapshot | undefined,
  documentType: string
) {
  const source: DocumentLetterhead | DocumentLetterheadSnapshot | undefined = letterhead || snapshot;
  if (!source) return undefined;
  const key = documentLogoPlacementKey("custom-b", documentType);
  return source.logoPlacements?.[key] || source.logoPlacement;
}

let docLogoInlineSaveTimer = 0;

function documentLogoInlineContext(document: TradeDocument) {
  const letterheadId = qs<HTMLSelectElement>("#docSellerProfileInput")?.value || "";
  const letterhead = state.documentAssets.letterheads.find((item) => item.id === letterheadId);
  const key = documentLogoPlacementKey(document.templateStyle, document.type);
  return { letterhead, key, active: Boolean(letterhead) && DOCUMENT_LOGO_INLINE_KEYS.has(key) };
}

export function syncDocumentLogoInline(document: TradeDocument) {
  const row = qs<HTMLElement>("#docLogoInline");
  if (!row) return;
  const { letterhead, key, active } = documentLogoInlineContext(document);
  if (!active || !letterhead) {
    row.hidden = true;
    return;
  }
  row.hidden = false;
  const slot = DOCUMENT_LOGO_TEMPLATE_SLOTS.find((item) => item.key === key);
  const slotText = qs<HTMLElement>("#docLogoInlineSlot");
  if (slotText) slotText.textContent = slot?.label || key;
  const value = documentAssetPlacementValue(letterhead.logoPlacements?.[key] || letterhead.logoPlacement);
  const offset = qs<HTMLElement>("#docLogoInlineOffset");
  const scale = qs<HTMLElement>("#docLogoInlineScale");
  if (offset) offset.textContent = `X ${value.offsetX} · Y ${value.offsetY}`;
  if (scale) scale.textContent = `${value.scale}%`;
}

function applyDocumentLogoInlineChange(document: TradeDocument, mutate: (value: DocumentAssetPlacement) => void) {
  const { letterhead, key, active } = documentLogoInlineContext(document);
  if (!active || !letterhead) return;
  const value = documentAssetPlacementValue(letterhead.logoPlacements?.[key] || letterhead.logoPlacement);
  mutate(value);
  letterhead.logoPlacements = { ...(letterhead.logoPlacements || {}), [key]: value };
  renderDocumentPreview(collectDocumentDraft());
  window.clearTimeout(docLogoInlineSaveTimer);
  docLogoInlineSaveTimer = window.setTimeout(() => { void saveDocumentLogoInline(letterhead.id); }, 700);
}

async function saveDocumentLogoInline(letterheadId: string) {
  const asset = state.documentAssets.letterheads.find((item) => item.id === letterheadId);
  if (!asset) return;
  try {
    await api("/api/document-assets/letterheads", { method: "POST", body: JSON.stringify({
      id: asset.id, name: asset.name, companyName: asset.companyName, address: asset.address,
      contact: asset.contact || "", taxNo: asset.taxNo || "", phone: asset.phone, email: asset.email,
      website: asset.website || "", bankInfo: asset.bankInfo || "", logoUrl: asset.logoUrl || "",
      logoPlacement: documentAssetPlacementValue(asset.logoPlacement), logoPlacements: asset.logoPlacements || {},
      matchCountries: asset.matchCountries || [], matchCurrencies: asset.matchCurrencies || [],
      matchDocumentTypes: asset.matchDocumentTypes || [], matchPriority: asset.matchPriority || 0,
      stampId: asset.stampId || "", signatureId: asset.signatureId || "",
      isDefault: Boolean(asset.isDefault), enabled: asset.enabled !== false
    }) });
    state.documentAssets = await api<DocumentAssetsResponse>("/api/document-assets");
  } catch (error) { toast(error instanceof Error ? error.message : "Logo 位置保存失败", "error"); }
}

export function bindDocumentLogoInline() {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  qsa<HTMLButtonElement>("[data-doc-logo-dir]").forEach((button) => {
    const [dx, dy] = String(button.dataset.docLogoDir || "0|0").split("|").map((part) => Number(part) || 0);
    let holdTimer = 0;
    let repeatTimer = 0;
    let held = false;
    const stop = () => { window.clearTimeout(holdTimer); window.clearInterval(repeatTimer); };
    const step = (size: number) => applyDocumentLogoInlineChange(collectDocumentDraft(), (value) => {
      value.offsetX = clamp(value.offsetX + dx * size, -200, 200);
      value.offsetY = clamp(value.offsetY + dy * size, -200, 200);
    });
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      held = false;
      holdTimer = window.setTimeout(() => {
        held = true;
        step(2);
        repeatTimer = window.setInterval(() => step(2), 90);
      }, 420);
    });
    button.addEventListener("click", (event) => {
      if (held) { held = false; return; }
      step(event.shiftKey ? 10 : 2);
    });
    button.addEventListener("pointerup", stop);
    button.addEventListener("pointerleave", stop);
    button.addEventListener("pointercancel", stop);
  });
  qsa<HTMLButtonElement>("[data-doc-logo-zoom]").forEach((button) => {
    button.addEventListener("click", () => applyDocumentLogoInlineChange(collectDocumentDraft(), (value) => {
      value.scale = clamp(value.scale + Number(button.dataset.docLogoZoom || 0), 50, 150);
    }));
  });
}

interface DocumentLogoPlacementSlot {
  key: string;
  label: string;
  hint: string;
  excel?: boolean;
  placement?: DocumentAssetPlacement;
}

function documentAssetPlacementFields(prefix: string, title: string, placement?: DocumentAssetPlacement, imageUrl = "", hint = "九宫格锚点用于 Excel 导出；下面两行调整位置与大小", slots?: DocumentLogoPlacementSlot[]) {
  const value = documentAssetPlacementValue(placement);
  const selectedKey = value.horizontal === "template" || value.vertical === "template" ? "template" : `${value.horizontal}-${value.vertical}`;
  const positions = [
    ["left-top", "左上"], ["center-top", "上中"], ["right-top", "右上"],
    ["left-middle", "左中"], ["center-middle", "居中"], ["right-middle", "右中"],
    ["left-bottom", "左下"], ["center-bottom", "下中"], ["right-bottom", "右下"]
  ];
  // 分模板调节：每个模板各存一套位置与大小，切页签时把当前值存进隐藏的 JSON，保存时一并回传
  const slotList = slots || [];
  const activeSlot = slotList[0];
  const slotsJson = slotList.length
    ? JSON.stringify(Object.fromEntries(slotList.map((slot) => [slot.key, documentAssetPlacementValue(slot.placement)])))
    : "";
  const tabsHtml = slotList.length
    ? `<div class="document-placement-tabs" role="tablist" aria-label="选择要调节的模板">${slotList.map((slot, index) => `<button type="button" class="document-placement-tab ${index === 0 ? "active" : ""}" role="tab" aria-selected="${index === 0 ? "true" : "false"}" data-placement-tab="${prefix}" data-placement-tab-key="${escapeHtml(slot.key)}" data-placement-tab-excel="${slot.excel ? "1" : "0"}" data-placement-tab-hint="${escapeHtml(slot.hint)}">${escapeHtml(slot.label)}</button>`).join("")}</div><small class="document-placement-tab-hint" data-placement-tab-hint-text="${prefix}">${escapeHtml(activeSlot?.hint || "")}</small>`
    : "";
  return `<div class="document-asset-placement" data-placement-root="${prefix}">
    <div class="document-asset-placement-head"><div><b>${escapeHtml(title)}位置与大小</b><small>${escapeHtml(hint)}</small></div><button type="button" class="btn" data-placement-reset="${prefix}">恢复本模板默认</button></div>
    ${tabsHtml}
    <div class="document-asset-placement-body">
      <div class="document-asset-placement-preview" data-placement-preview="${prefix}"><span>模板放置区</span>${imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="" data-placement-preview-image="${prefix}">` : `<i>未上传图片</i>`}</div>
      <div class="document-asset-placement-controls">
        <input type="hidden" id="${prefix}PlacementHorizontal" value="${escapeHtml(value.horizontal)}">
        <input type="hidden" id="${prefix}PlacementVertical" value="${escapeHtml(value.vertical)}">
        ${slotList.length ? `<input type="hidden" id="${prefix}Placements" value="${escapeHtml(slotsJson)}">` : ""}
        <div class="document-placement-anchor" data-placement-anchor="${prefix}">
          <div class="document-placement-grid" role="group" aria-label="选择图片位置">${positions.map(([key, label]) => `<button type="button" class="document-placement-cell ${selectedKey === key ? "active" : ""}" data-placement-position="${prefix}" data-placement-key="${key}" title="${label}">${label}</button>`).join("")}</div>
          <button type="button" class="document-placement-template ${selectedKey === "template" ? "active" : ""}" data-placement-template="${prefix}">跟随模板</button>
        </div>
        <input type="hidden" id="${prefix}PlacementOffsetX" value="${value.offsetX}"><input type="hidden" id="${prefix}PlacementOffsetY" value="${value.offsetY}"><input type="hidden" id="${prefix}PlacementScale" value="${value.scale}">
        <div class="document-logo-nudge" data-placement-nudge="${prefix}" role="group" aria-label="Logo 位置与大小">
          <div class="document-logo-nudge-row">
            <span class="document-logo-nudge-label">位置</span>
            <button type="button" class="document-logo-nudge-key" data-placement-nudge-dir="${prefix}" data-nudge-x="0" data-nudge-y="-1" title="上移（按住连续移动，Shift 加速）" aria-label="上移">↑</button>
            <button type="button" class="document-logo-nudge-key" data-placement-nudge-dir="${prefix}" data-nudge-x="0" data-nudge-y="1" title="下移（按住连续移动，Shift 加速）" aria-label="下移">↓</button>
            <button type="button" class="document-logo-nudge-key" data-placement-nudge-dir="${prefix}" data-nudge-x="-1" data-nudge-y="0" title="左移（按住连续移动，Shift 加速）" aria-label="左移">←</button>
            <button type="button" class="document-logo-nudge-key" data-placement-nudge-dir="${prefix}" data-nudge-x="1" data-nudge-y="0" title="右移（按住连续移动，Shift 加速）" aria-label="右移">→</button>
            <output class="document-logo-nudge-value" data-placement-offset-value="${prefix}">X ${value.offsetX} · Y ${value.offsetY}</output>
          </div>
          <div class="document-logo-nudge-row is-zoom">
            <span class="document-logo-nudge-label">大小</span>
            <button type="button" class="document-logo-nudge-key" data-placement-zoom="${prefix}" data-zoom="-5" title="缩小" aria-label="缩小">−</button>
            <output class="document-logo-nudge-value" data-placement-scale-value="${prefix}">${value.scale}%</output>
            <button type="button" class="document-logo-nudge-key" data-placement-zoom="${prefix}" data-zoom="5" title="放大" aria-label="放大">＋</button>
          </div>
        </div>
      </div>
    </div>
  </div>`;
}

function readDocumentAssetPlacement(prefix: string): DocumentAssetPlacement {
  const horizontal = qs<HTMLInputElement>(`#${prefix}PlacementHorizontal`)?.value as DocumentAssetPlacement["horizontal"] || "template";
  const vertical = qs<HTMLInputElement>(`#${prefix}PlacementVertical`)?.value as DocumentAssetPlacement["vertical"] || "template";
  return documentAssetPlacementValue({
    horizontal,
    vertical,
    offsetX: Number(qs<HTMLInputElement>(`#${prefix}PlacementOffsetX`)?.value || 0),
    offsetY: Number(qs<HTMLInputElement>(`#${prefix}PlacementOffsetY`)?.value || 0),
    scale: Number(qs<HTMLInputElement>(`#${prefix}PlacementScale`)?.value || 100)
  });
}

function readDocumentLetterheadLogoPlacements(prefix: string): { logoPlacement: DocumentAssetPlacement; logoPlacements: DocumentLogoPlacements } {
  let map: Record<string, DocumentAssetPlacement> = {};
  try {
    map = JSON.parse(qs<HTMLInputElement>(`#${prefix}Placements`)?.value || "{}") as Record<string, DocumentAssetPlacement>;
  } catch { map = {}; }
  const logoPlacements: DocumentLogoPlacements = {};
  Object.entries(map || {}).forEach(([key, placement]) => {
    if (!key) return;
    logoPlacements[key] = documentAssetPlacementValue(placement);
  });
  return { logoPlacement: documentAssetPlacementValue(map[""]), logoPlacements };
}

function bindDocumentAssetPlacement(prefix: string, fileInputSelector: string) {
  // 分模板调节：drafts 里按模板键各存一套，隐藏输入 #${prefix}Placements 是唯一的保存出口
  const slotsInput = qs<HTMLInputElement>(`#${prefix}Placements`);
  let drafts: Record<string, DocumentAssetPlacement> = {};
  if (slotsInput) {
    try {
      const parsed = JSON.parse(slotsInput.value || "{}") as Record<string, DocumentAssetPlacement>;
      Object.entries(parsed || {}).forEach(([key, placement]) => { drafts[key] = documentAssetPlacementValue(placement); });
    } catch { drafts = {}; }
  }
  const tabButtons = qsa<HTMLButtonElement>(`[data-placement-tab="${prefix}"]`);
  const activeTabKey = () => tabButtons.find((button) => button.classList.contains("active"))?.dataset.placementTabKey ?? tabButtons[0]?.dataset.placementTabKey ?? "";
  let currentKey = activeTabKey();
  const persistDraft = () => {
    if (!slotsInput) return;
    drafts[currentKey] = readDocumentAssetPlacement(prefix);
    slotsInput.value = JSON.stringify(drafts);
  };
  const update = () => {
    const value = readDocumentAssetPlacement(prefix);
    const image = qs<HTMLImageElement>(`[data-placement-preview-image="${prefix}"]`);
    const scale = qs<HTMLElement>(`[data-placement-scale-value="${prefix}"]`);
    const offset = qs<HTMLElement>(`[data-placement-offset-value="${prefix}"]`);
    if (scale) scale.textContent = `${value.scale}%`;
    if (offset) offset.textContent = `X ${value.offsetX} · Y ${value.offsetY}`;
    if (image) {
      image.style.justifySelf = value.horizontal === "right" ? "end" : value.horizontal === "center" || value.horizontal === "template" ? "center" : "start";
      image.style.alignSelf = value.vertical === "bottom" ? "end" : value.vertical === "middle" || value.vertical === "template" ? "center" : "start";
      image.style.transform = `translate(${value.offsetX / 2}px, ${value.offsetY / 2}px) scale(${value.scale / 100})`;
      image.style.transformOrigin = `${value.horizontal === "right" ? "right" : value.horizontal === "center" ? "center" : "left"} ${value.vertical === "bottom" ? "bottom" : value.vertical === "middle" ? "center" : "top"}`;
    }
    persistDraft();
  };
  // 切模板：先把当前这套存进 drafts，再载入目标模板自己的值
  const activateTab = (key: string) => {
    if (!tabButtons.length) return;
    if (key === currentKey) return;
    persistDraft();
    currentKey = key;
    const draft = drafts[key] ? documentAssetPlacementValue(drafts[key]) : documentAssetPlacementValue();
    const x = qs<HTMLInputElement>(`#${prefix}PlacementOffsetX`);
    const y = qs<HTMLInputElement>(`#${prefix}PlacementOffsetY`);
    const scale = qs<HTMLInputElement>(`#${prefix}PlacementScale`);
    const h = qs<HTMLInputElement>(`#${prefix}PlacementHorizontal`);
    const v = qs<HTMLInputElement>(`#${prefix}PlacementVertical`);
    if (x) x.value = String(draft.offsetX);
    if (y) y.value = String(draft.offsetY);
    if (scale) scale.value = String(draft.scale);
    if (h) h.value = draft.horizontal;
    if (v) v.value = draft.vertical;
    tabButtons.forEach((button) => {
      const active = button.dataset.placementTabKey === key;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    const excel = tabButtons.find((button) => button.dataset.placementTabKey === key)?.dataset.placementTabExcel === "1";
    // 九宫格是 Excel 模板的坐标系，定制B 的锚点固定在模板角上，对它没有意义
    const anchor = qs<HTMLElement>(`[data-placement-anchor="${prefix}"]`);
    if (anchor) anchor.hidden = !excel;
    const hint = qs<HTMLElement>(`[data-placement-tab-hint-text="${prefix}"]`);
    const hintText = tabButtons.find((button) => button.dataset.placementTabKey === key)?.dataset.placementTabHint;
    if (hint && hintText) hint.textContent = hintText;
    update();
  };
  // 两行调节器：第一行上下左右（单击 2px，Shift 10px，按住连续移动），第二行缩小/放大（5%）。
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const nudge = (dx: number, dy: number, step: number) => {
    const x = qs<HTMLInputElement>(`#${prefix}PlacementOffsetX`);
    const y = qs<HTMLInputElement>(`#${prefix}PlacementOffsetY`);
    if (x) x.value = String(clamp((Number(x.value) || 0) + dx * step, -200, 200));
    if (y) y.value = String(clamp((Number(y.value) || 0) + dy * step, -200, 200));
    update();
  };
  const zoom = (delta: number) => {
    const scale = qs<HTMLInputElement>(`#${prefix}PlacementScale`);
    if (scale) scale.value = String(clamp((Number(scale.value) || 100) + delta, 50, 150));
    update();
  };
  qsa<HTMLButtonElement>(`[data-placement-nudge-dir="${prefix}"]`).forEach((button) => {
    const dx = Number(button.dataset.nudgeX || 0);
    const dy = Number(button.dataset.nudgeY || 0);
    let holdTimer = 0;
    let repeatTimer = 0;
    let held = false;
    const stop = () => {
      window.clearTimeout(holdTimer);
      window.clearInterval(repeatTimer);
    };
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      held = false;
      holdTimer = window.setTimeout(() => {
        held = true;
        nudge(dx, dy, 2);
        repeatTimer = window.setInterval(() => nudge(dx, dy, 2), 90);
      }, 420);
    });
    button.addEventListener("click", (event) => {
      if (held) { held = false; return; }
      nudge(dx, dy, event.shiftKey ? 10 : 2);
    });
    button.addEventListener("pointerup", stop);
    button.addEventListener("pointerleave", stop);
    button.addEventListener("pointercancel", stop);
  });
  qsa<HTMLButtonElement>(`[data-placement-zoom="${prefix}"]`).forEach((button) => {
    button.addEventListener("click", () => zoom(Number(button.dataset.zoom || 0)));
  });
  qsa<HTMLButtonElement>(`[data-placement-position="${prefix}"]`).forEach((button) => button.addEventListener("click", () => {
    const [horizontal, vertical] = String(button.dataset.placementKey || "left-top").split("-");
    const h = qs<HTMLInputElement>(`#${prefix}PlacementHorizontal`);
    const v = qs<HTMLInputElement>(`#${prefix}PlacementVertical`);
    if (h) h.value = horizontal;
    if (v) v.value = vertical;
    qsa<HTMLButtonElement>(`[data-placement-position="${prefix}"], [data-placement-template="${prefix}"]`).forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    update();
  }));
  qsa<HTMLButtonElement>(`[data-placement-template="${prefix}"]`).forEach((button) => button.addEventListener("click", () => {
    const h = qs<HTMLInputElement>(`#${prefix}PlacementHorizontal`);
    const v = qs<HTMLInputElement>(`#${prefix}PlacementVertical`);
    if (h) h.value = "template";
    if (v) v.value = "template";
    qsa<HTMLButtonElement>(`[data-placement-position="${prefix}"], [data-placement-template="${prefix}"]`).forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    update();
  }));
  qs<HTMLButtonElement>(`[data-placement-reset="${prefix}"]`)?.addEventListener("click", () => {
    const h = qs<HTMLInputElement>(`#${prefix}PlacementHorizontal`);
    const v = qs<HTMLInputElement>(`#${prefix}PlacementVertical`);
    const x = qs<HTMLInputElement>(`#${prefix}PlacementOffsetX`);
    const y = qs<HTMLInputElement>(`#${prefix}PlacementOffsetY`);
    const scale = qs<HTMLInputElement>(`#${prefix}PlacementScale`);
    if (h) h.value = "template";
    if (v) v.value = "template";
    if (x) x.value = "0";
    if (y) y.value = "0";
    if (scale) scale.value = "100";
    qsa<HTMLButtonElement>(`[data-placement-position="${prefix}"], [data-placement-template="${prefix}"]`).forEach((item) => item.classList.remove("active"));
    qs<HTMLButtonElement>(`[data-placement-template="${prefix}"]`)?.classList.add("active");
    update();
  });
  qsa<HTMLInputElement>(`#${prefix}PlacementOffsetX, #${prefix}PlacementOffsetY, #${prefix}PlacementScale`).forEach((input) => input.addEventListener("input", update));
  tabButtons.forEach((button) => button.addEventListener("click", () => activateTab(button.dataset.placementTabKey || "")));
  // 初始页签是第一个模板：定制B 走九宫格以外的坐标，先把锚点区收起来
  if (tabButtons.length) {
    const first = tabButtons[0];
    const anchor = qs<HTMLElement>(`[data-placement-anchor="${prefix}"]`);
    if (anchor) anchor.hidden = first.dataset.placementTabExcel !== "1";
  }
  qs<HTMLInputElement>(fileInputSelector)?.addEventListener("change", (event) => {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    const preview = qs<HTMLElement>(`[data-placement-preview="${prefix}"]`);
    if (!file || !preview) return;
    let image = qs<HTMLImageElement>(`[data-placement-preview-image="${prefix}"]`);
    if (!image) {
      image = document.createElement("img");
      image.dataset.placementPreviewImage = prefix;
      image.alt = "";
      preview.querySelector("i")?.remove();
      preview.append(image);
    }
    const reader = new FileReader();
    reader.onload = () => { if (image) { image.src = String(reader.result || ""); update(); } };
    reader.readAsDataURL(file);
  });
  update();
}

function sellerRuleList(value: string, upperCase = false) {
  return [...new Set(value.split(/[,，;；\n]/u).map((item) => upperCase ? item.trim().toUpperCase() : item.trim()).filter(Boolean))];
}

function documentAssetChips(item: { isDefault?: boolean; enabled?: boolean }) {
  return [
    item.isDefault ? `<span class="da-chip is-default">默认</span>` : "",
    item.enabled === false ? `<span class="da-chip is-off">已停用</span>` : ""
  ].filter(Boolean).join("");
}

function documentAssetCard(input: { thumbHtml: string; name: string; chips: string; lines: string[]; editAttr: string; editId: string }) {
  const lines = input.lines.filter(Boolean)
    .map((line, index) => `<p class="${index === 0 ? "da-sub" : "da-rule"}" title="${escapeHtml(line)}">${escapeHtml(line)}</p>`)
    .join("");
  return `<article class="da-card">
    <div class="da-thumb">${input.thumbHtml}</div>
    <div class="da-info"><div class="da-title"><b>${escapeHtml(input.name)}</b>${input.chips}</div>${lines}</div>
    <button class="da-edit" type="button" data-${input.editAttr}="${escapeHtml(input.editId)}">编辑</button>
  </article>`;
}

function documentAssetPanel(input: { mark: string; title: string; count: number; addId: string; addLabel: string; emptyTitle: string; emptyHint: string; cards: string }) {
  return `<section class="da-panel">
    <header class="da-panel-head">
      <span class="da-panel-mark" aria-hidden="true">${input.mark}</span>
      <h3>${input.title}</h3>
      <span class="da-panel-count">${input.count}</span>
      <button class="da-add" type="button" id="${input.addId}">＋ ${input.addLabel}</button>
    </header>
    <div class="da-list">${input.cards || `<div class="da-empty"><i>＋</i><b>${input.emptyTitle}</b><small>${input.emptyHint}</small></div>`}</div>
  </section>`;
}

function documentAssetList(assets: DocumentAssetsResponse) {
  return `<div class="da-board">
    ${documentAssetPanel({
      mark: "卖", title: "卖方公司", count: assets.letterheads.length, addId: "documentAssetAddLetterhead", addLabel: "新增卖方公司",
      emptyTitle: "尚未维护卖方公司", emptyHint: "新增签约主体后，开单时可按国家、币种自动套用抬头与银行资料",
      cards: assets.letterheads.map((item) => documentAssetCard({
        thumbHtml: item.logoUrl ? `<img src="${escapeHtml(item.logoUrl)}" alt="">` : `<span>卖方</span>`,
        name: item.name, chips: documentAssetChips(item), lines: [item.companyName, sellerProfileRuleText(item)],
        editAttr: "edit-letterhead", editId: item.id
      })).join("")
    })}
    ${documentAssetPanel({
      mark: "章", title: "印章", count: assets.stamps.length, addId: "documentAssetAddStamp", addLabel: "新增印章",
      emptyTitle: "尚未维护印章", emptyHint: "上传透明 PNG 印章后，可在单据上指定盖章位置",
      cards: assets.stamps.map((item) => documentAssetCard({
        thumbHtml: `<img src="${escapeHtml(item.imageUrl)}" alt="">`,
        name: item.name, chips: documentAssetChips(item), lines: [item.isDefault ? "默认用于新单据" : "可选印章"],
        editAttr: "edit-stamp", editId: item.id
      })).join("")
    })}
    ${documentAssetPanel({
      mark: "签", title: "签名", count: assets.signatures.length, addId: "documentAssetAddSignature", addLabel: "新增签名",
      emptyTitle: "尚未维护签名", emptyHint: "上传手写签名图后，可在单据签署栏自动落位",
      cards: assets.signatures.map((item) => documentAssetCard({
        thumbHtml: `<img src="${escapeHtml(item.imageUrl)}" alt="">`,
        name: item.name, chips: documentAssetChips(item), lines: [[item.signerName, item.signerTitle].filter(Boolean).join(" · ")],
        editAttr: "edit-signature", editId: item.id
      })).join("")
    })}
  </div>`;
}

export function openDocumentAssetManager(assets: DocumentAssetsResponse) {
  openModal("卖方公司与单据资产", documentAssetList(assets), `<button class="btn" data-modal-close>关闭</button>`, { modalClass: "document-asset-manager-modal" });
  const description = qs<HTMLElement>("#modalDescription");
  if (description) description.textContent = "维护卖方签约主体、印章与签名，开单时按客户国家与币种自动匹配";
  const refresh = async () => {
    const next = await api<DocumentAssetsResponse>("/api/document-assets");
    state.documentAssets = next;
    renderSellerProfilesInDefaults(next);
    openDocumentAssetManager(next);
  };
  const openLetterhead = (asset?: DocumentLetterhead) => {
    const documentTypes: TradeDocument["type"][] = ["PI", "CI", "PO", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS", "CUSTOMS"];
    // 每个模板各记一套 Logo 位置与大小：没单独调过的模板先沿用通用值（打开就与现在看到的一致）
    const logoTemplateSlots: DocumentLogoPlacementSlot[] = DOCUMENT_LOGO_TEMPLATE_SLOTS.map((slot) => ({
      ...slot,
      placement: slot.key ? (asset?.logoPlacements?.[slot.key] || asset?.logoPlacement) : asset?.logoPlacement
    }));
    openModal(asset ? "编辑卖方公司" : "新增卖方公司", `<div class="form-grid document-asset-form">
      <div class="form-field"><label>档案名称</label><input id="assetLetterheadName" value="${escapeHtml(asset?.name || "")}" placeholder="如：香港签约主体"></div>
      <div class="form-field"><label>公司英文全称</label><input id="assetLetterheadCompany" value="${escapeHtml(asset?.companyName || "")}"></div>
      <div class="form-field"><label>卖方联系人</label><input id="assetLetterheadContact" value="${escapeHtml(asset?.contact || "")}"></div>
      <div class="form-field"><label>税号 / 注册号</label><input id="assetLetterheadTaxNo" value="${escapeHtml(asset?.taxNo || "")}"></div>
      <div class="form-field full"><label>英文地址</label><textarea id="assetLetterheadAddress">${escapeHtml(asset?.address || "")}</textarea></div>
      <div class="form-field"><label>电话</label><input id="assetLetterheadPhone" value="${escapeHtml(asset?.phone || "")}"></div>
      <div class="form-field"><label>邮箱</label><input id="assetLetterheadEmail" value="${escapeHtml(asset?.email || "")}"></div>
      <div class="form-field"><label>网站</label><input id="assetLetterheadWebsite" value="${escapeHtml(asset?.website || "")}"></div>
      <div class="form-field"><label>Logo</label><input id="assetLetterheadLogo" type="file" accept="image/png,image/jpeg"><input id="assetLetterheadLogoUrl" type="hidden" value="${escapeHtml(asset?.logoUrl || "")}"></div>
      <div class="form-field full">${documentAssetPlacementFields("assetLetterhead", "Logo ", logoTemplateSlots[0]?.placement, asset?.logoUrl, "同一张 Logo 在 PI / PO 里各记一套位置与大小，切换上方模板分别调节", logoTemplateSlots)}</div>
      <div class="form-field full"><label>银行资料</label><textarea id="assetLetterheadBank">${escapeHtml(asset?.bankInfo || "")}</textarea></div>
      <div class="form-field full seller-match-rules"><label><span>适用客户国家</span><input id="assetLetterheadCountries" value="${escapeHtml((asset?.matchCountries || []).join(", "))}" placeholder="美国, 德国；留空表示不限"></label><label><span>适用币种</span><input id="assetLetterheadCurrencies" value="${escapeHtml((asset?.matchCurrencies || []).join(", "))}" placeholder="USD, EUR；留空表示不限"></label><label><span>匹配优先级</span><input id="assetLetterheadPriority" type="number" min="0" max="100" value="${asset?.matchPriority || 0}"></label></div>
      <div class="form-field full"><label>适用单据类型</label><div class="seller-document-types">${documentTypes.map((type) => `<label><input type="checkbox" data-seller-document-type="${type}" ${(asset?.matchDocumentTypes || []).includes(type) ? "checked" : ""}>${escapeHtml(documentTypeLabel(type))}</label>`).join("")}</div><small>全部不选表示适用于所有单据</small></div>
      <div class="form-field"><label>该公司默认印章</label><select id="assetLetterheadStamp"><option value="">不指定</option>${assets.stamps.filter((item) => item.enabled).map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === asset?.stampId ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></div>
      <div class="form-field"><label>该公司默认签名</label><select id="assetLetterheadSignature"><option value="">不指定</option>${assets.signatures.filter((item) => item.enabled).map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === asset?.signatureId ? "selected" : ""}>${escapeHtml(item.name)}</option>`).join("")}</select></div>
      <label class="check-row"><input id="assetLetterheadDefault" type="checkbox" ${asset?.isDefault ? "checked" : ""}>设为默认卖方公司</label>
      <label class="check-row"><input id="assetLetterheadEnabled" type="checkbox" ${asset?.enabled === false ? "" : "checked"}>启用</label>
    </div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveDocumentLetterhead">保存卖方公司</button>`);
    qs<HTMLElement>("#appModal .modal")?.classList.add("document-asset-editor-modal");
    qs<HTMLButtonElement>("#saveDocumentLetterhead")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      setButtonPending(button, true, "保存卖方公司", "保存中");
      try {
        const file = qs<HTMLInputElement>("#assetLetterheadLogo")?.files?.[0];
        const logoUrl = file ? (await uploadDocumentImage(file, "letterhead-logo")).imageUrl : qs<HTMLInputElement>("#assetLetterheadLogoUrl")?.value || "";
        await api("/api/document-assets/letterheads", { method: "POST", body: JSON.stringify({
          id: asset?.id, name: qs<HTMLInputElement>("#assetLetterheadName")?.value.trim(), companyName: qs<HTMLInputElement>("#assetLetterheadCompany")?.value.trim(),
          address: qs<HTMLTextAreaElement>("#assetLetterheadAddress")?.value.trim(), contact: qs<HTMLInputElement>("#assetLetterheadContact")?.value.trim(), taxNo: qs<HTMLInputElement>("#assetLetterheadTaxNo")?.value.trim(), phone: qs<HTMLInputElement>("#assetLetterheadPhone")?.value.trim(), email: qs<HTMLInputElement>("#assetLetterheadEmail")?.value.trim(), website: qs<HTMLInputElement>("#assetLetterheadWebsite")?.value.trim(), bankInfo: qs<HTMLTextAreaElement>("#assetLetterheadBank")?.value.trim(), logoUrl, ...readDocumentLetterheadLogoPlacements("assetLetterhead"),
          matchCountries: sellerRuleList(qs<HTMLInputElement>("#assetLetterheadCountries")?.value || ""), matchCurrencies: sellerRuleList(qs<HTMLInputElement>("#assetLetterheadCurrencies")?.value || "", true), matchDocumentTypes: qsa<HTMLInputElement>("[data-seller-document-type]:checked").map((input) => input.dataset.sellerDocumentType).filter((type): type is TradeDocument["type"] => Boolean(type)), matchPriority: Number(qs<HTMLInputElement>("#assetLetterheadPriority")?.value || 0), stampId: qs<HTMLSelectElement>("#assetLetterheadStamp")?.value || "", signatureId: qs<HTMLSelectElement>("#assetLetterheadSignature")?.value || "",
          isDefault: Boolean(qs<HTMLInputElement>("#assetLetterheadDefault")?.checked), enabled: Boolean(qs<HTMLInputElement>("#assetLetterheadEnabled")?.checked)
        }) });
        await refresh();
      } catch (error) { toast(error instanceof Error ? error.message : "卖方公司保存失败", "error"); setButtonPending(button, false, "保存卖方公司", "保存中"); }
    });
    bindDocumentAssetPlacement("assetLetterhead", "#assetLetterheadLogo");
  };
  const openStamp = (asset?: DocumentStamp) => {
    openModal(asset ? "编辑印章" : "新增印章", `<div class="form-grid document-asset-form"><div class="form-field"><label>印章名称</label><input id="assetStampName" value="${escapeHtml(asset?.name || "")}" placeholder="如：英文合同章"></div><div class="form-field"><label>透明 PNG 印章</label><input id="assetStampImage" type="file" accept="image/png,image/jpeg"><input id="assetStampImageUrl" type="hidden" value="${escapeHtml(asset?.imageUrl || "")}"></div><div class="form-field full">${documentAssetPlacementFields("assetStamp", "公章 ", asset?.placement, asset?.imageUrl)}</div><label class="check-row"><input id="assetStampDefault" type="checkbox" ${asset?.isDefault ? "checked" : ""}>设为默认印章</label><label class="check-row"><input id="assetStampEnabled" type="checkbox" ${asset?.enabled === false ? "" : "checked"}>启用</label></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveDocumentStamp">保存印章</button>`);
    qs<HTMLElement>("#appModal .modal")?.classList.add("document-asset-editor-modal");
    qs<HTMLButtonElement>("#saveDocumentStamp")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      setButtonPending(button, true, "保存印章", "保存中");
      try {
        const file = qs<HTMLInputElement>("#assetStampImage")?.files?.[0];
        const imageUrl = file ? (await uploadDocumentImage(file, "stamp")).imageUrl : qs<HTMLInputElement>("#assetStampImageUrl")?.value || "";
        await api("/api/document-assets/stamps", { method: "POST", body: JSON.stringify({ id: asset?.id, name: qs<HTMLInputElement>("#assetStampName")?.value.trim(), imageUrl, placement: readDocumentAssetPlacement("assetStamp"), isDefault: Boolean(qs<HTMLInputElement>("#assetStampDefault")?.checked), enabled: Boolean(qs<HTMLInputElement>("#assetStampEnabled")?.checked) }) });
        await refresh();
      } catch (error) { toast(error instanceof Error ? error.message : "印章保存失败", "error"); setButtonPending(button, false, "保存印章", "保存中"); }
    });
    bindDocumentAssetPlacement("assetStamp", "#assetStampImage");
  };
  const openSignature = (asset?: DocumentSignature) => {
    openModal(asset ? "编辑签名" : "新增签名", `<div class="form-grid document-asset-form"><div class="form-field"><label>资产名称</label><input id="assetSignatureName" value="${escapeHtml(asset?.name || "")}" placeholder="如：销售总监英文签名"></div><div class="form-field"><label>签署人</label><input id="assetSignatureSigner" value="${escapeHtml(asset?.signerName || "")}"></div><div class="form-field"><label>职务</label><input id="assetSignatureTitle" value="${escapeHtml(asset?.signerTitle || "")}"></div><div class="form-field"><label>透明 PNG / JPEG</label><input id="assetSignatureImage" type="file" accept="image/png,image/jpeg"><input id="assetSignatureImageUrl" type="hidden" value="${escapeHtml(asset?.imageUrl || "")}"></div><label class="check-row"><input id="assetSignatureDefault" type="checkbox" ${asset?.isDefault ? "checked" : ""}>设为默认签名</label><label class="check-row"><input id="assetSignatureEnabled" type="checkbox" ${asset?.enabled === false ? "" : "checked"}>启用</label></div>`, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveDocumentSignature">保存签名</button>`);
    qs<HTMLButtonElement>("#saveDocumentSignature")?.addEventListener("click", async (event) => {
      const button = event.currentTarget as HTMLButtonElement;
      setButtonPending(button, true, "保存签名", "保存中");
      try {
        const file = qs<HTMLInputElement>("#assetSignatureImage")?.files?.[0];
        const imageUrl = file ? (await uploadDocumentImage(file, "signature")).imageUrl : qs<HTMLInputElement>("#assetSignatureImageUrl")?.value || "";
        await api("/api/document-assets/signatures", { method: "POST", body: JSON.stringify({ id: asset?.id, name: qs<HTMLInputElement>("#assetSignatureName")?.value.trim(), signerName: qs<HTMLInputElement>("#assetSignatureSigner")?.value.trim(), signerTitle: qs<HTMLInputElement>("#assetSignatureTitle")?.value.trim(), imageUrl, isDefault: Boolean(qs<HTMLInputElement>("#assetSignatureDefault")?.checked), enabled: Boolean(qs<HTMLInputElement>("#assetSignatureEnabled")?.checked) }) });
        await refresh();
      } catch (error) { toast(error instanceof Error ? error.message : "签名保存失败", "error"); setButtonPending(button, false, "保存签名", "保存中"); }
    });
  };
  qs<HTMLButtonElement>("#documentAssetAddLetterhead")?.addEventListener("click", () => openLetterhead());
  qs<HTMLButtonElement>("#documentAssetAddStamp")?.addEventListener("click", () => openStamp());
  qs<HTMLButtonElement>("#documentAssetAddSignature")?.addEventListener("click", () => openSignature());
  qsa<HTMLButtonElement>("[data-edit-letterhead]").forEach((button) => button.addEventListener("click", () => openLetterhead(assets.letterheads.find((item) => item.id === button.dataset.editLetterhead))));
  qsa<HTMLButtonElement>("[data-edit-stamp]").forEach((button) => button.addEventListener("click", () => openStamp(assets.stamps.find((item) => item.id === button.dataset.editStamp))));
  qsa<HTMLButtonElement>("[data-edit-signature]").forEach((button) => button.addEventListener("click", () => openSignature(assets.signatures.find((item) => item.id === button.dataset.editSignature))));
}

export function documentLetterheadFor(document: TradeDocument) {
  if (!document.letterheadId) return undefined;
  const selected = state.documentAssets.letterheads.find((item) => item.id === document.letterheadId);
  if (!selected) return undefined;
  const seller = (document.seller || "").trim();
  if (!seller) return selected;
  if (companyNamesMatch(selected.companyName || "", seller)) return selected;
  return state.documentAssets.letterheads.find((item) => item.enabled && companyNamesMatch(item.companyName || "", seller));
}

export function documentLogoFor(document: TradeDocument) {
  const letterhead = documentLetterheadFor(document);
  if (letterhead) return letterhead.logoUrl || "";
  const snapshot = document.letterheadSnapshot;
  if (!snapshot) return "";
  return companyNamesMatch(snapshot.companyName || "", document.seller) ? (snapshot.logoUrl || "") : "";
}
