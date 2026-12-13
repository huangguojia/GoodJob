// kernel 方法实现（第 1/5 组）：信封与 cursor 加解密、AAD、sourcePosition 编解码、checkpoint 落库。
// 方法体逐字搬自拆分前的 prospect-execution-kernel.ts（r99），只把「类方法」改成
// 「首参 this: ProspectExecutionKernel 的独立函数」，由 kernel.ts 的同名方法一行转发，调用点零改动。
import type { ProspectExecutionKernel } from "./kernel.js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { canonicalJsonStringify } from "../canonical-json.js";
import {
  PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
  prospectProviderAccountingEvidenceHash,
  prospectProviderAccountingEvidenceRef,
  prospectProviderDispatchConfirmationRef,
  prospectProviderRequestHash,
  prospectProviderRequestIdempotencyKey,
  prospectProviderResponseComponentHashes,
  prospectProviderResponseEvidenceRef,
  prospectProviderResponseHash,
  prospectProviderSettlementHash,
  sha256CanonicalJson
} from "../prospect-provider-request-ledger.js";
import {
  prospectStrategySourcePositionIdentity,
  prospectStrategySourcePositionIdentityHash
} from "../prospect-strategy-source-position.js";
import type {
  FakeProspectProviderDispatchRequest,
  FakeProspectProviderFailure,
  FakeProspectProviderRequest,
  FakeProspectProviderResponse,
  FakeProspectProviderSuccess
} from "../prospect-fake-provider.js";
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
import { PROVIDER_ENDPOINT_CODE, persistedSourcePositionIdentity } from "./helpers.js";
import { ProspectExecutionKernelError } from "./types.js";

export function encryptProviderRequestEnvelopeImpl(this: ProspectExecutionKernel, ledger: Parameters<
      ProspectExecutionKernel["providerRequestEnvelopeAad"]
    >[0],
    value: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      "aes-256-gcm",
      this.providerRequestEnvelopeKey,
      iv
    );
    cipher.setAAD(this.providerRequestEnvelopeAad(ledger));
    const encrypted = Buffer.concat([
      cipher.update(canonicalJsonStringify(value), "utf8"),
      cipher.final()
    ]);
    return [
      "provider-request-v1",
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      encrypted.toString("base64url")
    ].join(".");
  }

export function providerRequestEnvelopeAadImpl(this: ProspectExecutionKernel, ledger: Pick<
      ProspectProviderRequestLedger,
      "id" | "teamId" | "ownerId" | "runId" | "shardId" | "jobId"
        | "checkpointNo" | "logicalRequestNo" | "providerCode"
        | "connectionId" | "endpointCode" | "idempotencyKey" | "requestHash"
    >) {
    return Buffer.from(canonicalJsonStringify({
      contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
      ledgerId: ledger.id,
      teamId: ledger.teamId,
      ownerId: ledger.ownerId,
      runId: ledger.runId,
      shardId: ledger.shardId,
      jobId: ledger.jobId,
      checkpointNo: ledger.checkpointNo,
      logicalRequestNo: ledger.logicalRequestNo,
      providerCode: ledger.providerCode,
      connectionId: ledger.connectionId,
      endpointCode: ledger.endpointCode,
      idempotencyKey: ledger.idempotencyKey,
      requestHash: ledger.requestHash
    }), "utf8");
  }

export function decryptProviderRequestEnvelopeImpl(this: ProspectExecutionKernel, ledger: ProspectProviderRequestLedger) {
    const [version, ivText, tagText, payloadText] =
      ledger.encryptedRequestEnvelope.split(".");
    if (version !== "provider-request-v1"
      || !ivText
      || !tagText
      || !payloadText) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_ENVELOPE_INVALID",
        "Provider 请求信封格式无效"
      );
    }
    try {
      const iv = Buffer.from(ivText, "base64url");
      const tag = Buffer.from(tagText, "base64url");
      const payload = Buffer.from(payloadText, "base64url");
      if (iv.length !== 12
        || tag.length !== 16
        || !payload.length
        || iv.toString("base64url") !== ivText
        || tag.toString("base64url") !== tagText
        || payload.toString("base64url") !== payloadText) {
        throw new Error("invalid envelope encoding");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.providerRequestEnvelopeKey,
        iv,
        { authTagLength: 16 }
      );
      decipher.setAAD(this.providerRequestEnvelopeAad(ledger));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(payload),
        decipher.final()
      ]);
      return JSON.parse(plaintext.toString("utf8")) as {
        providerPayload: unknown;
        dispatchRequest: FakeProspectProviderDispatchRequest;
        providerRequest: FakeProspectProviderRequest;
      };
    } catch {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_ENVELOPE_INVALID",
        "Provider 请求信封完整性校验失败"
      );
    }
  }

export function providerResponseEnvelopeAadImpl(this: ProspectExecutionKernel, ledger: Pick<
      ProspectProviderRequestLedger,
      "id" | "teamId" | "ownerId" | "runId" | "shardId" | "jobId"
        | "requestHash" | "idempotencyKey" | "externalRequestId"
        | "responseHash" | "responseEvidenceRef"
    >,
    dispatch: Pick<ProspectProviderRequestDispatch, "id" | "attemptId">) {
    return Buffer.from(canonicalJsonStringify({
      contract: PROSPECT_PROVIDER_REQUEST_LEDGER_CONTRACT,
      envelopeVersion: "provider-response-v1",
      ledgerId: ledger.id,
      dispatchId: dispatch.id,
      attemptId: dispatch.attemptId,
      teamId: ledger.teamId,
      ownerId: ledger.ownerId,
      runId: ledger.runId,
      shardId: ledger.shardId,
      jobId: ledger.jobId,
      requestHash: ledger.requestHash,
      idempotencyKey: ledger.idempotencyKey,
      externalRequestId: ledger.externalRequestId,
      responseHash: ledger.responseHash,
      responseEvidenceRef: ledger.responseEvidenceRef
    }), "utf8");
  }

export function encryptProviderResponseEnvelopeImpl(this: ProspectExecutionKernel, ledger: Parameters<
      ProspectExecutionKernel["providerResponseEnvelopeAad"]
    >[0],
    dispatch: Parameters<
      ProspectExecutionKernel["providerResponseEnvelopeAad"]
    >[1],
    value: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      "aes-256-gcm",
      this.providerResponseEnvelopeKey,
      iv
    );
    cipher.setAAD(this.providerResponseEnvelopeAad(ledger, dispatch));
    const encrypted = Buffer.concat([
      cipher.update(canonicalJsonStringify(value), "utf8"),
      cipher.final()
    ]);
    return [
      "provider-response-v1",
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      encrypted.toString("base64url")
    ].join(".");
  }

export function decryptProviderResponseEnvelopeImpl(this: ProspectExecutionKernel, ledger: ProspectProviderRequestLedger,
    dispatch: ProspectProviderRequestDispatch) {
    const [version, ivText, tagText, payloadText] =
      ledger.encryptedResponseEnvelope.split(".");
    if (version !== "provider-response-v1"
      || !ivText
      || !tagText
      || !payloadText) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID",
        "Provider 响应信封格式无效"
      );
    }
    try {
      const iv = Buffer.from(ivText, "base64url");
      const tag = Buffer.from(tagText, "base64url");
      const payload = Buffer.from(payloadText, "base64url");
      if (iv.length !== 12
        || tag.length !== 16
        || !payload.length
        || iv.toString("base64url") !== ivText
        || tag.toString("base64url") !== tagText
        || payload.toString("base64url") !== payloadText) {
        throw new Error("invalid envelope encoding");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.providerResponseEnvelopeKey,
        iv,
        { authTagLength: 16 }
      );
      decipher.setAAD(this.providerResponseEnvelopeAad(ledger, dispatch));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(payload),
        decipher.final()
      ]);
      return JSON.parse(plaintext.toString("utf8")) as Omit<
        FakeProspectProviderResponse,
        "replayed"
      > & { providerOutcomeCode: string };
    } catch {
      throw new ProspectExecutionKernelError(
        "EXECUTION_PROVIDER_RESPONSE_ENVELOPE_INVALID",
        "Provider 响应信封完整性校验失败"
      );
    }
  }

export function encryptCursorImpl(this: ProspectExecutionKernel, cursor: string,
    input: Parameters<ProspectExecutionKernel["cursorAad"]>[0]) {
    if (!cursor) return { encrypted: "", hash: "" };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.cursorKey, iv);
    cipher.setAAD(this.cursorAad(input));
    const ciphertext = Buffer.concat([
      cipher.update(cursor, "utf8"),
      cipher.final()
    ]);
    const tag = cipher.getAuthTag();
    return {
      encrypted: [
        "v1",
        iv.toString("base64url"),
        tag.toString("base64url"),
        ciphertext.toString("base64url")
      ].join("."),
      hash: createHash("sha256").update(cursor).digest("hex")
    };
  }

export function cursorAadImpl(this: ProspectExecutionKernel, input: {
    teamId: string;
    runId: string;
    shardId: string;
    providerCode: string;
    runEpoch: number;
    checkpointNo: number;
  }) {
    return Buffer.from([
      input.teamId,
      input.runId,
      input.shardId,
      input.providerCode,
      input.runEpoch,
      input.checkpointNo
    ].join("\u001f"), "utf8");
  }

export function decryptCursorImpl(this: ProspectExecutionKernel, encrypted: string,
    expectedHash: string,
    input: Parameters<ProspectExecutionKernel["cursorAad"]>[0]) {
    if (!encrypted) {
      if (expectedHash) {
        throw new ProspectExecutionKernelError(
          "EXECUTION_CURSOR_INVALID",
          "执行游标密文与摘要状态不一致"
        );
      }
      return "";
    }
    const parts = encrypted.split(".");
    if (parts.length !== 4) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CURSOR_INVALID",
        "执行游标密文格式无效"
      );
    }
    const [version, ivText, tagText, ciphertextText] = parts;
    if (version !== "v1"
      || !ivText
      || !tagText
      || !ciphertextText
      || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CURSOR_INVALID",
        "执行游标密文或摘要格式无效"
      );
    }
    try {
      const decodeSegment = (text: string) => {
        if (!/^[A-Za-z0-9_-]+$/.test(text)) {
          throw new Error("invalid base64url");
        }
        const decoded = Buffer.from(text, "base64url");
        if (decoded.toString("base64url") !== text) {
          throw new Error("non-canonical base64url");
        }
        return decoded;
      };
      const iv = decodeSegment(ivText);
      const tag = decodeSegment(tagText);
      const ciphertext = decodeSegment(ciphertextText);
      if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
        throw new Error("invalid aes-gcm component length");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.cursorKey,
        iv,
        { authTagLength: 16 }
      );
      decipher.setAAD(this.cursorAad(input));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final()
      ]);
      const cursor = plaintext.toString("utf8");
      if (!cursor || !Buffer.from(cursor, "utf8").equals(plaintext)) {
        throw new Error("invalid cursor plaintext");
      }
      const actualHash = createHash("sha256").update(plaintext).digest();
      const persistedHash = Buffer.from(expectedHash, "hex");
      if (persistedHash.length !== actualHash.length
        || !timingSafeEqual(persistedHash, actualHash)) {
        throw new Error("cursor hash mismatch");
      }
      return cursor;
    } catch {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CURSOR_INVALID",
        "执行游标完整性校验失败"
      );
    }
  }

export function claimTokenHmacImpl(this: ProspectExecutionKernel, lease: Pick<
      ProspectExecutionLease,
      "id" | "teamId" | "runId" | "jobId" | "kernelEpoch"
        | "runEpoch" | "fenceToken"
    >,
    claimToken: string) {
    return createHmac("sha256", this.claimSecret)
      .update([
        lease.id,
        lease.teamId,
        lease.runId,
        lease.jobId,
        lease.kernelEpoch,
        lease.runEpoch,
        lease.fenceToken,
        claimToken
      ].join("\u001f"))
      .digest("hex");
  }

export function assertClaimTokenImpl(this: ProspectExecutionKernel, lease: ProspectExecutionLease,
    claimToken: string) {
    const expected = Buffer.from(lease.claimTokenHmac, "hex");
    const actual = Buffer.from(
      this.claimTokenHmac(lease, claimToken),
      "hex"
    );
    if (expected.length !== actual.length
      || !timingSafeEqual(expected, actual)) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_CLAIM_TOKEN_INVALID",
        "执行租约令牌无效"
      );
    }
  }

export function sourcePositionAadImpl(this: ProspectExecutionKernel, position: Pick<
    ProspectStrategySourcePosition,
    "id" | "identityHash" | "teamId" | "ownerId" | "providerCode"
  >) {
    return Buffer.from([
      "goodjob-prospect-strategy-source-position-cursor-v1",
      position.id,
      position.identityHash,
      position.teamId,
      position.ownerId,
      position.providerCode
    ].join("\u001f"), "utf8");
  }

export function encryptSourcePositionCursorImpl(this: ProspectExecutionKernel, cursor: string,
    position: Parameters<
      ProspectExecutionKernel["sourcePositionAad"]
    >[0]) {
    if (!cursor) return { encrypted: "", hash: "" };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.cursorKey, iv);
    cipher.setAAD(this.sourcePositionAad(position));
    const ciphertext = Buffer.concat([
      cipher.update(cursor, "utf8"),
      cipher.final()
    ]);
    const tag = cipher.getAuthTag();
    return {
      encrypted: [
        "v1",
        iv.toString("base64url"),
        tag.toString("base64url"),
        ciphertext.toString("base64url")
      ].join("."),
      hash: createHash("sha256").update(cursor).digest("hex")
    };
  }

export function decryptSourcePositionCursorImpl(this: ProspectExecutionKernel, position: ProspectStrategySourcePosition) {
    if (position.status !== "continuable"
      || !position.encryptedCursor
      || !/^[a-f0-9]{64}$/.test(position.cursorHash)) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_INVALID",
        "获客数据源续搜位置状态无效，已停止自动从头搜索"
      );
    }
    const parts = position.encryptedCursor.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_INVALID",
        "获客数据源续搜位置密文格式无效，已停止自动从头搜索"
      );
    }
    try {
      const decodeSegment = (text: string) => {
        if (!/^[A-Za-z0-9_-]+$/.test(text)) {
          throw new Error("invalid base64url");
        }
        const decoded = Buffer.from(text, "base64url");
        if (decoded.toString("base64url") !== text) {
          throw new Error("non-canonical base64url");
        }
        return decoded;
      };
      const iv = decodeSegment(parts[1] || "");
      const tag = decodeSegment(parts[2] || "");
      const ciphertext = decodeSegment(parts[3] || "");
      if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
        throw new Error("invalid aes-gcm component length");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.cursorKey,
        iv,
        { authTagLength: 16 }
      );
      decipher.setAAD(this.sourcePositionAad(position));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final()
      ]);
      const cursor = plaintext.toString("utf8");
      const actualHash = createHash("sha256").update(plaintext).digest();
      const expectedHash = Buffer.from(position.cursorHash, "hex");
      if (!cursor
        || !Buffer.from(cursor, "utf8").equals(plaintext)
        || expectedHash.length !== actualHash.length
        || !timingSafeEqual(expectedHash, actualHash)) {
        throw new Error("source position cursor integrity mismatch");
      }
      return cursor;
    } catch {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_INVALID",
        "获客数据源续搜位置完整性校验失败，已停止自动从头搜索"
      );
    }
  }

export function sourcePositionScopeImpl(this: ProspectExecutionKernel, input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    connectionId: string;
  }) {
    const identity = prospectStrategySourcePositionIdentity({
      ...input,
      endpointCode: PROVIDER_ENDPOINT_CODE
    });
    const identityHash =
      prospectStrategySourcePositionIdentityHash(identity);
    const matches = this.store.prospectStrategySourcePositions.filter(
      (item) =>
        item.teamId === identity.teamId
        && item.ownerId === identity.ownerId
        && item.identityHash === identityHash
    );
    if (matches.length > 1) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_CONFLICT",
        "获客数据源续搜位置存在重复作用域"
      );
    }
    const position = matches[0];
    if (position
      && !isDeepStrictEqual(
        persistedSourcePositionIdentity(position),
        identity
      )) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_CONFLICT",
        "获客数据源续搜位置身份摘要发生冲突"
      );
    }
    return { identity, identityHash, position };
  }

export function createCheckpointImpl(this: ProspectExecutionKernel, input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    job: AgentJob;
    now: string;
    cursor?: string;
    completionReason?: string;
  }): ProspectExecutionCheckpoint {
    const checkpointNo = 1;
    const encryptedCursor = this.encryptCursor(input.cursor || "", {
      teamId: input.run.teamId,
      runId: input.run.id,
      shardId: input.shard.id,
      providerCode: input.shard.providerCode,
      runEpoch: input.run.executionEpoch,
      checkpointNo
    });
    const checkpoint: ProspectExecutionCheckpoint = {
      id: `pexcp_${randomUUID()}`,
      teamId: input.run.teamId,
      ownerId: input.run.ownerId,
      runId: input.run.id,
      shardId: input.shard.id,
      jobId: input.job.id,
      providerCode: input.shard.providerCode,
      runEpoch: input.run.executionEpoch,
      checkpointNo,
      encryptedCursor: encryptedCursor.encrypted,
      cursorHash: encryptedCursor.hash,
      pageSequence: 0,
      totalCallCount: 0,
      checkpointCallCount: 0,
      acceptedCount: 0,
      rawCount: 0,
      invalidCount: 0,
      duplicateCount: 0,
      retryAfterAt: "",
      lastErrorCode: "",
      lastErrorMessage: "",
      partial: false,
      completionReason: input.completionReason || "",
      version: 1,
      createdAt: input.now,
      updatedAt: input.now
    };
    this.store.prospectExecutionCheckpoints.push(checkpoint);
    return checkpoint;
  }

export function upsertSourcePositionImpl(this: ProspectExecutionKernel, input: {
    run: ProspectSearchRun;
    shard: ProspectRunShard;
    page: ProspectExecutionPage;
    connectionId: string;
    cursor: string;
    hasMore: boolean;
    now: string;
    onlyIfMissing?: boolean;
  }) {
    const scope = this.sourcePositionScope(input);
    if (input.onlyIfMissing && scope.position) return scope.position;
    if (scope.position?.sourcePageId === input.page.id) {
      return scope.position;
    }
    const status = input.hasMore ? "continuable" : "exhausted";
    if (input.hasMore && !input.cursor) {
      throw new ProspectExecutionKernelError(
        "EXECUTION_SOURCE_POSITION_INVALID",
        "Provider 声明仍有后续数据但未返回续搜位置"
      );
    }
    const position: ProspectStrategySourcePosition = scope.position || {
      id: `pssp_${randomUUID()}`,
      identityHash: scope.identityHash,
      ...scope.identity,
      status,
      encryptedCursor: "",
      cursorHash: "",
      sourceRunId: input.run.id,
      sourceShardId: input.shard.id,
      sourcePageId: input.page.id,
      sourceCheckpointNo: input.page.checkpointNo,
      sourcePageSequence: input.page.pageSequence,
      version: 1,
      createdAt: input.now,
      updatedAt: input.now
    };
    const encryptedCursor = this.encryptSourcePositionCursor(
      input.hasMore ? input.cursor : "",
      position
    );
    position.status = status;
    position.encryptedCursor = encryptedCursor.encrypted;
    position.cursorHash = encryptedCursor.hash;
    position.sourceRunId = input.run.id;
    position.sourceShardId = input.shard.id;
    position.sourcePageId = input.page.id;
    position.sourceCheckpointNo = input.page.checkpointNo;
    position.sourcePageSequence = input.page.pageSequence;
    position.updatedAt = input.now;
    if (scope.position) {
      position.version += 1;
    } else {
      this.store.prospectStrategySourcePositions.push(position);
    }
    return position;
  }
