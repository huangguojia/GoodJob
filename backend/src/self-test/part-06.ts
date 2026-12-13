// self-test 第 6/7 段：原 try 块第 2303–2716 行，162 条语句、65 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request } from "./harness.js";

export async function runSelfTestPart6(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const adminToken = ctx.adminToken;
  const archivedDeal = ctx.archivedDeal;
  const commissionMonth = ctx.commissionMonth;
  const commissionRecalc = ctx.commissionRecalc;
  const commissionRecord = ctx.commissionRecord;
  const deals = ctx.deals;
  const managerToken = ctx.managerToken;
  const miaToken = ctx.miaToken;
  const newDeal = ctx.newDeal;
  const salesDeals = ctx.salesDeals;
  const salesToken = ctx.salesToken;
  // <<< self-test ctx-in
const commissionCalculation = commissionRecalc.json.calculations?.find((item: { ownerId: string }) => item.ownerId === archivedDeal.json.deal.ownerId);
if (!commissionRecalc.response.ok || !commissionCalculation || commissionCalculation.autoCommission !== 3283.2 || commissionCalculation.salesAmount !== 82080) {
    throw new Error("commission exact calculation failed");
  }
const calculatedItem = commissionRecalc.json.items?.find((item: { recordId: string }) => item.recordId === commissionRecord.id);
if (!calculatedItem?.ruleSnapshotJson?.includes("82080 × 4% = 3283.2")) throw new Error("commission calculation snapshot must explain formula");
const salesManualCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/manual-item`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ itemType: "bonus", manualAmount: 50, remark: "越权奖金项" })
  });
if (salesManualCommission.response.status !== 403) throw new Error("sales must not adjust commission manually");
const commissionManual = await request(`/api/commission/calculations/${commissionCalculation.id}/manual-item`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ itemType: "bonus", manualAmount: 50, recordId: commissionRecord.id, remark: "自测奖金项" })
  });
if (!commissionManual.response.ok || commissionManual.json.calculation.finalCommission <= commissionCalculation.finalCommission) throw new Error("commission manual item failed");
const reviewedCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/review`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!reviewedCommission.response.ok || reviewedCommission.json.calculation.status !== "reviewed") throw new Error("commission review failed");
const lockedCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/lock`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!lockedCommission.response.ok || lockedCommission.json.calculation.status !== "locked") throw new Error("commission lock failed");
const editLockedCommissionRecord = await request(`/api/commission/sales-records/${commissionRecord.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ salesAmount: 12000, editNote: "锁定后越权修改" })
  });
if (editLockedCommissionRecord.response.status !== 400) throw new Error("locked commission record must reject edit");
const recalcLockedCommission = await request("/api/commission/calculations/recalculate", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ month: commissionMonth, ownerId: "u_sales_shirley" })
  });
if (recalcLockedCommission.response.status !== 409) throw new Error("locked commission must reject recalculate");
const adjustLockedCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/manual-item`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ itemType: "bonus", manualAmount: 1, remark: "锁定后调整" })
  });
if (adjustLockedCommission.response.status !== 400) throw new Error("locked commission must reject manual adjustment");
const commissionExport = await request("/api/commission/export", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ month: commissionMonth, ownerId: "u_sales_shirley", scopeType: "self", fileType: "xlsx" })
  });
if (!commissionExport.response.ok || !commissionExport.json.rows?.length || commissionExport.json.rows.some((row: Record<string, unknown>) => "finalCommission" in row)) {
    throw new Error("commission detail export must not repeat monthly final commission");
  }
if (commissionExport.json.summaryRows?.length !== 1 || commissionExport.json.summaryRows[0].finalCommission !== commissionManual.json.calculation.finalCommission) {
    throw new Error("commission summary export failed");
  }
const salesUnlockCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/unlock`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ reason: "销售越权解锁测试" })
  });
if (salesUnlockCommission.response.status !== 403) throw new Error("sales must not unlock commission calculation");
const unlockedCommission = await request(`/api/commission/calculations/${commissionCalculation.id}/unlock`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reason: "自测需要修正财务汇率" })
  });
if (!unlockedCommission.response.ok || unlockedCommission.json.calculation.version !== 2 || unlockedCommission.json.historyCalculation.isCurrent !== false) {
    throw new Error("commission unlock must preserve history and create new version");
  }
const lostDeal = await request("/api/deals", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ customerId: "c2", title: "自动化丢单商机", product: "测试样品", quantity: 8, unitPrice: 1000, currency: "USD", nextAction: "确认客户最终选择", nextActionAt: "2026-07-12", expectedCloseAt: "2026-08-20" })
  });
const markedLost = await request(`/api/deals/${lostDeal.json.deal.id}/lost`, {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ category: "价格原因", reason: "客户选择了更低价竞品", revisitAt: "2026-10-01" })
  });
if (!markedLost.response.ok || markedLost.json.deal.stage !== "丢单" || !markedLost.json.deal.closedAt || markedLost.json.deal.lostReasonCategory !== "价格原因") throw new Error("deal lost failed");
const stage = await request("/api/deals/d1/stage", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ stage: "样品", result: "客户同意先做样品测试", nextAction: "确认样品寄出", nextActionAt: "2026-07-14", expectedCloseAt: "2026-07-25" })
  });
if (!stage.response.ok || stage.json.deal.stage !== "样品") throw new Error("deal stage update failed");
const dealsAfterWorkflow = await request("/api/deals", { headers: { authorization: `Bearer ${managerToken}` } });
if (!dealsAfterWorkflow.json.events.some((event: { dealId: string; type: string }) => event.dealId === newDeal.json.deal.id && event.type === "won")) throw new Error("deal events should persist workflow history");
const closedDeals = await request("/api/deals/closed?page=1&pageSize=5&status=丢单&keyword=自动化丢单", { headers: { authorization: `Bearer ${managerToken}` } });
if (!closedDeals.response.ok || closedDeals.json.total < 1 || closedDeals.json.deals[0]?.lostReasonCategory !== "价格原因") throw new Error("closed deal query failed");
const salesLeadScope = await request("/api/leads", { headers: { authorization: `Bearer ${salesToken}` } });
const salesLeadTrashScope = await request("/api/leads?trash=true", { headers: { authorization: `Bearer ${salesToken}` } });
const dashboard = await request("/api/dashboard/summary", { headers: { authorization: `Bearer ${salesToken}` } });
if (!dashboard.response.ok || !dashboard.json.briefing?.title || !Array.isArray(dashboard.json.schedule)) throw new Error("dashboard summary aggregation failed");
if (!Array.isArray(dashboard.json.leadFunnel?.stages) || dashboard.json.leadFunnel.stages.length !== 5) throw new Error("lead funnel aggregation failed");
if (dashboard.json.leadFunnel.stages[0]?.count !== salesLeadScope.json.leads.length) throw new Error("sales lead funnel must show the current salesperson's active visible lead scope");
if (dashboard.json.leadFunnel.filteredOut !== salesLeadTrashScope.json.leads.length) throw new Error("sales lead funnel must report filtered leads separately");
if (dashboard.json.leadFunnel.stages.some((stage: { count: number; conversionRate: number }) => stage.count < 0 || stage.conversionRate < 0 || stage.conversionRate > 100)) throw new Error("lead funnel values must stay within valid ranges");
if (!dashboard.json.briefing?.basis || !dashboard.json.briefing?.action || !dashboard.json.briefing?.impact) throw new Error("dashboard briefing guidance failed");
if (dashboard.json.scopeLabels?.business !== "本人业务" || dashboard.json.scopeLabels?.todos !== "本人待办") throw new Error("sales dashboard scope labels failed");
if (dashboard.json.briefing?.riskLabel !== "本人名下风险") throw new Error("sales dashboard risk label failed");
if (!dashboard.json.periods?.today || !dashboard.json.periods?.week || !dashboard.json.periods?.month) throw new Error("dashboard period summaries missing");
for (const period of Object.values(dashboard.json.periods) as Array<Record<string, unknown>>) {
    if (typeof period.pendingTodos !== "number" || typeof period.highPriorityTodos !== "number" || typeof period.newLeads !== "number") {
      throw new Error("dashboard period activity metrics missing");
    }
    const briefing = period.briefing as Record<string, unknown>;
    if (!briefing?.title || !briefing?.description || !briefing?.basis || !briefing?.action || !briefing?.impact) {
      throw new Error("dashboard period briefing missing");
    }
  }
const salesVisibleDealIds = new Set(salesDeals.json.deals.map((deal: { id: string }) => deal.id));
const expectedSalesMonthDeals = salesDeals.json.deals.filter((deal: { expectedCloseAt?: string; stage: string; archivedAt?: string }) =>
    !deal.archivedAt &&
    deal.stage !== "成交" &&
    deal.stage !== "丢单" &&
    Boolean(deal.expectedCloseAt) &&
    deal.expectedCloseAt!.slice(0, 7) === dashboard.json.periods.month.start.slice(0, 7)
  );
if (dashboard.json.periods.month.expectedDeals !== expectedSalesMonthDeals.length) throw new Error("sales dashboard month forecast count failed");
const expectedSalesMonthAmounts = new Map<string, number>();
expectedSalesMonthDeals.forEach((deal: { currency?: string; amount: number }) => {
    const currency = deal.currency || "未设置";
    expectedSalesMonthAmounts.set(currency, (expectedSalesMonthAmounts.get(currency) || 0) + deal.amount);
  });
if (dashboard.json.periods.month.expectedAmounts.some((row: { currency: string; amount: number }) => !row.currency || typeof row.amount !== "number")) {
    throw new Error("dashboard period forecast must retain currency");
  }
if (dashboard.json.periods.month.expectedAmounts.length !== expectedSalesMonthAmounts.size) throw new Error("dashboard period forecast currency grouping failed");
for (const row of dashboard.json.periods.month.expectedAmounts as Array<{ currency: string; amount: number }>) {
    if (row.amount !== expectedSalesMonthAmounts.get(row.currency)) throw new Error("dashboard period forecast amount must match scoped deals");
  }
if (expectedSalesMonthDeals.some((deal: { id: string }) => !salesVisibleDealIds.has(deal.id))) throw new Error("dashboard period forecast leaks another salesperson");
if (typeof dashboard.json.metrics?.riskCustomers !== "number") throw new Error("dashboard risk customer metric failed");
if (typeof dashboard.json.metrics?.wecomBoundRate !== "number" || typeof dashboard.json.todoInsights?.completionRate !== "number") throw new Error("dashboard metrics aggregation failed");
if (!Array.isArray(dashboard.json.pipelineHealth) || typeof dashboard.json.pipelineHealth[0]?.count !== "number") throw new Error("pipeline health aggregation failed");
if (dashboard.json.pipelineHealth.some((item: { stage: string }) => item.stage === "丢单")) throw new Error("pipeline health should exclude lost deals");
if (dashboard.json.pipelineHealth.some((item: { stage: string }) => item.stage === "成交")) throw new Error("pipeline health should exclude won deals");
if (dashboard.json.pipelineHealth.some((item: { count: number; width: number }) => item.count === 0 && item.width !== 0)) throw new Error("empty pipeline stages should have zero width");
if (!dashboard.json.priorityTasks?.[0]?.reason || typeof dashboard.json.priorityTasks?.[0]?.score !== "number") throw new Error("priority task scoring failed");
const managerDashboard = await request("/api/dashboard/summary", { headers: { authorization: `Bearer ${managerToken}` } });
if (!managerDashboard.response.ok || managerDashboard.json.scope !== "本团队业务数据，本人待办") throw new Error("manager dashboard scope failed");
if (managerDashboard.json.scopeLabels?.business !== "本团队业务" || managerDashboard.json.scopeLabels?.todos !== "本人待办" || managerDashboard.json.briefing?.riskLabel !== "团队风险金额") throw new Error("manager dashboard scope labels failed");
if (managerDashboard.json.periods.month.expectedDeals < dashboard.json.periods.month.expectedDeals) throw new Error("manager dashboard period scope should include the salesperson");
const adminDashboard = await request("/api/dashboard/summary", { headers: { authorization: `Bearer ${adminToken}` } });
if (!adminDashboard.response.ok || adminDashboard.json.scope !== "本团队业务数据，本人待办") throw new Error("admin dashboard personal todo scope failed");
if (adminDashboard.json.scopeLabels?.business !== "本团队业务" || adminDashboard.json.scopeLabels?.todos !== "本人待办" || adminDashboard.json.briefing?.riskLabel !== "团队风险金额") throw new Error("admin dashboard scope labels failed");
const priorityBatch = await request("/api/dashboard/priority-tasks/batch-process", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!priorityBatch.response.ok || !Array.isArray(priorityBatch.json.created)) throw new Error("priority batch process failed");
if (priorityBatch.json.created.some((item: { ownerId: string }) => item.ownerId !== "u_sales_shirley")) throw new Error("priority batch should create personal todos only");
const managerTodos = await request("/api/todos", { headers: { authorization: `Bearer ${managerToken}` } });
if (!managerTodos.response.ok || managerTodos.json.todos.some((item: { ownerId: string }) => item.ownerId !== "u_manager_alex")) throw new Error("manager should only see own todos");
const adminTodos = await request("/api/todos", { headers: { authorization: `Bearer ${adminToken}` } });
if (!adminTodos.response.ok || adminTodos.json.todos.some((item: { ownerId: string }) => item.ownerId !== "u_admin")) throw new Error("admin should only see own todos");
const planTask = await request("/api/plan-tasks", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      title: "自动化计划任务",
      phase: "客户开发",
      category: "产品开拓",
      priority: "high",
      status: "planned",
      dueAt: "2026-07-13T18:00",
      target: "完成自动化计划任务自测",
      description: "验证计划任务可新增、编辑、持久化和权限隔离",
      customerId: "c1",
      dealId: "d1"
    })
  });
if (!planTask.response.ok || planTask.json.task.ownerId !== "u_sales_shirley" || planTask.json.task.customerId !== "c1" || planTask.json.task.dealId !== "d1") throw new Error("plan task create failed");
const editedPlanTask = await request(`/api/plan-tasks/${planTask.json.task.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ status: "active", target: "已更新验收目标" })
  });
if (!editedPlanTask.response.ok || editedPlanTask.json.task.status !== "active" || editedPlanTask.json.task.target !== "已更新验收目标") throw new Error("plan task edit failed");
const bypassPlanTaskCompletion = await request(`/api/plan-tasks/${planTask.json.task.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ status: "done" })
  });
if (bypassPlanTaskCompletion.response.ok) throw new Error("plan task completion should require dedicated action");
const mismatchedPlanTask = await request("/api/plan-tasks", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "错误客户商机关联", dueAt: "2026-07-13T19:00", customerId: "c3", dealId: "d1" })
  });
if (mismatchedPlanTask.response.ok) throw new Error("plan task should reject mismatched customer and deal");
const mixedLeadPlanTask = await request("/api/plan-tasks", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "错误线索客户关联", dueAt: "2026-07-13T19:00", leadId: "l1", customerId: "c1" })
  });
if (mixedLeadPlanTask.response.ok) throw new Error("plan task should reject lead mixed with customer");
const completedPlanTask = await request(`/api/plan-tasks/${planTask.json.task.id}/complete`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ result: "报价已重发，客户确认收到" })
  });
if (!completedPlanTask.response.ok || completedPlanTask.json.task.status !== "done" || !completedPlanTask.json.task.completedAt || completedPlanTask.json.task.completionResult !== "报价已重发，客户确认收到") throw new Error("plan task complete failed");
const miaPlanTasks = await request("/api/plan-tasks", { headers: { authorization: `Bearer ${miaToken}` } });
if (!miaPlanTasks.response.ok || miaPlanTasks.json.tasks.some((item: { id: string }) => item.id === planTask.json.task.id)) throw new Error("other sales should not see personal plan tasks");
const managerPlanTasks = await request("/api/plan-tasks", { headers: { authorization: `Bearer ${managerToken}` } });
if (!managerPlanTasks.response.ok || managerPlanTasks.json.tasks.some((item: { id: string }) => item.id === planTask.json.task.id)) throw new Error("manager should not see personal plan tasks");
const deletedPlanTask = await request(`/api/plan-tasks/${planTask.json.task.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!deletedPlanTask.response.ok || deletedPlanTask.json.ok !== true) throw new Error("plan task delete failed");
const cancelledPlanTask = await request("/api/plan-tasks", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "取消与改期自测", dueAt: "2026-07-13T08:00", leadId: "l1" })
  });
if (!cancelledPlanTask.response.ok || cancelledPlanTask.json.task.leadId !== "l1") throw new Error("lead-linked plan task create failed");
const rescheduledPlanTask = await request(`/api/plan-tasks/${cancelledPlanTask.json.task.id}/reschedule`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ dueAt: "2026-07-14T09:30", reason: "客户要求次日沟通" })
  });
if (!rescheduledPlanTask.response.ok || rescheduledPlanTask.json.task.dueAt !== "2026-07-14T09:30" || rescheduledPlanTask.json.task.rescheduledFrom !== "2026-07-13T08:00") throw new Error("plan task reschedule failed");
const cancelledResult = await request(`/api/plan-tasks/${cancelledPlanTask.json.task.id}/cancel`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ reason: "线索确认无效，不再跟进" })
  });
if (!cancelledResult.response.ok || cancelledResult.json.task.status !== "cancelled" || !cancelledResult.json.task.cancelledAt || cancelledResult.json.task.cancellationReason !== "线索确认无效，不再跟进") throw new Error("plan task cancel failed");
await request(`/api/plan-tasks/${cancelledPlanTask.json.task.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
const planTemplates = await request("/api/plan-templates", { headers: { authorization: `Bearer ${salesToken}` } });
if (!planTemplates.response.ok || planTemplates.json.templates.length < 15) throw new Error("plan templates seed failed");
if (!planTemplates.json.templates.some((item: { section: string }) => item.section === "execution")) throw new Error("execution templates seed failed");
const templateId = planTemplates.json.templates[0].id;
const editedTemplate = await request(`/api/plan-templates/${templateId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "自动化模板编辑", summary: "模板编辑自测", sortOrder: 1 })
  });
if (!editedTemplate.response.ok || editedTemplate.json.template.title !== "自动化模板编辑") throw new Error("plan template edit failed");
const deletedTemplate = await request(`/api/plan-templates/${templateId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!deletedTemplate.response.ok || deletedTemplate.json.ok !== true) throw new Error("plan template delete failed");
const reminders = await request("/api/reminders", { headers: { authorization: `Bearer ${salesToken}` } });
if (reminders.json.reminders.length < 2) throw new Error("reminders scope failed");
const reminder = await request("/api/reminders", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "手工提醒规则", ruleType: "inactive_customer", targetStage: "已报价", days: 0, dueAt: "按触发日期生成", channel: "站内", priority: "high", generateTodo: true })
  });
if (!reminder.response.ok || reminder.json.reminder.title !== "手工提醒规则" || reminder.json.reminder.status !== "enabled" || reminder.json.reminder.targetOwnerId !== "u_sales_shirley") throw new Error("reminder create failed");
const reminderPreview = await request(`/api/reminders/${reminder.json.reminder.id}/preview`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!reminderPreview.response.ok || typeof reminderPreview.json.creatableCount !== "number") throw new Error("reminder preview failed");
const reminderRun = await request(`/api/reminders/${reminder.json.reminder.id}/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!reminderRun.response.ok || reminderRun.json.reminder.lastRunBy !== "u_sales_shirley" || reminderRun.json.reminder.lastMatchedCount !== reminderRun.json.matchedCount) throw new Error("reminder rule run failed");
const managerReminderRun = await request(`/api/reminders/${reminder.json.reminder.id}/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (managerReminderRun.response.status !== 404) throw new Error("manager must not execute salesperson personal reminder rule");
const reminderRunAgain = await request(`/api/reminders/${reminder.json.reminder.id}/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!reminderRunAgain.response.ok || reminderRunAgain.json.createdCount !== 0 || reminderRunAgain.json.skippedCount !== reminderRunAgain.json.matchedCount) throw new Error("reminder stable dedupe failed");
const salesReminderTodos = await request("/api/todos", { headers: { authorization: `Bearer ${salesToken}` } });
const generatedReminderTodo = salesReminderTodos.json.todos.find((item: { reminderRuleId?: string }) => item.reminderRuleId === reminder.json.reminder.id);
if (!generatedReminderTodo || generatedReminderTodo.ownerId !== "u_sales_shirley" || !generatedReminderTodo.customerId || !generatedReminderTodo.triggerKey || generatedReminderTodo.historyAt) throw new Error(`reminder todo ownership or linkage failed: ${JSON.stringify({ run: reminderRun.json, todo: generatedReminderTodo })}`);
const managerReminderTodos = await request("/api/todos", { headers: { authorization: `Bearer ${managerToken}` } });
if (managerReminderTodos.json.todos.some((item: { reminderRuleId?: string }) => item.reminderRuleId === reminder.json.reminder.id)) throw new Error("manager should not receive sales reminder todo");
const reminderSnoozed = await request(`/api/todos/${generatedReminderTodo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ dueAt: "2026-07-20 09:00", snoozeReason: "客户要求下周联系" })
  });
if (!reminderSnoozed.response.ok || reminderSnoozed.json.todo.snoozeCount !== 1 || !reminderSnoozed.json.todo.snoozedFrom) throw new Error("reminder snooze audit failed");
const reminderCompleted = await request(`/api/todos/${generatedReminderTodo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ done: true, completionResult: "客户已回复，等待确认数量" })
  });
if (!reminderCompleted.response.ok || !reminderCompleted.json.todo.completedAt || reminderCompleted.json.todo.completionResult !== "客户已回复，等待确认数量") throw new Error("reminder completion audit failed");
const reminderDelete = await request(`/api/todos/${generatedReminderTodo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (reminderDelete.response.ok) throw new Error("reminder todo must not be physically deleted");
const reminderToggle = await request(`/api/reminders/${reminder.json.reminder.id}/toggle`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!reminderToggle.response.ok || reminderToggle.json.reminder.enabled !== false || reminderToggle.json.reminder.status !== "disabled") throw new Error("reminder toggle failed");
const todoTriggerKey = `self-test:todo-idempotency:${Date.now()}`;
const todo = await request("/api/todos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "可撤回待办", type: "other", priority: "normal", dueAt: "现在", related: "自测", triggerKey: todoTriggerKey })
  });
if (!todo.response.ok || todo.json.todo.done !== false) throw new Error("todo create failed");
const duplicateTodo = await request("/api/todos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "不应重复创建", type: "other", priority: "high", triggerKey: todoTriggerKey })
  });
if (!duplicateTodo.response.ok || duplicateTodo.json.todo.id !== todo.json.todo.id || duplicateTodo.json.deduplicated !== true) throw new Error("todo idempotent create failed");
const todoDone = await request(`/api/todos/${todo.json.todo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ done: true })
  });
if (!todoDone.response.ok || todoDone.json.todo.done !== true) throw new Error("todo complete toggle failed");
const todoUndone = await request(`/api/todos/${todo.json.todo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ done: false })
  });
if (!todoUndone.response.ok || todoUndone.json.todo.done !== false) throw new Error("todo undo failed");
const todoStarted = await request(`/api/todos/${todo.json.todo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ status: "in_progress" })
  });
if (!todoStarted.response.ok || todoStarted.json.todo.status !== "in_progress") throw new Error("todo in-progress status failed");
const todoOrdered = await request("/api/todos/reorder", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [todo.json.todo.id], mode: "top", targetId: todo.json.todo.id })
  });
if (!todoOrdered.response.ok || todoOrdered.json.todos[0].pinState !== "top" || todoOrdered.json.todos[0].sortOrder !== 1) throw new Error("todo reorder failed");
const archivedTodo = await request("/api/todos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "自动归档待办", type: "other", priority: "normal", dueAt: "昨天 23:00", related: "归档自测" })
  });
if (!archivedTodo.response.ok || !archivedTodo.json.todo.historyAt) throw new Error("todo should archive when due date is past");
const restoredTodo = await request(`/api/todos/${archivedTodo.json.todo.id}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!restoredTodo.response.ok || restoredTodo.json.todo.historyAt) throw new Error("todo restore from history failed");
await request(`/api/todos/${archivedTodo.json.todo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
const todoDeleted = await request(`/api/todos/${todo.json.todo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!todoDeleted.response.ok || todoDeleted.json.ok !== true) throw new Error("todo delete failed");
const problem = await request("/api/problems", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      title: "自动化问题清单",
      severity: "high",
      rootCause: "客户审批缺少资料",
      solution: "补齐证书并二次确认",
      nextAction: "今天完成复盘"
    })
  });
if (!problem.response.ok || problem.json.problem.title !== "自动化问题清单" || problem.json.problem.category !== "其它") throw new Error("problem create or default category failed");
const editedProblem = await request(`/api/problems/${problem.json.problem.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ title: "自动化问题清单（已编辑）", solution: "补齐证书、更新报价并二次确认" })
  });
if (!editedProblem.response.ok || editedProblem.json.problem.title !== "自动化问题清单（已编辑）") throw new Error("problem edit failed");
const resolvedProblem = await request(`/api/problems/${problem.json.problem.id}/status`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ status: "resolved" })
  });
if (!resolvedProblem.response.ok || resolvedProblem.json.problem.status !== "resolved" || !resolvedProblem.json.problem.resolvedAt) throw new Error("problem status or resolved time failed");
const deletedProblem = await request(`/api/problems/${problem.json.problem.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${managerToken}` }
  });
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { commissionExport, commissionManual, deletedProblem, lostDeal, markedLost, problem, reminder, resolvedProblem, restoredTodo, stage, todo, todoUndone });
  // <<< self-test ctx-out
}
