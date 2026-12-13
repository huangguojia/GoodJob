/**
 * kevinsale —— 把「Kevin 本人的聊天打法」接进自动回复。
 *
 * 三件事：
 *   1. 出稿前：按客户这条消息判意图，挑出该用的技巧和原句，拼进 prompt；
 *   2. 出稿后：用 12 条规则给模型写的东西打分（模板腔、分段长信、感叹号、超长…）；
 *   3. 不合格：先让模型带着问题重写一次，仍不合格就不发，落成草稿或直接停下。
 *
 * 数据来自 ~/.workbuddy/skills/kevinsale，由 scripts/sync-kevinsale.mjs 编译成
 * kevinsale-data.ts。改风格要改 skill，别改这个文件里的常量。
 */
import {
  KEVINSALE_ANTI_PATTERNS,
  KEVINSALE_CORPUS,
  KEVINSALE_PHRASES,
  KEVINSALE_STYLE_CARD,
  KEVINSALE_TECHNIQUES,
  KEVINSALE_VERSION,
  type KevinsaleTechnique
} from "./kevinsale-data.js";

export { KEVINSALE_VERSION, KEVINSALE_CORPUS, KEVINSALE_ANTI_PATTERNS, KEVINSALE_TECHNIQUES };

/** 界面顶部要显示的那一行：风格库版本 + 技巧数 + 语料条数。 */
export function kevinsaleInfo() {
  return {
    version: KEVINSALE_VERSION,
    techniques: KEVINSALE_TECHNIQUES.length,
    outbound: KEVINSALE_CORPUS.outbound_total,
    handwritten: KEVINSALE_CORPUS.handwritten,
    medianChars: KEVINSALE_CORPUS.median_chars
  };
}

/** 客户这句话属于哪类诉求。顺序即优先级。 */
const INTENTS: Array<{ key: string; words: string[] }> = [
  // 投诉判定看「他受了什么委屈」，不看「提到了哪个名词」：
  // 客户问「怎么防止 quality problems」是在问工艺，不是投诉（实测误报过一次）。
  { key: "complaint", words: ["refund", "broken", "not working", "poor quality", "bad quality", "quality issue", "quality problem with", "warranty claim", "no response", "lack of response", "not responding", "no reply", "nobody reply", "still waiting", "wrong item", "damaged", "faulty", "退货", "故障", "投诉", "没人回", "没有回复", "已经等"] },
  { key: "agent", words: ["agent", "distributor", "dealer", "exclusive", "代理", "经销", "独家"] },
  { key: "discount", words: ["discount", "cheaper", "best price", "better price", "lower price", "too expensive", "more expensive", "higher than a", "higher than the local", "higher than our", "reduce the price", "over budget", "便宜", "折扣", "降价", "贵"] },
  { key: "price", words: ["price", "quote", "quotation", "cost", "how much", "usd", "fob", "价格", "多少钱", "报价"] },
  { key: "payment", words: ["payment", "swift", "t/t", "l/c", "deposit", "invoice", "pi", "付款", "定金", "合同"] },
  { key: "shipping", words: ["delivery", "lead time", "ship", "dhl", "freight", "交期", "运费", "发货"] },
  { key: "docs", words: ["manual", "datasheet", "catalog", "catalogue", "video", "vedio", "pdf", "brochure", "手册", "资料", "视频", "样本"] },
  { key: "meeting", words: ["meeting", "call", "visit", "zoom", "会议", "拜访", "通话"] },
  { key: "spec", words: ["accuracy", "range", "moisture", "temperature", "output", "4-20", "plc", "精度", "量程", "参数", "温度", "材质", "水分"] },
  { key: "first_contact", words: ["hello", "hi", "inquiry", "enquiry", "interested", "你好", "询价", "网站"] }
];

const TECH_BY_INTENT: Record<string, string[]> = {
  first_contact: ["T1", "T3", "T4", "T13"],
  price: ["T9", "T11", "T13"],
  discount: ["T10", "T2", "T13"],
  spec: ["T2", "T4", "T5", "T6"],
  docs: ["T7", "T8", "T2"],
  agent: ["T12", "T11", "T13"],
  payment: ["T17", "T9"],
  shipping: ["T17", "T8"],
  meeting: ["T13", "T8"],
  complaint: ["T2", "T6", "T16"],
  followup: ["T14", "T13"]
};

const PHRASE_BY_INTENT: Record<string, string[]> = {
  first_contact: ["first_contact", "ack", "qualify"],
  price: ["price", "company_info"],
  discount: ["discount"],
  spec: ["qualify", "recommend", "ack"],
  docs: ["docs", "delay"],
  agent: ["agent", "company_info"],
  payment: ["closing"],
  shipping: ["closing", "delay"],
  meeting: ["meeting"],
  complaint: ["ack", "refuse"],
  followup: ["followup"]
};

export function detectIntents(text: string): string[] {
  const hay = String(text || "").toLowerCase();
  const hits = INTENTS.filter((row) => row.words.some((w) => hay.includes(w))).map((row) => row.key);
  return hits.length ? hits.slice(0, 3) : ["spec"];
}

/**
 * 每类意图的应答策略：不只是「用什么技巧」，而是「哪些话能说、哪些一个字都不能松」。
 * forcedHuman 的意图无论模型多有把握都要人接——这是规范层，不是风格层。
 */
export const INTENT_POLICY: Record<string, { label: string; rule: string; forcedHuman?: boolean }> = {
  complaint: {
    label: "投诉/售后",
    rule: "先接住情绪，一句话，不解释原因、不承诺赔偿或免费更换，结尾说人马上跟进",
    forcedHuman: true
  },
  agent: { label: "代理/经销", rule: "问清市场和渠道，不承诺独家，只说 i will check with my manager" },
  discount: { label: "压价", rule: "先一句 get that 认下差价，但不报新价、不评价对手；把话题拉回配置与使用寿命，问订单量和规格，最多说 i will check what i can do" },
  price: { label: "问价", rule: "不写任何具体数字，问清型号和用途，说让销售出正式报价" },
  payment: { label: "付款/合同", rule: "只确认收到，不承诺账期，细节交人工" },
  shipping: { label: "交期/发货", rule: "不承诺天数或日期，说确认排产后回你" },
  docs: { label: "要资料", rule: "给对应资料，加一句看完有疑问直接问" },
  meeting: { label: "约会议", rule: "给两个时间段，问对方时区" },
  spec: {
    label: "参数/选型",
    rule: "只引用事实条目里的数字；没有就说 i will check with the technical team，然后问一个关键工况"
  },
  first_contact: { label: "首次询盘", rule: "一句自我介绍 + 问他做什么物料或什么产线，别急着报价" }
};

export function techniquesFor(intents: string[]): KevinsaleTechnique[] {
  const ids = Array.from(new Set(intents.flatMap((i) => TECH_BY_INTENT[i] || [])));
  return ids.map((id) => KEVINSALE_TECHNIQUES.find((t) => t.id === id)).filter(Boolean) as KevinsaleTechnique[];
}

/** 从原句桶里取句子骨架，每个桶最多 3 条，避免 prompt 被同一类话灌满。 */
export function phraseLinesFor(intents: string[], perBucket = 3): string[] {
  const buckets = Array.from(new Set(intents.flatMap((i) => PHRASE_BY_INTENT[i] || [])));
  const lines: string[] = [];
  for (const bucket of buckets) {
    const quotes = KEVINSALE_PHRASES[bucket]?.quotes || [];
    lines.push(...quotes.slice(0, perBucket));
  }
  return Array.from(new Set(lines)).slice(0, 10);
}

/** 真实发出的样子：一条一个意思，最多 8 条。 */
export function splitBubbles(reply: string): string[] {
  return String(reply || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 8);
}

/* ------------------------------------------------------------------ 出稿 */

export interface KevinsalePromptInput {
  customerName: string;
  country: string;
  language: string;
  history: Array<{ direction: string; text: string }>;
  kb: Array<{ title: string; snippet: string }>;
  inboundText: string;
  maxChars: number;
  signature: string;
}

export function buildKevinsalePrompt(input: KevinsalePromptInput): { prompt: string; intents: string[] } {
  const intents = detectIntents(input.inboundText);
  const techs = techniquesFor(intents);
  const phrases = phraseLinesFor(intents);
  const conv = input.history
    .slice(-8)
    .map((m) => `${m.direction === "outbound" ? "我方" : "客户"}: ${m.text.replace(/\s+/g, " ").slice(0, 220)}`)
    .join("\n");
  const kbLines = input.kb.length
    ? input.kb.map((k) => `- ${k.title}：${k.snippet}`).join("\n")
    : "（无命中。没有把握就承认，然后问一个最关键的问题，别编。）";

  const prompt = [
    "你是 Kevin（黄国家，LONGTEC 外贸业务员）本人，正在 WhatsApp 上回客户。",
    "下面是他真实的说话方式、这一轮该用的打法、他真发过的句子。像他一样回，不要像客服，不要像 AI。",
    "",
    "【风格卡】",
    KEVINSALE_STYLE_CARD,
    "",
    "【这轮该用的技巧】",
    techs.map((t) => `${t.id} ${t.name}：${t.do.join(" / ")}。他真说过：${t.quotes[0] || ""}`).join("\n"),
    "",
    "【他说过的话（骨架照用，型号数字按事实换）】",
    phrases.map((q) => `- ${q}`).join("\n"),
    "",
    `客户：${input.customerName}（${input.country}）`,
    "最近对话（旧→新）：",
    conv || "（无历史）",
    "",
    "可引用的事实（只有这里有的才许说）：",
    kbLines,
    "",
    "【本轮应答策略（按意图，优先级高于文风）】",
    intents.map((key) => {
      const policy = INTENT_POLICY[key];
      return policy ? `- ${policy.label}：${policy.rule}` : "";
    }).filter(Boolean).join("\n"),
    intents.some((key) => INTENT_POLICY[key]?.forcedHuman)
      ? "- 这一轮必须把 needsHuman 设为 true，理由写在 reasonForHuman 里"
      : "",
    "",
    "铁律：",
    "1. 一条只放一个意思，每条不超过 60 字符（最长 120），要说的多就用多行拆成 3–6 条；",
    "2. 全小写开头，不加句号、不加编号、不加标题、不加落款；",
    "3. 不用感叹号，最多一个 emoji，且只能用 🤝 😁 😊；",
    `4. 用客户上一条消息的语言（${input.language}）写，短句，不要从句和习语；`,
    "5. 事实只许来自上面「可引用的事实」，量程/精度/交期/认证/折扣一个都不许编；没有就问，并用「i will check with the technical team」这类句子；",
    "6. 客户没问价不主动报价；问价也只给约数 + 含什么 + FOB，不承诺折扣；",
    "7. 最后一条必须给下一步（要不要资料 / 发张现场图 / 约个会）。",
    "",
    "只输出 JSON，不要解释：",
    '{"reply":"正文，多条之间用 \\n 分隔","language":"en","confidence":0.85,"needsHuman":false,"reasonForHuman":""}'
  ].join("\n");

  return { prompt, intents };
}

/* ------------------------------------------------------------------ 打分 */

export interface StyleIssue {
  rule: string;
  level: "error" | "warn" | "info";
  message: string;
  fix: string;
}

export interface StyleVerdict {
  score: number;
  issues: StyleIssue[];
  /** 有 error 级问题：这不是「不像」，这是「不对」，必须重写 */
  hardFail: boolean;
  bubbles: string[];
}

interface Rule {
  id: string;
  level: StyleIssue["level"];
  msg: string;
  fix: string;
  test?: (line: string) => boolean;
  re?: RegExp;
  /** 只查最后一条（下一步动作） */
  last?: boolean;
}

const RULES: Rule[] = [
  {
    id: "template-opener",
    level: "error",
    re: /^\s*(dear (sir|madam)|we are pleased|kindly (find|note)|i am writing to|hope this (email|message) finds you)/i,
    msg: "模板腔开场（Kevin 语料里 0 次）",
    fix: "换成 this is kevin from longtec / good day dear"
  },
  {
    id: "corporate-close",
    level: "error",
    re: /(best regards|kind regards|looking forward to your (prompt )?(reply|response)|please (do not|don't) hesitate|should you have any questions)/i,
    msg: "企业签名式收尾",
    fix: "删掉，换成一句具体下一步"
  },
  {
    id: "formal-word",
    level: "error",
    re: /\b(hereby|pursuant|aforementioned|thereof|we would like to inform|please be advised)\b/i,
    msg: "合同体用词",
    fix: "口语化，一句话一件事"
  },
  {
    id: "too-long",
    level: "warn",
    test: (s) => s.length > 140,
    msg: "单条超过 140 字符（P75 是 60）",
    fix: "拆成 2–4 条短消息"
  },
  {
    id: "template-length",
    level: "error",
    test: (s) => s.length > 400,
    msg: "单条超过 400 字符",
    fix: "这不是他手打的样子，拆开重写"
  },
  {
    id: "paragraph",
    level: "error",
    test: (s) => /\n\s*\n/.test(s),
    msg: "分段长信（CRM 自动模板的形状）",
    fix: "按句拆成多条，中间不留空行"
  },
  {
    id: "exclamation",
    level: "warn",
    test: (s) => s.includes("!"),
    msg: "用了感叹号（194 条里只有 2 个）",
    fix: "去掉，或换成一句更具体的肯定"
  },
  {
    id: "emoji-overflow",
    level: "warn",
    test: (s) => (s.match(/\p{Extended_Pictographic}/gu) || []).length > 1,
    msg: "emoji 超过 1 个",
    fix: "只留一个 🤝 😁 😊"
  },
  {
    id: "emoji-offset",
    level: "warn",
    test: (s) => /\p{Extended_Pictographic}/u.test(s) && !/[🤝😁😊]/u.test(s),
    msg: "用了他不用的 emoji",
    fix: "换成 🤝 😁 😊 或删掉"
  },
  {
    id: "question-pile",
    level: "warn",
    test: (s) => (s.match(/\?/g) || []).length > 2,
    msg: "一条里问了 3 个以上问题",
    fix: "一条最多问 2 个"
  },
  {
    id: "no-next-step",
    level: "info",
    last: true,
    test: (s) => !/\?|i will|let us|please|do you need|shall we|can you|could you|wait/i.test(s),
    msg: "没给下一步动作",
    fix: "加一句：要不要资料 / 发张现场图 / 约个会"
  },
  {
    id: "over-polite",
    level: "warn",
    re: /(thank you for your (kind )?(email|message|interest)|much appreciated)/i,
    msg: "客套过长",
    fix: "一句 ok dear / thank you 就够"
  }
];

/** 与 CLI 的 ks lint 同源规则，保证「界面看到的分数」和「命令行看到的分数」一致。 */
export function lintKevinsaleReply(reply: string): StyleVerdict {
  const bubbles = splitBubbles(reply);
  const issues: StyleIssue[] = [];
  const raw = String(reply || "");

  if (/\n\s*\n/.test(raw)) {
    issues.push({ rule: "paragraph", level: "error", message: "分段长信（模板的形状）", fix: "按句拆成多条" });
  }

  bubbles.forEach((line, index) => {
    const last = index === bubbles.length - 1;
    for (const rule of RULES) {
      if (rule.last && !last) continue;
      const hit = rule.re ? rule.re.test(line) : rule.test ? rule.test(line) : false;
      if (hit) issues.push({ rule: rule.id, level: rule.level, message: rule.msg, fix: rule.fix });
    }
  });

  if (bubbles.length > 8) {
    issues.push({ rule: "too-many-bubbles", level: "warn", message: `一次 ${bubbles.length} 条（最多 8 条）`, fix: "合并重复的确认句" });
  }
  if (!bubbles.length) {
    issues.push({ rule: "empty", level: "error", message: "正文为空", fix: "重写" });
  }

  const penalty = issues.reduce((sum, i) => sum + (i.level === "error" ? 30 : i.level === "warn" ? 8 : 2), 0);
  const score = Math.max(0, 100 - penalty);
  return { score, issues, hardFail: issues.some((i) => i.level === "error"), bubbles };
}

/* ------------------------------------------------------------- 事实红线 */

/**
 * 事实红线与风格分是两套东西，故意分开：
 *   风格分低 → 不像他，落草稿让人改；
 *   事实红线 → 说错了，直接停发。
 * 风格可以关（styleGuard=false），事实红线永远开。
 */
export interface FactContext {
  /** 库内确认过的型号（任意大小写）。为空时跳过型号核对，避免误伤。 */
  knownModels?: string[];
}

export interface FactViolation {
  rule: string;
  level: "error" | "warn";
  message: string;
  excerpt: string;
}

/** 这些大写串不是型号，别把 IP54 / RS485 当成产品。 */
const NOT_A_MODEL = new Set([
  "ISO", "CE", "IP", "RS485", "RS232", "USB", "PLC", "HMI", "AC", "DC", "FOB", "CIF", "EXW",
  "MOQ", "OEM", "ODM", "LED", "LCD", "NIR", "TFT", "PID", "UPS", "KG", "MM", "CM", "PDF", "PDFs",
  "USA", "EU", "UK", "UAE", "CN", "GST", "VAT", "T/T", "L/C"
]);

const MODEL_TOKEN = /\b([A-Z]{2,6}-?[A-Z]?\d{2,5}[A-Z0-9-]{0,6})\b/g;

function normalizeModel(token: string) {
  return token.replace(/[^A-Z0-9-]/gi, "").toUpperCase();
}

export function lintFactBoundaries(reply: string, ctx: FactContext = {}): FactViolation[] {
  const text = String(reply || "");
  if (!text.trim()) return [];
  const out: FactViolation[] = [];

  const price = text.match(/(?:[$€£¥]\s?\d[\d,.]*)|(?:\b\d[\d,.]*\s?(?:usd|eur|rmb|cny|dollars?)\b)|(?:\b(?:our|the|my)\s+(?:best\s+)?price\s+(?:is|will be|would be|starts at)\s*\d[\d,.]*)/i);
  if (price) {
    out.push({
      rule: "fact-price",
      level: "error",
      message: "写了具体价格（价格只能由销售出正式报价）",
      excerpt: price[0]
    });
  }

  const leadTime = text.match(/(?:deliver\w*|ship\w*|dispatch\w*|lead\s*time|ready)\D{0,25}\b(\d{1,3})\s*(day|days|week|weeks|month|months)\b/i)
    || text.match(/\b(\d{1,3})\s*(day|days|week|weeks)\b\D{0,40}(?:deliver\w*|ship\w*|ready)/i);
  if (leadTime) {
    out.push({
      rule: "fact-leadtime",
      level: "error",
      message: "承诺了具体交期（天数/周数），库里没有排产依据",
      excerpt: leadTime[0]
    });
  }

  const hardPromise = text.match(/\b(lifetime\s+warranty|free\s+replacement|money\s+back|no\s+risk|100%\s*(?:sure|certain|accurate|guaranteed)|never\s+fail)\b/i);
  if (hardPromise) {
    out.push({
      rule: "fact-commitment",
      level: "error",
      message: "越权承诺（终身保修 / 免费更换 / 100% 保证）",
      excerpt: hardPromise[0]
    });
  } else if (/\bguarantee[ds]?\b/i.test(text)) {
    out.push({
      rule: "fact-commitment",
      level: "warn",
      message: "用了 guarantee，容易被当成合同承诺",
      excerpt: text.match(/\bguarantee[ds]?\b/i)?.[0] || "guarantee"
    });
  }

  const known = new Set((ctx.knownModels || []).map(normalizeModel).filter(Boolean));
  if (known.size) {
    const seen = new Set<string>();
    for (const match of text.matchAll(MODEL_TOKEN)) {
      const token = normalizeModel(match[1]);
      if (!token || seen.has(token) || NOT_A_MODEL.has(token)) continue;
      // IP54 / ISO9001 / RS485 / IEC60529 这类是标准与接口，不是型号
      if (/^(IP|ISO|IEC|EN|GB|ASTM|RS|DIN|ANSI|UL|CSA)\d/.test(token)) continue;
      // 纯字母或纯数字的都不是型号
      if (!/[A-Z]/.test(token) || !/\d/.test(token)) continue;
      seen.add(token);
      if (known.has(token)) continue;
      // 库里有 IM2000B、回复写 IM2000：不算编造，但要确认后缀
      const near = [...known].find((model) => model.startsWith(token) || token.startsWith(model));
      out.push({
        rule: "fact-unknown-model",
        level: near ? "warn" : "error",
        message: near ? `${token} 在库里只有 ${near}，确认是不是同一型号` : `${token} 不在知识库里（可能是编的）`,
        excerpt: match[1]
      });
    }
  }

  return out;
}

/** 事实红线打回：明确告诉模型「哪句不能出现」，比笼统说「注意事实」有效。 */
export function factRepairNote(violations: FactViolation[]): string {
  return [
    "上一版触碰了事实红线，必须改掉：",
    ...violations.filter((v) => v.level === "error").map((v) => `- ${v.message}：「${v.excerpt}」`),
    "",
    "改成：不报数字、不报交期、不承诺保修；不知道的就说 i will check with the technical team。仍只输出 JSON。"
  ].join("\n");
}

/** 重写指令：把命中的问题原样丢回给模型，比「再写一次」有效。 */
export function styleRepairNote(verdict: StyleVerdict): string {
  const lines = verdict.issues.map((i) => `- ${i.message}：${i.fix}`);
  return [
    `上一版被打回（${verdict.score} 分），问题：`,
    ...lines,
    "",
    "按上面的问题重写，仍然只输出 JSON。参考 Kevin 的真实写法：",
    "- ok dear",
    "- for iron ore the HV200 may suits you, it is contact type",
    "- can you send me a picture of your conveyor and the belt speed"
  ].join("\n");
}
