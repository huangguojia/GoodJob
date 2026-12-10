/**
 * 邮件中心 · 写信抽屉
 *
 * 由 mail-center.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { closeModal, confirmAction, openModal, state } from "../../prototype-api";
import { escapeHtml, qs, qsa } from "../shared";
import { api, setButtonPending, toast } from "../ui";
import { type MailCenterAccount, type MailCenterCustomerItem, type MailCenterMessage, mailCenterState } from "../email-return-flow";
import { mcForwardQuoteHtml, mcReplyQuoteHtml, mcThreadSubject, renderMailCenterMessageDetail } from "./detail";
import { loadMailCenterFolders, loadMailCenterMessages, renderMailCenterPage, syncMailCenterColumnHeight } from "./page";
import { openMailCenterAccountModal } from "./accounts";

export type McComposeMode = "reply" | "replyAll" | "forward";

function mcComposePrefillForMessage(message: MailCenterMessage, mode: McComposeMode) {
  const ownAddresses = mailCenterState.accounts.map((item) => (item.email || "").trim().toLowerCase()).filter(Boolean);
  const isOwnAddress = (addr: string) => ownAddresses.includes(addr.trim().toLowerCase());
  const inbound = message.direction === "inbound";
  // 回自己发出的信 → 回到原收件人；回客户来信 → 回到发件人
  const primary = (inbound ? message.fromAddress : message.toAddresses[0] || message.fromAddress).trim();
  let cc = "";
  if (mode === "replyAll" && primary) {
    const pool = inbound
      ? [...message.toAddresses, ...message.ccAddresses]
      : [...message.toAddresses.slice(1), ...message.ccAddresses];
    cc = Array.from(new Set(pool.map((item) => item.trim()).filter((item) =>
      item && !isOwnAddress(item) && item.toLowerCase() !== primary.toLowerCase()))).join(", ");
  }
  return {
    // 转发不预填收件人（转发对象由用户自己挑）；回复/全部回复才回到 primary
    to: mode === "forward" ? "" : primary,
    cc,
    subject: mode === "forward" ? mcThreadSubject(message.subject, "Fwd") : mcThreadSubject(message.subject, "Re"),
    quoteHtml: mode === "forward" ? mcForwardQuoteHtml(message) : mcReplyQuoteHtml(message),
    // 线程链：references = 原信引用链 + 原信自身 Message-ID
    inReplyTo: (message.messageId || "").trim(),
    references: [message.inReplyTo || "", message.messageId || ""].map((item) => item.trim()).filter(Boolean).join(" "),
    mailboxId: message.mailboxId
  };
}

function mcComposeSignatureLines(account: MailCenterAccount | undefined) {
  const custom = (account?.signature || state.user?.emailSignature || "").trim();
  if (custom) return custom.split(/\r?\n/).slice(0, 20).filter((line) => line.trim());
  return [account?.fromName?.trim() || "", account?.email || ""].filter(Boolean);
}

function mcComposeSignatureHtml(account: MailCenterAccount | undefined) {
  const inner = mcSignatureInnerHtml(account);
  // 用 data-mc-signature 标记这一块：写信面板里「设置尾缀」可以直接替换它，
  // 不会误伤用户已经写好的正文或引用原文。
  return inner ? `<div class="mc-signature" data-mc-signature="1">${inner}</div>` : "";
}

function mcSignatureInnerHtml(account: MailCenterAccount | undefined) {
  const lines = mcComposeSignatureLines(account);
  return lines.length ? `<br><br>--<br>${lines.map(escapeHtml).join("<br>")}` : "";
}

function openComposeSignatureModal(account: MailCenterAccount | undefined) {
  if (!account) { toast("先选择发件邮箱", "error"); return; }
  const current = (account.signature || "").trim();
  const fallback = (state.user?.emailSignature || "").trim();
  openModal("设置署名尾缀", `
    <div class="form-grid">
      <div class="form-field full">
        <label>${escapeHtml(account.label || account.email)} 的署名尾缀</label>
        <textarea id="mcSignatureInput" rows="7" placeholder="Best regards,&#10;Kevin&#10;ZHUHAI LONGTEC CO.,LTD">${escapeHtml(current)}</textarea>
        <small>每行一段，会原样带在正文末尾（前面自动加 -- 分隔线）。留空 = 沿用账号级邮件签名${fallback ? `（当前：${escapeHtml(fallback.split("\n")[0] || "已设置")}）` : "（当前未设置）"}，切换发件邮箱时尾缀跟着换。</small>
      </div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="mcSignatureSaveButton">保存并更新正文</button>`, { closeOnBackdrop: false });
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  qs<HTMLButtonElement>("#mcSignatureSaveButton")?.addEventListener("click", (event) => void saveComposeSignature(event.currentTarget as HTMLButtonElement, account));
}

async function saveComposeSignature(button: HTMLButtonElement, account: MailCenterAccount) {
  const signature = qs<HTMLTextAreaElement>("#mcSignatureInput")?.value.trim() || "";
  setButtonPending(button, true, "保存并更新正文", "保存中…");
  try {
    await api(`/api/sender-mailboxes/${encodeURIComponent(account.id)}/signature`, {
      method: "PATCH",
      body: JSON.stringify({ signature })
    });
    account.signature = signature;
    account.fromName = account.fromName || "";
    // 正文里的尾缀块就地替换；老草稿没标记就只在末尾补一份（不动用户已写内容）
    const editor = qs<HTMLElement>("#mcComposeBody");
    const inner = mcSignatureInnerHtml(account);
    if (editor) {
      const block = editor.querySelector<HTMLElement>("[data-mc-signature]");
      if (block) {
        if (inner) block.innerHTML = inner;
        else block.remove();
      } else if (inner) {
        editor.insertAdjacentHTML("beforeend", `<div class="mc-signature" data-mc-signature="1">${inner}</div>`);
      }
      mcComposeDraftSaveSoon();
    }
    closeModal();
    toast(signature ? "尾缀已保存，正文已同步" : "已清空该邮箱尾缀，改用账号级签名", "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "尾缀保存失败", "error");
    setButtonPending(button, false, "保存并更新正文", "保存并更新正文");
  }
}

const mcChipsTokens = new WeakMap<HTMLElement, string[]>();

const MC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const MC_DRAFT_KEY = "gj_mc_compose_draft";

const MC_REPLY_DRAFT_PREFIX = "gj_mc_reply_draft:";

function mcComposeRoot(): HTMLElement | null {
  return document.getElementById("mcComposePane")
    || document.getElementById("mcComposeInline")
    || document.getElementById("mcComposeDrawer");
}

function mcComposeDraftKey() {
  // 回复已与写信共用 #mcComposePane，靠 data-mc-for-message 区分；旧的就地回复卡仍兼容
  const root = document.getElementById("mcComposePane") || document.getElementById("mcComposeInline");
  const forMessage = root?.dataset.mcForMessage || "";
  return forMessage ? MC_REPLY_DRAFT_PREFIX + forMessage : MC_DRAFT_KEY;
}

const MC_ATTACH_MAX_TOTAL = 12 * 1024 * 1024;

const MC_ATTACH_MAX_ONE = 8 * 1024 * 1024;

const MC_SEND_BODY_BUDGET = 18 * 1024 * 1024;

interface McComposeAttachment { filename: string; size: number; contentBase64: string; contentType: string }

let mcComposeAttachments: McComposeAttachment[] = [];

let mcComposeDraftTimer = 0;

function mcSplitEmailText(raw: string) {
  return raw.split(/[,;\s]+/).map((item) => item.trim()).filter(Boolean);
}

function mcChipsCommitValid(box: HTMLElement, raw: string) {
  const tokens = mcChipsTokens.get(box) || [];
  let remainder = "";
  for (const part of mcSplitEmailText(raw)) {
    if (MC_EMAIL_RE.test(part)) {
      if (!tokens.includes(part)) tokens.push(part);
    } else {
      remainder += (remainder ? ", " : "") + part;
    }
  }
  mcChipsTokens.set(box, tokens);
  mcChipsRender(box);
  return remainder;
}

function mcChipsRender(box: HTMLElement) {
  const input = box.querySelector<HTMLInputElement>("input");
  if (!input) return;
  box.querySelectorAll(".mc-chip").forEach((node) => node.remove());
  for (const token of mcChipsTokens.get(box) || []) {
    const chip = document.createElement("span");
    chip.className = "mc-chip";
    const text = document.createElement("span");
    text.className = "mc-chip-text";
    text.textContent = token;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "mc-chip-x";
    remove.title = "移除";
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      mcChipsTokens.set(box, (mcChipsTokens.get(box) || []).filter((item) => item !== token));
      mcChipsRender(box);
      mcComposeDraftSaveSoon();
    });
    chip.append(text, remove);
    box.insertBefore(chip, input);
  }
}

function mcChipsValue(box: HTMLElement) {
  const input = box.querySelector<HTMLInputElement>("input");
  const typed = input ? input.value.trim() : "";
  return [...(mcChipsTokens.get(box) || []), ...mcSplitEmailText(typed)].join(",");
}

function mcChipsSetValues(box: HTMLElement, values: string[]) {
  mcChipsTokens.set(box, values.map((item) => item.trim()).filter(Boolean));
  mcChipsRender(box);
}

let mcContactPool: Array<{ email: string; label: string }> | null = null;

async function mcEnsureContactPool() {
  if (mcContactPool) return;
  try {
    const result = await api<{ items: MailCenterCustomerItem[] }>("/api/mail-center/customers?withMail=1");
    const pool = new Map<string, string>();
    for (const item of result.items || []) {
      const key = (item.email || "").trim().toLowerCase();
      if (!key || pool.has(key)) continue;
      pool.set(key, [item.company, item.contact].filter(Boolean).join(" · "));
    }
    mcContactPool = Array.from(pool, ([email, label]) => ({ email, label }));
  } catch {
    mcContactPool = [];
  }
}

function mcContactSuggestions(query: string, exclude: string[]) {
  const q = query.trim().toLowerCase();
  if (!q || !mcContactPool) return [];
  const out: Array<{ email: string; label: string }> = [];
  for (const item of mcContactPool) {
    if (exclude.includes(item.email)) continue;
    if (item.email.includes(q) || item.label.toLowerCase().includes(q)) {
      out.push(item);
      if (out.length >= 6) break;
    }
  }
  return out;
}

let mcSuggestState: { box: HTMLElement; items: Array<{ email: string; label: string }>; active: number; el: HTMLElement } | null = null;

function mcSuggestClose() {
  if (mcSuggestState) { mcSuggestState.el.remove(); mcSuggestState = null; }
}

function mcSuggestShow(box: HTMLElement, input: HTMLInputElement) {
  mcSuggestClose();
  const typed = mcSplitEmailText(input.value);
  const items = mcContactSuggestions(typed[typed.length - 1] || "", [...(mcChipsTokens.get(box) || []), ...typed]);
  if (!items.length) return;
  const el = document.createElement("div");
  el.className = "mc-suggest";
  items.forEach((item, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "mc-suggest-item" + (index === 0 ? " is-active" : "");
    row.innerHTML = `<span class="mc-suggest-email"></span><small class="mc-suggest-label"></small>`;
    (row.querySelector(".mc-suggest-email") as HTMLElement).textContent = item.email;
    (row.querySelector(".mc-suggest-label") as HTMLElement).textContent = item.label;
    row.addEventListener("mousedown", (event) => event.preventDefault());
    row.addEventListener("click", () => {
      mcChipsTokens.set(box, [...(mcChipsTokens.get(box) || []), item.email]);
      input.value = "";
      mcChipsRender(box);
      mcSuggestClose();
      input.focus();
      mcComposeDraftSaveSoon();
    });
    el.appendChild(row);
  });
  document.body.appendChild(el);
  const rect = input.getBoundingClientRect();
  el.style.left = `${Math.round(rect.left)}px`;
  el.style.top = `${Math.round(rect.bottom + 4)}px`;
  el.style.minWidth = `${Math.max(260, Math.round(rect.width))}px`;
  mcSuggestState = { box, items, active: 0, el };
}

function mcSuggestMove(delta: number) {
  if (!mcSuggestState) return;
  mcSuggestState.active = (mcSuggestState.active + delta + mcSuggestState.items.length) % mcSuggestState.items.length;
  mcSuggestState.el.querySelectorAll(".mc-suggest-item").forEach((node, index) => {
    node.classList.toggle("is-active", index === mcSuggestState!.active);
  });
}

function mcSuggestPick() {
  if (!mcSuggestState) return false;
  const item = mcSuggestState.items[mcSuggestState.active];
  const box = mcSuggestState.box;
  const input = box.querySelector<HTMLInputElement>("input");
  if (item && input) {
    mcChipsTokens.set(box, [...(mcChipsTokens.get(box) || []), item.email]);
    input.value = "";
    mcChipsRender(box);
  }
  mcSuggestClose();
  input?.focus();
  mcComposeDraftSaveSoon();
  return true;
}

function mcChipsInit(box: HTMLElement) {
  const input = box.querySelector<HTMLInputElement>("input");
  if (!input) return;
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!mcSuggestState || mcSuggestState.box !== box) {
        void mcEnsureContactPool().then(() => mcSuggestShow(box, input));
      } else mcSuggestMove(1);
      return;
    }
    if (event.key === "ArrowUp") { event.preventDefault(); mcSuggestMove(-1); return; }
    if (event.key === "Escape") { mcSuggestClose(); return; }
    if (event.key === "Enter") {
      event.preventDefault();
      if (mcSuggestState && mcSuggestState.box === box && mcSuggestState.items.length) { mcSuggestPick(); return; }
      input.value = mcChipsCommitValid(box, input.value);
      mcComposeDraftSaveSoon();
      return;
    }
    if (event.key === "," || event.key === ";") {
      event.preventDefault();
      input.value = mcChipsCommitValid(box, input.value);
      mcSuggestClose();
      mcComposeDraftSaveSoon();
      return;
    }
    if (event.key === "Backspace" && !input.value) {
      const tokens = mcChipsTokens.get(box) || [];
      if (tokens.length) {
        mcChipsTokens.set(box, tokens.slice(0, -1));
        mcChipsRender(box);
        mcComposeDraftSaveSoon();
      }
    }
  });
  input.addEventListener("input", () => {
    if (/[,;\s]/.test(input.value)) input.value = mcChipsCommitValid(box, input.value);
    void mcEnsureContactPool().then(() => mcSuggestShow(box, input));
  });
  input.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") || "";
    if (!text) return;
    event.preventDefault();
    input.value = mcChipsCommitValid(box, text);
  });
  input.addEventListener("blur", () => {
    input.value = mcChipsCommitValid(box, input.value);
    window.setTimeout(() => { if (mcSuggestState && mcSuggestState.box === box) mcSuggestClose(); }, 120);
    mcComposeDraftSaveSoon();
  });
}

function mcComposeCollectDraft() {
  const toBox = qs<HTMLElement>("#mcComposeToBox");
  const ccBox = qs<HTMLElement>("#mcComposeCcBox");
  const bccBox = qs<HTMLElement>("#mcComposeBccBox");
  const editor = qs<HTMLElement>("#mcComposeBody");
  const root = mcComposeRoot();
  return {
    mailboxId: qs<HTMLSelectElement>("#mcComposeMailbox")?.value || "",
    to: toBox ? mcChipsValue(toBox) : "",
    cc: ccBox ? mcChipsValue(ccBox) : "",
    bcc: bccBox ? mcChipsValue(bccBox) : "",
    subject: qs<HTMLInputElement>("#mcComposeSubject")?.value.trim() || "",
    html: editor ? editor.innerHTML : "",
    // 会话线程头（回复/转发时随草稿保存，恢复后发送仍能归进原会话）
    inReplyTo: root?.dataset.mcInReplyTo || "",
    references: root?.dataset.mcReferences || "",
    ts: new Date().toISOString()
  };
}

function mcComposeDraftSaveSoon() {
  window.clearTimeout(mcComposeDraftTimer);
  mcComposeDraftTimer = window.setTimeout(mcComposeDraftSaveNow, 700);
}

export function mcComposeDraftSaveNow() {
  if (!qs("#mcComposeBody")) return;
  const draftKey = mcComposeDraftKey();
  const draft = mcComposeCollectDraft();
  const bodyText = (editorTextOf(draft.html) || "").replace(/\s|--/g, "").trim();
  if (!draft.to && !draft.cc && !draft.bcc && !draft.subject && !bodyText) {
    localStorage.removeItem(draftKey);
    return;
  }
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    // 正文里塞了大图（dataURL）可能超 localStorage 配额：去掉内嵌图再存一版
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...draft, html: draft.html.replace(/<img[^>]*>/g, "") }));
    } catch { /* 实在存不下就放弃，不影响编辑 */ }
  }
  const state = qs<HTMLElement>("#mcComposeDraftState");
  if (state) {
    state.textContent = `草稿已保存 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    state.classList.add("is-visible");
    window.setTimeout(() => state.classList.remove("is-visible"), 2200);
  }
}

function editorTextOf(html: string) {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div.textContent || "";
}

function mcFormatSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

function mcReadFileAsDataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取失败"));
    reader.readAsDataURL(file);
  });
}

function mcDecodeImage(dataUrl: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("解码失败"));
    img.src = dataUrl;
  });
}

function mcImageFilename(name: string, ext: string) {
  const base = name.replace(/\.[^.]+$/, "") || "image";
  return `${base}.${ext}`;
}

async function mcShrinkImage(file: File, maxSide: number, options?: { keepPng?: boolean }) {
  const dataUrl = await mcReadFileAsDataUrl(file);
  const img = await mcDecodeImage(dataUrl);
  const longSide = Math.max(img.naturalWidth, img.naturalHeight);
  // 不小也不超预算：原图直传，不为压缩而压缩
  if (longSide <= maxSide && file.size <= 600 * 1024) return null;
  const scale = Math.min(1, maxSide / longSide);
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const encode = (type: string, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  // 透明图转 JPEG 会变黑底，先铺白
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const jpeg = await encode("image/jpeg", 0.82);
  let picked: { blob: Blob; ext: string } | null = jpeg ? { blob: jpeg, ext: "jpg" } : null;
  if (options?.keepPng) {
    const png = await encode("image/png");
    if (png && png.size <= (jpeg?.size ?? Number.POSITIVE_INFINITY) * 1.5) picked = { blob: png, ext: "png" };
  }
  if (!picked || picked.blob.size >= file.size) return null;
  return new File([picked.blob], mcImageFilename(file.name, picked.ext), { type: picked.blob.type });
}

async function mcPrepareAttachment(file: File) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") return file;
  try {
    return (await mcShrinkImage(file, 1600, { keepPng: file.type === "image/png" })) || file;
  } catch {
    return file;
  }
}

function mcRenderAttachList() {
  const list = qs<HTMLElement>("#mcAttachList");
  if (!list) return;
  list.innerHTML = mcComposeAttachments.map((item, index) => `
    <span class="mc-attach-chip" title="${escapeHtml(item.filename)}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
      <span class="mc-attach-name">${escapeHtml(item.filename)}</span>
      <small>${mcFormatSize(item.size)}</small>
      <button type="button" class="mc-attach-x" data-mc-attach-remove="${index}" title="移除附件">×</button>
    </span>`).join("");
  qsa<HTMLElement>("[data-mc-attach-remove]", list).forEach((node) => {
    node.addEventListener("click", () => {
      mcComposeAttachments.splice(Number(node.dataset.mcAttachRemove), 1);
      mcRenderAttachList();
    });
  });
}

async function mcAddComposeFiles(files: File[]) {
  for (const raw of files) {
    // 先压再算体积：限额和实际上传的都是压缩后的这一份
    const file = await mcPrepareAttachment(raw);
    if (file.size > MC_ATTACH_MAX_ONE) { toast(`「${raw.name}」超过单文件 8MB 上限`, "error"); continue; }
    if (mcComposeAttachments.reduce((sum, item) => sum + item.size, 0) + file.size > MC_ATTACH_MAX_TOTAL) {
      toast("附件总大小超过 12MB 上限", "error");
      break;
    }
    const compressed = file !== raw;
    const item: McComposeAttachment = {
      filename: file.name,
      size: file.size,
      contentBase64: "",
      contentType: file.type || "application/octet-stream"
    };
    mcComposeAttachments.push(item);
    mcRenderAttachList();
    if (compressed) toast(`「${raw.name}」已压到 ${mcFormatSize(file.size)}（原 ${mcFormatSize(raw.size)}）`, "info");
    try {
      const dataUrl = await mcReadFileAsDataUrl(file);
      item.contentBase64 = dataUrl.includes(",") ? dataUrl.slice(dataUrl.indexOf(",") + 1) : dataUrl;
    } catch {
      toast(`「${file.name}」读取失败`, "error");
      mcComposeAttachments = mcComposeAttachments.filter((entry) => entry !== item);
    }
    mcRenderAttachList();
  }
}

function openMailCenterContactPicker() {
  const toBox = qs<HTMLElement>("#mcComposeToBox");
  const ccBox = qs<HTMLElement>("#mcComposeCcBox");
  const bccBox = qs<HTMLElement>("#mcComposeBccBox");
  if (!toBox || !ccBox || !bccBox) { toast("写信界面已关闭", "warn"); return; }
  openModal("从通讯录添加联系人", `
    <div class="mc-picker">
      <div class="mc-picker-bar">
        <input id="mcPickerSearch" type="text" placeholder="搜公司、联系人或邮箱">
        <select id="mcPickerTarget" title="选中的地址加到哪一行">
          <option value="to">加入收件人</option>
          <option value="cc">加入抄送</option>
          <option value="bcc">加入密送</option>
        </select>
      </div>
      <div class="mc-picker-list" id="mcPickerList"><div class="mc-picker-loading">正在读取通讯录…</div></div>
      <div class="mc-picker-count" id="mcPickerCount"></div>
    </div>`,
    `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="mcPickerAdd">添加所选</button>`);
  // 弹窗挂在 #appModal，不在 #mail-center 子树里，--mc-* 令牌必须自带
  qs("#appModal .modal")?.classList.add("mail-center-compose-modal");
  qsa<HTMLElement>("[data-modal-close]", qs("#appModal") || document).forEach((node) => {
    node.addEventListener("click", closeModal);
  });
  const listEl = qs<HTMLElement>("#mcPickerList");
  const searchInput = qs<HTMLInputElement>("#mcPickerSearch");
  const countEl = qs<HTMLElement>("#mcPickerCount");
  // 勾选用 Set 记录（按邮箱）：搜索过滤会重渲染列表，勾选状态不能被吃掉
  const picked = new Set<string>();
  const updateCount = () => {
    if (countEl) {
      const pool = mcContactPool || [];
      countEl.textContent = pool.length ? `共 ${pool.length} 位联系人 · 已选 ${picked.size}` : "";
    }
  };
  const renderList = () => {
    if (!listEl) return;
    const keyword = (searchInput?.value || "").trim().toLowerCase();
    const pool = mcContactPool || [];
    const rows = pool
      .filter((item) => !keyword || item.email.toLowerCase().includes(keyword) || item.label.toLowerCase().includes(keyword))
      .map((item) => `
        <label class="mc-picker-row">
          <input type="checkbox" value="${escapeHtml(item.email)}" ${picked.has(item.email) ? "checked" : ""}>
          <span class="mc-picker-row-text"><b>${escapeHtml(item.label || "（未命名）")}</b><small>${escapeHtml(item.email)}</small></span>
        </label>`).join("");
    listEl.innerHTML = rows || `<div class="mc-picker-loading">${keyword ? "没有匹配的联系人" : "通讯录是空的：先把客户/线索登记上邮箱"}</div>`;
    updateCount();
  };
  listEl?.addEventListener("change", (event) => {
    const input = event.target as HTMLInputElement;
    if (input.type !== "checkbox") return;
    if (input.checked) picked.add(input.value);
    else picked.delete(input.value);
    updateCount();
  });
  searchInput?.addEventListener("input", renderList);
  void mcEnsureContactPool().then(renderList);
  qs("#mcPickerAdd")?.addEventListener("click", () => {
    const pickedEmails = Array.from(picked);
    if (!pickedEmails.length) { toast("先勾选要添加的联系人", "warn"); return; }
    const target = qs<HTMLSelectElement>("#mcPickerTarget")?.value || "to";
    const box = target === "cc" ? ccBox : target === "bcc" ? bccBox : toBox;
    const merged = Array.from(new Set([...(mcChipsTokens.get(box) || []), ...pickedEmails]));
    mcChipsSetValues(box, merged);
    if (target !== "to") {
      const row = qs<HTMLElement>(target === "cc" ? "#mcComposeCcRow" : "#mcComposeBccRow");
      const toggle = qs<HTMLElement>(target === "cc" ? "#mcComposeCcToggle" : "#mcComposeBccToggle");
      if (row) row.hidden = false;
      if (toggle) toggle.remove();
    }
    mcComposeDraftSaveSoon();
    closeModal();
    toast(`已添加 ${pickedEmails.length} 个地址到${target === "to" ? "收件人" : target === "cc" ? "抄送" : "密送"}`, "success");
  });
}

export function mcFocusWriting(on: boolean) {
  document.getElementById("mail-center")?.classList.toggle("is-writing", on);
  // 账号条 display 一变，这一行的顶部位置就变了，必须重量一次（否则高度差 130px）
  if (qs<HTMLElement>(".mc-inbox")) syncMailCenterColumnHeight();
}

function mcComposeTeardownAll() {
  document.getElementById("mcComposeDrawer")?.remove();
  document.getElementById("mcComposeInline")?.remove();
  document.getElementById("mcMessageDetail")?.classList.remove("is-replying");
  const pane = document.getElementById("mcComposePane");
  if (pane) {
    pane.closest("#mcMessageDetail")?.classList.remove("is-composing");
    pane.remove();
  }
  mcFocusWriting(false);
}

export function closeComposeDrawer(skipSave = false) {
  if (!skipSave) mcComposeDraftSaveNow();
  const drawer = document.getElementById("mcComposeDrawer");
  if (drawer) {
    drawer.classList.remove("is-open");
    window.setTimeout(() => drawer.remove(), 280);
  }
  document.getElementById("mcComposeInline")?.remove();
  document.getElementById("mcMessageDetail")?.classList.remove("is-replying");
  // 阅读栏里的整块写信区：关掉后要把原来那封邮件（或空态）放回去
  const pane = document.getElementById("mcComposePane");
  if (pane) {
    pane.closest("#mcMessageDetail")?.classList.remove("is-composing");
    pane.remove();
    renderMailCenterMessageDetail();
  }
  mcFocusWriting(false);
}

type McComposePrefill = { to?: string; cc?: string; subject?: string; quoteHtml?: string; inReplyTo?: string; references?: string; mailboxId?: string };

type McComposeDraft = { mailboxId?: string; to?: string; cc?: string; bcc?: string; subject?: string; html?: string; inReplyTo?: string; references?: string };

function mcComposeToolbarHtml() {
  const align = (cmd: string, title: string, lines: string) =>
    `<button type="button" data-cmd="${cmd}" title="${title}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">${lines}</svg></button>`;
  return `<div class="mc-compose-tools" id="mcComposeTools">
          <button type="button" data-cmd="bold" title="加粗"><b>B</b></button>
          <button type="button" data-cmd="italic" title="斜体"><i>I</i></button>
          <button type="button" data-cmd="underline" title="下划线"><u>U</u></button>
          <button type="button" data-cmd="strikeThrough" title="删除线"><s>S</s></button>
          <span class="mc-tools-sep"></span>
          <label class="mc-tool-color" title="文字颜色"><input type="color" data-tool="foreColor" value="#16223b"><span class="mc-tool-color-a" style="color:#d94a6a">A</span></label>
          <label class="mc-tool-color" title="背景高亮"><input type="color" data-tool="hiliteColor" value="#ffe58f"><span class="mc-tool-color-a" style="background:#ffe58f;color:#8a6321">A</span></label>
          <select data-tool="fontSize" title="字号"><option value="">字号</option><option value="2">小</option><option value="3">标准</option><option value="4">中大</option><option value="5">大</option><option value="6">特大</option></select>
          <select data-tool="fontName" title="字体"><option value="">字体</option><option value="Arial">Arial</option><option value="Georgia">Georgia</option><option value="'Times New Roman',serif">Times</option><option value="SimSun,serif">宋体</option><option value="'Microsoft YaHei',sans-serif">微软雅黑</option><option value="'Courier New',monospace">等宽</option></select>
          <span class="mc-tools-sep"></span>
          <button type="button" data-cmd="brush" title="格式刷：把光标放进带格式的文字点一下，再选中目标文字点一下">格式刷</button>
          <button type="button" data-cmd="insertImage" title="插入图片：自动压缩并作为邮件内嵌图发出（对方邮箱可见）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>图片</button>
          <span class="mc-tools-sep"></span>
          ${align("justifyLeft", "左对齐", '<path d="M4 6h16M4 12h10M4 18h13"/>')}
          ${align("justifyCenter", "居中", '<path d="M4 6h16M7 12h10M6 18h12"/>')}
          ${align("justifyRight", "右对齐", '<path d="M4 6h16M10 12h10M7 18h13"/>')}
          <span class="mc-tools-sep"></span>
          <button type="button" data-cmd="insertUnorderedList" title="无序列表">•&nbsp;列表</button>
          <button type="button" data-cmd="insertOrderedList" title="有序列表">1.&nbsp;列表</button>
          <button type="button" data-cmd="createLink" title="插入链接"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>
          <button type="button" data-cmd="removeFormat" title="清除格式">清除</button>
          <span class="mc-compose-hint">支持 Ctrl+Enter 发送</span>
        </div>
        <input type="file" id="mcImageInput" accept="image/*" hidden>`;
}

function mcComposeStackHtml(account: MailCenterAccount, withNote = true) {
  return `<div class="mc-compose-stack">
      <div class="mc-compose-env">
        <div class="mc-compose-row">
          <span class="mc-compose-row-label">发件人</span>
          <div class="mc-compose-row-main">
            <select id="mcComposeMailbox">
              ${mailCenterState.accounts.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === account.id ? "selected" : ""}>${escapeHtml(item.label || item.email)} · ${escapeHtml(item.email)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="mc-compose-row">
          <span class="mc-compose-row-label">收件人</span>
          <div class="mc-compose-row-main">
            <div class="mc-chips" id="mcComposeToBox"><input type="text" placeholder="输入邮箱，回车成签；可从客户/线索中自动补全"></div>
          </div>
          <button type="button" class="mc-compose-link" id="mcComposeContactsBtn" title="从客户/线索通讯录里挑选收件人">通讯录</button>
          <button type="button" class="mc-compose-link" id="mcComposeCcToggle">抄送</button>
          <button type="button" class="mc-compose-link" id="mcComposeBccToggle">密送</button>
        </div>
        <div class="mc-compose-row" id="mcComposeCcRow" hidden>
          <span class="mc-compose-row-label">抄送</span>
          <div class="mc-compose-row-main">
            <div class="mc-chips" id="mcComposeCcBox"><input type="text" placeholder="抄送邮箱，回车成签"></div>
          </div>
        </div>
        <div class="mc-compose-row" id="mcComposeBccRow" hidden>
          <span class="mc-compose-row-label">密送</span>
          <div class="mc-compose-row-main">
            <div class="mc-chips" id="mcComposeBccBox"><input type="text" placeholder="密送邮箱，收件人不可见，回车成签"></div>
          </div>
        </div>
        <div class="mc-compose-row">
          <span class="mc-compose-row-label">主题</span>
          <div class="mc-compose-row-main">
            <input id="mcComposeSubject" type="text" maxlength="300" placeholder="邮件主题">
          </div>
        </div>
      </div>
      <div class="mc-compose-editor-wrap">
        ${mcComposeToolbarHtml()}
        <div id="mcComposeBody" class="mc-compose-editor" contenteditable="true" data-placeholder="写下这封邮件的内容…"></div>
      </div>
      <div class="mc-compose-bar">
        <button type="button" class="mc-compose-bar-btn" id="mcAttachBtn" title="添加附件">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>附件
        </button>
        <input type="file" id="mcAttachInput" multiple hidden>
        <span class="mc-compose-draft" id="mcComposeDraftState"></span>
      </div>
      <div class="mc-attach-list" id="mcAttachList"></div>
      ${withNote ? mcComposeNoteHtml() : ""}
    </div>`;
}

function mcComposeNoteHtml(extraClass = "") {
  return `<div class="mc-form-note ${extraClass}" title="发送使用所选账号的 SMTP 配置；署名尾缀按当前发件邮箱自动带在正文末尾，可就地修改，也可点「设置尾缀」改默认；副本自动归档「已发送」；也可把文件直接拖进正文。">发送使用所选账号的 SMTP 配置；<button type="button" class="mc-compose-link" data-mc-edit-signature>设置尾缀</button>按当前发件邮箱自动带在正文末尾、可就地修改；副本自动归档「已发送」。也可把文件直接拖进正文。</div>`;
}

function mcComposeFootHtml(cancelLabel = "存草稿并收起", footNote = "") {
  return `<div class="mc-compose-drawer-foot">
      ${footNote}
      <button class="btn" id="mcComposeCancel">${cancelLabel}</button>
      <button class="btn primary" id="mcComposeSend"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg><span class="mc-send-label">发送</span></button>
    </div>`;
}

function mcComposeHeadButtonsHtml(showMin = true, showClose = true) {
  return `<button type="button" class="mc-personalize-btn" id="mcPersonalizeBtn" title="结合客户背调，把邮件改写成千人千面版本">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M18.5 15l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z"/></svg>
        <span class="mc-personalize-label">千人千面</span>
      </button>
      ${showMin ? `<button type="button" class="mc-compose-head-btn" id="mcComposeMin" title="最小化（草稿自动保留）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg></button>` : ""}
      ${showClose ? `<button type="button" class="mc-compose-head-btn mc-compose-drawer-close" id="mcComposeClose" title="关闭（草稿自动保存）">×</button>` : ""}`;
}

type McComposePaneOptions = {
  /** 抬头文字：写邮件 / 回复 / 全部回复 / 转发 */
  title?: string;
  /** 抬头副文字 */
  sub?: string;
  /** 回复/转发时挂原信 id：草稿按原信分开存，不与新写信串档 */
  forMessageId?: string;
  /** 回复态才给「取消」，新写信用右上角 × */
  showCancel?: boolean;
};

function openMailCenterComposePane(
  host: HTMLElement,
  account: MailCenterAccount,
  prefill: McComposePrefill,
  draft: McComposeDraft | null,
  options: McComposePaneOptions = {}
) {
  const title = options.title || "写邮件";
  const sub = options.sub || "草稿自动保存 · Esc 关闭";
  const pane = document.createElement("div");
  pane.className = "mail-center-compose-modal mc-compose-pane";
  pane.id = "mcComposePane";
  if (options.forMessageId) pane.dataset.mcForMessage = options.forMessageId;
  pane.innerHTML = `
    <div class="mc-compose-pane-head">
      <h3>${escapeHtml(title)}</h3>
      <span class="mc-compose-inline-sub" title="${escapeHtml(sub)}">${escapeHtml(sub)}</span>
      ${mcComposeHeadButtonsHtml(false, !options.showCancel)}
      ${options.showCancel ? `<button type="button" class="mc-compose-head-text" data-mc-compose-cancel>取消</button>` : ""}
    </div>
    <div class="mc-compose-pane-body">${mcComposeStackHtml(account, false)}</div>
    ${mcComposeFootHtml("存草稿并关闭", mcComposeNoteHtml("mc-compose-foot-note"))}`;
  host.innerHTML = "";
  host.classList.add("is-composing");
  host.appendChild(pane);
  mcFocusWriting(true);
  // 阅读栏本来就不高：把「附件」从正文下面那条挪到页脚，正文能多一行（拖拽仍然可用）
  const attachBtn = pane.querySelector<HTMLElement>("#mcAttachBtn");
  if (attachBtn) pane.querySelector(".mc-compose-drawer-foot")?.prepend(attachBtn);
  mcComposeWire(pane, prefill, draft, account);
  host.scrollTop = 0;
}

export function openMailCenterCompose(prefill: McComposePrefill = {}) {
  const accounts = mailCenterState.accounts;
  if (!accounts.length) {
    toast("还没有绑定邮箱，先绑定一个发件账号", "warn");
    openMailCenterAccountModal();
    return;
  }
  const activeId = mailCenterState.activeAccountId || accounts[0].id;
  let account = accounts.find((item) => item.id === activeId) || accounts[0];
  if (prefill.mailboxId && accounts.some((item) => item.id === prefill.mailboxId)) {
    // 回复/转发：默认用原邮件的收发邮箱，保持会话在同一账号下
    account = accounts.find((item) => item.id === prefill.mailboxId) || account;
  }
  mcComposeAttachments = [];
  mcContactPool = null; // 每次打开重取一次联系人池，保证新建的测试档案能被补全到
  void mcEnsureContactPool();
  // 草稿恢复：没有显式预填（收件人/引用块）时，取上次未发送的草稿
  let draft: McComposeDraft | null = null;
  if (!prefill.to && !prefill.quoteHtml) {
    try {
      const raw = localStorage.getItem(MC_DRAFT_KEY);
      if (raw) draft = JSON.parse(raw);
    } catch { draft = null; }
  }
  if (!prefill.mailboxId && draft?.mailboxId && accounts.some((item) => item.id === draft!.mailboxId)) {
    account = accounts.find((item) => item.id === draft!.mailboxId) || account;
  }
  mcComposeTeardownAll();
  // 不在收件箱页签（客户速查 / 旅程 / 自动发信…）时压根没有阅读栏：先切回收件箱，
  // 让写信永远长在右边那一整块里，而不是另开一个小窗。
  if (mailCenterState.tab !== "inbox") {
    mailCenterState.tab = "inbox";
    // 从速查/旅程跳过来写信：落到收件箱，别停在「已发送」（写信跟文件夹无关，但列表要看得懂）
    mailCenterState.folder = "inbox";
    mailCenterState.activeMessageId = "";
    mailCenterState.activeMessage = null;
    renderMailCenterPage();
    void loadMailCenterMessages({ silent: true });
  }
  const host = document.getElementById("mcMessageDetail");
  if (host) {
    openMailCenterComposePane(host, account, prefill, draft);
    return;
  }
  // 极端兜底：阅读栏没渲染出来（正常不会走到），才退回右下角浮窗
  const drawer = document.createElement("div");
  drawer.className = "mail-center-compose-modal mc-compose-drawer";
  drawer.id = "mcComposeDrawer";
  drawer.innerHTML = `
    <div class="mc-compose-drawer-head">
      <h3>写邮件</h3>
      <span class="mc-compose-drawer-sub">草稿自动保存 · Esc 关闭 · 可最小化</span>
      ${mcComposeHeadButtonsHtml()}
    </div>
    <div class="mc-compose-drawer-body">${mcComposeStackHtml(account)}</div>
    ${mcComposeFootHtml()}`;
  document.body.appendChild(drawer);
  requestAnimationFrame(() => drawer.classList.add("is-open"));
  mcComposeWire(drawer, prefill, draft, account);
}

export function openMailCenterInlineCompose(message: MailCenterMessage, mode: McComposeMode) {
  const accounts = mailCenterState.accounts;
  if (!accounts.length) {
    toast("还没有绑定邮箱，先绑定一个发件账号", "warn");
    openMailCenterAccountModal();
    return;
  }
  const prefill = mcComposePrefillForMessage(message, mode);
  const account = accounts.find((item) => item.id === prefill.mailboxId)
    || accounts.find((item) => item.id === (mailCenterState.activeAccountId || "")) || accounts[0];
  // 这封信如果有写到一半的回复草稿，原样恢复（收件人/正文/引用都回来）
  let saved: McComposeDraft | null = null;
  try {
    const raw = localStorage.getItem(MC_REPLY_DRAFT_PREFIX + message.id);
    if (raw) saved = JSON.parse(raw);
  } catch { saved = null; }
  mcComposeAttachments = [];
  mcContactPool = null;
  void mcEnsureContactPool();
  mcComposeTeardownAll();
  const detail = qs<HTMLElement>("#mcMessageDetail");
  if (!detail) { openMailCenterCompose(prefill); return; } // 阅读栏不在了就退回浮窗
  const actionText = mode === "reply" ? "回复" : mode === "replyAll" ? "全部回复" : "转发";
  openMailCenterComposePane(detail, account, prefill, saved, {
    title: actionText,
    sub: `用 ${account.email} 发 · 引用原文已附在正文末尾`,
    forMessageId: message.id,
    showCancel: true
  });
}

function mcQuoteBlockHtml(quoteHtml: string) {
  const plain = editorTextOf(quoteHtml) || "";
  const collapsed = plain.length > 400 || quoteHtml.length > 2000;
  return `<div class="mc-quote-block${collapsed ? " is-collapsed" : ""}" contenteditable="false">`
    + `<button type="button" class="mc-quote-toggle">${collapsed ? "显示引用的原文" : "隐藏引用的原文"}</button>`
    + `<div class="mc-quote-content">${quoteHtml}</div></div>`;
}

let mcSavedToolRange: Range | null = null;

let mcFormatBrush: { bold: boolean; italic: boolean; underline: boolean; color: string; bg: string; size: string } | null = null;

function mcCaptureEditorRange(editor: HTMLElement | null): Range | null {
  const sel = window.getSelection();
  if (editor && sel && sel.rangeCount && editor.contains(sel.anchorNode)) return sel.getRangeAt(0).cloneRange();
  return null;
}

function mcRestoreEditorRange(editor: HTMLElement | null) {
  editor?.focus();
  if (mcSavedToolRange) {
    try {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(mcSavedToolRange);
    } catch { /* 选区已失效就忽略 */ }
  }
}

function mcCaptureBrushFormat() {
  const sel = window.getSelection();
  const anchor = sel && sel.rangeCount ? sel.anchorNode : null;
  const node = anchor ? (anchor.nodeType === 3 ? anchor.parentElement : (anchor as HTMLElement)) : null;
  if (!node) return null;
  const s = window.getComputedStyle(node);
  const px = parseFloat(s.fontSize);
  return {
    bold: Number(s.fontWeight) >= 600,
    italic: s.fontStyle === "italic",
    underline: s.textDecorationLine.includes("underline"),
    color: s.color,
    bg: s.backgroundColor,
    size: px >= 20 ? "6" : px >= 16.5 ? "5" : px <= 11.5 ? "2" : px <= 13.5 ? "3" : "4"
  };
}

function mcApplyBrush() {
  const b = mcFormatBrush;
  if (!b) return;
  document.execCommand("styleWithCSS", false, "true");
  document.execCommand("removeFormat");
  if (b.bold) document.execCommand("bold");
  if (b.italic) document.execCommand("italic");
  if (b.underline) document.execCommand("underline");
  document.execCommand("foreColor", false, b.color);
  if (b.bg && b.bg !== "rgba(0, 0, 0, 0)" && b.bg !== "transparent") document.execCommand("hiliteColor", false, b.bg);
  document.execCommand("fontSize", false, b.size);
}

async function mcInsertInlineImage(file: File) {
  const editor = qs<HTMLElement>("#mcComposeBody");
  if (!editor || !file.type.startsWith("image/")) { toast("只能插入图片文件", "error"); return; }
  try {
    const dataUrl = await mcReadFileAsDataUrl(file);
    const img = await mcDecodeImage(dataUrl);
    let out = dataUrl;
    const longSide = Math.max(img.naturalWidth, img.naturalHeight);
    if (longSide > 800 || dataUrl.length > 400_000) {
      const scale = Math.min(1, 800 / longSide);
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
      const jpeg = canvas.toDataURL("image/jpeg", 0.82);
      // PNG 优先（保留透明通道与截图里的细字）；照片类重编码成 PNG 反而更大，
      // 只要 JPEG 明显更小就换过去——这一步才是体积真正降下来的地方。
      let candidate = file.type === "image/png" ? canvas.toDataURL("image/png") : jpeg;
      if (jpeg.length < candidate.length * 0.9) candidate = jpeg;
      // 压完比原图还大就保留原图，别为了「压过」把图变肥
      if (candidate.length < dataUrl.length) out = candidate;
    }
    if (out.length > 2_400_000) {
      toast("这张图太大，压完还有 1.8MB，建议先用附件发送", "error");
      return;
    }
    mcRestoreEditorRange(editor);
    document.execCommand("insertImage", false, out);
    mcComposeDraftSaveSoon();
    toast("图片已插入正文，发送时自动转为邮件内嵌图", "success");
  } catch (error) {
    toast(error instanceof Error ? `图片插入失败：${error.message}` : "图片插入失败", "error");
  }
}

function mcComposeWire(root: HTMLElement, prefill: McComposePrefill, draft: McComposeDraft | null, account: MailCenterAccount) {
  // 会话线程头挂根节点 dataset：发送与草稿保存都从这里取
  root.dataset.mcInReplyTo = prefill.inReplyTo || draft?.inReplyTo || "";
  root.dataset.mcReferences = prefill.references || draft?.references || "";
  root.querySelector("#mcComposeClose")?.addEventListener("click", () => closeComposeDrawer());
  root.querySelector("#mcComposeCancel")?.addEventListener("click", () => closeComposeDrawer());
  // 就地回复抬头的「取消」（不用 id：页脚的存草稿按钮已经占了 #mcComposeCancel）
  root.querySelectorAll("[data-mc-compose-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => closeComposeDrawer());
  });
  // 最小化成标题条（Gmail 式）：点「─」收起，点标题条展开
  root.querySelector("#mcComposeMin")?.addEventListener("click", () => {
    root.classList.add("is-min");
    const title = root.querySelector(".mc-compose-drawer-head h3, .mc-compose-inline-head h3");
    if (title) title.setAttribute("title", "点击展开");
  });
  root.querySelector(".mc-compose-drawer-head, .mc-compose-inline-head")?.addEventListener("click", (event) => {
    if (root.classList.contains("is-min") && !(event.target as HTMLElement).closest("button")) {
      root.classList.remove("is-min");
    }
  });
  root.addEventListener("keydown", (event: Event) => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === "Escape") { event.preventDefault(); closeComposeDrawer(); return; }
    if ((keyEvent.ctrlKey || keyEvent.metaKey) && keyEvent.key === "Enter") {
      event.preventDefault();
      void sendMailCenterCompose();
    }
  });
  const toBox = qs<HTMLElement>("#mcComposeToBox");
  const ccBox = qs<HTMLElement>("#mcComposeCcBox");
  const bccBox = qs<HTMLElement>("#mcComposeBccBox");
  if (toBox) mcChipsInit(toBox);
  if (ccBox) mcChipsInit(ccBox);
  if (bccBox) mcChipsInit(bccBox);
  const editor = qs<HTMLElement>("#mcComposeBody");
  if (editor) {
    if (draft?.html) {
      // 有已保存的草稿：整份恢复（就地回复按原信恢复，含引用块与已写内容）
      editor.innerHTML = draft.html;
    } else if (prefill.quoteHtml) {
      // 回复/转发：光标放最上面先写内容，签名与引用块留在下方；引用包一层便于千人千面改写后原样保留
      editor.innerHTML = `${mcComposeSignatureHtml(account)}${mcQuoteBlockHtml(prefill.quoteHtml)}`;
      try {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(true);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      } catch { /* 个别环境拿不到 selection，不影响编辑 */ }
    } else {
      editor.innerHTML = mcComposeSignatureHtml(account);
    }
    editor.addEventListener("input", () => mcComposeDraftSaveSoon());
    editor.addEventListener("dragover", (event) => { event.preventDefault(); editor.classList.add("is-dragover"); });
    editor.addEventListener("dragleave", () => editor.classList.remove("is-dragover"));
    editor.addEventListener("drop", (event) => {
      event.preventDefault();
      editor.classList.remove("is-dragover");
      const files = Array.from(event.dataTransfer?.files || []);
      if (files.length) void mcAddComposeFiles(files);
    });
    // 截图/复制的图片直接 Ctrl+V 进正文（内嵌图，发送时转附件）
    editor.addEventListener("paste", (event: ClipboardEvent) => {
      const items = Array.from(event.clipboardData?.items || []);
      const imgItem = items.find((item) => item.type.startsWith("image/"));
      if (!imgItem) return;
      const file = imgItem.getAsFile();
      if (!file) return;
      event.preventDefault();
      void mcInsertInlineImage(file);
    });
    // 引用块折叠/展开（块本身不可编辑，点击标题条切换）
    editor.addEventListener("click", (event) => {
      const toggle = (event.target as HTMLElement).closest(".mc-quote-toggle");
      const block = toggle?.closest(".mc-quote-block");
      if (!toggle || !block) return;
      block.classList.toggle("is-collapsed");
      toggle.textContent = block.classList.contains("is-collapsed") ? "显示引用的原文" : "隐藏引用的原文";
    });
  }
  // 格式工具栏：mousedown 阻断是为了不丢编辑区选区；颜色选择器要真正点击，只存选区不拦默认
  const captureRange = () => { mcSavedToolRange = mcCaptureEditorRange(editor); };
  const restoreRange = () => mcRestoreEditorRange(editor);
  const tools = qs("#mcComposeTools");
  tools?.addEventListener("mousedown", (event) => {
    captureRange();
    if (!(event.target as HTMLElement).closest('input[type="color"]')) event.preventDefault();
  });
  // 颜色/字号/字体：input/change 触发，作用在保存的选区上
  tools?.addEventListener("input", (event) => {
    const input = event.target as HTMLInputElement;
    const tool = input.dataset?.tool || "";
    if (tool === "foreColor" || tool === "hiliteColor") {
      restoreRange();
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand(tool, false, input.value);
      mcComposeDraftSaveSoon();
    }
  });
  tools?.addEventListener("change", (event) => {
    const select = event.target as HTMLSelectElement;
    const tool = select.dataset?.tool || "";
    if (!select.value) return;
    if (tool === "fontSize") {
      restoreRange();
      document.execCommand("fontSize", false, select.value);
      select.value = "";
      mcComposeDraftSaveSoon();
    }
    if (tool === "fontName") {
      restoreRange();
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand("fontName", false, select.value);
      select.value = "";
      mcComposeDraftSaveSoon();
    }
  });
  tools?.addEventListener("click", (event) => {
    const btn = (event.target as HTMLElement).closest<HTMLElement>("[data-cmd]");
    if (!btn || !editor) return;
    const cmd = btn.dataset.cmd || "";
    if (cmd === "createLink") {
      const url = window.prompt("链接地址（https://…）");
      if (url && /^https?:\/\//i.test(url.trim())) document.execCommand("createLink", false, url.trim());
      return;
    }
    if (cmd === "insertImage") {
      restoreRange();
      qs<HTMLInputElement>("#mcImageInput")?.click();
      return;
    }
    if (cmd === "brush") {
      // 格式刷：第一次点=取当前光标处的格式；再选中目标文字点一下=套用
      const sel = window.getSelection();
      if (mcFormatBrush) {
        if (sel && !sel.isCollapsed) {
          restoreRange();
          mcApplyBrush();
          mcFormatBrush = null;
          btn.classList.remove("is-armed");
        } else {
          toast("先选中要套用格式的文字，再点格式刷", "info");
        }
      } else {
        captureRange();
        mcFormatBrush = mcCaptureBrushFormat();
        if (mcFormatBrush) {
          btn.classList.add("is-armed");
          toast("格式已取到：选中目标文字再点一次格式刷", "info");
        } else {
          toast("先把光标放进要复制的格式文字里", "info");
        }
      }
      return;
    }
    document.execCommand(cmd, false);
    editor.focus();
  });
  // 插入图片：压缩到 800px 宽（jpg 质量 0.82；小 png 保留透明通道），发送时后端转内嵌附件
  qs<HTMLInputElement>("#mcImageInput")?.addEventListener("change", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void mcInsertInlineImage(file);
  });
  // 附件
  qs("#mcAttachBtn")?.addEventListener("click", () => qs<HTMLInputElement>("#mcAttachInput")?.click());
  qs("#mcAttachInput")?.addEventListener("change", (event) => {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files?.length) void mcAddComposeFiles(Array.from(input.files));
    input.value = "";
  });
  // 抄送 / 密送 行
  const revealRow = (toggleId: string, rowId: string) => {
    qs("#" + toggleId)?.addEventListener("click", () => {
      qs("#" + toggleId)?.remove();
      const row = qs<HTMLElement>("#" + rowId);
      if (row) { row.hidden = false; row.querySelector("input")?.focus(); }
    });
  };
  revealRow("mcComposeCcToggle", "mcComposeCcRow");
  revealRow("mcComposeBccToggle", "mcComposeBccRow");
  // 通讯录选人
  qs("#mcComposeContactsBtn")?.addEventListener("click", () => openMailCenterContactPicker());
  // 设置当前发件邮箱的署名尾缀（不再跳走，直接在写信面板上改）
  qs("[data-mc-edit-signature]")?.addEventListener("click", () => {
    const mailboxId = qs<HTMLSelectElement>("#mcComposeMailbox")?.value || "";
    const account = mailCenterState.accounts.find((item) => item.id === mailboxId);
    openComposeSignatureModal(account);
  });
  // 草稿：填入预填/恢复内容后再挂监听；已保存草稿的值优先于预填（用户改过的收件人不被覆盖）
  if (toBox) {
    const toTokens = mcSplitEmailText(draft?.to || prefill.to || "");
    if (toTokens.length) mcChipsSetValues(toBox, toTokens);
  }
  const ccPrefill = draft?.cc || prefill.cc || "";
  if (ccBox && ccPrefill) {
    qs("#mcComposeCcRow")?.removeAttribute("hidden");
    qs("#mcComposeCcToggle")?.remove();
    mcChipsSetValues(ccBox, mcSplitEmailText(ccPrefill));
  }
  if (bccBox && draft?.bcc) { qs("#mcComposeBccRow")?.removeAttribute("hidden"); qs("#mcComposeBccToggle")?.remove(); mcChipsSetValues(bccBox, mcSplitEmailText(draft.bcc)); }
  const subjectValue = draft?.subject || prefill.subject || "";
  if (subjectValue) {
    const subjectInput = qs<HTMLInputElement>("#mcComposeSubject");
    if (subjectInput) subjectInput.value = subjectValue;
  }
  if (draft?.html) toast(prefill.quoteHtml ? "已恢复这封信的回复草稿" : "已恢复上次未发送的草稿", "info");
  qs("#mcComposeSubject")?.addEventListener("input", () => mcComposeDraftSaveSoon());
  // 切换发件邮箱：尾缀跟着换。只在「正文除签名外还是空的」时替换，
  // 已经写了内容就不动（用户可能已经按上一位发件人改过落款）。
  qs("#mcComposeMailbox")?.addEventListener("change", () => {
    mcComposeDraftSaveSoon();
    const editor = qs<HTMLElement>("#mcComposeBody");
    const block = editor?.querySelector<HTMLElement>("[data-mc-signature]");
    if (!editor || !block) return;
    const clone = editor.cloneNode(true) as HTMLElement;
    clone.querySelector("[data-mc-signature]")?.remove();
    const written = (clone.textContent || "").replace(/\u00a0/g, " ").trim();
    if (written) return;
    const mailboxId = qs<HTMLSelectElement>("#mcComposeMailbox")?.value || "";
    block.innerHTML = mcSignatureInnerHtml(mailCenterState.accounts.find((item) => item.id === mailboxId));
    mcComposeDraftSaveSoon();
  });
  if (prefill.quoteHtml) {
    // 回复/转发：光标直接落在正文开头，边看原信边写（别再抢到主题上）
    editor?.focus();
  } else if (prefill.to) {
    qs<HTMLInputElement>("#mcComposeSubject")?.focus();
  } else {
    toBox?.querySelector<HTMLInputElement>("input")?.focus();
  }
  qs("#mcComposeSend")?.addEventListener("click", () => void sendMailCenterCompose());
  // 千人千面：抽屉头部的品牌蓝入口
  qs("#mcPersonalizeBtn")?.addEventListener("click", (event) => {
    void runMailCenterPersonalize(event.currentTarget as HTMLButtonElement);
  });
}

async function runMailCenterPersonalize(btn: HTMLButtonElement) {
  if (mailCenterState.composeSending || btn.disabled) return;
  const toBox = qs<HTMLElement>("#mcComposeToBox");
  const to = toBox ? mcChipsValue(toBox) : "";
  if (!to) { toast("请先填写收件人邮箱", "error"); return; }
  const subject = qs<HTMLInputElement>("#mcComposeSubject")?.value.trim() || "";
  const editor = qs<HTMLElement>("#mcComposeBody");
  // 署名尾缀不参与改写，发送时统一再补
  const content = (editor ? (editor.innerText || "") : "").replace(/\n--\n[\s\S]*$/, "").trim();
  mailCenterState.composeSending = true;
  btn.disabled = true;
  btn.classList.add("is-busy");
  const stages = ["背调核对中…", "正在结合背调改写…", "千人千面打磨中…"];
  let stageIndex = 0;
  const stageTimer = window.setInterval(() => {
    stageIndex = Math.min(stageIndex + 1, stages.length - 1);
    const label = btn.querySelector<HTMLElement>(".mc-personalize-label");
    if (label) label.textContent = stages[stageIndex];
  }, 9000);
  const finish = () => {
    window.clearInterval(stageTimer);
    mailCenterState.composeSending = false;
    btn.disabled = false;
    btn.classList.remove("is-busy");
    const label = btn.querySelector<HTMLElement>(".mc-personalize-label");
    if (label) label.textContent = "千人千面";
  };
  try {
    const result = await api<{ text?: string; pending?: boolean; message?: string; research?: { matched: boolean; reused: boolean; ran: boolean } }>(
      "/api/mail-center/personalize",
      { method: "POST", body: JSON.stringify({ to, subject, content, lang: "" }) }
    );
    if (result.pending) {
      toast(result.message || "背调任务已排队，稍后再点一次", "warn");
      finish();
      return;
    }
    let text = String(result.text || "").trim();
    let nextSubject = "";
    const subjectMatch = text.match(/^subject\s*[:：]\s*(.+)$/im);
    if (subjectMatch && subjectMatch.index !== undefined) {
      nextSubject = subjectMatch[1].trim();
      text = text.slice(subjectMatch.index + subjectMatch[0].length).replace(/^\s*\n+/, "");
    }
    const mailbox = mailCenterState.accounts.find((item) => item.id === qs<HTMLSelectElement>("#mcComposeMailbox")?.value);
    if (editor) {
      // 千人千面只改写正文；回复场景的引用块原样保留在末尾
      const quoteBlock = editor.querySelector(".mc-quote-block");
      editor.innerHTML = `${escapeHtml(text).replace(/\n/g, "<br>")}${mcComposeSignatureHtml(mailbox)}`;
      if (quoteBlock) editor.appendChild(quoteBlock);
      mcComposeDraftSaveSoon();
    }
    if (nextSubject) {
      const subjectInput = qs<HTMLInputElement>("#mcComposeSubject");
      if (subjectInput) subjectInput.value = nextSubject;
    }
    const research = result.research;
    toast(research?.matched
      ? (research.ran ? "已补跑背调并生成千人千面版本" : "已结合既有背调生成千人千面版本")
      : "收件邮箱未匹配到客户/线索，已按邮件内容生成", "success");
    finish();
  } catch (error) {
    toast(error instanceof Error ? error.message : "千人千面生成失败", "error");
    finish();
  }
}

async function sendMailCenterCompose() {
  const sendBtn = qs<HTMLButtonElement>("#mcComposeSend");
  if (!sendBtn || mailCenterState.composeSending) return;
  const mailboxId = qs<HTMLSelectElement>("#mcComposeMailbox")?.value || "";
  const toBox = qs<HTMLElement>("#mcComposeToBox");
  const ccBox = qs<HTMLElement>("#mcComposeCcBox");
  const bccBox = qs<HTMLElement>("#mcComposeBccBox");
  // 输入框里打了一半没回车的地址，先替用户提交掉（合法成签，非法拦下来）
  let invalid = "";
  for (const [label, box] of [["收件人", toBox], ["抄送", ccBox], ["密送", bccBox]] as Array<[string, HTMLElement | null]>) {
    const input = box?.querySelector<HTMLInputElement>("input");
    const raw = input?.value.trim() || "";
    if (!raw) continue;
    const remainder = mcChipsCommitValid(box!, raw);
    if (input) input.value = remainder;
    if (remainder && !invalid) invalid = `${label}里的「${remainder}」`;
  }
  if (invalid) {
    toast(`${invalid} 不是有效邮箱，改一下再发`, "error");
    return;
  }
  const to = toBox ? mcChipsValue(toBox) : "";
  const cc = ccBox ? mcChipsValue(ccBox) : "";
  const bcc = bccBox ? mcChipsValue(bccBox) : "";
  const subject = qs<HTMLInputElement>("#mcComposeSubject")?.value.trim() || "";
  const editor = qs<HTMLElement>("#mcComposeBody");
  const html = editor ? editor.innerHTML : "";
  const content = editor ? (editor.innerText || editor.textContent || "").trim() : "";
  if (!to) { toast("请填写收件人邮箱", "error"); toBox?.querySelector<HTMLInputElement>("input")?.focus(); return; }
  if (!content && !mcComposeAttachments.length) { toast("邮件正文不能为空", "error"); editor?.focus(); return; }
  if (mcComposeAttachments.some((item) => !item.contentBase64)) { toast("附件还在读取中，等一下再发", "warn"); return; }
  // 体积守门：附件与内嵌图都要按 base64 计（×4/3），算准了再发，别等服务器 413 把提示丢给用户
  const payloadBytes = html.length + content.length
    + mcComposeAttachments.reduce((sum, item) => sum + (item.contentBase64.length || Math.ceil(item.size / 3) * 4), 0);
  if (payloadBytes > MC_SEND_BODY_BUDGET) {
    toast(`这封邮件约 ${mcFormatSize(payloadBytes)}，超过 ${mcFormatSize(MC_SEND_BODY_BUDGET)} 上限：请压缩图片，或把大文件改用网盘链接`, "error");
    return;
  }
  // 守门一：没主题（Gmail 式确认，不硬拦）
  if (!subject) {
    const ok = await confirmAction({
      title: "发送没有主题的邮件？",
      message: "主题空着，对方在收件箱里会看到「（无主题）」，正式商务邮件建议补一句主题。",
      confirmLabel: "不写主题，直接发",
      tone: "warning"
    });
    if (!ok) { qs<HTMLInputElement>("#mcComposeSubject")?.focus(); return; }
  }
  // 守门二：正文提到附件却没带附件（经典翻车现场）
  if (!mcComposeAttachments.length && /附件|attached|attachment|enclosed|添付/i.test(content)) {
    const ok = await confirmAction({
      title: "正文提到了附件，但这封信没有附件",
      message: "要么补上附件再发，要么把正文里的附件说法改掉，避免对方空等。",
      confirmLabel: "确认没有附件，发送",
      tone: "warning"
    });
    if (!ok) return;
  }
  mailCenterState.composeSending = true;
  sendBtn.disabled = true;
  sendBtn.classList.add("is-sending");
  const sendLabel = sendBtn.querySelector<HTMLElement>(".mc-send-label");
  if (sendLabel) sendLabel.textContent = "发送中…";
  try {
    const root = mcComposeRoot();
    await api("/api/mail-center/send", { method: "POST", body: JSON.stringify({
      mailboxId, to, cc, bcc, subject, content, html,
      inReplyTo: root?.dataset.mcInReplyTo || "",
      references: root?.dataset.mcReferences || "",
      attachments: mcComposeAttachments
        .filter((item) => item.contentBase64)
        .map((item) => ({ filename: item.filename, contentBase64: item.contentBase64, contentType: item.contentType }))
    }) });
    // 发送成功：清掉对应草稿（新写信 / 按原信存的回复草稿），关界面时别再存回去
    localStorage.removeItem(MC_DRAFT_KEY);
    if (root?.dataset.mcForMessage) localStorage.removeItem(MC_REPLY_DRAFT_PREFIX + root.dataset.mcForMessage);
    closeComposeDrawer(true);
    toast("邮件已发送，副本已归档到「已发送」", "success");
    void loadMailCenterFolders();
    if (mailCenterState.folder === "sent") void loadMailCenterMessages({ silent: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // 「请求内容过大」是网关/服务端的体积上限，不是账号配置问题：给出可操作的下一步
    toast(/请求内容过大|entity\.too\.large|413/i.test(message)
      ? "图片或附件太大，服务器拒收：把图片压缩后再发，或改用网盘链接"
      : (message || "发送失败，请检查发件账号配置"), "error");
    mailCenterState.composeSending = false;
    sendBtn.disabled = false;
    sendBtn.classList.remove("is-sending");
    if (sendLabel) sendLabel.textContent = "发送";
  }
}
