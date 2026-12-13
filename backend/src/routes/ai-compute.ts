/** 算力中心：报告、首选算力。切换确认本身走响应头（见 ai-compute.ts）。 */
import type { Express } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import { getAiConfig, getAiConfigs } from "../server-core/ai-config.js";
import { aiEngineAdapterLabel, aiEngineSourceLabel, readTeamAiEngineSettings } from "../ai-engine-settings.js";
import {
  computeCapabilities,
  computeEventsFor,
  computeHealthOf,
  configLabel,
  preferredComputeId,
  setPreferredCompute
} from "../ai-compute.js";
import type { AiModelConfig, SessionUser } from "../types.js";

type Need = "vision" | "webSearch" | "tools";
type UseCase = "leadFinder" | "websiteParse" | "scoring" | "emailDraft" | "exam";

interface FeatureSpec {
  key: string;
  name: string;
  group: string;
  useCase?: UseCase;
  needs?: Need[];
  /** interactive：界面发起，失败弹窗确认；background：后台运行，无法确认 */
  mode: "interactive" | "background" | "mixed";
  onFailure: string;
  note?: string;
}

const FEATURES: FeatureSpec[] = [
  { key: "dev-mail", name: "开发信生成", group: "写作", useCase: "emailDraft", mode: "interactive", onFailure: "弹窗确认切换；取消则用基础模板", note: "团队引擎设为 CLI 时走本机 CLI" },
  { key: "touch-draft", name: "线索触达写稿", group: "写作", useCase: "emailDraft", mode: "interactive", onFailure: "弹窗确认切换（不再自动换下一个模型）" },
  { key: "customer-mail", name: "客户 AI 写信", group: "写作", useCase: "emailDraft", mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "outreach", name: "外联信 / AI 工具写稿", group: "写作", useCase: "emailDraft", mode: "interactive", onFailure: "弹窗确认切换；取消则用模板" },
  { key: "research", name: "AI 背调", group: "研究与获客", useCase: "scoring", needs: ["webSearch"], mode: "mixed", onFailure: "弹窗确认切换；联网不可用时退为「CRM 证据分析」", note: "联网检索仅支持 OpenAI 兼容且通过联网测试的模型" },
  { key: "lead-finder", name: "AI 搜客 / 线索生成", group: "研究与获客", useCase: "leadFinder", needs: ["webSearch"], mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "contact-enrich", name: "联系人补全（联网）", group: "研究与获客", useCase: "leadFinder", needs: ["webSearch"], mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "website-parse", name: "官网联系人提取", group: "研究与获客", useCase: "websiteParse", mode: "mixed", onFailure: "弹窗确认切换" },
  { key: "super-search", name: "超级搜客 · 查询扩展", group: "研究与获客", useCase: "leadFinder", mode: "background", onFailure: "后台任务：失败改用规则规划，记录在报告" },
  { key: "agent", name: "AI 智能体", group: "智能体与 Bot", mode: "interactive", onFailure: "弹窗确认切换（不再自动轮换 3 个模型）" },
  { key: "translate", name: "即刻沟通翻译", group: "沟通", mode: "interactive", onFailure: "弹窗确认切换；取消则用免费机翻" },
  { key: "mail-translate", name: "邮件翻译", group: "沟通", mode: "interactive", onFailure: "按翻译类型；API 失败弹窗确认" },
  { key: "reply-refine", name: "WhatsApp 回复精修", group: "沟通", mode: "interactive", onFailure: "4.5 秒内未完成直接用原稿" },
  { key: "conversation", name: "通讯会话结论", group: "沟通", mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "followup", name: "WhatsApp 跟进摘要", group: "沟通", mode: "background", onFailure: "后台任务：失败只记条数，不编造" },
  { key: "card-ocr", name: "名片识别", group: "识别", needs: ["vision"], mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "ship-ocr", name: "物流单号识别", group: "识别", needs: ["vision"], mode: "interactive", onFailure: "弹窗确认切换" },
  { key: "doc-ocr", name: "外贸单据识别", group: "识别", needs: ["vision"], mode: "interactive", onFailure: "可在弹窗选择算力；百度 / 硅基流动通道单独计费" },
  { key: "exam", name: "考试判分", group: "培训", useCase: "exam", mode: "mixed", onFailure: "后台判分：CLI → 模型 → 采分点规则；手动重批弹窗确认" },
  { key: "kb-training", name: "知识库训练", group: "培训", mode: "background", onFailure: "后台任务：CLI 失败后改用一个已配置模型" },
  { key: "sales", name: "销售蒸馏 / 训练", group: "培训", mode: "interactive", onFailure: "弹窗确认切换；取消则用规则内容" }
];

function publicCompute(config: AiModelConfig, preferredId: string) {
  return {
    id: config.id,
    name: configLabel(config),
    provider: config.provider,
    model: config.model,
    protocol: config.protocol || "openai-compatible",
    enabled: config.enabled,
    hasKey: Boolean(config.apiKey),
    preferred: config.id === preferredId,
    useCases: {
      leadFinder: config.useLeadFinder,
      websiteParse: config.useWebsiteParse,
      scoring: config.useScoring,
      emailDraft: config.useEmailDraft,
      exam: config.useExam
    },
    lastTestStatus: config.lastTestStatus || "untested",
    lastTestAt: config.lastTestAt || "",
    lastTestMessage: (config.lastTestMessage || "").slice(0, 200),
    webSearchStatus: config.webSearchStatus || "untested",
    capabilities: computeCapabilities(config),
    health: computeHealthOf(config.id),
    updatedAt: config.updatedAt
  };
}

function featureRows(user: SessionUser) {
  return FEATURES.map((spec) => {
    const config = getAiConfig(user, spec.useCase);
    const usable = Boolean(config?.enabled && config.apiKey);
    const caps = config ? computeCapabilities(config) : null;
    const gaps = (spec.needs || []).filter((need) => !caps || !caps[need]);
    const health = config ? computeHealthOf(config.id) : null;
    const status: "ready" | "warn" | "down" = !usable
      ? "down"
      : health?.status === "failing" ? "down" : gaps.length || health?.status === "degraded" ? "warn" : "ready";
    return {
      key: spec.key,
      name: spec.name,
      group: spec.group,
      mode: spec.mode,
      onFailure: spec.onFailure,
      note: spec.note || "",
      needs: spec.needs || [],
      gaps,
      status,
      computeId: usable ? config!.id : "",
      computeName: usable ? configLabel(config!) : "",
      computeModel: usable ? config!.model : ""
    };
  });
}

export function registerAiComputeRoutes(app: Express) {
  app.get("/api/ai-compute/report", requireAuth, asyncRoute(async (req, res) => {
    const user = req.user!;
    const preferredId = preferredComputeId(user.id);
    const computes = getAiConfigs(user).map((item) => publicCompute(item, preferredId));
    const events = computeEventsFor(user.id, 60);
    const since = Date.now() - 24 * 3_600_000;
    const recent = events.filter((item) => Date.parse(item.at) >= since);
    const calls = recent.filter((item) => item.mode !== "blocked");
    let engine: { researchSource: string; emailSource: string; cliAdapter: string } | null = null;
    try {
      const settings = await readTeamAiEngineSettings(user.teamId);
      engine = {
        researchSource: aiEngineSourceLabel(settings.researchSource),
        emailSource: aiEngineSourceLabel(settings.emailSource),
        cliAdapter: aiEngineAdapterLabel(settings.cliAdapter)
      };
    } catch {
      engine = null;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({
      generatedAt: new Date().toISOString(),
      preferredId,
      summary: {
        computes: computes.length,
        usable: computes.filter((item) => item.enabled && item.hasKey).length,
        calls24h: calls.length,
        failures24h: calls.filter((item) => !item.ok).length,
        successRate24h: calls.length ? Math.round(calls.filter((item) => item.ok).length / calls.length * 100) : null,
        pendingConfirmations24h: recent.filter((item) => item.mode === "blocked").length,
        backgroundCalls24h: calls.filter((item) => item.mode === "background").length
      },
      computes,
      features: featureRows(user),
      engine,
      events: events.slice(0, 40)
    });
  }));

  app.post("/api/ai-compute/preferred", requireAuth, asyncRoute(async (req, res) => {
    const body = z.object({ id: z.string().max(80).nullable().optional() }).parse(req.body || {});
    const id = String(body.id || "").trim();
    if (id) {
      const config = getStore().aiModelConfigs.find((item) => item.id === id && item.ownerId === req.user!.id);
      if (!config) { res.status(404).json({ message: "找不到这条算力配置" }); return; }
      if (!config.enabled || !config.apiKey) { res.status(400).json({ message: "这条算力未启用或缺少 API Key，不能设为首选" }); return; }
    }
    await setPreferredCompute(req.user!.id, id);
    res.json({ ok: true, preferredId: id });
  }));
}
