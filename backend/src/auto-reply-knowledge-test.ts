/**
 * 知识库推荐的自检：确认「从客户原话里提信号」这一步没退化。
 *
 * 跑法：npm run test:knowledge
 * 不连数据库、不调模型。重点挡这几类回归：
 *   - 客户地址 Plot A-26 / Km. 323 被当成型号（第一版缺口榜第一条就是 a-26）；
 *   - IP67 / ISO9001 被当成型号；
 *   - 订单号、长数字串被当成型号；
 *   - 客户把话拆成几条发，只看最后一条导致推荐跑偏；
 *   - 诈骗/系统通知消息被算成知识缺口。
 */
import {
  extractSignals,
  guessLanguage,
  inboundContext,
  isClosingMessage,
  isPlaceholderMessage,
  looksLikeModel,
  looksLikeSpam
} from "./auto-reply-service.js";
import type { WhatsAppMessage } from "./types.js";

const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
const check = (name: string, fn: () => boolean | string) => {
  try {
    const result = fn();
    checks.push(result === true ? { name, ok: true } : { name, ok: false, detail: typeof result === "string" ? result : "未通过" });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
};

const modelsOf = (text: string) => extractSignals(text).models;
const wordsOf = (text: string) => extractSignals(text).words;

const at = (text: string, token: string) => looksLikeModel(token, text.toLowerCase(), text.toLowerCase().indexOf(token.toLowerCase()));

check("型号：IM2000B 认出来", () => modelsOf("we plan to use IM2000B on the conveyor").includes("im2000b"));
check("型号：TR700-D0G 认出来", () => modelsOf("please quote TR700-D0G").includes("tr700-d0g"));
check("型号：TVB-5 只有一位数字也要认", () => modelsOf("do you have TVB-5?").includes("tvb-5"));
check("型号：HV200 认出来", () => modelsOf("the HV200 is contact type").includes("hv200"));

check("噪音：Plot A-26 不算型号", () => !at("Plot A-26, Street-2, Hail Industrial City", "a-26"));
check("噪音：Street-2 不算型号", () => !at("Plot A-26, Street-2", "street-2"));
check("噪音：IP67 不算型号", () => !at("protection class IP67 for the sensor", "ip67"));
check("噪音：ISO9001 不算型号", () => !at("we are ISO9001 certified", "iso9001"));
check("噪音：长数字串不算型号", () => !at("order c60176339040 confirmed", "c60176339040"));
check("噪音：Km. 323 不算型号", () => !at("Adress: Km. 323.5 Carretera Mexico", "km-323"));

check("话题词：不带数字（避免和型号重复计一次）", () => !wordsOf("IM2000B for corn").includes("im2000b"));
check("话题词：kevin / dear 这类称呼被排除", () => {
  const words = wordsOf("hi dear kevin, what is the accuracy?");
  return !words.includes("kevin") && !words.includes("dear") && !words.includes("what");
});
check("话题词：正常词保留", () => {
  const words = wordsOf("corn moisture on the conveyor");
  return words.includes("corn") && words.includes("moisture") && words.includes("conveyor");
});

check("占位符：[图片] 认成附件", () => isPlaceholderMessage("[图片]") && isPlaceholderMessage("[image]"));
check("占位符：正文不算附件", () => !isPlaceholderMessage("Flakes"));

check("诈骗消息：异地登录通知被识别", () => looksLikeSpam("系统检测到您的账号近期存在异常行为，为保护您的隐私安全，请点击链接验证"));
check("诈骗消息：正常询盘不误判", () => !looksLikeSpam("Can you measure moisture of corn on the conveyor?"));

const msg = (direction: "inbound" | "outbound", content: string, minute: number): WhatsAppMessage => ({
  id: `m${minute}${direction}`,
  customerId: "c1",
  direction,
  content,
  contentTranslated: "",
  mediaUrl: "",
  status: "received",
  waMessageId: "",
  createdAt: new Date(2026, 11, 10, 10, minute).toISOString()
});

check("上下文：取最近几条客户消息，跳过附件和我方发言", () => {
  const context = inboundContext([
    msg("inbound", "we need a moisture meter", 1),
    msg("outbound", "sure, which material?", 2),
    msg("inbound", "Flakes", 3),
    msg("inbound", "[图片]", 4),
    msg("inbound", "accuracy 0.5% is fine", 5)
  ]);
  return /Flakes/.test(context) && /0\.5%/.test(context) && !/which material/.test(context) && !/\[图片\]/.test(context);
});
check("上下文：客户一句话拆成多条时，前几条不会被丢掉", () => {
  const context = inboundContext([
    msg("inbound", "IM2000B", 1),
    msg("inbound", "corn 14%", 2),
    msg("inbound", "need english manual", 3)
  ], 3);
  return /IM2000B/.test(context) && /corn/.test(context) && /manual/.test(context);
});

check("客户只发 [图片] 不判成中文", () => guessLanguage("[图片]") === "英语（或客户上一句用的语言）");
check("[图片] + 英文混排不判中文", () => guessLanguage("[图片] Like baby food") === "英语（或客户上一句用的语言）");
check("英文正文判成英语", () => guessLanguage("Like baby food, flakes") === "英语（或客户上一句用的语言）");
check("西语问价判成西班牙语", () => guessLanguage("¿Cuál es el precio del medidor?") === "西班牙语");
check("中文仍判成中文", () => guessLanguage("这个多少钱") === "中文");
check("葡语 medidor em linha 不判成西语", () => guessLanguage("Medidor em linha") === "葡萄牙语");
check("葡语 umidade 判成葡萄牙语", () => guessLanguage("preciso medir umidade") === "葡萄牙语");
check("西语 medidor de humedad 仍是西班牙语", () => guessLanguage("medidor de humedad en línea") === "西班牙语");

check("收尾：Ok, thanks 判为收尾", () => isClosingMessage("Ok, thanks") === true);
check("收尾：thanks Bro 判为收尾", () => isClosingMessage("thanks Bro") === true);
check("收尾：ok thank you 判为收尾", () => isClosingMessage("ok thank you") === true);
check("收尾：带问题的 ok 不算收尾", () => isClosingMessage("ok, but what is the price?") === false);
check("收尾：Hi 不算收尾", () => isClosingMessage("Hi") === false);
check("收尾：长句致谢带新需求不算收尾", () => isClosingMessage("thanks, please send the manual to my email") === false);

check("诈骗消息被识别", () => looksLikeSpam("WhatsApp安全中心提示：由于您的账号长期使用VPN导致账号异常，请点击链接验证") === true);
check("诈骗消息：异体字「帐号」也要识别", () => looksLikeSpam("[附件] WhatsApp安全中心提示：由于您的帐号长期使用【VPN网路IP跳转频繁】导致您的帐号出现异常，请在 24 小时内点击链接验证") === true);
check("正常询价不当成诈骗", () => looksLikeSpam("please quote IM2000, we need 2 units, can you verify the accuracy") === false);

const failed = checks.filter((row) => !row.ok);
for (const row of checks) console.log(`${row.ok ? "✓" : "✗"} ${row.name}${row.ok ? "" : ` —— ${row.detail || ""}`}`);
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
if (failed.length) process.exit(1);
