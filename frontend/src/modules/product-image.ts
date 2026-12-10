/**
 * 产品图地址解析：全站唯一一处。
 *
 * 约定（改这块前先读）：
 * 1. 产品图只有一份实体 —— 产品库里的 `product.imageUrl`，形如
 *    `/uploads/document-product-….png`，或历史上手工填的 http(s) 外链。
 * 2. 前端**不复制文件、不派生缩略图路径、不追加 `?v=` 缓存参数**：所有入口（产品维护卡片 /
 *    抽屉、商机选产品、单据明细、订单）都拿同一个字符串去填 `<img src>`，尺寸靠 CSS 的
 *    `object-fit` 控制。同一张图在任何页面读到的都是同一条路径，换图只改数据库一处。
 * 3. 这个文件只回答「这个地址能不能当图片源、原串是什么」，不做任何改写。
 *    以前这段白名单在产品维护、商机、单据里各写了一份且规则不一致（同一张图在 A 页显示、
 *    在 B 页被丢掉），收敛到这里就是为了不再长出第三、第四套正则。
 */

/** 显示用：站内相对路径 / http(s) / data:image 都放行，返回 trim 后的原串；不可用返回空串。 */
export function productImageSrc(imageUrl?: string | null): string {
  const url = (imageUrl || "").trim();
  if (!url) return "";
  if (/^(https?:)?\/\//i.test(url)) return url;
  if (url.startsWith("/")) return url;
  if (url.startsWith("data:image/")) return url;
  return "";
}

/**
 * 单据 / 导出用：只放行站内 `/uploads` 下的 png/jpeg。
 *
 * 单据要经 html2canvas + jsPDF 栅格化，跨域外链会污染 canvas 让导出直接失败，超长 `data:`
 * 又会把单据体积撑爆 —— 导出链路宁可缺图，也不引入不可控来源。这是唯一允许比显示策略更严
 * 的地方，规则同样只写在这里。
 */
export function documentImageSrc(imageUrl?: string | null): string {
  const url = productImageSrc(imageUrl);
  return /^\/uploads\/[A-Za-z0-9._-]+\.(?:png|jpe?g)$/i.test(url) ? url : "";
}
