import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSameProviderOpportunity, normalizeCrmCompanyName } from "./server.js";
import { persistProviderOpportunities } from "./server-core.js";
import { getStore, setStore } from "./store.js";
import type { WebsiteOpportunity } from "./types.js";

let passed = 0;
function check(ok: boolean, label: string) {
  if (ok) {
    passed += 1;
    console.log(`  ok  ${label}`);
  } else {
    console.error(`FAIL  ${label}`);
    process.exitCode = 1;
  }
}

function candidate(overrides: Partial<WebsiteOpportunity> = {}): WebsiteOpportunity {
  return {
    id: "cand_1",
    company: "",
    business: "paint manufacturing",
    country: "Thailand",
    website: "",
    contact: "",
    contactInfo: "",
    description: "",
    ownerId: "u_admin",
    teamId: "europe",
    status: "new",
    createdAt: new Date().toISOString(),
    ...overrides
  } as WebsiteOpportunity;
}

// ── normalizeCrmCompanyName：归一化与法律后缀剥离 ──
check(normalizeCrmCompanyName("Kansai Paint (Thailand) Co., Ltd.") === "kansai paint thailand",
  "后缀剥离：Co., Ltd. 与括号/大小写归一");
check(normalizeCrmCompanyName("KANSAI PAINT THAILAND") === "kansai paint thailand",
  "大小写归一一致");
check(normalizeCrmCompanyName("Công ty TNHH Sơn TOA Việt Nam") === "công ty sơn toa việt nam",
  "越南语 TNHH 后缀剥离");
check(normalizeCrmCompanyName("KTH Paint Industries Sdn. Bhd.") === "kth paint industries",
  "马来语 SDN BHD 后缀剥离");
check(normalizeCrmCompanyName("  3M  ") === "3m", "短名保留不误删");

// ── 第一/第二优先级键（原有行为不回归）──
const evidenceA = candidate({ id: "a", sourceEvidence: [{ providerId: "web", providerRecordId: "rec_1" } as never] });
const evidenceB = candidate({ id: "b", sourceEvidence: [{ providerId: "web", providerRecordId: "rec_1" } as never] });
check(isSameProviderOpportunity(evidenceA, evidenceB), "证据记录键相同 → 同一候选");
check(!isSameProviderOpportunity(
  candidate({ id: "a", website: "https://jotun.co.th" }),
  candidate({ id: "b", website: "https://jotun.co.jp", country: "Japan" })
), "同域名不同国家 → 不同候选（集团子公司保留）");
check(isSameProviderOpportunity(
  candidate({ id: "a", website: "https://jotun.co.th", country: "Thailand" }),
  candidate({ id: "b", website: "https://www.jotun.co.th/x", country: "Thailand" })
), "域名+国家相同 → 同一候选");

// ── 第三优先级键（本轮新增）：归一化公司名 + 国家 ──
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "Kansai Paint (Thailand) Co., Ltd.", website: "https://kansaipaint.co.th" }),
  candidate({ id: "b", company: "KANSAI PAINT THAILAND", website: "https://kansai.co.th", source: "cli_acquisition" })
), "同名同国家但官网域名不同 → 不同候选（与 CLI 获客归并口径一致）");
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "TOA Paint (Thailand)", website: "https://toapaint.co.th" }),
  candidate({ id: "b", company: "TOA Paint (Vietnam) Company Limited", website: "https://toavietnam.vn", country: "Vietnam" })
), "同名不同国家 → 不同候选");
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "Nippon Paint Industrial Coatings", website: "https://nippon.co.th" }),
  candidate({ id: "b", company: "Nippon Paint Industrial Coatings", website: "https://nippon.co.jp", country: "" })
), "同名但一方国家缺失 → 不同候选（保守不并）");
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "3M", website: "https://3ma.co.th" }),
  candidate({ id: "b", company: "3M", website: "https://3mb.co.th" })
), "名字键过短(<4，如 3M)不触发名键合并 → 不同候选（保守）");
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "Alpha Chemical", website: "https://alpha-a.co.th" }),
  candidate({ id: "b", company: "Beta Chemical", website: "https://beta-b.co.th" })
), "不同名不同域 → 不同候选");

// ── 免费源契约保护：带独立来源记录键的同名记录必须保留 ──
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "Muster Company GmbH", sourceEvidence: [{ providerId: "gleif", providerRecordId: "rec_g" } as never] }),
  candidate({ id: "b", company: "Muster Company GmbH", sourceEvidence: [{ providerId: "wikidata", providerRecordId: "rec_w" } as never] })
), "双方都有独立来源记录键 → 同名也不合并（免费源契约）");
check(!isSameProviderOpportunity(
  candidate({ id: "a", company: "Muster Company GmbH", sourceEvidence: [{ providerId: "gleif", providerRecordId: "rec_g" } as never] }),
  candidate({ id: "b", company: "Muster Company GmbH", website: "https://muster.co.th" })
), "一方有来源记录键 → 不走名字键（保守）");

// ── 阶段2：重复获客合并联系人，不覆盖已有（含评分详情）──
{
  const original = getStore();
  const memory = {
    ...original,
    mode: "memory",
    websiteOpportunities: [],
    async persist() {},
    async readBarrier() {}
  } as typeof original;
  setStore(memory);
  const extracted = (name: string, email: string): WebsiteOpportunity["extractedContacts"] => [{
    kind: "person", name, title: `${name} Manager`, emails: [email],
    phones: [], whatsapp: [], source: "cli_acquisition", verificationStatus: "source_confirmed",
    reasonCodes: ["CONTACT_QUALIFIED"], evidenceUrl: "https://merge.example/team",
    scoreDimensions: [{ key: "purchasingAuthority", score: 100, verified: true, inferred: false, evidence: "duty", code: "PURCHASING_DUTY_EVIDENCE", reason: "ok" }]
  }] as never;
  const existing = candidate({
    id: "c_existing", company: "Merge Co", website: "https://merge.example", country: "Germany",
    status: "preview", contact: "A · Purchasing Manager", contactInfo: "a@merge.example",
    extractedContacts: extracted("A", "a@merge.example")
  });
  memory.websiteOpportunities.push(existing);
  const incoming = candidate({
    id: "c_incoming", company: "Merge Co", website: "https://merge.example", country: "Germany",
    status: "preview", contact: "B · Technical Manager", contactInfo: "b@merge.example",
    extractedContacts: extracted("B", "b@merge.example")
  });
  persistProviderOpportunities([incoming], { rawCount: 1, deduplicatedCount: 0 });
  check(existing.extractedContacts?.length === 2,
    "同公司重复获客：新联系人合并进来，已有联系人不被覆盖");
  check(existing.extractedContacts?.[0]?.name === "A"
    && existing.extractedContacts?.[0]?.scoreDimensions?.[0]?.score === 100
    && existing.contact === "A · Purchasing Manager" && existing.contactInfo === "a@merge.example",
    "已有联系人姓名/评分详情与主联系方式保持不变");

  // 人工态候选同样合并，不因状态保护而丢失新联系人
  existing.statusChangedAt = new Date("2026-11-22T00:00:00.000Z").toISOString();
  const later = candidate({
    id: "c_later", company: "Merge Co", website: "https://merge.example", country: "Germany",
    status: "preview", extractedContacts: extracted("C", "c@merge.example")
  });
  persistProviderOpportunities([later], { rawCount: 1, deduplicatedCount: 0 });
  check(existing.extractedContacts?.length === 3
    && existing.extractedContacts?.some((item) => item.name === "C"),
    "人工维护过的候选重复获客时也会合并新联系人");

  // 2026-11-28 回归：后来的入口（Lfind）不得覆盖首个获客来源；全部来源证据保留
  const evidence = (providerId: string) => ({
    providerId, providerRecordId: `${providerId}-1`, officialWebsite: "https://source.example",
    sourceUrl: "https://source.example/team", recordType: "company", fetchedAt: "2026-11-28T00:00:00.000Z",
    payloadHash: `${providerId}-hash`, evidenceSummary: "test", matchedFields: ["company"],
    adapterVersion: "1", catalogPolicyVersion: "1", sourceLevel: "public_web", retentionPolicyRef: "default"
  });
  const cliFirst = candidate({
    id: "c_cli_first", company: "Source Co", website: "https://source.example", country: "Germany",
    status: "preview", source: "cli_acquisition", sourceLabel: "本机 CLI 获客",
    sourceEvidence: [evidence("cli_acquisition")] as never,
    extractedContacts: extracted("D", "d@source.example")
  });
  memory.websiteOpportunities.push(cliFirst);
  persistProviderOpportunities([candidate({
    id: "c_lfind_later", company: "Source Co", website: "https://source.example", country: "Germany",
    status: "preview", source: "lfind", sourceLabel: "Lfind",
    sourceEvidence: [evidence("lfind")] as never,
    extractedContacts: extracted("E", "e@source.example")
  })], { rawCount: 1, deduplicatedCount: 0 });
  check(cliFirst.source === "cli_acquisition" && cliFirst.sourceLabel === "本机 CLI 获客",
    "Lfind 合并进已有候选时不覆盖首个获客来源标签");
  check((cliFirst.sourceEvidence || []).map((item) => item.providerId).sort().join(",") === "cli_acquisition,lfind",
    "两个获客来源的证据都保留");
  // 2026-11-28 回归：后来的入口不得覆盖已有公司名、业务、描述、官网写法
  cliFirst.business = "Wholesale tire distributor";
  cliFirst.description = "CLI 获客的原始描述";
  persistProviderOpportunities([candidate({
    id: "c_provider_later", company: "Source Co Wholesale Distributor & Fleet Solutions", website: "https://source.example/",
    country: "united states", business: "Page title text", description: "Page meta description",
    status: "preview", source: "anysearch", sourceLabel: "AnySearch",
    sourceEvidence: [evidence("anysearch")] as never
  })], { rawCount: 1, deduplicatedCount: 0 });
  check(cliFirst.company === "Source Co" && cliFirst.business === "Wholesale tire distributor"
    && cliFirst.description === "CLI 获客的原始描述" && cliFirst.website === "https://source.example"
    && cliFirst.country === "Germany",
    "数据源搜索命中已有候选时不覆盖公司名、业务、描述、官网、国家");
  check(cliFirst.extractedContacts?.some((item) => item.name === "D") === true
    && cliFirst.extractedContacts?.some((item) => item.name === "E") === true,
    "两个入口的联系人都保留");
  setStore(original);
}

// ── 阶段2：线索转换回填候选 leadId（前端据此反查来源候选）──
{
  const core = readFileSync(new URL("./server-core.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("./routes/prospecting.ts", import.meta.url), "utf8");
  check(core.includes("item.leadId = result.lead.id")
    && route.includes("candidate.leadId = result.lead.id"),
    "API 与 Agent 两条转线索路径都回填候选 leadId");
}

console.log(`prospect-dedupe-test: ${passed} assertions passed${process.exitCode ? " (WITH FAILURES)" : ""}`);
