/**
 * 抖音工作台 · 页面骨架、二级导航与 tab 分发
 *
 * 结构照邮件中心的 mail-center/page.ts：侧栏只有一个「社媒 → 抖音」入口，
 * 进视图后靠内部胶囊切页。样式直接复用 .msn-tab（不复制一份 .sst-tab），
 * 因为这里要的正是"和邮件中心一模一样"，复制会随时间漂移成两套视觉。
 */
import { escapeHtml, qs, qsa } from "../shared";
import { toast } from "../ui";
import { douyinApi, type DouyinHealth, type DouyinOverview } from "./api";
import { authGateBlock, cliMissingBlock, sdyIcon } from "./ui-kit";
import { readMonitorCounts, startDouyinMonitor } from "./monitor";
import { renderOverview } from "./tabs/overview";
import { renderVideos } from "./tabs/videos";
import { renderPublish } from "./tabs/publish";
import { renderComments } from "./tabs/comments";
import { renderReply } from "./tabs/reply";
import { renderRadar } from "./tabs/radar";
import { renderAvatarPlaceholder } from "./tabs/avatar";
import { renderChannels } from "./tabs/channels";

export interface SocialSectionItem {
  key: string;
  label: string;
  icon: string;
  gear?: boolean;
}

export const SOCIAL_SECTION_ITEMS: SocialSectionItem[] = [
  { key: "overview", label: "概览", icon: "gauge" },
  { key: "videos", label: "作品", icon: "play" },
  { key: "publish", label: "发布", icon: "upload" },
  { key: "comments", label: "评论", icon: "chat" },
  // 不叫「自动回复」：这个功能真实的日常是"每天早上先扫码，再一条条确认"，
  // 叫自动回复会让人以为可以不看就发出去（审核 B2）。
  { key: "reply", label: "待回评论", icon: "bolt" },
  { key: "radar", label: "选题雷达", icon: "radar" },
  { key: "avatar", label: "AI 分身", icon: "spark" },
  { key: "channels", label: "平台", icon: "gear", gear: true }
];

const TAB_STORAGE_KEY = "gj_douyin_tab";
const VALID_TABS = new Set(SOCIAL_SECTION_ITEMS.map((item) => item.key));

function readStoredTab(): string {
  try {
    const raw = sessionStorage.getItem(TAB_STORAGE_KEY) || "";
    return VALID_TABS.has(raw) ? raw : "overview";
  } catch {
    return "overview";
  }
}

/**
 * tab 状态持久化到 sessionStorage：用户在「待回评论」填到一半刷新，
 * 不能回到概览（草稿里填的字会全丢）。邮件中心存内存状态是因为它没有写操作。
 */
export const socialDouyinState: { tab: string } = { tab: readStoredTab() };

export interface SdyContext {
  overview: DouyinOverview | null;
  health: DouyinHealth | null;
}

function badgeFor(key: string): string {
  const counts = readMonitorCounts();
  const value = key === "comments" ? counts.unrepliedComments : key === "reply" ? counts.pendingDrafts : 0;
  return value ? `<em>${value > 99 ? "99+" : value}</em>` : "";
}

export function renderSocialSectionNav(): void {
  const current = socialDouyinState.tab;
  qsa<HTMLElement>(".social-section-nav").forEach((nav) => {
    const tabs = SOCIAL_SECTION_ITEMS.filter((item) => !item.gear)
      .map(
        (item) => `<button type="button" class="msn-tab ${item.key === current ? "is-active" : ""}"
          data-sst="${item.key}" role="tab" aria-selected="${item.key === current}">
          ${sdyIcon(item.icon)}${escapeHtml(item.label)}${badgeFor(item.key)}
        </button>`
      )
      .join("");
    const gear = SOCIAL_SECTION_ITEMS.find((item) => item.gear);
    nav.innerHTML = `<div class="msn-tabs" role="tablist" aria-label="社媒">${tabs}</div>
      <span class="msn-spacer"></span>
      ${gear ? `<button type="button" class="msn-gear ${gear.key === current ? "is-active" : ""}" data-sst="${gear.key}">${sdyIcon(gear.icon)}${escapeHtml(gear.label)}</button>` : ""}`;
    // 用 onclick 赋值而非 addEventListener：每次切页都重渲染，后者会一层层叠加
    nav.onclick = (event) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sst]");
      if (!button) return;
      openSocialSection(button.dataset.sst || "");
    };
  });
}

export function openSocialSection(key: string): void {
  if (!VALID_TABS.has(key)) return;
  if (socialDouyinState.tab === key) {
    renderSocialSectionNav();
    return;
  }
  socialDouyinState.tab = key;
  try {
    sessionStorage.setItem(TAB_STORAGE_KEY, key);
  } catch {
    // 无痕模式下 sessionStorage 会抛：持久化失败不影响切页
  }
  void renderSocialDouyinPage();
}

export async function renderSocialDouyinPage(): Promise<void> {
  const page = qs<HTMLElement>("#socialDouyinPage");
  if (!page) return;
  startDouyinMonitor(); // 单例守卫在 monitor 内部，重复调用无副作用
  renderSocialSectionNav(); // 首次进入视图时导航容器还是空的，必须在这里补一次

  const tab = socialDouyinState.tab;
  page.className = `sdy-page sdy-tab-${tab}`;
  switch (tab) {
    case "videos":
      return renderWithChrome(page, (ctx) => renderVideos(page, ctx));
    case "publish":
      return renderWithChrome(page, (ctx) => renderPublish(page, ctx));
    case "comments":
      return renderWithChrome(page, (ctx) => renderComments(page, ctx));
    case "reply":
      return renderWithChrome(page, (ctx) => renderReply(page, ctx));
    case "radar":
      return renderWithChrome(page, (ctx) => renderRadar(page, ctx));
    case "avatar":
      return renderWithChrome(page, (ctx) => renderAvatarPlaceholder(page, ctx));
    case "channels":
      return renderWithChrome(page, (ctx) => renderChannels(page, ctx));
    default:
      return renderWithChrome(page, (ctx) => renderOverview(page, ctx));
  }
}

/**
 * 统一外壳：先拿 health + overview，再决定给"未装 CLI / 未授权 / 正常内容"三种形态之一。
 * 这样每个 tab 都不必各写一遍这三种判断 —— 写八遍必然有八种不一致。
 */
async function renderWithChrome(page: HTMLElement, render: (ctx: SdyContext) => Promise<void>): Promise<void> {
  if (!page.dataset.sdyMounted) {
    page.innerHTML = `<div class="sdy-loading"><span class="sdy-spinner"></span>正在读取抖音账号…</div>`;
  }
  let health: DouyinHealth | null = null;
  let overview: DouyinOverview | null = null;
  try {
    health = await douyinApi.health();
  } catch {
    // 未安装时 /health 返回 503，api() 会抛；这里视为"未安装"，不算异常
    health = null;
  }
  const cliMissing = !health?.cli?.installed;
  // 「平台」页（安装指引 / CLI 健康度 / 落地页域名 / 合规红线）与「作品」页（读本地缓存）
  // 即使在 CLI 缺失时也必须能进：门控不能把唯一的出口也关掉 ——
  // 否则用户看到的永远是一张静态引导屏，装好没装好、域名在哪配全都无处可查。
  const alwaysOpen = socialDouyinState.tab === "channels" || socialDouyinState.tab === "videos";
  let overviewError: unknown = null;
  if (health?.cli?.installed || alwaysOpen) {
    try {
      overview = await douyinApi.overview();
    } catch (error) {
      overviewError = error;
    }
  }
  page.dataset.sdyMounted = "1";

  if (overviewError && !alwaysOpen) {
    page.innerHTML = `<div class="sdy-page-inner">${errorBlock(overviewError)}</div>`;
    bindGlobalActions(page);
    return;
  }

  if (cliMissing && !alwaysOpen) {
    page.innerHTML = `<div class="sdy-page-inner">${pageHeader()}${cliMissingBlock(health)}${cachedHint(overview)}</div>`;
    bindGlobalActions(page);
    return;
  }

  // 未授权：平台页（看授权详情与合规说明）与作品页（看已缓存数据）仍可进，
  // 其余页签先给授权引导 —— 它们全依赖实时平台数据，放进去只会得到一片空表。
  const needsAuth = !overview || overview.auth.status !== "valid";
  if (needsAuth && !alwaysOpen) {
    page.innerHTML = `<div class="sdy-page-inner">${pageHeader()}${authGateBlock()}${cachedHint(overview)}</div>`;
    bindGlobalActions(page);
    return;
  }

  const ctx: SdyContext = { overview, health };
  try {
    await render(ctx);
  } catch (error) {
    page.innerHTML = `<div class="sdy-page-inner">${errorBlock(error)}</div>`;
  }
  bindGlobalActions(page);
}

function cachedHint(overview: DouyinOverview | null): string {
  const videos = overview?.account.videos ?? 0;
  if (!videos) return "";
  return `<p class="sdy-cached-hint">已缓存 ${videos} 条作品与对应互动数，切到「作品」页仍可查看；价格/授权相关配置在「平台」页。</p>`;
}

function pageHeader(): string {
  return `<header class="sdy-head">
    <div class="sdy-head-main">
      <span class="sdy-logo">${sdyIcon("play")}</span>
      <div>
        <h1>抖音工作台</h1>
        <p>作品、评论、待回队列、发布与选题调研——数据来自本机 douyin-open-cli</p>
      </div>
    </div>
    <div class="sdy-head-status" data-sdy-auth></div>
  </header>`;
}

function errorBlock(error: unknown): string {
  const message = error instanceof Error ? error.message : "未知错误";
  return `<div class="sdy-gate sdy-gate-error">
    <span class="sdy-gate-icon">${sdyIcon("alert")}</span>
    <div class="sdy-gate-body">
      <strong>读取失败</strong>
      <p>${escapeHtml(message)}</p>
      <button type="button" class="sdy-btn" data-sdy-action="reload">重试</button>
    </div>
  </div>`;
}

/** 全局动作：任何 tab 里的授权按钮、重试按钮、扫码弹层都走这里 */
function bindGlobalActions(page: HTMLElement): void {
  page.onclick = (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]");
    if (!target) return;
    const action = target.dataset.sdyAction || "";
    if (action === "auth-begin") {
      void openAuthDialog();
      return;
    }
    if (action === "reload") {
      delete page.dataset.sdyMounted;
      void renderSocialDouyinPage();
    }
  };
}

/** 扫码授权弹层：不写进 modals/ 是因为它是运行时创建的，不是常驻 DOM */
async function openAuthDialog(): Promise<void> {
  let sessionId = "";
  const backdrop = document.createElement("div");
  backdrop.className = "sdy-modal-backdrop";
  backdrop.innerHTML = `<div class="sdy-modal" role="dialog" aria-modal="true" aria-label="抖音扫码授权">
    <header class="sdy-modal-head">
      <strong>扫码授权抖音</strong>
      <button type="button" class="sdy-modal-close" data-sdy-close aria-label="关闭">${sdyIcon("x")}</button>
    </header>
    <div class="sdy-modal-body">
      <p class="sdy-modal-tip">用抖音 App 扫码。授权会一次性申请 23 项权限（平台不支持只给只读），有效期 24 小时。</p>
      <div class="sdy-qr" data-sdy-qr><span class="sdy-spinner"></span>正在生成二维码…</div>
      <p class="sdy-qr-hint" data-sdy-qr-hint></p>
    </div>
    <footer class="sdy-modal-foot">
      <button type="button" class="sdy-btn" data-sdy-close>取消</button>
      <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-confirm disabled>我已扫码，完成授权</button>
    </footer>
  </div>`;
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
    if ((event.target as HTMLElement | null)?.closest("[data-sdy-close]")) close();
  });

  const qrBox = backdrop.querySelector<HTMLElement>("[data-sdy-qr]")!;
  const hintBox = backdrop.querySelector<HTMLElement>("[data-sdy-qr-hint]")!;
  const confirm = backdrop.querySelector<HTMLButtonElement>("[data-sdy-confirm]")!;

  try {
    const session = await douyinApi.authBegin();
    sessionId = session.sessionId;
    confirm.disabled = false;
    const qr = session.qr;
    if (qr.kind === "image" && qr.dataUrl) {
      qrBox.innerHTML = `<img src="${qr.dataUrl}" alt="抖音授权二维码" />`;
      hintBox.textContent = `二维码 ${Math.round(session.expiresInSec / 60)} 分钟内有效`;
    } else if (qr.kind === "ascii" && qr.text) {
      // CLI 只给终端字符画：原样等宽渲染 + 一行说明，不做"美化"伪造
      qrBox.innerHTML = `<pre class="sdy-qr-ascii">${escapeHtml(qr.text)}</pre>`;
      hintBox.textContent = "CLI 返回的是终端字符画，请用抖音 App 扫描这块区域";
    } else if (qr.kind === "link" && qr.url) {
      qrBox.innerHTML = `<a href="${escapeHtml(qr.url)}" target="_blank" rel="noreferrer">打开授权链接</a>`;
      hintBox.textContent = "点击打开授权页，完成后回来点下面的按钮";
    } else {
      qrBox.textContent = "CLI 未返回可识别的二维码";
    }
  } catch (error) {
    qrBox.textContent = error instanceof Error ? error.message : "生成二维码失败";
    return;
  }

  confirm.onclick = async () => {
    if (!sessionId) return;
    confirm.disabled = true;
    confirm.textContent = "正在校验…";
    try {
      const result = await douyinApi.authComplete(sessionId);
      if (result.authStatus === "valid") {
        toast("授权成功", "success");
        close();
        void renderSocialDouyinPage();
      } else {
        toast("授权未完成，请重新扫码", "error");
        confirm.disabled = false;
        confirm.textContent = "我已扫码，完成授权";
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "校验失败", "error");
      confirm.disabled = false;
      confirm.textContent = "我已扫码，完成授权";
    }
  };
}
