// 信纸/印章/签名与 Excel 资产
import { companyNamesMatch, currentLetterheadForDocument } from "./documents.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTradeDocumentImportAnalysis, parseTradeDocumentImport, TRADE_DOCUMENT_IMPORT_MAX_BYTES, tradeDocumentImportSha256 } from "../../../trade-document-import.js";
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

async function readLocalAdvancedDocumentImage(value: string) {
  const imageUrl = documentAssetUrlForLocalFile(value);
  if (!imageUrl) return undefined;
  const filePath = path.join(uploadsDir, path.basename(imageUrl));
  const data = await readFile(filePath).catch(() => null);
  if (!data) return undefined;
  const png = data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (!png && !jpeg) return undefined;
  return { data: new Uint8Array(data), extension: png ? "png" as const : "jpg" as const };
}

export async function advancedDocumentAssets(document: TradeDocument, user: SessionUser) {
  const store = getStore();
  const productImages: Record<string, Awaited<ReturnType<typeof readLocalAdvancedDocumentImage>>> = {};
  if (document.includeProductImages) {
    for (const [index, item] of document.items.entries()) {
      const imageKey = item.id || item.productId || `item-${index + 1}`;
      if (productImages[imageKey]) continue;
      let imageUrl = documentAssetUrlForLocalFile(item.imageUrl || "");
      if (!imageUrl && item.productId) {
        const product = store.products.find((candidate) => candidate.id === item.productId && candidate.teamId === document.teamId && canSeeOwner(user, candidate.ownerId, candidate.teamId));
        imageUrl = documentAssetUrlForLocalFile(product?.imageUrl || "");
      }
      if (!imageUrl) {
        const normalized = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/gu, " ");
        const itemNames = [normalized(item.model || ""), normalized(item.product || "")].filter((value) => value.length >= 3);
        const product = store.products.find((candidate) => candidate.teamId === document.teamId
          && canSeeOwner(user, candidate.ownerId, candidate.teamId)
          && Boolean(documentAssetUrlForLocalFile(candidate.imageUrl || ""))
          && [candidate.model, candidate.nameEn, candidate.nameZh].some((value) => itemNames.includes(normalized(value || ""))));
        imageUrl = documentAssetUrlForLocalFile(product?.imageUrl || "");
      }
      if (!imageUrl) continue;
      productImages[imageKey] = await readLocalAdvancedDocumentImage(imageUrl);
    }
  }
  const compactProductImages = Object.fromEntries(Object.entries(productImages).filter((entry): entry is [string, NonNullable<typeof entry[1]>] => Boolean(entry[1])));
  // 抬头 Logo 同样取「当前卖方档案」：档案里换了 Logo，历史单据下次导出就跟着换。
  // 档案被停用、删掉、或者根本不是这家公司的（名称对不上）时，宁可不放 Logo，
  // 也不把别人家的 Logo 塞到单据上。
  const letterhead = currentLetterheadForDocument(document);
  const snapshot = document.letterheadSnapshot;
  const snapshotBelongsToSeller = Boolean(snapshot) && companyNamesMatch(snapshot!.companyName || "", document.seller);
  const logoUrl = letterhead?.logoUrl || (snapshotBelongsToSeller ? snapshot!.logoUrl : "") || "";
  return {
    logo: logoUrl ? await readLocalAdvancedDocumentImage(logoUrl) : undefined,
    logoPlacement: normalizeDocumentAssetPlacement(letterhead?.logoPlacement || (snapshotBelongsToSeller ? snapshot!.logoPlacement : undefined)),
    stamp: document.stampSnapshot?.imageUrl ? await readLocalAdvancedDocumentImage(document.stampSnapshot.imageUrl) : undefined,
    stampPlacement: normalizeDocumentAssetPlacement(document.stampSnapshot?.placement),
    signature: document.signatureSnapshot?.imageUrl ? await readLocalAdvancedDocumentImage(document.signatureSnapshot.imageUrl) : undefined,
    productImages: compactProductImages
  };
}

export async function persistImportedItemImages(
  parsed: Awaited<ReturnType<typeof parseTradeDocumentImport>>,
  importId: string,
  teamId: string
) {
  if (!parsed.embeddedImages?.length) return 0;
  await mkdir(uploadsDir, { recursive: true });
  let saved = 0;
  for (const embedded of parsed.embeddedImages) {
    const item = parsed.draft.items[embedded.itemIndex];
    if (!item || item.imageUrl) continue;
    const safeTeam = teamId.replace(/[^A-Za-z0-9_-]/gu, "_");
    const fileName = `document-item-${safeTeam}-${importId.replace(/[^A-Za-z0-9_-]/gu, "_")}-${embedded.itemIndex + 1}-${randomUUID()}.${embedded.extension}`;
    await writeFile(path.join(uploadsDir, fileName), embedded.data, { flag: "wx" });
    item.imageUrl = `/uploads/${fileName}`;
    saved += 1;
  }
  return saved;
}

const legacyDocumentImageRecoveryByUser = new Map<string, Promise<number>>();

export async function restoreLegacyImportedDocumentImages(user: SessionUser) {
  const recoveryKey = `${user.teamId}:${user.id}`;
  const activeRecovery = legacyDocumentImageRecoveryByUser.get(recoveryKey);
  if (activeRecovery) return activeRecovery;
  const recovery = (async () => {
    const store = getStore();
    let restored = 0;
    for (const analysis of store.tradeDocumentImportAnalyses) {
      if (!analysis.createdDocumentId || !canSeeOwner(user, analysis.ownerId, analysis.teamId)) continue;
      const rootDocument = store.tradeDocuments.find((document) => document.id === analysis.createdDocumentId && canSeeOwner(user, document.ownerId, document.teamId));
      if (!rootDocument) continue;

      let sourceItems = analysis.extractedDocument.items || [];
      const normalized = (value: string | undefined) => (value || "").trim().toLowerCase().replace(/[\s_-]+/gu, " ");
      if (!sourceItems.some((item) => item.imageUrl) && /^[A-Za-z0-9._-]+$/u.test(analysis.sourceStorageKey)) {
        const source = await readFile(path.join(tradeDocumentImportsDir, analysis.sourceStorageKey)).catch(() => null);
        if (source) {
          const parsed = await parseTradeDocumentImport(analysis.sourceFileName, analysis.sourceMime, source).catch(() => null);
          if (parsed) {
            await persistImportedItemImages(parsed, analysis.id, analysis.teamId);
            if (parsed.draft.items.some((item) => item.imageUrl)) {
              if (!sourceItems.length) sourceItems = parsed.draft.items;
              else sourceItems.forEach((item, index) => {
                const model = normalized(item.model);
                const product = normalized(item.product);
                const matched = parsed.draft.items.find((candidate) => model && normalized(candidate.model) === model)
                  || parsed.draft.items.find((candidate) => product && normalized(candidate.product) === product)
                  || parsed.draft.items[index];
                if (matched?.imageUrl) item.imageUrl = matched.imageUrl;
              });
              analysis.extractedDocument.items = sourceItems;
              restored += sourceItems.filter((item) => item.imageUrl).length;
            }
          }
        }
      }
      if (!sourceItems.some((item) => item.imageUrl)) continue;

      const relatedIds = new Set([rootDocument.id]);
      let added = true;
      while (added) {
        added = false;
        for (const document of store.tradeDocuments) {
          if (document.teamId !== analysis.teamId
            || !canSeeOwner(user, document.ownerId, document.teamId)
            || !document.derivedFromDocumentId
            || !relatedIds.has(document.derivedFromDocumentId)
            || relatedIds.has(document.id)) continue;
          relatedIds.add(document.id);
          added = true;
        }
      }
      for (const document of store.tradeDocuments.filter((item) => item.teamId === analysis.teamId && relatedIds.has(item.id) && canSeeOwner(user, item.ownerId, item.teamId))) {
        let documentRestored = 0;
        document.items.forEach((item, index) => {
          if (item.imageUrl) return;
          const model = normalized(item.model);
          const product = normalized(item.product);
          const matched = sourceItems.find((sourceItem) => model && normalized(sourceItem.model) === model)
            || sourceItems.find((sourceItem) => product && normalized(sourceItem.product) === product)
            || sourceItems[index];
          if (!matched?.imageUrl) return;
          item.imageUrl = matched.imageUrl;
          documentRestored += 1;
        });
        if (documentRestored) {
          document.includeProductImages = true;
          restored += documentRestored;
        }
      }
    }
    if (restored) await store.persist();
    return restored;
  })().finally(() => legacyDocumentImageRecoveryByUser.delete(recoveryKey));
  legacyDocumentImageRecoveryByUser.set(recoveryKey, recovery);
  return recovery;
}

export const tradeDocumentImportsDir = path.join(uploadsDir, ".trade-document-imports");

export function decodeVerifiedDocumentImage(image: string, declaredMime: "image/png" | "image/jpeg") {
  const encoded = image.includes(",") ? image.slice(image.indexOf(",") + 1) : image;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(encoded)) throw new Error("图片 Base64 格式无效");
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length || buffer.length > 2 * 1024 * 1024) throw new Error("图片大小必须在 2 MB 以内");
  const png = buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const actualMime = png ? "image/png" : jpeg ? "image/jpeg" : "";
  if (!actualMime || actualMime !== declaredMime) throw new Error("图片内容与声明格式不一致，仅支持真实 PNG/JPEG");
  return { buffer, extension: png ? "png" : "jpg" };
}
