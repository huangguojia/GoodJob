export type AgentOperationRisk = "read" | "write" | "external";
export type AgentAuthorizationPolicy =
  | "read_only"
  | "direct_user_intent"
  | "explicit_confirmation"
  | "frozen_payload_confirmation";

export interface AgentCompletionEvidence {
  type: "response" | "created_object_id" | "deleted_object";
  responsePaths?: string[];
  description: string;
}

export interface AgentOperationContract {
  version: "1.0";
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  operation: string;
  entity: string;
  intentExamples: string[];
  requestSchema: Record<string, unknown> | null;
  risk: AgentOperationRisk;
  authorizationPolicy: AgentAuthorizationPolicy;
  completionEvidence: AgentCompletionEvidence;
  refreshView: string;
  guidance: string;
  schemaSource: "registry" | "openapi" | "none";
  executable: boolean;
}

interface AgentApiBusinessContract {
  schema: Record<string, unknown>;
  guidance: string;
}

type JsonSchema = Record<string, unknown>;

const string = (options: JsonSchema = {}): JsonSchema => ({ type: "string", ...options });
const number = (options: JsonSchema = {}): JsonSchema => ({ type: "number", ...options });
const integer = (options: JsonSchema = {}): JsonSchema => ({ type: "integer", ...options });
const boolean = (options: JsonSchema = {}): JsonSchema => ({ type: "boolean", ...options });
const array = (items: JsonSchema, options: JsonSchema = {}): JsonSchema => ({ type: "array", items, ...options });
const oneOf = (...values: string[]): JsonSchema => ({ type: "string", enum: values });

const objectSchema = (required: string[], properties: Record<string, JsonSchema>): JsonSchema => ({
  type: "object",
  required,
  properties,
  additionalProperties: false
});

const emptySchema = objectSchema([], {});
const reasonSchema = objectSchema([], { reason: string({ maxLength: 1000, default: "" }) });
const idsSchema = objectSchema(["ids"], { ids: array(string({ minLength: 1 }), { minItems: 1, maxItems: 200 }) });
const hitIdsSchema = objectSchema(["hitIds"], {
  hitIds: array(string({ minLength: 1, maxLength: 100, pattern: "^[A-Za-z0-9._:-]+$" }), { minItems: 1, maxItems: 200 })
});

const customerFields: Record<string, JsonSchema> = {
  company: string({ minLength: 1 }),
  country: string({ minLength: 1, default: "未知" }),
  contact: string({ minLength: 1, default: "待维护" }),
  whatsapp: string({ pattern: "^\\+[1-9]\\d{6,14}$|^$", default: "", description: "没有真实号码时必须留空" }),
  stage: string({ minLength: 1, default: "询盘" }),
  amount: integer({ minimum: 0, default: 0 }),
  health: integer({ minimum: 0, maximum: 100, default: 72 }),
  grade: oneOf("A", "B", "C", "D"),
  lifecycleStatus: oneOf("open", "won"),
  nextReminder: string({ minLength: 1 }),
  wecomBound: boolean(),
  billingName: string({ default: "" }),
  billingAddress: string({ default: "" }),
  documentContact: string({ default: "" }),
  phone: string({ default: "" }),
  email: string({ default: "" }),
  website: string({ default: "" }),
  defaultPortDischarge: string({ default: "" }),
  defaultIncoterm: string({ default: "" }),
  defaultPaymentTerm: string({ default: "" }),
  // 客户池（米欧试点）表单字段
  customerType: string({ maxLength: 40, description: "客户类型，如 直客 / 同行" }),
  employeeCount: string({ maxLength: 40 }),
  contactTitle: string({ maxLength: 120 }),
  phoneNumbers: array(objectSchema(["number"], { type: oneOf("office", "mobile", "other"), number: string({ minLength: 1, maxLength: 40 }) }), { maxItems: 10 }),
  emailAddresses: array(string({ minLength: 3, maxLength: 160 }), { maxItems: 10 }),
  landline: string({ maxLength: 40 }),
  qq: string({ maxLength: 40 }),
  wechat: string({ maxLength: 100 }),
  otherNotes: string({ maxLength: 2000, description: "其他线索，如货代协会会员号" }),
  businessCardImageId: string({ maxLength: 80 })
};

const supplierFields: Record<string, JsonSchema> = {
  code: string({ default: "", maxLength: 40 }),
  company: string({ minLength: 1, maxLength: 200 }),
  companyFullName: string({ default: "", maxLength: 200 }),
  country: string({ default: "", maxLength: 80 }),
  category: string({ default: "", maxLength: 300 }),
  contact: string({ default: "", maxLength: 120 }),
  phone: string({ default: "", maxLength: 80 }),
  email: string({ default: "", maxLength: 160 }),
  wechat: string({ default: "", maxLength: 80 }),
  website: string({ default: "", maxLength: 255 }),
  address: string({ default: "", maxLength: 500 }),
  paymentTerm: string({ default: "", maxLength: 200 }),
  leadTimeDays: integer({ minimum: 0, maximum: 3650, default: 0 }),
  grade: oneOf("A", "B", "C", "D"),
  status: oneOf("active", "evaluating", "paused"),
  source: string({ default: "手动新增", maxLength: 120 }),
  remark: string({ default: "", maxLength: 2000 })
};

const packagingPlanItemFields: Record<string, JsonSchema> = {
  id: string({ default: "", maxLength: 80 }),
  label: string({ default: "", maxLength: 120, description: "包装类型，例如 加固出口木箱" }),
  contents: string({ default: "", maxLength: 300, description: "箱内物品，例如 主机框架 / Main frame" }),
  model: string({ default: "", maxLength: 120, description: "归属设备或货号，例如 JW-T7 PRO #1" }),
  lengthCm: number({ minimum: 0, maximum: 1000, default: 0 }),
  widthCm: number({ minimum: 0, maximum: 1000, default: 0 }),
  heightCm: number({ minimum: 0, maximum: 1000, default: 0 }),
  netWeightKg: number({ minimum: 0, maximum: 100000, default: 0 }),
  grossWeightKg: number({ minimum: 0, maximum: 100000, default: 0 })
};

const packagingPlanFields: Record<string, JsonSchema> = {
  code: string({ default: "", maxLength: 40, description: "留空按 PKG-0001 顺延生成" }),
  name: string({ minLength: 1, maxLength: 200 }),
  scope: oneOf("general", "product"),
  productId: string({ default: "", maxLength: 80 }),
  productName: string({ default: "", maxLength: 200 }),
  productModel: string({ default: "", maxLength: 120 }),
  summary: string({ default: "", maxLength: 300 }),
  remark: string({ default: "", maxLength: 2000 }),
  items: array(objectSchema([], packagingPlanItemFields), { maxItems: 60 })
};

const leadFields: Record<string, JsonSchema> = {
  company: string({ minLength: 1 }), contact: string({ default: "" }), country: string({ default: "" }),
  email: string({ default: "" }), phone: string({ default: "" }), wechat: string({ default: "" }),
  source: string({ default: "手动录入" }), intent: oneOf("高", "中", "低"), stage: string({ default: "新线索" }),
  estimatedAmount: number({ minimum: 0, default: 0 }), nextFollowAt: string({ default: "" }), remark: string({ default: "" }), inquiryContent: string({ default: "", maxLength: 20000 }),
  sourceType: oneOf("outbound", "inbound", "offline", "referral", "import"), sourceChannel: string({ default: "manual", maxLength: 80 }),
  sourceCampaign: string({ default: "", maxLength: 120 }), externalId: string({ default: "", maxLength: 180 }), sourceUrl: string({ default: "", maxLength: 500 })
};

const dealFields: Record<string, JsonSchema> = {
  customerId: string({ minLength: 1 }), title: string({ minLength: 1 }), product: string({ minLength: 1, maxLength: 200 }),
  quantity: integer({ minimum: 0, default: 0 }), unitPrice: number({ minimum: 0, default: 0 }), amount: number({ minimum: 0 }),
  items: array(objectSchema(["product", "quantity", "unitPrice"], { id: string({ maxLength: 64 }), productId: string({ maxLength: 64 }), product: string({ minLength: 1, maxLength: 500 }), model: string({ maxLength: 200 }), quantity: number({ minimum: 0 }), unitPrice: number({ minimum: 0 }) }), { minItems: 1, maxItems: 50 }),
  currency: string({ pattern: "^[A-Z]{3}$", default: "USD" }), nextAction: string({ minLength: 1 }), nextActionAt: string({ minLength: 1 }),
  expectedCloseAt: string({ default: "" }), recommendationId: string({ default: "", maxLength: 90 }),
  packagingPlanId: string({ default: "", maxLength: 80 })
};

const todoFields: Record<string, JsonSchema> = {
  title: string({ minLength: 1 }), type: oneOf("customer", "knowledge", "exam", "ocr", "other"),
  priority: oneOf("high", "medium", "normal"), dueAt: string({ default: "" }), related: string({ default: "" }),
  done: boolean(), status: oneOf("pending", "in_progress"), pinState: oneOf("top", "bottom", ""), sortOrder: number(),
  historyAt: string(), snoozeReason: string({ maxLength: 255 }), completionResult: string({ maxLength: 255 })
};

const planTaskFields: Record<string, JsonSchema> = {
  title: string({ minLength: 1 }), phase: string({ minLength: 1, default: "计划任务" }), category: string({ minLength: 1, default: "客户开发" }),
  priority: oneOf("high", "medium", "normal"), status: oneOf("planned", "active"), dueAt: string({ pattern: "^$|^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$" }),
  target: string(), description: string(), customerId: string(), leadId: string(), dealId: string()
};

const planTemplateFields: Record<string, JsonSchema> = {
  section: oneOf("knowledge", "persona", "execution"), title: string({ minLength: 1 }), summary: string(), output: string(), badge: string(), badgeTone: string(),
  phase: string({ minLength: 1 }), category: string({ minLength: 1 }), priority: oneOf("high", "medium", "normal"), target: string(), description: string(), sortOrder: integer()
};

const memoryFields: Record<string, JsonSchema> = {
  type: oneOf("user_preference", "company_knowledge", "customer_memory", "team_playbook"), scope: oneOf("personal", "team", "customer", "company"),
  subjectId: string({ maxLength: 120 }), title: string({ minLength: 2, maxLength: 120 }), content: string({ minLength: 2, maxLength: 2000 }),
  sourceType: oneOf("crm", "manual", "agent", "playbook"), sourceId: string({ maxLength: 160 }), confidence: integer({ minimum: 0, maximum: 100 }), expiresAt: string({ maxLength: 40 })
};

const knowledgeFields: Record<string, JsonSchema> = {
  kind: oneOf("module", "workflow", "policy", "field", "playbook", "failure_case"), scope: oneOf("team", "company"), module: string({ minLength: 2, maxLength: 80 }),
  title: string({ minLength: 2, maxLength: 160 }), summary: string({ minLength: 2, maxLength: 500 }), content: string({ minLength: 10, maxLength: 8000 }),
  keywords: array(string({ minLength: 1, maxLength: 80 }), { maxItems: 40 }), permissionCodes: array(string({ minLength: 3, maxLength: 120 }), { minItems: 1, maxItems: 30 }),
  toolRefs: array(string({ minLength: 2, maxLength: 120 }), { maxItems: 40 }), successCriteria: array(string({ minLength: 2, maxLength: 300 }), { maxItems: 20 }),
  failureCases: array(string({ minLength: 2, maxLength: 300 }), { maxItems: 20 }), sourceType: oneOf("manual", "agent_feedback"), sourceId: string({ maxLength: 160 })
};

const skillResourceFields: Record<string, JsonSchema> = {
  name: string({ minLength: 1, maxLength: 160 }), category: string({ minLength: 1, maxLength: 100 }),
  version: string({ minLength: 1, maxLength: 40 }), summary: string({ minLength: 1, maxLength: 1200 }),
  usageGuide: string({ maxLength: 8000 }), trainingGuide: string({ maxLength: 12000 }),
  optimizationAdvice: string({ maxLength: 12000 }), acquisitionInstructions: string({ maxLength: 4000 }),
  downloadUrl: string({ format: "uri", maxLength: 2048 }), extractionCode: string({ maxLength: 64 }),
  tags: array(string({ minLength: 1, maxLength: 60 }), { maxItems: 30 }), author: string({ maxLength: 120 }),
  license: string({ maxLength: 120 })
};

const triggerFields: Record<string, JsonSchema> = {
  name: string({ minLength: 2, maxLength: 120 }),
  eventType: oneOf("lead_overdue", "customer_reply", "stalled_deal", "next_action_due", "health_decline", "communication_unread", "prospect_completed"),
  mode: oneOf("notify", "internal", "approval"), intervalMinutes: integer({ minimum: 5, maximum: 10080 }), thresholdDays: integer({ minimum: 1, maximum: 180 }),
  healthBelow: integer({ minimum: 0, maximum: 100 }), maxPerScan: integer({ minimum: 1, maximum: 20 })
};

const productFields: Record<string, JsonSchema> = {
  id: string({ minLength: 1, maxLength: 64 }),
  nameZh: string({ minLength: 1, maxLength: 200 }),
  nameEn: string({ maxLength: 200 }),
  model: string({ maxLength: 200 }),
  category: string({ maxLength: 80 }),
  unit: string({ maxLength: 20 }),
  price: number({ minimum: 0 }),
  currency: string({ minLength: 1, maxLength: 10 }),
  hsCode: string({ maxLength: 40 }),
  descriptionZh: string({ maxLength: 4000 }),
  descriptionEn: string({ maxLength: 4000 }),
  tags: array(string({ maxLength: 60 }), { maxItems: 30 }),
  imageUrl: string({ maxLength: 512 }),
  sku: string({ maxLength: 64 }),
  material: string({ maxLength: 120 }),
  color: string({ maxLength: 120 }),
  sizeSpec: string({ maxLength: 200 }),
  netWeight: number({ minimum: 0 }),
  packLength: number({ minimum: 0 }),
  packWidth: number({ minimum: 0 }),
  packHeight: number({ minimum: 0 }),
  packWeight: number({ minimum: 0 }),
  unitsPerCarton: integer({ minimum: 0, maximum: 1000000 })
};

const shipmentItemSchema = objectSchema([], {
  id: string({ minLength: 1, maxLength: 120 }),
  productName: string({ maxLength: 200 }),
  model: string({ maxLength: 200 }),
  hsCode: string({ maxLength: 40 }),
  quantity: number({ minimum: 0 }),
  unit: string({ maxLength: 20 }),
  netWeight: number({ minimum: 0 }),
  grossWeight: number({ minimum: 0 }),
  length: number({ minimum: 0 }),
  width: number({ minimum: 0 }),
  height: number({ minimum: 0 }),
  volume: number({ minimum: 0 }),
  note: string({ maxLength: 500 })
});

const shipmentFields: Record<string, JsonSchema> = {
  id: string({ minLength: 1, maxLength: 64 }),
  shipmentNo: string({ maxLength: 80 }),
  dealId: string({ maxLength: 64 }),
  dealTitle: string({ maxLength: 200 }),
  customerName: string({ maxLength: 200 }),
  courier: string({ maxLength: 40 }),
  trackingCode: string({ maxLength: 120 }),
  trackingImageUrl: string({ maxLength: 512 }),
  status: oneOf("draft", "shipped", "in_transit", "delivered", "exception"),
  shippedAt: string({ maxLength: 40 }),
  estimatedArrival: string({ maxLength: 40 }),
  note: string({ maxLength: 4000 }),
  items: array(shipmentItemSchema, { maxItems: 100 })
};

const registry: Record<string, AgentApiBusinessContract> = {};
const define = (key: string, schema: JsonSchema, guidance: string) => { registry[key] = { schema, guidance }; };
const defineMany = (keys: string[], schema: JsonSchema, guidance: string) => keys.forEach((key) => define(key, schema, guidance));

define("POST /api/customers", objectSchema(["company"], { ...customerFields, placeInPublicPool: boolean({ description: "保存后直接放入公海" }) }), "创建客户。用户允许补齐时只能使用明确的待维护默认值，不得编造真实联系方式；响应 customer.id 是完成证据。");
define("PATCH /api/customers/{id}", objectSchema([], customerFields), "更新当前账号有写权限的客户；只提交用户要求修改的字段。");
// ---- 客户池（米欧试点）：加价口径 / DDP 报价 / 拜访记录 / 联系人 / 话术模板 / 名片 / 回收规则 ----
const markupRuleFields: Record<string, JsonSchema> = {
  feeType: oneOf("clearance", "delivery", "ocean"),
  matchBy: oneOf("customer", "product", "customerType", "carrier"),
  keyword: string({ maxLength: 120 }),
  isDefault: boolean(),
  amount: number({ minimum: 0, maximum: 1_000_000 }),
  currency: string({ maxLength: 8 }),
  note: string({ maxLength: 500 })
};
const ddpQuoteInputSchema = objectSchema(["product", "containerType", "clearanceCost", "deliveryCost", "oceanCost"], {
  customerId: string({ maxLength: 64 }),
  customerName: string({ maxLength: 200 }),
  customerType: string({ maxLength: 40 }),
  product: string({ minLength: 1, maxLength: 200 }),
  hsCode: string({ maxLength: 40 }),
  declaredValue: number({ minimum: 0 }),
  declaredCurrency: string({ maxLength: 8 }),
  containerType: string({ minLength: 1, maxLength: 10 }),
  destinationAddress: string({ maxLength: 300 }),
  port: string({ maxLength: 80 }),
  carrier: string({ maxLength: 80 }),
  clearanceCost: number({ minimum: 0, description: "清关+关税全包 成本价，必须来自用户给的采购价" }),
  deliveryCost: number({ minimum: 0 }),
  oceanCost: number({ minimum: 0 }),
  accessorials: objectSchema([], {
    chassisPerDay: number({ minimum: 0 }), prepull: number({ minimum: 0 }), storagePerDay: number({ minimum: 0 }),
    waitingPerHour: number({ minimum: 0 }), chassisSplit: number({ minimum: 0 })
  }),
  remark: string({ maxLength: 1000 })
});
const visitFields: Record<string, JsonSchema> = {
  customerId: string({ minLength: 1, maxLength: 64 }),
  contactName: string({ maxLength: 120 }),
  visitAt: string({ minLength: 1, maxLength: 40 }),
  method: string({ maxLength: 20 }),
  location: string({ maxLength: 200 }),
  purpose: string({ maxLength: 200 }),
  content: string({ maxLength: 4000 }),
  result: string({ maxLength: 1000 }),
  nextStep: string({ maxLength: 1000 }),
  nextVisitAt: string({ maxLength: 40 })
};
const poolContactFields: Record<string, JsonSchema> = {
  customerId: string({ minLength: 1, maxLength: 64 }),
  name: string({ minLength: 1, maxLength: 120 }),
  title: string({ maxLength: 120 }),
  phoneNumbers: array(objectSchema(["number"], { type: oneOf("office", "mobile", "other"), number: string({ minLength: 1, maxLength: 40 }) }), { maxItems: 10 }),
  emailAddresses: array(string({ minLength: 3, maxLength: 160 }), { maxItems: 10 }),
  wechat: string({ maxLength: 100 }),
  qq: string({ maxLength: 40 }),
  isPrimary: boolean(),
  remark: string({ maxLength: 1000 })
};
const scriptFields: Record<string, JsonSchema> = {
  title: string({ minLength: 1, maxLength: 120 }),
  category: string({ maxLength: 20 }),
  content: string({ minLength: 1, maxLength: 8000 }),
  isDefaultQuoteTemplate: boolean()
};
define("POST /api/customer-pool/markup-rules", objectSchema(["amount"], markupRuleFields), "新建加价口径（主管 / 管理员）。金额只能用用户明确说出的数字；响应 rule.id 是完成证据。");
define("PATCH /api/customer-pool/markup-rules/{id}", objectSchema([], markupRuleFields), "修改加价口径金额或关键字；只提交用户要求修改的字段。");
define("DELETE /api/customer-pool/markup-rules/{id}", emptySchema, "删除一条加价口径，需要明确确认；之后报价不再套用这条。");
define("POST /api/customer-pool/markup-rules/import-json", objectSchema(["json"], { json: string({ minLength: 2, maxLength: 200_000, description: "rules.json 原文（含 clearance_markup_by_product）" }) }), "导入报价助手 rules.json 里的 clearance_markup_by_product；同名覆盖金额，不删除其它口径。");
define("POST /api/customer-pool/markup-rules/preview", objectSchema([], { product: string({ maxLength: 200 }), customerName: string({ maxLength: 200 }), customerType: string({ maxLength: 40 }), carrier: string({ maxLength: 80 }) }), "只读试算：给品名 / 客户，返回会命中的加价口径和原因。");
define("POST /api/customer-pool/quotes/preview", objectSchema(["input"], { input: ddpQuoteInputSchema, templateId: string({ maxLength: 80 }) }), "只读试算 DDP 报价：加价由服务端按口径确定性套用，不得自行计算或改写金额。");
define("POST /api/customer-pool/quotes", objectSchema(["input"], { input: ddpQuoteInputSchema, templateId: string({ maxLength: 80 }), submit: boolean() }), "保存 DDP 报价单（草稿或提交审批）。只有主管批准后才能发给客户；响应 quote.id 是完成证据。");
define("POST /api/customer-pool/quotes/{id}/submit", emptySchema, "把草稿报价单提交主管审批。");
define("DELETE /api/customer-pool/quotes/{id}", emptySchema, "删除未批准的报价单，需要明确确认。");
define("POST /api/customer-pool/visits", objectSchema(["customerId", "visitAt"], visitFields), "记录一次真实拜访（同时写入客户跟进时间线）；响应 visit.id 是完成证据。");
define("PATCH /api/customer-pool/visits/{id}", objectSchema([], visitFields), "修改拜访记录；只提交用户要求修改的字段。");
define("DELETE /api/customer-pool/visits/{id}", emptySchema, "删除拜访记录及其同步的跟进记录，需要明确确认。");
define("POST /api/customer-pool/contacts", objectSchema(["customerId", "name"], poolContactFields), "给客户新增联系人；联系方式拿不到就留空，不得编造。");
define("PATCH /api/customer-pool/contacts/{id}", objectSchema([], poolContactFields), "修改联系人；只提交用户要求修改的字段。");
define("DELETE /api/customer-pool/contacts/{id}", emptySchema, "删除联系人，需要明确确认。");
define("POST /api/customer-pool/scripts", objectSchema(["title", "content"], scriptFields), "新建话术模板（主管 / 管理员）。");
define("PATCH /api/customer-pool/scripts/{id}", objectSchema([], scriptFields), "修改话术模板。");
define("DELETE /api/customer-pool/scripts/{id}", emptySchema, "删除话术模板，需要明确确认。");
define("POST /api/customer-pool/business-card/recognize", objectSchema(["dataUrl"], { dataUrl: string({ minLength: 30, maxLength: 4_000_000 }) }), "把用户上传的名片照片交给已配置的视觉模型识别并回填表单；不自动建客户，结果须人工核对。");
define("PUT /api/customer-pool/recovery/settings", objectSchema(["firstContactDays", "followUpDays", "noDealDays", "extensionDays", "maxExtensions"], {
  firstContactDays: integer({ minimum: 0, maximum: 365 }), followUpDays: integer({ minimum: 0, maximum: 365 }),
  noDealDays: integer({ minimum: 0, maximum: 3650 }), extensionDays: integer({ minimum: 0, maximum: 365 }),
  maxExtensions: integer({ minimum: 0, maximum: 5 }), autoRun: boolean()
}), "修改公海回收规则（主管 / 管理员），需要明确确认。");
define("POST /api/customer-pool/recovery/run", emptySchema, "按回收规则把到期客户收回公海，需要展示待回收清单并单独确认。");
define("POST /api/customer-pool/customers/{id}/extend", emptySchema, "为未成交客户申请一次延长（每个客户次数有限），需要明确确认。");
define("POST /api/customers/{id}/release", objectSchema(["reason"], { reason: string({ minLength: 2, maxLength: 500 }), expectedVersion: integer({ minimum: 0 }) }), "释放客户到公池；必须说明原因并再次确认。");
define("POST /api/customers/{id}/claim", objectSchema([], { expectedVersion: integer({ minimum: 0 }) }), "领取公池客户；使用列表返回的真实客户 ID 和版本。");
define("POST /api/customers/bulk-delete", idsSchema, "批量删除客户会连带清理关联数据，必须展示完整 ID 清单并单独确认。");
define("POST /api/suppliers", objectSchema(["company"], supplierFields), "创建供应商档案。只登记用户提供或有来源的事实，联系方式拿不到就留空，不得编造；响应 supplier.id 是完成证据。");
define("PATCH /api/suppliers/{id}", objectSchema([], supplierFields), "更新供应商档案；只提交用户要求修改的字段，不得顺手改写其它字段。");
define("POST /api/suppliers/bulk-delete", idsSchema, "批量删除供应商档案，必须展示完整 ID 清单并单独确认。");
define("POST /api/ai-compute/preferred", objectSchema([], { id: string({ maxLength: 80 }) }), "设置当前账号的首选 AI 算力；id 必须是算力中心报告里已启用且有 Key 的配置 ID，传空字符串表示取消首选。");
define("POST /api/packaging-plans", objectSchema(["name"], packagingPlanFields), "创建包装方案（通用方案或关联某个物料的方案）。包装件只填用户给出的真实尺寸与重量，拿不到就留 0，不得编造；响应 plan.id 是完成证据。");
define("PATCH /api/packaging-plans/{id}", objectSchema([], packagingPlanFields), "更新包装方案；items 是整份替换，只提交用户要求修改的字段。");
define("POST /api/packaging-plans/bulk-delete", idsSchema, "批量删除包装方案，必须展示完整 ID 清单并单独确认；已引用该方案的商机与单据不会自动改写。");
define("POST /api/customers/{id}/activities", objectSchema(["type", "content"], { type: oneOf("call", "email", "whatsapp", "wechat", "meeting", "note"), content: string({ minLength: 1, maxLength: 2000 }), nextReminder: string({ maxLength: 100 }) }), "记录真实客户跟进；响应 activity.id 是写入证据。");
define("PATCH /api/customers/{id}/activities/{activityId}", objectSchema([], { content: string({ minLength: 1, maxLength: 2000 }), type: oneOf("call", "email", "whatsapp", "wechat", "meeting", "note"), nextReminder: string({ maxLength: 100 }) }), "编辑一条客户跟进记录。自动同步写入的摘要需要能人工修正；留痕写入 updatedAt/editedBy，createdAt 与 operatorId 不可改写。至少要修改一个字段。");
define("DELETE /api/customers/{id}/activities/{activityId}", emptySchema, "撤销一条客户跟进记录，需要明确确认。这是自动同步的安全网：写错客户或整条是噪音时可以干净撤掉。");
define("POST /api/customers/{id}/meeting-notes", objectSchema(["transcript"], {
  transcript: string({ minLength: 1, maxLength: 50_000 })
}), "把用户确认的会议转写发送给已配置的 AI 生成纪要，并写入客户跟进及待办；只能提交原始转写内容。");
define("POST /api/customer-intelligence/{id}/accept", objectSchema([], { selectedFields: array(oneOf("company", "country", "contact", "documentContact"), { maxItems: 4 }) }), "采纳客户情报建议，只能选择人工确认过的字段。");
define("POST /api/customer-intelligence/{id}/reject", reasonSchema, "拒绝客户情报建议，可记录原因。");
define("POST /api/customers/intake/files", emptySchema, "把用户明确选择的客户资料文件（名片/合同/邮件/表格）暂存到本机 Runner 授权目录，供后续识别；这是二进制上传接口，文件内容由用户上传流程提供，Agent 不得伪造文件内容，也不得凭文件名推断字段。");
define("POST /api/customers/intake/analyze", objectSchema(["fileIds"], {
  fileIds: array(string({ minLength: 4, maxLength: 80 }), { minItems: 1, maxItems: 3 })
}), "识别用户已暂存的客户资料文件并把字段回填到新增客户表单；只能引用用户刚上传、尚未过期的暂存文件，识别结果必须由人工核对后再保存客户。");

define("POST /api/leads", objectSchema(["company"], leadFields), "创建线索。未知联系资料保持空值；响应 lead.id 或 duplicate 是完成证据。");
define("POST /api/leads/{id}/assign", objectSchema(["toOwnerId"], {
  toOwnerId: string({ minLength: 1, maxLength: 64 }),
  note: string({ maxLength: 500, default: "" })
}), "把进入当前账号的线索指派给同团队员工；改派走同一个接口。只能指派自己名下或自己指派出去的线索，接收人必须在职且同团队；响应 lead.ownerId 是完成证据。");
define("POST /api/leads/bulk-assign", objectSchema(["ids", "toOwnerId"], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 200 }),
  toOwnerId: string({ minLength: 1, maxLength: 64 }),
  note: string({ maxLength: 500, default: "" })
}), "批量把线索指派给同一名员工。执行前必须向用户展示完整线索清单与接收人并取得确认；逐条失败原因在 skipped 中返回。");
define("POST /api/leads/ingest", objectSchema(["company"], { ...leadFields, occurredAt: string({ format: "date-time" }), rawPayload: {} }), "从可信来源写入线索并保留来源事件；不得伪造来源载荷。");
define("PATCH /api/leads/{id}", objectSchema([], { ...leadFields, status: oneOf("new", "contacted", "reached", "following", "converted", "invalid") }), "更新当前账号可见线索，只提交需要变更的字段。");
define("DELETE /api/leads/{id}", objectSchema([], { reason: string({ default: "" }) }), "把线索移入垃圾箱；已生成的客户和商机继续保留，已转客户线索不得永久删除。");
defineMany(["POST /api/leads/{id}/restore", "DELETE /api/leads/{id}/permanent"], emptySchema, "恢复或永久删除线索；永久删除必须单独确认。");
define("PUT /api/lead-sync/settings", objectSchema(["skillName"], {
  skillName: string({ minLength: 1, maxLength: 120 }),
  adapter: string({ maxLength: 20, default: "" }),
  sourceLabel: string({ maxLength: 80, default: "Skill 同步" }),
  limit: integer({ minimum: 1, maximum: 200, default: 50 }),
  runnerId: string({ maxLength: 80, default: "" })
}), "保存团队的线索同步配置（Skill 名称 + 执行 Agent）。只影响后续派单，不改动已有线索。");
define("POST /api/lead-sync/run", objectSchema([], {
  skillName: string({ maxLength: 120 }),
  adapter: string({ maxLength: 20 }),
  sourceLabel: string({ maxLength: 80 }),
  limit: integer({ minimum: 1, maximum: 200 }),
  runnerId: string({ maxLength: 80 })
}), "按已保存（或本次覆盖）的 Skill 与 Agent 派一次线索同步；结果写入线索列表，重复线索按 externalId 幂等。");
define("POST /api/lead-sync/runs/{id}/import", emptySchema, "把已完成的同步作业结果补写为线索；按 externalId 幂等，重复调用不会重复建线索。");
define("POST /api/leads/{id}/activities", objectSchema(["content"], { type: oneOf("call", "wechat", "whatsapp", "linkedin", "email", "meeting", "note"), content: string({ minLength: 1 }), nextFollowAt: string() }), "记录线索跟进并核验 activity.id。");
define("POST /api/leads/{id}/social-touch", objectSchema(["channel", "message"], { channel: oneOf("call", "wechat", "whatsapp", "linkedin"), message: string({ minLength: 1, maxLength: 1200 }), nextFollowAt: string() }), "只记录社媒触达结果，不代表系统真实发送消息。");
define("POST /api/leads/{id}/send-email", objectSchema(["to", "subject", "body"], { to: string({ format: "email" }), subject: string({ minLength: 1, maxLength: 160 }), body: string({ minLength: 10, maxLength: 3000 }), nextFollowAt: string() }), "真实发送开发邮件；收件人、主题和完整正文冻结后确认。");
define("POST /api/leads/{id}/convert", objectSchema([], { customerMode: oneOf("create", "existing"), customerId: string(), createDeal: boolean(), deal: { type: "object", additionalProperties: false, properties: { title: string({ maxLength: 200 }), product: string({ maxLength: 200 }), amount: number({ minimum: 0 }), quantity: integer({ minimum: 0 }), unitPrice: number({ minimum: 0 }), nextAction: string({ maxLength: 200 }) } } }), "将线索转为新客户或关联现有客户；创建商机时必须使用用户确认的信息。");

define("POST /api/deals", objectSchema(["customerId", "title", "product", "nextAction", "nextActionAt"], dealFields), "创建商机。必须使用真实可写 customerId；产品、下一动作和时间不能替用户臆造。");
define("PATCH /api/deals/{id}", objectSchema(["customerId", "title", "product", "nextAction", "nextActionAt"], dealFields), "编辑商机基础信息；服务端会重新计算金额。");
define("PATCH /api/deals/{id}/stage", objectSchema(["stage", "result", "nextAction", "nextActionAt"], { stage: oneOf("询盘", "已联系", "已报价", "样品", "谈判", "成交", "丢单"), result: string({ minLength: 1, maxLength: 2000 }), nextAction: string({ minLength: 1, maxLength: 200 }), nextActionAt: string({ minLength: 1 }), expectedCloseAt: string(), transitionReason: string(), wonReason: string() }), "推进商机阶段；跨阶段、回退和成交需要对应业务依据。");
define("POST /api/deals/{id}/events", objectSchema(["type", "content", "nextAction", "nextActionAt"], { type: oneOf("follow_up", "quote", "sample", "negotiation", "payment"), content: string({ minLength: 1, maxLength: 2000 }), nextAction: string({ minLength: 1, maxLength: 200 }), nextActionAt: string({ minLength: 1 }) }), "记录商机进展，并同步下一动作。");
define("PATCH /api/deals/{id}/packaging-plan", objectSchema([], { planId: string({ default: "", maxLength: 80 }) }), "给商机关联或解除包装方案；planId 必须是团队内真实存在的包装方案 id，空串表示解除关联。");
define("POST /api/deals/{id}/archive", emptySchema, "只有已成交商机可以归档。");
define("POST /api/deals/{id}/restore", emptySchema, "恢复已归档商机：仅取消归档标记，阶段与关联数据不变更。");
define("POST /api/deals/{id}/duplicate", emptySchema, "复制商机：生成一张新的询盘阶段商机，沿用客户、金额与产品明细；时间线与单据不随复制。");
define("POST /api/deals/{id}/lost", objectSchema(["category", "reason"], { category: string({ minLength: 1, maxLength: 80 }), reason: string({ minLength: 1, maxLength: 2000 }), revisitAt: string() }), "标记丢单并记录真实原因；该动作需要明确确认。");

define("POST /api/todos", objectSchema(["title"], todoFields), "创建当前账号待办；未指定日期时 dueAt 留空。");
define("PATCH /api/todos/{id}", objectSchema([], todoFields), "更新当前账号待办，只提交需要变更的字段。");
define("POST /api/todos/{id}/complete", objectSchema([], { completionResult: string({ maxLength: 255 }) }), "完成待办；规则提醒必须填写处理结果。");
defineMany(["POST /api/todos/archive-due", "POST /api/todos/{id}/restore", "DELETE /api/todos/{id}"], emptySchema, "执行待办归档、恢复或删除动作；删除需要明确确认。");
define("POST /api/todos/reorder", objectSchema(["ids"], { ids: array(string(), { minItems: 1 }), mode: oneOf("manual", "top", "bottom"), targetId: string() }), "调整本人待办排序。");

define("POST /api/plan-tasks", objectSchema(["title"], planTaskFields), "创建执行计划任务；关联对象 ID 必须来自当前账号可见数据。");
define("PATCH /api/plan-tasks/{id}", objectSchema([], planTaskFields), "编辑执行计划任务。");
define("POST /api/plan-tasks/{id}/complete", objectSchema(["result"], { result: string({ minLength: 1, maxLength: 2000 }) }), "完成计划任务并记录实际结果。");
define("POST /api/plan-tasks/{id}/cancel", objectSchema(["reason"], { reason: string({ minLength: 1, maxLength: 1000 }) }), "取消计划任务并记录原因。");
define("POST /api/plan-tasks/{id}/reschedule", objectSchema(["dueAt"], { dueAt: string({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$" }), reason: string({ maxLength: 500 }) }), "调整计划时间并保留原因。");
define("DELETE /api/plan-tasks/{id}", emptySchema, "永久删除计划任务，需要明确确认。");
define("POST /api/plan-templates", objectSchema(["title"], planTemplateFields), "创建本人计划模板。");
define("PATCH /api/plan-templates/{id}", objectSchema([], planTemplateFields), "编辑本人计划模板。");
define("DELETE /api/plan-templates/{id}", emptySchema, "删除本人计划模板，需要明确确认。");

define("POST /api/problems", objectSchema(["title"], { title: string({ minLength: 1 }), category: string(), severity: oneOf("high", "medium", "low"), status: oneOf("open", "solving", "resolved"), relatedCustomer: string(), rootCause: string(), solution: string(), nextAction: string(), dueAt: string() }), "创建业务问题记录。");
define("PATCH /api/problems/{id}", objectSchema([], { title: string({ minLength: 1 }), category: string(), severity: oneOf("high", "medium", "low"), status: oneOf("open", "solving", "resolved"), relatedCustomer: string(), rootCause: string(), solution: string(), nextAction: string(), dueAt: string() }), "编辑当前账号有权管理的问题记录。");
define("PATCH /api/problems/{id}/status", objectSchema(["status"], { status: oneOf("open", "solving", "resolved") }), "更新业务问题状态。");
define("DELETE /api/problems/{id}", emptySchema, "永久删除当前账号有权管理的问题记录，需要明确确认。");
define("POST /api/memos", objectSchema(["title"], { title: string({ minLength: 1 }), content: string(), category: string({ minLength: 1 }), tags: string(), customerId: string(), dealId: string(), pinned: boolean() }), "创建备忘录；关联 ID 必须真实可见。");
define("PATCH /api/memos/{id}", objectSchema([], { title: string({ minLength: 1 }), content: string(), category: string({ minLength: 1 }), tags: string(), customerId: string(), dealId: string(), pinned: boolean(), archived: boolean() }), "编辑备忘录。");
defineMany(["DELETE /api/memos/{id}", "POST /api/memos/{id}/restore", "DELETE /api/memos/{id}/permanent"], emptySchema, "执行备忘录删除、恢复或永久删除；永久删除需要明确确认。");

define("POST /api/competitors", objectSchema(["company"], { company: string({ minLength: 1 }), country: string(), segment: string(), threatLevel: oneOf("high", "medium", "low"), website: string(), strengths: string(), weaknesses: string(), competingProducts: string(), ourStrategy: string() }), "创建竞品档案，只使用有依据的信息。");
define("PATCH /api/competitors/{id}/threat", objectSchema(["threatLevel"], { threatLevel: oneOf("high", "medium", "low") }), "更新竞品威胁等级。");
define("POST /api/case-studies", objectSchema(["title"], { title: string({ minLength: 1 }), customer: string(), country: string(), product: string(), industry: string(), result: string(), story: string(), reusablePoints: string(), status: oneOf("draft", "published") }), "创建案例，禁止编造客户结果。");
defineMany(["PATCH /api/case-studies/{id}/publish", "PATCH /api/knowledge/assets/{id}/publish"], emptySchema, "发布内容；服务端按当前角色复核权限。");
const knowledgeAssetFields: Record<string, JsonSchema> = { title: string({ minLength: 1, maxLength: 200 }), category: string({ minLength: 1, maxLength: 100 }), version: string({ minLength: 1, maxLength: 40 }), sourceUrl: string({ format: "uri", maxLength: 2048 }), shareCode: string({ maxLength: 64 }), fileType: oneOf("pdf", "word", "excel", "image", "video", "archive", "link", "other"), description: string({ maxLength: 2000 }), tags: array(string({ minLength: 1, maxLength: 60 }), { maxItems: 30 }) };
define("POST /api/knowledge/assets", objectSchema(["title", "sourceUrl"], knowledgeAssetFields), "创建 URL 资料记录；只接受 HTTPS，百度分享链接可附提取码。");
define("PATCH /api/knowledge/assets/{id}", objectSchema([], knowledgeAssetFields), "编辑本人或管理范围内的资料元数据和访问 URL。");
define("POST /api/knowledge/assets/{id}/access", emptySchema, "获取当前账号可见资料的外部访问地址并记录一次访问。");
define("DELETE /api/knowledge/assets/{id}", emptySchema, "删除本人或管理范围内的资料记录，需要明确确认。");
const knowledgeVocabularyFields: Record<string, JsonSchema> = {
  type: oneOf("category", "tag"),
  value: string({ minLength: 1, maxLength: 100 })
};
define("POST /api/knowledge/vocabulary", objectSchema(["type", "value"], knowledgeVocabularyFields), "新增或复用一条受控词表条目（类目 / 标签）；同团队同类型同归一化值已存在时静默返回既有条，不报错。");
define("PATCH /api/knowledge/vocabulary/{id}", objectSchema([], {
  value: string({ minLength: 1, maxLength: 100 }),
  enabled: boolean()
}), "改写词条显示值或停用/启用；停用后不再出现在可选列表，已经用了该值的资料不受影响。");
define("POST /api/knowledge/vocabulary/merge", objectSchema(["fromId", "toValue"], {
  fromId: string({ minLength: 1, maxLength: 90 }),
  toValue: string({ minLength: 1, maxLength: 100 })
}), "把一条词条合并到另一个值：批量改写本团队存量资料的类目/标签并停用旧词条。改的是存量数据，需要明确确认。");
define("PATCH /api/knowledge/assets/{id}/archive", objectSchema([], {
  reason: string({ maxLength: 200 })
}), "归档一份资料并记录原因；归档后不再进入检索与资源中心目录，但保留记录以便追溯。");
define("POST /api/knowledge/assets/batch", objectSchema(["ids", "action"], {
  ids: array(string({ minLength: 1, maxLength: 90 }), { minItems: 1, maxItems: 200 }),
  action: oneOf("publish", "archive", "set-category", "add-tags"),
  category: string({ minLength: 1, maxLength: 100 }),
  tags: array(string({ minLength: 1, maxLength: 60 }), { maxItems: 30 })
}), "批量发布 / 归档 / 改类目 / 加标签；部分失败不整批回滚，逐条返回成功与失败原因。");

define("DELETE /api/v1/members/{id}", objectSchema(["confirmName"], {
  confirmName: string({ minLength: 1, maxLength: 100 }),
  tenantId: string({ maxLength: 64 }),
  reason: string({ maxLength: 500 })
}), "删除成员并释放其邮箱，不可撤销；confirmName 必须与成员姓名完全一致。有业务引用（客户 / 订单 / 文件 / 审计）的成员会保留一个不可登录的历史主体，避免历史记录断链；存在待处理审批任务或属于公司最后一个管理员时拒绝删除。");

define("POST /api/daily-reports", objectSchema(["reportDate", "completedWork"], { reportDate: string({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), completedWork: string({ minLength: 1, maxLength: 5000 }), customerProgress: string({ maxLength: 5000 }), results: string({ maxLength: 5000 }), risks: string({ maxLength: 5000 }), nextPlan: string({ maxLength: 5000 }), supportNeeded: string({ maxLength: 5000 }) }), "提交或更新本人的业务日报。");
define("POST /api/daily-reports/{id}/comments", objectSchema(["content"], { content: string({ minLength: 1, maxLength: 2000 }), parentId: string({ maxLength: 64 }) }), "评论可见日报。");
define("POST /api/internal-messages", objectSchema(["recipientId", "subject", "content"], { recipientId: string({ minLength: 1, maxLength: 64 }), subject: string({ minLength: 1, maxLength: 180 }), content: string({ minLength: 1, maxLength: 5000 }), threadId: string({ maxLength: 64 }) }), "发送站内消息也属于对他人的外部副作用，必须确认收件人和完整内容。");
define("POST /api/internal-messages/system", objectSchema(["subject", "content"], { subject: string({ minLength: 1, maxLength: 180 }), content: string({ minLength: 1, maxLength: 5000 }), relatedId: string({ maxLength: 128 }), idempotencyKey: string({ minLength: 1, maxLength: 256 }) }), "向当前登录用户写入系统通知；只能使用当前用户上下文，响应 message.id 是完成证据。");
define("POST /api/internal-messages/{id}/read", emptySchema, "将本人收到的站内消息标记已读。");
define("POST /api/internal-messages/read-all", emptySchema, "将本人收到的全部站内消息标记已读；只影响当前用户自己的收件箱。");

define("PUT /api/company-profile", objectSchema([], { companyName: string({ maxLength: 200 }), website: string({ maxLength: 300 }), productSummary: string({ maxLength: 2000 }), address: string({ maxLength: 1000 }), phone: string({ maxLength: 100 }), email: string({ maxLength: 180 }) }), "维护团队公司资料，仅管理员可执行。");
define("PUT /api/email-tracking/config", objectSchema([], { baseUrl: string({ maxLength: 300 }) }), "配置开发信已读追踪的公网地址（留空 = 关闭追踪）；写库并立即生效，生产环境要求 https。");
define("PUT /api/system-settings", objectSchema(["requireDocumentExcelApproval"], { requireDocumentExcelApproval: boolean() }), "维护当前团队的系统设置，仅具备系统设置权限的管理员可执行。");
define("PUT /api/system-settings/ocr", objectSchema([], { provider: oneOf("none", "baidu", "siliconflow"), enabled: boolean(), apiKey: string({ maxLength: 400 }), secretKey: string({ maxLength: 400 }), model: string({ maxLength: 160 }), baseUrl: string({ maxLength: 255 }) }), "维护单证 OCR 供应商配置，仅具备系统设置权限的管理员可执行。");
define("PUT /api/notify/wecom", objectSchema([], {
  enabled: boolean(),
  mode: oneOf("app", "robot"),
  corpId: string({ maxLength: 64 }),
  agentId: string({ maxLength: 12 }),
  secret: string({ maxLength: 200 }),
  robotWebhook: string({ maxLength: 400 }),
  sendToOwner: boolean(),
  recipients: array(string({ maxLength: 120 }), { maxItems: 20 }),
  rules: objectSchema([], {
    emailOpened: boolean(), emailReopened: boolean(), emailClicked: boolean(), emailReplied: boolean(), leadAds: boolean(), outreachSummary: boolean(), outreachRound: boolean()
  })
}), "维护企业微信消息推送配置（自建应用或群机器人）：Secret 与群机器人地址只写不读、加密存储。启用自建应用时必须填全 CorpID / AgentID / Secret 并至少有一个接收人，否则拒绝。");
define("POST /api/notify/wecom/test", emptySchema, "用已保存的企业微信配置发一条测试消息，验证推送链路是否连通。不改配置、不发信、不影响业务数据。");
define("PUT /api/social/meta/app", objectSchema(["appId"], {
  appId: string({ maxLength: 20 }), appSecret: string({ maxLength: 120 }),
  graphVersion: string({ maxLength: 10 }), leadOwnerId: string({ maxLength: 100 })
}), "维护团队 Meta（Facebook / Instagram）应用配置：App Secret 只写不读、加密保存；换 App ID 会让已授权连接失效并要求重新授权。");
define("POST /api/social/meta/oauth/start", emptySchema, "生成 Meta OAuth 授权地址，供人工在浏览器里完成授权。只返回地址，不写库、不代表已连接。");
define("POST /api/social/meta/connections/{id}/refresh", emptySchema, "刷新一条 Meta 连接的访问令牌；令牌过期或权限变更后使用。");
define("DELETE /api/social/meta/connections/{id}", emptySchema, "断开并删除一条 Meta 连接；之后该主页的表单线索不再进入 CRM。");
define("POST /api/social/meta/pages/{pageId}/leadgen/subscribe", objectSchema([], { subscribe: boolean() }), "为指定主页开启或关闭 leadgen 事件订阅，让新表单线索实时进入 CRM。");
define("POST /api/social/meta/forms/{formId}/backfill", objectSchema([], { pageId: string({ maxLength: 120 }) }), "回填指定表单已提交的线索；按表单与时间窗口去重，不会重复建线索。");
define("POST /api/ai-background-research", objectSchema(["entityType", "entityId"], { entityType: oneOf("lead", "customer", "prospect"), entityId: string({ minLength: 1, maxLength: 120 }), source: oneOf("crm", "ai", "cli"), runnerId: string({ maxLength: 80 }) }), "执行客户、线索或搜客候选背调，可能访问外部来源，必须确认目标对象。source 省略时用团队「默认背调来源」；source=cli 表示交给本机已配对的 CLI 联网调研，此时本机必须先有一台在线 Runner。");
define("PUT /api/ai-engine/settings", objectSchema([], { researchSource: oneOf("crm", "ai", "cli"), emailSource: oneOf("template", "ai", "cli"), cliAdapter: oneOf("workbuddy", "codex"), cliWorkspace: string({ maxLength: 1000 }), cliTimeoutSeconds: integer({ minimum: 60, maximum: 86400 }), runnerId: string({ maxLength: 80 }) }), "修改团队级的 AI 执行来源设置（默认背调来源、默认开发信来源、CLI 适配器/工作目录/超时）。这是团队共享配置，会改变其他人下次执行背调与开发信的默认引擎，必须确认后再提交。");
define("POST /api/ai-engine/acquire", objectSchema([], { goal: string({ maxLength: 500 }), productKeywords: string({ maxLength: 300 }), countries: string({ maxLength: 200 }), industry: string({ maxLength: 200 }), customerType: string({ maxLength: 200 }), excludeKeywords: string({ maxLength: 200 }), limit: integer({ minimum: 1, maximum: 30 }), runnerId: string({ maxLength: 80 }) }), "用本机已配对的 CLI 按获客技能口径执行一次客户搜寻（只用公开来源、先核实再产出），结果自动同步进候选清单。goal、productKeywords、industry 至少填一项；响应里 acquisition.created 是实际新增的候选数量。");
define("POST /api/tender-daily/run", objectSchema([], { force: boolean(), regions: string({ maxLength: 300 }), note: string({ maxLength: 500 }) }), "生成或取回当天的海外竞标日报：交给本机已配对的 CLI 联网检索公开招标/采购公告，按公司资料里的主营产品过滤。不带 force 时按天幂等——当天已有日报直接复用留档结果；force=true 才重新派一次 CLI 查询。");
define("POST /api/development-email/draft", objectSchema(["entityType", "entityId"], { entityType: oneOf("lead", "customer", "prospect"), entityId: string({ minLength: 1, maxLength: 120 }), tone: oneOf("professional", "concise", "warm"), scenario: oneOf("first_touch", "daily_contact", "holiday_greeting", "new_product", "custom_goal"), goal: string({ maxLength: 1000 }), requireAi: boolean(), stage: oneOf("not_contacted", "first_touch_sent", "following_up", "replied_interested", "replied_negative", "bounced", "converted"), useResearch: boolean(), useAi: boolean(), source: oneOf("template", "ai", "cli"), runnerId: string({ maxLength: 80 }) }), "按当前开发阶段、收件人角色与已留档的背调结论生成开发信草稿；stage 省略时按客户实际阶段自动推导，明确拒绝/退信阶段直接拒绝生成。source 省略时用团队「默认开发信来源」；source=cli 表示交给本机已配对的 CLI 撰写。只出草稿，不发送。");
define("POST /api/outreach-plans", objectSchema(["name"], {
  name: string({ minLength: 1, maxLength: 120 }),
  target: objectSchema([], {
    countries: array(string({ minLength: 1, maxLength: 80 }), { maxItems: 20 }),
    keyword: string({ maxLength: 120 }),
    maxTargets: integer({ minimum: 1, maximum: 500 })
  }),
  policy: objectSchema([], {
    dailyLimit: integer({ minimum: 1, maximum: 200 }),
    stepIntervalHours: integer({ minimum: 1, maximum: 720 }),
    sendWindowStartHour: integer({ minimum: 0, maximum: 23 }),
    sendWindowEndHour: integer({ minimum: 1, maximum: 24 }),
    stopOnReply: boolean(),
    rotateMailboxEvery: integer({ minimum: 0, maximum: 1000 })
  })
}), "创建搜客开发方案：按国家与关键词筛选候选并生成开发信，方案由后台线程持续推进；实际投递前必须先冻结载荷并放行，不做无人值守群发。rotateMailboxEvery 表示每 N 封切换发件邮箱池里的下一个发件邮箱，0 为不轮换。");
define("POST /api/outreach-plans/preview", objectSchema([], {
  countries: array(string({ minLength: 1, maxLength: 80 }), { maxItems: 20 }),
  keyword: string({ maxLength: 120 })
}), "预检搜客开发方案在当前筛选条件下的命中候选与样例，只读不写入任何数据。");
define("POST /api/outreach-plans/{id}/control", objectSchema(["action"], {
  action: oneOf("pause", "resume", "stop")
}), "暂停、继续或停止搜客开发方案；停止后该方案不再推进，也不会再生成新的发信批次。");
define("DELETE /api/outreach-plans/{id}", emptySchema, "删除搜客开发方案；仅能删除自己名下、已停止的方案，需要明确确认。");
define("PUT /api/auto-flow/state", objectSchema(["updatedAt"], {
  updatedAt: number({ minimum: 0 }),
  state: { type: "object" },
  schedule: { type: "object" }
}), "保存当前账号的获客自动流运行快照（进度与排期），只覆盖自己的配置，单条快照上限 48KB；不改动任何发信动作。");
define("POST /api/auto-flow/complete-send", objectSchema(["items"], {
  items: array(objectSchema(["prospectId", "to", "subject", "body"], {
    prospectId: string({ minLength: 1, maxLength: 120 }),
    company: string({ maxLength: 240 }),
    to: string({ format: "email", maxLength: 300 }),
    subject: string({ minLength: 1, maxLength: 300 }),
    body: string({ minLength: 1, maxLength: 20000 }),
    sentAt: string({ maxLength: 64 }),
    requestId: string({ maxLength: 160 })
  }), { minItems: 1, maxItems: 200 }),
  failed: integer({ minimum: 0, maximum: 200 })
}), "把自动流刚刚发出的信归档成一条已完成的发信批次（只登记，不发送）；同一 requestId 会改挂到该批次项上，避免重复计数。归档后给企业微信推一条「本轮已发完」。");
define("POST /api/auto-flow/runs", objectSchema(["id"], {
  id: string({ minLength: 1, maxLength: 80 }),
  command: string({ maxLength: 500 }),
  startedAt: string({ maxLength: 64 }),
  finishedAt: string({ maxLength: 64 }),
  targetCount: number({ minimum: 0, maximum: 500 }),
  counts: { type: "object" },
  batchId: string({ maxLength: 120 }),
  senderEmail: string({ maxLength: 160 }),
  status: oneOf("sent", "draft_only", "partial")
}), "把跑完的一轮获客任务归档一条（目标、候选/背调/草稿/已发条数与批次号）；只写当前账号自己的归档，不发送邮件、不改客户归属。");
defineMany(["GET /api/auto-flow/runs", "GET /api/auto-flow/runs/{id}"], emptySchema, "读取自己的获客任务归档；打开、点击、回复按该批次的实际发件台账实时统计，详情返回每封收件人的打开次数与回复时间。");
define("GET /api/auto-flow/runs/{id}/notify", emptySchema, "读取某一轮任务的通知结果：企业微信「本轮已发完」是否推送成功（含接收人与失败原因）、发送总结已寄到哪些发件邮箱（附件名/客户数/信件数/失败原因）。只读聚合，不会主动发消息。");
define("POST /api/sender-mailboxes", objectSchema(["email", "smtpHost", "smtpUser", "smtpPassword"], {
  label: string({ maxLength: 120 }),
  email: string({ format: "email", maxLength: 200 }),
  fromName: string({ maxLength: 120 }),
  smtpHost: string({ minLength: 1, maxLength: 200 }),
  smtpPort: integer({ minimum: 1, maximum: 65535 }),
  smtpSecure: boolean(),
  smtpUser: string({ minLength: 1, maxLength: 200 }),
  smtpPassword: string({ minLength: 1, maxLength: 400 }),
  imapHost: string({ maxLength: 200 }),
  imapPort: integer({ minimum: 1, maximum: 65535 }),
  imapUser: string({ maxLength: 200 }),
  imapPassword: string({ maxLength: 400 }),
  dkimDomain: string({ maxLength: 180 }),
  dkimSelector: string({ maxLength: 63 }),
  dkimPrivateKey: string({ maxLength: 12000 }),
  signature: string({ maxLength: 2000 }),
  dailyLimit: integer({ minimum: 1, maximum: 500 }),
  enabled: boolean()
}), "向发件邮箱池登记一个 SMTP 发件邮箱（授权码加密落库，最多 10 个）；供自动发信方案按数量轮换发件身份。dkimDomain/dkimSelector/dkimPrivateKey 可选，配置后该邮箱发出的邮件带 DKIM 签名；dailyLimit 为单账号每日外发上限（默认 50）。");
define("PUT /api/sender-mailboxes/{id}", objectSchema(["email", "smtpHost", "smtpUser"], {
  label: string({ maxLength: 120 }),
  email: string({ format: "email", maxLength: 200 }),
  fromName: string({ maxLength: 120 }),
  smtpHost: string({ minLength: 1, maxLength: 200 }),
  smtpPort: integer({ minimum: 1, maximum: 65535 }),
  smtpSecure: boolean(),
  smtpUser: string({ minLength: 1, maxLength: 200 }),
  smtpPassword: string({ maxLength: 400 }),
  imapHost: string({ maxLength: 200 }),
  imapPort: integer({ minimum: 1, maximum: 65535 }),
  imapUser: string({ maxLength: 200 }),
  imapPassword: string({ maxLength: 400 }),
  dkimDomain: string({ maxLength: 180 }),
  dkimSelector: string({ maxLength: 63 }),
  dkimPrivateKey: string({ maxLength: 12000 }),
  signature: string({ maxLength: 2000 }),
  dailyLimit: integer({ minimum: 1, maximum: 500 }),
  enabled: boolean()
}), "更新发件邮箱池里自己名下的一个发件邮箱；smtpPassword 留空表示保留原授权码，dkimPrivateKey 不传表示保留原私钥。");
define("PATCH /api/sender-mailboxes/{id}/signature", objectSchema([], {
  signature: string({ maxLength: 2000 })
}), "只更新发件邮箱池里某个邮箱的署名尾缀（写信/回复时自动带在正文末尾）；留空表示回落账号级邮件签名，不触碰 SMTP/IMAP 凭据。");
define("DELETE /api/sender-mailboxes/{id}", emptySchema, "从发件邮箱池删除自己名下的一个发件邮箱；删除不可撤销，需要明确确认。");
define("POST /api/sender-mailboxes/{id}/test", objectSchema([], { to: string({ format: "email", maxLength: 255 }) }), "用发件邮箱池里的指定邮箱发一封测试邮件验证 SMTP 配置；默认发给该邮箱自己。");
define("PATCH /api/mail-center/accounts/{id}/sync", objectSchema([], {
  syncEnabled: boolean(),
  syncIntervalMinutes: integer({ minimum: 5, maximum: 1440 })
}), "调整邮件中心某个收件账号的自动同步开关与同步频率（分钟，5–1440）；不改变邮箱凭据本身。");
define("POST /api/mail-center/accounts/{id}/sync", emptySchema, "立即同步邮件中心里指定账号的收件箱（只读拉取 IMAP 收件箱并写入本机索引，不发送、不删除、不回信）。");
define("POST /api/mail-center/accounts/{id}/check", emptySchema, "体检邮件中心里指定账号的 IMAP 连接与文件夹可用性，只读探测，不写入任何邮件。");
define("POST /api/mail-center/test-connection", objectSchema(["email"], {
  mailboxId: string({ maxLength: 80 }),
  email: string({ minLength: 3, maxLength: 255 }),
  password: string({ maxLength: 400 }),
  smtpHost: string({ maxLength: 200 }),
  smtpPort: integer({ minimum: 1, maximum: 65535 }),
  imapHost: string({ maxLength: 200 }),
  imapPort: integer({ minimum: 1, maximum: 65535 })
}), "在绑定/编辑邮箱弹窗里测试这台邮箱能不能连上：SMTP 只做 verify（不发送任何邮件），IMAP 只读打开收件箱；不写库、不落邮件。password 留空且传 mailboxId 时使用已保存的授权码。");
define("POST /api/mail-center/messages/{id}/read", emptySchema, "把邮件中心的一封邮件标记为已读；只改本机索引的阅读状态，不回写邮箱服务器。");
define("POST /api/mail-center/messages/{id}/unread", emptySchema, "把邮件中心的一封邮件标记为未读（read_at 清空，列表重新显示未读样式）；只改本机索引，不回写邮箱服务器。");
define("POST /api/mail-center/send", objectSchema(["mailboxId", "to", "subject"], {
  mailboxId: string({ minLength: 1, maxLength: 80 }),
  to: string({ minLength: 1, maxLength: 2000 }),
  cc: string({ maxLength: 2000 }),
  bcc: string({ maxLength: 2000 }),
  subject: string({ minLength: 1, maxLength: 300 }),
  content: string({ maxLength: 80000 }),
  html: string({ maxLength: 8000000 }),
  attachments: array(objectSchema(["filename"], {
    filename: string({ minLength: 1, maxLength: 255 }),
    contentBase64: string({ minLength: 1, maxLength: 14000000 }),
    contentType: string({ maxLength: 120 })
  }), { maxItems: 10 }),
  inReplyTo: string({ maxLength: 998 }),
  references: string({ maxLength: 2000 })
}), "用邮件中心里自己名下的发件邮箱账号真实发送一封邮件（SMTP 投递 + 副本归档已发送）；正文/附件至少其一，真外发动作，收件人、主题、正文必须冻结后确认。回复/转发时传 inReplyTo=原邮件 Message-ID、references=完整引用链。");
define("POST /api/mail-center/assist", objectSchema(["action"], {
  action: oneOf("draft", "summarize", "polish", "continue", "translate", "optimize"),
  text: string({ maxLength: 20000 }),
  messageId: string({ maxLength: 80 }),
  lang: oneOf("", "zh", "en")
}), "AI 邮件助手：按动作（起草/总结/润色/续写/翻译/优化）用本机 CLI 生成一段可复制的邮件文案；只生成文本，不落库、不改已读、不自动发送。");
define("POST /api/mail-center/translate", objectSchema([], {
  messageId: string({ maxLength: 80 }),
  text: string({ maxLength: 20000 }),
  engine: oneOf("mt", "api", "cli", "auto"),
  sourceLang: string({ maxLength: 12 }),
  targetLang: string({ maxLength: 12 })
}), "邮件正文直接翻译。engine 选翻译类型：mt=MyMemory 免费机翻（默认）、api=配置的 OpenAI 兼容模型、cli=本机 CLI、auto=API→机翻→CLI 智能降级；显式选择的引擎失败会如实报错不换引擎。返回译文与本次实际使用的翻译引擎标注（engine/engineNote）；只生成文本，不落库、不发送。");
define("POST /api/mail-center/personalize", objectSchema(["to"], {
  to: string({ minLength: 1, maxLength: 2000 }),
  subject: string({ maxLength: 300 }),
  content: string({ maxLength: 60000 }),
  lang: oneOf("", "zh", "en"),
  entityType: oneOf("", "customer", "lead"),
  entityId: string({ maxLength: 120 })
}), "写邮件弹窗的千人千面助手：收件人匹配到客户/线索时补跑背调留档，再用本机 CLI 结合背调与当前邮件内容生成个性化版本；只生成文本，不落库、不发送。");
define("POST /api/outreach-journey/send", objectSchema(["entityType", "entityId", "requestId", "to", "subject", "body"], {
  entityType: oneOf("customer", "lead", "prospect_candidate"),
  entityId: string({ minLength: 1, maxLength: 120 }),
  requestId: string({ minLength: 1, maxLength: 120 }),
  to: string({ format: "email", maxLength: 255 }),
  subject: string({ minLength: 1, maxLength: 300 }),
  body: string({ minLength: 1, maxLength: 20000 })
}), "按客户在发信明细里的当前开发阶段真实发送开发信；收件人、主题、正文必须冻结后确认。阶段为明确拒绝或退信时接口直接拒绝，不会投递。");
define("DELETE /api/deals/{id}", emptySchema, "删除商机；只能删除自己可见的商机，且必须先解除关联单据，删除不可撤销，需要明确确认。");
const peerContractFields: Record<string, JsonSchema> = {
  company: string({ minLength: 1, maxLength: 200 }),
  country: string({ maxLength: 80 }),
  industry: string({ maxLength: 4000 }),
  relations: array(oneOf("互补", "竞争", "互相推荐"), { maxItems: 3 }),
  contact: string({ maxLength: 120 }),
  phone: string({ maxLength: 80 }),
  email: string({ maxLength: 160 }),
  wechat: string({ maxLength: 80 }),
  website: string({ maxLength: 255 }),
  remark: string({ maxLength: 2000 }),
  source: string({ maxLength: 120 })
};
define("POST /api/peers", objectSchema(["company"], peerContractFields), "新增同行（友商/渠道商）资料；公司名必填，重复公司名会被拒绝。");
define("POST /api/peers/import", objectSchema(["peers"], {
  peers: array(objectSchema(["company"], peerContractFields), { minItems: 1, maxItems: 500 }),
  skipDuplicates: boolean()
}), "批量导入同行资料，单次最多 500 条；skipDuplicates 决定重复公司名是跳过还是整体报错。");
define("PATCH /api/peers/{id}", objectSchema([], peerContractFields), "修改自己名下同行的资料，只提交需要变更的字段。");
define("DELETE /api/peers/{id}", emptySchema, "删除同行资料；只有归属人可以删除，需要明确确认。");
define("POST /api/peers/{id}/share", objectSchema([], { reason: string({ maxLength: 500 }) }), "把一条同行推到全公司共享池；只改可见性，归属和团队都不变。推送前需要向用户展示这条同行并确认。");
define("POST /api/peers/share-bulk", objectSchema([], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { maxItems: 500 }),
  all: boolean(),
  reason: string({ maxLength: 500 })
}), "批量把同行推到共享池；all=true 表示整池推送（当前可见范围内所有还没共享的同行）。一次改变多条记录，必须先展示清单并单独确认。");
define("POST /api/peers/{id}/adopt", emptySchema, "从共享池收录一条同行到自己名下：复制一份新记录，原记录保留，双方各自维护。");
define("POST /api/development-email/send", objectSchema(["entityType", "entityId", "to", "subject", "body"], { entityType: oneOf("lead", "customer", "prospect"), entityId: string({ minLength: 1, maxLength: 120 }), to: string({ format: "email" }), subject: string({ minLength: 1, maxLength: 160 }), body: string({ minLength: 10, maxLength: 6000 }), nextFollowAt: string({ maxLength: 100 }), senderEmail: string({ maxLength: 200 }) }), "真实发送开发信；收件人、主题、正文必须冻结并确认。senderEmail 可选，只能是本人在发件邮箱池里已启用的地址，不传则用账号主发件邮箱。");
define("POST /api/prospect-outreach-batches", objectSchema(["targetType"], {
  targetType: oneOf("candidate", "lead"),
  candidateIds: array(string({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 100 }),
  leadIds: array(string({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 200 }),
  policy: objectSchema([], {
    dailyLimit: integer({ minimum: 1, maximum: 200 }),
    stepIntervalHours: integer({ minimum: 1, maximum: 720 }),
    sendWindowStartHour: integer({ minimum: 0, maximum: 23 }),
    sendWindowEndHour: integer({ minimum: 1, maximum: 24 }),
    stopOnReply: boolean()
  })
}), "为已批准可联系的候选（targetType=candidate）或有邮箱的线索（targetType=lead）生成发信批次草稿；生成后必须进入批次预览页由用户一次性冻结放行，不做无人值守群发。");
define("POST /api/prospect-outreach-batches/{id}/approve", objectSchema([], {}), "冻结批次载荷并放行：重算资格、写入 frozenHash，之后批次内容不可再改。");
define("POST /api/prospect-outreach-batches/{id}/items/{itemId}", objectSchema(["action"], { action: oneOf("remove", "restore", "edit"), stepIndex: integer({ minimum: 0, maximum: 9 }), subject: string({ minLength: 1, maxLength: 160 }), body: string({ minLength: 10, maxLength: 6000 }) }), "冻结前编辑批次项邮件内容（edit 需 stepIndex/subject/body），或移除/恢复批次中的候选；已冻结批次返回 409。");
defineMany(["POST /api/prospect-outreach-batches/{id}/pause", "POST /api/prospect-outreach-batches/{id}/resume", "POST /api/prospect-outreach-batches/{id}/cancel"], emptySchema, "控制发信批次运行状态：暂停、继续或取消；取消后的批次不能再次放行。");
define("POST /api/prospect-outreach-batches/{id}/{action}", emptySchema, "控制发信批次运行状态；路径 action 必须是 pause、resume 或 cancel，取消后的批次不能再次放行。");
define("DELETE /api/prospect-outreach-batches/{id}", emptySchema, "删除草稿或已取消的发信批次；已放行的批次需先取消再删除，需要明确确认。");
define("GET /api/prospect-outreach-batches/{id}/summary", emptySchema, "查看这批开发信的发送总结状态：哪些发件邮箱已经收过 Excel、失败原因与重试次数。");
define("POST /api/prospect-outreach-batches/{id}/summary", emptySchema, "按实际发件邮箱各生成一份 Excel 总结（客户清单+背调+开发信原文）并寄回该邮箱；默认跳过已成功的邮箱，?force=1 强制重发。会给发件邮箱自己发信，属于对外发送动作。");

define("POST /api/agent/sales-training", objectSchema(["sourceUserId"], { sourceUserId: string({ minLength: 1, maxLength: 100 }), periodDays: integer({ minimum: 7, maximum: 365 }) }), "创建业务员训练任务；只能选择服务端允许的团队成员。");
define("PATCH /api/agent/sales-training/{id}/samples/{sampleId}", objectSchema([], { label: oneOf("positive", "negative", "neutral"), included: boolean(), managerNote: string({ maxLength: 500 }) }), "人工标注训练样本，作为后续训练证据。");
define("POST /api/agent/sales-distillation", objectSchema(["sourceUserId"], { sourceUserId: string({ minLength: 1, maxLength: 100 }), periodDays: integer({ minimum: 7, maximum: 365 }) }), "创建业务打法蒸馏任务。");
defineMany(["POST /api/agent/outreach-sequences/{id}/{action}", "POST /api/agent/customer-maintenance/{id}/{action}", "POST /api/agent/sales-training/{id}/{action}", "POST /api/agent/sales-distillation/{id}/publish", "POST /api/agent/sales-distillation/{id}/activate", "POST /api/agent/sales-distillation/activations/{id}/pause"], emptySchema, "执行 Agent 业务对象的状态动作；路径 action 必须来自接口目录允许值。");
const maintenanceRulesFields: Record<string, JsonSchema> = {
  intervalHours: integer({ minimum: 1, maximum: 168 }),
  inactivityDays: integer({ minimum: 1, maximum: 90 }),
  healthBelow: integer({ minimum: 0, maximum: 100 }),
  includeOverdueReminder: boolean(),
  includeMissingNextAction: boolean(),
  grades: array(oneOf("A", "B", "C", "D"), { maxItems: 4 }),
  maxTodosPerRun: integer({ minimum: 1, maximum: 50 })
};
define("POST /api/agent/customer-maintenance", objectSchema([], { name: string({ maxLength: 120 }), rules: objectSchema([], maintenanceRulesFields) }), "创建客户自动维护策略；只建立站内巡检与待办，不发送任何外部消息。");
define("POST /api/agent/customer-maintenance/preview", objectSchema([], { rules: objectSchema([], maintenanceRulesFields) }), "预检客户自动维护的命中情况，不写入任何数据。");
define("POST /api/agent/customer-maintenance/{id}/run", emptySchema, "立即对指定客户自动维护策略巡检一次；只创建站内待办，不发送外部消息。");
define("POST /api/agent/memories", objectSchema(["type", "scope", "title", "content"], memoryFields), "创建待审核业务记忆；团队、公司或客户范围仍受当前角色和对象权限限制。");
define("PATCH /api/agent/memories/{id}", objectSchema([], { title: memoryFields.title, content: memoryFields.content, expiresAt: memoryFields.expiresAt }), "修改当前账号有权管理的业务记忆。");
defineMany(["DELETE /api/agent/memories/{id}", "POST /api/agent/memories/{id}/activate", "POST /api/agent/memories/{id}/archive"], emptySchema, "管理业务记忆状态；删除需要明确确认。");
define("POST /api/agent/knowledge/documents", objectSchema(["kind", "module", "title", "summary", "content"], knowledgeFields), "创建待审核知识文档，不能直接伪装成系统知识。");
define("PATCH /api/agent/knowledge/documents/{id}", objectSchema([], knowledgeFields), "编辑有权限维护的知识草稿。");
define("POST /api/agent/knowledge/documents/{id}/{action}", emptySchema, "提交、发布或归档知识文档；路径 action 必须来自接口目录允许值。");
define("POST /api/agent/skill-resources", objectSchema(["name", "summary", "downloadUrl"], skillResourceFields), "创建团队可下载 Skill 草稿；下载链接只接受安全 HTTPS 地址，创建后仍需单独发布。");
define("PATCH /api/agent/skill-resources/{id}", objectSchema([], skillResourceFields), "维护当前团队 Skill 资源的介绍、训练教程、优化建议和下载信息。");
define("PATCH /api/agent/skill-resources/{id}/status", objectSchema(["status"], { status: oneOf("draft", "published", "archived") }), "发布、撤回或归档当前团队 Skill 资源；服务端复核管理权限。");
define("POST /api/agent/skill-resources/{id}/access", emptySchema, "获取已发布 Skill 的下载地址并记录访问；真实链接只在该接口鉴权后返回。");
define("DELETE /api/agent/skill-resources/{id}", emptySchema, "删除当前团队 Skill 资源记录，不删除外部网盘文件；需要明确确认。");
define("POST /api/agent/resources/recommend", objectSchema(["conversation"], {
  conversation: array(objectSchema(["role", "text"], { role: oneOf("customer", "agent"), text: string({ minLength: 1, maxLength: 2000 }) }), { minItems: 1, maxItems: 20 }),
  customerId: string({ maxLength: 64 }),
  conversationKey: string({ maxLength: 120 }),
  limit: integer({ minimum: 1, maximum: 20 }),
  sourceTypes: array(oneOf("file", "skill", "knowledge", "product"), { maxItems: 4 }),
  signal: oneOf("inbound", "compose", "manual"),
  useVector: boolean(),
  queryVector: array(number(), { maxItems: 2048 })
}), "按当前对话内容在当前账号可见范围内推荐资料；只读检索，不返回真实外链（真实地址只能经 reveal 接口获取）。");
define("POST /api/agent/resources/{sourceType}/{id}/reveal", objectSchema([], {
  reason: string({ maxLength: 300 }),
  conversationKey: string({ maxLength: 120 })
}), "获取一份可见资源的真实访问地址或正文并记录一次访问；无权与不存在一律返回 404，不给出可探测的差异。");
define("POST /api/agent/resources/feedback", objectSchema(["items"], {
  items: array(objectSchema(["resourceId", "sourceType", "action"], {
    resourceId: string({ minLength: 1, maxLength: 90 }),
    sourceType: oneOf("file", "skill", "knowledge", "product"),
    action: oneOf("accepted", "dismissed", "sent")
  }), { minItems: 1, maxItems: 20 }),
  conversationKey: string({ maxLength: 120 })
}), "记录业务员对推荐资料的采纳/忽略/已发送，只作为排序先验；不可见的资源 id 会被静默丢弃。");
define("POST /api/agent/tuning/inspect", objectSchema(["goal"], {
  goal: string({ minLength: 2, maxLength: 2000 }),
  context: objectSchema([], {
    activeView: string({ maxLength: 80 }),
    selectedCustomerId: string({ maxLength: 120 }),
    selectedDealId: string({ maxLength: 120 }),
    selectedLeadId: string({ maxLength: 120 })
  })
}), "只读诊断自然语言目标将命中的 GoalSpec、Skill、Knowledge、工具和授权策略，不创建或修改业务数据。");
define("POST /api/agent/triggers", objectSchema(["name", "eventType"], triggerFields), "创建本人自动触发规则；真实发送仍必须进入单独审批。");
define("PATCH /api/agent/triggers/{id}", objectSchema([], triggerFields), "编辑本人自动触发规则。");
defineMany(["DELETE /api/agent/triggers/{id}", "POST /api/agent/triggers/{id}/{action}", "POST /api/agent/evaluations/run"], emptySchema, "执行 Agent 规则状态动作或评测；不会绕过下游动作权限。");

const prospectContactFields: Record<string, JsonSchema> = {
  channel: oneOf("email", "whatsapp", "call"), contactValue: string({ maxLength: 255 }), subject: string({ maxLength: 255 }),
  content: string({ maxLength: 5000 }), occurredAt: string({ format: "date-time" }), nextFollowAt: string({ maxLength: 40 }), requestId: string({ minLength: 1, maxLength: 120 })
};
define("POST /api/prospect-list/{id}/send-development-email", objectSchema(["to", "subject", "body"], { to: string({ format: "email" }), subject: string({ minLength: 1, maxLength: 160 }), body: string({ minLength: 10, maxLength: 3000 }), requestId: string({ minLength: 1, maxLength: 120 }) }), "真实向已核验可联系候选发送开发信；冻结收件人、主题、正文和幂等 requestId 后确认。");
define("POST /api/prospect-list/{id}/touchpoints", objectSchema(["recordMode", "channel", "requestId"], { ...prospectContactFields, recordMode: oneOf("historical") }), "只补录已经发生的候选客户历史触达事实；不发送、不推进状态、不创建待办。");
define("POST /api/prospect-list/{id}/website-probe", emptySchema, "对已持久化候选的规范官网执行公开资料核验；不接受任意 URL，不处理个人联系方式。");
defineMany(["GET /api/prospect-list/website-probe/capability", "GET /api/prospect-list/{id}/website-probe/{attemptId}"], emptySchema, "读取官网公开资料核验能力或持久化任务详情；可回填官网公开业务邮箱，未取得结果时不改变企业或 ICP 评分。");
define("POST /api/prospect-list/{id}/identity-bootstrap", objectSchema([
  "providerId", "registrationNumber", "requestId"
], {
  providerId: oneOf("gleif", "companies_house", "sec_edgar", "fr_company_search"),
  registrationNumber: string({ minLength: 1, maxLength: 80 }),
  requestId: string({ minLength: 8, maxLength: 120 })
}), "按用户明确选择的权威登记来源和正式注册号创建身份核验任务；该动作会调用外部官方 API，必须冻结 Provider、注册号和 requestId 后确认，AI 不得补造注册号。");
define("POST /api/prospect-list/{id}/identity-bootstrap/{attemptId}/reconcile", emptySchema, "推进已由用户确认并启动的身份核验任务；只接受当前任务的持久化权威证据和强标识血缘，不能用 AI 或官网结果建立企业身份。");
defineMany([
  "GET /api/prospect-list/{id}/identity-bootstrap",
  "GET /api/prospect-list/{id}/identity-bootstrap/{attemptId}"
], emptySchema, "读取身份核验来源、任务状态、阶段事件和结果详情。");
define("POST /api/prospect-list/{id}/replies", objectSchema(["channel", "classification", "requestId"], { ...prospectContactFields, classification: oneOf("clear_demand", "interested_nurture", "referral", "no_current_demand", "rejected", "unsubscribed", "bounced", "auto_unknown"), procurement: { type: "object", additionalProperties: false, properties: { evidenceSummary: string({ maxLength: 2000 }), evidenceTypes: array(oneOf("quote_request", "product_requirement", "quantity", "sample_request", "purchase_timeline", "target_price", "certification", "delivery", "project_tender", "manual_confirmation"), { maxItems: 10 }), product: string({ maxLength: 200 }), specification: string({ maxLength: 1000 }), quantity: integer({ minimum: 0 }), quantityType: oneOf("unknown", "sample", "trial", "forecast", "order"), targetPrice: number({ minimum: 0 }), currency: string({ pattern: "^[A-Za-z]{3}$" }), priceBasis: string({ maxLength: 80 }), deliveryRequirement: string({ maxLength: 500 }), certificationRequirement: string({ maxLength: 500 }), purchaseTimeline: string({ maxLength: 500 }), projectName: string({ maxLength: 500 }), buyerRole: string({ maxLength: 100 }), nextAction: string({ maxLength: 200 }), confidence: number({ minimum: 0, maximum: 100 }) } } }), "记录候选客户真实回复；明确需求时才提交有证据的采购信息。");
define("POST /api/prospect-list/{id}/follow-up", objectSchema([], { channel: oneOf("email", "whatsapp", "call"), dueAt: string({ maxLength: 40 }), priority: oneOf("high", "medium", "normal") }), "为候选客户创建或复用跟进待办。");
define("POST /api/deal-recommendations/{id}/dismiss", reasonSchema, "忽略商机建议并记录原因。");
define("POST /api/deal-recommendations/{id}/link-deal", objectSchema(["dealId"], { dealId: string({ minLength: 1 }) }), "把商机建议关联到本人真实商机。");

define("POST /api/whatsapp/customers/{customerId}/binding", objectSchema(["phoneNumber"], { phoneNumber: string({ pattern: "^\\+[1-9]\\d{6,14}$" }), waProfileName: string() }), "保存客户的 WhatsApp 号码，不涉及个人 Communication 账号扫码绑定。");
define("POST /api/whatsapp/customers/{customerId}/messages", objectSchema(["direction", "content"], { direction: oneOf("inbound", "outbound"), content: string({ minLength: 1, maxLength: 4000 }), mediaUrl: string() }), "outbound 可能真实发送，必须冻结客户、方向、正文和媒体地址后确认；inbound 只可记录已发生事实。");
defineMany(["POST /api/whatsapp/customers/{customerId}/read", "POST /api/whatsapp/messages/{id}/translate", "DELETE /api/whatsapp/messages/{id}"], emptySchema, "管理本人可见 Communication 消息；删除需要明确确认。");
define("POST /api/whatsapp/followup-sync", objectSchema(["runId", "runDate", "timezone"], {
  runId: string({ minLength: 1, maxLength: 128 }),
  runDate: string({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  timezone: string({ minLength: 1, maxLength: 64 }),
  conversations: array(objectSchema(["conversationId"], {
    conversationId: string({ minLength: 1, maxLength: 180 }),
    contactName: string({ maxLength: 180 }),
    contactPhone: string({ maxLength: 40 }),
    priorActivityId: string({ maxLength: 180 }),
    messages: array(objectSchema(["direction", "occurredAt"], {
      direction: oneOf("inbound", "outbound"),
      occurredAt: string({ minLength: 1, maxLength: 40 }),
      body: string({ maxLength: 8000 })
    }), { maxItems: 500 })
  }), { maxItems: 30 })
}), "接收 Communication 插件同步的当日会话批次，由 CRM 匹配客户并生成跟进结论写入跟进/线索；runId/runDate/timezone 必须来自插件同步任务，会话正文只用于整理摘要、原文不落库，响应逐会话明细是记账证据。");
define("POST /api/whatsapp/followup-sync/preview", objectSchema(["runDate"], {
  runDate: string({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
  conversations: array(objectSchema(["conversationId"], {
    conversationId: string({ minLength: 1, maxLength: 180 }),
    contactName: string({ maxLength: 180 }),
    contactPhone: string({ maxLength: 40 })
  }), { maxItems: 30 })
}), "只读预演：逐会话返回同步后会「写入已有客户跟进 / 新建线索 / 因号码歧义跳过」，供插件同步前列出可勾选清单；不写库、不调模型、不发站内信。");

const commissionProductFields: Record<string, JsonSchema> = { name: string({ minLength: 1 }), category: string(), model: string(), currency: string(), defaultPrice: number({ minimum: 0 }), costPrice: number({ minimum: 0 }), status: oneOf("active", "disabled"), remark: string() };
const commissionRuleFields: Record<string, JsonSchema> = { ruleType: oneOf("rate", "fixed", "tier", "gross_profit", "none"), rate: number({ minimum: 0, maximum: 1 }), fixedAmount: number({ minimum: 0 }), tierJson: string(), grossProfitRate: number({ minimum: 0, maximum: 1 }), effectiveFrom: string(), effectiveTo: string(), enabled: boolean(), remark: string() };
const salesRecordFields: Record<string, JsonSchema> = { ownerId: string(), month: string({ pattern: "^\\d{4}-\\d{2}$" }), customerId: string(), customerName: string({ minLength: 1 }), productId: string(), productName: string({ minLength: 1 }), quantity: number({ minimum: 0 }), unitPrice: number({ minimum: 0 }), salesAmount: number({ minimum: 0 }), currency: string(), exchangeRate: number({ minimum: 0 }), exchangeRateDate: string(), exchangeRateSource: oneOf("pending", "manual", "finance"), settlementCurrency: { type: "string", enum: ["CNY"] }, basisType: oneOf("deal_amount", "receipt"), basisDate: string(), status: oneOf("draft", "confirmed"), editNote: string() };
define("POST /api/commission/products", objectSchema(["name"], commissionProductFields), "管理员创建提成产品。");
define("PATCH /api/commission/products/{id}", objectSchema([], commissionProductFields), "管理员编辑提成产品。");
define("POST /api/commission/products/{id}/rules", objectSchema(["ruleType"], commissionRuleFields), "管理员创建提成规则；费率必须在 0 到 1 之间。");
define("PATCH /api/commission/rules/{id}", objectSchema([], commissionRuleFields), "管理员编辑提成规则；已使用规则会生成新版本。");
define("POST /api/commission/sales-records", objectSchema(["customerName", "productName"], salesRecordFields), "创建销售记录；人员、客户、币种和计提依据必须来自真实业务数据。");
define("PATCH /api/commission/sales-records/{id}", objectSchema(["editNote"], salesRecordFields), "编辑销售记录必须填写至少 2 字的审计原因。");
define("POST /api/commission/sales-records/sync-from-deals", objectSchema([], { month: string({ pattern: "^\\d{4}-\\d{2}$" }), ownerId: string() }), "从已归档成交商机同步销售记录。");
defineMany(["POST /api/commission/sales-records/{id}/confirm", "POST /api/commission/calculations/{id}/review", "POST /api/commission/calculations/{id}/lock"], emptySchema, "执行提成确认、复核或锁定；服务端按角色和当前状态校验。");
define("POST /api/commission/calculations/recalculate", objectSchema([], { month: string({ pattern: "^\\d{4}-\\d{2}$" }), ownerId: string() }), "基于已确认销售记录重算提成。");
define("POST /api/commission/calculations/{id}/manual-item", objectSchema(["remark"], { itemType: oneOf("bonus", "deduction", "subsidy", "refund", "special", "other"), manualAmount: number(), recordId: string(), remark: string({ minLength: 2 }) }), "管理员手工调整提成，必须记录原因。");
define("POST /api/commission/calculations/{id}/unlock", objectSchema(["reason"], { reason: string({ minLength: 4 }) }), "解锁已锁定提成单并生成新版本，必须记录原因。");
define("POST /api/commission/export", objectSchema([], { month: string({ pattern: "^\\d{4}-\\d{2}$" }), scopeType: oneOf("self", "team", "all"), ownerId: string(), fileType: oneOf("xlsx", "csv") }), "导出当前权限范围内的提成数据。");

const questionFields: Record<string, JsonSchema> = { stem: string({ minLength: 1 }), category: string({ minLength: 1 }), options: array(string({ minLength: 1 }), { minItems: 2, maxItems: 6 }), answerIndex: integer({ minimum: 0 }), answerIndexes: array(integer({ minimum: 0 })), questionType: oneOf("single", "multiple"), tags: array(string()), explanation: string({ minLength: 1 }), difficulty: oneOf("easy", "medium", "hard") };
define("POST /api/exam-questions", objectSchema(["stem", "options"], questionFields), "主管或管理员创建题库题目。");
define("PATCH /api/exam-questions/{id}", objectSchema(["stem", "options"], questionFields), "主管或管理员完整更新题目。");
define("POST /api/exam-questions/import", objectSchema(["questions"], { questions: array(objectSchema(["stem", "options"], questionFields), { minItems: 1, maxItems: 500 }) }), "批量导入题库，先核验题目和正确答案索引。");
define("DELETE /api/exam-questions/{id}", emptySchema, "删除题库题目，需要明确确认。");
const examDraftFields: Record<string, JsonSchema> = { title: string({ minLength: 1, maxLength: 200 }), category: string({ minLength: 1, maxLength: 100 }), questionIds: array(string(), { minItems: 1, maxItems: 300 }), durationMinutes: integer({ minimum: 1, maximum: 240 }), passScore: integer({ minimum: 1, maximum: 100 }), targetRole: oneOf("all", "sales", "manager"), instructions: string({ maxLength: 2000 }) };
const examAnswers = { type: "object", additionalProperties: { oneOf: [{ type: "integer", minimum: 0 }, { type: "array", items: { type: "integer", minimum: 0 } }] } };
define("POST /api/exams", objectSchema(["title", "category", "questionIds"], examDraftFields), "主管或管理员创建考试草稿并使用真实题目 ID；创建不等于发布。");
define("PATCH /api/exams/{id}", objectSchema([], examDraftFields), "修改尚无作答记录的考试草稿或试卷。");
define("POST /api/exams/{id}/questions", objectSchema(["stem", "options"], questionFields), "为考试创建一道题目。");
define("POST /api/exams/{id}/questions/import", objectSchema(["questions"], { questions: array(objectSchema(["stem", "options"], questionFields), { minItems: 1, maxItems: 300 }) }), "为考试批量导入题目。");
define("PATCH /api/exams/{id}/publish", objectSchema(["assigneeIds"], { assigneeIds: array(string(), { minItems: 1, maxItems: 500 }), startAt: string({ format: "date-time" }), endAt: string({ format: "date-time" }), durationMinutes: integer({ minimum: 1, maximum: 240 }), passScore: integer({ minimum: 1, maximum: 100 }), maxAttempts: integer({ minimum: 1, maximum: 10 }), allowReview: boolean(), instructions: string({ maxLength: 2000 }) }), "发布考试必须冻结真实考生名单、时间与考试规则；服务端生成题目快照和指派记录。");
define("PATCH /api/exams/{id}/close", emptySchema, "关闭考试会自动提交进行中的作答，必须明确确认影响。");
define("DELETE /api/exams/{id}", emptySchema, "删除考试及其指派、快照和作答记录，需要明确确认。");
define("POST /api/exams/bulk-delete", idsSchema, "批量删除考试及作答记录，需要单独确认完整清单。");
define("POST /api/exams/{id}/start", emptySchema, "当前账号开始或恢复本人被指派的考试，服务端创建限时作答会话。");
define("PATCH /api/exam-attempts/{id}/answers", objectSchema(["answers"], { answers: examAnswers }), "仅保存当前账号本人的进行中答案，不判分、不交卷。");
define("POST /api/exam-attempts/{id}/submit", objectSchema([], { answers: examAnswers }), "提交当前账号本人的考试会话，分数完全由服务端发布快照计算。");
define("POST /api/exams/{id}/submit", objectSchema([], { answers: examAnswers }), "旧版兼容交卷入口；新流程应使用开考会话和 attempt 提交接口。");

const reminderFields: Record<string, JsonSchema> = { title: string({ minLength: 1 }), rule: string({ minLength: 1 }), dueAt: string({ minLength: 1 }), channel: { type: "string", enum: ["站内"] }, ruleType: oneOf("quote_no_reply", "sample_feedback", "inactive_customer", "high_value_revisit", "custom_due"), targetStage: string(), days: integer({ minimum: 0, maximum: 90 }), generateTodo: boolean(), priority: oneOf("high", "medium", "normal"), enabled: boolean(), targetOwnerId: string() };
define("POST /api/reminders", objectSchema([], reminderFields), "创建站内提醒规则；目标负责人必须在当前权限范围内。");
define("PATCH /api/reminders/{id}", objectSchema([], reminderFields), "编辑提醒规则。");
defineMany(["POST /api/reminders/{id}/run", "POST /api/reminders/{id}/toggle"], emptySchema, "运行或启停提醒规则；运行只创建站内待办，不外发消息。");

define("POST /api/import-export/jobs", objectSchema(["name", "type", "rows"], { name: string({ minLength: 1 }), type: oneOf("import", "export"), rows: integer({ minimum: 0 }) }), "登记导入导出任务。");
define("POST /api/import-export/customers/import", objectSchema(["rows"], { rows: array(objectSchema(["company"], { ...customerFields, amount: number({ minimum: 0 }) }), { minItems: 1, maxItems: 2000 }), fileName: string() }), "批量导入客户；同名本人客户会被更新，执行前必须确认数据范围。");
define("POST /api/import-export/customers/export", emptySchema, "导出当前账号可见客户数据。");

const documentItemFields: Record<string, JsonSchema> = { id: string({ maxLength: 64 }), productId: string({ maxLength: 64 }), product: string({ minLength: 1, maxLength: 500 }), model: string({ maxLength: 200 }), sku: string({ maxLength: 80 }), material: string({ maxLength: 200 }), finish: string({ maxLength: 200 }), hsCode: string({ maxLength: 40 }), quantity: number({ minimum: 0 }), unit: string({ maxLength: 40 }), unitPrice: number({ minimum: 0 }), originCountry: string({ maxLength: 80 }), weightKg: number({ minimum: 0 }), packageCount: integer({ minimum: 0 }) };
const documentFields: Record<string, JsonSchema> = { customerId: string({ maxLength: 64 }), dealId: string({ maxLength: 64 }), revision: integer({ minimum: 1 }), derivedFromDocumentId: string({ maxLength: 64 }), derivedFromType: oneOf("PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"), type: oneOf("PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS"), title: string({ minLength: 1, maxLength: 255 }), number: string({ minLength: 1, maxLength: 80 }), issueDate: string({ minLength: 1, maxLength: 40 }), buyer: string({ maxLength: 200 }), buyerAddress: string({ maxLength: 4000 }), buyerContact: string({ maxLength: 200 }), seller: string({ minLength: 1, maxLength: 200 }), sellerAddress: string({ maxLength: 4000 }), currency: string({ minLength: 1, maxLength: 12 }), incoterm: string({ minLength: 1, maxLength: 80 }), paymentTerm: string({ maxLength: 255 }), shippingMethod: string({ maxLength: 120 }), portLoading: string({ maxLength: 120 }), portDischarge: string({ maxLength: 120 }), validityDate: string({ maxLength: 40 }), bankInfo: string({ maxLength: 8000 }), notes: string({ maxLength: 8000 }), templateStyle: oneOf("executive", "classic", "compact", "indigo", "emerald", "rose", "slate", "amber", "longtec", "custom-b", "custom-c"), status: oneOf("draft", "ready", "pending_approval", "approved", "rejected", "exported", "void"), approvalNote: string({ maxLength: 2000 }), approvedAt: string({ maxLength: 100 }), approvedBy: string({ maxLength: 64 }), audits: array({}), sendRecords: array({}), items: array(objectSchema(["product"], documentItemFields), { minItems: 1, maxItems: 80 }), templateData: objectSchema([], { orderNo: string({ maxLength: 80 }), purchaseRef: string({ maxLength: 80 }), buyerPhone: string({ maxLength: 120 }), buyerEmail: string({ maxLength: 180 }), buyerTaxNo: string({ maxLength: 160 }), consigneeAddress: string({ maxLength: 4000 }), deliveryTime: string({ maxLength: 200 }), depositPercent: number({ minimum: 0, maximum: 100 }), discount: number({ minimum: 0 }), packages: array(objectSchema([], { id: string({ maxLength: 64 }), label: string({ maxLength: 200 }), contents: string({ maxLength: 300 }), model: string({ maxLength: 120 }), netWeight: number({ minimum: 0 }), grossWeight: number({ minimum: 0 }), dimensions: string({ maxLength: 120 }), destination: string({ maxLength: 120 }) }), { maxItems: 60 }), packagingPlanId: string({ maxLength: 80 }), packagingPlanName: string({ maxLength: 200 }) }) };
const documentAssetPlacementFields: Record<string, JsonSchema> = {
  horizontal: oneOf("template", "left", "center", "right"),
  vertical: oneOf("template", "top", "middle", "bottom"),
  offsetX: integer({ minimum: -200, maximum: 200 }),
  offsetY: integer({ minimum: -200, maximum: 200 }),
  scale: integer({ minimum: 50, maximum: 150 })
};
const documentDefaultFields: Record<string, JsonSchema> = {
  seller: string({ maxLength: 240 }), sellerAddress: string({ maxLength: 4000 }), sellerContact: string({ maxLength: 200 }),
  sellerPhone: string({ maxLength: 120 }), sellerEmail: string({ maxLength: 180 }), sellerWebsite: string({ maxLength: 500 }), sellerTaxNo: string({ maxLength: 160 }),
  bankInfo: string({ maxLength: 8000 }), currency: string({ maxLength: 12 }), incoterm: string({ maxLength: 80 }), paymentTerm: string({ maxLength: 255 }),
  shippingMethod: string({ maxLength: 120 }), portLoading: string({ maxLength: 120 }), validityDays: integer({ minimum: 0, maximum: 365 }), notes: string({ maxLength: 8000 }),
  language: oneOf("EN", "ES", "RU", "AR", "ZH"), templateStyle: oneOf("executive", "classic", "compact", "indigo", "emerald", "rose", "slate", "amber", "longtec", "custom-b", "custom-c"),
  letterheadId: string({ maxLength: 64 }), stampId: string({ maxLength: 64 }), signatureId: string({ maxLength: 64 }), includeProductImages: boolean()
};
define("DELETE /api/trade-document-imports/{id}", emptySchema, "删除尚未生成正式单据的导入分析及其源文件，需要明确确认。");
define("POST /api/trade-document-imports/analyze", emptySchema, "分析用户已明确上传的单据二进制文件；文件名、类型和内容由上传流程提供，Agent 不得伪造文件。");
define("POST /api/trade-document-imports/analyze-ocr", emptySchema, "对用户已明确上传的单据图片做 OCR 识别；图片数据由上传流程提供，Agent 不得伪造图片内容。");
define("POST /api/trade-document-imports/{id}/confirm", objectSchema(["document"], { document: objectSchema(["title", "number", "issueDate", "seller", "items"], documentFields) }), "将已审核的导入分析生成为单据草稿，必须完整确认识别字段和商品明细。");
define("POST /api/trade-document-imports/{id}/recognition-template", objectSchema(["name", "document"], { name: string({ minLength: 1, maxLength: 120 }), familyId: string({ maxLength: 64 }), document: objectSchema(["title", "number", "issueDate", "seller", "items"], documentFields) }), "把已审核的导入分析字段保存为识别模板；模板名称与单据字段必须真实确认。");
define("POST /api/trade-document-recognition-templates/{id}/archive", emptySchema, "归档识别模板；归档后不再参与新单据识别匹配。");
define("POST /api/trade-document-recognition-templates/{id}/restore", emptySchema, "恢复已归档的识别模板。");
define("PUT /api/document-defaults", objectSchema([], documentDefaultFields), "维护当前团队的单据默认资料，仅管理员可执行。");
define("POST /api/document-assets/letterheads", objectSchema(["name", "companyName"], {
  id: string({ maxLength: 64 }), name: string({ minLength: 1, maxLength: 160 }), companyName: string({ minLength: 1, maxLength: 240 }),
  address: string({ maxLength: 4000 }), phone: string({ maxLength: 120 }), email: string({ maxLength: 180 }), website: string({ maxLength: 500 }),
  bankInfo: string({ maxLength: 8000 }), logoUrl: string({ maxLength: 512 }), logoPlacement: objectSchema([], documentAssetPlacementFields),
  logoPlacements: { type: "object", additionalProperties: objectSchema([], documentAssetPlacementFields) },
  isDefault: boolean(), enabled: boolean()
}), "创建或修改当前团队的单据抬头；Logo 必须引用本系统已上传文件。");
define("POST /api/document-assets/stamps", objectSchema(["name", "imageUrl"], {
  id: string({ maxLength: 64 }), name: string({ minLength: 1, maxLength: 160 }), imageUrl: string({ minLength: 1, maxLength: 512 }),
  placement: objectSchema([], documentAssetPlacementFields), isDefault: boolean(), enabled: boolean()
}), "创建或修改当前团队的印章；图片必须引用本系统已上传文件。");
define("POST /api/document-assets/signatures", objectSchema(["name", "imageUrl"], {
  id: string({ maxLength: 64 }), name: string({ minLength: 1, maxLength: 160 }), signerName: string({ maxLength: 160 }), signerTitle: string({ maxLength: 160 }),
  imageUrl: string({ minLength: 1, maxLength: 512 }), isDefault: boolean(), enabled: boolean()
}), "创建或修改当前团队的签名；图片必须引用本系统已上传文件。");
defineMany(["DELETE /api/document-assets/letterheads/{id}", "DELETE /api/document-assets/stamps/{id}", "DELETE /api/document-assets/signatures/{id}"], emptySchema, "删除或停用当前团队的单据素材，需要明确确认。");
define("POST /api/document-assets/upload", objectSchema(["image", "mime", "kind"], {
  image: string({ minLength: 1, maxLength: 3000000 }), mime: oneOf("image/png", "image/jpeg"), kind: oneOf("letterhead-logo", "stamp", "signature", "product")
}), "上传用户明确选择的 PNG/JPEG 单据素材，不得生成或替换用户未确认的图片。");
define("POST /api/trade-documents", objectSchema(["title", "number", "issueDate", "seller", "items"], documentFields), "创建 PI/CI 单据；客户、商机、商品和贸易条款必须来自真实业务数据。");
define("POST /api/trade-documents/{id}/convert", objectSchema(["targetType"], { targetType: oneOf("PI", "CI", "PO", "CUSTOMS", "PL", "CONTRACT", "QUOTATION", "COO", "SHIPPING", "MARKS") }), "从当前可见单据生成其它类型的独立草稿；源单据不会被覆盖，响应 document.id 是完成证据。");
define("PATCH /api/trade-documents/{id}", objectSchema(["title", "number", "issueDate", "seller", "items"], documentFields), "完整更新未审批单据；已审批或导出单据必须创建新版本。");
define("PATCH /api/trade-documents/{id}/excel-options", objectSchema([], { letterheadId: string({ maxLength: 64 }), stampId: string({ maxLength: 64 }), signatureId: string({ maxLength: 64 }), includeProductImages: boolean() }), "修改未审批单据的 Excel 抬头、印章、签名和商品图片选项。");
defineMany(["POST /api/trade-documents/{id}/export-xlsx", "POST /api/trade-documents/{id}/preview-xlsx"], objectSchema(["templateId"], { templateId: string({ minLength: 1, maxLength: 120 }) }), "使用用户选定的有效模板预览或导出高级 Excel；服务端复核单据归属、模板类型和审批设置。");
defineMany(["POST /api/trade-documents/{id}/revision", "POST /api/trade-documents/{id}/export"], emptySchema, "创建单据新版本或导出已审批单据。");
defineMany(["POST /api/trade-documents/{id}/submit-approval", "POST /api/trade-documents/{id}/approve"], objectSchema([], { note: string() }), "提交或批准贸易单据，可记录审批说明。");
define("POST /api/trade-documents/{id}/reject", objectSchema(["note"], { note: string({ minLength: 1 }) }), "驳回单据必须填写原因。");
define("POST /api/trade-documents/{id}/send", objectSchema(["recipient"], { channel: oneOf("email", "whatsapp", "wechat", "manual"), recipient: string({ minLength: 1 }), message: string() }), "记录或发送已审批单据；渠道、接收方和内容冻结后确认。");
define("POST /api/deals/{dealId}/generate-customs", emptySchema, "根据真实商机、客户及已有关联单据生成报关资料草稿。");
define("POST /api/customs-documents/export", objectSchema(["customsDocument"], { customsDocument: { type: "object", required: ["customerId", "dealId", "number", "issueDate", "items"], additionalProperties: false, properties: { id: string(), customerId: string({ minLength: 1 }), dealId: string({ minLength: 1 }), tradeDocumentId: string(), number: string({ minLength: 1 }), issueDate: string({ minLength: 1 }), shipper: string(), shipperAddress: string(), shipperTaxNo: string(), consignee: string(), consigneeAddress: string(), manufacturer: string(), manufacturerTaxNo: string(), transportMode: string(), vesselName: string(), exitPort: string(), exitDate: string(), tradeMode: string(), supervisionMode: string(), tradeCountry: string(), destinationCountry: string(), packageType: string(), packageCount: number({ minimum: 0 }), grossWeight: number({ minimum: 0 }), netWeight: number({ minimum: 0 }), tradeMethod: string(), contractNo: string(), currency: string(), incoterm: string(), paymentTerm: string(), notes: string(), status: oneOf("draft", "ready", "exported"), ownerId: string(), teamId: string(), updatedAt: string(), items: array(objectSchema(["product"], { ...documentItemFields, brand: string(), brandType: string(), exportBenefit: string(), inspectionCode: string(), productEnglish: string() }), { minItems: 1 }) } } }), "导出报关资料；服务端再次校验商机、客户归属和必填报关字段。");

defineMany(["POST /api/wecom/messages/{id}/archive", "POST /api/tools/ocr/jobs/{id}/sync-lead", "POST /api/prospect-agent-jobs/{id}/retry", "POST /api/prospect-agent-jobs/{id}/cancel", "POST /api/prospect-schedules/{id}/pause", "POST /api/prospect-schedules/{id}/resume", "DELETE /api/prospect-schedules/{id}", "POST /api/dashboard/priority-tasks/batch-process"], emptySchema, "执行当前账号有权限的状态动作；服务端核验对象归属和可转换状态。");
define("POST /api/wecom-command/endpoints/{id}/disable", emptySchema, "停用当前团队的企业微信指令回调；服务端按当前管理员团队范围校验目标端点。");
define("DELETE /api/wecom-command/bindings/{id}", emptySchema, "撤销当前团队的企业微信成员绑定；服务端按当前管理员团队范围校验目标绑定。");
define("POST /api/wecom/commands/{callbackPublicId}", emptySchema, "接收企业微信官方加密回调；该公开入口只执行签名、时间窗、解密和绑定校验，不接受 Agent 伪造业务指令。");
define("POST /api/tools/ocr/jobs/{id}/recognize", objectSchema([], { confidence: number({ minimum: 0, maximum: 100 }), company: string({ maxLength: 200 }), contact: string({ maxLength: 120 }), title: string({ maxLength: 120 }), email: string({ maxLength: 254 }), whatsapp: string({ maxLength: 60 }), wechat: string({ maxLength: 80 }), phone: string({ maxLength: 60 }), country: string({ maxLength: 80 }), city: string({ maxLength: 120 }) }), "保存名片 OCR 识别结果；仅写入真实识别或人工纠正的字段。");
define("POST /api/tools/ocr/batches", objectSchema(["files"], { files: array(objectSchema(["name", "size", "mime"], { name: string({ minLength: 1, maxLength: 255 }), size: integer({ minimum: 1, maximum: 2097152 }), mime: oneOf("image/png", "image/jpeg", "image/webp") }), { minItems: 1, maxItems: 50 }) }), "为用户明确选择的名片图片建立批量 OCR 任务，单批最多 50 张。");
defineMany(["DELETE /api/tools/ocr/batches/{batchId}", "DELETE /api/tools/ocr/jobs/{id}/image"], emptySchema, "删除本人 OCR 批次或任务图片，需要明确确认。");
define("POST /api/tools/ocr/jobs/{id}/image", objectSchema(["image", "mime"], { image: string({ minLength: 1, maxLength: 3000000 }), mime: oneOf("image/png", "image/jpeg", "image/webp"), fileName: string({ maxLength: 255 }) }), "为本人 OCR 任务上传用户明确选择的名片图片。");
define("POST /api/tools/ocr/jobs/{id}/recognize-image", emptySchema, "使用当前账号已配置的视觉模型识别本人已上传的名片图片。");
define("POST /api/prospect-list/{id}/contact-enrichment", objectSchema([], { force: boolean() }), "从已配置的合规来源补充本人候选客户联系方式；强制重试必须由用户明确要求。");
define("POST /api/prospect-list/{id}/identity-bootstrap/discover", objectSchema(["providerId"], { providerId: oneOf("gleif", "companies_house", "sec_edgar", "fr_company_search") }), "使用已启用的企业登记数据源查找候选客户注册号，不访问未授权来源。");
define("PATCH /api/prospect-list/{id}/details", objectSchema(["company", "website"], { company: string({ minLength: 1, maxLength: 200 }), business: string({ maxLength: 255 }), country: string({ maxLength: 80 }), website: string({ minLength: 3, maxLength: 255 }), contact: string({ maxLength: 120 }), contactInfo: string({ maxLength: 255 }), description: string({ maxLength: 1000 }) }), "更新未入库候选详情，信息必须有来源依据。");
define("PATCH /api/prospect-list/batch", objectSchema(["ids", "action"], { ids: array(string({ minLength: 1 }), { minItems: 1, maxItems: 100 }), action: oneOf("mark-contactable", "exclude", "restore", "assign"), ownerId: string({ minLength: 1 }), reason: string({ maxLength: 255 }), requestId: string({ minLength: 1, maxLength: 120 }), effectiveAt: string({ format: "date-time" }) }), "批量处理候选客户；分配涉及人员目录且只允许主管或管理员执行。");

const qualificationRequestId = string({ minLength: 8, maxLength: 120 });
const qualificationEvidenceSource = oneOf("official_website", "licensed_data", "public_directory", "crm_manual");
define("POST /api/prospect-list/{id}/qualification/company", objectSchema([
  "requestId", "providerCode", "registrationNumber", "operatingStatus", "jurisdiction",
  "sourceRef", "authorityCode", "observedAt", "validUntil"
], {
  requestId: qualificationRequestId,
  providerCode: oneOf("gleif", "companies_house", "sec_edgar", "fr_company_search"),
  registrationNumber: string({ minLength: 2, maxLength: 80 }),
  operatingStatus: oneOf("active", "registered", "operating", "in_operation", "inactive", "dissolved", "liquidated", "struck_off", "closed"),
  jurisdiction: string({ minLength: 2, maxLength: 40 }),
  sourceRef: string({ minLength: 3, maxLength: 1000, pattern: "^https://" }),
  authorityCode: string({ minLength: 2, maxLength: 80 }),
  observedAt: string({ format: "date-time" }),
  validUntil: string({ format: "date-time" }),
  officialDomain: string({ maxLength: 500 })
}), "记录来自白名单企业登记机关的企业核验事实；AI 只能整理真实返回值，提交前必须由用户确认来源和注册号。");

const icpDimensionScores = objectSchema([
  "productApplicationMatch", "customerType", "marketCountry", "companyAuthenticity",
  "purchasingChannelCapability", "contactability", "freshness"
], {
  productApplicationMatch: integer({ minimum: 0, maximum: 30 }),
  customerType: integer({ minimum: 0, maximum: 15 }),
  marketCountry: integer({ minimum: 0, maximum: 10 }),
  companyAuthenticity: integer({ minimum: 0, maximum: 15 }),
  purchasingChannelCapability: integer({ minimum: 0, maximum: 15 }),
  contactability: integer({ minimum: 0, maximum: 10 }),
  freshness: integer({ minimum: 0, maximum: 5 })
});
const icpEvidence = objectSchema([
  "field", "value", "sourceType", "providerCode", "sourceRef", "observedAt"
], {
  field: oneOf("product_match", "customer_type", "market_match", "purchasing_capability", "freshness"),
  value: string({ minLength: 2, maxLength: 1000 }),
  sourceType: qualificationEvidenceSource,
  providerCode: string({ minLength: 2, maxLength: 80 }),
  sourceRef: string({ minLength: 3, maxLength: 1000 }),
  excerpt: string({ maxLength: 1000 }),
  observedAt: string({ format: "date-time" }),
  expiresAt: string({ format: "date-time" })
});
define("POST /api/prospect-list/{id}/qualification/icp", objectSchema([
  "requestId", "dimensionScores", "evidence"
], {
  requestId: qualificationRequestId,
  campaignId: string({ maxLength: 80 }),
  campaignVersion: integer({ minimum: 1 }),
  dimensionScores: icpDimensionScores,
  evidence: array(icpEvidence, { minItems: 1, maxItems: 12 }),
  hardGateReasonCodes: array(string({ minLength: 1, maxLength: 80 }), { maxItems: 20 })
}), "基于已记录证据生成 ICP 评分快照；不得让 AI 补造证据或把推断写成事实。");
define("POST /api/prospect-list/{id}/qualification/icp/{assessmentId}/approve", objectSchema(["requestId"], {
  requestId: qualificationRequestId
}), "批准当前 ICP 评分快照；必须由用户明确确认，资料变化后旧批准失效。");

define("POST /api/prospect-list/{id}/qualification/channel", objectSchema([
  "requestId", "contactType", "identityStatus", "channelType", "value", "sourceType",
  "sourceProviderCode", "sourceRef", "acquiredAt", "verificationBasis",
  "verificationProviderCode", "verificationReasonCode", "verifiedAt", "expiresAt", "humanConfirmed"
], {
  requestId: qualificationRequestId,
  contactType: oneOf("named_person", "department", "company_public"),
  name: string({ maxLength: 120 }),
  department: string({ maxLength: 120 }),
  title: string({ maxLength: 120 }),
  identityStatus: oneOf("unconfirmed", "source_confirmed", "human_confirmed"),
  channelType: oneOf("email", "phone", "whatsapp", "website_form"),
  value: string({ minLength: 3, maxLength: 500 }),
  sourceType: qualificationEvidenceSource,
  sourceProviderCode: string({ minLength: 2, maxLength: 80 }),
  sourceRef: string({ minLength: 3, maxLength: 1000 }),
  excerpt: string({ maxLength: 1000 }),
  acquiredAt: string({ format: "date-time" }),
  verificationBasis: oneOf("official_source_manual", "provider_verified", "positive_reply"),
  verificationProviderCode: string({ minLength: 2, maxLength: 80 }),
  verificationReasonCode: string({ minLength: 2, maxLength: 120 }),
  verifiedAt: string({ format: "date-time" }),
  expiresAt: string({ format: "date-time" }),
  humanConfirmed: { type: "boolean", enum: [true] }
}), "保存已核验联系渠道；humanConfirmed 只能代表用户实际完成确认，AI 不得自行设置为事实。");
define("POST /api/prospect-list/{id}/qualification/contactability/evaluate", objectSchema(["requestId"], {
  requestId: qualificationRequestId,
  channelId: string({ maxLength: 90 })
}), "针对当前企业、ICP 和渠道快照计算可联系门禁，不代表自动批准。");
define("POST /api/prospect-list/{id}/qualification/contactability/{decisionId}/approve", objectSchema(["requestId"], {
  requestId: qualificationRequestId
}), "批准当前可联系决策；必须由归属业务员明确确认，AI 不得代替人工批准。");
define("POST /api/prospect-list/{id}/qualification/suppress", objectSchema([
  "requestId", "scope", "action", "reasonCode", "effectiveAt"
], {
  requestId: qualificationRequestId,
  scope: oneOf("contact_channel", "contact_all", "organization_channel", "organization_all"),
  action: oneOf("imposed", "revoked"),
  contactId: string({ maxLength: 90 }),
  channelId: string({ maxLength: 90 }),
  channelType: oneOf("email", "phone", "whatsapp", "website_form"),
  reasonCode: string({ minLength: 2, maxLength: 120 }),
  reasonNote: string({ maxLength: 500 }),
  effectiveAt: string({ format: "date-time" }),
  expiresAt: string({ format: "date-time" }),
  doNotContact: boolean()
}), "施加或撤销联系抑制；企业永久禁止联系属于高影响人工确认动作。");

const leadFinderFields: Record<string, JsonSchema> = { productKeywords: string(), countries: string(), industry: string(), customerType: string(), goal: string(), excludeKeywords: string(), sources: array(string({ pattern: "^[a-z0-9_]+$" }), { maxItems: 64 }), useAi: boolean(), limit: number({ minimum: 1, maximum: 30 }) };
define("POST /api/tools/products", objectSchema(["nameZh"], productFields), "创建或更新本人的产品资料；只能提交用户确认的产品字段，ownerId 和 teamId 由服务端写入。");
define("DELETE /api/tools/products/{id}", emptySchema, "删除本人的产品资料；必须明确确认目标产品 ID。");
define("POST /api/tools/product-categories", objectSchema(["name"], { name: string({ minLength: 1, maxLength: 80 }) }), "创建当前团队的产品分类。");
define("PATCH /api/tools/product-categories", objectSchema(["currentName", "name"], { currentName: string({ minLength: 1, maxLength: 80 }), name: string({ minLength: 1, maxLength: 80 }) }), "重命名当前团队的产品分类，并同步更新相关产品。");
define("DELETE /api/tools/product-categories/{name}", emptySchema, "删除当前团队的产品分类并清空相关产品分类字段，需要明确确认。");
define("POST /api/tools/shipments", objectSchema([], shipmentFields), "创建或更新本人的发货记录；运单号、物流状态和商品明细必须来自用户确认的信息。");
define("DELETE /api/tools/shipments/{id}", emptySchema, "删除本人的发货记录；必须明确确认目标发货记录 ID。");
define("POST /api/tools/shipments/{id}/sync", emptySchema, "访问承运商官方接口同步本人指定发货记录；发货记录 ID 来自路径且必须由服务端校验归属，不接受 ownerId 或 teamId。");
define("POST /api/tools/shipments/sync-all", emptySchema, "访问承运商官方接口批量同步本人全部在途发货记录；调用范围由登录身份确定，不接受 ownerId 或 teamId。");
define("POST /api/tools/shipments/ocr", objectSchema(["image"], {
  image: string({ minLength: 1, maxLength: 20_000_000 }),
  mime: oneOf("image/png", "image/jpeg")
}), "把用户明确选择的运单图片发送给已配置的视觉模型识别；图片载荷和 MIME 类型必须冻结确认。");
define("POST /api/lead-finder/parse-goal", objectSchema(["goal"], {
  goal: string({ minLength: 1, maxLength: 2000 })
}), "把用户的搜客目标发送给已配置的 AI 模型并返回可编辑搜索结构；不得把解析结果直接视为已启动搜客。");

/* 订单履约：状态推进、发货回写与单证豁免都是不可逆的业务事实，Agent 只能用用户确认过的参数。 */
const orderItemFields: Record<string, JsonSchema> = {
  id: string({ maxLength: 64 }),
  lineNo: integer({ minimum: 1 }),
  product: string({ minLength: 1, maxLength: 200 }),
  spec: string({ maxLength: 200 }),
  qty: number({ minimum: 0, maximum: 1_000_000 }),
  unit: string({ maxLength: 20 }),
  unitPrice: number({ minimum: 0, maximum: 100_000_000 }),
  remark: string({ maxLength: 500 })
};

const orderStatusValues = ["pending", "confirmed", "in_production", "ready_to_ship", "shipped", "delivered", "completed", "cancelled"] as const;

const orderFields: Record<string, JsonSchema> = {
  customerId: string({ minLength: 1, maxLength: 64 }),
  dealId: string({ maxLength: 64 }),
  /** 公司自己的订单号；与系统编号 orderNo 是两回事，必须来自用户原话，不得编造。 */
  companyOrderNo: string({ maxLength: 80 }),
  currency: string({ maxLength: 12 }),
  incoterm: string({ maxLength: 80 }),
  paymentTerm: string({ maxLength: 255 }),
  portLoading: string({ maxLength: 120 }),
  portDischarge: string({ maxLength: 120 }),
  buyerPoNo: string({ maxLength: 80 }),
  /** ERP 单号：ERP 未接入时可手工填；同为标识字段，不参与发货后锁定。 */
  erpOrderNo: string({ maxLength: 80 }),
  productionRequired: boolean(),
  expectedShipAt: string({ maxLength: 20 }),
  remark: string({ maxLength: 2000 }),
  items: array(objectSchema([], orderItemFields), { minItems: 1, maxItems: 100 })
};

define("POST /api/orders", objectSchema(["customerId", "items"], orderFields), "手工建单：客户、明细与条款必须来自用户确认的信息；CRM 系统编号 orderNo、ownerId、teamId 与金额由服务端生成，不得由 Agent 指定；companyOrderNo 是公司实际订单号，只能照抄用户给的号，没有就留空。");
define("PATCH /api/orders/{id}", objectSchema([], { ...orderFields, expectedUpdatedAt: string({ maxLength: 40 }) }), "修改发货前订单的条款与明细；已发货订单只能改单号（公司单号/客户 PO/ERP 单号）与备注，已有发货记录时不得改数量。");
define("POST /api/orders/{id}/status", objectSchema(["toStatus"], {
  toStatus: oneOf(...orderStatusValues),
  expectedStatus: oneOf(...orderStatusValues),
  reason: string({ maxLength: 500 }),
  deliveredAt: string({ maxLength: 40 }),
  docsWaiver: boolean(),
  secondConfirm: boolean()
}), "推进或回退订单状态：回退必须给出原因并需要订单状态回退权限；已发货之后取消要二次确认；shipped 只能由发货单回写，禁止手工设置。");
define("POST /api/orders/{id}/notes", objectSchema(["content"], {
  content: string({ minLength: 1, maxLength: 2000 })
}), "给订单追一条履约备注，只记录用户确认过的信息。");
define("POST /api/orders/{id}/files", objectSchema([], {
  assetId: string({ minLength: 1, maxLength: 64 }),
  fileId: string({ minLength: 1, maxLength: 64 }),
  kind: oneOf("contract", "pi", "ci", "pl", "inspection", "other"),
  note: string({ maxLength: 200 })
}), "把文件关联到订单：assetId 指向文件中心的链接资料，fileId 指向已上传的真文件，二者必填其一且都必须是用户可见的真实对象。");
define("PATCH /api/orders/{id}/files/{fileId}", objectSchema([], {
  kind: oneOf("contract", "pi", "ci", "pl", "inspection", "other"),
  note: string({ maxLength: 200 })
}), "只调整订单文件的分类与备注，不改变关联关系；分类必须取受控值，不能由模型自造。");
define("DELETE /api/orders/{id}/files/{fileId}", emptySchema, "取消订单与文件的关联，不删除文件本身；需要明确确认关联 ID。");
define("POST /api/files", emptySchema, "上传文件本体。二进制内容由用户上传流程提供，文件名走 x-file-name 头；文件内容无法由 Agent 生成或伪造。返回 file.id 是完成证据。");
define("POST /api/files/uploads", objectSchema(["fileName", "size", "clientToken"], {
  fileName: string({ minLength: 1, maxLength: 255 }),
  size: integer({ minimum: 1, maximum: 104857600 }),
  sha256: string({ pattern: "^[a-f0-9]{64}$" }),
  clientToken: string({ minLength: 8, maxLength: 64 }),
  contextType: oneOf("order"),
  contextId: string({ maxLength: 64 }),
  kind: string({ maxLength: 20 })
}), "开启分片上传会话（大文件/弱网续传用）。同一 clientToken 会复用已有会话，不会产生第二份文件；分片二进制由上传流程提供，Agent 无法伪造。返回 session.id 与缺失分片列表。");
define("PUT /api/files/uploads/{id}/chunks/{index}", emptySchema, "上传单个分片（application/octet-stream）。片序号从 0 开始，除最后一片外必须整片大小；重复上传同一片是幂等的。");
define("POST /api/files/uploads/{id}/complete", emptySchema, "拼装全部分片并登记文件。缺片会返回 409 与缺失清单；sha256 不一致返回 422 并作废本次上传，绝不落库半截文件。");
define("DELETE /api/files/uploads/{id}", emptySchema, "取消未完成的分片上传并删除临时分片；已完成的上传不能取消（返回 409）。");
define("POST /api/files/{id}/derive", emptySchema, "重试在线预览转换（Office→PDF / HEIC→JPG / 缩略图）。转换在后台串行队列执行，失败不影响原文件下载。");
define("POST /api/files/{id}/recycle", reasonSchema, "把文件移入回收站（30 天内可恢复）；不删除字节，处于合规保留期的文件会被拒绝。");
define("POST /api/files/{id}/restore", emptySchema, "从回收站恢复文件；文件必须原本处于回收状态。");
define("DELETE /api/files/{id}", emptySchema, "彻底删除一个已在回收站、且没有任何引用的文件。不可恢复，必须先确认。");
define("POST /api/storage/settings", objectSchema([], {
  autoPurgeEnabled: boolean(),
  rootUri: string({ maxLength: 500 })
}), "修改文件存储配置（是否自动清理回收站、存储根目录）。会影响全公司文件的可访问性，必须先取得明确确认。");

// --- M3–M6：分享 / 版本 / 批量 / 合规 / 打包 ---------------------------------
define("GET /api/files", emptySchema, "按状态、归属、业务对象、关键字分页查询文件台账；普通账号只看到与自己或本团队相关的文件。返回 items 与 total 是完成证据。");
define("POST /api/files/batch", objectSchema(["action", "ids"], {
  action: oneOf("recycle", "restore", "delete", "hold", "unhold"),
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 50 }),
  reason: string({ maxLength: 40 })
}), "对最多 50 个文件批量执行回收/恢复/彻底删除/合规保留。预检不通过时整批不执行；批量删除与合规保留必须先取得明确确认。");
define("GET /api/files/audit", emptySchema, "查询文件访问审计日志（谁在什么时候预览、下载、分享、删除）。仅管理员可查全量。");
define("POST /api/files/{id}/hold", objectSchema(["hold"], {
  hold: boolean(),
  retainUntil: string({ maxLength: 20 })
}), "设置或解除合规保留。保留期内文件不能被回收或删除，必须先取得明确确认。");
define("POST /api/files/transfer-owner", objectSchema(["fromUserId", "toUserId"], {
  fromUserId: string({ minLength: 1, maxLength: 64 }),
  toUserId: string({ minLength: 1, maxLength: 64 })
}), "把某个账号名下的全部文件转给另一个账号（离职交接）。会影响归属与配额，必须先取得明确确认。");
define("POST /api/files/{id}/shares", objectSchema([], {
  mode: oneOf("preview", "download"),
  expiresInHours: integer({ minimum: 1, maximum: 2160 }),
  maxViews: integer({ minimum: 0, maximum: 10000 }),
  password: string({ maxLength: 64 }),
  watermarkText: string({ maxLength: 120 })
}), "为文件创建对外分享链接（可设密码、有效期、查看次数、水印）。这是对外出口，链接一旦生成即可被外部访问。返回 share.url 是完成证据。");
define("GET /api/files/{id}/shares", emptySchema, "列出某文件已创建的全部分享链接及其使用次数、剩余次数、撤销状态。");
define("GET /api/shares", emptySchema, "列出当前账号可见范围内的全部分享链接，用于集中撤销与审计。");
define("DELETE /api/share-links/{id}", emptySchema, "立即撤销一个分享链接，撤销后外部访问立刻失效。不可恢复，必须先确认。");
define("GET /api/files/{id}/versions", emptySchema, "列出一个文件的全部历史版本，并标出当前版本。");
define("POST /api/files/{id}/versions", emptySchema, "上传该文件的新版本（application/octet-stream，文件名走 x-file-name 头）。新版本成为当前版本，但不会自动改变已关联订单的引用。");
define("POST /api/files/{id}/versions/{versionId}/promote", objectSchema([], {
  migrateReferences: boolean()
}), "把某个历史版本设为当前版本；migrateReferences=true 时同时把订单等业务引用改指到该版本。");
define("POST /api/files/zip", objectSchema(["ids"], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 50 }),
  name: string({ maxLength: 80 })
}), "把最多 50 个文件流式打包成 zip。每个文件都会逐个过权限校验，无权访问的直接跳过并在 X-Skipped-Count 里计数。");
define("POST /api/files/merge-pdf", objectSchema(["ids"], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 2, maxItems: 20 }),
  name: string({ maxLength: 80 })
}), "按数组顺序把 2–20 个 PDF 合并成一个；任一文件不是 PDF 则整次拒绝。");
define("POST /api/storage/verify", objectSchema([], {
  limit: integer({ minimum: 1, maximum: 200 }),
  afterId: string({ maxLength: 64 })
}), "抽样巡检文件完整性：比对磁盘大小与 SHA256，发现丢失或被改动的文件。仅管理员可执行，返回 problems 清单。");
define("GET /api/orders/legacy-files/audit", emptySchema, "列出尚未收编到文件中心的旧订单文件记录及其可用性（资产缺失/外链/本地）。仅管理员可查。");
define("POST /api/orders/legacy-files/adopt", objectSchema(["items"], {
  items: array(objectSchema(["orderFileId", "fileId"], {
    orderFileId: string({ minLength: 1, maxLength: 64 }),
    fileId: string({ minLength: 1, maxLength: 64 })
  }), { minItems: 1, maxItems: 50 })
}), "把旧订单文件记录收编到文件中心的具体文件上；收编后订单不再重复显示两行。仅管理员可执行。");
define("GET /api/share/{token}", emptySchema, "公开分享页（HTML，无需登录）。仅凭 token 访问，受密码/有效期/次数限制。");
define("POST /api/share/{token}/unlock", objectSchema([], { password: string({ maxLength: 64 }) }), "校验分享密码并下发短期通行 cookie；密码错误返回 401。");
define("GET /api/share/{token}/content", emptySchema, "读取公开分享的文件内容。预览模式返回带水印的 PDF 或图片，下载模式才给原件；每次读取消耗一次查看次数。");
define("POST /api/orders/{id}/recalc", emptySchema, "按发货单全量重算订单已发数量与履约状态；用于修正历史偏差，不修改任何发货事实。");
define("POST /api/orders/backfill", objectSchema([], { dryRun: boolean() }), "为已成交但还没有订单的商机补建订单；默认 dryRun 只预览，真正写入前必须让用户确认清单。");
define("POST /api/lead-finder/launch", objectSchema(["mode", "campaign", "strategy"], {
  mode: oneOf("standard", "super"),
  campaign: objectSchema(["name", "snapshot"], {
    name: string({ minLength: 1, maxLength: 160 }),
    ownerId: string({ minLength: 1, maxLength: 64 }),
    snapshot: objectSchema(["products", "markets", "sourceProviderIds"], {
      goal: string({ maxLength: 1000 }),
      products: array(string({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 100 }),
      markets: array(string({ minLength: 1, maxLength: 200 }), { minItems: 1, maxItems: 100 }),
      customerTypes: array(string({ minLength: 1, maxLength: 200 }), { maxItems: 100 }),
      applicationScenarios: array(string({ minLength: 1, maxLength: 200 }), { maxItems: 100 }),
      icpRules: array(string({ minLength: 1, maxLength: 200 }), { maxItems: 100 }),
      exclusionRules: array(string({ minLength: 1, maxLength: 200 }), { maxItems: 100 }),
      sourceProviderIds: array(string({ pattern: "^[A-Za-z0-9._-]+$" }), { minItems: 1, maxItems: 100 })
    })
  }),
  strategy: objectSchema(["providerPlan"], {
    name: string({ minLength: 1, maxLength: 160 }),
    query: objectSchema([], {
      keywordMode: oneOf("campaign_products", "specific"),
      positiveKeywords: array(string(), { maxItems: 100 }),
      synonyms: array(string(), { maxItems: 100 }),
      industryTerms: array(string(), { maxItems: 100 }),
      purchaseScenarioTerms: array(string(), { maxItems: 100 }),
      countryMode: oneOf("campaign_markets", "specific", "global"),
      countries: array(string(), { maxItems: 100 }),
      languages: array(string(), { maxItems: 100 }),
      customerTypeMode: oneOf("campaign_customer_types", "specific", "all"),
      customerTypes: array(string(), { maxItems: 100 }),
      exclusionKeywords: array(string(), { maxItems: 100 }),
      exclusionDomains: array(string(), { maxItems: 100 }),
      timeWindow: objectSchema([], {
        mode: oneOf("all", "custom"),
        from: string(),
        to: string()
      })
    }),
    providerPlan: array(objectSchema(["providerId", "priority", "pageLimit", "resultLimit"], {
      providerId: string({ pattern: "^[A-Za-z0-9._-]+$" }),
      priority: integer({ minimum: 1, maximum: 1000 }),
      pageLimit: integer({ minimum: 1, maximum: 100 }),
      resultLimit: integer({ minimum: 1, maximum: 1000 }),
      budgetLimit: number({ minimum: 0 }),
      currency: string({ pattern: "^$|^[A-Z]{3}$" })
    }), { minItems: 1, maxItems: 100 }),
    reason: string({ maxLength: 500 })
  }),
  schedule: objectSchema(["frequency"], {
    frequency: oneOf("daily", "weekly", "monthly"),
    timezone: string({ minLength: 1, maxLength: 100 }),
    recurringCostApproved: boolean()
  }),
  superSearch: objectSchema(["targetCandidateCount", "maxDurationMinutes", "depth"], {
    targetCandidateCount: integer({ minimum: 20, maximum: 10000 }),
    maxDurationMinutes: integer({ minimum: 30, maximum: 4320 }),
    depth: oneOf("balanced", "deep", "extreme"),
    costLimit: number({ minimum: 0, maximum: 1000000 }),
    currency: string({ pattern: "^$|^[A-Z]{3}$" }),
    aiMode: oneOf("auto", "off"),
    webSearchMode: oneOf("off", "api"),
    mapSearchMode: oneOf("off", "google_places"),
    aiDiscoveryMode: oneOf("off", "model")
  })
}), "一次性冻结活动、策略、来源、预算和运行方式并启动搜客；属于外部搜索动作，必须确认完整载荷和费用上限，响应 run.id 是入队证据。");
define("POST /api/lead-finder/free-search", objectSchema([], { productKeywords: string(), countries: string(), industry: string(), customerType: string(), goal: string(), limit: number({ minimum: 1, maximum: 30 }) }), "使用公开免费来源搜索候选客户，属于外部数据访问，需要确认搜索条件。");
define("POST /api/lead-finder/search", objectSchema([], leadFinderFields), "使用已启用来源执行自动搜客，属于外部数据访问，需要确认来源和条件。");
define("POST /api/lead-finder/lfind-tasks", objectSchema([], { goal: string({ maxLength: 4000 }), productKeywords: string({ maxLength: 2000 }), countries: string({ maxLength: 2000 }), industry: string({ maxLength: 2000 }), customerType: string({ maxLength: 2000 }), excludeKeywords: string({ maxLength: 2000 }), sources: array(string({ pattern: "^[a-z0-9_]+$", minLength: 1, maxLength: 64 }), { maxItems: 64 }), useAi: boolean(), limit: number({ minimum: 1, maximum: 30 }) }), "通过本地 Lfind Runner 执行深入搜客查询；任务以只读模式进入本地队列，属于外部数据访问，需要确认搜索条件。");
define("POST /api/prospect-super-search/preview", objectSchema(["products", "markets", "customerTypes", "providerIds"], { products: array(string({ minLength: 1 }), { minItems: 1, maxItems: 30 }), markets: array(string({ minLength: 1 }), { minItems: 1, maxItems: 30 }), customerTypes: array(string({ minLength: 1 }), { minItems: 1, maxItems: 20 }), industries: array(string({ minLength: 1 }), { maxItems: 30 }), providerIds: array(string({ pattern: "^[a-z0-9_]+$" }), { minItems: 1, maxItems: 30 }), depth: oneOf("balanced", "deep", "extreme"), targetCandidateCount: integer({ minimum: 20, maximum: 10000 }), maxDurationMinutes: integer({ minimum: 30, maximum: 4320 }), costLimit: number({ minimum: 0 }), currency: string({ pattern: "^$|^[A-Z]{3}$" }) }), "预估超级搜索矩阵、轮次、时长与预算，不访问外部数据源。");
define("POST /api/prospect-super-search", objectSchema(["strategyId"], { strategyId: string({ minLength: 1, maxLength: 80 }), targetCandidateCount: integer({ minimum: 20, maximum: 10000 }), maxDurationMinutes: integer({ minimum: 30, maximum: 4320 }), depth: oneOf("balanced", "deep", "extreme"), costLimit: number({ minimum: 0 }), currency: string({ pattern: "^$|^[A-Z]{3}$" }), aiMode: oneOf("auto", "off") }), "创建多轮超级搜索任务；只调用策略 allowlist 中的公开或已授权 API，预算大于零时必须冻结预算确认。");
defineMany(["POST /api/prospect-super-search/{id}/pause", "POST /api/prospect-super-search/{id}/resume", "POST /api/prospect-super-search/{id}/cancel"], reasonSchema, "暂停、恢复或取消当前账号有权限的超级搜索任务，不改变已形成的候选和来源证据。");
defineMany([
  "POST /api/prospect-runs/{id}/import-pending",
  "POST /api/prospect-super-search/{id}/import-pending"
], hitIdsSchema, "只处理用户明确选择的待清洗原始命中；hitIds 必须属于当前账号可见的已结束任务，继续执行字段校验、身份归一和覆盖分流，不自动生成正式线索。");
define("POST /api/tools/website-scrape/preview", objectSchema(["urls"], { urls: array(string({ minLength: 3 }), { minItems: 1, maxItems: 12 }), useAi: boolean() }), "登记官网链接并生成候选预览；公开资料将在后续核验流程中补全。");
define("POST /api/tools/website-scrape/sync-opportunities", objectSchema(["requestId", "opportunities"], { requestId: string({ minLength: 8, maxLength: 120 }), opportunities: array(objectSchema(["id", "company", "website"], { id: string({ minLength: 1 }), company: string({ minLength: 1 }), business: string(), country: string(), website: string({ minLength: 3 }), contact: string(), contactInfo: string(), description: string(), source: string({ maxLength: 40 }), sourceLabel: string({ maxLength: 80 }) }), { minItems: 1, maxItems: 100 }) }), "把已完成核验并标记为可联系的候选同步为线索；requestId 冻结整批幂等语义，每个候选 ID 必须属于当前账号，预览候选不能绕过核验门禁。");
defineMany(["POST /api/prospect-strategy-suggestions/{id}/accept", "POST /api/prospect-strategy-suggestions/{id}/reject"], objectSchema([], { note: string({ maxLength: 500 }) }), "接受或拒绝本人获客策略建议。");
define("POST /api/prospect-strategies/{id}/schedules", objectSchema(["frequency"], { frequency: oneOf("daily", "weekly", "monthly"), timezone: string({ minLength: 1, maxLength: 100 }), recurringCostApproved: boolean() }), "为已批准策略建立定时获客计划；重复外部成本必须明确授权。");
define("PATCH /api/reports/executive/note", objectSchema([], { note: string({ maxLength: 1000 }) }), "维护本人经营报告备注。");
// 知识库训练：整条 `/api/kb` 前缀在 agent-api-policy 里被拒收（治理控制面），
// 契约仍然登记 —— 一旦哪天 deny 被误删，这里能立刻接住，而不是让 Agent 裸奔发布语料。
define("POST /api/kb/training/runs", objectSchema([], {
  sources: objectSchema([], {
    files: objectSchema([], {
      assetIds: array(string({ minLength: 1, maxLength: 64 }), { maxItems: 50 })
    }),
    text: objectSchema([], {
      items: array(objectSchema([], {
        title: string({ maxLength: 200 }),
        body: string({ maxLength: 200000 }),
        assetId: string({ maxLength: 64 })
      }), { maxItems: 50 })
    }),
    conversations: objectSchema([], {
      since: string({ maxLength: 40 }),
      limit: integer({ minimum: 1, maximum: 200 })
    })
  }),
  limit: integer({ minimum: 1, maximum: 200 }),
  kbId: string({ maxLength: 64 }),
  kbName: string({ maxLength: 200 })
}), "发起一次知识库训练：把资料正文交给本机 CLI 提炼成候选知识条目。提炼会写入自动回复语料，必须由人工确认后才会发布，响应 run.id 是入队证据。");
define("POST /api/kb/training/candidates/review", objectSchema(["ids", "action"], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 20 }),
  action: oneOf("confirm", "drop"),
  edits: array(objectSchema(["id"], {
    id: string({ minLength: 1, maxLength: 64 }),
    question: string({ maxLength: 2000 }),
    answer: string({ maxLength: 4000 }),
    tags: array(string({ minLength: 1, maxLength: 60 }), { maxItems: 20 })
  }), { maxItems: 20 })
}), "批量确认或丢弃训练候选；确认只代表「同意入池」，不等于发布。");
define("POST /api/kb/training/candidates/publish", objectSchema(["ids"], {
  ids: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 20 })
}), "把候选发布到 WhatsApp 插件的自动回复语料库，发布即刻影响对客回复，必须人工确认并逐条可撤回；无出处的候选会被服务端拒绝。跨账号共用不在这里：把知识库切公开、由对方启用即可（见 PUT /api/kb/training/knowledge-bases/defaults）。");
define("POST /api/kb/training/candidates/{id}/revoke", emptySchema, "撤回已发布的候选：插件侧置为已归档（保留留痕），CRM 状态退回已确认。");
define("POST /api/kb/training/probe", objectSchema(["body"], {
  body: string({ minLength: 1, maxLength: 10000 }),
  accountId: string({ maxLength: 64 })
}), "用一句客户问法试跑检索，看会用到库里哪几条（与真实链路同源）。只读，不写入任何语料。");
// 二进制上传，入参走 header（x-file-name）与原始 body，契约只声明「不需要 JSON 字段」。
define("POST /api/kb/training/extract", emptySchema, "上传 PDF / DOCX / 文本资料并抽取正文，供训练前暂存与预览；只读文件内容，不写入任何语料。");
define("POST /api/kb/training/runs/{id}/cancel", emptySchema, "请求取消正在运行的训练批次：当前在飞的模型调用结束后停止，已入池的候选保留、不回滚。");
define("PUT /api/kb/training/knowledge-bases/defaults", objectSchema(["kbIds"], {
  kbIds: array(string({ minLength: 1, maxLength: 64 }), { maxItems: 200 })
}), "设置本人账号的「默认知识库」多选清单，并同步到 WhatsApp 插件；清单决定出稿时读哪些语料，改动即刻影响对客回复。只能启用自己创建的或别人公开的知识库。");
define("PATCH /api/kb/training/knowledge-bases/{id}", objectSchema([], {
  name: string({ minLength: 1, maxLength: 200 }),
  visibility: oneOf("owner", "team")
}), "修改自己的知识库：改名，或切换「私用（owner）/ 公开给团队（team）」。只有创建者可以修改；公开后同团队账号可勾选启用。");
define("DELETE /api/kb/training/knowledge-bases/{id}", emptySchema, "删除自己创建的知识库：先把它在 WhatsApp 插件里的已发布语料归档下线，再删库；训练批次、候选与原文保留并解除归库，可重新发布到别的库。只有创建者能删，不可撤销，需要明确确认。");

// ---------------------------------------------------------------------------
// 抖音工作台（社媒 · 抖音）
// 风险分级：读接口 read；预览/出稿/建任务 write；三个真实外发动作 external，
// 由 agent-api-policy 的 externalPatterns 同时登记（batch-approve 必须单独一条）。
// ---------------------------------------------------------------------------
define("GET /api/douyin/overview", emptySchema, "读取抖音概览：账号、授权剩余、KPI、30 日互动趋势、询盘归因与按钮级权限。只读缓存，不触发平台调用。");
define("GET /api/douyin/monitor", emptySchema, "读取抖音监控快照：授权状态与剩余秒数、待回评论数、待确认草稿数、CLI 失败率。前端每 60 秒轮询此接口。");
define("GET /api/douyin/health", emptySchema, "读取抖音 CLI 健康度：二进制路径、版本、7 日失败率。未安装时返回 503 与安装引导，不是 500。");
define("GET /api/douyin/videos", emptySchema, "读取作品缓存列表（含互动数、归因线索数，播放量仅来自手工导入）。?refresh=1 会先同步一次再返回；refresh 失败仍返回缓存并附带 refreshError。");
define("GET /api/douyin/videos/{itemId}", emptySchema, "读取单条作品详情 + TOP5 评论 + 归因。");
define("GET /api/douyin/comments", emptySchema, "读取评论缓存，可按作品或意图标签筛选；分页用 cursor，不用 offset。");
define("GET /api/douyin/reply/rules", emptySchema, "读取回复规则列表。规则只决定出稿，不代表自动发送。");
define("GET /api/douyin/reply/drafts", emptySchema, "读取回复草稿队列（默认 pending/approved/failed）。");
define("GET /api/douyin/jobs/{id}", emptySchema, "读取长任务进度（publish / batch_reply / radar_scan 共用一套进度）。");
define("GET /api/douyin/radar/search", emptySchema, "透传抖音 V3 视频搜索（关键词 + 排序）。只读平台公开数据，不写入任何内容。");

define("POST /api/douyin/auth/begin", emptySchema, "生成抖音扫码授权二维码。只影响本机登录态，不改动账号数据。");
define("POST /api/douyin/auth/complete", objectSchema(["sessionId"], { sessionId: string({ minLength: 1, maxLength: 64 }) }), "轮询并完成扫码授权；响应 authStatus=valid 是完成证据。");
define("POST /api/douyin/auth/logout", emptySchema, "清除本机抖音登录态；不可恢复，必须由用户明确要求。");
define("PATCH /api/douyin/account", objectSchema([], {
  landingDomain: string({ maxLength: 255 }),
  refreshProfile: boolean()
}), "配置归因落地页域名（只收域名，不收带路径的 URL），可选顺带刷新账号资料。");
define("POST /api/douyin/videos/sync", emptySchema, "从抖音拉取作品列表入缓存；只读平台、只写本地缓存。");
define("POST /api/douyin/comments/sync", objectSchema(["videoItemId"], { videoItemId: string({ minLength: 1, maxLength: 120 }) }), "拉取指定作品的评论入缓存。");
define("POST /api/douyin/reply/rules", objectSchema(["name", "matchValue", "template"], {
  name: string({ minLength: 1, maxLength: 120 }),
  matchType: oneOf("keyword", "regex", "ai_intent"),
  matchValue: string({ minLength: 1, maxLength: 2000 }),
  template: string({ minLength: 1, maxLength: 2000 }),
  dailyLimit: integer({ minimum: 1, maximum: 200 })
}), "新建回复规则。默认 mode=draft，只出草稿不发送。");
define("PATCH /api/douyin/reply/rules/{id}", objectSchema([], {
  name: string({ minLength: 1, maxLength: 120 }),
  enabled: boolean(),
  matchValue: string({ maxLength: 2000 }),
  template: string({ maxLength: 2000 }),
  dailyLimit: integer({ minimum: 1, maximum: 200 })
}), "修改回复规则。");
define("DELETE /api/douyin/reply/rules/{id}", emptySchema, "删除回复规则，不影响已发出的回复。");
define("POST /api/douyin/reply/drafts/generate", objectSchema([], { ruleId: string({ maxLength: 64 }) }), "按规则对未回复评论生成草稿；**不发送任何内容**。");
define("POST /api/douyin/reply/drafts/{id}/approve", emptySchema, "确认并发送一条回复草稿。这是真外发动作：先 dry-run 再 --yes，失败不消耗当日日限。");
define("POST /api/douyin/reply/drafts/{id}/reject", objectSchema(["reason"], { reason: string({ minLength: 2, maxLength: 200 }) }), "拒绝草稿并记录原因。");
define("POST /api/douyin/reply/drafts/batch-approve", objectSchema(["ids"], { ids: array(string({ maxLength: 64 }), { minItems: 1, maxItems: 50 }) }), "批量确认草稿，返回 taskId；逐条在服务端串行执行，单条失败不中断其余条目。");
define("POST /api/douyin/publish/preflight", objectSchema(["localPath"], { localPath: string({ minLength: 1, maxLength: 1024 }) }), "发布前本地预检（存在性/扩展名/允许目录/重名），不调用 CLI。");
define("POST /api/douyin/publish/tasks", objectSchema(["localPath", "title"], {
  localPath: string({ minLength: 1, maxLength: 1024 }),
  title: string({ minLength: 1, maxLength: 255 }),
  coverPath: string({ maxLength: 1024 }),
  coverImageId: string({ maxLength: 120 }),
  topics: array(string({ maxLength: 40 }), { maxItems: 10 })
}), "创建发布任务，立即返回 taskId；不立即上传。");
define("POST /api/douyin/publish/tasks/{id}/approve", emptySchema, "确认执行发布：upload → upload-image（可选）→ publish。这是真外发动作。");
define("POST /api/douyin/radar/scan", objectSchema(["videoItemIds"], {
  videoItemIds: array(string({ maxLength: 120 }), { minItems: 1, maxItems: 20 })
}), "扫描指定作品的公开评论并打分；只读他人评论，不发言。");
define("POST /api/douyin/radar/to-lead", objectSchema(["commentId"], { commentId: string({ minLength: 1, maxLength: 120 }) }), "把评论转为线索；公司名使用昵称占位「抖音@xxx」，不得编造工商名。需要 lead.create 权限。");
define("POST /api/douyin/metrics/import", objectSchema(["periodStart", "periodEnd", "rows"], {
  periodStart: string({ maxLength: 20 }),
  periodEnd: string({ maxLength: 20 }),
  rows: array(
    objectSchema(["itemId"], {
      itemId: string({ maxLength: 120 }),
      playCount: integer({ minimum: 0 }),
      finishRate: number({ minimum: 0, maximum: 1 }),
      avgDuration: number({ minimum: 0 })
    }),
    { minItems: 1, maxItems: 2000 }
  )
}), "导入创作者后台导出的播放层指标；只补播放量，不改变互动数。");

function normalizeTemplate(path: string) {
  return path.replace(/:([A-Za-z0-9_]+)/gu, "{$1}");
}

function isStrongSchema(schema: unknown): schema is JsonSchema {
  if (!schema || typeof schema !== "object") return false;
  const record = schema as JsonSchema;
  return record.type === "object" && record.additionalProperties !== true;
}

function entityForPath(path: string) {
  const segment = path.split("/").filter(Boolean)[1] || "crm";
  return segment.replace(/-/gu, "_");
}

function refreshViewForPath(path: string) {
  const rules: Array<[string, string]> = [
    ["/api/customers", "customers"], ["/api/leads", "leads"], ["/api/deals", "pipeline"], ["/api/todos", "todos"],
    ["/api/plan-", "plan"], ["/api/whatsapp", "whatsapp"], ["/api/reminders", "reminders"], ["/api/memos", "memos"],
    ["/api/development-email", "development-email"], ["/api/trade-documents", "documents"], ["/api/prospect", "lead-finder"],
    ["/api/lead-finder", "lead-finder"], ["/api/agent/sales-", "sales-distillation"], ["/api/reports", "reports"], ["/api/orders", "orders"]
  ];
  return rules.find(([prefix]) => path.startsWith(prefix))?.[1] || "";
}

function completionFor(method: string, path: string): AgentCompletionEvidence {
  if (method === "DELETE") return { type: "deleted_object", responsePaths: ["id", "deleted", "ok", "lead.id", "memo.id", "todo.id", "task.id", "template.id", "message.id", "question.id", "exam.id", "schedule.id", "rule.id", "memory.id", "product.id", "shipment.id"], description: "HTTP 成功且响应确认删除对象或状态" };
  const createPaths: Record<string, string[]> = {
    "/api/customers": ["customer.id"], "/api/leads": ["lead.id"], "/api/deals": ["deal.id"], "/api/todos": ["todo.id"],
    "/api/plan-tasks": ["task.id"], "/api/plan-templates": ["template.id"], "/api/memos": ["memo.id"], "/api/problems": ["problem.id"], "/api/competitors": ["competitor.id"],
    "/api/case-studies": ["caseStudy.id"], "/api/knowledge/assets": ["asset.id"], "/api/daily-reports": ["report.id"],
    "/api/daily-reports/{id}/comments": ["comment.id"], "/api/internal-messages": ["message.id"], "/api/internal-messages/system": ["message.id"],
    "/api/commission/products": ["product.id"], "/api/commission/products/{id}/rules": ["rule.id"], "/api/commission/sales-records": ["record.id"],
    "/api/exam-questions": ["question.id"], "/api/exams": ["exam.id"], "/api/reminders": ["reminder.id"], "/api/trade-documents": ["document.id"],
    "/api/agent/sales-training": ["run.id"], "/api/agent/sales-distillation": ["distillation.id"],
    "/api/agent/memories": ["memory.id"], "/api/agent/knowledge/documents": ["document.id"], "/api/agent/triggers": ["rule.id"],
    "/api/lead-finder/launch": ["run.id"],
    "/api/prospect-strategies/{id}/schedules": ["schedule.id"],
    "/api/tools/products": ["product.id"], "/api/tools/shipments": ["shipment.id"], "/api/orders": ["order.id"]
  };
  // 只有「新建」（POST）才要求返回新对象 ID；GET 列表/详情和 PUT/PATCH 修改不适用，否则查询会被误判为失败
  const responsePaths = method === "POST" ? createPaths[path] : undefined;
  return responsePaths
    ? { type: "created_object_id", responsePaths, description: "响应必须包含服务端生成的对象 ID" }
    : { type: "response", description: "HTTP 成功且返回当前操作的业务结果" };
}

function authorizationFor(method: string, path: string, risk: AgentOperationRisk): AgentAuthorizationPolicy {
  if (risk === "read") return "read_only";
  if (risk === "external") return "frozen_payload_confirmation";
  if (path.includes("/qualification/")
    || path.includes("/identity-bootstrap/")) return "explicit_confirmation";
  // `/merge$` 是 2026-10-14 补的：词条合并会**批量改写存量资料**的类目/标签，
  // 破坏性与 bulk / batch 同级。漏了它意味着「合并两个类目」可以被一句自然语言直接触发。
  // `/api/orders/backfill` 同理：一次为所有历史成交补建订单，属于批量写入，必须先给清单再确认。
  if (path === "/api/orders/backfill") return "explicit_confirmation";
  // 存储设置影响全公司文件的可访问性（换根目录会让存量文件全部 410），不能一句话就改
  if (path === "/api/storage/settings") return "explicit_confirmation";
  // 合规保留会让文件删不掉、转归属会成批改 owner、收编会改写订单的文件来源：
  // 这三件事都需要人看着点，不能由一句自然语言直接落地
  if (path === "/api/files/{id}/hold"
    || path === "/api/files/transfer-owner"
    || path === "/api/orders/legacy-files/adopt") return "explicit_confirmation";
  // 公海回收会成批把客户收回公海、改规则会改变全团队的回收时点、延长会推迟回收：
  // 和单个客户的 /release 同级，不能一句话就落地
  if (path === "/api/customer-pool/recovery/run"
    || path === "/api/customer-pool/recovery/settings"
    || path === "/api/customer-pool/customers/{id}/extend") return "explicit_confirmation";
  if (method === "DELETE" || /(bulk|batch|\/merge$|\/permanent$|\/release$|\/share$|\/lost$)/u.test(path)) return "explicit_confirmation";
  return "direct_user_intent";
}

export function agentApiOperationContract(methodInput: string, rawPath: string, openApiSchema?: unknown, riskInput?: AgentOperationRisk): AgentOperationContract {
  const method = methodInput.toUpperCase() as AgentOperationContract["method"];
  const path = normalizeTemplate(rawPath);
  const risk = riskInput || (method === "GET" ? "read" : "write");
  const registered = registry[`${method} ${path}`];
  const openApiStrong = isStrongSchema(openApiSchema);
  const requestSchema = method === "GET"
    ? null
    : registered?.schema || (openApiStrong ? openApiSchema : null);
  const operation = `${method === "GET" ? "查询" : method === "DELETE" ? "删除" : method === "POST" ? "执行/创建" : "更新"}${entityForPath(path)}`;
  return {
    version: "1.0",
    method,
    path,
    operation,
    entity: entityForPath(path),
    intentExamples: [],
    requestSchema,
    risk,
    authorizationPolicy: authorizationFor(method, path, risk),
    completionEvidence: completionFor(method, path),
    refreshView: method === "GET" ? "" : refreshViewForPath(path),
    guidance: registered?.guidance || (method === "GET" ? "只读取当前账号有权访问的数据。" : openApiStrong ? "严格按当前接口 Schema 提交；业务权限由服务端再次校验。" : "接口尚未建立可执行参数契约。"),
    schemaSource: registered ? "registry" : openApiStrong ? "openapi" : "none",
    executable: method === "GET" || Boolean(requestSchema)
  };
}

export function agentApiBusinessContract(method: string, path: string): AgentApiBusinessContract | null {
  return registry[`${method.toUpperCase()} ${normalizeTemplate(path)}`] || null;
}

export function assertAgentOperationInput(contract: AgentOperationContract, body: unknown) {
  if (!contract.executable) throw new Error("该接口尚未建立严格 Agent 操作契约，已阻止盲目执行");
  if (contract.method === "GET") return;
  validateJsonSchema(contract.requestSchema!, body === undefined ? {} : body, "body");
}

function validateJsonSchema(schema: JsonSchema, value: unknown, path: string) {
  if (!Object.keys(schema).length) return;
  const type = schema.type;
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} 必须是对象`);
    const record = value as Record<string, unknown>;
    const properties = (schema.properties || {}) as Record<string, JsonSchema>;
    for (const required of (schema.required || []) as string[]) {
      if (record[required] === undefined || record[required] === null || record[required] === "") throw new Error(`${path}.${required} 为必填字段`);
    }
    if (schema.additionalProperties === false) {
      const unknown = Object.keys(record).find((key) => !Object.prototype.hasOwnProperty.call(properties, key));
      if (unknown) throw new Error(`${path}.${unknown} 不在接口契约中`);
    }
    for (const [key, item] of Object.entries(record)) if (properties[key]) validateJsonSchema(properties[key], item, `${path}.${key}`);
    return;
  }
  if (type === "array") {
    if (!Array.isArray(value)) throw new Error(`${path} 必须是数组`);
    if (typeof schema.minItems === "number" && value.length < schema.minItems) throw new Error(`${path} 至少需要 ${schema.minItems} 项`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) throw new Error(`${path} 最多允许 ${schema.maxItems} 项`);
    value.forEach((item, index) => validateJsonSchema(schema.items as JsonSchema, item, `${path}[${index}]`));
    return;
  }
  if (type === "string" && typeof value !== "string") throw new Error(`${path} 必须是字符串`);
  if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) throw new Error(`${path} 必须是数字`);
  if (type === "integer" && (!Number.isInteger(value))) throw new Error(`${path} 必须是整数`);
  if (type === "boolean" && typeof value !== "boolean") throw new Error(`${path} 必须是布尔值`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw new Error(`${path} 不在允许值范围内`);
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) throw new Error(`${path} 长度不足`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) throw new Error(`${path} 长度超限`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) throw new Error(`${path} 格式不符合接口契约`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) throw new Error(`${path} 小于允许值`);
    if (typeof schema.maximum === "number" && value > schema.maximum) throw new Error(`${path} 大于允许值`);
  }
}

export function assertAgentCompletionEvidence(contract: AgentOperationContract, payload: unknown) {
  if (contract.completionEvidence.type === "response") return;
  const paths = contract.completionEvidence.responsePaths || [];
  if (paths.some((path) => pathValue(payload, path) !== undefined && pathValue(payload, path) !== "" && pathValue(payload, path) !== false)) return;
  throw new Error(`接口返回成功，但缺少完成证据：${contract.completionEvidence.description}`);
}

function pathValue(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => current && typeof current === "object" ? (current as Record<string, unknown>)[key] : undefined, value);
}
