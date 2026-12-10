/** 内测操作审计：谁在什么时候把哪个名额/配置改成了什么 */
import { randomUUID } from "node:crypto";
import { betaPool } from "./beta-runtime.js";

export async function writeBetaAudit(input: {
  actorId: string;
  actorName?: string;
  action: string;
  target?: string;
  before?: unknown;
  after?: unknown;
}) {
  const pool = betaPool();
  if (!pool) return;
  await pool.query(
    `INSERT INTO beta_audit_logs
      (id, actor_id, actor_name, action, target, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NOW(3))`,
    [
      `baud-${randomUUID()}`,
      input.actorId,
      input.actorName || "",
      input.action,
      input.target || "",
      input.before === undefined ? null : JSON.stringify(input.before).slice(0, 20_000),
      input.after === undefined ? null : JSON.stringify(input.after).slice(0, 20_000)
    ]
  ).catch(() => undefined);
}
