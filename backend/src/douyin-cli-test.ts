/**
 * 抖音 CLI 执行器单测（不需要真实 douyin-open-cli）
 *
 * 用 DOUYIN_CLI_BIN 指向一个临时假脚本，覆盖四种失败形态与串行语义。
 * 这些是外发链路的底层，出错的表现是"评论发重了"或"发布卡住"，
 * 靠手工点很难复现，所以必须有确定性单测。
 */
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DouyinCliFailure,
  assertPublishablePath,
  douyinCliQueueDepth,
  douyinFailureStatus,
  isDouyinModuleEnabled,
  resetDouyinBinaryCache,
  resolveDouyinBinary,
  runDouyinCli
} from "./douyin/douyin-cli.js";
import { scoreCommentIntent } from "./douyin/douyin-job-runner.js";
import { extractList, mapCliVideo, ruleMatches, renderTemplate } from "./douyin/douyin-service.js";
import type { DouyinCommentRow, DouyinReplyRuleRow } from "./douyin/douyin-types.js";

const dir = mkdtempSync(join(tmpdir(), "douyin-cli-test-"));
const fakeBin = join(dir, "douyin-open-cli");

// 临时目录落在 /var/folders 下，默认不在上传白名单（用户目录 / 外接盘 / 专用目录）里，
// 所以显式把它登记成"专用上传目录"，顺带覆盖这条白名单本身。
// 必须经 realpathSync —— macOS 的 /var 是指向 /private/var 的软链，
// assertPublishablePath 内部也做了解析，两边形态必须一致否则前缀比对必然失败。
const uploadRoot = realpathSync(dir);
process.env.GOODJOB_DOUYIN_UPLOAD_DIR = uploadRoot;

// 假 CLI：按第一个参数决定行为（分支必须互斥，末尾不能有兜底 exit，
// 否则 hang / slow 会被立刻 exit(0)，超时用例就测不到）
const script = `#!/usr/bin/env node
const mode = process.argv[2] || "json";
if (mode === "json") {
  process.stdout.write(JSON.stringify({ data: [{ item_id: "a1" }, { item_id: "a2" }, { item_id: "a3" }] }));
} else if (mode === "text") {
  process.stdout.write("not-json-at-all");
} else if (mode === "fail") {
  process.stderr.write("boom");
  process.exitCode = 2;
} else if (mode === "expired") {
  process.stderr.write("401 授权已过期");
  process.exitCode = 1;
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
} else if (mode === "slow") {
  setTimeout(() => { process.stdout.write("{}"); }, 120);
} else if (mode === "args") {
  // 原样回显 argv（不含 node 与脚本自身路径），用于验证话术不被拆词/不被 shell 展开
  process.stdout.write(JSON.stringify(process.argv.slice(2)));
} else if (mode === "env") {
  // 只回显"像密钥的"变量名，不输出值本身
  const names = Object.keys(process.env).filter((k) => /TOKEN|SECRET|PASSWORD|API_KEY|COOKIE/i.test(k));
  process.stdout.write(JSON.stringify(names));
}
`;
writeFileSync(fakeBin, script, "utf8");
chmodSync(fakeBin, 0o755);

process.env.DOUYIN_CLI_BIN = fakeBin;
process.env.DOUYIN_CLI_ENABLED = "1";
resetDouyinBinaryCache();

async function expectFailure(args: string[], code: string, options: Record<string, unknown> = {}) {
  await assert.rejects(
    () => runDouyinCli(args, options),
    (error: unknown) => {
      assert.ok(error instanceof DouyinCliFailure, `应抛 DouyinCliFailure，实际 ${String(error)}`);
      assert.equal(error.code, code);
      return true;
    }
  );
}

// 1) 定位
assert.equal(resolveDouyinBinary(), fakeBin, "DOUYIN_CLI_BIN 应被优先采用");

// 2) 正常 JSON
const ok = (await runDouyinCli(["json"])) as { data: Array<{ item_id: string }> };
assert.equal(ok.data.length, 3);

// 3) 非 JSON → cli_bad_json，且原文带出来便于排查
await assert.rejects(
  () => runDouyinCli(["text"]),
  (error: unknown) => {
    assert.ok(error instanceof DouyinCliFailure);
    assert.equal(error.code, "cli_bad_json");
    assert.match(error.stdout, /not-json-at-all/u);
    return true;
  }
);

// 4) 退出码非 0 → cli_failed；401/授权 → auth_expired
await expectFailure(["fail"], "cli_failed");
await expectFailure(["expired"], "auth_expired");

// 5) 超时：必须抛 cli_timeout（进程要真的被杀掉，不能挂着）
await expectFailure(["hang"], "cli_timeout", { timeoutMs: 300 });

// 6) 空输出 → undefined（不是空对象，也不是报错）
assert.equal(await runDouyinCli(["empty"]), undefined);

// 7) 串行：三个并发调用的总耗时 ≥ 单次耗时 × 3 的 8 成（留出调度抖动）
const single = Date.now();
await runDouyinCli(["slow"]);
const singleCost = Date.now() - single;
const batchStart = Date.now();
await Promise.all([runDouyinCli(["slow"]), runDouyinCli(["slow"]), runDouyinCli(["slow"])]);
const batchCost = Date.now() - batchStart;
assert.ok(
  batchCost >= singleCost * 2.4,
  `队列未生效：单次 ${singleCost}ms，三次并发仅 ${batchCost}ms（应接近三倍）`
);

// 8) 功能开关
process.env.DOUYIN_CLI_ENABLED = "0";
assert.equal(isDouyinModuleEnabled(), false);
await expectFailure(["json"], "module_disabled");
process.env.DOUYIN_CLI_ENABLED = "1";

// 9) 错误码 → HTTP 状态映射
assert.equal(douyinFailureStatus(new DouyinCliFailure("cli_not_installed", "x")).status, 503);
assert.equal(douyinFailureStatus(new DouyinCliFailure("auth_expired", "x")).status, 401);
assert.equal(douyinFailureStatus(new DouyinCliFailure("cli_timeout", "x")).status, 504);
assert.equal(douyinFailureStatus(new Error("x")).status, 500);

// 10) 本地文件白名单：扩展名与存在性
assert.throws(() => assertPublishablePath("/nonexistent/demo.mp4"), /不存在|不可读/u);
const txtPath = join(dir, "note.txt");
writeFileSync(txtPath, "hello");
assert.throws(() => assertPublishablePath(txtPath), /mp4|mov|m4v/u);
const emptyVideo = join(dir, "empty.mp4");
writeFileSync(emptyVideo, "");
assert.throws(() => assertPublishablePath(emptyVideo), /空的/u);
const goodVideo = join(dir, "ok.mp4");
writeFileSync(goodVideo, "x".repeat(64));
assert.equal(assertPublishablePath(goodVideo), realpathSync(goodVideo));
// 白名单之外的真文件必须被拦住（否则任何登录用户都能让服务端读本机任意 .mp4）
const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), "douyin-cli-outside-")));
const outsideVideo = join(outsideDir, "leak.mp4");
writeFileSync(outsideVideo, "x");
assert.throws(() => assertPublishablePath(outsideVideo), /允许的目录/u);
process.env.GOODJOB_DOUYIN_UPLOAD_DIR = outsideDir;
assert.equal(assertPublishablePath(outsideVideo), realpathSync(outsideVideo), "登记为上传目录后应放行");
process.env.GOODJOB_DOUYIN_UPLOAD_DIR = uploadRoot;
rmSync(outsideDir, { recursive: true, force: true });

// 11) 意图打分是确定性的（同一句话永远同一分，用户才敢拿它做筛选）
assert.deepEqual(scoreCommentIntent("这个多少钱？能报价吗"), { score: 92, label: "purchase" });
assert.deepEqual(scoreCommentIntent("这个多少钱"), { score: 78, label: "purchase" });
assert.deepEqual(scoreCommentIntent("怎么安装，能不能教我"), { score: 62, label: "question" });
assert.equal(scoreCommentIntent("").label, "irrelevant");
assert.equal(scoreCommentIntent("我们也是厂家").label, "competitor");

// 12) CLI 返回结构宽容提取（三种常见包装 + 直接数组）
assert.equal(extractList({ data: [{ a: 1 }] }, ["data"]).length, 1);
assert.equal(extractList({ data: { list: [{ a: 1 }, { a: 2 }] } }, ["data", "list"]).length, 2);
assert.equal(extractList([{ a: 1 }], ["data"]).length, 1);
assert.equal(extractList({ weird: 1 }, ["data"]).length, 0);

// 13) 作品字段多别名兜底 + 时间戳单位
const mapped = mapCliVideo({
  aweme_id: "7412",
  desc: "标题",
  create_time: 1_700_000_000,
  statistics: { digg_count: 12, comment_count: 3, share_count: 1, collect_count: 2 }
});
assert.ok(mapped);
assert.equal(mapped.itemId, "7412");
assert.equal(mapped.title, "标题");
assert.equal(mapped.diggCount, 12);
assert.equal(mapped.collectCount, 2);
// 秒级时间戳要转成 2023 年，不能当成 1970
assert.equal(mapped.publishedAt?.getUTCFullYear(), 2023);
// 播放量永远不来自同步
assert.equal(mapped.playCount, null);

// 14) 规则匹配
const rule: DouyinReplyRuleRow = {
  id: "r1", accountId: "a", teamId: "t", name: "问价", enabled: true, matchType: "keyword",
  matchValue: "多少钱,报价", template: "{昵称} 您好", mode: "draft", dailyLimit: 20, lastRunAt: null, createdAt: new Date()
};
const comment = {
  commentId: "c1", authorName: "小王", text: "这个多少钱啊"
} as DouyinCommentRow;
assert.equal(ruleMatches(rule, comment), true);
assert.equal(ruleMatches({ ...rule, enabled: false }, comment), false);
assert.equal(ruleMatches({ ...rule, matchType: "regex", matchValue: "^这个" }, comment), true);
// 写坏的正则只当不匹配，不能让整批出稿失败
assert.equal(ruleMatches({ ...rule, matchType: "regex", matchValue: "([" }, comment), false);
assert.equal(renderTemplate("{昵称} 您好，已私信", comment), "小王 您好，已私信");

// 15) 子进程环境不携带密钥（DY-CLI-20）
// 反面：如果直接把 ...process.env 塞给 spawn，DB 口令与各类 TOKEN 都会出现在子进程里，
// 一旦 CLI 把它写进自己的日志，密钥就落到了另一个产品的地盘上。
const leaked = (await runDouyinCli(["env"])) as unknown as string[];
assert.ok(Array.isArray(leaked), "env 用例应返回数组");
assert.deepEqual(leaked, [], `子进程不应看到密钥类变量，实际带了：${JSON.stringify(leaked)}`);

// 16) 话术含空格 / 引号 / shell 元字符时原样传递（DY-CLI-21）
// spawn 传数组、不过 shell：否则含引号的话术会把命令拼坏，含 $(...) 的会被执行。
const tricky = `王工您好，"这个" 报价 $99.9 ；$(whoami) \`id\` | & > <`;
const echoed = (await runDouyinCli(["args", tricky])) as unknown as string[];
assert.deepEqual(echoed, ["args", tricky], "argv 必须原样到达子进程");
assert.ok(!echoed.includes("root"), "不允许发生命令替换");

// 17) 路径穿越：真实文件但用 .. 爬到白名单外（DY-CLI-22）
const travDir = mkdtempSync(join(tmpdir(), "douyin-cli-trav-"));
const travTarget = join(travDir, "target.mp4");
writeFileSync(travTarget, "x".repeat(32));
const traversal = join(uploadRoot, "..", `traversal-${process.pid}.mp4`);
writeFileSync(traversal, "x".repeat(32));
assert.throws(() => assertPublishablePath(traversal), /允许的目录内/u, ".. 穿越必须被拦");

// 18) 软链接指向白名单外（DY-CLI-23）
// realpath 必须先解析再判：否则在允许目录里放个软链就能读到任意文件。
const linkPath = join(uploadRoot, "link.mp4");
symlinkSync(travTarget, linkPath);
assert.throws(() => assertPublishablePath(linkPath), /允许的目录内/u, "软链接必须按真实路径判");
rmSync(linkPath, { force: true });
rmSync(traversal, { force: true });
rmSync(travDir, { recursive: true, force: true });

// 19) 队列深度可观测（DY-CLI-24）
assert.equal(douyinCliQueueDepth(), 0, "空闲时队列深度应为 0");
const pending = [
  runDouyinCli(["slow"]),
  runDouyinCli(["slow"]),
  runDouyinCli(["slow"])
];
await new Promise((resolve) => setTimeout(resolve, 30));
assert.ok(douyinCliQueueDepth() >= 1, `并发时队列深度应 > 0，实际 ${douyinCliQueueDepth()}`);
await Promise.all(pending);
assert.equal(douyinCliQueueDepth(), 0, "全部结束后队列应归零");

// 20) 超时之后队列不卡死（DY-CLI-25）
// 最容易漏的一条：进程被杀但队列的锁没释放，此后所有 CLI 调用永久排队 → 整个模块静默瘫痪。
await expectFailure(["hang"], "cli_timeout", { timeoutMs: 300 });
const afterTimeout = (await runDouyinCli(["json"])) as { data: unknown[] };
assert.equal(afterTimeout.data.length, 3, "超时之后的下一次调用必须能正常返回");

rmSync(dir, { recursive: true, force: true });
delete process.env.DOUYIN_CLI_BIN;
delete process.env.GOODJOB_DOUYIN_UPLOAD_DIR;
resetDouyinBinaryCache();

console.log(JSON.stringify({ ok: true, checked: "douyin-cli", cases: 20 }, null, 2));
