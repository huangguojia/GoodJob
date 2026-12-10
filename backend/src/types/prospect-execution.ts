// 搜客执行内核（租约/尝试/请求台账/原始批次/来源位点）
import { ProspectProviderAccountingProvenance } from "./prospect.js";

export type ProspectExecutionLeaseStatus =
  | "active"
  | "released"
  | "expired";

export type ProspectExecutionAttemptStatus =
  | "claimed"
  | "request_started"
  | "succeeded"
  | "failed"
  | "request_outcome_unknown"
  | "cancelled_late";

export type ProspectExecutionCostKind =
  | "actual"
  | "estimated"
  | "unknown";

export type ProspectExecutionEventType =
  | "kernel_started"
  | "lease_claimed"
  | "lease_heartbeat"
  | "request_started"
  | "page_accepted"
  | "retry_scheduled"
  | "pause_settled"
  | "cancel_settled"
  | "lease_recovered"
  | "shard_completed"
  | "run_completed";

export interface ProspectExecutionKernelState {
  id: "search_execution_kernel_v1";
  kernelEpoch: number;
  instanceId: string;
  startedAt: string;
  updatedAt: string;
}

export interface ProspectExecutionCheckpoint {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  providerCode: string;
  runEpoch: number;
  checkpointNo: number;
  encryptedCursor: string;
  cursorHash: string;
  pageSequence: number;
  totalCallCount: number;
  checkpointCallCount: number;
  acceptedCount: number;
  rawCount: number;
  invalidCount: number;
  duplicateCount: number;
  retryAfterAt: string;
  lastErrorCode: string;
  lastErrorMessage: string;
  partial: boolean;
  completionReason: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export type ProspectStrategySourcePositionStatus =
  | "continuable"
  | "exhausted";

export interface ProspectStrategySourcePosition {
  id: string;
  identityHash: string;
  teamId: string;
  ownerId: string;
  campaignId: string;
  campaignVersion: number;
  strategyId: string;
  providerCode: string;
  queryFingerprint: string;
  connectionId: string;
  endpointCode: string;
  adapterVersion: string;
  contractVersion: string;
  catalogVersion: string;
  timeWindowMode: "all" | "fixed";
  timeWindowFrom: string;
  timeWindowTo: string;
  status: ProspectStrategySourcePositionStatus;
  encryptedCursor: string;
  cursorHash: string;
  sourceRunId: string;
  sourceShardId: string;
  sourcePageId: string;
  sourceCheckpointNo: number;
  sourcePageSequence: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProspectExecutionLease {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  kernelEpoch: number;
  runEpoch: number;
  fenceToken: number;
  claimTokenHmac: string;
  workerId: string;
  status: ProspectExecutionLeaseStatus;
  claimedAt: string;
  heartbeatAt: string;
  expiresAt: string;
  deadlineAt: string;
  requestStartedAt: string;
  releasedAt: string;
  releaseReason: string;
  version: number;
}

export interface ProspectExecutionAttempt {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  leaseId: string;
  providerCode: string;
  checkpointNo: number;
  checkpointCallNo: number;
  providerAttemptNo: number;
  status: ProspectExecutionAttemptStatus;
  requestHash: string;
  responseHash: string;
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
  retryAfterAt: string;
  usageJson: string;
  costKind: ProspectExecutionCostKind;
  costAmount: number | null;
  currency: string;
  startedAt: string;
  finishedAt: string;
  createdAt: string;
  version: number;
}

export type ProspectProviderRequestStatus =
  | "prepared"
  | "dispatch_started"
  | "dispatch_confirmed"
  | "response_received"
  | "outcome_unknown"
  | "settled"
  | "cancelled_late";

export type ProspectProviderRequestSettlementKind =
  | ""
  | "success"
  | "failure"
  | "cancelled_before_dispatch"
  | "cancelled_late";

export type ProspectProviderRequestDispatchOperation =
  | "dispatch"
  | "query_by_idempotency_key"
  | "query_by_external_request_id";

export type ProspectProviderRequestDispatchStatus =
  | "started"
  | "confirmed"
  | "response_received"
  | "outcome_unknown"
  | "rejected";

export interface ProspectProviderRequestLedger {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  originAttemptId: string;
  checkpointNo: number;
  logicalRequestNo: number;
  providerCode: string;
  connectionId: string;
  connectionRevision: string;
  connectionConfigHash: string;
  endpointCode: string;
  adapterVersion: string;
  contractVersion: string;
  requestSchemaVersion: string;
  idempotencyKey: string;
  requestHash: string;
  encryptedRequestEnvelope: string;
  requestEvidenceRef: string;
  status: ProspectProviderRequestStatus;
  externalRequestId: string;
  dispatchConfirmationRef: string;
  encryptedResponseEnvelope: string;
  responseEvidenceRef: string;
  responseHash: string;
  rawResponseHash: string;
  normalizedResultHash: string;
  responseAccountingEvidenceHash: string;
  httpStatus: number | null;
  providerOutcomeCode: string;
  settlementKind: ProspectProviderRequestSettlementKind;
  settlementHash: string;
  unknownReason: string;
  errorCode: string;
  kernelEpochAtPrepare: number;
  runEpochAtPrepare: number;
  fenceTokenAtPrepare: number;
  leaseIdAtPrepare: string;
  preparedAt: string;
  dispatchStartedAt: string;
  dispatchConfirmedAt: string;
  responseReceivedAt: string;
  unknownAt: string;
  settledAt: string;
  cancelledLateAt: string;
  updatedAt: string;
  version: number;
}

export interface ProspectProviderRequestDispatch {
  id: string;
  ledgerId: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  attemptId: string;
  dispatchNo: number;
  operation: ProspectProviderRequestDispatchOperation;
  status: ProspectProviderRequestDispatchStatus;
  idempotencyKey: string;
  requestHash: string;
  replayed: boolean;
  providerExecuted: boolean;
  externalRequestId: string;
  responseHash: string;
  errorCode: string;
  startedAt: string;
  confirmedAt: string;
  finishedAt: string;
  version: number;
}

export interface ProspectProviderRequestEvent {
  id: string;
  ledgerId: string;
  dispatchId: string;
  attemptId: string;
  teamId: string;
  ownerId: string;
  sequence: number;
  eventType: ProspectProviderRequestStatus;
  fromStatus: ProspectProviderRequestStatus | "";
  toStatus: ProspectProviderRequestStatus;
  detailHash: string;
  createdAt: string;
}

export interface ProspectProviderRequestAttemptBinding {
  id: string;
  ledgerId: string;
  attemptId: string;
  teamId: string;
  ownerId: string;
  bindingNo: number;
  createdAt: string;
}

export interface ProspectProviderRequestAccountingEvidence {
  id: string;
  ledgerId: string;
  teamId: string;
  ownerId: string;
  sequence: number;
  provenance: ProspectProviderAccountingProvenance;
  usageJson: string;
  costAmount: number | null;
  currency: string;
  evidenceRef: string;
  evidenceHash: string;
  estimationMethodVersion: string;
  createdAt: string;
}

export interface ProspectSourceRawBatch {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  attemptId: string;
  ledgerId: string;
  pageId: string;
  providerCode: string;
  connectionId: string;
  endpointCode: string;
  adapterVersion: string;
  responseSchemaVersion: "fake-provider-source-records-v1";
  responseHash: string;
  settlementHash: string;
  rawArtifactHash: string;
  recordCount: number;
  licensePolicy: string;
  retentionPolicy: string;
  retentionDays: number;
  retentionUntil: string;
  batchHash: string;
  createdAt: string;
}

export interface ProspectSourceRawRecord {
  id: string;
  teamId: string;
  ownerId: string;
  providerCode: string;
  connectionId: string;
  endpointCode: string;
  sourceIdentityHash: string;
  artifactHash: string;
  envelopeVersion: "provider-raw-v1";
  encryptedEnvelope: string;
  envelopeHash: string;
  firstObservedAt: string;
  recordHash: string;
  createdAt: string;
}

export interface ProspectSourceRawHit {
  id: string;
  batchId: string;
  recordId: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  attemptId: string;
  ledgerId: string;
  pageId: string;
  ordinal: number;
  fetchedAt: string;
  hitHash: string;
  createdAt: string;
}

export interface ProspectExecutionPage {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  attemptId: string;
  providerCode: string;
  checkpointNo: number;
  pageSequence: number;
  payloadHash: string;
  acceptedCount: number;
  rawCount: number;
  invalidCount: number;
  duplicateCount: number;
  partial: boolean;
  createdAt: string;
}

export interface ProspectExecutionEvent {
  id: string;
  teamId: string;
  ownerId: string;
  runId: string;
  shardId: string;
  jobId: string;
  eventType: ProspectExecutionEventType;
  kernelEpoch: number;
  runEpoch: number;
  fenceToken: number;
  detailHash: string;
  createdAt: string;
}

export interface ProspectExecutionThrottleBucket {
  id: string;
  teamId: string;
  providerCode: string;
  connectionId: string;
  availableAt: string;
  version: number;
  updatedAt: string;
}
