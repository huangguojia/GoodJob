/**
 * 线索工作台 · 验证抽屉与评分
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { activateNavView, renderProspectList, state } from "../../prototype-api";
import { type ProspectQualificationViewApi, type ProspectScoreComponentApi, type WebsiteOpportunity } from "../models";
import { normalizeWebsiteLink, prospectRequestId, prospectResearchButtonLabel } from "../prospecting";
import { badge, escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { renderLeadFinder } from "../lead-sources";
import { renderLeadFinderDetail } from "./detail";

export function verificationCheckMeta(status: NonNullable<WebsiteOpportunity["verificationReport"]>["checks"][number]["status"]) {
  if (status === "passed") return { label: "已通过", tone: "green" };
  if (status === "partial") return { label: "部分有据", tone: "amber" };
  if (status === "manual_required") return { label: "需人工核验", tone: "amber" };
  return { label: "未核实", tone: "gray" };
}

export function verificationLevelTone(level?: NonNullable<WebsiteOpportunity["verificationReport"]>["level"]) {
  if (level === "L5" || level === "L4") return "green";
  if (level === "L3" || level === "L2") return "amber";
  return "gray";
}

export function leadSearchReportMeta(item: WebsiteOpportunity) {
  const report = item.searchReport;
  const checkedCount = report?.checkedSources?.length || item.sourceEvidence?.length || 0;
  const verifiedFields = report?.verifiedFields?.length
    ? report.verifiedFields
    : [...new Set((item.sourceEvidence || []).flatMap((source) => source.matchedFields || []))];
  const contactStatus = report?.contactFinding?.status || (item.contactInfo ? "unverified" : "missing");
  const contactReady = contactStatus === "source_confirmed";
  const authenticity = report?.sourceAuthenticity || (checkedCount > 1 ? "multi_source_supported" : checkedCount ? "single_source_supported" : "unknown");
  const authenticityLabel = authenticity === "official_confirmed"
    ? "官网/权威来源"
    : authenticity === "multi_source_supported"
      ? "多来源支持"
      : authenticity === "single_source_supported"
        ? "单来源支持"
        : authenticity === "weak"
          ? "弱证据"
          : "待补来源";
  return {
    checkedCount,
    verifiedFields,
    contactReady,
    contactText: contactReady ? "联系方式有来源" : "缺联系方式来源",
    authenticity,
    authenticityLabel,
    tone: contactReady ? (authenticity === "official_confirmed" || authenticity === "multi_source_supported" ? "green" : "amber") : "red",
    summary: report?.summary || (checkedCount
      ? `已核验 ${checkedCount} 个来源，${verifiedFields.length ? `确认 ${verifiedFields.join("、")}` : "字段待补"}`
      : "暂无来源报告"),
    nextAction: report?.nextAction || (contactReady ? "复核后可加入搜客清单" : "先补充公开联系方式")
  };
}

export function renderLeadSearchReportCell(item: WebsiteOpportunity) {
  const meta = leadSearchReportMeta(item);
  return `
    <button class="lead-candidate-report is-${escapeHtml(meta.tone)}" type="button" data-lead-report-open="${escapeHtml(item.id)}" title="${escapeHtml(meta.summary)}">
      <b>${escapeHtml(meta.authenticityLabel)}</b>
      <span>${escapeHtml(`${meta.checkedCount} 源 · ${meta.contactText}`)}</span>
      <small>${escapeHtml(meta.verifiedFields.slice(0, 3).join("、") || meta.nextAction)}</small>
    </button>
  `;
}

export function renderLeadSearchReportPanel(item: WebsiteOpportunity) {
  const report = item.searchReport;
  const meta = leadSearchReportMeta(item);
  const sources = report?.checkedSources?.length
    ? report.checkedSources
    : (item.sourceEvidence || []).map((source) => ({
        url: source.sourceUrl || source.officialWebsite || "",
        title: source.providerId || item.sourceLabel || "公开来源",
        authenticity: "search_result" as const,
        verifiedFields: source.matchedFields || [],
        finding: source.evidenceSummary || "公开来源记录"
      }));
  const authenticityLabel = (value: string) =>
    value === "official" ? "官网"
      : value === "registry" ? "登记/权威库"
        : value === "reputable_directory" ? "可信目录"
          : value === "search_result" ? "搜索结果"
            : "弱证据";
  return `
    <section class="lead-search-report" id="leadFinderSearchReport" tabindex="-1">
      <div class="lead-evidence-head"><span>搜索报告</span><b>${escapeHtml(meta.authenticityLabel)}</b></div>
      <div class="lead-search-report-summary is-${escapeHtml(meta.tone)}">
        <b>${escapeHtml(meta.contactText)}</b>
        <p>${escapeHtml(meta.summary)}</p>
        <small>${escapeHtml(meta.nextAction)}</small>
      </div>
      <div class="lead-search-report-grid">
        <div><span>数据源真实性</span><b>${escapeHtml(meta.authenticityLabel)}</b></div>
        <div><span>已验证字段</span><b>${escapeHtml(meta.verifiedFields.join("、") || "待补充")}</b></div>
        <div><span>联系方式来源</span><b>${escapeHtml(report?.contactFinding?.sourceUrl || "待补充")}</b></div>
      </div>
      <div class="lead-search-report-sources">
        ${sources.length ? sources.map((source) => {
          const url = normalizeWebsiteLink(source.url || "");
          return `
            <div class="lead-search-report-source">
              <div><b>${escapeHtml(source.title || source.url || "公开来源")}</b>${badge(authenticityLabel(source.authenticity), source.authenticity === "weak" ? "gray" : "")}</div>
              <p>${escapeHtml(source.finding || "公开来源记录")}</p>
              <small>${escapeHtml(source.verifiedFields?.length ? `验证：${source.verifiedFields.join("、")}` : "验证字段待补")}</small>
              ${url !== "#" ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">打开来源</a>` : ""}
            </div>
          `;
        }).join("") : `<div class="lead-report-empty">暂无来源报告。请重新执行深入查询或等待联系方式补全。</div>`}
      </div>
    </section>
  `;
}

const PROSPECT_SCORE_REASON_LABELS: Record<string, string> = {
  RESOLVED_ORGANIZATION_MISSING: "企业主体尚未完成唯一身份归一",
  ENTERPRISE_VERIFICATION_NOT_PASSED: "企业可信度门禁未通过",
  ICP_GATE_NOT_PASSED: "ICP 评估未达标或尚未审核",
  CONTACTABILITY_GATE_NOT_PASSED: "联系方式未验证或尚未人工批准",
  COMPLIANCE_BLOCKED: "存在排除、退订或禁止联系限制",
  ICP_ASSESSMENT_MISSING: "尚未执行正式 ICP 评估",
  VERIFIED_CONTACT_CHANNEL_MISSING: "尚无已验证联系渠道",
  CANDIDATE_IDENTITY_CHANGED: "企业资料已变化，需要重新核验",
  CANDIDATE_ICP_INPUT_CHANGED: "ICP 输入已变化，需要重新评估",
  CANDIDATE_CHANNEL_CHANGED: "渠道资料已变化，需要重新核验",
  COMPANY_EVIDENCE_MISSING: "尚无企业身份来源证据",
  DISCOVERY_EVIDENCE_ONLY: "当前只有发现类证据，不能证明企业身份",
  PURCHASE_SIGNAL_MISSING: "尚无采购或互动信号"
};

function prospectScoreReason(code: string) {
  return PROSPECT_SCORE_REASON_LABELS[code] || code.replace(/_/gu, " ");
}

export function renderProspectScorecard(item: WebsiteOpportunity) {
  const scorecard = item.scorecard;
  if (!scorecard) {
    return `<section class="prospect-scorecard"><div class="prospect-scorecard-head"><b>搜索验证评分</b>${badge("等待评分", "gray")}</div><p>刷新候选后生成基于来源证据和资格门禁的四项评分。</p></section>`;
  }
  const rows: Array<[string, ProspectScoreComponentApi]> = [
    ["企业可信度", scorecard.enterpriseConfidence],
    ["ICP 匹配", scorecard.icpMatch],
    ["联系就绪", scorecard.contactReadiness],
    ["行动优先级", scorecard.actionPriority]
  ];
  const reasons = scorecard.vqa.reasonCodes.length
    ? scorecard.vqa.reasonCodes.map((code) => prospectScoreReason(code)).join("；")
    : "企业、ICP、有效渠道、合规与人工批准均已通过。";
  return `
    <section class="prospect-scorecard">
      <div class="prospect-scorecard-head"><b>搜索验证评分</b>${badge(scorecard.vqa.qualified ? "验证通过" : "待验证", scorecard.vqa.qualified ? "green" : "amber")}</div>
      <div class="prospect-score-grid">${rows.map(([label, entry]) => `
        <div><span>${label}</span><b>${entry.score}</b><i style="--p:${entry.score}%"></i><small>${entry.status === "verified" ? "已验证" : entry.status === "blocked" ? "受阻" : entry.status === "partial" ? "待补证" : "未验证"}</small></div>
      `).join("")}</div>
      <p>${escapeHtml(reasons)}</p>
    </section>
  `;
}

export function closeLeadFinderVerificationDrawer() {
  qs<HTMLElement>("#leadFinderVerificationDrawer")?.classList.remove("open");
  qs<HTMLElement>("#leadFinderVerificationBackdrop")?.classList.remove("active");
  document.body.classList.remove("lead-verification-drawer-open");
}

export function openLeadFinderVerificationDrawer(item: WebsiteOpportunity, autoResearch = false) {
  state.selectedLeadFinderId = item.id;
  qsa<HTMLElement>("[data-lead-id]").forEach((row) =>
    row.classList.toggle("selected", row.dataset.leadId === item.id)
  );
  qsa<HTMLElement>("[data-lead-mobile-id]").forEach((card) =>
    card.classList.toggle("selected", card.dataset.leadMobileId === item.id)
  );
  renderLeadFinderDetail(item);
  qs<HTMLElement>("#leadFinderVerificationDrawer")?.classList.add("open");
  qs<HTMLElement>("#leadFinderVerificationBackdrop")?.classList.add("active");
  document.body.classList.add("lead-verification-drawer-open");
  if (autoResearch) {
    // 从任务详情「背调」/候选行「CLI 背调」跳转而来：抽屉展开后按 CLI 口径自动发起背调
    requestAnimationFrame(() => {
      const select = qs<HTMLSelectElement>("#leadFinderResearchSourceSelect");
      if (select) select.value = "cli";
      const button = qs<HTMLButtonElement>("#leadFinderResearchButton");
      if (button) button.textContent = prospectResearchButtonLabel("cli");
      button?.click();
    });
  }
}

export function openLeadCandidateResearch(item: WebsiteOpportunity) {
  activateNavView("lead-finder", () => {
    openLeadFinderVerificationDrawer(item, true);
  });
}

export function openLeadFinderLookupReason(item: WebsiteOpportunity) {
  openLeadFinderVerificationDrawer(item);
  requestAnimationFrame(() => {
    const diagnosis = qs<HTMLElement>("#leadFinderLookupDiagnosis");
    diagnosis?.scrollIntoView({ behavior: "smooth", block: "start" });
    diagnosis?.focus({ preventScroll: true });
  });
}

function leadFinderVerificationPayload() {
  const value = (selector: string) => qs<HTMLInputElement | HTMLTextAreaElement>(selector)?.value.trim() || "";
  return {
    company: value("#leadFinderDetailCompany"),
    website: value("#leadFinderDetailWebsite"),
    business: value("#leadFinderDetailBusiness"),
    country: value("#leadFinderDetailCountry"),
    contact: value("#leadFinderDetailContact"),
    contactInfo: value("#leadFinderDetailContactInfo"),
    description: value("#leadFinderDetailDescription"),
    requestId: prospectRequestId("candidate-details")
  };
}

export async function saveLeadFinderVerification(item: WebsiteOpportunity, button?: HTMLButtonElement, notify = true) {
  const payload = leadFinderVerificationPayload();
  if (!payload.company || !payload.website) {
    toast("公司和官网不能为空", "error");
    return false;
  }
  if (button) button.disabled = true;
  try {
    const result = await api<{
      opportunity: WebsiteOpportunity;
      qualification: ProspectQualificationViewApi | null;
      qualificationInvalidated: boolean;
      changedFields: string[];
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/details`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
    Object.assign(item, result.opportunity);
    if (result.qualification) {
      state.prospectQualifications[item.id] = result.qualification;
    }
    renderLeadFinder(state.websiteOpportunities);
    renderProspectList();
    if (notify) toast(result.qualificationInvalidated
      ? "资料已保存；受影响的资格步骤已失效，请重新核验"
      : "核验资料已保存");
    return true;
  } catch (error) {
    toast(error instanceof Error ? error.message : "保存核验资料失败", "error");
    return false;
  } finally {
    if (button) button.disabled = false;
  }
}
