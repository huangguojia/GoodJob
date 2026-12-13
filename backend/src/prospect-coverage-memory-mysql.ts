// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { ProspectCoverageState } from "./prospect-coverage-memory-mysql/schema.js";
export { ensureProspectCoverageSchema, ensureProspectCoverageTeamCache } from "./prospect-coverage-memory-mysql/schema.js";
export { loadProspectCoverageState } from "./prospect-coverage-memory-mysql/state.js";
export { recordProspectCoverageMysql, setTenantProspectDispositionMysql } from "./prospect-coverage-memory-mysql/record.js";
export { convertProspectToCustomerMysql, convertProspectToLeadMysql } from "./prospect-coverage-memory-mysql/conversion.js";
