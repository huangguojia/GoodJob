import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 结构守卫：单文件行数、门面纯净度、拆分进度自清。
// 本轮后端重构的硬指标是 backend/src/**/*.ts 全部 ≤ 2000 行（目标 1600），
// 未拆完的文件登记在 ALLOWLIST 里；拆完后必须从 ALLOWLIST 删除，否则视为陈旧条目失败。
const LIMIT = 2000;
// 本期 15 个超限文件已拆分完；2026-12 新增「自动回复 Bot」时，三个历史大文件又超过了 2000 行
// （engine.ts 加了停机调用、whatsapp-gg.ts 加了入站触发），先如实登记，拆分排进后续重构。
// `npm run test:structure:strict` 仍会因本表非空而失败——那是重构完成度开关，不是回归。
const ALLOWLIST = new Map<string, number>([
  // 2026-12-13：WhatsApp 全量同步 / 未读 / 常驻唤醒与 Bot 健康检查又加了逻辑，按当前行数重新登记，拆分仍排在后续重构。
  ["routes/whatsapp-gg.ts", 3151],
  ["whatsapp-service.ts", 2942]
]);

const srcRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));

/** 与 `wc -l` 同口径：末尾换行不算一行 */
function countLines(source: string) {
  return source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

const files = walk(srcRoot);
const overLimit: { file: string; lines: number }[] = [];
const staleAllowlist: string[] = [];
const facadeViolations: string[] = [];

function stripComments(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

for (const file of files) {
  const rel = relative(srcRoot, file).replace(/\\/g, "/");
  const source = readFileSync(file, "utf8");
  const lines = countLines(source);
  if (lines > LIMIT) overLimit.push({ file: rel, lines });
  const allowed = ALLOWLIST.get(rel);
  if (allowed !== undefined && (lines <= LIMIT || lines > allowed)) staleAllowlist.push(`${rel} 当前 ${lines} 行 / 允许 ${allowed} 行`);

  // 门面：存在同名目录时，x.ts 只允许 import / export / 注释
  const dir = join(file.slice(0, -3));
  let isFacade = false;
  try {
    isFacade = statSync(dir).isDirectory();
  } catch {
    isFacade = false;
  }
  if (isFacade) {
    // 把「以 import/export 开头、以分号结束」的语句整段剥掉；剩下的任何内容都是违约
    const leftover = stripComments(source).replace(/^[ \t]*(?:import|export)\b[\s\S]*?;[ \t]*$/gm, "").trim();
    if (leftover.length) {
      facadeViolations.push(`${rel}: ${leftover.split("\n").slice(0, 3).join(" | ")}`);
    }
  }
}

assert.deepEqual(
  overLimit.filter((item) => !ALLOWLIST.has(item.file)).map((item) => `${item.file}(${item.lines})`),
  [],
  `存在超出 ${LIMIT} 行且未登记的文件`
);
assert.deepEqual(staleAllowlist, [], "ALLOWLIST 有陈旧条目：文件已拆完（或行数变大），请更新/删除");
assert.deepEqual(facadeViolations, [], "门面文件只允许 import/export/注释");

if (process.argv.includes("--strict")) {
  assert.deepEqual([...ALLOWLIST.keys()], [], "重构未完成：ALLOWLIST 仍非空");
}

console.log(
  JSON.stringify(
    {
      ok: true,
      checked: "backend-structure",
      files: files.length,
      overLimit: overLimit.length,
      allowlisted: ALLOWLIST.size,
      maxLines: Math.max(...files.map((file) => countLines(readFileSync(file, "utf8"))))
    },
    null,
    2
  )
);
