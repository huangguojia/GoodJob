import assert from "node:assert/strict";
import {
  contactChannelsFromText,
  createContactEnrichmentAttempt,
  expireContactEnrichmentAttempt,
  mergeProspectContactEvidence,
  mergeWebsiteProbeCandidateProgress,
  providerContactEvidence,
  recommendProspectContact,
  sourceBackedContactChannels,
  sourceRecordContactEvidence
} from "./prospect-contact-enrichment.js";
import type { WebsiteOpportunity } from "./types.js";

const now = new Date().toISOString();
const candidate: WebsiteOpportunity = {
  id: "candidate-contact-test",
  company: "Acme Distribution",
  business: "Lighting distributor",
  country: "United States",
  website: "https://acme.example",
  contact: "Sales Desk",
  contactInfo: "sales@acme.example / +1 (415) 555-0123",
  description: "",
  ownerId: "owner-a",
  teamId: "team-a",
  status: "preview",
  createdAt: now,
  source: "public_procurement",
  sourceLabel: "Public Procurement"
};

assert.deepEqual(contactChannelsFromText(candidate.contactInfo), {
  emails: ["sales@acme.example"],
  phones: ["+14155550123"]
});

const sourceContacts = sourceRecordContactEvidence(candidate);
assert.equal(sourceContacts.length, 1);
assert.equal(sourceContacts[0]?.verificationStatus, "source_confirmed");

const providerContacts = providerContactEvidence({
  company: candidate.company,
  contact: "Alex Morgan",
  contactInfo: "sales@acme.example",
  sourceId: "contact_api",
  sourceLabel: "Contact API",
  sourceUrl: "https://provider.example/evidence/1",
  confidence: 94,
  observedAt: now
});
const merged = mergeProspectContactEvidence(sourceContacts, providerContacts);
// 统一多联系人引擎（2026-11-28）：sales@ 是部门信箱，不能作为个人身份依据。
// 公司公开渠道与具名个人分别保留，不再因为共用部门信箱就把公司渠道并进某个人。
assert.equal(merged.length, 2, "部门信箱不是个人身份：公司渠道与具名个人分开保留");
const alex = merged.find((item) => item.name === "Alex Morgan");
assert.equal(alex?.kind, "person", "具名联系人保留为个人");
// 2026-11-28：公共信箱（sales@）不得认定为个人邮箱——从个人记录移到公司公开渠道，不丢失
assert.deepEqual(alex?.emails, [], "公共信箱不作为个人邮箱");
assert.ok(alex?.reasonCodes?.includes("GENERIC_MAILBOX_DETACHED"), "移出公共信箱留痕");
const companyChannel = merged.find((item) => item.kind === "company");
assert.equal(companyChannel?.phones[0], "+14155550123", "公司渠道的电话不丢失");
assert.ok(companyChannel?.emails.includes("sales@acme.example"), "公共信箱保留在公司渠道");
assert.equal(recommendProspectContact(merged)?.channel.value, "sales@acme.example");
const mergedAgain = mergeProspectContactEvidence(merged, providerContacts);
assert.equal(mergedAgain.length, 2, "同一份结果重复合并不得产生重复联系人（幂等）");
assert.deepEqual(mergedAgain, mergeProspectContactEvidence(mergedAgain, providerContacts), "重复合并结果完全一致");

const attempt = createContactEnrichmentAttempt({
  candidate: { ...candidate, extractedContacts: [] },
  runId: "run-contact-test",
  providerSources: [
    { id: "contact_api", label: "Contact API", configured: true },
    { id: "optional_api", label: "Optional API", configured: false }
  ],
  includeWebsite: true
});
assert.equal(attempt.sources.length, 4);
assert.equal(attempt.sources.find((item) => item.sourceId === "optional_api")?.outcome, "not_configured");
assert.equal(attempt.sources.find((item) => item.sourceId === "website_probe")?.status, "queued");

const closedLoopCandidate = {
  ...candidate,
  contact: "",
  contactInfo: "",
  source: "ai_search",
  sourceEvidence: [],
  extractedContacts: []
};
const closedLoopAttempt = createContactEnrichmentAttempt({
  candidate: closedLoopCandidate,
  runId: "run-contact-closed-loop",
  providerSources: [],
  includeWebsite: true,
  webSearch: {
    configured: false,
    message: "未配置支持 Web Search 的模型",
    suggestion: "配置模型后重试"
  },
  runner: {
    configured: true,
    message: "等待 Runner"
  },
  deadlineMs: 60_000
});
assert.equal(closedLoopAttempt.sources.find((item) => item.sourceId === "native_web_search")?.outcome, "not_configured");
assert.equal(closedLoopAttempt.sources.find((item) => item.sourceId === "native_web_search")?.suggestion, "配置模型后重试");
closedLoopAttempt.deadlineAt = new Date(Date.now() - 1_000).toISOString();
assert.equal(expireContactEnrichmentAttempt(closedLoopCandidate, closedLoopAttempt), true);
assert.equal(closedLoopAttempt.status, "failed");
assert.equal(closedLoopAttempt.sources.find((item) => item.sourceId === "website_probe")?.outcome, "timed_out");
assert.match(closedLoopAttempt.sources.find((item) => item.sourceId === "codex_runner")?.suggestion || "", /Runner/u);

const runnerSafeCandidate = structuredClone(closedLoopCandidate);
runnerSafeCandidate.contactEnrichmentAttempts = [structuredClone(closedLoopAttempt)];
runnerSafeCandidate.contactEnrichmentAttempts[0]!.sources.find((item) =>
  item.sourceId === "codex_runner"
)!.taskId = "runner-task-current";
runnerSafeCandidate.websiteProbeAttempts = [{
  id: "probe-current",
  candidateId: runnerSafeCandidate.id,
  teamId: runnerSafeCandidate.teamId,
  ownerId: runnerSafeCandidate.ownerId,
  domain: "acme.example",
  sourceUrl: "https://acme.example/",
  purpose: "company_evidence_enrichment",
  accessMode: "controlled_probe",
  policyVersion: "test",
  status: "running",
  outcome: "pending",
  robotsDecision: "allowed",
  httpStatus: 0,
  responseBytes: 0,
  redirected: false,
  evidence: null,
  events: [],
  failureCode: "",
  failureMessage: "",
  startedAt: now,
  completedAt: "",
  createdAt: now
}];
const staleWebsiteCandidate = structuredClone(runnerSafeCandidate);
staleWebsiteCandidate.contactEnrichmentAttempts![0]!.sources.find((item) =>
  item.sourceId === "codex_runner"
)!.taskId = "";
staleWebsiteCandidate.websiteProbeAttempts![0]!.events.push({
  id: "probe-event-completed",
  sequence: 1,
  stage: "completed",
  status: "completed",
  message: "官网验证完成",
  metrics: {},
  createdAt: now
});
staleWebsiteCandidate.websiteProbeAttempts![0]!.status = "completed";
mergeWebsiteProbeCandidateProgress(runnerSafeCandidate, staleWebsiteCandidate);
assert.equal(
  runnerSafeCandidate.contactEnrichmentAttempts[0]!.sources.find((item) => item.sourceId === "codex_runner")?.taskId,
  "runner-task-current",
  "官网异步进度不得覆盖 Runner 最新任务状态"
);
assert.equal(runnerSafeCandidate.websiteProbeAttempts[0]!.status, "completed");

const aiCandidate = {
  ...candidate,
  source: "ai_search",
  sourceLabel: "AI Search",
  sourceEvidence: []
};
assert.equal(
  sourceRecordContactEvidence(aiCandidate).length,
  0,
  "AI 辅助结果不得直接成为联系人事实"
);

// ---- 第一阶段 D5：来源支持的多渠道识别（只有社交渠道时不再被判 no_contact）----
const socialText = "LinkedIn https://www.linkedin.com/company/acme-distribution Facebook https://www.facebook.com/AcmeDist WhatsApp wa.me/14155550124";
const socialChannels = sourceBackedContactChannels(socialText, socialText);
assert.deepEqual(socialChannels.emails, [], "只有社交渠道时不应凭空生成邮箱");
assert.deepEqual(socialChannels.phones, [], "只有社交渠道时不应凭空生成电话");
assert.deepEqual(socialChannels.whatsapp, ["+14155550124"], "来源文本中的 WhatsApp 链接被识别");
assert.deepEqual(socialChannels.linkedin, ["https://www.linkedin.com/company/acme-distribution"], "LinkedIn 主页被识别");
assert.deepEqual(socialChannels.social, ["https://www.facebook.com/AcmeDist"], "Facebook 主页被识别");
const unsupported = sourceBackedContactChannels("https://random-site.example/someone", "https://random-site.example/someone");
assert.equal(unsupported.social.length, 0, "非白名单社交平台不得识别为商务社交账号");
const notInEvidence = sourceBackedContactChannels("https://www.facebook.com/AcmeDist", "公开联系信息");
assert.equal(notInEvidence.social.length, 0, "来源证据未包含的链接不得被采纳");
const noGuess = sourceBackedContactChannels("Ava Chen", "Ava Chen");
assert.equal(noGuess.emails.length + noGuess.phones.length + noGuess.linkedin.length + noGuess.social.length, 0,
  "不得根据姓名或域名猜测任何联系方式");

console.log("prospect contact enrichment tests passed");
