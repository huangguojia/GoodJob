// 市场分析/机会/贸易观测 schema 常量
const publicAgentJobSchema = {
  type: "object",
  required: [
    "id",
    "teamId",
    "ownerId",
    "jobType",
    "aggregateType",
    "aggregateId",
    "status",
    "attemptCount",
    "maxAttempts",
    "nextAttemptAt",
    "errorCode",
    "failureReason",
    "traceId",
    "createdAt"
  ],
  properties: {
    id: { type: "string" },
    teamId: { type: "string" },
    ownerId: { type: "string" },
    jobType: { type: "string" },
    aggregateType: { type: "string" },
    aggregateId: { type: "string" },
    parentJobId: { type: "string" },
    status: {
      type: "string",
      enum: [
        "queued",
        "running",
        "retry_scheduled",
        "succeeded",
        "failed",
        "cancelled",
        "dead_letter"
      ]
    },
    priority: { type: "integer" },
    policyVersion: { type: "string" },
    attemptCount: { type: "integer" },
    maxAttempts: { type: "integer" },
    nextAttemptAt: { type: "string" },
    errorCode: { type: "string" },
    failureReason: { type: "string" },
    traceId: { type: "string" },
    startedAt: { type: "string" },
    finishedAt: { type: "string" },
    createdAt: { type: "string" }
  },
  additionalProperties: false
};

const marketAnalysisMetadataProperties = {
  campaignContractMode: { type: "string", enum: ["compat_v1", "formal_v1"] },
  campaignScope: { type: "string", enum: ["owner"] },
  executionMode: { type: "string", enum: ["inline_single_instance_v1"] },
  retryMode: { type: "string", enum: ["manual"] },
  autoRetryScheduled: { type: "boolean", enum: [false] }
};

const marketAnalysisQuerySchema = {
  type: "object",
  required: [
    "reporterCodes",
    "partnerCodes",
    "flow",
    "hsVersion",
    "commodityCodes",
    "periods",
    "frequency",
    "limit"
  ],
  properties: {
    reporterCodes: { type: "array", items: { type: "string" } },
    partnerCodes: { type: "array", items: { type: "string" } },
    flow: { type: "string", enum: ["import", "export"] },
    hsVersion: { type: "string", enum: ["HS", "HS2017", "HS2022"] },
    commodityCodes: { type: "array", items: { type: "string" } },
    periods: { type: "array", items: { type: "string" } },
    frequency: { type: "string", enum: ["annual", "monthly"] },
    limit: { type: "integer", minimum: 1, maximum: 500 }
  },
  additionalProperties: false
};

const marketAnalysisObservationSchema = {
  type: "object",
  required: [
    "id",
    "providerId",
    "reporterCountry",
    "reporterCode",
    "partnerCountry",
    "partnerCode",
    "tradeFlow",
    "classification",
    "commodityCode",
    "commodityDescription",
    "period",
    "tradeValueUsd",
    "netWeightKg",
    "quantity",
    "quantityUnit",
    "isAggregate",
    "suppressed",
    "statusFlags",
    "adapterVersion",
    "sourceRevision",
    "observedAt"
  ],
  properties: {
    id: { type: "string" },
    providerId: { type: "string" },
    reporterCountry: { type: "string" },
    reporterCode: { type: "string" },
    partnerCountry: { type: "string" },
    partnerCode: { type: "string" },
    tradeFlow: { type: "string", enum: ["IMPORT", "EXPORT"] },
    classification: { type: "string" },
    commodityCode: { type: "string" },
    commodityDescription: { type: "string" },
    period: { type: "string" },
    tradeValueUsd: { type: "number", nullable: true },
    netWeightKg: { type: "number", nullable: true },
    quantity: { type: "number", nullable: true },
    quantityUnit: { type: "string", nullable: true },
    isAggregate: { type: "boolean" },
    suppressed: { type: "boolean" },
    statusFlags: { type: "array", items: { type: "string" } },
    adapterVersion: { type: "string" },
    sourceRevision: { type: "string", nullable: true },
    observedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const marketAnalysisResultSchema = {
  type: "object",
  nullable: true,
  required: [
    "resultScope",
    "providerId",
    "status",
    "cacheStatus",
    "rawCount",
    "validCount",
    "invalidCount",
    "duplicateCount",
    "createdCount",
    "updatedCount",
    "exhausted",
    "nextCursor",
    "warnings",
    "usage",
    "querySummary",
    "observations",
    "marketOpportunityCalculation"
  ],
  properties: {
    resultScope: {
      type: "string",
      enum: ["job_execution"],
      description: "所有计数均属于底层任务的那一次真实执行；幂等重放不会重新计算为本次 HTTP 请求的新增量。"
    },
    providerId: { type: "string" },
    status: { type: "string" },
    cacheStatus: { type: "string" },
    rawCount: { type: "integer" },
    validCount: { type: "integer" },
    invalidCount: { type: "integer" },
    duplicateCount: { type: "integer" },
    createdCount: {
      type: "integer",
      description: "底层任务执行时新建的市场观测记录数；幂等重放会返回同一数值，不表示再次写入。"
    },
    updatedCount: {
      type: "integer",
      description: "底层任务执行时匹配并覆盖写入的既有观测记录数，不代表官方源数据一定发生变化。"
    },
    exhausted: {
      type: "boolean",
      description: "Provider 是否确认结果已经完整耗尽；达到单页上限时不能据此判断完整。"
    },
    nextCursor: { type: "string", nullable: true },
    warnings: { type: "array", items: { type: "string" } },
    usage: { type: "object", additionalProperties: true },
    querySummary: marketAnalysisQuerySchema,
    observations: {
      type: "array",
      description: "本次底层任务实际持久化的安全观测明细，不包含团队、负责人、原始记录标识或载荷哈希。",
      items: marketAnalysisObservationSchema
    },
    marketOpportunityCalculation: {
      type: "object",
      nullable: true,
      required: [
        "batchId",
        "eventId",
        "datasetFingerprint",
        "policyVersion",
        "outcome",
        "reusedBatch"
      ],
      properties: {
        batchId: { type: "string" },
        eventId: { type: "string" },
        datasetFingerprint: {
          type: "string",
          pattern: "^[a-f0-9]{64}$",
          description: "用于判定事实数据集是否变化的服务端指纹。"
        },
        policyVersion: {
          type: "string",
          enum: ["market_opportunity_facts_v1"]
        },
        outcome: {
          type: "string",
          enum: ["metrics_ready", "partial", "insufficient_data"]
        },
        reusedBatch: {
          type: "boolean",
          description: "相同事实数据集和策略版本是否复用了既有不可变批次。"
        }
      },
      additionalProperties: false
    }
  },
  additionalProperties: false
};

export const marketAnalysisResponseSchema = {
  type: "object",
  required: [
    "duplicate",
    "campaignContractMode",
    "campaignScope",
    "executionMode",
    "retryMode",
    "autoRetryScheduled",
    "job",
    "result"
  ],
  properties: {
    duplicate: {
      type: "boolean",
      description: "true 表示本次 HTTP 请求解析到既有或并发共享的任务；不等同于“没有发生允许的任务重试”。"
    },
    ...marketAnalysisMetadataProperties,
    job: publicAgentJobSchema,
    result: marketAnalysisResultSchema
  },
  additionalProperties: false
};

export const marketAnalysisRequestErrorSchema = {
  type: "object",
  required: ["message", "errorCode"],
  properties: {
    message: { type: "string" },
    errorCode: { type: "string" },
    ...marketAnalysisMetadataProperties
  },
  additionalProperties: false
};

export const marketAnalysisProviderErrorSchema = {
  type: "object",
  required: [
    "message",
    "errorCode",
    "retryable",
    "retryAfterAt",
    "campaignContractMode",
    "campaignScope",
    "executionMode",
    "retryMode",
    "autoRetryScheduled",
    "job"
  ],
  properties: {
    message: { type: "string" },
    errorCode: { type: "string" },
    retryable: { type: "boolean" },
    retryAfterAt: { type: "string", format: "date-time", nullable: true },
    ...marketAnalysisMetadataProperties,
    job: publicAgentJobSchema
  },
  additionalProperties: false
};

const tradeObservationListFiltersSchema = {
  type: "object",
  required: [
    "providerId",
    "reporterCode",
    "partnerCode",
    "flow",
    "classification",
    "commodityCode",
    "periodType",
    "period",
    "periodFrom",
    "periodTo"
  ],
  properties: {
    providerId: { type: "string", nullable: true },
    reporterCode: { type: "string", nullable: true },
    partnerCode: { type: "string", nullable: true },
    flow: { type: "string", enum: ["import", "export"], nullable: true },
    classification: { type: "string", nullable: true },
    commodityCode: { type: "string", nullable: true },
    periodType: { type: "string", enum: ["annual", "monthly"], nullable: true },
    period: { type: "string", nullable: true },
    periodFrom: { type: "string", nullable: true },
    periodTo: { type: "string", nullable: true }
  },
  additionalProperties: false
};

const tradeObservationListItemSchema = {
  type: "object",
  required: [
    "id",
    "providerId",
    "reporterCountry",
    "reporterCode",
    "partnerCountry",
    "partnerCode",
    "tradeFlow",
    "classification",
    "commodityCode",
    "commodityDescription",
    "periodType",
    "period",
    "tradeValueUsd",
    "tradeValueState",
    "netWeightKg",
    "netWeightState",
    "quantity",
    "quantityUnit",
    "quantityState",
    "isAggregate",
    "suppressed",
    "statusFlags",
    "adapterVersion",
    "sourceRevision",
    "observedAt",
    "createdAt"
  ],
  properties: {
    id: { type: "string" },
    providerId: { type: "string" },
    reporterCountry: { type: "string" },
    reporterCode: { type: "string" },
    partnerCountry: { type: "string" },
    partnerCode: { type: "string" },
    tradeFlow: { type: "string", enum: ["IMPORT", "EXPORT"] },
    classification: { type: "string" },
    commodityCode: { type: "string" },
    commodityDescription: { type: "string" },
    periodType: { type: "string", enum: ["annual", "monthly", "unknown"] },
    period: {
      type: "string",
      description: "年度规范为 YYYY，月度规范为 YYYY-MM；unknown 保留来源原值。"
    },
    tradeValueUsd: { type: "number", nullable: true },
    tradeValueState: {
      type: "string",
      enum: ["reported", "reported_zero", "suppressed", "unavailable", "unknown"],
      description: "仅描述 tradeValueUsd；零值不等同于没有贸易。"
    },
    netWeightKg: { type: "number", nullable: true },
    netWeightState: {
      type: "string",
      enum: ["reported", "reported_zero", "unavailable"]
    },
    quantity: { type: "number", nullable: true },
    quantityUnit: { type: "string", nullable: true },
    quantityState: {
      type: "string",
      enum: ["reported", "reported_zero", "unavailable"]
    },
    isAggregate: { type: "boolean" },
    suppressed: { type: "boolean" },
    statusFlags: {
      type: "array",
      items: { type: "string" },
      description: "原样返回持久化的 Provider 状态标记；接口不会根据数值自行合成来源证据。"
    },
    adapterVersion: { type: "string" },
    sourceRevision: { type: "string", nullable: true },
    observedAt: { type: "string", format: "date-time" },
    createdAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

export const tradeObservationListResponseSchema = {
  type: "object",
  required: [
    "campaignId",
    "campaignContractMode",
    "campaignScope",
    "observationScope",
    "dataScope",
    "absenceMeaning",
    "sort",
    "filters",
    "total",
    "pageCount",
    "hasMore",
    "nextCursor",
    "observations"
  ],
  properties: {
    campaignId: { type: "string" },
    campaignContractMode: { type: "string", enum: ["compat_v1", "formal_v1"] },
    campaignScope: { type: "string", enum: ["owner"] },
    observationScope: {
      type: "string",
      enum: ["campaign_current_observations"]
    },
    dataScope: {
      type: "string",
      enum: ["country_trade_statistics"]
    },
    absenceMeaning: {
      type: "string",
      enum: ["not_observed_not_zero"]
    },
    sort: {
      type: "string",
      enum: ["period_desc_created_desc_id_desc"]
    },
    filters: tradeObservationListFiltersSchema,
    total: {
      type: "integer",
      minimum: 0,
      description: "当前账号权限和全部生效筛选下、应用 cursor 前的完整匹配数。"
    },
    pageCount: { type: "integer", minimum: 0 },
    hasMore: { type: "boolean" },
    nextCursor: { type: "string", nullable: true },
    observations: {
      type: "array",
      items: tradeObservationListItemSchema
    }
  },
  additionalProperties: false
};

export const tradeObservationListRequestErrorSchema = {
  type: "object",
  required: ["message", "errorCode"],
  properties: {
    message: { type: "string" },
    errorCode: {
      type: "string",
      enum: ["TRADE_OBSERVATION_CURSOR_INVALID"]
    }
  },
  additionalProperties: false
};

const marketOpportunityCalculationSchema = {
  type: "object",
  nullable: true,
  required: [
    "eventId",
    "triggerJobId",
    "batchId",
    "outcome",
    "reusedBatch",
    "sequence",
    "calculatedAt"
  ],
  properties: {
    eventId: { type: "string" },
    triggerJobId: { type: "string" },
    batchId: { type: "string" },
    outcome: {
      type: "string",
      enum: ["metrics_ready", "partial", "insufficient_data"]
    },
    reusedBatch: { type: "boolean" },
    sequence: {
      type: "integer",
      minimum: 1,
      description: "单调递增的计算事件顺序；同一时间戳下仍用于确定最新事件。"
    },
    calculatedAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const marketOpportunityBatchSchema = {
  type: "object",
  nullable: true,
  required: [
    "id",
    "providerId",
    "policyVersion",
    "status",
    "emptyReason",
    "candidateCount",
    "readyCount",
    "comparisonPeriods",
    "firstTriggerJobId",
    "observationCutoffAt",
    "createdAt"
  ],
  properties: {
    id: { type: "string" },
    providerId: { type: "string", enum: ["un_comtrade"] },
    policyVersion: {
      type: "string",
      enum: ["market_opportunity_facts_v1"]
    },
    status: {
      type: "string",
      enum: ["metrics_ready", "partial", "insufficient_data"]
    },
    emptyReason: {
      type: "string",
      nullable: true,
      enum: [
        "no_eligible_observations",
        "missing_world_series",
        "non_contiguous_three_year_series",
        "all_candidates_insufficient"
      ]
    },
    candidateCount: { type: "integer", minimum: 0 },
    readyCount: { type: "integer", minimum: 0 },
    comparisonPeriods: {
      type: "array",
      items: { type: "string", pattern: "^\\d{4}$" }
    },
    firstTriggerJobId: { type: "string" },
    observationCutoffAt: {
      type: "string",
      format: "date-time",
      nullable: true,
      description: "该不可变批次所使用合格观测数据中的最晚观测时间。"
    },
    createdAt: { type: "string", format: "date-time" }
  },
  additionalProperties: false
};

const marketOpportunityEvidenceSchema = {
  type: "object",
  required: [
    "observationId",
    "providerId",
    "adapterVersion",
    "sourceRevision",
    "period",
    "reporterCountry",
    "reporterCode",
    "partnerCountry",
    "partnerCode",
    "tradeFlow",
    "classification",
    "commodityCode",
    "reportedImportValueUsd",
    "suppressed",
    "statusFlags"
  ],
  properties: {
    observationId: { type: "string" },
    providerId: { type: "string", enum: ["un_comtrade"] },
    adapterVersion: { type: "string" },
    sourceRevision: { type: "string", nullable: true },
    period: { type: "string", pattern: "^\\d{4}$" },
    reporterCountry: { type: "string" },
    reporterCode: { type: "string" },
    partnerCountry: { type: "string" },
    partnerCode: { type: "string" },
    tradeFlow: { type: "string", enum: ["IMPORT"] },
    classification: { type: "string" },
    commodityCode: { type: "string" },
    reportedImportValueUsd: {
      type: "number",
      nullable: true,
      description: "来源记录中的报告进口额（美元），不是市场规模、采购预算或成交预测。"
    },
    suppressed: { type: "boolean" },
    statusFlags: { type: "array", items: { type: "string" } }
  },
  additionalProperties: false
};

const marketOpportunityRateChangeSchema = {
  type: "object",
  required: ["fromPeriod", "toPeriod", "value", "reason"],
  properties: {
    fromPeriod: { type: "string", pattern: "^\\d{4}$" },
    toPeriod: { type: "string", pattern: "^\\d{4}$" },
    value: {
      type: "number",
      nullable: true,
      description: "小数比例；0.1 表示增长 10%。"
    },
    reason: { type: "string" }
  },
  additionalProperties: false
};

const marketOpportunityMetricsSchema = {
  type: "object",
  required: [
    "metricVersion",
    "reportedImportValueSeries",
    "yoyChanges",
    "twoYearCagr",
    "twoYearCagrReason",
    "chinaMainlandSupplyShare",
    "chinaMainlandSupplyShareReason",
    "chinaMainlandEvidence"
  ],
  properties: {
    metricVersion: {
      type: "string",
      enum: ["market_opportunity_facts_v1"]
    },
    reportedImportValueSeries: {
      type: "array",
      description: "同一商品口径和共同对比期下的三年 WORLD 报告进口额事实序列。",
      items: {
        type: "object",
        required: ["period", "reportedImportValueUsd", "evidence"],
        properties: {
          period: { type: "string", pattern: "^\\d{4}$" },
          reportedImportValueUsd: { type: "number", minimum: 0 },
          evidence: marketOpportunityEvidenceSchema
        },
        additionalProperties: false
      }
    },
    yoyChanges: {
      type: "array",
      items: marketOpportunityRateChangeSchema
    },
    twoYearCagr: { type: "number", nullable: true },
    twoYearCagrReason: { type: "string", nullable: true },
    chinaMainlandSupplyShare: {
      type: "number",
      nullable: true,
      minimum: 0,
      maximum: 1,
      description: "中国大陆伙伴代码 156 的报告进口额占 WORLD 伙伴代码 0 的比例。"
    },
    chinaMainlandSupplyShareReason: { type: "string", nullable: true },
    chinaMainlandEvidence: {
      ...marketOpportunityEvidenceSchema,
      nullable: true
    }
  },
  additionalProperties: false
};

const marketOpportunityItemSchema = {
  type: "object",
  required: [
    "id",
    "country",
    "countryCode",
    "classification",
    "commodityCode",
    "commodityDescription",
    "comparisonPeriod",
    "snapshotStatus",
    "insufficiencyReasons",
    "scoringStatus",
    "metrics"
  ],
  properties: {
    id: { type: "string" },
    country: { type: "string" },
    countryCode: { type: "string" },
    classification: { type: "string" },
    commodityCode: { type: "string" },
    commodityDescription: { type: "string" },
    comparisonPeriod: {
      type: "string",
      nullable: true,
      pattern: "^\\d{4}$"
    },
    snapshotStatus: {
      type: "string",
      enum: ["metrics_ready", "insufficient_data"]
    },
    insufficiencyReasons: {
      type: "array",
      items: { type: "string" }
    },
    scoringStatus: {
      type: "string",
      enum: ["not_scored_v1"]
    },
    metrics: marketOpportunityMetricsSchema
  },
  additionalProperties: false
};

export const marketOpportunityListResponseSchema = {
  type: "object",
  required: [
    "campaignId",
    "campaignContractMode",
    "campaignScope",
    "dataScope",
    "opportunityScope",
    "scoringStatus",
    "calculationStatus",
    "absenceMeaning",
    "fallbackReason",
    "interpretation",
    "sort",
    "filters",
    "latestCalculation",
    "selectedCalculation",
    "selectedBatch",
    "lastMetricsReadyBatch",
    "isHistorical",
    "isCurrentDataset",
    "isStale",
    "total",
    "pageCount",
    "hasMore",
    "nextCursor",
    "opportunities"
  ],
  properties: {
    campaignId: { type: "string" },
    campaignContractMode: { type: "string", enum: ["compat_v1", "formal_v1"] },
    campaignScope: { type: "string", enum: ["owner"] },
    dataScope: { type: "string", enum: ["country_trade_statistics"] },
    opportunityScope: {
      type: "string",
      enum: ["market_opportunity_fact_snapshots_v1"]
    },
    scoringStatus: { type: "string", enum: ["not_scored_v1"] },
    calculationStatus: {
      type: "string",
      enum: ["never_calculated", "metrics_ready", "partial", "insufficient_data"]
    },
    absenceMeaning: {
      type: "string",
      enum: ["no_fact_snapshot_does_not_mean_zero_or_no_market"],
      description: "没有匹配事实快照仅表示尚未计算、资料不足或筛选后无记录，不表示报告进口额为零或市场不存在。"
    },
    fallbackReason: {
      type: "string",
      nullable: true,
      enum: [null],
      description: "固定为 null；默认读取严格使用最新计算事件，绝不静默回退历史批次。"
    },
    interpretation: { type: "string" },
    sort: {
      type: "string",
      enum: ["country_classification_commodity_id_asc"]
    },
    filters: {
      type: "object",
      required: [
        "countryCode",
        "classification",
        "commodityCode",
        "snapshotStatus"
      ],
      properties: {
        countryCode: { type: "string", nullable: true },
        classification: { type: "string", nullable: true },
        commodityCode: { type: "string", nullable: true },
        snapshotStatus: {
          type: "string",
          enum: ["metrics_ready", "insufficient_data"],
          nullable: true
        }
      },
      additionalProperties: false
    },
    latestCalculation: marketOpportunityCalculationSchema,
    selectedCalculation: marketOpportunityCalculationSchema,
    selectedBatch: marketOpportunityBatchSchema,
    lastMetricsReadyBatch: marketOpportunityBatchSchema,
    isHistorical: { type: "boolean" },
    isCurrentDataset: {
      type: "boolean",
      description: "所选不可变批次是否仍对应当前登录人、当前项目下的最新合格观测数据集。"
    },
    isStale: {
      type: "boolean",
      description: "所选批次是否已不对应当前合格观测数据集；未计算时为 false。"
    },
    total: { type: "integer", minimum: 0 },
    pageCount: { type: "integer", minimum: 0 },
    hasMore: { type: "boolean" },
    nextCursor: { type: "string", nullable: true },
    opportunities: {
      type: "array",
      items: marketOpportunityItemSchema
    }
  },
  additionalProperties: false
};

export const marketOpportunityListRequestErrorSchema = {
  type: "object",
  required: ["message", "errorCode"],
  properties: {
    message: { type: "string" },
    errorCode: {
      type: "string",
      enum: [
        "MARKET_OPPORTUNITY_CURSOR_INVALID",
        "MARKET_OPPORTUNITY_BATCH_NOT_FOUND"
      ]
    }
  },
  additionalProperties: false
};
