// self-test 第 7/7 段：原 try 块第 2717–3145 行，114 条语句、52 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request } from "./harness.js";

export async function runSelfTestPart7(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const adminToken = ctx.adminToken;
  const deletedProblem = ctx.deletedProblem;
  const managerToken = ctx.managerToken;
  const salesToken = ctx.salesToken;
  const stage = ctx.stage;
  // <<< self-test ctx-in
if (!deletedProblem.response.ok || deletedProblem.json.ok !== true) throw new Error("problem delete failed");
const memo = await request("/api/memos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "自动化备忘录", content: "记录客户临时要求", category: "客户备忘", tags: "自动化,客户", dealId: "d1" })
  });
if (!memo.response.ok || memo.json.memo.title !== "自动化备忘录" || memo.json.memo.customerId !== "c1") throw new Error("memo create or relation failed");
const pinnedMemo = await request(`/api/memos/${memo.json.memo.id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ pinned: true })
  });
if (!pinnedMemo.response.ok || pinnedMemo.json.memo.pinned !== true) throw new Error("memo pin failed");
const deletedMemo = await request(`/api/memos/${memo.json.memo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!deletedMemo.response.ok || !deletedMemo.json.memo.deletedAt) throw new Error("memo soft delete failed");
const visibleMemos = await request("/api/memos", { headers: { authorization: `Bearer ${salesToken}` } });
if (visibleMemos.json.memos.some((item: { id: string }) => item.id === memo.json.memo.id)) throw new Error("deleted memo should not remain active");
const deletedMemos = await request("/api/memos?trash=true", { headers: { authorization: `Bearer ${salesToken}` } });
if (!deletedMemos.json.memos.some((item: { id: string }) => item.id === memo.json.memo.id)) throw new Error("deleted memo should be visible in personal trash");
const managerDeletedMemos = await request("/api/memos?trash=true", { headers: { authorization: `Bearer ${managerToken}` } });
if (!managerDeletedMemos.response.ok
    || managerDeletedMemos.json.memos.some((item: { ownerId: string }) => item.ownerId !== "u_manager_alex")
    || managerDeletedMemos.json.memos.some((item: { id: string }) => item.id === memo.json.memo.id)) {
    throw new Error("manager should only see own memo trash");
  }
const adminDeletedMemos = await request("/api/memos?trash=true", { headers: { authorization: `Bearer ${adminToken}` } });
if (!adminDeletedMemos.response.ok
    || adminDeletedMemos.json.memos.some((item: { ownerId: string }) => item.ownerId !== "u_admin")
    || adminDeletedMemos.json.memos.some((item: { id: string }) => item.id === memo.json.memo.id)) {
    throw new Error("admin should only see own memo trash");
  }
const managerDeleteSalesMemo = await request(`/api/memos/${memo.json.memo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (managerDeleteSalesMemo.response.status !== 404) throw new Error("manager must not delete salesperson memo");
const managerRestoreSalesMemo = await request(`/api/memos/${memo.json.memo.id}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (managerRestoreSalesMemo.response.status !== 404) throw new Error("manager must not restore salesperson memo");
const restoredMemo = await request(`/api/memos/${memo.json.memo.id}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!restoredMemo.response.ok || restoredMemo.json.memo.deletedAt) throw new Error("memo restore failed");
await request(`/api/memos/${memo.json.memo.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
const permanentlyDeletedMemo = await request(`/api/memos/${memo.json.memo.id}/permanent`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!permanentlyDeletedMemo.response.ok || permanentlyDeletedMemo.json.ok !== true) throw new Error("memo permanent delete failed");
const invalidMemoRelation = await request("/api/memos", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "错误关联备忘", customerId: "c2", dealId: "d1" })
  });
if (invalidMemoRelation.response.status !== 400) throw new Error("memo relation mismatch should be rejected");
const managerMemos = await request("/api/memos", { headers: { authorization: `Bearer ${managerToken}` } });
if (!managerMemos.response.ok || managerMemos.json.memos.some((item: { ownerId: string }) => item.ownerId !== "u_manager_alex")) throw new Error("manager should only see own memos");
const adminMemos = await request("/api/memos", { headers: { authorization: `Bearer ${adminToken}` } });
if (!adminMemos.response.ok || adminMemos.json.memos.some((item: { ownerId: string }) => item.ownerId !== "u_admin")) throw new Error("admin should only see own memos");
const competitor = await request("/api/competitors", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ company: "Auto Competitor", country: "德国", segment: "电动工具", threatLevel: "high", competingProducts: "电钻套装", ourStrategy: "小批量定制" })
  });
if (!competitor.response.ok || competitor.json.competitor.company !== "Auto Competitor") throw new Error("competitor create failed");
const competitorThreat = await request(`/api/competitors/${competitor.json.competitor.id}/threat`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ threatLevel: "low" })
  });
if (!competitorThreat.response.ok || competitorThreat.json.competitor.threatLevel !== "low") throw new Error("competitor threat failed");
const caseStudy = await request("/api/case-studies", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "自动化成功案例", customer: "Nordic Tools AB", product: "工具套装", result: "拿下首单", story: "资料齐全后成交", reusablePoints: "资料先行" })
  });
if (!caseStudy.response.ok || caseStudy.json.caseStudy.title !== "自动化成功案例") throw new Error("case study create failed");
const publishedCase = await request(`/api/case-studies/${caseStudy.json.caseStudy.id}/publish`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!publishedCase.response.ok || publishedCase.json.caseStudy.status !== "published") throw new Error("case study publish failed");
const customerImport = await request("/api/import-export/customers/import", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      fileName: "self-test-customers.xlsx",
      rows: [
        { company: `自动化导入客户-${Date.now()}`, companyFullName: "Automation Import Customer GmbH", country: "德国", contact: "Import Buyer", whatsapp: "+4915212345678", source: "展会名片", lifecycleStatus: "won", stage: "询盘", amount: 19000, health: 76, nextReminder: "明天 10:00", wecomBound: true },
        { company: "Nordic Tools AB", country: "瑞典", contact: "Emma Import", stage: "已报价", amount: 36000, health: 68, nextReminder: "今天 18:00", wecomBound: true }
      ]
    })
  });
if (!customerImport.response.ok || customerImport.json.result.created !== 1 || customerImport.json.result.updated !== 1) throw new Error("customer import failed");
const customerExport = await request("/api/import-export/customers/export", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!customerExport.response.ok || !Array.isArray(customerExport.json.customers) || customerExport.json.customers.length < 1) throw new Error("customer export failed");
if (!customerExport.json.customers.some((customer: { whatsapp?: string }) => customer.whatsapp === "+4915212345678")) throw new Error("customer WhatsApp import/export failed");
if (!customerExport.json.customers.some((customer: { whatsapp?: string; lifecycleStatus?: string; hasWonDeal?: boolean; wonDealCount?: number }) => customer.whatsapp === "+4915212345678" && customer.lifecycleStatus === "won" && customer.hasWonDeal === true && customer.wonDealCount === 0)) throw new Error("imported won customer must not depend on a deal");
if (!customerExport.json.customers.some((customer: { whatsapp?: string; source?: string; companyFullName?: string; id?: string }) => customer.whatsapp === "+4915212345678" && customer.source === "展会名片" && customer.companyFullName === "Automation Import Customer GmbH" && customer.id)) throw new Error("customer source/name/id import/export failed");
const oversizedTradeDocument = await request("/api/trade-documents", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      type: "PI",
      title: "X".repeat(256),
      number: "PI-LENGTH-CHECK",
      issueDate: "2026-07-24",
      seller: "GoodJob Trading Test Co., Ltd.",
      items: [{ product: "Length validation", quantity: 1, unitPrice: 1 }]
    })
  });
if (oversizedTradeDocument.response.status !== 400 || /data too long/iu.test(String(oversizedTradeDocument.json.message || ""))) {
    throw new Error("trade document length must be rejected before MySQL persistence");
  }
const tradeDocument = await request("/api/trade-documents", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      type: "CI",
      title: "自动化商业发票",
      number: `CI-${Date.now()}`,
      issueDate: "2026-07-06",
      buyer: "Automation Buyer Ltd.",
      buyerAddress: "Berlin, Germany",
      buyerContact: "Auto Buyer",
      seller: "GoodJob Trading Test Co., Ltd.",
      sellerAddress: "Shanghai, China",
      currency: "USD",
      incoterm: "FOB",
      paymentTerm: "30% T/T deposit, 70% before shipment",
      shippingMethod: "Sea freight",
      portLoading: "Shanghai",
      portDischarge: "Hamburg",
      validityDate: "2026-07-20",
      bankInfo: "Example Commercial Bank",
      notes: "Automation document test",
      templateStyle: "executive",
      status: "ready",
      items: [
        { product: "LED High Bay Light", model: "TEST-HB", hsCode: "940511", quantity: 3, unit: "PCS", unitPrice: 180, originCountry: "China", weightKg: 5, packageCount: 1 }
      ]
    })
  });
if (!tradeDocument.response.ok || tradeDocument.json.document.type !== "CI") throw new Error("trade document create failed");
const tradeDocuments = await request("/api/trade-documents", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!tradeDocuments.response.ok || !tradeDocuments.json.documents.some((item: { id: string }) => item.id === tradeDocument.json.document.id)) throw new Error("trade document list failed");
if (tradeDocuments.json.documents.length > 9) throw new Error("trade document workspace must show at most 9 documents");
const convertedTradeDocument = await request(`/api/trade-documents/${tradeDocument.json.document.id}/convert`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ targetType: "PL" })
  });
if (!convertedTradeDocument.response.ok || convertedTradeDocument.json.document?.type !== "PL" || convertedTradeDocument.json.document?.status !== "draft" || convertedTradeDocument.json.document?.derivedFromDocumentId !== tradeDocument.json.document.id) {
    throw new Error("trade document conversion failed");
  }
const tradeDocumentHistory = await request(`/api/trade-documents/history?q=${encodeURIComponent(tradeDocument.json.document.number)}&pageSize=10`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!tradeDocumentHistory.response.ok || tradeDocumentHistory.json.total < 1 || !tradeDocumentHistory.json.documents.some((item: { id: string }) => item.id === tradeDocument.json.document.id) || tradeDocumentHistory.json.documents.length > 10) {
    throw new Error("trade document history query failed");
  }
const tradeDocumentSubmit = await request(`/api/trade-documents/${tradeDocument.json.document.id}/submit-approval`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ note: "业务自测提交审批" })
  });
if (!tradeDocumentSubmit.response.ok || tradeDocumentSubmit.json.document.status !== "pending_approval") throw new Error("trade document submit approval failed");
const tradeDocumentApprove = await request(`/api/trade-documents/${tradeDocument.json.document.id}/approve`, {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({ note: "业务自测审批通过" })
  });
if (!tradeDocumentApprove.response.ok || tradeDocumentApprove.json.document.status !== "approved") throw new Error("trade document approval failed");
const tradeDocumentExport = await request(`/api/trade-documents/${tradeDocument.json.document.id}/export`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!tradeDocumentExport.response.ok || tradeDocumentExport.json.document.status !== "exported") throw new Error("trade document export failed");
const examDetail = await request("/api/exams/e1/detail", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!examDetail.response.ok || !Array.isArray(examDetail.json.questions) || examDetail.json.questions.length < 1) {
    throw new Error("exam detail failed");
  }
if (examDetail.json.questions.some((question: { answerIndex: number; answerIndexes?: number[]; explanation?: string }) =>
    question.answerIndex !== -1 || question.answerIndexes?.length || question.explanation
  )) {
    throw new Error("sales exam detail must redact answers");
  }
const managerExamDetail = await request("/api/exams/e1/detail", {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!managerExamDetail.response.ok || managerExamDetail.json.questions.length !== examDetail.json.questions.length) {
    throw new Error("manager exam detail failed");
  }
const examAnswers = Object.fromEntries(
    managerExamDetail.json.questions.map((question: { id: string; answerIndex: number; answerIndexes?: number[] }) => [
      question.id,
      question.answerIndexes?.length ? question.answerIndexes : question.answerIndex
    ])
  );
const exam = await request("/api/exams/e1/submit", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ answers: examAnswers })
  });
if (!exam.response.ok || exam.json.attempt.passed !== true || exam.json.attempt.score !== 100) throw new Error("exam submit failed");
const salesQuestionForbidden = await request("/api/exam-questions", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      stem: "销售不能维护题库？",
      category: "权限测试",
      options: ["能", "不能"],
      answerIndex: 1,
      explanation: "销售只能参加考试，不能维护题库。",
      difficulty: "easy"
    })
  });
if (salesQuestionForbidden.response.status !== 403) throw new Error("sales must not maintain question bank");
const salesExamForbidden = await request("/api/exams", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ title: "销售不能发布考试", category: "权限测试", questionIds: ["q1"] })
  });
if (salesExamForbidden.response.status !== 403) throw new Error("sales must not create exams");
const bankQuestion = await request("/api/exam-questions", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      stem: "定制产品报价前必须优先确认哪组参数？",
      category: "产品知识",
      options: ["规格、数量、认证、交期和使用场景", "客户公司人数", "包装颜色", "办公地址"],
      answerIndex: 0,
      answerIndexes: [0, 3],
      questionType: "multiple",
      tags: ["产品", "报价", "多选"],
      explanation: "产品选型先确认规格、数量、认证、交期和使用场景。",
      difficulty: "medium"
    })
  });
if (!bankQuestion.response.ok || bankQuestion.json.question.tags[0] !== "产品") throw new Error("bank question create failed");
const importedBankQuestions = await request("/api/exam-questions/import", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      questions: [
        {
          stem: "Excel导入：压力表选型优先确认什么？",
          category: "产品知识",
          options: ["量程和介质", "客户邮箱", "包装颜色"],
          answerIndex: 0,
          tags: ["导入", "压力表"],
          explanation: "压力表必须先确认量程、介质、精度和接口。",
          difficulty: "easy"
        },
        {
          stem: "Excel导入：防爆场景需要确认什么？",
          category: "产品知识",
          options: ["防爆等级和认证", "名片颜色", "聊天工具", "使用区域"],
          answerIndex: 0,
          answerIndexes: [0, 3],
          questionType: "multiple",
          tags: ["导入", "防爆"],
          explanation: "防爆场景需要确认认证体系和等级。",
          difficulty: "hard"
        }
      ]
    })
  });
if (!importedBankQuestions.response.ok || importedBankQuestions.json.importedCount !== 2) throw new Error("bank question import failed");
const exportedBank = await request("/api/exam-questions/export", {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!exportedBank.response.ok || exportedBank.json.questions.length < 3) throw new Error("bank question export failed");
const deleteCandidate = importedBankQuestions.json.questions[0];
const deletedBankQuestion = await request(`/api/exam-questions/${deleteCandidate.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!deletedBankQuestion.response.ok || deletedBankQuestion.json.question.id !== deleteCandidate.id) throw new Error("bank question delete failed");
const questionIds = [bankQuestion.json.question.id, importedBankQuestions.json.questions[1].id];
const createdExam = await request("/api/exams", {
    method: "POST",
    headers: { authorization: `Bearer ${managerToken}` },
    body: JSON.stringify({
      title: "自动化产品知识专项考试",
      category: "产品知识",
      questionIds,
      durationMinutes: 15,
      passScore: 80,
      targetRole: "sales"
    })
  });
if (!createdExam.response.ok || createdExam.json.exam.questionCount !== questionIds.length) throw new Error("exam create from bank failed");
const publishedExam = await request(`/api/exams/${createdExam.json.exam.id}/publish`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!publishedExam.response.ok || publishedExam.json.exam.status !== "published") throw new Error("exam publish failed");
const createdExamDetail = await request(`/api/exams/${createdExam.json.exam.id}/detail`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!createdExamDetail.response.ok || createdExamDetail.json.questions.length !== questionIds.length) throw new Error("created exam detail failed");
if (createdExamDetail.json.questions.some((question: { answerIndex: number; answerIndexes?: number[]; explanation?: string }) =>
    question.answerIndex !== -1 || question.answerIndexes?.length || question.explanation
  )) {
    throw new Error("created sales exam detail must redact answers");
  }
const managerCreatedExamDetail = await request(`/api/exams/${createdExam.json.exam.id}/detail`, {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (!managerCreatedExamDetail.response.ok || managerCreatedExamDetail.json.questions.length !== questionIds.length) {
    throw new Error("manager created exam detail failed");
  }
const salesExamAnswers = Object.fromEntries(
    managerCreatedExamDetail.json.questions.map((question: { id: string; answerIndex: number; answerIndexes?: number[] }) => [
      question.id,
      question.answerIndexes?.length ? question.answerIndexes : question.answerIndex
    ])
  );
const salesExamAttempt = await request(`/api/exams/${createdExam.json.exam.id}/submit`, {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ answers: salesExamAnswers })
  });
if (!salesExamAttempt.response.ok || salesExamAttempt.json.attempt.score !== 100) throw new Error("multi-select exam scoring failed");
const managerAccounts = await request("/api/accounts", {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if (managerAccounts.response.status !== 403) throw new Error("manager must not access account management");
const accountList = await request("/api/accounts", {
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!accountList.response.ok
    || accountList.json.accounts.some((item: { role: string }) => item.role === "super_admin")
    || accountList.json.accounts.some((item: { teamId: string }) => item.teamId !== "europe")) {
    throw new Error("tenant admin account list failed");
  }
const forbiddenSuper = await request("/api/accounts", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: "Forbidden Super", email: `forbidden.super.${Date.now()}@goodjob.com`, password: "forbid123", role: "super_admin" })
  });
if (forbiddenSuper.response.status !== 403) throw new Error("admin must not create super admin");
const account = await request("/api/accounts", {
    method: "POST",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: "Auto Sales", email: `auto.${Date.now()}@goodjob.com`, password: "start123", role: "sales", teamId: "europe" })
  });
if (!account.response.ok || account.json.account.name !== "Auto Sales") throw new Error("account create failed");
const passwordChanged = await request(`/api/accounts/${account.json.account.id}/password`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ password: "changed123" })
  });
if (!passwordChanged.response.ok) throw new Error("account password update failed");
const loginCreated = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: account.json.account.email, password: "changed123" })
  });
if (!loginCreated.response.ok) throw new Error("created account password login failed");
const disabled = await request(`/api/accounts/${account.json.account.id}/disable`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!disabled.response.ok) throw new Error("account disable failed");
const deleted = await request(`/api/accounts/${account.json.account.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${adminToken}` }
  });
if (!deleted.response.ok || deleted.json.ok !== true) throw new Error("account delete failed");
const loginDeleted = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: account.json.account.email, password: "changed123" })
  });
if (loginDeleted.response.status !== 401) throw new Error("deleted account must not login");
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { account, caseStudy, competitor, competitorThreat, createdExam, customerExport, customerImport, deleted, exam, forbiddenSuper, importedBankQuestions, loginCreated, managerAccounts, memo, pinnedMemo, publishedCase, publishedExam, salesExamAttempt, tradeDocument, tradeDocumentExport });
  // <<< self-test ctx-out
}
