import type { CustomerPhoneNumber } from "../types/customer.js";
import type { PoolRecordBase } from "./repository.js";
import type { DdpQuoteInput, DdpQuoteResult } from "./markup.js";
import { normalizeEmailAddresses, normalizePhoneNumbers } from "./profile.js";

// ---------------------------------------------------------------------------
// 客户池（米欧试点）的实体：拜访记录、联系人、话术模板、DDP 报价单。
// 纯定义 + 纯函数（归一 / 渲染），不碰存储。
// ---------------------------------------------------------------------------

function text(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

export class PoolInputError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "PoolInputError";
  }
}

// ---------------------------------------------------------------------------
// 拜访记录
// ---------------------------------------------------------------------------

export const VISIT_METHODS = ["上门拜访", "来访", "电话", "微信", "视频会议", "展会", "其他"] as const;

export interface VisitRecord extends PoolRecordBase {
  customerId: string;
  customerName: string;
  contactName: string;
  /** 拜访时间：`YYYY-MM-DD HH:mm` 或 ISO */
  visitAt: string;
  method: string;
  location: string;
  purpose: string;
  content: string;
  result: string;
  nextStep: string;
  nextVisitAt: string;
  ownerId: string;
  createdBy: string;
  /** 同步写进客户跟进时间线的那条 customerActivity */
  activityId: string;
  externalRef: string;
}

export interface VisitRecordInput {
  customerId?: string;
  contactName?: string;
  visitAt?: string;
  method?: string;
  location?: string;
  purpose?: string;
  content?: string;
  result?: string;
  nextStep?: string;
  nextVisitAt?: string;
  externalRef?: string;
}

export function normalizeVisitInput(input: VisitRecordInput, existing?: VisitRecord) {
  const pick = (key: keyof VisitRecordInput, max: number) =>
    input[key] !== undefined ? text(input[key], max) : String(existing?.[key as keyof VisitRecord] ?? "");
  const out = {
    customerId: pick("customerId", 64),
    contactName: pick("contactName", 120),
    visitAt: pick("visitAt", 40),
    method: pick("method", 20) || "上门拜访",
    location: pick("location", 200),
    purpose: pick("purpose", 200),
    content: pick("content", 4000),
    result: pick("result", 1000),
    nextStep: pick("nextStep", 1000),
    nextVisitAt: pick("nextVisitAt", 40),
    externalRef: pick("externalRef", 200)
  };
  if (!out.customerId) throw new PoolInputError("请选择拜访的客户");
  if (!out.visitAt) throw new PoolInputError("请填写拜访时间");
  if (!out.content && !out.purpose) throw new PoolInputError("请填写拜访目的或拜访内容");
  return out;
}

/** 写进客户跟进时间线的一句话（跟进次数报表也按这条算） */
export function visitActivitySummary(visit: Pick<VisitRecord, "method" | "visitAt" | "contactName" | "purpose" | "content" | "result">) {
  const head = `【拜访记录】${visit.method} ${visit.visitAt}${visit.contactName ? ` · ${visit.contactName}` : ""}`;
  const body = [visit.purpose && `目的：${visit.purpose}`, visit.content && `内容：${visit.content}`, visit.result && `结果：${visit.result}`]
    .filter(Boolean)
    .join("；");
  return `${head}${body ? `\n${body}` : ""}`.slice(0, 2000);
}

export function visitActivityType(method: string): "meeting" | "call" | "wechat" | "note" {
  if (method === "电话") return "call";
  if (method === "微信") return "wechat";
  if (method === "其他") return "note";
  return "meeting";
}

// ---------------------------------------------------------------------------
// 联系人
// ---------------------------------------------------------------------------

export interface PoolContact extends PoolRecordBase {
  customerId: string;
  customerName: string;
  name: string;
  title: string;
  phoneNumbers: CustomerPhoneNumber[];
  emailAddresses: string[];
  wechat: string;
  qq: string;
  isPrimary: boolean;
  remark: string;
  ownerId: string;
  createdBy: string;
  externalRef: string;
}

export interface PoolContactInput {
  customerId?: string;
  name?: string;
  title?: string;
  phoneNumbers?: unknown;
  emailAddresses?: unknown;
  wechat?: string;
  qq?: string;
  isPrimary?: boolean;
  remark?: string;
  externalRef?: string;
}

export function normalizeContactInput(input: PoolContactInput, existing?: PoolContact) {
  const out = {
    customerId: input.customerId !== undefined ? text(input.customerId, 64) : existing?.customerId || "",
    name: input.name !== undefined ? text(input.name, 120) : existing?.name || "",
    title: input.title !== undefined ? text(input.title, 120) : existing?.title || "",
    phoneNumbers: input.phoneNumbers !== undefined ? normalizePhoneNumbers(input.phoneNumbers) : existing?.phoneNumbers || [],
    emailAddresses: input.emailAddresses !== undefined ? normalizeEmailAddresses(input.emailAddresses) : existing?.emailAddresses || [],
    wechat: input.wechat !== undefined ? text(input.wechat, 100) : existing?.wechat || "",
    qq: input.qq !== undefined ? text(input.qq, 40) : existing?.qq || "",
    isPrimary: input.isPrimary !== undefined ? Boolean(input.isPrimary) : Boolean(existing?.isPrimary),
    remark: input.remark !== undefined ? text(input.remark, 1000) : existing?.remark || "",
    externalRef: input.externalRef !== undefined ? text(input.externalRef, 200) : existing?.externalRef || ""
  };
  if (!out.name) throw new PoolInputError("请填写联系人姓名");
  return out;
}

// ---------------------------------------------------------------------------
// 话术模板
//
// 丁总的口径（07:20–07:50）：「无论我怎么输入，最后输出的口径只有这一个」，
// 每个销售都按同一种专业格式报价。所以报价单发给客户的那段话由模板渲染，
// 占位符只开放**对客户可见**的数字（报价、杂费），成本 / 加价 / 毛利不提供占位符 ——
// 「思考的过程不在客户面前，只发给客户结果」。
// ---------------------------------------------------------------------------

export const SCRIPT_CATEGORIES = ["报价", "开发", "跟进", "催单", "其他"] as const;

export interface ScriptTemplate extends PoolRecordBase {
  title: string;
  category: string;
  content: string;
  /** 报价页默认用这条 */
  isDefaultQuoteTemplate: boolean;
  createdBy: string;
  externalRef: string;
}

export const QUOTE_PLACEHOLDERS = [
  "客户", "品名", "HS", "申报价值", "柜型", "港口", "目的地址", "船司",
  "总价", "清关", "送仓", "海运", "杂费", "日期"
] as const;

export const DEFAULT_QUOTE_TEMPLATE_CONTENT = [
  "{{客户}}您好，以下是本票 DDP 报价：",
  "品名：{{品名}}　HS：{{HS}}",
  "柜型：{{柜型}}　港口：{{港口}}",
  "派送地址：{{目的地址}}",
  "海运 + 双清包税 + 送仓全包价：{{总价}} USD/{{柜型}}",
  "其中 海运 {{海运}} / 清关含税 {{清关}} / 送仓 {{送仓}}",
  "杂费实报实销：{{杂费}}",
  "本报价为当前参考价；如遇两国关税政策或海关要求变化，价格将重新核算并及时告知。（{{日期}}）"
].join("\n");

export function normalizeScriptInput(input: Partial<Pick<ScriptTemplate, "title" | "category" | "content" | "isDefaultQuoteTemplate" | "externalRef">>, existing?: ScriptTemplate) {
  const out = {
    title: input.title !== undefined ? text(input.title, 120) : existing?.title || "",
    category: input.category !== undefined ? text(input.category, 20) || "其他" : existing?.category || "其他",
    content: input.content !== undefined ? String(input.content ?? "").slice(0, 8000).trim() : existing?.content || "",
    isDefaultQuoteTemplate: input.isDefaultQuoteTemplate !== undefined ? Boolean(input.isDefaultQuoteTemplate) : Boolean(existing?.isDefaultQuoteTemplate),
    externalRef: input.externalRef !== undefined ? text(input.externalRef, 200) : existing?.externalRef || ""
  };
  if (!out.title) throw new PoolInputError("请填写模板标题");
  if (!out.content) throw new PoolInputError("请填写模板内容");
  return out;
}

function fmt(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** 只用对客户可见的数字渲染；未知占位符原样保留，方便发现拼错 */
export function renderQuoteMessage(template: string, input: DdpQuoteInput, result: DdpQuoteResult, date = new Date()) {
  const line = (feeType: string) => result.lines.find((item) => item.feeType === feeType);
  const values: Record<string, string> = {
    客户: input.customerName || "",
    品名: input.product || "",
    HS: input.hsCode || "—",
    申报价值: input.declaredValue ? `${fmt(input.declaredValue)} ${input.declaredCurrency || ""}`.trim() : "—",
    柜型: result.containerType,
    港口: input.port || "—",
    目的地址: input.destinationAddress || "—",
    船司: input.carrier || "—",
    总价: fmt(result.totalSell),
    清关: fmt(line("clearance")?.sell || 0),
    送仓: fmt(line("delivery")?.sell || 0),
    海运: fmt(line("ocean")?.sell || 0),
    杂费: result.accessorialNotes.join("，") || "无",
    日期: quoteBusinessDay(date)
  };
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/gu, (whole, key: string) => Object.hasOwn(values, key) ? values[key] : whole);
}

// ---------------------------------------------------------------------------
// DDP 报价单（存档 + 审批）
//
// 丁总（02:40–03:08）：「报价完全自动化不现实……我肯定要审核过以后才敢放」。
// 所以报价单有状态：草稿 → 待审批 → 已批准（可复制给客户）/ 已退回。
// 业务员提交，主管 / 管理员批准。发给客户的话术只在已批准时由服务端返回（试算、草稿、待审批都不给），
// 前端的「复制话术」按钮也只出现在已批准的报价单上。
// ---------------------------------------------------------------------------

export type DdpQuoteStatus = "draft" | "pending" | "approved" | "rejected";

export interface DdpQuoteRecord extends PoolRecordBase {
  number: string;
  customerId: string;
  customerName: string;
  ownerId: string;
  createdBy: string;
  input: DdpQuoteInput;
  result: DdpQuoteResult;
  templateId: string;
  message: string;
  status: DdpQuoteStatus;
  submittedAt: string;
  reviewedBy: string;
  reviewedAt: string;
  reviewNote: string;
}

/**
 * 报价日期 / 报价单号按业务所在时区取「今天」（默认 Asia/Shanghai，可用 QUOTE_TIMEZONE 改）。
 * 直接用 toISOString() 是 UTC：北京时间早上 8 点前出的报价会写成前一天。
 */
export function quoteBusinessDay(date: Date, timeZone = process.env.QUOTE_TIMEZONE || "Asia/Shanghai") {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function quoteNumber(now: Date, sequence: number) {
  const day = quoteBusinessDay(now).replace(/-/gu, "");
  return `DDP-${day}-${String(Math.max(1, sequence)).padStart(3, "0")}`;
}

export function canReviewQuotes(role: string) {
  return role === "manager" || role === "admin" || role === "super_admin";
}

export function canEditMarkupRules(role: string) {
  return canReviewQuotes(role);
}
