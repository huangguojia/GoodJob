// 暂停/恢复/取消/接管、中断恢复、后台 runner 与查询
import { TOOL_GUIDANCE, TOOL_RISKS, agentMissionContextSnapshots, resolveAgentTurnDecision, selectedModel, signStep } from "./catalog.js";
import { modelSteps } from "./conversation.js";
import { asText, executeQueuedAgentStep, requireRun } from "./execute.js";
import { deterministicBusinessWriteIntent, deterministicNavigationIntent, hasDelegatedCustomerCreateFallback } from "./intent.js";
import { delegatedCatalogFallback, delegatesSafeDataSynthesis } from "./navigation.js";
import { applyDeterministicMissionContinuation, applySafeAutomaticRecovery, deterministicDocumentDeliveryContinuation, evaluateMissionWithModel, event, hasDeterministicMissionCompletion, hydrateAgentRun, persistAgentRunRecords, prepareAgentWorkflowSteps, propagateAgentWorkflowDependencyFailures, recordAssistantReply, summarizeRuleMission, updateMissionProgress } from "./run.js";
import { applyPendingMissionSteer, applyUserIntentAuthorization, constrainStepsToTurnDecision, enforceCatalogFirst, inferredContextFromRun, normalizeSteps, pendingSteerEvent } from "./steps.js";
import { AgentActor, AgentExecutionRuntime, AgentRun, AgentStep } from "./types.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  agentGoalModelPatchSchema,
  compileAgentGoalSpec,
  requiresDocumentFile,
  type AgentGoalSpec
} from "../agent-goal.js";
import { resolveAgentMissionNode } from "../agent-mission-state.js";
import { verifyAgentMissionOutcome } from "../agent-mission-verifier.js";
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

export async function advanceAgentMission(store: CrmStore, runId: string) {
  const run = hydrateAgentRun(store, runId);
  const user = run ? store.users.find((item) => item.id === run.ownerId && item.status === "active") : undefined;
  if (!run || !user) return run;
  prepareAgentWorkflowSteps(run, user);
  let missionNode = resolveAgentMissionNode({
    status: run.status,
    stopReason: run.stopReason,
    steps: run.steps,
    hasPendingSteer: Boolean(pendingSteerEvent(run))
  });
  if (missionNode === "terminal") return run;
  if (missionNode === "wait_timer") {
    const availableAt = new Date(run.stopReason.slice("wait_until:".length)).getTime();
    if (Number.isFinite(availableAt) && availableAt > Date.now()) return run;
    const previousProgress = [...run.steps].reverse().find((item) => item.tool === "prospect.get_search_progress" && item.status === "done");
    const runIdFromProgress = asText(previousProgress?.input.runId);
    if (runIdFromProgress && previousProgress) {
      const poll = Number(previousProgress?.input.poll || 0) + 1;
      previousProgress.title = `持续观察搜客任务进度（第 ${poll + 1} 次）`;
      previousProgress.input = { runId: runIdFromProgress, poll };
      previousProgress.result = undefined;
      previousProgress.error = undefined;
      previousProgress.status = "ready";
      previousProgress.signature = signStep(run.id, previousProgress.id, previousProgress.tool, previousProgress.input, user);
      run.status = "running";
      run.stopReason = "";
      run.currentAction = previousProgress.title;
      event(run, "step", "已到达下一次检查时间，继续读取搜客任务进度");
      persistAgentRunRecords(store, run);
      await store.persist();
      return run;
    }
    const previousSequenceProgress = [...run.steps].reverse().find((item) => item.tool === "outreach.get_sequence_progress" && item.status === "done");
    const sequenceId = asText(previousSequenceProgress?.input.sequenceId);
    if (sequenceId && previousSequenceProgress) {
      const poll = Number(previousSequenceProgress.input.poll || 0) + 1;
      previousSequenceProgress.title = `持续观察自动触达（第 ${poll + 1} 次）`;
      previousSequenceProgress.input = { sequenceId, poll };
      previousSequenceProgress.result = undefined;
      previousSequenceProgress.error = undefined;
      previousSequenceProgress.status = "ready";
      previousSequenceProgress.signature = signStep(run.id, previousSequenceProgress.id, previousSequenceProgress.tool, previousSequenceProgress.input, user);
      run.status = "running";
      run.stopReason = "";
      run.currentAction = previousSequenceProgress.title;
      event(run, "step", "已到达下一次触达检查时间，继续核验序列状态");
      persistAgentRunRecords(store, run);
      await store.persist();
      return run;
    }
    run.stopReason = "";
  }
  updateMissionProgress(run);
  missionNode = resolveAgentMissionNode({
    status: run.status,
    stopReason: run.stopReason,
    steps: run.steps,
    hasPendingSteer: Boolean(pendingSteerEvent(run))
  });
  if (missionNode === "apply_steer") {
    return await applyPendingMissionSteer(store, run, user);
  }
  if (missionNode === "execute") {
    run.status = "running";
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  if (missionNode === "approval") {
    const transitioned = run.status !== "awaiting_confirmation"
      || run.stopReason !== "等待用户批准写入或外部动作";
    run.status = "awaiting_confirmation";
    run.stopReason = "等待用户批准写入或外部动作";
    if (transitioned) event(run, "approval", "任务已推进到审批点，批准后将继续执行剩余目标");
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const recovery = applySafeAutomaticRecovery(run, user);
  if (recovery !== "none") {
    if (recovery === "halt") recordAssistantReply(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  propagateAgentWorkflowDependencyFailures(run);
  const preparedEmailStep = [...run.steps].reverse().find((item) =>
    item.tool === "outreach.draft_development_email"
    && item.status === "done"
    && item.input.prepareForSend === true
    && !run.steps.some((candidate) => candidate.tool === "outreach.send_development_email" && asText(candidate.input.sourceDraftStepId) === item.id)
  );
  if (preparedEmailStep) {
    const draftValue = preparedEmailStep.result?.draft;
    const draft = draftValue && typeof draftValue === "object" ? draftValue as Record<string, unknown> : preparedEmailStep.result || {};
    const subject = asText(draft.subject);
    const body = asText(draft.body);
    const entityId = asText(draft.entityId, asText(preparedEmailStep.input.entityId));
    const entityType = asText(draft.entityType, asText(preparedEmailStep.input.entityType)) === "lead" ? "lead" : "customer";
    if (!subject || !body || !entityId) {
      run.status = "failed";
      run.stopReason = "开发信草稿缺少对象、主题或正文，不能进入发送审批";
      event(run, "error", run.stopReason);
      recordAssistantReply(run);
      persistAgentRunRecords(store, run);
      await store.persist();
      return run;
    }
    const sendSteps = normalizeSteps(run.id, [{
      tool: "outreach.send_development_email",
      title: "确认并发送已锁定的开发信",
      input: {
        entityType,
        entityId,
        to: asText(draft.to),
        subject,
        body,
        nextFollowAt: asText(preparedEmailStep.input.nextFollowAt),
        sourceDraftStepId: preparedEmailStep.id
      }
    }], user, {}, run.steps);
    run.steps.push(...sendSteps);
    run.status = "awaiting_confirmation";
    run.currentAction = "等待确认已锁定的开发信内容";
    run.stopReason = "等待用户批准外部发送";
    event(run, "approval", "开发信草稿已经锁定，请核对完整内容后批准发送");
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const latestStart = [...run.steps].reverse().find((item) =>
    item.tool === "prospect.start_search" && item.status === "done" && typeof item.result?.runId === "string"
  );
  const startedRunId = asText(latestStart?.result?.runId);
  const hasProgressObservation = run.steps.some((item) =>
    item.tool === "prospect.get_search_progress" && asText(item.input.runId) === startedRunId
  );
  if (startedRunId && !hasProgressObservation) {
    const progressSteps = normalizeSteps(run.id, [{
      tool: "prospect.get_search_progress",
      title: "观察搜客来源、清洗与候选收获",
      input: { runId: startedRunId, poll: 0 }
    }], user, {}, run.steps);
    run.steps.push(...progressSteps);
    run.status = "running";
    run.currentAction = progressSteps[0]?.title || "观察搜客任务";
    run.progress = 15;
    event(run, "plan", "搜客任务已经启动，Mission 将持续观察到任务结束");
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const latestProgress = [...run.steps].reverse().find((item) =>
    item.tool === "prospect.get_search_progress" && item.status === "done"
  );
  if (latestProgress?.result?.terminal === false) {
    const requestedNextCheck = asText(latestProgress.result.nextCheckAt);
    const nextCheckAt = new Date(requestedNextCheck).getTime() > Date.now()
      ? requestedNextCheck
      : new Date(Date.now() + 4_000).toISOString();
    run.status = "running";
    run.currentAction = asText(latestProgress.result.currentAction, "搜客任务仍在后台运行，等待下一次检查");
    run.stopReason = `wait_until:${nextCheckAt}`;
    event(run, "result", `已读取搜客进度，下一次检查：${new Date(nextCheckAt).toLocaleTimeString("zh-CN", { hour12: false })}`);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const latestSequenceStart = [...run.steps].reverse().find((item) =>
    item.tool === "outreach.create_sequence" && item.status === "done" && typeof item.result?.sequenceId === "string"
  );
  const sequenceId = asText(latestSequenceStart?.result?.sequenceId);
  const hasSequenceObservation = run.steps.some((item) =>
    item.tool === "outreach.get_sequence_progress" && asText(item.input.sequenceId) === sequenceId
  );
  if (sequenceId && !hasSequenceObservation) {
    const progressSteps = normalizeSteps(run.id, [{
      tool: "outreach.get_sequence_progress",
      title: "持续观察自动触达、回复与停止条件",
      input: { sequenceId, poll: 0 }
    }], user, {}, run.steps);
    run.steps.push(...progressSteps);
    run.status = "running";
    run.currentAction = progressSteps[0]?.title || "观察自动触达";
    run.progress = Math.max(run.progress, 15);
    event(run, "plan", "触达序列已经启动，Mission 将持续观察到序列结束");
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const latestSequenceProgress = [...run.steps].reverse().find((item) =>
    item.tool === "outreach.get_sequence_progress" && item.status === "done"
  );
  if (latestSequenceProgress?.result?.terminal === false) {
    const requestedNextCheck = asText(latestSequenceProgress.result.nextCheckAt);
    const nextCheckAt = new Date(requestedNextCheck).getTime() > Date.now()
      ? requestedNextCheck
      : new Date(Date.now() + 5_000).toISOString();
    run.status = "running";
    run.currentAction = asText(latestSequenceProgress.result.currentAction, "自动触达仍在后台运行");
    run.stopReason = `wait_until:${nextCheckAt}`;
    event(run, "result", `自动触达已核验，下一次检查：${new Date(nextCheckAt).toLocaleString("zh-CN", { hour12: false })}`);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const deterministicVerification = verifyAgentMissionOutcome({ goal: run.goal, goalSpec: run.goalSpec, steps: run.steps });
  if (deterministicVerification.complete) {
    run.status = "completed";
    run.progress = 100;
    run.currentAction = "";
    run.stopReason = "目标已通过服务端完成证据核验";
    run.summary = summarizeRuleMission(run);
    event(run, "result", "已取得全部服务端完成证据，无需再调用模型评估");
    recordAssistantReply(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  if (requiresDocumentFile(run.goal)) {
    const continuation = deterministicDocumentDeliveryContinuation(run, user);
    if (continuation?.steps.length) {
      const context = inferredContextFromRun(run);
      const nextSteps = applyUserIntentAuthorization(
        run.goal,
        normalizeSteps(run.id, continuation.steps, user, context, run.steps),
        context
      );
      run.steps.push(...nextSteps);
      run.iteration = Math.min(run.maxIterations, run.iteration + 1);
      run.summary = continuation.summary;
      run.status = nextSteps.some((step) => step.status === "ready") ? "running" : "awaiting_confirmation";
      run.currentAction = nextSteps[0]?.title || "正在完成 PI PDF 交付";
      run.stopReason = "";
      event(run, "plan", `PI 已创建，已根据真实单据状态直接生成 ${nextSteps.length} 个审批与导出动作，无需模型评估`);
      persistAgentRunRecords(store, run);
      await store.persist();
      return run;
    }
    if (continuation?.askUser) {
      run.status = "waiting_user";
      run.currentAction = "";
      run.stopReason = continuation.askUser;
      event(run, "approval", continuation.askUser);
      recordAssistantReply(run);
      persistAgentRunRecords(store, run);
      await store.persist();
      return run;
    }
  }
  if (run.iteration >= run.maxIterations) {
    run.status = "failed";
    run.stopReason = `已达到最大自主轮次 ${run.maxIterations}，需要用户调整目标或扩大权限`;
    event(run, "error", run.stopReason);
    recordAssistantReply(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  const config = selectedModel(store, user);
  if (!config) {
    const verification = verifyAgentMissionOutcome({ goal: run.goal, goalSpec: run.goalSpec, steps: run.steps });
    if (run.steps.some((item) => item.status === "failed")) {
      run.status = "failed";
      run.stopReason = "规则模式下存在失败步骤，配置模型后可自动分析并改走其他路径";
    } else if (verification.complete) {
      run.status = "completed";
      run.progress = 100;
      run.stopReason = "规则模式任务已通过确定性完成证据核验";
      run.summary = summarizeRuleMission(run);
    } else {
      run.status = "failed";
      run.stopReason = `规则模式未满足完成标准：${verification.missing.slice(0, 3).join("；")}`;
    }
    run.currentAction = "";
    event(run, run.status === "completed" ? "result" : "error", run.stopReason);
    recordAssistantReply(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  run.status = "planning";
  run.currentAction = "正在核对结果并规划下一轮";
  run.stopReason = "";
  event(run, "step", `正在评估第 ${run.iteration} 轮结果`);
  persistAgentRunRecords(store, run);
  await store.persist();
  try {
    const evaluation = await evaluateMissionWithModel(store, run, user, config);
    run.summary = evaluation.summary;
    run.progress = Math.max(run.progress, evaluation.progress);
    run.currentAction = evaluation.currentAction;
    const verification = verifyAgentMissionOutcome({ goal: run.goal, goalSpec: run.goalSpec, steps: run.steps });
    if (evaluation.done && !verification.complete) {
      run.iteration += 1;
      run.status = "planning";
      run.progress = Math.min(90, Math.max(run.progress, 20));
      run.currentAction = "业务结果缺少完成证据，正在继续执行";
      run.stopReason = "";
      event(run, "error", `模型完成判断已被拒绝：${verification.missing.slice(0, 3).join("；")}`);
    } else if (evaluation.done) {
      run.status = "completed";
      run.progress = 100;
      run.currentAction = "";
      run.stopReason = "目标完成标准已经满足";
      event(run, "result", "Mission 已核验完成");
    } else if (evaluation.askUser) {
      run.status = "waiting_user";
      run.stopReason = evaluation.askUser;
      event(run, "approval", `需要补充信息：${evaluation.askUser}`);
    } else {
      const previous = new Set(run.steps.map((item) => `${item.tool}:${JSON.stringify(item.input)}`));
      const nextRaw = enforceCatalogFirst(evaluation.nextSteps, run, run.goal)
        .filter((item) => !previous.has(`${item.tool}:${JSON.stringify(item.input)}`));
      const nextContext = inferredContextFromRun(run);
      const nextSteps = applyUserIntentAuthorization(run.goal, normalizeSteps(run.id, nextRaw, user, nextContext, run.steps), nextContext);
      if (!nextSteps.length) {
        const deterministicContinuation = applyDeterministicMissionContinuation(store, run, user);
        if (!deterministicContinuation.applied) {
          run.status = "waiting_user";
          run.stopReason = deterministicContinuation.askUser
            || "现有结果尚未满足目标，模型没有给出新动作，服务端也无法从现有事实推导下一步；请补充唯一缺失的业务对象或范围";
          event(run, "approval", run.stopReason);
        }
      } else {
        run.iteration += 1;
        const recoveredFailures = run.steps.filter((item) => item.status === "failed");
        for (const failed of recoveredFailures) {
          const originalError = failed.error || "动作执行失败";
          failed.status = "skipped";
          failed.error = `已由第 ${run.iteration} 轮恢复规划替代；原错误：${originalError}`.slice(0, 500);
          failed.approvedAt = undefined;
        }
        run.steps.push(...nextSteps);
        if (recoveredFailures.length) {
          event(run, "plan", `恢复规划已替代 ${recoveredFailures.length} 个失败动作，原始错误继续保留在审计记录中`);
        }
        if (nextSteps.some((step) => step.risk === "write" && step.status === "ready" && step.approvedAt)) {
          event(run, "approval", "原始用户指令已授权当前普通站内写入步骤");
        }
        run.status = nextSteps.some((item) => item.status === "ready") ? "running" : "awaiting_confirmation";
        run.currentAction = nextSteps[0]?.title || evaluation.currentAction;
        event(run, "plan", `已根据真实结果生成第 ${run.iteration} 轮行动，共 ${nextSteps.length} 步`);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "结果评估失败";
    if (hasDeterministicMissionCompletion(run)) {
      run.status = "completed";
      run.progress = 100;
      run.currentAction = "";
      run.stopReason = "模型评估暂不可用，已按服务端完成证据核验";
      run.summary = summarizeRuleMission(run);
      event(run, "result", `${run.stopReason}；模型错误已记录：${message}`);
    } else {
      const deterministicContinuation = applyDeterministicMissionContinuation(store, run, user);
      if (deterministicContinuation.applied) {
        event(run, "error", `结果评估模型暂不可用，错误已记录但 Mission 继续执行：${message}`);
      } else if (deterministicContinuation.askUser) {
        run.status = "waiting_user";
        run.currentAction = "";
        run.stopReason = deterministicContinuation.askUser;
        event(run, "approval", `确定性续跑仍缺少业务信息：${run.stopReason}`);
      } else {
        run.status = "failed";
        run.stopReason = `结果评估失败且没有可靠的确定性续跑路径：${message}`;
        event(run, "error", run.stopReason);
      }
    }
  }
  if (["completed", "waiting_user", "failed"].includes(run.status)) recordAssistantReply(run);
  updateMissionProgress(run);
  persistAgentRunRecords(store, run);
  await store.persist();
  return run;
}

export async function resumeAgentMission(
  store: CrmStore,
  user: AgentActor,
  runId: string,
  userInput: string,
  suppliedTurnDecision?: AgentTurnDecision
) {
  const run = requireRun(store, runId, user, true);
  if (!["paused", "waiting_user", "failed", "cancelled"].includes(run.status)) throw new Error("当前 Mission 不需要恢复");
  const turnDecision = suppliedTurnDecision || await resolveAgentTurnDecision(
    store,
    user,
    userInput,
    agentMissionContextSnapshots([run])
  );
  run.status = "running";
  run.stopReason = "";
  run.currentAction = "正在根据补充信息继续规划";
  store.outreachSequences
    .filter((item) => item.missionRunId === run.id && item.status === "paused" && item.stopReason === "Mission 已暂停")
    .forEach((item) => { item.status = "active"; item.stopReason = ""; item.updatedAt = new Date().toISOString(); });
  store.customerMaintenanceWatches
    .filter((item) => item.missionRunId === run.id && item.status === "paused" && item.lastError === "Mission 已暂停")
    .forEach((item) => { item.status = "active"; item.lastError = ""; item.nextRunAt = new Date().toISOString(); item.updatedAt = new Date().toISOString(); });
  if (run.iteration >= run.maxIterations) run.maxIterations = Math.min(24, run.maxIterations + 3);
  event(run, "plan", `用户补充：${userInput.slice(0, 2_000)}`);
  event(run, "plan", `本轮语义判决：${JSON.stringify(turnDecision)}`);
  const context = inferredContextFromRun(run);
  const combinedGoal = `${run.goal}\n用户补充：${userInput}`;
  let goalSpec = compileAgentGoalSpec(combinedGoal, context);
  const fallbackIntent = deterministicBusinessWriteIntent(store, user, combinedGoal, context)
    || deterministicNavigationIntent(combinedGoal, context);
  let selectedIntent = fallbackIntent;
  let modelPlanned = false;
  const config = selectedModel(store, user);
  if (config) {
    try {
      const modelPlan = await modelSteps(config, combinedGoal, user, store, context, run.id, run.steps);
      goalSpec = modelPlan.goalSpec;
      const delegatedFallback = delegatesSafeDataSynthesis(combinedGoal) && Boolean(fallbackIntent?.steps.length);
      if (hasDelegatedCustomerCreateFallback(combinedGoal, fallbackIntent)) {
        selectedIntent = fallbackIntent;
        modelPlanned = true;
      } else if (delegatesSafeDataSynthesis(combinedGoal) && !modelPlan.steps.length && !delegatedFallback) {
        selectedIntent = { summary: "我会读取对应业务接口并自动补齐安全数据。", askUser: "", steps: delegatedCatalogFallback(combinedGoal) };
        modelPlanned = true;
      } else if ((modelPlan.steps.length || modelPlan.askUser) && !(delegatedFallback && !modelPlan.steps.length)) {
        const modelStepsAfterCatalog = enforceCatalogFirst(modelPlan.steps, run, combinedGoal);
        selectedIntent = { summary: modelPlan.summary, askUser: modelStepsAfterCatalog.length ? "" : modelPlan.askUser, steps: modelStepsAfterCatalog };
        modelPlanned = true;
      }
    } catch {
      // Keep the validated fallback intent when the configured model is unavailable.
    }
  }
  if (selectedIntent) {
    run.steps.forEach((item) => {
      const verifiedExternalRetry = item.status === "failed"
        && item.risk === "external"
        && /(确认|确定|核验).{0,8}未发送|可以重发|重新发送/u.test(userInput);
      if (["ready", "needs_confirmation", "queued"].includes(item.status) || verifiedExternalRetry) {
        item.status = "skipped";
        item.error = verifiedExternalRetry
          ? `用户已核验渠道未发送，允许重新规划；原错误：${item.error || "外部动作结果不明"}`.slice(0, 500)
          : "已根据用户补充重新生成动作";
        item.approvedAt = undefined;
      }
    });
    const replacementSteps = applyUserIntentAuthorization(
      userInput,
      constrainStepsToTurnDecision(normalizeSteps(run.id, selectedIntent.steps, user, context, run.steps), turnDecision),
      context,
      turnDecision
    );
    run.steps.push(...replacementSteps);
    run.iteration = Math.min(run.maxIterations, run.iteration + 1);
    run.summary = selectedIntent.summary;
    run.goalSpec = goalSpec;
    run.progress = replacementSteps.length ? Math.max(5, Math.min(85, run.progress)) : run.progress;
    run.status = selectedIntent.askUser
      ? "waiting_user"
      : replacementSteps.some((item) => item.status === "ready")
        ? "running"
        : "awaiting_confirmation";
    run.currentAction = selectedIntent.askUser ? "" : replacementSteps[0]?.title || "";
    run.stopReason = selectedIntent.askUser || (run.status === "awaiting_confirmation" ? "等待用户确认写入动作" : "");
    event(run, selectedIntent.askUser ? "approval" : "plan", selectedIntent.askUser
      ? `需要补充信息：${selectedIntent.askUser}`
      : modelPlanned
        ? `模型已根据补充信息生成第 ${run.iteration} 轮行动，系统规则已完成复核`
        : `基础执行已根据补充信息生成第 ${run.iteration} 轮行动`);
    if (replacementSteps.some((step) => step.risk === "write" && step.status === "ready" && step.approvedAt)) {
      event(run, "approval", "用户补充已完成本次普通站内写入授权");
    }
    if (selectedIntent.askUser) recordAssistantReply(run);
    updateMissionProgress(run);
    persistAgentRunRecords(store, run);
    await store.persist();
    return run;
  }
  event(run, "plan", "已从上次检查点恢复，正在继续完成原目标");
  persistAgentRunRecords(store, run);
  await store.persist();
  return await advanceAgentMission(store, run.id);
}

export async function pauseAgentMission(store: CrmStore, user: AgentActor, runId: string) {
  const run = requireRun(store, runId, user, true);
  if (["completed", "cancelled", "paused"].includes(run.status)) return run;
  run.status = "paused";
  run.stopReason = "用户已暂停 Mission；正在执行的动作完成后不再领取新动作";
  run.currentAction = "";
  store.outreachSequences
    .filter((item) => item.missionRunId === run.id && item.status === "active")
    .forEach((item) => { item.status = "paused"; item.stopReason = "Mission 已暂停"; item.updatedAt = new Date().toISOString(); });
  store.customerMaintenanceWatches
    .filter((item) => item.missionRunId === run.id && item.status === "active")
    .forEach((item) => { item.status = "paused"; item.lastError = "Mission 已暂停"; item.updatedAt = new Date().toISOString(); });
  event(run, "approval", run.stopReason);
  persistAgentRunRecords(store, run);
  await store.persist();
  return run;
}

export async function cancelAgentMission(store: CrmStore, user: AgentActor, runId: string) {
  const run = requireRun(store, runId, user, true);
  if (["completed", "cancelled"].includes(run.status)) return run;
  run.status = "cancelled";
  run.stopReason = "用户已终止 Mission";
  run.currentAction = "";
  store.outreachSequences
    .filter((item) => item.missionRunId === run.id && ["active", "paused"].includes(item.status))
    .forEach((item) => {
      item.status = "cancelled";
      item.stopReason = "Mission 已取消";
      item.updatedAt = new Date().toISOString();
      item.steps.forEach((sequenceStep) => { if (sequenceStep.status === "pending") sequenceStep.status = "skipped"; });
    });
  store.customerMaintenanceWatches
    .filter((item) => item.missionRunId === run.id && ["active", "paused", "error"].includes(item.status))
    .forEach((item) => { item.status = "cancelled"; item.lastError = "Mission 已取消"; item.updatedAt = new Date().toISOString(); });
  for (const step of run.steps) {
    if (["ready", "queued"].includes(step.status)) {
      step.status = "failed";
      step.error = "Mission 已由用户终止";
    }
  }
  event(run, "error", run.stopReason);
  recordAssistantReply(run);
  persistAgentRunRecords(store, run);
  await store.persist();
  return run;
}

export async function steerAgentMission(
  store: CrmStore,
  user: AgentActor,
  runId: string,
  userInput: string,
  suppliedTurnDecision?: AgentTurnDecision
) {
  const run = requireRun(store, runId, user, true);
  if (["completed", "failed", "cancelled", "waiting_user"].includes(run.status)) {
    throw new Error("当前 Mission 已结束或正在等待回答，不能直接改令");
  }
  const instruction = userInput.trim().slice(0, 400);
  if (instruction.length < 2) throw new Error("改令内容不能为空");
  const turnDecision = suppliedTurnDecision || await resolveAgentTurnDecision(
    store,
    user,
    instruction,
    agentMissionContextSnapshots([run])
  );
  event(run, "plan", `用户补充：${instruction}`);
  event(run, "plan", `本轮语义判决：${JSON.stringify(turnDecision)}`);
  event(run, "plan", `用户改令：${instruction}`);
  let invalidated = 0;
  run.steps.forEach((item) => {
    if (["ready", "needs_confirmation", "queued"].includes(item.status)) {
      item.status = "skipped";
      item.error = "已被用户的新指令替代";
      item.approvedAt = undefined;
      invalidated += 1;
    }
  });
  if (invalidated) event(run, "approval", `新指令已使 ${invalidated} 个未开始步骤和旧审批失效`);
  const running = run.steps.some((item) => item.status === "running");
  run.currentAction = running ? "已收到新指令，当前动作结束后重规划" : "正在按最新指令重规划";
  run.stopReason = "";
  persistAgentRunRecords(store, run);
  await store.persist();
  const actor = store.users.find((item) => item.id === user.id && item.status === "active");
  if (!actor || running) return run;
  return await applyPendingMissionSteer(store, run, actor, turnDecision);
}

export async function recoverInterruptedAgentSteps(store: CrmStore) {
  let changed = false;
  for (const record of store.agentRunSteps.filter((item) => item.status === "running")) {
    record.status = "failed";
    record.error = "服务重启时动作仍在执行，为避免重复发送已停止；请人工确认外部结果后重试";
    record.updatedAt = new Date().toISOString();
    const run = store.agentRuns.find((item) => item.id === record.runId);
    if (run) run.status = "failed";
    store.agentRunEvents.push({
      id: `age_${randomUUID()}`,
      runId: record.runId,
      ownerId: record.ownerId,
      teamId: record.teamId,
      type: "error",
      message: record.error,
      createdAt: new Date().toISOString()
    });
    changed = true;
  }
  if (changed) await store.persist();
}

export class AgentBackgroundRunner {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly store: CrmStore,
    private readonly runtime: AgentExecutionRuntime,
    private readonly pollMs = 1_000
  ) {}

  async start() {
    await recoverInterruptedAgentSteps(this.store);
    this.timer = setInterval(() => void this.synchronize(), this.pollMs);
    await this.synchronize();
  }

  async synchronize() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (let cycle = 0; cycle < 50; cycle += 1) {
        const activeRunIds = new Set(this.store.agentRuns
          .filter((item) => ["running", "planning"].includes(item.status))
          .map((item) => item.id));
        const step = this.store.agentRunSteps
          .filter((item) => {
            if (!activeRunIds.has(item.runId) || !["ready", "queued"].includes(item.status)) return false;
            const runSteps = this.store.agentRunSteps.filter((candidate) => candidate.runId === item.runId);
            return agentWorkflowDependenciesSatisfied(item, runSteps);
          })
          .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))[0];
        if (step) {
          await executeQueuedAgentStep(this.store, this.runtime, step.runId, step.id);
          await advanceAgentMission(this.store, step.runId);
          continue;
        }
        const mission = this.store.agentRuns
          .filter((item) => {
            if (!["running", "planning"].includes(item.status)) return false;
            if (!item.stopReason.startsWith("wait_until:")) return true;
            const availableAt = new Date(item.stopReason.slice("wait_until:".length)).getTime();
            return !Number.isFinite(availableAt) || availableAt <= Date.now();
          })
          .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))[0];
        if (!mission) break;
        const before = `${mission.status}:${mission.iteration}:${mission.updatedAt}`;
        await advanceAgentMission(this.store, mission.id);
        const afterMission = this.store.agentRuns.find((item) => item.id === mission.id);
        const after = afterMission ? `${afterMission.status}:${afterMission.iteration}:${afterMission.updatedAt}` : "";
        if (before === after) break;
      }
    } finally {
      this.busy = false;
    }
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.busy) await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export function getAgentRun(store: CrmStore, runId: string, user: AgentActor) {
  return requireRun(store, runId, user, true);
}

export function listAgentRuns(store: CrmStore, user: AgentActor, limit = 20, conversationId = "") {
  return store.agentRuns
    .filter((item) => item.ownerId === user.id
      && item.teamId === user.teamId
      && (!conversationId || item.conversationId === conversationId))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, Math.max(1, Math.min(100, limit)))
    .map((item) => hydrateAgentRun(store, item.id))
    .filter((item): item is AgentRun => Boolean(item));
}

export function listAgentMissionCheckpoints(store: CrmStore, user: AgentActor, runId: string, limit = 30) {
  requireRun(store, runId, user, true);
  return store.agentMissionCheckpoints
    .filter((item) => item.runId === runId && item.ownerId === user.id && item.teamId === user.teamId)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, Math.max(1, Math.min(80, limit)))
    .map((item) => ({
      id: item.id,
      runId: item.runId,
      iteration: item.iteration,
      status: item.status,
      reason: item.reason,
      stateHash: item.stateHash,
      createdAt: item.createdAt,
      stepCount: item.snapshot.steps.length
    }));
}

export async function restoreAgentMissionCheckpoint(store: CrmStore, user: AgentActor, runId: string, checkpointId: string) {
  const current = requireRun(store, runId, user, true);
  const checkpoint = store.agentMissionCheckpoints.find((item) => item.id === checkpointId
    && item.runId === runId
    && item.ownerId === user.id
    && item.teamId === user.teamId);
  if (!checkpoint) throw new Error("Mission 检查点不存在或无权访问");
  if (current.steps.some((item) => item.risk === "external" && ["queued", "running", "done"].includes(item.status))) {
    throw new Error("Mission 已存在外部动作，禁止回退以避免重复发送");
  }
  const checkpointSteps = new Map(checkpoint.snapshot.steps.map((item) => [item.id, item]));
  if (current.steps.some((item) => item.risk === "write" && item.status === "done" && checkpointSteps.get(item.id)?.status !== "done")) {
    throw new Error("检查点之后已完成 CRM 写入，禁止回退以避免重复写入");
  }
  const actor = store.users.find((item) => item.id === user.id && item.status === "active");
  if (!actor) throw new Error("当前 Agent 账号不可用");
  const snapshot = checkpoint.snapshot;
  const restoredSteps: AgentStep[] = snapshot.steps.map((item) => {
    const status = item.status === "running" || item.status === "queued"
      ? item.risk === "write" || item.risk === "external" ? "needs_confirmation" : "ready"
      : item.status;
    const approvedAt = item.risk === "write" || item.risk === "external" ? undefined : item.approvedAt;
    return {
      id: item.id,
      key: item.key || item.id,
      dependsOn: item.dependsOn || [],
      tool: item.tool,
      risk: item.risk,
      status,
      title: item.title,
      input: structuredClone(item.input),
      result: item.result === undefined ? undefined : structuredClone(item.result),
      error: status === "failed" || status === "skipped" ? item.error : undefined,
      signature: signStep(runId, item.id, item.tool, item.input, actor),
      approvedAt
    };
  });
  const active = restoredSteps.filter((item) => ["ready", "needs_confirmation"].includes(item.status));
  const restored: AgentRun = {
    ...snapshot.run,
    id: current.id,
    conversationId: current.conversationId,
    ownerId: current.ownerId,
    teamId: current.teamId,
    status: active.some((item) => item.status === "ready") ? "running" : active.length ? "awaiting_confirmation" : "completed",
    currentAction: active[0]?.title || "",
    stopReason: active.length && active.every((item) => item.status === "needs_confirmation") ? "恢复后等待重新审批" : "",
    updatedAt: new Date().toISOString(),
    expiresAt: current.expiresAt,
    steps: restoredSteps,
    events: snapshot.events.map((item) => ({ id: item.id, type: item.type, message: item.message, createdAt: item.createdAt }))
  };
  event(restored, "plan", `用户恢复到检查点：${checkpoint.reason}`);
  persistAgentRunRecords(store, restored);
  await store.persist();
  return restored;
}

export function listAgentConversations(store: CrmStore, user: AgentActor, limit = 30) {
  const groups = new Map<string, AgentRunRecord[]>();
  for (const item of store.agentRuns.filter((run) => run.ownerId === user.id && run.teamId === user.teamId)) {
    const conversationId = item.conversationId || `legacy_${item.id}`;
    const group = groups.get(conversationId) || [];
    group.push(item);
    groups.set(conversationId, group);
  }
  return [...groups.entries()]
    .map(([id, runs]) => {
      const ordered = runs.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const latest = ordered[ordered.length - 1]!;
      return { id, title: ordered[0]?.goal.slice(0, 80) || "新对话", updatedAt: latest.createdAt, status: latest.status, turnCount: ordered.length };
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, Math.max(1, Math.min(100, limit)));
}

export function agentCatalog() {
  return Object.entries(TOOL_RISKS).map(([tool, risk]) => ({ tool, risk, description: TOOL_GUIDANCE[tool] }));
}
