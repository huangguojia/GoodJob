/**
 * 邮件中心 · 工具箱与 AI 助手
 *
 * 由 mail-center.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { activateNavView } from "../../prototype-api";
import { escapeHtml, qs } from "../shared";
import { api, toast } from "../ui";
import { type MailAssistAction, type MailCenterTool, type MailCenterToolSection, mailCenterState, mcIcon } from "../email-return-flow";
import { loadMailCenterMessages, mcPlainText, renderMailCenterPage } from "./page";
import { loadMailCenterLookup } from "./detail";

export function mailCenterToolSections(): MailCenterToolSection[] {
  return [
    {
      key: "recommend",
      title: "推荐使用",
      note: "每天都会点到的三个动作",
      items: [
        {
          key: "tracking", name: "邮件追踪", desc: "快速知晓邮件阅读状态", color: "#12a594", icon: "chart", featured: true,
          run: () => activateNavView("email-return-flow")
        },
        {
          key: "assist-draft", name: "智能助手", desc: "一句话解决写邮件、总结邮件", color: "#7c5cff", icon: "ai", badge: "AI", featured: true,
          run: () => openMailCenterAssist("draft")
        },
        {
          key: "lookup", name: "客户邮箱速查", desc: "选客户，直接看他登记的邮箱和所有来信", color: "#378ADD", icon: "user", featured: true,
          run: () => { mailCenterState.tab = "lookup"; renderMailCenterPage(); void loadMailCenterLookup(); }
        }
      ]
    },
    {
      key: "agent",
      title: "Mail Agent",
      note: "六种写法，都从当前这封邮件出发",
      items: [
        {
          key: "assist-write", name: "AI 写信", desc: "按客户与场景输出高质量邮件内容", color: "#7c5cff", icon: "pen",
          run: () => openMailCenterAssist("draft")
        },
        {
          key: "assist-summary", name: "AI 总结", desc: "快速总结邮件内容要点", color: "#4a8ef7", icon: "list",
          run: () => openMailCenterAssist("summarize")
        },
        {
          key: "assist-polish", name: "AI 润色", desc: "助力邮件内容质量提升", color: "#df8a2c", icon: "wand",
          run: () => openMailCenterAssist("polish")
        },
        {
          key: "assist-continue", name: "AI 续写", desc: "自动续写邮件，让内容更完整", color: "#12a594", icon: "forward",
          run: () => openMailCenterAssist("continue")
        },
        {
          key: "assist-translate", name: "AI 翻译", desc: "高效精准的中英文互译", color: "#2f9bb8", icon: "translate",
          run: () => openMailCenterAssist("translate")
        },
        {
          key: "assist-optimize", name: "AI 英文优化", desc: "英语邮件写作不再烦恼", color: "#dd5878", icon: "globe",
          run: () => openMailCenterAssist("optimize")
        }
      ]
    },
    {
      key: "mail",
      title: "邮件收发",
      note: "收件、发出与异常排查",
      items: [
        {
          key: "inbox", name: "收件箱", desc: "按账号和方向筛邮件，点开即看正文", color: "#378ADD", icon: "inbox",
          run: () => { mailCenterState.tab = "inbox"; mailCenterState.folder = "inbox"; renderMailCenterPage(); void loadMailCenterMessages(); }
        },
        {
          key: "unread", name: "只看客户来信", desc: "过滤掉通知与营销邮件，只看对方说的话", color: "#1f9d8f", icon: "reply",
          run: () => {
            mailCenterState.tab = "inbox";
            mailCenterState.folder = "inbox";
            mailCenterState.direction = "inbound";
            renderMailCenterPage();
            void loadMailCenterMessages();
          }
        },
        {
          key: "sent", name: "已发送", desc: "我方发出去的信，含网页端直接回的", color: "#5b7591", icon: "send",
          run: () => {
            mailCenterState.tab = "inbox";
            mailCenterState.folder = "sent";
            mailCenterState.direction = "";
            renderMailCenterPage();
            void loadMailCenterMessages();
          }
        },
        {
          key: "bounce", name: "退信排查", desc: "列出退信、投递失败与无法送达的通知", color: "#d94a6a", icon: "alert",
          run: () => {
            mailCenterState.tab = "inbox";
            mailCenterState.folder = "inbox";
            mailCenterState.direction = "";
            mailCenterState.keyword = "undeliverable";
            renderMailCenterPage();
            void loadMailCenterMessages();
          }
        }
      ]
    }
  ];
}

export const MC_TOOL_RECENT_KEY = "gj_mc_recent_tools";

function mcToolRecentKeys(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(MC_TOOL_RECENT_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((key): key is string => typeof key === "string" && Boolean(key)).slice(0, 6);
  } catch {
    return [];
  }
}

export function mcToolRemember(key: string) {
  if (!key) return;
  const next = [key, ...mcToolRecentKeys().filter((item) => item !== key)].slice(0, 6);
  try {
    localStorage.setItem(MC_TOOL_RECENT_KEY, JSON.stringify(next));
  } catch {
    /* 写不进去就算了，最近使用只是锦上添花 */
  }
}

function mcToolAll(): MailCenterTool[] {
  return mailCenterToolSections().flatMap((section) => section.items);
}

function mcToolHighlight(text: string, keyword: string) {
  const safe = escapeHtml(text);
  if (!keyword) return safe;
  const needle = escapeHtml(keyword);
  const at = safe.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return safe;
  return `${safe.slice(0, at)}<mark>${safe.slice(at, at + needle.length)}</mark>${safe.slice(at + needle.length)}`;
}

const MC_TOOL_SUGGESTS = ["写信", "总结", "翻译", "追踪", "退信"];

export function renderMailCenterToolbox() {
  const body = qs<HTMLElement>("#mcTabBody");
  if (!body) return;
  const sections = mailCenterToolSections();
  const total = sections.reduce((sum, section) => sum + section.items.length, 0);

  body.innerHTML = `
    <div class="mc-toolbox">
      <div class="mc-tool-bar">
        <div class="mc-tool-search">
          ${mcIcon("search")}
          <input id="mcToolSearch" placeholder="搜索工具：写信、总结、翻译、退信…" value="${escapeHtml(mailCenterState.toolKeyword)}" autocomplete="off" aria-label="搜索工具">
          <button class="mc-tool-clear" type="button" data-mc-tool-clear-search aria-label="清空搜索">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>
          </button>
        </div>
        <span class="mc-tool-total">共 <b>${total}</b> 个工具</span>
      </div>
      <div id="mcToolResults">${renderMailCenterToolResults()}</div>
    </div>`;
}

export function renderMailCenterToolResults() {
  const keyword = mailCenterState.toolKeyword.trim();
  const needle = keyword.toLowerCase();
  const sections = mailCenterToolSections()
    .map((section) => ({
      ...section,
      items: needle
        ? section.items.filter((item) => `${item.name} ${item.desc}`.toLowerCase().includes(needle))
        : section.items
    }))
    .filter((section) => section.items.length);

  const recent = (!needle ? mcToolRecentKeys() : [])
    .map((key) => mcToolAll().find((item) => item.key === key))
    .filter((item): item is MailCenterTool => Boolean(item))
    .slice(0, 5);
  const recentHtml = recent.length
    ? `<section class="mc-tool-recent">
        <span class="mc-tool-recent-label">${mcIcon("clock")}最近使用</span>
        <div class="mc-tool-recent-list">
          ${recent.map((item) => `<button type="button" class="mc-tool-pill" data-mc-tool="${escapeHtml(item.key)}" style="--mc-tool-color:${item.color}">
            <span class="mc-tool-pill-icon">${mcIcon(item.icon)}</span>${escapeHtml(item.name)}
          </button>`).join("")}
        </div>
        <button class="mc-tool-link" type="button" data-mc-tool-clear>清空</button>
      </section>`
    : "";

  let index = 0;
  const html = sections.map((section) => {
    // 推荐位是横排大卡：一屏 3 个，跟下面 4 列的小卡不是同一种网格
    const hero = Boolean(section.items[0]?.featured);
    return `
    <section class="mc-tool-section">
      <div class="mc-tool-section-head">
        <b>${escapeHtml(section.title)}</b>
        <span>${escapeHtml(section.note)}</span>
        <i aria-hidden="true"></i>
      </div>
      <div class="mc-tool-grid ${hero ? "mc-tool-hero-grid" : ""}">
        ${section.items.map((item) => {
          const order = index++;
          return `<button class="mc-tool ${item.featured ? "is-featured" : ""}" type="button" data-mc-tool="${escapeHtml(item.key)}" style="--mc-tool-color:${item.color};--mc-i:${order}">
            <span class="mc-tool-icon">${mcIcon(item.icon)}</span>
            <span class="mc-tool-body">
              <b>${mcToolHighlight(item.name, keyword)}${item.badge ? `<em>${escapeHtml(item.badge)}</em>` : ""}</b>
              <span>${mcToolHighlight(item.desc, keyword)}</span>
            </span>
            <span class="mc-tool-go" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 16.5 16.5 7.5"/><path d="M9.5 7.5h7v7"/></svg></span>
          </button>`;
        }).join("")}
      </div>
    </section>`;
  }).join("");

  const empty = `<div class="mc-tool-empty">
    <span class="mc-tool-empty-icon">${mcIcon("search")}</span>
    <b>没有找到「${escapeHtml(keyword || "这个分类")}」相关的工具</b>
    <span>换个说法试试，或者从下面这些常用词里挑</span>
    <div class="mc-tool-empty-keys">
      ${MC_TOOL_SUGGESTS.map((word) => `<button type="button" data-mc-tool-suggest="${escapeHtml(word)}">${escapeHtml(word)}</button>`).join("")}
    </div>
  </div>`;

  return `<div class="mc-tool-results">${recentHtml}${html || empty}</div>`;
}

const MC_ASSIST_ACTIONS: Array<{ key: MailAssistAction; label: string; hint: string; placeholder: string }> = [
  {
    key: "draft", label: "AI 写信", hint: "按要点写一封可直接发出的邮件",
    placeholder: "写给谁、想说什么。例如：DENSI 询 2000 台，先确认型号与交期，语气客气但不催"
  },
  {
    key: "summarize", label: "AI 总结", hint: "长邮件压成几条要点",
    placeholder: "粘贴客户来信，或在收件箱里选一封再点进来"
  },
  {
    key: "polish", label: "AI 润色", hint: "措辞更清楚、更专业，不增删事实",
    placeholder: "粘贴你写好的邮件，我改措辞不改意思"
  },
  {
    key: "continue", label: "AI 续写", hint: "从断点接着写完",
    placeholder: "粘贴写到一半的邮件，我接着往下写"
  },
  {
    key: "translate", label: "AI 翻译", hint: "中英互译，保留结构与数字",
    placeholder: "中文自动译成英文，英文自动译成中文"
  },
  {
    key: "optimize", label: "AI 英文优化", hint: "改成地道商务英语，去掉中式表达",
    placeholder: "粘贴英文草稿，我改成母语级的商务表达"
  }
];

function mcAssistMeta(action: MailAssistAction) {
  return MC_ASSIST_ACTIONS.find((item) => item.key === action) || MC_ASSIST_ACTIONS[0];
}

let mcAssistKeyHandler: ((event: KeyboardEvent) => void) | null = null;

function bindMailCenterAssistKeys() {
  if (mcAssistKeyHandler) return;
  mcAssistKeyHandler = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !mailCenterState.assistOpen) return;
    event.stopPropagation();
    closeMailCenterAssist();
  };
  document.addEventListener("keydown", mcAssistKeyHandler);
}

function unbindMailCenterAssistKeys() {
  if (!mcAssistKeyHandler) return;
  document.removeEventListener("keydown", mcAssistKeyHandler);
  mcAssistKeyHandler = null;
}

function openMailCenterAssist(action: MailAssistAction) {
  const message = mailCenterState.activeMessage;
  mailCenterState.assistOpen = true;
  mailCenterState.assistAction = action;
  mailCenterState.assistError = "";
  if (message && message.id !== mailCenterState.assistMessageId) {
    mailCenterState.assistSource = mcPlainText(message.bodyText || message.snippet || "");
    mailCenterState.assistSourceLabel = `${message.subject || "(无主题)"} · ${message.fromName || message.fromAddress}`;
    mailCenterState.assistMessageId = message.id;
    mailCenterState.assistResult = "";
  }
  bindMailCenterAssistKeys();
  renderMailCenterAssist();
  window.setTimeout(() => qs<HTMLTextAreaElement>("#mcAssistSource")?.focus(), 30);
}

export function closeMailCenterAssist() {
  mailCenterState.assistOpen = false;
  unbindMailCenterAssistKeys();
  renderMailCenterAssist();
}

export function renderMailCenterAssist() {
  const mount = qs<HTMLElement>("#mcAssistant");
  if (!mount) return;
  if (!mailCenterState.assistOpen) {
    mount.innerHTML = "";
    return;
  }
  const action = mailCenterState.assistAction;
  const meta = mcAssistMeta(action);
  const source = mailCenterState.assistSource;
  const tabs = MC_ASSIST_ACTIONS.map((item) => `
    <button type="button" class="mc-assist-tab ${item.key === action ? "is-active" : ""}" data-mc-assist-action="${item.key}" aria-pressed="${item.key === action}">
      ${item.label}
    </button>`).join("");

  mount.innerHTML = `
    <div class="mc-assist-mask" data-mc-assist-close></div>
    <aside class="mc-assist" role="dialog" aria-modal="true" aria-label="AI 邮件助手">
      <header class="mc-assist-head">
        <span class="mc-assist-mark">${mcIcon("ai")}</span>
        <div class="mc-assist-title">
          <b>AI 邮件助手</b>
          <small>${escapeHtml(meta.hint)}</small>
        </div>
        <button type="button" class="mc-assist-x" data-mc-assist-close aria-label="关闭">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M7 7l10 10M17 7 7 17"/></svg>
        </button>
      </header>
      <div class="mc-assist-tabs" role="tablist" aria-label="AI 动作">${tabs}</div>
      ${action === "draft" ? `<div class="mc-assist-lang">
        <span>写成</span>
        <button type="button" class="${mailCenterState.assistLang === "en" ? "is-active" : ""}" data-mc-assist-lang="en">英文</button>
        <button type="button" class="${mailCenterState.assistLang === "zh" ? "is-active" : ""}" data-mc-assist-lang="zh">中文</button>
      </div>` : ""}
      <div class="mc-assist-field">
        <div class="mc-assist-field-head">
          <b>${action === "draft" ? "这封信要说什么" : "要处理的邮件内容"}</b>
          <span>${escapeHtml(mailCenterState.assistSourceLabel || "手动粘贴")}</span>
        </div>
        <textarea id="mcAssistSource" spellcheck="false" placeholder="${escapeHtml(meta.placeholder)}">${escapeHtml(source)}</textarea>
      </div>
      <div class="mc-assist-bar">
        <button class="btn primary" type="button" data-mc-assist-run ${mailCenterState.assistLoading || !source.trim() ? "disabled" : ""}>
          ${mailCenterState.assistLoading ? "正在生成…" : "生成"}
        </button>
        <button class="btn" type="button" data-mc-assist-pull>取当前选中的邮件</button>
        <span class="mc-assist-note">只在这一步把这段文字交给本机 CLI 的模型；结果不落库，也不会自动发出去</span>
      </div>
      <div class="mc-assist-out" id="mcAssistOut">${mcAssistOutHtml()}</div>
    </aside>`;
}

function mcAssistOutHtml() {
  if (mailCenterState.assistLoading) {
    return `<div class="mc-assist-loading">
      <i></i><i></i><i></i>
      <span>正在让模型读这封邮件…本机 CLI 首次调用大约 5–10 秒</span>
    </div>`;
  }
  if (mailCenterState.assistError) {
    return `<div class="mc-assist-error">
      <b>没生成出来</b>
      <span>${escapeHtml(mailCenterState.assistError)}</span>
      <button type="button" class="btn" data-mc-assist-run>再试一次</button>
    </div>`;
  }
  if (!mailCenterState.assistResult.trim()) {
    return `<div class="mc-assist-idle">
      <span>${mcIcon("ai")}</span>
      <b>结果会出现在这里</b>
      <span>生成后可以一键复制，或带着客户去写信页继续改</span>
    </div>`;
  }
  return `<div class="mc-assist-result">
    <div class="mc-assist-result-head">
      <b>生成结果</b>
      <span class="mc-grow"></span>
      <button type="button" class="mc-assist-mini" data-mc-assist-copy>复制</button>
      <button type="button" class="mc-assist-mini" data-mc-assist-write>去写信</button>
    </div>
    <div class="mc-assist-text">${escapeHtml(mailCenterState.assistResult)}</div>
  </div>`;
}

export async function runMailCenterAssist() {
  const text = mailCenterState.assistSource.trim();
  if (!text || mailCenterState.assistLoading) return;
  mailCenterState.assistLoading = true;
  mailCenterState.assistError = "";
  mailCenterState.assistResult = "";
  refreshMailCenterAssistOut();
  try {
    const result = await api<{ text: string }>("/api/mail-center/assist", {
      method: "POST",
      body: JSON.stringify({
        action: mailCenterState.assistAction,
        text,
        messageId: mailCenterState.assistMessageId,
        lang: mailCenterState.assistLang
      })
    });
    mailCenterState.assistResult = mcPlainText(result.text || "").trim();
    if (!mailCenterState.assistResult) mailCenterState.assistError = "模型返回了空内容，换个动作或补几句素材再试";
  } catch (error) {
    mailCenterState.assistError = error instanceof Error ? error.message : "AI 生成失败";
  } finally {
    mailCenterState.assistLoading = false;
    refreshMailCenterAssistOut();
  }
}

function refreshMailCenterAssistOut() {
  const out = qs<HTMLElement>("#mcAssistOut");
  if (out) out.innerHTML = mcAssistOutHtml();
  const run = qs<HTMLButtonElement>("[data-mc-assist-run]");
  if (run) {
    run.disabled = mailCenterState.assistLoading || !mailCenterState.assistSource.trim();
    run.textContent = mailCenterState.assistLoading ? "正在生成…" : "生成";
  }
}

export function pullMailCenterAssistMessage() {
  const message = mailCenterState.activeMessage || mailCenterState.messages.find((item) => item.id === mailCenterState.activeMessageId);
  if (!message) {
    toast("收件箱里还没选中邮件", "error");
    return;
  }
  mailCenterState.assistSource = mcPlainText(message.bodyText || message.snippet || "");
  mailCenterState.assistSourceLabel = `${message.subject || "(无主题)"} · ${message.fromName || message.fromAddress}`;
  mailCenterState.assistMessageId = message.id;
  mailCenterState.assistResult = "";
  mailCenterState.assistError = "";
  renderMailCenterAssist();
}

export async function copyMailCenterAssistResult() {
  const text = mailCenterState.assistResult.trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast("已复制到剪贴板", "success");
  } catch {
    // 非 https / 无权限时退化到手动选中
    const box = qs<HTMLElement>(".mc-assist-text");
    if (box) {
      const range = document.createRange();
      range.selectNodeContents(box);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      toast("已选中结果，按 ⌘C 复制", "success");
    }
  }
}
