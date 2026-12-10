// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { MailMessageEngagement } from "./mail/helpers.js";
export { registerMailRoutes } from "./mail/routes.js";
