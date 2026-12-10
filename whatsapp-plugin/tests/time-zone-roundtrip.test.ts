import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../src/shared/types";
import { selectDayMessages } from "../src/server/services/followup-sync";
import { parseWhatsAppHistory } from "../src/server/services/whatsapp-history-import";

/**
 * 「WhatsApp 上看到的时间」→ 库里 → 出站 → CRM 显示，这条链路必须全程一致。
 *
 * 2026-11-25 用户实测：今天聊了三个会话，跟进同步只认出一个。根因是 WhatsApp 的时间戳是
 * **手机本地墙上时间、不带时区**，导入时被当成 UTC 存：东八区每条消息晚 8 小时，晚上 16 点
 * 之后的聊天直接漂到第二天，于是「今天」里没有它。修复后导入按 `timezone` 换算成真实时刻，
 * 这里把三条口径钉住：换算、存储字面量、按时区挑当天。
 */

function chatMessage(occurredAt: string): ChatMessage {
  return {
    id: "m1", accountId: "a1", conversationId: "v1",
    providerMessageId: null, clientMessageId: null,
    direction: "inbound", messageType: "text", body: "hi", status: "delivered",
    sourceLanguage: null, occurredAt, createdAt: occurredAt, revokedAt: null,
    media: null, translations: []
  };
}

describe("WhatsApp 墙上时间 → 真实时刻", () => {
  it("东八区的 22:30 是 14:30Z（不是 22:30Z）", () => {
    const { messages } = parseWhatsAppHistory("[22:30, 25/11/2026] Client: hi", "dmy", "Asia/Shanghai");
    expect(messages[0]?.occurredAt).toBe("2026-11-25T14:30:00.000Z");
    // 落到本地显示又变回 22:30 —— 与 WhatsApp 上看到的一模一样。
    expect(new Date(messages[0]!.occurredAt).toLocaleTimeString("zh-CN", {
      timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    })).toBe("22:30");
  });

  it("老调用方不传时区时维持原口径（手机导出的原始文件不算错）", () => {
    const { messages } = parseWhatsAppHistory("[22:30, 25/11/2026] Client: hi", "dmy");
    expect(messages[0]?.occurredAt).toBe("2026-11-25T22:30:00.000Z");
  });

  it("DATETIME 字面量与连接层补 Z 的规则成对（写进去什么，读回来同一时刻）", () => {
    const { messages } = parseWhatsAppHistory("[22:30, 25/11/2026] Client: hi", "dmy", "Asia/Shanghai");
    const iso = messages[0]!.occurredAt;
    // 写：mysqlParam 去掉 T 与 Z → DATETIME 字面量
    const literal = iso.replace("T", " ").replace(/Z$/u, "");
    // 读：createMysqlPool 的 typeCast 把字面量按 UTC 解释后补回 Z
    const readBack = new Date(`${literal.replace(" ", "T")}Z`).toISOString();
    expect(readBack).toBe(iso);
  });
});

describe("跟进同步挑「今天」", () => {
  it("晚上 22:30 的聊天算今天（修复前会被算到明天，于是「今天聊了三个只认出1个」）", () => {
    const { messages } = parseWhatsAppHistory("[22:30, 25/11/2026] Client: hi", "dmy", "Asia/Shanghai");
    expect(selectDayMessages([chatMessage(messages[0]!.occurredAt)], "Asia/Shanghai", "2026-11-25")).toHaveLength(1);
    // 修复前存的是墙上时间本身，等价于 22:30Z —— 上海已经是 26 日 06:30，今天里当然找不到它。
    expect(selectDayMessages([chatMessage("2026-11-25T22:30:00.000Z")], "Asia/Shanghai", "2026-11-25")).toHaveLength(0);
  });

  it("凌晨 00:20 的聊天也算今天（不被算成昨天）", () => {
    const { messages } = parseWhatsAppHistory("[00:20, 25/11/2026] Client: hi", "dmy", "Asia/Shanghai");
    expect(selectDayMessages([chatMessage(messages[0]!.occurredAt)], "Asia/Shanghai", "2026-11-25")).toHaveLength(1);
  });
});
