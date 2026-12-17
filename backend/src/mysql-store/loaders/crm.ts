// 读取：用户/客户/线索/商机/待办/日志/服务商
import { MysqlQuerySource, mysqlIsoDate, mysqlJson, parseJsonArray } from "./trade.js";
import { rows } from "./../schema/helpers.js";
import { customerPoolProfileFromJson } from "../../customer-pool/profile.js";
import mysql from "mysql2/promise";
import {
  createCredentialRef,
  decryptAiModelApiKey,
  decryptMailCredential,
  encryptAiModelApiKey,
  encryptMailCredential,
  encryptProviderConfiguration,
  isEncryptedMailCredential,
  isEncryptedAiModelApiKey,
  validateProviderCredentialSecurity
} from "../../credential-security.js";
import type { LogEntry, OutboundEmailLog, WhatsAppBinding, WhatsAppMessage } from "../../types.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamRunnerGrant, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";
import { normalizeDocumentAssetPlacement, normalizeDocumentLogoPlacements } from "../../types.js";
import type { CompanyProfile, DocumentAssetPlacement, DocumentDefaultProfile, DocumentLetterhead, DocumentSignature, DocumentStamp, Order, OrderEvent, OrderFile, OrderItem, Product, Shipment, ShipmentItem, TeamSystemSettings } from "../../types.js";
import type { TradeDocumentRecognitionTemplate } from "../../types.js";

export async function loadUsers(pool: mysql.Pool): Promise<User[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM users")).map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password_hash,
    role: row.role,
    teamId: row.team_id,
    avatar: row.avatar,
    status: row.status,
    authVersion: Number(row.auth_version || 1),
    phone: row.phone || undefined,
    expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at || "",
    outboundEmail: row.outbound_email || "",
    emailSenderName: row.email_sender_name ?? "",
    emailSignature: row.email_signature || "",
    smtpHost: row.smtp_host || "",
    smtpPort: Number(row.smtp_port || 465),
    smtpSecure: row.smtp_secure === undefined || row.smtp_secure === null ? true : Boolean(row.smtp_secure),
    smtpUser: row.smtp_user || "",
    smtpPassword: decryptMailCredential(
      { id: row.id, teamId: row.team_id, kind: "smtp" },
      row.smtp_password || ""
    ),
    hasSmtpPassword: Boolean(row.smtp_password),
    imapHost: row.imap_host || "",
    imapPort: Number(row.imap_port || 993),
    imapSecure: row.imap_secure === undefined || row.imap_secure === null ? true : Boolean(row.imap_secure),
    imapUser: row.imap_user || "",
    imapPassword: decryptMailCredential(
      { id: row.id, teamId: row.team_id, kind: "imap" },
      row.imap_password || ""
    ),
    hasImapPassword: Boolean(row.imap_password),
    dkimDomain: row.dkim_domain || "",
    dkimSelector: row.dkim_selector || "",
    dkimPrivateKey: row.dkim_private_key
      ? decryptMailCredential({ id: row.id, teamId: row.team_id, kind: "dkim" }, row.dkim_private_key)
      : "",
    mailCredentialMigrationRequired: Boolean(
      (row.smtp_password && !isEncryptedMailCredential(row.smtp_password))
      || (row.imap_password && !isEncryptedMailCredential(row.imap_password))
    ),
    inboundSyncEnabled: Boolean(row.inbound_sync_enabled),
    lastInboundSyncAt:
      row.last_inbound_sync_at instanceof Date
        ? row.last_inbound_sync_at.toISOString()
        : row.last_inbound_sync_at || "",
    lastInboundSyncStatus: row.last_inbound_sync_status || undefined,
    lastInboundUid: Number(row.last_inbound_uid || 0),
    inboundUidValidity: row.inbound_uid_validity || "",
    theme: row.theme || "",
    lastInboundSyncError: row.last_inbound_sync_error || "",
    lastDevelopmentEmailAt: row.last_development_email_at instanceof Date ? row.last_development_email_at.toISOString() : row.last_development_email_at || "",
    lastDevelopmentEmailTo: row.last_development_email_to || "",
    lastDevelopmentEmailSubject: row.last_development_email_subject || "",
    reportNote: row.report_note || ""
  }));
}

export async function loadCompanyProfiles(pool: mysql.Pool): Promise<CompanyProfile[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM company_profiles")).map((row) => ({
    teamId: row.team_id,
    companyName: row.company_name || "",
    website: row.website || "",
    productSummary: row.product_summary || "",
    address: row.address || "",
    phone: row.phone || "",
    email: row.email || "",
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || new Date().toISOString()
  }));
}

export async function loadDocumentLetterheads(pool: mysql.Pool): Promise<DocumentLetterhead[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM document_letterheads ORDER BY is_default DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    name: row.asset_name,
    companyName: row.company_name,
    address: row.address || "",
    phone: row.phone || "",
    email: row.email || "",
    website: row.website || "",
    bankInfo: row.bank_info || "",
    contact: row.seller_contact || "",
    taxNo: row.tax_no || "",
    logoUrl: row.logo_url || "",
    logoPlacement: normalizeDocumentAssetPlacement(row.logo_placement_json),
    logoPlacements: normalizeDocumentLogoPlacements(row.logo_placements_json),
    matchCountries: parseJsonArray(row.match_countries_json),
    matchCurrencies: parseJsonArray(row.match_currencies_json),
    matchDocumentTypes: parseJsonArray(row.match_document_types_json) as DocumentLetterhead["matchDocumentTypes"],
    matchPriority: Number(row.match_priority || 0),
    stampId: row.stamp_id || "",
    signatureId: row.signature_id || "",
    isDefault: Boolean(row.is_default),
    enabled: Boolean(row.enabled),
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadDocumentStamps(pool: mysql.Pool): Promise<DocumentStamp[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM document_stamps ORDER BY is_default DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    name: row.asset_name,
    imageUrl: row.image_url,
    placement: normalizeDocumentAssetPlacement(row.placement_json),
    isDefault: Boolean(row.is_default),
    enabled: Boolean(row.enabled),
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadDocumentSignatures(pool: mysql.Pool): Promise<DocumentSignature[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM document_signatures ORDER BY is_default DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    name: row.asset_name,
    signerName: row.signer_name || "",
    signerTitle: row.signer_title || "",
    imageUrl: row.image_url,
    isDefault: Boolean(row.is_default),
    enabled: Boolean(row.enabled),
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadDocumentDefaultProfiles(pool: mysql.Pool): Promise<DocumentDefaultProfile[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM document_default_profiles")).map((row) => ({
    teamId: row.team_id,
    seller: row.seller || "",
    brandMarkText: row.brand_mark_text || "",
    sellerAddress: row.seller_address || "",
    sellerContact: row.seller_contact || "",
    sellerPhone: row.seller_phone || "",
    sellerEmail: row.seller_email || "",
    sellerWebsite: row.seller_website || "",
    sellerTaxNo: row.seller_tax_no || "",
    bankInfo: row.bank_info || "",
    currency: row.currency || "USD",
    incoterm: row.incoterm || "DAP",
    paymentTerm: row.payment_term || "T/T 100% in advance",
    shippingMethod: row.shipping_method || "Sea freight",
    portLoading: row.port_loading || "",
    validityDays: Number(row.validity_days || 0),
    notes: row.notes || "",
    language: row.language || "EN",
    templateStyle: row.template_style || "rose",
    letterheadId: row.letterhead_id || "",
    stampId: row.stamp_id || "",
    signatureId: row.signature_id || "",
    includeProductImages: Boolean(row.include_product_images),
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadTeamSystemSettings(pool: mysql.Pool): Promise<TeamSystemSettings[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM team_system_settings")).map((row) => ({
    teamId: row.team_id,
    requireDocumentExcelApproval: Boolean(row.require_document_excel_approval),
    productCategories: parseJsonArray(row.product_categories_json),
    ocrProviderConfigEncrypted: row.ocr_provider_config_encrypted || "",
    updatedBy: row.updated_by || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadLeads(pool: mysql.Pool): Promise<Lead[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM leads ORDER BY created_at DESC")).map((row) => ({
    id: row.id, company: row.company, contact: row.contact || "", country: row.country || "", email: row.email || "", phone: row.phone || "", wechat: row.wechat || "", source: row.source || "", sourceType: row.source_type || "outbound", sourceChannel: row.source_channel || "manual", sourceCampaign: row.source_campaign || "", externalId: row.external_id || "", sourceUrl: row.source_url || "", intent: row.intent || "中", stage: row.stage || "新线索", status: (row.status || "new") as Lead["status"], ownerId: row.owner_id, teamId: row.team_id, estimatedAmount: Number(row.estimated_amount || 0), nextFollowAt: row.next_follow_at || "", lastActivityAt: row.last_activity_at || "", remark: row.remark || "", inquiryContent: row.inquiry_content || "", convertedCustomerId: row.converted_customer_id || "", convertedDealId: row.converted_deal_id || "", createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString(), lastEmailReplyAt: row.last_email_reply_at || undefined, deletedAt: row.deleted_at instanceof Date ? row.deleted_at.toISOString() : row.deleted_at || "", deletedReason: row.deleted_reason || "", deletedBy: row.deleted_by || "", purgeAt: row.purge_at instanceof Date ? row.purge_at.toISOString() : row.purge_at || "", statusBeforeDelete: row.status_before_delete || undefined, assignedBy: row.assigned_by || "", assignedAt: row.assigned_at instanceof Date ? row.assigned_at.toISOString() : row.assigned_at || "", assignmentFrom: row.assignment_from || "", assignmentNote: row.assignment_note || ""
  }));
}

export async function loadLeadActivities(pool: mysql.Pool): Promise<LeadActivity[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM lead_activities ORDER BY created_at DESC")).map((row) => ({
    id: row.id, leadId: row.lead_id, type: row.type || "note", content: row.content || "", operatorId: row.operator_id || "", nextFollowAt: row.next_follow_at || "", createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadLeadSourceEvents(pool: mysql.Pool): Promise<LeadSourceEvent[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM lead_source_events ORDER BY received_at DESC")).map((row) => ({
    id: row.id,
    leadId: row.lead_id,
    sourceType: row.source_type || "outbound",
    channel: row.channel || "manual",
    campaign: row.campaign || "",
    externalId: row.external_id || "",
    sourceUrl: row.source_url || "",
    occurredAt: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : row.occurred_at,
    receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : row.received_at,
    rawPayload: typeof row.raw_payload === "string" ? row.raw_payload : JSON.stringify(row.raw_payload || {}),
    ownerId: row.owner_id,
    teamId: row.team_id
  }));
}

export async function loadCustomers(pool: mysql.Pool): Promise<Customer[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM customers ORDER BY created_at DESC"
  )).map(customerFromRow);
}

export function customerFromRow(row: Record<string, any>): Customer {
  return {
    id: row.id,
    company: row.company,
    country: row.country,
    contact: row.contact,
    whatsapp: row.whatsapp || "",
    wechat: row.wechat || "",
    otherNotes: row.other_notes || "",
    ownerId: row.owner_id || "",
    teamId: row.team_id,
    stage: row.stage,
    amount: Number(row.amount),
    health: Number(row.health),
    source: row.customer_source || "",
    grade: ["A", "B", "C", "D"].includes(row.customer_grade) ? row.customer_grade : "C",
    lifecycleStatus: row.lifecycle_status === "won" ? "won" : "open",
    wonAt: row.won_at instanceof Date ? row.won_at.toISOString() : row.won_at || "",
    wonByDealId: row.won_by_deal_id || "",
    nextReminder: row.next_reminder,
    wecomBound: Boolean(row.wecom_bound),
    billingName: row.billing_name || "",
    companyFullName: row.company_full_name || row.billing_name || row.company || "",
    billingAddress: row.billing_address || "",
    documentContact: row.document_contact || "",
    contactRemark: row.contact_remark || "",
    phone: row.phone || "",
    email: row.email || "",
    website: row.website || "",
    defaultPortDischarge: row.default_port_discharge || "",
    defaultIncoterm: row.default_incoterm || "",
    defaultPaymentTerm: row.default_payment_term || "",
    poolStatus: row.pool_status === "public" ? "public" : "owned",
    previousOwnerId: row.previous_owner_id || "",
    releasedBy: row.released_by || "",
    releasedAt: row.released_at instanceof Date
      ? row.released_at.toISOString()
      : row.released_at || "",
    releaseReason: row.release_reason || "",
    claimedAt: row.claimed_at instanceof Date
      ? row.claimed_at.toISOString()
      : row.claimed_at || "",
    ownershipVersion: Number(row.ownership_version || 0),
    ...customerPoolProfileFromJson(row.pool_profile_json)
  };
}

export async function loadCustomerOwnershipEvents(
  pool: mysql.Pool
): Promise<CustomerOwnershipEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM customer_ownership_events
     ORDER BY created_at DESC`
  )).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    teamId: row.team_id,
    fromOwnerId: row.from_owner_id || "",
    toOwnerId: row.to_owner_id || "",
    action: row.event_type === "claimed" ? "claimed" : "released",
    reason: row.reason || "",
    operatorId: row.operator_id,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at || ""
  }));
}

export async function loadCustomerActivities(pool: mysql.Pool): Promise<CustomerActivity[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM customer_activities ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    type: row.type || "note",
    content: row.content || "",
    operatorId: row.operator_id || "",
    nextReminder: row.next_reminder || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString(),
    // 老数据这两列是 NULL / '' —— 保持 undefined 表示「从未编辑过」，
    // 不要退化成空字符串：空字符串会被界面当成「编辑人是空的」而显示出一个空署名。
    updatedAt: row.updated_at
      ? (row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at))
      : undefined,
    editedBy: row.edited_by || undefined
  }));
}

export async function loadCustomerAcquisitionSourceEvents(
  pool: mysql.Pool
): Promise<CustomerAcquisitionSourceEvent[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM customer_acquisition_source_events
     ORDER BY created_at DESC`
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    customerId: row.customer_id,
    leadId: row.lead_id,
    leadSourceEventId: row.lead_source_event_id,
    prospectId: row.prospect_id,
    organizationId: row.organization_id,
    sourceChannel: row.source_channel,
    sourceCampaign: row.source_campaign || "",
    sourceUrl: row.source_url || "",
    mode: row.conversion_mode,
    processingKeyHash: row.processing_key_hash,
    requestHash: row.request_hash,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at
  }));
}

export async function loadCustomerIntelligenceSuggestions(
  pool: mysql.Pool
): Promise<CustomerIntelligenceSuggestion[]> {
  const jsonArray = (value: unknown) => value
    ? (typeof value === "string" ? JSON.parse(value) : value)
    : [];
  return (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM customer_intelligence_suggestions
     ORDER BY created_at DESC`
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    customerId: row.customer_id,
    prospectCandidateId: row.prospect_candidate_id,
    tenantProspectId: row.tenant_prospect_id || undefined,
    organizationId: row.organization_id || undefined,
    leadId: row.lead_id || undefined,
    sourceEventId: row.source_event_id || undefined,
    sourceLabel: row.source_label || "智能获客",
    sourceUrl: row.source_url || "",
    suggestedFields: jsonArray(row.suggested_fields_json),
    website: row.website || "",
    business: row.business || "",
    contactInfo: row.contact_info || "",
    evidenceSummary: row.evidence_summary || "",
    evidenceRefs: jsonArray(row.evidence_refs_json),
    payloadHash: row.payload_hash,
    status: row.suggestion_status,
    acceptedFields: jsonArray(row.accepted_fields_json),
    reviewedBy: row.reviewed_by || undefined,
    reviewedAt: row.reviewed_at instanceof Date
      ? row.reviewed_at.toISOString()
      : row.reviewed_at || undefined,
    reviewNote: row.review_note || undefined,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at,
    updatedAt: row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : row.updated_at
  }));
}

export async function loadTodos(pool: mysql.Pool): Promise<Todo[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM todos ORDER BY done ASC, created_at DESC")).map((row) => ({
    id: row.id, title: row.title, type: row.type, priority: row.priority, status: row.status || "pending", pinState: row.pin_state || "", sortOrder: Number(row.sort_order || 0), dueAt: row.due_at, ownerId: row.owner_id, teamId: row.team_id, related: row.related, done: Boolean(row.done), impactAmount: row.impact_amount == null ? undefined : Number(row.impact_amount), createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at, historyAt: row.history_at instanceof Date ? row.history_at.toISOString() : row.history_at || undefined,
    customerId: row.customer_id || undefined, dealId: row.deal_id || undefined, reminderRuleId: row.reminder_rule_id || undefined, triggerKey: row.trigger_key || undefined, snoozedFrom: row.snoozed_from || undefined, snoozeReason: row.snooze_reason || undefined, snoozeCount: Number(row.snooze_count || 0), snoozedBy: row.snoozed_by || undefined, completedAt: row.completed_at instanceof Date ? row.completed_at.toISOString() : row.completed_at || undefined, completedBy: row.completed_by || undefined, completionResult: row.completion_result || undefined,
    leadId: row.lead_id || undefined, prospectCandidateId: row.prospect_candidate_id || undefined, tenantProspectId: row.tenant_prospect_id || undefined, outreachChannel: row.outreach_channel || undefined, touchpointId: row.touchpoint_id || undefined, cancelledAt: row.cancelled_at instanceof Date ? row.cancelled_at.toISOString() : row.cancelled_at || undefined, cancellationReason: row.cancellation_reason || undefined
  }));
}

export async function loadProspectTouchpoints(
  pool: mysql.Pool
): Promise<ProspectTouchpoint[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM prospect_touchpoints ORDER BY occurred_at DESC, created_at DESC"
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    prospectCandidateId: row.prospect_candidate_id,
    tenantProspectId: row.tenant_prospect_id || undefined,
    organizationId: row.organization_id || undefined,
    leadId: row.lead_id || undefined,
    customerId: row.customer_id || undefined,
    channel: row.channel,
    direction: row.direction,
    contactValue: row.contact_value || "",
    subject: row.subject || "",
    content: row.content || "",
    replyClassification: row.reply_classification || undefined,
    requestId: row.request_id,
    occurredAt: row.occurred_at instanceof Date
      ? row.occurred_at.toISOString()
      : row.occurred_at,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at,
    messageId: row.message_id || undefined,
    eventType: row.event_type || undefined
  }));
}

export async function loadOutboundEmailLogs(
  pool: mysql.Pool
): Promise<OutboundEmailLog[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM outbound_email_logs ORDER BY sent_at DESC"
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    messageId: row.message_id,
    entityType: row.entity_type,
    entityId: row.entity_id || "",
    to: row.recipient || "",
    subject: row.subject || "",
    source: row.source || "",
    sequenceId: row.sequence_id || undefined,
    executionId: row.execution_id || undefined,
    requestId: row.request_id || undefined,
    payloadHash: row.payload_hash || undefined,
    dispatchStatus: row.dispatch_status || "sent",
    dispatchError: row.dispatch_error || "",
    senderEmail: row.sender_email || "",
    sentAt: row.sent_at instanceof Date ? row.sent_at.toISOString() : row.sent_at,
    openCount: Number(row.open_count || 0),
    clickCount: Number(row.click_count || 0),
    firstOpenedAt: row.first_opened_at instanceof Date ? row.first_opened_at.toISOString() : row.first_opened_at || "",
    lastOpenedAt: row.last_opened_at instanceof Date ? row.last_opened_at.toISOString() : row.last_opened_at || "",
    lastClickedAt: row.last_clicked_at instanceof Date ? row.last_clicked_at.toISOString() : row.last_clicked_at || "",
    lastClickedUrl: row.last_clicked_url || "",
    repliedAt: row.replied_at instanceof Date ? row.replied_at.toISOString() : row.replied_at || "",
    bouncedAt: row.bounced_at instanceof Date ? row.bounced_at.toISOString() : row.bounced_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadProcurementSignals(
  pool: mysql.Pool
): Promise<ProcurementSignal[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM procurement_signals ORDER BY observed_at DESC, created_at DESC"
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    prospectCandidateId: row.prospect_candidate_id,
    tenantProspectId: row.tenant_prospect_id || undefined,
    organizationId: row.organization_id || undefined,
    leadId: row.lead_id || undefined,
    customerId: row.customer_id || undefined,
    sourceTouchpointId: row.source_touchpoint_id,
    sourceType: row.source_type,
    evidenceTypes: row.evidence_types_json
      ? (typeof row.evidence_types_json === "string"
        ? JSON.parse(row.evidence_types_json)
        : row.evidence_types_json)
      : [],
    evidenceSummary: row.evidence_summary || "",
    product: row.product || "",
    specification: row.specification || "",
    quantity: Number(row.quantity || 0),
    quantityType: row.quantity_type || "unknown",
    targetPrice: Number(row.target_price || 0),
    currency: row.currency || "USD",
    priceBasis: row.price_basis || "",
    deliveryRequirement: row.delivery_requirement || "",
    certificationRequirement: row.certification_requirement || "",
    purchaseTimeline: row.purchase_timeline || "",
    projectName: row.project_name || "",
    buyerRole: row.buyer_role || "",
    nextAction: row.next_action || "",
    confidence: Number(row.confidence || 0),
    status: row.signal_status,
    observedAt: row.observed_at instanceof Date
      ? row.observed_at.toISOString()
      : row.observed_at,
    validUntil: row.valid_until instanceof Date
      ? row.valid_until.toISOString()
      : row.valid_until,
    dismissedReason: row.dismissed_reason || undefined,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at,
    updatedAt: row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : row.updated_at
  }));
}

export async function loadDealRecommendations(
  pool: mysql.Pool
): Promise<DealRecommendation[]> {
  const jsonArray = (value: unknown) => value
    ? (typeof value === "string" ? JSON.parse(value) : value)
    : [];
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM deal_recommendations ORDER BY created_at DESC"
  )).map((row) => ({
    id: row.id,
    signalId: row.signal_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    prospectCandidateId: row.prospect_candidate_id,
    tenantProspectId: row.tenant_prospect_id || undefined,
    organizationId: row.organization_id || undefined,
    leadId: row.lead_id || undefined,
    customerId: row.customer_id || undefined,
    suggestedTitle: row.suggested_title,
    suggestedProduct: row.suggested_product,
    suggestedQuantity: Number(row.suggested_quantity || 0),
    suggestedUnitPrice: Number(row.suggested_unit_price || 0),
    suggestedAmount: Number(row.suggested_amount || 0),
    currency: row.currency || "USD",
    initialStage: "询盘",
    nextAction: row.next_action || "",
    nextActionAt: row.next_action_at || "",
    expectedCloseAt: row.expected_close_at || "",
    reasonCodes: jsonArray(row.reason_codes_json),
    missingFields: jsonArray(row.missing_fields_json),
    evidenceRefs: jsonArray(row.evidence_refs_json),
    recommendationScore: Number(row.recommendation_score || 0),
    duplicateDealIds: jsonArray(row.duplicate_deal_ids_json),
    status: row.recommendation_status,
    reviewedBy: row.reviewed_by || undefined,
    reviewedAt: row.reviewed_at instanceof Date
      ? row.reviewed_at.toISOString()
      : row.reviewed_at || undefined,
    reviewReason: row.review_reason || undefined,
    linkedDealId: row.linked_deal_id || undefined,
    expiresAt: row.expires_at instanceof Date
      ? row.expires_at.toISOString()
      : row.expires_at,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at,
    updatedAt: row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : row.updated_at
  }));
}

export async function loadAcquisitionOutcomeFeedback(
  pool: mysql.Pool
): Promise<AcquisitionOutcomeFeedback[]> {
  const jsonArray = (value: unknown) => value
    ? (typeof value === "string" ? JSON.parse(value) : value)
    : [];
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM acquisition_outcome_feedback ORDER BY closed_at DESC"
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    dealId: row.deal_id,
    customerId: row.customer_id,
    leadId: row.lead_id || "",
    prospectCandidateId: row.prospect_candidate_id || "",
    tenantProspectId: row.tenant_prospect_id || "",
    organizationId: row.organization_id || "",
    campaignId: row.campaign_id || "",
    campaignVersion: Number(row.campaign_version || 0),
    strategyId: row.strategy_id || "",
    runId: row.run_id || "",
    providerCodes: jsonArray(row.provider_codes_json),
    icpAssessmentId: row.icp_assessment_id || "",
    icpPolicyId: row.icp_policy_id || "",
    outcome: row.outcome,
    amount: Number(row.amount || 0),
    currency: row.currency || "USD",
    reasonCategory: row.reason_category || "",
    reason: row.reason_text || "",
    closedAt: row.closed_at instanceof Date
      ? row.closed_at.toISOString()
      : row.closed_at,
    attributionConfidence: Number(row.attribution_confidence || 0),
    attributionReasonCodes:
      jsonArray(row.attribution_reason_codes_json),
    payloadHash: row.payload_hash,
    createdAt: row.created_at instanceof Date
      ? row.created_at.toISOString()
      : row.created_at
  }));
}

export async function loadProspectStrategySuggestions(
  pool: mysql.Pool
): Promise<ProspectStrategySuggestion[]> {
  const jsonObject = (value: unknown) => value
    ? (typeof value === "string" ? JSON.parse(value) : value)
    : {};
  const jsonArray = (value: unknown) => value
    ? (typeof value === "string" ? JSON.parse(value) : value)
    : [];
  const iso = (value: unknown) => value instanceof Date
    ? value.toISOString()
    : String(value || "");
  return (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_strategy_suggestions
     ORDER BY created_at DESC`
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    campaignVersion: Number(row.campaign_version || 0),
    strategyId: row.strategy_id,
    suggestionType: row.suggestion_type,
    sampleMetrics: jsonObject(row.sample_metrics_json),
    proposedAdjustments: jsonObject(row.proposed_adjustments_json),
    rationale: row.rationale || "",
    reasonCodes: jsonArray(row.reason_codes_json),
    sampleFrom: iso(row.sample_from),
    sampleTo: iso(row.sample_to),
    payloadHash: row.payload_hash,
    status: row.suggestion_status,
    reviewedBy: row.reviewed_by || "",
    reviewedAt: iso(row.reviewed_at),
    reviewNote: row.review_note || "",
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  }));
}

export async function loadPlanTasks(pool: mysql.Pool): Promise<PlanTask[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM plan_tasks ORDER BY status = 'done' ASC, updated_at DESC, created_at DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    phase: row.phase || "计划任务",
    category: row.category || "客户开发",
    priority: row.priority || "normal",
    status: row.status || "planned",
    dueAt: row.due_at || "",
    target: row.target || "",
    description: row.description || "",
    customerId: row.customer_id || "",
    leadId: row.lead_id || "",
    dealId: row.deal_id || "",
    completionResult: row.completion_result || "",
    completedAt: row.completed_at instanceof Date ? row.completed_at.toISOString() : row.completed_at || "",
    cancellationReason: row.cancellation_reason || "",
    cancelledAt: row.cancelled_at instanceof Date ? row.cancelled_at.toISOString() : row.cancelled_at || "",
    rescheduledFrom: row.rescheduled_from || "",
    rescheduledAt: row.rescheduled_at instanceof Date ? row.rescheduled_at.toISOString() : row.rescheduled_at || "",
    rescheduleReason: row.reschedule_reason || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadPlanTemplates(pool: mysql.Pool): Promise<PlanTemplate[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM plan_templates ORDER BY sort_order ASC, updated_at DESC")).map((row) => ({
    id: row.id,
    section: row.section_name || "knowledge",
    title: row.title,
    summary: row.summary || "",
    output: row.output_text || "",
    badge: row.badge || "",
    badgeTone: row.badge_tone || "",
    phase: row.phase || "计划任务",
    category: row.category || "客户开发",
    priority: row.priority || "normal",
    target: row.target || "",
    description: row.description || "",
    sortOrder: Number(row.sort_order || 0),
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadDeals(pool: mysql.Pool): Promise<Deal[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM deals")).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    title: row.title,
    stage: row.stage,
    product: row.product || "",
    quantity: Number(row.quantity || 0),
    unitPrice: Number(row.unit_price || 0),
    items: (Array.isArray(mysqlJson(row.items_json)) ? mysqlJson(row.items_json) : []).map((item: Record<string, unknown>, index: number) => ({
      id: String(item.id || `deal_item_${index + 1}`),
      productId: String(item.productId || ""),
      product: String(item.product || ""),
      model: String(item.model || ""),
      quantity: Number(item.quantity || 0),
      unitPrice: Number(item.unitPrice || 0)
    })).filter((item: { product: string }) => item.product),
    amount: Number(row.amount),
    currency: row.currency || "USD",
    amountType: row.amount_type || (row.stage === "成交" ? "won" : row.stage === "已报价" || row.stage === "样品" || row.stage === "谈判" ? "quoted" : "estimate"),
    ownerId: row.owner_id,
    teamId: row.team_id,
    nextAction: row.next_action || "安排下一步跟进",
    nextActionAt: row.next_action_at || "",
    expectedCloseAt: row.expected_close_at || "",
    stageChangedAt: row.stage_changed_at instanceof Date ? row.stage_changed_at.toISOString() : row.stage_changed_at || new Date().toISOString(),
    closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : row.closed_at || undefined,
    wonReason: row.won_reason || undefined,
    lostReason: row.lost_reason || undefined,
    lostReasonCategory: row.lost_reason_category || undefined,
    revisitAt: row.revisit_at || undefined,
    archivedAt: row.archived_at instanceof Date ? row.archived_at.toISOString() : row.archived_at || undefined,
    orderId: row.order_id || undefined,
    packagingPlanId: row.packaging_plan_id || undefined
  }));
}

export async function loadDealEvents(pool: mysql.Pool): Promise<DealEvent[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM deal_events ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    dealId: row.deal_id,
    type: row.event_type,
    content: row.content || "",
    operatorId: row.operator_id,
    fromStage: row.from_stage || undefined,
    toStage: row.to_stage || undefined,
    nextAction: row.next_action || undefined,
    nextActionAt: row.next_action_at || undefined,
    relatedDocumentId: row.related_document_id || undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadQuoteHistory(pool: mysql.Pool): Promise<QuoteHistoryRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM quote_history ORDER BY quoted_at DESC")).map((row) => ({
    id: row.id,
    dealId: row.deal_id,
    customerId: row.customer_id,
    documentId: row.document_id,
    documentType: row.document_type,
    documentNumber: row.document_number,
    documentRevision: Number(row.document_revision || 1),
    issueDate: row.issue_date || "",
    customerName: row.customer_name || "",
    dealTitle: row.deal_title || "",
    dealStage: row.deal_stage,
    currency: row.currency || "USD",
    totalAmount: Number(row.total_amount || 0),
    items: typeof row.items_json === "string" ? JSON.parse(row.items_json) : row.items_json || [],
    changes: typeof row.changes_json === "string" ? JSON.parse(row.changes_json) : row.changes_json || [],
    fingerprint: row.fingerprint,
    operatorId: row.operator_id,
    operatorName: row.operator_name || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    quotedAt: row.quoted_at instanceof Date ? row.quoted_at.toISOString() : row.quoted_at,
    exportedAt: row.exported_at instanceof Date ? row.exported_at.toISOString() : row.exported_at || undefined
  }));
}

export async function loadReminders(pool: mysql.Pool): Promise<Reminder[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM reminders")).map((row) => ({
    id: row.id, title: row.title, rule: row.rule_text, dueAt: row.due_at, ownerId: row.owner_id, teamId: row.team_id, channel: "站内", status: row.enabled == null || Boolean(row.enabled) ? "enabled" : "disabled", ruleType: row.rule_type || undefined, targetStage: row.target_stage || undefined, days: row.days_count == null ? undefined : Number(row.days_count), timeUnit: (row.time_unit === "minute" || row.time_unit === "hour" || row.time_unit === "week" ? row.time_unit : "day") as "minute" | "day" | "hour" | "week", targetCustomerIds: row.target_customer_ids_json ? (typeof row.target_customer_ids_json === "string" ? JSON.parse(row.target_customer_ids_json) : row.target_customer_ids_json) : [], generateTodo: row.generate_todo == null ? true : Boolean(row.generate_todo), priority: row.priority || "normal", enabled: row.enabled == null ? true : Boolean(row.enabled), generatedCount: Number(row.generated_count || 0), targetOwnerId: row.target_owner_id || row.owner_id, lastRunBy: row.last_run_by || undefined, lastRunAt: row.last_run_at instanceof Date ? row.last_run_at.toISOString() : row.last_run_at || undefined, lastMatchedCount: Number(row.last_matched_count || 0), lastCreatedCount: Number(row.last_created_count || 0), lastSkippedCount: Number(row.last_skipped_count || 0), lastFailedCount: Number(row.last_failed_count || 0), lastError: row.last_error || undefined, lastSkipReasons: row.last_skip_reasons ? mysqlJson(row.last_skip_reasons) : []
  }));
}

export async function loadKnowledgeAssets(pool: mysql.Pool): Promise<KnowledgeAsset[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM knowledge_assets ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    status: row.status,
    ownerId: row.owner_id,
    teamId: row.team_id || "all",
    version: row.version,
    sourceType: row.source_type || "legacy",
    sourceUrl: row.source_url || "",
    shareCode: row.share_code || "",
    fileType: row.file_type || "other",
    description: row.description || "",
    productModel: row.product_model || "",
    productAdvantages: row.product_advantages_json ? (typeof row.product_advantages_json === "string" ? JSON.parse(row.product_advantages_json) : row.product_advantages_json) : [],
    mediaDescription: row.media_description || "",
    salesUsageGuide: row.sales_usage_guide || "",
    tags: row.tags_json ? (typeof row.tags_json === "string" ? JSON.parse(row.tags_json) : row.tags_json) : [],
    accessCount: Number(row.access_count || 0),
    verified: Number(row.verified || 0) === 1,
    archivedReason: row.archived_reason || "",
    lastAccessedAt: row.last_accessed_at instanceof Date ? row.last_accessed_at.toISOString() : row.last_accessed_at || undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || undefined,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || undefined
  }));
}

export async function loadSkillResources(pool: mysql.Pool): Promise<SkillResource[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM skill_resources ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    version: row.version,
    summary: row.summary || "",
    usageGuide: row.usage_guide || "",
    trainingGuide: row.training_guide || "",
    optimizationAdvice: row.optimization_advice || "",
    acquisitionInstructions: row.acquisition_instructions || "",
    downloadUrl: row.download_url || "",
    extractionCode: row.extraction_code || "",
    tags: row.tags_json ? (typeof row.tags_json === "string" ? JSON.parse(row.tags_json) : row.tags_json) : [],
    author: row.author || "",
    license: row.license_text || "",
    status: row.resource_status || "draft",
    ownerId: row.owner_id,
    teamId: row.team_id,
    accessCount: Number(row.access_count || 0),
    lastAccessedAt: row.last_accessed_at instanceof Date ? row.last_accessed_at.toISOString() : row.last_accessed_at || undefined,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadExams(pool: mysql.Pool): Promise<Exam[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exams ORDER BY updated_at DESC, id DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    status: row.status,
    passRate: Number(row.pass_rate),
    questionCount: Number(row.question_count),
    durationMinutes: Number(row.duration_minutes || 20),
    passScore: Number(row.pass_score || 80),
    targetRole: row.target_role || "sales",
    instructions: row.instructions || "",
    startAt: row.start_at instanceof Date ? row.start_at.toISOString() : row.start_at || undefined,
    endAt: row.end_at instanceof Date ? row.end_at.toISOString() : row.end_at || undefined,
    maxAttempts: Number(row.max_attempts || 1),
    allowReview: Boolean(row.allow_review),
    publishTarget: row.publish_target === "library" ? "library" : "assigned",
    publishedAt: row.published_at instanceof Date ? row.published_at.toISOString() : row.published_at || undefined,
    closedAt: row.closed_at instanceof Date ? row.closed_at.toISOString() : row.closed_at || undefined,
    ownerId: row.owner_id || "",
    teamId: row.team_id || "all",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadExamQuestions(pool: mysql.Pool): Promise<ExamQuestion[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_questions ORDER BY updated_at DESC, id DESC")).map((row) => ({
    id: row.id,
    examId: row.exam_id,
    category: row.category,
    stem: row.stem,
    options: typeof row.options_json === "string" ? JSON.parse(row.options_json) : row.options_json,
    answerIndex: Number(row.answer_index),
    answerIndexes: row.question_type === "short"
      ? []
      : row.answer_indexes_json ? (typeof row.answer_indexes_json === "string" ? JSON.parse(row.answer_indexes_json) : row.answer_indexes_json) : [Number(row.answer_index)],
    questionType: row.question_type || "single",
    tags: row.tags_json ? (typeof row.tags_json === "string" ? JSON.parse(row.tags_json) : row.tags_json) : [],
    explanation: row.explanation || "",
    difficulty: row.difficulty || "medium",
    ...(row.reference_answer ? { referenceAnswer: String(row.reference_answer) } : {}),
    ...(row.keywords_json ? { keywords: typeof row.keywords_json === "string" ? JSON.parse(row.keywords_json) : row.keywords_json } : {}),
    ...(Number(row.points || 0) ? { points: Number(row.points) } : {}),
    ownerId: row.owner_id || "",
    teamId: row.team_id || "all",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadExamQuestionLinks(pool: mysql.Pool): Promise<ExamQuestionLink[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_question_links ORDER BY exam_id ASC, sort_order ASC")).map((row) => ({
    examId: row.exam_id,
    questionId: row.question_id,
    sortOrder: Number(row.sort_order || 0)
  }));
}

export async function loadExamAttempts(pool: mysql.Pool): Promise<ExamAttempt[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_attempts ORDER BY submitted_at DESC")).map((row) => ({
    id: row.id,
    examId: row.exam_id,
    userId: row.user_id,
    score: Number(row.score),
    passed: Boolean(row.passed),
    answers: row.answers_json ? (typeof row.answers_json === "string" ? JSON.parse(row.answers_json) : row.answers_json) : {},
    correctCount: Number(row.correct_count || 0),
    totalQuestions: Number(row.total_questions || 0),
    status: row.attempt_status || "submitted",
    reviewStatus: row.review_status || "none",
    reviews: row.review_json ? (typeof row.review_json === "string" ? JSON.parse(row.review_json) : row.review_json) : {},
    reviewedById: row.reviewed_by_id || "",
    reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at || undefined,
    gradingEngine: row.grading_engine || undefined,
    gradingRef: row.grading_ref || "",
    gradingTaskId: row.grading_task_id || "",
    gradingRunnerId: row.grading_runner_id || "",
    gradingGrantId: row.grading_grant_id || "",
    gradingRound: Number(row.grading_round || 1),
    regradedById: row.regraded_by_id || "",
    regradedAt: row.regraded_at instanceof Date ? row.regraded_at.toISOString() : row.regraded_at || "",
    gradingTimeoutSec: Number(row.grading_timeout_sec || 0),
    gradingStartedAt: row.grading_started_at instanceof Date ? row.grading_started_at.toISOString() : row.grading_started_at || undefined,
    gradingNote: row.grading_note || "",
    startedAt: row.started_at instanceof Date ? row.started_at.toISOString() : row.started_at || undefined,
    expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at || undefined,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || undefined,
    submittedAt: row.submitted_at instanceof Date ? row.submitted_at.toISOString() : row.submitted_at
  }));
}

export async function loadExamAssignments(pool: mysql.Pool): Promise<ExamAssignment[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_assignments ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    examId: row.exam_id,
    userId: row.user_id,
    assignedById: row.assigned_by_id,
    teamId: row.team_id,
    status: row.assignment_status || "pending",
    attemptCount: Number(row.attempt_count || 0),
    bestScore: Number(row.best_score || 0),
    latestAttemptId: row.latest_attempt_id || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadExamSnapshots(pool: mysql.Pool): Promise<ExamSnapshot[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_snapshots ORDER BY created_at DESC")).map((row) => ({
    examId: row.exam_id,
    questions: typeof row.questions_json === "string" ? JSON.parse(row.questions_json) : row.questions_json || [],
    rules: typeof row.rules_json === "string" ? JSON.parse(row.rules_json) : row.rules_json || {},
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadExamRunnerGrants(pool: mysql.Pool): Promise<ExamRunnerGrant[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM exam_runner_grants ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    requesterId: row.requester_id,
    runnerId: row.runner_id,
    runnerOwnerId: row.runner_owner_id,
    runnerName: row.runner_name || "",
    examId: row.exam_id || "",
    reason: row.reason || "",
    status: (row.grant_status || "pending") as ExamRunnerGrant["status"],
    expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at || "",
    decidedById: row.decided_by_id || "",
    decidedAt: row.decided_at instanceof Date ? row.decided_at.toISOString() : row.decided_at || "",
    usedCount: Number(row.used_count || 0),
    lastUsedAt: row.last_used_at instanceof Date ? row.last_used_at.toISOString() : row.last_used_at || "",
    lastUsedAttemptId: row.last_used_attempt_id || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadImportExportJobs(pool: mysql.Pool): Promise<ImportExportJob[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM import_export_jobs")).map((row) => ({
    id: row.id, name: row.name, type: row.type, rows: Number(row.rows_count), status: row.status, operatorId: row.operator_id, createdAt: row.created_at
  }));
}

export async function loadTradeDocuments(pool: mysql.Pool): Promise<TradeDocument[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM trade_documents ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    customerId: row.customer_id || "",
    dealId: row.deal_id || "",
    revision: Number(row.revision || 1),
    type: row.doc_type,
    title: row.title,
    number: row.doc_number,
    issueDate: row.issue_date,
    buyer: row.buyer,
    buyerAddress: row.buyer_address,
    buyerContact: row.buyer_contact,
    seller: row.seller,
    brandMarkText: row.brand_mark_text || "",
    sellerAddress: row.seller_address,
    sellerContact: row.seller_contact || "",
    sellerPhone: row.seller_phone || "",
    sellerEmail: row.seller_email || "",
    sellerWebsite: row.seller_website || "",
    sellerTaxNo: row.seller_tax_no || "",
    currency: row.currency,
    incoterm: row.incoterm,
    paymentTerm: row.payment_term,
    shippingMethod: row.shipping_method,
    portLoading: row.port_loading,
    portDischarge: row.port_discharge,
    validityDate: row.validity_date,
    bankInfo: row.bank_info,
    notes: row.notes,
    templateStyle: row.template_style || "rose",
    language: row.language || "EN",
    status: row.status || "draft",
    approvalNote: row.approval_note || "",
    approvedAt: row.approved_at instanceof Date ? row.approved_at.toISOString() : row.approved_at || undefined,
    approvedBy: row.approved_by || undefined,
    audits: row.audits_json ? (typeof row.audits_json === "string" ? JSON.parse(row.audits_json) : row.audits_json) : [],
    sendRecords: row.send_records_json ? (typeof row.send_records_json === "string" ? JSON.parse(row.send_records_json) : row.send_records_json) : [],
    letterheadId: row.letterhead_id || undefined,
    stampId: row.stamp_id || undefined,
    signatureId: row.signature_id || undefined,
    includeProductImages: Boolean(row.include_product_images),
    letterheadSnapshot: row.letterhead_snapshot_json ? (typeof row.letterhead_snapshot_json === "string" ? JSON.parse(row.letterhead_snapshot_json) : row.letterhead_snapshot_json) : undefined,
    stampSnapshot: row.stamp_snapshot_json ? (typeof row.stamp_snapshot_json === "string" ? JSON.parse(row.stamp_snapshot_json) : row.stamp_snapshot_json) : undefined,
    signatureSnapshot: row.signature_snapshot_json ? (typeof row.signature_snapshot_json === "string" ? JSON.parse(row.signature_snapshot_json) : row.signature_snapshot_json) : undefined,
    templateData: row.template_data_json ? (typeof row.template_data_json === "string" ? JSON.parse(row.template_data_json) : row.template_data_json) : undefined,
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    items: row.items_json ? (typeof row.items_json === "string" ? JSON.parse(row.items_json) : row.items_json) : [],
    derivedFromDocumentId: row.derived_from_document_id || undefined,
    orderId: row.order_id || undefined,
    derivedFromType: row.derived_from_type || undefined,
    importAnalysisId: row.import_analysis_id || undefined,
    importSourceFileName: row.import_source_file_name || undefined,
    importSourceSha256: row.import_source_sha256 || undefined
  }));
}

export async function loadTradeDocumentImportAnalyses(pool: mysql.Pool): Promise<TradeDocumentImportAnalysis[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM trade_document_import_analyses ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    sourceFileName: row.source_file_name,
    sourceMime: row.source_mime,
    sourceStorageKey: row.source_storage_key,
    sourceSha256: row.source_sha256,
    sourceSize: Number(row.source_size || 0),
    status: row.analysis_status,
    detectedType: row.detected_type,
    confidence: Number(row.confidence || 0),
    extractedDocument: typeof row.extracted_document_json === "string" ? JSON.parse(row.extracted_document_json) : row.extracted_document_json,
    fieldEvidence: row.field_evidence_json ? (typeof row.field_evidence_json === "string" ? JSON.parse(row.field_evidence_json) : row.field_evidence_json) : [],
    warnings: row.warnings_json ? (typeof row.warnings_json === "string" ? JSON.parse(row.warnings_json) : row.warnings_json) : [],
    sourcePreview: row.source_preview_json ? (typeof row.source_preview_json === "string" ? JSON.parse(row.source_preview_json) : row.source_preview_json) : [],
    calculatedTotal: Number(row.calculated_total || 0),
    declaredTotal: row.declared_total === null ? undefined : Number(row.declared_total),
    totalDifference: row.total_difference === null ? undefined : Number(row.total_difference),
    recognitionSource: row.recognition_source === "ocr" || String(row.source_mime || "").startsWith("image/") ? "ocr" : "import",
    recognitionTemplate: row.recognition_template_snapshot_json
      ? (typeof row.recognition_template_snapshot_json === "string" ? JSON.parse(row.recognition_template_snapshot_json) : row.recognition_template_snapshot_json)
      : undefined,
    createdDocumentId: row.created_document_id || undefined,
    confirmedBy: row.confirmed_by || undefined,
    confirmedAt: row.confirmed_at instanceof Date ? row.confirmed_at.toISOString() : row.confirmed_at || undefined,
    ownerId: row.owner_id,
    teamId: row.team_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadTradeDocumentRecognitionTemplates(pool: mysql.Pool): Promise<TradeDocumentRecognitionTemplate[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM trade_document_recognition_templates ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    familyId: row.family_id,
    version: Number(row.version_no || 1),
    name: row.template_name,
    documentType: row.document_type,
    sourceKind: row.source_kind === "ocr" ? "ocr" : "import",
    status: row.template_status === "archived" ? "archived" : "active",
    fingerprint: typeof row.fingerprint_json === "string" ? JSON.parse(row.fingerprint_json) : row.fingerprint_json,
    fieldRules: typeof row.field_rules_json === "string" ? JSON.parse(row.field_rules_json) : row.field_rules_json,
    itemColumnRules: typeof row.item_column_rules_json === "string" ? JSON.parse(row.item_column_rules_json) : row.item_column_rules_json,
    sampleAnalysisId: row.sample_analysis_id,
    createdBy: row.created_by,
    teamId: row.team_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    archivedAt: row.archived_at instanceof Date ? row.archived_at.toISOString() : row.archived_at || undefined
  }));
}

export async function loadWecomMessages(pool: mysql.Pool): Promise<WecomMessage[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM wecom_messages")).map((row) => ({
    id: row.id, customerId: row.customer_id, summary: row.summary, ownerId: row.owner_id, teamId: row.team_id, status: row.status
  }));
}

export async function loadWecomCommandEndpoints(pool: mysql.Pool): Promise<WecomCommandEndpoint[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM wecom_command_endpoints ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    connectionId: row.connection_id,
    callbackPublicId: row.callback_public_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    corpId: row.corp_id,
    callbackTokenEncrypted: row.callback_token_encrypted,
    encodingAesKeyEncrypted: row.encoding_aes_key_encrypted,
    status: row.endpoint_status === "disabled" ? "disabled" : "active",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadWecomMemberBindings(pool: mysql.Pool): Promise<WecomMemberBinding[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM wecom_member_bindings ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    connectionId: row.connection_id,
    teamId: row.team_id,
    wecomUserId: row.wecom_user_id,
    crmUserId: row.crm_user_id,
    status: row.binding_status === "revoked" ? "revoked" : "active",
    verifiedAt: row.verified_at instanceof Date ? row.verified_at.toISOString() : row.verified_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadWecomCommandReceipts(pool: mysql.Pool): Promise<WecomCommandReceipt[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM wecom_command_receipts ORDER BY received_at DESC LIMIT 5000")).map((row) => ({
    id: row.id,
    endpointId: row.endpoint_id,
    connectionId: row.connection_id,
    teamId: row.team_id,
    messageKey: row.message_key,
    wecomUserId: row.wecom_user_id,
    responseHash: row.response_hash || "",
    receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : row.received_at || ""
  }));
}

export async function loadOcrJobs(pool: mysql.Pool): Promise<OcrJob[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM ocr_jobs")).map((row) => ({
    id: row.id,
    status: row.status,
    confidence: Number(row.confidence),
    fields: typeof row.fields_json === "string" ? JSON.parse(row.fields_json) : row.fields_json,
    batchId: row.batch_id || "",
    sourceFileName: row.source_file_name || "",
    errorMessage: row.error_message || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    ownerId: row.owner_id || row.created_by || "",
    teamId: row.team_id || ""
  }));
}

export async function loadWebsiteOpportunities(pool: MysqlQuerySource): Promise<WebsiteOpportunity[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM website_opportunities FORCE INDEX (idx_website_opps_created) ORDER BY created_at DESC"
  )).map((row) => ({
    id: row.id,
    company: row.company,
    business: row.business,
    country: row.country,
    website: row.website,
    contact: row.contact,
    contactInfo: row.contact_info,
    description: row.description,
    ownerId: row.owner_id,
    teamId: row.team_id,
    status: row.status,
    customerId: row.customer_id || undefined,
    dealId: row.deal_id || undefined,
    leadId: row.lead_id || undefined,
    parseMode: row.parse_mode || "rule",
    source: row.source || undefined,
    sourceLabel: row.source_label || undefined,
    sourceEvidence: row.source_evidence_json
      ? (typeof row.source_evidence_json === "string" ? JSON.parse(row.source_evidence_json) : row.source_evidence_json)
      : [],
    extractedContacts: row.extracted_contacts_json
      ? (typeof row.extracted_contacts_json === "string"
        ? JSON.parse(row.extracted_contacts_json)
        : row.extracted_contacts_json)
      : [],
    contactEnrichmentAttempts: row.contact_enrichment_attempts_json
      ? (typeof row.contact_enrichment_attempts_json === "string"
        ? JSON.parse(row.contact_enrichment_attempts_json)
        : row.contact_enrichment_attempts_json)
      : [],
    verificationReport: row.verification_report_json
      ? (typeof row.verification_report_json === "string"
        ? JSON.parse(row.verification_report_json)
        : row.verification_report_json)
      : undefined,
    searchReport: row.search_report_json
      ? (typeof row.search_report_json === "string"
        ? JSON.parse(row.search_report_json)
        : row.search_report_json)
      : undefined,
    scorecard: row.scorecard_json
      ? (typeof row.scorecard_json === "string"
        ? JSON.parse(row.scorecard_json)
        : row.scorecard_json)
      : undefined,
    confidence: row.confidence === undefined || row.confidence === null ? undefined : Number(row.confidence),
    lastDevelopmentEmailAt: row.last_development_email_at instanceof Date ? row.last_development_email_at.toISOString() : row.last_development_email_at || "",
    lastDevelopmentEmailSubject: row.last_development_email_subject || "",
    lastDevelopmentEmailTo: row.last_development_email_to || "",
    verifiedAt: row.verified_at instanceof Date ? row.verified_at.toISOString() : row.verified_at || "",
    statusChangedAt: row.status_changed_at instanceof Date ? row.status_changed_at.toISOString() : row.status_changed_at || "",
    excludedReason: row.excluded_reason || "",
    shortlistedAt: row.shortlisted_at instanceof Date ? row.shortlisted_at.toISOString() : row.shortlisted_at || undefined,
    shortlistedBy: row.shortlisted_by || undefined,
    shortlistSourceRunId: row.shortlist_source_run_id || undefined,
    tenantProspectId: row.tenant_prospect_id || undefined,
    organizationId: row.organization_id || undefined,
    coverageClassification: row.coverage_classification || undefined,
    coverageQueueState: row.coverage_queue_state || undefined,
    coverageReasonCode: row.coverage_reason_code || "",
    lastTouchpointAt: row.last_touchpoint_at instanceof Date ? row.last_touchpoint_at.toISOString() : row.last_touchpoint_at || "",
    lastTouchpointChannel: row.last_touchpoint_channel || undefined,
    lastReplyClassification: row.last_reply_classification || undefined,
    nextFollowAt: row.next_follow_at || "",
    outreachState: row.outreach_state || "uncontacted",
    lastOpenedAt: row.last_opened_at instanceof Date ? row.last_opened_at.toISOString() : row.last_opened_at || "",
    lastClickedAt: row.last_clicked_at instanceof Date ? row.last_clicked_at.toISOString() : row.last_clicked_at || "",
    openCount: Number(row.open_count || 0),
    clickCount: Number(row.click_count || 0),
    invalidContactChannels: row.invalid_contact_channels_json
      ? (typeof row.invalid_contact_channels_json === "string"
        ? JSON.parse(row.invalid_contact_channels_json)
        : row.invalid_contact_channels_json)
      : [],
    websiteProbeAttempts: row.website_probe_attempts_json
      ? (typeof row.website_probe_attempts_json === "string"
        ? JSON.parse(row.website_probe_attempts_json)
        : row.website_probe_attempts_json)
      : [],
    websiteDiscoveryAttempts: row.website_discovery_attempts_json
      ? (typeof row.website_discovery_attempts_json === "string"
        ? JSON.parse(row.website_discovery_attempts_json)
        : row.website_discovery_attempts_json)
      : [],
    identityBootstrapAttempts: row.identity_bootstrap_attempts_json
      ? (typeof row.identity_bootstrap_attempts_json === "string"
        ? JSON.parse(row.identity_bootstrap_attempts_json)
        : row.identity_bootstrap_attempts_json)
      : [],
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadProspectCandidateProcessingStates(
  pool: MysqlQuerySource
): Promise<ProspectCandidateProcessingState[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT * FROM prospect_candidate_processing
     ORDER BY processed_at, hit_id`
  )).map((row) => ({
    hitId: row.hit_id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    runId: row.run_id,
    ledgerId: row.ledger_id,
    status: row.processing_status,
    failureCode: row.failure_code || "",
    candidateId: row.candidate_id || undefined,
    sourceRecordId: row.source_record_id || undefined,
    sourceCompany: row.source_company || undefined,
    sourceCountry: row.source_country || undefined,
    sourceDomain: row.source_domain || undefined,
    processedAt: mysqlIsoDate(row.processed_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}
