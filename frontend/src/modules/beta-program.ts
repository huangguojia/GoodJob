/**
 * 内测申请（登录页第二页签）与到期页。
 *
 * 约束（见开发文档 11.3）：
 *  - 全站只有这一个名额轮询定时器（1 秒 tick，每 10 秒拉一次状态），
 *    倒计时复用同一个 tick，不再开第二个 setInterval；
 *  - 页面隐藏时暂停拉取，`visibilitychange` 恢复；
 *  - 错误文案按后端 code 逐条映射，`api()` 不会自动 toast。
 */
import { qs } from "./shared";
import { toast } from "./ui";
import { completeLogin } from "./auth";
import { type User } from "./models";

interface BetaStatus {
  capacity: number;
  active: number;
  remaining: number;
  accepting: boolean;
  nextReleaseAt: string | null;
  serverTime: string;
  trialHours: number;
  maxMembersPerTeam: number;
  channels: { email: boolean; sms: boolean };
  enabled: boolean;
}

type BetaChannel = "email" | "sms";

const POLL_TICKS = 10;
const ERROR_TEXT: Record<string, string> = {
  CAPTCHA_INVALID: "图形验证码已过期，请刷新后重试",
  INVALID_TARGET: "请输入有效的邮箱 / 手机号",
  DISPOSABLE_EMAIL: "请使用常用邮箱，临时邮箱无法参与内测",
  CODE_INVALID: "验证码不正确",
  CODE_EXPIRED: "验证码已过期，请重新获取",
  CODE_TOO_MANY: "验证码错误次数过多，请重新获取",
  PASSWORD_WEAK: "密码至少 8 位，且不能与邮箱/昵称相同",
  AGREEMENT_REQUIRED: "请先阅读并同意内测协议",
  NAME_REQUIRED: "请填写昵称与「点赞了没有」",
  BETA_FULL: "刚才最后一个名额被占用了，最近会有名额释放",
  BETA_BUSY: "当前申请人数较多，请十几秒后重试",
  IDENTITY_USED: "该邮箱已申请过内测，不能重复申请。如需重新体验请联系管理员",
  IDENTITY_CONFLICT: "该邮箱已被系统其它账号占用，请换一个",
  RATE_LIMITED: "操作太频繁，请稍后再试",
  BETA_DISABLED: "内测申请暂未开放",
  CHANNEL_OFF: "该方式暂未开放，请用邮箱申请",
  MAIL_UNAVAILABLE: "验证码发送失败，请稍后重试",
  SMS_UNAVAILABLE: "短信通道尚未开放，请用邮箱申请",
  TEAM_EXPIRED: "内测已结束，请联系管理员续期",
  TEAM_SUSPENDED: "该团队已被暂停，请联系管理员"
};

let status: BetaStatus | null = null;
let captchaToken = "";
let channel: BetaChannel = "email";
let countdown = 0;
let ticker: number | null = null;
let tickCount = 0;
type LoginTab = "login" | "group" | "vip" | "reward" | "beta";
const LOGIN_TAB_VIEW: Record<LoginTab, string> = {
  login: "loginView",
  group: "groupView",
  vip: "vipView",
  reward: "rewardView",
  beta: "betaRegisterView"
};
let activeTab: LoginTab = "login";
let busy = false;

function formatWhen(iso: string | null) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function humanLeft(iso: string | null) {
  if (!iso) return "";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.round((ms % 3_600_000) / 60_000);
  if (hours > 0) return `${hours} 小时 ${minutes} 分后`;
  return `${Math.max(1, minutes)} 分钟后`;
}

async function betaRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers || {})
    }
  });
  const data = await response.json().catch(() => ({ message: "网络异常，请稍后重试" }));
  if (!response.ok) {
    const error = new Error(String((data as { message?: string }).message || "请求失败")) as Error & {
      code?: string;
      status?: number;
      retryAfter?: number;
      nextReleaseAt?: string | null;
    };
    error.code = String((data as { code?: string }).code || "");
    error.status = response.status;
    error.retryAfter = Number((data as { retryAfter?: number }).retryAfter || 0) || undefined;
    error.nextReleaseAt = (data as { nextReleaseAt?: string | null }).nextReleaseAt ?? null;
    throw error;
  }
  return data as T;
}

function setError(message: string, tone: "error" | "info" = "error") {
  const box = qs<HTMLElement>("#betaError");
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.textContent = "";
    return;
  }
  box.hidden = false;
  box.textContent = message;
  box.classList.toggle("is-info", tone === "info");
}

function explainError(error: unknown) {
  const coded = error as { code?: string; message?: string; retryAfter?: number };
  const base = (coded?.code && ERROR_TEXT[coded.code]) || coded?.message || "请求失败，请稍后重试";
  if (coded?.code === "RATE_LIMITED" && coded.retryAfter) return `${base}（${coded.retryAfter} 秒）`;
  return base;
}

function renderMeter() {
  const meter = qs<HTMLElement>("#betaMeter");
  const submit = qs<HTMLButtonElement>("#betaSubmit");
  if (!meter) return;
  if (!status) {
    meter.textContent = "正在读取名额…";
    meter.classList.remove("is-full");
    if (submit) submit.disabled = true;
    return;
  }
  if (!status.enabled) {
    meter.textContent = "内测申请暂未开放";
    meter.classList.add("is-full");
    if (submit) submit.disabled = true;
    return;
  }
  if (status.remaining <= 0) {
    const left = humanLeft(status.nextReleaseAt);
    meter.innerHTML = `<strong>${status.capacity} 个名额已满</strong> ｜ 最近释放：${formatWhen(status.nextReleaseAt)}${left ? `（${left}）` : ""}`;
    meter.classList.add("is-full");
    if (submit) submit.disabled = true;
    return;
  }
  meter.innerHTML = `内测名额 <strong>${status.capacity}</strong> 个 ｜ 已占用 <strong>${status.active}</strong> 个 ｜ 还剩 <strong>${status.remaining}</strong> 个 ｜ 每人体验 <strong>${status.trialHours}</strong> 小时`;
  meter.classList.remove("is-full");
  if (submit) submit.disabled = !status.accepting || busy;
}

async function refreshStatus() {
  try {
    status = await betaRequest<BetaStatus>("/api/beta/status");
  } catch {
    // 读不到就保持上一次读数，不要把登录页搞成错误页
  }
  renderMeter();
  // tab 栏常驻（社群 / 打赏页签与内测无关）；内测停用时只隐藏「申请体验账号」页签
  const betaTabButton = qs<HTMLButtonElement>('#loginTabs .login-tab[data-login-tab="beta"]');
  if (betaTabButton) betaTabButton.hidden = !status?.enabled;
  if (!status?.enabled && activeTab === "beta") switchTab("login");
  const smsTab = qs<HTMLButtonElement>('#betaChannelSwitch button[data-beta-channel="sms"]');
  if (smsTab) smsTab.hidden = !status?.channels.sms;
  if (status && !status.channels.email && status.channels.sms) selectChannel("sms");
}

async function loadCaptcha() {
  const button = qs<HTMLButtonElement>("#betaCaptchaRefresh");
  try {
    const data = await betaRequest<{ token: string; svg: string }>("/api/beta/captcha");
    captchaToken = data.token;
    if (button) button.innerHTML = data.svg;
  } catch {
    if (button) button.textContent = "点此重试";
  }
  const answer = qs<HTMLInputElement>("#betaCaptchaAnswer");
  if (answer) answer.value = "";
}

function updateSendButton() {
  const button = qs<HTMLButtonElement>("#betaSendCode");
  if (!button) return;
  if (countdown > 0) {
    button.disabled = true;
    button.textContent = `${countdown} 秒后重发`;
    return;
  }
  button.disabled = busy;
  button.textContent = "获取验证码";
}

function startTicker() {
  if (ticker) return;
  ticker = window.setInterval(() => {
    if (countdown > 0) {
      countdown -= 1;
      updateSendButton();
    }
    if (activeTab !== "beta") return;
    if (document.hidden) return;
    tickCount += 1;
    if (tickCount % POLL_TICKS === 0) void refreshStatus();
  }, 1000);
}

function selectChannel(next: BetaChannel) {
  channel = next;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#betaChannelSwitch button")) {
    const isActive = button.dataset.betaChannel === next;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", String(isActive));
  }
  const label = qs<HTMLElement>("#betaTargetLabel");
  const input = qs<HTMLInputElement>("#betaTarget");
  if (label) label.textContent = next === "sms" ? "手机号" : "邮箱";
  if (input) {
    input.value = "";
    input.placeholder = next === "sms" ? "请输入手机号" : "请输入常用邮箱";
    input.autocomplete = next === "sms" ? "tel" : "email";
    input.inputMode = next === "sms" ? "tel" : "email";
  }
  setError("");
}

function switchTab(next: LoginTab) {
  activeTab = next;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#loginTabs .login-tab")) {
    const isActive = button.dataset.loginTab === next;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-selected", String(isActive));
  }
  for (const [tab, viewId] of Object.entries(LOGIN_TAB_VIEW) as Array<[LoginTab, string]>) {
    const view = qs<HTMLElement>(`#${viewId}`);
    if (view) view.hidden = tab !== next;
  }
  setError("");
  if (next === "beta") {
    tickCount = 0;
    void refreshStatus();
    void loadCaptcha();
    startTicker();
  }
}

async function sendCode() {
  if (busy) return;
  const target = qs<HTMLInputElement>("#betaTarget")?.value.trim() || "";
  const answer = qs<HTMLInputElement>("#betaCaptchaAnswer")?.value.trim() || "";
  if (!target) {
    setError(channel === "sms" ? "请先填写手机号" : "请先填写邮箱");
    return;
  }
  if (!answer) {
    setError("请先填写图形验证码的计算结果");
    return;
  }
  busy = true;
  updateSendButton();
  setError("");
  try {
    const data = await betaRequest<{ ok: boolean; masked: string; cooldownSeconds: number; debugCode?: string }>(
      "/api/beta/verify-code",
      { method: "POST", body: JSON.stringify({ channel, target, captchaToken, captchaAnswer: answer }) }
    );
    countdown = Math.max(1, Number(data.cooldownSeconds) || 60);
    updateSendButton();
    if (data.debugCode) {
      const codeInput = qs<HTMLInputElement>("#betaCode");
      if (codeInput) codeInput.value = data.debugCode;
      setError(`本地调试模式：验证码 ${data.debugCode}（未真实发信）`, "info");
    } else {
      setError(`验证码已发送至 ${data.masked}，10 分钟内有效`, "info");
    }
  } catch (error) {
    setError(explainError(error));
    void loadCaptcha();
  } finally {
    busy = false;
    updateSendButton();
  }
}

async function submitRegister() {
  if (busy) return;
  const target = qs<HTMLInputElement>("#betaTarget")?.value.trim() || "";
  const code = qs<HTMLInputElement>("#betaCode")?.value.trim() || "";
  const name = qs<HTMLInputElement>("#betaName")?.value.trim() || "";
  const company = qs<HTMLInputElement>("#betaCompany")?.value.trim() || "";
  const password = qs<HTMLInputElement>("#betaPassword")?.value || "";
  const agreed = Boolean(qs<HTMLInputElement>("#betaAgreed")?.checked);
  if (!target) return setError(channel === "sms" ? "请填写手机号" : "请填写邮箱");
  if (!code) return setError("请填写收到的验证码");
  if (name.length < 2) return setError("请填写昵称（至少 2 个字）");
  if (company.length < 2) return setError("请填写「点赞了没有」（至少 2 个字）");
  if (password.length < 8) return setError("密码至少 8 位");
  if (!agreed) return setError("请先阅读并同意内测协议");

  busy = true;
  const button = qs<HTMLButtonElement>("#betaSubmit");
  if (button) {
    button.disabled = true;
    button.textContent = "正在开通…";
  }
  setError("");
  try {
    const data = await betaRequest<{ user: User; beta: { seatNo: number; expiresAt: string; memberLimit: number } }>(
      "/api/beta/register",
      {
        method: "POST",
        body: JSON.stringify({
          channel,
          target,
          code,
          name,
          company,
          password,
          phone: channel === "sms" ? "" : "",
          email: channel === "email" ? "" : "",
          agreed
        })
      }
    );
    hideBetaExpired();
    toast(`内测已开通：第 ${data.beta.seatNo} 个名额，${formatWhen(data.beta.expiresAt)} 到期`, "success");
    await completeLogin(data.user);
  } catch (error) {
    const coded = error as { code?: string; nextReleaseAt?: string | null };
    setError(explainError(error));
    if (coded.code === "BETA_FULL") void refreshStatus();
    if (coded.code === "CAPTCHA_INVALID") void loadCaptcha();
    busy = false;
    if (button) {
      button.disabled = false;
      button.textContent = "开通内测";
    }
    return;
  }
  busy = false;
  if (button) {
    button.disabled = false;
    button.textContent = "开通内测";
  }
}

export interface BetaExpiredInfo {
  title?: string;
  message?: string;
  expiresAt?: string | null;
}

export function showBetaExpired(info: BetaExpiredInfo = {}) {
  const screen = qs<HTMLElement>("#betaExpiredScreen");
  if (!screen) return;
  const title = qs<HTMLElement>("#betaExpiredTitle");
  const message = qs<HTMLElement>("#betaExpiredMessage");
  const at = qs<HTMLElement>("#betaExpiredAt");
  if (title && info.title) title.textContent = info.title;
  if (message && info.message) message.textContent = info.message;
  if (at) at.textContent = info.expiresAt ? formatWhen(info.expiresAt) : "—";
  screen.hidden = false;
}

export function hideBetaExpired() {
  const screen = qs<HTMLElement>("#betaExpiredScreen");
  if (screen) screen.hidden = true;
}

/**
 * 登录失败的分流：内测到期/封禁不显示「账号或密码错误」，直接给到期页。
 * 返回 true 表示已经处理（调用方不要再 toast）。
 */
export async function handleBetaLoginFailure(error: unknown): Promise<boolean> {
  const coded = error as { code?: string; message?: string };
  if (coded?.code !== "TEAM_EXPIRED" && coded?.code !== "TEAM_SUSPENDED") return false;
  const expired = coded.code === "TEAM_EXPIRED";
  const email = qs<HTMLInputElement>("#loginEmail")?.value.trim() || "";
  let expiresAt: string | null = null;
  let company = "";
  try {
    const me = await betaRequest<{ beta: boolean; expiresAt?: string; company?: string }>("/api/beta/me");
    expiresAt = me.expiresAt || null;
    company = me.company || "";
  } catch {
    // 会话已经失效时读不到，就用文案兜底
  }
  showBetaExpired({
    title: expired ? "这次体验已经到期" : "该团队已被暂停",
    message: expired
      ? `${company ? `${company} 的` : "该账号的"}内测体验已结束，名额已释放给下一位申请人。已录入的客户与单据会保留 30 天，不会立即删除。同一邮箱不可重复申请${email ? `（${email}）` : ""}，需要管理员释放后可再次申请。`
      : "该团队已被管理员暂停，请联系内测管理员了解原因并申请恢复。",
    expiresAt
  });
  return true;
}

/** 已登录的内测用户：到期前 2 小时给一次提醒（只在页面加载时判断一次） */
async function notifyDeadline() {
  try {
    const me = await betaRequest<{ beta: boolean; hoursLeft?: number; expiresAt?: string }>("/api/beta/me");
    if (!me.beta) return;
    const hours = Number(me.hoursLeft || 0);
    if (hours > 0 && hours <= 2) {
      toast(`内测体验将在 ${formatWhen(me.expiresAt || null)} 到期，请及时保存需要的数据`, "warn");
    }
  } catch {
    // 未登录或非内测团队：静默
  }
}

/**
 * 退出登录时把登录遮罩复位到「登录」页签。
 * 不复位的话，用户注册后退出会停在「申请内测」表单上，看不到密码输入框。
 */
export function resetBetaLoginTab() {
  switchTab("login");
}

export function initBetaProgram() {
  const tabs = qs<HTMLElement>("#loginTabs");
  if (!tabs) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>("#loginTabs .login-tab")) {
    button.addEventListener("click", () => switchTab((button.dataset.loginTab as LoginTab) || "login"));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("#betaChannelSwitch button")) {
    button.addEventListener("click", () => selectChannel(button.dataset.betaChannel === "sms" ? "sms" : "email"));
  }
  qs<HTMLButtonElement>("#betaCaptchaRefresh")?.addEventListener("click", () => void loadCaptcha());
  qs<HTMLButtonElement>("#betaSendCode")?.addEventListener("click", () => void sendCode());
  qs<HTMLButtonElement>("#betaSubmit")?.addEventListener("click", () => void submitRegister());
  qs<HTMLButtonElement>("#betaExpiredBack")?.addEventListener("click", () => {
    hideBetaExpired();
    document.body.classList.remove("is-authenticated");
    switchTab("login");
  });
  qs<HTMLButtonElement>("#betaExpiredContact")?.addEventListener("click", () => {
    toast("请把申请时用的邮箱发给内测管理员，说明需要续期或重新开通", "info");
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && activeTab === "beta") void refreshStatus();
  });
  void refreshStatus();
  void notifyDeadline();
}
