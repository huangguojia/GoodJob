/**
 * toast、弹窗、确认框、按钮状态、api() 请求封装。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { closeModal, modalCloseOnBackdrop, state } from "../prototype-api";
import { cookieValue, escapeHtml, qs, storage } from "./shared";

/**
 * 保证 toast 容器与通用弹窗骨架存在。
 *
 * 原先放在 agent.ts 里，导致 ui.ts（基础层）反向依赖视图模块 agent.ts，
 * 使 agent 无法分包。这里只用到 closeModal 与否决背景关闭的开关，属于 UI 层职责，移回来。
 */
export function ensureUiLayer() {
  if (!qs(".toast-stack")) {
    document.body.insertAdjacentHTML("beforeend", `<div class="toast-stack" aria-live="polite"></div>`);
  }
  if (!qs("#appModal")) {
    document.body.insertAdjacentHTML("beforeend", `
      <div class="modal-backdrop" id="appModal" role="dialog" aria-modal="true">
        <div class="modal">
          <div class="modal-head"><div class="modal-heading"><span class="modal-heading-mark" aria-hidden="true"></span><div><h2 id="modalTitle">操作</h2><p id="modalDescription">填写信息后保存，随时可以关闭此窗口</p></div></div><button class="btn icon-only modal-close" data-modal-close title="关闭" aria-label="关闭弹窗">×</button></div>
          <div class="modal-body" id="modalBody"></div>
          <div class="modal-foot" id="modalFoot"></div>
        </div>
      </div>
    `);
    qs("[data-modal-close]")?.addEventListener("click", closeModal);
    qs<HTMLElement>("#appModal")?.addEventListener("mousedown", (event) => {
      if (modalCloseOnBackdrop && event.target === event.currentTarget) closeModal();
    });
  }
}

export function toast(
  message: string,
  type: "ok" | "error" | "success" | "warn" | "info" = "ok"
) {
  ensureUiLayer();
  const stack = qs<HTMLElement>(".toast-stack")!;
  const item = document.createElement("div");
  const normalizedType = type === "ok" ? "success" : type === "warn" ? "warning" : type;
  const labels: Record<string, string> = { success: "已完成", error: "需要处理", warning: "请留意", info: "提示" };
  const icons: Record<string, string> = { success: "✓", error: "!", warning: "!", info: "i" };
  item.className = `toast toast-${normalizedType}`;
  item.setAttribute("role", normalizedType === "error" ? "alert" : "status");
  item.innerHTML = `<span class="toast-icon" aria-hidden="true">${icons[normalizedType] || "i"}</span><span class="toast-copy"><b>${labels[normalizedType] || "提示"}</b><span>${escapeHtml(message)}</span></span><button class="toast-dismiss" type="button" aria-label="关闭提示">×</button>`;
  item.querySelector<HTMLButtonElement>(".toast-dismiss")?.addEventListener("click", () => item.remove());
  stack.appendChild(item);
  window.setTimeout(() => { item.classList.add("is-leaving"); window.setTimeout(() => item.remove(), 180); }, normalizedType === "error" ? 5200 : 3400);
}

export interface ModalOptions {
  closeOnBackdrop?: boolean;
  /** 额外挂到 .modal 上的类名（用于加宽等单一变体）；openModal 每次会先清掉已知变体类 */
  modalClass?: string;
  /** 抬头副标题。默认那句「填写信息后保存」对选择器类弹窗是错的，这类必须自己给。 */
  description?: string;
}

export interface ConfirmActionOptions {
  title: string;
  message: string;
  /** 弹窗头部副标题；不传则沿用「填写信息后保存」这类通用文案 */
  description?: string;
  consequences?: string[];
  detail?: string;
  detailLabel?: string;
  confirmLabel?: string;
  tone?: "danger" | "warning" | "normal";
  verificationText?: string;
}

export function setButtonPending(button: HTMLButtonElement | null, pending: boolean, idleLabel: string, pendingLabel: string) {
  if (!button) return;
  button.disabled = pending;
  button.classList.toggle("is-loading", pending);
  if (pending) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
  button.textContent = pending ? pendingLabel : idleLabel;
}

/**
 * 哪些请求「换条算力重试」是安全的。
 *
 * 除了名字里带 send/deliver/publish 的接口，还有一类虽然叫 tasks，但一提交就会被调度器真发出去
 * （线索触达 /api/lead-touch/tasks 建完任务 5 秒内发邮件）。这类也只能「设为首选」，不能让用户点重试。
 */
const NON_RETRYABLE_PATH = /\/(send|deliver|publish|dispatch)([\/?-]|$)|\/lead-touch\/tasks([\/?#]|$)|\/tasks?\/[^/]+\/(start|run|send|deliver|dispatch)([\/?#]|$)/u;

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const csrfToken = cookieValue("gj_csrf");
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      ...(!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken ? { "x-csrf-token": csrfToken } : {}),
      ...(init.headers || {})
    }
  });
  // 主算力失败：后端不自动换，带回报告头，弹窗让人确认切换（选中后带 x-gj-compute 重试本次请求）
  const computeIssue = response.headers.get("x-gj-compute-issue");
  if (computeIssue) {
    const { decodeComputeIssue, promptComputeSwitch } = await import("./compute-switch");
    const issue = decodeComputeIssue(computeIssue);
    if (issue) {
      const retryable = !NON_RETRYABLE_PATH.test(path);
      const picked = await promptComputeSwitch(issue, { retryable });
      if (picked && retryable) {
        return api<T>(path, { ...init, headers: { ...((init.headers as Record<string, string>) || {}), "x-gj-compute": picked } });
      }
    }
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: "请求失败" }));
    if (response.status === 401 && path !== "/api/auth/login") {
      localStorage.removeItem(storage.user);
      state.user = null;
      document.body.classList.remove("is-authenticated");
    }
    // 把机器码带出去：内测到期（TEAM_EXPIRED）要跳到期页而不是弹「密码错误」
    const error = new Error(body.message || "请求失败") as Error & { code?: string; status?: number; retryAfter?: number; body?: unknown };
    error.code = body.code;
    // 失败响应里也可能带着要用的数据（例：名片识别失败时照片已存好，返回 imageId）
    error.body = body;
    error.status = response.status;
    if (body.retryAfter) error.retryAfter = Number(body.retryAfter);
    throw error;
  }
  return response.json() as Promise<T>;
}
