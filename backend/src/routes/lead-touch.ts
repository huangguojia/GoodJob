/**
 * 线索自动触达路由（/api/lead-touch/*）。
 *
 * 只做三件事：预览可触达名单、建任务、读写任务进度。
 * 真正的发送节奏由 lead-touch.ts 的后台调度器按 next_run_at 驱动，
 * HTTP 请求不承担任何长任务，所以关掉浏览器也不会中断。
 */
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { z } from "zod";
import { canSeeOwner, requireAuth } from "../auth.js";
import {
  LEAD_TOUCH_CHANNEL_POLICIES,
  LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT,
  LEAD_TOUCH_DEFAULT_INTERVAL,
  LEAD_TOUCH_DEFAULT_TEMPLATE,
  LEAD_TOUCH_MAX_INTERVAL,
  LEAD_TOUCH_MAX_TARGETS,
  LEAD_TOUCH_MIN_INTERVAL,
  type LeadTouchChannel,
  type LeadTouchNewItem,
  getLeadTouchRepository,
  normalizeChannelPolicy,
  pickLeadEmail,
  pickLeadPhone,
  renderTouchTemplate,
  resolveTouchChannels,
  touchMissReason,
  touchTemplateVars
} from "../lead-touch.js";
import { asyncRoute } from "../server-core.js";
import { generateTouchDrafts, TouchDraftUnavailableError } from "../touch-draft.js";
import { LEAD_REPLY_LOOKBACK_DAYS, LEAD_REPLY_POLL_MS, getLeadReplyRepository, lastLeadReplyScan } from "../lead-reply.js";
import { readJsonSetting, writeJsonSetting } from "../json-settings.js";
import { getStore } from "../store.js";

/** 任务上补一个「客户回复了几条」：回复按 task_id 挂到最近的已发触达上，一条 SQL 批量取 */
async function withReplyCount<T extends { id: string }>(tasks: T[]): Promise<Array<T & { replyCount: number }>> {
  const repository = getLeadReplyRepository();
  const counts = repository
    ? await repository.countsForTasks(tasks.map((task) => task.id)).catch(() => new Map<string, number>())
    : new Map<string, number>();
  return tasks.map((task) => ({ ...task, replyCount: counts.get(task.id) || 0 }));
}

const taskBodySchema = z.object({
  leadIds: z.array(z.string().trim().min(1)).min(1).max(LEAD_TOUCH_MAX_TARGETS),
  intervalMinutes: z.coerce.number().int().min(LEAD_TOUCH_MIN_INTERVAL).max(LEAD_TOUCH_MAX_INTERVAL).optional().default(LEAD_TOUCH_DEFAULT_INTERVAL),
  /** whatsapp / email / both / email_first / whatsapp_first，非法值一律回落到 whatsapp */
  channelPolicy: z.string().trim().optional().default("whatsapp"),
  template: z.string().max(4000).optional().default(""),
  emailSubject: z.string().max(300).optional().default(""),
  name: z.string().trim().max(120).optional().default(""),
  /** 仅触达从未跟进的线索（弹窗顶部勾选项，默认勾选由前端传 true） */
  skipFollowed: z.boolean().optional().default(false),
  /** 被「已联系 / 已跟进」挡掉、但用户在弹窗里又亲手勾回来的线索：照发 */
  forceLeadIds: z.array(z.string().trim().min(1)).max(LEAD_TOUCH_MAX_TARGETS).optional().default([]),
  /** AI 为单条线索写好的话术：有就用它，没有才按模板渲染 */
  drafts: z.array(z.object({
    leadId: z.string().trim().min(1),
    message: z.string().trim().min(1).max(4000)
  })).max(LEAD_TOUCH_MAX_TARGETS).optional().default([])
});

/**
 * 触达型活动白名单，与 routes/leads.ts 的同名常量保持一致：
 * 线索创建、阶段变更、指派这类系统留痕不算跟进。
 */
const LEAD_FOLLOW_UP_ACTIVITY_TYPES = new Set(["call", "wechat", "whatsapp", "linkedin", "email", "meeting", "note"]);

/** 模板里允许出现的变量（与 touchTemplateVars 的键、弹窗变量按钮三处保持一致） */
const LEAD_TOUCH_TEMPLATE_VARS = [
  "company", "contact", "first", "country", "me", "phone", "email",
  "pain", "method", "material", "industry"
] as const;

/** 一次 AI 写稿最多几条：再多模型回得慢、用户等不住，大批量请用 CLI 分批跑 */
const LEAD_TOUCH_DRAFT_MAX_PER_CALL = 20;

/** 保存的模板跟着账号走：换台电脑打开弹窗，还是自己那份话术 */
const leadTouchTemplateKey = (userId: string) => `lead-touch.template:${userId}`;

interface SavedLeadTouchTemplate {
  template?: string;
  emailSubject?: string;
  /** 给 CLI 用的定制提示词：弹窗不展示，命令行优先用 --prompt 覆盖 */
  prompt?: string;
  savedAt?: string;
}

/**
 * 「仅触达从未跟进的」判定：返回 leadId → 跳过原因。
 *
 * 三类都算「已经动过」，默认不重复发：
 * ① 线索状态已是已联系 / 已触达 / 跟进中 / 已转化（含按 WhatsApp 对话校准出来的）；
 * ② 有人工跟进记录（活动流里的触达型记录）；
 * ③ 被「一键触达」真正发成功过（触达明细 status='sent'）。
 * 只看 lastActivityAt 不行——新建线索、同步都会把它写成「刚刚」。
 *
 * 这里只决定「默认不勾选」：弹窗里把某条重新勾上（forceLeadIds）就照发。
 */
const LEAD_STATUS_BLOCK_LABEL: Record<string, string> = {
  contacted: "已联系",
  reached: "已触达",
  following: "跟进中",
  converted: "已转化"
};

async function blockedByFollowed(leadIds: string[]): Promise<Map<string, string>> {
  const blocked = new Map<string, string>();
  if (!leadIds.length) return blocked;
  const store = getStore();
  const wanted = new Set(leadIds);
  for (const lead of store.leads) {
    if (!wanted.has(lead.id) || lead.deletedAt) continue;
    const label = LEAD_STATUS_BLOCK_LABEL[lead.status];
    if (label) blocked.set(lead.id, `状态已是「${label}」`);
  }
  for (const activity of store.leadActivities) {
    if (!wanted.has(activity.leadId)) continue;
    if (!LEAD_FOLLOW_UP_ACTIVITY_TYPES.has(activity.type)) continue;
    if (!blocked.has(activity.leadId)) blocked.set(activity.leadId, "已有跟进记录");
  }
  const repository = getLeadTouchRepository();
  const touched = repository
    ? await repository.summaryForLeads(leadIds).catch(() => new Map<string, { count: number }>())
    : new Map<string, { count: number }>();
  for (const [leadId, summary] of touched) {
    if (summary.count > 0 && !blocked.has(leadId)) blocked.set(leadId, "已触达过（一键触达发过）");
  }
  return blocked;
}

export function registerLeadTouchRoutes(app: Express) {
  /** 所有写操作都要 MySQL 档位；memory 档位直接 503，不假装成功 */
  function requireRepository(res: import("express").Response) {
    const repository = getLeadTouchRepository();
    if (!repository) {
      res.status(503).json({ message: "线索触达需要 MySQL 持久化档位" });
      return null;
    }
    return repository;
  }

  /**
   * 模板读写：弹窗里改好的话术点「保存模板」落到这里，下次打开自动带出。
   * 存在 app_settings（跟账号），不跟浏览器；preview 接口仍只回默认值，
   * 已保存的那份由弹窗主动拉，避免「用户没保存过却被默认值覆盖」的歧义。
   */
  app.get("/api/lead-touch/template", requireAuth, asyncRoute(async (req, res) => {
    const saved = await readJsonSetting<SavedLeadTouchTemplate>(leadTouchTemplateKey(req.user!.id), {});
    res.setHeader("Cache-Control", "no-store");
    res.json({
      template: saved.template || "",
      emailSubject: saved.emailSubject || "",
      prompt: saved.prompt || "",
      savedAt: saved.savedAt || "",
      defaultTemplate: LEAD_TOUCH_DEFAULT_TEMPLATE,
      defaultEmailSubject: LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT
    });
  }));

  app.put("/api/lead-touch/template", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      template: z.string().max(4000).optional().default(""),
      emailSubject: z.string().max(300).optional().default(""),
      /** 不传 = 保留已保存的提示词（弹窗只改模板时不该把 AI 提示词清掉） */
      prompt: z.string().max(2000).optional()
    }).parse(req.body || {});
    const template = body.template.trim();
    if (!template) {
      res.status(400).json({ message: "消息模板不能为空" });
      return;
    }
    // 变量写错（{{compnay}}）不会报错，只会在发送时静默渲染成空串——保存前就挡掉
    const used = new Set([...template.matchAll(/\{\{\s*([a-zA-Z_]+)\s*\}\}/g)].map((match) => match[1]!));
    const unknown = [...used].filter((name) => !(LEAD_TOUCH_TEMPLATE_VARS as readonly string[]).includes(name));
    if (unknown.length) {
      res.status(400).json({ message: `模板里有不认识的变量：${unknown.map((name) => `{{${name}}}`).join("、")}` });
      return;
    }
    const previous = await readJsonSetting<SavedLeadTouchTemplate>(leadTouchTemplateKey(req.user!.id), {});
    const savedAt = new Date().toISOString();
    await writeJsonSetting(leadTouchTemplateKey(req.user!.id), {
      template,
      emailSubject: body.emailSubject.trim(),
      prompt: body.prompt === undefined ? (previous.prompt || "") : body.prompt.trim(),
      savedAt
    });
    res.json({ ok: true, savedAt });
  }));

  /** 预览：哪些线索能发、哪些缺号码，顺手按模板渲染一条样例 */
  app.post("/api/lead-touch/preview", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      leadIds: z.array(z.string().trim().min(1)).max(LEAD_TOUCH_MAX_TARGETS),
      channelPolicy: z.string().trim().optional().default("whatsapp"),
      template: z.string().max(4000).optional().default(""),
      /** 仅触达从未跟进的线索（弹窗顶部勾选项，默认勾选由前端传 true） */
      skipFollowed: z.boolean().optional().default(false),
      /** 用户在名单里手动勾回来的线索：预览按「可发」算 */
      forceLeadIds: z.array(z.string().trim().min(1)).max(LEAD_TOUCH_MAX_TARGETS).optional().default([])
    }).parse(req.body || {});
    const store = getStore();
    const template = body.template.trim() || LEAD_TOUCH_DEFAULT_TEMPLATE;
    const policy = normalizeChannelPolicy(body.channelPolicy);
    const me = store.users.find((user) => user.id === req.user!.id)?.name || "";
    const wanted = new Set(body.leadIds);
    const leadIds = [...wanted];
    // 顶部「仅触达从未跟进」勾上时，已联系 / 已跟进 / 已触达的线索不列为可发，但仍展示出来（标 skipped + 原因），
    // 让用户看得见「为什么少了几条」，而不是名单凭空变短。
    const blocked = body.skipFollowed ? await blockedByFollowed(leadIds) : new Map<string, string>();
    // 手动勾回来的那些不算被挡：前端已经默认取消勾选，用户再勾一次就是明确要发
    for (const id of body.forceLeadIds) blocked.delete(id);
    const targets = leadIds.map((id) => {
      const lead = store.leads.find((item) => item.id === id);
      if (!lead || lead.deletedAt || !canSeeOwner(req.user!, lead.ownerId, lead.teamId)) {
        return {
          leadId: id, company: "", contact: "", country: "", phone: "", email: "",
          channels: [] as LeadTouchChannel[], ok: false, reason: "线索不存在或无权访问", preview: ""
        };
      }
      const channels = resolveTouchChannels(lead, policy);
      const blockReason = blocked.get(lead.id) || "";
      return {
        leadId: lead.id,
        company: lead.company,
        contact: lead.contact || "",
        country: lead.country || "",
        phone: pickLeadPhone(lead),
        email: pickLeadEmail(lead),
        channels,
        ok: channels.length > 0 && !blockReason,
        reason: blockReason || (channels.length ? "" : touchMissReason(policy)),
        preview: renderTouchTemplate(template, touchTemplateVars(lead, me)).trim(),
        /** 表单拆出来的槽位：弹窗「示例」和变量按钮直接用，不用前端再解析一遍 */
        vars: touchTemplateVars(lead, me)
      };
    });
    const repository = getLeadTouchRepository();
    const duplicated = repository ? await repository.pendingLeadIds(req.user!.id, leadIds) : [];
    res.json({
      targets,
      readyCount: targets.filter((item) => item.ok && !duplicated.includes(item.leadId)).length,
      skippedCount: targets.filter((item) => !item.ok).length,
      duplicatedCount: duplicated.length,
      duplicatedLeadIds: duplicated,
      /** 被「仅触达从未跟进」挡掉的线索与原因，弹窗顶部用它显示「已排除 N 条」 */
      followedLeadIds: [...blocked.keys()],
      followedCount: blocked.size,
      /** 同上的带原因版本：右侧名单按它把这一行默认取消勾选并写出原因 */
      blockedReasons: Object.fromEntries(blocked),
      me,
      channelPolicy: policy,
      channelPolicies: LEAD_TOUCH_CHANNEL_POLICIES,
      template: LEAD_TOUCH_DEFAULT_TEMPLATE,
      emailSubject: LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT
    });
  }));

  /**
   * AI 写稿：按每条线索的询盘原文 + 背调 + 模板 + 提示词单独写一条首触话术。
   * 与 CLI `touch:draft` 走同一个生成器（backend/src/touch-draft.ts），两边结果一致。
   * 只出稿不发送；稿子由前端随建任务请求一起带回来，落到明细的 rendered_text。
   */
  app.post("/api/lead-touch/draft", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({
      leadIds: z.array(z.string().trim().min(1)).min(1).max(LEAD_TOUCH_DRAFT_MAX_PER_CALL),
      channel: z.enum(["whatsapp", "email"]).optional().default("whatsapp"),
      prompt: z.string().max(2000).optional().default(""),
      template: z.string().max(4000).optional().default(""),
      model: z.string().trim().max(120).optional().default("")
    }).parse(req.body || {});
    const store = getStore();
    const wanted = [...new Set(body.leadIds)];
    const leads = wanted
      .map((id) => store.leads.find((lead) => lead.id === id))
      .filter((lead): lead is NonNullable<typeof lead> => Boolean(lead))
      .filter((lead) => !lead.deletedAt && !lead.convertedCustomerId && canSeeOwner(req.user!, lead.ownerId, lead.teamId));
    if (!leads.length) {
      res.status(400).json({ message: "这批线索都不存在或无权访问，没法写稿" });
      return;
    }
    const saved = await readJsonSetting<SavedLeadTouchTemplate>(leadTouchTemplateKey(req.user!.id), {});
    const template = body.template.trim() || saved.template || LEAD_TOUCH_DEFAULT_TEMPLATE;
    const prompt = body.prompt.trim() || saved.prompt || "";
    // 智能不可用 → 503 停机：一条稿都不返回，前端明确告诉老板「已停止」，绝不拿模板顶替
    let generated;
    try {
      generated = await generateTouchDrafts({
        session: req.user!,
        leads,
        channel: body.channel,
        template,
        prompt
      });
    } catch (error) {
      if (error instanceof TouchDraftUnavailableError) {
        res.status(503).json({
          ok: false,
          code: error.code,
          message: error.message,
          detail: error.detail,
          stopped: true
        });
        return;
      }
      throw error;
    }
    // 提示词跟着账号记住：下次打开弹窗直接带出，不用重新敲
    if (body.prompt.trim() && body.prompt.trim() !== (saved.prompt || "")) {
      await writeJsonSetting(leadTouchTemplateKey(req.user!.id), { ...saved, prompt: body.prompt.trim() });
    }
    res.json({
      drafts: generated.drafts,
      model: generated.model,
      template,
      prompt: generated.prompt,
      aiCount: generated.drafts.filter((draft) => draft.source === "ai").length,
      templateCount: generated.drafts.filter((draft) => draft.source === "template").length,
      skippedCount: wanted.length - leads.length,
      /** 模型没通 / 有批次没写成时给一句人话原因，前端放进提示条里 */
      warning: generated.warning || ""
    });
  }));

  /** 建任务：无号码的线索当场记为 skipped，剩下的按勾选顺序排队 */
  app.post("/api/lead-touch/tasks", requireAuth, asyncRoute(async (req, res) => {
    const repository = requireRepository(res);
    if (!repository) return;
    const body = taskBodySchema.parse(req.body || {});
    const store = getStore();
    const me = store.users.find((user) => user.id === req.user!.id)?.name || "";
    const template = body.template.trim() || LEAD_TOUCH_DEFAULT_TEMPLATE;
    const emailSubject = body.emailSubject.trim() || LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT;
    const policy = normalizeChannelPolicy(body.channelPolicy);

    const seen = new Set<string>();
    const items: LeadTouchNewItem[] = [];
    /** 弹窗里点「AI 生成」得到的专属话术：只对写到了的线索生效，其余照旧按模板渲染 */
    const drafted = new Map(body.drafts.map((draft) => [draft.leadId, draft.message]));
    let initialSkipped = 0;
    let draftedCount = 0;
    // 与预览同一条判定：勾了「仅触达从未跟进的」就绝不把已联系 / 已跟进 / 已触达的线索排进发送队列，
    // 除非用户在名单里亲手把它勾回来（forceLeadIds）
    const blocked = body.skipFollowed ? await blockedByFollowed([...new Set(body.leadIds)]) : new Map<string, string>();
    for (const id of body.forceLeadIds) blocked.delete(id);
    for (const id of body.leadIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const lead = store.leads.find((item) => item.id === id);
      if (!lead || lead.deletedAt || !canSeeOwner(req.user!, lead.ownerId, lead.teamId)) continue;
      const channels = resolveTouchChannels(lead, policy);
      const custom = drafted.get(lead.id)?.trim() || "";
      const rendered = custom || renderTouchTemplate(template, touchTemplateVars(lead, me)).trim();
      if (custom) draftedCount += 1;
      const blockReason = blocked.get(lead.id) || "";
      const reason = blockReason || (!channels.length ? touchMissReason(policy) : !rendered ? "模板渲染后为空" : "");
      if (reason) {
        initialSkipped += 1;
        items.push({
          leadId: lead.id,
          customerId: lead.convertedCustomerId || "",
          company: lead.company,
          contact: lead.contact || "",
          phone: pickLeadPhone(lead),
          email: pickLeadEmail(lead),
          channel: channels[0] || (policy === "email" ? "email" : "whatsapp"),
          status: "skipped",
          renderedText: rendered,
          errorMessage: reason
        });
        continue;
      }
      // 「全发」的一条线索排两条：聊天一条、邮件一条，各自占一个发送间隔
      for (const channel of channels) {
        items.push({
          leadId: lead.id,
          customerId: lead.convertedCustomerId || "",
          company: lead.company,
          contact: lead.contact || "",
          phone: pickLeadPhone(lead),
          email: pickLeadEmail(lead),
          channel,
          status: "pending",
          renderedText: rendered,
          errorMessage: ""
        });
      }
    }
    if (!items.length) {
      res.status(400).json({ message: "没有可触达的线索（可能已被删除或无权访问）" });
      return;
    }
    const duplicated = await repository.pendingLeadIds(req.user!.id, items.filter((item) => item.status === "pending").map((item) => item.leadId));
    const duplicatedSet = new Set(duplicated);
    for (const item of items) {
      if (item.status !== "pending" || !duplicatedSet.has(item.leadId)) continue;
      item.status = "skipped";
      item.errorMessage = "已在另一条触达任务中排队，本次不重复发送";
      initialSkipped += 1;
    }
    const pendingCount = items.filter((item) => item.status === "pending").length;
    if (!pendingCount) {
      res.status(400).json({
        message: blocked.size
          ? `这批线索里有 ${blocked.size} 条已联系 / 已跟进 / 已触达，按顶部设置不重复发送；要再发一次请在右侧名单里把它们勾上`
          : `这批线索都已被其它触达任务排队，或${touchMissReason(policy)}`
      });
      return;
    }
    // 邮件通道要靠账号自己的发件邮箱；没配就当场拦下，别让它跑成一条条失败
    const emailPending = items.filter((item) => item.status === "pending" && item.channel === "email").length;
    const sender = store.users.find((user) => user.id === req.user!.id);
    if (emailPending > 0 && (!sender?.outboundEmail || !sender.smtpHost || !sender.smtpUser || !sender.smtpPassword)) {
      res.status(400).json({
        message: `有 ${emailPending} 条要走邮件，但当前账号还没配置发件邮箱 / SMTP。请先到「个人信息」里填好，或把渠道改成「只有聊天」。`
      });
      return;
    }

    const id = `ltt_${randomUUID()}`;
    const channelLabel = LEAD_TOUCH_CHANNEL_POLICIES.find((item) => item.key === policy)?.label || "";
    const name = body.name || `${new Date().toLocaleDateString("zh-CN")} ${channelLabel}触达 ${pendingCount} 条`;
    await repository.create({
      id,
      teamId: req.user!.teamId,
      ownerId: req.user!.id,
      createdBy: req.user!.id,
      name,
      intervalMinutes: body.intervalMinutes,
      channelPolicy: policy,
      template,
      emailSubject,
      items,
      initialSkipped
    });
    const task = await repository.get(id);
    res.status(201).json({
      task,
      items: await repository.items(id),
      pendingCount,
      skippedCount: initialSkipped,
      /** 有几条用的是 AI 专属话术，其余是按模板渲染 */
      draftedCount
    });
  }));

  app.get("/api/lead-touch/tasks", requireAuth, asyncRoute(async (req, res) => {
    const repository = requireRepository(res);
    if (!repository) return;
    const [tasks, active] = await Promise.all([
      repository.list(req.user!.teamId, req.user!.id, 20),
      repository.active(req.user!.teamId, req.user!.id)
    ]);
    const [decorated, decoratedActive] = await Promise.all([
      withReplyCount(tasks),
      active ? withReplyCount([active]) : Promise.resolve([])
    ]);
    res.json({
      tasks: decorated,
      active: decoratedActive[0] || null,
      defaults: {
        template: LEAD_TOUCH_DEFAULT_TEMPLATE,
        emailSubject: LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT,
        intervalMinutes: LEAD_TOUCH_DEFAULT_INTERVAL,
        channelPolicy: "whatsapp",
        channelPolicies: LEAD_TOUCH_CHANNEL_POLICIES
      }
    });
  }));

  app.get("/api/lead-touch/tasks/:id", requireAuth, asyncRoute(async (req, res) => {
    const repository = requireRepository(res);
    if (!repository) return;
    const task = await repository.get(req.params.id);
    if (!task || task.teamId !== req.user!.teamId || !canSeeOwner(req.user!, task.ownerId, task.teamId)) {
      res.status(404).json({ message: "触达任务不存在或无权访问" });
      return;
    }
    const [items, replies] = await Promise.all([
      repository.items(task.id),
      getLeadReplyRepository()?.listForTask(task.id, 20).catch(() => []) || Promise.resolve([])
    ]);
    res.json({
      task: { ...task, replyCount: replies.length },
      items,
      replies,
      monitor: {
        lookbackDays: LEAD_REPLY_LOOKBACK_DAYS,
        pollSeconds: Math.round(LEAD_REPLY_POLL_MS / 1000),
        lastScanAt: lastLeadReplyScan()?.at || ""
      }
    });
  }));

  app.post("/api/lead-touch/tasks/:id/:action", requireAuth, asyncRoute(async (req, res) => {
    const repository = requireRepository(res);
    if (!repository) return;
    const action = String(req.params.action || "");
    if (!["pause", "resume", "stop"].includes(action)) {
      res.status(400).json({ message: "不支持的操作" });
      return;
    }
    const task = await repository.get(req.params.id);
    if (!task || task.teamId !== req.user!.teamId || task.ownerId !== req.user!.id) {
      res.status(404).json({ message: "触达任务不存在或无权操作" });
      return;
    }
    if (action === "pause") await repository.pause(task.id, "手动暂停");
    if (action === "resume") await repository.resume(task.id);
    if (action === "stop") await repository.finish(task.id, "stopped");
    const fresh = await repository.get(task.id);
    res.json({
      task: fresh ? (await withReplyCount([fresh]))[0] : null,
      items: await repository.items(task.id)
    });
  }));
}
