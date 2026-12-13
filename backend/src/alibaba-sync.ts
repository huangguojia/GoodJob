/**
 * 阿里巴巴国际站客户管理接入与询盘同步中心：
 * 店铺账号授权状态管理 + 阿里询盘/买家批量去重同步至 CRM 客户池。
 *
 * 除「询盘 → 客户池」外，这里还承载「阿里店铺客户列表 → CRM 线索池」的落库记账：
 * 数据由本机 Chrome 扩展（goodjob 插件）在已登录的阿里页面采集后推上来，
 * 服务端只负责去重、建线索、记批次 —— 不在服务端直连阿里（没有店铺 OpenAPI 授权时不可行）。
 */
import { createHash, randomUUID } from "node:crypto";
import { encryptSecretValue } from "./credential-security.js";
import { readJsonSetting, writeJsonSetting } from "./json-settings.js";

export interface AlibabaAccountConfig {
  storeName: string;
  memberId: string;
  status: "connected" | "disconnected";
  encryptedAppSecret?: string;
  lastSyncedAt: string;
  updatedBy: string;
}

export interface AlibabaSyncBatchLog {
  id: string;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  operatorName: string;
  syncedAt: string;
}

interface AlibabaHubStore {
  account: AlibabaAccountConfig;
  batches: AlibabaSyncBatchLog[];
  buyerLinks: Record<string, string>; // alibabaBuyerId -> customerId
}

function keyOf(teamId: string) {
  return `alibaba.crm.hub:${teamId || "default"}`;
}

async function readHub(teamId: string): Promise<AlibabaHubStore> {
  return readJsonSetting<AlibabaHubStore>(keyOf(teamId), {
    account: {
      storeName: "",
      memberId: "",
      status: "disconnected",
      lastSyncedAt: "",
      updatedBy: ""
    },
    batches: [],
    buyerLinks: {}
  });
}

async function writeHub(teamId: string, hub: AlibabaHubStore) {
  await writeJsonSetting(keyOf(teamId), hub);
}

export async function getAlibabaStatus(teamId: string) {
  const hub = await readHub(teamId);
  const { encryptedAppSecret, ...pubAccount } = hub.account;
  return {
    account: { ...pubAccount, hasSecret: Boolean(encryptedAppSecret) },
    linkedBuyerCount: Object.keys(hub.buyerLinks).length,
    recentBatches: hub.batches.slice(0, 10)
  };
}

export async function saveAlibabaAccount(input: {
  teamId: string;
  storeName: string;
  memberId: string;
  appSecret?: string;
  status?: "connected" | "disconnected";
  operatorName: string;
}) {
  const hub = await readHub(input.teamId);
  hub.account = {
    storeName: input.storeName.trim(),
    memberId: input.memberId.trim(),
    status: input.status || (input.storeName.trim() ? "connected" : "disconnected"),
    encryptedAppSecret: input.appSecret
      ? encryptSecretValue("alibaba_open_api", input.teamId, input.appSecret)
      : hub.account.encryptedAppSecret,
    lastSyncedAt: hub.account.lastSyncedAt || "",
    updatedBy: input.operatorName
  };
  await writeHub(input.teamId, hub);
  return getAlibabaStatus(input.teamId);
}

export async function recordAlibabaSyncResult(input: {
  teamId: string;
  buyerLinks: Record<string, string>;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  operatorName: string;
}) {
  const hub = await readHub(input.teamId);
  const now = new Date().toISOString();
  hub.buyerLinks = { ...hub.buyerLinks, ...input.buyerLinks };
  hub.account.lastSyncedAt = now;
  hub.batches.unshift({
    id: `ali_${randomUUID().slice(0, 10)}`,
    createdCount: input.createdCount,
    updatedCount: input.updatedCount,
    skippedCount: input.skippedCount,
    operatorName: input.operatorName,
    syncedAt: now
  });
  hub.batches = hub.batches.slice(0, 30);
  await writeHub(input.teamId, hub);
  return {
    batch: hub.batches[0],
    status: await getAlibabaStatus(input.teamId)
  };
}

export async function getAlibabaBuyerLinkMap(teamId: string) {
  const hub = await readHub(teamId);
  return hub.buyerLinks;
}

/* ------------------------------------------------------------------ */
/* 阿里店铺客户列表 → CRM 线索池                                        */
/* ------------------------------------------------------------------ */

export interface AlibabaLeadBatchLog {
  id: string;
  syncedCount: number;
  duplicateCount: number;
  skippedCount: number;
  sourceLabel: string;
  keyword: string;
  operatorName: string;
  syncedAt: string;
}

interface AlibabaLeadStore {
  batches: AlibabaLeadBatchLog[];
  /** 阿里买家标识（买家 ID 或哈希键）→ CRM leadId */
  buyerLinks: Record<string, string>;
}

function leadKeyOf(teamId: string) {
  return `alibaba.leads:${teamId || "default"}`;
}

/**
 * 阿里的行没有稳定主键可依赖：客户列表接口给的是加密账号 ID，DOM 里只有公司名 + 国家。
 * 所以外部编号优先用买家 ID，缺失时退化为「公司|国家|联系人」的 sha1 —— 同一家公司
 * 反复同步不会翻倍，公司改名才会被当成新线索（可接受，改名本就是新事实）。
 */
export function alibabaLeadExternalId(input: {
  buyerId?: string;
  company: string;
  country?: string;
  contact?: string;
}) {
  const buyerId = (input.buyerId || "").trim();
  if (buyerId) return `alibaba:${buyerId}`.slice(0, 180);
  const seed = [input.company, input.country || "", input.contact || ""]
    .map((item) => String(item || "").trim().toLowerCase())
    .join("|");
  return `alibaba:h_${createHash("sha1").update(seed).digest("hex").slice(0, 24)}`;
}

async function readLeadStore(teamId: string): Promise<AlibabaLeadStore> {
  return readJsonSetting<AlibabaLeadStore>(leadKeyOf(teamId), { batches: [], buyerLinks: {} });
}

export async function getAlibabaLeadLinks(teamId: string) {
  const store = await readLeadStore(teamId);
  return store.buyerLinks;
}

export async function getAlibabaLeadSyncStatus(teamId: string) {
  const store = await readLeadStore(teamId);
  return {
    linkedLeadCount: Object.keys(store.buyerLinks).length,
    recentBatches: store.batches.slice(0, 10)
  };
}

export async function recordAlibabaLeadImport(input: {
  teamId: string;
  leadLinks: Record<string, string>;
  syncedCount: number;
  duplicateCount: number;
  skippedCount: number;
  sourceLabel: string;
  keyword: string;
  operatorName: string;
}) {
  const store = await readLeadStore(input.teamId);
  const now = new Date().toISOString();
  store.buyerLinks = { ...store.buyerLinks, ...input.leadLinks };
  store.batches.unshift({
    id: `alil_${randomUUID().slice(0, 10)}`,
    syncedCount: input.syncedCount,
    duplicateCount: input.duplicateCount,
    skippedCount: input.skippedCount,
    sourceLabel: input.sourceLabel,
    keyword: input.keyword,
    operatorName: input.operatorName,
    syncedAt: now
  });
  store.batches = store.batches.slice(0, 30);
  await writeJsonSetting(leadKeyOf(input.teamId), store);
  return {
    batch: store.batches[0],
    linkedLeadCount: Object.keys(store.buyerLinks).length,
    recentBatches: store.batches.slice(0, 10)
  };
}
