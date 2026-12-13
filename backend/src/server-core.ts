// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export { app, asyncRoute, enforceIamTenantPermission, loginLimiter, synchronizeProspectQueue,
  synchronizeWhatsAppFollowup, websiteLeadLimiter } from "./server-core/app.js";
export { activeAgentBackgroundRunner, activeAgentTriggerRunner, activeCustomerMaintenanceRunner,
  activeInboundMailWatcher, activeMailCenterSync, activeOutreachSequenceRunner,
  activeProspectWorkerService, activeSalesTrainingRunner, startServer } from "./server-core/start-server.js";
export { persistCandidateChanges, requestCorrelationId, sendProspectCampaignError,
  sendProspectLeadConversionError, sendProspectQualificationError, setProspectRunEtag } from "./server-core/http.js";
export { accountUser, createInternalNotification, notifyNewLead } from "./server-core/notifications.js";
export { businessCardRecognizer, canAccessExam, canManageTraining, canSeeKnowledgeAsset,
  canUseExamQuestion, knowledgeAssetHasLink, knowledgeQualityFlags, normalizeKnowledgeSource,
  setBusinessCardRecognizerForTest, setOutboundEmailDispatchObserverForTest } from "./server-core/permissions.js";
export { dispatchOutboundEmail, emailDomainAuthentication, outboundEmailError,
  recordOutboundEmailLog, sendOutboundEmail, sendOutboundEmailFailure } from "./server-core/mail-outbound.js";
export { bankQuestions, examQuestionsFor, examReport, isSubmittedExamAttempt } from "./server-core/exam.js";
export { procurementContextForCandidate, sendProspectBatchEmail } from "./server-core/prospect-runtime.js";
export type { LeadIntake } from "./server-core/domain-shared.js";
export { createLeadFromSource, customerGradeFromHealth, customerWithPipeline, findDuplicateLead,
  findWritableCustomer, leadWritableSchema, ownedCustomersFor } from "./server-core/domain-shared.js";
export { backgroundResearchRequestSchema, buildBackgroundResearch, persistBackgroundResearchRecord } from "./server-core/research/background.js";
export { engineJobRepositoryOrNull, engineRequestWaitMs, finalizeEngineCliJob, publicEngineJob,
  runEngineCliJob, settleEngineCliJobIfDone } from "./server-core/engine-cli.js";
export { syncAcquisitionFindingsFromEvents } from "./server-core/acquisition.js";
export { companyProfileForTeam, developmentEmailEnglishContext, developmentEmailEntity,
  developmentEmailReadiness, developmentEmailResearchInput, latestBackgroundResearch,
  ocrProviderCredentialContext, teamSystemSettingsForTeam, tradeDocumentOcrProviderForTeam } from "./server-core/shared-settings.js";
export { createOutreachWritingRuntime } from "./server-core/outreach-letter.js";
export { createDealEvent, dealProductSummary, roundMoneyValue, twilioWebhookUrl } from "./server-core/misc.js";
export { agentExecutionRuntime, getAgentProspectSearchProgress, startAgentProspectSearch } from "./server-core/agent-runtime.js";
export { documentAssetUrlForLocalFile, fileIsAdmin, getProviderConnection, loadAccessibleFile,
  orderVisible, recordResourceHubEvents, uploadsDir } from "./server-core/files.js";
export { isSameProviderOpportunity, mergeProviderEvidence, normalizeCrmCompanyName,
  normalizeProviderCountry, providerEvidenceSnapshot, scheduleContactEnrichment } from "./server-core/contact-enrichment.js";
export { aiSearchStatus, allProviderStatuses, archiveExpiredTodos, nextTodoSortOrder,
  persistProviderOpportunities, prospectSearchReport, providerCatalogByCode,
  readProviderConnectionConfiguration, shouldArchiveTodo, websiteDomainKey } from "./server-core/provider-runtime.js";
export { matchReminderRule, reminderSkipReason, runReminderRuleNow } from "./server-core/scheduler.js";
export { configSupportsUseCase, currentMinuteText, getAiConfig, getAiConfigs, normalizeWebsite,
  websiteContactAiExtractor } from "./server-core/ai-config.js";
export type { OutreachSummaryRunResult } from "./server-core/outreach-summary.js";
export { sendOutreachSummaryForBatch, startOutreachSummarySweeper, sweepOutreachSummaries } from "./server-core/outreach-summary.js";
export { entityDuplicateKey } from "./entity-duplicates.js";
