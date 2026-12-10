/**
 * 全局事件绑定（installEvents）。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import type { IntegrationCenterController } from "../integrations/integration-center";
import { loadIntegrations } from "./view-chunks";
import { closeModal, openModal, state } from "../prototype-api";
import { qs } from "./shared";
import { api, toast } from "./ui";
import { hasIamCapability } from "./auth";
import { isMailSectionView } from "./view-chunks";

export let integrationCenterController: IntegrationCenterController | null = null;

/**
 * 集成中心（连接器/权限/审批/活动）整包 126 KB，只在用户进入该视图或点内部消息跳转时才需要。
 * 改成就地懒挂载：首次调用才去拉包并 mount，之后复用同一个 Promise，行为与"启动即挂载"一致。
 */
let integrationCenterPromise: Promise<IntegrationCenterController | null> | null = null;

export function ensureIntegrationCenter(): Promise<IntegrationCenterController | null> {
  if (!integrationCenterPromise) {
    integrationCenterPromise = loadIntegrations()
      .then((mod) => {
        integrationCenterController = mod.mountIntegrationCenter({
          request: api,
          toast,
          openModal,
          closeModal,
          hasPermission: hasIamCapability,
          permissionScopes: (permissionCode: string) => state.iamCapabilities?.permissions[permissionCode] || []
        });
        return integrationCenterController;
      })
      .catch(() => null);
  }
  return integrationCenterPromise;
}

/** 兼容旧调用点：不再在启动时同步挂载，改为触发一次懒加载 */
export function installIntegrationCenterInteractions(): void {
  void ensureIntegrationCenter();
}

/**
 * 清掉「上一版静默内嵌」可能残留在输入框里的默认账号密码。
 *
 * 现在的口径：服务端只下发「能不能一键登录、用哪个账号」，不下发口令，
 * 所以这里不需要认识任何默认账号——只在服务端填过账号时保留，其余情况一律留空。
 */
export function prefillLoginCredentials() {
  if (document.body.classList.contains("is-authenticated")) return;
  const passwordInput = qs<HTMLInputElement>("#loginPassword");
  if (!passwordInput) return;
  // 密码框永远不由前端预填（口令只在服务器文件里）；账号由 initLocalOneClickLogin() 按服务端答复填。
  passwordInput.value = "";
}

/** 邮件中心的子视图在「最近打开」里共用一个页签，别把一节拆成四个标签 */
export function workspaceTabKey(view: string) {
  if (view !== "mail-center" && isMailSectionView(view)) return "mail-center";
  // 任务归档是自动流下的子页面：共用「自动流获客」一个页签
  if (view === "auto-flow-history") return "auto-flow";
  return view;
}
