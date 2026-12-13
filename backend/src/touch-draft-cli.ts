/**
 * 线索触达文案 CLI（touch:draft）。
 *
 * 干一件事：把「询盘原文 + AI 背调 + 账户里保存的模板 + 这次给的提示词」喂给模型，
 * 给每条线索单独写一条首触文案，而不是所有人共用一份模板。
 *
 * 为什么单独做成命令行：
 * - 写法要反复试（语气、切入点、长度），在终端里改提示词比在弹窗里点更顺手；
 * - 生成与发送分开：先看稿，满意了再写回任务，避免半成品直接发到客户手机上。
 *
 * 用法：
 *   npm run touch:draft -- --leads lead_1,lead_2
 *   npm run touch:draft -- --limit 20 --channel email
 *   npm run touch:draft -- --task ltt_xxx --apply      # 写回任务里还没发的明细
 *   npm run touch:draft -- --prompt "这次主推 IM2000B 水分仪，强调交期 25 天"
 *   npm run touch:draft -- --dry                       # 只看会喂给模型的输入
 *
 * 约定：
 * - 没给 --leads 时，默认取最近创建、还没转客户、也还没被触达过的线索（可用 --include-touched 放开）；
 * - 模板默认用弹窗里「保存模板」存下的那份，没有就用后端默认话术；
 * - 提示词优先级：--prompt > --prompt-file > 账号里保存的 prompt > 内置要求；
 * - 模型漏写的线索自动回落到模板渲染，不会出现「这条没稿」的空洞。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createMysqlStore } from "./mysql-store.js";
import { getStore, setStore } from "./store.js";
import { publicUser } from "./auth.js";
import { companyProfileForTeam } from "./server-core/shared-settings.js";
import {
  LEAD_TOUCH_DEFAULT_TEMPLATE,
  getLeadTouchRepository,
  renderTouchTemplate,
  touchTemplateVars
} from "./lead-touch.js";
import { buildTouchDraftInputs, buildTouchDraftPrompt, generateTouchDrafts, type TouchDraft } from "./touch-draft.js";
import { readJsonSetting } from "./json-settings.js";
import type { Lead, SessionUser } from "./types.js";

interface CliOptions {
  leads: string[];
  limit: number;
  taskId: string;
  apply: boolean;
  prompt: string;
  promptFile: string;
  templateFile: string;
  out: string;
  channel: "whatsapp" | "email";
  owner: string;
  model: string;
  includeTouched: boolean;
  json: boolean;
  dry: boolean;
  help: boolean;
}

const USAGE = `线索触达文案 CLI

用法：npm run touch:draft -- [选项]

  --leads id1,id2       指定线索 ID（默认：最近未转客户、未触达的线索）
  --limit N             最多几条（默认 10）
  --task ltt_xxx        任务 ID；配合 --apply 把稿子写回还没发的明细
  --apply               写回任务（必须先有 --task），写完任务照旧按节奏发
  --prompt "..."        定制要求，例如「主推 IM2000B，强调 25 天交期」
  --prompt-file path    从文件读定制要求（适合长提示词）
  --template-file path  临时换一份模板（覆盖账号里保存的那份）
  --channel whatsapp|email  决定字数与是否要 subject（默认 whatsapp）
  --owner id|email      用哪个账号的 AI 配置与模板（默认管理员）
  --model id|name       指定用哪个模型（默认按「AI 模型配置」顺序，失败自动换下一个）
  --include-touched     连已触达过的线索也算进来
  --out path.json       另存一份结果（默认 backend/data/touch-drafts/）
  --json                只输出 JSON，方便管道处理
  --dry                 只打印将喂给模型的输入，不调模型
  -h, --help            看这段说明
`;

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    leads: [],
    limit: 10,
    taskId: "",
    apply: false,
    prompt: "",
    promptFile: "",
    templateFile: "",
    out: "",
    channel: "whatsapp",
    owner: "",
    model: "",
    includeTouched: false,
    json: false,
    dry: false,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    const take = (inline?: string) => (inline !== undefined ? inline : (argv[++index] || ""));
    const equal = token.indexOf("=");
    const key = equal >= 0 ? token.slice(0, equal) : token;
    const inline = equal >= 0 ? token.slice(equal + 1) : undefined;
    switch (key) {
      case "--leads": options.leads = take(inline).split(",").map((id) => id.trim()).filter(Boolean); break;
      case "--limit": options.limit = Math.max(1, Math.min(100, Number(take(inline)) || 10)); break;
      case "--task": options.taskId = take(inline); break;
      case "--apply": options.apply = true; break;
      case "--prompt": options.prompt = take(inline); break;
      case "--prompt-file": options.promptFile = take(inline); break;
      case "--template-file": options.templateFile = take(inline); break;
      case "--out": options.out = take(inline); break;
      case "--channel": options.channel = take(inline) === "email" ? "email" : "whatsapp"; break;
      case "--owner": options.owner = take(inline); break;
      case "--model": options.model = take(inline); break;
      case "--include-touched": options.includeTouched = true; break;
      case "--json": options.json = true; break;
      case "--dry": options.dry = true; break;
      case "-h":
      case "--help": options.help = true; break;
      default:
        if (key.startsWith("--")) throw new Error(`不认识的参数：${key}（--help 看用法）`);
    }
  }
  return options;
}

function readTextFile(path: string, label: string): string {
  const absolute = resolve(path);
  try {
    return readFileSync(absolute, "utf8").trim();
  } catch {
    throw new Error(`读不到${label}：${absolute}`);
  }
}

async function pickLeads(options: CliOptions, owner: SessionUser): Promise<Lead[]> {
  const store = getStore();
  let leads = store.leads.filter((lead) => !lead.deletedAt && !lead.convertedCustomerId && lead.teamId === owner.teamId);

  if (options.leads.length) {
    const wanted = new Set(options.leads);
    const found = leads.filter((lead) => wanted.has(lead.id));
    const missing = options.leads.filter((id) => !found.some((lead) => lead.id === id));
    if (missing.length) console.warn(`⚠️ 库里找不到这些线索（已删除 / 已转客户 / ID 写错）：${missing.join(", ")}`);
    return found;
  }

  leads = leads.sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
  if (!options.includeTouched) {
    const repository = getLeadTouchRepository();
    if (repository) {
      // 只查前 200 条，避免 IN 列表过长；够覆盖默认 --limit 的范围
      const sample = leads.slice(0, 200).map((lead) => lead.id);
      const summary = await repository.summaryForLeads(sample).catch(() => new Map());
      leads = leads.filter((lead) => !summary.get(lead.id)?.count);
    }
  }
  return leads.slice(0, options.limit);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const store = await createMysqlStore({ processRole: "api" });
  setStore(store);
  try {
    await runDraftPipeline(options);
  } finally {
    // 短命进程：连接池不主动关，node 会一直挂着等回收，命令行看起来像卡死
    await Promise.resolve(store.close?.()).catch(() => {});
  }
}

async function runDraftPipeline(options: CliOptions) {
  const store = getStore();

  const owner = options.owner
    ? store.users.find((user) => user.id === options.owner || user.email === options.owner)
    : store.users.find((user) => user.role === "admin") || store.users[0];
  if (!owner) throw new Error("库里没有可用账号，无法读取 AI 配置");
  const session = publicUser(owner);

  const leads = await pickLeads(options, session);
  if (!leads.length) {
    console.log("没有可写稿的线索。用 --leads 指定，或加 --include-touched。");
    return;
  }

  const saved = await readJsonSetting<{ template?: string; emailSubject?: string; prompt?: string }>(
    `lead-touch.template:${owner.id}`,
    {}
  );
  const template = options.templateFile
    ? readTextFile(options.templateFile, "模板文件")
    : (saved.template || LEAD_TOUCH_DEFAULT_TEMPLATE);
  const customPrompt = options.prompt
    || (options.promptFile ? readTextFile(options.promptFile, "提示词文件") : "")
    || saved.prompt
    || "";
  // 每条线索的输入：询盘原文 + 背调结论 + 模板渲染样例（给模型参照语气和长度）
  const inputs = await buildTouchDraftInputs(session, leads, template);
  const profile = companyProfileForTeam(owner.teamId);

  if (options.dry) {
    console.log(buildTouchDraftPrompt(options.channel, customPrompt, profile.productSummary || "", template, inputs));
    console.log(`\n（--dry：以上是 ${leads.length} 条线索的模型输入，未调用模型）`);
    return;
  }

  const generated = await generateTouchDrafts({
    session,
    leads,
    channel: options.channel,
    template,
    prompt: customPrompt,
    model: options.model,
    onProgress: (message) => {
      // 失败换模型的提示带 ⚠️，正常进度带 🤖，命令行上一眼能分清
      if (message.includes("调不通")) console.warn(`⚠️  ${message}`);
      else console.log(`🤖 ${message}`);
    }
  });
  const drafts: TouchDraft[] = generated.drafts;
  const answer = { model: generated.model };

  const outPath = options.out
    ? resolve(options.out)
    : resolve(import.meta.dirname, "..", "data", "touch-drafts", `draft-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), model: answer.model, channel: options.channel, template, customPrompt, drafts }, null, 2),
    "utf8"
  );

  if (options.json) {
    console.log(JSON.stringify(drafts, null, 2));
  } else {
    drafts.forEach((draft, index) => {
      console.log(`\n── ${String(index + 1).padStart(2, "0")} ${draft.company || draft.leadId}（${draft.country || "—"}）${draft.source === "template" ? " · 模板兜底" : ""}`);
      if (options.channel === "email") console.log(`主题：${draft.subject}`);
      console.log(draft.message);
    });
    const aiCount = drafts.filter((draft) => draft.source === "ai").length;
    console.log(`\n共 ${drafts.length} 条：AI 写 ${aiCount} 条，模板兜底 ${drafts.length - aiCount} 条`);
    if (generated.warning) console.warn(`⚠ ${generated.warning}`);
    console.log(`稿子已存：${outPath}`);
  }

  if (options.apply) {
    if (!options.taskId) throw new Error("--apply 需要同时给 --task <任务ID>（先建任务，再把稿子写回去）");
    const repository = getLeadTouchRepository();
    if (!repository) throw new Error("当前不是 MySQL 档位，写不回任务");
    let applied = 0;
    for (const draft of drafts) {
      applied += await repository.updatePendingText(options.taskId, draft.leadId, draft.message);
    }
    console.log(`\n✅ 已写回任务 ${options.taskId} 的 ${applied} 条待发明细（发送时优先用这份稿，没写的才按模板渲染）`);
  } else {
    console.log("\n（只出稿不发。要写回任务：加 --task <任务ID> --apply）");
  }
}

main().catch((error: unknown) => {
  console.error(`\n❌ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
