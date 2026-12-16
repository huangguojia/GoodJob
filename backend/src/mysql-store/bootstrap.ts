// 首次部署管理员、schema 统计、迁移入口
import { repairKnowledgeAssetTeamOwnership, repairProspectCandidateAttemptsBloat, repairProspectRunExecutionSnapshotIntegrity } from "./loaders/trade.js";
import { ensureSchema } from "./schema/ensure.js";
import { rows } from "./schema/helpers.js";
import { GOODJOB_MYSQL_SCHEMA_VERSION } from "./store-factory.js";
import mysql from "mysql2/promise";
import { hashPassword, verifyPassword } from "../auth.js";
import { LEAKED_DEFAULT_PASSWORDS, resolveInitialAdmin, stripPasswordFromFile } from "../initial-admin.js";
import { assertDatabaseProfile } from "../database-profile.js";
import { assertBinlogDisabled } from "../mysql-binlog-guard.js";
import {
  ensureOrganizationIdentityTeamCache,
  ensureOrganizationIdentitySchema,
  loadOrganizationIdentityState,
  resolveOrganizationStrongIdentityMysql
} from "../organization-strong-identity-mysql.js";
import {
  ensureOrganizationIdentityConflictReviewSchema,
  ensureOrganizationIdentityConflictReviewTeamCache,
  loadOrganizationIdentityConflictReviewState,
  reviewOrganizationIdentityConflictMysql
} from "../organization-identity-conflict-review-mysql.js";
import {
  ensureOrganizationRelationSchema,
  ensureOrganizationRelationTeamCache,
  loadOrganizationRelationState,
  recordOrganizationAliasMysql,
  recordOrganizationRelationMysql
} from "../organization-relations-mysql.js";
import {
  ensureProspectCoverageSchema,
  ensureProspectCoverageTeamCache,
  convertProspectToCustomerMysql,
  convertProspectToLeadMysql,
  loadProspectCoverageState,
  recordProspectCoverageMysql,
  setTenantProspectDispositionMysql
} from "../prospect-coverage-memory-mysql.js";
import {
  applyProspectQualificationCommandMysql,
  ensureProspectQualificationSchema,
  ensureProspectQualificationTeamCache,
  loadProspectQualificationState
} from "../prospect-qualification-mysql.js";
import { ensureIntegrationSchema } from "../integrations/integration-mysql-schema.js";
import { ensureExchangeSchema, MysqlExchangeRepository, setExchangeRepository } from "../exchange/exchange-repository.js";
import { ensureDouyinSchema } from "../douyin/douyin-repository.js";
import { ensureKbTrainingSchema, MysqlKbTrainingRepository, setKbTrainingRepository } from "../kb-training/kb-training-repository.js";
import { ensureOutreachJourneySchema, MysqlBackgroundResearchRepository, setBackgroundResearchRepository } from "../outreach-journey.js";
import { ensureAppSettingsSchema, setAppSettingsPool } from "../app-settings.js";
import { ensureAiEngineSchema, MysqlAiEngineJobRepository, setAiEngineJobRepository } from "../ai-engine-jobs.js";
import { ensureLeadSyncSchema } from "../lead-sync.js";
import { ensureLeadTouchSchema } from "../lead-touch.js";
import { ensureLeadReplySchema } from "../lead-reply.js";
import { createMysqlSenderMailboxRepository, ensureSenderMailboxSchema, setSenderMailboxRepository } from "../sender-mailbox.js";
import { createMysqlSupplierRepository, ensureSupplierSchema, setSupplierRepository } from "../supplier-repository.js";
import { ensurePoolRecordSchema } from "../customer-pool/repository.js";
import { createMysqlPackagingPlanRepository, ensurePackagingPlanSchema, setPackagingPlanRepository } from "../packaging-plan-repository.js";
import { MailCenterSyncService, createMysqlMailCenterRepository, ensureMailCenterSchema, setMailCenterRepository, setMailCenterSyncService } from "../mail-center.js";
import { MysqlFileRepository, ensureFileStorageSchema, setFileRepository } from "../file-storage.js";
import { createMysqlResourceHubRepository, ensureResourceHubSchema, setResourceHubRepository } from "../resource-hub.js";
import {
  createMysqlKnowledgeGovernanceRepository,
  ensureKnowledgeGovernanceSchema,
  setKnowledgeGovernanceRepository
} from "../knowledge-governance.js";
import { ensureIamFoundationSchema } from "../iam/iam-foundation.js";
import { createMysqlApprovalService, ensureApprovalIndexes, ensureApprovalSchema } from "../iam/approval-service.js";
import { ensureIamBusinessTenantProjection } from "../iam/iam-business-tenant-migration.js";

const INITIAL_ADMIN_USER_ID = "u_initial_admin";
const FALLBACK_ADMIN_USER_ID = "u_superadmin";

/** 库里的口令是否仍是历史公开值（源码/构建产物/公开仓库里出现过）。 */
async function leakedDefaultOf(passwordHash: string): Promise<string> {
  for (const candidate of LEAKED_DEFAULT_PASSWORDS) {
    const check = await verifyPassword(passwordHash, candidate);
    if (check.valid) return candidate;
  }
  return "";
}

/**
 * 首次部署的管理员：凭据只来自服务器文件，代码里不再有任何默认口令。
 *
 * 规则（按顺序）：
 * 1. 文件不存在 → 生成随机口令写文件（0600），账号不存在就建、存在就沿用；
 * 2. 账号存在且口令仍是历史公开值 → 重置成文件里的口令，并 +1 auth_version 踢掉旧令牌；
 * 3. 账号存在且已有自定义口令 → 绝不覆盖，只把文件里的 password 摘掉，避免文件骗人；
 * 4. 历史兜底账号 u_superadmin 若还在用公开口令 → 直接停用（它就是「兜底账号不要了」指的那个）。
 */
export async function ensureInitialAdmin(pool: mysql.Pool) {
  const resolved = resolveInitialAdmin({ create: true });
  const credential = resolved.credential;
  const result = {
    path: resolved.path,
    created: false,
    rotated: false,
    disabledFallback: false,
    note: resolved.note ?? ""
  };
  if (!credential) return result;

  const [rows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT id, email, password_hash, status FROM users WHERE LOWER(email) = ? LIMIT 1",
    [credential.email]
  );
  const existing = (rows as Array<{ id: string; email: string; password_hash: string; status: string }>)[0];

  if (!existing) {
    // id 可能被历史数据占用（邮箱改过），撞主键会让启动直接失败，这里换一个后缀
    const [byIdRows] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT id FROM users WHERE id = ? LIMIT 1",
      [INITIAL_ADMIN_USER_ID]
    );
    const id = (byIdRows as Array<{ id: string }>)[0]
      ? `${INITIAL_ADMIN_USER_ID}_${Date.now().toString(36)}`
      : INITIAL_ADMIN_USER_ID;
    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role, team_id, avatar, status, auth_version)
       VALUES (?, ?, ?, ?, 'admin', ?, 'SA', 'active', 1)`,
      [id, credential.name, credential.email, await hashPassword(credential.password), credential.teamId]
    );
    result.created = true;
    console.log(`[initial-admin] 已创建管理员 ${credential.email}，口令见 ${resolved.path}`);
    // IAM 种子在本函数之前已跑过：新账号此时没有公司成员身份，所有接口都会报「公司已暂停或成员身份已失效」。立即补一次。
    await ensureIamFoundationSchema(pool);
  } else if (credential.password) {
    const check = await verifyPassword(existing.password_hash, credential.password);
    if (!check.valid) {
      const leaked = await leakedDefaultOf(existing.password_hash);
      if (leaked) {
        await pool.query(
          "UPDATE users SET password_hash = ?, status = 'active', auth_version = auth_version + 1 WHERE id = ?",
          [await hashPassword(credential.password), existing.id]
        );
        result.rotated = true;
        await ensureIamFoundationSchema(pool);
        console.log(`[initial-admin] ${credential.email} 仍在使用历史公开口令，已重置，新口令见 ${resolved.path}`);
      } else {
        // 已有自定义口令：不覆盖，否则会把正在用的人锁在外面
        stripPasswordFromFile(
          resolved.path,
          credential.email,
          "该账号已有自定义口令，本次未改写。确认口令无误后可删除本文件。"
        );
        result.note = "账号已有自定义口令，未覆盖；本机一键登录已关闭";
      }
    }
  }

  const [fallbackRows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT id, email, password_hash, status FROM users WHERE id = ? LIMIT 1",
    [FALLBACK_ADMIN_USER_ID]
  );
  const fallback = (fallbackRows as Array<{ id: string; email: string; password_hash: string; status: string }>)[0];
  if (fallback
    && fallback.status === "active"
    && fallback.email.toLowerCase() !== credential.email
    && await leakedDefaultOf(fallback.password_hash)) {
    await pool.query(
      "UPDATE users SET status = 'disabled', auth_version = auth_version + 1 WHERE id = ?",
      [fallback.id]
    );
    result.disabledFallback = true;
    console.log(`[initial-admin] 已停用内置兜底账号 ${fallback.email}（口令为历史公开值）`);
  }

  return result;
}

const MIGRATION_PROTECTED_TABLES = ["users", "customers", "leads", "deals"] as const;

async function mysqlSchemaStats(pool: mysql.Pool) {
  const [tableRows] = await pool.query(
    "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE()"
  );
  const [columnRows] = await pool.query(
    "SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_schema = DATABASE()"
  );
  return {
    tables: Number((tableRows as Array<{ count: number }>)[0]?.count || 0),
    columns: Number((columnRows as Array<{ count: number }>)[0]?.count || 0)
  };
}

async function protectedMigrationRowCounts(pool: mysql.Pool) {
  const counts: Record<string, number> = {};
  for (const table of MIGRATION_PROTECTED_TABLES) {
    const [existsRows] = await pool.query(
      "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
      [table]
    );
    if (Number((existsRows as Array<{ count: number }>)[0]?.count || 0) === 0) continue;
    const [countRows] = await pool.query(`SELECT COUNT(*) AS count FROM \`${table}\``);
    counts[table] = Number((countRows as Array<{ count: number }>)[0]?.count || 0);
  }
  return counts;
}

export async function migrateMysqlSchema(input: {
  databaseUrl?: string;
  releaseId?: string;
} = {}) {
  const databaseUrl = input.databaseUrl || process.env.DATABASE_URL || process.env.MYSQL_URL;
  if (!databaseUrl) throw new Error("增量迁移需要 DATABASE_URL 或 MYSQL_URL");
  assertDatabaseProfile(process.env, databaseUrl);
  const releaseId = String(input.releaseId || process.env.GOODJOB_RELEASE_ID || "manual").slice(0, 100);
  const pool = mysql.createPool({ uri: databaseUrl, connectionLimit: 4, namedPlaceholders: true });
  // 安装/升级时最先运行的是迁移：binlog 未关闭时在这里就停下，避免后端随后起不来
  try {
    await assertBinlogDisabled(pool);
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
  const lockConnection = await pool.getConnection();
  let lockAcquired = false;
  try {
    const [lockRows] = await lockConnection.query(
      "SELECT GET_LOCK('goodjob_mysql_schema_migration', 60) AS acquired"
    );
    lockAcquired = Number((lockRows as Array<{ acquired: number | null }>)[0]?.acquired || 0) === 1;
    if (!lockAcquired) throw new Error("无法取得数据库迁移锁，请确认没有其他升级正在执行");

    await pool.query(`CREATE TABLE IF NOT EXISTS goodjob_schema_migrations (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      schema_version VARCHAR(100) NOT NULL,
      release_id VARCHAR(100) NOT NULL,
      tables_before INT NOT NULL,
      tables_after INT NOT NULL,
      columns_before INT NOT NULL,
      columns_after INT NOT NULL,
      applied_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_goodjob_schema_release(schema_version, release_id)
    ) ENGINE=InnoDB`);

    const before = await mysqlSchemaStats(pool);
    const protectedBefore = await protectedMigrationRowCounts(pool);
    await ensureSchema(pool);
    await ensureIamFoundationSchema(pool);
    await ensureApprovalSchema(pool);
    await ensureApprovalIndexes(pool);
    await ensureIamBusinessTenantProjection(pool);
    await ensureOrganizationIdentitySchema(pool);
    await ensureOrganizationIdentityConflictReviewSchema(pool);
    await ensureOrganizationRelationSchema(pool);
    await ensureProspectCoverageSchema(pool);
    await ensureProspectQualificationSchema(pool);
    await ensureIntegrationSchema(pool);
    await ensureExchangeSchema(pool);
    await ensureDouyinSchema(pool);
    await ensureKbTrainingSchema(pool);
    await ensureOutreachJourneySchema(pool);
    await ensureSenderMailboxSchema(pool);
    await ensureSupplierSchema(pool);
    await ensurePoolRecordSchema(pool);
  await ensurePackagingPlanSchema(pool);
    await ensureMailCenterSchema(pool);
    await ensureFileStorageSchema(pool);
    await ensureResourceHubSchema(pool);
    await ensureKnowledgeGovernanceSchema(pool);
    await ensureAppSettingsSchema(pool);
    await ensureAiEngineSchema(pool);
    await ensureLeadSyncSchema(pool);
    await ensureLeadTouchSchema(pool);
    await ensureLeadReplySchema(pool);
    const prospectRunSnapshotRepair =
      await repairProspectRunExecutionSnapshotIntegrity(pool);
    const attemptsBloatRepair =
      await repairProspectCandidateAttemptsBloat(pool);
    const knowledgeAssetTeamRepair =
      await repairKnowledgeAssetTeamOwnership(pool);
    const after = await mysqlSchemaStats(pool);
    const protectedAfter = await protectedMigrationRowCounts(pool);
    for (const [table, count] of Object.entries(protectedBefore)) {
      if (protectedAfter[table] !== count) {
        throw new Error(`迁移前后核心业务表 ${table} 行数不一致，已停止启动新版本`);
      }
    }
    const initialAdmin = await ensureInitialAdmin(pool);
    await pool.query(
      `INSERT INTO goodjob_schema_migrations
        (schema_version, release_id, tables_before, tables_after, columns_before, columns_after, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE
         tables_before=VALUES(tables_before),
         tables_after=VALUES(tables_after),
         columns_before=VALUES(columns_before),
         columns_after=VALUES(columns_after),
         applied_at=VALUES(applied_at)`,
      [GOODJOB_MYSQL_SCHEMA_VERSION, releaseId, before.tables, after.tables, before.columns, after.columns]
    );
    return {
      ok: true,
      schemaVersion: GOODJOB_MYSQL_SCHEMA_VERSION,
      releaseId,
      tablesBefore: before.tables,
      tablesAfter: after.tables,
      columnsBefore: before.columns,
      columnsAfter: after.columns,
      addedTables: Math.max(0, after.tables - before.tables),
      addedColumns: Math.max(0, after.columns - before.columns),
      repairedProspectRunSnapshotHashes: prospectRunSnapshotRepair.runs,
      repairedProspectRunQueueBindings: prospectRunSnapshotRepair.bindings,
      repairedProspectRunQueueJobs: prospectRunSnapshotRepair.jobs,
      trimmedProspectCandidateAttempts: attemptsBloatRepair,
      repairedKnowledgeAssetTeams: knowledgeAssetTeamRepair.assets,
      knowledgeAssetOrphans: knowledgeAssetTeamRepair.orphans,
      knowledgeAssetOrphanIds: knowledgeAssetTeamRepair.orphanIds,
      initialAdmin,
      protectedRowsVerified: Object.keys(protectedBefore).length
    };
  } finally {
    if (lockAcquired) {
      try {
        await lockConnection.query("SELECT RELEASE_LOCK('goodjob_mysql_schema_migration')");
      } catch {
        // Releasing the connection also releases the advisory lock.
      }
    }
    lockConnection.release();
    await pool.end();
  }
}
