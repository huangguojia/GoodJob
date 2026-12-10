// self-test 第 4/7 段：原 try 块第 1717–1889 行，43 条语句、7 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request, qualifyCandidateForSelfTest } from "./harness.js";
import { decryptAgentJobPayload } from "../agent-job-security.js";
import { cancelAgentJob, completeAgentJob, enqueueAgentJob, failAgentJob, retryAgentJob, startAgentJob } from "../agent-jobs.js";
import { getStore } from "../store.js";

export async function runSelfTestPart4(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const hunterProviderSecret = ctx.hunterProviderSecret;
  const managerToken = ctx.managerToken;
  const miaToken = ctx.miaToken;
  const providerLogDomainMarker = ctx.providerLogDomainMarker;
  const providerLogEmailMarker = ctx.providerLogEmailMarker;
  const providerLogSearchMarker = ctx.providerLogSearchMarker;
  let providerOpportunity = ctx.providerOpportunity;
  let providerSearch = ctx.providerSearch;
  const salesToken = ctx.salesToken;
  const shirleyConnection = ctx.shirleyConnection;
  const shirleyProviderSecret = ctx.shirleyProviderSecret;
  const sourceEvent = ctx.sourceEvent;
  // <<< self-test ctx-in
await qualifyCandidateForSelfTest(providerOpportunity.id);
const providerLeadSync = await request("/api/tools/website-scrape/sync-opportunities", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      requestId: "website-sync-provider-candidate",
      opportunities: [providerOpportunity]
    })
  });
const syncedProviderOpportunity = providerLeadSync.json.created?.[0]?.opportunity;
const syncedProviderSourceEvent = providerLeadSync.json.created?.[0]?.sourceEvent;
const syncedProviderRawPayload = JSON.parse(syncedProviderSourceEvent?.rawPayload || "{}");
if (!providerLeadSync.response.ok
    || syncedProviderOpportunity?.status !== "synced"
    || syncedProviderOpportunity?.ownerId !== "u_sales_shirley"
    || syncedProviderOpportunity?.teamId !== "europe"
    || !Array.isArray(syncedProviderOpportunity?.sourceEvidence)
    || !syncedProviderOpportunity.sourceEvidence.some((item: any) => item.providerId === "serper")
    || !syncedProviderOpportunity.sourceEvidence.some((item: any) =>
      item.providerId === "hunter" && item.recordType === "contact_evidence"
    )
    || !Array.isArray(syncedProviderRawPayload.sourceEvidence)
    || syncedProviderRawPayload.sourceEvidence.length !== syncedProviderOpportunity.sourceEvidence.length
    || !syncedProviderRawPayload.sourceEvidence.some((item: any) =>
      item.providerId === "hunter" && item.recordType === "contact_evidence"
    )) {
    throw new Error("provider evidence must survive opportunity-to-lead synchronization");
  }
const anonymousProviderLogs = await request("/api/lead-finder/provider-request-logs");
if (anonymousProviderLogs.response.status !== 401) throw new Error("provider request logs must require authentication");
const shirleyProviderLogs = await request(`/api/lead-finder/provider-request-logs?runId=${providerSearch.json.runId}&limit=20`, {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const loggedRequests = (shirleyProviderLogs.json.logs || []).filter((item: any) => item.endpointCode === "search");
const hunterProviderLogs = await request("/api/lead-finder/provider-request-logs?provider=hunter&limit=20", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const hunterLoggedRequest = (hunterProviderLogs.json.logs || []).find((item: any) =>
    item.providerId === "hunter" && item.endpointCode === "enrich" && item.httpStatus === 200
  );
if (!shirleyProviderLogs.response.ok
    || !hunterProviderLogs.response.ok
    || loggedRequests.length < 1
    || !loggedRequests.every((item: any) =>
      item.runId === providerSearch.json.runId
      && item.ownerId === "u_sales_shirley"
      && item.teamId === "europe"
      && /^[a-f0-9]{64}$/.test(item.requestFingerprint)
      && item.httpStatus === 200
      && item.attempt === 1
      && item.quotaUnits === 1
      && item.durationMs >= 0
      && item.responseSize > 0
    )
    || !loggedRequests.some((item: any) => item.providerId === "serper" && item.endpointCode === "search")
    || !hunterLoggedRequest) {
    throw new Error("provider request logs are incomplete");
  }
const connectionTestLogs = await request("/api/lead-finder/provider-request-logs?provider=serper&limit=20", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (!(connectionTestLogs.json.logs || []).some((item: any) =>
    item.endpointCode === "connection_test" && item.connectionId === shirleyConnection.id && item.httpStatus === 200
  )) {
    throw new Error("provider connection test request was not logged");
  }
const miaProviderLogs = await request(`/api/lead-finder/provider-request-logs?runId=${providerSearch.json.runId}`, {
    headers: { authorization: `Bearer ${miaToken}` }
  });
if ((miaProviderLogs.json.logs || []).length) throw new Error("provider request logs leaked to another salesperson");
const managerProviderLogs = await request(`/api/lead-finder/provider-request-logs?runId=${providerSearch.json.runId}`, {
    headers: { authorization: `Bearer ${managerToken}` }
  });
if ((managerProviderLogs.json.logs || []).length !== loggedRequests.length) {
    throw new Error("team manager must see team provider request logs");
  }
const providerLogPayload = JSON.stringify({
    store: getStore().providerRequestLogs.filter((item) => item.runId === providerSearch.json.runId),
    api: shirleyProviderLogs.json
  });
for (const forbiddenValue of [
    providerLogSearchMarker,
    providerLogDomainMarker,
    providerLogEmailMarker,
    shirleyProviderSecret,
    hunterProviderSecret,
    "authorization",
    "cookie",
    "X-API-KEY",
    "api_key="
  ]) {
    if (providerLogPayload.toLowerCase().includes(forbiddenValue.toLowerCase())) {
      throw new Error(`provider request log leaked forbidden data: ${forbiddenValue}`);
    }
  }
const agentStore = getStore();
const agentJobMarker = `agent-job-${Date.now()}`;
const agentSearchMarker = `confidential-query-${Date.now()}`;
const agentEmailMarker = `buyer-${Date.now()}@example.com`;
const agentKeyMarker = `agent-provider-key-${Date.now()}`;
const baseAgentJob = {
    teamId: "europe",
    ownerId: "u_sales_shirley",
    jobType: "prospect.discovery",
    aggregateType: "lead_finder_run",
    aggregateId: agentJobMarker,
    idempotencyKey: `discover:${agentJobMarker}`,
    input: {
      searchTerm: agentSearchMarker,
      contactEmail: agentEmailMarker,
      providerKey: agentKeyMarker,
      internalPrompt: "private orchestration instruction"
    },
    maxAttempts: 3
  };
const expectAgentJobError = (label: string, action: () => unknown) => {
    let failed = false;
    try {
      action();
    } catch {
      failed = true;
    }
    if (!failed) throw new Error(label);
  };
expectAgentJobError("agent job must require team", () =>
    enqueueAgentJob(agentStore, { ...baseAgentJob, teamId: "" }));
expectAgentJobError("agent job must require owner", () =>
    enqueueAgentJob(agentStore, { ...baseAgentJob, ownerId: "" }));
expectAgentJobError("agent job must require idempotency key", () =>
    enqueueAgentJob(agentStore, { ...baseAgentJob, idempotencyKey: "" }));
expectAgentJobError("agent job owner must belong to team", () =>
    enqueueAgentJob(agentStore, { ...baseAgentJob, teamId: "all" }));
const agentJobResult = enqueueAgentJob(agentStore, baseAgentJob);
const agentJob = agentJobResult.job;
const duplicateAgentJob = enqueueAgentJob(agentStore, baseAgentJob);
if (agentJobResult.duplicate
    || !duplicateAgentJob.duplicate
    || duplicateAgentJob.job.id !== agentJob.id
    || !/^[a-f0-9]{64}$/.test(agentJob.idempotencyKey)
    || agentJob.idempotencyKey === baseAgentJob.idempotencyKey) {
    throw new Error("agent job idempotency contract failed");
  }
const globalAgentJob = enqueueAgentJob(agentStore, {
    ...baseAgentJob,
    teamId: "all",
    ownerId: "u_super_admin"
  });
if (globalAgentJob.duplicate || globalAgentJob.job.id === agentJob.id) {
    throw new Error("agent job idempotency must be isolated by team");
  }
const encryptedInput = agentJob.inputJsonEncrypted;
for (const forbiddenValue of [agentSearchMarker, agentEmailMarker, agentKeyMarker, baseAgentJob.idempotencyKey]) {
    if (encryptedInput.includes(forbiddenValue)) {
      throw new Error(`agent job ciphertext leaked protected input: ${forbiddenValue}`);
    }
  }
const decryptedInput = decryptAgentJobPayload(agentJob, "input", encryptedInput);
if (decryptedInput.searchTerm !== agentSearchMarker
    || decryptedInput.contactEmail !== agentEmailMarker
    || decryptedInput.providerKey !== agentKeyMarker) {
    throw new Error("agent job encrypted input cannot be decrypted");
  }
for (const tamperedContext of [
    { ...agentJob, ownerId: "u_sales_mia" },
    { ...agentJob, teamId: "all" },
    { ...agentJob, jobType: "prospect.enrich" }
  ]) {
    expectAgentJobError("agent job AAD tampering must be rejected", () =>
      decryptAgentJobPayload(tamperedContext, "input", encryptedInput));
  }
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { agentEmailMarker, agentJob, agentJobMarker, agentKeyMarker, agentSearchMarker, agentStore, baseAgentJob, expectAgentJobError, providerOpportunity, providerSearch });
  // <<< self-test ctx-out
}
