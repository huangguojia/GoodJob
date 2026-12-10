/**
 * 竞品 9 维情报分析、AI 客户 8 类痛点识别与 6 类危险预警引擎。
 */
import type { Competitor, Customer, CustomerActivity, Deal, ProblemItem, TradeDocument, WhatsAppMessage } from "./types.js";

export interface CompetitorNineDimItem {
  key: string;
  dimension: string;
  summary: string;
}

export interface CompetitorNineDimAnalysis {
  competitorId: string;
  company: string;
  dimensions: CompetitorNineDimItem[];
  negotiationPlaybook: {
    principles: string[];
    actionSteps: string[];
    sampleScript: string;
  };
  generatedAt: string;
}

export interface PainPointScore {
  id:
    | "price_sensitivity"
    | "quality_concern"
    | "brand_concern"
    | "roi_concern"
    | "after_sales_concern"
    | "tech_concern"
    | "procurement_concern"
    | "trust_concern";
  label: string;
  summary: string;
  score: number;
  matchedSignals: string[];
  recommendedCounter: string;
}

export interface CustomerPainPointAnalysis {
  targetLabel: string;
  competitorName: string;
  decisionStage: string;
  dataSources: {
    crmActivities: number;
    whatsappMessages: number;
    quotesAndDocs: number;
    problems: number;
    deals: number;
  };
  painPoints: PainPointScore[];
  topThreePainPoints: PainPointScore[];
  likelyCompetitorReasons: string[];
  topCompetitiveFactor: string;
  breakthroughPoint: string;
  recommendedProductsAndPricing: string[];
  negotiationScript: string;
  generatedAt: string;
}

export type CompetitorAlertType =
  | "A级高危"
  | "价格预警"
  | "产品预警"
  | "客户预警"
  | "丢单预警"
  | "数据预警";

export interface CompetitorAlert {
  id: string;
  competitorId: string;
  company: string;
  type: CompetitorAlertType;
  severity: "critical" | "high" | "medium" | "low";
  triggerDetail: string;
  suggestedAction: string;
  relatedCount?: number;
  updatedAt: string;
}

export function buildCompetitorNineDimAnalysis(competitor: Competitor): CompetitorNineDimAnalysis {
  const positioning = competitor.marketPositioning || "中端";
  const priceDesc = competitor.priceRange
    || (competitor.referencePrice ? `基准参考价 ${competitor.referencePrice.toLocaleString("en-US")}` : "待补充参考价区间");
  const priceDropPct = competitor.previousPrice && competitor.referencePrice && competitor.previousPrice > competitor.referencePrice
    ? Math.round(((competitor.previousPrice - competitor.referencePrice) / competitor.previousPrice) * 100)
    : 0;
  const priceCompetitiveness = priceDropPct >= 10
    ? `${priceDesc}（近期降价 ${priceDropPct}%，价格攻势强，需防止纯低价竞争）`
    : priceDropPct > 0
      ? `${priceDesc}（近期小幅下调 ${priceDropPct}%）`
      : priceDesc;

  const dimensions: CompetitorNineDimItem[] = [
    {
      key: "brandStrength",
      dimension: "品牌实力",
      summary: competitor.brandStrength || `${competitor.company}（${competitor.country || "海外/同业"}）在 ${competitor.segment || "当前赛道"} 具备一定区域知名度与老客户口碑。`
    },
    {
      key: "productStrength",
      dimension: "产品实力",
      summary: competitor.productStrength || `主推 ${competitor.competingProducts || "同类主力设备"}${competitor.latestModel ? `，最新型号 ${competitor.latestModel}` : ""}。`
    },
    {
      key: "priceCompetitiveness",
      dimension: "价格竞争力",
      summary: priceCompetitiveness
    },
    {
      key: "marketPositioning",
      dimension: "市场定位",
      summary: `${positioning}市场定位${competitor.segment ? ` · 聚焦 ${competitor.segment}` : ""}`
    },
    {
      key: "coreStrengths",
      dimension: "核心优势",
      summary: competitor.strengths || "尚未维护，建议结合客户反馈补充其核心卖点。"
    },
    {
      key: "coreWeaknesses",
      dimension: "核心劣势",
      summary: competitor.weaknesses || "尚未维护，建议重点核实其交付周期、核心件配置及本地售后响应。"
    },
    {
      key: "customerPainPoints",
      dimension: "客户痛点",
      summary: competitor.customerPainPoints || `客户倾向 ${competitor.company} 通常源于低裸价吸引、熟悉度或过往品牌印象。`
    },
    {
      key: "ourOpportunity",
      dimension: "我方机会",
      summary: competitor.ourOpportunity || (competitor.weaknesses
        ? `切入对方薄弱环节（${competitor.weaknesses.slice(0, 60)}），用配置透明度与总拥有成本（TCO）建立优势。`
        : "通过透明配置清单、更快交付与本地/远程售后保障建立差异化。")
    },
    {
      key: "ourStrategy",
      dimension: "应对方案",
      summary: competitor.ourStrategy || "先对齐技术配置表，再做核心部件与质保对比，最后算 3 年综合运营成本与 ROI。"
    }
  ];

  const principles = [
    "不直接贬低竞争对手，保持客观专业的顾问式立场。",
    "先核对两款设备的配置清单是否完全对等（避免拿高配比低配）。",
    "逐项对比核心部件（水泵/电机、电气元件、PLC 控制系统）、质保条款与售后响应机制。",
    "引导对比 3 年长期运营成本（能耗、故障停机损失、易损件更换频率），而非只看采购裸价。",
    "结合客户日产能与人工节省测算投资回报周期（ROI），用数据促单。"
  ];

  const actionSteps = [
    `向客户索要 ${competitor.company} 报价对应的配置单（电机品牌、PLC、质保期与含税/运费条款）。`,
    `发送我方「同口径配置对比表」与核心件实拍视频，突出 ${competitor.weaknesses ? `对方较弱的「${competitor.weaknesses.slice(0, 36)}」` : "我方稳定性与交付优势"}。`,
    "提供 12 个月运营成本 & ROI 测算表，必要时用备件礼包或分期/付款方式替代直接降价。"
  ];

  const sampleScript = `非常理解您同时在评估 ${competitor.company}，他们在行业内也很有经验。为了帮您做最客观的决策，建议我们先核对两份报价单的配置口径——特别是核心水泵/电气件品牌、控制系统版本、质保范围以及交期。很多客户最初只看设备裸价，但投产后真正拉开差距的是停机率、能耗和售后响应速度。如果您方便，我可以帮您做一份 3 年综合使用成本与回本周期（ROI）对比表，供您内部评审参考。`;

  return {
    competitorId: competitor.id,
    company: competitor.company,
    dimensions,
    negotiationPlaybook: { principles, actionSteps, sampleScript },
    generatedAt: new Date().toISOString()
  };
}

interface PainPointRule {
  id: PainPointScore["id"];
  label: string;
  summary: string;
  keywords: string[];
  counter: string;
}

const PAIN_POINT_RULES: PainPointRule[] = [
  {
    id: "price_sensitivity",
    label: "价格敏感",
    summary: "认为我方价格偏高，习惯与低价方案或竞品裸价直接比较",
    keywords: ["贵", "价格", "报价", "折扣", "降价", "便宜", "预算", "price", "expensive", "discount", "budget", "cheaper", "cost"],
    counter: "不直接降裸价；先核对配置口径，拆解核心件差异，用 3 年 TCO 运营成本与赠送备件/灵活账期化解。"
  },
  {
    id: "quality_concern",
    label: "质量顾虑",
    summary: "担心设备长期运行稳定性、故障率或良品率不达标",
    keywords: ["质量", "稳定", "故障", "耐用", "寿命", "精度", "认证", "ce", "iso", "quality", "stable", "defect", "reliable"],
    counter: "发送工厂满载试机视频、核心部件品牌清单、CE/ISO 认证及同行业老客户复购案例。"
  },
  {
    id: "brand_concern",
    label: "品牌顾虑",
    summary: "更信任国际大牌或当地熟悉品牌，对新供应商存在认知门槛",
    keywords: ["品牌", "知名", "大牌", "口碑", "欧洲品牌", "案例", "brand", "reputation", "famous", "reference"],
    counter: "客观肯定竞品品牌，同时展示我方出口国家数、同区域标杆客户案例及支持第三方验厂（SGS/TUV）。"
  },
  {
    id: "roi_concern",
    label: "投资顾虑",
    summary: "担心前期投入大、回本周期长或产能利用率不足",
    keywords: ["回本", "投资", "回报", "roi", "产能", "利润", "成本", "payback", "return", "profit", "efficiency"],
    counter: "按客户日产量与人工成本输出 12–18 个月 ROI 回本测算表，并可提供模块化先小后大升级方案。"
  },
  {
    id: "after_sales_concern",
    label: "售后顾虑",
    summary: "担心跨国采购后当地无法维修、备件等待久或技术响应慢",
    keywords: ["售后", "维修", "保修", "质保", "备件", "配件", "本地", "服务", "warranty", "service", "repair", "spare", "support"],
    counter: "明确 24 小时远程视频诊断 + 48 小时备件国际快递 + 随箱易损件包 + 质保条款写进合同。"
  },
  {
    id: "tech_concern",
    label: "技术顾虑",
    summary: "担心设备操作复杂、换型耗时或本地工人难以掌握",
    keywords: ["技术", "操作", "培训", "安装", "调试", "复杂", "换型", "手册", "training", "install", "manual", "operate", "plc"],
    counter: "强调多语言 HMI 傻瓜式操作界面、免工具快速换型视频，并附带免费线上/现场调试培训。"
  },
  {
    id: "procurement_concern",
    label: "采购顾虑",
    summary: "担心交期延误、海运破损、清关单证不全或装柜效率低",
    keywords: ["交期", "发货", "运输", "海运", "船期", "清关", "包装", "木箱", "lead time", "delivery", "shipping", "customs", "delay"],
    counter: "给出明确排产节点表、免熏蒸木箱加固图、整套清关单证样本（PI/CI/PL/COO/唛头）及装柜方案。"
  },
  {
    id: "trust_concern",
    label: "合作顾虑",
    summary: "担心首次跨国合作资金安全、供应商履约可靠性或付款风险",
    keywords: ["信任", "可靠", "风险", "付款", "信用证", "定金", "验厂", "合同", "trust", "reliable", "payment", "lc", "deposit", "audit"],
    counter: "支持视频连线实时看厂、提供营业执照与历史提单脱敏件、支持 LC / 分阶段验货付款降低风险。"
  }
];

export function analyzeCustomerPainPoints(input: {
  customer?: Customer;
  deal?: Deal;
  competitor?: Competitor;
  activities: CustomerActivity[];
  whatsappMessages: WhatsAppMessage[];
  tradeDocuments: TradeDocument[];
  problems: ProblemItem[];
  deals: Deal[];
  extraContext?: string;
}): CustomerPainPointAnalysis {
  const corpusParts: string[] = [];
  if (input.extraContext) corpusParts.push(input.extraContext);
  if (input.customer) {
    corpusParts.push(input.customer.company, input.customer.nextReminder || "", input.customer.stage || "");
  }
  if (input.deal) {
    corpusParts.push(input.deal.title, input.deal.stage, input.deal.nextAction || "", input.deal.lostReason || "");
  }
  if (input.competitor) {
    corpusParts.push(
      input.competitor.company,
      input.competitor.strengths || "",
      input.competitor.weaknesses || "",
      input.competitor.customerPainPoints || "",
      input.competitor.priceRange || ""
    );
  }
  for (const act of input.activities) corpusParts.push(act.content || "", act.nextReminder || "");
  for (const msg of input.whatsappMessages) corpusParts.push(msg.content || "", msg.contentTranslated || "");
  for (const doc of input.tradeDocuments) corpusParts.push(doc.title || "", doc.notes || "", doc.paymentTerm || "");
  for (const prob of input.problems) corpusParts.push(prob.title || "", prob.rootCause || "", prob.solution || "");
  for (const deal of input.deals) corpusParts.push(deal.lostReason || "", deal.nextAction || "");

  const fullText = corpusParts.join(" \n ").toLowerCase();

  const painPoints: PainPointScore[] = PAIN_POINT_RULES.map((rule) => {
    const matched = rule.keywords.filter((kw) => fullText.includes(kw.toLowerCase()));
    let score = matched.length ? Math.min(96, 38 + matched.length * 16) : 18;
    // 结合真实业务上下文做结构化加权
    if (rule.id === "price_sensitivity" && (input.tradeDocuments.length > 0 || (input.competitor?.previousPrice && input.competitor?.referencePrice && input.competitor.referencePrice < input.competitor.previousPrice))) {
      score = Math.min(98, score + 14);
    }
    if (rule.id === "brand_concern" && input.competitor?.marketPositioning === "高端") {
      score = Math.min(95, score + 14);
    }
    if (rule.id === "trust_concern" && input.deals.filter((d) => d.stage === "成交").length === 0) {
      score = Math.min(90, score + 10);
    }
    if (rule.id === "after_sales_concern" && input.problems.length > 0) {
      score = Math.min(95, score + 15);
    }
    return {
      id: rule.id,
      label: rule.label,
      summary: rule.summary,
      score,
      matchedSignals: matched.slice(0, 5),
      recommendedCounter: rule.counter
    };
  }).sort((a, b) => b.score - a.score);

  const topThreePainPoints = painPoints.slice(0, 3);
  const stage = input.deal?.stage || input.deals[0]?.stage || "方案评估";
  const decisionStageMap: Record<string, string> = {
    询盘: "需求初探期（重点建立专业信任与配置认知）",
    已联系: "方案沟通期（重点挖掘核心痛点与使用场景）",
    已报价: "比价评估期（极易与竞品直接对比，需拉齐配置口径）",
    样品: "技术验证期（重点验证设备稳定性与操作便捷度）",
    谈判: "临门决策期（重点打消售后/交期/付款顾虑并算 ROI）",
    成交: "已成交复购期（重点做好售后交付与转介绍）",
    丢单: "丢单复盘期（重点复盘竞品优势与后续挽回窗口）"
  };

  const competitorName = input.competitor?.company || "同类竞争品牌";
  const likelyCompetitorReasons = [
    topThreePainPoints[0] ? `核心顾虑集中在「${topThreePainPoints[0].label}」（权重 ${topThreePainPoints[0].score} 分）` : "对价格与配置价值尚未完全对齐",
    input.competitor?.strengths ? `${competitorName} 在「${input.competitor.strengths.slice(0, 50)}」上有先发印象` : "竞品在当地已有认知度或报出了更低裸价",
    topThreePainPoints[1] ? `同时伴随「${topThreePainPoints[1].label}」，使客户倾向保守选择` : "首次合作尚未建立充分的履约信任"
  ];

  const topCompetitiveFactor = `${topThreePainPoints[0]?.label || "综合性价比"} + ${topThreePainPoints[1]?.label || "配置与售后保障"}`;
  const breakthroughPoint = topThreePainPoints[0]?.recommendedCounter || "通过配置透明化 + 3 年综合运营成本测算打破纯价格竞争。";
  const recommendedProductsAndPricing = [
    `主推配置：按客户真实产能推荐「主力稳定型号」+ 关键易损件随箱备件包`,
    `价格策略：守住设备基准价，用「配置对比表 + ROI 测算 + 灵活付款/免费培训」替代直接降价`,
    `资料组合：随报价附带知识库中的产品优势说明、实拍试机视频及同区域成功案例`
  ];

  const targetLabel = input.customer?.company || input.deal?.title || input.competitor?.company || "当前客户分析";
  const negotiationScript = `针对「${targetLabel}」，客户最核心的 3 大顾虑是【${topThreePainPoints.map((p) => p.label).join("、")}】。建议话术：\n“非常理解您在评估 ${competitorName} 时的关注点。我们不建议只看裸机报价，可以先帮您把两套方案的核心配置（电机/电气/控制系统）与质保条款拉齐在同一口径；同时针对您最在意的${topThreePainPoints[0]?.label || "成本与稳定性"}，我这边整理了一份 3 年综合运营成本与回本周期测算，并附带工厂实拍视频与 24 小时远程售后承诺，您看我们安排 15 分钟视频逐项核对一下？”`;

  return {
    targetLabel,
    competitorName,
    decisionStage: decisionStageMap[stage] || `${stage}（需要针对性推进）`,
    dataSources: {
      crmActivities: input.activities.length,
      whatsappMessages: input.whatsappMessages.length,
      quotesAndDocs: input.tradeDocuments.length,
      problems: input.problems.length,
      deals: input.deals.length
    },
    painPoints,
    topThreePainPoints,
    likelyCompetitorReasons,
    topCompetitiveFactor,
    breakthroughPoint,
    recommendedProductsAndPricing,
    negotiationScript,
    generatedAt: new Date().toISOString()
  };
}

export function evaluateCompetitorAlerts(input: {
  competitors: Competitor[];
  deals: Deal[];
  customerActivities: CustomerActivity[];
  now?: Date;
}): {
  summary: { total: number; highRisk: number; byType: Record<CompetitorAlertType, number> };
  alerts: CompetitorAlert[];
} {
  const nowMs = (input.now || new Date()).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const alerts: CompetitorAlert[] = [];

  for (const comp of input.competitors) {
    const companyKey = comp.company.trim().toLowerCase();
    const prevPrice = Number(comp.previousPrice || 0);
    const currPrice = Number(comp.referencePrice || 0);
    const priceUpdatedMs = comp.priceUpdatedAt ? Date.parse(comp.priceUpdatedAt) : 0;

    // 1. A级高危：竞品价格大幅下降（降幅 >= 10%）
    if (prevPrice > 0 && currPrice > 0 && currPrice < prevPrice) {
      const dropPct = Math.round(((prevPrice - currPrice) / prevPrice) * 1000) / 10;
      if (dropPct >= 10) {
        alerts.push({
          id: `alert_critical_price_${comp.id}`,
          competitorId: comp.id,
          company: comp.company,
          type: "A级高危",
          severity: "critical",
          triggerDetail: `基准报价由 ${prevPrice.toLocaleString("en-US")} 下调至 ${currPrice.toLocaleString("en-US")}（降幅 ${dropPct}%）`,
          suggestedAction: "立即分析价格策略，核实是否减配并准备 TCO/ROI 应对方案",
          updatedAt: comp.priceUpdatedAt || comp.updatedAt
        });
      } else if (!priceUpdatedMs || nowMs - priceUpdatedMs <= 30 * DAY_MS) {
        // 2. 价格预警：竞品近期更新报价（小幅变动）
        alerts.push({
          id: `alert_price_${comp.id}`,
          competitorId: comp.id,
          company: comp.company,
          type: "价格预警",
          severity: "high",
          triggerDetail: `报价近期更新为 ${currPrice.toLocaleString("en-US")}（较原价 ${prevPrice.toLocaleString("en-US")} 下调 ${dropPct}%）`,
          suggestedAction: "重新对比价格与配置口径，更新我方报价话术",
          updatedAt: comp.priceUpdatedAt || comp.updatedAt
        });
      }
    } else if (priceUpdatedMs && nowMs - priceUpdatedMs <= 30 * DAY_MS && currPrice > 0) {
      alerts.push({
        id: `alert_price_upd_${comp.id}`,
        competitorId: comp.id,
        company: comp.company,
        type: "价格预警",
        severity: "medium",
        triggerDetail: `近 30 天内更新最新报价为 ${currPrice.toLocaleString("en-US")}`,
        suggestedAction: "重新对比价格与条款差异",
        updatedAt: comp.priceUpdatedAt || comp.updatedAt
      });
    }

    // 3. 产品预警：竞品近 30 天发布新型号
    const modelAtMs = comp.latestModelAt ? Date.parse(comp.latestModelAt) : 0;
    if (comp.latestModel && (!modelAtMs || nowMs - modelAtMs <= 30 * DAY_MS)) {
      alerts.push({
        id: `alert_product_${comp.id}`,
        competitorId: comp.id,
        company: comp.company,
        type: "产品预警",
        severity: "high",
        triggerDetail: `记录新型号「${comp.latestModel}」`,
        suggestedAction: "更新产品参数对比表与优势话术",
        updatedAt: comp.latestModelAt || comp.updatedAt
      });
    }

    // 4. 客户预警：同一竞品频繁出现在商机/跟进中（>= 2 次）
    if (companyKey.length >= 2) {
      const matchedActiveDeals = input.deals.filter(
        (d) =>
          !d.archivedAt &&
          d.stage !== "丢单" &&
          `${d.title} ${d.nextAction || ""}`.toLowerCase().includes(companyKey)
      );
      const matchedActivities = input.customerActivities.filter((a) =>
        `${a.content || ""} ${a.nextReminder || ""}`.toLowerCase().includes(companyKey)
      );
      const activeMentions = matchedActiveDeals.length + matchedActivities.length;
      if (activeMentions >= 2) {
        alerts.push({
          id: `alert_customer_${comp.id}`,
          competitorId: comp.id,
          company: comp.company,
          type: "客户预警",
          severity: "high",
          triggerDetail: `在 ${matchedActiveDeals.length} 个活跃商机与 ${matchedActivities.length} 条跟进中被频繁提及`,
          suggestedAction: "加强相关客户跟进，主动发送配置与 ROI 对比",
          relatedCount: activeMentions,
          updatedAt: comp.updatedAt
        });
      }

      // 5. 丢单预警：多次因同一竞品丢单（>= 2 次）
      const lostToComp = input.deals.filter(
        (d) =>
          d.stage === "丢单" &&
          `${d.lostReason || ""} ${d.title} ${d.nextAction || ""}`.toLowerCase().includes(companyKey)
      );
      if (lostToComp.length >= 2) {
        alerts.push({
          id: `alert_lost_${comp.id}`,
          competitorId: comp.id,
          company: comp.company,
          type: "丢单预警",
          severity: "critical",
          triggerDetail: `累计已有 ${lostToComp.length} 笔商机因该竞品丢单`,
          suggestedAction: "立即组织复盘竞争原因，调整报价或产品组合策略",
          relatedCount: lostToComp.length,
          updatedAt: comp.updatedAt
        });
      }
    }

    // 6. 数据预警：竞品资料超过 90 天未更新
    const updatedMs = comp.updatedAt ? Date.parse(comp.updatedAt) : 0;
    if (updatedMs && nowMs - updatedMs > 90 * DAY_MS) {
      const staleDays = Math.floor((nowMs - updatedMs) / DAY_MS);
      alerts.push({
        id: `alert_stale_${comp.id}`,
        competitorId: comp.id,
        company: comp.company,
        type: "数据预警",
        severity: "low",
        triggerDetail: `竞品情报已 ${staleDays} 天未更新（超过 90 天阈值）`,
        suggestedAction: "重新核实竞品最新价格、型号与市场动态",
        updatedAt: comp.updatedAt
      });
    }
  }

  const severityOrder: Record<CompetitorAlert["severity"], number> = { critical: 0, high: 1, medium: 2, low: 3 };
  alerts.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  const byType: Record<CompetitorAlertType, number> = {
    "A级高危": 0,
    "价格预警": 0,
    "产品预警": 0,
    "客户预警": 0,
    "丢单预警": 0,
    "数据预警": 0
  };
  for (const alert of alerts) byType[alert.type] += 1;

  return {
    summary: {
      total: alerts.length,
      highRisk: alerts.filter((a) => a.severity === "critical" || a.severity === "high").length,
      byType
    },
    alerts
  };
}
