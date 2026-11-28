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
import { extractJsonObject } from "../src/ai-model-runtime.js";
import { compareContactNames, mergeCompanyContacts, normalizeContactName, normalizeContactPhones, suspiciousConcatenatedPhone } from "../src/contact-engine.js";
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

interface RawPerson {
  company: string;
  name: string;
  title: string;
  email: string;
  phone: string;
  evidence: string;
  sourceUrl: string;
  source: "cli_acquisition" | "lfind";
  observedAt: string;
}

/** 原始来源里的具名联系人（AI 获客最终 JSON + Lfind 结果），用于拆分旧规则错误合并的记录 */
function rawPeople(aiTexts: Array<{ text: string; at: string }>, lfindTexts: Array<{ text: string; at: string }>) {
  const people: RawPerson[] = [];
  const push = (company: unknown, contact: Record<string, unknown>, source: RawPerson["source"], at: string) => {
    people.push({
      company: String(company || "").toLowerCase(),
      name: String(contact.name || "").trim(),
      title: String(contact.title || "").trim(),
      email: String(contact.email || "").trim().toLowerCase(),
      phone: String(contact.phone || "").trim(),
      evidence: String(contact.evidence || "").trim(),
      sourceUrl: String(contact.sourceUrl || "").trim(),
      source,
      observedAt: at
    });
  };
  for (const { text, at } of aiTexts) {
    const parsed = extractEngineJson(text) as { companies?: Array<{ company?: string; contacts?: Array<Record<string, unknown>> }> } | null;
    for (const company of parsed?.companies || []) for (const contact of company.contacts || []) push(company.company, contact, "cli_acquisition", at);
  }
  for (const { text, at } of lfindTexts) {
    let parsed: { opportunities?: Array<{ company?: string; contacts?: Array<Record<string, unknown>> }> } | null = null;
    try { parsed = extractJsonObject(text) as typeof parsed; } catch { parsed = null; }
    for (const op of parsed?.opportunities || []) for (const contact of op.contacts || []) push(op.company, contact, "lfind", at);
  }
  return people;
}

interface SplitRecord { from: string; alternateTitle: string; restored: string; source: string }

/**
 * 拆分旧规则错误合并的记录：某人的 alternateTitles 来自另一个原始来源记录，
 * 而按当前规则这两条不会合并（例如「Joseph Pehanick / President」吸收了「Joseph J. Pehanick / CEO」）。
 * 只依据原始来源重建被吸收的那个人（姓名、职位、来源、证据、原文联系方式），不删除任何信息。
 */
function splitWrongMerges(
  contacts: ExtractedWebsiteContact[],
  company: string,
  website: string,
  raws: RawPerson[],
  splits: SplitRecord[]
) {
  const companyKey = company.toLowerCase();
  const mine = raws.filter((raw) => raw.company && (companyKey.includes(raw.company) || raw.company.includes(companyKey.split(" ")[0]!)));
  const out: ExtractedWebsiteContact[] = [];
  for (const contact of contacts) {
    if (contact.kind !== "person" || !contact.alternateTitles?.length) { out.push(contact); continue; }
    let keep = contact;
    for (const alternate of contact.alternateTitles) {
      const source = mine.find((raw) => raw.title.toLowerCase() === alternate.toLowerCase()
        && compareContactNames(raw.name, contact.name) !== "different"
        && raw.name.toLowerCase() !== contact.name.toLowerCase());
      if (!source) continue;
      const restored: ExtractedWebsiteContact = {
        kind: "person",
        name: source.name,
        title: source.title,
        emails: source.email ? [source.email] : [],
        phones: source.phone ? [source.phone] : [],
        whatsapp: [],
        source: source.source,
        sourceLabel: source.source === "lfind" ? "Lfind" : "本机 CLI 获客",
        observedAt: source.observedAt,
        reasonCodes: ["RESTORED_FROM_WRONG_MERGE"],
        ...(source.evidence ? { evidenceQuote: source.evidence } : {}),
        evidenceUrl: source.sourceUrl || website,
        ...(source.sourceUrl ? {} : { evidenceUrlFallback: true })
      };
      // 模拟：按当前规则，这个原始来源记录会不会并入当前记录？会 → 不是错误合并，保持不动。
      // 旧数据没有记录吸收过的姓名写法：用原始来源里与主职位相同的姓名写法补齐（如 Joseph M. Pehanick / President）
      const variants = mine.filter((raw) => raw.title.toLowerCase() === keep.title.toLowerCase()
        && compareContactNames(raw.name, keep.name) !== "different").map((raw) => raw.name);
      const core = {
        ...keep,
        alternateTitles: (keep.alternateTitles || []).filter((title) => title !== alternate),
        nameVariants: [...new Set([...(keep.nameVariants || []), ...variants])].filter((name) => name !== keep.name)
      };
      const simulated = mergeCompanyContacts([core], [restored], { companyWebsite: website, companyName: company }).contacts
        .filter((item) => item.kind === "person");
      if (simulated.length < 2) continue;
      keep = core;
      out.push(restored);
      splits.push({ from: `${contact.name}（${contact.title}）`, alternateTitle: alternate, restored: `${source.name}（${source.title}）`, source: source.source });
    }
    out.push(keep);
  }
  return out;
}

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
  const [aiRows] = await connection.query(
    "SELECT t.result_text, t.finished_at FROM ai_engine_jobs j JOIN integration_local_runner_tasks t ON t.id = j.cli_task_id WHERE j.kind = 'search'"
  ) as unknown as [Array<{ result_text: string | null; finished_at: Date | null }>];
  const [lfindRows] = await connection.query(
    "SELECT result_text, finished_at FROM integration_local_runner_tasks WHERE prompt_text LIKE '%$lfind%' AND task_status = 'succeeded'"
  ) as unknown as [Array<{ result_text: string | null; finished_at: Date | null }>];
  const toText = (rows: Array<{ result_text: string | null; finished_at: Date | null }>) =>
    rows.map((row) => ({ text: row.result_text || "", at: row.finished_at ? new Date(row.finished_at).toISOString() : "" }));
  const raws = rawPeople(toText(aiRows), toText(lfindRows));
  void extractAcquisitionFindings;

  const [rows] = await connection.query(
    "SELECT id, company, website, source, source_label, source_evidence_json, extracted_contacts_json FROM website_opportunities"
  ) as unknown as [Array<{ id: string; company: string; website: string; source: string; source_label: string; source_evidence_json: unknown; extracted_contacts_json: unknown }>];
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
    const splits: SplitRecord[] = [];
    const splitInput = splitWrongMerges(repairedInput, row.company, row.website, raws, splits);
    const after = mergeCompanyContacts(splitInput, [], { companyWebsite: row.website, companyName: row.company }).contacts;
    // 来源标签还原：CLI 获客创建的候选（id 前缀 web_cli_）被后来的入口改写了 source，且来源证据里确有 cli_acquisition
    const evidence = (typeof row.source_evidence_json === "string" ? JSON.parse(row.source_evidence_json || "[]") : row.source_evidence_json || []) as Array<{ providerId?: string }>;
    const sourceFix = row.id.startsWith("web_cli_") && row.source !== "cli_acquisition"
      && evidence.some((item) => item.providerId === "cli_acquisition")
      ? { from: { source: row.source, sourceLabel: row.source_label }, to: { source: "cli_acquisition", sourceLabel: "本机 CLI 获客" } }
      : null;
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
      splits,
      changes,
      // MySQL 会重排 JSON 对象的键顺序：按规范化（键排序、去掉 undefined）后的内容比较
      unchanged: canonicalJson(before) === canonicalJson(after) && !sourceFix,
      contactsUnchanged: canonicalJson(before) === canonicalJson(after),
      sourceFix,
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
    for (const split of (item.splits as SplitRecord[])) console.log(`   ✂ 拆分错误合并：${split.from} 的另存职位「${split.alternateTitle}」→ 恢复为独立联系人 ${split.restored}（来源 ${split.source}）`);
    console.log(`  电话还原 ${(item.phoneRepairs as PhoneRepair[]).length} 个；拆分 ${(item.splits as SplitRecord[]).length} 条；字段变化 ${(item.changes as unknown[]).length} 人；${item.sourceFix ? `来源标签还原 ${JSON.stringify(item.sourceFix)}；` : ""}${item.unchanged ? "无变化" : "有变化"}`);
    for (const change of (item.changes as Array<{ name: string; change: string }>)) console.log(`   - ${change.name}: ${change.change}`);
  }
  console.log(`\n其它候选中疑似拼接号码（仅报告，不修改）：${scanOthers.length ? JSON.stringify(scanOthers) : "无"}`);

  if (apply) {
    let updated = 0;
    for (const item of report) {
      if (item.unchanged) continue;
      if (item.sourceFix) {
        const fix = item.sourceFix as { from: { source: string }; to: { source: string; sourceLabel: string } };
        const [sourceResult] = await connection.query(
          "UPDATE website_opportunities SET source = ?, source_label = ? WHERE id = ? AND source = ?",
          [fix.to.source, fix.to.sourceLabel, item.id, fix.from.source]
        ) as unknown as [{ affectedRows: number }];
        if (sourceResult.affectedRows !== 1) throw new Error(`乐观锁失败：${item.company} 的来源在预览后被修改`);
      }
      if (item.contactsUnchanged) { updated += 1; continue; }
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
