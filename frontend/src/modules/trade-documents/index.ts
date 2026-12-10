/**
 * 外贸单证模块入口。
 *
 * 实现按职责拆到同目录各文件；这里只做 re-export，导出面与拆分前逐个相同，
 * 因此全仓 `from "./modules/trade-documents"` 的引用路径无需任何改动。
 */

export {
  bindDocumentLogoInline,
  openDocumentAssetManager
} from "./assets";

export {
  defaultTradeDocument,
  saveDocumentDefaults,
  applyMatchedSellerToEditor,
  applyDocumentCustomerDefaults
} from "./defaults";

export {
  renderJobs,
  formatDocumentMoney,
  formatDocumentTableMoney,
  todayDateInput,
  activeTradeDocument,
  renderTradeDocuments,
  documentTypeLabel,
  advancedDocumentCategoryLabels,
  uploadDocumentImage,
  openDocumentConversion,
  setDocumentWorkspaceMode,
  fillDocumentEditor,
  updateActiveDocument,
  submitDocumentApproval,
  approveActiveDocument,
  rejectActiveDocument,
  voidActiveDocument,
  sendActiveDocument,
  createDocumentRevision,
  setDocumentType,
  currentDocumentType,
  renderDocumentPackages,
  renderDocumentPackagingPlanSummary,
  syncDocumentPackagingPlan,
  applyPackagingPlanToDocument,
  pickDocumentPackagingPlan,
  clearDocumentPackagingPlan,
  addDocumentPackage,
  fillDocumentPackagesFromItems,
  syncCustomCFieldsVisibility,
  syncShippingCostLabel,
  resolveDocumentItemImage,
  collectDocumentDraft,
  restoreLockedDocumentRelation,
  DOC_PINNED_TEMPLATE_STYLES,
  DOC_TEMPLATE_LABELS,
  docTemplateLabel,
  addDocumentItem,
  openNewDocument,
  renderDocThemeSwatches,
  applyDataSource
} from "./editor";

export type {
  AdvancedDocumentTemplate
} from "./editor";

export {
  loadDocumentHistory,
  resetDocumentHistoryFilters,
  setQuoteHistoryMode,
  loadQuoteHistory,
  resetQuoteHistoryFilters,
  openQuoteHistoryForDeal
} from "./history";

export {
  downloadAdvancedExcel,
  openTradeDocumentImport,
  openTradeDocumentOcr,
  assertImportFile,
  importCustomersFromFile,
  exportCustomers,
  downloadCustomerTemplate
} from "./import";

export {
  openProductPicker
} from "./picker";

export {
  renderDocumentPreview,
  exportTradeDocumentPdf,
  exportTradeDocumentWord,
  printDocumentPreview
} from "./preview";
