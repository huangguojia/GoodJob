/**
 * 统一文件中心第三方云盘（WPS Office / 百度网盘）OAuth 适配与 7 类业务对象关联层。
 *
 * 设计原则：
 * 1. 采用统一文件抽象接口，WPS 与百度网盘各自封装平台元信息，不互相耦合。
 * 2. 绝不保存用户登录密码；OAuth Token 一律经 encryptSecretValue 加密落库，对外只返回脱敏状态。
 * 3. 保留云端文件原始 ID、来源（local/wps/baidu_pan）、目录路径与版本信息。
 * 4. 不具备官方接口权限时提供明确的原平台跳转备用方案，绝不虚构第三方接口能力。
 * 5. 云端文件解绑/移除仅删除索引关联，与 CRM 客户/商机/合同/工单业务记录完全解耦。
 */
import { randomUUID } from "node:crypto";
import { encryptSecretValue } from "./credential-security.js";
import { readJsonSetting, writeJsonSetting } from "./json-settings.js";

export type CloudDriveProvider = "wps" | "baidu_pan";
export type UnifiedFileSource = "local" | "wps" | "baidu_pan";
export type FileBusinessEntityType =
  | "product_model"
  | "knowledge_category"
  | "customer"
  | "deal"
  | "quotation"
  | "contract"
  | "after_sales";

export const FILE_BUSINESS_ENTITY_LABELS: Record<FileBusinessEntityType, string> = {
  product_model: "产品型号",
  knowledge_category: "知识库分类",
  customer: "CRM 客户",
  deal: "商机项目",
  quotation: "报价单",
  contract: "销售合同",
  after_sales: "售后工单"
};

export interface CloudDriveConnectionRecord {
  provider: CloudDriveProvider;
  accountName: string;
  status: "connected" | "expired" | "disconnected";
  authorizedAt: string;
  expiresAt: string;
  scopes: string[];
  encryptedAccessToken?: string;
  encryptedRefreshToken?: string;
  updatedBy: string;
}

export interface FileBusinessLink {
  id: string;
  entityType: FileBusinessEntityType;
  entityId: string;
  entityLabel: string;
  createdBy: string;
  createdAt: string;
}

export interface UnifiedCloudFileRecord {
  id: string;
  source: UnifiedFileSource;
  remoteId: string;
  name: string;
  folderPath: string;
  mime: string;
  size: number;
  version: string;
  externalUrl: string;
  shareUrl: string;
  links: FileBusinessLink[];
  ownerId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
}

interface CloudHubStore {
  connections: Partial<Record<CloudDriveProvider, CloudDriveConnectionRecord>>;
  items: UnifiedCloudFileRecord[];
}

const PROVIDER_META: Record<CloudDriveProvider, {
  name: string;
  platformUrl: string;
  envClientId: string;
  defaultScopes: string[];
  fallbackNote: string;
}> = {
  wps: {
    name: "WPS Office 云文档",
    platformUrl: "https://www.kdocs.cn/",
    envClientId: "WPS_OAUTH_CLIENT_ID",
    defaultScopes: ["kso.file.read", "kso.file.write", "kso.user.base"],
    fallbackNote: "未配置 WPS 开放平台 OAuth 应用凭据时，支持记录云文档链接并一键跳转 WPS 网页版在线编辑。"
  },
  baidu_pan: {
    name: "百度网盘",
    platformUrl: "https://pan.baidu.com/",
    envClientId: "BAIDU_PAN_APP_KEY",
    defaultScopes: ["basic", "netdisk"],
    fallbackNote: "未配置百度网盘开放平台 AppKey 时，支持登记网盘文件/分享链接并直接调用原平台预览下载，不强制下载到本地。"
  }
};

function hubKey(teamId: string) {
  return `filecenter.cloud.hub:${teamId || "default"}`;
}

async function readHub(teamId: string): Promise<CloudHubStore> {
  return readJsonSetting<CloudHubStore>(hubKey(teamId), { connections: {}, items: [] });
}

async function writeHub(teamId: string, hub: CloudHubStore) {
  await writeJsonSetting(hubKey(teamId), hub);
}

export function buildCloudOAuthAuthorizeInfo(provider: CloudDriveProvider, redirectUri: string) {
  const meta = PROVIDER_META[provider];
  const clientId = String(process.env[meta.envClientId] || "").trim();
  const state = randomUUID().replace(/-/g, "").slice(0, 16);
  if (!clientId) {
    return {
      provider,
      name: meta.name,
      configured: false,
      requiredEnvVars: provider === "wps"
        ? ["WPS_OAUTH_CLIENT_ID", "WPS_OAUTH_CLIENT_SECRET"]
        : ["BAIDU_PAN_APP_KEY", "BAIDU_PAN_SECRET_KEY"],
      authorizeUrl: "",
      platformUrl: meta.platformUrl,
      fallbackNote: meta.fallbackNote
    };
  }
  const authorizeUrl = provider === "wps"
    ? `https://openapi.wps.cn/oauthapi/v2/authorize?appid=${encodeURIComponent(clientId)}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(meta.defaultScopes.join(","))}&state=${state}`
    : `https://openapi.baidu.com/oauth/2.0/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(meta.defaultScopes.join(","))}&state=${state}`;
  return {
    provider,
    name: meta.name,
    configured: true,
    requiredEnvVars: [],
    authorizeUrl,
    platformUrl: meta.platformUrl,
    fallbackNote: meta.fallbackNote
  };
}

export async function listCloudConnections(teamId: string) {
  const hub = await readHub(teamId);
  const now = Date.now();
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  return (["wps", "baidu_pan"] as CloudDriveProvider[]).map((provider) => {
    const meta = PROVIDER_META[provider];
    const rec = hub.connections[provider];
    const oauthConfigured = Boolean(process.env[meta.envClientId]);
    const expiresMs = rec?.expiresAt ? Date.parse(rec.expiresAt) : 0;
    const isExpired = Boolean(rec && rec.status === "connected" && expiresMs > 0 && expiresMs <= now);
    const status = !rec ? "disconnected" : isExpired ? "expired" : rec.status;
    const expiringSoon = Boolean(status === "connected" && expiresMs > now && expiresMs - now <= sevenDays);
    return {
      provider,
      name: meta.name,
      status,
      accountName: rec?.accountName || "",
      authorizedAt: rec?.authorizedAt || "",
      expiresAt: rec?.expiresAt || "",
      expiringSoon,
      scopes: rec?.scopes?.length ? rec.scopes : meta.defaultScopes,
      oauthConfigured,
      platformUrl: meta.platformUrl,
      fallbackNote: meta.fallbackNote,
      hasEncryptedToken: Boolean(rec?.encryptedAccessToken)
    };
  });
}

export async function connectCloudDrive(input: {
  teamId: string;
  provider: CloudDriveProvider;
  accountName: string;
  accessToken?: string;
  refreshToken?: string;
  expiresInDays?: number;
  scopes?: string[];
  operatorName: string;
}) {
  const hub = await readHub(input.teamId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.max(1, Math.min(365, input.expiresInDays || 30)) * 24 * 60 * 60 * 1000).toISOString();
  const aad = `${input.teamId}:${input.provider}`;
  hub.connections[input.provider] = {
    provider: input.provider,
    accountName: input.accountName.trim(),
    status: "connected",
    authorizedAt: now.toISOString(),
    expiresAt,
    scopes: input.scopes?.length ? input.scopes : PROVIDER_META[input.provider].defaultScopes,
    encryptedAccessToken: input.accessToken ? encryptSecretValue("cloud_drive_oauth", aad, input.accessToken) : hub.connections[input.provider]?.encryptedAccessToken,
    encryptedRefreshToken: input.refreshToken ? encryptSecretValue("cloud_drive_oauth", aad, input.refreshToken) : hub.connections[input.provider]?.encryptedRefreshToken,
    updatedBy: input.operatorName
  };
  await writeHub(input.teamId, hub);
  return listCloudConnections(input.teamId);
}

export async function disconnectCloudDrive(teamId: string, provider: CloudDriveProvider) {
  const hub = await readHub(teamId);
  delete hub.connections[provider];
  await writeHub(teamId, hub);
  return listCloudConnections(teamId);
}

export async function listUnifiedCloudFiles(input: {
  teamId: string;
  source?: string;
  entityType?: string;
  q?: string;
}) {
  const hub = await readHub(input.teamId);
  const q = (input.q || "").trim().toLowerCase();
  const items = hub.items.filter((item) => {
    if (input.source && input.source !== "all" && item.source !== input.source) return false;
    if (input.entityType && input.entityType !== "all" && !item.links.some((l) => l.entityType === input.entityType)) return false;
    if (q) {
      const hay = `${item.name} ${item.folderPath} ${item.remoteId} ${item.links.map((l) => l.entityLabel).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  return { items, total: items.length };
}

export async function registerUnifiedCloudFile(input: {
  teamId: string;
  ownerId: string;
  source: UnifiedFileSource;
  remoteId?: string;
  name: string;
  folderPath?: string;
  mime?: string;
  size?: number;
  version?: string;
  externalUrl?: string;
  shareUrl?: string;
  initialLink?: { entityType: FileBusinessEntityType; entityId: string; entityLabel: string; operatorName: string };
}) {
  const hub = await readHub(input.teamId);
  const now = new Date().toISOString();
  const item: UnifiedCloudFileRecord = {
    id: `cf_${randomUUID().slice(0, 12)}`,
    source: input.source,
    remoteId: (input.remoteId || "").trim() || `rem_${Date.now()}`,
    name: input.name.trim(),
    folderPath: (input.folderPath || "/").trim() || "/",
    mime: (input.mime || "application/octet-stream").trim(),
    size: Number(input.size || 0),
    version: (input.version || "v1").trim(),
    externalUrl: (input.externalUrl || "").trim(),
    shareUrl: (input.shareUrl || "").trim(),
    links: input.initialLink
      ? [{
          id: `fl_${randomUUID().slice(0, 10)}`,
          entityType: input.initialLink.entityType,
          entityId: input.initialLink.entityId,
          entityLabel: input.initialLink.entityLabel,
          createdBy: input.initialLink.operatorName,
          createdAt: now
        }]
      : [],
    ownerId: input.ownerId,
    teamId: input.teamId,
    createdAt: now,
    updatedAt: now
  };
  hub.items.unshift(item);
  await writeHub(input.teamId, hub);
  return item;
}

export async function addCloudFileBusinessLink(input: {
  teamId: string;
  fileId: string;
  entityType: FileBusinessEntityType;
  entityId: string;
  entityLabel: string;
  operatorName: string;
}) {
  const hub = await readHub(input.teamId);
  const item = hub.items.find((i) => i.id === input.fileId);
  if (!item) return null;
  const link: FileBusinessLink = {
    id: `fl_${randomUUID().slice(0, 10)}`,
    entityType: input.entityType,
    entityId: input.entityId.trim(),
    entityLabel: input.entityLabel.trim(),
    createdBy: input.operatorName,
    createdAt: new Date().toISOString()
  };
  item.links.push(link);
  item.updatedAt = link.createdAt;
  await writeHub(input.teamId, hub);
  return item;
}

export async function removeCloudFileBusinessLink(teamId: string, fileId: string, linkId: string) {
  const hub = await readHub(teamId);
  const item = hub.items.find((i) => i.id === fileId);
  if (!item) return null;
  item.links = item.links.filter((l) => l.id !== linkId);
  item.updatedAt = new Date().toISOString();
  await writeHub(teamId, hub);
  return item;
}

export async function deleteUnifiedCloudFile(teamId: string, fileId: string) {
  const hub = await readHub(teamId);
  const before = hub.items.length;
  hub.items = hub.items.filter((i) => i.id !== fileId);
  if (hub.items.length === before) return false;
  await writeHub(teamId, hub);
  return true;
}
