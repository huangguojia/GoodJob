/**
 * 内测运行时装配。
 *
 * 单独成文件是为了避开循环依赖：mysql-store 需要它，而 routes/beta 又依赖 server-core，
 * 让 mysql-store 直接 import 路由模块会形成 mysql-store → routes → server-core → mysql-store 的环。
 */
import type mysql from "mysql2/promise";
import { readBetaConfig } from "./beta-config.js";
import { ensureSeatCapacity } from "./beta-schema.js";
import { setBetaPool } from "./beta-runtime.js";
import { startBetaSweeper } from "./beta-sweeper.js";

export async function bootstrapBetaRuntime(pool: mysql.Pool) {
  setBetaPool(pool);
  const config = await readBetaConfig({ force: true });
  await ensureSeatCapacity(pool, config.capacity);
  startBetaSweeper();
}
