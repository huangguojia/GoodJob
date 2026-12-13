// self-test 第 2/7 段：原 try 块第 688–1093 行，92 条语句、38 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request, websiteDomain, qualifyCandidateForSelfTest } from "./harness.js";
import { getStore } from "../store.js";

export async function runSelfTestPart2(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const adminToken = ctx.adminToken;
  const convertedLeadDelete = ctx.convertedLeadDelete;
  const existingConversion = ctx.existingConversion;
  const externalLeadFirst = ctx.externalLeadFirst;
  const managerToken = ctx.managerToken;
  const matchingCustomer = ctx.matchingCustomer;
  const miaToken = ctx.miaToken;
  const salesToken = ctx.salesToken;
  const sourceEvent = ctx.sourceEvent;
  const testLeadId = ctx.testLeadId;
  const testLeadOriginalStatus = ctx.testLeadOriginalStatus;
  // <<< self-test ctx-in
if (!convertedLeadDelete.response.ok || !convertedLeadDelete.json.lead?.deletedAt) {
    throw new Error("converted lead should move to trash");
  }
const convertedCustomerAfterLeadDelete = getStore().customers.find((customer) => customer.id === matchingCustomer.json.customer.id);
const convertedDealAfterLeadDelete = getStore().deals.find((deal) => deal.id === existingConversion.json.deal.id);
if (!convertedCustomerAfterLeadDelete || !convertedDealAfterLeadDelete) {
    throw new Error("deleting a converted lead must preserve customer and deal");
  }
const convertedLeadPermanentDelete = await request(`/api/leads/${externalLeadFirst.json.lead.id}/permanent`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (convertedLeadPermanentDelete.response.status !== 400) {
    throw new Error("converted lead source record must not be permanently deleted");
  }
const customerOnlyLead = await request("/api/leads", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ company: `仅客户入库-${Date.now()}`, source: "手动录入", inquiryContent: "客户原始询盘：请提供产品目录和报价。" })
  });
if (customerOnlyLead.json.lead?.inquiryContent !== "客户原始询盘：请提供产品目录和报价。") {
    throw new Error("lead inquiry content was not returned after creation");
  }
const customerOnlyLeadEdited = await request(`/api/leads/${customerOnlyLead.json.lead.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ inquiryContent: "客户补充询盘：还需要 MOQ 和交期。" })
  });
if (customerOnlyLeadEdited.json.lead?.inquiryContent !== "客户补充询盘：还需要 MOQ 和交期。") {
    throw new Error("lead inquiry content was not persisted after editing");
  }
const customerOnlyConversion = await request(`/api/leads/${customerOnlyLead.json.lead.id}/convert`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ customerMode: "create", createDeal: false })
  });
if (!customerOnlyConversion.response.ok || !customerOnlyConversion.json.customer || customerOnlyConversion.json.deal) {
    throw new Error("customer-only conversion failed");
  }
const leadTrash = await request(`/api/leads/${testLeadId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ reason: "自测移入垃圾箱" })
  });
if (
    !leadTrash.response.ok
    || !leadTrash.json.lead?.deletedAt
    || leadTrash.json.lead.deletedReason !== "自测移入垃圾箱"
    || leadTrash.json.lead.deletedBy !== "u_sales_shirley"
    || !leadTrash.json.lead.purgeAt
    || leadTrash.json.lead.statusBeforeDelete !== testLeadOriginalStatus
  ) {
    throw new Error("lead trash audit metadata failed");
  }
const leadTrashList = await request("/api/leads?trash=true", { headers: { authorization: `Bearer ${salesToken}` } });
if (!leadTrashList.json.leads.some((lead: { id: string }) => lead.id === testLeadId)) throw new Error("lead trash list failed");
const leadActiveList = await request("/api/leads", { headers: { authorization: `Bearer ${salesToken}` } });
if (leadActiveList.json.leads.some((lead: { id: string }) => lead.id === testLeadId)) throw new Error("trashed lead must leave active list");
const leadRestore = await request(`/api/leads/${testLeadId}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (
    !leadRestore.response.ok
    || leadRestore.json.lead?.deletedAt
    || leadRestore.json.lead?.deletedReason
    || leadRestore.json.lead?.deletedBy
    || leadRestore.json.lead?.purgeAt
    || leadRestore.json.lead?.statusBeforeDelete
    || leadRestore.json.lead?.status !== testLeadOriginalStatus
  ) {
    throw new Error("lead restore metadata and status failed");
  }
const leadTrashAgain = await request(`/api/leads/${testLeadId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ reason: "自测永久删除前再次移入垃圾箱" })
  });
if (!leadTrashAgain.response.ok || !leadTrashAgain.json.lead?.deletedAt) throw new Error("lead second trash failed");
const leadPermanentDelete = await request(`/api/leads/${testLeadId}/permanent`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!leadPermanentDelete.response.ok || !leadPermanentDelete.json.ok || leadPermanentDelete.json.sourceEventsDeleted < 1) {
    throw new Error("lead permanent delete and source event cleanup failed");
  }
const websiteReferenceOriginalFetch = globalThis.fetch;
let enterpriseWebsiteRequests = 0;
globalThis.fetch = (async (input, init) => {
    const rawUrl = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    if (websiteDomain(rawUrl) === "example.com") {
      enterpriseWebsiteRequests += 1;
      throw new Error("website reference registration attempted an enterprise webpage request");
    }
    return websiteReferenceOriginalFetch(input, init);
  }) as typeof globalThis.fetch;
let websitePreview: Awaited<ReturnType<typeof request>>;
try {
    websitePreview = await request("/api/tools/website-scrape/preview", {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({ urls: ["https://example.com"] })
    });
  } finally {
    globalThis.fetch = websiteReferenceOriginalFetch;
  }
if (enterpriseWebsiteRequests !== 0) {
    throw new Error("website reference registration must make zero enterprise webpage requests");
  }
if (!websitePreview.response.ok
    || !websitePreview.json.opportunities?.[0]?.company
    || websitePreview.json.opportunities?.[0]?.parseMode !== "reference"
    || websitePreview.json.opportunities?.[0]?.verificationReport?.crawlerFree !== true) {
    throw new Error("website reference registration failed");
  }
const websiteAiAttempt = await request("/api/tools/website-scrape/preview", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ urls: ["https://example.com"], useAi: true })
  });
if (websiteAiAttempt.response.status !== 400) {
    throw new Error("website reference registration must reject AI webpage parsing");
  }
const previewOpportunity = websitePreview.json.opportunities[0];
const websiteSyncValidationCounts = {
    leads: getStore().leads.length,
    sourceEvents: getStore().leadSourceEvents.length,
    activities: getStore().leadActivities.length,
    coverageEvents: getStore().prospectCoverageEvents.length
  };
const websiteSyncWithoutRequestId = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ opportunities: [previewOpportunity] })
  });
if (websiteSyncWithoutRequestId.response.status !== 400) {
    throw new Error("website opportunity sync must require requestId");
  }
const websiteSyncDuplicateIds = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-duplicate-candidate-ids",
      opportunities: [previewOpportunity, previewOpportunity]
    })
  });
if (websiteSyncDuplicateIds.response.status !== 400
    || JSON.stringify(websiteSyncValidationCounts) !== JSON.stringify({
      leads: getStore().leads.length,
      sourceEvents: getStore().leadSourceEvents.length,
      activities: getStore().leadActivities.length,
      coverageEvents: getStore().prospectCoverageEvents.length
    })) {
    throw new Error("duplicate batch candidate ids must fail with zero side effects");
  }
const websiteVerificationEdit = await request(`/api/prospect-list/${previewOpportunity.id}/details`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      company: "自动化官网商机",
      business: "LED 工程灯",
      country: previewOpportunity.country,
      website: previewOpportunity.website,
      contact: "Purchasing Team",
      contactInfo: "verified.prospect@example.com",
      description: "人工核验官网与采购邮箱"
    })
  });
if (!websiteVerificationEdit.response.ok || websiteVerificationEdit.json.opportunity?.contactInfo !== "verified.prospect@example.com") {
    throw new Error("website opportunity verification edit failed");
  }
await qualifyCandidateForSelfTest(previewOpportunity.id);
const websiteWrongRecipientMail = await request(`/api/prospect-list/${previewOpportunity.id}/send-development-email`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      to: "prospect@example.com",
      subject: "Recipient outside legacy approved channel",
      body: "Qualification gates were removed, so this recipient is accepted."
    })
  });
if (!websiteWrongRecipientMail.response.ok) {
    throw new Error("prospect email must send without qualification gates");
  }
const markWebsiteContactable = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [previewOpportunity.id], action: "mark-contactable" })
  });
if (!markWebsiteContactable.response.ok) {
    throw new Error("mark-contactable action must work without qualification gates");
  }
const websiteContactMail = await request(`/api/prospect-list/${previewOpportunity.id}/send-development-email`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      to: "verified.prospect@example.com",
      subject: "Verified prospect outreach",
      body: "Dear team, we can support your verified product sourcing requirements."
    })
  });
if (!websiteContactMail.response.ok || websiteContactMail.json.opportunity?.status !== "contacted") {
    throw new Error("prospect email must move contactable opportunity to contacted");
  }
const websiteSync = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-qualified-candidate",
      opportunities: [{ ...websitePreview.json.opportunities[0], company: "自动化官网商机", business: "LED 工程灯" }]
    })
  });
if (!websiteSync.response.ok || websiteSync.json.created?.[0]?.lead?.company !== "自动化官网商机" || websiteSync.json.created?.[0]?.opportunity?.leadId !== websiteSync.json.created?.[0]?.lead?.id) {
   throw new Error("website opportunity sync failed");
 }
const websiteLeadId = websiteSync.json.created?.[0]?.lead?.id;
const websiteInbox = await request("/api/internal-messages?box=inbox", { headers: { authorization: `Bearer ${salesToken}` } });
if (!websiteLeadId || !(websiteInbox.json.messages || []).some((message: { relatedType: string; relatedId: string }) => message.relatedType === "lead" && message.relatedId === websiteLeadId)) {
    throw new Error("website lead sync must create an internal notification");
  }
const adminWebsiteInbox = await request("/api/internal-messages?box=inbox", { headers: { authorization: `Bearer ${adminToken}` } });
if (!websiteLeadId || !(adminWebsiteInbox.json.messages || []).some((message: { relatedType: string; relatedId: string }) => message.relatedType === "lead" && message.relatedId === websiteLeadId)) {
    throw new Error("website lead sync must notify the team administrator");
  }
const pendingImportPreview = await request("/api/tools/website-scrape/preview", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ urls: ["https://pending-import.example"] })
  });
const pendingImportOpportunity = pendingImportPreview.json.opportunities?.[0];
if (!pendingImportPreview.response.ok || pendingImportOpportunity?.status !== "preview") {
    throw new Error("pending opportunity preview failed");
  }
const pendingImportSync = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-pending-candidate",
      opportunities: [pendingImportOpportunity],
      allowPending: true
    })
  });
if (pendingImportSync.response.status !== 200
    || !pendingImportSync.json.created?.[0]?.lead?.id) {
    throw new Error("pending opportunity must sync without qualification gates");
  }
const excludeSyncedWebsite = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [websiteSync.json.created[0].opportunity.id], action: "exclude" })
  });
if (excludeSyncedWebsite.response.status !== 400) throw new Error("synced opportunity must not be excluded");
const websiteReplayCountsBefore = {
    leads: getStore().leads.length,
    sourceEvents: getStore().leadSourceEvents.length,
    activities: getStore().leadActivities.length,
    coverageEvents: getStore().prospectCoverageEvents.length
  };
const websiteSyncRepeat = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-qualified-candidate",
      opportunities: [{ ...websitePreview.json.opportunities[0], company: "自动化官网商机", business: "LED 工程灯" }]
    })
  });
if (!websiteSyncRepeat.response.ok || !websiteSyncRepeat.json.created?.[0]?.duplicate || websiteSyncRepeat.json.created?.[0]?.lead?.id !== websiteSync.json.created?.[0]?.lead?.id) {
    throw new Error("website opportunity sync must be idempotent");
  }
if (websiteSyncRepeat.json.created[0].sourceEvent?.id !== websiteSync.json.created[0].sourceEvent?.id
    || JSON.stringify(websiteReplayCountsBefore) !== JSON.stringify({
      leads: getStore().leads.length,
      sourceEvents: getStore().leadSourceEvents.length,
      activities: getStore().leadActivities.length,
      coverageEvents: getStore().prospectCoverageEvents.length
    })) {
    throw new Error("website opportunity replay must have zero conversion side effects");
  }
const websiteSyncDifferentRequest = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-qualified-candidate-different-request",
      opportunities: [{ ...websitePreview.json.opportunities[0], company: "自动化官网商机", business: "LED 工程灯" }]
    })
  });
if (websiteSyncDifferentRequest.response.status !== 200
    || !websiteSyncDifferentRequest.json.created?.[0]?.duplicate
    || JSON.stringify(websiteReplayCountsBefore) !== JSON.stringify({
      leads: getStore().leads.length,
      sourceEvents: getStore().leadSourceEvents.length,
      activities: getStore().leadActivities.length,
      coverageEvents: getStore().prospectCoverageEvents.length
    })) {
    throw new Error("converted candidate must replay without side effects on a different batch request");
  }
const forgedSourceSync = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-forged-candidate",
      opportunities: [{
        id: `website_partner_${Date.now()}`,
        company: "自动化合作目录候选",
        business: "智能家居产品",
        country: "德国",
        website: "https://partner.example",
        contact: "Purchasing Team",
        contactInfo: "buyer@partner-source.example",
        description: "客户端伪造的未核验候选不得直接进入线索",
        source: "partner-directory",
        sourceLabel: "合作伙伴目录"
      }]
    })
  });
if (forgedSourceSync.response.status !== 404) throw new Error("unstored website opportunity must not bypass verification");
const miaWebsitePreview = await request("/api/tools/website-scrape/preview", {
    method: "POST",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({ urls: ["https://example.net"] })
  });
const miaOpportunity = miaWebsitePreview.json.opportunities?.[0];
if (!miaWebsitePreview.response.ok || !miaOpportunity?.id || miaOpportunity.ownerId !== "u_sales_mia") {
    throw new Error("other salesperson website preview failed");
  }
const shirleyOpportunities = await request("/api/tools/website-opportunities", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const managerOpportunities = await request("/api/tools/website-opportunities", {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (shirleyOpportunities.json.opportunities.some((item: { id: string }) => item.id === miaOpportunity.id)) {
    throw new Error("sales must not read another salesperson website opportunities");
  }
if (!managerOpportunities.json.opportunities.some((item: { id: string }) => item.id === miaOpportunity.id)) {
    throw new Error("manager should read team website opportunities");
  }
const crossWebsiteSync = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-cross-owner",
      opportunities: [miaOpportunity]
    })
  });
if (crossWebsiteSync.response.status !== 404) {
    throw new Error("sales must not sync another salesperson website opportunity");
  }
const salesAssignees = await request("/api/prospect-list/assignees", { headers: { authorization: `Bearer ${salesToken}` } });
const managerAssignees = await request("/api/prospect-list/assignees", { headers: { authorization: `Bearer ${managerToken}` } });
if (!salesAssignees.response.ok || salesAssignees.json.assignees.length !== 0) throw new Error("sales must not receive prospect assignees");
if (!managerAssignees.response.ok
    || !managerAssignees.json.assignees.some((item: { id: string }) => item.id === "u_sales_shirley")
    || !managerAssignees.json.assignees.some((item: { id: string }) => item.id === "u_sales_mia")) {
    throw new Error("manager prospect assignees scope failed");
  }
const salesAssign = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({ ids: [miaOpportunity.id], action: "assign", ownerId: "u_sales_shirley" })
  });
if (salesAssign.response.status !== 403) throw new Error("sales must not assign prospect");
const managerUnknownAssign = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ ids: [miaOpportunity.id], action: "assign", ownerId: "u_sales_outside_team" })
  });
if (managerUnknownAssign.response.status !== 400) throw new Error("manager must not assign outside available team");
const managerAssign = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ ids: [miaOpportunity.id], action: "assign", ownerId: "u_sales_shirley" })
  });
if (!managerAssign.response.ok || managerAssign.json.opportunities?.[0]?.ownerId !== "u_sales_shirley") {
    throw new Error("manager same-team prospect assignment failed");
  }
const excludedPreview = await request("/api/tools/website-scrape/preview", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ urls: ["https://example.org"] })
  });
const excludedOpportunity = excludedPreview.json.opportunities?.[0];
const excludePreview = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [excludedOpportunity.id], action: "exclude", reason: "非目标行业" })
  });
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { excludePreview, excludedOpportunity, previewOpportunity, websiteContactMail, websiteSync });
  // <<< self-test ctx-out
}
