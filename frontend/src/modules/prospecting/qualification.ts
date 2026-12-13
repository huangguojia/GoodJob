/**
 * 搜客 · 资质核查
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { closeModal, openModal } from "../../prototype-api";
import { type ProspectQualificationViewApi, type WebsiteOpportunity } from "../models";
import { escapeHtml, qs } from "../shared";
import { api, toast } from "../ui";
import { openProspectIdentityConfirmation } from "./bootstrap";
import { focusProspectQualification, prospectQualificationResult } from "./detail";
import { contactEmail, prospectRequestId } from "./list";

const PROSPECT_QUALIFICATION_REASON_LABELS: Record<string, string> = {
  CANDIDATE_FORMAL_IDENTITY_MISSING: "尚未完成正式企业身份归一",
  CANDIDATE_FORMAL_IDENTITY_STALE: "企业身份关联已失效",
  CAMPAIGN_CONTEXT_MISSING: "缺少原始获客项目版本",
  PROSPECT_DO_NOT_CONTACT: "企业处于永久禁止联系状态",
  PROSPECT_NOT_ACTIVE: "候选不在可审查状态",
  COMPANY_VERIFICATION_MISSING_OR_EXPIRED: "企业核验缺失或已过期",
  COMPANY_UNVERIFIED: "企业身份未验证",
  COMPANY_INACTIVE: "企业登记状态非存续",
  COMPANY_IDENTITY_CONFLICT: "企业身份来源存在冲突",
  ICP_ASSESSMENT_MISSING: "尚未完成 ICP 评估",
  ICP_REVIEW_REQUIRED: "ICP 评估等待人工批准",
  ICP_NOT_QUALIFIED: "ICP 评估未达到准入条件",
  CONTACT_VERIFICATION_MISSING_OR_EXPIRED: "联系方式验证缺失或已过期",
  CONTACT_DISCOVERED: "联系方式仅为发现状态",
  CONTACT_SYNTAX_VALID: "联系方式仅通过格式校验",
  CONTACT_DOMAIN_VALID: "联系方式仅通过域名校验",
  CONTACT_BOUNCED: "联系方式已退信",
  CONTACT_OPTED_OUT: "联系人已退订",
  CONTACT_INVALID: "联系方式无效",
  SUPPRESSED: "当前存在有效抑制记录",
  QUALIFICATION_FACTS_CHANGED: "资格事实已变化，需要重新评估",
  QUALIFICATION_CONTRACT_CHANGED: "资格门禁规则已升级，需要重新评估并批准",
  CANDIDATE_IDENTITY_CHANGED: "企业资料已变化，需要重新核验",
  CANDIDATE_ICP_INPUT_CHANGED: "ICP 输入已变化，需要重新评估",
  CANDIDATE_CHANNEL_CHANGED: "渠道资料已变化，需要重新核验"
};

function qualificationReasonLabel(code: string) {
  return PROSPECT_QUALIFICATION_REASON_LABELS[code]
    || code.split("_").join(" ");
}

function qualificationStep(
  label: string,
  stateText: string,
  tone: "passed" | "current" | "blocked" | "pending"
) {
  return `<div class="prospect-qualification-step ${tone}"><span></span><div><b>${escapeHtml(label)}</b><small>${escapeHtml(stateText)}</small></div></div>`;
}

function qualificationSummaryItem(
  label: string,
  value: string,
  detail: string,
  tone: "passed" | "current" | "pending"
) {
  return `<div class="prospect-qualification-summary-item ${tone}"><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b><small>${escapeHtml(detail)}</small></div>`;
}

function openProspectQualificationStep(item: WebsiteOpportunity, step: ProspectQualificationViewApi["nextStep"]) {
  if (step === "ready") {
    const workspace = qs<HTMLDetailsElement>("#prospectMailWorkspace");
    if (workspace) {
      workspace.open = true;
      workspace.scrollIntoView({ behavior: "smooth", block: "center" });
      qs<HTMLButtonElement>("#prospectGenerateMailButton")?.focus();
    }
    toast("资格审核已通过，可以转为线索或继续编写开发信");
    return;
  }
  if (step === "resolve_campaign") {
    toast("请回到获客任务，为该候选补充获客项目后再继续审核", "error");
    return;
  }
  if (step === "resolve_identity") {
    void openProspectIdentityConfirmation(item);
    return;
  }
  const actionIds: Partial<Record<Exclude<ProspectQualificationViewApi["nextStep"], "ready" | "resolve_campaign" | "resolve_identity">, string>> = {
    verify_company: "prospectVerifyCompanyButton",
    assess_icp: "prospectAssessIcpButton",
    approve_icp: "prospectApproveIcpButton",
    verify_channel: "prospectVerifyChannelButton",
    evaluate_contactability: "prospectEvaluateContactabilityButton",
    approve_contactability: "prospectApproveContactabilityButton"
  };
  const actionId = actionIds[step as keyof typeof actionIds];
  const action = actionId ? qs<HTMLButtonElement>(`#${actionId}`) : null;
  if (action && !action.disabled) {
    action.click();
    return;
  }
  focusProspectQualification(item, step);
  toast("请先完成前置审核步骤，系统会在完成后开放此操作", "error");
}

async function mutateProspectQualification(
  item: WebsiteOpportunity,
  path: string,
  body: Record<string, unknown>,
  button: HTMLButtonElement | undefined,
  successMessage: string
) {
  if (button) button.disabled = true;
  try {
    const result = await api<{
      qualification: ProspectQualificationViewApi;
      opportunity: WebsiteOpportunity;
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/qualification${path}`, {
      method: "POST",
      body: JSON.stringify(body)
    });
    prospectQualificationResult(result);
    closeModal();
    toast(successMessage);
    return result.qualification;
  } catch (error) {
    toast(error instanceof Error ? error.message : "资格审查操作失败", "error");
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}

function daysFromNow(days: number) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function openProspectCompanyQualification(item: WebsiteOpportunity) {
  const provider = item.country.toUpperCase() === "GB" ? "companies_house"
    : item.country.toUpperCase() === "US" ? "sec_edgar"
      : item.country.toUpperCase() === "FR" ? "fr_company_search" : "gleif";
  openModal(`企业核验 · ${item.company}`, `
    <div class="form-grid">
      <div class="form-field"><label>权威登记源</label><select id="prospectCompanyProvider"><option value="companies_house" ${provider === "companies_house" ? "selected" : ""}>UK Companies House</option><option value="sec_edgar" ${provider === "sec_edgar" ? "selected" : ""}>SEC EDGAR</option><option value="fr_company_search" ${provider === "fr_company_search" ? "selected" : ""}>法国政府企业库</option><option value="gleif" ${provider === "gleif" ? "selected" : ""}>GLEIF</option></select></div>
      <div class="form-field"><label>注册号 / LEI</label><input id="prospectCompanyRegistration" placeholder="Companies House 8 位；CIK:10 位；SIREN:9 位"></div>
      <div class="form-field"><label>登记状态</label><select id="prospectCompanyStatus"><option value="active">存续 / Active</option><option value="registered">已登记 / Registered</option><option value="inactive">非活跃 / Inactive</option><option value="dissolved">已注销 / Dissolved</option></select></div>
      <div class="form-field"><label>司法辖区</label><input id="prospectCompanyJurisdiction" value="${escapeHtml(item.country || "GLOBAL")}"></div>
      <div class="form-field full"><label>权威来源 URL</label><input id="prospectCompanySource" placeholder="https:// 官方登记详情页"></div>
      <div class="form-field"><label>登记机关代码</label><input id="prospectCompanyAuthority" value="${provider === "companies_house" ? "GB-COMPANIES-HOUSE" : provider === "sec_edgar" ? "US-SEC" : provider === "fr_company_search" ? "FR-INPI" : "GLOBAL-LEI"}"></div>
      <div class="form-field"><label>有效至</label><input id="prospectCompanyValidUntil" type="date" value="${daysFromNow(90)}"></div>
      <div class="form-field full"><label>人工确认的官网</label><input id="prospectCompanyOfficialDomain" value="${escapeHtml(item.website)}"></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="prospectCompanySubmit">保存企业核验</button>`);
  qs<HTMLButtonElement>("#prospectCompanySubmit")?.addEventListener("click", (event) => {
    const value = (selector: string) => qs<HTMLInputElement | HTMLSelectElement>(selector)?.value.trim() || "";
    const validDate = value("#prospectCompanyValidUntil");
    void mutateProspectQualification(item, "/company", {
      requestId: prospectRequestId("company-qualification"),
      providerCode: value("#prospectCompanyProvider"),
      registrationNumber: value("#prospectCompanyRegistration"),
      operatingStatus: value("#prospectCompanyStatus"),
      jurisdiction: value("#prospectCompanyJurisdiction"),
      sourceRef: value("#prospectCompanySource"),
      authorityCode: value("#prospectCompanyAuthority"),
      observedAt: new Date().toISOString(),
      validUntil: new Date(`${validDate}T23:59:59.000Z`).toISOString(),
      officialDomain: value("#prospectCompanyOfficialDomain")
    }, event.currentTarget as HTMLButtonElement, "企业核验快照已保存");
  });
}

function openProspectIcpQualification(item: WebsiteOpportunity) {
  openModal(`ICP 评估 · ${item.company}`, `
    <div class="form-grid prospect-icp-form">
      <div class="form-field full"><label>产品 / 应用匹配证据</label><textarea id="prospectIcpEvidence" placeholder="填写来源页面中能支持目标产品与应用匹配的事实"></textarea></div>
      <div class="form-field full"><label>证据来源 URL</label><input id="prospectIcpSource" value="${escapeHtml(item.website)}"></div>
      ${[["Product", "产品应用", 30], ["Customer", "客户类型", 15], ["Market", "市场国家", 10], ["Authenticity", "企业真实性", 15], ["Purchase", "采购渠道能力", 15], ["Contact", "可联系性", 10], ["Freshness", "新鲜度", 5]].map(([id, label, max]) => `<div class="form-field"><label>${label}（0-${max}）</label><input id="prospectIcp${id}" type="number" min="0" max="${max}" value="0"></div>`).join("")}
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="prospectIcpSubmit">生成评估快照</button>`);
  qs<HTMLButtonElement>("#prospectIcpSubmit")?.addEventListener("click", (event) => {
    const value = (selector: string) => qs<HTMLInputElement | HTMLTextAreaElement>(selector)?.value.trim() || "";
    const score = (id: string) => Number(value(`#prospectIcp${id}`) || 0);
    void mutateProspectQualification(item, "/icp", {
      requestId: prospectRequestId("icp-qualification"),
      dimensionScores: {
        productApplicationMatch: score("Product"),
        customerType: score("Customer"),
        marketCountry: score("Market"),
        companyAuthenticity: score("Authenticity"),
        purchasingChannelCapability: score("Purchase"),
        contactability: score("Contact"),
        freshness: score("Freshness")
      },
      evidence: [{
        field: "product_match",
        value: value("#prospectIcpEvidence"),
        sourceType: "official_website",
        providerCode: "official_website_manual_review",
        sourceRef: value("#prospectIcpSource"),
        excerpt: value("#prospectIcpEvidence"),
        observedAt: new Date().toISOString(),
        expiresAt: new Date(`${daysFromNow(90)}T23:59:59.000Z`).toISOString()
      }],
      hardGateReasonCodes: []
    }, event.currentTarget as HTMLButtonElement, "ICP 评估已生成，等待人工批准");
  });
}

function openProspectChannelQualification(item: WebsiteOpportunity) {
  const email = contactEmail(item.contactInfo) || contactEmail(item.contact);
  openModal(`渠道核验 · ${item.company}`, `
    <div class="form-grid">
      <div class="form-field"><label>联系人类型</label><select id="prospectChannelContactType"><option value="department">部门</option><option value="named_person">具名联系人</option><option value="company_public">企业公开通道</option></select></div>
      <div class="form-field"><label>姓名</label><input id="prospectChannelName" value="${escapeHtml(item.contact)}"></div>
      <div class="form-field"><label>部门</label><input id="prospectChannelDepartment" value="${escapeHtml(item.contact || "Sales")}"></div>
      <div class="form-field"><label>通道</label><select id="prospectChannelType"><option value="email">Email</option><option value="phone">电话</option><option value="whatsapp">WhatsApp</option><option value="website_form">官网表单</option></select></div>
      <div class="form-field full"><label>联系方式</label><input id="prospectChannelValue" value="${escapeHtml(email || item.contactInfo)}"></div>
      <div class="form-field full"><label>公开来源 URL</label><input id="prospectChannelSource" value="${escapeHtml(item.website)}"></div>
      <div class="form-field"><label>有效至</label><input id="prospectChannelExpires" type="date" value="${daysFromNow(30)}"></div>
      <label class="form-check full"><input id="prospectChannelConfirmed" type="checkbox">我已打开证据链接，确认该联系方式仍在官网公开展示，可以用于本次业务触达</label>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="prospectChannelSubmit">保存渠道核验</button>`);
  qs<HTMLButtonElement>("#prospectChannelSubmit")?.addEventListener("click", (event) => {
    const value = (selector: string) => qs<HTMLInputElement | HTMLSelectElement>(selector)?.value.trim() || "";
    if (!qs<HTMLInputElement>("#prospectChannelConfirmed")?.checked) {
      toast("请先完成官方来源逐字核对", "error");
      return;
    }
    const contactType = value("#prospectChannelContactType");
    const contactValue = value("#prospectChannelValue");
    void mutateProspectQualification(item, "/channel", {
      requestId: prospectRequestId("channel-qualification"),
      contactType,
      name: value("#prospectChannelName"),
      department: value("#prospectChannelDepartment"),
      title: "",
      identityStatus: "source_confirmed",
      channelType: value("#prospectChannelType"),
      value: contactValue,
      sourceType: "official_website",
      sourceProviderCode: "official_website_manual_review",
      sourceRef: value("#prospectChannelSource"),
      excerpt: `人工核对公开联系方式：${contactValue}`,
      acquiredAt: new Date().toISOString(),
      verificationBasis: "official_source_manual",
      verificationProviderCode: "human_official_source_review",
      verificationReasonCode: "public_channel_confirmed",
      verifiedAt: new Date().toISOString(),
      expiresAt: new Date(`${value("#prospectChannelExpires")}T23:59:59.000Z`).toISOString(),
      humanConfirmed: true
    }, event.currentTarget as HTMLButtonElement, "联系方式来源和有效期已保存");
  });
}

function openProspectSuppression(item: WebsiteOpportunity) {
  openModal(`禁止联系 · ${item.company}`, `
    <div class="form-field"><label>原因</label><textarea id="prospectSuppressionReason" placeholder="例如：明确退订、法务要求、客户明确拒绝"></textarea></div>
    <label class="form-check"><input id="prospectSuppressionDnc" type="checkbox" checked>永久禁止联系（普通恢复操作不能撤销）</label>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn danger" id="prospectSuppressionSubmit">确认禁止联系</button>`);
  qs<HTMLButtonElement>("#prospectSuppressionSubmit")?.addEventListener("click", (event) => {
    const reason = qs<HTMLTextAreaElement>("#prospectSuppressionReason")?.value.trim() || "";
    const dnc = Boolean(qs<HTMLInputElement>("#prospectSuppressionDnc")?.checked);
    if (!reason) {
      toast("请填写禁止联系原因", "error");
      return;
    }
    void mutateProspectQualification(item, "/suppress", {
      requestId: prospectRequestId("suppression"),
      scope: "organization_all",
      action: "imposed",
      reasonCode: dnc ? "HUMAN_DO_NOT_CONTACT" : "HUMAN_TEMPORARY_SUPPRESSION",
      reasonNote: reason,
      effectiveAt: new Date().toISOString(),
      expiresAt: dnc ? "" : new Date(`${daysFromNow(90)}T23:59:59.000Z`).toISOString(),
      doNotContact: dnc
    }, event.currentTarget as HTMLButtonElement, "禁止联系状态已生效");
  });
}
