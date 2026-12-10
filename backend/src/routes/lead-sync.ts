/**
 * 线索同步路由：配置读写、派单、历史查询。
 *
 * 与「搜客」的区别：搜客产出的是候选清单（website_opportunities），
 * 这里直接把结果落成线索（leads），供业务员立即跟进。
 */
import type { Express } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { AI_ENGINE_ADAPTERS } from "../ai-engine-settings.js";
import { asyncRoute, runEngineCliJob, engineJobRepositoryOrNull, settleEngineCliJobIfDone } from "../server-core.js";
import {
  buildLeadSyncPrompt,
  getLeadSyncRepository,
  ingestLeadSyncLeads,
  LEAD_SYNC_DEFAULT_SETTINGS,
  normalizeLeadSyncLeads,
  type LeadSyncSettings
} from "../lead-sync.js";
import { getStore } from "../store.js";
import type { SessionUser } from "../types.js";

const settingsSchema = z.object({
  skillName: z.string().trim().min(1).max(120),
  adapter: z.enum(AI_ENGINE_ADAPTERS as [string, ...string[]]).catch("").default(""),
  sourceLabel: z.string().trim().max(80).default("Skill 同步"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  runnerId: z.string().trim().max(80).default("")
});

function settingsView(settings: LeadSyncSettings) {
  return {
    skillName: settings.skillName,
    adapter: settings.adapter,
    sourceLabel: settings.sourceLabel,
    limit: settings.limitCount,
    runnerId: settings.runnerId,
    updatedAt: settings.updatedAt
  };
}

function emptySettings(user: SessionUser): LeadSyncSettings {
  return { teamId: user.teamId, updatedBy: "", updatedAt: "", ...LEAD_SYNC_DEFAULT_SETTINGS };
}

function jobSummary(job: { id: string; status: string; adapter: string; engine: string; createdAt: string; finishedAt: string; resultJson: string; errorMessage: string; requestJson: string }) {
  let summary: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(job.resultJson || "{}") as Record<string, unknown>;
    summary = (parsed.leadSync as Record<string, unknown> | undefined) || {};
  } catch {
    summary = {};
  }
  let request: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(job.requestJson || "{}") as Record<string, unknown>;
    request = (parsed.query as Record<string, unknown> | undefined) || {};
  } catch {
    request = {};
  }
  return {
    id: job.id,
    status: job.status,
    adapter: job.adapter,
    engine: job.engine,
    skillName: String(request.skillName || ""),
    sourceLabel: String(request.sourceLabel || ""),
    synced: Number(summary.synced || 0),
    duplicates: Number(summary.duplicates || 0),
    skipped: Number(summary.skipped || 0),
    notes: String(summary.notes || ""),
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt
  };
}

export function registerLeadSyncRoutes(app: Express) {
  app.get("/api/lead-sync/settings", requireAuth, asyncRoute(async (req, res) => {
    const repository = getLeadSyncRepository();
    if (!repository) {
      res.status(503).json({ message: "线索同步需要 MySQL 持久化档位" });
      return;
    }
    const settings = await repository.get(req.user!.teamId);
    res.json({ settings: settingsView(settings || emptySettings(req.user!)), saved: Boolean(settings) });
  }));

  app.put("/api/lead-sync/settings", requireAuth, asyncRoute(async (req, res) => {
    const repository = getLeadSyncRepository();
    if (!repository) {
      res.status(503).json({ message: "线索同步需要 MySQL 持久化档位" });
      return;
    }
    const body = settingsSchema.parse(req.body);
    const settings: LeadSyncSettings = {
      teamId: req.user!.teamId,
      skillName: body.skillName,
      adapter: body.adapter,
      sourceLabel: body.sourceLabel || "Skill 同步",
      limitCount: body.limit,
      runnerId: body.runnerId,
      updatedBy: req.user!.id,
      updatedAt: new Date().toISOString()
    };
    await repository.save(settings);
    res.json({ settings: settingsView(settings), saved: true });
  }));

  app.post("/api/lead-sync/run", requireAuth, asyncRoute(async (req, res) => {
    const repository = getLeadSyncRepository();
    if (!repository) {
      res.status(503).json({ message: "线索同步需要 MySQL 持久化档位" });
      return;
    }
    const saved = await repository.get(req.user!.teamId);
    const base = saved || emptySettings(req.user!);
    const body = settingsSchema.partial({ skillName: true }).parse(req.body || {});
    const skillName = String(body.skillName || base.skillName || "").trim();
    if (!skillName) {
      res.status(400).json({ message: "请先填写 Skill 同步名称" });
      return;
    }
    const sourceLabel = String(body.sourceLabel || base.sourceLabel || "Skill 同步");
    const limit = Number(body.limit || base.limitCount || 50);
    const adapter = String(body.adapter ?? base.adapter ?? "");
    const runnerId = String(body.runnerId ?? base.runnerId ?? "");
    const requestQuery = { skillName, sourceLabel, limit, adapter };

    const result = await runEngineCliJob(req.user!, {
      kind: "search",
      entityType: "lead-sync",
      entityId: `lead_sync_${Date.now()}`,
      request: { query: requestQuery, skeleton: { skillName, sourceLabel, limit } },
      prompt: buildLeadSyncPrompt({ skillName, sourceLabel, limit, crmBaseUrl: "http://127.0.0.1:4188" }),
      adapter: adapter || undefined,
      runnerId: runnerId || undefined,
      waitMs: 5_000
    });
    if (result.pending) {
      res.status(202).json({ pending: true, engineJob: result.engineJob, message: `任务已派给 ${result.runnerName}` });
      return;
    }
    res.json({ pending: false, ...result.payload });
  }));

  app.get("/api/lead-sync/runs", requireAuth, asyncRoute(async (req, res) => {
    const repository = engineJobRepositoryOrNull();
    if (!repository) {
      res.json({ runs: [] });
      return;
    }
    const scoped = async () => (await repository.list(req.user!.teamId, req.user!.id, "search", 40))
      .filter((job) => job.entityType === "lead-sync")
      .slice(0, 10);
    let jobs = await scoped();
    // 列表页也要立刻反映终态：有人在看的时候不等后台清扫器（最长 5 分钟）
    const settled = await Promise.all(jobs
      .filter((job) => job.status === "running")
      .map((job) => settleEngineCliJobIfDone(req.user!, job)));
    if (settled.some(Boolean)) jobs = await scoped();
    res.json({ runs: jobs.map(jobSummary) });
  }));

  app.get("/api/lead-sync/runs/:id", requireAuth, asyncRoute(async (req, res) => {
    const repository = engineJobRepositoryOrNull();
    if (!repository) {
      res.status(503).json({ message: "线索同步需要 MySQL 持久化档位" });
      return;
    }
    let job = await repository.get(req.params.id);
    if (!job || job.entityType !== "lead-sync" || job.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "同步任务不存在或无权访问" });
      return;
    }
    // 轮询是前台唯一的心跳：本轮刚好跑到终态就当场收尾入库，别让用户等到清扫器
    if (job.status === "running" && await settleEngineCliJobIfDone(req.user!, job)) {
      job = (await repository.get(req.params.id)) || job;
    }
    let leadSync: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(job.resultJson || "{}") as Record<string, unknown>;
      leadSync = (parsed.leadSync as Record<string, unknown> | undefined) || null;
    } catch {
      leadSync = null;
    }
    res.json({ run: jobSummary(job), leadSync });
  }));

  /**
   * 兜底补写：作业已成功但结果当时没落库（例如旧版本作业）。
   * 幂等：靠 externalId / leadStableId，重复调用不会产生重复线索。
   */
  app.post("/api/lead-sync/runs/:id/import", requireAuth, asyncRoute(async (req, res) => {
    const repository = engineJobRepositoryOrNull();
    if (!repository) {
      res.status(503).json({ message: "线索同步需要 MySQL 持久化档位" });
      return;
    }
    const job = await repository.get(req.params.id);
    if (!job || job.entityType !== "lead-sync" || job.teamId !== req.user!.teamId) {
      res.status(404).json({ message: "同步任务不存在或无权访问" });
      return;
    }
    const parsed = JSON.parse(job.resultJson || "{}") as Record<string, unknown>;
    if (parsed.leadSync) {
      res.json({ leadSync: parsed.leadSync, duplicate: true });
      return;
    }
    const settings = { sourceLabel: "Skill 同步", skillName: "" };
    const leads = normalizeLeadSyncLeads(parsed);
    const result = ingestLeadSyncLeads(req.user!, leads, settings);
    await getStore().persist();
    res.json({ leadSync: result, duplicate: false });
  }));
}
