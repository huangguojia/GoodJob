/**
 * WhatsApp 即刻沟通 · 双引擎双向自动翻译服务
 * - 优先使用系统已配置的 AI 大模型（外贸专业语境）
 * - 未配置 AI Key 时自动降级至免 Key 公共翻译通道（Google GTX / MyMemory），开箱即用
 * - 支持自动识别中文/外语、根据客户国家自动匹配目标语种、内存缓存去重
 */
import { callAiModel } from "./ai-model-runtime.js";
import type { SessionUser } from "./types.js";
import { getAiConfig } from "./server-core.js";

export interface WaTranslateSettings {
  autoTranslateInbound: boolean;
  autoTranslateOutbound: boolean;
  outboundTargetLang: string; // "auto" | "en" | "es" | "fr" | "de" | "ar" | "ru" | "ja" | "ko" | "pt"
}

export const DEFAULT_WA_TRANSLATE_SETTINGS: WaTranslateSettings = {
  autoTranslateInbound: true,
  autoTranslateOutbound: false,
  outboundTargetLang: "auto"
};

const LANG_LABELS: Record<string, string> = {
  "zh-CN": "简体中文",
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  ar: "Arabic",
  ru: "Russian",
  ja: "Japanese",
  ko: "Korean",
  pt: "Portuguese"
};

const translateCache = new Map<string, { translated: string; engine: "ai" | "google-free" | "mymemory" }>();
const MAX_CACHE = 500;

export function isMostlyChinese(text: string): boolean {
  const s = String(text || "").trim();
  if (!s) return false;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (s.match(/[A-Za-z\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff]/g) || []).length;
  if (cjk === 0) return false;
  if (latin === 0) return true;
  return cjk / (cjk + latin) >= 0.35;
}

export function inferTargetLangByCountry(country: string): string {
  const c = String(country || "").toLowerCase();
  if (!c) return "en";
  if (/德|german|austria|奥地利|瑞士|switz/.test(c)) return "de";
  if (/法|france|french|比利时|belgium/.test(c)) return "fr";
  if (/西班|spain|墨西哥|mexico|哥伦比亚|colombia|阿根廷|argentina|智利|chile|秘鲁|peru/.test(c)) return "es";
  if (/巴西|brazil|葡萄|portugal/.test(c)) return "pt";
  if (/阿联酋|uae|迪拜|dubai|沙特|saudi|埃及|egypt|摩洛哥|morocco|伊拉克|卡塔尔|科威特|阿曼|约旦/.test(c)) return "ar";
  if (/俄|russia|白俄|哈萨克/.test(c)) return "ru";
  if (/日本|japan/.test(c)) return "ja";
  if (/韩|korea/.test(c)) return "ko";
  return "en";
}

function setCache(key: string, val: { translated: string; engine: "ai" | "google-free" | "mymemory" }) {
  if (translateCache.size >= MAX_CACHE) {
    const firstKey = translateCache.keys().next().value;
    if (firstKey) translateCache.delete(firstKey);
  }
  translateCache.set(key, val);
}

async function translateViaGoogleFree(text: string, targetLang: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0" }
    });
    if (!res.ok) return "";
    const json = (await res.json()) as unknown;
    if (!Array.isArray(json) || !Array.isArray(json[0])) return "";
    const joined = (json[0] as unknown[])
      .map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
      .join("")
      .trim();
    return joined;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function translateViaMyMemory(text: string, targetLang: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const src = isMostlyChinese(text) ? "zh-CN" : "en";
    const tl = targetLang === "zh-CN" ? "zh-CN" : targetLang;
    if (src === tl) return "";
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0, 480))}&langpair=${encodeURIComponent(`${src}|${tl}`)}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return "";
    const json = (await res.json()) as { responseData?: { translatedText?: string } };
    const out = String(json?.responseData?.translatedText || "").trim();
    if (!out || /MYMEMORY WARNING/i.test(out)) return "";
    return out;
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export async function translateWhatsappText(
  user: SessionUser,
  text: string,
  targetLang = "zh-CN"
): Promise<{ translated: string; engine: "ai" | "google-free" | "mymemory" | "none"; targetLang: string }> {
  const trimmed = String(text || "").trim();
  if (!trimmed) return { translated: "", engine: "none", targetLang };

  // 目标是中文且原文已主要是中文，无需翻译
  if (targetLang === "zh-CN" && isMostlyChinese(trimmed)) {
    return { translated: "", engine: "none", targetLang };
  }

  const cacheKey = `${targetLang}::${trimmed}`;
  const cached = translateCache.get(cacheKey);
  if (cached) {
    return { translated: cached.translated, engine: cached.engine, targetLang };
  }

  // 1. 优先尝试用户配置的 AI 模型
  const config = getAiConfig(user);
  if (config?.enabled && config.apiKey) {
    const langName = LANG_LABELS[targetLang] || targetLang;
    const prompt = `你是资深外贸翻译官。请将下面这段 WhatsApp 沟通内容精准、自然地翻译成${langName}，保留型号、数量、价格、贸易术语（如 FOB/CIF/MOQ）。只输出译文本身，不要任何解释或引号：\n\n${trimmed}`;
    try {
      const aiOut = (await callAiModel(config, prompt, 6000)).trim().replace(/^["'「]|["'」]$/g, "");
      if (aiOut && aiOut !== trimmed) {
        setCache(cacheKey, { translated: aiOut, engine: "ai" });
        return { translated: aiOut, engine: "ai", targetLang };
      }
    } catch {}
  }

  // 2. 免 Key 公共翻译兜底（Google GTX）
  const gOut = await translateViaGoogleFree(trimmed, targetLang);
  if (gOut && gOut.toLowerCase() !== trimmed.toLowerCase()) {
    setCache(cacheKey, { translated: gOut, engine: "google-free" });
    return { translated: gOut, engine: "google-free", targetLang };
  }

  // 3. 第二兜底（MyMemory）
  const mOut = await translateViaMyMemory(trimmed, targetLang);
  if (mOut && mOut.toLowerCase() !== trimmed.toLowerCase()) {
    setCache(cacheKey, { translated: mOut, engine: "mymemory" });
    return { translated: mOut, engine: "mymemory", targetLang };
  }

  return { translated: "", engine: "none", targetLang };
}
