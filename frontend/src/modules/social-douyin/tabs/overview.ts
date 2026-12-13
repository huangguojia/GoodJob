/**
 * 概览 tab
 *
 * 设计约束（照 DOUYIN-SOCIAL-DESIGN.md §6.0）：
 * - 不用白格子堆 KPI，用一条连续读数条；
 * - 折线的数据源必须是真实字段（/overview 的 trend），没有就不画；
 * - 播放层缺失时显示 — 并说明去哪看，绝不用点赞数乘系数估算。
 */
import { toast } from "../../ui";
import { ecLineChart } from "../../ec-charts";
import type { DouyinOverview } from "../api";
import { douyinApi } from "../api";
import { readMonitorSnapshot, refreshNow } from "../monitor";
import type { SdyContext } from "../page";
import {
  chip,
  emptyState,
  fmtAmount,
  fmtDate,
  fmtNumber,
  readingStrip,
  sdyIcon,
  sectionTitle
} from "../ui-kit";

export async function renderOverview(page: HTMLElement, ctx: SdyContext): Promise<void> {
  const overview = ctx.overview as DouyinOverview;
  const snapshot = readMonitorSnapshot();
  const trend = overview.trend || [];
  const attribution = overview.attribution;
  const hasAttribution = overview.account.landingDomain;

  const chart = trend.length
    ? ecLineChart({
        points: trend.map((day) => ({
          label: day.date.slice(5),
          values: [day.digg, day.comment, day.collect],
          tips: [`${day.date} 点赞 ${day.digg}`, `${day.date} 评论 ${day.comment}`, `${day.date} 收藏 ${day.collect}`]
        })),
        series: [{ color: "#4a8ef7", area: true }, { color: "#12a594" }, { color: "#df8a2c" }],
        height: 240,
        gridColor: "#eef3f2",
        labelColor: "#6a7975"
      })
    : "";

  page.innerHTML = `<div class="sdy-page-inner">
    ${pageHead(overview, snapshot?.authStatus === "expired")}

    ${readingStrip([
      { label: "近 7 日互动", value: fmtNumber(overview.kpi.interactions7d), tone: "brand", hint: "点赞 + 评论 + 收藏（作品发布日口径）" },
      { label: "待确认草稿", value: String(overview.kpi.pendingDrafts), tone: overview.kpi.pendingDrafts ? "amber" : undefined },
      { label: "未回复评论", value: String(overview.kpi.unrepliedComments), tone: overview.kpi.unrepliedComments ? "amber" : undefined },
      { label: "今日已回", value: String(overview.kpi.sentToday), tone: "green" },
      { label: "作品", value: String(overview.account.videos) },
      { label: "粉丝", value: fmtNumber(overview.account.followers) }
    ])}

    <div class="sdy-grid-2">
      <section class="sdy-card sdy-span-2">
        ${sectionTitle("近 30 日互动趋势", "按作品发布日聚合；不是抓取时间")}
        ${chart ? `<div class="sdy-chart">${chart}</div><div class="sdy-legend">
          <span><i style="background:#4a8ef7"></i>点赞</span>
          <span><i style="background:#12a594"></i>评论</span>
          <span><i style="background:#df8a2c"></i>收藏</span>
        </div>` : emptyState({ icon: "play", title: "还没有可统计的作品", hint: "同步作品后，这里会按发布日画出近 30 日互动曲线", action: { label: "去同步作品", attr: 'data-sdy-action="sync-videos"' } })}
      </section>

      <section class="sdy-card">
        ${sectionTitle("内容 → 询盘归因", "只统计落地页带 gj_dy 标记的线索")}
        ${hasAttribution ? `<div class="sdy-attr">
          <div class="sdy-attr-item"><span>带来线索</span><b>${attribution.leadsFromVideos}</b></div>
          <div class="sdy-attr-item"><span>成交</span><b>${attribution.dealsFromVideos}</b></div>
          <div class="sdy-attr-item"><span>成交金额</span><b>${fmtAmount(attribution.amountFromVideos)}</b></div>
        </div>
        <p class="sdy-note">覆盖 ${attribution.coveredLeadCount} 条作品；未带 <code>gj_dy</code> 参数的线索不计入。</p>`
          : `<div class="sdy-attr-empty">
            <strong>这一列现在是 —，不是 0</strong>
            <p>归因依赖"落地页链接带上 <code>?gj_dy=&lt;作品id&gt;</code>"。没配落地页域名时，任何数字都是编的，所以这里不显示。</p>
            <button type="button" class="sdy-btn" data-sdy-action="goto-channels">去配置落地页域名</button>
          </div>`}
      </section>

      <section class="sdy-card">
        ${sectionTitle("今日待办", "聚合待回评论与待确认草稿")}
        <ul class="sdy-todo">
          <li><span class="sdy-todo-dot ${overview.kpi.pendingDrafts ? "is-warn" : ""}"></span>
            <div><b>${overview.kpi.pendingDrafts}</b> 条草稿等待确认
              <p>草稿不会自动发出，需要逐条确认</p></div>
            <button type="button" class="sdy-link" data-sdy-action="goto-reply">去处理</button></li>
          <li><span class="sdy-todo-dot ${overview.kpi.unrepliedComments ? "is-warn" : ""}"></span>
            <div><b>${overview.kpi.unrepliedComments}</b> 条评论未回复
              <p>先出草稿，再人工确认</p></div>
            <button type="button" class="sdy-link" data-sdy-action="goto-comments">查看评论</button></li>
          <li><span class="sdy-todo-dot"></span>
            <div>上次同步：${overview.lastSyncAt ? fmtDate(overview.lastSyncAt) : "从未同步"}
              <p>数据来自本机 CLI 缓存</p></div>
            <button type="button" class="sdy-link" data-sdy-action="sync-videos">立即同步</button></li>
        </ul>
      </section>
    </div>

    ${accountFootnote(overview)}
  </div>`;

  page.querySelectorAll<HTMLElement>("[data-sdy-action]").forEach((node) => {
    node.addEventListener("click", () => {
      const action = node.dataset.sdyAction || "";
      if (action === "goto-reply") {
        void import("../page").then((m) => m.openSocialSection("reply"));
      } else if (action === "goto-comments") {
        void import("../page").then((m) => m.openSocialSection("comments"));
      } else if (action === "goto-channels") {
        void import("../page").then((m) => m.openSocialSection("channels"));
      } else if (action === "sync-videos") {
        void syncVideos(node);
      }
    });
  });
}

async function syncVideos(button: HTMLElement): Promise<void> {
  button.setAttribute("disabled", "disabled");
  try {
    const result = await douyinApi.syncVideos();
    toast(`已同步 ${result.written} 条作品`, "success");
    await refreshNow();
    void import("../page").then((m) => m.renderSocialDouyinPage());
  } catch (error) {
    toast(error instanceof Error ? error.message : "同步失败", "error");
    button.removeAttribute("disabled");
  }
}

function pageHead(overview: DouyinOverview, expired: boolean): string {
  const authChip = overview.auth.status === "valid"
    ? chip("green", "已授权")
    : overview.auth.status === "expired" || expired
      ? chip("amber", "授权已过期")
      : chip("gray", "未授权");
  return `<header class="sdy-head">
    <div class="sdy-head-main">
      <span class="sdy-logo">${sdyIcon("play")}</span>
      <div>
        <h1>${overview.account.nickname ? `抖音 · ${overview.account.nickname}` : "抖音工作台"}</h1>
        <p>授权状态、互动趋势与内容归因，一屏看完</p>
      </div>
      ${authChip}
    </div>
    <div class="sdy-head-status">
      <span class="sdy-auth-line" data-sdy-auth></span>
      <button type="button" class="sdy-btn" data-sdy-action="auth-begin">${sdyIcon("refresh")}重新授权</button>
    </div>
  </header>`;
}

function accountFootnote(overview: DouyinOverview): string {
  return `<p class="sdy-footnote">
    数据口径：互动数（赞/评/藏/享）来自平台接口；<b>播放量、完播率、流量来源平台不通过 CLI 提供</b>，
    需要从创作者后台导出 CSV 后导入（作品页有入口）。互动率在有播放量时才算，否则显示 —。
    ${overview.cli.version ? `CLI 版本 ${overview.cli.version}。` : ""}
  </p>`;
}
