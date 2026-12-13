// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { OrganizationIdentityState, OrganizationIdentityTeamCacheStatus } from "./organization-strong-identity-mysql/schema/sql.js";
export { ensureOrganizationIdentitySchema } from "./organization-strong-identity-mysql/schema/guard.js";
export { loadOrganizationIdentityState } from "./organization-strong-identity-mysql/state.js";
export { ensureOrganizationIdentityTeamCache, resolveOrganizationStrongIdentityMysql } from "./organization-strong-identity-mysql/resolve.js";
