/**
 * Agent 模块里的纯标签映射。
 *
 * 这类"键 → 中文名"的常量原来放在视图模块 agent.ts 里，结果 sales-training.ts
 * （首屏主包内的报表渲染）为了一个字符串映射不得不静态引入整个 agent 包（111 KB）。
 * 按 DEVELOPMENT_DECISIONS.md 的规则，跨模块共享的纯常量不放在视图包里。
 */
import type { SalesDistillationMetrics } from "./models/customer";

export function salesDistillationMetricLabel(key: keyof SalesDistillationMetrics) {
  return ({
    customerCount: "客户",
    leadCount: "有效线索",
    activeDealCount: "活跃商机",
    wonDealCount: "成交商机",
    wonAmount: "成交金额",
    followupCount: "跟进记录",
    completedTodoCount: "完成待办",
    reportCount: "日报"
  } as Record<keyof SalesDistillationMetrics, string>)[key];
}
