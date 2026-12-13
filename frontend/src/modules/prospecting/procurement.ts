/**
 * 搜客 · 采购情境与商机关联
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { state } from "../../prototype-api";
import { type ProcurementContext, type ProcurementEvidenceType, type WebsiteOpportunity } from "../models";
import { badge, escapeHtml, qsa } from "../shared";
import { api, toast } from "../ui";
import { openLeadConversion } from "../leads";
import { openDealModal } from "../deals";
import { renderProspectDetail } from "./detail";

const PROCUREMENT_EVIDENCE_LABELS: Record<ProcurementEvidenceType, string> = {
  quote_request: "要求报价",
  product_requirement: "产品明确",
  quantity: "数量明确",
  sample_request: "样品需求",
  purchase_timeline: "采购时间",
  target_price: "目标价格",
  certification: "认证要求",
  delivery: "交付要求",
  project_tender: "项目/招标",
  manual_confirmation: "业务员确认"
};

const prospectProcurementLoading = new Set<string>();

export function renderProcurementContextPanel(
  context: ProcurementContext | undefined,
  item: WebsiteOpportunity
) {
  if (!context) {
    return `<section class="procurement-panel"><div class="procurement-panel-head"><div><span>采购信号</span><b>正在读取</b></div></div></section>`;
  }
  const signal = context.signals[0];
  const recommendation = context.recommendations[0];
  if (!signal && !recommendation) return "";
  const canWrite = item.ownerId === state.user?.id;
  const signalDetails = signal ? [
    signal.product,
    signal.specification,
    signal.quantity ? `数量 ${signal.quantity}` : "",
    signal.targetPrice ? `${signal.currency} ${signal.targetPrice}` : "",
    signal.purchaseTimeline
  ].filter(Boolean).join(" · ") : "";
  const recommendationAction = recommendation?.status === "generated" && canWrite
    ? item.customerId
      ? `<button class="btn primary tiny" data-use-deal-recommendation="${escapeHtml(recommendation.id)}">使用建议</button>`
      : item.leadId
        ? `<button class="btn primary tiny" data-convert-with-recommendation="${escapeHtml(recommendation.id)}">转客户并使用</button>`
        : `<span class="procurement-action-hint">先加入线索，再确认客户和商机</span>`
    : "";
  return `
    <section class="procurement-panel">
      <div class="procurement-panel-head">
        <div><span>采购信号</span><b>${signal?.status === "confirmed" ? "已确认" : signal ? "待补充" : "暂无有效信号"}</b></div>
        ${recommendation ? badge(`建议 ${recommendation.recommendationScore} 分`, recommendation.status === "generated" ? "green" : "gray") : ""}
      </div>
      ${signal ? `
        <p>${escapeHtml(signal.evidenceSummary || "已记录客户明确需求")}</p>
        ${signalDetails ? `<small>${escapeHtml(signalDetails)}</small>` : ""}
        <div class="procurement-tags">${signal.evidenceTypes.map((type) => badge(PROCUREMENT_EVIDENCE_LABELS[type] || type, "gray")).join("")}</div>
      ` : ""}
      ${recommendation ? `
        <div class="procurement-recommendation">
          <div><b>${escapeHtml(recommendation.suggestedTitle)}</b><span>${escapeHtml(recommendation.nextAction)}</span></div>
          <small>推荐依据：${escapeHtml(recommendation.reasonTexts.join("、") || "客户明确回复")}</small>
          ${recommendation.missingFields.length ? `<small>待补充：${escapeHtml(recommendation.missingFields.join("、"))}</small>` : ""}
          ${recommendation.duplicateDeals.length ? `
            <div class="procurement-duplicates">
              <span>发现相似活跃商机</span>
              ${recommendation.duplicateDeals.map((deal) => `<button class="btn tiny" data-link-recommendation="${escapeHtml(recommendation.id)}" data-link-deal="${escapeHtml(deal.id)}">${escapeHtml(deal.title)} · ${escapeHtml(deal.stage)}</button>`).join("")}
            </div>
          ` : ""}
          <div class="procurement-actions">
            ${recommendationAction}
            ${recommendation.status === "generated" && canWrite ? `<button class="btn tiny" data-dismiss-recommendation="${escapeHtml(recommendation.id)}">暂不建立</button>` : ""}
            ${recommendation.linkedDealId ? `<span>已关联商机</span>` : ""}
          </div>
        </div>
      ` : signal?.status === "needs_review" ? `<div class="procurement-note">已保留需求证据；产品或真实采购动作不足时，系统不会建议建立商机。</div>` : ""}
    </section>
  `;
}

export async function loadProspectProcurementContext(
  item: WebsiteOpportunity,
  force = false
) {
  if (!force && state.procurementContexts[item.id]) return;
  if (prospectProcurementLoading.has(item.id)) return;
  prospectProcurementLoading.add(item.id);
  try {
    const context = await api<ProcurementContext>(
      `/api/prospect-list/${encodeURIComponent(item.id)}/procurement-context`
    );
    state.procurementContexts[item.id] = context;
    if (state.selectedProspectId === item.id) renderProspectDetail(item);
  } catch (error) {
    if (force) toast(error instanceof Error ? error.message : "读取采购信号失败", "error");
  } finally {
    prospectProcurementLoading.delete(item.id);
  }
}

export function bindProcurementContextActions(
  root: ParentNode,
  item: WebsiteOpportunity,
  context?: ProcurementContext
) {
  qsa<HTMLButtonElement>("[data-use-deal-recommendation]", root).forEach((button) => {
    button.addEventListener("click", () => {
      const recommendation = context?.recommendations.find((row) =>
        row.id === button.dataset.useDealRecommendation
      );
      if (recommendation) openDealModal(undefined, recommendation, item.customerId);
    });
  });
  qsa<HTMLButtonElement>("[data-convert-with-recommendation]", root).forEach((button) => {
    button.addEventListener("click", () => {
      const recommendation = context?.recommendations.find((row) =>
        row.id === button.dataset.convertWithRecommendation
      );
      if (!recommendation || !item.leadId) return;
      void openLeadConversion(item.leadId, recommendation);
    });
  });
  qsa<HTMLButtonElement>("[data-dismiss-recommendation]", root).forEach((button) => {
    button.addEventListener("click", () => void dismissDealRecommendation(
      item,
      button.dataset.dismissRecommendation || ""
    ));
  });
  qsa<HTMLButtonElement>("[data-link-recommendation]", root).forEach((button) => {
    button.addEventListener("click", () => void linkDealRecommendation(
      item,
      button.dataset.linkRecommendation || "",
      button.dataset.linkDeal || ""
    ));
  });
}

async function dismissDealRecommendation(
  item: WebsiteOpportunity,
  recommendationId: string
) {
  if (!recommendationId) return;
  try {
    await api(`/api/deal-recommendations/${encodeURIComponent(recommendationId)}/dismiss`, {
      method: "POST",
      body: JSON.stringify({ reason: "业务员判断暂不建立商机" })
    });
    delete state.procurementContexts[item.id];
    await loadProspectProcurementContext(item, true);
    toast("已保留采购信号，暂不建立商机");
  } catch (error) {
    toast(error instanceof Error ? error.message : "处理商机建议失败", "error");
  }
}

async function linkDealRecommendation(
  item: WebsiteOpportunity,
  recommendationId: string,
  dealId: string
) {
  if (!recommendationId || !dealId) return;
  try {
    await api(`/api/deal-recommendations/${encodeURIComponent(recommendationId)}/link-deal`, {
      method: "POST",
      body: JSON.stringify({ dealId })
    });
    delete state.procurementContexts[item.id];
    await loadProspectProcurementContext(item, true);
    toast("已关联现有商机");
  } catch (error) {
    toast(error instanceof Error ? error.message : "关联商机失败", "error");
  }
}
