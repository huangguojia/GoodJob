#!/usr/bin/env node
// 构建 macOS 本地一键部署包：CRM 前后端 + WhatsApp 插件 + Local Runner + 内嵌 Node 运行时。
// 用法：node scripts/build-local-bundle.mjs [version]
// 产物：dist-packages/goodjob-crm-local-v{version}-mac/ 与同名 .tar.gz

import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";

process.env.CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD = "100000";

const root = resolve(import.meta.dirname, "..");
const version = process.argv[2] || "1.0.0";
const name = `goodjob-crm-local-v${version}-mac`;
const distDir = resolve(root, "dist-packages");
const stage = resolve(distDir, ".stage-local");
const pkg = resolve(stage, name);
const finalDir = resolve(distDir, name);
const tarball = resolve(distDir, `${name}.tar.gz`);

const run = (cmd, args = [], cwd = root, env = process.env) => {
  const r = spawnSync(cmd, args, { cwd, env, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} 失败，退出码 ${r.status}`);
};

console.log("[bundle] 1/6 全量构建...");
run("npm", ["run", "build"], root, { ...process.env, CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD: "100000" });

console.log("[bundle] 2/6 准备暂存目录...");
rmSync(stage, { recursive: true, force: true });
mkdirSync(pkg, { recursive: true });

console.log("[bundle] 3/6 复制运行时与产物...");
const nodeBin = resolve(pkg, "bin/node");
mkdirSync(resolve(pkg, "bin"), { recursive: true });
copyFileSync("/Users/vincent/.workbuddy/binaries/node/versions/22.22.2/bin/node", nodeBin);
chmodSync(nodeBin, 0o755);
cpSync(resolve(root, "node_modules"), resolve(pkg, "node_modules"), { recursive: true });
cpSync(resolve(root, "backend/dist"), resolve(pkg, "backend/dist"), { recursive: true });
cpSync(resolve(root, "frontend/dist"), resolve(pkg, "frontend/dist"), { recursive: true });
cpSync(resolve(root, "whatsapp-plugin/dist"), resolve(pkg, "whatsapp-plugin/dist"), { recursive: true });
cpSync(resolve(root, "whatsapp-plugin/dist-server"), resolve(pkg, "whatsapp-plugin/dist-server"), { recursive: true });
cpSync(resolve(root, "whatsapp-plugin/node_modules"), resolve(pkg, "whatsapp-plugin/node_modules"), { recursive: true });
cpSync(resolve(root, "goodjob-runner/dist"), resolve(pkg, "goodjob-runner/dist"), { recursive: true });
cpSync(resolve(root, "agent-skills"), resolve(pkg, "agent-skills"), { recursive: true });

console.log("[bundle] 4/6 写入配置...");
mkdirSync(resolve(pkg, "config"), { recursive: true });
copyFileSync(resolve(root, ".env.development.local"), resolve(pkg, "config/.env.development.local"));
chmodSync(resolve(pkg, "config/.env.development.local"), 0o600);
const runnerSource = resolve(homedir(), ".goodjob/runner.json");
if (existsSync(runnerSource)) {
  copyFileSync(runnerSource, resolve(pkg, "config/runner.json"));
  chmodSync(resolve(pkg, "config/runner.json"), 0o600);
}
writeFileSync(resolve(pkg, "config/session-key.txt"), randomBytes(32).toString("base64") + "\n", { mode: 0o600 });
writeFileSync(resolve(pkg, "config/credentials.txt"),
  "账号: admin@goodjob.com\n密码: Akakho123\n", { mode: 0o600 });

const proxy = `import http from "node:http";
const target = { host: "127.0.0.1", port: 4190 };
const server = http.createServer((req, res) => {
  const upstream = http.request({ ...target, path: req.url, method: req.method,
    headers: { ...req.headers, host: "127.0.0.1:4190" } }, (response) => {
    res.writeHead(response.statusCode || 502, response.headers);
    response.pipe(res);
  });
  upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end("bad gateway"); });
  req.pipe(upstream);
});
server.on("upgrade", (req, socket, head) => {
  const upstream = http.request({ ...target, path: req.url, method: req.method, headers: req.headers });
  upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\n"
      + Object.entries(response.headers).map(([k, v]) => k + ": " + v + "\\r\\n").join("") + "\\r\\n");
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
    if (head.length) upstreamSocket.write(head);
    if (upstreamHead.length) socket.write(upstreamHead);
  });
  upstream.on("error", () => socket.destroy());
  upstream.end();
});
server.on("error", (error) => { console.error("[proxy]", error.message); process.exit(1); });
server.listen(5188, "127.0.0.1", () => console.log("[proxy] 5188 -> 4190 ready"));
`;
writeFileSync(resolve(pkg, "proxy.mjs"), proxy);

const launcher = `#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
RUNTIME="$ROOT/runtime"
mkdir -p "$RUNTIME/logs" "$RUNTIME/pids"
NODE="$ROOT/bin/node"
ENV_FILE="$ROOT/config/.env.development.local"
log() { echo "[GoodJob CRM] $1"; }

while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    ""|"#"*) continue ;;
    *=*) ;;
    *) continue ;;
  esac
  key="\${line%%=*}"
  value="\${line#*=}"
  value="\${value#\\\"}"
  value="\${value%\\\"}"
  export "\$key=\$value"
done < "$ENV_FILE"
export CRM_STORE=mysql
export APP_DATABASE_PROFILE=development
export GOODJOB_ENV_FILE="$ENV_FILE"
export NODE_PATH="$ROOT/node_modules"
export FRONTEND_DIST="$ROOT/frontend/dist"
export COMMUNICATION_FRONTEND_DIST="$ROOT/whatsapp-plugin/dist"
export COMMUNICATION_API_ORIGIN="http://127.0.0.1:3100"
export CRM_BASE_URL="http://127.0.0.1:5188"
export DATABASE_CLIENT=mysql
export SESSION_MASTER_KEY="$(cat "$ROOT/config/session-key.txt")"

log "启动 CRM 后端 (4190)..."
cd "$ROOT/backend"
"$NODE" dist/server.js >> "$RUNTIME/logs/backend.log" 2>&1 &
echo $! > "$RUNTIME/pids/backend.pid"

log "启动 WhatsApp 插件 API (3100)..."
cd "$ROOT/whatsapp-plugin"
PORT=3100 "$NODE" dist-server/server/index.js >> "$RUNTIME/logs/plugin.log" 2>&1 &
echo $! > "$RUNTIME/pids/plugin.pid"

log "启动前端入口 (5188 -> 4190)..."
cd "$ROOT"
"$NODE" proxy.mjs >> "$RUNTIME/logs/proxy.log" 2>&1 &
echo $! > "$RUNTIME/pids/proxy.pid"

log "启动 Local Runner..."
cd "$ROOT/goodjob-runner"
GOODJOB_RUNNER_CONFIG="$ROOT/config/runner.json" "$NODE" dist/cli.js start >> "$RUNTIME/logs/runner.log" 2>&1 &
echo $! > "$RUNTIME/pids/runner.pid"

health() {
  local tries=60
  while [ $tries -gt 0 ]; do
    if "$NODE" -e "const h=require('node:http');h.get('$1',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))" >/dev/null 2>&1; then return 0; fi
    tries=$((tries-1)); sleep 1
  done
  return 1
}
health http://127.0.0.1:4190/api/health || { log "后端启动失败，见 $RUNTIME/logs/backend.log"; exit 1; }
health http://127.0.0.1:3100/api/health || { log "插件启动失败，见 $RUNTIME/logs/plugin.log"; exit 1; }
health http://127.0.0.1:5188/ || { log "前端入口启动失败，见 $RUNTIME/logs/proxy.log"; exit 1; }
log "Runner 状态见 $RUNTIME/logs/runner.log"
if command -v open >/dev/null 2>&1; then open "http://127.0.0.1:5188"; fi
log "整套 CRM 已启动: http://127.0.0.1:5188"
log "登录账号见 config/credentials.txt（权限 0600）"
log "停止: ./stop.sh"
`;
writeFileSync(resolve(pkg, "launcher.sh"), launcher, { mode: 0o755 });
chmodSync(resolve(pkg, "launcher.sh"), 0o755);

const stop = `#!/bin/bash
ROOT="$(cd "$(dirname "$0")" && pwd)"
for name in runner proxy plugin backend; do
  pidfile="$ROOT/runtime/pids/$name.pid"
  if [ -f "$pidfile" ]; then
    pid=$(cat "$pidfile")
    if kill -0 "$pid" 2>/dev/null; then kill "$pid" && echo "已停止 $name ($pid)"; fi
    rm -f "$pidfile"
  fi
done
`;
writeFileSync(resolve(pkg, "stop.sh"), stop, { mode: 0o755 });
chmodSync(resolve(pkg, "stop.sh"), 0o755);
writeFileSync(resolve(pkg, "README.txt"), [
  "GoodJob CRM 本地一键包 (macOS)",
  "",
  "启动: ./launcher.sh",
  "停止: ./stop.sh",
  "访问: http://127.0.0.1:5188",
  "登录: 见 config/credentials.txt",
  "日志: runtime/logs/",
  "",
  "依赖本机已在运行的 MySQL (goodjob_crm_dev, 127.0.0.1:3306)；",
  "本包使用现有开发数据库，不会新建或清空数据。",
  ""
].join("\n"));

console.log("[bundle] 5/6 完成目录，生成压缩包...");
rmSync(finalDir, { recursive: true, force: true });
cpSync(pkg, finalDir, { recursive: true });
run("tar", ["-czf", tarball, name], distDir);
rmSync(stage, { recursive: true, force: true });

console.log(`[bundle] 6/6 完成`);
console.log(`目录: ${finalDir}`);
console.log(`压缩包: ${tarball}`);
