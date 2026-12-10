/**
 * 抖音工作台 · 共享 UI 零件
 *
 * 单独一层是为了打断循环依赖：page.ts 要 import 各 tab，各 tab 也要用图标 / 空态 /
 * 数字格式化。这些东西放这里，两边都只依赖这个文件。
 */
import { escapeHtml } from "../shared";
import type { DouyinHealth } from "./api";

const SDY_ICONS: Record<string, string> = {
  gauge: '<path d="M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/><path d="M13.4 10.6 17 7"/><path d="M4.2 17a9 9 0 1 1 15.6 0"/>',
  play: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4-2.5z"/>',
  upload: '<path d="M12 16V4"/><path d="M8 8l4-4 4 4"/><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12z"/><path d="M8.5 11h7"/><path d="M8.5 14h4"/>',
  bolt: '<path d="M13.5 3 5 14h6l-1.5 7L18 10h-6z"/>',
  radar: '<circle cx="12" cy="12" r="2"/><path d="M12 4a8 8 0 1 1-5.7 2.3"/><path d="M12 7.5a4.5 4.5 0 1 1-3.2 1.3"/>',
  spark: '<path d="M12 3v4"/><path d="M12 17v4"/><path d="M3 12h4"/><path d="M17 12h4"/><path d="M6.3 6.3l2.8 2.8"/><path d="M14.9 14.9l2.8 2.8"/><path d="M17.7 6.3l-2.8 2.8"/><path d="M9.1 14.9l-2.8 2.8"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3"/><path d="M12 19v3"/><path d="M2 12h3"/><path d="M19 12h3"/><path d="M4.9 4.9 7 7"/><path d="M17 17l2.1 2.1"/><path d="M19.1 4.9 17 7"/><path d="M7 17l-2.1 2.1"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.1 0l1.4-1.4a5 5 0 0 0-7.1-7.1L10.4 5"/><path d="M14 11a5 5 0 0 0-7.1 0L5.5 12.4a5 5 0 0 0 7.1 7.1l1-1"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/>',
  check: '<path d="M4 12.5 9 17.5 20 6.5"/>',
  x: '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',
  alert: '<path d="M12 4 3 20h18z"/><path d="M12 10v4"/><path d="M12 17.5v.5"/>'
};

export function sdyIcon(name: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${SDY_ICONS[name] || SDY_ICONS.gauge}</svg>`;
}

export function fmtNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)} 万`;
  return String(value);
}

export function fmtAmount(value: number | null | undefined): string {
  if (!value) return "—";
  if (value >= 10_000) return `¥${(value / 10_000).toFixed(1)} 万`;
  return `¥${Math.round(value).toLocaleString("zh-CN")}`;
}

export function fmtPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${fmtDate(iso)} ${hour}:${minute}`;
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = Date.now() - date.getTime();
  const minute = Math.floor(diff / 60_000);
  if (minute < 1) return "刚刚";
  if (minute < 60) return `${minute} 分钟前`;
  const hour = Math.floor(minute / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.floor(hour / 24)} 天前`;
}

/** 空态：图标 + 一句说清"为什么空" + 可选操作按钮 */
export function emptyState(options: {
  icon?: string;
  title: string;
  hint: string;
  action?: { label: string; attr: string };
}): string {
  return `<div class="sdy-empty">
    <span class="sdy-empty-icon">${sdyIcon(options.icon || "gauge")}</span>
    <strong>${escapeHtml(options.title)}</strong>
    <p>${escapeHtml(options.hint)}</p>
    ${options.action ? `<button type="button" class="sdy-btn sdy-btn-primary" ${options.action.attr}>${escapeHtml(options.action.label)}</button>` : ""}
  </div>`;
}

/** 未装 CLI：这是唯一正确的表达方式 —— 不显示空表格，也不显示 0 */
export function cliMissingBlock(health: DouyinHealth | null): string {
  const hint = health?.install?.hint || "安装后无需重启后端，30 秒内自动识别";
  return `<div class="sdy-gate">
    <span class="sdy-gate-icon">${sdyIcon("alert")}</span>
    <div class="sdy-gate-body">
      <strong>未检测到抖音 CLI</strong>
      <p>本模块通过本机 <code>douyin-open-cli</code> 读写抖音账号，没有它就没有任何数据来源。</p>
      <p class="sdy-gate-hint">${escapeHtml(hint)}</p>
      <p class="sdy-gate-hint">也可以在环境变量里用 <code>DOUYIN_CLI_BIN</code> 指定二进制绝对路径。</p>
    </div>
  </div>`;
}

/** 未授权：先说清"这一步为什么必须做"，再给按钮 */
export function authGateBlock(): string {
  return `<div class="sdy-gate">
    <span class="sdy-gate-icon">${sdyIcon("link")}</span>
    <div class="sdy-gate-body">
      <strong>还没有授权抖音账号</strong>
      <p>授权是一次性打包 23 项权限（不能只给读、不给写），有效期 24 小时，过期要重新扫码。</p>
      <p class="sdy-gate-hint">到期前 2 小时界面会提醒续期；未授权时所有平台数据为空，但已缓存的历史数据仍可查看。</p>
      <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="auth-begin">${sdyIcon("link")}扫码授权</button>
    </div>
  </div>`;
}

export interface ChipTone {
  tone: "green" | "amber" | "rose" | "blue" | "gray";
  label: string;
}

export function chip(tone: ChipTone["tone"], label: string): string {
  return `<span class="sdy-chip sdy-chip-${tone}">${escapeHtml(label)}</span>`;
}

export function intentChip(label: string, score: number | null): string {
  if (!label) return `<span class="sdy-chip sdy-chip-gray">未打分</span>`;
  const map: Record<string, { tone: ChipTone["tone"]; text: string }> = {
    purchase: { tone: "green", text: "购买意向" },
    question: { tone: "blue", text: "咨询" },
    competitor: { tone: "amber", text: "同行" },
    irrelevant: { tone: "gray", text: "无关" }
  };
  const entry = map[label] || { tone: "gray" as const, text: label };
  const value = score === null ? "" : ` ${score}`;
  return `<span class="sdy-chip sdy-chip-${entry.tone}">${escapeHtml(entry.text)}${value}</span>`;
}

/** 顶部读完数条（不用白格子堆 KPI，方案 §6.0 的设计基调） */
export function readingStrip(items: Array<{ label: string; value: string; tone?: "brand" | "green" | "amber" | "rose"; hint?: string }>): string {
  return `<div class="sdy-readout">${items
    .map(
      (item) => `<div class="sdy-readout-item${item.tone ? ` sdy-tone-${item.tone}` : ""}"${item.hint ? ` title="${escapeHtml(item.hint)}"` : ""}>
        <span class="sdy-readout-label">${escapeHtml(item.label)}</span>
        <b class="sdy-readout-value">${item.value}</b>
      </div>`
    )
    .join("")}</div>`;
}

export function sectionTitle(title: string, hint = "", actions = ""): string {
  return `<header class="sdy-section-head">
    <div><h2>${escapeHtml(title)}</h2>${hint ? `<p>${escapeHtml(hint)}</p>` : ""}</div>
    <div class="sdy-section-actions">${actions}</div>
  </header>`;
}
