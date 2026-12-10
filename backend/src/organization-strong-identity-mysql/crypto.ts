// canonical / HKDF 派生 / 字段加密 / 行 MAC / 双重校验
import { CANONICAL_VERSION, ENVELOPE_VERSION, HKDF_SALT, HKDF_VERSION, IdentitySecrets, KEY_VERSION, NAMED_DUPLICATE_RECOVERY_RULES, NamedDuplicateRecoveryRule, PERSISTENCE_SCHEMA_VERSION, QuerySource, duplicateWriteTables } from "./schema/sql.js";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes
} from "node:crypto";
import { canonicalJsonStringify } from "../canonical-json.js";
import {
  ORGANIZATION_STRONG_IDENTITY_CONTRACT,
  OrganizationStrongIdentityError,
  normalizeOrganizationIdentityAuthorityProfile,
  organizationIdentityAuthorityProfileHash,
  organizationIdentityConflictRelationHash,
  organizationIdentityConflictRelations,
  organizationIdentityResolutionRelationHash,
  organizationIdentityResolutionRelations,
  resolveOrganizationStrongIdentity,
  validateOrganizationIdentityFacts
} from "../organization-strong-identity.js";
import type {
  OrganizationIdentityAuthorityProfile,
  ResolveOrganizationStrongIdentityPersistedInput,
  ResolveOrganizationStrongIdentityResult
} from "../organization-strong-identity.js";
import {
  PROSPECT_IDENTITY_AUTHORITY_PROFILES
} from "../prospect-identity-authority-profiles.js";

export function canonical(value: unknown) {
  const result = canonicalJsonStringify(value);
  if (typeof result !== "string") {
    throw new OrganizationStrongIdentityError(
      "IDENTITY_DATA_INTEGRITY_VIOLATION",
      "企业身份持久化对象无法 Canonical 化"
    );
  }
  return result;
}

export function hmac(key: Buffer | string, value: unknown) {
  return createHmac("sha256", key).update(canonical(value)).digest("hex");
}

export function sha256(value: unknown) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function configurationError(message: string): never {
  throw new OrganizationStrongIdentityError(
    "IDENTITY_CONFIGURATION_INVALID",
    message
  );
}

export function integrityError(message: string): never {
  throw new OrganizationStrongIdentityError(
    "IDENTITY_DATA_INTEGRITY_VIOLATION",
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

export function configuredSecrets(required: boolean): IdentitySecrets | null {
  const master = process.env.ORGANIZATION_IDENTITY_MASTER_SECRET;
  const raw = process.env.PROSPECT_SOURCE_RAW_ENVELOPE_SECRET;
  if (!master && !raw && !required) return null;
  const checkedMaster = requireSecret(
    "ORGANIZATION_IDENTITY_MASTER_SECRET",
    master
  );
  const checkedRaw = requireSecret(
    "PROSPECT_SOURCE_RAW_ENVELOPE_SECRET",
    raw
  );
  const processing = deriveKey(checkedMaster, "processing-key-hmac-v1");
  const deterministic = deriveKey(
    checkedMaster,
    "deterministic-id-hmac-v1"
  );
  const lookup = deriveKey(
    checkedMaster,
    "identifier-lookup-hmac-v1"
  );
  const encryption = deriveKey(
    checkedMaster,
    "field-encryption-aes256gcm-v1"
  );
  const integrity = deriveKey(
    checkedMaster,
    "fact-integrity-hmac-v1"
  );
  return {
    rawEnvelopeSecret: checkedRaw,
    processingSecret: processing.toString("base64url"),
    deterministicIdSecret: deterministic.toString("base64url"),
    identifierLookupSecret: lookup.toString("base64url"),
    fieldEncryptionKey: encryption,
    factIntegrityKey: integrity,
    factIntegritySecret: integrity.toString("base64url")
  };
}

function keyFingerprint(keyPurpose: string, key: Buffer | string) {
  const keyBase64url = Buffer.isBuffer(key)
    ? key.toString("base64url")
    : Buffer.from(key, "utf8").toString("base64url");
  return sha256({
    contract: "organization-identity-key-fingerprint-v1",
    keyPurpose,
    keyVersion: KEY_VERSION,
    keyBase64url
  });
}

export function metadataBase(secrets: IdentitySecrets, createdAt: string) {
  return {
    id: 1,
    resolver_contract_version: ORGANIZATION_STRONG_IDENTITY_CONTRACT,
    persistence_schema_version: PERSISTENCE_SCHEMA_VERSION,
    canonical_version: CANONICAL_VERSION,
    hash_algorithm: "sha256+hmac-sha256",
    encryption_algorithm: "aes-256-gcm",
    envelope_version: ENVELOPE_VERSION,
    hkdf_version: HKDF_VERSION,
    deterministic_id_version: "organization-id-v1",
    key_fingerprints_json: canonical({
      processing: keyFingerprint(
        "processing-key-hmac-v1",
        secrets.processingSecret
      ),
      deterministic: keyFingerprint(
        "deterministic-id-hmac-v1",
        secrets.deterministicIdSecret
      ),
      lookup: keyFingerprint(
        "identifier-lookup-hmac-v1",
        secrets.identifierLookupSecret
      ),
      encryption: keyFingerprint(
        "field-encryption-aes256gcm-v1",
        secrets.fieldEncryptionKey
      ),
      integrity: keyFingerprint(
        "fact-integrity-hmac-v1",
        secrets.factIntegrityKey
      )
    }),
    raw_key_fingerprint: keyFingerprint(
      "prospect-source-raw-envelope-v1",
      secrets.rawEnvelopeSecret
    ),
    status: "active",
    created_at: createdAt
  };
}

export function metadataMac(
  row: ReturnType<typeof metadataBase>,
  secrets: IdentitySecrets
) {
  return hmac(secrets.factIntegrityKey, {
    contract: PERSISTENCE_SCHEMA_VERSION,
    row: "contract_metadata",
    ...row
  });
}

export function fieldAad(input: {
  table: string;
  teamId: string;
  ownerId?: string;
  rowId: string;
  parentId?: string;
  field: string;
  role?: string;
  ordinal?: number;
}) {
  return {
    contract: PERSISTENCE_SCHEMA_VERSION,
    envelopeVersion: ENVELOPE_VERSION,
    keyVersion: KEY_VERSION,
    table: input.table,
    teamId: input.teamId,
    ownerId: input.ownerId || "",
    rowId: input.rowId,
    parentId: input.parentId || "",
    field: input.field,
    role: input.role || "",
    ordinal: input.ordinal || 0
  };
}

export function encryptField(
  value: string,
  key: Buffer,
  aad: ReturnType<typeof fieldAad>
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(canonical(aad), "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final()
  ]);
  const envelope = canonical({
    ciphertext: ciphertext.toString("base64url"),
    iv: iv.toString("base64url"),
    keyVersion: KEY_VERSION,
    tag: cipher.getAuthTag().toString("base64url"),
    version: ENVELOPE_VERSION
  });
  return `${ENVELOPE_VERSION}.${Buffer.from(envelope, "utf8")
    .toString("base64url")}`;
}

export function decryptField(
  envelope: string,
  key: Buffer,
  aad: ReturnType<typeof fieldAad>
) {
  try {
    const prefix = `${ENVELOPE_VERSION}.`;
    if (!envelope.startsWith(prefix)) throw new Error("version");
    const decoded = Buffer.from(envelope.slice(prefix.length), "base64url")
      .toString("utf8");
    const parsed = JSON.parse(decoded) as {
      ciphertext: string;
      iv: string;
      keyVersion: string;
      tag: string;
      version: string;
    };
    if (canonical(parsed) !== decoded
      || parsed.version !== ENVELOPE_VERSION
      || parsed.keyVersion !== KEY_VERSION) {
      throw new Error("canonical");
    }
    const iv = Buffer.from(parsed.iv, "base64url");
    const tag = Buffer.from(parsed.tag, "base64url");
    if (iv.length !== 12 || tag.length !== 16) throw new Error("length");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from(canonical(aad), "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(parsed.ciphertext, "base64url")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    integrityError("企业身份字段密文或 AAD 完整性校验失败");
  }
}

export function rowMac(table: string, row: Record<string, unknown>, key: Buffer) {
  return hmac(key, {
    contract: PERSISTENCE_SCHEMA_VERSION,
    table,
    row
  });
}

export function iso(value: unknown) {
  const date = value instanceof Date ? value : new Date(String(value || ""));
  if (!Number.isFinite(date.getTime())) integrityError("数据库时间字段无效");
  return date.toISOString();
}

export async function queryRows<T>(
  source: QuerySource,
  sql: string,
  values: unknown[] = []
) {
  const [rows] = await source.query(sql, values);
  return rows as T[];
}

function mysqlErrorNumber(error: unknown) {
  if (!error || typeof error !== "object") return 0;
  return Number(
    (error as { errno?: number; code?: string }).errno
      || ((error as { code?: string }).code === "ER_LOCK_DEADLOCK"
        ? 1213
        : (error as { code?: string }).code === "ER_LOCK_WAIT_TIMEOUT"
          ? 1205
          : 0)
  );
}

export function isRetryable(error: unknown) {
  return [1205, 1213].includes(mysqlErrorNumber(error));
}

export function isDuplicateEntry(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const details = error as {
    code?: string;
    errno?: number;
  };
  return details.code === "ER_DUP_ENTRY" || details.errno === 1062;
}

export function namedDuplicateRecoveryRule(
  error: unknown
): NamedDuplicateRecoveryRule | null {
  if (!(error instanceof Error)) return null;
  const details = error as {
    code?: string;
    errno?: number;
    sqlState?: string;
    sqlMessage?: string;
  };
  if (details.code !== "ER_DUP_ENTRY"
    || typeof details.errno !== "number"
    || details.errno !== 1062
    || details.sqlState !== "23000"
    || typeof details.sqlMessage !== "string"
    || details.sqlMessage.length > 2_048
    || /[\r\n\u0000-\u001f\u007f]/u.test(details.sqlMessage)) {
    return null;
  }
  const match = details.sqlMessage.match(
    /^Duplicate entry '.+' for key '([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+){0,2})'$/u
  );
  if (!match) return null;
  const parts = match[1]!.split(".");
  if (parts.some((part) => !part || part.length > 64)) return null;
  const constraint = parts[parts.length - 1]!;
  const reportedTable = parts.length >= 2
    ? parts[parts.length - 2]!
    : "";
  const writeTable = duplicateWriteTables.get(error);
  if (!writeTable || (reportedTable && reportedTable !== writeTable)) {
    return null;
  }
  return NAMED_DUPLICATE_RECOVERY_RULES.find((rule) =>
    rule.table === writeTable && rule.constraint === constraint
  ) || null;
}

function trustedProfiles() {
  const profiles: OrganizationIdentityAuthorityProfile[] =
    structuredClone(PROSPECT_IDENTITY_AUTHORITY_PROFILES);
  if (process.env.NODE_ENV === "test") {
    profiles.push({
      profileCode: "identity-authority-test",
      profileVersion: "v1",
      providerCode: "identity.test-provider",
      endpointCode: "company-identity",
      allowMultiIdentifierSubjectBinding: true,
      rules: [
        {
          kind: "lei",
          scheme: "iso-17442",
          jurisdictions: ["GLOBAL"],
          entityTypes: ["legal_entity"],
          normalizerVersions: ["claim-norm-v1"],
          validatorVersions: ["claim-validator-v1"]
        },
        {
          kind: "registration_number",
          scheme: "registry-a",
          jurisdictions: ["DE", "FR"],
          entityTypes: ["legal_entity"],
          normalizerVersions: ["claim-norm-v1"],
          validatorVersions: ["claim-validator-v1"]
        },
        {
          kind: "registration_number",
          scheme: "registry-b",
          jurisdictions: ["DE"],
          entityTypes: ["legal_entity"],
          normalizerVersions: ["claim-norm-v1"],
          validatorVersions: ["claim-validator-v1"]
        },
        {
          kind: "vat",
          scheme: "eu-vat",
          jurisdictions: ["DE"],
          entityTypes: ["legal_entity"],
          normalizerVersions: ["claim-norm-v1"],
          validatorVersions: ["claim-validator-v1"]
        }
      ]
    });
  }
  return profiles.map(normalizeOrganizationIdentityAuthorityProfile);
}

export function trustedProfile(code: string, version: string) {
  const profile = trustedProfiles().find((item) =>
    item.profileCode === code && item.profileVersion === version
  );
  if (!profile) {
    configurationError("请求的企业身份 AuthorityProfile 不在服务端注册表");
  }
  return profile;
}
