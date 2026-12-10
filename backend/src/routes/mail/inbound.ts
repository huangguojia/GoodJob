// 个人收信同步与外发开发信
import type { Express } from "express";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { getStore } from "../../store.js";
import { InboundMailWatcher } from "../../inbound-mail-watcher.js";
import { recordCrmEmailTouchpoint } from "../../email-touchpoints.js";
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

export function registerInboundRoutes(app: Express) {
  app.post("/api/profile/inbound-mail/test", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      if (!user.imapHost || !user.imapUser || !user.imapPassword) {
        res.status(400).json({ message: "请先完整配置 IMAP 服务器、账号和授权码" });
        return;
      }
      const watcher = activeInboundMailWatcher || new InboundMailWatcher(store);
      try {
        await watcher.testUserConnection(user);
        res.json({ ok: true });
      } catch (error) {
        res.status(400).json({ message: `IMAP 连接失败：${error instanceof Error ? error.message : String(error)}` });
      }
    }));

  app.get("/api/profile/email-domain-authentication", requireAuth, asyncRoute(async (req, res) => {
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      res.json({ authentication: await emailDomainAuthentication(user) });
    }));

  app.post("/api/profile/inbound-mail/sync", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      if (!user.inboundSyncEnabled || !user.imapHost || !user.imapUser || !user.imapPassword) {
        res.status(400).json({ message: "请先完整配置并开启 IMAP 收信监听" });
        return;
      }
      const watcher = activeInboundMailWatcher || new InboundMailWatcher(store, {
        lookbackDays: Number(process.env.INBOUND_MAIL_LOOKBACK_DAYS || 7),
        maxMessagesPerPoll: Number(process.env.INBOUND_MAIL_MAX_MESSAGES_PER_POLL || 100)
      });
      try {
        const summary = await watcher.synchronizeUser(user);
        res.json({ ok: true, summary, user: accountUser(user) });
      } catch (error) {
        res.status(400).json({
          message: `收信同步失败：${error instanceof Error ? error.message : String(error)}`,
          user: accountUser(user)
        });
      }
    }));

  app.post("/api/profile/send-development-email", requireAuth, asyncRoute(async (req, res) => {
      const schema = z.object({
        to: z.string().email(),
        company: z.string().min(1).max(120),
        subject: z.string().min(1).max(160),
        body: z.string().min(10).max(3000),
        requestId: z.string().trim().min(1).max(120).optional()
      });
      const body = schema.parse(req.body);
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) {
        res.status(404).json({ message: "账号不存在" });
        return;
      }
      let dispatch: Awaited<ReturnType<typeof dispatchOutboundEmail>>;
      try {
        dispatch = await dispatchOutboundEmail(store, user, {
          requestId: body.requestId || requestCorrelationId(req),
          entityType: "unknown",
          entityId: "",
          to: body.to,
          subject: body.subject,
          body: body.body,
          source: "profile_send"
        });
      } catch (error) {
        sendOutboundEmailFailure(res, error, user);
        return;
      }
      const sentAt = dispatch.log.sentAt;
      user.lastDevelopmentEmailAt = sentAt;
      user.lastDevelopmentEmailTo = body.to;
      user.lastDevelopmentEmailSubject = body.subject;
      recordCrmEmailTouchpoint(store, dispatch.log, {
        eventType: "send",
        direction: "outbound",
        occurredAt: sentAt,
        subject: body.subject,
        content: body.body,
        requestId: `send:${dispatch.log.requestId}`
      });
      await store.persist();
      res.json({
        sent: {
          id: `mail_${Date.now()}`,
          status: "sent",
          simulated: process.env.NODE_ENV === "test",
          messageId: dispatch.log.messageId,
          replayed: dispatch.replayed,
          from: user.outboundEmail,
          senderName: user.emailSenderName || user.name,
          to: body.to,
          company: body.company,
          subject: body.subject,
          body: body.body,
          sentAt
        },
        user: accountUser(user)
      });
    }));
}
