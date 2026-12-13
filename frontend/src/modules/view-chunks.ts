/**
 * 视图分包：非首屏视图按需加载。
 *
 * 为什么要这层东西：
 * 入口 prototype-api.ts 曾经静态 import 了全部视图模块，导致浏览器首屏必须下载并解析
 * 整个应用（JS 2.4 MB），而首屏真正用到的只有工作台那一层。视图切换是"点了才需要"的行为，
 * 天然适合懒加载。
 *
 * 使用约束（新增视图必须遵守，详见 DEVELOPMENT_DECISIONS.md「视图分包」）：
 * 1. 视图模块只在 render / 进入该视图时才需要 —— 不许在入口写静态 import。
 * 2. 模块顶层必须是纯定义（函数、类型、常量）。需要在启动时执行的副作用（定时器、事件注册）
 *    要么留在一个显式的小启动模块里，要么像自动流调度器那样"空闲时加载后启动"。
 * 3. 调用方按"渲染可延后"来写：本轮只对返回 void、纯操作 DOM 的渲染函数做懒加载；
 *    返回数据给调用方同步使用的函数（如 getXxx() 取值）不能这样包。
 * 4. 发版后旧 chunk 会被清掉，动态 import 会抛 "Failed to fetch dynamically imported module"。
 *    这里统一兜底成刷新一次，避免用户点进某视图白屏。
 */

const cache = new Map<string, Promise<unknown>>();

function isStaleChunkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg);
}

/**
 * 同一个 chunk 只加载一次；失败后清掉缓存，允许下次重试。
 */
export function loadChunk<T>(id: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(id) as Promise<T> | undefined;
  if (hit) return hit;
  const pending = loader().catch((err) => {
    cache.delete(id);
    // 旧 chunk 404 说明页面还是上一版 index.html：刷新一次即可拿到新入口
    if (isStaleChunkError(err)) window.location.reload();
    throw err;
  });
  cache.set(id, pending);
  return pending;
}

/** 该 chunk 是否已经开始加载（用于"离开视图时停止轮询"这类守卫，避免为清理动作反而拉一个包） */
export function isChunkLoaded(id: string): boolean {
  return cache.has(id);
}

export const loadAutoFlow = () => loadChunk("auto-flow", () => import("./auto-flow"));

export const loadMailCenter = () => loadChunk("mail-center", () => import("./mail-center"));

/**
 * 视图包的统一调用写法。
 *
 * 视图模块里的导出都是"操作 DOM / 发请求"这类可延后行为，调用方不需要它的返回值，
 * 所以统一封装成 withXxx((m) => m.renderXxx())：读起来和直接调用一样，失败则静默
 * （loadChunk 内已处理"旧 chunk 404 → 刷新一次"，这里再吞掉网络抖动，避免未捕获 Promise）。
 */
type OutreachModule = typeof import("./outreach");
export const loadOutreach = () => loadChunk<OutreachModule>("outreach", () => import("./outreach"));
export const withOutreach = (fn: (m: OutreachModule) => void): void => {
  void loadOutreach().then(fn).catch(() => {});
};

type InsightsModule = typeof import("./insights");
export const loadInsights = () => loadChunk<InsightsModule>("insights", () => import("./insights"));
export const withInsights = (fn: (m: InsightsModule) => void): void => {
  void loadInsights().then(fn).catch(() => {});
};

type AgentModule = typeof import("./agent");
export const loadAgent = () => loadChunk<AgentModule>("agent", () => import("./agent"));
export const withAgent = (fn: (m: AgentModule) => void): void => {
  void loadAgent().then(fn).catch(() => {});
};

type IntegrationsModule = typeof import("../integrations/integration-center");
export const loadIntegrations = () =>
  loadChunk<IntegrationsModule>("integrations", () => import("../integrations/integration-center"));

type ShipmentsModule = typeof import("./shipments");
export const loadShipments = () => loadChunk<ShipmentsModule>("shipments", () => import("./shipments"));
export const withShipments = (fn: (m: ShipmentsModule) => void): void => {
  void loadShipments().then(fn).catch(() => {});
};

type SuppliersModule = typeof import("./suppliers");
export const loadSuppliers = () => loadChunk<SuppliersModule>("suppliers", () => import("./suppliers"));
export const withSuppliers = (fn: (m: SuppliersModule) => void): void => {
  void loadSuppliers().then(fn).catch(() => {});
};

/**
 * 属于「邮件中心」这一节的视图（侧栏只有「邮件中心」一个入口，子页靠内部导航切）。
 * 抽成纯字符串常量是为了让入口不必为了"判断当前是不是邮件视图"而静态引入整个邮件中心包。
 */
export const MAIL_SECTION_VIEWS = [
  "mail-center",
  "outreach-batches",
  "outreach-journey",
  "email-return-flow",
  "mail-settings"
] as const;

export const isMailSectionView = (view: string): boolean =>
  (MAIL_SECTION_VIEWS as readonly string[]).includes(view);

/**
 * 属于「社媒」这一节的视图（侧栏只有「社媒」一个入口，子页靠内部导航切）。
 */
export const SOCIAL_SECTION_VIEWS = ["social-douyin"] as const;

export const isSocialSectionView = (view: string): boolean =>
  (SOCIAL_SECTION_VIEWS as readonly string[]).includes(view);

type SocialDouyinModule = typeof import("./social-douyin");
export const loadSocialDouyin = () => loadChunk<SocialDouyinModule>("social-douyin", () => import("./social-douyin"));
export const withSocialDouyin = (fn: (m: SocialDouyinModule) => void): void => {
  void loadSocialDouyin().then(fn).catch(() => {});
};

/**
 * 首屏 idle 时预热：用户大概率会切视图，提前下好可以让 import() 命中缓存、切换时几乎无等待。
 * 用 requestIdleCallback 保证不跟首屏抢带宽；不支持则退化成 3 秒后。
 */
export function prefetchViewChunks(): void {
  const run = () => {
    void loadAutoFlow().catch(() => {});
    void loadMailCenter().catch(() => {});
    void loadShipments().catch(() => {});
    void loadSuppliers().catch(() => {});
    void loadIntegrations().catch(() => {});
    void loadAgent().catch(() => {});
    void loadInsights().catch(() => {});
    void loadOutreach().catch(() => {});

  };
  const schedule = () => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 4000 });
    } else {
      window.setTimeout(run, 3000);
    }
  };
  // 必须等 load 之后再预热：否则在慢网下会跟首屏主包抢带宽，反而拖慢首屏——
  // requestIdleCallback 的"空闲"不看网络，别指望它能自动让路。
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
}
