/**
 * 米欧客户池（丁总 EspoCRM 的功能页在 GoodJob 里的对应页）。
 *
 * 菜单与字段沿用丁总原系统的叫法：客户 / 公海 / 拜访记录 / 联系人 / 报价 / 话术模板 / 加价口径。
 * 所有判断都在后端（/api/customer-pool/*、/api/customers/*）：加价命中哪条口径、毛利多少、
 * 谁能审批、什么时候回收，这里只负责展示和提交，不在前端重算一遍。
 */
import { escapeHtml, qs, qsa } from "./shared.js";
import { api, toast } from "./ui.js";

type Tab = "customers" | "pool" | "visits" | "contacts" | "quotes" | "scripts" | "markup" | "import";

interface Phone { type: string; number: string }
interface PoolCustomer {
  id: string;
  company: string;
  contact?: string;
  contactTitle?: string;
  customerType?: string;
  employeeCount?: string;
  phoneNumbers?: Phone[];
  emailAddresses?: string[];
  email?: string;
  phone?: string;
  landline?: string;
  qq?: string;
  wechat?: string;
  website?: string;
  ownerId?: string;
  ownerName?: string;
  teamId?: string;
  poolStatus?: string;
  businessCardImageId?: string;
  claimedAt?: string;
  createdAt?: string;
  version?: number;
  stage?: string;
  remark?: string;
}
interface Meta {
  customerTypes: string[];
  employeeCountOptions: string[];
  phoneTypes: Record<string, string>;
  visitMethods: string[];
  scriptCategories: string[];
  quotePlaceholders: string[];
  containerTypes: string[];
  feeTypes: Array<{ key: string; label: string; defaultMatchBy: string }>;
  matchBy: Array<{ key: string; label: string }>;
  users: Array<{ id: string; name: string; role: string }>;
  teamId: string;
  canEditMarkupRules: boolean;
  canReviewQuotes: boolean;
  espocrmConfigured: boolean;
}
interface MarkupRule { id: string; feeType: string; matchBy: string; keyword: string; isDefault: boolean; amount: number; currency: string; note: string; source: string }
interface MarkupMatch { feeType: string; kind: string; amount: number; reason: string; rule: { keyword: string } | null }
interface QuoteLine { feeType: string; label: string; cost: number; markup: number; sell: number; match: MarkupMatch }
interface QuoteResult { currency: string; containerType: string; lines: QuoteLine[]; totalCost: number; totalSell: number; grossProfit: number; grossMarginPct: number; accessorialNotes: string[]; summary: string }
interface QuoteRecord { id: string; number: string; status: string; customerId: string; customerName: string; input: Record<string, unknown>; result: QuoteResult; message: string; reviewNote?: string; createdAt: string }
interface Visit { id: string; customerId: string; customerName: string; contactName: string; visitAt: string; method: string; location: string; purpose: string; content: string; result: string; nextStep: string; nextVisitAt: string }
interface Contact { id: string; customerId: string; customerName: string; name: string; title: string; phoneNumbers: Phone[]; emailAddresses: string[]; wechat: string; isPrimary: boolean; derived?: boolean }
interface Script { id: string; title: string; category: string; content: string; isDefaultQuoteTemplate: boolean }
interface Verdict { customerId: string; company: string; ownerId: string; due: boolean; rule: string | null; reason: string; daysLeft: number | null; canExtend: boolean }

const QUOTE_STATUS: Record<string, [string, string]> = {
  draft: ["草稿", ""],
  pending: ["待审批", "warn"],
  approved: ["已批准", "ok"],
  rejected: ["已退回", "bad"]
};

let meta: Meta | null = null;
let activeTab: Tab = "customers";
let mine: PoolCustomer[] = [];
let pending: QuoteResult | null = null;
let cardImageId = "";
let wired = false;
/** 每次切菜单 +1：异步渲染回来时如果已经切走了，就丢掉这次结果（否则侧栏和内容会对不上） */
let renderSeq = 0;

const body = () => qs<HTMLElement>("#mpBody");
const fmt = (n: number) => Number(n || 0).toLocaleString("en-US");
// 后端存 UTC ISO，显示按浏览器本地时间（直接截字符串会把北京时间早上显示成前一天晚上）
const date = (iso?: string) => {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
};
const userName = (id?: string) => meta?.users.find((u) => u.id === id)?.name || (id ? id : "—");

function fail(error: unknown) {
  toast(error instanceof Error ? error.message : String(error), "error");
}

function post<T>(path: string, payload: unknown, method = "POST") {
  return api<T>(path, { method, body: JSON.stringify(payload ?? {}) });
}

function field(id: string) {
  const el = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`#${id}`);
  return el ? el.value.trim() : "";
}

function options(values: string[], selected = "", blank = "") {
  return (blank ? `<option value="">${escapeHtml(blank)}</option>` : "")
    + values.map((v) => `<option value="${escapeHtml(v)}"${v === selected ? " selected" : ""}>${escapeHtml(v)}</option>`).join("");
}

function customerOptions(selected = "") {
  return mine.length
    ? mine.map((c) => `<option value="${escapeHtml(c.id)}"${c.id === selected ? " selected" : ""}>${escapeHtml(c.company)}</option>`).join("")
    : `<option value="">（先认领或新建客户）</option>`;
}

async function loadMine() {
  mine = (await api<{ customers: PoolCustomer[] }>("/api/customers?scope=mine")).customers;
}

export async function initMioPool(tab?: string) {
  if (!wired) {
    wired = true;
    qsa<HTMLButtonElement>("#mpTabs [data-mp-tab]").forEach((button) => {
      button.addEventListener("click", () => void showTab(button.dataset.mpTab as Tab));
    });
  }
  const seq = ++renderSeq;
  try {
    meta = await api<Meta>("/api/customer-pool/meta");
  } catch (error) {
    fail(error);
    return;
  }
  // 拿 meta 期间用户又点了别的菜单（或两次进入并发）：以最后一次为准
  if (seq !== renderSeq) return;
  await showTab((tab as Tab) || activeTab);
}

export async function showTab(tab: Tab) {
  activeTab = tab;
  document.dispatchEvent(new CustomEvent("mio-pool:tab", { detail: tab }));
  const seq = ++renderSeq;
  qsa<HTMLButtonElement>("#mpTabs [data-mp-tab]").forEach((b) => b.classList.toggle("active", b.dataset.mpTab === tab));
  // 页内切菜单时侧栏二级入口跟着高亮，别让侧栏停在上一个菜单
  qsa<HTMLButtonElement>('.sidebar button[data-view="mio-pool"]').forEach((b) => b.classList.toggle("active", (b.dataset.mioTab || "customers") === tab));
  const root = body();
  if (!root || !meta) return;
  root.innerHTML = `<div class="mp-empty">加载中…</div>`;
  try {
    await loadMine();
    if (seq !== renderSeq) return;
    const render = { customers: renderCustomers, pool: renderPool, visits: renderVisits, contacts: renderContacts, quotes: renderQuotes, scripts: renderScripts, markup: renderMarkup, import: renderImport }[tab];
    await render(root, () => seq === renderSeq);
  } catch (error) {
    root.innerHTML = `<div class="mp-empty">${escapeHtml(error instanceof Error ? error.message : "加载失败")}</div>`;
  }
}

// ---------------------------------------------------------------- 客户
function phoneText(c: PoolCustomer) {
  // 号码是自由文本（手填 / EspoCRM / 名片识别都可能带来），进 innerHTML 前逐条转义
  const phones = (c.phoneNumbers || []).map((p) => escapeHtml(`${meta?.phoneTypes[p.type] || p.type} ${p.number}`));
  if (!phones.length && c.phone) phones.push(escapeHtml(c.phone));
  if (c.landline) phones.push(escapeHtml(`座机 ${c.landline}`));
  return phones.join("<br>") || "—";
}

function phoneRow(type = "mobile", number = "") {
  const types = Object.entries(meta?.phoneTypes || {}).map(([k, v]) => `<option value="${k}"${k === type ? " selected" : ""}>${escapeHtml(v)}</option>`).join("");
  return `<div class="mp-multi-row" data-mp-phone><select>${types}</select><input type="text" value="${escapeHtml(number)}" placeholder="号码"></div>`;
}

function emailRow(value = "") {
  return `<div class="mp-multi-row" data-mp-email><input type="email" value="${escapeHtml(value)}" placeholder="name@example.com"></div>`;
}

async function renderCustomers(root: HTMLElement, _live?: () => boolean) {
  const rows = mine.map((c) => `<tr>
      <td><b>${escapeHtml(c.company)}</b>${c.website ? `<br><span class="mp-note">${escapeHtml(c.website)}</span>` : ""}</td>
      <td>${escapeHtml(c.customerType || "—")}</td>
      <td>${escapeHtml(c.contact || "—")}${c.contactTitle ? `<br><span class="mp-note">${escapeHtml(c.contactTitle)}</span>` : ""}</td>
      <td>${phoneText(c)}</td>
      <td>${escapeHtml((c.emailAddresses || []).join(", ") || c.email || "—")}</td>
      <td>${escapeHtml(c.ownerName || userName(c.ownerId))}</td>
      <td>${escapeHtml(c.teamId || meta!.teamId)}</td>
      <td><button class="mp-btn small" type="button" data-mp-release="${escapeHtml(c.id)}">放回公海</button></td>
    </tr>`).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel">
      <h3>我的客户 <em>${mine.length}</em></h3>
      ${mine.length ? `<table class="mp-table"><thead><tr><th>客户名称</th><th>客户类型</th><th>联系人</th><th>电话</th><th>电子邮件</th><th>当前跟进人</th><th>团队</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">还没有客户：右侧新建，或到「公海」认领</div>`}
    </section>
    <section class="mp-panel" id="mpCustomerForm">
      <h3>新建客户</h3>
      <div class="mp-card">
        <div id="mpCardPreview" class="mp-card-empty">名片照片</div>
        <div class="mp-actions" style="flex-direction:column;align-items:flex-start;">
          <input type="file" id="mpCardFile" accept="image/png,image/jpeg,image/webp" hidden>
          <button class="mp-btn" type="button" id="mpCardPick">上传名片</button>
          <button class="mp-btn primary" type="button" id="mpCardRecognize" disabled>识别名片</button>
          <span class="mp-note" id="mpCardStatus">识别结果只填空，保存前可改</span>
        </div>
      </div>
      <div class="mp-form">
        <div class="mp-field full"><label>客户名称 <i>*</i></label><input id="mpCompany" type="text"></div>
        <div class="mp-field"><label>客户类型 <i>*</i></label><select id="mpType">${options(meta!.customerTypes, "", "请选择")}</select></div>
        <div class="mp-field"><label>员工人数</label><select id="mpEmployees">${options(meta!.employeeCountOptions, "", "—")}</select></div>
        <div class="mp-field"><label>联系人</label><input id="mpContact" type="text"></div>
        <div class="mp-field"><label>联系人职位</label><input id="mpContactTitle" type="text"></div>
        <div class="mp-field full"><label>电话</label><div class="mp-multi" id="mpPhones">${phoneRow()}</div><button class="mp-btn small" type="button" id="mpAddPhone">+ 电话</button></div>
        <div class="mp-field full"><label>电子邮件</label><div class="mp-multi" id="mpEmails">${emailRow()}</div><button class="mp-btn small" type="button" id="mpAddEmail">+ 电子邮件</button></div>
        <div class="mp-field"><label>座机</label><input id="mpLandline" type="text"></div>
        <div class="mp-field"><label>QQ</label><input id="mpQq" type="text"></div>
        <div class="mp-field"><label>微信</label><input id="mpWechat" type="text"></div>
        <div class="mp-field"><label>网站</label><input id="mpWebsite" type="text"></div>
        <div class="mp-field full"><label>其他线索</label><textarea id="mpRemark"></textarea></div>
      </div>
      <div class="mp-side">
        <span>当前跟进人：<b id="mpOwnerPreview">保存后为你本人</b></span>
        <span>团队：<b>${escapeHtml(meta!.teamId)}</b></span>
        <label class="mp-check"><input type="checkbox" id="mpPlaceInPool" checked> 保存后放入公海（展会名片、还没人跟的客户）</label>
      </div>
      <div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveCustomer">保存</button></div>
    </section>
  </div>`;
  cardImageId = "";
  const placeBox = qs<HTMLInputElement>("#mpPlaceInPool");
  const ownerPreview = qs<HTMLElement>("#mpOwnerPreview");
  const syncOwner = () => { if (ownerPreview) ownerPreview.textContent = placeBox?.checked ? "无（在公海，等认领）" : "保存后为你本人"; };
  placeBox?.addEventListener("change", syncOwner);
  syncOwner();
  qs("#mpAddPhone")?.addEventListener("click", () => qs("#mpPhones")?.insertAdjacentHTML("beforeend", phoneRow()));
  qs("#mpAddEmail")?.addEventListener("click", () => qs("#mpEmails")?.insertAdjacentHTML("beforeend", emailRow()));
  qsa<HTMLButtonElement>("[data-mp-release]", root).forEach((b) => b.addEventListener("click", () => void releaseCustomer(b.dataset.mpRelease!)));
  wireCardRecognition();
  qs("#mpSaveCustomer")?.addEventListener("click", () => void saveCustomer());
}

function wireCardRecognition() {
  let dataUrl = "";
  const file = qs<HTMLInputElement>("#mpCardFile");
  const recognize = qs<HTMLButtonElement>("#mpCardRecognize");
  const status = qs<HTMLElement>("#mpCardStatus");
  qs("#mpCardPick")?.addEventListener("click", () => file?.click());
  file?.addEventListener("change", () => {
    const picked = file.files?.[0];
    if (!picked) return;
    const reader = new FileReader();
    reader.onload = () => {
      dataUrl = String(reader.result || "");
      // 换了照片：上一张识别出的 imageId 作废，免得把别家的名片存到这个客户上
      cardImageId = "";
      const preview = qs<HTMLElement>("#mpCardPreview");
      if (preview) preview.outerHTML = `<img id="mpCardPreview" alt="名片照片" src="${escapeHtml(dataUrl)}">`;
      if (recognize) recognize.disabled = false;
    };
    reader.readAsDataURL(picked);
  });
  recognize?.addEventListener("click", async () => {
    if (!dataUrl) return;
    recognize.disabled = true;
    if (status) status.textContent = "识别中…";
    try {
      const result = await post<{ imageId: string; confidence: number; fields: Record<string, unknown> }>("/api/customer-pool/business-card/recognize", { dataUrl });
      cardImageId = result.imageId;
      fillFromCard(result.fields);
      if (status) status.textContent = `已识别（置信度 ${Math.round(result.confidence <= 1 ? (result.confidence || 0) * 100 : result.confidence)}%），请核对后保存`;
    } catch (error) {
      // 识别失败但照片已存：仍把 imageId 带到保存，名片照片不丢
      const savedImageId = (error as { body?: { imageId?: unknown } })?.body?.imageId;
      if (typeof savedImageId === "string" && savedImageId) cardImageId = savedImageId;
      const message = error instanceof Error ? error.message : "识别失败";
      if (status) status.textContent = message;
      toast(message, "warn");
    } finally {
      recognize.disabled = false;
    }
  });
}

function fillFromCard(fields: Record<string, unknown>) {
  const set = (id: string, value: unknown) => {
    const el = qs<HTMLInputElement>(`#${id}`);
    if (el && typeof value === "string" && value) el.value = value;
  };
  set("mpCompany", fields.company);
  set("mpContact", fields.contact);
  set("mpContactTitle", fields.contactTitle);
  set("mpLandline", fields.landline);
  set("mpWechat", fields.wechat);
  const phones = Array.isArray(fields.phoneNumbers) ? fields.phoneNumbers as Phone[] : [];
  if (phones.length) qs("#mpPhones")!.innerHTML = phones.map((p) => phoneRow(p.type, p.number)).join("");
  const emails = Array.isArray(fields.emailAddresses) ? fields.emailAddresses as string[] : [];
  if (emails.length) qs("#mpEmails")!.innerHTML = emails.map((e) => emailRow(e)).join("");
}

async function saveCustomer() {
  const company = field("mpCompany");
  const customerType = field("mpType");
  if (!company) return toast("请填写客户名称", "warn");
  if (!customerType) return toast("请选择客户类型", "warn");
  const phoneNumbers = qsa<HTMLElement>("[data-mp-phone]").map((row) => ({
    type: row.querySelector("select")!.value,
    number: row.querySelector("input")!.value.trim()
  })).filter((p) => p.number);
  const emailAddresses = qsa<HTMLElement>("[data-mp-email]").map((row) => row.querySelector("input")!.value.trim()).filter(Boolean);
  const placeInPublicPool = Boolean(qs<HTMLInputElement>("#mpPlaceInPool")?.checked);
  try {
    await post("/api/customers", {
      company,
      customerType,
      employeeCount: field("mpEmployees") || undefined,
      contact: field("mpContact") || undefined,
      contactTitle: field("mpContactTitle"),
      phoneNumbers,
      emailAddresses,
      landline: field("mpLandline"),
      qq: field("mpQq"),
      wechat: field("mpWechat"),
      website: field("mpWebsite"),
      otherNotes: field("mpRemark"),
      source: "名片",
      businessCardImageId: cardImageId || undefined,
      placeInPublicPool
    });
    toast(placeInPublicPool ? `「${company}」已保存并放入公海` : `「${company}」已保存`, "success");
    await showTab(placeInPublicPool ? "pool" : "customers");
  } catch (error) {
    fail(error);
  }
}

async function releaseCustomer(id: string) {
  const reason = window.prompt("放回公海的原因（至少 2 个字）", "暂不跟进");
  if (!reason) return;
  try {
    await post(`/api/customers/${encodeURIComponent(id)}/release`, { reason });
    toast("已放回公海", "success");
    await showTab("customers");
  } catch (error) {
    fail(error);
  }
}

// ---------------------------------------------------------------- 公海
async function renderPool(root: HTMLElement, live: () => boolean = () => true) {
  const { customers } = await api<{ customers: PoolCustomer[] }>("/api/customers?scope=public");
  if (!live()) return;
  const rows = customers.map((c) => `<tr>
      <td><b>${escapeHtml(c.company)}</b></td>
      <td>${escapeHtml(c.customerType || "—")}</td>
      <td>${escapeHtml(c.contact || "—")}</td>
      <td>${phoneText(c)}</td>
      <td>${c.businessCardImageId ? `<a href="/api/customer-pool/business-card/${escapeHtml(c.businessCardImageId)}" target="_blank" rel="noopener">名片</a>` : "—"}</td>
      <td><button class="mp-btn small primary" type="button" data-mp-claim="${escapeHtml(c.id)}" data-version="${c.version ?? ""}">认领</button></td>
    </tr>`).join("");
  root.innerHTML = `<section class="mp-panel">
      <h3>公海 <em>${customers.length}</em></h3>
      <p class="mp-note">所有人都能搜到公海客户；认领后当前跟进人变成你，别人就看不到联系方式了。超期没联系 / 没跟进 / 没成交的客户会按「回收规则」自动回到这里。</p>
      <div class="mp-field" style="max-width:320px;"><input type="search" id="mpPoolSearch" placeholder="搜索客户名称 / 联系人"></div>
      ${customers.length ? `<table class="mp-table" id="mpPoolTable"><thead><tr><th>客户名称</th><th>客户类型</th><th>联系人</th><th>电话</th><th>名片</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">公海里暂时没有客户</div>`}
    </section>`;
  qs<HTMLInputElement>("#mpPoolSearch")?.addEventListener("input", (event) => {
    const q = (event.target as HTMLInputElement).value.trim().toLowerCase();
    qsa<HTMLTableRowElement>("#mpPoolTable tbody tr").forEach((tr) => { tr.hidden = Boolean(q) && !tr.textContent!.toLowerCase().includes(q); });
  });
  qsa<HTMLButtonElement>("[data-mp-claim]", root).forEach((b) => b.addEventListener("click", async () => {
    try {
      const version = b.dataset.version ? Number(b.dataset.version) : undefined;
      await post(`/api/customers/${encodeURIComponent(b.dataset.mpClaim!)}/claim`, version === undefined || Number.isNaN(version) ? {} : { expectedVersion: version });
      toast("认领成功，当前跟进人已改为你", "success");
      await showTab("customers");
    } catch (error) {
      fail(error);
    }
  }));
}

// ---------------------------------------------------------------- 拜访记录
async function renderVisits(root: HTMLElement, live: () => boolean = () => true) {
  const { visits } = await api<{ visits: Visit[] }>("/api/customer-pool/visits");
  if (!live()) return;
  const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const rows = visits.map((v) => `<tr>
      <td>${escapeHtml(date(v.visitAt))}</td><td><b>${escapeHtml(v.customerName)}</b></td><td>${escapeHtml(v.contactName || "—")}</td>
      <td>${escapeHtml(v.method)}</td><td>${escapeHtml(v.purpose || "—")}</td><td>${escapeHtml(v.content)}</td>
      <td>${escapeHtml(v.result || "—")}</td><td>${escapeHtml(v.nextStep || "—")}${v.nextVisitAt ? `<br><span class="mp-note">下次 ${escapeHtml(date(v.nextVisitAt))}</span>` : ""}</td>
    </tr>`).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>拜访记录 <em>${visits.length}</em></h3>
      ${visits.length ? `<table class="mp-table"><thead><tr><th>拜访时间</th><th>客户</th><th>联系人</th><th>方式</th><th>目的</th><th>内容</th><th>结果</th><th>下一步</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">还没有拜访记录</div>`}
    </section>
    <section class="mp-panel"><h3>写拜访记录</h3>
      <p class="mp-note">保存后同时记一条跟进：客户时间线和公海回收都认它。</p>
      <div class="mp-form">
        <div class="mp-field full"><label>客户 <i>*</i></label><select id="mpVisitCustomer">${customerOptions()}</select></div>
        <div class="mp-field"><label>拜访时间 <i>*</i></label><input id="mpVisitAt" type="datetime-local" value="${now}"></div>
        <div class="mp-field"><label>拜访方式</label><select id="mpVisitMethod">${options(meta!.visitMethods)}</select></div>
        <div class="mp-field"><label>联系人</label><input id="mpVisitContact" type="text"></div>
        <div class="mp-field"><label>地点</label><input id="mpVisitLocation" type="text"></div>
        <div class="mp-field full"><label>拜访目的</label><input id="mpVisitPurpose" type="text"></div>
        <div class="mp-field full"><label>拜访内容 <i>*</i></label><textarea id="mpVisitContent"></textarea></div>
        <div class="mp-field full"><label>拜访结果</label><input id="mpVisitResult" type="text"></div>
        <div class="mp-field"><label>下一步</label><input id="mpVisitNext" type="text"></div>
        <div class="mp-field"><label>下次拜访</label><input id="mpVisitNextAt" type="datetime-local"></div>
      </div>
      <div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveVisit">保存拜访记录</button></div>
    </section></div>`;
  qs("#mpSaveVisit")?.addEventListener("click", async () => {
    const local = (v: string) => (v ? new Date(v).toISOString() : "");
    try {
      await post("/api/customer-pool/visits", {
        customerId: field("mpVisitCustomer"),
        visitAt: local(field("mpVisitAt")),
        method: field("mpVisitMethod"),
        contactName: field("mpVisitContact"),
        location: field("mpVisitLocation"),
        purpose: field("mpVisitPurpose"),
        content: field("mpVisitContent"),
        result: field("mpVisitResult"),
        nextStep: field("mpVisitNext"),
        nextVisitAt: local(field("mpVisitNextAt"))
      });
      toast("拜访记录已保存", "success");
      await showTab("visits");
    } catch (error) {
      fail(error);
    }
  });
}

// ---------------------------------------------------------------- 联系人
async function renderContacts(root: HTMLElement, live: () => boolean = () => true) {
  const { contacts } = await api<{ contacts: Contact[] }>("/api/customer-pool/contacts");
  if (!live()) return;
  const rows = contacts.map((c) => `<tr>
      <td><b>${escapeHtml(c.name)}</b>${c.isPrimary ? ` <span class="mp-tag ok">主联系人</span>` : ""}${c.derived ? ` <span class="mp-tag">客户表单</span>` : ""}</td>
      <td>${escapeHtml(c.title || "—")}</td><td>${escapeHtml(c.customerName)}</td>
      <td>${(c.phoneNumbers || []).map((p) => `${escapeHtml(meta?.phoneTypes[p.type] || p.type)} ${escapeHtml(p.number)}`).join("<br>") || "—"}</td>
      <td>${escapeHtml((c.emailAddresses || []).join(", ") || "—")}</td><td>${escapeHtml(c.wechat || "—")}</td>
    </tr>`).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>联系人 <em>${contacts.length}</em></h3>
      ${contacts.length ? `<table class="mp-table"><thead><tr><th>姓名</th><th>职位</th><th>客户</th><th>电话</th><th>电子邮件</th><th>微信</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">还没有联系人</div>`}
    </section>
    <section class="mp-panel"><h3>新建联系人</h3>
      <div class="mp-form">
        <div class="mp-field full"><label>客户 <i>*</i></label><select id="mpContactCustomer">${customerOptions()}</select></div>
        <div class="mp-field"><label>姓名 <i>*</i></label><input id="mpContactName" type="text"></div>
        <div class="mp-field"><label>职位</label><input id="mpContactRole" type="text"></div>
        <div class="mp-field full"><label>电话</label><div class="mp-multi" id="mpContactPhones">${phoneRow()}</div></div>
        <div class="mp-field full"><label>电子邮件</label><div class="mp-multi" id="mpContactEmails">${emailRow()}</div></div>
        <div class="mp-field"><label>微信</label><input id="mpContactWechat" type="text"></div>
        <label class="mp-check"><input type="checkbox" id="mpContactPrimary"> 主联系人</label>
      </div>
      <div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveContact">保存联系人</button></div>
    </section></div>`;
  qs("#mpSaveContact")?.addEventListener("click", async () => {
    const phoneNumbers = qsa<HTMLElement>("#mpContactPhones [data-mp-phone]").map((row) => ({ type: row.querySelector("select")!.value, number: row.querySelector("input")!.value.trim() })).filter((p) => p.number);
    const emailAddresses = qsa<HTMLElement>("#mpContactEmails [data-mp-email]").map((row) => row.querySelector("input")!.value.trim()).filter(Boolean);
    try {
      await post("/api/customer-pool/contacts", {
        customerId: field("mpContactCustomer"),
        name: field("mpContactName"),
        title: field("mpContactRole"),
        phoneNumbers,
        emailAddresses,
        wechat: field("mpContactWechat"),
        isPrimary: Boolean(qs<HTMLInputElement>("#mpContactPrimary")?.checked)
      });
      toast("联系人已保存", "success");
      await showTab("contacts");
    } catch (error) {
      fail(error);
    }
  });
}

// ---------------------------------------------------------------- 报价（DDP）
function quoteInput() {
  const num = (id: string) => Number(field(id) || 0);
  const customer = mine.find((c) => c.id === field("mpQuoteCustomer"));
  return {
    customerId: customer?.id || undefined,
    customerName: customer?.company || "",
    customerType: customer?.customerType || "",
    product: field("mpQuoteProduct"),
    hsCode: field("mpQuoteHs"),
    declaredValue: num("mpQuoteDeclared") || undefined,
    containerType: field("mpQuoteContainer"),
    destinationAddress: field("mpQuoteAddress"),
    port: field("mpQuotePort"),
    carrier: field("mpQuoteCarrier"),
    clearanceCost: num("mpQuoteClearance"),
    deliveryCost: num("mpQuoteDelivery"),
    oceanCost: num("mpQuoteOcean")
  };
}

function quoteResultHtml(result: QuoteResult, message: string) {
  const lines = result.lines.map((l) => `<tr><td>${escapeHtml(l.label)}</td><td class="num">${fmt(l.cost)}</td><td class="num">+${fmt(l.markup)}</td><td class="num">${fmt(l.sell)}</td><td class="mp-rule-hit">${escapeHtml(l.match.reason)}</td></tr>`).join("");
  return `<div class="mp-result">
      <div class="mp-summary">${escapeHtml(result.summary)}</div>
      <table class="mp-table"><thead><tr><th>费用</th><th>成本</th><th>加价</th><th>报价</th><th>命中口径</th></tr></thead><tbody>${lines}</tbody>
      <tfoot><tr><td><b>合计</b></td><td class="num">${fmt(result.totalCost)}</td><td class="num">${fmt(result.grossProfit)}</td><td class="num"><b>${fmt(result.totalSell)}</b></td><td>毛利率 ${result.grossMarginPct}%</td></tr></tfoot></table>
      ${result.accessorialNotes.length ? `<div class="mp-note">杂费实报实销：${escapeHtml(result.accessorialNotes.join("；"))}</div>` : ""}
      ${message ? `<div class="mp-note" style="margin-top:6px;">发给客户的话术（不含成本和毛利）：</div><pre>${escapeHtml(message)}</pre>` : `<div class="mp-note" style="margin-top:6px;">发给客户的话术在主管批准后，到左侧报价单列表点「复制话术」。</div>`}
    </div>`;
}

/** 报价单行上的操作：待审批→批准/退回（主管），草稿/被退回→提交审批，已批准→复制话术 */
function quoteActionHtml(q: QuoteRecord) {
  const id = escapeHtml(q.id);
  if (meta!.canReviewQuotes && q.status === "pending") {
    return `<button class="mp-btn small primary" type="button" data-mp-approve="${id}">批准</button> <button class="mp-btn small danger" type="button" data-mp-reject="${id}">退回</button>`;
  }
  if (q.status === "draft" || q.status === "rejected") return `<button class="mp-btn small" type="button" data-mp-submit="${id}">提交审批</button>`;
  if (q.status === "approved" && q.message) return `<button class="mp-btn small primary" type="button" data-mp-copy="${id}">复制话术</button>`;
  return "";
}

async function renderQuotes(root: HTMLElement, live: () => boolean = () => true) {
  const { quotes } = await api<{ quotes: QuoteRecord[] }>("/api/customer-pool/quotes");
  if (!live()) return;
  const rows = quotes.map((q) => {
    const [label, cls] = QUOTE_STATUS[q.status] || [q.status, ""];
    const review = quoteActionHtml(q);
    return `<tr><td>${escapeHtml(q.number)}<br><span class="mp-note">${escapeHtml(date(q.createdAt))}</span></td><td>${escapeHtml(q.customerName || "—")}</td>
      <td>${escapeHtml(String(q.input.product || ""))}</td><td class="num" title="${escapeHtml(q.result.summary)}">${fmt(q.result.totalSell)}/${escapeHtml(q.result.containerType)}</td><td class="num">${q.result.grossMarginPct}%</td>
      <td><span class="mp-tag ${cls}">${label}</span>${q.reviewNote ? `<br><span class="mp-note">${escapeHtml(q.reviewNote)}</span>` : ""}</td><td>${review}</td></tr>`;
  }).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>报价单 <em>${quotes.length}</em></h3>
      <p class="mp-note">报价由系统按「加价口径」套用；业务员提交后，主管批准才能发给客户。</p>
      ${quotes.length ? `<table class="mp-table"><thead><tr><th>编号</th><th>客户</th><th>品名</th><th>报价</th><th>毛利率</th><th>状态</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">还没有报价单</div>`}
      <div id="mpQuoteResult"></div>
    </section>
    <section class="mp-panel"><h3>DDP 报价</h3>
      <div class="mp-form">
        <div class="mp-field full"><label>客户</label><select id="mpQuoteCustomer"><option value="">（不选客户）</option>${customerOptions()}</select></div>
        <div class="mp-field full"><label>品名 <i>*</i></label><input id="mpQuoteProduct" type="text" placeholder="如：螺纹条"></div>
        <div class="mp-field"><label>HS 编码</label><input id="mpQuoteHs" type="text"></div>
        <div class="mp-field"><label>申报货值</label><input id="mpQuoteDeclared" type="number" min="0"></div>
        <div class="mp-field"><label>柜型 <i>*</i></label><select id="mpQuoteContainer">${options(meta!.containerTypes, "40HQ")}</select></div>
        <div class="mp-field"><label>船司</label><input id="mpQuoteCarrier" type="text"></div>
        <div class="mp-field"><label>港口</label><input id="mpQuotePort" type="text"></div>
        <div class="mp-field"><label>送仓地址</label><input id="mpQuoteAddress" type="text"></div>
        <div class="mp-field"><label>清关+关税全包 成本 <i>*</i></label><input id="mpQuoteClearance" type="number" min="0"></div>
        <div class="mp-field"><label>送仓 成本 <i>*</i></label><input id="mpQuoteDelivery" type="number" min="0"></div>
        <div class="mp-field"><label>海运费 成本 <i>*</i></label><input id="mpQuoteOcean" type="number" min="0"></div>
      </div>
      <div class="mp-actions">
        <button class="mp-btn" type="button" id="mpQuotePreview">试算</button>
        <button class="mp-btn" type="button" id="mpQuoteSave">存草稿</button>
        <button class="mp-btn primary" type="button" id="mpQuoteSubmit">提交审批</button>
      </div>
    </section></div>`;
  qs("#mpQuotePreview")?.addEventListener("click", async () => {
    try {
      const res = await post<{ result: QuoteResult; message: string }>("/api/customer-pool/quotes/preview", { input: quoteInput() });
      pending = res.result;
      qs("#mpQuoteResult")!.innerHTML = quoteResultHtml(res.result, res.message);
    } catch (error) {
      fail(error);
    }
  });
  const save = (submit: boolean) => async () => {
    try {
      const { quote } = await post<{ quote: QuoteRecord }>("/api/customer-pool/quotes", { input: quoteInput(), submit });
      toast(`${quote.number} ${submit ? "已提交审批" : "已存草稿"}`, "success");
      await showTab("quotes");
      qs("#mpQuoteResult")!.innerHTML = quoteResultHtml(quote.result, quote.message);
    } catch (error) {
      fail(error);
    }
  };
  qs("#mpQuoteSave")?.addEventListener("click", save(false));
  qs("#mpQuoteSubmit")?.addEventListener("click", save(true));
  const act = (attr: string, action: string, needNote: boolean) => qsa<HTMLButtonElement>(`[${attr}]`, root).forEach((b) => b.addEventListener("click", async () => {
    const note = needNote ? window.prompt("退回原因") : "";
    if (needNote && !note) return;
    try {
      await post(`/api/customer-pool/quotes/${encodeURIComponent(b.getAttribute(attr)!)}/${action}`, { note });
      toast("已处理", "success");
      await showTab("quotes");
    } catch (error) {
      fail(error);
    }
  }));
  act("data-mp-approve", "approve", false);
  act("data-mp-reject", "reject", true);
  act("data-mp-submit", "submit", false);
  // 只有已批准的报价单服务端才返回话术，复制按钮也只出现在已批准的行上
  qsa<HTMLButtonElement>("[data-mp-copy]", root).forEach((b) => b.addEventListener("click", async () => {
    const quote = quotes.find((item) => item.id === b.dataset.mpCopy);
    if (!quote?.message) return;
    try {
      await navigator.clipboard.writeText(quote.message);
      toast(`${quote.number} 的话术已复制`, "success");
    } catch {
      qs("#mpQuoteResult")!.innerHTML = quoteResultHtml(quote.result, quote.message);
      toast("浏览器不允许直接复制，话术已显示在下方，请手动复制", "warn");
    }
  }));
  void pending;
}

// ---------------------------------------------------------------- 话术模板
async function renderScripts(root: HTMLElement, live: () => boolean = () => true) {
  const { scripts } = await api<{ scripts: Script[] }>("/api/customer-pool/scripts");
  if (!live()) return;
  const items = scripts.map((s) => `<tr><td><b>${escapeHtml(s.title)}</b>${s.isDefaultQuoteTemplate ? ` <span class="mp-tag ok">报价默认</span>` : ""}</td><td>${escapeHtml(s.category)}</td><td><pre style="margin:0;white-space:pre-wrap;font-family:inherit;">${escapeHtml(s.content)}</pre></td>
      <td><button class="mp-btn small" type="button" data-mp-edit-script="${escapeHtml(s.id)}">编辑</button></td></tr>`).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>话术模板 <em>${scripts.length}</em></h3>
      <table class="mp-table"><thead><tr><th>标题</th><th>分类</th><th>内容</th><th></th></tr></thead><tbody>${items}</tbody></table>
    </section>
    <section class="mp-panel"><h3 id="mpScriptHead">新建话术</h3>
      <input type="hidden" id="mpScriptId">
      <div class="mp-form">
        <div class="mp-field"><label>标题 <i>*</i></label><input id="mpScriptTitle" type="text"></div>
        <div class="mp-field"><label>分类</label><select id="mpScriptCategory">${options(meta!.scriptCategories)}</select></div>
        <div class="mp-field full"><label>内容 <i>*</i></label><textarea id="mpScriptContent" style="min-height:160px;"></textarea></div>
        <div class="mp-note full">报价可用占位符：${meta!.quotePlaceholders.map((p) => `{{${escapeHtml(p)}}}`).join(" ")}</div>
        <label class="mp-check full"><input type="checkbox" id="mpScriptDefault"> 设为报价默认话术</label>
      </div>
      <div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveScript">保存</button></div>
    </section></div>`;
  qsa<HTMLButtonElement>("[data-mp-edit-script]", root).forEach((b) => b.addEventListener("click", () => {
    const s = scripts.find((x) => x.id === b.dataset.mpEditScript);
    if (!s) return;
    (qs<HTMLInputElement>("#mpScriptId")!).value = s.id;
    (qs<HTMLInputElement>("#mpScriptTitle")!).value = s.title;
    (qs<HTMLSelectElement>("#mpScriptCategory")!).value = s.category;
    (qs<HTMLTextAreaElement>("#mpScriptContent")!).value = s.content;
    (qs<HTMLInputElement>("#mpScriptDefault")!).checked = s.isDefaultQuoteTemplate;
    qs("#mpScriptHead")!.textContent = `编辑：${s.title}`;
  }));
  qs("#mpSaveScript")?.addEventListener("click", async () => {
    const id = field("mpScriptId");
    const payload = { title: field("mpScriptTitle"), category: field("mpScriptCategory"), content: field("mpScriptContent"), isDefaultQuoteTemplate: Boolean(qs<HTMLInputElement>("#mpScriptDefault")?.checked) };
    try {
      await post(id ? `/api/customer-pool/scripts/${encodeURIComponent(id)}` : "/api/customer-pool/scripts", payload, id ? "PATCH" : "POST");
      toast("话术已保存", "success");
      await showTab("scripts");
    } catch (error) {
      fail(error);
    }
  });
}

// ---------------------------------------------------------------- 加价口径
async function renderMarkup(root: HTMLElement, live: () => boolean = () => true) {
  const { rules } = await api<{ rules: MarkupRule[] }>("/api/customer-pool/markup-rules");
  if (!live()) return;
  const feeLabel = (k: string) => meta!.feeTypes.find((f) => f.key === k)?.label || k;
  const matchLabel = (k: string) => meta!.matchBy.find((m) => m.key === k)?.label || k;
  const edit = meta!.canEditMarkupRules;
  const rows = rules.map((r) => `<tr><td>${escapeHtml(feeLabel(r.feeType))}</td><td>${escapeHtml(matchLabel(r.matchBy))}</td>
      <td><b>${r.isDefault ? "默认（其余）" : escapeHtml(r.keyword)}</b></td><td class="num">+${fmt(r.amount)} ${escapeHtml(r.currency)}/柜</td><td>${escapeHtml(r.note || "")}</td>
      <td>${edit ? `<button class="mp-btn small" type="button" data-mp-edit-rule="${escapeHtml(r.id)}">改金额</button> <button class="mp-btn small danger" type="button" data-mp-del-rule="${escapeHtml(r.id)}">删除</button>` : ""}</td></tr>`).join("");
  const feeOpts = meta!.feeTypes.map((f) => `<option value="${f.key}" data-match="${f.defaultMatchBy}">${escapeHtml(f.label)}</option>`).join("");
  const matchOpts = meta!.matchBy.map((m) => `<option value="${m.key}">${escapeHtml(m.label)}</option>`).join("");
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>加价口径 <em>${rules.length}</em></h3>
      <p class="mp-note">报价时按 客户 &gt; 品名 &gt; 客户类型 &gt; 船司 的顺序找：先精确匹配，再包含匹配（多条取金额最高），都没有就用默认。每张报价都写明命中了哪条。</p>
      ${rules.length ? `<table class="mp-table"><thead><tr><th>费用</th><th>匹配</th><th>关键字</th><th>加价</th><th>备注</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="mp-empty">还没有口径</div>`}
      <h3>试算</h3>
      <div class="mp-actions"><input id="mpRuleTest" type="text" placeholder="输入品名，如：螺纹条" style="flex:1;border:1px solid var(--line);border-radius:8px;padding:7px 9px;"><button class="mp-btn" type="button" id="mpRuleTestBtn">看命中哪条</button></div>
      <div id="mpRuleTestOut"></div>
    </section>
    <section class="mp-panel"><h3>新建口径</h3>
      ${edit ? `<div class="mp-form">
        <div class="mp-field"><label>费用</label><select id="mpRuleFee">${feeOpts}</select></div>
        <div class="mp-field"><label>按什么匹配</label><select id="mpRuleMatch">${matchOpts}</select></div>
        <div class="mp-field"><label>关键字</label><input id="mpRuleKeyword" type="text" placeholder="如：气垫床"></div>
        <div class="mp-field"><label>加价（USD/柜） <i>*</i></label><input id="mpRuleAmount" type="number" min="0"></div>
        <label class="mp-check full"><input type="checkbox" id="mpRuleDefault"> 默认口径（没匹配上的都用它）</label>
        <div class="mp-field full"><label>备注</label><input id="mpRuleNote" type="text"></div>
      </div>
      <div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveRule">保存口径</button></div>
      <h3>导入 rules.json</h3>
      <p class="mp-note">粘贴报价助手的 rules.json（含 clearance_markup_by_product），同名覆盖金额，不删其它口径。</p>
      <div class="mp-field"><textarea id="mpRuleJson" placeholder='{"clearance_markup_by_product": {"螺纹条": 2000, "_default": 600}}'></textarea></div>
      <div class="mp-actions"><button class="mp-btn" type="button" id="mpImportRules">导入</button> <a class="mp-btn" href="/api/customer-pool/markup-rules/export" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;text-decoration:none;">导出</a></div>`
      : `<div class="mp-empty">只有主管 / 管理员可以改加价口径</div>`}
    </section></div>`;
  qs<HTMLSelectElement>("#mpRuleFee")?.addEventListener("change", (e) => {
    const sel = e.target as HTMLSelectElement;
    (qs<HTMLSelectElement>("#mpRuleMatch")!).value = sel.selectedOptions[0]?.dataset.match || "product";
  });
  qs("#mpRuleTestBtn")?.addEventListener("click", async () => {
    try {
      const { matches } = await post<{ matches: MarkupMatch[] }>("/api/customer-pool/markup-rules/preview", { product: field("mpRuleTest") });
      qs("#mpRuleTestOut")!.innerHTML = `<div class="mp-result">${matches.map((m) => `<div class="mp-rule-hit">${escapeHtml(feeLabel(m.feeType))}：<b>+${fmt(m.amount)}</b> — ${escapeHtml(m.reason)}</div>`).join("")}</div>`;
    } catch (error) {
      fail(error);
    }
  });
  qs("#mpSaveRule")?.addEventListener("click", async () => {
    try {
      await post("/api/customer-pool/markup-rules", {
        feeType: field("mpRuleFee"),
        matchBy: field("mpRuleMatch"),
        keyword: field("mpRuleKeyword"),
        isDefault: Boolean(qs<HTMLInputElement>("#mpRuleDefault")?.checked),
        amount: Number(field("mpRuleAmount")),
        note: field("mpRuleNote")
      });
      toast("口径已保存", "success");
      await showTab("markup");
    } catch (error) {
      fail(error);
    }
  });
  qs("#mpImportRules")?.addEventListener("click", async () => {
    try {
      const r = await post<{ created: number; updated: number; unchanged: number; skipped: string[] }>("/api/customer-pool/markup-rules/import-json", { json: field("mpRuleJson") });
      toast(`新增 ${r.created}，更新 ${r.updated}，未变 ${r.unchanged}${r.skipped.length ? `，跳过 ${r.skipped.length}` : ""}`, "success");
      await showTab("markup");
    } catch (error) {
      fail(error);
    }
  });
  qsa<HTMLButtonElement>("[data-mp-edit-rule]", root).forEach((b) => b.addEventListener("click", async () => {
    const rule = rules.find((r) => r.id === b.dataset.mpEditRule);
    const value = window.prompt(`「${rule?.isDefault ? "默认" : rule?.keyword}」新的加价金额（USD/柜）`, String(rule?.amount ?? ""));
    if (value === null) return;
    try {
      await post(`/api/customer-pool/markup-rules/${encodeURIComponent(b.dataset.mpEditRule!)}`, { amount: Number(value) }, "PATCH");
      await showTab("markup");
    } catch (error) {
      fail(error);
    }
  }));
  qsa<HTMLButtonElement>("[data-mp-del-rule]", root).forEach((b) => b.addEventListener("click", async () => {
    if (!window.confirm("删除这条口径？之后的报价不再套用它。")) return;
    try {
      await api(`/api/customer-pool/markup-rules/${encodeURIComponent(b.dataset.mpDelRule!)}`, { method: "DELETE" });
      await showTab("markup");
    } catch (error) {
      fail(error);
    }
  }));
}

// ---------------------------------------------------------------- EspoCRM 导入 + 回收规则
async function renderImport(root: HTMLElement, live: () => boolean = () => true) {
  const [status, recovery] = await Promise.all([
    api<{ configured: boolean; baseUrl: string; runs: Array<{ id: string; createdAt: string; report?: { totals?: Record<string, number> } }> }>("/api/customer-pool/espocrm/status"),
    api<{ settings: Record<string, number | boolean>; verdicts: Verdict[] }>("/api/customer-pool/recovery")
  ]);
  if (!live()) return;
  const s = recovery.settings;
  const edit = meta!.canEditMarkupRules;
  const verdictRows = recovery.verdicts.map((v) => `<tr><td>${escapeHtml(v.company)}</td><td>${escapeHtml(userName(v.ownerId))}</td><td>${escapeHtml(v.reason)}</td>
      <td>${v.due ? `<span class="mp-tag bad">已到期</span>` : `<span class="mp-tag warn">还剩 ${v.daysLeft} 天</span>`}</td>
      <td>${v.canExtend ? `<button class="mp-btn small" type="button" data-mp-extend="${escapeHtml(v.customerId)}">申请延期</button>` : ""}</td></tr>`).join("");
  const num = (id: string, label: string, value: unknown) => `<div class="mp-field"><label>${label}</label><input id="${id}" type="number" min="0" value="${escapeHtml(String(value ?? ""))}"${edit ? "" : " disabled"}></div>`;
  root.innerHTML = `<div class="mp-grid">
    <section class="mp-panel"><h3>公海回收规则</h3>
      <div class="mp-form">
        ${num("mpRecFirst", "新客户几天内没联系就回收", s.firstContactDays)}
        ${num("mpRecFollow", "几天没跟进就回收", s.followUpDays)}
        ${num("mpRecDeal", "认领后几天没成交就回收", s.noDealDays)}
        ${num("mpRecExtDays", "每次延期几天", s.extensionDays)}
        ${num("mpRecExtMax", "最多延期几次", s.maxExtensions)}
        <label class="mp-check"><input type="checkbox" id="mpRecAuto"${s.autoRun ? " checked" : ""}${edit ? "" : " disabled"}> 每小时自动回收</label>
      </div>
      ${edit ? `<div class="mp-actions"><button class="mp-btn primary" type="button" id="mpSaveRecovery">保存规则</button><button class="mp-btn" type="button" id="mpRunRecovery">立即回收到期客户</button></div>` : ""}
      <h3>即将回收 <em>${recovery.verdicts.length}</em></h3>
      ${recovery.verdicts.length ? `<table class="mp-table"><thead><tr><th>客户</th><th>跟进人</th><th>原因</th><th>状态</th><th></th></tr></thead><tbody>${verdictRows}</tbody></table>` : `<div class="mp-empty">没有快到期的客户</div>`}
    </section>
    <section class="mp-panel"><h3>从 EspoCRM 导入</h3>
      <p class="mp-note">导入客户、联系人、拜访记录、加价口径。重复导入不会重复建（按 EspoCRM 记录 id 去重）。地址和 API Key 只在服务端配置（ESPOCRM_BASE_URL / ESPOCRM_API_KEY）。</p>
      <div class="mp-side"><span>状态：<b>${status.configured ? `已配置 ${escapeHtml(status.baseUrl)}` : "未配置"}</b></span></div>
      ${edit && status.configured ? `<div class="mp-actions"><button class="mp-btn" type="button" data-mp-import="dry">先试导入（不写库）</button><button class="mp-btn primary" type="button" data-mp-import="run">正式导入</button></div>` : ""}
      <div id="mpImportOut"></div>
      ${status.runs.length ? `<h3>导入记录</h3><ul class="mp-note">${status.runs.map((r) => `<li>${escapeHtml(date(r.createdAt))}</li>`).join("")}</ul>` : ""}
    </section></div>`;
  qs("#mpSaveRecovery")?.addEventListener("click", async () => {
    try {
      await post("/api/customer-pool/recovery/settings", {
        firstContactDays: Number(field("mpRecFirst")), followUpDays: Number(field("mpRecFollow")), noDealDays: Number(field("mpRecDeal")),
        extensionDays: Number(field("mpRecExtDays")), maxExtensions: Number(field("mpRecExtMax")), autoRun: Boolean(qs<HTMLInputElement>("#mpRecAuto")?.checked)
      }, "PUT");
      toast("回收规则已保存", "success");
      await showTab("import");
    } catch (error) {
      fail(error);
    }
  });
  qs("#mpRunRecovery")?.addEventListener("click", async () => {
    try {
      const r = await post<{ recycled: unknown[] }>("/api/customer-pool/recovery/run", {});
      toast(`已回收 ${r.recycled.length} 个客户到公海`, "success");
      await showTab("import");
    } catch (error) {
      fail(error);
    }
  });
  qsa<HTMLButtonElement>("[data-mp-extend]", root).forEach((b) => b.addEventListener("click", async () => {
    try {
      await post(`/api/customer-pool/customers/${encodeURIComponent(b.dataset.mpExtend!)}/extend`, {});
      toast("已延期", "success");
      await showTab("import");
    } catch (error) {
      fail(error);
    }
  }));
  qsa<HTMLButtonElement>("[data-mp-import]", root).forEach((b) => b.addEventListener("click", async () => {
    try {
      const { report } = await post<{ report: unknown }>("/api/customer-pool/espocrm/import", { dryRun: b.dataset.mpImport === "dry" });
      qs("#mpImportOut")!.innerHTML = `<div class="mp-result"><pre>${escapeHtml(JSON.stringify(report, null, 2))}</pre></div>`;
    } catch (error) {
      fail(error);
    }
  }));
}
