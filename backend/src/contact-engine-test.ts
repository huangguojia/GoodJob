/**
 * 统一多联系人引擎测试（2026-11-28）。
 * 覆盖：多岗位识别、评分、电话拆分与分机、总机识别、个人联系方式验证、邮箱处理、
 * 去重与合并（幂等、不覆盖、待核查）、阶段判定、单次与历史上限，以及跨入口一致性：
 * 同一个人在相同证据条件下，经 CLI AI 获客 / Lfind / 官网 AI 整理 / 深入查询调研
 * 进入系统，必须得到相同的职能、采购角色、评分与阶段。
 */
import assert from "node:assert/strict";
import { acquisitionExtractedContacts, normalizeAcquisitionCompanies } from "./ai-engine-prompts.js";
import {
  finalizeCompanyContacts,
  mergeCompanyContacts,
  normalizeContactPhones,
  suspiciousConcatenatedPhone
} from "./contact-engine.js";
import { mergeProspectContactEvidence, sourceRecordContactEvidence } from "./prospect-contact-enrichment.js";
import { lfindPeopleEvidence, lfindResultSchema } from "./routes/lead-finder.js";
import { validateAiWebsiteContacts } from "./website-contact-ai.js";
import type { ExtractedWebsiteContact } from "./types.js";

let checked = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  checked += 1;
}

const site = "https://detroit-like.example";
const teamPage = `${site}/our-team`;
const quote = "Bryan Ogg Director of Sales & Purchasing Main: 248-545-8862 (x314) Direct: 248-556-4072 bryan@detroit-like.example";
const bryanRaw = {
  name: "Bryan Ogg",
  title: "Director of Sales & Purchasing",
  email: "bryan@detroit-like.example",
  phone: "248-545-8862 x314; Direct: 248-556-4072",
  sourceUrl: teamPage,
  evidence: quote
};
const person = (overrides: Partial<ExtractedWebsiteContact>): ExtractedWebsiteContact => ({
  kind: "person", name: "", title: "", emails: [], phones: [], whatsapp: [],
  source: "test", evidenceUrl: teamPage, ...overrides
});

// ── 1. 电话：多号码拆分、直线优先、分机独立、不拼接 ─────────────────────────────
check(normalizeContactPhones(["248-545-8862 x368"]).join("|") === "2485458862 x368",
  "248-545-8862 x368 必须保留为主号码 + 独立分机，不能变成 2485458862368");
check(normalizeContactPhones(["Main: 248-545-8862 (x315) Direct: 248-251-0577"]).join("|") === "2482510577|2485458862 x315",
  "多号码拆分且直线在前");
check(normalizeContactPhones(["2485458862 x368", "2485458862 x368"]).length === 1, "重复号码去重");
check(suspiciousConcatenatedPhone("2485458862368") && !suspiciousConcatenatedPhone("+12485458862") && !suspiciousConcatenatedPhone("2485458862 x368"),
  "12 位以上且无 + 号的号码识别为疑似分机拼接（只标记，不改写）");

// ── 2. 跨入口一致性 ─────────────────────────────────────────────────────────
const cliRecord = normalizeAcquisitionCompanies({ companies: [{ company: "Detroit Like", website: site, contacts: [bryanRaw] }] })[0]!;
const viaCli = finalizeCompanyContacts(acquisitionExtractedContacts(cliRecord, "2026-11-28T00:00:00.000Z"), { companyWebsite: site });

const lfindParsed = lfindResultSchema.parse({ opportunities: [{
  company: "Detroit Like", website: site, contactInfo: "", sources: [{ url: teamPage, title: "Our team" }], contacts: [bryanRaw]
}] });
const viaLfind = finalizeCompanyContacts(lfindPeopleEvidence(lfindParsed.opportunities[0]!, "Lfind"), { companyWebsite: site });

const viaWebsiteAi = finalizeCompanyContacts(validateAiWebsiteContacts({ contacts: [{
  pageIndex: 1,
  name: "Bryan Ogg",
  title: "Director of Sales & Purchasing",
  emails: ["bryan@detroit-like.example"],
  phones: ["248-545-8862 x314", "248-556-4072"],
  evidenceQuote: quote
}] }, [{ sourceUrl: teamPage, text: `Our Team\n${quote}\nTim Potts Shipping Coordinator Main: 248-545-8862` }]), { companyWebsite: site });

// 深入查询（联网搜索 / Runner 调研）产出的结构：researchContactEvidence 每个渠道一条，evidenceExcerpt 为原文
const viaResearch = mergeCompanyContacts([], [
  person({ name: "Bryan Ogg", title: "Director of Sales & Purchasing", emails: ["bryan@detroit-like.example"], source: "native_web_search", sourceKind: "web_search", evidenceExcerpt: quote }),
  person({ name: "Bryan Ogg", title: "Director of Sales & Purchasing", phones: ["2485564072"], source: "native_web_search", sourceKind: "web_search", evidenceExcerpt: quote }),
  person({ name: "Bryan Ogg", title: "Director of Sales & Purchasing", phones: ["248-545-8862 x314"], source: "native_web_search", sourceKind: "web_search", evidenceExcerpt: quote })
], { companyWebsite: site }).contacts;

const signature = (list: ExtractedWebsiteContact[]) => {
  const bryan = list.find((item) => item.name === "Bryan Ogg");
  return bryan && JSON.stringify({
    roles: bryan.roles, buyingRoles: bryan.buyingRoles, department: bryan.department,
    score: bryan.contactScore, stage: bryan.stage, emails: bryan.emails, phones: [...bryan.phones].sort(),
    dims: (bryan.scoreDimensions || []).map((dim) => `${dim.key}=${dim.score}`).join(",")
  });
};
const cliSig = signature(viaCli);
check(Boolean(cliSig), "CLI 入口产出联系人");
check(signature(viaLfind) === cliSig, `Lfind 与 CLI 在相同证据下结果必须一致\nCLI   ${cliSig}\nLfind ${signature(viaLfind)}`);
check(signature(viaWebsiteAi) === cliSig, `官网 AI 与 CLI 在相同证据下结果必须一致\nCLI ${cliSig}\nWeb ${signature(viaWebsiteAi)}`);
check(signature(viaResearch) === cliSig, `深入查询与 CLI 在相同证据下结果必须一致\nCLI ${cliSig}\nRes ${signature(viaResearch)}`);
const bryan = viaCli.find((item) => item.name === "Bryan Ogg")!;
check(bryan.roles?.includes("purchasing") && bryan.roles?.includes("commercial"),
  "Director of Sales & Purchasing 同时识别为销售与采购职能");
check(bryan.stage === "recommended" && bryan.phones.join("|") === "2485564072|2485458862 x314",
  "直线 + 分机 + 个人邮箱均有逐字证据 → 推荐；直线在前、分机独立");

// 跨入口合并：同一人只保留一条，且幂等
const cross = mergeProspectContactEvidence(
  mergeProspectContactEvidence(mergeProspectContactEvidence([], viaCli, { companyWebsite: site }), viaLfind, { companyWebsite: site }),
  viaWebsiteAi,
  { companyWebsite: site }
);
check(cross.filter((item) => item.name === "Bryan Ogg").length === 1, "跨入口重复采集同一人只保留一条");
const crossAgain = mergeProspectContactEvidence(cross, viaWebsiteAi, { companyWebsite: site });
check(JSON.stringify(crossAgain) === JSON.stringify(cross), "同一份结果重复合并完全幂等（不新增联系人、不追加变更记录）");

// 来源记录（数据源搜索 / 超级搜索）只有姓名 + 联系方式、没有职位原文：并入同一人，不降低已有信息
const sourceRecord = sourceRecordContactEvidence({
  company: "Detroit Like", contact: "Bryan Ogg", contactInfo: "bryan@detroit-like.example",
  source: "provider_x", sourceLabel: "Provider X", sourceEvidence: [], createdAt: "2026-11-28T00:00:00.000Z"
});
const withSource = mergeProspectContactEvidence(cross, sourceRecord, { companyWebsite: site });
const bryanAfter = withSource.find((item) => item.name === "Bryan Ogg")!;
check(withSource.filter((item) => item.name === "Bryan Ogg").length === 1
  && bryanAfter.title === "Director of Sales & Purchasing" && bryanAfter.stage === "recommended"
  && bryanAfter.corroboratedSources?.some((item) => item.sourceId === "provider_x"),
  "无职位的来源记录并入同一人：职位、阶段不被覆盖，来源被记录");

// ── 3. 总机 ───────────────────────────────────────────────────────────────────
const switchboard = finalizeCompanyContacts([
  person({ name: "Tim Potts", title: "Shipping Coordinator", phones: ["248-545-8862"], evidenceQuote: "Tim Potts Shipping Coordinator Main: 248-545-8862" }),
  person({ name: "Eddie Binns", title: "Tire Technician", phones: ["248-545-8862"], evidenceQuote: "Eddie Binns Tire Technician Main: 248-545-8862" }),
  person({ name: "Kebra Ramsey", title: "Shipping Coordinator", phones: ["248-545-8862 x318"], evidenceQuote: "Kebra Ramsey Shipping Coordinator Main: 248-545-8862 (x318)" })
], { companyWebsite: site });
const sw = (name: string) => switchboard.find((item) => item.name === name)!;
check(sw("Tim Potts").stage === "discovered" && sw("Tim Potts").engineReasons?.includes("PHONE_SHARED_SWITCHBOARD"),
  "两人以上共用、无分机的号码是公司总机，不能验证个人");
check(sw("Kebra Ramsey").stage !== "discovered", "总机 + 个人分机可验证本人");

// ── 4. 邮箱与验证 ───────────────────────────────────────────────────────────────
const emails = finalizeCompanyContacts([
  person({ name: "Gina Generic", title: "Purchasing Manager", emails: ["purchasing@detroit-like.example"], evidenceQuote: "Gina Generic Purchasing Manager purchasing@detroit-like.example" }),
  person({ name: "Ned NoQuote", title: "Purchasing Manager", emails: ["ned@detroit-like.example"] }),
  person({ name: "Fay Fallback", title: "Purchasing Manager", emails: ["fay@detroit-like.example"], evidenceQuote: "Fay Fallback Purchasing Manager fay@detroit-like.example", evidenceUrlFallback: true })
], { companyWebsite: site });
const em = (name: string) => emails.find((item) => item.name === name)!;
check(em("Gina Generic").stage === "discovered", "部门信箱不是个人邮箱，不能验证个人");
check(em("Ned NoQuote").stage === "discovered" && em("Ned NoQuote").verificationStatus === "syntax_valid",
  "邮箱格式正确不等于已验证：没有逐字证据只能是发现");
check(em("Fay Fallback").stage === "discovered", "来源只是公司级回退页时不能验证个人");

// ── 5. 职能与评分口径 ─────────────────────────────────────────────────────────────
const roles = finalizeCompanyContacts([
  person({ name: "Ceo One", title: "CEO" }),
  person({ name: "Vp Sales", title: "Vice President of Sales" }),
  person({ name: "Ware House", title: "Warehouse Manager" }),
  person({ name: "Rec Eiving", title: "Receiving Coordinator" }),
  person({ name: "Pur Chaser", title: "Purchasing Manager" })
], { companyWebsite: site });
const ro = (name: string) => roles.find((item) => item.name === name)!;
const authority = (name: string) => ro(name).scoreDimensions?.find((dim) => dim.key === "purchasingAuthority")?.score;
check(authority("Ceo One") === 0, "CEO 不自动等于采购决策人（采购决策权 0）");
check(!ro("Vp Sales").roles?.includes("purchasing") && !ro("Vp Sales").buyingRoles?.includes("decision_maker"),
  "销售副总不因 VP 被记为采购人员或买方决策人");
check(!ro("Ware House").buyingRoles?.includes("purchaser") && !ro("Rec Eiving").buyingRoles?.includes("purchaser"),
  "仓库经理、收货协调员不自动认定为采购人员");
check(ro("Pur Chaser").buyingRoles?.includes("purchaser"), "采购经理是采购执行人");

// ── 6. 去重与合并规则 ─────────────────────────────────────────────────────────────
const dupes = mergeCompanyContacts([
  person({ name: "John Smith", title: "Sales Manager", emails: ["john@detroit-like.example"] })
], [
  person({ name: "John Smith", title: "Plant Manager" }),
  person({ name: "JOHN smith", title: "Sales Manager", emails: ["John@Detroit-Like.example"], phones: ["515 802 0879"], observedAt: "2026-11-28T01:00:00.000Z", source: "lfind" })
], { companyWebsite: site }).contacts;
const johns = dupes.filter((item) => item.name.toLowerCase() === "john smith");
check(johns.length === 2, "同名但职位不同不强行合并；邮箱大小写不同仍识别为同一人");
check(johns.every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")), "同名不同职位的记录标记待核查");
const salesJohn = johns.find((item) => item.title === "Sales Manager")!;
check(salesJohn.phones.includes("5158020879") && salesJohn.emails.length === 1
  && salesJohn.mergeLog?.some((log) => log.source === "lfind" && log.change.includes("新增电话")),
  "合并只追加：新电话补入、邮箱不重复、变更写入记录");

const keep = mergeCompanyContacts([
  person({ name: "Ann Keep", title: "Purchasing Manager", emails: ["ann@detroit-like.example"], phones: ["+15158020000"] })
], [
  person({ name: "Ann Keep", title: "Purchasing Manager" })
], { companyWebsite: site }).contacts;
check(keep[0]?.emails[0] === "ann@detroit-like.example" && keep[0]?.phones[0] === "+15158020000",
  "新结果缺联系方式时，原有联系方式不丢失");

const titleConflict = mergeCompanyContacts([
  person({ name: "Ray Title", title: "Purchasing Manager", emails: ["ray@detroit-like.example"], evidenceQuote: "Ray Title Purchasing Manager ray@detroit-like.example" })
], [
  person({ name: "Ray Title", title: "Buyer", emails: ["ray@detroit-like.example"] })
], { companyWebsite: site }).contacts;
check(titleConflict.length === 1 && titleConflict[0]!.title === "Purchasing Manager" && titleConflict[0]!.alternateTitles?.includes("Buyer"),
  "职位冲突：有证据的旧职位不被无证据的新职位覆盖，新职位另存");

const emailConflict = mergeCompanyContacts([
  person({ name: "Kim Lee", title: "Engineer", emails: ["kim.lee@detroit-like.example"] })
], [
  person({ name: "Kim Lee", title: "Engineer", emails: ["klee@other.example"] })
], { companyWebsite: site }).contacts;
check(emailConflict.length === 2 && emailConflict.every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "同名但个人邮箱冲突：不合并，标记待核查");

// ── 6b. 2026-11-28 实测回归：同一人的不同写法 ───────────────────────────────────
const variants = mergeCompanyContacts([
  person({ name: "George Pehanick", title: "CEO", source: "cli_acquisition" }),
  person({ name: "Ed Biederman", title: "Director, Commercial Sales", source: "cli_acquisition" }),
  person({ name: "John Hulsey", title: "Fairfield Manager", source: "cli_acquisition" }),
  person({ name: "Gary Lambert, Jr.", title: "Vice President of Purchasing", emails: ["gary.lambert@detroit-like.example"], source: "cli_acquisition" }),
  person({ name: "Michael Carpenter", title: "Director of Purchasing", source: "cli_acquisition" }),
  person({ name: "John D. McCarthy Jr.", title: "President", source: "cli_acquisition" }),
  person({ name: "Jerry Bauer", title: "Chairman & CEO", source: "cli_acquisition" })
], [
  person({ name: "George Pehanick", title: "Chief Executive Officer / Director", source: "lfind" }),
  person({ name: "Ed Biederman", title: "Commercial Sales Director", source: "lfind" }),
  person({ name: "John Hulsey", title: "Fairfield Service Center Manager", source: "lfind" }),
  person({ name: "Gary Lambert Jr.", title: "Vice President of Purchasing", source: "lfind" }),
  person({ name: "Michael A. Carpenter", title: "Director Of Purchasing", source: "lfind" }),
  person({ name: "John D. McCarthy III", title: "Southern Region President", source: "lfind" }),
  person({ name: "Jerry M. Bauer", title: "Chairman & Chief Executive Officer", source: "lfind" })
], { companyWebsite: site }).contacts;
const count = (pattern: RegExp) => variants.filter((item) => pattern.test(item.name)).length;
check(count(/Pehanick/) === 1 && count(/Biederman/) === 1 && count(/Hulsey/) === 1,
  "CEO ≈ Chief Executive Officer、职位词序不同、职位简写/全称，都识别为同一人");
check(count(/Lambert/) === 1 && count(/Carpenter/) === 1 && count(/Bauer/) === 1,
  "姓名标点、中间名缩写不同仍是同一人");
check(count(/McCarthy/) === 2, "Jr. 与 III 是父子，不能合并");
check(variants.every((item) => !item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "合并后不再挂「疑似重复」标记（派生标记每次重算）");
check(variants.find((item) => /Pehanick/.test(item.name))?.alternateTitles?.includes("Chief Executive Officer / Director"),
  "同一人的另一种职位写法另存，不覆盖");
const keepsEvidence = mergeCompanyContacts([
  person({ name: "John Hulsey", title: "Fairfield Manager", evidenceQuote: "Fairfield Manager: John Hulsey", source: "cli_acquisition" })
], [
  person({ name: "John Hulsey", title: "Fairfield Service Center Manager", phones: ["(707) 402-7735"], evidenceQuote: "Phone Number: (707) 402-7735 ... Fairfield Manager: John Hulsey", source: "lfind" })
], { companyWebsite: site }).contacts;
check(keepsEvidence.length === 1 && keepsEvidence[0]!.stage !== "discovered"
  && keepsEvidence[0]!.evidenceQuote?.includes("402-7735"),
  "合并时保留每个来源的逐字证据，带联系方式的证据不丢失，验证阶段不被错误降级");
const reconsolidated = mergeCompanyContacts(variants, [], { companyWebsite: site }).contacts;
check(JSON.stringify(reconsolidated) === JSON.stringify(variants), "重新整理已合并数据保持幂等");

// ── 6c. 2026-11-28 第二轮回归 ─────────────────────────────────────────────────────
// 问题 1：同一人职位描述变化（同一职能内的升职/改写）不应被判为疑似重复
const promoted = mergeCompanyContacts([
  person({ name: "Andrew Rick", title: "Director of Key Accounts and OE Sales", source: "cli_acquisition" }),
  person({ name: "Todd Weber", title: "Chief Sales Officer", source: "cli_acquisition" })
], [
  person({ name: "Andrew Rick", title: "Senior Vice President of Strategic Accounts", source: "lfind" }),
  person({ name: "Todd Weber", title: "EVP Sales and Operations", source: "lfind" })
], { companyWebsite: site }).contacts;
check(promoted.length === 2 && promoted.every((item) => !item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED"))
  && promoted.every((item) => (item.alternateTitles || []).length === 1),
  "同一职能内职位描述变化 → 同一人，另一职位另存，不挂疑似重复");
const differentFunction = mergeCompanyContacts([
  person({ name: "Sam Lee", title: "Sales Manager" })
], [
  person({ name: "Sam Lee", title: "Plant Manager" })
], { companyWebsite: site }).contacts;
check(differentFunction.length === 2 && differentFunction.every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "职能完全不同的同名记录仍不合并，标记待核查（不凭姓名强行合并）");

// 问题 2：姓名变体
const names = mergeCompanyContacts([
  person({ name: "Joseph M. Pehanick", title: "President" }),
  person({ name: "Gary Lambert", title: "Director of Purchasing, Inventory and Information Technology" }),
  person({ name: "Tracy Champ", title: "Regional Manufacturing Manager" })
], [
  person({ name: "Joseph J. Pehanick", title: "Director" }),
  person({ name: "Joseph Michael Pehanick", title: "President" }),
  person({ name: "Gary Lambert Jr.", title: "Vice President of Purchasing" }),
  person({ name: "Gary Lambert Sr.", title: "Director of Purchasing, Inventory and Information Technology" }),
  person({ name: "Tracy W. Champ", title: "Manufacturing Manager" })
], { companyWebsite: site }).contacts;
const nm = (pattern: RegExp) => names.filter((item) => pattern.test(item.name));
check(nm(/Pehanick/).length === 2 && nm(/Pehanick/).every((item) => !item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "中间名首字母不同（J. ≠ M.）是不同的人；中间名全称与缩写（Michael ≈ M.）是同一人");
check(nm(/Lambert/).length === 2,
  "缺后缀的 Gary Lambert 只与职位相容的 Gary Lambert Sr. 合并；与职位不相容的 Jr. 不合并（防止父子并成一人）");
check(nm(/Lambert Jr/).every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED"))
  || nm(/Lambert/).some((item) => /Jr/.test(item.name)),
  "后缀不确定的记录保留并可核查");
check(nm(/Champ/).length === 1, "Tracy W. Champ 与 Tracy Champ（职位相容）是同一人");
const family = mergeCompanyContacts([
  person({ name: "Joseph Pehanick", title: "President" })
], [
  person({ name: "Joseph J. Pehanick", title: "Chief Executive Officer" }),
  person({ name: "Mark Aubin", title: "Commercial Sales Director" }),
  person({ name: "Mark St. Aubin", title: "Commercial Sales Director" })
], { companyWebsite: site }).contacts;
check(family.filter((item) => /Pehanick/.test(item.name)).length === 2
  && family.filter((item) => /Pehanick/.test(item.name)).every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "一方缺中间名、职位冲突（President vs CEO）：不凭同职能合并，保留两条待核查（家族企业多人同名）");
check(family.filter((item) => /Aubin/.test(item.name)).length === 1, "职位一致的姓名写法差异（Mark Aubin / Mark St. Aubin）合并为同一人");

// 问题 3：公共信箱不得认定为个人邮箱
const mailboxes = mergeCompanyContacts([
  { kind: "company", name: "Mailbox Co", title: "Public company contact", emails: ["info@detroit-like.example"], phones: ["707-437-4700"], whatsapp: [], source: "website_probe", evidenceUrl: site }
], [
  person({ name: "Joseph Pehanick", title: "President", emails: ["info@detroit-like.example", "jpehanick@detroit-like.example"], phones: ["707-437-4700"], evidenceQuote: "Joseph Pehanick President 707-437-4700", source: "lfind" }),
  person({ name: "Rae Lopez", title: "Sales Representative", emails: ["sales@detroit-like.example", "support@detroit-like.example", "contact@detroit-like.example"], source: "lfind" })
], { companyWebsite: site, companyName: "Mailbox Co" }).contacts;
const joseph = mailboxes.find((item) => item.name === "Joseph Pehanick")!;
const rae = mailboxes.find((item) => item.name === "Rae Lopez")!;
const company = mailboxes.filter((item) => item.kind === "company");
check(joseph.emails.join(",") === "jpehanick@detroit-like.example" && rae.emails.length === 0,
  "info@ / sales@ / support@ / contact@ 从个人记录移出");
check(company.length === 1 && ["info@detroit-like.example", "sales@detroit-like.example", "support@detroit-like.example", "contact@detroit-like.example"]
  .every((email) => company[0]!.emails.includes(email)),
  "公共信箱并入公司公开渠道，不丢失");
check(joseph.reasonCodes?.includes("GENERIC_MAILBOX_DETACHED") === true, "移出公共信箱留痕");
check(joseph.stage === "discovered" && joseph.engineReasons?.includes("PHONE_SHARED_SWITCHBOARD"),
  "公司公开渠道上的号码是总机，不能验证个人");
const mailboxesAgain = mergeCompanyContacts(mailboxes, [], { companyWebsite: site, companyName: "Mailbox Co" }).contacts;
check(JSON.stringify(mailboxesAgain) === JSON.stringify(mailboxes), "公共信箱剥离幂等");

// ── 6d. 收敛与幂等（2026-11-28 Lfind 重复同步实测）──────────────────────────────────
const transitiveExisting: ExtractedWebsiteContact[] = [
  { kind: "company", name: "East Bay Tire", title: "Public company contact", emails: [], phones: ["800-831-8473", "707-437-4800", "707-437-4700"], whatsapp: [], source: "website_probe", evidenceUrl: site, observedAt: "2026-11-28T09:02:10.687Z" },
  person({ name: "Joseph Pehanick", title: "President", emails: ["info@detroit-like.example", "jpehanick@detroit-like.example"], source: "lfind" })
];
const transitiveIncoming: ExtractedWebsiteContact[] = [
  { kind: "company", name: "East Bay Tire Co.", title: "公司公开联系", emails: ["info@detroit-like.example"], phones: ["707-437-4700"], whatsapp: [], source: "lfind", evidenceUrl: site, observedAt: "2026-11-28T09:39:19.000Z" },
  person({ name: "Rick Briceno", title: "Corporate Logistics Manager", source: "cli_acquisition", observedAt: "2026-11-28T09:39:19.000Z" })
];
const pass1 = mergeCompanyContacts(transitiveExisting, transitiveIncoming, { companyWebsite: site, companyName: "East Bay Tire Co." }).contacts;
check(pass1.filter((item) => item.kind === "company").length === 1,
  "共用号码 + 共用信箱的传递关系一次合并到位（公司渠道只剩一条）");
const pass2 = mergeCompanyContacts(pass1, transitiveIncoming, { companyWebsite: site, companyName: "East Bay Tire Co." }).contacts;
const pass3 = mergeCompanyContacts(pass2, transitiveIncoming, { companyWebsite: site, companyName: "East Bay Tire Co." }).contacts;
check(JSON.stringify(pass2) === JSON.stringify(pass1) && JSON.stringify(pass3) === JSON.stringify(pass2),
  "同一份结果连续同步三次，第二、三次完全无变化（来源清单、观测时间、变更记录都不再变化）");
check(pass1.every((item) => (item.corroboratedSources || []).length >= 1), "每条记录都有来源清单（规范形式）");

// ── 6e. 经由无中间名记录的间接合并（2026-11-28 East Bay 实测）─────────────────────────
const indirect1 = mergeCompanyContacts([
  person({ name: "Joseph Pehanick", title: "President", source: "cli_acquisition" })
], [
  person({ name: "Joseph M. Pehanick", title: "President", emails: ["jpehanick@detroit-like.example"], source: "lfind" })
], { companyWebsite: site }).contacts;
check(indirect1.filter((item) => /Pehanick/.test(item.name)).length === 1
  && indirect1[0]!.nameVariants?.includes("Joseph M. Pehanick"),
  "Joseph M. 并入无中间名的 Joseph（职位一致），并记住吸收过的写法");
const indirect2 = mergeCompanyContacts(indirect1, [
  person({ name: "Joseph J. Pehanick", title: "Chief Executive Officer", emails: ["jpehanick@detroit-like.example"], source: "cli_acquisition" })
], { companyWebsite: site }).contacts;
const josephs = indirect2.filter((item) => /Pehanick/.test(item.name));
check(josephs.length === 2 && josephs.every((item) => item.engineReasons?.includes("DUPLICATE_REVIEW_NEEDED")),
  "Joseph J. 即使共用邮箱，也不能经由已吸收 Joseph M. 的记录间接合并；两条保留并待核查");
check(josephs.every((item) => item.emails.includes("jpehanick@detroit-like.example")),
  "共用邮箱在两条记录上都保留，不丢失");

// ── 7. 上限 ───────────────────────────────────────────────────────────────────
const many = Array.from({ length: 40 }, (_, index) =>
  person({ name: `Person ${String.fromCharCode(65 + (index % 26))}${index}`, title: index < 5 ? "Purchasing Manager" : "Sales Representative" }));
const perRun = mergeCompanyContacts([], many, { companyWebsite: site });
check(perRun.contacts.length === 25 && perRun.skippedPerRun === 15
  && perRun.contacts.filter((item) => item.title === "Purchasing Manager").length === 5,
  "单次上限 25：超出按相关性截断（采购优先保留），并报告未接收人数");
const newcomers = Array.from({ length: 15 }, (_, index) => person({ name: `Newcomer ${String.fromCharCode(65 + index)}`, title: "Sales Representative" }));
const history = mergeCompanyContacts(perRun.contacts, newcomers, { companyWebsite: site, historyLimit: 30 });
check(history.contacts.length === 30 && history.skippedHistory === 10
  && perRun.contacts.every((item) => history.contacts.some((kept) => kept.name === item.name)),
  "历史上限：超出后不再接收新的人，已有联系人一个都不删");

// ── 8. 待核查而非删除 ─────────────────────────────────────────────────────────────
const review = finalizeCompanyContacts([
  person({ name: "Limited Warranty", title: "you agree to relinquish all ownership and all rights to the tire or wheel." }),
  person({ name: "Old Phone", title: "Warehouse Manager", phones: ["2485458862368"], evidenceQuote: "Old Phone Warehouse Manager 2485458862368" })
], { companyWebsite: site });
check(review.length === 2, "可疑记录保留，不删除");
check(review[0]!.engineReasons?.includes("CONTACT_REVIEW_NEEDED") && review[0]!.stage === "discovered",
  "句子样的伪联系人标记身份待核查，不能验证");
check(review[1]!.phones[0] === "2485458862368" && review[1]!.engineReasons?.includes("PHONE_FORMAT_REVIEW_NEEDED")
  && review[1]!.stage === "discovered",
  "疑似拼接号码保留原值、标记待核查，且不参与验证");

// ── 9. 公司渠道 ───────────────────────────────────────────────────────────────────
const channels = mergeCompanyContacts([], [
  { kind: "company", name: "Detroit Like", title: "Public company contact", emails: ["info@detroit-like.example"], phones: ["248-545-8862"], whatsapp: [], source: "website_probe", evidenceUrl: site },
  person({ name: "Sales Desk", title: "公开来源联系人", emails: ["info@detroit-like.example"] })
], { companyWebsite: site }).contacts;
check(channels.length === 1 && channels[0]!.kind === "company", "信箱标签「Sales Desk」改记为公司渠道并与同渠道公司记录合并");

// ── 10. 第一阶段补齐：公开社交链接、WhatsApp 与逐条 channelType ─────────────────
const socialQuote = "Ava Chen Purchasing Manager ava@socialco.example LinkedIn https://www.linkedin.com/in/ava-chen WhatsApp wa.me/14155550123 X https://x.com/avachen";
const socialRecord = normalizeAcquisitionCompanies({ companies: [{
  company: "Social Co", website: site, sourceUrl: site, contacts: [{
    name: "Ava Chen", title: "Purchasing Manager", email: "ava@socialco.example",
    whatsapp: ["wa.me/14155550123"], linkedin: ["https://www.linkedin.com/in/ava-chen"],
    socialProfiles: ["https://x.com/avachen"], sourceUrl: teamPage, evidence: socialQuote
  }]
}] })[0]!;
const socialContact = acquisitionExtractedContacts(socialRecord, "2026-11-29T00:00:00.000Z")[0]!;
check(socialContact.linkedin?.[0] === "https://www.linkedin.com/in/ava-chen"
  && socialContact.whatsapp?.[0] === "14155550123"
  && socialContact.socialProfiles?.[0] === "https://x.com/avachen",
"公开页面上实际看到的 LinkedIn / WhatsApp / 其它社交链接都随 extracted_contacts_json 保存");
const channelTypes = (socialContact.channels || []).map((item) => item.channelType).sort().join(",");
check(channelTypes === "email,linkedin,social,whatsapp",
  "每条联系方式都带显式 channelType：email / phone / whatsapp / linkedin / social");
check((socialContact.channels || []).filter((item) => item.verificationStatus === "source_confirmed").length >= 3,
  "逐字证据里出现的联系方式标记为 source_confirmed，不是凭空升级");

const fabricatedRecord = normalizeAcquisitionCompanies({ companies: [{
  company: "Fake Co", website: site, contacts: [{
    name: "No Evidence", title: "Buyer",
    linkedin: ["https://www.linkedin.com/in/guessed-person"],
    socialProfiles: ["https://facebook.com/guessed-handle"],
    whatsapp: ["+14155559999"],
    evidence: "No Evidence Buyer"
  }]
}] })[0]!;
const fabricated = acquisitionExtractedContacts(fabricatedRecord, "2026-11-29T00:00:00.000Z")[0]!;
check(!fabricated.linkedin?.length && !fabricated.socialProfiles?.length && !fabricated.whatsapp?.length,
  "没有逐字证据的 LinkedIn / 社交主页 / WhatsApp 一律丢弃，不按姓名或域名猜造");
const invalidHost = normalizeAcquisitionCompanies({ companies: [{
  company: "Bad Host Co", website: site, contacts: [{
    name: "Bad Host", title: "Buyer", linkedin: ["https://not-linkedin.example/in/bad-host"],
    evidence: "Bad Host Buyer https://not-linkedin.example/in/bad-host"
  }]
}] })[0]!;
check(!acquisitionExtractedContacts(invalidHost, "2026-11-29T00:00:00.000Z")[0]?.linkedin?.length,
  "冒充领英链接的非白名单域名不进联系人");

const websiteSocial = validateAiWebsiteContacts({ contacts: [{
  pageIndex: 1, name: "Ava Chen", title: "Purchasing Manager",
  emails: ["ava@socialco.example"], linkedin: ["https://www.linkedin.com/in/ava-chen"],
  socialProfiles: ["https://x.com/avachen"], evidenceQuote: socialQuote
}] }, [{
  sourceUrl: teamPage,
  text: `Team\n${socialQuote}\nhttps://www.linkedin.com/in/ava-chen\nhttps://x.com/avachen`
}]);
const websiteSocialRejected = validateAiWebsiteContacts({ contacts: [{
  pageIndex: 1, name: "Ava Chen", title: "Purchasing Manager",
  linkedin: ["https://www.linkedin.com/in/not-on-page"],
  evidenceQuote: socialQuote
}] }, [{ sourceUrl: teamPage, text: socialQuote }]);
check(websiteSocial[0]?.linkedin?.[0] === "https://www.linkedin.com/in/ava-chen"
  && websiteSocial[0]?.socialProfiles?.[0] === "https://x.com/avachen",
  "官网 AI 抽取：页面上逐字出现的社交链接保留");
check(websiteSocialRejected.length === 1 && !websiteSocialRejected[0]?.linkedin?.length
  && websiteSocialRejected[0]?.reasonCodes?.includes("AI_CHANNELS_REJECTED_NOT_ON_PAGE"),
  "官网 AI 抽取：不在页面上的社交链接被丢弃并留痕");

const mergedSocial = mergeCompanyContacts([], [person({
  name: "Ava Chen", title: "Purchasing Manager", emails: ["ava@socialco.example"],
  linkedin: ["https://www.linkedin.com/in/ava-chen"], whatsapp: ["+14155550123"],
  evidenceQuote: socialQuote
})], { companyWebsite: site }).contacts;
const mergedAgain = mergeCompanyContacts(mergedSocial, [person({
  name: "Ava Chen", title: "Purchasing Manager", emails: ["ava@socialco.example"],
  linkedin: ["https://www.linkedin.com/in/ava-chen"], whatsapp: ["+14155550123"],
  evidenceQuote: socialQuote
})], { companyWebsite: site }).contacts;
check(mergedSocial.length === 1 && mergedAgain.length === 1
  && mergedAgain[0]!.linkedin?.length === 1 && mergedAgain[0]!.whatsapp?.length === 1
  && mergedAgain[0]!.channels?.filter((item) => item.channelType === "linkedin").length === 1,
  "社交链接与逐条联系方式合并幂等，重复导入不会翻倍");
check(mergedAgain[0]!.channels?.some((item) => item.channelType === "whatsapp" && item.value === "+14155550123"),
  "合并后 WhatsApp 逐条类型不丢失");

const detached = mergeCompanyContacts([], [person({
  name: "Ava Chen", title: "Purchasing Manager", emails: ["info@socialco.example"],
  linkedin: ["https://www.linkedin.com/in/ava-chen"], evidenceQuote: socialQuote
})], { companyName: "Social Co", companyWebsite: site }).contacts;
check(detached.some((item) => item.kind === "company" && item.channels?.some((channel) =>
  channel.channelType === "email" && channel.value === "info@socialco.example")),
  "公共信箱移到公司渠道时逐条 channelType 同步移动");
check(detached.some((item) => item.kind === "person" && item.linkedin?.length === 1),
  "拆公共信箱不会丢掉此人的公开 LinkedIn 链接");

// ---- 第一阶段 D2：来源验证与身份归属分离（不把 source_confirmed 当 identity_confirmed）----
const identityEvidence = "Purchasing Mikael Edh Purchasing Manager +46 76-050 67 64 mikael.edh@wtbcontrol.se";
const identityFinal = finalizeCompanyContacts([{
  kind: "person", name: "Mikael Edh", title: "Purchasing Manager", department: "Purchasing",
  emails: ["mikael.edh@wtbcontrol.se"], phones: ["+46 76-050 67 64"], whatsapp: [],
  source: "website_probe", sourceLabel: "真实公开页", evidenceUrl: "https://scanwill.com/contact/",
  evidenceQuote: identityEvidence
}], { companyWebsite: "https://scanwill.com" });
const identityChannels = identityFinal[0]!.channels || [];
check(identityChannels.length === 2
  && identityChannels.every((channel) => channel.verificationStatus === "source_confirmed")
  && identityChannels.every((channel) => channel.identityAttribution === "identity_confirmed"),
"同一段逐字证据同时出现姓名与邮箱/电话时，来源验证与身份归属都确认");
const noNameFinal = finalizeCompanyContacts([{
  kind: "person", name: "Mikael Edh", title: "Purchasing Manager",
  emails: ["mikael.edh@wtbcontrol.se"], phones: [], whatsapp: [],
  source: "website_probe", sourceLabel: "公开页", evidenceUrl: "https://scanwill.com/contact/",
  evidenceQuote: "Purchasing Manager mikael.edh@wtbcontrol.se"
}], { companyWebsite: "https://scanwill.com" });
check((noNameFinal[0]!.channels || []).every((channel) =>
  channel.verificationStatus === "source_confirmed" && channel.identityAttribution === "identity_unconfirmed"),
"证据里没有姓名时，来源确认但身份未确认");
const companySocial = finalizeCompanyContacts([{
  kind: "company", name: "ScanWill", title: "公司公开联系", emails: [], phones: [], whatsapp: [],
  linkedin: ["https://www.linkedin.com/company/scanwill-fluid-power-aps/"],
  source: "website_probe", sourceLabel: "公开页", evidenceUrl: "https://scanwill.com/contact/",
  evidenceQuote: "https://www.linkedin.com/company/scanwill-fluid-power-aps/"
}], { companyWebsite: "https://scanwill.com" });
check(companySocial[0]!.channels?.some((channel) => channel.channelType === "linkedin"
  && channel.identityAttribution === "company_channel"),
"公司主页社交链接标记 company_channel，不归属到个人");
const companySocialOnPerson = finalizeCompanyContacts([{
  kind: "person", name: "Mikael Edh", title: "Purchasing Manager",
  emails: [], phones: [], whatsapp: [],
  linkedin: ["https://www.linkedin.com/company/scanwill-fluid-power-aps/"],
  source: "website_probe", sourceLabel: "公开页", evidenceUrl: "https://scanwill.com/contact/",
  evidenceQuote: "Mikael Edh Purchasing Manager https://www.linkedin.com/company/scanwill-fluid-power-aps/"
}], { companyWebsite: "https://scanwill.com" })[0]!.channels || [];
check(companySocialOnPerson.some((channel) => channel.channelType === "linkedin"
  && channel.identityAttribution === "company_channel"),
"公司主页链接即使出现在个人证据里，也不归属于该员工");
const legacyChannels = mergeCompanyContacts([], [person({
  name: "Ava Chen", title: "Purchasing Manager", emails: ["ava@socialco.example"],
  channels: [{ channelType: "email", value: "ava@socialco.example", sourceUrl: site, evidenceQuote: "", verificationStatus: "syntax_valid" }],
  evidenceQuote: "Purchasing Manager ava@socialco.example"
})], { companyWebsite: site }).contacts;
check(legacyChannels[0]!.channels?.every((channel) =>
  channel.verificationStatus === "source_confirmed" && channel.identityAttribution === "identity_unconfirmed"),
"旧 JSON 缺少身份归属字段时安全重建；证据无姓名则保持 identity_unconfirmed，不自动升级");

console.log(JSON.stringify({ ok: true, checked }, null, 2));
