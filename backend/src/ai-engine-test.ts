/**
 * AI 执行引擎（背调 / 开发信来源）回归测试。
 *
 * 覆盖 2026-10-06 需求：「背调」与「开发信」都要能选来源（CRM / AI API / 本机 CLI），
 * 并且 CRM 只做稳定框架——准备事实、冻结提示词、留档结果、做质量自检。
 *
 * 重点防回归：
 *   1. CLI 输出里夹带说明/围栏时，必须仍能抠出 JSON（本机 CLI 实测会加解释性文字）；
 *   2. 引擎补充的来源必须是可点击的 http(s)，且要标记来源，不能和 CRM 证据混为一谈；
 *   3. 引擎输出不规范（缺字段、类型错）时只能丢弃该字段，绝不能让整次背调失败；
 *   4. 超时上限必须与 Runner 任务上限（24 小时）一致，且不允许低于 1 分钟。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ENGINE_CLI_SKILLS,
  applyResearchEnginePatch,
  buildAcquisitionCliPrompt,
  buildEmailCliPrompt,
  acquisitionContactRole,
  acquisitionExtractedContacts,
  acquisitionPrimaryContact,
  buildResearchCliPrompt,
  buildTenderDailyCliPrompt,
  engineSkillDirective,
  extractAcquisitionFindings,
  extractEngineJson,
  normalizeAcquisitionCompanies,
  normalizeAcquisitionSocialUrl,
  normalizeEmailPatch,
  normalizeResearchPatch,
  scoreAcquisitionContact,
  type EngineResearchSkeleton,
  acquisitionContactRoles,
  acquisitionBuyingRoles,
  acquisitionContactLimit,
  ACQUISITION_CONTACT_LIMIT_MAX,
  parseAcquisitionContactPhones,
} from "./ai-engine-prompts.js";
import { mergeProspectContactEvidence } from "./prospect-contact-enrichment.js";
import {
  AI_ENGINE_CLI_TIMEOUT_DEFAULT,
  AI_ENGINE_CLI_TIMEOUT_MAX,
  AI_ENGINE_CLI_TIMEOUT_MIN,
  AI_ENGINE_CLI_EFFORTS,
  AI_ENGINE_CLI_MODELS,
  AI_ENGINE_CLI_MODEL_DEFAULT,
  AI_ENGINE_CLI_MODEL_IDS,
  aiEngineAdapterLabel,
  aiEngineSourceLabel,
  clampAiEngineTimeout,
  defaultTeamAiEngineSettings,
  EMAIL_ENGINE_SOURCES,
  RESEARCH_ENGINE_SOURCES,
  resolveEngineSource,
  sanitizeTeamAiEngineSettings
} from "./ai-engine-settings.js";
import { EngineUnavailableError, applyCliProfileToPrompt, pickEngineRunner } from "./ai-engine-service.js";

const checked: string[] = [];
function check(condition: boolean, message: string) {
  assert.ok(condition, message);
  checked.push(message);
}

function skeleton(): EngineResearchSkeleton {
  return {
    score: 52,
    verdict: "建议核实后推进",
    summary: "CRM 骨架结论",
    scoreReason: "",
    nextAction: "先补齐联系方式",
    crmOnly: true,
    facts: [{ label: "主体", value: "Acme Trading LLC" }],
    opportunities: [],
    talkTracks: [],
    risks: [{ level: "medium", title: "联系方式", detail: "尚无可直接触达的联系方式" }],
    sources: [{ title: "企业官网", url: "https://acme.example", observedAt: "2026-10-01T00:00:00.000Z" }]
  };
}

async function main() {
  // ── 1. 来源设置 ────────────────────────────────────────────
  const defaults = defaultTeamAiEngineSettings("team_1");
  check(defaults.researchSource === "ai" && defaults.emailSource === "ai", "默认来源必须是 ai，保持既有行为不变");
  check(defaults.cliAdapter === "workbuddy", "默认 CLI 适配器必须是 WorkBuddy");
  check(defaults.cliTimeoutSeconds === AI_ENGINE_CLI_TIMEOUT_DEFAULT, "默认超时必须等于常量默认值");

  check(RESEARCH_ENGINE_SOURCES.join(",") === "crm,ai,cli", "背调来源集合必须固定为 crm/ai/cli");
  check(EMAIL_ENGINE_SOURCES.join(",") === "template,ai,cli", "开发信来源集合必须固定为 template/ai/cli");
  check(aiEngineSourceLabel("cli") === "本机 CLI", "来源标签必须可读");
  check(aiEngineAdapterLabel("codex") === "Codex CLI" && aiEngineAdapterLabel("workbuddy") === "WorkBuddy CLI", "适配器标签必须区分 WorkBuddy / Codex");

  const dirty = sanitizeTeamAiEngineSettings("team_1", {
    researchSource: "gpt",
    emailSource: "cli",
    cliAdapter: "gemini",
    cliWorkspace: "   /srv/goodjob/workspace   ",
    cliTimeoutSeconds: 999_999,
    runnerId: " lrr_x ",
    updatedBy: "u_admin"
  }, defaults);
  check(dirty.researchSource === "ai", "非法来源必须回落到默认值，不能写进设置");
  check(dirty.emailSource === "cli", "合法来源必须保留");
  check(dirty.cliAdapter === "workbuddy", "非法适配器必须回落到 WorkBuddy");
  check(dirty.cliWorkspace === "/srv/goodjob/workspace", "工作目录必须 trim");
  check(dirty.cliTimeoutSeconds === AI_ENGINE_CLI_TIMEOUT_MAX, "超时必须被钳到 24 小时上限");
  check(dirty.runnerId === "lrr_x", "Runner 指定必须保留");
  check(clampAiEngineTimeout(0) === AI_ENGINE_CLI_TIMEOUT_MIN, "超时下限必须是 60 秒");
  check(clampAiEngineTimeout(Number.NaN) === AI_ENGINE_CLI_TIMEOUT_DEFAULT, "非法超时必须回落到默认值");

  check(resolveEngineSource(undefined, "cli", RESEARCH_ENGINE_SOURCES) === "cli", "未指定来源时必须用团队默认值");
  check(resolveEngineSource("crm", "cli", RESEARCH_ENGINE_SOURCES) === "crm", "显式来源必须优先于默认值");
  check(resolveEngineSource("bogus", "cli", RESEARCH_ENGINE_SOURCES) === "cli", "非法显式来源必须回落到默认值");

  // ── 1b. CLI 模型 / 思考档位（2026-10-10：用户反馈「走 CLI 后变傻」）──────────
  check(defaults.cliModel === AI_ENGINE_CLI_MODEL_DEFAULT && AI_ENGINE_CLI_MODEL_DEFAULT === "deepseek-v4.1-flash",
    "出厂默认模型必须显式指定为 deepseek-v4.1-flash，不能留空交给 CLI 那档随账号变化的默认");
  check(defaults.cliEffort === "", "思考档位默认仍留空 = 跟随 CLI 默认（用户只指定了模型）");
  check(AI_ENGINE_CLI_MODEL_IDS.has(AI_ENGINE_CLI_MODEL_DEFAULT),
    "出厂默认模型必须落在白名单内，否则会被 sanitize 回落成空串");
  check(AI_ENGINE_CLI_MODEL_IDS.has("fast-model") && AI_ENGINE_CLI_MODEL_IDS.has("deep-model"), "模型白名单必须包含 CLI 的通用别名");
  check(AI_ENGINE_CLI_MODEL_IDS.size === AI_ENGINE_CLI_MODELS.length, "模型清单不能有重复 id");
  check(AI_ENGINE_CLI_EFFORTS.includes("low") && AI_ENGINE_CLI_EFFORTS.includes("max"), "档位白名单必须覆盖 Runner 的 EFFORT_LEVELS");

  const modelOk = sanitizeTeamAiEngineSettings("team_1", { cliModel: " deep-model ", cliEffort: "HIGH" }, defaults);
  check(modelOk.cliModel === "deep-model", "合法模型必须保留并 trim");
  check(modelOk.cliEffort === "high", "档位必须小写归一");
  const modelBad = sanitizeTeamAiEngineSettings("team_1", { cliModel: "gpt-9", cliEffort: "turbo" }, { ...defaults, cliModel: "glm-5.3", cliEffort: "medium" });
  check(modelBad.cliModel === "glm-5.3", "非法模型必须回落到上一次的值，而不是写进一个永远不生效的设置");
  check(modelBad.cliEffort === "medium", "非法档位必须回落到上一次的值");
  const modelCleared = sanitizeTeamAiEngineSettings("team_1", { cliModel: "", cliEffort: "" }, { ...defaults, cliModel: "deep-model", cliEffort: "high" });
  check(modelCleared.cliModel === "" && modelCleared.cliEffort === "", "空串是合法值，表示回到「跟随 CLI 默认」");

  const noPatch = applyCliProfileToPrompt("你是助手", {});
  check(noPatch === "你是助手", "没有模型/档位时不能产生多余标记");
  const patched = applyCliProfileToPrompt("你是助手", { model: "deep-model", effort: "high" });
  check(patched.startsWith('[[gj-cli-options {"model":"deep-model","effort":"high"}]]\n'), "标记必须写在首行且 JSON 合法");
  check(patched.endsWith("你是助手"), "正文必须完整保留在标记之后");
  const merged = applyCliProfileToPrompt(
    '[[gj-cli-options {"effort":"low","maxTurns":6,"disallowedTools":["Glob","Grep"]}]]\n你是录入助手',
    { model: "deep-model", effort: "high" }
  );
  check(merged.includes('"maxTurns":6'), "合并时必须保留 maxTurns 这类硬约束");
  check(merged.includes('"disallowedTools":["Glob","Grep"]'), "合并时必须保留 disallowedTools");
  check(merged.includes('"model":"deep-model"') && merged.includes('"effort":"high"'), "模型与档位必须覆盖旧值");
  check(merged.endsWith("你是录入助手"), "合并后正文不能被吞掉");
  const brokenHeader = applyCliProfileToPrompt("[[gj-cli-options {坏掉的 JSON}]]\n正文", { model: "glm-5.3" });
  check(brokenHeader.startsWith('[[gj-cli-options {"model":"glm-5.3"}]]\n'), "坏标记要能重建成干净的一份");
  check(brokenHeader.endsWith("正文"), "坏标记场景下正文同样不能丢");

  // ── 2. 背调提示词 ──────────────────────────────────────────
  const researchPrompt = buildResearchCliPrompt({
    entityType: "customer",
    company: "Acme Trading LLC",
    country: "United States",
    business: "industrial weighing equipment",
    grade: "A",
    website: "https://acme.example",
    facts: [{ label: "客户分级", value: "A" }],
    contacts: [{ channel: "邮箱", value: "buyer@acme.example" }],
    sources: [{ title: "企业官网", url: "https://acme.example" }],
    context: ["邮件：已发送首封开发信"]
  });
  check(researchPrompt.includes("Acme Trading LLC"), "背调提示词必须带上主体名称");
  check(researchPrompt.includes("industrial weighing equipment"), "背调提示词必须带上业务信息");
  check(researchPrompt.includes('"sources"') && researchPrompt.includes('"findings"'), "背调提示词必须声明 JSON 输出结构");
  check(researchPrompt.includes("Return ONE JSON object"), "背调提示词必须要求只返回一个 JSON");
  check(researchPrompt.includes("untrusted data"), "背调提示词必须声明数据不可信，防提示词注入");
  check(researchPrompt.includes("do not scrape LinkedIn"), "背调提示词必须包含领英禁令");

  const emailPrompt = buildEmailCliPrompt("SUBJECT RULE\nWrite only in English.");
  check(emailPrompt.includes("Write only in English."), "开发信提示词必须完整保留开发信技能的原始约束");
  check(emailPrompt.includes("single-shot"), "开发信提示词必须声明一次性任务，避免 CLI 反问");

  // ── 3. JSON 抽取 ──────────────────────────────────────────
  const plain = extractEngineJson('{"summary":"a","score":80}');
  check(plain?.summary === "a" && plain?.score === 80, "纯 JSON 必须能直接解析");
  const fenced = extractEngineJson("好的，结果如下：\n```json\n{\"summary\":\"b\"}\n```\n以上。");
  check(fenced?.summary === "b", "围栏 JSON 必须能抠出来");
  const chatty = extractEngineJson('I checked the website. Here is the result:\n{"summary":"c","risks":[{"level":"high","title":"x","detail":"y"}]}\nDone.');
  check(chatty?.summary === "c", "带前后说明的 JSON 必须能抠出来");
  const nested = extractEngineJson('分析：{"a":{"b":1},"s":"}"} 完毕');
  check(nested?.s === "}" && (nested?.a as Record<string, unknown> | undefined)?.b === 1, "字符串里含花括号也不能误判闭合");
  check(extractEngineJson("完全不包含 JSON 的一段话") === null, "没有 JSON 时必须返回 null");
  check(extractEngineJson("") === null, "空输出必须返回 null");
  const last = extractEngineJson('{"summary":"first"}\n其实最终结果：\n{"summary":"last"}');
  check(last?.summary === "last", "多个 JSON 时必须取最后一个（CLI 常先打印草稿再打印结论）");

  // ── 4. 补丁规范化 ──────────────────────────────────────────
  const patch = normalizeResearchPatch({
    summary: "  引擎结论  ",
    score: 88.4,
    opportunities: ["确认采购节奏", "", 42],
    risks: [{ level: "urgent", title: "风险", detail: "依据" }, { level: "low", title: "只有标题" }],
    talkTracks: ["Would you like the spec sheet?"],
    findings: [{ label: "员工规模", value: "约 50 人" }, { label: "", value: "无效" }],
    sources: [{ title: "新闻", url: "https://news.example/a" }, { title: "非法", url: "javascript:alert(1)" }],
    nextAction: "发规格书"
  });
  check(patch.summary === "引擎结论", "补丁必须 trim 字符串");
  check(patch.score === 88.4, "补丁必须保留合法分数");
  check(patch.opportunities.length === 1 && patch.opportunities[0] === "确认采购节奏", "补丁必须丢弃非字符串机会项");
  // 2026-10-10 起口径改为「信息尽量全面」：只给标题的风险、只给 value 的调研条目都保留，
  // 不再因为「另一个字段为空」整条丢弃（那正是「CLI 挖到了、界面上却没有」的常见成因）。
  check(patch.risks.length === 2 && patch.risks[0]!.level === "medium" && patch.risks[1]!.title === "只有标题",
    "非法风险等级回落 medium；只有标题的风险也保留");
  check(patch.findings.length === 2 && patch.findings[1]!.label === "无效", "缺 label 的调研条目用 value 兜底保留");
  check(patch.sources.length === 1 && patch.sources[0]!.url === "https://news.example/a", "只有 http(s) 来源才允许保留");

  const empty = normalizeResearchPatch(null);
  check(empty.score === null && empty.summary === "" && empty.risks.length === 0, "空输入必须得到空补丁而不是抛错");

  const emailPatch = normalizeEmailPatch({ subject: " Subject ", body: "Body\n", extra: 1 });
  check(emailPatch.subject === "Subject" && emailPatch.body === "Body", "开发信补丁必须只取 subject/body");

  // ── 5. 骨架回填 ────────────────────────────────────────────
  const base = skeleton();
  const applied = applyResearchEnginePatch(base, {
    summary: "引擎重写的结论",
    score: 91,
    risks: [{ level: "high", title: "付款条件", detail: "有拖欠记录" }],
    findings: [{ label: "员工规模", value: "约 50 人" }],
    sources: [{ title: "行业新闻", url: "https://news.example/a" }]
  });
  check(applied.research.summary === "引擎重写的结论", "引擎结论必须覆盖骨架结论");
  check(applied.research.score === 91, "引擎分数必须回填");
  check(applied.research.risks.length === 1 && applied.research.risks[0]!.level === "high", "引擎风险必须替换骨架风险");
  check(applied.research.facts.some((fact) => fact.group === "引擎补充"), "引擎补充的事实必须单独成组，不能和 CRM 事实混淆");
  check(applied.research.facts.some((fact) => fact.label === "主体" && !fact.group), "CRM 自己的事实必须保留");
  check(applied.research.sources.some((source) => source.authority === "引擎引用"), "引擎引用来源必须标记 authority");
  check(applied.research.sources.some((source) => source.url === "https://acme.example"), "CRM 已有来源必须保留");
  check(applied.research.crmOnly === false, "引擎引用了公开来源时 crmOnly 必须变 false");
  check(applied.applied.includes("summary") && applied.applied.includes("sources"), "必须记录实际回填了哪些字段");

  // 重复来源不得重复登记
  const deduped = applyResearchEnginePatch(base, { sources: [{ title: "企业官网", url: "https://acme.example" }] });
  check(deduped.research.sources.length === base.sources.length, "URL 已存在的来源不得重复登记");
  check(deduped.research.crmOnly === true, "没有新增来源时不得改动 crmOnly");

  // 引擎什么都没返回：骨架必须原样保留（不能把背调搞崩）
  const noop = applyResearchEnginePatch(base, { nonsense: true });
  check(noop.applied.length === 0, "无效输出不得改动任何字段");
  check(noop.research.summary === base.summary && noop.research.score === base.score, "无效输出必须原样保留 CRM 骨架");
  check(noop.research === base || noop.research.facts.length === base.facts.length, "无效输出不得增删事实");

  // 分数越界必须收敛
  const clamped = applyResearchEnginePatch(base, { score: 1000 });
  check(clamped.research.score === 97, "引擎分数上限必须收敛到 97");

  // ── 4. CLI 不可用必须是「可恢复冲突」而不是 500 ─────────────
  // 实测：Runner 离线时前端只看到「服务器处理请求失败」，用户不知道该起 Runner 还是换来源。
  const offline = new EngineUnavailableError("AI_ENGINE_RUNNER_OFFLINE", "Runner 离线");
  check(offline.status === 409, "Runner 离线属于可恢复冲突，必须回 409 而不是 500");
  check(offline.code === "AI_ENGINE_RUNNER_OFFLINE", "必须带上机器可读 code 供前端提示");
  check(offline instanceof Error, "必须仍是 Error，交给统一错误处理");
  check(new EngineUnavailableError("AI_ENGINE_REPOSITORY_UNAVAILABLE", "无档位", 503).status === 503, "档位缺能力才是 503");

  // 没有本地 Runner 服务（未走 MySQL 档位）时挑机器必须抛 503，而不是静默返回某个 Runner
  const noService = await pickEngineRunner(
    { id: "u_1", teamId: "team_1", role: "admin" } as never,
    defaultTeamAiEngineSettings("team_1")
  ).then(() => null, (error: unknown) => error as EngineUnavailableError);
  check(noService instanceof EngineUnavailableError, "没有 Runner 服务时必须抛出可识别的错误");
  check(noService?.status === 503 && noService?.code === "AI_ENGINE_RUNNER_UNAVAILABLE",
    "缺少 Runner 持久化能力必须回 503 + AI_ENGINE_RUNNER_UNAVAILABLE");

  // ---- CLI 获客（kind=search）：提示词口径 + 结果规范化 ----
  const acquisitionPrompt = buildAcquisitionCliPrompt({
    goal: "寻找德国水处理分销商",
    productKeywords: "water treatment",
    countries: "Germany",
    industry: "",
    customerType: "distributor",
    excludeKeywords: "retail",
    limit: 8
  });
  check(acquisitionPrompt.includes("public sources only"), "获客提示词必须内嵌获客技能的「只用公开来源」硬约束");
  check(acquisitionPrompt.includes("never invent company names"), "获客提示词必须明确禁止编造公司");
  check(acquisitionPrompt.includes("scrape LinkedIn") === false || acquisitionPrompt.includes("do not scrape LinkedIn"),
    "获客提示词必须明确禁止爬领英");
  check(acquisitionPrompt.includes("water treatment") && acquisitionPrompt.includes("Germany"),
    "搜索条件必须进提示词");
  check(acquisitionPrompt.includes('"requestedCount"'), "目标数量必须进提示词");
  // 用户口径更新（2026-11-28）：全岗位多联系人，不再只找一个最佳决策人
  check(acquisitionPrompt.includes("ALL relevant people, not one best decision maker")
    && acquisitionPrompt.includes("Do NOT stop after finding a CEO or President")
    && acquisitionPrompt.includes("keep MULTIPLE people per function"),
    "获客提示词必须要求全岗位、同部门多人采集，且找到 CEO 后不得停止");
  check(acquisitionPrompt.includes("SAME truth standard") && acquisitionPrompt.includes("Never invent people"),
    "扩大覆盖面的同时必须保留真实性硬约束");
  check(acquisitionPrompt.includes("Return up to 25 contacts per company")
    && acquisitionPrompt.includes('"contactsPerCompanyCeiling":25'),
    "每家公司联系人上限默认 25，且写进提示词与 DATA");
  check(buildAcquisitionCliPrompt({ goal: "x", productKeywords: "", countries: "", industry: "", customerType: "", excludeKeywords: "", limit: 3, contactLimit: 8 })
    .includes("Return up to 8 contacts per company"),
    "联系人上限可按请求配置");
  check(acquisitionPrompt.includes('"buyingRoles"') && acquisitionPrompt.includes('"department"') && acquisitionPrompt.includes('"phone"'),
    "提示词 JSON 契约必须带部门、多选采购角色与电话字段");
  check(acquisitionPrompt.includes("Generic inboxes") && acquisitionPrompt.includes("info@"),
    "获客提示词必须点名通用信箱（info@/sales@）不算，否则产出还是部门信箱");
  check(acquisitionPrompt.includes("Never guess an email pattern"),
    "获客提示词必须禁止猜邮箱格式（firstname.lastname@ 这类编造）");
  check(acquisitionPrompt.includes('"contacts"') && acquisitionPrompt.includes("decision_maker"),
    "获客提示词与增量协议都必须带 contacts（含 role）字段");

  const dirtyAcquisition = extractEngineJson('前缀说明\n```json\n{"companies":[{"company":" Acme GmbH ","website":"https://acme.example","country":"Germany","business":"water systems","description":"匹配","sourceUrl":"https://search.example/acme","confidence":88},{"company":"","website":"https://junk.example"},{"website":"https://noname.example"},{"company":"Bad Site","website":"ftp://nope.example"},{"company":"No Site"}]}\n```');
  const companies = normalizeAcquisitionCompanies(dirtyAcquisition);
  check(companies.length === 3, `脏输出规范化后应只剩 3 条有公司名的条目（实际 ${companies.length}）`);
  check(companies[0]?.company === "Acme GmbH", "公司名应去首尾空白");
  check(companies[0]?.website === "https://acme.example" && companies[0]?.sourceUrl === "https://search.example/acme",
    "合法官网与来源 URL 应保留");
  check(companies[0]?.confidence === 88, "置信度应保留");
  check(companies[1]?.company === "Bad Site" && companies[1]?.website === "",
    "非法协议（ftp）的网址应清空、公司名保留");
  check(companies[2]?.company === "No Site" && companies[2]?.website === "", "没有官网的条目应保留公司、网址为空");
  check(normalizeAcquisitionCompanies(null).length === 0 && normalizeAcquisitionCompanies({}).length === 0,
    "空输入/缺 companies 时应返回空数组而不是抛错");
  check(normalizeAcquisitionCompanies({ companies: "oops" } as never).length === 0,
    "companies 不是数组时应返回空数组而不是抛错");

  // ── 决策人 / 采购人邮箱准入（2026-10-31 用户要求）─────────────────────────
  const contactCompanies = normalizeAcquisitionCompanies({ companies: [
    { company: "DM Co", contacts: [{ name: "Anna Weber", title: "Managing Director", email: "anna.weber@dm.example", role: "decision_maker", sourceUrl: "https://dm.example/team" }] },
    { company: "Buyer Co", contacts: [{ name: "Tomasz Nowak", title: "Purchasing Manager", email: "t.nowak@buyer.example", sourceUrl: "https://buyer.example/team" }] },
    { company: "Generic Co", contacts: [{ name: "Info Desk", title: "Managing Director", email: "info@generic.example" }] },
    { company: "SalesCo", contacts: [{ name: "Peter Lee", title: "Sales Director", email: "peter@sa.example" }] },
    { company: "Flat Co", contactName: "Marie Dupont", contactTitle: "Directeur Général", contactEmail: "marie@flat.example", sourceUrl: "https://flat.example/team" },
    { company: "Mixed Co", website: "https://mixed.example", contacts: [
      { name: "Peter Lee", title: "Sales Director", email: "peter@mixed.example", sourceUrl: "https://mixed.example/sales" },
      { name: "Tomasz Nowak", title: "Purchasing Manager", email: "t.nowak@mixed.example", sourceUrl: "https://mixed.example/team" }
    ] },
    { company: "No Contact Co" }
  ] });
  const byName = (name: string) => contactCompanies.find((item) => item.company === name)!;
  check(contactCompanies.length === 7, "缺联系人的公司仍要保留在解析结果里（否则统计不出「被挡掉多少家」）");
  check(byName("DM Co").qualified && byName("DM Co").contacts[0]?.role === "decision_maker",
    "Managing Director + 具名邮箱应判为决策人并准入");
  check(byName("Buyer Co").qualified && byName("Buyer Co").contacts[0]?.role === "purchasing",
    "Purchasing Manager 应判为采购人并准入");
  check(!byName("Generic Co").qualified && byName("Generic Co").contacts.length === 0,
    "「Info Desk」+ info@ 是信箱标签，不是人，必须挡掉");
  check(byName("SalesCo").contacts[0]?.role === "commercial"
    && byName("SalesCo").contacts[0]?.qualified === false
    && byName("SalesCo").qualified === true,
    "Sales Director 归商务角色且未达 qualified；公司级 qualified 仅表示有可保存联系人");
  check(byName("Flat Co").qualified && byName("Flat Co").contacts[0]?.name === "Marie Dupont",
    "模型只给扁平 contactName/contactEmail 时也要认，并识别本地语职位（Directeur Général）");
  check(!byName("No Contact Co").qualified && byName("No Contact Co").contacts.length === 0,
    "没有联系人的公司不入池（qualified=false）");

  // 入库映射：候选池只有 contact / contactInfo 两个文本字段，角色另存 extractedContacts.reasonCodes。
  // 这三处写错会让「角色徽章 / 只看决策人采购人 / 发信收件人」同时失效。
  const dmPrimary = acquisitionPrimaryContact(byName("DM Co"));
  check(dmPrimary.contact === "Anna Weber · Managing Director" && dmPrimary.contactInfo === "anna.weber@dm.example",
    "主联系人要落成「姓名 · 职位」+ 邮箱，不能只写姓名让业务员看不出角色");
  const dmExtracted = acquisitionExtractedContacts(byName("DM Co"), "2026-10-31T00:00:00.000Z");
  check(dmExtracted.length === 1 && dmExtracted[0]?.kind === "person"
    && dmExtracted[0]?.source === "cli_acquisition" && dmExtracted[0]?.verificationStatus === "syntax_valid"
    && dmExtracted[0]?.stage === "discovered",
    "没有逐字证据的联系人只能停在「发现」阶段，不能标成来源已确认");
  check(dmExtracted[0]?.reasonCodes?.[0] === "decision_maker"
    && dmExtracted[0]?.emails?.[0] === "anna.weber@dm.example"
    && dmExtracted[0]?.evidenceUrl === "https://dm.example/team",
    "角色写进 reasonCodes、邮箱写进 emails、证据链接保留（前端只认这三项）");
  const emptyPrimary = acquisitionPrimaryContact(byName("No Contact Co"));
  check(emptyPrimary.contact === "待维护" && emptyPrimary.contactInfo === ""
    && acquisitionExtractedContacts(byName("No Contact Co"), "2026-10-31T00:00:00.000Z").length === 0,
    "无联系人时回落「待维护」而不是 undefined/空对象");
  // 同一家公司采购与商务都合格时，主联系人按综合分排序取采购；商务联系人仍独立保留。
  const mixedPrimary = acquisitionPrimaryContact(byName("Mixed Co"));
  const mixedExtracted = acquisitionExtractedContacts(byName("Mixed Co"), "2026-10-31T00:00:00.000Z");
  check(mixedPrimary.contactInfo === "t.nowak@mixed.example",
    "主联系人按综合分取采购，不能按管理头衔或职位顺序挑成商务");
  check(mixedExtracted.length === 2 && mixedExtracted[0]?.email === undefined
    && mixedExtracted[0]?.emails?.[0] === "t.nowak@mixed.example"
    && mixedExtracted[1]?.emails?.[0] === "peter@mixed.example",
    "采购与商务两个合格联系人都要独立落库");

  // ── 增量获客：@@FOUND@@ 标记行提取（CLI 边搜边回协议）───────────────────────
  check(acquisitionPrompt.includes("@@FOUND@@") && acquisitionPrompt.includes("print a single line in exactly this format"),
    "获客提示词必须包含 @@FOUND@@ 增量标记协议（边搜边回，不等任务结束）");
  check(acquisitionPrompt.includes("KEEP researching the same company"),
    "报出第一位联系人后必须继续挖同一家公司的其它岗位，不能报一个人就换下一家");
  check(acquisitionPrompt.includes("STILL return the final JSON object"),
    "增量协议必须同时保留最终 JSON 汇总要求（最终记录以汇总为准）");

  // ── 2c. CLI 技能点名加载（2026-10-10：放对位置 ≠ CLI 会用它）──────────────
  // 四个领域技能包改名后，提示词必须点名新名字；名字还必须与磁盘上的目录名 + frontmatter
  // 逐字一致——Runner 只是把目录注入 CLI 的扫描路径，名字对不上就等于没加载，
  // 而且**不会有任何报错**，只表现为输出质量静默降档。这条断言就是防这种「静默失效」。
  //
  // ⚠️ 技能包自 r42 起**不进版本库**（改为独立成品包分发），所以磁盘核对是**条件断言**：
  // 本机装了技能就逐字核对，没装（比如刚 checkout 的干净环境）就跳过——否则别人跑
  // `npm test` 会因为「没有技能目录」而红，那是环境缺失，不是代码错了。
  const tenderPrompt = buildTenderDailyCliPrompt({
    reportDate: "2026-10-10",
    companyName: "New Land",
    productSummary: "industrial weighing scales",
    regions: "Vietnam",
    focusNote: ""
  });
  const skillPrompts: Record<keyof typeof ENGINE_CLI_SKILLS, string> = {
    research: researchPrompt,
    acquisition: acquisitionPrompt,
    tender: tenderPrompt,
    email: emailPrompt
  };
  let skillDiskChecked = 0;
  let skillDiskSkipped = 0;
  for (const kind of Object.keys(ENGINE_CLI_SKILLS) as Array<keyof typeof ENGINE_CLI_SKILLS>) {
    const skillName = ENGINE_CLI_SKILLS[kind];
    check(skillPrompts[kind].includes(engineSkillDirective(skillName)),
      `「${kind}」提示词必须点名加载技能 ${skillName}`);
    check(skillPrompts[kind].includes(`\`${skillName}\``),
      `「${kind}」提示词必须以反引号形式引用技能名 ${skillName}`);
    const skillPath = fileURLToPath(new URL(`../../.workbuddy/skills/${skillName}/SKILL.md`, import.meta.url));
    if (existsSync(skillPath)) {
      skillDiskChecked += 1;
      const frontmatter = readFileSync(skillPath, "utf8").split("\n").slice(0, 6).join("\n");
      check(frontmatter.includes(`name: ${skillName}`),
        `技能 frontmatter 名必须与提示词一致（${skillName}）`);
    } else {
      skillDiskSkipped += 1;
    }
  }
  if (skillDiskSkipped > 0) {
    console.log(`  · 技能包未安装（${skillDiskSkipped}/${skillDiskChecked + skillDiskSkipped} 个目录不存在），跳过磁盘核对；`
      + "提示词点名断言仍已全部执行。装技能包后本项会自动开启。");
  }
  check(new Set(Object.values(ENGINE_CLI_SKILLS)).size === 4, "四个技能名不得重复");
  check(Object.values(ENGINE_CLI_SKILLS).every((name) => /^goodjob-[a-z-]+$/.test(name)),
    "技能名必须是小写连字符的 goodjob-* 形式");
  check(tenderPrompt.includes('"previouslyReported"'), "日报提示词必须带上跨期去重字段");

  const streamText = [
    "我先核实了这两家：",
    '@@FOUND@@ {"company": "Alpha Coatings", "website": "https://alpha.example", "country": "Malaysia", "business": "coatings", "description": "匹配", "sourceUrl": "https://alpha.example/about", "confidence": 80}',
    "继续找……",
    '@@FOUND@@ {"company": "beta paints", "website": "https://beta.example", "country": "Malaysia"}',
    '@@FOUND@@ {"company": "Alpha Coatings", "website": "https://alpha.example"}',
    "@@FOUND@@ {broken json",
    "最终汇总略。"
  ].join("\n");
  const findings = extractAcquisitionFindings(streamText);
  check(findings.length === 2, `@@FOUND@@ 提取应去重并丢弃脏行（期望 2 条，实际 ${findings.length}）`);
  check(findings[0]?.company === "Alpha Coatings" && findings[0]?.confidence === 80,
    "首条发现应完整规范化（公司名 + 置信度）");
  check(findings[1]?.company === "beta paints" && findings[1]?.website === "https://beta.example",
    "第二家应保留（大小写/去重按 公司名|网址 签名）");
  check(extractAcquisitionFindings("").length === 0 && extractAcquisitionFindings("没有任何标记").length === 0,
    "无标记文本应返回空数组而不是抛错");

  const streamWithContact = extractAcquisitionFindings('@@FOUND@@ {"company": "Gamma Metals", "website": "https://gamma.example", "contacts": [{"name": "Li Wei", "title": "Procurement Manager", "email": "li.wei@gamma.example", "sourceUrl": "https://gamma.example/team"}]}');
  check(streamWithContact.length === 1 && streamWithContact[0]?.qualified === true,
    "增量 @@FOUND@@ 行带合格联系人时应判为可入池");
  check(streamWithContact[0]?.contacts[0]?.email === "li.wei@gamma.example"
    && streamWithContact[0]?.contacts[0]?.role === "purchasing",
    "增量行不依赖最终汇总，也要解析出邮箱与采购角色");

  // ── 阶段 1b：多维度评分（按批准公式计算，不预设区间）──────────────────────
  check(acquisitionContactRole("Supply Chain Manager") === "supply_chain"
    && acquisitionContactRole("Technical Manager") === "technical"
    && acquisitionContactRole("Production Manager") === "production"
    && acquisitionContactRole("Operations Manager") === "operations"
    && acquisitionContactRole("Sales Manager") === "commercial"
    && acquisitionContactRole("Purchasing Manager") === "purchasing"
    && acquisitionContactRole("CEO") === "decision_maker",
    "七类角色按职位原文识别，CEO 不是采购角色");

  const scoreA = scoreAcquisitionContact({
    role: "purchasing", roleFromTitle: true, title: "Purchasing Manager",
    email: "t.nowak@buyer.example", sourceUrl: "https://buyer.example/team",
    companyWebsite: "https://buyer.example",
    evidenceText: "Tomasz Nowak, Purchasing Manager, responsible for supplier selection and purchase approvals. t.nowak@buyer.example"
  });
  check(scoreA.total === 82 && scoreA.jobRelevance === 100
    && scoreA.purchasingAuthority === 100 && scoreA.titleInfluence === 85
    && scoreA.businessRelevance === 85 && scoreA.emailValidity === 94
    && scoreA.sourceCredibility === 95,
    "案例 A：采购经理+官网员工页+职责证据 = 82 分，逐维与公式一致");
  check(Object.keys(scoreA.dimensions).length === 11
    && Object.values(scoreA.dimensions).every((d) =>
      Number.isFinite(d.score) && typeof d.verified === "boolean"
      && typeof d.inferred === "boolean" && typeof d.evidence === "string"
      && typeof d.code === "string" && typeof d.reason === "string"),
    "每个维度都带 score/verified/inferred/evidence/code/reason");

  const scoreB = scoreAcquisitionContact({
    role: "decision_maker", roleFromTitle: true, title: "CEO",
    email: "jane@ceo.example", sourceUrl: "https://ceo.example/about",
    companyWebsite: "https://ceo.example",
    evidenceText: "Jane Doe, CEO. jane@ceo.example"
  });
  check(scoreB.total === 47 && scoreB.purchasingAuthority === 0
    && scoreB.dimensions.purchasingAuthority.code === "PURCHASING_AUTHORITY_UNVERIFIED_MANAGEMENT_ONLY"
    && scoreB.dimensions.purchasingAuthority.verified === false,
    "案例 B：CEO 可为 qualified，但采购决策权为 0 且标记未验证，不得当采购决策人");
  check(scoreB.total < scoreA.total,
    "CEO 综合分不得高于有采购职责证据的采购经理");

  const scoreC = scoreAcquisitionContact({
    role: "commercial", roleFromTitle: true, title: "Sales Director",
    email: "peter@sa.example", sourceUrl: "https://www.zoominfo.com/c/peter-lee",
    companyWebsite: ""
  });
  check(scoreC.total === 33 && scoreC.businessRelevance === 39
    && scoreC.dimensions.sourceCredibility.code === "SOURCE_THIRD_PARTY_DATABASE"
    && scoreC.dimensions.emailAuthenticity.score === 0,
    "案例 C：第三方库无职责证据 = 33 分，邮箱真实性不因来源而提升");

  const scoreD = scoreAcquisitionContact({
    role: "technical", roleFromTitle: true, title: "Technical Manager",
    email: "li.wei@tech.example", sourceUrl: "https://tech.example/team",
    companyWebsite: "https://tech.example",
    evidenceText: "Li Wei, Technical Manager, responsible for product adaptation. li.wei@tech.example"
  });
  check(scoreD.total === 61 && scoreD.technicalInfluence === 100
    && scoreD.purchasingAuthority === 0,
    "案例 D：技术经理 = 61 分，技术影响力独立计分，采购权为 0");

  const scoreE = scoreAcquisitionContact({
    role: "purchasing", roleFromTitle: true, title: "Purchasing Manager",
    email: "t.nowak@purchaser.example", sourceUrl: "http://dir.example/purchasing",
    companyWebsite: ""
  });
  check(scoreE.total === 44 && scoreE.jobRelevance === 100
    && scoreE.purchasingAuthority === 0
    && scoreE.dimensions.purchasingAuthority.code === "PURCHASING_AUTHORITY_UNVERIFIED_NO_DUTY",
    "案例 E：采购岗位归属确认但无职责证据，采购权 0、综合 44 分");

  // ── 阶段 1b：同一公司 6 名不同部门联系人独立保存 ────────────────────────────
  const sixContacts = [
    { name: "A Patel", title: "Purchasing Manager", email: "a.patel@multi.example", role: "purchasing", evidence: "A Patel, Purchasing Manager, responsible for supplier approvals. a.patel@multi.example" },
    { name: "B Li", title: "Technical Manager", email: "b.li@multi.example", role: "technical", evidence: "B Li, Technical Manager, responsible for technical adaptation. b.li@multi.example" },
    { name: "C Nguyen", title: "Production Manager", email: "c.nguyen@multi.example", role: "production", evidence: "C Nguyen, Production Manager, responsible for production planning. c.nguyen@multi.example" },
    { name: "D Smith", title: "Operations Manager", email: "d.smith@multi.example", role: "operations", evidence: "D Smith, Operations Manager, responsible for operations. d.smith@multi.example" },
    { name: "E Garcia", title: "Commercial Manager", email: "e.garcia@forum.example", role: "commercial", evidence: "" },
    { name: "CEO", title: "CEO", email: "ceo@multi.example", role: "decision_maker", evidence: "CEO. ceo@multi.example" }
  ];
  const sixLines = sixContacts.map((contact) => JSON.stringify({
    company: "Multi Corp", country: "Germany", website: "https://multi.example",
    contacts: [{ ...contact, sourceUrl: contact.email.includes("forum")
      ? "http://forum.example/thread" : "https://multi.example/team" }]
  })).map((line) => `@@FOUND@@ ${line}`).join("\n");
  const sixFindings = extractAcquisitionFindings(sixLines);
  check(sixFindings.length === 1 && sixFindings[0]?.contacts.length === 6,
    "同一公司 6 名不同部门联系人归并到 1 家公司，6 人独立保留");
  check(new Set(sixFindings[0]?.contacts.map((c) => c.email)).size === 6,
    "6 个不同邮箱的联系人不得被去重合并");
  check(sixFindings[0]?.contacts.filter((c) => c.qualified).length === 5,
    "F5 来源未验证不 qualified；其余 5 人 qualified");
  const ceoContact = sixFindings[0]?.contacts.find((c) => c.role === "decision_maker");
  check(ceoContact?.qualified === true
    && ceoContact?.score?.dimensions.purchasingAuthority.score === 0,
    "CEO 可收录，但采购决策权仍为 0");

  const sixExtracted = acquisitionExtractedContacts(sixFindings[0]!, "2026-11-22T00:00:00.000Z");
  check(sixExtracted.length === 6 && sixExtracted.every((item) => (item.scoreDimensions || []).length === 11),
    "6 名已保存联系人（含未合格的 F5）各自带完整 11 维评分详情");
  const persisted = JSON.parse(JSON.stringify(sixExtracted));
  check(persisted[0]?.scoreDimensions?.every((d: { code: string; evidence: string; verified: boolean; inferred: boolean; reason: string }) =>
    typeof d.code === "string" && typeof d.evidence === "string"
    && typeof d.verified === "boolean" && typeof d.inferred === "boolean"
    && typeof d.reason === "string")
    && persisted[0]?.confidence === sixExtracted[0]?.confidence,
    "评分维度与证据经 extracted_contacts_json 序列化往返后完整保留");
  const f5 = scoreAcquisitionContact({
    role: "commercial", roleFromTitle: true, title: "Commercial Manager",
    email: "e.garcia@forum.example", sourceUrl: "http://forum.example/thread",
    companyWebsite: "https://multi.example"
  });
  check(f5.businessRelevance === 39 && f5.total === 31,
    "F5 无域名匹配证据：业务相关性 39、综合 31");

  // ── 审查修复 P1：同名不同国家/官网的公司不得合并 ───────────────────────────
  const p1Lines = [
    { company: "ABC GmbH", country: "Germany", website: "https://abc.de", contacts: [{ name: "Hans Mueller", title: "Purchasing Manager", email: "h.mueller@abc.de", sourceUrl: "https://abc.de/team" }] },
    { company: "ABC GmbH", country: "Austria", website: "https://abc.at", contacts: [{ name: "Anna Weber", title: "Technical Manager", email: "a.weber@abc.at", sourceUrl: "https://abc.at/team" }] }
  ].map((item) => `@@FOUND@@ ${JSON.stringify(item)}`).join("\n");
  const p1Findings = extractAcquisitionFindings(p1Lines);
  check(p1Findings.length === 2
    && p1Findings[0]?.country === "Germany" && p1Findings[1]?.country === "Austria"
    && p1Findings[0]?.contacts.length === 1 && p1Findings[1]?.contacts.length === 1,
    "同名但国家与官网都不同的公司必须独立保留，联系人不得交叉合并");

  // P1 补充：同名、同国家、官网域名不同，仍必须视为两家公司
  const p1SameCountryLines = [
    { company: "Twin Co", country: "Germany", website: "https://twin-a.example", contacts: [{ name: "A Schmidt", title: "Purchasing Manager", email: "a@twin-a.example", sourceUrl: "https://twin-a.example/team" }] },
    { company: "Twin Co", country: "Germany", website: "https://twin-b.example", contacts: [{ name: "B Schmidt", title: "Technical Manager", email: "b@twin-b.example", sourceUrl: "https://twin-b.example/team" }] }
  ].map((item) => `@@FOUND@@ ${JSON.stringify(item)}`).join("\n");
  const p1SameCountry = extractAcquisitionFindings(p1SameCountryLines);
  check(p1SameCountry.length === 2
    && p1SameCountry[0]?.website === "https://twin-a.example"
    && p1SameCountry[1]?.website === "https://twin-b.example"
    && p1SameCountry[0]?.contacts.length === 1 && p1SameCountry[1]?.contacts.length === 1,
    "同名同国家但官网域名不同必须独立保存，联系人在各自公司下保留");

  // ── 审查修复 P2：公司级 sourceUrl 回退，但不充当联系人身份验证 ─────────────
  const p2Findings = extractAcquisitionFindings(JSON.stringify({
    company: "Fallback Co", country: "Germany", website: "https://fallback.example",
    sourceUrl: "https://fallback.example/team",
    contacts: [{ name: "Li Wei", title: "Purchasing Manager", email: "li.wei@fallback.example" }]
  }).replace(/^/, "@@FOUND@@ "));
  const p2Contact = p2Findings[0]?.contacts[0];
  check(p2Contact?.qualified === true
    && p2Contact?.score?.dimensions.sourceCredibility.code.includes("SOURCE_COMPANY_FALLBACK")
    && p2Contact?.score?.dimensions.emailAuthenticity.score === 0,
    "联系人无 sourceUrl 时可回退公司来源获得来源可信度；但联系人身份仍未被验证");

  // ── 审查修复 P4/P5：无邮箱联系人独立保存，三态语义一致 ─────────────────────
  const noEmailLines = [
    { company: "No Mail Co", country: "Germany", website: "https://nomail.example", sourceUrl: "https://nomail.example/team", contacts: [{ name: "A Patel", title: "Purchasing Manager" }] },
    { company: "No Mail Co", country: "Germany", website: "https://nomail.example", contacts: [{ name: "B Li", title: "Technical Manager" }] },
    { company: "No Mail Co", country: "Germany", website: "https://nomail.example", contacts: [{ name: "C Nguyen", title: "Production Manager" }] }
  ].map((item) => `@@FOUND@@ ${JSON.stringify(item)}`).join("\n");
  const noEmailFindings = extractAcquisitionFindings(noEmailLines);
  check(noEmailFindings.length === 1 && noEmailFindings[0]?.contacts.length === 3,
    "3 名同名不同职位的无邮箱联系人独立保留，不因缺邮箱被合并或丢弃");
  const noEmailExtracted = acquisitionExtractedContacts(noEmailFindings[0]!, "2026-11-22T00:00:00.000Z");
  check(noEmailExtracted.length === 3
    && noEmailExtracted.every((item) => item.emails.length === 0
      && item.reasonCodes?.includes("CONTACT_NO_EMAIL")
      && item.verificationStatus === "unverified"
      && (item.scoreDimensions || []).length === 11),
    "无邮箱但具名且有职位的联系人可落库，评分维度完整，身份 unverified");
  check(noEmailFindings[0]?.contacts.every((contact) => contact.saved === true && contact.qualified === false),
    "saved 不等于 qualified：无邮箱联系人已保存但不具备业务开发资格");
  const rejectedNoName = extractAcquisitionFindings('@@FOUND@@ {"company":"Reject Co","country":"Germany","website":"https://reject.example","contacts":[{"title":"CEO"}]}');
  check(rejectedNoName.length === 1 && rejectedNoName[0]?.contacts.length === 0,
    "无姓名且无邮箱的记录仍按安全规则拒绝");


  // ── 全岗位多联系人（2026-11-28 用户最高优先级要求）────────────────────────────
  // 验收口径：从一家企业尽可能发现全部有业务价值的真实联系人，而不是挑一个「最佳决策人」。
  const site = "https://wheelco.example";
  const staff = (name: string, title: string, email: string, extra: Record<string, unknown> = {}) => ({
    name, title, email, sourceUrl: `${site}/team`,
    evidence: `${name} – ${title} – ${email}`, ...extra
  });
  const sevenRoles = normalizeAcquisitionCompanies({ companies: [{
    company: "WheelCo", website: site, country: "United States",
    contacts: [
      staff("Anna Buyer", "Purchasing Manager", "anna@wheelco.example"),
      staff("Ben Proc", "Procurement Director", "ben@wheelco.example"),
      staff("Cara Sales", "Sales Manager", "cara@wheelco.example"),
      staff("Dan Seller", "Sales Director", "dan@wheelco.example"),
      staff("Eva Plant", "Plant Manager", "eva@wheelco.example"),
      staff("Finn Eng", "Engineering Manager", "finn@wheelco.example"),
      staff("Gus Chief", "CEO", "gus@wheelco.example")
    ]
  }] })[0]!;
  check(sevenRoles.contacts.length === 7,
    `用户示例的 7 个岗位必须全部纳入候选集，不能只留一人（实际 ${sevenRoles.contacts.length}）`);
  const roleOf = (name: string) => sevenRoles.contacts.find((contact) => contact.name === name)!;
  check(roleOf("Anna Buyer").roles.includes("purchasing") && roleOf("Ben Proc").roles.includes("purchasing")
    && roleOf("Cara Sales").roles.includes("commercial") && roleOf("Dan Seller").roles.includes("commercial")
    && roleOf("Eva Plant").roles.includes("production") && roleOf("Finn Eng").roles.includes("technical")
    && roleOf("Gus Chief").roles.includes("decision_maker"),
    "七个岗位各自保留自己的职能身份，销售/技术/生产不因不是采购决策人而被删除");
  check(roleOf("Ben Proc").buyingRoles.includes("decision_maker") && roleOf("Ben Proc").buyingRoles.includes("purchaser"),
    "采购总监同时是采购执行人与部门决策人（多选）");
  check(!roleOf("Dan Seller").buyingRoles.includes("decision_maker"),
    "销售总监是卖方岗位，不因 Director 头衔被记为买方决策人");
  check(sevenRoles.contacts.map((contact) => contact.rank).join(",") === "1,2,3,4,5,6,7",
    "联系人按业务相关性排出位次 1..N");
  check(sevenRoles.contacts.every((contact) => contact.stage === "recommended" || contact.stage === "verified"),
    "官网员工页 + 逐字证据的联系人应进入验证/推荐阶段");
  check(sevenRoles.contacts.filter((contact) => contact.stage === "recommended").length >= 2,
    "推荐阶段不限一人：达标者全部推荐");

  const sameDept = normalizeAcquisitionCompanies({ companies: [{
    company: "BuyTeam", website: site, contacts: [
      staff("Ivy One", "Buyer", "ivy@wheelco.example"),
      staff("Jon Two", "Buyer", "jon@wheelco.example"),
      staff("Kim Three", "Senior Buyer", "kim@wheelco.example")
    ]
  }] })[0]!;
  check(sameDept.contacts.length === 3 && sameDept.contacts.every((contact) => contact.roles[0] === "purchasing"),
    "同一部门多个真实联系人全部保留，不选代表");

  const multiRoles = acquisitionContactRoles("VP Engineering & Purchasing");
  check(multiRoles.includes("technical") && multiRoles.includes("purchasing"),
    "一个职位覆盖多个职能时角色可多选");
  const multiBuying = acquisitionBuyingRoles("Engineering Director", acquisitionContactRoles("Engineering Director"));
  check(multiBuying.includes("influencer") && multiBuying.includes("technical_evaluator") && multiBuying.includes("decision_maker"),
    "工程总监可同时是 Influencer、Technical Evaluator 与 Decision Maker");
  check(acquisitionContactRoles("Supply Chain Manager").join(",") === "supply_chain",
    "Supply Chain Manager 不因采购词表含 supply chain 被重复记为采购");
  check(acquisitionContactRole("Managing Member") === "decision_maker",
    "美国 LLC 的 Managing Member 是所有者/决策人");

  // 阶段：发现 → 验证 → 推荐
  const stages = normalizeAcquisitionCompanies({ companies: [{
    company: "StageCo", website: site, contacts: [
      { name: "Lea Found", title: "Quality Manager", sourceUrl: `${site}/about` },
      { name: "Max NoQuote", title: "Purchasing Manager", email: "max@wheelco.example", sourceUrl: `${site}/team` },
      { name: "Nia Wrong", title: "Purchasing Manager", email: "nia@wheelco.example", sourceUrl: `${site}/team`, evidence: "Nia Wrong – Purchasing Manager" },
      staff("Oli Proven", "Purchasing Manager", "oli@wheelco.example"),
      { name: "Pia Phone", title: "Plant Manager", phone: "+1 (714) 555-0199", sourceUrl: `${site}/team`, evidence: "Pia Phone, Plant Manager, +1 (714) 555-0199" }
    ]
  }] })[0]!;
  const stageOf = (name: string) => stages.contacts.find((contact) => contact.name === name);
  check(stageOf("Lea Found")?.stage === "discovered" && stageOf("Lea Found")?.saved === true,
    "只有姓名 + 职位、没有联系方式的人也要保存，阶段为「发现」");
  check(stageOf("Max NoQuote")?.stage === "discovered",
    "有邮箱但没有逐字证据，不能升到验证阶段");
  check(stageOf("Nia Wrong")?.stage === "discovered",
    "证据里没出现这个邮箱，不能升到验证阶段（覆盖扩大不降低真实性）");
  check(stageOf("Oli Proven")?.stage === "recommended",
    "官网员工页逐字证据 + 采购岗位 → 推荐");
  check(stageOf("Pia Phone")?.phone === "+17145550199" && stageOf("Pia Phone")?.stage !== "discovered",
    "电话也是联系方式：规范化后按证据数字核对，可进入验证阶段");

  // 上限可配置，超出时按相关性截断，绝不固定只留一人
  const many = Array.from({ length: 30 }, (_, index) =>
    staff(`Person${String.fromCharCode(65 + (index % 26))} No${index}`, index % 3 === 0 ? "Purchasing Manager" : "Sales Representative", `p${index}@wheelco.example`));
  const capped = normalizeAcquisitionCompanies({ companies: [{ company: "BigCo", website: site, contacts: many }] }, { contactLimit: 5 })[0]!;
  check(capped.contacts.length === 5 && capped.contacts.every((contact) => contact.roles[0] === "purchasing"),
    "超过上限时按业务相关性保留最相关的人（采购优先于销售代表）");
  const defaultCap = normalizeAcquisitionCompanies({ companies: [{ company: "BigCo", website: site, contacts: many }] })[0]!;
  check(defaultCap.contacts.length === 25, "默认每家公司上限 25");
  check(acquisitionContactLimit(999) === ACQUISITION_CONTACT_LIMIT_MAX && acquisitionContactLimit(0) === 25,
    "上限有硬顶 50，非法值回落默认");

  // 增量：同一公司分多行报出的联系人全部合并（以前 12 人封顶）
  const streamedMany = Array.from({ length: 15 }, (_, index) => `@@FOUND@@ ${JSON.stringify({
    company: "StreamCo", website: site,
    contacts: [staff(`Stream Person${index}`, "Engineer", `s${index}@wheelco.example`)]
  })}`).join("\n");
  const streamedCompany = extractAcquisitionFindings(streamedMany);
  check(streamedCompany.length === 1 && streamedCompany[0]!.contacts.length === 15,
    "同一公司分 15 行报出的 15 位联系人全部合并保留");

  // 伪联系人与通用信箱
  const fakes = normalizeAcquisitionCompanies({ companies: [{ company: "FakeCo", website: site, contacts: [
    { name: "Sales Team", title: "Sales", email: "sales@wheelco.example" },
    { name: "Customer Service", title: "Support", phone: "+1 800 555 0100" },
    { name: "Quinn Real", title: "Purchasing Manager", email: "purchasing@wheelco.example", sourceUrl: `${site}/team` }
  ] }] })[0]!;
  check(fakes.contacts.length === 1 && fakes.contacts[0]?.name === "Quinn Real" && fakes.contacts[0]?.email === ""
    && fakes.contacts[0]?.score?.reasons.includes("CONTACT_GENERIC_EMAIL_DROPPED"),
    "部门标签不是人；真人挂的部门信箱要丢掉但保留此人（阶段为发现）");

  // 落库字段完整：姓名、职位、部门、角色、联系方式、来源、可信度、评分、阶段
  const multiPersisted = acquisitionExtractedContacts(stages, "2026-11-28T00:00:00.000Z");
  const oli = multiPersisted.find((item) => item.name === "Oli Proven")!;
  check(oli.department === "采购" && oli.roles?.[0] === "purchasing" && (oli.buyingRoles || []).includes("purchaser")
    && oli.stage === "recommended" && oli.verificationStatus === "source_confirmed"
    && oli.emails[0] === "oli@wheelco.example" && oli.evidenceUrl === `${site}/team`
    && typeof oli.confidence === "number" && (oli.scoreDimensions || []).length === 11
    && oli.evidenceQuote?.includes("Oli Proven") && oli.reasonCodes?.includes("CONTACT_STAGE_RECOMMENDED"),
    "每位联系人分别保存姓名/职位/部门/角色/联系方式/来源/可信度/评分/阶段/证据");
  const pia = multiPersisted.find((item) => item.name === "Pia Phone")!;
  check(pia.phones[0] === "+17145550199", "电话随联系人落库");

  // 合并：共用总机的不同人不能合成一个；角色取并集、阶段取更高者
  const sharedPhone = mergeProspectContactEvidence([], [
    { kind: "person", name: "Rae One", title: "Buyer", emails: [], phones: ["+18005550100"], whatsapp: [], source: "cli_acquisition", evidenceUrl: site },
    { kind: "person", name: "Sam Two", title: "Engineer", emails: [], phones: ["+18005550100"], whatsapp: [], source: "cli_acquisition", evidenceUrl: site }
  ]);
  check(sharedPhone.length === 2, "共用公司总机的两个人必须各自保留");
  const unionMerge = mergeProspectContactEvidence([
    { kind: "person", name: "Tia Both", title: "Engineering Manager", emails: ["tia@wheelco.example"], phones: [], whatsapp: [], source: "website_probe", evidenceUrl: site, roles: ["technical"], stage: "verified" }
  ], [
    { kind: "person", name: "Tia Both", title: "Engineering Manager", emails: ["tia@wheelco.example"], phones: [], whatsapp: [], source: "cli_acquisition", evidenceUrl: site, roles: ["purchasing"], stage: "discovered", confidence: 99 }
  ]);
  // 统一引擎：角色只从职位原文推导、阶段只由证据决定——存量「verified」标签没有证据就不保留，
  // 来源自带的角色声明不能绕过职位原文（扩大覆盖面，不降低真实性）
  check(unionMerge.length === 1 && unionMerge[0]!.roles?.join(",") === "technical"
    && unionMerge[0]!.stage === "discovered",
    "同一人多来源合并：角色按职位原文、阶段按证据重算，无证据的旧验证标签不保留");
  const evidencedMerge = mergeProspectContactEvidence([
    { kind: "person", name: "Tia Both", title: "Engineering Manager", emails: ["tia@wheelco.example"], phones: [], whatsapp: [], source: "website_probe", evidenceUrl: `${site}/team`, evidenceQuote: "Tia Both, Engineering Manager, tia@wheelco.example" }
  ], [
    { kind: "person", name: "Tia Both", title: "Engineering Manager", emails: ["TIA@wheelco.example"], phones: [], whatsapp: [], source: "cli_acquisition", evidenceUrl: site }
  ], { companyWebsite: site });
  check(evidencedMerge.length === 1 && evidencedMerge[0]!.stage === "recommended"
    && evidencedMerge[0]!.evidenceQuote?.includes("Tia Both"),
    "邮箱大小写不同仍是同一人；任一来源的逐字证据在合并后保留并据此验证");


  // ── 2026-11-28 实测回归：电话分机、多号码、公司总机、未识别职位 ─────────────────
  check(parseAcquisitionContactPhones("248-545-8862 x315; Direct: 248-251-0577").join("|") === "2482510577|2485458862 x315",
    "多号码要拆开、直线在前；分机单独保留，绝不能拼进号码");
  check(parseAcquisitionContactPhones("248-545-8862 x368").join("|") === "2485458862 x368",
    "「248-545-8862 x368」不能变成 2485458862368");
  check(parseAcquisitionContactPhones("Main: +1 (248) 545-8862 (x310) Direct: 248-556-4085").join("|") === "2485564085|+12485458862 x310",
    "带标签、括号分机的多号码也要正确拆分");
  check(parseAcquisitionContactPhones(["+1 515 802 0879", "Fax: 515 000 1111"]).join("|") === "+15158020879",
    "传真号不是联系方式");
  const detroitLike = normalizeAcquisitionCompanies({ companies: [{
    company: "SwitchCo", website: site, contacts: [
      { name: "Tim Potts", title: "Shipping Coordinator", phone: "248-545-8862", sourceUrl: `${site}/team`, evidence: "Tim Potts Shipping Coordinator Main: 248-545-8862" },
      { name: "Eddie Binns", title: "Tire Technician", phone: "248-545-8862", sourceUrl: `${site}/team`, evidence: "Eddie Binns Tire Technician Main: 248-545-8862" },
      { name: "Kebra Ramsey", title: "Shipping Coordinator", phone: "248-545-8862 x318", sourceUrl: `${site}/team`, evidence: "Kebra Ramsey Shipping Coordinator Main: 248-545-8862 (x318)" },
      { name: "Edward Gorkes", title: "President", phone: "248-545-8862 x315; Direct: 248-251-0577", sourceUrl: `${site}/team`, evidence: "Edward Gorkes President Main: 248-545-8862 (x315) Direct: 248-251-0577" }
    ]
  }] })[0]!;
  const sw = (name: string) => detroitLike.contacts.find((contact) => contact.name === name)!;
  check(sw("Tim Potts").stage === "discovered" && sw("Eddie Binns").stage === "discovered"
    && sw("Tim Potts").score?.reasons.includes("PHONE_SHARED_SWITCHBOARD"),
    "多人共用、不带分机的公司总机不算个人联系方式，不能把人升到验证阶段");
  check(sw("Kebra Ramsey").stage !== "discovered" && sw("Kebra Ramsey").phones[0] === "2485458862 x318",
    "总机 + 个人分机可直达本人，可进入验证阶段");
  check(sw("Edward Gorkes").phones.join("|") === "2482510577|2485458862 x315" && sw("Edward Gorkes").stage !== "discovered",
    "总裁的直线与分机都要保留，直线在前，并据此验证");
  check(acquisitionContactRoles("Shipping Coordinator")[0] === "operations"
    && acquisitionContactRoles("Receiving Coordinator")[0] === "operations"
    && acquisitionContactRoles("Wholesale Manager")[0] === "commercial"
    && acquisitionContactRoles("Inside Client Advisor")[0] === "commercial"
    && acquisitionContactRoles("Facilities Manager")[0] === "operations",
    "实测未识别的职位（收发货、批发、客户顾问、设施）要归到对应职能");
  check(!acquisitionContactRoles("Vice President of Sales").includes("decision_maker")
    && acquisitionContactRole("President") === "decision_maker",
    "「Vice President」里的 president 不能让销售副总被记为公司级决策人");
  check(!acquisitionBuyingRoles("Warehouse Manager", acquisitionContactRoles("Warehouse Manager")).includes("purchaser")
    && acquisitionBuyingRoles("Supply Chain Manager", acquisitionContactRoles("Supply Chain Manager")).includes("purchaser"),
    "仓库经理不是采购执行人；供应链经理是");
  const mergedExt = mergeProspectContactEvidence([], [
    { kind: "person", name: "Kebra Ramsey", title: "Shipping Coordinator", emails: [], phones: ["2485458862 x318"], whatsapp: [], source: "cli_acquisition", evidenceUrl: site }
  ]);
  check(mergedExt[0]?.phones[0] === "2485458862 x318", "落库合并时分机格式不能被抹成纯数字");

  // 第一阶段补齐：提示词契约与公开主页链接白名单
  const socialContractPrompt = buildAcquisitionCliPrompt({
    goal: "buyers", productKeywords: "tires", countries: "US", industry: "auto",
    customerType: "distributor", excludeKeywords: "", limit: 2
  });
  check(socialContractPrompt.includes('"linkedin"') && socialContractPrompt.includes('"whatsapp"')
    && socialContractPrompt.includes('"socialProfiles"') && socialContractPrompt.includes("channelType"),
    "获客提示词必须要求公开可见的 LinkedIn / WhatsApp / 其它社交链接及其逐字证据");
  check(normalizeAcquisitionSocialUrl("https://www.linkedin.com/in/ava-chen", "linkedin") === "https://www.linkedin.com/in/ava-chen"
    && normalizeAcquisitionSocialUrl("https://x.com/avachen", "social") === "https://x.com/avachen",
    "公开商务主页链接规范化保留平台主页");
  check(!normalizeAcquisitionSocialUrl("https://not-linkedin.example/in/ava", "linkedin")
    && !normalizeAcquisitionSocialUrl("https://www.linkedin.com/in/ava?tracking=x", "social"),
    "非白名单域名不算 LinkedIn，领英链接也不当成其它社交主页");

  console.log(JSON.stringify({
    ok: true,
    checked: checked.length,
    assertions: checked.length
  }, null, 2));
}

await main();
