/**
 * 发信阶段徽章的色调归一。
 *
 * 原先放在 outreach.ts（发信批次/旅程视图，90 KB）里，客户详情页为了这一个三目运算
 * 不得不静态引入整个发信模块，导致 outreach 无法分包。
 */
export function outreachBadgeTone(tone: string) {
  return tone === "gray" ? "" : tone;
}
