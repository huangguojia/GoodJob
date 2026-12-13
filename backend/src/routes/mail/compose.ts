// 邮件中心：发送、个性化、AI 辅助
import type { Express } from "express";
import { mailCenterAddressOf, mailCenterVisibleOwner } from "./helpers.js";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../../outreach-journey.js";
import { getSenderMailboxRepository, senderMailboxOverrides, toSenderMailboxView } from "../../sender-mailbox.js";
import { buildContactIndex, buildMailAssistPrompt, buildMailPersonalizePrompt, FOLDER_LABELS, getMailCenterRepository, getMailCenterSyncService, isMailAssistAction, journeyCounterpartAddress, journeyCounterpartName, journeyStats, mailAccountOverview, mailAddressesIn, type MailPersonalizeResearch, mergeJourneyEvents, SYNC_FOLDER_KINDS, threadSubjectPrefix } from "../../mail-center.js";
import { runCliSummary } from "../../cli-ai.js";
import { translateMail } from "../../mail-translate.js";
import { preferredComputeId, trackCompute } from "../../ai-compute.js";
import { aiEngineAdapterLabel, readTeamAiEngineSettings } from "../../ai-engine-settings.js";
import { getStore } from "../../store.js";
import { emailTrackingSecret, emailTrackingStatus, extractInlineDataImages, messageIdDomain, normalizeMessageIdValue, sanitizeEmailHtml, setEmailTrackingRuntimeBaseUrl, TRANSPARENT_GIF, verifyClickToken, verifyOpenToken } from "../../email-tracking.js";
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

export function registerComposeRoutes(app: Express) {
  app.post("/api/mail-center/send", requireAuth, asyncRoute(async (req, res) => {
      const mailboxRepository = getSenderMailboxRepository();
      if (!mailboxRepository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const input = z.object({
        mailboxId: z.string().min(1),
        to: z.string().min(1, "请填写收件人").max(2000),
        cc: z.string().max(2000).optional().default(""),
        bcc: z.string().max(2000).optional().default(""),
        subject: z.string().min(1, "请填写邮件主题").max(300),
        content: z.string().max(80000).optional().default(""),
        // 正文里可能带内嵌图（dataURL），放宽到 8M 字符；发送前抽出图片转 CID 附件
        html: z.string().max(8_000_000).optional().default(""),
        attachments: z.array(z.object({
          filename: z.string().min(1).max(255),
          contentBase64: z.string().min(1).max(14_000_000),
          contentType: z.string().max(120).optional().default("")
        })).max(10).optional().default([]),
        // 会话线程：回复/转发时由前端带上原邮件的 Message-ID 链
        inReplyTo: z.string().max(998).optional().default(""),
        references: z.string().max(2000).optional().default("")
      }).parse(req.body || {});
      if (!input.content.trim() && !input.html.trim() && !input.attachments.length) {
        res.status(400).json({ message: "邮件正文不能为空" });
        return;
      }
      // 附件守门：解码后总量 ≤ 12MB（SMTP 与 IMAP 归档都会感谢这个上限）
      const decodedAttachments: Array<{ filename: string; content: Buffer; contentType?: string }> = [];
      let attachmentsTotal = 0;
      for (const item of input.attachments) {
        const content = Buffer.from(item.contentBase64, "base64");
        attachmentsTotal += content.length;
        if (attachmentsTotal > 12 * 1024 * 1024) {
          res.status(400).json({ message: "附件总大小超过 12MB 上限，请压缩后再发" });
          return;
        }
        decodedAttachments.push({ filename: item.filename, content, contentType: item.contentType || undefined });
      }
      const mailbox = await mailboxRepository.get(user.id, user.teamId, input.mailboxId);
      if (!mailbox) { res.status(404).json({ message: "发件邮箱不存在或无权访问" }); return; }
      if (mailbox.enabled === false) { res.status(400).json({ message: "该邮箱已停用，请先在账号卡里启用" }); return; }
      // 线程头规范化：Message-ID 必须是 <id@host> 形式（References 允许多个空格分隔）
      const normalizeMessageIdHeader = (value: string) => {
        const trimmed = value.trim();
        if (!trimmed) return "";
        return trimmed.startsWith("<") ? trimmed : `<${trimmed}>`;
      };
      const normalizeReferencesHeader = (value: string) =>
        value.split(/\s+/).map((item) => item.trim()).filter(Boolean).map(normalizeMessageIdHeader).join(" ").slice(0, 2000);
      // 正文内嵌图（data URI）抽出来转 CID 内嵌附件：Gmail/Outlook 会吞 data URI，只有 CID 图能显示
      const inlineImages: Array<{ filename: string; content: Buffer; contentType: string; cid: string }> = [];
      let bodyHtml = input.html.trim() ? sanitizeEmailHtml(input.html) : undefined;
      if (bodyHtml) {
        const extracted = extractInlineDataImages(bodyHtml);
        bodyHtml = extracted.html;
        inlineImages.push(...extracted.images);
      }
      if (attachmentsTotal + inlineImages.reduce((sum, item) => sum + item.content.length, 0) > 12 * 1024 * 1024) {
        res.status(400).json({ message: "附件与内嵌图总量超过 12MB 上限，请压缩后再发" });
        return;
      }
      const sender = { ...user, ...senderMailboxOverrides(mailbox) };
      try {
        const info = await sendOutboundEmail(sender, {
          to: input.to,
          cc: input.cc,
          bcc: input.bcc,
          subject: input.subject,
          body: input.content,
          html: bodyHtml,
          attachments: [...decodedAttachments, ...inlineImages],
          inReplyTo: normalizeMessageIdHeader(input.inReplyTo) || undefined,
          references: normalizeReferencesHeader(input.references) || undefined,
          appendOptOut: false,
          htmlAlways: true
        });
        // 台账归属按收件邮箱匹配（客户优先，其次线索），旅程才会把这封信挂到对应档案；
        // 匹配不到就维持 unknown（只进发信台账，不进任何人的旅程）。
        const toAddress = mailCenterAddressOf(input.to);
        let logEntityType: "customer" | "lead" | "unknown" = "unknown";
        let logEntityId = "";
        if (toAddress) {
          const store = getStore();
          const customer = store.customers.find((item) =>
            mailCenterAddressOf(item.email || "") === toAddress && mailCenterVisibleOwner(req, item.ownerId, item.teamId));
          if (customer) {
            logEntityType = "customer";
            logEntityId = customer.id;
          } else {
            const lead = store.leads.find((item) =>
              mailCenterAddressOf(item.email || "") === toAddress && mailCenterVisibleOwner(req, item.ownerId, item.teamId));
            if (lead) {
              logEntityType = "lead";
              logEntityId = lead.id;
            }
          }
        }
        recordOutboundEmailLog(getStore(), {
          messageId: info.messageId,
          teamId: user.teamId,
          ownerId: user.id,
          entityType: logEntityType,
          entityId: logEntityId,
          to: input.to,
          subject: input.subject,
          source: "mail-center",
          sentAt: new Date().toISOString()
        });
        res.json({ ok: true, messageId: info.messageId, entityType: logEntityType, entityId: logEntityId });
      } catch (error) {
        res.status(400).json({ message: outboundEmailError(error, sender) });
      }
    }));

  app.post("/api/mail-center/personalize", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const actor = req.user!;
      const user = store.users.find((item) => item.id === actor.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const input = z.object({
        to: z.string().min(1).max(2000),
        subject: z.string().max(300).optional().default(""),
        content: z.string().max(60000).optional().default(""),
        lang: z.enum(["", "zh", "en"]).optional().default(""),
        entityType: z.enum(["", "customer", "lead"]).optional().default(""),
        entityId: z.string().max(120).optional().default("")
      }).parse(req.body || {});

      // 定位收件人：显式指定 > 按邮箱匹配（客户优先，其次线索）
      const email = mailCenterAddressOf(input.to);
      let entityType: "" | "customer" | "lead" = input.entityType === "customer" || input.entityType === "lead" ? input.entityType : "";
      let entityId = entityType ? input.entityId.trim() : "";
      let company = "";
      let contact = "";
      if ((!entityType || !entityId) && email) {
        const customer = store.customers.find((item) =>
          mailCenterAddressOf(item.email || "") === email && mailCenterVisibleOwner(req, item.ownerId, item.teamId));
        if (customer) {
          entityType = "customer";
          entityId = customer.id;
          company = customer.company || "";
          contact = customer.contact || "";
        } else {
          const lead = store.leads.find((item) =>
            mailCenterAddressOf(item.email || "") === email && mailCenterVisibleOwner(req, item.ownerId, item.teamId));
          if (lead) {
            entityType = "lead";
            entityId = lead.id;
            company = lead.company || "";
            contact = lead.contact || "";
          }
        }
      }
      if (entityType && !entityId) entityType = "";

      let research: MailPersonalizeResearch | null = null;
      let researchReused = false;
      let researchRan = false;
      if (entityType && entityId) {
        const repository = getBackgroundResearchRepository();
        const records = repository
          ? await repository.list(actor.teamId, entityType, entityId, 1).catch(() => [])
          : [];
        const record = records[0];
        if (record) {
          try {
            const payload = JSON.parse(record.payloadJson || "null") as Record<string, unknown> | null;
            research = ((payload?.research ?? payload) as MailPersonalizeResearch | null) || null;
            researchReused = Boolean(research);
          } catch {
            research = null;
          }
        }
        if (!research) {
          const outcome = await buildBackgroundResearch(actor, { entityType, entityId });
          if (outcome?.kind === "research") {
            research = outcome.research;
            researchRan = true;
            await persistBackgroundResearchRecord(actor, outcome.research);
          } else if (outcome?.kind === "cli") {
            const result = await runEngineCliJob(actor, {
              kind: "research",
              entityType,
              entityId,
              request: { skeleton: outcome.skeleton },
              prompt: outcome.prompt,
              waitMs: 150_000
            });
            if (result.pending) {
              res.status(202).json({
                pending: true,
                message: "背调任务已交给本机 CLI（约 1 分钟），完成后请再点一次「千人千面」"
              });
              return;
            }
            if (result.payload.failed) {
              // 背调失败不阻断写信：退回 CRM 骨架事实继续生成
              research = outcome.skeleton;
            } else {
              research = (result.payload.research as MailPersonalizeResearch) || outcome.skeleton;
              researchRan = true;
            }
          }
        }
      }

      const prompt = buildMailPersonalizePrompt({
        to: input.to,
        company,
        contact,
        subject: input.subject,
        content: input.content,
        lang: input.lang,
        research
      });
      try {
        const result = await runCliSummary(prompt, { timeoutMs: 100_000, teamId: req.user!.teamId });
        res.json({
          text: result.text,
          model: result.model,
          durationMs: result.durationMs,
          research: { matched: Boolean(entityType), reused: researchReused, ran: researchRan },
          entityType,
          entityId,
          company
        });
      } catch (error) {
        res.status(502).json({ message: error instanceof Error ? error.message : "AI 生成失败" });
      }
    }));

  app.post("/api/mail-center/assist", requireAuth, asyncRoute(async (req, res) => {
      const action = String(req.body?.action || "");
      if (!isMailAssistAction(action)) {
        res.status(400).json({ message: "不支持的 AI 动作" });
        return;
      }
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }

      let text = String(req.body?.text || "").trim();
      let subject = String(req.body?.subject || "").trim();
      let company = "";
      let contact = "";
      const messageId = String(req.body?.messageId || "").trim();

      if (messageId) {
        const repository = getMailCenterRepository();
        if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
        const message = await repository.getMessage(user.id, user.teamId, messageId);
        if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }
        text = text || message.bodyText || message.snippet;
        subject = subject || message.subject;
        contact = message.fromName || message.fromAddress;
        if (message.entityType === "customer") {
          const customer = store.customers.find((item) => item.id === message.entityId);
          company = customer?.company || "";
        } else if (message.entityType === "lead") {
          const lead = store.leads.find((item) => item.id === message.entityId);
          company = lead?.company || "";
        }
      }

      if (!text) {
        res.status(400).json({ message: "没有可处理的邮件正文：先选一封邮件，或粘贴一段内容" });
        return;
      }

      const prompt = buildMailAssistPrompt({
        action,
        text,
        subject,
        company,
        contact,
        lang: String(req.body?.lang || "")
      });

      try {
        const result = await runCliSummary(prompt, { timeoutMs: 120_000, teamId: req.user!.teamId });
        res.json({ text: result.text, model: result.model, durationMs: result.durationMs });
      } catch (error) {
        res.status(502).json({ message: error instanceof Error ? error.message : "AI 生成失败" });
      }
    }));

  // 邮件正文直接翻译：API 精修 → MyMemory 免费机翻 → 本机 CLI 兜底三层链。
  // 与 AI 助手的 translate 动作不同：这个接口是同步出最终译文并在邮件详情里直接显示，
  // 且每一层都返回 engine/engineNote，界面上必须写明「这次是哪款翻译的」。
  app.post("/api/mail-center/translate", requireAuth, asyncRoute(async (req, res) => {
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }

      let text = String(req.body?.text || "").trim();
      if (!text) {
        const messageId = String(req.body?.messageId || "").trim();
        if (messageId) {
          const repository = getMailCenterRepository();
          if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
          const message = await repository.getMessage(user.id, user.teamId, messageId);
          if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }
          text = String(message.bodyText || message.snippet || "").trim();
        }
      }
      if (!text) {
        res.status(400).json({ message: "没有可翻译的内容：先选一封邮件，或粘贴一段正文" });
        return;
      }

      // API 层：取该用户启用的 OpenAI 兼容模型（与 AI 配置页同一口径）。
      const apiConfig = store.aiModelConfigs
        .filter((item) => item.ownerId === user.id && item.enabled && item.apiKey && item.baseUrl && item.model)
        .sort((a, b) => Number(b.enabled) - Number(a.enabled)
          || new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
        .find((item) => item.protocol === "openai-compatible");
      const preferredMailCompute = store.aiModelConfigs.find((item) => item.id === preferredComputeId(user.id)
        && item.ownerId === user.id && item.enabled && item.apiKey && item.protocol === "openai-compatible");
      const mailCompute = preferredMailCompute || apiConfig;

      // CLI 兜底层：用团队设置的适配器名做引擎标注（今早体检该链悬空，标注如实呈现）。
      const teamSettings = await readTeamAiEngineSettings(user.teamId);
      const cliLabel = aiEngineAdapterLabel(teamSettings.cliAdapter);

      try {
        // 翻译类型：mt 机翻（默认）/ api / cli / auto 智能降级；乱传的值后端按机翻兜
        const rawEngine = String(req.body?.engine || "mt").trim();
        const engine = ["mt", "api", "cli", "auto"].includes(rawEngine) ? rawEngine : "mt";
        const runTranslate = (cfg: typeof apiConfig) => translateMail({
          text,
          engine: engine as "mt" | "api" | "cli" | "auto",
          sourceLang: String(req.body?.sourceLang || ""),
          targetLang: String(req.body?.targetLang || ""),
          api: cfg ? {
            name: cfg.name, protocol: cfg.protocol, baseUrl: cfg.baseUrl,
            apiKey: cfg.apiKey, model: cfg.model
          } : null,
          runCli: (prompt) => runCliSummary(prompt, { timeoutMs: 60_000, teamId: user.teamId }),
          cliLabel
        });
        // 指定 API 翻译时纳入算力调度：失败会弹窗让用户确认切换，不会静默换算力
        const result = engine === "api" && mailCompute
          ? await trackCompute(mailCompute, (effective) => runTranslate(effective))
          : await runTranslate(mailCompute);
        res.json(result);
      } catch (error) {
        res.status(502).json({ message: error instanceof Error ? error.message : "翻译失败" });
      }
    }));
}
