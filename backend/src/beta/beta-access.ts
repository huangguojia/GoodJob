/**
 * 团队可用性懒判定：到期 / 封禁的团队在「登录」和「每次请求」都要被拦住。
 *
 * 不依赖到期扫描——扫描挂了也不会放人进来；扫描只负责把状态改到该有的样子并释放名额。
 */
import { BetaError } from "./beta-errors.js";
import { betaRuntimeReady, readBetaTeamState } from "./beta-runtime.js";

export async function assertBetaTeamUsable(teamId: string): Promise<void> {
  if (!teamId || !betaRuntimeReady()) return;
  const state = await readBetaTeamState(teamId);
  // 非内测团队完全不受影响：正式客户的历史 trial_expires_at 不能拿来当门禁
  if (!state.exists || !state.isBeta) return;
  if (state.expired) throw new BetaError(403, "TEAM_EXPIRED", "内测已结束，请联系管理员续期");
  if (state.status === "suspended") throw new BetaError(403, "TEAM_SUSPENDED", "该团队已被暂停，请联系管理员");
  if (state.status === "closed") throw new BetaError(403, "TEAM_EXPIRED", "该团队已关闭");
}
