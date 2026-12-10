// kernel 的类型契约：错误类型、选项、claim、派发与结算的返回形状。
// 与拆分前（r99）逐字一致，仅补 export 供各实现文件共享。
import type {
  FakeProspectProviderDispatchRequest,
  FakeProspectProviderFailure,
  FakeProspectProviderRequest,
  FakeProspectProviderResponse,
  FakeProspectProviderSuccess
} from "../prospect-fake-provider.js";
import type {
  AppendProspectSourceRawBatchResult,
  ProspectProviderRawPolicy,
  ProspectProviderSourceRecordInput
} from "../prospect-source-raw.js";
import type { CrmStore, PersistedStoreMutation } from "../store.js";
import type {
  AgentJob,
  ProspectExecutionAttempt,
  ProspectExecutionCheckpoint,
  ProspectExecutionEvent,
  ProspectExecutionLease,
  ProspectExecutionPage,
  ProspectProviderRequestAccountingEvidence,
  ProspectProviderRequestAttemptBinding,
  ProspectProviderRequestDispatch,
  ProspectProviderRequestEvent,
  ProspectProviderRequestLedger,
  ProspectRunEvent,
  ProspectRunShard,
  ProspectSearchRun,
  ProspectStrategySourcePosition
} from "../types.js";

export class ProspectExecutionKernelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProspectExecutionKernelError";
    this.code = code;
  }
}

export interface ProspectExecutionClaim {
  lease: ProspectExecutionLease;
  attempt: ProspectExecutionAttempt;
  claimToken: string;
  run: ProspectSearchRun;
  shard: ProspectRunShard;
  job: AgentJob;
}

export interface ProspectExecutionKernelOptions {
  store: CrmStore;
  workerId: string;
  allowedRunIds?: Iterable<string>;
  allowPersistedRuns?: boolean;
  claimSecret: string;
  cursorSecret?: string;
  providerRequestIdempotencySecret?: string;
  providerRequestEnvelopeSecret?: string;
  providerResponseEnvelopeSecret?: string;
  providerRawEnvelopeSecret?: string;
  providerRawIdentitySecret?: string;
  providerRawPolicies?: Readonly<
    Record<string, ProspectProviderRawPolicy>
  >;
  instanceId?: string;
  leaseMs?: number;
  deadlineMs?: number;
  throttleIntervalMs?: number;
}

export interface ProspectExecutionProviderDispatcher {
  dispatch(
    request: FakeProspectProviderDispatchRequest,
    providerRequest?: FakeProspectProviderRequest
  ): Promise<FakeProspectProviderResponse>;
}

export interface ProspectPreparedProviderRequest {
  ledger: ProspectProviderRequestLedger;
  dispatchRequest: FakeProspectProviderDispatchRequest;
  providerRequest: FakeProspectProviderRequest;
}

export interface StartPreparedProviderDispatchReady {
  ready: true;
  ledger: ProspectProviderRequestLedger;
  dispatch: ProspectProviderRequestDispatch;
  dispatchRequest: FakeProspectProviderDispatchRequest;
  providerRequest: FakeProspectProviderRequest;
}

export interface StartPreparedProviderDispatchDeferred {
  ready: false;
  retryAfterAt: string;
}

export type StartPreparedProviderDispatchResult =
  | StartPreparedProviderDispatchReady
  | StartPreparedProviderDispatchDeferred;

export interface DispatchPreparedProviderRequestResponseReceived {
  kind: "response_received";
  ledger: ProspectProviderRequestLedger;
  dispatch: ProspectProviderRequestDispatch;
  response: FakeProspectProviderResponse;
}

export interface DispatchPreparedProviderRequestDeferred {
  kind: "throttled";
  retryAfterAt: string;
}

export type DispatchPreparedProviderRequestResult =
  | DispatchPreparedProviderRequestResponseReceived
  | DispatchPreparedProviderRequestDeferred;

export interface BeginRequestReady {
  ready: true;
  request: {
    runId: string;
    shardId: string;
    providerCode: string;
    checkpointNo: number;
    checkpointCallNo: number;
    cursor: string;
    requestHash: string;
  };
  attempt: ProspectExecutionAttempt;
}

export interface BeginRequestDeferred {
  ready: false;
  retryAfterAt: string;
}

export type BeginRequestResult = BeginRequestReady | BeginRequestDeferred;

export interface CompletePageResult {
  accepted: boolean;
  lateCancellation: boolean;
  page?: ProspectExecutionPage;
  runStatus: ProspectSearchRun["status"];
  shardStatus: ProspectRunShard["status"];
}

export interface FailRequestResult {
  retryScheduled: boolean;
  lateCancellation: boolean;
  retryAfterAt?: string;
  runStatus: ProspectSearchRun["status"];
  shardStatus: ProspectRunShard["status"];
}

export interface SettlePersistedProviderResponseResult {
  kind: "success" | "failure" | "cancelled_late";
  idempotent: boolean;
  ledger: ProspectProviderRequestLedger;
  attempt: ProspectExecutionAttempt;
  accountingEvidence: ProspectProviderRequestAccountingEvidence;
  page?: ProspectExecutionPage;
  rawBatch?: AppendProspectSourceRawBatchResult;
  retryScheduled: boolean;
  retryAfterAt: string;
  runStatus: ProspectSearchRun["status"];
  shardStatus: ProspectRunShard["status"];
}
