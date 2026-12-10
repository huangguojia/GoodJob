// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { AgentActor, AgentExecutionRuntime, AgentPlanContext, AgentPlanningProgress,
  AgentPlanningProgressHandler, AgentRisk, AgentRun, AgentStep, AgentStepStatus } from "./ai-agent/types.js";
export { agentMissionContextSnapshots, resolveAgentTurnDecision } from "./ai-agent/catalog.js";
export { normalizeAgentNavigationView, resolveAgentNavigationTarget } from "./ai-agent/navigation.js";
export { isDirectAgentConversation } from "./ai-agent/conversation.js";
export { createAgentPlan, executeAgentStep, executeQueuedAgentStep } from "./ai-agent/execute.js";
export { AgentBackgroundRunner, advanceAgentMission, agentCatalog, cancelAgentMission, getAgentRun,
  listAgentConversations, listAgentMissionCheckpoints, listAgentRuns, pauseAgentMission,
  recoverInterruptedAgentSteps, restoreAgentMissionCheckpoint, resumeAgentMission,
  steerAgentMission } from "./ai-agent/mission-control.js";
