// 基线快照：导出面（全量）+ 声明清单（指定文件）。
// 用法：
//   node scripts/module-inventory.mjs snapshot            # 拍基线到 docs/backend-baseline/
//   node scripts/module-inventory.mjs snapshot --check    # 只校验当前是否与基线一致
import { mkdirSync, readdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hash, identifiersIn, parseFile, exportedNames, importBlock } from "./lib/ts-scan.mjs";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(backendRoot, "src");
const baselineDir = join(backendRoot, "..", "docs", "backend-baseline");

// 本轮要拆的文件（基线清单只对它们做声明级快照）
export const TARGET_FILES = [
  "types.ts",
  "mysql-store.ts",
  "server-core.ts",
  "prospect-execution-kernel.ts",
  "organization-strong-identity-mysql.ts",
  "ai-agent.ts",
  "swagger.ts",
  "self-test.ts",
  "prospect-coverage-memory-mysql.ts",
  "routes/trade-documents.ts",
  "mail-center.ts",
  "routes/mail.ts",
  "prospect-execution-kernel-test.ts",
  "organization-strong-identity-mysql-test.ts",
  "prospect-execution-mysql-test.ts"
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

function snapshot() {
  const files = walk(srcRoot);
  const exportSurface = {};
  const lineCounts = {};
  for (const file of files) {
    const rel = relative(srcRoot, file).replace(/\\/g, "/");
    const parsed = parseFile(file);
    exportSurface[rel] = exportedNames(parsed);
    lineCounts[rel] = parsed.source.split("\n").length;
  }

  mkdirSync(join(baselineDir, "decls"), { recursive: true });
  writeFileSync(join(baselineDir, "export-surface.json"), `${JSON.stringify(exportSurface, null, 1)}\n`);
  writeFileSync(join(baselineDir, "line-counts.json"), `${JSON.stringify(lineCounts, null, 1)}\n`);

  const summary = [];
  for (const rel of TARGET_FILES) {
    const file = join(srcRoot, rel);
    if (!existsSync(file)) continue;
    const parsed = parseFile(file);
    const decls = parsed.statements.map((statement) => ({
      kind: statement.kind,
      name: statement.name,
      exported: statement.exported,
      startLine: statement.startLine,
      endLine: statement.endLine,
      hash: hash(statement.text),
      size: statement.text.length
    }));
    const payload = {
      file: rel,
      totalLines: parsed.source.split("\n").length,
      imports: importBlock(parsed),
      decls
    };
    writeFileSync(join(baselineDir, "decls", `${rel.replace(/\//g, "__")}.json`), `${JSON.stringify(payload, null, 1)}\n`);
    summary.push({ file: rel, decls: decls.length, lines: payload.totalLines });
  }

  writeFileSync(join(baselineDir, "README.md"), [
    "# 后端重构基线快照",
    "",
    "由 `backend/scripts/module-inventory.mjs snapshot` 生成，勿手改。",
    "",
    "| 文件 | 行数 | 顶层声明 |",
    "|---|---|---|",
    ...summary.map((item) => `| \`${item.file}\` | ${item.lines} | ${item.decls} |`),
    "",
    "`export-surface.json` 覆盖 `backend/src` 全部文件（用于拆分后导出面比对）。",
    ""
  ].join("\n"));

  console.log(JSON.stringify({ ok: true, files: files.length, snapshotted: summary.length }, null, 2));
}

snapshot();
