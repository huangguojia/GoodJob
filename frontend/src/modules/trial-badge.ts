/**
 * 顶栏「内测倒计时」。
 *
 * 需求（2026-11-19 用户）：登录后右上角要能看到账号还剩多久到期（内测体验期 24 小时）。
 * 口径与后端 /api/beta/me 一致，只有 beta_registrations 里的团队才显示；
 * 普通账号、平台管理员一律 hidden，避免给正式用户造成「我的账号也要过期」的误解。
 *
 * 只用一个 60 秒定时器（页面隐藏时跳过），不复用登录页那个名额轮询：
 * 那个定时器在登录成功后就被 resetBetaLoginTab 停掉了。
 */
import { qs } from "./shared";
import { api, toast } from "./ui";

interface BetaMe {
  beta: boolean;
  expiresAt?: string;
  hoursLeft?: number;
  seatNo?: number;
  expired?: boolean;
}

const ANNOUNCE_KEY = "gj_trial_announced";
let latest: BetaMe | null = null;
let ticker: number | null = null;

function humanize(ms: number) {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} 分钟`;
  return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
}

function renderChip() {
  const chip = qs<HTMLButtonElement>("#trialChip");
  const text = qs<HTMLElement>("#trialChipText");
  if (!chip || !text) return;
  const expiresAt = latest?.beta ? String(latest.expiresAt || "") : "";
  const at = Date.parse(expiresAt);
  if (!expiresAt || !Number.isFinite(at)) {
    chip.hidden = true;
    chip.classList.remove("is-soon", "is-expired");
    return;
  }
  const left = at - Date.now();
  const expired = left <= 0;
  chip.hidden = false;
  chip.classList.toggle("is-expired", expired);
  chip.classList.toggle("is-soon", !expired && left <= 6 * 3_600_000);
  text.textContent = expired ? "内测已到期" : `内测剩余 ${humanize(left)}`;
  chip.title = expired
    ? `内测体验已于 ${new Date(at).toLocaleString("zh-CN")} 到期，数据保留 30 天`
    : `内测账号到期时间：${new Date(at).toLocaleString("zh-CN")}（体验期 24 小时，到期后数据保留 30 天）`;
}

/** 拉一次状态并刷新顶栏；announce=true 时若剩余不足 24 小时会弹一次提醒（每次到期周期只弹一次）。 */
export async function refreshTrialBadge(announce = false) {
  const chip = qs<HTMLButtonElement>("#trialChip");
  if (!document.body.classList.contains("is-authenticated")) {
    latest = null;
    if (chip) chip.hidden = true;
    return;
  }
  try {
    const me = await api<BetaMe>("/api/beta/me", { method: "GET", cache: "no-store" });
    latest = me?.beta ? me : null;
  } catch {
    latest = null;
  }
  renderChip();
  if (!announce || !latest?.expiresAt) return;
  const left = Date.parse(latest.expiresAt) - Date.now();
  if (!(left > 0)) return;
  const stamp = latest.expiresAt;
  try {
    if (sessionStorage.getItem(ANNOUNCE_KEY) === stamp) return;
    sessionStorage.setItem(ANNOUNCE_KEY, stamp);
  } catch {
    // 隐私模式下 sessionStorage 可能不可用：宁可多弹一次也不要漏提醒
  }
  toast(`内测账号 ${humanize(left)}后到期（${new Date(stamp).toLocaleString("zh-CN")}），到期后数据保留 30 天`, "warn");
}

export function initTrialBadge() {
  qs<HTMLElement>("#trialChip")?.addEventListener("click", () => {
    if (!latest?.beta || !latest.expiresAt) return;
    const at = Date.parse(latest.expiresAt);
    const left = at - Date.now();
    toast(
      left > 0
        ? `内测体验还剩 ${humanize(left)}，将于 ${new Date(at).toLocaleString("zh-CN")} 到期；到期后账号停用、数据保留 30 天。`
        : "内测体验已到期，账号已停用；已录入的数据保留 30 天，联系管理员可延长。",
      left > 0 ? "info" : "warn"
    );
  });
  if (ticker !== null) window.clearInterval(ticker);
  ticker = window.setInterval(() => {
    if (document.hidden || !document.body.classList.contains("is-authenticated")) return;
    void refreshTrialBadge();
  }, 60_000);
}
