/**
 * 线索工作台 · 站点探测刷新
 *
 * 由 lead-finder.ts 逐字拆出：只搬位置，未改任何实现。
 * 模块级 let 与其全部写入者同在本文件（跨文件写 ESM 只读绑定会编译失败）。
 */
import { state } from "../../prototype-api";
import { websiteProbePolicyBlockReason } from "../prospecting";
import { refreshLeadFinderOpportunities } from "./jobs";

let websiteProbeRefreshTimer = 0;

let websiteProbeRefreshDeadline = 0;

export function scheduleWebsiteProbeRefresh(windowMs = 5 * 60 * 1000) {
  const active = state.websiteOpportunities.some((item) =>
    (item.contactEnrichmentAttempts || []).some((attempt) =>
      attempt.status === "queued" || attempt.status === "running"
    )
    ||
    (item.websiteProbeAttempts || []).some((attempt) =>
      attempt.status === "queued" || attempt.status === "running"
    )
    || Boolean(
      !item.contactInfo?.trim()
      && /^https:\/\//iu.test(item.website || "")
      && !websiteProbePolicyBlockReason(item)
      && !(item.websiteProbeAttempts || []).length
    )
  );
  if (!active) {
    if (websiteProbeRefreshTimer) window.clearTimeout(websiteProbeRefreshTimer);
    websiteProbeRefreshTimer = 0;
    websiteProbeRefreshDeadline = 0;
    return;
  }
  if (!websiteProbeRefreshDeadline) {
    websiteProbeRefreshDeadline = Date.now() + windowMs;
  }
  if (Date.now() > websiteProbeRefreshDeadline) {
    websiteProbeRefreshDeadline = 0;
    return;
  }
  if (websiteProbeRefreshTimer) return;
  websiteProbeRefreshTimer = window.setTimeout(async () => {
    websiteProbeRefreshTimer = 0;
    if (!state.user || Date.now() > websiteProbeRefreshDeadline) {
      websiteProbeRefreshDeadline = 0;
      return;
    }
    try {
      await refreshLeadFinderOpportunities();
    } catch {
      // Keep the short refresh window alive across a transient API failure.
    }
    scheduleWebsiteProbeRefresh();
  }, 1_500);
}
