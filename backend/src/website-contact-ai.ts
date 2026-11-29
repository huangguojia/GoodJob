import { load } from "cheerio";
import { callAiModel, extractJsonObject } from "./ai-model-runtime.js";
import type { AiModelConfig, ExtractedWebsiteContact } from "./types.js";
import {
  acquisitionContactLimit,
  acquisitionSocialUrlInText,
  normalizeAcquisitionContactPhone,
  normalizeAcquisitionSocialUrl
} from "./ai-engine-prompts.js";

export interface WebsiteContactAiPage {
  sourceUrl: string;
  html: string;
}

export interface WebsiteContactAiInput {
  domain: string;
  pages: WebsiteContactAiPage[];
}

export type WebsiteContactAiExtractor = (
  input: WebsiteContactAiInput
) => Promise<ExtractedWebsiteContact[]>;

const MAX_PAGE_TEXT_CHARS = 9_000;
const MAX_TOTAL_TEXT_CHARS = 18_000;

function compactText(value: unknown) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim();
}

function comparisonText(value: unknown) {
  return compactText(value).toLocaleLowerCase("en-US");
}

function normalizeEmail(value: unknown) {
  return compactText(value)
    .replace(/^mailto:/iu, "")
    .split("?")[0]!
    .match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,63}/iu)?.[0]
    ?.toLocaleLowerCase("en-US") || "";
}

function normalizePhone(value: unknown) {
  // 与统一联系人引擎同一个解析器：分机单独保留为「号码 x分机」，绝不拼进号码
  const source = compactText(value).replace(/^tel:/iu, "").split("?")[0]!;
  const normalized = normalizeAcquisitionContactPhone(source);
  const digits = normalized.split(" x")[0]!.replace(/\D/gu, "");
  if (!normalized || /^(\d)\1{6,}$/u.test(digits)) return "";
  return normalized;
}

function normalizeWhatsapp(value: unknown) {
  const source = compactText(value);
  const fromUrl = source.match(/(?:wa\.me\/|whatsapp\.com\/(?:send\/?\?phone=)?)(\+?\d{7,15})/iu)?.[1];
  return normalizePhone(fromUrl || source);
}

function pageSource(page: WebsiteContactAiPage) {
  const $ = load(page.html, { xmlMode: false });
  $("script,style,noscript,template,svg,canvas,iframe,object,head").remove();
  $("p,li,address,article,section,div,h1,h2,h3,h4,h5,h6,td,th,footer,header").each((_index, node) => {
    $(node).append("\n");
  });
  const explicitChannels: string[] = [];
  $("a[href]").each((_index, node) => {
    const href = compactText($(node).attr("href"));
    if (/^(?:mailto:|tel:)/iu.test(href)
      || /(?:wa\.me\/|whatsapp\.com\/)/iu.test(href)
      || /(?:linkedin\.com|lnkd\.in|x\.com|twitter\.com|facebook\.com|instagram\.com|youtube\.com|tiktok\.com|weibo\.com|zhihu\.com)/iu.test(href)) {
      explicitChannels.push(href);
    }
  });
  const visibleText = $("body").text()
    .split(/\n+/u)
    .map(compactText)
    .filter(Boolean)
    .join("\n");
  return [visibleText, ...explicitChannels].filter(Boolean).join("\n").slice(0, MAX_PAGE_TEXT_CHARS);
}

function exactTextOnPage(pageText: string, value: string) {
  return Boolean(value && comparisonText(pageText).includes(comparisonText(value)));
}

function exactPhoneOnPage(pageText: string, value: string) {
  const normalized = normalizePhone(value);
  const expected = normalized.split(" x")[0]!.replace(/\D/gu, "");
  if (!expected) return false;
  const candidates = pageText.match(/(?:\+?\d[\d\s().-]{5,}\d)/gu) || [];
  const baseFound = candidates.some((candidate) => candidate.replace(/\D/gu, "") === expected);
  const ext = normalized.split(" x")[1];
  // 有分机时分机号也必须出现在页面上
  return baseFound && (!ext || pageText.replace(/\D/gu, " ").split(/\s+/u).includes(ext));
}

function arrayValue(value: unknown) {
  return Array.isArray(value) ? value : value ? [value] : [];
}

function boundedField(value: unknown, maxLength: number) {
  return compactText(value).slice(0, maxLength);
}

export function validateAiWebsiteContacts(
  raw: unknown,
  pages: Array<{ sourceUrl: string; text: string }>
): ExtractedWebsiteContact[] {
  const root = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const records = Array.isArray(root.contacts) ? root.contacts.slice(0, acquisitionContactLimit() + 5) : [];
  const contacts: ExtractedWebsiteContact[] = [];
  const seen = new Set<string>();
  for (const value of records) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    const pageIndex = Math.trunc(Number(item.pageIndex)) - 1;
    const page = pages[pageIndex];
    if (!page) continue;
    const name = boundedField(item.name, 100);
    const title = boundedField(item.title, 120);
    const evidenceQuote = boundedField(item.evidenceQuote, 500);
    if (evidenceQuote && !exactTextOnPage(page.text, evidenceQuote)) continue;
    if (name && !exactTextOnPage(page.text, name)) continue;
    if (title && !exactTextOnPage(page.text, title)) continue;

    const emails = [...new Set(arrayValue(item.emails)
      .map(normalizeEmail)
      .filter((email) => email && comparisonText(page.text).includes(email)))].slice(0, 4);
    const phones = [...new Set(arrayValue(item.phones)
      .map(normalizePhone)
      .filter((phone) => phone && exactPhoneOnPage(page.text, phone)))].slice(0, 4);
    const whatsapp = [...new Set(arrayValue(item.whatsapp)
      .map(normalizeWhatsapp)
      .filter((phone) => phone && exactPhoneOnPage(page.text, phone)))].slice(0, 2);
    // 社交主页只收页面上逐字出现的链接，绝不根据姓名/公司域名猜领英或社交账号
    const linkedin = [...new Set(arrayValue(item.linkedin ?? item.linkedinUrl ?? item.linkedin_url)
      .map((value) => normalizeAcquisitionSocialUrl(value, "linkedin"))
      .filter((url) => url && acquisitionSocialUrlInText(page.text, url)))].slice(0, 2);
    const socialProfiles = [...new Set(arrayValue(item.socialProfiles ?? item.socialLinks ?? item.social)
      .map((value) => normalizeAcquisitionSocialUrl(value, "social"))
      .filter((url) => url && acquisitionSocialUrlInText(page.text, url)))].slice(0, 4);
    // 全岗位多联系人：页面逐字出现的「姓名 + 职位」即使没有个人联系方式也保留（统一引擎记为「发现」）
    if (!emails.length && !phones.length && !whatsapp.length && !linkedin.length && !socialProfiles.length && !(name && title)) continue;
    // AI 给了联系方式但一个都没通过原文校验：联系方式全部丢弃，只保留已核对的姓名/职位，并留痕
    const channelsRejected = !emails.length && !phones.length && !whatsapp.length && !linkedin.length && !socialProfiles.length
      && (arrayValue(item.emails).length + arrayValue(item.phones).length + arrayValue(item.whatsapp).length
        + arrayValue(item.linkedin).length + arrayValue(item.socialProfiles).length) > 0;
    const key = `${name.toLocaleLowerCase("en-US")}|${emails.join(",")}|${phones.join(",")}|${whatsapp.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    contacts.push({
      kind: name ? "person" : "company",
      name: name || "公司公开联系",
      title,
      emails,
      phones,
      whatsapp,
      ...(linkedin.length ? { linkedin } : {}),
      ...(socialProfiles.length ? { socialProfiles } : {}),
      source: "website_probe",
      sourceLabel: "境外企业官网 · AI 原文整理",
      sourceKind: "official_website",
      confidence: name ? 78 : 74,
      verificationStatus: "source_confirmed",
      observedAt: new Date().toISOString(),
      reasonCodes: ["AI_STRUCTURED_PUBLIC_PAGE", "EXACT_SOURCE_TEXT_MATCH", ...(channelsRejected ? ["AI_CHANNELS_REJECTED_NOT_ON_PAGE"] : [])],
      // 已校验逐字出现在页面上的原文，统一引擎据此判断能否升「验证」
      ...(evidenceQuote ? { evidenceQuote } : {}),
      evidenceUrl: page.sourceUrl
    });
  }
  return contacts;
}

export async function extractWebsitePublicContactsWithAi(
  config: AiModelConfig,
  input: WebsiteContactAiInput
) {
  const pages = input.pages.slice(0, 2).map((page) => ({
    sourceUrl: page.sourceUrl,
    text: pageSource(page)
  })).filter((page) => page.text);
  if (!pages.length) return [];
  let remaining = MAX_TOTAL_TEXT_CHARS;
  const promptPages = pages.map((page, index) => {
    const text = page.text.slice(0, remaining);
    remaining -= text.length;
    return `PAGE ${index + 1}\nURL: ${page.sourceUrl}\nPUBLIC_TEXT:\n${text}`;
  }).filter((_page, index) => index === 0 || remaining >= 0);
  const prompt = [
    "你是企业官网公开联系方式整理器。输入来自已获准读取的境外企业官网页面。",
    "只整理原文中明确出现的联系人与联系渠道，禁止猜测、补全、推导或生成邮箱、电话、姓名和职位。",
    "每条记录必须属于同一个页面；姓名、职位、邮箱、电话、WhatsApp、LinkedIn 和社交主页链接必须逐字存在于该 PAGE 的 PUBLIC_TEXT。",
    "公开页面上的 a[href] 链接已附在 PUBLIC_TEXT 末尾，只允许原文照抄；禁止根据姓名、邮箱域名或公司名拼接领英/社交主页。",
    "无法关联到个人时 name 和 title 留空，作为公司公开渠道返回。不要把日期、订单号、传真标题或产品编号当电话。",
    "页面上列出的所有具名人员都要返回（采购、销售、供应链、运营、生产、工程技术、质量、仓库、管理层等），同一部门多人全部保留；没有个人邮箱/电话的人也返回，emails/phones 留空。",
    "公司总机不是个人电话：只有页面把号码或分机写在此人旁边时才放进此人的 phones；分机写成「号码 x分机」。",
    "只返回 JSON：{\"contacts\":[{\"pageIndex\":1,\"name\":\"\",\"title\":\"\",\"emails\":[],\"phones\":[],\"whatsapp\":[],\"linkedin\":[],\"socialProfiles\":[],\"evidenceQuote\":\"原文中的连续短句\"}]}",
    `官网主域名：${input.domain}`,
    ...promptPages
  ].join("\n\n");
  const content = await callAiModel(config, prompt, 22_000, undefined, 110_000);
  return validateAiWebsiteContacts(extractJsonObject(content), pages);
}
