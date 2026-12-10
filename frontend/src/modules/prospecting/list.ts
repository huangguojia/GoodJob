/**
 * 搜客 · 搜客清单与筛选
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { activateNavView, closeModal, openModal, renderProspectList, state } from "../../prototype-api";
import { type LeadSyncResult, type ProspectOutreachChannel, type ProspectReplyClassification, type Todo, type WebsiteOpportunity } from "../models";
import { renderTodos, requestDashboardRefresh, updateTodoChips } from "../dashboard";
import { badge, escapeHtml, qs, qsa } from "../shared";
import { api, toast } from "../ui";
import { customerDocumentName, openLead, renderLeads } from "../leads";
import { renderLeadFinder } from "../lead-sources";
import { renderTopbarStats } from "../navigation";
import { WEBSITE_PROBE_OUTCOME_LABELS, WEBSITE_PROBE_STAGE_LABELS, latestWebsiteDiscovery, latestWebsiteProbe, websiteContactDisplay, websiteContactPersonDisplay, websiteProbePolicyBlockReason } from "./probe";

export function renderWebsiteOpportunities(opportunities: WebsiteOpportunity[]) {
  const tbody = qs<HTMLElement>("#websiteOpportunityRows");
  const count = qs<HTMLElement>("#websiteOpportunityCount");
  const status = qs<HTMLElement>("#websiteScrapeStatus");
  const modeText = (mode?: WebsiteOpportunity["parseMode"]) => mode === "reference" ? "链接登记" : mode === "ai" ? "AI归纳" : mode === "fallback" ? "AI回退" : "来源归纳";
  const modeTone = (mode?: WebsiteOpportunity["parseMode"]) => mode === "ai" ? "green" : mode === "fallback" ? "amber" : "";
  if (count) count.textContent = `${opportunities.length} 条`;
  if (status && opportunities.length) {
    const synced = opportunities.filter((item) => item.status === "synced").length;
    const aiCount = opportunities.filter((item) => item.parseMode === "ai").length;
    status.innerHTML = `<b>${opportunities.length}</b><span>已登记链接</span>${badge(`${synced} 条已同步`, synced ? "green" : "")}${badge(aiCount ? `${aiCount} 条AI归纳` : "公开资料待补全", aiCount ? "green" : "")}`;
  }
  if (!tbody) return;
  tbody.innerHTML = opportunities.length ? opportunities.map((item) => `
    <tr data-website-opportunity-id="${escapeHtml(item.id)}">
      <td><input type="checkbox" ${item.selected ?? item.status !== "synced" ? "checked" : ""} data-website-select></td>
      <td><input value="${escapeHtml(item.company)}" data-website-field="company"></td>
      <td><input value="${escapeHtml(item.business)}" data-website-field="business"></td>
      <td><input value="${escapeHtml(item.country)}" data-website-field="country"></td>
      <td><input value="${escapeHtml(item.website)}" data-website-field="website"></td>
      <td><input value="${escapeHtml(item.contact)}" data-website-field="contact"></td>
      <td><input value="${escapeHtml(item.contactInfo)}" data-website-field="contactInfo"></td>
      <td><textarea data-website-field="description">${escapeHtml(item.description)}</textarea></td>
      <td>${badge(item.status === "synced" ? "已入线索" : "待处理", item.status === "synced" ? "green" : "amber")}${badge(modeText(item.parseMode), modeTone(item.parseMode))}</td>
    </tr>
  `).join("") : `<tr><td colspan="9" class="empty-cell">暂无待核验企业</td></tr>`;
}

export function collectWebsiteRows() {
  return qsa<HTMLTableRowElement>("#websiteOpportunityRows tr[data-website-opportunity-id]")
    .filter((row) => row.querySelector<HTMLInputElement>("[data-website-select]")?.checked)
    .map((row) => {
      const value = (field: string) => {
        const node = row.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-website-field="${field}"]`);
        return node?.value.trim() || "";
      };
      return {
        id: row.dataset.websiteOpportunityId || "",
        company: value("company"),
        business: value("business"),
        country: value("country"),
        website: value("website"),
        contact: value("contact"),
        contactInfo: value("contactInfo"),
        description: value("description")
      };
    }).filter((item) => item.company && item.website);
}

export function websiteDomain(value: string) {
  try {
    return new URL(value.startsWith("http") ? value : `https://${value}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase();
  }
}

export function normalizeWebsiteLink(value: string) {
  const trimmed = (value || "").trim();
  if (!trimmed) return "#";
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function leadFinderScore(item: WebsiteOpportunity) {
  return Math.max(0, Math.min(100, Math.round(
    item.scorecard?.actionPriority.score || 0
  )));
}

export function leadFinderDuplicateState(item: WebsiteOpportunity) {
  const domain = websiteDomain(item.website);
  const duplicatedCustomer = state.customers.find((customer) => {
    const sameCompany = customer.company.trim().toLowerCase() === item.company.trim().toLowerCase();
    const docText = `${customerDocumentName(customer)} ${customer.documentContact || ""}`.toLowerCase();
    return sameCompany || (domain && docText.includes(domain));
  });
  if (item.customerId || duplicatedCustomer) return { text: "已有客户", tone: "amber" };
  if (item.leadId || item.status === "synced") return { text: "已入线索", tone: "green" };
  return { text: "新候选", tone: "green" };
}

export function leadFinderFilteredRows(opportunities: WebsiteOpportunity[]) {
  return opportunities.filter((item) => {
    const duplicate = leadFinderDuplicateState(item);
    const score = leadFinderScore(item);
    if (state.leadFinderFilter === "pending") return !item.shortlistedAt;
    if (state.leadFinderFilter === "high") return score >= 76;
    if (state.leadFinderFilter === "duplicate") return duplicate.text === "已有客户";
    if (state.leadFinderFilter === "shortlisted") return Boolean(item.shortlistedAt);
    return true;
  });
}

export function contactEmail(value: string) {
  return value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || "";
}

export const PROSPECT_PAGE_SIZE = 10;

const PROSPECT_STATUS_META: Record<WebsiteOpportunity["status"], { label: string; tone: string; action: string }> = {
  preview: { label: "待处理", tone: "amber", action: "查找公开联系人与联系方式" },
  contactable: { label: "可联系", tone: "green", action: "发送开发信或加入线索" },
  contacted: { label: "已联系", tone: "green", action: "等待回复，必要时加入线索跟进" },
  synced: { label: "已入线索", tone: "green", action: "在线索中心继续跟进" },
  excluded: { label: "已排除", tone: "gray", action: "确认原因，必要时恢复处理" }
};

export const PROSPECT_CHANNEL_LABELS: Record<ProspectOutreachChannel, string> = {
  email: "邮件",
  whatsapp: "WhatsApp",
  call: "电话"
};

export const PROSPECT_REPLY_LABELS: Record<ProspectReplyClassification, string> = {
  clear_demand: "明确需求",
  interested_nurture: "有兴趣待培育",
  referral: "转介绍",
  no_current_demand: "当前无需求",
  rejected: "明确拒绝",
  unsubscribed: "要求退订",
  bounced: "联系方式退信",
  auto_unknown: "自动回复/待判断"
};

export function prospectStatusMeta(item: WebsiteOpportunity) {
  return PROSPECT_STATUS_META[item.status] || PROSPECT_STATUS_META.preview;
}

function prospectJoinedTime(item: WebsiteOpportunity) {
  const value = new Date(item.shortlistedAt || item.createdAt).getTime();
  return Number.isFinite(value) ? value : null;
}

function localDateInputBoundary(value: string, dayOffset = 0) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value.trim());
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (date.getFullYear() !== Number(match[1]) || date.getMonth() !== Number(match[2]) - 1 || date.getDate() !== Number(match[3])) return null;
  date.setDate(date.getDate() + dayOffset);
  return date.getTime();
}

function prospectJoinedWindow(now = new Date()) {
  if (state.prospectJoinedRange === "all") return null;
  if (state.prospectJoinedRange === "custom") {
    const start = state.prospectJoinedFrom ? localDateInputBoundary(state.prospectJoinedFrom) : null;
    const end = state.prospectJoinedTo ? localDateInputBoundary(state.prospectJoinedTo, 1) : null;
    return start === null && end === null ? null : { start, end };
  }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (state.prospectJoinedRange === "7d") start.setDate(start.getDate() - 6);
  if (state.prospectJoinedRange === "30d") start.setDate(start.getDate() - 29);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}

export function formatProspectJoinedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function prospectBuyerContacts(item: WebsiteOpportunity) {
  return (item.extractedContacts || []).filter((contact) =>
    (contact.emails || []).length > 0
    && (contact.reasonCodes || []).some((code) => code === "decision_maker" || code === "purchasing")
  );
}

export function prospectBuyerRoleBadge(item: WebsiteOpportunity) {
  const contacts = prospectBuyerContacts(item);
  if (!contacts.length) return "";
  const codes = new Set(contacts.flatMap((contact) => contact.reasonCodes || []));
  return codes.has("decision_maker") ? badge("决策人邮箱", "green") : badge("采购人邮箱", "blue");
}

export function prospectFilteredRows() {
  const keyword = qs<HTMLInputElement>("#prospectSearchInput")?.value.trim().toLowerCase() || "";
  const joinedWindow = prospectJoinedWindow();
  const statusWeight: Record<WebsiteOpportunity["status"], number> = {
    contactable: 0,
    preview: 1,
    contacted: 2,
    synced: 3,
    excluded: 4
  };
  return state.websiteOpportunities
    .filter((item) => Boolean(item.shortlistedAt))
    .slice()
    .filter((item) => {
      const haystack = `${item.company} ${item.business} ${item.country} ${item.website} ${item.contact} ${item.contactInfo} ${item.description}`.toLowerCase();
      if (keyword && !haystack.includes(keyword)) return false;
      if (state.prospectFilter !== "all" && item.status !== state.prospectFilter) return false;
      if (state.prospectBuyerOnly && !prospectBuyerContacts(item).length) return false;
      if (joinedWindow) {
        const joinedAt = prospectJoinedTime(item);
        if (joinedAt === null) return false;
        if (joinedWindow.start !== null && joinedAt < joinedWindow.start) return false;
        if (joinedWindow.end !== null && joinedAt >= joinedWindow.end) return false;
      }
      return true;
    })
    .sort((left, right) => {
      const leftJoined = prospectJoinedTime(left);
      const rightJoined = prospectJoinedTime(right);
      let difference = 0;
      if (state.prospectSort === "joined_desc" || state.prospectSort === "joined_asc") {
        if (leftJoined === null && rightJoined !== null) return 1;
        if (leftJoined !== null && rightJoined === null) return -1;
        difference = ((rightJoined || 0) - (leftJoined || 0)) * (state.prospectSort === "joined_desc" ? 1 : -1);
      } else if (state.prospectSort === "status_changed") {
        const leftChanged = new Date(left.statusChangedAt || left.createdAt).getTime();
        const rightChanged = new Date(right.statusChangedAt || right.createdAt).getTime();
        difference = (Number.isFinite(rightChanged) ? rightChanged : 0) - (Number.isFinite(leftChanged) ? leftChanged : 0);
      } else {
        difference = statusWeight[left.status] - statusWeight[right.status];
        if (!difference) difference = leadFinderScore(right) - leadFinderScore(left);
      }
      return difference || left.id.localeCompare(right.id);
    });
}

export function selectedProspect() {
  return state.websiteOpportunities.find((item) =>
    item.id === state.selectedProspectId && Boolean(item.shortlistedAt)
  ) || null;
}

function prospectLookupDiagnosis(item: WebsiteOpportunity) {
  const person = websiteContactPersonDisplay(item);
  const channel = websiteContactDisplay(item);
  const attempt = latestWebsiteProbe(item);
  const personReady = person.tone === "ready";
  const channelReady = channel.tone === "ready";
  const pending = [person.tone, channel.tone].some((tone) => ["pending", "running"].includes(tone));
  if (personReady && channelReady) return null;

  const reasons: string[] = [];
  const suggestions: string[] = [];
  if (!item.website?.trim()) {
    const discovery = latestWebsiteDiscovery(item);
    reasons.push(discovery?.reason || "The candidate source did not provide an official site, and official-site discovery is not complete.");
    suggestions.push(discovery?.outcome === "provider_unavailable"
      ? "The system will first try OpenAI Web Search and free Wikidata. You can configure Brave Search, Serper, SerpApi, or Google Places if needed."
      : "Review the candidate domains and confidence scores in Official-site discovery, or add the official site manually.");
  } else if (!/^https:\/\//iu.test(item.website)) {
    reasons.push("The current address is not an HTTPS official site and does not meet the secure review requirements.");
    suggestions.push("Confirm the address manually, replace it with the correct HTTPS link, and try again.");
  } else if (websiteProbePolicyBlockReason(item)) {
    reasons.push(websiteProbePolicyBlockReason(item));
    suggestions.push("Open the official site manually. The system will not bypass country or domain restrictions.");
  } else if (!attempt) {
    reasons.push("The candidate is eligible for background completion, but no website review record exists yet.");
    suggestions.push("Wait for the background queue, or start one website review from the report below.");
  } else if (attempt.status === "queued") {
    reasons.push("The website review task is queued and has not started yet.");
    suggestions.push("No resubmission is needed. Results will update when the task runs.");
  } else if (attempt.status === "running") {
    const stage = attempt.events.at(-1)?.stage;
    reasons.push(stage
      ? `Official-site review is in progress at “${WEBSITE_PROBE_STAGE_LABELS[stage]}”.`
      : "Official-site review is in progress under controlled access rules; this is not the final result.");
    suggestions.push("Wait for the task to finish. The page will update the contact details automatically.");
  } else {
    reasons.push(WEBSITE_PROBE_OUTCOME_LABELS[attempt.outcome]);
    if (attempt.failureMessage) reasons.push(attempt.failureMessage);
    if (attempt.outcome === "interrupted") {
      suggestions.push("This task did not establish site availability. You can start the review again.");
    } else if (attempt.failureCode === "HTTP_404" || attempt.failureCode === "DNS_NOT_FOUND") {
      suggestions.push("Confirm the official site address. The system will try the same-domain homepage before treating the site as unavailable.");
    } else if (attempt.failureCode === "TLS_CERTIFICATE_INVALID") {
      suggestions.push("The website certificate has a security issue. The system will not bypass certificate validation; verify manually or wait for the site to be fixed.");
    } else if (["HTTP_401", "HTTP_403", "HTTP_406"].includes(attempt.failureCode)) {
      suggestions.push("The site declined the request. Open the official site manually; the system will not imitate a login or bypass site restrictions.");
    } else if (["unreachable", "rate_limited", "circuit_open"].includes(attempt.outcome)) {
      suggestions.push("The site may be responding slowly or limiting requests. Try the review again later.");
    } else if (["robots_denied", "policy_blocked"].includes(attempt.outcome)) {
      suggestions.push("The system will not bypass website rules. Ask the account owner to verify the official site manually.");
    } else {
      suggestions.push("Review the official contact page manually, or add a business contact from the original public source.");
    }
  }
  if (!personReady && channelReady) {
    reasons.push("A company-level channel was found, but no reliable contact name or title was identified on the public pages.");
    suggestions.push("Use the company-level channel first and confirm the right contact in the first message.");
  } else if (personReady && !channelReady) {
    reasons.push("A contact name was identified, but no matching email, phone number, or WhatsApp channel was found on the public pages.");
    suggestions.push("Do not guess an email address. Confirm the channel through the official contact form or company switchboard.");
  }
  return {
    pending,
    title: pending
      ? "Contact review is still in progress"
      : !personReady && !channelReady
        ? "No contact or contact channel was identified"
        : !personReady
          ? "No verifiable contact name was identified"
          : "No usable contact channel was identified",
    summary: pending
      ? "The background task will update this automatically when it finishes; you do not need to wait here."
      : "This does not mean the company is inactive. It means the available authorized sources and controlled site review did not provide enough evidence.",
    reasons: [...new Set(reasons)],
    suggestions: [...new Set(suggestions)],
    attempt
  };
}

export function renderProspectLookupDiagnosis(item: WebsiteOpportunity) {
  const diagnosis = prospectLookupDiagnosis(item);
  if (!diagnosis) return "";
  const latestEvent = diagnosis.attempt?.events.at(-1);
  return `
    <section class="lead-lookup-diagnosis ${diagnosis.pending ? "is-pending" : ""}" id="leadFinderLookupDiagnosis" tabindex="-1">
      <div class="lead-lookup-diagnosis-head">
        <div><b>${escapeHtml(diagnosis.title)}</b><span>${escapeHtml(diagnosis.summary)}</span></div>
        ${badge(diagnosis.pending ? "In progress" : "Not identified", diagnosis.pending ? "blue" : "amber")}
      </div>
      <div><b>Reason</b><ul>${diagnosis.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul></div>
      <div><b>Next step</b><ul>${diagnosis.suggestions.map((suggestion) => `<li>${escapeHtml(suggestion)}</li>`).join("")}</ul></div>
      <div class="lead-lookup-diagnosis-facts">
        <span>Source: ${escapeHtml(item.sourceLabel || item.source || "Manual entry")}</span>
        <span>Website review: ${escapeHtml(diagnosis.attempt ? WEBSITE_PROBE_OUTCOME_LABELS[diagnosis.attempt.outcome] : "Not started")}</span>
        <span>Latest stage: ${escapeHtml(latestEvent ? WEBSITE_PROBE_STAGE_LABELS[latestEvent.stage] : "No record")}</span>
      </div>
    </section>`;
}

export function leadFinderLookupValue(
  item: WebsiteOpportunity,
  display: { value: string; detail: string; tone: string },
  label: string
) {
  if (display.tone === "ready") {
    return `<b class="is-ready" title="${escapeHtml(display.detail)}">${escapeHtml(display.value)}</b>`;
  }
  return `<button class="lead-lookup-status is-${escapeHtml(display.tone)}" type="button" data-lead-lookup-reason="${escapeHtml(item.id)}" title="${escapeHtml(display.detail)}" aria-label="${escapeHtml(label)}：${escapeHtml(display.value)}，查看原因"><b>${escapeHtml(display.value)}</b><small>查看原因</small></button>`;
}

function prospectsAsSyncRows(ids: string[]) {
  return state.websiteOpportunities.filter((item) => ids.includes(item.id)).map((item) => ({
    id: item.id,
    company: item.company,
    business: item.business,
    country: item.country,
    website: item.website,
    contact: item.contact,
    contactInfo: item.contactInfo,
    description: item.description,
    source: item.source || "",
    sourceLabel: item.sourceLabel || ""
  }));
}

export async function syncProspects(ids: string[], button?: HTMLButtonElement) {
  const opportunities = prospectsAsSyncRows(ids);
  const originalButtonText = button?.textContent || "";
  if (!opportunities.length) {
    toast("请先选择要入线索的候选", "error");
    return;
  }
  const selectedCandidates = state.websiteOpportunities.filter((item) =>
    ids.includes(item.id)
  );
  // 资格审核链已移除：转线索不再要求资格审核通过。
  const invalid = state.websiteOpportunities.filter((item) => ids.includes(item.id) && !["preview", "contactable", "contacted"].includes(item.status));
  if (invalid.length) {
    toast("已排除或已入线索的候选不能重复同步", "error");
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = "加入中";
  }
  try {
    const result = await api<{ created: LeadSyncResult[] }>("/api/tools/website-scrape/sync-opportunities", {
      method: "POST",
      body: JSON.stringify({
        requestId: prospectRequestId("lead-conversion"),
        opportunities
      })
    });
    result.created.forEach((item) => {
      if (!state.leads.some((lead) => lead.id === item.lead.id)) state.leads.unshift(item.lead);
      const existing = state.websiteOpportunities.find((row) => row.id === item.opportunity.id || row.website === item.opportunity.website);
      if (existing) Object.assign(existing, item.opportunity);
      else state.websiteOpportunities.unshift(item.opportunity);
      state.selectedProspectId = item.opportunity.id;
    });
    state.selectedProspectIds = state.selectedProspectIds.filter((id) => !ids.includes(id));
    renderWebsiteOpportunities(state.websiteOpportunities);
    renderLeadFinder(state.websiteOpportunities);
    renderProspectList();
    renderLeads();
    requestDashboardRefresh();
    toast(`已加入 ${result.created.length} 条线索`);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalButtonText;
    }
  }
}

export function requestProspectExclusion(ids: string[], button?: HTMLButtonElement) {
  if (!ids.length) {
    toast("请先选择候选", "error");
    return;
  }
  openModal(
    "排除候选",
    `<div class="form-field"><label>排除原因</label><textarea id="prospectExcludeReasonInput" placeholder="例如：非目标行业、官网失效、联系方式无效"></textarea></div>`,
    `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="confirmProspectExcludeButton">确认排除</button>`
  );
  qs<HTMLButtonElement>("#confirmProspectExcludeButton")?.addEventListener("click", async (event) => {
    const reason = qs<HTMLTextAreaElement>("#prospectExcludeReasonInput")?.value.trim() || "";
    closeModal();
    await updateProspectBatch("exclude", ids, button || event.currentTarget as HTMLButtonElement, reason);
  });
}

export async function updateProspectBatch(
  action: "shortlist" | "exclude" | "restore" | "assign",
  ids: string[],
  button?: HTMLButtonElement,
  reason = ""
) {
  if (!ids.length) {
    toast("请先选择候选", "error");
    return;
  }
  const ownerId = action === "assign" ? qs<HTMLSelectElement>("#prospectAssigneeSelect")?.value || "" : "";
  if (action === "assign" && !ownerId) {
    toast("请选择目标业务员", "error");
    return;
  }
  if (button) button.disabled = true;
  try {
    const requestId = globalThis.crypto?.randomUUID?.()
      || `prospect-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const effectiveAt = new Date().toISOString();
    const result = await api<{ opportunities: WebsiteOpportunity[] }>("/api/prospect-list/batch", {
      method: "PATCH",
      body: JSON.stringify({
        ids,
        action,
        ownerId: ownerId || undefined,
        reason,
        requestId,
        effectiveAt
      })
    });
    result.opportunities.forEach((updated) => {
      const existing = state.websiteOpportunities.find((item) => item.id === updated.id);
      if (existing) Object.assign(existing, updated);
    });
    state.selectedProspectIds = state.selectedProspectIds.filter((id) => !ids.includes(id));
    renderProspectList();
    toast(action === "shortlist" ? "已加入搜客清单" : action === "exclude" ? "已排除所选候选" : action === "restore" ? "已恢复为待核验" : "已完成分配");
  } catch (error) {
    toast(error instanceof Error ? error.message : "批量处理失败", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

export async function openProspectLead(item: WebsiteOpportunity) {
  if (!item.leadId) {
    toast("该候选尚未生成线索", "error");
    return;
  }
  activateNavView("leads");
  await openLead(item.leadId);
}

export async function createSelectedProspectTodo(button?: HTMLButtonElement) {
  const item = selectedProspect();
  if (!item) {
    toast("请先选择一条搜客线索", "error");
    return;
  }
  if (item.ownerId !== state.user?.id) {
    toast("只有归属业务员可以生成跟进待办", "error");
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = "生成中";
  }
  try {
    const result = await api<{ todo: Todo; opportunity: WebsiteOpportunity }>(`/api/prospect-list/${encodeURIComponent(item.id)}/follow-up`, {
      method: "POST",
      body: JSON.stringify({
        channel: item.lastTouchpointChannel || "email",
        priority: leadFinderScore(item) >= 76 ? "high" : "medium"
      })
    });
    syncProspectTodo(result.todo);
    Object.assign(item, result.opportunity);
    renderTodos(state.todos);
    updateTodoChips(state.todos);
    renderTopbarStats();
    renderProspectList();
    toast("已生成搜客跟进待办");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "生成待办";
    }
  }
}

export function syncProspectTodo(todo?: Todo) {
  if (!todo) return;
  const existing = state.todos.find((item) => item.id === todo.id);
  if (existing) Object.assign(existing, todo);
  else state.todos.unshift(todo);
}

export function prospectRequestId(prefix: string) {
  return globalThis.crypto?.randomUUID?.()
    || `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
