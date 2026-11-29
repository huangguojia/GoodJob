/**
 * 统一多联系人引擎（2026-11-28）。
 *
 * GoodJob 的每个获客入口（CLI AI 获客、Lfind、官网审查规则抽取、官网 AI 整理、
 * 深入查询的联网搜索 / Runner 调研、联系人补全服务、数据源与超级搜索的来源记录）
 * 发现信息的方式各不相同，但联系人从这里开始走同一条流水线：
 *
 *   规范化（邮箱 / 电话 / 分机） → 职位与部门识别 → 多选职能与采购中心角色
 *   → 评分（scoreAcquisitionContact） → 去重与公司级合并 → 总机识别
 *   → 阶段判定（发现 / 验证 / 推荐） → 业务相关性排序 → 保存
 *
 * 规则只实现一次：评分、角色、电话解析、阶段、排序全部复用 ai-engine-prompts.ts 的同一批函数，
 * 因此相同证据的同一个人，不会因为入口不同而得到不同的评分或阶段。
 *
 * 真实性红线：
 * - 不猜邮箱、不生成电话、部门信箱不算个人邮箱；
 * - 多人共用、无分机的号码是公司总机，不能验证任何个人；
 * - 没有逐字证据，不升「验证」；不确定的人和号码保留原值并标记待核查，绝不删除；
 * - 合并只追加不覆盖：已有联系方式永不丢失，职位冲突另存，变更写入 mergeLog。
 */
import {
  acquisitionBuyingRoles,
  acquisitionContactLimit,
  acquisitionContactRoles,
  acquisitionDepartment,
  acquisitionEvidenceNamesPerson,
  acquisitionEvidencePhones,
  acquisitionSocialUrlInText,
  applyAcquisitionContactStages,
  buildExtractedContactChannels,
  compareAcquisitionContacts,
  isPlaceholderContactName,
  normalizeAcquisitionContactEmail,
  normalizeAcquisitionSocialUrl,
  parseAcquisitionContactPhones,
  scoreAcquisitionContact,
  type EngineAcquisitionContact,
  type EngineAcquisitionContactRole
} from "./ai-engine-prompts.js";
import type { ExtractedContactChannel, ExtractedWebsiteContact, ProspectContactEvidenceVerification } from "./types.js";

export interface ContactEngineContext {
  /** 公司名：从个人记录上剥离出的公共信箱，记到以公司名命名的公司公开渠道 */
  companyName?: string;
  /** 公司官网：决定来源是否为官网/员工页、邮箱域名是否与官网一致 */
  companyWebsite?: string;
  /** 单次入库（一次搜索/一次审查）最多接收的个人联系人数，默认 acquisitionContactLimit()（25）；状态对账传 Infinity */
  perRunLimit?: number;
  /** 公司历史联系人总数上限，默认 CONTACT_HISTORY_LIMIT 或 100；已有联系人永不因此被删除 */
  historyLimit?: number;
}

export const CONTACT_HISTORY_LIMIT_DEFAULT = 100;

export function contactHistoryLimit(value?: number) {
  const pick = (raw: unknown) => {
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 0;
  };
  return pick(value) || pick(process.env.CONTACT_HISTORY_LIMIT) || CONTACT_HISTORY_LIMIT_DEFAULT;
}

const ROLE_CODES = new Set<EngineAcquisitionContactRole>([
  "decision_maker", "purchasing", "supply_chain", "technical", "production", "operations", "commercial", "other"
]);

/** 各入口写的占位职位不是职位原文，不能用来推导角色 */
const PLACEHOLDER_TITLE = /^(公开联系人|公开来源联系人|联系人补全结果|公司公开联系|公开联系|public company contact|public contact|contact person|contact|n\/?a|unknown|待维护|待确认)$/iu;

/** 句子样的「姓名/职位」多半是页面文本误抽（如 Limited Warranty | you agree to ...），保留但待核查 */
const IMPLAUSIBLE_PERSON = /\b(you agree|your|relinquish|rights reserved|terms|privacy|policy|warranty|copyright|cookie|shipping policy|return policy)\b/iu;

/** 引擎维护的原因码：每次重算整体替换，保证幂等 */
const ENGINE_REASON_CODES = new Set([
  "CONTACT_STAGE_DISCOVERED", "CONTACT_STAGE_VERIFIED", "CONTACT_STAGE_RECOMMENDED",
  "PHONE_SHARED_SWITCHBOARD", "CONTACT_REVIEW_NEEDED", "DUPLICATE_REVIEW_NEEDED",
  "PHONE_FORMAT_REVIEW_NEEDED", "CONTACT_MULTI_ROLE"
]);

function unique(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * 身份比较用的姓名键：
 * - 「Terry O. Rourke · President」这类把职位拼进姓名的写法，只取姓名部分；
 * - 去掉标点（「Gary Lambert, Jr.」=「Gary Lambert Jr.」）与单字母中间名缩写（「Joseph M. Pehanick」=「Joseph Pehanick」）；
 * - 保留 Jr. / Sr. / II / III：父子同名必须区分（John D. McCarthy Jr. ≠ John D. McCarthy III）。
 */
const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

export interface ParsedContactName {
  first: string;
  last: string;
  /** 中间名只保留首字母（Joseph Michael ≈ Joseph M.） */
  middleInitials: string[];
  suffix: string;
}

export function parseContactName(name: string): ParsedContactName {
  const tokens = String(name || "").split(/\s+[·|]\s+/u)[0]!.toLocaleLowerCase("en-US")
    .replace(/[.,'’()]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  const suffix = tokens.length > 2 && NAME_SUFFIXES.has(tokens.at(-1)!) ? tokens.pop()! : "";
  return {
    first: tokens[0] || "",
    last: tokens.length > 1 ? tokens.at(-1)! : "",
    middleInitials: tokens.slice(1, -1).map((token) => token[0]!).filter(Boolean),
    suffix
  };
}

export function normalizeContactName(name: string) {
  const parsed = parseContactName(name);
  return [parsed.first, parsed.last, parsed.suffix].filter(Boolean).join(" ");
}

/**
 * 两个姓名是否可能是同一个人：
 * - different：名或姓不同；或 Jr./Sr./III 两边都有但不同（父子）；或两边都有中间名首字母但不同（Joseph J. ≠ Joseph M.）
 * - loose：一边有中间名首字母或后缀、另一边没有（可能省略，也可能是同家族的另一个人）→ 只有职位相容才合并
 * - same：完全一致（只差标点、中间名全称与缩写）
 */
export function compareContactNames(left: string, right: string): "same" | "loose" | "different" {
  const a = parseContactName(left);
  const b = parseContactName(right);
  if (!a.first || a.first !== b.first || a.last !== b.last) return "different";
  if (a.suffix && b.suffix && a.suffix !== b.suffix) return "different";
  if (a.middleInitials.length && b.middleInitials.length && a.middleInitials[0] !== b.middleInitials[0]) return "different";
  // 2026-11-28 实测：家族企业里「Joseph Pehanick」与「Joseph J. Pehanick」可能是两个人，缺中间名一方不能只凭同职能合并
  if (a.suffix !== b.suffix || a.middleInitials.length !== b.middleInitials.length) return "loose";
  return "same";
}

export function contactTitleText(contact: Pick<ExtractedWebsiteContact, "title">) {
  const title = String(contact.title || "").replace(/\s+/gu, " ").trim();
  return PLACEHOLDER_TITLE.test(title) ? "" : title;
}

export function isPersonContact(contact: Pick<ExtractedWebsiteContact, "kind" | "name">) {
  return contact.kind === "person" && !isPlaceholderContactName(String(contact.name || ""));
}

function implausiblePerson(contact: ExtractedWebsiteContact) {
  const title = contactTitleText(contact);
  return title.length > 90 || IMPLAUSIBLE_PERSON.test(`${contact.name} ${title}`);
}

function normalizeEmails(values: string[] = []) {
  return unique(values.map((value) => String(value || "").trim().replace(/^mailto:/iu, "").toLocaleLowerCase("en-US"))
    .filter((value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(value)));
}

/** 电话统一走同一个解析器：多号码拆分、分机单独保留（「号码 x分机」）、不拼接 */
export function normalizeContactPhones(values: string[] = []) {
  return unique(values.flatMap((value) => parseAcquisitionContactPhones(value)));
}

/** 无 + 号却有 12 位以上数字的号码，常见于分机被拼进主号码的旧数据：保留原值，只标记待核查 */
export function suspiciousConcatenatedPhone(phone: string) {
  const base = phone.split(" x")[0] || "";
  return !base.startsWith("+") && base.replace(/\D/gu, "").length >= 12;
}

/** 逐字证据：evidenceQuote 优先；evidenceExcerpt 只有不是评分摘要时才算原文 */
export function contactVerbatimEvidence(contact: Pick<ExtractedWebsiteContact, "evidenceQuote" | "evidenceExcerpt">) {
  if (contact.evidenceQuote) return contact.evidenceQuote;
  const excerpt = String(contact.evidenceExcerpt || "");
  return excerpt && !excerpt.startsWith("评分依据") ? excerpt : "";
}

interface EvaluatedContact {
  contact: ExtractedWebsiteContact;
  engine: EngineAcquisitionContact | null;
  review: string[];
}

/** 单个联系人：规范化 + 角色 + 评分 + 验证前提（阶段与位次在公司级 finalize 里定） */
function evaluateContact(contact: ExtractedWebsiteContact, context: ContactEngineContext): EvaluatedContact {
  const rawEvidence = contactVerbatimEvidence(contact);
  // 公开主页链接必须是合法平台主页，且如果本条记录带逐字证据，链接必须逐字出现在证据里
  const socialLinks = (values: string[] | undefined, kind: "linkedin" | "social") =>
    unique((values || []).map((value) => normalizeAcquisitionSocialUrl(value, kind)))
      .filter((url) => url && (!rawEvidence || acquisitionSocialUrlInText(rawEvidence, url)));
  const normalized: ExtractedWebsiteContact = {
    ...contact,
    name: String(contact.name || "").trim(),
    title: String(contact.title || "").trim(),
    emails: normalizeEmails(contact.emails),
    phones: normalizeContactPhones(contact.phones),
    whatsapp: normalizeContactPhones(contact.whatsapp),
    linkedin: socialLinks(contact.linkedin, "linkedin"),
    socialProfiles: socialLinks(contact.socialProfiles, "social"),
    // 规范形式：每条记录都带来源清单（未合并过的记录也一样），否则合并前后形态不同，重复导入不幂等
    corroboratedSources: contact.corroboratedSources?.length
      ? contact.corroboratedSources
      : [{ sourceId: contact.source, sourceLabel: contact.sourceLabel || contact.source, evidenceUrl: contact.evidenceUrl }]
  };
  const channels = buildExtractedContactChannels({
    emails: normalized.emails,
    phones: normalized.phones,
    whatsapp: normalized.whatsapp,
    linkedin: normalized.linkedin,
    socialProfiles: normalized.socialProfiles,
    sourceUrl: normalized.evidenceUrl,
    evidence: rawEvidence,
    kind: normalized.kind,
    name: normalized.name,
    sourceFromCompany: normalized.evidenceUrlFallback === true
  });
  if (channels.length) normalized.channels = channels;
  else delete normalized.channels;
  // 空数组一律去掉（原地删除，保持其余键的顺序）：同一份数据的规范形式唯一，重复合并才幂等
  for (const key of ["declaredBuyingRoles", "alternateTitles", "nameVariants", "linkedin", "socialProfiles"] as const) {
    if (!normalized[key]?.length) delete normalized[key];
  }
  if (normalized.kind !== "person") delete normalized.nameVariants;
  if (!isPersonContact(normalized)) {
    // 「Sales Desk」「Customer Service」这类标成 person 的信箱/部门标签，统一改记为公司公开渠道
    return { contact: normalized.kind === "person" ? { ...normalized, kind: "company" } : normalized, engine: null, review: [] };
  }
  const title = contactTitleText(normalized);
  const declaredRoles = (normalized.roles || [])
    .filter((role): role is EngineAcquisitionContactRole => ROLE_CODES.has(role as EngineAcquisitionContactRole));
  const roles: EngineAcquisitionContactRole[] = title
    ? acquisitionContactRoles(title)
    : declaredRoles.length ? declaredRoles : ["other"];
  const role = roles[0] || "other";
  const personalEmail = normalized.emails.map(normalizeAcquisitionContactEmail).find(Boolean) || "";
  const sourceUrl = String(normalized.evidenceUrl || "");
  const sourceFromCompany = normalized.evidenceUrlFallback === true;
  const evidence = contactVerbatimEvidence(normalized);
  const score = scoreAcquisitionContact({
    role,
    roles,
    roleFromTitle: Boolean(title),
    title,
    email: personalEmail,
    sourceUrl,
    companyWebsite: context.companyWebsite || "",
    sourceFromCompany,
    evidenceText: evidence
  });
  const named = acquisitionEvidenceNamesPerson(evidence, normalized.name.split(/\s+[·|]\s+/u)[0] || normalized.name);
  const review: string[] = [];
  const implausible = implausiblePerson(normalized);
  if (implausible) review.push("CONTACT_REVIEW_NEEDED");
  if (normalized.phones.some(suspiciousConcatenatedPhone)) review.push("PHONE_FORMAT_REVIEW_NEEDED");
  const engine: EngineAcquisitionContact = {
    name: normalized.name,
    title,
    email: personalEmail,
    role,
    sourceUrl,
    roleFromTitle: Boolean(title),
    identified: role !== "other",
    saved: true,
    qualified: role !== "other" && Boolean(title) && Boolean(personalEmail)
      && score.dimensions.sourceCredibility.score >= 35,
    score,
    roles,
    buyingRoles: title ? acquisitionBuyingRoles(title, roles) : [],
    declaredBuyingRoles: [],
    department: acquisitionDepartment(normalized.department || "", roles),
    phone: normalized.phones[0] || "",
    phones: normalized.phones,
    evidence,
    evidenceEmail: Boolean(personalEmail) && named && evidence.toLocaleLowerCase("en-US").includes(personalEmail),
    // 疑似拼接的旧号码不参与验证：号码本身是否正确都未确认
    evidencePhones: named
      ? acquisitionEvidencePhones(evidence, normalized.phones.filter((phone) => !suspiciousConcatenatedPhone(phone)))
      : [],
    verifiable: Boolean(title) && !sourceFromCompany && !implausible
      && score.dimensions.sourceCredibility.score >= 35,
    sourceFromCompany,
    stage: "discovered",
    rank: 0
  };
  return { contact: normalized, engine, review };
}

function stageVerification(
  stage: NonNullable<ExtractedWebsiteContact["stage"]>,
  contact: ExtractedWebsiteContact,
  previous?: ProspectContactEvidenceVerification
): ProspectContactEvidenceVerification {
  // 「verified」只保留来源自己给出的投递级验证（如联系人补全服务高置信结果），引擎不凭空授予
  if (previous === "verified" && stage !== "discovered") return "verified";
  if (stage !== "discovered") return "source_confirmed";
  return contact.emails.length || contact.phones.length || contact.whatsapp.length
    || contact.linkedin?.length || contact.socialProfiles?.length || contact.channels?.length
    ? "syntax_valid" : "unverified";
}

/**
 * 公司级收尾：对一家公司的全部联系人统一评分、识别总机、判定阶段、排出位次。
 * 纯函数且幂等：同一份输入重复执行，结果完全相同。
 */
export function finalizeCompanyContacts(
  contacts: ExtractedWebsiteContact[],
  context: ContactEngineContext = {}
): ExtractedWebsiteContact[] {
  const evaluated = contacts.map((contact) => evaluateContact(contact, context));
  const people = evaluated.filter((item): item is EvaluatedContact & { engine: EngineAcquisitionContact } => Boolean(item.engine));
  // 公司公开渠道上的号码（无分机）是公司总机
  const companyLines = evaluated.filter((item) => !item.engine).flatMap((item) => item.contact.phones);
  const staged = applyAcquisitionContactStages(people.map((item) => item.engine), companyLines);
  const order = staged
    .map((engine, index) => ({ engine, index }))
    .sort((left, right) => compareAcquisitionContacts(left.engine, right.engine) || left.index - right.index);
  const rankByIndex = new Map(order.map((item, position) => [item.index, position + 1]));
  let personIndex = 0;
  return evaluated.map((item) => {
    if (!item.engine) return item.contact;
    const index = personIndex++;
    const engine = staged[index]!;
    const stage = engine.stage;
    const engineReasons = unique([
      `CONTACT_STAGE_${stage.toUpperCase()}`,
      ...(engine.roles.length > 1 ? ["CONTACT_MULTI_ROLE"] : []),
      ...(engine.score?.reasons.includes("PHONE_SHARED_SWITCHBOARD") ? ["PHONE_SHARED_SWITCHBOARD"] : []),
      ...item.review,
      ...(item.contact.engineReasons || []).filter((code) => code === "DUPLICATE_REVIEW_NEEDED")
    ]);
    const dimensions = engine.score
      ? Object.entries(engine.score.dimensions).map(([key, dim]) => ({
          key, score: dim.score, verified: dim.verified, inferred: dim.inferred,
          evidence: dim.evidence, code: dim.code, reason: dim.reason
        }))
      : undefined;
    const finalEvidence = engine.evidence || item.contact.evidenceQuote || "";
    const finalChannels = buildExtractedContactChannels({
      emails: item.contact.emails, phones: item.contact.phones, whatsapp: item.contact.whatsapp,
      linkedin: item.contact.linkedin, socialProfiles: item.contact.socialProfiles,
      sourceUrl: item.contact.evidenceUrl, evidence: finalEvidence,
      kind: item.contact.kind, name: item.contact.name,
      sourceFromCompany: item.contact.evidenceUrlFallback === true
    });
    const merged: ExtractedWebsiteContact = {
      ...item.contact,
      ...(finalChannels.length ? { channels: finalChannels } : {}),
      roles: engine.roles,
      buyingRoles: engine.buyingRoles,
      department: engine.department,
      stage,
      rank: rankByIndex.get(index) || 0,
      contactScore: engine.score?.total,
      scoreDimensions: dimensions,
      verificationStatus: stageVerification(stage, item.contact, item.contact.verificationStatus),
      evidenceQuote: engine.evidence || item.contact.evidenceQuote || undefined,
      engineReasons,
      reasonCodes: unique([
        ...(item.contact.reasonCodes || []).filter((code) => !ENGINE_REASON_CODES.has(code)),
        ...engineReasons
      ])
    };
    if (!finalChannels.length) delete merged.channels;
    return merged;
  });
}

const TITLE_ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\bceo\b/gu, "chief executive officer"], [/\bcoo\b/gu, "chief operating officer"],
  [/\bcfo\b/gu, "chief financial officer"], [/\bcto\b/gu, "chief technology officer"],
  [/\bcso\b/gu, "chief sales officer"], [/\bsvp\b/gu, "senior vice president"],
  [/\bevp\b/gu, "executive vice president"], [/\bvp\b/gu, "vice president"],
  [/\bgm\b/gu, "general manager"], [/\bmgr\b/gu, "manager"], [/\bdir\b/gu, "director"],
  [/\bsr\b/gu, "senior"], [/\bmktg\b/gu, "marketing"], [/\bops\b/gu, "operations"]
];
const TITLE_STOPWORDS = new Set(["of", "and", "the", "for", "in", "at", "to", "a", "an"]);

function titleTokens(title: string) {
  let text = title.toLocaleLowerCase("en-US").replace(/&/gu, " and ");
  for (const [pattern, replacement] of TITLE_ABBREVIATIONS) text = text.replace(pattern, replacement);
  return new Set(text.split(/[^a-z0-9\u00c0-\uffff]+/u).filter((token) => token && !TITLE_STOPWORDS.has(token)));
}

/**
 * 职位是否可能指同一人：缩写展开后（CEO = Chief Executive Officer、VP = Vice President）比较词集。
 * 一方词集包含另一方 → 相容；词集重合 ≥ 60% 且主职能相同 → 相容（「Fairfield Manager」≈「Fairfield Service Center Manager」）；
 * 否则不相容（「Sales Manager」≠「Plant Manager」）。
 */
function titlesCompatible(left: ExtractedWebsiteContact, right: ExtractedWebsiteContact) {
  const a = contactTitleText(left);
  const b = contactTitleText(right);
  if (!a || !b) return true;
  const ta = titleTokens(a);
  const tb = titleTokens(b);
  if (!ta.size || !tb.size) return true;
  const shared = [...ta].filter((token) => tb.has(token)).length;
  if (shared === Math.min(ta.size, tb.size)) return true;
  const sameRole = acquisitionContactRoles(a)[0] === acquisitionContactRoles(b)[0];
  return sameRole && shared / Math.min(ta.size, tb.size) >= 0.6;
}

/**
 * 两条记录的姓名关系：先比主姓名；再拿双方吸收过的全部姓名写法两两比对，
 * 任何一对明确冲突（中间名首字母或后缀不同）都视为不同的人。
 */
export function contactNamesRelation(left: ExtractedWebsiteContact, right: ExtractedWebsiteContact): "same" | "loose" | "different" {
  const level = compareContactNames(left.name, right.name);
  if (level === "different") return "different";
  const leftNames = [left.name, ...(left.nameVariants || [])];
  const rightNames = [right.name, ...(right.nameVariants || [])];
  for (const a of leftNames) for (const b of rightNames) if (compareContactNames(a, b) === "different") return "different";
  return level;
}

/** 两个职位是否属于同一业务职能（职位描述变化、升职多半仍在同一职能内） */
function sharesFunctionRole(left: ExtractedWebsiteContact, right: ExtractedWebsiteContact) {
  const a = contactTitleText(left);
  const b = contactTitleText(right);
  if (!a || !b) return false;
  const rolesA = new Set(acquisitionContactRoles(a).filter((role) => role !== "other"));
  return acquisitionContactRoles(b).some((role) => role !== "other" && rolesA.has(role));
}

function personalEmailSet(contact: ExtractedWebsiteContact) {
  return new Set(contact.emails.map(normalizeAcquisitionContactEmail).filter(Boolean));
}

function sharesAny<T>(left: Set<T>, right: Set<T>) {
  for (const value of left) if (right.has(value)) return true;
  return false;
}

const verificationRank: Record<ProspectContactEvidenceVerification, number> = {
  verified: 4, source_confirmed: 3, syntax_valid: 2, unverified: 1
};

/** 两条同一人的记录合并：只追加不覆盖；真正有变化才写 mergeLog（幂等） */
function mergeSameContact(previous: ExtractedWebsiteContact, next: ExtractedWebsiteContact): ExtractedWebsiteContact {
  const changes: string[] = [];
  const addChannels = (field: "emails" | "phones" | "whatsapp" | "linkedin" | "socialProfiles") => {
    const before = previous[field] || [];
    const after = next[field] || [];
    const merged = unique([...before, ...after]);
    const added = merged.filter((value) => !before.includes(value));
    if (added.length) changes.push(`新增${field === "emails" ? "邮箱" : field === "phones" ? "电话" : field === "whatsapp" ? " WhatsApp" : field === "linkedin" ? " LinkedIn" : "社交主页"} ${added.join(", ")}`);
    return merged;
  };
  const emails = addChannels("emails");
  const phones = addChannels("phones");
  const whatsapp = addChannels("whatsapp");
  const linkedin = addChannels("linkedin");
  const socialProfiles = addChannels("socialProfiles");
  // 逐条联系方式：以「类型 + 值」为键只追加，不覆盖已有证据与验证状态；重复合并保持幂等。
  // 身份归属取更「保守但更强」的一档：company_channel > identity_confirmed > identity_unconfirmed，
  // 且只在两边都指向公司时才记为公司渠道，避免把个人渠道误降级。
  const identityRank: Record<NonNullable<ExtractedContactChannel["identityAttribution"]>, number> = {
    company_channel: 3, identity_confirmed: 2, identity_unconfirmed: 1
  };
  const channels = [...new Map([
    ...(next.channels || []),
    ...(previous.channels || [])
  ].map((channel) => [`${channel.channelType}|${channel.value.toLocaleLowerCase("en-US")}`, channel]))
    .values()].map((channel) => {
      const counterpart = [...(previous.channels || []), ...(next.channels || [])]
        .find((item) => item.channelType === channel.channelType && item.value.toLocaleLowerCase("en-US") === channel.value.toLocaleLowerCase("en-US"));
      const status: NonNullable<ExtractedContactChannel["identityAttribution"]> = channel.identityAttribution || "identity_unconfirmed";
      const other: NonNullable<ExtractedContactChannel["identityAttribution"]> = counterpart?.identityAttribution || "identity_unconfirmed";
      const stronger = identityRank[status] >= identityRank[other] ? status : other;
      // 公司渠道不能被个人记录idgets 升级；反过来个人渠道也不能因合并变成公司渠道
      return status === other ? channel : { ...channel, identityAttribution: stronger };
    });
  // 姓名写法只对个人有意义（防止经由无中间名记录的间接合并）；公司渠道不记录，避免无意义的字段变化
  const isPerson = previous.kind === "person" || next.kind === "person";
  const nameVariants = isPerson
    ? unique([previous.name, ...(previous.nameVariants || []), next.name, ...(next.nameVariants || [])]).filter((variant) => variant !== previous.name)
    : [];
  const previousTitle = contactTitleText(previous);
  const nextTitle = contactTitleText(next);
  let title = previous.title;
  let alternateTitles = previous.alternateTitles || [];
  if (!previousTitle && nextTitle) {
    title = next.title;
    changes.push(`补充职位 ${nextTitle}`);
  } else if (previousTitle && nextTitle && previousTitle.toLocaleLowerCase("en-US") !== nextTitle.toLocaleLowerCase("en-US")) {
    // 职位冲突：有逐字证据的新职位才可替换无证据的旧职位，旧职位另存；否则新职位另存
    const nextStronger = Boolean(contactVerbatimEvidence(next)) && !contactVerbatimEvidence(previous);
    if (nextStronger) {
      title = next.title;
      alternateTitles = unique([...alternateTitles, previous.title]);
      changes.push(`职位由「${previousTitle}」更新为有原文证据的「${nextTitle}」`);
    } else if (!alternateTitles.includes(next.title)) {
      alternateTitles = unique([...alternateTitles, next.title]);
      changes.push(`另一来源职位「${nextTitle}」已另存`);
    }
  }
  const verificationStatus = [previous.verificationStatus, next.verificationStatus]
    .filter((value): value is ProspectContactEvidenceVerification => Boolean(value))
    .sort((left, right) => verificationRank[right] - verificationRank[left])[0];
  const corroboratedSources = [...new Map([
    ...(previous.corroboratedSources || [{ sourceId: previous.source, sourceLabel: previous.sourceLabel || previous.source, evidenceUrl: previous.evidenceUrl }]),
    ...(next.corroboratedSources || [{ sourceId: next.source, sourceLabel: next.sourceLabel || next.source, evidenceUrl: next.evidenceUrl }])
  ].map((source) => [`${source.sourceId}|${source.evidenceUrl}`, source])).values()];
  const sourceAdded = corroboratedSources.length > (previous.corroboratedSources?.length || 1);
  const mergeLog = changes.length
    ? [...(previous.mergeLog || []), {
        at: next.observedAt || "",
        source: next.source,
        change: changes.join("；")
      }].slice(-20)
    : previous.mergeLog;
  const evidenceUrlFallback = previous.evidenceUrl && !previous.evidenceUrlFallback
    ? false
    : next.evidenceUrl && !next.evidenceUrlFallback ? false : (previous.evidenceUrlFallback || next.evidenceUrlFallback);
  return {
    ...previous,
    kind: previous.kind === "person" || next.kind === "person" ? "person" : "company",
    title,
    emails,
    phones,
    whatsapp,
    ...(linkedin.length ? { linkedin } : {}),
    ...(socialProfiles.length ? { socialProfiles } : {}),
    ...(channels.length ? { channels } : {}),
    ...(alternateTitles.length ? { alternateTitles } : {}),
    ...(nameVariants.length ? { nameVariants } : {}),
    department: previous.department || next.department,
    ...(unique([...(previous.declaredBuyingRoles || []), ...(next.declaredBuyingRoles || [])]).length
      ? { declaredBuyingRoles: unique([...(previous.declaredBuyingRoles || []), ...(next.declaredBuyingRoles || [])]) }
      : {}),
    // 每个来源的逐字证据都保留（去重拼接）：否则带联系方式的那段证据会在合并时丢失，人被错误降级
    evidenceQuote: joinEvidence(contactVerbatimEvidence(previous), contactVerbatimEvidence(next)),
    evidenceExcerpt: previous.evidenceExcerpt || next.evidenceExcerpt,
    // 来源页：优先保留联系人自己的来源页
    evidenceUrl: previous.evidenceUrl && !previous.evidenceUrlFallback ? previous.evidenceUrl : next.evidenceUrl && !next.evidenceUrlFallback ? next.evidenceUrl : previous.evidenceUrl || next.evidenceUrl,
    ...(evidenceUrlFallback ? { evidenceUrlFallback: true } : { evidenceUrlFallback: undefined }),
    confidence: Math.max(previous.confidence || 0, next.confidence || 0) || undefined,
    ...(verificationStatus ? { verificationStatus } : {}),
    observedAt: [previous.observedAt, next.observedAt].filter(Boolean).sort().at(-1),
    reasonCodes: unique([
      ...(previous.reasonCodes || []),
      ...(next.reasonCodes || []),
      ...(sourceAdded || previous.source !== next.source ? ["MULTI_SOURCE_DEDUPED"] : [])
    ]),
    corroboratedSources,
    ...(mergeLog?.length ? { mergeLog } : {})
  };
}

const EVIDENCE_SEPARATOR = " ‖ ";

function joinEvidence(...quotes: string[]) {
  const parts = unique(quotes.flatMap((quote) => String(quote || "").split(EVIDENCE_SEPARATOR)));
  return parts.length ? parts.join(EVIDENCE_SEPARATOR).slice(0, 2000) : undefined;
}

function flagDuplicateReview(contact: ExtractedWebsiteContact): ExtractedWebsiteContact {
  return {
    ...contact,
    engineReasons: unique([...(contact.engineReasons || []), "DUPLICATE_REVIEW_NEEDED"])
  };
}

/**
 * 同一人判定：
 * 1. 共享个人邮箱（大小写不敏感）且姓名相容 → 同一人；姓名不同 → 保留两条并标记待核查；
 * 2. 无共享邮箱：姓名相同 + 职位相容 + 个人邮箱不冲突 → 同一人；
 *    姓名相同但职位或邮箱冲突 → 不强行合并，两条都标记待核查；
 * 3. 公司公开渠道：任一渠道相同即为同一条。
 */
function placeContact(list: ExtractedWebsiteContact[], incoming: ExtractedWebsiteContact) {
  if (!isPersonContact(incoming)) {
    const channels = new Set([...incoming.emails, ...incoming.phones, ...incoming.whatsapp, ...(incoming.linkedin || []), ...(incoming.socialProfiles || [])]);
    // 公司公开渠道：任一渠道相同，或同一公司名，即为同一条（同一家公司的公共渠道合并保存）
    const incomingName = String(incoming.name || "").trim().toLocaleLowerCase("en-US");
    const index = list.findIndex((item) => !isPersonContact(item)
      && ((channels.size && sharesAny(channels, new Set([...item.emails, ...item.phones, ...item.whatsapp, ...(item.linkedin || []), ...(item.socialProfiles || [])])))
        || (Boolean(incomingName) && String(item.name || "").trim().toLocaleLowerCase("en-US") === incomingName)));
    if (index >= 0) list[index] = mergeSameContact(list[index]!, incoming);
    else list.push(incoming);
    return;
  }
  const emails = personalEmailSet(incoming);
  const byEmail = emails.size
    ? list.findIndex((item) => isPersonContact(item) && sharesAny(emails, personalEmailSet(item)))
    : -1;
  if (byEmail >= 0) {
    const existing = list[byEmail]!;
    // 同一个人邮箱：姓名只要不是明确不同（名/姓不同、后缀或中间名冲突）就是同一人
    if (contactNamesRelation(existing, incoming) !== "different") {
      list[byEmail] = mergeSameContact(existing, incoming);
    } else {
      list[byEmail] = flagDuplicateReview(existing);
      list.push(flagDuplicateReview(incoming));
    }
    return;
  }
  const sameName = list
    .map((item, index) => ({ item, index, match: isPersonContact(item) ? contactNamesRelation(item, incoming) : "different" as const }))
    .filter(({ match }) => match !== "different");
  // 同一人判定（无共享个人邮箱时）：
  // - 姓名 same：职位相容，或职位属于同一业务职能（描述变化、升职）→ 同一人
  // - 姓名 loose（一边缺 Jr./Sr.）：只有职位相容才合并，防止把父子并成一人
  // - 个人邮箱冲突 → 一律不合并
  const compatible = sameName.find(({ item, match }) => {
    const itemEmails = personalEmailSet(item);
    const emailConflict = emails.size > 0 && itemEmails.size > 0 && !sharesAny(emails, itemEmails);
    if (emailConflict) return false;
    return titlesCompatible(item, incoming) || (match === "same" && sharesFunctionRole(item, incoming));
  });
  if (compatible) {
    list[compatible.index] = mergeSameContact(compatible.item, incoming);
    return;
  }
  if (sameName.length) {
    for (const { index } of sameName) list[index] = flagDuplicateReview(list[index]!);
    list.push(flagDuplicateReview(incoming));
    return;
  }
  list.push(incoming);
}

/**
 * 公共信箱不属于任何个人：info@、sales@、contact@、support@ 等出现在个人记录上时，
 * 从个人记录移出、记到公司公开渠道（不删除），个人记录留痕 GENERIC_MAILBOX_DETACHED。
 */
function detachGenericMailboxes(contacts: ExtractedWebsiteContact[], context: ContactEngineContext) {
  return contacts.flatMap((contact) => {
    if (!isPersonContact(contact)) return [contact];
    const generic = contact.emails.filter((email) => !normalizeAcquisitionContactEmail(email));
    if (!generic.length) return [contact];
    // 公共信箱从个人移到公司渠道时，逐条联系方式也要跟着走；LinkedIn/社交主页仍留在个人身上
    const personChannels = (contact.channels || []).filter((channel) =>
      !(channel.channelType === "email" && generic.includes(channel.value)));
    const person: ExtractedWebsiteContact = {
      ...contact,
      emails: contact.emails.filter((email) => normalizeAcquisitionContactEmail(email)),
      ...(personChannels.length ? { channels: personChannels } : {}),
      reasonCodes: unique([...(contact.reasonCodes || []), "GENERIC_MAILBOX_DETACHED"])
    };
    const genericChannels = buildExtractedContactChannels({
      emails: generic, sourceUrl: contact.evidenceUrl, evidence: contactVerbatimEvidence(contact),
      kind: "company"  // 公共信箱恒属公司公开渠道，不归属到个人
    });
    const channel: ExtractedWebsiteContact = {
      kind: "company",
      name: context.companyName || "公司公开渠道",
      title: "公司公开联系",
      emails: generic,
      phones: [],
      whatsapp: [],
      ...(genericChannels.length ? { channels: genericChannels } : {}),
      source: contact.source,
      sourceLabel: contact.sourceLabel,
      sourceKind: contact.sourceKind,
      verificationStatus: contact.emails.length ? "syntax_valid" : "unverified",
      observedAt: contact.observedAt,
      reasonCodes: ["GENERIC_MAILBOX_FROM_PERSON_RECORD"],
      evidenceUrl: contact.evidenceUrl,
      corroboratedSources: contact.corroboratedSources
    };
    return [person, channel];
  });
}

/**
 * 收敛合并：逐条放置与顺序有关（A 与 B 共用号码、B 与 C 共用信箱时，A 与 C 可能要第二次导入才合并）。
 * 放置完成后反复执行「公司渠道共享渠道或同名 → 合并」「个人共享个人邮箱且姓名不冲突 → 合并」直到不再变化，
 * 保证同一份数据无论导入几次、以什么顺序导入，结果都一样（幂等）。
 */
function consolidateContacts(list: ExtractedWebsiteContact[]) {
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!;
        const b = list[j]!;
        const aPerson = isPersonContact(a);
        const bPerson = isPersonContact(b);
        let same = false;
        if (!aPerson && !bPerson) {
          const channels = new Set([...a.emails, ...a.phones, ...a.whatsapp, ...(a.linkedin || []), ...(a.socialProfiles || [])]);
          const nameA = String(a.name || "").trim().toLocaleLowerCase("en-US");
          same = sharesAny(channels, new Set([...b.emails, ...b.phones, ...b.whatsapp, ...(b.linkedin || []), ...(b.socialProfiles || [])]))
            || (Boolean(nameA) && nameA === String(b.name || "").trim().toLocaleLowerCase("en-US"));
        } else if (aPerson && bPerson) {
          same = sharesAny(personalEmailSet(a), personalEmailSet(b)) && contactNamesRelation(a, b) !== "different";
        }
        if (!same) continue;
        list[i] = mergeSameContact(a, b);
        list.splice(j, 1);
        changed = true;
        break outer;
      }
    }
  }
  return list;
}

export interface CompanyContactMergeResult {
  contacts: ExtractedWebsiteContact[];
  /** 超过单次上限而未接收的新个人联系人数 */
  skippedPerRun: number;
  /** 超过公司历史上限而未接收的新个人联系人数（已有联系人从不删除） */
  skippedHistory: number;
}

/**
 * 公司级合并（全部入口共用）：
 * - 单次上限：本次传入的新个人联系人按相关性只取前 perRunLimit 位（默认 25）；
 * - 历史上限：公司累计个人联系人超过 historyLimit（默认 100）时，不再接收新的人，已有的人一个都不删；
 * - 合并只追加不覆盖，最后统一 finalize（评分 / 总机 / 阶段 / 位次）。
 * 幂等：同一份结果重复合并，不产生重复联系人，也不追加变更记录。
 */
export function mergeCompanyContacts(
  existing: ExtractedWebsiteContact[],
  incoming: ExtractedWebsiteContact[],
  context: ContactEngineContext = {}
): CompanyContactMergeResult {
  // 状态对账（同一候选的两个版本合并）不是一次搜索，传 Infinity 不做单次截断
  const perRunLimit = context.perRunLimit === Number.POSITIVE_INFINITY
    ? Number.POSITIVE_INFINITY
    : acquisitionContactLimit(context.perRunLimit);
  const historyLimit = contactHistoryLimit(context.historyLimit);
  const normalize = (items: ExtractedWebsiteContact[]) => items.map((contact) => evaluateContact(contact, context).contact);
  const incomingRanked = finalizeCompanyContacts(detachGenericMailboxes(normalize(incoming), context), context);
  const incomingPeople = incomingRanked.filter(isPersonContact).sort((left, right) => (left.rank || 0) - (right.rank || 0));
  const acceptedPeople = new Set(incomingPeople.slice(0, perRunLimit));
  const skippedPerRun = Math.max(0, incomingPeople.length - acceptedPeople.size);
  const list: ExtractedWebsiteContact[] = [];
  // 「疑似重复」是每次合并重新判定的派生标记：先清掉旧标记，避免重复已合并后仍挂着待核查
  for (const contact of detachGenericMailboxes(normalize(existing), context)) {
    placeContact(list, {
      ...contact,
      engineReasons: (contact.engineReasons || []).filter((code) => code !== "DUPLICATE_REVIEW_NEEDED")
    });
  }
  let skippedHistory = 0;
  for (const contact of incomingRanked) {
    if (isPersonContact(contact) && !acceptedPeople.has(contact)) continue;
    // 引擎计算字段不随新数据带入：合并后重新计算
    const { stage: _stage, rank: _rank, contactScore: _score, engineReasons: _reasons, ...raw } = contact;
    const before = list.length;
    const peopleBefore = list.filter(isPersonContact).length;
    if (isPersonContact(raw) && peopleBefore >= historyLimit) {
      const probe = [...list];
      placeContact(probe, raw);
      if (probe.length > before) {
        skippedHistory += 1;
        continue;
      }
    }
    placeContact(list, raw);
  }
  return { contacts: finalizeCompanyContacts(consolidateContacts(list), context), skippedPerRun, skippedHistory };
}
