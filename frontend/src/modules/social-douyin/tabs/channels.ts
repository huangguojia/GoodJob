/**
 * 平台 tab（配置与合规说明）
 *
 * 这一页的作用是把"做不到的事"明写在界面上：
 * - 23 项权限不可裁剪、24 小时过期；
 * - 截流回复（回复他人作品评论）平台不提供，不是我们没做；
 * - 播放量/完播率/流量来源拿不到；
 * - 抖音国内 ≠ TikTok 海外，本模块服务国内内容，海外获客走 WhatsApp / 开发信。
 */
import { escapeHtml } from "../../shared";
import { toast } from "../../ui";
import { douyinApi } from "../api";
import type { SdyContext } from "../page";
import { authLabel, formatLeft, readMonitorSnapshot, refreshNow } from "../monitor";
import { chip, fmtDateTime, sdyIcon, sectionTitle } from "../ui-kit";

export async function renderChannels(page: HTMLElement, ctx: SdyContext): Promise<void> {
  const snapshot = readMonitorSnapshot();
  const health = ctx.health;
  const overview = ctx.overview;
  const landingDomain = overview?.account.landingDomain || "";
  const failureRate = snapshot?.cli.recentFailureRate ?? 0;

  page.innerHTML = `<div class="sdy-page-inner">
    <header class="sdy-head">
      <div class="sdy-head-main">
        <span class="sdy-logo">${sdyIcon("gear")}</span>
        <div><h1>平台与授权</h1><p>授权状态、CLI 健康度、归因配置与合规边界</p></div>
        ${overview ? chip(overview.auth.status === "valid" ? "green" : overview.auth.status === "expired" ? "amber" : "gray", overview.auth.status === "valid" ? "已授权" : overview.auth.status === "expired" ? "已过期" : "未授权") : ""}
      </div>
      <div class="sdy-head-status">
        <button type="button" class="sdy-btn" data-sdy-action="auth-begin">${sdyIcon("link")}扫码授权</button>
        <button type="button" class="sdy-btn" data-sdy-action="logout">退出登录</button>
      </div>
    </header>

    <div class="sdy-grid-2">
      <section class="sdy-card">
        ${sectionTitle("授权状态")}
        <dl class="sdy-kv">
          <div><dt>当前状态</dt><dd data-sdy-auth>${escapeHtml(authLabel(snapshot))}</dd></div>
          <div><dt>过期时间</dt><dd>${fmtDateTime(overview?.auth.expiresAt || null)}</dd></div>
          <div><dt>已授权范围</dt><dd>${overview?.auth.scopeCount ? `${overview.auth.scopeCount} 项` : "—"}</dd></div>
          <div><dt>账号</dt><dd>${escapeHtml(overview?.account.nickname || "—")}</dd></div>
        </dl>
        <p class="sdy-note">授权固定 24 小时，且<b>不能只给只读权限</b>（平台把 23 项权限打包发放）。
          到期前 2 小时概览页会出现琥珀提示，点一次「重新授权」即可续期。</p>
      </section>

      <section class="sdy-card">
        ${sectionTitle("CLI 健康度")}
        <dl class="sdy-kv">
          <div><dt>是否安装</dt><dd>${health?.cli.installed ? "已检测到" : "未检测到"}</dd></div>
          <div><dt>版本</dt><dd>${escapeHtml(health?.cli.version || "—")}</dd></div>
          <div><dt>二进制</dt><dd class="sdy-mono">${escapeHtml(health?.cli.binary || "—")}</dd></div>
          <div><dt>7 日失败率</dt><dd>${Math.round(failureRate * 100)}%</dd></div>
          <div><dt>登录态目录</dt><dd class="sdy-mono">${escapeHtml(health?.configDir || "默认（与其它 profile 共用）")}</dd></div>
        </dl>
        ${health?.cli.installed ? "" : '<p class="sdy-warn">未检测到 douyin-open-cli。这一页是安装入口，按下面三步装好后 30 秒内自动识别，不用重启后端：<br/>① 从抖音开放平台下载对应平台的二进制；② 放到 PATH 里（或设 <code>DOUYIN_CLI_BIN</code> 指向它）；③ 回来点「扫码授权」。</p>'}
        ${failureRate > 0.3 ? '<p class="sdy-warn">失败率偏高：多半是授权过期或 CLI 未升级。先重新授权，仍失败就看后端日志里的 douyin_cli_calls 审计表。</p>' : ""}
      </section>

      <section class="sdy-card sdy-span-2">
        ${sectionTitle("询盘归因：落地页域名", "配了它，「带来询盘」才有数；不配就显示 —")}
        <div class="sdy-row">
          <input type="text" class="sdy-input sdy-mono" data-sdy-landing placeholder="例如：www.your-site.com" value="${escapeHtml(landingDomain)}" />
          <button type="button" class="sdy-btn sdy-btn-primary" data-sdy-action="save-landing">保存</button>
          <button type="button" class="sdy-btn" data-sdy-action="refresh-profile">刷新账号资料</button>
        </div>
        <p class="sdy-note">
          发布作品时会生成 <code>https://&lt;域名&gt;/?gj_dy=&lt;作品id&gt;</code>，客户从落地页提交询盘后，
          URL 会写进线索的 <code>source_url</code>，于是能反查"哪条视频带来了多少线索、多少成交"。
          不带这个参数的线索不计入归因——所以这一列显示的是<b>下限</b>，不是全量。
        </p>
        ${landingDomain ? `<p class="sdy-mono">示例：https://${escapeHtml(landingDomain)}/?gj_dy=7412345678901234567</p>` : ""}
      </section>

      <section class="sdy-card sdy-span-2">
        ${sectionTitle("合规边界（这一页是静态说明，不是弹窗）")}
        <div class="sdy-compliance">
          <div class="sdy-compliance-item is-red">
            <b>不做：截流回复</b>
            <p>平台文档原文：回复评论接口「只能回复授权用户自己发布的视频」，适用场景写明「不是任意视频的评论」。
              这不是尺度问题，是接口不提供。绕过去只能靠爬虫/模拟登录/逆向接口，同时违反开放平台协议与社区公约，
              封号不可申诉。<b>本模块不提供任何绕过手段。</b></p>
          </div>
          <div class="sdy-compliance-item">
            <b>不做：无人值守群发</b>
            <p>规则只能出草稿，发送必须人工确认。批量确认也逐条预演，失败的不发、不扣日限。</p>
          </div>
          <div class="sdy-compliance-item">
            <b>不做：估算播放量</b>
            <p>平台不通过 CLI 提供播放量、完播率、涨粉、流量来源。需要这些数据，请从创作者后台导出 CSV 导入。
              用点赞数乘系数猜播放量是编数据，本模块不允许。</p>
          </div>
          <div class="sdy-compliance-item">
            <b>注意：抖音国内 ≠ TikTok 海外</b>
            <p>本模块服务国内内容与内销线索。海外获客请走 WhatsApp / 开发信链路——那才是 GoodJob 的主线。</p>
          </div>
          <div class="sdy-compliance-item">
            <b>注意：AI 生成内容需标识</b>
            <p>用 AI 生成的作品投稿时，平台要求按规定做生成内容标识。本工具不会替你判断内容合规性。</p>
          </div>
          <div class="sdy-compliance-item">
            <b>注意：单机单登录态</b>
            <p>同一份登录态只能对应一个账号。开发库与个人库请用
              <code>DOUYIN_OPEN_CLI_CONFIG_DIR</code> 隔离，否则在一侧「退出登录」会让另一侧的同步全部失败。</p>
          </div>
        </div>
      </section>
    </div>
  </div>`;

  bind(page, ctx);
}

function bind(page: HTMLElement, ctx: SdyContext): void {
  page.onclick = async (event) => {
    const action = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sdy-action]")?.dataset.sdyAction || "";
    if (action === "save-landing") {
      const input = page.querySelector<HTMLInputElement>("[data-sdy-landing]");
      const value = (input?.value || "").trim();
      try {
        await douyinApi.setAccount({ landingDomain: value });
        toast(value ? "落地页域名已保存" : "已清空落地页域名（归因将显示 —）", "success");
        await renderChannels(page, ctx);
        void import("../page").then((m) => m.renderSocialDouyinPage());
      } catch (error) {
        toast(error instanceof Error ? error.message : "保存失败", "error");
      }
      return;
    }
    if (action === "refresh-profile") {
      try {
        const result = await douyinApi.setAccount({ refreshProfile: true });
        toast(result.profileError ? `资料刷新失败：${result.profileError}` : "账号资料已刷新", result.profileError ? "error" : "success");
        await renderChannels(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "刷新失败", "error");
      }
      return;
    }
    if (action === "logout") {
      if (!window.confirm("退出后本机登录态会被清除，需要重新扫码。确定？")) return;
      try {
        await douyinApi.authLogout();
        toast("已退出登录", "success");
        await refreshNow();
        await renderChannels(page, ctx);
      } catch (error) {
        toast(error instanceof Error ? error.message : "退出失败", "error");
      }
    }
  };
}

export { formatLeft };
