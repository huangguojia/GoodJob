// 同步服务（IMAP 拉取编排）
import { classifyFolder, deriveImapHost, mailProbeErrorMessage, mailProbeTarget } from "./imap.js";
import { buildContactIndex, parseCursor, resolveMailEntity } from "./journey.js";
import { mailCenterRepository } from "./repository.js";
import { MAIL_BODY_LIMIT, MAIL_SOURCE_LIMIT, SYNC_FOLDER_KINDS, clampCursorLastUid } from "./schema.js";
import { addressDomain, isOwnMailboxAddress, mailSnippet, normalizeAddress, parseAddressList, parsedBodyText } from "./text.js";
import { MailCenterSyncOptions, MailFolderKind, MailProbeInput, MailProbeTarget } from "./types.js";
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import type { Pool } from "mysql2/promise";
import nodemailer from "nodemailer";
import { decryptMailCredential } from "../credential-security.js";
import { bumpMailboxSyncCache, getMailboxSyncEpoch } from "../sender-mailbox.js";
import { emitCrmEvent } from "../crm-events.js";

export const DEFAULT_SYNC_INTERVAL_MINUTES = 60;

const SYNC_MIN_INTERVAL_MINUTES = 5;

export class MailCenterSyncService {
  private timer: NodeJS.Timeout | null = null;
  private tickRunning = false;
  private readonly runningAccounts = new Set<string>();
  private readonly tickMs: number;
  private readonly lookbackDays: number;
  private readonly maxMessagesPerSync: number;
  private readonly maxSourceBytes: number;
  private readonly minIntervalMinutes: number;
  private readonly lastAttemptAt = new Map<string, number>();
  // 「哪些邮箱开了同步」的缓存：写路径 bumpMailboxSyncCache() 时失效，空闲时
  // 不再每分钟重读一遍 sender_mailboxes。5 分钟 TTL 兜底跨进程写入。
  private cachedAccounts: Array<Record<string, unknown>> | null = null;
  private cachedAccountsEpoch = -1;
  private cachedAccountsAt = 0;

  constructor(private readonly pool: Pool, options: MailCenterSyncOptions = {}) {
    this.tickMs = options.tickMs ?? 60_000;
    // 首次同步只回看 7 天：邮件中心是「看最近的客户回复」，不是邮箱归档。
    // 拉 30 天在部分 IMAP 服务器上要跑十几分钟（每封 2~4 秒限速），体验不可接受。
    this.lookbackDays = options.lookbackDays ?? 7;
    this.maxMessagesPerSync = options.maxMessagesPerSync ?? 150;
    this.maxSourceBytes = options.maxSourceBytes ?? MAIL_SOURCE_LIMIT;
    this.minIntervalMinutes = Math.max(options.minIntervalMinutes ?? SYNC_MIN_INTERVAL_MINUTES, 1);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.tickMs);
    this.timer.unref?.();
    // 启动后延迟 20s 再跑首轮，避免和迁移/门禁抢资源
    setTimeout(() => { void this.tick(); }, 20_000).unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  get repository() {
    if (!mailCenterRepository) throw new Error("邮件中心仓库未初始化");
    return mailCenterRepository;
  }

  /** 带缓存的同步候选列表：编号没变且未过兜底 TTL 就直接复用上一次结果。 */
  private async accountsForTick() {
    const epoch = getMailboxSyncEpoch();
    const expired = Date.now() - this.cachedAccountsAt > 300_000;
    if (this.cachedAccounts && !expired && epoch === this.cachedAccountsEpoch) {
      return this.cachedAccounts;
    }
    const accounts = await this.repository.listAccountsForSync();
    this.cachedAccounts = accounts;
    this.cachedAccountsEpoch = epoch;
    this.cachedAccountsAt = Date.now();
    return accounts;
  }

  async tick() {
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      const accounts = await this.accountsForTick();
      const now = Date.now();
      for (const row of accounts) {
        const id = String(row.id || "");
        if (!id || this.runningAccounts.has(id)) continue;
        const interval = Math.max(
          Number(row.sync_interval_minutes || DEFAULT_SYNC_INTERVAL_MINUTES) || DEFAULT_SYNC_INTERVAL_MINUTES,
          this.minIntervalMinutes
        );
        const last = row.last_sync_at instanceof Date
          ? row.last_sync_at.getTime()
          : new Date(String(row.last_sync_at || "")).getTime();
        if (Number.isFinite(last) && now - last < interval * 60_000) continue;
        const attempt = this.lastAttemptAt.get(id) || 0;
        if (now - attempt < 60_000) continue;
        this.lastAttemptAt.set(id, now);
        try {
          await this.syncAccountRow(row);
        } catch (error) {
          await this.repository.updateSyncState(id, {
            lastSyncAt: new Date().toISOString(),
            lastSyncStatus: "error",
            lastSyncError: error instanceof Error ? error.message : String(error || "同步失败"),
            lastSyncScanned: 0,
            lastSyncSaved: 0,
            syncCursor: parseCursor(row.sync_cursor_json)
          });
        }
      }
    } catch {
      /* 调度失败不抛出：下一轮继续 */
    } finally {
      this.tickRunning = false;
    }
  }

  /** 手动同步：返回本轮扫描/入库统计 */
  async syncAccountById(id: string) {
    const [rows] = await this.pool.query(
      `SELECT id, owner_id, team_id, label, email, from_name, smtp_host, smtp_port, smtp_secure,
              smtp_user, imap_host, imap_port, imap_user, enabled, sync_enabled,
              sync_interval_minutes, last_sync_at, last_sync_status, sync_cursor_json
         FROM sender_mailboxes WHERE id = ?`,
      [id]
    );
    const row = (rows as Array<Record<string, unknown>>)[0];
    if (!row) throw new Error("邮箱不存在");
    return this.syncAccountRow(row);
  }

  private async syncAccountRow(row: Record<string, unknown>) {
    const id = String(row.id || "");
    if (this.runningAccounts.has(id)) throw new Error("该邮箱正在同步，请稍后再试");
    this.runningAccounts.add(id);
    const startedAt = new Date().toISOString();
    try {
      // 先把状态置为 running：前端能立刻看到"正在同步"，而不是一直空白
      await this.repository.updateSyncState(id, {
        lastSyncAt: startedAt,
        lastSyncStatus: "running",
        lastSyncError: "",
        lastSyncScanned: 0,
        lastSyncSaved: 0,
        syncCursor: parseCursor(row.sync_cursor_json)
      }).catch(() => undefined);
      const summary = await this.syncAccount(row, id);
      await this.repository.updateSyncState(id, {
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: summary.skipped ? "partial" : "ok",
        lastSyncError: summary.error,
        lastSyncScanned: summary.scanned,
        lastSyncSaved: summary.saved,
        syncCursor: summary.cursor
      });
      return { ...summary, startedAt };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || "同步失败");
      await this.repository.updateSyncState(id, {
        lastSyncAt: new Date().toISOString(),
        lastSyncStatus: "error",
        lastSyncError: message,
        lastSyncScanned: 0,
        lastSyncSaved: 0,
        syncCursor: parseCursor(row.sync_cursor_json)
      });
      throw error;
    } finally {
      this.runningAccounts.delete(id);
    }
  }

  private async syncAccount(row: Record<string, unknown>, accountId: string) {
    const ownerId = String(row.owner_id || "");
    const teamId = String(row.team_id || "");
    const mailboxId = String(row.id || "");
    const mailboxEmail = normalizeAddress(String(row.email || ""));
    const smtpHost = String(row.smtp_host || "");
    const imapHost = String(row.imap_host || "").trim() || deriveImapHost(smtpHost);
    const imapUser = String(row.imap_user || "").trim() || String(row.smtp_user || "").trim();
    const imapPort = Number(row.imap_port || 993) || 993;
    if (!imapHost) throw new Error("无法确定 IMAP 服务器，请在账号里填写 IMAP 主机");
    if (!imapUser) throw new Error("IMAP 账号为空");
    const password = await this.resolvePassword(mailboxId, teamId);
    if (!password) throw new Error("IMAP 授权码为空");

    const cursor = parseCursor(row.sync_cursor_json);
    const summary = {
      scanned: 0, saved: 0, skipped: 0, matched: 0, error: "",
      folders: [] as MailFolderKind[],
      cursor: { ...cursor }
    };

    const client = new ImapFlow({
      host: imapHost,
      port: imapPort,
      secure: imapPort !== 143,
      auth: { user: imapUser, pass: password },
      logger: false,
      emitLogs: false,
      socketTimeout: 60_000,
      greetingTimeout: 20_000
    } as ConstructorParameters<typeof ImapFlow>[0]);
    // ⚠️ 必须挂 error 监听：imapflow 是 EventEmitter，漏挂一次超时就会杀掉整个进程。
    let clientError = "";
    client.on("error", (error: Error) => {
      clientError = error?.message || "IMAP 连接异常";
    });
    await client.connect();
    try {
      const contacts = await this.loadContacts(teamId);
      const ownMailboxes = await this.loadOwnMailboxes(teamId);
      const folders = await this.resolveSyncFolders(client);
      if (!folders.length) throw new Error("邮箱里没有可同步的文件夹");
      summary.folders = folders.map((item) => item.kind);

      for (const target of folders) {
        // 预算按账号共享：首轮四个文件夹一起拉，别让垃圾箱把配额吃光
        if (summary.saved >= this.maxMessagesPerSync) break;
        const folderKey = target.path;
        const folderKind = target.kind;
        const isSent = folderKind === "sent";
        // 非收件箱的文件夹单独封顶：垃圾箱里常年几百封营销信，不能把首轮配额吃光
        const folderQuota = folderKind === "inbox" ? this.maxMessagesPerSync : 60;
        let folderSaved = 0;
        try {
          const lock = await client.getMailboxLock(folderKey, { readOnly: true });
          try {
            const mailbox = client.mailbox as unknown as { uidValidity?: bigint | string; exists?: number } | null;
            const uidValidity = mailbox?.uidValidity ? String(mailbox.uidValidity) : "";
            if (uidValidity && cursor[folderKey]?.uidValidity && cursor[folderKey].uidValidity !== uidValidity) {
              // 邮箱重建过：旧 uid 全部失效，先清空再重拉
              await this.repository.resetFolder(mailboxId, folderKey);
              cursor[folderKey] = { uidValidity, lastUid: 0 };
            }
            let lastUid = Number(cursor[folderKey]?.lastUid || 0);
            if (lastUid > 0) {
              // 自愈：游标越过库里真正存下的最大 uid，说明中间有信被丢过，夹回来重拉
              const storedMaxUid = await this.repository.maxStoredUid(mailboxId, folderKey);
              const clamped = clampCursorLastUid(lastUid, storedMaxUid);
              if (clamped !== lastUid) {
                lastUid = clamped;
                cursor[folderKey] = { ...cursor[folderKey], lastUid };
              }
            }
            const range = lastUid > 0
              ? { uid: `${lastUid + 1}:*` }
              : { since: new Date(Date.now() - this.lookbackDays * 86_400_000) };

            for await (const message of client.fetch(range, {
              uid: true, envelope: true, size: true, flags: true,
              // ⚠️ 只取前 maxSourceBytes（2MB）：9MB 的应收清单/通知类邮件整封拉下来又慢又占内存，
              // 而邮件头 + 首段正文足够渲染列表、详情与归属。整封超限时截断解析，**绝不整封丢弃**——
              // 丢弃还会把游标推过去，那封信就永远拉不回来了（实测 uid 2265 的 9.1MB 回信）。
              source: { start: 0, maxLength: this.maxSourceBytes }
            })) {
              if (summary.scanned >= this.maxMessagesPerSync) break;
              if (folderSaved >= folderQuota) break;
              summary.scanned += 1;
              const uid = Number(message.uid || 0);
              if (!uid) { summary.skipped += 1; continue; }
              const source = message.source;
              if (!source || !source.length) {
                // 连前 2MB 都拿不到才放弃；此时**不推进游标**，下一轮还能重试这封
                summary.skipped += 1;
                continue;
              }
              const sizeBytes = Number(message.size || source.length || 0);
              const truncated = sizeBytes > this.maxSourceBytes;
              const envelope = (message.envelope || {}) as {
                subject?: string;
                date?: Date;
                from?: Array<{ address?: string; name?: string }>;
                to?: Array<{ address?: string; name?: string }>;
              };
              try {
                // 截断的报文常常解析到一半就报错，退化成「只用信封头」也不能丢这封信
                let parsed: ParsedMail | null = null;
                try {
                  parsed = await simpleParser(source as Buffer);
                } catch {
                  parsed = null;
                }
                const fromAddress = normalizeAddress(
                  parsed?.from?.value?.[0]?.address || envelope.from?.[0]?.address || ""
                );
                const fromName = parsed?.from?.value?.[0]?.name || envelope.from?.[0]?.name || "";
                const toAddresses = parsed
                  ? parseAddressList(parsed.to)
                  : (envelope.to || []).map((item) => normalizeAddress(item?.address || "")).filter(Boolean);
                const ccAddresses = parsed ? parseAddressList(parsed.cc) : [];
                const body = parsed ? parsedBodyText(parsed).slice(0, MAIL_BODY_LIMIT) : "";
                // 归属按文件夹方向分两种：
                // - 收件箱/垃圾箱/垃圾邮件看「发件人」。⚠️ 绝不能拿 to 匹配：收件箱里每封信的 to
                //   都是我方邮箱，一旦拿 to 匹配，会把全部来信挂到「登记成我方地址」的主体下。
                // - 已发送里发件人是我方，必须看「收件人」，并剔掉抄送里的自己人。
                // 两种都排除我方自有地址/域名：同事之间的内部信不属于任何客户旅程。
                let hit: ReturnType<typeof resolveMailEntity> = null;
                if (isSent) {
                  const externalTo = toAddresses.filter(
                    (address) => !isOwnMailboxAddress(ownMailboxes.addresses, ownMailboxes.domains, address)
                  );
                  hit = resolveMailEntity(contacts, "", externalTo);
                } else if (!isOwnMailboxAddress(ownMailboxes.addresses, ownMailboxes.domains, fromAddress)) {
                  hit = resolveMailEntity(contacts, fromAddress, []);
                }
                const sentAt = (parsed?.date instanceof Date ? parsed.date
                  : envelope.date instanceof Date ? envelope.date : new Date()).toISOString();
                const messageId = String(parsed?.messageId || "").trim();
                const inReplyTo = String(parsed?.inReplyTo || "").trim();
                const threadKey = (inReplyTo || messageId || `${mailboxId}:${uid}`).slice(0, 250);
                const seen = message.flags instanceof Set && message.flags.has("\\Seen");
                // 截断同步的邮件在摘要末尾如实说明，别让人以为正文就这么多
                const snippet = mailSnippet(body, { truncated, sizeBytes, limitBytes: this.maxSourceBytes });
                await this.repository.upsertMessage({
                  ownerId,
                  teamId,
                  mailboxId,
                  mailboxEmail,
                  folder: folderKey,
                  folderKind,
                  uid,
                  uidValidity,
                  direction: isSent ? "outbound" : "inbound",
                  messageId: messageId.slice(0, 250),
                  inReplyTo: inReplyTo.slice(0, 250),
                  threadKey,
                  subject: String(parsed?.subject || envelope.subject || "(无主题)"),
                  fromAddress,
                  fromName,
                  toAddresses,
                  ccAddresses,
                  sentAt,
                  snippet,
                  bodyText: body,
                  hasAttachments: Boolean(parsed?.attachments?.length),
                  sizeBytes,
                  entityType: hit?.entityType || "",
                  entityId: hit?.entityId || "",
                  matchSource: hit ? hit.matchSource : "",
                  // 自己发出的信不存在「未读」：已发送里的 \\Seen 也不代表客户读过
                  readAt: isSent || seen ? sentAt : ""
                });
                // 来信回复了我们发出的某封信：交给推送中心认领（匹配开发信台账、记回信、推企业微信）
                if (!isSent && inReplyTo) {
                  emitCrmEvent({ type: "mail.inbound", teamId, ownerId, messageId, inReplyTo, from: fromAddress, subject: String(parsed?.subject || envelope.subject || ""), snippet: snippet.slice(0, 300), occurredAt: sentAt });
                }
                summary.saved += 1;
                folderSaved += 1;
                if (hit) summary.matched += 1;
                cursor[folderKey] = { uidValidity, lastUid: Math.max(lastUid, uid) };
                // 每 20 封落一次进度与游标：首轮全量可能跑几分钟，中途崩了也不至于从头再拉
                if (summary.saved % 20 === 0) {
                  await this.repository.updateSyncState(accountId, {
                    lastSyncAt: new Date().toISOString(),
                    lastSyncStatus: "running",
                    lastSyncError: "",
                    lastSyncScanned: summary.scanned,
                    lastSyncSaved: summary.saved,
                    syncCursor: cursor
                  }).catch(() => undefined);
                }
              } catch {
                summary.skipped += 1;
                cursor[folderKey] = { uidValidity, lastUid: Math.max(lastUid, uid) };
              }
            }
          } finally {
            lock.release();
          }
        } catch {
          // 单个文件夹打不开（服务器不支持 / 被禁用 / 中途断开）不该拖垮整轮同步
          summary.skipped += 1;
        }
      }

    } finally {
      await this.closeClient(client);
    }
    if (clientError && !summary.saved) {
      summary.error = clientError;
      throw new Error(clientError);
    }
    // cursor 是循环中原地修改的对象；summary 里那份是浅拷贝，必须回填，
    // 否则返回值永远是首次的 {}，下次同步又会从头拉 7 天。
    summary.cursor = { ...cursor };
    return summary;
  }

  /**
   * 找出要同步的文件夹。
   * 优先用 RFC 6154 的 specialUse（`\Sent` / `\Trash` / `\Junk`），它跨服务商稳定；
   * 没有标记的服务器退回到名字匹配（见 classifyFolder）。同一类别只取第一个命中，
   * 避免 Gmail 的 `[Gmail]/Sent Mail` 与自建 `Sent` 拉两遍。
   */
  private async resolveSyncFolders(client: ImapFlow) {
    const picked = new Map<MailFolderKind, { kind: MailFolderKind; path: string }>();
    let list: Array<{ path?: string; specialUse?: string; flags?: Set<string> }> = [];
    try {
      list = (await client.list()) as unknown as typeof list;
    } catch {
      list = [];
    }
    for (const item of list) {
      const path = String(item?.path || "").trim();
      if (!path) continue;
      // \Noselect 的节点只是分组节点，SELECT 会直接报错
      if (item?.flags instanceof Set && item.flags.has("\\Noselect")) continue;
      const kind = classifyFolder(path, String(item?.specialUse || ""));
      if (!SYNC_FOLDER_KINDS.includes(kind)) continue;
      if (picked.has(kind)) continue;
      picked.set(kind, { kind, path });
    }
    // 有些服务器（或开了精简模式的账号）不返回 INBOX，但 INBOX 一定存在
    if (!picked.has("inbox")) picked.set("inbox", { kind: "inbox", path: "INBOX" });
    return SYNC_FOLDER_KINDS.filter((kind) => picked.has(kind)).map((kind) => picked.get(kind)!);
  }

  /** 关闭连接：logout 最多等 5 秒，超时就强制断开（服务器偶尔不回 BYE，会把同步挂死） */
  private async closeClient(client: ImapFlow) {
    await Promise.race([
      client.logout().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000))
    ]);
    try { client.close(); } catch { /* 已关闭 */ }
  }

  private async resolvePassword(mailboxId: string, teamId: string) {
    const [rows] = await this.pool.query(
      "SELECT smtp_password, imap_password FROM sender_mailboxes WHERE id = ? AND team_id = ?",
      [mailboxId, teamId]
    );
    const row = (rows as Array<Record<string, unknown>>)[0] || {};
    const imap = decryptMailCredential({ id: mailboxId, teamId, kind: "imap" }, String(row.imap_password || ""));
    if (imap) return imap;
    // 腾讯企业邮 / QQ 邮箱：同一串授权码可同时登 SMTP 与 IMAP
    return decryptMailCredential({ id: mailboxId, teamId, kind: "smtp" }, String(row.smtp_password || ""));
  }

  /** 我方自有邮箱（收件账号 + 成员发件邮箱）→ 地址与域名，用于排除内部邮件 */
  private async loadOwnMailboxes(teamId: string) {
    const [mailboxRows] = await this.pool.query(
      "SELECT email FROM sender_mailboxes WHERE team_id = ? AND email <> ''",
      [teamId]
    );
    const [userRows] = await this.pool.query(
      "SELECT outbound_email FROM users WHERE team_id = ? AND outbound_email <> ''",
      [teamId]
    );
    const addresses: string[] = [];
    const domains: string[] = [];
    const push = (value: unknown) => {
      const address = normalizeAddress(String(value || ""));
      if (!address.includes("@")) return;
      if (!addresses.includes(address)) addresses.push(address);
      const domain = addressDomain(address);
      if (domain && !domains.includes(domain)) domains.push(domain);
    };
    for (const row of mailboxRows as Record<string, unknown>[]) push(row.email);
    for (const row of userRows as Record<string, unknown>[]) push(row.outbound_email);
    return { addresses, domains };
  }

  private async loadContacts(teamId: string) {
    const [customerRows] = await this.pool.query(
      "SELECT id, company, email FROM customers WHERE team_id = ?",
      [teamId]
    );
    const [leadRows] = await this.pool.query(
      "SELECT id, company, email FROM leads WHERE team_id = ?",
      [teamId]
    );
    const map = (rows: Record<string, unknown>[]) => rows.map((row) => ({
      id: String(row.id || ""),
      company: String(row.company || ""),
      email: String(row.email || "")
    }));
    return buildContactIndex(
      map(customerRows as Record<string, unknown>[]),
      map(leadRows as Record<string, unknown>[])
    );
  }

  /** 连接体检：只读打开 INBOX，返回文件夹与邮件数（不拉正文） */
  async checkAccount(id: string) {
    const [rows] = await this.pool.query(
      "SELECT * FROM sender_mailboxes WHERE id = ?",
      [id]
    );
    const row = (rows as Array<Record<string, unknown>>)[0];
    if (!row) throw new Error("邮箱不存在");
    const imapHost = String(row.imap_host || "").trim() || deriveImapHost(String(row.smtp_host || ""));
    if (!imapHost) throw new Error("无法确定 IMAP 服务器");
    const password = await this.resolvePassword(id, String(row.team_id || ""));
    if (!password) throw new Error("IMAP 授权码为空");
    const client = new ImapFlow({
      host: imapHost,
      port: Number(row.imap_port || 993) || 993,
      secure: Number(row.imap_port || 993) !== 143,
      auth: { user: String(row.imap_user || row.smtp_user || ""), pass: password },
      logger: false,
      emitLogs: false,
      socketTimeout: 30_000,
      greetingTimeout: 15_000
    } as ConstructorParameters<typeof ImapFlow>[0]);
    let clientError = "";
    client.on("error", (error: Error) => { clientError = error?.message || "IMAP 连接异常"; });
    await client.connect();
    try {
      const list = await client.list();
      const folders = list.map((item) => ({
        path: item.path,
        name: item.name,
        specialUse: item.specialUse || ""
      }));
      const lock = await client.getMailboxLock("INBOX", { readOnly: true });
      const exists = Number((client.mailbox as unknown as { exists?: number })?.exists || 0);
      lock.release();
      return { ok: true, host: imapHost, folders, inboxMessages: exists };
    } finally {
      await this.closeClient(client);
      if (clientError) throw new Error(clientError);
    }
  }

  /**
   * 弹窗里的「测试连接」：拿着还没保存的配置直接探一次。
   * 只做登录探测 —— SMTP 走 transporter.verify()（**不发信**）、IMAP 只读打开 INBOX，
   * 不写库、不推进游标、不动任何邮件。两个协议分开报结果：
   * 腾讯企业邮经常 SMTP 通、IMAP 关着，合成一个「失败」用户不知道该改哪儿。
   */
  async probeAccount(input: MailProbeInput & { mailboxId?: string; teamId?: string }) {
    let password = String(input.password || "");
    if (!password && input.mailboxId && input.teamId) {
      // 编辑态：授权码留空表示沿用库里那份
      password = await this.resolvePassword(input.mailboxId, input.teamId);
    }
    const target = mailProbeTarget({ ...input, password });
    const [smtp, imap] = await Promise.all([this.probeSmtp(target), this.probeImap(target)]);
    return { ok: smtp.ok && imap.ok, email: target.email, smtp, imap };
  }

  private async probeSmtp(target: MailProbeTarget) {
    const started = Date.now();
    const base = { host: target.smtp.host, port: target.smtp.port, secure: target.smtp.secure };
    let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;
    try {
      transporter = nodemailer.createTransport({
        host: target.smtp.host,
        port: target.smtp.port,
        secure: target.smtp.secure,
        auth: { user: target.email, pass: target.password },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 20_000
      });
      await transporter.verify();
      return { ok: true, ...base, ms: Date.now() - started, message: "SMTP 登录通过（没有发信，只验证凭据）" };
    } catch (error) {
      return { ok: false, ...base, ms: Date.now() - started, message: mailProbeErrorMessage(error) };
    } finally {
      try { transporter?.close(); } catch { /* 关闭失败不影响结论 */ }
    }
  }

  private async probeImap(target: MailProbeTarget) {
    const started = Date.now();
    const base = { host: target.imap.host, port: target.imap.port };
    const client = new ImapFlow({
      host: target.imap.host,
      port: target.imap.port,
      secure: target.imap.secure,
      auth: { user: target.imap.user, pass: target.password },
      logger: false,
      emitLogs: false,
      socketTimeout: 20_000,
      greetingTimeout: 15_000
    } as ConstructorParameters<typeof ImapFlow>[0]);
    // imapflow 是 EventEmitter，漏挂 error 会让一次超时杀掉整个进程
    let clientError = "";
    let connected = false;
    client.on("error", (error: Error) => { clientError = error?.message || "IMAP 连接异常"; });
    try {
      await client.connect();
      connected = true;
      const list = await client.list();
      const lock = await client.getMailboxLock("INBOX", { readOnly: true });
      const exists = Number((client.mailbox as unknown as { exists?: number })?.exists || 0);
      lock.release();
      return { ok: true, ...base, letters: exists, folders: list.length, ms: Date.now() - started, message: `IMAP 登录通过 · 收件箱 ${exists} 封 · 文件夹 ${list.length} 个` };
    } catch (error) {
      const reason = error instanceof Error && error.message ? error : (clientError || error);
      return { ok: false, ...base, ms: Date.now() - started, message: mailProbeErrorMessage(reason) };
    } finally {
      // 没连上就别等 logout 的 5 秒超时，测试连接要尽量快给结论
      if (connected) {
        await this.closeClient(client);
      } else {
        try { client.close(); } catch { /* 已关闭 */ }
      }
    }
  }
}

let mailCenterSyncService: MailCenterSyncService | null = null;

export function setMailCenterSyncService(service: MailCenterSyncService | null) {
  mailCenterSyncService = service;
}

export function getMailCenterSyncService() {
  return mailCenterSyncService;
}
