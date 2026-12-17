// ---------------------------------------------------------------------------
// 加价口径 + DDP 报价（客户池 · 米欧试点）
//
// 业务来源：试点客户的 DeepSeek 报价助手里有一份 rules.json，键名
// `clearance_markup_by_product`，按品名给「清关费」加价（USD/柜），`_default` 兜底。
// 他在对话里说「这个产品 +2000」，助手就把规则写进去固化。
//
// 这里把那份规则搬进 CRM，并且**由代码确定性地套用**：
//   - 不交给模型算。模型可以帮忙填输入，但「加多少」只由这里的纯函数决定；
//   - 每一行都写明命中了哪条口径、为什么命中（精确 / 包含 / 默认 / 未设置），
//     报价单上就能看到「清关 3400 + 2000（螺纹条）」这样的来源，出错时能追溯。
//
// 全部是纯函数：单测直接喂规则数组，不连库。
// ---------------------------------------------------------------------------

export type MarkupFeeType = "clearance" | "delivery" | "ocean";
export type MarkupMatchBy = "customer" | "product" | "customerType" | "carrier";

export const MARKUP_FEE_TYPES: MarkupFeeType[] = ["clearance", "delivery", "ocean"];
export const MARKUP_MATCH_BY: MarkupMatchBy[] = ["customer", "product", "customerType", "carrier"];

/**
 * 维度优先级（丁总原话：「可以根据不同的客人、不同的品名进行不同维度的加价」）：
 * 指定客户 > 品名 > 客户类型 > 船司。同一费用类型里，**第一个有命中的维度**说了算，
 * 这样给某个老客户单独定的口径一定压过通用的品名口径，结果可预期。
 */
export const MATCH_PRIORITY: MarkupMatchBy[] = ["customer", "product", "customerType", "carrier"];

export const MARKUP_FEE_LABELS: Record<MarkupFeeType, string> = {
  clearance: "清关",
  delivery: "送仓",
  ocean: "海运"
};

export const MARKUP_MATCH_LABELS: Record<MarkupMatchBy, string> = {
  customer: "客户",
  product: "品名",
  customerType: "客户类型",
  carrier: "船司"
};

/** 每类费用默认按什么匹配：清关按品名、送仓按客户类型、海运按船司 */
export const DEFAULT_MATCH_BY: Record<MarkupFeeType, MarkupMatchBy> = {
  clearance: "product",
  delivery: "customerType",
  ocean: "carrier"
};

export interface MarkupRule {
  id: string;
  teamId: string;
  feeType: MarkupFeeType;
  matchBy: MarkupMatchBy;
  /** 匹配关键字（品名 / 客户类型 / 船司）；默认口径为空串 */
  keyword: string;
  /** 默认口径：同一费用类型下没有关键字命中时使用 */
  isDefault: boolean;
  /** 加价金额（整数或两位小数） */
  amount: number;
  currency: string;
  /** 计价单位：目前只有「每柜」 */
  unit: "per_container";
  note: string;
  /** manual / rules.json / espocrm */
  source: string;
  /** 外部来源 id（EspoCRM 导入用于去重），例如 espocrm:CMarkupRule:xxx */
  externalRef: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MarkupRuleInput {
  feeType?: MarkupFeeType;
  matchBy?: MarkupMatchBy;
  keyword?: string;
  isDefault?: boolean;
  amount?: number;
  currency?: string;
  note?: string;
  source?: string;
  externalRef?: string;
}

/** 关键字归一：全角转半角、去空白、转小写。「WPC 围栏」「ＷＰＣ围栏」「wpc围栏」视为同一个 */
export function normalizeKeyword(value: unknown) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, "")
    .toLowerCase();
}

export function roundMoney(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export class MarkupRuleError extends Error {
  constructor(readonly code: "MARKUP_INVALID" | "MARKUP_DUPLICATE" | "MARKUP_NOT_FOUND", message: string, readonly status = 400) {
    super(message);
    this.name = "MarkupRuleError";
  }
}

/** 新建 / 编辑共用的归一：编辑时未提交的字段保留原值 */
export function normalizeMarkupRuleInput(input: MarkupRuleInput, existing?: MarkupRule) {
  const feeType = (input.feeType ?? existing?.feeType ?? "clearance") as MarkupFeeType;
  if (!MARKUP_FEE_TYPES.includes(feeType)) throw new MarkupRuleError("MARKUP_INVALID", "费用类型无效");
  const matchBy = (input.matchBy ?? existing?.matchBy ?? DEFAULT_MATCH_BY[feeType]) as MarkupMatchBy;
  if (!MARKUP_MATCH_BY.includes(matchBy)) throw new MarkupRuleError("MARKUP_INVALID", "匹配方式无效");
  const isDefault = Boolean(input.isDefault ?? existing?.isDefault ?? false);
  const keyword = isDefault ? "" : String(input.keyword ?? existing?.keyword ?? "").trim().slice(0, 120);
  if (!isDefault && !keyword) throw new MarkupRuleError("MARKUP_INVALID", "请填写品名（或勾选「默认口径」）");
  const amount = roundMoney(Number(input.amount ?? existing?.amount ?? NaN));
  if (!Number.isFinite(Number(input.amount ?? existing?.amount)) || amount < 0 || amount > 1_000_000) {
    throw new MarkupRuleError("MARKUP_INVALID", "加价金额须为 0 到 1000000 之间的数字");
  }
  return {
    feeType,
    matchBy,
    keyword,
    isDefault,
    amount,
    currency: String(input.currency ?? existing?.currency ?? "USD").trim().toUpperCase().slice(0, 8) || "USD",
    unit: "per_container" as const,
    note: String(input.note ?? existing?.note ?? "").trim().slice(0, 500),
    source: String(input.source ?? existing?.source ?? "manual").trim().slice(0, 40) || "manual",
    externalRef: String(input.externalRef ?? existing?.externalRef ?? "").trim().slice(0, 200)
  };
}

/** 同一团队、同一费用类型、同一匹配方式下，关键字唯一；默认口径每个费用类型只有一条 */
export function markupRuleIdentity(rule: Pick<MarkupRule, "teamId" | "feeType" | "matchBy" | "keyword" | "isDefault">) {
  return rule.isDefault
    ? `${rule.teamId}|${rule.feeType}|*default*`
    : `${rule.teamId}|${rule.feeType}|${rule.matchBy}|${normalizeKeyword(rule.keyword)}`;
}

export function findConflictingRule(rules: MarkupRule[], candidate: Pick<MarkupRule, "teamId" | "feeType" | "matchBy" | "keyword" | "isDefault">, excludeId = "") {
  const identity = markupRuleIdentity(candidate);
  return rules.find((rule) => rule.id !== excludeId && markupRuleIdentity(rule) === identity) || null;
}

// ---------------------------------------------------------------------------
// 匹配
// ---------------------------------------------------------------------------

export type MarkupMatchKind = "exact" | "contains" | "default" | "none";

export interface MarkupMatch {
  feeType: MarkupFeeType;
  matchBy: MarkupMatchBy;
  /** 拿来匹配的值（品名 / 客户类型 / 船司） */
  subject: string;
  kind: MarkupMatchKind;
  amount: number;
  currency: string;
  rule: Pick<MarkupRule, "id" | "keyword" | "isDefault" | "amount" | "source"> | null;
  /** 同时命中的其它口径（混装品名时有用），按金额从高到低 */
  alsoMatched: Array<Pick<MarkupRule, "id" | "keyword" | "amount">>;
  /** 人话说明：「品名“螺纹条”精确命中口径“螺纹条”：+2000」 */
  reason: string;
}

function ruleRef(rule: MarkupRule) {
  return { id: rule.id, keyword: rule.keyword, isDefault: rule.isDefault, amount: rule.amount, source: rule.source };
}

export type MarkupSubjects = Partial<Record<MarkupMatchBy, string>>;

function describeSubjects(subjects: MarkupSubjects) {
  return MATCH_PRIORITY
    .map((matchBy) => [matchBy, String(subjects[matchBy] ?? "").trim()] as const)
    .filter(([, value]) => value)
    .map(([matchBy, value]) => `${MARKUP_MATCH_LABELS[matchBy]}「${value}」`)
    .join("、");
}

/**
 * 确定性匹配，顺序固定：
 *  1. 按维度优先级（客户 > 品名 > 客户类型 > 船司）逐个维度找，第一个有命中的维度说了算；
 *  2. 维度内先看精确命中（归一后相等），再看包含命中（「铝合金汽车轮毂」包含「汽车轮毂」）。
 *     命中多条时取**金额最高**的一条 —— 混装一柜按贵的报，宁可多报不少报；
 *     金额相同再取关键字最长（更具体），再按 id 排，保证每次结果一样；
 *  3. 都没命中：用该费用类型的默认口径；
 *  4. 连默认口径都没有：加价 0，并明说「没有口径」，不悄悄当 0 用。
 */
export function matchMarkup(rules: MarkupRule[], feeType: MarkupFeeType, subjectsInput: MarkupSubjects | string): MarkupMatch {
  const subjects: MarkupSubjects = typeof subjectsInput === "string"
    ? { [DEFAULT_MATCH_BY[feeType]]: subjectsInput }
    : subjectsInput;
  const label = MARKUP_FEE_LABELS[feeType];
  const pool = rules.filter((rule) => rule.feeType === feeType);
  const defaultRule = pool.find((rule) => rule.isDefault) || null;
  const order = (a: MarkupRule, b: MarkupRule) =>
    b.amount - a.amount
    || normalizeKeyword(b.keyword).length - normalizeKeyword(a.keyword).length
    || a.id.localeCompare(b.id);

  for (const matchBy of MATCH_PRIORITY) {
    const subject = String(subjects[matchBy] ?? "").trim();
    const normalized = normalizeKeyword(subject);
    if (!normalized) continue;
    const subjectLabel = MARKUP_MATCH_LABELS[matchBy];
    const keyed = pool.filter((rule) => !rule.isDefault && rule.matchBy === matchBy && normalizeKeyword(rule.keyword));
    const exact = keyed.filter((rule) => normalizeKeyword(rule.keyword) === normalized).sort(order);
    if (exact.length) {
      const rule = exact[0];
      return {
        feeType, matchBy, subject, kind: "exact", amount: rule.amount, currency: rule.currency,
        rule: ruleRef(rule), alsoMatched: [],
        reason: `${subjectLabel}「${subject}」精确命中${label}口径「${rule.keyword}」：+${rule.amount}`
      };
    }
    const contains = keyed.filter((rule) => normalized.includes(normalizeKeyword(rule.keyword))).sort(order);
    if (contains.length) {
      const rule = contains[0];
      const others = contains.slice(1).map((item) => ({ id: item.id, keyword: item.keyword, amount: item.amount }));
      const tail = others.length
        ? `（同时命中 ${others.map((item) => `「${item.keyword}」+${item.amount}`).join("、")}，取金额最高的一条）`
        : "";
      return {
        feeType, matchBy, subject, kind: "contains", amount: rule.amount, currency: rule.currency,
        rule: ruleRef(rule), alsoMatched: others,
        reason: `${subjectLabel}「${subject}」包含${label}口径「${rule.keyword}」：+${rule.amount}${tail}`
      };
    }
  }
  const primary = DEFAULT_MATCH_BY[feeType];
  const primarySubject = String(subjects[primary] ?? "").trim();
  if (defaultRule) {
    return {
      feeType, matchBy: primary, subject: primarySubject, kind: "default", amount: defaultRule.amount, currency: defaultRule.currency,
      rule: ruleRef(defaultRule), alsoMatched: [],
      reason: primarySubject
        ? `${MARKUP_MATCH_LABELS[primary]}「${primarySubject}」没有专门的${label}口径，按默认口径：+${defaultRule.amount}`
        : `没有命中任何${label}口径，按${label}默认口径：+${defaultRule.amount}`
    };
  }
  return {
    feeType, matchBy: primary, subject: primarySubject, kind: "none", amount: 0, currency: "USD",
    rule: null, alsoMatched: [],
    // 有口径但一条都没命中，和「根本没设口径」是两回事：前者要点名拿什么去匹配的，方便人判断是不是漏配
    reason: pool.length
      ? `${describeSubjects(subjects) || "本单"}没有命中任何${label}口径（也没有默认口径），${label}不加价`
      : `没有设置${label}加价口径（也没有默认口径），${label}不加价`
  };
}

// ---------------------------------------------------------------------------
// rules.json 导入
// ---------------------------------------------------------------------------

export interface ImportedMarkupRule {
  feeType: MarkupFeeType;
  matchBy: MarkupMatchBy;
  keyword: string;
  isDefault: boolean;
  amount: number;
}

/**
 * 解析 DeepSeek 助手的 rules.json。接受两种形状：
 *  - 整份文件：{ "clearance_markup_by_product": { "汽车轮毂": 2000, ..., "_default": 600 }, ... }
 *  - 只有那一段：{ "汽车轮毂": 2000, ..., "_default": 600 }
 * 值必须是数字（或纯数字字符串）；其它键原样忽略并在 skipped 里说明。
 */
export function parseClearanceMarkupRules(json: unknown): { rules: ImportedMarkupRule[]; skipped: string[] } {
  let root: unknown = json;
  if (typeof root === "string") {
    try {
      root = JSON.parse(root);
    } catch {
      throw new MarkupRuleError("MARKUP_INVALID", "rules.json 不是合法的 JSON");
    }
  }
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new MarkupRuleError("MARKUP_INVALID", "rules.json 顶层必须是对象");
  }
  const obj = root as Record<string, unknown>;
  const section = obj.clearance_markup_by_product && typeof obj.clearance_markup_by_product === "object"
    ? obj.clearance_markup_by_product as Record<string, unknown>
    : obj;
  const rules: ImportedMarkupRule[] = [];
  const skipped: string[] = [];
  for (const [key, value] of Object.entries(section)) {
    if (key === "clearance_markup_by_product") continue;
    const amount = typeof value === "number" ? value : /^\s*\d+(\.\d+)?\s*$/u.test(String(value)) ? Number(value) : NaN;
    if (!Number.isFinite(amount) || amount < 0) {
      skipped.push(`${key}：值不是数字，已跳过`);
      continue;
    }
    if (amount > 1_000_000) {
      skipped.push(`${key}：金额超过 1000000，已跳过`);
      continue;
    }
    const isDefault = key.trim() === "_default";
    rules.push({
      feeType: "clearance",
      matchBy: "product",
      // 与手动维护同一上限（normalizeMarkupRuleInput 也截到 120 字）
      keyword: isDefault ? "" : key.trim().slice(0, 120),
      isDefault,
      amount: roundMoney(amount)
    });
  }
  if (!rules.length) throw new MarkupRuleError("MARKUP_INVALID", "没有找到可导入的加价口径（clearance_markup_by_product）");
  return { rules, skipped };
}

/** 反向导出成 rules.json 的那一段，便于和 DeepSeek 助手互相同步 */
export function exportClearanceMarkupRules(rules: MarkupRule[]) {
  const out: Record<string, number> = {};
  for (const rule of rules.filter((item) => item.feeType === "clearance" && !item.isDefault && item.matchBy === "product")) {
    out[rule.keyword] = rule.amount;
  }
  const fallback = rules.find((item) => item.feeType === "clearance" && item.isDefault);
  if (fallback) out._default = fallback.amount;
  return { clearance_markup_by_product: out };
}

// ---------------------------------------------------------------------------
// DDP 报价（美国双清 DDP 门到门）
// ---------------------------------------------------------------------------

export const CONTAINER_TYPES = ["20GP", "40GP", "40HQ", "45HQ"] as const;
export type ContainerType = typeof CONTAINER_TYPES[number];

export interface DdpAccessorials {
  /** 车架：每天 */
  chassisPerDay?: number;
  /** 预提 */
  prepull?: number;
  /** 堆存：每天 */
  storagePerDay?: number;
  /** 等待：每小时（通常 2 小时免费） */
  waitingPerHour?: number;
  /** 车架分离 */
  chassisSplit?: number;
}

export interface DdpQuoteInput {
  customerId?: string;
  customerName?: string;
  /** 直客 / 同行：送仓加价按它匹配 */
  customerType?: string;
  product: string;
  hsCode?: string;
  declaredValue?: number;
  declaredCurrency?: string;
  containerType: string;
  destinationAddress?: string;
  port?: string;
  /** 船司：海运加价按它匹配（如「万海」不加价） */
  carrier?: string;
  /** 清关 + 关税全包 成本价 */
  clearanceCost: number;
  /** 送仓 成本价 */
  deliveryCost: number;
  /** 海运费 成本价 */
  oceanCost: number;
  accessorials?: DdpAccessorials;
  remark?: string;
}

export interface DdpQuoteLine {
  feeType: MarkupFeeType;
  label: string;
  cost: number;
  markup: number;
  sell: number;
  match: MarkupMatch;
}

export interface DdpQuoteResult {
  currency: string;
  containerType: string;
  lines: DdpQuoteLine[];
  totalCost: number;
  totalSell: number;
  grossProfit: number;
  /** 毛利率 = 毛利 / 报价，百分比两位小数 */
  grossMarginPct: number;
  /** 杂费只列明、实报实销，不进总价 */
  accessorialNotes: string[];
  /** 「清关 3400+2000(螺纹条) | 送仓 2700+200(同行) | 海运 6400 → 14700/20GP；成本 12500，毛利 2200，14.97%」 */
  summary: string;
  /** 套用的口径快照（报价存档后口径再改，也能看出当时按什么算的） */
  appliedRules: Array<{ feeType: MarkupFeeType; ruleId: string; keyword: string; isDefault: boolean; amount: number; kind: MarkupMatchKind }>;
}

function money(value: unknown, field: string) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) throw new MarkupRuleError("MARKUP_INVALID", `${field}须为非负数字`);
  return roundMoney(number);
}

function fmt(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

export function computeDdpQuote(input: DdpQuoteInput, rules: MarkupRule[]): DdpQuoteResult {
  const product = String(input.product || "").trim();
  if (!product) throw new MarkupRuleError("MARKUP_INVALID", "请填写品名");
  const containerType = String(input.containerType || "").trim().toUpperCase();
  if (!containerType) throw new MarkupRuleError("MARKUP_INVALID", "请选择柜型");
  const costs: Record<MarkupFeeType, number> = {
    clearance: money(input.clearanceCost, "清关+关税全包价"),
    delivery: money(input.deliveryCost, "送仓价"),
    ocean: money(input.oceanCost, "海运费")
  };
  const subjects: MarkupSubjects = {
    customer: String(input.customerName || "").trim(),
    product,
    customerType: String(input.customerType || "").trim(),
    carrier: String(input.carrier || "").trim()
  };
  const lines: DdpQuoteLine[] = MARKUP_FEE_TYPES.map((feeType) => {
    const match = matchMarkup(rules, feeType, subjects);
    const cost = costs[feeType];
    return {
      feeType,
      label: MARKUP_FEE_LABELS[feeType],
      cost,
      markup: match.amount,
      sell: roundMoney(cost + match.amount),
      match
    };
  });
  const totalCost = roundMoney(lines.reduce((sum, line) => sum + line.cost, 0));
  const totalSell = roundMoney(lines.reduce((sum, line) => sum + line.sell, 0));
  const grossProfit = roundMoney(totalSell - totalCost);
  const grossMarginPct = totalSell > 0 ? Math.round((grossProfit / totalSell) * 10000) / 100 : 0;

  const acc = input.accessorials || {};
  const accessorialNotes: string[] = [];
  if (acc.chassisPerDay) accessorialNotes.push(`车架 ${fmt(money(acc.chassisPerDay, "车架费"))}/天`);
  if (acc.prepull) accessorialNotes.push(`预提 ${fmt(money(acc.prepull, "预提费"))}`);
  if (acc.storagePerDay) accessorialNotes.push(`堆存 ${fmt(money(acc.storagePerDay, "堆存费"))}/天`);
  if (acc.waitingPerHour) accessorialNotes.push(`等待 ${fmt(money(acc.waitingPerHour, "等待费"))}/小时`);
  if (acc.chassisSplit) accessorialNotes.push(`车架分离 ${fmt(money(acc.chassisSplit, "车架分离费"))}`);

  const part = (line: DdpQuoteLine) => {
    if (!line.cost && !line.markup) return "";
    const tag = line.match.rule ? (line.match.rule.isDefault ? "默认" : line.match.rule.keyword) : "";
    return line.markup
      ? `${line.label} ${fmt(line.cost)}+${fmt(line.markup)}${tag ? `(${tag})` : ""}`
      : `${line.label} ${fmt(line.cost)}`;
  };
  const summary = `${lines.map(part).filter(Boolean).join(" | ")} → ${fmt(totalSell)}/${containerType}；成本 ${fmt(totalCost)}，毛利 ${fmt(grossProfit)}，${grossMarginPct.toFixed(2)}%`;

  return {
    currency: "USD",
    containerType,
    lines,
    totalCost,
    totalSell,
    grossProfit,
    grossMarginPct,
    accessorialNotes,
    summary,
    appliedRules: lines
      .filter((line) => line.match.rule)
      .map((line) => ({
        feeType: line.feeType,
        ruleId: line.match.rule!.id,
        keyword: line.match.rule!.keyword,
        isDefault: line.match.rule!.isDefault,
        amount: line.match.amount,
        kind: line.match.kind
      }))
  };
}
