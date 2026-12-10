import whatsappWeb from "whatsapp-web.js";
import type { Client as WhatsAppClient, Message } from "whatsapp-web.js";
import qrcode from "qrcode-terminal";
import twilio from "twilio";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WhatsAppBinding, WhatsAppMessage } from "./types.js";

const { Client, LocalAuth, MessageMedia } = whatsappWeb;

export const WA_MEDIA_DIR = path.resolve("./data/wa-media");
const WA_MEDIA_RETENTION_MS = Math.max(1, Number(process.env.WA_MEDIA_RETENTION_DAYS || 30)) * 24 * 3600 * 1000;
const WA_MEDIA_MAX_BYTES = Math.max(50, Number(process.env.WA_MEDIA_MAX_MB || 500)) * 1024 * 1024;
/**
 * 图片「真图」的最小体积。
 * WhatsApp 的消息里自带一份低分辨率预览（缩略图），通常只有几百字节到几 KB，
 * 而一张真图至少十几 KB。之前不看体积，抓到预览就当成媒体存了下来，
 * 结果聊天里显示的全是 32×72 的模糊小方块 —— 这才是「图片大小不对」的根因。
 */
export const WA_IMAGE_MIN_REAL_BYTES = 12 * 1024;
let lastMediaSweepAt = 0;

// 定期清理过期与超配额的媒体缓存文件（默认保留 30 天 + 总量封顶 500 MB，按最老文件优先淘汰，防磁盘被图片/视频撑爆）
export function cleanupWaMediaDir(force = false): { removedCount: number; freedBytes: number; remainingBytes: number } {
  const now = Date.now();
  if (!force && now - lastMediaSweepAt < 10 * 60 * 1000) {
    return { removedCount: 0, freedBytes: 0, remainingBytes: 0 };
  }
  lastMediaSweepAt = now;
  if (!fs.existsSync(WA_MEDIA_DIR)) return { removedCount: 0, freedBytes: 0, remainingBytes: 0 };

  let removedCount = 0;
  let freedBytes = 0;
  const files: Array<{ full: string; size: number; mtimeMs: number }> = [];

  for (const name of fs.readdirSync(WA_MEDIA_DIR)) {
    const full = path.join(WA_MEDIA_DIR, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      if (now - st.mtimeMs > WA_MEDIA_RETENTION_MS) {
        fs.unlinkSync(full);
        removedCount += 1;
        freedBytes += st.size;
      } else {
        files.push({ full, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {}
  }

  let totalBytes = files.reduce((acc, f) => acc + f.size, 0);
  if (totalBytes > WA_MEDIA_MAX_BYTES) {
    files.sort((a, b) => a.mtimeMs - b.mtimeMs); // 最老的优先清理
    for (const f of files) {
      if (totalBytes <= WA_MEDIA_MAX_BYTES) break;
      try {
        fs.unlinkSync(f.full);
        totalBytes -= f.size;
        removedCount += 1;
        freedBytes += f.size;
      } catch {}
    }
  }
  if (removedCount > 0) {
    console.log(`[whatsapp] 媒体缓存自动清理完成：删除 ${removedCount} 个旧文件，释放 ${(freedBytes / (1024 * 1024)).toFixed(2)} MB`);
  }
  return { removedCount, freedBytes, remainingBytes: totalBytes };
}

function mimeToExt(mime: string, fallbackName?: string): string {
  const fromName = fallbackName ? path.extname(fallbackName).replace(/[^.a-zA-Z0-9]/g, "").toLowerCase() : "";
  if (fromName && fromName.length <= 8) return fromName;
  const clean = String(mime || "").split(";")[0].trim().toLowerCase();
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "audio/ogg": ".ogg",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/aac": ".aac",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "application/pdf": ".pdf",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.ms-excel": ".xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/zip": ".zip",
    "text/plain": ".txt",
    "text/csv": ".csv"
  };
  return map[clean] || ".bin";
}

export function saveWaMediaBuffer(
  buffer: Buffer,
  mimetype: string,
  originalName?: string,
  stableKey?: string,
  replaceExisting = false
): { mediaUrl: string; mediaType: string; fileName: string; storedName: string } {
  fs.mkdirSync(WA_MEDIA_DIR, { recursive: true });
  const ext = mimeToExt(mimetype, originalName);
  const hash = stableKey
    ? createHash("sha1").update(stableKey).digest("hex").slice(0, 16)
    : `${Date.now()}_${randomBytes(5).toString("hex")}`;
  const storedName = `wa_${hash}${ext}`;
  const fullPath = path.join(WA_MEDIA_DIR, storedName);
  // replaceExisting：同一个 stableKey 之前可能存的是预览缩略图，这次拿到了原图，要就地覆盖
  if (replaceExisting || !fs.existsSync(fullPath)) {
    fs.writeFileSync(fullPath, buffer);
    cleanupWaMediaDir(false);
  }
  const cleanFileName = String(originalName || "").trim() || storedName;
  return {
    mediaUrl: `/api/whatsapp/gg/media/${encodeURIComponent(storedName)}`,
    mediaType: String(mimetype || "application/octet-stream").split(";")[0].trim(),
    fileName: cleanFileName,
    storedName
  };
}

const WA_VIDEO_SEND_LIMIT_BYTES = 16 * 1024 * 1024;
const WA_VIDEO_TARGET_BYTES = 15 * 1024 * 1024;
// 入站媒体缓存（下载到本机 media 目录供预览）上限，与发送侧 30MB 口径保持一致
const WA_INBOUND_MEDIA_CACHE_LIMIT_BYTES = 30 * 1024 * 1024;

/**
 * WhatsApp 只收 ≤16MB 的视频（硬限制，超了页面直接拒发）。
 * 手机拍的 26MB / 40MB 视频在发之前用 ffmpeg 逐档压到 15MB 以内，保住「对方能直接点开播放」；
 * 三档都压不下来（超长视频）返回 null，由调用方降级为「文档」发送（文档上限 100MB）。
 */
export async function compressVideoForWhatsapp(
  base64Data: string,
  fileName: string,
  opts: { transcodeOnly?: boolean } = {}
): Promise<{ base64: string; sizeMb: number; fromMb: number } | null> {
  const { execFileSync } = await import("node:child_process");
  fs.mkdirSync(WA_MEDIA_DIR, { recursive: true });
  const sourceBytes = Buffer.from(base64Data, "base64");
  const fromMb = Number((sourceBytes.length / 1024 / 1024).toFixed(1));
  const src = path.join(
    WA_MEDIA_DIR,
    `tmp_vid_${Date.now()}_${randomBytes(4).toString("hex")}${path.extname(fileName) || ".mp4"}`
  );
  fs.writeFileSync(src, sourceBytes);
  // 读时长（秒）：码率要按「时长 → 目标字节」反算，否则长视频永远压不进 15MB
  let durationSec = 0;
  try {
    const probed = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", src],
      { timeout: 20_000 }
    ).toString().trim();
    durationSec = Number(probed) || 0;
  } catch {
    durationSec = 0;
  }
  durationSec = Math.max(durationSec, 1);

  // 只换容器/编码（iPhone 的 .mov HEVC、安卓的 3gp）：体积本来就不大，用 CRF 保持画质，
  // 不做按码率硬压，否则 3MB 的小视频会被「压」成 13MB 反而更难发。
  if (opts.transcodeOnly) {
    const out = `${src}.${Date.now() % 100000}.mp4`;
    try {
      execFileSync(
        "ffmpeg",
        [
          "-y", "-i", src,
          "-vf", "scale=min(1280\\,iw):-2",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
          "-pix_fmt", "yuv420p", "-movflags", "+faststart",
          "-c:a", "aac", "-b:a", "96k",
          out
        ],
        { stdio: "ignore", timeout: 180_000 }
      );
      const buf = fs.readFileSync(out);
      if (buf.length > 0 && buf.length <= WA_VIDEO_TARGET_BYTES) {
        return {
          base64: buf.toString("base64"),
          sizeMb: Number((buf.length / 1024 / 1024).toFixed(1)),
          fromMb
        };
      }
    } catch {
      // ffmpeg 不可用或转码失败：交给下面的按码率流程兜底
    } finally {
      try { fs.unlinkSync(out); } catch {}
    }
  }

  // 码率反算：目标 15MB（乘 0.9 留余量），再按时长摊到每秒。
  // 60s → ~1.8Mbps / 120s → ~900kbps / 180s → ~600kbps / 300s → ~360kbps
  const budgetKbps = Math.floor(((WA_VIDEO_TARGET_BYTES * 8) / 1024 / durationSec) * 0.9);
  const pickWidth = (kbps: number) => (kbps >= 900 ? 1280 : kbps >= 480 ? 854 : 640);

  // 最多两次：先按算出来的码率来，还是超标就把码率再砍 35%、分辨率降一档
  const attempts = [1, 0.65].map((factor, i) => {
    const videoKbps = Math.max(180, Math.round(budgetKbps * factor));
    return {
      width: (i === 0 ? pickWidth(videoKbps) : Math.min(pickWidth(videoKbps), 854)).toString(),
      videoKbps,
      audioKbps: videoKbps >= 900 ? 96 : 64
    };
  });

  try {
    for (const a of attempts) {
      const out = `${src}.${Date.now() % 100000}.mp4`;
      try {
        execFileSync(
          "ffmpeg",
          [
            "-y", "-i", src,
            "-vf", `scale=min(${a.width}\\,iw):-2`,
            "-c:v", "libx264", "-preset", "veryfast",
            "-b:v", `${a.videoKbps}k`,
            "-maxrate", `${Math.round(a.videoKbps * 1.2)}k`,
            "-bufsize", `${Math.round(a.videoKbps * 2)}k`,
            "-c:a", "aac", "-b:a", `${a.audioKbps}k`,
            "-movflags", "+faststart",
            out
          ],
          { stdio: "ignore", timeout: 150_000 }
        );
        if (!fs.existsSync(out)) continue;
        const outBuf = fs.readFileSync(out);
        try { fs.unlinkSync(out); } catch {}
        if (outBuf.length <= WA_VIDEO_TARGET_BYTES) {
          return {
            base64: outBuf.toString("base64"),
            sizeMb: Number((outBuf.length / 1024 / 1024).toFixed(1)),
            fromMb
          };
        }
      } catch {
        try { fs.unlinkSync(out); } catch {}
      }
    }
    return null;
  } finally {
    try { fs.unlinkSync(src); } catch {}
  }
}

async function downloadMediaDirectlyViaPage(
  pupPage: { evaluate: (...args: any[]) => Promise<any> } | undefined,
  msgId: string
): Promise<{ data: string; mimetype: string; filename?: string | null; isThumb?: boolean } | null> {
  if (!pupPage || !msgId) return null;
  try {
    const res = await pupPage.evaluate(async (id: string, minRealImageBytes: number) => {
      const w = window as unknown as {
        require?: (mod: string) => any;
        WWebJS?: { arrayBufferToBase64Async?: (buf: ArrayBuffer) => Promise<string> };
      };
      const MsgCol = w.require?.("WAWebCollections")?.Msg;
      const msg = MsgCol?.get?.(id) || (await MsgCol?.getMessagesById?.([id]))?.messages?.[0];
      if (!msg) return null;

      const blobToBase64 = (blob: Blob) =>
        new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const out = String(reader.result || "");
            resolve(out.includes(",") ? out.split(",").pop() || "" : out);
          };
          reader.onerror = () => reject(new Error("blob read failed"));
          reader.readAsDataURL(blob);
        });

      const bufToBase64 = async (ab: ArrayBuffer) => {
        if (w.WWebJS?.arrayBufferToBase64Async) {
          return w.WWebJS.arrayBufferToBase64Async(ab);
        }
        return blobToBase64(new Blob([ab]));
      };

      const mimetype = String(
        msg.mimetype
        || (msg.type === "ptt" || msg.type === "audio"
          ? "audio/ogg"
          : msg.type === "video"
            ? "video/mp4"
            : msg.type === "image" || msg.type === "sticker"
              ? "image/jpeg"
              : "application/octet-stream")
      );
      const filename = String(msg.filename || "");
      // 预览缩略图也长得像「图片 Blob」，只能按体积区分：真图 >= 12KB，预览通常几百字节
      const isRealEnough = (size: number, mime: string) =>
        !(String(mime || "").startsWith("image/") && size < minRealImageBytes);

      const diag: string[] = [];
      // 1. 优先触发 WhatsApp 原生下载并直接读取本地已解密 Blob（绕过损坏的 downloadQpl）
      try {
        diag.push(`stage=${msg.mediaData?.mediaStage || "none"}`);
        if (msg.mediaData && msg.mediaData.mediaStage !== "RESOLVED" && typeof msg.downloadMedia === "function") {
          await msg.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 });
          diag.push(`afterDl=${msg.mediaData?.mediaStage || "none"}`);
        }
        const mediaBlob = msg.mediaData?.mediaBlob;
        if (mediaBlob) {
          diag.push("hasMediaBlob");
          if (typeof mediaBlob.forceToBlob === "function") {
            const b = mediaBlob.forceToBlob();
            if (b instanceof Blob && b.size > 0) {
              if (!isRealEnough(b.size, b.type || mimetype)) {
                diag.push(`blobThumb=${b.size}`);
              } else {
                const data = await blobToBase64(b);
                if (data) return { data, mimetype: b.type || mimetype, filename };
              }
            }
          }
          if (typeof mediaBlob.url === "function") {
            const u = mediaBlob.url();
            if (u) {
              const r = await fetch(u);
              if (r.ok) {
                const b = await r.blob();
                if (b.size > 0) {
                  if (!isRealEnough(b.size, b.type || mimetype)) {
                    diag.push(`urlThumb=${b.size}`);
                  } else {
                    const data = await blobToBase64(b);
                    if (data) return { data, mimetype: b.type || mimetype, filename };
                  }
                }
              }
            }
          }
        }
        if (msg.mediaData?.renderableUrl) {
          diag.push("hasRenderableUrl");
          const r = await fetch(msg.mediaData.renderableUrl);
          if (r.ok) {
            const b = await r.blob();
            if (b.size > 0) {
              if (!isRealEnough(b.size, b.type || mimetype)) {
                diag.push(`renderableThumb=${b.size}`);
              } else {
                const data = await blobToBase64(b);
                if (data) return { data, mimetype: b.type || mimetype, filename };
              }
            }
          }
        }
      } catch (e1) {
        diag.push(`s1Err=${e1 instanceof Error ? e1.message : String(e1)}`);
      }

      // 2. 兜底：用万能 Proxy downloadQpl 调用 WAWebDownloadManager.downloadAndMaybeDecrypt
      try {
        const dm = w.require?.("WAWebDownloadManager")?.downloadManager;
        const mmsTypes = w.require?.("WAWebMmsMediaTypes");
        if (dm?.downloadAndMaybeDecrypt && msg.directPath && msg.mediaKey) {
          const qplProxy: any = new Proxy({}, { get: () => () => qplProxy });
          const resolvedType = mmsTypes?.msgToMediaType
            ? mmsTypes.msgToMediaType({ type: msg.type, isGif: Boolean(msg.isGif) })
            : msg.type;
          const decrypted = await dm.downloadAndMaybeDecrypt({
            directPath: msg.directPath,
            encFilehash: msg.encFilehash,
            filehash: msg.filehash,
            mediaKey: msg.mediaKey,
            mediaKeyTimestamp: msg.mediaKeyTimestamp,
            type: resolvedType,
            // 少了 mimetype 会被校验拦下：`Unexpected mimetype application/octet-stream for media type image`
            mimetype,
            signal: new AbortController().signal,
            downloadQpl: qplProxy
          });
          if (decrypted) {
            const data = await bufToBase64(decrypted);
            if (data) return { data, mimetype, filename };
          }
        } else {
          diag.push(`noDmOrKey(dm=${Boolean(dm?.downloadAndMaybeDecrypt)},dp=${Boolean(msg.directPath)},mk=${Boolean(msg.mediaKey)})`);
        }
      } catch (e2) {
        diag.push(`s2Err=${e2 instanceof Error ? e2.message : String(e2)}`);
      }

      // 3. 图片/贴纸最终兜底：使用消息自带 base64 预览缩略图。
      //    必须打上 isThumb —— 调用方据此再试一次真下载，也据此决定要不要覆盖磁盘上的旧文件。
      if ((msg.type === "image" || msg.type === "sticker") && typeof msg.body === "string" && msg.body.length > 60) {
        return { data: msg.body, mimetype: "image/jpeg", filename, isThumb: true };
      }
      return { data: "", mimetype, filename, diag: diag.join("; ") };
    }, msgId, WA_IMAGE_MIN_REAL_BYTES);
    if (res && !res.data && (res as { diag?: string }).diag) {
      console.warn(`[whatsapp] 直读媒体未拿到数据 (${msgId}): ${(res as { diag?: string }).diag}`);
      return null;
    }
    return res && res.data ? res : null;
  } catch (e) {
    console.warn("[whatsapp] 页面直读媒体失败:", e instanceof Error ? e.message : e);
    return null;
  }
}

async function downloadAndSaveWaMedia(
  message: Message
): Promise<{ mediaUrl: string; mediaType: string; fileName: string } | null> {
  if (!message.hasMedia) return null;
  const stableKey = message.id?._serialized || "";
  try {
    // 命中磁盘缓存直接复用，避免重复同步时反复向 WhatsApp 拉取大文件
    if (stableKey && fs.existsSync(WA_MEDIA_DIR)) {
      const prefix = `wa_${createHash("sha1").update(stableKey).digest("hex").slice(0, 16)}.`;
      const hit = fs.readdirSync(WA_MEDIA_DIR).find((f) => f.startsWith(prefix));
      if (hit) {
        const fullPath = path.join(WA_MEDIA_DIR, hit);
        const sizeOnDisk = fs.statSync(fullPath).size;
        // 之前存下的是预览缩略图（几百字节/几 KB）时不能当缓存命中，要重新拉原图覆盖它
        const looksPlaceholder = /\.(?:jpe?g|png|webp|gif)$/iu.test(hit) && sizeOnDisk < WA_IMAGE_MIN_REAL_BYTES;
        if (!looksPlaceholder) {
          const ext = path.extname(hit).toLowerCase();
          const extMime: Record<string, string> = {
            ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif",
            ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
            ".mp4": "video/mp4", ".webm": "video/webm", ".pdf": "application/pdf",
            ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          };
          return {
            mediaUrl: `/api/whatsapp/gg/media/${encodeURIComponent(hit)}`,
            mediaType: extMime[ext] || "application/octet-stream",
            fileName: String((message as unknown as { _data?: { filename?: string } })._data?.filename || hit)
          };
        }
        console.log(`[whatsapp] 媒体缓存是预览缩略图(${sizeOnDisk}B)，重新抓原图: ${hit}`);
      }
    }

    // 新版 WhatsApp Web 下 message.downloadMedia() 易抛 `r` 并拖慢接收；优先走原生 Blob / Proxy QPL 直读（毫秒级）
    let media: { data: string; mimetype?: string; filename?: string | null; isThumb?: boolean } | undefined | null;
    const pupPage = (message as unknown as { client?: { pupPage?: any } }).client?.pupPage;
    if (pupPage && stableKey) {
      media = await Promise.race([
        downloadMediaDirectlyViaPage(pupPage, stableKey),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000))
      ]);
    }
    if (!media || !media.data || media.isThumb) {
      // 直读只拿到预览缩略图时，再走一次 whatsapp-web.js 的官方下载：它会把原图解密落盘
      try {
        const official = await Promise.race([
          message.downloadMedia(),
          new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 8000))
        ]);
        if (official?.data) {
          const officialBytes = Buffer.from(official.data, "base64").length;
          const currentBytes = media?.data ? Buffer.from(media.data, "base64").length : 0;
          if (!media?.data || officialBytes > currentBytes) {
            media = {
              data: official.data,
              mimetype: official.mimetype || media?.mimetype,
              filename: official.filename || media?.filename,
              isThumb: false
            };
          }
        }
      } catch {
        // 官方下载也会抛，保留手里那份（可能只是缩略图）
      }
    }

    if (!media || !media.data) return null;
    const buf = Buffer.from(media.data, "base64");
    if (buf.length > WA_INBOUND_MEDIA_CACHE_LIMIT_BYTES) return null;
    // 之前可能已经存过同一消息的缩略图：这次拿到真图就必须覆盖
    const saved = saveWaMediaBuffer(buf, media.mimetype || "application/octet-stream", media.filename || undefined, stableKey || undefined, !media.isThumb);
    return { mediaUrl: saved.mediaUrl, mediaType: saved.mediaType, fileName: saved.fileName };
  } catch (e) {
    console.warn("[whatsapp] 下载媒体附件失败:", e instanceof Error ? e.message : e);
    return null;
  }
}

export interface InboundWhatsappEvent {
  phone: string;
  waChatId: string;
  senderName: string;
  body: string;
  waMessageId: string;
  timestampIso: string;
  mediaUrl?: string;
  mediaType?: string;
  fileName?: string;
}

/**
 * 出站消息事件（本账号发出的消息，含从手机端发出的）。
 *
 * whatsapp-web.js 的 `message` 事件只覆盖「别人发给我」，自己从手机或其他设备发出去的
 * 消息既不会触发 message，也不会走 sendMessage 的返回值，所以聊天记录里永远缺这一半。
 * `message_create` 能拿到本账号的消息（fromMe），补上这条链路。
 */
export interface OutboundWhatsappEvent {
  phone: string;
  waChatId: string;
  body: string;
  waMessageId: string;
  timestampIso: string;
  ack: number;
  mediaUrl?: string;
  mediaType?: string;
  fileName?: string;
}

/**
 * 送达回执事件。
 *
 * 之前这套系统只记录「已发送」——出站消息落库时 status 写死 sent，也从不监听
 * whatsapp-web.js 的 message_ack 事件，所以界面永远停在单灰勾，用户看不到
 * 「已送达 / 已读」。这里把 ack 归一化成四个语义状态抛给上层。
 */
export interface WhatsappAckEvent {
  waMessageId: string;
  status: WhatsappAckStatus;
  /** whatsapp-web.js 原始 ack 值：-1 失败 / 0 待发 / 1 服务器 / 2 送达 / 3 已读 / 4 已播放 */
  raw: number;
}

export type WhatsappAckStatus = "sent" | "delivered" | "read" | "failed";

/** whatsapp-web.js 的发送结果里取真实消息 id（回执靠它匹配） */
function sentMessageId(sent: unknown): string {
  const id = (sent as { id?: { _serialized?: string } } | null | undefined)?.id;
  return String(id?._serialized || "");
}

/**
 * whatsapp-web.js 的 ack 数值 → 语义状态。
 * 1.x：-1 失败 / 0 待发 / 1 已到服务器 / 2 已送达 / 3 已读 / 4 对方已播放。
 * 不同底层版本 1 与 2 的含义偶有互换，所以 1 按「已发送」、2 按「已送达」保守处理，
 * 3 以上才认「已读」。
 */
export function ackToStatus(raw: number | string | undefined): WhatsappAckStatus {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return "sent";
  if (n < 0) return "failed";
  if (n >= 3) return "read";
  if (n >= 2) return "delivered";
  return "sent";
}

/** 状态只允许前进，不允许回退（ack 事件可能乱序到达） */
export function ackRank(status: string | undefined): number {
  switch ((status || "").toLowerCase()) {
    case "failed":
      return 1;
    case "queued":
    case "sending":
    case "recorded":
      return 0;
    case "sent":
      return 2;
    case "delivered":
      return 3;
    case "read":
      return 4;
    default:
      return 0;
  }
}

export interface SyncedWhatsappChat {
  phone: string;
  waChatId: string;
  customerName: string;
  unread: number;
  updatedAt: string;
  messages: Array<{
    sender: "me" | "customer";
    channel: string;
    text: string;
    time: string;
    /** 精确 epoch 秒；同步入库优先用它，避免同一分钟的多条消息被压成同一时刻 */
    ts?: number;
    waMessageId: string;
    /** 原始 ack：同步时用来校准历史消息的「已送达 / 已读」 */
    ack?: number;
    mediaUrl?: string;
    mediaType?: string;
    fileName?: string;
  }>;
}

/** 页面内反射用的最小 puppeteer 接口（只要 evaluate 就够） */
type RawPageReader = { evaluate: <T, A extends unknown[]>(fn: (...args: A) => T, ...args: A) => Promise<T> };

interface RawPageMessage {
  id: string;
  fromMe: boolean;
  type: string;
  text: string;
  t: number;
  hasMedia: boolean;
  fileName: string;
  mimetype: string;
  ack: number;
}

interface RawPageChat {
  rawChatId: string;
  phoneDigits: string;
  customerName: string;
  unread: number;
  timestamp: number;
  messages: RawPageMessage[];
}

function formatWaMessageText(message: Message): string {
  const raw = String(message.body || "").trim();
  if (raw) return raw;
  const t = String(message.type || "").toLowerCase();
  if (t === "e2e_notification" || t === "notification_template" || t === "gp2" || t === "protocol" || t === "ciphertext" || t === "revoked") {
    return "";
  }
  const typeLabels: Record<string, string> = {
    image: "[图片]",
    video: "[视频]",
    ptt: "[语音消息]",
    audio: "[音频]",
    document: "[文件/附件]",
    sticker: "[表情贴纸]",
    location: "[位置信息]",
    vcard: "[联系人名片]",
    call_log: "[通话记录]"
  };
  if (typeLabels[t]) return typeLabels[t];
  if (message.hasMedia) return "[媒体/附件]";
  return "";
}

// WhatsApp Web 客户端管理器（含：低失败率扫码优化、低内存参数+失败强杀清理、心跳保活+断线自动重连+重启免扫码恢复）
class WhatsAppWebManager {
  private static readonly QR_IDLE_TIMEOUT_MS = 3 * 60 * 1000; // 未扫码 3 分钟自动退出浏览器
  private static readonly AUTH_SYNC_TIMEOUT_MS = 3 * 60 * 1000; // 扫码后同步超过 3 分钟卡死自动回收
  private static readonly HEARTBEAT_INTERVAL_MS = 45 * 1000; // 已连接后每 45 秒探测一次连接活性
  private static readonly MAX_RECONNECT_ATTEMPTS = 3; // 异常断线自动重连次数上限
  private static readonly IDLE_HIBERNATE_MS = Math.max(10, Number(process.env.WA_IDLE_HIBERNATE_MINUTES || 120)) * 60 * 1000; // 默认闲置 2 小时自动休眠回收浏览器（保留登录态）

  private clients: Map<string, WhatsAppClient> = new Map();
  private statuses: Map<string, "connected" | "disconnected" | "qr-pending" | "authenticating" | "error"> = new Map();
  private lastErrors: Map<string, string> = new Map();
  private loadingInfo: Map<string, string> = new Map();
  private connectedPhones: Map<string, string> = new Map();
  private latestQr: Map<string, string> = new Map();
  private qrAttempts: Map<string, number> = new Map();
  private proxyByClient: Map<string, string> = new Map();
  private userByClient: Map<string, string> = new Map();
  private reconnectAttempts: Map<string, number> = new Map();
  private lastActivityAt: Map<string, number> = new Map();
  private hibernatedClients: Set<string> = new Set();
  private idleTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private heartbeatTimers: Map<string, ReturnType<typeof setInterval>> = new Map();
  private reconnectTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private qrCallbacks: Map<string, (qr: string) => void> = new Map();
  private readyCallbacks: Map<string, (phoneNumber: string) => void> = new Map();
  private disconnectCallbacks: Map<string, (reason: string) => void> = new Map();
  private messageCallbacks: Map<string, (msg: WhatsAppMessage) => void> = new Map();
  private inboundCallbacks: Map<string, (ev: InboundWhatsappEvent) => void> = new Map();
  private outboundCallbacks: Map<string, (ev: OutboundWhatsappEvent) => void> = new Map();
  private ackCallbacks: Map<string, (ev: WhatsappAckEvent) => void> = new Map();
  private createQueue: Promise<unknown> = Promise.resolve();
  private shutdownHookRegistered = false;
  private zombieSweepTimer: ReturnType<typeof setInterval> | null = null;

  private ensureShutdownHook(): void {
    if (this.shutdownHookRegistered) return;
    this.shutdownHookRegistered = true;
    const cleanup = () => {
      if (this.zombieSweepTimer) clearInterval(this.zombieSweepTimer);
      void this.closeAllClients(true);
    };
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);

    // 每 60 秒巡检一次：① 失活崩溃浏览器立即清理；② 长时间无人使用的活跃浏览器自动休眠回收内存（保留 LocalAuth 免重扫）
    this.zombieSweepTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, client] of Array.from(this.clients.entries())) {
        const pupBrowser = (client as unknown as { pupBrowser?: { isConnected?: () => boolean } }).pupBrowser;
        if (pupBrowser && typeof pupBrowser.isConnected === "function" && !pupBrowser.isConnected()) {
          console.warn(`[whatsapp] 巡检发现失活浏览器进程 ${id}，自动清理释放内存`);
          void this.destroyClientSafely(id, "disconnected", undefined, true);
          continue;
        }
        if (this.statuses.get(id) === "connected") {
          const lastAct = this.lastActivityAt.get(id) || now;
          if (now - lastAct >= WhatsAppWebManager.IDLE_HIBERNATE_MS) {
            console.log(`[whatsapp] 客户端 ${id} 已连续 ${Math.round((now - lastAct) / 60000)} 分钟无用户活跃，自动休眠关闭 Chrome 释放内存（保留登录态，下次使用自动唤醒）`);
            void this.hibernateClient(id, "idle_timeout");
          }
        }
      }
    }, 60 * 1000);
    this.zombieSweepTimer.unref?.();
  }

  private clearIdleTimer(clientId: string): void {
    const t = this.idleTimers.get(clientId);
    if (t) {
      clearTimeout(t);
      this.idleTimers.delete(clientId);
    }
  }

  private clearHeartbeat(clientId: string): void {
    const t = this.heartbeatTimers.get(clientId);
    if (t) {
      clearInterval(t);
      this.heartbeatTimers.delete(clientId);
    }
  }

  private clearReconnectTimer(clientId: string): void {
    const t = this.reconnectTimers.get(clientId);
    if (t) {
      clearTimeout(t);
      this.reconnectTimers.delete(clientId);
    }
  }

  private trimStaleMetadata(): void {
    const keep = new Set(this.clients.keys());
    const trimMap = <T>(m: Map<string, T>) => {
      if (m.size <= 12) return;
      for (const key of Array.from(m.keys())) {
        if (!keep.has(key) && m.size > 10) m.delete(key);
      }
    };
    trimMap(this.statuses);
    trimMap(this.lastErrors);
    trimMap(this.loadingInfo);
    trimMap(this.connectedPhones);
    trimMap(this.qrAttempts);
    trimMap(this.proxyByClient);
    trimMap(this.userByClient);
    trimMap(this.lastActivityAt);
    trimMap(this.reconnectAttempts);
  }

  private scheduleIdleReaper(clientId: string, timeoutMs: number, reason: string): void {
    this.clearIdleTimer(clientId);
    const timer = setTimeout(() => {
      this.idleTimers.delete(clientId);
      const status = this.statuses.get(clientId);
      if (status === "connected" || !this.clients.has(clientId)) return;
      console.warn(`[whatsapp] 客户端 ${clientId} 超时自动回收 (${Math.round(timeoutMs / 1000)}s): ${reason}`);
      void this.destroyClientSafely(clientId, "error", reason, false);
    }, timeoutMs);
    timer.unref?.();
    this.idleTimers.set(clientId, timer);
  }

  // 已连接客户端的心跳保活：每 45 秒检测一次状态，连续 3 次异常自动触发免扫码重连
  private startHeartbeat(clientId: string): void {
    this.clearHeartbeat(clientId);
    let consecutiveFails = 0;
    const interval = setInterval(async () => {
      const client = this.clients.get(clientId);
      if (!client || this.statuses.get(clientId) !== "connected") {
        this.clearHeartbeat(clientId);
        return;
      }
      try {
        const state = await Promise.race([
          client.getState(),
          new Promise<string>((_, reject) => setTimeout(() => reject(new Error("state-timeout")), 15000))
        ]);
        if (state === "CONNECTED") {
          consecutiveFails = 0;
          return;
        }
        if (state === "UNPAIRED" || state === "UNPAIRED_IDLE") {
          console.warn(`[whatsapp] 心跳检测到手机端已主动登出 (${clientId}: ${state})`);
          this.clearHeartbeat(clientId);
          await this.destroyClientSafely(clientId, "disconnected", undefined, false);
          this.disconnectCallbacks.get(clientId)?.(String(state));
          return;
        }
        consecutiveFails += 1;
      } catch {
        consecutiveFails += 1;
      }
      if (consecutiveFails >= 3) {
        console.warn(`[whatsapp] 心跳连续 ${consecutiveFails} 次异常 (${clientId})，触发自动免扫码重连`);
        this.clearHeartbeat(clientId);
        void this.scheduleAutoReconnect(clientId, "heartbeat_timeout");
      }
    }, WhatsAppWebManager.HEARTBEAT_INTERVAL_MS);
    interval.unref?.();
    this.heartbeatTimers.set(clientId, interval);
  }

  private async scheduleAutoReconnect(clientId: string, reason: string): Promise<void> {
    const attempt = (this.reconnectAttempts.get(clientId) || 0) + 1;
    if (attempt > WhatsAppWebManager.MAX_RECONNECT_ATTEMPTS || !this.hasSavedSession(clientId)) {
      console.warn(`[whatsapp] 客户端 ${clientId} 超过最大重连次数 (${attempt - 1}) 或无本地会话，停止重连`);
      await this.destroyClientSafely(clientId, "disconnected", undefined, false);
      this.disconnectCallbacks.get(clientId)?.(reason);
      return;
    }
    this.reconnectAttempts.set(clientId, attempt);
    const delayMs = attempt === 1 ? 5000 : attempt === 2 ? 15000 : 30000;
    const proxyUrl = this.proxyByClient.get(clientId) || "";
    // 保留回调与 LocalAuth 会话目录，仅安全回收异常的旧 Chrome 进程
    const savedReady = this.readyCallbacks.get(clientId);
    const savedInbound = this.inboundCallbacks.get(clientId);
    const savedMsg = this.messageCallbacks.get(clientId);
    const savedDisc = this.disconnectCallbacks.get(clientId);
    const savedAck = this.ackCallbacks.get(clientId);

    await this.destroyClientSafely(clientId, "authenticating", undefined, true);
    if (savedReady) this.readyCallbacks.set(clientId, savedReady);
    if (savedInbound) this.inboundCallbacks.set(clientId, savedInbound);
    if (savedMsg) this.messageCallbacks.set(clientId, savedMsg);
    if (savedDisc) this.disconnectCallbacks.set(clientId, savedDisc);
    if (savedAck) this.ackCallbacks.set(clientId, savedAck);

    console.log(`[whatsapp] 将在 ${delayMs / 1000}s 后执行第 ${attempt}/${WhatsAppWebManager.MAX_RECONNECT_ATTEMPTS} 次免扫码自动重连 (${clientId})`);
    this.clearReconnectTimer(clientId);
    const t = setTimeout(() => {
      this.reconnectTimers.delete(clientId);
      const ownerUid = this.userByClient.get(clientId) || "legacy";
      void this.restoreClient(clientId, proxyUrl, ownerUid).catch((err) => {
        console.error(`[whatsapp] 自动重连失败 (${clientId}):`, err);
      });
    }, delayMs);
    t.unref?.();
    this.reconnectTimers.set(clientId, t);
  }

  // 安全销毁单个客户端：先正常 destroy（5 秒超时保护），再关闭所有页面与浏览器，最后 SIGKILL 兜底，绝不留僵尸进程
  private async destroyClientSafely(
    clientId: string,
    finalStatus: "disconnected" | "error" | "authenticating" = "disconnected",
    errorReason?: string,
    preserveSession = false
  ): Promise<void> {
    this.clearIdleTimer(clientId);
    this.clearHeartbeat(clientId);
    if (!preserveSession) this.clearReconnectTimer(clientId);

    const client = this.clients.get(clientId);
    this.clients.delete(clientId);
    this.latestQr.delete(clientId);
    this.loadingInfo.delete(clientId);
    this.qrAttempts.delete(clientId);
    if (!preserveSession) {
      this.connectedPhones.delete(clientId);
      this.qrCallbacks.delete(clientId);
      this.readyCallbacks.delete(clientId);
      this.messageCallbacks.delete(clientId);
      this.inboundCallbacks.delete(clientId);
      this.ackCallbacks.delete(clientId);
      this.disconnectCallbacks.delete(clientId);
    }
    this.statuses.set(clientId, finalStatus);
    if (errorReason) {
      this.lastErrors.set(clientId, errorReason);
    } else {
      this.lastErrors.delete(clientId);
    }

    if (client) {
      try {
        client.removeAllListeners();
      } catch {}
      const pupBrowser = (client as unknown as {
        pupBrowser?: {
          process?: () => { pid?: number; kill?: (sig?: string) => void } | null;
          pages?: () => Promise<Array<{ close?: () => Promise<void> }>>;
          close?: () => Promise<void>;
        };
      }).pupBrowser;
      const chromeProc = pupBrowser?.process?.() || null;
      try {
        const pages = await Promise.race([
          pupBrowser?.pages?.() ?? Promise.resolve([]),
          new Promise<Array<{ close?: () => Promise<void> }>>((resolve) => setTimeout(() => resolve([]), 1500))
        ]);
        await Promise.allSettled(pages.map((p) => p.close?.()));
      } catch {}
      try {
        await Promise.race([
          client.destroy(),
          new Promise<void>((resolve) => setTimeout(resolve, 5000))
        ]);
      } catch (e) {
        console.error(`[whatsapp] destroy(${clientId}) 异常，执行进程兜底清理:`, e);
      }
      try {
        await Promise.race([
          pupBrowser?.close?.() ?? Promise.resolve(),
          new Promise<void>((resolve) => setTimeout(resolve, 2000))
        ]);
      } catch {}
      try {
        chromeProc?.kill?.("SIGKILL");
      } catch {}
    }

    if (!preserveSession) {
      this.removeSessionDir(clientId);
    }
    this.trimStaleMetadata();
  }

  private removeSessionDir(clientId: string): void {
    const dir = `./.wwebjs_auth/session-${clientId}`;
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {}
  }

  hasUserActiveClient(userId: string): boolean {
    for (const [cid] of this.clients.entries()) {
      if (this.userByClient.get(cid) === userId) return true;
    }
    return false;
  }

  hasSavedSession(clientId: string): boolean {
    if (!clientId) return false;
    return fs.existsSync(`./.wwebjs_auth/session-${clientId}`);
  }

  // 清理容器重建后的 Chromium 锁文件 + 顺手清掉无用的浏览器磁盘缓存（Cache/Code Cache/GPUCache/Crashpad），
  // 绝不碰 IndexedDB / Local Storage / Cookies，登录态 100% 保留的同时避免每个账号攒出几百 MB 垃圾缓存。
  private clearProfileLock(clientId: string): void {
    const dir = `./.wwebjs_auth/session-${clientId}`;
    let cleared = 0;
    for (const name of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
      try {
        fs.unlinkSync(`${dir}/${name}`);
        cleared += 1;
      } catch {}
    }
    for (const cacheRel of [
      "Default/Cache",
      "Default/Code Cache",
      "Default/GPUCache",
      "Default/DawnCache",
      "Default/ShaderCache",
      "GrShaderCache",
      "ShaderCache",
      "Crashpad"
    ]) {
      const p = `${dir}/${cacheRel}`;
      try {
        if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
    if (cleared > 0) {
      console.log(`[whatsapp] 已清理 ${cleared} 个残留 profile 锁文件 (${clientId})`);
    }
  }

  private resolveChromePath(): string | undefined {
    const candidates = [
      process.env.CHROME_PATH,
      process.env.PUPPETEER_EXECUTABLE_PATH,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium"
    ].filter(Boolean) as string[];
    return candidates.find((p) => fs.existsSync(p));
  }

  private buildPuppeteerArgs(proxyUrl: string): string[] {
    const args = [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-software-rasterizer",
      // 降低被识别为无头自动化导致“无法关联设备”的概率
      "--disable-blink-features=AutomationControlled",
      // 内存精简参数：关闭无用扩展/同步/音频/翻译，限制单渲染进程与 V8 堆上限，大幅降低服务器内存占用
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-default-apps",
      "--disable-sync",
      "--disable-translate",
      "--metrics-recording-only",
      "--no-first-run",
      "--mute-audio",
      "--renderer-process-limit=1",
      "--js-flags=--max-old-space-size=256"
    ];
    if (proxyUrl) args.push(`--proxy-server=${proxyUrl}`);
    return args;
  }

  // 仅关闭指定 CRM 用户自己的旧客户端（互不干扰其他已登录业务员的 WhatsApp 浏览器）
  private async closeUserClients(userId: string, preserveSessions = false): Promise<void> {
    const ids = Array.from(this.clients.keys()).filter((id) => this.userByClient.get(id) === userId);
    for (const id of ids) {
      await this.destroyClientSafely(id, "disconnected", undefined, preserveSessions);
    }
    if (ids.length > 0) {
      console.log(`[whatsapp] 已关闭用户 ${userId} 的 ${ids.length} 个旧客户端并释放浏览器进程`);
    }
  }

  // 关闭所有已存在的客户端（仅在服务退出时调用）
  private async closeAllClients(preserveSessions = false): Promise<void> {
    const ids = Array.from(this.clients.keys());
    for (const id of ids) {
      await this.destroyClientSafely(id, "disconnected", undefined, preserveSessions);
    }
    if (ids.length > 0) {
      console.log(`[whatsapp] 已关闭 ${ids.length} 个客户端并释放浏览器进程`);
    }
  }

  // 内部启动器：按用户隔离多账号并发运行，同时支持全新扫码（isRestore=false）与重启/断线/休眠唤醒（isRestore=true）
  private async bootClient(userId: string, clientId: string, customProxyUrl: string | undefined, isRestore: boolean): Promise<string> {
    this.ensureShutdownHook();
    const run = async (): Promise<string> => {
      await this.closeUserClients(userId, isRestore);
      this.userByClient.set(clientId, userId);
      // 容器重建后主机名变化，profile 里的 SingletonLock 会让 Chromium 误判「被另一台机器占用」而拒绝启动
      this.clearProfileLock(clientId);
      const executablePath = this.resolveChromePath();
      const proxyUrl = (customProxyUrl || process.env.WA_PROXY_URL || "").trim();
      this.proxyByClient.set(clientId, proxyUrl);
      const args = this.buildPuppeteerArgs(proxyUrl);

      const client = new Client({
        authStrategy: new LocalAuth({
          clientId: clientId,
          dataPath: "./.wwebjs_auth"
        }),
        authTimeoutMs: 120000,
        qrMaxRetries: 5,
        userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
        puppeteer: {
          headless: true,
          protocolTimeout: 120000,
          ...(executablePath ? { executablePath } : {}),
          args
        }
      });

      // QR 码生成事件（记录刷新次数；若是后台自动恢复却要求重新扫码，说明手机已解绑，直接回收）
      client.on("qr", (qr) => {
        if (isRestore) {
          console.warn(`[whatsapp] 恢复会话 ${clientId} 需要重新扫码（手机端可能已登出），自动关闭浏览器`);
          void this.destroyClientSafely(clientId, "disconnected", undefined, false);
          this.disconnectCallbacks.get(clientId)?.("SESSION_EXPIRED");
          return;
        }
        const nextAttempt = (this.qrAttempts.get(clientId) || 0) + 1;
        this.qrAttempts.set(clientId, nextAttempt);
        this.statuses.set(clientId, "qr-pending");
        this.latestQr.set(clientId, qr);
        this.loadingInfo.delete(clientId);
        qrcode.generate(qr, { small: true });
        const callback = this.qrCallbacks.get(clientId);
        if (callback) callback(qr);
      });

      // 手机扫码认证通过（尚未完成聊天同步，此时立即清除二维码防止重复扫码，并重置同步超时保护）
      client.on("authenticated", () => {
        this.statuses.set(clientId, "authenticating");
        this.latestQr.delete(clientId);
        this.loadingInfo.set(clientId, "手机已确认关联，正在同步 WhatsApp 会话...");
        this.scheduleIdleReaper(
          clientId,
          WhatsAppWebManager.AUTH_SYNC_TIMEOUT_MS,
          "扫码后会话同步超时（3 分钟未就绪），已自动关闭浏览器释放内存，请重试"
        );
        console.log(`[whatsapp] Client ${clientId} authenticated, syncing chats...`);
      });

      // 加载/同步进度事件
      client.on("loading_screen", (percent: string | number, message: string) => {
        const cur = this.statuses.get(clientId);
        if (cur !== "connected") {
          this.statuses.set(clientId, "authenticating");
          this.latestQr.delete(clientId);
          this.loadingInfo.set(clientId, `正在同步 WhatsApp 数据 ${percent}% (${message || "Loading"})`);
        }
      });

      // 客户端就绪事件：取消超时回收定时器、启动 45 秒心跳保活、清理同号/其他旧浏览器
      client.on("ready", () => {
        this.clearIdleTimer(clientId);
        this.reconnectAttempts.set(clientId, 0);
        const rawUser = (client.info as { wid?: { user?: string } } | undefined)?.wid?.user || "";
        const phone = rawUser ? `+${rawUser}` : "已扫码绑定 (WhatsApp Web)";
        this.connectedPhones.set(clientId, phone);
        this.statuses.set(clientId, "connected");
        this.latestQr.delete(clientId);
        this.loadingInfo.delete(clientId);
        for (const otherId of Array.from(this.clients.keys())) {
          if (otherId !== clientId && this.userByClient.get(otherId) === userId) {
            void this.destroyClientSafely(otherId, "disconnected", undefined, false);
          }
        }
        this.startHeartbeat(clientId);
        console.log(`[whatsapp] Client ${clientId} ready (${phone})`);
        const rcb = this.readyCallbacks.get(clientId);
        if (rcb) rcb(phone);
      });

      // 监听内部连接状态变化（如 CONFLICT / TIMEOUT / UNPAIRED）
      client.on("change_state", (state: string) => {
        if (state === "CONFLICT") {
          console.warn(`[whatsapp] 会话冲突 (${clientId})，尝试拉回当前网页会话`);
        } else if (state === "UNPAIRED" || state === "UNPAIRED_IDLE") {
          console.warn(`[whatsapp] 设备已解绑 (${clientId}: ${state})`);
          void this.destroyClientSafely(clientId, "disconnected", undefined, false);
          this.disconnectCallbacks.get(clientId)?.(state);
        }
      });

      // 接收消息事件（双向实时入库，支持图片/文件/语音/视频自动下载落盘）
      const senderCache = new Map<string, { phone: string; waChatId: string; senderName: string }>();
      client.on("message", async (message: Message) => {
        const fromId = String(message.from || "");
        if (message.fromMe || fromId.endsWith("@g.us") || fromId === "status@broadcast" || fromId.endsWith("@newsletter")) return;
        const formattedBody = formatWaMessageText(message);
        if (!formattedBody && !message.hasMedia) return;

        // 并行执行附件下载与发件人信息解析（发件人缓存 0ms 命中，未命中限制 1.5s 超时避免拖慢入站）
        const icb = this.inboundCallbacks.get(clientId);
        const mediaPromise = message.hasMedia ? downloadAndSaveWaMedia(message) : Promise.resolve(null);
        const senderPromise = (async () => {
          if (!icb) return null;
          const cached = senderCache.get(fromId);
          if (cached) return cached;
          let contact: { name?: string; pushname?: string; number?: string; id?: { _serialized?: string; server?: string; user?: string } } | undefined;
          try {
            contact = await Promise.race([
              message.getContact(),
              new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500))
            ]);
          } catch {}
          const { phone, waChatId } = await this.resolvePhoneAndChatId(client, fromId, contact);
          const senderName = String(contact?.name || contact?.pushname || (message as unknown as { _data?: { notifyName?: string } })._data?.notifyName || phone || fromId).trim();
          const info = { phone, waChatId, senderName };
          senderCache.set(fromId, info);
          return info;
        })();

        const [savedMedia, senderInfo] = await Promise.all([mediaPromise, senderPromise]);
        const finalBody = formattedBody || (savedMedia ? `[${savedMedia.fileName}]` : "[媒体/附件]");
        const timestampIso = new Date(message.timestamp * 1000).toISOString();
        const waMessage: WhatsAppMessage = {
          id: `wam_${Date.now()}_${randomBytes(6).toString("hex")}`,
          customerId: "",
          direction: "inbound",
          content: finalBody,
          contentTranslated: "",
          mediaUrl: savedMedia?.mediaUrl || "",
          status: "received",
          waMessageId: message.id._serialized,
          createdAt: timestampIso
        };

        const callback = this.messageCallbacks.get(clientId);
        if (callback) callback(waMessage);

        if (icb && senderInfo) {
          icb({
            phone: senderInfo.phone,
            waChatId: senderInfo.waChatId,
            senderName: senderInfo.senderName,
            body: finalBody,
            waMessageId: message.id._serialized,
            timestampIso,
            ...(savedMedia ? { mediaUrl: savedMedia.mediaUrl, mediaType: savedMedia.mediaType, fileName: savedMedia.fileName } : {})
          });
        }
      });

      // 出站消息：fromMe = true 的消息不会触发上面的 message 事件。
      // 手机端发出去的话，WhatsApp Web 只会静默同步进 Store.Chat，本系统一无所知；
      // message_create 能把「本账号消息」这条链路补上，做到手机发完几秒内就出现在聊天里。
      client.on("message_create", async (message: Message) => {
        try {
          if (!message?.fromMe) return;
          const ocb = this.outboundCallbacks.get(clientId);
          if (!ocb) return;
          const fromId = String(message.to || message.id?.remote || "");
          if (!fromId || fromId.endsWith("@g.us") || fromId === "status@broadcast" || fromId.endsWith("@newsletter") || fromId.endsWith("@broadcast")) return;
          const waMessageId = String(message.id?._serialized || "");
          if (!waMessageId) return;
          // 只收最近 10 分钟内的消息：重连后补发的旧消息交给定时增量同步去重，不必在这里重复处理
          const tsMs = Number(message.timestamp || 0) * 1000;
          if (tsMs && Date.now() - tsMs > 10 * 60 * 1000) return;
          const body = formatWaMessageText(message);
          if (!body && !message.hasMedia) return;
          const savedMedia = message.hasMedia ? await downloadAndSaveWaMedia(message) : null;
          const { phone, waChatId } = await this.resolvePhoneAndChatId(client, fromId);
          ocb({
            phone,
            waChatId,
            body: body || (savedMedia ? `[${savedMedia.fileName}]` : "[媒体/附件]"),
            waMessageId,
            timestampIso: new Date((message.timestamp || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
            ack: Number(message.ack ?? 1),
            ...(savedMedia ? { mediaUrl: savedMedia.mediaUrl, mediaType: savedMedia.mediaType, fileName: savedMedia.fileName } : {})
          });
        } catch (err) {
          console.warn("[whatsapp] 出站消息入库失败:", err instanceof Error ? err.message : err);
        }
      });

      // 送达回执：发出去的每条消息会依次收到 ack 0/1/2/3（待发→服务器→送达→已读）
      // 以及 -1（失败）。之前完全没监听，界面上永远是单灰勾，用户以为「状态没显示」。
      client.on("message_ack", (message: Message, ack: number | string) => {
        const cb = this.ackCallbacks.get(clientId);
        if (!cb) return;
        const waMessageId = String(message?.id?._serialized || "");
        if (!waMessageId) return;
        const raw = typeof ack === "number" ? ack : Number(ack);
        const numeric = Number.isFinite(raw) ? raw : 1;
        cb({ waMessageId, status: ackToStatus(numeric), raw: numeric });
      });

      // 认证失败事件：自动销毁浏览器并清理会话目录释放内存
      client.on("auth_failure", (msg) => {
        console.error(`Authentication failed for ${clientId}:`, msg);
        void this.destroyClientSafely(clientId, "error", String(msg || "WhatsApp 认证失败，请重新扫码"), false);
      });

      // 断开连接事件：如果是手机主动登出则彻底清理；如果是网络抖动则保留本地会话并自动免扫码重连
      client.on("disconnected", (reason) => {
        const r = String(reason || "");
        console.log(`Client ${clientId} disconnected:`, r);
        const isExplicitLogout = /LOGOUT|UNPAIRED|TOS_BLOCK|SMB_TOS_BLOCK/i.test(r);
        if (isExplicitLogout) {
          void this.destroyClientSafely(clientId, "disconnected", undefined, false);
          this.disconnectCallbacks.get(clientId)?.(r);
        } else {
          void this.scheduleAutoReconnect(clientId, r || "network_disconnect");
        }
      });

      this.clients.set(clientId, client);
      this.hibernatedClients.delete(clientId);
      this.lastActivityAt.set(clientId, Date.now());
      this.statuses.set(clientId, isRestore ? "authenticating" : "qr-pending");
      this.lastErrors.delete(clientId);

      // 启动 3 分钟未扫码 / 恢复超时自动回收定时器，防止无头浏览器长期驻留吃内存
      this.scheduleIdleReaper(
        clientId,
        isRestore ? WhatsAppWebManager.AUTH_SYNC_TIMEOUT_MS : WhatsAppWebManager.QR_IDLE_TIMEOUT_MS,
        isRestore
          ? "自动恢复会话超时（3 分钟未就绪），已关闭浏览器释放内存"
          : "二维码超过 3 分钟未扫描，已自动关闭服务器浏览器释放内存，请重新点击生成"
      );

      void client.initialize().catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        const isQrLimit = /Max qrcode retries reached/i.test(msg);
        const friendlyMsg = isQrLimit
          ? "二维码连续 5 次刷新未扫描，已自动关闭浏览器释放内存，请重新点击生成"
          : msg;
        // 恢复中断 / 主动关浏览器时 puppeteer 会抛 Target closed，这类不是真故障，降级为警告避免误导排查
        const intentionallyClosed = /TargetCloseError|Target closed|Session closed/i.test(msg);
        if (intentionallyClosed) {
          console.warn(`[whatsapp] 客户端 ${clientId} 已按预期关闭（${isRestore ? "恢复中断" : "初始化中止"}）：${msg}`);
        } else {
          console.error(`WhatsApp Web client ${clientId} failed to initialize:`, error);
        }
        // 恢复失败（例如 profile 锁、浏览器起不来）不能把已保存的凭据一起删掉，
        // 否则用户每次重启都要重新扫码。新建扫码失败则允许清理。
        void this.destroyClientSafely(clientId, "error", friendlyMsg, isRestore);
      });

      return clientId;
    };

    const next = this.createQueue.then(run, run);
    this.createQueue = next.catch(() => undefined);
    return next;
  }

  // 创建新的 WhatsApp Web 客户端（按 userId 隔离，只替换当前用户旧号，互不影响其他业务员）
  async createClient(userId: string, customProxyUrl?: string): Promise<string> {
    const uid = String(userId || "legacy").trim();
    const clientId = `wa_web_${randomBytes(24).toString("base64url")}`;
    return this.bootClient(uid, clientId, customProxyUrl, false);
  }

  // 服务重启、网络抖动或休眠后，复用磁盘上的 LocalAuth 会话实现免扫码自动恢复
  async restoreClient(clientId: string, customProxyUrl?: string, userId = "legacy"): Promise<string> {
    if (!this.hasSavedSession(clientId)) {
      throw new Error(`No saved session found for ${clientId}`);
    }
    return this.bootClient(String(userId || "legacy").trim(), clientId, customProxyUrl, true);
  }

  // 注册 QR 码回调
  onQR(clientId: string, callback: (qr: string) => void) {
    this.qrCallbacks.set(clientId, callback);
    const qr = this.latestQr.get(clientId);
    if (qr) callback(qr);
    return () => {
      if (this.qrCallbacks.get(clientId) === callback) this.qrCallbacks.delete(clientId);
    };
  }

  // 注册消息回调
  onMessage(clientId: string, callback: (msg: WhatsAppMessage) => void) {
    this.messageCallbacks.set(clientId, callback);
    return () => {
      if (this.messageCallbacks.get(clientId) === callback) this.messageCallbacks.delete(clientId);
    };
  }

  onReady(clientId: string, callback: (phoneNumber: string) => void) {
    this.readyCallbacks.set(clientId, callback);
    if (this.statuses.get(clientId) === "connected") {
      callback(this.connectedPhones.get(clientId) || "已扫码绑定 (WhatsApp Web)");
    }
  }

  onInboundMessage(clientId: string, callback: (ev: InboundWhatsappEvent) => void) {
    this.inboundCallbacks.set(clientId, callback);
  }

  /** 注册出站消息回调（本账号消息，含手机端发出的） */
  onOutboundMessage(clientId: string, callback: (ev: OutboundWhatsappEvent) => void) {
    this.outboundCallbacks.set(clientId, callback);
  }

  /** 注册送达回执回调（已送达 / 已读 / 发送失败） */
  onMessageAck(clientId: string, callback: (ev: WhatsappAckEvent) => void) {
    this.ackCallbacks.set(clientId, callback);
    return () => {
      if (this.ackCallbacks.get(clientId) === callback) this.ackCallbacks.delete(clientId);
    };
  }

  onDisconnect(clientId: string, callback: (reason: string) => void) {
    this.disconnectCallbacks.set(clientId, callback);
  }

  // 解析真实手机号与可外发的 WhatsApp JID（兼容新版 @lid 隐私 ID，防止把 @lid 当成手机号发进黑洞）
  private async resolvePhoneAndChatId(
    client: WhatsAppClient,
    rawChatId: string,
    contact?: { number?: string; id?: { _serialized?: string; server?: string; user?: string } }
  ): Promise<{ phone: string; waChatId: string }> {
    const cleanId = String(rawChatId || "").trim();
    const isLid = cleanId.endsWith("@lid");

    if (!isLid && cleanId.endsWith("@c.us")) {
      const digits = cleanId.replace(/@.*$/, "").replace(/[^0-9]/g, "");
      return { phone: digits ? `+${digits}` : "", waChatId: cleanId };
    }

    // 1. 尝试调用 whatsapp-web.js 的 getContactLidAndPhone 把 @lid 反查为真实手机号 @c.us
    if (isLid) {
      try {
        const resolver = (client as unknown as {
          getContactLidAndPhone?: (ids: string[]) => Promise<Array<{ lid?: string; pn?: string }>>;
        }).getContactLidAndPhone;
        if (typeof resolver === "function") {
          const rows = await resolver.call(client, [cleanId]);
          const pn = String(rows?.[0]?.pn || "").trim();
          const pnDigits = pn.replace(/@.*$/, "").replace(/[^0-9]/g, "");
          if (pnDigits && pnDigits.length >= 7 && pnDigits.length <= 15) {
            const jid = pn.includes("@") ? pn : `${pnDigits}@c.us`;
            return { phone: `+${pnDigits}`, waChatId: jid };
          }
        }
      } catch {}
    }

    // 2. 尝试从 contact.number / contact.id 提取真实手机号（排除与 @lid 数字相同的假号码）
    const lidDigits = cleanId.replace(/@.*$/, "").replace(/[^0-9]/g, "");
    const cNum = String(contact?.number || "").replace(/[^0-9]/g, "");
    if (cNum && cNum.length >= 7 && cNum.length <= 15 && (!isLid || cNum !== lidDigits)) {
      return { phone: `+${cNum}`, waChatId: `${cNum}@c.us` };
    }
    if (contact?.id?.server === "c.us" && contact?.id?.user) {
      const uDigits = String(contact.id.user).replace(/[^0-9]/g, "");
      if (uDigits) return { phone: `+${uDigits}`, waChatId: `${uDigits}@c.us` };
    }

    // 3. 若 WhatsApp 确实未公开真实手机号，则保留原始 @lid 作为 waChatId（可直接回复！），但不把 LID 伪装成手机号
    return { phone: isLid ? "" : (lidDigits ? `+${lidDigits}` : ""), waChatId: cleanId };
  }

  // 拉取已绑定 WhatsApp 账号最近的 1 对 1 对话列表与历史消息（用于绑定后自动同步到智能沟通）
  async getRecentChats(
    clientId: string,
    chatLimit = 25,
    msgLimit = 15,
    opts: { fast?: boolean } = {}
  ): Promise<SyncedWhatsappChat[]> {
    const client = this.clients.get(clientId);
    if (!client || this.statuses.get(clientId) !== "connected") {
      return [];
    }
    const pupPage = (client as unknown as { pupPage?: RawPageReader }).pupPage;

    // 快速通道：定时增量同步（默认 20 秒一轮）只做一次页面反射，不下媒体、也不逐个会话 fetchMessages。
    // 手机端发出去的消息不会触发 whatsapp-web.js 的 message 事件，只能靠这条路从 Store.Chat 里扫出来，
    // 所以这条路必须便宜到可以一直跑。
    if (opts.fast && pupPage) {
      const rawChats = await this.readChatsViaPage(pupPage, chatLimit, msgLimit);
      return this.formatSnapshotChats(client, pupPage, rawChats, false);
    }

    let allChats: Awaited<ReturnType<WhatsAppClient["getChats"]>> = [];
    try {
      allChats = await client.getChats();
    } catch (err) {
      // 新版 WhatsApp Web 更新导致 WWebJS.getChats()/getChatModel() 抛出 `r`；
      // 直接从页面内 window.Store.Chat 读取私聊会话与消息，彻底绕过失效的 getChatModel。
      console.warn("[whatsapp] client.getChats() 异常，切换 Store.Chat 直读同步:", err instanceof Error ? err.message : String(err));
      if (!pupPage) return [];
      const rawChats = await this.readChatsViaPage(pupPage, chatLimit, msgLimit);
      const fallbackResults = await this.formatSnapshotChats(client, pupPage, rawChats, true);
      console.log(`[whatsapp] Store.Chat 直读同步完成: ${fallbackResults.length} 个私聊会话`);
      return fallbackResults;
    }
    const privateChats = allChats
      .filter((c) => {
        const sid = String(c.id?._serialized || "");
        return !c.isGroup && sid && sid !== "status@broadcast" && !sid.endsWith("@newsletter") && !sid.endsWith("@broadcast");
      })
      .sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0))
      .slice(0, chatLimit);

    const results: SyncedWhatsappChat[] = [];
    for (const chat of privateChats) {
      try {
        const rawChatId = String(chat.id?._serialized || "");
        let contact: { name?: string; pushname?: string; number?: string; id?: { _serialized?: string; server?: string; user?: string } } | undefined;
        try {
          contact = await chat.getContact();
        } catch {}
        const { phone, waChatId } = await this.resolvePhoneAndChatId(client, rawChatId, contact);
        const customerName = String(contact?.name || contact?.pushname || chat.name || phone || rawChatId).trim();

        const rawMsgs = await chat.fetchMessages({ limit: msgLimit });
        const formattedMsgs: SyncedWhatsappChat["messages"] = [];
        for (const m of rawMsgs) {
          const text = formatWaMessageText(m);
          if (!text && !m.hasMedia) continue;
          const savedMedia = m.hasMedia ? await downloadAndSaveWaMedia(m) : null;
          const d = new Date((m.timestamp || Math.floor(Date.now() / 1000)) * 1000);
          const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
          formattedMsgs.push({
            sender: (m.fromMe ? "me" : "customer") as "me" | "customer",
            channel: "WhatsApp",
            text: text || (savedMedia ? `[${savedMedia.fileName}]` : "[媒体/附件]"),
            time: hhmm,
            // 精确到秒的原始时间戳：只存 HH:mm 会把同一分钟里的几条消息压成同一时刻，
            // 聊天顺序就会乱。上层优先用 ts，缺了才退回 HH:mm。
            ts: Number(m.timestamp || 0) || undefined,
            waMessageId: m.id?._serialized || `sync_${m.timestamp}_${randomBytes(3).toString("hex")}`,
            ack: Number(m.ack ?? 0),
            ...(savedMedia ? { mediaUrl: savedMedia.mediaUrl, mediaType: savedMedia.mediaType, fileName: savedMedia.fileName } : {})
          });
        }

        const updatedAt = chat.timestamp
          ? new Date(chat.timestamp * 1000).toISOString()
          : new Date().toISOString();

        results.push({
          phone,
          waChatId,
          customerName,
          unread: Number(chat.unreadCount || 0),
          updatedAt,
          messages: formattedMsgs
        });
      } catch (e) {
        console.warn("[whatsapp] 同步单个对话失败:", e);
      }
    }
    return results;
  }

  /** 一次 evaluate 把 Store.Chat 里的私聊会话与最近 N 条消息全反射出来（不触发任何下载）。 */
  private async readChatsViaPage(
    pupPage: RawPageReader,
    chatLimit: number,
    msgLimit: number
  ): Promise<RawPageChat[]> {
    return pupPage.evaluate((limitChats: number, limitMsgs: number) => {
      const w = window as unknown as {
        require?: (mod: string) => any;
        Store?: {
          Chat?: { getModelsArray?: () => Array<Record<string, any>> };
          LidUtils?: { getPhoneNumber?: (id: any) => any };
        };
      };
      let chatCol: { getModelsArray?: () => Array<Record<string, any>> } | undefined;
      try {
        chatCol = w.require?.("WAWebCollections")?.Chat;
      } catch {}
      if (!chatCol) chatCol = w.Store?.Chat;
      let lidUtils: { getPhoneNumber?: (id: any) => any } | undefined;
      try {
        lidUtils = w.require?.("WAWebApiContact");
      } catch {}
      if (!lidUtils) lidUtils = w.Store?.LidUtils;
      const arr = chatCol?.getModelsArray?.() || [];
      const picked: Array<{
        rawChatId: string;
        phoneDigits: string;
        customerName: string;
        unread: number;
        timestamp: number;
        messages: Array<{
          id: string;
          fromMe: boolean;
          type: string;
          text: string;
          t: number;
          hasMedia: boolean;
          fileName: string;
          mimetype: string;
          ack: number;
        }>;
      }> = [];
      for (const ch of arr) {
        try {
          const sid = String(ch?.id?._serialized || "");
          if (!sid || sid === "0@c.us" || ch?.isGroup || sid === "status@broadcast" || sid.endsWith("@newsletter") || sid.endsWith("@broadcast") || sid.endsWith("@g.us")) {
            continue;
          }
          let phoneDigits = "";
          if (sid.endsWith("@c.us")) {
            phoneDigits = String(ch?.id?.user || "").replace(/[^0-9]/g, "");
          } else if (sid.endsWith("@lid")) {
            try {
              const mapped = lidUtils?.getPhoneNumber?.(ch?.id);
              const mappedUser = String(mapped?.user || mapped?._serialized || mapped || "").replace(/[^0-9]/g, "");
              if (mappedUser.length >= 6) phoneDigits = mappedUser;
            } catch {}
            if (!phoneDigits && ch?.contact?.phoneNumber) {
              phoneDigits = String(ch.contact.phoneNumber).replace(/[^0-9]/g, "");
            }
          }
          const name = String(
            ch?.contact?.name
            || ch?.contact?.pushname
            || ch?.formattedTitle
            || ch?.name
            || (phoneDigits ? `+${phoneDigits}` : sid)
          ).trim();
          const msgModels: Array<Record<string, any>> = ch?.msgs?.getModelsArray?.() || [];
          const tail = msgModels.slice(-limitMsgs);
          const msgs = tail.map((m) => {
            const mType = String(m?.type || "chat");
            const mimetype = String(m?.mimetype || "");
            const isMedia = Boolean(mimetype || m?.mediaKey || ["image", "video", "audio", "ptt", "document", "sticker"].includes(mType));
            let text = "";
            if (mType === "chat") {
              text = String(m?.body || "").trim();
            } else if (isMedia) {
              const cap = String(m?.caption || "").trim();
              const fn = String(m?.filename || "").trim();
              const tag = mType === "ptt" || mType === "audio"
                ? "[语音]"
                : mType === "image" || mType === "sticker"
                  ? "[图片]"
                  : mType === "video"
                    ? "[视频]"
                    : fn ? `[文件] ${fn}` : "[附件]";
              text = cap ? `${tag} ${cap}` : tag;
            } else {
              text = String(m?.caption || m?.body || `[${mType}]`).trim();
            }
              return {
                id: String(m?.id?._serialized || (typeof m?.id?.toString === "function" ? m.id.toString() : "") || ""),
                fromMe: Boolean(m?.id?.fromMe ?? m?.fromMe),
                type: mType,
                text,
                t: Number(m?.t || 0),
                hasMedia: isMedia,
                fileName: String(m?.filename || ""),
                mimetype,
                ack: Number(m?.ack ?? 0)
              };
            })
              // 通话记录 / 系统通知 / 协议消息不是聊天内容，落库只会变成「[call_log]」这种噪音
              .filter((m) => (m.text || m.hasMedia) && !/^\[[a-z_]+\]$/iu.test(m.text));

          picked.push({
            rawChatId: sid,
            phoneDigits,
            customerName: name,
            unread: Number(ch?.unreadCount || 0),
            timestamp: Number(ch?.t || 0),
            messages: msgs
          });
        } catch {}
      }
      picked.sort((a, b) => b.timestamp - a.timestamp);
      return picked.slice(0, limitChats);
    }, chatLimit, msgLimit);
  }

  /** 把页面反射出来的会话整理成 SyncedWhatsappChat；withMedia 时顺带把附件落盘。 */
  private async formatSnapshotChats(
    client: WhatsAppClient,
    pupPage: RawPageReader,
    rawChats: RawPageChat[],
    withMedia: boolean
  ): Promise<SyncedWhatsappChat[]> {
    const results: SyncedWhatsappChat[] = [];
    for (const item of rawChats) {
      let phone = item.phoneDigits ? `+${item.phoneDigits}` : "";
      let waChatId = item.rawChatId;
      if (!phone) {
        try {
          const resolved = await this.resolvePhoneAndChatId(client, item.rawChatId);
          phone = resolved.phone;
          waChatId = resolved.waChatId;
        } catch {}
      }
      const formattedMsgs: SyncedWhatsappChat["messages"] = [];
      for (const m of item.messages) {
        let savedMedia: { mediaUrl: string; mediaType: string; fileName: string } | null = null;
        if (withMedia && m.hasMedia && m.id) {
          try {
            const direct = await downloadMediaDirectlyViaPage(pupPage, m.id);
            if (direct && direct.data) {
              const buf = Buffer.from(direct.data, "base64");
              if (buf.length > 0 && buf.length <= WA_INBOUND_MEDIA_CACHE_LIMIT_BYTES) {
                // 直读拿到的是预览缩略图时不覆盖已有原图（!direct.isThumb 才允许覆盖）
                const s = saveWaMediaBuffer(buf, direct.mimetype || m.mimetype || "application/octet-stream", direct.filename || m.fileName || undefined, m.id, !direct.isThumb);
                savedMedia = { mediaUrl: s.mediaUrl, mediaType: s.mediaType, fileName: s.fileName };
              }
            }
          } catch {}
        }
        const d = new Date((m.t || Math.floor(Date.now() / 1000)) * 1000);
        const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        formattedMsgs.push({
          sender: (m.fromMe ? "me" : "customer") as "me" | "customer",
          channel: "WhatsApp",
          text: m.text || (savedMedia ? `[${savedMedia.fileName}]` : "[媒体/附件]"),
          time: hhmm,
          ts: m.t || undefined,
          waMessageId: m.id || `sync_${m.t}_${randomBytes(3).toString("hex")}`,
          ack: Number(m.ack ?? 0),
          ...(savedMedia ? { mediaUrl: savedMedia.mediaUrl, mediaType: savedMedia.mediaType, fileName: savedMedia.fileName } : {})
        });
      }
      results.push({
        phone,
        waChatId,
        customerName: item.customerName || phone || waChatId,
        unread: item.unread,
        updatedAt: item.timestamp ? new Date(item.timestamp * 1000).toISOString() : new Date().toISOString(),
        messages: formattedMsgs
      });
    }
    return results;
  }

  /**
   * 补拉「当初存成预览缩略图」的图片。
   * 同一个 waMessageId 算出来的文件名是稳定的，所以拿到原图后直接覆盖同名文件即可，
   * 消息表里的 mediaUrl 不用动；只有扩展名变了（比如缩略图 jpg、原图 png）才返回新地址。
   */
  async repairMediaThumbnail(
    clientId: string,
    waMessageId: string
  ): Promise<{ mediaUrl: string; mediaType: string; fileName: string } | null> {
    const client = this.clients.get(clientId) as unknown as { pupPage?: { evaluate: (...args: any[]) => Promise<any> } } | undefined;
    const pupPage = client?.pupPage;
    if (!pupPage || !waMessageId) return null;
    try {
      const direct = await downloadMediaDirectlyViaPage(pupPage, waMessageId);
      if (!direct?.data || direct.isThumb) return null;
      const buf = Buffer.from(direct.data, "base64");
      if (!buf.length || buf.length > WA_INBOUND_MEDIA_CACHE_LIMIT_BYTES) return null;
      // 明确 replace：磁盘上那份可能是缩略图，必须就地换成原图
      const saved = saveWaMediaBuffer(buf, direct.mimetype || "image/jpeg", direct.filename || undefined, waMessageId, true);
      return { mediaUrl: saved.mediaUrl, mediaType: saved.mediaType, fileName: saved.fileName };
    } catch (err) {
      console.warn("[whatsapp] 补拉原图失败:", err instanceof Error ? err.message : err);
      return null;
    }
  }

  // 发送消息（支持直接传真实 @c.us / @lid JID，或通过手机号调用 getNumberId 精准解析；支持原生引用回复 quotedMessageId）
  // 返回真实 waMessageId：送达回执（message_ack）只认这个 id，之前用本地 `gg_out_时间戳`
  // 占位，回执回来根本匹配不上，所以状态永远停在「已发送」。
  async sendMessage(
    clientId: string,
    phoneNumberOrJid: string,
    message: string,
    options?: { quotedMessageId?: string }
  ): Promise<{ ok: boolean; waMessageId: string }> {
    const client = this.clients.get(clientId);
    if (!client) {
      throw new Error(`Client ${clientId} not found`);
    }

    try {
      const raw = String(phoneNumberOrJid || "").trim();
      let chatId = "";
      if (raw.includes("@")) {
        chatId = raw;
      } else {
        const formattedNumber = raw.replace(/[^0-9]/g, "");
        if (!formattedNumber) throw new Error("无效的收件人号码");
        try {
          const resolved = await client.getNumberId(formattedNumber);
          chatId = resolved?._serialized || `${formattedNumber}@c.us`;
        } catch {
          chatId = `${formattedNumber}@c.us`;
        }
      }

      const qId = String(options?.quotedMessageId || "").trim();
      const canNativeQuote = Boolean(qId && qId.includes("@") && qId.includes("_"));
      console.log(`[whatsapp] Sending message via ${clientId} -> ${chatId}${canNativeQuote ? ` (quote:${qId.slice(0, 28)})` : ""}`);
      if (canNativeQuote) {
        try {
          const sent = await client.sendMessage(chatId, message, { quotedMessageId: qId });
          return { ok: true, waMessageId: sentMessageId(sent) };
        } catch (quoteErr) {
          console.warn("[whatsapp] 原生引用发送失败，降级为普通发送:", quoteErr instanceof Error ? quoteErr.message : quoteErr);
        }
      }
      const sent = await client.sendMessage(chatId, message);
      return { ok: true, waMessageId: sentMessageId(sent) };
    } catch (error) {
      console.error("[whatsapp] Error sending message:", error);
      return { ok: false, waMessageId: "" };
    }
  }

  // 发送图片 / 文件 / 语音 / 视频附件到对方 WhatsApp
  async sendMediaMessage(
    clientId: string,
    phoneNumberOrJid: string,
    opts: { base64Data: string; mimetype: string; fileName: string; caption?: string }
  ): Promise<{ ok: boolean; waMessageId: string }> {
    const client = this.clients.get(clientId);
    if (!client) {
      throw new Error(`Client ${clientId} not found`);
    }
    try {
      const raw = String(phoneNumberOrJid || "").trim();
      let chatId = "";
      if (raw.includes("@")) {
        chatId = raw;
      } else {
        const formattedNumber = raw.replace(/[^0-9]/g, "");
        if (!formattedNumber) throw new Error("无效的收件人号码");
        try {
          const resolved = await client.getNumberId(formattedNumber);
          chatId = resolved?._serialized || `${formattedNumber}@c.us`;
        } catch {
          chatId = `${formattedNumber}@c.us`;
        }
      }
      // 修复 whatsapp-web.js v1.34.7 在新版 WhatsApp Web 上发送媒体时的 `__x_id` 冲突：
      // processMediaData 返回的 MediaData 带 MobX 内部 `__x_id`，展开进 message 时会覆盖 message.id 导致报错。
      const pupPage = (client as unknown as {
        pupPage?: { evaluate: <T>(fn: () => T) => Promise<T> };
      }).pupPage;
      if (pupPage) {
        await pupPage.evaluate(() => {
          const w = window as unknown as { WWebJS?: Record<string, any> };
          if (w.WWebJS && typeof w.WWebJS.processMediaData === "function" && !w.WWebJS.__patchedMediaId) {
            const orig = w.WWebJS.processMediaData;
            w.WWebJS.processMediaData = async function (...args: unknown[]) {
              const res = await orig.apply(this, args);
              if (res && typeof res === "object") {
                try { delete (res as Record<string, unknown>).__x_id; } catch {}
              }
              return res;
            };
            w.WWebJS.__patchedMediaId = true;
          }
        });
      }

      let finalMime = opts.mimetype;
      let finalBase64 = opts.base64Data;
      let finalFileName = opts.fileName;
      let sendAudioAsVoice = false;
      let forceDoc = !finalMime.startsWith("image/") && !finalMime.startsWith("video/") && !finalMime.startsWith("audio/");

      // 语音消息（浏览器录音 webm / 上传 wav 等）优先用 ffmpeg 转为 WhatsApp 原生支持的 ogg/opus 语音条
      if (finalMime.startsWith("audio/")) {
        if (finalMime.includes("ogg")) {
          sendAudioAsVoice = true;
        } else {
          try {
            const { execFileSync } = await import("node:child_process");
            const tmpIn = path.join(WA_MEDIA_DIR, `tmp_in_${Date.now()}_${randomBytes(3).toString("hex")}`);
            const tmpOut = `${tmpIn}.ogg`;
            fs.writeFileSync(tmpIn, Buffer.from(finalBase64, "base64"));
            try {
              execFileSync("ffmpeg", ["-y", "-i", tmpIn, "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", tmpOut], {
                stdio: "ignore",
                timeout: 15000
              });
              finalBase64 = fs.readFileSync(tmpOut).toString("base64");
              finalMime = "audio/ogg; codecs=opus";
              finalFileName = finalFileName.replace(/\.[^.]+$/, "") + ".ogg";
              sendAudioAsVoice = true;
            } finally {
              try { fs.unlinkSync(tmpIn); } catch {}
              try { fs.unlinkSync(tmpOut); } catch {}
            }
          } catch {
            // 若宿主机未安装 ffmpeg，对 wav 等非 mp3/ogg 格式降级为文档附件发送确保送达
            if (!finalMime.includes("mpeg") && !finalMime.includes("mp4")) {
              forceDoc = true;
            }
          }
        }
      }

      // 视频：WhatsApp 硬限制 16MB，超了必须先压。压不下来就降级成文档发，至少保证送达。
      // 另外 iPhone 的 .mov(HEVC) / 安卓 3gp 即使只有几 MB 也统一转成 mp4/H.264——
      // 原样发出去对方常常只看到「无法播放此视频」，这是「视频发不出去」的另一大来源。
      if (finalMime.startsWith("video/")) {
        const rawBytes = Buffer.from(finalBase64, "base64").length;
        const baseVideoMime = finalMime.split(";")[0].trim().toLowerCase();
        const overLimit = rawBytes > WA_VIDEO_SEND_LIMIT_BYTES;
        const needTranscode = baseVideoMime !== "video/mp4" && baseVideoMime !== "video/webm";
        if (overLimit || needTranscode) {
          console.log(
            `[whatsapp] 视频 ${(rawBytes / 1024 / 1024).toFixed(1)}MB ` +
              (overLimit ? "超过 16MB，开始压缩…" : `（${baseVideoMime}）转 mp4 后发送…`)
          );
          const compressed = await compressVideoForWhatsapp(finalBase64, finalFileName, {
            transcodeOnly: !overLimit
          });
          if (compressed) {
            finalBase64 = compressed.base64;
            finalMime = "video/mp4";
            finalFileName = finalFileName.replace(/\.[^.]+$/, "") + ".mp4";
            console.log(`[whatsapp] 视频已处理 ${compressed.fromMb}MB → ${compressed.sizeMb}MB`);
          } else {
            forceDoc = true;
            console.log("[whatsapp] 视频压不到 15MB 以内，降级为文档方式发送");
          }
        }
      }

      // 图片/音频同样受 WhatsApp 16MB 媒体上限约束（上传入口统一放行 30MB）。
      // 超过 16MB 的图片、音频按文档方式发送，保证 30MB 以内的附件不会卡在最后一步发不出去。
      if (!forceDoc && (finalMime.startsWith("image/") || finalMime.startsWith("audio/"))) {
        const oversizeBytes = Buffer.from(finalBase64, "base64").length;
        if (oversizeBytes > WA_VIDEO_SEND_LIMIT_BYTES) {
          forceDoc = true;
          sendAudioAsVoice = false;
          console.log(
            `[whatsapp] ${finalMime} ${(oversizeBytes / 1024 / 1024).toFixed(1)}MB 超过 16MB，改为文档方式发送`
          );
        }
      }

      const media = new MessageMedia(finalMime, finalBase64, finalFileName);
      console.log(`[whatsapp] Sending media (${finalFileName}, ${finalMime}) via ${clientId} -> ${chatId}`);
      const sentMedia = await client.sendMessage(chatId, media, {
        ...(opts.caption && !sendAudioAsVoice ? { caption: opts.caption } : {}),
        ...(sendAudioAsVoice ? { sendAudioAsVoice: true } : {}),
        ...(forceDoc ? { sendMediaAsDocument: true } : {})
      });
      return { ok: true, waMessageId: sentMessageId(sentMedia) };
    } catch (error) {
      console.error("[whatsapp] Error sending media message:", error);
      return { ok: false, waMessageId: "" };
    }
  }

  // 获取客户端状态
  getClientStatus(clientId: string): "connected" | "disconnected" | "qr-pending" | "authenticating" | "error" {
    return this.statuses.get(clientId) || "disconnected";
  }

  getLatestQr(clientId: string): string {
    return this.latestQr.get(clientId) || "";
  }

  getLastError(clientId: string): string {
    return this.lastErrors.get(clientId) || "";
  }

  getLoadingInfo(clientId: string): string {
    return this.loadingInfo.get(clientId) || "";
  }

  getConnectedPhone(clientId: string): string {
    return this.connectedPhones.get(clientId) || "";
  }

  getQrAttempt(clientId: string): number {
    return this.qrAttempts.get(clientId) || 0;
  }

  getClientOwner(clientId: string): string {
    return this.userByClient.get(clientId) || "";
  }

  // 刷新活跃时间戳（用户在线操作 CRM 时调用，防止误休眠）
  touchActivity(clientId: string): void {
    if (!clientId) return;
    this.lastActivityAt.set(clientId, Date.now());
  }

  // 主动休眠：关闭 Chrome 释放全部内存，但保留 .wwebjs_auth 登录态，下次登录/发消息时免扫码自动唤醒
  async hibernateClient(clientId: string, reason = "manual"): Promise<boolean> {
    if (!clientId) return false;
    this.hibernatedClients.add(clientId);
    if (!this.clients.has(clientId)) return true;
    console.log(`[whatsapp] 正在休眠客户端 ${clientId}（原因：${reason}），释放 Chrome 内存并保留本地登录态`);
    await this.destroyClientSafely(clientId, "disconnected", undefined, true);
    return true;
  }

  isHibernated(clientId: string): boolean {
    return Boolean(clientId && this.hibernatedClients.has(clientId) && !this.clients.has(clientId) && this.hasSavedSession(clientId));
  }

  // 断开客户端（彻底解绑：安全关闭并清理会话目录）
  async disconnectClient(clientId: string) {
    this.hibernatedClients.delete(clientId);
    await this.destroyClientSafely(clientId, "disconnected", undefined, false);
  }

  // 获取所有活跃客户端
  getActiveClients(): string[] {
    return Array.from(this.clients.keys());
  }
}

// Twilio 客户端管理器
class TwilioManager {
  private client: twilio.Twilio | null = null;
  private accountSid: string = "";
  private authToken: string = "";
  private webhookUrl: string = "";

  // 初始化 Twilio 客户端
  initialize(accountSid: string, authToken: string, webhookUrl: string) {
    this.accountSid = accountSid;
    this.authToken = authToken;
    this.webhookUrl = webhookUrl;
    this.client = twilio(accountSid, authToken);
  }

  // 检查是否已初始化
  isInitialized(): boolean {
    return this.client !== null;
  }

  // 发送 WhatsApp 消息
  async sendMessage(from: string, to: string, body: string): Promise<boolean> {
    if (!this.client) {
      throw new Error("Twilio client not initialized");
    }

    try {
      // Twilio WhatsApp 格式: whatsapp:+1234567890
      const fromNumber = from.startsWith("whatsapp:") ? from : `whatsapp:${from}`;
      const toNumber = to.startsWith("whatsapp:") ? to : `whatsapp:${to}`;

      const message = await this.client.messages.create({
        from: fromNumber,
        to: toNumber,
        body: body
      });

      console.log(`Twilio message sent: ${message.sid}`);
      return true;
    } catch (error) {
      console.error("Error sending Twilio message:", error);
      return false;
    }
  }

  // 发送模板消息（用于首次联系）
  async sendTemplateMessage(from: string, to: string, templateSid: string, variables: Record<string, string>): Promise<boolean> {
    if (!this.client) {
      throw new Error("Twilio client not initialized");
    }

    try {
      const fromNumber = from.startsWith("whatsapp:") ? from : `whatsapp:${from}`;
      const toNumber = to.startsWith("whatsapp:") ? to : `whatsapp:${to}`;

      const message = await this.client.messages.create({
        from: fromNumber,
        to: toNumber,
        contentSid: templateSid,
        contentVariables: JSON.stringify(variables)
      });

      console.log(`Twilio template message sent: ${message.sid}`);
      return true;
    } catch (error) {
      console.error("Error sending Twilio template message:", error);
      return false;
    }
  }

  // 验证 Webhook 签名
  validateWebhook(signature: string, url: string, params: Record<string, any>): boolean {
    if (!this.authToken) return false;
    return twilio.validateRequest(this.authToken, signature, url, params);
  }

  // 获取账号信息
  async getAccountInfo() {
    if (!this.client) {
      throw new Error("Twilio client not initialized");
    }
    return await this.client.api.accounts(this.accountSid).fetch();
  }
}

// 导出单例
export const whatsappWebManager = new WhatsAppWebManager();
export const twilioManager = new TwilioManager();
