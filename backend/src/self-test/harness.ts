// self-test 共用工具：临时服务的 base url、HTTP 请求、登录、造数与断言前置。
// 由 run.ts 在 app.listen 之后调用 initSelfTest(baseUrl) 注入地址。
import { getStore } from "../store.js";
import {
  approveProspectContactability,
  approveProspectIcpQualification,
  evaluateProspectContactability,
  prospectQualificationView,
  recordProspectChannelQualification,
  recordProspectCompanyQualification,
  recordProspectIcpQualification
} from "../prospect-qualification-workflow.js";
import type { ProspectSearchRun } from "../types.js";

/** 跨段传递的变量与最终汇总值；键名与原 try 块里的变量名一致 */
export interface SelfTestContext {
  [key: string]: any;
}

let selfTestBaseUrl = "";

export function initSelfTest(baseUrl: string) {
  selfTestBaseUrl = baseUrl;
}

export function getBaseUrl() {
  return selfTestBaseUrl;
}

export async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(`${getBaseUrl()}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
  const json = await response.json();
  return { response, json };
}

export function websiteDomain(raw: string) {
  try {
    return new URL(raw).hostname.replace(/^www\./i, "").toLocaleLowerCase();
  } catch {
    return "";
  }
}

export async function login(email: string) {
  const { response, json } = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password: "goodjob123" })
  });
  if (!response.ok) throw new Error(`login failed ${email}`);
  return json.token as string;
}

export async function qualifyCandidateForSelfTest(candidateId: string) {
  const store = getStore();
  const candidate = store.websiteOpportunities.find((item) =>
    item.id === candidateId
  );
  if (!candidate) throw new Error("qualification candidate missing");
  const suffix = candidate.id.replace(/[^a-z0-9]/giu, "").slice(-24);
  const organizationId = `org-self-${suffix}`;
  const prospectId = `prospect-self-${suffix}`;
  const campaignId = `campaign-self-${suffix}`;
  const now = Date.now();
  const at = (days: number) =>
    new Date(now + days * 86_400_000).toISOString();
  const hash = (seed: string) => seed.padEnd(64, "0").slice(0, 64);
  store.organizations.push({
    id: organizationId,
    teamId: candidate.teamId,
    scopeType: "team",
    scopeId: candidate.teamId,
    status: "active",
    legalName: candidate.company,
    normalizedName: candidate.company.trim().toLocaleLowerCase("en-US"),
    organizationHash: hash("1"),
    createdAt: at(-2)
  });
  store.tenantProspects.push({
    id: prospectId,
    teamId: candidate.teamId,
    organizationId,
    status: "active",
    latestClassification: "net_new",
    queueState: "pending",
    queueReasonCode: "NET_NEW",
    firstSeenAt: at(-2),
    lastSeenAt: at(-2),
    lastMaterialChangeAt: at(-2),
    lastQueuedAt: at(-2),
    lastReviewedAt: "",
    nextReviewAt: "",
    hitCount: 1,
    sourceCount: 1,
    evidenceCount: 1,
    sourceKeyHashes: [hash("2")],
    materialEvidenceKeyHashes: [hash("3")],
    exclusionScope: "none",
    exclusionMode: "none",
    exclusionReasonCode: "",
    excludedUntil: "",
    leadId: "",
    customerId: "",
    dealId: "",
    version: 1,
    eventCount: 1,
    eventTailHash: hash("4"),
    prospectHash: hash("5"),
    createdAt: at(-2),
    updatedAt: at(-2)
  });
  store.prospectCampaigns.push({
    id: campaignId,
    teamId: candidate.teamId,
    ownerId: candidate.ownerId,
    name: "Self-test qualification campaign",
    status: "active",
    currentVersion: 1,
    revision: 1,
    createdBy: candidate.ownerId,
    createdAt: at(-2),
    updatedAt: at(-2),
    archivedAt: ""
  });
  store.prospectCampaignVersions.push({
    id: `campaign-version-self-${suffix}`,
    teamId: candidate.teamId,
    campaignId,
    version: 1,
    snapshot: {
      goal: "Find verified industrial buyers",
      products: ["LED engineering lighting"],
      markets: [candidate.country || "GB"],
      customerTypes: ["distributor"],
      applicationScenarios: ["commercial projects"],
      icpRules: ["Official business evidence required"],
      exclusionRules: [],
      sourceProviderIds: ["companies_house"]
    },
    contentHash: hash("6"),
    changeSummary: "Self-test qualification",
    createdBy: candidate.ownerId,
    createdAt: at(-2)
  });
  const run = {
    id: `run-self-${suffix}`,
    teamId: candidate.teamId,
    campaignId,
    campaignVersion: 1,
    strategyId: `strategy-self-${suffix}`,
    ownerId: candidate.ownerId,
    status: "succeeded",
    createdAt: at(-2),
    updatedAt: at(-2)
  } as ProspectSearchRun;
  store.prospectSearchRuns.push(run);
  store.prospectCandidateProcessingStates ||= [];
  store.prospectCandidateProcessingStates.push({
    hitId: `hit-self-${suffix}`,
    teamId: candidate.teamId,
    ownerId: candidate.ownerId,
    runId: run.id,
    ledgerId: `ledger-self-${suffix}`,
    status: "completed",
    failureCode: "",
    candidateId: candidate.id,
    processedAt: at(-2),
    updatedAt: at(-2)
  });
  candidate.organizationId = organizationId;
  candidate.tenantProspectId = prospectId;

  await recordProspectCompanyQualification(
    store,
    candidate,
    candidate.ownerId,
    {
      requestId: `self-company-${suffix}`,
      providerCode: "companies_house",
      registrationNumber: "01234567",
      operatingStatus: "active",
      jurisdiction: "GB",
      sourceRef: "https://find-and-update.company-information.service.gov.uk/company/01234567",
      authorityCode: "GB-COMPANIES-HOUSE",
      observedAt: at(-1),
      validUntil: at(90),
      officialDomain: candidate.website
    }
  );
  await recordProspectIcpQualification(
    store,
    candidate,
    candidate.ownerId,
    {
      requestId: `self-icp-${suffix}`,
      campaignId: "",
      dimensionScores: {
        productApplicationMatch: 28,
        customerType: 14,
        marketCountry: 10,
        companyAuthenticity: 15,
        purchasingChannelCapability: 13,
        contactability: 9,
        freshness: 5
      },
      evidence: [{
        field: "product_match",
        value: "Official LED engineering lighting catalog",
        sourceType: "official_website",
        providerCode: "official_website_manual_review",
        sourceRef: `${candidate.website.replace(/\/$/u, "")}/products`,
        excerpt: "LED engineering lighting for commercial projects",
        observedAt: at(-1),
        expiresAt: at(30)
      }],
      hardGateReasonCodes: []
    }
  );
  const assessment = store.prospectIcpAssessmentSnapshots.at(-1)!;
  await approveProspectIcpQualification(
    store,
    candidate,
    candidate.ownerId,
    assessment.id,
    { requestId: `self-icp-approval-${suffix}` }
  );
  await recordProspectChannelQualification(
    store,
    candidate,
    candidate.ownerId,
    {
      requestId: `self-channel-${suffix}`,
      contactType: "department",
      name: "",
      department: "Purchasing",
      title: "",
      identityStatus: "source_confirmed",
      channelType: "email",
      value: candidate.contactInfo,
      sourceType: "official_website",
      sourceProviderCode: "official_website_manual_review",
      sourceRef: `${candidate.website.replace(/\/$/u, "")}/contact`,
      excerpt: "Public purchasing email",
      acquiredAt: at(-1),
      verificationBasis: "official_source_manual",
      verificationProviderCode: "human_official_source_review",
      verificationReasonCode: "public_channel_confirmed",
      verifiedAt: at(-1),
      expiresAt: at(30),
      humanConfirmed: true
    }
  );
  await evaluateProspectContactability(store, candidate, candidate.ownerId, {
    requestId: `self-contactability-${suffix}`,
    channelId: ""
  });
  const decision = store.prospectContactabilityDecisions.at(-1)!;
  await approveProspectContactability(
    store,
    candidate,
    candidate.ownerId,
    decision.id,
    { requestId: `self-contactability-approval-${suffix}` }
  );
  const view = prospectQualificationView(store, candidate);
  if (!view.vqaQualified) {
    throw new Error(`self-test qualification failed: ${JSON.stringify(view)}`);
  }
  return view;
}
