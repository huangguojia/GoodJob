/**
 * 历史联系人修复（2026-11-28）：用统一多联系人引擎重算旧记录。
 *
 * 用法（在 backend 目录）：
 *   npx tsx scripts/repair-contact-history.ts                 # 预览（默认，只读）
 *   npx tsx scripts/repair-contact-history.ts --apply         # 应用（先自行备份数据库，并停止 CRM 服务）
 *   --companies "CFI Tire Service,Detroit Wheel and Tire"     # 只处理这些公司（默认即此两家）
 *
 * 安全约束：
 * - 只连接 .env.development.local 的 development 档；其它档位直接拒绝。
 * - 电话只在能从原始 AI 输出（ai_engine_jobs → runner 任务原文）逐一还原时才改：
 *   旧代码把「248-545-8862 x368」拼成「2485458862368」，原文里有对应原始写法才替换；
 *   还原不了的号码保留原值，由引擎标记 PHONE_FORMAT_REVIEW_NEEDED 待人工核查。
 * - 不删除任何联系人；重复记录按统一规则合并，不确定的标记待核查。
 * - 每次运行把修复前/后完整 JSON 写入 backups/repair/，应用时用乐观锁（内容未变才写）。
 * - 幂等：重复运行，第二次没有任何变更。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import mysql from "mysql2/promise";
import { extractAcquisitionFindings, extractEngineJson } from "../src/ai-engine-prompts.js";
import { mergeCompanyContacts, normalizeContactName, normalizeContactPhones, suspiciousConcatenatedPhone } from "../src/contact-engine.js";
import type { ExtractedWebsiteContact } from "../src/types.js";

const projectRoot = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const companiesArg = args[args.indexOf("--companies") + 1];
const targets = (args.includes("--companies") && companiesArg ? companiesArg : "CFI Tire Service,Detroit Wheel and Tire")
  .split(",").map((item) => item.trim()).filter(Boolean);

function parseEnv(path: string) {
  return Object.fromEntries(readFileSync(path, "utf8").split(/\r?\n/u)
    .filter((line) => /^[A-Z_]+=/u.test(line))
    .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).replace(/^["']|["']$/gu, "")]));
}

const env = parseEnv(resolve(projectRoot, ".env.development.local"));
if (env.APP_DATABASE_PROFILE !== "development") {
  console.error("拒绝执行：只允许修复 development 档数据库");
  process.exit(2);
}

/** 旧代码的电话规范化：把全部数字拼在一起（分机也拼进去） */
function legacyPhone(raw: string) {
  const text = String(raw || "").trim();
  const digits = text.replace(/\D/gu, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return text.startsWith("+") ? `+${digits}` : digits;
}

type RawContact = { name?: string; phone?: unknown; phones?: unknown; tel?: unknown; telephone?: unknown; mobile?: unknown };

/** 从原始 AI 输出收集：公司 → 姓名 → 原始电话写法（逐字，不经旧规范化） */
function rawPhoneIndex(texts: string[]) {
  const index = new Map<string, Map<string, string[]>>();
  const add = (company: string, contact: RawContact) => {
    const name = normalizeContactName(String(contact.name || ""));
    if (!company || !name) return;
    const values = [contact.phone, contact.phones, contact.tel, contact.telephone, contact.mobile]
      .flatMap((value) => Array.isArray(value) ? value : value ? [value] : [])
      .map((value) => String(value));
    if (!values.length) return;
    const byName = index.get(company) || new Map<string, string[]>();
    byName.set(name, [...new Set([...(byName.get(name) || []), ...values])]);
    index.set(company, byName);
  };
  for (const text of texts) {
    const parsed = extractEngineJson(text) as { companies?: Array<{ company?: string; contacts?: RawContact[] }> } | null;
    for (const company of parsed?.companies || []) {
      for (const contact of company.contacts || []) add(String(company.company || "").toLowerCase(), contact);
    }
    for (const line of text.split("\n")) {
      const match = line.match(/@@FOUND@@\s*(\{.+\})/u);
      if (!match) continue;
      try {
        const record = JSON.parse(match[1]!) as { company?: string; contacts?: RawContact[] };
        for (const contact of record.contacts || []) add(String(record.company || "").toLowerCase(), contact);
      } catch { /* 单行脏数据跳过 */ }
    }
  }
  return index;
}

interface PhoneRepair { name: string; from: string; to: string[]; raw: string }

/**
 * 电话还原（只依据原始 AI 输出）：
 * - 旧代码拼接出的号码（如 2485458862368）能在原文里找到对应写法 → 换回原文，交给统一电话解析器拆分；
 * - 旧代码因整串过长而整段丢弃的号码（「x315; Direct: ...」）→ 从原文补回，避免丢失真实联系方式；
 * - 找不到原文对应的号码一律原样保留。
 * 只对来自 CLI 获客的联系人做，因为原文只能证明 CLI 那次返回过什么。
 */
function repairPhones(contact: ExtractedWebsiteContact, rawValues: string[] | undefined, repairs: PhoneRepair[]) {
  const fromCli = contact.source === "cli_acquisition"
    || (contact.corroboratedSources || []).some((item) => item.sourceId === "cli_acquisition");
  if (!fromCli || !rawValues?.length) return contact;
  const legacyToRaw = new Map<string, string>();
  const dropped: string[] = [];
  for (const raw of rawValues) {
    const legacy = legacyPhone(raw);
    if (legacy) legacyToRaw.set(legacy, raw);
    else if (normalizeContactPhones([raw]).length) dropped.push(raw);
  }
  let changed = false;
  const phones = contact.phones.flatMap((phone) => {
    const raw = legacyToRaw.get(phone);
    if (!raw) return [phone];
    const parsed = normalizeContactPhones([raw]);
    if (parsed.join("|") === phone) return [phone];
    changed = true;
    repairs.push({ name: contact.name, from: phone, to: parsed, raw });
    return [raw];
  });
  for (const raw of dropped) {
    const parsed = normalizeContactPhones([raw]);
    if (parsed.every((value) => phones.includes(value))) continue;
    changed = true;
    repairs.push({ name: contact.name, from: "（旧代码整段丢弃）", to: parsed, raw });
    phones.push(raw);
  }
  return changed ? { ...contact, phones } : contact;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const summarize = (contacts: ExtractedWebsiteContact[]) => {
  const people = contacts.filter((item) => item.kind === "person");
  const stage = (value: string) => people.filter((item) => item.stage === value).length;
  return {
    total: contacts.length,
    people: people.length,
    recommended: stage("recommended"),
    verified: stage("verified"),
    discovered: stage("discovered"),
    noStage: people.filter((item) => !item.stage).length,
    suspiciousPhones: contacts.reduce((sum, item) => sum + item.phones.filter(suspiciousConcatenatedPhone).length, 0),
    reviewNeeded: contacts.filter((item) => (item.engineReasons || []).some((code) => code.endsWith("_REVIEW_NEEDED"))).length
  };
};

const connection = await mysql.createConnection(env.DATABASE_URL!);
try {
  const [jobs] = await connection.query(
    "SELECT t.result_text FROM ai_engine_jobs j JOIN integration_local_runner_tasks t ON t.id = j.cli_task_id WHERE j.kind = 'search'"
  ) as unknown as [Array<{ result_text: string | null }>];
  const [events] = await connection.query(
    "SELECT e.message FROM integration_local_runner_task_events e JOIN ai_engine_jobs j ON j.cli_task_id = e.task_id WHERE j.kind = 'search' AND e.message LIKE '%@@FOUND@@%'"
  ) as unknown as [Array<{ message: string }>];
  const phoneIndex = rawPhoneIndex([...jobs.map((row) => row.result_text || ""), ...events.map((row) => row.message || "")]);
  void extractAcquisitionFindings;

  const [rows] = await connection.query(
    "SELECT id, company, website, extracted_contacts_json FROM website_opportunities"
  ) as unknown as [Array<{ id: string; company: string; website: string; extracted_contacts_json: unknown }>];
  const parse = (value: unknown): ExtractedWebsiteContact[] => {
    if (!value) return [];
    if (typeof value === "string") return JSON.parse(value) as ExtractedWebsiteContact[];
    return value as ExtractedWebsiteContact[];
  };

  const report: Array<Record<string, unknown>> = [];
  const scanOthers: Array<{ company: string; suspiciousPhones: number }> = [];
  for (const row of rows) {
    const before = parse(row.extracted_contacts_json);
    const isTarget = targets.some((target) => row.company.toLowerCase().includes(target.toLowerCase()));
    if (!isTarget) {
      const suspicious = summarize(before).suspiciousPhones;
      if (suspicious) scanOthers.push({ company: row.company, suspiciousPhones: suspicious });
      continue;
    }
    const companyKey = [...phoneIndex.keys()].find((key) => key === row.company.toLowerCase())
      || [...phoneIndex.keys()].find((key) => row.company.toLowerCase().includes(key) || key.includes(row.company.toLowerCase()));
    const rawByName = companyKey ? phoneIndex.get(companyKey) : undefined;
    const phoneRepairs: PhoneRepair[] = [];
    const repairedInput = before.map((contact) =>
      repairPhones(contact, rawByName?.get(normalizeContactName(contact.name)), phoneRepairs));
    const after = mergeCompanyContacts(repairedInput, [], { companyWebsite: row.website }).contacts;
    const byName = (list: ExtractedWebsiteContact[]) => new Map(list.map((item) => [`${item.kind}|${normalizeContactName(item.name)}|${item.title}`, item]));
    const beforeMap = byName(before);
    const changes = after.flatMap((item) => {
      const old = beforeMap.get(`${item.kind}|${normalizeContactName(item.name)}|${item.title}`);
      if (!old) return [{ name: item.name, change: "merged/renamed" }];
      const diff: string[] = [];
      if (old.stage !== item.stage) diff.push(`stage ${old.stage || "-"} → ${item.stage || "-"}`);
      if ((old.roles || []).join("+") !== (item.roles || []).join("+")) diff.push(`roles ${(old.roles || []).join("+") || "-"} → ${(item.roles || []).join("+") || "-"}`);
      if ((old.buyingRoles || []).join("+") !== (item.buyingRoles || []).join("+")) diff.push(`buyingRoles ${(old.buyingRoles || []).join("+") || "-"} → ${(item.buyingRoles || []).join("+") || "-"}`);
      if (old.phones.join("|") !== item.phones.join("|")) diff.push(`phones ${old.phones.join(", ") || "-"} → ${item.phones.join(", ") || "-"}`);
      if ((old.engineReasons || []).join() !== (item.engineReasons || []).join()) {
        const review = (item.engineReasons || []).filter((code) => code.endsWith("_REVIEW_NEEDED") || code === "PHONE_SHARED_SWITCHBOARD");
        if (review.length) diff.push(`flags ${review.join("+")}`);
      }
      return diff.length ? [{ name: item.name, change: diff.join("；") }] : [];
    });
    report.push({
      id: row.id,
      company: row.company,
      rawSourceFound: Boolean(rawByName),
      before: summarize(before),
      after: summarize(after),
      phoneRepairs,
      changes,
      // MySQL 会重排 JSON 对象的键顺序：按规范化（键排序、去掉 undefined）后的内容比较
      unchanged: canonicalJson(before) === canonicalJson(after),
      beforeJson: before,
      afterJson: after
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const outDir = resolve(projectRoot, "backups/repair");
  mkdirSync(outDir, { recursive: true });
  const file = resolve(outDir, `${stamp}-${apply ? "apply" : "preview"}.json`);
  writeFileSync(file, JSON.stringify({ apply, targets, report, otherCandidatesWithSuspiciousPhones: scanOthers }, null, 2));

  for (const item of report) {
    console.log(`\n■ ${item.company}（${item.id}）原始 AI 输出：${item.rawSourceFound ? "已找到" : "未找到"}`);
    console.log("  修复前", JSON.stringify(item.before));
    console.log("  修复后", JSON.stringify(item.after));
    console.log(`  电话还原 ${(item.phoneRepairs as PhoneRepair[]).length} 个；字段变化 ${(item.changes as unknown[]).length} 人；${item.unchanged ? "无变化" : "有变化"}`);
    for (const change of (item.changes as Array<{ name: string; change: string }>)) console.log(`   - ${change.name}: ${change.change}`);
  }
  console.log(`\n其它候选中疑似拼接号码（仅报告，不修改）：${scanOthers.length ? JSON.stringify(scanOthers) : "无"}`);

  if (apply) {
    let updated = 0;
    for (const item of report) {
      if (item.unchanged) continue;
      const [result] = await connection.query(
        "UPDATE website_opportunities SET extracted_contacts_json = ? WHERE id = ? AND JSON_CONTAINS(extracted_contacts_json, CAST(? AS JSON)) AND JSON_LENGTH(extracted_contacts_json) = ?",
        [JSON.stringify(item.afterJson), item.id, JSON.stringify(item.beforeJson), (item.beforeJson as unknown[]).length]
      ) as unknown as [{ affectedRows: number }];
      if (result.affectedRows !== 1) throw new Error(`乐观锁失败：${item.company} 在预览后被修改，已停止（之前的更新已生效，可重新预览后再应用）`);
      updated += 1;
    }
    console.log(`\n已应用：更新 ${updated} 条候选。前后完整 JSON：${file}`);
  } else {
    console.log(`\n预览完成（未写库）。报告：${file}`);
  }
} finally {
  await connection.end();
}
