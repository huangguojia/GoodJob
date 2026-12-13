/**
 * WhatsApp 自动推荐闭环：推荐 → 采纳 → 发送 → 客户回复 → 反哺下一次推荐。
 *
 * 以前推荐回复是「生成完就结束」：用了哪条、改没改、发出去客户回没回，系统一概不知道，
 * 下一次推荐还是同一套逻辑。这里把每一步记成事件（按团队存，最多 3000 条），并据此：
 *   1. 统计采纳率、发送后客户回复率、平均回复时长，给业务员和主管看效果；
 *   2. 给知识库素材加权：用它生成的话术发出去客户回了 → 加分；被点「不合适」→ 减分；
 *   3. 把「发出去客户回了」的我方话术作为范例喂给 AI 精修，让风格向有效话术靠拢；
 *   4. 同一客户点过「不合适」的话术不再推荐。
 * 结果（客户有没有回）不单独埋点，按事件时间之后该客户有没有入站消息现场计算，不会漏也不会重复。
 */
import { createHash, randomUUID } from "node:crypto";
import { readJsonSetting, writeJsonSetting } from "./json-settings.js";

export type SuggestAction = "shown" | "fill" | "copy" | "sent" | "sent_edited" | "dismiss";

export interface SuggestEvent {
  id: string;
  at: string;
  userId: string;
  customerId: string;
  action: SuggestAction;
  suggestionId: string;
  tag: string;
  text: string;
  engine: string;
  kbId?: string;
  kbTitle?: string;
  /** shown 事件：这一批推荐了几条 */
  count?: number;
}

export interface WaMessageLike {
  customerId: string;
  direction: string;
  createdAt?: string;
}

const MAX_EVENTS = 3000;
/** 发出后多长时间内客户回复算「推荐话术带来的回复」 */
export const REPLY_WINDOW_MS = 72 * 60 * 60 * 1000;

function loopKey(teamId: string) {
  return `wa.suggest.loop:${teamId || "default"}`;
}

export function suggestionIdFor(text: string): string {
  const norm = String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
  return `sg_${createHash("sha1").update(norm).digest("hex").slice(0, 12)}`;
}

export async function readSuggestEvents(teamId: string): Promise<SuggestEvent[]> {
  const rows = await readJsonSetting<SuggestEvent[]>(loopKey(teamId), []);
  return Array.isArray(rows) ? rows : [];
}

export async function recordSuggestEvent(teamId: string, input: Omit<SuggestEvent, "id" | "at"> & { at?: string }) {
  const events = await readSuggestEvents(teamId);
  const event: SuggestEvent = {
    id: `sge_${randomUUID().slice(0, 12)}`,
    at: input.at || new Date().toISOString(),
    userId: input.userId,
    customerId: input.customerId,
    action: input.action,
    suggestionId: input.suggestionId || suggestionIdFor(input.text),
    tag: String(input.tag || "").slice(0, 60),
    text: String(input.text || "").slice(0, 2000),
    engine: String(input.engine || "").slice(0, 30),
    ...(input.kbId ? { kbId: input.kbId } : {}),
    ...(input.kbTitle ? { kbTitle: String(input.kbTitle).slice(0, 200) } : {}),
    ...(input.count ? { count: input.count } : {})
  };
  // 同一用户 10 秒内对同一条建议重复点同一个动作（双击、连点）只记一次
  const dup = events.find((e) =>
    e.userId === event.userId && e.customerId === event.customerId && e.action === event.action
    && e.suggestionId === event.suggestionId && Math.abs(Date.parse(e.at) - Date.parse(event.at)) < 10_000
  );
  if (dup) return dup;
  events.push(event);
  await writeJsonSetting(loopKey(teamId), events.slice(-MAX_EVENTS));
  return event;
}

/** 发出的推荐话术之后，这个客户在回复窗口内有没有回 */
export function outcomeOf(event: SuggestEvent, messages: WaMessageLike[]) {
  const sentAt = Date.parse(event.at);
  let firstReply = Infinity;
  for (const m of messages) {
    if (m.customerId !== event.customerId || m.direction !== "inbound") continue;
    const t = Date.parse(m.createdAt || "");
    if (!Number.isFinite(t) || t <= sentAt || t - sentAt > REPLY_WINDOW_MS) continue;
    if (t < firstReply) firstReply = t;
  }
  const replied = Number.isFinite(firstReply);
  return { replied, replyMinutes: replied ? Math.round((firstReply - sentAt) / 60000) : null, pending: !replied && Date.now() - sentAt < REPLY_WINDOW_MS };
}

const isSent = (e: SuggestEvent) => e.action === "sent" || e.action === "sent_edited";

export function computeSuggestStats(events: SuggestEvent[], messages: WaMessageLike[], opts: { sinceDays?: number; userId?: string; now?: number } = {}) {
  const now = opts.now ?? Date.now();
  const since = now - (opts.sinceDays ?? 30) * 24 * 60 * 60 * 1000;
  const scoped = events.filter((e) => Date.parse(e.at) >= since && (!opts.userId || e.userId === opts.userId));
  const shownBatches = scoped.filter((e) => e.action === "shown").length;
  const adoptedIds = new Set(scoped.filter((e) => e.action !== "shown" && e.action !== "dismiss").map((e) => `${e.customerId}:${e.suggestionId}`));
  const sent = scoped.filter(isSent);
  const withOutcome = sent.map((e) => ({ event: e, ...outcomeOf(e, messages) }));
  const decided = withOutcome.filter((o) => o.replied || !o.pending);
  const replied = withOutcome.filter((o) => o.replied);
  const avgReplyMinutes = replied.length ? Math.round(replied.reduce((s, o) => s + (o.replyMinutes || 0), 0) / replied.length) : null;

  const byTagMap = new Map<string, { tag: string; sent: number; replied: number }>();
  for (const o of withOutcome) {
    const key = o.event.tag || "未命名";
    const row = byTagMap.get(key) || { tag: key, sent: 0, replied: 0 };
    row.sent += 1;
    if (o.replied) row.replied += 1;
    byTagMap.set(key, row);
  }
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
  return {
    sinceDays: opts.sinceDays ?? 30,
    shownBatches,
    adopted: adoptedIds.size,
    sent: sent.length,
    sentExact: sent.filter((e) => e.action === "sent").length,
    sentEdited: sent.filter((e) => e.action === "sent_edited").length,
    dismissed: scoped.filter((e) => e.action === "dismiss").length,
    replied: replied.length,
    pending: withOutcome.filter((o) => o.pending && !o.replied).length,
    // 采纳率 = 至少用了一条（填入/复制/发送）的推荐批次占比；回复率只按已有结论的发送算，未到 72 小时且没回的不计入分母
    adoptionRate: pct(Math.min(adoptedIds.size, shownBatches), shownBatches),
    replyRate: pct(replied.length, decided.length),
    avgReplyMinutes,
    byTag: Array.from(byTagMap.values()).sort((a, b) => b.sent - a.sent).slice(0, 8).map((r) => ({ ...r, replyRate: pct(r.replied, r.sent) })),
    recent: withOutcome.slice(-10).reverse().map((o) => ({
      at: o.event.at,
      customerId: o.event.customerId,
      tag: o.event.tag,
      text: o.event.text.slice(0, 160),
      edited: o.event.action === "sent_edited",
      replied: o.replied,
      replyMinutes: o.replyMinutes,
      pending: o.pending && !o.replied
    }))
  };
}

/** 给下一次推荐用的学习信号 */
export function learningSignals(events: SuggestEvent[], messages: WaMessageLike[], customerId: string) {
  const kbScore = new Map<string, number>();
  const dismissed = new Set<string>();
  const wins: Array<{ text: string; sameCustomer: boolean; at: number }> = [];
  for (const e of events) {
    if (e.action === "dismiss") {
      if (e.customerId === customerId) dismissed.add(e.suggestionId);
      if (e.kbId) kbScore.set(e.kbId, (kbScore.get(e.kbId) || 0) - 1);
      continue;
    }
    if (!isSent(e)) continue;
    const o = outcomeOf(e, messages);
    if (!o.replied) continue;
    if (e.kbId) kbScore.set(e.kbId, (kbScore.get(e.kbId) || 0) + 1);
    wins.push({ text: e.text, sameCustomer: e.customerId === customerId, at: Date.parse(e.at) });
  }
  // 每赢一次 +4 分、每被否一次 -4 分，各封顶 12，避免压过真正的关键词/型号命中（12~36 分）
  const kbBoost = new Map<string, number>();
  for (const [id, v] of kbScore) kbBoost.set(id, Math.max(-12, Math.min(12, v * 4)));
  const exemplars = wins
    .sort((a, b) => Number(b.sameCustomer) - Number(a.sameCustomer) || b.at - a.at)
    .map((w) => w.text)
    .filter((t, i, arr) => arr.indexOf(t) === i)
    .slice(0, 2);
  return { kbBoost, dismissed, exemplars, winCount: wins.length };
}
