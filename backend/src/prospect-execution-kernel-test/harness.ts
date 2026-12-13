// prospect-execution-kernel-test 的共享夹层：模块级 fixture、辅助函数与假实现。
// 声明逐字搬自拆分前（r100），仅补 export；跨段被赋值又被 catch/finally 读取的
// 状态变量补 setter（读到的永远是模块级变量的最新值，语义与直接赋值一致）。
import { createHash, randomUUID } from "node:crypto";
import {
  DeterministicFakeProspectProvider
} from "../prospect-fake-provider.js";
import type {
  FakeProspectProviderDispatchRequest,
  FakeProspectProviderRequest
} from "../prospect-fake-provider.js";
import {
  registerProspectRunQueueBridge,
  validateProspectRunQueueBridge
} from "../prospect-run-queue-bridge.js";
import {
  prospectRunExecutionSnapshotHash
} from "../prospect-runs.js";
import { getStore } from "../store.js";
import type {
  ProspectRunExecutionSnapshot,
  ProspectSearchRun,
  ProspectStrategyQuery,
  User
} from "../types.js";

export const store = getStore();

export const original = {
  users: structuredClone(store.users),
  runs: structuredClone(store.prospectSearchRuns),
  shards: structuredClone(store.prospectRunShards),
  runEvents: structuredClone(store.prospectRunEvents),
  jobs: structuredClone(store.agentJobs),
  parentBindings: structuredClone(store.prospectRunQueueParentBindings),
  childBindings: structuredClone(store.prospectRunQueueChildBindings),
  kernelStates: structuredClone(store.prospectExecutionKernelStates),
  checkpoints: structuredClone(store.prospectExecutionCheckpoints),
  sourcePositions:
    structuredClone(store.prospectStrategySourcePositions),
  leases: structuredClone(store.prospectExecutionLeases),
  attempts: structuredClone(store.prospectExecutionAttempts),
  providerRequestLedgers:
    structuredClone(store.prospectProviderRequestLedgers),
  providerRequestDispatches:
    structuredClone(store.prospectProviderRequestDispatches),
  providerRequestEvents:
    structuredClone(store.prospectProviderRequestEvents),
  providerRequestAttemptBindings:
    structuredClone(store.prospectProviderRequestAttemptBindings),
  providerRequestAccountingEvidence:
    structuredClone(store.prospectProviderRequestAccountingEvidence),
  sourceRawBatches: structuredClone(store.prospectSourceRawBatches),
  sourceRawRecords: structuredClone(store.prospectSourceRawRecords),
  sourceRawHits: structuredClone(store.prospectSourceRawHits),
  pages: structuredClone(store.prospectExecutionPages),
  events: structuredClone(store.prospectExecutionEvents),
  throttles: structuredClone(store.prospectExecutionThrottleBuckets)
};

export function clearExecutionState() {
  store.prospectSearchRuns.length = 0;
  store.prospectRunShards.length = 0;
  store.prospectRunEvents.length = 0;
  store.agentJobs.length = 0;
  store.prospectRunQueueParentBindings.length = 0;
  store.prospectRunQueueChildBindings.length = 0;
  store.prospectExecutionKernelStates.length = 0;
  store.prospectExecutionCheckpoints.length = 0;
  store.prospectStrategySourcePositions.length = 0;
  store.prospectExecutionLeases.length = 0;
  store.prospectExecutionAttempts.length = 0;
  store.prospectProviderRequestLedgers.length = 0;
  store.prospectProviderRequestDispatches.length = 0;
  store.prospectProviderRequestEvents.length = 0;
  store.prospectProviderRequestAttemptBindings.length = 0;
  store.prospectProviderRequestAccountingEvidence.length = 0;
  store.prospectSourceRawBatches.length = 0;
  store.prospectSourceRawRecords.length = 0;
  store.prospectSourceRawHits.length = 0;
  store.prospectExecutionPages.length = 0;
  store.prospectExecutionEvents.length = 0;
  store.prospectExecutionThrottleBuckets.length = 0;
}

export function executionStateSnapshot() {
  return {
    runs: structuredClone(store.prospectSearchRuns),
    shards: structuredClone(store.prospectRunShards),
    runEvents: structuredClone(store.prospectRunEvents),
    jobs: structuredClone(store.agentJobs),
    parentBindings: structuredClone(store.prospectRunQueueParentBindings),
    childBindings: structuredClone(store.prospectRunQueueChildBindings),
    kernelStates: structuredClone(store.prospectExecutionKernelStates),
    checkpoints: structuredClone(store.prospectExecutionCheckpoints),
    sourcePositions:
      structuredClone(store.prospectStrategySourcePositions),
    leases: structuredClone(store.prospectExecutionLeases),
    attempts: structuredClone(store.prospectExecutionAttempts),
    providerRequestLedgers:
      structuredClone(store.prospectProviderRequestLedgers),
    providerRequestDispatches:
      structuredClone(store.prospectProviderRequestDispatches),
    providerRequestEvents:
      structuredClone(store.prospectProviderRequestEvents),
    providerRequestAttemptBindings:
      structuredClone(store.prospectProviderRequestAttemptBindings),
    providerRequestAccountingEvidence:
      structuredClone(store.prospectProviderRequestAccountingEvidence),
    sourceRawBatches: structuredClone(store.prospectSourceRawBatches),
    sourceRawRecords: structuredClone(store.prospectSourceRawRecords),
    sourceRawHits: structuredClone(store.prospectSourceRawHits),
    pages: structuredClone(store.prospectExecutionPages),
    events: structuredClone(store.prospectExecutionEvents),
    throttles: structuredClone(store.prospectExecutionThrottleBuckets)
  };
}

export class DelayedFakeProspectProvider
  extends DeterministicFakeProspectProvider {
  constructor(
    scripts: ConstructorParameters<
      typeof DeterministicFakeProspectProvider
    >[0],
    private readonly delayMs: number
  ) {
    super(scripts);
  }

  override async search(request: FakeProspectProviderRequest) {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return super.search(request);
  }
}

export class InspectingFakeProspectProvider
  extends DeterministicFakeProspectProvider {
  constructor(
    scripts: ConstructorParameters<
      typeof DeterministicFakeProspectProvider
    >[0],
    private readonly inspect: (
      request: FakeProspectProviderDispatchRequest
    ) => void
  ) {
    super(scripts);
  }

  override async dispatch(
    request: FakeProspectProviderDispatchRequest
  ) {
    this.inspect(request);
    return super.dispatch(request);
  }
}

export function owner(): User {
  const existing = store.users.find((item) =>
    item.status === "active"
    && item.role !== "super_admin"
    && item.teamId !== "all"
  );
  if (existing) return existing;
  const created: User = {
    id: `u_test_${randomUUID()}`,
    name: "Kernel Test",
    email: `kernel-${randomUUID()}@example.test`,
    password: "test-only",
    role: "sales",
    teamId: "kernel-test-team",
    avatar: "KT",
    status: "active",
    authVersion: 1
  };
  store.users.push(created);
  return created;
}

export function snapshot(providerCodes: string[]): ProspectRunExecutionSnapshot {
  const query: ProspectStrategyQuery = {
    keywordMode: "specific",
    positiveKeywords: ["industrial lighting"],
    synonyms: [],
    industryTerms: [],
    purchaseScenarioTerms: [],
    countryMode: "global",
    countries: [],
    languages: ["en"],
    customerTypeMode: "all",
    customerTypes: [],
    exclusionKeywords: [],
    exclusionDomains: [],
    timeWindow: { mode: "all", from: "", to: "" }
  };
  return {
    contractVersion: "search_run_control_plane_v1",
    campaign: {
      id: `pcg_${randomUUID()}`,
      name: "Kernel test campaign",
      version: 1,
      contentHash: "a".repeat(64),
      snapshot: {
        goal: "test",
        products: ["industrial lighting"],
        markets: [],
        customerTypes: [],
        applicationScenarios: [],
        icpRules: [],
        exclusionRules: [],
        sourceProviderIds: providerCodes
      }
    },
    strategy: {
      id: `pstr_${randomUUID()}`,
      name: "Kernel test strategy",
      revision: 1,
      fingerprintVersion: "v1",
      queryFingerprint: "b".repeat(64),
      query
    },
    resolvedQuery: {
      positiveKeywords: [...query.positiveKeywords],
      synonyms: [],
      industryTerms: [],
      purchaseScenarioTerms: [],
      countries: [],
      languages: [...query.languages],
      customerTypes: [],
      exclusionKeywords: [],
      exclusionDomains: [],
      timeWindow: { ...query.timeWindow }
    },
    providerPlan: providerCodes.map((providerCode, index) => ({
      providerCode,
      position: index + 1,
      priority: 50,
      pageLimit: 2,
      resultLimit: 20,
      budgetLimit: null,
      currency: "",
      adapterVersion: "fake-v1",
      contractVersion: "provider-search-v1",
      catalogVersion: "test-v1",
      capabilities: ["company_search"],
      accessMode: "api"
    }))
  };
}

export function createRun(
  runOwner: User,
  providerCodes: string[],
  sourceSnapshot?: ProspectRunExecutionSnapshot
) {
  const now = "2026-07-14T00:00:00.000Z";
  const executionSnapshot = sourceSnapshot
    ? structuredClone(sourceSnapshot)
    : snapshot(providerCodes);
  const run: ProspectSearchRun = {
    id: `pr_${randomUUID()}`,
    teamId: runOwner.teamId,
    campaignId: executionSnapshot.campaign.id,
    campaignVersion: executionSnapshot.campaign.version,
    strategyId: executionSnapshot.strategy.id,
    ownerId: runOwner.id,
    status: "queued",
    revision: 1,
    executionEpoch: 1,
    operationCode: "create_search_run_v1",
    idempotencyKeyHash: "c".repeat(64),
    requestHash: "d".repeat(64),
    queryFingerprint: executionSnapshot.strategy.queryFingerprint,
    executionSnapshot,
    executionSnapshotHash:
      prospectRunExecutionSnapshotHash(executionSnapshot),
    queueBridgeVersion: "v1",
    parentRunId: "",
    createdBy: runOwner.id,
    createdAt: now,
    updatedAt: now,
    pausedAt: "",
    cancelledAt: ""
  };
  store.prospectSearchRuns.push(run);
  for (const provider of executionSnapshot.providerPlan) {
    store.prospectRunShards.push({
      id: `prsh_${randomUUID()}`,
      teamId: run.teamId,
      runId: run.id,
      providerCode: provider.providerCode,
      position: provider.position,
      status: "queued",
      pageLimit: provider.pageLimit,
      resultLimit: provider.resultLimit,
      budgetLimit: provider.budgetLimit,
      currency: provider.currency,
      adapterVersion: provider.adapterVersion,
      contractVersion: provider.contractVersion,
      catalogVersion: provider.catalogVersion,
      capabilities: provider.capabilities,
      accessMode: provider.accessMode,
      hasCursor: false,
      createdAt: now,
      updatedAt: now
    });
  }
  store.prospectRunEvents.push({
    id: `pre_${randomUUID()}`,
    teamId: run.teamId,
    runId: run.id,
    sequence: 1,
    eventType: "created",
    actorId: runOwner.id,
    requestId: `test:${run.id}`,
    fromStatus: "",
    toStatus: "queued",
    fromRevision: 0,
    toRevision: 1,
    reason: "test",
    createdAt: now
  });
  registerProspectRunQueueBridge(store, run);
  return run;
}

export function repeatedRun(
  runOwner: User,
  sourceRun: ProspectSearchRun,
  mutateSnapshot?: (value: ProspectRunExecutionSnapshot) => void
) {
  const executionSnapshot = structuredClone(sourceRun.executionSnapshot);
  mutateSnapshot?.(executionSnapshot);
  return createRun(
    runOwner,
    executionSnapshot.providerPlan.map((item) => item.providerCode),
    executionSnapshot
  );
}
