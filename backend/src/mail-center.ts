// 门面文件：对外导入路径零改动，实现见同名目录。拆分规则见 docs/BACKEND-RESTRUCTURE-PLAN.md
// 本文件只做 re-export，任何函数/常量/类定义都不应出现在这里。
export type { ContactIndexEntry, JourneySourceInput, MailAccountOverview, MailAssistAction,
  MailAssistInput, MailCenterSyncOptions, MailDirection, MailFolderKind, MailJourney,
  MailJourneyEvent, MailJourneyStats, MailListQuery, MailMessage, MailPersonalizeInput,
  MailPersonalizeResearch, MailProbeInput, MailProbeTarget } from "./mail-center/types.js";
export { FOLDER_LABELS, MAIL_FOLDER_KINDS, MAIL_PREVIEW_LIMIT, MAIL_SNIPPET_LIMIT,
  MAIL_SOURCE_LIMIT, SYNC_FOLDER_KINDS, clampCursorLastUid, ensureMailCenterSchema } from "./mail-center/schema.js";
export { classifyFolder, deriveImapHost, mailProbeErrorMessage, mailProbeTarget } from "./mail-center/imap.js";
export { MAIL_QUOTE_PREVIEW_MARK, decodeHtmlEntities, isOwnMailboxAddress,
  journeyCounterpartAddress, journeyCounterpartName, mailAddressesIn, mailBodyPreview, mailSnippet,
  parsedBodyText, threadSubjectKey, threadSubjectPrefix } from "./mail-center/text.js";
export { buildContactIndex, journeyStats, mailAccountOverview, mergeJourneyEvents,
  resolveMailEntity } from "./mail-center/journey.js";
export { createMysqlMailCenterRepository, getMailCenterRepository, setMailCenterRepository } from "./mail-center/repository.js";
export { MailCenterSyncService, getMailCenterSyncService, setMailCenterSyncService } from "./mail-center/service.js";
export { MAIL_ASSIST_ACTIONS, MAIL_ASSIST_SOURCE_LIMIT, buildMailAssistPrompt,
  buildMailPersonalizePrompt, isMailAssistAction } from "./mail-center/assist.js";
