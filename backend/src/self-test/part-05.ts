// self-test 第 5/7 段：原 try 块第 1891–2302 行，133 条语句、40 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request } from "./harness.js";
import { decryptAgentJobPayload } from "../agent-job-security.js";
import { cancelAgentJob, completeAgentJob, enqueueAgentJob, failAgentJob, retryAgentJob, startAgentJob } from "../agent-jobs.js";

export async function runSelfTestPart5(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const adminToken = ctx.adminToken;
  const agentEmailMarker = ctx.agentEmailMarker;
  const agentJob = ctx.agentJob;
  const agentJobMarker = ctx.agentJobMarker;
  const agentKeyMarker = ctx.agentKeyMarker;
  const agentSearchMarker = ctx.agentSearchMarker;
  const agentStore = ctx.agentStore;
  const baseAgentJob = ctx.baseAgentJob;
  const expectAgentJobError = ctx.expectAgentJobError;
  const managerToken = ctx.managerToken;
  const miaToken = ctx.miaToken;
  const salesToken = ctx.salesToken;
  const shirleyConnection = ctx.shirleyConnection;
  const shirleyProviderSecret = ctx.shirleyProviderSecret;
  const websiteSync = ctx.websiteSync;
  // <<< self-test ctx-in
const childAgentJob = enqueueAgentJob(agentStore, {
    ...baseAgentJob,
    jobType: "prospect.enrich",
    idempotencyKey: `enrich:${agentJobMarker}`,
    parentJobId: agentJob.id,
    input: { domain: "example.com" }
  }).job;
expectAgentJobError("agent job parent must remain in the same team", () =>
    enqueueAgentJob(agentStore, {
      ...baseAgentJob,
      teamId: "all",
      ownerId: "u_super_admin",
      jobType: "prospect.score",
      idempotencyKey: `score:${agentJobMarker}`,
      parentJobId: agentJob.id
    }));
startAgentJob(agentJob);
completeAgentJob(agentJob, { acceptedCount: 2, internalReasoning: "must stay encrypted" });
if (agentJob.status !== "succeeded"
    || decryptAgentJobPayload(agentJob, "output", agentJob.outputJsonEncrypted).acceptedCount !== 2) {
    throw new Error("agent job success state transition failed");
  }
expectAgentJobError("succeeded agent job must not retry", () => retryAgentJob(agentJob));
expectAgentJobError("succeeded agent job must not cancel", () => cancelAgentJob(agentJob));
const scheduledAgentJob = enqueueAgentJob(agentStore, {
    ...baseAgentJob,
    jobType: "prospect.verify",
    idempotencyKey: `verify:${agentJobMarker}`
  }).job;
startAgentJob(scheduledAgentJob);
expectAgentJobError("agent job must reject invalid retry time", () =>
    failAgentJob(scheduledAgentJob, "PROVIDER_TIMEOUT", "not-a-date"));
if (scheduledAgentJob.status !== "running" || scheduledAgentJob.errorCode) {
    throw new Error("invalid retry time must not partially mutate agent job");
  }
failAgentJob(scheduledAgentJob, "PROVIDER_TIMEOUT", new Date(Date.now() + 60_000).toISOString());
expectAgentJobError("scheduled agent job must not start before due time", () =>
    startAgentJob(scheduledAgentJob));
scheduledAgentJob.nextAttemptAt = new Date(Date.now() - 1_000).toISOString();
startAgentJob(scheduledAgentJob);
failAgentJob(scheduledAgentJob, "PROVIDER_TIMEOUT");
if (String(scheduledAgentJob.status) !== "failed") throw new Error("agent job failure state transition failed");
retryAgentJob(scheduledAgentJob);
if (String(scheduledAgentJob.status) !== "queued") throw new Error("agent job manual retry failed");
const deadLetterAgentJob = enqueueAgentJob(agentStore, {
    ...baseAgentJob,
    jobType: "prospect.compliance",
    idempotencyKey: `compliance:${agentJobMarker}`,
    maxAttempts: 1
  }).job;
startAgentJob(deadLetterAgentJob);
failAgentJob(deadLetterAgentJob, "PROVIDER_POLICY_BLOCKED");
if (deadLetterAgentJob.status !== "dead_letter") throw new Error("agent job dead-letter transition failed");
retryAgentJob(deadLetterAgentJob);
if (String(deadLetterAgentJob.status) !== "queued" || deadLetterAgentJob.maxAttempts !== 2) {
    throw new Error("agent job dead-letter recovery failed");
  }
const failedApiAgentJob = enqueueAgentJob(agentStore, {
    ...baseAgentJob,
    jobType: "prospect.email_enrich",
    idempotencyKey: `email:${agentJobMarker}`
  }).job;
startAgentJob(failedApiAgentJob);
failAgentJob(failedApiAgentJob, "PROVIDER_TIMEOUT");
const retryApiAgentJob = await request(`/api/prospect-agent-jobs/${failedApiAgentJob.id}/retry`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: "{}"
  });
if (!retryApiAgentJob.response.ok || retryApiAgentJob.json.job?.status !== "queued") {
    throw new Error("agent job retry API failed");
  }
const cancelApiAgentJob = await request(`/api/prospect-agent-jobs/${childAgentJob.id}/cancel`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: "{}"
  });
if (!cancelApiAgentJob.response.ok || cancelApiAgentJob.json.job?.status !== "cancelled") {
    throw new Error("agent job cancel API failed");
  }
const repeatCancelAgentJob = await request(`/api/prospect-agent-jobs/${childAgentJob.id}/cancel`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: "{}"
  });
if (repeatCancelAgentJob.response.status !== 409) throw new Error("agent job repeat cancel must be rejected");
const shirleyAgentJobs = await request(`/api/prospect-agent-jobs?aggregateId=${agentJobMarker}&limit=50`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const miaAgentJobs = await request(`/api/prospect-agent-jobs?aggregateId=${agentJobMarker}&limit=50`, {
    headers: { authorization: `Bearer ${miaToken}` }
  });
const managerAgentJobs = await request(`/api/prospect-agent-jobs?aggregateId=${agentJobMarker}&limit=50`, {
    headers: { authorization: `Bearer ${managerToken}` }
  });
const agentJobDetail = await request(`/api/prospect-agent-jobs/${agentJob.id}`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!shirleyAgentJobs.response.ok
    || shirleyAgentJobs.json.total < 5
    || miaAgentJobs.json.total !== 0
    || managerAgentJobs.json.total !== shirleyAgentJobs.json.total
    || !agentJobDetail.response.ok
    || agentJobDetail.json.childJobs?.[0]?.id !== childAgentJob.id) {
    throw new Error("agent job API visibility or parent-child contract failed");
  }
const publicAgentJobPayload = JSON.stringify({
    list: shirleyAgentJobs.json,
    detail: agentJobDetail.json
  }).toLowerCase();
for (const forbiddenValue of [
    "inputjsonencrypted",
    "outputjsonencrypted",
    "idempotencykey",
    agentSearchMarker,
    agentEmailMarker,
    agentKeyMarker,
    "internalprompt",
    "internalreasoning"
  ]) {
    if (publicAgentJobPayload.includes(forbiddenValue.toLowerCase())) {
      throw new Error(`agent job API leaked protected field: ${forbiddenValue}`);
    }
  }
const leadSourceReadBack = await request("/api/lead-finder/providers", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const serperReadBack = (leadSourceReadBack.json.providers || []).find((item: any) => item.id === "serper");
if (!serperReadBack?.hasApiKey || !serperReadBack?.ready) throw new Error("lead source config persist failed");
const originalCiphertext = shirleyConnection.configurationEncrypted;
const corruptedCiphertextParts = originalCiphertext.split(".");
const authenticationTag = corruptedCiphertextParts[2] || "";
corruptedCiphertextParts[2] = `${authenticationTag.startsWith("A") ? "B" : "A"}${authenticationTag.slice(1)}`;
shirleyConnection.configurationEncrypted = corruptedCiphertextParts.join(".");
const corruptedConnectionRead = await request("/api/lead-finder/providers", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const corruptedSerper = (corruptedConnectionRead.json.providers || []).find((item: any) => item.id === "serper");
if (!corruptedConnectionRead.response.ok
    || corruptedSerper?.enabled
    || corruptedSerper?.hasApiKey
    || corruptedSerper?.lastTestStatus !== "failed"
    || corruptedSerper?.lastTestMessage !== "连接凭据不可读取，请重新保存"
    || JSON.stringify(corruptedConnectionRead.json).includes(originalCiphertext)) {
    throw new Error("corrupted provider credential must fail closed without breaking the provider list");
  }
const corruptedConnectionTest = await request("/api/lead-finder/source-config/test", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ provider: "serper" })
  });
if (corruptedConnectionTest.response.status !== 409
    || corruptedConnectionTest.json.errorCode !== "PROVIDER_CONNECTION_INVALID"
    || corruptedConnectionTest.json.retryable !== false
    || corruptedConnectionTest.json.retryAfterAt !== null
    || JSON.stringify(corruptedConnectionTest.json).includes(originalCiphertext)
    || JSON.stringify(corruptedConnectionTest.json).includes(shirleyProviderSecret)) {
    throw new Error("corrupted provider credential test must return a generic recovery response");
  }
shirleyConnection.configurationEncrypted = originalCiphertext;
const leadSourceDelete = await request("/api/lead-finder/source-config/serper", {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
const serperAfterDelete = (leadSourceDelete.json.providers || []).find((item: any) => item.id === "serper");
if (!leadSourceDelete.response.ok || serperAfterDelete?.hasApiKey) throw new Error("lead source config delete failed");
const miaAfterShirleyDelete = await request("/api/lead-finder/providers", {
    headers: { authorization: `Bearer ${miaToken}` }
  });
const miaSerperAfterShirleyDelete = (miaAfterShirleyDelete.json.providers || []).find((item: any) => item.id === "serper");
if (!miaSerperAfterShirleyDelete?.hasApiKey || !miaSerperAfterShirleyDelete?.enabled) {
    throw new Error("deleting one salesperson connection must not delete another salesperson connection");
  }
const miaLeadSourceDelete = await request("/api/lead-finder/source-config/serper", {
    method: "DELETE",
    headers: { authorization: `Bearer ${miaToken}` }
  });
if (!miaLeadSourceDelete.response.ok) throw new Error("second salesperson provider connection cleanup failed");
const hunterLeadSourceDelete = await request("/api/lead-finder/source-config/hunter", {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!hunterLeadSourceDelete.response.ok) throw new Error("hunter provider connection cleanup failed");
const prospectMail = await request(`/api/prospect-list/${websiteSync.json.created[0].opportunity.id}/send-development-email`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      to: "prospect@example.com",
      subject: "Sourcing and supplier support",
      body: "Dear team, we can support your lighting and home product sourcing."
    })
  });
if (prospectMail.response.status !== 409
    || prospectMail.json.errorCode !== "PROSPECT_OUTREACH_NOT_ACTIVE") {
    throw new Error("converted prospect must not send from the candidate outreach route");
  }
const profileClear = await request("/api/profile/email-binding", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      outboundEmail: "",
      emailSenderName: "",
      emailSignature: "",
      smtpHost: "",
      smtpPort: 465,
      smtpSecure: true,
      smtpUser: "",
      smtpPassword: "",
      clearSmtpPassword: true
    })
  });
if (!profileClear.response.ok || profileClear.json.user?.outboundEmail !== "" || profileClear.json.user?.emailSenderName !== "" || profileClear.json.user?.hasSmtpPassword) {
    throw new Error("profile email clear failed");
  }
const deals = await request("/api/deals", { headers: { authorization: `Bearer ${managerToken}` } });
if (deals.json.deals.length < 5) throw new Error("manager deals scope failed");
const newDeal = await request("/api/deals", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ customerId: "c1", title: "自动化新增商机", product: "自动化LED 工程灯", quantity: 10, unitPrice: 1200, currency: "USD", nextAction: "确认采购清单", nextActionAt: "2026-07-12", expectedCloseAt: "2026-08-15" })
  });
if (!newDeal.response.ok || newDeal.json.deal?.title !== "自动化新增商机" || newDeal.json.deal?.amount !== 12000) throw new Error(`deal create failed: ${newDeal.response.status} ${JSON.stringify(newDeal.json)}`);
const editedDeal = await request(`/api/deals/${newDeal.json.deal.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ customerId: "c1", title: "自动化编辑商机", product: "自动化智能家居产品、配套控制器", quantity: 17, unitPrice: 0, items: [{ id: "deal_test_item_1", product: "自动化智能家居产品", model: "GJ-A", quantity: 12, unitPrice: 900 }, { id: "deal_test_item_2", product: "配套控制器", model: "CTRL-1", quantity: 5, unitPrice: 100 }], currency: "USD", nextAction: "发送修订报价", nextActionAt: "2026-07-13", expectedCloseAt: "2026-08-15" })
  });
if (!editedDeal.response.ok || editedDeal.json.deal.items?.length !== 2 || editedDeal.json.deal.amount !== 11300) throw new Error("multi-product deal edit failed");
const crossDealEdit = await request(`/api/deals/${newDeal.json.deal.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({ customerId: "c1", title: "越权编辑商机", product: "自动化智能家居产品", quantity: 12, unitPrice: 900, currency: "USD", nextAction: "越权", nextActionAt: "2026-07-13", expectedCloseAt: "2026-08-15" })
  });
if (crossDealEdit.response.status !== 404) throw new Error("sales deal must be owner isolated");
const invalidJump = await request(`/api/deals/${newDeal.json.deal.id}/stage`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ stage: "谈判", result: "尝试跳阶段", nextAction: "继续推进", nextActionAt: "2026-07-14", expectedCloseAt: "2026-08-15" })
  });
if (invalidJump.response.status !== 400) throw new Error("manager stage jump should require reason");
let wonDeal = newDeal;
for (const [index, targetStage] of ["已联系", "已报价", "样品", "谈判", "成交"].entries()) {
    wonDeal = await request(`/api/deals/${newDeal.json.deal.id}/stage`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${managerToken}` },
      body: JSON.stringify({
        stage: targetStage,
        result: `自动化阶段结果 ${targetStage}`,
        nextAction: targetStage === "成交" ? "确认定金与订单交付" : `推进到 ${targetStage} 后续动作`,
        nextActionAt: `2026-07-${String(14 + index).padStart(2, "0")}`,
        expectedCloseAt: targetStage === "已联系" ? "" : "2026-08-15",
        wonReason: targetStage === "成交" ? "客户已确认 PI 与付款条件" : ""
      })
    });
    if (!wonDeal.response.ok) throw new Error(`deal stage failed: ${targetStage}`);
  }
if (!wonDeal.response.ok || wonDeal.json.deal.stage !== "成交") throw new Error("deal won stage failed");
if (wonDeal.json.customer?.lifecycleStatus !== "won" || wonDeal.json.customer?.hasWonDeal !== true || wonDeal.json.customer?.wonByDealId !== newDeal.json.deal.id) {
    throw new Error("won deal must persistently convert its customer to won");
  }
const lostAfterWon = await request(`/api/deals/${newDeal.json.deal.id}/stage`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ stage: "丢单", result: "错误操作", nextAction: "无", nextActionAt: "2026-07-20" })
  });
if (lostAfterWon.response.status !== 400) throw new Error("won deal should not move to lost");
const archivedDeal = await request(`/api/deals/${newDeal.json.deal.id}/archive`, {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!archivedDeal.response.ok || !archivedDeal.json.deal.archivedAt) throw new Error("deal archive failed");
const salesReport = await request("/api/reports/executive", { headers: { authorization: `Bearer ${salesToken}` } });
const managerReport = await request("/api/reports/executive", { headers: { authorization: `Bearer ${managerToken}` } });
const adminReport = await request("/api/reports/executive", { headers: { authorization: `Bearer ${adminToken}` } });
if (!salesReport.response.ok || !managerReport.response.ok || !adminReport.response.ok) throw new Error("executive report request failed");
if (salesReport.json.scope?.label !== "本人业务") throw new Error("sales report scope label failed");
if (managerReport.json.scope?.label !== "本团队业务") throw new Error("manager report scope label failed");
if (adminReport.json.scope?.label !== "全公司业务") throw new Error("admin report scope label failed");
if (!salesReport.json.period?.start || !salesReport.json.period?.asOf || !salesReport.json.definitions?.length) {
    throw new Error("executive report metadata missing");
  }
const salesPerformanceOwners = salesReport.json.performance.map((row: { owner: string }) => row.owner);
const managerPerformanceOwners = managerReport.json.performance.map((row: { owner: string }) => row.owner);
if (salesPerformanceOwners.some((owner: string) => owner !== "Shirley")) throw new Error("sales report leaks another salesperson");
if (!managerPerformanceOwners.includes("Shirley") || !managerPerformanceOwners.includes("Mia")) {
    throw new Error("manager report should include team members");
  }
const reportMoneyCollections = [
    ...salesReport.json.metrics.activePipeline,
    ...salesReport.json.metrics.weightedForecast,
    ...salesReport.json.metrics.riskAmounts
  ];
if (reportMoneyCollections.some((row: { currency: string; amount: number }) => !row.currency || typeof row.amount !== "number")) {
    throw new Error("report money rows must retain original currency");
  }
if ("forecastAmount" in salesReport.json.metrics || "riskAmount" in salesReport.json.metrics) {
    throw new Error("report must not expose cross-currency aggregate amount");
  }
const reportStages: Record<string, number> = { 询盘: 0.05, 已联系: 0.1, 已报价: 0.3, 样品: 0.5, 谈判: 0.7 };
const salesDeals = await request("/api/deals", { headers: { authorization: `Bearer ${salesToken}` } });
const expectedWeightedByCurrency = new Map<string, number>();
salesDeals.json.deals
    .filter((deal: { stage: string; archivedAt?: string }) => !deal.archivedAt && deal.stage !== "成交" && deal.stage !== "丢单")
    .forEach((deal: { stage: string; currency: string; amount: number }) => {
      expectedWeightedByCurrency.set(deal.currency, (expectedWeightedByCurrency.get(deal.currency) || 0) + deal.amount * (reportStages[deal.stage] || 0));
    });
for (const row of salesReport.json.metrics.weightedForecast as Array<{ currency: string; amount: number }>) {
    if (Math.abs(row.amount - (expectedWeightedByCurrency.get(row.currency) || 0)) > 0.01) {
      throw new Error("weighted forecast must be reproducible from scoped deals");
    }
  }
if (!Array.isArray(salesReport.json.riskRows) || salesReport.json.riskRows.some((row: { owner: string }) => row.owner !== "Shirley")) {
    throw new Error("risk rows must follow report scope");
  }
const commissionProduct = await request("/api/commission/products", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: "自动化智能家居产品", category: "测试产品", model: "AUTO-T", defaultPrice: 900, costPrice: 600, remark: "自动化测试产品" })
  });
if (!commissionProduct.response.ok || commissionProduct.json.product.name !== "自动化智能家居产品") throw new Error("commission product create failed");
const commissionRule = await request(`/api/commission/products/${commissionProduct.json.product.id}/rules`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ruleType: "rate", rate: 0.04, effectiveFrom: "2026-01", remark: "自动化测试 4%" })
  });
if (!commissionRule.response.ok || commissionRule.json.rule.rate !== 0.04) throw new Error("commission rule create failed");
const invalidCommissionRule = await request(`/api/commission/products/${commissionProduct.json.product.id}/rules`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ ruleType: "rate", rate: 3, effectiveFrom: "2026-01", remark: "错误的 300% 费率" })
  });
if (invalidCommissionRule.response.status !== 400) throw new Error("commission rate above 100% must be rejected");
const editedCommissionProduct = await request(`/api/commission/products/${commissionProduct.json.product.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ model: "AUTO-T-EDIT", remark: "自动化测试产品已编辑" })
  });
if (!editedCommissionProduct.response.ok || editedCommissionProduct.json.product.model !== "AUTO-T-EDIT") throw new Error("commission product edit failed");
const editedCommissionRule = await request(`/api/commission/rules/${commissionRule.json.rule.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ rate: 0.04, enabled: true, remark: "自动化测试规则已编辑" })
  });
if (!editedCommissionRule.response.ok || editedCommissionRule.json.rule.remark !== "自动化测试规则已编辑") throw new Error("commission rule edit failed");
const commissionMonth = archivedDeal.json.deal.archivedAt.slice(0, 7);
const commissionSync = await request("/api/commission/sales-records/sync-from-deals", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ month: commissionMonth, ownerId: "u_sales_shirley" })
  });
const commissionRecord = commissionSync.json.records?.find((item: { dealId: string }) => item.dealId === newDeal.json.deal.id);
if (!commissionSync.response.ok || !commissionRecord) throw new Error("commission sync from archived deal failed");
const crossCommissionRead = await request(`/api/commission/sales-records?month=${commissionMonth}&ownerId=u_sales_shirley`, {
    headers: { authorization: `Bearer ${miaToken}` }
  });
if (crossCommissionRead.response.status !== 403) throw new Error("sales must not read another salesperson commission records");
const adminCommissionRead = await request(`/api/commission/sales-records?month=${commissionMonth}&ownerId=u_sales_shirley`, {
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!adminCommissionRead.response.ok || !adminCommissionRead.json.records.some((item: { id: string }) => item.id === commissionRecord.id) || !adminCommissionRead.json.canSelectOwner) {
    throw new Error("admin should select salesperson commission records");
  }
const editedCommissionRecord = await request(`/api/commission/sales-records/${commissionRecord.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      unitPrice: 950,
      salesAmount: 11400,
      currency: "USD",
      exchangeRate: 7.2,
      exchangeRateDate: "2026-07-10",
      exchangeRateSource: "finance",
      basisType: "receipt",
      basisDate: "2026-07-10",
      editNote: "自测：按实际回款和财务汇率调整"
    })
  });
if (!editedCommissionRecord.response.ok || !editedCommissionRecord.json.record.edited || editedCommissionRecord.json.record.settlementAmount !== 82080) {
    throw new Error("commission record currency conversion or edit audit failed");
  }
const confirmedCommissionRecord = await request(`/api/commission/sales-records/${commissionRecord.id}/confirm`, {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!confirmedCommissionRecord.response.ok || confirmedCommissionRecord.json.record.status !== "confirmed") throw new Error("commission record confirm failed");
const commissionAudits = await request(`/api/commission/sales-records/${commissionRecord.id}/audits`, {
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!commissionAudits.response.ok || !commissionAudits.json.audits.length) throw new Error("commission audits read failed");
const commissionRecalc = await request("/api/commission/calculations/recalculate", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ month: commissionMonth, ownerId: "u_sales_shirley" })
  });
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { archivedDeal, commissionMonth, commissionRecalc, commissionRecord, confirmedCommissionRecord, deadLetterAgentJob, deals, newDeal, profileClear, salesDeals, serperAfterDelete, shirleyAgentJobs });
  // <<< self-test ctx-out
}
