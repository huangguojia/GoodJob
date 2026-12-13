// HMAC/行级 MAC/派生密钥与密钥配置
import { CANONICAL_VERSION, HKDF_SALT, HKDF_VERSION, PERSISTENCE_SCHEMA_VERSION } from "./schema.js";
import {
  createHash,
  createHmac,
  hkdfSync
} from "node:crypto";
import { canonicalJsonStringify } from "../canonical-json.js";
import {
  PROSPECT_COVERAGE_MEMORY_CONTRACT,
  ProspectCoverageMemoryError,
  prospectCoverageEventFactHash,
  recordProspectCoverage,
  setTenantProspectDisposition,
  tenantProspectFactHash
} from "../prospect-coverage-memory.js";
import type {
  Customer,
  CustomerAcquisitionSourceEvent,
  CustomerActivity,
  Lead,
  LeadActivity,
  LeadSourceEvent,
  ProspectCoverageEvent,
  ProspectRunShard,
  ProspectSearchRun,
  ProspectSourceRawHit,
  ProspectSourceRawRecord,
  TenantProspect
} from "../types.js";

export type CoverageSecrets = {
  stateSecret: string;
  rowIntegrityKey: Buffer;
  metadataKey: Buffer;
};

export function canonical(value: unknown) {
  const result = canonicalJsonStringify(value);
  if (typeof result !== "string") {
    integrityError("覆盖记忆事实无法 Canonical 化");
  }
  return result;
}

export function hmac(key: Buffer | string, value: unknown) {
  return createHmac("sha256", key)
    .update(canonical(value))
    .digest("hex");
}

function sha256(value: unknown) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function integrityError(message: string): never {
  throw new ProspectCoverageMemoryError(
    "PROSPECT_COVERAGE_DATA_INTEGRITY_VIOLATION",
    message
  );
}

export function configurationError(message: string): never {
  throw new ProspectCoverageMemoryError(
    "PROSPECT_COVERAGE_CONFIGURATION_INVALID",
    message
  );
}

function requireSecret(name: string, value: string | undefined) {
  if (!value || Buffer.byteLength(value, "utf8") < 32) {
    configurationError(`${name} 必须至少包含 32 字节`);
  }
  return value;
}

function deriveKey(master: string, info: string) {
  return Buffer.from(hkdfSync(
    "sha256",
    Buffer.from(master, "utf8"),
    HKDF_SALT,
    Buffer.from(info, "utf8"),
    32
  ));
}

export function configuredSecrets(required: boolean): CoverageSecrets | null {
  const configured = process.env.PROSPECT_COVERAGE_MASTER_SECRET
    || process.env.ORGANIZATION_IDENTITY_MASTER_SECRET;
  if (!configured && !required) return null;
  const master = requireSecret(
    "PROSPECT_COVERAGE_MASTER_SECRET 或 "
      + "ORGANIZATION_IDENTITY_MASTER_SECRET",
    configured
  );
  return {
    stateSecret: deriveKey(
      master,
      "prospect-coverage-state-hmac-v1"
    ).toString("base64url"),
    rowIntegrityKey: deriveKey(
      master,
      "prospect-coverage-row-integrity-hmac-v1"
    ),
    metadataKey: deriveKey(
      master,
      "prospect-coverage-metadata-hmac-v1"
    )
  };
}

function keyFingerprint(secret: string) {
  return sha256({
    contract: "prospect-coverage-key-fingerprint-v1",
    keyVersion: "v1",
    secret
  });
}

export function rowMac(
  table: string,
  value: TenantProspect | ProspectCoverageEvent,
  secrets: CoverageSecrets
) {
  return hmac(secrets.rowIntegrityKey, {
    contract: PERSISTENCE_SCHEMA_VERSION,
    table,
    value
  });
}

export function metadataBase(secrets: CoverageSecrets, createdAt: string) {
  return {
    id: 1,
    contract_version: PROSPECT_COVERAGE_MEMORY_CONTRACT,
    persistence_schema_version: PERSISTENCE_SCHEMA_VERSION,
    canonical_version: CANONICAL_VERSION,
    hash_algorithm: "sha256+hmac-sha256",
    hkdf_version: HKDF_VERSION,
    key_fingerprint: keyFingerprint(secrets.stateSecret),
    status: "active",
    created_at: createdAt
  };
}

export function metadataMac(
  value: ReturnType<typeof metadataBase>,
  secrets: CoverageSecrets
) {
  return hmac(secrets.metadataKey, {
    contract: PERSISTENCE_SCHEMA_VERSION,
    row: "contract_metadata",
    ...value
  });
}
