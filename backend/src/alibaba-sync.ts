/**
 * 阿里巴巴国际站客户管理接入与询盘同步中心：
 * 店铺账号授权状态管理 + 阿里询盘/买家批量去重同步至 CRM 客户池。
 */
import { randomUUID } from "node:crypto";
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
