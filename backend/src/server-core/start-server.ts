// 启动编排：8 个 runner/服务与优雅退出（模块级 let 的写入点全在本文件）
import { agentExecutionRuntime, agentOutreachSequenceStopReason } from "./agent-runtime.js";
import { validateWebsiteLeadIngressSecurity } from "./ai-config.js";
import { app, communicationProxy } from "./app.js";
import { startAiEngineRecoveryScheduler, stopAiEngineRecoveryScheduler } from "./engine-cli.js";
import { startLeadTouchScheduler, stopLeadTouchScheduler } from "../lead-touch.js";
import { startLeadReplyScheduler, stopLeadReplyScheduler } from "../lead-reply.js";
import { dispatchOutboundEmail } from "./mail-outbound.js";
import { createOutreachWritingRuntime, startOutreachLetterEnrichmentScheduler, stopOutreachLetterEnrichmentScheduler } from "./outreach-letter.js";
import { startOutreachSummarySweeper } from "./outreach-summary.js";
import { batchOwnerFor, convertBatchCandidateToLead, sendProspectBatchEmail } from "./prospect-runtime.js";
import { scheduleMidnightTodoArchive } from "./provider-runtime.js";
import { startReminderRuleScheduler, startResourceEventPruneScheduler, stopReminderRuleScheduler, stopResourceEventPruneScheduler } from "./scheduler.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { validateAgentJobSecurity } from "../agent-job-security.js";
import { AgentBackgroundRunner, type AgentExecutionRuntime, createAgentPlan } from "../ai-agent.js";
import { AgentTriggerRunner } from "../agent-triggers.js";
import { SalesTrainingRunner } from "../sales-training.js";
import {
  OutreachSequenceRunner,
  controlOutreachSequence,
  createOutreachSequence,
  listOutreachSequences
} from "../outreach-sequences.js";
import { type OutreachWritingRuntime, type OutreachWritingTarget, ProspectOutreachBatchRunner, type ProspectOutreachBatchRuntime, toBatchSteps, writingTargetForItem } from "../prospect-outreach-batch.js";
import { ProspectOutreachPlanRunner } from "../prospect-outreach-plan.js";
import { getSenderMailboxRepository, pickSenderMailbox, senderMailboxOverrides } from "../sender-mailbox.js";
import { getMailCenterSyncService } from "../mail-center.js";
import { deriveQueue, startDerivePipeline } from "../file-derive.js";
import { type OutboundEmailLog, type OutreachSequence, type OutreachSequenceStepSnapshot, type OutreachStageKey, type ProspectOutreachBatch, type ProspectOutreachBatchItem, type ProspectOutreachBatchPolicy, type ProspectOutreachPlan } from "../types.js";
import { controlCustomerMaintenanceWatch, createCustomerMaintenanceWatch, CustomerMaintenanceRunner, listCustomerMaintenanceWatches, previewCustomerMaintenance } from "../customer-maintenance.js";
import { decryptProviderConfiguration, validateProviderCredentialSecurity } from "../credential-security.js";
import { createMysqlStore } from "../mysql-store.js";
import { validateIntegrationControlPlaneConfig } from "../integrations/integration-runtime-config.js";
import { BullMqIntegrationQueueDispatcher } from "../integrations/integration-queue.js";
import { syncSystemConnectorCatalog } from "../integrations/connector-catalog.js";
import { IntegrationControlPlaneService } from "../integrations/integration-service.js";
import {
  getIntegrationControlPlaneService,
  getIntegrationRepository,
  getLocalRunnerService,
  setIntegrationControlPlaneService
} from "../integrations/integration-runtime.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { flushComputeState } from "../ai-compute.js";
import { ProspectScheduler } from "../prospect-scheduler.js";
import { ExamGradingWorker } from "../exam-grading-worker.js";
import { ProspectSuperSearchError, ProspectSuperSearchRunner } from "../prospect-super-search.js";
import { ProspectWorkerService } from "../prospect-worker-service.js";
import { resolveBackendHost } from "../server-network.js";
import { validateTradeObservationCursorSecurity } from "../trade-observation-list.js";
import { validateMarketOpportunityCursorSecurity } from "../market-opportunity-list.js";
import { buildOutboundMessageId, buildTrackedEmailHtml, buildTrackedHtmlBody, normalizeMessageIdValue, setEmailTrackingRuntimeBaseUrl, validateEmailTrackingSecurity } from "../email-tracking.js";
import { EMAIL_TRACKING_BASE_URL_KEY, getAppSetting } from "../app-settings.js";
import { loadDeploySecrets } from "../deploy-config.js";
import { InboundMailWatcher } from "../inbound-mail-watcher.js";
import { recordCrmEmailTouchpoint } from "../email-touchpoints.js";
import { expireStaleWebsiteProbeAttempts, queueWebsiteProbe, WebsiteProbeError } from "../website-probe.js";
import { createProspectRun, getProspectRun, prospectRunEtag, ProspectRunRequestError, validateProspectRunSecurity } from "../prospect-runs.js";

export let activeProspectWorkerService: ProspectWorkerService | null = null;

let activeIntegrationControlPlane: IntegrationControlPlaneService | null = null;

export let activeMailCenterSync: ReturnType<typeof getMailCenterSyncService> = null;

export let activeAgentBackgroundRunner: AgentBackgroundRunner | null = null;

export let activeOutreachSequenceRunner: OutreachSequenceRunner | null = null;

export let activeCustomerMaintenanceRunner: CustomerMaintenanceRunner | null = null;

export let activeAgentTriggerRunner: AgentTriggerRunner | null = null;

export let activeSalesTrainingRunner: SalesTrainingRunner | null = null;

export let activeInboundMailWatcher: InboundMailWatcher | null = null;

export async function startServer() {
  // 部署密钥文件：deploy-secrets.json 里填好的值在此补进 env（已设置的环境变量优先）
  const deploySecrets = loadDeploySecrets();
  if (deploySecrets.appliedKeys.length) {
    console.log(`GoodJob CRM deploy-secrets applied from ${deploySecrets.path}: ${deploySecrets.appliedKeys.join(", ")}`);
  }
  const mysqlRequested = process.env.CRM_STORE === "mysql"
    || (process.env.CRM_STORE !== "memory" && Boolean(process.env.DATABASE_URL || process.env.MYSQL_URL));
  let host = "127.0.0.1";
  let integrationEnabled = false;
  let integrationOAuthCallbackBaseUrl = "";
  let integrationOAuthSuccessRedirectUrl = "";
  try {
    validateAuthSecurity();
    validateWebsiteLeadIngressSecurity();
    validateProviderCredentialSecurity();
    // 追踪公网地址支持「设置页运行时配置」优先于 env（app_settings 持久化）
    setEmailTrackingRuntimeBaseUrl(await getAppSetting(EMAIL_TRACKING_BASE_URL_KEY));
    validateEmailTrackingSecurity();
    validateAgentJobSecurity();
    validateTradeObservationCursorSecurity();
    validateMarketOpportunityCursorSecurity();
    validateProspectRunSecurity();
    const integrationConfig = validateIntegrationControlPlaneConfig(process.env, mysqlRequested);
    integrationEnabled = integrationConfig.enabled;
    integrationOAuthCallbackBaseUrl = integrationConfig.oauthCallbackBaseUrl;
    integrationOAuthSuccessRedirectUrl = integrationConfig.oauthSuccessRedirectUrl;
    host = resolveBackendHost();
    if (process.env.NODE_ENV === "production" && !mysqlRequested) {
      throw new Error("生产环境必须配置 MySQL 持久化，禁止使用内存存储");
    }
  } catch (error) {
    console.error(`GoodJob CRM security validation failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  const port = Number(process.env.PORT || 4188);
  if (mysqlRequested) {
    try {
      const store = await createMysqlStore({ processRole: "api" });
      setStore(store);
      console.log("GoodJob CRM using MySQL persistence");
    } catch (error) {
      console.error(`GoodJob CRM MySQL unavailable, startup aborted: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }
  if (integrationEnabled) {
    try {
      const repository = getIntegrationRepository();
      if (!repository) throw new Error("Integration Repository 未初始化");
      const dispatcher = new BullMqIntegrationQueueDispatcher(String(process.env.REDIS_URL));
      await dispatcher.ready();
      await syncSystemConnectorCatalog(repository);
      activeIntegrationControlPlane = new IntegrationControlPlaneService(
        repository,
        dispatcher,
        String(process.env.INTEGRATION_CREDENTIAL_KEY),
        integrationOAuthCallbackBaseUrl,
        integrationOAuthSuccessRedirectUrl
      );
      activeIntegrationControlPlane.startMaintenance();
      setIntegrationControlPlaneService(activeIntegrationControlPlane);
      console.log("GoodJob CRM integration control plane enabled");
    } catch (error) {
      console.error(`GoodJob CRM integration startup failed: ${error instanceof Error ? error.message : String(error)}`);
      await getStore().close?.();
      process.exit(1);
      return;
    }
  }
  const store = getStore();
  const interruptedWebsiteCandidates = store.websiteOpportunities.filter((candidate) =>
    expireStaleWebsiteProbeAttempts(candidate)
  );
  if (interruptedWebsiteCandidates.length) {
    const ids = interruptedWebsiteCandidates.map((candidate) => candidate.id);
    if (store.persistProspectCandidates) await store.persistProspectCandidates(ids);
    else await store.persist();
    console.log(`GoodJob CRM recovered ${ids.length} interrupted website probe tasks`);
  }
  const agentBackgroundRunner = new AgentBackgroundRunner(
    store,
    agentExecutionRuntime,
    Number(process.env.AGENT_RUNNER_POLL_MS || 1_000)
  );
  try {
    await agentBackgroundRunner.start();
    activeAgentBackgroundRunner = agentBackgroundRunner;
  } catch (error) {
    console.error(`GoodJob CRM Agent runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    await store.close?.();
    process.exit(1);
    return;
  }
  const prospectQueueRequired =
    process.env.PROSPECT_QUEUE_REQUIRED === "true";
  const prospectWorkerService =
    process.env.PROSPECT_WORKER_ENABLED === "false"
    ? null
    : new ProspectWorkerService({ store });
  if (!prospectWorkerService && prospectQueueRequired) {
    console.error(
      "GoodJob CRM prospect queue startup failed: "
      + "启用强制队列时不能关闭 PROSPECT_WORKER_ENABLED"
    );
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    process.exit(1);
    return;
  }
  try {
    await prospectWorkerService?.start();
    activeProspectWorkerService = prospectWorkerService;
  } catch (error) {
    console.error(`GoodJob CRM prospect worker startup failed: ${error instanceof Error ? error.message : String(error)}`);
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    process.exit(1);
    return;
  }
  const prospectScheduler = process.env.PROSPECT_SCHEDULER_ENABLED === "false"
    ? null
    : new ProspectScheduler({
        store,
        pollMs: Number(process.env.PROSPECT_SCHEDULER_POLL_MS || 15_000),
        onRunCreated: () => prospectWorkerService?.synchronize()
      });
  try {
    await prospectScheduler?.start();
  } catch (error) {
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM prospect scheduler startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  const superSearchRunner = new ProspectSuperSearchRunner(store, {
    pollMs: Number(process.env.PROSPECT_SUPER_SEARCH_POLL_MS || 5_000),
    onRunCreated: () => prospectWorkerService?.synchronize(),
    onRunStalled: async (runId) => {
      if (!prospectWorkerService) {
        throw new Error("搜客执行服务未启动，无法回收超时任务");
      }
      await prospectWorkerService.requestCancel(runId);
    }
  });
  try {
    await superSearchRunner.start();
  } catch (error) {
    await prospectScheduler?.stop();
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM super search runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  const outreachSequenceRunner = new OutreachSequenceRunner(store, {
    async send(sequence, step: OutreachSequenceStepSnapshot, executionId) {
      const owner = store.users.find((item) => item.id === sequence.ownerId && item.status === "active");
      if (!owner) throw new Error("触达序列所属账号不存在或已停用");
      const input = sequence.channel === "email"
        ? { entityType: sequence.entityType, entityId: sequence.entityId, subject: step.subject, body: step.body, nextFollowAt: sequence.steps.find((item) => item.status === "pending" && item.index > step.index)?.scheduledAt || "" }
        : { customerId: sequence.entityId, body: step.body, accountId: sequence.accountId, nextReminder: sequence.steps.find((item) => item.status === "pending" && item.index > step.index)?.scheduledAt || "" };
      const result = sequence.channel === "email"
        ? await agentExecutionRuntime.sendDevelopmentEmail!(owner, input, executionId)
        : await agentExecutionRuntime.sendWhatsApp!(owner, input, executionId);
      if (typeof result.accountId === "string" && result.accountId) sequence.accountId = result.accountId;
      return result;
    },
    stopReason: agentOutreachSequenceStopReason
  }, Number(process.env.OUTREACH_SEQUENCE_POLL_MS || 5_000));
  try {
    await outreachSequenceRunner.start();
    activeOutreachSequenceRunner = outreachSequenceRunner;
  } catch (error) {
    superSearchRunner.stop();
    await prospectScheduler?.stop();
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM outreach sequence runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  const customerMaintenanceRunner = new CustomerMaintenanceRunner(
    store,
    Number(process.env.CUSTOMER_MAINTENANCE_POLL_MS || 30_000)
  );
  try {
    await customerMaintenanceRunner.start();
    activeCustomerMaintenanceRunner = customerMaintenanceRunner;
  } catch (error) {
    activeOutreachSequenceRunner = null;
    await outreachSequenceRunner.stop();
    superSearchRunner.stop();
    await prospectScheduler?.stop();
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM customer maintenance runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  // 自动改卷回收：交卷时派给本地 CLI 的卷子在这里收结果，超时/失败按降级链出分
  const examGradingWorker = new ExamGradingWorker({
    pollMs: Number(process.env.EXAM_GRADING_POLL_MS || 15_000)
  });
  try {
    await examGradingWorker.start();
  } catch (error) {
    // 改卷是异步兜底，起不来不该拖垮整个服务：记日志，人工仍可在页面/CLI 批阅
    console.error(`GoodJob CRM exam grading worker startup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  /**
   * 发件邮箱轮换：policy.rotateMailboxEvery > 0 时，按「本批次/方案已发出的封数」
   * 分组轮流使用发件邮箱池里的邮箱（每 N 封换下一个）。池子为空/未启用时回落主发件邮箱。
   * 派发失败或读取池子出错都不阻断发送——回落主邮箱并发警告日志。
   */
  async function senderUserForBatch(
    owner: ReturnType<typeof getStore>["users"][number],
    batch: ProspectOutreachBatch
  ) {
    const every = Math.max(0, Math.floor(Number(batch.policy?.rotateMailboxEvery || 0)));
    if (!every) return owner;
    try {
      const repository = getSenderMailboxRepository();
      if (!repository) return owner;
      const mailboxes = await repository.list(owner.id, owner.teamId);
      const enabled = mailboxes.filter((row) => row.enabled);
      if (!enabled.length) return owner;
      const sentSteps = batch.items.reduce((sum, item) =>
        sum + item.steps.filter((step) => step.status === "sent").length, 0);
      // 单账号日限额：今日台账里该发件邮箱的投递量（uncertain 不计入）达到 dailyLimit 即跳过
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      const sentToday = new Map<string, number>();
      const storeNow = getStore();
      for (const log of storeNow.outboundEmailLogs) {
        if (!log.senderEmail) continue;
        const ts = Date.parse(log.sentAt);
        if (!Number.isFinite(ts) || ts < dayStart.getTime()) continue;
        if (log.dispatchStatus === "uncertain") continue;
        const key = log.senderEmail.toLowerCase();
        sentToday.set(key, (sentToday.get(key) || 0) + 1);
      }
      const exhausted = new Set(
        enabled
          .filter((row) => (sentToday.get(row.email.toLowerCase()) || 0) >= (row.dailyLimit || 50))
          .map((row) => row.email.toLowerCase())
      );
      if (exhausted.size >= enabled.length) {
        throw new Error(`发件邮箱池今日额度已用完（${enabled.length} 个邮箱全部达到单账号日限额），本批次暂停发送；明日自动恢复或到邮箱设置调高限额`);
      }
      const mailbox = pickSenderMailbox(mailboxes, sentSteps, every, exhausted);
      if (!mailbox) return owner;
      return { ...owner, ...senderMailboxOverrides(mailbox) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 日限额用尽是保护性拦截，必须向上抛而不是回落主邮箱（否则批次流量全压到主发件邮箱）
      if (message.includes("发件邮箱池今日额度已用完")) throw error;
      console.warn(`[outbound-email] 发件邮箱轮换失败，回落主发件邮箱：${message}`);
      return owner;
    }
  }

  const prospectOutreachBatchRuntime: ProspectOutreachBatchRuntime = {
    async send(batch, item, step, executionId) {
      const baseOwner = batchOwnerFor(batch);
      const owner = await senderUserForBatch(baseOwner, batch);
      // 条目级来源：方案手动名单可为 candidate/lead/customer；批次仍走 targetType
      const entityKind = item.entityType || (batch.targetType === "lead" ? "lead" : "candidate");
      if (entityKind === "lead") {
        const lead = store.leads.find((row) => row.id === (item.leadId || item.candidateId));
        if (!lead || lead.deletedAt) throw new Error("线索不存在或已被删除");
        if ((lead.email || "").trim() !== item.recipient && !item.recipient) throw new Error("线索邮箱缺失");
        const dispatch = await dispatchOutboundEmail(store, owner, {
          requestId: executionId,
          entityType: "lead",
          entityId: lead.id,
          to: item.recipient,
          subject: step.subject,
          body: step.body,
          source: "lead_batch_send"
        });
        recordCrmEmailTouchpoint(store, dispatch.log, {
          eventType: "send",
          direction: "outbound",
          occurredAt: dispatch.log.sentAt,
          subject: step.subject,
          content: step.body,
          contactValue: item.recipient,
          requestId: `batch:${executionId}`
        });
        store.leadActivities.unshift({
          id: `la_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          leadId: lead.id,
          type: "email",
          content: `发信批次发送：${step.subject}`,
          operatorId: owner.id,
          nextFollowAt: "",
          createdAt: dispatch.log.sentAt
        });
        return { recipient: dispatch.log.to || item.recipient, sentAt: dispatch.log.sentAt, messageId: dispatch.log.messageId };
      }
      if (entityKind === "customer") {
        const customer = store.customers.find((row) => row.id === item.candidateId);
        if (!customer) throw new Error("客户不存在或已被删除");
        const dispatch = await dispatchOutboundEmail(store, owner, {
          requestId: executionId,
          entityType: "customer",
          entityId: customer.id,
          to: item.recipient,
          subject: step.subject,
          body: step.body,
          source: "development_email_send"
        });
        recordCrmEmailTouchpoint(store, dispatch.log, {
          eventType: "send",
          direction: "outbound",
          occurredAt: dispatch.log.sentAt,
          subject: step.subject,
          content: step.body,
          contactValue: item.recipient,
          requestId: `batch:${executionId}`
        });
        store.customerActivities.unshift({
          id: `ca_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          customerId: customer.id,
          type: "email",
          content: `自动发信方案发送：${step.subject}`,
          operatorId: owner.id,
          nextReminder: "",
          createdAt: dispatch.log.sentAt
        });
        return { recipient: dispatch.log.to || item.recipient, sentAt: dispatch.log.sentAt, messageId: dispatch.log.messageId };
      }
      const candidate = store.websiteOpportunities.find((row) => row.id === item.candidateId);
      if (!candidate) throw new Error("候选不存在或已被删除");
      return sendProspectBatchEmail(store, owner, candidate, item.recipient, step.subject, step.body, executionId);
    },
    async convertToLead(batch, item) {
      // 名单里的线索/客户不需要回流：线索已是线索，客户已在 CRM 内
      if (batch.targetType === "lead" || item.entityType === "lead") return item.entityType === "lead" ? item.candidateId : "";
      if (item.entityType === "customer") return "";
      const owner = batchOwnerFor(batch);
      const candidate = store.websiteOpportunities.find((row) => row.id === item.candidateId);
      if (!candidate) throw new Error("候选不存在或已被删除");
      return convertBatchCandidateToLead(store, owner, candidate, `prospect-batch:${batch.id}`);
    },
    async sentCountToday(batch) {
      const dayStart = new Date();
      dayStart.setHours(0, 0, 0, 0);
      return store.outboundEmailLogs.filter((log) =>
        log.ownerId === batch.ownerId
        && (log.sentAt || "") >= dayStart.toISOString()
        && ["prospect_batch_send", "prospect_send", "development_email_send", "agent_send", "lead_batch_send", "lead_send"].includes(log.source || "")
      ).length;
    },
    async bouncedCountForBatch(batch) {
      // 条目级统计：方案手动名单可能混有 candidate/lead/customer，各自按台账的 entityType 归集
      let bounced = 0;
      for (const item of batch.items) {
        const kind = item.entityType || (batch.targetType === "lead" ? "lead" : "candidate");
        const logEntityType = kind === "customer" ? "customer" : kind === "lead" ? "lead" : "prospect_candidate";
        const entityId = kind === "lead" ? (item.leadId || item.candidateId) : item.candidateId;
        bounced += store.outboundEmailLogs.filter((log) =>
          log.entityType === logEntityType
          && log.entityId === entityId
          && Boolean(log.bouncedAt)
        ).length;
      }
      return bounced;
    }
  };
  const prospectOutreachBatchRunner = new ProspectOutreachBatchRunner(store, prospectOutreachBatchRuntime, Number(process.env.PROSPECT_OUTREACH_BATCH_POLL_MS || 10_000));
  prospectOutreachBatchRunner.start();
  // 开发信发送总结：批次发完后按发件邮箱各生成一份 Excel 发回自己（幂等，失败重试）
  startOutreachSummarySweeper();
  // 自动发送方案后台线程：复用同一套发送 runtime，按方案配置持续取人投递。
  // 第四个参数是「阶段感知成稿」运行时——方案入场时按目标自己的阶段 + 背调写信。
  // 方案可以属于任何业务员，所以运行时按 owner 缓存（同一 owner 复用同一份身份与来源缓存）。
  const planWritingRuntimes = new Map<string, OutreachWritingRuntime>();
  const writingRuntimeForOwner = (actor: { id: string; teamId: string }) => {
    const cached = planWritingRuntimes.get(actor.id);
    if (cached) return cached;
    const created = createOutreachWritingRuntime(actor);
    planWritingRuntimes.set(actor.id, created);
    return created;
  };
  const prospectOutreachPlanRunner = new ProspectOutreachPlanRunner(
    store,
    prospectOutreachBatchRuntime,
    Number(process.env.PROSPECT_OUTREACH_PLAN_POLL_MS || 15_000),
    {
      sender: (actor) => writingRuntimeForOwner(actor).sender(actor),
      resolve: (actor, target) => writingRuntimeForOwner(actor).resolve(actor, target)
    }
  );
  prospectOutreachPlanRunner.start();
  const agentTriggerRunner = new AgentTriggerRunner(
    store,
    (actor, goal, context) => createAgentPlan(store, actor, goal, context),
    Number(process.env.AGENT_TRIGGER_POLL_MS || 60_000)
  );
  try {
    await agentTriggerRunner.start();
    activeAgentTriggerRunner = agentTriggerRunner;
  } catch (error) {
    activeCustomerMaintenanceRunner = null;
    await customerMaintenanceRunner.stop();
    activeOutreachSequenceRunner = null;
    await outreachSequenceRunner.stop();
    superSearchRunner.stop();
    await prospectScheduler?.stop();
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM Agent trigger runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  const salesTrainingRunner = new SalesTrainingRunner(store, Number(process.env.SALES_TRAINING_POLL_MS || 1_200));
  try {
    await salesTrainingRunner.start();
    activeSalesTrainingRunner = salesTrainingRunner;
  } catch (error) {
    activeAgentTriggerRunner = null;
    await agentTriggerRunner.stop();
    activeCustomerMaintenanceRunner = null;
    await customerMaintenanceRunner.stop();
    activeOutreachSequenceRunner = null;
    await outreachSequenceRunner.stop();
    superSearchRunner.stop();
    await prospectScheduler?.stop();
    activeProspectWorkerService = null;
    await prospectWorkerService?.stop();
    activeAgentBackgroundRunner = null;
    await agentBackgroundRunner.stop();
    await store.close?.();
    console.error(`GoodJob CRM sales training runner startup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
    return;
  }
  // ── 开发信回流感知：IMAP 轮询监听回信/退信（按开关启用）────────────
  if (process.env.INBOUND_MAIL_ENABLED === "true") {
    const inboundMailWatcher = new InboundMailWatcher(store, {
      pollMs: Number(process.env.INBOUND_MAIL_POLL_MS || 120_000),
      lookbackDays: Number(process.env.INBOUND_MAIL_LOOKBACK_DAYS || 7),
      maxMessagesPerPoll: Number(process.env.INBOUND_MAIL_MAX_MESSAGES_PER_POLL || 100),
      maxSourceBytes: Number(process.env.INBOUND_MAIL_MAX_SOURCE_BYTES || 2 * 1024 * 1024)
    });
    activeInboundMailWatcher = inboundMailWatcher;
    inboundMailWatcher.start();
    console.log(`GoodJob CRM inbound mail watcher enabled (poll ${Number(process.env.INBOUND_MAIL_POLL_MS || 120_000)}ms, lookback ${Number(process.env.INBOUND_MAIL_LOOKBACK_DAYS || 7)}d)`);
  }
  // ── 邮件中心：多账号收件同步（每个邮箱按自己的频率；MAIL_CENTER_SYNC=false 关闭）──
  if (process.env.MAIL_CENTER_SYNC !== "false") {
    const mailCenterSync = getMailCenterSyncService();
    if (mailCenterSync) {
      activeMailCenterSync = mailCenterSync;
      mailCenterSync.start();
      console.log("[mail-center] 收件同步已启用（账号级频率，最小 5 分钟，tick "
        + `${Number(process.env.MAIL_CENTER_SYNC_TICK_MS || 60_000)}ms）`);
    }
  }
  // ── 生产模式：后端直接 serve 前端静态文件（单端口模式）────────────
  const frontendDist = process.env.FRONTEND_DIST
    || path.resolve(process.cwd(), "../frontend/dist")
    || path.resolve(process.cwd(), "frontend/dist");
  const communicationFrontendDist = process.env.COMMUNICATION_FRONTEND_DIST?.trim();
  if (communicationFrontendDist && existsSync(communicationFrontendDist)) {
    app.use("/whatsapp-plugin", express.static(communicationFrontendDist, {
      index: false,
      maxAge: "7d",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
      }
    }));
    app.get("/whatsapp-plugin/*", (_req, res) => {
      res.sendFile(path.resolve(communicationFrontendDist, "index.html"));
    });
    console.log(`GoodJob CRM serving Communication frontend from ${communicationFrontendDist}`);
  }
  if (existsSync(frontendDist)) {
    app.use(express.static(frontendDist, {
      index: false,
      maxAge: "7d",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-store");
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          // Vite 产物文件名带内容 hash：内容变则文件名变，可以放心长缓存。
          // 否则每次打开都要为 5.5MB 资源做一次条件请求。
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      }
    }));
    // SPA 回退：所有非 /api、非 /uploads、非 /whatsapp-plugin 的 GET 请求返回 index.html
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path.startsWith("/uploads/")) {
        return next();
      }
      if (req.path === "/whatsapp-plugin" || req.path.startsWith("/whatsapp-plugin/")) {
        res.status(503).type("text/html; charset=utf-8").send("<!doctype html><html><body style='font-family:-apple-system,BlinkMacSystemFont,sans-serif;padding:32px;color:#475569;background:#f8fafc;'><h3>即刻沟通插件当前未挂载</h3><p>可直接使用上方「同步知识库素材」抽屉检索并复制话术，或点击「改用官方网页版」。</p></body></html>");
        return;
      }
      res.sendFile(path.resolve(frontendDist, "index.html"));
    });
    console.log(`GoodJob CRM serving frontend from ${frontendDist}`);
  }

  const httpServer = app.listen(port, host, () => {
    console.log(`GoodJob CRM API listening on http://${host}:${port}`);
  });
  httpServer.on("upgrade", (request, socket, head) => {
    if (!request.url?.startsWith("/whatsapp-plugin/socket.io")) return;
    request.url = request.url.replace(/^\/whatsapp-plugin\/socket\.io/u, "/socket.io");
    communicationProxy.ws(request, socket, head);
  });
  scheduleMidnightTodoArchive();
  startReminderRuleScheduler();
  startResourceEventPruneScheduler();
  startAiEngineRecoveryScheduler();
  // 线索自动触达：按任务的 next_run_at 每隔 N 分钟发一条，关掉浏览器也不影响
  startLeadTouchScheduler();
  // 线索回复监测：每分钟把 WhatsApp 入站 + 邮件中心收件箱过一遍，回信自动记回线索
  startLeadReplyScheduler();
  // 批量/方案的「按背调 + 按阶段」正文补写工序（缺背调补跑 → 引擎重写）
  startOutreachLetterEnrichmentScheduler();
  // 文件派生队列：先把上次进程留下的 processing 落成 failed 再重排，顺手清过期分片
  void startDerivePipeline()
    .then((result) => {
      if (result.reset || result.requeued || result.pruned) {
        console.log(`GoodJob CRM file derive recovered: reset=${result.reset} requeued=${result.requeued} pruned=${result.pruned}`);
      }
    })
    .catch((error) => {
      console.error("GoodJob CRM file derive pipeline failed to start:", error);
    });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`GoodJob CRM received ${signal}, shutting down`);
    try {
      activeInboundMailWatcher?.stop();
      activeInboundMailWatcher = null;
      activeMailCenterSync?.stop();
      activeMailCenterSync = null;
      await stopReminderRuleScheduler();
      await stopResourceEventPruneScheduler();
      stopAiEngineRecoveryScheduler();
      await stopLeadTouchScheduler();
      await stopLeadReplyScheduler();
      stopOutreachLetterEnrichmentScheduler();
      // 队列停了就行：正在跑的 soffice 进程有 60s 超时兜底，下次启动会把它落成 failed 重排
      deriveQueue.stop();
      activeSalesTrainingRunner = null;
      salesTrainingRunner.stop();
      activeAgentTriggerRunner = null;
      await agentTriggerRunner.stop();
      activeCustomerMaintenanceRunner = null;
      await customerMaintenanceRunner.stop();
      await examGradingWorker.stop();
      activeOutreachSequenceRunner = null;
      await outreachSequenceRunner.stop();
      superSearchRunner.stop();
      await prospectScheduler?.stop();
      activeProspectWorkerService = null;
      await prospectWorkerService?.stop();
      activeAgentBackgroundRunner = null;
      await agentBackgroundRunner.stop();
      setIntegrationControlPlaneService(null);
      await activeIntegrationControlPlane?.close();
      activeIntegrationControlPlane = null;
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      // 算力健康统计是内存态 + 5 秒合并落盘：退出前把最后一段写掉，别让重启抹掉最近的调用记录
      await flushComputeState();
      await store.close?.();
      process.exit(0);
    } catch (error) {
      console.error(`GoodJob CRM shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}
