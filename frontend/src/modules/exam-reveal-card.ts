/**
 * 「今日考神」翻牌揭晓卡片（动效打卡）。
 *
 * 封面是封印态（考神吉祥物 + 星光 + 「点击揭晓成绩」），点击后 3D 翻牌到背面，
 * 依次盖章称号、滚动分数、弹出徽章、点亮认证码。数据全部来自真实答卷
 * （与打卡图共用 ExamPosterData / titleForScore / badgesFor / 认证码），不造假数字。
 *
 * 动效约定：所有 keyframes 都写 from 态、静态默认可见——动画不启动（低性能环境、
 * prefers-reduced-motion）时内容也不会消失；滚分带兜底定时器，rAF 挂了也落到真分。
 */

import { badgesFor, certificationMarks, downloadExamPoster, titleForScore, TONE, type ExamPosterData } from "./exam-poster";

interface RevealRefs {
  card: HTMLElement;
  scoreNum: HTMLElement;
  replay: HTMLElement;
  overlay: HTMLElement;
}

let revealRefs: RevealRefs | null = null;
let countRaf = 0;

/** 考神吉祥物（圆形头像构图，卡片专用；海报用的是横排合影构图）。 */
function mascotSvg(soft: string): string {
  return `<svg viewBox="0 0 200 200" width="100%" height="100%" aria-hidden="true">
    <circle cx="100" cy="104" r="86" fill="${soft}"/>
    <path d="M30 68 L100 36 L170 68 L100 100 Z" fill="#A9741B"/>
    <path d="M56 82 L56 122 Q100 146 144 122 L144 82 L100 108 Z" fill="#A9741B" opacity=".92"/>
    <path d="M170 68 L170 132" stroke="#A9741B" stroke-width="4" stroke-linecap="round"/>
    <circle cx="170" cy="138" r="9" fill="#E9B44C"/>
    <ellipse cx="100" cy="150" rx="50" ry="46" fill="#F6D9A8"/>
    <path d="M62 124 Q100 102 138 124 L133 140 Q100 124 67 140 Z" fill="#3A2E28"/>
    <circle cx="82" cy="148" r="4.5" fill="#3A2E28"/>
    <circle cx="118" cy="148" r="4.5" fill="#3A2E28"/>
    <path d="M86 170 Q100 184 114 170" stroke="#B4663A" stroke-width="3.5" fill="none" stroke-linecap="round"/>
    <circle cx="68" cy="162" r="6" fill="#F0A98A" opacity=".6"/>
    <circle cx="132" cy="162" r="6" fill="#F0A98A" opacity=".6"/>
  </svg>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[<>&"']/g, (ch) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;"
  }[ch] as string));
}

function formatDate(iso: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "——";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}.${p(date.getMonth() + 1)}.${p(date.getDate())}`;
}

/** 组装卡片 DOM 并插入页面（重复打开先收旧的）。 */
function buildOverlay(data: ExamPosterData): RevealRefs {
  const title = titleForScore(data.score, data.passed);
  const tone = TONE[title.tone];
  const badges = badgesFor(data);
  const accuracy = data.totalQuestions ? Math.round((data.correctCount / data.totalQuestions) * 100) : 0;
  const date = formatDate(data.submittedAt);
  const name = escapeHtml(data.candidateName || "同学");
  const exam = escapeHtml(data.examTitle || "在线考试");

  const overlay = document.createElement("div");
  overlay.className = "erc-overlay";
  // 称号主题色注入卡片（金/紫/蓝/青/灰随分数变化）
  overlay.style.setProperty("--erc-main", tone.main);
  overlay.style.setProperty("--erc-deep", tone.deep);
  overlay.style.setProperty("--erc-soft", tone.soft);
  overlay.style.setProperty("--erc-rim", tone.rim);
  overlay.innerHTML = `
    <div class="erc-dialog">
      <div class="erc-stage">
        <div class="erc-card" role="button" aria-label="点击揭晓成绩">
          <div class="erc-face erc-cover">
            <div class="erc-seal">${mascotSvg("#FDF6E3")}</div>
            <div class="erc-cover-title">今日考神</div>
            <div class="erc-cover-name">${name}</div>
            <div class="erc-cover-sub">GOODJOB · 在线考试</div>
            <div class="erc-hint">点击揭晓成绩</div>
          </div>
          <div class="erc-face erc-back">
            <div class="erc-back-top">
              <span class="erc-brand">GOODJOB · 在线考试</span>
              <span class="erc-star">✦ ✦ ✦</span>
            </div>
            <div class="erc-hero">
              <div class="erc-hero-mascot">${mascotSvg(tone.soft)}</div>
              <div class="erc-hero-text">
                <div class="erc-owner">${name}</div>
                <div class="erc-title-line">
                  <span class="erc-title-name">${escapeHtml(title.name)}</span>
                  ${title.suffix ? `<span class="erc-title-suffix">${escapeHtml(title.suffix)}</span>` : ""}
                </div>
                <div class="erc-note">${escapeHtml(title.note)}</div>
              </div>
            </div>
            <div class="erc-scorecard">
              <div class="erc-exam-name">${exam}</div>
              <div class="erc-score-row">
                <span class="erc-score-num">${data.score}</span>
                <span class="erc-score-unit">分</span>
                <span class="erc-divider"></span>
                <div class="erc-stat"><b>${data.correctCount}/${data.totalQuestions}</b><span>答对</span></div>
                <div class="erc-stat"><b>${accuracy}%</b><span>正确率</span></div>
              </div>
            </div>
            <div class="erc-badges">
              ${badges.map((b) => `<span class="erc-badge">${escapeHtml(b)}</span>`).join("")}
            </div>
            <div class="erc-candidate">
              <div>
                <div class="erc-candidate-label">参考人</div>
                <div class="erc-candidate-name">${name}</div>
              </div>
              <svg class="erc-cert" viewBox="0 0 108 108">${certificationMarks(data.attemptId)}</svg>
            </div>
            <div class="erc-foot">实力认证 · 成绩已存档　·　${date}</div>
          </div>
        </div>
      </div>
      <div class="erc-actions">
        <button class="erc-btn" data-erc-replay type="button">再看一次 ↻</button>
        <button class="erc-btn erc-btn-primary" data-erc-download type="button">存一张打卡图</button>
      </div>
    </div>
    <button class="erc-close" type="button" aria-label="关闭">×</button>`;

  const card = overlay.querySelector<HTMLElement>(".erc-card")!;
  const scoreNum = overlay.querySelector<HTMLElement>(".erc-score-num")!;
  const replay = overlay.querySelector<HTMLElement>("[data-erc-replay]")!;

  // 封面星光粒子
  const cover = overlay.querySelector<HTMLElement>(".erc-cover")!;
  for (let i = 0; i < 16; i += 1) {
    const spark = document.createElement("span");
    spark.className = "erc-spark";
    spark.style.left = `${12 + Math.random() * 76}%`;
    spark.style.top = `${14 + Math.random() * 72}%`;
    spark.style.animation = `ercTwinkle ${(1.6 + Math.random() * 1.8).toFixed(2)}s ease ${(Math.random() * 2).toFixed(2)}s infinite`;
    cover.appendChild(spark);
  }

  document.body.appendChild(overlay);
  return { card, scoreNum, replay, overlay };
}

/** 分数滚动：ease-out 三次方缓动；reduced-motion 直接落目标值。 */
function countUp(target: number, duration: number) {
  const node = revealRefs?.scoreNum;
  if (!node) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce) { node.textContent = String(target); return; }
  const start = performance.now();
  const frame = (now: number) => {
    const p = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - p, 3);
    node.textContent = String(Math.round(target * eased));
    if (p < 1) countRaf = requestAnimationFrame(frame);
    else node.textContent = String(target);
  };
  countRaf = requestAnimationFrame(frame);
}

function stopCount() {
  if (countRaf) { cancelAnimationFrame(countRaf); countRaf = 0; }
}

function revealScore(data: ExamPosterData) {
  const refs = revealRefs;
  if (!refs || refs.card.classList.contains("flipped")) return;
  refs.card.classList.add("flipped");
  // 翻牌过半开始滚分；兜底定时器保证 rAF 不跑时也落到真实分数
  window.setTimeout(() => {
    stopCount();
    refs.scoreNum.textContent = "0";
    countUp(data.score, 1100);
    window.setTimeout(() => {
      stopCount();
      refs.scoreNum.textContent = String(data.score);
    }, 1300);
  }, 520);
  window.setTimeout(() => refs.replay.classList.add("show"), 2200);
}

function resetCard(data: ExamPosterData) {
  const refs = revealRefs;
  if (!refs) return;
  refs.card.classList.remove("flipped");
  refs.replay.classList.remove("show");
  stopCount();
  refs.scoreNum.textContent = String(data.score);
}

/** 关闭并清理（含键盘监听）。 */
export function closeExamRevealCard() {
  revealRefs?.overlay.remove();
  revealRefs = null;
  stopCount();
}

/**
 * 打开翻牌卡片。弹层独立于 appModal（z-index 更高），点背景 / × / ESC 关闭；
 * 「存一张打卡图」直接复用海报下载，翻完卡片不用回弹窗就能分享。
 */
export function openExamRevealCard(data: ExamPosterData) {
  closeExamRevealCard();
  const refs = buildOverlay(data);
  revealRefs = refs;

  const cover = refs.overlay.querySelector<HTMLElement>(".erc-cover")!;
  cover.addEventListener("click", () => revealScore(data));
  refs.replay.addEventListener("click", () => resetCard(data));

  const download = refs.overlay.querySelector<HTMLButtonElement>("[data-erc-download]");
  download?.addEventListener("click", async () => {
    if (download.disabled) return;
    const original = download.textContent;
    download.disabled = true;
    download.textContent = "生成中…";
    try {
      const fileName = await downloadExamPoster(data);
      download.textContent = `已下载 ✓`;
      window.setTimeout(() => { if (download) download.textContent = original || "存一张打卡图"; }, 1600);
    } catch {
      download.textContent = "生成失败，点我重试";
    } finally {
      window.setTimeout(() => { if (download) download.disabled = false; }, 900);
    }
  });

  const close = () => { closeExamRevealCard(); document.removeEventListener("keydown", onKey); };
  const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  refs.overlay.addEventListener("click", (event) => {
    if (event.target === refs.overlay) close();
  });
  refs.overlay.querySelector<HTMLElement>(".erc-close")?.addEventListener("click", close);
}
