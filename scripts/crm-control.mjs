#!/usr/bin/env node
// GoodJob CRM 本地控制台：前置环境检查、运行状态监测、启动、停止。
//
//   node scripts/crm-control.mjs doctor   # 前置环境检查
//   node scripts/crm-control.mjs status   # 运行状态
//   node scripts/crm-control.mjs start    # 后台启动 development 档（自动检查 MySQL）
//   node scripts/crm-control.mjs stop     # 只停止本控制台/桌面启动器启动的服务组
//   node scripts/crm-control.mjs restart
//   node scripts/crm-control.mjs logs [行数]
//   node scripts/crm-control.mjs mysql-start | mysql-stop   # 需要 sudo 密码
//
// 安全原则沿用桌面启动器：不结束任何不是自己启动的进程。
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync
} from "node:fs";
import { get as httpGet } from "node:http";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";

const projectRoot = resolve(import.meta.dirname, "..");
const stateDir = resolve(homedir(), "Library/Application Support/GoodJobCRM");
const pidFile = resolve(stateDir, "launcher.pid");
const logFile = resolve(stateDir, "logs/app-dev.log");
const envFile = resolve(projectRoot, ".env.development.local");
const appUrl = "http://127.0.0.1:5188";
const mysqlDaemon = "system/com.oracle.oss.mysql.mysqld";
const mysqlServerScript = "/usr/local/mysql/support-files/mysql.server";
const MIN_NODE_MAJOR = 20;

const services = [
  { name: "CRM 前端 (vite)", port: 5188 },
  { name: "CRM 后端 API", port: 4190, health: "http://127.0.0.1:4190/api/health" },
  { name: "WhatsApp 插件 API", port: 3100 },
  { name: "WhatsApp 插件前端", port: 5193 }
];
// 个人档后端端口：被占用说明另一档在跑，开发档仍可启动，只提示。
const personalBackendPort = 4188;

const color = process.stdout.isTTY
  ? { g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m` }
  : { g: String, r: String, y: String, b: String, d: String };
const OK = color.g("✔"), FAIL = color.r("✘"), WARN = color.y("!");

// ---------- 工具函数 ----------
function parseEnv(path) {
  const result = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    result[trimmed.slice(0, index).trim()] = trimmed
      .slice(index + 1).trim().replace(/^["']|["']$/gu, "");
  }
  return result;
}

function loadEnv() {
  return existsSync(envFile) ? parseEnv(envFile) : null;
}

function mysqlTarget(env) {
  try {
    const url = new URL(env?.DATABASE_URL || "");
    return {
      host: url.hostname || "127.0.0.1",
      port: Number(url.port || 3306),
      database: decodeURIComponent(url.pathname.slice(1))
    };
  } catch {
    return { host: "127.0.0.1", port: 3306, database: "" };
  }
}

function portOpen(port, host = "127.0.0.1", timeout = 800) {
  return new Promise((done) => {
    const socket = createConnection({ port, host });
    const finish = (value) => { socket.destroy(); done(value); };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function portOwner(port) {
  const out = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8" }).stdout || "";
  const pid = out.match(/^p(\d+)/mu)?.[1];
  const cmd = out.match(/^c(.+)$/mu)?.[1];
  return pid ? { pid: Number(pid), cmd } : null;
}

// 用 node:http 而不是 fetch：4190 在 WHATWG fetch 的禁用端口表里（ManageSieve），fetch 会直接报 bad port。
function fetchJson(url, timeout = 2500) {
  return new Promise((done) => {
    const req = httpGet(url, { timeout }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        try { done(res.statusCode === 200 ? JSON.parse(body) : null); } catch { done(null); }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(null));
  });
}

function readPid() {
  try {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

function managedPid() {
  const pid = readPid();
  if (pid && alive(pid)) return pid;
  if (pid) rmSync(pidFile, { force: true }); // 残留的 PID 文件
  return null;
}

/** 收集一个进程组里所有进程的 PID（npm → concurrently → tsx/vite 都在同一组）。 */
function groupPids(pgid) {
  const out = spawnSync("ps", ["-A", "-o", "pid=,pgid="], { encoding: "utf8" }).stdout || "";
  return out.split("\n").map((l) => l.trim().split(/\s+/u).map(Number))
    .filter(([pid, g]) => g === pgid && pid).map(([pid]) => pid);
}

function belongsToGroup(pid, pgid) {
  return groupPids(pgid).includes(pid);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  return answer === "y" || answer === "yes";
}

async function checkMysql(env) {
  const target = mysqlTarget(env);
  if (!(await portOpen(target.port, target.host))) {
    return { ok: false, listening: false, target, error: `${target.host}:${target.port} 未监听` };
  }
  try {
    const mysql = (await import("mysql2/promise")).default;
    const conn = await mysql.createConnection({ uri: env.DATABASE_URL, connectTimeout: 3000 });
    const [[row]] = await conn.query(
      "SELECT DATABASE() AS db, VERSION() AS version, (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE()) AS tables"
    );
    await conn.end();
    return { ok: true, listening: true, target, ...row, tables: Number(row.tables) };
  } catch (error) {
    return { ok: false, listening: true, target, error: error.message };
  }
}

// ---------- doctor：前置环境 ----------
async function doctor() {
  console.log(color.b("\n前置环境检查（development 档）\n"));
  let failures = 0;
  const line = (state, label, detail = "") => {
    if (state === FAIL) failures += 1;
    console.log(`  ${state} ${label}${detail ? color.d("  " + detail) : ""}`);
  };

  const major = Number(process.versions.node.split(".")[0]);
  line(major >= MIN_NODE_MAJOR ? OK : FAIL, `Node.js ${process.version}`, `需要 >= ${MIN_NODE_MAJOR}`);
  const npm = spawnSync("npm", ["-v"], { encoding: "utf8" });
  line(npm.status === 0 ? OK : FAIL, `npm ${npm.stdout?.trim() || "未找到"}`);

  for (const dir of [".", "backend", "frontend", "whatsapp-plugin"]) {
    const has = existsSync(resolve(projectRoot, dir, "node_modules"));
    line(has ? OK : FAIL, `依赖已安装：${dir === "." ? "根目录" : dir}`,
      has ? "" : `运行 ${dir === "whatsapp-plugin" ? "npm --prefix whatsapp-plugin install" : "npm install"}`);
  }

  const env = loadEnv();
  if (!env) {
    line(FAIL, ".env.development.local 不存在", "运行 npm run db:profiles:provision");
  } else {
    line(env.APP_DATABASE_PROFILE === "development" ? OK : FAIL, ".env.development.local",
      `APP_DATABASE_PROFILE=${env.APP_DATABASE_PROFILE || "(空)"}`);
    line(env.CRM_STORE === "mysql" ? OK : WARN, `CRM_STORE=${env.CRM_STORE || "(空)"}`);
    line(env.DATABASE_URL ? OK : FAIL, "DATABASE_URL 已配置", mysqlTarget(env).database);
  }

  const mysqlBin = existsSync("/usr/local/mysql/bin/mysqld");
  line(mysqlBin ? OK : FAIL, "MySQL 已安装", mysqlBin ? "/usr/local/mysql" : "未找到 /usr/local/mysql");
  if (env?.DATABASE_URL) {
    const db = await checkMysql(env);
    if (db.ok) line(OK, `MySQL 连接正常 ${db.version}`, `${db.db}，${db.tables} 张表`);
    else line(FAIL, "MySQL 不可用", db.listening ? db.error : `${db.error}，运行 npm run crm:mysql-start`);
    if (db.ok && db.tables === 0) line(WARN, "数据库是空的", "运行 npm run db:migrate:dev");
  }

  if (env?.REDIS_URL) {
    const u = new URL(env.REDIS_URL);
    const up = await portOpen(Number(u.port || 6379), u.hostname);
    line(up ? OK : (env.PROSPECT_QUEUE_REQUIRED === "true" ? FAIL : WARN), "Redis", env.REDIS_URL);
  } else {
    line(OK, "Redis 未启用", "REDIS_URL 为空，队列走内存模式");
  }

  if (env?.LIBREOFFICE_BIN) {
    const has = existsSync(env.LIBREOFFICE_BIN);
    line(has ? OK : WARN, "LibreOffice", has ? env.LIBREOFFICE_BIN
      : `${env.LIBREOFFICE_BIN} 不存在（文档转换不可用；mac 上通常是 /Applications/LibreOffice.app/Contents/MacOS/soffice）`);
  }

  const pid = managedPid();
  for (const svc of [...services, { name: "个人档后端", port: personalBackendPort }]) {
    const owner = portOwner(svc.port);
    if (!owner) line(OK, `端口 ${svc.port} 空闲`, svc.name);
    else if (pid && belongsToGroup(owner.pid, pid)) line(OK, `端口 ${svc.port} 由本 CRM 使用`, svc.name);
    else if (svc.port === personalBackendPort) line(WARN, `端口 ${svc.port} 被占用`, `${owner.cmd} pid ${owner.pid}（个人档在运行）`);
    else line(FAIL, `端口 ${svc.port} 被其他进程占用`, `${owner.cmd} pid ${owner.pid}`);
  }

  console.log(failures ? color.r(`\n${failures} 项未通过。\n`) : color.g("\n全部前置条件满足。\n"));
  return failures === 0;
}

// ---------- status：运行状态 ----------
async function status({ json = false } = {}) {
  const env = loadEnv();
  const pid = managedPid();
  const db = env ? await checkMysql(env) : { ok: false, error: "缺少 .env.development.local" };
  const rows = [];
  for (const svc of services) {
    const owner = portOwner(svc.port);
    const row = { ...svc, up: Boolean(owner), pid: owner?.pid, managed: Boolean(owner && pid && belongsToGroup(owner.pid, pid)) };
    if (svc.health && owner) row.healthData = await fetchJson(svc.health);
    rows.push(row);
  }
  const appHealth = await fetchJson(`${appUrl}/api/health`);
  const healthy = Boolean(appHealth?.ok && appHealth.store === "mysql");

  if (json) {
    console.log(JSON.stringify({ healthy, launcherPid: pid, mysql: db, services: rows, appHealth }, null, 2));
    return healthy;
  }

  console.log(color.b("\nGoodJob CRM 运行状态\n"));
  console.log(`  ${db.ok ? OK : FAIL} MySQL ${db.ok ? `${db.db} (${db.version})` : color.r(db.error)}`);
  for (const r of rows) {
    const tag = r.up ? (r.managed ? color.d("本控制台启动") : color.y("其他方式启动")) : "";
    let extra = "";
    if (r.health && r.up) extra = r.healthData?.ok ? ` store=${r.healthData.store}` : color.r(" 健康检查失败");
    console.log(`  ${r.up ? OK : FAIL} ${r.name.padEnd(16)} :${r.port}${r.up ? ` pid ${r.pid}` : color.d(" 未运行")}${extra} ${tag}`);
  }
  console.log(`\n  服务组 PID：${pid ?? color.d("无（未由控制台/桌面启动器启动）")}`);
  console.log(`  整体：${healthy ? color.g(`健康 ${appUrl}`) : color.r("不可用")}\n`);
  return healthy;
}

// ---------- MySQL 启停（官方安装包的 launchd 服务，需 sudo） ----------
function mysqlStart() {
  console.log("启动 MySQL 需要管理员密码（sudo）。");
  let r = spawnSync("sudo", ["launchctl", "kickstart", mysqlDaemon], { stdio: "inherit" });
  if (r.status !== 0 && existsSync(mysqlServerScript)) {
    r = spawnSync("sudo", [mysqlServerScript, "start"], { stdio: "inherit" });
  }
  return r.status === 0;
}

function mysqlStop() {
  console.log("停止 MySQL 需要管理员密码（sudo）。");
  // launchd 的 KeepAlive 会自动拉起，必须用 kill 指定服务而不是直接杀进程。
  let r = spawnSync("sudo", ["launchctl", "kill", "SIGTERM", mysqlDaemon], { stdio: "inherit" });
  if (r.status !== 0 && existsSync(mysqlServerScript)) {
    r = spawnSync("sudo", [mysqlServerScript, "stop"], { stdio: "inherit" });
  }
  return r.status === 0;
}

async function waitFor(check, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(1000);
  }
  return false;
}

// ---------- start / stop ----------
async function start({ open = true } = {}) {
  const existing = await fetchJson(`${appUrl}/api/health`);
  if (existing?.ok && existing.store === "mysql") {
    console.log(`${OK} CRM 已在运行且健康：${appUrl}`);
    if (open) spawnSync("open", [appUrl]);
    return true;
  }
  if (managedPid()) {
    console.log(`${WARN} 服务组 (pid ${readPid()}) 已在运行但还不健康。用 status 查看，或先 stop。`);
    return false;
  }

  const env = loadEnv();
  if (!env) { console.log(`${FAIL} 缺少 .env.development.local，先运行 npm run db:profiles:provision`); return false; }

  let db = await checkMysql(env);
  if (!db.listening) {
    console.log(`${WARN} MySQL 未运行（${db.target.host}:${db.target.port}）。`);
    if (await ask("现在启动 MySQL？") && mysqlStart()) {
      await waitFor(() => portOpen(db.target.port, db.target.host), 30);
      db = await checkMysql(env);
    }
  }
  if (!db.ok) { console.log(`${FAIL} MySQL 不可用：${db.error}`); return false; }
  console.log(`${OK} MySQL 正常：${db.db}`);

  for (const svc of services) {
    const owner = portOwner(svc.port);
    if (owner) {
      console.log(`${FAIL} 端口 ${svc.port}（${svc.name}）已被 ${owner.cmd} pid ${owner.pid} 占用，不会自动结束它。`);
      return false;
    }
  }

  mkdirSync(resolve(stateDir, "logs"), { recursive: true });
  const fd = openSync(logFile, "a");
  writeFileSync(fd, `\n===== ${new Date().toISOString()} crm-control start =====\n`);
  const child = spawn("npm", ["run", "app:dev"], {
    cwd: projectRoot,
    env: { ...process.env, GOODJOB_DESKTOP_LAUNCHER: "goodjob-crm-control", FORCE_COLOR: "0" },
    detached: true, // 新进程组，pgid === child.pid，stop 时整组结束
    stdio: ["ignore", fd, fd]
  });
  closeSync(fd);
  writeFileSync(pidFile, `${child.pid}\n`);
  child.unref();
  console.log(`正在启动服务组 pid ${child.pid}，日志：${logFile}`);

  const ok = await waitFor(async () => {
    if (!alive(child.pid)) return true;
    const h = await fetchJson(`${appUrl}/api/health`, 2000);
    return Boolean(h?.ok && h.store === "mysql");
  }, 120);
  if (!alive(child.pid)) {
    console.log(`${FAIL} 服务组已退出，最近日志：`);
    tail(40);
    rmSync(pidFile, { force: true });
    return false;
  }
  if (!ok) { console.log(`${WARN} 120 秒内健康检查未通过，服务仍在后台运行，请看日志。`); return false; }
  console.log(`${OK} CRM 和 MySQL 健康检查通过：${appUrl}`);
  if (open) spawnSync("open", [appUrl]);
  return true;
}

async function stop() {
  const pid = managedPid();
  if (!pid) {
    const others = services.map((s) => ({ ...s, owner: portOwner(s.port) })).filter((s) => s.owner);
    if (others.length) {
      console.log(`${WARN} 没有由控制台/桌面启动器启动的服务组。以下端口由其他方式启动，不会结束：`);
      for (const s of others) console.log(`    :${s.port} ${s.owner.cmd} pid ${s.owner.pid}`);
    } else {
      console.log(`${OK} CRM 未在运行。`);
    }
    return true;
  }
  console.log(`正在停止服务组 pid ${pid}...`);
  try { process.kill(-pid, "SIGTERM"); } catch { /* 已退出 */ }
  const gone = await waitFor(() => groupPids(pid).length === 0, 15);
  if (!gone) {
    console.log(`${WARN} 15 秒内未退出，强制结束服务组。`);
    try { process.kill(-pid, "SIGKILL"); } catch { /* 已退出 */ }
    await sleep(1000);
  }
  // 桌面启动器的 Python 进程会自己清理 PID 文件；这里兜底。
  if (readPid() === pid) rmSync(pidFile, { force: true });
  console.log(`${OK} 已停止。`);
  return true;
}

function tail(lines = 80) {
  if (!existsSync(logFile)) { console.log("暂无日志。"); return; }
  const size = statSync(logFile).size;
  const fd = openSync(logFile, "r");
  const length = Math.min(size, 256 * 1024);
  const buf = Buffer.alloc(length);
  readSync(fd, buf, 0, length, size - length);
  closeSync(fd);
  console.log(buf.toString("utf8").split("\n").slice(-lines).join("\n"));
}

// ---------- 入口 ----------
const [command = "status", arg] = process.argv.slice(2);
const flags = new Set(process.argv.slice(2));
const commands = {
  doctor: () => doctor(),
  status: () => status({ json: flags.has("--json") }),
  start: () => start({ open: !flags.has("--no-open") }),
  stop: () => stop(),
  restart: async () => (await stop()) && start({ open: !flags.has("--no-open") }),
  logs: () => { tail(Number(arg) || 80); return true; },
  "mysql-start": () => mysqlStart(),
  "mysql-stop": () => mysqlStop()
};
if (!commands[command]) {
  console.log("用法：node scripts/crm-control.mjs <doctor|status|start|stop|restart|logs|mysql-start|mysql-stop> [--json] [--no-open]");
  process.exit(2);
}
process.exitCode = (await commands[command]()) ? 0 : 1;
