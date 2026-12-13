// self-test 第 3/7 段：原 try 块第 1094–1716 行，71 条语句、24 次接口调用。
// 语句逐字搬自 r98 的 self-test.ts（顺序不变），跨段变量经 ctx 传入/交出；
// 本文件的等价性由 scripts/body-partition-check.mjs 校验。
import type { SelfTestContext } from "./harness.js";
import { request, websiteDomain } from "./harness.js";
import { decryptProviderConfiguration } from "../credential-security.js";
import { setProviderHttpTestTransport } from "../provider-http-client.js";
import { getStore } from "../store.js";

export async function runSelfTestPart3(ctx: SelfTestContext) {
  // >>> self-test ctx-in（跨段变量注入）
  const adminToken = ctx.adminToken;
  const excludePreview = ctx.excludePreview;
  const excludedOpportunity = ctx.excludedOpportunity;
  const externalId = ctx.externalId;
  const miaToken = ctx.miaToken;
  const previewOpportunity = ctx.previewOpportunity;
  const salesToken = ctx.salesToken;
  const websiteSync = ctx.websiteSync;
  // <<< self-test ctx-in
const restorePreview = await request("/api/prospect-list/batch", {
    method: "PATCH",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ ids: [excludedOpportunity.id], action: "restore" })
  });
if (!excludePreview.response.ok
    || excludePreview.json.opportunities?.[0]?.status !== "excluded"
    || excludePreview.json.opportunities?.[0]?.excludedReason !== "非目标行业"
    || !restorePreview.response.ok
    || restorePreview.json.opportunities?.[0]?.status !== "preview"
    || restorePreview.json.opportunities?.[0]?.excludedReason) {
    throw new Error("prospect exclude and restore failed");
  }
const miaSourceCollision = await request("/api/leads/ingest", {
    method: "POST",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({
      company: "Mia 同编号隔离线索",
      source: websiteSync.json.created[0].lead.source,
      sourceType: "outbound",
      sourceChannel: websiteSync.json.created[0].lead.sourceChannel,
      externalId: previewOpportunity.id,
      sourceUrl: `https://mia-source-${Date.now()}.example`
    })
  });
if (!miaSourceCollision.response.ok
    || miaSourceCollision.json.duplicate
    || miaSourceCollision.json.lead?.ownerId !== "u_sales_mia"
    || miaSourceCollision.json.lead?.id === websiteSync.json.created[0].lead.id) {
    throw new Error("source idempotency must remain isolated by salesperson");
  }
const anonymousCatalog = await request("/api/lead-finder/provider-catalog");
if (anonymousCatalog.response.status !== 401) throw new Error("provider catalog must require authentication");
const salesCatalog = await request("/api/lead-finder/provider-catalog", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const adminCatalog = await request("/api/lead-finder/provider-catalog", {
    headers: { authorization: `Bearer ${adminToken}` }
  });
const catalogProviders = salesCatalog.json.providers || [];
if (!salesCatalog.response.ok || catalogProviders.length < 8) throw new Error("provider catalog read failed");
if (!adminCatalog.response.ok || JSON.stringify(adminCatalog.json.providers) !== JSON.stringify(catalogProviders)) {
    throw new Error("provider catalog must be global neutral metadata");
  }
const catalogPayload = JSON.stringify(salesCatalog.json);
for (const forbiddenField of ["apiKey", "credential", "ownerId", "teamId", "usage"]) {
    if (catalogPayload.includes(`"${forbiddenField}"`)) {
      throw new Error(`provider catalog leaked tenant or credential field: ${forbiddenField}`);
    }
  }
const serperCatalog = catalogProviders.find((item: any) => item.code === "serper");
if (!serperCatalog
    || serperCatalog.accessMode !== "api"
    || !Array.isArray(serperCatalog.capabilities)
    || !Array.isArray(serperCatalog.allowedFields)
    || serperCatalog.licensePolicy?.requiresKey !== true) {
    throw new Error("provider catalog metadata incomplete");
  }
const leadProviders = await request("/api/lead-finder/providers", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
const providerList = leadProviders.json.providers || [];
if (!leadProviders.response.ok || providerList.length < 8) throw new Error("lead providers list failed");
const freeReady = providerList.filter((item: any) => !item.requiresKey && item.ready).length;
const hunterMeta = providerList.find((item: any) => item.id === "hunter");
if (freeReady < 2 || !hunterMeta || hunterMeta.tier !== "paid") throw new Error("lead providers metadata failed");
const aiSearchMeta = providerList.find((item: any) => item.id === "ai_search");
if (!aiSearchMeta || aiSearchMeta.tier !== "ai" || aiSearchMeta.requiresKey !== false) throw new Error("ai search source metadata failed");
const disabledCatalogProvider = getStore().providerCatalog.find((item) => item.code === "gleif");
if (!disabledCatalogProvider) throw new Error("disabled provider status test setup failed");
const originalDisabledCatalogStatus = disabledCatalogProvider.status;
try {
    disabledCatalogProvider.status = "disabled";
    const disabledProviderStatuses = await request("/api/lead-finder/providers", {
      headers: { authorization: `Bearer ${salesToken}` }
    });
    const disabledGleifStatus = disabledProviderStatuses.json.providers
      ?.find((item: { id?: string }) => item.id === "gleif");
    if (!disabledProviderStatuses.response.ok || disabledGleifStatus?.ready !== true || disabledGleifStatus?.enabled !== false) {
      throw new Error("provider status must distinguish ready credentials from disabled catalog");
    }
    const disabledProviderSearch = await request("/api/lead-finder/search", {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({
        goal: "validate disabled provider feedback",
        productKeywords: "",
        countries: "",
        industry: "",
        customerType: "",
        excludeKeywords: "",
        sources: ["gleif"],
        useAi: false,
        limit: 3
      })
    });
    const disabledGleifStat = disabledProviderSearch.json.sourceStats
      ?.find((item: { id?: string }) => item.id === "gleif");
    if (!disabledProviderSearch.response.ok || disabledGleifStat?.errorCode !== "PROVIDER_DISABLED") {
      throw new Error("disabled provider search must return PROVIDER_DISABLED");
    }
  } finally {
    disabledCatalogProvider.status = originalDisabledCatalogStatus;
    await getStore().persist();
  }
const anonymousLeadProviders = await request("/api/lead-finder/providers");
if (anonymousLeadProviders.response.status !== 401) throw new Error("lead providers must require authentication");
const anonymousLeadSourceSave = await request("/api/lead-finder/source-config", {
    method: "POST",
    body: JSON.stringify({ provider: "serper", apiKey: "anonymous-secret", enabled: true })
  });
if (anonymousLeadSourceSave.response.status !== 401) throw new Error("lead source config write must require authentication");
const shirleyProviderSecret = "serper-secret-9911";
const leadSourceSave = await request("/api/lead-finder/source-config", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ provider: "serper", apiKey: shirleyProviderSecret, enabled: true })
  });
const serperStatus = (leadSourceSave.json.providers || []).find((item: any) => item.id === "serper");
if (!leadSourceSave.response.ok || leadSourceSave.json.config?.apiKey !== "****9911" || !serperStatus?.ready || !serperStatus?.enabled) {
    throw new Error("lead source config save failed");
  }
if (JSON.stringify(leadSourceSave.json).includes(shirleyProviderSecret)) {
    throw new Error("lead source config response leaked plaintext API key");
  }
const shirleyConnection = getStore().providerConnections.find((item) =>
    item.providerId === "serper" && item.ownerId === "u_sales_shirley" && item.teamId === "europe"
  );
if (!shirleyConnection
    || shirleyConnection.configurationEncrypted.includes(shirleyProviderSecret)
    || JSON.stringify(shirleyConnection).includes(`"apiKey":"${shirleyProviderSecret}"`)) {
    throw new Error("lead source config must be stored as ciphertext");
  }
const decryptedShirleyConnection = decryptProviderConfiguration(
    shirleyConnection,
    shirleyConnection.configurationEncrypted
  );
if (decryptedShirleyConnection.apiKey !== shirleyProviderSecret) {
    throw new Error("lead source encrypted config cannot be read with its owner context");
  }
for (const tamperedContext of [
    { ...shirleyConnection, ownerId: "u_sales_mia" },
    { ...shirleyConnection, teamId: "another-team" },
    { ...shirleyConnection, providerId: "brave" }
  ]) {
    let tamperBlocked = false;
    try {
      decryptProviderConfiguration(tamperedContext, shirleyConnection.configurationEncrypted);
    } catch {
      tamperBlocked = true;
    }
    if (!tamperBlocked) throw new Error("provider credential AAD tampering must be rejected");
  }
const catalogAfterSecretSave = await request("/api/lead-finder/provider-catalog", {
    headers: { authorization: `Bearer ${salesToken}` }
  });
if (JSON.stringify(catalogAfterSecretSave.json).includes(shirleyProviderSecret)) {
    throw new Error("provider catalog must never expose connection secrets");
  }
const miaBeforeSave = await request("/api/lead-finder/providers", {
    headers: { authorization: `Bearer ${miaToken}` }
  });
const miaSerperBeforeSave = (miaBeforeSave.json.providers || []).find((item: any) => item.id === "serper");
if (miaSerperBeforeSave?.hasApiKey || miaSerperBeforeSave?.enabled) {
    throw new Error("lead source connection leaked to another salesperson");
  }
const miaProviderSecret = "mia-serper-secret-2244";
const miaLeadSourceSave = await request("/api/lead-finder/source-config", {
    method: "POST",
    headers: { authorization: `Bearer ${miaToken}` },
    body: JSON.stringify({ provider: "serper", apiKey: miaProviderSecret, enabled: true })
  });
if (!miaLeadSourceSave.response.ok || miaLeadSourceSave.json.config?.apiKey !== "****2244") {
    throw new Error("second salesperson must be able to save an independent provider connection");
  }
const miaConnection = getStore().providerConnections.find((item) =>
    item.providerId === "serper" && item.ownerId === "u_sales_mia" && item.teamId === "europe"
  );
if (!miaConnection
    || miaConnection.id === shirleyConnection.id
    || miaConnection.configurationEncrypted.includes(miaProviderSecret)
    || decryptProviderConfiguration(miaConnection, miaConnection.configurationEncrypted).apiKey !== miaProviderSecret) {
    throw new Error("provider connections must remain independently encrypted per salesperson");
  }
const hunterProviderSecret = "hunter-secret-8833";
const hunterLeadSourceSave = await request("/api/lead-finder/source-config", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({ provider: "hunter", apiKey: hunterProviderSecret, enabled: true })
  });
if (!hunterLeadSourceSave.response.ok || hunterLeadSourceSave.json.config?.apiKey !== "****8833") {
    throw new Error("hunter provider connection save failed");
  }
const providerLogSearchMarker = `confidential-search-${Date.now()}`;
const providerLogDomainMarker = `provider-log-${Date.now()}.example`;
const providerLogEmailMarker = `buyer@${providerLogDomainMarker}`;
const manuallyVerifiedEmail = `verified-${Date.now()}@example.test`;
const freeSearchRecordMarker = `FREE-${Date.now()}`;
const freeSearchCompany = `Free Search Shared Name ${Date.now()}`;
const originalFetch = globalThis.fetch;
let hunterRateLimited = false;
let serperHealthRateLimited = false;
let enterpriseWebsiteRequestsDuringProviderSearch = 0;
globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.gleif.org/api/v1/lei-records")) {
      const body = JSON.stringify({
        data: [{
          id: freeSearchRecordMarker,
          attributes: {
            lei: freeSearchRecordMarker,
            entity: {
              legalName: { name: freeSearchCompany },
              legalAddress: { country: "DE", city: "Hamburg" }
            }
          }
        }]
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/vnd.api+json", "content-length": String(Buffer.byteLength(body)) }
      });
    }
    if (url.startsWith("https://www.wikidata.org/w/api.php")) {
      const body = JSON.stringify({
        search: [{
          id: `Q-${freeSearchRecordMarker}`,
          label: freeSearchCompany,
          description: "Independent public entity with the same display name",
          concepturi: `https://www.wikidata.org/wiki/Q-${freeSearchRecordMarker}`
        }]
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      });
    }
    if (url.startsWith("https://google.serper.dev/search")) {
      const requestBody = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      if (serperHealthRateLimited && requestBody.q === "industrial product supplier") {
        return new Response("", {
          status: 429,
          headers: { "retry-after": "60" }
        });
      }
      const organic = requestBody.q === "industrial product supplier"
        ? []
        : [{
            title: "Provider Log Test Company",
            link: `https://${providerLogDomainMarker}`,
            snippet: "Public company profile for provider logging test"
          }];
      const body = JSON.stringify({ organic });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      });
    }
    if (url.startsWith("https://api.hunter.io/v2/domain-search?company=")) {
      const body = JSON.stringify({ data: null });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      });
    }
    if (url.startsWith(`https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(providerLogDomainMarker)}`)) {
      if (hunterRateLimited) {
        return new Response("", {
          status: 429,
          headers: { "retry-after": "60" }
        });
      }
      const body = JSON.stringify({
        data: {
          domain: providerLogDomainMarker,
          organization: "Provider Log Test Company",
          emails: [{ value: providerLogEmailMarker, first_name: "Test", last_name: "Buyer" }]
        }
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }
      });
    }
    if (url.startsWith(`https://${providerLogDomainMarker}`)) {
      enterpriseWebsiteRequestsDuringProviderSearch += 1;
      throw new Error("provider search attempted an enterprise webpage request");
    }
    return originalFetch(input, init);
  };
let providerConnectionTest;
let providerSearch;
let providerOpportunity;
setProviderHttpTestTransport(async (url, init) => await globalThis.fetch(url, init));
const runProviderSearch = () => request("/api/lead-finder/search", {
    method: "POST",
    headers: { authorization: `Bearer ${salesToken}` },
    body: JSON.stringify({
      goal: "find importers",
      productKeywords: providerLogSearchMarker,
      countries: "Germany",
      industry: "industrial lighting",
      customerType: "importer",
      excludeKeywords: "",
      sources: ["serper", "hunter"],
      useAi: false,
      limit: 3
    })
  });
try {
    const freeSearchRequest = () => request("/api/lead-finder/free-search", {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({
        productKeywords: freeSearchRecordMarker,
        countries: "Germany",
        industry: "industrial lighting",
        customerType: "importer",
        goal: "verify free provider persistence",
        limit: 4
      })
    });
    const firstFreeSearch = await freeSearchRequest();
    const firstFreeByProvider = new Map<string, any>((firstFreeSearch.json.opportunities || []).map((item: any) => [
      item.sourceEvidence?.[0]?.providerId,
      item
    ]));
    const firstFreeGleif = firstFreeByProvider.get("gleif");
    const firstFreeWikidata = firstFreeByProvider.get("wikidata");
    const firstFreeSourceIds = new Set<string>(
      (firstFreeSearch.json.sourceStats || []).map((item: { id?: string }) => item.id || "")
    );
    if (!firstFreeSearch.response.ok
      || !firstFreeSearch.json.runId
      || !firstFreeSourceIds.has("gleif")
      || !firstFreeSourceIds.has("wikidata")
      || firstFreeSearch.json.incrementalStats?.newCount !== firstFreeSearch.json.opportunities?.length
      || !firstFreeGleif?.id
      || !firstFreeWikidata?.id
      || firstFreeGleif.id === firstFreeWikidata.id
      || firstFreeGleif.company !== firstFreeWikidata.company) {
      throw new Error("free provider search must preserve same-name independent provider records");
    }
    const freeManualEdit = await request(`/api/prospect-list/${firstFreeGleif.id}/details`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({
        company: "人工核验免费源企业",
        business: "人工确认免费源业务",
        country: "德国",
        website: "https://free-provider-verified.example",
        contact: "Free Source Buyer",
        contactInfo: "free-source-buyer@example.test",
        description: "免费入口刷新不得覆盖人工核验字段"
      })
    });
    if (!freeManualEdit.response.ok) throw new Error("free provider opportunity manual edit failed");
    const secondFreeSearch = await freeSearchRequest();
    const secondFreeGleif = secondFreeSearch.json.opportunities
      ?.find((item: any) => item.sourceEvidence?.some((evidence: any) => evidence.providerId === "gleif"));
    const secondFreeWikidata = secondFreeSearch.json.opportunities
      ?.find((item: any) => item.sourceEvidence?.some((evidence: any) => evidence.providerId === "wikidata"));
    if (!secondFreeSearch.response.ok
      || secondFreeGleif?.id !== firstFreeGleif.id
      || secondFreeWikidata?.id !== firstFreeWikidata.id
      || secondFreeSearch.json.incrementalStats?.newCount !== 0
      || secondFreeSearch.json.incrementalStats?.unchangedCount !== secondFreeSearch.json.opportunities?.length
      || secondFreeGleif.company !== "人工核验免费源企业"
      || secondFreeGleif.contactInfo !== "free-source-buyer@example.test"
      || secondFreeGleif.description !== "免费入口刷新不得覆盖人工核验字段") {
      throw new Error("free provider search must return canonical ids and protect manual fields");
    }

    const serpapiCatalog = getStore().providerCatalog.find((item) => item.code === "serpapi");
    const gleifCatalog = getStore().providerCatalog.find((item) => item.code === "gleif");
    if (!serpapiCatalog || !gleifCatalog) throw new Error("provider catalog policy test setup failed");
    const originalSerpapiLicense = { ...serpapiCatalog.licensePolicy };
    const originalGleifLicense = { ...gleifCatalog.licensePolicy };
    try {
      serpapiCatalog.licensePolicy = { ...serpapiCatalog.licensePolicy, requiresKey: false };
      const catalogAllowsKeylessSave = await request("/api/lead-finder/source-config", {
        method: "POST",
        headers: { authorization: `Bearer ${salesToken}` },
        body: JSON.stringify({ provider: "serpapi", apiKey: "", enabled: true })
      });
      if (!catalogAllowsKeylessSave.response.ok) {
        throw new Error("source config must follow catalog key policy when catalog makes a provider keyless");
      }
      gleifCatalog.licensePolicy = { ...gleifCatalog.licensePolicy, requiresKey: true };
      const catalogRequiresKeySave = await request("/api/lead-finder/source-config", {
        method: "POST",
        headers: { authorization: `Bearer ${salesToken}` },
        body: JSON.stringify({ provider: "gleif", apiKey: "", enabled: true })
      });
      if (catalogRequiresKeySave.response.status !== 400) {
        throw new Error("source config must require a key when catalog policy requires one");
      }
    } finally {
      serpapiCatalog.licensePolicy = originalSerpapiLicense;
      gleifCatalog.licensePolicy = originalGleifLicense;
      const temporaryConnectionIndex = getStore().providerConnections.findIndex((item) =>
        item.providerId === "serpapi" && item.ownerId === "u_sales_shirley"
      );
      if (temporaryConnectionIndex >= 0) getStore().providerConnections.splice(temporaryConnectionIndex, 1);
      await getStore().persist();
    }

    const unavailableHunter = await request("/api/lead-finder/search", {
      method: "POST",
      headers: { authorization: `Bearer ${miaToken}` },
      body: JSON.stringify({
        goal: "validate unavailable provider feedback",
        productKeywords: "",
        countries: "",
        industry: "",
        customerType: "",
        excludeKeywords: "",
        sources: ["hunter"],
        useAi: false,
        limit: 3
      })
    });
    const unavailableHunterStat = unavailableHunter.json.sourceStats
      ?.find((item: { id?: string }) => item.id === "hunter");
    const unavailableHunterLog = getStore().providerRequestLogs.find((item) =>
      item.runId === unavailableHunter.json.runId
      && item.providerId === "hunter"
      && item.errorCode === "provider_connection_invalid"
    );
    if (!unavailableHunter.response.ok
      || unavailableHunterStat?.errorCode !== "PROVIDER_CONNECTION_INVALID"
      || unavailableHunterStat?.retryable !== false
      || !unavailableHunterLog) {
      throw new Error("unavailable selected contact provider must return structured feedback and an audit record");
    }

    const unavailableAiSearch = await request("/api/lead-finder/search", {
      method: "POST",
      headers: { authorization: `Bearer ${miaToken}` },
      body: JSON.stringify({
        goal: "validate unavailable AI provider feedback",
        productKeywords: "",
        countries: "",
        industry: "",
        customerType: "",
        excludeKeywords: "",
        sources: ["ai_search"],
        useAi: false,
        limit: 3
      })
    });
    const unavailableAiStat = unavailableAiSearch.json.sourceStats
      ?.find((item: { id?: string }) => item.id === "ai_search");
    const unavailableAiLog = getStore().providerRequestLogs.find((item) =>
      item.runId === unavailableAiSearch.json.runId
      && item.providerId === "ai_search"
      && item.errorCode === "provider_connection_invalid"
    );
    if (!unavailableAiSearch.response.ok
      || unavailableAiStat?.errorCode !== "PROVIDER_CONNECTION_INVALID"
      || unavailableAiStat?.retryable !== false
      || !unavailableAiLog) {
      throw new Error("unavailable AI provider must return structured feedback and an audit record");
    }

    providerConnectionTest = await request("/api/lead-finder/source-config/test", {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({ provider: "serper" })
    });
    if (!providerConnectionTest.response.ok || !providerConnectionTest.json.ok) {
      throw new Error("provider connection test logging setup failed");
    }
    serperHealthRateLimited = true;
    const rateLimitedConnectionTest = await request("/api/lead-finder/source-config/test", {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({ provider: "serper" })
    });
    if (!rateLimitedConnectionTest.response.ok
      || rateLimitedConnectionTest.json.ok
      || rateLimitedConnectionTest.json.errorCode !== "PROVIDER_RATE_LIMITED"
      || rateLimitedConnectionTest.json.retryable !== true
      || !rateLimitedConnectionTest.json.retryAfterAt
      || rateLimitedConnectionTest.json.message.includes(shirleyProviderSecret)) {
      throw new Error("provider connection health failure must return structured retry feedback");
    }
    serperHealthRateLimited = false;
    const firstProviderSearch = await runProviderSearch();
    const firstProviderOpportunity = firstProviderSearch.json.opportunities
      ?.find((item: { website?: string }) => websiteDomain(item.website || "") === providerLogDomainMarker);
    if (!firstProviderSearch.response.ok || !firstProviderOpportunity?.id) {
      throw new Error("initial provider search failed");
    }
    const sameNameDifferentDomain: typeof firstProviderOpportunity = {
      ...firstProviderOpportunity,
      id: `lf_same_name_${Date.now()}`,
      website: `https://same-name-${Date.now()}.example/`,
      contact: "待维护",
      contactInfo: "",
      description: "同名不同官网的独立候选",
      sourceEvidence: [],
      status: "preview",
      createdAt: new Date().toISOString()
    };
    const sameDomainDifferentCountry: typeof firstProviderOpportunity = {
      ...firstProviderOpportunity,
      id: `lf_same_domain_country_${Date.now()}`,
      company: "同官网加拿大独立法人",
      country: "Canada",
      contact: "待维护",
      contactInfo: "",
      description: "相同全球官网但国家不同，不得自动归并",
      sourceEvidence: [],
      status: "preview",
      createdAt: new Date().toISOString()
    };
    getStore().websiteOpportunities.unshift(sameNameDifferentDomain);
    getStore().websiteOpportunities.unshift(sameDomainDifferentCountry);
    await getStore().persist();

    const secondProviderSearch = await runProviderSearch();
    const secondProviderOpportunity = secondProviderSearch.json.opportunities
      ?.find((item: { website?: string }) => websiteDomain(item.website || "") === providerLogDomainMarker);
    const collisionAfterRefresh = getStore().websiteOpportunities
      .find((item) => item.id === sameNameDifferentDomain.id);
    const countryCollisionAfterRefresh = getStore().websiteOpportunities
      .find((item) => item.id === sameDomainDifferentCountry.id);
    if (!secondProviderSearch.response.ok
      || secondProviderOpportunity?.id !== firstProviderOpportunity.id
      || secondProviderSearch.json.incrementalStats?.newCount !== 0
      || secondProviderSearch.json.incrementalStats?.unchangedCount < 1
      || websiteDomain(collisionAfterRefresh?.website || "") === providerLogDomainMarker
      || countryCollisionAfterRefresh?.country !== "Canada"
      || countryCollisionAfterRefresh?.company !== "同官网加拿大独立法人"
      || countryCollisionAfterRefresh?.description !== "相同全球官网但国家不同，不得自动归并") {
      throw new Error("repeated provider search must return the persisted id without merging same-name companies");
    }

    const manualProviderEdit = await request(`/api/prospect-list/${firstProviderOpportunity.id}/details`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({
        company: "人工核验 Provider 企业",
        business: "人工确认工业照明采购",
        country: "德国",
        website: `https://${providerLogDomainMarker}`,
        contact: "Verified Buyer",
        contactInfo: manuallyVerifiedEmail,
        description: "人工核验字段不得被后续 Provider 刷新覆盖"
      })
    });
    if (!manualProviderEdit.response.ok) throw new Error("provider opportunity manual verification edit failed");

    providerSearch = await runProviderSearch();
    providerOpportunity = providerSearch.json.opportunities
      ?.find((item: { id?: string }) => item.id === firstProviderOpportunity.id);
    const providerEvidence = providerOpportunity?.sourceEvidence;
    if (!providerSearch.response.ok
      || !providerSearch.json.runId
      || !providerOpportunity?.id
      || providerOpportunity.company !== "人工核验 Provider 企业"
      || providerOpportunity.contact !== "Verified Buyer"
      || providerOpportunity.contactInfo !== manuallyVerifiedEmail
      || providerOpportunity.description !== "人工核验字段不得被后续 Provider 刷新覆盖"
      || !Array.isArray(providerEvidence)
      || !providerEvidence.some((item: any) =>
        item.providerId === "serper"
        && item.recordType === "discovery_page"
        && new URL(item.sourceUrl).hostname === providerLogDomainMarker
        && /^[a-f0-9]{64}$/.test(item.payloadHash)
      )
      || !providerEvidence.some((item: any) =>
        item.providerId === "hunter"
        && item.recordType === "contact_evidence"
        && new URL(item.sourceUrl).hostname === "api.hunter.io"
        && !item.sourceUrl.includes("api_key")
        && item.matchedFields.includes("contactInfo")
        && /^[a-f0-9]{64}$/.test(item.payloadHash)
    )) {
      throw new Error("provider search evidence and logging contract failed");
    }

    if (enterpriseWebsiteRequestsDuringProviderSearch > 12) {
      throw new Error("automatic foreign website contact verification must remain low frequency");
    }
    hunterRateLimited = true;
    const previousContactAttemptId = getStore().websiteOpportunities
      .find((item) => item.id === firstProviderOpportunity.id)
      ?.contactEnrichmentAttempts?.[0]?.id;
    const rateLimitedProviderSearch = await request(`/api/prospect-list/${firstProviderOpportunity.id}/contact-enrichment`, {
      method: "POST",
      headers: { authorization: `Bearer ${salesToken}` },
      body: JSON.stringify({ force: true })
    });
    const rateLimitDeadline = Date.now() + 2_000;
    let hunterRateLimitSource;
    do {
      const candidate = getStore().websiteOpportunities.find((item) => item.id === firstProviderOpportunity.id);
      const attempt = candidate?.contactEnrichmentAttempts?.find((item) => item.id !== previousContactAttemptId);
      hunterRateLimitSource = attempt?.sources.find((source) => source.sourceId === "hunter");
      if (hunterRateLimitSource?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    } while (Date.now() < rateLimitDeadline);
    if (rateLimitedProviderSearch.response.status !== 202
      || hunterRateLimitSource?.errorCode !== "PROVIDER_RATE_LIMITED"
      || hunterRateLimitSource?.retryable !== true
      || !hunterRateLimitSource?.retryAfterAt) {
      throw new Error("background contact provider rate limit feedback must include retry timing");
    }
    hunterRateLimited = false;
  } finally {
    setProviderHttpTestTransport(null);
    globalThis.fetch = originalFetch;
  }
  // >>> self-test ctx-out（交棒给后面的段）
  Object.assign(ctx, { hunterProviderSecret, leadSourceSave, providerList, providerLogDomainMarker, providerLogEmailMarker, providerLogSearchMarker, providerOpportunity, providerSearch, shirleyConnection, shirleyProviderSecret });
  // <<< self-test ctx-out
}
