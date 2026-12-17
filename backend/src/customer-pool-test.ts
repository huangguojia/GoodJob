import assert from "node:assert/strict";
import { app, setBusinessCardRecognizerForTest } from "./server.js";
import { getStore } from "./store.js";
import { agentApiOperationContract } from "./agent-api-contracts.js";
import { classifyAgentApiRequest, deniedAgentApiReason } from "./agent-api-policy.js";
import {
  computeDdpQuote,
  exportClearanceMarkupRules,
  findConflictingRule,
  matchMarkup,
  MarkupRuleError,
  normalizeKeyword,
  normalizeMarkupRuleInput,
  parseClearanceMarkupRules,
  type MarkupRule
} from "./customer-pool/markup.js";
import { applyExtension, DEFAULT_POOL_RECOVERY_SETTINGS, evaluateRecovery } from "./customer-pool/recovery.js";
import { customerCreatedAt, customerPoolProfileFromJson, customerPoolProfileJson, normalizePhoneNumbers, primaryContactFields } from "./customer-pool/profile.js";
import { renderQuoteMessage, quoteBusinessDay, quoteNumber, DEFAULT_QUOTE_TEMPLATE_CONTENT, normalizeVisitInput, PoolInputError } from "./customer-pool/entities.js";
import { MemoryPoolRecordRepository, getPoolRecordRepository } from "./customer-pool/repository.js";
import { assertEspoBaseUrl, EspoCrmClient, espoConfigFromEnv, importFromEspoCrm, mergeableFields, type EspoCrmConfig } from "./customer-pool/espocrm.js";
import { IAM_PERMISSION_CATALOG, legacyPermissionScope } from "./iam/iam-foundation.js";
import { createEspoFixtureFetch, DING_RULES_JSON } from "./customer-pool/espocrm-fixture.js";
import { canSeeQuote, classifyCardPhone, nextQuoteSequence } from "./routes/customer-pool.js";
import type { Customer, CustomerActivity } from "./types.js";

// ---------------------------------------------------------------------------
// 客户池（米欧试点）自测：加价口径 / DDP 报价 / 公海回收 / 客户池字段 / EspoCRM 导入 /
// 以及一条完整的 HTTP 流程（名片建客户 → 进公海 → 认领 → 拜访 → 报价套口径 → 主管审批）。
//
// 纪律：报价金额必须和丁总 DeepSeek 助手在录屏里给出的结果**逐分一致**，
// 那三条例子就是验收标准。
// ---------------------------------------------------------------------------

let passed = 0;
function ok(condition: unknown, message: string) {
  assert.ok(condition, message);
  passed += 1;
}
function eq<T>(actual: T, expected: T, message: string) {
  assert.deepEqual(actual, expected, message);
  passed += 1;
}

const NOW = "2026-12-07T03:00:00.000Z";

function ruleFrom(partial: Partial<MarkupRule> & Pick<MarkupRule, "id" | "keyword" | "amount">): MarkupRule {
  return {
    teamId: "europe",
    feeType: "clearance",
    matchBy: "product",
    isDefault: false,
    currency: "USD",
    unit: "per_container",
    note: "",
    source: "test",
    externalRef: "",
    createdBy: "u_test",
    createdAt: NOW,
    updatedAt: NOW,
    ...partial
  };
}

// ===========================================================================
// 1. rules.json → 加价口径（丁总那 7 条）
// ===========================================================================
const parsed = parseClearanceMarkupRules(DING_RULES_JSON);
eq(parsed.rules.length, 7, "rules.json 解析出 7 条口径（6 个品名 + 默认）");
eq(parsed.skipped, [], "没有跳过的键");
eq(parsed.rules.filter((rule) => rule.isDefault).map((rule) => rule.amount), [600], "_default 解析成默认口径 600");
// 只给那一段、或者给字符串，都能解析
eq(parseClearanceMarkupRules(DING_RULES_JSON.clearance_markup_by_product).rules.length, 7, "只给 clearance_markup_by_product 那一段也能解析");
eq(parseClearanceMarkupRules(JSON.stringify(DING_RULES_JSON)).rules.length, 7, "JSON 字符串也能解析");
assert.throws(() => parseClearanceMarkupRules("{oops"), MarkupRuleError);
assert.throws(() => parseClearanceMarkupRules({ other_rules: { a: "x" } }), MarkupRuleError);
passed += 2;
const withJunk = parseClearanceMarkupRules({ clearance_markup_by_product: { 螺纹条: 2000, 备注: "待定" } });
eq(withJunk.skipped.length, 1, "非数字的值被跳过并说明");

{
  const capped = parseClearanceMarkupRules({ clearance_markup_by_product: { 超大: 2_000_000, ["长".repeat(200)]: 10 } });
  eq([capped.rules.length, capped.rules[0].keyword.length, capped.skipped.length], [1, 120, 1], "导入口径与手动维护同一上限：金额 ≤1000000、关键词 ≤120 字");
}
const dingRules: MarkupRule[] = parsed.rules.map((item, index) => ruleFrom({ ...item, id: `mk_${String(index).padStart(2, "0")}` }));

const expectations: Array<[string, number, string]> = [
  ["汽车轮毂", 2000, "exact"],
  ["气垫床", 1000, "exact"],
  ["童车", 1000, "exact"],
  ["地板", 1000, "exact"],
  ["WPC围栏", 1000, "exact"],
  ["螺纹条", 2000, "exact"],
  ["不锈钢杯子", 600, "default"]
];
for (const [product, amount, kind] of expectations) {
  const match = matchMarkup(dingRules, "clearance", product);
  eq([match.amount, match.kind], [amount, kind], `品名「${product}」→ +${amount}（${kind}）`);
  ok(match.reason.includes(String(amount)), `「${product}」的命中说明里写明了金额`);
}
// 归一：大小写 / 空格 / 全角
eq(matchMarkup(dingRules, "clearance", "wpc 围栏").amount, 1000, "「wpc 围栏」归一后命中 WPC围栏");
eq(matchMarkup(dingRules, "clearance", "ＷＰＣ围栏").amount, 1000, "全角「ＷＰＣ围栏」归一后命中");
// 包含
const alloy = matchMarkup(dingRules, "clearance", "铝合金汽车轮毂");
eq([alloy.kind, alloy.amount, alloy.rule?.keyword], ["contains", 2000, "汽车轮毂"], "「铝合金汽车轮毂」包含命中汽车轮毂");
// 混装：取金额最高
const mixed = matchMarkup(dingRules, "clearance", "童车+螺纹条混装");
eq([mixed.amount, mixed.rule?.keyword], [2000, "螺纹条"], "混装命中多条时取金额最高的螺纹条");
eq(mixed.alsoMatched.map((item) => item.keyword), ["童车"], "同时命中的其它口径也列出来");
ok(mixed.reason.includes("取金额最高"), "混装说明写明取最高");
// 空品名 → 默认；没有任何口径 → 明说 0
eq(matchMarkup(dingRules, "clearance", "").kind, "default", "未填品名走默认口径");
const none = matchMarkup([], "clearance", "螺纹条");
eq([none.kind, none.amount, none.rule], ["none", 0, null], "没有口径时加价 0 且 kind=none");
ok(none.reason.includes("没有设置"), "没有口径时明说");
// 报价日期按业务时区：UTC 前一天 23:30 = 北京时间当天 07:30
eq(quoteBusinessDay(new Date("2026-12-16T23:30:00Z"), "Asia/Shanghai"), "2026-12-17", "报价日期按 Asia/Shanghai 取当天");
if (!process.env.QUOTE_TIMEZONE) eq(quoteNumber(new Date("2026-12-16T23:30:00Z"), 3), "DDP-20261217-003", "报价单号按业务时区日期编号");
// 有送仓口径但本单客户类型不在里面：说明拿什么匹配的，而不是说「没有设置」
const unmatchedDelivery = matchMarkup([...dingRules, { ...dingRules[0], id: "mr_peer", feeType: "delivery", matchBy: "customerType", keyword: "同行", isDefault: false, amount: 200 }], "delivery", { customerType: "工厂", product: "螺纹条" });
eq([unmatchedDelivery.kind, unmatchedDelivery.amount], ["none", 0], "客户类型不在送仓口径里：不加价");
ok(unmatchedDelivery.reason.includes("客户类型「工厂」") && !unmatchedDelivery.reason.includes("没有设置"), `没命中时点名匹配对象：${unmatchedDelivery.reason}`);
// 导出回 rules.json：与原文一致
eq(exportClearanceMarkupRules(dingRules), DING_RULES_JSON, "导出 rules.json 与丁总原文逐键一致");

// 归一 / 校验 / 重复
assert.throws(() => normalizeMarkupRuleInput({ feeType: "clearance", keyword: "", amount: 100 }), /品名/u);
assert.throws(() => normalizeMarkupRuleInput({ feeType: "clearance", keyword: "x", amount: -1 }), /金额/u);
assert.throws(() => normalizeMarkupRuleInput({ feeType: "clearance", keyword: "x" }), /金额/u);
passed += 3;
eq(normalizeMarkupRuleInput({ isDefault: true, keyword: "ignored", amount: 600 }).keyword, "", "默认口径不保留关键字");
ok(findConflictingRule(dingRules, { teamId: "europe", feeType: "clearance", matchBy: "product", keyword: " 螺纹条 ", isDefault: false }), "同名品名口径判为重复");
ok(findConflictingRule(dingRules, { teamId: "europe", feeType: "clearance", matchBy: "product", keyword: "", isDefault: true }), "第二条默认口径判为重复");
ok(!findConflictingRule(dingRules, { teamId: "europe", feeType: "delivery", matchBy: "customerType", keyword: "螺纹条", isDefault: false }), "不同费用类型不算重复");
eq(normalizeKeyword(" WPC 围栏 "), "wpc围栏", "关键字归一");

// ===========================================================================
// 2. DDP 报价：与丁总 DeepSeek 助手录屏里的三条结果逐分一致
// ===========================================================================
// 送仓口径取自录屏画面「送仓 500+100（直客，不是同行加的 200）」
const deliveryRules = [
  ruleFrom({ id: "mk_dl_peer", feeType: "delivery", matchBy: "customerType", keyword: "同行", amount: 200 }),
  ruleFrom({ id: "mk_dl_direct", feeType: "delivery", matchBy: "customerType", keyword: "直客", amount: 100 })
];
const allRules = [...dingRules, ...deliveryRules];

const q1 = computeDdpQuote({
  customerType: "同行", product: "螺纹条", hsCode: "7318", containerType: "20GP", port: "SAV", carrier: "万海",
  clearanceCost: 3400, deliveryCost: 2700, oceanCost: 6400,
  accessorials: { chassisPerDay: 85, prepull: 150, storagePerDay: 50, waitingPerHour: 85, chassisSplit: 150 }
}, allRules);
eq([q1.totalSell, q1.totalCost, q1.grossProfit, q1.grossMarginPct], [14700, 12500, 2200, 14.97], "例 1 螺纹条：14700/20GP，成本 12500，毛利 2200，14.97%");
eq(q1.lines.map((line) => [line.label, line.cost, line.markup, line.sell]), [["清关", 3400, 2000, 5400], ["送仓", 2700, 200, 2900], ["海运", 6400, 0, 6400]], "例 1 分项：清关 +2000、送仓 +200、海运不加价");
ok(q1.summary.startsWith("清关 3400+2000(螺纹条) | 送仓 2700+200(同行) | 海运 6400 → 14700/20GP"), `例 1 摘要格式：${q1.summary}`);
eq(q1.accessorialNotes, ["车架 85/天", "预提 150", "堆存 50/天", "等待 85/小时", "车架分离 150"], "杂费只列明、不进总价");
eq(q1.appliedRules.map((rule) => rule.keyword), ["螺纹条", "同行"], "报价单记录了套用的口径快照");

const q2 = computeDdpQuote({
  customerType: "直客", product: "汽车轮毂", hsCode: "8708709100", containerType: "40GP",
  clearanceCost: 3800, deliveryCost: 500, oceanCost: 8100
}, allRules);
eq([q2.totalSell, q2.totalCost, q2.grossProfit, q2.grossMarginPct], [14500, 12400, 2100, 14.48], "例 2 汽车轮毂（直客）：14500/40GP，毛利 2100，14.48%");

const q3 = computeDdpQuote({
  product: "不锈钢杯子", hsCode: "9617009000", containerType: "40HQ", carrier: "",
  clearanceCost: 3200, deliveryCost: 0, oceanCost: 7600
}, allRules);
eq([q3.totalSell, q3.totalCost, q3.grossProfit, q3.grossMarginPct], [11400, 10800, 600, 5.26], "例 3 不锈钢杯子（自提）：默认 +600，11400，毛利 600，5.26%");
eq(q3.lines[1].match.kind, "none", "自提单没有客户类型时送仓不加价，并说明原因");

// 指定客户口径压过品名口径
const vip = computeDdpQuote({
  customerName: "宁波示例供应链有限公司", product: "螺纹条", containerType: "40HQ",
  clearanceCost: 3400, deliveryCost: 0, oceanCost: 0
}, [...allRules, ruleFrom({ id: "mk_vip", matchBy: "customer", keyword: "宁波示例供应链", amount: 1500 })]);
eq([vip.lines[0].markup, vip.lines[0].match.matchBy], [1500, "customer"], "指定客户的清关口径优先于品名口径");

assert.throws(() => computeDdpQuote({ product: "", containerType: "20GP", clearanceCost: 1, deliveryCost: 1, oceanCost: 1 }, allRules), /品名/u);
assert.throws(() => computeDdpQuote({ product: "x", containerType: "20GP", clearanceCost: -1, deliveryCost: 1, oceanCost: 1 }, allRules), /非负/u);
passed += 2;

// 给客户的话术：只出现对客户可见的数字，不泄露成本 / 加价 / 毛利
const message = renderQuoteMessage(DEFAULT_QUOTE_TEMPLATE_CONTENT, { customerName: "示例客户", product: "螺纹条", containerType: "20GP", clearanceCost: 3400, deliveryCost: 2700, oceanCost: 6400, hsCode: "7318", port: "SAV" }, q1, new Date(NOW));
ok(message.includes("14700 USD/20GP"), "话术里有全包价");
for (const secret of ["12500", "2200", "14.97", "3400", "+2000", "毛利", "成本"]) {
  ok(!message.includes(secret), `话术里不出现内部数字「${secret}」`);
}
eq(renderQuoteMessage("{{未知}} {{品名}}", { product: "螺纹条", containerType: "20GP", clearanceCost: 0, deliveryCost: 0, oceanCost: 0 }, q1), "{{未知}} 螺纹条", "未知占位符原样保留");

// ===========================================================================
// 3. 公海回收规则
// ===========================================================================
eq(nextQuoteSequence(["DDP-20261217-002", "DDP-20261216-009", "DDP-20261217-x"], "20261217"), 3, "报价单号取当天最大号 + 1（删掉 001 后不会重用 002）");
eq(nextQuoteSequence([], "20261217"), 1, "当天第一张从 001 开始");
{
  // 主管看报价单也要走 IAM 数据范围
  const quote = { teamId: "europe", ownerId: "u_sales_mia", createdBy: "u_sales_mia" } as Parameters<typeof canSeeQuote>[1];
  const scopedManager = { id: "u_m", role: "manager", teamId: "europe", iamDataScope: { permissionCode: "customer.read", tenantWide: false, ownerIds: ["u_m", "u_sales_shirley"] } } as Parameters<typeof canSeeQuote>[0];
  eq(canSeeQuote(scopedManager, quote), false, "只管部分下属的主管看不到范围外业务员的报价单");
  eq(canSeeQuote({ ...scopedManager, iamDataScope: { ...scopedManager.iamDataScope!, ownerIds: ["u_m", "u_sales_mia"] } }, quote), true, "范围内的报价单照常可见");
  eq(canSeeQuote({ ...scopedManager, iamDataScope: undefined }, quote), true, "没有 IAM 数据范围的老角色主管仍看全团队");
}
const settings = DEFAULT_POOL_RECOVERY_SETTINGS;
const at = (iso: string) => new Date(iso);
const base = { id: "c_x", company: "示例", ownerId: "u_sales_mia", poolStatus: "owned" as const, lifecycleStatus: "open" as const, claimedAt: "2026-12-01T00:00:00.000Z" };
eq(evaluateRecovery(base, [], settings, at("2026-12-03T00:00:00.000Z")).due, false, "认领 2 天未联系：未到期");
const firstContact = evaluateRecovery(base, [], settings, at("2026-12-04T00:00:00.000Z"));
eq([firstContact.due, firstContact.rule], [true, "first_contact"], "认领 3 天未联系：回收（规则①）");
eq(evaluateRecovery(base, ["2026-11-30T00:00:00.000Z"], settings, at("2026-12-04T00:00:00.000Z")).rule, "first_contact", "认领之前的跟进不算");
const contacted = evaluateRecovery(base, ["2026-12-02T00:00:00.000Z"], settings, at("2026-12-20T00:00:00.000Z"));
eq([contacted.due, contacted.rule], [false, "follow_up"], "联系过：改看 30 天跟进时钟");
const stale31 = evaluateRecovery(base, ["2026-12-02T00:00:00.000Z"], settings, at("2027-01-02T00:00:00.000Z"));
eq([stale31.due, stale31.rule], [true, "follow_up"], "31 天没跟进：回收（规则②）");
const noDeal = evaluateRecovery(base, ["2027-02-25T00:00:00.000Z"], settings, at("2027-03-02T00:00:00.000Z"));
eq([noDeal.due, noDeal.rule], [true, "no_deal"], "一直在跟但 90 天未成交：回收（规则③）");
eq(evaluateRecovery({ ...base, lifecycleStatus: "won" }, [], settings, at("2027-06-01T00:00:00.000Z")).due, false, "已成交不回收");
eq(evaluateRecovery({ ...base, poolStatus: "public" }, [], settings, at("2027-06-01T00:00:00.000Z")).due, false, "已在公海不重复回收");
const extended = applyExtension(base, settings, at("2027-02-20T00:00:00.000Z"));
eq(extended.poolExtensionCount, 1, "申请一次延长");
eq(evaluateRecovery({ ...base, ...extended }, ["2027-02-25T00:00:00.000Z"], settings, at("2027-03-02T00:00:00.000Z")).due, false, "延长后 90 天到点不回收");
const extendedExpired = evaluateRecovery({ ...base, ...extended }, ["2027-03-25T00:00:00.000Z"], settings, at("2027-04-02T00:00:00.000Z"));
eq([extendedExpired.due, extendedExpired.rule], [true, "no_deal"], "延长期满仍未成交：回收");
assert.throws(() => applyExtension({ ...base, ...extended }, settings, at("2027-03-01T00:00:00.000Z")), /最多申请 1 次/u);
eq(extended.poolExtensionClaimedAt, base.claimedAt, "延长记在这一次认领名下");
{
  // 手动释放后别人重新认领：上一任用掉的延长不算到新跟进人头上
  const reclaimed = { ...base, ...extended, ownerId: "u_sales_shirley", claimedAt: "2027-01-10T00:00:00.000Z" };
  const verdict = evaluateRecovery(reclaimed, ["2027-01-11T00:00:00.000Z"], settings, at("2027-01-12T00:00:00.000Z"));
  eq(verdict.canExtend, true, "重新认领后可以再申请延长");
  eq(applyExtension(reclaimed, settings, at("2027-03-01T00:00:00.000Z")).poolExtensionCount, 1, "新认领从第 1 次延长算起");
  eq(evaluateRecovery({ ...base, poolExtensionCount: 1, poolExtendedUntil: "2027-06-01T00:00:00.000Z" }, ["2027-02-25T00:00:00.000Z"], settings, at("2027-03-02T00:00:00.000Z")).canExtend, false, "没记认领起点的老数据仍按本次认领算");
}
passed += 1;
eq(evaluateRecovery(base, [], { ...settings, firstContactDays: 0, followUpDays: 0, noDealDays: 0 }, at("2030-01-01T00:00:00.000Z")).due, false, "规则全关：不回收");

// ===========================================================================
// 4. 客户池字段
// ===========================================================================
const phones = normalizePhoneNumbers([{ type: "手机", number: "13800000001" }, { type: "Office", number: "0574-00000001" }, { number: "13800000001" }, { number: "" }]);
eq(phones, [{ type: "mobile", number: "13800000001" }, { type: "office", number: "0574-00000001" }], "电话：类型归一 + 去重 + 丢空");
eq(primaryContactFields({ phoneNumbers: [{ type: "office", number: "1" }, { type: "mobile", number: "2" }], emailAddresses: ["a@example.com"] }), { phone: "2", email: "a@example.com" }, "主电话优先手机");
const profileCustomer = { id: "c_1", customerType: "直客", phoneNumbers: phones, emailAddresses: [], qq: "" } as unknown as Customer;
eq(customerPoolProfileFromJson(customerPoolProfileJson(profileCustomer)), { customerType: "直客", phoneNumbers: phones }, "pool_profile_json 往返一致（空值不落库）");
eq(customerPoolProfileFromJson("not json"), {}, "坏 JSON 不炸");
eq(customerCreatedAt({ id: "c_1765000000000" }), new Date(1765000000000).toISOString(), "老客户从 id 取建档时间");
eq(classifyCardPhone("+86 138 0000 0001"), "mobile", "名片手机号归手机");
eq(classifyCardPhone("0574-0000 0001"), "office", "名片座机归办公室");
assert.throws(() => normalizeVisitInput({ customerId: "c1", visitAt: "" }), PoolInputError);
passed += 1;

// ===========================================================================
// 5. EspoCRM 导入（按官方 API 格式的夹具，不连真实服务器）
// ===========================================================================
assert.throws(() => assertEspoBaseUrl("http://crm.example.com"), /https/u);
passed += 1;
ok(assertEspoBaseUrl("https://crm.example.com"), "https 地址放行");
ok(assertEspoBaseUrl("http://127.0.0.1:9999"), "本机 http 放行（联调）");
eq(espoConfigFromEnv({}), null, "没配凭据时返回 null");
eq(espoConfigFromEnv({ ESPOCRM_BASE_URL: "https://crm.example.com/", ESPOCRM_API_KEY: "k", ESPOCRM_ENTITY_VISIT: "Meeting" })?.entities.visit, "Meeting", "实体名可配置");
eq(espoConfigFromEnv({ ESPOCRM_BASE_URL: "https://crm.example.com/", ESPOCRM_API_KEY: "k", ESPOCRM_TEAM_ID: " europe " })?.teamId, "europe", "导入团队可配置");

{
  const config: EspoCrmConfig = { ...espoConfigFromEnv({ ESPOCRM_BASE_URL: "https://espo.example.com", ESPOCRM_API_KEY: "fixture-key", ESPOCRM_PAGE_SIZE: "2" })! };
  const { fetcher, calls } = createEspoFixtureFetch("fixture-key");
  const client = new EspoCrmClient(config, fetcher);
  const repository = new MemoryPoolRecordRepository();
  const target = {
    customers: [] as Customer[],
    customerActivities: [] as CustomerActivity[],
    users: [{ id: "u_sales_mia", name: "Mia", teamId: "europe" }, { id: "u_admin", name: "Admin", teamId: "europe" }],
    persisted: 0,
    async persist() { this.persisted += 1; }
  };
  const actor = { id: "u_admin", teamId: "europe" };

  const dry = await importFromEspoCrm({ client, config, target, repository, actor, dryRun: true });
  eq([dry.entities.account.created, target.customers.length, target.persisted], [2, 0, 0], "dryRun 只统计不写入");

  const first = await importFromEspoCrm({ client, config, target, repository, actor });
  ok(calls.every((call) => call.headers["X-Api-Key"] === "fixture-key"), "每个请求都带 X-Api-Key");
  ok(calls.some((call) => call.url.startsWith("https://espo.example.com/api/v1/Account?maxSize=2&offset=2")), "按 maxSize/offset 翻页");
  eq([first.entities.account.created, first.entities.account.skipped], [2, 1], "客户：2 条新增，1 条无名跳过");
  const wang = target.customers.find((item) => item.externalRef === "espocrm:Account:acc001")!;
  eq([wang.customerType, wang.employeeCount, wang.contact, wang.contactTitle, wang.landline, wang.qq, wang.wechat], ["直客", "1-10", "王示例", "总经理", "0574-00000002", "10000001", "demo_wechat_1"], "客户表单字段全部映射");
  eq(wang.phoneNumbers, [{ type: "mobile", number: "13800000001" }, { type: "office", number: "0574-00000001" }], "多电话带类型");
  eq(wang.emailAddresses, ["wang@example.com", "sales@example.com"], "多邮箱");
  eq([wang.phone, wang.email], ["13800000001", "wang@example.com"], "主电话 / 主邮箱同步");
  ok(wang.otherNotes?.includes("WCAID:000001"), "其他线索（协会会员号）保留");
  eq([wang.ownerId, wang.poolStatus], ["u_sales_mia", "owned"], "跟进人「Mia-销售视角」按姓名匹配到 Mia");
  const peer = target.customers.find((item) => item.externalRef === "espocrm:Account:acc002")!;
  eq([peer.ownerId, peer.poolStatus], ["", "public"], "没有跟进人的客户进公海");
  eq([first.entities.contact.created, first.entities.contact.skipped], [2, 1], "联系人：2 条挂到客户，1 条孤立跳过");
  eq([first.entities.visit.created, target.customerActivities.length], [2, 2], "拜访记录 2 条，并同步进跟进时间线");
  eq(target.customerActivities.find((item) => item.customerId === wang.id)?.type, "meeting", "上门拜访记成 meeting");
  eq([first.entities.markupRule.created, first.entities.markupRule.skipped], [9, 1], "加价口径：9 条导入，缺金额的跳过");
  {
    const imported = await repository.list<MarkupRule>("europe", "markup_rule");
    const peerRule = imported.find((rule) => rule.feeType === "delivery" && rule.keyword === "同行");
    const carrierRule = imported.find((rule) => rule.feeType === "ocean" && rule.keyword === "万海");
    eq([peerRule?.matchBy, carrierRule?.matchBy], ["customerType", "carrier"], "送仓口径默认按客户类型、海运口径按对方给的「船司」匹配，不再一律按品名");
    eq(matchMarkup(imported, "delivery", { customerType: "同行", product: "螺纹条" }).amount, 200, "导入的送仓「同行 +200」能命中同行客户");
  }
  ok(wang.claimedAt! > "2026-12-10", "认领时间记导入时刻，不用对方的建档时间（避免一导入就满足未成交回收）");
  eq(first.entities.scriptTemplate.missing, true, "对方没有话术模板实体时记 missing、不报错");
  const importedRules = await repository.list<MarkupRule>("europe", "markup_rule");
  eq(exportClearanceMarkupRules(importedRules), DING_RULES_JSON, "从 EspoCRM 导入的口径与 rules.json 一致");

  // 销售在本系统手填、对方没有的字段：重新导入不能清掉
  Object.assign(peer, { qq: "10000088", wechat: "hand_wechat", website: "https://hand.example.com", landline: "0574-00000088", billingName: "示例国际货运代理（宁波）有限公司", companyFullName: "示例国际货运代理（宁波）有限公司" });
  const second = await importFromEspoCrm({ client, config, target, repository, actor });
  eq([peer.qq, peer.wechat, peer.website, peer.landline], ["10000088", "hand_wechat", "https://hand.example.com", "0574-00000088"], "重新导入不覆盖手填、对方为空的字段");
  eq(peer.contact, "李示例", "对方有值的字段照常更新");
  eq([peer.billingName, peer.companyFullName], ["示例国际货运代理（宁波）有限公司", "示例国际货运代理（宁波）有限公司"], "重新导入不用对方简称覆盖开票抬头 / 全称");
  eq([second.entities.account.created, second.entities.account.updated, target.customers.length], [0, 2, 2], "重复导入只更新不新增（客户）");
  eq([second.entities.contact.created, second.entities.visit.created, second.entities.markupRule.created], [0, 0, 0], "重复导入只更新不新增（联系人 / 拜访 / 口径）");
  eq(target.customerActivities.length, 2, "重复导入不重复写跟进时间线");

  const merged = mergeableFields({ contact: "待维护", country: "未知", qq: "", phoneNumbers: [], emailAddresses: [], company: "示例" }, { contact: false, country: false });
  eq(merged, { company: "示例" }, "合并时跳过「待维护」「未知」占位、空串、空列表");
  const badKey = new EspoCrmClient(config, createEspoFixtureFetch("other-key").fetcher);
  await assert.rejects(() => badKey.listAll("Account"), /API Key/u);
  passed += 1;
}

// ===========================================================================
// 6. Agent 契约 / 风险分级
// ===========================================================================
ok(deniedAgentApiReason("/api/customer-pool/espocrm/import"), "EspoCRM 导入不向 Agent 开放");
ok(deniedAgentApiReason("/api/customer-pool/quotes/ddp_1/approve"), "报价审批不向 Agent 开放");
eq(classifyAgentApiRequest("POST", "/api/customer-pool/business-card/recognize"), "external", "名片识别会把图片发给模型，记为 external");
eq(classifyAgentApiRequest("POST", "/api/customer-pool/quotes/preview"), "read", "报价试算是只读");
ok(agentApiOperationContract("POST", "/api/customer-pool/quotes")?.executable, "保存报价有契约");
ok(agentApiOperationContract("POST", "/api/customer-pool/visits")?.executable, "拜访记录有契约");
for (const path of ["/api/customer-pool/recovery/run", "/api/customer-pool/customers/{id}/extend"]) {
  eq(agentApiOperationContract("POST", path)?.authorizationPolicy, "explicit_confirmation", `${path} 需要明确确认（与单个 /release 同级）`);
}
eq(agentApiOperationContract("PUT", "/api/customer-pool/recovery/settings")?.authorizationPolicy, "explicit_confirmation", "改回收规则需要明确确认");

// ===========================================================================
// 7. HTTP 全流程（内存档位）
// ===========================================================================
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start customer-pool test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, token = "", init: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) }
  });
  return { status: response.status, json: (await response.json().catch(() => ({}))) as Record<string, any> };
}
async function login(email: string) {
  const result = await request("/api/auth/login", "", { method: "POST", body: JSON.stringify({ email, password: "goodjob123" }) });
  assert.equal(result.status, 200, `登录失败：${email}`);
  return String(result.json.token);
}
const post = (path: string, token: string, body: unknown = {}) => request(path, token, { method: "POST", body: JSON.stringify(body) });

const store = getStore();
const aiConfig = store.aiModelConfigs.find((item) => item.ownerId === "u_sales_shirley")!;
const aiBackup = { ...aiConfig };
try {
  const manager = await login("alex@goodjob.com");
  const shirley = await login("shirley@goodjob.com");
  const mia = await login("mia@goodjob.com");

  // 加价口径：业务员不能改，主管导入 rules.json
  eq((await post("/api/customer-pool/markup-rules", shirley, { keyword: "螺纹条", amount: 2000 })).status, 403, "业务员不能改加价口径");
  const imported = await post("/api/customer-pool/markup-rules/import-json", manager, { json: JSON.stringify(DING_RULES_JSON) });
  eq([imported.status, imported.json.created], [200, 7], "主管导入 rules.json：新增 7 条");
  const reimported = await post("/api/customer-pool/markup-rules/import-json", manager, { json: DING_RULES_JSON });
  eq([reimported.json.created, reimported.json.updated, reimported.json.unchanged], [0, 0, 7], "再导一次：全部不变");
  eq((await post("/api/customer-pool/markup-rules", manager, { keyword: "螺纹条", amount: 1 })).status, 409, "同名口径重复新建 → 409");
  const direct = await post("/api/customer-pool/markup-rules", manager, { feeType: "delivery", matchBy: "customerType", keyword: "直客", amount: 100 });
  eq(direct.status, 200, "主管新建送仓口径（直客 +100）");
  const exported = await request("/api/customer-pool/markup-rules/export", shirley);
  eq(exported.json, DING_RULES_JSON, "导出接口返回与 rules.json 一致");

  // 名片识别 → 回填
  aiConfig.enabled = true;
  aiConfig.apiKey = "test-key";
  setBusinessCardRecognizerForTest(async () => ({
    confidence: 92,
    fields: { company: "宁波示例物流有限公司", contact: "周示例", title: "总经理", email: "zhou@example.com", whatsapp: "", wechat: "zhou_demo", phone: "13800000009", country: "中国", city: "宁波" }
  }));
  const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const card = await post("/api/customer-pool/business-card/recognize", shirley, { dataUrl: tinyPng });
  eq(card.status, 200, "名片识别成功");
  eq([card.json.fields.company, card.json.fields.contactTitle, card.json.fields.phoneNumbers?.[0]?.type], ["宁波示例物流有限公司", "总经理", "mobile"], "识别结果映射到客户表单字段");
  ok(card.json.imageId, "名片照片已保存");
  const image = await fetch(`${baseUrl}/api/customer-pool/business-card/${card.json.imageId}`, { headers: { authorization: `Bearer ${shirley}` } });
  eq([image.status, image.headers.get("content-type")], [200, "image/png"], "名片照片可回显");

  // 新建客户（识别结果 + 丁总表单字段）→ 直接进公海
  const created = await post("/api/customers", shirley, {
    company: card.json.fields.company,
    country: "中国",
    contact: card.json.fields.contact,
    contactTitle: card.json.fields.contactTitle,
    customerType: "直客",
    employeeCount: "1-10",
    phoneNumbers: card.json.fields.phoneNumbers,
    emailAddresses: card.json.fields.emailAddresses,
    landline: "0574-00000009",
    qq: "10000009",
    wechat: card.json.fields.wechat,
    otherNotes: "WCA\nWCAID:000009",
    website: "https://www.example.com",
    businessCardImageId: card.json.imageId,
    placeInPublicPool: true
  });
  eq(created.status, 200, "新建客户成功");
  const customerId = String(created.json.customer.id);
  eq((await getPoolRecordRepository().get<{ id: string; teamId: string; createdAt: string; updatedAt: string; customerId?: string }>("europe", "card_image", card.json.imageId))?.customerId, customerId, "名片照片挂到客户名下");
  eq([created.json.customer.poolStatus, created.json.placedInPublicPool], ["public", true], "保存后直接进公海");
  eq([created.json.customer.customerType, created.json.customer.phone, created.json.customer.email], ["直客", "13800000009", "zhou@example.com"], "客户池字段落库，主电话 / 主邮箱同步");
  const publicList = await request("/api/customers?scope=public", mia);
  ok(publicList.json.customers.some((item: { id: string }) => item.id === customerId), "同事在公海里能看到");

  // 公海客户只读：认领前不能写拜访
  eq((await post("/api/customer-pool/visits", mia, { customerId, visitAt: "2026-12-07 10:00", content: "x" })).status, 409, "公海客户认领前不能写拜访");
  const claimed = await post(`/api/customers/${customerId}/claim`, mia, {});
  eq([claimed.status, claimed.json.customer.ownerId, claimed.json.customer.poolStatus], [200, "u_sales_mia", "owned"], "Mia 认领");

  // 拜访记录
  const visit = await post("/api/customer-pool/visits", mia, {
    customerId, visitAt: "2026-12-07 10:00", method: "上门拜访", contactName: "周示例",
    purpose: "介绍美线双清", content: "客户关心螺纹条清关加价", result: "下周发询价", nextVisitAt: "2026-12-14 10:00"
  });
  eq(visit.status, 200, `写拜访记录 ${JSON.stringify(visit.json)}`);
  ok(store.customerActivities.some((item) => item.id === visit.json.visit.activityId && item.customerId === customerId), "拜访同步进跟进时间线");
  const visits = await request(`/api/customer-pool/visits?customerId=${customerId}`, mia);
  eq(visits.json.visits.length, 1, "按客户查拜访记录");
  eq((await request(`/api/customer-pool/visits?customerId=${customerId}`, shirley)).json.visits.length, 0, "别人的客户的拜访记录看不到");

  // 联系人：表单主联系人自动出现在联系人页
  const contacts = await request(`/api/customer-pool/contacts?customerId=${customerId}`, mia);
  eq(contacts.json.contacts.map((item: { name: string; title: string }) => [item.name, item.title]), [["周示例", "总经理"]], "客户表单的联系人 / 职位出现在联系人页");
  eq((await post("/api/customer-pool/contacts", mia, { customerId, name: "钱示例", title: "采购" })).status, 200, "新增联系人");

  // 报价：口径由服务端套用；客户类型以档案为准
  const quoteInput = { customerId, customerType: "同行", product: "螺纹条", hsCode: "7318", containerType: "20GP", port: "SAV", destinationAddress: "示例地址", carrier: "万海", clearanceCost: 3400, deliveryCost: 2700, oceanCost: 6400 };
  const templatesBefore = (await getPoolRecordRepository().list("europe", "script_template")).length;
  const preview = await post("/api/customer-pool/quotes/preview", mia, { input: quoteInput });
  eq(preview.status, 200, "报价试算");
  eq((await getPoolRecordRepository().list("europe", "script_template")).length, templatesBefore, "报价试算是只读：不落库默认模板");
  eq(preview.json.input.customerType, "直客", "客户类型以档案为准（直客），不用手填的同行");
  eq([preview.json.result.lines[0].markup, preview.json.result.lines[0].match.rule.keyword, preview.json.result.lines[1].markup], [2000, "螺纹条", 100], "清关命中螺纹条 +2000，送仓命中直客 +100");
  eq(preview.json.result.totalSell, 14600, "总价 = 3400+2000 + 2700+100 + 6400");
  eq(preview.json.message, "", "试算不给客户话术（要等主管批准）");
  const saved = await post("/api/customer-pool/quotes", mia, { input: quoteInput, submit: true });
  eq([saved.status, saved.json.quote.status], [200, "pending"], "提交审批");
  eq(saved.json.quote.message, "", "待审批的报价单不返回客户话术");
  ok(/^DDP-\d{8}-\d{3}$/u.test(saved.json.quote.number), "报价单号格式 DDP-YYYYMMDD-NNN");
  const quoteId = saved.json.quote.id;
  eq((await post(`/api/customer-pool/quotes/${quoteId}/approve`, mia)).status, 403, "业务员不能自己批准");
  eq((await post(`/api/customer-pool/quotes/${quoteId}/reject`, manager, {})).status, 400, "退回必须写原因");
  const approved = await post(`/api/customer-pool/quotes/${quoteId}/approve`, manager, { note: "可以发" });
  eq([approved.status, approved.json.quote.status, approved.json.quote.reviewedBy], [200, "approved", "u_manager_alex"], "主管批准");
  ok(String(approved.json.quote.message).includes("螺纹条") && !String(approved.json.quote.message).includes("12500"), "批准后才返回客户话术，且不含成本");
  ok((await request("/api/customer-pool/quotes", mia)).json.quotes.some((item: { id: string; message: string }) => item.id === quoteId && item.message), "已批准的报价单在列表里带话术（前端据此显示「复制话术」）");
  eq((await request(`/api/customer-pool/quotes/${quoteId}`, mia, { method: "DELETE" })).status, 409, "已批准的报价单不能删");
  eq((await request("/api/customer-pool/quotes", shirley)).json.quotes.length, 0, "别人的报价单看不到");

  // 没有「释放到公池」权限：不能保存后直接放入公海
  const originalSnapshot = store.getIamCapabilitySnapshot;
  store.getIamCapabilitySnapshot = async (user) => user.id !== "u_sales_mia" ? originalSnapshot?.call(store, user) : {
    permissions: Object.fromEntries(IAM_PERMISSION_CATALOG
      .filter((item) => item.code !== "customer.pool.release" && legacyPermissionScope(user.role, item.code))
      .map((item) => [item.code, [legacyPermissionScope(user.role, item.code)!]])),
    roleNames: ["销售（无释放权限）"],
    source: "tenant"
  } as Awaited<ReturnType<NonNullable<typeof originalSnapshot>>>;
  try {
    const before = store.customers.length;
    const denied = await post("/api/customers", mia, { company: "示例无权限公海有限公司", country: "中国", placeInPublicPool: true });
    eq([denied.status, store.customers.length, String(denied.json.message || "").includes("释放客户到公池")], [403, before, true], "无释放权限时拒绝放入公海，且不落库");
    const allowed = await post("/api/customers", mia, { company: "示例无权限私有客户有限公司", country: "中国" });
    eq(allowed.status, 200, "同一个人不放公海时照常新建");
  } finally {
    store.getIamCapabilitySnapshot = originalSnapshot;
  }

  // 回收规则：认领后 3 天未联系 → 收回
  const stale = await post("/api/customers", shirley, { company: "示例回收测试有限公司", country: "中国", customerType: "同行" });
  const staleId = String(stale.json.customer.id);
  const staleCustomer = store.customers.find((item) => item.id === staleId)!;
  staleCustomer.claimedAt = new Date(Date.now() - 5 * 86400_000).toISOString();
  // 申请延长会写一条系统备注；它不是联系客户，不能让「认领后 3 天未联系」失效
  eq((await post(`/api/customer-pool/customers/${staleId}/extend`, shirley)).status, 200, "未联系的客户也能申请延长");
  ok(store.customerActivities.some((item) => item.customerId === staleId && item.id.startsWith("ca_ext_")), "延长写了系统备注");
  const preview2 = await request("/api/customer-pool/recovery", manager);
  ok(preview2.json.verdicts.some((item: { customerId: string; due: boolean; rule: string }) => item.customerId === staleId && item.due && item.rule === "first_contact"), "回收预览列出到期客户（延长备注不算联系）");
  eq((await post("/api/customer-pool/recovery/run", shirley)).status, 403, "业务员不能执行回收");
  // 让「刚拜访过」的客户也认领满 5 天：只有拜访记录真被算作联系，它才不会因「3 天未联系」被收回
  store.customers.find((item) => item.id === customerId)!.claimedAt = new Date(Date.now() - 5 * 86400_000).toISOString();
  const run = await post("/api/customer-pool/recovery/run", manager);
  ok(run.json.recycled.some((item: { customerId: string }) => item.customerId === staleId), "到期客户被收回公海");
  ok(!run.json.recycled.some((item: { customerId: string }) => item.customerId === customerId), "刚拜访过的客户不回收");
  eq(store.customers.find((item) => item.id === staleId)?.poolStatus, "public", "回收后在公海");
  ok(store.customerOwnershipEvents.some((event) => event.customerId === staleId && event.action === "released" && event.reason.includes("没有联系")), "回收留了归属事件和原因");

  // 延长：一次
  eq((await post(`/api/customer-pool/customers/${customerId}/extend`, mia)).status, 200, "申请一次延长");
  eq((await post(`/api/customer-pool/customers/${customerId}/extend`, mia)).status, 409, "第二次申请被拒");

  // 话术模板：默认报价模板自动生成
  const scripts = await request("/api/customer-pool/scripts", mia);
  ok(scripts.json.scripts.some((item: { isDefaultQuoteTemplate: boolean }) => item.isDefaultQuoteTemplate), "首次打开自动生成默认报价话术");

  // 删除客户：客户池名下的拜访 / 联系人一起清掉
  const doomed = await post("/api/customers", mia, { company: "示例待删除有限公司", country: "中国" });
  const doomedId = String(doomed.json.customer.id);
  eq((await post("/api/customer-pool/visits", mia, { customerId: doomedId, visitAt: "2026-12-07 10:00", method: "电话", content: "电话沟通" })).status, 200, "待删客户写一条拜访");
  ok((await getPoolRecordRepository().list<{ customerId?: string }>("europe", "visit_record")).some((item) => item.customerId === doomedId), "拜访已落库");
  eq((await post("/api/customers/bulk-delete", mia, { ids: [doomedId] })).status, 200, "删除客户");
  ok(!(await getPoolRecordRepository().list<{ customerId?: string }>("europe", "visit_record")).some((item) => item.customerId === doomedId), "删除客户后拜访记录一并清掉");

  // EspoCRM：未配置时如实提示
  eq((await post("/api/customer-pool/espocrm/import", manager, { dryRun: true })).status, 422, "未配置 EspoCRM 时导入返回 422");
  {
    // 服务端凭据是全局的：没指定团队不导；指定了别的团队，本团队主管也不能导
    const envBackup = { url: process.env.ESPOCRM_BASE_URL, key: process.env.ESPOCRM_API_KEY, team: process.env.ESPOCRM_TEAM_ID };
    process.env.ESPOCRM_BASE_URL = "https://espo.example.com";
    process.env.ESPOCRM_API_KEY = "fixture-key";
    try {
      delete process.env.ESPOCRM_TEAM_ID;
      eq((await post("/api/customer-pool/espocrm/import", manager, { dryRun: true })).status, 422, "没设 ESPOCRM_TEAM_ID 时拒绝导入");
      process.env.ESPOCRM_TEAM_ID = "some-other-team";
      eq((await post("/api/customer-pool/espocrm/import", manager, { dryRun: true })).status, 403, "凭据指定给别的团队时拒绝导入");
    } finally {
      for (const [name, value] of [["ESPOCRM_BASE_URL", envBackup.url], ["ESPOCRM_API_KEY", envBackup.key], ["ESPOCRM_TEAM_ID", envBackup.team]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  }
  ok((await request("/api/customer-pool/meta", mia)).json.users.some((item: { id: string }) => item.id === "u_sales_mia"), "meta 返回团队成员（当前跟进人下拉）");
  eq(getPoolRecordRepository().mode, "memory", "测试跑在内存档位");
} finally {
  Object.assign(aiConfig, aiBackup);
  setBusinessCardRecognizerForTest(null);
  server.close();
}

console.log(`customer-pool-test: ${passed} assertions passed`);
process.exit(0);
