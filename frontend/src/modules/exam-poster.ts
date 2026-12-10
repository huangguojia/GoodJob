/**
 * 考试「今日考神」合影打卡图。
 *
 * 纯前端实现：把真实成绩渲染进一张自包含 SVG（内联考神吉祥物 + 成绩卡 + 称号），
 * 再经 Canvas 转成 PNG 下载。不依赖 html2canvas（对 SVG/中文字体渲染不稳），
 * 也不引外部图片（避免 Canvas 被污染导致 toDataURL 抛错）。
 */

export interface ExamPosterData {
  examTitle: string;
  candidateName: string;
  score: number;
  correctCount: number;
  totalQuestions: number;
  passScore: number;
  passed: boolean;
  /** 交卷时间（ISO 字符串），用于海报日期。 */
  submittedAt: string;
  /** 答卷 id，用来生成确定性的认证码图案。 */
  attemptId: string;
  /** 答题用时秒数，可选。 */
  durationSec?: number;
}

export interface ExamTitle {
  /** 主称号，如「今日考神」。 */
  name: string;
  /** 后缀，如「· 封神」。 */
  suffix: string;
  /** 主题色，暖金/紫/蓝/青/灰。 */
  tone: "gold" | "purple" | "blue" | "cyan" | "gray";
  /** 一句评语。 */
  note: string;
}

/** 称号主题色（海报与翻牌卡片共用）：暖金/紫/蓝/青/灰。 */
export const TONE: Record<ExamTitle["tone"], { main: string; deep: string; soft: string; rim: string }> = {
  gold: { main: "#E9B44C", deep: "#A9741B", soft: "#FBF3DD", rim: "#F0D9A0" },
  purple: { main: "#8B7BE8", deep: "#5B4DBF", soft: "#EFECFC", rim: "#CFC7F5" },
  blue: { main: "#5B8DEF", deep: "#3457A8", soft: "#E9F0FE", rim: "#C4D5F8" },
  cyan: { main: "#3BAEA8", deep: "#1F7A76", soft: "#E6F6F4", rim: "#B4E4E0" },
  gray: { main: "#8894A8", deep: "#5C6879", soft: "#EEF1F5", rim: "#CBD2DC" }
};

/** 分数决定称号。及格线以下不贬低，用「蓄力再战」鼓励。 */
export function titleForScore(score: number, passed: boolean): ExamTitle {
  if (score >= 95 && passed) return { name: "今日考神", suffix: "· 封神", tone: "gold", note: "这波操作，可以" };
  if (score >= 85 && passed) return { name: "考神附体", suffix: "", tone: "purple", note: "稳，非常稳" };
  if (score >= 75 && passed) return { name: "稳过选手", suffix: "", tone: "blue", note: "实力在线，放心交" };
  if (passed) return { name: "擦线锦鲤", suffix: "", tone: "cyan", note: "过了就是胜利" };
  return { name: "蓄力再战", suffix: "", tone: "gray", note: "下次一定，稳住" };
}

/** 三个趣味徽章，按表现挑，纯装饰（海报与翻牌卡片共用）。 */
export function badgesFor(data: ExamPosterData): string[] {
  const out: string[] = [];
  const rate = data.totalQuestions ? data.correctCount / data.totalQuestions : 0;
  if (rate >= 0.9) out.push("快准狠");
  if (data.passed) out.push("一次通关");
  else out.push("再接再厉");
  if (data.score >= 90) out.push("细节控");
  else out.push("实力派");
  return out.slice(0, 3);
}

/** 稳定的字符串哈希（FNV-1a），同一 attemptId 永远得到同一图案。 */
function hash(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 用答卷 id 生成确定性的认证码点阵（装饰，不是可扫二维码；海报与翻牌卡片共用）。 */
export function certificationMarks(attemptId: string): string {
  const seed = hash(attemptId || "goodjob");
  let state = seed || 1;
  const rects: string[] = [];
  const size = 9;
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      // 跳过了三个定位角区域，中间是伪随机点阵
      if ((row < 3 && col < 3) || (row < 3 && col > size - 4) || (row > size - 4 && col < 3)) continue;
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      if (state % 100 < 46) {
        rects.push(`<rect x="${col * 12}" y="${row * 12}" width="9" height="9" rx="1.5" fill="#2B3040"/>`);
      }
    }
  }
  const corner = (x: number, y: number) =>
    `<rect x="${x}" y="${y}" width="34" height="34" rx="4" fill="none" stroke="#2B3040" stroke-width="4"/>` +
    `<rect x="${x + 10}" y="${y + 10}" width="14" height="14" rx="2" fill="#2B3040"/>`;
  return corner(2, 2) + corner(size * 12 - 36, 2) + corner(2, size * 12 - 36) + rects.join("");
}

/** 考神吉祥物：学士帽 + 圆脸 + 笑脸 + 小奖杯，纯路径绘制。 */
function mascot(main: string, deep: string, soft: string): string {
  return `
    <g transform="translate(430 96)">
      <circle cx="62" cy="70" r="66" fill="${soft}" opacity="0.85"/>
      <path d="M6 44 L62 20 L118 44 L62 70 Z" fill="${deep}"/>
      <path d="M26 52 L26 82 Q62 100 98 82 L98 52 L62 74 Z" fill="${deep}" opacity="0.9"/>
      <path d="M118 44 L118 96" stroke="${deep}" stroke-width="3" stroke-linecap="round"/>
      <circle cx="118" cy="100" r="7" fill="${main}"/>
      <ellipse cx="62" cy="118" rx="40" ry="38" fill="#F6D9A8"/>
      <path d="M30 96 Q62 78 94 96 L90 108 Q62 96 34 108 Z" fill="#3A2E28"/>
      <circle cx="48" cy="116" r="3.6" fill="#3A2E28"/>
      <circle cx="76" cy="116" r="3.6" fill="#3A2E28"/>
      <path d="M50 134 Q62 146 74 134" stroke="#B4663A" stroke-width="3" fill="none" stroke-linecap="round"/>
      <circle cx="38" cy="128" r="5" fill="#F0A98A" opacity="0.6"/>
      <circle cx="86" cy="128" r="5" fill="#F0A98A" opacity="0.6"/>
      <rect x="18" y="150" width="88" height="46" rx="14" fill="${main}"/>
      <path d="M62 150 L62 196" stroke="${deep}" stroke-width="2.5" opacity="0.55"/>
      <path d="M40 158 Q62 172 84 158" stroke="#FFF" stroke-width="3" fill="none" opacity="0.8" stroke-linecap="round"/>
      <path d="M132 128 h30 v16 q0 18 -15 18 q-15 0 -15 -18 z" fill="${main}"/>
      <path d="M132 132 q-12 0 -12 11 q0 10 12 10" stroke="${main}" stroke-width="4" fill="none"/>
      <path d="M162 132 q12 0 12 11 q0 10 -12 10" stroke="${main}" stroke-width="4" fill="none"/>
      <rect x="143" y="162" width="8" height="14" fill="${main}"/>
      <rect x="134" y="174" width="26" height="7" rx="2" fill="${deep}"/>
    </g>`;
}

function escapeXml(value: string): string {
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

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}′${String(s).padStart(2, "0")}″`;
}

/** 构造完整、自包含的海报 SVG（宽 750 × 高 1060，适合发朋友圈）。 */
export function buildPosterSvg(data: ExamPosterData): string {
  const title = titleForScore(data.score, data.passed);
  const c = TONE[title.tone];
  const badges = badgesFor(data);
  const accuracy = data.totalQuestions ? Math.round((data.correctCount / data.totalQuestions) * 100) : 0;
  const date = formatDate(data.submittedAt);
  const duration = formatDuration(data.durationSec);
  const SEP = " · ";
  const textEst = (s: string) => [...s].reduce((w, ch) => w + (/[\u2E80-\u9FFF\uF900-\uFFFD]/.test(ch) ? 1 : 0.55), 0);
  // 参考人名字过长会压到右侧徽章（徽章起点 x=300），截断加省略号
  const REF_BUDGET = 208;
  let refRaw = data.candidateName || "同学";
  if (textEst(refRaw) * 32 > REF_BUDGET) {
    let cut = refRaw;
    while (cut && textEst(`${cut}…`) * 32 > REF_BUDGET) cut = cut.slice(0, -1);
    refRaw = `${cut}…`;
  }
  const refName = escapeXml(refRaw);
  const exam = escapeXml(data.examTitle || "在线考试");
  // 称号带上考生名字；名字太长时先缩字号（下限 30px），仍放不下才截断加省略号，
  // 保证大标题不压到右侧考神吉祥物（标题可用宽约 356px）
  const NAME_BUDGET = 356;
  const rawName = data.candidateName || "同学";
  let shownName = rawName;
  if (textEst(`${rawName}${SEP}${title.name}`) * 30 > NAME_BUDGET) {
    let cut = rawName;
    while (cut && textEst(`${cut}…${SEP}${title.name}`) * 30 > NAME_BUDGET) cut = cut.slice(0, -1);
    shownName = cut ? `${cut}…` : "";
  }
  const fullTitle = shownName ? `${shownName}${SEP}${title.name}` : title.name;
  const titleFont = Math.max(30, Math.min(62, Math.round(NAME_BUDGET / textEst(fullTitle))));
  // 分数位数不同，「分」字要跟着挪，避免贴到数字或留白过大
  const scoreX = 104 + String(data.score).length * 54;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="750" height="1060" viewBox="0 0 750 1060">
  <rect width="750" height="1060" fill="#F7F5F0"/>
  <rect x="0" y="0" width="750" height="14" fill="${c.main}"/>
  <rect x="40" y="40" width="670" height="980" rx="28" fill="#FFFFFF" stroke="#E8E4D9" stroke-width="2"/>

  <!-- 顶部品牌 -->
  <text x="80" y="96" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#8A8578" letter-spacing="4">GOODJOB · 在线考试</text>
  <text x="670" y="96" text-anchor="end" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="#B0AA9C">${date}</text>
  <line x1="80" y1="118" x2="670" y2="118" stroke="#EDE9DE" stroke-width="2"/>

  <!-- 称号 + 考神合影 -->
  <text x="80" y="196" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="26" fill="#9A9486">今日称号</text>
  <text x="80" y="262" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="${titleFont}" font-weight="bold" fill="${c.deep}">${escapeXml(fullTitle)}</text>
  <text x="80" y="316" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="30" fill="${c.main}">${escapeXml(title.suffix)}${title.suffix ? "  " : ""}${escapeXml(title.note)}</text>
  ${mascot(c.main, c.deep, c.soft)}

  <!-- 成绩卡 -->
  <rect x="80" y="372" width="590" height="188" rx="20" fill="${c.soft}" stroke="${c.rim}" stroke-width="2"/>
  <text x="104" y="412" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="24" fill="#6E685A">${exam}</text>
  <text x="104" y="530" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="92" font-weight="bold" fill="${c.deep}">${data.score}</text>
  <text x="${scoreX}" y="530" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="26" fill="#8A8578">分</text>
  <line x1="300" y1="410" x2="300" y2="522" stroke="${c.rim}" stroke-width="2"/>
  <text x="330" y="446" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#8A8578">答对</text>
  <text x="330" y="490" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="34" font-weight="bold" fill="#3C3A34">${data.correctCount}/${data.totalQuestions}</text>
  <text x="470" y="446" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#8A8578">正确率</text>
  <text x="470" y="490" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="34" font-weight="bold" fill="#3C3A34">${accuracy}%</text>
  <rect x="80" y="576" width="590" height="4" rx="2" fill="#F0ECE1"/>

  <!-- 考生与徽章 -->
  <text x="80" y="634" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#9A9486">参考人</text>
  <text x="80" y="674" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="32" font-weight="bold" fill="#3C3A34">${refName}</text>
  ${badges.map((b, i) => {
    const bx = 300 + i * 125;
    return `<rect x="${bx}" y="640" width="116" height="44" rx="22" fill="${c.soft}" stroke="${c.rim}" stroke-width="1.5"/>` +
      `<text x="${bx + 58}" y="670" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="20" fill="${c.deep}">${escapeXml(b)}</text>`;
  }).join("")}

  <!-- 底部：认证码 + 落款 -->
  <line x1="80" y1="720" x2="670" y2="720" stroke="#EDE9DE" stroke-width="2"/>
  <g transform="translate(80 760)">${certificationMarks(data.attemptId)}</g>
  <text x="260" y="806" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="22" fill="#5C574B">实力认证 · 成绩已存档</text>
  <text x="260" y="844" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="19" fill="#9A9486">认证码随答卷生成 · 每份努力都算数</text>
  <text x="260" y="898" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="19" fill="#9A9486">答题用时 ${duration} · 及格线 ${data.passScore} 分</text>
  <text x="80" y="980" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="18" fill="#B0AA9C">GoodJob 在线考试 · 今日考神打卡</text>
  <text x="670" y="980" text-anchor="end" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="18" fill="#B0AA9C">${date}</text>
</svg>`;
}

/** SVG 字符串 → PNG Blob。全程不引外部资源，Canvas 不会被污染。 */
function svgToPngBlob(svg: string, width: number, height: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) { reject(new Error("无法创建画布")); return; }
      ctx.fillStyle = "#F7F5F0";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("PNG 导出失败"));
      }, "image/png");
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("海报渲染失败")); };
    img.src = url;
  });
}

/** 生成并下载打卡图。返回下载的文件名。 */
export async function downloadExamPoster(data: ExamPosterData): Promise<string> {
  const svg = buildPosterSvg(data);
  const blob = await svgToPngBlob(svg, 750, 1060);
  const url = URL.createObjectURL(blob);
  const safeTitle = (data.examTitle || "考试").replace(/[\\/:*?"<>|]/g, "").slice(0, 24);
  const safeName = (data.candidateName || "同学").replace(/[\\/:*?"<>|]/g, "").slice(0, 12);
  const fileName = `今日考神_${safeName}_${safeTitle}_${data.score}分.png`;
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return fileName;
}
