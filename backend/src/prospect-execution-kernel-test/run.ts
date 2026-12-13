// prospect-execution-kernel-test 的 runner：try/catch/finally 骨架保持在原处，大块断言按原顺序交给 part-0N。
import { original, store } from "./harness.js";
import { runPart1 } from "./part-01.js";
import { runPart2 } from "./part-02.js";
import { runPart3 } from "./part-03.js";

const seed = {} as Record<string, never>;
try {
  const shared1 = await runPart1();
  const shared2 = await runPart2({ ...shared1 });
  const shared3 = await runPart3({ ...shared1, ...shared2 });
} finally {
  store.users.splice(0, store.users.length, ...original.users);
  store.prospectSearchRuns.splice(0, store.prospectSearchRuns.length, ...original.runs);
  store.prospectRunShards.splice(0, store.prospectRunShards.length, ...original.shards);
  store.prospectRunEvents.splice(0, store.prospectRunEvents.length, ...original.runEvents);
  store.agentJobs.splice(0, store.agentJobs.length, ...original.jobs);
  store.prospectRunQueueParentBindings.splice(
    0,
    store.prospectRunQueueParentBindings.length,
    ...original.parentBindings
  );
  store.prospectRunQueueChildBindings.splice(
    0,
    store.prospectRunQueueChildBindings.length,
    ...original.childBindings
  );
  store.prospectExecutionKernelStates.splice(
    0,
    store.prospectExecutionKernelStates.length,
    ...original.kernelStates
  );
  store.prospectExecutionCheckpoints.splice(
    0,
    store.prospectExecutionCheckpoints.length,
    ...original.checkpoints
  );
  store.prospectStrategySourcePositions.splice(
    0,
    store.prospectStrategySourcePositions.length,
    ...original.sourcePositions
  );
  store.prospectExecutionLeases.splice(
    0,
    store.prospectExecutionLeases.length,
    ...original.leases
  );
  store.prospectExecutionAttempts.splice(
    0,
    store.prospectExecutionAttempts.length,
    ...original.attempts
  );
  store.prospectProviderRequestLedgers.splice(
    0,
    store.prospectProviderRequestLedgers.length,
    ...original.providerRequestLedgers
  );
  store.prospectProviderRequestDispatches.splice(
    0,
    store.prospectProviderRequestDispatches.length,
    ...original.providerRequestDispatches
  );
  store.prospectProviderRequestEvents.splice(
    0,
    store.prospectProviderRequestEvents.length,
    ...original.providerRequestEvents
  );
  store.prospectProviderRequestAttemptBindings.splice(
    0,
    store.prospectProviderRequestAttemptBindings.length,
    ...original.providerRequestAttemptBindings
  );
  store.prospectProviderRequestAccountingEvidence.splice(
    0,
    store.prospectProviderRequestAccountingEvidence.length,
    ...original.providerRequestAccountingEvidence
  );
  store.prospectSourceRawBatches.splice(
    0,
    store.prospectSourceRawBatches.length,
    ...original.sourceRawBatches
  );
  store.prospectSourceRawRecords.splice(
    0,
    store.prospectSourceRawRecords.length,
    ...original.sourceRawRecords
  );
  store.prospectSourceRawHits.splice(
    0,
    store.prospectSourceRawHits.length,
    ...original.sourceRawHits
  );
  store.prospectExecutionPages.splice(
    0,
    store.prospectExecutionPages.length,
    ...original.pages
  );
  store.prospectExecutionEvents.splice(
    0,
    store.prospectExecutionEvents.length,
    ...original.events
  );
  store.prospectExecutionThrottleBuckets.splice(
    0,
    store.prospectExecutionThrottleBuckets.length,
    ...original.throttles
  );
}
