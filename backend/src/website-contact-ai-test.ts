import assert from "node:assert/strict";
import { validateAiWebsiteContacts } from "./website-contact-ai.js";

const pages = [{
  sourceUrl: "https://example-foreign.test/contact",
  text: [
    "Contact our export team",
    "Alex Morgan",
    "Export Sales Director",
    "alex.morgan@example-foreign.test",
    "Phone: +1 (415) 555-0198",
    "WhatsApp: +1 415 555 0198"
  ].join("\n")
}];

const accepted = validateAiWebsiteContacts({
  contacts: [{
    pageIndex: 1,
    name: "Alex Morgan",
    title: "Export Sales Director",
    emails: ["alex.morgan@example-foreign.test"],
    phones: ["+1 (415) 555-0198"],
    whatsapp: ["+1 415 555 0198"],
    evidenceQuote: "Alex Morgan"
  }]
}, pages);
assert.equal(accepted.length, 1);
assert.deepEqual(accepted[0]?.emails, ["alex.morgan@example-foreign.test"]);
assert.deepEqual(accepted[0]?.phones, ["+14155550198"]);
assert.equal(accepted[0]?.verificationStatus, "source_confirmed");
assert.deepEqual(accepted[0]?.reasonCodes, [
  "AI_STRUCTURED_PUBLIC_PAGE",
  "EXACT_SOURCE_TEXT_MATCH"
]);

const fabricated = validateAiWebsiteContacts({
  contacts: [{
    pageIndex: 1,
    name: "Alex Morgan",
    title: "Export Sales Director",
    emails: ["invented@example-foreign.test"],
    phones: ["+1 212 555 0111"],
    whatsapp: [],
    evidenceQuote: "Alex Morgan"
  }]
}, pages);
// 全岗位多联系人（2026-11-28）：姓名与职位逐字在页面上 → 人保留（阶段为发现）；
// 编造的邮箱/电话一律被原文校验拒绝，并留下拒绝原因码。
assert.equal(fabricated.length, 1, "页面上真实存在的姓名 + 职位应保留");
assert.deepEqual(fabricated[0]?.emails, [], "AI 编造的邮箱必须被原文校验拒绝");
assert.deepEqual(fabricated[0]?.phones, [], "AI 编造的电话必须被原文校验拒绝");
assert.ok(fabricated[0]?.reasonCodes?.includes("AI_CHANNELS_REJECTED_NOT_ON_PAGE"), "拒绝联系方式要留痕");

const paraphrasedEvidence = validateAiWebsiteContacts({
  contacts: [{
    pageIndex: 1,
    name: "Alex Morgan",
    title: "Export Sales Director",
    emails: ["alex.morgan@example-foreign.test"],
    phones: [],
    whatsapp: [],
    evidenceQuote: "Alex is the export director"
  }]
}, pages);
assert.equal(paraphrasedEvidence.length, 0, "AI 改写证据句时不得入库");

console.log("website contact AI validation tests passed");
