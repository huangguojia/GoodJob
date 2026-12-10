// 获客证据同步
import { persistCandidateChanges } from "./http.js";
import { persistProviderOpportunities } from "./provider-runtime.js";
import { createHash, randomUUID } from "node:crypto";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { acquisitionExtractedContacts, acquisitionPrimaryContact, applyResearchEnginePatch, buildEmailCliPrompt, buildResearchCliPrompt, type EngineAcquisitionCompany, extractAcquisitionFindings, extractEngineJson, normalizeAcquisitionCompanies, normalizeEmailPatch, normalizeKeyPeople, normalizeTenderReport, type ResearchKeyPerson, type TenderDailyReport } from "../ai-engine-prompts.js";
import { getAiEngineJobRepository, type AiEngineJob } from "../ai-engine-jobs.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

function acquisitionEvidenceSnapshot(
  record: EngineAcquisitionCompany,
  ownerId: string,
  observedAt: string
): ProviderEvidenceSnapshot {
  const payload = JSON.stringify({ ...record, ownerId });
  return {
    providerId: "cli_acquisition",
    providerRecordId: createHash("sha256").update(`${record.company}|${record.website || ""}`).digest("hex").slice(0, 32),
    officialWebsite: record.website,
    sourceUrl: record.sourceUrl || record.website,
    recordType: "company",
    fetchedAt: observedAt,
    payloadHash: createHash("sha256").update(payload).digest("hex"),
    evidenceSummary: record.description || record.business || record.company,
    matchedFields: ["company"],
    adapterVersion: "cli-acquisition-v1",
    catalogPolicyVersion: "1",
    sourceLevel: "public_web",
    retentionPolicyRef: "default"
  };
}

export async function syncAcquisitionCandidates(
  owner: SessionUser,
  query: Record<string, unknown>,
  companies: EngineAcquisitionCompany[]
) {
  const store = getStore();
  const observedAt = new Date().toISOString();
  // 用户口径：CLI 获客只要「决策人或采购人邮箱」。没有这种联系人的公司一律不入池，
  // 但要如实回报被挡掉多少家——否则用户只看到「返回 12 家、新增 3 条」会以为程序漏数据。
  const accepted = companies.filter((record) => record.qualified);
  const rejected = companies.length - accepted.length;
  const opportunities: WebsiteOpportunity[] = accepted.map((record) => {
    const primary = acquisitionPrimaryContact(record);
    return {
      id: `web_cli_${randomUUID()}`,
      company: record.company,
      business: record.business || "待维护",
      country: record.country || "未知",
      website: record.website,
      contact: primary.contact,
      contactInfo: primary.contactInfo,
      description: record.description || "本机 CLI 获客候选，待业务员核实。",
      ownerId: owner.id,
      teamId: owner.teamId,
      status: "preview" as const,
      createdAt: observedAt,
      parseMode: "rule" as const,
      source: "cli_acquisition",
      sourceLabel: "本机 CLI 获客",
      sourceEvidence: [acquisitionEvidenceSnapshot(record, owner.id, observedAt)],
      confidence: record.confidence ?? undefined,
      // extracted_contacts_json 是候选池既有的结构化联系人字段（网页抽取也写这里），
      // CLI 找到的人写同一处：候选详情、角色徽章、发信收件人都能直接读到，无需新表新列。
      extractedContacts: acquisitionExtractedContacts(record, observedAt)
    };
  });
  const { opportunities: touched, incrementalStats } = persistProviderOpportunities(opportunities, {
    rawCount: accepted.length,
    deduplicatedCount: 0
  });
  // 候选清单接口每次读取都会 reloadProspectCandidates() 把内存打回 MySQL 状态，
  // 全量 persist 又要几分钟才轮到——内存态新插入会被 reload 抹掉（2026-10-06 实锤）。
  // 所以这里必须走 persistProspectCandidates 定向立即写库，保证增量结果「搜到即落库」。
  await persistCandidateChanges(store, touched, false);
  return {
    rawCount: companies.length,
    qualifiedCount: accepted.length,
    rejected,
    created: incrementalStats.newCount,
    evidenceUpdated: incrementalStats.evidenceUpdatedCount,
    unchanged: incrementalStats.unchangedCount,
    excluded: incrementalStats.excludedCount,
    query
  };
}

const acquisitionFindingsSeen = new Map<string, Set<string>>();

function acquisitionFindingKey(record: EngineAcquisitionCompany) {
  return `${record.company.trim().toLowerCase()}|${record.website.trim().toLowerCase()}`;
}

export async function syncAcquisitionFindingsFromEvents(job: AiEngineJob, texts: string[]): Promise<number> {
  if (job.kind !== "search") return 0;
  const findings = extractAcquisitionFindings(texts.join("\n"));
  // 增量入池同样按「决策人/采购人邮箱」准入：没有合格联系人的公司不落库，
  // 但留在 findings 里被 dedupe 记一次，避免同一家被反复重试。
  const qualified = findings.filter((record) => record.qualified);
  let seen = acquisitionFindingsSeen.get(job.id);
  if (!seen) {
    seen = new Set();
    acquisitionFindingsSeen.set(job.id, seen);
  }
  // 只对「已入池」的公司记签名：未被准入的记录下一拍还能重试（模型可能后补联系人），
  // 不会被这一拍的 seen 永久封死。
  const fresh = qualified.filter((record) => {
    const key = acquisitionFindingKey(record);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (fresh.length) {
    // 候选归属必须是作业创建人（管理员代查时也不能算到管理员头上）
    const owner = getStore().users.find((item) => item.id === job.ownerId);
    if (owner) {
      const context = (() => {
        try {
          return JSON.parse(job.requestJson || "{}") as Record<string, unknown>;
        } catch {
          return {} as Record<string, unknown>;
        }
      })();
      await syncAcquisitionCandidates(publicUser(owner), (context.query || {}) as Record<string, unknown>, fresh);
    }
  }
  return seen.size;
}
