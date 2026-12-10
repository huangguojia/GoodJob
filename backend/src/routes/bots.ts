import type { Express } from "express";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import {
  CRM_TOOL_REGISTRY,
  abortCliRun,
  checkAllBotsHealth,
  checkSingleBotHealth,
  crystallizeMissionToSop,
  decideApproval,
  deleteBot,
  detectLocalCliRuntimes,
  dryRunSopWorkflow,
  generateSopFromPrompt,
  getCapabilityCatalog,
  getCapabilityDomainSummary,
  getMissionCliHistory,
  getWorkforceState,
  interveneMission,
  invokeCrmCapability,
  recordBossFeedback,
  runLearnerBotSync,
  runMissionPipeline,
  subscribeMissionCliStream,
  testBotConnectivity,
  upsertBot,
  upsertSopWorkflow,
  type BotProfile
} from "../bot-orchestrator/engine.js";

const botPayloadSchema = z.object({
  id: z.string().trim().optional(),
  name: z.string().trim().min(1).max(60),
  roleTitle: z.string().trim().max(60).optional(),
  avatarText: z.string().trim().max(6).optional(),
  avatarColor: z.string().trim().max(24).optional(),
  tier: z.enum(["commander", "tier1", "tier2"]),
  runtimeType: z.enum(["api", "cli"]),
  description: z.string().trim().max(500).optional(),
  systemPrompt: z.string().trim().max(4000).optional(),
  apiConfig: z
    .object({
      baseUrl: z.string().trim().default("https://api.openai.com/v1"),
      apiKey: z.string().trim().default(""),
      model: z.string().trim().default("gpt-4o-mini"),
      temperature: z.number().min(0).max(1.5).default(0.3)
    })
    .optional(),
  cliConfig: z
    .object({
      preset: z.enum(["claude", "codex", "gemini", "python", "node", "custom"]).default("python"),
      command: z.string().trim().min(1).max(120),
      args: z.array(z.string().max(1000)).default([]),
      timeoutMs: z.number().min(2000).max(60000).default(15000)
    })
    .optional(),
  fallbackConfig: z
    .object({
      enabled: z.boolean().default(true),
      strategy: z.enum(["crm_builtin", "local_rule", "secondary_api"]).default("crm_builtin"),
      secondaryBaseUrl: z.string().trim().optional(),
      secondaryModel: z.string().trim().optional(),
      secondaryApiKey: z.string().trim().optional()
    })
    .optional(),
  permissionPreset: z.enum(["auto_except_create_delete", "full_all", "readonly", "custom"]).optional(),
  allowCreate: z.boolean().optional(),
  allowDelete: z.boolean().optional(),
  allowedTools: z.array(z.string()).default(["crm.read_customer", "crm.search_kb"]),
  maxRiskLevel: z.enum(["L0", "L1", "L2", "L3"]).default("L2"),
  parentBotId: z.string().trim().optional(),
  enabled: z.boolean().optional()
});

function maskBot(bot: BotProfile) {
  return {
    ...bot,
    apiConfig: bot.apiConfig
      ? {
          ...bot.apiConfig,
          apiKey: bot.apiConfig.apiKey ? `${bot.apiConfig.apiKey.slice(0, 4)}••••${bot.apiConfig.apiKey.slice(-3)}` : ""
        }
      : undefined
  };
}

export function registerBotWorkforceRoutes(app: Express): void {
  // 服务启动后自动触发一次「学习 Bot」全量学习 + 全员健康体检
  setTimeout(() => {
    try {
      runLearnerBotSync();
      void checkAllBotsHealth();
    } catch {
      // ignore startup sync error
    }
  }, 1000);

  // 下载 / 预览 Bot 产出的真实 PDF / 报表文件（带鉴权 + 路径防穿越）
  app.get("/api/bots/artifacts/:missionId/:fileName", requireAuth, asyncRoute(async (req, res) => {
    const safeMission = path.basename(String(req.params.missionId || "")).replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeFile = path.basename(String(req.params.fileName || ""));
    if (!safeMission || !safeFile || safeFile.includes("..")) {
      res.status(400).json({ message: "非法文件路径" });
      return;
    }
    const fullPath = path.resolve(process.cwd(), "data", "bot-workspaces", safeMission, safeFile);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ message: "文件不存在或已过期" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(fullPath);
  }));

  // 概览：Bot 列表 + 本地 CLI 运行时探测 + 统计 + 客户下拉列表
  app.get("/api/bots/overview", requireAuth, asyncRoute(async (_req, res) => {
    const wf = getWorkforceState();
    const store = getStore();
    const pendingApprovals = wf.approvals.filter((a) => a.status === "pending").length;
    // 汇总每个客户的最近 WhatsApp 活跃度，活跃会话置顶并支持全量搜索
    const waStatByCustomer = new Map<string, { count: number; lastAt: string }>();
    for (const m of store.whatsappMessages || []) {
      const prev = waStatByCustomer.get(m.customerId);
      const ts = m.createdAt || "";
      if (!prev) {
        waStatByCustomer.set(m.customerId, { count: 1, lastAt: ts });
      } else {
        prev.count += 1;
        if (ts > prev.lastAt) prev.lastAt = ts;
      }
    }
    const sortedCustomers = [...(store.customers || [])]
      .map((c) => {
        const st = waStatByCustomer.get(c.id);
        return {
          id: c.id,
          company: c.company || "",
          contact: c.contact || "",
          country: c.country || "",
          stage: c.stage || "",
          phone: c.phone || "",
          whatsapp: c.whatsapp || "",
          waCount: st?.count || 0,
          lastWaAt: st?.lastAt || ""
        };
      })
      .sort((a, b) => {
        if (a.lastWaAt && !b.lastWaAt) return -1;
        if (!a.lastWaAt && b.lastWaAt) return 1;
        if (a.lastWaAt !== b.lastWaAt) return b.lastWaAt.localeCompare(a.lastWaAt);
        return a.company.localeCompare(b.company);
      })
      .slice(0, 500);

    res.json({
      bots: wf.bots.map(maskBot),
      tools: CRM_TOOL_REGISTRY,
      cliRuntimes: detectLocalCliRuntimes(),
      missions: wf.missions.slice(0, 30),
      approvals: wf.approvals.slice(0, 50),
      workflows: wf.workflows || [],
      feedbackLog: (wf.feedbackLog || []).slice(0, 20),
      capabilitySummary: {
        total: getCapabilityCatalog().length,
        domains: getCapabilityDomainSummary(false),
        lastLearnerReport: wf.lastLearnerReport || null
      },
      pendingApprovals,
      customers: sortedCustomers
    });
  }));

  // 保存前预检 API / CLI 连通性与自动兜底链路
  app.post("/api/bots/test-draft", requireAuth, asyncRoute(async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const draftBot = {
      id: "draft_test",
      name: String(body.name || "测试 Bot"),
      roleTitle: "",
      avatarText: "测",
      avatarColor: "#4f46e5",
      tier: "tier1",
      runtimeType: body.runtimeType === "cli" ? "cli" : "api",
      description: "",
      systemPrompt: "",
      apiConfig: body.apiConfig as BotProfile["apiConfig"],
      cliConfig: body.cliConfig as BotProfile["cliConfig"],
      fallbackConfig: (body.fallbackConfig as BotProfile["fallbackConfig"]) || { enabled: true, strategy: "crm_builtin" },
      allowedTools: [],
      maxRiskLevel: "L1",
      enabled: true,
      stats: { runs: 0, approvals: 0, rejections: 0, avgMs: 0 },
      createdAt: "",
      updatedAt: ""
    } as BotProfile;
    const result = await testBotConnectivity(draftBot);
    res.json(result);
  }));

  // 新增 / 更新 Bot
  app.post("/api/bots", requireAuth, asyncRoute(async (req, res) => {
    const parsed = botPayloadSchema.parse(req.body || {});
    const saved = upsertBot(parsed);
    res.status(201).json({ ok: true, bot: maskBot(saved) });
  }));

  app.put("/api/bots/:id", requireAuth, asyncRoute(async (req, res) => {
    const parsed = botPayloadSchema.parse({ ...(req.body || {}), id: String(req.params.id || "") });
    const saved = upsertBot(parsed);
    res.json({ ok: true, bot: maskBot(saved) });
  }));

  app.delete("/api/bots/:id", requireAuth, asyncRoute(async (req, res) => {
    const ok = deleteBot(String(req.params.id || ""));
    if (!ok) {
      res.status(404).json({ message: "未找到该 Bot" });
      return;
    }
    res.json({ ok: true });
  }));

  // 全员 Bot 健康状态巡检（检测每一个 Bot 主通道与兜底链路是否可用）
  app.post("/api/bots/health-check", requireAuth, asyncRoute(async (_req, res) => {
    const summary = await checkAllBotsHealth();
    res.json({ ok: true, summary });
  }));

  // 实时 CLI 执行日志历史（用于作战室折叠迷你终端展示）
  app.get("/api/bots/missions/:id/cli-logs", requireAuth, asyncRoute(async (req, res) => {
    const missionId = String(req.params.id || "");
    res.json({ ok: true, logs: getMissionCliHistory(missionId) });
  }));

  // SSE 实时流式推送 CLI 执行进度（告别黑盒等待）
  app.get("/api/bots/missions/:id/stream", requireAuth, (req, res) => {
    const missionId = String(req.params.id || "");
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const history = getMissionCliHistory(missionId);
    for (const ev of history) {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    }

    const unsubscribe = subscribeMissionCliStream(missionId, (ev) => {
      try {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      } catch {
        // ignore closed socket
      }
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(`: ping\n\n`);
      } catch {
        // ignore
      }
    }, 15000);

    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // 手动中断正在运行的 CLI 子进程
  app.post("/api/bots/cli/abort/:runId", requireAuth, asyncRoute(async (req, res) => {
    const ok = abortCliRun(String(req.params.runId || ""));
    res.json({ ok, message: ok ? "已中断该 CLI 进程" : "该 CLI 任务已结束或不存在" });
  }));

  // 实时连通性测试（API / CLI，同时刷新并持久化该 Bot 状态）
  app.post("/api/bots/:id/test", requireAuth, asyncRoute(async (req, res) => {
    const result = await checkSingleBotHealth(String(req.params.id || ""));
    if (!result) {
      res.status(404).json({ message: "未找到该 Bot" });
      return;
    }
    res.json(result);
  }));

  // 启动一次多 Bot 协同任务（指挥 -> 一级 -> 二级 CLI -> 审核 -> 审核中心）
  app.post("/api/bots/missions", requireAuth, asyncRoute(async (req, res) => {
    const body = z
      .object({
        goal: z.string().trim().min(2).max(2000),
        customerId: z.string().trim().optional(),
        commanderBotId: z.string().trim().optional(),
        workflowId: z.string().trim().optional(),
        enableRedBlue: z.boolean().optional().default(false)
      })
      .parse(req.body || {});
    const mission = await runMissionPipeline(body);
    res.status(201).json({ ok: true, mission });
  }));

  // 作战室老板实时插话纠偏
  app.post("/api/bots/missions/:id/intervene", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({ instruction: z.string().trim().min(1).max(1000) }).parse(req.body || {});
    const updated = await interveneMission(String(req.params.id || ""), body.instruction, req.user?.name || "Admin");
    if (!updated) {
      res.status(404).json({ message: "未找到该任务" });
      return;
    }
    res.json({ ok: true, mission: updated });
  }));

  // 审核中心拍板（批准执行 / 驳回）
  app.post("/api/bots/approvals/:id/decide", requireAuth, asyncRoute(async (req, res) => {
    const body = z
      .object({
        decision: z.enum(["approve", "reject"]),
        editedMessage: z.string().max(4000).optional(),
        rejectReason: z.string().max(500).optional()
      })
      .parse(req.body || {});
    const result = decideApproval({
      approvalId: String(req.params.id || ""),
      decision: body.decision,
      editedMessage: body.editedMessage,
      rejectReason: body.rejectReason,
      operatorName: req.user?.name || "Admin"
    });
    if (!result) {
      res.status(404).json({ message: "未找到该审批项" });
      return;
    }
    res.json({ ok: true, ...result });
  }));

  // SOP 工作流：保存 / AI 一句话生成 / 开关切换 / 模拟试跑（不真发）
  app.post("/api/bots/workflows", requireAuth, asyncRoute(async (req, res) => {
    const body = req.body || {};
    if (typeof body.prompt === "string" && body.prompt.trim()) {
      const created = generateSopFromPrompt(body.prompt.trim());
      res.status(201).json({ ok: true, workflow: created });
      return;
    }
    const saved = upsertSopWorkflow(body);
    res.json({ ok: true, workflow: saved });
  }));

  app.post("/api/bots/workflows/:id/toggle", requireAuth, asyncRoute(async (req, res) => {
    const wf = getWorkforceState().workflows.find((w) => w.id === String(req.params.id || ""));
    if (!wf) {
      res.status(404).json({ message: "未找到该 SOP 工作流" });
      return;
    }
    const saved = upsertSopWorkflow({ id: wf.id, name: wf.name, enabled: !wf.enabled });
    res.json({ ok: true, workflow: saved });
  }));

  app.post("/api/bots/workflows/:id/dry-run", requireAuth, asyncRoute(async (req, res) => {
    const customerId = typeof req.body?.customerId === "string" ? req.body.customerId : undefined;
    const result = await dryRunSopWorkflow(String(req.params.id || ""), customerId);
    if (!result) {
      res.status(404).json({ message: "未找到该 SOP 工作流" });
      return;
    }
    res.json({ ok: true, ...result });
  }));

  // 对话式归集工作流为可复用 SOP Skill（支持多轮对话预览 + 最终入库）
  app.post("/api/bots/workflows/crystallize", requireAuth, asyncRoute(async (req, res) => {
    const body = z
      .object({
        missionId: z.string().trim().optional(),
        opinions: z.array(z.string().max(400)).default([]),
        customName: z.string().trim().max(80).optional(),
        save: z.boolean().optional().default(false)
      })
      .parse(req.body || {});
    const result = crystallizeMissionToSop(body);
    res.json({ ok: true, ...result });
  }));

  // 🧠 启动「学习 Bot」：扫描完全解耦的 CRM Capability Hub 并自动给各类 Bot 分配能力
  app.post("/api/bots/learner/sync", requireAuth, asyncRoute(async (_req, res) => {
    const report = runLearnerBotSync();
    res.json({ ok: true, report, domains: getCapabilityDomainSummary(false) });
  }));

  // 验证用：通过解耦网关真实执行任意已分配的 CRM 能力
  app.post("/api/bots/capability-call", requireAuth, asyncRoute(async (req, res) => {
    const body = z
      .object({
        capabilityId: z.string().trim().optional(),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
        path: z.string().trim().optional(),
        query: z.record(z.string()).optional(),
        body: z.unknown().optional()
      })
      .parse(req.body || {});
    const result = await invokeCrmCapability({ ...body, authHeader: req.headers.authorization });
    res.status(result.ok ? 200 : result.status).json(result);
  }));

  // 老板丢糖果 / 丢拖鞋偏好反馈（强化学习记忆）
  app.post("/api/bots/feedback", requireAuth, asyncRoute(async (req, res) => {
    const body = z
      .object({
        missionId: z.string().trim().optional(),
        botId: z.string().trim().optional(),
        kind: z.enum(["candy", "slipper"]),
        note: z.string().max(300).optional()
      })
      .parse(req.body || {});
    const result = recordBossFeedback(body);
    res.json({ ok: true, ...result });
  }));
}
