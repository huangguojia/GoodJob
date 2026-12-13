/**
 * 线索触达文案生成（弹窗「AI 生成」与 CLI `touch:draft` 共用同一套逻辑）。
 *
 * 输入四样：询盘原文、最近一次 AI 背调、账号里保存的模板（给模型参照语气与长度）、提示词。
 * 输出每条线索一份独立文案，而不是所有人共用一份模板。
 *
 * 为什么放在这里而不是各自实现一份：
 * - 弹窗点按钮和命令行跑批必须出一样的结果，否则「命令行调好了、界面上又变了」；
 * - **模型没写成 = 整次停下**：之前是「漏哪条就拿模板补哪条」，界面上标个「模板兜底」，
 *   老板以为 10 条都是 AI 写的，实际可能是 10 条模板。现在一批没写成直接抛错，
 *   一条稿都不给，让调用方明确告诉老板「智能不可用，已停止」。
 */
import { getAiConfig } from "./server-core/ai-config.js";
import { callAiModelResilient } from "./ai-model-runtime.js";
import { companyProfileForTeam, developmentEmailResearchInput, latestBackgroundResearch } from "./server-core/shared-settings.js";
import {
  LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT,
  LEAD_TOUCH_DEFAULT_TEMPLATE,
  parseInquiryForm,
  renderTouchTemplate,
  touchTemplateVars
} from "./lead-touch.js";
import { getStore } from "./store.js";
import type { Lead, SessionUser } from "./types.js";

/** 写稿智能不可用：没有可用模型、全部调不通、或模型漏写线索 → 整次停止，不用模板顶替。 */
export class TouchDraftUnavailableError extends Error {
  readonly code = "AI_UNAVAILABLE";
  readonly detail: string;
  constructor(message: string, detail = "") {
    super(message);
    this.name = "TouchDraftUnavailableError";
    this.detail = detail;
  }
}

export type TouchDraftChannel = "whatsapp" | "email";

export interface TouchDraft {
  leadId: string;
  company: string;
  contact: string;
  country: string;
  subject: string;
  message: string;
  /** ai = 模型写的；template = 模型漏了这条，用模板兜底 */
  source: "ai" | "template";
  chars: number;
}

export interface TouchDraftOptions {
  session: SessionUser;
  leads: Lead[];
  channel: TouchDraftChannel;
  /** 参照模板：模型要照着它的语气和长度写，但不照抄 */
  template?: string;
  /** 这次的定制要求（主推型号 / 交期 / 价格策略…），可为空 */
  prompt?: string;
  /** 指定模型 id / name / model 串，默认按「AI 模型配置」顺序逐个试 */
  model?: string;
  /** 生成前的进度回调，命令行用来打日志、界面用来更新提示 */
  onProgress?: (message: string) => void;
}

export interface TouchDraftResult {
  drafts: TouchDraft[];
  /** 真正跑通的模型名，模板兜底时为 "" */
  model: string;
  template: string;
  prompt: string;
  /** 非空表示这次有部分（或全部）线索没能用 AI 写，调用方要把原因告诉用户 */
  warning?: string;
}

/** 模型经常把 JSON 包在 ```json 里，或前后带解释：只截数组本体 */
export function extractJsonArray(text: string): unknown[] {
  const trimmed = String(text || "").trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function clampText(value: unknown, max: number): string {
  return String(typeof value === "string" ? value : "").replace(/\r\n/g, "\n").trim().slice(0, max);
}

export function buildTouchDraftInstructions(channel: TouchDraftChannel, customPrompt: string, products: string): string {
  const productLine = (products || "在线水分仪、工业称重仪表").replace(/[。.]+$/, "");
  const lines = [
    `你是 LONGTEC（长陆工业）的外贸销售，正在给官网 / 平台询盘表单进来的新线索发第一条英文消息。公司产品线：${productLine}。`,
    channel === "email"
      ? "按给定模板写一封首触邮件正文（≤110 词），并给一个不超过 60 字符的主题。"
      : "按给定模板写一条 WhatsApp 首触消息（≤70 词）。",
    "模板是句式骨架：{{变量}} 的位置用这条线索的表单答案填掉，并把口语化答案改写成通顺英文。",
    "改写示例：pain 原话「It is always to wet」→「the material is always too wet」；method「oven_/_lab_sampling_」→「lab oven testing」。",
    "硬性要求：",
    "1. 严格沿用模板的句子顺序、连接词（that / and）和收尾句；只把 {{变量}} 换成这条线索的事实，不要把整句重写；",
    "   例：模板「I know your pain point that {{pain}} and you use {{method}} now.」→「I know your pain point that the material is always too wet and you use lab oven testing now.」",
    "2. 不加模板里没有的推销话术，不主动提目录 / 报价 / 约见（模板本身有才写）；长度与模板相当，一条消息；",
    "3. 只用询盘表单和背调里确实有的信息，绝不编造型号、参数、价格、认证；模板里写死的产品名原样保留；",
    "4. 称呼用表单 full name 的第一个词；",
    "5. 客户的痛点原话往往很粗（Time / pellets plastics / For farms），要顺成一句自然的不夸大英文，既不照抄也不添油加醋。"
  ];
  if (customPrompt) lines.push("额外要求（优先满足）：", customPrompt);
  lines.push(
    "只返回 JSON 数组，元素形如 {\"leadId\":\"...\",\"subject\":\"...\",\"message\":\"...\"}，",
    "条数和输入线索一一对应，leadId 原样返回。"
  );
  return lines.join("\n");
}

/** 每条线索喂给模型的东西：表单问答 + 背调结论 + 模板渲染样例 */
export async function buildTouchDraftInputs(
  session: SessionUser,
  leads: Lead[],
  template: string
): Promise<Array<Record<string, unknown>>> {
  const inputs: Array<Record<string, unknown>> = [];
  for (const lead of leads) {
    const record = await latestBackgroundResearch(session, "lead", lead.id).catch(() => null);
    const background = record ? developmentEmailResearchInput(record) : null;
    const vars = touchTemplateVars(lead, session.name);
    inputs.push({
      leadId: lead.id,
      company: lead.company || "",
      contact: lead.contact || "",
      country: lead.country || "",
      source: lead.source || lead.sourceChannel || "",
      intent: lead.intent || "",
      /** 表单原始问答：客户自己填的，模型改写时以它为准 */
      form: parseInquiryForm(lead.inquiryContent || lead.remark || ""),
      /** 填模板要用的槽位（已做去下划线等轻量清洗） */
      slots: {
        first: vars.first,
        pain: vars.pain,
        method: vars.method,
        material: vars.material,
        industry: vars.industry
      },
      inquiry: String(lead.inquiryContent || lead.remark || "").slice(0, 800),
      background,
      fallbackTemplate: renderTouchTemplate(template, vars).trim()
    });
  }
  return inputs;
}

export function buildTouchDraftPrompt(
  channel: TouchDraftChannel,
  customPrompt: string,
  products: string,
  template: string,
  inputs: Array<Record<string, unknown>>
): string {
  return [
    buildTouchDraftInstructions(channel, customPrompt, products),
    "",
    "模板（参照语气与长度，不要照抄）：",
    template,
    "",
    "线索输入：",
    JSON.stringify(inputs, null, 1)
  ].join("\n");
}

/**
 * 候选模型：指定项排最前，其次是「AI 模型配置」里的首选（emailDraft 用途），再是其它启用的。
 * 调用时逐个试，谁先回就用谁——本机 CLI 端口没起时能自动落到 API 模型。
 */
function aiCandidates(user: SessionUser, preferred: string) {
  const usable = getStore().aiModelConfigs.filter((item) => item.ownerId === user.id && item.enabled && item.apiKey);
  const picked = preferred
    ? usable.find((item) => item.id === preferred || item.name === preferred || item.model === preferred)
    : null;
  const ordered = picked ? [picked, ...usable.filter((item) => item !== picked)] : [...usable];
  const primary = getAiConfig(user, "emailDraft");
  if (primary?.enabled && primary.apiKey && !ordered.includes(primary)) ordered.unshift(primary);
  return ordered;
}

/**
 * 一批送几条。
 * 10 条线索连询盘 + 背调一起丢给推理模型，单次很容易顶到 120 秒超时或被服务端提前断开；
 * 切成小批既能绕开超时，又能让「写到几条算几条」，没写成的批次退回模板，不至于整批失败。
 */
export const LEAD_TOUCH_DRAFT_BATCH = 4;

export async function generateTouchDrafts(options: TouchDraftOptions): Promise<TouchDraftResult> {
  const { session, leads } = options;
  const channel = options.channel;
  const template = (options.template || "").trim() || LEAD_TOUCH_DEFAULT_TEMPLATE;
  const customPrompt = (options.prompt || "").trim();
  const profile = companyProfileForTeam(session.teamId);

  const candidates = aiCandidates(session, options.model || "");
  if (!candidates.length) {
    throw new TouchDraftUnavailableError(
      "没有启用中的 AI 模型配置，已停止写稿",
      "到「AI 模型配置」里启用一个带 apiKey 的模型再来（不会用模板顶替）"
    );
  }

  const byLead = new Map<string, { subject: string; message: string }>();
  const failures: string[] = [];
  let usedModel = "";

  const batches: Lead[][] = [];
  for (let i = 0; i < leads.length; i += LEAD_TOUCH_DRAFT_BATCH) batches.push(leads.slice(i, i + LEAD_TOUCH_DRAFT_BATCH));

  for (const [index, batch] of batches.entries()) {
    const inputs = await buildTouchDraftInputs(session, batch, template);
    const modelPrompt = buildTouchDraftPrompt(channel, customPrompt, profile.productSummary || "", template, inputs);
    let answer: { content: string; model: string } | null = null;
    for (const config of candidates) {
      try {
        const where = batches.length > 1 ? `第 ${index + 1}/${batches.length} 批（${batch.length} 条）：` : "";
        options.onProgress?.(`${where}${config.name || config.model} 正在写稿…`);
        answer = await callAiModelResilient(config, modelPrompt, 40_000, 180_000);
        usedModel = answer.model || config.model;
        break;
      } catch (error) {
        // 「本机 CLI 端口没起」「接口超时」这类失败很常见：换下一个已启用的模型，别让整批稿卡在一个不通的配置上
        const line = `${config.name || config.model}：${error instanceof Error ? error.message : String(error)}`;
        if (!failures.includes(line)) failures.push(line);
        options.onProgress?.(`${config.name || config.model} 调不通，换下一个…`);
      }
    }
    if (!answer) {
      // 这批模型全没通：整次停下。绝不拿模板补一条假装 AI 写过
      throw new TouchDraftUnavailableError(
        `第 ${index + 1}/${batches.length} 批写稿时模型全部调不通，已停止（没有用模板顶替）`,
        failures.join("\n")
      );
    }
    for (const item of extractJsonArray(answer.content)) {
      if (!item || typeof item !== "object") continue;
      const raw = item as Record<string, unknown>;
      const leadId = clampText(raw.leadId, 80);
      const message = clampText(raw.message, channel === "email" ? 4000 : 1200);
      if (!leadId || !message) continue;
      byLead.set(leadId, { subject: clampText(raw.subject, 160), message });
    }
  }

  const missing = leads.filter((lead) => !byLead.get(lead.id)?.message);
  if (missing.length) {
    throw new TouchDraftUnavailableError(
      `模型只写成 ${leads.length - missing.length}/${leads.length} 条，已停止（没有用模板补齐剩下的 ${missing.length} 条）`,
      `漏写：${missing.slice(0, 5).map((lead) => lead.company || lead.id).join("、")}`
    );
  }

  const drafts: TouchDraft[] = leads.map((lead) => {
    const hit = byLead.get(lead.id)!;
    const message = hit.message;
    return {
      leadId: lead.id,
      company: lead.company || "",
      contact: lead.contact || "",
      country: lead.country || "",
      subject: hit.subject || renderTouchTemplate(LEAD_TOUCH_DEFAULT_EMAIL_SUBJECT, touchTemplateVars(lead, session.name)).trim(),
      message,
      source: "ai",
      chars: message.length
    };
  });

  return { drafts, model: usedModel, template, prompt: customPrompt, warning: "" };
}
