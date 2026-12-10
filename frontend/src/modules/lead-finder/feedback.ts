/**
 * 线索工作台 · 候选反馈
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { state } from "../../prototype-api";
import { type ProspectPerformance, type ProspectStrategySuggestion } from "../models";
import { escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { prospectRevenueText, prospectSuggestionLabel } from "./jobs";

let prospectFeedbackLoading = false;

let prospectFeedbackLoadedAt = 0;

export function renderProspectFeedback() {
  const metricsBox = qs<HTMLElement>("#prospectPerformanceMetrics");
  const suggestionsBox = qs<HTMLElement>("#prospectStrategySuggestionList");
  const countBox = qs<HTMLElement>("#prospectSuggestionCount");
  if (!metricsBox || !suggestionsBox || !countBox) return;
  const metrics = state.prospectPerformance?.metrics;
  if (!metrics) {
    metricsBox.innerHTML = `<div class="prospect-performance-empty">效果数据加载中...</div>`;
  } else {
    const metricRows = [
      ["候选", metrics.candidates],
      ["已触达", metrics.contacted],
      ["有效回复", `${metrics.validReplies} · ${metrics.validReplyRate}%`],
      ["已入线索", metrics.leads],
      ["已转客户", metrics.customers],
      ["已建商机", metrics.deals],
      ["成交 / 丢单", `${metrics.won} / ${metrics.lost}`]
    ];
    metricsBox.innerHTML = `
      ${metricRows.map(([label, value]) => `<div><span>${escapeHtml(String(label))}</span><b>${escapeHtml(String(value))}</b></div>`).join("")}
      <div class="prospect-performance-revenue"><span>获客成交额</span><b>${escapeHtml(prospectRevenueText(metrics.wonRevenue))}</b></div>
    `;
  }
  const suggestions = state.prospectStrategySuggestions;
  countBox.textContent = suggestions.length ? `${suggestions.length} 条待审核` : "暂无待审核建议";
  suggestionsBox.innerHTML = suggestions.length ? suggestions.map((suggestion) => `
    <article class="prospect-suggestion-row" data-prospect-suggestion-id="${escapeHtml(suggestion.id)}">
      <div>
        <span>${escapeHtml(prospectSuggestionLabel(suggestion.suggestionType))}</span>
        <b>${escapeHtml(suggestion.rationale)}</b>
      </div>
      <div class="prospect-suggestion-actions">
        <button class="btn primary" type="button" data-prospect-suggestion-review="accept">记录采纳</button>
        <button class="btn" type="button" data-prospect-suggestion-review="reject">暂不采用</button>
      </div>
    </article>
  `).join("") : `<div class="prospect-performance-empty">暂无策略建议</div>`;
  qsa<HTMLButtonElement>("[data-prospect-suggestion-review]", suggestionsBox).forEach((button) => {
    button.addEventListener("click", () => {
      const row = button.closest<HTMLElement>("[data-prospect-suggestion-id]");
      const action = button.dataset.prospectSuggestionReview === "accept" ? "accept" : "reject";
      if (row?.dataset.prospectSuggestionId) {
        void reviewProspectSuggestion(row.dataset.prospectSuggestionId, action, button);
      }
    });
  });
}

export async function loadProspectFeedback(quiet = false, force = false) {
  if (!state.user || prospectFeedbackLoading) return;
  if (!force && Date.now() - prospectFeedbackLoadedAt < 15_000) return;
  prospectFeedbackLoading = true;
  try {
    const performanceResult = await api<{ performance: ProspectPerformance }>("/api/prospect-performance");
    const suggestionResult = await api<{ suggestions: ProspectStrategySuggestion[] }>("/api/prospect-strategy-suggestions?status=pending");
    state.prospectPerformance = performanceResult.performance;
    state.prospectStrategySuggestions = suggestionResult.suggestions;
    prospectFeedbackLoadedAt = Date.now();
    renderProspectFeedback();
  } catch (error) {
    if (!quiet) {
      toast(error instanceof Error ? `获客复盘加载失败：${error.message}` : "获客复盘加载失败", "error");
    }
  } finally {
    prospectFeedbackLoading = false;
  }
}

async function reviewProspectSuggestion(
  id: string,
  action: "accept" | "reject",
  button: HTMLButtonElement
) {
  button.disabled = true;
  try {
    await api(`/api/prospect-strategy-suggestions/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: JSON.stringify({})
    });
    await loadProspectFeedback(false, true);
    toast(action === "accept" ? "已记录采纳，现有策略未被自动修改" : "已记录暂不采用");
  } catch (error) {
    toast(error instanceof Error ? error.message : "策略建议处理失败", "error");
  } finally {
    button.disabled = false;
  }
}
