import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  antigravityProcessEnvironment,
  buildAntigravityArgs,
  executeAntigravityTask,
  parseAntigravityCliProfile,
  parseAntigravityEvent
} from "./antigravity-adapter.js";
import type { ClaimedTask } from "./types.js";

// Google Antigravity CLI（`agy`）适配器自测（2026-12-01 实测口径，agy 1.5.20）。
// 覆盖三类东西：纯解析（提示词标记 / 事件）、参数组装（只读与可写只差一个开关）、端到端（假 agy 脚本）。

const results: Record<string, boolean> = {};

// ---- 1. 提示词首行的档位标记：只取 model / effort，非法值丢弃，标记必须从正文剥掉
{
  const marked = parseAntigravityCliProfile('[[gj-cli-options {"model":"gemini-4-neon-high","effort":"xhigh"}]]\n正文开始');
  assert.equal(marked.prompt, "正文开始", "标记行必须从正文剥掉");
  assert.equal(marked.profile.model, "gemini-4-neon-high");
  assert.equal(marked.profile.effort, "xhigh");

  const plain = parseAntigravityCliProfile("没有标记的正文");
  assert.equal(plain.prompt, "没有标记的正文");
  assert.equal(plain.profile.model, "", "无标记时不得凭空造模型");

  // 非法模型名（含空格/分号 —— 会被当 argv 注入面）必须丢弃
  const injected = parseAntigravityCliProfile('[[gj-cli-options {"model":"bad model; rm -rf /","effort":"max"}]]\n正文');
  assert.equal(injected.profile.model, "", "非法模型名必须丢弃");
  assert.equal(injected.profile.effort, "max", "合法档位仍然生效");

  // agy 只认 low/medium/high/xhigh/max，没有 WorkBuddy 的 minimal
  const minimal = parseAntigravityCliProfile('[[gj-cli-options {"model":"gemini-4-neon-low","effort":"minimal"}]]\n正文');
  assert.equal(minimal.profile.effort, "", "minimal 不是 agy 的合法档位，必须丢弃");

  // 标记损坏不能让任务失败
  const broken = parseAntigravityCliProfile("[[gj-cli-options {broken json]]\n正文");
  assert.equal(broken.prompt.includes("正文"), true, "标记损坏时正文照常保留");
  results.profileParsing = true;
}

// ---- 2. 参数组装：只读与可写只差 --dangerously-skip-permissions（这是唯一的安全开关）
{
  const readOnly = buildAntigravityArgs({ profile: { model: "", effort: "" }, executionMode: "read_only", prompt: "做点调研" });
  assert.deepEqual(readOnly, ["-p", "做点调研", "--output-format", "stream-json"], "只读任务绝不能带 skip-permissions");
  assert.equal(readOnly.includes("--dangerously-skip-permissions"), false);
  assert.equal(readOnly.includes("--mode"), false, "不要用 plan 模式做只读（会拖慢 5 倍且污染结论）");

  const write = buildAntigravityArgs({
    profile: { model: "gemini-4-neon-high", effort: "high" },
    executionMode: "workspace_write",
    prompt: "改文件"
  });
  assert.equal(write.includes("--dangerously-skip-permissions"), true, "可写任务才放开权限");
  assert.equal(write[write.indexOf("--model") + 1], "gemini-4-neon-high");
  assert.equal(write[write.indexOf("--effort") + 1], "high");
  results.argBuilding = true;
}

// ---- 3. 事件解析：init / step_update(文本增量 / 工具) / result
{
  const init = parseAntigravityEvent(JSON.stringify({
    event: "init", conversation_id: "c1", init: { cwd: "/tmp", tools: [], permission_mode: "request-review" }
  }));
  assert.equal(init.sessionId, "c1");
  assert.match(init.event?.message || "", /会话已建立/u);

  const delta = parseAntigravityEvent(JSON.stringify({
    event: "step_update",
    step_update: { conversation_id: "c1", step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "在十进制中" }
  }));
  assert.equal(delta.delta, "在十进制中", "流式增量必须被接住");

  const toolCall = parseAntigravityEvent(JSON.stringify({
    event: "step_update",
    step_update: {
      conversation_id: "c1", step_index: 2, state: "ACTIVE", step_type: "tool",
      tool_name: "read_file", tool_info: { name: "read_file", parameters: { Path: "/tmp/a.json" } }
    }
  }));
  assert.equal(toolCall.event?.eventType, "progress");
  assert.match(toolCall.event?.message || "", /读取文件/u);
  assert.match(toolCall.event?.message || "", /a\.json/u, "工具参数要带出来，不然进度条没有信息量");

  const webSearch = parseAntigravityEvent(JSON.stringify({
    event: "step_update",
    step_update: { conversation_id: "c1", step_index: 3, state: "ACTIVE", step_type: "tool", tool_name: "search_web", tool_info: { parameters: { query: "客户官网" } } }
  }));
  assert.match(webSearch.event?.message || "", /联网检索/u);
  assert.equal(webSearch.event?.payload?.isWeb, true, "联网检索要能区分出来");

  const final = parseAntigravityEvent(JSON.stringify({
    event: "result",
    result: {
      conversation_id: "c1", status: "SUCCESS", response: "答案是 2。", num_turns: 1,
      usage: { input_tokens: 9985, output_tokens: 70, thinking_tokens: 53, total_tokens: 10065 }
    }
  }));
  assert.equal(final.final, true);
  assert.equal(final.text, "答案是 2。");
  assert.equal(final.failed, undefined, "SUCCESS 不得被当成失败");

  // 只读任务被拒：结果 SUCCESS 但 denied_actions 非空 —— 这是最容易误判成成功的情况
  const denied = parseAntigravityEvent(JSON.stringify({
    event: "result",
    result: { conversation_id: "c1", status: "SUCCESS", response: "", denied_actions: [{ action: "write_file", display_name: "Edit" }] }
  }));
  assert.deepEqual(denied.denied, ["write_file"]);
  assert.equal(denied.event?.eventType, "warning");

  const errored = parseAntigravityEvent(JSON.stringify({
    event: "result",
    result: { conversation_id: "c1", status: "ERROR", response: "", error: "authentication failed or timed out" }
  }));
  assert.match(errored.failed || "", /authentication/u);

  // 非 JSON 行（横幅 / 警告）不能丢
  const raw = parseAntigravityEvent("jetski: no output produced — a tool required write_file");
  assert.equal(raw.event?.eventType, "output");
  assert.match(raw.event?.message || "", /write_file/u);
  results.eventParsing = true;
}

// ---- 4. 环境：PATH 必须补官方的 ~/.local/bin（launchd 启动时 PATH 太瘦）
{
  const env = antigravityProcessEnvironment();
  assert.equal(String(env.PATH).split(":").includes(path.join(process.env.HOME || "", ".local", "bin")), true);
  assert.equal(env.NO_COLOR, "1", "NDJSON 不能被 ANSI 污染");
  results.environment = true;
}

// ---- 5. 端到端：假 agy 脚本走通成功路径 + 只读被拒路径
const workspace = mkdtempSync(path.join(tmpdir(), "gj-agy-ws-"));
const binDir = mkdtempSync(path.join(tmpdir(), "gj-agy-bin-"));

function writeFakeAgy(name: string, body: string) {
  const file = path.join(binDir, name);
  writeFileSync(file, `#!/bin/bash\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

const makeTask = (overrides: Partial<ClaimedTask> = {}): ClaimedTask => ({
  id: "lrt_test",
  runnerId: "lrr_test",
  adapter: "antigravity",
  prompt: "做点事情",
  workspace,
  executionMode: "read_only",
  timeoutSeconds: 30,
  status: "running",
  ...overrides
});

{
  const okBinary = writeFakeAgy("agy-ok", [
    `echo '{"event":"init","conversation_id":"conv-1","init":{"cwd":"${workspace}","tools":[],"permission_mode":"request-review"}}'`,
    `echo '{"event":"step_update","step_update":{"conversation_id":"conv-1","step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"你好"}}'`,
    `echo '{"event":"step_update","step_update":{"conversation_id":"conv-1","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"。"}}'`,
    `echo '{"event":"result","result":{"conversation_id":"conv-1","status":"SUCCESS","response":"你好。","usage":{"input_tokens":10,"output_tokens":5}}}'`,
    "exit 0"
  ].join("\n"));
  const events: string[] = [];
  const result = await executeAntigravityTask(makeTask(), {
    allowedWorkspaces: [workspace],
    signal: new AbortController().signal,
    onEvent: async (event) => { events.push(`${event.eventType}:${event.message}`); },
    antigravityBinary: okBinary
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.resultText, "你好。", "最终答案必须取 result.response");
  assert.equal(result.codexThreadId, "conv-1", "会话 id 要留底");
  assert.equal(result.errorMessage, "");
  assert.equal(events.some((item) => item.startsWith("status:")), true, "启动档位事件必须发出");
  results.endToEndSuccess = true;
}

{
  // 只读任务：模型想写文件，agy 自动拒绝 → 必须判失败并说明原因，不能当成功
  const deniedBinary = writeFakeAgy("agy-denied", [
    `echo '{"event":"init","conversation_id":"conv-2","init":{"cwd":"${workspace}","tools":[]}}'`,
    `echo '{"event":"result","result":{"conversation_id":"conv-2","status":"SUCCESS","response":"","denied_actions":[{"action":"write_file"}]}}'`,
    "exit 0"
  ].join("\n"));
  const result = await executeAntigravityTask(makeTask(), {
    allowedWorkspaces: [workspace],
    signal: new AbortController().signal,
    onEvent: async () => undefined,
    antigravityBinary: deniedBinary
  });
  assert.equal(result.status, "failed", "只读被拒且无产出 = 失败，不能报成功");
  assert.match(result.errorMessage, /只读任务需要写权限/u);
  results.endToEndDenied = true;
}

{
  // 未登录：failureHint 要给出可执行的修复指引
  const authBinary = writeFakeAgy("agy-auth", [
    `echo "Authentication required. Please visit the URL to log in:"`,
    `echo '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"authentication failed or timed out"}}'`,
    "exit 1"
  ].join("\n"));
  const result = await executeAntigravityTask(makeTask(), {
    allowedWorkspaces: [workspace],
    signal: new AbortController().signal,
    onEvent: async () => undefined,
    antigravityBinary: authBinary
  });
  assert.equal(result.status, "failed");
  assert.match(result.errorMessage, /agy 未登录|authentication/iu);
  results.endToEndAuthFailure = true;
}

{
  // 工作目录不在授权范围：必须在启动子进程前拒绝
  const outside = mkdtempSync(path.join(tmpdir(), "gj-agy-outside-"));
  await assert.rejects(
    () => executeAntigravityTask(makeTask({ workspace: outside }), {
      allowedWorkspaces: [workspace],
      signal: new AbortController().signal,
      onEvent: async () => undefined,
      antigravityBinary: path.join(binDir, "agy-ok")
    }),
    /授权范围/u
  );
  results.workspaceGuard = true;
}

// ---- 6. 默认值：不能是空串，否则 CRM 会在"跟随账号默认"与"显式指定"之间漂移
{
  assert.equal(ANTIGRAVITY_DEFAULT_MODEL, "gemini-4-neon-high");
  assert.equal(parseAntigravityCliProfile("[[gj-cli-options {}]]\nx").profile.model, "");
  assert.equal(parseAntigravityCliProfile("[[gj-cli-options {}]]\nx").prompt, "x", "空标记也要剥掉，不能留在提示词里");
  results.defaults = true;
}

console.log(JSON.stringify({ ok: true, ...results }, null, 2));
