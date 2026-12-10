// 建表入口：按固定顺序调用 4 段（顺序不可调整）
import { ensureSchemaPart1 } from "./01-core.js";
import { ensureSchemaPart2 } from "./02-crm.js";
import { ensureSchemaPart3 } from "./03-trade.js";
import { ensureSchemaPart4 } from "./04-prospect-agent.js";
import mysql from "mysql2/promise";

export async function ensureSchema(pool: mysql.Pool) {
  await ensureSchemaPart1(pool);
  await ensureSchemaPart2(pool);
  await ensureSchemaPart3(pool);
  await ensureSchemaPart4(pool);
}
