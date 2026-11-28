/**
 * 五轮来源逐人核对（只读）：三轮 AI Prospecting + 两轮 Lfind 的原始结果 → 最终数据库记录。
 * 用法（backend 目录）：npx tsx scripts/audit-five-runs.ts <输出 JSON 路径>
 *
 * 每条来源联系人归入：MATCHED / MERGED_WITH_CHANGES / MISSING / NEEDS_REVIEW / INVALID_SOURCE_DATA。
 * 原始结果用后端同一个解析器（extractJsonObject）读取，不另写解析逻辑。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import mysql from "mysql2/promise";
import { extractJsonObject } from "../src/ai-model-runtime.js";
import { extractEngineJson, isPlaceholderContactName, normalizeAcquisitionContactEmail } from "../src/ai-engine-prompts.js";
import { compareContactNames, contactTitleText, normalizeContactPhones } from "../src/contact-engine.js";
import type { ExtractedWebsiteContact } from "../src/types.js";

const projectRoot = resolve(import.meta.dirname, "../..");
const outFile = process.argv[2] || resolve(projectRoot, "backups/five-run-audit.json");
const env = Object.fromEntries(readFileSync(resolve(projectRoot, ".env.development.local"), "utf8").split(/\r?\n/u)
  .filter((line) => /^[A-Z_]+=/u.test(line)).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));

const RUNS = [
  { label: "AI-1", kind: "ai", id: "aej_ee2bc70a-40d2-4407-8e96-51f42ca47f8b" },
  { label: "AI-2", kind: "ai", id: "aej_3c704319-4a6d-4641-b6d4-20ce1e07a0e9" },
  { label: "AI-3", kind: "ai", id: "aej_35717cfb-fdb8-4b8d-9873-dad49b55f2fd" },
  { label: "Lfind-1", kind: "lfind", id: "lrt_06a0fd46-d1b5-4a8b-8d59-a7611b380997" },
  { label: "Lfind-2", kind: "lfind", id: "lrt_072b301c-fc74-4508-a0ce-55e5b44d43de" }
] as const;
const COMPANIES = ["McCarthy Tire Service", "Bauer Built", "East Bay Tire"];

type RawContact = Record<string, unknown>;
type Status = "MATCHED" | "MERGED_WITH_CHANGES" | "MISSING" | "NEEDS_REVIEW" | "INVALID_SOURCE_DATA";

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown) => (Array.isArray(value) ? value : value ? [value] : []).map(text).filter(Boolean);

const connection = await mysql.createConnection(env.DATABASE_URL!);
try {
  const sourceRuns: Array<{ run: string; company: string; contact: RawContact }> = [];
  const runStatus: Array<{ run: string; taskStatus: string; parsed: boolean; companies: number; contacts: number; note: string }> = [];
  for (const run of RUNS) {
    const [rows] = await connection.query(run.kind === "ai"
      ? "SELECT t.task_status, t.result_text FROM ai_engine_jobs j JOIN integration_local_runner_tasks t ON t.id = j.cli_task_id WHERE j.id = ?"
      : "SELECT task_status, result_text FROM integration_local_runner_tasks WHERE id = ?", [run.id]) as unknown as [Array<{ task_status: string; result_text: string }>];
    const row = rows[0];
    if (!row) { runStatus.push({ run: run.label, taskStatus: "NOT_FOUND", parsed: false, companies: 0, contacts: 0, note: "原始结果不存在" }); continue; }
    let parsed: Record<string, unknown> | null = null;
    // AI 获客结果 = @@FOUND@@ 流式行 + 最终 JSON：用后端 AI 引擎同一个解析器；Lfind 用 Lfind 同步同一个解析器
    try { parsed = run.kind === "ai" ? extractEngineJson(row.result_text || "") : extractJsonObject(row.result_text || ""); } catch { parsed = null; }
    const companies = (run.kind === "ai" ? parsed?.companies : parsed?.opportunities) as Array<Record<string, unknown>> | undefined;
    let count = 0;
    for (const company of companies || []) {
      for (const contact of (company.contacts as RawContact[] | undefined) || []) {
        sourceRuns.push({ run: run.label, company: text(company.company), contact });
        count += 1;
      }
    }
    runStatus.push({ run: run.label, taskStatus: row.task_status, parsed: Boolean(companies), companies: companies?.length || 0, contacts: count, note: companies ? "" : "原始结果无法解析" });
  }

  const [candidateRows] = await connection.query(
    "SELECT id, company, source, source_evidence_json, extracted_contacts_json FROM website_opportunities"
  ) as unknown as [Array<{ id: string; company: string; source: string; source_evidence_json: unknown; extracted_contacts_json: unknown }>];
  const parseJson = <T>(value: unknown, fallback: T): T => (typeof value === "string" ? JSON.parse(value || "null") ?? fallback : (value as T) ?? fallback);

  const rows: Array<Record<string, unknown>> = [];
  const companySummaries: Array<Record<string, unknown>> = [];
  for (const companyName of COMPANIES) {
    const candidate = candidateRows.find((row) => row.company.toLowerCase().includes(companyName.toLowerCase()));
    if (!candidate) { companySummaries.push({ company: companyName, error: "候选不存在" }); continue; }
    const contacts = parseJson<ExtractedWebsiteContact[]>(candidate.extracted_contacts_json, []);
    const people = contacts.map((contact, index) => ({ contact, index })).filter(({ contact }) => contact.kind === "person");
    const channels = contacts.filter((contact) => contact.kind !== "person");
    const companyPhones = new Set(channels.flatMap((contact) => contact.phones));
    const companyEmails = new Set(channels.flatMap((contact) => contact.emails));
    const evidence = parseJson<Array<{ providerId: string }>>(candidate.source_evidence_json, []);
    const mine = sourceRuns.filter((item) => item.company.toLowerCase().includes(companyName.split(" ")[0]!.toLowerCase()));

    for (const item of mine) {
      const raw = item.contact;
      const name = text(raw.name);
      const title = text(raw.title);
      const rawEmails = list(raw.email ?? raw.emails).map((value) => value.toLowerCase());
      const rawPhones = normalizeContactPhones(list(raw.phone ?? raw.phones));
      const rawLinkedin = list(raw.linkedin ?? raw.linkedIn ?? raw.linkedinUrl);
      const base = { run: item.run, company: candidate.company, sourceName: name, sourceTitle: title, sourceEmails: rawEmails, sourcePhones: rawPhones, sourceLinkedin: rawLinkedin };
      if (!name || isPlaceholderContactName(name)) {
        rows.push({ ...base, status: "INVALID_SOURCE_DATA" as Status, reason: "姓名缺失或为信箱/部门标签" });
        continue;
      }
      const hits = people.filter(({ contact }) => compareContactNames(contact.name, name) !== "different");
      if (!hits.length) {
        rows.push({ ...base, status: "MISSING" as Status, reason: "最终数据库找不到此人" });
        continue;
      }
      // 优先选：姓名完全一致 → 职位相容 → 第一条
      const exact = hits.find(({ contact }) => contact.name.trim().toLowerCase() === name.toLowerCase()
        && contactTitleText(contact).toLowerCase() === title.toLowerCase())
        || hits.find(({ contact }) => contactTitleText(contact).toLowerCase() === title.toLowerCase()
          || (contact.alternateTitles || []).some((alt) => alt.toLowerCase() === title.toLowerCase()))
        || hits[0]!;
      const target = exact.contact;
      const changes: string[] = [];
      const problems: string[] = [];
      if (target.name.trim() !== name) changes.push(`姓名写法 ${name} → ${target.name}`);
      if (title && contactTitleText(target).toLowerCase() !== title.toLowerCase()) {
        if ((target.alternateTitles || []).some((alt) => alt.toLowerCase() === title.toLowerCase())) changes.push(`职位另存为 alternateTitles（主职位 ${target.title}）`);
        else changes.push(`职位 ${title} → ${target.title}`);
      }
      for (const email of rawEmails) {
        if (target.emails.includes(email)) continue;
        if (!normalizeAcquisitionContactEmail(email) && companyEmails.has(email)) changes.push(`公共信箱 ${email} 移到公司渠道`);
        else if (people.some(({ contact }) => contact.emails.includes(email))) problems.push(`邮箱错配 ${email}（挂在其他人名下）`);
        else problems.push(`邮箱丢失 ${email}`);
      }
      for (const phone of rawPhones) {
        if (target.phones.includes(phone)) continue;
        if (companyPhones.has(phone)) changes.push(`号码 ${phone} 在公司渠道`);
        else problems.push(`电话丢失 ${phone}`);
      }
      const review = (target.engineReasons || []).filter((code) => code.endsWith("_REVIEW_NEEDED"));
      const ambiguous = hits.length > 1 && !hits.some(({ contact }) => compareContactNames(contact.name, name) === "same"
        && contactTitleText(contact).toLowerCase() === title.toLowerCase());
      const status: Status = problems.length ? "MISSING"
        : review.length || ambiguous ? "NEEDS_REVIEW"
          : changes.length ? "MERGED_WITH_CHANGES" : "MATCHED";
      rows.push({
        ...base,
        status,
        finalRecord: `${candidate.id}#${exact.index}`,
        finalName: target.name,
        finalTitle: target.title,
        finalStage: target.stage,
        finalRoles: target.roles,
        finalEmails: target.emails,
        finalPhones: target.phones,
        finalSources: [...new Set([target.source, ...(target.corroboratedSources || []).map((source) => source.sourceId)])],
        changes,
        problems,
        review: review.length ? review : ambiguous ? [`同名多条候选：${hits.map(({ contact }) => `${contact.name}（${contact.title}）`).join(" / ")}`] : []
      });
    }
    const personPublicMailboxes = people.flatMap(({ contact }) => contact.emails.filter((email) => !normalizeAcquisitionContactEmail(email)).map((email) => `${contact.name}: ${email}`));
    const personOnCompanyLineVerified = people.filter(({ contact }) => contact.stage !== "discovered"
      && contact.phones.length > 0 && contact.phones.every((phone) => companyPhones.has(phone))
      && !contact.emails.some((email) => normalizeAcquisitionContactEmail(email))).map(({ contact }) => contact.name);
    const extensionsKept = people.flatMap(({ contact }) => contact.phones.filter((phone) => phone.includes(" x")));
    const reviewList = people.filter(({ contact }) => (contact.engineReasons || []).some((code) => code.endsWith("_REVIEW_NEEDED")))
      .map(({ contact, index }) => `${candidate.id}#${index} ${contact.name}（${contact.title}）`);
    const nameTitleKeys = people.map(({ contact }) => `${contact.name.toLowerCase()}|${contact.title.toLowerCase()}`);
    const emailKeys = people.flatMap(({ contact }) => contact.emails);
    companySummaries.push({
      company: candidate.company,
      candidateId: candidate.id,
      source: candidate.source,
      evidenceProviders: [...new Set(evidence.map((item) => item.providerId))],
      finalContacts: contacts.length,
      finalPeople: people.length,
      companyChannels: channels.length,
      duplicateNameTitle: nameTitleKeys.length - new Set(nameTitleKeys).size,
      duplicateEmails: emailKeys.length - new Set(emailKeys).size,
      publicMailboxesOnPeople: personPublicMailboxes,
      peopleVerifiedOnlyByCompanyLine: personOnCompanyLineVerified,
      extensionsKept,
      needsReview: reviewList,
      stages: {
        recommended: people.filter(({ contact }) => contact.stage === "recommended").length,
        verified: people.filter(({ contact }) => contact.stage === "verified").length,
        discovered: people.filter(({ contact }) => contact.stage === "discovered").length
      }
    });
  }

  const count = (status: Status) => rows.filter((row) => row.status === status).length;
  const summary = {
    runStatus,
    sourceRecords: rows.length,
    finalUniquePeople: companySummaries.reduce((sum, item) => sum + Number(item.finalPeople || 0), 0),
    MATCHED: count("MATCHED"),
    MERGED_WITH_CHANGES: count("MERGED_WITH_CHANGES"),
    MISSING: count("MISSING"),
    NEEDS_REVIEW: count("NEEDS_REVIEW"),
    INVALID_SOURCE_DATA: count("INVALID_SOURCE_DATA"),
    emailProblems: rows.flatMap((row) => ((row.problems as string[] | undefined) || []).filter((item) => item.startsWith("邮箱"))).length,
    phoneProblems: rows.flatMap((row) => ((row.problems as string[] | undefined) || []).filter((item) => item.startsWith("电话"))).length,
    sourceLinkedinValues: rows.reduce((sum, row) => sum + ((row.sourceLinkedin as string[]).length), 0),
    companies: companySummaries
  };
  writeFileSync(outFile, JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await connection.end();
}
