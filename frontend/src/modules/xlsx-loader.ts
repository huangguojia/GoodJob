/**
 * xlsx 按需加载。
 *
 * SheetJS 整包 425KB（gzip 142KB），只有「导入 Excel / 导出 Excel / 下载模板」
 * 这几条链路用得到，却因为 5 处静态 import 被塞进首屏主包。改成按需后，
 * 首屏不再为它付传输和解析成本，代价是首次点导出多等一次加载。
 *
 * 用 promise 缓存而不是每次 import()：同一时刻连点两下导出只会发一次请求，
 * 失败时清掉缓存，下次点击可以重试。
 */
let cached: typeof import("xlsx") | null = null;
let pending: Promise<typeof import("xlsx")> | null = null;

export async function loadXlsx(): Promise<typeof import("xlsx")> {
  if (cached) return cached;
  if (!pending) {
    pending = import("xlsx")
      .then((mod) => {
        cached = mod;
        return mod;
      })
      .catch((error) => {
        pending = null;
        throw error;
      });
  }
  return pending;
}
