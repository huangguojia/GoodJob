// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { MysqlStoreProcessRole } from "./mysql-store/connection.js";
export { createSerializedPersistence } from "./mysql-store/connection.js";
export { createSerializedTaskQueue } from "./mysql-store/connection.js";
export { createReloadGuard } from "./mysql-store/connection.js";
export { validationView } from "./mysql-store/connection.js";
export { createMysqlStore } from "./mysql-store/store-factory.js";
export { GOODJOB_MYSQL_SCHEMA_VERSION } from "./mysql-store/store-factory.js";
export { ensureInitialAdmin } from "./mysql-store/bootstrap.js";
export { migrateMysqlSchema } from "./mysql-store/bootstrap.js";
export { PROSPECT_CANDIDATE_ATTEMPTS_KEEP } from "./mysql-store/loaders/trade.js";
export { validateProspectCampaignPersistence } from "./mysql-store/validate/campaign.js";
export { validateProspectRunPersistence } from "./mysql-store/validate/campaign.js";
