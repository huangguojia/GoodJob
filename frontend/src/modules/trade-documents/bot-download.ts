/**
 * BOT 军团「下载」：作战室里的下载按钮走这里。
 * 样式完全交给单据平台：PDF 用单据平台的预览渲染，Excel 用单据平台的模板导出。
 */
import { activateNavView, state } from "../../prototype-api";
import type { TradeDocument } from "../models";
import { qs } from "../shared";
import { api } from "../ui";
import { renderTradeDocuments } from "./editor";
import { downloadAdvancedExcel } from "./import";
import { downloadActiveDocumentPdfWithTheme } from "./preview";

export interface BotDocumentDownload {
  format: "pdf" | "xlsx";
  documentId: string;
  documentNumber: string;
  theme?: string;
  themeSource?: "boss" | "document_default";
  templateId?: string;
}

async function loadDocument(dl: BotDocumentDownload): Promise<TradeDocument> {
  const local = state.tradeDocuments.find((d) => d.id === dl.documentId);
  if (local) return local;
  const res = await api<{ documents?: TradeDocument[] }>(`/api/trade-documents/history?q=${encodeURIComponent(dl.documentNumber)}&pageSize=50`);
  const found = (res.documents || []).find((d) => d.id === dl.documentId);
  if (!found) throw new Error(`单据 ${dl.documentNumber} 不存在，或你没有权限查看`);
  return found;
}

export async function runBotDocumentDownload(dl: BotDocumentDownload, button: HTMLButtonElement): Promise<void> {
  const doc = await loadDocument(dl);
  if (dl.format === "xlsx") {
    if (!dl.templateId) throw new Error("没有可用的 Excel 模板");
    await downloadAdvancedExcel(doc, dl.templateId, button);
    return;
  }
  state.tradeDocuments = [doc, ...state.tradeDocuments.filter((d) => d.id !== doc.id)].slice(0, 9);
  state.selectedDocumentId = doc.id;
  if (!qs<HTMLElement>("#documentPreview")) activateNavView("documents");
  renderTradeDocuments(state.tradeDocuments);
  await downloadActiveDocumentPdfWithTheme(dl.themeSource === "boss" ? dl.theme : undefined);
}
