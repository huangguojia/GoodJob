/**
 * 销售阶段判断 + 人工接入判定。
 *
 * 自动回复的价值不在「每条都回」，而在**该回的自动回、不该回的立刻交给人**。
 * 所以每一轮在真正生成回复之前，先回答两个问题：
 *   1. 这个客户现在处在哪个阶段？（新询盘 / 跟进中 / 谈判议价 / 已成交 / 丢单 / 无档案）
 *   2. 这条消息能不能由 AI 自动处理，还是必须由人来接？（转人工）
 *
 * 这里刻意做成**纯函数**、不碰数据库/网络：
 *   - 输入是已经取到的 CRM 摘要 + 客户这次说的话，输出是结构化结论；
 *   - 规则一目了然、可单测，不会因为某个 I/O 抖动而误判阶段。
 * 真正取 CRM 数据在调用方（auto-chat-service）里做。
 */

export type SalesStage =
  | "new_inquiry" // 新询盘 / 首次接触：可自动回（介绍、问需求、发资料）
  | "contacted" // 已联系 / 跟进中：可自动回（常规答疑）
  | "negotiating" // 谈判 / 议价：默认转人工（价格让步不是 AI 该拍的板）
  | "won" // 已成交 / 客户：常规答疑可回，投诉售后转人工
  | "lost" // 丢单：不自动回，由人判断要不要挽回
  | "unknown"; // 有来文但无 CRM 档案：按新询盘保守处理

export interface StageSignals {
  /** CRM 是否存在匹配到这条会话的客户档案。 */
  hasCrmRecord: boolean;
  /** customers.stage，例如「询盘 / 已联系 / 成交 / 丢单」。 */
  customerStage?: string;
  /** customers.lifecycle_status，open / won。 */
  lifecycleStatus?: string;
  /** deals.stage，例如「已联系 / 成交 / 丢单」。 */
  pipelineStage?: string;
  activeDealCount?: number;
  wonDealCount?: number;
  /** 客户分级 A/B/C，仅作旁证，不单独决定阶段。 */
  grade?: string;
  /** 客户最新一条来文（用于识别议价、售后、要人工等信号）。 */
  inboundText: string;
}

export interface StageAssessment {
  stage: SalesStage;
  /** 给人看的中文阶段名，直接写进草稿的 reason / 界面徽章。 */
  label: string;
  /** 为什么判成这个阶段：一句话，便于业务员核对，不写黑箱。 */
  reason: string;
}

const STAGE_LABELS: Record<SalesStage, string> = {
  new_inquiry: "新询盘",
  contacted: "跟进中",
  negotiating: "谈判议价",
  won: "已成交",
  lost: "丢单",
  unknown: "无档案"
};

/** 议价信号：出现这些词，即便 CRM 还停在「询盘」，也应视为进入谈判。 */
const NEGOTIATION_HINTS =
  /(discount|cheaper|best price|lowest price|lower price|price down|reduce the price|special price|final price|rebate|coupon|议价|便宜|最低价|最低多少|再降|优惠|打折|能不能少|降价|让价|底价|给个实价)/iu;

/** 已成交/客户信号。 */
const WON_HINTS = /(成交|已下单|已付款|订单已|合作中|老客户|\bwon\b|\bcustomer\b)/iu;
/** 丢单信号。 */
const LOST_HINTS = /(丢单|放弃|不合作了|已选别家|选中其他|\blost\b)/iu;

function norm(value: string | undefined): string {
  return String(value ?? "").trim();
}

/**
 * 判断当前销售阶段。规则优先级从「最确定的证据」排到「最弱的兜底」：
 *   无档案 → 新询盘；
 *   来文已明显议价 → 谈判（覆盖 CRM 的旧阶段，因为客户已经往前走了）；
 *   CRM 明确成交/丢单 → 照 CRM；
 *   其余按 CRM stage 关键字落到 跟进中 / 新询盘 / 无档案。
 */
export function classifySalesStage(signals: StageSignals): StageAssessment {
  const text = norm(signals.inboundText);
  const stage = norm(signals.customerStage);
  const lifecycle = norm(signals.lifecycleStatus).toLowerCase();
  const pipeline = norm(signals.pipelineStage);

  if (!signals.hasCrmRecord) {
    return { stage: "new_inquiry", label: STAGE_LABELS.new_inquiry, reason: "CRM 里还没有这个客户的档案，按首次接触处理" };
  }

  // 议价信号最强：客户在砍价，说明已经在谈，哪怕 CRM 还没改阶段。
  if (NEGOTIATION_HINTS.test(text)) {
    return { stage: "negotiating", label: STAGE_LABELS.negotiating, reason: "客户这句话在议价/要底价，已进入谈判阶段" };
  }

  if (lifecycle === "won" || WON_HINTS.test(stage) || WON_HINTS.test(pipeline)) {
    return { stage: "won", label: STAGE_LABELS.won, reason: `CRM 标记为成交/客户（stage=${stage || pipeline || "—"}）` };
  }
  if (LOST_HINTS.test(stage) || LOST_HINTS.test(pipeline)) {
    return { stage: "lost", label: STAGE_LABELS.lost, reason: `CRM 标记为丢单（stage=${stage || pipeline || "—"}）` };
  }
  // 有成交过的历史单据，也按「客户」对待。
  if ((signals.wonDealCount ?? 0) > 0) {
    return { stage: "won", label: STAGE_LABELS.won, reason: `该客户有 ${signals.wonDealCount} 笔成交记录` };
  }
  if (/(已联系|跟进|contacted|following|in.?progress|报价)/iu.test(stage) || (signals.activeDealCount ?? 0) > 0) {
    return { stage: "contacted", label: STAGE_LABELS.contacted, reason: `CRM 显示已进入跟进（stage=${stage || "—"}）` };
  }
  if (/(询盘|新线索|new|lead|inquiry|inquiry)/iu.test(stage)) {
    return { stage: "new_inquiry", label: STAGE_LABELS.new_inquiry, reason: `CRM 显示为新询盘（stage=${stage}）` };
  }
  // 有档案但阶段字段没写清楚：保守当作跟进中，常规问题仍可自动回。
  return { stage: "contacted", label: STAGE_LABELS.contacted, reason: "客户档案存在但阶段未明确，按跟进中处理" };
}

export interface HandoffOptions {
  /** 用户在设置里维护的升级关键词（命中即转人工）。 */
  escalateKeywords: string[];
  /** 带币种的金额达到这个数就转人工（大单不交给 AI 自动拍）。<=0 关闭。 */
  amountThreshold: number;
  /**
   * 允许 AI 自动处理的阶段。没列进来的阶段一律转人工。
   * 默认只放行「新询盘 / 跟进中」，谈判、成交售后、丢单都交给人。
   */
  autoReplyStages?: SalesStage[];
}

export interface HandoffAssessment {
  needsHuman: boolean;
  /** 需要人工时的原因（拼成一句），不需要时为空串。 */
  reason: string;
}

/** 明确要求真人/转人工的说法。 */
const HUMAN_REQUEST =
  /(转人工|人工客服|要人工|找你们(经理|负责人|老板|销售|主管)|人工服务|不是机器人|你是(机器人|真人|ai|bot)|真实的人|real person|speak to (a )?(human|person|manager|supervisor|representative|agent)|are you (a )?(robot|bot|ai)|not a bot|human please|talk to (a )?(human|person))/iu;

export const DEFAULT_AUTO_REPLY_STAGES: SalesStage[] = ["new_inquiry", "contacted"];

/** 带币种的金额里超过阈值的最大值；没有带币种的金额就返回 0（避免把「50 units」当金额）。 */
function maxCurrencyAmount(text: string): number {
  const matches = String(text ?? "").matchAll(
    /(?:USD|EUR|CNY|RMB|\$|￥|€)\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s?(元|人民币|块)/giu
  );
  let max = 0;
  for (const match of matches) {
    const raw = match[1] ?? match[2] ?? "";
    const value = Number(raw.replace(/,/gu, ""));
    if (Number.isFinite(value) && value > max) max = value;
  }
  return max;
}

/**
 * 判断这条消息要不要转人工。任一硬信号命中就转：
 *   1. 命中升级关键词（投诉/退款/法律…）
 *   2. 客户明确要求真人 / 怀疑是机器人
 *   3. 当前阶段不在「允许自动」的白名单里（谈判/成交售后/丢单）
 *   4. 客户报了带币种的大额（>= 阈值）
 * 返回的是「需要人工 + 一句原因」，调用方据此决定 skip 还是只留草稿。
 */
export function assessHandoff(
  signals: StageSignals,
  stage: StageAssessment,
  options: HandoffOptions
): HandoffAssessment {
  const text = norm(signals.inboundText);
  const lower = text.toLowerCase();

  const hitKeyword = options.escalateKeywords
    .map((keyword) => norm(keyword))
    .filter(Boolean)
    .find((keyword) => lower.includes(keyword.toLowerCase()));
  if (hitKeyword) {
    return { needsHuman: true, reason: `命中升级关键词「${hitKeyword}」，已交给人工处理` };
  }

  if (HUMAN_REQUEST.test(text)) {
    return { needsHuman: true, reason: "客户要求真人 / 对自动回复有疑问，已转人工" };
  }

  const allowed = options.autoReplyStages ?? DEFAULT_AUTO_REPLY_STAGES;
  if (!allowed.includes(stage.stage)) {
    return { needsHuman: true, reason: `当前处于「${stage.label}」阶段，按策略交由人工跟进` };
  }

  if (options.amountThreshold > 0) {
    const amount = maxCurrencyAmount(text);
    if (amount >= options.amountThreshold) {
      return { needsHuman: true, reason: `客户提到金额 ${amount}，超过自动处理上限 ${options.amountThreshold}，转人工确认` };
    }
  }

  return { needsHuman: false, reason: "" };
}

/** 阶段名，供调用方写日志/草稿文案。 */
export function stageLabel(stage: SalesStage): string {
  return STAGE_LABELS[stage];
}
