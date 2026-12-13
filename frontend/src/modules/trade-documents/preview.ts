/**
 * 外贸单证 · 预览与 PDF 导出
 *
 * 由 trade-documents.ts 逐字拆出：只搬位置，未改任何实现。
 * 对外入口见同目录 index.ts（导出面与拆分前完全一致）。
 */
import { saveTradeDocument, state } from "../../prototype-api";
import { type ImportExportJob, type TradeDocument } from "../models";
import { badge, escapeHtml, qs } from "../shared";
import { api, toast } from "../ui";
import { collectDocumentDefaultProfile, companyNamesMatch } from "./defaults";
import { DOC_PINNED_TEMPLATE_STYLES, DOC_THEMES, activeTradeDocument, collectDocumentDraft, docLabel, docTemplateLabel, docTypeTitle, documentDraftHasChanges, documentHasItemImages, documentItemDisplayName, documentItemImageCell, documentItemImageUrl, documentStatusText, documentTotal, formatDocumentMoney, formatDocumentTableMoney, renderJobs, renderTradeDocuments, saveLockedDocumentDraftAsRevision, syncCustomCCoverageHint } from "./editor";
import { documentLetterheadFor, documentLogoFor, documentLogoPlacementFor, documentLogoPlacementStyle, syncDocumentLogoInline } from "./assets";

export function renderDocumentDefaultsPreview(profile = collectDocumentDefaultProfile()) {
  const box = qs<HTMLElement>("#documentDefaultsPreview");
  if (!box) return;
  const selectedLetterhead = state.documentAssets.letterheads.find((item) => item.id === profile.letterheadId);
  // 档案和填的卖方公司不是同一家时，不拿它的 Logo / 公司名来凑
  const letterhead = selectedLetterhead && companyNamesMatch(selectedLetterhead.companyName || "", profile.seller || "") ? selectedLetterhead : undefined;
  const stamp = state.documentAssets.stamps.find((item) => item.id === profile.stampId);
  const signature = state.documentAssets.signatures.find((item) => item.id === profile.signatureId);
  const contact = [profile.sellerContact, profile.sellerPhone, profile.sellerEmail].filter(Boolean).join(" · ");
  // 色块兜底文字也取自卖方公司名，不再硬编码系统缩写（以前没有卖方时会印出 "GJ"）。
  const fallbackMark = [...(profile.seller || letterhead?.companyName || "").trim()].slice(0, 2).join("").toUpperCase();
  const mark = [...(profile.brandMarkText || "").trim()].slice(0, 8).join("").toUpperCase() || fallbackMark;
  box.innerHTML = `<div class="document-default-preview-sheet"><header><div class="document-default-preview-brand"><span class="document-default-preview-mark">${escapeHtml(mark)}</span><div>${letterhead?.logoUrl ? `<img src="${escapeHtml(letterhead.logoUrl)}" alt="" style="width:74px;height:30px;object-fit:contain;object-position:left center;">` : ""}<b>${escapeHtml(profile.seller || letterhead?.companyName || "未配置公司名称")}</b><span>${escapeHtml(profile.sellerAddress || letterhead?.address || "公司地址将在此显示")}</span></div></div><small>${escapeHtml(profile.language)} · ${escapeHtml(docTemplateLabel(profile.templateStyle))}</small></header><p>${escapeHtml(contact || "联系人、电话、邮箱")}${profile.sellerWebsite ? `<br>${escapeHtml(profile.sellerWebsite)}` : ""}${profile.sellerTaxNo ? `<br>Tax No. ${escapeHtml(profile.sellerTaxNo)}` : ""}</p><dl><div><dt>Currency</dt><dd>${escapeHtml(profile.currency)}</dd></div><div><dt>Incoterm</dt><dd>${escapeHtml(profile.incoterm)}</dd></div><div><dt>Shipping</dt><dd>${escapeHtml(profile.shippingMethod)}</dd></div><div><dt>Port</dt><dd>${escapeHtml(profile.portLoading || "-")}</dd></div></dl><p>${escapeHtml(profile.paymentTerm || "付款条款未配置")}</p><p>${escapeHtml(profile.bankInfo ? `Bank: ${profile.bankInfo}` : "银行资料未配置")}</p><div class="document-default-preview-assets">${stamp ? `<img src="${escapeHtml(stamp.imageUrl)}" alt="印章">` : ""}${signature ? `<img data-signature src="${escapeHtml(signature.imageUrl)}" alt="签名">` : ""}${!stamp && !signature ? `<small>当前未选择印章与签名</small>` : ""}</div></div>`;
}

export const CUSTOM_C_COVERED_TYPES = ["QUOTATION", "PI", "CONTRACT", "CI", "MARKS"];

export function renderDocumentPreview(document: TradeDocument) {
  // 一行式 Logo 调节器跟预览同源：预览画哪套值，这里就显示哪套（放在早返回之前保证每种模板都同步）
  syncDocumentLogoInline(document);
  syncCustomCCoverageHint(document);
  const preview = qs<HTMLElement>("#documentPreview");
  if (!preview) return;

  // 报关资料使用专门预览
  if (document.type === "CUSTOMS") {
    renderCustomsDocumentPreview(document, preview);
    return;
  }

  if (document.type === "PI" && document.templateStyle === "longtec") {
    renderLongtecPiPreview(document, preview);
    return;
  }

  // 定制C（湛蓝制式）：报价单 / 形式发票 / 销售合同 / 商业发票 共用一套骨架
  if (document.templateStyle === "custom-c" && ["QUOTATION", "PI", "CONTRACT", "CI"].includes(document.type)) {
    renderCustomCDocumentPreview(document, preview);
    return;
  }

  if (document.templateStyle === "custom-c" && document.type === "MARKS") {
    renderCustomCMarksPreview(document, preview);
    return;
  }

  if (document.type === "MARKS") {
    renderCustomCMarksPreview(document, preview);
    return;
  }

  if (document.type === "PI" && document.templateStyle === "custom-b") {
    renderCustomBPiPreview(document, preview);
    return;
  }

  if (document.type === "PO" && document.templateStyle === "custom-b") {
    renderCustomBPoPreview(document, preview);
    return;
  }

  const lang = document.language || "EN";
  const isRTL = lang === "AR";
  // 定制C 的样式只覆盖它自己那五类单据；PO / PL / COO / SHIPPING 套定制C 会把通用版式压坏
  // （表格被 794px 容器挤成竖排、页脚被 overflow:hidden 截断），这些类型退回经典版式渲染。
  const genericStyle = document.templateStyle === "custom-c" ? "classic" : document.templateStyle;
  const theme = DOC_THEMES[genericStyle] || DOC_THEMES.rose;
  const total = documentTotal(document);
  const totalWeight = document.items.reduce((s, i) => s + (i.weightKg || 0), 0);
  const totalPkgs = document.items.reduce((s, i) => s + (i.packageCount || 0), 0);
  const title = docTypeTitle(document);

  preview.className = `doc-paper ${genericStyle}`;
  preview.style.setProperty("--doc-primary", theme.primary);
  preview.style.setProperty("--doc-light", theme.light);
  preview.style.setProperty("--doc-text", theme.text);
  preview.dir = isRTL ? "rtl" : "ltr";

  // 不同单据类型的表格列
  const showPrices = !["PL", "COO", "SHIPPING", "MARKS"].includes(document.type);
  const showWeight = ["PL", "CI", "CUSTOMS", "COO", "SHIPPING", "MARKS"].includes(document.type);
  const showOrigin = ["CI", "COO", "CUSTOMS"].includes(document.type);
  const showMaterial = document.items.some((item) => Boolean(item.material?.trim()));
  const showFinish = document.items.some((item) => Boolean(item.finish?.trim()));

  let itemsTable = "";
  if (document.type === "SHIPPING") {
    // 装运通知 - 信函格式
    itemsTable = `
      <div style="margin:24px 0;padding:16px;border:1px solid ${theme.primary};border-radius:8px;background:${theme.light};">
        <p style="margin:4px 0;"><b>${docLabel(document,"vessel")}:</b> ${escapeHtml(document.shippingMethod || "—")}</p>
        <p style="margin:4px 0;"><b>${docLabel(document,"blNo")}:</b> ${escapeHtml(document.number)}</p>
        <p style="margin:4px 0;"><b>${docLabel(document,"portLoading")}:</b> ${escapeHtml(document.portLoading || "—")}</p>
        <p style="margin:4px 0;"><b>${docLabel(document,"portDischarge")}:</b> ${escapeHtml(document.portDischarge || "—")}</p>
        <p style="margin:4px 0;"><b>${docLabel(document,"date")}:</b> ${escapeHtml(document.issueDate)}</p>
      </div>
      <p style="margin:16px 0;font-size:14px;color:${theme.text};">${docLabel(document,"weArePleased")}</p>`;
  } else if (document.type === "COO") {
    // 原产地证 - 网格声明格式
    itemsTable = `
      <div style="margin:20px 0;padding:20px;border:2px solid ${theme.primary};border-radius:8px;text-align:center;">
        <p style="font-size:15px;line-height:1.8;color:${theme.text};">${docLabel(document,"thisIsToCertify")} <b>${escapeHtml(document.seller)}</b>.</p>
      </div>`;
  } else if (document.type === "CONTRACT") {
    // 销售合同 - 条款格式
    itemsTable = `
      <div style="margin:16px 0;padding:16px;border-radius:8px;background:${theme.light};">
        <h3 style="color:${theme.primary};margin:0 0 8px;font-size:14px;">${docLabel(document,"terms")}</h3>
        <ol style="margin:0;padding-${isRTL?"right":"left"}:20px;font-size:13px;line-height:1.8;color:${theme.text};">
          <li>${docLabel(document,"payment")}: ${escapeHtml(document.paymentTerm || "—")}</li>
          <li>${docLabel(document,"shipment")}: ${escapeHtml(document.shippingMethod || "—")}</li>
          <li>${docLabel(document,"incoterm")}: ${escapeHtml(document.incoterm || "—")}</li>
          <li>${docLabel(document,"validity")}: ${escapeHtml(document.validityDate || "—")}</li>
          <li>${escapeHtml(document.notes || docLabel(document,"terms"))}</li>
        </ol>
      </div>`;
  }

  // 通用商品明细表格
  if (document.type !== "SHIPPING" && document.type !== "COO") {
    const showItemImages = documentHasItemImages(document);
    let cols = showItemImages ? `<th>${docLabel(document,"image")}</th>` : "";
    cols += `<th>#</th><th>${docLabel(document,"description")}</th><th>${docLabel(document,"model")}</th>`;
    if (showMaterial) cols += `<th>Material</th>`;
    if (showFinish) cols += `<th>Finish</th>`;
    if (document.type !== "CONTRACT") cols += `<th>${docLabel(document,"hsCode")}</th>`;
    cols += `<th>${docLabel(document,"qty")}</th>`;
    if (showWeight) cols += `<th>${docLabel(document,"weight")}</th><th>${docLabel(document,"pkgs")}</th>`;
    if (showOrigin) cols += `<th>${docLabel(document,"origin")}</th>`;
    if (showPrices) cols += `<th>${docLabel(document,"unitPrice")}</th><th>${docLabel(document,"amount")}</th>`;

    // 列宽必须按「这次真正渲染出来的列」逐列给。CSS 里那套按单据类型写死的 grid 模板，
    // 一旦实际列数变多（明细带图、或明细里出现 Material/Finish），多出来的单元格就会掉到
    // 下一行，整张表当场错位（CI 的 Amount 跑到第二行、Origin 被压成竖排就是这么来的）。
    const columnWeights = document.type === "PL"
      ? { number: ".45fr", desc: "3fr", model: "1.3fr", hs: "1.1fr", qty: ".8fr", weight: "1fr", pkgs: ".9fr", origin: ".8fr", price: "1fr", amount: "1.1fr" }
      : document.type === "CONTRACT"
        ? { number: ".5fr", desc: "3.5fr", model: "1.5fr", hs: "1fr", qty: "1fr", weight: "1.2fr", pkgs: "1.3fr", origin: ".8fr", price: "1.2fr", amount: "1.3fr" }
        : document.type === "CI"
          ? { number: ".45fr", desc: "2.7fr", model: "1.15fr", hs: ".9fr", qty: ".75fr", weight: ".85fr", pkgs: ".75fr", origin: ".75fr", price: ".9fr", amount: "1fr" }
          : { number: ".45fr", desc: "3.1fr", model: "1.7fr", hs: "1.1fr", qty: ".8fr", weight: "1.2fr", pkgs: "1.2fr", origin: ".8fr", price: "1fr", amount: "1.1fr" };
    const itemGridTemplate: string[] = [];
    if (showItemImages) itemGridTemplate.push("44px");
    itemGridTemplate.push(columnWeights.number, columnWeights.desc, columnWeights.model);
    if (showMaterial) itemGridTemplate.push(".9fr");
    if (showFinish) itemGridTemplate.push(".9fr");
    if (document.type !== "CONTRACT") itemGridTemplate.push(columnWeights.hs);
    itemGridTemplate.push(columnWeights.qty);
    if (showWeight) itemGridTemplate.push(columnWeights.weight, columnWeights.pkgs);
    if (showOrigin) itemGridTemplate.push(columnWeights.origin);
    if (showPrices) itemGridTemplate.push(columnWeights.price, columnWeights.amount);

    itemsTable += `
      <table class="doc-items-table ${document.type.toLowerCase()}${showItemImages ? " has-item-images" : ""}" style="width:100%;border-collapse:collapse;font-size:13px;--doc-item-cols:${itemGridTemplate.map((width) => (width.includes("fr") ? `minmax(0, ${width})` : width)).join(" ")};">
        <thead><tr style="background:${theme.primary};color:#fff;">${cols}</tr></thead>
        <tbody>${document.items.map((item, index) => {
          let row = `<tr style="border-bottom:1px solid #e5e7eb;">`;
          if (showItemImages) row += documentItemImageCell(document, item);
          row += `<td style="padding:8px;text-align:center;">${index + 1}</td>`;
          row += `<td style="padding:8px;">${escapeHtml(documentItemDisplayName(document, item))}</td>`;
          row += `<td style="padding:8px;">${escapeHtml(item.model)}</td>`;
          if (showMaterial) row += `<td style="padding:8px;">${escapeHtml(item.material || "")}</td>`;
          if (showFinish) row += `<td style="padding:8px;">${escapeHtml(item.finish || "")}</td>`;
          if (document.type !== "CONTRACT") row += `<td style="padding:8px;">${escapeHtml(item.hsCode)}</td>`;
          row += `<td style="padding:8px;text-align:center;">${item.quantity} ${escapeHtml(item.unit)}</td>`;
          if (showWeight) row += `<td style="padding:8px;text-align:center;">${item.weightKg} kg</td><td style="padding:8px;text-align:center;">${item.packageCount}</td>`;
          if (showOrigin) row += `<td style="padding:8px;text-align:center;">${escapeHtml(item.originCountry)}</td>`;
          if (showPrices) row += `<td style="padding:8px;text-align:right;">${formatDocumentTableMoney(item.unitPrice)}</td><td style="padding:8px;text-align:right;">${formatDocumentTableMoney(item.quantity * item.unitPrice)}</td>`;
          row += `</tr>`;
          return row;
        }).join("")}</tbody>
      </table>`;
  }

  // 合同签字区
  let signArea = "";
  if (document.type === "CONTRACT") {
    signArea = `
      <div style="display:flex;justify-content:space-between;margin-top:32px;gap:24px;">
        <div style="flex:1;">
          <p style="border-top:1px solid ${theme.primary};padding-top:8px;font-size:13px;color:${theme.text};">${docLabel(document,"sellerSign")}</p>
          <p style="font-size:12px;color:#999;margin-top:4px;">${escapeHtml(document.seller)}</p>
        </div>
        <div style="flex:1;">
          <p style="border-top:1px solid ${theme.primary};padding-top:8px;font-size:13px;color:${theme.text};">${docLabel(document,"buyerSign")}</p>
          <p style="font-size:12px;color:#999;margin-top:4px;">${escapeHtml(document.buyer)}</p>
        </div>
      </div>`;
  } else if (document.type === "QUOTATION") {
    // 报价单 - 报价条款 + 双签字(报价方/客户确认)
    signArea = `
      <div class="doc-quote-terms" style="margin-top:20px;padding:16px;border-radius:8px;background:${theme.light};border:1px solid ${theme.primary}33;">
        <h3 style="color:${theme.primary};margin:0 0 8px;font-size:14px;">${docLabel(document,"quoteTerms")}</h3>
        <p style="margin:0;font-size:13px;line-height:1.7;color:${theme.text};">${escapeHtml(document.notes || docLabel(document,"priceSubjectToChange"))}</p>
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:28px;gap:24px;">
        <div style="flex:1;">
          <p style="border-top:1px solid ${theme.primary};padding-top:8px;font-size:13px;color:${theme.text};">${docLabel(document,"quotedBy")}</p>
          <p style="font-size:12px;color:#999;margin-top:4px;">${escapeHtml(document.seller)}</p>
        </div>
        <div style="flex:1;">
          <p style="border-top:1px solid ${theme.primary};padding-top:8px;font-size:13px;color:${theme.text};">${docLabel(document,"acceptedBy")}</p>
          <p style="font-size:12px;color:#999;margin-top:4px;">${escapeHtml(document.buyer)}</p>
        </div>
      </div>`;
  } else {
    signArea = `
      <div class="doc-sign">
        <div class="doc-block"><h3 style="color:${theme.primary};">${docLabel(document,"bankNotes")}</h3><p>${escapeHtml(document.bankInfo)}</p><p>${escapeHtml(document.notes)}</p></div>
        <div class="doc-stamp" style="color:${theme.primary};border-color:${theme.primary};">${docLabel(document,"authorized")}</div>
      </div>`;
  }

  const brandMarkText = [...(document.brandMarkText || "").trim()].slice(0, 8).join("").toUpperCase() || [...(document.seller || "GJ").trim()].slice(0, 2).join("").toUpperCase() || "GJ";
  const brandMarkClass = [...brandMarkText].length > 4 ? " is-long" : [...brandMarkText].length > 2 ? " is-medium" : "";
  preview.innerHTML = `
    <div class="doc-print-head">
      <div class="doc-letterhead">
        <div class="doc-logo-mark${brandMarkClass}" style="background:${theme.primary};">${escapeHtml(brandMarkText)}</div>
        <div>
          <b>${escapeHtml(document.seller)}</b>
          <small>${escapeHtml(document.sellerAddress)}</small>
        </div>
      </div>
      <div class="doc-number-box">
        <p><b>${document.type === "QUOTATION" ? docLabel(document,"quoteNumber") : docLabel(document,"no")}</b> ${escapeHtml(document.number)}</p>
        <p><b>${docLabel(document,"date")}</b> ${escapeHtml(document.issueDate)}</p>
        ${document.type === "QUOTATION" && document.revision > 0 ? `<p><b>${docLabel(document,"revisionLabel")}</b> ${document.revision}</p>` : ""}
        ${showPrices ? `<p><b>${docLabel(document,"currency")}</b> ${escapeHtml(document.currency)}</p>` : ""}
      </div>
    </div>
    <div class="doc-title-band" style="background:${theme.light};border-${isRTL?"right":"left"}:4px solid ${theme.primary};">
      <h2 style="color:${theme.primary};">${title}</h2>
      <p>${escapeHtml(document.title)}</p>
    </div>
    <div class="doc-print-grid">
      <div class="doc-block"><h3 style="color:${theme.primary};">${docLabel(document,"seller")}</h3><p><b>${escapeHtml(document.seller)}</b></p><p>${escapeHtml(document.sellerAddress)}</p></div>
      <div class="doc-block"><h3 style="color:${theme.primary};">${docLabel(document,"buyer")}</h3><p><b>${escapeHtml(document.buyer)}</b></p><p>${escapeHtml(document.buyerAddress)}</p><p>${escapeHtml(document.buyerContact)}</p></div>
    </div>
    <div class="doc-terms">
      <div class="doc-term"><span>${docLabel(document,"incoterm")}</span><b>${escapeHtml(document.incoterm)}</b></div>
      <div class="doc-term"><span>${docLabel(document,"payment")}</span><b>${escapeHtml(document.paymentTerm)}</b></div>
      <div class="doc-term"><span>${docLabel(document,"shipment")}</span><b>${escapeHtml(document.shippingMethod)}</b></div>
      <div class="doc-term"><span>${docLabel(document,"validity")}</span><b>${escapeHtml(document.validityDate || "—")}</b></div>
      <div class="doc-term"><span>${docLabel(document,"portLoading")}</span><b>${escapeHtml(document.portLoading)}</b></div>
      <div class="doc-term"><span>${docLabel(document,"portDischarge")}</span><b>${escapeHtml(document.portDischarge || "—")}</b></div>
    </div>
    ${document.type === "QUOTATION" ? `
    <div style="margin:16px 0;padding:12px 20px;border-radius:8px;background:${theme.light};border:1px solid ${theme.primary};display:flex;align-items:center;gap:12px;">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="${theme.primary}" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
      <span style="font-size:14px;color:${theme.primary};font-weight:600;">${docLabel(document,"quoteValidUntil")}:</span>
      <span style="font-size:14px;color:${theme.text};font-weight:700;">${escapeHtml(document.validityDate || "—")}</span>
    </div>` : ""}
    ${itemsTable}
    ${showPrices ? `<div class="doc-total" style="border-top:2px solid ${theme.primary};"><span>${docLabel(document,"totalAmount")}</span><b style="color:${theme.primary};">${formatDocumentMoney(total, document.currency)}</b></div>` : (showWeight ? `<div class="doc-total" style="border-top:2px solid ${theme.primary};"><span>${docLabel(document,"totalWeight")}</span><b>${totalWeight} kg</b></div><div class="doc-total"><span>${docLabel(document,"totalPackages")}</span><b>${totalPkgs}</b></div>` : "")}
    ${signArea}
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `${document.type} · ${document.number} · ${showPrices ? formatDocumentMoney(total, document.currency) : (totalWeight + " kg")}`;
}

function formatLongtecDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return value || "—";
  const months = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "Jun.", "Jul.", "Aug.", "Sep.", "Oct.", "Nov.", "Dec."];
  return `${Number(match[3])}, ${months[Number(match[2]) - 1] || match[2]} ${match[1]}`;
}

function formatLongtecMoney(value: number, currency = "USD") {
  const fractionDigits = Number.isInteger(value) ? 0 : 2;
  return `${currency} ${value.toLocaleString("en-US", { minimumFractionDigits: fractionDigits, maximumFractionDigits: 2 })}`;
}

function renderLongtecPiPreview(document: TradeDocument, preview: HTMLElement) {
  const total = documentTotal(document);
  const productItems = document.items.filter((item) => item.lineType !== "shipping_cost");
  const shippingItems = document.items.filter((item) => item.lineType === "shipping_cost");
  const subtotal = productItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
  const lang = document.language || "EN";
  const isRTL = lang === "AR";
  const labels: Record<string, Record<string, string>> = {
    EN: { buyer: "Buyer", seller: "Seller", date: "Date", no: "NO", item: "Item", description: "Description", unitPrice: "Unit Price", quantity: "Quantity", amount: "Amount", totalPayment: "Total payment", priceTerms: "Price terms", delivery: "Delivery / Shipment", paymentTerms: "Payment Terms", validity: "Validity", remark: "Remark", subTotal: "Sub-Total", vat: "Total VAT", totalOrder: "Total Order", signedBy: "Signed by", bankDetails: "Bank details" },
    ES: { buyer: "Comprador", seller: "Vendedor", date: "Fecha", no: "Nº", item: "Artículo", description: "Descripción", unitPrice: "Precio unitario", quantity: "Cantidad", amount: "Importe", totalPayment: "Pago total", priceTerms: "Términos de precio", delivery: "Entrega / Envío", paymentTerms: "Condiciones de pago", validity: "Validez", remark: "Observación", subTotal: "Subtotal", vat: "IVA total", totalOrder: "Pedido total", signedBy: "Firmado por", bankDetails: "Datos bancarios" },
    RU: { buyer: "Покупатель", seller: "Продавец", date: "Дата", no: "№", item: "Позиция", description: "Описание", unitPrice: "Цена за ед.", quantity: "Количество", amount: "Сумма", totalPayment: "Итого к оплате", priceTerms: "Условия цены", delivery: "Доставка / Отгрузка", paymentTerms: "Условия оплаты", validity: "Срок действия", remark: "Примечание", subTotal: "Подытог", vat: "Общий НДС", totalOrder: "Итого заказа", signedBy: "Подписано", bankDetails: "Банковские реквизиты" },
    AR: { buyer: "المشتري", seller: "البائع", date: "التاريخ", no: "الرقم", item: "البند", description: "الوصف", unitPrice: "سعر الوحدة", quantity: "الكمية", amount: "المبلغ", totalPayment: "إجمالي الدفع", priceTerms: "شروط السعر", delivery: "التسليم / الشحن", paymentTerms: "شروط الدفع", validity: "الصلاحية", remark: "ملاحظة", subTotal: "المجموع الفرعي", vat: "إجمالي الضريبة", totalOrder: "إجمالي الطلب", signedBy: "موقّع من", bankDetails: "تفاصيل البنك" },
    ZH: { buyer: "买方", seller: "卖方", date: "日期", no: "编号", item: "项目", description: "描述", unitPrice: "单价", quantity: "数量", amount: "金额", totalPayment: "总付款", priceTerms: "价格条款", delivery: "交付 / 运输", paymentTerms: "付款条款", validity: "有效期", remark: "备注", subTotal: "小计", vat: "增值税合计", totalOrder: "订单总额", signedBy: "签字人", bankDetails: "银行信息" }
  };
  const label = (key: string, fallback = key) => labels[lang]?.[key] || labels.EN[key] || fallback;
  const themeId = qs<HTMLSelectElement>("#docThemeInput")?.value || "rose";
  const theme = DOC_THEMES[themeId] || DOC_THEMES.rose;
  const accent = themeId === "longtec" ? "#111111" : theme.primary;
  const title = docTypeTitle(document).toUpperCase();
  // 顶部抬头优先取左侧选中的卖方公司档案（letterhead）的英文全称
  const headerLetterhead = documentLetterheadFor(document);
  const headerCompany = headerLetterhead?.companyName || document.seller || "—";
  const sellerContact = [document.sellerContact, document.sellerPhone, document.sellerEmail, document.sellerWebsite].filter(Boolean).join(" · ");
  const delivery = [document.shippingMethod, document.portLoading && `${label("portLoading", "From")}: ${document.portLoading}`, document.portDischarge && `${label("portDischarge", "To")}: ${document.portDischarge}`].filter(Boolean).join(" · ");
  const showItemImages = documentHasItemImages(document);
  const itemRows = productItems.map((item) => {
    const description = [item.model, item.material, item.finish, item.hsCode && `HS ${item.hsCode}`].filter(Boolean).join(" · ") || "—";
    return `<tr>${showItemImages ? documentItemImageCell(document, item, 40) : ""}<td>${escapeHtml(item.product || "—")}</td><td>${escapeHtml(description)}</td><td class="money">${formatLongtecMoney(Number(item.unitPrice || 0), document.currency)}</td><td class="quantity">${escapeHtml(String(item.quantity || 0))} ${escapeHtml(item.unit || "")}</td><td class="money">${formatLongtecMoney(Number(item.quantity || 0) * Number(item.unitPrice || 0), document.currency)}</td></tr>`;
  }).join("");
  const shippingRows = shippingItems.map((item) => `<tr><td colspan="${showItemImages ? 5 : 4}" class="longtec-summary-label">${escapeHtml(documentItemDisplayName(document, item) || label("shippingCost", "Shipping Cost"))}</td><td class="money">${formatLongtecMoney(Number(item.quantity || 0) * Number(item.unitPrice || 0), document.currency)}</td></tr>`).join("");
  const terms = [
    [label("priceTerms"), document.incoterm],
    [label("delivery"), delivery],
    [label("paymentTerms"), document.paymentTerm],
    [label("validity"), document.validityDate]
  ].filter(([, value]) => value);
  const termsHtml = terms.map(([name, value]) => `<p><span>${escapeHtml(name)}:</span> ${escapeHtml(value || "")}</p>`).join("");
  const bankLines = document.bankInfo || "—";

  preview.className = "doc-paper longtec-pi";
  preview.style.setProperty("--doc-primary", accent);
  preview.style.setProperty("--doc-light", theme.light);
  preview.style.setProperty("--doc-text", "#111111");
  preview.style.setProperty("--longtec-accent", accent);
  preview.style.setProperty("--longtec-light", theme.light);
  preview.dir = isRTL ? "rtl" : "ltr";
  preview.innerHTML = `
    <header class="longtec-pi-header">
      <div class="longtec-pi-company">${escapeHtml(headerCompany)}</div>
      <div class="longtec-pi-rule"></div>
      <h2>${escapeHtml(title)}</h2>
      <div class="longtec-pi-meta"><p><b>${escapeHtml(label("date"))}:</b> ${escapeHtml(formatLongtecDate(document.issueDate))}</p><p><b>${escapeHtml(label("no"))}:</b> ${escapeHtml(document.number)}</p></div>
    </header>
    <section class="longtec-pi-parties">
      <div><h3>${escapeHtml(label("buyer"))}:</h3><b>${escapeHtml(document.buyer || "—")}</b><p>${escapeHtml(document.buyerAddress || "")}</p><p>${escapeHtml(document.buyerContact || "")}</p></div>
      <div><h3>${escapeHtml(label("seller"))}:</h3><b>${escapeHtml(document.seller || "—")}</b><p>${escapeHtml(document.sellerAddress || "")}</p><p>${escapeHtml(sellerContact)}</p></div>
    </section>
    <table class="longtec-pi-table${showItemImages ? " has-item-images" : ""}">
      <thead><tr>${showItemImages ? `<th style="width:46px;">${escapeHtml(label("image", "Image"))}</th>` : ""}<th>${escapeHtml(label("item"))}</th><th>${escapeHtml(label("description"))}</th><th>${escapeHtml(label("unitPrice"))}</th><th>${escapeHtml(label("quantity"))}</th><th>${escapeHtml(label("amount"))}</th></tr></thead>
      <tbody>${itemRows || `<tr><td colspan="${showItemImages ? 6 : 5}">—</td></tr>`}${shippingRows}<tr><td colspan="${showItemImages ? 5 : 4}" class="longtec-summary-label">${escapeHtml(label("totalPayment"))}</td><td class="money">${formatLongtecMoney(total, document.currency)}</td></tr></tbody>
    </table>
    <section class="longtec-pi-lower">
      <div class="longtec-pi-terms">${termsHtml}<p><span>${escapeHtml(label("remark"))}:</span> ${escapeHtml(document.notes || "—")}</p></div>
      <div class="longtec-pi-totals"><p><b>${escapeHtml(label("subTotal"))}:</b> ${formatLongtecMoney(subtotal + shippingItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0), document.currency)}</p><p><b>${escapeHtml(label("vat"))}:</b> ${formatLongtecMoney(0, document.currency)}</p><p><b>${escapeHtml(label("totalOrder"))}:</b> ${formatLongtecMoney(total, document.currency)}</p><div class="longtec-pi-sign"><b>${escapeHtml(label("signedBy"))}</b><span>${escapeHtml(document.sellerContact || document.seller || "—")}</span></div></div>
    </section>
    <section class="longtec-pi-bank"><h3>${escapeHtml(label("bankDetails"))}:</h3><p>${escapeHtml(bankLines)}</p></section>
  `;
  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `PI · ${document.number} · ${formatLongtecMoney(total, document.currency)}`;
}

const CUSTOM_B_PI_TEXT: Record<string, Record<string, string>> = {
  EN: {
    company: "Company", address: "Address", tell: "Tell", email: "E-mail", attn: "Attn", item: "Item",
    expiry: "Expiry", reference: "Reference", quoteNumber: "Quote Number", amount: "Amount",
    onBehalf: "For and on behalf of", authorized: "Authorized Signature(s)", noVat: "No VAT",
    totalNoVat: "TOTAL NO VAT", totalPrefix: "TOTAL", conditions: "Conditions", dispatchBy: "Dispatch by", terms: "Terms",
    termsIntro: "By accepting this quote you agree to the terms and conditions below:"
  },
  ZH: {
    company: "公司", address: "地址", tell: "电话", email: "邮箱", attn: "联系人", item: "项目",
    expiry: "有效期至", reference: "参考号", quoteNumber: "单据编号", amount: "金额",
    onBehalf: "代表签署", authorized: "授权签字", noVat: "无增值税",
    totalNoVat: "合计（不含增值税）", totalPrefix: "合计", conditions: "贸易条件", dispatchBy: "发运方式", terms: "条款",
    termsIntro: "接受本报价即表示同意以下条款与条件："
  },
  ES: {
    company: "Empresa", address: "Dirección", tell: "Tel.", email: "Correo", attn: "Atención", item: "Ítem",
    expiry: "Vence", reference: "Referencia", quoteNumber: "Nº de Documento", amount: "Importe",
    onBehalf: "En nombre de", authorized: "Firma autorizada", noVat: "Sin IVA",
    totalNoVat: "TOTAL SIN IVA", totalPrefix: "TOTAL", conditions: "Condiciones", dispatchBy: "Envío", terms: "Términos",
    termsIntro: "Al aceptar esta cotización usted acepta los términos y condiciones siguientes:"
  },
  RU: {
    company: "Компания", address: "Адрес", tell: "Тел.", email: "E-mail", attn: "Внимание", item: "Позиция",
    expiry: "Действует до", reference: "Референс", quoteNumber: "Номер документа", amount: "Сумма",
    onBehalf: "От имени", authorized: "Подпись", noVat: "Без НДС",
    totalNoVat: "ИТОГО БЕЗ НДС", totalPrefix: "ИТОГО", conditions: "Условия", dispatchBy: "Отправка", terms: "Условия",
    termsIntro: "Принимая данное предложение, вы соглашаетесь со следующими условиями:"
  },
  AR: {
    company: "الشركة", address: "العنوان", tell: "الهاتف", email: "البريد", attn: "عناية", item: "البند",
    expiry: "ينتهي في", reference: "المرجع", quoteNumber: "رقم المستند", amount: "المبلغ",
    onBehalf: "نيابة عن", authorized: "توقيع معتمد", noVat: "بدون ضريبة",
    totalNoVat: "الإجمالي بدون ضريبة", totalPrefix: "الإجمالي", conditions: "الشروط", dispatchBy: "الشحن", terms: "الشروط",
    termsIntro: "بقبولك هذا العرض فإنك توافق على الشروط والأحكام التالية:"
  }
};

function renderCustomBPiPreview(document: TradeDocument, preview: HTMLElement) {
  const total = documentTotal(document);
  const productItems = document.items.filter((item) => item.lineType !== "shipping_cost");
  const shippingItems = document.items.filter((item) => item.lineType === "shipping_cost");
  const isRTL = (document.language || "EN") === "AR";
  const lang = document.language || "EN";
  const T = (key: string) => (CUSTOM_B_PI_TEXT[lang] || CUSTOM_B_PI_TEXT.EN)[key] || CUSTOM_B_PI_TEXT.EN[key] || key;
  const L = (key: string) => docLabel(document, key);
  const money = (value: number) => formatLongtecMoney(value, document.currency);

  const letterhead = documentLetterheadFor(document);
  // 已经选了卖方档案时，Logo 只认这份档案（档案没上传就是没有），
  // 否则换档案后还会沿用上一家的 logo；没选档案的老单据才回落到保存时的快照。
  const logoUrl = documentLogoFor(document);
  const company = document.seller || letterhead?.companyName || document.letterheadSnapshot?.companyName || "—";
  const brandText = [...(document.brandMarkText || document.seller || "").trim()].slice(0, 14).join("").toUpperCase() || "—";
  // 「卖方公司」里为定制B · PI 单独调好的位置与大小在这里生效（没调过沿用通用值，未调整时默认版式不变）
  const logoStyle = documentLogoPlacementStyle(documentLogoPlacementFor(letterhead, document.letterheadSnapshot, "PI"), "right");
  const logoHtml = logoUrl
    ? `<img class="cb-logo-image" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(company)}"${logoStyle}>`
    : `<span class="cb-logo-text"${logoStyle}>${escapeHtml(brandText)}</span>`;

  const stamp = state.documentAssets.stamps.find((item) => item.id === document.stampId);
  const signature = state.documentAssets.signatures.find((item) => item.id === document.signatureId);

  // 参考 PI 的抬头固定五行（Company / Address / Tell / E-mail / Attn）：
  // 值为空也保留标签行 —— 行高固定，下面的明细表才能落在与参考件相同的纵向位置。
  // 买方只有一个 buyerContact 字段，按内容拆成电话 / 邮箱 / 联系人。
  const buyerContact = document.buyerContact || "";
  const emailMatch = buyerContact.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const phoneMatch = buyerContact.match(/(?:\+|00)?\d[\d\s()-]{6,}\d/);
  const contactName = buyerContact
    .split(/[,;，；\n]/)
    .map((part) => part.trim())
    .find((part) => part && !part.includes("@") && !/^(?:\+|00)?\d[\d\s()-]{6,}\d$/.test(part)) || "";
  const partyRows: [string, string][] = [
    [T("company"), document.buyer || ""],
    [T("address"), document.buyerAddress || ""],
    [T("tell"), phoneMatch ? phoneMatch[0] : ""],
    [T("email"), emailMatch ? emailMatch[0] : ""],
    [T("attn"), contactName]
  ];

  // 参考件的表格只有横线：表头除 Item / Description 外全部右对齐，正文 9pt 常规字重。
  const showItemImages = documentHasItemImages(document);
  const itemRows = productItems.map((item, index) => {
    const spec = [item.model, item.material, item.finish, item.hsCode && `HS ${item.hsCode}`].filter(Boolean).join(" · ");
    return `<tr>
      ${showItemImages ? documentItemImageCell(document, item, 40) : ""}
      <td class="cbq-item-no">${escapeHtml(String(index + 1).padStart(3, "0"))}</td>
      <td class="cbq-desc">${escapeHtml(documentItemDisplayName(document, item) || "—")}${spec ? `<span>${escapeHtml(spec)}</span>` : ""}</td>
      <td class="cbq-money">${escapeHtml(`${Number(item.quantity || 0)}${item.unit ? ` ${item.unit}` : ""}`)}</td>
      <td class="cbq-money">${money(Number(item.unitPrice || 0))}</td>
      <td class="cbq-money cbq-vat">${escapeHtml(T("noVat"))}</td>
      <td class="cbq-money">${money(Number(item.quantity || 0) * Number(item.unitPrice || 0))}</td>
    </tr>`;
  }).join("");
  const shippingRows = shippingItems.map((item) => `<tr>
      ${showItemImages ? "<td></td>" : ""}
      <td class="cbq-item-no"></td>
      <td class="cbq-desc">${escapeHtml(documentItemDisplayName(document, item) || L("shippingCost"))}</td>
      <td class="cbq-money"></td>
      <td class="cbq-money"></td>
      <td class="cbq-money cbq-vat"></td>
      <td class="cbq-money">${money(Number(item.quantity || 0) * Number(item.unitPrice || 0))}</td>
    </tr>`).join("");
  const emptyRow = `<tr>${showItemImages ? "<td></td>" : ""}<td class="cbq-item-no"></td><td class="cbq-desc">—</td><td class="cbq-money"></td><td class="cbq-money"></td><td class="cbq-money cbq-vat"></td><td class="cbq-money"></td></tr>`;

  // 参考件的贸易条件压在最底部（Conditions / Payment / Dispatch by 三行紧凑排列），
  // 不跟银行信息混在一起。
  const conditionLines = [
    [T("conditions"), document.incoterm],
    [L("payment"), document.paymentTerm],
    [T("dispatchBy"), [document.shippingMethod, document.portLoading && `${L("portLoading")}: ${document.portLoading}`, document.portDischarge && `${L("portDischarge")}: ${document.portDischarge}`].filter(Boolean).join(" · ")]
  ].filter(([, value]) => value)
    .map(([label, value]) => `<p><b>${escapeHtml(String(label))}:</b> ${escapeHtml(String(value))}</p>`).join("");

  preview.className = "doc-paper custom-b-pi";
  preview.dir = isRTL ? "rtl" : "ltr";
  preview.innerHTML = `
    <div class="cbq-head">
      <header class="cbq-top"><div class="cbq-logo">${logoHtml}</div></header>
      <section class="cbq-body">
        <div class="cbq-left">
          <h1 class="cbq-title">${escapeHtml(docTypeTitle(document).toUpperCase())}</h1>
          <section class="cbq-party">
            ${partyRows.map(([label, value]) => `<p><b>${escapeHtml(label)}:</b><span>${escapeHtml(value)}</span></p>`).join("")}
          </section>
        </div>
        <div class="cbq-meta">
          <p><b>${escapeHtml(L("date"))}:</b><span>${escapeHtml(formatLongtecDate(document.issueDate))}</span></p>
          <p><b>${escapeHtml(T("expiry"))}:</b><span>${escapeHtml(document.validityDate ? formatLongtecDate(document.validityDate) : "")}</span></p>
          <p><b>${escapeHtml(T("quoteNumber"))}:</b><span>${escapeHtml(document.number || "")}</span></p>
          <p><b>${escapeHtml(T("reference"))}:</b><span></span></p>
        </div>
      </section>
    </div>
    <table class="cbq-table">
      <thead><tr>
        ${showItemImages ? `<th class="cbq-col-image">${escapeHtml(L("image"))}</th>` : ""}
        <th class="cbq-col-no">${escapeHtml(T("item"))}</th>
        <th class="cbq-col-desc">${escapeHtml(L("description"))}</th>
        <th class="cbq-col-qty">${escapeHtml(L("quantity"))}</th>
        <th class="cbq-col-price">${escapeHtml(L("unitPrice"))}</th>
        <th class="cbq-col-vat">${escapeHtml(L("vat"))}</th>
        <th class="cbq-col-amount">${escapeHtml(T("amount"))} ${escapeHtml(document.currency || "USD")}</th>
      </tr></thead>
      <tbody>${itemRows || emptyRow}${shippingRows}</tbody>
    </table>
    <section class="cbq-totals">
      <p><span>${escapeHtml(L("subTotal"))}</span><b>${money(total)}</b></p>
      <p><span>${escapeHtml(T("totalNoVat"))}</span><b>${money(total)}</b></p>
      <p><span>${escapeHtml(`${T("totalPrefix")} ${document.currency || "USD"}`)}</span><b>${money(total)}</b></p>
    </section>
    <h3 class="cbq-terms-title">${escapeHtml(T("terms"))}</h3>
    <section class="cbq-lower">
      <div class="cbq-terms">
        <p class="cbq-intro">${escapeHtml(T("termsIntro"))}</p>
        ${document.sellerWebsite ? `<p>${escapeHtml(document.sellerWebsite)}</p>` : ""}
        ${document.bankInfo ? `<p class="cbq-bank">${escapeHtml(document.bankInfo)}</p>` : ""}
        ${conditionLines ? `<div class="cbq-conditions">${conditionLines}</div>` : ""}
        ${document.notes ? `<p class="cbq-notes">${escapeHtml(document.notes)}</p>` : ""}
      </div>
      <div class="cbq-sign">
        <p class="cbq-sign-for">${escapeHtml(T("onBehalf"))}</p>
        <p class="cbq-sign-company">${escapeHtml(company)}</p>
        <div class="cbq-sign-rule">
          ${signature?.imageUrl ? `<img class="cbq-sign-image" src="${escapeHtml(signature.imageUrl)}" alt="${escapeHtml(signature.name || "signature")}">` : ""}
          ${stamp?.imageUrl ? `<img class="cbq-stamp-image" src="${escapeHtml(stamp.imageUrl)}" alt="${escapeHtml(stamp.name || "stamp")}">` : ""}
        </div>
        <p class="cbq-sign-caption">${escapeHtml(T("authorized"))}</p>
      </div>
    </section>
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `PI · ${document.number} · ${money(total)}`;
}

function renderCustomBPoPreview(document: TradeDocument, preview: HTMLElement) {
  const total = documentTotal(document);
  const productItems = document.items.filter((item) => item.lineType !== "shipping_cost");
  const shippingItems = document.items.filter((item) => item.lineType === "shipping_cost");
  const shippingTotal = shippingItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
  const isRTL = (document.language || "EN") === "AR";
  const money = (value: number) => formatLongtecMoney(value, document.currency);

  const letterhead = documentLetterheadFor(document);
  const logoUrl = documentLogoFor(document);
  const buyerCompany = document.buyer
    || letterhead?.companyName
    || document.letterheadSnapshot?.companyName
    || document.seller
    || "—";
  const buyerBrandText = [...(document.brandMarkText || buyerCompany || "").trim()].slice(0, 14).join("").toUpperCase() || "—";
  // 「卖方公司」里为定制B · PO 单独调好的位置与大小（PO 的 Logo 在左上角，锚点取 left）
  const logoStyle = documentLogoPlacementStyle(documentLogoPlacementFor(letterhead, document.letterheadSnapshot, "PO"), "left");
  const logoHtml = logoUrl
    ? `<img class="cb-logo-image" src="${escapeHtml(logoUrl)}" alt="${escapeHtml(buyerCompany)}"${logoStyle}>`
    : `<span class="cb-logo-text"${logoStyle}>${escapeHtml(buyerBrandText)}</span>`;

  const stamp = state.documentAssets.stamps.find((item) => item.id === document.stampId);
  const signature = state.documentAssets.signatures.find((item) => item.id === document.signatureId);

  const partyRow = (label: string, value: string) => `<div class="cbp-row"><span class="cbp-row-label">${escapeHtml(label)}</span><span class="cbp-row-value">${escapeHtml(value || "")}</span></div>`;

  const showItemImages = documentHasItemImages(document);
  const itemRows = productItems.map((item, index) => {
    const spec = [item.material, item.finish, item.hsCode && `HS ${item.hsCode}`].filter(Boolean).join(" · ");
    const itemNumber = item.model || item.hsCode || String(index + 1).padStart(2, "0");
    return `<tr>
      ${showItemImages ? documentItemImageCell(document, item, 40) : ""}
      <td class="cbp-item-no">${escapeHtml(itemNumber)}</td>
      <td><b>${escapeHtml(documentItemDisplayName(document, item) || "—")}</b>${spec ? `<span class="cbp-item-spec">${escapeHtml(spec)}</span>` : ""}</td>
      <td class="cbp-center">${escapeHtml(`${Number(item.quantity || 0)}${item.unit ? ` ${item.unit}` : ""}`)}</td>
      <td class="cbp-money">${money(Number(item.unitPrice || 0))}</td>
      <td class="cbp-money">${money(Number(item.quantity || 0) * Number(item.unitPrice || 0))}</td>
    </tr>`;
  }).join("");
  const emptyItemRow = `<tr>${showItemImages ? "<td></td>" : ""}<td class="cbp-item-no"></td><td class="cbp-item-empty">—</td><td class="cbp-center"></td><td class="cbp-money"></td><td class="cbp-money"></td></tr>`;

  const shipmentDate = document.validityDate ? formatLongtecDate(document.validityDate) : "";

  preview.className = "doc-paper custom-b-po";
  preview.dir = isRTL ? "rtl" : "ltr";
  preview.innerHTML = `
    <header class="cbp-head">
      <div class="cb-logo cbp-logo">${logoHtml}</div>
      <b class="cbp-company">${escapeHtml(buyerCompany)}</b>
    </header>
    <section class="cbp-title">
      <h1>${escapeHtml(docTypeTitle(document).toUpperCase())}</h1>
      <div class="cbp-meta">
        <p><b>Order Date:</b><span>${escapeHtml(formatLongtecDate(document.issueDate))}</span></p>
        <p><b>Shipment date:</b><span>${escapeHtml(shipmentDate)}</span></p>
        <p><b>P.O.#:</b><span>${escapeHtml(document.number || "—")}</span></p>
      </div>
    </section>
    <section class="cbp-parties">
      <div class="cbp-party">
        <h3>Vendor</h3>
        <div class="cbp-party-body">
          ${partyRow("Company:", document.seller || "")}
          ${partyRow("Address:", document.sellerAddress || "")}
          ${partyRow("Tel.:", document.sellerPhone || "")}
          ${partyRow("E-mail:", document.sellerEmail || "")}
          ${partyRow("Attn:", document.sellerContact || "")}
        </div>
      </div>
      <div class="cbp-party">
        <h3>Ship to</h3>
        <div class="cbp-party-body">
          ${partyRow("Company:", buyerCompany)}
          ${partyRow("Address:", document.buyerAddress || letterhead?.address || "")}
          ${partyRow("Tel.:", letterhead?.phone || "")}
          ${partyRow("E-mail:", letterhead?.email || "")}
          ${partyRow("Attn:", document.buyerContact || "")}
        </div>
      </div>
    </section>
    <table class="cbp-table cbp-terms-table">
      <thead><tr>
        <th>Condition</th>
        <th>Warranty</th>
        <th>Terms</th>
        <th>Payment Term</th>
        <th>Lead Time</th>
      </tr></thead>
      <tbody><tr>
        <td></td>
        <td></td>
        <td>${escapeHtml(document.incoterm || "")}</td>
        <td>${escapeHtml(document.paymentTerm || "")}</td>
        <td></td>
      </tr></tbody>
    </table>
    <table class="cbp-table cbp-items-table">
      <thead><tr>
        ${showItemImages ? `<th class="cbp-item-image">${escapeHtml(docLabel(document, "image"))}</th>` : ""}
        <th class="cbp-item-no">Item Number</th>
        <th>Description</th>
        <th class="cbp-center">Qty</th>
        <th class="cbp-money">Rate</th>
        <th class="cbp-money">Total Amount (${escapeHtml(document.currency || "USD")})</th>
      </tr></thead>
      <tbody>${itemRows || emptyItemRow}</tbody>
      <tfoot>
        <tr class="cbp-shipping-row">
          <td></td>
          <td colspan="${showItemImages ? 4 : 3}" class="cbp-center">Shipping Fee</td>
          <td class="cbp-money">${shippingTotal ? money(shippingTotal) : ""}</td>
        </tr>
        <tr class="cbp-total-row">
          <td colspan="${showItemImages ? 5 : 4}">Total</td>
          <td class="cbp-money">${money(total)}</td>
        </tr>
      </tfoot>
    </table>
    <section class="cbp-sign">
      <div class="cbp-sign-cell">
        <h4>Confirmed By: ${escapeHtml(buyerCompany)}</h4>
        <div class="cbp-sign-body">
          ${stamp?.imageUrl ? `<img class="cbp-stamp-image" src="${escapeHtml(stamp.imageUrl)}" alt="${escapeHtml(stamp.name || "stamp")}">` : ""}
        </div>
      </div>
      <div class="cbp-sign-cell">
        <h4>For and on behalf of:</h4>
        <div class="cbp-sign-body">
          ${signature?.imageUrl ? `<img class="cbp-sign-image" src="${escapeHtml(signature.imageUrl)}" alt="${escapeHtml(signature.name || "signature")}">` : ""}
        </div>
      </div>
    </section>
    <section class="cbp-legal">
      <h4>STANDARD PURCHASE ORDER TERMS AND CONDITIONS:</h4>
      <p>The following Standard Purchase Order Terms and Conditions ("Terms"), together with any Buyer specifications, Special Conditions, drawings, master agreement and riders, whether physically attached or incorporated by reference (collectively "Purchase Order") shall constitute the entire and exclusive agreement between Supplier and Buyer for Goods ("Goods"). In the event of a conflict, the order of precedence shall be the Special Conditions, the master agreement, and then these Standard Purchase Order Terms and Conditions.</p>
      <h5>CONDITION AND QUALITY:</h5>
      <p>1. For Brand NEW Goods must be genuine, by original equipment manufacturer, and be new sealed and unused, which shall be defined as, but not limited to, Goods that are not remarked, pulled, refurbished, or have surface blemishes, scratches, cracks, unoriginal markings on the body of the part, or have bent, deformed, retinned, redipped, tarnished, oxidized, burnt or missing leads. Date codes shall be within 2 years.</p>
      <p>For Clean Pull/Grade A: Goods must be genuine, by original equipment manufacturer, which shall be defined as, but not limited to, Goods that are not remarked, refurbished or re-labelled, and which may only show minor cosmetic marks from normal handling.</p>
      ${document.notes ? `<p class="cbp-legal-notes">${escapeHtml(document.notes)}</p>` : ""}
    </section>
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `PO · ${document.number} · ${money(total)}`;
}

const CUSTOM_C_TITLES: Record<string, string> = {
  QUOTATION: "QUOTATION",
  PI: "PROFORMA INVOICE",
  CONTRACT: "SALES CONTRACT",
  CI: "COMMERCIAL INVOICE",
  MARKS: "SHIPPING MARKS"
};

const CUSTOM_C_TEXT: Record<string, Record<string, string>> = {
  EN: {
    buyerCard: "BUYER", consigneeCard: "CONSIGNEE",
    date: "DATE", orderNo: "ORDER NO.", documentNo: "DOCUMENT NO.", purchaseRef: "PURCHASE REF.",
    rowCompany: "COMPANY NAME", rowName: "NAME", rowPhone: "PHONE", rowAddress: "ADDRESS", rowEmail: "EMAIL", rowTax: "TAX ID",
    thNo: "#", thDesc: "DESCRIPTION", thModel: "MODEL", thQty: "QTY.", thPrice: "UNIT PRICE", thAmount: "AMOUNT",
    paymentTerms: "PAYMENT TERMS", delivery: "DELIVERY",
    subtotal: "SUBTOTAL", freight: "FREIGHT", discount: "DISCOUNT", total: "TOTAL PAYABLE", deposit: "DEPOSIT", balance: "BALANCE",
    bankDetails: "BANK DETAILS", bankDemo: "DEMO DATA / 演示数据",
    sellerSignature: "SELLER SIGNATURE", buyerSignature: "BUYER",
    order: "ORDER", madeIn: "MADE IN CHINA", netWeight: "N.W.", grossWeight: "G.W.", measure: "MEAS",
    packagesNote: "{count} package(s) numbered in this shipment",
    draftMark: "DRAFT · 草稿", pendingMark: "PENDING · 待审批", rejectedMark: "REJECTED · 已驳回",
    sku: "SKU"
  },
  ZH: {
    buyerCard: "BUYER / 买方", consigneeCard: "CONSIGNEE / 收货方",
    date: "DATE / 日期", orderNo: "ORDER NO. / 订单号", documentNo: "DOCUMENT NO. / 单据编号", purchaseRef: "PURCHASE REF. / 采购参考",
    rowCompany: "COMPANY NAME / 公司名称", rowName: "NAME / 姓名", rowPhone: "PHONE / 电话", rowAddress: "ADDRESS / 地址", rowEmail: "EMAIL / 邮箱", rowTax: "TAX ID / 税号",
    thNo: "#", thDesc: "DESCRIPTION / 品名", thModel: "MODEL / 型号", thQty: "QTY. / 数量", thPrice: "UNIT PRICE / 单价", thAmount: "AMOUNT / 金额",
    paymentTerms: "PAYMENT TERMS / 付款条件", delivery: "DELIVERY / 交期",
    subtotal: "SUBTOTAL / 小计", freight: "FREIGHT / 运费", discount: "DISCOUNT / 折扣", total: "TOTAL PAYABLE / 应付合计", deposit: "DEPOSIT / 定金", balance: "BALANCE / 尾款",
    bankDetails: "BANK DETAILS / 银行信息", bankDemo: "DEMO DATA / 演示数据",
    sellerSignature: "SELLER SIGNATURE / 卖方签字", buyerSignature: "BUYER / 买方",
    order: "ORDER / 订单号", madeIn: "MADE IN CHINA / 中国制造", netWeight: "N.W. / 净重", grossWeight: "G.W. / 毛重", measure: "MEAS / 外尺寸",
    packagesNote: "整批 {count} 个实体包装件统一编号",
    draftMark: "DRAFT · 草稿", pendingMark: "PENDING · 待审批", rejectedMark: "REJECTED · 已驳回",
    sku: "SKU / 货号"
  }
};

function customCText(document: TradeDocument) {
  const table = CUSTOM_C_TEXT[document.language === "ZH" ? "ZH" : "EN"] || CUSTOM_C_TEXT.EN;
  return (key: string) => String(table[key] ?? CUSTOM_C_TEXT.EN[key] ?? key);
}

function customCMoney(value: number, currency: string) {
  return `${currency || "USD"} ${value.toFixed(2)}`;
}

function customCTotalMoney(value: number, currency: string) {
  return `${currency || "USD"} ${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function customCBankLines(bankInfo: string) {
  return (bankInfo || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const matched = /^([^:：]{2,60})[:：]\s*(.+)$/.exec(line);
      return matched
        ? { label: matched[1].trim(), value: matched[2].trim() }
        : { label: "", value: line };
    });
}

function customCLogoParts(text: string) {
  const value = (text || "").trim().toUpperCase();
  if (!value) return { head: "", tail: "" };
  const spaceAt = value.lastIndexOf(" ");
  if (spaceAt > 0 && spaceAt < value.length - 1) {
    return { head: value.slice(0, spaceAt), tail: value.slice(spaceAt + 1) };
  }
  const cut = Math.ceil([...value].length / 2);
  const chars = [...value];
  return { head: chars.slice(0, cut).join(""), tail: chars.slice(cut).join("") };
}

function customCLogoHtml(document: TradeDocument, logoUrl: string, brandText: string) {
  if (logoUrl) return `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(brandText || "logo")}">`;
  const parts = customCLogoParts(brandText);
  return `${escapeHtml(parts.head)}<span>${escapeHtml(parts.tail)}</span>`;
}

function customCWatermark(document: TradeDocument) {
  const T = customCText(document);
  if (document.status === "approved" || document.status === "exported") return "";
  const label = document.status === "pending_approval"
    ? T("pendingMark")
    : document.status === "rejected"
      ? T("rejectedMark")
      : document.status === "void"
        ? "VOID / 已作废"
        : T("draftMark");
  return `<div class="cc-watermark" style="--cc-wm-label: '${label.replace(/'/g, "\\'")}';"></div>`;
}

function renderCustomCDocumentPreview(document: TradeDocument, preview: HTMLElement) {
  const T = customCText(document);
  const extra = document.templateData || {};
  const currency = document.currency || "USD";
  const productItems = document.items.filter((item) => item.lineType !== "shipping_cost");
  const shippingItems = document.items.filter((item) => item.lineType === "shipping_cost");
  const subtotal = productItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
  const freight = shippingItems.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
  const discount = Math.max(0, Number(extra.discount || 0));
  const total = subtotal + freight - discount;
  const depositPercent = Math.max(0, Math.min(100, Number(extra.depositPercent || 0)));
  const deposit = total * depositPercent / 100;

  const letterhead = documentLetterheadFor(document);
  const logoUrl = documentLogoFor(document);
  const company = document.seller || letterhead?.companyName || document.letterheadSnapshot?.companyName || "—";
  const brandText = [...(document.brandMarkText || document.seller || "").trim()].slice(0, 8).join("") || "—";

  const headerContact = [document.sellerContact, document.sellerPhone, document.sellerEmail].filter(Boolean).join(" · ");
  const buyerRows: [string, string][] = [
    [T("rowCompany"), document.buyer || ""],
    [T("rowName"), document.buyerContact || ""],
    [T("rowPhone"), extra.buyerPhone || ""],
    [T("rowAddress"), document.buyerAddress || ""],
    [T("rowEmail"), extra.buyerEmail || ""],
    [T("rowTax"), extra.buyerTaxNo || ""]
  ];
  const consigneeRows: [string, string][] = [
    [T("rowCompany"), document.buyer || ""],
    [T("rowAddress"), extra.consigneeAddress || document.buyerAddress || ""]
  ];
  // 参考件的事实栏只用西文标签（DATA / PEDIDO Nº / DOCUMENT NO. / PURCHASE REF.），
  // 不做中英双语 —— 双语会把「DOCUMENT NO. / 单据编号」挤成两行。
  const factsRows: [string, string][] = [
    ["DATE", document.issueDate || ""],
    ["ORDER NO.", extra.orderNo || ""],
    ["DOCUMENT NO.", document.number || ""],
    ["PURCHASE REF.", extra.purchaseRef || ""]
  ];
  const detailRows = (rows: [string, string][]) => `
    <div class="cc-lines">${rows.map(([label, value]) => `<p><span>${escapeHtml(label)}</span><b>${escapeHtml(value || "—")}</b></p>`).join("")}</div>`;

  const showItemImages = documentHasItemImages(document);
  const itemRows = productItems.map((item, index) => {
    const sku = item.sku ? `<small>${escapeHtml(T("sku"))}: ${escapeHtml(item.sku)}</small>` : "";
    return `<tr>
      ${showItemImages ? documentItemImageCell(document, item, 40) : ""}
      <td class="cc-num">${index + 1}</td>
      <td><b>${escapeHtml(documentItemDisplayName(document, item) || "—")}</b>${sku}</td>
      <td>${escapeHtml(item.model || "—")}</td>
      <td>${escapeHtml(`${Number(item.quantity || 0)} ${item.unit || ""}`.trim())}</td>
      <td>${customCMoney(Number(item.unitPrice || 0), currency)}</td>
      <td>${customCMoney(Number(item.quantity || 0) * Number(item.unitPrice || 0), currency)}</td>
    </tr>`;
  }).join("");

  const deliveryLines = [
    extra.deliveryTime || "",
    [document.incoterm, document.portDischarge].filter(Boolean).join(" ")
  ].filter(Boolean).map((line) => escapeHtml(line)).join("<br>");

  const totalRows: string[] = [
    `<p><span>${escapeHtml(T("subtotal"))}</span><b>${customCTotalMoney(subtotal, currency)}</b></p>`
  ];
  if (freight > 0) totalRows.push(`<p><span>${escapeHtml(T("freight"))}</span><b>${customCTotalMoney(freight, currency)}</b></p>`);
  if (discount > 0) totalRows.push(`<p><span>${escapeHtml(T("discount"))}</span><b>−${customCTotalMoney(discount, currency)}</b></p>`);
  totalRows.push(`<p class="cc-grand"><span>${escapeHtml(T("total"))}</span><b>${customCTotalMoney(total, currency)}</b></p>`);
  if (depositPercent > 0) {
    totalRows.push(`<p><span>${escapeHtml(T("deposit"))}</span><b>${customCTotalMoney(deposit, currency)}</b></p>`);
    totalRows.push(`<p><span>${escapeHtml(T("balance"))}</span><b>${customCTotalMoney(total - deposit, currency)}</b></p>`);
  }

  const bankLines = customCBankLines(document.bankInfo);
  // 参考件只有形式发票带银行信息区，商用发票没有这一段
  const bankBlock = document.type !== "PI" ? "" : `
    <div class="cc-bank">
      <b>${escapeHtml(T("bankDetails"))}<em>${escapeHtml(T("bankDemo"))}</em></b>
      ${bankLines.length
        ? `<div class="cc-bank-lines">${bankLines.map((line) => line.label
          ? `<p><span>${escapeHtml(line.label)}</span><strong>${escapeHtml(line.value)}</strong></p>`
          : `<p class="is-wide"><strong>${escapeHtml(line.value)}</strong></p>`).join("")}</div>`
        : `<p class="cc-bank-text">${escapeHtml(document.bankInfo || "—")}</p>`}
    </div>`;

  const stamp = state.documentAssets.stamps.find((item) => item.id === document.stampId);
  const signature = state.documentAssets.signatures.find((item) => item.id === document.signatureId);
  const signImages = `${signature?.imageUrl ? `<img src="${escapeHtml(signature.imageUrl)}" alt="${escapeHtml(signature.name || "signature")}">` : ""}${stamp?.imageUrl ? `<img src="${escapeHtml(stamp.imageUrl)}" alt="${escapeHtml(stamp.name || "stamp")}">` : ""}`;

  preview.className = "doc-paper custom-c";
  preview.dir = document.language === "AR" ? "rtl" : "ltr";
  preview.style.setProperty("--cc-wm-mark", `'${brandText.replace(/'/g, "\\'")}'`);
  preview.innerHTML = `
    ${customCWatermark(document)}
    <div class="cc-head">
      <div class="cc-logo">${customCLogoHtml(document, logoUrl, brandText)}</div>
      <div>
        <b>${escapeHtml(company)}</b>
        ${document.sellerAddress ? `<p>${escapeHtml(document.sellerAddress)}</p>` : ""}
        ${headerContact ? `<p>${escapeHtml(headerContact)}</p>` : ""}
      </div>
    </div>
    <h1>${escapeHtml(CUSTOM_C_TITLES[document.type] || document.title || "DOCUMENT")}</h1>
    <div class="cc-meta${["PI", "CI"].includes(document.type) ? " is-three" : ""}">
      <div><span>${escapeHtml(T("buyerCard"))}</span>${detailRows(buyerRows)}</div>
      ${["PI", "CI"].includes(document.type) ? `<div><span>${escapeHtml(T("consigneeCard"))}</span>${detailRows(consigneeRows)}</div>` : ""}
      <div class="cc-facts"><span>${escapeHtml(T("documentNo"))}</span>${detailRows(factsRows)}</div>
    </div>
    <table class="cc-table">
      <thead><tr>
        ${showItemImages ? `<th class="cc-image">${escapeHtml(docLabel(document, "image"))}</th>` : ""}
        <th>${escapeHtml(T("thNo"))}</th>
        <th>${escapeHtml(T("thDesc"))}</th>
        <th>${escapeHtml(T("thModel"))}</th>
        <th>${escapeHtml(T("thQty"))}</th>
        <th>${escapeHtml(T("thPrice"))}</th>
        <th>${escapeHtml(T("thAmount"))}</th>
      </tr></thead>
      <tbody>${itemRows || `<tr class="cc-empty"><td colspan="${showItemImages ? 7 : 6}">—</td></tr>`}${shippingItems.map((item) => `<tr>
        ${showItemImages ? "<td></td>" : ""}
        <td class="cc-num"></td>
        <td><b>${escapeHtml(documentItemDisplayName(document, item) || docLabel(document, "shippingCost"))}</b></td>
        <td></td><td></td><td></td>
        <td>${customCMoney(Number(item.quantity || 0) * Number(item.unitPrice || 0), currency)}</td>
      </tr>`).join("")}</tbody>
    </table>
    <div class="cc-summary">
      <div class="cc-terms">
        <b>${escapeHtml(T("paymentTerms"))}</b>
        <p>${escapeHtml(document.paymentTerm || "—")}</p>
        <b>${escapeHtml(T("delivery"))}</b>
        <p>${deliveryLines || "—"}</p>
      </div>
      <div class="cc-totals">${totalRows.join("")}</div>
    </div>
    ${bankBlock}
    <div class="cc-sign">
      <div>${signImages}<span>${escapeHtml(T("sellerSignature"))}</span></div>
      <div><span>${escapeHtml(`${T("buyerSignature")}${document.buyerContact ? ` / ${document.buyerContact}` : ""}`)}</span></div>
    </div>
    <footer>
      <span>${escapeHtml(brandText)} · ${escapeHtml(document.number || "")} · v${document.revision || 1}</span>
      <span>Page 1 / 1</span>
    </footer>
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `${document.type} · ${document.number} · ${customCTotalMoney(total, currency)}`;
}

function renderCustomCMarksPreview(document: TradeDocument, preview: HTMLElement) {
  const T = customCText(document);
  const extra = document.templateData || {};
  const packages = (extra.packages || []).length
    ? extra.packages!
    : [{ id: "pkg_1", label: "", contents: "", model: "", netWeight: 0, grossWeight: 0, dimensions: "", destination: "" }];
  const total = packages.length;
  const letterhead = documentLetterheadFor(document);
  const logoUrl = documentLogoFor(document);
  const company = document.seller || letterhead?.companyName || document.letterheadSnapshot?.companyName || "—";
  const brandText = [...(document.brandMarkText || document.seller || "").trim()].slice(0, 8).join("") || "—";
  const headerContact = [document.sellerContact, document.sellerPhone, document.sellerEmail].filter(Boolean).join(" · ");
  const destination = (value?: string) => (value || document.portDischarge || "").toUpperCase();

  preview.className = "doc-paper custom-c";
  preview.dir = document.language === "AR" ? "rtl" : "ltr";
  preview.style.setProperty("--cc-wm-mark", `'${brandText.replace(/'/g, "\\'")}'`);
  preview.innerHTML = `
    ${customCWatermark(document)}
    <div class="cc-head">
      <div class="cc-logo">${customCLogoHtml(document, logoUrl, brandText)}</div>
      <div>
        <b>${escapeHtml(company)}</b>
        ${document.sellerAddress ? `<p>${escapeHtml(document.sellerAddress)}</p>` : ""}
        ${headerContact ? `<p>${escapeHtml(headerContact)}</p>` : ""}
      </div>
    </div>
    <h1>${escapeHtml(CUSTOM_C_TITLES.MARKS)}</h1>
    <p class="cc-marknote">${escapeHtml(T("packagesNote").replace("{count}", String(total)))}</p>
    <div class="cc-marks">
      ${packages.map((pkg, index) => `
        <div class="cc-mark">
          <div class="cc-logo">${customCLogoHtml(document, logoUrl, brandText)}</div>
          <h2>${escapeHtml(document.buyer || "—")}</h2>
          <p>ORDER: <b>${escapeHtml(extra.orderNo || document.number || "")}</b></p>
          <strong>${index + 1}/${total}</strong>
          <p>${escapeHtml(destination(pkg.destination) || "—")}</p>
          <hr>
          ${pkg.label || pkg.contents ? `<p><b>${escapeHtml(pkg.label || pkg.contents || "")}</b></p>` : ""}
          ${pkg.model ? `<p>${escapeHtml(pkg.model)}</p>` : ""}
          <p>${escapeHtml(`N.W. ${Number(pkg.netWeight || 0)} KGS · G.W. ${Number(pkg.grossWeight || 0)} KGS`)}</p>
          ${pkg.dimensions ? `<p dir="ltr">${escapeHtml(`MEAS: ${pkg.dimensions}`)}</p>` : ""}
          <div class="cc-mark-icons" style="display:flex;justify-content:center;gap:14px;margin:8px 0 4px;padding:6px 0;border-top:1px dashed #cbd5e1;color:#1e293b;" aria-label="ISO 物流操作图标">
            <span title="易碎 FRAGILE" style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;font-size:9px;font-weight:600;letter-spacing:0.04em;">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2h8l-1 7a5 5 0 0 1-10 0L8 2z"/><path d="M12 14v8"/><path d="M8 22h8"/><path d="M11 4l1.5 2.5L10.5 9"/></svg>
              <span>FRAGILE</span>
            </span>
            <span title="防潮 KEEP DRY" style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;font-size:9px;font-weight:600;letter-spacing:0.04em;">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12a10.06 10.06 0 0 0-20 0Z"/><path d="M12 12v8a2 2 0 0 0 4 0"/><path d="M12 2v1"/></svg>
              <span>KEEP DRY</span>
            </span>
            <span title="向上 THIS SIDE UP" style="display:inline-flex;flex-direction:column;align-items:center;gap:2px;font-size:9px;font-weight:600;letter-spacing:0.04em;">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 17V5"/><path d="M5 8l3-3 3 3"/><path d="M16 17V5"/><path d="M13 8l3-3 3 3"/><path d="M4 20h16"/></svg>
              <span>THIS SIDE UP</span>
            </span>
          </div>
          <h3>MADE IN CHINA</h3>
        </div>`).join("")}
    </div>
    <footer>
      <span>${escapeHtml(brandText)} · ${escapeHtml(document.number || "")} · v${document.revision || 1}</span>
      <span>Page 1 / 1</span>
    </footer>
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `MARKS · ${document.number} · ${total} 件`;
}

function applyMarksPageBreaks(scope: HTMLElement) {
  const PAGE = 1123;
  const grid = scope.querySelector<HTMLElement>(".cc-marks");
  if (!grid) return;
  const cards = [...grid.querySelectorAll<HTMLElement>(".cc-mark")];
  if (cards.length < 3) return;
  const rowGap = Number.parseFloat(getComputedStyle(grid).rowGap || "0") || 0;
  // 先按初始位置认出每一行的首张卡片，后面插入撑高块会让坐标整体下移，行身份不能变了再找
  const rows: HTMLElement[] = [];
  let lastTop = Number.NaN;
  for (const card of cards) {
    const top = card.getBoundingClientRect().top - scope.getBoundingClientRect().top;
    if (Number.isNaN(lastTop) || top - lastTop > 1) {
      rows.push(card);
      lastTop = top;
    }
  }
  for (const card of rows) {
    const box = card.getBoundingClientRect();
    const top = box.top - scope.getBoundingClientRect().top;
    const bottom = top + box.height;
    if (box.height >= PAGE) return;                       // 单张就超过一页，插什么也救不了
    const boundary = (Math.floor(top / PAGE) + 1) * PAGE;
    if (bottom <= boundary) continue;                     // 这一行没跨线
    const spacer = document.createElement("div");
    spacer.className = "cc-mark-pagebreak";
    spacer.style.gridColumn = "1 / -1";
    // 留 2px 余量：一页在 794px 宽下是 1122.9px，正好贴着边界会漏出上一张的下边框
    spacer.style.height = `${Math.max(0, boundary - top - rowGap + 2)}px`;
    card.parentElement?.insertBefore(spacer, card);
  }
  const footerPage = scope.querySelector<HTMLElement>(":scope > footer span:last-child");
  if (footerPage) {
    const pages = Math.max(1, Math.ceil((scope.getBoundingClientRect().height - 1) / PAGE));
    const footer = footerPage.closest("footer") as HTMLElement | null;
    // 页脚是绝对定位在纸尾的，多页时只有最后一页有；前面每页补一份，页码才不会只写 1/N
    for (let page = 1; footer && page < pages; page += 1) {
      const clone = footer.cloneNode(true) as HTMLElement;
      clone.classList.add("cc-footer-repeat");
      clone.style.top = `${page * PAGE - 26}px`;
      clone.style.bottom = "auto";
      const label = clone.querySelector("span:last-child");
      if (label) label.textContent = `Page ${page} / ${pages}`;
      scope.appendChild(clone);
    }
    footerPage.textContent = `Page ${pages} / ${pages}`;
  }
}

function renderCustomsDocumentPreview(document: TradeDocument, preview: HTMLElement) {
  const total = documentTotal(document);
  const totalWeight = document.items.reduce((sum, item) => sum + (item.weightKg || 0), 0);
  const totalPackages = document.items.reduce((sum, item) => sum + (item.packageCount || 0), 0);
  const lang = document.language || "EN";
  const isRTL = lang === "AR";
  const theme = DOC_THEMES[document.templateStyle] || DOC_THEMES.rose;
  const L = (k: string) => docLabel(document, k);
  const showMaterial = document.items.some((item) => Boolean(item.material?.trim()));
  const showFinish = document.items.some((item) => Boolean(item.finish?.trim()));
  const showItemImages = documentHasItemImages(document);
  const itemGridColumns = [
    ...(showItemImages ? ["46px"] : []),
    "34px", "minmax(0,1.8fr)", "minmax(0,.9fr)",
    ...(showMaterial ? ["minmax(0,.9fr)"] : []),
    ...(showFinish ? ["minmax(0,.9fr)"] : []),
    "minmax(0,1.05fr)", "minmax(0,.85fr)", "minmax(0,.9fr)",
    "minmax(0,1fr)", "minmax(0,.8fr)", "minmax(0,.75fr)", "minmax(0,.65fr)"
  ].join(" ");

  preview.className = `doc-paper customs-preview-modern ${document.templateStyle}`;
  preview.style.setProperty("--doc-primary", theme.primary);
  preview.style.setProperty("--doc-light", theme.light);
  preview.style.setProperty("--doc-text", theme.text);
  preview.dir = isRTL ? "rtl" : "ltr";

  preview.innerHTML = `
    <div class="customs-hero" style="background:${theme.light};border-${isRTL?"right":"left"}:4px solid ${theme.primary};">
      <div class="customs-hero-icon" style="color:${theme.primary};">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2"/>
          <path d="M3 9h18"/>
          <path d="M9 21V9"/>
        </svg>
      </div>
      <div class="customs-hero-content">
        <h2 style="color:${theme.primary};">${L("customsTitle")}</h2>
        <p>${L("customsSub")}</p>
      </div>
      <div class="customs-hero-badge">
        <span class="customs-status-badge" style="color:${theme.primary};background:${theme.light};">${documentStatusText(document.status)}</span>
      </div>
    </div>

    <div class="customs-meta-bar" style="border-color:${theme.primary}33;">
      <div class="customs-meta-item">
        <span class="meta-label">${L("no")}</span>
        <span class="meta-value">${escapeHtml(document.number)}</span>
      </div>
      <div class="customs-meta-item">
        <span class="meta-label">${L("exportDate")}</span>
        <span class="meta-value">${escapeHtml(document.issueDate)}</span>
      </div>
      <div class="customs-meta-item">
        <span class="meta-label">${L("totalAmount")}</span>
        <span class="meta-value highlight" style="color:${theme.primary};">${formatDocumentMoney(total, document.currency)}</span>
      </div>
    </div>

    <div class="customs-docs-grid">
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">📋</div>
        <div class="doc-card-name">${L("customsDecl")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">🔍</div>
        <div class="doc-card-name">${L("declElements")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">🧾</div>
        <div class="doc-card-name">${L("invoice")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">📦</div>
        <div class="doc-card-name">${L("packingListShort")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">📄</div>
        <div class="doc-card-name">${L("contractDoc")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">✍️</div>
        <div class="doc-card-name">${L("authorization")}</div>
      </div>
      <div class="customs-doc-card" style="border-color:${theme.primary}22;">
        <div class="doc-card-icon">📖</div>
        <div class="doc-card-name">${L("fillingGuide")}</div>
      </div>
    </div>

    <div class="customs-info-cards">
      <div class="customs-info-card" style="border-color:${theme.primary}22;">
        <div class="info-card-header">
          <div class="info-card-icon">🏭</div>
          <h3 style="color:${theme.primary};">${L("shipperInfo")}</h3>
        </div>
        <div class="info-card-body">
          <div class="info-item">
            <label>${L("companyName")}</label>
            <span>${escapeHtml(document.seller)}</span>
          </div>
          <div class="info-item">
            <label>${L("companyAddress")}</label>
            <span>${escapeHtml(document.sellerAddress)}</span>
          </div>
        </div>
      </div>

      <div class="customs-info-card" style="border-color:${theme.primary}22;">
        <div class="info-card-header">
          <div class="info-card-icon">🌍</div>
          <h3 style="color:${theme.primary};">${L("consigneeInfo")}</h3>
        </div>
        <div class="info-card-body">
          <div class="info-item">
            <label>${L("companyName")}</label>
            <span>${escapeHtml(document.buyer)}</span>
          </div>
          <div class="info-item">
            <label>${L("companyAddress")}</label>
            <span>${escapeHtml(document.buyerAddress)}</span>
          </div>
          <div class="info-item">
            <label>${L("contactInfo")}</label>
            <span>${escapeHtml(document.buyerContact)}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="customs-transport-card" style="border-color:${theme.primary}22;">
      <div class="info-card-header">
        <div class="info-card-icon">🚢</div>
        <h3 style="color:${theme.primary};">${L("transportInfo")}</h3>
      </div>
      <div class="transport-grid">
        <div class="transport-item">
          <div class="transport-icon">📍</div>
          <div class="transport-content">
            <label>${L("portLoading")}</label>
            <span>${escapeHtml(document.portLoading)}</span>
          </div>
        </div>
        <div class="transport-item">
          <div class="transport-icon">🎯</div>
          <div class="transport-content">
            <label>${L("portDischarge")}</label>
            <span>${escapeHtml(document.portDischarge)}</span>
          </div>
        </div>
        <div class="transport-item">
          <div class="transport-icon">🚛</div>
          <div class="transport-content">
            <label>${L("shipment")}</label>
            <span>${escapeHtml(document.shippingMethod)}</span>
          </div>
        </div>
        <div class="transport-item">
          <div class="transport-icon">⚖️</div>
          <div class="transport-content">
            <label>${L("totalGrossWeight")}</label>
            <span>${totalWeight.toFixed(2)} KG</span>
          </div>
        </div>
        <div class="transport-item">
          <div class="transport-icon">📦</div>
          <div class="transport-content">
            <label>${L("packageCount")}</label>
            <span>${totalPackages}</span>
          </div>
        </div>
        <div class="transport-item">
          <div class="transport-icon">💼</div>
          <div class="transport-content">
            <label>${L("tradeTerms")}</label>
            <span>${escapeHtml(document.incoterm)}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="customs-items-section">
      <div class="info-card-header">
        <div class="info-card-icon">📝</div>
        <h3 style="color:${theme.primary};">${L("goodsList")}</h3>
        <span class="items-count">${document.items.length} ${L("itemsUnit")}</span>
      </div>
      <div class="customs-items-modern-table" style="--customs-item-columns:${itemGridColumns};">
        <div class="table-header" style="background:${theme.primary};">
          ${showItemImages ? `<div class="th th-image">${L("image")}</div>` : ""}
          <div class="th th-num">#</div>
          <div class="th th-product">${L("goodsName")}</div>
          <div class="th">${L("model")}</div>
          ${showMaterial ? `<div class="th">Material</div>` : ""}
          ${showFinish ? `<div class="th">Finish</div>` : ""}
          <div class="th">${L("hsCode")}</div>
          <div class="th th-qty">${L("qty")}</div>
          <div class="th th-price">${L("unitPrice")}</div>
          <div class="th th-amount">${L("amount")}</div>
          <div class="th">${L("origin")}</div>
          <div class="th">${L("weight")}</div>
          <div class="th">${L("pkgs")}</div>
        </div>
        ${document.items.map((item, index) => `
          <div class="table-row">
            ${showItemImages ? `<div class="td td-image">${documentItemImageUrl(item) ? `<img src="${escapeHtml(documentItemImageUrl(item))}" alt="${escapeHtml(documentItemDisplayName(document, item))}" style="display:block;margin:0 auto;width:34px;height:34px;object-fit:contain;background:#fff;border-radius:3px;" onerror="this.style.visibility='hidden'">` : ""}</div>` : ""}
            <div class="td td-num">${index + 1}</div>
            <div class="td td-product"><strong>${escapeHtml(documentItemDisplayName(document, item))}</strong></div>
            <div class="td">${escapeHtml(item.model)}</div>
            ${showMaterial ? `<div class="td">${escapeHtml(item.material || "")}</div>` : ""}
            ${showFinish ? `<div class="td">${escapeHtml(item.finish || "")}</div>` : ""}
            <div class="td"><code>${escapeHtml(item.hsCode)}</code></div>
            <div class="td td-qty">${item.quantity} <small>${escapeHtml(item.unit)}</small></div>
            <div class="td td-price">${formatDocumentTableMoney(item.unitPrice)}</div>
            <div class="td td-amount"><strong>${formatDocumentTableMoney(item.quantity * item.unitPrice)}</strong></div>
            <div class="td">${escapeHtml(item.originCountry || "China")}</div>
            <div class="td">${item.weightKg || 0} kg</div>
            <div class="td">${item.packageCount || 0}</div>
          </div>
        `).join("")}
        <div class="table-footer" style="border-top:2px solid ${theme.primary};">
          <div class="footer-label">${L("totalAmount")}</div>
          <div class="footer-values">
            <div class="footer-item">
              <label>${L("totalAmount")}</label>
              <span class="footer-highlight" style="color:${theme.primary};">${formatDocumentMoney(total, document.currency)}</span>
            </div>
            <div class="footer-item">
              <label>${L("totalWeight")}</label>
              <span>${totalWeight.toFixed(2)} KG</span>
            </div>
            <div class="footer-item">
              <label>${L("totalPackages")}</label>
              <span>${totalPackages}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="customs-payment-card" style="border-color:${theme.primary}22;">
      <div class="info-card-header">
        <div class="info-card-icon">💰</div>
        <h3 style="color:${theme.primary};">${L("paymentTradeTerms")}</h3>
      </div>
      <div class="payment-grid">
        <div class="payment-item">
          <label>${L("currency")}</label>
          <span class="payment-badge" style="color:${theme.primary};background:${theme.light};">${escapeHtml(document.currency)}</span>
        </div>
        <div class="payment-item">
          <label>${L("tradeTerms")}</label>
          <span class="payment-badge" style="color:${theme.primary};background:${theme.light};">${escapeHtml(document.incoterm)}</span>
        </div>
        <div class="payment-item payment-term">
          <label>${L("paymentCondition")}</label>
          <span>${escapeHtml(document.paymentTerm)}</span>
        </div>
      </div>
    </div>

    <div class="customs-footer-notice"><div class="notice-content"><p class="notice-warning" style="color:${theme.primary};">${L("customsNotice")}</p></div></div>
  `;

  const meta = qs<HTMLElement>("#docPreviewMeta");
  if (meta) meta.textContent = `${L("customsTitle")} · ${document.number} · ${formatDocumentMoney(total, document.currency)}`;
}

function showPdfExportLoading(): HTMLElement {
  qs<HTMLElement>("#pdfExportLoading")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "pdfExportLoading";
  overlay.className = "pdf-export-overlay";
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-label", "正在导出 PDF");
  overlay.innerHTML = `<div class="pdf-export-box"><div class="pdf-export-spinner"></div><div class="pdf-export-text">正在导出 PDF…<small>正在渲染单据画面并生成文件，请稍候</small></div></div>`;
  document.body.appendChild(overlay);
  return overlay;
}

export async function exportTradeDocumentPdf() {
  const loading = showPdfExportLoading();
  try {
    await exportTradeDocumentPdfInner();
  } finally {
    loading.remove();
  }
}

async function exportTradeDocumentPdfInner() {
  const current = activeTradeDocument();
  const draft = collectDocumentDraft();
  let saved: TradeDocument | null = null;
  let createdRevision = false;
  try {
    if (current.id !== "__new__" && (current.status === "approved" || current.status === "exported")) {
      saved = documentDraftHasChanges(draft, current)
        ? await saveLockedDocumentDraftAsRevision(current, draft)
        : current;
      createdRevision = saved.id !== current.id;
    } else {
      saved = await saveTradeDocument();
    }
    if (!saved) return;
    const preview = qs<HTMLElement>("#documentPreview");
    if (!preview) {
      toast("未找到单据预览，无法导出", "error");
      return;
    }
    const fileName = `${saved.number || "document"}-${saved.type}.pdf`;
    if (saved.status === "approved" || saved.status === "exported") {
      try {
        const result = await api<{ document: TradeDocument; job: ImportExportJob; fileName: string }>(`/api/trade-documents/${saved.id}/export`, { method: "POST" });
        state.tradeDocuments = state.tradeDocuments.map((document) => document.id === result.document.id ? result.document : document);
        state.jobs.unshift(result.job);
        renderTradeDocuments(state.tradeDocuments);
        renderJobs(state.jobs);
      } catch (error) {
        toast(`正式导出记录失败，继续下载当前 PDF：${error instanceof Error ? error.message : "请求失败"}`, "error");
      }
    } else if (createdRevision) {
      toast("已另存为新版本，已导出当前修改内容；如需正式导出请提交审批");
    } else {
      toast("单据尚未审批，已直接导出当前预览 PDF");
    }
    await downloadDocumentPdf(qs<HTMLElement>("#documentPreview") || preview, fileName);
  } catch (error) {
    toast(error instanceof Error ? error.message : "单据 PDF 导出失败", "error");
  }
}

/**
 * BOT 军团「下载」：对当前选中的单据，用单据平台自己的预览渲染出 PDF。
 * theme 为空 = 单据自身主题（单据平台默认）；老板指定了主题才临时套用。不保存、不改单据。
 */
export async function downloadActiveDocumentPdfWithTheme(theme?: string) {
  const loading = showPdfExportLoading();
  try {
    if (theme) {
      const th = qs<HTMLSelectElement>("#docThemeInput");
      const tpl = qs<HTMLSelectElement>("#docTemplateInput");
      if (DOC_PINNED_TEMPLATE_STYLES.has(theme)) {
        if (tpl) tpl.value = theme;
      } else {
        if (th) th.value = theme;
        if (tpl) tpl.value = theme;
      }
      renderDocumentPreview(collectDocumentDraft());
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const current = activeTradeDocument();
    const preview = qs<HTMLElement>("#documentPreview");
    if (!preview) throw new Error("未找到单据预览，无法导出");
    await downloadDocumentPdf(preview, `${current.number || "document"}-${current.type}.pdf`);
  } finally {
    loading.remove();
    // 临时主题只用于这次下载，编辑器恢复成单据原样，不留未保存改动
    if (theme) renderTradeDocuments(state.tradeDocuments);
  }
}

export function exportTradeDocumentWord() {
  const preview = qs<HTMLElement>("#documentPreview");
  if (!preview) {
    toast("未找到单据预览，无法导出 Word", "error");
    return;
  }
  const current = activeTradeDocument();
  const fileName = `${current.number || "document"}-${current.type || "DOC"}.doc`;
  const html = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>${escapeHtml(fileName)}</title><style>@page{size:A4;margin:14mm;}body{font-family:"Microsoft YaHei",Arial,sans-serif;color:#111827;font-size:12px;}table{border-collapse:collapse;width:100%;}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;}h1,h2,h3{margin:6px 0;}</style></head><body>${preview.innerHTML}</body></html>`;
  const blob = new Blob(["\ufeff", html], { type: "application/msword;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast(`已导出 Word：${fileName}`);
}

export function printDocumentPreview() {
  const preview = qs<HTMLElement>("#documentPreview");
  if (!preview) {
    window.print();
    return;
  }
  qs<HTMLElement>(".print-only-document")?.remove();
  const clone = preview.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.className = `${preview.className} print-only-document`;
  document.body.appendChild(clone);
  const cleanup = () => {
    clone.remove();
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  window.setTimeout(cleanup, 30000);
}

const DOCUMENT_PDF_IMAGE_COMPRESSION = "FAST";

function addDocumentPdfPage(
  pdf: import("jspdf").jsPDF,
  dataUrl: string,
  alias: string,
  x: number,
  y: number,
  width: number,
  height: number
) {
  pdf.addImage(dataUrl, "PNG", x, y, width, height, alias, DOCUMENT_PDF_IMAGE_COMPRESSION);
}

async function downloadDocumentPdf(preview: HTMLElement, fileName: string) {
  let captureHost: HTMLDivElement | null = null;
  try {
    const { toPng } = await import("html-to-image");
    const { jsPDF } = await import("jspdf");
    // html-to-image 使用浏览器原生渲染（SVG foreignObject），完整支持 color-mix / oklch /
    // color() 等现代 CSS 颜色函数。html2canvas 1.4.1 解析不了这些颜色会直接抛
    // "Attempting to parse an unsupported color function" 并降级到无背景的打印预览（黑屏）。
    // Capture an isolated A4-width copy. The live preview can be narrower
    // than A4 inside the three-column studio; capturing it directly lets its
    // auto-centering margin shift the image and clips the right-hand columns.
    // html-to-image also defaults to clientHeight, so the copy must expose its
    // full scrollHeight before it is converted to an image.
    const captureWidth = 794;
    captureHost = document.createElement("div");
    captureHost.setAttribute("aria-hidden", "true");
    Object.assign(captureHost.style, {
      position: "fixed",
      left: "-100000px",
      top: "0",
      width: `${captureWidth}px`,
      overflow: "visible",
      pointerEvents: "none",
      opacity: "0",
      background: "#ffffff",
      zIndex: "-1",
    });
    const capture = preview.cloneNode(true) as HTMLElement;
    capture.removeAttribute("id");
    Object.assign(capture.style, {
      width: `${captureWidth}px`,
      maxWidth: "none",
      height: "auto",
      margin: "0",
      overflow: "visible",
      boxSizing: "border-box",
    });
    captureHost.appendChild(capture);
    document.body.appendChild(captureHost);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    // 唛头 5 个包装件时第三行正好压在单页切割线上；导出前按这份 794px 副本的真实排版
    // 把跨线的整行顶到下一页边界，否则第二页会是一张被拦腰截断的唛头。
    if (capture.querySelector(".cc-marks")) applyMarksPageBreaks(capture);
    const captureHeight = Math.max(capture.scrollHeight, Math.ceil(capture.getBoundingClientRect().height), capture.clientHeight);
    const dataUrl = await toPng(capture, {
      width: captureWidth,
      height: captureHeight,
      pixelRatio: 2,
      backgroundColor: "#ffffff",
      cacheBust: true,
    });
    const img = new Image();
    img.src = dataUrl;
    await new Promise<void>((resolve) => { img.onload = () => resolve(); });
    const imgData = dataUrl;
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const imgW = pageW;
    const imgH = (naturalH * imgW) / naturalW;
    // 两个老坑，都出在这一段：
    // ① 位图压缩级别见 DOCUMENT_PDF_IMAGE_COMPRESSION：漏传就是 10MB/页。
    // ② 一页 A4 在 794px 宽下正好是 1122.9px，而元素高度取整后是 1123px → imgH=297.015mm，
    //    比 297mm 多出 0.015mm，`while (heightLeft > 0)` 就必然再吐一张几乎空白的第二页，
    //    于是「预览只有一张，打印出来两张」。给一点点容差，宁可整体缩 2% 也不要甩出空白页。
    const ONE_PAGE_TOLERANCE = 1.02;
    const IMAGE_ALIAS = "doc-page";   // 同一张位图只嵌进 PDF 一次，分页时复用
    if (imgH <= pageH * ONE_PAGE_TOLERANCE) {
      const scale = imgH > pageH ? pageH / imgH : 1;
      const drawW = pageW * scale;
      const drawH = imgH * scale;
      addDocumentPdfPage(pdf, imgData, IMAGE_ALIAS, (pageW - drawW) / 2, 0, drawW, drawH);
    } else {
      let heightLeft = imgH;
      let position = 0;
      addDocumentPdfPage(pdf, imgData, IMAGE_ALIAS, 0, position, imgW, imgH);
      heightLeft -= pageH;
      // 余量不足 1mm 时不再另起一页：那点内容肉眼看不见，只会变成一张空白纸
      while (heightLeft > 1) {
        position -= pageH;
        pdf.addPage();
        addDocumentPdfPage(pdf, imgData, IMAGE_ALIAS, 0, position, imgW, imgH);
        heightLeft -= pageH;
      }
    }
    pdf.save(fileName);
    toast("PDF 已导出");
  } catch (err) {
    toast(err instanceof Error ? `PDF 生成失败：${err.message}` : "PDF 生成失败", "error");
    // 降级：仍走浏览器打印
    printDocumentPreview();
  } finally {
    captureHost?.remove();
  }
}
