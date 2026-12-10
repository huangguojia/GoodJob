/**
 * 邮件中心入口。
 *
 * 实现按职责拆到同目录各文件；这里只做 re-export，导出面与拆分前逐个相同，
 * 因此全仓 `from "./modules/mail-center"` 的引用路径无需任何改动。
 */

export {
  MAIL_SECTION_ITEMS,
  renderMailSectionNav,
  loadMailCenter
} from "./page";

export {
  mcComposeDraftSaveNow
} from "./compose";
