// 通用「顶层声明切分器」：把一个大模块的顶层声明按分组搬到同名目录，
// 原文件留成门面（只做 re-export）。用于 types.ts / mail-center.ts 这类纯声明文件。
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname, relative, basename } from "node:path";
import { ts, parseSource, identifiersIn } from "./ts-scan.mjs";

/**
 * @param {object} options
 * @param {string} options.srcPath        源文件绝对路径
 * @param {string} options.outDir         目录（如 src/types）
 * @param {string} options.facadePath     门面绝对路径（= srcPath）
 * @param {(decl)=>string} options.assign 返回目标文件相对名（如 "agent.ts"）
 * @param {Record<string,string>} options.headers  每个目标文件头部注释
 */
export function splitModule({ srcPath, outDir, facadePath, assign, headers = {} }) {
  const source = readFileSync(srcPath, "utf8");
  const parsed = parseSource(source, srcPath);
  const { sf } = parsed;

  const decls = parsed.statements.map((statement) => ({ ...statement, target: assign(statement) }));
  const unassigned = decls.filter((decl) => !decl.target);
  if (unassigned.length) throw new Error(`未分配目标：${unassigned.map((decl) => decl.name).join(", ")}`);

  const directExports = [];
  for (const node of sf.statements) {
    if (!ts.isExportDeclaration(node) || !node.exportClause || !ts.isNamedExports(node.exportClause)) continue;
    if (node.moduleSpecifier) continue; // 带模块说明符的 re-export 原样保留在下面处理
    for (const element of node.exportClause.elements) directExports.push((element.propertyName || element.name).text);
  }
  const passthroughReexports = [];
  for (const node of sf.statements) {
    if (!ts.isExportDeclaration(node) || node.moduleSpecifier) continue;
  }

  const externalImports = [];
  for (const node of sf.statements) {
    if (!ts.isImportDeclaration(node)) continue;
    const specifier = node.moduleSpecifier.text;
    const names = [];
    const clause = node.importClause;
    if (clause) {
      if (clause.name) names.push(clause.name.text);
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) names.push((element.name || element.propertyName).text);
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        names.push(bindings.name.text);
      }
    }
    externalImports.push({ specifier, text: source.slice(node.getStart(sf), node.end), names, sideEffect: names.length === 0 });
  }

  const ownerOf = new Map();
  const namesOf = (decl) => decl.name.split(",").map((name) => name.trim()).filter(Boolean);
  for (const decl of decls) for (const name of namesOf(decl)) ownerOf.set(name, decl.target);

  const targets = [...new Set(decls.map((decl) => decl.target))];
  mkdirSync(outDir, { recursive: true });
  const exportedByTarget = new Map();
  const exportedKindByTarget = new Map();
  const lineCounts = new Map();

  // 第一遍：先算清每个文件被兄弟文件需要哪些符号（跨文件导出决策要全局视角）
  const usedByTarget = new Map();
  const needsByTarget = new Map();
  const neededSymbols = new Set();
  for (const target of targets) {
    const group = decls.filter((decl) => decl.target === target);
    const used = identifiersIn(group.map((decl) => decl.text).join("\n\n"), "chunk.ts");
    usedByTarget.set(target, used);
    const needs = new Map();
    for (const name of used) {
      const owner = ownerOf.get(name);
      if (!owner || owner === target) continue;
      if (!needs.has(owner)) needs.set(owner, new Set());
      needs.get(owner).add(name);
      neededSymbols.add(name);
    }
    needsByTarget.set(target, needs);
  }

  for (const target of targets) {
    const group = decls.filter((decl) => decl.target === target);
    const used = usedByTarget.get(target);
    const siblingNeeds = needsByTarget.get(target);

    const exportedNames = [];
    const exportedKinds = new Map();
    const bodyParts = group.map((decl) => {
      const names = namesOf(decl);
      const mustExport = decl.exported || names.some((name) => neededSymbols.has(name));
      // 门面只 re-export 「原本就公开」的符号；为跨文件使用而新加的 export 不外溢
      if (decl.exported) {
        exportedNames.push(...names);
        for (const name of names) exportedKinds.set(name, decl.kind === "interface" || decl.kind === "type" ? "type" : "value");
      }
      return mustExport && !/^export\b/.test(decl.text) ? `export ${decl.text}` : decl.text;
    });

    const importLines = [];
    for (const [owner, names] of [...siblingNeeds.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const sameDir = dirname(target) === dirname(owner);
      const spec = sameDir ? `./${basename(owner)}` : `./${relative(dirname(target), owner)}`;
      importLines.push(`import { ${[...names].sort().join(", ")} } from "${spec.replace(/\.ts$/, ".js")}";`);
    }
    const depth = target.split("/").length - 1;
    for (const external of externalImports) {
      const needed = external.sideEffect ? target === targets[0] : external.names.some((name) => used.has(name));
      if (!needed) continue;
      if (external.specifier.startsWith(".")) {
        const prefix = "../".repeat(depth + 1);
        const rebased = `${prefix}${external.specifier.replace(/^\.\//, "")}`;
        importLines.push(external.text.replace(`"${external.specifier}"`, `"${rebased}"`));
      } else {
        importLines.push(external.text);
      }
    }

    const header = headers[target] ? `// ${headers[target]}\n` : "";
    const content = `${header}${importLines.length ? `${importLines.join("\n")}\n\n` : ""}${bodyParts.join("\n\n")}\n`;
    mkdirSync(dirname(join(outDir, target)), { recursive: true });
    writeFileSync(join(outDir, target), content);
    exportedByTarget.set(target, exportedNames);
    exportedKindByTarget.set(target, exportedKinds);
    lineCounts.set(target, content.split("\n").length - 1);
  }

  const facadeLines = [
    "// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md",
    "// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。"
  ];
  for (const target of targets) {
    const names = [...new Set(exportedByTarget.get(target) || [])].sort();
    if (!names.length) continue;
    const kinds = exportedKindByTarget.get(target) || new Map();
    const typeNames = names.filter((name) => kinds.get(name) === "type");
    const valueNames = names.filter((name) => kinds.get(name) !== "type");
    // 门面在 src/ 下，实现在 src/<dir>/ 里，必须走带目录的相对路径
    const spec = `./${relative(dirname(facadePath), join(outDir, target)).split("\\").join("/").replace(/\.ts$/, ".js")}`;
    for (const [keyword, list] of [["export type {", typeNames], ["export {", valueNames]]) {
      if (!list.length) continue;
      const chunks = [];
      let current = keyword;
      for (const name of list) {
        const candidate = `${current} ${name},`;
        if (candidate.length > 100) {
          chunks.push(current);
          current = `  ${name},`;
        } else {
          current = candidate;
        }
      }
      chunks.push(`${current.replace(/,$/, "")} } from "${spec}";`);
      facadeLines.push(...chunks);
    }
  }
  // export { x }; —— x 来自某个 import，facade 直接从那处转出，保持导出面不变
  for (const name of directExports) {
    if (ownerOf.has(name)) continue; // 本地声明，已在上面按归属导出
    const external = externalImports.find((item) => item.names.includes(name));
    if (!external) throw new Error(`透传导出 ${name} 找不到来源模块`);
    facadeLines.push(`export { ${name} } from "${external.specifier}";`);
  }
  writeFileSync(facadePath, `${facadeLines.join("\n")}\n`);

  return {
    targets: targets.map((target) => ({
      target,
      decls: decls.filter((decl) => decl.target === target).length,
      lines: lineCounts.get(target)
    })),
    facadeLines: facadeLines.length
  };
}
