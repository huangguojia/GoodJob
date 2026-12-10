// 导航目录与导航目标解析
import { TOOL_RISKS, modelStepSchema } from "./catalog.js";
import { asText } from "./execute.js";
import { AgentPlanContext } from "./types.js";
import { z } from "zod";

export const AGENT_NAVIGATION_CATALOG = [
  { view: "dashboard", title: "工作台", phrases: ["工作台", "首页", "今日概览", "经营概览", "晨会视图", "待办看板"] },
  { view: "lead-finder", title: "自动获客", phrases: ["自动获客", "搜客户", "找客户", "开发客户", "找采购商", "搜索企业", "获客任务"] },
  { view: "prospect-list", title: "搜客清单", phrases: ["搜客清单", "搜客结果", "候选企业", "候选客户", "搜到的客户", "获客清单"] },
  { view: "leads", title: "线索管理", phrases: ["线索管理", "线索列表", "潜在线索", "潜客", "线索回收站", "转化线索"] },
  { view: "customers", title: "客户", phrases: ["客户管理", "客户列表", "客户档案", "客户资料", "客户信息", "联系人资料"] },
  { view: "pipeline", title: "商机", phrases: ["商机", "销售管道", "机会管道", "报价阶段", "成交进度", "赢单", "丢单"] },
  { view: "customer-pool", title: "客户公池", phrases: ["客户公池", "公海客户", "公池客户", "领取客户", "释放客户", "无人跟进客户"] },
  { view: "whatsapp", title: "Communication", phrases: ["communication", "whatsapp", "聊天", "客户会话", "消息会话", "扫码绑定", "联系客户"] },
  { view: "reminders", title: "跟进提醒", phrases: ["跟进提醒", "提醒规则", "到期提醒", "逾期提醒", "客户提醒"] },
  { view: "memos", title: "备忘录", phrases: ["备忘录", "备忘", "个人笔记", "工作笔记", "记事"] },
  { view: "plan-growth", title: "计划任务", phrases: ["计划任务", "增长计划", "年度计划", "月度计划", "目标计划", "任务计划"] },
  { view: "documents", title: "单据平台", phrases: ["单据平台", "写单据", "做单据", "贸易单据", "外贸单据", "pi", "形式发票", "proforma invoice", "ci", "商业发票", "commercial invoice", "装箱单", "packing list", "报关资料", "订单文件"] },
  { view: "commission", title: "提成对账", phrases: ["提成对账", "销售提成", "佣金", "提成核算", "业绩对账", "提成记录"] },
  { view: "reports", title: "报表", phrases: ["经营报表", "销售报表", "数据报表", "业绩分析", "漏斗报表", "统计报表"] },
  { view: "tools", title: "小工具", phrases: ["小工具", "业务工具", "ocr", "图片识别", "汇率工具"] },
  { view: "knowledge", title: "资料维护", phrases: ["资料维护", "产品资料", "证书资料", "素材库", "业务资料库"] },
  { view: "exam", title: "在线考试", phrases: ["在线考试", "参加考试", "业务考试", "产品考试", "答题"] },
  { view: "wecom", title: "企业微信", phrases: ["企业微信", "企微", "wecom"] },
  { view: "daily-reports", title: "团队日报", phrases: ["团队日报", "销售日报", "写日报", "看日报", "日报汇总"] },
  { view: "competitors", title: "竞争公司", phrases: ["竞争公司", "竞争对手", "竞品公司", "竞对资料", "竞争分析"] },
  { view: "cases", title: "成功案例", phrases: ["成功案例", "客户案例", "成交案例", "项目案例", "案例库"] },
  { view: "problems", title: "问题清单", phrases: ["问题清单", "业务问题", "待解决问题", "问题协作", "异常问题"] },
  { view: "imports", title: "导入导出", phrases: ["导入导出", "导入excel", "导出excel", "批量导入", "数据导入", "数据导出"] },
  { view: "ai-config", title: "AI配置", phrases: ["ai配置", "模型配置", "配置模型", "配置大模型", "api key", "apikey", "大模型设置"] },
  { view: "settings", title: "系统设置", phrases: ["系统设置", "账号管理", "权限设置", "公司资料", "团队账号", "用户管理"] },
  { view: "profile", title: "个人设置", phrases: ["个人设置", "个人资料", "发件邮箱", "smtp", "邮件签名", "个人配置"] },
  { view: "ai-agent", title: "AI Agent", phrases: ["ai agent", "智能助手", "业务助手", "智能体"] },
  { view: "sales-distillation", title: "销售训练", phrases: ["销售训练", "业务员训练", "能力蒸馏", "业务员蒸馏", "团队打法", "销售打法"] },
  { view: "development-email", title: "开发信", phrases: ["开发信", "写开发信", "开发邮件", "客户开发邮件", "冷邮件", "cold email", "外贸邮件", "邮件草稿"] },
  { view: "ai-research", title: "AI背调", phrases: ["ai背调", "客户背调", "线索背调", "企业调查", "背景调查", "查公司背景"] }
] as const;

const AGENT_NAVIGATION_VIEWS = new Set<string>(AGENT_NAVIGATION_CATALOG.map((item) => item.view));

export function normalizeAgentNavigationView(value: unknown) {
  const requested = asText(value).trim().toLowerCase();
  const aliases: Record<string, string> = {
    home: "dashboard",
    workbench: "dashboard",
    prospecting: "lead-finder",
    prospects: "prospect-list",
    lead: "leads",
    customer: "customers",
    deals: "pipeline",
    deal: "pipeline",
    opportunities: "pipeline",
    opportunity: "pipeline",
    "customer_pool": "customer-pool",
    "public-pool": "customer-pool",
    communication: "whatsapp",
    "development_email": "development-email",
    "trade-documents": "documents",
    document: "documents",
    documents: "documents",
    invoices: "documents",
    commission: "commission",
    analytics: "reports",
    "daily_report": "daily-reports",
    competitors: "competitors",
    cases: "cases",
    problems: "problems",
    "import-export": "imports",
    configuration: "settings",
    research: "ai-research",
    distillation: "sales-distillation"
  };
  const normalized = aliases[requested] || requested;
  return AGENT_NAVIGATION_VIEWS.has(normalized) ? normalized : "";
}

export function navigationText(value: string) {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

function navigationBigrams(value: string) {
  if (value.length < 2) return new Set(value ? [value] : []);
  return new Set(Array.from({ length: value.length - 1 }, (_, index) => value.slice(index, index + 2)));
}

export function resolveAgentNavigationTarget(goal: string) {
  const query = navigationText(goal);
  if (!query) return null;
  let best: { view: string; title: string; score: number; matchedTerms: string[] } | null = null;
  for (const route of AGENT_NAVIGATION_CATALOG) {
    const candidates = [route.title, route.view, ...route.phrases];
    const matches: Array<{ term: string; score: number }> = [];
    for (const candidate of candidates) {
      const term = navigationText(candidate);
      if (!term) continue;
      if (query === term) {
        matches.push({ term: candidate, score: 100 });
        continue;
      }
      if (query.includes(term)) {
        matches.push({ term: candidate, score: Math.min(96, 44 + term.length * 6) });
        continue;
      }
      if (term.length >= 3) {
        const queryPairs = navigationBigrams(query);
        const termPairs = navigationBigrams(term);
        const overlap = [...termPairs].filter((item) => queryPairs.has(item)).length;
        const similarity = overlap / Math.max(termPairs.size, 1);
        if (similarity >= 0.66) matches.push({ term: candidate, score: Math.round(30 + similarity * 35) });
      }
    }
    if (!matches.length) continue;
    matches.sort((left, right) => right.score - left.score || right.term.length - left.term.length);
    const score = Math.min(100, matches[0]!.score + Math.min(8, (matches.length - 1) * 2));
    const match = { view: route.view, title: route.title, score, matchedTerms: matches.slice(0, 3).map((item) => item.term) };
    if (!best || match.score > best.score || (match.score === best.score && match.matchedTerms[0]!.length > best.matchedTerms[0]!.length)) best = match;
  }
  return best && best.score >= 48 ? best : null;
}

export function explicitNavigationIntent(goal: string) {
  return /(打开|进入|跳转|切换|前往|带我去|导航到|去到|在哪(?:里|儿)?|哪个页面|哪个界面)/u.test(goal)
    || /(?:我要|我想|我需要|帮我|给我).{0,8}(?:写|做|处理|管理|维护|查看|看看|看|找|用|配置|设置)/u.test(goal);
}

export function normalizedContext(context: AgentPlanContext = {}) {
  return {
    conversationId: asText(context.conversationId).slice(0, 100),
    activeView: asText(context.activeView).slice(0, 80),
    selectedCustomerId: asText(context.selectedCustomerId).slice(0, 120),
    selectedDealId: asText(context.selectedDealId).slice(0, 120),
    selectedLeadId: asText(context.selectedLeadId).slice(0, 120),
    selectedCustomerIds: Array.isArray(context.selectedCustomerIds)
      ? context.selectedCustomerIds.filter((item) => typeof item === "string").slice(0, 20)
      : []
  };
}

export function explicitReadOnlyIntent(goal: string) {
  return /(只读|仅查看|只查看|只检查|只分析|不要修改|不修改|不要创建|不创建|不要新增|不新增|无需修改|无需创建|不要写入|不写入|不要发送|不发送)/u.test(goal);
}

export function delegatesSafeDataSynthesis(goal: string) {
  return /((?:你(?:自己|来)?|自己)编|编(?:一套|一些|点)?数据|模拟(?:一套|一些|点)?数据|随便(?:填|编|写)|自行(?:填写|补充|补齐|完善|生成)|自动(?:填写|补充|补齐|完善|生成)|(?:你|自己)看着(?:填|编|来|处理)|看着来|其(?:他|它|余).{0,8}(?:你(?:自己)?编|补齐|补充|填写)|自拟|你来定)/u.test(goal);
}

export function explicitExecutionIntent(goal: string) {
  if (explicitReadOnlyIntent(goal)) return false;
  return /(?:新增|新建|创建|生成|制作|录入|添加|加|建|记录|记一条|记个|记住|写入|更新|修改|改成|改为|设置|标记|完成|提交|保存|导入|导出|下载|同步|领取|转为|关联|安排|启用|停用|运行|执行|重试|取消)/u.test(goal)
    || /做(?:一个|一份|个|份)?\s*(?:PI|CI|形式发票|商业发票|单据)/iu.test(goal)
    || /\b(?:POST|PUT|PATCH|DELETE)\s+\/api\//iu.test(goal)
    || delegatesSafeDataSynthesis(goal);
}

export function explicitApiInstruction(goal: string) {
  return /^\s*(GET|POST|PUT|PATCH|DELETE)\s+\/api\//iu.test(goal);
}

export function highFreedomReasoningRequested(goal: string) {
  return /(高自由度|深度推理|自主探索|自行拆解|自己找接口|完整推理)/u.test(goal);
}

export function onlyReadFallback(steps: Array<z.infer<typeof modelStepSchema>>) {
  return steps.length === 0 || steps.every((step) => TOOL_RISKS[step.tool] === "read");
}

export function delegatedCatalogFallback(goal: string): Array<z.infer<typeof modelStepSchema>> {
  const rules: Array<[RegExp, string]> = [
    [/(客户)/u, "customers"], [/(线索)/u, "leads"], [/(商机)/u, "deals"], [/(待办)/u, "todos"], [/(备忘)/u, "memos"],
    [/(单据|PI|CI|形式发票|商业发票)/iu, "trade-documents"], [/(提醒)/u, "reminders"], [/(问题)/u, "problems"],
    [/(竞品)/u, "competitors"], [/(案例)/u, "case-studies"], [/(知识|资料)/u, "knowledge"], [/(考试|题目|题库)/u, "exams"],
    [/(日报)/u, "daily-reports"], [/(提成)/u, "commission"], [/(计划任务|执行计划)/u, "plan-tasks"], [/(搜客|获客)/u, "prospect"]
  ];
  const query = rules.find(([pattern]) => pattern.test(goal))?.[1] || "";
  return [{ tool: "api.catalog", title: `读取${query || "业务"}接口契约并自动补齐数据`, input: { query, method: "POST", limit: 30 } }];
}

export function syntheticRecordName(entity: "客户" | "线索" | "备忘录") {
  return `AI模拟${entity}-${Date.now().toString().slice(-6)}`;
}
