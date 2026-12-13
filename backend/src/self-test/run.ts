// self-test runner：环境变量 → 起临时服务 → 按原顺序跑 7 段断言 → 打印汇总。
// 入口仍是 backend/src/self-test.ts（npm test 路径不变），那里只有一行 import。
import { app, setBusinessCardRecognizerForTest } from "../server.js";
import { initSelfTest, type SelfTestContext } from "./harness.js";
import { runSelfTestPart1 } from "./part-01.js";
import { runSelfTestPart2 } from "./part-02.js";
import { runSelfTestPart3 } from "./part-03.js";
import { runSelfTestPart4 } from "./part-04.js";
import { runSelfTestPart5 } from "./part-05.js";
import { runSelfTestPart6 } from "./part-06.js";
import { runSelfTestPart7 } from "./part-07.js";

process.env.PROSPECT_COVERAGE_MASTER_SECRET ||=
  "goodjob-self-test-coverage-secret-at-least-32-characters";
process.env.AUTO_WEBSITE_PROBE_ENABLED = "false";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;
initSelfTest(baseUrl);

try {
  const ctx: SelfTestContext = {};
  await runSelfTestPart1(ctx);
  await runSelfTestPart2(ctx);
  await runSelfTestPart3(ctx);
  await runSelfTestPart4(ctx);
  await runSelfTestPart5(ctx);
  await runSelfTestPart6(ctx);
  await runSelfTestPart7(ctx);

  const account = ctx.account;
  const agentJob = ctx.agentJob;
  const aiConfigDelete = ctx.aiConfigDelete;
  const aiConfigRead = ctx.aiConfigRead;
  const archivedDeal = ctx.archivedDeal;
  const caseStudy = ctx.caseStudy;
  const commissionExport = ctx.commissionExport;
  const commissionManual = ctx.commissionManual;
  const commissionRecord = ctx.commissionRecord;
  const competitor = ctx.competitor;
  const competitorThreat = ctx.competitorThreat;
  const confirmedCommissionRecord = ctx.confirmedCommissionRecord;
  const createdExam = ctx.createdExam;
  const customerExport = ctx.customerExport;
  const customerImport = ctx.customerImport;
  const deadLetterAgentJob = ctx.deadLetterAgentJob;
  const deals = ctx.deals;
  const deleted = ctx.deleted;
  const exam = ctx.exam;
  const forbiddenSuper = ctx.forbiddenSuper;
  const importedBankQuestions = ctx.importedBankQuestions;
  const leadSourceSave = ctx.leadSourceSave;
  const loginCreated = ctx.loginCreated;
  const lostDeal = ctx.lostDeal;
  const managerAccounts = ctx.managerAccounts;
  const managerCustomers = ctx.managerCustomers;
  const markedLost = ctx.markedLost;
  const memo = ctx.memo;
  const newDeal = ctx.newDeal;
  const ocr = ctx.ocr;
  const pinnedMemo = ctx.pinnedMemo;
  const problem = ctx.problem;
  const profileBind = ctx.profileBind;
  const profileClear = ctx.profileClear;
  const profileMail = ctx.profileMail;
  const profileTestMail = ctx.profileTestMail;
  const providerList = ctx.providerList;
  const publishedCase = ctx.publishedCase;
  const publishedExam = ctx.publishedExam;
  const reminder = ctx.reminder;
  const resolvedProblem = ctx.resolvedProblem;
  const restoredTodo = ctx.restoredTodo;
  const salesCustomers = ctx.salesCustomers;
  const salesExamAttempt = ctx.salesExamAttempt;
  const serperAfterDelete = ctx.serperAfterDelete;
  const shirleyAgentJobs = ctx.shirleyAgentJobs;
  const stage = ctx.stage;
  const todo = ctx.todo;
  const todoUndone = ctx.todoUndone;
  const tradeDocument = ctx.tradeDocument;
  const tradeDocumentExport = ctx.tradeDocumentExport;
  const websiteContactMail = ctx.websiteContactMail;
console.log(JSON.stringify({
    ok: true,
    salesCustomers: salesCustomers.json.customers.length,
    managerCustomers: managerCustomers.json.customers.length,
    syncedLead: ocr.json.lead.company,
    managerDeals: deals.json.deals.length,
    createdDeal: newDeal.json.deal.title,
    archivedDeal: Boolean(archivedDeal.json.deal.archivedAt),
    commissionRecord: confirmedCommissionRecord.json.record.status,
    commissionFinal: commissionManual.json.calculation.finalCommission,
    commissionExportRows: commissionExport.json.rows.length,
    lostDeal: markedLost.json.deal.stage,
    createdReminder: reminder.json.reminder.title,
	    todoUndo: todoUndone.json.todo.done === false,
	    todoRestored: !restoredTodo.json.todo.historyAt,
    problemResolved: resolvedProblem.json.problem.status,
    memoPinned: pinnedMemo.json.memo.pinned,
    competitorThreat: competitorThreat.json.competitor.threatLevel,
    casePublished: publishedCase.json.caseStudy.status,
    aiConfigMasked: aiConfigRead.json.config.apiKey,
    aiConfigDeleteRemaining: aiConfigDelete.json.configs.length,
    profileOutboundEmail: profileBind.json.user.outboundEmail,
    profileSmtpTest: profileTestMail.json.ok,
    profileSmtpTestTo: profileTestMail.json.to,
    profileCleared: !profileClear.json.user.hasSmtpPassword,
    developmentEmailTo: profileMail.json.user.lastDevelopmentEmailTo,
    prospectEmailTo: websiteContactMail.json.opportunity.lastDevelopmentEmailTo,
    leadProviderCount: providerList.length,
    agentJobsVisibleToOwner: shirleyAgentJobs.json.total,
    agentJobEncryption: agentJob.inputJsonEncrypted.startsWith("v1."),
    agentJobDeadLetterRecovery: deadLetterAgentJob.maxAttempts,
    leadSourceMaskedKey: leadSourceSave.json.config.apiKey,
    leadSourceDeleted: !serperAfterDelete?.hasApiKey,
    importJob: customerImport.json.job.name,
    exportRows: customerExport.json.customers.length,
    tradeDocument: tradeDocument.json.document.number,
    tradeDocumentExported: tradeDocumentExport.json.document.status,
    examPassed: exam.json.attempt.passed,
    examCreated: createdExam.json.exam.title,
    examPublished: publishedExam.json.exam.status,
    examImported: importedBankQuestions.json.importedCount,
    salesExamPublished: publishedExam.json.exam.status,
    multiExamScore: salesExamAttempt.json.attempt.score,
    accountCreated: account.json.account.name,
    accountPasswordLogin: loginCreated.response.ok,
    accountDeleted: deleted.json.ok,
    managerAccountForbidden: managerAccounts.response.status,
    adminSuperForbidden: forbiddenSuper.response.status
  }, null, 2));
} finally {
  server.close();
}
