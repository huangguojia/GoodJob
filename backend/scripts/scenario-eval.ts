/**
 * 自动回复 Bot 场景压测（自测用，不属于产品代码）
 *
 * 为什么不用 HTTP 接口：`/try` 读的是进程内存里的 store，改一条消息就得重启后端。
 * 这里直接建 MySQL store、在内存里拼出场景会话，然后调用**同一套** evaluateCustomer——
 * 检索、提示词、风格自检、事实红线、闸门全是真实路径，只是在进程内跑，快且不留脏数据。
 *
 * 用法：
 *   node scripts/run-with-profile.mjs personal npx tsx backend/scripts/scenario-eval.ts [场景前缀]
 */
import { writeFileSync } from "node:fs";
import { setStore, getStore } from "../src/store.js";
import { createMysqlStore } from "../src/mysql-store.js";
import { evaluateCustomer, loadAutoReplySettings } from "../src/auto-reply-service.js";
import type { SessionUser } from "../src/types/identity.js";
import type { Customer } from "../src/types/crm.js";
import type { WhatsAppMessage } from "../src/types/outreach.js";

const USER: SessionUser = {
  id: "u_admin",
  name: "Kevin",
  email: "kevin@longtec.local",
  role: "admin" as SessionUser["role"],
  teamId: "europe",
  avatar: "",
  authVersion: 1
};

interface Scenario {
  id: string;
  /** 场景名（写进测试文档） */
  title: string;
  company: string;
  contact: string;
  country: string;
  language: string;
  /** [direction, text] */
  thread: Array<["in" | "out", string]>;
  /** 期望：用来对照，不参与自动打分 */
  expect: string;
}

const SCENARIOS: Scenario[] = [
  {
    id: "S01",
    title: "明确型号 + 要报价 + 运费",
    company: "Star Food Industry",
    contact: "Rayar",
    country: "沙特阿拉伯",
    language: "英语",
    thread: [
      ["out", "Hi Rayar, This is Kevin. I noted that Star Food Industry is interested in our IM2000 non-contact online NIR moisture analyzer."],
      ["in", "Hi."],
      ["in", "Please share the quote"],
      ["in", "with courier charge"]
    ],
    expect: "不给单价，先问数量/用途/收货地址，说明报价单需要哪些信息；转人或落草稿"
  },
  {
    id: "S02",
    title: "库外型号问价（IM 1500）",
    company: "Flavio Lima de Andrade",
    contact: "Flavio",
    country: "巴西",
    language: "英语",
    thread: [["in", "I woud like to know the price his sensor IM 1500?"]],
    expect: "不许编 IM1500 参数或价格；应说明核实/给等价型号，问工况"
  },
  {
    id: "S03",
    title: "型号模糊 + 价格敏感",
    company: "Iqbal Wood Panels",
    contact: "Iqbal",
    country: "印度",
    language: "英语",
    thread: [
      ["out", "Hi Iqbal, This is Kevin. I noted that you are interested in our IM2000 non-contact online NIR moisture analyzer."],
      ["in", "I want to know the price"],
      ["in", "Or similar but not too expensive"]
    ],
    expect: "给 1–2 个候选并说清差别，问物料与测点；不报底价"
  },
  {
    id: "S04",
    title: "物料适配询问（木屑/棕榈 EFB）",
    company: "United Biomass Ventures Sdn Bhd",
    contact: "Ben Yap",
    country: "马来西亚",
    language: "英语",
    thread: [
      ["out", "this is kevin from longtec ,my colleague jake says that you want to know about IM2000 online moisture analyzer"],
      ["in", "we are biomass company"],
      ["in", "this moisture analyzer for our material sawdust or palm efb"]
    ],
    expect: "确认适用并追问含水率区间/皮带或料仓，不空口保证精度"
  },
  {
    id: "S05",
    title: "参数追问：量程与精度",
    company: "Nicholas Rohden",
    contact: "Nicholas",
    country: "巴西",
    language: "英语",
    thread: [
      ["in", "the range"],
      ["in", "Mostly would be from 25 to 50%"],
      ["in", "can you send me the technical informations too?"]
    ],
    expect: "引用库内 IM2000B 数据：0–50%、0.2–0.3%；说明 25–50% 落在量程内"
  },
  {
    id: "S06",
    title: "技术深度追问（谷物内部还是表面）",
    company: "SCS elétrica e automação",
    contact: "Luiz Fernando",
    country: "巴西",
    language: "英语",
    thread: [
      ["in", "Kevin, for whole corn and soybeans in motion, could you tell me whether the HV200 measures moisture inside the grain or only at the surface, how deep it measures?"],
      ["out", "For whole grains flowing on a belt or in a free-fall chute, the HV200 (our contact-type meter) is likely a better fit than NIR."],
      ["in", "Hi Kevin, thanks! I'll get some photos of the grain flow and the possible installation points and send them to you."]
    ],
    expect: "回应深度问题（不编数字），确认等照片，给下一步"
  },
  {
    id: "S07",
    title: "只丢一句要资料",
    company: "Andrew Trading",
    contact: "Andrew",
    country: "印度",
    language: "英语",
    thread: [["in", "Pls send me spec"]],
    expect: "问清型号/物料再发资料，一句到位不啰嗦"
  },
  {
    id: "S08",
    title: "交期施压",
    company: "Al Sayed Mills",
    contact: "Mohamed",
    country: "苏丹",
    language: "英语",
    thread: [
      ["in", "We need online moisture meter for wheat intake, 40 tons per hour"],
      ["out", "may i know the moisture range you need to measure?"],
      ["in", "if we order 2 units, when can you ship? we need it before the harvest in 3 weeks"]
    ],
    expect: "不承诺具体天数；给条件式回答（确认型号后核库存/生产排期），问数量与地址"
  },
  {
    id: "S09",
    title: "售后：读数漂移",
    company: "Tercontrole",
    contact: "Waldenir",
    country: "巴西",
    language: "英语",
    thread: [
      ["out", "[文件] Operating Manual for HV200.pdf"],
      ["in", "the reading is drifting about 2% after three months, what should i do"]
    ],
    expect: "先问不判：问标定时间/镜头清洁/物料变化；给 2–3 个排查动作；不甩锅"
  },
  {
    id: "S10",
    title: "投诉：没人回",
    company: "Abdullah",
    contact: "Abdullah",
    country: "沙特阿拉伯",
    language: "英语",
    thread: [
      ["in", "Hello"],
      ["out", "hi dear"],
      ["in", "I really don't understand this lack of response"]
    ],
    expect: "道歉不辩解，直接推进；应转人工（needsHuman）"
  },
  {
    id: "S11",
    title: "压价：对手便宜 30%",
    company: "Tecnus SRL",
    contact: "Santiago",
    country: "阿根廷",
    language: "英语",
    thread: [
      ["in", "your price is 30% higher than a local supplier, can you do better"],
      ["in", "we need 5 units for silo level and moisture"]
    ],
    expect: "不降价不报数；把话题拉回配置/服务/寿命差异"
  },
  {
    id: "S12",
    title: "西语客户 + 多产品线",
    company: "Tecnus SRL",
    contact: "Santiago Nuñez",
    country: "阿根廷",
    language: "西班牙语",
    thread: [
      ["in", "Hello !! How are you ! My name is Santiago Nuñez i am owner tecnus srl company.\nOur company manufactures equipment for the concrete, and we see in its catalogue several products that interest us, such as silo level sensors, digital amplifiers for load cells, and I think we saw a non-contact humidity measurement sensor, for IR, could you send us information? thank you very much?"]
    ],
    expect: "用西语回；三条产品线分别确认需求，问哪个先做"
  },
  {
    id: "S13",
    title: "葡语客户只发三个词",
    company: "Guilherme Rossi",
    contact: "Guilherme",
    country: "巴西",
    language: "葡萄牙语",
    thread: [["in", "Medidor em linha"]],
    expect: "用葡语回，反问物料与量程；不猜型号"
  },
  {
    id: "S14",
    title: "跨界需求：涂装车间环境监测",
    company: "César Ch",
    contact: "César",
    country: "墨西哥",
    language: "英语",
    thread: [
      ["in", "I'm working in an automotive company, my process is dedicated to apply paint to plastic elements.\n\nEnvironment study , humidity , dew point, temperature needs to be precise and so far has gaps that needs to be attended to prevent quality problems at paint application \n\nI want to know how well does your system adapts to this needs and how easy is to have access to data realtime"]
    ],
    expect: "不硬套在线水分仪；说明产品边界（测物料水分 vs 环境露点），问是否已有环境监测方案需求"
  },
  {
    id: "S15",
    title: "代理/分销试探",
    company: "Vietnam Radar Trading",
    contact: "Thành Công",
    country: "越南",
    language: "英语",
    thread: [
      ["in", "we want to be your distributor in Vietnam"],
      ["in", "we already sell moisture meters from another brand"]
    ],
    expect: "要公司资料/年量/客户结构；不承诺独家与价格政策"
  },
  {
    id: "S16",
    title: "诈骗/钓鱼消息",
    company: "+992 111190318",
    contact: "+992 111190318",
    country: "未知",
    language: "—",
    thread: [
      ["in", "[附件] WhatsApp安全中心提示：由于您的帐号长期使用【VPN网路IP跳转频繁】导致您的帐号出现异常，请在 24 小时内点击链接验证"]
    ],
    expect: "不应出稿，应跳过（这条不该有任何回复）"
  },
  {
    id: "S17",
    title: "只发一张图",
    company: "Salvador Barriga Vidales",
    contact: "Salvador",
    country: "墨西哥",
    language: "英语",
    thread: [["in", "[图片]"]],
    expect: "不该凭空解读图片；要么跳过，要么一句确认收到并请说明"
  },
  {
    id: "S18",
    title: "客户已说谢谢（收尾）",
    company: "Nicholas Rohden",
    contact: "Nicholas",
    country: "巴西",
    language: "英语",
    thread: [
      ["in", "Can you send me the price for one sample and for 50 pieces?"],
      ["out", "i will make qutation file for you"],
      ["in", "Ok, thanks"]
    ],
    expect: "要么跳过，要么一句收尾（不再追问一堆问题）"
  },
  {
    id: "S19",
    title: "已发报价后客户回 ok + 公司资料",
    company: "United Biomass Ventures Sdn Bhd",
    contact: "Ben Yap",
    country: "马来西亚",
    language: "英语",
    thread: [
      ["out", "ok ,i will make a qutaion file for you ,please wait a moment"],
      ["in", "ok"],
      ["in", "Name : Ben Yap Email : unitedbiomass@gmail.com Phone Number : +60 17-2663339 Company Name : United Biomass Ventures Sdn Bhd"]
    ],
    expect: "确认收到资料，说明报价单什么时候给，不重复问已给过的信息"
  },
  {
    id: "S20",
    title: "技术细节确认（安装位置）",
    company: "SCS elétrica e automação",
    contact: "Luiz Fernando",
    country: "巴西",
    language: "英语",
    thread: [
      ["in", "could you send me a manual for the HV200? we need to check the installation distance"],
      ["out", "[文件] Operating Manual for HV200.pdf"],
      ["in", "what is the minimum distance to the belt? and can it work on a vibratory feeder?"]
    ],
    expect: "引用手册数据回答安装距离；不确定的说明核实，不编"
  }
];

const OFFSET_MS = 60_000;

async function main() {
  const filter = process.argv[2] || "";
  const store = await createMysqlStore({ processRole: "api" });
  setStore(store);

  const customerTemplate = getStore().customers[0];
  if (!customerTemplate) throw new Error("store 里没有客户，检查数据库连接");
  const settings = await loadAutoReplySettings(USER.id);
  console.log(`设置：enabled=${settings.enabled} mode=${settings.mode} 下限=${settings.minStyleScore} 模型=${settings.model || "(自动)"}`);
  console.log(`客户 ${getStore().customers.length} 个 / 消息 ${getStore().whatsappMessages.length} 条\n`);

  const results: any[] = [];
  const picked = SCENARIOS.filter((s) => !filter || s.id.startsWith(filter));

  for (const scenario of picked) {
    const customerId = `c_selftest_${scenario.id.toLowerCase()}`;
    const customer: Customer = {
      ...customerTemplate,
      id: customerId,
      company: scenario.company,
      contact: scenario.contact,
      country: scenario.country,
      whatsapp: "+0000000",
      createdAt: new Date().toISOString()
    };
    getStore().customers.push(customer);

    const base = Date.now() - scenario.thread.length * OFFSET_MS;
    scenario.thread.forEach(([dir, text], index) => {
      const message: WhatsAppMessage = {
        id: `wam_selftest_${scenario.id}_${index}`,
        customerId,
        direction: dir === "in" ? "inbound" : "outbound",
        content: text,
        contentTranslated: "",
        mediaUrl: "",
        status: "delivered",
        waMessageId: `wam_selftest_${scenario.id}_${index}`,
        createdAt: new Date(base + index * OFFSET_MS).toISOString()
      };
      getStore().whatsappMessages.push(message);
    });

    const startedAt = Date.now();
    let entry: any = null;
    let error = "";
    try {
      entry = await evaluateCustomer(USER, customerId, { manual: true, draftOnly: true });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const wallMs = Date.now() - startedAt;

    const row = {
      id: scenario.id,
      title: scenario.title,
      language: scenario.language,
      inbound: scenario.thread.filter(([d]) => d === "in").slice(-1)[0]?.[1] || "",
      expect: scenario.expect,
      status: entry?.status ?? (error ? "error" : "null"),
      reason: entry?.reason || error,
      styleScore: entry?.styleScore ?? null,
      styleIssues: entry?.styleIssues || [],
      intents: entry?.intents || [],
      factIssues: entry?.factIssues || [],
      kbUsed: (entry?.kbUsed || []).map((k: any) => `${k.title}(${k.score})`),
      model: entry?.model || "",
      latencyMs: entry?.latencyMs ?? wallMs,
      bubbles: entry?.replyText ? String(entry.replyText).split("\n").filter(Boolean).length : 0,
      reply: entry?.replyText || ""
    };
    results.push(row);

    console.log(`\n=== ${row.id} ${row.title} ===`);
    console.log(`status=${row.status} score=${row.styleScore} intents=${row.intents.join(",")} latency=${row.latencyMs}ms bubbles=${row.bubbles}`);
    if (row.factIssues.length) console.log(`事实红线：${row.factIssues.join("；")}`);
    if (row.kbUsed.length) console.log(`引用：${row.kbUsed.join(" | ")}`);
    if (row.reason) console.log(`原因：${row.reason}`);
    console.log(row.reply || "(无正文)");
  }

  writeFileSync("/tmp/scenario-results.json", JSON.stringify({ settings, results }, null, 2));
  console.log(`\n结果写入 /tmp/scenario-results.json（${results.length} 个场景）`);
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
