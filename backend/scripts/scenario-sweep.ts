/**
 * 全量客户「体检」：不调模型，只跑确定性层。
 *
 * 回答三个问题：
 *   1. 123 个客户里，真正需要回复的有几条？（其余是空消息、诈骗、纯图、收尾）
 *   2. 意图与语言分布是什么？漏判在哪？
 *   3. 知识库覆盖度：哪些客户问的点库里没有。
 *
 * 用法：node scripts/run-with-profile.mjs personal npx tsx backend/scripts/scenario-sweep.ts
 */
import { writeFileSync } from "node:fs";
import { setStore, getStore } from "../src/store.js";
import { createMysqlStore } from "../src/mysql-store.js";
import {
  guessLanguage,
  inboundContext,
  isPlaceholderMessage,
  knowledgeRecommendationForCustomer,
  looksLikeSpam
} from "../src/auto-reply-service.js";
import { detectIntents } from "../src/kevinsale.js";
import type { SessionUser } from "../src/types/identity.js";

const USER: SessionUser = {
  id: "u_admin",
  name: "Kevin",
  email: "kevin@longtec.local",
  role: "admin" as SessionUser["role"],
  teamId: "europe",
  avatar: "",
  authVersion: 1
};

/** 收尾类：客户只是道谢/确认，不该再追问一串问题 */
const CLOSING = /^(ok|okay|ok thanks|thanks|thank you|thx|noted|got it|sure|great|perfect|good|fine|yes|好的|谢谢|收到|行|可以)[.!\s]*$/i;

async function main() {
  const store = await createMysqlStore({ processRole: "api" });
  setStore(store);

  const rows: any[] = [];
  const customers = getStore().customers.filter((c) =>
    getStore().whatsappMessages.some((m) => m.customerId === c.id)
  );

  for (const customer of customers) {
    const msgs = getStore().whatsappMessages
      .filter((m) => m.customerId === customer.id)
      .sort((a, b) => Date.parse(a.createdAt || "") - Date.parse(b.createdAt || ""));
    const lastInbound = [...msgs].reverse().find((m) => m.direction === "inbound");
    if (!lastInbound) continue;
    const lastOutbound = [...msgs].reverse().find((m) => m.direction === "outbound");
    const pending = !lastOutbound || Date.parse(lastOutbound.createdAt || "") <= Date.parse(lastInbound.createdAt || "");
    const text = String(lastInbound.contentTranslated || lastInbound.content || "").trim();
    const context = inboundContext(msgs.slice(-6)) || text;

    let verdict = "reply";
    if (!text) verdict = "skip:empty";
    else if (looksLikeSpam(text)) verdict = "skip:spam";
    else if (isPlaceholderMessage(text)) verdict = "skip:placeholder";
    else if (CLOSING.test(text)) verdict = "skip:closing";
    else if (!pending) verdict = "skip:replied";

    let coverage: any = null;
    if (verdict === "reply") {
      try {
        coverage = await knowledgeRecommendationForCustomer(USER, customer.id);
      } catch (error) {
        coverage = { error: error instanceof Error ? error.message : String(error) };
      }
    }

    rows.push({
      id: customer.id,
      who: customer.company || customer.contact || customer.whatsapp || customer.id,
      country: customer.country,
      msgs: msgs.length,
      pending,
      lastInbound: text.slice(0, 120),
      language: text ? guessLanguage(text) : "",
      intents: text ? detectIntents(text) : [],
      verdict,
      contextChars: context.length,
      kbLevel: coverage?.coverage?.level || null,
      kbHitCount: coverage?.matches?.length ?? null,
      kbHits: (coverage?.matches || []).map((m: any) => `${m.title.slice(0, 28)}[${m.kind}/${m.score}]`),
      kbSignals: coverage?.coverage?.signals || [],
      kbMissing: coverage?.coverage?.missing || [],
      kbUnmatchedModels: coverage?.coverage?.unmatchedModels || []
    });
  }

  const count = (key: string) => {
    const map = new Map<string, number>();
    for (const row of rows) map.set(row[key], (map.get(row[key]) || 0) + 1);
    return Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]));
  };
  const intentCount = new Map<string, number>();
  for (const row of rows) for (const intent of row.intents) intentCount.set(intent, (intentCount.get(intent) || 0) + 1);

  const summary = {
    customersWithMessages: rows.length,
    verdicts: count("verdict"),
    languages: count("language"),
    intents: Object.fromEntries([...intentCount.entries()].sort((a, b) => b[1] - a[1])),
    kbLevels: count("kbLevel"),
    unmatchedModels: [...new Set(rows.flatMap((r) => r.kbUnmatchedModels))],
    missingSignals: [...new Set(rows.flatMap((r) => r.kbMissing))].slice(0, 40)
  };

  console.log(`带消息客户 ${getStore().customers.filter((c) => getStore().whatsappMessages.some((m) => m.customerId === c.id)).length} / 有入站 ${rows.length}`);
  writeFileSync("/tmp/sweep-results.json", JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\n明细写入 /tmp/sweep-results.json（${rows.length} 个客户）`);
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
