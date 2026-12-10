/**
 * 待回评论 tab（原「自动回复」）
 *
 * 名字改掉的原因：这个功能真实的日常是"每天早上先扫码，再一条条确认"，
 * 叫「自动回复」会让人以为可以不看就群发出去。本期**不做全自动**：
 *
 *   规则命中 → 只出草稿 → dry-run 预演 → 人工确认 → 才 --yes 发送
 *
 * 三段式闸门里任何一步失败都不消耗当日日限（日限只数已发送）。
 */
import { escapeHtml } from "../../shared";
import { toast } from "../../ui";
import type { DouyinDraftItem, DouyinRuleItem } from "../api";
import { douyinApi } from "../api";
import { refreshNow } from "../monitor";
import type { SdyContext } from "../page";
import { ago, emptyState, sdyIcon, sectionTitle } from "../ui-kit";

interface ReplyState {
  rules: DouyinRuleItem[];
  drafts: DouyinDraftItem[];
  /** 草稿对应的评论原文：卡片上要显示"谁说了什么"，而不是内部 commentId */
  origins: Map<string, { authorName: string; text: string }>;
  selected: Set<string>;
  busy: string;
  showRuleForm: boolean;
}

const state: ReplyState = { rules: [], drafts: [], origins: new Map(), selected: new Set(), busy: "", showRuleForm: false };

export async function renderReply(page: HTMLElement, ctx: SdyContext): Promise<void> {
  try {
    const [rules, drafts] = await Promise.all([douyinApi.rules(), douyinApi.drafts()]);
    state.rules = rules.items;
    state.drafts = drafts.items;
    // 已不存在的草稿要从选中集合里剔除，否则批量确认会带一个 404 的 id
    const alive = new Set(state.drafts.map((draft) => draft.id));
    state.selected = new Set([...state.selected].filter((id) => alive.has(id)));
  } catch (error) {
    page.innerHTML = `<div class="sdy-page-inner"><p class="sdy-warn">${escapeHtml(error instanceof Error ? error.message : "读取失败")}</p></div>`;
    return;
  }
  // 评论原文单独取，取不到只影响卡片上那一行说明，不能因此让整页失败
  try {
    const comments = await douyinApi.comments({ limit: 200 });
    state.origins = new Map(comments.items.map((item) => [item.commentId, { authorName: item.authorName, text: item.text }]));
  } catch {
    state.origins = new Map();
  }

  const canReply = ctx.overview?.permissions.canReply ?? false;

  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("bolt")}</span>
        <div><h1>待回评论</h1><p>规则只出草稿；发送必须人工确认，失败不扣日限</p></div>
      </div>
      <div class="sdy-head-status">
        <button type="button" class="sdy-btn" data-sdy-action="generate" ${canReply ? "" : "disabled"}>${sdyIcon("bolt")}按规则出稿</button>
        <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="batch" ${canReply && state.selected.size ? "" : "disabled"}>
          批量确认（${state.selected.size}）
        </button>
      </div>
    </header>

    <div class="sdy-grid-2">
      <section class="sdy-card">
        ${sectionTitle("回复规则", `${state.rules.length} 条`, `<button type="button" class="sdy-link" data-sdy-action="toggle-rule-form">${state.showRuleForm ? "收起" : "新建规则"}</button>`)}
        ${state.showRuleForm ? ruleForm() : ""}
        ${state.rules.length ? `<ul class="sdy-rule-list">${state.rules.map(ruleRow).join("")}</ul>`
          : emptyState({ icon: "bolt", title: "还没有回复规则", hint: "规则决定哪些评论值得回、用什么话术回。没有规则就不会产生草稿。" })}
      </section>

      <section class="sdy-card">
        ${sectionTitle("草稿队列", state.drafts.length ? `${state.drafts.length} 条待处理` : "")}
        ${state.drafts.length
          ? `<div class="sdy-draft-list">${state.drafts.map(draftCard).join("")}</div>`
          : emptyState({ icon: "check", title: "没有待确认的草稿", hint: "点「按规则出稿」把命中的评论变成草稿；草稿不会自动发出。" })}
      </section>
    </div>

    <p class="sdy-footnote">
      日限按「已发送」计数：预演失败、发送失败都不占额度。同一条评论重复确认会返回 409，
      不会重复发出去。草稿文案来自规则模板，要改文案请改规则后重新出稿（被拒绝的草稿会生成下一版）。
    </p>
  </div>`;

  bind(page, ctx, canReply);
  void refreshNow();
}

function ruleRow(rule: DouyinRuleItem): string {
  const typeLabel: Record<string, string> = { keyword: "关键词", regex: "正则", ai_intent: "意图" };
  return `<li class="sdy-rule ${rule.enabled ? "" : "is-off"}">
    <div class="sdy-rule-main">
      <b>${escapeHtml(rule.name)}</b>
      <span class="sdy-chip sdy-chip-gray">${typeLabel[rule.matchType] || rule.matchType}</span>
      <span class="sdy-note">日限 ${rule.dailyLimit} 条${rule.lastRunAt ? ` · 上次出稿 ${ago(rule.lastRunAt)}` : ""}</span>
      <p class="sdy-rule-match">命中：${escapeHtml(rule.matchValue)}</p>
      <p class="sdy-rule-template">话术：${rule.template ? escapeHtml(rule.template) : "（未设置，出稿时会跳过这条规则）"}</p>
    </div>
    <div class="sdy-rule-actions">
      <button type="button" class="sdy-link" data-rule-toggle="${escapeHtml(rule.id)}" data-enabled="${rule.enabled ? "1" : "0"}">${rule.enabled ? "停用" : "启用"}</button>
      <button type="button" class="sdy-link sdy-danger" data-rule-delete="${escapeHtml(rule.id)}">删除</button>
    </div>
  </li>`;
}

function ruleForm(): string {
  return `<form class="sdy-rule-form" data-sdy-rule-form>
    <label>规则名<input name="name" maxlength="120" placeholder="例如：问价格" required /></label>
    <label>匹配方式
      <select name="matchType">
        <option value="keyword">关键词（逗号分隔）</option>
        <option value="regex">正则</option>
        <option value="ai_intent">意图（已打分购买/咨询）</option>
      </select>
    </label>
    <label>命中内容<input name="matchValue" maxlength="2000" placeholder="多少钱,价格,报价" required /></label>
    <label>回复话术（可用 {昵称}）<textarea name="template" rows="3" maxlength="2000" placeholder="{昵称} 您好，已私信您详细报价，注意查收～" required></textarea></label>
    <label>每日上限<input name="dailyLimit" type="number" min="1" max="200" value="20" /></label>
    <button type="submit" class="sdy-btn sdy-btn-primary">保存规则</button>
  </form>`;
}

/** 草稿来源：显示评论作者与原话，用户才能判断这条回复该不该发出去 */
function originLabel(draft: DouyinDraftItem): string {
  const origin = state.origins.get(draft.commentId);
  if (!origin) return `评论原文已不在缓存里（${escapeHtml(draft.commentId)}）`;
  const text = origin.text.length > 42 ? `${origin.text.slice(0, 42)}…` : origin.text;
  return `原评论 ${escapeHtml(origin.authorName || "匿名用户")}：${escapeHtml(text)}`;
}

function draftCard(draft: DouyinDraftItem): string {
  const checked = state.selected.has(draft.id);
  const statusLabel: Record<string, string> = {
    pending: "待确认",
    approved: "已确认待发",
    failed: "上次失败",
    sent: "已发送",
    rejected: "已拒绝"
  };
  return `<article class="sdy-draft ${draft.status}">
    <header>
      <label class="sdy-check"><input type="checkbox" data-select="${escapeHtml(draft.id)}" ${checked ? "checked" : ""} ${draft.status === "sent" || draft.status === "rejected" ? "disabled" : ""} /><span></span></label>
      <b>${escapeHtml(statusLabel[draft.status] || draft.status)}</b>
      <span class="sdy-note">第 ${draft.draftSeq} 版 · ${ago(draft.createdAt)}</span>
    </header>
    <p class="sdy-draft-text">${escapeHtml(draft.text)}</p>
    <p class="sdy-note">${originLabel(draft)}${draft.errorText ? ` · ${escapeHtml(draft.errorText)}` : ""}</p>
    <footer>
      <button type="button" class="sdy-btn sdy-btn-primary" data-draft-approve="${escapeHtml(draft.id)}" ${state.busy === draft.id ? "disabled" : ""}>
        ${draft.dryRunOk ? "重发确认" : "确认发送"}
      </button>
      <button type="button" class="sdy-btn" data-draft-reject="${escapeHtml(draft.id)}">跳过</button>
    </footer>
  </article>`;
}

function bind(page: HTMLElement, ctx: SdyContext, canReply: boolean): void {
  page.querySelector<HTMLFormElement>("[data-sdy-rule-form]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    try {
      await douyinApi.createRule({
        name: String(data.get("name") || "").trim(),
        matchType: String(data.get("matchType") || "keyword"),
        matchValue: String(data.get("matchValue") || "").trim(),
        template: String(data.get("template") || "").trim(),
        dailyLimit: Number(data.get("dailyLimit") || 20)
      });
      toast("规则已保存", "success");
      state.showRuleForm = false;
      await renderReply(page, ctx);
    } catch (error) {
      toast(error instanceof Error ? error.message : "保存失败", "error");
    }
  });

  page.onchange = (event) => {
    const box = (event.target as HTMLElement | null)?.closest<HTMLInputElement>("[data-select]");
    if (!box) return;
    const id = box.dataset.select || "";
    if (box.checked) state.selected.add(id);
    else state.selected.delete(id);
    // 只更新按钮文案，不整页重渲染，避免把用户滚动位置和勾选状态一起冲掉
    const batch = page.querySelector<HTMLElement>('[data-sdy-action="batch"]');
    if (batch) {
      batch.textContent = `批量确认（${state.selected.size}）`;
      batch.toggleAttribute("disabled", !canReply || !state.selected.size);
    }
  };

  page.onclick = async (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action],[data-rule-toggle],[data-rule-delete],[data-draft-approve],[data-draft-reject]");
    if (!target) return;

    if (target.dataset.ruleToggle) {
      try {
        await douyinApi.patchRule(target.dataset.ruleToggle, { enabled: target.dataset.enabled !== "1" });
        await renderReply(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "操作失败", "error");
      }
      return;
    }
    if (target.dataset.ruleDelete) {
      if (!window.confirm("删除该规则？已发出的回复不受影响。")) return;
      try {
        await douyinApi.deleteRule(target.dataset.ruleDelete);
        await renderReply(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "删除失败", "error");
      }
      return;
    }
    if (target.dataset.draftApprove) {
      const id = target.dataset.draftApprove;
      state.busy = id;
      target.setAttribute("disabled", "disabled");
      try {
        const result = await douyinApi.approveDraft(id);
        toast(`已发送（${Math.round(result.durationMs / 1000)} 秒）`, "success");
        state.busy = "";
        await renderReply(page, ctx);
      } catch (error) {
        state.busy = "";
        toast(error instanceof Error ? error.message : "发送失败", "error");
        await renderReply(page, ctx);
      }
      return;
    }
    if (target.dataset.draftReject) {
      const reason = window.prompt("跳过原因（会记录，用于后续改进话术）", "话术不合适");
      if (!reason) return;
      try {
        await douyinApi.rejectDraft(target.dataset.draftReject, reason.slice(0, 200));
        state.selected.delete(target.dataset.draftReject);
        await renderReply(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "操作失败", "error");
      }
      return;
    }

    const action = target.dataset.sdyAction || "";
    if (action === "toggle-rule-form") {
      state.showRuleForm = !state.showRuleForm;
      await renderReply(page, ctx);
      return;
    }
    if (action === "generate") {
      target.setAttribute("disabled", "disabled");
      try {
        const result = await douyinApi.generateDrafts();
        const extra = result.skippedByLimit ? `，${result.skippedByLimit} 条因日限未出稿` : "";
        toast(`生成 ${result.generated} 条草稿${extra}（未发送）`, result.generated ? "success" : "error");
        await renderReply(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "出稿失败", "error");
        target.removeAttribute("disabled");
      }
      return;
    }
    if (action === "batch") {
      const ids = [...state.selected];
      if (!ids.length) return;
      target.setAttribute("disabled", "disabled");
      try {
        const task = await douyinApi.batchApprove(ids);
        toast(`已提交 ${task.count} 条，任务 ${task.taskId} 正在串行执行`, "success");
        state.selected.clear();
        await watchJob(page, ctx, task.taskId);
      } catch (error) {
        toast(error instanceof Error ? error.message : "批量确认失败", "error");
        target.removeAttribute("disabled");
      }
    }
  };
}

/** 批量任务进度：递归 setTimeout，任务终态自然停 */
async function watchJob(page: HTMLElement, ctx: SdyContext, taskId: string): Promise<void> {
  try {
    const job = await douyinApi.job(taskId);
    const banner = page.querySelector<HTMLElement>(".sdy-batch-banner");
    const text = `批量任务 ${taskId}：${job.stage || job.status} ${job.progress}%`;
    if (banner) banner.textContent = text;
    else {
      const holder = document.createElement("p");
      holder.className = "sdy-batch-banner sdy-note";
      holder.textContent = text;
      page.querySelector(".sdy-head")?.after(holder);
    }
    if (job.status === "succeeded" || job.status === "failed") {
      toast(job.status === "succeeded" ? "批量确认完成" : job.errorText || "批量确认失败", job.status === "succeeded" ? "success" : "error");
      await renderReply(page, ctx);
      return;
    }
  } catch {
    // 静默重试
  }
  window.setTimeout(() => void watchJob(page, ctx, taskId), 2000);
}
