// 请求体 schema 推导（requestBodyFor）
import { HttpMethod } from "./paths.js";

export function requestBodyFor(method: HttpMethod, path: string) {
  if (method === "post" && path === "/api/wecom/commands/:callbackPublicId") {
    return {
      required: true,
      content: {
        "application/xml": {
          schema: { type: "string", description: "企业微信加密 XML 回调正文；服务端会先验签，再使用 EncodingAESKey 解密。" }
        }
      }
    };
  }
  if (method === "get" || method === "delete") return undefined;
  if (method === "put" && path === "/api/ai-engine/settings") {
    return {
      required: false,
      content: {
        "application/json": {
          schema: {
            type: "object",
            description: "AI 执行来源设置：默认背调来源、默认开发信来源，以及走 CLI 时用哪台 Runner 的哪个 CLI。只提交需要修改的字段。",
            properties: {
              researchSource: { type: "string", enum: ["crm", "ai", "cli"], description: "默认背调来源：crm=只分析 CRM 已有证据，ai=调用已配置的模型 API，cli=交给本机 WorkBuddy/Codex CLI 联网调研。" },
              emailSource: { type: "string", enum: ["template", "ai", "cli"], description: "默认开发信来源：template=规则模板，ai=调用已配置的模型 API，cli=交给本机 CLI 撰写。" },
              cliAdapter: { type: "string", enum: ["workbuddy", "codex"], description: "走 CLI 时首选哪个命令行 agent；执行机上首选的不可用、另一个可用时自动改用另一个。" },
              cliModel: { type: "string", description: "走 CLI 时使用的模型 ID（如 deepseek-v4.1-flash、deep-model、glm-5.3）。留空 = 跟随 CLI 自带默认。注意：CLI 自带的默认由**当前登录账号**决定（实测见过 fast-model、也见过 hy4-preview-f），换账号会变；系统出厂默认已固定为 deepseek-v4.1-flash，一般无需改动。可选清单见 GET 接口返回的 cliModels。" },
              cliEffort: { type: "string", enum: ["minimal", "low", "medium", "high", "xhigh", "max"], description: "走 CLI 时的思考档位；留空 = 跟随 CLI 默认。" },
              codexModel: { type: "string", maxLength: 64, description: "选用 Codex CLI 时使用的模型（Codex 自己的命名，出厂默认 gpt-5.6-sol）。留空 = 跟随本机 ~/.codex/config.toml；只接受字母数字与 . _ : -。cliModel 只用于 WorkBuddy CLI。" },
              codexEffort: { type: "string", enum: ["", "minimal", "low", "medium", "high"], description: "选用 Codex CLI 时的思考档位；留空 = 跟随 Codex 默认。" },
              cliWorkspace: { type: "string", maxLength: 1000, description: "CLI 执行的工作目录，必须是该 Runner 已授权的绝对路径；留空则用 Runner 的第一个授权目录。" },
              cliTimeoutSeconds: { type: "integer", minimum: 60, maximum: 86400, description: "单次 CLI 任务最长执行时间（秒），最长 24 小时。" },
              runnerId: { type: "string", maxLength: 80, description: "指定 Runner；留空表示自动选择一台在线且具备该 CLI 能力的机器。" }
            },
            additionalProperties: false
          }
        }
      }
    };
  }
  const schema = path === "/api/auth/login"
    ? {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: { type: "string", format: "email", description: "CRM 登录邮箱" },
          password: { type: "string", format: "password", description: "CRM 登录密码" },
          client: {
            type: "string",
            enum: ["web", "plugin"],
            description: "登录端。`plugin` = WhatsApp 扩展 / 本机插件（发一个月令牌、不写 cookie）；缺省 = 网页端 8 小时。"
          }
        },
          additionalProperties: false
        }
    : method === "post" && path === "/api/wecom-command/endpoints"
      ? {
          type: "object",
          required: ["connectionId", "corpId", "callbackToken", "encodingAesKey"],
          properties: {
            connectionId: { type: "string", minLength: 1, maxLength: 100 },
            teamId: { type: "string", maxLength: 64, description: "仅超级管理员代团队配置时可用。" },
            corpId: { type: "string", pattern: "^[A-Za-z0-9_-]{3,100}$" },
            callbackToken: { type: "string", minLength: 1, maxLength: 128, format: "password", writeOnly: true },
            encodingAesKey: { type: "string", pattern: "^[A-Za-z0-9]{43}$", format: "password", writeOnly: true }
          },
          additionalProperties: false
        }
    : path === "/api/v1/approval-workflows"
      ? {
          type: "object",
          required: ["code", "name", "businessType", "nodes"],
          properties: {
            code: { type: "string", minLength: 2, maxLength: 80 },
            name: { type: "string", minLength: 2, maxLength: 160 },
            businessType: { type: "string", enum: ["quote", "discount", "customer_transfer", "export", "commission", "custom"] },
            allowParallel: { type: "boolean", default: false },
            triggerConfig: { type: "object", additionalProperties: true },
            formSchema: { type: "object", additionalProperties: true },
            nodes: {
              type: "array", minItems: 1, maxItems: 12,
              items: {
                type: "object", required: ["name", "approverStrategy"], additionalProperties: false,
                properties: {
                  id: { type: "string", maxLength: 90 },
                  name: { type: "string", minLength: 1, maxLength: 120 },
                  approverStrategy: { type: "string", enum: ["specific_member", "role_in_tenant", "requester_manager", "permission_holder"] },
                  approverConfig: { type: "object", additionalProperties: true },
                  approvalMode: { type: "string", enum: ["single", "all", "any"], default: "single" }
                }
              }
            }
          },
          additionalProperties: false
        }
    : path === "/api/v1/approval-instances"
      ? {
          type: "object",
          required: ["workflowId", "title", "idempotencyKey"],
          properties: {
            workflowId: { type: "string", minLength: 1, maxLength: 90 },
            businessId: { type: "string", maxLength: 120, default: "" },
            title: { type: "string", minLength: 2, maxLength: 220 },
            summary: { type: "string", maxLength: 500, default: "" },
            formData: { type: "object", additionalProperties: true },
            businessSnapshot: { type: "object", additionalProperties: true },
            comment: { type: "string", maxLength: 1000, default: "" },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 160 }
          },
          additionalProperties: false
        }
    : (path === "/api/v1/approval-instances/:id/withdraw"
      || path === "/api/v1/approval-instances/:id/remind"
      || path === "/api/v1/approval-tasks/:id/comment")
      ? {
          type: "object", required: ["idempotencyKey"], additionalProperties: false,
          properties: {
            comment: { type: "string", maxLength: 1000, default: "" },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 160 }
          }
        }
    : path === "/api/v1/approval-tasks/:id/:decision"
      ? {
          type: "object", required: ["idempotencyKey"], additionalProperties: false,
          properties: {
            version: { type: "integer", minimum: 1 },
            comment: { type: "string", maxLength: 1000, default: "" },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 160 }
          }
        }
    : (path === "/api/v1/approval-tasks/:id/transfer"
      || path === "/api/v1/approval-tasks/:id/add-approver")
      ? {
          type: "object", required: ["membershipId", "idempotencyKey"], additionalProperties: false,
          properties: {
            membershipId: { type: "string", minLength: 1, maxLength: 90 },
            comment: { type: "string", maxLength: 1000, default: "" },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 160 }
          }
        }
    : method === "post" && path === "/api/wecom-command/bindings"
      ? {
          type: "object",
          required: ["connectionId", "wecomUserId", "crmUserId"],
          properties: {
            connectionId: { type: "string", minLength: 1, maxLength: 100 },
            teamId: { type: "string", maxLength: 64, description: "仅超级管理员代团队绑定时可用。" },
            wecomUserId: { type: "string", minLength: 1, maxLength: 128 },
            crmUserId: { type: "string", minLength: 1, maxLength: 64 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/connections"
      ? {
          type: "object",
          required: ["connectorId", "scope"],
          properties: {
            connectorId: { type: "string", maxLength: 64, description: "服务端目录中的连接器 ID，不接受自定义 URL。" },
            scope: { type: "string", enum: ["personal", "team", "platform"] },
            displayName: { type: "string", maxLength: 160 },
            credentials: {
              type: "object", maxProperties: 8, writeOnly: true,
              additionalProperties: { type: "string", maxLength: 2000, format: "password" },
              description: "仅 api_token 连接器需要；字段由目录 credentialFields 决定，值加密保存且不会回显。"
            }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/connections/:id/credentials"
      ? {
          type: "object", required: ["credentials"], additionalProperties: false,
          properties: {
            credentials: {
              type: "object", minProperties: 1, maxProperties: 8, writeOnly: true,
              additionalProperties: { type: "string", maxLength: 2000, format: "password" },
              description: "替换当前连接的加密 API 凭据；只允许处于需重新授权状态的连接。"
            }
          }
        }
    : method === "post" && path === "/api/integrations/connectors/private"
      ? {
          type: "object",
          required: ["name", "code", "manifest"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 160 },
            code: { type: "string", minLength: 3, maxLength: 100, pattern: "^[a-z][a-z0-9-]+$" },
            version: { type: "string", minLength: 1, maxLength: 40, default: "1.0.0" },
            description: { type: "string", maxLength: 1000 },
            teamId: { type: "string", maxLength: 64, description: "仅超级管理员代团队提交时可用。" },
            manifest: {
              type: "object",
              required: ["schemaVersion", "stage", "driver", "endpoint", "approvedHosts", "allowedPorts", "authentication"],
              properties: {
                schemaVersion: { type: "string", enum: ["1.0"] },
                stage: { type: "string", enum: ["available"] },
                driver: { type: "string", enum: ["native_mcp"] },
                endpoint: { type: "string", format: "uri", description: "生产环境必须使用 HTTPS，且主机和端口必须进入白名单。" },
                approvedHosts: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", maxLength: 253 } },
                allowedPorts: { type: "array", minItems: 1, maxItems: 10, items: { type: "integer", minimum: 1, maximum: 65535 } },
                authentication: { type: "string", enum: ["none", "oauth2"] },
                oauth: {
                  type: "object",
                  properties: {
                    clientId: { type: "string", maxLength: 300, description: "OAuth 公共客户端标识。" },
                    clientSecretEnv: { type: "string", pattern: "^INTEGRATION_[A-Z0-9_]+$", description: "仅允许环境变量引用，禁止提交明文密钥。" },
                    scopes: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", maxLength: 200 } }
                  },
                  additionalProperties: false
                },
                maxTools: { type: "integer", minimum: 1, maximum: 200, default: 200 }
              },
              additionalProperties: false
            }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/connectors/:id/review"
      ? {
          type: "object",
          required: ["decision"],
          properties: {
            decision: { type: "string", enum: ["approved", "rejected"] },
            note: { type: "string", maxLength: 1000 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/tools/:id/approve"
      ? {
          type: "object",
          required: ["stableAlias", "riskLevel", "permissionCode"],
          properties: {
            stableAlias: { type: "string", minLength: 3, maxLength: 120, pattern: "^[a-z][a-z0-9._:-]+$" },
            riskLevel: { type: "integer", minimum: 0, maximum: 5, description: "R0-R2 只读，R3-R5 写入；R4-R5 强制审批。" },
            permissionCode: { type: "string", minLength: 2, maxLength: 80 },
            fieldAllowlist: { type: "array", maxItems: 100, items: { type: "string", maxLength: 100 } },
            dailyCallLimit: { type: "integer", minimum: 1, maximum: 10000, default: 100 },
            allowedDataClasses: { type: "array", items: { type: "string", enum: ["public", "business", "personal", "sensitive"] } },
            approvalPolicy: { type: "string", enum: ["risk_based", "always"] },
            completionEvidence: { type: "array", items: { type: "string", enum: ["created_object_id", "external_receipt_id", "state_transition", "read_after_write_match", "delivery_acceptance", "file_artifact"] } }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/tools/:id/reject"
      ? {
          type: "object",
          properties: { note: { type: "string", maxLength: 500 } },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/connections/:id/confirm"
      ? {
          type: "object",
          properties: { transactionId: { type: "string", maxLength: 64 } },
          additionalProperties: false
        }
    : method === "post" && path === "/api/integrations/events/:id/link-customer"
      ? {
          type: "object",
          required: ["customerId"],
          properties: {
            customerId: {
              type: "string",
              minLength: 1,
              maxLength: 64,
              description: "当前账号可见的 CRM 客户 ID；业务员限本人客户，经理和管理员限本团队客户。"
            }
          },
          additionalProperties: false
        }
    : method === "post" && [
        "/api/integrations/microsoft/mail/send",
        "/api/integrations/google/mail/send"
      ].includes(path)
      ? {
          type: "object",
          required: ["customerId", "to", "subject", "body"],
          properties: {
            customerId: { type: "string", minLength: 1, maxLength: 64, description: "仅作 CRM 内部关联，不发送给外部邮箱服务。" },
            to: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", format: "email" } },
            cc: { type: "array", maxItems: 50, items: { type: "string", format: "email" } },
            subject: { type: "string", minLength: 1, maxLength: 255 },
            body: { type: "string", minLength: 1, maxLength: 50000 },
            bodyType: { type: "string", enum: ["text", "html"] },
            attachments: { type: "array", maxItems: 5, items: { type: "object", additionalProperties: false } },
            conversationId: { type: "string", maxLength: 500 },
            ...(path === "/api/integrations/google/mail/send" ? { inReplyTo: { type: "string", maxLength: 998 } } : {}),
            nextFollowAt: { type: "string", maxLength: 100 }
          },
          additionalProperties: false
        }
    : method === "post"
      && path === "/api/organization-identity-conflicts/:id/review"
      ? {
          type: "object",
          required: ["action", "note"],
          properties: {
            action: {
              type: "string",
              enum: ["keep_separate", "merge"],
              description: "保持独立或建立规范企业映射。"
            },
            canonicalOrganizationId: {
              type: "string",
              maxLength: 90,
              description:
                "action=merge 时必填，且必须是当前冲突内的候选企业；保持独立时必须为空。"
            },
            note: {
              type: "string",
              minLength: 2,
              maxLength: 1000,
              description: "不可覆盖的人工复核依据。"
            }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/organizations/:id/aliases"
      ? {
          type: "object",
          required: [
            "aliasType",
            "aliasName",
            "sourceLabel",
            "evidenceSummary"
          ],
          properties: {
            aliasType: {
              type: "string",
              enum: [
                "legal_name",
                "trading_name",
                "brand",
                "previous_name",
                "localized_name"
              ]
            },
            aliasName: { type: "string", minLength: 2, maxLength: 300 },
            locale: { type: "string", maxLength: 40 },
            jurisdiction: { type: "string", maxLength: 100 },
            sourceLabel: { type: "string", minLength: 2, maxLength: 120 },
            sourceReference: {
              type: "string",
              maxLength: 500,
              description: "来源记录编号或公开证据地址。"
            },
            evidenceSummary: {
              type: "string",
              minLength: 2,
              maxLength: 1000
            },
            verificationStatus: {
              type: "string",
              enum: ["reported", "verified"],
              default: "reported"
            },
            observedAt: { type: "string", format: "date-time" }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/organization-relations"
      ? {
          type: "object",
          required: [
            "sourceOrganizationId",
            "targetOrganizationId",
            "relationType",
            "sourceLabel",
            "evidenceSummary"
          ],
          properties: {
            sourceOrganizationId: { type: "string", maxLength: 90 },
            targetOrganizationId: { type: "string", maxLength: 90 },
            relationType: {
              type: "string",
              enum: [
                "direct_parent",
                "ultimate_parent",
                "branch_of",
                "brand_of",
                "affiliate"
              ],
              description:
                "方向固定为来源企业指向母公司、最终母公司、所属分支、所属品牌主体或关联企业。"
            },
            sourceLabel: { type: "string", minLength: 2, maxLength: 120 },
            sourceReference: {
              type: "string",
              maxLength: 500,
              description: "来源记录编号或公开证据地址。"
            },
            evidenceSummary: {
              type: "string",
              minLength: 2,
              maxLength: 1000
            },
            verificationStatus: {
              type: "string",
              enum: ["reported", "verified"],
              default: "reported"
            },
            observedAt: { type: "string", format: "date-time" }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospects/:id/convert-to-lead"
      ? {
          type: "object",
          required: [
            "operationCode",
            "decisionId",
            "mode",
            "existingLeadId",
            "company",
            "contact",
            "country",
            "intent",
            "estimatedAmount",
            "nextFollowAt",
            "remark"
          ],
          properties: {
            operationCode: {
              type: "string",
              enum: ["convert_prospect_to_lead_v1"]
            },
            decisionId: {
              type: "string",
              minLength: 1,
              maxLength: 90,
              description: "当前登录业务员本人完成的、仍有效的人工可联系批准记录。"
            },
            mode: {
              type: "string",
              enum: ["create_new", "link_existing"]
            },
            existingLeadId: {
              type: "string",
              maxLength: 64,
              description: "link_existing 时必填，且必须是当前登录业务员自己的未删除线索；create_new 时必须为空。"
            },
            company: { type: "string", maxLength: 200 },
            contact: { type: "string", maxLength: 100 },
            country: { type: "string", maxLength: 80 },
            intent: {
              type: "string",
              enum: ["高", "中", "低"]
            },
            estimatedAmount: {
              type: "number",
              minimum: 0,
              maximum: 999999999999
            },
            nextFollowAt: { type: "string", maxLength: 100 },
            remark: { type: "string", maxLength: 2000 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospects/:id/convert-to-customer"
      ? {
          type: "object",
          required: ["operationCode", "leadId", "mode"],
          properties: {
            operationCode: {
              type: "string",
              enum: ["convert_prospect_to_customer_v1"]
            },
            leadId: {
              type: "string",
              minLength: 1,
              maxLength: 64,
              description: "该候选客户此前通过可信来源链关联的、当前登录业务员本人的线索。"
            },
            mode: {
              type: "string",
              enum: ["create_new", "link_existing"]
            },
            existingCustomerId: {
              type: "string",
              maxLength: 64,
              description: "link_existing 时必填，且必须是当前登录业务员自己的客户；create_new 时必须为空。"
            },
            company: {
              type: "string",
              maxLength: 200,
              description: "仅 create_new 可选；为空时沿用线索公司名。"
            },
            contact: {
              type: "string",
              maxLength: 100,
              description: "仅 create_new 可选；为空时沿用线索联系人。"
            },
            country: {
              type: "string",
              maxLength: 80,
              description: "仅 create_new 可选；为空时沿用线索国家。"
            },
            nextReminder: {
              type: "string",
              maxLength: 100,
              description: "仅 create_new 可选；为空时沿用线索下次跟进时间。"
            }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospect-campaigns"
      ? {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 160 },
            ownerId: {
              type: "string",
              maxLength: 64,
              description: "仅经理或管理员可指定本团队有效负责人；业务员默认本人。"
            },
            snapshot: { $ref: "#/components/schemas/ProspectCampaignSnapshotInput" }
          },
          additionalProperties: false
        }
    : method === "patch" && path === "/api/prospect-campaigns/:id"
      ? {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 160 },
            ownerId: {
              type: "string",
              maxLength: 64,
              description: "仅经理或管理员可转交给本团队有效负责人。"
            },
            reason: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospect-campaigns/:id/versions"
      ? {
          type: "object",
          required: ["snapshot"],
          properties: {
            snapshot: { $ref: "#/components/schemas/ProspectCampaignSnapshotInput" },
            changeSummary: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospect-campaigns/:id/strategies"
      ? {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 160 },
            query: { $ref: "#/components/schemas/ProspectStrategyQueryInput" },
            providerPlan: {
              type: "array",
              maxItems: 30,
              items: { $ref: "#/components/schemas/ProspectStrategyProviderPlanItem" }
            },
            copyFromStrategyId: {
              type: "string",
              pattern: "^ps_[0-9a-fA-F-]{36}$",
              description: "复制同一项目中可见的历史策略为当前版本草稿；使用时不能同时提交 query 或 providerPlan。"
            }
          },
          additionalProperties: false
        }
    : method === "patch" && path === "/api/prospect-strategies/:id"
      ? {
          type: "object",
          properties: {
            name: { type: "string", minLength: 1, maxLength: 160 },
            query: { $ref: "#/components/schemas/ProspectStrategyQueryInput" },
            providerPlan: {
              type: "array",
              maxItems: 30,
              items: { $ref: "#/components/schemas/ProspectStrategyProviderPlanItem" }
            },
            reason: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : method === "post" && path === "/api/prospect-strategies/:id/preview"
      ? {
          type: "object",
          properties: {
            query: { $ref: "#/components/schemas/ProspectStrategyQueryInput" },
            providerPlan: {
              type: "array",
              maxItems: 30,
              items: { $ref: "#/components/schemas/ProspectStrategyProviderPlanItem" }
            }
          },
          additionalProperties: false
        }
    : method === "post" && (
      path === "/api/prospect-strategies/:id/approve"
      || path === "/api/prospect-strategies/:id/disable"
    )
      ? {
          type: "object",
          properties: {
            reason: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : method === "post" && (
      path === "/api/prospect-strategies/:id/runs"
      || path === "/api/prospect-runs/:id/pause"
      || path === "/api/prospect-runs/:id/resume"
      || path === "/api/prospect-runs/:id/cancel"
    )
      ? {
          type: "object",
          properties: {
            reason: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : method === "post" && (
      path === "/api/prospect-campaigns/:id/activate"
      || path === "/api/prospect-campaigns/:id/pause"
      || path === "/api/prospect-campaigns/:id/complete"
      || path === "/api/prospect-campaigns/:id/archive"
    )
      ? {
          type: "object",
          properties: {
            reason: { type: "string", maxLength: 500 }
          },
          additionalProperties: false
        }
    : path === "/api/prospect-campaigns/:id/market-analysis-runs"
      ? {
          type: "object",
          required: [
            "reporterCodes",
            "partnerCodes",
            "flow",
            "hsVersion",
            "commodityCodes",
            "periods",
            "frequency"
          ],
          properties: {
            providerId: { type: "string", default: "un_comtrade", example: "un_comtrade" },
            reporterCodes: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              description: "代码体系由 Provider 决定：un_comtrade 使用 1 至 3 位 UN 代码；us_census_trade 当前仅接受 842。",
              items: { type: "string", pattern: "^\\d{1,4}$" },
              example: ["842"]
            },
            partnerCodes: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              description: "代码体系由 Provider 决定：un_comtrade 使用 1 至 3 位 UN 代码；us_census_trade 严格使用单个 4 位 Census CTY_CODE。",
              items: { type: "string", pattern: "^\\d{1,4}$" },
              example: ["0"]
            },
            flow: { type: "string", enum: ["import", "export"], example: "import" },
            hsVersion: { type: "string", enum: ["HS", "HS2017", "HS2022"], example: "HS2022" },
            commodityCodes: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              items: { type: "string", pattern: "^\\d{2,6}$" },
              example: ["940542"]
            },
            periods: {
              type: "array",
              minItems: 1,
              maxItems: 36,
              items: { type: "string", pattern: "^\\d{4}(?:\\d{2})?$" },
              example: ["2023"]
            },
            frequency: { type: "string", enum: ["annual", "monthly"], example: "annual" },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 500 }
          },
          additionalProperties: false
        }
    : {
        type: "object",
        description: "字段以对应业务页面提交内容为准；服务端会继续执行 Zod 参数校验。",
        additionalProperties: true
      };
  return {
    required: path.startsWith("/api/prospect-campaigns")
      || path.startsWith("/api/prospect-strategies")
      || path.startsWith("/api/prospect-runs")
      || path === "/api/organization-identity-conflicts/:id/review"
      || path === "/api/organizations/:id/aliases"
      || path === "/api/organization-relations"
      || path === "/api/integrations/connections"
      || path === "/api/wecom-command/endpoints"
      || path === "/api/wecom-command/bindings"
      || path === "/api/integrations/connectors/private"
      || path === "/api/integrations/connectors/:id/review"
      || path === "/api/integrations/tools/:id/approve"
      || path === "/api/integrations/tools/:id/reject"
      || path === "/api/integrations/microsoft/mail/send"
      || path === "/api/integrations/google/mail/send"
      || path === "/api/v1/approval-workflows"
      || path === "/api/v1/approval-instances"
      || path === "/api/v1/approval-instances/:id/withdraw"
      || path === "/api/v1/approval-instances/:id/remind"
      || path === "/api/v1/approval-tasks/:id/:decision"
      || path === "/api/v1/approval-tasks/:id/transfer"
      || path === "/api/v1/approval-tasks/:id/add-approver"
      || path === "/api/v1/approval-tasks/:id/comment",
    content: {
      "application/json": { schema }
    }
  };
}
