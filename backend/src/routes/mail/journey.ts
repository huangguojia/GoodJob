// 邮件中心：客户往来旅程
import type { Express } from "express";
import { mailCenterAddressOf, mailCenterEntity, mailCenterVisibleOwner } from "./helpers.js";
import { canSeeOwner, requireAuth } from "../../auth.js";
import { buildContactIndex, buildMailAssistPrompt, buildMailPersonalizePrompt, FOLDER_LABELS, getMailCenterRepository, getMailCenterSyncService, isMailAssistAction, journeyCounterpartAddress, journeyCounterpartName, journeyStats, mailAccountOverview, mailAddressesIn, type MailPersonalizeResearch, mergeJourneyEvents, SYNC_FOLDER_KINDS, threadSubjectPrefix } from "../../mail-center.js";
import { getStore } from "../../store.js";
import {
  accountUser,
  activeInboundMailWatcher,
  activeMailCenterSync,
  asyncRoute,
  buildBackgroundResearch,
  companyProfileForTeam,
  developmentEmailEnglishContext,
  developmentEmailEntity,
  developmentEmailReadiness,
  developmentEmailResearchInput,
  dispatchOutboundEmail,
  emailDomainAuthentication,
  engineRequestWaitMs,
  getAiConfig,
  latestBackgroundResearch,
  outboundEmailError,
  persistBackgroundResearchRecord,
  recordOutboundEmailLog,
  requestCorrelationId,
  runEngineCliJob,
  sendOutboundEmail,
  sendOutboundEmailFailure,
  sendProspectQualificationError
} from "../../server-core.js";

export function registerJourneyRoutes(app: Express) {
  app.get("/api/mail-center/customers", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const keyword = String(req.query.q || "").trim().toLowerCase();
      const withMailOnly = req.query.withMail === "1";
      const candidates: Array<{
        entityType: "customer" | "lead";
        entityId: string;
        company: string;
        contact: string;
        email: string;
        ownerId: string;
        ownerName: string;
        stage: string;
      }> = [];
      for (const customer of store.customers) {
        if (!mailCenterVisibleOwner(req, customer.ownerId, customer.teamId)) continue;
        candidates.push({
          entityType: "customer",
          entityId: customer.id,
          company: customer.company || "",
          contact: customer.contact || "",
          email: String(customer.email || "") || mailCenterAddressOf(customer.contact || ""),
          ownerId: customer.ownerId,
          ownerName: store.users.find((item) => item.id === customer.ownerId)?.name || "",
          stage: customer.stage || ""
        });
      }
      for (const lead of store.leads) {
        if (!mailCenterVisibleOwner(req, lead.ownerId, lead.teamId)) continue;
        candidates.push({
          entityType: "lead",
          entityId: lead.id,
          company: lead.company || "",
          contact: lead.contact || "",
          email: String(lead.email || "") || mailCenterAddressOf(lead.contact || ""),
          ownerId: lead.ownerId,
          ownerName: store.users.find((item) => item.id === lead.ownerId)?.name || "",
          stage: lead.stage || ""
        });
      }
      const matched = candidates.filter((item) => !keyword
        || item.company.toLowerCase().includes(keyword)
        || item.contact.toLowerCase().includes(keyword)
        || item.email.toLowerCase().includes(keyword));

      const customerStats = await repository.countByEntity(
        user.id, user.teamId, "customer", matched.filter((item) => item.entityType === "customer").map((item) => item.entityId)
      );
      const leadStats = await repository.countByEntity(
        user.id, user.teamId, "lead", matched.filter((item) => item.entityType === "lead").map((item) => item.entityId)
      );
      const items = matched.map((item) => {
        const stat = (item.entityType === "customer" ? customerStats : leadStats).get(item.entityId);
        return {
          ...item,
          mailTotal: stat?.total || 0,
          mailInbound: stat?.inbound || 0,
          lastMailAt: stat?.lastAt || ""
        };
      }).filter((item) => !withMailOnly || item.mailTotal > 0)
        .sort((a, b) => {
          if (!!b.lastMailAt !== !!a.lastMailAt) return b.lastMailAt ? 1 : -1;
          if (b.lastMailAt !== a.lastMailAt) return b.lastMailAt.localeCompare(a.lastMailAt);
          return b.mailTotal - a.mailTotal;
        })
        .slice(0, 40);
      res.json({ items, total: items.length });
    }));

  app.get("/api/mail-center/customer/:entityType/:entityId", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const user = getStore().users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const entityType = req.params.entityType === "lead" ? "lead" : "customer";
      const entity = mailCenterEntity(req, entityType, req.params.entityId);
      if (!entity || !mailCenterVisibleOwner(req, entity.ownerId, entity.teamId)) {
        res.status(404).json({ message: "客户不存在或无权访问" }); return;
      }
      const email = String((entity as { email?: string }).email || "")
        || mailCenterAddressOf((entity as { contact?: string }).contact || "");
      const related = await repository.messagesForEntity(user.id, user.teamId, entityType, entity.id);
      const byAddress = email
        ? await repository.messagesForAddresses(user.id, user.teamId, [email], 120)
        : [];
      const merged = new Map<string, typeof related[number]>();
      for (const message of [...related, ...byAddress]) merged.set(message.id, message);
      const messages = Array.from(merged.values())
        .sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime());
      // ⚠️ 不能要求 fromAddress 与登记的客户邮箱逐字相同：客户常从同域名的另一个地址回信
      // （DENSI 登记 densi@densi.com.tr，实际回信人是 scales@densi.com.tr），
      // 逐字比会把 5 封回信算成 0 封、最近回复显示「—」。这里的 messages 已经按
      // 主体归属 + 该邮箱地址双重收窄，凡是来信就是该客户的回复。
      const replies = messages.filter((message) => message.direction === "inbound");
      res.json({
        entity: {
          entityType,
          entityId: entity.id,
          company: (entity as { company?: string }).company || "",
          contact: (entity as { contact?: string }).contact || "",
          ownerId: entity.ownerId,
          ownerName: getStore().users.find((item) => item.id === entity.ownerId)?.name || ""
        },
        email,
        messages,
        stats: {
          total: messages.length,
          inbound: messages.filter((message) => message.direction === "inbound").length,
          replies: replies.length,
          lastReplyAt: replies[0]?.sentAt || "",
          lastMessageAt: messages[0]?.sentAt || ""
        }
      });
    }));

  app.get("/api/mail-center/journey/message/:id", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const message = await repository.getMessage(user.id, user.teamId, req.params.id);
      if (!message) { res.status(404).json({ message: "邮件不存在或无权访问" }); return; }

      const ownAddresses = (await repository.listAccounts(user.id, user.teamId))
        .map((row) => String(row.email || ""))
        .filter(Boolean);
      const counterpart = journeyCounterpartAddress({
        direction: message.direction,
        fromAddress: message.fromAddress,
        toAddresses: message.toAddresses,
        ccAddresses: message.ccAddresses
      }, ownAddresses);

      // 两种「手动点」的视角共用这一个接口：
      //   person = 和这个发信人/收件人的全部往来（跨线程）
      //   thread = 这封邮件所在线程，从起源到最新一封
      const scope = req.query.scope === "thread" ? "thread" : "person";
      const relatedMessages = scope === "thread"
        ? await repository.messagesForThread(user.id, user.teamId, message, {
          counterpart,
          subjectPrefix: threadSubjectPrefix(message.subject)
        })
        : counterpart
          ? await repository.messagesForAddresses(user.id, user.teamId, [counterpart], 200)
          : [];

      // 归属优先看这封信自己；自己没归属时，同一条往来里别的信归属了谁也算
      // （客户常从同域的另一个地址回信，逐字比邮箱会把整条线判成「未归属」）
      let entityType: "customer" | "lead" | "" =
        message.entityType === "customer" || message.entityType === "lead" ? message.entityType : "";
      let entityId = entityType ? message.entityId : "";
      if (!entityType) {
        const sibling = [message, ...relatedMessages].find((item) =>
          (item.entityType === "customer" || item.entityType === "lead") && item.entityId
        );
        if (sibling) {
          entityType = sibling.entityType as "customer" | "lead";
          entityId = sibling.entityId;
        }
      }
      let matchSource: "message" | "email" | "" = "";
      let entity = entityType && entityId ? mailCenterEntity(req, entityType, entityId) : null;
      if (entity) matchSource = "message";
      // 这封信同步时没打上标签（常见于「先收到信、后建档」），再按对话对方地址精确反查一次档案。
      // 用户点的是「和这个发信人的旅程」，不是「这封没打标签的信」；只认完全相同的邮箱，
      // 不做域名猜测 —— 同域多主体的场景下猜错会把两家客户串成一条线。
      if (!entity && counterpart) {
        const hit = buildContactIndex(
          store.customers.map((row) => ({ id: row.id, company: row.company, email: row.email || "" })),
          store.leads.map((row) => ({ id: row.id, company: row.company, email: row.email || "" }))
        ).byEmail.get(counterpart);
        if (hit) {
          const found = mailCenterEntity(req, hit.entityType, hit.entityId);
          if (found) {
            entity = found;
            entityType = hit.entityType;
            entityId = hit.entityId;
            matchSource = "email";
          }
        }
      }
      // 归属了但无权访问的，按「未归属」处理：不能借一封信把别人的客户资料带出来
      if (!entity || !mailCenterVisibleOwner(req, entity.ownerId, entity.teamId)) {
        entity = null;
        entityType = "";
        entityId = "";
        matchSource = "";
      }

      const merged = new Map<string, typeof message>();
      for (const item of [...relatedMessages, message]) merged.set(item.id, item);
      // 只看一条线程时不要把客户的全部来信都倒进来 —— 那是「发信人旅程」的事
      if (scope === "person" && entity && entityType && entityId) {
        for (const item of await repository.messagesForEntity(user.id, user.teamId, entityType, entityId)) {
          if (!merged.has(item.id)) merged.set(item.id, item);
        }
      }
      const messages = Array.from(merged.values());
      const mailIdKey = (value: string) => String(value || "").trim().replace(/^<|>$/g, "").toLowerCase();
      const threadIds = new Set(messages.map((item) => mailIdKey(item.messageId)).filter(Boolean));

      const outboundLogs = store.outboundEmailLogs.filter((log) => {
        if (!canSeeOwner(user, log.ownerId, log.teamId)) return false;
        if (scope === "thread") {
          const key = mailIdKey(log.messageId || "");
          return !!key && threadIds.has(key);
        }
        if (entity && entityType && entityId && log.entityType === entityType && log.entityId === entityId) return true;
        return !!counterpart && mailAddressesIn(log.to).includes(counterpart);
      });
      const touchpoints = store.prospectTouchpoints.filter((point) => {
        if (!canSeeOwner(user, point.ownerId, point.teamId)) return false;
        if (scope === "thread") {
          const key = mailIdKey(point.messageId || "");
          return !!key && threadIds.has(key);
        }
        if (entity && entityType && entityId) {
          if (entityType === "customer" && point.customerId === entityId) return true;
          if (entityType === "lead" && point.leadId === entityId) return true;
        }
        const key = mailIdKey(point.messageId || "");
        return !!key && threadIds.has(key);
      });
      const activities = scope === "person" && entity && entityType === "customer"
        ? store.customerActivities.filter((activity) => activity.customerId === entityId)
        : [];
      const todos = scope === "person" && entity && entityType && entityId
        ? store.todos.filter((todo) =>
          (entityType === "customer" ? todo.customerId === entityId : todo.leadId === entityId)
          && canSeeOwner(user, todo.ownerId, todo.teamId)
        )
        : [];

      const events = mergeJourneyEvents({
        messages,
        outboundLogs: outboundLogs.map((log) => ({
          id: log.id,
          messageId: log.messageId,
          subject: log.subject,
          sentAt: log.sentAt,
          dispatchStatus: log.dispatchStatus,
          repliedAt: log.repliedAt,
          bouncedAt: log.bouncedAt,
          to: log.to
        })),
        touchpoints: touchpoints.map((point) => ({
          id: point.id,
          direction: point.direction,
          eventType: point.eventType,
          subject: point.subject,
          content: point.content,
          occurredAt: point.occurredAt,
          createdAt: point.createdAt,
          channel: point.channel,
          messageId: point.messageId,
          replyClassification: point.replyClassification
        })),
        activities: activities.map((activity) => ({
          id: activity.id,
          type: activity.type,
          content: activity.content,
          createdAt: activity.createdAt
        })),
        todos: todos.map((todo) => ({
          id: todo.id,
          title: todo.title,
          createdAt: todo.createdAt,
          dueAt: todo.dueAt,
          done: todo.done
        }))
      });

      // 锚点事件：同一封信在「台账」里是 log:*、在邮件本体里是 mail:*，别按 id 猜，按 mailId 认
      const anchor = events.find((event) => event.mailId === message.id)
        || events.find((event) => !!event.messageId && threadIds.has(event.messageId) && event.at === (message.sentAt || ""))
        || null;
      const company = entity
        ? String((entity as { company?: string }).company || "")
        : message.direction === "inbound"
          ? (message.fromName || message.fromAddress || counterpart)
          : (counterpart || message.toAddresses[0] || "");

      // 线程视角要正面回答「起源是谁、结束在哪」—— 起点与终点单独给出来，不让人自己数格子
      const ordered = (scope === "thread" ? messages : [])
        .filter((item) => !!item.sentAt)
        .sort((left, right) => String(left.sentAt).localeCompare(String(right.sentAt)));
      const oldest = ordered[0] || null;
      const newest = ordered[ordered.length - 1] || null;
      const asEndpoint = (item: typeof message | null) => item ? {
        mailId: item.id,
        at: item.sentAt || item.createdAt || "",
        subject: item.subject || "",
        from: item.fromName || item.fromAddress || "",
        direction: item.direction
      } : null;

      res.json({
        entityType,
        entityId,
        company,
        email: counterpart,
        source: scope === "thread" ? "thread" : "person",
        matched: !!entity,
        /** message=这封信自己（或同一条往来）打过标签；email=按对方地址反查到的档案 */
        matchSource,
        anchorMailId: message.id,
        anchorEventId: anchor?.id || "",
        anchorSubject: message.subject || "",
        anchorAt: message.sentAt || message.createdAt || "",
        anchorDirection: message.direction,
        counterpart,
        counterpartName: journeyCounterpartName(message),
        /** 仅线程视角：这条线程从第一封到最新一封 */
        thread: scope === "thread" ? {
          key: message.threadKey || "",
          count: ordered.length,
          origin: asEndpoint(oldest),
          end: asEndpoint(newest)
        } : undefined,
        events,
        stats: journeyStats(events)
      });
    }));

  app.get("/api/mail-center/journey/:entityType/:entityId", requireAuth, asyncRoute(async (req, res) => {
      const repository = getMailCenterRepository();
      if (!repository) { res.status(503).json({ message: "邮件中心不可用" }); return; }
      const store = getStore();
      const user = store.users.find((item) => item.id === req.user!.id);
      if (!user) { res.status(404).json({ message: "账号不存在" }); return; }
      const entityType = req.params.entityType === "lead" ? "lead" : "customer";
      const entity = mailCenterEntity(req, entityType, req.params.entityId);
      if (!entity || !mailCenterVisibleOwner(req, entity.ownerId, entity.teamId)) {
        res.status(404).json({ message: "客户不存在或无权访问" }); return;
      }
      const entityId = entity.id;
      const messages = await repository.messagesForEntity(user.id, user.teamId, entityType, entityId);
      const outboundLogs = store.outboundEmailLogs.filter((log) =>
        log.entityType === entityType && log.entityId === entityId && canSeeOwner(user, log.ownerId, log.teamId)
      );
      const touchpoints = store.prospectTouchpoints.filter((point) =>
        (entityType === "customer" ? point.customerId === entityId : point.leadId === entityId)
        && canSeeOwner(user, point.ownerId, point.teamId)
      );
      const activities = entityType === "customer"
        ? store.customerActivities.filter((activity) => activity.customerId === entityId)
        : [];
      const todos = store.todos.filter((todo) =>
        (entityType === "customer" ? todo.customerId === entityId : todo.leadId === entityId)
        && canSeeOwner(user, todo.ownerId, todo.teamId)
      );
      const events = mergeJourneyEvents({
        messages,
        outboundLogs: outboundLogs.map((log) => ({
          id: log.id,
          messageId: log.messageId,
          subject: log.subject,
          sentAt: log.sentAt,
          dispatchStatus: log.dispatchStatus,
          repliedAt: log.repliedAt,
          bouncedAt: log.bouncedAt,
          to: log.to
        })),
        touchpoints: touchpoints.map((point) => ({
          id: point.id,
          direction: point.direction,
          eventType: point.eventType,
          subject: point.subject,
          content: point.content,
          occurredAt: point.occurredAt,
          createdAt: point.createdAt,
          channel: point.channel,
          messageId: point.messageId,
          replyClassification: point.replyClassification
        })),
        activities: activities.map((activity) => ({
          id: activity.id,
          type: activity.type,
          content: activity.content,
          createdAt: activity.createdAt
        })),
        todos: todos.map((todo) => ({
          id: todo.id,
          title: todo.title,
          createdAt: todo.createdAt,
          dueAt: todo.dueAt,
          done: todo.done
        }))
      });
      res.json({
        entityType,
        entityId,
        company: (entity as { company?: string }).company || "",
        email: String((entity as { email?: string }).email || "")
          || mailCenterAddressOf((entity as { contact?: string }).contact || ""),
        source: "entity",
        events,
        stats: journeyStats(events)
      });
    }));
}
