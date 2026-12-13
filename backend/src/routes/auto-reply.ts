/**
 * 自动回复 Bot 的接口。
 *
 * 一条铁律：这里**没有**「用模板兜底生成一条」的接口。
 * 模型不通就返回 stopped 的原因，界面上如实显示「智能不可用，已停止」，
 * 不让老板以为客户已经被回复过。
 */
import type { Express } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { kevinsaleInfo } from "../kevinsale.js";
import { getStore } from "../store.js";
import {
  AUTO_REPLY_DEFAULTS,
  autoReplyChannel,
  autoReplyMetrics,
  canAccessCustomer,
  autoReplyIntelligence,
  dismissAutoReplyDraft,
  evaluateCustomer,
  listAutoReplyEntries,
  knowledgeGapReport,
  knowledgeRecommendationForCustomer,
  loadAutoReplySettings,
  messageClock,
  refreshAlerts,
  saveAutoReplySettings,
  scheduleAutoReply,
  sendAutoReplyDraft
} from "../auto-reply-service.js";

const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(["draft", "auto"]).optional(),
  delaySeconds: z.coerce.number().int().min(0).max(3600).optional(),
  activeHoursStart: z.coerce.number().int().min(0).max(23).optional(),
  activeHoursEnd: z.coerce.number().int().min(0).max(23).optional(),
  timezone: z.string().trim().max(64).optional(),
  dailyLimit: z.coerce.number().int().min(1).max(500).optional(),
  minIntervalMinutes: z.coerce.number().int().min(0).max(1440).optional(),
  escalateKeywords: z.array(z.string().trim().max(40)).max(40).optional(),
  escalatePrice: z.boolean().optional(),
  maxChars: z.coerce.number().int().min(80).max(2000).optional(),
  signature: z.string().max(120).optional(),
  model: z.string().trim().max(120).optional(),
  styleGuard: z.boolean().optional(),
  minStyleScore: z.coerce.number().int().min(0).max(100).optional(),
  alertAfterMinutes: z.coerce.number().int().min(1).max(240).optional()
});

export function registerAutoReplyRoutes(app: Express) {
  app.get("/api/auto-reply/state", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const settings = await loadAutoReplySettings(user.id);
    const entries = await listAutoReplyEntries(user.id);
    const intelligence = autoReplyIntelligence(user.id);
    const channel = await autoReplyChannel(user.id);
    const store = getStore();
    const today = new Date().toISOString().slice(0, 10);
    // 消息时间与系统时间可能有时区偏差，统一用消息时钟判断新鲜度（见 auto-reply-service 的 messageClock）
    const clock = messageClock(store.whatsappMessages);

    // 等回复的会话：客户最后一条是入站、我方之后没发过、且不是刚刚（还没到延迟窗口也算，标出剩余秒数）
    const pending: Array<{
      customerId: string;
      customerName: string;
      country: string;
      inboundText: string;
      inboundAt: string;
      waitSeconds: number;
      /** 距今多少秒（服务端按消息时钟算，前端不要再用浏览器时间减 inboundAt） */
      ageSeconds: number;
    }> = [];
    for (const customer of store.customers) {
      if (!canAccessCustomer(user, customer)) continue;
      const msgs = store.whatsappMessages
        .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
        .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
      const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
      if (!lastInbound) continue;
      const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
      if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) continue;
      const ageMs = clock.nowMs - Date.parse(lastInbound.createdAt || "");
      if (!Number.isFinite(ageMs) || ageMs > 6 * 60 * 60 * 1000) continue;
      pending.push({
        customerId: customer.id,
        customerName: customer.company || customer.contact || customer.whatsapp || customer.id,
        country: customer.country || "",
        inboundText: String(lastInbound.contentTranslated || lastInbound.content || "").slice(0, 160),
        inboundAt: lastInbound.createdAt || "",
        ageSeconds: Math.max(0, Math.round(ageMs / 1000)),
        waitSeconds: Math.max(0, Math.round(settings.delaySeconds - ageMs / 1000))
      });
      if (pending.length >= 30) break;
    }
    pending.sort((a, b) => b.waitSeconds - a.waitSeconds);

    const stats = {
      todaySent: entries.filter((e) => e.status === "sent" && String(e.at).slice(0, 10) === today).length,
      todayDraft: entries.filter((e) => e.status === "draft").length,
      todaySkipped: entries.filter((e) => e.status === "skipped" && String(e.at).slice(0, 10) === today).length,
      todayStopped: entries.filter((e) => e.status === "stopped" && String(e.at).slice(0, 10) === today).length,
      pendingCustomers: pending.length
    };

    // 告警按当前状态实时算，不依赖后台定时器：页面一打开就能看到「通道断了 / 客户等太久 / 停发了」
    const alertState = await refreshAlerts(user);

    res.json({
      ok: true,
      settings,
      defaults: AUTO_REPLY_DEFAULTS,
      intelligence,
      channel,
      stats,
      entries,
      pending,
      style: kevinsaleInfo(),
      alerts: alertState.open,
      metrics: await autoReplyMetrics(user, 30)
    });
  }));

  /** 告警：当前开着的 + 最近恢复的。页面的红色横幅就吃这个 */
  app.get("/api/auto-reply/alerts", requireAuth, asyncRoute(async (req, res) => {
    const result = await refreshAlerts(req.user!);
    res.json({ ok: true, ...result });
  }));

  /** 七个进步指标：一次通过率 / 风格均分 / 自动发送占比 / 转人率 / P95 / 引用覆盖 / 事实拦截 */
  app.get("/api/auto-reply/metrics", requireAuth, asyncRoute(async (req, res) => {
    const days = Math.min(365, Math.max(1, Number(req.query.days || 30)));
    res.json({ ok: true, ...(await autoReplyMetrics(req.user!, days)) });
  }));

  app.put("/api/auto-reply/settings", requireAuth, asyncRoute(async (req, res) => {
    const patch = settingsSchema.parse(req.body || {});
    const settings = await saveAutoReplySettings(req.user!.id, patch);
    res.json({ ok: true, settings });
  }));

  /** 手动跑一次巡检（界面「现在检查一遍」）：只处理当前账号名下的客户 */
  app.post("/api/auto-reply/run", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const store = getStore();
    const clock = messageClock(store.whatsappMessages);
    // 只挑「客户最后一条是入站、我方之后没回」的会话。
    // 原来是取前 40 个客户，实测账号有 123 个客户，第 41 个之后的人点了「现在处理一次」也永远轮不到。
    const targets = store.customers.filter((customer) => {
      if (!canAccessCustomer(user, customer)) return false;
      const msgs = store.whatsappMessages
        .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
        .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
      const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
      if (!lastInbound) return false;
      const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
      if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) return false;
      const ageMs = clock.nowMs - Date.parse(lastInbound.createdAt || "");
      return Number.isFinite(ageMs) && ageMs <= 6 * 60 * 60 * 1000;
    });
    const handled: string[] = [];
    let processed = 0;
    for (const customer of targets) {
      // 按「处理过几个会话」计数，不是按「出了几条回复」：转人工/时段的会话也算处理过，
      // 否则价格问询一多，这一轮就会把该回的技术问题挤掉。
      if (processed >= 5) break;
      processed += 1;
      const entry = await evaluateCustomer(user, customer.id);
      if (entry) handled.push(`${entry.customerName}：${entry.status}`);
    }
    res.json({ ok: true, handled, processed, entries: await listAutoReplyEntries(user.id) });
  }));

  /** 对单个客户立刻试一次：draftOnly=true 时只出草稿不发送（默认就是只出草稿，防止误发） */
  app.post("/api/auto-reply/customers/:customerId/try", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const customer = getStore().customers.find((c) => c.id === req.params.customerId);
    if (!customer || !canAccessCustomer(user, customer)) {
      res.status(404).json({ ok: false, message: "客户不存在或无权访问" });
      return;
    }
    const body = z.object({ send: z.boolean().optional().default(false) }).parse(req.body || {});
    const entry = await evaluateCustomer(user, customer.id, { manual: true, draftOnly: !body.send });
    if (!entry) {
      res.status(200).json({ ok: true, entry: null, message: "这条会话不需要回复，或模型不可用已停下（详见记录）" });
      return;
    }
    res.json({ ok: true, entry });
  }));

  /**
   * 知识库推荐：这条消息该引用哪几条、客户问到的点在库里有没有。
   * 不传 customerId 就挑「等回复列表里的第一条」，界面默认就点开有人等的那个。
   */
  app.get("/api/auto-reply/knowledge", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    let customerId = String(req.query.customerId || "");
    if (!customerId) {
      const store = getStore();
      const clock = messageClock(store.whatsappMessages);
      const waiting = store.customers.find((customer) => {
        if (!canAccessCustomer(user, customer)) return false;
        const msgs = store.whatsappMessages
          .filter((m) => m.customerId === customer.id && String(m.content || "").trim())
          .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
        const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
        if (!lastInbound) return false;
        const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
        if (lastOutbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "")) return false;
        return clock.nowMs - Date.parse(lastInbound.createdAt || "") <= 6 * 60 * 60 * 1000;
      });
      customerId = waiting?.id || "";
    }
    if (!customerId) {
      res.json({ ok: true, customerId: "", customerName: "", inboundText: "", matches: [], coverage: null, librarySize: 0, message: "现在没有等回复的客户" });
      return;
    }
    const result = await knowledgeRecommendationForCustomer(user, customerId, 6);
    if (!result) {
      res.status(404).json({ ok: false, message: "客户不存在、无权访问，或还没有收到过客户消息" });
      return;
    }
    res.json({ ok: true, ...result });
  }));

  /** 缺口榜：客户真的问过、但库里答不上来的型号/话题 —— 「该补训练什么」的唯一依据 */
  app.get("/api/auto-reply/knowledge/gaps", requireAuth, asyncRoute(async (req, res) => {
    const report = await knowledgeGapReport(req.user!, 8);
    res.json({ ok: true, ...report });
  }));

  /**
   * 聊天窗口里的「Bot 草稿」条：取这个客户最新一条待批草稿。
   * 以前草稿只躺在自动回复页面里，业务员在聊天窗口根本看不到，等于白生成。
   * 只返回「还新鲜」的：草稿对应的客户消息仍是最后一条客户消息、且之后我方没回过；否则视为过期不显示。
   */
  app.get("/api/auto-reply/customers/:customerId/draft", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const customerId = String(req.params.customerId || "");
    const store = getStore();
    const customer = store.customers.find((c) => c.id === customerId);
    if (!customer || !canAccessCustomer(user, customer)) {
      res.status(404).json({ message: "客户不存在或无权访问" });
      return;
    }
    const entries = await listAutoReplyEntries(user.id);
    const draft = entries.find((e) => e.customerId === customerId && e.status === "draft" && String(e.replyText || "").trim());
    if (!draft) { res.json({ entry: null }); return; }
    const msgs = store.whatsappMessages
      .filter((m) => m.customerId === customerId)
      .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
    const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
    const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
    const answered = lastOutbound && lastInbound && Date.parse(lastOutbound.createdAt || "") > Date.parse(lastInbound.createdAt || "");
    const stale = Boolean(answered || (lastInbound && draft.inboundMessageId && draft.inboundMessageId !== lastInbound.id && draft.inboundMessageId !== lastInbound.waMessageId));
    res.json({ entry: stale ? null : { id: draft.id, replyText: draft.replyText, reason: draft.reason, at: draft.at, confidence: draft.confidence } });
  }));

  app.post("/api/auto-reply/entries/:id/send", requireAuth, asyncRoute(async (req, res) => {
    const result = await sendAutoReplyDraft(req.user!, String(req.params.id || ""));
    res.status(result.ok ? 200 : 409).json(result);
  }));

  app.post("/api/auto-reply/entries/:id/dismiss", requireAuth, asyncRoute(async (req, res) => {
    const ok = await dismissAutoReplyDraft(req.user!, String(req.params.id || ""));
    res.json({ ok });
  }));

  /** 供其它模块（如入站消息处理）复用的排期入口，不值得单开一条 REST */
  app.post("/api/auto-reply/schedule/:customerId", requireAuth, asyncRoute(async (req, res) => {
    scheduleAutoReply(req.user!, String(req.params.customerId || ""));
    res.json({ ok: true });
  }));
}
