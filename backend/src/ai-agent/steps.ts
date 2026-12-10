// 步骤约束、意图授权、归一化、任务引导
import { TOOL_RISKS, agentMissionContextSnapshots, modelStepSchema, resolveAgentTurnDecision, selectedModel, signStep } from "./catalog.js";
import { fallbackSteps, fallbackSummary, modelSteps } from "./conversation.js";
import { asText } from "./execute.js";
import { deterministicBusinessWriteIntent, deterministicNavigationIntent, hasDelegatedCustomerCreateFallback } from "./intent.js";
import { delegatedCatalogFallback, delegatesSafeDataSynthesis, explicitExecutionIntent, explicitReadOnlyIntent, normalizeAgentNavigationView, normalizedContext } from "./navigation.js";
import { event, persistAgentRunRecords, recordAssistantReply, updateMissionProgress } from "./run.js";
import { AgentActor, AgentPlanContext, AgentRun, AgentStep } from "./types.js";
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

const GENERIC_API_TOOLS = new Set(["api.read", "api.write", "api.external"]);

function apiTemplateMatches(template: string, actual: string) {
  const expected = template.split("/").filter(Boolean);
  const received = actual.split("/").filter(Boolean);
  return expected.length === received.length && expected.every((part, index) =>
    part === received[index] || part.startsWith(":") || /^\{[^{}]+\}$/u.test(part));
}

function catalogContainsApiStep(run: AgentRun | undefined, step: z.infer<typeof modelStepSchema>) {
  if (!run) return false;
  const method = asText(step.input.method).toUpperCase();
  const path = asText(step.input.path);
  if (!method || !path) return false;
  return run.steps.some((candidate) => {
    if (candidate.tool !== "api.catalog" || candidate.status !== "done") return false;
    const routes = candidate.result?.routes;
    return Array.isArray(routes) && routes.some((route) => {
      if (!route || typeof route !== "object") return false;
      const item = route as Record<string, unknown>;
      return item.executable !== false
        && asText(item.method).toUpperCase() === method
        && apiTemplateMatches(asText(item.path), path);
    });
  });
}

function apiCatalogQuery(step: z.infer<typeof modelStepSchema>, goal: string) {
  const path = asText(step.input.path);
  const segment = path.split("/").filter(Boolean)[1] || "";
  if (segment) return segment;
  if (/(客户)/u.test(goal)) return "customers";
  if (/(线索)/u.test(goal)) return "leads";
  if (/(商机)/u.test(goal)) return "deals";
  if (/(待办|任务)/u.test(goal)) return "todos";
  if (/(备忘)/u.test(goal)) return "memos";
  return "";
}

export function enforceCatalogFirst(steps: Array<z.infer<typeof modelStepSchema>>, run: AgentRun | undefined, goal: string) {
  const unresolved = steps.filter((step) => GENERIC_API_TOOLS.has(step.tool) && !catalogContainsApiStep(run, step));
  if (!unresolved.length) return steps;
  const existingCatalogs = steps.filter((step) => step.tool === "api.catalog");
  if (existingCatalogs.length) return existingCatalogs;
  const seen = new Set<string>();
  return unresolved.flatMap((step) => {
    const query = apiCatalogQuery(step, goal);
    const method = asText(step.input.method).toUpperCase();
    const key = `${query}:${method}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ tool: "api.catalog", title: `读取${query || "业务"}接口契约`, input: { query, method, limit: 30 } }];
  });
}

function requestedCreatePath(goal: string) {
  if (!/(?:新增|新建|创建|生成|录入|添加|加|建|做|写)/u.test(goal) || explicitReadOnlyIntent(goal)) return "";
  if (/(?:单据|PI|CI|形式发票|商业发票|proforma\s*invoice|commercial\s*invoice)/iu.test(goal)) return "/api/trade-documents";
  if (/客户/u.test(goal)) return "/api/customers";
  if (/线索/u.test(goal)) return "/api/leads";
  if (/商机/u.test(goal)) return "/api/deals";
  if (/(待办|任务)/u.test(goal)) return "/api/todos";
  if (/(备忘|备忘录)/u.test(goal)) return "/api/memos";
  return "";
}

function hasCreateCompletionEvidence(run: AgentRun, path: string) {
  const resultKey = path === "/api/customers" ? "customer"
    : path === "/api/leads" ? "lead"
      : path === "/api/deals" ? "deal"
        : path === "/api/trade-documents" ? "document"
        : path === "/api/todos" ? "todo"
          : path === "/api/memos" ? "memo"
            : "";
  return run.steps.some((step) => {
    if (step.tool !== "api.write" || step.status !== "done" || asText(step.input.method).toUpperCase() !== "POST" || asText(step.input.path) !== path) return false;
    const data = step.result?.data;
    const entity = data && typeof data === "object" ? (data as Record<string, unknown>)[resultKey] : undefined;
    return Boolean(entity && typeof entity === "object" && asText((entity as Record<string, unknown>).id));
  });
}

export function requiresSecondaryWriteConfirmation(step: AgentStep) {
  if (step.tool !== "api.write") return false;
  const method = asText(step.input.method).toUpperCase();
  const path = asText(step.input.path).toLowerCase();
  if (method === "DELETE") return true;
  return /(bulk|batch|\/permanent$|\/release$|\/lost$)/u.test(path);
}

export function constrainStepsToTurnDecision(steps: AgentStep[], decision: AgentTurnDecision) {
  if (["chat", "explain", "cancel"].includes(decision.speechAct)) return [];
  if (decision.speechAct === "query_data") return steps.filter((step) => step.risk === "read");
  if (decision.speechAct === "navigate") return steps.filter((step) => step.tool.startsWith("ui."));
  if (!decision.writeAuthorized) return steps.filter((step) => step.risk === "read" || step.risk === "draft");
  return steps;
}

export function applyUserIntentAuthorization(
  goal: string,
  steps: AgentStep[],
  context: AgentPlanContext = {},
  decision?: AgentTurnDecision
) {
  const turnAuthorized = decision ? decision.writeAuthorized : explicitExecutionIntent(goal);
  if (context.automationPolicy || !turnAuthorized) return steps;
  for (const step of steps) {
    if (step.risk !== "write" || requiresSecondaryWriteConfirmation(step)) continue;
    step.status = "ready";
    step.approvedAt = new Date().toISOString();
  }
  return steps;
}

export function normalizeSteps(
  runId: string,
  rawSteps: Array<z.infer<typeof modelStepSchema>>,
  user: AgentActor,
  context: AgentPlanContext = {},
  existingSteps: AgentStep[] = []
) {
  const current = normalizedContext(context);
  const filtered = rawSteps.filter((item) => TOOL_RISKS[item.tool]);
  const existingKeys = new Set(existingSteps.map((step) => step.key));
  const plannedKeys = new Set<string>();
  const keyed = filtered.map((item, index) => {
    const fallbackBase = normalizeAgentWorkflowKey(item.tool.replace(/\./gu, "_"), `step_${index + 1}`);
    if (item.key) {
      const key = normalizeAgentWorkflowKey(item.key, fallbackBase);
      if (existingKeys.has(key) || plannedKeys.has(key)) throw new Error(`Agent 工作流步骤 key 重复：${key}`);
      plannedKeys.add(key);
      return { item, key };
    }
    let key = fallbackBase;
    let suffix = 2;
    while (existingKeys.has(key) || plannedKeys.has(key)) {
      key = normalizeAgentWorkflowKey(`${fallbackBase}_${suffix}`, `step_${index + 1}_${suffix}`);
      suffix += 1;
    }
    plannedKeys.add(key);
    return { item, key };
  });
  const steps = keyed.map(({ item, key }) => {
      const id = `step_${randomUUID()}`;
      let tool = item.tool;
      const input = { ...item.input };
      if (tool === "outreach.send_development_email" && (!asText(input.subject) || !asText(input.body))) {
        tool = "outreach.draft_development_email";
        input.prepareForSend = true;
      }
      if (tool === "outreach.send_whatsapp" && !asText(input.body)) {
        input.body = "Hello, I would like to follow up regarding potential cooperation. Would you be available for a brief conversation this week?";
      }
      if (tool === "ui.navigate") {
        const view = normalizeAgentNavigationView(input.view);
        if (view) input.view = view;
      }
      const risk = TOOL_RISKS[tool];
      if (["ui.open_customer", "ui.open_communication", "crm.get_customer_overview", "crm.record_customer_followup", "crm.update_customer_profile", "outreach.send_whatsapp"].includes(tool)
        && !asText(input.customerId) && current.selectedCustomerId) input.customerId = current.selectedCustomerId;
      if (tool === "ui.open_lead" && !asText(input.leadId) && current.selectedLeadId) input.leadId = current.selectedLeadId;
      if (["ui.open_development_email", "outreach.draft_development_email", "outreach.send_development_email"].includes(tool)) {
        if (!asText(input.entityId)) input.entityId = current.selectedLeadId || current.selectedCustomerId;
        if (!asText(input.entityType)) input.entityType = current.selectedLeadId ? "lead" : "customer";
      }
      if (tool === "outreach.create_sequence") {
        if (!asText(input.entityId)) input.entityId = current.selectedLeadId || current.selectedCustomerId;
        if (!asText(input.entityType)) input.entityType = current.selectedLeadId ? "lead" : "customer";
      }
      if (tool === "research.run_background") {
        if (!asText(input.entityId)) input.entityId = current.selectedLeadId || current.selectedCustomerId;
        if (!asText(input.entityType)) input.entityType = current.selectedLeadId ? "lead" : "customer";
      }
      return {
        id,
        key,
        dependsOn: [...new Set([...(item.dependsOn || []), ...collectAgentStepReferences(input)])],
        tool,
        risk,
        status: risk === "write" || risk === "external" ? "needs_confirmation" as const : "ready" as const,
        title: item.title,
        input,
        signature: signStep(runId, id, tool, input, user)
      };
    });
  validateAgentWorkflowGraph(steps, existingSteps.map((step) => step.key));
  return steps;
}

export function inferredContextFromRun(run: AgentRun): AgentPlanContext {
  const inputs = [...run.steps].reverse().map((item) => item.input);
  const storedContext = [...run.events].reverse().find((item) => item.message.startsWith("任务上下文："))?.message || "";
  const storedCustomerId = storedContext.match(/customerId=([^;\s]+)/u)?.[1] || "";
  const storedLeadId = storedContext.match(/leadId=([^;\s]+)/u)?.[1] || "";
  const selectedCustomerId = inputs.map((input) => asText(input.customerId)).find(Boolean)
    || inputs.filter((input) => asText(input.entityType) === "customer").map((input) => asText(input.entityId)).find(Boolean);
  const selectedLeadId = inputs.map((input) => asText(input.leadId)).find(Boolean)
    || inputs.filter((input) => asText(input.entityType) === "lead").map((input) => asText(input.entityId)).find(Boolean);
  return {
    conversationId: run.conversationId,
    activeView: run.goalSpec?.pageContext.activeView,
    selectedCustomerId: selectedCustomerId || storedCustomerId || run.goalSpec?.pageContext.selectedCustomerId,
    selectedDealId: run.goalSpec?.pageContext.selectedDealId,
    selectedLeadId: selectedLeadId || storedLeadId || run.goalSpec?.pageContext.selectedLeadId,
    selectedCustomerIds: run.goalSpec?.pageContext.selectedCustomerIds
  };
}

export function pendingSteerEvent(run: AgentRun) {
  const applied = new Set(run.events
    .filter((item) => item.message.startsWith("已应用改令："))
    .map((item) => item.message.slice("已应用改令：".length)));
  return [...run.events].reverse().find((item) => item.message.startsWith("用户改令：") && !applied.has(item.id));
}

function latestTurnDecisionFromRun(run: AgentRun) {
  const message = [...run.events].reverse().find((item) => item.message.startsWith("本轮语义判决："))?.message;
  if (!message) return undefined;
  try {
    return finalizeAgentTurnDecision("", [], JSON.parse(message.slice("本轮语义判决：".length)));
  } catch {
    return undefined;
  }
}

export async function applyPendingMissionSteer(
  store: CrmStore,
  run: AgentRun,
  user: User,
  suppliedTurnDecision?: AgentTurnDecision
) {
  const steer = pendingSteerEvent(run);
  if (!steer || run.steps.some((item) => item.status === "running")) return run;
  const instruction = steer.message.slice("用户改令：".length);
  const turnDecision = suppliedTurnDecision
    || latestTurnDecisionFromRun(run)
    || await resolveAgentTurnDecision(store, user, instruction, agentMissionContextSnapshots([run]));
  const context = inferredContextFromRun(run);
  const combinedGoal = `${run.goal}\n最新用户指令：${instruction}`;
  let goalSpec = compileAgentGoalSpec(combinedGoal, context);
  const config = selectedModel(store, user);
  const fallbackIntent = deterministicBusinessWriteIntent(store, user, combinedGoal, context)
    || deterministicNavigationIntent(combinedGoal, context);
  let rawSteps = fallbackIntent?.steps || fallbackSteps(combinedGoal, context);
  let summary = fallbackIntent?.summary || fallbackSummary(instruction, rawSteps);
  let askUser = fallbackIntent?.askUser || "";
  if (config) {
    try {
      const modelPlan = await modelSteps(config, combinedGoal, user, store, context, run.id, run.steps);
      goalSpec = modelPlan.goalSpec;
      const delegatedFallback = delegatesSafeDataSynthesis(combinedGoal) && Boolean(fallbackIntent?.steps.length);
      if (hasDelegatedCustomerCreateFallback(combinedGoal, fallbackIntent)) {
        summary = fallbackIntent.summary;
        rawSteps = fallbackIntent.steps;
        askUser = fallbackIntent.askUser || "";
      } else if (delegatesSafeDataSynthesis(combinedGoal) && !modelPlan.steps.length && !delegatedFallback) {
        summary = "我会先读取对应业务接口，再自动补齐可安全生成的数据并直接执行。";
        rawSteps = delegatedCatalogFallback(combinedGoal);
        askUser = "";
      } else if ((modelPlan.steps.length || modelPlan.askUser) && !(delegatedFallback && !modelPlan.steps.length)) {
        summary = modelPlan.summary;
        rawSteps = enforceCatalogFirst(modelPlan.steps, run, combinedGoal);
        askUser = rawSteps.length ? "" : modelPlan.askUser;
      }
    } catch {
      // Keep the deterministic revision when model replanning is unavailable.
    }
  }
  if (explicitReadOnlyIntent(instruction)) {
    rawSteps = rawSteps.filter((item) => TOOL_RISKS[item.tool] === "read");
    if (!rawSteps.length) rawSteps = fallbackSteps(instruction, context);
    summary = "已按最新指令切换为只读执行，不创建、不修改，也不发送任何数据。";
  }
  const replacementSteps = applyUserIntentAuthorization(
    instruction,
    constrainStepsToTurnDecision(normalizeSteps(run.id, rawSteps, user, context, run.steps), turnDecision),
    context,
    turnDecision
  );
  run.steps.forEach((item) => {
    if (["ready", "needs_confirmation", "queued"].includes(item.status)) {
      item.status = "skipped";
      item.error = "已被用户的新指令替代";
      item.approvedAt = undefined;
    }
  });
  run.steps.push(...replacementSteps);
  run.iteration = Math.min(run.maxIterations, run.iteration + 1);
  run.summary = summary;
  run.goalSpec = goalSpec;
  run.progress = Math.max(5, Math.min(85, run.progress));
  run.status = askUser ? "waiting_user" : replacementSteps.some((item) => item.status === "ready") ? "running" : "awaiting_confirmation";
  run.currentAction = askUser ? "" : replacementSteps[0]?.title || "正在按最新指令重规划";
  run.stopReason = askUser || (run.status === "awaiting_confirmation" ? "等待用户批准修改后的动作" : "");
  event(run, "plan", `已应用改令：${steer.id}`);
  event(run, askUser ? "approval" : "plan", askUser ? `需要补充信息：${askUser}` : `已按最新指令生成第 ${run.iteration} 轮行动，共 ${replacementSteps.length} 步`);
  if (askUser) recordAssistantReply(run);
  updateMissionProgress(run);
  persistAgentRunRecords(store, run);
  await store.persist();
  return run;
}
