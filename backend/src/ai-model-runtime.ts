import { createAiHttpClient } from "./ai-http-security.js";
import {
  aiWebSearchPolicy,
  isOpenAiModelConfig,
  webSearchFailureSuggestion
} from "./ai-web-search-policy.js";
import {
  ProviderContractError,
  providerHttpStatusError,
  type LeadQuery,
  type RawLead
} from "./provider-contract.js";
import type { AiModelConfig } from "./types.js";
import { computeAutoSwitchAllowed, recordComputeCall, resolveComputeForCall } from "./ai-compute.js";

export const AI_MODEL_TIMEOUT_MS = 120_000;

function sanitizedAiErrorText(value: unknown) {
  return String(value || "")
    .replace(/<[^>]+>/gu, " ")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, "Bearer ****")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, "sk-****")
    .replace(/\b(api[_ -]?key|token|secret|password)\s*[:=]\s*[^\s,;]+/giu, "$1=****")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 420);
}

function aiUpstreamErrorDetails(data: unknown, fallback = "") {
  const root = data && typeof data === "object" && !Array.isArray(data)
    ? data as Record<string, unknown>
    : {};
  const nested = root.error && typeof root.error === "object" && !Array.isArray(root.error)
    ? root.error as Record<string, unknown>
    : root;
  return {
    upstreamCode: sanitizedAiErrorText(
      nested.code || nested.type || nested.status || root.code || root.status
    ).slice(0, 100),
    upstreamMessage: sanitizedAiErrorText(
      nested.message || root.message || fallback
    )
  };
}

function modelEndpoint(endpointBase: string, suffix: string) {
  return endpointBase.toLocaleLowerCase("en-US").endsWith(suffix)
    ? endpointBase
    : `${endpointBase}${suffix}`;
}

function reasoningModelWithoutTemperature(model: string) {
  return /^(?:o1|o3|o4|gpt-5)(?:$|[-_.])/iu.test(model.trim());
}

function compatibilityRetryReason(error: unknown) {
  if (!(error instanceof Error)
    || !("httpStatus" in error)
    || ![400, 422].includes(Number((error as { httpStatus?: unknown }).httpStatus))) {
    return false;
  }
  const detail = "upstreamMessage" in error
    ? String((error as { upstreamMessage?: unknown }).upstreamMessage || "")
    : error.message;
  return /(temperature|system.{0,20}role|role.{0,20}system|unsupported.{0,30}(parameter|field)|unknown.{0,20}(parameter|field))/iu.test(detail);
}

/**
 * 有些 OpenAI 兼容网关（Antigravity CLI / Magpie 这类）会把上游拒绝**当成正常回复内容**返回：
 * HTTP 200 + content 里写「⚠ FAILED_PRECONDITION (code 400): User location is not supported」。
 * 不识别这种内容的话，调用方会把错误提示词条当成模型结论（连通性测试还会显示「通过」）。
 */
const PROVIDER_FAILURE_CONTENT = /^\s*[⚠!]\s*(FAILED_PRECONDITION|PERMISSION_DENIED|RESOURCE_EXHAUSTED|UNAVAILABLE|INVALID_ARGUMENT|INTERNAL)\b/i;
const PROVIDER_REGION_CONTENT = /location is not supported|not eligible for this service|地区|区域不支持/i;

export function providerFailureMessage(content: string): string {
  const text = content.trim();
  if (!text) return "";
  if (!PROVIDER_FAILURE_CONTENT.test(text) && !(text.startsWith("⚠") && PROVIDER_REGION_CONTENT.test(text))) return "";
  return text.replace(/\s+/g, " ").slice(0, 200);
}

function aiResponseInvalid(message: string) {
  return new ProviderContractError({
    code: "AI_MODEL_RESPONSE_INVALID",
    retryable: false,
    retryAfterAt: null,
    publicMessage: message,
    httpStatus: 200,
    phase: "search"
  });
}

// provider-http-client 在 AbortSignal 触发/超时时只会抛 "Provider request aborted"
// / "Provider request timeout"，对用户毫无信息量。这里转成可行动的超时提示。
export function withFriendlyAiTimeout(error: unknown, timeoutMs: number): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "Provider request aborted" || message === "Provider request timeout") {
    return new Error(
      `AI 模型响应超时（${Math.round(timeoutMs / 1000)} 秒内未返回结果）。请重试一次、缩短输入描述，或在「AI 模型配置」更换响应更快的模型`
    );
  }
  return error;
}

/**
 * 对外入口：先过算力调度（界面点选的算力 / 失败后暂停等确认），再真正调用，并记进健康报告。
 * 测试注入 fetcher 时直通，不参与调度。
 */
export async function callAiModel(
  config: AiModelConfig,
  prompt: string,
  maxInputChars = 12_000,
  fetcher?: (url: string, init?: RequestInit) => Promise<globalThis.Response>,
  timeoutMs = AI_MODEL_TIMEOUT_MS,
  maxTokens?: number
): Promise<string> {
  if (fetcher) return callAiModelDirect(config, prompt, maxInputChars, fetcher, timeoutMs, maxTokens);
  const effective = resolveComputeForCall(config);
  const startedAt = Date.now();
  try {
    const content = await callAiModelDirect(effective, prompt, maxInputChars, undefined, timeoutMs, maxTokens);
    recordComputeCall(effective, { ok: true, latencyMs: Date.now() - startedAt });
    return content;
  } catch (error) {
    recordComputeCall(effective, { ok: false, latencyMs: Date.now() - startedAt, error });
    throw error;
  }
}

async function callAiModelDirect(
  config: AiModelConfig,
  prompt: string,
  maxInputChars = 12_000,
  fetcher?: (
    url: string,
    init?: RequestInit
  ) => Promise<globalThis.Response>,
  timeoutMs = AI_MODEL_TIMEOUT_MS,
  /**
   * 输出上限（OpenAI 兼容协议用）。
   * 不传时沿用服务端默认——但推理型模型（如 gpt-5.6-sol）会一直思考到超时，
   * 实测同一个 prompt 加 max_tokens 后 30 秒返回、不加则 75 秒仍无响应。
   * 需要结构化输出的调用（SOP 生成、意图分类）必须显式传这个值。
   */
  maxTokens?: number
) {
  const protocol = config.protocol || "openai-compatible";
  const endpointBase = config.baseUrl.replace(/\/+$/, "");
  const secureClient = fetcher ? null : createAiHttpClient(endpointBase);
  const request = fetcher
    || ((url: string, init?: RequestInit) =>
      secureClient!.fetch(url, init));
  const controller = new AbortController();
  const effectiveTimeoutMs = Math.max(1_000, Math.min(AI_MODEL_TIMEOUT_MS, timeoutMs));
  const timeout = setTimeout(
    () => controller.abort(),
    effectiveTimeoutMs
  );
  try {
    if (protocol === "anthropic") {
      const response = await request(modelEndpoint(endpointBase, "/messages"), {
        method: "POST",
        signal: controller.signal,
        headers: {
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          model: config.model,
          // 以前固定 800：SOP、开发信、背调这类长输出会被截断成半截 JSON。调用方给了上限就用，否则给足 4096。
          max_tokens: typeof maxTokens === "number" && maxTokens > 0 ? Math.max(maxTokens, 256) : 4096,
          temperature: config.temperature ?? 0.1,
          system:
            "你擅长整理授权 API、搜索服务和用户提供的结构化资料。"
            + "不得声称访问过企业网页，输出必须可被 JSON.parse 解析。",
          messages: [{
            role: "user",
            content: prompt.slice(0, maxInputChars)
          }]
        })
      });
      const data = await readAiJson<{
        content?: Array<{ type?: string; text?: string }>;
      }>(response);
      const content = data.content
        ?.map((item) => item.text || "")
        .join("\n")
        .trim() || "";
      if (!content) throw aiResponseInvalid("AI 模型返回为空，请检查模型是否支持当前对话协议");
      return content;
    }
    if (protocol === "gemini") {
      const endpoint =
        `${endpointBase}/models/${encodeURIComponent(config.model)}:generateContent`;
      const response = await request(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": config.apiKey
        },
        body: JSON.stringify({
          generationConfig: {
            temperature: config.temperature ?? 0.1,
            ...(typeof maxTokens === "number" && maxTokens > 0 ? { maxOutputTokens: maxTokens } : {})
          },
          contents: [{
            role: "user",
            parts: [{
              text:
                "你擅长整理授权 API、搜索服务和用户提供的结构化资料。"
                + "不得声称访问过企业网页。"
                + "输出必须可被 JSON.parse 解析。\n"
                + prompt.slice(0, maxInputChars)
            }]
          }]
        })
      });
      const data = await readAiJson<{
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      }>(response);
      const content = data.candidates?.[0]?.content?.parts
        ?.map((item) => item.text || "")
        .join("\n")
        .trim() || "";
      if (!content) throw aiResponseInvalid("AI 模型返回为空，请检查 Gemini 协议和模型名称");
      return content;
    }
    const systemPrompt =
      "你擅长整理授权 API、搜索服务和用户提供的结构化资料。"
      + "不得声称访问过企业网页。"
      + "输出必须可被 JSON.parse 解析。";
    const endpoint = modelEndpoint(endpointBase, "/chat/completions");
    type CompatibleContentPart = { text?: string; value?: string; content?: unknown };
    type CompatibleToolCall = { function?: { arguments?: string } };
    type CompatibleMessage = {
      content?: string | CompatibleContentPart[] | CompatibleContentPart;
      reasoning_content?: string | CompatibleContentPart[];
      reasoning?: string | CompatibleContentPart[];
      analysis?: string | CompatibleContentPart[];
      tool_calls?: CompatibleToolCall[];
      refusal?: string;
    };
    type CompatibleCompletion = {
      choices?: Array<{
        message?: CompatibleMessage;
        delta?: CompatibleMessage;
        text?: string;
        finish_reason?: string;
      }>;
      output_text?: string;
      response?: string | CompatibleContentPart[] | CompatibleContentPart;
    };
    const contentText = (value: unknown): string => {
      if (Array.isArray(value)) return value.map((item) => contentText(item)).filter(Boolean).join("\n");
      if (typeof value === "string") return value;
      if (!value || typeof value !== "object") return "";
      const item = value as Record<string, unknown>;
      return contentText(item.text) || contentText(item.value) || contentText(item.content);
    };
    const completionText = (data: CompatibleCompletion) => {
      const choice = data.choices?.[0];
      const primary = contentText(choice?.message?.content)
        || contentText(choice?.delta?.content)
        || contentText(choice?.text)
        || contentText(data.output_text)
        || contentText(data.response)
        || contentText(choice?.message?.tool_calls?.[0]?.function?.arguments);
      if (primary.trim()) return primary;
      const reasoning = contentText(choice?.message?.reasoning_content)
        || contentText(choice?.message?.reasoning)
        || contentText(choice?.message?.analysis)
        || contentText(choice?.delta?.reasoning_content)
        || contentText(choice?.delta?.reasoning)
        || contentText(choice?.delta?.analysis);
      return reasoning.includes("{") && reasoning.includes("}") ? reasoning : "";
    };
    const requestCompletion = async (compatibilityMode: boolean, repairMode = false) => {
      const userPrompt = repairMode
        ? `上一次响应以 finish_reason=stop 结束但没有可用内容。请重新完成任务，只输出一个完整 JSON 对象，不要只输出思考过程，也不要留空。\n${prompt.slice(0, maxInputChars)}`
        : prompt.slice(0, maxInputChars);
      const body: Record<string, unknown> = {
        model: config.model,
        messages: compatibilityMode
          ? [{ role: "user", content: `${systemPrompt}\n${userPrompt}` }]
          : [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt }
            ]
      };
      if (!compatibilityMode && !reasoningModelWithoutTemperature(config.model)) {
        body.temperature = config.temperature ?? 0.1;
      }
      // 推理型模型不设上限会无限思考；结构化输出场景显式限流
      if (typeof maxTokens === "number" && maxTokens > 0) {
        body.max_tokens = maxTokens;
      }
      const response = await request(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json"
        },
        body: JSON.stringify(body)
      });
      return readAiJson<CompatibleCompletion>(response);
    };
    let data: CompatibleCompletion;
    try {
      data = await requestCompletion(false);
    } catch (error) {
      if (!compatibilityRetryReason(error)) throw error;
      data = await requestCompletion(true);
    }
    let content = completionText(data);
    if (!content.trim()) {
      data = await requestCompletion(true, true);
      content = completionText(data);
    }
    if (!content.trim()) {
      const finishReason = String(data.choices?.[0]?.finish_reason || "unknown");
      const refusal = String(data.choices?.[0]?.message?.refusal || "").trim();
      const fields = Object.keys(data.choices?.[0]?.message || {}).slice(0, 8).join(",") || "none";
      throw aiResponseInvalid(`AI 模型在一次修复重试后仍未返回可用内容（finish_reason=${finishReason}，message_fields=${fields}${refusal ? `，refusal=${refusal.slice(0, 120)}` : ""}）；运行时将改用确定性证据和基础执行继续处理`);
    }
    const providerFailure = providerFailureMessage(content);
    if (providerFailure) throw aiResponseInvalid(`AI 通道拒绝了本次请求：${providerFailure}`);
    return content;
  } catch (error) {
    throw withFriendlyAiTimeout(error, effectiveTimeoutMs);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Antigravity 的 Gemini 池额度用尽时，上游返回的是「User location is not supported」这类
 * 与额度无关的文案。为了不让背调/host 流程在额度窗口用完时整段退化成「未联网」，
 * Gemini 模型失败后自动改由同一条本机通道上的非 Gemini 模型接管（默认 Claude Sonnet 4.6）。
 * 额度恢复后下一次调用会先试 Gemini，命中即用回，无需人工切换。
 * 置 AGY_GEMINI_FALLBACK_MODEL="" 可关闭该接管。
 */
const AGY_GEMINI_FALLBACK_MODEL = "agy-cli/claude-sonnet-4-6";
const AI_QUOTA_OR_REGION_FAILURE = /额度|配额|quota|exhaust|location|地区|region|FAILED_PRECONDITION|RESOURCE_EXHAUSTED|PERMISSION_DENIED/iu;

export function aiFallbackModelFor(config: AiModelConfig): string {
  if (!/^agy-cli\//iu.test(config.model) || !/gemini/iu.test(config.model)) return "";
  const override = process.env.AGY_GEMINI_FALLBACK_MODEL;
  if (override !== undefined) return override.trim();
  return AGY_GEMINI_FALLBACK_MODEL;
}

export async function callAiModelResilient(
  config: AiModelConfig,
  prompt: string,
  maxInputChars = 12_000,
  timeoutMs = AI_MODEL_TIMEOUT_MS,
  maxTokens?: number
): Promise<{ content: string; model: string; fallbackUsed: boolean }> {
  try {
    const content = await callAiModel(config, prompt, maxInputChars, undefined, timeoutMs, maxTokens);
    return { content, model: config.model, fallbackUsed: false };
  } catch (error) {
    const fallback = aiFallbackModelFor(config);
    const detail = error instanceof Error ? error.message : String(error);
    // 界面请求里不做隐式换模型：交给前端弹窗，由人确认切换
    if (!fallback || fallback === config.model || !AI_QUOTA_OR_REGION_FAILURE.test(detail) || !computeAutoSwitchAllowed()) throw error;
    const content = await callAiModel({ ...config, model: fallback }, prompt, maxInputChars, undefined, timeoutMs, maxTokens);
    return { content, model: fallback, fallbackUsed: true };
  }
}

export interface AiWebSearchCitation {
  title: string;
  url: string;
  startIndex: number;
  endIndex: number;
}

export interface AiWebSearchResult {
  content: string;
  citations: AiWebSearchCitation[];
  queries: string[];
  usedSearch: boolean;
}

export async function callAiModelWithWebSearch(
  config: AiModelConfig,
  prompt: string,
  maxInputChars = 12_000,
  fetcher?: (url: string, init?: RequestInit) => Promise<globalThis.Response>,
  timeoutMs = 90_000
): Promise<AiWebSearchResult> {
  if (fetcher) return callAiModelWithWebSearchDirect(config, prompt, maxInputChars, fetcher, timeoutMs);
  const effective = resolveComputeForCall(config);
  const startedAt = Date.now();
  try {
    const result = await callAiModelWithWebSearchDirect(effective, prompt, maxInputChars, undefined, timeoutMs);
    recordComputeCall(effective, { ok: true, latencyMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    recordComputeCall(effective, { ok: false, latencyMs: Date.now() - startedAt, error });
    throw error;
  }
}

async function callAiModelWithWebSearchDirect(
  config: AiModelConfig,
  prompt: string,
  maxInputChars = 12_000,
  fetcher?: (url: string, init?: RequestInit) => Promise<globalThis.Response>,
  timeoutMs = 90_000
): Promise<AiWebSearchResult> {
  if ((config.protocol || "openai-compatible") !== "openai-compatible") {
    throw new ProviderContractError({
      code: "PROVIDER_POLICY_BLOCKED",
      retryable: false,
      retryAfterAt: null,
      publicMessage: "当前模型协议尚不支持原生 Web Search",
      httpStatus: null,
      phase: "search"
    });
  }
  const endpointBase = config.baseUrl.replace(/\/+$/, "");
  const endpoint = modelEndpoint(endpointBase, "/responses");
  const secureClient = fetcher ? null : createAiHttpClient(endpointBase);
  const request = fetcher || ((url: string, init?: RequestInit) => secureClient!.fetch(url, init));
  const controller = new AbortController();
  const webSearchTimeoutMs = Math.max(1_000, Math.min(AI_MODEL_TIMEOUT_MS, timeoutMs));
  const timeout = setTimeout(() => controller.abort(), webSearchTimeoutMs);
  try {
    const response = await request(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: config.model,
        input: [
          {
            role: "system",
            content: [{
              type: "input_text",
              text: "你是企业尽调分析师。必须使用 Web Search 获取公开网络信息，只引用搜索工具返回的来源；无法确认的事实必须标记为待核实。"
            }]
          },
          {
            role: "user",
            content: [{ type: "input_text", text: prompt.slice(0, maxInputChars) }]
          }
        ],
        tools: [{ type: "web_search" }],
        tool_choice: "auto"
      })
    });
    const data = await readAiJson<{
      output_text?: string;
      output?: Array<{
        type?: string;
        action?: { query?: string };
        content?: Array<{
          type?: string;
          text?: string;
          annotations?: Array<{
            type?: string;
            title?: string;
            url?: string;
            start_index?: number;
            end_index?: number;
          }>;
        }>;
      }>;
    }>(response);
    const output = data.output || [];
    const textParts = output
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content || [])
      .filter((item) => item.type === "output_text" && typeof item.text === "string");
    const content = (data.output_text || textParts.map((item) => item.text || "").join("\n")).trim();
    const seenUrls = new Set<string>();
    const citations = textParts.flatMap((item) => item.annotations || []).flatMap((annotation) => {
      if (annotation.type !== "url_citation" || !annotation.url || seenUrls.has(annotation.url)) return [];
      let url: URL;
      try {
        url = new URL(annotation.url);
      } catch {
        return [];
      }
      if (url.protocol !== "https:" || url.username || url.password) return [];
      seenUrls.add(url.toString());
      return [{
        title: String(annotation.title || url.hostname).trim().slice(0, 200),
        url: url.toString(),
        startIndex: Number(annotation.start_index || 0),
        endIndex: Number(annotation.end_index || 0)
      }];
    });
    const queries = [...new Set(output
      .filter((item) => item.type === "web_search_call")
      .map((item) => String(item.action?.query || "").trim())
      .filter(Boolean))];
    const usedSearch = output.some((item) => item.type === "web_search_call");
    if (!content) throw aiResponseInvalid("联网模型没有返回可用内容");
    return { content, citations, queries, usedSearch };
  } catch (error) {
    throw withFriendlyAiTimeout(error, webSearchTimeoutMs);
  } finally {
    clearTimeout(timeout);
  }
}

export function aiHttpErrorMessage(status: number) {
  if ([401, 403].includes(status)) {
    return "模型认证失败，请检查 API Key 和账号权限";
  }
  if (status === 404) {
    return "模型接口或模型名称不存在，请检查 Base URL 和 Model";
  }
  if (status === 429) {
    return "模型请求过于频繁或额度不足，请稍后重试并检查配额";
  }
  if (status >= 500) return "模型服务暂时不可用，请稍后重试";
  if (status >= 400) {
    return "模型请求参数不被接受，请检查协议、模型名称和配置";
  }
  return `模型接口返回 HTTP ${status}`;
}

export async function readAiJson<T>(
  response: globalThis.Response
): Promise<T> {
  const contentType = response.headers.get("content-type") || "";
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (!response.ok) {
      throw providerHttpStatusError(response, "AI 模型", aiUpstreamErrorDetails(
        null,
        contentType.includes("text/html") || text.trim().startsWith("<")
          ? "接口返回 HTML 页面而不是 JSON，Base URL 可能不是模型 API 地址"
          : `接口返回非 JSON 错误正文：${text}`
      ));
    }
    if (contentType.includes("text/html")
      || text.trim().startsWith("<")) {
      throw aiResponseInvalid(
        "接口返回 HTML 页面而不是 JSON，请检查 Base URL 是否填写为 API 地址"
      );
    }
    throw aiResponseInvalid("AI 模型返回内容不是有效 JSON，请检查协议与模型兼容性");
  }
  if (!response.ok) {
    throw providerHttpStatusError(
      response,
      "AI 模型",
      aiUpstreamErrorDetails(data)
    );
  }
  return data as T;
}

/**
 * 保守修复模型输出的 JSON 语法（只在 `JSON.parse` 失败后使用）：
 *
 * 1. 字符串**外部**的全角标点还原成半角（`｛｝［］：，""`）——中文提示词下模型很容易
 *    把冒号、逗号打成全角，这是实测中最常见的失败原因；
 * 2. 字符串**内部**的裸换行 / 制表符等控制字符按 JSON 规范转义——模型把一段多行文本
 *    原样塞进值时必然触发，JSON.parse 会直接拒绝；
 * 3. 丢弃尾随逗号（`{"a":1,}`）。
 *
 * 只做这些确定性修复：不猜内容、不给缺失的引号补引号、不尝试「大致理解」。
 */
export function repairJsonText(text: string) {
  const outsideReplacements: Record<string, string> = {
    "｛": "{", "｝": "}", "［": "[", "］": "]", "：": ":", "，": ",",
    "“": '"', "”": '"', "＂": '"', "‘": "'", "’": "'"
  };
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) {
        out += character;
        escaped = false;
        continue;
      }
      if (character === "\\") {
        out += character;
        escaped = true;
        continue;
      }
      if (character === '"') {
        out += character;
        inString = false;
        continue;
      }
      if (character === "\n") {
        out += "\\n";
        continue;
      }
      if (character === "\r") {
        out += "\\r";
        continue;
      }
      if (character === "\t") {
        out += "\\t";
        continue;
      }
      const code = text.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) {
        out += " ";
        continue;
      }
      out += character;
      continue;
    }
    if (character === '"') {
      out += character;
      inString = true;
      continue;
    }
    // 先把全角标点还原成半角，再判断是不是尾随逗号——否则「，｝」这种全角写法会漏掉
    const mapped = outsideReplacements[character] ?? character;
    if (mapped === ",") {
      let next = index + 1;
      while (next < text.length && /\s/u.test(text[next])) next += 1;
      const nextCharacter = outsideReplacements[text[next]] ?? text[next];
      if (nextCharacter === "}" || nextCharacter === "]") continue;
    }
    out += mapped;
  }
  return out;
}

function scanJsonObject(source: string) {
  for (let start = source.indexOf("{"); start >= 0; start = source.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < source.length; index += 1) {
      const character = source[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth !== 0) continue;
        try {
          return JSON.parse(source.slice(start, index + 1)) as Record<string, unknown>;
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

export function extractJsonObject(content: string) {
  const source = content
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  const direct = scanJsonObject(source);
  if (direct) return direct;
  // 原样解析不出来时，再试一次「修复标点 / 转义裸换行 / 去尾随逗号」的版本。
  // 这一步必须作用在**整段文本**上：模型把首字符写成全角 ｛ 时，连起点都定位不到。
  const repaired = scanJsonObject(repairJsonText(source));
  if (repaired) return repaired;
  throw new Error("AI JSON missing or invalid");
}

export async function aiGenerateLeads(
  query: LeadQuery,
  config: AiModelConfig,
  fetcher?: (
    url: string,
    init?: RequestInit
  ) => Promise<globalThis.Response>,
  timeoutMs = AI_MODEL_TIMEOUT_MS
): Promise<RawLead[]> {
  const count = Math.min(query.limit, 12);
  const prompt = [
    "你是资深外贸获客研究助手。根据客户画像列出真实、可能存在的目标公司。",
    "严格只返回 JSON，不要解释、不要 Markdown。",
    "JSON 结构：{\"companies\":[{\"company\":\"\",\"website\":\"\",\"country\":\"\",\"business\":\"\",\"description\":\"\"}]}",
    "只给有把握真实存在的公司；官网不确定就留空，禁止编造域名、邮箱、电话或联系人。",
    `目标公司数量：${count}`,
    `产品/关键词：${query.productKeywords || "未指定"}`,
    `国家/地区：${query.countries || "未指定"}`,
    `行业/场景：${query.industry || "未指定"}`,
    `客户类型：${query.customerType || "未指定"}`,
    `获客目标：${query.goal || "未指定"}`,
    `排除：${query.excludeKeywords || "无"}`
  ].join("\n");
  const requiresWebSearch = isOpenAiModelConfig(config);
  let content = "";
  let citedWebsites: string[] = [];
  if (requiresWebSearch) {
    const policy = aiWebSearchPolicy(config);
    if (!policy.ready) {
      throw new ProviderContractError({
        code: policy.reasonCode,
        retryable: false,
        retryAfterAt: null,
        publicMessage: `${policy.message}${webSearchFailureSuggestion(policy)}`,
        httpStatus: null,
        phase: "search"
      });
    }
    const webInstruction = [
      prompt,
      "必须先使用 Web Search，再生成候选公司。",
      "officialWebsite 只能填写搜索引用中出现的企业官网 URL；没有对应引用就留空。",
      "不要把目录、社交平台、新闻、百科或经销商页面当作企业官网。"
    ].join("\n");
    let webResult = await callAiModelWithWebSearch(
      config,
      webInstruction,
      4_000,
      fetcher,
      timeoutMs
    );
    if (!webResult.usedSearch || !webResult.citations.length) {
      // 中转站/上游偶发返回不带 url_citation 注解的响应（间歇性劣化）。
      // 单次失败就判死会浪费整次搜客运行，这里带强化指令重试一次。
      webResult = await callAiModelWithWebSearch(
        config,
        [
          webInstruction,
          "上一次响应没有携带 Web Search 的 url_citation 引用注解，系统无法采信任何官网。",
          "请务必先调用 Web Search 工具，再基于本次搜索返回的来源生成候选公司；最终输出中的每个网址都必须能在本次搜索结果的 url_citation 注解中找到。"
        ].join("\n"),
        4_000,
        fetcher,
        timeoutMs
      );
    }
    if (!webResult.usedSearch || !webResult.citations.length) {
      throw new ProviderContractError({
        code: "AI_WEB_SEARCH_NO_CITATION",
        retryable: false,
        retryAfterAt: null,
        publicMessage: "OpenAI 模型两次均未返回 Web Search 引用，无法确认官网；请重试一次，或在「AI 模型配置」点击“测试连接”检查 Responses API Web Search 权限，或更换响应稳定的模型/中转站。",
        httpStatus: null,
        phase: "search"
      });
    }
    content = webResult.content;
    citedWebsites = webResult.citations.map((item) => item.url);
  } else {
    content = await callAiModel(
      config,
      prompt,
      4_000,
      fetcher,
      timeoutMs
    );
  }
  let parsed: { companies?: unknown };
  try {
    parsed = extractJsonObject(content) as { companies?: unknown };
  } catch {
    throw aiResponseInvalid("AI 模型已响应，但未返回可解析的公司 JSON，请检查模型能力或更换模型");
  }
  const companies = Array.isArray(parsed.companies)
    ? parsed.companies
    : [];
  return companies
    .slice(0, count)
    .map((raw): RawLead => {
      const item = (raw || {}) as Record<string, unknown>;
      const firstCountry =
        query.countries.split(/,|，/)[0]?.trim() || "未知";
      const detail = String(item.description || "").trim();
      const proposedWebsite = String(item.website || item.officialWebsite || "").trim();
      let officialWebsite = "";
      if (proposedWebsite && citedWebsites.length) {
        try {
          const proposed = new URL(proposedWebsite);
          const match = citedWebsites.find((cited) => {
            try {
              return new URL(cited).origin === proposed.origin;
            } catch {
              return false;
            }
          });
          officialWebsite = match || "";
        } catch {
          officialWebsite = "";
        }
      }
      const unverifiedWebsiteNote = proposedWebsite && !officialWebsite
        ? `AI 提供候选官网（未被 Web Search 引用确认）：${proposedWebsite}`
        : "";
      return {
        company: String(item.company || "").trim(),
        officialWebsite,
        website: officialWebsite,
        country: String(item.country || firstCountry).trim(),
        business: String(
          item.business
          || query.productKeywords
          || "待核实业务"
        ).trim(),
        contact: "待维护",
        contactInfo: "",
        description: [
          detail ? `${detail}（AI 生成，待核实）` : "AI 生成候选，待核实。",
          unverifiedWebsiteNote
        ].filter(Boolean).join("；"),
        confidence: 58,
        sourceUrl: "",
        recordType: "assisted_suggestion",
        evidenceSummary: [
          detail || "AI 生成候选",
          officialWebsite
            ? "官网来自 Web Search 引用，并仍需名称与域名评分确认"
            : "尚未完成官网引用核验"
        ].join("；"),
        matchedFields: [
          "company",
          ...(officialWebsite ? ["officialWebsite"] : []),
          "country",
          "business"
        ]
      };
    })
    .filter((lead) => lead.company);
}
