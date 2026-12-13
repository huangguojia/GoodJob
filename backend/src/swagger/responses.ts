// 响应 schema 推导（responsesFor）
import { HttpMethod } from "./paths.js";
import { marketAnalysisResponseSchema, marketOpportunityListResponseSchema, tradeObservationListResponseSchema } from "./schemas.js";

export function responsesFor(method: HttpMethod, path: string) {
  const responses: Record<string, unknown> = {
    "200": {
      description: "请求成功",
      content: {
        "application/json": {
          schema: { type: "object", additionalProperties: true }
        }
      }
    },
    "400": { $ref: "#/components/responses/BadRequest" },
    "401": { $ref: "#/components/responses/Unauthorized" },
    "403": { $ref: "#/components/responses/Forbidden" },
    "404": { $ref: "#/components/responses/NotFound" }
  };
  if (path === "/api/v1/approval-workflows" && method === "post") {
    responses["201"] = { description: "审批流程草稿已创建" };
  }
  if (path === "/api/v1/approval-instances" && method === "post") {
    responses["201"] = { description: "审批实例已提交并生成首个审批任务" };
  }
  if (path.startsWith("/api/integrations")) {
    responses["409"] = { description: "连接状态、工具 Schema 或审核状态冲突" };
    responses["503"] = { description: "集成服务未启用或执行队列不可用" };
    if (method === "post" && (path === "/api/integrations/connections"
      || path === "/api/integrations/connectors/private"
      || path.endsWith("/auth/start") || path.endsWith("/confirm") || path.endsWith("/reauthorize")
      || path.endsWith("/refresh-tools") || path.endsWith("/test") || path.endsWith("/approve")
      || path === "/api/integrations/microsoft/mail/send"
      || path === "/api/integrations/microsoft/calendar/events"
      || path === "/api/integrations/google/mail/send"
      || path === "/api/integrations/google/calendar/events")) {
      responses["202"] = { description: "任务已进入独立 Integration Worker 队列" };
    }
    if (method === "post" && path === "/api/integrations/webhooks/:connectorCode/:connectionPublicId") {
      responses["202"] = { description: "Webhook 已验签、去重并进入事件队列" };
    }
    if (method === "post" && path === "/api/integrations/events/:id/replay") {
      responses["202"] = { description: "死信事件已重新放回 Webhook 队列" };
    }
    if (method === "patch" && [
      "/api/integrations/microsoft/calendar/events/:eventId",
      "/api/integrations/google/calendar/events/:eventId"
    ].includes(path)) {
      responses["202"] = { description: "会议更新已冻结参数并等待安全执行" };
    }
  }
  const campaignMutation = method !== "get" && (
    path === "/api/prospect-campaigns/:id"
    || path === "/api/prospect-campaigns/:id/versions"
    || path === "/api/prospect-campaigns/:id/strategies"
    || path === "/api/prospect-campaigns/:id/activate"
    || path === "/api/prospect-campaigns/:id/pause"
    || path === "/api/prospect-campaigns/:id/complete"
    || path === "/api/prospect-campaigns/:id/archive"
  );
  const strategyMutation = method !== "get" && (
    path === "/api/prospect-strategies/:id"
    || path === "/api/prospect-strategies/:id/approve"
    || path === "/api/prospect-strategies/:id/disable"
  );
  const runMutation = method !== "get" && (
    path === "/api/prospect-strategies/:id/runs"
    || path === "/api/prospect-runs/:id/pause"
    || path === "/api/prospect-runs/:id/resume"
    || path === "/api/prospect-runs/:id/cancel"
  );
  const identityConflictReviewMutation =
    method === "post"
    && path === "/api/organization-identity-conflicts/:id/review";
  const organizationFactMutation =
    method === "post"
    && (
      path === "/api/organizations/:id/aliases"
      || path === "/api/organization-relations"
    );
  if (method === "post" && path === "/api/prospect-campaigns") {
    responses["201"] = {
      description: "草稿项目、版本 1、空白默认 Strategy 和双方创建审计已原子持久化",
      content: {
        "application/json": {
          schema: { type: "object", additionalProperties: true }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospects/:id/convert-to-lead") {
    const successSchema = {
      type: "object",
      required: [
        "replayed",
        "created",
        "lead",
        "sourceEvent",
        "activity",
        "prospect"
      ],
      properties: {
        replayed: { type: "boolean" },
        created: { type: "boolean" },
        lead: { type: "object", additionalProperties: true },
        sourceEvent: { type: "object", additionalProperties: true },
        activity: { type: "object", additionalProperties: true },
        prospect: { type: "object", additionalProperties: true }
      },
      additionalProperties: false
    };
    const errorSchema = {
      type: "object",
      required: ["message", "errorCode"],
      properties: {
        message: { type: "string" },
        errorCode: { type: "string" }
      },
      additionalProperties: false
    };
    responses["200"] = {
      description: "完全相同的人工转换请求幂等重放，不产生重复线索、来源事件或活动",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["true"] }
        }
      },
      content: {
        "application/json": { schema: successSchema }
      }
    };
    responses["201"] = {
      description: "已在一个事务内创建或关联线索，并记录来源、活动和候选转换状态",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["false"] }
        }
      },
      content: {
        "application/json": { schema: successSchema }
      }
    };
    responses["400"] = {
      description: "请求体、候选编号或 Idempotency-Key 格式无效",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["404"] = {
      description: "候选客户或已有线索不存在，或者不属于当前登录业务员",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["409"] = {
      description: "人工批准无效或过期、候选不可转换或已转换、同一幂等键被用于不同请求",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["500"] = {
      description: "转换审计链或事务完整性校验失败",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["503"] = {
      description: "事务并发重试耗尽、提交结果暂无法确认或转换服务不可用",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
  }
  if (method === "post" && path === "/api/prospects/:id/convert-to-customer") {
    const successSchema = {
      type: "object",
      required: [
        "replayed",
        "created",
        "customer",
        "lead",
        "sourceEvent",
        "customerActivity",
        "leadActivity",
        "prospect"
      ],
      properties: {
        replayed: { type: "boolean" },
        created: { type: "boolean" },
        customer: { type: "object", additionalProperties: true },
        lead: { type: "object", additionalProperties: true },
        sourceEvent: { type: "object", additionalProperties: true },
        customerActivity: { type: "object", additionalProperties: true },
        leadActivity: { type: "object", additionalProperties: true },
        prospect: { type: "object", additionalProperties: true }
      },
      additionalProperties: false
    };
    const errorSchema = {
      type: "object",
      required: ["message", "errorCode"],
      properties: {
        message: { type: "string" },
        errorCode: { type: "string" }
      },
      additionalProperties: false
    };
    responses["200"] = {
      description: "完全相同的客户入库请求幂等重放，不产生重复客户、来源审计或活动",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["true"] }
        }
      },
      content: {
        "application/json": { schema: successSchema }
      }
    };
    responses["201"] = {
      description: "已在一个事务内新建或关联客户，并保留候选、线索与客户的完整来源链",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["false"] }
        }
      },
      content: {
        "application/json": { schema: successSchema }
      }
    };
    responses["400"] = {
      description: "请求体、候选编号或 Idempotency-Key 格式无效",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["404"] = {
      description: "候选客户、来源线索或已有客户不存在，或者不属于当前登录业务员",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["409"] = {
      description: "来源链无效、候选不可转换、企业归属冲突、已完成转换或幂等键冲突",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["500"] = {
      description: "客户来源审计链或事务完整性校验失败",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
    responses["503"] = {
      description: "事务并发重试耗尽、提交结果暂无法确认或转换服务不可用",
      content: {
        "application/json": { schema: errorSchema }
      }
    };
  }
  if (campaignMutation) {
    responses["412"] = {
      description: "If-Match 对应的项目 revision 已过期",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
    responses["428"] = {
      description: "缺少 If-Match 并发前置条件",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
    responses["409"] = {
      description: "项目状态、版本发布或搜索策略门禁不允许当前操作",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
  }
  if (strategyMutation) {
    responses["412"] = {
      description: "If-Match 对应的策略 revision 已过期",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
    responses["428"] = {
      description: "缺少 If-Match 并发前置条件",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
    responses["409"] = {
      description: "项目状态、策略状态、版本或重复策略门禁不允许当前操作",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
  }
  if (runMutation) {
    responses["412"] = {
      description: "If-Match 对应的 Strategy 或 Run revision 已过期",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
    responses["428"] = {
      description: "缺少 If-Match 并发前置条件",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
    responses["409"] = {
      description: "幂等键冲突、活动运行重复、状态迁移非法，或运行快照/分片完整性校验失败",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
  }
  if (identityConflictReviewMutation) {
    responses["409"] = {
      description:
        "冲突已经复核、企业已有其他规范映射，或本次合并会形成映射循环"
    };
    responses["412"] = {
      description: "If-Match 已过期，请刷新冲突列表后重试"
    };
    responses["428"] = {
      description: "缺少 If-Match 并发前置条件"
    };
  }
  if (organizationFactMutation) {
    responses["200"] = {
      description: "同一企业事实重复提交，幂等返回已有记录",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["true"] }
        }
      }
    };
    responses["201"] = {
      description: "已保存带来源证据和完整性哈希的企业事实",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["false"] }
        }
      }
    };
    if (path === "/api/organization-relations") {
      responses["409"] = {
        description: "同类型层级关系冲突，或本次关系会形成集团层级循环"
      };
    }
  }
  if (method === "post" && path === "/api/prospect-strategies/:id/runs") {
    responses["200"] = {
      description: "完全相同的 Idempotency-Key 请求重放；返回该 Run 的当前状态，不创建新运行",
      headers: {
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["true"] }
        }
      },
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunDetailResponse" }
        }
      }
    };
    responses["201"] = {
      description: "已原子创建 queued Run、Provider Shards 和 created 审计事件；没有调用任何 Provider",
      headers: {
        Location: { schema: { type: "string" } },
        ETag: { schema: { type: "string" } },
        "Idempotency-Replayed": {
          schema: { type: "string", enum: ["false"] }
        }
      },
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunDetailResponse" }
        }
      }
    };
    responses["400"] = {
      description: "参数格式错误，或缺少/错误的 Idempotency-Key",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Error" }
        }
      }
    };
    responses["422"] = {
      description: "项目、策略、Provider 静态策略或当前负责人个人凭据未全部就绪；响应一次返回全部 issues",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
    responses["503"] = {
      description: "数据库唯一键并发冲突后的安全重载暂不可用；不会返回原始数据库错误",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-runs/:id/resume") {
    responses["422"] = {
      description: "恢复前重新校验项目、策略、Provider 和当前负责人个人凭据未通过",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunError" }
        }
      }
    };
  }
  if (method === "get" && path === "/api/prospect-runs") {
    responses["200"] = {
      description: "按 createdAt DESC、id DESC 返回当前账号可见运行；不包含执行结果、原始游标或检查点",
      content: {
        "application/json": {
          schema: { type: "object", additionalProperties: true }
        }
      }
    };
  }
  if (method === "get" && path === "/api/prospect-runs/:id") {
    responses["200"] = {
      description: "返回 Run、Provider Shards 和连续审计 Events；不返回租户键、幂等哈希、请求哈希、快照哈希或原始游标",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectRunDetailResponse" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-campaigns/:id/activate") {
    responses["422"] = {
      description: "当前版本缺少业务字段，或已审批策略的数据源连接尚未全部就绪；响应一次返回全部问题",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-strategies/:id/approve") {
    responses["422"] = {
      description: "策略关键词、目标范围或 Provider 计划尚未通过审批校验",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/ProspectCampaignError" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-campaigns/:id/market-analysis-runs") {
    responses["400"] = {
      description: "JSON/参数校验失败，或缺少 Idempotency-Key 请求头",
      content: {
        "application/json": {
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/Error" },
              { $ref: "#/components/schemas/MarketAnalysisRequestError" }
            ]
          }
        }
      }
    };
    responses["200"] = {
      description: "已接受的幂等键解析到既有任务；完整 result 可通过携带该幂等键重放本 POST 恢复",
      content: {
        "application/json": { schema: marketAnalysisResponseSchema }
      }
    };
    responses["201"] = {
      description: "市场分析已在当前单实例进程中同步执行并生成任务记录",
      headers: {
        Location: {
          description: "任务状态查询地址；该 GET 只返回任务状态，完整查询结果需重放本 POST",
          schema: { type: "string" }
        }
      },
      content: {
        "application/json": { schema: marketAnalysisResponseSchema }
      }
    };
    responses["409"] = {
      description: "幂等键冲突、数据源配置不可用，或 Provider 策略阻止执行",
      content: {
        "application/json": {
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/MarketAnalysisRequestError" },
              { $ref: "#/components/schemas/MarketAnalysisProviderError" }
            ]
          }
        }
      }
    };
    responses["429"] = {
      description: "上游数据源限流；任务记录为失败状态，不会自动调度，请在 retryAfterAt 后手动重试",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
    responses["502"] = {
      description: "上游数据源执行失败",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
    responses["504"] = {
      description: "上游数据源响应超时",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
    responses["413"] = {
      description: "请求体超过服务端允许大小",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Error" }
        }
      }
    };
    responses["500"] = {
      description: "任务、审计日志或市场观测持久化失败；服务端会回滚当前执行的内存变更",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Error" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-agent-jobs/:id/retry") {
    responses["409"] = {
      description: "任务状态不能重试，或市场分析任务尚未到允许重试时间",
      content: {
        "application/json": {
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/Error" },
              { $ref: "#/components/schemas/MarketAnalysisRequestError" },
              { $ref: "#/components/schemas/MarketAnalysisProviderError" }
            ]
          }
        }
      }
    };
    responses["429"] = {
      description: "市场分析数据源仍处于限流冷却期，请在 retryAfterAt 后重试",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
    responses["502"] = {
      description: "市场分析重试调用上游数据源失败",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
    responses["504"] = {
      description: "市场分析重试调用上游数据源超时",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketAnalysisProviderError" }
        }
      }
    };
  }
  if (method === "post" && path === "/api/prospect-agent-jobs/:id/cancel") {
    responses["409"] = {
      description: "任务状态不能取消；同步运行中的市场分析请求不能被伪装成已中断"
    };
  }
  if (method === "get" && path === "/api/prospect-campaigns/:id/trade-observations") {
    responses["200"] = {
      description: "返回当前登录人对此兼容项目引用拥有的当前持久化宏观贸易观测集合",
      content: {
        "application/json": {
          schema: tradeObservationListResponseSchema
        }
      }
    };
    responses["400"] = {
      description: "筛选参数错误，或 cursor 无效、过期、被篡改或不属于当前查询",
      content: {
        "application/json": {
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/Error" },
              { $ref: "#/components/schemas/TradeObservationListRequestError" }
            ]
          }
        }
      }
    };
    responses["500"] = {
      description: "服务端无法读取或校验贸易观测列表",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Error" }
        }
      }
    };
  }
  if (method === "get" && path === "/api/prospect-campaigns/:id/market-opportunities") {
    responses["200"] = {
      description: "返回当前登录人名下、由最近一次计算事件或显式历史批次选定的不可变市场机会事实快照",
      content: {
        "application/json": {
          schema: marketOpportunityListResponseSchema
        }
      }
    };
    responses["400"] = {
      description: "筛选参数错误，或 cursor 无效、过期、被篡改或不属于当前账号、项目、批次及查询",
      content: {
        "application/json": {
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/Error" },
              { $ref: "#/components/schemas/MarketOpportunityListRequestError" }
            ]
          }
        }
      }
    };
    responses["404"] = {
      description: "显式 batchId 不存在，或不属于当前登录人的团队、负责人和项目范围",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/MarketOpportunityListRequestError" }
        }
      }
    };
    responses["500"] = {
      description: "服务端无法完成持久化读取屏障或读取事实快照",
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/Error" }
        }
      }
    };
  }
  return responses;
}
