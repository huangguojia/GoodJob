/**
 * 作品 tab
 *
 * 两个诚实点必须守住：
 * 1. 播放量列默认隐藏 —— 平台不给，只有导入创作者后台 CSV 才有值；
 * 2. 「带来询盘」列的表头要写明只统计带 gj_dy 标记的线索，否则用户会以为是全量。
 */
import { escapeHtml } from "../../shared";
import { toast } from "../../ui";
import type { DouyinVideoItem } from "../api";
import { douyinApi } from "../api";
import { refreshNow } from "../monitor";
import type { SdyContext } from "../page";
import { emptyState, fmtAmount, fmtDate, fmtNumber, fmtPercent, sdyIcon, sectionTitle } from "../ui-kit";

let showPlayColumn = false;
let expandedItemId = "";

export async function renderVideos(page: HTMLElement, ctx: SdyContext): Promise<void> {
  let items: DouyinVideoItem[] = [];
  let nextCursor: string | null = null;
  let refreshError = "";
  try {
    const result = await douyinApi.videos({ limit: 30 });
    items = result.items;
    nextCursor = result.nextCursor;
    refreshError = result.refreshError || "";
  } catch (error) {
    page.innerHTML = `<div class="sdy-page-inner">${shell(items, "", "", ctx, error)}</div>`;
    bind(page, ctx, items, "");
    return;
  }

  page.innerHTML = `<div class="sdy-page-inner">${shell(items, nextCursor, refreshError, ctx)}</div>`;
  bind(page, ctx, items, nextCursor || "");
}

function shell(
  items: DouyinVideoItem[],
  nextCursor: string | null,
  refreshError: string,
  ctx: SdyContext,
  error?: unknown
): string {
  const landingDomain = ctx.overview?.account.landingDomain || "";
  // 没有 CLI 时「同步作品」点了必然失败：空态里就别再给这个按钮，
  // 直接指到唯一能解决问题的地方（平台页的安装指引）。
  // health 为 null 也按"未装"处理 —— /health 在未安装时返回 503，api() 会抛。
  const noCli = !ctx.health?.cli?.installed;
  const header = `<header class="sdy-head">
    <div class="sdy-head-main">
      <span class="sdy-logo">${sdyIcon("play")}</span>
      <div><h1>作品</h1><p>互动数来自平台接口；播放层需要手工导入创作者后台数据</p></div>
    </div>
    <div class="sdy-head-status">
      <button type="button" class="sdy-btn" data-sdy-action="toggle-play" title="平台 CLI 不提供播放量">${showPlayColumn ? "隐藏播放量列" : "显示播放量列"}</button>
      <button type="button" class="sdy-btn" data-sdy-action="import-metrics">导入播放数据</button>
      <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="sync" ${noCli ? "disabled" : ""} title="${noCli ? "先安装 douyin-open-cli（见「平台」页）" : ""}">${sdyIcon("refresh")}同步作品</button>
    </div>
  </header>`;

  if (error) {
    return `${header}<div class="sdy-gate sdy-gate-error"><span class="sdy-gate-icon">${sdyIcon("alert")}</span>
      <div class="sdy-gate-body"><strong>读取作品失败</strong><p>${escapeHtml(error instanceof Error ? error.message : "未知错误")}</p>
      <button type="button" class="sdy-btn" data-sdy-action="reload">重试</button></div></div>`;
  }

  const body = items.length
    ? `<div class="sdy-table-wrap">
        <table class="sdy-table">
          <thead><tr>
            <th class="sdy-col-cover">封面</th>
            <th>标题</th>
            <th>发布</th>
            <th class="sdy-num">赞</th>
            <th class="sdy-num">评</th>
            <th class="sdy-num">藏</th>
            <th class="sdy-num">享</th>
            ${showPlayColumn ? '<th class="sdy-num" title="仅来自创作者后台导入">播放</th><th class="sdy-num">互动率</th>' : ""}
            <th class="sdy-num" title="仅统计落地页带 gj_dy 标记的线索">带来询盘</th>
            <th></th>
          </tr></thead>
          <tbody>${items.map((item) => row(item, landingDomain)).join("")}</tbody>
        </table>
      </div>
      ${nextCursor ? '<button type="button" class="sdy-btn sdy-more" data-sdy-action="more">加载更多</button>' : ""}
      ${refreshError ? `<p class="sdy-warn">刷新失败，显示的是上次缓存：${escapeHtml(refreshError)}</p>` : ""}`
    : emptyState({
        icon: "play",
        title: "还没有作品",
        hint: noCli
          ? "本机还没检测到 douyin-open-cli，装好后这里会自动出现列表（无需重启后端）"
          : "点「同步作品」从抖音拉取列表；首次同步需要先完成授权",
        action: noCli
          ? { label: "去「平台」页看安装指引", attr: 'data-sdy-action="goto-channels"' }
          : { label: "同步作品", attr: 'data-sdy-action="sync"' }
      });

  const noLanding = landingDomain
    ? ""
    : `<p class="sdy-footnote">「带来询盘」目前恒为 0：还没有配置归因落地页域名。<b>这是缺配置，不是没效果</b>——去「平台」页配好域名，发布的作品才会带上 <code>gj_dy</code> 参数。</p>`;

  return `${header}${sectionTitle("作品列表", `共 ${items.length} 条（缓存）`, "")}${body}${noLanding}`;
}

function row(item: DouyinVideoItem, landingDomain: string): string {
  const expanded = expandedItemId === item.itemId;
  const leads = landingDomain
    ? `${item.leads}${item.deals ? ` · 成交 ${item.deals}（${fmtAmount(item.amount)}）` : ""}`
    : "—";
  return `<tr class="${expanded ? "is-expanded" : ""}" data-item="${escapeHtml(item.itemId)}">
    <td class="sdy-col-cover">${item.coverUrl
      ? `<img src="${escapeHtml(item.coverUrl)}" alt="" loading="lazy" />`
      : `<span class="sdy-cover-fallback">${sdyIcon("play")}</span>`}</td>
    <td class="sdy-col-title">${escapeHtml(item.title || "（无标题）")}</td>
    <td class="sdy-nowrap">${fmtDate(item.publishedAt)}</td>
    <td class="sdy-num">${fmtNumber(item.digg)}</td>
    <td class="sdy-num">${fmtNumber(item.comment)}</td>
    <td class="sdy-num">${fmtNumber(item.collect)}</td>
    <td class="sdy-num">${fmtNumber(item.share)}</td>
    ${showPlayColumn
      ? `<td class="sdy-num">${item.playCount === null ? '<span title="平台不提供播放量；导入创作者后台数据后才有值">—</span>' : fmtNumber(item.playCount)}</td>
         <td class="sdy-num">${fmtPercent(item.engagementRate)}</td>`
      : ""}
    <td class="sdy-num sdy-leads">${escapeHtml(leads)}</td>
    <td class="sdy-row-actions">
      ${item.shareUrl ? `<a href="${escapeHtml(item.shareUrl)}" target="_blank" rel="noreferrer" class="sdy-link">打开</a>` : ""}
      <button type="button" class="sdy-link" data-sdy-action="toggle-detail" data-item="${escapeHtml(item.itemId)}">${expanded ? "收起" : "详情"}</button>
    </td>
  </tr>
  ${expanded ? `<tr class="sdy-detail-row"><td colspan="${showPlayColumn ? 10 : 8}" data-detail="${escapeHtml(item.itemId)}"><span class="sdy-spinner"></span>正在读取详情…</td></tr>` : ""}`;
}

function bind(page: HTMLElement, ctx: SdyContext, items: DouyinVideoItem[], nextCursor: string): void {
  page.onclick = async (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]");
    if (!target) return;
    const action = target.dataset.sdyAction || "";
    if (action === "toggle-play") {
      showPlayColumn = !showPlayColumn;
      await renderVideos(page, ctx);
      return;
    }
    if (action === "goto-channels") {
      const { openSocialSection } = await import("../page");
      openSocialSection("channels");
      return;
    }
    if (action === "sync") {
      target.setAttribute("disabled", "disabled");
      try {
        const result = await douyinApi.syncVideos();
        toast(`已同步 ${result.written} 条作品`, "success");
        await refreshNow();
        await renderVideos(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "同步失败", "error");
        target.removeAttribute("disabled");
      }
      return;
    }
    if (action === "import-metrics") {
      openImportDialog(page, ctx);
      return;
    }
    if (action === "toggle-detail") {
      const itemId = target.dataset.item || "";
      expandedItemId = expandedItemId === itemId ? "" : itemId;
      await renderVideos(page, ctx);
      if (expandedItemId) await fillDetail(page, itemId);
      return;
    }
    if (action === "reload") {
      await renderVideos(page, ctx);
      return;
    }
    if (action === "more") {
      // 追加下一页：用 cursor 而不是 offset，避免同步期间插入新行导致重复
      try {
        const result = await douyinApi.videos({ limit: 30, cursor: nextCursor });
        items.push(...result.items);
        await renderVideos(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "加载更多失败", "error");
      }
    }
  };
}

async function fillDetail(page: HTMLElement, itemId: string): Promise<void> {
  const cell = page.querySelector<HTMLElement>(`[data-detail="${CSS.escape(itemId)}"]`);
  if (!cell) return;
  try {
    const detail = await douyinApi.videoDetail(itemId);
    const comments = detail.topComments;
    cell.innerHTML = `<div class="sdy-detail">
      <div class="sdy-detail-facts">
        <span>互动合计 <b>${fmtNumber(detail.item.interactions)}</b></span>
        <span>播放 <b>${detail.item.playCount === null ? "—（未导入）" : fmtNumber(detail.item.playCount)}</b></span>
        <span>完播率 <b>${detail.item.finishRate === null ? "—（未导入）" : fmtPercent(detail.item.finishRate)}</b></span>
      </div>
      <div class="sdy-detail-comments">
        <strong>高赞评论</strong>
        ${comments.length
          ? `<ul>${comments.map((comment) => `<li><span>${escapeHtml(comment.authorName || "匿名")}</span>${escapeHtml(comment.text || "")}<em>${comment.likeCount} 赞${comment.replied ? " · 已回" : ""}</em></li>`).join("")}</ul>`
          : '<p class="sdy-note">还没有评论缓存，去「评论」页同步该作品的评论。</p>'}
      </div>
    </div>`;
  } catch (error) {
    cell.innerHTML = `<p class="sdy-warn">${escapeHtml(error instanceof Error ? error.message : "读取详情失败")}</p>`;
  }
}

/** 导入创作者后台 CSV：只认三列，多了不看，少了报清楚 */
function openImportDialog(page: HTMLElement, ctx: SdyContext): void {
  const backdrop = document.createElement("div");
  backdrop.className = "sdy-modal-backdrop";
  const today = new Date();
  const from = new Date(today.getTime() - 30 * 86_400_000);
  const iso = (date: Date) => date.toISOString().slice(0, 10);
  backdrop.innerHTML = `<div class="sdy-modal" role="dialog" aria-modal="true" aria-label="导入播放数据">
    <header class="sdy-modal-head"><strong>导入播放数据</strong>
      <button type="button" class="sdy-modal-close" data-sdy-close aria-label="关闭">${sdyIcon("x")}</button></header>
    <div class="sdy-modal-body">
      <p class="sdy-modal-tip">从抖音创作者后台导出作品数据（CSV），表头需包含
        <code>item_id</code>、<code>play_count</code>，可选 <code>finish_rate</code>、<code>avg_duration</code>。
        导入只补播放层，不改动互动数。</p>
      <div class="sdy-field-row">
        <label>开始日期<input type="date" data-sdy-from value="${iso(from)}" /></label>
        <label>结束日期<input type="date" data-sdy-to value="${iso(today)}" /></label>
      </div>
      <label class="sdy-field-file">选择 CSV 文件<input type="file" accept=".csv,text/csv" data-sdy-file /></label>
      <p class="sdy-note" data-sdy-parse-hint></p>
    </div>
    <footer class="sdy-modal-foot">
      <button type="button" class="sdy-btn" data-sdy-close>取消</button>
      <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-import disabled>导入</button>
    </footer>
  </div>`;
  document.body.appendChild(backdrop);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop || (event.target as HTMLElement | null)?.closest("[data-sdy-close]")) backdrop.remove();
  });

  let rows: Array<{ itemId: string; playCount: number; finishRate: number; avgDuration: number }> = [];
  const hint = backdrop.querySelector<HTMLElement>("[data-sdy-parse-hint]")!;
  const importBtn = backdrop.querySelector<HTMLButtonElement>("[data-sdy-import]")!;
  backdrop.querySelector<HTMLInputElement>("[data-sdy-file]")!.addEventListener("change", async (event) => {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = await file.text();
    const parsed = parseMetricsCsv(text);
    rows = parsed.rows;
    hint.textContent = parsed.error ? parsed.error : `已解析 ${rows.length} 行`;
    importBtn.disabled = !rows.length;
  });

  importBtn.onclick = async () => {
    const fromValue = backdrop.querySelector<HTMLInputElement>("[data-sdy-from]")!.value;
    const toValue = backdrop.querySelector<HTMLInputElement>("[data-sdy-to]")!.value;
    importBtn.disabled = true;
    try {
      const result = await douyinApi.importMetrics({ periodStart: fromValue, periodEnd: toValue, rows });
      toast(`已导入 ${result.imported} 条播放数据`, "success");
      backdrop.remove();
      await renderVideos(page, ctx);
    } catch (error) {
      toast(error instanceof Error ? error.message : "导入失败", "error");
      importBtn.disabled = false;
    }
  };
}

export function parseMetricsCsv(text: string): {
  rows: Array<{ itemId: string; playCount: number; finishRate: number; avgDuration: number }>;
  error?: string;
} {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim());
  if (lines.length < 2) return { rows: [], error: "文件里没有数据行" };
  const header = splitCsvLine(lines[0]).map((cell) => cell.trim().toLowerCase());
  const indexOf = (names: string[]) => header.findIndex((cell) => names.includes(cell));
  const idIndex = indexOf(["item_id", "itemid", "作品id", "视频id", "aweme_id"]);
  const playIndex = indexOf(["play_count", "playcount", "播放量", "播放"]);
  const finishIndex = indexOf(["finish_rate", "finishrate", "完播率"]);
  const durationIndex = indexOf(["avg_duration", "avgduration", "平均播放时长"]);
  if (idIndex < 0 || playIndex < 0) {
    return { rows: [], error: "表头缺列：至少需要 item_id 与 play_count" };
  }
  const rows: Array<{ itemId: string; playCount: number; finishRate: number; avgDuration: number }> = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const itemId = (cells[idIndex] || "").trim();
    if (!itemId) continue;
    const playCount = Number(cells[playIndex] || 0);
    if (!Number.isFinite(playCount)) continue;
    let finishRate = finishIndex >= 0 ? Number(String(cells[finishIndex] || "").replace("%", "")) : 0;
    if (!Number.isFinite(finishRate)) finishRate = 0;
    // 后台导出常给百分数（43.2），这里统一收敛到 0~1
    if (finishRate > 1) finishRate = finishRate / 100;
    const avgDuration = durationIndex >= 0 ? Number(cells[durationIndex] || 0) : 0;
    rows.push({
      itemId,
      playCount: Math.max(0, Math.round(playCount)),
      finishRate: Math.min(1, Math.max(0, finishRate)),
      avgDuration: Number.isFinite(avgDuration) ? Math.max(0, avgDuration) : 0
    });
  }
  return rows.length ? { rows } : { rows: [], error: "没有解析出有效数据行（检查 item_id 是否为空）" };
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}
