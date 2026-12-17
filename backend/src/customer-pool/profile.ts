import { CUSTOMER_POOL_PROFILE_KEYS, type Customer, type CustomerPhoneNumber, type CustomerPhoneType } from "../types/customer.js";

// ---------------------------------------------------------------------------
// 客户池表单字段（客户类型、员工人数、联系人职位、多电话、多邮箱、座机、QQ、名片、
// 外部来源、延长记录）的归一与序列化。
//
// 为什么放一个 JSON 列而不是十几个新列：这些字段只在客户池页面读写、不参与 SQL 过滤，
// 一个 pool_profile_json 列让 customers 表的全量重写（persistAll）只多一个参数。
// ---------------------------------------------------------------------------

export const CUSTOMER_TYPES = ["直客", "同行", "工厂", "贸易商", "其他"] as const;
export const EMPLOYEE_COUNT_OPTIONS = ["1-10", "11-50", "51-200", "201-500", "501-1000", "1000+"] as const;
export const PHONE_TYPE_LABELS: Record<CustomerPhoneType, string> = { office: "办公室", mobile: "手机", other: "其他" };

function text(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

export function normalizePhoneType(value: unknown): CustomerPhoneType {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "mobile" || raw === "手机" || raw === "cell") return "mobile";
  if (raw === "office" || raw === "办公室" || raw === "work") return "office";
  return "other";
}

export function normalizePhoneNumbers(value: unknown): CustomerPhoneNumber[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: CustomerPhoneNumber[] = [];
  for (const item of value) {
    const record: Record<string, unknown> = item && typeof item === "object" ? item as Record<string, unknown> : { number: item };
    const number = text(record.number ?? record.phoneNumber, 40);
    if (!number) continue;
    const key = number.replace(/[^\d+]/gu, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: normalizePhoneType(record.type), number });
    if (out.length >= 10) break;
  }
  return out;
}

export function normalizeEmailAddresses(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : null;
    const email = text(record ? record.emailAddress ?? record.email : item, 160);
    if (!email) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(email);
    if (out.length >= 10) break;
  }
  return out;
}

export type CustomerPoolProfile = Pick<Customer, typeof CUSTOMER_POOL_PROFILE_KEYS[number]>;

/** 任意输入 → 归一后的客户池字段（只返回给了值的字段，便于 PATCH 合并） */
export function normalizeCustomerPoolProfile(input: Record<string, unknown>): Partial<CustomerPoolProfile> {
  const out: Partial<CustomerPoolProfile> = {};
  if (input.customerType !== undefined) out.customerType = text(input.customerType, 40);
  if (input.employeeCount !== undefined) out.employeeCount = text(input.employeeCount, 40);
  if (input.contactTitle !== undefined) out.contactTitle = text(input.contactTitle, 120);
  if (input.phoneNumbers !== undefined) out.phoneNumbers = normalizePhoneNumbers(input.phoneNumbers);
  if (input.emailAddresses !== undefined) out.emailAddresses = normalizeEmailAddresses(input.emailAddresses);
  if (input.landline !== undefined) out.landline = text(input.landline, 40);
  if (input.qq !== undefined) out.qq = text(input.qq, 40);
  if (input.businessCardImageId !== undefined) out.businessCardImageId = text(input.businessCardImageId, 80);
  if (input.externalRef !== undefined) out.externalRef = text(input.externalRef, 200);
  if (input.poolExtensionCount !== undefined) out.poolExtensionCount = Math.max(0, Math.floor(Number(input.poolExtensionCount) || 0));
  if (input.poolExtendedUntil !== undefined) out.poolExtendedUntil = text(input.poolExtendedUntil, 40);
  if (input.poolExtensionClaimedAt !== undefined) out.poolExtensionClaimedAt = text(input.poolExtensionClaimedAt, 40);
  if (input.createdAt !== undefined) out.createdAt = text(input.createdAt, 40);
  return out;
}

export function customerPoolProfileJson(customer: Customer): string | null {
  const picked: Record<string, unknown> = {};
  for (const key of CUSTOMER_POOL_PROFILE_KEYS) {
    const value = customer[key];
    if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) continue;
    picked[key] = value;
  }
  return Object.keys(picked).length ? JSON.stringify(picked) : null;
}

export function customerPoolProfileFromJson(raw: unknown): Partial<CustomerPoolProfile> {
  if (raw === null || raw === undefined || raw === "") return {};
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return normalizeCustomerPoolProfile(parsed as Record<string, unknown>);
}

/** 主电话 / 主邮箱跟着多值字段走（列表、导出、邮件中心都只认 phone / email） */
export function primaryContactFields(profile: Partial<CustomerPoolProfile>) {
  const out: { phone?: string; email?: string } = {};
  if (profile.phoneNumbers) {
    const mobile = profile.phoneNumbers.find((item) => item.type === "mobile");
    out.phone = (mobile || profile.phoneNumbers[0])?.number || "";
  }
  if (profile.emailAddresses) out.email = profile.emailAddresses[0] || "";
  return out;
}

/** 建档时间：有 createdAt 用 createdAt，没有就从 c_<毫秒> 形式的 id 里取 */
export function customerCreatedAt(customer: Pick<Customer, "id" | "createdAt">) {
  if (customer.createdAt) return customer.createdAt;
  const matched = /^c_(\d{12,})/u.exec(customer.id);
  return matched ? new Date(Number(matched[1])).toISOString() : "";
}
