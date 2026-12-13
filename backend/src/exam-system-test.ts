import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start exam test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, token = "", init: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) }
  });
  return { response, json: await response.json().catch(() => ({})) };
}

async function login(email: string) {
  const result = await request("/api/auth/login", "", { method: "POST", body: JSON.stringify({ email, password: "goodjob123" }) });
  assert.equal(result.response.status, 200, `login failed: ${email}`);
  return String(result.json.token);
}

try {
  const manager = await login("alex@goodjob.com");
  const assignedSales = await login("shirley@goodjob.com");
  const unassignedSales = await login("mia@goodjob.com");

  const question = await request("/api/exam-questions", manager, {
    method: "POST",
    body: JSON.stringify({
      stem: "专项测试：报价前应先确认什么？",
      category: "考试重构测试",
      options: ["需求与规格", "头像颜色", "办公桌尺寸"],
      answerIndex: 0,
      explanation: "先确认真实采购需求和产品规格。",
      difficulty: "easy"
    })
  });
  assert.equal(question.response.status, 200);

  const created = await request("/api/exams", manager, {
    method: "POST",
    body: JSON.stringify({
      title: `考试闭环测试-${Date.now()}`,
      category: "考试重构测试",
      questionIds: [question.json.question.id],
      durationMinutes: 20,
      passScore: 80,
      targetRole: "all",
      instructions: "自动化专项测试"
    })
  });
  assert.equal(created.response.status, 200);
  assert.equal(created.json.exam.status, "draft");
  const examId = String(created.json.exam.id);

  const published = await request(`/api/exams/${examId}/publish`, manager, {
    method: "PATCH",
    body: JSON.stringify({ assigneeIds: ["u_sales_shirley"], maxAttempts: 1, allowReview: false })
  });
  assert.equal(published.response.status, 200);
  assert.equal(published.json.assignments.length, 1);

  const unassignedDetail = await request(`/api/exams/${examId}/detail`, unassignedSales);
  assert.equal(unassignedDetail.response.status, 404, "unassigned candidate must not see exam");
  const unassignedStart = await request(`/api/exams/${examId}/start`, unassignedSales, { method: "POST", body: "{}" });
  assert.equal(unassignedStart.response.status, 404, "unassigned candidate must not start exam");

  const candidateDetail = await request(`/api/exams/${examId}/detail`, assignedSales);
  assert.equal(candidateDetail.response.status, 200);
  assert.equal(candidateDetail.json.questions[0].answerIndex, -1);
  assert.deepEqual(candidateDetail.json.questions[0].answerIndexes, []);
  assert.equal(candidateDetail.json.questions[0].explanation, "");

  const started = await request(`/api/exams/${examId}/start`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(started.response.status, 201);
  assert.equal(started.json.attempt.status, "in_progress");
  const attemptId = String(started.json.attempt.id);
  const resumed = await request(`/api/exams/${examId}/start`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(resumed.response.status, 200);
  assert.equal(resumed.json.resumed, true);
  assert.equal(resumed.json.attempt.id, attemptId);

  const foreignSave = await request(`/api/exam-attempts/${attemptId}/answers`, unassignedSales, {
    method: "PATCH",
    body: JSON.stringify({ answers: { [question.json.question.id]: 0 } })
  });
  assert.equal(foreignSave.response.status, 404, "another user must not modify attempt");

  const saved = await request(`/api/exam-attempts/${attemptId}/answers`, assignedSales, {
    method: "PATCH",
    body: JSON.stringify({ answers: { [question.json.question.id]: 0 } })
  });
  assert.equal(saved.response.status, 200);

  const bankQuestion = getStore().examQuestions.find((item) => item.id === question.json.question.id);
  assert.ok(bankQuestion);
  bankQuestion.answerIndex = 1;
  bankQuestion.answerIndexes = [1];

  const submitted = await request(`/api/exam-attempts/${attemptId}/submit`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.json.attempt.score, 100, "published snapshot must control grading");
  // 纯客观卷：不得进入任何批阅器，判分来源必须是 system
  assert.equal(submitted.json.attempt.gradingEngine, "system", "objective questions must be graded by the system only");
  assert.equal(submitted.json.attempt.reviewStatus, "none", "objective questions must never enter the review queue");
  assert.equal(submitted.json.canReview, false);
  assert.equal(submitted.json.questions[0].answerIndex, -1);

  const retry = await request(`/api/exams/${examId}/start`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(retry.response.status, 409, "max attempts must be enforced");

  const results = await request(`/api/exams/${examId}/results`, manager);
  assert.equal(results.response.status, 200);
  assert.equal(results.json.assignments.length, 1);
  assert.equal(results.json.assignments[0].status, "passed");
  assert.equal(results.json.assignments[0].bestScore, 100);

  /* ---- 简答题闭环：建题 → 组卷 → 作答 → 待批阅 → 人工批阅出分 ---- */
  const shortCreated = await request("/api/exam-questions", manager, {
    method: "POST",
    body: JSON.stringify({
      stem: "专项测试：客户压价时你会如何应对？",
      category: "考试重构测试",
      questionType: "short",
      options: [],
      referenceAnswer: "核对底价并给出阶梯让步方案",
      keywords: ["底价", "阶梯让步"],
      explanation: "考察价格谈判策略。",
      difficulty: "medium"
    })
  });
  assert.equal(shortCreated.response.status, 200, "short question must be created");
  assert.equal(shortCreated.json.question.questionType, "short");
  assert.deepEqual(shortCreated.json.question.options, []);
  assert.equal(shortCreated.json.question.referenceAnswer, "核对底价并给出阶梯让步方案");
  const shortQuestionId = String(shortCreated.json.question.id);

  const shortFiltered = await request("/api/exam-questions?type=short", manager);
  assert.equal(shortFiltered.response.status, 200);
  assert.ok(shortFiltered.json.questions.some((item: { id: string }) => item.id === shortQuestionId), "type filter must expose short questions");

  const shortExamCreated = await request("/api/exams", manager, {
    method: "POST",
    body: JSON.stringify({
      title: `简答题专场-${Date.now()}`,
      category: "考试重构测试",
      questionIds: [shortQuestionId],
      durationMinutes: 20,
      passScore: 80,
      targetRole: "all",
      instructions: "自动化专项测试"
    })
  });
  assert.equal(shortExamCreated.response.status, 200);
  const shortExamId = String(shortExamCreated.json.exam.id);
  const shortPublished = await request(`/api/exams/${shortExamId}/publish`, manager, {
    method: "PATCH",
    body: JSON.stringify({ assigneeIds: ["u_sales_shirley"], maxAttempts: 1, allowReview: false })
  });
  assert.equal(shortPublished.response.status, 200);

  const shortDetail = await request(`/api/exams/${shortExamId}/detail`, assignedSales);
  assert.equal(shortDetail.response.status, 200);
  assert.equal(shortDetail.json.questions[0].referenceAnswer, "", "candidate must not see reference answer");
  assert.deepEqual(shortDetail.json.questions[0].keywords, [], "candidate must not see grading keywords");

  const shortStarted = await request(`/api/exams/${shortExamId}/start`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(shortStarted.response.status, 201);
  const shortAttemptId = String(shortStarted.json.attempt.id);
  const shortSaved = await request(`/api/exam-attempts/${shortAttemptId}/answers`, assignedSales, {
    method: "PATCH",
    body: JSON.stringify({ answers: { [shortQuestionId]: "先核对底价，再给阶梯让步方案" } })
  });
  assert.equal(shortSaved.response.status, 200, "text answer must be accepted");

  const shortSubmitted = await request(`/api/exam-attempts/${shortAttemptId}/submit`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(shortSubmitted.response.status, 200);
  // 交卷即自动改卷：测试环境没有本地 CLI、也没有可用模型，必须原地降级到采分点并写清原因
  const autoGraded = shortSubmitted.json.attempt;
  assert.ok(["local-cli", "model", "heuristic"].includes(autoGraded.gradingEngine), "submission must record a grading engine");
  assert.equal(autoGraded.gradingEngine, "heuristic", "without CLI and model the heuristic must take over");
  assert.equal(autoGraded.reviewStatus, "reviewed", "auto graded attempt must leave the pending queue");
  assert.ok(String(autoGraded.gradingNote).length > 0, "degradation must explain itself");
  assert.ok(autoGraded.score > 0, "heuristic must produce a score");

  const shortResults = await request(`/api/exams/${shortExamId}/results`, manager);
  assert.equal(shortResults.json.pendingReviewCount, 0, "auto graded attempt must not stay pending");

  /* ---- 改卷工作台：待批阅队列 + 建议分（CLI 走的就是这两条接口） ---- */
  // 关闭考试时还没批的卷子会留在待批阅队列，用它覆盖队列与建议分
  const queueExam = await request("/api/exams", manager, {
    method: "POST",
    body: JSON.stringify({
      title: `待批阅队列-${Date.now()}`,
      category: "考试重构测试",
      questionIds: [shortQuestionId],
      durationMinutes: 20,
      passScore: 80,
      targetRole: "all",
      instructions: "自动化专项测试"
    })
  });
  assert.equal(queueExam.response.status, 200);
  const queueExamId = String(queueExam.json.exam.id);
  const queuePublished = await request(`/api/exams/${queueExamId}/publish`, manager, {
    method: "PATCH",
    body: JSON.stringify({ assigneeIds: ["u_sales_shirley"], maxAttempts: 1, allowReview: false })
  });
  assert.equal(queuePublished.response.status, 200);
  const queueStarted = await request(`/api/exams/${queueExamId}/start`, assignedSales, { method: "POST", body: "{}" });
  const queueAttemptId = String(queueStarted.json.attempt.id);
  const queueAnswered = await request(`/api/exam-attempts/${queueAttemptId}/answers`, assignedSales, {
    method: "PATCH",
    body: JSON.stringify({ answers: { [shortQuestionId]: "先核对底价，再给阶梯让步方案" } })
  });
  assert.equal(queueAnswered.response.status, 200);
  const queueClosed = await request(`/api/exams/${queueExamId}/close`, manager, { method: "PATCH", body: "{}" });
  assert.equal(queueClosed.response.status, 200, "closing an exam must leave unreviewed attempts for a human");

  const pendingList = await request("/api/exam-reviews/pending", manager);
  assert.equal(pendingList.response.status, 200);
  const pendingEntry = pendingList.json.pending.find((item: { attemptId: string }) => item.attemptId === queueAttemptId);
  assert.ok(pendingEntry, "pending queue must include the auto-submitted attempt");
  assert.equal(pendingEntry.reviewedCount, 0, "nothing reviewed yet");
  assert.equal(pendingEntry.shortCount, 1);
  assert.equal(pendingEntry.examTitle, queueExam.json.exam.title, "queue must carry the exam title");
  assert.equal(pendingEntry.candidate.id, "u_sales_shirley");
  assert.ok(
    !pendingList.json.pending.some((item: { attemptId: string }) => item.attemptId === shortAttemptId),
    "auto graded attempt must not appear in the queue"
  );

  const salesPending = await request("/api/exam-reviews/pending", unassignedSales);
  assert.equal(salesPending.response.status, 403, "sales must not read the review queue");

  const suggestion = await request(`/api/exam-attempts/${queueAttemptId}/review/suggest`, manager, {
    method: "POST",
    body: JSON.stringify({ useAi: false })
  });
  assert.equal(suggestion.response.status, 200);
  assert.equal(suggestion.json.source, "heuristic", "without a model the suggestion must be heuristic");
  const suggested = suggestion.json.reviews[shortQuestionId];
  assert.ok(suggested && suggested.score > 0 && suggested.score <= 100, "suggestion must be a sane score");
  assert.deepEqual(suggestion.json.items[0].hits, ["底价", "阶梯让步"], "suggestion must show which points were hit");
  assert.equal(suggestion.json.items[0].referenceAnswer, "核对底价并给出阶梯让步方案");

  const afterSuggestion = await request(`/api/exams/${queueExamId}/results`, manager);
  assert.equal(afterSuggestion.json.pendingReviewCount, 1, "a suggestion must never persist by itself");

  const reviewDetail = await request(`/api/exams/${shortExamId}/attempts/${shortAttemptId}/review`, manager);
  assert.equal(reviewDetail.response.status, 200);
  assert.equal(reviewDetail.json.questions[0].subjective, true);
  assert.equal(reviewDetail.json.questions[0].referenceAnswer, "核对底价并给出阶梯让步方案");

  const salesReview = await request(`/api/exam-attempts/${shortAttemptId}/review`, unassignedSales, {
    method: "PATCH",
    body: JSON.stringify({ reviews: { [shortQuestionId]: { score: 100 } } })
  });
  assert.equal(salesReview.response.status, 403, "sales must not review subjective answers");

  const reviewed = await request(`/api/exam-attempts/${shortAttemptId}/review`, manager, {
    method: "PATCH",
    body: JSON.stringify({ reviews: { [shortQuestionId]: { score: 80, comment: "要点基本齐全" } } })
  });
  assert.equal(reviewed.response.status, 200);
  assert.equal(reviewed.json.attempt.score, 80, "score must follow the review ratio");
  assert.equal(reviewed.json.attempt.passed, true);
  assert.equal(reviewed.json.attempt.reviewStatus, "reviewed");
  assert.equal(reviewed.json.pendingReviewCount, 0);

  const shortResultsAfter = await request(`/api/exams/${shortExamId}/results`, manager);
  assert.equal(shortResultsAfter.json.assignments[0].status, "passed");
  // 自动改卷可能已经给过更高的分，bestScore 取历史最高，这里只校验人工分被记录
  assert.ok(shortResultsAfter.json.assignments[0].bestScore >= 80, "best score must keep the best attempt");

  /* ---- 试卷库：不点名，考生自主选考 ---- */
  const libraryCreated = await request("/api/exams", manager, {
    method: "POST",
    body: JSON.stringify({
      title: `试卷库-${Date.now()}`,
      category: "考试重构测试",
      questionIds: [shortQuestionId],
      durationMinutes: 20,
      passScore: 80,
      targetRole: "all"
    })
  });
  assert.equal(libraryCreated.response.status, 200);
  const libraryId = String(libraryCreated.json.exam.id);
  const libraryPublished = await request(`/api/exams/${libraryId}/publish`, manager, {
    method: "PATCH",
    body: JSON.stringify({ publishTarget: "library", maxAttempts: 1, allowReview: true })
  });
  assert.equal(libraryPublished.response.status, 200, "library publish must not require assignees");
  assert.equal(libraryPublished.json.exam.publishTarget, "library");
  assert.equal(libraryPublished.json.assignments.length, 0, "library publish must not create assignments");

  const libraryVisible = await request("/api/exams", assignedSales);
  const libraryEntry = libraryVisible.json.exams.find((item: { id: string }) => item.id === libraryId);
  assert.ok(libraryEntry, "library exam must be visible without an assignment");
  assert.ok(!libraryEntry.assignment, "library exam starts without an assignment");

  const libraryStarted = await request(`/api/exams/${libraryId}/start`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(libraryStarted.response.status, 201, "candidate must be able to start a library exam by themselves");
  const libraryAfter = await request("/api/exams", assignedSales);
  const libraryAssignment = libraryAfter.json.exams.find((item: { id: string }) => item.id === libraryId)?.assignment;
  assert.ok(libraryAssignment, "self enrolment must create the assignment on the fly");

  const grantsForSales = await request("/api/exam-runner-grants", assignedSales);
  assert.equal(grantsForSales.response.status, 200);
  const reviewQueue = await request("/api/exam-runner-grants?scope=review", assignedSales);
  assert.equal(reviewQueue.response.status, 200, "sales may poll the queue, it just comes back empty");
  assert.equal((reviewQueue.json.grants || []).length, 0, "sales must not see other people's pending grants");

  /* ---- 重新批阅：降级出分后能原地重批，轮次递增且不吞通知 ---- */
  const beforeRegradeScore = shortSubmitted.json.attempt.score;
  const regraded = await request(`/api/exam-attempts/${shortAttemptId}/regrade`, manager, { method: "POST", body: "{}" });
  assert.equal(regraded.response.status, 200, "reviewed attempt must be regradable");
  assert.equal(regraded.json.gradingRound, 2, "regrade must bump the round");
  assert.ok(["local-cli", "model", "heuristic"].includes(regraded.json.attempt.gradingEngine), "regrade must land on a grading engine");
  assert.ok(Object.keys(regraded.json.attempt.reviews || {}).length > 0, "regrade must produce fresh reviews");
  assert.equal(regraded.json.attempt.score, beforeRegradeScore, "same answers + no CLI in test env means the same heuristic score");

  const salesRegrade = await request(`/api/exam-attempts/${shortAttemptId}/regrade`, assignedSales, { method: "POST", body: "{}" });
  assert.equal(salesRegrade.response.status, 403, "sales must not regrade their own paper");

  const objectiveRegrade = await request(`/api/exam-attempts/${attemptId}/regrade`, manager, { method: "POST", body: "{}" });
  assert.equal(objectiveRegrade.response.status, 400, "an objective-only attempt has nothing to regrade");

  console.log("exam-system-test: passed", {
    assignmentIsolation: true,
    answerRedaction: true,
    resumableAttempt: true,
    attemptOwnership: true,
    snapshotScoring: true,
    maxAttempts: true,
    resultAggregation: true,
    shortAnswerAutoGrading: true,
    shortAnswerManualGrading: true,
    shortAnswerAnswerRedaction: true,
    reviewQueueIsolation: true,
    reviewSuggestionDraftOnly: true,
    librarySelfEnrolment: true,
    regradeClosedLoop: true
  });
} finally {
  server.close();
}
