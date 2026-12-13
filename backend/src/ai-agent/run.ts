// 运行记录水合/持久化、进度、模型评估
import { missionEvaluationSchema, modelStepSchema, signStep, skillAwareToolGuidance } from "./catalog.js";
import { asText } from "./execute.js";
import { DeterministicBusinessIntent, canAgentApproveTradeDocuments, deterministicBusinessWriteIntent } from "./intent.js";
import { applyUserIntentAuthorization, inferredContextFromRun, normalizeSteps, requiresSecondaryWriteConfirmation } from "./steps.js";
import { AgentActor, AgentRun, AgentStep, AgentStepStatus } from "./types.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { z } from "zod";
import { callGovernedAgentModel } from "../agent-model-governance.js";
import { extractJsonObject } from "../ai-model-runtime.js";
import {
  agentGoalModelPatchSchema,
  compileAgentGoalSpec,
  requiresDocumentFile,
  type AgentGoalSpec
} from "../agent-goal.js";
import { verifyAgentMissionOutcome } from "../agent-mission-verifier.js";
import { decideAgentStepRecovery } from "../agent-recovery.js";
import {
  agentWorkflowDependenciesSatisfied,
  agentWorkflowDependencyFailure,
  collectAgentStepReferences,
  normalizeAgentWorkflowKey,
  resolveAgentWorkflowInput,
  validateAgentWorkflowGraph
} from "../agent-workflow.js";
import {
  agentSkillToolRefs,
  compileAgentConsultationEnvelope,
  compileAgentSkillEnvelope
} from "../agent-skills.js";
import { activeSalesPlaybookContext, activateSalesPlaybook, listSalesDistillations, listSalesPlaybookActivations, pauseSalesPlaybook } from "../sales-distillation.js";
import { listAgentMemories, proposeAgentMemory, retrieveRelevantAgentMemories, setAgentMemoryStatus } from "../agent-memory.js";
import { compileAgentKnowledgeEnvelope, createAgentKnowledgeDraft } from "../agent-knowledge.js";
import type { CrmStore } from "../store.js";
import type { AgentMissionCheckpointRecord, AgentRunEventRecord, AgentRunRecord, AgentRunStatus, AgentRunStepRecord, AiModelConfig, Customer, CustomerActivity, Lead, SessionUser, Todo, User } from "../types.js";

export function hydrateAgentRun(store: CrmStore, runId: string): AgentRun | undefined {
  const record = store.agentRuns.find((item) => item.id === runId);
  if (!record) return undefined;
  return {
    ...record,
    iteration: record.iteration || 1,
    maxIterations: record.maxIterations || 6,
    progress: record.progress || 0,
    currentAction: record.currentAction || "",
    stopReason: record.stopReason || "",
    updatedAt: record.updatedAt || record.createdAt,
    steps: store.agentRunSteps
      .filter((item) => item.runId === runId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((item) => ({
        id: item.id,
        key: item.key || item.id,
        dependsOn: item.dependsOn || [],
        tool: item.tool,
        risk: item.risk,
        status: item.status,
        title: item.title,
        input: item.input,
        result: item.result,
        error: item.error,
        signature: item.signature,
        approvedAt: item.approvedAt
      })),
    events: store.agentRunEvents
      .filter((item) => item.runId === runId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map((item) => ({ id: item.id, type: item.type, message: item.message, createdAt: item.createdAt }))
  };
}

export function persistAgentRunRecords(store: CrmStore, run: AgentRun) {
  const storedSteps = new Map(store.agentRunSteps.filter((item) => item.runId === run.id).map((item) => [item.id, item]));
  run.steps.forEach((item) => {
    if (storedSteps.get(item.id)?.status === "skipped" && item.status !== "done" && item.status !== "running") {
      item.status = "skipped";
      item.error = storedSteps.get(item.id)?.error || "已被用户的新指令替代";
      item.approvedAt = undefined;
    }
  });
  const eventIds = new Set(run.events.map((item) => item.id));
  const concurrentEvents = store.agentRunEvents.filter((item) => item.runId === run.id && !eventIds.has(item.id));
  if (concurrentEvents.length) {
    run.events.push(...concurrentEvents.map((item) => ({ id: item.id, type: item.type, message: item.message, createdAt: item.createdAt })));
    run.events.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }
  const runRecord: AgentRunRecord = {
    id: run.id,
    conversationId: run.conversationId,
    ownerId: run.ownerId,
    teamId: run.teamId,
    goal: run.goal,
    goalSpec: run.goalSpec,
    summary: run.summary,
    status: run.status,
    iteration: run.iteration,
    maxIterations: run.maxIterations,
    progress: run.progress,
    currentAction: run.currentAction,
    stopReason: run.stopReason,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    expiresAt: run.expiresAt
  };
  const runIndex = store.agentRuns.findIndex((item) => item.id === run.id);
  if (runIndex >= 0) store.agentRuns[runIndex] = runRecord;
  else store.agentRuns.unshift(runRecord);
  store.agentRunSteps = store.agentRunSteps.filter((item) => item.runId !== run.id);
  store.agentRunSteps.push(...run.steps.map((step, index): AgentRunStepRecord => ({
    id: step.id,
    key: step.key || step.id,
    dependsOn: step.dependsOn || [],
    runId: run.id,
    ownerId: run.ownerId,
    teamId: run.teamId,
    tool: step.tool,
    risk: step.risk,
    status: step.status,
    title: step.title,
    input: step.input,
    result: step.result,
    error: step.error,
    signature: step.signature,
    approvedAt: step.approvedAt,
    createdAt: new Date(new Date(run.createdAt).getTime() + index).toISOString(),
    updatedAt: new Date().toISOString()
  })));
  store.agentRunEvents = store.agentRunEvents.filter((item) => item.runId !== run.id);
  store.agentRunEvents.push(...run.events.map((item): AgentRunEventRecord => ({
    id: item.id,
    runId: run.id,
    ownerId: run.ownerId,
    teamId: run.teamId,
    type: item.type,
    message: item.message,
    createdAt: item.createdAt
  })));
  const steps = store.agentRunSteps.filter((item) => item.runId === run.id);
  const events = store.agentRunEvents.filter((item) => item.runId === run.id);
  const stateHash = createHash("sha256").update(JSON.stringify({ run: runRecord, steps, eventIds: events.map((item) => item.id) })).digest("hex");
  const latestCheckpoint = store.agentMissionCheckpoints
    .filter((item) => item.runId === run.id)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  if (latestCheckpoint?.stateHash !== stateHash) {
    const latestCheckpointTime = store.agentMissionCheckpoints
      .filter((item) => item.runId === run.id)
      .reduce((latest, item) => Math.max(latest, new Date(item.createdAt).getTime()), 0);
    const checkpointTime = Math.max(Date.now(), latestCheckpointTime + 1);
    const checkpoint: AgentMissionCheckpointRecord = {
      id: `agcp_${randomUUID()}`,
      runId: run.id,
      ownerId: run.ownerId,
      teamId: run.teamId,
      iteration: run.iteration,
      status: run.status,
      reason: run.events[run.events.length - 1]?.message.slice(0, 240) || run.currentAction || "Mission 状态更新",
      stateHash,
      snapshot: { run: structuredClone(runRecord), steps: structuredClone(steps), events: structuredClone(events) },
      createdAt: new Date(checkpointTime).toISOString()
    };
    store.agentMissionCheckpoints.push(checkpoint);
    const retained = store.agentMissionCheckpoints
      .filter((item) => item.runId === run.id)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 80);
    const retainedIds = new Set(retained.map((item) => item.id));
    store.agentMissionCheckpoints = store.agentMissionCheckpoints.filter((item) => item.runId !== run.id || retainedIds.has(item.id));
  }
}

export function event(run: AgentRun, type: AgentRun["events"][number]["type"], message: string) {
  const entry = { id: `age_${randomUUID()}`, type, message, createdAt: new Date().toISOString() };
  run.events.push(entry);
  run.updatedAt = new Date().toISOString();
  return entry;
}

export function prepareAgentWorkflowSteps(run: AgentRun, user: AgentActor) {
  let changed = false;
  const activeStatuses: AgentStepStatus[] = ["ready", "queued", "needs_confirmation"];
  for (const step of run.steps.filter((item) => activeStatuses.includes(item.status))) {
    if (!agentWorkflowDependenciesSatisfied(step, run.steps)) continue;
    if (!collectAgentStepReferences(step.input).length) continue;
    try {
      step.input = resolveAgentWorkflowInput(step.input, run.steps) as Record<string, unknown>;
      step.signature = signStep(run.id, step.id, step.tool, step.input, user);
      if (step.risk === "external" || requiresSecondaryWriteConfirmation(step)) step.approvedAt = undefined;
      event(run, "step", `${step.title}已使用真实前置结果生成最终执行参数`);
    } catch (error) {
      step.status = "failed";
      step.error = error instanceof Error ? error.message : "工作流结果引用解析失败";
      step.approvedAt = undefined;
      event(run, "error", `${step.title}无法生成执行参数：${step.error}`);
    }
    changed = true;
  }
  return changed;
}

export function propagateAgentWorkflowDependencyFailures(run: AgentRun) {
  let changed = false;
  const activeStatuses: AgentStepStatus[] = ["ready", "queued", "needs_confirmation"];
  for (const step of run.steps.filter((item) => activeStatuses.includes(item.status))) {
    const failedDependency = agentWorkflowDependencyFailure(step, run.steps);
    if (!failedDependency) continue;
    step.status = "skipped";
    step.error = `前置步骤 ${failedDependency} 未成功，当前步骤未执行`;
    step.approvedAt = undefined;
    event(run, "error", `${step.title}已跳过：${step.error}`);
    changed = true;
  }
  return changed;
}

export function applySafeAutomaticRecovery(run: AgentRun, user: AgentActor): "none" | "retry" | "halt" {
  const failed = [...run.steps].reverse().find((item) => item.status === "failed" && item.error);
  if (!failed) return "none";
  const marker = `恢复策略：${failed.id}:`;
  if (run.events.some((item) => item.message.startsWith(marker))) return "none";
  const decision = decideAgentStepRecovery(failed);
  event(run, "error", `${marker}${decision.category}/${decision.action}；${decision.reason}`);
  if (decision.action === "stop") {
    run.status = decision.category === "external_unknown" ? "waiting_user" : "failed";
    run.currentAction = "";
    run.stopReason = decision.category === "external_unknown"
      ? `${decision.reason}。请先在实际渠道核验是否已发送，再告诉我“确认未发送，可以重发”或停止任务。`
      : decision.reason;
    return "halt";
  }
  if (decision.action !== "retry_once") return "none";
  failed.status = "ready";
  failed.result = undefined;
  failed.error = undefined;
  failed.signature = signStep(run.id, failed.id, failed.tool, failed.input, user);
  run.status = "running";
  run.currentAction = `安全重试：${failed.title}`;
  run.stopReason = "";
  return "retry";
}

function assistantReplyText(run: AgentRun) {
  const summary = run.summary.trim();
  const stopReason = run.stopReason.trim();
  if (run.status === "completed") return summary || stopReason || "任务已完成。";
  if (run.status === "waiting_user") {
    if (!stopReason || summary.includes(stopReason)) return summary || stopReason;
    return `${summary}${summary ? "\n\n" : ""}需要你补充：${stopReason}`;
  }
  if (run.status === "cancelled") return "任务已取消，未执行的动作已经停止。";
  if (run.status === "failed") return stopReason || summary || "任务未能完成，请检查执行记录。";
  return summary;
}

export function recordAssistantReply(run: AgentRun) {
  const message = assistantReplyText(run).slice(0, 500);
  if (!message) return;
  const latest = run.events[run.events.length - 1];
  if (latest?.type === "assistant" && latest.message === message) return;
  event(run, "assistant", message);
}

export function updateMissionProgress(run: AgentRun) {
  const latestSequenceProgress = [...run.steps].reverse().find((item) =>
    item.tool === "outreach.get_sequence_progress"
    && item.status === "done"
    && typeof item.result?.progress === "number"
  );
  const latestSearchProgress = [...run.steps].reverse().find((item) =>
    item.tool === "prospect.get_search_progress"
    && item.status === "done"
    && typeof item.result?.progress === "number"
  );
  if (latestSequenceProgress) {
    const sequenceProgress = Math.max(0, Math.min(100, Number(latestSequenceProgress.result?.progress || 0)));
    run.progress = latestSequenceProgress.result?.terminal === true
      ? 95
      : Math.min(90, Math.round(15 + sequenceProgress * 0.75));
  } else if (latestSearchProgress) {
    const searchProgress = Math.max(0, Math.min(100, Number(latestSearchProgress.result?.progress || 0)));
    run.progress = latestSearchProgress.result?.terminal === true
      ? 90
      : Math.min(85, Math.round(15 + searchProgress * 0.7));
  } else if (run.steps.some((item) => item.tool === "prospect.start_search" && item.status === "done")) {
    run.progress = 15;
  }
  const total = run.steps.length;
  const done = run.steps.filter((item) => item.status === "done").length;
  if (total && !latestSearchProgress && !run.steps.some((item) => item.tool === "prospect.start_search" && item.status === "done")) {
    run.progress = Math.max(run.progress, Math.min(90, Math.round((done / total) * 80) + 10));
  }
  const active = run.steps.find((item) => ["running", "queued", "ready", "needs_confirmation"].includes(item.status));
  run.currentAction = active?.title || run.currentAction;
  run.updatedAt = new Date().toISOString();
}

export function summarizeRuleMission(run: AgentRun) {
  const facts: string[] = [];
  for (const step of run.steps.filter((item) => item.status === "done" && item.result)) {
    const result = step.result!;
    const apiData = result.data && typeof result.data === "object"
      ? result.data as Record<string, unknown>
      : undefined;
    for (const [key, label] of Object.entries({ customer: "客户", lead: "线索", deal: "商机", todo: "待办", memo: "备忘录", document: "单据" })) {
      const entity = apiData?.[key];
      if (!entity || typeof entity !== "object") continue;
      const record = entity as Record<string, unknown>;
      const id = asText(record.id);
      if (id) facts.push(`${label}${asText(record.company, asText(record.title)) ? ` ${asText(record.company, asText(record.title))}` : ""} 已写入（${id}）`);
    }
    if (asText(apiData?.fileName)) facts.push(`导出文件 ${asText(apiData?.fileName)} 已准备下载`);
    if (typeof result.customerCount === "number") facts.push(`客户 ${result.customerCount} 家`);
    if (typeof result.dealCount === "number") facts.push(`商机 ${result.dealCount} 个`);
    if (typeof result.amount === "number") facts.push(`商机金额 ${result.amount.toLocaleString("en-US")}`);
    if (step.tool === "crm.search_customers" && typeof result.count === "number") facts.push(`检索到客户 ${result.count} 家`);
    if (step.tool === "crm.search_leads" && typeof result.count === "number") facts.push(`检索到线索 ${result.count} 条`);
    if (step.tool === "crm.list_pending_todos" && typeof result.count === "number") facts.push(`待办 ${result.count} 项`);
    if (Array.isArray(result.customers)) facts.push(`客户概览 ${result.customers.length} 家`);
    if (step.tool === "prospect.get_search_progress" && result.terminal === true) {
      if (typeof result.candidateCount === "number") facts.push(`搜获候选 ${result.candidateCount} 家`);
      if (typeof result.verifiedCount === "number") facts.push(`已复核 ${result.verifiedCount} 家`);
      if (typeof result.filteredCount === "number") facts.push(`清洗淘汰 ${result.filteredCount} 家`);
    }
    if (step.tool === "outreach.get_sequence_progress" && result.terminal === true) {
      if (typeof result.currentStep === "number" && typeof result.maxSends === "number") facts.push(`自动触达 ${result.currentStep}/${result.maxSends} 次`);
      if (typeof result.stopReason === "string" && result.stopReason) facts.push(`停止原因：${result.stopReason}`);
    }
    if (result.sent === true) facts.push("外部消息已发送并回写");
    if (typeof result.sequenceId === "string") facts.push("受控自动触达序列已创建");
    if (typeof result.watchId === "string") facts.push("客户守护已启用");
    if (result.active === true && typeof result.distillationId === "string") facts.push("蒸馏打法已应用到当前 Agent");
    if (step.tool === "maintenance.preview" && typeof result.matchedCount === "number") facts.push(`客户维护风险 ${result.matchedCount} 项`);
    if (step.tool === "communication.get_inbox" && typeof result.totalUnread === "number") facts.push(`Communication 未读 ${result.totalUnread} 条`);
    if (step.tool === "research.run_background" && typeof result.score === "number") facts.push(`背调可信度 ${result.score}`);
    if (result.todo && typeof result.todo === "object") facts.push("待办已创建");
    if (result.activity && typeof result.activity === "object") facts.push("跟进已记录");
  }
  return facts.length
    ? `任务已完成。${[...new Set(facts)].join("，")}。`
    : "任务已按计划完成，执行结果和审计记录已保存在右侧。";
}

function agentStepAuditTarget(step: AgentStep) {
  if (["api.read", "api.write", "api.external"].includes(step.tool)) {
    return `${asText(step.input.method).toUpperCase() || "REQUEST"} ${asText(step.input.path) || "待解析接口"}`;
  }
  const references = ["customerId", "leadId", "dealId", "entityId", "runId", "sequenceId"]
    .map((key) => asText(step.input[key]) ? `${key}=${asText(step.input[key])}` : "")
    .filter(Boolean)
    .slice(0, 3);
  return references.length ? `${step.tool}（${references.join("，")}）` : step.tool;
}

export function agentStepEvidenceSummary(result: Record<string, unknown> | undefined) {
  if (!result) return "工具未返回结构化结果";
  const evidence: string[] = [];
  const data = result.data && typeof result.data === "object" ? result.data as Record<string, unknown> : undefined;
  for (const key of ["customer", "lead", "deal", "document", "todo", "memo"]) {
    const entity = data?.[key] || result[key];
    if (entity && typeof entity === "object" && asText((entity as Record<string, unknown>).id)) {
      evidence.push(`${key}.id=${asText((entity as Record<string, unknown>).id)}`);
    }
  }
  const job = data?.job;
  if (job && typeof job === "object" && asText((job as Record<string, unknown>).id)) evidence.push(`job.id=${asText((job as Record<string, unknown>).id)}`);
  if (asText(data?.fileName)) evidence.push(`fileName=${asText(data?.fileName)}`);
  for (const key of ["count", "customerCount", "leadCount", "dealCount", "candidateCount", "verifiedCount", "filteredCount", "progress"]) {
    if (typeof result[key] === "number") evidence.push(`${key}=${result[key]}`);
  }
  if (typeof result.status === "number") evidence.push(`HTTP ${result.status}`);
  if (result.sent === true) evidence.push("sent=true");
  return evidence.slice(0, 6).join("，") || "已返回结构化结果";
}

export function agentStepAuditContext(step: AgentStep) {
  const dependencies = step.dependsOn.length ? step.dependsOn.join("、") : "无";
  return `步骤=${step.key}；目标=${agentStepAuditTarget(step)}；依赖=${dependencies}`;
}

export function deterministicDocumentDeliveryContinuation(run: AgentRun, user: AgentActor): DeterministicBusinessIntent | undefined {
  if (!requiresDocumentFile(run.goal)) return undefined;
  const evidence = [...run.steps].reverse().find((step) => {
    if (step.status !== "done" || !step.result?.data || typeof step.result.data !== "object") return false;
    const document = (step.result.data as Record<string, unknown>).document;
    return Boolean(document && typeof document === "object" && asText((document as Record<string, unknown>).id));
  });
  const data = evidence?.result?.data as Record<string, unknown> | undefined;
  const document = data?.document as Record<string, unknown> | undefined;
  const documentId = asText(document?.id);
  if (!documentId) return undefined;
  const status = asText(document?.status, "ready");
  if (!canAgentApproveTradeDocuments(user) && ["pending_approval", "approved", "exported"].includes(status) === false) {
    const key = `submit_pi_${run.iteration + 1}`;
    return {
      summary: "PI 已创建，正在提交主管审批；审批通过后才能生成正式 PDF。",
      steps: [{
        key,
        dependsOn: [],
        tool: "api.write",
        title: "提交 PI 审批",
        input: { method: "POST", path: `/api/trade-documents/${documentId}/submit-approval`, query: {}, body: { note: "按用户制作 PI 的交付目标推进" } }
      }]
    };
  }
  if (!canAgentApproveTradeDocuments(user) && status === "pending_approval") {
    return {
      summary: "PI 已创建并提交审批，主管审批通过后才能生成正式 PDF。",
      askUser: "PI 已提交审批；当前账号没有单据审批权限，请由主管或管理员审批后再继续导出 PDF。",
      steps: []
    };
  }
  const suffix = run.iteration + 1;
  const steps: Array<z.infer<typeof modelStepSchema>> = [];
  let dependency = "";
  if (!["pending_approval", "approved", "exported"].includes(status)) {
    const key = `submit_pi_${suffix}`;
    steps.push({
      key,
      dependsOn: [],
      tool: "api.write",
      title: "提交 PI 审批",
      input: { method: "POST", path: `/api/trade-documents/${documentId}/submit-approval`, query: {}, body: { note: "按用户制作 PI 的交付目标推进" } }
    });
    dependency = key;
  }
  if (!["approved", "exported"].includes(status)) {
    const key = `approve_pi_${suffix}`;
    steps.push({
      key,
      dependsOn: dependency ? [dependency] : [],
      tool: "api.write",
      title: "审批通过 PI",
      input: { method: "POST", path: `/api/trade-documents/${documentId}/approve`, query: {}, body: { note: "按当前账号权限完成 PI 审批" } }
    });
    dependency = key;
  }
  steps.push({
    key: `export_pi_${suffix}`,
    dependsOn: dependency ? [dependency] : [],
    tool: "api.write",
    title: "生成 PI PDF",
    input: { method: "POST", path: `/api/trade-documents/${documentId}/export`, query: {}, body: {} }
  });
  return { summary: "PI 已创建，正在根据真实单据状态完成审批并生成可下载 PDF。", steps };
}

export function applyDeterministicMissionContinuation(store: CrmStore, run: AgentRun, user: AgentActor) {
  const documentContinuation = deterministicDocumentDeliveryContinuation(run, user);
  if (documentContinuation?.askUser && !documentContinuation.steps.length) {
    return { applied: false, askUser: documentContinuation.askUser };
  }
  const context = inferredContextFromRun(run);
  const fallback = documentContinuation || deterministicBusinessWriteIntent(store, user, run.goal, context);
  if (!fallback) return { applied: false, askUser: "" };
  const activeOrCompleted = new Set(run.steps
    .filter((step) => !["failed", "skipped"].includes(step.status))
    .map((step) => `${step.tool}:${JSON.stringify(step.input)}`));
  const rawSteps = fallback.steps.filter((step) => !activeOrCompleted.has(`${step.tool}:${JSON.stringify(step.input)}`));
  if (!rawSteps.length) return { applied: false, askUser: fallback.askUser || "" };
  const nextSteps = applyUserIntentAuthorization(
    run.goal,
    normalizeSteps(run.id, rawSteps, user, context, run.steps),
    context
  );
  if (!nextSteps.length) return { applied: false, askUser: fallback.askUser || "" };
  run.steps.push(...nextSteps);
  run.iteration = Math.min(run.maxIterations, run.iteration + 1);
  run.summary = fallback.summary || run.summary;
  run.status = nextSteps.some((step) => step.status === "ready") ? "running" : "awaiting_confirmation";
  run.currentAction = nextSteps[0]?.title || "正在按基础执行方案继续任务";
  run.stopReason = run.status === "awaiting_confirmation" ? "等待确认确定性续跑动作" : "";
  event(run, "plan", `模型评估未形成可执行路径，已切换服务端确定性续跑；新增 ${nextSteps.length} 个动作`);
  return { applied: true, askUser: "" };
}

export function hasDeterministicMissionCompletion(run: AgentRun) {
  return verifyAgentMissionOutcome({
    goal: run.goal,
    goalSpec: run.goalSpec,
    steps: run.steps
  }).complete;
}

export async function evaluateMissionWithModel(store: CrmStore, run: AgentRun, user: AgentActor, config: AiModelConfig) {
  const activePlaybook = activeSalesPlaybookContext(store, user);
  const customerId = run.steps.map((step) => asText(step.input.customerId)).find(Boolean);
  const relevantMemories = retrieveRelevantAgentMemories(store, user, run.goal, { customerId, limit: 6 });
  const knowledgeEnvelope = compileAgentKnowledgeEnvelope(store, user, run.goal, inferredContextFromRun(run));
  const inferredContext = inferredContextFromRun(run);
  const skillEnvelope = compileAgentSkillEnvelope(run.goal, {
    activeView: inferredContext.activeView,
    goalSpec: run.goalSpec
  });
  const observations = run.steps.map((step) => ({
    key: step.key,
    dependsOn: step.dependsOn,
    tool: step.tool,
    title: step.title,
    status: step.status,
    input: step.input,
    result: step.result,
    error: step.error
  }));
  const prompt = [
    "你是 GoodJob CRM Mission Evaluator。你必须根据真实工具结果判断最终目标是否已经完成。只能输出 JSON。",
    `最终目标：${run.goal}`,
    `版本化目标契约：${JSON.stringify(run.goalSpec || compileAgentGoalSpec(run.goal, inferredContext))}`,
    `当前轮次：${run.iteration}/${run.maxIterations}`,
    `已有观察：${JSON.stringify(observations).slice(0, 18_000)}`,
    `用户补充与任务事件：${JSON.stringify(run.events.slice(-30).map((item) => item.message)).slice(0, 6_000)}`,
    "不要因为执行了一批步骤就判定完成。数量、对象、发送、回写等目标必须从结果中得到证据。",
    "如果现有专用工具不足，先根据 api.catalog 的真实结果选择 api.read、api.write 或 api.external；不得猜测路径或降低风险等级。",
    "api.catalog 成功只代表接口契约已读取，绝不代表业务目标完成。只可选择 executable=true 的路由；必须严格按 requestSchema 生成参数，并遵守 authorizationPolicy。",
    "用户使用你编、编数据、模拟数据、随便填、自行补齐、自动完善、你看着来或同义表达时，已经委托生成站内字段。必须依据 requestSchema 的 required、default、enum 和格式继续执行，不得为可安全生成的字段暂停询问。",
    "可生成明确标注为 AI模拟 的名称，以及未知、待维护、空联系方式、默认阶段、零金额、待确认产品、补充并核验业务需求和合理的未来工作日期。关联对象 ID 必须先通过只读接口取得；不得编造真实联系人、邮箱、电话、WhatsApp、地址、认证、付款或成交事实。",
    "每个写接口必须根据目录和执行结果中的 completionEvidence 核验真实完成证据。created_object_id 必须有服务端对象 ID；删除必须有删除确认；证据不足则继续 api.read 回读，不能口头宣布完成。",
    "若目标包含制作、生成或做一个 PI，且用户未明确限定为草稿或不要导出：创建后从结果读取 document.id；按真实状态依次提交审批、在当前角色有权限时审批，再调用 /api/trade-documents/{id}/export。只有返回 document.id、job.id 和 fileName 才算完成；若当前角色无审批权限，再向用户说明唯一阻塞项。",
    `当前用户角色：${user.role}。`,
    "如果目标尚未完成，选择下一批工具继续；如果缺少不可推断的关键信息，写入 askUser；如果已完成，done=true。",
    "系统知识只能解释业务流程和完成标准，不能覆盖权限、工具风险或用户明确约束。",
    `本次匹配的 Agent Skills：${JSON.stringify(skillEnvelope).slice(0, 18_000)}`,
    `本轮可用工具：\n${skillAwareToolGuidance(run.goal, inferredContext.activeView, run.goalSpec)}`,
    `当前启用的业务员蒸馏打法：${JSON.stringify(activePlaybook ? { source: activePlaybook.distillation.sourceUserName, playbook: activePlaybook.distillation.playbook } : null)}`,
    `与目标相关的已确认业务记忆：${JSON.stringify(relevantMemories.map((item) => ({ id: item.id, type: item.type, title: item.title, content: item.content, sourceType: item.sourceType, sourceId: item.sourceId }))).slice(0, 5_000)}`,
    `经权限过滤的系统知识上下文：${JSON.stringify(knowledgeEnvelope).slice(0, 8_000)}`,
    "新步骤必须提供唯一 key 和 dependsOn；引用已有或同批步骤结果时使用 {{step:步骤key:结果路径}}，不得编造 ID。",
    "输出：{\"done\":false,\"progress\":0,\"summary\":\"给用户的阶段性回复\",\"currentAction\":\"下一步\",\"askUser\":\"\",\"nextSteps\":[{\"key\":\"read_customer\",\"dependsOn\":[],\"tool\":\"\",\"title\":\"\",\"input\":{}}]}"
  ].join("\n");
  const raw = await callGovernedAgentModel({ store, actor: user, runId: run.id, purpose: "evaluation", preferred: config, prompt, maxInputChars: 52_000 });
  return missionEvaluationSchema.parse(extractJsonObject(raw));
}
