// 声明级等价比对：拆分后「模块 = 门面文件 + 同名目录」的声明集合必须与基线一致，
// 且每个声明归一化后字节相同（只允许加 export / import / private→public）。
// 用法：node scripts/decl-diff.mjs types.ts [mysql-store.ts ...]
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, parseFile } from "./lib/ts-scan.mjs";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(backendRoot, "src");
const baselineDir = join(backendRoot, "..", "docs", "backend-baseline", "decls");
const exceptionsPath = join(backendRoot, "..", "docs", "backend-baseline", "decl-diff-exceptions.json");
const exceptions = existsSync(exceptionsPath) ? JSON.parse(readFileSync(exceptionsPath, "utf8")) : {};

function collectFiles(rel) {
  const facade = join(srcRoot, rel);
  const dir = join(srcRoot, rel.replace(/\.ts$/, ""));
  const files = [];
  if (existsSync(facade) && statSync(facade).isFile()) files.push(facade);
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    const walk = (current) => {
      for (const entry of readdirSync(current)) {
        const full = join(current, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (entry.endsWith(".ts")) files.push(full);
      }
    };
    walk(dir);
  }
  return files;
}

function currentDecls(rel) {
  const decls = [];
  for (const file of collectFiles(rel)) {
    const parsed = parseFile(file);
    for (const statement of parsed.statements) {
      decls.push({ ...statement, file: file.replace(`${srcRoot}/`, "") });
    }
  }
  return decls;
}

let failed = false;
for (const rel of process.argv.slice(2)) {
  const baselinePath = join(baselineDir, `${rel.replace(/\//g, "__")}.json`);
  if (!existsSync(baselinePath)) {
    console.error(`✗ ${rel}: 无基线（先跑 module-inventory snapshot）`);
    failed = true;
    continue;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const current = currentDecls(rel);

  const byHash = new Map();
  for (const decl of current) {
    const key = hash(decl.text);
    if (!byHash.has(key)) byHash.set(key, []);
    byHash.get(key).push(decl);
  }

  const missing = [];
  const changed = [];
  const matched = new Set();
  for (const expected of baseline.decls) {
    const bucket = byHash.get(expected.hash);
    if (bucket && bucket.length) {
      matched.add(bucket[0]);
      bucket.shift();
      continue;
    }
    // 找同名声明，判断是「被改了」还是「丢了」
    const sameName = current.find((decl) => decl.name === expected.name && !matched.has(decl));
    if (sameName) {
      changed.push({ name: expected.name, baselineLine: expected.startLine, nowAt: sameName.file, sizeDelta: sameName.text.length - expected.size });
      matched.add(sameName);
    } else {
      missing.push({ name: expected.name, line: expected.startLine, kind: expected.kind });
    }
  }
  const exception = exceptions[rel] || null;
  const toleratedChanged = exception ? changed.filter((item) => (exception.partitionedFunctions || []).includes(item.name)) : [];
  const toleratedAdded = exception ? current.filter((decl) => !matched.has(decl) && (exception.addedFunctions || []).includes(decl.name)) : [];
  const toleratedRemoved = exception ? missing.filter((item) => (exception.removedDecls || []).includes(item.name)) : [];
  const added = current.filter((decl) => !matched.has(decl) && !toleratedAdded.includes(decl));

  const realChanged = changed.filter((item) => !toleratedChanged.includes(item));
  const realMissing = missing.filter((item) => !toleratedRemoved.includes(item));
  const ok = !realMissing.length && !realChanged.length && !added.length;
  if (!ok) failed = true;
  console.log(`${ok ? "✓" : "✗"} ${rel}: 基线 ${baseline.decls.length} 个声明 / 现状 ${current.length} 个` +
    `${realMissing.length ? ` | 缺失 ${realMissing.length}` : ""}${realChanged.length ? ` | 改动 ${realChanged.length}` : ""}${added.length ? ` | 新增 ${added.length}` : ""}`);
  if (toleratedChanged.length || toleratedAdded.length || toleratedRemoved.length) {
    console.log(`  ℹ 已登记例外（函数体切分）：改动 ${toleratedChanged.map((item) => item.name).join(", ") || "-"} / 新增 ${toleratedAdded.map((decl) => decl.name).join(", ") || "-"} / 移除 ${toleratedRemoved.map((item) => item.name).join(", ") || "-"}`);
  }
  for (const item of realMissing.slice(0, 10)) console.log(`   缺失 ${item.kind} ${item.name} (基线第 ${item.line} 行)`);
  for (const item of changed.slice(0, 10)) console.log(`   改动 ${item.name} (基线第 ${item.baselineLine} 行 → ${item.nowAt}, ${item.sizeDelta > 0 ? "+" : ""}${item.sizeDelta} 字符)`);
  for (const item of added.slice(0, 10)) console.log(`   新增 ${item.kind} ${item.name} @ ${item.file}`);
}
process.exit(failed ? 1 : 0);
