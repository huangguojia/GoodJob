/**
 * 算力切换确认弹窗。
 * 后端在主算力失败时不自动换，只在响应头里带 X-GJ-Compute-Issue；这里让人选一条算力再重试。
 */
import { api, toast } from "./ui";

export interface ComputeOption {
  id: string;
  name: string;
  provider: string;
  model: string;
  protocol: string;
  preferred: boolean;
  lastTestStatus: string;
  capabilities: { vision: boolean; webSearch: boolean; webSearchUnknown: boolean; tools: boolean };
  health: { status: "ok" | "failing" | "degraded" | "idle"; successRate: number | null; lastError: string };
}

export interface ComputeIssue {
  feature: string;
  method: string;
  failed: Array<{ configId: string; label: string; model: string; reason: string }>;
  options: ComputeOption[];
}

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"\x27]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "\x27": "&#39;" }[ch]!));

export function decodeComputeIssue(header: string): ComputeIssue | null {
  try {
    const bytes = Uint8Array.from(atob(header), (ch) => ch.charCodeAt(0));
    const issue = JSON.parse(new TextDecoder().decode(bytes)) as ComputeIssue;
    return Array.isArray(issue?.failed) && Array.isArray(issue.options) ? issue : null;
  } catch {
    return null;
  }
}

export function healthText(health: ComputeOption["health"], lastTestStatus = "") {
  if (health.status === "ok") return { cls: "is-ok", text: health.successRate === null ? "正常" : `正常 · ${health.successRate}%` };
  if (health.status === "degraded") return { cls: "is-warn", text: `偶有失败 · ${health.successRate ?? 0}%` };
  if (health.status === "failing") return { cls: "is-bad", text: "最近失败" };
  if (lastTestStatus === "passed") return { cls: "is-ok", text: "测试通过" };
  if (lastTestStatus === "failed") return { cls: "is-bad", text: "测试未通过" };
  return { cls: "is-idle", text: "暂无记录" };
}

export function capabilityTags(option: Pick<ComputeOption, "protocol" | "capabilities">) {
  const protocol = option.protocol === "anthropic" ? "Anthropic" : option.protocol === "gemini" ? "Gemini" : "OpenAI 兼容";
  const tags = [`<span class="gjcs-tag">${protocol}</span>`];
  if (option.capabilities.vision) tags.push(`<span class="gjcs-tag is-on">识图</span>`);
  if (option.capabilities.webSearch) tags.push(`<span class="gjcs-tag is-on">联网搜索</span>`);
  if (option.capabilities.tools) tags.push(`<span class="gjcs-tag">工具调用</span>`);
  return tags.join("");
}

let styleReady = false;
function ensureStyle() {
  if (styleReady) return;
  styleReady = true;
  const style = document.createElement("style");
  style.id = "gjComputeSwitchStyle";
  style.textContent = `
  .gjcs-backdrop{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(15,20,28,.42);backdrop-filter:blur(3px);animation:gjcsFade .16s ease-out;}
  .gjcs-card{width:min(560px,100%);max-height:calc(100vh - 40px);display:flex;flex-direction:column;background:var(--surface,#fff);border-radius:16px;box-shadow:0 24px 64px rgba(15,23,42,.24),0 0 0 1px rgba(15,23,42,.06);overflow:hidden;animation:gjcsRise .22s cubic-bezier(.16,1,.3,1);}
  .gjcs-head{display:flex;gap:14px;padding:22px 22px 14px;align-items:flex-start;}
  .gjcs-icon{flex:none;width:42px;height:42px;border-radius:12px;display:grid;place-items:center;background:var(--amber-tint,#fbf1dc);color:var(--amber,#b45309);}
  .gjcs-icon svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;}
  .gjcs-eyebrow{margin:0 0 3px;font-size:12px;font-weight:600;color:var(--amber,#b45309);letter-spacing:.02em;}
  .gjcs-title{margin:0;font-size:17px;font-weight:700;color:var(--ink,#12161c);}
  .gjcs-sub{margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--muted,#6b7380);}
  .gjcs-close{margin-left:auto;flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--muted,#6b7380);cursor:pointer;font-size:18px;line-height:1;}
  .gjcs-close:hover{background:var(--surface-2,#f5f6f8);color:var(--ink,#12161c);}
  .gjcs-body{padding:0 22px 6px;overflow:auto;}
  .gjcs-fail{display:flex;gap:10px;padding:11px 13px;border-radius:11px;background:var(--rose-tint,#fdeceb);border:1px solid rgba(190,18,60,.14);margin-bottom:8px;}
  .gjcs-fail i{flex:none;width:8px;height:8px;border-radius:50%;background:var(--rose,#be123c);margin-top:6px;box-shadow:0 0 0 3px rgba(190,18,60,.14);}
  .gjcs-fail b{font-size:13px;color:var(--ink,#12161c);}
  .gjcs-fail code{margin-left:6px;font-size:11.5px;color:var(--muted,#6b7380);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}
  .gjcs-fail p{margin:3px 0 0;font-size:12px;line-height:1.55;color:#8a1f33;word-break:break-word;}
  .gjcs-label{margin:16px 0 8px;font-size:12px;font-weight:600;color:var(--muted,#6b7380);letter-spacing:.04em;}
  .gjcs-opts{display:flex;flex-direction:column;gap:8px;}
  .gjcs-opt{position:relative;display:flex;align-items:center;gap:12px;padding:12px 14px;border:1.5px solid var(--line,#e3e6eb);border-radius:12px;cursor:pointer;transition:border-color .14s,background .14s,box-shadow .14s;}
  .gjcs-opt:hover{border-color:#cfd4db;background:var(--surface-2,#f5f6f8);}
  .gjcs-opt input{position:absolute;opacity:0;pointer-events:none;}
  .gjcs-radio{flex:none;width:18px;height:18px;border-radius:50%;border:2px solid #c3c9d2;display:grid;place-items:center;transition:.14s;}
  .gjcs-radio::after{content:"";width:8px;height:8px;border-radius:50%;background:#fff;transform:scale(0);transition:transform .14s;}
  .gjcs-opt:has(input:checked){border-color:var(--brand,#be123c);background:var(--brand-tint,#fdecee);box-shadow:0 0 0 3px var(--brand-ring,rgba(190,18,60,.12));}
  .gjcs-opt:has(input:checked) .gjcs-radio{border-color:var(--brand,#be123c);background:var(--brand,#be123c);}
  .gjcs-opt:has(input:checked) .gjcs-radio::after{transform:scale(1);}
  .gjcs-opt-main{min-width:0;flex:1;}
  .gjcs-opt-name{display:flex;align-items:center;gap:6px;font-size:13.5px;font-weight:600;color:var(--ink,#12161c);}
  .gjcs-opt-name em{font-style:normal;font-size:10.5px;font-weight:700;padding:1px 6px;border-radius:999px;background:var(--brand,#be123c);color:#fff;}
  .gjcs-opt-model{display:block;margin-top:2px;font-size:11.5px;color:var(--muted,#6b7380);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .gjcs-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px;}
  .gjcs-tag{font-size:10.5px;padding:1px 7px;border-radius:999px;background:var(--surface-3,#eaecef);color:var(--text,#333a43);}
  .gjcs-tag.is-on{background:#e6f4f7;color:var(--aqua,#0e7490);}
  .gjcs-health{flex:none;font-size:11px;font-weight:600;padding:3px 9px;border-radius:999px;white-space:nowrap;}
  .gjcs-health.is-ok{background:var(--green-tint,#e7f6ee);color:var(--green,#15803d);}
  .gjcs-health.is-warn{background:var(--amber-tint,#fbf1dc);color:var(--amber,#b45309);}
  .gjcs-health.is-bad{background:var(--rose-tint,#fdeceb);color:var(--rose,#be123c);}
  .gjcs-health.is-idle{background:var(--surface-2,#f5f6f8);color:var(--muted,#6b7380);}
  .gjcs-empty{padding:18px;border:1.5px dashed var(--line,#e3e6eb);border-radius:12px;text-align:center;font-size:13px;color:var(--muted,#6b7380);line-height:1.6;}
  .gjcs-remember{display:flex;align-items:center;gap:8px;margin:14px 0 4px;font-size:12.5px;color:var(--text,#333a43);cursor:pointer;user-select:none;}
  .gjcs-remember input{width:15px;height:15px;accent-color:var(--brand,#be123c);}
  .gjcs-foot{display:flex;align-items:center;gap:8px;padding:14px 22px 18px;border-top:1px solid var(--line-soft,#eff1f4);margin-top:12px;}
  .gjcs-link{border:0;background:transparent;padding:0;font-size:12.5px;font-weight:600;color:var(--brand,#be123c);cursor:pointer;}
  .gjcs-link:hover{text-decoration:underline;}
  .gjcs-spacer{flex:1;}
  .gjcs-btn{height:36px;padding:0 16px;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer;transition:.14s;}
  .gjcs-ghost{border:1px solid var(--line,#e3e6eb);background:var(--surface,#fff);color:var(--text,#333a43);}
  .gjcs-ghost:hover{border-color:#cfd4db;background:var(--surface-2,#f5f6f8);}
  .gjcs-primary{border:1px solid var(--brand,#be123c);background:var(--brand,#be123c);color:#fff;box-shadow:0 4px 12px rgba(190,18,60,.22);}
  .gjcs-primary:hover{background:var(--brand-strong,#9f1239);}
  .gjcs-primary:disabled{opacity:.45;cursor:not-allowed;box-shadow:none;}
  @keyframes gjcsFade{from{opacity:0}to{opacity:1}}
  @keyframes gjcsRise{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
  @media (max-width:560px){.gjcs-head{padding:18px 16px 12px}.gjcs-body{padding:0 16px 6px}.gjcs-foot{padding:12px 16px 16px;flex-wrap:wrap}.gjcs-link{width:100%;text-align:left;margin-bottom:4px}}
  @media (prefers-reduced-motion:reduce){.gjcs-backdrop,.gjcs-card{animation:none}}
  `;
  document.head.appendChild(style);
}

let pending: Promise<string | null> | null = null;

/** 同一时刻只弹一个；并发失败的请求共用同一次选择 */
export function promptComputeSwitch(issue: ComputeIssue, options: { retryable: boolean }): Promise<string | null> {
  if (pending) return pending;
  pending = showDialog(issue, options).finally(() => { pending = null; });
  return pending;
}

function showDialog(issue: ComputeIssue, options: { retryable: boolean }): Promise<string | null> {
  ensureStyle();
  return new Promise((resolve) => {
    const failedText = issue.failed.map((item) => `
      <div class="gjcs-fail"><i></i><div><b>${esc(item.label)}</b><code>${esc(item.model)}</code><p>${esc(item.reason || "调用失败")}</p></div></div>`).join("");
    const optionsHtml = issue.options.length
      ? `<div class="gjcs-opts" role="radiogroup">${issue.options.map((opt, index) => {
          const health = healthText(opt.health, opt.lastTestStatus);
          return `<label class="gjcs-opt"><input type="radio" name="gjcsPick" value="${esc(opt.id)}" ${index === 0 ? "checked" : ""}>
            <span class="gjcs-radio"></span>
            <span class="gjcs-opt-main"><span class="gjcs-opt-name">${esc(opt.name)}${opt.preferred ? "<em>首选</em>" : ""}</span>
              <span class="gjcs-opt-model">${esc(opt.provider)} · ${esc(opt.model)}</span>
              <span class="gjcs-tags">${capabilityTags(opt)}</span></span>
            <span class="gjcs-health ${health.cls}">${health.text}</span></label>`;
        }).join("")}</div>`
      : `<div class="gjcs-empty">没有其他可用的算力。<br>到「AI 配置」里再添加一条模型（并填写 API Key），以后就能在这里切换。</div>`;
    const primaryLabel = options.retryable ? "切换并重试" : "设为首选";
    const root = document.createElement("div");
    root.className = "gjcs-backdrop";
    root.innerHTML = `
      <div class="gjcs-card" role="dialog" aria-modal="true" aria-labelledby="gjcsTitle">
        <div class="gjcs-head">
          <span class="gjcs-icon"><svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/></svg></span>
          <div><p class="gjcs-eyebrow">${esc(issue.feature)} · 算力暂不可用</p>
            <h3 class="gjcs-title" id="gjcsTitle">要切换到其他算力吗？</h3>
            <p class="gjcs-sub">${options.retryable
              ? "系统没有自动切换。选一条算力后点「切换并重试」，本次操作会用它重新执行。"
              : "这个操作不会自动重做（避免重复发送）。可以把另一条算力设为首选，下次操作就会用它。"}</p></div>
          <button class="gjcs-close" type="button" aria-label="关闭">×</button>
        </div>
        <div class="gjcs-body">
          ${failedText}
          ${issue.options.length ? `<div class="gjcs-label">可切换的算力</div>` : ""}
          ${optionsHtml}
          ${issue.options.length && options.retryable ? `<label class="gjcs-remember"><input type="checkbox" id="gjcsRemember"> 以后优先使用这条算力（设为首选）</label>` : ""}
        </div>
        <div class="gjcs-foot">
          <button class="gjcs-link" type="button" data-act="center">查看算力中心 →</button>
          <span class="gjcs-spacer"></span>
          <button class="gjcs-btn gjcs-ghost" type="button" data-act="cancel">暂不切换</button>
          <button class="gjcs-btn gjcs-primary" type="button" data-act="ok" ${issue.options.length ? "" : "disabled"}>${primaryLabel}</button>
        </div>
      </div>`;
    const previousFocus = document.activeElement as HTMLElement | null;
    const finish = (value: string | null) => {
      document.removeEventListener("keydown", onKey, true);
      root.remove();
      previousFocus?.focus?.();
      resolve(value);
    };
    const picked = () => (root.querySelector<HTMLInputElement>("input[name=gjcsPick]:checked")?.value || "");
    const confirm = async () => {
      const id = picked();
      if (!id) return;
      const remember = !options.retryable || Boolean(root.querySelector<HTMLInputElement>("#gjcsRemember")?.checked);
      if (remember) {
        try {
          await api("/api/ai-compute/preferred", { method: "POST", body: JSON.stringify({ id }) });
          if (!options.retryable) toast("已设为首选算力，下次操作会使用它", "success");
        } catch (error) {
          toast(error instanceof Error ? error.message : "设置首选算力失败", "error");
        }
      }
      finish(options.retryable ? id : null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); finish(null); }
      if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); void confirm(); }
    };
    root.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      if (target === root || target.closest(".gjcs-close") || target.closest("[data-act=cancel]")) { finish(null); return; }
      if (target.closest("[data-act=ok]")) { void confirm(); return; }
      if (target.closest("[data-act=center]")) {
        finish(null);
        void import("../prototype-api").then((m) => m.activateNavView("ai-compute")).catch(() => undefined);
      }
    });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(root);
    root.querySelector<HTMLButtonElement>("[data-act=ok]:not(:disabled), [data-act=cancel]")?.focus();
  });
}
