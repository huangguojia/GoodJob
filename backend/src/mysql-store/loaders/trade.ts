// 读取：单据/报价/产品/订单/发货/市场/考试/知识库
import { rows } from "./../schema/helpers.js";
import mysql from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  decryptAgentJobPayload,
  encryptAgentJobPayload,
  validateAgentJobSecurity
} from "../../agent-job-security.js";
import {
  prospectRunExecutionSnapshotHash
} from "../../prospect-runs.js";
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
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";
import type { CompanyProfile, DocumentAssetPlacement, DocumentDefaultProfile, DocumentLetterhead, DocumentSignature, DocumentStamp, Order, OrderEvent, OrderFile, OrderItem, Product, Shipment, ShipmentItem, TeamSystemSettings } from "../../types.js";

export async function loadAiModelConfigs(
  pool: MysqlQuerySource
): Promise<AiModelConfig[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM ai_model_configs ORDER BY updated_at DESC");
  const configs: AiModelConfig[] = [];
  for (const row of storedRows) {
    const provider = row.provider || "openai";
    const context = {
      id: row.id,
      provider,
      ownerId: row.owner_id,
      teamId: row.team_id
    };
    const storedApiKey = row.api_key || "";
    const apiKey = storedApiKey && isEncryptedAiModelApiKey(storedApiKey)
      ? decryptAiModelApiKey(context, storedApiKey)
      : storedApiKey;
    if (storedApiKey && !isEncryptedAiModelApiKey(storedApiKey)) {
      await pool.query(
        "UPDATE ai_model_configs SET api_key = ? WHERE id = ?",
        [encryptAiModelApiKey(context, storedApiKey), row.id]
      );
    }
    configs.push({
      id: row.id,
      provider,
      protocol: row.protocol || (provider === "anthropic" ? "anthropic" : provider === "gemini" ? "gemini" : "openai-compatible"),
      name: row.name,
      baseUrl: row.base_url,
      model: row.model,
      apiKey,
      enabled: Boolean(row.enabled),
      temperature: Number(row.temperature ?? 0.1),
      useLeadFinder: row.use_lead_finder === undefined || row.use_lead_finder === null ? true : Boolean(row.use_lead_finder),
      useWebsiteParse: row.use_website_parse === undefined || row.use_website_parse === null ? true : Boolean(row.use_website_parse),
      useScoring: row.use_scoring === undefined || row.use_scoring === null ? true : Boolean(row.use_scoring),
      useEmailDraft: row.use_email_draft === undefined || row.use_email_draft === null ? true : Boolean(row.use_email_draft),
      useExam: Boolean(row.use_exam),
      lastTestAt: row.last_test_at instanceof Date ? row.last_test_at.toISOString() : row.last_test_at || undefined,
      lastTestStatus: row.last_test_status || "untested",
      lastTestMessage: row.last_test_message || "",
      webSearchStatus: row.web_search_status || "untested",
      webSearchTestAt: row.web_search_test_at instanceof Date ? row.web_search_test_at.toISOString() : row.web_search_test_at || undefined,
      webSearchTestMessage: row.web_search_test_message || "",
      webSearchCitationCount: Number(row.web_search_citation_count || 0),
      ownerId: row.owner_id,
      teamId: row.team_id,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
    });
  }
  return configs;
}

export async function loadProducts(
  pool: MysqlQuerySource
): Promise<Product[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM products ORDER BY updated_at DESC");
  // DECIMAL 列经 mysql2 回来是字符串，且「未填」与「填 0」要能区分 → 统一转成 number | undefined。
  const optNum = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : Number(v));
  return storedRows.map((row) => ({
    id: row.id,
    nameZh: row.name_zh || "",
    nameEn: row.name_en || "",
    model: row.model || "",
    category: row.category || "",
    unit: row.unit || "pcs",
    price: Number(row.price ?? 0),
    currency: row.currency || "USD",
    hsCode: row.hs_code || "",
    descriptionZh: row.description_zh || "",
    descriptionEn: row.description_en || "",
    tags: parseJsonArray(row.tags),
    imageUrl: row.image_url || "",
    sku: row.sku || "",
    material: row.material || "",
    color: row.color || "",
    sizeSpec: row.size_spec || "",
    netWeight: optNum(row.net_weight),
    packWeight: optNum(row.pack_weight),
    packLength: optNum(row.pack_length),
    packWidth: optNum(row.pack_width),
    packHeight: optNum(row.pack_height),
    unitsPerCarton: optNum(row.units_per_carton),
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item));
    } catch {
      return value.split(",").map((item) => item.trim()).filter(Boolean);
    }
  }
  return [];
}

function parseJsonObject<T>(value: unknown, fallback: T): T {
  if (value && typeof value === "object") return value as T;
  if (typeof value === "string" && value.trim()) {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export async function loadShipments(
  pool: MysqlQuerySource
): Promise<Shipment[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM shipments ORDER BY updated_at DESC");
  return storedRows.map((row) => ({
    id: row.id,
    shipmentNo: row.shipment_no || "",
    dealId: row.deal_id || "",
    dealTitle: row.deal_title || "",
    customerName: row.customer_name || "",
    destinationCountry: row.destination_country || "",
    destinationPort: row.destination_port || "",
    destinationAddress: row.destination_address || "",
    courier: row.courier || "",
    trackingCode: row.tracking_code || "",
    trackingImageUrl: row.tracking_image_url || "",
    status: (row.status || "draft") as Shipment["status"],
    statusSource: (row.status_source || "local") as Shipment["statusSource"],
    lastSyncedAt: row.last_synced_at || undefined,
    syncError: row.sync_error || "",
    trackingEvents: parseJsonObject<Shipment["trackingEvents"]>(row.tracking_events, []),
    shippedAt: row.shipped_at || "",
    estimatedArrival: row.estimated_arrival || "",
    note: row.note || "",
    items: parseJsonObject<ShipmentItem[]>(row.items, []),
    orderId: row.order_id || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

function dateOnly(value: unknown): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function isoOrEmpty(value: unknown): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

export async function loadOrders(pool: MysqlQuerySource): Promise<Order[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM orders ORDER BY created_at DESC");
  return storedRows.map((row) => ({
    id: row.id,
    orderNo: row.order_no || "",
    companyOrderNo: row.company_order_no || "",
    dealId: row.deal_id || "",
    splitSeq: Number(row.split_seq || 1),
    customerId: row.customer_id || "",
    customerName: row.customer_name || "",
    status: (row.order_status || "pending") as Order["status"],
    currency: row.currency || "USD",
    amount: Number(row.amount || 0),
    incoterm: row.incoterm || "",
    paymentTerm: row.payment_term || "",
    portLoading: row.port_loading || "",
    portDischarge: row.port_discharge || "",
    buyerPoNo: row.buyer_po_no || "",
    productionRequired: Boolean(row.production_required),
    expectedShipAt: dateOnly(row.expected_ship_at),
    confirmedAt: isoOrEmpty(row.confirmed_at),
    shippedAt: isoOrEmpty(row.shipped_at),
    deliveredAt: isoOrEmpty(row.delivered_at),
    completedAt: isoOrEmpty(row.completed_at),
    cancelledAt: isoOrEmpty(row.cancelled_at),
    cancelReason: row.cancel_reason || "",
    erpOrderNo: row.erp_order_no || "",
    erpSyncStatus: (row.erp_sync_status || "none") as Order["erpSyncStatus"],
    source: (row.order_source || "manual") as Order["source"],
    ownerId: row.owner_id,
    teamId: row.team_id,
    remark: row.remark || "",
    createdBy: row.created_by || "",
    createdAt: isoOrEmpty(row.created_at),
    updatedAt: isoOrEmpty(row.updated_at)
  }));
}

export async function loadOrderItems(pool: MysqlQuerySource): Promise<OrderItem[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM order_items ORDER BY order_id, line_no");
  return storedRows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    lineNo: Number(row.line_no || 10),
    product: row.product || "",
    spec: row.spec || "",
    qty: Number(row.qty || 0),
    unit: row.unit || "",
    unitPrice: Number(row.unit_price || 0),
    amount: Number(row.amount || 0),
    shippedQty: Number(row.shipped_qty || 0),
    remark: row.remark || ""
  }));
}

export async function loadOrderEvents(pool: MysqlQuerySource): Promise<OrderEvent[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM order_events ORDER BY created_at DESC");
  return storedRows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    type: (row.event_type || "note") as OrderEvent["type"],
    fromStatus: row.from_status || undefined,
    toStatus: row.to_status || undefined,
    content: row.content || "",
    operatorId: row.operator_id || "",
    refType: row.ref_type || undefined,
    refId: row.ref_id || undefined,
    createdAt: isoOrEmpty(row.created_at)
  }));
}

export async function loadOrderFiles(pool: MysqlQuerySource): Promise<OrderFile[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM order_files ORDER BY created_at DESC");
  return storedRows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    assetId: row.asset_id,
    kind: (row.file_kind || "other") as OrderFile["kind"],
    note: row.note || "",
    createdBy: row.created_by || "",
    createdAt: isoOrEmpty(row.created_at),
    supersededByFileId: row.superseded_by_file_id || ""
  }));
}

export async function loadLogs(
  pool: MysqlQuerySource
): Promise<LogEntry[]> {
  const storedRows = await rows<Record<string, any>>(pool, "SELECT * FROM logs ORDER BY created_at DESC");
  return storedRows.map((row) => ({
    id: row.id,
    level: (row.level || "info") as LogEntry["level"],
    category: (row.category || "system") as LogEntry["category"],
    action: row.action || "",
    message: row.message || "",
    actorId: row.actor_id || "",
    actorName: row.actor_name || "",
    meta: parseJsonObject<Record<string, unknown>>(row.meta, {}),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    ownerId: row.owner_id,
    teamId: row.team_id
  }));
}

export async function loadLeadSourceConfigs(pool: mysql.Pool): Promise<LeadSourceConfig[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM lead_source_configs ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    provider: row.provider,
    scope: row.scope === "team" ? "team" : "personal",
    apiKey: row.api_key || "",
    baseUrl: row.base_url || "",
    enabled: Boolean(row.enabled),
    lastTestAt: row.last_test_at instanceof Date ? row.last_test_at.toISOString() : row.last_test_at || undefined,
    lastTestStatus: row.last_test_status || "untested",
    lastTestMessage: row.last_test_message || "",
    usageJson: row.usage_json || undefined,
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadProviderCatalog(
  pool: MysqlQuerySource
): Promise<ProviderCatalogItem[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM provider_catalog ORDER BY created_at ASC, code ASC")).map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    sourceLevel: row.source_level,
    accessMode: row.access_mode,
    baseUrl: row.base_url || "",
    officialDocsUrl: row.official_docs_url || "",
    capabilities: typeof row.capability_json === "string" ? JSON.parse(row.capability_json) : row.capability_json || [],
    allowedFields: typeof row.allowed_fields_json === "string" ? JSON.parse(row.allowed_fields_json) : row.allowed_fields_json || [],
    licensePolicy: typeof row.license_policy_json === "string" ? JSON.parse(row.license_policy_json) : row.license_policy_json || {},
    defaultRatePolicy: typeof row.default_rate_policy_json === "string" ? JSON.parse(row.default_rate_policy_json) : row.default_rate_policy_json || {},
    retentionPolicy: typeof row.retention_policy_json === "string" ? JSON.parse(row.retention_policy_json) : row.retention_policy_json || {},
    status: row.status,
    version: row.version || "1.0",
    reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadProviderConnections(
  pool: MysqlQuerySource
): Promise<ProviderConnection[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM provider_connections ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    providerId: row.provider_id,
    scope: row.scope === "team" || row.scope === "platform" ? row.scope : "personal",
    credentialRef: row.credential_ref,
    configurationEncrypted: row.configuration_encrypted,
    status: row.status === "active" || row.status === "error" ? row.status : "disabled",
    quotaPolicy: typeof row.quota_policy_json === "string" ? JSON.parse(row.quota_policy_json) : row.quota_policy_json || {},
    budgetPolicy: typeof row.budget_policy_json === "string" ? JSON.parse(row.budget_policy_json) : row.budget_policy_json || {},
    lastHealthAt: row.last_health_at instanceof Date ? row.last_health_at.toISOString() : row.last_health_at || "",
    lastHealthStatus: row.last_health_status === "passed" || row.last_health_status === "failed" ? row.last_health_status : "untested",
    lastErrorCode: row.last_error_code || "",
    lastHealthMessage: row.last_health_message || "",
    usage: row.usage_text || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    createdBy: row.created_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadProviderRequestLogs(
  pool: MysqlQuerySource
): Promise<ProviderRequestLog[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM provider_request_logs ORDER BY requested_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    providerId: row.provider_id,
    connectionId: row.connection_id || "",
    runId: row.run_id,
    runShardId: row.run_shard_id,
    requestFingerprint: row.request_fingerprint,
    endpointCode: row.endpoint_code,
    httpStatus: Number(row.http_status || 0),
    attempt: Number(row.attempt || 1),
    quotaUnits: Number(row.quota_units || 0),
    costAmount: Number(row.cost_amount || 0),
    currency: row.currency || "",
    durationMs: Number(row.duration_ms || 0),
    responseSize: Number(row.response_size || 0),
    errorCode: row.error_code || "",
    requestedAt: row.requested_at instanceof Date ? row.requested_at.toISOString() : row.requested_at
  }));
}

export async function loadProviderResponseCache(pool: mysql.Pool): Promise<ProviderResponseCache[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM provider_response_cache ORDER BY fetched_at DESC"
  )).map((row) => ({
    id: row.id,
    providerId: row.provider_id,
    providerVersion: row.provider_version,
    requestFingerprint: row.request_fingerprint,
    payloadEncrypted: row.payload_encrypted,
    payloadHash: row.payload_hash,
    fetchedAt: row.fetched_at instanceof Date ? row.fetched_at.toISOString() : row.fetched_at,
    expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : row.expires_at,
    licenseScope: row.license_scope,
    status: row.status === "invalid" ? "invalid" : "active"
  }));
}

export async function loadMarketTradeObservations(pool: mysql.Pool): Promise<MarketTradeObservation[]> {
  return (await rows<Record<string, any>>(
    pool,
    "SELECT * FROM market_trade_observations ORDER BY observed_at DESC"
  )).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    campaignId: row.campaign_id,
    providerId: row.provider_id,
    reporterCountry: row.reporter_country,
    partnerCountry: row.partner_country,
    reporterCode: row.reporter_code || "",
    partnerCode: row.partner_code || "",
    tradeFlow: row.trade_flow === "EXPORT" ? "EXPORT" : "IMPORT",
    classification: row.classification,
    commodityCode: row.commodity_code,
    commodityDescription: row.commodity_description || "",
    period: row.period_value,
    tradeValueUsd: row.trade_value_usd === null ? null : Number(row.trade_value_usd),
    netWeightKg: row.net_weight_kg === null ? null : Number(row.net_weight_kg),
    quantity: row.quantity_value === null ? null : Number(row.quantity_value),
    quantityUnit: row.quantity_unit || "",
    isAggregate: Boolean(row.is_aggregate),
    suppressed: Boolean(row.suppressed),
    statusFlags: typeof row.status_flags_json === "string"
      ? JSON.parse(row.status_flags_json)
      : row.status_flags_json || [],
    rawRecordId: row.raw_record_id,
    payloadHash: row.payload_hash,
    adapterVersion: row.adapter_version,
    sourceRevision: row.source_revision || "",
    observedAt: row.observed_at instanceof Date ? row.observed_at.toISOString() : row.observed_at,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

const marketOpportunityStatusSchema = z.enum([
  "metrics_ready",
  "partial",
  "insufficient_data"
]);

const marketOpportunitySnapshotStatusSchema = z.enum([
  "metrics_ready",
  "insufficient_data"
]);

const marketOpportunityEvidencePersistenceSchema = z.object({
  observationId: z.string().min(1).max(80),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/i),
  providerId: z.literal("un_comtrade"),
  adapterVersion: z.string().min(1).max(40),
  sourceRevision: z.string().max(120),
  period: z.string().regex(/^\d{4}$/),
  reporterCountry: z.string().min(1).max(100),
  reporterCode: z.string().min(1).max(16),
  partnerCountry: z.string().min(1).max(100),
  partnerCode: z.string().max(16),
  tradeFlow: z.literal("IMPORT"),
  classification: z.string().min(1).max(40),
  commodityCode: z.string().min(1).max(32),
  tradeValueUsd: z.number().finite().nonnegative().nullable(),
  suppressed: z.boolean(),
  statusFlags: z.array(z.string().max(80))
}).strict();

const marketOpportunityMetricsPersistenceSchema = z.object({
  metricVersion: z.literal("market_opportunity_facts_v1"),
  reportedImportValueSeries: z.array(z.object({
    period: z.string().regex(/^\d{4}$/),
    tradeValueUsd: z.number().finite().nonnegative(),
    evidence: marketOpportunityEvidencePersistenceSchema
  }).strict()).max(3),
  yoyChanges: z.array(z.object({
    fromPeriod: z.string().regex(/^\d{4}$/),
    toPeriod: z.string().regex(/^\d{4}$/),
    value: z.number().finite().nullable(),
    reason: z.string().max(80)
  }).strict()).max(2),
  twoYearCagr: z.number().finite().nullable(),
  twoYearCagrReason: z.string().max(80),
  chinaMainlandSupplyShare: z.number().finite().min(0).max(1).nullable(),
  chinaMainlandSupplyShareReason: z.string().max(80),
  chinaMainlandEvidence: marketOpportunityEvidencePersistenceSchema.nullable()
}).strict();

export const marketOpportunityBatchPersistenceSchema = z.object({
  id: z.string().min(1).max(80),
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  campaignId: z.string().min(1).max(80),
  providerId: z.literal("un_comtrade"),
  datasetFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
  policyVersion: z.literal("market_opportunity_facts_v1"),
  status: marketOpportunityStatusSchema,
  emptyReason: z.enum([
    "",
    "no_eligible_observations",
    "missing_world_series",
    "non_contiguous_three_year_series",
    "all_candidates_insufficient"
  ]),
  candidateCount: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  comparisonPeriods: z.array(z.string().regex(/^\d{4}$/)),
  firstTriggerJobId: z.string().min(1).max(80),
  observationCutoffAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime()
}).strict();

export const marketOpportunitySnapshotPersistenceSchema = z.object({
  id: z.string().min(1).max(80),
  batchId: z.string().min(1).max(80),
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  campaignId: z.string().min(1).max(80),
  providerId: z.literal("un_comtrade"),
  reporterCountry: z.string().min(1).max(100),
  reporterCode: z.string().min(1).max(16),
  classification: z.string().min(1).max(40),
  commodityCode: z.string().min(1).max(32),
  commodityDescription: z.string().max(500),
  comparisonPeriod: z.union([z.literal(""), z.string().regex(/^\d{4}$/)]),
  snapshotStatus: marketOpportunitySnapshotStatusSchema,
  insufficiencyReasons: z.array(z.string().min(1).max(120)),
  metrics: marketOpportunityMetricsPersistenceSchema,
  marketScore: z.null(),
  growthScore: z.null(),
  chinaSupplyScore: z.null(),
  createdAt: z.string().datetime()
}).strict();

export const marketOpportunityCalculationPersistenceSchema = z.object({
  id: z.string().min(1).max(80),
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  campaignId: z.string().min(1).max(80),
  triggerJobId: z.string().min(1).max(80),
  batchId: z.string().min(1).max(80),
  datasetFingerprint: z.string().regex(/^[a-f0-9]{64}$/i),
  policyVersion: z.literal("market_opportunity_facts_v1"),
  outcome: marketOpportunityStatusSchema,
  reusedBatch: z.boolean(),
  sequence: z.number().int().positive(),
  calculatedAt: z.string().datetime()
}).strict();

export type MysqlQuerySource = Pick<mysql.Pool, "query">;

export function mysqlIsoDate(value: unknown) {
  return value instanceof Date ? value.toISOString() : String(value || "");
}

export function mysqlJson(value: unknown) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function prospectRunQueueBindingHash(input: {
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string | null;
  jobId: string;
  jobType: string;
  parentJobId: string;
  bridgeVersion: string;
  executionSnapshotHash: string;
}) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export async function repairProspectRunExecutionSnapshotIntegrity(pool: mysql.Pool) {
  const connection = await pool.getConnection();
  const repaired = { runs: 0, bindings: 0, jobs: 0 };
  try {
    await connection.beginTransaction();
    const runRows = await rows<Record<string, unknown>>(
      connection,
      `SELECT id, execution_snapshot_json, execution_snapshot_hash
       FROM prospect_search_runs
       WHERE queue_bridge_version = 'v1'
       ORDER BY id
       FOR UPDATE`
    );
    for (const runRow of runRows) {
      const runId = String(runRow.id);
      const snapshot = mysqlJson(
        runRow.execution_snapshot_json
      ) as ProspectSearchRun["executionSnapshot"];
      const expectedHash = prospectRunExecutionSnapshotHash(snapshot);
      const previousRunHash = String(runRow.execution_snapshot_hash || "");
      if (previousRunHash !== expectedHash) {
        await connection.query(
          `UPDATE prospect_search_runs
           SET execution_snapshot_hash = ?
           WHERE id = ?`,
          [expectedHash, runId]
        );
        repaired.runs += 1;
      }

      const [bindingResult] = await connection.query(
        `SELECT 'parent' AS binding_kind, binding.id, binding.team_id,
                binding.run_id, NULL AS shard_id, binding.owner_id,
                binding.job_id, binding.job_type, binding.parent_job_id,
                binding.bridge_version, binding.execution_snapshot_hash,
                binding.binding_hash, job.input_json_encrypted
         FROM prospect_run_queue_parent_bindings binding
         INNER JOIN agent_jobs job ON job.id = binding.job_id
         WHERE binding.run_id = ?
         UNION ALL
         SELECT 'child' AS binding_kind, binding.id, binding.team_id,
                binding.run_id, binding.shard_id, binding.owner_id,
                binding.job_id, binding.job_type, binding.parent_job_id,
                binding.bridge_version, binding.execution_snapshot_hash,
                binding.binding_hash, job.input_json_encrypted
         FROM prospect_run_queue_child_bindings binding
         INNER JOIN agent_jobs job ON job.id = binding.job_id
         WHERE binding.run_id = ?
         ORDER BY binding_kind, id
         FOR UPDATE`,
        [runId, runId]
      );
      const bindingRows = bindingResult as Array<Record<string, unknown>>;
      for (const binding of bindingRows) {
        const context = {
          id: String(binding.job_id),
          teamId: String(binding.team_id),
          ownerId: String(binding.owner_id),
          jobType: String(binding.job_type)
        };
        const expectedBindingHash = prospectRunQueueBindingHash({
          teamId: context.teamId,
          ownerId: context.ownerId,
          runId,
          shardId: binding.shard_id === null ? null : String(binding.shard_id),
          jobId: context.id,
          jobType: context.jobType,
          parentJobId: String(binding.parent_job_id || ""),
          bridgeVersion: String(binding.bridge_version),
          executionSnapshotHash: expectedHash
        });
        const bindingSnapshotHash = String(
          binding.execution_snapshot_hash || ""
        );
        if (bindingSnapshotHash === expectedHash) continue;
        const previousBindingHash = prospectRunQueueBindingHash({
          teamId: context.teamId,
          ownerId: context.ownerId,
          runId,
          shardId: binding.shard_id === null ? null : String(binding.shard_id),
          jobId: context.id,
          jobType: context.jobType,
          parentJobId: String(binding.parent_job_id || ""),
          bridgeVersion: String(binding.bridge_version),
          executionSnapshotHash: bindingSnapshotHash
        });
        if (String(binding.binding_hash) !== previousBindingHash) {
          throw new Error(`搜索运行 ${runId} 的桥接绑定不能自动修复`);
        }

        const payload = decryptAgentJobPayload(
          context,
          "input",
          String(binding.input_json_encrypted || "")
        );
        const payloadHash = String(payload.executionSnapshotHash || "");
        if (payload.runId !== runId
          || payload.bridgeVersion !== "v1"
          || payloadHash !== bindingSnapshotHash) {
          throw new Error(`搜索运行 ${runId} 的桥接任务载荷不能自动修复`);
        }
        if (payloadHash !== expectedHash) {
          await connection.query(
            `UPDATE agent_jobs
             SET input_json_encrypted = ?
             WHERE id = ?`,
            [
              encryptAgentJobPayload(context, "input", {
                ...payload,
                executionSnapshotHash: expectedHash
              }),
              context.id
            ]
          );
          repaired.jobs += 1;
        }
        const table = binding.binding_kind === "parent"
          ? "prospect_run_queue_parent_bindings"
          : "prospect_run_queue_child_bindings";
        await connection.query(
          `UPDATE ${table}
           SET execution_snapshot_hash = ?, binding_hash = ?
           WHERE id = ?`,
          [expectedHash, expectedBindingHash, binding.id]
        );
        repaired.bindings += 1;
      }
    }
    await connection.commit();
    return repaired;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function repairKnowledgeAssetTeamOwnership(pool: mysql.Pool) {
  const connection = await pool.getConnection();
  const repaired = { assets: 0, orphans: 0 };
  const orphanIds: string[] = [];
  try {
    await connection.beginTransaction();
    const assetRows = await rows<Record<string, unknown>>(
      connection,
      `SELECT id, owner_id, team_id
       FROM knowledge_assets
       WHERE team_id IS NULL OR team_id = '' OR team_id = 'all'
       ORDER BY id
       FOR UPDATE`
    );
    for (const assetRow of assetRows) {
      const assetId = String(assetRow.id);
      const [ownerRows] = await connection.query(
        "SELECT team_id FROM users WHERE id = ? LIMIT 1",
        [String(assetRow.owner_id || "")]
      );
      const ownerTeam = String(
        (ownerRows as Array<{ team_id: string | null }>)[0]?.team_id || ""
      ).trim();
      if (ownerTeam) {
        await connection.query(
          "UPDATE knowledge_assets SET team_id = ? WHERE id = ?",
          [ownerTeam, assetId]
        );
        repaired.assets += 1;
      } else {
        repaired.orphans += 1;
        orphanIds.push(assetId);
      }
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return { ...repaired, orphanIds };
}

export const PROSPECT_CANDIDATE_ATTEMPTS_KEEP = 5;

const PROSPECT_CANDIDATE_ATTEMPTS_COLUMNS = [
  "website_probe_attempts_json",
  "website_discovery_attempts_json",
  "contact_enrichment_attempts_json",
  "identity_bootstrap_attempts_json"
] as const;

function attemptsTrimPaths() {
  return Array.from(
    { length: PROSPECT_CANDIDATE_ATTEMPTS_KEEP },
    (_, index) => `'$[${index}]'`
  ).join(", ");
}

export async function repairProspectCandidateAttemptsBloat(pool: mysql.Pool) {
  const trimmed: Record<string, number> = {};
  for (const column of PROSPECT_CANDIDATE_ATTEMPTS_COLUMNS) {
    trimmed[column] = 0;
    // 分批处理，避免单条 UPDATE 带来的长事务与超大行集。
    for (;;) {
      const [result] = await pool.query(
        `UPDATE website_opportunities
         SET ${column} = JSON_EXTRACT(${column}, ${attemptsTrimPaths()})
         WHERE JSON_LENGTH(${column}) > ?
         LIMIT 200`,
        [PROSPECT_CANDIDATE_ATTEMPTS_KEEP]
      );
      const affected = Number((result as mysql.ResultSetHeader).affectedRows || 0);
      trimmed[column] += affected;
      if (affected < 200) break;
    }
  }
  return trimmed;
}

const prospectCampaignStatusSchema = z.enum([
  "draft",
  "active",
  "paused",
  "completed",
  "archived"
]);

export const uuidV4Pattern = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

export const prospectCampaignIdPersistenceSchema = z.string().regex(
  new RegExp(`^pc_${uuidV4Pattern}$`, "i")
);

export const prospectCampaignPersistenceSchema = z.object({
  id: prospectCampaignIdPersistenceSchema,
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  status: prospectCampaignStatusSchema,
  currentVersion: z.number().int().positive(),
  revision: z.number().int().positive(),
  createdBy: z.string().min(1).max(64),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archivedAt: z.union([z.literal(""), z.string().datetime()])
}).strict();

export const prospectCampaignVersionPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pcv_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  version: z.number().int().positive(),
  snapshot: z.object({
    goal: z.string().max(1000),
    products: z.array(z.string().min(1).max(200)).max(100),
    markets: z.array(z.string().min(1).max(200)).max(100),
    customerTypes: z.array(z.string().min(1).max(200)).max(100),
    applicationScenarios: z.array(z.string().min(1).max(200)).max(100),
    icpRules: z.array(z.string().min(1).max(200)).max(100),
    exclusionRules: z.array(z.string().min(1).max(200)).max(100),
    sourceProviderIds: z.array(
      z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/)
    ).max(100)
  }).strict(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  changeSummary: z.string().max(500),
  createdBy: z.string().min(1).max(64),
  createdAt: z.string().datetime()
}).strict();

export const prospectCampaignEventPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pce_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  eventType: z.enum([
    "created",
    "updated",
    "owner_transferred",
    "strategy_created",
    "version_created",
    "status_changed"
  ]),
  actorId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(100),
  fromStatus: z.union([z.literal(""), prospectCampaignStatusSchema]),
  toStatus: z.union([z.literal(""), prospectCampaignStatusSchema]),
  fromOwnerId: z.string().max(64),
  toOwnerId: z.string().max(64),
  fromVersion: z.number().int().nonnegative(),
  toVersion: z.number().int().nonnegative(),
  revision: z.number().int().positive(),
  reason: z.string().max(500),
  createdAt: z.string().datetime()
}).strict();

const prospectStrategyQueryPersistenceSchema = z.object({
  keywordMode: z.enum(["campaign_products", "specific"]),
  positiveKeywords: z.array(z.string().min(1).max(200)).max(100),
  synonyms: z.array(z.string().min(1).max(200)).max(100),
  industryTerms: z.array(z.string().min(1).max(200)).max(100),
  purchaseScenarioTerms: z.array(z.string().min(1).max(200)).max(100),
  countryMode: z.enum(["campaign_markets", "global", "specific"]),
  countries: z.array(z.string().min(1).max(200)).max(100),
  languages: z.array(z.string().min(1).max(200)).max(100),
  customerTypeMode: z.enum(["campaign_customer_types", "all", "specific"]),
  customerTypes: z.array(z.string().min(1).max(200)).max(100),
  exclusionKeywords: z.array(z.string().min(1).max(200)).max(100),
  exclusionDomains: z.array(z.string().min(1).max(253)).max(100),
  timeWindow: z.object({
    mode: z.enum(["all", "fixed"]),
    from: z.string().max(10),
    to: z.string().max(10)
  }).strict()
}).strict();

const prospectStrategyProviderPlanPersistenceSchema = z.array(z.object({
  providerId: z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/),
  priority: z.number().int().min(1).max(100),
  pageLimit: z.number().int().min(1).max(100),
  resultLimit: z.number().int().min(1).max(1000),
  budgetLimit: z.number().finite().min(0).max(1_000_000).nullable(),
  currency: z.union([z.literal(""), z.string().regex(/^[A-Z]{3}$/)])
}).strict()).max(30);

const prospectStrategyStatusSchema = z.enum(["draft", "approved", "disabled"]);

export const prospectStrategyPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^ps_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  campaignVersion: z.number().int().positive(),
  name: z.string().min(1).max(160),
  status: prospectStrategyStatusSchema,
  revision: z.number().int().positive(),
  query: prospectStrategyQueryPersistenceSchema,
  providerPlan: prospectStrategyProviderPlanPersistenceSchema,
  queryFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  fingerprintVersion: z.literal("v1"),
  ownerId: z.string().min(1).max(64),
  createdBy: z.string().min(1).max(64),
  approvedBy: z.string().max(64),
  approvedAt: z.union([z.literal(""), z.string().datetime()]),
  disabledBy: z.string().max(64),
  disabledAt: z.union([z.literal(""), z.string().datetime()]),
  disableReason: z.string().max(500),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict();

export const prospectStrategyEventPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pse_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  strategyId: z.string().regex(new RegExp(`^ps_${uuidV4Pattern}$`, "i")),
  eventType: z.enum([
    "created",
    "updated",
    "approved",
    "disabled",
    "owner_transferred"
  ]),
  actorId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(100),
  fromStatus: z.union([z.literal(""), prospectStrategyStatusSchema]),
  toStatus: prospectStrategyStatusSchema,
  fromRevision: z.number().int().nonnegative(),
  toRevision: z.number().int().positive(),
  reason: z.string().max(500),
  createdAt: z.string().datetime()
}).strict();

export const prospectSchedulePersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^psc_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  ownerId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  campaignVersion: z.number().int().positive(),
  strategyId: z.string().regex(new RegExp(`^ps_${uuidV4Pattern}$`, "i")),
  frequency: z.enum(["daily", "weekly", "monthly"]),
  status: z.enum(["active", "paused"]),
  timezone: z.string().min(1).max(100),
  nextRunAt: z.string().datetime(),
  lastRunAt: z.union([z.literal(""), z.string().datetime()]),
  lastRunId: z.union([
    z.literal(""),
    z.string().regex(new RegExp(`^pr_${uuidV4Pattern}$`, "i"))
  ]),
  lastPlannedAt: z.union([z.literal(""), z.string().datetime()]),
  lastFailureCode: z.string().max(100),
  lastFailureReason: z.string().max(500),
  recurringCostApproved: z.boolean(),
  revision: z.number().int().positive(),
  createdBy: z.string().min(1).max(64),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict();

const prospectSearchRunStatusPersistenceSchema = z.enum([
  "queued",
  "running",
  "pause_requested",
  "paused",
  "cancel_requested",
  "cancelled",
  "succeeded",
  "succeeded_empty",
  "partial_success",
  "failed"
]);

const prospectRunShardStatusPersistenceSchema = z.enum([
  "queued",
  "running",
  "retry_scheduled",
  "pause_requested",
  "paused",
  "cancel_requested",
  "cancelled",
  "succeeded",
  "succeeded_empty",
  "partial_success",
  "failed"
]);

const providerAccessModePersistenceSchema = z.enum([
  "api",
  "bulk_file",
  "website_controlled",
  "manual_assisted",
  "disabled"
]);

const prospectResolvedQueryPersistenceSchema = z.object({
  positiveKeywords: z.array(z.string().min(1).max(200)).max(100),
  synonyms: z.array(z.string().min(1).max(200)).max(100),
  industryTerms: z.array(z.string().min(1).max(200)).max(100),
  purchaseScenarioTerms: z.array(z.string().min(1).max(200)).max(100),
  countries: z.array(z.string().min(1).max(200)).max(100),
  languages: z.array(z.string().min(1).max(200)).max(100),
  customerTypes: z.array(z.string().min(1).max(200)).max(100),
  exclusionKeywords: z.array(z.string().min(1).max(200)).max(100),
  exclusionDomains: z.array(z.string().min(1).max(253)).max(100),
  timeWindow: z.object({
    mode: z.enum(["all", "fixed"]),
    from: z.string().max(10),
    to: z.string().max(10)
  }).strict()
}).strict();

const prospectRunProviderSnapshotPersistenceSchema = z.object({
  providerCode: z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/),
  position: z.number().int().min(1).max(30),
  priority: z.number().int().min(1).max(100),
  pageLimit: z.number().int().min(1).max(100),
  resultLimit: z.number().int().min(1).max(1000),
  budgetLimit: z.number().finite().min(0).max(1_000_000).nullable(),
  currency: z.union([z.literal(""), z.string().regex(/^[A-Z]{3}$/)]),
  adapterVersion: z.string().min(1).max(80),
  contractVersion: z.string().min(1).max(80),
  catalogVersion: z.string().min(1).max(80),
  capabilities: z.array(z.string().min(1).max(100)).max(100),
  accessMode: providerAccessModePersistenceSchema
}).strict();

const prospectRunExecutionSnapshotPersistenceSchema = z.object({
  contractVersion: z.literal("search_run_control_plane_v1"),
  globalResultLimit: z.number().int().min(1).max(1000).optional(),
  campaign: z.object({
    id: prospectCampaignIdPersistenceSchema,
    name: z.string().min(1).max(160),
    version: z.number().int().positive(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    snapshot: prospectCampaignVersionPersistenceSchema.shape.snapshot
  }).strict(),
  strategy: z.object({
    id: prospectStrategyPersistenceSchema.shape.id,
    name: z.string().min(1).max(160),
    revision: z.number().int().positive(),
    fingerprintVersion: z.literal("v1"),
    queryFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    query: prospectStrategyQueryPersistenceSchema
  }).strict(),
  resolvedQuery: prospectResolvedQueryPersistenceSchema,
  providerResolvedQueries: z.record(
    z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/),
    prospectResolvedQueryPersistenceSchema
  ).optional(),
  queryPlan: z.object({
    source: z.literal("super_search"),
    plannerVersion: z.string().min(1).max(80),
    missionId: z.string().regex(new RegExp(`^pssm_${uuidV4Pattern}$`, "i")),
    roundNo: z.number().int().min(1).max(100),
    theme: z.string().min(1).max(80).regex(/^[a-z0-9_]+$/),
    planningMode: z.enum(["rules", "ai_enhanced"]).optional(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    providerQueriesFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional()
  }).strict().optional(),
  providerPlan: z.array(
    prospectRunProviderSnapshotPersistenceSchema
  ).min(1).max(30)
}).strict();

export const prospectSearchRunPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pr_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  campaignId: prospectCampaignIdPersistenceSchema,
  campaignVersion: z.number().int().positive(),
  strategyId: prospectStrategyPersistenceSchema.shape.id,
  ownerId: z.string().min(1).max(64),
  status: prospectSearchRunStatusPersistenceSchema,
  revision: z.number().int().positive(),
  executionEpoch: z.number().int().positive(),
  operationCode: z.literal("create_search_run_v1"),
  idempotencyKeyHash: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  queryFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  executionSnapshot: prospectRunExecutionSnapshotPersistenceSchema,
  executionSnapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
  queueBridgeVersion: z.literal("v1").nullable(),
  parentRunId: z.literal(""),
  createdBy: z.string().min(1).max(64),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  pausedAt: z.union([z.literal(""), z.string().datetime()]),
  cancelledAt: z.union([z.literal(""), z.string().datetime()])
}).strict();

export const prospectRunShardPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^prsh_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  runId: prospectSearchRunPersistenceSchema.shape.id,
  providerCode: z.string().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/),
  position: z.number().int().min(1).max(30),
  status: prospectRunShardStatusPersistenceSchema,
  pageLimit: z.number().int().min(1).max(100),
  resultLimit: z.number().int().min(1).max(1000),
  budgetLimit: z.number().finite().min(0).max(1_000_000).nullable(),
  currency: z.union([z.literal(""), z.string().regex(/^[A-Z]{3}$/)]),
  adapterVersion: z.string().min(1).max(80),
  contractVersion: z.string().min(1).max(80),
  catalogVersion: z.string().min(1).max(80),
  capabilities: z.array(z.string().min(1).max(100)).max(100),
  accessMode: providerAccessModePersistenceSchema,
  hasCursor: z.literal(false),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime()
}).strict();

export const prospectRunEventPersistenceSchema = z.object({
  id: z.string().regex(new RegExp(`^pre_${uuidV4Pattern}$`, "i")),
  teamId: z.string().min(1).max(64),
  runId: prospectSearchRunPersistenceSchema.shape.id,
  sequence: z.number().int().positive(),
  eventType: z.enum([
    "created",
    "started",
    "pause_requested",
    "paused",
    "resumed",
    "cancel_requested",
    "cancelled",
    "completed",
    "failed"
  ]),
  actorId: z.string().min(1).max(64),
  requestId: z.string().min(1).max(100),
  fromStatus: z.union([
    z.literal(""),
    prospectSearchRunStatusPersistenceSchema
  ]),
  toStatus: prospectSearchRunStatusPersistenceSchema,
  fromRevision: z.number().int().nonnegative(),
  toRevision: z.number().int().positive(),
  reason: z.string().max(500),
  createdAt: z.string().datetime()
}).strict();
