/**
 * Bot 军团 · 界面替身操控引擎（GUI / DOM Autopilot）
 *
 * 解耦原则：
 * - 仅存在于 Bot 模块内，零侵入 GoodJob CRM 原有业务代码与侧边栏样式。
 * - 通过通用 DOM 语义定位（侧边栏 data-view、按钮文案、输入框 placeholder/label、表格行文本）
 *   代替人力完成页面跳转、搜索、筛选、点开详情、填表、点击操作按钮，并配备：
 *   1. 实时跟随光标 + 点击波纹 + 目标高亮框
 *   2. 底部悬浮控制条（实时进度 / 暂停 / 接管 / 返回 Bot 军团）
 *   3. L3 高危按钮（发送/删除/外发）强制悬停待老板点击「确认代点」
 */

export interface UiAutomationStep {
  id: string;
  action: "navigate" | "wait" | "fill" | "click" | "select" | "scroll" | "highlight";
  target: string;
  value?: string;
  description: string;
  riskLevel?: "L0" | "L1" | "L2" | "L3";
}

export interface UiAutomationPlan {
  id: string;
  title: string;
  autoStart?: boolean;
  botName: string;
  steps: UiAutomationStep[];
}

export interface UiAutopilotResult {
  completedSteps: number;
  totalSteps: number;
  stopped: boolean;
  logs: string[];
}

let running = false;
let aborted = false;
let paused = false;
let l3DecisionResolver: ((decision: "confirm" | "skip" | "abort") => void) | null = null;
let autoHideTimer: number | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitIfPaused(): Promise<void> {
  while (paused && !aborted) {
    await sleep(120);
  }
}

function isVisible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function ensureOverlay(): {
  root: HTMLElement;
  cursor: HTMLElement;
  cursorLabel: HTMLElement;
  ring: HTMLElement;
  ripple: HTMLElement;
  hud: HTMLElement;
} {
  let root = document.getElementById("bwAutopilotRoot");
  if (!root) {
    const style = document.createElement("style");
    style.id = "bwAutopilotStyle";
    style.textContent = `
      #bwAutopilotRoot { position: fixed; inset: 0; pointer-events: none; z-index: 99990; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Inter", sans-serif; }
      #bwApCursor {
        position: fixed; top: 0; left: 0; z-index: 99995; pointer-events: none;
        transform: translate3d(-120px, -120px, 0);
        transition: transform 0.52s cubic-bezier(.22, 1, .36, 1), opacity 0.2s ease;
        display: flex; align-items: flex-start; gap: 6px;
      }
      #bwApCursorLabel {
        margin-top: 14px; padding: 4px 10px; border-radius: 999px;
        background: linear-gradient(135deg, #4f46e5, #7c3aed); color: #fff;
        font-size: 11.5px; font-weight: 700; white-space: nowrap;
        box-shadow: 0 8px 20px rgba(79, 70, 229, 0.35);
      }
      #bwApRing {
        position: fixed; z-index: 99992; pointer-events: none; opacity: 0;
        border: 2.5px solid #6366f1; border-radius: 10px;
        background: rgba(99, 102, 241, 0.08);
        box-shadow: 0 0 0 6px rgba(99, 102, 241, 0.16), 0 8px 24px rgba(79, 70, 229, 0.22);
        transition: all 0.32s cubic-bezier(.22, 1, .36, 1);
      }
      #bwApRipple {
        position: fixed; z-index: 99994; pointer-events: none; width: 16px; height: 16px;
        border-radius: 999px; border: 2.5px solid #4f46e5; opacity: 0;
        transform: translate(-50%, -50%) scale(0.4);
      }
      #bwApRipple.pop { animation: bwApRipplePop 0.55s ease-out forwards; }
      @keyframes bwApRipplePop {
        0% { opacity: 0.95; transform: translate(-50%, -50%) scale(0.4); }
        100% { opacity: 0; transform: translate(-50%, -50%) scale(3.2); }
      }
      #bwApHud {
        position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
        z-index: 99999; pointer-events: auto;
        background: rgba(15, 23, 42, 0.94); backdrop-filter: blur(12px);
        color: #f8fafc; border: 1px solid rgba(148, 163, 184, 0.28);
        border-radius: 16px; padding: 12px 16px; min-width: 420px; max-width: min(680px, 94vw);
        box-shadow: 0 20px 44px rgba(15, 23, 42, 0.38);
        display: flex; flex-direction: column; gap: 8px;
      }
      #bwApHud[hidden] { display: none !important; }
      .bw-ap-btn {
        height: 28px; padding: 0 11px; border-radius: 8px; font-size: 12px; font-weight: 600;
        border: 1px solid rgba(148, 163, 184, 0.32); background: rgba(255, 255, 255, 0.08);
        color: #f8fafc; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
      }
      .bw-ap-btn:hover { background: rgba(255, 255, 255, 0.16); }
      .bw-ap-btn.emerald { background: #10b981; border-color: #10b981; color: #fff; }
      .bw-ap-btn.emerald:hover { background: #059669; }
      .bw-ap-btn.danger { background: rgba(239, 68, 68, 0.2); border-color: rgba(248, 113, 113, 0.45); color: #fecaca; }
      .bw-ap-btn.indigo { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    `;
    document.head.appendChild(style);

    root = document.createElement("div");
    root.id = "bwAutopilotRoot";
    root.innerHTML = `
      <div id="bwApRing"></div>
      <div id="bwApRipple"></div>
      <div id="bwApCursor">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style="filter:drop-shadow(0 4px 8px rgba(15,23,42,.35));">
          <path d="M4 3L10.8 20.4L13.5 13.5L20.4 10.8L4 3Z" fill="#4f46e5" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
        </svg>
        <span id="bwApCursorLabel">🤖 Bot 替身操作中</span>
      </div>
      <div id="bwApHud" hidden></div>
    `;
    document.body.appendChild(root);
  }
  return {
    root,
    cursor: document.getElementById("bwApCursor")!,
    cursorLabel: document.getElementById("bwApCursorLabel")!,
    ring: document.getElementById("bwApRing")!,
    ripple: document.getElementById("bwApRipple")!,
    hud: document.getElementById("bwApHud")!
  };
}

function hideVisualPointers(): void {
  const cursor = document.getElementById("bwApCursor");
  const ring = document.getElementById("bwApRing");
  if (cursor) cursor.style.opacity = "0";
  if (ring) ring.style.opacity = "0";
}

function updateHud(state: {
  botName: string;
  title: string;
  stepIdx: number;
  total: number;
  stepText: string;
  status: "running" | "paused" | "l3_confirm" | "done" | "aborted";
  l3Warning?: string;
}): void {
  const { hud } = ensureOverlay();
  hud.hidden = false;
  hud.style.display = "flex";
  const pct = state.total > 0 ? Math.min(100, Math.round(((state.status === "done" ? state.total : state.stepIdx) / state.total) * 100)) : 0;
  const badgeColor =
    state.status === "done"
      ? "#10b981"
      : state.status === "l3_confirm"
        ? "#f59e0b"
        : state.status === "aborted"
          ? "#ef4444"
          : "#6366f1";

  hud.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <span style="width:9px;height:9px;border-radius:999px;background:${badgeColor};box-shadow:0 0 10px ${badgeColor};flex-shrink:0;"></span>
        <strong style="font-size:13px;white-space:nowrap;">🤖 ${state.botName}</strong>
        <span style="font-size:11.5px;color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${state.title}</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
        <span style="font-size:11.5px;font-weight:700;color:#a5b4fc;">${Math.min(state.stepIdx + (state.status === "done" ? 0 : 1), state.total)} / ${state.total}</span>
        <button type="button" id="bwApDismissX" title="关闭悬浮条" style="width:22px;height:22px;border-radius:6px;border:1px solid rgba(148,163,184,0.3);background:rgba(255,255,255,0.08);color:#cbd5e1;cursor:pointer;font-size:12px;line-height:1;display:inline-flex;align-items:center;justify-content:center;">✕</button>
      </div>
    </div>
    <div style="font-size:12.5px;color:#e2e8f0;line-height:1.45;">${state.stepText}</div>
    ${
      state.status === "l3_confirm"
        ? `<div style="padding:7px 10px;border-radius:8px;background:rgba(245,158,11,0.16);border:1px solid rgba(251,191,36,0.4);font-size:12px;color:#fde68a;">
            ⚠️ L3 安全拦截：${state.l3Warning || "此操作涉及外发或写入，请确认是否由 Bot 代点该按钮"}
          </div>`
        : ""
    }
    <div style="height:4px;border-radius:999px;background:rgba(148,163,184,0.22);overflow:hidden;">
      <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#6366f1,#10b981);transition:width 0.3s ease;"></div>
    </div>
    <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;">
      ${
        state.status === "l3_confirm"
          ? `<button type="button" class="bw-ap-btn emerald" id="bwApL3Confirm">✅ 确认代点</button>
             <button type="button" class="bw-ap-btn" id="bwApL3Skip">⏭ 跳过此步</button>
             <button type="button" class="bw-ap-btn danger" id="bwApAbortBtn">⏹ 停止接管</button>`
          : state.status === "running" || state.status === "paused"
            ? `<button type="button" class="bw-ap-btn" id="bwApPauseBtn">${paused ? "▶ 继续执行" : "⏸ 暂停"}</button>
               <button type="button" class="bw-ap-btn danger" id="bwApAbortBtn">⏹ 立即接管</button>`
            : `<button type="button" class="bw-ap-btn indigo" id="bwApBackBotsBtn">↩ 返回 Bot 军团</button>
               <button type="button" class="bw-ap-btn" id="bwApCloseHudBtn">留在当前页</button>`
      }
    </div>
  `;

  document.getElementById("bwApPauseBtn")?.addEventListener("click", () => {
    paused = !paused;
    updateHud({ ...state, status: paused ? "paused" : "running" });
  });
  document.getElementById("bwApAbortBtn")?.addEventListener("click", () => {
    stopUiAutopilot();
  });
  document.getElementById("bwApL3Confirm")?.addEventListener("click", () => {
    l3DecisionResolver?.("confirm");
    l3DecisionResolver = null;
  });
  document.getElementById("bwApL3Skip")?.addEventListener("click", () => {
    l3DecisionResolver?.("skip");
    l3DecisionResolver = null;
  });
  const dismissHud = () => {
    if (running) stopUiAutopilot();
    hud.hidden = true;
    hud.style.display = "none";
  };
  document.getElementById("bwApDismissX")?.addEventListener("click", dismissHud);
  document.getElementById("bwApBackBotsBtn")?.addEventListener("click", () => {
    dismissHud();
    const navBtn = document.querySelector<HTMLButtonElement>('.sidebar button[data-view="bot-workforce"]');
    if (navBtn) navBtn.click();
  });
  document.getElementById("bwApCloseHudBtn")?.addEventListener("click", dismissHud);
}

async function moveCursorTo(el: HTMLElement, label: string, highlightOnly = false): Promise<void> {
  const { cursor, cursorLabel, ring, ripple } = ensureOverlay();
  el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  await sleep(180);
  const rect = el.getBoundingClientRect();
  const cx = Math.max(16, Math.min(window.innerWidth - 24, rect.left + rect.width / 2));
  const cy = Math.max(16, Math.min(window.innerHeight - 24, rect.top + rect.height / 2));

  cursorLabel.textContent = label;
  cursor.style.opacity = "1";
  cursor.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;

  ring.style.opacity = "1";
  ring.style.left = `${Math.max(4, rect.left - 4)}px`;
  ring.style.top = `${Math.max(4, rect.top - 4)}px`;
  ring.style.width = `${rect.width + 8}px`;
  ring.style.height = `${rect.height + 8}px`;

  await sleep(540);
  if (!highlightOnly) {
    ripple.style.left = `${cx}px`;
    ripple.style.top = `${cy}px`;
    ripple.classList.remove("pop");
    void ripple.offsetWidth;
    ripple.classList.add("pop");
  }
}

function getActiveScope(): HTMLElement {
  // 优先查找当前打开的弹窗/抽屉，再查找当前激活的 CRM 视图
  const openModals = Array.from(
    document.querySelectorAll<HTMLElement>('.modal-backdrop:not([hidden]), .modal:not([hidden]), [role="dialog"]:not([hidden]), .drawer.open, .drawer.active')
  ).filter((m) => !m.closest("#bwAutopilotRoot") && !m.closest("#bot-workforce") && isVisible(m));
  if (openModals.length) return openModals[openModals.length - 1];

  const activeView = document.querySelector<HTMLElement>(".view.active");
  if (activeView && isVisible(activeView)) return activeView;
  return document.body;
}

function findInputElement(target: string): HTMLInputElement | HTMLTextAreaElement | null {
  const scope = getActiveScope();
  if (/^[#.\[]/.test(target)) {
    const direct = scope.querySelector<HTMLInputElement | HTMLTextAreaElement>(target) || document.querySelector<HTMLInputElement | HTMLTextAreaElement>(target);
    if (direct && isVisible(direct)) return direct;
  }
  const tokens = target
    .split("|")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const inputs = Array.from(scope.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")).filter(
    (el) => isVisible(el) && !el.disabled && !el.readOnly && !["checkbox", "radio", "hidden", "file", "submit", "button"].includes(el.type)
  );
  for (const tok of tokens) {
    const matched = inputs.find((el) => {
      const ph = (el.placeholder || "").toLowerCase();
      const aria = (el.getAttribute("aria-label") || "").toLowerCase();
      const name = (el.name || el.id || "").toLowerCase();
      const labelEl = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : el.closest("label") || el.parentElement?.querySelector("label");
      const labelTxt = (labelEl?.textContent || "").toLowerCase();
      return ph.includes(tok) || aria.includes(tok) || name.includes(tok) || labelTxt.includes(tok);
    });
    if (matched) return matched;
  }
  if (tokens.includes("search") || tokens.includes("搜索")) {
    const searchLike = inputs.find((el) => el.type === "search" || /搜索|search|filter|关键词|查找|公司|姓名|号码/i.test(el.placeholder || el.id || ""));
    if (searchLike) return searchLike;
    return inputs[0] || null;
  }
  return inputs[0] || null;
}

function findClickableElement(target: string): HTMLElement | null {
  const scope = getActiveScope();
  if (/^[#.\[]/.test(target)) {
    const direct = scope.querySelector<HTMLElement>(target) || document.querySelector<HTMLElement>(target);
    if (direct && isVisible(direct)) return direct;
  }
  const tokens = target
    .split("|")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  // 1. 先找明确按钮/链接/tab
  const buttons = Array.from(scope.querySelectorAll<HTMLElement>('button, a, [role="button"], .tab, .btn')).filter(isVisible);
  for (const tok of tokens) {
    const exact = buttons.find((el) => (el.textContent || "").trim().toLowerCase() === tok);
    if (exact) return exact;
    const partial = buttons.find((el) => (el.textContent || el.title || el.getAttribute("aria-label") || "").toLowerCase().includes(tok));
    if (partial) return partial;
  }

  // 2. 再找列表行 / 会话卡片 / 表格单元格（用于点开某条客户、线索、商机、订单、会话）
  const rows = Array.from(
    scope.querySelectorAll<HTMLElement>('tbody tr, [data-customer-id], [data-lead-id], [data-deal-id], [data-order-id], .wa-chat-item, .list-item, .card')
  ).filter(isVisible);
  for (const tok of tokens) {
    const row = rows.find((el) => (el.textContent || "").toLowerCase().includes(tok));
    if (row) {
      const innerBtn = row.querySelector<HTMLElement>("button, a");
      return innerBtn && isVisible(innerBtn) ? innerBtn : row;
    }
  }
  return null;
}

function findSelectElement(target: string): HTMLSelectElement | null {
  const scope = getActiveScope();
  const selects = Array.from(scope.querySelectorAll<HTMLSelectElement>("select")).filter(isVisible);
  if (/^[#.\[]/.test(target)) {
    const direct = scope.querySelector<HTMLSelectElement>(target);
    if (direct && isVisible(direct)) return direct;
  }
  const tok = target.toLowerCase();
  return (
    selects.find((s) => {
      const labelTxt = (s.parentElement?.querySelector("label")?.textContent || s.getAttribute("aria-label") || s.id || "").toLowerCase();
      return labelTxt.includes(tok);
    }) ||
    selects[0] ||
    null
  );
}

async function typeIntoInput(el: HTMLInputElement | HTMLTextAreaElement, text: string): Promise<void> {
  el.focus();
  el.value = "";
  el.dispatchEvent(new Event("input", { bubbles: true }));
  for (const ch of text) {
    if (aborted) return;
    await waitIfPaused();
    el.value += ch;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(22);
  }
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
  el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
}

async function waitForElement<T>(finder: () => T | null, timeoutMs = 2200): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !aborted) {
    const found = finder();
    if (found) return found;
    await sleep(140);
  }
  return finder();
}

function countVisibleDataRows(): number {
  const scope = getActiveScope();
  return Array.from(scope.querySelectorAll<HTMLElement>("tbody tr, .wa-chat-item, [data-customer-id], [data-lead-id]")).filter(isVisible).length;
}

export function discoverLiveUiViews(): Array<{ view: string; title: string }> {
  const seen = new Set<string>();
  const list: Array<{ view: string; title: string }> = [];
  document.querySelectorAll<HTMLButtonElement>(".sidebar button[data-view]").forEach((btn) => {
    const view = btn.dataset.view || "";
    const title = (btn.getAttribute("title") || btn.textContent || view).trim();
    if (!view || seen.has(view)) return;
    seen.add(view);
    list.push({ view, title });
  });
  return list;
}

export function stopUiAutopilot(): void {
  aborted = true;
  paused = false;
  running = false;
  if (l3DecisionResolver) {
    l3DecisionResolver("abort");
    l3DecisionResolver = null;
  }
  hideVisualPointers();
  const hud = document.getElementById("bwApHud");
  if (hud) {
    hud.hidden = true;
    hud.style.display = "none";
  }
}

export async function runUiAutopilot(plan: UiAutomationPlan): Promise<UiAutopilotResult> {
  if (running) stopUiAutopilot();
  if (autoHideTimer) {
    window.clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
  running = true;
  aborted = false;
  paused = false;
  const logs: string[] = [];
  let completed = 0;

  ensureOverlay();

  for (let i = 0; i < plan.steps.length; i++) {
    if (aborted) break;
    await waitIfPaused();
    const step = plan.steps[i];
    updateHud({
      botName: plan.botName,
      title: plan.title,
      stepIdx: i,
      total: plan.steps.length,
      stepText: step.description,
      status: "running"
    });

    if (step.action === "wait") {
      await sleep(Number(step.value || 600));
      completed++;
      logs.push(`✓ ${step.description}`);
      continue;
    }

    if (step.action === "navigate") {
      const navBtn = document.querySelector<HTMLButtonElement>(`.sidebar button[data-view="${CSS.escape(step.target)}"]`);
      if (navBtn) {
        const details = navBtn.closest("details");
        if (details && !details.open) details.open = true;
        await moveCursorTo(navBtn, `🤖 点击导航 · ${navBtn.title || step.target}`);
        if (aborted) break;
        navBtn.click();
        await sleep(550);
        completed++;
        logs.push(`✓ 已切换至界面：${navBtn.title || step.target}`);
      } else {
        logs.push(`⚠ 未找到导航按钮：${step.target}`);
      }
      continue;
    }

    if (step.action === "fill") {
      const input = await waitForElement(() => findInputElement(step.target));
      if (input) {
        await moveCursorTo(input, `🤖 输入内容 · ${(step.value || "").slice(0, 14)}`);
        if (aborted) break;
        await typeIntoInput(input, step.value || "");
        await sleep(420);
        const hitRows = countVisibleDataRows();
        completed++;
        const suffix = hitRows > 0 ? `（实时匹配 ${hitRows} 条记录）` : "";
        logs.push(`✓ 已输入「${step.value || ""}」${suffix}`);
        if (suffix) {
          updateHud({
            botName: plan.botName,
            title: plan.title,
            stepIdx: i,
            total: plan.steps.length,
            stepText: `${step.description} → ${suffix}`,
            status: "running"
          });
        }
      } else {
        logs.push(`⚠ 当前页未找到输入框：${step.target}`);
      }
      continue;
    }

    if (step.action === "select") {
      const sel = await waitForElement(() => findSelectElement(step.target));
      if (sel) {
        await moveCursorTo(sel, `🤖 选择下拉项 · ${step.value || ""}`);
        if (aborted) break;
        // 某些级联下拉框（如 选客户 → 加载商机）需要短等选项加载完成
        const targetVal = (step.value || "").toLowerCase();
        const findOpt = () =>
          Array.from(sel.options).find(
            (o) => o.value === step.value || o.value.toLowerCase() === targetVal || o.text.toLowerCase().includes(targetVal)
          );
        let opt = findOpt();
        if (!opt) {
          for (let tries = 0; tries < 8 && !opt && !aborted; tries++) {
            await sleep(150);
            opt = findOpt();
          }
        }
        if (opt) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
        await sleep(420);
        completed++;
        logs.push(`✓ 已选择「${opt?.text || step.value || ""}」`);
      } else {
        logs.push(`⚠ 未找到下拉框：${step.target}`);
      }
      continue;
    }

    if (step.action === "click") {
      const el = await waitForElement(() => findClickableElement(step.target));
      if (el) {
        // 权限松绑：除“删除 / 清空 / 正式外发”等高危按钮外，其它界面点击/编辑/导出全部自动执行，不卡死
        const isL3 = step.riskLevel === "L3" || /(删除|清空|彻底移除|确认发送|正式外发|发送 whatsapp)/i.test(el.textContent || "");
        await moveCursorTo(el, isL3 ? "⚠️ L3 高危按钮 · 等待确认" : `🤖 点击 · ${(el.textContent || step.target).trim().slice(0, 12)}`, isL3);
        if (aborted) break;
        if (isL3) {
          updateHud({
            botName: plan.botName,
            title: plan.title,
            stepIdx: i,
            total: plan.steps.length,
            stepText: step.description,
            status: "l3_confirm",
            l3Warning: `即将点击「${(el.textContent || step.target).trim().slice(0, 20)}」，请确认是否代点`
          });
          const decision = await new Promise<"confirm" | "skip" | "abort">((resolve) => {
            l3DecisionResolver = resolve;
          });
          if (decision === "abort") break;
          if (decision === "skip") {
            logs.push(`⏭ 老板跳过高危点击：${step.description}`);
            completed++;
            continue;
          }
        }
        el.click();
        await sleep(480);
        completed++;
        logs.push(`✓ 已点击「${(el.textContent || step.target).trim().slice(0, 20)}」`);
      } else {
        logs.push(`⚠ 未找到可点击元素：${step.target}`);
      }
      continue;
    }

    if (step.action === "highlight") {
      const el = (await waitForElement(() => findClickableElement(step.target), 800)) || getActiveScope();
      if (el) {
        await moveCursorTo(el, `✨ ${step.description.slice(0, 18)}`, true);
        await sleep(750);
        completed++;
        logs.push(`✓ 已定位高亮：${step.description}`);
      }
      continue;
    }

    if (step.action === "scroll") {
      const scope = getActiveScope();
      scope.scrollBy({ top: Number(step.value || 320), behavior: "smooth" });
      await sleep(360);
      completed++;
      logs.push(`✓ 已滚动页面`);
    }
  }

  running = false;
  hideVisualPointers();
  if (!aborted) {
    updateHud({
      botName: plan.botName,
      title: plan.title,
      stepIdx: plan.steps.length,
      total: plan.steps.length,
      stepText: `✅ 界面替身操作已完成（${completed}/${plan.steps.length} 步），你可以继续在当前页查看或返回 Bot 军团`,
      status: "done"
    });
    autoHideTimer = window.setTimeout(() => {
      const hud = document.getElementById("bwApHud");
      if (hud && !running) hud.hidden = true;
    }, 15000);
  }

  return {
    completedSteps: completed,
    totalSteps: plan.steps.length,
    stopped: aborted,
    logs
  };
}
