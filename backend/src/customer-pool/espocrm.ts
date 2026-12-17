import type { Customer, CustomerActivity, User } from "../types.js";
import { entityDuplicateKey } from "../entity-duplicates.js";
import type { PoolRecordRepository } from "./repository.js";
import { normalizeEmailAddresses, normalizePhoneNumbers, primaryContactFields } from "./profile.js";
import { DEFAULT_MATCH_BY, MARKUP_MATCH_BY, normalizeKeyword, type MarkupMatchBy, type MarkupRule } from "./markup.js";
import type { PoolContact, ScriptTemplate, VisitRecord } from "./entities.js";
import { visitActivitySummary, visitActivityType } from "./entities.js";

// ---------------------------------------------------------------------------
// EspoCRM → GoodJob 导入（客户池 · 米欧试点）
//
// 试点客户自建了一套 EspoCRM 客户池（客户 / 联系人 / 拜访记录 / 加价口径 / 话术模板）。
// 这里按 EspoCRM 官方 REST API 读取：
//   GET {base}/api/v1/{Entity}?maxSize=200&offset=0&orderBy=createdAt&order=asc
//   请求头 X-Api-Key: <API 用户的 key>
//   返回 { total: number, list: [...] }
// 多值电话 / 邮箱在 phoneNumberData / emailAddressData 里。
// 自定义实体以 C 开头（录屏里「加价口径」的地址是 #CMarkupRule），自定义字段以 c 开头。
//
// 我们没有对方的源码，自定义字段名是按 EspoCRM 的命名习惯**猜**的候选清单，
// 每个字段都按候选顺序取第一个有值的键。实体名可以用环境变量覆盖；
// 字段候选键是下面的 ESPO_FIELD_CANDIDATES 常量，拿到真实字段名后要把它加进候选清单再发版。
//
// 幂等：每条记录带 externalRef = espocrm:<Entity>:<id>，重复导入只更新不新增；
// 客户还会按「公司名 + 国家」与已有客户合并，避免把手工建过的客户再建一遍。
// ---------------------------------------------------------------------------

export interface EspoCrmConfig {
  baseUrl: string;
  apiKey: string;
  entities: {
    account: string;
    contact: string;
    visit: string;
    markupRule: string;
    scriptTemplate: string;
  };
  pageSize: number;
  /** 这套凭据只允许导入到哪个团队（服务端凭据是全局的，不能让任意团队的主管把对方 CRM 拉进自己团队） */
  teamId: string;
}

export const DEFAULT_ESPO_ENTITIES: EspoCrmConfig["entities"] = {
  account: "Account",
  contact: "Contact",
  visit: "CVisitRecord",
  markupRule: "CMarkupRule",
  scriptTemplate: "CScriptTemplate"
};

/** 凭据只从环境变量读（不落库、不回显）。没配就返回 null，路由据此提示「未配置」 */
export function espoConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EspoCrmConfig | null {
  const baseUrl = String(env.ESPOCRM_BASE_URL || "").trim().replace(/\/+$/u, "");
  const apiKey = String(env.ESPOCRM_API_KEY || "").trim();
  if (!baseUrl || !apiKey) return null;
  return {
    baseUrl,
    apiKey,
    entities: {
      account: env.ESPOCRM_ENTITY_ACCOUNT || DEFAULT_ESPO_ENTITIES.account,
      contact: env.ESPOCRM_ENTITY_CONTACT || DEFAULT_ESPO_ENTITIES.contact,
      visit: env.ESPOCRM_ENTITY_VISIT || DEFAULT_ESPO_ENTITIES.visit,
      markupRule: env.ESPOCRM_ENTITY_MARKUP_RULE || DEFAULT_ESPO_ENTITIES.markupRule,
      scriptTemplate: env.ESPOCRM_ENTITY_SCRIPT_TEMPLATE || DEFAULT_ESPO_ENTITIES.scriptTemplate
    },
    pageSize: Math.min(200, Math.max(1, Number(env.ESPOCRM_PAGE_SIZE || 200) || 200)),
    teamId: String(env.ESPOCRM_TEAM_ID || "").trim()
  };
}

/** 只允许 https；http 只放行本机（本地联调 / 测试夹具） */
export function assertEspoBaseUrl(baseUrl: string) {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("EspoCRM 地址无效");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("EspoCRM 地址必须是 https（本机联调可用 http://127.0.0.1）");
  }
  return url;
}

export type EspoFetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type EspoRecord = Record<string, unknown> & { id: string };

export class EspoCrmClient {
  constructor(private readonly config: EspoCrmConfig, private readonly fetcher: EspoFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })) {
    assertEspoBaseUrl(config.baseUrl);
  }

  /** 拉一个实体的全部记录；实体不存在（404）返回 null，由调用方记成「跳过」 */
  async listAll(entity: string, maxRecords = 20_000): Promise<EspoRecord[] | null> {
    const out: EspoRecord[] = [];
    let offset = 0;
    for (;;) {
      const params = new URLSearchParams({
        maxSize: String(this.config.pageSize),
        offset: String(offset),
        orderBy: "createdAt",
        order: "asc"
      });
      const url = `${this.config.baseUrl}/api/v1/${encodeURIComponent(entity)}?${params}`;
      const response = await this.fetcher(url, { headers: { "X-Api-Key": this.config.apiKey, accept: "application/json" } });
      if (response.status === 404) return null;
      if (response.status === 401 || response.status === 403) throw new Error(`EspoCRM 拒绝访问 ${entity}（${response.status}），请检查 API Key 和 API 用户的角色权限`);
      if (!response.ok) throw new Error(`EspoCRM 读取 ${entity} 失败（HTTP ${response.status}）`);
      const body = await response.json() as { total?: unknown; list?: unknown };
      const list = Array.isArray(body?.list) ? body.list as EspoRecord[] : [];
      out.push(...list.filter((item) => item && typeof item === "object" && typeof item.id === "string"));
      const total = Number(body?.total);
      offset += list.length;
      if (!list.length || (Number.isFinite(total) && total >= 0 && offset >= total) || out.length >= maxRecords) break;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// 字段映射（候选键，按顺序取第一个有值的）
// ---------------------------------------------------------------------------

export const ESPO_FIELD_CANDIDATES = {
  customerType: ["cCustomerType", "customerType", "cKehuLeixing", "type"],
  employeeCount: ["cEmployeeCount", "cEmployees", "employeeCount", "numberOfEmployees"],
  contactName: ["cContactName", "contactName", "cContact"],
  contactTitle: ["cContactTitle", "contactTitle", "cContactPosition", "cPosition"],
  landline: ["cLandline", "landline", "cTelephone", "cFixedPhone"],
  qq: ["cQq", "cQQ", "qq"],
  wechat: ["cWechat", "cWeChat", "cWeixin", "wechat"],
  otherClues: ["cOtherClues", "cOtherLeads", "cOtherInfo", "otherClues"],
  inPublicPool: ["cInPublicPool", "cIsPublic", "cPublicPool", "inPublicPool"],
  visitAt: ["cVisitAt", "cVisitDate", "dateStart", "visitAt", "createdAt"],
  visitMethod: ["cVisitMethod", "cMethod", "cVisitType", "method"],
  visitPurpose: ["cPurpose", "purpose", "name"],
  visitContent: ["cContent", "description", "content"],
  visitResult: ["cResult", "result"],
  visitNextStep: ["cNextStep", "nextStep"],
  visitNextAt: ["cNextVisitAt", "cNextVisitDate", "nextVisitAt"],
  markupKeyword: ["cProductName", "cProduct", "cKeyword", "productName", "name"],
  markupAmount: ["cAmount", "cMarkup", "cMarkupAmount", "amount"],
  markupIsDefault: ["cIsDefault", "isDefault"],
  markupFeeType: ["cFeeType", "feeType"],
  markupMatchBy: ["cMatchBy", "matchBy"],
  markupNote: ["cNote", "description"],
  scriptContent: ["cContent", "description", "content", "body"],
  scriptCategory: ["cCategory", "category"]
} as const;

function pick(record: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && !value.trim()) continue;
    return value;
  }
  return undefined;
}

function str(record: Record<string, unknown>, keys: readonly string[], max = 500) {
  const value = pick(record, keys);
  if (value === undefined) return "";
  if (Array.isArray(value)) return value.map(String).join(" / ").slice(0, max);
  return String(value).trim().slice(0, max);
}

function truthy(value: unknown) {
  return value === true || value === 1 || ["1", "true", "yes", "是"].includes(String(value ?? "").trim().toLowerCase());
}

/** EspoCRM 的时间是 UTC 的「YYYY-MM-DD HH:mm:ss」 */
export function espoDateToIso(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/u.test(raw) ? `${raw.replace(" ", "T")}Z` : raw;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : "";
}

function espoPhones(record: Record<string, unknown>) {
  const data = Array.isArray(record.phoneNumberData) ? record.phoneNumberData as Array<Record<string, unknown>> : [];
  const fromData = data.map((item) => ({ type: String(item.type || ""), number: String(item.phoneNumber || "") }));
  if (!fromData.length && record.phoneNumber) fromData.push({ type: "", number: String(record.phoneNumber) });
  return normalizePhoneNumbers(fromData);
}

function espoEmails(record: Record<string, unknown>) {
  const data = Array.isArray(record.emailAddressData) ? record.emailAddressData as Array<Record<string, unknown>> : [];
  const list = data.map((item) => String(item.emailAddress || ""));
  if (!list.length && record.emailAddress) list.push(String(record.emailAddress));
  return normalizeEmailAddresses(list);
}

export function externalRef(entity: string, id: string) {
  return `espocrm:${entity}:${id}`;
}

// ---------------------------------------------------------------------------
// 导入
// ---------------------------------------------------------------------------

export interface EspoImportTarget {
  customers: Customer[];
  customerActivities: CustomerActivity[];
  users: Pick<User, "id" | "name" | "teamId">[];
  persist(): Promise<void>;
}

export interface EspoImportActor {
  id: string;
  teamId: string;
}

export interface EspoEntityReport {
  entity: string;
  fetched: number;
  created: number;
  updated: number;
  skipped: number;
  /** 实体在对方系统里不存在（404） */
  missing: boolean;
}

export interface EspoImportReport {
  startedAt: string;
  finishedAt: string;
  baseUrl: string;
  dryRun: boolean;
  entities: Record<"account" | "contact" | "visit" | "markupRule" | "scriptTemplate", EspoEntityReport>;
  warnings: string[];
}

function emptyReport(entity: string): EspoEntityReport {
  return { entity, fetched: 0, created: 0, updated: 0, skipped: 0, missing: false };
}

/**
 * 合并进已有客户时只带对方真有值的字段：空串、空列表、「待维护」占位都不覆盖，
 * 否则销售在本系统手填的联系人、电话、微信会在每次重新导入时被静默清掉。
 */
/** 对方的匹配维度（英文键或中文名）→ 本系统的 matchBy；认不出返回 null */
export function espoMatchBy(raw: string): MarkupMatchBy | null {
  const value = raw.trim();
  if ((MARKUP_MATCH_BY as string[]).includes(value)) return value as MarkupMatchBy;
  const byLabel: Record<string, MarkupMatchBy> = { 客户: "customer", 品名: "product", 产品: "product", 客户类型: "customerType", 船司: "carrier", 船公司: "carrier" };
  return byLabel[value] || null;
}

export function mergeableFields(fields: Partial<Customer>, supplied: { contact: boolean; country: boolean }): Partial<Customer> {
  const out: Partial<Customer> = {};
  for (const [key, value] of Object.entries(fields) as Array<[keyof Customer, unknown]>) {
    // 「待维护」「未知」是新建时的占位，对方没给值时不拿它覆盖已有资料
    if (key === "contact" && !supplied.contact) continue;
    if (key === "country" && !supplied.country) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && !value.trim()) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

function newId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 跑一次导入。dryRun 时只统计「会新增 / 会更新多少」，不写任何东西。
 * 顺序固定：客户 → 联系人 → 拜访记录（后两者要靠客户的 externalRef 找归属）→ 加价口径 → 话术模板。
 */
export async function importFromEspoCrm(input: {
  client: EspoCrmClient;
  config: EspoCrmConfig;
  target: EspoImportTarget;
  repository: PoolRecordRepository;
  actor: EspoImportActor;
  dryRun?: boolean;
  now?: () => Date;
}): Promise<EspoImportReport> {
  const { client, config, target, repository, actor } = input;
  const dryRun = Boolean(input.dryRun);
  const now = input.now || (() => new Date());
  const startedAt = now().toISOString();
  const warnings: string[] = [];
  const report: EspoImportReport["entities"] = {
    account: emptyReport(config.entities.account),
    contact: emptyReport(config.entities.contact),
    visit: emptyReport(config.entities.visit),
    markupRule: emptyReport(config.entities.markupRule),
    scriptTemplate: emptyReport(config.entities.scriptTemplate)
  };
  const teamUsers = target.users.filter((user) => user.teamId === actor.teamId);
  const userByName = new Map(teamUsers.map((user) => [normalizeKeyword(user.name), user.id]));
  const unmatchedOwners = new Set<string>();
  const ownerFor = (record: Record<string, unknown>) => {
    const name = String(record.assignedUserName || "").trim();
    if (!name) return "";
    // 丁总的跟进人叫「丁涛-销售视角」这种「姓名-视角」形式，先整名匹配，再按「-」前的姓名匹配
    const id = userByName.get(normalizeKeyword(name)) || userByName.get(normalizeKeyword(name.split(/[-－—]/u)[0]));
    if (!id) unmatchedOwners.add(name);
    return id || actor.id;
  };

  // ---- 客户 ----
  const accounts = await client.listAll(config.entities.account);
  const customerByRef = new Map<string, Customer>();
  for (const customer of target.customers) {
    if (customer.teamId === actor.teamId && customer.externalRef) customerByRef.set(customer.externalRef, customer);
  }
  if (!accounts) {
    report.account.missing = true;
    warnings.push(`对方系统没有实体 ${config.entities.account}，客户未导入`);
  } else {
    report.account.fetched = accounts.length;
    for (const record of accounts) {
      const name = str(record, ["name"], 200);
      if (!name) {
        report.account.skipped += 1;
        continue;
      }
      const ref = externalRef(config.entities.account, record.id);
      const rawCountry = str(record, ["billingAddressCountry", "shippingAddressCountry", "cCountry"], 80);
      const country = rawCountry || "未知";
      const phoneNumbers = espoPhones(record);
      const emailAddresses = espoEmails(record);
      const assigned = String(record.assignedUserId || "").trim();
      const inPool = truthy(pick(record, ESPO_FIELD_CANDIDATES.inPublicPool)) || !assigned;
      const ownerId = inPool ? "" : ownerFor(record);
      const contactName = str(record, ESPO_FIELD_CANDIDATES.contactName, 100);
      const fields: Partial<Customer> = {
        company: name,
        companyFullName: name,
        billingName: name,
        country,
        contact: contactName || "待维护",
        contactTitle: str(record, ESPO_FIELD_CANDIDATES.contactTitle, 120),
        customerType: str(record, ESPO_FIELD_CANDIDATES.customerType, 40),
        employeeCount: str(record, ESPO_FIELD_CANDIDATES.employeeCount, 40),
        phoneNumbers,
        emailAddresses,
        ...primaryContactFields({ phoneNumbers, emailAddresses }),
        landline: str(record, ESPO_FIELD_CANDIDATES.landline, 40),
        qq: str(record, ESPO_FIELD_CANDIDATES.qq, 40),
        wechat: str(record, ESPO_FIELD_CANDIDATES.wechat, 100),
        otherNotes: str(record, ESPO_FIELD_CANDIDATES.otherClues, 2000),
        website: str(record, ["website"], 255),
        externalRef: ref
      };
      const existing = customerByRef.get(ref)
        || target.customers.find((item) => item.teamId === actor.teamId && entityDuplicateKey(item.company, item.country) === entityDuplicateKey(name, country));
      if (existing) {
        report.account.updated += 1;
        // 全称 / 开票抬头是本系统维护的单据信息，对方只有简称：已有值时不覆盖
        const merged = mergeableFields(fields, { contact: Boolean(contactName), country: Boolean(rawCountry) });
        if (existing.companyFullName) delete merged.companyFullName;
        if (existing.billingName) delete merged.billingName;
        if (!dryRun) Object.assign(existing, merged);
        if (existing) customerByRef.set(ref, existing);
        continue;
      }
      report.account.created += 1;
      const createdAt = espoDateToIso(record.createdAt) || now().toISOString();
      const customer: Customer = {
        id: newId("c_espo"),
        ownerId,
        teamId: actor.teamId,
        stage: "询盘",
        amount: 0,
        health: 72,
        source: "EspoCRM 导入",
        grade: "C",
        lifecycleStatus: "open",
        nextReminder: "",
        wecomBound: false,
        billingAddress: "",
        documentContact: "",
        defaultPortDischarge: "",
        defaultIncoterm: "",
        defaultPaymentTerm: "",
        poolStatus: inPool ? "public" : "owned",
        // 认领时间记导入时刻，不用对方的建档时间：否则建档超过 90 天的老客户一导入就全部满足「未成交回收」
        claimedAt: inPool ? "" : now().toISOString(),
        ownershipVersion: 0,
        createdAt,
        ...fields
      } as Customer;
      customerByRef.set(ref, customer);
      if (!dryRun) target.customers.unshift(customer);
    }
  }

  // ---- 联系人 ----
  const contacts = await client.listAll(config.entities.contact);
  if (!contacts) {
    report.contact.missing = true;
    warnings.push(`对方系统没有实体 ${config.entities.contact}，联系人未导入`);
  } else {
    report.contact.fetched = contacts.length;
    const existingContacts = await repository.list<PoolContact>(actor.teamId, "contact");
    const contactByRef = new Map(existingContacts.filter((item) => item.externalRef).map((item) => [item.externalRef, item]));
    for (const record of contacts) {
      const accountId = String(record.accountId || (Array.isArray(record.accountsIds) ? record.accountsIds[0] : "") || "");
      const customer = accountId ? customerByRef.get(externalRef(config.entities.account, accountId)) : undefined;
      const name = str(record, ["name"], 120)
        || [str(record, ["lastName"], 60), str(record, ["firstName"], 60)].filter(Boolean).join("");
      if (!name || !customer) {
        report.contact.skipped += 1;
        if (name && !customer) warnings.push(`联系人「${name}」没有关联到已导入的客户，已跳过`);
        continue;
      }
      const ref = externalRef(config.entities.contact, record.id);
      const existing = contactByRef.get(ref);
      const stamp = now().toISOString();
      const contact: PoolContact = {
        id: existing?.id || newId("pc"),
        teamId: actor.teamId,
        customerId: customer.id,
        customerName: customer.company,
        name,
        title: str(record, ["title", "cTitle"], 120),
        phoneNumbers: espoPhones(record),
        emailAddresses: espoEmails(record),
        wechat: str(record, ESPO_FIELD_CANDIDATES.wechat, 100),
        qq: str(record, ESPO_FIELD_CANDIDATES.qq, 40),
        isPrimary: existing?.isPrimary ?? false,
        remark: str(record, ["description"], 1000),
        ownerId: customer.ownerId,
        createdBy: existing?.createdBy || actor.id,
        externalRef: ref,
        createdAt: existing?.createdAt || espoDateToIso(record.createdAt) || stamp,
        updatedAt: stamp
      };
      if (existing) report.contact.updated += 1;
      else report.contact.created += 1;
      if (!dryRun) await repository.put("contact", contact);
    }
  }

  // ---- 拜访记录 ----
  const visits = await client.listAll(config.entities.visit);
  if (!visits) {
    report.visit.missing = true;
    warnings.push(`对方系统没有实体 ${config.entities.visit}，拜访记录未导入（若实体名不同，设置 ESPOCRM_ENTITY_VISIT）`);
  } else {
    report.visit.fetched = visits.length;
    const existingVisits = await repository.list<VisitRecord>(actor.teamId, "visit_record");
    const visitByRef = new Map(existingVisits.filter((item) => item.externalRef).map((item) => [item.externalRef, item]));
    for (const record of visits) {
      const accountId = String(
        record.accountId
        || (record.parentType === config.entities.account ? record.parentId : "")
        || ""
      );
      const customer = accountId ? customerByRef.get(externalRef(config.entities.account, accountId)) : undefined;
      if (!customer) {
        report.visit.skipped += 1;
        continue;
      }
      const ref = externalRef(config.entities.visit, record.id);
      const existing = visitByRef.get(ref);
      const stamp = now().toISOString();
      const visitAtIso = espoDateToIso(pick(record, ESPO_FIELD_CANDIDATES.visitAt));
      const visit: VisitRecord = {
        id: existing?.id || newId("pv"),
        teamId: actor.teamId,
        customerId: customer.id,
        customerName: customer.company,
        contactName: str(record, ["contactName", "cContactName"], 120),
        visitAt: visitAtIso ? visitAtIso.slice(0, 16).replace("T", " ") : "",
        method: str(record, ESPO_FIELD_CANDIDATES.visitMethod, 20) || "上门拜访",
        location: str(record, ["cLocation", "location"], 200),
        purpose: str(record, ESPO_FIELD_CANDIDATES.visitPurpose, 200),
        content: str(record, ESPO_FIELD_CANDIDATES.visitContent, 4000),
        result: str(record, ESPO_FIELD_CANDIDATES.visitResult, 1000),
        nextStep: str(record, ESPO_FIELD_CANDIDATES.visitNextStep, 1000),
        nextVisitAt: str(record, ESPO_FIELD_CANDIDATES.visitNextAt, 40),
        ownerId: customer.ownerId || actor.id,
        createdBy: existing?.createdBy || actor.id,
        activityId: existing?.activityId || "",
        externalRef: ref,
        createdAt: existing?.createdAt || espoDateToIso(record.createdAt) || stamp,
        updatedAt: stamp
      };
      if (existing) {
        report.visit.updated += 1;
      } else {
        report.visit.created += 1;
        // 新导入的拜访同时进客户跟进时间线（回收规则按它判断「有没有联系过」）
        visit.activityId = newId("ca_espo");
        if (!dryRun) {
          target.customerActivities.unshift({
            id: visit.activityId,
            customerId: customer.id,
            type: visitActivityType(visit.method),
            content: visitActivitySummary(visit),
            operatorId: visit.ownerId,
            nextReminder: visit.nextVisitAt,
            createdAt: visitAtIso || visit.createdAt
          });
        }
      }
      if (!dryRun) await repository.put("visit_record", visit);
    }
  }

  // ---- 加价口径 ----
  const markups = await client.listAll(config.entities.markupRule);
  if (!markups) {
    report.markupRule.missing = true;
    warnings.push(`对方系统没有实体 ${config.entities.markupRule}，加价口径未导入`);
  } else {
    report.markupRule.fetched = markups.length;
    const existingRules = await repository.list<MarkupRule>(actor.teamId, "markup_rule");
    for (const record of markups) {
      const rawKeyword = str(record, ESPO_FIELD_CANDIDATES.markupKeyword, 120);
      const isDefault = truthy(pick(record, ESPO_FIELD_CANDIDATES.markupIsDefault)) || rawKeyword === "_default";
      const amount = Number(pick(record, ESPO_FIELD_CANDIDATES.markupAmount));
      const feeTypeRaw = str(record, ESPO_FIELD_CANDIDATES.markupFeeType, 20);
      const feeType = feeTypeRaw === "delivery" || feeTypeRaw === "送仓" ? "delivery"
        : feeTypeRaw === "ocean" || feeTypeRaw === "海运" ? "ocean" : "clearance";
      if ((!rawKeyword && !isDefault) || !Number.isFinite(amount) || amount < 0) {
        report.markupRule.skipped += 1;
        warnings.push(`加价口径「${rawKeyword || record.id}」缺少品名或金额，已跳过`);
        continue;
      }
      const ref = externalRef(config.entities.markupRule, record.id);
      const keyword = isDefault ? "" : rawKeyword;
      // 匹配维度：对方给了就用对方的，否则按费用类型的默认（清关→品名、送仓→客户类型、海运→船司）
      const matchByRaw = str(record, ESPO_FIELD_CANDIDATES.markupMatchBy, 40);
      const matchBy: MarkupMatchBy = espoMatchBy(matchByRaw) || DEFAULT_MATCH_BY[feeType];
      const existing = existingRules.find((rule) => rule.externalRef === ref)
        || existingRules.find((rule) => rule.feeType === feeType && (isDefault ? rule.isDefault : !rule.isDefault && rule.matchBy === matchBy && normalizeKeyword(rule.keyword) === normalizeKeyword(keyword)));
      const stamp = now().toISOString();
      const rule: MarkupRule = {
        id: existing?.id || newId("mk"),
        teamId: actor.teamId,
        feeType,
        matchBy,
        keyword,
        isDefault,
        amount: Math.round(amount * 100) / 100,
        currency: str(record, ["cCurrency", "amountCurrency"], 8) || "USD",
        unit: "per_container",
        note: str(record, ESPO_FIELD_CANDIDATES.markupNote, 500),
        source: "espocrm",
        externalRef: ref,
        createdBy: existing?.createdBy || actor.id,
        createdAt: existing?.createdAt || stamp,
        updatedAt: stamp
      };
      if (existing) report.markupRule.updated += 1;
      else report.markupRule.created += 1;
      if (!dryRun) {
        await repository.put("markup_rule", rule);
        if (!existing) existingRules.push(rule);
      }
    }
  }

  // ---- 话术模板 ----
  const scripts = await client.listAll(config.entities.scriptTemplate);
  if (!scripts) {
    report.scriptTemplate.missing = true;
  } else {
    report.scriptTemplate.fetched = scripts.length;
    const existingScripts = await repository.list<ScriptTemplate>(actor.teamId, "script_template");
    for (const record of scripts) {
      const title = str(record, ["name"], 120);
      const content = str(record, ESPO_FIELD_CANDIDATES.scriptContent, 8000);
      if (!title || !content) {
        report.scriptTemplate.skipped += 1;
        continue;
      }
      const ref = externalRef(config.entities.scriptTemplate, record.id);
      const existing = existingScripts.find((item) => item.externalRef === ref);
      const stamp = now().toISOString();
      const template: ScriptTemplate = {
        id: existing?.id || newId("st"),
        teamId: actor.teamId,
        title,
        category: str(record, ESPO_FIELD_CANDIDATES.scriptCategory, 20) || "其他",
        content,
        isDefaultQuoteTemplate: existing?.isDefaultQuoteTemplate ?? false,
        createdBy: existing?.createdBy || actor.id,
        externalRef: ref,
        createdAt: existing?.createdAt || stamp,
        updatedAt: stamp
      };
      if (existing) report.scriptTemplate.updated += 1;
      else report.scriptTemplate.created += 1;
      if (!dryRun) await repository.put("script_template", template);
    }
  }

  if (unmatchedOwners.size) {
    warnings.push(`以下跟进人在 GoodJob 里找不到同名账号，客户先挂在导入人名下：${[...unmatchedOwners].join("、")}`);
  }
  if (!dryRun) await target.persist();
  return {
    startedAt,
    finishedAt: now().toISOString(),
    baseUrl: config.baseUrl,
    dryRun,
    entities: report,
    warnings
  };
}
