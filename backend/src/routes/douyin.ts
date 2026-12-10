/**
 * 抖音工作台路由。
 *
 * 职责边界（故意切得很薄）：
 * - 这里只做「鉴权 → 校验入参 → 调 douyin-service → 翻译错误」；
 * - 任何 CLI 调用、三段式闸门、外发动作都在 ../douyin/douyin-service.ts，
 *   因为 batch_reply 任务执行器必须与单条 approve 走同一段代码，
 *   两处各写一遍的结果就是重复发评论。
 *
 * 权限：
 * - read    → social.douyin.read（能进视图、能看数据）
 * - reply   → social.douyin.reply（写规则、出稿、发回复）
 * - publish → social.douyin.publish（发布作品）
 * 高危动作由服务端二次校验，前端置灰只是体验，不是门禁。
 */
import type { Express } from "express";
import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute, createLeadFromSource } from "../server-core.js";
import { getStore } from "../store.js";
import {
  DouyinCliFailure,
  assertPublishablePath,
  douyinFailureStatus,
  isDouyinModuleEnabled,
  runDouyinCli as runCli
} from "../douyin/douyin-cli.js";
import { getDouyinRepository, type MysqlDouyinRepository } from "../douyin/douyin-repository.js";
import { ensureJobRunner, scoreCommentIntent } from "../douyin/douyin-job-runner.js";
import {
  approveDraft,
  assertPublishPayload,
  beginAuth,
  buildAttributionLink,
  cliHealth,
  completeAuth,
  generateDrafts,
  logoutAuth,
  syncComments,
  syncProfile,
  syncVideos,
  type CliContext,
  type PublishPayload
} from "../douyin/douyin-service.js";
import type { DouyinAccountRow, DouyinReplyRuleRow, DouyinVideoRow } from "../douyin/douyin-types.js";

// ---------------------------------------------------------------------------
// 通用：限流 / 仓库 / 上下文 / 错误翻译
// ---------------------------------------------------------------------------

const douyinLimiter = rateLimit({
  windowMs: 60 * 1000,
  // CLI 是全局串行队列：不限流的话狂点「同步」会把队列堆到几分钟之后
  limit: process.env.NODE_ENV === "test" ? 10_000 : 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { code: "rate_limited", message: "抖音接口请求过于频繁，请稍后再试" }
});

function repositoryOr503(res: express.Response): MysqlDouyinRepository | null {
  if (!isDouyinModuleEnabled()) {
    res.status(503).json({ code: "module_disabled", message: "抖音模块已停用（DOUYIN_CLI_ENABLED=0）" });
    return null;
  }
  const repository = getDouyinRepository();
  if (!repository) {
    res.status(503).json({ code: "storage_unavailable", message: "抖音模块未启用（当前存储不支持）" });
    return null;
  }
  return repository;
}

function cliConfigDir(): string {
  return (process.env.DOUYIN_OPEN_CLI_CONFIG_DIR || "").trim();
}

async function contextFor(
  repository: MysqlDouyinRepository,
  teamId: string,
  actorId: string
): Promise<CliContext> {
  const account = await repository.ensureAccount(teamId, actorId, cliConfigDir());
  return { repository, account, teamId, actorId };
}

function sendDouyinError(res: express.Response, error: unknown): void {
  const mapped = douyinFailureStatus(error);
  res.status(mapped.status).json({ code: mapped.code, message: mapped.message });
}

function requirePermission(permission: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!hasIamPermission(req.user!, permission)) {
      res.status(403).json({ code: "permission_denied", message: "当前账号无此操作权限" });
      return;
    }
    next();
  };
}

const canRead = requirePermission("social.douyin.read");
const canReply = requirePermission("social.douyin.reply");
const canPublish = requirePermission("social.douyin.publish");

function accountSnapshot(account: DouyinAccountRow | null) {
  return {
    nickname: account?.nickname || "",
    avatarUrl: account?.avatarUrl || "",
    followers: account?.followerCount || 0,
    landingDomain: account?.landingDomain || ""
  };
}

function videoView(
  video: DouyinVideoRow,
  attribution: Map<string, { leads: number; deals: number; amount: number }>,
  metrics: Map<string, { playCount: number; finishRate: number; avgDuration: number }>
) {
  const attr = attribution.get(video.itemId);
  const metric = metrics.get(video.itemId);
  const interactions = video.diggCount + video.commentCount + video.collectCount + video.shareCount;
  return {
    itemId: video.itemId,
    title: video.title,
    coverUrl: video.coverUrl,
    shareUrl: video.shareUrl,
    mediaType: video.mediaType,
    publishedAt: video.publishedAt ? video.publishedAt.toISOString() : null,
    digg: video.diggCount,
    comment: video.commentCount,
    collect: video.collectCount,
    share: video.shareCount,
    interactions,
    // 播放层永远来自手工导入；null 就是"平台没给、我们也不猜"
    playCount: metric ? metric.playCount : video.playCount,
    finishRate: metric ? metric.finishRate : null,
    // 互动率 = 互动数 / 播放数；播放数缺失时为 null（不给假比值）
    engagementRate: metric && metric.playCount > 0 ? Math.round((interactions / metric.playCount) * 10000) / 10000 : null,
    leads: attr ? attr.leads : 0,
    deals: attr ? attr.deals : 0,
    amount: attr ? attr.amount : 0
  };
}

// ---------------------------------------------------------------------------
// 注册
// ---------------------------------------------------------------------------

export function registerDouyinRoutes(app: Express) {
  // -------------------------------------------------------------------------
  // 概览 / 监控 / 健康
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/overview",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const teamId = req.user!.teamId;
      const account = await repository.getAccount(teamId);
      const [videos, pendingDrafts, unrepliedComments, sentToday, trend, allVideos, summary, metrics, health] =
        await Promise.all([
          repository.countVideos(teamId),
          repository.countPendingDrafts(teamId),
          repository.countUnrepliedComments(teamId),
          repository.countSentToday(teamId, ""),
          repository.interactionTrend(teamId, 30),
          repository.listVideos(teamId, { limit: 200 }),
          repository.attributionSummary(teamId),
          repository.metricsByItem(teamId),
          cliHealth()
        ]);
      const attrMap = await repository.attributeLeads(teamId, allVideos.map((video) => video.itemId));
      const interactions7d = trend.slice(-7).reduce((total, day) => total + day.digg + day.comment + day.collect, 0);
      void metrics;
      res.json({
        account: { ...accountSnapshot(account), videos },
        auth: {
          status: account?.authStatus ?? "unknown",
          expiresAt: account?.authExpiresAt ? account.authExpiresAt.toISOString() : null,
          scopeCount: account?.grantedScopes.length ?? 0
        },
        kpi: { interactions7d, pendingDrafts, unrepliedComments, sentToday },
        trend,
        attribution: { ...summary, coveredLeadCount: attrMap.size },
        permissions: {
          canReply: hasIamPermission(req.user!, "social.douyin.reply"),
          canPublish: hasIamPermission(req.user!, "social.douyin.publish")
        },
        lastSyncAt: allVideos[0]?.fetchedAt?.toISOString() ?? null,
        cli: { installed: health.installed, version: health.version }
      });
    })
  );

  app.get(
    "/api/douyin/monitor",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const snapshot = await repository.monitorSnapshot(req.user!.teamId);
      const health = await cliHealth();
      res.json({
        authStatus: snapshot.authStatus,
        authExpiresAt: snapshot.authExpiresAt ? snapshot.authExpiresAt.toISOString() : null,
        secondsLeft: snapshot.secondsLeft,
        account: snapshot.account,
        counts: snapshot.counts,
        cli: { installed: health.installed, version: health.version, recentFailureRate: snapshot.cli.recentFailureRate },
        refreshedAt: snapshot.refreshedAt.toISOString()
      });
    })
  );

  app.get(
    "/api/douyin/health",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = getDouyinRepository();
      const health = await cliHealth();
      const failureRate = repository ? await repository.recentFailureRate(req.user!.teamId) : 0;
      if (!health.installed) {
        res.status(503).json({
          code: "cli_not_installed",
          message: "未检测到抖音 CLI。请安装 douyin-open-cli 后重试（macOS / Linux：官方 install.sh）",
          install: {
            hint: "安装后无需重启后端，30 秒内自动识别",
            env: "也可以用 DOUYIN_CLI_BIN 指定二进制绝对路径"
          },
          cli: { installed: false, version: "", recentFailureRate: failureRate }
        });
        return;
      }
      res.json({
        ok: true,
        cli: {
          installed: true,
          version: health.version,
          binary: health.binary,
          recentFailureRate: failureRate
        },
        moduleEnabled: isDouyinModuleEnabled(),
        configDir: cliConfigDir() || "默认（与其它 profile 共用登录态，建议隔离）"
      });
    })
  );

  // -------------------------------------------------------------------------
  // 账号与授权
  // -------------------------------------------------------------------------

  app.post(
    "/api/douyin/auth/begin",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const session = await beginAuth(context);
        res.json(session);
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.post(
    "/api/douyin/auth/complete",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ sessionId: z.string().trim().min(1).max(64) }).parse(req.body);
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const result = await completeAuth(context, body.sessionId);
        res.json({
          authStatus: result.authStatus,
          expiresAt: result.expiresAt ? result.expiresAt.toISOString() : null
        });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.post(
    "/api/douyin/auth/logout",
    requireAuth,
    canReply,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        await logoutAuth(context);
        res.json({ ok: true, authStatus: "unknown" });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.patch(
    "/api/douyin/account",
    requireAuth,
    canReply,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({
          landingDomain: z.string().trim().max(255).optional(),
          refreshProfile: z.boolean().optional()
        })
        .parse(req.body);
      if (body.landingDomain !== undefined) {
        // 只收域名，不收带路径的完整 URL：拼接逻辑在 buildAttributionLink 里统一
        const cleaned = body.landingDomain.replace(/^https?:\/\//u, "").replace(/\/+$/u, "");
        await repository.setLandingDomain(req.user!.teamId, cleaned);
      }
      if (body.refreshProfile) {
        try {
          const context = await contextFor(repository, req.user!.teamId, req.user!.id);
          await syncProfile(context);
        } catch (error) {
          // 拉资料失败不该让"保存落地页"这个动作也失败：单独回报
          const mapped = douyinFailureStatus(error);
          const account = await repository.getAccount(req.user!.teamId);
          res.json({ ok: true, account: accountSnapshot(account), profileError: mapped.message });
          return;
        }
      }
      const account = await repository.getAccount(req.user!.teamId);
      res.json({ ok: true, account: accountSnapshot(account) });
    })
  );

  // -------------------------------------------------------------------------
  // 作品
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/videos",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const teamId = req.user!.teamId;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 30));
      const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
      if (req.query.refresh === "1") {
        try {
          const context = await contextFor(repository, teamId, req.user!.id);
          await syncVideos(context, 30);
        } catch (error) {
          // 刷新失败仍返回缓存：用户要的是"看到上次数据"，不是白屏
          const mapped = douyinFailureStatus(error);
          const [videos, attribution, metrics] = await Promise.all([
            repository.listVideos(teamId, { limit, cursor }),
            repository.attributeLeads(teamId, []),
            repository.metricsByItem(teamId)
          ]);
          res.json({
            items: videos.map((video) => videoView(video, attribution, metrics)),
            nextCursor: videos.length === limit ? "" : null,
            refreshError: mapped.message
          });
          return;
        }
      }
      const videos = await repository.listVideos(teamId, { limit, cursor });
      const [attribution, metrics] = await Promise.all([
        repository.attributeLeads(teamId, videos.map((video) => video.itemId)),
        repository.metricsByItem(teamId)
      ]);
      res.json({
        items: videos.map((video) => videoView(video, attribution, metrics)),
        nextCursor: videos.length === limit ? lastCursor(videos) : null
      });
    })
  );

  app.post(
    "/api/douyin/videos/sync",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const result = await syncVideos(context, 30);
        await syncProfile(context).catch(() => undefined);
        res.json({ ok: true, ...result });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.get(
    "/api/douyin/videos/:itemId",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const teamId = req.user!.teamId;
      const itemId = String(req.params.itemId || "");
      const video = await repository.getVideo(teamId, itemId);
      if (!video) {
        res.status(404).json({ code: "video_not_found", message: "作品不存在，请先同步作品列表" });
        return;
      }
      const [attribution, metrics, comments] = await Promise.all([
        repository.attributeLeads(teamId, [itemId]),
        repository.metricsByItem(teamId),
        repository.countTopComments(teamId, itemId, 5)
      ]);
      res.json({
        item: videoView(video, attribution, metrics),
        topComments: comments.map((comment) => ({
          commentId: comment.commentId,
          authorName: comment.authorName,
          text: comment.text,
          likeCount: comment.likeCount,
          intentLabel: comment.intentLabel,
          replied: Boolean(comment.repliedAt)
        }))
      });
    })
  );

  // -------------------------------------------------------------------------
  // 评论
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/comments",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
      const items = await repository.listComments(req.user!.teamId, {
        videoItemId: typeof req.query.videoItemId === "string" ? req.query.videoItemId : undefined,
        intentLabel: typeof req.query.intentLabel === "string" ? req.query.intentLabel : undefined,
        limit,
        cursor: typeof req.query.cursor === "string" ? req.query.cursor : undefined
      });
      res.json({
        items: items.map((comment) => ({
          commentId: comment.commentId,
          videoItemId: comment.videoItemId,
          parentId: comment.parentId,
          authorName: comment.authorName,
          text: comment.text,
          likeCount: comment.likeCount,
          replyCount: comment.replyCount,
          publishedAt: comment.publishedAt ? comment.publishedAt.toISOString() : null,
          intentScore: comment.intentScore,
          intentLabel: comment.intentLabel,
          replied: Boolean(comment.repliedAt),
          convertedLeadId: comment.convertedLeadId
        })),
        nextCursor: items.length === limit ? lastCommentCursor(items) : null
      });
    })
  );

  app.post(
    "/api/douyin/comments/sync",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ videoItemId: z.string().trim().min(1).max(120) }).parse(req.body);
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const result = await syncComments(context, body.videoItemId, 50);
        res.json({ ok: true, ...result });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  // -------------------------------------------------------------------------
  // 回复规则
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/reply/rules",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const rules = await repository.listRules(req.user!.teamId);
      res.json({
        items: rules.map((rule) => ({
          id: rule.id,
          name: rule.name,
          enabled: rule.enabled,
          matchType: rule.matchType,
          matchValue: rule.matchValue,
          template: rule.template,
          mode: rule.mode,
          dailyLimit: rule.dailyLimit,
          lastRunAt: rule.lastRunAt ? rule.lastRunAt.toISOString() : null
        }))
      });
    })
  );

  app.post(
    "/api/douyin/reply/rules",
    requireAuth,
    canReply,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({
          name: z.string().trim().min(1).max(120),
          matchType: z.enum(["keyword", "regex", "ai_intent"]).default("keyword"),
          matchValue: z.string().trim().min(1).max(2000),
          template: z.string().trim().min(1).max(2000),
          dailyLimit: z.number().int().min(1).max(200).default(20)
        })
        .parse(req.body);
      const account = await repository.ensureAccount(req.user!.teamId, req.user!.id, cliConfigDir());
      const rule: DouyinReplyRuleRow = {
        id: `dyr_${Math.random().toString(36).slice(2, 12)}`,
        accountId: account.id,
        teamId: req.user!.teamId,
        name: body.name,
        enabled: true,
        matchType: body.matchType,
        matchValue: body.matchValue,
        template: body.template,
        mode: "draft",
        dailyLimit: body.dailyLimit,
        lastRunAt: null,
        createdAt: new Date()
      };
      await repository.insertRule(rule);
      res.status(201).json({ ok: true, rule: { ...rule, lastRunAt: null } });
    })
  );

  app.patch(
    "/api/douyin/reply/rules/:id",
    requireAuth,
    canReply,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({
          name: z.string().trim().min(1).max(120).optional(),
          enabled: z.boolean().optional(),
          matchValue: z.string().trim().max(2000).optional(),
          template: z.string().trim().max(2000).optional(),
          dailyLimit: z.number().int().min(1).max(200).optional()
        })
        .parse(req.body);
      const rule = await repository.getRule(req.user!.teamId, String(req.params.id || ""));
      if (!rule) {
        res.status(404).json({ code: "rule_not_found", message: "规则不存在" });
        return;
      }
      await repository.patchRule(req.user!.teamId, rule.id, body);
      res.json({ ok: true });
    })
  );

  app.delete(
    "/api/douyin/reply/rules/:id",
    requireAuth,
    canReply,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const rule = await repository.getRule(req.user!.teamId, String(req.params.id || ""));
      if (!rule) {
        res.status(404).json({ code: "rule_not_found", message: "规则不存在" });
        return;
      }
      await repository.deleteRule(req.user!.teamId, rule.id);
      res.json({ ok: true });
    })
  );

  // -------------------------------------------------------------------------
  // 草稿：出稿 / 列表 / 单条确认 / 拒绝 / 批量确认
  // -------------------------------------------------------------------------

  app.post(
    "/api/douyin/reply/drafts/generate",
    requireAuth,
    canReply,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ ruleId: z.string().trim().max(64).optional() }).parse(req.body ?? {});
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const result = await generateDrafts(context, { ruleId: body.ruleId, limit: 100 });
        // 明确回一句"没有发送任何内容"：这个动作的语义边界必须写在响应里，不能只写在文档里
        res.json({ ok: true, ...result, sent: 0, note: "只生成草稿，未发送任何内容" });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.get(
    "/api/douyin/reply/drafts",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
      const status = typeof req.query.status === "string" && req.query.status ? req.query.status : "";
      const drafts = status
        ? await repository.listDrafts(req.user!.teamId, status, limit)
        : await repository.listPendingDrafts(req.user!.teamId, limit);
      res.json({
        items: drafts.map((draft) => ({
          id: draft.id,
          ruleId: draft.ruleId,
          commentId: draft.commentId,
          videoItemId: draft.videoItemId,
          text: draft.draftText,
          status: draft.status,
          draftSeq: draft.draftSeq,
          dryRunOk: draft.dryRunOk,
          approvedBy: draft.approvedBy,
          sentAt: draft.sentAt ? draft.sentAt.toISOString() : null,
          errorText: draft.errorText,
          createdAt: draft.createdAt.toISOString()
        }))
      });
    })
  );

  app.post(
    "/api/douyin/reply/drafts/:id/approve",
    requireAuth,
    canReply,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const outcome = await approveDraft(context, String(req.params.id || ""));
        if (!outcome.ok) {
          res.status(outcome.code === "draft_not_found" ? 404 : 409).json({ code: outcome.code, message: outcome.message });
          return;
        }
        res.json(outcome);
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.post(
    "/api/douyin/reply/drafts/:id/reject",
    requireAuth,
    canReply,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ reason: z.string().trim().min(2).max(200) }).parse(req.body);
      const draft = await repository.getDraft(req.user!.teamId, String(req.params.id || ""));
      if (!draft) {
        res.status(404).json({ code: "draft_not_found", message: "草稿不存在" });
        return;
      }
      if (draft.status === "sent") {
        res.status(409).json({ code: "draft_already_sent", message: "该草稿已发送，不能拒绝" });
        return;
      }
      await repository.patchDraft(req.user!.teamId, draft.id, {
        status: "rejected",
        errorText: body.reason.slice(0, 480)
      });
      res.json({ ok: true });
    })
  );

  app.post(
    "/api/douyin/reply/drafts/batch-approve",
    requireAuth,
    canReply,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50) }).parse(req.body);
      // 批量确认 = N 条串行外发（约 80~200 秒），必须任务化：
      // 同步跑会被 nginx 的 60 秒超时切断，用户会得到"失败"但服务端已发了一半。
      const account = await repository.ensureAccount(req.user!.teamId, req.user!.id, cliConfigDir());
      const now = new Date();
      const jobId = `dyj_${Math.random().toString(36).slice(2, 12)}`;
      await repository.insertJob({
        id: jobId,
        accountId: account.id,
        teamId: req.user!.teamId,
        kind: "batch_reply",
        status: "pending",
        stage: "queued",
        progress: 0,
        payloadJson: JSON.stringify({ ids: body.ids }),
        resultJson: "",
        errorText: "",
        createdBy: req.user!.id,
        createdAt: now,
        updatedAt: now
      });
      ensureJobRunner();
      res.status(202).json({ taskId: jobId, status: "pending", stage: "queued", progress: 0, count: body.ids.length });
    })
  );

  // -------------------------------------------------------------------------
  // 发布
  // -------------------------------------------------------------------------

  app.post(
    "/api/douyin/publish/preflight",
    requireAuth,
    canPublish,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z.object({ localPath: z.string().trim().min(1).max(1024) }).parse(req.body);
      const account = await repository.getAccount(req.user!.teamId);
      try {
        const resolved = assertPublishablePath(body.localPath);
        res.json({
          ok: true,
          resolvedPath: resolved,
          // 没有落地页域名时，发布出来的作品无法归因 —— 这里必须先说清楚，不能等上线后发现是 0
          attribution: {
            ready: Boolean(account?.landingDomain),
            landingDomain: account?.landingDomain || "",
            hint: account?.landingDomain
              ? "发布后会在作品说明里带上 gj_dy 归因参数"
              : "未配置落地页域名 → 该作品的「带来询盘」将显示 —，无法统计"
          }
        });
      } catch (error) {
        res.status(400).json({ code: "invalid_path", message: error instanceof Error ? error.message : "路径校验失败" });
      }
    })
  );

  app.post(
    "/api/douyin/publish/tasks",
    requireAuth,
    canPublish,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({
          localPath: z.string().trim().min(1).max(1024),
          title: z.string().trim().min(1).max(255),
          coverPath: z.string().trim().max(1024).optional(),
          coverImageId: z.string().trim().max(120).optional(),
          topics: z.array(z.string().trim().max(40)).max(10).optional()
        })
        .parse(req.body);
      const payload: PublishPayload = {
        localPath: body.localPath,
        title: body.title,
        ...(body.coverPath ? { coverPath: body.coverPath } : {}),
        ...(body.coverImageId ? { coverImageId: body.coverImageId } : {}),
        ...(body.topics ? { topics: body.topics } : {})
      };
      let resolved: string;
      try {
        resolved = assertPublishPayload(payload);
      } catch (error) {
        res.status(400).json({ code: "invalid_payload", message: error instanceof Error ? error.message : "参数校验失败" });
        return;
      }
      const account = await repository.ensureAccount(req.user!.teamId, req.user!.id, cliConfigDir());
      const now = new Date();
      const jobId = `dyj_${Math.random().toString(36).slice(2, 12)}`;
      await repository.insertJob({
        id: jobId,
        accountId: account.id,
        teamId: req.user!.teamId,
        kind: "publish",
        status: "pending",
        stage: "queued",
        progress: 0,
        payloadJson: JSON.stringify({ ...payload, localPath: resolved }),
        resultJson: "",
        errorText: "",
        createdBy: req.user!.id,
        createdAt: now,
        updatedAt: now
      });
      res.status(201).json({
        taskId: jobId,
        status: "pending",
        stage: "queued",
        progress: 0,
        attributionLinkHint: buildAttributionLink(account.landingDomain, "<itemId>") || ""
      });
    })
  );

  app.post(
    "/api/douyin/publish/tasks/:id/approve",
    requireAuth,
    canPublish,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const job = await repository.getJob(req.user!.teamId, String(req.params.id || ""));
      if (!job || job.kind !== "publish") {
        res.status(404).json({ code: "job_not_found", message: "发布任务不存在" });
        return;
      }
      if (job.status === "running") {
        res.status(409).json({ code: "job_running", message: "任务正在执行中" });
        return;
      }
      if (job.status === "succeeded") {
        res.status(409).json({ code: "job_succeeded", message: "该任务已完成，不重复发布" });
        return;
      }
      await repository.patchJob(job.id, { status: "pending", errorText: "" });
      ensureJobRunner();
      res.status(202).json({ taskId: job.id, status: "pending", stage: "queued", progress: job.progress });
    })
  );

  // -------------------------------------------------------------------------
  // 任务进度（三种 kind 共用）
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/jobs/:id",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const job = await repository.getJob(req.user!.teamId, String(req.params.id || ""));
      if (!job) {
        res.status(404).json({ code: "job_not_found", message: "任务不存在" });
        return;
      }
      res.json({
        id: job.id,
        kind: job.kind,
        status: job.status,
        stage: job.stage,
        progress: job.progress,
        errorText: job.errorText,
        result: job.resultJson ? safeJson(job.resultJson) : null,
        createdAt: job.createdAt.toISOString(),
        updatedAt: job.updatedAt.toISOString()
      });
    })
  );

  // -------------------------------------------------------------------------
  // 选题雷达（只读他人评论，绝不发言）
  // -------------------------------------------------------------------------

  app.get(
    "/api/douyin/radar/search",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const keyword = String(req.query.keyword || "").trim();
      if (!keyword) {
        res.status(400).json({ code: "keyword_required", message: "请输入搜索关键词" });
        return;
      }
      const sortType = String(req.query.sortType || "0");
      try {
        const context = await contextFor(repository, req.user!.teamId, req.user!.id);
        const payload = await runCli(
          ["search", "video", `--keyword=${keyword}`, "--sort-type", sortType, "--count", "20"],
          {
            configDir: context.account.cliConfigDir || undefined,
            teamId: context.teamId,
            actorId: context.actorId
          }
        );
        res.json({ ok: true, keyword, raw: payload as unknown });
      } catch (error) {
        sendDouyinError(res, error);
      }
    })
  );

  app.post(
    "/api/douyin/radar/scan",
    requireAuth,
    canRead,
    douyinLimiter,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({ videoItemIds: z.array(z.string().trim().min(1).max(120)).min(1).max(20) })
        .parse(req.body);
      const account = await repository.ensureAccount(req.user!.teamId, req.user!.id, cliConfigDir());
      const now = new Date();
      const jobId = `dyj_${Math.random().toString(36).slice(2, 12)}`;
      await repository.insertJob({
        id: jobId,
        accountId: account.id,
        teamId: req.user!.teamId,
        kind: "radar_scan",
        status: "pending",
        stage: "queued",
        progress: 0,
        payloadJson: JSON.stringify({ videoItemIds: body.videoItemIds }),
        resultJson: "",
        errorText: "",
        createdBy: req.user!.id,
        createdAt: now,
        updatedAt: now
      });
      ensureJobRunner();
      res.status(202).json({ taskId: jobId, status: "pending", stage: "queued", progress: 0 });
    })
  );

  app.post(
    "/api/douyin/radar/to-lead",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      // 提权检查：调用者可能只有 social.douyin.read，而写 leads 表是 lead.create 的权限。
      // 不显式校验 = 用低权限接口就能建线索。
      if (!hasIamPermission(req.user!, "lead.create")) {
        res.status(403).json({ code: "permission_denied", message: "无创建线索权限，无法把评论转为线索" });
        return;
      }
      const body = z.object({ commentId: z.string().trim().min(1).max(120) }).parse(req.body);
      const comment = await repository.getComment(req.user!.teamId, body.commentId);
      if (!comment) {
        res.status(404).json({ code: "comment_not_found", message: "评论不存在，请先同步评论" });
        return;
      }
      if (comment.convertedLeadId) {
        res.status(409).json({
          code: "already_converted",
          message: "该评论已转为线索",
          leadId: comment.convertedLeadId
        });
        return;
      }
      const intent = comment.intentScore === null ? scoreCommentIntent(comment.text) : null;
      if (intent) await repository.setIntent(req.user!.teamId, comment.commentId, intent.score, intent.label);
      const video = await repository.getVideo(req.user!.teamId, comment.videoItemId);
      const result = createLeadFromSource(req.user!, {
        company: `抖音@${comment.authorName || "匿名用户"}`,
        contact: comment.authorName || "",
        country: "",
        email: "",
        phone: "",
        wechat: "",
        source: "抖音",
        sourceType: "inbound",
        sourceChannel: "douyin",
        sourceCampaign: video?.title.slice(0, 60) || "",
        externalId: comment.commentId,
        sourceUrl: video?.shareUrl || "",
        intent: "中",
        stage: "新线索",
        estimatedAmount: 0,
        nextFollowAt: "",
        remark: `来自抖音评论：${(comment.text || "").slice(0, 200)}`,
        inquiryContent: comment.text || ""
      });
      await getStore().persist();
      await repository.linkLead(req.user!.teamId, comment.commentId, result.lead.id);
      res.status(result.duplicate ? 200 : 201).json({
        ok: true,
        leadId: result.lead.id,
        duplicate: result.duplicate,
        // 公司名是占位：评论里没有工商名称，不许编造
        note: "公司名使用「抖音@昵称」占位，需人工核实后再补全"
      });
    })
  );

  // -------------------------------------------------------------------------
  // 播放层指标导入（唯一补播放量的入口）
  // -------------------------------------------------------------------------

  app.post(
    "/api/douyin/metrics/import",
    requireAuth,
    canRead,
    asyncRoute(async (req, res) => {
      const repository = repositoryOr503(res);
      if (!repository) return;
      const body = z
        .object({
          periodStart: z.string().max(20),
          periodEnd: z.string().max(20),
          rows: z
            .array(
              z.object({
                itemId: z.string().trim().min(1).max(120),
                playCount: z.number().int().min(0),
                finishRate: z.number().min(0).max(1).default(0),
                avgDuration: z.number().min(0).default(0)
              })
            )
            .min(1)
            .max(2000)
        })
        .parse(req.body);
      const account = await repository.ensureAccount(req.user!.teamId, req.user!.id, cliConfigDir());
      await repository.insertMetricsImport({
        id: `dym_${Math.random().toString(36).slice(2, 12)}`,
        accountId: account.id,
        teamId: req.user!.teamId,
        periodStart: body.periodStart.slice(0, 10),
        periodEnd: body.periodEnd.slice(0, 10),
        source: "creator_center_csv",
        rowsJson: JSON.stringify(body.rows),
        importedBy: req.user!.id,
        importedAt: new Date()
      });
      await repository.applyPlayCounts(
        req.user!.teamId,
        body.rows.map((row) => ({ itemId: row.itemId, playCount: row.playCount }))
      );
      res.json({ ok: true, imported: body.rows.length });
    })
  );
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

function lastCursor(videos: Array<{ publishedAt: Date | null; id: string }>): string {
  const last = videos[videos.length - 1];
  return Buffer.from(JSON.stringify([last.publishedAt ? last.publishedAt.toISOString() : "", last.id]), "utf8").toString(
    "base64url"
  );
}

function lastCommentCursor(comments: Array<{ publishedAt: Date | null; id: string }>): string {
  return lastCursor(comments);
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
