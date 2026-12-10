// 工具风险/指引、核心工具引用、模型步骤与咨询 schema、可见性辅助
import { isFixedAgentSmallTalk } from "./conversation.js";
import { AgentActor, AgentRisk, AgentRun } from "./types.js";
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
import {
  agentSkillToolRefs,
  compileAgentConsultationEnvelope,
  compileAgentSkillEnvelope
} from "../agent-skills.js";
import { canSeeOwner, hasIamPermission } from "../auth.js";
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

export const TOOL_RISKS: Record<string, AgentRisk> = {
  "ui.navigate": "read",
  "ui.open_customer": "read",
  "ui.open_lead": "read",
  "ui.open_development_email": "draft",
  "ui.open_communication": "draft",
  "crm.search_customers": "read",
  "crm.search_leads": "read",
  "crm.get_pipeline_snapshot": "read",
  "crm.get_customer_overview": "read",
  "crm.list_pending_todos": "read",
  "crm.create_todo": "write",
  "crm.record_customer_followup": "write",
  "crm.update_customer_profile": "write",
  "prospect.preview_search_plan": "draft",
  "prospect.start_search": "external",
  "prospect.get_search_progress": "read",
  "prospect.list_candidates": "read",
  "prospect.convert_to_lead": "write",
  "prospect.convert_to_customer": "write",
  "outreach.draft_development_email": "draft",
  "outreach.send_development_email": "external",
  "outreach.send_whatsapp": "external",
  "outreach.create_sequence": "external",
  "outreach.get_sequence_progress": "read",
  "outreach.pause_sequence": "write",
  "outreach.resume_sequence": "write",
  "outreach.cancel_sequence": "write",
  "maintenance.preview": "read",
  "maintenance.create_watch": "write",
  "maintenance.get_progress": "read",
  "maintenance.pause_watch": "write",
  "maintenance.resume_watch": "write",
  "maintenance.cancel_watch": "write",
  "distillation.list_playbooks": "read",
  "distillation.activate_playbook": "write",
  "distillation.pause_playbook": "write",
  "research.run_background": "draft",
  "communication.get_inbox": "read",
  "memory.list": "read",
  "memory.propose": "write",
  "memory.activate": "write",
  "memory.archive": "write",
  "knowledge.propose": "write",
  "api.catalog": "read",
  "api.read": "read",
  "api.write": "write",
  "api.external": "external",
  "integration.catalog": "read",
  "integration.read": "read"
};

export const TOOL_GUIDANCE: Record<string, string> = {
  "ui.navigate": "切换当前网页模块，input: {view}。view 必须使用页面 ID：dashboard、lead-finder、prospect-list、leads、customers、pipeline、customer-pool、whatsapp、reminders、memos、development-email、ai-research、sales-distillation",
  "ui.open_customer": "打开客户全景，input: {customerId}",
  "ui.open_lead": "打开线索详情，input: {leadId}",
  "ui.open_development_email": "打开开发信工作台，input: {entityType, entityId}",
  "ui.open_communication": "打开 Communication 联系指定客户，input: {customerId}",
  "crm.search_customers": "检索有权限的客户，input: {query}；result: {count, customers:[{id,company,...}]}，客户 ID 引用路径必须是 customers.0.id",
  "crm.search_leads": "检索有权限的线索，input: {query}",
  "crm.get_pipeline_snapshot": "读取商机管道汇总，input: {}",
  "crm.get_customer_overview": "读取客户、商机和跟进，input: {customerId?}；result: {customers:[{id,deals:[{id,...}],followups:[...]}]}，客户和商机引用路径分别是 customers.0.id、customers.0.deals.0.id",
  "crm.list_pending_todos": "读取当前账号待办，input: {}",
  "crm.create_todo": "创建待办，input: {title, customerId?, dueAt?, priority?}",
  "crm.record_customer_followup": "写入客户跟进，input: {customerId, type, content, nextReminder?}",
  "crm.update_customer_profile": "更新客户健康度或分级，input: {customerId, health?, grade?}",
  "prospect.preview_search_plan": "生成搜客执行预览，input: {query?, country?, industry?}",
  "prospect.start_search": "通过正式自动获客服务创建并启动搜客任务，input: {goal, products: string[], markets: string[], customerTypes?: string[], industries?: string[], exclusions?: string[], providerIds?: string[], limit?: number}。该动作可能调用外部数据源，必须确认",
  "prospect.get_search_progress": "读取正式搜客任务的来源进度、候选收获、企业复核和清洗淘汰，input: {runId}",
  "prospect.list_candidates": "读取搜客候选、企业复核级别和人工可联系审批，input: {runId?, limit?}",
  "prospect.convert_to_lead": "将已有人工可联系审批的候选转为线索，input: {candidateId, decisionId?, intent?, estimatedAmount?, nextFollowAt?, remark?}",
  "prospect.convert_to_customer": "将已经转为线索的候选继续转为客户，input: {candidateId, leadId?, nextReminder?}",
  "outreach.draft_development_email": "基于真实客户/线索资料生成开发信，input: {entityType, entityId, tone?}",
  "outreach.send_development_email": "后台生成并真实发送开发信，input: {entityType, entityId, to?, subject?, body?, nextFollowAt?}",
  "outreach.send_whatsapp": "通过 Communication 后台真实发送消息，input: {customerId, body, accountId?}",
  "outreach.create_sequence": "创建受控自动触达序列。一次确认只批准固定对象、渠道、最多5次、每次延时和精确内容快照，input: {entityType, entityId, channel: email|communication, accountId?, steps:[{delayHours, subject, body}]}",
  "outreach.get_sequence_progress": "读取本人触达序列进度，input: {sequenceId?}",
  "outreach.pause_sequence": "暂停本人运行中的触达序列，input: {sequenceId}",
  "outreach.resume_sequence": "继续本人已暂停的触达序列，input: {sequenceId}",
  "outreach.cancel_sequence": "取消本人尚未结束的触达序列，input: {sequenceId}",
  "maintenance.preview": "预览本人客户的维护风险，不写入数据，input: {rules:{intervalHours,inactivityDays,healthBelow,includeOverdueReminder,includeMissingNextAction,grades,maxTodosPerRun}}",
  "maintenance.create_watch": "创建本人客户守护策略，按固定规则定期巡检并有上限地创建站内待办，禁止自动修改客户或发送外部消息，input: {name,rules:{intervalHours,inactivityDays,healthBelow,includeOverdueReminder,includeMissingNextAction,grades,maxTodosPerRun}}",
  "maintenance.get_progress": "读取本人客户守护状态和最近巡检，input: {watchId?}",
  "maintenance.pause_watch": "暂停本人客户守护，input: {watchId}",
  "maintenance.resume_watch": "继续本人客户守护，input: {watchId}",
  "maintenance.cancel_watch": "取消本人客户守护，input: {watchId}",
  "distillation.list_playbooks": "读取本人可用的已发布蒸馏打法和当前应用状态，input: {}",
  "distillation.activate_playbook": "将已发布蒸馏打法设为本人 Agent 当前打法，同一时间只允许一个，input: {distillationId}",
  "distillation.pause_playbook": "停用本人当前蒸馏打法，input: {activationId}",
  "research.run_background": "使用现有 CRM 证据、公开来源快照和当前模型执行客户或线索背调，input: {entityType, entityId}",
  "communication.get_inbox": "读取本人 Communication 已连接账号的未读会话并关联本人 CRM 客户，input: {limit?}",
  "memory.list": "读取当前账号可见且带来源的业务记忆，input: {status?, type?, subjectId?, query?}",
  "memory.propose": "提出待本人确认的业务记忆，input: {type,scope,subjectId?,title,content,sourceType,sourceId?,confidence?,expiresAt?}",
  "memory.activate": "确认并启用一条待审核业务记忆，input: {memoryId}",
  "memory.archive": "停用一条业务记忆，input: {memoryId}",
  "knowledge.propose": "把用户纠正或可复用经验保存为待审核团队知识，input: {kind,module,title,summary,content,keywords?,toolRefs?,successCriteria?,failureCases?}。只能创建候选，不能直接发布",
  "api.catalog": "检索当前 Agent 可调用的真实 CRM 操作契约，返回 requestSchema、authorizationPolicy、completionEvidence、refreshView 和 executable。支持分页。账号、登录、个人资料、密钥和个人通讯绑定接口不会返回。input: {query?, method?, offset?, limit?}",
  "api.read": "调用目录中 executable=true 的只读业务接口。只能使用 GET，input: {method:'GET', path:'/api/...', query?:{}, headers?:{}}",
  "api.write": "调用目录中 executable=true 的 CRM 新增、修改或删除接口。严格按 requestSchema 生成 body，并按 authorizationPolicy 确认。input: {method:'POST|PUT|PATCH|DELETE', path:'/api/...', query?:{}, headers?:{'If-Match'?:string,'Idempotency-Key'?:string}, body?:{}}",
  "api.external": "调用会向客户发送、访问外部来源或产生外部副作用的接口。必须冻结 method/path/headers/body 后确认，并核验 completionEvidence。input 同 api.write",
  "integration.catalog": "列出当前账号经管理员审核并授权的外部只读工具稳定别名、输入 Schema 和证据要求，input: {}",
  "integration.read": "通过已审核的稳定别名调用外部只读工具，input: {stableAlias,input:{...}}。必须先从 integration.catalog 取得别名和 Schema；成功结果必须包含 source 和 observedAt"
};

const CORE_AGENT_TOOL_REFS = [
  "ui.navigate",
  "api.catalog",
  "api.read",
  "api.write",
  "api.external",
  "integration.catalog",
  "integration.read"
];

export function skillAwareToolGuidance(goal: string, activeView = "", goalSpec?: AgentGoalSpec) {
  const allowed = new Set([
    ...CORE_AGENT_TOOL_REFS,
    ...agentSkillToolRefs(goal, { activeView, goalSpec })
  ]);
  return Object.entries(TOOL_RISKS)
    .filter(([tool]) => allowed.has(tool))
    .map(([tool, risk]) =>
      `${tool} (${risk}) - ${TOOL_GUIDANCE[tool]}`
    )
    .join("\n");
}

export const modelStepSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/u).optional(),
  dependsOn: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/u)).max(20).optional(),
  tool: z.string(),
  title: z.string().min(1).max(200),
  input: z.record(z.unknown()).default({})
});

export const consultationReplySchema = z.object({
  answer: z.string().trim().min(2).max(4_000),
  confidence: z.number().min(0).max(1).optional().default(0.8),
  sources: z.array(z.string().trim().min(1).max(160)).max(12).optional().default([])
}).passthrough();

export const missionEvaluationSchema = z.object({
  done: z.boolean().default(false),
  progress: z.number().min(0).max(100).default(0).transform((value) => Math.round(value)),
  summary: z.string().min(1).max(500),
  currentAction: z.string().max(500).default(""),
  askUser: z.string().max(1000).default(""),
  nextSteps: z.array(modelStepSchema).max(6).default([])
});

function signingSecret() {
  return process.env.AGENT_JOB_ENCRYPTION_KEY
    || process.env.PROVIDER_CREDENTIAL_KEY
    || process.env.JWT_SECRET
    || "goodjob-ai-agent-development-secret";
}

export function signStep(runId: string, stepId: string, tool: string, input: Record<string, unknown>, user: AgentActor) {
  return createHmac("sha256", signingSecret())
    .update(JSON.stringify({ runId, stepId, tool, input, userId: user.id, teamId: user.teamId }))
    .digest("base64url");
}

function visibleCustomer(user: AgentActor, customer: Customer) {
  return hasIamPermission(user, "customer.read") && canSeeOwner(user, customer.ownerId, customer.teamId);
}

export function writableCustomer(user: AgentActor, customer: Customer) {
  return hasIamPermission(user, "customer.update") && canSeeOwner(user, customer.ownerId, customer.teamId);
}

export function visibleCustomers(store: CrmStore, user: AgentActor) {
  return store.customers.filter((item) => visibleCustomer(user, item));
}

function visibleLead(user: AgentActor, lead: Lead) {
  return hasIamPermission(user, "lead.read") && canSeeOwner(user, lead.ownerId, lead.teamId);
}

export function visibleLeads(store: CrmStore, user: AgentActor) {
  return store.leads.filter((item) => visibleLead(user, item) && !item.deletedAt);
}

export function selectedModel(store: CrmStore, user: AgentActor): AiModelConfig | undefined {
  return store.aiModelConfigs
    .filter((item) => item.ownerId === user.id && item.teamId === user.teamId && item.enabled && item.apiKey)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
}

export function agentMissionContextSnapshots(runs: AgentRun[], limit = 4): AgentMissionContextSnapshot[] {
  return runs
    .filter((run) => !["completed", "cancelled"].includes(run.status))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit)
    .map((run) => ({
      id: run.id,
      goal: run.goal.slice(0, 300),
      status: run.status,
      stopReason: run.stopReason.slice(0, 300),
      topic: run.goalSpec?.primaryDomain || "general",
      updatedAt: run.updatedAt
    }));
}

export async function resolveAgentTurnDecision(
  store: CrmStore,
  user: AgentActor,
  message: string,
  snapshots: AgentMissionContextSnapshot[] = [],
  evaluationMode = false
): Promise<AgentTurnDecision> {
  const fallback = deterministicAgentTurnDecision(message, snapshots);
  const config = evaluationMode ? undefined : selectedModel(store, user);
  if (!config || isFixedAgentSmallTalk(message) || ["cancel", "continue"].includes(fallback.speechAct)) return fallback;
  const prompt = [
    "你是 GoodJob CRM 的 Turn Intent Resolver。只判断用户本轮消息的语义，不规划工具，不执行任务，只输出 JSON。",
    "本轮意图优先于历史。历史 Mission 仅用于判断用户是否明确继续、回答、纠正、替换或取消，不得继承历史写入授权。",
    "区分：‘如何创建客户’是 explain；‘能不能帮我创建客户’是 execute；‘商机怎么管理’是独立 explain；‘打开商机管理’是 navigate。",
    "speechAct 只能是 explain/query_data/navigate/execute/continue/answer_slot/correct/cancel/chat。",
    "relationToMission 只能是 independent/continue/answer/correct/replace/cancel。没有明确引用旧任务时必须 independent。",
    "writeAuthorized 只表示本轮明确授权普通站内写入。咨询、查询、导航和闲聊必须 false。",
    `本轮用户消息：${JSON.stringify(message.slice(0, 2_000))}`,
    `只读 Mission 摘要：${JSON.stringify(snapshots).slice(0, 6_000)}`,
    "输出：{\"speechAct\":\"explain\",\"topic\":\"customers\",\"operation\":\"explain\",\"target\":\"创建客户方法\",\"relationToMission\":\"independent\",\"missionId\":\"\",\"writeAuthorized\":false,\"delegatedFieldSynthesis\":false,\"intentConfidence\":0.98,\"missionRelationConfidence\":0.98,\"entityConfidence\":0.95,\"evidenceTurnIds\":[],\"reason\":\"用户询问方法\"}"
  ].join("\n");
  try {
    const raw = await callGovernedAgentModel({
      store,
      actor: user,
      runId: `turn_${randomUUID()}`,
      purpose: "planning",
      preferred: config,
      prompt,
      maxInputChars: 12_000
    });
    const parsed = agentTurnDecisionModelSchema.parse(extractJsonObject(raw));
    return finalizeAgentTurnDecision(message, snapshots, parsed);
  } catch {
    return fallback;
  }
}
