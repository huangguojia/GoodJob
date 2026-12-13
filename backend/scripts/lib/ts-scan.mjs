// 顶层声明扫描：用 TypeScript 编译器 API 取精确 offset，避免手写括号匹配出错。
// 用途：拆分前拍基线（module-inventory）、拆分后逐声明比对（decl-diff）。
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadTs() {
  const candidates = [
    resolve(here, "../../../node_modules/typescript"),
    resolve(here, "../../node_modules/typescript"),
    "typescript"
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try next
    }
  }
  throw new Error("typescript not found");
}

export const ts = loadTs();

export function parseFile(path) {
  const source = readFileSync(path, "utf8");
  return parseSource(source, path);
}

export function parseSource(source, path = "module.ts") {
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  return { sf, source, statements: collect(sf, source) };
}

function hasModifier(node, kind) {
  return Boolean(node.modifiers?.some((modifier) => modifier.kind === kind));
}

const KIND_BY_TEST = [
  ["isFunctionDeclaration", "function"],
  ["isClassDeclaration", "class"],
  ["isInterfaceDeclaration", "interface"],
  ["isTypeAliasDeclaration", "type"],
  ["isEnumDeclaration", "enum"],
  ["isVariableStatement", "var"]
];

function kindOf(node) {
  for (const [test, kind] of KIND_BY_TEST) {
    if (ts[test](node)) return kind;
  }
  if (ts.isExpressionStatement(node)) return "expr";
  if (ts.isImportDeclaration(node)) return "import";
  return "other";
}

function collect(sf, source) {
  const statements = [];
  for (const node of sf.statements) {
    const kind = kindOf(node);
    if (kind === "import") continue;
    // 门面里的 export { … } from 属于管道，不是声明
    if (ts.isExportDeclaration(node) || ts.isExportAssignment(node)) continue;
    if (ts.isEmptyStatement(node)) continue;
    const start = node.getStart(sf);
    const end = node.end;
    let name = null;
    if (ts.isVariableStatement(node)) {
      name = node.declarationList.declarations
        .map((declaration) => (ts.isIdentifier(declaration.name) ? declaration.name.text : null))
        .filter(Boolean)
        .join(",");
    } else if (node.name && ts.isIdentifier(node.name)) {
      name = node.name.text;
    }
    statements.push({
      kind,
      name: name || `__anon_${start}`,
      exported: hasModifier(node, ts.SyntaxKind.ExportKeyword),
      default: hasModifier(node, ts.SyntaxKind.DefaultKeyword),
      start,
      end,
      startLine: sf.getLineAndCharacterOfPosition(start).line + 1,
      endLine: sf.getLineAndCharacterOfPosition(end).line + 1,
      text: source.slice(start, end)
    });
  }
  return statements;
}

/** 模块级 import 语句原文（含前置注释行不算） */
export function importBlock({ sf, source }) {
  const imports = sf.statements.filter((node) => ts.isImportDeclaration(node));
  if (!imports.length) return "";
  const first = imports[0].getStart(sf);
  const last = imports[imports.length - 1].end;
  return source.slice(first, last);
}

/** 导出的符号名（含 export { a, b } 与 export * 的标记） */
export function exportedNames({ sf, source }) {
  const names = new Set();
  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node)) continue;
    if (hasModifier(node, ts.SyntaxKind.ExportKeyword) || hasModifier(node, ts.SyntaxKind.DefaultKeyword)) {
      if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
        }
      } else if (node.name && ts.isIdentifier(node.name)) {
        names.add(node.name.text);
      } else if (ts.isExportAssignment(node)) {
        names.add("default");
      }
    }
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) names.add(element.name.text);
    }
    if (ts.isExportDeclaration(node) && !node.exportClause) {
      names.add(`*:${node.moduleSpecifier?.text || ""}`);
    }
  }
  return [...names].sort();
}

/** 归一化：去掉 export/declare 关键字、private → public，用于「字节等价」判定 */
export function normalize(text) {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/^export\s+(?=(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|var|enum)\b)/, "")
    .replace(/^declare\s+/gm, "")
    .replace(/\bprivate\s+(readonly\s+)?/g, "public $1")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

export function hash(text) {
  const normalized = normalize(text);
  let h = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(16)}:${normalized.length}`;
}

/** 收集一段代码里出现的标识符（用于自动生成跨文件 import） */
export function identifiersIn(source, path = "chunk.ts") {
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const found = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node)) found.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 类成员（方法/字段）清单，用于 kernel 拆分 */
export function classMembers(filePath, className) {
  const { sf } = parseFile(filePath);
  const target = sf.statements.find(
    (node) => ts.isClassDeclaration(node) && node.name?.text === className
  );
  if (!target) throw new Error(`class ${className} not found in ${filePath}`);
  return target.members.map((member) => ({
    name: member.name && ts.isIdentifier(member.name) ? member.name.text : "__computed",
    kind: ts.isMethodDeclaration(member)
      ? "method"
      : ts.isPropertyDeclaration(member)
        ? "property"
        : ts.isConstructorDeclaration(member)
          ? "constructor"
          : "other",
    isPrivate: hasModifier(member, ts.SyntaxKind.PrivateKeyword),
    isReadonly: hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
    isAsync: hasModifier(member, ts.SyntaxKind.AsyncKeyword),
    start: member.getStart(sf),
    end: member.end,
    startLine: sf.getLineAndCharacterOfPosition(member.getStart(sf)).line + 1,
    text: sf.text.slice(member.getStart(sf), member.end)
  }));
}
