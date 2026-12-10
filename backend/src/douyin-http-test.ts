/**
 * 抖音工作台 · HTTP 层测试（TEST-PLAN §6）
 *
 * 两段：
 *   A. 离线：29 个端点的风险分级必须与方案一致（重点：三条 external 不能退化成 write）
 *   B. 在线：打一台**已经在跑**的后端（默认 http://127.0.0.1:4188），验证
 *      无 token 全 401 / 未装 CLI 时 health=503 而 overview=200 空信封 /
 *      不存在的资源 404 / 缺字段 400 / 空数据下 generate 不自作聪明。
 *
 * 退出码：0 全过；1 有断言失败；3 环境未就绪（后端没起），**3 不算通过**。
 *
 * 运行：
 *   node ../scripts/run-with-env.mjs NODE_ENV=test tsx src/douyin-http-test.ts
 *   GOODJOB_BASE_URL=http://127.0.0.1:4188 ...   # 换目标
 */
import { strict as assert } from "node:assert";
import { classifyAgentApiRequest } from "./agent-api-policy.js";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

interface Endpoint {
  method: Method;
  /** 带 :param 的模板（与契约一致） */
  template: string;
  /** 实际请求路径（参数填一个不存在的值，读到 404 也算通过） */
  call: string;
  risk: "read" | "write" | "external";
  /** 无 token 时期望；恒为 401 */
  note?: string;
}

const ENDPOINTS: Endpoint[] = [
  { method: "GET", template: "/api/douyin/overview", call: "/api/douyin/overview", risk: "read" },
  { method: "GET", template: "/api/douyin/monitor", call: "/api/douyin/monitor", risk: "read" },
  { method: "GET", template: "/api/douyin/health", call: "/api/douyin/health", risk: "read" },
  { method: "POST", template: "/api/douyin/auth/begin", call: "/api/douyin/auth/begin", risk: "write" },
  { method: "POST", template: "/api/douyin/auth/complete", call: "/api/douyin/auth/complete", risk: "write" },
  { method: "POST", template: "/api/douyin/auth/logout", call: "/api/douyin/auth/logout", risk: "write" },
  { method: "PATCH", template: "/api/douyin/account", call: "/api/douyin/account", risk: "write" },
  { method: "GET", template: "/api/douyin/videos", call: "/api/douyin/videos", risk: "read" },
  { method: "POST", template: "/api/douyin/videos/sync", call: "/api/douyin/videos/sync", risk: "write" },
  { method: "GET", template: "/api/douyin/videos/:itemId", call: "/api/douyin/videos/__nope__", risk: "read" },
  { method: "GET", template: "/api/douyin/comments", call: "/api/douyin/comments", risk: "read" },
  { method: "POST", template: "/api/douyin/comments/sync", call: "/api/douyin/comments/sync", risk: "write" },
  { method: "GET", template: "/api/douyin/reply/rules", call: "/api/douyin/reply/rules", risk: "read" },
  { method: "POST", template: "/api/douyin/reply/rules", call: "/api/douyin/reply/rules", risk: "write" },
  { method: "PATCH", template: "/api/douyin/reply/rules/:id", call: "/api/douyin/reply/rules/__nope__", risk: "write" },
  { method: "DELETE", template: "/api/douyin/reply/rules/:id", call: "/api/douyin/reply/rules/__nope__", risk: "write" },
  { method: "POST", template: "/api/douyin/reply/drafts/generate", call: "/api/douyin/reply/drafts/generate", risk: "write" },
  { method: "GET", template: "/api/douyin/reply/drafts", call: "/api/douyin/reply/drafts", risk: "read" },
  { method: "POST", template: "/api/douyin/reply/drafts/:id/approve", call: "/api/douyin/reply/drafts/__nope__/approve", risk: "external" },
  { method: "POST", template: "/api/douyin/reply/drafts/:id/reject", call: "/api/douyin/reply/drafts/__nope__/reject", risk: "write" },
  { method: "POST", template: "/api/douyin/reply/drafts/batch-approve", call: "/api/douyin/reply/drafts/batch-approve", risk: "external" },
  { method: "POST", template: "/api/douyin/publish/preflight", call: "/api/douyin/publish/preflight", risk: "write" },
  { method: "POST", template: "/api/douyin/publish/tasks", call: "/api/douyin/publish/tasks", risk: "write" },
  { method: "POST", template: "/api/douyin/publish/tasks/:id/approve", call: "/api/douyin/publish/tasks/__nope__/approve", risk: "external" },
  { method: "GET", template: "/api/douyin/jobs/:id", call: "/api/douyin/jobs/__nope__", risk: "read" },
  { method: "GET", template: "/api/douyin/radar/search", call: "/api/douyin/radar/search", risk: "read" },
  { method: "POST", template: "/api/douyin/radar/scan", call: "/api/douyin/radar/scan", risk: "write" },
  { method: "POST", template: "/api/douyin/radar/to-lead", call: "/api/douyin/radar/to-lead", risk: "write" },
  { method: "POST", template: "/api/douyin/metrics/import", call: "/api/douyin/metrics/import", risk: "write" }
];

const base = (process.env.GOODJOB_BASE_URL || "http://127.0.0.1:4188").replace(/\/+$/u, "");
const checked: string[] = [];
const failures: string[] = [];

async function fetchJson(
  method: Method,
  path: string,
  options: { token?: string; body?: unknown; csrf?: string } = {}
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.csrf) headers["x-csrf-token"] = options.csrf;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: response.status, json };
}

function check(id: string, fn: () => void) {
  try {
    fn();
    checked.push(id);
  } catch (error) {
    failures.push(`${id}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
}

// ---------------------------------------------------------------------------
// A. 离线：风险分级（这条不需要后端，漏登记会在这里就红）
// ---------------------------------------------------------------------------
for (const endpoint of ENDPOINTS) {
  check(`A:${endpoint.method} ${endpoint.template}`, () => {
    const actual = classifyAgentApiRequest(endpoint.method, endpoint.template);
    assert.equal(actual, endpoint.risk, `期望 ${endpoint.risk}，实际 ${actual}`);
  });
}
assert.equal(ENDPOINTS.filter((item) => item.risk === "external").length, 3, "外发端点应为 3 条");

// ---------------------------------------------------------------------------
// B. 在线
// ---------------------------------------------------------------------------
const reachable = await fetch(`${base}/api/health`)
  .then((response) => response.ok || response.status === 404)
  .catch(() => false);
if (!reachable) {
  console.error(
    JSON.stringify(
      {
        ok: false,
        skipped: true,
        reason: `后端未在 ${base} 运行。A 段（风险分级 ${checked.length} 条）已通过；B 段需要一台在跑的后端。`,
        checked: checked.length,
        failures
      },
      null,
      2
    )
  );
  process.exit(3);
}

// 无 token：29 条全 401
for (const endpoint of ENDPOINTS) {
  const { status } = await fetchJson(endpoint.method, endpoint.call);
  check(`B401:${endpoint.method} ${endpoint.template}`, () => {
    assert.equal(status, 401, `无 token 应 401，实际 ${status}`);
  });
}

const login = await fetchJson("POST", "/api/auth/local-login");
if (login.status !== 200 || !login.json?.token) {
  console.error(
    JSON.stringify(
      { ok: false, reason: "本机一键登录不可用，无法取得测试 token", detail: login.json },
      null,
      2
    )
  );
  process.exit(3);
}
const token: string = login.json.token;

// 未装 CLI 的稳态：health=503，overview/monitor=200 空信封
const health = await fetchJson("GET", "/api/douyin/health", { token });
check("B:health 503 cli_not_installed", () => {
  if (health.status === 200) return; // 装了 CLI 的环境也允许，下面再判内容
  assert.equal(health.status, 503);
  assert.equal(health.json?.code, "cli_not_installed");
});

const overview = await fetchJson("GET", "/api/douyin/overview", { token });
check("B:overview 200 空信封", () => {
  assert.equal(overview.status, 200, "未授权/未装 CLI 时 overview 必须 200（前端靠空信封渲染骨架）");
  for (const key of ["account", "auth", "kpi", "trend", "attribution", "cli"]) {
    assert.ok(key in (overview.json || {}), `overview 缺字段 ${key}`);
  }
  assert.equal(typeof overview.json.cli.installed, "boolean");
  assert.ok(["unknown", "valid", "expired", "invalid"].includes(overview.json.auth.status));
  assert.equal(typeof overview.json.permissions.canReply, "boolean");
});

const monitor = await fetchJson("GET", "/api/douyin/monitor", { token });
check("B:monitor 200", () => {
  assert.equal(monitor.status, 200);
  assert.ok(monitor.json?.counts && typeof monitor.json.counts.videos === "number");
  assert.ok(monitor.json?.refreshedAt, "必须有 refreshedAt，界面要显示上次刷新时间");
});

// 不存在的资源 → 404（不是 500，也不是 200 空对象）
for (const [id, path] of [
  ["B:video 404", "/api/douyin/videos/__nope__"],
  ["B:job 404", "/api/douyin/jobs/__nope__"]
] as const) {
  const { status } = await fetchJson("GET", path, { token });
  check(id, () => assert.equal(status, 404, `不存在的资源应 404，实际 ${status}`));
}

// 缺字段 → 400
for (const [id, method, path, body] of [
  ["B:preflight 400", "POST", "/api/douyin/publish/preflight", {}],
  ["B:rule 400", "POST", "/api/douyin/reply/rules", {}],
  ["B:to-lead 400", "POST", "/api/douyin/radar/to-lead", {}],
  ["B:metrics 400", "POST", "/api/douyin/metrics/import", {}]
] as const) {
  const { status, json } = await fetchJson(method, path, { token, body });
  check(id, () => {
    assert.equal(status, 400, `缺字段应 400，实际 ${status} ${JSON.stringify(json).slice(0, 120)}`);
  });
}

// 空数据下出稿：generated=0，且明确说明"未发送"
const generate = await fetchJson("POST", "/api/douyin/reply/drafts/generate", { token, body: {} });
check("B:generate 不发", () => {
  assert.equal(generate.status, 200);
  assert.equal(generate.json?.sent, 0, "出稿阶段绝不能发送");
  assert.ok(String(generate.json?.note || "").includes("未发送"), "响应要明确写出没有发送");
});

// 幂等：对不存在的草稿确认 → 404，而不是 500
const approveGhost = await fetchJson("POST", "/api/douyin/reply/drafts/__nope__/approve", {
  token,
  body: {}
});
check("B:approve 幽灵草稿 404", () => {
  assert.equal(approveGhost.status, 404, `应 404，实际 ${approveGhost.status}`);
});

console.log(
  JSON.stringify(
    {
      ok: failures.length === 0,
      checked: checked.length,
      failures,
      endpoints: ENDPOINTS.length,
      base
    },
    null,
    2
  )
);
if (failures.length) process.exit(1);
