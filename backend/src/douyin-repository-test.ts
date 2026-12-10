/**
 * 抖音工作台 · 仓储层与状态机测试（TEST-PLAN §5 / §7）
 *
 * 需要 MySQL（MYSQL_TEST_ADMIN_URL / MYSQL_TEST_APP_URL），做法与仓库里其它
 * `*-mysql-test.ts` 一致：每轮建一个一次性临时库，跑完删掉，不碰业务库。
 *
 * 覆盖：
 *   DY-REPO-01..12  仓储（schema 幂等 / 归因反查 / 落地页残链 / upsert 不覆盖导入值 /
 *                   唯一键 / 任务认领并发与顺序 / 日限只数 sent / 游标往返 / 趋势空值）
 *   DY-SM-01..08    草稿状态机（含"双击确认只发一条"这条最要命的）
 *   DY-SM-09..13    任务状态机
 *   DY-N2/N6       出稿不发、每次 CLI 调用都有审计
 *
 * 运行：
 *   node ../scripts/run-with-profile.mjs test tsx src/douyin-repository-test.ts
 */
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mysql from "mysql2/promise";
import {
  MysqlDouyinRepository,
  decodeCursor,
  encodeCursor,
  ensureDouyinSchema,
  setDouyinRepository
} from "./douyin/douyin-repository.js";
import { approveDraft, buildAttributionLink, generateDrafts, runPublish } from "./douyin/douyin-service.js";
import { resetDouyinBinaryCache } from "./douyin/douyin-cli.js";
import type {
  DouyinAccountRow,
  DouyinCommentRow,
  DouyinJobRow,
  DouyinReplyDraftRow,
  DouyinReplyRuleRow,
  DouyinVideoRow
} from "./douyin/douyin-types.js";

const adminUrl = process.env.MYSQL_TEST_ADMIN_URL;
const appUrl = process.env.MYSQL_TEST_APP_URL || adminUrl;
if (!adminUrl || !appUrl) {
  throw new Error("douyin-repository-test 需要 MYSQL_TEST_ADMIN_URL 与 MYSQL_TEST_APP_URL");
}

const dbName = `goodjob_douyin_test_${Date.now().toString(36)}`;
const admin = await mysql.createConnection(adminUrl);
const appUrlObj = new URL(appUrl);
const dbUrl = new URL(appUrlObj.toString());
dbUrl.pathname = `/${dbName}`;

const checked: string[] = [];
function ok(id: string) {
  checked.push(id);
}

let pool: mysql.Pool | undefined;
const tmp = mkdtempSync(join(tmpdir(), "goodjob-douyin-repo-"));
const argvLog = join(tmp, "argv.log");

try {
  // ---------------------------------------------------------------------------
  // 一次性临时库
  // ---------------------------------------------------------------------------
  await admin.query(
    `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  // 应用账号（goodjob_test）不会自动拥有新库权限，先问出它到底是谁再授权，
  // 否则会撞 ER_DBACCESS_DENIED_ERROR。
  const probe = await mysql.createConnection(appUrl);
  const [accountRows] = await probe.query<mysql.RowDataPacket[]>("SELECT CURRENT_USER() AS account");
  await probe.end();
  const grantedAccount = String(accountRows[0]?.account || "");
  const separator = grantedAccount.lastIndexOf("@");
  const accountUser = grantedAccount.slice(0, separator);
  const accountHost = grantedAccount.slice(separator + 1);
  await admin.query(
    `GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO ${mysql.escape(accountUser)}@${mysql.escape(accountHost)}`
  );
  pool = mysql.createPool({ uri: dbUrl.toString(), connectionLimit: 4, waitForConnections: true });

  // attributeLeads 会 JOIN leads：抖音模块不建这张表（它归主库所有），
  // 所以测试里造一个最小同形表，而不是把整个 store 拉起来。
  // COLLATE 必须显式写成 utf8mb4_unicode_ci —— 生产库的 leads 就是这个规则，
  // 而 MySQL 8+ 的默认是 utf8mb4_0900_ai_ci，两个规则一旦在 JOIN 里相遇，
  // MySQL 会直接抛 ER_CANT_AGGREGATE_2COLLATIONS（实测踩过）。
  await pool.query(`
    CREATE TABLE leads (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      source_url VARCHAR(600) NOT NULL DEFAULT '',
      converted_deal_id VARCHAR(64) NOT NULL DEFAULT '',
      estimated_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
      deleted_at DATETIME(3) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // DY-REPO-01：建表幂等 + 8 张表齐全
  const DY_TABLES = [
    "douyin_accounts",
    "douyin_videos",
    "douyin_comments",
    "douyin_reply_rules",
    "douyin_reply_drafts",
    "douyin_cli_calls",
    "douyin_metrics_imports",
    "douyin_jobs"
  ];
  await ensureDouyinSchema(pool);
  await ensureDouyinSchema(pool); // 第二次不许抛（IF NOT EXISTS）
  const [tableRows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?",
    [dbName]
  );
  const tableNames = tableRows.map((row) => String(row.t).toLowerCase());
  for (const name of DY_TABLES) {
    assert.ok(tableNames.includes(name), `缺少表 ${name}`);
  }
  ok("DY-REPO-01");

  // ---------------------------------------------------------------------------
  // 造数
  // ---------------------------------------------------------------------------
  const repository = new MysqlDouyinRepository(pool);
  // 审计（douyin_cli_calls）走的是模块级单例，不是调用参数 —— 不登记就静默不记录。
  setDouyinRepository(repository);
  const teamId = "team_dy_test";
  const account: DouyinAccountRow = await repository.ensureAccount(teamId, "u_admin", join(tmp, "cli"));
  assert.equal(account.teamId, teamId);
  assert.equal(account.authStatus, "unknown", "新账号授权状态应是 unknown，不能假装 valid");
  await repository.setLandingDomain(teamId, "shop.example.com");

  const video = (itemId: string, publishedAt: Date, digg = 10): DouyinVideoRow => ({
    id: `v_${itemId}`,
    accountId: account.id,
    teamId,
    itemId,
    title: `作品 ${itemId}`,
    coverUrl: "",
    shareUrl: `https://www.douyin.com/video/${itemId}`,
    mediaType: "video",
    publishedAt,
    diggCount: digg,
    commentCount: 3,
    shareCount: 1,
    collectCount: 2,
    playCount: null,
    rawJson: "{}",
    fetchedAt: new Date()
  });

  const day1 = new Date("2026-12-01T10:00:00Z");
  const day2 = new Date("2026-12-02T10:00:00Z");
  await repository.upsertVideos(teamId, account.id, [video("741000", day1, 200), video("741001", day2, 14)]);

  // DY-REPO-05：同步两次不产生重复行；导入过的播放量不被同步覆盖
  await repository.applyPlayCounts(teamId, [{ itemId: "741000", playCount: 12400 }]);
  const firstFetch = await repository.getVideo(teamId, "741000");
  assert.ok(firstFetch);
  assert.equal(firstFetch.playCount, 12400, "导入的播放量应写入");
  await new Promise((resolve) => setTimeout(resolve, 8));
  await repository.upsertVideos(teamId, account.id, [video("741000", day1, 210)]);
  assert.equal(await repository.countVideos(teamId), 2, "重复同步不应新增行");
  const afterSync = await repository.getVideo(teamId, "741000");
  assert.ok(afterSync);
  assert.equal(afterSync.diggCount, 210, "互动数应被同步更新");
  assert.equal(afterSync.playCount, 12400, "同步不许把导入的播放量抹掉");
  assert.ok(afterSync.fetchedAt.getTime() >= firstFetch.fetchedAt.getTime());
  ok("DY-REPO-05");

  // DY-REPO-02/04：归因只认 source_url 里的 gj_dy=<itemId>
  await pool.query(
    `INSERT INTO leads (id, team_id, source_url, converted_deal_id, estimated_amount) VALUES
      ('l1', ?, 'https://shop.example.com/?gj_dy=741000', 'deal_1', 12000),
      ('l2', ?, 'https://shop.example.com/?gj_dy=741000', '', 0),
      ('l3', ?, 'https://shop.example.com/', '', 0),
      ('l4', 'team_other', 'https://shop.example.com/?gj_dy=741000', 'deal_9', 99999)`,
    [teamId, teamId, teamId]
  );
  const attribution = await repository.attributeLeads(teamId, ["741000", "741001"]);
  const hit = attribution.get("741000");
  assert.ok(hit, "命中作品应有归因");
  assert.equal(hit.leads, 2, "只数带 gj_dy=741000 的线索（跨团队的不算）");
  assert.equal(hit.deals, 1, "只有 converted_deal_id 非空才算成交");
  assert.equal(hit.amount, 12000, "成交金额只累加已成交那条");
  // 未归因的作品返回全 0（LEFT JOIN 保证请求过的每条都有值），
  // 这样界面能显示「这条视频 0 条线索」；"-" 只留给"整个归因不可用"的情形
  // （account.landingDomain 为空），由上层判断，不是在这里返回 undefined。
  const miss = attribution.get("741001");
  assert.ok(miss, "请求过的作品都应有条目");
  assert.deepEqual({ leads: miss.leads, deals: miss.deals, amount: miss.amount }, { leads: 0, deals: 0, amount: 0 });
  ok("DY-REPO-02");
  ok("DY-REPO-04");

  const summary = await repository.attributionSummary(teamId);
  assert.equal(summary.leadsFromVideos, 2);
  assert.equal(summary.amountFromVideos, 12000);
  ok("DY-REPO-ASSIGN");

  // DY-REPO-03：落地页没配时给空串，不许拼出 https:///?gj_dy= 这种残链
  assert.equal(buildAttributionLink("", "741000"), "", "未配落地页必须返回空串");
  assert.equal(buildAttributionLink("   ", "741000"), "");
  assert.equal(buildAttributionLink("shop.example.com", "741000"), "https://shop.example.com/?gj_dy=741000");
  assert.equal(buildAttributionLink("https://shop.example.com/", "741000"), "https://shop.example.com/?gj_dy=741000");
  ok("DY-REPO-03");

  // DY-REPO-12：空数据的趋势返回 []，不是 7 个 0
  const emptyTrendRepo = new MysqlDouyinRepository(pool);
  const emptyTrend = await emptyTrendRepo.interactionTrend("team_without_data", 7);
  assert.deepEqual(emptyTrend, [], "无数据应返回空数组");
  const trend = await emptyTrendRepo.interactionTrend(teamId, 7);
  assert.equal(trend.length, 2, "两天的作品应聚成两个点");
  assert.ok(trend.every((point) => typeof point.digg === "number"));
  ok("DY-REPO-12");

  // DY-REPO-11：游标往返 + 篡改不炸
  const cursor = encodeCursor(day1, "v_741000");
  const decoded = decodeCursor(cursor);
  assert.ok(decoded);
  assert.equal(decoded.id, "v_741000");
  assert.equal(decoded.at?.toISOString(), day1.toISOString());
  assert.equal(decodeCursor("这不是游标"), null, "篡改的游标返回 null，让上层走 400 而不是 500");
  const page1 = await repository.listVideos(teamId, { limit: 1 });
  assert.equal(page1.length, 1);
  const page2 = await repository.listVideos(teamId, {
    limit: 1,
    cursor: encodeCursor(page1[0]!.publishedAt, page1[0]!.id)
  });
  assert.equal(page2.length, 1);
  assert.notEqual(page2[0]!.id, page1[0]!.id, "第二页不能和第一页重复");
  ok("DY-REPO-11");

  // DY-REPO-06：评论唯一键
  const comment = (commentId: string, text: string): DouyinCommentRow => ({
    id: `c_row_${commentId}`,
    accountId: account.id,
    teamId,
    videoItemId: "741000",
    commentId,
    parentId: "",
    authorName: "王工",
    authorUid: "u_1",
    text,
    likeCount: 3,
    replyCount: 0,
    publishedAt: day1,
    intentScore: null,
    intentLabel: "",
    convertedLeadId: "",
    repliedAt: null,
    rawJson: "{}",
    fetchedAt: new Date()
  });
  await repository.upsertComments(teamId, account.id, [comment("c_1", "这个多少钱？")]);
  await repository.upsertComments(teamId, account.id, [comment("c_1", "这个多少钱？")]);
  const comments = await repository.listComments(teamId, { limit: 10 });
  assert.equal(comments.length, 1, "同一评论重复入库不应产生第二行");
  ok("DY-REPO-06");

  // ---------------------------------------------------------------------------
  // 规则 / 草稿
  // ---------------------------------------------------------------------------
  const rule: DouyinReplyRuleRow = {
    id: "rule_1",
    accountId: account.id,
    teamId,
    name: "问价自动出稿",
    enabled: true,
    matchType: "keyword",
    matchValue: "多少钱,报价",
    template: "{昵称} 您好，已私信报价单",
    mode: "draft",
    dailyLimit: 2,
    lastRunAt: null,
    createdAt: new Date()
  };
  await repository.insertRule(rule);

  // 假 CLI：把每次调用的 argv 追加进日志（路径写死，因为子进程环境已收窄成白名单）
  const fakeBin = join(tmp, "douyin-open-cli");
  writeFileSync(argvLog, ""); // 先占位：一次都不调用时也要能读到一个空文件
  writeFileSync(
    fakeBin,
    `#!/usr/bin/env node\nrequire("node:fs").appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.stdout.write("{}\\n");\n`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);
  process.env.DOUYIN_CLI_BIN = fakeBin;
  resetDouyinBinaryCache();

  const context = { repository, account, teamId, actorId: "u_admin" };

  // DY-N2：出稿只写库、绝不调 CLI
  const generated = await generateDrafts(context, { limit: 10 });
  assert.equal(generated.generated, 1, "命中规则的评论应产出一条草稿");
  const drafts = await repository.listDrafts(teamId, "pending", 10);
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]!.status, "pending", "草稿初始必须是 pending");
  assert.ok(!readFileSync(argvLog, "utf8").includes("reply"), "出稿阶段不许调用 comment reply");
  ok("DY-N2-GENERATE");

  // DY-REPO-07：草稿唯一键是 (account, comment, seq)
  assert.equal(await repository.nextDraftSeq(account.id, "c_1"), 2, "同一评论第二次出稿 seq 递增");
  const secondDraft: DouyinReplyDraftRow = {
    ...drafts[0]!,
    id: "draft_seq2",
    draftSeq: 2,
    status: "pending"
  };
  await repository.insertDraft(secondDraft); // 不冲突
  await assert.rejects(
    () => repository.insertDraft({ ...secondDraft, id: "draft_seq2_dup" }),
    /Duplicate entry|ER_DUP_ENTRY/iu,
    "同 seq 重复插入必须被唯一键挡住"
  );
  await repository.patchDraft(teamId, "draft_seq2", { status: "rejected" });
  ok("DY-REPO-07");

  // ---------------------------------------------------------------------------
  // DY-SM：草稿状态机
  // ---------------------------------------------------------------------------
  const draftId = drafts[0]!.id;
  const successful = await approveDraft(context, draftId);
  assert.equal(successful.ok, true, `首次确认应成功，实际 ${JSON.stringify(successful)}`);
  const sentDraft = await repository.getDraft(teamId, draftId);
  assert.equal(sentDraft?.status, "sent");
  assert.ok(sentDraft?.sentAt, "sent 必须落 sentAt（日限靠它统计）");
  assert.equal(sentDraft?.approvedBy, "u_admin");
  ok("DY-SM-01");

  // 三段式：先 dry-run 再 --yes
  const callLog = readFileSync(argvLog, "utf8").trim().split("\n");
  const replyCalls = callLog.filter((line) => line.includes("comment"));
  assert.equal(replyCalls.length, 2, "一次确认应产生两次 CLI 调用（预演 + 发送）");
  assert.ok(replyCalls[0]!.includes("--dry-run"), "第一次必须是 --dry-run");
  assert.ok(replyCalls[1]!.includes("--yes"), "第二次才是 --yes");
  ok("DY-N2-GATE");

  // 审计：两次调用都要落 douyin_cli_calls
  const [cliRows] = await pool.query<mysql.RowDataPacket[]>(
    "SELECT command, dry_run FROM douyin_cli_calls WHERE team_id = ? ORDER BY id",
    [teamId]
  );
  assert.equal(cliRows.length, 2, "每次 CLI 调用都要有审计行");
  assert.equal(Number(cliRows[0]!.dry_run), 1);
  assert.equal(Number(cliRows[1]!.dry_run), 0);
  ok("DY-N6-AUDIT");

  // DY-SM-02：已发送再确认 → 409 语义
  const again = await approveDraft(context, draftId);
  assert.equal(again.ok, false);
  assert.equal((again as { code: string }).code, "draft_not_pending");
  // DY-SM-04：rejected 再确认 → 同样拒绝
  const rejected = await approveDraft(context, "draft_seq2");
  assert.equal(rejected.ok, false);
  assert.equal((rejected as { code: string }).code, "draft_not_pending");
  ok("DY-SM-02");
  ok("DY-SM-04");

  // DY-SM-03：并发双击只能发一条（这条最接近真实事故：用户手抖点两下）
  const raceDraft: DouyinReplyDraftRow = {
    id: "draft_race",
    accountId: account.id,
    teamId,
    ruleId: rule.id,
    commentId: "c_race",
    videoItemId: "741000",
    draftText: "您好，已私信",
    status: "pending",
    draftSeq: 1,
    dryRunOk: false,
    approvedBy: "",
    approvedAt: null,
    sentAt: null,
    errorText: "",
    createdAt: new Date()
  };
  await repository.insertDraft(raceDraft);
  const before = readFileSync(argvLog, "utf8").trim().split("\n").length;
  const [raceA, raceB] = await Promise.all([
    approveDraft(context, "draft_race"),
    approveDraft(context, "draft_race")
  ]);
  const raceLog = readFileSync(argvLog, "utf8").trim().split("\n").slice(before);
  const raceSends = raceLog.filter((line) => line.includes("--yes"));
  assert.equal(
    raceSends.length,
    1,
    `并发确认只允许真正发送一次，实际发了 ${raceSends.length} 次（${JSON.stringify([raceA, raceB])}）`
  );
  assert.equal([raceA, raceB].filter((item) => item.ok).length, 1, "只应有一次成功");
  ok("DY-SM-03");

  // DY-REPO-10：日限只数 sent
  const sentToday = await repository.countSentToday(teamId, rule.id);
  assert.equal(sentToday, 2, "已发 2 条（draftId + draft_race）");
  // daily_limit：rule.dailyLimit = 2，第三条应被拦下且状态不变成 sent
  const limitedDraft: DouyinReplyDraftRow = { ...raceDraft, id: "draft_limited", commentId: "c_limit", status: "pending" };
  await repository.insertDraft(limitedDraft);
  const limited = await approveDraft(context, "draft_limited");
  assert.equal(limited.ok, false);
  assert.equal((limited as { code: string }).code, "daily_limit_reached");
  const limitedRow = await repository.getDraft(teamId, "draft_limited");
  assert.equal(limitedRow?.status, "pending", "被日限拦下的草稿应保持 pending 等明天，不能变 failed");
  ok("DY-REPO-10");
  ok("DY-SM-05-LIMIT");

  // DY-SM-07/08：dry-run 失败不发送、不扣日限
  // 先把日限抬高，否则会先撞上 daily_limit_reached，测不到 dry-run 分支。
  await repository.patchRule(teamId, rule.id, { dailyLimit: 10 });
  writeFileSync(
    fakeBin,
    `#!/usr/bin/env node\nconst a = process.argv.slice(2);\nrequire("node:fs").appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(a) + "\\n");\nif (a.includes("--dry-run")) { process.stderr.write("demo: 无权限"); process.exitCode = 3; } else { process.stdout.write("{}\\n"); }\n`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);
  resetDouyinBinaryCache();
  const failDraft: DouyinReplyDraftRow = { ...raceDraft, id: "draft_dryfail", commentId: "c_dryfail", status: "pending" };
  await repository.insertDraft(failDraft);
  const dryFailed = await approveDraft(context, "draft_dryfail");
  assert.equal(dryFailed.ok, false);
  assert.equal((dryFailed as { code: string }).code, "dry_run_failed");
  assert.equal((await repository.getDraft(teamId, "draft_dryfail"))?.status, "failed");
  assert.equal(await repository.countSentToday(teamId, rule.id), 2, "失败不许消耗日限");
  const failedCalls = readFileSync(argvLog, "utf8").trim().split("\n");
  assert.ok(
    (failedCalls[failedCalls.length - 1] || "").includes("--dry-run"),
    "dry-run 失败后不该再发生 --yes 调用"
  );
  ok("DY-SM-07");

  // ---------------------------------------------------------------------------
  // DY-JOB-01/03/04：发布执行器（假 CLI，重点验"失败可续不重传"）
  // ---------------------------------------------------------------------------
  const videoFile = join(tmp, "demo.mp4");
  writeFileSync(videoFile, "x".repeat(64));
  const publishScript = (publishExit: number) => `#!/usr/bin/env node
const a = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(a) + "\\n");
if (a[0] === "video" && a[1] === "upload") {
  process.stdout.write(JSON.stringify({ data: { video_id: "vid_1" } }));
} else if (a[0] === "video" && a[1] === "publish") {
  ${publishExit === 0 ? 'process.stdout.write(JSON.stringify({ data: { ok: true } }));' : `process.stderr.write("demo: 投稿被拒"); process.exitCode = ${publishExit};`}
} else if (a[0] === "video" && a[1] === "list") {
  process.stdout.write(JSON.stringify({ data: [] }));
} else {
  process.stdout.write("{}");
}
`;

  writeFileSync(fakeBin, publishScript(0), "utf8");
  chmodSync(fakeBin, 0o755);
  resetDouyinBinaryCache();

  const stages: Array<{ stage: string; progress: number }> = [];
  const published = await runPublish(
    context,
    { localPath: videoFile, title: "测试作品", topics: ["称重"] },
    {},
    async (update) => {
      stages.push({ stage: update.stage, progress: update.progress });
    }
  );
  assert.equal(published.published, true);
  assert.equal(published.videoId, "vid_1");
  assert.deepEqual(
    stages.map((item) => item.progress),
    [10, 55, 78, 92, 100],
    "进度必须覆盖上传→投稿→同步→完成五段"
  );
  assert.deepEqual(
    stages.map((item) => item.stage),
    ["uploading", "uploaded", "publishing", "syncing", "succeeded"]
  );
  ok("DY-JOB-01");
  ok("DY-JOB-04");

  // 已有 video_id：不许再传一次（这就是"失败可续"的全部意义）
  const beforeResume = readFileSync(argvLog, "utf8").trim().split("\n").length;
  const resumeStages: number[] = [];
  await runPublish(
    context,
    { localPath: videoFile, title: "测试作品" },
    { videoId: "vid_1" },
    async (update) => {
      resumeStages.push(update.progress);
    }
  );
  const resumeCalls = readFileSync(argvLog, "utf8").trim().split("\n").slice(beforeResume);
  assert.ok(!resumeCalls.some((line) => line.includes("upload")), "已有 video_id 时不许重传");
  assert.equal(resumeStages[0], 55, "续跑应直接从 uploaded 开始");
  ok("DY-JOB-03-RESUME");

  // 投稿失败 → 抛错；随后用已拿到的 video_id 续跑能成功（模拟用户点重试）
  writeFileSync(fakeBin, publishScript(4), "utf8");
  chmodSync(fakeBin, 0o755);
  resetDouyinBinaryCache();
  await assert.rejects(() => runPublish(context, { localPath: videoFile, title: "测试作品" }, {}, async () => {}));
  writeFileSync(fakeBin, publishScript(0), "utf8");
  chmodSync(fakeBin, 0o755);
  resetDouyinBinaryCache();
  const retried = await runPublish(
    context,
    { localPath: videoFile, title: "测试作品" },
    { videoId: "vid_1" },
    async () => {}
  );
  assert.equal(retried.published, true, "重试应成功");
  ok("DY-JOB-03");

  // ---------------------------------------------------------------------------
  // DY-SM-09..13：任务状态机
  // ---------------------------------------------------------------------------
  const job = (id: string, createdAt: Date): DouyinJobRow => ({
    id,
    accountId: account.id,
    teamId,
    kind: "publish",
    status: "pending",
    stage: "queued",
    progress: 0,
    payloadJson: "{}",
    resultJson: "",
    errorText: "",
    createdBy: "u_admin",
    createdAt,
    updatedAt: createdAt
  });
  await repository.insertJob(job("job_1", new Date(Date.now() - 2000)));
  await repository.insertJob(job("job_2", new Date(Date.now() - 1000)));

  // DY-SM-09：认领顺序（先建先跑）
  const claimed1 = await repository.claimNextJob();
  assert.equal(claimed1?.id, "job_1", "应按 created_at 升序认领");
  assert.equal(claimed1?.status, "running");
  ok("DY-SM-09");

  // DY-REPO-08：并发认领只有一个拿到
  const [claimA, claimB] = await Promise.all([repository.claimNextJob(), repository.claimNextJob()]);
  const got = [claimA, claimB].filter(Boolean);
  assert.equal(got.length, 1, `并发认领只允许一个成功，实际 ${got.length} 个`);
  assert.equal(got[0]?.id, "job_2");
  assert.equal(await repository.claimNextJob(), null, "没有 pending 任务时应返回 null");
  ok("DY-REPO-08");

  // DY-SM-11：已成功的任务不再被认领；recover 逻辑靠状态，不靠猜
  await repository.patchJob("job_1", { status: "succeeded", progress: 100 });
  const running = await repository.listRunningJobs(teamId);
  assert.deepEqual(running.map((row) => row.id), ["job_2"], "running 列表应只剩 job_2");
  ok("DY-SM-11");

  // DY-SM-10：重启后 running 任务仍可被找到（不自动当成功）
  const job2 = await repository.getJob(teamId, "job_2");
  assert.equal(job2?.status, "running", "进程重启不改变状态，人工/runner 才能决定续跑");
  ok("DY-SM-10");

  // 监控快照要把上面这些数都算对
  const snapshot = await repository.monitorSnapshot(teamId);
  assert.equal(snapshot.counts.videos, 2);
  assert.equal(snapshot.counts.sentToday, 2);
  assert.ok(snapshot.counts.pendingDrafts >= 1, "还有 pending 草稿（含被日限拦下的那条）");
  assert.equal(snapshot.authStatus, "unknown");
  ok("DY-REPO-SNAPSHOT");

  console.log(JSON.stringify({ ok: true, checked: "douyin-repository", cases: checked.length, list: checked }, null, 2));
} finally {
  delete process.env.DOUYIN_CLI_BIN;
  resetDouyinBinaryCache();
  await pool?.end().catch(() => undefined);
  await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``).catch(() => undefined);
  await admin.end().catch(() => undefined);
  rmSync(tmp, { recursive: true, force: true });
}
