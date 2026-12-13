// 站内通知与新线索通知
import { createHash, randomUUID } from "node:crypto";
import { canSeeOwner, hasIamPermission, isPlatformIdentity, publicUser, requireAuth, signToken, userExpired, validateAuthSecurity } from "../auth.js";
import { getStore, setStore, type CrmStore } from "../store.js";
import { type AiModelConfig, type Customer, type Deal, type DealEvent, type Exam, type ExamAttempt, type ExamQuestion, type ExtractedWebsiteContact, type Lead, type LeadSourceEvent, type ProviderConnection, type ProviderEvidenceSnapshot, type Reminder, type SessionUser, type Todo, type WebsiteOpportunity } from "../types.js";

export function accountUser(user: ReturnType<typeof getStore>["users"][number]) {
  const expired = userExpired(user);
  const raw = (user.expiresAt || "").trim();
  const ts = raw ? Date.parse(raw) : NaN;
  const daysLeft = Number.isFinite(ts) ? Math.ceil((ts - Date.now()) / 86_400_000) : null;
  return { ...publicUser(user), status: user.status, expiresAt: raw, expired, daysLeft };
}

export function createInternalNotification(input: {
  senderId: string;
  recipientId: string;
  teamId: string;
  subject: string;
  content: string;
  relatedType?: "daily_report" | "message" | "lead" | "quote_history" | "exam" | "";
  relatedId?: string;
  threadId?: string;
  idempotencyKey?: string;
}) {
  if (input.senderId === input.recipientId) return null;
  if (input.idempotencyKey && getStore().internalMessages.some((item) =>
    item.recipientId === input.recipientId && item.idempotencyKey === input.idempotencyKey
  )) {
    return null;
  }
  const now = new Date().toISOString();
  const message = {
    id: `msg_${randomUUID()}`,
    threadId: input.threadId || `thread_${randomUUID()}`,
    senderId: input.senderId,
    recipientId: input.recipientId,
    teamId: input.teamId,
    type: "system" as const,
    subject: input.subject,
    content: input.content,
    relatedType: input.relatedType || "" as const,
    relatedId: input.relatedId || "",
    idempotencyKey: input.idempotencyKey,
    readAt: "",
    createdAt: now,
    updatedAt: now
  };
  getStore().internalMessages.unshift(message);
  return message;
}

export function notifyNewLead(lead: Pick<Lead, "id" | "company" | "contact" | "source" | "ownerId" | "teamId">) {
  const store = getStore();
  const recipients = store.users.filter((user) =>
    user.status === "active"
    && user.teamId === lead.teamId
    && (user.id === lead.ownerId || user.role === "manager" || user.role === "admin")
  );
  const content = `${lead.company || "新线索"}${lead.contact ? ` · ${lead.contact}` : ""} 已进入线索管理${lead.source ? `，来源：${lead.source}` : ""}。`;
  return recipients
    .map((recipient) => createInternalNotification({
      senderId: "system",
      recipientId: recipient.id,
      teamId: recipient.teamId,
      subject: "新线索提醒",
      content,
      relatedType: "lead",
      relatedId: lead.id,
      idempotencyKey: `lead-notification:${lead.id}:${recipient.id}`
    }))
    .filter((message): message is NonNullable<typeof message> => Boolean(message));
}
