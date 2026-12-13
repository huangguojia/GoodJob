/**
 * 选题雷达 tab
 *
 * 本期只做「搜索 + 看原文」：
 * 平台是否允许读取**他人作品**的评论尚未验证（`comment list` 文档口径是"授权用户自己发布的视频"），
 * 所以这里**不渲染「抓评论」按钮**——一个点了必失败的按钮比没有按钮更伤。
 * 等 P0-A 探测确认放行，再把按钮和 scan 流程放出来（后端 /radar/scan 已就绪）。
 */
import { escapeHtml } from "../../shared";
import type { SdyContext } from "../page";
import { emptyState, fmtNumber, sdyIcon, sectionTitle } from "../ui-kit";

interface RadarState {
  keyword: string;
  sortType: string;
  results: Array<{ title: string; author: string; digg: number; url: string; itemId: string }>;
  searched: boolean;
  loading: boolean;
  error: string;
}

const state: RadarState = { keyword: "", sortType: "0", results: [], searched: false, loading: false, error: "" };

export async function renderRadar(page: HTMLElement, _ctx: SdyContext): Promise<void> {
  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("radar")}</span>
        <div><h1>选题雷达</h1><p>按关键词搜公开视频，看同类内容在讲什么、反响如何</p></div>
      </div>
    </header>

    <section class="sdy-card">
      ${sectionTitle("搜索", "只读取公开搜索结果，不写入、不发言")}
      <div class="sdy-row">
        <input type="text" class="sdy-input" data-sdy-keyword placeholder="例如：称重变送器" value="${escapeHtml(state.keyword)}" />
        <select class="sdy-select" data-sdy-sort>
          <option value="0" ${state.sortType === "0" ? "selected" : ""}>综合</option>
          <option value="1" ${state.sortType === "1" ? "selected" : ""}>按点赞</option>
          <option value="2" ${state.sortType === "2" ? "selected" : ""}>最新</option>
        </select>
        <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="search">${sdyIcon("radar")}搜索</button>
      </div>
      ${state.error ? `<p class="sdy-warn">${escapeHtml(state.error)}</p>` : ""}
    </section>

    <section class="sdy-card">
      ${sectionTitle("搜索结果", state.results.length ? `${state.results.length} 条` : "")}
      ${state.loading
        ? '<p class="sdy-note"><span class="sdy-spinner"></span>搜索中…</p>'
        : state.results.length
          ? `<div class="sdy-card-wall">${state.results.map(card).join("")}</div>`
          : emptyState({ icon: "radar", title: state.searched ? "没有搜到内容" : "输入关键词开始搜索", hint: "搜索走平台公开接口，结果原样展示；点赞数用于判断同类内容的量级" })}
    </section>

    <div class="sdy-gate sdy-gate-info">
      <span class="sdy-gate-icon">${sdyIcon("alert")}</span>
      <div class="sdy-gate-body">
        <strong>本期只做「看」，不做「抓」</strong>
        <p>平台文档写明评论接口只适用于「授权用户自己发布的视频」，读取他人作品下的评论尚未验证。
        在验证通过之前不提供这个按钮——放出来点了也只会得到报错。</p>
        <p class="sdy-gate-hint">验证通过后会开放「扫评论 → 打意图分 → 转线索」这条链路（后端接口已就绪）。</p>
      </div>
    </div>
  </div>`;

  bind(page);
}

function card(item: { title: string; author: string; digg: number; url: string; itemId: string }): string {
  return `<article class="sdy-wall-card">
    <b>${escapeHtml(item.title || item.itemId || "（无标题）")}</b>
    <p class="sdy-note">${escapeHtml(item.author || "作者未知")}</p>
    <footer>
      <span>${fmtNumber(item.digg)} 赞</span>
      ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer" class="sdy-link">打开</a>` : ""}
    </footer>
  </article>`;
}

/** CLI 搜索返回结构未定：宽容提取，取不到就老实说"结构不认识"，不编造条目 */
export function extractSearchResults(raw: unknown): Array<{ title: string; author: string; digg: number; url: string; itemId: string }> {
  const list = pickList(raw);
  return list
    .map((entry) => {
      const record = entry as Record<string, unknown>;
      const stats = (record.statistics && typeof record.statistics === "object" ? record.statistics : {}) as Record<string, unknown>;
      const user = (record.author && typeof record.author === "object" ? record.author : {}) as Record<string, unknown>;
      const str = (keys: string[]): string => {
        for (const key of keys) {
          const value = record[key];
          if (typeof value === "string" && value) return value;
        }
        return "";
      };
      const num = (keys: string[]): number => {
        for (const key of keys) {
          const value = record[key] ?? stats[key];
          if (typeof value === "number") return value;
          if (typeof value === "string" && Number.isFinite(Number(value))) return Number(value);
        }
        return 0;
      };
      return {
        title: str(["title", "desc", "caption"]),
        author: str(["nickname"]) || (typeof user.nickname === "string" ? user.nickname : ""),
        digg: num(["digg_count"]),
        url: str(["share_url", "shareUrl"]),
        itemId: str(["item_id", "itemId", "aweme_id"])
      };
    })
    .filter((item) => item.itemId || item.title);
}

function pickList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  for (const key of ["data", "items", "list", "video_list", "aweme_list", "results"]) {
    const value = record[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") {
      const nested = pickList(value);
      if (nested.length) return nested;
    }
  }
  return [];
}

function bind(page: HTMLElement): void {
  const keywordInput = page.querySelector<HTMLInputElement>("[data-sdy-keyword]");
  const sortSelect = page.querySelector<HTMLSelectElement>("[data-sdy-sort]");
  keywordInput?.addEventListener("input", () => {
    state.keyword = keywordInput.value;
  });
  sortSelect?.addEventListener("change", () => {
    state.sortType = sortSelect.value;
  });
  keywordInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void runSearch(page);
  });

  page.onclick = (event) => {
    const action = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]")?.dataset.sdyAction || "";
    if (action === "search") void runSearch(page);
  };
}

async function runSearch(page: HTMLElement): Promise<void> {
  const keyword = (page.querySelector<HTMLInputElement>("[data-sdy-keyword]")?.value || "").trim();
  if (!keyword) {
    state.error = "请输入关键词";
    state.results = [];
    await renderRadar(page, { overview: null, health: null });
    return;
  }
  state.keyword = keyword;
  state.loading = true;
  state.searched = true;
  state.error = "";
  await renderRadar(page, { overview: null, health: null });
  try {
    const { douyinApi } = await import("../api");
    const result = await douyinApi.radarSearch(keyword, state.sortType);
    state.results = extractSearchResults(result.raw);
    if (!state.results.length) state.error = "已返回数据，但没有解析出作品条目（CLI 返回结构可能变了，接口原文已在响应里）";
  } catch (error) {
    state.error = error instanceof Error ? error.message : "搜索失败";
    state.results = [];
  } finally {
    state.loading = false;
  }
  await renderRadar(page, { overview: null, health: null });
}
