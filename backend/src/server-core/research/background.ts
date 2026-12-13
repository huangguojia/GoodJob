// 企业背调：角度、检索、合成与落库
import { getAiConfig, websiteContactAiExtractor } from "./../ai-config.js";
import { customerGradeFromHealth } from "./../domain-shared.js";
import { persistCandidateChanges } from "./../http.js";
import { z } from "zod";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../../auth.js";
import {
  callAiModel,
  callAiModelResilient,
  callAiModelWithWebSearch,
  extractJsonObject
} from "../../ai-model-runtime.js";
import { aiSearchTimeoutMs } from "../../ai-search-provider.js";
import { buildOutreachJourney, getBackgroundResearchRepository, type OutreachJourneyEntityType } from "../../outreach-journey.js";
import { aiEngineAdapterLabel, clampAiEngineTimeout, engineCliProfile, readTeamAiEngineSettings, RESEARCH_ENGINE_SOURCES, resolveEngineSource } from "../../ai-engine-settings.js";
import { acquisitionExtractedContacts, acquisitionPrimaryContact, applyResearchEnginePatch, buildEmailCliPrompt, buildResearchCliPrompt, type EngineAcquisitionCompany, extractAcquisitionFindings, extractEngineJson, normalizeAcquisitionCompanies, normalizeEmailPatch, normalizeKeyPeople, normalizeTenderReport, type ResearchKeyPerson, type TenderDailyReport } from "../../ai-engine-prompts.js";
import { getStore, setStore, type CrmStore } from "../../store.js";
import { ProviderContractError, providerErrorFromUnknown, type ProviderRecord } from "../../provider-contract.js";
import { expireStaleWebsiteProbeAttempts, queueWebsiteProbe, WebsiteProbeError } from "../../website-probe.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../../types.js";

export type BackgroundResearchEntity = "lead" | "customer" | "prospect";

const PROSPECT_STATUS_LABELS: Record<string, string> = {
  preview: "待核验预览",
  contactable: "可联系（已批准）",
  contacted: "已触达",
  synced: "已转线索/客户",
  excluded: "已排除"
};

interface BackgroundResearchSource {
  title: string;
  url: string;
  observedAt: string;
  detail?: string;
  authority?: string;
}

interface BackgroundResearchProviderCheck {
  providerId: string;
  providerName: string;
  status: "matched" | "empty" | "failed" | "skipped";
  matchCount: number;
  message: string;
}

interface BackgroundResearchFact {
  label: string;
  value: string;
  group?: string;
  sourceUrl?: string;
  sourceTitle?: string;
}

interface BackgroundResearchAngleResult {
  angleId: string;
  angleName: string;
  facts: BackgroundResearchFact[];
  notes: string;
  sources: BackgroundResearchSource[];
  check: BackgroundResearchProviderCheck;
}

const BACKGROUND_RESEARCH_ANGLES: Array<{ id: string; name: string; focus: string }> = [
  {
    id: "identity",
    name: "主体识别",
    focus: "企业官网、注册主体与成立时间、总部地点、员工规模、主营业务。可搜索 \"<company> <country> official website\"、\"<company> company profile\" 等。"
  },
  {
    id: "business",
    name: "业务与产品",
    focus: "主要产品线与品牌、服务的行业与市场、B2B 平台与社媒足迹（阿里巴巴、Made-in-China、LinkedIn 公司页等）、经销与代理网络。"
  },
  {
    id: "trade",
    name: "贸易信号",
    focus: "进出口活动与海关贸易数据记录、从中国或第三方采购的线索、参展记录（广交会/行业展）、海外仓或采购办公室。"
  },
  {
    id: "risk",
    name: "风险与信用",
    focus: "诉讼与制裁合规名单、拖欠货款或贸易纠纷投诉、负面新闻、经营异常或破产信息。"
  }
];

interface BackgroundResearchAngleContext {
  entityType: string;
  company: string;
  country: string;
  business: string;
  products: string;
  grade: string;
  dealCount: number;
  website: string;
  knownContacts: string[];
}

function backgroundResearchAnglePrompt(angle: { id: string; name: string; focus: string }, context: BackgroundResearchAngleContext) {
  return [
    `联网调研目标企业（调研角度：${angle.name}）：${context.company}`,
    `已知国家或地区：${context.country}`,
    context.website ? `已知官网：${context.website}` : "",
    `我方业务背景：${context.business}${context.products && context.products !== "待核实" ? `；主推产品：${context.products}` : ""}${context.grade ? `；客户分级：${context.grade}` : ""}${context.dealCount ? `；历史商机 ${context.dealCount} 个` : ""}`,
    context.knownContacts.length ? `已掌握的联系方式（仅供消歧，勿重复调研）：${context.knownContacts.join("、")}` : "",
    `本角度调研重点：${angle.focus}`,
    "先判断搜索结果里的企业是否与目标企业为同一家（结合国家、业务背景判断）；同名但主体不符时不要采信其资料，并在 notes 里说明冲突。",
    "禁止引用 .cn、.hk、.mo、.tw 及中国境内网站。",
    "只返回一个 JSON 对象：{\"facts\":[{\"label\":\"\",\"value\":\"\",\"source\":\"\"}],\"notes\":\"\"}；facts 给 2~6 条，每条 value 控制在一句话以内且必须来自本次 Web Search 的引用，source 填该条事实对应引用的 URL；本角度确实查不到时返回空数组并在 notes 说明原因。"
  ].filter(Boolean).join("\n");
}

async function runNativeBackgroundResearchAngle(
  config: AiModelConfig,
  angle: { id: string; name: string; focus: string },
  context: BackgroundResearchAngleContext,
  timeoutMs: number
): Promise<BackgroundResearchAngleResult> {
  const emptyCheck = (status: BackgroundResearchProviderCheck["status"], message: string): BackgroundResearchAngleResult => ({
    angleId: angle.id,
    angleName: angle.name,
    facts: [],
    notes: "",
    sources: [],
    check: { providerId: `angle:${angle.id}`, providerName: angle.name, status, matchCount: 0, message }
  });
  try {
    const result = await callAiModelWithWebSearch(config, backgroundResearchAnglePrompt(angle, context), 10_000, undefined, timeoutMs);
    const citations = result.citations.filter((item) => nativeResearchCitationAllowed(item.url));
    if (!result.usedSearch || !citations.length) {
      return emptyCheck("failed", result.usedSearch ? "执行了联网搜索但没有返回合规引用" : "该角度未触发联网搜索");
    }
    const parsed = extractJsonObject(result.content) as Record<string, unknown>;
    const sourceByUrl = new Map(citations.map((item) => [item.url, item]));
    const facts: BackgroundResearchFact[] = Array.isArray(parsed.facts)
      ? (parsed.facts as unknown[]).flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          const row = item as Record<string, unknown>;
          if (typeof row.label !== "string" || typeof row.value !== "string") return [];
          const value = researchText(row.value, "");
          if (!value || value === "待核实") return [];
          const sourceUrl = typeof row.source === "string" && sourceByUrl.has(row.source) ? row.source : "";
          const citation = sourceUrl ? sourceByUrl.get(sourceUrl) : undefined;
          return [{
            label: row.label.slice(0, 60),
            value: value.slice(0, 300),
            group: angle.name,
            sourceUrl: sourceUrl || undefined,
            sourceTitle: citation ? citation.title || new URL(citation.url).hostname : undefined
          }];
        }).slice(0, 6)
      : [];
    const usedUrls = new Set(facts.map((fact) => fact.sourceUrl).filter(Boolean) as string[]);
    const sources = citations.map((citation) => ({
      title: citation.title || new URL(citation.url).hostname,
      url: citation.url,
      observedAt: new Date().toISOString(),
      detail: `${angle.name}角度来源`,
      authority: `angle:${angle.id}`
    }));
    return {
      angleId: angle.id,
      angleName: angle.name,
      facts,
      notes: typeof parsed.notes === "string" ? parsed.notes.trim().slice(0, 200) : "",
      sources,
      check: {
        providerId: `angle:${angle.id}`,
        providerName: angle.name,
        status: facts.length ? "matched" : sources.length ? "empty" : "failed",
        matchCount: facts.length,
        message: facts.length ? `${angle.name}命中 ${facts.length} 条事实、${sources.length} 个来源` : sources.length ? "有来源但没有提炼出可用事实" : "该角度未触发联网搜索"
      }
    };
  } catch (error) {
    const failure = providerErrorFromUnknown(error, "search");
    return emptyCheck("failed", failure.publicMessage);
  }
}

async function runNativeBackgroundResearchAngles(
  config: AiModelConfig | null,
  context: BackgroundResearchAngleContext
): Promise<{ angles: BackgroundResearchAngleResult[]; sources: BackgroundResearchSource[]; facts: BackgroundResearchFact[] }> {
  const providerName = config?.name || "模型原生 Web Search";
  if (!config?.enabled || !config.apiKey) {
    return {
      angles: BACKGROUND_RESEARCH_ANGLES.map((angle) => ({
        angleId: angle.id,
        angleName: angle.name,
        facts: [],
        notes: "",
        sources: [],
        check: {
          providerId: `angle:${angle.id}`,
          providerName: angle.name,
          status: "skipped" as const,
          matchCount: 0,
          message: "未配置可用 AI 模型"
        }
      })),
      sources: [],
      facts: []
    };
  }
  if (nativeResearchCountryBlocked(context.country)) {
    const skipped = BACKGROUND_RESEARCH_ANGLES.map((angle) => ({
      angleId: angle.id,
      angleName: angle.name,
      facts: [],
      notes: "",
      sources: [],
      check: {
        providerId: `angle:${angle.id}`,
        providerName: angle.name,
        status: "skipped" as const,
        matchCount: 0,
        message: "按合规策略，中国及相关地区不执行自动网页联网背调"
      }
    }));
    return { angles: skipped, sources: [], facts: [] };
  }
  const timeoutMs = aiSearchTimeoutMs();
  const angles = await Promise.all(
    BACKGROUND_RESEARCH_ANGLES.map((angle) => runNativeBackgroundResearchAngle(config, angle, context, timeoutMs))
  );
  const seenUrls = new Set<string>();
  const sources: BackgroundResearchSource[] = [];
  for (const angle of angles) {
    for (const source of angle.sources) {
      if (seenUrls.has(source.url)) continue;
      seenUrls.add(source.url);
      sources.push(source);
    }
  }
  const facts = angles.flatMap((angle) => angle.facts);
  return { angles, sources: sources.slice(0, 20), facts };
}

async function synthesizeBackgroundResearch(
  config: AiModelConfig,
  context: BackgroundResearchAngleContext,
  angles: BackgroundResearchAngleResult[],
  sources: BackgroundResearchSource[],
  crmFacts: Array<{ label: string; value: string }>
): Promise<Record<string, unknown> | null> {
  const prompt = [
    "你是外贸企业尽调分析师。基于以下多角度联网调研结果与 CRM 内部资料，输出一份高信息密度的综合背调结论。",
    "硬性要求：summary 3~5 句，必须综合多个来源写出这个公司具体是做什么的、规模与贸易活跃度，不得写空话；verdict 一句话；score 为 0~100 整数，依据证据数量、质量与风险给出并说明理由；opportunities 2~4 条，结合我方业务背景写具体的生意机会；talkTracks 2~4 条首聊切入点，必须落到对方的具体业务细节上，禁止'请问您需要什么'式客套；risks 按证据写，没有就给一条 low；nextAction 一条可执行动作。",
    "所有判断只能基于提供的事实、来源与 CRM 资料，不得编造。",
    "只返回一个 JSON 对象：{\"summary\":\"\",\"verdict\":\"\",\"score\":0,\"scoreReason\":\"\",\"opportunities\":[\"\"],\"talkTracks\":[\"\"],\"risks\":[{\"level\":\"high|medium|low\",\"title\":\"\",\"detail\":\"\"}],\"nextAction\":\"\"}",
    JSON.stringify({
      target: { company: context.company, country: context.country, website: context.website },
      crmFacts,
      angles: angles.map((angle) => ({
        angle: angle.angleName,
        status: angle.check.status,
        facts: angle.facts.map((fact) => ({ label: fact.label, value: fact.value })),
        notes: angle.notes
      })),
      sources: sources.map((source) => ({ title: source.title, url: source.url }))
    })
  ].join("\n");
  try {
    const parsed = extractJsonObject(await callAiModel(config, prompt, 16_000)) as Record<string, unknown>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function backgroundResearchSources(
  candidates: WebsiteOpportunity[],
  sourceEvents: LeadSourceEvent[],
  extra: BackgroundResearchSource[] = []
) {
  const rows: BackgroundResearchSource[] = [...extra];
  sourceEvents.forEach((event) => rows.push({
    title: event.channel || "线索来源",
    url: event.sourceUrl || "",
    observedAt: event.receivedAt || event.occurredAt || ""
  }));
  candidates.forEach((candidate) => {
    if (candidate.website) rows.push({
      title: candidate.sourceLabel || "企业官网",
      url: candidate.website,
      observedAt: candidate.verifiedAt || candidate.createdAt
    });
    (candidate.sourceEvidence || []).forEach((evidence) => rows.push({
      title: evidence.evidenceSummary || candidate.sourceLabel || "公开来源",
      url: evidence.sourceUrl || evidence.officialWebsite || "",
      observedAt: evidence.fetchedAt || candidate.createdAt
    }));
    (candidate.websiteProbeAttempts || []).filter((attempt) => attempt.evidence).slice(0, 1).forEach((attempt) => rows.push({
      title: "官网公开资料核验",
      url: attempt.evidence!.sourceUrl || attempt.sourceUrl,
      observedAt: attempt.evidence!.observedAt || attempt.completedAt,
      detail: [
        attempt.evidence!.legalName || attempt.evidence!.organizationName || attempt.evidence!.pageTitle,
        attempt.evidence!.businessCategory,
        attempt.evidence!.addressCountry
      ].filter(Boolean).join("；") || "官网公开信息验证",
      authority: "controlled_website"
    }));
  });
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.title}|${row.url}`;
    if ((!row.title && !row.url) || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 12);
}

export function nativeResearchCountryBlocked(country: string) {
  return /^(?:cn|china|中国|中国大陆|中华人民共和国|hk|hong kong|香港|mo|macau|澳门|tw|taiwan|台湾)$/iu.test(country.trim());
}

export function nativeResearchCitationAllowed(rawUrl: string) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLocaleLowerCase("en-US").replace(/\.$/u, "");
    return url.protocol === "https:"
      && !url.username
      && !url.password
      && ![".cn", ".hk", ".mo", ".tw", ".中国", ".公司", ".网络"].some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

async function ensureBackgroundResearchWebsiteProbe(
  user: SessionUser,
  candidates: WebsiteOpportunity[]
): Promise<BackgroundResearchProviderCheck | null> {
  const candidate = candidates.find((item) =>
    item.ownerId === user.id && /^https:\/\//iu.test(item.website || "")
  );
  if (!candidate) return null;
  const latest = candidate.websiteProbeAttempts?.[0];
  if (latest?.evidence) {
    return {
      providerId: "controlled_website",
      providerName: "官网公开资料核验",
      status: "matched",
      matchCount: 1,
      message: "已复用官网公开信息验证结果"
    };
  }
  if (latest && ["queued", "running"].includes(latest.status)) {
    return {
      providerId: "controlled_website",
      providerName: "官网公开资料核验",
      status: "skipped",
      matchCount: 0,
      message: "官网验证正在后台执行"
    };
  }
  if (["test", "e2e"].includes(process.env.NODE_ENV || "")) return null;
  try {
    await queueWebsiteProbe(getStore(), candidate, user.id, async (current) => {
      await persistCandidateChanges(getStore(), [current], false);
    }, { extractPublicContacts: websiteContactAiExtractor(user) });
    return {
      providerId: "controlled_website",
      providerName: "官网公开资料核验",
      status: "skipped",
      matchCount: 0,
      message: "已进入官网公开资料核验队列，完成后重新背调即可复用结果"
    };
  } catch (error) {
    return {
      providerId: "controlled_website",
      providerName: "官网公开资料核验",
      status: error instanceof WebsiteProbeError && error.code === "WEBSITE_PROBE_COUNTRY_BLOCKED" ? "skipped" : "failed",
      matchCount: 0,
      message: error instanceof Error ? error.message : "官网验证未能启动"
    };
  }
}

function backgroundResearchRisk(level: "high" | "medium" | "low", title: string, detail: string) {
  return { level, title, detail };
}

function researchText(value: unknown, fallback = "待核实") {
  const text = String(value || "").trim();
  return text && !["未知", "待维护", "待确认", "—"].includes(text) ? text : fallback;
}

export const backgroundResearchRequestSchema = z.object({
  entityType: z.enum(["lead", "customer", "prospect"]),
  entityId: z.string().trim().min(1).max(120),
  /** 本次背调由谁执行；省略则用团队「默认背调来源」 */
  source: z.enum(["crm", "ai", "cli"]).optional(),
  /** 走 CLI 时指定 Runner；省略则自动挑一台在线的 */
  runnerId: z.string().trim().max(80).optional(),
  /** 走 CLI 时临时指定的引擎（自动流「执行引擎」下拉）；省略则跟随团队首选 */
  adapter: z.string().trim().max(40).optional()
});

export interface BackgroundResearchPayload {
  id: string;
  entityType: BackgroundResearchEntity;
  entityId: string;
  company: string;
  country: string;
  score: number;
  verdict: string;
  summary: string;
  facts: BackgroundResearchFact[];
  opportunities: string[];
  risks: Array<{ level: "high" | "medium" | "low"; title: string; detail: string }>;
  contacts: Array<{ channel: string; value: string }>;
  /** 关键人（姓名、岗位、邮箱）：候选池已抽到的具名联系人 + 引擎背调补充 */
  keyPeople: ResearchKeyPerson[];
  sources: BackgroundResearchSource[];
  sourceChecks: BackgroundResearchProviderCheck[];
  nextAction: string;
  engine: string;
  talkTracks: string[];
  scoreReason: string;
  crmOnly: boolean;
  completedAt: string;
}

type BackgroundResearchOutcome =
  | { kind: "research"; research: BackgroundResearchPayload }
  | { kind: "cli"; skeleton: BackgroundResearchPayload; prompt: string }
  | null;

export async function buildBackgroundResearch(
  user: SessionUser,
  body: z.infer<typeof backgroundResearchRequestSchema>
): Promise<BackgroundResearchOutcome> {
  const store = getStore();
  const entityType = body.entityType as BackgroundResearchEntity;
  const lead = entityType === "lead"
    ? store.leads.find((item) => item.id === body.entityId && canSeeOwner(user, item.ownerId, item.teamId))
    : undefined;
  const customer = entityType === "customer"
    ? store.customers.find((item) => item.id === body.entityId && canSeeOwner(user, item.ownerId, item.teamId))
    : undefined;
  const prospect = entityType === "prospect"
    ? store.websiteOpportunities.find((item) => item.id === body.entityId && canSeeOwner(user, item.ownerId, item.teamId))
    : undefined;
  if (!lead && !customer && !prospect) return null;

  const ownerId = lead?.ownerId || customer?.ownerId || prospect!.ownerId;
  const teamId = lead?.teamId || customer?.teamId || prospect!.teamId;
  const linkedLeads = lead
    ? [lead]
    : prospect
      ? (prospect.leadId ? store.leads.filter((item) => item.id === prospect.leadId) : [])
      : store.leads.filter((item) => item.convertedCustomerId === customer!.id);
  const sourceEvents = store.leadSourceEvents.filter((event) =>
    linkedLeads.some((item) => item.id === event.leadId)
    && event.ownerId === ownerId
    && event.teamId === teamId
  );
  const candidates = prospect
    ? [prospect]
    : store.websiteOpportunities.filter((item) =>
      item.ownerId === ownerId
      && item.teamId === teamId
      && (lead ? item.leadId === lead.id : item.customerId === customer!.id || linkedLeads.some((linked) => linked.id === item.leadId))
    );
  const deals = customer ? store.deals.filter((deal) => deal.customerId === customer.id) : [];
  const activities = lead
    ? store.leadActivities.filter((item) => item.leadId === lead.id)
    : customer
      ? store.customerActivities.filter((item) => item.customerId === customer.id)
      : store.prospectTouchpoints.filter((item) => item.prospectCandidateId === prospect!.id);
  const suggestions = customer
    ? store.customerIntelligenceSuggestions.filter((item) => item.customerId === customer.id && item.teamId === teamId && item.ownerId === ownerId)
    : [];
  const company = lead?.company || customer?.company || prospect!.company;
  const country = researchText(lead?.country || customer?.country || prospect?.country);
  const config = getAiConfig(user, "scoring");
  const candidate = candidates[0];
  const business = researchText(candidate?.business || lead?.remark || deals[0]?.product, "尚无明确业务资料");
  const products = [
    ...deals.map((deal) => deal.product).filter(Boolean),
    researchText(prospect?.business, "")
  ].filter(Boolean).slice(0, 5).join("、");
  const researchContext: BackgroundResearchAngleContext = {
    entityType,
    company,
    country,
    business,
    products,
    grade: customer ? String(customer.grade || customerGradeFromHealth(customer.health)) : "",
    dealCount: deals.length,
    website: researchText(customer?.website || prospect?.website || candidate?.website, ""),
    knownContacts: [lead?.email, lead?.phone, customer?.email, customer?.phone].filter(Boolean).map(String).slice(0, 4)
  };
  const engineSettings = await readTeamAiEngineSettings(user.teamId);
  const researchSource = resolveEngineSource(body.source, engineSettings.researchSource, RESEARCH_ENGINE_SOURCES);
  // CLI 路径不在请求内做四路联网预检索与官网探针（2026-10-07 实测预检索 45s+，
  // 把「10 秒返回 202」的异步化形同虚设）：research skill 本来就要求 CLI 自己联网
  // 核查公开来源，CRM 只冻结 CRM 事实与硬约束进提示词，避免双重检索。
  const cliPresearch = researchSource === "cli";
  const anglesResult = cliPresearch
    ? { angles: [], sources: [] as BackgroundResearchSource[], facts: [] as BackgroundResearchFact[] }
    : await runNativeBackgroundResearchAngles(config, researchContext);
  const nativeSearchSucceeded = anglesResult.sources.length > 0 || anglesResult.facts.length > 0;
  const sourceChecks: BackgroundResearchProviderCheck[] = anglesResult.angles.map((angle) => angle.check);
  const websiteProbeCheck = cliPresearch ? null : await ensureBackgroundResearchWebsiteProbe(user, candidates);
  if (websiteProbeCheck) sourceChecks.push(websiteProbeCheck);
  const externalSources = anglesResult.sources;
  const sources = backgroundResearchSources(candidates, sourceEvents, [
    ...externalSources,
    ...suggestions.flatMap((item) =>
    [item.sourceUrl, ...item.evidenceRefs].filter(Boolean).map((url) => ({
      title: item.sourceLabel || "客户情报",
      url,
      observedAt: item.updatedAt || item.createdAt
    }))
  )]);
  const contactRows = lead
    ? [
        { channel: "联系人", value: researchText(lead.contact) },
        { channel: "邮箱", value: researchText(lead.email) },
        { channel: "电话", value: researchText(lead.phone) }
      ]
    : customer
      ? [
          { channel: "联系人", value: researchText(customer.contact) },
          { channel: "联系资料", value: researchText(customer.documentContact) }
        ]
      : [
          { channel: "联系人", value: researchText(prospect!.contact) },
          { channel: "公开联系方式", value: researchText(prospect!.contactInfo) },
          { channel: "官网邮箱", value: researchText((prospect!.extractedContacts || []).flatMap((item) => item.emails || []).join(" ")) }
        ];
  const nativeContacts = anglesResult.facts
    .filter((fact) => /邮箱|电话|联系|email|phone|whatsapp/iu.test(fact.label) || /@/.test(fact.value))
    .map((fact) => ({ channel: fact.label.slice(0, 40), value: fact.value.slice(0, 240) }))
    .slice(0, 5);
  const candidateContacts = candidates.flatMap((item) => [
    { channel: "公开联系人", value: researchText(item.contact) },
    { channel: "公开联系方式", value: researchText(item.contactInfo) }
  ]);
  const seenContacts = new Set<string>();
  const usefulContacts = [...contactRows, ...candidateContacts, ...nativeContacts]
    .filter((item) => item.value !== "待核实")
    .filter((item) => {
      const key = `${item.channel}|${item.value.toLocaleLowerCase("en-US")}`;
      if (seenContacts.has(key)) return false;
      seenContacts.add(key);
      return true;
    })
    .slice(0, 8);
  const nativeFacts = anglesResult.facts;
  const facts = (lead
    ? [
        { label: "主体", value: company },
        { label: "国家 / 地区", value: country },
        { label: "业务", value: business },
        { label: "来源", value: researchText(lead.source || lead.sourceChannel) },
        { label: "采购意向", value: researchText(lead.intent) },
        { label: "预估金额", value: lead.estimatedAmount > 0 ? `${lead.estimatedAmount.toLocaleString("en-US")} USD` : "待核实" }
      ]
    : customer
      ? [
          { label: "主体", value: company },
          { label: "国家 / 地区", value: country },
          { label: "业务", value: business },
          { label: "客户分级", value: customer.grade || customerGradeFromHealth(customer.health) },
          { label: "关联商机", value: `${deals.length} 个` },
          { label: "成交记录", value: deals.some((deal) => deal.stage === "成交") ? "有" : "无" }
        ]
      : [
          { label: "主体", value: company },
          { label: "国家 / 地区", value: country },
          { label: "业务", value: business },
          { label: "官网 / 域名", value: researchText(prospect!.website) },
          { label: "资格状态", value: PROSPECT_STATUS_LABELS[prospect!.status] || prospect!.status },
          { label: "匹配度", value: prospect!.confidence && prospect!.confidence > 0 ? `${prospect!.confidence}%` : "待核实" }
        ]).concat(nativeFacts).slice(0, 18) as BackgroundResearchFact[];
  const risks = [] as Array<ReturnType<typeof backgroundResearchRisk>>;
  if (!sources.some((item) => /^https?:\/\//i.test(item.url))) {
    risks.push(backgroundResearchRisk("high", "企业身份", "缺少可访问的公开来源"));
  }
  if (!usefulContacts.some((item) => ["邮箱", "电话", "联系资料"].includes(item.channel))) {
    risks.push(backgroundResearchRisk("medium", "联系方式", "尚无可直接触达的联系方式"));
  }
  if (!activities.length) risks.push(backgroundResearchRisk("medium", "互动记录", "尚未形成有效互动记录"));
  if (customer && customer.health < 60) risks.push(backgroundResearchRisk("medium", "客户健康度", `当前人工评分 ${customer.health}`));
  if (!risks.length) risks.push(backgroundResearchRisk("low", "当前风险", "现有资料未发现明显冲突"));

  // CLI 路径的结论由引擎回填（applyResearchEnginePatch 拿到来源会把 crmOnly 翻回 false），
  // 这里不把「跳过预检索」当成「没有公开网络证据」，避免前端误亮降级警告。
  const crmOnly = researchSource === "cli" ? false : !nativeSearchSucceeded;
  let score = Math.max(35, Math.min(94,
    35
    + Math.min(24, sources.length * 6)
    + Math.min(15, usefulContacts.length * 5)
    + (business === "尚无明确业务资料" ? 0 : 10)
    + (activities.length ? 8 : 0)
  ));
  let summary = `${company} 位于${country}，当前资料显示其业务与${business}相关。`;
  let verdict = score >= 78 ? "可优先推进" : score >= 60 ? "建议核实后推进" : "暂缓关键交易动作";
  let opportunities = [
    customer && deals.length ? `围绕现有 ${deals[0]!.product || "商机"} 继续确认采购节奏` : `确认 ${business} 的具体采购需求`,
    usefulContacts.length ? `通过${usefulContacts[0]!.channel}建立首次有效沟通` : "补齐采购联系人与直接联系方式"
  ];
  let talkTracks: string[] = [];
  let scoreReason = "";
  let nextAction = risks[0]?.level === "high" ? "先完成企业主体与官网核验" : "安排一次需求确认并记录采购时间表";
  const onlineEvidenceCount = anglesResult.sources.length;
  const fallbackEngine = onlineEvidenceCount ? "CRM + 联网公开证据" : "CRM 证据分析（未联网）";
  let engine = fallbackEngine;

  const applyResearchResult = (parsed: Record<string, unknown>) => {
    if (typeof parsed.summary === "string" && parsed.summary.trim()) summary = parsed.summary.trim().slice(0, 900);
    if (typeof parsed.verdict === "string" && parsed.verdict.trim()) verdict = parsed.verdict.trim().slice(0, 80);
    if (Array.isArray(parsed.opportunities)) opportunities = parsed.opportunities.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 4);
    if (Array.isArray(parsed.talkTracks)) talkTracks = parsed.talkTracks.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 4);
    if (typeof parsed.scoreReason === "string" && parsed.scoreReason.trim()) scoreReason = parsed.scoreReason.trim().slice(0, 300);
    if (typeof parsed.score === "number" && Number.isFinite(parsed.score)) score = Math.max(30, Math.min(97, Math.round(parsed.score)));
    if (typeof parsed.nextAction === "string" && parsed.nextAction.trim()) nextAction = parsed.nextAction.trim().slice(0, 300);
    if (Array.isArray(parsed.risks)) {
      const aiRisks = parsed.risks.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const raw = item as Record<string, unknown>;
        const level = ["high", "medium", "low"].includes(String(raw.level)) ? String(raw.level) as "high" | "medium" | "low" : "medium";
        if (typeof raw.title !== "string" || typeof raw.detail !== "string") return [];
        return [backgroundResearchRisk(level, raw.title.slice(0, 80), raw.detail.slice(0, 300))];
      }).slice(0, 5);
      if (aiRisks.length) risks.splice(0, risks.length, ...aiRisks);
    }
  };

  if (researchSource === "ai" && nativeSearchSucceeded && config?.enabled && config.apiKey) {
    const synthesized = await synthesizeBackgroundResearch(
      config,
      researchContext,
      anglesResult.angles,
      anglesResult.sources,
      facts.filter((fact) => !fact.group).map((fact) => ({ label: fact.label, value: fact.value }))
    );
    if (synthesized) {
      applyResearchResult(synthesized);
      const matchedAngles = anglesResult.angles.filter((angle) => angle.check.status === "matched").length;
      engine = `${config.name || config.model} · 四路联网深挖（${matchedAngles}/${anglesResult.angles.length} 角度命中）`;
    } else {
      engine = fallbackEngine;
    }
  } else if (researchSource === "ai" && config?.enabled && config.apiKey) {
    const prompt = [
      "根据以下 CRM 事实与来源证据生成企业背调结论。只使用提供的数据，不得补充或猜测外部事实。",
      "只返回 JSON：{\"summary\":\"\",\"verdict\":\"\",\"opportunities\":[\"\"],\"risks\":[{\"level\":\"high|medium|low\",\"title\":\"\",\"detail\":\"\"}],\"nextAction\":\"\"}",
      JSON.stringify({ entityType, company, country, facts, contacts: usefulContacts, sources, activities: activities.slice(0, 6), deals: deals.slice(0, 5) })
    ].join("\n");
    const callStartedAt = Date.now();
    try {
      const answer = await callAiModelResilient(config, prompt, 10000);
      const parsed = extractJsonObject(answer.content) as Record<string, unknown>;
      applyResearchResult(parsed);
      engine = `${config.name || config.model}${answer.fallbackUsed ? `（Gemini 额度用尽，本次由 ${answer.model} 接管）` : ""}`;
      // 留痕：界面上「最近一次实际使用的模型」就取这条，凌晨额度恢复后能直接看到氢模型回来
      store.logs.unshift({
        id: `log_ai_call_${user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        level: answer.fallbackUsed ? "warning" : "success",
        category: "system",
        action: "ai_model_call",
        message: answer.fallbackUsed
          ? `${config.model} 未响应，背调由 ${answer.model} 接管`
          : `${answer.model} 完成背调推理`,
        actorId: user.id,
        actorName: user.name,
        meta: {
          source: "background-research",
          requestedModel: config.model,
          servedModel: answer.model,
          fallbackUsed: answer.fallbackUsed,
          latencyMs: Date.now() - callStartedAt,
          entityType,
          entityId: body.entityId
        },
        createdAt: new Date().toISOString(),
        ownerId: user.id,
        teamId: user.teamId
      });
    } catch (error) {
      store.logs.unshift({
        id: `log_ai_call_${user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        level: "warning",
        category: "system",
        action: "ai_model_call",
        message: `${config.model} 调用失败：${error instanceof Error ? error.message : "未知错误"}`.slice(0, 240),
        actorId: user.id,
        actorName: user.name,
        meta: {
          source: "background-research",
          requestedModel: config.model,
          servedModel: "",
          fallbackUsed: false,
          latencyMs: Date.now() - callStartedAt,
          entityType,
          entityId: body.entityId
        },
        createdAt: new Date().toISOString(),
        ownerId: user.id,
        teamId: user.teamId
      });
      engine = fallbackEngine;
    }
  } else if (researchSource === "crm") {
    // 只用 CRM 自己的资料与规则，不调用任何模型：证照/来源核验慢或没额度时的保底通道
    engine = onlineEvidenceCount ? "CRM 本地证据 + 联网公开来源" : "CRM 本地证据分析（未联网、未调用模型）";
  }

  if (sourceChecks.length) {
    store.logs.unshift({
      id: `log_abr_${user.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      level: onlineEvidenceCount ? "success" : "warning",
      category: "system",
      action: "ai_background_research",
      message: crmOnly
        ? `${company} 背调完成：未获取到公开网络证据，仅基于 CRM 资料分析`
        : `${company} 联网背调完成：${onlineEvidenceCount} 条同主体证据（四路角度）`,
      actorId: user.id,
      actorName: user.name,
      meta: {
        entityType,
        entityId: body.entityId,
        searchedAt: new Date().toISOString(),
        checks: sourceChecks,
        sources: externalSources.map((item) => ({ title: item.title, url: item.url, observedAt: item.observedAt, authority: item.authority }))
      },
      createdAt: new Date().toISOString(),
      ownerId: user.id,
      teamId: user.teamId
    });
    await store.persist().catch((error) => console.error("background research audit persist failed:", error));
  }

  const skeleton: BackgroundResearchPayload = {
    id: `abr_${entityType}_${body.entityId}_${Date.now()}`,
    entityType,
    entityId: body.entityId,
    company,
    country,
    score,
    verdict,
    summary,
    facts,
    opportunities,
    risks,
    contacts: usefulContacts,
    keyPeople: normalizeKeyPeople(candidates.flatMap((item) => (item.extractedContacts || [])
      .filter((contact) => contact.kind === "person")
      .map((contact) => ({ name: contact.name, title: contact.title, email: contact.emails?.[0] || "", phone: contact.phones?.[0] || "", sourceUrl: contact.evidenceUrl || "" })))),
    sources,
    sourceChecks,
    nextAction,
    engine,
    talkTracks,
    scoreReason,
    crmOnly,
    completedAt: new Date().toISOString()
  };

  if (researchSource === "cli") {
    // 交给本机 CLI：CRM 这里只负责把事实与硬约束冻结成提示词，结论由引擎回填
    return {
      kind: "cli",
      skeleton,
      prompt: buildResearchCliPrompt({
        entityType,
        company,
        country,
        business,
        grade: researchContext.grade,
        website: researchContext.website,
        facts: facts.filter((fact) => !fact.group).map((fact) => ({ label: fact.label, value: fact.value })),
        contacts: usefulContacts,
        sources: externalSources
          .filter((item) => /^https?:\/\//iu.test(item.url))
          .map((item) => ({ title: item.title, url: item.url })),
        context: [
          ...activities.slice(0, 4).map((item) => `${String((item as { type?: unknown }).type || "互动")}：${String(item.content || "").slice(0, 120)}`),
          ...deals.slice(0, 3).map((deal) => `商机：${deal.product || "未填写产品"} / ${deal.stage || "未填写阶段"}`)
        ]
      })
    };
  }

  return { kind: "research", research: skeleton };
}

export async function persistBackgroundResearchRecord(user: SessionUser, research: unknown) {
  const repository = getBackgroundResearchRepository();
  if (!repository) return;
  const data = (research || {}) as Record<string, unknown>;
  const entityId = String(data.entityId || "");
  const entityType = String(data.entityType || "");
  if (!entityId || !entityType) return;
  try {
    await repository.save({
      teamId: user.teamId,
      ownerId: user.id,
      entityType,
      entityId,
      company: String(data.company || ""),
      country: String(data.country || ""),
      score: Number(data.score || 0),
      verdict: String(data.verdict || ""),
      summary: String(data.summary || ""),
      engine: String(data.engine || ""),
      crmOnly: Boolean(data.crmOnly),
      payloadJson: JSON.stringify(data),
      createdBy: user.id
    });
  } catch (error) {
    console.error("background research record persist failed:", error);
  }
}
