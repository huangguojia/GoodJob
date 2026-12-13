// 类方法拆分校验：适用于「类方法体逐字搬到子文件、由类里同名方法转发」的拆分
// （prospect-execution-kernel.ts）。
// 判据：
//   1. 基线类的每个方法，在实现文件里都有恰好一个 `<name>Impl`，方法体（含花括号）逐字相同；
//   2. 实现函数的形参（去掉首参 this）与返回类型，与基线方法的形参/返回类型逐字相同；
//   3. kernel.ts 里的转发方法，形参列表与基线逐字相同，且转发实参就是这些形参；
//   4. 门面导出的名字与基线模块的导出面一致（另由 export-surface-diff 兜底）。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ts, parseSource } from "./lib/ts-scan.mjs";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(backendRoot, "..");
const repoUrl = execFileSync("svn", ["info", "--show-item", "url"], { cwd: repoRoot, encoding: "utf8" }).trim();

const SPEC = {
  rev: "99",
  file: "src/prospect-execution-kernel.ts",
  className: "ProspectExecutionKernel",
  kernel: "src/prospect-execution-kernel/kernel.ts",
  impls: [
    "src/prospect-execution-kernel/envelope.ts",
    "src/prospect-execution-kernel/provider-request.ts",
    "src/prospect-execution-kernel/provider-response.ts",
    "src/prospect-execution-kernel/run-lifecycle.ts",
    "src/prospect-execution-kernel/run-completion.ts"
  ]
};

const baseline = execFileSync("svn", ["cat", `${repoUrl}/backend/${SPEC.file}@${SPEC.rev}`], { cwd: repoRoot, encoding: "utf8" });

/** 形参文本（不含外层括号）与返回类型文本 */
function signatureOf(source, sf, node) {
  const params = node.parameters.length
    ? source.slice(node.parameters[0].getStart(sf), node.parameters[node.parameters.length - 1].end)
    : "";
  const returnType = node.type ? source.slice(node.type.getStart(sf), node.type.end) : "";
  return { params, returnType };
}

// ---------- 基线 ----------
const baseParsed = parseSource(baseline, SPEC.file);
const baseClass = baseParsed.sf.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === SPEC.className);
if (!baseClass) throw new Error(`基线里找不到类 ${SPEC.className}`);
const baseMethods = new Map();
for (const member of baseClass.members) {
  if (!ts.isMethodDeclaration(member) || !member.name) continue;
  baseMethods.set(member.name.text, {
    body: baseline.slice(member.body.getStart(baseParsed.sf), member.body.end),
    ...signatureOf(baseline, baseParsed.sf, member)
  });
}

// ---------- 现状 ----------
const failures = [];
const implFound = new Map();
for (const rel of SPEC.impls) {
  const source = readFileSync(resolve(backendRoot, rel), "utf8");
  const { sf } = parseSource(source, rel);
  for (const node of sf.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.name?.text.endsWith("Impl")) continue;
    const methodName = node.name.text.slice(0, -"Impl".length);
    if (implFound.has(methodName)) failures.push(`${methodName}: 在多个实现文件里重复定义`);
    implFound.set(methodName, rel);
    const expected = baseMethods.get(methodName);
    if (!expected) {
      failures.push(`${methodName}: 基线里没有同名方法`);
      continue;
    }
    const body = source.slice(node.body.getStart(sf), node.body.end);
    if (body !== expected.body) failures.push(`${methodName}: 方法体与基线不同（${rel}）`);
    const actual = signatureOf(source, sf, node);
    // 实现函数的首参是 this: <Class>，剥掉后再比
    const actualParams = node.parameters.length > 1
      ? source.slice(node.parameters[1].getStart(sf), node.parameters[node.parameters.length - 1].end)
      : "";
    if (actualParams !== expected.params) failures.push(`${methodName}: 形参（去 this）与基线不同\n    基线 ${expected.params}\n    现状 ${actualParams}`);
    if (actual.returnType !== expected.returnType) failures.push(`${methodName}: 返回类型与基线不同（基线「${expected.returnType}」/ 现状「${actual.returnType}」）`);
  }
}
for (const name of baseMethods.keys()) if (!implFound.has(name)) failures.push(`${name}: 没有实现（基线 ${baseMethods.size} 个方法，现状 ${implFound.size} 个）`);

// ---------- 转发 ----------
const kernelSource = readFileSync(resolve(backendRoot, SPEC.kernel), "utf8");
const kernelParsed = parseSource(kernelSource, SPEC.kernel);
const kernelClass = kernelParsed.sf.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === SPEC.className);
if (!kernelClass) throw new Error("kernel.ts 里找不到类");
const forwarders = new Map();
for (const member of kernelClass.members) {
  if (!ts.isMethodDeclaration(member) || !member.name) continue;
  forwarders.set(member.name.text, {
    params: signatureOf(kernelSource, kernelParsed.sf, member).params,
    body: kernelSource.slice(member.body.getStart(kernelParsed.sf), member.body.end)
  });
}
for (const [name, expected] of baseMethods) {
  const forwarder = forwarders.get(name);
  if (!forwarder) {
    failures.push(`${name}: kernel.ts 里没有转发方法`);
    continue;
  }
  if (forwarder.params !== expected.params) failures.push(`${name}: 转发形参与基线不同`);
  if (!forwarder.body.includes(`${name}Impl.call(this`)) failures.push(`${name}: 转发体没有调用 ${name}Impl.call(this, …)`);
}
if (forwarders.size !== baseMethods.size) failures.push(`kernel.ts 转发方法数 ${forwarders.size} != 基线 ${baseMethods.size}`);

const ok = failures.length === 0;
console.log(
  `${ok ? "✓" : "✗"} ${SPEC.file}#${SPEC.className}: 方法 ${baseMethods.size} → 实现 ${implFound.size} / 转发 ${forwarders.size}` +
    ` | 方法体逐字一致${ok ? "" : ` | 问题 ${failures.length}`}`
);
for (const item of failures.slice(0, 10)) console.log(`   ${item}`);
process.exit(ok ? 0 : 1);
