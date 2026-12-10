// 读取：agent / 提成 / whatsapp / 日报
import { MysqlQuerySource, mysqlIsoDate, mysqlJson } from "./trade.js";
import { rows } from "./../schema/helpers.js";
import mysql from "mysql2/promise";
import type { LogEntry, OutboundEmailLog, WhatsAppBinding, WhatsAppMessage } from "../../types.js";
import type { DailyReport, DailyReportComment, InternalMessage } from "../../types.js";
import type { AcquisitionOutcomeFeedback, AgentJob, AgentJobIdempotencyAlias, AiModelConfig, CaseStudy, CommissionCalculation, CommissionExport, CommissionItem, CommissionProduct, CommissionRule, Competitor, Customer, CustomerAcquisitionSourceEvent, CustomerActivity, CustomerIntelligenceSuggestion, CustomerOwnershipEvent, CustomerOwnershipMutationInput, CustomerOwnershipMutationResult, Deal, DealEvent, DealRecommendation, Exam, ExamAssignment, ExamAttempt, ExamQuestion, ExamQuestionLink, ExamSnapshot, ImportExportJob, KnowledgeAsset, Lead, LeadActivity, LeadSourceConfig, LeadSourceEvent, MarketOpportunityBatch, MarketOpportunityCalculationEvent, MarketOpportunitySnapshot, MarketTradeObservation, Memo, MonthlySalesRecord, OcrJob, Peer, PlanTask, PlanTemplate, ProblemItem, ProcurementSignal, ProspectCampaign, ProspectCampaignEvent, ProspectCampaignVersion, ProspectCandidateProcessingState, ProspectExecutionAttempt, ProspectExecutionCheckpoint, ProspectExecutionEvent, ProspectExecutionKernelState, ProspectExecutionLease, ProspectExecutionPage, ProspectExecutionThrottleBucket, ProspectProviderRequestAccountingEvidence, ProspectProviderRequestAttemptBinding, ProspectProviderRequestDispatch, ProspectProviderRequestEvent, ProspectProviderRequestLedger, ProspectRunEvent, ProspectRunQueueChildBinding, ProspectRunQueueParentBinding, ProspectRunShard, ProspectSchedule, ProspectSearchRun, ProspectSourceRawBatch, ProspectSourceRawHit, ProspectSourceRawRecord, ProspectStrategy, ProspectStrategyEvent, ProspectStrategySourcePosition, ProspectStrategySuggestion, ProspectSuperSearchEvent, ProspectSuperSearchMission, ProspectSuperSearchRound, ProspectTouchpoint, ProviderCatalogItem, ProviderConnection, ProviderRequestLog, ProviderResponseCache, QuoteHistoryRecord, Reminder, SalesRecordAudit, SkillResource, Todo, TradeDocument, TradeDocumentImportAnalysis, User, WecomCommandEndpoint, WecomCommandReceipt, WecomMemberBinding, WecomMessage, WebsiteOpportunity } from "../../types.js";
import type { AgentMemoryRecord, AgentMissionCheckpointRecord, AgentRunEventRecord, AgentRunRecord, AgentRunStepRecord, CustomerMaintenanceWatch, OutreachSequence, ProspectOutreachBatch, ProspectOutreachPlan } from "../../types.js";
import type { AgentTriggerEventRecord, AgentTriggerRuleRecord } from "../../types.js";
import type { AgentEvaluationRunRecord, AgentModelCallRecord } from "../../types.js";
import type { AgentKnowledgeDocument } from "../../types.js";
import type { SalesDistillation, SalesPlaybookActivation, SalesTrainingRun } from "../../types.js";

export async function loadAgentRuns(pool: MysqlQuerySource): Promise<AgentRunRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_runs ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    conversationId: row.conversation_id || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    goal: row.goal,
    goalSpec: row.goal_spec_json ? mysqlJson(row.goal_spec_json) : undefined,
    summary: row.summary || "",
    status: row.status,
    iteration: Number(row.iteration_no || 1),
    maxIterations: Number(row.max_iterations || 6),
    progress: Number(row.progress_percent || 0),
    currentAction: row.current_action || "",
    stopReason: row.stop_reason || "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at || row.created_at),
    expiresAt: mysqlIsoDate(row.expires_at)
  }));
}

export async function loadAgentRunSteps(pool: MysqlQuerySource): Promise<AgentRunStepRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_run_steps ORDER BY created_at ASC")).map((row) => ({
    id: row.id,
    key: row.step_key || row.id,
    dependsOn: row.depends_on_json ? mysqlJson(row.depends_on_json) || [] : [],
    runId: row.run_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    tool: row.tool,
    risk: row.risk,
    status: row.status,
    title: row.title,
    input: mysqlJson(row.input_json) || {},
    result: row.result_json ? mysqlJson(row.result_json) : undefined,
    error: row.error_message || undefined,
    signature: row.signature,
    approvedAt: row.approval_at ? mysqlIsoDate(row.approval_at) : undefined,
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadAgentRunEvents(pool: MysqlQuerySource): Promise<AgentRunEventRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_run_events ORDER BY created_at ASC")).map((row) => ({
    id: row.id,
    runId: row.run_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    type: row.event_type,
    message: row.message,
    createdAt: mysqlIsoDate(row.created_at)
  }));
}

export async function loadAgentMissionCheckpoints(pool: MysqlQuerySource): Promise<AgentMissionCheckpointRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_mission_checkpoints ORDER BY created_at ASC")).map((row) => ({
    id: row.id,
    runId: row.run_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    iteration: Number(row.iteration_no || 1),
    status: row.run_status,
    reason: row.reason || "Mission 状态更新",
    stateHash: row.state_hash,
    snapshot: mysqlJson(row.snapshot_json),
    createdAt: mysqlIsoDate(row.created_at)
  }));
}

export async function loadAgentMemories(pool: MysqlQuerySource): Promise<AgentMemoryRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_memories ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    type: row.memory_type,
    scope: row.memory_scope,
    subjectId: row.subject_id || "",
    title: row.title,
    content: row.content_text,
    sourceType: row.source_type,
    sourceId: row.source_id || "",
    status: row.memory_status,
    confidence: Number(row.confidence_score || 0),
    expiresAt: row.expires_at ? mysqlIsoDate(row.expires_at) : "",
    lastUsedAt: row.last_used_at ? mysqlIsoDate(row.last_used_at) : "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadAgentKnowledgeDocuments(pool: MysqlQuerySource): Promise<AgentKnowledgeDocument[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_knowledge_documents ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    kind: row.knowledge_kind,
    scope: row.knowledge_scope,
    module: row.module_name,
    title: row.title,
    summary: row.summary_text,
    content: row.content_text,
    keywords: mysqlJson(row.keywords_json) || [],
    roles: mysqlJson(row.roles_json) || [],
    permissionCodes: mysqlJson(row.permission_codes_json) || ["agent.use"],
    toolRefs: mysqlJson(row.tool_refs_json) || [],
    successCriteria: mysqlJson(row.success_criteria_json) || [],
    failureCases: mysqlJson(row.failure_cases_json) || [],
    sourceType: row.source_type,
    sourceId: row.source_id || "",
    status: row.knowledge_status,
    trustLevel: row.trust_level,
    version: row.version_label,
    revision: Number(row.revision_no || 1),
    checksum: row.checksum_sha256,
    publishedBy: row.published_by || "",
    publishedAt: row.published_at ? mysqlIsoDate(row.published_at) : "",
    usageCount: Number(row.usage_count || 0),
    lastUsedAt: row.last_used_at ? mysqlIsoDate(row.last_used_at) : "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadAgentTriggerRules(pool: MysqlQuerySource): Promise<AgentTriggerRuleRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_trigger_rules ORDER BY updated_at DESC")).map((row) => ({
    id: row.id, ownerId: row.owner_id, teamId: row.team_id, name: row.rule_name, eventType: row.event_type,
    mode: row.trigger_mode, status: row.rule_status, intervalMinutes: Number(row.interval_minutes), thresholdDays: Number(row.threshold_days),
    healthBelow: Number(row.health_below), maxPerScan: Number(row.max_per_scan), lastScanAt: row.last_scan_at ? mysqlIsoDate(row.last_scan_at) : "",
    lastTriggeredAt: row.last_triggered_at ? mysqlIsoDate(row.last_triggered_at) : "", nextScanAt: mysqlIsoDate(row.next_scan_at),
    createdAt: mysqlIsoDate(row.created_at), updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadAgentTriggerEvents(pool: MysqlQuerySource): Promise<AgentTriggerEventRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_trigger_events ORDER BY created_at DESC")).map((row) => ({
    id: row.id, ruleId: row.rule_id, ownerId: row.owner_id, teamId: row.team_id, factKey: row.fact_key,
    entityType: row.entity_type, entityId: row.entity_id, title: row.event_title, message: row.event_message,
    missionRunId: row.mission_run_id || "", status: row.event_status, createdAt: mysqlIsoDate(row.created_at)
  }));
}

export async function loadAgentModelCalls(pool: MysqlQuerySource): Promise<AgentModelCallRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_model_calls ORDER BY created_at DESC")).map((row) => ({
    id: row.id, runId: row.run_id, ownerId: row.owner_id, teamId: row.team_id, purpose: row.purpose, configId: row.config_id,
    provider: row.provider, model: row.model_name, routeIndex: Number(row.route_index), success: Boolean(row.succeeded), inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens), estimatedCostUsd: Number(row.estimated_cost_usd), latencyMs: Number(row.latency_ms), error: row.error_text || "", createdAt: mysqlIsoDate(row.created_at)
  }));
}

export async function loadAgentEvaluationRuns(pool: MysqlQuerySource): Promise<AgentEvaluationRunRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_evaluation_runs ORDER BY created_at DESC")).map((row) => ({
    id: row.id, ownerId: row.owner_id, teamId: row.team_id, version: row.suite_version, passed: Number(row.passed_count), total: Number(row.total_count), results: mysqlJson(row.results_json), createdAt: mysqlIsoDate(row.created_at)
  }));
}

export async function loadOutreachSequences(pool: MysqlQuerySource): Promise<OutreachSequence[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM outreach_sequences ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    missionRunId: row.mission_run_id || "",
    approvalStepId: row.approval_step_id || row.mission_run_id || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityName: row.entity_name,
    recipient: row.recipient,
    channel: row.channel,
    accountId: row.account_id || "",
    status: row.sequence_status,
    currentStep: Number(row.current_step || 0),
    maxSends: Number(row.max_sends || 0),
    steps: mysqlJson(row.steps_json) || [],
    approvedBy: row.approved_by,
    approvedAt: mysqlIsoDate(row.approved_at),
    nextExecutionAt: row.next_execution_at ? mysqlIsoDate(row.next_execution_at) : "",
    lastSentAt: row.last_sent_at ? mysqlIsoDate(row.last_sent_at) : "",
    stopReason: row.stop_reason || "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadProspectOutreachBatches(pool: MysqlQuerySource): Promise<ProspectOutreachBatch[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM prospect_outreach_batches ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    status: row.batch_status,
    policy: mysqlJson(row.policy_json),
    items: mysqlJson(row.items_json) || [],
    counts: {
      total: Number(row.counts_total || 0),
      frozen: Number(row.counts_frozen || 0),
      skipped: Number(row.counts_skipped || 0)
    },
    frozenPayload: mysqlJson(row.frozen_payload_json) || null,
    frozenHash: row.frozen_hash || "",
    approvedBy: row.approved_by || "",
    approvedAt: row.approved_at ? mysqlIsoDate(row.approved_at) : "",
    pauseReason: row.pause_reason || "",
    nextSendAt: row.next_send_at ? mysqlIsoDate(row.next_send_at) : "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadProspectOutreachPlans(pool: MysqlQuerySource): Promise<ProspectOutreachPlan[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM prospect_outreach_plans ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    name: row.plan_name,
    status: row.plan_status,
    target: mysqlJson(row.target_json) || { countries: [], keyword: "", maxTargets: 50 },
    policy: mysqlJson(row.policy_json),
    items: mysqlJson(row.items_json) || [],
    pauseReason: row.pause_reason || "",
    nextRunAt: row.next_run_at ? mysqlIsoDate(row.next_run_at) : "",
    lastRunAt: row.last_run_at ? mysqlIsoDate(row.last_run_at) : "",
    lastMessage: row.last_message || "",
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadCustomerMaintenanceWatches(pool: MysqlQuerySource): Promise<CustomerMaintenanceWatch[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM customer_maintenance_watches ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    missionRunId: row.mission_run_id || "",
    approvalStepId: row.approval_step_id || row.mission_run_id || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    name: row.watch_name,
    status: row.watch_status,
    rules: mysqlJson(row.rules_json),
    nextRunAt: mysqlIsoDate(row.next_run_at),
    lastRunAt: row.last_run_at ? mysqlIsoDate(row.last_run_at) : "",
    lastMatchedCount: Number(row.last_matched_count || 0),
    lastCreatedCount: Number(row.last_created_count || 0),
    lastSkippedCount: Number(row.last_skipped_count || 0),
    totalCreatedCount: Number(row.total_created_count || 0),
    lastFindings: mysqlJson(row.last_findings_json) || [],
    lastError: row.last_error || "",
    approvedBy: row.approved_by,
    approvedAt: mysqlIsoDate(row.approved_at),
    createdAt: mysqlIsoDate(row.created_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadSalesDistillations(pool: MysqlQuerySource): Promise<SalesDistillation[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM sales_distillations ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    sourceUserId: row.source_user_id,
    sourceUserName: row.source_user_name,
    teamId: row.team_id,
    periodDays: Number(row.period_days || 90),
    metrics: mysqlJson(row.metrics_json) || { customerCount: 0, leadCount: 0, activeDealCount: 0, wonDealCount: 0, wonAmount: 0, followupCount: 0, completedTodoCount: 0, reportCount: 0 },
    patterns: mysqlJson(row.patterns_json) || [],
    playbook: mysqlJson(row.playbook_json) || [],
    coachingActions: mysqlJson(row.coaching_actions_json) || [],
    modelLabel: row.model_label || "规则蒸馏",
    status: row.status === "published" ? "published" : "draft",
    createdBy: row.created_by,
    createdAt: mysqlIsoDate(row.created_at),
    publishedBy: row.published_by || undefined,
    publishedAt: row.published_at ? mysqlIsoDate(row.published_at) : undefined,
    ...(mysqlJson(row.training_metadata_json) || {})
  }));
}

export async function loadSalesTrainingRuns(pool: MysqlQuerySource): Promise<SalesTrainingRun[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM sales_training_runs ORDER BY updated_at DESC")).map((row) => {
    const run = mysqlJson(row.run_json) as SalesTrainingRun;
    return { ...run, id: row.id, sourceUserId: row.source_user_id, teamId: row.team_id, createdBy: row.created_by, status: row.training_status, version: Number(row.version_no || run.version || 1), progress: Number(row.progress || run.progress || 0), createdAt: mysqlIsoDate(row.created_at), updatedAt: mysqlIsoDate(row.updated_at) };
  });
}

export async function loadSalesPlaybookActivations(pool: MysqlQuerySource): Promise<SalesPlaybookActivation[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM sales_playbook_activations ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    distillationId: row.distillation_id,
    ownerId: row.owner_id,
    teamId: row.team_id,
    status: row.activation_status,
    applicationCount: Number(row.application_count || 0),
    taskCount: Number(row.task_count || 0),
    lastUsedAt: row.last_used_at ? mysqlIsoDate(row.last_used_at) : "",
    activatedBy: row.activated_by,
    activatedAt: mysqlIsoDate(row.activated_at),
    updatedAt: mysqlIsoDate(row.updated_at)
  }));
}

export async function loadAgentJobs(pool: MysqlQuerySource): Promise<AgentJob[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM agent_jobs ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    teamId: row.team_id,
    ownerId: row.owner_id,
    jobType: row.job_type,
    aggregateType: row.aggregate_type || "",
    aggregateId: row.aggregate_id || "",
    parentJobId: row.parent_job_id || "",
    status: row.status,
    priority: Number(row.priority || 0),
    idempotencyKey: row.idempotency_key,
    policyVersion: row.policy_version || "v1",
    inputJsonEncrypted: row.input_json_encrypted,
    outputJsonEncrypted: row.output_json_encrypted || "",
    attemptCount: Number(row.attempt_count || 0),
    maxAttempts: Number(row.max_attempts || 3),
    nextAttemptAt: row.next_attempt_at instanceof Date ? row.next_attempt_at.toISOString() : row.next_attempt_at || "",
    errorCode: row.error_code || "",
    errorMessage: row.error_message || "",
    traceId: row.trace_id,
    startedAt: row.started_at instanceof Date ? row.started_at.toISOString() : row.started_at || "",
    finishedAt: row.finished_at instanceof Date ? row.finished_at.toISOString() : row.finished_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadAgentJobIdempotencyAliases(
  pool: MysqlQuerySource
): Promise<AgentJobIdempotencyAlias[]> {
  return (await rows<Record<string, any>>(
    pool,
    `SELECT alias.*
     FROM agent_job_idempotency_aliases alias
     INNER JOIN agent_jobs job ON job.id = alias.job_id
     ORDER BY alias.created_at DESC`
  )).map((row) => ({
    id: row.id,
    jobId: row.job_id,
    teamId: row.team_id,
    jobType: row.job_type,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  }));
}

export async function loadProblems(pool: mysql.Pool): Promise<ProblemItem[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM problems ORDER BY status = 'resolved' ASC, created_at DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    severity: row.severity,
    status: row.status,
    ownerId: row.owner_id,
    teamId: row.team_id,
    relatedCustomer: row.related_customer,
    rootCause: row.root_cause,
    solution: row.solution,
    nextAction: row.next_action,
    dueAt: row.due_at,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    resolvedAt: row.resolved_at instanceof Date ? row.resolved_at.toISOString() : row.resolved_at || ""
  }));
}

export async function loadMemos(pool: mysql.Pool): Promise<Memo[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM memos ORDER BY pinned DESC, archived ASC, updated_at DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    category: row.category,
    tags: row.tags,
    customerId: row.customer_id || "",
    dealId: row.deal_id || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    deletedAt: row.deleted_at instanceof Date ? row.deleted_at.toISOString() : row.deleted_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadCompetitors(pool: mysql.Pool): Promise<Competitor[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM competitors ORDER BY threat_level = 'high' DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    company: row.company,
    country: row.country,
    segment: row.segment,
    threatLevel: row.threat_level,
    website: row.website,
    strengths: row.strengths,
    weaknesses: row.weaknesses,
    competingProducts: row.competing_products,
    ourStrategy: row.our_strategy,
    marketPositioning: (row.market_positioning || "中端") as Competitor["marketPositioning"],
    priceRange: row.price_range || "",
    referencePrice: Number(row.reference_price || 0),
    previousPrice: Number(row.previous_price || 0),
    priceUpdatedAt: row.price_updated_at || "",
    latestModel: row.latest_model || "",
    latestModelAt: row.latest_model_at || "",
    brandStrength: row.brand_strength || "",
    productStrength: row.product_strength || "",
    customerPainPoints: row.customer_pain_points || "",
    ourOpportunity: row.our_opportunity || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadPeers(pool: mysql.Pool): Promise<Peer[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM peers ORDER BY updated_at DESC")).map((row) => ({
    id: row.id,
    company: row.company,
    country: row.country,
    industry: row.industry,
    relations: (row.relations ? String(row.relations).split(",").filter(Boolean) : []) as Peer["relations"],
    contact: row.contact,
    phone: row.phone,
    email: row.email,
    wechat: row.wechat,
    website: row.website,
    remark: row.remark,
    source: row.source,
    ownerId: row.owner_id,
    teamId: row.team_id,
    poolStatus: row.pool_status === "shared" ? "shared" : "private",
    sharedBy: row.shared_by || "",
    sharedAt: row.shared_at ? (row.shared_at instanceof Date ? row.shared_at.toISOString() : row.shared_at) : "",
    shareReason: row.share_reason || "",
    sharedFromTeamId: row.shared_from_team_id || "",
    adoptedFromPeerId: row.adopted_from_peer_id || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadCaseStudies(pool: mysql.Pool): Promise<CaseStudy[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM case_studies ORDER BY status = 'published' DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    title: row.title,
    customer: row.customer,
    country: row.country,
    product: row.product,
    industry: row.industry,
    result: row.result_text,
    story: row.story,
    reusablePoints: row.reusable_points,
    status: row.status,
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at
  }));
}

export async function loadCommissionProducts(pool: mysql.Pool): Promise<CommissionProduct[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM commission_products ORDER BY status = 'active' DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category || "",
    model: row.model || "",
    currency: row.currency || "USD",
    defaultPrice: Number(row.default_price || 0),
    costPrice: Number(row.cost_price || 0),
    status: row.status || "active",
    remark: row.remark || "",
    ownerId: row.owner_id,
    teamId: row.team_id,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || new Date().toISOString()
  }));
}

export async function loadCommissionRules(pool: mysql.Pool): Promise<CommissionRule[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM commission_rules ORDER BY enabled DESC, created_at DESC")).map((row) => ({
    id: row.id,
    productId: row.product_id,
    ruleType: row.rule_type || "none",
    rate: Number(row.rate || 0),
    fixedAmount: Number(row.fixed_amount || 0),
    tierJson: row.tier_json || "",
    grossProfitRate: Number(row.gross_profit_rate || 0),
    effectiveFrom: row.effective_from || "",
    effectiveTo: row.effective_to || "",
    enabled: row.enabled === undefined || row.enabled === null ? true : Boolean(row.enabled),
    remark: row.remark || "",
    createdBy: row.created_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadMonthlySalesRecords(pool: mysql.Pool): Promise<MonthlySalesRecord[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM monthly_sales_records ORDER BY month_value DESC, updated_at DESC")).map((row) => ({
    id: row.id,
    month: row.month_value,
    ownerId: row.owner_id,
    teamId: row.team_id,
    customerId: row.customer_id || "",
    customerName: row.customer_name || "",
    dealId: row.deal_id || "",
    productId: row.product_id || "",
    productName: row.product_name || "",
    quantity: Number(row.quantity || 0),
    unitPrice: Number(row.unit_price || 0),
    salesAmount: Number(row.sales_amount || 0),
    currency: row.currency || "USD",
    exchangeRate: Number(row.exchange_rate || 1),
    exchangeRateDate: row.exchange_rate_date || "",
    exchangeRateSource: row.exchange_rate_source || "pending",
    settlementCurrency: row.settlement_currency || "CNY",
    settlementAmount: Number(row.settlement_amount || 0),
    basisType: row.basis_type || "deal_amount",
    basisDate: row.basis_date || "",
    dealArchivedAt: row.deal_archived_at || "",
    sourceType: row.source_type || "manual",
    status: row.status || "draft",
    edited: Boolean(row.edited),
    editNote: row.edit_note || "",
    lastEditedBy: row.last_edited_by || "",
    lastEditedAt: row.last_edited_at instanceof Date ? row.last_edited_at.toISOString() : row.last_edited_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || new Date().toISOString()
  }));
}

export async function loadSalesRecordAudits(pool: mysql.Pool): Promise<SalesRecordAudit[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM sales_record_audits ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    recordId: row.record_id,
    fieldName: row.field_name,
    oldValue: row.old_value || "",
    newValue: row.new_value || "",
    reason: row.reason || "",
    operatorId: row.operator_id,
    operatorName: row.operator_name || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadCommissionCalculations(pool: mysql.Pool): Promise<CommissionCalculation[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM commission_calculations ORDER BY month_value DESC, calculated_at DESC")).map((row) => ({
    id: row.id,
    month: row.month_value,
    ownerId: row.owner_id,
    teamId: row.team_id,
    salesAmount: Number(row.sales_amount || 0),
    autoCommission: Number(row.auto_commission || 0),
    manualAdjustment: Number(row.manual_adjustment || 0),
    finalCommission: Number(row.final_commission || 0),
    status: row.status || "pending",
    version: Number(row.version_no || 1),
    isCurrent: row.is_current === undefined || row.is_current === null ? true : Boolean(row.is_current),
    calculatedAt: row.calculated_at instanceof Date ? row.calculated_at.toISOString() : row.calculated_at || "",
    reviewedBy: row.reviewed_by || "",
    reviewedAt: row.reviewed_at instanceof Date ? row.reviewed_at.toISOString() : row.reviewed_at || "",
    lockedBy: row.locked_by || "",
    lockedAt: row.locked_at instanceof Date ? row.locked_at.toISOString() : row.locked_at || "",
    unlockReason: row.unlock_reason || ""
  }));
}

export async function loadCommissionItems(pool: mysql.Pool): Promise<CommissionItem[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM commission_items ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    calculationId: row.calculation_id,
    recordId: row.record_id || "",
    productId: row.product_id || "",
    itemType: row.item_type || "auto",
    sourceType: row.source_type || "auto",
    ruleSnapshotJson: row.rule_snapshot_json || "",
    salesAmount: Number(row.sales_amount || 0),
    autoAmount: Number(row.auto_amount || 0),
    manualAmount: Number(row.manual_amount || 0),
    finalAmount: Number(row.final_amount || 0),
    remark: row.remark || "",
    createdBy: row.created_by || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadCommissionExports(pool: mysql.Pool): Promise<CommissionExport[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM commission_exports ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    month: row.month_value,
    scopeType: row.scope_type || "self",
    scopeOwnerId: row.scope_owner_id || "",
    fileType: row.file_type || "xlsx",
    rows: Number(row.rows_count || 0),
    exportedBy: row.exported_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadWhatsAppBindings(pool: mysql.Pool): Promise<WhatsAppBinding[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM whatsapp_bindings ORDER BY last_message_at DESC")).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    phoneNumber: row.phone_number,
    waProfileName: row.wa_profile_name || "",
    lastMessageAt: row.last_message_at instanceof Date ? row.last_message_at.toISOString() : row.last_message_at || "",
    unreadCount: Number(row.unread_count || 0),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString(),
    bindingMode: row.binding_mode || "manual",
    userId: row.user_id || "",
    sessionData: row.session_data || "",
    twilioPhoneNumber: row.twilio_phone_number || "",
    connectionStatus: row.connection_status || "disconnected",
    lastConnectedAt: row.last_connected_at instanceof Date ? row.last_connected_at.toISOString() : row.last_connected_at || ""
  }));
}

export async function loadWhatsAppMessages(pool: mysql.Pool): Promise<WhatsAppMessage[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM whatsapp_messages ORDER BY created_at ASC")).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    direction: row.direction as "inbound" | "outbound",
    content: row.content || "",
    contentTranslated: row.content_translated || "",
    mediaUrl: row.media_url || "",
    status: row.status || "",
    waMessageId: row.wa_message_id || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || new Date().toISOString()
  }));
}

export async function loadDailyReports(pool: mysql.Pool): Promise<DailyReport[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM daily_reports ORDER BY report_date DESC, submitted_at DESC")).map((row) => ({
    id: row.id,
    reportDate: row.report_date,
    completedWork: row.completed_work || "",
    customerProgress: row.customer_progress || "",
    results: row.results_text || "",
    risks: row.risks_text || "",
    nextPlan: row.next_plan || "",
    supportNeeded: row.support_needed || "",
    status: "submitted",
    ownerId: row.owner_id,
    teamId: row.team_id,
    submittedAt: row.submitted_at instanceof Date ? row.submitted_at.toISOString() : row.submitted_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadDailyReportComments(pool: mysql.Pool): Promise<DailyReportComment[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM daily_report_comments ORDER BY created_at ASC")).map((row) => ({
    id: row.id,
    reportId: row.report_id,
    parentId: row.parent_id || "",
    content: row.content || "",
    authorId: row.author_id,
    teamId: row.team_id,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}

export async function loadInternalMessages(pool: mysql.Pool): Promise<InternalMessage[]> {
  return (await rows<Record<string, any>>(pool, "SELECT * FROM internal_messages ORDER BY created_at DESC")).map((row) => ({
    id: row.id,
    threadId: row.thread_id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    teamId: row.team_id,
    type: row.message_type === "system" ? "system" : "manual",
    subject: row.subject || "",
    content: row.content || "",
    relatedType: row.related_type || "",
    relatedId: row.related_id || "",
    idempotencyKey: row.idempotency_key || undefined,
    readAt: row.read_at instanceof Date ? row.read_at.toISOString() : row.read_at || "",
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || "",
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at || ""
  }));
}
