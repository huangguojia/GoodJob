#!/usr/bin/env node
/**
 * GoodJob CRM 冒烟（只读，不写业务数据）
 *
 * 替代每次改完代码后手工跑的这一串：
 *   curl 登录 → 手抠 token → curl 各接口 → node -e 解析 → 临时写个 playwright 脚本 → 截完图删掉
 *
 *   node scripts/smoke.mjs                 接口冒烟（默认，约 2 秒）
 *   node scripts/smoke.mjs --ui            额外跑页面渲染检查 + 截图
 *   node scripts/smoke.mjs --ui --view leads,customers
 *   node scripts/smoke.mjs --headed        看着它点（排查选择器用）
 *   node scripts/smoke.mjs --json          机器可读输出（给 gjops / 自动化用）
 *
 * 退出码：0 全通过；1 有失败项（--json 时同样）
 *
 * 口径提醒：本脚本只 GET，不 POST/PATCH/DELETE，跑多少次都不脏数据。
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// ── 参数 ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (name, fallback = "") => {
  // 两种写法都认：--view leads,customers 和 --view=leads,customers
  const spaced = argv.indexOf(`--${name}`);
  if (spaced >= 0 && argv[spaced + 1] && !argv[spaced + 1].startsWith("--")) return argv[spaced + 1];
  const hit = argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const wantUi = has("--ui");
const headed = has("--headed");
const asJson = has("--json");
const views = valueOf("view", "leads").split(",").map((item) => item.trim()).filter(Boolean);
const SHOT_DIR = valueOf("shots", join(homedir(), ".goodjob-crm", "smoke"));
const TIMEOUT = Number(valueOf("timeout", "20000"));

// ── 环境：从 .env.*.local 推断档位、端口、账号 ───────────────────────────
function readEnvFile() {
  for (const name of [".env.personal.local", ".env.development.local", ".env.example"]) {
    const path = join(ROOT, name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    const pick = (key) => (text.match(new RegExp(`^${key}=(.*)$`, "mu")) || [, ""])[1].trim();
    if (!pick("DATABASE_URL") && name !== ".env.example") continue;
    return { file: name, databaseUrl: pick("DATABASE_URL"), port: pick("PORT") || "4188" };
  }
  return { file: "（未找到）", databaseUrl: "", port: "4188" };
}

const envFile = readEnvFile();
const dbName = (envFile.databaseUrl.split("/").pop() || "").split("?")[0] || "未知";
const API_BASE = valueOf("api-base", process.env.SMOKE_API_BASE || `http://127.0.0.1:${envFile.port || "4188"}`);
const WEB_BASE = valueOf("web-base", process.env.SMOKE_WEB_BASE || "http://127.0.0.1:5188");
const EMAIL = process.env.SMOKE_EMAIL || "admin@goodjob.com";
const PASSWORD = process.env.SMOKE_PASSWORD || "goodjob123";

// 与后端 routes/leads.ts 的 LEAD_FOLLOW_UP_TYPES 保持一致：
// 触达型才算跟进，system（线索创建）/stage（阶段变更）不算。
const FOLLOW_UP_TYPES = new Set(["call", "wechat", "whatsapp", "linkedin", "email", "meeting", "note"]);

// ── 终端输出 ────────────────────────────────────────────────────────────
const color = process.stdout.isTTY && !asJson
  ? { dim: "\u001b[2m", green: "\u001b[32m", red: "\u001b[31m", amber: "\u001b[33m", cyan: "\u001b[36m", off: "\u001b[0m" }
  : { dim: "", green: "", red: "", amber: "", cyan: "", off: "" };

const results = [];
let token = "";

async function request(path, { method = "GET", body, auth = true } = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT)
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON 由调用方判断 */ }
  return { status: response.status, ok: response.ok, json, text };
}

/** 跑一项检查：抛错=失败，返回值里的 detail 作为摘要 */
async function check(title, run) {
  const started = Date.now();
  try {
    const detail = await run();
    results.push({ title, ok: true, detail: detail || "", ms: Date.now() - started });
    return { ok: true, detail };
  } catch (error) {
    results.push({ title, ok: false, detail: error instanceof Error ? error.message : String(error), ms: Date.now() - started });
    return { ok: false };
  }
}

// ── 检查项（接口） ──────────────────────────────────────────────────────
async function checksApi() {
  await check("后端健康 /api/health", async () => {
    const res = await request("/api/health", { auth: false });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return `HTTP ${res.status}`;
  });

  await check("登录 admin@goodjob.com", async () => {
    const res = await request("/api/auth/login", { method: "POST", auth: false, body: { email: EMAIL, password: PASSWORD } });
    if (!res.ok || !res.json?.token) throw new Error(`HTTP ${res.status}，未拿到 token`);
    token = res.json.token;
    return `token ${token.slice(0, 12)}…`;
  });

  let leads = [];
  await check("线索列表 /api/leads", async () => {
    const res = await request("/api/leads");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    leads = res.json?.leads || [];
    const done = leads.filter((item) => item.followUp?.count > 0).length;
    return `${leads.length} 条 · 已跟进 ${done} / 未跟进 ${leads.length - done}`;
  });

  await check("跟进口径：列表 followUp 与活动流一致", async () => {
    const sample = leads.filter((item) => item.followUp?.count > 0).slice(0, 5);
    if (!sample.length) return "库里还没有已跟进线索，跳过（先跟进一条再看）";
    for (const lead of sample) {
      const res = await request(`/api/leads/${lead.id}`);
      if (!res.ok) throw new Error(`${lead.company} 详情 HTTP ${res.status}`);
      const activities = res.json?.activities || [];
      const touched = activities.filter((item) => FOLLOW_UP_TYPES.has(item.type));
      if (touched.length !== lead.followUp.count) {
        throw new Error(`${lead.company}：列表 count=${lead.followUp.count}，活动流触达记录=${touched.length}`);
      }
      if (touched.some((item) => item.createdAt === lead.followUp.lastAt)) continue;
      throw new Error(`${lead.company}：lastAt=${lead.followUp.lastAt} 不在活动流里`);
    }
    return `抽查 ${sample.length} 条，count / lastAt 全部对齐`;
  });

  await check("前端首页", async () => {
    const response = await fetch(`${WEB_BASE}/`, { signal: AbortSignal.timeout(TIMEOUT) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    // dev 档位挂 /src/prototype-api.ts，build 档位挂 assets/index-*.js —— 两种都算正常入口
    const entry = html.includes("prototype-api.ts") || /assets\/index-[\w-]+\.js/u.test(html);
    if (!entry) throw new Error("首页 HTML 里找不到前端入口脚本（dev: prototype-api.ts / build: assets/index-*.js）");
    return `HTTP ${response.status} · ${html.includes("prototype-api.ts") ? "dev server" : "build 产物"}`;
  });
}

// ── 检查项（UI，--ui 才跑） ─────────────────────────────────────────────
const VIEW_RULES = {
  leads: { nav: '[data-view="leads"]', ready: "#leadsTableBody tr", label: "线索", header: "跟进状态" },
  customers: { nav: '[data-view="customers"]', ready: "#customers tbody tr", label: "客户" },
  pipeline: { nav: '[data-view="pipeline"]', ready: "#pipeline tbody tr, #pipeline .pipeline-column", label: "商机" },
  whatsapp: { nav: '[data-view="whatsapp"]', ready: null, label: "WhatsApp" },
  dashboard: { nav: '[data-view="dashboard"]', ready: null, label: "工作台" }
};

async function checksUi() {
  const { chromium } = await import("playwright-core");

  // 本机 Chrome 优先（和用户日常浏览器一致，字体/渲染不走样），找不到再用 playwright 自带内核
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
  ];
  const executablePath = candidates.find((item) => existsSync(item));
  const browser = await chromium.launch({ headless: !headed, ...(executablePath ? { executablePath } : {}) }).catch(async (error) => {
    if (!executablePath) throw error;
    return chromium.launch({ headless: !headed });
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await check("页面打开并登录", async () => {
      await page.goto(`${WEB_BASE}/`, { waitUntil: "networkidle", timeout: TIMEOUT * 3 });
      // 本机档位开着一键登录；没开就补填表单
      if (await page.locator("#loginButton").isVisible().catch(() => false)) {
        await page.fill("#loginEmail", EMAIL);
        await page.fill("#loginPassword", PASSWORD);
        await page.click("#loginButton");
      }
      await page.locator("button[data-view], .sidebar").first().waitFor({ timeout: TIMEOUT });
      return "已进入工作台";
    });

    for (const view of views) {
      const rule = VIEW_RULES[view];
      if (!rule) { await check(`视图 ${view}`, async () => { throw new Error(`未登记的视图，可用：${Object.keys(VIEW_RULES).join(" / ")}`); }); continue; }
      await check(`视图「${rule.label}」渲染`, async () => {
        await page.click(rule.nav, { timeout: TIMEOUT });
        if (rule.ready) await page.locator(rule.ready).first().waitFor({ timeout: TIMEOUT });
        await page.waitForTimeout(800);

        const detail = [];
        if (rule.ready) detail.push(`${await page.locator(rule.ready).count()} 行`);
        if (rule.header) {
          const headers = await page.locator(`#${view} thead th`).allInnerTexts().catch(() => []);
          if (!headers.some((item) => item.includes(rule.header))) {
            throw new Error(`表头缺少「${rule.header}」（当前：${headers.join(" / ") || "空"}）`);
          }
          detail.push(`${headers.length} 列`);
        }
        return detail.join(" · ") || "已加载";
      });
    }

    await check("截图", async () => {
      mkdirSync(SHOT_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const file = join(SHOT_DIR, `${views.join("-")}-${stamp}.png`);
      await page.screenshot({ path: file, fullPage: false });
      return file;
    });

    await check("页面无 JS 异常", async () => {
      if (pageErrors.length) throw new Error(pageErrors.slice(0, 2).join(" | "));
      return "0 个未捕获异常";
    });
  } finally {
    await browser.close();
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────
const started = Date.now();
if (!asJson) {
  console.log(`${color.cyan}GoodJob CRM 冒烟${color.off} ${color.dim}· ${dbName} · API ${API_BASE}${wantUi ? ` · WEB ${WEB_BASE}` : ""}${color.off}\n`);
}

await checksApi();
if (wantUi) await checksUi();

const failed = results.filter((item) => !item.ok);
const total = Date.now() - started;

if (asJson) {
  console.log(JSON.stringify({ profile: dbName, api: API_BASE, web: wantUi ? WEB_BASE : null, ok: !failed.length, totalMs: total, results }, null, 2));
} else {
  results.forEach((item, index) => {
    const mark = item.ok ? `${color.green}✓${color.off}` : `${color.red}✗${color.off}`;
    const cost = `${color.dim}${String(item.ms).padStart(4)}ms${color.off}`;
    console.log(`  ${mark} ${String(index + 1).padStart(2)}. ${item.title.padEnd(36)} ${cost}  ${item.ok ? color.dim : color.red}${item.detail}${color.off}`);
  });
  console.log("");
  if (failed.length) {
    console.log(`${color.red}${failed.length} 项失败${color.off}（共 ${results.length} 项，${(total / 1000).toFixed(1)}s）`);
  } else {
    console.log(`${color.green}全部通过${color.off}（${results.length} 项，${(total / 1000).toFixed(1)}s）`);
  }
}

process.exit(failed.length ? 1 : 0);
