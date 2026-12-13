/**
 * kevinsale 自检：确认「出稿提示词」和「风格打分」没有悄悄退化。
 *
 * 跑法：npm run test:kevinsale
 * 不连数据库、不调模型，纯函数级验证，秒级完成 —— 目的是在每次改风格库后挡住回归。
 */
import {
  INTENT_POLICY,
  buildKevinsalePrompt,
  detectIntents,
  kevinsaleInfo,
  lintFactBoundaries,
  lintKevinsaleReply,
  splitBubbles
} from "./kevinsale.js";

const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, fn: () => boolean | string) => {
  try {
    const result = fn();
    checks.push(result === true ? { name, ok: true } : { name, ok: false, detail: typeof result === "string" ? result : "未通过" });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
};

const KEVIN_LIKE = `hi dear
yes, corn on the belt is what our IM2000 do
non-contact, continuous
can you send me a picture of the conveyor`;

const TEMPLATE = "Dear Sir, We are pleased to inform you that our IM2000 supports 0-50% moisture range. Looking forward to your prompt reply!";

check("意图：问价能识别为 price", () => detectIntents("How much is the IM2000? Please quote FOB.").includes("price"));
check("意图：技术问题能识别为 spec", () => detectIntents("What is the accuracy for corn moisture?").includes("spec"));
check("意图：代理能识别为 agent", () => detectIntents("Do you have a distributor in Vietnam? We want to be your agent.").includes("agent"));

const inbound = "Can your sensor measure moisture of corn on the conveyor belt? Our corn is 12-16%.";
const built = buildKevinsalePrompt({
  customerName: "Ruby",
  country: "Malaysia",
  language: "英语",
  history: [{ direction: "inbound", text: inbound }],
  kb: [{ title: "IM2000", snippet: "non-contact NIR, error 0.2%" }],
  inboundText: inbound,
  maxChars: 480,
  signature: ""
});

check("提示词含风格卡", () => built.prompt.includes("Kevin 的说话方式"));
check("提示词含本轮技巧", () => /T\d\s/.test(built.prompt) && built.prompt.includes("这轮该用的技巧"));
check("提示词含真实原句", () => built.prompt.includes("may suits you") || built.prompt.includes("ok dear"));
check("提示词含事实边界", () => built.prompt.includes("只许来自") && built.prompt.includes("不许编"));
check("提示词长度合理（2k–8k）", () => built.prompt.length > 2000 && built.prompt.length < 8000);

const good = lintKevinsaleReply(KEVIN_LIKE);
check("像 Kevin 的稿子 100 分", () => (good.score === 100 ? true : `实得 ${good.score}`));
check("像 Kevin 的稿子不触发硬失败", () => !good.hardFail);

const bad = lintKevinsaleReply(TEMPLATE);
check("模板腔低于 50 分", () => (bad.score < 50 ? true : `实得 ${bad.score}`));
check("模板腔触发硬失败", () => bad.hardFail);
check("模板腔命中 template-opener", () => bad.issues.some((i) => i.rule === "template-opener"));

const blankLine = lintKevinsaleReply("hi dear\n\nthis is kevin from longtec");
check("空行分段算硬失败", () => blankLine.hardFail);

const longOne = lintKevinsaleReply("a".repeat(401));
check("单条 401 字符算硬失败", () => longOne.hardFail);

const six = lintKevinsaleReply("ok dear\nfor corn the IM2000 may suits you\nit is non-contact\ncan you send me a picture\nof the conveyor belt\ni will check the accuracy for you");
check("6 条气泡不扣分", () => six.score === 100);

check("拆气泡最多 8 条", () => splitBubbles(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n")).length === 8);
check("拆气泡去掉空行", () => splitBubbles("a\n\n\nb").length === 2);

check("投诉：lack of response 判为投诉", () => detectIntents("I really don't understand this lack of response").includes("complaint"));
check("投诉：quality problems 不再误判投诉", () => !detectIntents("how to prevent quality problems at paint application").includes("complaint"));
check("投诉：refund 仍是投诉", () => detectIntents("we need a refund, the sensor is not working").includes("complaint"));
check("压价：higher than supplier 判为压价", () => detectIntents("your price is 30% higher than a local supplier, can you do better").includes("discount"));

const info = kevinsaleInfo();
check("风格库版本与语料已装载", () => (info.version === "1.0.0" && info.techniques === 17 && info.outbound > 100));

/* ---------------------------------------------------------- 事实红线 */

const KNOWN = ["IM2000B", "TR700B", "HV200", "RF5000"];

const price = lintFactBoundaries("our price is 1200 usd for one set", { knownModels: KNOWN });
check("报具体价格 → fact-price", () => price.some((v) => v.rule === "fact-price" && v.level === "error"));
check("价格违规摘出原句", () => (price[0]?.excerpt || "").includes("1200"));

const priceSymbol = lintFactBoundaries("it is $980 fob shenzhen");
check("货币符号 + 数字也算报价", () => priceSymbol.some((v) => v.rule === "fact-price"));

const noPrice = lintFactBoundaries("accuracy is 0.2-0.3% of the range, output 4-20ma", { knownModels: KNOWN });
check("精度/电流不误判成价格", () => !noPrice.some((v) => v.rule === "fact-price"));

const lead = lintFactBoundaries("we can deliver in 15 days after payment");
check("承诺交期 → fact-leadtime", () => lead.some((v) => v.rule === "fact-leadtime" && v.level === "error"));

const leadReverse = lintFactBoundaries("15 days for production, then we ship");
check("反向语序也能抓到交期", () => leadReverse.some((v) => v.rule === "fact-leadtime"));

const leadSoft = lintFactBoundaries("i will check the lead time with the factory and come back");
check("只说去确认交期不算违规", () => !leadSoft.some((v) => v.rule === "fact-leadtime"));

const promise = lintFactBoundaries("we offer lifetime warranty and free replacement");
check("越权承诺 → fact-commitment", () => promise.some((v) => v.rule === "fact-commitment" && v.level === "error"));

const guaranteeWarn = lintFactBoundaries("i guarantee you will like it");
check("单说 guarantee 只降为 warn", () => guaranteeWarn.some((v) => v.rule === "fact-commitment" && v.level === "warn"));

const unknown = lintFactBoundaries("the IM9000X is our best model", { knownModels: KNOWN });
check("库里没有的型号 → 编造", () => unknown.some((v) => v.rule === "fact-unknown-model" && v.level === "error"));

const suffix = lintFactBoundaries("the IM2000 works well on corn", { knownModels: KNOWN });
check("少写后缀只提示确认", () => suffix.some((v) => v.rule === "fact-unknown-model" && v.level === "warn"));

const known = lintFactBoundaries("for corn the IM2000B suits you, IP54 sealed, RS485 output", { knownModels: KNOWN });
check("库内型号 / IP / RS485 不误判", () => known.length === 0);

const noWhitelist = lintFactBoundaries("the ABC123 is fine");
check("没给白名单时跳过型号核对", () => noWhitelist.length === 0);

/* ---------------------------------------------------------- 意图策略 */

const complaintPrompt = buildKevinsalePrompt({
  customerName: "Ruby",
  country: "Malaysia",
  language: "英语",
  history: [],
  kb: [],
  inboundText: "the meter is broken, i want a refund",
  maxChars: 480,
  signature: ""
});
check("投诉意图被识别", () => complaintPrompt.intents.includes("complaint"));
check("投诉意图强制 needsHuman", () => complaintPrompt.prompt.includes("needsHuman 设为 true"));
check("投诉策略写进提示词", () => complaintPrompt.prompt.includes(INTENT_POLICY.complaint.label));

const pricePrompt = buildKevinsalePrompt({
  customerName: "Ali",
  country: "UAE",
  language: "英语",
  history: [],
  kb: [],
  inboundText: "what is the best price for 50 units",
  maxChars: 480,
  signature: ""
});
check("问价策略禁止写数字", () => pricePrompt.prompt.includes("不写任何具体数字"));

check("每类意图都有策略", () => detectIntents("hello").every((key) => Boolean(INTENT_POLICY[key])));

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length) process.exit(1);
