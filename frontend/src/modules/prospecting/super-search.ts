/**
 * 搜客 · 超级搜索与线索来源
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { isLeadSourceExecutable } from "../../lead-source-selection";
import { activateNavView, leadBriefMode, leadFinderJobs, state } from "../../prototype-api";
import { loadLeadProviders } from "../dashboard";
import { type LeadAiParsed, escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { leadFinderValues, openLeadSourceCenter, renderLeadSourceChips } from "../lead-sources";

export let leadFinderMode: "standard" | "super" = "standard";

let leadSuperPreviewTimer = 0;

export function currentLeadFinderTitle() {
  const product = qs<HTMLInputElement>("#leadProductKeywords")?.value.trim().split(/,|，/)[0]?.trim() || "产品";
  const country = qs<HTMLInputElement>("#leadCountries")?.value.trim().split(/,|，/)[0]?.trim() || "目标市场";
  const customerType = qs<HTMLSelectElement>("#leadCustomerTypes");
  const type = customerType?.value === "*"
    ? "全部客户"
    : customerType?.value.split("/")[0]?.trim() || "客户";
  return `${country} · ${product} · ${type}`;
}

export function currentLeadFinderSubtitle() {
  const industry = qs<HTMLInputElement>("#leadIndustryInput")?.value.trim().split(/,|，/)[0]?.trim() || "行业待补充";
  const limit = qs<HTMLSelectElement>("#leadLimit")?.value || "20";
  return `${industry} · 目标 ${limit} 条 · 人工核验后入线索`;
}

export function currentLeadFinderSources() {
  return state.selectedLeadSources
    .map((id) => state.leadProviders.find((provider) => provider.id === id)?.name || id)
    .filter(Boolean);
}

const superWebProviderPriority = ["anysearch", "serper", "brave", "serpapi"];

export function superWebProviders(executableOnly = false) {
  return state.leadProviders
    .filter((provider) =>
      provider.category === "web"
      && provider.accessMode === "api"
      && provider.capabilities.includes("web")
      && (!executableOnly || isLeadSourceExecutable(provider))
    )
    .sort((left, right) => {
      const leftIndex = superWebProviderPriority.indexOf(left.id);
      const rightIndex = superWebProviderPriority.indexOf(right.id);
      return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex);
    });
}

export function selectedSuperWebProviderIds() {
  const webIds = new Set(superWebProviders().map((provider) => provider.id));
  return state.selectedLeadSources.filter((providerId) => webIds.has(providerId));
}

export function superMapProviders(executableOnly = false) {
  return state.leadProviders.filter((provider) =>
    provider.accessMode === "api"
    && provider.capabilities.includes("maps")
    && (!executableOnly || isLeadSourceExecutable(provider))
  );
}

export function selectedSuperMapProviderIds() {
  const mapIds = new Set(superMapProviders().map((provider) => provider.id));
  return state.selectedLeadSources.filter((providerId) => mapIds.has(providerId));
}

function superAiDiscoveryProvider() {
  return state.leadProviders.find((provider) =>
    provider.id === "ai_search"
    && provider.accessMode === "api"
    && provider.capabilities.includes("ai")
  );
}

export function selectedSuperAiDiscoveryProviderIds() {
  const provider = superAiDiscoveryProvider();
  return provider && state.selectedLeadSources.includes(provider.id) ? [provider.id] : [];
}

export function superWebSearchMode(): "off" | "api" {
  return leadFinderMode === "super" && Boolean(qs<HTMLInputElement>("#leadSuperWebSearch")?.checked)
    ? "api"
    : "off";
}

export function superMapSearchMode(): "off" | "google_places" {
  return leadFinderMode === "super" && Boolean(qs<HTMLInputElement>("#leadSuperMapSearch")?.checked)
    ? "google_places"
    : "off";
}

export function superAiDiscoveryMode(): "off" | "model" {
  return leadFinderMode === "super" && Boolean(qs<HTMLInputElement>("#leadSuperAiDiscovery")?.checked)
    ? "model"
    : "off";
}

export function renderSuperWebSearchOption() {
  const checkbox = qs<HTMLInputElement>("#leadSuperWebSearch");
  const status = qs<HTMLElement>("#leadSuperWebStatus");
  if (!checkbox || !status) return;
  const selectedNames = selectedSuperWebProviderIds().map((providerId) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId
  );
  status.textContent = checkbox.checked
    ? selectedNames.length ? selectedNames.join("、") : "等待配置可用来源"
    : "未启用";
}

export function renderSuperMapSearchOption() {
  const checkbox = qs<HTMLInputElement>("#leadSuperMapSearch");
  const status = qs<HTMLElement>("#leadSuperMapStatus");
  if (!checkbox || !status) return;
  const selectedNames = selectedSuperMapProviderIds().map((providerId) =>
    state.leadProviders.find((provider) => provider.id === providerId)?.name || providerId
  );
  status.textContent = checkbox.checked
    ? selectedNames.length ? selectedNames.join("、") : "等待配置可用来源"
    : "未启用";
}

export function renderSuperAiDiscoveryOption() {
  const checkbox = qs<HTMLInputElement>("#leadSuperAiDiscovery");
  const status = qs<HTMLElement>("#leadSuperAiStatus");
  if (!checkbox || !status) return;
  const provider = superAiDiscoveryProvider();
  status.textContent = checkbox.checked
    ? provider && isLeadSourceExecutable(provider) ? provider.name : "等待配置可用模型"
    : "未启用";
}

export async function toggleSuperWebSearch(enabled: boolean) {
  const checkbox = qs<HTMLInputElement>("#leadSuperWebSearch");
  if (!checkbox) return;
  if (!enabled) {
    const webIds = new Set(superWebProviders().map((provider) => provider.id));
    state.selectedLeadSources = state.selectedLeadSources.filter((providerId) => !webIds.has(providerId));
    state.leadSourceSelectionTouched = true;
    renderLeadSourceChips();
    renderSuperWebSearchOption();
    renderSuperSearchPreview();
    return;
  }
  await loadLeadProviders();
  const selectedExecutable = selectedSuperWebProviderIds().filter((providerId) =>
    superWebProviders(true).some((provider) => provider.id === providerId)
  );
  if (!selectedExecutable.length) {
    const provider = superWebProviders(true)[0];
    if (provider) {
      state.selectedLeadSources = [...new Set([...state.selectedLeadSources, provider.id])];
      state.leadSourceSelectionTouched = true;
    } else {
      checkbox.checked = false;
      renderSuperWebSearchOption();
      openLeadSourceCenter(superWebProviders()[0]?.id);
      toast("请先配置并启用一个 Web Search API", "error");
      return;
    }
  }
  renderLeadSourceChips();
  renderSuperWebSearchOption();
  renderSuperSearchPreview();
}

export async function toggleSuperMapSearch(enabled: boolean) {
  const checkbox = qs<HTMLInputElement>("#leadSuperMapSearch");
  if (!checkbox) return;
  if (!enabled) {
    const mapIds = new Set(superMapProviders().map((provider) => provider.id));
    state.selectedLeadSources = state.selectedLeadSources.filter((providerId) => !mapIds.has(providerId));
    state.leadSourceSelectionTouched = true;
    renderLeadSourceChips();
    renderSuperMapSearchOption();
    renderSuperSearchPreview();
    return;
  }
  await loadLeadProviders();
  const provider = superMapProviders(true).find((item) => item.id === "google_places");
  if (!provider) {
    checkbox.checked = false;
    renderSuperMapSearchOption();
    openLeadSourceCenter("google_places");
    toast("请先配置并启用 Google Places API", "error");
    return;
  }
  state.selectedLeadSources = [...new Set([...state.selectedLeadSources, provider.id])];
  state.leadSourceSelectionTouched = true;
  renderLeadSourceChips();
  renderSuperMapSearchOption();
  renderSuperSearchPreview();
}

export async function toggleSuperAiDiscovery(enabled: boolean) {
  const checkbox = qs<HTMLInputElement>("#leadSuperAiDiscovery");
  if (!checkbox) return;
  if (!enabled) {
    state.selectedLeadSources = state.selectedLeadSources.filter((providerId) => providerId !== "ai_search");
    state.leadSourceSelectionTouched = true;
    renderLeadSourceChips();
    renderSuperAiDiscoveryOption();
    renderSuperSearchPreview();
    return;
  }
  await loadLeadProviders();
  const provider = superAiDiscoveryProvider();
  if (!isLeadSourceExecutable(provider)) {
    checkbox.checked = false;
    renderSuperAiDiscoveryOption();
    activateNavView("ai-config", () => {
      qs<HTMLInputElement>("#gptApiKeyInput")?.focus();
      toast("启用模型并勾选自动获客后，即可使用 AI 深度发现", "error");
    });
    return;
  }
  state.selectedLeadSources = [...new Set([...state.selectedLeadSources, "ai_search"])];
  state.leadSourceSelectionTouched = true;
  renderLeadSourceChips();
  renderSuperAiDiscoveryOption();
  renderSuperSearchPreview();
}

export function renderSuperSearchPreview() {
  const box = qs<HTMLElement>("#leadSuperPlan");
  if (!box) return;
  if (leadFinderMode !== "super") return;
  const products = leadFinderValues("#leadProductKeywords");
  const markets = leadFinderValues("#leadCountries");
  const customerTypes = leadFinderValues("#leadCustomerTypes");
  const industries = leadFinderValues("#leadIndustryInput");
  renderSuperWebSearchOption();
  const webSearchMode = superWebSearchMode();
  renderSuperMapSearchOption();
  const mapSearchMode = superMapSearchMode();
  renderSuperAiDiscoveryOption();
  const aiDiscoveryMode = superAiDiscoveryMode();
  const providerIds = state.selectedLeadSources.filter((id) => state.leadProviders.some((provider) =>
    provider.id === id
    && provider.accessMode === "api"
    && (webSearchMode === "api" || provider.category !== "web")
    && (mapSearchMode === "google_places" || !provider.capabilities.includes("maps"))
    && (aiDiscoveryMode === "model" || provider.id !== "ai_search")
  ));
  if (!products.length || !markets.length || !customerTypes.length || !providerIds.length) {
    box.innerHTML = `<span>填写产品、市场、客户类型并选择数据源后生成搜索计划</span>`;
    return;
  }
  window.clearTimeout(leadSuperPreviewTimer);
  leadSuperPreviewTimer = window.setTimeout(async () => {
    try {
      const result = await api<{ preview: { maxRounds: number; maximumCells: number; cellsPerRound: number; coverageCombinations: number; providerCount: number; webProviderCount: number; mapProviderCount: number; aiDiscoveryProviderCount: number; targetCandidateCount: number; maxDurationMinutes: number } }>("/api/prospect-super-search/preview", {
        method: "POST",
        body: JSON.stringify({
          products, markets, customerTypes, industries, providerIds, webSearchMode, mapSearchMode, aiDiscoveryMode,
          depth: qs<HTMLSelectElement>("#leadSuperDepth")?.value || "deep",
          targetCandidateCount: Number(qs<HTMLInputElement>("#leadSuperTarget")?.value || 300),
          maxDurationMinutes: Number(qs<HTMLSelectElement>("#leadSuperDuration")?.value || 480),
          costLimit: Number(qs<HTMLInputElement>("#leadSuperCost")?.value || 0),
          currency: Number(qs<HTMLInputElement>("#leadSuperCost")?.value || 0) > 0 ? "USD" : ""
        })
      });
      const plan = result.preview;
      box.innerHTML = `<span><b>${plan.coverageCombinations}</b> 个覆盖组合</span><span><b>${plan.maximumCells}</b> 个来源执行单元</span>${plan.webProviderCount ? `<span><b>${plan.webProviderCount}</b> 个实时 Web API</span>` : ""}${plan.mapProviderCount ? `<span><b>${plan.mapProviderCount}</b> 个地图来源</span>` : ""}${plan.aiDiscoveryProviderCount ? `<span><b>${plan.aiDiscoveryProviderCount}</b> 个 AI 发现来源</span>` : ""}<span><b>${plan.maxRounds}</b> 轮</span><span>目标 <b>${plan.targetCandidateCount}</b> 条</span>`;
    } catch {
      box.innerHTML = `<span>搜索计划暂不可用，请检查条件和数据源</span>`;
    }
  }, 280);
}

export function setLeadFinderMode(mode: "standard" | "super") {
  leadFinderMode = mode;
  qsa<HTMLButtonElement>("[data-lead-search-mode]").forEach((button) => button.classList.toggle("active", button.dataset.leadSearchMode === mode));
  const config = qs<HTMLElement>("#leadSuperSearchConfig");
  if (config) config.hidden = mode !== "super";
  const webSearch = qs<HTMLInputElement>("#leadSuperWebSearch");
  if (mode === "super" && webSearch) {
    webSearch.checked = selectedSuperWebProviderIds().length > 0;
  }
  const mapSearch = qs<HTMLInputElement>("#leadSuperMapSearch");
  if (mode === "super" && mapSearch) {
    mapSearch.checked = selectedSuperMapProviderIds().length > 0;
  }
  const aiDiscovery = qs<HTMLInputElement>("#leadSuperAiDiscovery");
  if (mode === "super" && aiDiscovery) {
    aiDiscovery.checked = selectedSuperAiDiscoveryProviderIds().length > 0;
  }
  const schedule = qs<HTMLInputElement>("#leadFinderScheduleInput");
  const scheduleLine = schedule?.closest<HTMLElement>(".lead-schedule-toggle");
  if (schedule) {
    schedule.disabled = mode === "super";
    if (mode === "super") schedule.checked = false;
  }
  scheduleLine?.classList.toggle("is-disabled", mode === "super");
  // 目标搜索（超级搜索）下隐藏简报方式与表单搜索
  applyBriefMode();
  const title = qs<HTMLButtonElement>("#leadFinderStartButton");
  const inline = qs<HTMLButtonElement>("#leadFinderStartButtonInline");
  [title, inline].forEach((button) => {
    if (button) button.textContent = mode === "super" ? "启动超级搜索" : "开始搜客";
  });
  renderSuperWebSearchOption();
  renderSuperMapSearchOption();
  renderSuperAiDiscoveryOption();
  renderSuperSearchPreview();
  syncLeadFinderStartState();
}

const OFFICIAL_WEBSITE_SEARCH_PROVIDER_IDS = new Set(["anysearch", "brave", "serper", "serpapi", "google_places"]);

export function leadFinderAiReadiness() {
  const config = state.aiConfig;
  if (!config?.enabled || !config.hasApiKey || !config.useLeadFinder) {
    return {
      ready: false,
      message: "请先在「AI 配置」中保存 API Key、启用模型并勾选搜客"
    };
  }
  if (config.webSearchStatus === "passed") {
    return {
      ready: true,
      message: "OpenAI Web Search 已验证，官网将从联网引用中确认"
    };
  }
  const externalSearchReady = state.leadProviders.some((provider) =>
    OFFICIAL_WEBSITE_SEARCH_PROVIDER_IDS.has(provider.id)
    && provider.ready
    && provider.enabled
  );
  if (config.webSearchStatus === "unsupported" && config.lastTestStatus === "passed") {
    return externalSearchReady
      ? {
          ready: true,
          message: "普通 AI 负责生成候选，官网由已配置的搜索 API 补查"
        }
      : {
          ready: false,
          message: "当前模型可以生成企业候选，但不能联网确认官网。请在数据源中心配置 Brave、Serper、SerpApi 或 Google Places"
        };
  }
  if (config.webSearchStatus === "failed") {
    return {
      ready: false,
      message: "普通 AI 调用可用，但 Web Search 测试失败。请检查 Base URL、模型权限后重新测试，或更换 OpenAI 配置"
    };
  }
  return {
    ready: false,
    message: "请先在「AI 配置」中点击测试连接；普通 AI 调用成功不代表可以联网确认官网"
  };
}

export function syncLeadFinderStartState() {
  const aiReady = leadFinderAiReadiness().ready;
  const hasExecutableApiSource = state.leadProviders.some((provider) =>
    provider.id !== "ai_search"
    && isLeadSourceExecutable(provider)
  );
  const urlInput = qs<HTMLTextAreaElement>("#leadFinderUrlInput");
  const urlCount = (urlInput?.value || "").split(/\n|,|，/).map((item) => item.trim()).filter(Boolean).length;
  const needsSource = !aiReady && !hasExecutableApiSource && urlCount === 0;
  ["#leadFinderStartButton", "#leadFinderStartButtonInline", "[data-lead-empty-start]"].forEach((sel) => {
    const button = qs<HTMLButtonElement>(sel);
    if (!button) return;
    button.disabled = false;
    button.title = needsSource ? "自动搜客需要至少一个可执行来源：可配置搜索 API，或启用 AI 搜索" : "";
    button.classList.remove("is-blocked");
  });
  const hint = qs<HTMLElement>("#leadFinderAiRequiredHint");
  if (hint) hint.hidden = !needsSource;
}

export function applyBriefMode() {
  const bp = qs<HTMLElement>(".lead-brief-prompt");
  const fg = qs<HTMLElement>(".lead-form-grid");
  const bm = qs<HTMLElement>(".lead-brief-mode");
  // 超级搜索同样需要搜索条件（目标/产品/市场），因此保留简报与表单，
  // 仅把超级搜索专有的运行配置（目标候选数、时长、深度、费用、来源）叠加在其下方展示
  if (bp) bp.hidden = false;
  if (fg) fg.hidden = false;
  if (bm) bm.hidden = false;
  const nl = leadBriefMode === "nl";
  document.querySelectorAll<HTMLElement>("[data-brief='nl']").forEach((el) => { el.hidden = !nl; });
  // AI 解析预览面板仅在 NL 模式下、且已解析后由解析逻辑显示；切换模式时此处负责收起
  const leadAiPreview = qs<HTMLElement>("#leadAiPreview");
  if (leadAiPreview && !nl) leadAiPreview.hidden = true;
  document.querySelectorAll<HTMLElement>("[data-brief='form']").forEach((el) => { el.hidden = nl; });
  const links = qs<HTMLElement>("#leadFinderSearchLinks");
  if (links) links.hidden = nl; // 人工检索链接由表单派生，自然语言模式下无意义
  qsa<HTMLButtonElement>("[data-lead-brief-mode]").forEach((button) => {
    button.classList.toggle("active", button.dataset.leadBriefMode === leadBriefMode);
  });
}

export function fillLeadAiPreview(data: LeadAiParsed) {
  const preview = qs<HTMLElement>("#leadAiPreview");
  if (preview) preview.hidden = false;
  const set = (sel: string, value: string) => {
    const el = qs<HTMLInputElement>(sel);
    if (el) el.value = value;
  };
  set("#leadAiName", data.name || "");
  set("#leadAiMarkets", data.markets.join(", "));
  set("#leadAiProducts", data.products.join(", "));
  set("#leadAiIndustries", data.industries.join(", "));
  set("#leadAiExclusions", data.exclusions.join(", "));
  const ct = qs<HTMLSelectElement>("#leadAiCustomerType");
  if (ct) ct.value = data.customerType || "*";
}

const LEAD_COUNTRY_OPTIONS = [
  "Global", "United States", "China", "Germany", "United Kingdom", "France", "Japan", "South Korea",
  "India", "Canada", "Mexico", "Brazil", "Turkey", "Italy", "Spain", "Netherlands", "Poland", "Australia",
  "Singapore", "Thailand", "Vietnam", "Malaysia", "Indonesia", "Philippines", "Russia", "UAE", "Saudi Arabia",
  "South Africa", "Chile", "Argentina", "Colombia", "Egypt", "Nigeria", "Sweden", "Switzerland", "Belgium",
  "Austria", "Denmark", "Norway", "Finland", "Portugal", "Ireland", "New Zealand", "Israel", "Qatar",
  "Bangladesh", "Pakistan", "Kazakhstan", "Ukraine", "Southeast Asia", "Europe", "Middle East", "South America",
  "North America"
];

export function populateLeadCountryDatalist() {
  const list = qs<HTMLDataListElement>("#leadCountryList");
  if (!list) return;
  list.innerHTML = LEAD_COUNTRY_OPTIONS.map((country) => `<option value="${escapeHtml(country)}"></option>`).join("");
}

export function currentLeadFinderResultJob() {
  return leadFinderJobs[0] || null;
}

export function currentLeadFinderResults(opportunities = state.websiteOpportunities) {
  const ids = new Set(currentLeadFinderResultJob()?.resultIds || []);
  // CLI 获客不经过搜客任务流水线（没有任务的 resultIds 可挂），结果由后端直接同步进候选池；
  // 若只按任务 resultIds 过滤，这些候选在「可加入搜客清单的候选」里永远不可见
  // （2026-10-07 用户反馈：新增候选在候选与搜客清单都看不到）。这里把本机 CLI 获客的
  // 候选并入候选列表，业务员照常勾选后「加入搜客清单」即可进入搜客清单页。
  return opportunities.filter((item) => ids.has(item.id) || item.source === "cli_acquisition");
}
