// 个人邮箱绑定与发件箱管理
import type { Express } from "express";
import { assertSenderMailboxPortMatch, senderMailboxBaseSchema } from "./helpers.js";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { getSenderMailboxRepository, senderMailboxOverrides, toSenderMailboxView } from "../../sender-mailbox.js";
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

export function registerProfileRoutes(app: Express) {
  app.patch("/api/profile/email-binding", requireAuth, asyncRoute(async (req, res) => {
      const schema = z.object({
        outboundEmail: z.string().max(180).default(""),
        emailSenderName: z.string().max(80).default(""),
        emailSignature: z.string().max(800).default(""),
        smtpHost: z.string().max(180).default(""),
        smtpPort: z.number().int().min(1).max(65535).default(465),
        smtpSecure: z.boolean().default(true),
        smtpUser: z.string().max(180).default(""),
        smtpPassword: z.string().max(300).optional().default(""),
        clearSmtpPassword: z.boolean().optional().default(false),
        imapHost: z.string().max(180).default(""),
        imapPort: z.number().int().min(1).max(65535).default(993),
        imapSecure: z.boolean().default(true),
        imapUser: z.string().max(180).default(""),
        imapPassword: z.string().max(300).optional().default(""),
        clearImapPassword: z.boolean().optional().default(false),
        dkimDomain: z.string().trim().max(180).optional().default(""),
        dkimSelector: z.string().trim().max(63).optional().default(""),
        dkimPrivateKey: z.string().max(12000).optional(),
        clearDkimPrivateKey: z.boolean().optional().default(false),
        inboundSyncEnabled: z.boolean().optional().default(false)
      });
      const body = schema.parse(req.body);
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) {
        res.status(404).json({ message: "账号不存在" });
        return;
      }
      user.outboundEmail = body.outboundEmail;
      user.emailSenderName = body.emailSenderName;
      user.emailSignature = body.emailSignature;
      user.smtpHost = body.smtpHost;
      user.smtpPort = body.smtpPort;
      user.smtpSecure = body.smtpSecure;
      user.smtpUser = body.smtpUser;
      if (body.clearSmtpPassword) {
        user.smtpPassword = "";
      } else if (body.smtpPassword) {
        user.smtpPassword = body.smtpPassword;
      }
      user.imapHost = body.imapHost;
      user.imapPort = body.imapPort;
      user.imapSecure = body.imapSecure;
      user.imapUser = body.imapUser;
      if (body.clearImapPassword) {
        user.imapPassword = "";
      } else if (body.imapPassword) {
        user.imapPassword = body.imapPassword;
      }
      user.dkimDomain = body.dkimDomain || "";
      user.dkimSelector = body.dkimSelector || "";
      if (body.clearDkimPrivateKey) {
        user.dkimPrivateKey = "";
      } else if (body.dkimPrivateKey) {
        user.dkimPrivateKey = body.dkimPrivateKey;
      }
      user.inboundSyncEnabled = body.inboundSyncEnabled;
      await store.persist();
      res.json({ user: accountUser(user) });
    }));

  app.post("/api/profile/test-email", requireAuth, asyncRoute(async (_req, res) => {
      const schema = z.object({
        to: z.string().email().optional().or(z.literal(""))
      });
      const body = schema.parse(_req.body || {});
      const store = getStore();
      const user = store.users.find((item) => item.id === _req.user!.id);
      if (!user) {
        res.status(404).json({ message: "账号不存在" });
        return;
      }
      if (!user.outboundEmail) {
        res.status(400).json({ message: "请先保存发件邮箱" });
        return;
      }
      const testTo = body.to?.trim() || user.outboundEmail;
      try {
        const info = await sendOutboundEmail(user, {
          to: testTo,
          subject: "GoodJob CRM SMTP 测试邮件",
          body: `这是一封来自 GoodJob CRM 的 SMTP 测试邮件。\n\n账号：${user.email}\n时间：${new Date().toISOString()}`
        });
        res.json({ ok: true, to: testTo, messageId: info.messageId, simulated: process.env.NODE_ENV === "test" });
      } catch (error) {
        res.status(400).json({ message: outboundEmailError(error, user) });
      }
    }));

  app.get("/api/sender-mailboxes", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailboxes = await repository.list(user.id, user.teamId);
      res.json({ mailboxes: mailboxes.map(toSenderMailboxView) });
    }));

  app.post("/api/sender-mailboxes", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const schema = z.object({ ...senderMailboxBaseSchema, smtpPassword: z.string().min(1, "SMTP授权码不能为空").max(400) });
      const input = schema.parse(req.body || {});
      assertSenderMailboxPortMatch(input.smtpPort, input.smtpSecure);
      const existing = await repository.list(user.id, user.teamId);
      if (existing.length >= 10) {
        res.status(409).json({ message: "发件邮箱池最多登记 10 个邮箱" });
        return;
      }
      if (existing.some((row) => row.email.toLowerCase() === input.email.trim().toLowerCase())) {
        res.status(409).json({ message: "该发件邮箱已在池里" });
        return;
      }
      const mailbox = await repository.create(user.id, user.teamId, input);
      res.json({ mailbox: toSenderMailboxView(mailbox) });
    }));

  app.put("/api/sender-mailboxes/:id", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      // 密码可选：留空 = 保留原授权码
      const schema = z.object({ ...senderMailboxBaseSchema, smtpPassword: z.string().max(400).optional() });
      const input = schema.parse(req.body || {});
      assertSenderMailboxPortMatch(input.smtpPort, input.smtpSecure);
      const mailbox = await repository.update(user.id, user.teamId, req.params.id, input);
      if (!mailbox) { res.status(404).json({ message: "发件邮箱不存在或无权访问" }); return; }
      res.json({ mailbox: toSenderMailboxView(mailbox) });
    }));

  app.patch("/api/sender-mailboxes/:id/signature", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const body = z.object({ signature: z.string().max(2000).default("") }).parse(req.body || {});
      const mailbox = await repository.setSignature(user.id, user.teamId, req.params.id, body.signature);
      if (!mailbox) { res.status(404).json({ message: "发件邮箱不存在或无权访问" }); return; }
      res.json({ mailbox: toSenderMailboxView(mailbox) });
    }));

  app.delete("/api/sender-mailboxes/:id", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const removed = await repository.remove(user.id, user.teamId, req.params.id);
      if (!removed) { res.status(404).json({ message: "发件邮箱不存在或无权访问" }); return; }
      res.json({ ok: true });
    }));

  app.post("/api/sender-mailboxes/:id/test", requireAuth, asyncRoute(async (req, res) => {
      const repository = getSenderMailboxRepository();
      if (!repository) { res.status(503).json({ message: "发件邮箱池不可用" }); return; }
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const mailbox = await repository.get(user.id, user.teamId, req.params.id);
      if (!mailbox) { res.status(404).json({ message: "发件邮箱不存在或无权访问" }); return; }
      const body = z.object({ to: z.string().email().optional().or(z.literal("")) }).parse(req.body || {});
      const testTo = body.to?.trim() || mailbox.email;
      try {
        const info = await sendOutboundEmail({ ...user, ...senderMailboxOverrides(mailbox) }, {
          to: testTo,
          subject: "GoodJob CRM 发件邮箱池测试邮件",
          body: `这是一封来自 GoodJob CRM 发件邮箱池的测试邮件。\n\n发件邮箱：${mailbox.email}\n账号：${user.email}\n时间：${new Date().toISOString()}`
        });
        res.json({ ok: true, to: testTo, messageId: info.messageId, simulated: process.env.NODE_ENV === "test" });
      } catch (error) {
        res.status(400).json({ message: outboundEmailError(error, { ...user, ...senderMailboxOverrides(mailbox) }) });
      }
    }));
}
