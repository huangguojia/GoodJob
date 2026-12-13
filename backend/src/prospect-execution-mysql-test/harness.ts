// prospect-execution-mysql-test 的共享夹层：模块级 fixture、辅助函数与假实现。
// 声明逐字搬自拆分前（r100），仅补 export；跨段被赋值又被 catch/finally 读取的
// 状态变量补 setter（读到的永远是模块级变量的最新值，语义与直接赋值一致）。
import assert from "node:assert/strict";
import {
  DeterministicFakeProspectProvider
} from "../prospect-fake-provider.js";
import type {
  FakeProspectProviderDispatchRequest
} from "../prospect-fake-provider.js";
import type { CrmStore } from "../store.js";

export function connectionOptions(databaseUrl: URL) {
  return {
    host: databaseUrl.hostname,
    port: Number(databaseUrl.port || 3306),
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password)
  };
}

export function sqlString(value: string) {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

export const fullSnapshot = {
  goal: "开发公开资料可核验的德国工业照明进口商",
  products: ["LED flood light"],
  markets: ["Germany"],
  customerTypes: ["Importer"],
  applicationScenarios: ["Warehouse project"],
  icpRules: ["Has a public industrial lighting catalog"],
  exclusionRules: ["Consumer-only retailer"],
  sourceProviderIds: ["gleif"]
};

export function executionStateSnapshot(store: CrmStore) {
  return {
    runs: structuredClone(store.prospectSearchRuns),
    shards: structuredClone(store.prospectRunShards),
    runEvents: structuredClone(store.prospectRunEvents),
    jobs: structuredClone(store.agentJobs),
    parentBindings: structuredClone(
      store.prospectRunQueueParentBindings
    ),
    childBindings: structuredClone(
      store.prospectRunQueueChildBindings
    ),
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
    providerRequestAttemptBindings:
      structuredClone(store.prospectProviderRequestAttemptBindings),
    providerRequestEvents:
      structuredClone(store.prospectProviderRequestEvents),
    providerRequestAccountingEvidence:
      structuredClone(store.prospectProviderRequestAccountingEvidence),
    pages: structuredClone(store.prospectExecutionPages),
    events: structuredClone(store.prospectExecutionEvents),
    throttles: structuredClone(store.prospectExecutionThrottleBuckets)
  };
}

export function comparableExecutionStateSnapshot(store: CrmStore) {
  const snapshot = executionStateSnapshot(store);
  return Object.fromEntries(
    Object.entries(snapshot).map(([key, values]) => [
      key,
      [...values].sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right))
      )
    ])
  );
}

export function restoreExecutionState(
  store: CrmStore,
  snapshot: ReturnType<typeof executionStateSnapshot>
) {
  store.prospectSearchRuns.splice(
    0,
    store.prospectSearchRuns.length,
    ...snapshot.runs
  );
  store.prospectRunShards.splice(
    0,
    store.prospectRunShards.length,
    ...snapshot.shards
  );
  store.prospectRunEvents.splice(
    0,
    store.prospectRunEvents.length,
    ...snapshot.runEvents
  );
  store.agentJobs.splice(0, store.agentJobs.length, ...snapshot.jobs);
  store.prospectRunQueueParentBindings.splice(
    0,
    store.prospectRunQueueParentBindings.length,
    ...snapshot.parentBindings
  );
  store.prospectRunQueueChildBindings.splice(
    0,
    store.prospectRunQueueChildBindings.length,
    ...snapshot.childBindings
  );
  store.prospectExecutionKernelStates.splice(
    0,
    store.prospectExecutionKernelStates.length,
    ...snapshot.kernelStates
  );
  store.prospectExecutionCheckpoints.splice(
    0,
    store.prospectExecutionCheckpoints.length,
    ...snapshot.checkpoints
  );
  store.prospectStrategySourcePositions.splice(
    0,
    store.prospectStrategySourcePositions.length,
    ...snapshot.sourcePositions
  );
  store.prospectExecutionLeases.splice(
    0,
    store.prospectExecutionLeases.length,
    ...snapshot.leases
  );
  store.prospectExecutionAttempts.splice(
    0,
    store.prospectExecutionAttempts.length,
    ...snapshot.attempts
  );
  store.prospectProviderRequestLedgers.splice(
    0,
    store.prospectProviderRequestLedgers.length,
    ...snapshot.providerRequestLedgers
  );
  store.prospectProviderRequestDispatches.splice(
    0,
    store.prospectProviderRequestDispatches.length,
    ...snapshot.providerRequestDispatches
  );
  store.prospectProviderRequestAttemptBindings.splice(
    0,
    store.prospectProviderRequestAttemptBindings.length,
    ...snapshot.providerRequestAttemptBindings
  );
  store.prospectProviderRequestEvents.splice(
    0,
    store.prospectProviderRequestEvents.length,
    ...snapshot.providerRequestEvents
  );
  store.prospectProviderRequestAccountingEvidence.splice(
    0,
    store.prospectProviderRequestAccountingEvidence.length,
    ...snapshot.providerRequestAccountingEvidence
  );
  store.prospectExecutionPages.splice(
    0,
    store.prospectExecutionPages.length,
    ...snapshot.pages
  );
  store.prospectExecutionEvents.splice(
    0,
    store.prospectExecutionEvents.length,
    ...snapshot.events
  );
  store.prospectExecutionThrottleBuckets.splice(
    0,
    store.prospectExecutionThrottleBuckets.length,
    ...snapshot.throttles
  );
}

export async function expectRejectedMutation(
  store: CrmStore,
  mutate: () => void,
  pattern: RegExp
) {
  const persist = store.persistProspectExecutionMutation;
  assert.ok(persist);
  await assert.rejects(
    persist(() => {
      const before = executionStateSnapshot(store);
      try {
        mutate();
      } catch (error) {
        restoreExecutionState(store, before);
        throw error;
      }
      return {
        value: undefined,
        rollback: () => restoreExecutionState(store, before)
      };
    }),
    pattern
  );
}

export class MysqlInspectingFakeProspectProvider
  extends DeterministicFakeProspectProvider {
  constructor(
    scripts: ConstructorParameters<
      typeof DeterministicFakeProspectProvider
    >[0],
    private readonly inspect: (
      request: FakeProspectProviderDispatchRequest
    ) => Promise<void>
  ) {
    super(scripts);
  }

  override async dispatch(request: FakeProspectProviderDispatchRequest) {
    await this.inspect(request);
    return super.dispatch(request);
  }
}

export let databaseCreated = false;
export function setDatabaseCreated(value: typeof databaseCreated) {
  databaseCreated = value;
}

export let grantedAccount = "";
export function setGrantedAccount(value: typeof grantedAccount) {
  grantedAccount = value;
}

export let exitCode = 1;
export function setExitCode(value: typeof exitCode) {
  exitCode = value;
}

export let stage = "create database";
export function setStage(value: typeof stage) {
  stage = value;
}
