// self-test 第 1/7 段：原 try 块第 272–687 行，118 条语句、45 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request, login, getBaseUrl } from "./harness.js";
import { app, setBusinessCardRecognizerForTest } from "../server.js";
import { getStore } from "../store.js";

export async function runSelfTestPart1(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const baseUrl = getBaseUrl();
  // <<< self-test ctx-in
const salesToken = await login("shirley@goodjob.com");
const miaToken = await login("mia@goodjob.com");
const managerToken = await login("alex@goodjob.com");
const adminToken = await login("admin@goodjob.com");
const superAdminToken = await login("super@goodjob.com");
const salesCustomers = await request("/api/customers", { headers: { authorization: `Bearer ${salesToken}` } });
const managerCustomers = await request("/api/customers", { headers: { authorization: `Bearer ${managerToken}` } });
if (salesCustomers.json.customers.length >= managerCustomers.json.customers.length) {
    throw new Error("manager should see more customers than sales");
  }
const followContent = `客户持久化跟进-${Date.now()}`;
const customerFollow = await request("/api/customers/c1/activities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ type: "email", content: followContent, nextReminder: "明天 14:00" })
  });
if (!customerFollow.response.ok || customerFollow.json.customer.nextReminder !== "明天 14:00") throw new Error("customer activity create failed");
const customersAfterFollow = await request("/api/customers", { headers: { authorization: `Bearer ${salesToken}` } });
const followedCustomer = customersAfterFollow.json.customers.find((customer: { id: string }) => customer.id === "c1");
if (followedCustomer?.ownerName !== "Shirley" || followedCustomer?.activities?.[0]?.content !== followContent) throw new Error("customer activity must remain readable with real owner");
const crossCustomerFollow = await request("/api/customers/c1/activities", {
    method: "POST",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({ type: "note", content: "越权跟进" })
  });
if (crossCustomerFollow.response.status !== 404) throw new Error("sales customer activity must be owner isolated");
const boundaryCompany = `隔离删除客户-${Date.now()}`;
const boundaryCustomer = await request("/api/customers", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ company: boundaryCompany, country: "德国", contact: "Boundary Buyer", whatsapp: "+4915112345678", stage: "询盘", amount: 1000 })
  });
if (!boundaryCustomer.response.ok || boundaryCustomer.json.customer.whatsapp !== "+4915112345678") throw new Error("boundary customer create failed");
const invalidWhatsappCustomer = await request("/api/customers", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ company: `无效号码客户-${Date.now()}`, country: "德国", contact: "Invalid Buyer", whatsapp: "15112345678" })
  });
if (invalidWhatsappCustomer.response.status !== 400) throw new Error("customer WhatsApp validation failed");
const managerBoundaryTodo = await request("/api/todos", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ title: `主管跟进 ${boundaryCompany}`, type: "customer", related: boundaryCompany })
  });
const salesBoundaryTodo = await request("/api/todos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: `销售跟进 ${boundaryCompany}`, type: "customer", related: boundaryCompany })
  });
if (!managerBoundaryTodo.response.ok || !salesBoundaryTodo.response.ok) throw new Error("boundary todo create failed");
const boundaryDelete = await request("/api/customers/bulk-delete", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [boundaryCustomer.json.customer.id] })
  });
if (!boundaryDelete.response.ok) throw new Error("boundary customer delete failed");
const managerTodosAfterBoundaryDelete = await request("/api/todos", { headers: { authorization: `Bearer ${managerToken}` } });
const salesTodosAfterBoundaryDelete = await request("/api/todos", { headers: { authorization: `Bearer ${salesToken}` } });
if (!managerTodosAfterBoundaryDelete.json.todos.some((todo: { id: string }) => todo.id === managerBoundaryTodo.json.todo.id)) throw new Error("customer delete must not remove manager personal todo");
if (salesTodosAfterBoundaryDelete.json.todos.some((todo: { id: string }) => todo.id === salesBoundaryTodo.json.todo.id)) throw new Error("customer delete should remove current user's related todo");
const invalidOcrImage = await request("/api/tools/ocr/jobs/current/image", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      image: "data:image/png;base64,bm90LWEtcmVhbC1wbmc=",
      mime: "image/png",
      fileName: "fake.png"
    })
  });
if (invalidOcrImage.response.status !== 400) throw new Error("fake ocr image must be rejected");
const validPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const uploadedOcr = await request("/api/tools/ocr/jobs/current/image", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      image: `data:image/png;base64,${validPng}`,
      mime: "image/png",
      fileName: "business-card.png"
    })
  });
if (!uploadedOcr.response.ok
    || uploadedOcr.json.job.status !== "uploaded"
    || !uploadedOcr.json.job.hasImage) {
    throw new Error("ocr image upload failed");
  }
const privateOcrImage = await fetch(`${baseUrl}/api/tools/ocr/jobs/current/image`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!privateOcrImage.ok || privateOcrImage.headers.get("content-type") !== "image/png") {
    throw new Error("ocr private image read failed");
  }
const anonymousOcrImage = await fetch(`${baseUrl}/api/tools/ocr/jobs/current/image`);
if (anonymousOcrImage.status !== 401) throw new Error("ocr image must require authentication");
const crossOwnerOcrImage = await fetch(`${baseUrl}/api/tools/ocr/jobs/${encodeURIComponent(uploadedOcr.json.job.id)}/image`, {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (crossOwnerOcrImage.status !== 404) throw new Error("ocr image must be personal isolated");
const missingVisionConfig = await request("/api/tools/ocr/jobs/current/recognize-image", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: "{}"
  });
if (missingVisionConfig.response.status !== 422
    || !String(missingVisionConfig.json.message || "").includes("视觉模型")) {
    throw new Error("ocr missing vision config must be explicit");
  }
const ocrAiConfig = getStore().aiModelConfigs.find((item) => item.ownerId === "u_sales_shirley");
if (!ocrAiConfig) throw new Error("ocr ai config fixture missing");
const originalOcrConfig = { enabled: ocrAiConfig.enabled, apiKey: ocrAiConfig.apiKey };
ocrAiConfig.enabled = true;
ocrAiConfig.apiKey = "ocr-self-test-key";
setBusinessCardRecognizerForTest(async () => ({
    confidence: 92,
    fields: {
      company: "Example Lighting GmbH",
      contact: "Alex Buyer",
      title: "Purchasing Manager",
      email: "buyer@example-lighting.example",
      whatsapp: "+49 123 456",
      wechat: "",
      phone: "+49 123 456",
      country: "德国",
      city: "Hamburg"
    }
  }));
const recognizedOcr = await request("/api/tools/ocr/jobs/current/recognize-image", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: "{}"
  });
setBusinessCardRecognizerForTest(null);
ocrAiConfig.enabled = originalOcrConfig.enabled;
ocrAiConfig.apiKey = originalOcrConfig.apiKey;
if (!recognizedOcr.response.ok
    || recognizedOcr.json.job.fields.company !== "Example Lighting GmbH"
    || recognizedOcr.json.job.confidence !== 92) {
    throw new Error("ocr image recognition failed");
  }
const ocr = await request("/api/tools/ocr/jobs/current/sync-lead", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!ocr.response.ok || ocr.json.lead.company !== "Example Lighting GmbH") {
    throw new Error("ocr sync failed");
  }
const ocrRepeat = await request("/api/tools/ocr/jobs/current/sync-lead", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
const leadsAfterOcr = await request("/api/leads", { headers: { authorization: `Bearer ${salesToken}` } });
if (!ocrRepeat.response.ok || !ocrRepeat.json.duplicate || ocrRepeat.json.lead.id !== ocr.json.lead.id) throw new Error("ocr sync must be idempotent");
if (!leadsAfterOcr.json.leads.some((lead: { id: string }) => lead.id === ocr.json.lead.id)) throw new Error("ocr lead must be persisted");
const managerOcr = await request("/api/tools/ocr/jobs/ocr1", {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!managerOcr.response.ok || managerOcr.json.job.ownerId !== "u_manager_alex") throw new Error("manager personal ocr job failed");
const crossOcr = await request(`/api/tools/ocr/jobs/${managerOcr.json.job.id}`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (crossOcr.response.status !== 404) throw new Error("ocr job must be personal isolated");
const invalidOcr = await request("/api/tools/ocr/jobs/ocr1/recognize", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ confidence: 101, company: "x".repeat(201), unexpected: "must be rejected" })
  });
if (invalidOcr.response.status !== 400) throw new Error("ocr recognition input must be bounded");
const removedOcr = await request("/api/tools/ocr/jobs/current/image", {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!removedOcr.response.ok
    || removedOcr.json.job.hasImage
    || removedOcr.json.job.status !== "waiting") {
    throw new Error("ocr image remove failed");
  }
const aiConfig = await request("/api/tools/ai-config", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      name: "自动化AI归纳配置",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "test-secret-1234",
      enabled: false
    })
  });
if (!aiConfig.response.ok || aiConfig.json.config?.apiKey !== "****1234" || !aiConfig.json.config?.hasApiKey) throw new Error("ai config save failed");
const aiConfigSecond = await request("/api/tools/ai-config", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      provider: "deepseek",
      protocol: "openai-compatible",
      name: "自动化AI归纳配置-第二套Key",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKey: "test-secret-5678",
      enabled: true,
      useLeadFinder: true,
      useWebsiteParse: false,
      useScoring: false,
      useEmailDraft: true,
      useExam: false
    })
  });
if (!aiConfigSecond.response.ok || (aiConfigSecond.json.configs || []).length < 2 || aiConfigSecond.json.config?.apiKey !== "****5678") throw new Error("ai multi config save failed");
const aiConfigRead = await request("/api/tools/ai-config", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!aiConfigRead.response.ok || (aiConfigRead.json.configs || []).length < 2 || aiConfigRead.json.config?.apiKey !== "****5678") throw new Error("ai config read failed");
const aiConfigDelete = await request(`/api/tools/ai-config/${aiConfig.json.config.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!aiConfigDelete.response.ok || (aiConfigDelete.json.configs || []).some((item: { id: string }) => item.id === aiConfig.json.config.id) || aiConfigDelete.json.config?.apiKey !== "****5678") throw new Error("ai config delete failed");
const profileBind = await request("/api/profile/email-binding", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      outboundEmail: "shirley.sender@example.com",
      emailSenderName: "Shirley Sender",
      emailSignature: "Best regards,\\nShirley Sender",
      smtpHost: "smtp.test.local",
      smtpPort: 465,
      smtpSecure: true,
      smtpUser: "shirley.sender@example.com",
      smtpPassword: "test-smtp-password"
    })
  });
if (!profileBind.response.ok || profileBind.json.user?.outboundEmail !== "shirley.sender@example.com" || !profileBind.json.user?.hasSmtpPassword) {
    throw new Error("profile email binding failed");
  }
const profileTestMail = await request("/api/profile/test-email", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ to: "qa.receiver@example.com" })
  });
if (!profileTestMail.response.ok || !profileTestMail.json.ok || profileTestMail.json.to !== "qa.receiver@example.com") {
    throw new Error("profile smtp test failed");
  }
const profileMail = await request("/api/profile/send-development-email", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      to: "buyer@example.com",
      company: "Buyer Test GmbH",
      subject: "Industrial lighting supplier for your local market",
      body: "Dear Buyer Test GmbH team, we supply commercial lighting products for local distributors."
    })
  });
if (!profileMail.response.ok || profileMail.json.sent?.status !== "sent" || profileMail.json.user?.lastDevelopmentEmailTo !== "buyer@example.com") {
    throw new Error("development email send failed");
  }
const leadCreate = await request("/api/leads", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      company: "自动化线索工作区 GmbH",
      contact: "Lead Buyer",
      country: "德国",
      email: "lead.buyer@example.com",
      phone: "+49 30 1000 2000",
      wechat: "lead_buyer",
      source: "自测录入",
      sourceType: "inbound",
      sourceChannel: "self-test-api",
      sourceCampaign: "2026 欧洲照明询盘",
      externalId: `self-test-lead-${Date.now()}`,
      sourceUrl: "https://partner.example/leads/self-test",
      intent: "高",
     estimatedAmount: 32000,
     nextFollowAt: "2026-07-12 10:00",
      inquiryContent: "客户原始询盘：请提供产品目录、报价和交期。",
     remark: "用于验证线索详情、触达、跟进记录和垃圾箱"
    })
  });
if (!leadCreate.response.ok || leadCreate.json.lead?.company !== "自动化线索工作区 GmbH") throw new Error("lead workspace create failed");
const testLeadId = leadCreate.json.lead.id;
const leadInbox = await request("/api/internal-messages?box=inbox", { headers: { authorization: `Bearer ${salesToken}` } });
const leadNotification = (leadInbox.json.messages || []).find((message: { relatedType: string; relatedId: string }) => message.relatedType === "lead" && message.relatedId === testLeadId);
if (!leadNotification) throw new Error("new lead must create an internal notification");
const markAllRead = await request("/api/internal-messages/read-all", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!markAllRead.response.ok || markAllRead.json.unreadCount !== 0) throw new Error("internal messages mark-all-read failed");
const socialTouch = await request(`/api/leads/${testLeadId}/social-touch`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ channel: "whatsapp", message: "确认客户近期采购需求", nextFollowAt: "明天 11:00" })
  });
if (!socialTouch.response.ok || socialTouch.json.activity?.type !== "whatsapp" || socialTouch.json.lead?.nextFollowAt !== "明天 11:00") {
    throw new Error("lead social touch failed");
  }
const leadEmail = await request(`/api/leads/${testLeadId}/send-email`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      to: "lead.buyer@example.com",
      subject: "GoodJob 产品资料与报价沟通",
      body: "Dear Lead Buyer, we would like to confirm your specification and prepare a quotation.",
      nextFollowAt: "后天 10:00"
    })
  });
if (!leadEmail.response.ok || leadEmail.json.sent?.status !== "sent" || leadEmail.json.activity?.type !== "email") {
    throw new Error("lead email send failed");
  }
const leadDetail = await request(`/api/leads/${testLeadId}`, { headers: { authorization: `Bearer ${salesToken}` } });
const activityTypes = (leadDetail.json.activities || []).map((activity: { type: string }) => activity.type);
const sourceEvent = (leadDetail.json.sourceEvents || []).find((event: { leadId: string }) => event.leadId === testLeadId);
const testLeadOriginalStatus = leadDetail.json.lead?.status;
if (
    !leadDetail.response.ok
    || !activityTypes.includes("whatsapp")
    || !activityTypes.includes("email")
    || sourceEvent?.channel !== "self-test-api"
    || sourceEvent?.externalId !== leadCreate.json.lead.externalId
    || !String(sourceEvent?.rawPayload || "").includes("2026 欧洲照明询盘")
  ) {
    throw new Error("lead activity and source event detail failed");
  }
const externalId = `external-rfq-${Date.now()}`;
const externalLeadBody = {
    company: "自动化外部平台客户 GmbH",
    contact: "External Buyer",
    country: "德国",
    email: "external.buyer@example.com",
    source: "第三方平台",
    sourceType: "inbound",
    sourceChannel: "partner-api",
    externalId,
    sourceCampaign: "2026 Europe RFQ",
    sourceUrl: "https://partner.example/rfq/123",
    estimatedAmount: 88000,
    rawPayload: { rfqId: 123, product: "LED 工程灯" }
  };
const externalLeadFirst = await request("/api/leads/ingest", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify(externalLeadBody)
  });
const externalLeadSecond = await request("/api/leads/ingest", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify(externalLeadBody)
  });
if (externalLeadFirst.response.status !== 201 || !externalLeadSecond.json.duplicate || externalLeadFirst.json.lead.id !== externalLeadSecond.json.lead.id) {
    throw new Error("external lead ingestion must be idempotent");
  }
const matchingCustomer = await request("/api/customers", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      company: externalLeadBody.company,
      country: "德国",
      contact: "Existing Buyer",
      documentContact: externalLeadBody.email
    })
  });
if (!matchingCustomer.response.ok) throw new Error("matching customer create failed");
const customersBeforeExistingConversion = await request("/api/customers", { headers: { authorization: `Bearer ${salesToken}` } });
const conversionPreview = await request(`/api/leads/${externalLeadFirst.json.lead.id}/conversion-preview`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!conversionPreview.response.ok || conversionPreview.json.customerMatches?.[0]?.customer?.id !== matchingCustomer.json.customer.id) {
    throw new Error("conversion preview should find existing customer");
  }
const existingConversion = await request(`/api/leads/${externalLeadFirst.json.lead.id}/convert`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      customerMode: "existing",
      customerId: matchingCustomer.json.customer.id,
      createDeal: true,
      deal: { title: "外部平台工程灯 RFQ", product: "LED 工程灯", amount: 88000, nextAction: "确认规格与认证要求" }
    })
  });
if (!existingConversion.response.ok || existingConversion.json.deal?.customerId !== matchingCustomer.json.customer.id) throw new Error("existing customer conversion failed");
const customersAfterExistingConversion = await request("/api/customers", { headers: { authorization: `Bearer ${salesToken}` } });
if (customersAfterExistingConversion.json.customers.length !== customersBeforeExistingConversion.json.customers.length) throw new Error("existing conversion must not duplicate customer");
const aggregatedCustomer = customersAfterExistingConversion.json.customers.find((customer: { id: string }) => customer.id === matchingCustomer.json.customer.id);
if (aggregatedCustomer?.pipelineAmount !== 88000 || aggregatedCustomer?.pipelineStage !== "询盘" || aggregatedCustomer?.activeDealCount !== 1) {
    throw new Error("customer pipeline fields must be deal-derived");
  }
const repeatedConversion = await request(`/api/leads/${externalLeadFirst.json.lead.id}/convert`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ customerMode: "existing", customerId: matchingCustomer.json.customer.id, createDeal: true })
  });
if (!repeatedConversion.response.ok || !repeatedConversion.json.duplicate || repeatedConversion.json.deal?.id !== existingConversion.json.deal.id) {
    throw new Error("lead conversion must be idempotent");
  }
const convertedLeadDelete = await request(`/api/leads/${externalLeadFirst.json.lead.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ reason: "已完成转化，清理线索工作区" })
  });
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { adminToken, aiConfigDelete, aiConfigRead, convertedLeadDelete, existingConversion, externalId, externalLeadFirst, managerCustomers, managerToken, matchingCustomer, miaToken, ocr, profileBind, profileMail, profileTestMail, salesCustomers, salesToken, sourceEvent, testLeadId, testLeadOriginalStatus });
  // <<< self-test ctx-out
}
