// 潜客 → 线索 / 客户的转换写入
import { configuredSecrets } from "./crypto.js";
import { lockTeamGuard, mysqlErrorNumber, persistProspectAndEvent, transactionStore } from "./record.js";
import { ensureProspectCoverageTeamCache, initializeMetadata } from "./schema.js";
import { iso, loadProspectCoverageState, optionalIso, queryRows } from "./state.js";
import mysql from "mysql2/promise";
import type {
  RecordProspectCoveragePersistedInput,
  RecordProspectCoverageResult,
  SetTenantProspectDispositionPersistedInput,
  SetTenantProspectDispositionResult
} from "../prospect-coverage-memory.js";
import {
  loadOrganizationIdentityState
} from "../organization-strong-identity-mysql.js";
import {
  convertProspectToCustomer,
  prospectCustomerConversionIds,
  ProspectCustomerConversionError
} from "../prospect-customer-conversion.js";
import type {
  ConvertProspectToCustomerPersistedInput,
  ConvertProspectToCustomerResult
} from "../prospect-customer-conversion.js";
import {
  convertProspectToLead,
  prospectLeadConversionIds,
  PROSPECT_LEAD_SOURCE_CHANNEL,
  ProspectLeadConversionError
} from "../prospect-lead-conversion.js";
import type {
  ConvertProspectToLeadPersistedInput,
  ConvertProspectToLeadResult
} from "../prospect-lead-conversion.js";
import {
  loadProspectQualificationState
} from "../prospect-qualification-mysql.js";
import type { CrmStore } from "../store.js";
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

export async function crmReferenceRows(
  connection: mysql.PoolConnection,
  input: SetTenantProspectDispositionPersistedInput
) {
  const load = async (
    table: "leads" | "customers" | "deals",
    id: string | undefined
  ) => {
    if (!id) return [];
    return await queryRows<{ id: string; team_id: string }>(
      connection,
      `SELECT id,team_id FROM \`${table}\`
       WHERE team_id = ? AND id = ? FOR UPDATE`,
      [input.teamId, id]
    );
  };
  const [leads, customers, deals] = await Promise.all([
    load("leads", input.leadId),
    load("customers", input.customerId),
    load("deals", input.dealId)
  ]);
  return {
    leads: leads.map((row) => ({
      id: row.id,
      teamId: row.team_id
    })) as CrmStore["leads"],
    customers: customers.map((row) => ({
      id: row.id,
      teamId: row.team_id
    })) as CrmStore["customers"],
    deals: deals.map((row) => ({
      id: row.id,
      teamId: row.team_id
    })) as CrmStore["deals"]
  };
}

function conversionLeadFromRow(row: Record<string, unknown>): Lead {
  return {
    id: String(row.id),
    company: String(row.company),
    contact: String(row.contact || ""),
    country: String(row.country || ""),
    email: String(row.email || ""),
    phone: String(row.phone || ""),
    wechat: String(row.wechat || ""),
    source: String(row.source || ""),
    intent: String(row.intent || "中"),
    stage: String(row.stage || "新线索"),
    status: String(row.status || "new") as Lead["status"],
    ownerId: String(row.owner_id),
    teamId: String(row.team_id),
    estimatedAmount: Number(row.estimated_amount || 0),
    nextFollowAt: String(row.next_follow_at || ""),
    lastActivityAt: String(row.last_activity_at || ""),
    remark: String(row.remark || ""),
    inquiryContent: String(row.inquiry_content || ""),
    convertedCustomerId: String(row.converted_customer_id || ""),
    convertedDealId: String(row.converted_deal_id || ""),
    sourceType: String(row.source_type || "outbound") as Lead["sourceType"],
    sourceChannel: String(row.source_channel || "manual"),
    sourceCampaign: String(row.source_campaign || ""),
    externalId: String(row.external_id || ""),
    sourceUrl: String(row.source_url || ""),
    createdAt: iso(row.created_at),
    deletedAt: optionalIso(row.deleted_at),
    deletedReason: String(row.deleted_reason || ""),
    deletedBy: String(row.deleted_by || ""),
    purgeAt: optionalIso(row.purge_at),
    statusBeforeDelete: row.status_before_delete
      ? String(row.status_before_delete) as Lead["status"]
      : undefined
  };
}

function conversionSourceEventFromRow(
  row: Record<string, unknown>
): LeadSourceEvent {
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    sourceType: String(
      row.source_type || "outbound"
    ) as LeadSourceEvent["sourceType"],
    channel: String(row.channel || ""),
    campaign: String(row.campaign || ""),
    externalId: String(row.external_id || ""),
    sourceUrl: String(row.source_url || ""),
    occurredAt: iso(row.occurred_at),
    receivedAt: iso(row.received_at),
    rawPayload: typeof row.raw_payload === "string"
      ? row.raw_payload
      : JSON.stringify(row.raw_payload || {}),
    ownerId: String(row.owner_id),
    teamId: String(row.team_id)
  };
}

function conversionActivityFromRow(
  row: Record<string, unknown>
): LeadActivity {
  return {
    id: String(row.id),
    leadId: String(row.lead_id),
    type: String(row.type || "system") as LeadActivity["type"],
    content: String(row.content || ""),
    operatorId: String(row.operator_id || ""),
    nextFollowAt: String(row.next_follow_at || ""),
    createdAt: iso(row.created_at)
  };
}

async function lockProspectQualificationGuard(
  connection: mysql.PoolConnection,
  teamId: string,
  at: string
) {
  await connection.query(
    `INSERT INTO prospect_qualification_team_guards (
       team_id,guard_version,updated_at
     ) VALUES (?,1,?)
     ON DUPLICATE KEY UPDATE team_id = VALUES(team_id)`,
    [teamId, new Date(at)]
  );
  const rows = await queryRows<{ guard_version: number | string }>(
    connection,
    `SELECT guard_version FROM prospect_qualification_team_guards
     WHERE team_id = ? FOR UPDATE`,
    [teamId]
  );
  if (rows.length !== 1) {
    throw new ProspectLeadConversionError(
      "PROSPECT_LEAD_CONVERSION_DATA_INTEGRITY",
      "无法锁定候选资格团队 Guard",
      500
    );
  }
}

async function lockProspectLeadConversionRows(
  connection: mysql.PoolConnection,
  input: ConvertProspectToLeadPersistedInput,
  ids: ReturnType<typeof prospectLeadConversionIds>
) {
  const sourceRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM lead_source_events
     WHERE id = ?
        OR (
          team_id = ? AND owner_id = ? AND channel = ? AND external_id = ?
        )
     FOR UPDATE`,
    [
      ids.sourceEventId,
      input.teamId,
      input.ownerId,
      PROSPECT_LEAD_SOURCE_CHANNEL,
      input.prospectId
    ]
  );
  const sourceEvents = sourceRows.map(conversionSourceEventFromRow);
  const leadIds = [...new Set([
    ids.leadId,
    input.existingLeadId,
    ...sourceEvents.map((item) => item.leadId)
  ].filter(Boolean))];
  const leadRows = leadIds.length
    ? await queryRows<Record<string, unknown>>(
        connection,
        `SELECT * FROM leads
         WHERE id IN (${leadIds.map(() => "?").join(",")})
         FOR UPDATE`,
        leadIds
      )
    : [];
  const activityRows = await queryRows<Record<string, unknown>>(
    connection,
    "SELECT * FROM lead_activities WHERE id = ? FOR UPDATE",
    [ids.activityId]
  );
  return {
    leads: leadRows.map(conversionLeadFromRow),
    leadSourceEvents: sourceEvents,
    leadActivities: activityRows.map(conversionActivityFromRow)
  };
}

async function insertConvertedLead(
  connection: mysql.PoolConnection,
  lead: Lead
) {
  await connection.query(
    `INSERT INTO leads (
       id,company,contact,country,email,phone,wechat,source,source_type,
       source_channel,source_campaign,external_id,source_url,intent,stage,
       status,owner_id,team_id,estimated_amount,next_follow_at,
       last_activity_at,remark,converted_customer_id,converted_deal_id,
       deleted_at,deleted_reason,deleted_by,purge_at,status_before_delete,
       created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      lead.id,
      lead.company,
      lead.contact,
      lead.country,
      lead.email,
      lead.phone,
      lead.wechat,
      lead.source,
      lead.sourceType,
      lead.sourceChannel,
      lead.sourceCampaign,
      lead.externalId,
      lead.sourceUrl,
      lead.intent,
      lead.stage,
      lead.status,
      lead.ownerId,
      lead.teamId,
      lead.estimatedAmount,
      lead.nextFollowAt,
      lead.lastActivityAt,
      lead.remark,
      lead.convertedCustomerId,
      lead.convertedDealId,
      lead.deletedAt ? new Date(lead.deletedAt) : null,
      lead.deletedReason || "",
      lead.deletedBy || "",
      lead.purgeAt ? new Date(lead.purgeAt) : null,
      lead.statusBeforeDelete || "",
      new Date(lead.createdAt)
    ]
  );
}

async function insertLeadConversionAudit(
  connection: mysql.PoolConnection,
  sourceEvent: LeadSourceEvent,
  activity: LeadActivity
) {
  await connection.query(
    `INSERT INTO lead_source_events (
       id,lead_id,source_type,channel,campaign,external_id,source_url,
       occurred_at,received_at,raw_payload,owner_id,team_id
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      sourceEvent.id,
      sourceEvent.leadId,
      sourceEvent.sourceType,
      sourceEvent.channel,
      sourceEvent.campaign,
      sourceEvent.externalId,
      sourceEvent.sourceUrl,
      new Date(sourceEvent.occurredAt),
      new Date(sourceEvent.receivedAt),
      sourceEvent.rawPayload,
      sourceEvent.ownerId,
      sourceEvent.teamId
    ]
  );
  await connection.query(
    `INSERT INTO lead_activities (
       id,lead_id,type,content,operator_id,next_follow_at,created_at
     ) VALUES (?,?,?,?,?,?,?)`,
    [
      activity.id,
      activity.leadId,
      activity.type,
      activity.content,
      activity.operatorId,
      activity.nextFollowAt,
      new Date(activity.createdAt)
    ]
  );
}

function conversionCustomerFromRow(
  row: Record<string, unknown>
): Customer {
  return {
    id: String(row.id),
    company: String(row.company || ""),
    country: String(row.country || ""),
    contact: String(row.contact || ""),
    whatsapp: String(row.whatsapp || ""),
    ownerId: String(row.owner_id),
    teamId: String(row.team_id),
    stage: String(row.stage || ""),
    amount: Number(row.amount || 0),
    health: Number(row.health || 0),
    nextReminder: String(row.next_reminder || ""),
    wecomBound: Boolean(row.wecom_bound),
    billingName: String(row.billing_name || ""),
    billingAddress: String(row.billing_address || ""),
    documentContact: String(row.document_contact || ""),
    phone: String(row.phone || ""),
    email: String(row.email || ""),
    website: String(row.website || ""),
    defaultPortDischarge: String(row.default_port_discharge || ""),
    defaultIncoterm: String(row.default_incoterm || ""),
    defaultPaymentTerm: String(row.default_payment_term || "")
  };
}

function conversionCustomerActivityFromRow(
  row: Record<string, unknown>
): CustomerActivity {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    type: String(row.type || "note") as CustomerActivity["type"],
    content: String(row.content || ""),
    operatorId: String(row.operator_id || ""),
    nextReminder: String(row.next_reminder || ""),
    createdAt: iso(row.created_at),
    // 编辑留痕（2026-10-14）。转换流程读出来的记录也要带上，
    // 否则同一条 activity 走不同路径读出来字段不一致。
    updatedAt: row.updated_at ? iso(row.updated_at) : undefined,
    editedBy: row.edited_by ? String(row.edited_by) : undefined
  };
}

function conversionCustomerSourceFromRow(
  row: Record<string, unknown>
): CustomerAcquisitionSourceEvent {
  return {
    id: String(row.id),
    teamId: String(row.team_id),
    ownerId: String(row.owner_id),
    customerId: String(row.customer_id),
    leadId: String(row.lead_id),
    leadSourceEventId: String(row.lead_source_event_id),
    prospectId: String(row.prospect_id),
    organizationId: String(row.organization_id),
    sourceChannel: String(row.source_channel || ""),
    sourceCampaign: String(row.source_campaign || ""),
    sourceUrl: String(row.source_url || ""),
    mode: String(
      row.conversion_mode
    ) as CustomerAcquisitionSourceEvent["mode"],
    processingKeyHash: String(row.processing_key_hash),
    requestHash: String(row.request_hash),
    createdAt: iso(row.created_at)
  };
}

async function lockProspectCustomerConversionRows(
  connection: mysql.PoolConnection,
  input: ConvertProspectToCustomerPersistedInput,
  ids: ReturnType<typeof prospectCustomerConversionIds>,
  organizationId: string
) {
  const sourceRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM lead_source_events
     WHERE team_id = ? AND owner_id = ? AND lead_id = ?
       AND channel = ? AND external_id = ?
     FOR UPDATE`,
    [
      input.teamId,
      input.ownerId,
      input.leadId,
      PROSPECT_LEAD_SOURCE_CHANNEL,
      input.prospectId
    ]
  );
  const leadRows = await queryRows<Record<string, unknown>>(
    connection,
    "SELECT * FROM leads WHERE id = ? FOR UPDATE",
    [input.leadId]
  );
  const acquisitionRows = await queryRows<Record<string, unknown>>(
    connection,
    `SELECT * FROM customer_acquisition_source_events
     WHERE id = ?
        OR (
          team_id = ? AND owner_id = ? AND processing_key_hash = ?
        )
        OR (team_id = ? AND prospect_id = ?)
        OR (team_id = ? AND organization_id = ?)
        OR (team_id = ? AND owner_id = ? AND lead_id = ?)
     FOR UPDATE`,
    [
      ids.sourceEventId,
      input.teamId,
      input.ownerId,
      ids.processingKeyHash,
      input.teamId,
      input.prospectId,
      input.teamId,
      organizationId,
      input.teamId,
      input.ownerId,
      input.leadId
    ]
  );
  const acquisitionEvents = acquisitionRows.map(
    conversionCustomerSourceFromRow
  );
  const customerIds = [...new Set([
    ids.customerId,
    input.existingCustomerId,
    ...acquisitionEvents.map((item) => item.customerId)
  ].filter(Boolean))];
  const customerRows = customerIds.length
    ? await queryRows<Record<string, unknown>>(
        connection,
        `SELECT * FROM customers
         WHERE id IN (${customerIds.map(() => "?").join(",")})
         FOR UPDATE`,
        customerIds
      )
    : [];
  const customerActivityRows = await queryRows<Record<string, unknown>>(
    connection,
    "SELECT * FROM customer_activities WHERE id = ? FOR UPDATE",
    [ids.customerActivityId]
  );
  const leadActivityRows = await queryRows<Record<string, unknown>>(
    connection,
    "SELECT * FROM lead_activities WHERE id = ? FOR UPDATE",
    [ids.leadActivityId]
  );
  return {
    leads: leadRows.map(conversionLeadFromRow),
    leadSourceEvents: sourceRows.map(conversionSourceEventFromRow),
    customers: customerRows.map(conversionCustomerFromRow),
    customerActivities: customerActivityRows.map(
      conversionCustomerActivityFromRow
    ),
    customerAcquisitionSourceEvents: acquisitionEvents,
    leadActivities: leadActivityRows.map(conversionActivityFromRow)
  };
}

async function insertConvertedCustomer(
  connection: mysql.PoolConnection,
  customer: Customer
) {
  await connection.query(
    `INSERT INTO customers (
       id,company,country,contact,whatsapp,owner_id,team_id,stage,amount,health,
       next_reminder,wecom_bound,billing_name,billing_address,
       document_contact,default_port_discharge,default_incoterm,
       default_payment_term
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      customer.id,
      customer.company,
      customer.country,
      customer.contact,
      customer.whatsapp || "",
      customer.ownerId,
      customer.teamId,
      customer.stage,
      customer.amount,
      customer.health,
      customer.nextReminder,
      customer.wecomBound,
      customer.billingName,
      customer.billingAddress,
      customer.documentContact,
      customer.defaultPortDischarge,
      customer.defaultIncoterm,
      customer.defaultPaymentTerm
    ]
  );
}

async function insertCustomerConversionAudit(
  connection: mysql.PoolConnection,
  sourceEvent: CustomerAcquisitionSourceEvent,
  customerActivity: CustomerActivity,
  leadActivity: LeadActivity
) {
  await connection.query(
    `INSERT INTO customer_acquisition_source_events (
       id,team_id,owner_id,customer_id,lead_id,lead_source_event_id,
       prospect_id,organization_id,source_channel,source_campaign,
       source_url,conversion_mode,processing_key_hash,request_hash,
       created_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      sourceEvent.id,
      sourceEvent.teamId,
      sourceEvent.ownerId,
      sourceEvent.customerId,
      sourceEvent.leadId,
      sourceEvent.leadSourceEventId,
      sourceEvent.prospectId,
      sourceEvent.organizationId,
      sourceEvent.sourceChannel,
      sourceEvent.sourceCampaign,
      sourceEvent.sourceUrl,
      sourceEvent.mode,
      sourceEvent.processingKeyHash,
      sourceEvent.requestHash,
      new Date(sourceEvent.createdAt)
    ]
  );
  await connection.query(
    `INSERT INTO customer_activities (
       id,customer_id,type,content,operator_id,next_reminder,created_at
     ) VALUES (?,?,?,?,?,?,?)`,
    [
      customerActivity.id,
      customerActivity.customerId,
      customerActivity.type,
      customerActivity.content,
      customerActivity.operatorId,
      customerActivity.nextReminder,
      new Date(customerActivity.createdAt)
    ]
  );
  await connection.query(
    `INSERT INTO lead_activities (
       id,lead_id,type,content,operator_id,next_follow_at,created_at
     ) VALUES (?,?,?,?,?,?,?)`,
    [
      leadActivity.id,
      leadActivity.leadId,
      leadActivity.type,
      leadActivity.content,
      leadActivity.operatorId,
      leadActivity.nextFollowAt,
      new Date(leadActivity.createdAt)
    ]
  );
}

async function updateConvertedCustomerLead(
  connection: mysql.PoolConnection,
  lead: Lead,
  expectedOwnerId: string,
  expectedTeamId: string
) {
  const [result] = await connection.query(
    `UPDATE leads
     SET status = ?,stage = ?,converted_customer_id = ?,last_activity_at = ?
     WHERE id = ? AND team_id = ? AND owner_id = ?
       AND converted_customer_id = '' AND deleted_at IS NULL`,
    [
      lead.status,
      lead.stage,
      lead.convertedCustomerId,
      lead.lastActivityAt,
      lead.id,
      expectedTeamId,
      expectedOwnerId
    ]
  );
  if ((result as mysql.ResultSetHeader).affectedRows !== 1) {
    throw new ProspectCustomerConversionError(
      "PROSPECT_CUSTOMER_CONVERSION_CUSTOMER_BINDING_CONFLICT",
      "线索客户绑定已发生变化"
    );
  }
}

function upsertConversionCache<T extends { id: string }>(
  target: T[],
  value: T
) {
  const index = target.findIndex((item) => item.id === value.id);
  if (index >= 0) {
    target.splice(index, 1, structuredClone(value));
  } else {
    target.unshift(structuredClone(value));
  }
}

export async function convertProspectToLeadMysql(
  pool: mysql.Pool,
  store: CrmStore,
  rawInput: ConvertProspectToLeadPersistedInput
): Promise<ConvertProspectToLeadResult> {
  const conversionDate = new Date(rawInput.convertedAt);
  if (!Number.isFinite(conversionDate.getTime())) {
    throw new ProspectLeadConversionError(
      "PROSPECT_LEAD_CONVERSION_INVALID",
      "转换时间无效",
      400
    );
  }
  const input = {
    ...structuredClone(rawInput),
    convertedAt: conversionDate.toISOString()
  };
  const secrets = configuredSecrets(true)!;
  const securedInput = {
    ...input,
    coverageSecret: secrets.stateSecret
  };
  const ids = prospectLeadConversionIds(securedInput);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    let commitStarted = false;
    let destroyed = false;
    try {
      await connection.query(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
      );
      await connection.beginTransaction();
      transactionStarted = true;
      await initializeMetadata(connection, secrets, input.convertedAt);
      await lockTeamGuard(connection, input.teamId, input.convertedAt);
      await lockProspectQualificationGuard(
        connection,
        input.teamId,
        input.convertedAt
      );
      const coverageState = await loadProspectCoverageState(
        connection,
        input.teamId
      );
      const qualificationState = await loadProspectQualificationState(
        connection,
        input.teamId
      );
      const identityState = await loadOrganizationIdentityState(
        connection,
        undefined,
        input.teamId
      );
      const crmState = await lockProspectLeadConversionRows(
        connection,
        input,
        ids
      );
      const local = transactionStore(store, coverageState, {
        ...identityState,
        ...qualificationState,
        ...crmState
      });
      const result = convertProspectToLead(local, securedInput);

      if (!result.replayed) {
        if (result.created) {
          await insertConvertedLead(connection, result.lead);
        }
        await insertLeadConversionAudit(
          connection,
          result.sourceEvent,
          result.activity
        );
        await persistProspectAndEvent(
          connection,
          result.prospect,
          result.coverageEvent,
          secrets
        );
        await connection.query(
          `UPDATE prospect_coverage_team_guards
           SET guard_version = guard_version + 1,updated_at = ?
           WHERE team_id = ?`,
          [new Date(input.convertedAt), input.teamId]
        );
      }

      commitStarted = true;
      await connection.commit();
      transactionStarted = false;
      upsertConversionCache(store.leads, result.lead);
      upsertConversionCache(store.leadSourceEvents, result.sourceEvent);
      upsertConversionCache(store.leadActivities, result.activity);
      await ensureProspectCoverageTeamCache(pool, store, input.teamId);
      return result;
    } catch (error) {
      if (commitStarted) {
        destroyed = true;
        connection.destroy();
        if (attempt < 3) continue;
        throw new ProspectLeadConversionError(
          "PROSPECT_LEAD_CONVERSION_COMMIT_OUTCOME_UNKNOWN",
          "候选转线索事务 COMMIT 结果无法确认",
          503
        );
      }
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch {
          destroyed = true;
          connection.destroy();
          throw new ProspectLeadConversionError(
            "PROSPECT_LEAD_CONVERSION_DATA_INTEGRITY",
            "候选转线索事务回滚结果无法确认",
            500
          );
        }
      }
      if ([1205, 1213].includes(mysqlErrorNumber(error))) {
        if (attempt < 3) continue;
        throw new ProspectLeadConversionError(
          "PROSPECT_LEAD_CONVERSION_CONCURRENCY_RETRY_EXHAUSTED",
          "候选转线索并发重试次数已耗尽",
          503
        );
      }
      throw error;
    } finally {
      if (!destroyed) connection.release();
    }
  }
  throw new ProspectLeadConversionError(
    "PROSPECT_LEAD_CONVERSION_DATA_INTEGRITY",
    "候选转线索事务未返回结果",
    500
  );
}

export async function convertProspectToCustomerMysql(
  pool: mysql.Pool,
  store: CrmStore,
  rawInput: ConvertProspectToCustomerPersistedInput
): Promise<ConvertProspectToCustomerResult> {
  const conversionDate = new Date(rawInput.convertedAt);
  if (!Number.isFinite(conversionDate.getTime())) {
    throw new ProspectCustomerConversionError(
      "PROSPECT_CUSTOMER_CONVERSION_INVALID",
      "转换时间无效",
      400
    );
  }
  const input = {
    ...structuredClone(rawInput),
    convertedAt: conversionDate.toISOString()
  };
  const secrets = configuredSecrets(true)!;
  const securedInput = {
    ...input,
    coverageSecret: secrets.stateSecret
  };
  const ids = prospectCustomerConversionIds(securedInput);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await pool.getConnection();
    let transactionStarted = false;
    let commitStarted = false;
    let destroyed = false;
    try {
      await connection.query(
        "SET TRANSACTION ISOLATION LEVEL READ COMMITTED"
      );
      await connection.beginTransaction();
      transactionStarted = true;
      await initializeMetadata(connection, secrets, input.convertedAt);
      await lockTeamGuard(connection, input.teamId, input.convertedAt);
      const coverageState = await loadProspectCoverageState(
        connection,
        input.teamId
      );
      const prospect = coverageState.tenantProspects.find((item) =>
        item.id === input.prospectId
      );
      if (!prospect) {
        throw new ProspectCustomerConversionError(
          "PROSPECT_CUSTOMER_CONVERSION_NOT_FOUND",
          "候选客户不存在或无权访问",
          404
        );
      }
      const crmState = await lockProspectCustomerConversionRows(
        connection,
        input,
        ids,
        prospect.organizationId
      );
      const local = transactionStore(store, coverageState, crmState);
      const result = convertProspectToCustomer(local, securedInput);

      if (!result.replayed) {
        if (result.created) {
          await insertConvertedCustomer(connection, result.customer);
        }
        await insertCustomerConversionAudit(
          connection,
          result.sourceEvent,
          result.customerActivity,
          result.leadActivity
        );
        await updateConvertedCustomerLead(
          connection,
          result.lead,
          input.ownerId,
          input.teamId
        );
        await persistProspectAndEvent(
          connection,
          result.prospect,
          result.coverageEvent,
          secrets
        );
        await connection.query(
          `UPDATE prospect_coverage_team_guards
           SET guard_version = guard_version + 1,updated_at = ?
           WHERE team_id = ?`,
          [new Date(input.convertedAt), input.teamId]
        );
      }

      commitStarted = true;
      await connection.commit();
      transactionStarted = false;
      upsertConversionCache(store.customers, result.customer);
      upsertConversionCache(
        store.customerAcquisitionSourceEvents,
        result.sourceEvent
      );
      upsertConversionCache(
        store.customerActivities,
        result.customerActivity
      );
      upsertConversionCache(store.leads, result.lead);
      upsertConversionCache(store.leadActivities, result.leadActivity);
      await ensureProspectCoverageTeamCache(pool, store, input.teamId);
      return result;
    } catch (error) {
      if (commitStarted) {
        destroyed = true;
        connection.destroy();
        if (attempt < 3) continue;
        throw new ProspectCustomerConversionError(
          "PROSPECT_CUSTOMER_CONVERSION_COMMIT_OUTCOME_UNKNOWN",
          "候选转客户事务 COMMIT 结果无法确认",
          503
        );
      }
      if (transactionStarted) {
        try {
          await connection.rollback();
        } catch {
          destroyed = true;
          connection.destroy();
          throw new ProspectCustomerConversionError(
            "PROSPECT_CUSTOMER_CONVERSION_DATA_INTEGRITY",
            "候选转客户事务回滚结果无法确认",
            500
          );
        }
      }
      if ([1205, 1213].includes(mysqlErrorNumber(error))) {
        if (attempt < 3) continue;
        throw new ProspectCustomerConversionError(
          "PROSPECT_CUSTOMER_CONVERSION_CONCURRENCY_RETRY_EXHAUSTED",
          "候选转客户并发重试次数已耗尽",
          503
        );
      }
      throw error;
    } finally {
      if (!destroyed) connection.release();
    }
  }
  throw new ProspectCustomerConversionError(
    "PROSPECT_CUSTOMER_CONVERSION_DATA_INTEGRITY",
    "候选转客户事务未返回结果",
    500
  );
}
