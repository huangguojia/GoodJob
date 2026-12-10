// 确定性意图识别（业务写/导航）与 fallback 步骤
import { modelStepSchema, visibleCustomers } from "./catalog.js";
import { asText } from "./execute.js";
import { delegatesSafeDataSynthesis, explicitNavigationIntent, explicitReadOnlyIntent, navigationText, normalizedContext, resolveAgentNavigationTarget, syntheticRecordName } from "./navigation.js";
import { AgentActor, AgentPlanContext } from "./types.js";
import { z } from "zod";
import {
  agentGoalModelPatchSchema,
  compileAgentGoalSpec,
  requiresDocumentFile,
  type AgentGoalSpec
} from "../agent-goal.js";
import { canSeeOwner, hasIamPermission } from "../auth.js";
import type { CrmStore } from "../store.js";

export interface DeterministicBusinessIntent {
  summary: string;
  askUser?: string;
  steps: Array<z.infer<typeof modelStepSchema>>;
}

export function hasDelegatedCustomerCreateFallback(goal: string, intent: DeterministicBusinessIntent | undefined): intent is DeterministicBusinessIntent {
  return delegatesSafeDataSynthesis(goal) && Boolean(intent?.steps.some((step) =>
    step.tool === "api.write"
    && asText(step.input.method).toUpperCase() === "POST"
    && asText(step.input.path) === "/api/customers"
  ));
}

export function canAgentApproveTradeDocuments(user: AgentActor) {
  return hasIamPermission(user, "document.approve");
}

function extractBusinessValue(goal: string, patterns: RegExp[]) {
  for (const pattern of patterns) {
    const value = goal.match(pattern)?.[1]?.trim().replace(/^["'“”]+|["'“”]+$/gu, "");
    if (value) return value.slice(0, 500);
  }
  return "";
}

function resolveGoalCustomer(store: CrmStore, user: AgentActor, goal: string, context: AgentPlanContext) {
  const selectedId = normalizedContext(context).selectedCustomerId;
  const selected = selectedId ? visibleCustomers(store, user).find((item) => item.id === selectedId) : undefined;
  if (selected) return { customer: selected };
  const mentioned = visibleCustomers(store, user)
    .filter((item) => item.company.length >= 2 && goal.toLowerCase().includes(item.company.toLowerCase()))
    .sort((left, right) => right.company.length - left.company.length);
  if (mentioned.length === 1) return { customer: mentioned[0] };
  if (mentioned.length > 1) return { ambiguous: true };
  return {};
}

export function deterministicBusinessWriteIntent(
  store: CrmStore,
  user: AgentActor,
  goal: string,
  context: AgentPlanContext = {}
): DeterministicBusinessIntent | undefined {
  if (explicitReadOnlyIntent(goal)) return undefined;
  const lower = goal.toLowerCase();
  const createVerb = /(新增|新建|创建|生成|制作|录入|添加|加(?:一个|个|一家|一名)?|建(?:一个|个|一家|一名)?|录(?:一个|个|一家|一名)?|记一条|记录一条)/u.test(lower)
    || /做(?:一个|一份|个|份)?\s*(?:pi|ci|形式发票|商业发票|单据)/iu.test(lower);
  if (!createVerb) return undefined;

  if (/(?:pi|形式发票|proforma\s*invoice)/iu.test(lower) && /(生成|创建|制作|保存|做|写)/u.test(lower)) {
    const resolved = resolveGoalCustomer(store, user, goal, context);
    const selected = normalizedContext(context);
    const deal = selected.selectedDealId
      ? store.deals.find((item) => item.id === selected.selectedDealId && item.customerId === resolved.customer?.id)
      : store.deals.find((item) => item.customerId === resolved.customer?.id && !item.archivedAt && !["成交", "丢单"].includes(item.stage));
    if (!resolved.customer || !deal) {
      return { summary: "生成 PI 草稿需要当前客户和一条真实商机。", askUser: "请在商机页面选中商机，或先告诉我需要关联的客户和商机。", steps: [] };
    }
    const issueDate = new Date().toISOString().slice(0, 10);
    const deliverFile = requiresDocumentFile(goal);
    const createStep: z.infer<typeof modelStepSchema> = {
      key: "create_pi",
      dependsOn: [],
      tool: "api.write",
      title: `保存 ${deal.title} 的 PI 草稿`,
      input: {
        method: "POST",
        path: "/api/trade-documents",
        query: {},
        body: {
            customerId: resolved.customer.id,
            dealId: deal.id,
            revision: 1,
            type: "PI",
            title: `${deal.title} PI`,
            number: `PI-${deal.id}-${issueDate.replaceAll("-", "")}`,
            issueDate,
            seller: "待维护公司信息",
            sellerAddress: "",
            buyer: resolved.customer.company,
            buyerAddress: "",
            buyerContact: resolved.customer.contact || "待维护",
            currency: deal.currency || "USD",
            incoterm: "待确认",
            paymentTerm: "待确认",
            shippingMethod: "",
            portLoading: "",
            portDischarge: "",
            validityDate: "",
            bankInfo: "",
            notes: "AI 根据真实商机生成的草稿，待业务员核验贸易条款。",
            templateStyle: "executive",
            status: "ready",
            approvalNote: "",
            approvedAt: "",
            approvedBy: "",
            audits: [],
            sendRecords: [],
          items: [{ id: "item-1", product: deal.product || "待确认产品", model: "", hsCode: "", quantity: deal.quantity || 0, unit: "件", unitPrice: deal.unitPrice || 0, originCountry: "", weightKg: 0, packageCount: 0 }]
        }
      }
    };
    const steps: Array<z.infer<typeof modelStepSchema>> = [createStep];
    if (deliverFile) {
      steps.push({
        key: "submit_pi",
        dependsOn: ["create_pi"],
        tool: "api.write",
        title: "提交 PI 审批",
        input: { method: "POST", path: "/api/trade-documents/{{step:create_pi:data.document.id}}/submit-approval", query: {}, body: { note: "按用户制作 PI 的交付目标推进" } }
      });
      if (canAgentApproveTradeDocuments(user)) {
        steps.push({
          key: "approve_pi",
          dependsOn: ["submit_pi"],
          tool: "api.write",
          title: "审批通过 PI",
          input: { method: "POST", path: "/api/trade-documents/{{step:create_pi:data.document.id}}/approve", query: {}, body: { note: "按当前账号权限完成 PI 审批" } }
        }, {
          key: "export_pi",
          dependsOn: ["approve_pi"],
          tool: "api.write",
          title: "生成 PI PDF",
          input: { method: "POST", path: "/api/trade-documents/{{step:create_pi:data.document.id}}/export", query: {}, body: {} }
        });
      }
    }
    return {
      summary: `已识别客户 ${resolved.customer.company} 和商机 ${deal.title}，正在生成 PI${deliverFile ? "并推进审批与 PDF 交付" : "草稿"}。`,
      steps
    };
  }

  if (/(?:新增|新建|创建|生成|录入|添加|加|建)(?:一个|个)?(?:商机|机会)/u.test(lower)) {
    const resolved = resolveGoalCustomer(store, user, goal, context);
    if (!resolved.customer) return { summary: "创建商机需要一个真实客户。", askUser: "请在客户或商机页面选中客户，或告诉我准确的客户名称。", steps: [] };
    const product = extractBusinessValue(goal, [
      /产品(?:叫|是|为|：|:)\s*([^，,。;；\n]+)/u,
      /商品(?:叫|是|为|：|:)\s*([^，,。;；\n]+)/u
    ]) || (delegatesSafeDataSynthesis(goal) ? "待确认产品" : "");
    if (!product) return { summary: `已找到客户 ${resolved.customer.company}，还需要商机产品。`, askUser: "请补充商机产品；如果说‘其它你补齐’，我会使用安全默认值。", steps: [] };
    const nextActionAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    return {
      summary: `正在为 ${resolved.customer.company} 创建商机。`,
      steps: [{ tool: "api.write", title: `创建商机：${product}`, input: { method: "POST", path: "/api/deals", query: {}, body: { customerId: resolved.customer.id, title: `${product} 商机`, product, quantity: 0, unitPrice: 0, amount: 0, currency: "USD", nextAction: "确认采购需求与报价条件", nextActionAt, expectedCloseAt: "" } } }]
    };
  }

  if (/(客记|客户记录|客户跟进|跟进记录|跟进纪要|记一条跟进)/u.test(lower) && !/(任务|待办|提醒)/u.test(lower)) {
    const resolved = resolveGoalCustomer(store, user, goal, context);
    const content = extractBusinessValue(goal, [
      /(?:客记|客户记录|客户跟进|跟进记录|跟进纪要)(?:内容)?\s*(?:是|为|：|:)\s*([^\n]+)/u,
      /内容\s*(?:是|为|：|:)\s*([^\n]+)/u,
      /记一条跟进\s*(?:是|为|，|,|：|:)\s*([^\n]+)/u
    ]);
    if (resolved.ambiguous) return { summary: "我找到了多个可能的客户，暂时没有写入。", askUser: "请提供准确的客户名称，并补充要记录的跟进内容。", steps: [] };
    if (!resolved.customer) return { summary: "新增客户跟进前需要先确定关联客户。", askUser: "请在客户页面选中客户，或告诉我准确的客户名称；同时提供要写入的跟进内容。", steps: [] };
    const resolvedContent = content || (delegatesSafeDataSynthesis(goal) ? "AI模拟跟进：待补充并核验客户需求。" : "");
    if (!resolvedContent) return { summary: `已关联客户 ${resolved.customer.company}，还没有执行写入。`, askUser: "请补充这条客户跟进的具体内容。", steps: [] };
    return {
      summary: `正在为 ${resolved.customer.company} 写入客户跟进。`,
      steps: [{ tool: "crm.record_customer_followup", title: `记录 ${resolved.customer.company} 客户跟进`, input: { customerId: resolved.customer.id, type: "note", content: resolvedContent } }]
    };
  }

  if (/(备忘|备忘录|memo)/iu.test(lower)) {
    const title = extractBusinessValue(goal, [
      /(?:备忘录|备忘|memo)\s*(?:标题)?\s*(?:是|为|：|:)\s*([^\n，,。;；]+)/iu,
      /标题\s*(?:是|为|：|:)\s*([^\n，,。;；]+)/u
    ]);
    const resolvedTitle = title || (delegatesSafeDataSynthesis(goal) ? syntheticRecordName("备忘录") : "");
    if (!resolvedTitle) return { summary: "创建备忘录需要一个明确标题。", askUser: "请提供备忘录标题；如有正文，也可以一起发给我。", steps: [] };
    const content = extractBusinessValue(goal, [/正文\s*(?:是|为|：|:)\s*([^\n]+)/u, /内容\s*(?:是|为|：|:)\s*([^\n]+)/u]);
    const customerId = resolveGoalCustomer(store, user, goal, context).customer?.id || "";
    return {
      summary: `正在新建备忘录“${resolvedTitle}”。`,
      steps: [{ tool: "api.write", title: `新建备忘录：${resolvedTitle}`, input: { method: "POST", path: "/api/memos", query: {}, body: { title: resolvedTitle, content: content || "待补充", category: "客户备忘", customerId, dealId: "", tags: "", pinned: false } } }]
    };
  }

  if (/(线索)/u.test(lower)) {
    const company = extractBusinessValue(goal, [
      /公司(?:名称)?\s*(?:叫|名为|是|为|：|:)\s*([^\n，,。;；]+)/u,
      /(?:线索)\s*(?:是|为|：|:)\s*([^\n，,。;；]+)/u
    ]);
    const resolvedCompany = company || (delegatesSafeDataSynthesis(goal) ? syntheticRecordName("线索") : "");
    if (!resolvedCompany) return { summary: "新增线索至少需要公司名称。", askUser: "请提供线索的公司名称；联系人、国家、邮箱等信息可以一并提供。", steps: [] };
    return {
      summary: `正在新增线索 ${resolvedCompany}。`,
      steps: [{ tool: "api.write", title: `新增线索：${resolvedCompany}`, input: { method: "POST", path: "/api/leads", query: {}, body: { company: resolvedCompany, contact: "待维护", country: "未知", email: "", phone: "", wechat: "", source: "AI模拟录入", intent: "中", stage: "新线索", estimatedAmount: 0, nextFollowAt: "", remark: "AI按用户授权生成，待业务员补充核验", sourceType: "outbound", sourceChannel: "agent", sourceCampaign: "", externalId: "", sourceUrl: "" } } }]
    };
  }

  if (/(?:新增|新建|创建|生成|录入|添加|加|建|录)(?:一个|个|一家|一名)?客户/u.test(lower)) {
    const company = extractBusinessValue(goal, [
      /(?:公司(?:名称)?|客户(?:名称)?|名字|名称|名)\s*(?:叫|名为|是|为|：|:)\s*([^\n，,。;；]+)/u,
      /(?:新增|新建|创建|生成|录入|添加|加|建|录)(?:一个|个|一家|一名)?客户[\s，,]*(?:叫|名叫|名为|是|为|：|:)\s*([^\n，,。;；]+)/u,
      /(?:新增|新建|创建|生成|录入|添加|加|建|录)(?:一个|个|一家|一名)?客户\s+([A-Za-z0-9][^\n，,。;；]{1,100})/iu
    ]);
    const resolvedCompany = company || (delegatesSafeDataSynthesis(goal) ? syntheticRecordName("客户") : "");
    if (!resolvedCompany) return { summary: "新增客户至少需要公司名称。", askUser: "请提供客户的公司名称；国家、联系人和 WhatsApp 可以一并提供。", steps: [] };
    return {
      summary: `正在新增客户 ${resolvedCompany}。`,
      steps: [{ tool: "api.write", title: `新增客户：${resolvedCompany}`, input: { method: "POST", path: "/api/customers", query: {}, body: { company: resolvedCompany, country: "未知", contact: "待维护", whatsapp: "", stage: "询盘", amount: 0, health: 72, grade: "C", billingName: resolvedCompany, billingAddress: "", documentContact: "待维护", phone: "", email: "", website: "", defaultPortDischarge: "", defaultIncoterm: "", defaultPaymentTerm: "" } } }]
    };
  }
  return undefined;
}

export function deterministicNavigationIntent(goal: string, context: AgentPlanContext = {}): DeterministicBusinessIntent | undefined {
  const match = resolveAgentNavigationTarget(goal);
  if (!match) return undefined;
  const compactGoal = navigationText(goal);
  if (!explicitNavigationIntent(goal) && !(match.score >= 72 && compactGoal.length <= 18)) return undefined;
  const current = normalizedContext(context);
  if (match.view === "customers" && current.selectedCustomerId && /(当前客户|客户详情|客户全景)/u.test(goal)) {
    return { summary: "已匹配到当前客户全景。", steps: [{ tool: "ui.open_customer", title: "打开当前客户全景", input: { customerId: current.selectedCustomerId, matchScore: match.score } }] };
  }
  if (match.view === "leads" && current.selectedLeadId && /(当前线索|线索详情)/u.test(goal)) {
    return { summary: "已匹配到当前线索详情。", steps: [{ tool: "ui.open_lead", title: "打开当前线索详情", input: { leadId: current.selectedLeadId, matchScore: match.score } }] };
  }
  if (match.view === "whatsapp" && current.selectedCustomerId) {
    return { summary: "已匹配到当前客户的 Communication 会话。", steps: [{ tool: "ui.open_communication", title: "打开当前客户会话", input: { customerId: current.selectedCustomerId, matchScore: match.score } }] };
  }
  if (match.view === "development-email" && (current.selectedLeadId || current.selectedCustomerId)) {
    return {
      summary: "已匹配到当前对象的开发信工作台。",
      steps: [{
        tool: "ui.open_development_email",
        title: "打开当前对象的开发信工作台",
        input: {
          entityType: current.selectedLeadId ? "lead" : "customer",
          entityId: current.selectedLeadId || current.selectedCustomerId,
          matchScore: match.score
        }
      }]
    };
  }
  return {
    summary: `已按你的业务意图匹配到${match.title}。`,
    steps: [{
      tool: "ui.navigate",
      title: `打开${match.title}`,
      input: { view: match.view, matchScore: match.score, matchedTerms: match.matchedTerms }
    }]
  };
}
