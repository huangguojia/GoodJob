import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH || "",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium"
].filter(Boolean);

function findChromeBinary(): string {
  for (const p of CHROME_CANDIDATES) {
    if (p && fs.existsSync(p)) return p;
  }
  return "";
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 极速兜底纯文本 PDF（当环境无 Chrome 时确保依然产出合法可打开 PDF）
function buildFallbackPdfBuffer(title: string, lines: string[]): Buffer {
  const safe = (t: string) => t.replace(/[^\x20-\x7E]/g, "?").replace(/[()\\]/g, "\\$&").slice(0, 90);
  const ops: string[] = ["BT", "/F1 16 Tf", "50 760 Td", `(${safe(title)}) Tj`, "/F1 11 Tf", "0 -26 Td"];
  for (const line of lines.slice(0, 32)) {
    ops.push(`(${safe(line)}) Tj`, "0 -18 Td");
  }
  ops.push("ET");
  const stream = ops.join("\n");
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objs) {
    offsets.push(pdf.length);
    pdf += o;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

export async function generateStyledPdfFile(params: {
  outDir: string;
  fileName: string;
  docTitle: string;
  docNo: string;
  subtitle: string;
  templateStyle?: "default" | "longtec" | "custom-b" | "custom-c";
  templateLabel?: string;
  metaPairs: Array<{ label: string; value: string }>;
  columns: string[];
  rows: string[][];
  summaryLine: string;
  footerNotes: string[];
}): Promise<{ fullPath: string; fileName: string; sizeBytes: number; engine: "chrome" | "fallback" }> {
  fs.mkdirSync(params.outDir, { recursive: true });
  const safeFile = params.fileName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").replace(/\.pdf$/i, "") + ".pdf";
  const fullPath = path.join(params.outDir, safeFile);

  const tpl = params.templateStyle || "default";
  const palette =
    tpl === "longtec"
      ? { accent: "#1e3a8a", headBorder: "#1e3a8a", thBg: "#1e3a8a", totalBg: "#eff6ff", totalBorder: "#93c5fd", totalColor: "#1d4ed8", badge: params.templateLabel || "定制A · 经典制式" }
      : tpl === "custom-b"
        ? { accent: "#111827", headBorder: "#111827", thBg: "#111827", totalBg: "#f9fafb", totalBorder: "#9ca3af", totalColor: "#111827", badge: params.templateLabel || "定制B · 黑白制式" }
        : tpl === "custom-c"
          ? { accent: "#0284c7", headBorder: "#0284c7", thBg: "#0369a1", totalBg: "#f0f9ff", totalBorder: "#7dd3fc", totalColor: "#0369a1", badge: params.templateLabel || "定制C · 湛蓝制式" }
          : { accent: "#4f46e5", headBorder: "#0f172a", thBg: "#0f172a", totalBg: "#ecfdf5", totalBorder: "#a7f3d0", totalColor: "#059669", badge: params.templateLabel || "" };

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif; color: #0f172a; margin: 0; font-size: 12px; line-height: 1.55; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2.5px solid ${palette.headBorder}; padding-bottom: 12px; margin-bottom: 16px; }
  .brand { font-size: 20px; font-weight: 800; letter-spacing: -0.02em; color: ${palette.headBorder}; }
  .sub { font-size: 11.5px; color: #64748b; margin-top: 2px; }
  .tpl-pill { display: inline-block; margin-top: 6px; padding: 2px 8px; border-radius: 4px; font-size: 10.5px; font-weight: 700; color: ${palette.accent}; background: ${palette.totalBg}; border: 1px solid ${palette.totalBorder}; }
  .doc-no { text-align: right; }
  .doc-no strong { font-size: 15px; color: ${palette.accent}; display: block; }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; margin-bottom: 16px; }
  .meta-item span { color: #64748b; font-size: 11px; display: block; }
  .meta-item strong { color: #0f172a; font-size: 12.5px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  th { background: ${palette.thBg}; color: #fff; text-align: left; padding: 8px 10px; font-size: 11.5px; font-weight: 600; }
  td { border-bottom: 1px solid #e2e8f0; padding: 8px 10px; font-size: 12px; vertical-align: top; }
  tr:nth-child(even) td { background: #fafbfd; }
  .total-bar { text-align: right; font-size: 15px; font-weight: 800; color: ${palette.totalColor}; padding: 10px 12px; background: ${palette.totalBg}; border: 1px solid ${palette.totalBorder}; border-radius: 8px; margin-bottom: 14px; }
  .notes { background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px 14px; font-size: 11.5px; color: #78350f; }
  .notes ul { margin: 4px 0 0; padding-left: 16px; }
  .foot { margin-top: 22px; display: flex; justify-content: space-between; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 10px; }
</style>
</head>
<body>
  <div class="head">
    <div>
      <div class="brand">${escapeHtml(params.docTitle)}</div>
      <div class="sub">${escapeHtml(params.subtitle)}</div>
      ${palette.badge ? `<span class="tpl-pill">单据模板：${escapeHtml(palette.badge)}</span>` : ""}
    </div>
    <div class="doc-no">
      <strong>${escapeHtml(params.docNo)}</strong>
      <span style="color:#64748b;font-size:11px;">Date: ${new Date().toISOString().slice(0, 10)}</span>
    </div>
  </div>
  <div class="meta-grid">
    ${params.metaPairs.map((m) => `<div class="meta-item"><span>${escapeHtml(m.label)}</span><strong>${escapeHtml(m.value)}</strong></div>`).join("")}
  </div>
  <table>
    <thead><tr>${params.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead>
    <tbody>
      ${params.rows.map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}
    </tbody>
  </table>
  <div class="total-bar">${escapeHtml(params.summaryLine)}</div>
  <div class="notes">
    <strong>Terms &amp; Remarks / 备注条款：</strong>
    <ul>${params.footerNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>
  </div>
  <div class="foot">
    <span>Generated by GoodJob CRM · Bot Workforce</span>
    <span>Authorized Signature: ______________________</span>
  </div>
</body>
</html>`;

  const chromeBin = findChromeBinary();
  if (chromeBin) {
    const htmlPath = path.join(params.outDir, `${safeFile}.html`);
    fs.writeFileSync(htmlPath, html, "utf8");
    const ok = await new Promise<boolean>((resolve) => {
      execFile(
        chromeBin,
        ["--headless=new", "--disable-gpu", "--no-sandbox", `--print-to-pdf=${fullPath}`, "--no-pdf-header-footer", `file://${htmlPath}`],
        { timeout: 12000 },
        (err) => resolve(!err && fs.existsSync(fullPath) && fs.statSync(fullPath).size > 500)
      );
    });
    try {
      fs.unlinkSync(htmlPath);
    } catch {
      // ignore
    }
    if (ok) {
      return { fullPath, fileName: safeFile, sizeBytes: fs.statSync(fullPath).size, engine: "chrome" };
    }
  }

  const buf = buildFallbackPdfBuffer(params.docTitle, [
    `Doc No: ${params.docNo}`,
    ...params.metaPairs.map((m) => `${m.label}: ${m.value}`),
    params.summaryLine,
    ...params.footerNotes
  ]);
  fs.writeFileSync(fullPath, buf);
  return { fullPath, fileName: safeFile, sizeBytes: buf.length, engine: "fallback" };
}
