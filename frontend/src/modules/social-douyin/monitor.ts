/**
 * 抖音工作台 · 60 秒轮询（全局唯一一条）
 *
 * 为什么要单例：这个快照同时喂侧栏角标、授权倒计时、tab 角标、今日待办。
 * 若每个 tab 各起一条轮询，切三次 tab 就是三条线程同时打同一个串行 CLI 队列。
 *
 * 停止点：离开抖音视图时由 prototype-api 的 activateNavView 调 stopDouyinMonitor()。
 * 自检断言（frontend/src/self-test.ts）会检查本文件里只有一处定时器创建。
 */
import { douyinApi, type DouyinMonitorSnapshot } from "./api";

let timer: number | null = null;
let ticking = false;
let latest: DouyinMonitorSnapshot | null = null;

export function startDouyinMonitor(): void {
  if (timer !== null) return; // 单例守卫：重复进入视图不叠加
  timer = window.setInterval(() => void tick(), 60_000);
  void tick();
}

export function stopDouyinMonitor(): void {
  if (timer === null) return;
  window.clearInterval(timer);
  timer = null;
}

export function isDouyinMonitorRunning(): boolean {
  return timer !== null;
}

/** tab 角标读这个缓存，不再额外发请求 */
export function readMonitorSnapshot(): DouyinMonitorSnapshot | null {
  return latest;
}

export function readMonitorCounts(): DouyinMonitorSnapshot["counts"] {
  return latest?.counts ?? { videos: 0, pendingDrafts: 0, unrepliedComments: 0, sentToday: 0 };
}

/** 手工触发一次（授权完成 / 确认发送后需要立刻刷新角标，不等 60 秒） */
export async function refreshNow(): Promise<void> {
  await tick();
}

async function tick(): Promise<void> {
  if (ticking || document.hidden) return;
  ticking = true;
  try {
    applySnapshot(await douyinApi.monitor());
  } catch {
    // 授权过期等状态由 authStatus 字段体现；这里不 toast，否则每分钟弹一次
  } finally {
    ticking = false;
  }
}

function applySnapshot(snapshot: DouyinMonitorSnapshot): void {
  latest = snapshot;

  const badge = document.querySelector<HTMLElement>("#socialNavBadge");
  if (badge) {
    const total = snapshot.counts.pendingDrafts + snapshot.counts.unrepliedComments;
    badge.hidden = total <= 0;
    badge.textContent = total > 99 ? "99+" : String(total);
  }

  document.querySelectorAll<HTMLElement>("[data-sdy-count]").forEach((node) => {
    const key = node.dataset.sdyCount as keyof DouyinMonitorSnapshot["counts"];
    node.textContent = String(snapshot.counts[key] ?? 0);
  });

  document.querySelectorAll<HTMLElement>("[data-sdy-auth]").forEach((node) => {
    node.dataset.status = snapshot.authStatus;
    node.textContent = authLabel(snapshot);
  });
}

export function authLabel(snapshot: DouyinMonitorSnapshot | null): string {
  if (!snapshot) return "读取中…";
  if (snapshot.authStatus === "valid") {
    const left = snapshot.secondsLeft ?? 0;
    if (left <= 0) return "授权已过期";
    if (left <= 7_200) return `授权 ${formatLeft(left)}后过期，建议续期`;
    return `授权有效 · 剩余 ${formatLeft(left)}`;
  }
  if (snapshot.authStatus === "expired") return "授权已过期，请重新扫码";
  if (snapshot.authStatus === "invalid") return "授权无效，需要重新扫码";
  return "尚未授权";
}

export function formatLeft(seconds: number): string {
  if (seconds <= 0) return "0 分钟";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  return `${Math.max(1, minutes)} 分钟`;
}
