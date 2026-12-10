/**
 * 考试功能端到端自测（管理员 + 考生双角色）
 *
 * 覆盖：组卷 → 指定考生 → 试卷库投放 → 考生自助开考 → 客观题系统判分 →
 *       简答题派 CLI → CLI 借用申请/审批/收回 → 重新批阅 → 关闭考试。
 *
 * 用法（凭据走环境变量，脚本里不写死密码）：
 *   BASE=http://127.0.0.1:4188 \
 *   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=xxx \
 *   CANDIDATE_EMAIL=sales@example.com CANDIDATE_PASSWORD=xxx \
 *   [OUTSIDER_EMAIL=sales2@example.com OUTSIDER_PASSWORD=xxx] \
 *   node scripts/exam-selftest.mjs
 *
 * 输出：逐条 PASS/FAIL；末行 ===SUMMARY=== 之后是一段 JSON，便于归档进测试报告。
 * 副作用：会建一场「【自测】…」考试并留下答卷，跑完请删除：
 *   DELETE /api/exams/:examId（管理员令牌），脚本末尾会打印这条命令。
 */
const BASE = process.env.BASE || "http://127.0.0.1:4188";
const ADMIN = { email: process.env.ADMIN_EMAIL || "", password: process.env.ADMIN_PASSWORD || "" };
const CANDIDATE = { email: process.env.CANDIDATE_EMAIL || "", password: process.env.CANDIDATE_PASSWORD || "" };
const OUTSIDER = { email: process.env.OUTSIDER_EMAIL || "", password: process.env.OUTSIDER_PASSWORD || "" };
const CLI_WAIT_SECONDS = Number(process.env.CLI_WAIT_SECONDS || 240);

for (const [name, account] of [["ADMIN", ADMIN], ["CANDIDATE", CANDIDATE]]) {
  if (!account.email || !account.password) {
    console.error(`缺少 ${name}_EMAIL / ${name}_PASSWORD 环境变量`);
    process.exit(2);
  }
}

const OUT = [];
const t0 = Date.now();

async function call(method, path, token, body) {
  const started = Date.now();
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { status: res.status, json, text, ms: Date.now() - started };
}

function rec(id, role, title, ok, detail) {
  OUT.push({ id, role, title, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} [${role}] ${title} :: ${detail}`);
}

async function login(account) {
  const r = await call("POST", "/api/auth/login", null, account);
  if (r.status !== 200 || !r.json?.token) throw new Error(`登录失败 ${account.email} ${r.status}`);
  return r.json.token;
}

const admin = await login(ADMIN);
const candidate = await login(CANDIDATE);
const outsider = OUTSIDER.email ? await login(OUTSIDER) : null;
const candidateId = (await call("GET", "/api/auth/me", candidate)).json?.user?.id;
if (!candidateId) throw new Error("拿不到考生 user id（/api/auth/me）");

// ---------- 管理员：组卷 ----------
const bankRaw = (await call("GET", "/api/exam-questions", admin)).json;
const bank = Array.isArray(bankRaw) ? bankRaw : bankRaw.questions || [];
const singles = bank.filter((q) => q.questionType === "single").slice(0, 2);
const shorts = bank.filter((q) => q.questionType === "short").slice(0, 1);
if (!singles.length || !shorts.length) throw new Error("题库里至少要各有 1 道单选与 1 道简答题");

const created = await call("POST", "/api/exams", admin, {
  title: `【自测】试卷库与改卷 CLI 闭环 ${new Date().toISOString().slice(11, 16)}`,
  category: "自测",
  questionIds: [...singles, ...shorts].map((q) => q.id),
  durationMinutes: 20,
  passScore: 60,
  targetRole: "sales",
  instructions: "自测用卷，可随时删除。"
});
const examId = created.json?.exam?.id;
rec("A1", "管理员", "组卷建考试（2 客观 + 1 简答）",
  created.status === 200 && created.json?.exam?.questionCount === 3,
  `${created.status} questionCount=${created.json?.exam?.questionCount} ${created.ms}ms`);

// ---------- 管理员：发布到指定考生 ----------
const pubAssigned = await call("PATCH", `/api/exams/${examId}/publish`, admin, {
  publishTarget: "assigned", assigneeIds: [candidateId], maxAttempts: 1, allowReview: true
});
rec("A2", "管理员", "发布为「指定考生」，只点名 1 人",
  pubAssigned.status === 200 && pubAssigned.json?.assignments?.length === 1,
  `${pubAssigned.status} assignments=${pubAssigned.json?.assignments?.length} target=${pubAssigned.json?.exam?.publishTarget}`);

// ---------- 考生：名单外不可考 ----------
if (outsider) {
  const denied = await call("POST", `/api/exams/${examId}/start`, outsider);
  rec("C9", "考生", "名单外考生开考被拒（私有卷）", denied.status === 404,
    `${denied.status} ${denied.json?.message || ""}`);
}

// ---------- 管理员：改发布为试卷库 ----------
const pubLib = await call("PATCH", `/api/exams/${examId}/publish`, admin, {
  publishTarget: "library", maxAttempts: 1, allowReview: true, instructions: "库模式自测卷"
});
rec("A3", "管理员", "改发布为「投到试卷库」，名单清空",
  pubLib.status === 200 && pubLib.json?.assignments?.length === 0,
  `${pubLib.status} assignments=${pubLib.json?.assignments?.length} target=${pubLib.json?.exam?.publishTarget}`);

// ---------- 考生：库卷可见 + 自助开考 ----------
const candExams = await call("GET", "/api/exams", candidate);
const candList = Array.isArray(candExams.json) ? candExams.json : candExams.json?.exams || [];
const visible = candList.find((item) => item.id === examId);
rec("C1", "考生", "库卷出现在考生「我的考试」",
  Boolean(visible) && visible.publishTarget === "library",
  `${candExams.status} 共 ${candList.length} 场，命中=${Boolean(visible)}`);

const start = await call("POST", `/api/exams/${examId}/start`, candidate);
const questions = start.json?.questions || [];
const leaked = questions.some((q) => q.correctIndexes || q.correctIndex !== undefined || q.referenceAnswer);
rec("C2", "考生", "库卷自主开考（现场建作答记录）",
  start.status === 201 && questions.length === 3,
  `${start.status} 题数=${questions.length} resumed=${start.json?.resumed}`);
rec("C3", "考生", "开考下发题目不泄露答案", !leaked, leaked ? "题目里带了正确答案" : "只下发题干与选项");

// ---------- 考生：作答与交卷 ----------
const attemptId = start.json?.attempt?.id;
const answers = {};
for (const q of questions) {
  answers[q.id] = q.questionType === "short"
    ? "先确认交期提前的原因，再和计划确认能否插单；若不能，给出分批出货方案并说明运费变化，让客户在价格与时间之间做选择。"
    : [0];
}
const save = await call("PATCH", `/api/exam-attempts/${attemptId}/answers`, candidate, { answers });
rec("C4", "考生", "答案自动保存", save.status === 200, `${save.status} ${save.ms}ms`);

const submit = await call("POST", `/api/exam-attempts/${attemptId}/submit`, candidate, { answers });
const submitted = submit.json?.attempt;
rec("C5", "考生", "交卷：客观题即时判分、简答题转待批",
  submit.status === 200 && submitted?.reviewStatus === "pending",
  `${submit.status} score=${submitted?.score} review=${submitted?.reviewStatus} engine=${submitted?.gradingEngine || "-"} task=${Boolean(submitted?.gradingTaskId)}`);

const again = await call("POST", `/api/exams/${examId}/start`, candidate);
rec("C6", "考生", "超过最大作答次数被拦", again.status === 409, `${again.status} ${again.json?.message || ""}`);

const peek = await call("GET", `/api/exams/${examId}/attempts/${attemptId}/review`, candidate);
rec("C7", "考生", "考生越权拉批阅详情被拒", peek.status === 403, `${peek.status} ${peek.json?.message || ""}`);

// ---------- 考生：绑定自己的 CLI ----------
const pairing = await call("POST", "/api/integrations/local-runners/pairings", candidate, { deviceName: "自测-我的改卷 CLI" });
rec("C8", "考生", "生成一次性配对码绑定自己的 CLI",
  pairing.status === 201 && Boolean(pairing.json?.data?.pairingCode),
  `${pairing.status} code=${pairing.json?.data?.pairingCode?.slice(0, 6) || "无"}…`);

// ---------- 考生：申请借用管理员 CLI ----------
const grants = await call("GET", "/api/exam-runner-grants", candidate);
const borrowable = grants.json?.borrowable || [];
const apply = borrowable.length
  ? await call("POST", "/api/exam-runner-grants", candidate, { runnerId: borrowable[0].id, examId, reason: "自测：本机没装 codex" })
  : { status: 0 };
rec("C10", "考生", "申请借用管理员 CLI（进入待批）",
  apply.status === 201 && apply.json?.grant?.status === "pending",
  `borrowable=${borrowable.length} → ${apply.status} status=${apply.json?.grant?.status}`);

// ---------- 管理员：审批与收回 ----------
const pending = await call("GET", "/api/exam-runner-grants?scope=review", admin);
const grantId = apply.json?.grant?.id;
rec("A4", "管理员", "管理员看到待批借用申请",
  pending.status === 200 && (pending.json?.grants || []).some((g) => g.id === grantId),
  `${pending.status} 待批=${pending.json?.pendingForMe} 条数=${(pending.json?.grants || []).length}`);

const approve = await call("PATCH", `/api/exam-runner-grants/${grantId}`, admin, { action: "approve" });
const activeAfterApprove = await call("GET", "/api/exam-runner-grants", candidate);
rec("A5", "管理员", "同意借用，考生侧立即生效（24h）",
  approve.status === 200 && (activeAfterApprove.json?.activeRunnerIds || []).length === 1,
  `${approve.status} status=${approve.json?.grant?.status} expires=${approve.json?.grant?.expiresAt}`);

const revoke = await call("PATCH", `/api/exam-runner-grants/${grantId}`, admin, { action: "revoke" });
const activeAfterRevoke = await call("GET", "/api/exam-runner-grants", candidate);
rec("A6", "管理员", "提前收回授权，考生侧立即失效",
  revoke.status === 200 && (activeAfterRevoke.json?.activeRunnerIds || []).length === 0,
  `${revoke.status} status=${revoke.json?.grant?.status} 考生active=${(activeAfterRevoke.json?.activeRunnerIds || []).length}`);

// ---------- 管理员：成绩分析 ----------
const results = await call("GET", `/api/exams/${examId}/results`, admin);
rec("A7", "管理员", "成绩分析可读（含该考生与汇总）",
  results.status === 200 && Number(results.json?.summary?.assigned || 0) >= 1,
  `${results.status} ${results.ms}ms summary=${JSON.stringify(results.json?.summary || null)}`);

// ---------- 等待简答题自动改卷落定 ----------
let graded = null;
const deadline = Date.now() + CLI_WAIT_SECONDS * 1000;
while (Date.now() < deadline) {
  const snapshot = await call("GET", `/api/exams/${examId}/results`, admin);
  // 成绩接口返回的字段是 assignments（早期版本曾被脚本误读成 results/rows，导致 C11 永远判 pending）
  const rows = snapshot.json?.assignments || snapshot.json?.results || snapshot.json?.rows || [];
  const flat = rows.flatMap((item) => item.attempts || []);
  const hit = flat.find((item) => item.id === attemptId);
  if (hit && hit.reviewStatus && hit.reviewStatus !== "pending") { graded = hit; break; }
  await new Promise((r) => setTimeout(r, 3000));
}
rec("C11", "考生", "简答题自动改卷落定（CLI→模型→启发式）", Boolean(graded),
  graded
    ? `engine=${graded.gradingEngine} ref=${graded.gradingRef || "-"} score=${graded.score}`
    : `${CLI_WAIT_SECONDS}s 内仍 pending`);

// ---------- 管理员：重新批阅 ----------
const regrade = await call("POST", `/api/exam-attempts/${attemptId}/regrade`, admin);
rec("A8", "管理员", "管理员触发重新批阅（轮次 +1）", regrade.status === 200,
  `${regrade.status} round=${regrade.json?.gradingRound} deferred=${regrade.json?.outcome?.deferred} engine=${regrade.json?.outcome?.engine || "-"}`);

// ---------- 权限：非管理角色不能建卷 ----------
if (outsider) {
  const unauthorized = await call("POST", "/api/exams", outsider, { title: "越权卷", category: "x", questionIds: [singles[0].id] });
  rec("A9", "管理员", "非管理角色建卷被拒（403）", unauthorized.status === 403,
    `${unauthorized.status} ${unauthorized.json?.message || ""}`);
}

// ---------- 管理员：关闭考试 ----------
const close = await call("PATCH", `/api/exams/${examId}/close`, admin);
const afterClose = await call("POST", `/api/exams/${examId}/start`, candidate);
rec("A10", "管理员", "关闭考试后考生不能再开考，且提示本场已结束",
  close.status === 200 && afterClose.status === 409 && /已结束/.test(String(afterClose.json?.message || "")),
  `${close.status} → start ${afterClose.status} ${afterClose.json?.message || ""}`);

console.log("\n===SUMMARY===");
console.log(JSON.stringify({ examId, attemptId, totalMs: Date.now() - t0, items: OUT }));
console.log(`\n清理：DELETE ${BASE}/api/exams/${examId}（需管理员令牌）`);
