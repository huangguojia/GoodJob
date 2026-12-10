// 表结构校验与补建（validateSchemaTables / ensureOrganizationIdentitySchema）
import { configurationError, integrityError, queryRows } from "./../crypto.js";
import { FROZEN_TABLE_ENGINE, IDENTITY_SCHEMA, IDENTITY_TABLES, RAW_RECORD_SCHEMA, SCHEMA_LOCK, SCHEMA_SQL, TableSchemaManifest } from "./sql.js";
import mysql from "mysql2/promise";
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
} from "../../organization-strong-identity.js";

type SchemaManifestEntry = readonly [
  tableName: string,
  manifest: TableSchemaManifest
];

function normalizeCheckClause(clause: string) {
  const source = clause
    .replaceAll("\\'", "'")
    .replace(/_utf8mb4(?=')/gi, "");
  let normalized = "";
  let inString = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (character === "'") {
      normalized += character;
      if (inString && source[index + 1] === "'") {
        normalized += source[index + 1];
        index += 1;
      } else {
        inString = !inString;
      }
      continue;
    }
    if (inString) {
      normalized += character;
      continue;
    }
    if (character === "`" || /\s/.test(character)) continue;
    normalized += character.toLowerCase();
  }
  return normalized;
}

async function validateSchemaTables(
  connection: mysql.PoolConnection,
  entries: readonly SchemaManifestEntry[],
  optionalIndexes: ReadonlySet<string> = new Set()
) {
  if (!entries.length) return;
  const tableNames = entries.map(([tableName]) => tableName);
  const placeholders = tableNames.map(() => "?").join(",");
  const tables = await queryRows<{
    tableName: string;
    engineName: string | null;
  }>(
    connection,
    `SELECT table_name AS tableName, engine AS engineName
     FROM information_schema.tables
     WHERE table_schema = DATABASE()
       AND table_name IN (${placeholders})`,
    tableNames
  );
  const actualTables = new Map(
    tables.map((row) => [row.tableName, row.engineName])
  );
  if (actualTables.size !== tableNames.length
    || tableNames.some((tableName) => !actualTables.has(tableName))) {
    integrityError("Organization Identity Schema 表集合不完整");
  }
  for (const tableName of tableNames) {
    if (String(actualTables.get(tableName) || "").toLowerCase()
      !== FROZEN_TABLE_ENGINE.toLowerCase()) {
      integrityError(`Schema ${tableName} 存储引擎不匹配`);
    }
  }

  const columns = await queryRows<{
    tableName: string;
    columnName: string;
    ordinalPosition: number;
    columnType: string;
    isNullable: string;
    columnDefault: unknown;
    columnExtra: string;
  }>(
    connection,
    `SELECT table_name AS tableName, column_name AS columnName,
       ordinal_position AS ordinalPosition, column_type AS columnType,
       is_nullable AS isNullable, column_default AS columnDefault,
       extra AS columnExtra
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name IN (${placeholders})
     ORDER BY table_name, ordinal_position`,
    tableNames
  );
  for (const [tableName, manifest] of entries) {
    const actual = columns.filter((row) => row.tableName === tableName);
    if (actual.length !== manifest.columns.length) {
      integrityError(`Schema ${tableName} 列集合不匹配`);
    }
    manifest.columns.forEach(([columnName, columnType], index) => {
      const row = actual[index];
      if (!row
        || Number(row.ordinalPosition) !== index + 1
        || row.columnName !== columnName
        || row.columnType.toLowerCase() !== columnType
        || row.isNullable !== "NO"
        || row.columnDefault !== null
        || row.columnExtra !== "") {
        integrityError(
          `Schema ${tableName}.${columnName} 列定义不匹配`
        );
      }
    });
  }

  const indexRows = await queryRows<{
    tableName: string;
    indexName: string;
    nonUnique: number;
    seqInIndex: number;
    columnName: string;
    subPart: number | null;
    indexType: string;
  }>(
    connection,
    `SELECT table_name AS tableName, index_name AS indexName,
       non_unique AS nonUnique, seq_in_index AS seqInIndex,
       column_name AS columnName, sub_part AS subPart,
       index_type AS indexType
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name IN (${placeholders})
     ORDER BY table_name, index_name, seq_in_index`,
    tableNames
  );
  for (const [tableName, manifest] of entries) {
    const actualNames = new Set(
      indexRows
        .filter((row) => row.tableName === tableName)
        .map((row) => row.indexName)
    );
    const expectedNames = new Set(
      manifest.indexes.map((index) => index.name)
    );
    if ([...actualNames].some((name) => !expectedNames.has(name))) {
      integrityError(`Schema ${tableName} 含未冻结索引`);
    }
    for (const expected of manifest.indexes) {
      const key = `${tableName}:${expected.name}`;
      const actual = indexRows.filter((row) =>
        row.tableName === tableName && row.indexName === expected.name
      );
      if (!actual.length && optionalIndexes.has(key)) continue;
      if (actual.length !== expected.columns.length
        || actual.some((row, index) =>
          Number(row.nonUnique) !== (expected.unique ? 0 : 1)
          || Number(row.seqInIndex) !== index + 1
          || row.columnName !== expected.columns[index]
          || row.subPart !== null
          || row.indexType !== "BTREE"
        )) {
        integrityError(`Schema ${tableName}.${expected.name} 索引不匹配`);
      }
    }
  }

  const foreignKeyRows = await queryRows<{
    tableName: string;
    constraintName: string;
    ordinalPosition: number;
    columnName: string;
    referencedTableName: string;
    referencedColumnName: string;
    updateRule: string;
    deleteRule: string;
  }>(
    connection,
    `SELECT k.table_name AS tableName,
       k.constraint_name AS constraintName,
       k.ordinal_position AS ordinalPosition,
       k.column_name AS columnName,
       k.referenced_table_name AS referencedTableName,
       k.referenced_column_name AS referencedColumnName,
       rc.update_rule AS updateRule, rc.delete_rule AS deleteRule
     FROM information_schema.key_column_usage k
     JOIN information_schema.referential_constraints rc
       ON rc.constraint_schema = k.constraint_schema
      AND rc.table_name = k.table_name
      AND rc.constraint_name = k.constraint_name
     WHERE k.constraint_schema = DATABASE()
       AND k.table_name IN (${placeholders})
       AND k.referenced_table_name IS NOT NULL
     ORDER BY k.table_name, k.constraint_name, k.ordinal_position`,
    tableNames
  );
  for (const [tableName, manifest] of entries) {
    const expectedForeignKeys = manifest.foreignKeys || [];
    const actualNames = new Set(
      foreignKeyRows
        .filter((row) => row.tableName === tableName)
        .map((row) => row.constraintName)
    );
    if (actualNames.size !== expectedForeignKeys.length
      || expectedForeignKeys.some((key) => !actualNames.has(key.name))) {
      integrityError(`Schema ${tableName} 外键集合不匹配`);
    }
    for (const expected of expectedForeignKeys) {
      const actual = foreignKeyRows.filter((row) =>
        row.tableName === tableName
        && row.constraintName === expected.name
      );
      if (actual.length !== expected.columns.length
        || actual.some((row, index) =>
          Number(row.ordinalPosition) !== index + 1
          || row.columnName !== expected.columns[index]
          || row.referencedTableName !== expected.referencedTable
          || row.referencedColumnName !== expected.referencedColumns[index]
          || row.updateRule !== "RESTRICT"
          || row.deleteRule !== "RESTRICT"
        )) {
        integrityError(`Schema ${tableName}.${expected.name} 外键不匹配`);
      }
    }
  }

  const checkRows = await queryRows<{
    tableName: string;
    constraintName: string;
    checkClause: string;
    enforced: string;
  }>(
    connection,
    `SELECT tc.table_name AS tableName,
       tc.constraint_name AS constraintName,
       cc.check_clause AS checkClause, tc.enforced AS enforced
     FROM information_schema.table_constraints tc
     JOIN information_schema.check_constraints cc
       ON cc.constraint_schema = tc.constraint_schema
      AND cc.constraint_name = tc.constraint_name
     WHERE tc.constraint_schema = DATABASE()
       AND tc.table_name IN (${placeholders})
       AND tc.constraint_type = 'CHECK'
     ORDER BY tc.table_name, tc.constraint_name`,
    tableNames
  );
  for (const [tableName, manifest] of entries) {
    const expectedChecks = manifest.checks || [];
    const actual = checkRows.filter((row) => row.tableName === tableName);
    const actualNames = new Set(actual.map((row) => row.constraintName));
    if (actualNames.size !== expectedChecks.length
      || expectedChecks.some((check) => !actualNames.has(check.name))) {
      integrityError(`Schema ${tableName} CHECK 集合不匹配`);
    }
    for (const expected of expectedChecks) {
      const row = actual.find(
        (item) => item.constraintName === expected.name
      );
      if (!row
        || row.enforced !== "YES"
        || normalizeCheckClause(row.checkClause)
          !== normalizeCheckClause(expected.clause)) {
        integrityError(`Schema ${tableName}.${expected.name} CHECK 不匹配`);
      }
    }
  }
}

async function validateRawRecordSchema(
  connection: mysql.PoolConnection,
  allowMissingOwnerIndex: boolean
) {
  const optional = allowMissingOwnerIndex
    ? new Set([
      "prospect_source_raw_records:uk_ps_raw_record_team_owner_id"
    ])
    : new Set<string>();
  await validateSchemaTables(
    connection,
    [["prospect_source_raw_records", RAW_RECORD_SCHEMA]],
    optional
  );
}

async function ensureRawOwnerIndex(connection: mysql.PoolConnection) {
  const duplicates = await queryRows<{ count: number }>(
    connection,
    `SELECT COUNT(*) AS count FROM (
       SELECT team_id, owner_id, id
       FROM prospect_source_raw_records
       GROUP BY team_id, owner_id, id
       HAVING COUNT(*) > 1
     ) duplicate_rows`
  );
  if (Number(duplicates[0]?.count || 0) > 0) {
    integrityError("Provider Raw Record 存在团队业务员复合键重复");
  }
  const indexRows = await queryRows<{ count: number }>(
    connection,
    `SELECT COUNT(DISTINCT index_name) AS count
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'prospect_source_raw_records'
       AND index_name = 'uk_ps_raw_record_team_owner_id'`
  );
  if (Number(indexRows[0]?.count || 0) === 0) {
    await connection.query(
      `ALTER TABLE prospect_source_raw_records
       ADD UNIQUE KEY uk_ps_raw_record_team_owner_id(team_id, owner_id, id)`
    );
  }
}

function identitySchemaEntries(
  tableNames: readonly (typeof IDENTITY_TABLES)[number][]
): SchemaManifestEntry[] {
  return tableNames.map((tableName) => [
    tableName,
    IDENTITY_SCHEMA[tableName]
  ]);
}

async function validateIdentitySchema(
  connection: mysql.PoolConnection,
  tableNames: readonly (typeof IDENTITY_TABLES)[number][] = IDENTITY_TABLES
) {
  await validateSchemaTables(
    connection,
    identitySchemaEntries(tableNames)
  );
}

export async function ensureOrganizationIdentitySchema(pool: mysql.Pool) {
  const connection = await pool.getConnection();
  let acquired = false;
  let acquisitionOutcomeKnown = false;
  let destroyed = false;
  try {
    const lock = await queryRows<{ acquired: number }>(
      connection,
      "SELECT GET_LOCK(?, 30) AS acquired",
      [SCHEMA_LOCK]
    );
    acquisitionOutcomeKnown = true;
    acquired = Number(lock[0]?.acquired || 0) === 1;
    if (!acquired) {
      configurationError("无法获取 Organization Identity Schema 锁");
    }
    await validateRawRecordSchema(connection, true);
    await ensureRawOwnerIndex(connection);
    await validateRawRecordSchema(connection, false);
    const existing = await queryRows<{ tableName: string }>(
      connection,
      `SELECT table_name AS tableName
       FROM information_schema.tables
       WHERE table_schema = DATABASE()
         AND table_name IN (${IDENTITY_TABLES.map(() => "?").join(",")})`,
      [...IDENTITY_TABLES]
    );
    const existingNames = existing.map(
      (row) => row.tableName
    ) as (typeof IDENTITY_TABLES)[number][];
    if (existing.length > 0 && existing.length < IDENTITY_TABLES.length) {
      for (const row of existing) {
        const count = await queryRows<{ count: number }>(
          connection,
          `SELECT COUNT(*) AS count FROM \`${row.tableName}\``
        );
        if (Number(count[0]?.count || 0) > 0) {
          integrityError("部分 Organization Identity Schema 已含事实");
        }
      }
    }
    if (existingNames.length) {
      await validateIdentitySchema(connection, existingNames);
    }
    for (const sql of SCHEMA_SQL) await connection.query(sql);
    await validateIdentitySchema(connection);
  } finally {
    if (!acquisitionOutcomeKnown) {
      connection.destroy();
      destroyed = true;
    } else if (acquired) {
      let releaseFailed = false;
      try {
        const released = await queryRows<{ released: number | null }>(
          connection,
          "SELECT RELEASE_LOCK(?) AS released",
          [SCHEMA_LOCK]
        );
        releaseFailed = Number(released[0]?.released) !== 1;
      } catch {
        releaseFailed = true;
      }
      if (releaseFailed) {
        connection.destroy();
        destroyed = true;
        throw new OrganizationStrongIdentityError(
          "IDENTITY_DATA_INTEGRITY_VIOLATION",
          "Organization Identity Schema 锁释放结果无法确认"
        );
      }
    }
    if (!destroyed) connection.release();
  }
}
