import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/shared/types";
import { normalizeRange, resolveTimezone, selectDayMessages, selectRangeMessages } from "../src/server/services/followup-sync";

/**
 * 「读哪一段」的自测：面板上的时间段最终落到「哪些消息进这一轮同步」。
 *
 * 两条底线：
 *   ① 客户端传什么都得被夹住 —— 它不能成为「扫全库」的理由；
 *   ② 区间是**业务员时区的自然日**，含首尾，跨月跨年由日期算术负责。
 */

function message(day: string, hour: number, overrides: Partial<ChatMessage> = {}): ChatMessage {
  // 上海 = UTC+8：给定上海日期与小时，换成真实时刻。
  const occurredAt = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hour - 8, 0, 0)).toISOString();
  return {
    id: overrides.id ?? `${day}-${hour}`,
    accountId: "a1",
    conversationId: "v1",
    providerMessageId: null,
    clientMessageId: null,
    direction: overrides.direction ?? "inbound",
    messageType: overrides.messageType ?? "text",
    body: overrides.body ?? "hello",
    status: "delivered",
    sourceLanguage: null,
    occurredAt,
    createdAt: occurredAt,
    revokedAt: null,
    media: null,
    translations: []
  };
}

describe("区间夹取", () => {
  it("形状不对就退回今天（今天的定义由调用方给，服务端不自己猜时区）", () => {
    expect(normalizeRange(undefined, undefined, "2026-11-25")).toEqual({ from: "2026-11-25", to: "2026-11-25" });
    expect(normalizeRange("2026-11-2", "2026-11-25", "2026-11-25")).toEqual({ from: "2026-11-25", to: "2026-11-25" });
    expect(normalizeRange("2026-13-01", "2026-11-25", "2026-11-25")).toEqual({ from: "2026-11-25", to: "2026-11-25" });
  });

  it("颠倒的区间自动换回来，不报错（面板上改日期的顺序不可控）", () => {
    expect(normalizeRange("2026-11-25", "2026-11-23", "2026-11-25")).toEqual({ from: "2026-11-23", to: "2026-11-25" });
  });

  it("跨度超过 31 天截到 31 天：再宽就不像补今天，而像抓全库", () => {
    const { from, to } = normalizeRange("2026-01-01", "2026-11-25", "2026-11-25");
    expect(to).toBe("2026-11-25");
    expect(from).toBe("2026-10-25");
  });

  it("同一天就是当天，不加不减", () => {
    expect(normalizeRange("2026-11-25", "2026-11-25", "2026-11-25")).toEqual({ from: "2026-11-25", to: "2026-11-25" });
  });
});

describe("按区间挑消息", () => {
  const messages = [
    message("2026-11-22", 23, { id: "before" }),
    message("2026-11-23", 0, { id: "start" }),
    message("2026-11-24", 15, { id: "middle" }),
    message("2026-11-25", 23, { id: "end" }),
    message("2026-11-26", 0, { id: "after" })
  ];

  it("含首尾：23 号 00:00 与 25 号 23:00 都在区间内，前后各一天被挡在外面", () => {
    expect(selectRangeMessages(messages, "Asia/Shanghai", "2026-11-23", "2026-11-25").map((item) => item.id))
      .toEqual(["start", "middle", "end"]);
  });

  it("单日区间与 selectDayMessages 完全一致（向后兼容）", () => {
    const one = selectRangeMessages(messages, "Asia/Shanghai", "2026-11-24", "2026-11-24").map((item) => item.id);
    expect(one).toEqual(["middle"]);
    expect(selectDayMessages(messages, "Asia/Shanghai", "2026-11-24").map((item) => item.id)).toEqual(one);
  });

  it("时区决定日期归属：UTC 的 11-25 16:30 在上海已是 11-26", () => {
    const late = message("2026-11-26", 0, { id: "shanghai-26" });
    expect(selectRangeMessages([late], "Asia/Shanghai", "2026-11-25", "2026-11-25")).toHaveLength(0);
    expect(selectRangeMessages([late], "Asia/Shanghai", "2026-11-26", "2026-11-26")).toHaveLength(1);
  });

  it("系统消息、撤回消息在区间里同样被剔除", () => {
    const noisy = [
      message("2026-11-25", 9, { id: "ok" }),
      message("2026-11-25", 10, { id: "sys", messageType: "system" }),
      message("2026-11-25", 11, { id: "revoked" })
    ];
    noisy[2] = { ...noisy[2], revokedAt: noisy[2].occurredAt };
    expect(selectRangeMessages(noisy, "Asia/Shanghai", "2026-11-25", "2026-11-25").map((item) => item.id)).toEqual(["ok"]);
  });
});

/**
 * 时区口径。
 *
 * 扩展按**浏览器时区**划「今天」，插件默认按设置里的 `Asia/Shanghai` 归类。
 * 两边不一致时，边界那几个小时的消息会被各算一天：界面说今天有 4 条，服务端只认 3 条，
 * 而且不报错 —— 这正是「明明聊了却没进来」最难查的一种。
 */
describe("时区口径", () => {
  it("合法时区名照用（扩展传什么，这里就按什么划自然日）", () => {
    expect(resolveTimezone("Asia/Tokyo", "Asia/Shanghai")).toBe("Asia/Tokyo");
    expect(resolveTimezone("UTC", "Asia/Shanghai")).toBe("UTC");
  });

  it("空的、乱填的、非字符串一律退回设置里的那个（客户端不能把同步弄挂）", () => {
    expect(resolveTimezone(undefined, "Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(resolveTimezone("", "Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(resolveTimezone("Mars/Olympus", "Asia/Shanghai")).toBe("Asia/Shanghai");
    expect(resolveTimezone({ evil: true }, "Asia/Shanghai")).toBe("Asia/Shanghai");
  });

  it("超长输入被截断（别拿它当信道）", () => {
    expect(resolveTimezone("A".repeat(200), "Asia/Shanghai")).toBe("Asia/Shanghai");
  });

  it("换时区会把边界小时的消息挪到另一天：UTC 的 11-25 16:30 = 上海 11-26 00:30", () => {
    const edge = message("2026-11-26", 0, { id: "edge" });
    // 上海：算 11-26
    expect(selectRangeMessages([edge], "Asia/Shanghai", "2026-11-26", "2026-11-26")).toHaveLength(1);
    expect(selectRangeMessages([edge], "Asia/Shanghai", "2026-11-25", "2026-11-25")).toHaveLength(0);
    // 同一个时刻按 UTC 归类：算 11-25
    expect(selectRangeMessages([edge], "UTC", "2026-11-25", "2026-11-25")).toHaveLength(1);
  });
});
