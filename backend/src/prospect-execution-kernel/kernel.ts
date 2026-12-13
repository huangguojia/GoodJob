// kernel 类骨架：字段、构造函数，以及 61 个方法的转发。
// 方法实现按职责放在同目录的 envelope / provider-request / provider-response /
// run-lifecycle / run-completion 里；转发保持原签名，调用点与类型零变化。
// 字段由 private 放宽为 public（TS 的 private 是类作用域，类体外访问会报 TS2341），
// 运行时行为不变。
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import {
  PROSPECT_SOURCE_RAW_SCHEMA_VERSION,
  ProspectSourceRawError,
  appendProspectSourceRawBatch,
  normalizeProspectProviderSourceRecords,
  prospectProviderRawArtifactHash
} from "../prospect-source-raw.js";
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
import { DEFAULT_DEADLINE_MS, DEFAULT_LEASE_MS } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";
import type { DispatchPreparedProviderRequestResponseReceived, ProspectExecutionKernelOptions, ProspectExecutionProviderDispatcher, SettlePersistedProviderResponseResult } from "./types.js";
import { encryptProviderRequestEnvelopeImpl } from "./envelope.js";
import { providerRequestEnvelopeAadImpl } from "./envelope.js";
import { decryptProviderRequestEnvelopeImpl } from "./envelope.js";
import { providerResponseEnvelopeAadImpl } from "./envelope.js";
import { encryptProviderResponseEnvelopeImpl } from "./envelope.js";
import { decryptProviderResponseEnvelopeImpl } from "./envelope.js";
import { encryptCursorImpl } from "./envelope.js";
import { cursorAadImpl } from "./envelope.js";
import { decryptCursorImpl } from "./envelope.js";
import { claimTokenHmacImpl } from "./envelope.js";
import { assertClaimTokenImpl } from "./envelope.js";
import { sourcePositionAadImpl } from "./envelope.js";
import { encryptSourcePositionCursorImpl } from "./envelope.js";
import { decryptSourcePositionCursorImpl } from "./envelope.js";
import { sourcePositionScopeImpl } from "./envelope.js";
import { createCheckpointImpl } from "./envelope.js";
import { upsertSourcePositionImpl } from "./envelope.js";
import { prepareProviderRequestImpl } from "./provider-request.js";
import { startPreparedProviderDispatchImpl } from "./provider-request.js";
import { dispatchPreparedProviderRequestImpl } from "./provider-request.js";
import { settlePreparedProviderRequestsBeforeDispatchImpl } from "./provider-request.js";
import { transitionProviderDispatchOutcomeUnknownImpl } from "./provider-request.js";
import { terminateProviderRequestAsOutcomeUnknownImpl } from "./provider-request.js";
import { providerConnectionIdImpl } from "./provider-request.js";
import { providerRequestQuotaImpl } from "./provider-request.js";
import { persistPreparedProviderResponseImpl } from "./provider-response.js";
import { settlePersistedProviderResponseImpl } from "./provider-response.js";
import { persistSettledProviderRawBatchImpl } from "./provider-response.js";
import { persistedProviderResponseImpl } from "./provider-response.js";
import { verifiedProviderResponseImpl } from "./provider-response.js";
import { providerResponseFactsImpl } from "./provider-response.js";
import { appendSettledProviderRawFactsImpl } from "./provider-response.js";
import { isRawCapableProviderSuccessImpl } from "./provider-response.js";
import { startImpl } from "./run-lifecycle.js";
import { claimNextImpl } from "./run-lifecycle.js";
import { claimableCandidatesImpl } from "./run-lifecycle.js";
import { beginRequestImpl } from "./run-lifecycle.js";
import { completePageImpl } from "./run-lifecycle.js";
import { failRequestImpl } from "./run-lifecycle.js";
import { requestPauseImpl } from "./run-lifecycle.js";
import { resumeImpl } from "./run-lifecycle.js";
import { requestCancelImpl } from "./run-lifecycle.js";
import { heartbeatImpl } from "./run-lifecycle.js";
import { executeNextImpl } from "./run-lifecycle.js";
import { recoverLeasesInMutationImpl } from "./run-completion.js";
import { recoverExpiredLeasesImpl } from "./run-completion.js";
import { activeLeaseImpl } from "./run-completion.js";
import { releaseLeaseImpl } from "./run-completion.js";
import { assertStartedImpl } from "./run-completion.js";
import { verifyAllowedRunsExistImpl } from "./run-completion.js";
import { isRunAllowedImpl } from "./run-completion.js";
import { settlePauseIfReadyImpl } from "./run-completion.js";
import { finishRunIfTerminalImpl } from "./run-completion.js";
import { finishShardImpl } from "./run-completion.js";
import { finishShardAfterPersistedResponseImpl } from "./run-completion.js";
import { finishQueuedShardsAtGlobalLimitImpl } from "./run-completion.js";
import { fallbackRetryAtImpl } from "./run-completion.js";
import { runGlobalResultLimitImpl } from "./run-completion.js";
import { runAcceptedCountImpl } from "./run-completion.js";
import { parentJobImpl } from "./run-completion.js";
import { childJobImpl } from "./run-completion.js";

export class ProspectExecutionKernel {
public readonly store: CrmStore;
public readonly workerId: string;
public readonly allowedRunIds: ReadonlySet<string>;
public readonly allowPersistedRuns: boolean;
public readonly claimSecret: string;
public readonly cursorKey: Buffer;
public readonly providerRequestIdempotencySecret: string;
public readonly providerRequestEnvelopeKey: Buffer;
public readonly providerResponseEnvelopeKey: Buffer;
public readonly providerRawEnvelopeSecret: string;
public readonly providerRawIdentitySecret: string;
public readonly providerRawPolicies:
    ReadonlyMap<string, ProspectProviderRawPolicy>;
public readonly instanceId: string;
public readonly leaseMs: number;
public readonly deadlineMs: number;
public readonly throttleIntervalMs: number;
public kernelEpoch = 0;

constructor(options: ProspectExecutionKernelOptions) {
    const allowedRunIds = new Set(
      [...(options.allowedRunIds || [])]
        .map((item) => item.trim())
        .filter(Boolean)
    );
    const allowPersistedRuns = options.allowPersistedRuns === true;
    if (process.env.NODE_ENV !== "test" && !allowPersistedRuns) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PERSISTED_RUN_SCOPE_REQUIRED",
        "生产执行内核必须显式启用持久化运行作用域"
      );
    }
    if (!allowPersistedRuns && !allowedRunIds.size) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_ALLOWED_RUNS_REQUIRED",
        "测试执行内核必须显式提供非空 allowedRunIds"
      );
    }
    if (Buffer.byteLength(options.claimSecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CLAIM_SECRET_WEAK",
        "测试执行内核 claimSecret 至少需要 32 字节"
      );
    }
    const cursorSecret = options.cursorSecret || options.claimSecret;
    if (Buffer.byteLength(cursorSecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CURSOR_SECRET_WEAK",
        "测试执行内核 cursorSecret 至少需要 32 字节"
      );
    }
    const providerRequestIdempotencySecret =
      options.providerRequestIdempotencySecret
      || createHmac("sha256", options.claimSecret)
        .update("goodjob-provider-request-idempotency-v1")
        .digest("hex");
    if (Buffer.byteLength(providerRequestIdempotencySecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_IDEMPOTENCY_SECRET_WEAK",
        "测试执行内核 Provider 请求幂等密钥至少需要 32 字节"
      );
    }
    const providerRequestEnvelopeSecret =
      options.providerRequestEnvelopeSecret
      || createHmac("sha256", options.claimSecret)
        .update("goodjob-provider-request-envelope-v1")
        .digest("hex");
    if (Buffer.byteLength(providerRequestEnvelopeSecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_ENVELOPE_SECRET_WEAK",
        "测试执行内核 Provider 请求信封密钥至少需要 32 字节"
      );
    }
    const providerResponseEnvelopeSecret =
      options.providerResponseEnvelopeSecret
      || createHmac("sha256", options.claimSecret)
        .update("goodjob-provider-response-envelope-v1")
        .digest("hex");
    if (Buffer.byteLength(providerResponseEnvelopeSecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_SECRET_WEAK",
        "测试执行内核 Provider 响应信封密钥至少需要 32 字节"
      );
    }
    const providerRawEnvelopeSecret =
      options.providerRawEnvelopeSecret
      || createHmac("sha256", options.claimSecret)
        .update("goodjob-provider-raw-envelope-v1")
        .digest("hex");
    if (Buffer.byteLength(providerRawEnvelopeSecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_ENVELOPE_SECRET_WEAK",
        "测试执行内核 Provider 原始记录加密密钥至少需要 32 字节"
      );
    }
    const providerRawIdentitySecret =
      options.providerRawIdentitySecret
      || createHmac("sha256", options.claimSecret)
        .update("goodjob-provider-raw-identity-v1")
        .digest("hex");
    if (Buffer.byteLength(providerRawIdentitySecret, "utf8") < 32) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RAW_IDENTITY_SECRET_WEAK",
        "测试执行内核 Provider 原始记录身份密钥至少需要 32 字节"
      );
    }
    const providerRawPolicies = new Map<
      string,
      ProspectProviderRawPolicy
    >();
    for (const [rawProviderCode, rawPolicy] of Object.entries(
      options.providerRawPolicies || {}
    )) {
      const providerCode = rawProviderCode.trim();
      if (!providerCode
        || !rawPolicy
        || typeof rawPolicy.licensePolicy !== "string"
        || !rawPolicy.licensePolicy.trim()
        || typeof rawPolicy.retentionPolicy !== "string"
        || !rawPolicy.retentionPolicy.trim()
        || !Number.isInteger(rawPolicy.retentionDays)
        || rawPolicy.retentionDays < 1
        || rawPolicy.retentionDays > 3_650) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_PROVIDER_RAW_POLICY_INVALID",
          "测试执行内核 Provider 原始记录许可或保留策略无效"
        );
      }
      providerRawPolicies.set(providerCode, {
        licensePolicy: rawPolicy.licensePolicy.trim(),
        retentionPolicy: rawPolicy.retentionPolicy.trim(),
        retentionDays: rawPolicy.retentionDays
      });
    }
    if (!options.workerId.trim()) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_WORKER_ID_REQUIRED",
        "测试执行内核必须提供 workerId"
      );
    }
    this.store = options.store;
    this.workerId = options.workerId.trim();
    this.allowedRunIds = allowedRunIds;
    this.allowPersistedRuns = allowPersistedRuns;
    this.claimSecret = options.claimSecret;
    this.cursorKey = createHash("sha256").update(cursorSecret).digest();
    this.providerRequestIdempotencySecret =
      providerRequestIdempotencySecret;
    this.providerRequestEnvelopeKey = createHash("sha256")
      .update("goodjob-provider-request-envelope-key-v1\u001f")
      .update(providerRequestEnvelopeSecret)
      .digest();
    this.providerResponseEnvelopeKey = createHash("sha256")
      .update("goodjob-provider-response-envelope-key-v1\u001f")
      .update(providerResponseEnvelopeSecret)
      .digest();
    this.providerRawEnvelopeSecret = providerRawEnvelopeSecret;
    this.providerRawIdentitySecret = providerRawIdentitySecret;
    this.providerRawPolicies = providerRawPolicies;
    this.instanceId = options.instanceId?.trim() || `kernel_${randomUUID()}`;
    this.leaseMs = Math.max(1_000, Math.trunc(
      options.leaseMs ?? DEFAULT_LEASE_MS
    ));
    this.deadlineMs = Math.max(this.leaseMs, Math.trunc(
      options.deadlineMs ?? DEFAULT_DEADLINE_MS
    ));
    this.throttleIntervalMs = Math.max(
      0,
      Math.trunc(options.throttleIntervalMs ?? 0)
    );
  }

  // —— 信封与 cursor 加解密、AAD、sourcePosition 编解码、checkpoint 落库（实现在 ./envelope.ts）——

  encryptProviderRequestEnvelope(ledger: Parameters<
      ProspectExecutionKernel["providerRequestEnvelopeAad"]
    >[0],
    value: unknown) {
    return encryptProviderRequestEnvelopeImpl.call(this, ledger, value);
  }

  providerRequestEnvelopeAad(ledger: Pick<
      ProspectProviderRequestLedger,
      "id" | "teamId" | "ownerId" | "runId" | "shardId" | "jobId"
        | "checkpointNo" | "logicalRequestNo" | "providerCode"
        | "connectionId" | "endpointCode" | "idempotencyKey" | "requestHash"
    >) {
    return providerRequestEnvelopeAadImpl.call(this, ledger);
  }

  decryptProviderRequestEnvelope(ledger: ProspectProviderRequestLedger) {
    return decryptProviderRequestEnvelopeImpl.call(this, ledger);
  }

  providerResponseEnvelopeAad(ledger: Pick<
      ProspectProviderRequestLedger,
      "id" | "teamId" | "ownerId" | "runId" | "shardId" | "jobId"
        | "requestHash" | "idempotencyKey" | "externalRequestId"
        | "responseHash" | "responseEvidenceRef"
    >,
    dispatch: Pick<ProspectProviderRequestDispatch, "id" | "attemptId">) {
    return providerResponseEnvelopeAadImpl.call(this, ledger, dispatch);
  }

  encryptProviderResponseEnvelope(ledger: Parameters<
      ProspectExecutionKernel["providerResponseEnvelopeAad"]
    >[0],
    dispatch: Parameters<
      ProspectExecutionKernel["providerResponseEnvelopeAad"]
    >[1],
    value: unknown) {
    return encryptProviderResponseEnvelopeImpl.call(this, ledger, dispatch, value);
  }

  decryptProviderResponseEnvelope(ledger: ProspectProviderRequestLedger,
    dispatch: ProspectProviderRequestDispatch) {
    return decryptProviderResponseEnvelopeImpl.call(this, ledger, dispatch);
  }

  encryptCursor(cursor: string,
    input: Parameters<ProspectExecutionKernel["cursorAad"]>[0]) {
    return encryptCursorImpl.call(this, cursor, input);
  }

  cursorAad(input: {
    teamId: string;
    runId: string;
    shardId: string;
    providerCode: string;
    runEpoch: number;
    checkpointNo: number;
  }) {
    return cursorAadImpl.call(this, input);
  }

  decryptCursor(encrypted: string,
    expectedHash: string,
    input: Parameters<ProspectExecutionKernel["cursorAad"]>[0]) {
    return decryptCursorImpl.call(this, encrypted, expectedHash, input);
  }

  claimTokenHmac(lease: Pick<
      ProspectExecutionLease,
      "id" | "teamId" | "runId" | "jobId" | "kernelEpoch"
        | "runEpoch" | "fenceToken"
    >,
    claimToken: string) {
    return claimTokenHmacImpl.call(this, lease, claimToken);
  }

  assertClaimToken(lease: ProspectExecutionLease,
    claimToken: string) {
    return assertClaimTokenImpl.call(this, lease, claimToken);
  }

  sourcePositionAad(position: Pick<
    ProspectStrategySourcePosition,
    "id" | "identityHash" | "teamId" | "ownerId" | "providerCode"
  >) {
    return sourcePositionAadImpl.call(this, position);
  }

  encryptSourcePositionCursor(cursor: string,
    position: Parameters<
      ProspectExecutionKernel["sourcePositionAad"]
    >[0]) {
    return encryptSourcePositionCursorImpl.call(this, cursor, position);
  }

  decryptSourcePositionCursor(position: ProspectStrategySourcePosition) {
    return decryptSourcePositionCursorImpl.call(this, position);
  }

  sourcePositionScope(input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    connectionId: string;
  }) {
    return sourcePositionScopeImpl.call(this, input);
  }

  createCheckpoint(input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    job: AgentJob;
    now: string;
    cursor?: string;
    completionReason?: string;
  }): ProspectExecutionCheckpoint {
    return createCheckpointImpl.call(this, input);
  }

  upsertSourcePosition(input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    page: ProspectExecutionPage;
    connectionId: string;
    cursor: string;
    hasMore: boolean;
    now: string;
    onlyIfMissing?: boolean;
  }) {
    return upsertSourcePositionImpl.call(this, input);
  }

  // —— provider 请求的组装、派发、派发前结算与 outcome-unknown 迁移（实现在 ./provider-request.ts）——

  async prepareProviderRequest(input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    return prepareProviderRequestImpl.call(this, input);
  }

  async startPreparedProviderDispatch(input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
    now?: string;
  }) {
    return startPreparedProviderDispatchImpl.call(this, input);
  }

  async dispatchPreparedProviderRequest(provider: ProspectExecutionProviderDispatcher,
    input: {
      leaseId: string;
      claimToken: string;
      ledgerId: string;
      now?: string;
    }) {
    return dispatchPreparedProviderRequestImpl.call(this, provider, input);
  }

  settlePreparedProviderRequestsBeforeDispatch(run: ProspectSearchRun,
    now: string) {
    return settlePreparedProviderRequestsBeforeDispatchImpl.call(this, run, now);
  }

  transitionProviderDispatchOutcomeUnknown(input: {
    lease: ProspectExecutionLease;
    attempt: ProspectExecutionAttempt;
    now: string;
    reason: string;
  }) {
    return transitionProviderDispatchOutcomeUnknownImpl.call(this, input);
  }

  terminateProviderRequestAsOutcomeUnknown(input: {
    leaseId: string;
    claimToken: string;
    now: string;
    reason: string;
  }) {
    return terminateProviderRequestAsOutcomeUnknownImpl.call(this, input);
  }

  providerConnectionId(input: {
    teamId: string;
    ownerId: string;
    providerCode: string;
  }) {
    return providerConnectionIdImpl.call(this, input);
  }

  providerRequestQuota(input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    checkpoint: ProspectExecutionCheckpoint;
  }) {
    return providerRequestQuotaImpl.call(this, input);
  }

  // —— provider 响应的校验、持久化、raw facts 与结算（实现在 ./provider-response.ts）——

  async persistPreparedProviderResponse(input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
    response: FakeProspectProviderResponse;
    now?: string;
  }): Promise<DispatchPreparedProviderRequestResponseReceived> {
    return persistPreparedProviderResponseImpl.call(this, input);
  }

  async settlePersistedProviderResponse(input: {
    teamId: string;
    ownerId: string;
    runId: string;
    ledgerId: string;
    expectedResponseHash: string;
    now?: string;
  }): Promise<SettlePersistedProviderResponseResult> {
    return settlePersistedProviderResponseImpl.call(this, input);
  }

  async persistSettledProviderRawBatch(input: {
    teamId: string;
    ownerId: string;
    runId: string;
    ledgerId: string;
    expectedResponseHash: string;
    expectedSettlementHash: string;
  }): Promise<AppendProspectSourceRawBatchResult> {
    return persistSettledProviderRawBatchImpl.call(this, input);
  }

  persistedProviderResponse(input: {
    leaseId: string;
    claimToken: string;
    ledgerId: string;
  }): DispatchPreparedProviderRequestResponseReceived | null {
    return persistedProviderResponseImpl.call(this, input);
  }

  verifiedProviderResponse(ledger: ProspectProviderRequestLedger,
    dispatch: ProspectProviderRequestDispatch) {
    return verifiedProviderResponseImpl.call(this, ledger, dispatch);
  }

  providerResponseFacts(dispatchRequest: FakeProspectProviderDispatchRequest,
    response: FakeProspectProviderResponse) {
    return providerResponseFactsImpl.call(this, dispatchRequest, response);
  }

  appendSettledProviderRawFacts(input: {
    ledger: ProspectProviderRequestLedger;
    attempt: ProspectExecutionAttempt;
    page: ProspectExecutionPage;
    response: FakeProspectProviderResponse;
    requireExisting: boolean;
  }) {
    return appendSettledProviderRawFactsImpl.call(this, input);
  }

  isRawCapableProviderSuccess(step: FakeProspectProviderSuccess | FakeProspectProviderFailure): step is FakeProspectProviderSuccess & {
    responseSchemaVersion: typeof PROSPECT_SOURCE_RAW_SCHEMA_VERSION;
    rawArtifactHash: string;
    sourceRecords: ProspectProviderSourceRecordInput[];
  } {
    return isRawCapableProviderSuccessImpl.call(this, step);
  }

  // —— run 的启动、领取、请求开始/完成/失败、暂停恢复取消与心跳（实现在 ./run-lifecycle.ts）——

  async start(now = new Date().toISOString()) {
    return startImpl.call(this, now);
  }

  async claimNext(now = new Date().toISOString()) {
    return claimNextImpl.call(this, now);
  }

  claimableCandidates(now: string) {
    return claimableCandidatesImpl.call(this, now);
  }

  async beginRequest(input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    return beginRequestImpl.call(this, input);
  }

  async completePage(input: {
    leaseId: string;
    claimToken: string;
    result: FakeProspectProviderSuccess;
    responseHash: string;
    now?: string;
  }) {
    return completePageImpl.call(this, input);
  }

  async failRequest(input: {
    leaseId: string;
    claimToken: string;
    result: FakeProspectProviderFailure;
    responseHash: string;
    now?: string;
  }) {
    return failRequestImpl.call(this, input);
  }

  async requestPause(runId: string,
    now = new Date().toISOString()) {
    return requestPauseImpl.call(this, runId, now);
  }

  async resume(runId: string, now = new Date().toISOString()) {
    return resumeImpl.call(this, runId, now);
  }

  async requestCancel(runId: string,
    now = new Date().toISOString()) {
    return requestCancelImpl.call(this, runId, now);
  }

  async heartbeat(input: {
    leaseId: string;
    claimToken: string;
    now?: string;
  }) {
    return heartbeatImpl.call(this, input);
  }

  async executeNext(provider: {
      search(request: {
        runId: string;
        shardId: string;
        providerCode: string;
        checkpointNo: number;
        checkpointCallNo: number;
        cursor: string;
        requestHash: string;
      }): Promise<{
        step: FakeProspectProviderSuccess | FakeProspectProviderFailure;
        responseHash: string;
      }>;
    },
    now = new Date().toISOString()) {
    return executeNextImpl.call(this, provider, now);
  }

  // —— 租约回收、shard 收尾、全局上限与作业树查询（实现在 ./run-completion.ts）——

  recoverLeasesInMutation(now: string, previousKernelOnly: boolean) {
    return recoverLeasesInMutationImpl.call(this, now, previousKernelOnly);
  }

  async recoverExpiredLeases(now = new Date().toISOString()) {
    return recoverExpiredLeasesImpl.call(this, now);
  }

  activeLease(input: {
    leaseId: string;
    claimToken: string;
    now: string;
    allowCancelledEpoch?: boolean;
  }) {
    return activeLeaseImpl.call(this, input);
  }

  releaseLease(lease: ProspectExecutionLease,
    now: string,
    reason: string) {
    return releaseLeaseImpl.call(this, lease, now, reason);
  }

  assertStarted() {
    return assertStartedImpl.call(this);
  }

  verifyAllowedRunsExist() {
    return verifyAllowedRunsExistImpl.call(this);
  }

  isRunAllowed(runId: string) {
    return isRunAllowedImpl.call(this, runId);
  }

  settlePauseIfReady(run: ProspectSearchRun, now: string) {
    return settlePauseIfReadyImpl.call(this, run, now);
  }

  finishRunIfTerminal(run: ProspectSearchRun, now: string) {
    return finishRunIfTerminalImpl.call(this, run, now);
  }

  finishShard(input: {
      run: ProspectSearchRun;
      shard: ProspectRunShard;
      job: AgentJob;
      lease: ProspectExecutionLease;
      checkpointAcceptedCount: number;
      now: string;
      status: "succeeded" | "succeeded_empty" | "partial_success" | "failed";
      errorCode?: string;
      errorMessage?: string;
    }) {
    return finishShardImpl.call(this, input);
  }

  finishShardAfterPersistedResponse(input: {
      run: ProspectSearchRun;
      shard: ProspectRunShard;
      job: AgentJob;
      checkpointAcceptedCount: number;
      fenceToken: number;
      now: string;
      status: "succeeded" | "succeeded_empty" | "partial_success" | "failed";
      errorCode?: string;
      errorMessage?: string;
    }) {
    return finishShardAfterPersistedResponseImpl.call(this, input);
  }

  finishQueuedShardsAtGlobalLimit(run: ProspectSearchRun, now: string) {
    return finishQueuedShardsAtGlobalLimitImpl.call(this, run, now);
  }

  fallbackRetryAt(input: {
    runId: string;
    shardId: string;
    checkpointNo: number;
    checkpointCallNo: number;
    now: string;
  }) {
    return fallbackRetryAtImpl.call(this, input);
  }

  runGlobalResultLimit(run: ProspectSearchRun) {
    return runGlobalResultLimitImpl.call(this, run);
  }

  runAcceptedCount(run: ProspectSearchRun) {
    return runAcceptedCountImpl.call(this, run);
  }

  parentJob(run: ProspectSearchRun) {
    return parentJobImpl.call(this, run);
  }

  childJob(run: ProspectSearchRun, shard: ProspectRunShard) {
    return childJobImpl.call(this, run, shard);
  }
}
