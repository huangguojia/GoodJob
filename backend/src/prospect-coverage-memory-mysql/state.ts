// 状态加载与校验
import { CoverageSecrets, canonical, configurationError, configuredSecrets, hmac, integrityError, rowMac } from "./crypto.js";
import { EMPTY_STATE, HASH_PATTERN, ProspectCoverageState, QuerySource, validateMetadata } from "./schema.js";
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

export function iso(value: unknown) {
  const date = value instanceof Date ? value : new Date(String(value || ""));
  if (!Number.isFinite(date.getTime())) {
    integrityError("覆盖记忆数据库时间字段无效");
  }
  return date.toISOString();
}

export function optionalIso(value: unknown) {
  return value ? iso(value) : "";
}

export async function queryRows<T>(
  source: QuerySource,
  sql: string,
  values: unknown[] = []
) {
  const [rows] = await source.query(sql, values);
  return rows as T[];
}

function parseHashList(value: unknown, label: string) {
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    integrityError(`${label} 不是有效 JSON`);
  }
  if (!Array.isArray(parsed)
    || parsed.some((item) =>
      typeof item !== "string" || !HASH_PATTERN.test(item)
    )) {
    integrityError(`${label} 包含无效摘要`);
  }
  const normalized = [...new Set(parsed)].sort();
  if (normalized.length !== parsed.length
    || normalized.some((item, index) => item !== parsed[index])) {
    integrityError(`${label} 必须排序且不可重复`);
  }
  return normalized;
}

function tenantProspectFromRow(
  row: Record<string, unknown>,
  secrets: CoverageSecrets
) {
  const prospect: TenantProspect = {
    id: String(row.id),
    teamId: String(row.team_id),
    organizationId: String(row.organization_id),
    status: String(row.lifecycle_status) as TenantProspect["status"],
    latestClassification: String(
      row.last_classification
    ) as TenantProspect["latestClassification"],
    queueState: String(row.queue_state) as TenantProspect["queueState"],
    queueReasonCode: String(row.queue_reason_code || ""),
    firstSeenAt: iso(row.first_seen_at),
    lastSeenAt: iso(row.last_seen_at),
    lastMaterialChangeAt: iso(row.last_material_change_at),
    lastQueuedAt: optionalIso(row.last_queued_at),
    lastReviewedAt: optionalIso(row.last_reviewed_at),
    nextReviewAt: optionalIso(row.next_review_at),
    hitCount: Number(row.hit_count),
    sourceCount: Number(row.source_count),
    evidenceCount: Number(row.evidence_count),
    sourceKeyHashes: parseHashList(
      row.source_key_hashes_json,
      "来源摘要集合"
    ),
    materialEvidenceKeyHashes: parseHashList(
      row.material_evidence_key_hashes_json,
      "实质证据摘要集合"
    ),
    exclusionScope: String(
      row.exclusion_scope
    ) as TenantProspect["exclusionScope"],
    exclusionMode: String(
      row.exclusion_mode
    ) as TenantProspect["exclusionMode"],
    exclusionReasonCode: String(row.exclusion_reason_code || ""),
    excludedUntil: optionalIso(row.excluded_until),
    leadId: String(row.lead_id || ""),
    customerId: String(row.customer_id || ""),
    dealId: String(row.deal_id || ""),
    version: Number(row.version_no),
    eventCount: Number(row.event_count),
    eventTailHash: String(row.event_tail_hash),
    prospectHash: String(row.prospect_hash),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  };
  if (String(row.row_mac || "")
    !== rowMac("tenant_prospects", prospect, secrets)) {
    integrityError("团队候选 Row MAC 校验失败");
  }
  if (prospect.prospectHash
    !== tenantProspectFactHash(prospect, secrets.stateSecret)) {
    integrityError("团队候选事实摘要校验失败");
  }
  return prospect;
}

function coverageEventFromRow(
  row: Record<string, unknown>,
  secrets: CoverageSecrets
) {
  const event: ProspectCoverageEvent = {
    id: String(row.id),
    prospectId: String(row.prospect_id),
    teamId: String(row.team_id),
    ownerId: String(row.owner_id),
    organizationId: String(row.organization_id),
    resolutionId: String(row.resolution_id || ""),
    rawRecordId: String(row.raw_record_id || ""),
    sourceHitId: String(row.source_hit_id || ""),
    campaignId: String(row.campaign_id || ""),
    strategyId: String(row.strategy_id || ""),
    runId: String(row.run_id || ""),
    shardId: String(row.shard_id || ""),
    sequence: Number(row.sequence_no),
    eventType: String(row.event_type) as ProspectCoverageEvent["eventType"],
    dispositionAction: String(
      row.disposition_action || ""
    ) as ProspectCoverageEvent["dispositionAction"],
    classification: String(
      row.classification || ""
    ) as ProspectCoverageEvent["classification"],
    queueAction: String(
      row.queue_action
    ) as ProspectCoverageEvent["queueAction"],
    reasonCode: String(row.reason_code),
    processingKeyHash: String(row.processing_key_hash),
    requestHash: String(row.request_hash),
    newEvidenceKeyHashes: parseHashList(
      row.new_evidence_key_hashes_json,
      "事件新增证据摘要"
    ),
    newSourceKeyHashes: parseHashList(
      row.new_source_key_hashes_json,
      "事件新增来源摘要"
    ),
    evidenceSnapshotHash: String(row.evidence_snapshot_hash),
    sourceSnapshotHash: String(row.source_snapshot_hash),
    previousEventHash: String(row.previous_event_hash || ""),
    eventHash: String(row.event_hash),
    createdAt: iso(row.created_at)
  };
  if (String(row.row_mac || "")
    !== rowMac("prospect_coverage_events", event, secrets)) {
    integrityError("覆盖事件 Row MAC 校验失败");
  }
  if (event.eventHash
    !== prospectCoverageEventFactHash(event, secrets.stateSecret)) {
    integrityError("覆盖事件事实摘要校验失败");
  }
  return event;
}

function snapshotHash(
  type: "evidence" | "source",
  teamId: string,
  prospectId: string,
  keys: string[],
  secret: string
) {
  return hmac(secret, {
    version: type === "evidence"
      ? "coverage-evidence-snapshot-v1"
      : "coverage-source-snapshot-v1",
    teamId,
    prospectId,
    keys
  });
}

function validateState(
  state: ProspectCoverageState,
  secrets: CoverageSecrets
) {
  const prospectsByKey = new Map<string, TenantProspect>();
  for (const prospect of state.tenantProspects) {
    const key = `${prospect.teamId}\u0000${prospect.organizationId}`;
    if (prospectsByKey.has(key)) {
      integrityError("同一团队企业存在多个候选投影");
    }
    prospectsByKey.set(key, prospect);
  }
  const eventsByProspect = new Map<string, ProspectCoverageEvent[]>();
  for (const event of state.prospectCoverageEvents) {
    const key = `${event.teamId}\u0000${event.prospectId}`;
    const events = eventsByProspect.get(key) || [];
    events.push(event);
    eventsByProspect.set(key, events);
  }
  for (const prospect of state.tenantProspects) {
    const key = `${prospect.teamId}\u0000${prospect.id}`;
    const events = (eventsByProspect.get(key) || [])
      .sort((left, right) => left.sequence - right.sequence);
    const evidence = new Set<string>();
    const sources = new Set<string>();
    let previousHash = "";
    let coverageCount = 0;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      if (event.sequence !== index + 1
        || event.previousEventHash !== previousHash
        || event.organizationId !== prospect.organizationId) {
        integrityError("覆盖事件链序号、前序摘要或企业引用无效");
      }
      if (event.eventType === "coverage_classified") {
        coverageCount += 1;
        if (!event.resolutionId || !event.rawRecordId
          || !event.sourceHitId || !event.classification
          || event.dispositionAction) {
          integrityError("覆盖分类事件上下文不完整");
        }
      } else if (event.resolutionId || event.rawRecordId
        || event.sourceHitId || event.classification
        || !event.dispositionAction) {
        integrityError("候选处置事件混入了来源私有上下文");
      }
      for (const value of event.newEvidenceKeyHashes) evidence.add(value);
      for (const value of event.newSourceKeyHashes) sources.add(value);
      const evidenceKeys = [...evidence].sort();
      const sourceKeys = [...sources].sort();
      if (event.evidenceSnapshotHash !== snapshotHash(
        "evidence",
        prospect.teamId,
        prospect.id,
        evidenceKeys,
        secrets.stateSecret
      ) || event.sourceSnapshotHash !== snapshotHash(
        "source",
        prospect.teamId,
        prospect.id,
        sourceKeys,
        secrets.stateSecret
      )) {
        integrityError("覆盖事件证据或来源快照摘要无效");
      }
      previousHash = event.eventHash;
    }
    if (events.length !== prospect.eventCount
      || prospect.eventCount !== prospect.version
      || prospect.eventTailHash !== previousHash
      || coverageCount !== prospect.hitCount
      || prospect.sourceCount !== sources.size
      || prospect.evidenceCount !== evidence.size
      || canonical(prospect.sourceKeyHashes) !== canonical([...sources].sort())
      || canonical(prospect.materialEvidenceKeyHashes)
        !== canonical([...evidence].sort())) {
      integrityError("覆盖投影与不可变事件链不一致");
    }
    eventsByProspect.delete(key);
  }
  if ([...eventsByProspect.values()].some((events) => events.length)) {
    integrityError("覆盖事件引用了不存在的团队候选");
  }
}

export async function loadProspectCoverageState(
  source: QuerySource,
  teamId?: string
): Promise<ProspectCoverageState> {
  const secrets = configuredSecrets(false);
  const initialized = await validateMetadata(source, secrets);
  if (!initialized) return structuredClone(EMPTY_STATE);
  if (!secrets) configurationError("覆盖记忆密钥未初始化");
  const where = teamId ? " WHERE team_id = ?" : "";
  const values = teamId ? [teamId] : [];
  const prospectRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM tenant_prospects${where}
     ORDER BY team_id, organization_id, id`,
    values
  );
  const eventRows = await queryRows<Record<string, unknown>>(
    source,
    `SELECT * FROM prospect_coverage_events${where}
     ORDER BY team_id, prospect_id, sequence_no`,
    values
  );
  const state = {
    tenantProspects: prospectRows.map((row) =>
      tenantProspectFromRow(row, secrets)
    ),
    prospectCoverageEvents: eventRows.map((row) =>
      coverageEventFromRow(row, secrets)
    )
  };
  validateState(state, secrets);
  return state;
}

export function dbDate(value: string) {
  return value ? new Date(value) : null;
}
