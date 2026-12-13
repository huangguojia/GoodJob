// 规划与步骤执行（createAgentPlan / executeStep / advance）
import { TOOL_RISKS, modelStepSchema, resolveAgentTurnDecision, selectedModel, signStep, visibleCustomers, visibleLeads, writableCustomer } from "./catalog.js";
import { consultationEvidenceFallback, fallbackSteps, fallbackSummary, isFixedAgentSmallTalk, isPlaceholderConversationReply, modelConversationReply, modelSteps } from "./conversation.js";
import { deterministicBusinessWriteIntent, deterministicNavigationIntent, hasDelegatedCustomerCreateFallback } from "./intent.js";
import { advanceAgentMission } from "./mission-control.js";
import { AGENT_NAVIGATION_CATALOG, delegatedCatalogFallback, delegatesSafeDataSynthesis, explicitApiInstruction, explicitReadOnlyIntent, normalizeAgentNavigationView, normalizedContext, onlyReadFallback } from "./navigation.js";
import { agentStepAuditContext, agentStepEvidenceSummary, event, hydrateAgentRun, persistAgentRunRecords, prepareAgentWorkflowSteps, recordAssistantReply, updateMissionProgress } from "./run.js";
import { applyUserIntentAuthorization, constrainStepsToTurnDecision, enforceCatalogFirst, normalizeSteps, requiresSecondaryWriteConfirmation } from "./steps.js";
import { AgentActor, AgentExecutionRuntime, AgentPlanContext, AgentPlanningProgress, AgentPlanningProgressHandler, AgentRun, AgentStep, DEFAULT_MAX_MISSION_ITERATIONS, PLAN_TTL_MS } from "./types.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  agentGoalModelPatchSchema,
  compileAgentGoalSpec,
  requiresDocumentFile,
  type AgentGoalSpec
} from "../agent-goal.js";
import {
  agentWorkflowDependenciesSatisfied,
  agentWorkflowDependencyFailure,
  collectAgentStepReferences,
  normalizeAgentWorkflowKey,
  resolveAgentWorkflowInput,
  validateAgentWorkflowGraph
} from "../agent-workflow.js";
import { activeSalesPlaybookContext, activateSalesPlaybook, listSalesDistillations, listSalesPlaybookActivations, pauseSalesPlaybook } from "../sales-distillation.js";
import { listAgentMemories, proposeAgentMemory, retrieveRelevantAgentMemories, setAgentMemoryStatus } from "../agent-memory.js";
import { assertAgentApiToolRisk, classifyAgentApiRequest } from "../agent-api-policy.js";
import { canSeeOwner, hasIamPermission } from "../auth.js";
import { compileAgentKnowledgeEnvelope, createAgentKnowledgeDraft } from "../agent-knowledge.js";
import {
  agentTurnDecisionModelSchema,
  agentTurnRequestKind,
  deterministicAgentTurnDecision,
  finalizeAgentTurnDecision,
  type AgentMissionContextSnapshot,
  type AgentTurnDecision
} from "../agent-turn-decision.js";
import type { CrmStore } from "../store.js";
import type { AgentMissionCheckpointRecord, AgentRunEventRecord, AgentRunRecord, AgentRunStatus, AgentRunStepRecord, AiModelConfig, Customer, CustomerActivity, Lead, SessionUser, Todo, User } from "../types.js";

export async function createAgentPlan(
  store: CrmStore,
  user: AgentActor,
  goal: string,
  context: AgentPlanContext = {},
  onProgress?: AgentPlanningProgressHandler
) {
  const runId = `agr_${randomUUID()}`;
  onProgress?.({
    phase: "understanding",
    requestKind: "conversation",
    message: "正在理解你的目标和当前业务上下文",
    detail: "先判断你是希望获取信息，还是让我直接完成一项工作"
  });
  const turnDecision = context.turnDecision || await resolveAgentTurnDecision(
    store,
    user,
    goal,
    context.missionSnapshots || [],
    Boolean(context.evaluationMode)
  );
  let goalSpec = compileAgentGoalSpec(goal, normalizedContext(context));
  const directConversation = ["chat", "explain"].includes(turnDecision.speechAct);
  const directApiInstruction = explicitApiInstruction(goal);
  const fallbackIntent = directConversation
    ? undefined
    : directApiInstruction
    ? undefined
    : deterministicBusinessWriteIntent(store, user, goal, context)
      || deterministicNavigationIntent(goal, context);
  const requestKind: AgentPlanningProgress["requestKind"] = agentTurnRequestKind(turnDecision);
  onProgress?.({
    phase: "intent",
    requestKind,
    message: requestKind === "execute"
      ? "已确认：你希望我直接推进这项工作"
      : requestKind === "query"
        ? "已确认：你希望我查询并判断真实业务信息"
        : "已确认：这是一次业务交流，暂不执行站内操作",
    detail: `${turnDecision.reason}（置信度 ${Math.round(turnDecision.intentConfidence * 100)}%）`
  });
  onProgress?.({
    phase: "planning",
    requestKind,
    message: requestKind === "execute"
      ? "正在拆解完成标准并匹配可用工具"
      : requestKind === "query"
        ? "正在确定需要读取的数据与核验方式"
        : "正在组织直接回复",
    detail: requestKind === "execute" ? "工具调用仍会经过权限、参数和风险校验" : "不会因为理解阶段而产生业务写入"
  });
  const fixedSmallTalk = turnDecision.speechAct === "chat" && isFixedAgentSmallTalk(goal);
  const config = context.evaluationMode || fixedSmallTalk ? undefined : selectedModel(store, user);
  let rawSteps: Array<z.infer<typeof modelStepSchema>> = fallbackIntent?.steps || fallbackSteps(goal, context);
  let summary = fallbackIntent?.summary || fallbackSummary(goal, rawSteps);
  let askUser = fallbackIntent?.askUser || "";
  let modelPlanned = false;
  let planningError = "";
  onProgress?.({
    phase: "planning",
    requestKind,
    message: config ? "正在装载系统知识、匹配 Skill 与可用接口" : "当前未启用模型，正在装载基础执行能力",
    detail: config ? "模型负责语义规划，服务端仍负责接口契约、权限与完成证据" : "常用查询、页面跳转和规则化业务动作仍可正常工作"
  });
  if (config) {
    try {
      onProgress?.({
        phase: "planning",
        requestKind,
        message: requestKind === "conversation" ? "正在组织针对当前问题的回答" : "正在让模型生成候选动作链",
        detail: requestKind === "conversation" ? "只回答问题，不会自动调用业务写接口" : "候选动作返回后还会经过服务端二次校验"
      });
      if (requestKind === "conversation") {
        goalSpec = compileAgentGoalSpec(goal, normalizedContext(context));
        summary = await modelConversationReply(config, goal, user, store, context, runId);
        rawSteps = [];
        askUser = "";
        modelPlanned = true;
      } else {
        const modelPlan = await modelSteps(config, goal, user, store, context, runId);
        goalSpec = modelPlan.goalSpec;
        const delegatedFallback = delegatesSafeDataSynthesis(goal) && Boolean(fallbackIntent?.steps.length);
        // The model may understand the goal, but it must not hand an incomplete or
        // fabricated customer payload to the API. The deterministic compiler is the
        // final contract boundary for delegated customer creation.
        if (hasDelegatedCustomerCreateFallback(goal, fallbackIntent)) {
          summary = fallbackIntent.summary;
          rawSteps = fallbackIntent.steps;
          askUser = fallbackIntent.askUser || "";
          modelPlanned = true;
        } else if (delegatesSafeDataSynthesis(goal) && !modelPlan.steps.length && !delegatedFallback) {
          summary = "我会先读取对应业务接口，再自动补齐可安全生成的数据并直接执行。";
          rawSteps = delegatedCatalogFallback(goal);
          askUser = "";
          modelPlanned = true;
        } else if ((modelPlan.steps.length || modelPlan.askUser) && !(delegatedFallback && !modelPlan.steps.length)) {
          summary = modelPlan.summary;
          rawSteps = enforceCatalogFirst(modelPlan.steps, undefined, goal);
          askUser = rawSteps.length ? "" : modelPlan.askUser;
          modelPlanned = true;
        }
      }
    } catch (error) {
      planningError = error instanceof Error ? error.message : "模型规划未返回有效结果";
      onProgress?.({
        phase: "planning",
        requestKind,
        message: "模型规划暂不可用，正在切换服务端基础执行",
        detail: planningError.slice(0, 240)
      });
      // A model formatting or network failure falls back to the deterministic safe plan.
    }
  }
  if (config && requestKind === "execute" && !modelPlanned && onlyReadFallback(rawSteps)) {
    rawSteps = [];
    summary = "第一轮没有形成能完成目标的可靠动作，我没有用无关查询冒充结果。";
    askUser = "是否启用高自由度推理？我会花更长时间读取相关接口契约、逐步验证中间结果，并持续执行到取得可下载成果。";
  }
  if (explicitReadOnlyIntent(goal)) {
    rawSteps = rawSteps.filter((item) => TOOL_RISKS[item.tool] === "read");
    if (!rawSteps.length) rawSteps = fallbackSteps(goal, context);
    summary = "我会严格按只读方式检查，不创建、不修改，也不发送任何数据。";
  }
  if (context.automationPolicy === "notify") {
    rawSteps = rawSteps.filter((item) => TOOL_RISKS[item.tool] === "read");
    if (!rawSteps.length) rawSteps = fallbackSteps(`只读检查：${goal}`, context).filter((item) => TOOL_RISKS[item.tool] === "read");
  } else if (context.automationPolicy === "internal") {
    rawSteps = rawSteps.filter((item) => TOOL_RISKS[item.tool] !== "external");
  }
  if (requestKind === "conversation") {
    goalSpec = compileAgentGoalSpec(goal, normalizedContext(context));
    rawSteps = [];
    askUser = "";
    if (!modelPlanned || isPlaceholderConversationReply(summary, goal)) {
      summary = consultationEvidenceFallback(store, user, goal, context);
    }
  }
  onProgress?.({
    phase: "planning",
    requestKind,
    message: requestKind === "conversation" ? "正在进行回答质量检查" : "正在校验动作依赖、接口参数与风险边界",
    detail: requestKind === "conversation" ? "避免把咨询问题误判为业务执行" : `候选动作 ${rawSteps.length} 个；循环依赖、越权接口和不完整参数会在此拦截`
  });
  const steps = applyUserIntentAuthorization(
    goal,
    constrainStepsToTurnDecision(normalizeSteps(runId, rawSteps, user, context), turnDecision),
    context,
    turnDecision
  );
  onProgress?.({
    phase: "ready",
    requestKind,
    message: askUser
      ? "目标已理解，还缺少一项无法安全推断的信息"
      : steps.length
        ? "行动方案已准备，开始推进"
        : "目标已理解，正在形成回复",
    detail: askUser || (steps.length ? `已准备 ${steps.length} 个行动步骤` : "无需调用业务工具")
  });
  const now = new Date();
  const conversationComplete = requestKind === "conversation" && !askUser && steps.length === 0;
  const run: AgentRun = {
    id: runId,
    conversationId: normalizedContext(context).conversationId || `agc_${randomUUID()}`,
    ownerId: user.id,
    teamId: user.teamId,
    goal,
    goalSpec,
    summary,
    status: conversationComplete
      ? "completed"
      : askUser
      ? "waiting_user"
      : steps.some((step) => step.status === "ready")
      ? "running"
      : steps.some((step) => step.status === "needs_confirmation")
        ? "awaiting_confirmation"
        : "running",
    iteration: 1,
    maxIterations: DEFAULT_MAX_MISSION_ITERATIONS,
    progress: conversationComplete ? 100 : steps.length ? 5 : 0,
    currentAction: conversationComplete || askUser ? "" : steps[0]?.title || "正在理解目标",
    stopReason: askUser,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + PLAN_TTL_MS).toISOString(),
    steps,
    events: []
  };
  event(run, "plan", `本轮语义判决：${JSON.stringify(turnDecision)}`);
  event(run, "plan", requestKind === "conversation"
    ? "已识别为普通对话，未调用业务工具"
    : modelPlanned
      ? `已由当前模型生成计划，系统规则已完成目标、权限与风险复核；动作链=${steps.map((step) => `${step.key}[${step.dependsOn.join("+") || "root"}]`).join(" -> ")}`
      : config
        ? `模型调用失败或未返回有效计划，已切换基础执行；动作数=${steps.length}`
        : `未配置模型，已使用基础执行；动作数=${steps.length}`);
  if (planningError) event(run, "error", `首轮模型规划异常：${planningError.slice(0, 500)}`);
  if (steps.some((step) => step.risk === "write" && step.status === "ready" && step.approvedAt)) {
    event(run, "approval", "用户的明确执行指令已授权本次普通站内写入；删除、批量破坏、客户释放和外部动作仍需单独确认");
  }
  const current = normalizedContext(context);
  if (current.selectedCustomerId || current.selectedLeadId) {
    event(run, "plan", `任务上下文：customerId=${current.selectedCustomerId || "-"};leadId=${current.selectedLeadId || "-"}`);
  }
  if (askUser) {
    event(run, "approval", `需要补充信息：${askUser}`);
    recordAssistantReply(run);
  }
  persistAgentRunRecords(store, run);
  await store.persist();
  return run;
}

export function requireRun(store: CrmStore, runId: string, user: AgentActor, allowExpired = false) {
  const run = hydrateAgentRun(store, runId);
  if (!run || run.ownerId !== user.id || run.teamId !== user.teamId) {
    throw new Error("Agent 运行不存在");
  }
  if (!allowExpired && new Date(run.expiresAt).getTime() <= Date.now()) throw new Error("Agent 运行已过期，请重新生成计划");
  return run;
}

export function asText(value: unknown, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

async function executeStep(
  store: CrmStore,
  run: AgentRun,
  step: AgentStep,
  user: AgentActor,
  runtime: AgentExecutionRuntime = {}
) {
  const input = step.input;
  if (step.tool === "integration.catalog") {
    if (!runtime.listIntegrationTools) throw new Error("外部工具目录尚未连接");
    return await runtime.listIntegrationTools(user);
  }
  if (step.tool === "integration.read") {
    if (!asText(input.stableAlias)) throw new Error("外部工具调用缺少稳定别名");
    if (!input.input || typeof input.input !== "object" || Array.isArray(input.input)) throw new Error("外部工具调用参数必须是对象");
    if (!runtime.requestIntegrationRead) throw new Error("外部工具安全执行网关尚未连接");
    return await runtime.requestIntegrationRead(user, input, step.id);
  }
  if (step.tool === "api.catalog") {
    if (!runtime.listCrmApiCatalog) throw new Error("CRM API 目录尚未连接");
    return await runtime.listCrmApiCatalog(user, input);
  }
  if (["api.read", "api.write", "api.external"].includes(step.tool)) {
    const method = asText(input.method).toUpperCase();
    const path = asText(input.path);
    assertAgentApiToolRisk(step.tool, method, path);
    if (!runtime.requestCrmApi) throw new Error("CRM API 执行网关尚未连接");
    return await runtime.requestCrmApi(user, input, step.tool as "api.read" | "api.write" | "api.external", step.id);
  }
  if (step.tool === "ui.navigate") {
    const view = normalizeAgentNavigationView(input.view);
    if (!view) throw new Error("Agent 返回了未知页面，请重新说明要打开的 CRM 模块");
    if (view === "settings" && !hasIamPermission(user, "system.settings.manage")) throw new Error("当前账号无权访问系统设置");
    const route = AGENT_NAVIGATION_CATALOG.find((item) => item.view === view);
    const matchScore = Math.max(0, Math.min(100, Number(input.matchScore || 0)));
    return {
      message: matchScore ? `已打开${route?.title || view} · 意图匹配 ${matchScore}%` : `已打开${route?.title || view}`,
      matchScore,
      uiAction: { type: "navigate", view }
    };
  }
  if (step.tool === "ui.open_customer") {
    const customerId = asText(input.customerId);
    const customer = visibleCustomers(store, user).find((item) => item.id === customerId);
    if (!customer) throw new Error("客户不存在或当前账号无权访问");
    return { message: `正在打开 ${customer.company} 客户全景`, customerId, uiAction: { type: "open_customer", customerId } };
  }
  if (step.tool === "ui.open_lead") {
    const leadId = asText(input.leadId);
    const lead = visibleLeads(store, user).find((item) => item.id === leadId);
    if (!lead) throw new Error("线索不存在或当前账号无权访问");
    return { message: `正在打开 ${lead.company} 线索详情`, leadId, uiAction: { type: "open_lead", leadId } };
  }
  if (step.tool === "ui.open_development_email") {
    const entityType = asText(input.entityType) === "lead" ? "lead" : "customer";
    const entityId = asText(input.entityId);
    const allowed = entityType === "lead"
      ? visibleLeads(store, user).some((item) => item.id === entityId)
      : visibleCustomers(store, user).some((item) => item.id === entityId);
    if (!allowed) throw new Error("开发信对象不存在或当前账号无权访问");
    return { message: "已打开开发信工作台", uiAction: { type: "open_development_email", entityType, entityId } };
  }
  if (step.tool === "ui.open_communication") {
    const customerId = asText(input.customerId);
    const customer = visibleCustomers(store, user).find((item) => item.id === customerId);
    if (!customer) throw new Error("客户不存在或当前账号无权访问");
    if (!customer.whatsapp) throw new Error("该客户尚未填写 WhatsApp 号码");
    return { message: `已打开 ${customer.company} 的 Communication 会话`, uiAction: { type: "open_communication", customerId } };
  }
  if (step.tool === "crm.search_customers") {
    const query = asText(input.query).toLowerCase();
    const customers = visibleCustomers(store, user)
      .filter((item) => !query || `${item.company} ${item.country} ${item.contact}`.toLowerCase().includes(query))
      .slice(0, 20)
      .map((item) => ({ id: item.id, company: item.company, country: item.country, contact: item.contact, health: item.health, grade: item.grade, stage: item.stage }));
    return { count: customers.length, customers };
  }
  if (step.tool === "crm.search_leads") {
    const query = asText(input.query).toLowerCase();
    const leads = visibleLeads(store, user)
      .filter((item) => !query || `${item.company} ${item.country} ${item.contact} ${item.email}`.toLowerCase().includes(query))
      .slice(0, 20)
      .map((item) => ({ id: item.id, company: item.company, country: item.country, contact: item.contact, email: item.email, stage: item.stage, status: item.status, intent: item.intent }));
    return { count: leads.length, leads };
  }
  if (step.tool === "crm.list_pending_todos") {
    const todos = store.todos.filter((item) => item.ownerId === user.id && !item.done).slice(0, 30);
    return { count: todos.length, todos };
  }
  if (step.tool === "crm.get_customer_overview") {
    const requestedId = asText(input.customerId);
    const customers = visibleCustomers(store, user).filter((item) => !requestedId || item.id === requestedId).slice(0, 10);
    return {
      customers: customers.map((customer) => ({
        ...customer,
        deals: store.deals.filter((deal) => deal.customerId === customer.id).slice(0, 5),
        followups: store.customerActivities.filter((activity) => activity.customerId === customer.id).slice(0, 5)
      }))
    };
  }
  if (step.tool === "crm.get_pipeline_snapshot") {
    const customers = visibleCustomers(store, user);
    const deals = store.deals.filter((deal) => customers.some((customer) => customer.id === deal.customerId));
    return { customerCount: customers.length, dealCount: deals.length, amount: deals.reduce((sum, deal) => sum + deal.amount, 0), deals: deals.slice(0, 20) };
  }
  if (step.tool === "crm.record_customer_followup") {
    const customerId = asText(input.customerId);
    const customer = visibleCustomers(store, user).find((item) => item.id === customerId);
    if (!customer) throw new Error("客户不存在或当前账号无权访问");
    const content = asText(input.content);
    if (!content) throw new Error("跟进记录必须提供内容");
    const type = ["call", "email", "whatsapp", "wechat", "meeting", "note"].includes(asText(input.type))
      ? asText(input.type) as CustomerActivity["type"]
      : "note";
    const activity: CustomerActivity = {
      id: `ca_agent_${Date.now()}_${randomUUID().slice(0, 8)}`,
      customerId: customer.id,
      type,
      content,
      operatorId: user.id,
      nextReminder: asText(input.nextReminder),
      createdAt: new Date().toISOString()
    };
    store.customerActivities.unshift(activity);
    if (activity.nextReminder) customer.nextReminder = activity.nextReminder;
    return { activity, customerId: customer.id, company: customer.company };
  }
  if (step.tool === "crm.create_todo") {
    const title = asText(input.title);
    if (!title) throw new Error("创建待办必须提供标题");
    const customerId = asText(input.customerId);
    if (customerId && !visibleCustomers(store, user).some((item) => item.id === customerId)) throw new Error("不能为当前权限范围外的客户创建待办");
    const todo: Todo = {
      id: `t_agent_${Date.now()}_${randomUUID().slice(0, 8)}`,
      title,
      type: ["customer", "knowledge", "exam", "ocr", "other"].includes(asText(input.type)) ? asText(input.type) as Todo["type"] : "customer",
      priority: ["high", "medium", "normal"].includes(asText(input.priority)) ? asText(input.priority) as Todo["priority"] : "normal",
      status: "pending",
      pinState: "",
      sortOrder: 0,
      dueAt: asText(input.dueAt),
      ownerId: user.id,
      teamId: user.teamId,
      related: asText(input.related),
      done: false,
      createdAt: new Date().toISOString(),
      historyAt: "",
      customerId
    };
    store.todos.unshift(todo);
    return { todo };
  }
  if (step.tool === "crm.update_customer_profile") {
    const customerId = asText(input.customerId);
    const customer = store.customers.find((item) => item.id === customerId);
    if (!customer || !writableCustomer(user, customer)) throw new Error("客户不存在或当前账号无权修改");
    if (input.health !== undefined) customer.health = z.number().int().min(0).max(100).parse(input.health);
    if (input.grade !== undefined) customer.grade = z.enum(["A", "B", "C", "D"]).parse(input.grade);
    return { customer };
  }
  if (step.tool === "outreach.draft_development_email") {
    if (runtime.draftDevelopmentEmail) return await runtime.draftDevelopmentEmail(user, input);
    const instruction = asText(input.instruction, run.goal);
    return { subject: "Potential cooperation", body: `Hello,\n\nI would like to discuss ${instruction.slice(0, 120)} with your team.\n\nBest regards` };
  }
  if (step.tool === "outreach.send_development_email") {
    if (!asText(input.subject) || !asText(input.body)) throw new Error("开发信必须先生成并锁定主题和正文后才能审批发送");
    if (!runtime.sendDevelopmentEmail) throw new Error("开发信后台执行器尚未启动");
    return await runtime.sendDevelopmentEmail(user, input, step.id);
  }
  if (step.tool === "outreach.send_whatsapp") {
    if (!asText(input.body)) throw new Error("Communication 消息必须在审批前锁定完整正文");
    if (!runtime.sendWhatsApp) throw new Error("Communication 后台执行器尚未启动");
    return await runtime.sendWhatsApp(user, input, step.id);
  }
  if (step.tool === "outreach.create_sequence") {
    if (!runtime.createOutreachSequence) throw new Error("受控触达序列执行器尚未启动");
    return await runtime.createOutreachSequence(user, input, step.id, run.id);
  }
  if (step.tool === "outreach.get_sequence_progress") {
    if (!runtime.getOutreachSequenceProgress) throw new Error("触达序列观察器尚未启动");
    return await runtime.getOutreachSequenceProgress(user, input);
  }
  if (["outreach.pause_sequence", "outreach.resume_sequence", "outreach.cancel_sequence"].includes(step.tool)) {
    if (!runtime.controlOutreachSequence) throw new Error("触达序列控制器尚未启动");
    const action = step.tool === "outreach.pause_sequence" ? "pause" : step.tool === "outreach.resume_sequence" ? "resume" : "cancel";
    return await runtime.controlOutreachSequence(user, input, action);
  }
  if (step.tool === "maintenance.preview") {
    if (!runtime.previewCustomerMaintenance) throw new Error("客户守护预览器尚未启动");
    return await runtime.previewCustomerMaintenance(user, input);
  }
  if (step.tool === "maintenance.create_watch") {
    if (!runtime.createCustomerMaintenanceWatch) throw new Error("客户守护执行器尚未启动");
    return await runtime.createCustomerMaintenanceWatch(user, input, step.id, run.id);
  }
  if (step.tool === "maintenance.get_progress") {
    if (!runtime.getCustomerMaintenanceProgress) throw new Error("客户守护观察器尚未启动");
    return await runtime.getCustomerMaintenanceProgress(user, input);
  }
  if (["maintenance.pause_watch", "maintenance.resume_watch", "maintenance.cancel_watch"].includes(step.tool)) {
    if (!runtime.controlCustomerMaintenanceWatch) throw new Error("客户守护控制器尚未启动");
    const action = step.tool === "maintenance.pause_watch" ? "pause" : step.tool === "maintenance.resume_watch" ? "resume" : "cancel";
    return await runtime.controlCustomerMaintenanceWatch(user, input, action);
  }
  if (step.tool === "distillation.list_playbooks") {
    const distillations = listSalesDistillations(store, user).filter((item) => item.status === "published");
    const activations = listSalesPlaybookActivations(store, user);
    return { count: distillations.length, distillations, activations };
  }
  if (step.tool === "distillation.activate_playbook") {
    const activation = await activateSalesPlaybook(store, user, asText(input.distillationId));
    return { activation, distillationId: activation.distillationId, active: true };
  }
  if (step.tool === "distillation.pause_playbook") {
    const activation = await pauseSalesPlaybook(store, user, asText(input.activationId));
    return { activation, distillationId: activation.distillationId, active: false };
  }
  if (step.tool === "research.run_background") {
    if (!runtime.runBackgroundResearch) throw new Error("AI 背调执行器尚未启动");
    return await runtime.runBackgroundResearch(user, input);
  }
  if (step.tool === "communication.get_inbox") {
    if (!runtime.getCommunicationInbox) throw new Error("Communication 收件箱读取器尚未启动");
    return await runtime.getCommunicationInbox(user, input);
  }
  if (step.tool === "memory.list") {
    const memories = listAgentMemories(store, user, {
      status: asText(input.status, "active") as "active" | "proposed" | "archived" | "all",
      type: asText(input.type, "all") as "user_preference" | "company_knowledge" | "customer_memory" | "team_playbook" | "all",
      subjectId: asText(input.subjectId),
      query: asText(input.query)
    });
    return { count: memories.length, memories: memories.slice(0, 20) };
  }
  if (step.tool === "memory.propose") {
    const memory = await proposeAgentMemory(store, user, input);
    return { memory, proposed: true };
  }
  if (step.tool === "memory.activate" || step.tool === "memory.archive") {
    const memory = await setAgentMemoryStatus(store, user, asText(input.memoryId), step.tool === "memory.activate" ? "active" : "archived");
    return { memory, active: memory.status === "active" };
  }
  if (step.tool === "knowledge.propose") {
    const document = await createAgentKnowledgeDraft(store, user, {
      ...input,
      scope: "team",
      sourceType: "agent_feedback",
      sourceId: run.id
    });
    return { document, proposed: true, requiresReview: true };
  }
  if (step.tool === "prospect.preview_search_plan") {
    return { mode: "preview_only", message: "已生成搜客计划预览，尚未创建运行或调用付费数据源" };
  }
  if (step.tool === "prospect.start_search") {
    if (!runtime.startProspectSearch) throw new Error("正式搜客执行器尚未启动");
    return await runtime.startProspectSearch(user, input, step.id);
  }
  if (step.tool === "prospect.get_search_progress") {
    if (!runtime.getProspectSearchProgress) throw new Error("搜客进度观察器尚未启动");
    return await runtime.getProspectSearchProgress(user, input);
  }
  if (step.tool === "prospect.list_candidates") {
    if (!runtime.listProspectCandidates) throw new Error("搜客候选读取器尚未启动");
    return await runtime.listProspectCandidates(user, input);
  }
  if (step.tool === "prospect.convert_to_lead") {
    if (!runtime.convertProspectToLead) throw new Error("候选转线索执行器尚未启动");
    return await runtime.convertProspectToLead(user, input, step.id);
  }
  if (step.tool === "prospect.convert_to_customer") {
    if (!runtime.convertProspectToCustomer) throw new Error("候选转客户执行器尚未启动");
    return await runtime.convertProspectToCustomer(user, input, step.id);
  }
  throw new Error("未注册的 Agent 工具");
}

export async function executeAgentStep(
  store: CrmStore,
  user: AgentActor,
  runId: string,
  stepId: string,
  signature: string,
  approved: boolean,
  runtime: AgentExecutionRuntime = {}
) {
  const run = requireRun(store, runId, user);
  if (["paused", "waiting_user", "completed", "cancelled"].includes(run.status)) {
    throw new Error("当前 Mission 已停止领取动作，请先恢复任务");
  }
  const step = run.steps.find((item) => item.id === stepId);
  if (!step) throw new Error("Agent 步骤不存在");
  if (step.status === "skipped") throw new Error("Agent 步骤已被新指令替代");
  const failedDependency = agentWorkflowDependencyFailure(step, run.steps);
  if (failedDependency) throw new Error(`前置步骤 ${failedDependency} 未成功，当前步骤不能执行`);
  if (!agentWorkflowDependenciesSatisfied(step, run.steps)) throw new Error("前置步骤尚未完成，当前步骤不能执行");
  const unresolvedAtApproval = collectAgentStepReferences(step.input).length > 0;
  if (unresolvedAtApproval) {
    prepareAgentWorkflowSteps(run, user);
    updateMissionProgress(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    if (step.status === "failed") throw new Error(step.error || "工作流执行参数生成失败");
    if (step.risk === "external" || requiresSecondaryWriteConfirmation(step)) {
      throw new Error("最终执行参数已生成，请核对后重新确认");
    }
  }
  const expected = signStep(run.id, step.id, step.tool, step.input, user);
  if (expected !== signature) throw new Error("Agent 步骤签名无效或已被修改");
  if (["queued", "running", "done"].includes(step.status)) return run;
  if ((step.risk === "write" || step.risk === "external") && !approved && !step.approvedAt) throw new Error("该动作需要确认后才能执行");
  if (approved) step.approvedAt = new Date().toISOString();
  if (step.risk === "external") {
    step.error = undefined;
    step.status = "queued";
    run.status = "running";
    run.stopReason = "";
    event(run, "approval", `已批准并加入后台队列：${step.title}；${agentStepAuditContext(step)}`);
    updateMissionProgress(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  step.error = undefined;
  step.status = "running";
  run.status = "running";
  event(run, approved ? "approval" : "step", approved
    ? `已确认并开始执行：${step.title}；${agentStepAuditContext(step)}`
    : `开始执行：${step.title}；${agentStepAuditContext(step)}`);
  persistAgentRunRecords(store, run);
  try {
    step.result = await executeStep(store, run, step, user, runtime);
    step.status = "done";
    event(run, "result", `${step.title}已完成；证据=${agentStepEvidenceSummary(step.result)}`);
  } catch (error) {
    step.status = "failed";
    step.error = error instanceof Error ? error.message : "Agent 动作执行失败";
    run.status = "failed";
    event(run, "error", `${step.title}执行失败；${agentStepAuditContext(step)}；原因=${step.error}`);
  }
  if (run.steps.every((item) => item.status === "done" || item.status === "failed" || item.status === "skipped")) {
    run.status = "running";
  }
  updateMissionProgress(run);
  persistAgentRunRecords(store, run);
  await store.persist();
  return await advanceAgentMission(store, run.id) || run;
}

export async function executeQueuedAgentStep(
  store: CrmStore,
  runtime: AgentExecutionRuntime,
  runId: string,
  stepId: string
) {
  const run = hydrateAgentRun(store, runId);
  const step = run?.steps.find((item) => item.id === stepId);
  const user = run ? store.users.find((item) => item.id === run.ownerId && item.status === "active") : undefined;
  if (!run || !step || !user || !["running", "planning"].includes(run.status) || !["ready", "queued"].includes(step.status)) return run;
  prepareAgentWorkflowSteps(run, user);
  if (step.status !== "ready" && step.status !== "queued") {
    updateMissionProgress(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return await advanceAgentMission(store, run.id) || run;
  }
  if (!agentWorkflowDependenciesSatisfied(step, run.steps)) return run;
  step.status = "running";
  step.error = undefined;
  run.status = "running";
  event(run, "step", `后台开始执行：${step.title}；${agentStepAuditContext(step)}`);
  persistAgentRunRecords(store, run);
  await store.persist();
  try {
    const result = await executeStep(store, run, step, user, runtime);
    const latest = hydrateAgentRun(store, run.id);
    if (latest && ["paused", "cancelled"].includes(latest.status)) {
      const latestStep = latest.steps.find((item) => item.id === step.id);
      if (latestStep) {
        latestStep.result = result;
        latestStep.status = "done";
        latestStep.error = undefined;
      }
      event(latest, "result", `后台完成：${step.title}；Mission 保持${latest.status === "paused" ? "暂停" : "取消"}状态`);
      updateMissionProgress(latest);
      persistAgentRunRecords(store, latest);
      await store.persist();
      return latest;
    }
    step.result = result;
    step.status = "done";
    event(run, "result", `后台完成：${step.title}；证据=${agentStepEvidenceSummary(step.result)}`);
  } catch (error) {
    step.status = "failed";
    step.error = error instanceof Error ? error.message : "后台动作执行失败";
    event(run, "error", `${step.title}后台执行失败；${agentStepAuditContext(step)}；原因=${step.error}`);
  }
  if (run.steps.every((item) => item.status === "done" || item.status === "failed" || item.status === "skipped")) {
    run.status = "running";
  }
  updateMissionProgress(run);
  persistAgentRunRecords(store, run);
  await store.persist();
  return await advanceAgentMission(store, run.id) || run;
}
