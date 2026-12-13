// 邮件跟踪、发件箱与外发日志读取
import type { Express } from "express";
import { applyEmailEngagement, emailTrackingConfigView, enrichOutboundLogEntity } from "./helpers.js";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { aggregateReplyStats } from "../../development-email-reply-stats.js";
import { getStore } from "../../store.js";
import { emailTrackingSecret, emailTrackingStatus, extractInlineDataImages, messageIdDomain, normalizeMessageIdValue, sanitizeEmailHtml, setEmailTrackingRuntimeBaseUrl, TRANSPARENT_GIF, verifyClickToken, verifyOpenToken } from "../../email-tracking.js";
import { EMAIL_TRACKING_BASE_URL_KEY, setAppSetting } from "../../app-settings.js";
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

export function registerTrackingRoutes(app: Express) {
  app.get("/api/email/track/open/:token", asyncRoute(async (req, res) => {
      res.setHeader("Content-Type", "image/gif");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.setHeader("Pragma", "no-cache");
      try {
        const messageId = verifyOpenToken(
          String(req.params.token || ""),
          String(req.query.s || "")
        );
        if (messageId) await applyEmailEngagement(messageId, "open", "");
      } catch (error) {
        console.error(
          `email open tracking failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      res.status(200).end(TRANSPARENT_GIF);
    }));

  app.get("/api/email/track/click/:token", asyncRoute(async (req, res) => {
      const verified = verifyClickToken(
        String(req.params.token || ""),
        String(req.query.u || ""),
        String(req.query.s || "")
      );
      if (!verified) {
        res.status(400).json({ message: "追踪链接无效或已被篡改" });
        return;
      }
      try {
        await applyEmailEngagement(verified.messageId, "click", verified.targetUrl);
      } catch (error) {
        console.error(
          `email click tracking failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      res.setHeader("Cache-Control", "no-store");
      res.redirect(302, verified.targetUrl);
    }));

  app.get("/api/outbound-emails", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const ownerId = req.user!.id;
      const entityType = typeof req.query.entityType === "string" && req.query.entityType ? req.query.entityType : "";
      const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
      let logs = store.outboundEmailLogs.filter((item) =>
        item.ownerId === ownerId && (item.dispatchStatus || "sent") === "sent"
      );
      if (entityType) logs = logs.filter((item) => item.entityType === entityType);
      logs.sort((a, b) => (b.sentAt || "").localeCompare(a.sentAt || ""));
      const page = logs.slice(0, limit).map((log) => enrichOutboundLogEntity(store, log));
      res.json({ logs: page, total: logs.length, tracking: emailTrackingStatus() });
    }));

  app.get("/api/development-email/reply-stats", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const ownerId = req.user!.id;
      const days = Math.min(Math.max(Number(req.query.days) || 90, 7), 365);
      const fromMs = Date.now() - days * 86_400_000;
      const logs = store.outboundEmailLogs.filter((item) => {
        if (item.ownerId !== ownerId) return false;
        if ((item.dispatchStatus || "sent") !== "sent") return false;
        const time = new Date(item.sentAt || "").getTime();
        return Number.isFinite(time) && time >= fromMs;
      });
      res.json(aggregateReplyStats(logs, days));
    }));

  app.get("/api/email-tracking/config", requireAuth, asyncRoute(async (_req, res) => {
      res.json({ config: emailTrackingConfigView() });
    }));

  app.put("/api/email-tracking/config", requireAuth, asyncRoute(async (req, res) => {
      const schema = z.object({ baseUrl: z.string().max(300).default("") });
      const body = schema.parse(req.body || {});
      const raw = body.baseUrl.trim().replace(/\/+$/, "");
      if (raw) {
        if (!/^https?:\/\//i.test(raw)) {
          res.status(400).json({ message: "地址必须以 http:// 或 https:// 开头" });
          return;
        }
        if (process.env.NODE_ENV === "production" && !raw.startsWith("https://")) {
          res.status(400).json({ message: "生产环境必须使用 https:// 地址" });
          return;
        }
      }
      await setAppSetting(EMAIL_TRACKING_BASE_URL_KEY, raw);
      setEmailTrackingRuntimeBaseUrl(raw);
      res.json({ config: emailTrackingConfigView() });
    }));

  app.get("/api/outbound-emails/:messageId", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const ownerId = req.user!.id;
      const messageId = normalizeMessageIdValue(String(req.params.messageId || ""));
      if (!messageId) {
        res.status(400).json({ message: "缺少邮件标识" });
        return;
      }
      const log = store.outboundEmailLogs.find((item) => item.messageId === messageId && item.ownerId === ownerId);
      if (!log) {
        res.status(404).json({ message: "未找到对应的发送记录" });
        return;
      }
      const touchpoints = store.prospectTouchpoints
        .filter((item) =>
          item.messageId === messageId
          && item.ownerId === ownerId
          && item.teamId === req.user!.teamId
        )
        .sort((a, b) => (b.occurredAt || "").localeCompare(a.occurredAt || ""));
      if (!touchpoints.some((item) => item.eventType === "send")) {
        touchpoints.push({
          id: `email-send-${log.id}`,
          teamId: log.teamId,
          ownerId: log.ownerId,
          prospectCandidateId: log.entityType === "prospect_candidate" ? log.entityId : "",
          leadId: log.entityType === "lead" ? log.entityId : undefined,
          customerId: log.entityType === "customer" ? log.entityId : undefined,
          channel: "email",
          direction: "outbound",
          contactValue: log.to,
          subject: log.subject,
          content: "",
          requestId: `legacy-send:${log.messageId}`,
          occurredAt: log.sentAt,
          createdAt: log.createdAt,
          messageId: log.messageId,
          eventType: "send"
        });
        touchpoints.sort((a, b) => (b.occurredAt || "").localeCompare(a.occurredAt || ""));
      }
      res.json({ log: enrichOutboundLogEntity(store, log), touchpoints });
    }));
}
