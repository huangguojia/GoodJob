// 邮件中心：账号、文件夹、收件箱
import type { Express } from "express";
import { outboundEngagementFor } from "./helpers.js";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { getSenderMailboxRepository, senderMailboxOverrides, toSenderMailboxView } from "../../sender-mailbox.js";
import { buildContactIndex, buildMailAssistPrompt, buildMailPersonalizePrompt, FOLDER_LABELS, getMailCenterRepository, getMailCenterSyncService, isMailAssistAction, journeyCounterpartAddress, journeyCounterpartName, journeyStats, mailAccountOverview, mailAddressesIn, type MailPersonalizeResearch, mergeJourneyEvents, SYNC_FOLDER_KINDS, threadSubjectPrefix } from "../../mail-center.js";
import { getStore } from "../../store.js";
import {
  accountUser,
  activeInboundMailWatcher,
  activeMailCenterSync,
  asyncRoute,
  buildBackgroundResearch,
  companyProfileForTeam,
  developmentEmailEnglishContext,
  developmentEmailEntity,
  developmentEmailReadiness,
  developmentEmailResearchInput,
  dispatchOutboundEmail,
  emailDomainAuthentication,
  engineRequestWaitMs,
  getAiConfig,
  latestBackgroundResearch,
  outboundEmailError,
  persistBackgroundResearchRecord,
  recordOutboundEmailLog,
  requestCorrelationId,
  runEngineCliJob,
  sendOutboundEmail,
  sendOutboundEmailFailure,
  sendProspectQualificationError
} from "../../server-core.js";

export function registerInboxRoutes(app: Express) {
  app.get("/api/mail-center/accounts", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      const mailboxRepository = getSenderMailboxRepository();
      if (!repository || !mailboxRepository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailboxes = await mailboxRepository.list(user.id, user.teamId);
      // 首次进入：把账号级「默认发件邮箱」自动登记成一个收件账号，避免打开邮件中心是一片空白。
      // 只做一次（有账号就不再导入），凭据复用 users 表里已解密的 SMTP/IMAP 配置。
      if (!mailboxes.length && user.smtpHost && user.smtpUser && user.smtpPassword) {
        try {
          const created = await mailboxRepository.create(user.id, user.teamId, {
            label: "主发件邮箱",
            email: user.outboundEmail || user.smtpUser,
            fromName: user.emailSenderName || "",
            smtpHost: user.smtpHost,
            smtpPort: user.smtpPort || 465,
            smtpSecure: user.smtpSecure ?? true,
            smtpUser: user.smtpUser,
            smtpPassword: user.smtpPassword,
            imapHost: user.imapHost || "",
            imapPort: user.imapPort || 993,
            imapUser: user.imapUser || "",
            imapPassword: user.imapPassword || "",
            enabled: true
          });
          mailboxes.push(created);
        } catch {
          /* 导入失败不阻断账号列表（用户仍可手工绑定） */
        }
      }
      const stats = await repository.accountStats(user.id, user.teamId, mailboxes.map((item) => item.id));
      res.json({
        accounts: mailboxes.map((mailbox) => mailAccountOverview(mailbox, stats.get(mailbox.id))),
        limits: { maxAccounts: 10, minIntervalMinutes: 5, maxIntervalMinutes: 1440 }
      });
    }));

  app.patch("/api/mail-center/accounts/:id/sync", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      const mailboxRepository = getSenderMailboxRepository();
      if (!repository || !mailboxRepository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailbox = await mailboxRepository.get(user.id, user.teamId, req.params.id);
      if (!mailbox) { res.status(404).json({ message: "邮箱不存在或无权访问" }); return; }
      const body = z.object({
        syncEnabled: z.coerce.boolean().optional(),
        syncIntervalMinutes: z.coerce.number().int().min(5).max(1440).optional()
      }).parse(req.body || {});
      const syncEnabled = body.syncEnabled ?? mailbox.syncEnabled ?? true;
      const syncIntervalMinutes = body.syncIntervalMinutes ?? mailbox.syncIntervalMinutes ?? 60;
      await repository.setSyncSettings(mailbox.id, syncEnabled, syncIntervalMinutes);
      res.json({ ok: true, syncEnabled, syncIntervalMinutes });
    }));

  app.post("/api/mail-center/accounts/:id/sync", requireAuth, asyncRoute(async (req, res) => {
      const mailboxRepository = getSenderMailboxRepository();
      if (!mailboxRepository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailbox = await mailboxRepository.get(user.id, user.teamId, req.params.id);
      if (!mailbox) { res.status(404).json({ message: "邮箱不存在或无权访问" }); return; }
      const service = activeMailCenterSync || getMailCenterSyncService();
      if (!service) { res.status(503).json({ message: "同步服务未启动" }); return; }
      try {
        const summary = await service.syncAccountById(mailbox.id);
        res.json({ ok: true, summary });
      } catch (error) {
        res.status(400).json({ message: error instanceof Error ? error.message : String(error) });
      }
    }));

  app.post("/api/mail-center/accounts/:id/check", requireAuth, asyncRoute(async (req, res) => {
      const mailboxRepository = getSenderMailboxRepository();
      if (!mailboxRepository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailbox = await mailboxRepository.get(user.id, user.teamId, req.params.id);
      if (!mailbox) { res.status(404).json({ message: "邮箱不存在或无权访问" }); return; }
      const service = activeMailCenterSync || getMailCenterSyncService();
      if (!service) { res.status(503).json({ message: "同步服务未启动" }); return; }
      try {
        const result = await service.checkAccount(mailbox.id);
        res.json(result);
      } catch (error) {
        res.status(400).json({ message: error instanceof Error ? error.message : String(error) });
      }
    }));

  app.post("/api/mail-center/test-connection", requireAuth, asyncRoute(async (req, res) => {
      const mailboxRepository = getSenderMailboxRepository();
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const body = z.object({
        mailboxId: z.string().trim().max(80).optional().default(""),
        email: z.string().trim().min(3).max(255),
        password: z.string().max(400).optional().default(""),
        smtpHost: z.string().trim().max(200).optional().default(""),
        smtpPort: z.coerce.number().int().min(1).max(65535).optional(),
        imapHost: z.string().trim().max(200).optional().default(""),
        imapPort: z.coerce.number().int().min(1).max(65535).optional()
      }).parse(req.body || {});
      const service = activeMailCenterSync || getMailCenterSyncService();
      if (!service) { res.status(503).json({ message: "同步服务未启动" }); return; }
      // 编辑态允许授权码留空：先确认这个邮箱真在当前用户名下，才允许用库里那份去连通
      let mailboxId = "";
      if (body.mailboxId) {
        const mailbox = mailboxRepository ? await mailboxRepository.get(user.id, user.teamId, body.mailboxId) : null;
        if (!mailbox) { res.status(404).json({ message: "邮箱不存在或无权访问" }); return; }
        mailboxId = mailbox.id;
      }
      try {
        const result = await service.probeAccount({ ...body, mailboxId, teamId: user.teamId });
        res.json(result);
      } catch (error) {
        res.status(400).json({ message: error instanceof Error ? error.message : String(error) });
      }
    }));

  app.get("/api/mail-center/folders", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const map = await repository.folderStats(user.id, user.teamId, String(req.query.mailboxId || ""));
      res.json({
        folders: SYNC_FOLDER_KINDS.map((kind) => ({
          kind,
          label: FOLDER_LABELS[kind],
          total: map.get(kind)?.total || 0,
          unread: map.get(kind)?.unread || 0
        }))
      });
    }));

  app.get("/api/mail-center/messages", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const result = await repository.listMessages(user.id, user.teamId, {
        mailboxId: String(req.query.mailboxId || ""),
        entityType: String(req.query.entityType || ""),
        entityId: String(req.query.entityId || ""),
        direction: String(req.query.direction || ""),
        folder: String(req.query.folder || ""),
        q: String(req.query.q || ""),
        limit: Number(req.query.limit || 30),
        offset: Number(req.query.offset || 0),
        focusId: String(req.query.focusId || "")
      });
      // 列表里也带上打开 / 回复口径：一眼能看出哪封被读了（收件箱里自己发的信同样适用）
      const store = getStore();
      res.json({
        ...result,
        messages: (result.messages || []).map((message) => ({
          ...message,
          engagement: outboundEngagementFor(store, user.teamId, String((message as { messageId?: string }).messageId || ""))
        }))
      });
    }));

  app.get("/api/mail-center/messages/:id", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const message = await repository.getMessage(user.id, user.teamId, req.params.id);
      if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }
      res.json({ message: { ...message, engagement: outboundEngagementFor(getStore(), user.teamId, message.messageId) } });
    }));

  app.post("/api/mail-center/messages/:id/read", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const message = await repository.getMessage(user.id, user.teamId, req.params.id);
      if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }
      await repository.markRead(user.id, user.teamId, message.id);
      res.json({ ok: true });
    }));

  app.post("/api/mail-center/messages/:id/unread", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const message = await repository.getMessage(user.id, user.teamId, req.params.id);
      if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }
      await repository.markUnread(user.id, user.teamId, message.id);
      res.json({ ok: true });
    }));
}
