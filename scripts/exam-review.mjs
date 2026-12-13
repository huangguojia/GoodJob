#!/usr/bin/env node
/**
 * 考试改卷 CLI。
 *
 * 只跟运行中的 API 说话（默认 127.0.0.1:4188），不碰数据库、不依赖构建产物，
 * 所以服务起来了就能用：先 `list` 看待批阅，再 `show` 看卷，`suggest` 出建议分，
 * 最后 `score` 打分提交。
 *
 * 用法：
 *   npm run exam:review -- list
 *   npm run exam:review -- show 1
 *   npm run exam:review -- suggest 1 --apply
 *   npm run exam:review -- score 1 1=85 2=70 --comment "压价应对思路清楚"
 *
 * 账号取用顺序：--email/--password → GOODJOB_EMAIL/GOODJOB_PASSWORD →
 * 初始管理员凭据文件（~/.goodjob-crm/initial-admin.json，或 GOODJOB_INITIAL_ADMIN_FILE）。
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEFAULT_API = process.env.GOODJOB_API || "http://127.0.0.1:4188";
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (color ? `\u001b[${code}m${text}\u001b[0m` : String(text));
const dim = (text) => paint("2", text);
const bold = (text) => paint("1", text);
const red = (text) => paint("31", text);
const green = (text) => paint("32", text);
const yellow = (text) => paint("33", text);
const cyan = (text) => paint("36", text);

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    if (["json", "apply", "heuristic", "overwrite", "dry", "all", "help"].includes(name)) {
      flags[name] = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      flags[name] = true;
      continue;
    }
    flags[name] = value;
    index += 1;
  }
  return { flags, positional };
}

function helpText() {
  return `
${bold("GoodJob 改卷 CLI")}

命令：
  ${cyan("list")}                        列出待批阅答卷（按交卷时间从早到晚）
  ${cyan("show")} <序号|attemptId>       看一份卷子：题面、考生作答、参考答案、采分点
  ${cyan("suggest")} <序号|attemptId>    生成建议分（模型优先，未配置模型则按采分点启发式）
  ${cyan("score")} <序号|attemptId> 题=分…  打分并提交，例：score 1 1=85 2=70
  ${cyan("regrade")} <序号|attemptId>    重新批阅：清空草稿分，重走 CLI → 模型 → 采分点

参数：
  --apply            suggest 时把建议分直接提交
  --heuristic        suggest 时只用采分点启发式，不调模型
  --overwrite        suggest 时连已批过的题也重新生成
  --comment "…"      score 时给这些题写同一句评语
  --dry              score 时只打印不提交
  --json             输出原始 JSON，便于管道处理
  --api <url>        API 地址，默认 ${DEFAULT_API}
  --email/--password 登录账号，默认读初始管理员凭据文件

示例：
  npm run exam:review -- list
  npm run exam:review -- suggest 1
  npm run exam:review -- score 1 1=80 --comment "让步节奏可再细化"
`.trim();
}

// ---------------------------------------------------------------------------
// HTTP 客户端（自带 cookie + CSRF，不引第三方依赖）
// ---------------------------------------------------------------------------

class ApiClient {
  constructor(base) {
    this.base = base.replace(/\/+$/, "");
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  absorb(response) {
    const jars = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    for (const raw of jars) {
      const pair = String(raw).split(";")[0];
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      this.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  }

  async request(method, path, body) {
    const headers = {};
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    const csrf = this.cookies.get("gj_csrf");
    if (csrf && method !== "GET" && method !== "HEAD") headers["x-csrf-token"] = decodeURIComponent(csrf);
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    this.absorb(response);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!response.ok) {
      const message = (data && (data.message || data.error)) || `HTTP ${response.status}`;
      const error = new Error(message);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }
}

// ---------------------------------------------------------------------------
// 登录凭据
// ---------------------------------------------------------------------------

function credentialsFile() {
  const explicit = process.env.GOODJOB_INITIAL_ADMIN_FILE;
  if (explicit) return explicit;
  const dataDir = process.env.GOODJOB_DATA_DIR || join(homedir(), ".goodjob-crm");
  return join(dataDir, "initial-admin.json");
}

function readCredentials() {
  const file = credentialsFile();
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  try {
    const parsed = JSON.parse(text);
    if (parsed?.email && parsed?.password) return { email: String(parsed.email), password: String(parsed.password) };
  } catch {
    // 不是 JSON，按 KEY=VALUE 兜底
  }
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(EMAIL|USER|PASSWORD)\s*=\s*(.+?)\s*$/i);
    if (match) values[match[1].toUpperCase()] = match[2];
  }
  const email = values.EMAIL || values.USER;
  if (email && values.PASSWORD) return { email, password: values.PASSWORD };
  return null;
}

function resolveCredentials(flags) {
  if (flags.email && flags.password) return { email: String(flags.email), password: String(flags.password) };
  if (process.env.GOODJOB_EMAIL && process.env.GOODJOB_PASSWORD) {
    return { email: process.env.GOODJOB_EMAIL, password: process.env.GOODJOB_PASSWORD };
  }
  const fromFile = readCredentials();
  if (fromFile) return fromFile;
  throw new Error("没有可用账号：请带 --email/--password，或设置 GOODJOB_EMAIL/GOODJOB_PASSWORD，或确认初始管理员凭据文件存在");
}

// ---------------------------------------------------------------------------
// 输出小工具
// ---------------------------------------------------------------------------

function textWidth(value) {
  let width = 0;
  for (const char of String(value)) width += /[\u4e00-\u9fa5\uff00-\uffef]/.test(char) ? 2 : 1;
  return width;
}

function padEndWidth(value, target) {
  return String(value) + " ".repeat(Math.max(0, target - textWidth(value)));
}

function wrap(text, width = 84) {
  const source = String(text ?? "").replace(/\r\n/g, "\n");
  const lines = [];
  for (const paragraph of source.split("\n")) {
    if (!paragraph.trim()) {
      lines.push("");
      continue;
    }
    let current = "";
    let currentWidth = 0;
    for (const char of paragraph) {
      const charWidth = /[\u4e00-\u9fa5\uff00-\uffef]/.test(char) ? 2 : 1;
      if (currentWidth + charWidth > width) {
        lines.push(current);
        current = "";
        currentWidth = 0;
      }
      current += char;
      currentWidth += charWidth;
    }
    if (current) lines.push(current);
  }
  return lines;
}

function indentLines(text, prefix = "    ") {
  return wrap(text).map((line) => prefix + line).join("\n");
}

/** 判分来源的中文说法。system = 选择题由系统按标准答案判。 */
function engineLabel(attempt) {
  const round = Number(attempt?.gradingRound || 1);
  const suffix = round > 1 ? `（第 ${round} 轮）` : "";
  const engine = String(attempt?.gradingEngine || "") || (attempt?.reviewStatus === "none" ? "system" : "");
  const text = engine === "system" ? "选择题由系统判分"
    : engine === "local-cli" ? `本地 CLI「${attempt?.gradingRef || "执行器"}」`
    : engine === "model" ? `AI 模型「${attempt?.gradingRef || "默认模型"}」`
    : engine === "heuristic" ? "采分点建议分（未经模型）"
    : engine === "manual" ? "主管人工批阅"
    : "未知";
  return text + suffix;
}

function formatTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (input) => String(input).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// 业务
// ---------------------------------------------------------------------------

async function fetchPending(client) {
  const result = await client.request("GET", "/api/exam-reviews/pending");
  return Array.isArray(result?.pending) ? result.pending : [];
}

/** 序号按 `list` 里看到的顺序解析（1 起），也接受完整 attemptId。 */
async function resolveAttempt(client, ref) {
  const value = String(ref ?? "").trim();
  if (!value) throw new Error("缺少答卷序号：先跑 `list` 看待批阅清单");
  const pending = await fetchPending(client);
  if (!pending.length) throw new Error("当前没有待批阅的卷子");
  let target;
  if (/^\d+$/.test(value)) {
    const index = Number(value) - 1;
    if (index < 0 || index >= pending.length) throw new Error(`序号 ${value} 超出范围（当前 ${pending.length} 份待批阅）`);
    target = pending[index];
  } else {
    target = pending.find((item) => item.attemptId === value || item.attemptId.startsWith(value));
    if (!target) throw new Error("待批阅清单里没有这份卷子：可能已批完，或不在你的管理范围内");
  }
  return { target, pending };
}

async function commandList(client, flags) {
  const pending = await fetchPending(client);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ pending }, null, 2)}\n`);
    return;
  }
  if (!pending.length) {
    process.stdout.write(`${green("当前没有待批阅的卷子。")}\n`);
    return;
  }
  const rows = pending.map((item, index) => [
    String(index + 1),
    item.candidate?.name || "未知",
    `${item.examTitle}${item.autoSubmitted ? "（超时交卷）" : ""}`,
    formatTime(item.submittedAt),
    `${item.reviewedCount}/${item.shortCount}`,
    `${item.objectiveCorrect}/${item.objectiveTotal}`
  ]);
  const header = ["#", "考生", "考试", "交卷", "批阅进度", "客观题"];
  const widths = header.map((title, column) => Math.max(textWidth(title), ...rows.map((row) => textWidth(row[column]))));
  const line = (cells) => cells.map((cell, column) => padEndWidth(cell, widths[column])).join("  ");
  process.stdout.write(`${dim(line(header))}\n`);
  for (const row of rows) process.stdout.write(`${line(row)}\n`);
  process.stdout.write(`\n共 ${bold(String(pending.length))} 份待批阅 · 批阅进度为「已批/简答题数」\n`);
  process.stdout.write(dim(`下一步：npm run exam:review -- show 1\n`));
}

async function loadReview(client, target) {
  return client.request("GET", `/api/exams/${encodeURIComponent(target.examId)}/attempts/${encodeURIComponent(target.attemptId)}/review`);
}

function printQuestion(item, index, attempt) {
  const isShort = item.subjective;
  const raw = attempt.answers?.[item.id];
  const answerText = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map((value) => String.fromCharCode(65 + Number(value))).join("、") : raw == null ? "" : String.fromCharCode(65 + Number(raw));
  const correct = Array.isArray(item.answerIndexes) && item.answerIndexes.length ? item.answerIndexes : [item.answerIndex];
  const correctText = correct.map((value) => String.fromCharCode(65 + Number(value))).join("、");
  const review = attempt.reviews?.[item.id];
  process.stdout.write(`\n${bold(`第 ${index + 1} 题`)} ${dim(isShort ? "简答" : "客观")}${item.points ? dim(` · ${item.points} 分`) : ""}\n`);
  process.stdout.write(`${indentLines(item.stem, "  ")}\n`);
  if (isShort) {
    process.stdout.write(`  ${dim("考生作答：")}\n${indentLines(answerText || "（空白）")}\n`);
    if (item.referenceAnswer) process.stdout.write(`  ${dim("参考答案：")}\n${indentLines(item.referenceAnswer)}\n`);
    if (item.keywords?.length) process.stdout.write(`  ${dim("采分点：")}${item.keywords.join("、")}\n`);
    process.stdout.write(`  ${dim("当前评分：")}${review ? `${review.score} 分${review.comment ? ` · ${review.comment}` : ""}` : yellow("待批阅")}\n`);
  } else {
    const hit = answerText === correctText;
    process.stdout.write(`  ${dim("考生作答：")}${answerText || "（未作答）"} ${hit ? green("✓") : red("✗")} ${dim(`正确答案 ${correctText}`)}\n`);
  }
}

async function commandShow(client, flags, positional) {
  const { target } = await resolveAttempt(client, positional[0]);
  const detail = await loadReview(client, target);
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
    return;
  }
  const exam = detail.exam || {};
  const candidate = detail.candidate?.name || target.candidate?.name || "未知考生";
  process.stdout.write(`${bold(exam.title || target.examTitle)}  ${dim("·")}  ${candidate}\n`);
  process.stdout.write(
    `${dim("交卷")} ${formatTime(detail.attempt?.submittedAt)}   ${dim("及格线")} ${exam.passScore || target.passScore}   ` +
    `${dim("客观题")} ${detail.attempt?.correctCount ?? 0}/${target.objectiveTotal}   ${dim("待批简答")} ${target.shortCount - target.reviewedCount}\n`
  );
  process.stdout.write(`${dim("判分来源")} ${engineLabel(detail.attempt)}
`);
  const questions = Array.isArray(detail.questions) ? detail.questions : [];
  questions.forEach((item, index) => printQuestion(item, index, detail.attempt || {}));
  process.stdout.write(`\n${dim(`下一步：npm run exam:review -- suggest ${positional[0]}`)}\n`);
}

function printSuggestions(result, positional) {
  const items = Array.isArray(result.items) ? result.items : [];
  const label = result.source === "ai" ? green(`模型 ${result.model}`) : yellow("采分点启发式");
  process.stdout.write(`${bold("建议分")}  ${dim("来源")} ${label}\n`);
  for (const warning of result.warnings || []) process.stdout.write(`${yellow("!")} ${dim(warning)}\n`);
  items.forEach((item, index) => {
    process.stdout.write(`\n${bold(`第 ${index + 1} 题`)}${item.points ? dim(` · ${item.points} 分`) : ""}\n`);
    process.stdout.write(`${indentLines(item.stem, "  ")}\n`);
    if (item.hits?.length) process.stdout.write(`  ${dim("命中采分点：")}${green(item.hits.join("、"))}\n`);
    if (item.misses?.length) process.stdout.write(`  ${dim("遗漏采分点：")}${red(item.misses.join("、"))}\n`);
    if (item.suggested) {
      const tag = item.suggested.overridden ? dim("（覆盖已批分）") : "";
      process.stdout.write(`  ${dim("建议：")}${bold(`${item.suggested.score} 分`)}${tag} ${dim("·")} ${item.suggested.comment}\n`);
    } else {
      process.stdout.write(`  ${dim("已批阅，未生成建议分")}${item.existing ? ` · ${item.existing.score} 分` : ""}\n`);
    }
  });
  process.stdout.write(`\n${dim(`提交建议分：npm run exam:review -- suggest ${positional[0]} --apply`)}\n`);
}

function printSubmission(result) {
  const attempt = result.attempt || {};
  const pending = result.pendingReviewCount;
  const passed = attempt.passed ? green("已通过") : red("未通过");
  process.stdout.write(`\n${bold("已提交批阅")}  总分 ${bold(String(attempt.score))} 分 · ${passed}${attempt.reviewStatus === "pending" ? yellow("（还有简答题未批完，暂不计入通过率）") : ""}\n`);
  if (typeof pending === "number") process.stdout.write(`${dim("该考试剩余待批阅")} ${pending} 份\n`);
}

async function commandSuggest(client, flags, positional) {
  const { target } = await resolveAttempt(client, positional[0]);
  const payload = {};
  if (flags.heuristic) payload.useAi = false;
  // --apply 只提交「还没批过」的那几题；要连人工分一起覆盖必须显式 --overwrite
  payload.overwrite = Boolean(flags.overwrite);
  const result = await client.request("POST", `/api/exam-attempts/${encodeURIComponent(target.attemptId)}/review/suggest`, payload);
  if (flags.json && !flags.apply) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  printSuggestions(result, positional);
  if (!flags.apply) return;
  const reviews = result.reviews || {};
  if (!Object.keys(reviews).length) {
    process.stdout.write(`\n${yellow("没有可提交的建议分。")}\n`);
    return;
  }
  const submitted = await client.request("PATCH", `/api/exam-attempts/${encodeURIComponent(target.attemptId)}/review`, { reviews });
  printSubmission(submitted);
}

/** `1=85` / `1:85` / `<questionId>=85` 都认；题号是 show 里看到的顺序号（1 起）。 */
async function commandRegrade(client, flags, positional) {
  const { target } = await resolveAttempt(client, positional[0]);
  const result = await client.request("POST", `/api/exam-attempts/${encodeURIComponent(target.attemptId)}/regrade`, {});
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  const outcome = result.outcome || {};
  process.stdout.write(`${green("已重新批阅")} ${bold(target.candidate?.name || "该考生")} · ${target.examTitle}\n`);
  process.stdout.write(`${dim("来源")} ${engineLabel(result.attempt)}   ${dim("轮次")} 第 ${result.gradingRound || 1} 轮\n`);
  process.stdout.write(`${dim("说明")} ${outcome.note || "已重新派单"}\n`);
  if (outcome.deferred) process.stdout.write(`${dim("等结果")} 批完会给考生发站内信，稍后用 show 查看\n`);
  else process.stdout.write(`${dim("当前总分")} ${bold(String(result.attempt?.score ?? 0))}\n`);
}

function parseScores(tokens, questions) {
  const shortIndexes = questions.map((item, index) => (item.subjective ? index + 1 : null)).filter(Boolean);
  const byId = new Map(questions.map((item) => [item.id, item]));
  const reviews = {};
  for (const token of tokens) {
    const match = String(token).match(/^(.+?)\s*[=:]\s*(\d{1,3})$/);
    if (!match) throw new Error(`看不懂这一项：${token}（应写成 1=85）`);
    const [, rawRef, rawScore] = match;
    const score = Number(rawScore);
    if (!Number.isFinite(score) || score < 0 || score > 100) throw new Error(`分数必须在 0-100 之间：${token}`);
    let questionId = "";
    if (/^\d+$/.test(rawRef)) {
      const questionNumber = Number(rawRef);
      if (!shortIndexes.includes(questionNumber)) {
        throw new Error(`第 ${questionNumber} 题不是简答题，只需要批简答（简答题号：${shortIndexes.join("、")}）`);
      }
      questionId = questions[questionNumber - 1].id;
    } else {
      const hit = byId.get(rawRef) || questions.find((item) => item.id.startsWith(rawRef));
      if (!hit) throw new Error(`找不到题目：${rawRef}`);
      if (!hit.subjective) throw new Error(`第 ${rawRef} 题不是简答题`);
      questionId = hit.id;
    }
    reviews[questionId] = { score: Math.round(score), comment: "" };
  }
  return reviews;
}

async function commandScore(client, flags, positional) {
  const ref = positional[0];
  const scoreTokens = positional.slice(1);
  if (!ref || !scoreTokens.length) throw new Error("用法：score <序号> 1=85 2=70 [--comment \"…\"]");
  const { target } = await resolveAttempt(client, ref);
  const detail = await loadReview(client, target);
  const questions = Array.isArray(detail.questions) ? detail.questions : [];
  const reviews = parseScores(scoreTokens, questions);
  if (flags.comment) {
    for (const key of Object.keys(reviews)) reviews[key].comment = String(flags.comment);
  }
  if (flags.dry || flags.json) {
    process.stdout.write(`${JSON.stringify({ attemptId: target.attemptId, reviews }, null, 2)}\n`);
    if (flags.dry) {
      process.stdout.write(dim("\n（--dry：未提交）\n"));
      return;
    }
    return;
  }
  const submitted = await client.request("PATCH", `/api/exam-attempts/${encodeURIComponent(target.attemptId)}/review`, { reviews });
  printSubmission(submitted);
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const command = positional.shift() || "list";
  if (flags.help || command === "help" || command === "--help") {
    process.stdout.write(`${helpText()}\n`);
    return;
  }
  const client = new ApiClient(flags.api || DEFAULT_API);
  try {
    await client.request("POST", "/api/auth/login", resolveCredentials(flags));
  } catch (error) {
    if (error.status === 401) throw new Error("登录失败：账号或口令不对（--email/--password 可覆盖默认凭据）");
    if (error.code === "ECONNREFUSED" || /fetch failed/i.test(String(error.message))) {
      throw new Error(`连不上 ${flags.api || DEFAULT_API}，先确认后端服务已启动`);
    }
    throw error;
  }
  switch (command) {
    case "list":
    case "ls":
      return commandList(client, flags);
    case "show":
    case "view":
      return commandShow(client, flags, positional);
    case "suggest":
    case "ai":
      return commandSuggest(client, flags, positional);
    case "regrade":
    case "redo":
      await commandRegrade(client, flags, positional);
      break;
    case "score":
    case "grade":
      return commandScore(client, flags, positional);
    default:
      throw new Error(`未知命令：${command}\n\n${helpText()}`);
  }
}

main().catch((error) => {
  process.stderr.write(`${red("×")} ${error.message || error}\n`);
  process.exit(1);
});
