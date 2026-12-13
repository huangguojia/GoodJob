#!/usr/bin/env node
// 把 ~/.workbuddy/skills/kevinsale 的风格资产同步进后端源码（生成 kevinsale-data.ts）。
//
// 为什么不用运行时读 JSON：
//   1) 后端跑的是 dist/，tsc 不会把 .json / .md 复制过去；
//   2) 公开仓库（GoodJob_github）要能独立构建，不能依赖某台机器上的 ~/.workbuddy。
// 所以把数据编译成 .ts 常量，改完 skill 后重跑本脚本即可。
//
// 用法：node scripts/sync-kevinsale.mjs [skillDir]

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const skillDir = process.argv[2] || path.join(process.env.HOME || "", ".workbuddy/skills/kevinsale");
const target = path.resolve(HERE, "../src/kevinsale-data.ts");

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(skillDir, "data", name), "utf8"));
const card = fs.readFileSync(path.join(skillDir, "data/style-card.md"), "utf8").trim();
const techniques = readJson("techniques.json");
const phrases = readJson("phrases.json");

const stamp = new Date().toISOString().slice(0, 10);

const body = `// AUTO-GENERATED 由 backend/scripts/sync-kevinsale.mjs 生成，勿手改。
// 来源：~/.workbuddy/skills/kevinsale（${stamp} 同步，v${techniques.version}）
// 改风格先改 skill，再跑脚本重新生成。

export const KEVINSALE_VERSION = ${JSON.stringify(techniques.version)};

export const KEVINSALE_CORPUS = ${JSON.stringify(techniques.corpus)} as const;

export const KEVINSALE_STYLE_CARD = ${JSON.stringify(card)};

export interface KevinsaleTechnique {
  id: string;
  name: string;
  when: string;
  do: string[];
  quotes: string[];
  avoid: string[];
  why: string;
}

export const KEVINSALE_TECHNIQUES: KevinsaleTechnique[] = ${JSON.stringify(techniques.techniques, null, 2)};

export const KEVINSALE_ANTI_PATTERNS: string[] = ${JSON.stringify(techniques.anti_patterns, null, 2)};

export const KEVINSALE_PHRASES: Record<string, { label: string; quotes: string[] }> = ${JSON.stringify(phrases.buckets, null, 2)};
`;

fs.writeFileSync(target, body);
console.log(`written ${path.relative(process.cwd(), target)}  (${(body.length / 1024).toFixed(1)} KB)`);
console.log(`techniques: ${techniques.techniques.length}  phrases: ${Object.keys(phrases.buckets).length}  card: ${card.length} chars`);
