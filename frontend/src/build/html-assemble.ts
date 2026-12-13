import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * index.html 的 `<!-- @include src/views/xx.html -->` 拼接器。
 *
 * 为什么是构建期拼接而不是运行时注入：
 * 这里的页面骨架（登录、侧栏、79 个视图、弹窗）是静态 HTML，若改成 JS 里 innerHTML 注入，
 * 首屏会出现「脚本跑完才有内容」的空窗，prototype-api.ts 里那批 DOMContentLoaded 时查元素的
 * 代码也会跟着变时序。构建期替换的产物与手写单文件**完全等价**，运行时零差异。
 *
 * 同一份实现被两处复用：vite.config.ts（dev + build）与 src/self-test.ts（源码级断言），
 * 避免测试读到的 HTML 与实际产物不一致。
 */
const INCLUDE_RE = /<!--\s*@include\s+(.+?)\s*-->/g;
/**
 * 展开用的正则：把 include 标记**连同它独占的那一行**（前导缩进 + 行尾换行）一起吃掉。
 * 不这么做的话，每个标记都会在拼接缝多留一个换行 —— 片段越多缝越多，
 * 页面里就凭空多出一串空行（21 个片段 21 个空行，拆到 39 个就变 39 个）。
 * 片段自身以换行结尾，所以「吃掉行尾换行」后拼出来的字节与手写单文件完全一致。
 */
const INCLUDE_LINE_RE = /[ \t]*<!--\s*@include\s+(.+?)\s*-->[ \t]*\r?\n?/g;

/** 页面骨架所在的目录（dev server 监听它们，改片段即整页刷新）。 */
const FRAGMENT_DIRS = ["shell", "views", "modals", "dialogs", "bootstrap"];

/** 递归展开 include；rootDir 是 index.html 所在目录，include 路径相对它解析。 */
export function assembleHtml(html: string, rootDir: string, depth = 0): string {
  if (depth > 8) throw new Error("@include 嵌套超过 8 层，可能有循环引用");
  return html.replace(INCLUDE_LINE_RE, (_match, relPath: string) => {
    const file = resolve(rootDir, relPath.trim());
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      throw new Error(`@include 找不到文件：${relPath}（解析为 ${file}）`);
    }
    return assembleHtml(content, rootDir, depth + 1);
  });
}

/** 读入并拼接完整的 index.html（self-test 用这个，保证与构建产物同源）。 */
export function readIndexHtml(indexHtmlPath: string): string {
  return assembleHtml(readFileSync(indexHtmlPath, "utf8"), dirname(indexHtmlPath));
}

/** 列出某个 index.html 引用到的所有片段（相对 index.html 的路径）。 */
export function listIncludes(indexHtmlPath: string): string[] {
  const html = readFileSync(indexHtmlPath, "utf8");
  return [...html.matchAll(INCLUDE_RE)].map((m) => m[1].trim());
}

/**
 * Vite 插件：在 dev 与 build 的 transformIndexHtml 阶段展开 include，
 * 并让 dev server 监听 src/{shell,views,modals,dialogs,bootstrap}，改片段即整页刷新。
 */
export function htmlIncludes(): Plugin {
  let root = process.cwd();
  return {
    name: "goodjob-html-includes",
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return assembleHtml(html, root);
      }
    },
    configureServer(server) {
      const dirs = FRAGMENT_DIRS.map((name) => join(root, "src", name)).filter((dir) => {
        try {
          return statSync(dir).isDirectory();
        } catch {
          return false;
        }
      });
      if (!dirs.length) return;
      server.watcher.add(dirs);
      const reload = (file: string) => {
        if (dirs.some((dir) => file.startsWith(dir + "/"))) server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("change", reload);
      server.watcher.on("add", reload);
    }
  };
}
