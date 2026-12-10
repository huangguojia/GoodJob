/**
 * 执行引擎选择器（搜客 / 自动流共用）。
 *
 * 背景：这两个界面上的任务最终都派给本机 Runner 的某个 CLI，但引擎一直只由
 * 「团队 AI 执行设置」决定，临时想换个引擎（例如这次想用 Antigravity）只能去设置页改，
 * 改完还会影响所有人。这里给界面加一个「本次任务用哪个 CLI」的下拉：
 *
 * - 只影响当前浏览器发起的任务（请求体里的 adapter），**不写回团队设置**；
 * - 选项来自 `/api/ai-engine/settings` 里在线 Runner 真正装着的 CLI，没装的不列；
 * - 只有一种可用引擎时不显示下拉（没有可选的东西，显示只会占地方）；
 * - 选择存在 localStorage，搜客与自动流共用同一个值，切页面不用重选。
 *
 * 服务端仍会兜底：请求里的 adapter 不在白名单、或目标机器没装，会按替补顺序换一个，
 * 所以这里即使选了也别担心把任务派空。
 */
import { qs } from "./shared.js";
import { api } from "./ui.js";

export type CliEngineId = "workbuddy" | "codex" | "muse" | "antigravity";

const CLI_ENGINE_LABELS: Record<CliEngineId, string> = {
  workbuddy: "WorkBuddy CLI",
  codex: "Codex CLI",
  muse: "Muse Code",
  antigravity: "Antigravity CLI"
};

/** 下拉宽度有限：「跟随团队设置（…）」那一项用短名，否则会被截成「WorkBuddy C…」 */
const CLI_ENGINE_SHORT_LABELS: Record<CliEngineId, string> = {
  workbuddy: "WorkBuddy",
  codex: "Codex",
  muse: "Muse",
  antigravity: "Antigravity"
};

/** 与后端 aiEngineFallbackAdapters 的顺序保持一致，选项顺序才不会跳来跳去 */
const CLI_ENGINE_ORDER: CliEngineId[] = ["workbuddy", "codex", "muse", "antigravity"];

const CLI_ENGINE_STORAGE_KEY = "gj_cli_engine_adapter";

const CLI_ENGINE_SELECT_IDS = ["leadFinderEngineSelect", "afEngineSelect"];

interface CliEngineOption {
  id: CliEngineId;
  label: string;
  version: string;
}

interface AiEngineSettingsResponse {
  settings?: { cliAdapter?: string };
  runners?: Array<{
    online?: boolean;
    capabilities?: string[];
    workbuddyVersion?: string;
    codexVersion?: string;
    museVersion?: string;
    antigravityVersion?: string;
  }>;
}

let cliEngineOptions: CliEngineOption[] = [];
let cliEngineTeamDefault = "";
let cliEngineLoaded = false;
let cliEngineLoading: Promise<void> | null = null;

/** 当前浏览器记住的选择；空串 = 跟随团队设置（默认行为，与加这个下拉之前一致） */
export function cliEngineSelection(): string {
  try {
    const value = localStorage.getItem(CLI_ENGINE_STORAGE_KEY) || "";
    return cliEngineOptions.some((item) => item.id === value) ? value : "";
  } catch {
    return "";
  }
}

function storeCliEngineSelection(value: string) {
  try {
    if (value) localStorage.setItem(CLI_ENGINE_STORAGE_KEY, value);
    else localStorage.removeItem(CLI_ENGINE_STORAGE_KEY);
  } catch {
    // 隐私模式下写入会抛错：选择只在本次页面有效，不影响派单
  }
}

function versionOf(
  runner: NonNullable<AiEngineSettingsResponse["runners"]>[number],
  adapter: CliEngineId
) {
  if (adapter === "workbuddy") return (runner.workbuddyVersion || "").trim();
  if (adapter === "codex") return (runner.codexVersion || "").trim();
  if (adapter === "muse") return (runner.museVersion || "").trim();
  return (runner.antigravityVersion || "").trim();
}

/**
 * 只留版本号。
 * 各 CLI 的上报格式不统一：`2.179.3` / `codex-cli 0.144.0` / `Muse Code 1.4.25 (1.4.25-R9361.1)`，
 * 直接拼在引擎名后面会出现「Muse Code · Muse Code 1.4.25…」这种重复。
 */
function compactVersion(version: string) {
  return version.match(/\d+\.\d+(?:\.\d+)?/u)?.[0] || version;
}

/**
 * 从在线 Runner 汇总可用引擎。
 * 不同机器可能装着不同的 CLI，所以按引擎逐个找「任意一台装着的」，不是为了某一台机器渲染。
 */
function optionsFromSettings(payload: AiEngineSettingsResponse): CliEngineOption[] {
  const runners = (payload.runners || []).filter((runner) => runner.online !== false);
  return CLI_ENGINE_ORDER.flatMap((adapter) => {
    const holder = runners.find((runner) => (runner.capabilities || []).includes(adapter));
    if (!holder) return [];
    return [{ id: adapter, label: CLI_ENGINE_LABELS[adapter], version: compactVersion(versionOf(holder, adapter)) }];
  });
}

export async function refreshCliEngineOptions(force = false): Promise<void> {
  if (cliEngineLoaded && !force) return;
  if (cliEngineLoading) return cliEngineLoading;
  cliEngineLoading = (async () => {
    try {
      const payload = await api<AiEngineSettingsResponse>("/api/ai-engine/settings");
      cliEngineOptions = optionsFromSettings(payload);
      cliEngineTeamDefault = labelOf(payload.settings?.cliAdapter);
      cliEngineLoaded = true;
    } catch {
      // 拿不到设置就别硬渲染一个空下拉：留空 = 服务端按团队设置走，和以前一样
      cliEngineOptions = [];
    } finally {
      cliEngineLoading = null;
    }
  })();
  return cliEngineLoading;
}

function renderSelect(select: HTMLSelectElement, teamDefaultLabel: string) {
  const wrapper = select.closest<HTMLElement>("[data-cli-engine-pick]");
  // 只有一种引擎：没有可选项，藏起来，避免让人以为换不换有区别
  const visible = cliEngineOptions.length > 1;
  if (wrapper) wrapper.hidden = !visible;
  if (!visible) {
    select.innerHTML = "";
    return;
  }
  const current = cliEngineSelection();
  select.innerHTML = [
    `<option value="">跟随团队设置${teamDefaultLabel ? `（${teamDefaultLabel}）` : ""}</option>`,
    ...cliEngineOptions.map((item) => (
      `<option value="${item.id}">${item.label}${item.version ? ` · ${item.version}` : ""}</option>`
    ))
  ].join("");
  select.value = current;
}

function labelOf(value: string | undefined): string {
  const id = (value || "") as CliEngineId;
  return CLI_ENGINE_SHORT_LABELS[id] || "";
}

function bindSelect(select: HTMLSelectElement, defaultLabel: string) {
  renderSelect(select, defaultLabel);
  if (select.dataset.cliEngineBound === "1") return;
  select.dataset.cliEngineBound = "1";
  select.addEventListener("change", () => {
    storeCliEngineSelection(select.value);
    // 两个界面共用同一个值：一处改了，另一处同步过去
    CLI_ENGINE_SELECT_IDS.forEach((id) => {
      const other = qs<HTMLSelectElement>(`#${id}`);
      if (other && other !== select) other.value = select.value;
    });
  });
}

/**
 * 挂载所有引擎下拉。可重复调用（页面切换 / 重新渲染后），已绑定的不会重复绑事件。
 * 设置只在第一次真正请求，之后用缓存——下拉选项就是那几个引擎，不需要每次刷。
 */
export async function mountCliEngineSelects(): Promise<void> {
  const selects = CLI_ENGINE_SELECT_IDS
    .map((id) => qs<HTMLSelectElement>(`#${id}`))
    .filter((item): item is HTMLSelectElement => Boolean(item));
  if (!selects.length) return;
  await refreshCliEngineOptions();
  selects.forEach((select) => bindSelect(select, cliEngineTeamDefault));
}

/** 请求体里要带的引擎字段；空串交给服务端忽略（等于跟随团队设置） */
export function cliEnginePayloadField(): { adapter?: string } {
  const value = cliEngineSelection();
  return value ? { adapter: value } : {};
}
