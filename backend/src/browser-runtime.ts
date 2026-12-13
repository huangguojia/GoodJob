import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * 本机 Chrome/Chromium/Edge 的候选路径。
 * 桌面版通过 GOODJOB_CHROME_CANDIDATES（路径分隔符分隔）补充 Windows 上的安装位置。
 */
export function browserCandidates(): string[] {
  const extra = (process.env.GOODJOB_CHROME_CANDIDATES || "").split(path.delimiter).map((s) => s.trim());
  const win: string[] = [];
  if (process.platform === "win32") {
    for (const base of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      win.push(
        path.join(base, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(base, "Chromium", "Application", "chrome.exe")
      );
    }
  }
  return [
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    ...extra,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ...win,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium"
  ].filter((p): p is string => Boolean(p));
}

export function findBrowserBinary(): string | undefined {
  return browserCandidates().find((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}

/** 读取 Windows「Internet 选项」里的手动代理，返回 http://host:port；未开启返回空串 */
export function detectWindowsProxy(): string {
  if (process.platform !== "win32") return "";
  try {
    const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const enable = execFileSync("reg", ["query", key, "/v", "ProxyEnable"], { timeout: 3000, encoding: "utf8", windowsHide: true });
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enable)) return "";
    const server = execFileSync("reg", ["query", key, "/v", "ProxyServer"], { timeout: 3000, encoding: "utf8", windowsHide: true });
    const raw = (server.match(/ProxyServer\s+REG_SZ\s+(\S+)/i) || [])[1] || "";
    if (!raw) return "";
    // 可能是 host:port，也可能是 http=host:port;https=host:port
    let value = raw;
    if (raw.includes("=")) {
      const parts = Object.fromEntries(raw.split(";").map((seg) => seg.split("=", 2) as [string, string]));
      value = parts.https || parts.http || "";
    }
    if (!value) return "";
    return /^[a-z]+:\/\//i.test(value) ? value : `http://${value}`;
  } catch {
    return "";
  }
}
