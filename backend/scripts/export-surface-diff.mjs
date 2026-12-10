// 导出面对比：每个原有模块的导出名集合必须与基线完全相同（新增内部文件不参与比较）。
// 用法：node scripts/export-surface-diff.mjs
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportedNames, parseFile } from "./lib/ts-scan.mjs";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(backendRoot, "src");
const baselinePath = join(backendRoot, "..", "docs", "backend-baseline", "export-surface.json");
if (!existsSync(baselinePath)) throw new Error("缺少基线：先跑 node scripts/module-inventory.mjs snapshot");
const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const ignorePath = join(backendRoot, "..", "docs", "backend-baseline", "export-surface-ignores.json");
const ignored = existsSync(ignorePath) ? JSON.parse(readFileSync(ignorePath, "utf8")) : {};

const current = {};
const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (entry.endsWith(".ts")) {
      const rel = relative(srcRoot, full).replace(/\\/g, "/");
      current[rel] = exportedNames(parseFile(full));
    }
  }
};
walk(srcRoot);

let failed = false;
let replaced = 0;
for (const [rel, expected] of Object.entries(baseline)) {
  if (ignored[rel]) continue;
  const actual = current[rel];
  if (!actual) {
    console.error(`✗ ${rel}: 模块文件不存在（门面必须保留）`);
    failed = true;
    continue;
  }
  const missing = expected.filter((name) => !actual.includes(name));
  const added = actual.filter((name) => !expected.includes(name));
  if (missing.length || added.length) {
    failed = true;
    console.error(`✗ ${rel}: 缺失 [${missing.join(", ")}] 新增 [${added.join(", ")}]`);
  } else {
    replaced += 1;
  }
}

const newFiles = Object.keys(current).filter((rel) => !(rel in baseline));
console.log(JSON.stringify({ ok: !failed, checked: "export-surface", compared: replaced, newFiles: newFiles.length }, null, 2));
process.exit(failed ? 1 : 0);
