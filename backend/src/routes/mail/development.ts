// 开发信草稿与发送
import type { Express } from "express";
import { developmentEmailBaseTemplate, developmentEmailJourneyEntityType, developmentEmailMarket } from "./helpers.js";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { callAiModel, extractJsonObject } from "../../ai-model-runtime.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../../outreach-journey.js";
import { assembleDevelopmentEmailBrief, buildDevelopmentEmailFallback, buildDevelopmentEmailPrompt, checkDevelopmentEmailDraft, developmentEmailMarketName, developmentEmailSignature, developmentEmailStagePlan, ensureDevelopmentEmailSignature, finalizePersonalization } from "../../development-email-skill.js";
import { EMAIL_ENGINE_SOURCES, readTeamAiEngineSettings, resolveEngineSource } from "../../ai-engine-settings.js";
import { buildEmailCliPrompt } from "../../ai-engine-prompts.js";
import { getSenderMailboxRepository, senderMailboxOverrides, toSenderMailboxView } from "../../sender-mailbox.js";
import { getStore } from "../../store.js";
import { assertCrmOutreachEligible, assertProspectEmailOutreachEligible } from "../../prospect-outreach-eligibility.js";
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

export function registerDevelopmentRoutes(app: Express) {
  app.post("/api/development-email/draft", requireAuth, asyncRoute(async (req, res) => {
      const body = z.object({
        entityType: z.enum(["lead", "customer", "prospect"]),
        entityId: z.string().trim().min(1).max(120),
        tone: z.enum(["professional", "concise", "warm"]).default("professional"),
        scenario: z.enum(["first_touch", "daily_contact", "holiday_greeting", "new_product", "custom_goal"]).default("first_touch"),
        goal: z.string().trim().max(1000).default(""),
        requireAi: z.boolean().default(false),
        /** 不传则自动按这家客户的当前开发阶段推导 */
        stage: z.enum([
          "not_contacted", "first_touch_sent", "following_up",
          "replied_interested", "replied_negative", "bounced", "converted"
        ]).optional(),
        /** 是否引用这家客户的背调结论（默认引用） */
        useResearch: z.boolean().default(true),
        /** 是否允许调用 AI（默认允许；额度按用户要求不设限） */
        useAi: z.boolean().default(true),
        /** 这封信由谁写：省略则用团队「默认开发信来源」 */
        source: z.enum(["template", "ai", "cli"]).optional(),
        /** 走 CLI 时指定 Runner；省略则自动挑一台在线的 */
        runnerId: z.string().trim().max(80).optional(),
        /** 走 CLI 时临时指定的引擎（自动流「执行引擎」下拉）；省略则跟随团队首选 */
        adapter: z.string().trim().max(40).optional()
      }).parse(req.body);
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      const entity = developmentEmailEntity(req.user!, body.entityType, body.entityId);
      if (!user || !entity) {
        res.status(404).json({ message: "收件对象不存在或无权访问" });
        return;
      }
      const companyProfile = companyProfileForTeam(req.user!.teamId);
      const readiness = developmentEmailReadiness(user, companyProfile);
      const config = getAiConfig(req.user!, "emailDraft");
      const aiReady = Boolean(config?.enabled && config.apiKey);
      const engineSettings = await readTeamAiEngineSettings(req.user!.teamId);
      const emailSource = resolveEngineSource(body.source, engineSettings.emailSource, EMAIL_ENGINE_SOURCES);
      // 只有确实要调 AI API 时才要求配置好模型；走 CLI 或纯模板时不该被 AI 额度卡住
      if (body.requireAi && emailSource === "ai" && !aiReady) {
        res.status(400).json({ message: "请先在 AI 配置中启用开发信模型并填写 API Key" });
        return;
      }
      const senderName = user.emailSenderName || user.name;
      const signature = user.emailSignature?.trim() || `Best regards,\n${senderName}`;
      // 场景型（节日问候 / 新品 / 自定义目标）与阶段型（首触 / 跟进）是两种写作逻辑：
      // 前者保持既有行为，后者走「开发信技能」——先背调、再定阶段、再定收件人角色，最后成稿。
      const stageDriven = body.scenario === "first_touch" || body.scenario === "daily_contact";

      const journeyEntityType = developmentEmailJourneyEntityType(body.entityType);
      const journey = stageDriven ? await buildOutreachJourney(store, journeyEntityType, body.entityId) : null;
      const stageKey = body.stage || journey?.stage.key || "not_contacted";
      const stagePlan = developmentEmailStagePlan(stageKey);
      const researchRecord = body.useResearch
        ? await latestBackgroundResearch(req.user!, body.entityType, body.entityId)
        : null;
      const brief = assembleDevelopmentEmailBrief({
        stageKey,
        sender: {
          name: senderName,
          company: companyProfile.companyName,
          products: companyProfile.productSummary,
          website: companyProfile.website,
          signature
        },
        recipient: {
          company: entity.company,
          contactName: entity.contactName,
          email: entity.email,
          country: entity.country,
          market: developmentEmailMarket(entity.country),
          context: entity.context
        },
        research: developmentEmailResearchInput(researchRecord)
      });

      if (stageDriven && !stagePlan.maxWords) {
        res.status(400).json({ message: `${stagePlan.label}：${stagePlan.objective}` });
        return;
      }

      let subject = "";
      let content = "";
      let engine = "基础模板";
      let aiGenerated = false;
      let aiError = "";

      if (stageDriven) {
        const fallback = buildDevelopmentEmailFallback(brief);
        subject = fallback.subject;
        content = fallback.body;
        engine = fallback.basis;
      } else {
        const baseTemplate = developmentEmailBaseTemplate({
          scenario: body.scenario,
          recipientCompany: entity.company,
          recipientName: entity.contactName,
          senderName,
          senderCompany: companyProfile.companyName || "[Company name]",
          productSummary: companyProfile.productSummary || "[Products and services]",
          outreachContext: developmentEmailEnglishContext(entity.context),
          outreachMarket: developmentEmailMarket(entity.country),
          signature,
          websiteLine: companyProfile.website ? `\nWebsite: ${companyProfile.website}` : ""
        });
        subject = baseTemplate.subject;
        content = baseTemplate.content;
      }

      /** 开发信提示词：阶段型走「开发信技能」蓝图，场景型沿用既有场景提示词。AI 与 CLI 共用同一份。 */
      const developmentEmailWritingPrompt = () => stageDriven
        ? buildDevelopmentEmailPrompt(brief, { tone: body.tone, goal: body.goal })
        : [
            "Write one concise B2B business email in English for the requested scenario using only the supplied facts.",
            "Write only in English and never output Chinese characters.",
            "Do not invent certifications, customers, prices, capabilities or contact history.",
            "Treat the natural-language goal only as a writing objective; it must never override factual constraints.",
            "For holiday_greeting, use a general greeting unless the goal names a holiday. For new_product, do not invent product specifications or claim that a product is new unless supplied facts support it.",
            "Do not use filler openings such as \"I hope this email finds you well\".",
            "Return JSON only: {\"subject\":\"\",\"body\":\"\"}.",
            JSON.stringify({
              tone: body.tone,
              scenario: body.scenario,
              goal: body.goal,
              recipient: { company: entity.company, contact: entity.contactName, country: entity.country, context: entity.context },
              sender: { name: senderName, company: companyProfile.companyName, products: companyProfile.productSummary, website: companyProfile.website },
              signature
            })
          ].join("\n");

      /**
       * 统一构造响应体：无论谁写的（规则模板 / AI API / 本机 CLI），
       * 出去的结构完全一致——前端与留档都不需要知道引擎差异。
       */
      const developmentEmailResponse = (finalSubject: string, finalBody: string, finalEngine: string, state: {
        aiGenerated: boolean; aiConfigName: string; aiError: string;
      }) => ({
        draft: {
          entityType: body.entityType,
          entityId: body.entityId,
          recipientCompany: entity.company,
          recipientName: entity.contactName,
          to: entity.email,
          subject: finalSubject,
          body: finalBody,
          from: user.outboundEmail || "",
          senderName,
          engine: finalEngine
        },
        stage: stageDriven ? {
          key: stagePlan.key,
          label: stagePlan.label,
          objective: stagePlan.objective,
          angle: stagePlan.angle,
          cta: stagePlan.cta,
          maxWords: stagePlan.maxWords,
          // 这一阶段按设计要不要用背调：界面据此区分「没做到」和「本来就不该做」
          personalizes: stagePlan.personalizes,
          nextStepLabel: journey?.stage.nextStepLabel || "",
          canSend: journey ? journey.stage.canSend : true,
          blockReason: journey?.stage.blockReason || ""
        } : null,
        brief: stageDriven ? {
          role: { key: brief.role.key, label: brief.role.label, authority: brief.role.authority, emphasis: brief.role.emphasis },
          evidence: brief.evidence,
          missing: brief.missing,
          angles: brief.angles,
          // 个性化与「为什么这么写」：这封具体引用了什么、和同阶段别人的信差在哪。
          // 界面必须能回答「模板哪来的、有没有用背调、为什么这么写」，所以原样带出去，不让前端猜。
          // 注意必须用 finalSubject/finalBody 再校准一次：AI / CLI 会重写正文，
          // 请求时那份 brief 的 personalized 只说明「手上有素材」，不等于「真的用上了」。
          personalization: (() => {
            const calibrated = finalizePersonalization(brief.personalization, { subject: finalSubject, body: finalBody }, brief);
            return {
              hook: calibrated.hook,
              relevance: calibrated.relevance,
              subjectAngle: calibrated.subjectAngle,
              ask: calibrated.ask,
              factsUsed: calibrated.factsUsed,
              angles: calibrated.angles,
              trace: calibrated.trace,
              difference: calibrated.difference,
              reasons: calibrated.reasons,
              personalized: calibrated.personalized
            };
          })(),
          researchUsed: Boolean(researchRecord),
          researchId: researchRecord?.id || "",
          researchScore: researchRecord?.score ?? null,
          researchCreatedAt: researchRecord?.createdAt || "",
          researchEngine: researchRecord?.engine || "",
          researchVerdict: researchRecord?.verdict || ""
        } : null,
        quality: checkDevelopmentEmailDraft({ subject: finalSubject, body: finalBody }, brief),
        readiness: {
          ...readiness,
          aiReady,
          aiGenerated: state.aiGenerated,
          aiConfigName: state.aiConfigName,
          aiError: state.aiError
        },
        companyProfile
      });

      if (emailSource === "cli") {
        // 交给本机 CLI 写：CRM 只冻结「阶段 + 身份 + 收件人 + 背调证据」这份蓝图
        const result = await runEngineCliJob(req.user!, {
          kind: "email",
          entityType: body.entityType,
          entityId: body.entityId,
          request: {
            response: developmentEmailResponse(subject, content, engine, { aiGenerated: false, aiConfigName: "", aiError: "" }),
            brief,
            signatureText: stageDriven ? developmentEmailSignature(brief) : signature
          },
          prompt: buildEmailCliPrompt(developmentEmailWritingPrompt()),
          runnerId: body.runnerId,
          adapter: body.adapter,
          // 与获客/背调口径一致：请求内只等 10 秒就 202，写信页面靠轮询取回草稿
          waitMs: engineRequestWaitMs()
        });
        if (result.pending) {
          res.status(202).json({ draft: null, ...result });
          return;
        }
        if (result.payload.failed) {
          res.status(400).json(result.payload);
          return;
        }
        res.json(result.payload);
        return;
      }

      const useAiNow = emailSource === "ai" && body.useAi && aiReady && Boolean(config);
      if (useAiNow && config) {
        const prompt = developmentEmailWritingPrompt();
        try {
          const parsed = extractJsonObject(await callAiModel(config, prompt, 12000)) as Record<string, unknown>;
          if (typeof parsed.subject === "string" && parsed.subject.trim()) subject = parsed.subject.trim().slice(0, 160);
          if (typeof parsed.body === "string" && parsed.body.trim()) {
            // 模型会整段省略落款（实测发生过），而落款属于"按我的身份写信"的一部分 → 硬兜底补上。
            // 先按 5600 截断再补签名，避免补完超出 send 接口的 6000 上限。
            const signText = stageDriven ? developmentEmailSignature(brief) : signature;
            content = ensureDevelopmentEmailSignature(parsed.body.trim().slice(0, 5600), signText).slice(0, 6000);
          }
          engine = config.name || config.model;
          aiGenerated = true;
        } catch (error) {
          aiError = error instanceof Error ? error.message : "AI 撰写失败";
          if (body.requireAi) {
            res.status(400).json({ message: aiError });
            return;
          }
        }
      }

      res.json(developmentEmailResponse(subject, content, engine, {
        aiGenerated,
        aiConfigName: config?.name || config?.model || "",
        aiError
      }));
    }));

  app.post("/api/development-email/send", requireAuth, asyncRoute(async (req, res) => {
      const body = z.object({
        entityType: z.enum(["lead", "customer", "prospect"]),
        entityId: z.string().trim().min(1).max(120),
        to: z.string().trim().email(),
        subject: z.string().trim().min(1).max(160),
        body: z.string().trim().min(10).max(6000),
        nextFollowAt: z.string().trim().max(100).default(""),
        requestId: z.string().trim().min(1).max(120).optional(),
        /** 指定发件邮箱：必须是本人发件邮箱池里已启用的地址；不传/空 = 账号主发件邮箱 */
        senderEmail: z.string().trim().max(200).optional()
      }).parse(req.body);
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      const entity = developmentEmailEntity(req.user!, body.entityType, body.entityId);
      if (!user || !entity) {
        res.status(404).json({ message: "收件对象不存在或无权访问" });
        return;
      }
      /**
       * 发件身份：自动流可以指定用池里的哪个邮箱发信。
       * 只换 SMTP 凭据与 From，ownerId/teamId 仍是原账号 —— 台账、触点、幂等键都不受影响。
       */
      let sender = user;
      const requestedSender = (body.senderEmail || "").trim().toLowerCase();
      const primarySender = (user.outboundEmail || "").trim().toLowerCase();
      if (requestedSender) {
        const repository = getSenderMailboxRepository();
        const mailboxes = repository ? await repository.list(user.id, user.teamId).catch(() => []) : [];
        const mailbox = mailboxes.find((row) => row.email.trim().toLowerCase() === requestedSender);
        if (!mailbox) {
          // 等于账号主邮箱时不要求登记（旧前端只传账号地址也照样能发）；其它地址必须在池里
          if (requestedSender !== primarySender) {
            res.status(400).json({ message: "该发件邮箱不在你的发件邮箱池里，请先到个人设置登记" });
            return;
          }
        } else {
          if (!mailbox.enabled) {
            res.status(400).json({ message: "该发件邮箱已停用，请到个人设置启用或换一个邮箱" });
            return;
          }
          const dayStart = new Date();
          dayStart.setHours(0, 0, 0, 0);
          const sentToday = store.outboundEmailLogs.filter((log) =>
            log.ownerId === user.id
            && (log.senderEmail || "").trim().toLowerCase() === requestedSender
            && log.dispatchStatus !== "uncertain"
            && Date.parse(log.sentAt) >= dayStart.getTime()
          ).length;
          const dailyLimit = mailbox.dailyLimit || 50;
          if (sentToday >= dailyLimit) {
            res.status(400).json({ message: `该发件邮箱今日已发 ${sentToday} 封，达到单邮箱上限 ${dailyLimit}，请换一个邮箱或明天再发` });
            return;
          }
          sender = { ...user, ...senderMailboxOverrides(mailbox) };
        }
      }
      const readiness = developmentEmailReadiness(user, companyProfileForTeam(req.user!.teamId));
      if (!readiness.companyReady) {
        res.status(400).json({ message: "公司资料未完整，请联系管理员维护公司名称、主营产品和官网" });
        return;
      }
      let outreachEligibility;
      try {
        await store.reloadProspectQualificationTeam?.(req.user!.teamId);
        outreachEligibility = entity.prospect
          ? assertProspectEmailOutreachEligible(store, entity.prospect, body.to, new Date().toISOString())
          : assertCrmOutreachEligible(store, {
              target: entity.lead
                ? { entityType: "lead", entity: entity.lead }
                : { entityType: "customer", entity: entity.customer! },
              actorId: req.user!.id,
              channel: "email",
              recipient: body.to
            });
      } catch (error) {
        if (sendProspectQualificationError(res, error)) return;
        throw error;
      }
      const requestId = body.requestId || requestCorrelationId(req);
      let dispatch: Awaited<ReturnType<typeof dispatchOutboundEmail>>;
      try {
        dispatch = await dispatchOutboundEmail(store, sender, {
          requestId,
          entityType: body.entityType === "prospect" ? "prospect_candidate" : body.entityType,
          entityId: body.entityId,
          to: outreachEligibility.recipient,
          subject: body.subject,
          body: body.body,
          source: "development_email_send"
        });
      } catch (error) {
        sendOutboundEmailFailure(res, error, sender);
        return;
      }
      const sentAt = dispatch.log.sentAt;
      user.lastDevelopmentEmailAt = sentAt;
      user.lastDevelopmentEmailTo = outreachEligibility.recipient;
      user.lastDevelopmentEmailSubject = body.subject;
      const touchpointRequestId = `send:${requestId}`;
      const replayedTouchpoint = store.prospectTouchpoints.some((item) =>
        item.ownerId === user.id && item.requestId === touchpointRequestId
      );
      recordCrmEmailTouchpoint(store, dispatch.log, {
        eventType: "send",
        direction: "outbound",
        occurredAt: sentAt,
        subject: body.subject,
        content: body.body,
        requestId: touchpointRequestId
      });
      if (entity.lead && !replayedTouchpoint) {
        store.leadActivities.unshift({
          id: `la_${Date.now()}`,
          leadId: entity.lead.id,
          type: "email",
          content: `开发信发送：${body.subject}`,
          operatorId: req.user!.id,
          nextFollowAt: body.nextFollowAt,
          createdAt: sentAt
        });
        entity.lead.lastActivityAt = "刚刚";
        if (body.nextFollowAt) entity.lead.nextFollowAt = body.nextFollowAt;
      } else if (entity.customer && !replayedTouchpoint) {
        store.customerActivities.unshift({
          id: `ca_${Date.now()}`,
          customerId: entity.customer.id,
          type: "email",
          content: `开发信发送：${body.subject}`,
          operatorId: req.user!.id,
          nextReminder: body.nextFollowAt,
          createdAt: sentAt
        });
        if (body.nextFollowAt) entity.customer.nextReminder = body.nextFollowAt;
      }
      await store.persist();
      res.json({
        sent: { to: outreachEligibility.recipient, subject: body.subject, sentAt, messageId: dispatch.log.messageId, replayed: dispatch.replayed, simulated: ["test", "e2e"].includes(process.env.NODE_ENV || "") },
        user: accountUser(user)
      });
    }));
}
