// 单据路由注册（原样搬运）
import { advancedDocumentAssets, decodeVerifiedDocumentImage, persistImportedItemImages, restoreLegacyImportedDocumentImages, tradeDocumentImportsDir } from "./helpers/assets.js";
import { appendDocumentAudit, applyActiveTradeDocumentRecognitionTemplate, applyDocumentAssetSelection, applyDocumentCreationDefaults, documentDefaultProfileForTeam, documentForAdvancedExcel, documentTypeLabelForApi, editableRecognitionTemplate, nonEmpty, normalizeDocument, publicTradeDocumentImportAnalysis, visibleTradeDocumentImportAnalysis } from "./helpers/documents.js";
import { canApproveTradeDocuments, quoteItemKey, quotePricingFingerprint, syncDealPricingFromDocument } from "./helpers/quote.js";
import { documentAssetUploadSchema, documentBodySchema, documentDefaultProfileSchema, documentLetterheadSchema, documentSignatureSchema, documentStampSchema, recognitionTemplateBodySchema } from "./schemas.js";
import type { Express } from "express";
import express from "express";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { exportAdvancedDocumentTemplate, listAdvancedDocumentTemplates } from "../../advanced-document-templates.js";
import { excelBufferSha256, ExcelPreviewUnavailableError, renderExcelBufferToPdf } from "../../excel-preview.js";
import { createTradeDocumentImportAnalysis, parseTradeDocumentImport, TRADE_DOCUMENT_IMPORT_MAX_BYTES, tradeDocumentImportSha256 } from "../../trade-document-import.js";
import { applyTradeDocumentRecognitionTemplate, buildTradeDocumentRecognitionTemplate, matchTradeDocumentRecognitionTemplate } from "../../trade-document-recognition-template.js";
import { canSeeOwner, hasIamPermission, requireAuth } from "../../auth.js";
import { isTradeDocumentOcrMime, recognizeConfiguredTradeDocument, recognizeTradeDocument } from "../../trade-document-ocr.js";
import { type Customer, type Deal, type DocumentDefaultProfile, type DocumentLetterhead, type DocumentSignature, type DocumentStamp, normalizeDocumentAssetPlacement, normalizeDocumentLogoPlacements, type QuoteHistoryItem, type QuoteHistoryRecord, type SessionUser, type TradeDocument, type TradeDocumentImportAnalysis, type TradeDocumentSendRecord } from "../../types.js";
import { getStore } from "../../store.js";
import { customsDocumentExportIssues, exportCustomsDocumentToExcel } from "../../customs-export.js";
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
} from "../../server-core.js";

export function registerTradeDocumentsRoutes(app: Express) {
  app.get("/api/trade-document-imports", requireAuth, (req, res) => {
    const analyses = getStore().tradeDocumentImportAnalyses
      .filter((item) => canSeeOwner(req.user!, item.ownerId, item.teamId))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 30)
      .map(publicTradeDocumentImportAnalysis);
    res.json({ analyses });
  });

  app.get("/api/trade-document-imports/:id", requireAuth, (req, res) => {
    const analysis = visibleTradeDocumentImportAnalysis(req.params.id, req.user!);
    if (!analysis) {
      res.status(404).json({ message: "导入分析不存在或无权访问" });
      return;
    }
    res.json({ analysis: publicTradeDocumentImportAnalysis(analysis) });
  });

  app.get("/api/trade-document-recognition-templates", requireAuth, (req, res) => {
    const includeArchived = req.query.includeArchived === "true";
    const templates = getStore().tradeDocumentRecognitionTemplates
      .filter((item) => item.teamId === req.user!.teamId && (includeArchived || item.status === "active"))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    res.json({ templates });
  });

  app.post("/api/trade-document-imports/:id/recognition-template", requireAuth, asyncRoute(async (req, res) => {
    const analysis = visibleTradeDocumentImportAnalysis(req.params.id, req.user!);
    if (!analysis) {
      res.status(404).json({ message: "导入分析不存在或无权访问" });
      return;
    }
    const body = recognitionTemplateBodySchema.parse(req.body);
    const store = getStore();
    const sourceKind = analysis.sourceMime.startsWith("image/") ? "ocr" : analysis.recognitionSource || "import";
    const normalizedName = body.name.trim().toLowerCase();
    const requestedFamily = body.familyId
      ? store.tradeDocumentRecognitionTemplates.find((item) => item.id === body.familyId || item.familyId === body.familyId)
      : store.tradeDocumentRecognitionTemplates.find((item) => item.teamId === req.user!.teamId
        && item.documentType === body.document.type
        && item.sourceKind === sourceKind
        && item.name.trim().toLowerCase() === normalizedName);
    if (requestedFamily && requestedFamily.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "识别模板不存在或无权访问" });
      return;
    }
    const familyId = requestedFamily?.familyId || `tdrtf_${randomUUID()}`;
    const familyVersions = store.tradeDocumentRecognitionTemplates.filter((item) => item.teamId === req.user!.teamId && item.familyId === familyId);
    const activeFamilyCount = new Set(store.tradeDocumentRecognitionTemplates
      .filter((item) => item.teamId === req.user!.teamId && item.status === "active" && item.documentType === body.document.type && item.sourceKind === sourceKind)
      .map((item) => item.familyId)).size;
    if (!familyVersions.length && activeFamilyCount >= 30) {
      res.status(409).json({ message: "当前类型已有 30 个启用模板，请先归档不再使用的模板" });
      return;
    }
    const now = new Date().toISOString();
    const template = buildTradeDocumentRecognitionTemplate({
      analysis,
      corrected: body.document,
      id: `tdrt_${randomUUID()}`,
      familyId,
      version: Math.max(0, ...familyVersions.map((item) => item.version)) + 1,
      name: body.name,
      sourceKind,
      userId: req.user!.id,
      teamId: req.user!.teamId,
      now
    });
    if (template.fingerprint.anchors.length < 2) {
      res.status(422).json({ message: "当前原文可学习的稳定标签不足，请保留至少两个清晰字段标签或商品表头后重试" });
      return;
    }
    familyVersions.filter((item) => item.status === "active").forEach((item) => {
      item.status = "archived";
      item.archivedAt = now;
    });
    store.tradeDocumentRecognitionTemplates.unshift(template);
    analysis.recognitionTemplate = { templateId: template.id, familyId, name: template.name, version: template.version, matchScore: 1, matchedAt: now };
    analysis.updatedAt = now;
    await store.persist();
    res.status(201).json({ template, archivedVersions: familyVersions.filter((item) => item.status === "archived").map((item) => item.id) });
  }));

  app.post("/api/trade-document-recognition-templates/:id/archive", requireAuth, asyncRoute(async (req, res) => {
    const template = editableRecognitionTemplate(req.params.id, req.user!);
    if (!template) {
      res.status(404).json({ message: "识别模板不存在、无权管理或已被隔离" });
      return;
    }
    if (template.status === "active") {
      template.status = "archived";
      template.archivedAt = new Date().toISOString();
      await getStore().persist();
    }
    res.json({ template });
  }));

  app.post("/api/trade-document-recognition-templates/:id/restore", requireAuth, asyncRoute(async (req, res) => {
    const source = editableRecognitionTemplate(req.params.id, req.user!);
    if (!source) {
      res.status(404).json({ message: "识别模板不存在、无权管理或已被隔离" });
      return;
    }
    const store = getStore();
    const family = store.tradeDocumentRecognitionTemplates.filter((item) => item.teamId === req.user!.teamId && item.familyId === source.familyId);
    const now = new Date().toISOString();
    family.filter((item) => item.status === "active").forEach((item) => { item.status = "archived"; item.archivedAt = now; });
    const restored = { ...structuredClone(source), id: `tdrt_${randomUUID()}`, version: Math.max(...family.map((item) => item.version)) + 1, status: "active" as const, createdBy: req.user!.id, createdAt: now, archivedAt: undefined };
    store.tradeDocumentRecognitionTemplates.unshift(restored);
    await store.persist();
    res.status(201).json({ template: restored });
  }));

  app.get("/api/trade-document-imports/:id/source", requireAuth, asyncRoute(async (req, res) => {
    const analysis = visibleTradeDocumentImportAnalysis(req.params.id, req.user!);
    if (!analysis || !/^[A-Za-z0-9._-]+$/u.test(analysis.sourceStorageKey)) {
      res.status(404).json({ message: "源单据不存在或无权访问" });
      return;
    }
    const source = await readFile(path.join(tradeDocumentImportsDir, analysis.sourceStorageKey)).catch(() => null);
    if (!source) {
      res.status(404).json({ message: "源单据文件已不存在" });
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", analysis.sourceMime || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(analysis.sourceFileName)}`);
    res.send(source);
  }));

  app.delete("/api/trade-document-imports/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const index = store.tradeDocumentImportAnalyses.findIndex((item) => item.id === req.params.id && canSeeOwner(req.user!, item.ownerId, item.teamId));
    const analysis = index >= 0 ? store.tradeDocumentImportAnalyses[index] : undefined;
    if (!analysis) {
      res.status(404).json({ message: "导入分析不存在或无权访问" });
      return;
    }
    if (analysis.status === "confirmed" || analysis.createdDocumentId) {
      res.status(409).json({ message: "该分析已生成正式单据，需保留来源审计，不能删除" });
      return;
    }
    store.tradeDocumentImportAnalyses.splice(index, 1);
    await store.persist();
    if (/^[A-Za-z0-9._-]+$/u.test(analysis.sourceStorageKey)) {
      await rm(path.join(tradeDocumentImportsDir, analysis.sourceStorageKey), { force: true }).catch(() => undefined);
    }
    res.json({ ok: true });
  }));

  app.post("/api/trade-document-imports/analyze", requireAuth, express.raw({ type: "application/octet-stream", limit: TRADE_DOCUMENT_IMPORT_MAX_BYTES }), asyncRoute(async (req, res) => {
    const encodedFileName = String(req.headers["x-file-name"] || "").trim();
    let fileName = "";
    try {
      fileName = decodeURIComponent(encodedFileName);
    } catch {
      res.status(400).json({ message: "文件名编码无效" });
      return;
    }
    fileName = path.basename(fileName).replace(/[\u0000-\u001f\u007f]/gu, "").slice(0, 255);
    const mime = String(req.headers["x-file-type"] || "application/octet-stream").trim().toLowerCase().slice(0, 120);
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!fileName) {
      res.status(400).json({ message: "请选择要分析的单据文件" });
      return;
    }
    let parsed: Awaited<ReturnType<typeof parseTradeDocumentImport>>;
    try {
      parsed = await parseTradeDocumentImport(fileName, mime, buffer);
    } catch (error) {
      res.status(422).json({ message: error instanceof Error ? error.message : "单据解析失败" });
      return;
    }
    const recognized = applyActiveTradeDocumentRecognitionTemplate(parsed, req.user!, "import");
    parsed = recognized.parsed;
    const sha256 = tradeDocumentImportSha256(buffer);
    const duplicate = getStore().tradeDocumentImportAnalyses.find((item) => item.teamId === req.user!.teamId && item.sourceSha256 === sha256);
    if (duplicate) {
      if (!canSeeOwner(req.user!, duplicate.ownerId, duplicate.teamId)) {
        res.status(409).json({ message: "该文件已由团队其他成员导入，请联系有权限的负责人" });
        return;
      }
      if (duplicate.status === "needs_review") {
        await persistImportedItemImages(parsed, duplicate.id, req.user!.teamId);
        duplicate.detectedType = parsed.draft.type;
        duplicate.confidence = parsed.confidence;
        duplicate.extractedDocument = parsed.draft;
        duplicate.fieldEvidence = parsed.evidence;
        duplicate.warnings = parsed.warnings;
        duplicate.sourcePreview = parsed.preview;
        duplicate.calculatedTotal = parsed.calculatedTotal;
        duplicate.declaredTotal = parsed.declaredTotal;
        duplicate.totalDifference = parsed.declaredTotal === undefined ? undefined : parsed.declaredTotal - parsed.calculatedTotal;
        duplicate.recognitionSource = "import";
        duplicate.recognitionTemplate = recognized.recognitionTemplate;
        duplicate.updatedAt = new Date().toISOString();
        await getStore().persist();
      }
      res.json({ analysis: publicTradeDocumentImportAnalysis(duplicate), duplicate: true });
      return;
    }
    const id = `tdia_${randomUUID()}`;
    await persistImportedItemImages(parsed, id, req.user!.teamId);
    const extension = fileName.toLowerCase().match(/\.(xlsx|xls|csv|pdf)$/u)?.[1] || "bin";
    const storageKey = `${id}.${extension}`;
    await mkdir(tradeDocumentImportsDir, { recursive: true });
    await writeFile(path.join(tradeDocumentImportsDir, storageKey), buffer, { flag: "wx" });
    const analysis = createTradeDocumentImportAnalysis({
      id,
      fileName,
      mime,
      storageKey,
      sha256,
      sourceSize: buffer.length,
      ownerId: req.user!.id,
      teamId: req.user!.teamId,
      parsed,
      recognitionSource: "import",
      recognitionTemplate: recognized.recognitionTemplate
    });
    getStore().tradeDocumentImportAnalyses.unshift(analysis);
    await getStore().persist();
    res.status(201).json({ analysis: publicTradeDocumentImportAnalysis(analysis), duplicate: false });
  }));

  app.post("/api/trade-document-imports/analyze-ocr", requireAuth, asyncRoute(async (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
    const dataUrl = typeof body.image === "string" ? body.image.trim() : "";
    const requestedMime = typeof body.mime === "string" ? body.mime.trim().toLowerCase() : "";
    const fileName = path.basename(typeof body.fileName === "string" ? body.fileName : "单据图片").replace(/[\u0000-\u001f\u007f]/gu, "").slice(0, 255) || "单据图片";
    const dataMatch = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/u);
    const mime = dataMatch?.[1] || requestedMime;
    const base64 = dataMatch?.[2]?.replace(/\s+/gu, "") || "";
    if (!dataMatch || !isTradeDocumentOcrMime(mime) || !base64 || base64.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) {
      res.status(400).json({ message: "请上传 PNG、JPG/JPEG 或 WEBP 格式的单据图片" });
      return;
    }
    const buffer = Buffer.from(base64, "base64");
    if (!buffer.length) {
      res.status(400).json({ message: "图片内容为空，请重新选择文件" });
      return;
    }
    if (buffer.length > TRADE_DOCUMENT_IMPORT_MAX_BYTES) {
      res.status(413).json({ message: "单据图片不能超过 8 MB，请压缩图片后重试" });
      return;
    }
    const validSignature = (mime === "image/png" && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
      || (mime === "image/jpeg" && buffer.subarray(0, 2).equals(Buffer.from([255, 216])))
      || (mime === "image/webp" && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP");
    if (!validSignature) {
      res.status(400).json({ message: "图片内容与声明格式不一致，请重新导出或选择原始图片" });
      return;
    }
    const config = getAiConfig(req.user!);
    const ocrProvider = tradeDocumentOcrProviderForTeam(req.user!.teamId);
    let parsed: Awaited<ReturnType<typeof recognizeTradeDocument>>;
    try {
      parsed = await recognizeConfiguredTradeDocument({ dataUrl, mime, fileName, provider: ocrProvider, aiConfig: config });
    } catch (error) {
      res.status(422).json({ message: error instanceof Error ? error.message : "单据图片识别失败", suggestion: "请确认模型支持视觉输入、图片清晰且配置可用" });
      return;
    }
    const recognized = applyActiveTradeDocumentRecognitionTemplate(parsed, req.user!, "ocr");
    parsed = recognized.parsed;
    const sha256 = tradeDocumentImportSha256(buffer);
    const store = getStore();
    const duplicate = store.tradeDocumentImportAnalyses.find((item) => item.teamId === req.user!.teamId && item.sourceSha256 === sha256);
    if (duplicate) {
      if (!canSeeOwner(req.user!, duplicate.ownerId, duplicate.teamId)) {
        res.status(409).json({ message: "该图片已由团队其他成员导入，请联系有权限的负责人" });
        return;
      }
      if (duplicate.status === "confirmed" && duplicate.createdDocumentId) {
        res.json({ analysis: publicTradeDocumentImportAnalysis(duplicate), duplicate: true });
        return;
      }
      duplicate.detectedType = parsed.draft.type;
      duplicate.confidence = parsed.confidence;
      duplicate.extractedDocument = parsed.draft;
      duplicate.fieldEvidence = parsed.evidence;
      duplicate.warnings = parsed.warnings;
      duplicate.sourcePreview = parsed.preview;
      duplicate.calculatedTotal = parsed.calculatedTotal;
      duplicate.declaredTotal = parsed.declaredTotal;
      duplicate.totalDifference = parsed.declaredTotal === undefined ? undefined : parsed.declaredTotal - parsed.calculatedTotal;
      duplicate.recognitionSource = "ocr";
      duplicate.recognitionTemplate = recognized.recognitionTemplate;
      duplicate.updatedAt = new Date().toISOString();
      await store.persist();
      res.json({ analysis: publicTradeDocumentImportAnalysis(duplicate), duplicate: true });
      return;
    }
    const id = `tdia_ocr_${randomUUID()}`;
    const extension = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
    const storageKey = `${id}.${extension}`;
    await mkdir(tradeDocumentImportsDir, { recursive: true });
    await writeFile(path.join(tradeDocumentImportsDir, storageKey), buffer, { flag: "wx" });
    const analysis = createTradeDocumentImportAnalysis({
      id,
      fileName,
      mime,
      storageKey,
      sha256,
      sourceSize: buffer.length,
      ownerId: req.user!.id,
      teamId: req.user!.teamId,
      parsed,
      recognitionSource: "ocr",
      recognitionTemplate: recognized.recognitionTemplate
    });
    store.tradeDocumentImportAnalyses.unshift(analysis);
    await store.persist();
    res.status(201).json({ analysis: publicTradeDocumentImportAnalysis(analysis), duplicate: false });
  }));

  app.post("/api/trade-document-imports/:id/confirm", requireAuth, asyncRoute(async (req, res) => {
    const analysis = visibleTradeDocumentImportAnalysis(req.params.id, req.user!);
    if (!analysis) {
      res.status(404).json({ message: "导入分析不存在或无权访问" });
      return;
    }
    if (analysis.status === "confirmed" && analysis.createdDocumentId) {
      const existing = getStore().tradeDocuments.find((item) => item.id === analysis.createdDocumentId && canSeeOwner(req.user!, item.ownerId, item.teamId));
      if (existing) {
        res.json({ analysis: publicTradeDocumentImportAnalysis(analysis), document: existing, duplicate: true });
        return;
      }
    }
    let requestDocument = req.body?.document;
    const submittedIssueDate = typeof requestDocument?.issueDate === "string" ? requestDocument.issueDate.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(submittedIssueDate) && /^[A-Za-z0-9._-]+$/u.test(analysis.sourceStorageKey)) {
      const source = await readFile(path.join(tradeDocumentImportsDir, analysis.sourceStorageKey)).catch(() => null);
      if (source) {
        const refreshed = await parseTradeDocumentImport(analysis.sourceFileName, analysis.sourceMime, source).catch(() => null);
        if (refreshed?.draft.issueDate) {
          requestDocument = {
            ...(typeof requestDocument === "object" && requestDocument ? requestDocument : {}),
            issueDate: refreshed.draft.issueDate,
            validityDate: typeof requestDocument?.validityDate === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(requestDocument.validityDate)
              ? requestDocument.validityDate
              : refreshed.draft.validityDate
          };
          analysis.extractedDocument.issueDate = refreshed.draft.issueDate;
          analysis.extractedDocument.validityDate = refreshed.draft.validityDate;
          analysis.updatedAt = new Date().toISOString();
        }
      }
    }
    const parsedBody = documentBodySchema.safeParse(requestDocument);
    if (!parsedBody.success) {
      const labels: Record<string, string> = {
        title: "单据标题", number: "单据编号", issueDate: "签发日期", seller: "卖方公司", currency: "币种",
        incoterm: "贸易条款", product: "商品名称", quantity: "数量", unitPrice: "单价", packageCount: "箱数", items: "商品明细"
      };
      const issue = parsedBody.error.issues[0];
      const pathParts = issue?.path.map(String) || [];
      const field = pathParts.at(-1) || "document";
      const itemIndex = pathParts[0] === "items" && /^\d+$/u.test(pathParts[1] || "") ? Number(pathParts[1]) + 1 : 0;
      const label = labels[field] || labels[pathParts[0] || ""] || "单据内容";
      res.status(400).json({ message: `${itemIndex ? `第 ${itemIndex} 条明细的` : ""}${label}格式不正确或未填写`, issues: parsedBody.error.issues });
      return;
    }
    const body = parsedBody.data;
    const store = getStore();
    const deal = body.dealId ? store.deals.find((item) => item.id === body.dealId && canSeeOwner(req.user!, item.ownerId, item.teamId)) : undefined;
    if (body.dealId && !deal) {
      res.status(404).json({ message: "关联商机不存在或无权访问" });
      return;
    }
    const customerId = body.customerId || deal?.customerId || "";
    const customer = customerId ? store.customers.find((item) => item.id === customerId && canSeeOwner(req.user!, item.ownerId, item.teamId)) : undefined;
    if (customerId && !customer) {
      res.status(404).json({ message: "关联客户不存在或无权访问" });
      return;
    }
    if (deal && body.customerId && deal.customerId !== body.customerId) {
      res.status(400).json({ message: "单据客户与商机关联客户不一致" });
      return;
    }
    const evidenceFields = new Set((analysis.fieldEvidence || []).map((item) => item.field));
    const sourceFields = new Set(Object.keys(body).filter((field) => {
      if (["currency", "incoterm", "shippingMethod"].includes(field)) return evidenceFields.has(field);
      const submitted = (body as Record<string, unknown>)[field];
      const extracted = (analysis.extractedDocument as unknown as Record<string, unknown>)[field];
      return evidenceFields.has(field) || (nonEmpty(submitted) && String(submitted) !== String(extracted ?? ""));
    }));
    const document = normalizeDocument(applyDocumentCreationDefaults({
      ...body,
      customerId,
      status: "draft",
      includeProductImages: body.includeProductImages || body.items.some((item) => Boolean(item.imageUrl))
    }, req.user!, customer, deal, sourceFields), req.user!);
    if (!document.seller.trim()) {
      res.status(400).json({ message: "卖方公司未识别且团队默认配置未填写，请先补充卖方公司" });
      return;
    }
    document.importAnalysisId = analysis.id;
    document.importSourceFileName = analysis.sourceFileName;
    document.importSourceSha256 = analysis.sourceSha256;
    document.audits = [{
      id: `tda_${Date.now()}_import`,
      field: "importedFrom",
      oldValue: "",
      newValue: analysis.sourceFileName,
      operatorId: req.user!.id,
      operatorName: req.user!.name,
      createdAt: new Date().toISOString()
    }];
    store.tradeDocuments.unshift(document);
    analysis.status = "confirmed";
    analysis.extractedDocument = { ...analysis.extractedDocument, ...body, customerId, items: document.items };
    analysis.createdDocumentId = document.id;
    analysis.confirmedBy = req.user!.id;
    analysis.confirmedAt = new Date().toISOString();
    analysis.updatedAt = analysis.confirmedAt;
    if (deal) {
      createDealEvent({
        dealId: deal.id,
        type: "document",
        content: `${document.type} ${document.number} 由导入分析创建`,
        operatorId: req.user!.id,
        fromStage: deal.stage,
        toStage: deal.stage,
        nextAction: deal.nextAction,
        nextActionAt: deal.nextActionAt,
        relatedDocumentId: document.id
      });
    }
    const dealSync = syncDealPricingFromDocument(document, req.user!);
    await store.persist();
    res.status(201).json({ analysis: publicTradeDocumentImportAnalysis(analysis), document, dealSync, duplicate: false });
  }));

  app.get("/api/trade-documents", requireAuth, asyncRoute(async (req, res) => {
    await restoreLegacyImportedDocumentImages(req.user!);
    const { tradeDocuments } = getStore();
    const orderId = String(req.query.orderId || "");
    const documents = tradeDocuments
      .filter((document) => canSeeOwner(req.user!, document.ownerId, document.teamId))
      .filter((document) => !orderId || document.orderId === orderId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, orderId ? 100 : 9);
    res.json({ documents });
  }));

  app.get("/api/trade-document-templates", requireAuth, (req, res) => {
    res.json({ templates: listAdvancedDocumentTemplates() });
  });

  app.get("/api/document-assets", requireAuth, (req, res) => {
    const store = getStore();
    const canManage = hasIamPermission(req.user!, "system.settings.manage");
    const visible = <T extends { teamId: string; enabled: boolean; isDefault: boolean; updatedAt: string }>(items: T[]) => items
      .filter((item) => item.teamId === req.user!.teamId && (canManage || item.enabled))
      .sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || right.updatedAt.localeCompare(left.updatedAt));
    res.json({
      letterheads: visible(store.documentLetterheads),
      stamps: visible(store.documentStamps),
      signatures: visible(store.documentSignatures),
      canManage
    });
  });

  app.get("/api/document-defaults", requireAuth, (req, res) => {
    res.json({
      profile: documentDefaultProfileForTeam(req.user!.teamId),
      canManage: hasIamPermission(req.user!, "system.settings.manage")
    });
  });

  app.put("/api/document-defaults", requireAuth, asyncRoute(async (req, res) => {
    const body = documentDefaultProfileSchema.parse(req.body);
    const store = getStore();
    const assetAvailable = (items: Array<{ id: string; teamId: string; enabled: boolean }>, id: string) => !id || items.some((item) => item.id === id && item.teamId === req.user!.teamId && item.enabled);
    if (!assetAvailable(store.documentLetterheads, body.letterheadId)
      || !assetAvailable(store.documentStamps, body.stampId)
      || !assetAvailable(store.documentSignatures, body.signatureId)) {
      res.status(400).json({ message: "默认卖方公司、印章或签名不存在、已停用或不属于当前团队" });
      return;
    }
    const profile: DocumentDefaultProfile = {
      ...body,
      teamId: req.user!.teamId,
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString()
    };
    const index = store.documentDefaultProfiles.findIndex((item) => item.teamId === req.user!.teamId);
    if (index >= 0) store.documentDefaultProfiles[index] = profile;
    else store.documentDefaultProfiles.push(profile);
    await store.persist();
    res.json({ profile });
  }));

  app.post("/api/document-assets/letterheads", requireAuth, asyncRoute(async (req, res) => {
    const body = documentLetterheadSchema.parse(req.body);
    const store = getStore();
    const existing = body.id ? store.documentLetterheads.find((item) => item.id === body.id && item.teamId === req.user!.teamId) : undefined;
    if (body.id && !existing) {
      res.status(404).json({ message: "卖方公司不存在或不属于当前团队" });
      return;
    }
    const logoUrl = body.logoUrl ? documentAssetUrlForLocalFile(body.logoUrl) : "";
    if (body.logoUrl && !logoUrl) {
      res.status(400).json({ message: "卖方公司 Logo 必须先上传到本系统" });
      return;
    }
    const linkedAssetAvailable = (items: Array<{ id: string; teamId: string; enabled: boolean }>, id: string) => !id || items.some((item) => item.id === id && item.teamId === req.user!.teamId && item.enabled);
    if (!linkedAssetAvailable(store.documentStamps, body.stampId) || !linkedAssetAvailable(store.documentSignatures, body.signatureId)) {
      res.status(400).json({ message: "卖方公司的默认印章或签名不存在、已停用或不属于当前团队" });
      return;
    }
    if (body.isDefault) store.documentLetterheads.filter((item) => item.teamId === req.user!.teamId).forEach((item) => { item.isDefault = false; });
    const asset: DocumentLetterhead = {
      ...body,
      id: existing?.id || `letterhead_${randomUUID()}`,
      logoUrl,
      logoPlacement: normalizeDocumentAssetPlacement(body.logoPlacement ?? existing?.logoPlacement),
      logoPlacements: normalizeDocumentLogoPlacements(body.logoPlacements ?? existing?.logoPlacements),
      teamId: req.user!.teamId,
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString()
    };
    if (existing) Object.assign(existing, asset);
    else store.documentLetterheads.unshift(asset);
    await store.persist();
    res.json({ asset });
  }));

  app.delete("/api/document-assets/letterheads/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const index = store.documentLetterheads.findIndex((item) => item.id === req.params.id && item.teamId === req.user!.teamId);
    if (index < 0) {
      res.status(404).json({ message: "卖方公司不存在或不属于当前团队" });
      return;
    }
    if (store.tradeDocuments.some((item) => item.teamId === req.user!.teamId && item.letterheadId === req.params.id)) {
      store.documentLetterheads[index].enabled = false;
      store.documentLetterheads[index].isDefault = false;
      store.documentLetterheads[index].updatedAt = new Date().toISOString();
    } else {
      store.documentLetterheads.splice(index, 1);
    }
    await store.persist();
    res.json({ ok: true });
  }));

  app.post("/api/document-assets/stamps", requireAuth, asyncRoute(async (req, res) => {
    const body = documentStampSchema.parse(req.body);
    const store = getStore();
    const existing = body.id ? store.documentStamps.find((item) => item.id === body.id && item.teamId === req.user!.teamId) : undefined;
    if (body.id && !existing) {
      res.status(404).json({ message: "印章不存在或不属于当前团队" });
      return;
    }
    const imageUrl = documentAssetUrlForLocalFile(body.imageUrl);
    if (!imageUrl) {
      res.status(400).json({ message: "印章图片必须先上传到本系统" });
      return;
    }
    if (body.isDefault) store.documentStamps.filter((item) => item.teamId === req.user!.teamId).forEach((item) => { item.isDefault = false; });
    const asset: DocumentStamp = {
      ...body,
      id: existing?.id || `stamp_${randomUUID()}`,
      imageUrl,
      placement: normalizeDocumentAssetPlacement(body.placement ?? existing?.placement),
      teamId: req.user!.teamId,
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString()
    };
    if (existing) Object.assign(existing, asset);
    else store.documentStamps.unshift(asset);
    await store.persist();
    res.json({ asset });
  }));

  app.delete("/api/document-assets/stamps/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const index = store.documentStamps.findIndex((item) => item.id === req.params.id && item.teamId === req.user!.teamId);
    if (index < 0) {
      res.status(404).json({ message: "印章不存在或不属于当前团队" });
      return;
    }
    if (store.tradeDocuments.some((item) => item.teamId === req.user!.teamId && item.stampId === req.params.id)) {
      store.documentStamps[index].enabled = false;
      store.documentStamps[index].isDefault = false;
      store.documentStamps[index].updatedAt = new Date().toISOString();
    } else {
      store.documentStamps.splice(index, 1);
    }
    await store.persist();
    res.json({ ok: true });
  }));

  app.post("/api/document-assets/signatures", requireAuth, asyncRoute(async (req, res) => {
    const body = documentSignatureSchema.parse(req.body);
    const store = getStore();
    const existing = body.id ? store.documentSignatures.find((item) => item.id === body.id && item.teamId === req.user!.teamId) : undefined;
    if (body.id && !existing) {
      res.status(404).json({ message: "签名不存在或不属于当前团队" });
      return;
    }
    const imageUrl = documentAssetUrlForLocalFile(body.imageUrl);
    if (!imageUrl) {
      res.status(400).json({ message: "签名图片必须先上传到本系统" });
      return;
    }
    if (body.isDefault) store.documentSignatures.filter((item) => item.teamId === req.user!.teamId).forEach((item) => { item.isDefault = false; });
    const asset: DocumentSignature = {
      ...body,
      id: existing?.id || `signature_${randomUUID()}`,
      imageUrl,
      teamId: req.user!.teamId,
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString()
    };
    if (existing) Object.assign(existing, asset);
    else store.documentSignatures.unshift(asset);
    await store.persist();
    res.json({ asset });
  }));

  app.delete("/api/document-assets/signatures/:id", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const index = store.documentSignatures.findIndex((item) => item.id === req.params.id && item.teamId === req.user!.teamId);
    if (index < 0) {
      res.status(404).json({ message: "签名不存在或不属于当前团队" });
      return;
    }
    if (store.tradeDocuments.some((item) => item.teamId === req.user!.teamId && item.signatureId === req.params.id)) {
      store.documentSignatures[index].enabled = false;
      store.documentSignatures[index].isDefault = false;
      store.documentSignatures[index].updatedAt = new Date().toISOString();
    } else {
      store.documentSignatures.splice(index, 1);
    }
    await store.persist();
    res.json({ ok: true });
  }));

  app.get("/api/trade-documents/history", requireAuth, asyncRoute(async (req, res) => {
    await restoreLegacyImportedDocumentImages(req.user!);
    const store = getStore();
    const query = String(req.query.q || "").trim().toLowerCase();
    const type = String(req.query.type || "").trim();
    const status = String(req.query.status || "").trim();
    const customerId = String(req.query.customerId || "").trim();
    const dealId = String(req.query.dealId || "").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const pageSize = Math.min(50, Math.max(10, Number.parseInt(String(req.query.pageSize || "20"), 10) || 20));
    const visible = store.tradeDocuments
      .filter((document) => canSeeOwner(req.user!, document.ownerId, document.teamId))
      .filter((document) => !type || document.type === type)
      .filter((document) => !status || document.status === status)
      .filter((document) => !customerId || document.customerId === customerId)
      .filter((document) => !dealId || document.dealId === dealId)
      .filter((document) => !from || document.issueDate >= from)
      .filter((document) => !to || document.issueDate <= to)
      .filter((document) => {
        if (!query) return true;
        const customer = store.customers.find((item) => item.id === document.customerId);
        const deal = store.deals.find((item) => item.id === document.dealId);
        return [document.title, document.number, document.buyer, document.seller, customer?.company, deal?.title]
          .filter(Boolean).join(" ").toLowerCase().includes(query);
      })
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const total = visible.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, pageCount);
    res.json({ documents: visible.slice((safePage - 1) * pageSize, safePage * pageSize), total, page: safePage, pageSize, pageCount });
  }));

  app.get("/api/quote-history", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const mode = String(req.query.mode || "records").trim() === "product" ? "product" : "records";
    const query = String(req.query.q || "").trim().toLowerCase();
    const customerId = String(req.query.customerId || "").trim();
    const customerSearch = String(req.query.customerSearch || "").trim().toLowerCase();
    const dealId = String(req.query.dealId || "").trim();
    const dealSearch = String(req.query.dealSearch || "").trim().toLowerCase();
    const product = String(req.query.product || "").trim().toLowerCase();
    const country = String(req.query.country || "").trim().toLowerCase();
    const documentType = String(req.query.documentType || "").trim();
    const currency = String(req.query.currency || "").trim().toUpperCase();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const recordId = String(req.query.recordId || "").trim();
    const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
    const pageSize = Math.min(50, Math.max(10, Number.parseInt(String(req.query.pageSize || "20"), 10) || 20));
    const visible = store.quoteHistory
      .filter((record) => canSeeOwner(req.user!, record.ownerId, record.teamId))
      .filter((record) => !recordId || record.id === recordId)
      .filter((record) => !customerId || record.customerId === customerId)
      .filter((record) => !customerSearch || record.customerName.toLowerCase().includes(customerSearch))
      .filter((record) => !country || (store.customers.find((customer) => customer.id === record.customerId)?.country || "").trim().toLowerCase().includes(country))
      .filter((record) => !dealId || record.dealId === dealId)
      .filter((record) => !dealSearch || dealSearch.split(/\s*[·|/]\s*/u).filter(Boolean).every((term) => [record.dealTitle, record.customerName].join(" ").toLowerCase().includes(term)))
      .filter((record) => !documentType || record.documentType === documentType)
      .filter((record) => !currency || record.currency === currency)
      .filter((record) => !from || record.quotedAt.slice(0, 10) >= from)
      .filter((record) => !to || record.quotedAt.slice(0, 10) <= to)
      .filter((record) => !product || record.items.some((item) =>
        [item.product, item.model, item.productId].join(" ").toLowerCase().includes(product)))
      .filter((record) => {
        if (!query) return true;
        return [record.customerName, record.dealTitle, record.documentNumber, record.operatorName,
          ...record.items.flatMap((item) => [item.product, item.model])]
          .join(" ").toLowerCase().includes(query);
      })
      .sort((left, right) => right.quotedAt.localeCompare(left.quotedAt));
    const total = visible.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, pageCount);
    const totals = visible.reduce<Record<string, number>>((summary, record) => {
      summary[record.currency] = Math.round(((summary[record.currency] || 0) + record.totalAmount) * 100) / 100;
      return summary;
    }, {});
    const productAnalysis = mode === "product" ? (() => {
      type ProductQuoteGroup = {
        productId: string;
        product: string;
        model: string;
        country: string;
        currency: string;
        prices: number[];
        recordIds: Set<string>;
        latest?: { quotedAt: string; unitPrice: number; customerName: string; documentNumber: string };
      };
      type PriceRangeGroup = {
        country?: string;
        currency: string;
        prices: number[];
        recordIds: Set<string>;
        countries: Set<string>;
        latest?: { quotedAt: string; unitPrice: number };
      };
      const groups = new Map<string, ProductQuoteGroup>();
      const overallGroups = new Map<string, PriceRangeGroup>();
      const countryGroups = new Map<string, PriceRangeGroup>();
      visible.forEach((record) => {
        const country = store.customers.find((customer) => customer.id === record.customerId)?.country?.trim() || "未填写国家";
        record.items.forEach((item) => {
          const itemText = [item.product, item.model, item.productId].join(" ").toLowerCase();
          if (product && !itemText.includes(product)) return;
          const key = `${quoteItemKey(item)}|${country}|${record.currency}`;
          const group = groups.get(key) || {
            productId: item.productId,
            product: item.product,
            model: item.model,
            country,
            currency: record.currency,
            prices: [],
            recordIds: new Set<string>()
          };
          group.prices.push(item.unitPrice);
          group.recordIds.add(record.id);
          if (!group.latest || record.quotedAt > group.latest.quotedAt) {
            group.latest = { quotedAt: record.quotedAt, unitPrice: item.unitPrice, customerName: record.customerName, documentNumber: record.documentNumber };
          }
          groups.set(key, group);
          const updateRange = (map: Map<string, PriceRangeGroup>, rangeKey: string, range: PriceRangeGroup) => {
            range.prices.push(item.unitPrice);
            range.recordIds.add(record.id);
            range.countries.add(country);
            if (!range.latest || record.quotedAt > range.latest.quotedAt) range.latest = { quotedAt: record.quotedAt, unitPrice: item.unitPrice };
            map.set(rangeKey, range);
          };
          updateRange(overallGroups, record.currency, overallGroups.get(record.currency) || { currency: record.currency, prices: [], recordIds: new Set<string>(), countries: new Set<string>() });
          const countryKey = `${country}|${record.currency}`;
          updateRange(countryGroups, countryKey, countryGroups.get(countryKey) || { country, currency: record.currency, prices: [], recordIds: new Set<string>(), countries: new Set<string>() });
        });
      });
      const rangeRows = (source: Map<string, PriceRangeGroup>) => [...source.values()].map((group) => ({
        country: group.country || "",
        currency: group.currency,
        quoteCount: group.recordIds.size,
        countryCount: group.countries.size,
        minUnitPrice: Math.min(...group.prices),
        maxUnitPrice: Math.max(...group.prices),
        averageUnitPrice: Math.round((group.prices.reduce((sum, price) => sum + price, 0) / group.prices.length) * 100) / 100,
        latestUnitPrice: group.latest?.unitPrice || 0,
        latestQuotedAt: group.latest?.quotedAt || ""
      })).sort((left, right) => `${left.country}${left.currency}`.localeCompare(`${right.country}${right.currency}`));
      const rows = [...groups.values()].map((group) => {
        const minUnitPrice = Math.min(...group.prices);
        const maxUnitPrice = Math.max(...group.prices);
        const averageUnitPrice = Math.round((group.prices.reduce((sum, price) => sum + price, 0) / group.prices.length) * 100) / 100;
        return {
          productId: group.productId,
          product: group.product,
          model: group.model,
          country: group.country,
          currency: group.currency,
          quoteCount: group.recordIds.size,
          minUnitPrice,
          maxUnitPrice,
          averageUnitPrice,
          latestUnitPrice: group.latest?.unitPrice || 0,
          latestQuotedAt: group.latest?.quotedAt || "",
          latestCustomerName: group.latest?.customerName || "",
          latestDocumentNumber: group.latest?.documentNumber || "",
          recordIds: [...group.recordIds]
        };
      }).sort((left, right) => `${left.product}${left.model}${left.country}${left.currency}`.localeCompare(`${right.product}${right.model}${right.country}${right.currency}`));
      const detailRecords = visible.filter((record) => record.items.some((item) => {
        const itemText = [item.product, item.model, item.productId].join(" ").toLowerCase();
        return !product || itemText.includes(product);
      })).slice(0, 200);
      return { rows, overall: rangeRows(overallGroups), countryRanges: rangeRows(countryGroups), detailRecords, totalRecords: visible.length };
    })() : undefined;
    res.json({
      records: visible.slice((safePage - 1) * pageSize, safePage * pageSize),
      total,
      page: safePage,
      pageSize,
      pageCount,
      summary: {
        recordCount: total,
        customerCount: new Set(visible.map((record) => record.customerId)).size,
        dealCount: new Set(visible.map((record) => record.dealId)).size,
        productCount: new Set(visible.flatMap((record) => record.items.map((item) => quoteItemKey(item)))).size,
        totals
      },
      productAnalysis
    });
  }));

  app.get("/api/quote-history/:id", requireAuth, asyncRoute(async (req, res) => {
    const record = getStore().quoteHistory.find((item) => item.id === req.params.id && canSeeOwner(req.user!, item.ownerId, item.teamId));
    if (!record) {
      res.status(404).json({ message: "报价记录不存在或无权访问" });
      return;
    }
    res.json({ record });
  }));

  app.post("/api/trade-documents", requireAuth, asyncRoute(async (req, res) => {
    const body = documentBodySchema.parse(req.body);
    const store = getStore();
    const deal = body.dealId ? store.deals.find((item) => item.id === body.dealId && canSeeOwner(req.user!, item.ownerId, item.teamId)) : undefined;
    if (body.dealId && !deal) {
      res.status(404).json({ message: "关联商机不存在" });
      return;
    }
    const customerId = body.customerId || deal?.customerId || "";
    const customer = customerId ? store.customers.find((item) => item.id === customerId && canSeeOwner(req.user!, item.ownerId, item.teamId)) : undefined;
    if (customerId && !customer) {
      res.status(404).json({ message: "关联客户不存在" });
      return;
    }
    if (deal && body.customerId && deal.customerId !== body.customerId) {
      res.status(400).json({ message: "单据客户与商机关联客户不一致" });
      return;
    }
    const completedBody = applyDocumentCreationDefaults({ ...body, customerId }, req.user!, customer, deal, new Set(Object.keys(req.body || {})));
    if (!completedBody.seller.trim()) {
      res.status(400).json({ message: "请填写卖方公司，或先在单据默认配置中维护公司资料" });
      return;
    }
    const revision = body.revision || (body.dealId
      ? Math.max(0, ...store.tradeDocuments.filter((item) => item.dealId === body.dealId && item.type === body.type).map((item) => item.revision || 1)) + 1
      : 1);
    const document = normalizeDocument({ ...completedBody, revision }, req.user!);
    store.tradeDocuments.unshift(document);
    if (deal) {
      createDealEvent({
        dealId: deal.id,
        type: "document",
        content: `${document.type} ${document.number} v${document.revision} 已创建`,
        operatorId: req.user!.id,
        fromStage: deal.stage,
        toStage: deal.stage,
        nextAction: deal.nextAction,
        nextActionAt: deal.nextActionAt,
        relatedDocumentId: document.id
      });
    }
    const dealSync = syncDealPricingFromDocument(document, req.user!);
    await store.persist();
    res.json({ document, dealSync });
  }));

  app.patch("/api/trade-documents/:id", requireAuth, asyncRoute(async (req, res) => {
    const body = documentBodySchema.parse(req.body);
    const store = getStore();
    const index = store.tradeDocuments.findIndex((document) => document.id === req.params.id);
    const existing = index >= 0 ? store.tradeDocuments[index] : undefined;
    if (!existing || !canSeeOwner(req.user!, existing.ownerId, existing.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (existing.status === "approved" || existing.status === "exported" || existing.status === "void") {
      res.status(409).json({ message: "已审批、已导出或已作废的单据不能直接覆盖，请先另存新版本" });
      return;
    }
    if (body.dealId && body.dealId !== existing.dealId) {
      res.status(400).json({ message: "单据创建后不能更换关联商机" });
      return;
    }
    const document = normalizeDocument({
      ...body,
      customerId: existing.customerId,
      dealId: existing.dealId,
      revision: existing.revision
    }, req.user!, existing);
    const auditFields = [
      "title", "number", "issueDate", "buyer", "buyerAddress", "buyerContact", "seller",
      "sellerAddress", "currency", "incoterm", "paymentTerm", "shippingMethod",
      "portLoading", "portDischarge", "validityDate", "bankInfo", "notes", "templateStyle", "language", "status"
    ] as const;
    auditFields.forEach((field) => appendDocumentAudit(document, field, existing[field], document[field], req.user!));
    store.tradeDocuments[index] = document;
    const dealSync = syncDealPricingFromDocument(document, req.user!);
    await store.persist();
    res.json({ document, dealSync });
  }));

  app.post("/api/trade-documents/:id/revision", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const source = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!source || !canSeeOwner(req.user!, source.ownerId, source.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    const revision = Math.max(0, ...store.tradeDocuments
      .filter((item) => item.number.split("-R")[0] === source.number.split("-R")[0] && item.type === source.type)
      .map((item) => item.revision || 1)) + 1;
    const baseNumber = source.number.replace(/-R\d+$/, "");
    const document: TradeDocument = {
      ...source,
      id: `td_${Date.now()}`,
      number: `${baseNumber}-R${revision}`,
      title: `${source.title.replace(/\s+v\d+$/, "")} v${revision}`,
      revision,
      status: "draft",
      approvalNote: "",
      approvedAt: undefined,
      approvedBy: undefined,
      audits: [],
      sendRecords: [],
      updatedAt: new Date().toISOString(),
      items: source.items.map((item, index) => ({ ...item, id: `tdi_${Date.now()}_${index}` }))
    };
    store.tradeDocuments.unshift(document);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/convert", requireAuth, asyncRoute(async (req, res) => {
    const targetType = String(req.body?.targetType || "").trim();
    const allowedTypes = new Set(["PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"]);
    if (!allowedTypes.has(targetType)) {
      res.status(400).json({ message: "不支持的目标单据类型" });
      return;
    }
    const store = getStore();
    const source = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!source || !canSeeOwner(req.user!, source.ownerId, source.teamId)) {
      res.status(404).json({ message: "源单据不存在或无权访问" });
      return;
    }
    const type = targetType as TradeDocument["type"];
    const revision = Math.max(0, ...store.tradeDocuments
      .filter((item) => item.dealId === source.dealId && item.type === type)
      .map((item) => item.revision || 1)) + 1;
    const baseNumber = `${type}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${String(Date.now()).slice(-5)}`;
    const existingPackages = source.templateData?.packages || [];
    const derivedPackages = type === "MARKS" && !existingPackages.length
      ? source.items
          .filter((item) => item.lineType !== "shipping_cost")
          .flatMap((item, itemIdx) => {
            const count = Math.min(20, Math.max(1, Math.round(Number(item.packageCount || 1))));
            const perGross = Number(item.weightKg || 0) > 0 ? Number((Number(item.weightKg) / count).toFixed(1)) : 0;
            const perNet = perGross > 0 ? Number((perGross * 0.9).toFixed(1)) : 0;
            return Array.from({ length: count }, (_, pkgIdx) => ({
              id: `pkg_${Date.now()}_${itemIdx}_${pkgIdx}`,
              label: count > 1 ? `${item.product} (${pkgIdx + 1}/${count})` : item.product,
              contents: `${item.quantity} ${item.unit || "PCS"} ${item.product}`.trim(),
              model: item.model || "",
              netWeight: perNet,
              grossWeight: perGross,
              dimensions: "",
              destination: source.portDischarge || ""
            }));
          })
          .slice(0, 60)
      : existingPackages;
    const nextTemplateData = type === "MARKS"
      ? {
          ...(source.templateData || {}),
          orderNo: source.templateData?.orderNo || source.number,
          packages: derivedPackages
        }
      : source.templateData;
    const document: TradeDocument = {
      ...source,
      id: `td_${Date.now()}`,
      type,
      title: `${type} 由 ${source.type} ${source.number} 转换`,
      number: revision > 1 ? `${baseNumber}-R${revision}` : baseNumber,
      revision,
      derivedFromDocumentId: source.id,
      derivedFromType: source.type,
      templateStyle: type === "MARKS" ? "custom-c" : source.templateStyle,
      templateData: nextTemplateData,
      status: "draft",
      approvalNote: "",
      approvedAt: undefined,
      approvedBy: undefined,
      audits: [{
        id: `tda_${Date.now()}_convert`, field: "convertedFrom", oldValue: "", newValue: `${source.type} ${source.number}`,
        operatorId: req.user!.id, operatorName: req.user!.name, createdAt: new Date().toISOString()
      }],
      sendRecords: [],
      updatedAt: new Date().toISOString(),
      items: source.items.map((item, index) => ({ ...item, id: `tdi_${Date.now()}_${index}` }))
    };
    store.tradeDocuments.unshift(document);
    await store.persist();
    res.json({ document });
  }));

  app.patch("/api/trade-documents/:id/excel-options", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      letterheadId: z.string().trim().max(64).optional().default(""),
      stampId: z.string().trim().max(64).optional().default(""),
      signatureId: z.string().trim().max(64).optional().default(""),
      includeProductImages: z.boolean().optional().default(false)
    }).parse(req.body);
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    const changed = (document.letterheadId || "") !== body.letterheadId
      || (document.stampId || "") !== body.stampId
      || (document.signatureId || "") !== body.signatureId
      || Boolean(document.includeProductImages) !== body.includeProductImages;
    if (changed && ["approved", "exported"].includes(document.status)) {
      res.status(409).json({ message: "已审批或已导出的单据不能更换抬头、印章、签名或图片设置，请先另存新版本" });
      return;
    }
    const oldSelection = `${document.letterheadId || ""}|${document.stampId || ""}|${document.signatureId || ""}|${Boolean(document.includeProductImages)}`;
    const candidate: TradeDocument = {
      ...document,
      letterheadId: body.letterheadId || undefined,
      stampId: body.stampId || undefined,
      signatureId: body.signatureId || undefined,
      includeProductImages: body.includeProductImages
    };
    try {
      applyDocumentAssetSelection(candidate, req.user!, document);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "Excel 选项无效" });
      return;
    }
    Object.assign(document, candidate);
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "excelOptions", oldSelection, `${document.letterheadId || ""}|${document.stampId || ""}|${document.signatureId || ""}|${Boolean(document.includeProductImages)}`, req.user!);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/submit-approval", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (!["draft", "ready", "rejected"].includes(document.status)) {
      res.status(400).json({ message: "当前单据状态不能提交审批" });
      return;
    }
    const oldStatus = document.status;
    document.status = "pending_approval";
    document.approvalNote = String(req.body?.note || "");
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "status", oldStatus, document.status, req.user!);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/approve", requireAuth, asyncRoute(async (req, res) => {
    if (!canApproveTradeDocuments(req.user)) {
      res.status(403).json({ message: "只有主管和管理员可以审批单据" });
      return;
    }
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (document.status !== "pending_approval") {
      res.status(400).json({ message: "只有待审批单据可以审批通过" });
      return;
    }
    const oldStatus = document.status;
    document.status = "approved";
    document.approvalNote = String(req.body?.note || document.approvalNote || "");
    document.approvedAt = new Date().toISOString();
    document.approvedBy = req.user!.name;
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "status", oldStatus, document.status, req.user!);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/reject", requireAuth, asyncRoute(async (req, res) => {
    if (!canApproveTradeDocuments(req.user)) {
      res.status(403).json({ message: "只有主管和管理员可以驳回单据" });
      return;
    }
    const note = String(req.body?.note || "").trim();
    if (!note) {
      res.status(400).json({ message: "驳回必须填写原因" });
      return;
    }
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (document.status !== "pending_approval") {
      res.status(400).json({ message: "只有待审批单据可以驳回" });
      return;
    }
    const oldStatus = document.status;
    document.status = "rejected";
    document.approvalNote = note;
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "status", oldStatus, document.status, req.user!);
    appendDocumentAudit(document, "approvalNote", "", note, req.user!);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/void", requireAuth, asyncRoute(async (req, res) => {
    const note = String(req.body?.note || "").trim() || "单据作废";
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (document.status === "void") {
      res.status(409).json({ message: "该单据已经作废" });
      return;
    }
    if (["approved", "exported"].includes(document.status) && !canApproveTradeDocuments(req.user)) {
      res.status(403).json({ message: "已审批或已导出的单据仅主管或管理员可作废" });
      return;
    }
    const oldStatus = document.status;
    document.status = "void";
    document.approvalNote = note;
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "status", oldStatus, "void", req.user!);
    appendDocumentAudit(document, "voidReason", "", note, req.user!);
    await store.persist();
    res.json({ document });
  }));

  app.post("/api/trade-documents/:id/send", requireAuth, asyncRoute(async (req, res) => {
    const channel = ["email", "whatsapp", "wechat", "manual"].includes(req.body?.channel) ? req.body.channel : "manual";
    const recipient = String(req.body?.recipient || "").trim();
    if (!recipient) {
      res.status(400).json({ message: "请填写发送对象" });
      return;
    }
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (!["approved", "exported"].includes(document.status)) {
      res.status(409).json({ message: "单据审批通过后才能记录发送" });
      return;
    }
    const record: TradeDocumentSendRecord = {
      id: `tds_${Date.now()}`,
      channel,
      recipient,
      message: String(req.body?.message || ""),
      operatorId: req.user!.id,
      operatorName: req.user!.name,
      createdAt: new Date().toISOString()
    };
    document.sendRecords = [...(document.sendRecords || []), record];
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "send", "", `${channel}:${recipient}`, req.user!);
    await store.persist();
    res.json({ document, record });
  }));

  app.post("/api/trade-documents/:id/export", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    if (!["approved", "exported"].includes(document.status)) {
      res.status(409).json({ message: "单据审批通过后才能导出正式 PDF" });
      return;
    }
    const oldStatus = document.status;
    document.status = "exported";
    document.updatedAt = new Date().toISOString();
    appendDocumentAudit(document, "status", oldStatus, document.status, req.user!);
    const exportedAt = new Date().toISOString();
    const fingerprint = quotePricingFingerprint(document);
    const quoteRecord = store.quoteHistory.find((item) => item.documentId === document.id && item.fingerprint === fingerprint);
    if (quoteRecord) quoteRecord.exportedAt = exportedAt;
    const job = {
      id: `io_document_export_${Date.now()}`,
      name: `${document.type} 单据 PDF 导出：${document.number}`,
      type: "export" as const,
      rows: document.items.length,
      status: "done" as const,
      operatorId: req.user!.id,
      createdAt: currentMinuteText()
    };
    store.importExportJobs.unshift(job);
    await store.persist();
    res.json({ document, job, fileName: `${document.number}-${document.type}.pdf` });
  }));

  app.post("/api/trade-documents/:id/export-xlsx", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    const settings = teamSystemSettingsForTeam(document.teamId);
    if (settings.requireDocumentExcelApproval && !["approved", "exported"].includes(document.status)) {
      res.status(409).json({ message: "当前团队已开启正式 Excel 导出审批，请先完成审批" });
      return;
    }
    const templateId = String(req.body?.templateId || "").trim();
    const template = listAdvancedDocumentTemplates().find((item) => item.id === templateId);
    if (!template) {
      res.status(400).json({ message: "请选择有效的 Excel 模板" });
      return;
    }
    if (!template.recommendedTypes.includes(document.type)) {
      res.status(400).json({ message: `${template.name} 不支持当前 ${documentTypeLabelForApi(document.type)} 单据` });
      return;
    }
    try {
      const result = await exportAdvancedDocumentTemplate(templateId, documentForAdvancedExcel(document), await advancedDocumentAssets(document, req.user!));
      const oldStatus = document.status;
      document.status = "exported";
      document.updatedAt = new Date().toISOString();
      appendDocumentAudit(document, "status", oldStatus, document.status, req.user!);
      const exportedAt = new Date().toISOString();
      const fingerprint = quotePricingFingerprint(document);
      const quoteRecord = store.quoteHistory.find((item) => item.documentId === document.id && item.fingerprint === fingerprint);
      if (quoteRecord) quoteRecord.exportedAt = exportedAt;
      const job = {
        id: `io_document_xlsx_${Date.now()}`,
        name: `${document.type} 单据 Excel 导出：${document.number}`,
        type: "export" as const,
        rows: document.items.length,
        status: "done" as const,
        operatorId: req.user!.id,
        createdAt: currentMinuteText()
      };
      store.importExportJobs.unshift(job);
      await store.persist();
      const fileName = `${document.number}-${result.template.fileName}`.replace(/[\\/:*?"<>|]/g, "-");
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-GoodJob-Excel-SHA256", excelBufferSha256(result.buffer));
      res.send(result.buffer);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "高级 Excel 导出失败" });
    }
  }));

  app.post("/api/trade-documents/:id/preview-xlsx", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const document = store.tradeDocuments.find((item) => item.id === req.params.id);
    if (!document || !canSeeOwner(req.user!, document.ownerId, document.teamId)) {
      res.status(404).json({ message: "单据不存在" });
      return;
    }
    const templateId = String(req.body?.templateId || "").trim();
    const template = listAdvancedDocumentTemplates().find((item) => item.id === templateId);
    if (!template) {
      res.status(400).json({ message: "请选择有效的 Excel 模板" });
      return;
    }
    if (!template.recommendedTypes.includes(document.type)) {
      res.status(400).json({ message: `${template.name} 不支持当前 ${documentTypeLabelForApi(document.type)} 单据` });
      return;
    }
    try {
      const result = await exportAdvancedDocumentTemplate(templateId, documentForAdvancedExcel(document), await advancedDocumentAssets(document, req.user!));
      const pdf = await renderExcelBufferToPdf(result.buffer);
      const previewName = `${document.number}-${result.template.fileName.replace(/\.xlsx$/i, "")}-preview.pdf`.replace(/[\\/:*?"<>|]/g, "-");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(previewName)}"; filename*=UTF-8''${encodeURIComponent(previewName)}`);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-GoodJob-Excel-SHA256", excelBufferSha256(result.buffer));
      res.send(pdf);
    } catch (error) {
      res.status(error instanceof ExcelPreviewUnavailableError ? 503 : 400).json({
        message: error instanceof Error ? error.message : "Excel 预览失败"
      });
    }
  }));

  app.post("/api/customs-documents/export", requireAuth, asyncRoute(async (req, res) => {
    const store = getStore();
    const { customsDocument } = req.body;

    if (!customsDocument || !customsDocument.dealId) {
      res.status(400).json({ message: "报关资料数据不完整" });
      return;
    }

    const deal = store.deals.find((item) => item.id === customsDocument.dealId);
    if (!deal || !canSeeOwner(req.user!, deal.ownerId, deal.teamId)) {
      res.status(404).json({ message: "商机不存在" });
      return;
    }

    const customer = store.customers.find((item) =>
      item.id === customsDocument.customerId
      && item.id === deal.customerId
      && canSeeOwner(req.user!, item.ownerId, item.teamId)
    );
    if (!customer) {
      res.status(404).json({ message: "客户不存在" });
      return;
    }

    const exportIssues = customsDocumentExportIssues(customsDocument);
    if (exportIssues.length) {
      res.status(422).json({
        message: `请先补齐：${exportIssues.slice(0, 4).join("、")}${exportIssues.length > 4 ? ` 等${exportIssues.length}项` : ""}`,
        missingFields: exportIssues
      });
      return;
    }

    try {
      const excelBuffer = exportCustomsDocumentToExcel(customsDocument, customer, deal);

      // 创建导出任务记录
      const job = {
        id: `io_customs_export_${Date.now()}`,
        name: `报关资料导出：${customer.company}`,
        type: "export" as const,
        rows: customsDocument.items.length,
        status: "done" as const,
        operatorId: req.user!.id,
        createdAt: currentMinuteText()
      };
      store.importExportJobs.unshift(job);
      await store.persist();

      // 设置响应头
      const downloadName = `${customer.company}-报关资料-${customsDocument.issueDate}.xlsx`;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="customs-${customsDocument.issueDate}.xlsx"; filename*=UTF-8''${encodeURIComponent(downloadName)}`
      );
      res.send(excelBuffer);
    } catch (error) {
      console.error("报关资料导出失败:", error);
      res.status(500).json({ message: "导出失败" });
    }
  }));

  app.post("/api/document-assets/upload", requireAuth, asyncRoute(async (req, res) => {
    const body = documentAssetUploadSchema.parse(req.body);
    let image: ReturnType<typeof decodeVerifiedDocumentImage>;
    try {
      image = decodeVerifiedDocumentImage(body.image, body.mime);
    } catch (error) {
      res.status(400).json({ message: error instanceof Error ? error.message : "图片格式无效" });
      return;
    }
    const fileName = `document-${body.kind}-${req.user!.teamId.replace(/[^A-Za-z0-9_-]/g, "_")}-${randomUUID()}.${image.extension}`;
    await mkdir(uploadsDir, { recursive: true });
    await writeFile(path.join(uploadsDir, fileName), image.buffer, { flag: "wx" });
    res.json({ imageUrl: `/uploads/${fileName}` });
  }));
}
