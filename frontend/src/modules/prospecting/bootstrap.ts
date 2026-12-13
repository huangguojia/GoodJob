/**
 * 搜客 · 搜客身份引导
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { closeModal, openModal, renderProspectList, state } from "../../prototype-api";
import { type ProspectIdentityAuthorityProvider, type ProspectIdentityBootstrapAttempt, type ProspectIdentityBootstrapProgress, type ProspectIdentityBootstrapProviderGuide, type ProspectIdentityBootstrapView, type User, type WebsiteOpportunity } from "../models";
import { escapeHtml, qs } from "../shared";
import { api, toast } from "../ui";
import { loadProspectQualification, renderProspectDetail } from "./detail";
import { prospectRequestId } from "./list";

export const prospectIdentityBootstrapViews = new Map<string, ProspectIdentityBootstrapView>();

const prospectIdentityBootstrapProgress = new Map<string, ProspectIdentityBootstrapProgress>();

export const prospectIdentityBootstrapLoading = new Set<string>();

let prospectIdentityBootstrapPollKey = "";

let prospectIdentityBootstrapPollTimer = 0;

const PROSPECT_IDENTITY_OUTCOME_LABELS: Record<ProspectIdentityBootstrapAttempt["outcome"], string> = {
  pending: "等待权威来源结果",
  linked: "正式企业身份已绑定",
  not_found: "权威来源未找到该注册号",
  identity_conflict: "企业身份存在冲突，等待人工复核",
  failed: "权威来源任务失败"
};

export function latestProspectIdentityBootstrap(item: WebsiteOpportunity) {
  return [...(item.identityBootstrapAttempts || [])]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

function identityBootstrapProviderHint(provider?: ProspectIdentityBootstrapProviderGuide) {
  if (!provider) return "请选择权威企业注册来源。";
  if (!provider.runtime?.ready) {
    return provider.runtime?.requiresKey && !provider.runtime.hasApiKey
      ? provider.credentialKind === "fair_access_user_agent"
        ? `${provider.name} 需要先配置 Fair Access User-Agent（系统名 联系邮箱），无需申请 API Key。`
        : `${provider.name} 需要先配置 API Key；任务不会在未配置时创建。`
      : `${provider.name} 当前不可执行，请先到数据源中心检查连接。`;
  }
  return `${provider.name} is ready. ${provider.setupNote} This source uses official APIs only and does not review company websites.`;
}

export async function loadProspectIdentityBootstrap(item: WebsiteOpportunity, quiet = true) {
  if (item.ownerId !== state.user?.id || prospectIdentityBootstrapLoading.has(item.id)) return;
  prospectIdentityBootstrapLoading.add(item.id);
  try {
    const view = await api<ProspectIdentityBootstrapView>(
      `/api/prospect-list/${encodeURIComponent(item.id)}/identity-bootstrap`
    );
    prospectIdentityBootstrapViews.set(item.id, view);
    item.identityBootstrapAttempts = view.attempts;
    if (state.selectedProspectId === item.id) renderProspectDetail(item);
  } catch (error) {
    if (!quiet) toast(error instanceof Error ? error.message : "企业身份引导加载失败", "error");
  } finally {
    prospectIdentityBootstrapLoading.delete(item.id);
  }
}

export async function openProspectIdentityConfirmation(item: WebsiteOpportunity) {
  if (!prospectIdentityBootstrapViews.has(item.id)) {
    await loadProspectIdentityBootstrap(item, false);
  }
  const view = prospectIdentityBootstrapViews.get(item.id);
  if (!view) return;
  const country = item.country.trim().toLocaleUpperCase("en-US");
  const preferredId: ProspectIdentityAuthorityProvider = ["GB", "UK", "UNITED KINGDOM"].includes(country)
    ? "companies_house"
    : ["US", "USA", "UNITED STATES"].includes(country)
      ? "sec_edgar"
      : ["FR", "FRANCE", "法国"].includes(country)
        ? "fr_company_search"
        : "gleif";
  const defaultProvider = view.providers.find((provider) =>
    provider.id === preferredId && provider.runtime?.ready
  ) || view.providers.find((provider) => provider.runtime?.ready)
    || view.providers[0];
  const options = view.providers.map((provider) => `
    <option value="${escapeHtml(provider.id)}" ${provider.id === defaultProvider?.id ? "selected" : ""}>${escapeHtml(provider.name)}${provider.runtime?.ready ? "" : "（暂不可用）"}</option>`).join("");
  openModal(`确认公司 · ${item.company}`, `
    <div class="inline-alert"><b>只需确认一次</b><span>系统会通过官方企业登记接口核对公司主体，后续审核会自动沿用结果。</span></div>
    <div class="form-grid" style="margin-top:12px">
      <div class="form-field"><label>登记来源</label><select id="prospectIdentityModalProvider">${options}</select></div>
      <div class="form-field"><label>公司注册号</label><input id="prospectIdentityModalRegistration" maxlength="80" placeholder="${escapeHtml(defaultProvider?.example || "填写公开注册号")}"></div>
      <div class="form-field full"><small id="prospectIdentityModalHint">${escapeHtml(identityBootstrapProviderHint(defaultProvider))}</small></div>
    </div>
    <div class="prospect-company-discovery" id="prospectIdentityDiscoveryResults"><span>不知道注册号时，可让系统从所选官方来源按公司名查找。</span></div>
    <div class="prospect-company-confirm-note"><b>注册号在哪里找</b><span>可从客户官网页脚、公司注册证书或当地官方企业查询结果中取得。系统不会用 AI 猜测注册号。</span></div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn" id="prospectIdentityModalDiscover">自动查找</button><button class="btn primary" id="prospectIdentityModalSubmit">确认公司</button>`);
  const providerSelect = qs<HTMLSelectElement>("#prospectIdentityModalProvider");
  const registrationInput = qs<HTMLInputElement>("#prospectIdentityModalRegistration");
  const hint = qs<HTMLElement>("#prospectIdentityModalHint");
  providerSelect?.addEventListener("change", () => {
    const provider = view.providers.find((entry) => entry.id === providerSelect.value);
    if (hint) hint.textContent = identityBootstrapProviderHint(provider);
    if (registrationInput) registrationInput.placeholder = provider?.example || "填写公开注册号";
  });
  qs<HTMLButtonElement>("#prospectIdentityModalDiscover")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const resultsBox = qs<HTMLElement>("#prospectIdentityDiscoveryResults");
    const providerId = (providerSelect?.value || "") as ProspectIdentityAuthorityProvider;
    if (!providerId || !resultsBox) return;
    button.disabled = true;
    button.textContent = "查找中";
    resultsBox.innerHTML = `<span>正在查询官方企业登记记录...</span>`;
    try {
      const result = await api<{
        candidates: Array<{ company: string; country: string; registrationNumber: string; evidenceSummary: string }>;
        provider: string;
        query: string;
      }>(`/api/prospect-list/${encodeURIComponent(item.id)}/identity-bootstrap/discover`, {
        method: "POST",
        body: JSON.stringify({ providerId })
      });
      resultsBox.innerHTML = result.candidates.length
        ? `<div class="prospect-company-discovery-head"><b>请选择正确公司</b><span>${escapeHtml(result.provider)} 返回 ${result.candidates.length} 条</span></div>${result.candidates.map((candidate) => `<button type="button" data-identity-registration="${escapeHtml(candidate.registrationNumber)}"><b>${escapeHtml(candidate.company)}</b><span>${escapeHtml([candidate.country, candidate.registrationNumber].filter(Boolean).join(" · "))}</span><small>${escapeHtml(candidate.evidenceSummary || "官方登记记录")}</small></button>`).join("")}`
        : `<div class="prospect-company-discovery-empty"><b>未找到匹配记录</b><span>可更换登记来源，或从客户资料中取得注册号后手工填写。</span></div>`;
      resultsBox.querySelectorAll<HTMLButtonElement>("[data-identity-registration]").forEach((candidateButton) => {
        candidateButton.addEventListener("click", () => {
          if (registrationInput) registrationInput.value = candidateButton.dataset.identityRegistration || "";
          resultsBox.querySelectorAll("button").forEach((node) => node.classList.toggle("selected", node === candidateButton));
        });
      });
    } catch (error) {
      resultsBox.innerHTML = `<div class="prospect-company-discovery-empty"><b>自动查找未完成</b><span>${escapeHtml(error instanceof Error ? error.message : "请稍后重试或手工填写")}</span></div>`;
    } finally {
      button.disabled = false;
      button.textContent = "自动查找";
    }
  });
  qs<HTMLButtonElement>("#prospectIdentityModalSubmit")?.addEventListener("click", (event) => {
    void startProspectIdentityBootstrap(item, event.currentTarget as HTMLButtonElement, {
      providerId: (providerSelect?.value || "") as ProspectIdentityAuthorityProvider,
      registrationNumber: registrationInput?.value.trim() || ""
    });
  });
  registrationInput?.focus();
}

function stopProspectIdentityBootstrapPolling() {
  if (prospectIdentityBootstrapPollTimer) window.clearTimeout(prospectIdentityBootstrapPollTimer);
  prospectIdentityBootstrapPollTimer = 0;
  prospectIdentityBootstrapPollKey = "";
}

export function pollProspectIdentityBootstrap(item: WebsiteOpportunity, attemptId: string) {
  const key = `${item.id}:${attemptId}`;
  if (prospectIdentityBootstrapPollKey === key) return;
  stopProspectIdentityBootstrapPolling();
  prospectIdentityBootstrapPollKey = key;
  const tick = async () => {
    if (state.selectedProspectId !== item.id || prospectIdentityBootstrapPollKey !== key) {
      stopProspectIdentityBootstrapPolling();
      return;
    }
    try {
      const result = await api<{
        taskStatus: "running" | "ended";
        attempt: ProspectIdentityBootstrapAttempt;
        candidate: WebsiteOpportunity;
        progress: ProspectIdentityBootstrapProgress | null;
      }>(`/api/prospect-list/${encodeURIComponent(item.id)}/identity-bootstrap/${encodeURIComponent(attemptId)}/reconcile`, {
        method: "POST",
        body: JSON.stringify({})
      });
      Object.assign(item, result.candidate);
      item.identityBootstrapAttempts ||= [];
      const index = item.identityBootstrapAttempts.findIndex((entry) => entry.id === result.attempt.id);
      if (index >= 0) item.identityBootstrapAttempts[index] = result.attempt;
      else item.identityBootstrapAttempts.unshift(result.attempt);
      const view = prospectIdentityBootstrapViews.get(item.id);
      if (view) view.attempts = item.identityBootstrapAttempts;
      if (result.progress) prospectIdentityBootstrapProgress.set(attemptId, result.progress);
      renderProspectDetail(item);
      renderProspectList();
      if (result.taskStatus === "ended") {
        stopProspectIdentityBootstrapPolling();
        if (result.attempt.outcome === "linked") {
          await loadProspectQualification(item, true, true);
          toast("身份核验已结束，正式企业身份已建立");
        } else {
          toast("身份核验已结束，可在详情查看结果");
        }
        return;
      }
    } catch {
      // The next reconciliation can recover from a short API interruption.
    }
    prospectIdentityBootstrapPollTimer = window.setTimeout(tick, 900);
  };
  prospectIdentityBootstrapPollTimer = window.setTimeout(tick, 100);
}

async function startProspectIdentityBootstrap(
  item: WebsiteOpportunity,
  button: HTMLButtonElement,
  input?: { providerId: ProspectIdentityAuthorityProvider | ""; registrationNumber: string }
) {
  const providerId = input?.providerId
    || qs<HTMLSelectElement>("#prospectIdentityProvider")?.value as ProspectIdentityAuthorityProvider | "";
  const registrationNumber = input?.registrationNumber
    || qs<HTMLInputElement>("#prospectIdentityRegistration")?.value.trim()
    || "";
  const view = prospectIdentityBootstrapViews.get(item.id);
  const provider = view?.providers.find((entry) => entry.id === providerId);
  if (!providerId || !registrationNumber) {
    toast("请选择权威来源并填写正式注册号", "error");
    return;
  }
  if (!provider?.runtime?.ready) {
    toast(identityBootstrapProviderHint(provider), "error");
    return;
  }
  button.disabled = true;
  button.textContent = "Creating task";
  try {
    const result = await api<{
      taskStatus: "running" | "ended";
      attempt: ProspectIdentityBootstrapAttempt;
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/identity-bootstrap`, {
      method: "POST",
      body: JSON.stringify({
        providerId,
        registrationNumber,
        requestId: prospectRequestId("identity-bootstrap")
      })
    });
    item.identityBootstrapAttempts ||= [];
    const existing = item.identityBootstrapAttempts.findIndex((entry) => entry.id === result.attempt.id);
    if (existing >= 0) item.identityBootstrapAttempts[existing] = result.attempt;
    else item.identityBootstrapAttempts.unshift(result.attempt);
    if (view) view.attempts = item.identityBootstrapAttempts;
    closeModal();
    renderProspectDetail(item);
    if (result.taskStatus === "ended") toast("Identity review completed. See the detail panel for results.");
    else pollProspectIdentityBootstrap(item, result.attempt.id);
  } catch (error) {
    toast(error instanceof Error ? error.message : "企业身份核验启动失败", "error");
    button.disabled = false;
    button.textContent = "开始身份核验";
  }
}

export function bindProspectIdentityBootstrapActions(root: ParentNode, item: WebsiteOpportunity) {
  const select = qs<HTMLSelectElement>("#prospectIdentityProvider", root);
  const hint = qs<HTMLElement>("#prospectIdentityProviderHint", root);
  const registration = qs<HTMLInputElement>("#prospectIdentityRegistration", root);
  select?.addEventListener("change", () => {
    const provider = prospectIdentityBootstrapViews.get(item.id)?.providers.find((entry) => entry.id === select.value);
    if (hint) hint.textContent = identityBootstrapProviderHint(provider);
    if (registration) registration.placeholder = provider?.example || "输入正式注册号";
  });
  qs<HTMLButtonElement>("#prospectIdentityStartButton", root)?.addEventListener("click", (event) => {
    void startProspectIdentityBootstrap(item, event.currentTarget as HTMLButtonElement);
  });
}
