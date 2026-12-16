// createMysqlStore：连接、迁移编排、种子数据与 store 装配
import { ensureInitialAdmin } from "./bootstrap.js";
import { MysqlStoreProcessRole, acquireProductionInstanceLock, createReloadGuard, createSerializedTaskQueue, loadProspectCampaignState, persistProspectCampaignState, persistProspectExecutionState, persistProspectSuperSearchState, persistenceSnapshot, replaceProspectCampaignCache, replaceProspectExecutionCache, validationView } from "./connection.js";
import { defaultUrl } from "./context.js";
import { loadAgentEvaluationRuns, loadAgentJobIdempotencyAliases, loadAgentJobs, loadAgentKnowledgeDocuments, loadAgentMemories, loadAgentMissionCheckpoints, loadAgentModelCalls, loadAgentRunEvents, loadAgentRunSteps, loadAgentRuns, loadAgentTriggerEvents, loadAgentTriggerRules, loadCaseStudies, loadCommissionCalculations, loadCommissionExports, loadCommissionItems, loadCommissionProducts, loadCommissionRules, loadCompetitors, loadCustomerMaintenanceWatches, loadDailyReportComments, loadDailyReports, loadInternalMessages, loadMemos, loadMonthlySalesRecords, loadOutreachSequences, loadPeers, loadProblems, loadProspectOutreachBatches, loadProspectOutreachPlans, loadSalesDistillations, loadSalesPlaybookActivations, loadSalesRecordAudits, loadSalesTrainingRuns, loadWhatsAppBindings, loadWhatsAppMessages } from "./loaders/agent.js";
import { customerFromRow, loadAcquisitionOutcomeFeedback, loadCompanyProfiles, loadCustomerAcquisitionSourceEvents, loadCustomerActivities, loadCustomerIntelligenceSuggestions, loadCustomerOwnershipEvents, loadCustomers, loadDealEvents, loadDealRecommendations, loadDeals, loadDocumentDefaultProfiles, loadDocumentLetterheads, loadDocumentSignatures, loadDocumentStamps, loadExamAssignments, loadExamAttempts, loadExamQuestionLinks, loadExamQuestions, loadExamRunnerGrants, loadExamSnapshots, loadExams, loadImportExportJobs, loadKnowledgeAssets, loadLeadActivities, loadLeadSourceEvents, loadLeads, loadOcrJobs, loadOutboundEmailLogs, loadPlanTasks, loadPlanTemplates, loadProcurementSignals, loadProspectCandidateProcessingStates, loadProspectStrategySuggestions, loadProspectTouchpoints, loadQuoteHistory, loadReminders, loadSkillResources, loadTeamSystemSettings, loadTodos, loadTradeDocumentImportAnalyses, loadTradeDocumentRecognitionTemplates, loadTradeDocuments, loadUsers, loadWebsiteOpportunities, loadWecomCommandEndpoints, loadWecomCommandReceipts, loadWecomMemberBindings, loadWecomMessages } from "./loaders/crm.js";
import { loadProspectExecutionState } from "./loaders/execution.js";
import { loadProspectCampaignEvents, loadProspectCampaignVersions, loadProspectCampaigns, loadProspectRunState, loadProspectSchedules, loadProspectStrategies, loadProspectStrategyEvents, loadProspectSuperSearchState } from "./loaders/prospect.js";
import { loadAiModelConfigs, loadLeadSourceConfigs, loadLogs, loadMarketTradeObservations, loadOrderEvents, loadOrderFiles, loadOrderItems, loadOrders, loadProducts, loadProviderCatalog, loadProviderConnections, loadProviderRequestLogs, loadProviderResponseCache, loadShipments } from "./loaders/trade.js";
import { persistAll } from "./persist-all.js";
import { ensureSchema } from "./schema/ensure.js";
import { appendProspectRunFeedRows, persistProspectCandidateProcessingStates, persistWebsiteOpportunityRows, readProspectRunFeedMysql, replaceRows } from "./sync/prospect.js";
import { migrateLegacyLeadSourceConfigs, mysqlDate } from "./sync/provider.js";
import { validateProspectCampaignPersistence, validateProspectRunPersistence } from "./validate/campaign.js";
import { loadMarketOpportunityBatches, loadMarketOpportunityCalculationEvents, loadMarketOpportunitySnapshots, validateFormalCampaignNamespace, validateMarketOpportunityPersistence } from "./validate/opportunity.js";
import mysql from "mysql2/promise";
import { createHash, randomUUID } from "node:crypto";
import {
  isProspectRunBridgeJob,
  recoverInterruptedAgentJobs
} from "../agent-jobs.js";
import {
  decryptAgentJobPayload,
  encryptAgentJobPayload,
  validateAgentJobSecurity
} from "../agent-job-security.js";
import { hashPassword } from "../auth.js";
import { assertDatabaseProfile } from "../database-profile.js";
import { assertBinlogDisabled } from "../mysql-binlog-guard.js";
import { reportDatabaseClockSkew } from "../db-clock.js";
import {
  ensureOrganizationIdentityTeamCache,
  ensureOrganizationIdentitySchema,
  loadOrganizationIdentityState,
  resolveOrganizationStrongIdentityMysql
} from "../organization-strong-identity-mysql.js";
import {
  ensureOrganizationIdentityConflictReviewSchema,
  ensureOrganizationIdentityConflictReviewTeamCache,
  loadOrganizationIdentityConflictReviewState,
  reviewOrganizationIdentityConflictMysql
} from "../organization-identity-conflict-review-mysql.js";
import {
  ensureOrganizationRelationSchema,
  ensureOrganizationRelationTeamCache,
  loadOrganizationRelationState,
  recordOrganizationAliasMysql,
  recordOrganizationRelationMysql
} from "../organization-relations-mysql.js";
import {
  ensureProspectCoverageSchema,
  ensureProspectCoverageTeamCache,
  convertProspectToCustomerMysql,
  convertProspectToLeadMysql,
  loadProspectCoverageState,
  recordProspectCoverageMysql,
  setTenantProspectDispositionMysql
} from "../prospect-coverage-memory-mysql.js";
import {
  applyProspectQualificationCommandMysql,
  ensureProspectQualificationSchema,
  ensureProspectQualificationTeamCache,
  loadProspectQualificationState
} from "../prospect-qualification-mysql.js";
import { ensureIntegrationSchema } from "../integrations/integration-mysql-schema.js";
import { ensureExchangeSchema, MysqlExchangeRepository, setExchangeRepository } from "../exchange/exchange-repository.js";
import { ensureDouyinSchema, MysqlDouyinRepository, setDouyinRepository } from "../douyin/douyin-repository.js";
import { ensureKbTrainingSchema, MysqlKbTrainingRepository, setKbTrainingRepository } from "../kb-training/kb-training-repository.js";
import { ensureOutreachJourneySchema, MysqlBackgroundResearchRepository, setBackgroundResearchRepository } from "../outreach-journey.js";
import { ensureAppSettingsSchema, setAppSettingsPool } from "../app-settings.js";
import { ensureAiEngineSchema, MysqlAiEngineJobRepository, setAiEngineJobRepository } from "../ai-engine-jobs.js";
import { ensureLeadSyncSchema, MysqlLeadSyncRepository, setLeadSyncRepository } from "../lead-sync.js";
import { ensureLeadTouchSchema, MysqlLeadTouchRepository, setLeadTouchRepository } from "../lead-touch.js";
import { ensureLeadReplySchema, MysqlLeadReplyRepository, setLeadReplyRepository } from "../lead-reply.js";
import { createMysqlSenderMailboxRepository, ensureSenderMailboxSchema, setSenderMailboxRepository } from "../sender-mailbox.js";
import { createMysqlSupplierRepository, ensureSupplierSchema, setSupplierRepository } from "../supplier-repository.js";
import { ensurePoolRecordSchema, MysqlPoolRecordRepository, setPoolRecordRepository } from "../customer-pool/repository.js";
import { createMysqlPackagingPlanRepository, ensurePackagingPlanSchema, setPackagingPlanRepository } from "../packaging-plan-repository.js";
import { MailCenterSyncService, createMysqlMailCenterRepository, ensureMailCenterSchema, setMailCenterRepository, setMailCenterSyncService } from "../mail-center.js";
import { MysqlFileRepository, ensureFileStorageSchema, setFileRepository } from "../file-storage.js";
import { createMysqlResourceHubRepository, ensureResourceHubSchema, setResourceHubRepository } from "../resource-hub.js";
import {
  createMysqlKnowledgeGovernanceRepository,
  ensureKnowledgeGovernanceSchema,
  setKnowledgeGovernanceRepository
} from "../knowledge-governance.js";
import { ensureIamFoundationSchema } from "../iam/iam-foundation.js";
import { loadIamCapabilitySnapshot } from "../iam/iam-capabilities.js";
import { createIamManagementService } from "../iam/iam-management-service.js";
import { createMysqlApprovalService, ensureApprovalIndexes, ensureApprovalSchema } from "../iam/approval-service.js";
import { createPlatformOperationsService } from "../iam/platform-operations-service.js";
import { createPlatformMfaService } from "../iam/platform-mfa.js";
import { ensureIamBusinessTenantProjection } from "../iam/iam-business-tenant-migration.js";
import { MysqlIntegrationControlRepository } from "../integrations/integration-control-repository.js";
import { MysqlLocalRunnerRepository } from "../integrations/local-runner-repository.js";
import { LocalRunnerService } from "../integrations/local-runner-service.js";
import { setLocalRunnerService } from "../integrations/integration-runtime.js";
import { setIntegrationRepository } from "../integrations/integration-runtime.js";
import {
  projectProspectLiveEvents,
  type ProspectRunFeedReadInput,
  type ProspectRunFeedReadResult
} from "../prospect-live-events.js";
import {
  ensureProspectVerificationReport
} from "../prospect-verification.js";
import { CustomerOwnershipError } from "../customer-public-pool.js";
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
} from "../credential-security.js";
import { agentJobIdempotencyAliases, agentJobs, aiModelConfigs, caseStudies, commissionCalculations, commissionExports, commissionItems, commissionProducts, commissionRules, competitors, customerActivities, customerIntelligenceSuggestions, customers, dailyReportComments, dailyReports, dealEvents, deals, documentLetterheads, documentStamps, examAssignments, examAttempts, examQuestionLinks, examQuestions, examRunnerGrants, examSnapshots, exams, importExportJobs, internalMessages, knowledgeAssets, leadActivities, leadSourceConfigs, leadSourceEvents, leads, marketOpportunityBatches, marketOpportunityCalculationEvents, marketOpportunitySnapshots, marketTradeObservations, memos, monthlySalesRecords, ocrJobs, planTasks, planTemplates, problems, prospectCampaignEvents, prospectCampaigns, prospectCampaignVersions, prospectRunQueueChildBindings, prospectRunQueueParentBindings, prospectTouchpoints, providerCatalog as defaultProviderCatalog, providerConnections, providerRequestLogs, providerResponseCache, reminders, salesRecordAudits, skillResources, todos, tradeDocuments, users, wecomCommandEndpoints, wecomCommandReceipts, wecomMemberBindings, wecomMessages, websiteOpportunities, whatsappBindings, whatsappMessages } from "../data.js";
import { companyProfiles } from "../data.js";
import type { CrmStore, PersistedStoreMutation } from "../store.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../types.js";

export async function createMysqlStore(
  options: { processRole?: MysqlStoreProcessRole } = {}
): Promise<CrmStore> {
  validateAgentJobSecurity();
  validateProviderCredentialSecurity();
  const configuredUrl = process.env.DATABASE_URL || process.env.MYSQL_URL;
  if (process.env.NODE_ENV === "production" && !configuredUrl) {
    throw new Error("生产环境必须配置 DATABASE_URL 或 MYSQL_URL");
  }
  const databaseUrl = configuredUrl || defaultUrl;
  const profile = assertDatabaseProfile(process.env, databaseUrl);
  const processRole = options.processRole || "api";
  const pool = mysql.createPool({ uri: databaseUrl, connectionLimit: 4, namedPlaceholders: true });
  console.log(`GoodJob CRM database profile: ${profile.profile} (${profile.database})`);
  // 本项目要求 MySQL 关闭 binlog：生产环境发现开启直接拒绝启动，其他环境只警告
  try {
    await assertBinlogDisabled(pool);
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  const prospectExecutionLockName = `goodjob_prospect_exec_${createHash(
    "sha256"
  ).update(databaseUrl).digest("hex").slice(0, 24)}`;
  const prospectCandidateLockName = `goodjob_prospect_candidate_${createHash(
    "sha256"
  ).update(databaseUrl).digest("hex").slice(0, 24)}`;
  const configuredProspectExecutionLockTimeoutMs = Number(
    process.env.PROSPECT_EXECUTION_DB_LOCK_TIMEOUT_MS || 5_000
  );
  const prospectExecutionLockTimeoutSeconds = Math.max(
    1,
    Math.ceil((
      Number.isFinite(configuredProspectExecutionLockTimeoutMs)
      && configuredProspectExecutionLockTimeoutMs > 0
        ? configuredProspectExecutionLockTimeoutMs
        : 5_000
    ) / 1_000)
  );
  const configuredProspectCandidateLockTimeoutMs = Number(
    process.env.PROSPECT_CANDIDATE_DB_LOCK_TIMEOUT_MS || 5_000
  );
  const prospectCandidateLockTimeoutSeconds = Math.max(
    1,
    Math.ceil((
      Number.isFinite(configuredProspectCandidateLockTimeoutMs)
      && configuredProspectCandidateLockTimeoutMs > 0
        ? configuredProspectCandidateLockTimeoutMs
        : 5_000
    ) / 1_000)
  );
  const releaseProductionInstanceLock =
    process.env.NODE_ENV === "production"
      ? await acquireProductionInstanceLock(pool, processRole)
      : null;
  await ensureSchema(pool);
  await ensureIamFoundationSchema(pool);
  await ensureApprovalSchema(pool);
  await ensureApprovalIndexes(pool);
  await ensureIamBusinessTenantProjection(pool);
  await ensureOrganizationIdentitySchema(pool);
  await ensureOrganizationIdentityConflictReviewSchema(pool);
  await ensureOrganizationRelationSchema(pool);
  await ensureProspectCoverageSchema(pool);
  await ensureProspectQualificationSchema(pool);
  await ensureIntegrationSchema(pool);
  await ensureExchangeSchema(pool);
  await ensureDouyinSchema(pool);
  await ensureKbTrainingSchema(pool);
  await ensureOutreachJourneySchema(pool);
  await ensureSenderMailboxSchema(pool);
  await ensureSupplierSchema(pool);
  await ensurePoolRecordSchema(pool);
  await ensurePackagingPlanSchema(pool);
  await ensureMailCenterSchema(pool);
  await ensureFileStorageSchema(pool);
  await ensureResourceHubSchema(pool);
  await ensureKnowledgeGovernanceSchema(pool);
  await ensureAppSettingsSchema(pool);
  await ensureAiEngineSchema(pool);
  await ensureLeadSyncSchema(pool);
  await ensureLeadTouchSchema(pool);
  await ensureLeadReplySchema(pool);
  await ensureInitialAdmin(pool);
  setAppSettingsPool(pool);
  setAiEngineJobRepository(new MysqlAiEngineJobRepository(pool));
  setLeadSyncRepository(new MysqlLeadSyncRepository(pool));
  setLeadTouchRepository(new MysqlLeadTouchRepository(pool));
  setLeadReplyRepository(new MysqlLeadReplyRepository(pool));
  // 时钟体检：容器 UTC + 数据库 CST 的错位曾让配对码一生出来就过期，启动时先量一次
  void reportDatabaseClockSkew(pool);
  // 集成模块（本地 Runner / 连接器 / 审批）的时间列全部由 JS Date 写入，比较用 UTC_TIMESTAMP()。
  // 这里单独给一个 timezone:"Z" 的连接池：无论后端跑在 UTC 容器还是 CST 开发机，
  // 写入与读取都按 UTC 解析，配对码 / 任务租约 / 审批有效期不会再出现 8 小时错位。
  const integrationPool = mysql.createPool({ uri: databaseUrl, connectionLimit: 2, timezone: "Z" });
  setIntegrationRepository(new MysqlIntegrationControlRepository(integrationPool));
  setExchangeRepository(new MysqlExchangeRepository(pool));
  setDouyinRepository(new MysqlDouyinRepository(pool));
  setKbTrainingRepository(new MysqlKbTrainingRepository(pool));
  setBackgroundResearchRepository(new MysqlBackgroundResearchRepository(pool));
  setSenderMailboxRepository(createMysqlSenderMailboxRepository(pool));
  setSupplierRepository(createMysqlSupplierRepository(pool));
  setPoolRecordRepository(new MysqlPoolRecordRepository(pool));
  setPackagingPlanRepository(createMysqlPackagingPlanRepository(pool));
  setMailCenterRepository(createMysqlMailCenterRepository(pool));
  setFileRepository(new MysqlFileRepository(pool));
  setMailCenterSyncService(new MailCenterSyncService(pool, {
    tickMs: Number(process.env.MAIL_CENTER_SYNC_TICK_MS || 60_000),
    lookbackDays: Number(process.env.MAIL_CENTER_LOOKBACK_DAYS || 7),
    maxMessagesPerSync: Number(process.env.MAIL_CENTER_MAX_MESSAGES || 150)
  }));
  setResourceHubRepository(createMysqlResourceHubRepository(pool));
  setKnowledgeGovernanceRepository(createMysqlKnowledgeGovernanceRepository(pool));
  setLocalRunnerService(new LocalRunnerService(new MysqlLocalRunnerRepository(integrationPool)));

  let store!: CrmStore;
  const enqueuePersistence = createSerializedTaskQueue();
  const persist = () => enqueuePersistence(
    () => persistAll(pool, persistenceSnapshot(store))
  );
  const persistProspectSuperSearches = () => {
    const state = {
      prospectSuperSearchMissions: structuredClone(
        store.prospectSuperSearchMissions
      ),
      prospectSuperSearchRounds: structuredClone(
        store.prospectSuperSearchRounds
      ),
      prospectSuperSearchEvents: structuredClone(
        store.prospectSuperSearchEvents
      )
    };
    return enqueuePersistence(async () => {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await persistProspectSuperSearchState(connection, state);
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    });
  };
  const productPersistenceQueue = createSerializedTaskQueue();
  const persistProducts = () => productPersistenceQueue(async () => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await replaceRows(
        connection,
        "products",
        store.products,
        (item) => [
          item.id, item.nameZh, item.nameEn, item.model, item.category, item.unit,
          item.price, item.currency, item.hsCode, item.descriptionZh, item.descriptionEn,
          JSON.stringify(item.tags || []), item.imageUrl,
          // 规格与包装：空串 / undefined 一律落 NULL，避免 mysql2 因 undefined 抛绑定错误，
          // 也保住「没填」与「填 0」的语义差别（装柜计算靠 `!= null` 判断）。
          item.sku || "", item.material || "", item.color || "", item.sizeSpec || "",
          item.netWeight ?? null, item.packWeight ?? null,
          item.packLength ?? null, item.packWidth ?? null, item.packHeight ?? null,
          item.unitsPerCarton ?? null,
          item.ownerId, item.teamId, mysqlDate(item.updatedAt)
        ],
        "(id,name_zh,name_en,model,category,unit,price,currency,hs_code,description_zh,description_en,tags,image_url,sku,material,color,size_spec,net_weight,pack_weight,pack_length,pack_width,pack_height,units_per_carton,owner_id,team_id,updated_at)"
      );
      await connection.commit();
    } catch (err) {
      await connection.rollback().catch(() => undefined);
      throw err;
    } finally {
      connection.release();
    }
  });
  const shipmentPersistenceQueue = createSerializedTaskQueue();
  const persistShipments = () => shipmentPersistenceQueue(async () => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await replaceRows(
        connection,
        "shipments",
        store.shipments,
        (item) => [
          item.id, item.shipmentNo, item.dealId, item.dealTitle, item.customerName,
          item.destinationCountry || "", item.destinationPort || "", item.destinationAddress || "",
          item.courier, item.trackingCode, item.trackingImageUrl, item.status,
          item.statusSource, item.lastSyncedAt || "", item.syncError || "",
          JSON.stringify(item.trackingEvents || []), item.shippedAt, item.estimatedArrival, item.note,
          JSON.stringify(item.items || []), item.orderId || "", item.ownerId, item.teamId, mysqlDate(item.updatedAt)
        ],
        "(id,shipment_no,deal_id,deal_title,customer_name,destination_country,destination_port,destination_address,courier,tracking_code,tracking_image_url,status,status_source,last_synced_at,sync_error,tracking_events,shipped_at,estimated_arrival,note,items,order_id,owner_id,team_id,updated_at)"
      );
      await connection.commit();
    } catch (err) {
      await connection.rollback().catch(() => undefined);
      throw err;
    } finally {
      connection.release();
    }
  });
  const logPersistenceQueue = createSerializedTaskQueue();
  const persistLogs = () => logPersistenceQueue(async () => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await replaceRows(
        connection,
        "logs",
        store.logs,
        (item) => [
          item.id, item.level, item.category, item.action, item.message,
          item.actorId, item.actorName, JSON.stringify(item.meta || {}),
          item.createdAt, item.ownerId, item.teamId, mysqlDate(item.createdAt)
        ],
        "(id,level,category,action,message,actor_id,actor_name,meta,created_at,owner_id,team_id,updated_at)"
      );
      await connection.commit();
    } catch (err) {
      await connection.rollback().catch(() => undefined);
      throw err;
    } finally {
      connection.release();
    }
  });
  const persistMutation = <T>(
    mutation: () => PersistedStoreMutation<T>
  ) => enqueuePersistence(async () => {
    const applied = mutation();
    try {
      await persistAll(pool, persistenceSnapshot(store));
      return applied.value;
    } catch (error) {
      applied.rollback();
      throw error;
    }
  });
  const mutateCustomerOwnership = (
    input: CustomerOwnershipMutationInput
  ): Promise<CustomerOwnershipMutationResult> => enqueuePersistence(async () => {
    const connection = await pool.getConnection();
    let committed = false;
    try {
      await connection.beginTransaction();
      const [customerRows] = await connection.query(
        "SELECT * FROM customers WHERE id = ? FOR UPDATE",
        [input.customerId]
      );
      const customerRow = (customerRows as Array<Record<string, any>>)[0];
      if (!customerRow) {
        throw new CustomerOwnershipError(
          "CUSTOMER_NOT_FOUND",
          "客户不存在",
          404
        );
      }
      const customer = customerFromRow(customerRow);
      const currentVersion = customer.ownershipVersion || 0;
      if (typeof input.expectedVersion === "number"
        && input.expectedVersion !== currentVersion) {
        throw new CustomerOwnershipError(
          "CUSTOMER_POOL_VERSION_CONFLICT",
          "客户归属状态已变化，请刷新后重试",
          409
        );
      }

      const occurredAt = new Date(input.occurredAt).toISOString();
      const reason = input.action === "release"
        ? String(input.reason || "").trim()
        : "从团队公池领取";
      const formerOwnerId = input.action === "release"
        ? customer.ownerId
        : customer.previousOwnerId || "";
      const event: CustomerOwnershipEvent = {
        id: `coe_${randomUUID()}`,
        customerId: customer.id,
        teamId: customer.teamId,
        fromOwnerId: formerOwnerId,
        toOwnerId: input.action === "claim" ? input.actorId : "",
        action: input.action === "release" ? "released" : "claimed",
        reason,
        operatorId: input.actorId,
        createdAt: occurredAt
      };
      let cancelledTodoIds: string[] = [];

      if (input.action === "release") {
        if (customer.poolStatus === "public") {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_ALREADY_PUBLIC",
            "该客户已在团队公池中",
            409
          );
        }
        const canRelease = input.authorization
          ? input.authorization.canRelease
          : input.actorRole === "sales"
            ? customer.ownerId === input.actorId && customer.teamId === input.actorTeamId
            : (input.actorRole === "manager" || input.actorRole === "admin") && customer.teamId === input.actorTeamId;
        if (!canRelease) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_FORBIDDEN",
            "只能释放本人或本团队负责的客户",
            403
          );
        }
        if (!reason) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_FORBIDDEN",
            "请填写释放原因",
            400
          );
        }
        const [activeDealRows] = await connection.query(
          `SELECT COUNT(*) AS count
           FROM deals
           WHERE customer_id = ?
             AND archived_at IS NULL
             AND stage NOT IN ('成交', '丢单')`,
          [customer.id]
        );
        if (Number(
          (activeDealRows as Array<{ count: number }>)[0]?.count || 0
        ) > 0) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_ACTIVE_DEAL",
            "该客户仍有活跃商机，请先完成、关闭或移交商机后再释放",
            409
          );
        }
        const [todoRows] = await connection.query(
          `SELECT id
           FROM todos
           WHERE customer_id = ?
             AND done = FALSE
             AND cancelled_at IS NULL
           FOR UPDATE`,
          [customer.id]
        );
        cancelledTodoIds = (todoRows as Array<{ id: string }>)
          .map((row) => row.id);
        const [updateResult] = await connection.query(
          `UPDATE customers
           SET owner_id = '',
               pool_status = 'public',
               previous_owner_id = ?,
               released_by = ?,
               released_at = ?,
               release_reason = ?,
               claimed_at = NULL,
               ownership_version = ownership_version + 1
           WHERE id = ?
             AND pool_status <> 'public'
             AND ownership_version = ?`,
          [
            formerOwnerId,
            input.actorId,
            mysqlDate(occurredAt),
            reason,
            customer.id,
            currentVersion
          ]
        );
        if (Number((updateResult as mysql.ResultSetHeader).affectedRows) !== 1) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_VERSION_CONFLICT",
            "客户归属状态已变化，请刷新后重试",
            409
          );
        }
        if (cancelledTodoIds.length) {
          await connection.query(
            `UPDATE todos
             SET done = TRUE,
                 status = 'pending',
                 history_at = ?,
                 cancelled_at = ?,
                 cancellation_reason = ?
             WHERE customer_id = ?
               AND done = FALSE
               AND cancelled_at IS NULL`,
            [
              mysqlDate(occurredAt),
              mysqlDate(occurredAt),
              `客户已释放到团队公池：${reason}`,
              customer.id
            ]
          );
        }
      } else {
        if (customer.teamId !== input.actorTeamId
          || (input.authorization ? !input.authorization.canClaim : !["sales", "manager", "admin"].includes(input.actorRole))) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_FORBIDDEN",
            "不能领取其他团队的公池客户",
            403
          );
        }
        if (customer.poolStatus !== "public") {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_ALREADY_CLAIMED",
            "该客户已被其他同事领取",
            409
          );
        }
        const [updateResult] = await connection.query(
          `UPDATE customers
           SET owner_id = ?,
               pool_status = 'owned',
               claimed_at = ?,
               ownership_version = ownership_version + 1
           WHERE id = ?
             AND team_id = ?
             AND pool_status = 'public'
             AND ownership_version = ?`,
          [
            input.actorId,
            mysqlDate(occurredAt),
            customer.id,
            input.actorTeamId,
            currentVersion
          ]
        );
        if (Number((updateResult as mysql.ResultSetHeader).affectedRows) !== 1) {
          throw new CustomerOwnershipError(
            "CUSTOMER_POOL_ALREADY_CLAIMED",
            "该客户已被其他同事领取",
            409
          );
        }
      }

      await connection.query(
        `INSERT INTO customer_ownership_events
          (id, customer_id, team_id, from_owner_id, to_owner_id,
           event_type, reason, operator_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.id,
          event.customerId,
          event.teamId,
          event.fromOwnerId,
          event.toOwnerId,
          event.action,
          event.reason,
          event.operatorId,
          mysqlDate(event.createdAt)
        ]
      );
      const [updatedRows] = await connection.query(
        "SELECT * FROM customers WHERE id = ?",
        [customer.id]
      );
      const updatedCustomer = customerFromRow(
        (updatedRows as Array<Record<string, any>>)[0]
      );
      await connection.commit();
      committed = true;

      const customerIndex = store.customers.findIndex(
        (item) => item.id === updatedCustomer.id
      );
      if (customerIndex >= 0) store.customers[customerIndex] = updatedCustomer;
      else store.customers.unshift(updatedCustomer);
      store.customerOwnershipEvents.unshift(event);
      if (cancelledTodoIds.length) {
        const cancelledTodoIdSet = new Set(cancelledTodoIds);
        for (const todo of store.todos) {
          if (!cancelledTodoIdSet.has(todo.id)) continue;
          todo.done = true;
          todo.status = "pending";
          todo.historyAt = occurredAt;
          todo.cancelledAt = occurredAt;
          todo.cancellationReason = `客户已释放到团队公池：${reason}`;
        }
      }
      return {
        customer: structuredClone(updatedCustomer),
        event: structuredClone(event),
        cancelledTodoIds
      };
    } catch (error) {
      if (!committed) await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
  const persistProspectExecutionMutation = <T>(
    mutation: () => PersistedStoreMutation<T>
  ) => enqueuePersistence(async () => {
    const connection = await pool.getConnection();
    let lockAcquired = false;
    let transactionStarted = false;
    let applied: PersistedStoreMutation<T> | undefined;
    try {
      const [lockRows] = await connection.query(
        "SELECT GET_LOCK(?, ?) AS acquired",
        [
          prospectExecutionLockName,
          prospectExecutionLockTimeoutSeconds
        ]
      );
      lockAcquired = Number(
        (lockRows as Array<{ acquired: number | null }>)[0]?.acquired
        || 0
      ) === 1;
      if (!lockAcquired) {
        throw new Error("搜索执行数据库事务锁获取超时");
      }
      await connection.beginTransaction();
      transactionStarted = true;
      replaceProspectExecutionCache(store, {
        runState: await loadProspectRunState(connection),
        jobs: await loadAgentJobs(connection),
        jobAliases: await loadAgentJobIdempotencyAliases(connection),
        executionState: await loadProspectExecutionState(connection)
      });
      applied = mutation();
      await persistProspectExecutionState(connection, store);
      await connection.commit();
      transactionStarted = false;
      return applied.value;
    } catch (error) {
      if (transactionStarted) await connection.rollback();
      applied?.rollback();
      throw error;
    } finally {
      if (lockAcquired) {
        try {
          await connection.query(
            "SELECT RELEASE_LOCK(?) AS released",
            [prospectExecutionLockName]
          );
        } catch {
          // Releasing the connection also releases its advisory lock.
        }
      }
      connection.release();
    }
  });
  const persistProspectCampaignMutation = <T>(
    mutation: () => PersistedStoreMutation<T>
  ) => enqueuePersistence(async () => {
    const connection = await pool.getConnection();
    let lockAcquired = false;
    let transactionStarted = false;
    let applied: PersistedStoreMutation<T> | undefined;
    try {
      const [lockRows] = await connection.query(
        "SELECT GET_LOCK(?, ?) AS acquired",
        [
          prospectExecutionLockName,
          prospectExecutionLockTimeoutSeconds
        ]
      );
      lockAcquired = Number(
        (lockRows as Array<{ acquired: number | null }>)[0]?.acquired
        || 0
      ) === 1;
      if (!lockAcquired) {
        throw new Error("获客项目数据库事务锁获取超时");
      }
      await connection.beginTransaction();
      transactionStarted = true;
      replaceProspectCampaignCache(
        store,
        await loadProspectCampaignState(connection)
      );
      replaceProspectExecutionCache(store, {
        runState: await loadProspectRunState(connection),
        jobs: await loadAgentJobs(connection),
        jobAliases: await loadAgentJobIdempotencyAliases(connection),
        executionState: await loadProspectExecutionState(connection)
      });
      applied = mutation();
      await persistProspectCampaignState(connection, store);
      await persistProspectExecutionState(connection, store);
      await connection.commit();
      transactionStarted = false;
      return applied.value;
    } catch (error) {
      if (transactionStarted) await connection.rollback();
      applied?.rollback();
      throw error;
    } finally {
      if (lockAcquired) {
        try {
          await connection.query(
            "SELECT RELEASE_LOCK(?) AS released",
            [prospectExecutionLockName]
          );
        } catch {
          // Releasing the connection also releases its advisory lock.
        }
      }
      connection.release();
    }
  });
  const persistProspectCandidateMutation = <T>(
    mutation: () => PersistedStoreMutation<T>
  ) => enqueuePersistence(async () => {
    const connection = await pool.getConnection();
    let lockAcquired = false;
    let transactionStarted = false;
    let applied: PersistedStoreMutation<T> | undefined;
    try {
      const [lockRows] = await connection.query(
        "SELECT GET_LOCK(?, ?) AS acquired",
        [
          prospectCandidateLockName,
          prospectCandidateLockTimeoutSeconds
        ]
      );
      lockAcquired = Number(
        (lockRows as Array<{ acquired: number | null }>)[0]?.acquired
        || 0
      ) === 1;
      if (!lockAcquired) {
        throw new Error("候选客户数据库事务锁获取超时");
      }
      await connection.beginTransaction();
      transactionStarted = true;
      const authoritative = await loadWebsiteOpportunities(connection);
      const authoritativeProcessing =
        await loadProspectCandidateProcessingStates(connection);
      store.websiteOpportunities.splice(
        0,
        store.websiteOpportunities.length,
        ...authoritative
      );
      const processingStates =
        store.prospectCandidateProcessingStates ||= [];
      processingStates.splice(
        0,
        processingStates.length,
        ...authoritativeProcessing
      );
      applied = mutation();
      await persistWebsiteOpportunityRows(
        connection,
        store.websiteOpportunities
      );
      await persistProspectCandidateProcessingStates(
        connection,
        processingStates
      );
      await appendProspectRunFeedRows(connection, store);
      await connection.commit();
      transactionStarted = false;
      return applied.value;
    } catch (error) {
      if (transactionStarted) await connection.rollback();
      applied?.rollback();
      throw error;
    } finally {
      if (lockAcquired) {
        try {
          await connection.query(
            "SELECT RELEASE_LOCK(?) AS released",
            [prospectCandidateLockName]
          );
        } catch {
          // Releasing the connection also releases its advisory lock.
        }
      }
      connection.release();
    }
  });
  const persistProspectCandidates = (
    candidateIds: string[]
  ) => {
    const ids = new Set(candidateIds);
    const desired = structuredClone(
      store.websiteOpportunities.filter((item) => ids.has(item.id))
    );
    return enqueuePersistence(async () => {
      const connection = await pool.getConnection();
      let lockAcquired = false;
      let transactionStarted = false;
      try {
        const [lockRows] = await connection.query(
          "SELECT GET_LOCK(?, ?) AS acquired",
          [
            prospectCandidateLockName,
            prospectCandidateLockTimeoutSeconds
          ]
        );
        lockAcquired = Number(
          (lockRows as Array<{ acquired: number | null }>)[0]?.acquired
          || 0
        ) === 1;
        if (!lockAcquired) {
          throw new Error("候选客户数据库事务锁获取超时");
        }
        await connection.beginTransaction();
        transactionStarted = true;
        const authoritative = await loadWebsiteOpportunities(connection);
        for (const candidate of desired) {
          const index = authoritative.findIndex(
            (item) => item.id === candidate.id
          );
          if (index >= 0) authoritative[index] = candidate;
          else authoritative.unshift(candidate);
        }
        await persistWebsiteOpportunityRows(connection, authoritative);
        await connection.commit();
        transactionStarted = false;
        store.websiteOpportunities.splice(
          0,
          store.websiteOpportunities.length,
          ...authoritative
        );
      } catch (error) {
        if (transactionStarted) await connection.rollback();
        const authoritative = await loadWebsiteOpportunities(connection);
        store.websiteOpportunities.splice(
          0,
          store.websiteOpportunities.length,
          ...authoritative
        );
        throw error;
      } finally {
        if (lockAcquired) {
          try {
            await connection.query(
              "SELECT RELEASE_LOCK(?) AS released",
              [prospectCandidateLockName]
            );
          } catch {
            // Releasing the connection also releases its advisory lock.
          }
        }
        connection.release();
      }
    });
  };
  const reloadProspectCandidates = () => enqueuePersistence(async () => {
    const [candidates, processingStates] = await Promise.all([
      loadWebsiteOpportunities(pool),
      loadProspectCandidateProcessingStates(pool)
    ]);
    store.websiteOpportunities.splice(
      0,
      store.websiteOpportunities.length,
      ...candidates
    );
    const currentProcessingStates =
      store.prospectCandidateProcessingStates ||= [];
    currentProcessingStates.splice(
      0,
      currentProcessingStates.length,
      ...processingStates
    );
  });
  let reloadProspectRuns!: () => Promise<void>;
  // 「刚读过就别再读」：给进度轮询这类读接口用，写路径/调度路径不传窗口，仍然每次读
  const readBarrier = createReloadGuard(() => reloadProspectRuns());
  const readProspectRunFeed = (input: ProspectRunFeedReadInput) =>
    readProspectRunFeedMysql(pool, input);
  let closed = false;
  const close = () => enqueuePersistence(async () => {
    if (closed) return;
    closed = true;
    setIntegrationRepository(null);
    setExchangeRepository(null);
    setDouyinRepository(null);
    setKbTrainingRepository(null);
    setBackgroundResearchRepository(null);
    setSenderMailboxRepository(null);
    setSupplierRepository(null);
    setPoolRecordRepository(null);
    setPackagingPlanRepository(null);
    setMailCenterRepository(null);
    setMailCenterSyncService(null);
    setFileRepository(null);
    setResourceHubRepository(null);
    setKnowledgeGovernanceRepository(null);
    setAiEngineJobRepository(null);
    setLeadSyncRepository(null);
    setLeadTouchRepository(null);
    setLeadReplyRepository(null);
    setAppSettingsPool(null);
    await releaseProductionInstanceLock?.();
    await pool.end();
    await integrationPool.end().catch(() => undefined);
  });
  const loadedProspectRunState = await loadProspectRunState(pool);
  const loadedProspectSuperSearchState = await loadProspectSuperSearchState(pool);
  const loadedProspectExecutionState = await loadProspectExecutionState(pool);
  const loadedOrganizationIdentityState =
    await loadOrganizationIdentityState(
      pool,
      loadedProspectExecutionState.sourceRawRecords
    );
  const loadedOrganizationIdentityConflictReviewState =
    await loadOrganizationIdentityConflictReviewState(pool);
  const loadedOrganizationRelationState =
    await loadOrganizationRelationState(pool);
  const loadedProspectCoverageState =
    await loadProspectCoverageState(pool);
  const loadedProspectQualificationState =
    await loadProspectQualificationState(pool);
  const resolveOrganizationStrongIdentity = (input: Parameters<
    typeof resolveOrganizationStrongIdentityMysql
  >[2]) => resolveOrganizationStrongIdentityMysql(pool, store, input);
  const reloadOrganizationIdentityTeam = (teamId: string) =>
    enqueuePersistence(async () => {
      await ensureOrganizationIdentityTeamCache(pool, store, teamId);
    });
  const reviewOrganizationIdentityConflict = (input: Parameters<
    typeof reviewOrganizationIdentityConflictMysql
  >[2]) => enqueuePersistence(async () => {
    await ensureOrganizationIdentityTeamCache(
      pool,
      store,
      input.user.teamId
    );
    await ensureOrganizationIdentityConflictReviewTeamCache(
      pool,
      store,
      input.user.teamId
    );
    return reviewOrganizationIdentityConflictMysql(pool, store, input);
  });
  const reloadOrganizationIdentityConflictReviewTeam = (teamId: string) =>
    enqueuePersistence(async () => {
      await ensureOrganizationIdentityConflictReviewTeamCache(
        pool,
        store,
        teamId
      );
    });
  const recordOrganizationAlias = (input: Parameters<
    typeof recordOrganizationAliasMysql
  >[2]) => enqueuePersistence(async () => {
    await ensureOrganizationIdentityTeamCache(pool, store, input.user.teamId);
    await ensureOrganizationIdentityConflictReviewTeamCache(
      pool,
      store,
      input.user.teamId
    );
    await ensureOrganizationRelationTeamCache(
      pool,
      store,
      input.user.teamId
    );
    return recordOrganizationAliasMysql(pool, store, input);
  });
  const recordOrganizationRelation = (input: Parameters<
    typeof recordOrganizationRelationMysql
  >[2]) => enqueuePersistence(async () => {
    await ensureOrganizationIdentityTeamCache(pool, store, input.user.teamId);
    await ensureOrganizationIdentityConflictReviewTeamCache(
      pool,
      store,
      input.user.teamId
    );
    await ensureOrganizationRelationTeamCache(
      pool,
      store,
      input.user.teamId
    );
    return recordOrganizationRelationMysql(pool, store, input);
  });
  const reloadOrganizationRelationsTeam = (teamId: string) =>
    enqueuePersistence(async () => {
      await ensureOrganizationRelationTeamCache(pool, store, teamId);
    });
  const recordProspectCoverage = (input: Parameters<
    typeof recordProspectCoverageMysql
  >[2]) => recordProspectCoverageMysql(pool, store, input);
  const setTenantProspectDisposition = (input: Parameters<
    typeof setTenantProspectDispositionMysql
  >[2]) => setTenantProspectDispositionMysql(pool, store, input);
  const convertProspectToLead = (input: Parameters<
    typeof convertProspectToLeadMysql
  >[2]) => enqueuePersistence(
    () => convertProspectToLeadMysql(pool, store, input)
  );
  const convertProspectToCustomer = (input: Parameters<
    typeof convertProspectToCustomerMysql
  >[2]) => enqueuePersistence(
    () => convertProspectToCustomerMysql(pool, store, input)
  );
  const reloadProspectCoverageTeam = (teamId: string) =>
    enqueuePersistence(async () => {
      await ensureProspectCoverageTeamCache(pool, store, teamId);
    });
  const applyProspectQualification = (input: Parameters<
    typeof applyProspectQualificationCommandMysql
  >[2]) => applyProspectQualificationCommandMysql(pool, store, input);
  const reloadProspectQualificationTeam = (teamId: string) =>
    enqueuePersistence(async () => {
      await ensureProspectQualificationTeamCache(pool, store, teamId);
    });
  reloadProspectRuns = () => enqueuePersistence(async () => {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const loaded = await loadProspectRunState(connection);
      const loadedJobs = await loadAgentJobs(connection);
      const loadedJobAliases = await loadAgentJobIdempotencyAliases(connection);
      const loadedExecution = await loadProspectExecutionState(connection);
      const loadedAiModelConfigs = await loadAiModelConfigs(connection);
      const loadedProviderCatalog = await loadProviderCatalog(connection);
      const loadedProviderConnections =
        await loadProviderConnections(connection);
      // 校验只读，用浅拷贝视图代替整库深拷贝（见 validationView 注释）
      const candidate = validationView(store);
      candidate.prospectSearchRuns = loaded.runs;
      candidate.prospectRunShards = loaded.shards;
      candidate.prospectRunEvents = loaded.events;
      candidate.agentJobs = loadedJobs;
      candidate.agentJobIdempotencyAliases = loadedJobAliases;
      candidate.prospectRunQueueParentBindings = loaded.parentBindings;
      candidate.prospectRunQueueChildBindings = loaded.childBindings;
      candidate.prospectExecutionKernelStates =
        loadedExecution.kernelStates;
      candidate.prospectExecutionCheckpoints =
        loadedExecution.checkpoints;
      candidate.prospectStrategySourcePositions =
        loadedExecution.sourcePositions;
      candidate.prospectExecutionLeases = loadedExecution.leases;
      candidate.prospectExecutionAttempts = loadedExecution.attempts;
      candidate.prospectProviderRequestLedgers =
        loadedExecution.providerRequestLedgers;
      candidate.prospectProviderRequestDispatches =
        loadedExecution.providerRequestDispatches;
      candidate.prospectProviderRequestAttemptBindings =
        loadedExecution.providerRequestAttemptBindings;
      candidate.prospectProviderRequestEvents =
        loadedExecution.providerRequestEvents;
      candidate.prospectProviderRequestAccountingEvidence =
        loadedExecution.providerRequestAccountingEvidence;
      candidate.prospectSourceRawBatches =
        loadedExecution.sourceRawBatches;
      candidate.prospectSourceRawRecords =
        loadedExecution.sourceRawRecords;
      candidate.prospectSourceRawHits = loadedExecution.sourceRawHits;
      candidate.prospectExecutionPages = loadedExecution.pages;
      candidate.prospectExecutionEvents = loadedExecution.events;
      candidate.prospectExecutionThrottleBuckets =
        loadedExecution.throttleBuckets;
      validateProspectRunPersistence(candidate);
      await connection.commit();
      store.prospectSearchRuns.splice(
        0,
        store.prospectSearchRuns.length,
        ...loaded.runs
      );
      store.prospectRunShards.splice(
        0,
        store.prospectRunShards.length,
        ...loaded.shards
      );
      store.prospectRunEvents.splice(
        0,
        store.prospectRunEvents.length,
        ...loaded.events
      );
      store.agentJobs.splice(0, store.agentJobs.length, ...loadedJobs);
      store.agentJobIdempotencyAliases.splice(
        0,
        store.agentJobIdempotencyAliases.length,
        ...loadedJobAliases
      );
      store.prospectRunQueueParentBindings.splice(
        0,
        store.prospectRunQueueParentBindings.length,
        ...loaded.parentBindings
      );
      store.prospectRunQueueChildBindings.splice(
        0,
        store.prospectRunQueueChildBindings.length,
        ...loaded.childBindings
      );
      store.prospectExecutionKernelStates.splice(
        0,
        store.prospectExecutionKernelStates.length,
        ...loadedExecution.kernelStates
      );
      store.prospectExecutionCheckpoints.splice(
        0,
        store.prospectExecutionCheckpoints.length,
        ...loadedExecution.checkpoints
      );
      store.prospectStrategySourcePositions.splice(
        0,
        store.prospectStrategySourcePositions.length,
        ...loadedExecution.sourcePositions
      );
      store.prospectExecutionLeases.splice(
        0,
        store.prospectExecutionLeases.length,
        ...loadedExecution.leases
      );
      store.prospectExecutionAttempts.splice(
        0,
        store.prospectExecutionAttempts.length,
        ...loadedExecution.attempts
      );
      store.prospectProviderRequestLedgers.splice(
        0,
        store.prospectProviderRequestLedgers.length,
        ...loadedExecution.providerRequestLedgers
      );
      store.prospectProviderRequestDispatches.splice(
        0,
        store.prospectProviderRequestDispatches.length,
        ...loadedExecution.providerRequestDispatches
      );
      store.prospectProviderRequestAttemptBindings.splice(
        0,
        store.prospectProviderRequestAttemptBindings.length,
        ...loadedExecution.providerRequestAttemptBindings
      );
      store.prospectProviderRequestEvents.splice(
        0,
        store.prospectProviderRequestEvents.length,
        ...loadedExecution.providerRequestEvents
      );
      store.prospectProviderRequestAccountingEvidence.splice(
        0,
        store.prospectProviderRequestAccountingEvidence.length,
        ...loadedExecution.providerRequestAccountingEvidence
      );
      store.prospectSourceRawBatches.splice(
        0,
        store.prospectSourceRawBatches.length,
        ...loadedExecution.sourceRawBatches
      );
      store.prospectSourceRawRecords.splice(
        0,
        store.prospectSourceRawRecords.length,
        ...loadedExecution.sourceRawRecords
      );
      store.prospectSourceRawHits.splice(
        0,
        store.prospectSourceRawHits.length,
        ...loadedExecution.sourceRawHits
      );
      store.prospectExecutionPages.splice(
        0,
        store.prospectExecutionPages.length,
        ...loadedExecution.pages
      );
      store.prospectExecutionEvents.splice(
        0,
        store.prospectExecutionEvents.length,
        ...loadedExecution.events
      );
      store.prospectExecutionThrottleBuckets.splice(
        0,
        store.prospectExecutionThrottleBuckets.length,
        ...loadedExecution.throttleBuckets
      );
      store.aiModelConfigs.splice(
        0,
        store.aiModelConfigs.length,
        ...loadedAiModelConfigs
      );
      store.providerCatalog.splice(
        0,
        store.providerCatalog.length,
        ...loadedProviderCatalog
      );
      store.providerConnections.splice(
        0,
        store.providerConnections.length,
        ...loadedProviderConnections
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  });
  store = {
    mode: "mysql",
    getIamCapabilitySnapshot: (actor) => loadIamCapabilitySnapshot(pool, actor),
    validateIamSession: async (actor) => {
      if (actor.iamSource === "platform" || (!actor.iamSource && actor.role === "super_admin")) {
        const [operatorRows] = await pool.query(`SELECT id FROM platform_operators WHERE user_id = ? AND status = 'active' LIMIT 1`, [actor.id]);
        return { valid: (operatorRows as unknown[]).length > 0, message: "平台运维身份已停用" };
      }
      const [membershipRows] = await pool.query(
        `SELECT tm.id FROM tenant_memberships tm
         JOIN tenants t ON t.id = tm.tenant_id AND t.status IN ('trial','active')
         WHERE tm.user_id = ? AND tm.tenant_id = ? AND tm.status = 'active' LIMIT 1`,
        [actor.id, actor.teamId]
      );
      return { valid: (membershipRows as unknown[]).length > 0, message: "公司已暂停或成员身份已失效" };
    },
    resolveIamDataScope: async (actor, permissionCode) => {
      const [scopeRows] = await pool.query(
        `SELECT rpb.scope_mode,
          COALESCE(mra.scope_anchor_org_unit_id, tm.primary_org_unit_id) AS anchor_org_unit_id
         FROM tenant_memberships tm
         JOIN member_role_assignments mra
           ON mra.tenant_id = tm.tenant_id AND mra.membership_id = tm.id
           AND mra.status = 'active'
           AND (mra.valid_from IS NULL OR mra.valid_from <= NOW(3))
           AND (mra.valid_until IS NULL OR mra.valid_until > NOW(3))
         JOIN roles r ON r.tenant_id = mra.tenant_id AND r.id = mra.role_id AND r.status = 'active'
         JOIN role_permission_bindings rpb
           ON rpb.tenant_id = r.tenant_id AND rpb.role_id = r.id AND rpb.permission_code = ?
         WHERE tm.tenant_id = ? AND tm.user_id = ? AND tm.status = 'active'
         UNION ALL
         SELECT mpg.scope_mode, tm.primary_org_unit_id AS anchor_org_unit_id
         FROM tenant_memberships tm
         JOIN member_permission_grants mpg
           ON mpg.tenant_id = tm.tenant_id AND mpg.membership_id = tm.id
           AND mpg.permission_code = ? AND mpg.status = 'active' AND mpg.valid_until > NOW(3)
         WHERE tm.tenant_id = ? AND tm.user_id = ? AND tm.status = 'active'`,
        [permissionCode, actor.teamId, actor.id, permissionCode, actor.teamId, actor.id]
      );
      const scopes = scopeRows as Array<{ scope_mode: string; anchor_org_unit_id: string | null }>;
      if (scopes.some((scope) => scope.scope_mode === "tenant")) return { tenantWide: true, ownerIds: [] };
      const ownerIds = new Set<string>(scopes.some((scope) => scope.scope_mode === "self") ? [actor.id] : []);
      const exactAnchors = [...new Set(scopes.filter((scope) => scope.scope_mode === "org_unit" && scope.anchor_org_unit_id).map((scope) => String(scope.anchor_org_unit_id)))];
      const subtreeAnchors = [...new Set(scopes.filter((scope) => scope.scope_mode === "org_subtree" && scope.anchor_org_unit_id).map((scope) => String(scope.anchor_org_unit_id)))];
      if (exactAnchors.length || subtreeAnchors.length) {
        const [memberRows] = await pool.query(
          `SELECT DISTINCT tm.user_id, om.org_unit_id, ou.path
           FROM tenant_memberships tm
           JOIN organization_memberships om
             ON om.tenant_id = tm.tenant_id AND om.membership_id = tm.id
             AND (om.valid_from IS NULL OR om.valid_from <= NOW(3))
             AND (om.valid_until IS NULL OR om.valid_until > NOW(3))
           JOIN organization_units ou
             ON ou.tenant_id = om.tenant_id AND ou.id = om.org_unit_id AND ou.status = 'active'
           WHERE tm.tenant_id = ? AND tm.status = 'active'
           UNION
           SELECT tm.user_id, tm.primary_org_unit_id AS org_unit_id, ou.path
           FROM tenant_memberships tm
           JOIN organization_units ou
             ON ou.tenant_id = tm.tenant_id AND ou.id = tm.primary_org_unit_id AND ou.status = 'active'
           WHERE tm.tenant_id = ? AND tm.status = 'active'`,
          [actor.teamId, actor.teamId]
        );
        const [anchorRows] = subtreeAnchors.length ? await pool.query(
          `SELECT id, path FROM organization_units WHERE tenant_id = ? AND id IN (${subtreeAnchors.map(() => "?").join(",")})`,
          [actor.teamId, ...subtreeAnchors]
        ) : [[]];
        const anchorPaths = (anchorRows as Array<{ path: string }>).map((row) => row.path);
        for (const member of memberRows as Array<{ user_id: string; org_unit_id: string; path: string }>) {
          if (exactAnchors.includes(member.org_unit_id) || anchorPaths.some((path) => String(member.path || "").startsWith(path))) ownerIds.add(member.user_id);
        }
      }
      return { tenantWide: false, ownerIds: [...ownerIds] };
    },
    iamManagement: createIamManagementService(pool),
    platformOperations: createPlatformOperationsService(pool),
    platformMfa: createPlatformMfaService(pool),
    approvalOperations: createMysqlApprovalService(pool),
    reloadIamUsers: async () => {
      const loaded = await loadUsers(pool);
      store.users.splice(0, store.users.length, ...loaded);
    },
    users: await loadUsers(pool),
    companyProfiles: await loadCompanyProfiles(pool),
    documentLetterheads: await loadDocumentLetterheads(pool),
    documentStamps: await loadDocumentStamps(pool),
    documentSignatures: await loadDocumentSignatures(pool),
    documentDefaultProfiles: await loadDocumentDefaultProfiles(pool),
    teamSystemSettings: await loadTeamSystemSettings(pool),
    dailyReports: await loadDailyReports(pool),
    dailyReportComments: await loadDailyReportComments(pool),
    internalMessages: await loadInternalMessages(pool),
    customers: await loadCustomers(pool),
    customerOwnershipEvents: await loadCustomerOwnershipEvents(pool),
    customerActivities: await loadCustomerActivities(pool),
    customerAcquisitionSourceEvents:
      await loadCustomerAcquisitionSourceEvents(pool),
    customerIntelligenceSuggestions:
      await loadCustomerIntelligenceSuggestions(pool),
    leads: await loadLeads(pool),
    leadActivities: await loadLeadActivities(pool),
    leadSourceEvents: await loadLeadSourceEvents(pool),
    todos: await loadTodos(pool),
    deals: await loadDeals(pool),
    dealEvents: await loadDealEvents(pool),
    quoteHistory: await loadQuoteHistory(pool),
    reminders: await loadReminders(pool),
    knowledgeAssets: await loadKnowledgeAssets(pool),
    skillResources: await loadSkillResources(pool),
    exams: await loadExams(pool),
    examQuestions: await loadExamQuestions(pool),
    examQuestionLinks: await loadExamQuestionLinks(pool),
    examAttempts: await loadExamAttempts(pool),
    examAssignments: await loadExamAssignments(pool),
    examRunnerGrants: await loadExamRunnerGrants(pool),
    examSnapshots: await loadExamSnapshots(pool),
	    importExportJobs: await loadImportExportJobs(pool),
      tradeDocuments: await loadTradeDocuments(pool),
      tradeDocumentImportAnalyses: await loadTradeDocumentImportAnalyses(pool),
      tradeDocumentRecognitionTemplates: await loadTradeDocumentRecognitionTemplates(pool),
	    wecomMessages: await loadWecomMessages(pool),
	    wecomCommandEndpoints: await loadWecomCommandEndpoints(pool),
	    wecomMemberBindings: await loadWecomMemberBindings(pool),
	    wecomCommandReceipts: await loadWecomCommandReceipts(pool),
		    ocrJobs: await loadOcrJobs(pool),
		    websiteOpportunities: await loadWebsiteOpportunities(pool),
        prospectCandidateProcessingStates:
          await loadProspectCandidateProcessingStates(pool),
		    aiModelConfigs: await loadAiModelConfigs(pool),
		    products: await loadProducts(pool),
	    shipments: await loadShipments(pool),
	    orders: await loadOrders(pool),
	    orderItems: await loadOrderItems(pool),
	    orderEvents: await loadOrderEvents(pool),
	    orderFiles: await loadOrderFiles(pool),
	    logs: await loadLogs(pool),
		    providerCatalog: await loadProviderCatalog(pool),
		    providerConnections: await loadProviderConnections(pool),
		    providerRequestLogs: await loadProviderRequestLogs(pool),
		    providerResponseCache: await loadProviderResponseCache(pool),
		    marketTradeObservations: await loadMarketTradeObservations(pool),
        marketOpportunityBatches: await loadMarketOpportunityBatches(pool),
        marketOpportunitySnapshots: await loadMarketOpportunitySnapshots(pool),
        marketOpportunityCalculationEvents: await loadMarketOpportunityCalculationEvents(pool),
		    agentJobs: await loadAgentJobs(pool),
		    agentJobIdempotencyAliases: await loadAgentJobIdempotencyAliases(pool),
        agentRuns: await loadAgentRuns(pool),
        agentRunSteps: await loadAgentRunSteps(pool),
		    agentRunEvents: await loadAgentRunEvents(pool),
        agentMissionCheckpoints: await loadAgentMissionCheckpoints(pool),
        agentMemories: await loadAgentMemories(pool),
        agentKnowledgeDocuments: await loadAgentKnowledgeDocuments(pool),
        agentTriggerRules: await loadAgentTriggerRules(pool),
        agentTriggerEvents: await loadAgentTriggerEvents(pool),
        agentModelCalls: await loadAgentModelCalls(pool),
        agentEvaluationRuns: await loadAgentEvaluationRuns(pool),
        outreachSequences: await loadOutreachSequences(pool),
        prospectOutreachBatches: await loadProspectOutreachBatches(pool),
        prospectOutreachPlans: await loadProspectOutreachPlans(pool),
        customerMaintenanceWatches: await loadCustomerMaintenanceWatches(pool),
        salesDistillations: await loadSalesDistillations(pool),
        salesPlaybookActivations: await loadSalesPlaybookActivations(pool),
        salesTrainingRuns: await loadSalesTrainingRuns(pool),
        prospectCampaigns: await loadProspectCampaigns(pool),
        prospectCampaignVersions: await loadProspectCampaignVersions(pool),
        prospectCampaignEvents: await loadProspectCampaignEvents(pool),
        prospectStrategies: await loadProspectStrategies(pool),
        prospectStrategyEvents: await loadProspectStrategyEvents(pool),
        prospectSchedules: await loadProspectSchedules(pool),
        prospectSuperSearchMissions: loadedProspectSuperSearchState.missions,
        prospectSuperSearchRounds: loadedProspectSuperSearchState.rounds,
        prospectSuperSearchEvents: loadedProspectSuperSearchState.events,
        prospectSearchRuns: loadedProspectRunState.runs,
        prospectRunShards: loadedProspectRunState.shards,
        prospectRunEvents: loadedProspectRunState.events,
        prospectRunQueueParentBindings: loadedProspectRunState.parentBindings,
        prospectRunQueueChildBindings: loadedProspectRunState.childBindings,
        prospectExecutionKernelStates:
          loadedProspectExecutionState.kernelStates,
        prospectExecutionCheckpoints:
          loadedProspectExecutionState.checkpoints,
        prospectStrategySourcePositions:
          loadedProspectExecutionState.sourcePositions,
        prospectExecutionLeases: loadedProspectExecutionState.leases,
        prospectExecutionAttempts: loadedProspectExecutionState.attempts,
        prospectProviderRequestLedgers:
          loadedProspectExecutionState.providerRequestLedgers,
        prospectProviderRequestDispatches:
          loadedProspectExecutionState.providerRequestDispatches,
        prospectProviderRequestAttemptBindings:
          loadedProspectExecutionState.providerRequestAttemptBindings,
        prospectProviderRequestEvents:
          loadedProspectExecutionState.providerRequestEvents,
        prospectProviderRequestAccountingEvidence:
          loadedProspectExecutionState.providerRequestAccountingEvidence,
        prospectSourceRawBatches:
          loadedProspectExecutionState.sourceRawBatches,
        prospectSourceRawRecords:
          loadedProspectExecutionState.sourceRawRecords,
        prospectSourceRawHits: loadedProspectExecutionState.sourceRawHits,
        organizations: loadedOrganizationIdentityState.organizations,
        organizationIdentityClaims:
          loadedOrganizationIdentityState.organizationIdentityClaims,
        organizationAcceptedIdentifiers:
          loadedOrganizationIdentityState.organizationAcceptedIdentifiers,
        organizationIdentityResolutions:
          loadedOrganizationIdentityState.organizationIdentityResolutions,
        organizationSourceBindings:
          loadedOrganizationIdentityState.organizationSourceBindings,
        organizationIdentityConflicts:
          loadedOrganizationIdentityState.organizationIdentityConflicts,
        organizationIdentityConflictReviews:
          loadedOrganizationIdentityConflictReviewState
            .organizationIdentityConflictReviews,
        organizationCanonicalMappings:
          loadedOrganizationIdentityConflictReviewState
            .organizationCanonicalMappings,
        organizationAliasFacts:
          loadedOrganizationRelationState.organizationAliasFacts,
        organizationRelationFacts:
          loadedOrganizationRelationState.organizationRelationFacts,
        organizationIdentityEvents:
          loadedOrganizationIdentityState.organizationIdentityEvents,
        tenantProspects: loadedProspectCoverageState.tenantProspects,
        prospectCoverageEvents:
          loadedProspectCoverageState.prospectCoverageEvents,
        prospectEvidence:
          loadedProspectQualificationState.prospectEvidence,
        prospectCandidateQualificationRevisions:
          loadedProspectQualificationState
            .prospectCandidateQualificationRevisions,
        prospectCandidateQualificationCheckpoints:
          loadedProspectQualificationState
            .prospectCandidateQualificationCheckpoints,
        companyVerificationSnapshots:
          loadedProspectQualificationState.companyVerificationSnapshots,
        prospectIcpPolicySnapshots:
          loadedProspectQualificationState.prospectIcpPolicySnapshots,
        prospectIcpAssessmentSnapshots:
          loadedProspectQualificationState.prospectIcpAssessmentSnapshots,
        prospectContacts:
          loadedProspectQualificationState.prospectContacts,
        prospectContactChannels:
          loadedProspectQualificationState.prospectContactChannels,
        prospectContactVerificationSnapshots:
          loadedProspectQualificationState
            .prospectContactVerificationSnapshots,
        prospectSuppressionEvents:
          loadedProspectQualificationState.prospectSuppressionEvents,
        prospectContactabilityDecisions:
          loadedProspectQualificationState.prospectContactabilityDecisions,
        prospectTouchpoints: await loadProspectTouchpoints(pool),
        outboundEmailLogs: await loadOutboundEmailLogs(pool),
        procurementSignals: await loadProcurementSignals(pool),
        dealRecommendations: await loadDealRecommendations(pool),
        acquisitionOutcomeFeedback:
          await loadAcquisitionOutcomeFeedback(pool),
        prospectStrategySuggestions:
          await loadProspectStrategySuggestions(pool),
        prospectExecutionPages: loadedProspectExecutionState.pages,
        prospectExecutionEvents: loadedProspectExecutionState.events,
        prospectExecutionThrottleBuckets:
          loadedProspectExecutionState.throttleBuckets,
		    leadSourceConfigs: await loadLeadSourceConfigs(pool),
		    planTasks: await loadPlanTasks(pool),
		    planTemplates: await loadPlanTemplates(pool),
		    problems: await loadProblems(pool),
			    memos: await loadMemos(pool),
	    competitors: await loadCompetitors(pool),
	    peers: await loadPeers(pool),
	    caseStudies: await loadCaseStudies(pool),
		    commissionProducts: await loadCommissionProducts(pool),
		    commissionRules: await loadCommissionRules(pool),
		    monthlySalesRecords: await loadMonthlySalesRecords(pool),
		    salesRecordAudits: await loadSalesRecordAudits(pool),
		    commissionCalculations: await loadCommissionCalculations(pool),
		    commissionItems: await loadCommissionItems(pool),
		    commissionExports: await loadCommissionExports(pool),
		    whatsappBindings: await loadWhatsAppBindings(pool),
		    whatsappMessages: await loadWhatsAppMessages(pool),
        persist,
        persistProducts,
        persistShipments,
        persistLogs,
        persistMutation,
        persistProspectExecutionMutation,
        persistProspectCampaignMutation,
        persistProspectSuperSearches,
        persistProspectCandidateMutation,
        persistProspectCandidates,
        mutateCustomerOwnership,
        reloadProspectCandidates,
        reloadProspectRuns,
        resolveOrganizationStrongIdentity,
        reloadOrganizationIdentityTeam,
        reviewOrganizationIdentityConflict,
        reloadOrganizationIdentityConflictReviewTeam,
        recordOrganizationAlias,
        recordOrganizationRelation,
        reloadOrganizationRelationsTeam,
        recordProspectCoverage,
        setTenantProspectDisposition,
        convertProspectToLead,
        convertProspectToCustomer,
        reloadProspectCoverageTeam,
        applyProspectQualification,
        reloadProspectQualificationTeam,
        readProspectRunFeed,
        readBarrier,
        close
  };

  const seedDevelopmentData = ["test", "e2e"].includes(process.env.NODE_ENV || "")
    || process.env.CRM_SEED_DEVELOPMENT_DATA === "true";
  const existingProviderCodes = new Set(store.providerCatalog.map((item) => item.code));
  const missingDefaultProviders = defaultProviderCatalog.filter((item) => !existingProviderCodes.has(item.code));
  if (missingDefaultProviders.length) store.providerCatalog.push(...missingDefaultProviders);
  if (!store.providerConnections.length && providerConnections.length) {
    store.providerConnections.push(...providerConnections);
  }
  if (!store.providerRequestLogs.length && providerRequestLogs.length) {
    store.providerRequestLogs.push(...providerRequestLogs);
  }
  if (!store.providerResponseCache.length && providerResponseCache.length) {
    store.providerResponseCache.push(...providerResponseCache);
  }
  if (!store.marketTradeObservations.length && marketTradeObservations.length) {
    store.marketTradeObservations.push(...marketTradeObservations);
  }
  if (!store.marketOpportunityBatches.length && marketOpportunityBatches.length) {
    store.marketOpportunityBatches.push(...marketOpportunityBatches);
  }
  if (!store.marketOpportunitySnapshots.length && marketOpportunitySnapshots.length) {
    store.marketOpportunitySnapshots.push(...marketOpportunitySnapshots);
  }
  if (!store.marketOpportunityCalculationEvents.length && marketOpportunityCalculationEvents.length) {
    store.marketOpportunityCalculationEvents.push(...marketOpportunityCalculationEvents);
  }
  if (!store.agentJobs.length && agentJobs.length) {
    store.agentJobs.push(...agentJobs);
  }
  if (!store.agentJobIdempotencyAliases.length && agentJobIdempotencyAliases.length) {
    store.agentJobIdempotencyAliases.push(...agentJobIdempotencyAliases);
  }
  if (!store.prospectCampaigns.length && prospectCampaigns.length) {
    store.prospectCampaigns.push(...prospectCampaigns);
  }
  if (!store.prospectCampaignVersions.length && prospectCampaignVersions.length) {
    store.prospectCampaignVersions.push(...prospectCampaignVersions);
  }
  if (!store.prospectCampaignEvents.length && prospectCampaignEvents.length) {
    store.prospectCampaignEvents.push(...prospectCampaignEvents);
  }
  if (!store.prospectRunQueueParentBindings.length
    && prospectRunQueueParentBindings.length) {
    store.prospectRunQueueParentBindings.push(...prospectRunQueueParentBindings);
  }
  if (!store.prospectRunQueueChildBindings.length
    && prospectRunQueueChildBindings.length) {
    store.prospectRunQueueChildBindings.push(...prospectRunQueueChildBindings);
  }
  const loadedJobIds = new Set(store.agentJobs.map((item) => item.id));
  store.agentJobIdempotencyAliases.splice(
    0,
    store.agentJobIdempotencyAliases.length,
    ...store.agentJobIdempotencyAliases.filter((item) => loadedJobIds.has(item.jobId))
  );

  if (!store.users.length) {
    if (!seedDevelopmentData) {
      const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
      const password = process.env.INITIAL_ADMIN_PASSWORD || "";
      if (!email || password.length < 8) {
        throw new Error("首次生产部署必须配置 INITIAL_ADMIN_EMAIL 和至少 8 位的 INITIAL_ADMIN_PASSWORD");
      }
      store.users.push({
        id: "u_initial_super_admin",
        name: process.env.INITIAL_ADMIN_NAME?.trim() || "Super Admin",
        email,
        password: await hashPassword(password),
        role: "super_admin",
        teamId: "all",
        avatar: "SA",
        status: "active",
        authVersion: 1
      });
    } else {
      store.users.push(...users);
      store.customers.push(...customers);
      store.customerActivities.push(...customerActivities);
      store.customerIntelligenceSuggestions.push(
        ...customerIntelligenceSuggestions
      );
      store.leads.push(...leads);
      store.leadActivities.push(...leadActivities);
      store.leadSourceEvents.push(...leadSourceEvents);
      store.todos.push(...todos);
      store.deals.push(...deals);
      store.dealEvents.push(...dealEvents);
      store.reminders.push(...reminders);
      store.knowledgeAssets.push(...knowledgeAssets);
      store.skillResources.push(...skillResources);
      store.exams.push(...exams);
      store.examQuestions.push(...examQuestions);
      store.examQuestionLinks.push(...examQuestionLinks);
      store.examAttempts.push(...examAttempts);
      store.examAssignments.push(...examAssignments);
      store.examRunnerGrants.push(...examRunnerGrants);
      store.examSnapshots.push(...examSnapshots);
      store.importExportJobs.push(...importExportJobs);
      store.tradeDocuments.push(...tradeDocuments);
      store.wecomMessages.push(...wecomMessages);
      store.ocrJobs.push(...ocrJobs);
      store.websiteOpportunities.push(...websiteOpportunities);
      store.aiModelConfigs.push(...aiModelConfigs);
      store.leadSourceConfigs.push(...leadSourceConfigs);
      store.planTasks.push(...planTasks);
      store.planTemplates.push(...planTemplates);
      store.problems.push(...problems);
      store.memos.push(...memos);
      store.competitors.push(...competitors);
      store.caseStudies.push(...caseStudies);
      store.commissionProducts.push(...commissionProducts);
      store.commissionRules.push(...commissionRules);
      store.monthlySalesRecords.push(...monthlySalesRecords);
      store.salesRecordAudits.push(...salesRecordAudits);
      store.commissionCalculations.push(...commissionCalculations);
      store.commissionItems.push(...commissionItems);
      store.commissionExports.push(...commissionExports);
      store.whatsappBindings.push(...whatsappBindings);
      store.whatsappMessages.push(...whatsappMessages);
    }
    await store.persist();
  }
  if (seedDevelopmentData && !store.problems.length) {
    store.problems.push(...problems);
    await store.persist();
  }
  if (seedDevelopmentData && !store.memos.length) {
    store.memos.push(...memos);
    await store.persist();
  }
  if (seedDevelopmentData && !store.competitors.length) {
    store.competitors.push(...competitors);
    await store.persist();
  }
  if (seedDevelopmentData && !store.caseStudies.length) {
    store.caseStudies.push(...caseStudies);
    await store.persist();
  }
  if (seedDevelopmentData && !store.commissionProducts.length) {
    store.commissionProducts.push(...commissionProducts);
    store.commissionRules.push(...commissionRules);
    await store.persist();
  }
  if (seedDevelopmentData && !store.planTasks.length) {
    store.planTasks.push(...planTasks);
    await store.persist();
  }
  if (seedDevelopmentData && !store.planTemplates.length && planTemplates.length) {
    store.planTemplates.push(...planTemplates);
    await store.persist();
  }
  if (seedDevelopmentData && !store.tradeDocuments.length) {
    store.tradeDocuments.push(...tradeDocuments);
    await store.persist();
  }
  if (seedDevelopmentData && !store.examQuestions.length) {
    store.examQuestions.push(...examQuestions);
    await store.persist();
  }
  if (seedDevelopmentData && !store.examQuestionLinks.length) {
    store.examQuestionLinks.push(...examQuestionLinks);
    await store.persist();
  }
  if (seedDevelopmentData && !store.examAttempts.length) {
    store.examAttempts.push(...examAttempts);
    await store.persist();
  }
  if (seedDevelopmentData && !store.examAssignments.length && examAssignments.length) {
    store.examAssignments.push(...examAssignments);
    await store.persist();
  }
  if (seedDevelopmentData && !store.examSnapshots.length && examSnapshots.length) {
    store.examSnapshots.push(...examSnapshots);
    await store.persist();
  }
  const missingSeedUsers = seedDevelopmentData
    ? users.filter((seedUser) => !store.users.some((user) => user.id === seedUser.id || user.email === seedUser.email))
    : [];
  if (missingSeedUsers.length) {
    store.users.push(...missingSeedUsers);
    await store.persist();
  }
  if (missingDefaultProviders.length && store.users.length) {
    await store.persist();
  }
  const migratedConnections = migrateLegacyLeadSourceConfigs(store);
  if (migratedConnections) await store.persist();
  if (store.users.some((user) => user.mailCredentialMigrationRequired)) {
    await store.persist();
    store.users.forEach((user) => { delete user.mailCredentialMigrationRequired; });
  }
  const missingVerificationReports = store.websiteOpportunities.filter(
    (item) => !item.verificationReport
  );
  if (missingVerificationReports.length) {
    missingVerificationReports.forEach(ensureProspectVerificationReport);
    await store.persistProspectCandidates?.(
      missingVerificationReports.map((item) => item.id)
    );
  }
  validateProspectCampaignPersistence(store);
  validateProspectRunPersistence(store);
  validateFormalCampaignNamespace(store);
  validateMarketOpportunityPersistence(store);
  const recoveredMarketAnalysisJobs = recoverInterruptedAgentJobs(
    store,
    "prospect.market_analysis"
  );
  if (recoveredMarketAnalysisJobs) await store.persist();

  const feedConnection = await pool.getConnection();
  try {
    await feedConnection.beginTransaction();
    await appendProspectRunFeedRows(feedConnection, store);
    await feedConnection.commit();
  } catch (error) {
    await feedConnection.rollback();
    throw error;
  } finally {
    feedConnection.release();
  }

  return store;
}

export const GOODJOB_MYSQL_SCHEMA_VERSION = "1.4.37-douyin-desk";

