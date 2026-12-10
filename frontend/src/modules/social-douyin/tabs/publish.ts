/**
 * 发布 tab
 *
 * 四段式：选文件 → 预检 → 元信息 → 确认执行。
 * 关键边界：
 * - 预检在前端也做一遍（扩展名/存在感），但不承诺"规避平台查重"——
 *   那是伪需求，承诺了就是对用户说谎；
 * - 上传是长任务，进度靠 /jobs/:id 轮询，刷新页面不丢（进度在服务端）；
 * - 上传过就不重传：video_id 已拿到时任务从 publish 阶段续跑。
 */
import { escapeHtml } from "../../shared";
import { toast } from "../../ui";
import type { DouyinJobItem } from "../api";
import { douyinApi } from "../api";
import type { SdyContext } from "../page";
import { fmtDateTime, sdyIcon, sectionTitle } from "../ui-kit";

interface PublishFormState {
  localPath: string;
  resolvedPath: string;
  attributionHint: string;
  attributionReady: boolean;
  title: string;
  topics: string;
  coverPath: string;
  taskId: string;
  job: DouyinJobItem | null;
}

const state: PublishFormState = {
  localPath: "",
  resolvedPath: "",
  attributionHint: "",
  attributionReady: false,
  title: "",
  topics: "",
  coverPath: "",
  taskId: "",
  job: null
};

export async function renderPublish(page: HTMLElement, ctx: SdyContext): Promise<void> {
  const canPublish = ctx.overview?.permissions.canPublish ?? false;
  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("upload")}</span>
        <div><h1>发布作品</h1><p>上传本地视频并投稿；上传与投稿都是长任务，可刷新页面继续</p></div>
      </div>
    </header>

    ${canPublish ? "" : `<div class="sdy-gate"><span class="sdy-gate-icon">${sdyIcon("alert")}</span>
      <div class="sdy-gate-body"><strong>当前账号没有发布权限</strong>
      <p>发布需要 <code>social.douyin.publish</code>；找管理员在「权限」里授予后再来。</p></div></div>`}

    <div class="sdy-steps">
      <section class="sdy-card">
        ${sectionTitle("① 选择视频文件", "只允许 mp4 / mov / m4v，且必须在用户目录或外接盘内")}
        <label class="sdy-field-file">视频文件绝对路径
          <input type="text" data-sdy-path placeholder="/Users/you/Movies/demo.mp4" value="${escapeHtml(state.localPath)}" ${canPublish ? "" : "disabled"} />
        </label>
        <div class="sdy-row">
          <button type="button" class="sdy-btn" data-sdy-action="preflight" ${canPublish ? "" : "disabled"}>检查文件</button>
          <span class="sdy-preflight" data-sdy-preflight>${state.resolvedPath ? `✅ ${escapeHtml(state.resolvedPath)}` : "尚未检查"}</span>
        </div>
        <p class="sdy-note">服务端会把路径解析成真实文件（防 ../ 与软链绕过），并拒绝系统敏感目录。</p>
      </section>

      <section class="sdy-card">
        ${sectionTitle("② 填写元信息", "标题必填；话题会拼到标题末尾")}
        <label class="sdy-field">标题
          <input type="text" data-sdy-title maxlength="200" placeholder="例如：称重变送器 TR200H 现场安装" value="${escapeHtml(state.title)}" />
        </label>
        <label class="sdy-field">话题（空格或逗号分隔，最多 10 个）
          <input type="text" data-sdy-topics placeholder="称重仪表 变送器" value="${escapeHtml(state.topics)}" />
        </label>
        <label class="sdy-field">封面图路径（可选，jpg/png）
          <input type="text" data-sdy-cover placeholder="/Users/you/Pictures/cover.jpg" value="${escapeHtml(state.coverPath)}" />
        </label>
        <p class="sdy-note ${state.attributionReady ? "" : "sdy-warn"}">${escapeHtml(state.attributionHint || "归因提示会在预检后出现：没有落地页域名时，这条作品的「带来询盘」将无法统计。")}</p>
      </section>

      <section class="sdy-card">
        ${sectionTitle("③ 创建任务并确认执行", "发布是真外发动作，必须点确认")}
        <div class="sdy-row">
          <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="create" ${canPublish ? "" : "disabled"}>创建发布任务</button>
          <button type="button" class="sdy-btn" data-sdy-action="approve" ${canPublish ? "" : "disabled"}>确认执行发布</button>
        </div>
        <div class="sdy-job" data-sdy-job>${renderJob(state.job, state.taskId)}</div>
      </section>
    </div>

    <p class="sdy-footnote">
      平台对 AI 生成内容有标识要求，请按规范自行标注；本工具不会替你判断内容是否合规。
      上传失败不会产生僵尸进程——超时会先 SIGTERM，3 秒后仍未退出则 SIGKILL。
    </p>
  </div>`;

  bind(page, ctx);
  if (state.taskId && state.job && (state.job.status === "running" || state.job.status === "pending")) {
    void pollJob(page, ctx);
  }
}

function renderJob(job: DouyinJobItem | null, taskId: string): string {
  if (!taskId) return '<p class="sdy-note">还没有任务。</p>';
  if (!job) return `<p class="sdy-note">任务 ${escapeHtml(taskId)} 已创建，等待确认执行。</p>`;
  const stageLabel: Record<string, string> = {
    queued: "排队中",
    uploading: "上传中",
    uploaded: "已上传",
    uploading_cover: "上传封面",
    publishing: "投稿中",
    syncing: "刷新作品列表",
    succeeded: "已完成"
  };
  const tone = job.status === "succeeded" ? "is-ok" : job.status === "failed" ? "is-bad" : "is-run";
  return `<div class="sdy-job-card ${tone}">
    <div class="sdy-job-head">
      <strong>${stageLabel[job.stage] || job.stage || job.status}</strong>
      <span>${job.progress}%</span>
    </div>
    <div class="sdy-progress"><i style="width:${Math.max(0, Math.min(100, job.progress))}%"></i></div>
    <p class="sdy-note">任务 ${escapeHtml(job.id)} · ${job.status}${job.errorText ? ` · ${escapeHtml(job.errorText)}` : ""}</p>
    ${job.status === "failed" ? '<button type="button" class="sdy-btn" data-sdy-action="approve">重新执行（已上传的部分不会重传）</button>' : ""}
  </div>`;
}

function bind(page: HTMLElement, ctx: SdyContext): void {
  const titleInput = page.querySelector<HTMLInputElement>("[data-sdy-title]");
  const topicsInput = page.querySelector<HTMLInputElement>("[data-sdy-topics]");
  const pathInput = page.querySelector<HTMLInputElement>("[data-sdy-path]");
  const coverInput = page.querySelector<HTMLInputElement>("[data-sdy-cover]");
  titleInput?.addEventListener("input", () => {
    state.title = titleInput.value;
  });
  topicsInput?.addEventListener("input", () => {
    state.topics = topicsInput.value;
  });
  pathInput?.addEventListener("input", () => {
    state.localPath = pathInput.value;
    state.resolvedPath = "";
  });
  coverInput?.addEventListener("input", () => {
    state.coverPath = coverInput.value;
  });

  page.onclick = async (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]");
    if (!target) return;
    const action = target.dataset.sdyAction || "";

    if (action === "preflight") {
      const path = pathInput?.value.trim() || "";
      if (!path) {
        toast("请先填写视频文件路径", "error");
        return;
      }
      const output = page.querySelector<HTMLElement>("[data-sdy-preflight]")!;
      output.textContent = "检查中…";
      try {
        const result = await douyinApi.preflight(path);
        state.localPath = path;
        state.resolvedPath = result.resolvedPath;
        state.attributionReady = result.attribution.ready;
        state.attributionHint = result.attribution.hint;
        output.textContent = `✅ ${result.resolvedPath}`;
        const hintNode = page.querySelector<HTMLElement>(".sdy-card:nth-of-type(2) .sdy-note");
        if (hintNode) {
          hintNode.textContent = result.attribution.hint;
          hintNode.classList.toggle("sdy-warn", !result.attribution.ready);
        }
      } catch (error) {
        state.resolvedPath = "";
        output.textContent = error instanceof Error ? error.message : "检查失败";
      }
      return;
    }

    if (action === "create") {
      if (!state.resolvedPath) {
        toast("请先点「检查文件」通过校验", "error");
        return;
      }
      if (!state.title.trim()) {
        toast("请填写标题", "error");
        return;
      }
      target.setAttribute("disabled", "disabled");
      try {
        const topics = state.topics
          .split(/[\s,，]+/u)
          .map((item) => item.replace(/^#/u, "").trim())
          .filter(Boolean)
          .slice(0, 10);
        const result = await douyinApi.createPublishTask({
          localPath: state.resolvedPath,
          title: state.title.trim(),
          ...(state.coverPath.trim() ? { coverPath: state.coverPath.trim() } : {}),
          ...(topics.length ? { topics } : {})
        });
        state.taskId = result.taskId;
        state.job = null;
        toast("任务已创建，确认后开始上传", "success");
        await renderPublish(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "创建任务失败", "error");
        target.removeAttribute("disabled");
      }
      return;
    }

    if (action === "approve") {
      if (!state.taskId) {
        toast("请先创建发布任务", "error");
        return;
      }
      target.setAttribute("disabled", "disabled");
      try {
        await douyinApi.approvePublish(state.taskId);
        toast("已开始执行", "success");
        await renderPublish(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "执行失败", "error");
        target.removeAttribute("disabled");
      }
    }
  };
}

/**
 * 进度轮询：用递归 setTimeout 而不是 setInterval ——
 * 任务结束就自然停止，不需要"记住去 clearInterval"，也不会因为切页漏清而泄漏。
 */
async function pollJob(page: HTMLElement, ctx: SdyContext): Promise<void> {
  if (!state.taskId) return;
  try {
    const job = await douyinApi.job(state.taskId);
    state.job = job;
    const box = page.querySelector<HTMLElement>("[data-sdy-job]");
    if (box) box.innerHTML = renderJob(job, state.taskId);
    if (job.status === "succeeded") {
      toast("发布完成", "success");
      return;
    }
    if (job.status === "failed") {
      toast(job.errorText || "发布失败", "error");
      return;
    }
  } catch {
    // 轮询失败静默：下一轮再试，不打扰用户
  }
  window.setTimeout(() => void pollJob(page, ctx), 2500);
}
