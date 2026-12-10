/**
 * 线索回复监测路由（/api/lead-replies）。
 *
 * 只读为主：查某条线索收到的回复、查我名下最近的回复、手动触发一次扫描。
 * 真正的采集由 lead-reply.ts 的后台轮询 + WhatsApp 入站回调驱动，
 * 这里的手动扫描只是给「我现在就想看一眼」留的入口。
 */
import type { Express } from "express";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../auth.js";
import {
  LEAD_REPLY_LOOKBACK_DAYS,
  LEAD_REPLY_POLL_MS,
  getLeadReplyRepository,
  lastLeadReplyScan,
  scanLeadRepliesNow
} from "../lead-reply.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";

export function registerLeadReplyRoutes(app: Express) {
  app.get("/api/lead-replies", requireAuth, asyncRoute(async (req, res) => {
    const query = z.object({
      leadId: z.string().trim().min(1),
      limit: z.coerce.number().int().min(1).max(100).optional().default(30)
    }).parse(req.query || {});
    const repository = getLeadReplyRepository();
    if (!repository) { res.status(503).json({ message: "线索回复监测需要 MySQL 持久化档位" }); return; }
    const lead = getStore().leads.find((item) => item.id === query.leadId);
    if (!lead || !canSeeOwner(req.user!, lead.ownerId, lead.teamId)) {
      res.status(404).json({ message: "线索不存在或无权访问" });
      return;
    }
    const replies = await repository.listForLead(lead.id, query.limit);
    res.json({
      leadId: lead.id,
      replies,
      summary: {
        count: replies.length,
        lastAt: replies[0]?.occurredAt || "",
        channels: [...new Set(replies.map((item) => item.channel))]
      },
      monitor: {
        lookbackDays: LEAD_REPLY_LOOKBACK_DAYS,
        pollSeconds: Math.round(LEAD_REPLY_POLL_MS / 1000),
        lastScanAt: lastLeadReplyScan()?.at || ""
      }
    });
  }));

  app.get("/api/lead-replies/recent", requireAuth, asyncRoute(async (req, res) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(50).optional().default(20) })
      .parse(req.query || {});
    const repository = getLeadReplyRepository();
    if (!repository) { res.status(503).json({ message: "线索回复监测需要 MySQL 持久化档位" }); return; }
    const store = getStore();
    const ownerIds = store.users
      .filter((user) => user.teamId === req.user!.teamId && canSeeOwner(req.user!, user.id, user.teamId))
      .map((user) => user.id);
    const replies = await repository.recent(req.user!.teamId, ownerIds.length ? ownerIds : [req.user!.id], query.limit);
    const companies = new Map(store.leads.map((lead) => [lead.id, lead.company]));
    res.json({
      replies: replies.map((reply) => ({ ...reply, company: companies.get(reply.leadId) || "" })),
      lastScanAt: lastLeadReplyScan()?.at || ""
    });
  }));

  app.post("/api/lead-replies/scan", requireAuth, asyncRoute(async (_req, res) => {
    const repository = getLeadReplyRepository();
    if (!repository) { res.status(503).json({ message: "线索回复监测需要 MySQL 持久化档位" }); return; }
    const stats = await scanLeadRepliesNow("manual");
    res.json({ stats });
  }));
}
