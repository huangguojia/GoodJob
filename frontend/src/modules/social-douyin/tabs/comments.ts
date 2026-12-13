/**
 * 评论 tab（三栏）
 *
 * 左：作品（用来筛评论）｜中：评论列表｜右：单条详情与转线索
 *
 * 边界：这里能看到的评论，是「授权账号自己的作品」下的评论。
 * 想回复别人作品下的评论在平台侧不开放（不是合规尺度问题，是接口不提供），
 * 所以这里没有"回复他人评论"的入口 —— 有入口而点了必失败，比没有更糟。
 */
import { escapeHtml } from "../../shared";
import { toast } from "../../ui";
import type { DouyinCommentItem, DouyinVideoItem } from "../api";
import { douyinApi } from "../api";
import type { SdyContext } from "../page";
import { ago, emptyState, fmtNumber, intentChip, sdyIcon, sectionTitle } from "../ui-kit";

interface CommentsState {
  videos: DouyinVideoItem[];
  comments: DouyinCommentItem[];
  activeVideo: string;
  activeComment: string;
  intentFilter: string;
  loading: boolean;
}

const state: CommentsState = {
  videos: [],
  comments: [],
  activeVideo: "",
  activeComment: "",
  intentFilter: "",
  loading: false
};

export async function renderComments(page: HTMLElement, ctx: SdyContext): Promise<void> {
  if (!state.videos.length) {
    try {
      state.videos = (await douyinApi.videos({ limit: 60 })).items;
    } catch {
      state.videos = [];
    }
  }
  await loadComments();

  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("chat")}</span>
        <div><h1>评论</h1><p>只覆盖授权账号自己的作品；他人作品下的评论平台不开放回复</p></div>
      </div>
      <div class="sdy-head-status">
        <select data-sdy-intent class="sdy-select">
          <option value="">全部意图</option>
          <option value="purchase" ${state.intentFilter === "purchase" ? "selected" : ""}>购买意向</option>
          <option value="question" ${state.intentFilter === "question" ? "selected" : ""}>咨询</option>
          <option value="competitor" ${state.intentFilter === "competitor" ? "selected" : ""}>同行</option>
          <option value="irrelevant" ${state.intentFilter === "irrelevant" ? "selected" : ""}>无关</option>
        </select>
        <button type="button" class="sdy-btn" data-sdy-action="sync-comments" ${state.activeVideo ? "" : "disabled"}>${sdyIcon("refresh")}同步该作品评论</button>
      </div>
    </header>

    <div class="sdy-three-col">
      <aside class="sdy-col sdy-col-videos">
        ${sectionTitle("作品", `${state.videos.length} 条`)}
        <div class="sdy-video-list">
          <button type="button" class="sdy-video-item ${state.activeVideo ? "" : "is-active"}" data-video="">
            <b>全部作品</b><span>${state.comments.length} 条评论</span>
          </button>
          ${state.videos
            .map(
              (video) => `<button type="button" class="sdy-video-item ${state.activeVideo === video.itemId ? "is-active" : ""}" data-video="${escapeHtml(video.itemId)}">
                <b>${escapeHtml(video.title || "（无标题）")}</b>
                <span>${fmtNumber(video.comment)} 评论 · ${fmtNumber(video.digg)} 赞</span>
              </button>`
            )
            .join("")}
        </div>
      </aside>

      <section class="sdy-col sdy-col-comments">
        ${sectionTitle("评论", state.comments.length ? `${state.comments.length} 条（缓存）` : "")}
        ${state.comments.length
          ? `<div class="sdy-comment-list">${state.comments.map(commentRow).join("")}</div>`
          : emptyState({
              icon: "chat",
              title: "还没有评论缓存",
              hint: state.activeVideo ? "点右上角同步该作品的评论" : "先在左侧选一条作品，再同步评论",
              ...(state.activeVideo ? { action: { label: "同步评论", attr: 'data-sdy-action="sync-comments"' } } : {})
            })}
      </section>

      <aside class="sdy-col sdy-col-detail">${renderDetail()}</aside>
    </div>
  </div>`;

  bind(page, ctx);
}

function commentRow(comment: DouyinCommentItem): string {
  const active = state.activeComment === comment.commentId;
  return `<button type="button" class="sdy-comment ${active ? "is-active" : ""}" data-comment="${escapeHtml(comment.commentId)}">
    <span class="sdy-comment-avatar">${escapeHtml((comment.authorName || "匿").slice(0, 1))}</span>
    <span class="sdy-comment-main">
      <span class="sdy-comment-head">
        <b>${escapeHtml(comment.authorName || "匿名用户")}</b>
        ${intentChip(comment.intentLabel, comment.intentScore)}
        ${comment.replied ? '<span class="sdy-chip sdy-chip-blue">已回</span>' : ""}
        ${comment.convertedLeadId ? '<span class="sdy-chip sdy-chip-green">已转线索</span>' : ""}
      </span>
      <span class="sdy-comment-text">${escapeHtml(comment.text || "（空）")}</span>
      <span class="sdy-comment-meta">${fmtNumber(comment.likeCount)} 赞 · ${ago(comment.publishedAt)}</span>
    </span>
  </button>`;
}

function renderDetail(): string {
  const comment = state.comments.find((item) => item.commentId === state.activeComment);
  if (!comment) {
    return `<div class="sdy-detail-empty">${sdyIcon("chat")}<p>选一条评论查看详情</p></div>`;
  }
  // 作品显示标题而不是 itemId：`741000` 这种串是平台内部编号，
  // 用户无法据此找到是哪条视频，等于没给信息。
  const video = state.videos.find((item) => item.itemId === comment.videoItemId);
  const videoLabel = video?.title || `作品 ${comment.videoItemId}`;
  const siblings = state.comments.filter((item) => item.videoItemId === comment.videoItemId).length;
  return `<div class="sdy-detail-panel">
    <header><b>${escapeHtml(comment.authorName || "匿名用户")}</b>${intentChip(comment.intentLabel, comment.intentScore)}</header>
    <p class="sdy-detail-text">${escapeHtml(comment.text || "（空）")}</p>
    <dl class="sdy-detail-meta">
      <div><dt>评论时间</dt><dd>${ago(comment.publishedAt)}</dd></div>
      <div><dt>点赞</dt><dd>${fmtNumber(comment.likeCount)}</dd></div>
      <div><dt>回复</dt><dd>${comment.replied ? "已回复" : "未回复"}</dd></div>
      <div class="is-wide"><dt>作品</dt><dd>${escapeHtml(videoLabel)}</dd></div>
      <div><dt>该作品已缓存评论</dt><dd>${fmtNumber(siblings)} 条</dd></div>
    </dl>
    <div class="sdy-detail-actions">
      ${video?.shareUrl
        ? `<a class="sdy-btn" href="${escapeHtml(video.shareUrl)}" target="_blank" rel="noreferrer">${sdyIcon("link")}打开原视频</a>`
        : ""}
      <button type="button" class="sdy-btn" data-sdy-action="goto-reply">${sdyIcon("bolt")}去「待回评论」出稿</button>
    </div>
    ${comment.convertedLeadId
      ? `<p class="sdy-note">已转为线索 <code>${escapeHtml(comment.convertedLeadId)}</code></p>`
      : `<button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="to-lead">转为线索</button>
         <p class="sdy-note">公司名会用「抖音@昵称」占位；评论里没有工商信息，系统不会编一个。</p>`}
  </div>`;
}

async function loadComments(): Promise<void> {
  if (state.loading) return;
  state.loading = true;
  try {
    const result = await douyinApi.comments({
      limit: 100,
      ...(state.activeVideo ? { videoItemId: state.activeVideo } : {}),
      ...(state.intentFilter ? { intentLabel: state.intentFilter } : {})
    });
    state.comments = result.items;
    if (!state.comments.some((item) => item.commentId === state.activeComment)) {
      state.activeComment = state.comments[0]?.commentId || "";
    }
  } catch {
    state.comments = [];
  } finally {
    state.loading = false;
  }
}

function bind(page: HTMLElement, ctx: SdyContext): void {
  page.querySelector<HTMLSelectElement>("[data-sdy-intent]")?.addEventListener("change", (event) => {
    state.intentFilter = (event.target as HTMLSelectElement).value;
    void renderComments(page, ctx);
  });

  page.onclick = async (event) => {
    const videoButton = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-video]");
    if (videoButton) {
      state.activeVideo = videoButton.dataset.video || "";
      state.activeComment = "";
      await renderComments(page, ctx);
      return;
    }
    const commentButton = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-comment]");
    if (commentButton) {
      state.activeComment = commentButton.dataset.comment || "";
      const detail = page.querySelector<HTMLElement>(".sdy-col-detail");
      if (detail) detail.innerHTML = renderDetail();
      page.querySelectorAll<HTMLElement>("[data-comment]").forEach((node) =>
        node.classList.toggle("is-active", node.dataset.comment === state.activeComment)
      );
      return;
    }

    const action = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]")?.dataset.sdyAction || "";
    if (action === "sync-comments") {
      if (!state.activeVideo) {
        toast("先选一条作品", "error");
        return;
      }
      try {
        const result = await douyinApi.syncComments(state.activeVideo);
        toast(`已同步 ${result.written} 条评论`, "success");
        await loadComments();
        await renderComments(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "同步失败", "error");
      }
      return;
    }
    if (action === "goto-reply") {
      // 评论页只读；真正的回复动作在「待回评论」里（规则出稿 → 人工确认）。
      // 给一个直达入口，省掉"自己猜该去哪儿"的断点。
      const { openSocialSection } = await import("../page");
      openSocialSection("reply");
      return;
    }
    if (action === "to-lead") {
      if (!state.activeComment) return;
      try {
        const result = await douyinApi.toLead(state.activeComment);
        toast(result.duplicate ? "该评论已转过线索" : "已转线索，去「线索」页查看", "success");
        await loadComments();
        await renderComments(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "转线索失败", "error");
      }
    }
  };
}
