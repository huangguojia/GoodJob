import { describe, expect, it } from "vitest";
import type { ChatMessage, Conversation, FollowupSyncItem } from "../src/shared/types";
import type { Repository } from "../src/server/db/repository";
import { FollowupSyncService, isSummarizable, selectDayMessages } from "../src/server/services/followup-sync";

/**
 * 插件侧剩余职责的自测（2026-10-15 起「结论在 CRM 做」）：
 * 插件只负责扫描会话库、按时区挑出当天的消息、打包推给 CRM。
 * 内容生成/客户匹配/写跟进的判据测试在 `backend/src/whatsapp-followup-sync-test.ts`。
 */

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: overrides.id ?? "m1",
    accountId: "a1",
    conversationId: "v1",
    providerMessageId: null,
    clientMessageId: null,
    direction: overrides.direction ?? "inbound",
    messageType: overrides.messageType ?? "text",
    body: overrides.body ?? "hello",
    status: "delivered",
    sourceLanguage: null,
    occurredAt: overrides.occurredAt ?? "2026-08-09T01:05:00.000Z",
    createdAt: overrides.occurredAt ?? "2026-08-09T01:05:00.000Z",
    revokedAt: overrides.revokedAt ?? null,
    media: null,
    translations: []
  };
}

describe("哪些消息不该进摘要", () => {
  it("系统消息与已撤回消息不算「聊了什么」", () => {
    expect(isSummarizable(message({ messageType: "system", body: "加入了群组" }))).toBe(false);
    expect(isSummarizable(message({ revokedAt: "2026-08-09T02:00:00.000Z" }))).toBe(false);
    expect(isSummarizable(message({ body: "   " }))).toBe(false);
    expect(isSummarizable(message({ body: "Please quote 500 pcs" }))).toBe(true);
  });
});

describe("按业务员时区挑当天消息", () => {
  it("UTC 的 8月9日 15:30 在上海已是 8月9日 23:30，但在纽约还是 8月9日 11:30", () => {
    const messages = [
      message({ id: "m1", occurredAt: "2026-08-09T15:30:00.000Z" }),
      // UTC 8月9日 16:30 = 上海 8月10日 00:30 → 属于 8月10日
      message({ id: "m2", occurredAt: "2026-08-09T16:30:00.000Z" })
    ];
    expect(selectDayMessages(messages, "Asia/Shanghai", "2026-08-09").map((item) => item.id)).toEqual(["m1"]);
    expect(selectDayMessages(messages, "Asia/Shanghai", "2026-08-10").map((item) => item.id)).toEqual(["m2"]);
  });

  it("系统消息与撤回的消息在按时区挑选时一并剔除", () => {
    const messages = [
      message({ id: "m1", body: "请报价" }),
      message({ id: "m2", messageType: "system", body: "加入了群组" }),
      message({ id: "m3", revokedAt: "2026-08-09T02:00:00.000Z", body: "撤回的消息" })
    ];
    expect(selectDayMessages(messages, "Asia/Shanghai", "2026-08-09").map((item) => item.id)).toEqual(["m1"]);
  });
});

/* ------------------------------------------------------------------ 预览 */

function conversation(id: string, name: string, phone: string): Conversation {
  return {
    id,
    accountId: "a1",
    contactId: `contact_${id}`,
    providerConversationId: id,
    contactName: name,
    contactPhone: phone,
    contactAvatarUrl: null,
    unreadCount: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-26T02:00:00.000Z"
  };
}

function syncItem(overrides: Partial<FollowupSyncItem> = {}): FollowupSyncItem {
  return {
    id: "item1",
    runId: "run1",
    ownerUserId: "u1",
    conversationKey: "wa:1@c.us",
    contactName: "Test",
    contactPhone: "+1",
    kind: "customer",
    status: "written",
    customerId: "c1",
    leadId: null,
    activityId: "act1",
    messageCount: 3,
    summary: "",
    error: null,
    createdAt: "2026-11-26T03:12:00.000Z",
    ...overrides
  };
}

/**
 * 「已经同步过了」必须是**数据**，不能靠界面猜。
 *
 * 用户的原始疑问是「今天聊了三个，为什么只同步了一个」—— 那就要能回答到
 * 「另外两个上午已经写过了」。所以预览里每条都要带 `synced`。
 */
describe("预览：把这一轮已经写过的会话标出来", () => {
  const today = "2026-11-26";
  const clock = () => new Date("2026-11-26T04:00:00.000Z"); // 上海 12:00

  function repository(prior: FollowupSyncItem[] | Error): Repository {
    const conversations = [
      conversation("wa:1@c.us", "写过的客户", "+1"),
      conversation("wa:2@c.us", "上一轮被跳过", "+2"),
      conversation("wa:3@c.us", "没同步过", "+3")
    ];
    return {
      getAutomationSettings: async () => ({ timezone: "Asia/Shanghai" }),
      listAutomationConversations: async () => conversations,
      // 三个会话今天都有消息；occurredAt 用 UTC 表示，上海时区下仍属于 11-26。
      listMessages: async (conversationId: string) => [
        message({ id: `${conversationId}-m1`, conversationId, occurredAt: "2026-11-26T02:00:00.000Z" })
      ],
      listFollowupSyncItemsByRunDate: async () => {
        if (prior instanceof Error) throw prior;
        return prior;
      }
    } as unknown as Repository;
  }

  it("written/existing 算已同步；skipped 与「没有记录」都不算", async () => {
    const service = new FollowupSyncService(
      repository([
        syncItem({ conversationKey: "wa:1@c.us", status: "written", kind: "customer" }),
        // 上一轮明确没写进去（跳过）—— 界面不该说「已同步」。
        syncItem({ id: "item2", conversationKey: "wa:2@c.us", status: "skipped", kind: "skipped" })
      ]),
      "http://127.0.0.1:1",
      undefined,
      clock
    );
    const preview = await service.preview("u1", { from: today, to: today, timezone: "Asia/Shanghai" });
    const byPhone = new Map(preview.items.map((item) => [item.contactPhone, item]));
    expect(byPhone.get("+1")?.synced).toBe(true);
    expect(byPhone.get("+1")?.syncedAt).toBe("2026-11-26T03:12:00.000Z");
    expect(byPhone.get("+1")?.syncedNote).toContain("写进客户跟进");
    expect(byPhone.get("+2")?.synced).toBe(false);
    expect(byPhone.get("+2")?.syncedNote).toBe("");
    expect(byPhone.get("+3")?.synced).toBe(false);
  });

  it("读了同步记录又失败时：照样出清单，但明说「不计已同步」", async () => {
    const service = new FollowupSyncService(
      repository(new Error("relation does not exist")),
      "http://127.0.0.1:1",
      undefined,
      clock
    );
    const preview = await service.preview("u1", { from: today, to: today, timezone: "Asia/Shanghai" });
    expect(preview.items).toHaveLength(3);
    expect(preview.items.every((item) => item.synced === false)).toBe(true);
    expect(preview.crmNote).toContain("同步记录读不到");
    expect(preview.crmNote).toContain("relation does not exist");
  });
});

/* ------------------------------------------------------- 勾选已同步 = 追加 */

/**
 * 用户勾了一个**已同步**的会话再推，语义必须是「再加一条」，不是「把原来那条盖掉」。
 *
 * 判据落在这三处：给 CRM 的 `append`、明细表的 `appended` 状态、以及计数里
 * 不能把它算成「跳过」—— 否则界面会显示「已同步的又跳过了」，正好和用户的动作相反。
 */
describe("勾选已同步的会话：追加而不是改写", () => {
  const today = "2026-11-26";

  function build(priorStatus: FollowupSyncItem["status"] | null) {
    const saved: Array<Record<string, unknown>> = [];
    const payloads: Array<{ conversations: Array<{ append?: boolean; priorActivityId?: string }> }> = [];
    const repository = {
      getAutomationSettings: async () => ({ timezone: "Asia/Shanghai" }),
      claimFollowupSyncRun: async (input: { runDate: string }) => ({
        id: "run1",
        ownerUserId: "u1",
        runDate: input.runDate,
        trigger: "manual",
        status: "running",
        timezone: "Asia/Shanghai",
        conversationsScanned: 0,
        messageCount: 0,
        customersMatched: 0,
        activitiesWritten: 0,
        leadsCreated: 0,
        leadsExisting: 0,
        skipped: 0,
        ambiguous: 0,
        engine: "none",
        model: null,
        notificationSent: false,
        error: null,
        summary: "",
        startedAt: `${today}T00:00:00.000Z`,
        finishedAt: ""
      }),
      listAutomationConversations: async () => [conversation("wa:1@c.us", "Sofia", "+1")],
      listMessages: async (conversationId: string) => [
        message({ id: `${conversationId}-m1`, conversationId, occurredAt: `${today}T02:00:00.000Z` })
      ],
      listFollowupSyncItems: async () =>
        priorStatus ? [syncItem({ conversationKey: "wa:1@c.us", status: priorStatus, activityId: "act_old" })] : [],
      saveFollowupSyncItem: async (item: Record<string, unknown>) => {
        saved.push(item);
      },
      updateFollowupSyncRun: async () => {},
      updateFollowupSyncState: async () => {}
    } as unknown as Repository;
    const service = new FollowupSyncService(
      repository,
      "http://127.0.0.1:1",
      undefined,
      () => new Date(`${today}T04:00:00.000Z`),
      {
        // CRM 的回应按请求里带的 append 原样回显：这里测的是插件发得对不对、收得对不对，
        // CRM 那侧「追加真的新建了一条」由 backend/src/whatsapp-followup-sync-test.ts 钉住。
        dispatch: async (payload) => {
          payloads.push(payload as never);
          return {
            engine: "none" as const,
            model: "",
            failures: [],
            uncurated: 0,
            curationReason: "",
            notificationSent: false,
            refineQueued: 0,
            outcomes: payload.conversations.map((row) => ({
              conversationId: row.conversationId,
              contactName: row.contactName,
              contactPhone: row.contactPhone,
              messageCount: row.messages.length,
              kind: "customer" as const,
              status: "written" as const,
              appended: Boolean(row.append),
              customerId: "c1",
              leadId: null,
              activityId: row.append ? "act_new" : "act_old",
              summary: "",
              error: null,
              ambiguousWith: 0,
              pending: false,
              uncurated: false
            }))
          };
        }
      }
    );
    return { service, saved, payloads };
  }

  it("勾选今天已同步过的会话：给 CRM 带 append，且不再带旧的 priorActivityId", async () => {
    const rig = build("written");
    const result = await rig.service.run("u1", { trigger: "manual", conversationIds: ["wa:1@c.us"] });
    expect(rig.payloads[0]?.conversations[0]?.append).toBe(true);
    expect(rig.payloads[0]?.conversations[0]?.priorActivityId).toBeUndefined();
    expect(rig.saved[0]?.status).toBe("appended");
    expect(result.appended).toBe(1);
    // 追加是写成功，不是跳过 —— 这条决定界面数字对不对。
    expect(result.skipped).toBe(0);
    expect(result.activitiesWritten).toBe(1);
    expect(result.summary).toContain("按勾选新增了跟进记录");
  });

  it("定时重跑（没勾）：仍然改写原来那条，不追加", async () => {
    const rig = build("written");
    const result = await rig.service.run("u1", { trigger: "scheduled" });
    expect(rig.payloads[0]?.conversations[0]?.append).toBe(false);
    expect(rig.payloads[0]?.conversations[0]?.priorActivityId).toBe("act_old");
    expect(rig.saved[0]?.status).toBe("written");
    expect(result.appended).toBe(0);
  });

  it("从没同步过的会话被勾选：正常新建，不会被当成追加", async () => {
    const rig = build(null);
    const result = await rig.service.run("u1", { trigger: "manual", conversationIds: ["wa:1@c.us"] });
    expect(rig.payloads[0]?.conversations[0]?.append).toBe(false);
    expect(result.appended).toBe(0);
  });

  it("上一轮是 skipped 的会话：勾选它不算追加（那一轮本来就没写进去）", async () => {
    const rig = build("skipped");
    await rig.service.run("u1", { trigger: "manual", conversationIds: ["wa:1@c.us"] });
    expect(rig.payloads[0]?.conversations[0]?.append).toBe(false);
  });
});
