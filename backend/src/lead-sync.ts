/**
 * 线索同步（Skill + Agent）。
 *
 * 用户在「线索」页配置一个 Skill 同步名称与执行 Agent（本机 Runner 上的 CLI），
 * 点击同步后由 CRM 把任务派给本机 Runner，CLI 用该 Skill 取数并回一份 JSON，
 * CRM 负责去重入库 —— 线索写入仍然只走 createLeadFromSource() 这一条口。
 *
 * 设计边界：
 * - 配置按团队保存（lead_sync_settings），不按人；派单仍记在操作人名下。
 * - 结果解析只认 { leads: [...] }，字段缺失不编造；company 为空的行直接跳过。
 * - 幂等靠 externalId（缺省用 company|email|country 的哈希），重复同步不会翻倍。
 */
import { createHash } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { createLeadFromSource } from "./server-core/domain-shared.js";
import type { SessionUser } from "./types.js";

export interface LeadSyncSettings {
  teamId: string;
  skillName: string;
  adapter: string;
  sourceLabel: string;
  limitCount: number;
  runnerId: string;
  updatedBy: string;
  updatedAt: string;
}

export const LEAD_SYNC_DEFAULT_SETTINGS: Omit<LeadSyncSettings, "teamId" | "updatedBy" | "updatedAt"> = {
  skillName: "",
  adapter: "",
  sourceLabel: "Skill 同步",
  limitCount: 50,
  runnerId: ""
};

export async function ensureLeadSyncSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_sync_settings (
      team_id VARCHAR(64) NOT NULL PRIMARY KEY,
      skill_name VARCHAR(120) NOT NULL DEFAULT '',
      adapter VARCHAR(20) NOT NULL DEFAULT '',
      source_label VARCHAR(80) NOT NULL DEFAULT 'Skill 同步',
      limit_count INT NOT NULL DEFAULT 50,
      runner_id VARCHAR(80) NOT NULL DEFAULT '',
      updated_by VARCHAR(64) NOT NULL DEFAULT '',
      updated_at DATETIME(3) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

interface LeadSyncSettingsRow extends RowDataPacket {
  team_id: string;
  skill_name: string;
  adapter: string;
  source_label: string;
  limit_count: number;
  runner_id: string;
  updated_by: string;
  updated_at: Date | string;
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return "";
  return value instanceof Date ? value.toISOString() : String(value);
}

export class MysqlLeadSyncRepository {
  constructor(private readonly pool: Pool) {}

  async get(teamId: string): Promise<LeadSyncSettings | null> {
    const [rows] = await this.pool.query<LeadSyncSettingsRow[]>(
      "SELECT * FROM lead_sync_settings WHERE team_id = ? LIMIT 1", [teamId]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      teamId: row.team_id,
      skillName: row.skill_name,
      adapter: row.adapter,
      sourceLabel: row.source_label,
      limitCount: Number(row.limit_count) || LEAD_SYNC_DEFAULT_SETTINGS.limitCount,
      runnerId: row.runner_id,
      updatedBy: row.updated_by,
      updatedAt: toIso(row.updated_at)
    };
  }

  async save(settings: LeadSyncSettings): Promise<void> {
    await this.pool.query(
      `INSERT INTO lead_sync_settings (team_id, skill_name, adapter, source_label, limit_count, runner_id, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
       ON DUPLICATE KEY UPDATE skill_name = VALUES(skill_name), adapter = VALUES(adapter), source_label = VALUES(source_label),
         limit_count = VALUES(limit_count), runner_id = VALUES(runner_id), updated_by = VALUES(updated_by), updated_at = UTC_TIMESTAMP(3)`,
      [settings.teamId, settings.skillName, settings.adapter, settings.sourceLabel, settings.limitCount, settings.runnerId, settings.updatedBy]
    );
  }
}

let leadSyncRepository: MysqlLeadSyncRepository | null = null;

export function setLeadSyncRepository(value: MysqlLeadSyncRepository | null) {
  leadSyncRepository = value;
}

export function getLeadSyncRepository(): MysqlLeadSyncRepository | null {
  return leadSyncRepository;
}

/** 提示词：让 CLI 走指定 Skill 取数，只回结构化 JSON，写库留给 CRM。 */
export function buildLeadSyncPrompt(input: { skillName: string; sourceLabel: string; limit: number; crmBaseUrl: string }) {
  return [
    `你是 GoodJob CRM 的线索同步执行器。请调用你环境里已安装的 skill「${input.skillName}」把最新线索取回来。`,
    `你已经获得执行命令的权限，请直接运行该 skill 的命令行（例如 node bin/<入口>.mjs ...），不要只说「我准备执行」。`,
    `执行要求：`,
    `1. 只做只读取数：用 skill 的预览/列表命令（如 list、或 sync --dry-run）拿到数据。`,
    `   严禁执行任何写库动作 —— 不要带 --update，不要 POST 到 CRM（${input.crmBaseUrl}），也不要写本地台账。写库统一由 CRM 本体完成。`,
    `2. 只用公开或已授权的数据源，不得编造公司、联系人或联系方式；拿不到就如实留空。`,
    `3. 最多返回 ${input.limit} 条线索，优先带邮箱或 WhatsApp 号码的决策人/采购联系人。`,
    `4. 来源统一标记为「${input.sourceLabel}」；每条尽量给出 sourceUrl 与平台外部编号 externalId。`,
    `5. 字段映射：公司名称→company，联系人→contact，线索国家→country，邮箱→email，whatsapp/电话→whatsapp 与 phone，物料/询盘原文→remark。`,
    `6. 完成后只输出一个 JSON 对象，不要输出任何解释文字（可以放在 \`\`\`json 代码块里）：`,
    `{"leads":[{"company":"","contact":"","country":"","email":"","phone":"","whatsapp":"","sourceUrl":"","externalId":"","remark":""}],"notes":""}`,
    `如果本次没有取到新线索，输出 {"leads":[],"notes":"原因"}`,
    `字段缺失就留空字符串，绝不能用推测值填充。`
  ].join("\n");
}

export interface LeadSyncLeadInput {
  company: string;
  contact: string;
  country: string;
  email: string;
  phone: string;
  wechat: string;
  sourceUrl: string;
  externalId: string;
  remark: string;
}

function pickString(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function leadStableId(lead: LeadSyncLeadInput) {
  const seed = [lead.company, lead.email, lead.country].map((item) => item.trim().toLowerCase()).join("|");
  return `skill_${createHash("sha1").update(seed).digest("hex").slice(0, 20)}`;
}

/** 从 CLI 返回的 JSON 里取出线索数组；只认 leads / data.leads，别猜别的结构。 */
export function normalizeLeadSyncLeads(parsed: unknown): LeadSyncLeadInput[] {
  const root = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  const raw = Array.isArray(root.leads)
    ? root.leads
    : Array.isArray((root.data as Record<string, unknown> | undefined)?.leads)
      ? ((root.data as Record<string, unknown>).leads as unknown[])
      : [];
  const rows: LeadSyncLeadInput[] = [];
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    const lead: LeadSyncLeadInput = {
      company: pickString(value.company ?? value.name, 160),
      contact: pickString(value.contact, 120),
      country: pickString(value.country, 80),
      email: pickString(value.email, 160),
      phone: pickString(value.phone ?? value.whatsapp, 80),
      wechat: pickString(value.whatsapp ?? value.wechat, 80),
      sourceUrl: pickString(value.sourceUrl ?? value.url, 500),
      externalId: pickString(value.externalId ?? value.id, 180),
      remark: pickString(value.remark ?? value.note, 2000)
    };
    if (!lead.company) continue;
    if (!lead.externalId) lead.externalId = leadStableId(lead);
    rows.push(lead);
  }
  return rows;
}

export interface LeadSyncIngestResult {
  synced: number;
  duplicates: number;
  skipped: number;
  leadIds: string[];
}

/** 把解析后的线索逐条写进 CRM；写库失败的行只计数，不中断整批。 */
export function ingestLeadSyncLeads(
  user: SessionUser,
  leads: LeadSyncLeadInput[],
  options: { sourceLabel: string; skillName: string }
): LeadSyncIngestResult {
  const result: LeadSyncIngestResult = { synced: 0, duplicates: 0, skipped: 0, leadIds: [] };
  const channel = `skill_sync${options.skillName ? `:${options.skillName}` : ""}`.slice(0, 80);
  for (const lead of leads) {
    try {
      const created = createLeadFromSource(user, {
        company: lead.company,
        contact: lead.contact,
        country: lead.country,
        email: lead.email,
        phone: lead.phone,
        wechat: lead.wechat,
        source: options.sourceLabel || "Skill 同步",
        intent: "中",
        stage: "新线索",
        estimatedAmount: 0,
        nextFollowAt: "",
        remark: lead.remark,
        inquiryContent: "",
        sourceType: "import",
        sourceChannel: channel,
        sourceCampaign: options.skillName,
        externalId: lead.externalId,
        sourceUrl: lead.sourceUrl,
        rawPayload: lead
      });
      if (created.duplicate) result.duplicates += 1;
      else {
        result.synced += 1;
        result.leadIds.push(created.lead.id);
      }
    } catch {
      result.skipped += 1;
    }
  }
  return result;
}
