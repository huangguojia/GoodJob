// 路径参数、operationId、安全声明与标签
export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

export interface ExpressRouteLayer {
  route?: {
    path?: string;
    methods?: Record<string, boolean>;
  };
}

export const methodLabels: Record<HttpMethod, string> = {
  get: "查询",
  post: "提交",
  put: "替换",
  patch: "更新",
  delete: "删除"
};

const tagRules = [
  ["/api/auth", "认证"],
  ["/api/profile", "个人设置"],
  ["/api/accounts", "账号管理"],
  ["/api/access-control", "组织与权限"],
  ["/api/integrations", "外部工具集成"],
  ["/api/customers", "客户"],
  ["/api/leads", "线索"],
  ["/api/deals", "商机"],
  ["/api/commission", "提成"],
  ["/api/todos", "待办"],
  ["/api/plan-", "执行计划"],
  ["/api/problems", "问题"],
  ["/api/memos", "备忘"],
  ["/api/competitors", "竞品"],
  ["/api/case-studies", "案例"],
  ["/api/knowledge", "知识库"],
  ["/api/exam", "考试"],
  ["/api/reminders", "提醒"],
  ["/api/import-export", "导入导出"],
  ["/api/trade-documents", "贸易单据"],
  ["/api/whatsapp", "WhatsApp"],
  ["/api/douyin", "社媒 · 抖音"],
  ["/api/wecom", "企业微信"],
  ["/api/prospect-list", "搜客清单"],
  ["/api/prospects", "候选客户"],
  ["/api/prospect-campaigns", "获客项目"],
  ["/api/prospect-strategies", "获客策略"],
  ["/api/prospect-schedules", "定时获客"],
  ["/api/prospect-runs", "搜索运行"],
  ["/api/prospect-agent-jobs", "智能获客任务"],
  ["/api/v1/approval-", "审批中心"],
  ["/api/organization-identity-conflicts", "企业身份复核"],
  ["/api/organization-relations", "企业主数据"],
  ["/api/organizations", "企业主数据"],
  ["/api/lead-finder", "自动搜客"],
  ["/api/tools", "工具"],
  ["/api/dashboard", "工作台"],
  ["/api/reports", "经营报告"],
  ["/api/health", "系统"]
] as const;

export function tagForPath(path: string) {
  return tagRules.find(([prefix]) => path.startsWith(prefix))?.[1] || "其他";
}

export function openApiPath(path: string) {
  return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

export function pathParameters(path: string, method: HttpMethod) {
  const parameters: Array<Record<string, unknown>> = [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => ({
    name: match[1],
    in: "path",
    required: true,
    ...(path === "/api/prospect-campaigns/:id/market-analysis-runs" && match[1] === "id"
      ? {
          description: "正式项目使用服务端生成的 pc_<UUID>；非 pc_ 引用暂按当前登录人 owner-scope 兼容处理。"
        }
      : {}),
    schema: { type: "string" }
  }));
  if (path === "/api/wecom/commands/:callbackPublicId") {
    parameters.push(
      { name: "msg_signature", in: "query", required: true, schema: { type: "string", minLength: 40, maxLength: 80 } },
      { name: "timestamp", in: "query", required: true, schema: { type: "string", pattern: "^\\d{1,20}$" } },
      { name: "nonce", in: "query", required: true, schema: { type: "string", minLength: 1, maxLength: 128 } },
      ...(method === "get" ? [{ name: "echostr", in: "query", required: true, schema: { type: "string", minLength: 1, maxLength: 2000 } }] : [])
    );
  }
  if (path === "/api/prospect-campaigns/:id/market-analysis-runs") {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: "同一登录账号和获客项目兼容引用内的请求幂等键；失败任务在允许时间后使用同一键会真实重跑。",
      schema: {
        type: "string",
        minLength: 8,
        maxLength: 200,
        pattern: "^[A-Za-z0-9._:-]+$"
      }
    });
  }
  if (path === "/api/prospect-strategies/:id/runs") {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: "当前团队、当前操作者和创建运行操作范围内的幂等键。原值不会落库；相同请求重放返回当前 Run 状态。",
      schema: {
        type: "string",
        minLength: 8,
        maxLength: 200,
        pattern: "^[A-Za-z0-9._:-]+$"
      }
    });
  }
  if (path === "/api/v1/approval-instances" && method === "get") {
    parameters.push({
      name: "status",
      in: "query",
      description: "按审批实例状态筛选。",
      schema: { type: "string", enum: ["draft", "running", "approved", "rejected", "withdrawn", "cancelled", "failed"] }
    });
  }
  if (path === "/api/v1/approval-tasks" && method === "get") {
    parameters.push({
      name: "status",
      in: "query",
      description: "按审批任务状态筛选。",
      schema: { type: "string", enum: ["pending", "approved", "rejected", "transferred", "cancelled", "expired"] }
    });
  }
  if (path === "/api/prospects/:id/convert-to-lead") {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: "当前团队、当前登录业务员和候选客户范围内的人工转换幂等键；原值不会落库。",
      schema: {
        type: "string",
        minLength: 8,
        maxLength: 200,
        pattern: "^[A-Za-z0-9._:-]+$"
      }
    });
  }
  if (path === "/api/prospects/:id/convert-to-customer") {
    parameters.push({
      name: "Idempotency-Key",
      in: "header",
      required: true,
      description: "当前团队、当前登录业务员和候选客户范围内的人工客户入库幂等键；原值不会落库。",
      schema: {
        type: "string",
        minLength: 8,
        maxLength: 200,
        pattern: "^[A-Za-z0-9._:-]+$"
      }
    });
  }
  if (method !== "get" && (
    path === "/api/prospect-campaigns/:id"
    || path === "/api/prospect-campaigns/:id/versions"
    || path === "/api/prospect-campaigns/:id/strategies"
    || path === "/api/prospect-campaigns/:id/activate"
    || path === "/api/prospect-campaigns/:id/pause"
    || path === "/api/prospect-campaigns/:id/complete"
    || path === "/api/prospect-campaigns/:id/archive"
  )) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: "使用获客项目 GET/创建/上次修改响应中的 ETag，防止并发覆盖。",
      schema: {
        type: "string",
        example: "\"pc_00000000-0000-4000-8000-000000000000:1\""
      }
    });
  }
  if (method !== "get" && (
    path === "/api/prospect-schedules/:id/pause"
    || path === "/api/prospect-schedules/:id/resume"
    || path === "/api/prospect-schedules/:id"
  )) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: "使用定时计划创建或上次修改响应中的 ETag，防止并发覆盖。",
      schema: {
        type: "string",
        example: "\"psc_00000000-0000-4000-8000-000000000000:1\""
      }
    });
  }
  if (method !== "get" && (
    path === "/api/prospect-strategies/:id"
    || path === "/api/prospect-strategies/:id/approve"
    || path === "/api/prospect-strategies/:id/disable"
    || path === "/api/prospect-strategies/:id/runs"
    || path === "/api/prospect-strategies/:id/schedules"
  )) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: "使用策略 GET/创建/上次修改响应中的 ETag，防止并发覆盖。",
      schema: {
        type: "string",
        example: "\"ps_00000000-0000-4000-8000-000000000000:1\""
      }
    });
  }
  if (method !== "get" && (
    path === "/api/prospect-runs/:id/pause"
    || path === "/api/prospect-runs/:id/resume"
    || path === "/api/prospect-runs/:id/cancel"
  )) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: "使用 Run GET、创建或上次状态变更响应中的 ETag，防止并发状态覆盖。",
      schema: {
        type: "string",
        example: "\"pr_00000000-0000-4000-8000-000000000000:1\""
      }
    });
  }
  if (
    method === "post"
    && path === "/api/organization-identity-conflicts/:id/review"
  ) {
    parameters.push({
      name: "If-Match",
      in: "header",
      required: true,
      description: "使用冲突列表返回的 etag，避免两名管理员重复处理同一冲突。",
      schema: {
        type: "string",
        example:
          "\"organization-identity-conflict:oic_00000000-0000-4000-8000-000000000000:1\""
      }
    });
  }
  if (method === "get" && path === "/api/prospect-runs") {
    parameters.push(
      {
        name: "campaignId",
        in: "query",
        schema: { type: "string", maxLength: 80 }
      },
      {
        name: "strategyId",
        in: "query",
        schema: { type: "string", maxLength: 80 }
      },
      {
        name: "ownerId",
        in: "query",
        description: "经理和管理员可筛选本团队负责人；业务员仍只会得到当前归自己负责项目的运行。",
        schema: { type: "string", maxLength: 64 }
      },
      {
        name: "status",
        in: "query",
        schema: { type: "string", enum: ["queued", "paused", "cancelled"] }
      },
      {
        name: "cursor",
        in: "query",
        description: "绑定当前账号角色、团队和全部筛选条件的不透明签名游标。",
        schema: { type: "string", minLength: 1, maxLength: 2048 }
      },
      {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 100, default: 30 }
      }
    );
  }
  if (path === "/api/prospect-campaigns/:id/trade-observations") {
    parameters.push(
      {
        name: "providerId",
        in: "query",
        schema: { type: "string", maxLength: 80, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "reporterCode",
        in: "query",
        schema: { type: "string", maxLength: 16, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "partnerCode",
        in: "query",
        schema: { type: "string", maxLength: 16, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "flow",
        in: "query",
        schema: { type: "string", enum: ["import", "export"] }
      },
      {
        name: "classification",
        in: "query",
        schema: { type: "string", maxLength: 40, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "commodityCode",
        in: "query",
        schema: { type: "string", maxLength: 32, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "periodType",
        in: "query",
        description: "年度使用 annual，月度使用 monthly；若同时提供期间，格式必须一致。",
        schema: { type: "string", enum: ["annual", "monthly"] }
      },
      {
        name: "period",
        in: "query",
        description: "精确期间，年度为 YYYY，月度为 YYYY-MM；不能与期间区间同时使用。",
        schema: { type: "string", pattern: "^\\d{4}(?:-(?:0[1-9]|1[0-2]))?$" }
      },
      {
        name: "periodFrom",
        in: "query",
        description: "区间起点，必须与 periodTo 成对提供且期间类型相同。",
        schema: { type: "string", pattern: "^\\d{4}(?:-(?:0[1-9]|1[0-2]))?$" }
      },
      {
        name: "periodTo",
        in: "query",
        description: "区间终点，必须不早于 periodFrom。",
        schema: { type: "string", pattern: "^\\d{4}(?:-(?:0[1-9]|1[0-2]))?$" }
      },
      {
        name: "cursor",
        in: "query",
        description: "不透明分页游标，绑定当前账号、兼容项目引用、全部筛选条件和匹配数据集。",
        schema: { type: "string", minLength: 1, maxLength: 2048 }
      },
      {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 200, default: 50 }
      }
    );
  }
  if (path === "/api/prospect-campaigns/:id/market-opportunities") {
    parameters.push(
      {
        name: "batchId",
        in: "query",
        description: "显式读取当前登录人名下的历史事实批次；省略时严格读取最近一次计算事件指向的批次。",
        schema: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          pattern: "^[A-Za-z0-9._:-]+$"
        }
      },
      {
        name: "countryCode",
        in: "query",
        schema: { type: "string", maxLength: 16, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "classification",
        in: "query",
        schema: { type: "string", maxLength: 40, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "commodityCode",
        in: "query",
        schema: { type: "string", maxLength: 32, pattern: "^[A-Za-z0-9._-]+$" }
      },
      {
        name: "snapshotStatus",
        in: "query",
        schema: {
          type: "string",
          enum: ["metrics_ready", "insufficient_data"]
        }
      },
      {
        name: "cursor",
        in: "query",
        description: "不透明分页游标，绑定当前账号、项目、事实批次和全部筛选条件。",
        schema: { type: "string", minLength: 1, maxLength: 2048 }
      },
      {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: 100, default: 50 }
      }
    );
  }
  return parameters;
}

export function operationId(method: HttpMethod, path: string) {
  const suffix = path
    .replace(/^\/api\//, "")
    .replace(/:([A-Za-z0-9_]+)/g, "by-$1")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `${method}-${suffix}`;
}

export function securityFor(method: HttpMethod, path: string) {
  if (path === "/api/health" || path === "/api/auth/login" || path === "/api/auth/logout") return [];
  if (path === "/api/integrations/oauth/callback/:connectorCode") return [];
  if (path === "/api/integrations/webhooks/:connectorCode/:connectionPublicId") return [];
  if (path === "/api/wecom/commands/:callbackPublicId") return [];
  if (path === "/api/whatsapp/webhook/twilio") return [{ twilioSignature: [] }];
  if (method === "get") return [{ bearerAuth: [] }, { cookieAuth: [] }];
  return [{ bearerAuth: [] }, { cookieAuth: [], csrfToken: [] }];
}
