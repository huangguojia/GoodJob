// OpenAPI 文档组装与 swagger UI 注册
import { requestBodyFor } from "./bodies.js";
import { methodLabels, openApiPath, operationId, pathParameters, securityFor, tagForPath } from "./paths.js";
import { responsesFor } from "./responses.js";
import { registeredApiRoutes } from "./routes-scan.js";
import { marketAnalysisProviderErrorSchema, marketAnalysisRequestErrorSchema, marketOpportunityListRequestErrorSchema, tradeObservationListRequestErrorSchema } from "./schemas.js";
import type { Application, NextFunction, Request, Response } from "express";
import swaggerUi from "swagger-ui-express";
import { hasIamPermission, requireAuth } from "../auth.js";

export function createOpenApiDocument(app: Application) {
  const routes = registeredApiRoutes(app);
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of routes) {
    const path = openApiPath(route.path);
    paths[path] ||= {};
    paths[path][route.method] = {
      tags: [tagForPath(route.path)],
      summary: `${methodLabels[route.method]} ${route.path}`,
      ...((
        route.path.startsWith("/api/organization-identity-conflicts")
      )
        ? {
            description: [
              "仅同团队 manager 和 admin 可读取及处理；sales、super_admin 和跨团队访问均不会获得额外数据。",
              "冲突原始事实永久保留为 open，人工结论与规范企业映射使用只追加记录，历史候选、身份事件、来源绑定、证据和 CRM 对象均不会被改写。",
              "merge 只建立冲突内企业到规范企业的映射；网站候选读取时投影规范 organizationId，不自动创建或合并线索、客户、商机、待办和网站商机。",
              "POST 必须携带列表返回的 If-Match；同一冲突只允许形成一次不可覆盖的人工结论。"
            ].join("\n\n")
          }
        : (
        route.path.startsWith("/api/organizations")
        || route.path.startsWith("/api/organization-relations")
      )
        ? {
            description: [
              "企业别名和集团关系是当前团队共享的证据事实，不是 CRM 客户资料；sales 可读取，只有同团队 manager 和 admin 可写入，super_admin 不穿透团队。",
              "母公司、最终母公司、分支、品牌和关联关系只建立关系图，不会把不同法定主体合并；层级关系执行目标冲突和循环检测。",
              "所有写入携带来源、证据摘要、观察时间、操作者和完整性哈希；重复事实幂等返回，不自动创建或修改线索、客户、商机、待办和网站商机。"
            ].join("\n\n")
          }
        : (
        route.path === "/api/prospect-strategies/:id/runs"
        || route.path.startsWith("/api/prospect-runs")
      )
        ? {
            description: [
              "Search Run Control Plane v1 只管理可审计的搜索执行意图，不调用任何 Provider，不产生 Raw Records、候选客户、线索、客户、商机、搜索数量、成本或成交金额。",
              "响应固定声明 executionMode=control_plane_only_v1、executionAvailable=false、hasExecutionData=false；queued 只表示已持久化排队意图，不表示后台任务正在运行。",
              "创建要求 Strategy If-Match 与 Idempotency-Key。幂等键原文不会落库；完全相同请求重放返回当前 Run，复用同一键提交不同请求返回 409。",
              "状态机严格限定 queued -> paused/cancelled、paused -> queued/cancelled，cancelled 为终态。resume 会重新校验当前项目、策略、Provider 策略及当前负责人个人凭据。",
              "业务员只读取当前归自己负责项目的运行；经理和管理员读取本团队。项目转交后，历史已取消 Run 的可见性随项目当前负责人变化，Run 创建时 ownerId 保持不可变审计事实。",
              "列表固定按 createdAt DESC、id DESC 排序，cursor 绑定当前账号、角色、团队和全部筛选条件。详情不会暴露 teamId、幂等键、请求/快照哈希、凭据、Base URL、请求头、原始第三方错误、原始游标或检查点。"
            ].join("\n\n")
          }
        : route.path === "/api/prospect-campaigns/:id/market-analysis-runs"
        ? {
            description: [
              "以负责人隔离的项目引用执行宏观贸易市场分析。服务端生成的 pc_<UUID> 按正式项目校验；其他合法引用暂按 compat_v1 兼容处理。",
              "当前增量尚未提供正式项目 Strategy，因此正式项目会在执行前返回 CAMPAIGN_NOT_ACTIVE；兼容引用继续维持既有执行能力。",
              "当前执行模式为 inline_single_instance_v1：请求会同步等待 Provider 完成，同一进程内的同指纹并发请求共享一次执行。",
              "当前 retryMode 为 manual 且 autoRetryScheduled 为 false，不提供自动调度；失败后需使用任一已接受的原幂等键，或任务重试接口手动重跑。",
              "dead_letter 使用同一幂等键提交时返回原终态，只有任务重试接口会扩展尝试次数并重新执行。",
              "duplicate=true 表示本次请求解析到既有或并发共享的任务；resultScope=job_execution 表示结果计数属于底层任务执行，不表示每次重放都再次写入。",
              "Location 指向的任务 GET 只恢复任务状态；使用任一已接受的 Idempotency-Key 重放本 POST 可恢复完整 querySummary、observations 与执行计数。",
              "当前不承诺多实例之间的原子幂等；部署应保持该执行器单实例，或在后续版本引入分布式锁。",
              "us_census_trade 仅支持美国 reporter 842、单个 4 位 CTY_CODE、单个 2/4/6 位现行 HS 编码，以及连续 1 至 36 个月的月度查询。",
              "该接口只写市场观测与任务审计，不创建线索、客户或商机。"
            ].join("\n\n")
          }
        : route.path === "/api/prospects/:id/convert-to-lead"
          ? {
              description: [
                "只有当前登录业务员明确执行人工确认后，才会把本人范围内的合格候选客户转换或关联为线索。",
                "接口固定使用会话中的 teamId 和当前 userId，不能通过请求体替管理员、主管或其他业务员操作。",
                "转换要求当前、未过期的 approved_contactable 决策，且批准人、联系人、联系方式均属于当前登录业务员。",
                "create_new 创建一条本人线索；link_existing 只允许关联本人已有且未删除的线索。",
                "一个接口、一个幂等键、一个事务；幂等键原文不落库，完全相同请求重放不会产生重复记录。",
                "该操作不会创建客户、商机或网站商机，也不会自动触发后续业务动作。"
              ].join("\n\n")
            }
        : route.path === "/api/prospects/:id/convert-to-customer"
          ? {
              description: [
                "只有当前登录业务员明确执行人工确认后，才会把本人已关联线索的候选客户新建或关联为客户。",
                "接口固定使用会话中的 teamId 和当前 userId，不允许管理员或主管借请求体替其他业务员操作。",
                "服务端会验证候选客户、原 prospect_conversion 来源事件和线索三者属于同一可信获客来源链。",
                "create_new 只从线索继承必要业务字段，不复制或虚构开票、付款等客户主档；link_existing 不覆盖已有客户资料。",
                "一个接口、一个幂等键、一个事务；客户来源审计为只追加记录，完全相同请求重放不会产生重复数据。",
                "该操作不会创建商机、商机事件、待办或网站商机；后续推进仍由业务员明确操作。"
              ].join("\n\n")
            }
        : route.path === "/api/prospect-campaigns/:id/trade-observations"
          ? {
              description: [
                "读取当前登录人在指定项目引用下的当前持久化贸易观测集合，不再次调用 Provider。服务端生成的 pc_<UUID> 按正式项目校验；其他合法引用暂按 compat_v1 兼容处理。",
                "campaignScope 固定为 owner；经理、管理员和超级管理员也不会扩大为团队数据。正式项目不存在或不属于当前负责人时统一返回 404；任意合法但未使用的兼容引用返回 200 空数组。",
                "dataScope 固定为 country_trade_statistics：记录是国家、伙伴、商品和期间层面的宏观统计，不是企业、采购商、采购意向、推荐客户或销售线索。",
                "absenceMeaning=not_observed_not_zero：没有记录只表示当前没有匹配观测，不能推断贸易值为零或市场不存在。",
                "固定按 period DESC、不可变 createdAt DESC、id DESC 分页。cursor 绑定当前账号、项目引用、全部筛选和匹配数据集；数据新增或更新后旧 cursor 返回 400，应从第一页重新获取。",
                "total 是当前请求时应用权限和全部筛选、但尚未应用 cursor 的完整匹配数；pageCount 是当前页数量。",
                "列表只返回业务白名单字段，不返回 teamId、ownerId、rawRecordId、payloadHash、Provider 凭证、请求日志或其他运行人的命中信息。",
                "单次市场分析 Job 的完整执行结果和计数仍应使用已接受的 Idempotency-Key 重放 market-analysis-runs POST 获取。"
              ].join("\n\n")
            }
          : route.path === "/api/prospect-campaigns/:id/market-opportunities"
            ? {
                description: [
                  "读取当前登录人在指定项目引用下的不可变市场机会事实快照，不调用 Provider、不重新计算、不创建任务，也不写入业务数据。服务端生成的 pc_<UUID> 按正式项目校验；其他合法引用暂按 compat_v1 兼容处理。",
                  "campaignScope 固定为 owner；经理、管理员和超级管理员也只能读取自己名下的数据。跨团队、跨负责人或跨项目的显式 batchId 统一按 404 处理。",
                  "省略 batchId 时严格选择最近一次计算事件指向的批次，即使该批次数据不足也不会静默回退到更早的可用批次；lastMetricsReadyBatch 仅供界面明确展示历史参考。",
                  "事实口径固定为 un_comtrade、年度 IMPORT、完全一致的 classification 与 commodityCode，并在同一商品组内使用共同对比期。三年序列为 WORLD 伙伴代码 0，中国大陆份额使用伙伴代码 156。",
                  "报告进口额是国家贸易统计事实，不等同于消费市场规模、真实需求、采购预算、采购意向、企业名单、线索质量或成交概率；转口、保税贸易、本地产量和统计差异会影响解读。",
                  "scoringStatus 固定为 not_scored_v1；接口不输出评分、排序建议、TAM、市场规模、自动推荐，也不会自动创建线索、客户或商机。",
                  "响应只返回业务白名单字段。证据链不会暴露 teamId、ownerId、campaignId、payloadHash、rawRecordId、Provider 凭证或租户运行信息。",
                  "cursor 绑定当前账号、项目、所选批次和全部筛选条件；任何跨范围或跨筛选复用都会返回 400。"
                ].join("\n\n")
              }
        : {}),
      operationId: operationId(route.method, route.path),
      security: securityFor(route.method, route.path),
      parameters: pathParameters(route.path, route.method),
      requestBody: requestBodyFor(route.method, route.path),
      responses: responsesFor(route.method, route.path)
    };
  }

  return {
    openapi: "3.0.3",
    info: {
      title: "GoodJob CRM API",
      version: "1.0.0",
      description: [
        "部署调试文档，仅管理员和超级管理员可访问。",
        "浏览器调试优先使用现有登录 Cookie；写请求会由 Swagger UI 自动附加 CSRF 请求头。",
        "第三方调试可调用登录接口取得 token，再在 Authorize 中填写 Bearer Token。",
        "接口返回范围仍遵循业务员本人、主管团队、管理员全局的数据隔离规则。"
      ].join("\n\n")
    },
    servers: [{ url: "/", description: "当前部署环境" }],
    tags: [...new Set(routes.map(({ path }) => tagForPath(path)))].map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "登录接口响应中的 token。Swagger Authorize 中只填写 token，不要添加 Bearer 前缀。"
        },
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "gj_session",
          description: "CRM 登录后由浏览器自动携带的 HttpOnly 会话 Cookie。"
        },
        csrfToken: {
          type: "apiKey",
          in: "header",
          name: "X-CSRF-Token",
          description: "Cookie 会话执行写操作时需要；Swagger UI 会从 gj_csrf Cookie 自动附加。"
        },
        twilioSignature: {
          type: "apiKey",
          in: "header",
          name: "X-Twilio-Signature",
          description: "Twilio Webhook 签名。"
        }
      },
      schemas: {
        Error: {
          type: "object",
          required: ["message"],
          properties: {
            message: { type: "string" },
            issues: { type: "array", items: { type: "object", additionalProperties: true } }
          },
          additionalProperties: false
        },
        MarketAnalysisRequestError: marketAnalysisRequestErrorSchema,
        MarketAnalysisProviderError: marketAnalysisProviderErrorSchema,
        TradeObservationListRequestError: tradeObservationListRequestErrorSchema,
        MarketOpportunityListRequestError: marketOpportunityListRequestErrorSchema,
        ProspectCampaignSnapshotInput: {
          type: "object",
          properties: {
            goal: { type: "string", maxLength: 1000 },
            products: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            markets: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            customerTypes: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            applicationScenarios: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            icpRules: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            exclusionRules: { type: "array", maxItems: 100, items: { type: "string", maxLength: 200 } },
            sourceProviderIds: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 80, pattern: "^[A-Za-z0-9._-]+$" }
            }
          },
          additionalProperties: false
        },
        ProspectStrategyQueryInput: {
          type: "object",
          properties: {
            keywordMode: {
              type: "string",
              enum: ["campaign_products", "specific"],
              default: "campaign_products"
            },
            positiveKeywords: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            synonyms: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            industryTerms: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            purchaseScenarioTerms: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            countryMode: {
              type: "string",
              enum: ["campaign_markets", "global", "specific"],
              default: "campaign_markets"
            },
            countries: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            languages: {
              type: "array",
              maxItems: 100,
              description: "空数组表示由各 Provider 使用默认语言。",
              items: { type: "string", maxLength: 200 }
            },
            customerTypeMode: {
              type: "string",
              enum: ["campaign_customer_types", "all", "specific"],
              default: "campaign_customer_types"
            },
            customerTypes: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            exclusionKeywords: {
              type: "array",
              maxItems: 100,
              items: { type: "string", maxLength: 200 }
            },
            exclusionDomains: {
              type: "array",
              maxItems: 100,
              description: "只填写域名；服务端会转为小写 ASCII，不接受协议、路径或端口。",
              items: { type: "string", maxLength: 253 }
            },
            timeWindow: {
              type: "object",
              properties: {
                mode: { type: "string", enum: ["all", "fixed"], default: "all" },
                from: { type: "string", format: "date" },
                to: { type: "string", format: "date" }
              },
              additionalProperties: false
            }
          },
          additionalProperties: false
        },
        ProspectStrategyProviderPlanItem: {
          type: "object",
          required: ["providerId"],
          properties: {
            providerId: {
              type: "string",
              maxLength: 80,
              pattern: "^[A-Za-z0-9._-]+$",
              description: "数据源目录中的 Provider code；同一策略内必须唯一。"
            },
            priority: { type: "integer", minimum: 1, maximum: 100, default: 50 },
            pageLimit: { type: "integer", minimum: 1, maximum: 100, default: 1 },
            resultLimit: { type: "integer", minimum: 1, maximum: 1000, default: 30 },
            budgetLimit: {
              type: "number",
              minimum: 0,
              maximum: 1000000,
              nullable: true,
              default: null
            },
            currency: {
              type: "string",
              pattern: "^(?:|[A-Z]{3})$",
              description: "设置预算时必填；无预算时为空字符串。"
            }
          },
          additionalProperties: false
        },
        ProspectCampaignError: {
          type: "object",
          required: ["message", "errorCode"],
          properties: {
            message: { type: "string" },
            errorCode: { type: "string" },
            missingFields: { type: "array", items: { type: "string" } },
            issues: {
              type: "array",
              items: { type: "object", additionalProperties: true }
            },
            duplicateStrategyId: { type: "string" },
            revision: { type: "integer" },
            etag: { type: "string" }
          },
          additionalProperties: false
        },
        ProspectRunError: {
          type: "object",
          required: ["message", "errorCode"],
          properties: {
            message: { type: "string" },
            errorCode: { type: "string" },
            issues: {
              type: "array",
              items: { type: "object", additionalProperties: true }
            },
            revision: { type: "integer" },
            etag: { type: "string" },
            runId: { type: "string" },
            campaignId: { type: "string" }
          },
          additionalProperties: false
        },
        ProspectRunDetailResponse: {
          type: "object",
          required: [
            "contractVersion",
            "executionMode",
            "executionAvailable",
            "hasExecutionData",
            "run",
            "shards",
            "events"
          ],
          properties: {
            contractVersion: {
              type: "string",
              enum: ["search_run_control_plane_v1"]
            },
            executionMode: {
              type: "string",
              enum: ["control_plane_only_v1"]
            },
            executionAvailable: { type: "boolean", enum: [false] },
            hasExecutionData: { type: "boolean", enum: [false] },
            idempotencyReplayed: { type: "boolean" },
            teamDuplicateAssociation: {
              type: "object",
              nullable: true,
              additionalProperties: true
            },
            run: {
              type: "object",
              required: [
                "id",
                "campaignId",
                "campaignVersion",
                "strategyId",
                "ownerId",
                "status",
                "revision",
                "createdBy",
                "createdAt",
                "updatedAt"
              ],
              properties: {
                id: { type: "string", pattern: "^pr_[0-9a-fA-F-]{36}$" },
                campaignId: { type: "string" },
                campaignVersion: { type: "integer", minimum: 1 },
                strategyId: { type: "string" },
                ownerId: { type: "string" },
                status: {
                  type: "string",
                  enum: ["queued", "paused", "cancelled"]
                },
                revision: { type: "integer", minimum: 1 },
                parentRunId: { type: "string", nullable: true },
                createdBy: { type: "string" },
                createdAt: { type: "string", format: "date-time" },
                updatedAt: { type: "string", format: "date-time" },
                pausedAt: { type: "string", format: "date-time", nullable: true },
                cancelledAt: { type: "string", format: "date-time", nullable: true },
                executionSnapshot: {
                  type: "object",
                  description: "创建时冻结的非敏感项目、策略、解析查询和 Provider 计划；不包含快照哈希或凭据。",
                  additionalProperties: true
                }
              },
              additionalProperties: false
            },
            shards: {
              type: "array",
              items: {
                type: "object",
                description: "Provider 控制分片；hasCursor 仅表示是否存在内部游标，不返回游标值。",
                additionalProperties: true
              }
            },
            events: {
              type: "array",
              items: {
                type: "object",
                description: "按 sequence 正序返回的追加式生命周期审计事件。",
                additionalProperties: true
              }
            }
          },
          additionalProperties: true
        }
      },
      responses: {
        BadRequest: {
          description: "参数或 JSON 格式错误",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }
        },
        Unauthorized: {
          description: "未登录或会话已失效",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }
        },
        Forbidden: {
          description: "无操作权限、CSRF 校验失败或来源不受信任",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }
        },
        NotFound: {
          description: "资源不存在或不在当前账号的数据范围内",
          content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }
        }
      }
    }
  };
}

function requireApiDocsAdmin(req: Request, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (!hasIamPermission(req.user, "system.settings.manage")) {
      res.status(403).json({ message: "当前账号没有访问 API 调试文档的权限", permissionCode: "system.settings.manage" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });
}

const swaggerOptions = {
  customSiteTitle: "GoodJob CRM API 调试",
  customRobots: "noindex,nofollow",
  customCss: [
    ".swagger-ui .topbar { display: none; }",
    ".swagger-ui .info { margin: 28px 0; }",
    ".swagger-ui .scheme-container { box-shadow: none; border: 1px solid #e3e7ef; }",
    ".swagger-ui .opblock { border-radius: 6px; box-shadow: none; }"
  ].join("\n"),
  swaggerOptions: {
    persistAuthorization: false,
    displayRequestDuration: true,
    filter: true,
    tryItOutEnabled: true,
    validatorUrl: null,
    withCredentials: true,
    requestInterceptor: (request: { method?: string; headers?: Record<string, string>; credentials?: string }) => {
      request.credentials = "same-origin";
      if (!["GET", "HEAD", "OPTIONS"].includes(String(request.method || "").toUpperCase())) {
        const csrfCookie = document.cookie
          .split("; ")
          .find((item) => item.startsWith("gj_csrf="))
          ?.slice("gj_csrf=".length);
        if (csrfCookie) {
          request.headers ||= {};
          request.headers["X-CSRF-Token"] = decodeURIComponent(csrfCookie);
        }
      }
      return request;
    }
  }
};

export function registerSwagger(app: Application) {
  if (process.env.ENABLE_API_DOCS === "false") return;
  const document = createOpenApiDocument(app);
  const uiAssets = swaggerUi.serveFiles(document, swaggerOptions);
  app.get("/api/docs/openapi.json", requireApiDocsAdmin, (_req, res) => {
    res.json(document);
  });
  app.use("/api/docs", requireApiDocsAdmin, uiAssets);
  app.get("/api/docs", requireApiDocsAdmin, swaggerUi.setup(document, swaggerOptions));
}
