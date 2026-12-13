/**
 * 抖音工作台 · 对外导出
 *
 * 入口只从这里取东西（view-chunks 的 loadSocialDouyin 依赖这个形状）。
 * 保持"导出面 = 调用方真正需要的三四个符号"，内部实现随重构变动不会外溢。
 */
export { renderSocialDouyinPage, openSocialSection, renderSocialSectionNav, SOCIAL_SECTION_ITEMS } from "./page";
export type { SdyContext, SocialSectionItem } from "./page";
export { stopDouyinMonitor, isDouyinMonitorRunning, refreshNow } from "./monitor";
