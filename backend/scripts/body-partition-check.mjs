// 函数体切分校验：用于「单个巨型函数按语句切成多簇、由原函数按原顺序调用」的拆分
// （routes/mail.ts、后续 server-core 的 startServer 类同）。
// 判据：基线函数体的每条语句，必须在新代码里按原顺序、逐字出现一次。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ts, parseFile, parseSource } from "./lib/ts-scan.mjs";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(backendRoot, "..");

const SPECS = [
  {
    // 基线修订：r97（本轮 P0 提交）时 mysql-store.ts 仍是原文件
    rev: "97",
    file: "src/mysql-store.ts",
    fn: "ensureSchema",
    clusters: [
      "src/mysql-store/schema/01-core.ts",
      "src/mysql-store/schema/02-crm.ts",
      "src/mysql-store/schema/03-trade.ts",
      "src/mysql-store/schema/04-prospect-agent.ts"
    ]
  },
  {
    // 基线修订：r96（P0 拆分前）
    rev: "96",
    file: "src/routes/mail.ts",
    fn: "registerMailRoutes",
    clusters: [
      "src/routes/mail/tracking.ts",
      "src/routes/mail/profile.ts",
      "src/routes/mail/inbox.ts",
      "src/routes/mail/compose.ts",
      "src/routes/mail/journey.ts",
      "src/routes/mail/inbound.ts",
      "src/routes/mail/development.ts"
    ]
  },
  {
    // self-test 不是单个函数，而是顶层 try 块（734 条语句）按顺序切成 7 段。
    // 末尾的汇总 console.log 留在 runner（src/self-test/run.ts），单独校验它仍在。
    // 基线修订：r98（拆 self-test 之前）
    rev: "98",
    mode: "try-block",
    file: "src/self-test.ts",
    tail: "src/self-test/run.ts",
    clusters: [
      "src/self-test/part-01.ts",
      "src/self-test/part-02.ts",
      "src/self-test/part-03.ts",
      "src/self-test/part-04.ts",
      "src/self-test/part-05.ts",
      "src/self-test/part-06.ts",
      "src/self-test/part-07.ts"
    ]
  },
  {
    // P4：三个超大测试文件的 try 块（顶层 try 或 main 里的 try）按语句切成 3 段。
    // 段与段之间用 return / 入参传值，跨段被赋值又被 catch/finally 读取的状态变量
    // 走 setX()（本脚本反转回直接赋值再比对）。
    // 基线修订：r100（P4 拆分前）
    rev: "100",
    mode: "statement-block",
    file: "src/prospect-execution-kernel-test.ts",
    clusters: [
      "src/prospect-execution-kernel-test/part-01.ts",
      "src/prospect-execution-kernel-test/part-02.ts",
      "src/prospect-execution-kernel-test/part-03.ts"
    ]
  },
  {
    rev: "100",
    mode: "statement-block",
    file: "src/organization-strong-identity-mysql-test.ts",
    mainFn: "main",
    setters: ["databaseCreated", "grantedAccount", "exitCode", "stage"],
    clusters: [
      "src/organization-strong-identity-mysql-test/part-01.ts",
      "src/organization-strong-identity-mysql-test/part-02.ts",
      "src/organization-strong-identity-mysql-test/part-03.ts"
    ]
  },
  {
    rev: "100",
    mode: "statement-block",
    file: "src/prospect-execution-mysql-test.ts",
    mainFn: "main",
    setters: ["databaseCreated", "grantedAccount", "exitCode", "stage"],
    clusters: [
      "src/prospect-execution-mysql-test/part-01.ts",
      "src/prospect-execution-mysql-test/part-02.ts",
      "src/prospect-execution-mysql-test/part-03.ts"
    ]
  }
];

const revision = process.env.BASELINE_REV || "BASE";

// 工作副本的 base 修订落后于基线修订时（例如拆 self-test 用 r98、而 WC 停在 r97），
// `svn cat -r 98 <WC 路径>` 会因 peg 解析失败报 W160013；因此统一走绝对 URL + peg 修订。
const repoUrl = execFileSync("svn", ["info", "--show-item", "url"], { cwd: repoRoot, encoding: "utf8" }).trim();

function baselineText(rel, rev) {
  const target = rev || revision;
  try {
    return execFileSync("svn", ["cat", `${repoUrl}/backend/${rel}@${target}`], { cwd: repoRoot, encoding: "utf8" });
  } catch (error) {
    throw new Error(`取基线失败（${rel}）: ${error.message}`);
  }
}

function bodyStatements(source, path, fnName) {
  const { sf } = parseSource(source, path);
  const node = sf.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === fnName);
  if (!node) throw new Error(`${path} 里找不到函数 ${fnName}`);
  return [...node.body.statements].map((statement) => source.slice(statement.getStart(sf), statement.end));
}

/** 顶层 try 块的体内语句（去掉末尾的汇总 console.log，它留在 runner） */
function tryBlockStatements(source, path) {
  const { sf } = parseSource(source, path);
  const node = sf.statements.find((statement) => ts.isTryStatement(statement));
  if (!node?.tryBlock) throw new Error(`${path} 里找不到顶层 try 块`);
  const statements = node.tryBlock.statements;
  if (!/console\.log\(JSON\.stringify/.test(source.slice(statements[statements.length - 1].getStart(sf), statements[statements.length - 1].end))) {
    throw new Error(`${path} 的 try 块末尾不是汇总输出`);
  }
  return statements.slice(0, -1).map((statement) => source.slice(statement.getStart(sf), statement.end));
}

// 拆 self-test 时每段头部/尾部会插入「跨段变量注入/交棒」块，校验前先整段剥离
const stripInjected = (text) =>
  text.replace(/^[ \t]*\/\/ >>> self-test ctx-(?:in|out)[\s\S]*?^[ \t]*\/\/ <<< self-test ctx-(?:in|out)[ \t]*$/gm, "");

// P4 的测试文件拆分：段头 `// >>> input`、段尾 `// >>> return` 两块由脚本生成，先剥离
const stripMarkers = (text) =>
  text.replace(/^[ \t]*\/\/ >>> (?:input|return)[^\n]*\n[\s\S]*?^[ \t]*\/\/ <<< (?:input|return)[ \t]*$/gm, "");

/** 把 setX(v); 还原成 x = v; （嵌套在 for/if 里的也要还原） */
const invertSetter = (text, names) => {
  if (!names.length) return text;
  const sf = parseSource(text, "stmt.ts").sf;
  const edits = [];
  const walk = (node) => {
    if (ts.isExpressionStatement(node)
      && ts.isCallExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.arguments.length === 1
      && /^set[A-Z]/.test(node.expression.expression.text)) {
      const raw = node.expression.expression.text.slice(3);
      const name = `${raw[0].toLowerCase()}${raw.slice(1)}`;
      if (names.includes(name)) {
        const argument = text.slice(node.expression.arguments[0].getStart(sf), node.expression.arguments[0].end);
        edits.push({ start: node.getStart(sf), end: node.end, text: `${name} = ${argument};` });
      }
    }
    ts.forEachChild(node, walk);
  };
  sf.statements.forEach(walk);
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
};

/** 声明搬进同名目录后深了一层，`new URL("../x")` 变成 `new URL("../../x")`，比对前还原 */
const relocateBack = (text) => text.replace(/new URL\("\.\.\/\.\.\//g, 'new URL("../');

/** 整个 try 块的全部语句（mainFn 为空时取顶层 try） */
function tryBlockStatementsAll(source, path, fnName) {
  const { sf } = parseSource(source, path);
  const host = fnName ? sf.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === fnName) : null;
  const scope = host ? host.body.statements : sf.statements;
  const node = scope.find((statement) => ts.isTryStatement(statement));
  if (!node?.tryBlock) throw new Error(`${path} 里找不到 try 块`);
  return node.tryBlock.statements.map((statement) => source.slice(statement.getStart(sf), statement.end));
}

const undent = (text) => text.split("\n").map((line) => line.replace(/^  /, "")).join("\n").trim();

let failed = false;
for (const spec of SPECS) {
  const baseline = baselineText(spec.file, spec.rev);
  const expected = (
    spec.mode === "statement-block"
      ? tryBlockStatementsAll(baseline, spec.file, spec.mainFn)
      : spec.mode === "try-block"
        ? tryBlockStatements(baseline, spec.file)
        : bodyStatements(baseline, spec.file, spec.fn)
  ).map((text) => text.trim());
  const actual = [];
  for (const cluster of spec.clusters) {
    let source = readFileSync(resolve(backendRoot, cluster), "utf8");
    if (spec.mode === "try-block") source = stripInjected(source);
    if (spec.mode === "statement-block") source = stripMarkers(source);
    const { sf } = parseSource(source, cluster);
    const fn = sf.statements.find((statement) => ts.isFunctionDeclaration(statement));
    if (!fn) throw new Error(`${cluster} 没有函数声明`);
    // try-block / statement-block 的语句是逐字搬运、绝对缩进不变，直接 trim 即可；
    // 函数体切分模式（mail / mysql-store）额外缩进了 2 格，需要还原一层。
      const shape = spec.mode === undefined || spec.mode === "function" ? undent : (text) => text.trim();
    for (const statement of fn.body.statements) {
      let text = shape(source.slice(statement.getStart(sf), statement.end));
      if (spec.mode === "statement-block") text = invertSetter(relocateBack(text), spec.setters || []);
      actual.push(text);
    }
  }

  const mismatch = [];
  const max = Math.max(expected.length, actual.length);
  for (let index = 0; index < max; index += 1) {
    if (expected[index] !== actual[index]) mismatch.push({ index, expected: expected[index]?.slice(0, 80), actual: actual[index]?.slice(0, 80) });
  }

  // 附加：端点 (method, path) 序列必须一致
  const endpoints = (list) =>
    list
      .map((text) => /^app\.(get|post|put|patch|delete)\(\s*"([^"]+)"/.exec(text))
      .filter(Boolean)
      .map((match) => `${match[1]} ${match[2]}`);
  const expectedEndpoints = endpoints(expected);
  const actualEndpoints = endpoints(actual);
  const endpointsEqual = expectedEndpoints.join("|") === actualEndpoints.join("|");

  // 附加（try-block 模式）：留在 runner 的末尾语句必须原样存在且只有一处
  let tailOk = true;
  if (spec.tail) {
    const tailSource = readFileSync(resolve(backendRoot, spec.tail), "utf8");
    const { sf: tailSf } = parseSource(tailSource, spec.tail);
    const found = tailSf.statements.filter((statement) => /console\.log\(JSON\.stringify/.test(tailSource.slice(statement.getStart(tailSf), statement.end))).length;
    tailOk = found === 1;
  }

  const ok = mismatch.length === 0 && endpointsEqual && tailOk;
  if (!ok) failed = true;
  console.log(`${ok ? "✓" : "✗"} ${spec.file}${spec.fn ? `#${spec.fn}` : "#try-block"}: 语句 ${expected.length} → ${actual.length}${ok ? "" : ` | 不一致 ${mismatch.length}`}${endpointsEqual ? (expectedEndpoints.length ? ` | 端点 ${expectedEndpoints.length} 顺序一致` : "") : " | 端点序列不同"}${spec.tail ? (tailOk ? ` | 汇总输出在 ${spec.tail}` : ` | 汇总输出缺失/重复`) : ""}`);
  for (const item of mismatch.slice(0, 5)) console.log(`   #${item.index} 期望 ${item.expected} / 实际 ${item.actual}`);
}

process.exit(failed ? 1 : 0);
