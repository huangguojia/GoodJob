/**
 * 搜客模块入口。
 *
 * 实现按职责拆到同目录各文件；这里只做 re-export，导出面与拆分前逐个相同，
 * 因此全仓 `from "./modules/prospecting"` 的引用路径无需任何改动。
 */

export {
  prospectRadarController,
  prospectRadarActiveJobId,
  buildProspectPoolRadarModel,
  renderProspectPoolRadarMetrics,
  destroyProspectRadar,
  closeProspectRadar,
  openProspectRadar,
  openProspectPoolRadar,
  syncProspectRadar
} from "./radar";

export {
  leadFinderMode,
  currentLeadFinderTitle,
  currentLeadFinderSubtitle,
  currentLeadFinderSources,
  superWebProviders,
  selectedSuperWebProviderIds,
  superMapProviders,
  selectedSuperMapProviderIds,
  selectedSuperAiDiscoveryProviderIds,
  superWebSearchMode,
  superMapSearchMode,
  superAiDiscoveryMode,
  renderSuperWebSearchOption,
  renderSuperMapSearchOption,
  renderSuperAiDiscoveryOption,
  toggleSuperWebSearch,
  toggleSuperMapSearch,
  toggleSuperAiDiscovery,
  renderSuperSearchPreview,
  setLeadFinderMode,
  leadFinderAiReadiness,
  syncLeadFinderStartState,
  applyBriefMode,
  fillLeadAiPreview,
  populateLeadCountryDatalist,
  currentLeadFinderResultJob,
  currentLeadFinderResults
} from "./super-search";

export {
  renderWebsiteOpportunities,
  collectWebsiteRows,
  websiteDomain,
  normalizeWebsiteLink,
  leadFinderScore,
  leadFinderDuplicateState,
  leadFinderFilteredRows,
  PROSPECT_PAGE_SIZE,
  prospectStatusMeta,
  formatProspectJoinedAt,
  prospectBuyerRoleBadge,
  prospectFilteredRows,
  selectedProspect,
  renderProspectLookupDiagnosis,
  leadFinderLookupValue,
  requestProspectExclusion,
  updateProspectBatch,
  openProspectLead,
  prospectRequestId
} from "./list";

export {
  renderProcurementContextPanel,
  bindProcurementContextActions
} from "./procurement";

export {
  researchRunningBadgeHtml,
  prospectResearchRunning,
  renderProspectMailPreview,
  prospectResearchButtonLabel,
  prospectMailGenerateLabel,
  fillProspectResearchSourceSelect,
  generateProspectMailDraft,
  loadProspectQualification,
  renderProspectDetail,
  loadProspectResearchHistory,
  runProspectBackgroundResearch,
  prospectEmailEligibilityBadge,
  syncSelectedProspects,
  sendProspectDevelopmentEmail
} from "./detail";

export {
  latestWebsiteProbe,
  latestContactEnrichment,
  renderWebsiteDiscoveryPanel,
  websiteProbePolicyBlockReason,
  websiteContactDisplay,
  websiteContactPersonDisplay,
  renderWebsiteProbePanel,
  renderExtractedContactsPanel,
  startContactEnrichment,
  enrichSelectedProspectContacts,
  startWebsiteProbe
} from "./probe";

export {
  buildLeadFinderJobDetails,
  leadFinderJobStatusText,
  leadFinderJobStatusTone,
  isLeadFinderJobTerminal,
  primaryLeadFinderLiveJob,
  leadFinderLiveStage,
  leadFinderLiveElapsed,
  leadFinderSourceWaitText,
  leadFinderWaitState,
  leadFinderLiveTransportLabel,
  scrollLeadFinderLiveToLatest
} from "./live";
