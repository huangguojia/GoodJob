// 报价历史、定价差异与商机同步
import { appendDocumentAudit } from "./documents.js";
import { createHash, randomUUID } from "node:crypto";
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

export function canApproveTradeDocuments(user?: SessionUser) {
  return hasIamPermission(user, "approval.task.act");
}

function quoteHistoryItems(document: TradeDocument): QuoteHistoryItem[] {
  return document.items.map((item) => ({
    productId: item.productId || "",
    product: item.product.trim(),
    model: item.model?.trim() || "",
    quantity: Number(item.quantity || 0),
    unit: item.unit?.trim() || "PCS",
    unitPrice: Math.round(Number(item.unitPrice || 0) * 100) / 100,
    lineTotal: Math.round(Number(item.quantity || 0) * Number(item.unitPrice || 0) * 100) / 100
  }));
}

export function quoteItemKey(item: { productId?: string; product: string; model?: string }) {
  const normalize = (value: string) => value.trim().toLocaleLowerCase().replace(/[\s_-]+/gu, " ");
  return item.productId || `${normalize(item.product)}|${normalize(item.model || "")}`;
}

export function quotePricingFingerprint(document: TradeDocument, items = quoteHistoryItems(document)) {
  return createHash("sha256").update(JSON.stringify({
    type: document.type,
    currency: document.currency.toUpperCase(),
    items: items.map((item) => ({ productId: item.productId, product: item.product, model: item.model, quantity: item.quantity, unit: item.unit, unitPrice: item.unitPrice }))
  })).digest("hex");
}

function quotePricingChanges(previous: QuoteHistoryRecord | undefined, document: TradeDocument, currentItems: QuoteHistoryItem[]) {
  if (!previous) return [`首次记录报价，共 ${currentItems.length} 项，合计 ${document.currency} ${currentItems.reduce((sum, item) => sum + item.lineTotal, 0).toFixed(2)}`];
  const changes: string[] = [];
  if (previous.currency !== document.currency) changes.push(`币种：${previous.currency} → ${document.currency}`);
  const previousItems = new Map(previous.items.map((item) => [quoteItemKey(item), item]));
  const currentMap = new Map(currentItems.map((item) => [quoteItemKey(item), item]));
  currentItems.forEach((item) => {
    const old = previousItems.get(quoteItemKey(item));
    const label = [item.product, item.model].filter(Boolean).join(" / ");
    if (!old) changes.push(`新增 ${label}：${item.quantity} ${item.unit} × ${document.currency} ${item.unitPrice.toFixed(2)}`);
    else {
      if (old.quantity !== item.quantity) changes.push(`${label} 数量：${old.quantity} → ${item.quantity} ${item.unit}`);
      if (old.unitPrice !== item.unitPrice || previous.currency !== document.currency) changes.push(`${label} 单价：${previous.currency} ${old.unitPrice.toFixed(2)} → ${document.currency} ${item.unitPrice.toFixed(2)}`);
    }
  });
  previous.items.forEach((item) => {
    if (!currentMap.has(quoteItemKey(item))) changes.push(`移除 ${[item.product, item.model].filter(Boolean).join(" / ")}`);
  });
  const total = currentItems.reduce((sum, item) => sum + item.lineTotal, 0);
  if (previous.totalAmount !== total || previous.currency !== document.currency) {
    changes.push(`报价合计：${previous.currency} ${previous.totalAmount.toFixed(2)} → ${document.currency} ${total.toFixed(2)}`);
  }
  return changes;
}

export function syncDealPricingFromDocument(document: TradeDocument, user: SessionUser) {
  if (!document.dealId || !["PI", "QUOTATION"].includes(document.type)) return null;
  const store = getStore();
  const deal = store.deals.find((item) => item.id === document.dealId && item.teamId === document.teamId);
  if (!deal) return null;
  const customer = store.customers.find((item) => item.id === deal.customerId && item.teamId === deal.teamId);
  const items = quoteHistoryItems(document);
  const fingerprint = quotePricingFingerprint(document, items);
  const previous = store.quoteHistory
    .filter((item) => item.dealId === deal.id)
    .sort((left, right) => right.quotedAt.localeCompare(left.quotedAt))[0];
  const existingRecord = store.quoteHistory.find((item) => item.documentId === document.id && item.fingerprint === fingerprint);
  const changes = quotePricingChanges(previous, document, items);
  const beforeFingerprint = createHash("sha256").update(JSON.stringify({
    currency: deal.currency,
    items: (deal.items || []).map((item) => ({ productId: item.productId || "", product: item.product, model: item.model || "", quantity: item.quantity, unitPrice: item.unitPrice }))
  })).digest("hex");
  const nextDealItems = items.map((item, index) => {
    const current = (deal.items || []).find((entry) => quoteItemKey(entry) === quoteItemKey(item));
    return { id: current?.id || `deal_item_quote_${Date.now()}_${index + 1}`, productId: item.productId, product: item.product, model: item.model, quantity: item.quantity, unitPrice: item.unitPrice };
  });
  deal.items = nextDealItems;
  deal.product = dealProductSummary(nextDealItems);
  deal.quantity = nextDealItems.reduce((sum, item) => sum + item.quantity, 0);
  deal.unitPrice = nextDealItems.length === 1 ? nextDealItems[0].unitPrice : 0;
  deal.amount = Math.round(items.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;
  deal.currency = document.currency.toUpperCase();
  if (deal.stage !== "成交") deal.amountType = "quoted";
  const afterFingerprint = createHash("sha256").update(JSON.stringify({
    currency: deal.currency,
    items: nextDealItems.map((item) => ({ productId: item.productId || "", product: item.product, model: item.model || "", quantity: item.quantity, unitPrice: item.unitPrice }))
  })).digest("hex");
  const dealChanged = beforeFingerprint !== afterFingerprint;
  let history = existingRecord;
  if (!history) {
    const now = new Date().toISOString();
    history = {
      id: `qh_${randomUUID()}`,
      dealId: deal.id,
      customerId: deal.customerId,
      documentId: document.id,
      documentType: document.type as "PI" | "QUOTATION",
      documentNumber: document.number,
      documentRevision: document.revision || 1,
      issueDate: document.issueDate,
      customerName: customer?.companyFullName || customer?.billingName || customer?.company || document.buyer,
      dealTitle: deal.title,
      dealStage: deal.stage,
      currency: deal.currency,
      totalAmount: deal.amount,
      items,
      changes,
      fingerprint,
      operatorId: user.id,
      operatorName: user.name,
      ownerId: deal.ownerId,
      teamId: deal.teamId,
      quotedAt: now
    };
    store.quoteHistory.unshift(history);
  }
  if (dealChanged || !existingRecord) {
    const eventChanges = changes.length ? changes.slice(0, 8).join("；") : `报价明细同步为 ${deal.currency} ${deal.amount.toFixed(2)}`;
    createDealEvent({
      dealId: deal.id,
      type: "quote",
      content: `${document.type === "PI" ? "PI" : "报价单"} ${document.number} 同步商机：${eventChanges}`,
      operatorId: user.id,
      fromStage: deal.stage,
      toStage: deal.stage,
      nextAction: deal.nextAction,
      nextActionAt: deal.nextActionAt,
      relatedDocumentId: document.id
    });
    appendDocumentAudit(document, "dealPricingSync", previous ? `${previous.currency} ${previous.totalAmount.toFixed(2)}` : "", `${deal.currency} ${deal.amount.toFixed(2)}；${changes.join("；")}`, user);
  }
  if (!existingRecord && deal.ownerId !== user.id) {
    createInternalNotification({
      senderId: user.id,
      recipientId: deal.ownerId,
      teamId: deal.teamId,
      subject: `商机报价已更新：${deal.title}`,
      content: `${user.name} 通过 ${document.type} ${document.number} 更新了 ${items.length} 项产品，当前报价 ${deal.currency} ${deal.amount.toFixed(2)}。${changes.slice(0, 3).join("；")}`,
      relatedType: "quote_history",
      relatedId: history.id,
      threadId: `quote_${deal.id}`
    });
  }
  return { deal, history, changes, changed: dealChanged || !existingRecord };
}
