/**
 * WhatsApp 消息气泡渲染（纯函数，不碰 DOM）
 * ---------------------------------------------------------------------------
 * 抽出来的原因：
 *  1. 原来这段逻辑内联在 loadGgWaMessages() 里，和 DOM/缓存/事件绑在一起，
 *     既没法单测，也没法在 design-preview 里单独看效果；
 *  2. 对齐 WhatsApp Web 的视觉后，气泡结构变复杂（时间/对勾进气泡、媒体叠时间胶囊、
 *     语音波形、视频封面），继续内联会让那个函数继续膨胀。
 *
 * 这里只负责「一条消息 → 一段 HTML」，所有副作用（鉴权拉 blob、波形解码、灯箱）
 * 由调用方在渲染完之后统一挂载。
 */
import { escapeHtml } from "./shared";

/**
 * 气泡正文的富文本化（WhatsApp 自己的行内方言，网页版也是这么渲染的）
 *   1. `*粗*` / `_斜_` / `~删除线~` / ` ``` 等宽 ``` `
 *   2. http(s):// 与 www. 开头的链接自动变成可点链接
 *   3. 手机号自动识别，点一下就去和这个号码聊天（`data-gg-wa-phone` 由视图层接管）
 *
 * 顺序是有讲究的：先转义 → 把 URL 换成占位符（否则手机号正则会把 href 里的数字也吃掉）
 * → 再处理行内标记与手机号 → 最后把 URL 还原成 <a>。占位符用 \u0000 包裹，
 * 因为正文里不可能出现这个字符，不会误伤真实文本。
 */
export function waRichText(raw: string): string {
  const source = (raw || "").trim();
  if (!source) return "";
  const urls: string[] = [];
  let text = escapeHtml(source).replace(/\b(?:https?:\/\/|www\.)[^\s<]+/giu, (hit) => {
    // 句尾标点不属于链接：「见 https://x.com/a.」的点号要留在链接外面
    const trimmed = hit.replace(/[)\].,;:!?'"，。；：！？、]+$/u, "");
    if (!trimmed) return hit;
    urls.push(trimmed);
    return `\u0000${urls.length - 1}\u0000${hit.slice(trimmed.length)}`;
  });

  // 行内标记。等宽先处理，免得里面的 * 被当成粗体。
  text = text
    .replace(/```([^`\n]{1,500})```/gu, "<code>$1</code>")
    .replace(/\*([^*\n]{1,500}?)\*/gu, "<strong>$1</strong>")
    .replace(/~([^~\n]{1,500}?)~/gu, "<del>$1</del>")
    .replace(/_([^_\n]{1,500}?)_/gu, "<em>$1</em>");

  // 手机号：8–15 位数字（可带 +、空格、横线、括号）。
  // 8 位起步 + 下面这条「裸数字至少 11 位」的额外要求，是为了不把
  // 「50000 units」「1,250.00」「订单号 1234567890」这类数量与单号当成号码。
  text = text.replace(/(?<![\w+])(\+?\d[\d\s\-().]{5,}\d)(?![\d])/gu, (hit) => {
    const digits = hit.replace(/\D/gu, "");
    if (digits.length < 8 || digits.length > 15) return hit;
    const looksInternational = hit.trim().startsWith("+") || /[\s\-().]/u.test(hit);
    if (!looksInternational && digits.length < 11) return hit;
    return `<a class="gg-wa-phonelink" data-gg-wa-phone="+${digits}" title="与 ${hit.trim()} 发起聊天">${hit}</a>`;
  });

  return text.replace(/\u0000(\d+)\u0000/gu, (_whole, index: string) => {
    const href = urls[Number(index)] || "";
    if (!href) return "";
    const absolute = /^www\./iu.test(href) ? `https://${href}` : href;
    return `<a class="gg-wa-link" href="${absolute}" target="_blank" rel="noopener noreferrer">${href}</a>`;
  });
}

export interface WaBubbleMessage {
  id: string;
  direction?: string;
  content?: string;
  contentTranslated?: string;
  mediaUrl?: string;
  status?: string;
  waMessageId?: string;
  createdAt?: string;
}

export type WaMediaKind = "image" | "voice" | "video" | "file" | "none";

export interface WaBubbleOptions {
  /** 是否出向（我方发出） */
  out: boolean;
  /** 已缓存的鉴权 Blob URL（没有则留 data-gg-auth-media 由外层异步补） */
  cachedSrc?: string;
  /** 连续消息分组：决定四角圆角，WhatsApp 只在整组外侧留大圆角 */
  group?: "single" | "first" | "middle" | "last";
  /** 气泡内是否显示发送者名（单聊不需要，群聊/转发才要） */
  senderLabel?: string;
}

export interface WaBubbleResult {
  html: string;
  /** 去掉媒体占位前缀后的正文，供「复制 / 引用」用 */
  bodyText: string;
  mediaKind: WaMediaKind;
  /** 文件类消息的展示名，供预览/下载按钮用 */
  fileName: string;
  fileExt: string;
}

/* ------------------------------------------------------------ 文本清洗 */

/**
 * 剥掉早期同步残留的 WhatsApp 导出前缀：`[12/10 04:25] +54 9 3516 614-4216: `。
 * 这类前缀 WhatsApp Web 从不显示，留着的副作用是同一段话看起来重复好几遍。
 * 用全局替换，因为一条消息里可能拼了多段、每段前面都带前缀。
 */
export function stripImportMarkers(text: string): string {
  return (text || "")
    // ① 完整前缀："[12/10 04:25] +54 9 3516 614-4216: "
    .replace(/\[\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}\]\s*\+?[\d\s\-()]{6,}\s*:\s*/g, "")
    // ② 被换行截断、认不出冒号的前缀，至少把方括号时间戳去掉（译文里常见）
    .replace(/\[\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}\]\s*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ------------------------------------------------------------------ 时间 */
export function waClock(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 日期分隔胶囊文案：今天 / 昨天 / 2026年12月7日 */
export function waDayLabel(iso: string | undefined, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (diffDays > 1 && diffDays < 7) return `星期${"日一二三四五六"[d.getDay()]}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/** yyyy-mm-dd，用于判断是否跨天插入日期胶囊 */
export function waDayKey(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/* ---------------------------------------------------------------- 状态勾 */

/**
 * 发送状态图标。WhatsApp Web 的语言是「勾」而不是文字：
 * 单灰勾=已发送、双灰勾=已送达、双蓝勾=已读、时钟=排队中、感叹号=失败。
 *
 * 失败消息不在这里画：按微信的做法，红色感叹号放在气泡外面的左侧，点它重发，
 * 见 waFailDotHtml。这里只给会话列表预览这类「没有气泡外空间」的位置用一个小号红点。
 */
export function waTicksHtml(status: string | undefined, out: boolean): string {
  if (!out) return "";
  const s = (status || "").toLowerCase();
  if (s === "queued" || s === "sending") {
    return `<span class="gg-wa-tick is-pending" title="待发送"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.4 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></span>`;
  }
  if (s === "recorded") {
    // 只在 CRM 里记了一笔、没有真正发到 WhatsApp：不能画勾，否则看着像「已发送」
    return `<span class="gg-wa-tick is-recorded" title="仅本地记录，未发到 WhatsApp"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3.5 8h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>`;
  }
  if (s === "failed") {
    return `<span class="gg-wa-tick is-failed" title="发送失败"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11" r=".85" fill="currentColor"/></svg></span>`;
  }
  const read = s === "read";
  const delivered = read || s === "delivered" || s === "accepted";
  const cls = read ? "is-read" : delivered ? "is-delivered" : "is-sent";
  const tip = read ? "已读" : delivered ? "已送达" : "已发送";
  // 双勾：用两条 path 叠出 WhatsApp 那个错开的勾形
  const paths = delivered
    ? `<path d="M1.6 8.6l3 3L11 4.6"/><path d="M6.1 8.6l3 3L15.4 4.6"/>`
    : `<path d="M2.6 8.6l3.4 3.4L14 4.8"/>`;
  return `<span class="gg-wa-tick ${cls}" title="${tip}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${paths}</svg></span>`;
}

/**
 * 失败消息的红色感叹号：画在气泡外侧左边（微信的位置），点它就是重发。
 * attribute 决定由谁接管点击：会话气泡用 data-gg-resend，待发队列用 data-ob-retry。
 */
export function waFailDotHtml(id: string, opts: { attribute?: "data-gg-resend" | "data-ob-retry"; error?: string } = {}): string {
  if (!id) return "";
  const reason = String(opts.error || "").replace(/\s+/gu, " ").trim().slice(0, 120);
  const tip = `${reason ? `发送失败：${reason}` : "发送失败"}，点击重发`;
  const attr = opts.attribute || "data-gg-resend";
  return `<button type="button" class="gg-wa-fail-dot" ${attr}="${escapeHtml(id)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.6"/><path d="M8 4.6v4"/><circle cx="8" cy="11.1" r=".95" fill="currentColor" stroke="none"/></svg></button>`;
}

/* ---------------------------------------------------------------- 文件卡 */
export interface WaFileVisual {
  fileName: string;
  ext: string;
  kind: "pdf" | "doc" | "xls" | "ppt" | "zip" | "txt";
  label: string;
  badge: string;
  previewable: boolean;
}

/** 从「正文前缀 + URL 末段」里推断文件名与类型 */
export function waParseFileVisual(url: string, contentText = ""): WaFileVisual {
  const mName = contentText.match(/^\[(?:文件|附件|图片|视频|语音|PDF|文档)\]\s*([^\n]+)/);
  let urlBase = "文件附件";
  try {
    urlBase = decodeURIComponent((url.split("?")[0].split("/").pop() || "").trim()) || "文件附件";
  } catch {
    // URL 里有非法 %xx 时 decodeURIComponent 会抛错，退化用原始末段
    urlBase = (url.split("?")[0].split("/").pop() || "文件附件").trim();
  }
  urlBase = urlBase.replace(/^wa_[0-9a-f]{8,}_?/i, "");
  const fileName = (mName?.[1] || urlBase || "文件附件").trim();
  const ext = ((fileName.split(".").pop() || urlBase.split(".").pop() || "") || "").toLowerCase();
  if (ext === "pdf") return { fileName, ext, kind: "pdf", label: "PDF 文档", badge: "PDF", previewable: true };
  if (["doc", "docx"].includes(ext)) return { fileName, ext, kind: "doc", label: "Word 文档", badge: "DOC", previewable: false };
  if (["xls", "xlsx", "csv"].includes(ext)) return { fileName, ext, kind: "xls", label: ext === "csv" ? "CSV 表格" : "Excel 表格", badge: ext.toUpperCase().slice(0, 4), previewable: ext === "csv" };
  if (["ppt", "pptx"].includes(ext)) return { fileName, ext, kind: "ppt", label: "PPT 演示", badge: "PPT", previewable: false };
  if (["zip", "rar", "7z"].includes(ext)) return { fileName, ext, kind: "zip", label: "压缩文件", badge: "ZIP", previewable: false };
  if (["txt", "md", "json", "log"].includes(ext)) return { fileName, ext, kind: "txt", label: "文本文件", badge: ext.toUpperCase().slice(0, 4), previewable: true };
  return { fileName, ext: ext || "file", kind: "txt", label: "文件附件", badge: (ext || "FILE").toUpperCase().slice(0, 4), previewable: false };
}

/**
 * 媒体类型判定。
 * 单位置猜 URL 后缀不可靠（媒体 URL 可能是 .enc / .bin / 无后缀），
 * 所以先看正文前缀（落库时写的 [图片]/[语音]/[视频]/[文件]），再用后缀兜底。
 */
export function waMediaKind(url: string, contentText = ""): WaMediaKind {
  const hint = contentText.match(/^\[(图片|视频|语音|文件|附件|PDF|文档)\]/)?.[1] || "";
  // 先看落库前缀：原图没同步下来（mediaUrl 为空）时也要认得出这是图片/视频，
  // 否则会退化成一条写着「[图片]」的纯文本气泡——这正是「预览难看」的主因。
  if (hint === "图片") return "image";
  if (hint === "视频") return "video";
  if (hint === "语音") return "voice";
  if (hint) return "file";
  if (!url) return "none";
  if (/\.(?:png|jpe?g|webp|gif|bmp|heic)(?:$|\?)/i.test(url)) return "image";
  if (/\.(?:ogg|opus|mp3|m4a|wav|aac|amr)(?:$|\?)/i.test(url)) return "voice";
  if (/\.(?:mp4|mov|3gp|mkv|webm)(?:$|\?)/i.test(url)) return "video";
  return "file";
}

/* ---------------------------------------------------------------- 系统提示 */

/**
 * WhatsApp 会在消息流里塞一些内部占位符（[call_log] / [ciphertext] / [e2e_notification] …）。
 * 网页版把它们渲染成居中的灰色系统行，而不是气泡；照搬即可，否则界面上全是方括号。
 */
export function waSystemNoteText(content: string | undefined): string | null {
  const raw = (content || "").trim();
  const m = raw.match(/^\[([a-z][a-z0-9_]*)\]$/i);
  if (!m) return null;
  const key = m[1].toLowerCase();
  if (key === "call_log") return "通话记录";
  const known = ["ciphertext", "e2e_notification", "notification_template", "protocol", "revoked", "deleted", "edited"];
  return known.includes(key) ? "系统消息" : null;
}

/* ------------------------------------------------------------------ 气泡 */

const GROUP_RADIUS: Record<NonNullable<WaBubbleOptions["group"]>, string> = {
  single: "",
  first: "g-first",
  middle: "g-middle",
  last: "g-last"
};

function mediaPad(raw: string) {
  // 引用卡片回显的正文形如 "> 发送人: 摘要\n正文"，媒体前缀要单独剥
  return raw;
}

/**
 * 渲染一条消息。产出结构与 WhatsApp Web 对齐：
 *   row → bubble（内部依次是 引用卡 / 媒体 / 正文 / 翻译 / 时间行）
 *        → hover 操作条（绝对定位在气泡外侧，不占布局）
 */
export function waBubbleHtml(msg: WaBubbleMessage, opts: WaBubbleOptions, ctx: { customerLabel?: string } = {}): WaBubbleResult {
  const out = opts.out;
  const url = msg.mediaUrl || "";
  // 系统占位符走居中灰字，不占气泡
  const sysNote = !url ? waSystemNoteText(msg.content) : null;
  if (sysNote) {
    return {
      html: `<div class="gg-wa-system" data-gg-msg-row="${escapeHtml(msg.id)}"><span>${sysNote === "通话记录" ? "📞 " : ""}${escapeHtml(sysNote)}${waClock(msg.createdAt) ? ` · ${escapeHtml(waClock(msg.createdAt))}` : ""}</span></div>`,
      bodyText: "",
      mediaKind: "none",
      fileName: "",
      fileExt: ""
    };
  }
  const rawContent = mediaPad((msg.content || "").trim());
  const kind = waMediaKind(url, rawContent);

  // 引用卡片：正文以 "> 发送人: 摘要\n正文" 开头
  let bodyText = rawContent;
  let quotedCardHtml = "";
  const quoteMatch = bodyText.match(/^>\s*([^:\n]{1,60}):\s*([^\n]+)\n([\s\S]*)$/);
  if (quoteMatch) {
    quotedCardHtml = `<div class="gg-wa-quoted-card" data-quote-sender="${escapeHtml(quoteMatch[1].trim())}"><strong>${escapeHtml(quoteMatch[1].trim())}</strong><div>${escapeHtml(quoteMatch[2].trim())}</div></div>`;
    bodyText = quoteMatch[3].trim();
  }

  // 媒体占位前缀（[图片] / [文件] xxx.pdf）本质是落库时补的假正文，展示时要剥掉
  if (kind !== "none") {
    bodyText = bodyText.replace(/^\[(?:图片|视频|语音|文件|附件|PDF|文档)\]\s*[^\n]*(?:\n|$)/, "").trim();
  }

  // 早期同步把 WhatsApp 的「[12/10 04:25] +54 9 3516 614-4216: 」导出前缀一起写进了正文，
  // 网页端不会显示这串东西，留着既难看又让同一段话看着像重复。渲染时剥掉。
  // 一条消息里可能拼了好几段（每段前面都带这个前缀），所以用全局替换而不是只剥开头。
  const cleaned = stripImportMarkers(bodyText);
  if (cleaned) bodyText = cleaned;

  const cached = opts.cachedSrc || "";
  const srcAttr = cached ? `src="${escapeHtml(cached)}"` : `data-gg-auth-media="${escapeHtml(url)}"`;
  const clock = waClock(msg.createdAt);
  const outStatus = String(msg.status || "").toLowerCase();
  // 只有「纯文本 + 失败」能一键重发（后端 /resend 对附件只回「请重新选择文件发送」）。
  // 能重发的画气泡外侧红点；附件失败仍留在时间行画一个不可点的红叹号，至少让人看出没发出去。
  const failedOut = out && outStatus === "failed" && Boolean(msg.id);
  const canResend = failedOut && !msg.mediaUrl && Boolean(bodyText);
  const ticks = canResend ? "" : waTicksHtml(msg.status, out);

  let mediaHtml = "";
  let fileName = "";
  let fileExt = "";
  let isMediaOnly = false;

  // 原图没同步下来（mediaUrl 空）时不画空白框：给一张说明卡，告诉用户点哪里重拉，
  // 否则界面上只剩一条写着「[图片]」的纯文字，看着像消息同步坏了。
  const missingMedia = (icon: string, label: string) =>
    `<div class="gg-wa-media-missing" role="note"><span class="gg-wa-media-missing-ico" aria-hidden="true">${icon}</span><span class="gg-wa-media-missing-txt">${escapeHtml(label)}</span><span class="gg-wa-media-missing-hint">点顶部「同步对话」可重拉</span></div>`;

  if (kind === "image") {
    isMediaOnly = !bodyText;
    mediaHtml = url
      ? `<button type="button" class="gg-wa-media-frame" data-gg-lightbox="image" data-gg-media-url="${escapeHtml(url)}" aria-label="查看大图">
      <img ${srcAttr} alt="图片" loading="lazy">
    </button>`
      : missingMedia("🖼", "图片未同步");
  } else if (kind === "video") {
    isMediaOnly = !bodyText;
    mediaHtml = url
      ? `<button type="button" class="gg-wa-media-frame gg-wa-video-frame" data-gg-lightbox="video" data-gg-media-url="${escapeHtml(url)}" aria-label="播放视频">
      <video ${srcAttr} preload="metadata" playsinline muted></video>
      <span class="gg-wa-video-play" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5.2v13.6L19 12z" fill="currentColor"/></svg></span>
    </button>`
      : missingMedia("🎬", "视频未同步");
  } else if (kind === "voice") {
    isMediaOnly = !bodyText;
    mediaHtml = url
      ? `<div class="gg-wa-voice" data-gg-voice="${escapeHtml(url)}" role="group" aria-label="语音消息">
      <button type="button" class="gg-wa-voice-play" data-gg-voice-toggle aria-label="播放语音">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path class="gg-wa-voice-icon-play" d="M9 5.6v12.8L19 12z" fill="currentColor"/><g class="gg-wa-voice-icon-pause"><rect x="8" y="5.6" width="3.2" height="12.8" rx="1.1" fill="currentColor"/><rect x="13.4" y="5.6" width="3.2" height="12.8" rx="1.1" fill="currentColor"/></g></svg>
      </button>
      <div class="gg-wa-voice-wave" data-gg-voice-wave aria-hidden="true"></div>
      <span class="gg-wa-voice-dur" data-gg-voice-dur>--:--</span>
    </div>`
      : missingMedia("🎙", "语音未同步");
  } else if (kind === "file") {
    const fv = waParseFileVisual(url, rawContent);
    fileName = fv.fileName;
    fileExt = fv.ext;
    const captionHtml = bodyText ? `<div class="gg-wa-file-caption">${escapeHtml(bodyText)}</div>` : "";
    const extUpper = (fv.ext || "").toUpperCase();
    // 「PDF 文档 · PDF」这种重复没必要：标签里已经带了扩展名就只显示标签
    const subLabel = extUpper && !fv.label.toUpperCase().includes(extUpper) ? `${fv.label} · ${extUpper}` : fv.label;
    mediaHtml = `<div class="gg-wa-file-card">
      <div class="gg-wa-file-main">
        <div class="gg-wa-file-icon ${fv.kind}">${escapeHtml(fv.badge)}</div>
        <div class="gg-wa-file-meta">
          <div class="gg-wa-file-name" title="${escapeHtml(fv.fileName)}">${escapeHtml(fv.fileName)}</div>
          <div class="gg-wa-file-sub">${escapeHtml(url ? subLabel : `${subLabel} · 未同步`)}</div>
        </div>
        ${url ? `<button type="button" class="gg-wa-file-dl" data-gg-file-download="${escapeHtml(url)}" data-gg-file-name="${escapeHtml(fv.fileName)}" data-gg-file-ext="${escapeHtml(fv.ext)}" title="下载" aria-label="下载">
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="M7.5 10.5L12 15l4.5-4.5"/><path d="M5 18.5h14"/></svg>
        </button>` : ""}
      </div>
      ${captionHtml}
      ${fv.previewable && url ? `<div class="gg-wa-file-foot"><button type="button" class="gg-wa-file-btn" data-gg-file-preview="${escapeHtml(url)}" data-gg-file-name="${escapeHtml(fv.fileName)}" data-gg-file-ext="${escapeHtml(fv.ext)}">预览</button></div>` : ""}
    </div>`;
  }

  const translatedClean = stripImportMarkers(msg.contentTranslated || "");
  const transHtml = translatedClean
    ? `<div class="gg-wa-bubble-trans"><span class="gg-wa-trans-dot" aria-hidden="true"></span>${waRichText(translatedClean)}</div>`
    : "";
  // 有正文时把时间「浮」在最后一行右端（WhatsApp 的经典处理：短消息时间与正文同一行，
  // 挤不下才掉到下一行）；纯媒体消息没有正文可浮，时间单独一行压在气泡右下角。
  // 时间统一放在正文之后、气泡右下角。试过 WhatsApp 的「与正文同行」排法（float + 占位），
  // 在本项目的 fit-content + word-break:break-word 组合下 max-content 会被压成 min-content，
  // 短句必然换行、反而更丑；这里选择「独立一行右对齐」的稳定版，视觉上同样贴角。
  const timeInline = `<span class="gg-wa-bubble-time" data-gg-time>${escapeHtml(clock)}${ticks}</span>`;
  const textHtml = bodyText ? `<div class="gg-wa-bubble-text">${waRichText(bodyText)}</div>` : "";
  const timeRowHtml = `<div class="gg-wa-bubble-timerow">${timeInline}</div>`;
  const senderHtml = opts.senderLabel ? `<div class="gg-wa-bubble-sender">${escapeHtml(opts.senderLabel)}</div>` : "";

  const classes = ["gg-wa-bubble", out ? "out" : "in"];
  if (GROUP_RADIUS[opts.group || "single"]) classes.push(GROUP_RADIUS[opts.group || "single"]);
  if (kind === "image" || kind === "video") classes.push("is-media-bubble");
  if (kind === "voice") classes.push("is-voice-bubble");
  if (!bodyText && kind !== "file") classes.push("is-tight");

  const senderLabel = out ? "我" : (ctx.customerLabel || "客户");
  const quotePreview = (bodyText || (kind !== "none" ? "[媒体附件]" : "")).replace(/\s+/g, " ").slice(0, 120);
  const actions = `<div class="gg-wa-msg-actions">
      <button type="button" class="gg-wa-msg-act quote" title="引用" data-gg-quote-id="${escapeHtml(msg.id)}" data-gg-quote-wa="${escapeHtml(msg.waMessageId || "")}" data-gg-quote-sender="${escapeHtml(senderLabel)}" data-gg-quote-text="${escapeHtml(quotePreview)}">引用</button>
      ${bodyText ? `<button type="button" class="gg-wa-msg-act" title="复制" data-gg-copy-msg="${escapeHtml(bodyText)}">复制</button>` : ""}
      ${bodyText ? `<button type="button" class="gg-wa-msg-act trans" title="翻译" data-gg-trans-msg="${escapeHtml(msg.id)}">翻译</button>` : ""}
    </div>`;
  const st = outStatus;
  // 失败已由红色感叹号承担（点它就重发）；这里只保留「为什么还没发出去」的说明，
  // 那些状态没有可点的感叹号，纯靠文字解释才不会让人以为消息丢了。
  const resendHtml = out && ["queued", "recorded"].includes(st) && !msg.mediaUrl && bodyText
    ? `<div class="gg-wa-ob-fail"><span>${st === "queued" ? "等待 WhatsApp 连接后发出" : "只在 CRM 记录，未发到 WhatsApp"}</span></div>`
    : "";

  const html = `<div class="gg-wa-row ${out ? "out" : "in"}" data-gg-msg-row="${escapeHtml(msg.id)}">
    <div class="gg-wa-bubble-wrap">
      ${canResend ? waFailDotHtml(msg.id) : ""}
      <div class="${classes.join(" ")}">${senderHtml}${quotedCardHtml}${mediaHtml}${textHtml}${transHtml}${timeRowHtml}</div>
      ${actions}
      ${resendHtml}
    </div>
  </div>`;

  return { html, bodyText, mediaKind: kind, fileName, fileExt };
}
