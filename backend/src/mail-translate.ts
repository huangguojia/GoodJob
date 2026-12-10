/**
 * 邮件翻译引擎 —— 三层链：API 精修 → 免费机翻底座 → 本机 CLI 兜底。
 *
 * 逻辑参照私有模块 whatsapp-web-translator（provider.js / fast-base.js / background.js），
 * 但**代码独立、不 import 那个目录**：那个模块是私有资产、不进公开版，
 * 若 CRM 后端反向依赖它，公开副本会因为少文件直接编译失败。
 *
 * 三层的选择口径（与插件 hybrid 模式一致）：
 *   1. API 翻译：团队配了可用的 OpenAI 兼容模型时优先用 —— 质量最好，插件两段式最终
 *      展示的也是 AI 精修后的译文；
 *   2. 免费机翻底座 MyMemory：无需 Key、0.8~4.8 秒出初译，没有模型/API 时用这条；
 *   3. 本机 CLI 兜底：前两条都走不通时最后尝试，成功与否都把引擎名讲清楚。
 *
 * ⚠️ 用户红线：**不管走哪一层，都要说明这次是哪款翻译的**。所以每层都返回
 * `engine` / `engineNote` 两个字段，前端必须原样显示 —— 尤其是「没有模型和 API」
 * 走了机翻或兜底时，用户不能以为这是 AI 翻的。
 */

/** 与插件 provider.js::TRANSLATOR_SYSTEM_PROMPT 逐字相同：同一套译风，译前不推理。 */
export const TRANSLATOR_SYSTEM_PROMPT = [
  "You are a professional B2B trade translator. Translate the user's text into the target language.",
  "Output the translation only: no preamble, no explanation, no notes, no quotes, no original text.",
  "Do not think step by step, do not deliberate, do not restate the request. Translate directly.",
  "Keep names, numbers, currencies, dates, model numbers, URLs and line breaks exactly as they are, and keep the original tone."
].join("\n");

export type MailTranslateTier = "ai" | "mt" | "cli";

/**
 * 用户可选的翻译类型（与翻译插件的引擎选择同口径）：
 *   mt   —— MyMemory 免费机翻（默认：秒出、无需 Key）；
 *   api  —— 只用团队配置的 OpenAI 兼容模型 API 翻译（没配就明确报错，不悄悄换引擎）；
 *   cli  —— 只用本机 CLI 翻译；
 *   auto —— 智能降级链：API 精修 → 机翻 → CLI（老行为，保留给想要「尽力出译文」的场景）。
 * 显式指定时译文就是用户选的那款，绝不静默换成别的引擎再含糊标注。
 */
export type MailTranslateEngineChoice = "mt" | "api" | "cli" | "auto";

export interface MailTranslateApiConfig {
  /** 展示用的模型配置名，如「DeepSeek 主力」 */
  name: string;
  /** 协议：只认 openai-compatible；anthropic / gemini 走机翻，别乱拼请求体 */
  protocol: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface MailTranslateOptions {
  text: string;
  /** 指定源语言码（zh / en / es …）；留空自动判定 */
  sourceLang?: string;
  /** 指定目标语言码；留空按源语言自动选（中文↔英文） */
  targetLang?: string;
  /** 团队配好的 API 模型；没有就传 null，直接走机翻 */
  api?: MailTranslateApiConfig | null;
  /** 翻译类型；缺省 mt（机翻）。显式选择时失败就如实报错，不静默换引擎 */
  engine?: MailTranslateEngineChoice;
  /** CLI 兜底执行器，路由层注入 runCliSummary；测试可注入假实现 */
  runCli?: (prompt: string) => Promise<{ text: string; model?: string }>;
  /** CLI 执行器的展示名（如「WorkBuddy CLI」），用于 engine 标注 */
  cliLabel?: string;
  fetchImpl?: typeof fetch;
}

export interface MailTranslateResult {
  text: string;
  /** 实际走的那层：ai / mt / cli */
  tier: MailTranslateTier;
  /** 引擎短标签，如「DeepSeek · deepseek-chat」「MyMemory 免费机翻」 */
  engine: string;
  /** 引擎说明，尤其要讲清「没有模型和 API 时是哪款翻译的」 */
  engineNote: string;
  sourceLang: string;
  targetLang: string;
  durationMs: number;
}

/** 整段译文的字数上限：挡住误粘贴的整封长信，机翻与 CLI 都按这个裁。 */
export const MAIL_TRANSLATE_TEXT_LIMIT = 8000;

/* ------------------------------------------------------------------ *
 * 语种判定与语言码
 * ------------------------------------------------------------------ */

/** 内部统一短码；MyMemory 对中国大陆简体认 zh-CN（只给 zh 会落到繁体）。 */
export function toBaseLang(language: string): string {
  const short = String(language || "").toLowerCase().replace(/_/gu, "-").split("-")[0];
  if (!short) return "";
  if (short === "zh") return "zh-CN";
  return short;
}

/** 简单语种判定：中日韩字符优先，否则按拉丁字母当英文。够翻译选向用，不追求精确。 */
export function detectMailLanguage(text: string): string {
  const source = String(text || "");
  if (/[\u3040-\u30ff]/u.test(source)) return "ja";
  if (/[\uac00-\ud7af]/u.test(source)) return "ko";
  if (/[\u4e00-\u9fff]/u.test(source)) return "zh";
  if (/[a-zA-Z]/.test(source)) return "en";
  return "";
}

/** 源语言没给定时：中文译英文，其余译中文。 */
export function defaultTargetLang(sourceLang: string): string {
  return toBaseLang(sourceLang) === "zh-CN" ? "en" : "zh-CN";
}

function apiTargetLang(language: string): string {
  const short = String(language || "").toLowerCase().split("-")[0];
  if (short === "zh") return "Simplified Chinese";
  if (short === "en") return "English";
  if (short === "es") return "Spanish";
  if (short === "pt") return "Portuguese";
  if (short === "fr") return "French";
  if (short === "de") return "German";
  if (short === "ja") return "Japanese";
  if (short === "ko") return "Korean";
  if (short === "ru") return "Russian";
  if (short === "ar") return "Arabic";
  return String(language || "English");
}

/* ------------------------------------------------------------------ *
 * 第 1 层：OpenAI 兼容 API 翻译
 * ------------------------------------------------------------------ */

function joinContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : (part as { text?: string })?.text || "")).join("");
  }
  return "";
}

function pickTranslation(payload: unknown): string {
  const choices = (payload as { choices?: Array<{ message?: { content?: unknown }; text?: unknown }> })?.choices;
  const first = choices?.[0];
  return joinContent(first?.message?.content) || joinContent(first?.text) || "";
}

function normalizeApiBase(baseUrl: string): string {
  let url = String(baseUrl || "").trim().replace(/\/+$/u, "");
  if (!url) return "";
  if (/\/chat\/completions$/u.test(url)) return url;
  return `${url}/chat/completions`;
}

/** 一次非流式 API 翻译。任何异常都抛给上层，由编排层降级到机翻。 */
async function translateViaApi(
  config: MailTranslateApiConfig,
  text: string,
  sourceLang: string,
  targetLang: string,
  fetchImpl: typeof fetch
): Promise<string> {
  const endpoint = normalizeApiBase(config.baseUrl);
  if (!endpoint) throw new Error("API 地址为空");
  if (!config.apiKey) throw new Error("API Key 为空");
  if (!config.model) throw new Error("模型名为空");

  const from = sourceLang ? ` from ${apiTargetLang(sourceLang)}` : "";
  const userPrompt = `Translate${from} to ${apiTargetLang(targetLang)}:\n\n${text}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: "system", content: TRANSLATOR_SYSTEM_PROMPT },
          { role: "user", content: userPrompt }
        ]
      }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`API 返回 ${response.status}`);
    const translated = pickTranslation(await response.json()).trim();
    if (!translated) throw new Error("API 没有返回译文");
    return translated;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ *
 * 第 2 层：MyMemory 免费机翻底座
 * ------------------------------------------------------------------ */

const MYMEMORY_URL = "https://api.mymemory.translated.net/get";
/** 匿名额度按字节算，单片 450 字符留余量；超过 8 片说明这不是邮件而是文件，交给 CLI。 */
const CHUNK_CHARS = 450;
const MAX_CHUNKS = 8;

/** 按换行/句号分片，尽量不切断语义；短行攒在一起一次发，别每行一个请求。 */
export function splitForMachineTranslation(text: string): string[] {
  const chunks: string[] = [];
  let buffer = "";
  const push = () => {
    const trimmed = buffer.trim();
    if (trimmed) chunks.push(trimmed);
    buffer = "";
  };
  for (const line of String(text || "").replace(/\r/g, "").split("\n")) {
    let rest = line;
    while (rest.length > CHUNK_CHARS) {
      const window = rest.slice(0, CHUNK_CHARS);
      const at = Math.max(
        window.lastIndexOf(". "),
        window.lastIndexOf("! "),
        window.lastIndexOf("? "),
        window.lastIndexOf("。"),
        window.lastIndexOf("；"),
        window.lastIndexOf("，")
      );
      const cut = at > CHUNK_CHARS / 2 ? at + 1 : CHUNK_CHARS;
      pushChunk(chunks, rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest) {
      if (!buffer) buffer = rest;
      else if (buffer.length + 1 + rest.length <= CHUNK_CHARS) buffer = `${buffer}\n${rest}`;
      else { push(); buffer = rest; }
    }
  }
  push();
  return chunks;
}

function pushChunk(chunks: string[], value: string) {
  const trimmed = value.trim();
  if (trimmed) chunks.push(trimmed);
}

async function translateViaMyMemory(
  text: string,
  sourceLang: string,
  targetLang: string,
  fetchImpl: typeof fetch
): Promise<string> {
  const chunks = splitForMachineTranslation(text).slice(0, MAX_CHUNKS);
  if (!chunks.length) throw new Error("没有可翻译的内容");
  const from = toBaseLang(sourceLang);
  const to = toBaseLang(targetLang);
  const langpair = `${from}|${to}`;
  // 分片并行发：邮件正文比聊天消息长得多，串行一片片等会把「秒出」拖成几十秒
  // （实测一封多段邮件串行 34 秒，并行后只按最慢一片算）。
  const translatedChunks = await Promise.all(chunks.map(async (chunk) => {
    const url = `${MYMEMORY_URL}?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(langpair)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`机翻接口返回 ${response.status}`);
      const payload = await response.json() as {
        responseData?: { translatedText?: string };
        responseStatus?: number;
        responseDetails?: string;
      };
      const translated = String(payload?.responseData?.translatedText || "").trim();
      if (!translated || payload?.responseStatus !== 200) {
        throw new Error(payload?.responseDetails || "机翻没有返回译文");
      }
      return translated;
    } finally {
      clearTimeout(timer);
    }
  }));
  const result = translatedChunks.join("\n").trim();
  if (!result) throw new Error("机翻没有返回译文");
  return result;
}

/* ------------------------------------------------------------------ *
 * 编排：按用户选的翻译类型走对应引擎；auto 才做 API → 机翻 → CLI 降级
 * ------------------------------------------------------------------ */

export async function translateMail(input: MailTranslateOptions): Promise<MailTranslateResult> {
  const started = Date.now();
  const text = String(input.text || "").replace(/\r\n/g, "\n").trim().slice(0, MAIL_TRANSLATE_TEXT_LIMIT);
  if (!text) throw new Error("没有可翻译的内容");

  const sourceLang = String(input.sourceLang || "").trim() || detectMailLanguage(text);
  const targetLang = String(input.targetLang || "").trim() || defaultTargetLang(sourceLang);
  const fetchImpl = input.fetchImpl || fetch;
  const choice: MailTranslateEngineChoice = input.engine === "api" || input.engine === "cli" || input.engine === "auto"
    ? input.engine
    : "mt"; // 默认机翻，乱传的值也按机翻处理
  const finish = (r: Omit<MailTranslateResult, "sourceLang" | "targetLang" | "durationMs">): MailTranslateResult => ({
    ...r, sourceLang, targetLang, durationMs: Date.now() - started
  });

  const tryApi = async (): Promise<string> => {
    const api = input.api;
    if (!api?.apiKey || !api.baseUrl || !api.model || api.protocol !== "openai-compatible") {
      throw new Error("没有配置可用的 API 翻译模型（需在 AI 配置里启用 openai-compatible 协议的模型）");
    }
    return translateViaApi(api, text, sourceLang, targetLang, fetchImpl);
  };
  const tryMt = async (): Promise<string> => translateViaMyMemory(text, sourceLang, targetLang, fetchImpl);
  const tryCli = async (): Promise<string> => {
    if (!input.runCli) throw new Error("本机 CLI 不可用");
    const prompt = [
      "You are a B2B trade translator. Translate the text below into " + apiTargetLang(targetLang) + ".",
      "Reply with the translation ONLY: no preamble, no explanation, no quotes, no original text.",
      "Keep names, numbers, model numbers, URLs and line breaks exactly.",
      "",
      "<TEXT>",
      text,
      "</TEXT>"
    ].join("\n");
    const result = await input.runCli(prompt);
    const translated = String(result?.text || "").trim();
    if (!translated) throw new Error("本机 CLI 没有返回译文");
    return translated;
  };

  /** 把底层异常压成一行用户能读懂的话：去掉堆栈、去掉 Error: 前缀、超时翻译成人话。 */
function humanizeEngineError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || "未知错误");
  const firstLine = raw.split("\n").map((line) => line.trim()).filter(Boolean)[0] || "未知错误";
  const clean = firstLine.replace(/^Error:\s*/u, "").slice(0, 140);
  if (/abort/i.test(clean)) return "请求超时（30 秒无响应），模型服务没有应答";
  return clean || "未知错误";
}

// 显式指定引擎：只走选中的那款，失败如实报错 —— 选了什么就是什么，不悄悄换引擎
  if (choice === "api") {
    try {
      const translated = await tryApi();
      const api = input.api!;
      return finish({
        text: translated,
        tier: "ai",
        engine: `${api.name || "API 模型"} · ${api.model}`,
        engineNote: `已按你的选择用 API 翻译：${api.name || "API 模型"}（${api.model}）`
      });
    } catch (error) {
      throw new Error(`API 翻译失败：${humanizeEngineError(error)}`);
    }
  }

  if (choice === "cli") {
    try {
      const translated = await tryCli();
      return finish({
        text: translated,
        tier: "cli",
        engine: input.cliLabel || "本机 CLI",
        engineNote: `已按你的选择用 ${input.cliLabel || "本机 CLI"} 翻译`
      });
    } catch (error) {
      throw new Error(`CLI 翻译失败：${humanizeEngineError(error)}`);
    }
  }

  // 机翻（默认）：MyMemory 优先，机翻不通时落 CLI 兜底（同为免费/本地通道，不算悄悄换引擎）
  if (choice === "mt") {
    try {
      const translated = await tryMt();
      return finish({
        text: translated,
        tier: "mt",
        engine: "MyMemory 免费机翻",
        engineNote: "本次由 MyMemory 免费机器翻译完成（译文为机译，仅供参考）"
      });
    } catch {
      // 机翻也不通，落到 CLI 兜底
    }
    try {
      const translated = await tryCli();
      return finish({
        text: translated,
        tier: "cli",
        engine: input.cliLabel || "本机 CLI",
        engineNote: `MyMemory 机翻暂不可用，本次由 ${input.cliLabel || "本机 CLI"} 兜底翻译`
      });
    } catch (error) {
      throw new Error(`机翻失败，CLI 兜底也没成功：${humanizeEngineError(error)}`);
    }
  }

  // auto：老的三层降级链，尽力出译文
  try {
    const translated = await tryApi();
    const api = input.api!;
    return finish({
      text: translated,
      tier: "ai",
      engine: `${api.name || "API 模型"} · ${api.model}`,
      engineNote: `由 ${api.name || "API 模型"}（${api.model}）API 翻译`
    });
  } catch {
    // API 失败不报错，静默降级到机翻 —— 用户要的是译文，不是.engineer 的异常栈
  }

  try {
    const translated = await tryMt();
    return finish({
      text: translated,
      tier: "mt",
      engine: "MyMemory 免费机翻",
      engineNote: "本机没有配置可用的翻译模型/API，本次由 MyMemory 免费机器翻译完成（译文为机译，仅供参考）"
    });
  } catch {
    // 机翻也不通，落到 CLI 兜底
  }

  try {
    const translated = await tryCli();
    return finish({
      text: translated,
      tier: "cli",
      engine: input.cliLabel || "本机 CLI",
      engineNote: `API 与免费机翻均不可用，本次由 ${input.cliLabel || "本机 CLI"} 兜底翻译`
    });
  } catch {
    // 三条路都不通，下面统一报错
  }

  throw new Error("翻译失败：没有配置可用的翻译模型/API，免费机翻底座与本机 CLI 都没能返回译文");
}
