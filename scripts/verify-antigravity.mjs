#!/usr/bin/env node
/**
 * 验收「GoodJob 代码 → Magpie 本机网关 → Antigravity」这条链路。
 *
 *   node scripts/verify-antigravity.mjs            # 走 GoodJob 后端的连通性测试
 *   node scripts/verify-antigravity.mjs --raw      # 额外直连 Magpie，打印原始回复
 *
 * 退出码 0 = 配置模型（或为其接管的模型）真实回话；1 = 失败。
 * 结果同时写到 ~/.goodjob-crm/logs/antigravity-verify.json，方便事后对比。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import jwt from "../node_modules/jsonwebtoken/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE = process.env.GOODJOB_API || "http://127.0.0.1:4188";
const withRaw = process.argv.includes("--raw");
const strict = process.argv.includes("--strict");

function readSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  for (const file of [".env.personal.local", ".env.development.local"]) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    const match = fs.readFileSync(full, "utf8").match(/^JWT_SECRET=(.*)$/m);
    if (match) return match[1].trim();
  }
  throw new Error("找不到 JWT_SECRET（.env.personal.local）");
}

const token = jwt.sign({ ver: 1, mfa: false }, readSecret(), {
  subject: process.env.GOODJOB_USER || "u_admin",
  issuer: "goodjob-crm",
  audience: "goodjob-crm-web",
  expiresIn: "20m",
  algorithm: "HS256"
});
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const call = async (method, url, body) => {
  const response = await fetch(`${BASE}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  try {
    return { status: response.status, json: JSON.parse(text) };
  } catch {
    return { status: response.status, json: null, text: text.slice(0, 400) };
  }
};

const result = { at: new Date().toISOString(), base: BASE, steps: [] };

// 1) 本机网关是否在线、绑定了哪个模型
const gateway = await call("GET", "/api/tools/local-ai-gateway");
const bound = gateway.json?.boundConfig || null;
result.steps.push({
  step: "local-gateway",
  status: gateway.status,
  reachable: Boolean(gateway.json?.reachable),
  baseUrl: gateway.json?.baseUrl,
  modelsCount: gateway.json?.modelsCount,
  boundModel: bound?.model || null,
  lastCall: gateway.json?.lastCall || null
});
console.log(`网关 ${gateway.json?.baseUrl} → ${gateway.json?.reachable ? "已连接" : "未连接"}，${gateway.json?.modelsCount || 0} 个模型`);
console.log(`绑定模型：${bound?.model || "（未绑定本机网关）"}`);
if (gateway.json?.lastCall) {
  const last = gateway.json.lastCall;
  console.log(`最近一次实际调用：${last.servedModel || "?"}${last.fallbackUsed ? `（${last.requestedModel} 被接管）` : ""} @ ${last.at}`);
}

// 2) 让 GoodJob 自己的代码真的发一次请求
let testOk = false;
if (bound?.id) {
  const startedAt = Date.now();
  const test = await call("POST", "/api/tools/ai-config/test", { id: bound.id });
  testOk = Boolean(test.json?.ok);
  result.steps.push({ step: "connectivity-test", status: test.status, ok: testOk, ms: Date.now() - startedAt, message: test.json?.message || test.text });
  console.log(`\n连通性测试：${testOk ? "通过" : "失败"}（${Date.now() - startedAt}ms）`);
  console.log(`  ${test.json?.message || test.text || ""}`);
} else {
  console.log("\n跳过连通性测试：没有绑定本机网关的 AI 配置");
}

// 3) 可选：直连 Magpie，看原始回复（排查「HTTP 200 但内容是报错」最直观）
if (withRaw) {
  const baseUrl = (gateway.json?.baseUrl || "http://127.0.0.1:3425/v1").replace(/\/+$/, "");
  const model = bound?.model || "agy-cli/gemini-4-hydrogen";
  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "只回复：ok" }] })
  });
  const payload = await response.json().catch(() => null);
  const content = payload?.choices?.[0]?.message?.content ?? "";
  result.steps.push({ step: "raw-completion", model, status: response.status, ms: Date.now() - startedAt, content: String(content).slice(0, 300) });
  result.hydrogenOk = /^\s*ok\s*$/i.test(String(content));
  console.log(`\n直连 ${model}：HTTP ${response.status}（${Date.now() - startedAt}ms）`);
  console.log(`  原始回复：${JSON.stringify(String(content).slice(0, 200))}`);
  console.log(`  配置模型直连：${result.hydrogenOk ? "可用" : "被上游拒绝"}`);
}

result.ok = testOk && (withRaw && strict ? Boolean(result.hydrogenOk) : true);
result.strict = strict;
const logDir = path.join(os.homedir(), ".goodjob-crm", "logs");
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, "antigravity-verify.json");
fs.writeFileSync(logFile, `${JSON.stringify(result, null, 2)}\n`);
console.log(`\n结果已写入 ${logFile}`);
console.log(result.ok ? "结论：代码已能连上 Antigravity 通道" : "结论：通道未通过，见上面步骤");process.exit(result.ok ? 0 : 1);
