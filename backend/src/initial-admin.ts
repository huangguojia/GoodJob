/**
 * 首次部署的管理员凭据——只放服务器文件，不再写死在代码里。
 *
 * 为什么要有这个文件：
 * 之前内置超管的口令是源码常量，构建产物、分发压缩包、公开仓库里都能读到，
 * 同一串口令在所有部署上通用。现在改成「首次启动生成随机口令 → 落到服务器文件」，
 * 账号仍然自动可用（不会锁死在新装的机器外面），但口令只存在那台机器上。
 *
 * 文件位置：`GOODJOB_INITIAL_ADMIN_FILE`；未配置时落在数据目录
 * （`GOODJOB_DATA_DIR` 或 `~/.goodjob-crm`）下的 `initial-admin.json`，权限 0600。
 *
 * 文件格式：JSON `{ "email", "password", "name"?, "teamId"? }`，
 * 也接受 `EMAIL=... / PASSWORD=...` 的逐行写法，方便手写。
 */
import { randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface InitialAdminCredential {
  email: string;
  password: string;
  name: string;
  teamId: string;
}

export interface InitialAdminFile {
  /** 文件里可用的凭据；文件不存在、或只有账号没有口令时为 null */
  credential: InitialAdminCredential | null;
  path: string;
  /** true 表示这次运行刚生成（首次部署） */
  generated: boolean;
  note?: string;
}

const GENERATED_PASSWORD_LENGTH = 20;
const MIN_PASSWORD_LENGTH = 8;
const DEFAULT_EMAIL = "admin@goodjob.com";
const DEFAULT_NAME = "Super Admin";
const DEFAULT_TEAM = "europe";
/** 去掉易混字符（0/O、1/l/I），避免口头传达或抄写时出错 */
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%^*_-+=";

/** 历史版本里写死在源码、且已进过公开仓库的口令；命中即视为已泄露。 */
export const LEAKED_DEFAULT_PASSWORDS = ["969940360Dx", "goodjob123"] as const;

export function initialAdminFilePath(): string {
  const configured = process.env.GOODJOB_INITIAL_ADMIN_FILE?.trim();
  if (configured) return resolve(configured);
  const dataDir = process.env.GOODJOB_DATA_DIR?.trim() || join(homedir(), ".goodjob-crm");
  return join(dataDir, "initial-admin.json");
}

function randomPassword(length = GENERATED_PASSWORD_LENGTH): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += PASSWORD_ALPHABET[randomInt(0, PASSWORD_ALPHABET.length)];
  }
  return value;
}

function pick(record: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function parseCredentialFile(raw: string, path: string): InitialAdminCredential | null {
  const text = raw.trim();
  if (!text) return null;
  let record: Record<string, string> = {};
  if (text.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`初始管理员凭据文件不是合法 JSON：${path}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`初始管理员凭据文件应为 JSON 对象：${path}`);
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") record[key.toLowerCase()] = value;
    }
  } else {
    for (const line of text.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const matched = /^([A-Za-z_]+)\s*[=:]\s*(.+)$/u.exec(trimmed);
      if (matched) record[matched[1].toLowerCase()] = matched[2].trim();
    }
  }
  const email = pick(record, "email").toLowerCase();
  const password = pick(record, "password");
  if (!email && !password) return null;
  if (!email || !email.includes("@")) {
    throw new Error(`初始管理员凭据文件缺少合法 email（${path}）`);
  }
  if (password && password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`初始管理员口令至少 ${MIN_PASSWORD_LENGTH} 位（${path}）`);
  }
  return {
    email,
    password,
    name: pick(record, "name") || DEFAULT_NAME,
    teamId: pick(record, "teamid", "team_id", "team") || DEFAULT_TEAM
  };
}

function writeCredentialFile(path: string, payload: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows 没有 POSIX 权限位，忽略
  }
}

/**
 * 读取凭据文件；`create` 为真且文件不存在时生成随机口令并落盘。
 *
 * 只在「账号还没有自定义口令」时才该调用 create，否则会生成一份和真实口令
 * 不一致的文件——`ensureInitialAdmin` 已经在 DB 侧处理这个分支。
 */
export function resolveInitialAdmin(options: { create?: boolean } = {}): InitialAdminFile {
  const path = initialAdminFilePath();
  if (existsSync(path)) {
    const credential = parseCredentialFile(readFileSync(path, "utf8"), path);
    return {
      credential,
      path,
      generated: false,
      note: credential?.password ? undefined : "凭据文件里没有 password，本机一键登录已关闭"
    };
  }
  if (!options.create) {
    return { credential: null, path, generated: false, note: "凭据文件不存在" };
  }
  const email = (
    process.env.INITIAL_ADMIN_EMAIL
    || process.env.GOODJOB_LOCAL_LOGIN_EMAIL
    || DEFAULT_EMAIL
  ).trim().toLowerCase();
  const credential: InitialAdminCredential = {
    email,
    password: randomPassword(),
    name: process.env.INITIAL_ADMIN_NAME?.trim() || DEFAULT_NAME,
    teamId: DEFAULT_TEAM
  };
  writeCredentialFile(path, {
    ...credential,
    createdAt: new Date().toISOString(),
    note: "首次部署自动生成。改密后本文件不会自动更新；确认记住新口令后可删除本文件。"
  });
  return { credential, path, generated: true };
}

/** 账号已有自定义口令时，把文件里的 password 摘掉，避免文件与真实口令不一致误导人。 */
export function stripPasswordFromFile(path: string, email: string, note: string): void {
  writeCredentialFile(path, {
    email,
    name: DEFAULT_NAME,
    teamId: DEFAULT_TEAM,
    password: undefined,
    createdAt: new Date().toISOString(),
    note
  });
}
