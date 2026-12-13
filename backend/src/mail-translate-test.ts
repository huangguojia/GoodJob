/**
 * 邮件翻译三层链回归测试（API 精修 → MyMemory 免费机翻 → 本机 CLI 兜底）。
 *
 * 防回归点（全部用注入的假 fetch，不真发外网请求）：
 *   1. 引擎标注是用户红线：不管走到哪层，engine / engineNote 都必须讲清「哪款翻译」；
 *   2. API 失败必须静默降级到机翻，不能把异常抛给用户；
 *   3. 没有模型/API 时走机翻，engineNote 必须写明「没有配置翻译模型」；
 *   4. 机翻也不通时 CLI 兜底，engine 必须用调用方给的 CLI 名；
 *   5. API 层只认 openai-compatible 协议，anthropic/gemini 配置不许被乱拼请求体；
 *   6. 语种判定与目标语言互译方向（中↔英）；
 *   7. 机翻分片：单片超限要切，短行要攒（别每行一个请求）。
 */
import assert from "node:assert/strict";
import {
  detectMailLanguage,
  defaultTargetLang,
  splitForMachineTranslation,
  toBaseLang,
  translateMail,
  TRANSLATOR_SYSTEM_PROMPT
} from "./mail-translate.js";

let passed = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  passed += 1;
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/* ── 语种判定与语言码 ─────────────────────────────────────────── */

check(detectMailLanguage("您好，请问报价多少？") === "zh", "中文判定 zh");
check(detectMailLanguage("見積書を送ってください") === "ja", "假名判定 ja");
check(detectMailLanguage("Please send me the quotation") === "en", "英文判定 en");
check(detectMailLanguage("12345 ...") === "", "无字母数字判定为空");
check(toBaseLang("zh") === "zh-CN", "zh 归一到 zh-CN（MyMemory 只给 zh 会落繁体）");
check(toBaseLang("en") === "en", "en 保持 en");
check(defaultTargetLang("zh") === "en", "中文源默认译英文");
check(defaultTargetLang("en") === "zh-CN", "英文源默认译中文");
check(defaultTargetLang("") === "zh-CN", "未知源默认译中文");

/* ── 机翻分片 ─────────────────────────────────────────────────── */

{
  const long = "A".repeat(1000);
  const chunks = splitForMachineTranslation(long);
  check(chunks.length >= 2, `千字符单行必须切成多片（实际 ${chunks.length} 片）`);
  check(chunks.every((chunk) => chunk.length <= 450), "每片不得超 450 字符");
}
{
  const chunks = splitForMachineTranslation("line1\nline2\nline3");
  check(chunks.length === 1, "三条短行必须攒成一次请求（实际 " + chunks.length + " 片）");
  check(chunks[0].includes("line1") && chunks[0].includes("line3"), "攒片不得丢内容");
}
{
  const chunks = splitForMachineTranslation("第一句。第二句。".repeat(120));
  check(chunks.length >= 2 && chunks.every((chunk) => chunk.length <= 450), "无换行长中文也要按句切");
}

/* ── 第 1 层：API 精修 ────────────────────────────────────────── */

{
  let requested = "";
  const fakeFetch = (async (_url: unknown, init?: { body?: string }) => {
    requested = String(init?.body || "");
    return jsonResponse({ choices: [{ message: { content: "Hello, please send the quotation." } }] });
  }) as typeof fetch;
  const result = await translateMail({
    text: "你好，请发送报价单。",
    engine: "auto",
    api: { name: "DeepSeek 主力", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk-test", model: "deepseek-chat" },
    fetchImpl: fakeFetch
  });
  check(result.tier === "ai", "auto 模式配置了 API 且成功时走 ai 层");
  check(result.engine.includes("DeepSeek 主力") && result.engine.includes("deepseek-chat"), `engine 必须含配置名与模型名（实际 ${result.engine}）`);
  check(result.engineNote.includes("API 翻译"), "engineNote 说明是 API 翻译");
  check(result.text.includes("Hello"), "译文取自 API 返回");
  check(requested.includes(TRANSLATOR_SYSTEM_PROMPT.slice(0, 30)), "请求体带插件同款系统提示词");
  check(requested.includes("deepseek-chat"), "请求体带模型名");
}

/* ── 第 2 层：机翻兜底（API 失败 / 无 API）────────────────────── */

{
  let myMemoryCalls = 0;
  const fakeFetch = (async (url: unknown) => {
    const target = String(url);
    if (target.startsWith("https://api.mymemory.translated.net/")) {
      myMemoryCalls += 1;
      return jsonResponse({ responseData: { translatedText: "你好" }, responseStatus: 200 });
    }
    return jsonResponse({ error: "boom" }, 500);
  }) as typeof fetch;
  const result = await translateMail({
    text: "Hello there",
    engine: "auto",
    api: { name: "坏配置", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk", model: "x" },
    fetchImpl: fakeFetch
  });
  check(result.tier === "mt", "auto 模式 API 失败必须静默降级到机翻");
  check(result.engine === "MyMemory 免费机翻", `机翻层 engine 固定为 MyMemory（实际 ${result.engine}）`);
  check(result.engineNote.includes("没有配置可用的翻译模型"), "engineNote 必须说明本机没有可用模型/API");
  check(myMemoryCalls >= 1, "机翻请求真实发出");
  check(result.sourceLang === "en" && result.targetLang === "zh-CN", "英文邮件自动译中文");
}

{
  // 用户红线场景：完全没有模型和 API —— 也要拿到译文并讲清是谁翻的
  const fakeFetch = (async (url: unknown) => {
    check(String(url).startsWith("https://api.mymemory.translated.net/"), "无 API 时直接走机翻端点");
    return jsonResponse({ responseData: { translatedText: "你好，请问报价多少？" }, responseStatus: 200 });
  }) as typeof fetch;
  const result = await translateMail({ text: "Hi, how much?", api: null, fetchImpl: fakeFetch });
  check(result.tier === "mt", "无 API 配置时走机翻");
  check(result.engineNote.includes("MyMemory"), "engineNote 点名 MyMemory");
}

{
  // 中文邮件 → 译英文，langpair 参数必须带 zh-CN
  let langpair = "";
  const fakeFetch = (async (url: unknown) => {
    langpair = new URL(String(url)).searchParams.get("langpair") || "";
    return jsonResponse({ responseData: { translatedText: "Hello" }, responseStatus: 200 });
  }) as typeof fetch;
  const result = await translateMail({ text: "你好", api: null, fetchImpl: fakeFetch });
  check(langpair === "zh-CN|en", `中文源 langpair 必须是 zh-CN|en（实际 ${langpair}）`);
  check(result.targetLang === "en", "中文源目标语言是 en");
}

/* ── 第 3 层：CLI 兜底 ────────────────────────────────────────── */

{
  const fakeFetch = (async () => jsonResponse({ responseData: null, responseStatus: 403, responseDetails: "quota" })) as typeof fetch;
  const result = await translateMail({
    text: "Hello there",
    api: null,
    fetchImpl: fakeFetch,
    runCli: async () => ({ text: "你好", model: "cli-model" }),
    cliLabel: "WorkBuddy CLI"
  });
  check(result.tier === "cli", "机翻失败时 CLI 兜底");
  check(result.engine === "WorkBuddy CLI", `CLI 层 engine 用调用方给的标签（实际 ${result.engine}）`);
  check(result.engineNote.includes("WorkBuddy CLI") && result.engineNote.includes("兜底"), "engineNote 说明 API 与机翻均不可用、由 CLI 兜底");
  check(result.text === "你好", "CLI 译文原样返回");
}

/* ── 协议白名单 ───────────────────────────────────────────────── */

{
  let apiCalled = false;
  const fakeFetch = (async (url: unknown) => {
    if (String(url).startsWith("https://api.mymemory.translated.net/")) {
      return jsonResponse({ responseData: { translatedText: "你好" }, responseStatus: 200 });
    }
    apiCalled = true;
    return jsonResponse({ choices: [{ message: { content: "x" } }] });
  }) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    engine: "auto",
    api: { name: "Gemini 配置", protocol: "gemini", baseUrl: "https://x.example.com", apiKey: "k", model: "m" },
    fetchImpl: fakeFetch
  });
  check(!apiCalled, "非 openai-compatible 协议不得拼 OpenAI 请求体");
  check(result.tier === "mt", "非兼容协议落到机翻");
}

/* ── 全部失败 → 报错 ──────────────────────────────────────────── */

{
  const fakeFetch = (async () => jsonResponse({}, 500)) as typeof fetch;
  await assert.rejects(
    translateMail({ text: "Hello", engine: "auto", api: null, fetchImpl: fakeFetch }),
    /翻译失败/,
    "auto 三条路全失败必须抛出可读错误"
  );
  passed += 1;
}

{
  // 默认机翻（不传 engine）：全链失败时错误信息要讲清是机翻挂了
  const fakeFetch = (async () => jsonResponse({}, 500)) as typeof fetch;
  await assert.rejects(
    translateMail({ text: "Hello", api: null, fetchImpl: fakeFetch }),
    /机翻失败/,
    "默认机翻失败时错误信息点名机翻"
  );
  passed += 1;
}

/* ── 翻译类型选择（默认机翻）────────────────────────────────── */

{
  // 显式选机翻：就算配了可用 API 也不许碰 API 端点
  let apiCalled = false;
  const fakeFetch = (async (url: unknown) => {
    if (String(url).startsWith("https://api.mymemory.translated.net/")) {
      return jsonResponse({ responseData: { translatedText: "你好" }, responseStatus: 200 });
    }
    apiCalled = true;
    return jsonResponse({ choices: [{ message: { content: "API 译文" } }] });
  }) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    engine: "mt",
    api: { name: "DeepSeek 主力", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk", model: "deepseek-chat" },
    fetchImpl: fakeFetch
  });
  check(!apiCalled, "显式选机翻时不得请求 API 端点");
  check(result.tier === "mt" && result.engine === "MyMemory 免费机翻", `显式机翻返回 MyMemory 标注（实际 ${result.engine}）`);
  check(result.engineNote.includes("MyMemory"), "显式机翻的 engineNote 点名 MyMemory");
}

{
  // 缺省（不传 engine）= 机翻：同上，不许碰 API
  let apiCalled = false;
  const fakeFetch = (async (url: unknown) => {
    if (String(url).startsWith("https://api.mymemory.translated.net/")) {
      return jsonResponse({ responseData: { translatedText: "你好" }, responseStatus: 200 });
    }
    apiCalled = true;
    return jsonResponse({});
  }) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    api: { name: "DeepSeek 主力", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk", model: "deepseek-chat" },
    fetchImpl: fakeFetch
  });
  check(!apiCalled && result.tier === "mt", "缺省 engine 默认走机翻");
}

{
  // 显式选 API：成功时标注「已按你的选择」
  const fakeFetch = (async () => jsonResponse({ choices: [{ message: { content: "你好，请发送报价单。" } }] })) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    engine: "api",
    api: { name: "DeepSeek 主力", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk", model: "deepseek-chat" },
    fetchImpl: fakeFetch
  });
  check(result.tier === "ai", "显式选 API 成功时走 ai 层");
  check(result.engineNote.includes("已按你的选择"), "显式 API 的 engineNote 写明是用户选择的");
}

{
  // 显式选 API 但没配置：如实报错，不悄悄换机翻
  const fakeFetch = (async (url: unknown) => {
    check(!String(url).startsWith("https://api.mymemory"), "API 选择失败时不得静默发机翻请求");
    return jsonResponse({}, 500);
  }) as typeof fetch;
  await assert.rejects(
    translateMail({ text: "Hello", engine: "api", api: null, fetchImpl: fakeFetch }),
    /没有配置可用的 API 翻译模型/,
    "显式选 API 无配置必须明确报错"
  );
  passed += 1;
}

{
  // 显式选 API 且调用失败：报错带原因，不发机翻请求
  const fakeFetch = (async () => jsonResponse({}, 503)) as typeof fetch;
  await assert.rejects(
    translateMail({
      text: "Hello",
      engine: "api",
      api: { name: "坏网关", protocol: "openai-compatible", baseUrl: "https://relay.example.com/v1", apiKey: "sk", model: "x" },
      fetchImpl: fakeFetch
    }),
    /API 翻译失败/,
    "显式选 API 调用失败必须报错不降级"
  );
  passed += 1;
}

{
  // 显式选 CLI 但没注入执行器：如实报错
  const fakeFetch = (async () => jsonResponse({}, 500)) as typeof fetch;
  await assert.rejects(
    translateMail({ text: "Hello", engine: "cli", api: null, fetchImpl: fakeFetch }),
    /CLI 翻译失败/,
    "显式选 CLI 无执行器必须明确报错"
  );
  passed += 1;
}

{
  // 乱传 engine 值：按机翻兜，不抛错
  const fakeFetch = (async (url: unknown) => {
    check(String(url).startsWith("https://api.mymemory"), "未知 engine 值按机翻处理");
    return jsonResponse({ responseData: { translatedText: "你好" }, responseStatus: 200 });
  }) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    // @ts-expect-error 故意乱传
    engine: "baidu",
    api: null,
    fetchImpl: fakeFetch
  });
  check(result.tier === "mt", "未知 engine 值落到机翻");
}

{
  // 机翻失败时显式机翻也允许 CLI 兜底（同为免费/本地通道）
  const fakeFetch = (async () => jsonResponse({ responseData: null, responseStatus: 403 })) as typeof fetch;
  const result = await translateMail({
    text: "Hello",
    engine: "mt",
    api: null,
    fetchImpl: fakeFetch,
    runCli: async () => ({ text: "你好" }),
    cliLabel: "WorkBuddy CLI"
  });
  check(result.tier === "cli" && result.engineNote.includes("MyMemory 机翻暂不可用"), "显式机翻失败时 CLI 兜底且说明原因");
}

{
  await assert.rejects(translateMail({ text: "   ", api: null }), /没有可翻译/, "空文本直接拒绝");
  passed += 1;
}

console.log(`\nmail-translate-test: ${passed} 项通过`);
