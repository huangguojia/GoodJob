/**
 * 搜客 · 站点探测与联系人抽取
 *
 * 由 prospecting.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { renderProspectList, state } from "../../prototype-api";
import { type WebsiteOpportunity, type WebsiteProbeAttempt, type WebsiteProbeEvent, type WebsiteProbeStage } from "../models";
import { formatTime } from "../dashboard";
import { badge, escapeHtml, leadFinderDisplayText, qs } from "../shared";
import { renderLeadFinderDetail, scheduleWebsiteProbeRefresh } from "../lead-finder";
import { api, toast } from "../ui";
import { renderLeadFinder } from "../lead-sources";
import { renderProspectDetail } from "./detail";
import { renderWebsiteOpportunities } from "./list";

export const WEBSITE_PROBE_STAGE_LABELS: Record<WebsiteProbeStage, string> = {
  queued: "Queued",
  dns: "DNS check",
  robots: "Access policy check",
  head: "Homepage pre-check",
  body: "Public content review",
  contact_page: "Contact page review",
  ai_extract: "AI-assisted extraction",
  evidence: "Evidence review",
  completed: "Completed",
  failed: "Ended"
};

export const WEBSITE_PROBE_OUTCOME_LABELS: Record<WebsiteProbeAttempt["outcome"], string> = {
  pending: "Pending",
  evidence_found: "Public evidence identified",
  no_evidence: "No reliable public contact or organization evidence",
  robots_denied: "Site access policy declined",
  unreachable: "Official site temporarily unavailable",
  policy_blocked: "Security policy blocked the request",
  rate_limited: "Site request limit reached",
  circuit_open: "Temporary same-domain pause",
  interrupted: "Review interrupted"
};

let activeWebsiteProbeStream: EventSource | null = null;

export function latestWebsiteProbe(item: WebsiteOpportunity) {
  return [...(item.websiteProbeAttempts || [])]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

export function latestWebsiteDiscovery(item: WebsiteOpportunity) {
  return [...(item.websiteDiscoveryAttempts || [])]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

export function latestContactEnrichment(item: WebsiteOpportunity) {
  return [...(item.contactEnrichmentAttempts || [])]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

const WEBSITE_DISCOVERY_PROVIDER_IDS = new Set([
  "ai_search",
  "anysearch",
  "wikidata",
  "brave",
  "serper",
  "serpapi",
  "google_places"
]);

function renderWebsiteDiscoverySourceGuide() {
  const providers = state.leadProviders.filter((provider) =>
    WEBSITE_DISCOVERY_PROVIDER_IDS.has(provider.id)
  );
  if (!providers.length) return "";
  const configurable = providers.find((provider) =>
    provider.requiresKey && (!provider.ready || !provider.enabled)
  );
  return `
    <div class="prospect-website-source-guide">
      <div class="prospect-website-source-guide-head">
        <div><b>Available official-site sources</b><span>Coverage from free sources is limited. Configured search sources will be checked in sequence.</span></div>
        ${configurable ? `<button class="btn" type="button" data-website-source-config="${escapeHtml(configurable.id)}">Configure source</button>` : ""}
      </div>
      <div class="prospect-website-source-list">
        ${providers.map((provider) => {
          const ready = provider.ready && provider.enabled;
          const isAiSearch = provider.id === "ai_search";
          const stateText = isAiSearch
            ? ready ? "Web Search verified" : provider.hasApiKey ? "Web Search not tested" : "Model not configured"
            : provider.requiresKey
            ? ready ? "Connected" : "Not configured"
            : "Built-in free source";
          const note = isAiSearch
            ? `${provider.costNote} Official-site discovery requires a model interface with Responses Web Search.`
            : provider.costNote;
          return `<div><b>${escapeHtml(provider.name)}</b><span>${escapeHtml(note)}</span><em class="${ready ? "is-ready" : ""}">${stateText}</em></div>`;
        }).join("")}
      </div>
    </div>`;
}

export function renderWebsiteDiscoveryPanel(item: WebsiteOpportunity) {
  const attempt = latestWebsiteDiscovery(item);
  if (!attempt) {
    return `
      <section class="prospect-probe-panel">
        <div class="prospect-probe-head"><div><b>Official-site discovery</b><small>Source website · Search API · Domain validation</small></div>${badge("Pending", "gray")}</div>
        <p class="prospect-probe-summary">After candidate review, the system confirms the official site before reviewing public contact channels for eligible international sites.</p>
      </section>`;
  }
  const successful = attempt.outcome === "source_provided" || attempt.outcome === "discovered";
  const outcomeLabel = attempt.outcome === "source_provided"
        ? "Source provided"
    : attempt.outcome === "discovered"
      ? "Search confirmed"
      : attempt.outcome === "not_found"
        ? "Not confirmed"
        : attempt.outcome === "provider_unavailable"
          ? "Search source unavailable"
          : "Search failed";
  const candidates = attempt.candidates.length
    ? `<div class="prospect-probe-detail"><b>候选域名</b><span>${attempt.candidates.map((candidate) => `${escapeHtml(candidate.website)}（${candidate.score} 分）`).join("；")}</span></div>`
    : "";
  return `
    <section class="prospect-probe-panel">
      <div class="prospect-probe-head"><div><b>Official-site discovery</b><small>${escapeHtml(attempt.providerId || "Original source")} · Name and domain validation</small></div>${badge(outcomeLabel, successful ? "green" : "amber")}</div>
      <div class="prospect-probe-result ${successful ? "has-evidence" : "is-neutral"}">
        <b>${escapeHtml(attempt.selectedWebsite || "No trusted official site identified")}</b>
        <span>${escapeHtml(attempt.reason)}</span>
      </div>
      ${candidates}
      ${successful ? "" : renderWebsiteDiscoverySourceGuide()}
      <div class="prospect-probe-timeline">
        ${attempt.events.map((entry) => `<div class="prospect-probe-event ${escapeHtml(entry.status)}"><span></span><div><b>${escapeHtml(entry.stage)}</b><small>${escapeHtml(leadFinderDisplayText(entry.message))}</small></div><time>${formatTime(entry.createdAt)}</time></div>`).join("")}
      </div>
    </section>`;
}

export function websiteProbePolicyBlockReason(item: WebsiteOpportunity) {
  const country = String(item.country || "")
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase("en-US")
    .replace(/[.\s_()\-]+/gu, "");
  const blockedCountries = new Set([
    "", "unknown", "未知", "待维护", "na", "n/a",
    "cn", "chn", "china", "中国", "中国大陆", "mainlandchina",
    "hk", "hkg", "hongkong", "香港", "中国香港",
    "mo", "mac", "macao", "macau", "澳门", "中国澳门",
    "tw", "twn", "taiwan", "台湾", "中国台湾"
  ]);
  if (blockedCountries.has(country)) {
    return country
      ? "Under the access policy, sites in China, Hong Kong, Macao, and Taiwan are not reviewed automatically"
      : "The country is unclear, so the access policy will not review the site automatically";
  }
  try {
    const hostname = new URL(item.website).hostname.toLocaleLowerCase("en-US");
    if (/\.(?:cn|中国|hk|mo|tw)$/iu.test(hostname)) {
      return "This domain is within China, Hong Kong, Macao, or Taiwan; it will not be reviewed automatically";
    }
  } catch {
    return "The website address is invalid and cannot enter the secure review queue";
  }
  return "";
}

function candidateContactFieldIsTrusted(item: WebsiteOpportunity, field: "contact" | "contactInfo") {
  if (!["ai_search", "openai_web_search"].includes(item.source || "")) return true;
  return (item.sourceEvidence || []).some((evidence) =>
    evidence.matchedFields.includes(field)
    && ["official", "corroborated"].includes(evidence.fieldAuthority?.[field] || "")
  );
}

export function websiteContactDisplay(item: WebsiteOpportunity) {
  const recommended = latestContactEnrichment(item)?.recommendedContact;
  if (recommended?.channelValue) {
    return {
      value: recommended.channelValue,
      detail: `${recommended.sourceLabel} · ${recommended.reason}`,
      tone: "ready"
    };
  }
  const extracted = (item.extractedContacts || []).flatMap((contact) => [
    ...contact.emails,
    ...contact.phones,
    ...contact.whatsapp
  ]).find(Boolean) || "";
  const value = (candidateContactFieldIsTrusted(item, "contactInfo")
    ? item.contactInfo?.trim()
    : "") || extracted;
  if (value) {
    return {
      value,
      detail: item.contact?.trim() || "Public contact detail from the official site; confirm it before outreach",
      tone: "ready"
    };
  }
  if (!item.website?.trim()) {
    const discovery = latestWebsiteDiscovery(item);
    return {
      value: "Official site pending",
      detail: discovery?.reason || "Official-site discovery is not complete",
      tone: discovery?.status === "failed" ? "blocked" : "empty"
    };
  }
  if (!/^https:\/\//iu.test(item.website)) {
    return { value: "Website address needs review", detail: "Automated review accepts HTTPS websites only", tone: "empty" };
  }
  const policyBlockReason = websiteProbePolicyBlockReason(item);
  if (policyBlockReason) {
    return { value: "Automatic review unavailable", detail: policyBlockReason, tone: "blocked" };
  }
  const attempt = latestWebsiteProbe(item);
  if (!attempt) {
    return { value: "Pending background review", detail: "The task will run through the controlled queue", tone: "pending" };
  }
  if (attempt.status === "queued") {
    return { value: "Pending background review", detail: "The website review task is queued", tone: "pending" };
  }
  if (attempt.status === "running") {
    const stage = attempt.events.at(-1)?.stage;
    return {
      value: "Official-site review in progress",
      detail: stage ? `Current stage: ${WEBSITE_PROBE_STAGE_LABELS[stage]}` : "Reviewing public company information under controlled access rules",
      tone: "running"
    };
  }
  if (attempt.outcome === "interrupted") {
    return {
      value: "Official-site review interrupted",
      detail: attempt.failureMessage || "The background service restarted or the task made no progress. You can start it again.",
      tone: "blocked"
    };
  }
  if (["unreachable", "rate_limited", "circuit_open"].includes(attempt.outcome)) {
    const failureLabels: Record<string, string> = {
      HTTP_404: "Website address is no longer valid",
      DNS_NOT_FOUND: "Website domain could not be resolved",
      NETWORK_TIMEOUT: "Website response timed out",
      TLS_CERTIFICATE_INVALID: "Website certificate issue",
      CONNECTION_REFUSED: "Website declined the HTTPS connection",
      HTTP_401: "Website declined the request",
      HTTP_403: "Website declined the request",
      HTTP_406: "Website declined the request",
      DOMAIN_CIRCUIT_OPEN: "Website review is temporarily paused"
    };
    return {
      value: failureLabels[attempt.failureCode] || "Official site temporarily unavailable",
      detail: attempt.failureMessage || WEBSITE_PROBE_OUTCOME_LABELS[attempt.outcome],
      tone: "blocked"
    };
  }
  if (attempt.outcome === "robots_denied") {
    return { value: "Site policy declined the request", detail: "Open the official site manually to verify", tone: "blocked" };
  }
  if (attempt.outcome === "policy_blocked") {
    return { value: "Access policy not satisfied", detail: attempt.failureMessage || "Manual website verification is required", tone: "blocked" };
  }
  return {
    value: "No public contact details identified",
    detail: "Review completed. See the report on the right for the process.",
    tone: "empty"
  };
}

export function websiteContactPersonDisplay(item: WebsiteOpportunity) {
  const recommended = latestContactEnrichment(item)?.recommendedContact;
  if (recommended?.contactName
    && !/^(?:待维护|待确认|未知|-|—)$/u.test(recommended.contactName)) {
    return {
      value: recommended.contactName,
      detail: recommended.contactTitle || `${recommended.sourceLabel} public contact`,
      tone: "ready"
    };
  }
  const explicit = item.contact?.trim() || "";
  const matchedExtracted = (item.extractedContacts || []).find((contact) =>
    contact.kind === "person" && contact.name.trim() === explicit
  );
  const extracted = (item.extractedContacts || []).find((contact) =>
    contact.kind === "person"
    && contact.name.trim().split(/\s+/u).length >= 2
  );
  const extractedExplicitLooksLikeName = !matchedExtracted
    || explicit.split(/\s+/u).length >= 2;
  const explicitTrusted = candidateContactFieldIsTrusted(item, "contact")
    || Boolean(matchedExtracted);
  if (explicitTrusted
    && explicit
    && !/^(?:待维护|待确认|未知|-|—)$/u.test(explicit)
    && extractedExplicitLooksLikeName) {
    return {
      value: explicit,
      detail: extracted?.title || "Contact title not identified",
      tone: "ready"
    };
  }
  if (extracted) {
    return {
      value: extracted.name,
      detail: extracted.title || "Public contact from the official site; manual confirmation recommended",
      tone: "ready"
    };
  }
  const attempt = latestWebsiteProbe(item);
  if (attempt?.status === "queued" || attempt?.status === "running") {
    return { value: "Contact review in progress", detail: "Reviewing public information from an eligible international site", tone: "pending" };
  }
  return { value: "Contact name pending", detail: "No contact name was provided by the public sources", tone: "empty" };
}

export function renderWebsiteProbePanel(
  item: WebsiteOpportunity,
  buttonId = "prospectWebsiteProbeButton"
) {
  const attempt = latestWebsiteProbe(item);
  const canStart = item.ownerId === state.user?.id && /^https:\/\//iu.test(item.website);
  if (!attempt) {
    return `
      <section class="prospect-probe-panel">
        <div class="prospect-probe-head"><div><b>Official-site review</b><small>Eligible international sites · Homepage + one same-domain contact page</small></div>${badge("Not started", "gray")}</div>
        <p class="prospect-probe-summary">Only eligible international sites are reviewed under controlled access rules. AI organizes public contact details that actually appear on the reviewed pages; it does not guess data, download files, or retain source text.</p>
        ${canStart ? `<button class="btn" type="button" id="${buttonId}">Review site for public contacts</button>` : ""}
      </section>`;
  }
  const terminal = attempt.status === "completed" || attempt.status === "failed";
  const evidence = attempt.evidence;
  return `
    <section class="prospect-probe-panel">
      <div class="prospect-probe-head">
        <div><b>Official-site review</b><small>${escapeHtml(attempt.domain)} · ${escapeHtml(attempt.policyVersion)}</small></div>
        ${badge(terminal ? "Ended" : attempt.status === "running" ? "In progress" : "Queued", terminal ? "gray" : "amber")}
      </div>
      <div class="prospect-probe-result ${attempt.outcome === "evidence_found" ? "has-evidence" : "is-neutral"}">
        <b>${escapeHtml(WEBSITE_PROBE_OUTCOME_LABELS[attempt.outcome])}</b>
        <span>${terminal ? "The result does not change company or ICP gates; site evidence is used only for supporting cross-checks." : "Stages are running and results will be appended in real time."}</span>
      </div>
      ${evidence ? `<dl class="prospect-probe-evidence">
        <div><dt>Organization</dt><dd>${escapeHtml(evidence.legalName || evidence.organizationName || "Not identified")}</dd></div>
        <div><dt>Country / language</dt><dd>${escapeHtml([evidence.addressCountry, evidence.language].filter(Boolean).join(" · ") || "Not identified")}</dd></div>
        <div><dt>Business category</dt><dd>${escapeHtml(evidence.businessCategory || "Not identified")}</dd></div>
        <div><dt>Public business email</dt><dd>${escapeHtml(evidence.publicContactEmail || "Not identified")}</dd></div>
        <div><dt>Page title</dt><dd>${escapeHtml(evidence.pageTitle || "Not identified")}</dd></div>
      </dl>` : ""}
      <div class="prospect-probe-timeline">
        ${attempt.events.map((event) => `<div class="prospect-probe-event ${event.status}"><span></span><div><b>${escapeHtml(WEBSITE_PROBE_STAGE_LABELS[event.stage])}</b><small>${escapeHtml(leadFinderDisplayText(event.message))}</small></div><time>${formatTime(event.createdAt)}</time></div>`).join("")}
      </div>
      ${attempt.failureMessage ? `<div class="prospect-probe-detail"><b>Detailed result</b><span>${escapeHtml(leadFinderDisplayText(attempt.failureMessage))}</span></div>` : ""}
      <div class="prospect-probe-foot"><span>Access policy: ${escapeHtml(attempt.robotsDecision)}</span><span>Response: ${attempt.httpStatus || "-"}</span><span>Content: ${attempt.responseBytes} B</span><span>Redirects: ${attempt.redirected ? "1" : "None"}</span></div>
      ${canStart && terminal ? `<button class="btn" type="button" id="${buttonId}">Review site again</button>` : ""}
    </section>`;
}

export function renderExtractedContactsPanel(item: WebsiteOpportunity) {
  const contacts = item.extractedContacts || [];
  const attempt = latestContactEnrichment(item);
  const running = attempt?.status === "queued" || attempt?.status === "running";
  const attemptStartedAt = new Date(attempt?.startedAt || attempt?.createdAt || 0).getTime();
  const attemptDeadlineAt = new Date(attempt?.deadlineAt || 0).getTime();
  const recoverable = Boolean(
    running
    && Number.isFinite(attemptStartedAt)
    && Date.now() > (Number.isFinite(attemptDeadlineAt) && attemptDeadlineAt > 0
      ? attemptDeadlineAt + 5_000
      : attemptStartedAt + 4 * 60_000)
    && !(item.websiteProbeAttempts || []).some((probe) =>
      new Date(probe.createdAt).getTime() >= attemptStartedAt
      && (probe.status === "queued" || probe.status === "running")
    )
  );
  const legacyContact = contacts.find((contact) =>
    contact.emails[0] || contact.whatsapp[0] || contact.phones[0]
  );
  const legacyChannel = legacyContact?.emails[0]
    ? { type: "email" as const, value: legacyContact.emails[0] }
    : legacyContact?.whatsapp[0]
      ? { type: "whatsapp" as const, value: legacyContact.whatsapp[0] }
      : legacyContact?.phones[0]
        ? { type: "phone" as const, value: legacyContact.phones[0] }
        : null;
  const recommendation = attempt?.recommendedContact || (legacyContact && legacyChannel ? {
    contactName: legacyContact.name,
    contactTitle: legacyContact.title,
    channelType: legacyChannel.type,
    channelValue: legacyChannel.value,
    sourceId: legacyContact.source,
    sourceLabel: legacyContact.sourceLabel || (legacyContact.source === "website_probe" ? "Foreign company website" : legacyContact.source),
    confidence: legacyContact.confidence ?? (legacyContact.source === "website_probe" ? 82 : 65),
    verificationStatus: legacyContact.verificationStatus || (legacyContact.source === "website_probe" ? "source_confirmed" : "unverified"),
    reason: legacyContact.source === "website_probe"
      ? "Public official-site page"
      : "Existing public-source record"
  } : null);
  const statusText = running
    ? "Multi-source review in progress"
    : recommendation
      ? "Contact found"
      : attempt
        ? "Review complete"
        : "Not started";
  const statusTone = running ? "blue" : recommendation ? "green" : "gray";
  const verificationLabel = (status: string) => status === "verified"
    ? "Verified"
    : status === "source_confirmed"
      ? "Source confirmed"
      : status === "syntax_valid"
        ? "Format valid"
        : "Manual confirmation pending";
  const sourceState = (source: NonNullable<WebsiteOpportunity["contactEnrichmentAttempts"]>[number]["sources"][number]) => {
    if (source.status === "queued" || source.status === "running") return { text: "In progress", cls: "is-running" };
    if (source.outcome === "contact_found") return { text: `Found ${source.contactCount}`, cls: "is-found" };
    if (source.outcome === "not_needed") return { text: "Not needed", cls: "is-muted" };
    if (source.outcome === "not_configured") return { text: "Not configured", cls: "is-muted" };
    if (source.outcome === "timed_out") return { text: "Timed out", cls: "is-blocked" };
    if (source.status === "blocked") return { text: "Policy blocked", cls: "is-blocked" };
    if (source.status === "failed") return { text: "Review failed", cls: "is-blocked" };
    return { text: "Not identified", cls: "is-muted" };
  };
  const channelLine = (c: { emails: string[]; phones: string[]; whatsapp: string[] }) => {
    const parts: string[] = [];
    if (c.emails.length) parts.push(`<span class="pe-tag">Email ${escapeHtml(c.emails.join(", "))}</span>`);
    if (c.phones.length) parts.push(`<span class="pe-tag">Phone ${escapeHtml(c.phones.join(", "))}</span>`);
    if (c.whatsapp.length) parts.push(`<span class="pe-tag">WhatsApp ${escapeHtml(c.whatsapp.join(", "))}</span>`);
    return parts.join(" ") || `<span class="pe-tag">No channel</span>`;
  };
  return `
    <section class="prospect-contact-hub">
      <div class="prospect-contact-hub-head">
        <div><b>Contact enrichment</b><small>Public sources · Contact providers · Eligible international official sites</small></div>
        ${badge(statusText, statusTone)}
      </div>
      ${recommendation ? `
        <div class="prospect-contact-recommendation">
          <div><span>Recommended contact</span><b>${escapeHtml(recommendation.channelValue)}</b><small>${escapeHtml([recommendation.contactName, recommendation.contactTitle].filter(Boolean).join(" · ") || "Public company channel")}</small></div>
          <div class="prospect-contact-trust"><strong>${Math.round(recommendation.confidence)}%</strong><span>${escapeHtml(verificationLabel(recommendation.verificationStatus))}</span></div>
          <p>${escapeHtml(recommendation.sourceLabel)} · ${escapeHtml(recommendation.reason)}</p>
        </div>`
        : `<div class="prospect-contact-empty"><b>${running ? "Reviewing multiple sources" : "No usable contact channel identified from the available sources"}</b><span>${escapeHtml(attempt?.summary || "Start the review and continue working; results will update in the background.")}</span></div>`}
      ${attempt?.sources.length ? `<div class="prospect-contact-sources">
        ${attempt.sources.map((source) => {
          const state = sourceState(source);
          const retryAt = source.retryAfterAt ? new Date(source.retryAfterAt) : null;
          const retryHint = retryAt && !Number.isNaN(retryAt.getTime())
            ? ` · Retry after ${retryAt.toLocaleString("en-US", { hour12: false })}`
            : source.retryable ? " · Retry later" : "";
          const taskHint = source.taskId ? ` · Task ${source.taskId}` : "";
          const evidenceLinks = (source.evidenceUrls || []).slice(0, 3).map((url, index) => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">Evidence ${index + 1}</a>`).join("");
          return `<div><span class="prospect-contact-source-mark ${state.cls}"></span><p><b>${escapeHtml(leadFinderDisplayText(source.sourceLabel))}</b><small>${escapeHtml(leadFinderDisplayText(source.message) + retryHint + taskHint)}</small>${source.suggestion ? `<small class="prospect-contact-source-advice">Next step: ${escapeHtml(source.suggestion)}</small>` : ""}${evidenceLinks ? `<span class="prospect-contact-source-links">${evidenceLinks}</span>` : ""}</p><em class="${state.cls}">${escapeHtml(state.text)}</em></div>`;
        }).join("")}
      </div>` : ""}
      <div class="prospect-contact-actions">
        ${item.ownerId === state.user?.id ? `<button class="btn prospect-contact-enrichment-button" type="button" id="prospectContactEnrichmentButton" ${running && !recoverable ? "disabled" : ""}>${running && !recoverable ? "查询中" : "深入查询"}</button>` : ""}
        <span>No qualification review is required first; AI organizes public contact details from the reviewed pages and does not guess channels.</span>
      </div>
      ${contacts.length ? `<details class="prospect-contact-evidence"><summary>View ${contacts.length} source record(s)</summary>
        <div class="prospect-extracted-list">
          ${contacts.map((c) => `
            <div class="prospect-extracted-row ${c.kind === "person" ? "is-person" : "is-company"}">
              <div class="prospect-extracted-head">
                <b>${escapeHtml(c.name || (c.kind === "person" ? "Contact" : "Public company channel"))}</b>
                <span class="prospect-extracted-kind">${escapeHtml(c.sourceLabel || (c.source === "website_probe" ? "Foreign company website" : c.source))} · ${escapeHtml(verificationLabel(c.verificationStatus || (c.source === "website_probe" ? "source_confirmed" : "unverified")))}</span>
              </div>
              ${c.title ? `<div class="prospect-extracted-title">${escapeHtml(c.title)}</div>` : ""}
              <div class="prospect-extracted-channels">${channelLine(c)}</div>
              ${c.evidenceExcerpt ? `<blockquote class="prospect-contact-evidence-quote">${escapeHtml(c.evidenceExcerpt)}</blockquote>` : ""}
              <div class="prospect-extracted-meta"><span>Confidence ${Math.round(c.confidence ?? (c.source === "website_probe" ? 82 : 65))}%</span><span>${(c.corroboratedSources || []).length > 1 ? `${c.corroboratedSources!.length} sources cross-checked` : "Single source"}</span>${c.evidenceUrl ? `<a class="prospect-extracted-src" href="${escapeHtml(c.evidenceUrl)}" target="_blank" rel="noopener">View evidence</a>` : ""}</div>
            </div>`).join("")}
        </div>
      </details>` : ""}
    </section>`;
}

export async function startContactEnrichment(item: WebsiteOpportunity, button?: HTMLButtonElement) {
  if (button) {
    button.disabled = true;
    button.textContent = "查询中";
  }
  try {
    const result = await api<{
      attempt: NonNullable<WebsiteOpportunity["contactEnrichmentAttempts"]>[number] | null;
      opportunity: WebsiteOpportunity;
      replayed: boolean;
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/contact-enrichment`, {
      method: "POST",
      body: JSON.stringify({ force: true })
    });
    Object.assign(item, result.opportunity);
    renderProspectDetail(item);
    renderLeadFinder(state.websiteOpportunities);
    if (qs<HTMLElement>("#leadFinderVerificationDrawer")?.classList.contains("open")) {
      renderLeadFinderDetail(item);
    }
    scheduleWebsiteProbeRefresh();
    toast(result.replayed ? "Contact review is already in progress" : "Multi-source contact review started");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not start contact review", "error");
    if (button) {
      button.disabled = false;
      button.textContent = "深入查询";
    }
  }
}

export async function enrichSelectedProspectContacts(button?: HTMLButtonElement) {
  const candidates = state.websiteOpportunities.filter((item) =>
    state.selectedProspectIds.includes(item.id)
    && item.ownerId === state.user?.id
    && item.status !== "excluded"
  );
  if (!candidates.length) {
    toast("Select at least one candidate for contact review", "error");
    return;
  }
  const originalText = button?.textContent || "Review selected contacts";
  if (button) button.disabled = true;
  let started = 0;
  let failed = 0;
  for (const [index, item] of candidates.entries()) {
    if (button) button.textContent = `Starting ${index + 1}/${candidates.length}`;
    try {
      const result = await api<{
        opportunity: WebsiteOpportunity;
      }>(`/api/prospect-list/${encodeURIComponent(item.id)}/contact-enrichment`, {
        method: "POST",
        body: JSON.stringify({ force: true })
      });
      Object.assign(item, result.opportunity);
      started += 1;
    } catch {
      failed += 1;
    }
  }
  renderProspectList();
  renderLeadFinder(state.websiteOpportunities);
  scheduleWebsiteProbeRefresh();
  if (button) {
    button.disabled = false;
    button.textContent = originalText;
  }
  toast(failed
    ? `${started} started; ${failed} could not start`
    : `${started} contact review(s) started; results will update automatically`, failed ? "error" : "success");
}

async function refreshWebsiteProbe(
  item: WebsiteOpportunity,
  attemptId: string
) {
  const result = await api<{
    attempt: WebsiteProbeAttempt;
    terminal: boolean;
    opportunity: WebsiteOpportunity;
  }>(`/api/prospect-list/${encodeURIComponent(item.id)}/website-probe/${encodeURIComponent(attemptId)}`);
  Object.assign(item, result.opportunity);
  renderWebsiteOpportunities(state.websiteOpportunities);
  renderLeadFinder(state.websiteOpportunities);
  renderProspectList();
  return result;
}

async function pollWebsiteProbe(item: WebsiteOpportunity, attemptId: string) {
  const deadline = Date.now() + 2 * 60 * 1000;
  while (Date.now() < deadline) {
    try {
      const result = await refreshWebsiteProbe(item, attemptId);
      if (result.terminal) return;
    } catch {
      // A later poll can recover from a short API interruption.
    }
    await new Promise((resolve) => window.setTimeout(resolve, 700));
  }
}

function streamWebsiteProbe(item: WebsiteOpportunity, attemptId: string) {
  activeWebsiteProbeStream?.close();
  const attempt = item.websiteProbeAttempts?.find((row) => row.id === attemptId);
  const after = attempt?.events.at(-1)?.sequence || 0;
  const stream = new EventSource(`/api/prospect-list/${encodeURIComponent(item.id)}/website-probe/${encodeURIComponent(attemptId)}/events?after=${after}`);
  activeWebsiteProbeStream = stream;
  stream.addEventListener("probe_event", (raw) => {
    const event = JSON.parse((raw as MessageEvent).data) as WebsiteProbeEvent;
    const current = item.websiteProbeAttempts?.find((row) => row.id === attemptId);
    if (current && !current.events.some((row) => row.id === event.id)) {
      current.events.push(event);
      if (current.status === "queued" && event.stage !== "queued") current.status = "running";
      if (state.selectedProspectId === item.id) renderProspectDetail(item);
    }
  });
  stream.addEventListener("done", () => {
    stream.close();
    if (activeWebsiteProbeStream === stream) activeWebsiteProbeStream = null;
    void refreshWebsiteProbe(item, attemptId);
  });
  stream.onerror = () => {
    stream.close();
    if (activeWebsiteProbeStream === stream) activeWebsiteProbeStream = null;
    void pollWebsiteProbe(item, attemptId);
  };
}

export async function startWebsiteProbe(item: WebsiteOpportunity, button?: HTMLButtonElement) {
  if (button) {
    button.disabled = true;
    button.textContent = "Queuing";
  }
  try {
    const result = await api<{
      attempt: WebsiteProbeAttempt;
      replayed: boolean;
      opportunity: WebsiteOpportunity;
    }>(`/api/prospect-list/${encodeURIComponent(item.id)}/website-probe`, {
      method: "POST",
      body: JSON.stringify({})
    });
    Object.assign(item, result.opportunity);
    renderProspectDetail(item);
    renderLeadFinder(state.websiteOpportunities);
    const terminal = result.attempt.status === "completed" || result.attempt.status === "failed";
    if (terminal) {
      toast("Official-site review completed. See the detail panel for results.");
    } else {
      streamWebsiteProbe(item, result.attempt.id);
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not start official-site review", "error");
    if (button) {
      button.disabled = false;
      button.textContent = "Review site for public contacts";
    }
  }
}
