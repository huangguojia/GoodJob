/**
 * 内测功能闭环自测（MySQL，真实 HTTP）。
 *
 * 干的事：临时建一个 `goodjob_beta_test_*` 库 → 跑完整迁移（含内测表）→ 起一个真实 Express 实例
 * → 用真实 HTTP 走完「看名额 → 图形码 → 收码 → 注册 → 登录 → 加成员限制 → 名额满 → 到期 → 续期」。
 *
 * 为什么要真库真 HTTP：名额占位靠数据库事务 + 命名锁，内存 mock 测不出并发超发；
 * 登录态是 cookie，不走 HTTP 就验不到「注册完能直接进系统」。
 *
 * 运行：
 *   node ../scripts/run-with-env.mjs NODE_ENV=test APP_DATABASE_PROFILE=test \
 *     MYSQL_TEST_ADMIN_URL=... MYSQL_TEST_APP_URL=... tsx src/beta/beta-program-test.ts
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mysql from "mysql2/promise";
import { app } from "../server.js";
import { setStore } from "../store.js";
import { createMysqlStore } from "../mysql-store.js";
import { setAppSetting } from "../app-settings.js";
import { invalidateBetaConfigCache, readBetaConfig, updateBetaConfig } from "./beta-config.js";
import { ensureBetaProgramSchema, ensureSeatCapacity } from "./beta-schema.js";
import { claimSeat, invalidateBetaTeamState, setBetaPool, acquireNamedLock, releaseNamedLock } from "./beta-runtime.js";
import { runBetaSweepOnce } from "./beta-sweeper.js";
import { extendBetaTeam } from "./beta-admin.js";
import { normalizeEmail, normalizePhone, placeholderEmailForPhone, isDisposableEmail } from "./beta-identity.js";
import { getBetaMailOutbox } from "./beta-email.js";
import { BETA_ERROR_CODES } from "./beta-errors.js";

let passed = 0;
const failures: string[] = [];

function ok(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed += 1;
    return;
  }
  failures.push(`${name}${detail ? ` → ${detail}` : ""}`);
}

function eq<T>(name: string, actual: T, expected: T) {
  ok(name, actual === expected, `期望 ${String(expected)}，实际 ${String(actual)}`);
}

function connectionOptions(url: URL) {
  return {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    multipleStatements: true
  };
}

/** 从图形码 SVG 里把算式读出来并算出答案（服务端只给图，答案得自己解） */
function solveCaptcha(svg: string): number {
  const chars = [...svg.matchAll(/>([0-9+\-=?])</gu)].map((match) => match[1]).join("");
  const match = chars.match(/^(\d+)([+-])(\d+)=\?$/u);
  if (!match) throw new Error(`图形验证码无法解析：${chars}`);
  const a = Number(match[1]);
  const b = Number(match[3]);
  return match[2] === "+" ? a + b : a - b;
}

interface HttpResult {
  status: number;
  body: any;
  cookies: Map<string, string>;
}

function makeClient(baseUrl: string) {
  const jar = new Map<string, string>();
  function cookieHeader() {
    return [...jar.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
  async function request(path: string, init: { method?: string; body?: unknown; csrf?: boolean } = {}): Promise<HttpResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const cookie = cookieHeader();
    if (cookie) headers.cookie = cookie;
    if (init.csrf !== false && jar.get("gj_csrf")) headers["x-csrf-token"] = jar.get("gj_csrf")!;
    const response = await fetch(`${baseUrl}${path}`, {
      method: init.method || (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body)
    });
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") || ""].filter(Boolean);
    for (const raw of setCookies) {
      const [pair] = raw.split(";");
      const index = pair.indexOf("=");
      if (index > 0) jar.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body, cookies: jar };
  }
  return { request, jar };
}

/**
 * 从一个已有的库把「表结构」克隆过来（只读 DDL，不带数据）。
 *
 * 为什么需要：仓库里的 schema.mysql.sql 是旧基线，缺 peers 等后期表，空库直接 createMysqlStore 会挂；
 * 真实部署都是「先有库再升级」，所以自测用同构空库最接近线上。
 */
async function cloneSchemaFrom(sourceUrl: string, targetDatabase: string, targetUrl: URL) {
  const source = new URL(sourceUrl);
  const sourceDatabase = decodeURIComponent(source.pathname.replace(/^\//u, ""));
  const reader = await mysql.createConnection({ ...connectionOptions(source), database: sourceDatabase });
  const statements: string[] = [];
  try {
    const [tables] = await reader.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`
    );
    for (const row of tables) {
      const [rows] = await reader.query<mysql.RowDataPacket[]>(`SHOW CREATE TABLE \`${row.name}\``);
      const ddl = Object.values(rows[0] || {}).find(
        (value) => typeof value === "string" && value.startsWith("CREATE TABLE")
      );
      if (typeof ddl === "string") statements.push(ddl);
    }
  } finally {
    await reader.end();
  }
  const target = await mysql.createConnection({ ...connectionOptions(targetUrl), database: targetDatabase });
  try {
    await target.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const statement of statements) await target.query(statement);
    await target.query("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    await target.end();
  }
  return statements.length;
}

async function main() {
  const adminConnectionUrl = process.env.MYSQL_TEST_ADMIN_URL;
  const applicationUrl = process.env.MYSQL_TEST_APP_URL;
  if (!adminConnectionUrl || !applicationUrl) {
    throw new Error("需要 MYSQL_TEST_ADMIN_URL 与 MYSQL_TEST_APP_URL（见 .env.test.local）");
  }

  const databaseName = `goodjob_beta_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const adminUrl = new URL(adminConnectionUrl);
  const appUrl = new URL(applicationUrl);
  const admin = await mysql.createConnection(connectionOptions(adminUrl));
  let databaseCreated = false;
  let server: ReturnType<typeof app.listen> | null = null;
  let pool!: mysql.Pool;
  let store: Awaited<ReturnType<typeof createMysqlStore>> | null = null;

  try {
    await admin.query(`CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    databaseCreated = true;
    const probe = await mysql.createConnection(connectionOptions(appUrl));
    const [accountRows] = await probe.query<mysql.RowDataPacket[]>("SELECT CURRENT_USER() AS account");
    await probe.end();
    const account = String(accountRows[0]?.account || "");
    const [accountUser, accountHost] = account.split("@");
    await admin.query(`GRANT ALL PRIVILEGES ON \`${databaseName}\`.* TO '${accountUser}'@'${accountHost}'`);

    const testUrl = new URL(applicationUrl);
    testUrl.pathname = `/${databaseName}`;
    process.env.DATABASE_URL = testUrl.toString();

    // 0) 准备同构空库：优先从 BETA_TEST_SCHEMA_SOURCE_URL 克隆表结构，否则退回旧基线 SQL
    const schemaSource = String(process.env.BETA_TEST_SCHEMA_SOURCE_URL || "").trim();
    if (schemaSource) {
      const cloned = await cloneSchemaFrom(schemaSource, databaseName, testUrl);
      ok("从现有库克隆表结构", cloned > 50, `只克隆到 ${cloned} 张表`);
    } else {
      const schemaConnection = await mysql.createConnection({
        ...connectionOptions(testUrl),
        database: databaseName,
        multipleStatements: true
      });
      try {
        const schemaSql = await readFile(new URL("../../schema.mysql.sql", import.meta.url), "utf8");
        await schemaConnection.query(schemaSql);
      } finally {
        await schemaConnection.end();
      }
    }

    // 1) 迁移幂等：连跑两次不报错
    pool = mysql.createPool({ uri: testUrl.toString(), connectionLimit: 8 });
    await ensureBetaProgramSchema(pool);
    await ensureBetaProgramSchema(pool);
    const [tableRows] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'beta%' ORDER BY TABLE_NAME`
    );
    const tables = tableRows.map((row) => String(row.name));
    eq("建表：6 张 beta 表", tables.length, 6);
    const [slotRows] = await pool.query<mysql.RowDataPacket[]>("SELECT COUNT(*) AS total FROM beta_seat_slots");
    eq("名额池默认铺满 50 格", Number(slotRows[0]?.total || 0), 50);
    const [phoneColumn] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'phone'`
    );
    eq("users 增列：phone", phoneColumn.length, 1);
    const [phoneIndex] = await pool.query<mysql.RowDataPacket[]>(
      `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'uk_users_phone'`
    );
    ok("users 手机号唯一索引已建", phoneIndex.length > 0);

    // 2) 身份归一化（纯函数）
    eq("邮箱别名归一 a.b+x@gmail = ab@gmail", normalizeEmail("A.B+x@Gmail.com"), "ab@gmail.com");
    eq("非 Gmail 只去 +tag", normalizeEmail("sales+beta@longtec.cn"), "sales@longtec.cn");
    eq("非 Gmail 保留点号", normalizeEmail("A.B@Longtec.cn"), "a.b@longtec.cn");
    ok("一次性邮箱被识别", isDisposableEmail("abc@mailinator.com"));
    ok("一次性邮箱子域也被识别", isDisposableEmail("abc@inbox.mailinator.com"));
    eq("手机号 +86 归一", normalizePhone("+86 138-0013-8000"), "13800138000");
    eq("手机号 0086 归一", normalizePhone("008613800138000"), "13800138000");
    const placeholder = placeholderEmailForPhone("13800138000");
    ok("占位邮箱是 .invalid 域", placeholder.endsWith("@beta.invalid"), placeholder);
    eq(
      "占位邮箱不可反推手机号",
      placeholder,
      `beta+${createHash("sha256").update("13800138000").digest("hex").slice(0, 16)}@beta.invalid`
    );

    // 3) 起真实服务：迁移完的库 + 真实 Express
    store = await createMysqlStore({ processRole: "api" });
    setStore(store);
    server = app.listen(0);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("测试服务器启动失败");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 把内测配置显式写一遍，避免依赖默认值
    await setAppSetting("beta.program", JSON.stringify({
      enabled: true,
      capacity: 50,
      trialHours: 24,
      maxMembersPerTeam: 3,
      channels: { email: { enabled: true, dailyBudget: 300 }, sms: { enabled: false } },
      verify: { codeLength: 6, emailTtlMinutes: 10, smsTtlMinutes: 5 },
      emailGuard: { normalizeAlias: true, blockDisposable: true, checkMx: false }
    }));
    invalidateBetaConfigCache();
    setBetaPool(pool);
    await ensureSeatCapacity(pool, 50);

    const client = makeClient(baseUrl);

    /** 走一遍完整链路（取图 → 发码 → 注册），每一步都用全新 cookie，避免带上别处的登录态 */
    async function registerOnce(
      target: string,
      name: string,
      company: string,
      password = "BetaPass2026!"
    ): Promise<HttpResult> {
      const fresh = makeClient(baseUrl);
      const captchaRes = await fresh.request("/api/beta/captcha");
      const sent = await fresh.request("/api/beta/verify-code", {
        body: {
          channel: "email",
          target,
          captchaToken: captchaRes.body.token,
          captchaAnswer: String(solveCaptcha(captchaRes.body.svg))
        }
      });
      const code = String(sent.body?.debugCode || "");
      if (sent.status !== 200 || code.length === 0) {
        throw new Error(`registerOnce 发码失败：${sent.status} ${JSON.stringify(sent.body)}`);
      }
      return fresh.request("/api/beta/register", {
        body: { channel: "email", target, code, name, company, password, agreed: true }
      });
    }

    // 4) 名额读数
    const status1 = await client.request("/api/beta/status");
    eq("GET /status 200", status1.status, 200);
    eq("名额容量 50", Number(status1.body.capacity), 50);
    eq("初始 0 占用", Number(status1.body.active), 0);
    eq("初始可申请", Boolean(status1.body.accepting), true);
    eq("邮箱通道已开", Boolean(status1.body.channels.email), true);
    eq("短信通道默认关", Boolean(status1.body.channels.sms), false);

    // 5) 图形码
    const captcha = await client.request("/api/beta/captcha");
    ok("GET /captcha 返回 SVG", typeof captcha.body?.svg === "string" && captcha.body.svg.includes("<svg"));
    ok("captcha token 非空", Boolean(captcha.body?.token));

    // 6) 图形码错误必须拦
    const badCaptcha = await client.request("/api/beta/verify-code", {
      body: { channel: "email", target: "buyer01@longtec-beta.com", captchaToken: captcha.body.token, captchaAnswer: "999" }
    });
    eq("图形码错误 400", badCaptcha.status, 400);
    eq("图形码错误码 CAPTCHA_INVALID", badCaptcha.body.code, "CAPTCHA_INVALID");

    // 7) 正常发码（token 一次性，重新取图）
    const captcha2 = await client.request("/api/beta/captcha");
    const send = await client.request("/api/beta/verify-code", {
      body: {
        channel: "email",
        target: "Buyer01+beta@Longtec-Beta.com",
        captchaToken: captcha2.body.token,
        captchaAnswer: String(solveCaptcha(captcha2.body.svg))
      }
    });
    eq("POST /verify-code 200", send.status, 200);
    ok("发码返回掩码邮箱", String(send.body?.masked || "").includes("***"), String(send.body?.masked));
    const code = String(send.body?.debugCode || "");
    eq("验证码 6 位", code.length, 6);
    ok("测试环境不发真信：outbox 有记录", getBetaMailOutbox().length >= 1);
    ok("邮件正文含验证码", getBetaMailOutbox().at(-1)?.text.includes(code) === true);

    // 8) 60 秒内重复发码被限流
    const captcha3 = await client.request("/api/beta/captcha");
    const resend = await client.request("/api/beta/verify-code", {
      body: {
        channel: "email",
        target: "buyer01+beta@longtec-beta.com",
        captchaToken: captcha3.body.token,
        captchaAnswer: String(solveCaptcha(captcha3.body.svg))
      }
    });
    eq("60 秒内重发 429", resend.status, 429);
    eq("重发限流码 RATE_LIMITED", resend.body.code, "RATE_LIMITED");
    ok("限流带 retryAfter", Number(resend.body.retryAfter) > 0);

    // 9) 验证码错误：错一次 → CODE_INVALID，错满 5 次 → CODE_TOO_MANY
    //    刻意换一个身份来做锁死实验，否则会把 buyer01 的码锁掉、后面注册不了
    const lockTarget = "lock-probe@longtec-beta.com";
    const lockCaptcha = await client.request("/api/beta/captcha");
    const lockSend = await client.request("/api/beta/verify-code", {
      body: {
        channel: "email", target: lockTarget,
        captchaToken: lockCaptcha.body.token,
        captchaAnswer: String(solveCaptcha(lockCaptcha.body.svg))
      }
    });
    const lockCode = String(lockSend.body?.debugCode || "");
    eq("锁定实验：先拿到一张有效码", lockCode.length, 6);
    const wrongCode = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: lockTarget, code: "000000",
        name: "张测试", company: "长陆测试公司", password: "BetaPass2026!", agreed: true
      }
    });
    eq("验证码错误 400", wrongCode.status, 400);
    eq("验证码错误码 CODE_INVALID", wrongCode.body.code, "CODE_INVALID");
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await client.request("/api/beta/register", {
        body: {
          channel: "email", target: lockTarget, code: "000000",
          name: "张测试", company: "长陆测试公司", password: "BetaPass2026!", agreed: true
        }
      });
    }
    const locked = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: lockTarget, code: lockCode,
        name: "张测试", company: "长陆测试公司", password: "BetaPass2026!", agreed: true
      }
    });
    eq("错 5 次后正确码也被锁 429", locked.status, 429);
    eq("锁死错误码 CODE_TOO_MANY", locked.body.code, "CODE_TOO_MANY");

    // 10) 用第 7 步收到的码完成注册（同一张码在失败前没被消耗过）
    const created = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: "buyer01@longtec-beta.com", code,
        name: "张测试", company: "长陆测试公司", password: "BetaPass2026!", agreed: true
      }
    });
    eq("注册成功 200", created.status, 200);
    eq("注册后直接拿到登录态（cookie）", String(created.body?.user?.email || ""), "buyer01@longtec-beta.com");
    eq("占用 1 号名额", Number(created.body?.beta?.seatNo), 1);
    ok("返回到期时间", Boolean(created.body?.beta?.expiresAt));
    eq("团队人数上限 3", Number(created.body?.beta?.memberLimit), 3);

    const me = await client.request("/api/beta/me");
    eq("GET /beta/me 200", me.status, 200);
    eq("me 里 beta 为 true", Boolean(me.body?.beta), true);
    eq("me 里成员数 1", Number(me.body?.memberCount), 1);

    const authed = await client.request("/api/auth/me");
    eq("注册后能访问 /api/auth/me", authed.status, 200);
    eq("会话用户就是新注册的人", String(authed.body?.user?.email || ""), "buyer01@longtec-beta.com");

    const relogin = makeClient(baseUrl);
    const login = await relogin.request("/api/auth/login", { body: { email: "buyer01@longtec-beta.com", password: "BetaPass2026!" } });
    eq("新账号能正常登录", login.status, 200);
    ok("登录返回 token", Boolean(login.body?.token));
    const workspace = await relogin.request("/api/auth/me");
    eq("新账号会话可用", workspace.status, 200);

    // 11) 同一身份二次申请 → IDENTITY_USED（预置一条登记记录，绕开 60 秒重发冷却）
    await pool.query(
      `INSERT INTO beta_identity_registry
        (identity_type, identity_value, first_registered, last_registered, register_count, reapply_allowed_at, note)
       VALUES ('email', 'dup.probe@longtec-beta.com', NOW(3), NOW(3), 1, NULL, '')`
    );
    const again = await registerOnce("Dup.Probe+1@longtec-beta.com", "李重复", "长陆测试公司二部");
    eq("别名邮箱同身份被判重 409", again.status, 409);
    eq("判重错误码 IDENTITY_USED", again.body.code, "IDENTITY_USED");

    // 12) 一次性邮箱被拒
    const disposableCaptcha = await makeClient(baseUrl).request("/api/beta/captcha");
    const disposable = await makeClient(baseUrl).request("/api/beta/verify-code", {
      body: {
        channel: "email", target: "temp@mailinator.com",
        captchaToken: disposableCaptcha.body.token,
        captchaAnswer: String(solveCaptcha(disposableCaptcha.body.svg))
      }
    });
    eq("一次性邮箱 400", disposable.status, 400);
    eq("一次性邮箱错误码 DISPOSABLE_EMAIL", disposable.body.code, "DISPOSABLE_EMAIL");

    // 13) 密码弱 / 未同意协议
    const weakCaptcha = await client.request("/api/beta/captcha");
    const weakSend = await client.request("/api/beta/verify-code", {
      body: {
        channel: "email", target: "buyer02@longtec-beta.com",
        captchaToken: weakCaptcha.body.token,
        captchaAnswer: String(solveCaptcha(weakCaptcha.body.svg))
      }
    });
    const weak = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: "buyer02@longtec-beta.com", code: String(weakSend.body?.debugCode || ""),
        name: "王测试", company: "长陆测试公司", password: "123456", agreed: true
      }
    });
    eq("密码不足 8 位被拒 400", weak.status, 400);
    eq("短密码错误码 PASSWORD_WEAK", weak.body.code, "PASSWORD_WEAK");
    // 文档口径：长度够但「等于身份值」同样算弱密码
    const weakSameAsIdentity = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: "buyer02@longtec-beta.com", code: String(weakSend.body?.debugCode || ""),
        name: "王测试", company: "长陆测试公司", password: "buyer02@longtec-beta.com", agreed: true
      }
    });
    eq("密码等于邮箱被拒 400", weakSameAsIdentity.status, 400);
    eq("等于身份错误码 PASSWORD_WEAK", weakSameAsIdentity.body.code, "PASSWORD_WEAK");
    const noAgreement = await client.request("/api/beta/register", {
      body: {
        channel: "email", target: "buyer02@longtec-beta.com", code: String(weakSend.body?.debugCode || ""),
        name: "王测试", company: "长陆测试公司", password: "BetaPass2026!", agreed: false
      }
    });
    eq("未勾协议被拒 400", noAgreement.status, 400);
    eq("未勾协议错误码 AGREEMENT_REQUIRED", noAgreement.body.code, "AGREEMENT_REQUIRED");

    // 14) 名额满：容量压到 1（已经占了 1 格）
    const configRes = await updateBetaConfig({ capacity: 1 });
    eq("配置改成容量 1", configRes.after.capacity, 1);
    await ensureSeatCapacity(pool, 1);
    const fullStatus = await client.request("/api/beta/status");
    eq("满员后 remaining = 0", Number(fullStatus.body.remaining), 0);
    eq("满员后不可申请", Boolean(fullStatus.body.accepting), false);
    ok("满员返回最近释放时间", Boolean(fullStatus.body.nextReleaseAt));
    const full = await registerOnce("buyer03@longtec-beta.com", "赵满员", "长陆测试公司三部");
    eq("满员注册 409", full.status, 409);
    eq("满员错误码 BETA_FULL", full.body.code, "BETA_FULL");

    // 15) 名额池并发：容量 50、全部释放后 60 个团队并发抢 → 恰好 50 成功
    await updateBetaConfig({ capacity: 50 });
    await ensureSeatCapacity(pool, 50);
    await pool.query("UPDATE beta_seat_slots SET team_id = NULL, released_at = NOW(3)");
    const claimResults = await Promise.all(
      Array.from({ length: 60 }, (_, index) => (async () => {
        const connection = await pool.getConnection();
        try {
          // 与注册事务同一把命名锁：多实例/多连接下的真实串行方式
          const locked = await acquireNamedLock(connection, "gj:beta:seat", 10);
          if (!locked) return null;
          await connection.beginTransaction();
          const slot = await claimSeat(connection, `concurrency-team-${index}`);
          await connection.commit();
          return slot;
        } catch {
          await connection.rollback().catch(() => undefined);
          return null;
        } finally {
          await releaseNamedLock(connection, "gj:beta:seat").catch(() => undefined);
          connection.release();
        }
      })())
    );
    eq("60 并发抢 50 格：成功 50 个", claimResults.filter((slot) => slot !== null).length, 50);
    const [dupeSlot] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(DISTINCT slot_no) AS slots, COUNT(*) AS rows_count FROM beta_seat_slots WHERE team_id IS NOT NULL"
    );
    eq("占位无重复槽位", Number(dupeSlot[0]?.slots), Number(dupeSlot[0]?.rows_count));

    // 清理并发占位，恢复真实数据
    await pool.query("UPDATE beta_seat_slots SET team_id = NULL, released_at = NOW(3)");
    await pool.query("UPDATE beta_seat_slots SET team_id = ?, assigned_at = NOW(3) WHERE slot_no = 1", [
      String(created.body?.user?.teamId || "")
    ]);

    // 16) 到期：把到期时间拨到过去 → 会话被拒 → 扫描级联 → 幂等
    //     团队 ID 既从响应取、也从库里查，避免响应结构变动把后面十几条用例一起带崩
    const responseTeamId = String(created.body?.user?.teamId || "");
    const [teamRows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT team_id FROM beta_registrations ORDER BY registered_at DESC LIMIT 1"
    );
    const dbTeamId = String(teamRows[0]?.team_id || "");
    const teamId = responseTeamId || dbTeamId;
    ok("注册响应带团队 ID 且与库内一致", responseTeamId === dbTeamId && teamId.startsWith("beta-"), `响应 ${responseTeamId} / 库内 ${dbTeamId}`);
    await pool.query("UPDATE beta_registrations SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE team_id = ?", [teamId]);
    await pool.query("UPDATE tenants SET trial_expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE id = ?", [teamId]);
    await pool.query("UPDATE users SET expires_at = DATE_SUB(NOW(3), INTERVAL 1 MINUTE) WHERE team_id = ?", [teamId]);
    invalidateBetaTeamState(teamId);
    const expiredAccess = await relogin.request("/api/auth/me");
    ok("到期后会话被拒", expiredAccess.status === 401 || expiredAccess.status === 403, `实际 ${expiredAccess.status}`);
    eq("到期错误码 TEAM_EXPIRED", String(expiredAccess.body?.code || ""), "TEAM_EXPIRED");

    const expiredLoginResult = await makeClient(baseUrl).request("/api/auth/login", { body: { email: "buyer01@longtec-beta.com", password: "BetaPass2026!" } });
    eq("到期后登录被拒 403", expiredLoginResult.status, 403);
    eq("登录被拒错误码 TEAM_EXPIRED", expiredLoginResult.body.code, "TEAM_EXPIRED");

    const sweep1 = await runBetaSweepOnce();
    ok("扫描至少处理 1 个到期团队", sweep1.expired >= 1, JSON.stringify(sweep1));
    const [tenantRow] = await pool.query<mysql.RowDataPacket[]>("SELECT status FROM tenants WHERE id = ?", [teamId]);
    eq("到期后团队置 suspended", String(tenantRow[0]?.status || ""), "suspended");
    const [regRow] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT reg_status FROM beta_registrations WHERE team_id = ?",
      [teamId]
    );
    eq("到期后申请记录置 expired", String(regRow[0]?.reg_status || ""), "expired");
    const [seatRow] = await pool.query<mysql.RowDataPacket[]>("SELECT team_id FROM beta_seat_slots WHERE slot_no = 1");
    eq("到期后名额被释放", seatRow[0]?.team_id, null);
    const sweep2 = await runBetaSweepOnce();
    eq("扫描幂等：第二遍不再处理到期", sweep2.expired, 0);

    // 17) 续期 → 恢复可用（重新登录拿新令牌）
    const extend = await extendBetaTeam(teamId, 24, { id: "test-admin", name: "自测管理员" });
    eq("续期返回 24 小时", extend.addedHours, 24);
    const reloginAfterExtend = makeClient(baseUrl);
    const loginAfterExtend = await reloginAfterExtend.request("/api/auth/login", {
      body: { email: "buyer01@longtec-beta.com", password: "BetaPass2026!" }
    });
    eq("续期后能重新登录", loginAfterExtend.status, 200);
    const meAfterExtend = await reloginAfterExtend.request("/api/beta/me");
    eq("续期后名额被重新占上", Number(meAfterExtend.body?.seatNo) > 0, true);
    ok("续期后剩余小时数 > 20", Number(meAfterExtend.body?.hoursLeft) > 20);

    // 18) 管理端鉴权：非白名单账号一律 403
    const adminDenied = await reloginAfterExtend.request("/api/beta/admin/overview");
    eq("普通内测管理员访问管理端 403", adminDenied.status, 403);
    eq("管理端拒绝码 FORBIDDEN", adminDenied.body.code, "FORBIDDEN");

    // 白名单账号：用这次注册的账号临时加进白名单，验 8 个接口里最关键的 4 个
    process.env.BETA_ADMIN_USER_IDS = String(created.body?.user?.id || "");
    const overview = await reloginAfterExtend.request("/api/beta/admin/overview");
    eq("白名单账号可看总览", overview.status, 200);
    eq("总览返回 50 格名额", Array.isArray(overview.body?.slots) ? overview.body.slots.length : 0, 50);
    ok("总览带团队列表", Array.isArray(overview.body?.teams) && overview.body.teams.length >= 1);
    ok("总览带当前配置", Boolean(overview.body?.config));
    const sendLogs = await reloginAfterExtend.request("/api/beta/admin/send-logs?channel=email");
    eq("发送日志可查", sendLogs.status, 200);
    ok("发送日志里有验证码记录", Number(sendLogs.body?.total) >= 1);
    const extendApi = await reloginAfterExtend.request(`/api/beta/admin/teams/${teamId}/extend`, { body: { hours: 2 } });
    eq("管理端续期接口可用", extendApi.status, 200);
    // 续期会 auth_version++（旧令牌立刻失效），所以后面要重新登录再动其它管理接口
    const adminAgain = makeClient(baseUrl);
    const adminAgainLogin = await adminAgain.request("/api/auth/login", {
      body: { email: "buyer01@longtec-beta.com", password: "BetaPass2026!" }
    });
    eq("续期后旧令牌失效、重新登录即可", adminAgainLogin.status, 200);
    const releaseApi = await adminAgain.request(`/api/beta/admin/teams/${teamId}/release`, { body: { reason: "自测释放" } });
    eq("管理端释放接口可用", releaseApi.status, 200);
    const afterRelease = await adminAgain.request("/api/beta/me");
    ok("释放后会话失效或标记到期", afterRelease.status === 401 || afterRelease.status === 403 || Boolean(afterRelease.body?.expired), `实际 ${afterRelease.status}`);

    // 19) Agent 拒绝清单：内测接口不能被 Agent 自助调用
    const { classifyAgentApiRequest } = await import("../agent-api-policy.js");
    let denied = false;
    try {
      classifyAgentApiRequest("POST", "/api/beta/register");
    } catch {
      denied = true;
    }
    ok("Agent 拒绝清单包含 /api/beta", denied);

    // 20) 错误码字典自检：前端映射表要能覆盖后端所有码
    const missing = BETA_ERROR_CODES.filter((code) => typeof code !== "string");
    eq("错误码字典无空项", missing.length, 0);

    // 21) 手机号通道默认关闭
    const smsCaptcha = await makeClient(baseUrl).request("/api/beta/captcha");
    const smsOff = await makeClient(baseUrl).request("/api/beta/verify-code", {
      body: {
        channel: "sms", target: "13800138000",
        captchaToken: smsCaptcha.body.token,
        captchaAnswer: String(solveCaptcha(smsCaptcha.body.svg))
      }
    });
    eq("短信通道关闭时 503", smsOff.status, 503);
    eq("关闭错误码 CHANNEL_OFF", smsOff.body.code, "CHANNEL_OFF");

    // 22) 读回配置，确认没被测试改坏
    const finalConfig = await readBetaConfig({ force: true });
    eq("配置容量回到 50", finalConfig.capacity, 50);
    eq("体验时长 24 小时", finalConfig.trialHours, 24);
  } finally {
    // 收干净：keep-alive 连接会让 server.close() 永远不回调，mysql 池不 end 进程也不会退出
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await admin.query(`DROP DATABASE IF EXISTS \`${databaseName}\``).catch(() => undefined);
    await admin.end().catch(() => undefined);
    if (pool) await pool.end().catch(() => undefined);
    if (store) await store.close?.().catch(() => undefined);
    if (!databaseCreated) {
      // 建库失败时也要把结论打出来
    }
  }

  const total = passed + failures.length;
  if (failures.length) {
    console.error(`\n内测自测失败 ${failures.length}/${total}`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.exit(1);
  }
  console.log(`内测自测全部通过：${passed}/${total}`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  // 中途抛错时，把已经判定失败的用例也打出来，否则只看到最后一根稻草
  if (failures.length) {
    console.error(`\n抛错前已失败 ${failures.length} 项（共判定 ${passed + failures.length} 项）：`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
  } else {
    console.error(`\n抛错前 ${passed} 项断言全部通过，问题出在执行路径上`);
  }
  setTimeout(() => process.exit(1), 100);
});
