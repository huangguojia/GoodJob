/**
 * 产品维护。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { confirmAction, openModal, productViewMode, state } from "../prototype-api";
import { type Product } from "./models";
import { productImageSrc } from "./product-image";
import { escapeHtml, qs, qsa } from "./shared";
import { api, setButtonPending, toast } from "./ui";
import { uploadDocumentImage } from "./trade-documents";
import { hasIamCapability } from "./auth";
import { recordLog } from "./logs";

// ===== 产品维护 =====
export let editingProductId: string | null = null;

function formatNumber(value: number): string {
  return Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function formatProductDate(value?: string): string {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "—";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 可选数字回填：undefined / null 一律渲染成空串，别把 "undefined" 塞进输入框。 */
function numText(value?: number | null): string {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? "" : String(value);
}

/** 「1.2×0.8×0.9 m³」这类体积只在三个外箱尺寸都齐时才算，缺一个就不猜。 */
function cartonVolumeM3(p: { packLength?: number; packWidth?: number; packHeight?: number }): number | null {
  const { packLength: l, packWidth: w, packHeight: h } = p;
  if (!l || !w || !h) return null;
  return (l * w * h) / 1_000_000;
}

/** 产品卡片上的规格摘要：型号 / 产品尺寸 / 颜色，只挑有值的显示。 */
function specSummaryHtml(p: Product): string {
  return [p.model, p.sizeSpec, p.color]
    .filter((v): v is string => Boolean(v))
    .map((v) => `<span class="pc-meta-item">${escapeHtml(v)}</span>`)
    .join("");
}

/**
 * 卡片上的包装摘要。塞进 meta 行会把型号和分类徽章挤掉，所以单独压成一行 10.5px 小字，
 * 放不下就省略号（`title` 里留全文），绝不换行 —— 否则三列布局下每张卡高度都会飘。
 */
function packLineHtml(p: Product): string {
  const bits: string[] = [];
  if (p.packWeight != null) bits.push(`G.W. ${numText(p.packWeight)}kg`);
  if (p.netWeight != null) bits.push(`N.W. ${numText(p.netWeight)}kg`);
  if (p.packLength && p.packWidth && p.packHeight) {
    bits.push(`${numText(p.packLength)}×${numText(p.packWidth)}×${numText(p.packHeight)}cm`);
  }
  if (p.unitsPerCarton != null) bits.push(`${numText(p.unitsPerCarton)}/ctn`);
  if (!bits.length) return "";
  const text = bits.join(" · ");
  return `<p class="pc-spec-line" title="${escapeHtml(text)}">${escapeHtml(text)}</p>`;
}

/**
 * 产品图占位。没有图时不再是一块写着「图」的小方块 —— 换成与卡片同高的
 * 品牌浅底 + 相框图标 + 「暂无图片」，看上去是「留白等图」而不是「坏了」。
 */
function thumbPlaceholderHtml(hidden = false, broken = false): string {
  const text = broken
    ? `<span class="product-thumb-broken">图片失效</span>`
    : `<span class="product-thumb-empty">暂无图片</span><span class="product-thumb-broken">图片失效</span>`;
  return `<div class="product-thumb-placeholder"${hidden ? ` style="display:none"` : ""}${broken ? ` title="原图文件已丢失，点开产品可重新上传"` : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5"/></svg>${text}</div>`;
}

/**
 * 图片地址是否可用。规则本身在 `product-image.ts`，这里只做布尔包装，
 * 避免产品维护再维护一份白名单（和商机、单据走同一条路径）。
 */
function hasImageUrl(imageUrl: string): boolean {
  return Boolean(productImageSrc(imageUrl));
}

/**
 * 产品图单元。
 *
 * 有地址就渲染 `<img>`，加载失败时把父容器标成 `is-broken` —— 占位区文案随之从
 * 「暂无图片」变成「图片失效」。以前两种情况都显示「暂无图片」，库里的图 404 了也看不出来，
 * 只当成「还没上传」，图片就这么无声无息地不显示了。
 */
function productThumbHtml(imageUrl: string): string {
  const src = productImageSrc(imageUrl);
  if (src) {
    return `<img class="product-thumb" src="${escapeHtml(src)}" alt="" loading="lazy" onerror="this.style.display='none';if(this.parentElement)this.parentElement.classList.add('is-broken');this.nextElementSibling.title='原图文件已丢失，点开产品可重新上传';this.nextElementSibling.style.display='flex';">${thumbPlaceholderHtml(true)}`;
  }
  return thumbPlaceholderHtml();
}

/** 有真图才给图片位描实边，没图时描虚线 —— 图位边框样式跟着数据走，不靠 :has。 */
function productHasImage(imageUrl: string): boolean {
  return hasImageUrl(imageUrl);
}

/* ===== 产品图：选中即上传 + 录入框下方预览 =====
 *
 * 旧实现只在「保存」时才读文件、才真正发起上传：选完图界面一动不动，
 * 外链粘错了也没人提示，只能存完回列表看卡片——传错图、传没传上都靠猜。
 * 现在选完立刻上传并出缩略图，URL 输入框同步回填；手动改 URL 也会跟着预览。
 */

const PRODUCT_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
let productImageBound = false;
let productImageObjectUrl = "";
/** 预览换代号：切图时旧请求的 load/error 会迟到，只认最新一次，避免「已上传」被上一张的 error 翻成打不开。 */
let productImagePreviewToken = 0;

function formatImageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function releaseProductImageObjectUrl() {
  if (productImageObjectUrl) {
    URL.revokeObjectURL(productImageObjectUrl);
    productImageObjectUrl = "";
  }
}

/**
 * 渲染（或收起）预览条。
 * imageUrl 为空即收起；status / hint 两行文案由调用方决定（上传中、已上传、外链…）。
 */
function setProductImagePreview(imageUrl: string, status = "已选图片", hint = "保存后写入产品资料，列表卡片与单据都会用它") {
  const box = qs<HTMLElement>("#productImagePreview");
  const img = qs<HTMLImageElement>("#productImagePreviewImg");
  const broken = qs<HTMLElement>("#productImagePreviewBroken");
  const statusEl = qs<HTMLElement>("#productImagePreviewStatus");
  const hintEl = qs<HTMLElement>("#productImagePreviewHint");
  if (!box || !img) return;
  const url = (imageUrl || "").trim();
  const token = ++productImagePreviewToken;
  if (!url) {
    box.hidden = true;
    img.removeAttribute("src");
    return;
  }
  box.hidden = false;
  if (broken) { broken.hidden = true; broken.textContent = "图片打不开"; }
  img.hidden = false;
  img.onerror = () => {
    if (token !== productImagePreviewToken) return;
    img.hidden = true;
    if (broken) broken.hidden = false;
  };
  img.onload = () => {
    if (token !== productImagePreviewToken) return;
    img.hidden = false;
    if (broken) broken.hidden = true;
  };
  img.src = url;
  if (statusEl) statusEl.textContent = status;
  if (hintEl) hintEl.textContent = hint;
}

/** 预览条里不放图、只给状态说明（地址格式不认识、上传失败这类）。 */
function setProductImageNotice(status: string, hint: string, label = "地址无法识别") {
  const box = qs<HTMLElement>("#productImagePreview");
  const img = qs<HTMLImageElement>("#productImagePreviewImg");
  const broken = qs<HTMLElement>("#productImagePreviewBroken");
  if (!box || !img) return;
  productImagePreviewToken += 1;
  box.hidden = false;
  img.hidden = true;
  img.removeAttribute("src");
  if (broken) { broken.hidden = false; broken.textContent = label; }
  const statusEl = qs<HTMLElement>("#productImagePreviewStatus");
  const hintEl = qs<HTMLElement>("#productImagePreviewHint");
  if (statusEl) statusEl.textContent = status;
  if (hintEl) hintEl.textContent = hint;
}

/** 选完文件立刻上传：成功后回填 URL、缩略图换成服务端地址，并清空 file 输入避免保存时重复上传。 */
async function uploadProductImageImmediately(file: File) {
  const urlInput = qs<HTMLInputElement>("#productImageUrl");
  const fileInput = qs<HTMLInputElement>("#productImageFile");
  if (!["image/png", "image/jpeg"].includes(file.type)) {
    toast("只支持 PNG 或 JPEG 图片", "error");
    if (fileInput) fileInput.value = "";
    return;
  }
  if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
    toast(`图片不能超过 2 MB（当前 ${formatImageBytes(file.size)}）`, "error");
    if (fileInput) fileInput.value = "";
    return;
  }
  releaseProductImageObjectUrl();
  // 先拿本地对象 URL 占位，网络慢的时候也能立刻看到选的是哪张
  productImageObjectUrl = URL.createObjectURL(file);
  setProductImagePreview(productImageObjectUrl, "上传中…", `${file.name} · ${formatImageBytes(file.size)}`);
  try {
    const { imageUrl } = await uploadDocumentImage(file, "product");
    if (urlInput) urlInput.value = imageUrl;
    releaseProductImageObjectUrl();
    setProductImagePreview(imageUrl, "已上传", `${file.name} · ${formatImageBytes(file.size)} · 已写入图片地址`);
    if (fileInput) fileInput.value = "";
  } catch (error) {
    releaseProductImageObjectUrl();
    const message = error instanceof Error ? error.message : "产品图片上传失败";
    const current = (urlInput?.value || "").trim();
    if (current) setProductImagePreview(current, "上传失败", message);
    else setProductImageNotice("上传失败", message, "上传失败");
    toast(message, "error");
  }
}

let productImageUrlTimer: number | undefined;
function bindProductImagePreview() {
  if (productImageBound) return;
  productImageBound = true;
  const fileInput = qs<HTMLInputElement>("#productImageFile");
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void uploadProductImageImmediately(file);
  });
  qs<HTMLInputElement>("#productImageUrl")?.addEventListener("input", (event) => {
    const value = (event.target as HTMLInputElement).value.trim();
    window.clearTimeout(productImageUrlTimer);
    productImageUrlTimer = window.setTimeout(() => {
      if (!value) { setProductImagePreview(""); return; }
      if (!hasImageUrl(value)) {
        setProductImageNotice("地址格式不认识", "要用 http(s) 开头的外链、/ 开头的站内路径，或直接选图片上传");
        return;
      }
      setProductImagePreview(value, /^data:image\//i.test(value) ? "内嵌图片" : "图片外链", "保存后写入产品资料，列表卡片与单据都会用它");
    }, 350);
  });
  qs<HTMLElement>("#productImageClear")?.addEventListener("click", () => {
    const urlInput = qs<HTMLInputElement>("#productImageUrl");
    if (urlInput) urlInput.value = "";
    if (fileInput) fileInput.value = "";
    releaseProductImageObjectUrl();
    setProductImagePreview("");
  });
}

/** 弹窗每次打开都重置：清掉上次选的文件，按当前产品图重新出预览。 */
export function resetProductImageField(imageUrl: string) {
  const fileInput = qs<HTMLInputElement>("#productImageFile");
  if (fileInput) fileInput.value = "";
  releaseProductImageObjectUrl();
  if (imageUrl) setProductImagePreview(imageUrl, "当前图片", "要换图直接选新的，或点「移除」清空");
  else setProductImagePreview("");
}

export let currentProductVisibleIds: string[] = [];

let productCategoryFilterValue = "";

function productCategoryOptions() {
  const categories = new Map<string, string>();
  [...state.productCategories, ...state.products.map((product) => product.category)].forEach((value) => {
    const name = String(value || "").trim().replace(/\s+/g, " ");
    if (name) categories.set(name.toLocaleLowerCase(), name);
  });
  return [...categories.values()].sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function renderProducts() {
  const all = state.products.slice();
  ensureProductContainerHelperBound();
  state.selectedProductIds = state.selectedProductIds.filter((id) => all.some((p) => p.id === id));
  const search = (qs<HTMLInputElement>("#productSearch")?.value || "").trim().toLowerCase();
  const curFilter = qs<HTMLSelectElement>("#productCurrencyFilter")?.value || "";

  const filtered = all.filter((p) => {
    if (productCategoryFilterValue && p.category !== productCategoryFilterValue) return false;
    if (curFilter && p.currency !== curFilter) return false;
    if (search) {
      const hay = `${p.nameZh} ${p.nameEn} ${p.model} ${p.hsCode} ${p.category} ${(p.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const categories = productCategoryOptions();
  const rail = qs<HTMLElement>("#productCategoryRail");
  if (rail) {
    rail.innerHTML = `<button class="pc-cat ${productCategoryFilterValue === "" ? "is-active" : ""}" data-cat="">全部 <i>${all.length}</i></button>` +
      categories.map((c) => {
        const n = all.filter((p) => p.category === c).length;
        return `<button class="pc-cat ${productCategoryFilterValue === c ? "is-active" : ""}" data-cat="${escapeHtml(c)}">${escapeHtml(c)} <i>${n}</i></button>`;
      }).join("");
    rail.querySelectorAll<HTMLButtonElement>(".pc-cat").forEach((b) => {
      b.addEventListener("click", () => { productCategoryFilterValue = b.dataset.cat || ""; renderProducts(); });
    });
  }

  const currencies = Array.from(new Set(all.map((p) => p.currency).filter(Boolean))).sort();
  const curSelect = qs<HTMLSelectElement>("#productCurrencyFilter");
  if (curSelect) {
    const cur = curSelect.value;
    curSelect.innerHTML = `<option value="">全部币种</option>` + currencies.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
    if (currencies.includes(cur)) curSelect.value = cur;
  }

  const catList = qs<HTMLElement>("#productCategoryList");
  if (catList) catList.innerHTML = categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("");

  const countEl = qs<HTMLElement>("#productCount"); if (countEl) countEl.textContent = String(all.length);
  const catCountEl = qs<HTMLElement>("#productCategoryCount"); if (catCountEl) catCountEl.textContent = String(categories.length);
  const spreadEl = qs<HTMLElement>("#productCurrencySpread");
  if (spreadEl) spreadEl.textContent = currencies.length ? currencies.slice(0, 3).join(" / ") + (currencies.length > 3 ? " …" : "") : "—";
  const valueEl = qs<HTMLElement>("#productValueSum");
  if (valueEl) {
    // 以出现次数最多的币种为主币种，统计其货值合计（避免多币种时只统计到字典序首位的币种）
    const freq: Record<string, number> = {};
    for (const p of all) if (p.currency) freq[p.currency] = (freq[p.currency] || 0) + 1;
    const primary = currencies.slice().sort((a, b) => (freq[b] || 0) - (freq[a] || 0))[0] || "";
    const sum = all.filter((p) => p.currency === primary).reduce((a, p) => a + (Number(p.price) || 0), 0);
    valueEl.textContent = primary ? `${formatNumber(sum)} ${primary}` : "—";
  }

  const grid = qs<HTMLElement>("#productGrid");
  if (grid) {
    if (filtered.length) {
      grid.className = `pc-grid ${productViewMode === "list" ? "is-list" : ""}`;
      grid.innerHTML = filtered.map((p) => productCardHtml(p)).join("");
    } else if (all.length) {
      grid.className = "pc-grid";
      grid.innerHTML = `<div class="pc-noresult">未找到匹配的产品</div>`;
    } else {
      grid.innerHTML = "";
    }
  }

  const visibleIds = filtered.map((p) => p.id);
  currentProductVisibleIds = visibleIds;
  const selVisible = visibleIds.filter((id) => state.selectedProductIds.includes(id)).length;
  const selectAll = qs<HTMLInputElement>("#productSelectAll");
  if (selectAll) {
    selectAll.checked = visibleIds.length > 0 && selVisible === visibleIds.length;
    selectAll.indeterminate = selVisible > 0 && selVisible < visibleIds.length;
  }
  updateProductSelectionUI();

  if (grid) {
    qsa<HTMLInputElement>("[data-select-product]", grid).forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        const id = checkbox.closest<HTMLElement>("[data-product-id]")?.dataset.productId || "";
        if (!id) return;
        state.selectedProductIds = checkbox.checked
          ? Array.from(new Set([...state.selectedProductIds, id]))
          : state.selectedProductIds.filter((selectedId) => selectedId !== id);
        updateProductSelectionUI();
        const vis = visibleIds.filter((vid) => state.selectedProductIds.includes(vid)).length;
        if (selectAll) {
          selectAll.checked = visibleIds.length > 0 && vis === visibleIds.length;
          selectAll.indeterminate = vis > 0 && vis < visibleIds.length;
        }
      });
    });
  }

  const empty = qs<HTMLElement>("#productEmpty");
  if (empty) empty.hidden = all.length > 0;
}

export function openProductCategoryManager() {
  const categories = productCategoryOptions();
  const rows = categories.map((category) => {
    const count = state.products.filter((product) => product.category.toLocaleLowerCase() === category.toLocaleLowerCase()).length;
    return `<div class="product-category-row">
      <input value="${escapeHtml(category)}" maxlength="80" data-product-category-input="${escapeHtml(category)}" aria-label="分类名称 ${escapeHtml(category)}">
      <small>${count} 个产品</small>
      <button class="btn btn-sm" type="button" data-product-category-save="${escapeHtml(category)}">保存</button>
      <button class="btn btn-sm danger" type="button" data-product-category-delete="${escapeHtml(category)}">删除</button>
    </div>`;
  }).join("");
  openModal("产品分类管理", `
    <div class="product-category-manager">
      <div class="product-category-create">
        <input id="productCategoryNewName" maxlength="80" placeholder="输入新分类名称" autocomplete="off">
        <button class="btn primary" id="productCategoryCreateButton" type="button">新增分类</button>
      </div>
      <div class="product-category-list">${rows || `<div class="product-category-empty">暂无分类，可在上方创建第一个分类</div>`}</div>
      <p class="product-category-note">重命名会同步更新该分类下的产品；删除分类只会清空产品的分类归属，不会删除产品。</p>
    </div>
  `, `<button class="btn primary" data-modal-close type="button">完成</button>`);
  qs<HTMLButtonElement>("#productCategoryCreateButton")?.addEventListener("click", (event) => void createProductCategory(event.currentTarget as HTMLButtonElement));
  qs<HTMLInputElement>("#productCategoryNewName")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void createProductCategory(qs<HTMLButtonElement>("#productCategoryCreateButton")!);
  });
  qsa<HTMLButtonElement>("[data-product-category-save]").forEach((button) => {
    button.addEventListener("click", () => void renameProductCategory(button));
  });
  qsa<HTMLButtonElement>("[data-product-category-delete]").forEach((button) => {
    button.addEventListener("click", () => void deleteProductCategory(button.dataset.productCategoryDelete || ""));
  });
}

async function createProductCategory(button: HTMLButtonElement) {
  const name = qs<HTMLInputElement>("#productCategoryNewName")?.value.trim() || "";
  if (!name) { toast("请输入分类名称", "error"); return; }
  setButtonPending(button, true, "新增分类", "新增中");
  try {
    const result = await api<{ categories: string[] }>("/api/tools/product-categories", {
      method: "POST",
      body: JSON.stringify({ name })
    });
    state.productCategories = result.categories;
    renderProducts();
    openProductCategoryManager();
    toast(`已新增分类「${name}」`, "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "新增分类失败", "error");
    setButtonPending(button, false, "新增分类", "新增中");
  }
}

async function renameProductCategory(button: HTMLButtonElement) {
  const currentName = button.dataset.productCategorySave || "";
  const input = qsa<HTMLInputElement>("[data-product-category-input]")
    .find((item) => item.dataset.productCategoryInput === currentName);
  const name = input?.value.trim() || "";
  if (!name) { toast("分类名称不能为空", "error"); return; }
  if (name === currentName) { toast("分类名称没有变化"); return; }
  setButtonPending(button, true, "保存", "保存中");
  try {
    const result = await api<{ categories: string[]; products: Product[] }>("/api/tools/product-categories", {
      method: "PATCH",
      body: JSON.stringify({ currentName, name })
    });
    state.productCategories = result.categories;
    state.products = result.products;
    if (productCategoryFilterValue === currentName) productCategoryFilterValue = name;
    renderProducts();
    openProductCategoryManager();
    toast(`分类已重命名为「${name}」`, "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "重命名分类失败", "error");
    setButtonPending(button, false, "保存", "保存中");
  }
}

async function deleteProductCategory(name: string) {
  const count = state.products.filter((product) => product.category.toLocaleLowerCase() === name.toLocaleLowerCase()).length;
  const confirmed = await confirmAction({
    title: "删除产品分类",
    message: `确定删除分类「${name}」吗？`,
    consequences: [count ? `${count} 个产品将变为未分类` : "该分类将从分类列表移除", "产品资料不会被删除"],
    confirmLabel: "删除分类",
    tone: "warning"
  });
  if (!confirmed) { openProductCategoryManager(); return; }
  try {
    const result = await api<{ categories: string[]; products: Product[] }>(`/api/tools/product-categories/${encodeURIComponent(name)}`, { method: "DELETE" });
    state.productCategories = result.categories;
    state.products = result.products;
    if (productCategoryFilterValue.toLocaleLowerCase() === name.toLocaleLowerCase()) productCategoryFilterValue = "";
    renderProducts();
    openProductCategoryManager();
    toast(`已删除分类「${name}」`, "success");
  } catch (error) {
    toast(error instanceof Error ? error.message : "删除分类失败", "error");
    openProductCategoryManager();
  }
}

function productCardHtml(p: Product): string {
  const selected = state.selectedProductIds.includes(p.id);
  const tags = (p.tags || []).slice(0, 4).map((t) => `<span class="pc-tag">${escapeHtml(t)}</span>`).join("");
  return `
  <article class="pc-card" data-product-id="${escapeHtml(p.id)}">
    <label class="pc-check"><input type="checkbox" data-select-product ${selected ? "checked" : ""} aria-label="选择 ${escapeHtml(p.nameZh)}"><span></span></label>
    <div class="pc-thumb${productHasImage(p.imageUrl) ? "" : " is-empty"}">${productThumbHtml(p.imageUrl)}</div>
    <div class="pc-card-body">
      <h3 class="pc-name">${escapeHtml(p.nameZh)}</h3>
      ${p.nameEn ? `<p class="pc-name-en">${escapeHtml(p.nameEn)}</p>` : ""}
      <div class="pc-meta">
        ${specSummaryHtml(p)}
        ${p.category ? `<span class="pc-badge">${escapeHtml(p.category)}</span>` : ""}
        ${p.hsCode ? `<span class="pc-hs">HS ${escapeHtml(p.hsCode)}</span>` : ""}
      </div>
      ${packLineHtml(p)}
      ${tags ? `<div class="pc-tags">${tags}</div>` : ""}
    </div>
    <div class="pc-card-foot">
      <span class="pc-price">${formatNumber(p.price)}<small>${escapeHtml(p.currency)}</small></span>
      <time class="pc-time">${formatProductDate(p.updatedAt)}</time>
      <div class="pc-card-actions">
        <button class="pc-iconbtn" data-product-edit="${escapeHtml(p.id)}" type="button">编辑</button>
        <button class="pc-iconbtn ghost" data-product-duplicate="${escapeHtml(p.id)}" type="button">复制</button>
      </div>
    </div>
  </article>`;
}

export function openProductDrawer(p: Product) {
  const drawer = qs<HTMLElement>("#productDrawer");
  const inner = qs<HTMLElement>("#productDrawerInner");
  const scrim = qs<HTMLElement>("#productScrim");
  if (!drawer || !inner) return;
  const canManageImage = hasIamCapability("product.manage");
  const tags = (p.tags || []).map((t) => `<span class="pc-tag">${escapeHtml(t)}</span>`).join("") || `<span class="pc-dim">无</span>`;
  const vol = cartonVolumeM3(p);
  const cartonDim = p.packLength && p.packWidth && p.packHeight ? `${numText(p.packLength)}×${numText(p.packWidth)}×${numText(p.packHeight)} cm` : "";
  const nwGw = [p.netWeight != null ? `N.W. ${numText(p.netWeight)} kg` : "", p.packWeight != null ? `G.W. ${numText(p.packWeight)} kg` : ""].filter(Boolean).join(" · ");
  const ctn = [p.unitsPerCarton != null ? `${numText(p.unitsPerCarton)} pcs/ctn` : "", vol != null ? `${vol.toFixed(3)} m³/ctn` : ""].filter(Boolean).join(" · ");
  const hasSpec = Boolean(p.sku || p.material || p.color || p.sizeSpec || nwGw || cartonDim || ctn);
  const specRows = [
    p.sku ? `<div><dt>SKU / 货号</dt><dd class="pc-mono">${escapeHtml(p.sku)}</dd></div>` : "",
    p.material ? `<div><dt>材质</dt><dd>${escapeHtml(p.material)}</dd></div>` : "",
    p.color ? `<div><dt>颜色</dt><dd>${escapeHtml(p.color)}</dd></div>` : "",
    p.sizeSpec ? `<div><dt>产品尺寸</dt><dd>${escapeHtml(p.sizeSpec)}</dd></div>` : "",
    nwGw ? `<div><dt>净重 / 毛重</dt><dd class="pc-mono">${nwGw}</dd></div>` : "",
    cartonDim ? `<div><dt>外箱尺寸</dt><dd class="pc-mono">${cartonDim}</dd></div>` : "",
    ctn ? `<div><dt>装箱 / 体积</dt><dd class="pc-mono">${ctn}</dd></div>` : ""
  ].filter(Boolean).join("");
  inner.innerHTML = `
    <header class="pc-drawer-head">
      <div>
        <p class="pc-drawer-eyebrow">产品详情</p>
        <h2>${escapeHtml(p.nameZh)}</h2>
        ${p.nameEn ? `<p class="pc-drawer-en">${escapeHtml(p.nameEn)}</p>` : ""}
      </div>
      <button class="pc-drawer-close" id="productDrawerClose" type="button" aria-label="关闭">&times;</button>
    </header>
    <div class="pc-drawer-body">
      <div class="pc-drawer-thumb${productHasImage(p.imageUrl) ? "" : " is-empty"}">${productThumbHtml(p.imageUrl)}</div>
      ${canManageImage ? `<div class="pc-drawer-thumb-actions">
        <button class="btn btn-sm" id="productDrawerImageUpload" type="button">${productHasImage(p.imageUrl) ? "更换图片" : "上传图片"}</button>
        ${productHasImage(p.imageUrl) ? `<button class="btn btn-sm btn-ghost" id="productDrawerImageZoom" type="button">查看大图</button>` : ""}
      </div>` : ""}
      <dl class="pc-def">
        <div><dt>型号 / 规格</dt><dd>${escapeHtml(p.model) || "—"}</dd></div>
        <div><dt>分类</dt><dd>${escapeHtml(p.category) || "—"}</dd></div>
        <div><dt>单位</dt><dd>${escapeHtml(p.unit) || "—"}</dd></div>
        <div><dt>单价</dt><dd class="pc-mono">${formatNumber(p.price)} ${escapeHtml(p.currency)}</dd></div>
        <div><dt>HS 编码</dt><dd class="pc-mono">${escapeHtml(p.hsCode) || "—"}</dd></div>
        <div><dt>更新时间</dt><dd>${formatProductDate(p.updatedAt)}</dd></div>
      </dl>
      ${hasSpec ? `<div class="pc-drawer-sec"><h4>规格与包装</h4><dl class="pc-def">${specRows}</dl></div>` : ""}
      <div class="pc-drawer-sec"><h4>标签</h4><div class="pc-tags">${tags}</div></div>
      ${p.descriptionZh ? `<div class="pc-drawer-sec"><h4>中文描述</h4><p class="pc-desc">${escapeHtml(p.descriptionZh)}</p></div>` : ""}
      ${p.descriptionEn ? `<div class="pc-drawer-sec"><h4>英文描述</h4><p class="pc-desc">${escapeHtml(p.descriptionEn)}</p></div>` : ""}
    </div>
    <footer class="pc-drawer-foot">
      <button class="btn btn-ghost danger" id="productDrawerDelete" type="button">删除</button>
      <span class="pc-foot-spacer"></span>
      <button class="btn btn-primary" id="productDrawerEdit" type="button">编辑产品</button>
    </footer>`;
  drawer.classList.add("is-open");
  drawer.setAttribute("aria-hidden", "false");
  if (scrim) scrim.hidden = false;
  qs<HTMLElement>("#productDrawerClose")?.addEventListener("click", closeProductDrawer);
  qs<HTMLElement>("#productDrawerEdit")?.addEventListener("click", () => { closeProductDrawer(); openProductModal(p); });
  // 上传 / 更换图片：直接进编辑弹窗并唤起选图，省掉「先点编辑、再滚到图片栏、再点选择图片」三步。
  // 上传仍然走弹窗里的同一条链路（选完立即上传、预览、回填 URL），保存后才落库，避免半途写坏产品。
  qs<HTMLElement>("#productDrawerImageUpload")?.addEventListener("click", () => {
    closeProductDrawer();
    openProductModal(p);
    // 编辑弹窗是一张长表单，图片栏在中间偏下：先滚到图片栏再唤起选图，
    // 否则用户取消选图后还得自己找。两步都放进下一帧，等弹窗先上屏。
    requestAnimationFrame(() => {
      qs<HTMLElement>("#productImageUrl")?.scrollIntoView({ block: "center", behavior: "smooth" });
      qs<HTMLInputElement>("#productImageFile")?.click();
    });
  });
  qs<HTMLElement>("#productDrawerImageZoom")?.addEventListener("click", () => {
    const url = (p.imageUrl || "").trim();
    if (!url) return;
    openModal("产品图片", `<div class="product-image-zoom"><img src="${escapeHtml(url)}" alt="${escapeHtml(p.nameZh)}"></div>`,
      `<button class="btn" data-modal-close type="button">关闭</button>`,
      { description: `按上传原图比例显示 · ${escapeHtml(p.nameZh)}`, modalClass: "product-image-modal" });
    qs<HTMLElement>(".product-image-zoom img")?.addEventListener("error", (event) => {
      const img = event.currentTarget as HTMLImageElement;
      img.insertAdjacentHTML("afterend", `<p class="product-image-zoom-broken">图片打不开：原图文件可能已被删除，请重新上传。</p>`);
      img.remove();
    });
  });
  qs<HTMLElement>("#productDrawerDelete")?.addEventListener("click", () => { closeProductDrawer(); if (p.id) void deleteProduct(p.id); });
  scrim?.addEventListener("click", closeProductDrawer, { once: true });
}

function closeProductDrawer() {
  const drawer = qs<HTMLElement>("#productDrawer");
  const scrim = qs<HTMLElement>("#productScrim");
  if (drawer) { drawer.classList.remove("is-open"); drawer.setAttribute("aria-hidden", "true"); }
  if (scrim) scrim.hidden = true;
}

function updateProductSelectionUI() {
  const count = state.selectedProductIds.length;
  const countEl = qs<HTMLElement>("#productSelCount");
  if (countEl) {
    countEl.textContent = `已选 ${count} 项`;
    countEl.hidden = count === 0;
  }
  const del = qs<HTMLButtonElement>("#productBulkDelete");
  if (del) del.disabled = count === 0;
}

/**
 * 币种换算。
 *
 * 同一个产品经常要同时报人民币和美元价（客户端截图原话：不然一个产品要做两份资料）。
 * 这里不新增「第二币种」字段，而是编辑器里改币种时按当日汇率把单价一起换掉，
 * 并给一个可取消勾选的开关——想保留数字只换标记时把勾去掉就行。
 */
const PRODUCT_AUTO_CONVERT_KEY = "gj_product_auto_convert_currency";
const PRODUCT_RATE_HINT_DEFAULT = "按 ECB 参考汇率换算；取不到报价的币种只改币种，金额保持不变";
/** 弹窗打开时记下当前币种，切换后用它算换算方向 */
let productModalCurrency = "USD";
let productCurrencyBound = false;
let exchangeRatesCache: { date: string; rates: Array<{ pair: string; value: number }> } | null = null;
let exchangeRatesCachedAt = 0;

async function loadExchangeRates() {
  if (exchangeRatesCache && Date.now() - exchangeRatesCachedAt < 15 * 60_000) return exchangeRatesCache;
  const result = await api<{ date: string; rates: Array<{ pair: string; value: number }> }>("/api/exchange-rates/today");
  exchangeRatesCache = result;
  exchangeRatesCachedAt = Date.now();
  return result;
}

/**
 * 1 单位该币种值多少美元。汇率接口只给 USD/CNY、EUR/USD、GBP/USD、USD/JPY 四组报价，
 * 统一折成美元再互换，就不用为每个币种对单独写映射；没报价的币种返回 null。
 */
function usdPerUnit(currency: string, rates: { rates: Array<{ pair: string; value: number }> }): number | null {
  const cur = (currency || "").toUpperCase();
  if (cur === "USD") return 1;
  const find = (pair: string) => rates.rates.find((item) => item.pair === pair)?.value || 0;
  const usdCny = find("USD/CNY");
  const eurUsd = find("EUR/USD");
  const gbpUsd = find("GBP/USD");
  const usdJpy = find("USD/JPY");
  if (cur === "CNY") return usdCny ? 1 / usdCny : null;
  if (cur === "EUR") return eurUsd || null;
  if (cur === "GBP") return gbpUsd || null;
  if (cur === "JPY") return usdJpy ? 1 / usdJpy : null;
  return null;
}

async function convertProductPriceOnCurrencyChange(nextCurrency: string) {
  const from = productModalCurrency;
  productModalCurrency = nextCurrency;
  const hint = qs<HTMLElement>("#productCurrencyRateHint");
  const priceInput = qs<HTMLInputElement>("#productPrice");
  const autoConvert = qs<HTMLInputElement>("#productAutoConvertCurrency");
  if (!priceInput || from === nextCurrency) return;
  const raw = priceInput.value.trim();
  const amount = Number(raw);
  if (!autoConvert?.checked || raw === "" || !Number.isFinite(amount) || amount <= 0) return;
  try {
    const rates = await loadExchangeRates();
    const fromUsd = usdPerUnit(from, rates);
    const toUsd = usdPerUnit(nextCurrency, rates);
    if (!fromUsd || !toUsd) {
      if (hint) hint.textContent = `暂无 ${from} → ${nextCurrency} 报价，本次只切换币种，金额保持不变`;
      return;
    }
    const rate = fromUsd / toUsd;
    // 金额大的保留 2 位（日元/印尼盾这种换算后动辄十万，4 位小数没意义），小金额保留 4 位精度
    const converted = amount * rate;
    priceInput.value = String(Math.abs(converted) >= 100 ? Number(converted.toFixed(2)) : Number(converted.toFixed(4)));
    if (hint) hint.textContent = `已按 ${rates.date} ECB 参考汇率换算：1 ${from} ≈ ${Number(rate.toFixed(4))} ${nextCurrency}`;
  } catch (error) {
    if (hint) hint.textContent = "汇率读取失败，本次只切换币种，金额保持不变";
    console.error("产品币种换算失败", error);
  }
}

function bindProductCurrencyAutoConvert() {
  if (productCurrencyBound) return;
  const select = qs<HTMLSelectElement>("#productCurrency");
  if (!select) return;
  productCurrencyBound = true;
  select.addEventListener("change", () => void convertProductPriceOnCurrencyChange(select.value));
  qs<HTMLInputElement>("#productAutoConvertCurrency")?.addEventListener("change", (event) => {
    localStorage.setItem(PRODUCT_AUTO_CONVERT_KEY, (event.currentTarget as HTMLInputElement).checked ? "1" : "0");
  });
}

export function openProductModal(product?: Product) {
  editingProductId = product?.id || null;
  const modal = qs<HTMLElement>("#productModal");
  const title = qs<HTMLElement>("#productModalTitle");
  if (title) title.textContent = product ? "编辑产品" : "新增产品";
  const set = (sel: string, val: string) => { const el = qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel); if (el) el.value = val || ""; };  set("#productNameZh", product?.nameZh || "");
  set("#productNameEn", product?.nameEn || "");
  set("#productModel", product?.model || "");
  set("#productCategory", product?.category || "");
  set("#productUnit", product?.unit || "pcs");
  set("#productPrice", product ? String(product.price) : "");
  set("#productCurrency", product?.currency || "USD");
  productModalCurrency = product?.currency || "USD";
  const autoConvertBox = qs<HTMLInputElement>("#productAutoConvertCurrency");
  if (autoConvertBox) autoConvertBox.checked = localStorage.getItem(PRODUCT_AUTO_CONVERT_KEY) !== "0";
  const rateHint = qs<HTMLElement>("#productCurrencyRateHint");
  if (rateHint) rateHint.textContent = PRODUCT_RATE_HINT_DEFAULT;
  bindProductCurrencyAutoConvert();
  set("#productHsCode", product?.hsCode || "");
  set("#productTags", (product?.tags || []).join(", "));
  set("#productSku", product?.sku || "");
  set("#productMaterial", product?.material || "");
  set("#productColor", product?.color || "");
  set("#productSizeSpec", product?.sizeSpec || "");
  set("#productNetWeight", numText(product?.netWeight));
  set("#productPackWeight", numText(product?.packWeight));
  set("#productPackLength", numText(product?.packLength));
  set("#productPackWidth", numText(product?.packWidth));
  set("#productPackHeight", numText(product?.packHeight));
  set("#productUnitsPerCarton", numText(product?.unitsPerCarton));
  bindProductCbmLivePreview();
  set("#productImageUrl", product?.imageUrl || "");
  bindProductImagePreview();
  resetProductImageField(product?.imageUrl || "");
  set("#productDescriptionZh", product?.descriptionZh || "");
  set("#productDescriptionEn", product?.descriptionEn || "");
  const del = qs<HTMLButtonElement>("#productDeleteButton");
  if (del) del.hidden = !product;
  if (modal) modal.classList.add("active");
  qs<HTMLInputElement>("#productNameZh")?.focus();
}

export function closeProductModal() {
  const modal = qs<HTMLElement>("#productModal");
  if (modal) modal.classList.remove("active");
  releaseProductImageObjectUrl();
  editingProductId = null;
}

export async function saveProduct() {
  const nameZh = (qs<HTMLInputElement>("#productNameZh")?.value || "").trim();
  if (!nameZh) { toast("请填写中文品名", "error"); return; }
  const priceRaw = (qs<HTMLInputElement>("#productPrice")?.value || "").trim();
  const price = priceRaw === "" ? 0 : Number(priceRaw);
  if (isNaN(price) || price < 0) { toast("单价需为非负数字", "error"); return; }
  const get = (sel: string) => (qs<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel)?.value || "").trim();
  const tags = get("#productTags").split(",").map((t) => t.trim()).filter(Boolean);
  // 重量 / 外箱尺寸 / 装箱数：空 → null（明确「清空」），非法 → 拦下。
  // 传 null 而不是不传，后端才知道是「用户清空了」而不是「这次没改这个字段」。
  const numFields: Array<[string, string, boolean]> = [
    ["#productNetWeight", "净重", false],
    ["#productPackWeight", "毛重", false],
    ["#productPackLength", "外箱长", false],
    ["#productPackWidth", "外箱宽", false],
    ["#productPackHeight", "外箱高", false],
    ["#productUnitsPerCarton", "每箱装箱数", true]
  ];
  const nums: Record<string, number | null> = {};
  for (const [sel, label, isInteger] of numFields) {
    const raw = get(sel);
    if (raw === "") { nums[sel] = null; continue; }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) { toast(`${label}需为不小于 0 的数字`, "error"); return; }
    nums[sel] = isInteger ? Math.round(n) : n;
  }
  let imageUrl = get("#productImageUrl");
  const imageFile = qs<HTMLInputElement>("#productImageFile")?.files?.[0];
  if (imageFile) {
    try { imageUrl = (await uploadDocumentImage(imageFile, "product")).imageUrl; }
    catch (error) { toast(error instanceof Error ? error.message : "产品图片上传失败", "error"); return; }
  }
  const payload = {
    id: editingProductId || undefined,
    nameZh,
    nameEn: get("#productNameEn"),
    model: get("#productModel"),
    category: get("#productCategory"),
    unit: get("#productUnit") || "pcs",
    price,
    currency: get("#productCurrency") || "USD",
    hsCode: get("#productHsCode"),
    descriptionZh: get("#productDescriptionZh"),
    descriptionEn: get("#productDescriptionEn"),
    tags,
    sku: get("#productSku"),
    material: get("#productMaterial"),
    color: get("#productColor"),
    sizeSpec: get("#productSizeSpec"),
    netWeight: nums["#productNetWeight"],
    packWeight: nums["#productPackWeight"],
    packLength: nums["#productPackLength"],
    packWidth: nums["#productPackWidth"],
    packHeight: nums["#productPackHeight"],
    unitsPerCarton: nums["#productUnitsPerCarton"],
    imageUrl
  };
  const btn = qs<HTMLButtonElement>("#productSaveButton");
  const wasEditing = Boolean(editingProductId);
  if (btn) { btn.disabled = true; btn.textContent = "保存中…"; }
  try {
    const result = await api<{ product: Product; products: Product[]; categories: string[] }>("/api/tools/products", {
      method: "POST",
      body: JSON.stringify(payload)
    });
    state.products = result.products || [];
    state.productCategories = result.categories || state.productCategories;
    closeProductModal();
    renderProducts();
    toast(wasEditing ? "已更新产品" : "已新增产品", "ok");
    void recordLog({
      level: "success", category: "product", action: wasEditing ? "update_product" : "create_product",
      message: `${wasEditing ? "更新" : "新增"}产品「${payload.nameZh}」`,
      meta: { id: result.product?.id, nameZh: payload.nameZh, category: payload.category }
    });
  } catch (err) {
    toast(err instanceof Error ? err.message : "保存失败", "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "保存"; }
  }
}

export async function deleteProduct(id: string) {
  const product = state.products.find((p) => p.id === id);
  if (!await confirmAction({
    title: "删除产品",
    message: `将删除产品「${product?.nameZh || "未命名"}」。`,
    consequences: ["产品资料将从产品库移除", "此操作无法撤销"],
    confirmLabel: "删除产品"
  })) return;
  try {
    const result = await api<{ products: Product[]; categories: string[] }>(`/api/tools/products/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.products = result.products || state.products.filter((p) => p.id !== id);
    state.productCategories = result.categories || state.productCategories;
    closeProductModal();
    renderProducts();
    toast("已删除产品", "ok");
    void recordLog({ level: "warning", category: "product", action: "delete_product", message: `删除产品「${product?.nameZh || "未命名"}」`, meta: { id } });
  } catch (err) {
    toast(err instanceof Error ? err.message : "删除失败", "error");
  }
}

export async function bulkDeleteProducts() {
  const ids = state.selectedProductIds.filter((id) => state.products.some((p) => p.id === id));
  if (!ids.length) {
    toast("请先勾选要删除的产品", "error");
    return;
  }
  const names = state.products.filter((p) => ids.includes(p.id)).map((p) => p.nameZh);
  if (!await confirmAction({
    title: `批量删除 ${ids.length} 个产品`,
    message: "产品将从产品库中永久移除。",
    detail: `${names.slice(0, 6).join("、")}${names.length > 6 ? `等 ${ids.length} 个` : ""}`,
    consequences: ["选中的产品资料会被删除", "此操作无法撤销"],
    confirmLabel: `删除 ${ids.length} 个产品`,
    verificationText: String(ids.length)
  })) return;
  const button = qs<HTMLButtonElement>("#productBulkDelete");
  try {
    setButtonPending(button, true, "删除", `正在删除 ${ids.length} 个`);
    let products = state.products;
    for (const id of ids) {
      const result = await api<{ products: Product[]; categories: string[] }>(`/api/tools/products/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (result.products) products = result.products;
      if (result.categories) state.productCategories = result.categories;
    }
    state.products = products;
    state.selectedProductIds = [];
    renderProducts();
    toast(`已删除 ${ids.length} 个产品`, "ok");
    void recordLog({ level: "warning", category: "product", action: "bulk_delete_product", message: `批量删除 ${ids.length} 个产品`, meta: { count: ids.length } });
  } catch (err) {
    toast(err instanceof Error ? err.message : "批量删除失败", "error");
  } finally {
    setButtonPending(button, false, "删除", "删除中");
    if (button) button.disabled = state.selectedProductIds.length === 0;
  }
}

export const COURIER_MAP: Record<string, { label: string; url: string }> = {
  sf: { label: "顺丰 SF", url: "https://www.sf-express.com/we/ow/waybill?waybillNo={code}" },
  yto: { label: "圆通 YTO", url: "https://www.yto.net.cn/Query.aspx?WaybillNo={code}" },
  zto: { label: "中通 ZTO", url: "https://www.zto.com/express/query?code={code}" },
  sto: { label: "申通 STO", url: "https://www.sto.cn/query?num={code}" },
  yunda: { label: "韵达 Yunda", url: "https://www.yundaex.com/query?code={code}" },
  jd: { label: "京东物流 JD", url: "https://www.jd.com/order/track?waybillCode={code}" },
  ems: { label: "EMS 邮政", url: "https://www.ems.com.cn/query?mailNum={code}" },
  dhl: { label: "DHL", url: "https://www.dhl.com/cn-zh/home/tracking/tracking-parcel.html?tracking-id={code}" },
  fedex: { label: "FedEx", url: "https://www.fedex.com/fedextrack/?trknbr={code}" },
  ups: { label: "UPS", url: "https://www.ups.com/track?tracknum={code}" },
  tt: { label: "17TRACK 通用", url: "https://www.17track.net/zh-cn/track?nums={code}" }
};

export const SHIPMENT_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  shipped: "已发货",
  in_transit: "运输中",
  delivered: "已签收",
  exception: "异常"
};

let productCbmPreviewBound = false;

function updateProductModalCbmHint() {
  const heightEl = qs<HTMLInputElement>("#productPackHeight");
  if (!heightEl) return;
  let hint = qs<HTMLElement>("#productModalCbmLiveHint");
  if (!hint) {
    hint = document.createElement("div");
    hint.id = "productModalCbmLiveHint";
    hint.style.cssText = "grid-column:1 / -1;padding:8px 12px;border-radius:8px;background:rgba(15,118,110,.07);border:1px solid rgba(15,118,110,.18);font-size:12px;color:#0f172a;margin-top:4px;";
    heightEl.closest(".form-field, label")?.parentElement?.appendChild(hint);
  }
  const l = Number(qs<HTMLInputElement>("#productPackLength")?.value || 0);
  const w = Number(qs<HTMLInputElement>("#productPackWidth")?.value || 0);
  const h = Number(qs<HTMLInputElement>("#productPackHeight")?.value || 0);
  const gw = Number(qs<HTMLInputElement>("#productPackWeight")?.value || 0);
  if (l > 0 && w > 0 && h > 0) {
    const cbm = (l * w * h) / 1_000_000;
    const fit20 = Math.floor(28 / cbm);
    const fit40hq = Math.floor(68 / cbm);
    hint.innerHTML = `单箱体积：<b>${cbm.toFixed(4)} CBM</b> · 理论可装 20GP 约 <b>${fit20}</b> 箱 / 40HQ 约 <b>${fit40hq}</b> 箱${gw > 0 ? ` · 单箱毛重 ${gw} kg` : ""}`;
  } else {
    hint.textContent = "填写外箱长 × 宽 × 高（cm）后将自动计算单箱 CBM 与标准柜装载量";
  }
}

function bindProductCbmLivePreview() {
  updateProductModalCbmHint();
  if (productCbmPreviewBound) return;
  productCbmPreviewBound = true;
  ["#productPackLength", "#productPackWidth", "#productPackHeight", "#productPackWeight"].forEach((sel) => {
    qs<HTMLInputElement>(sel)?.addEventListener("input", updateProductModalCbmHint);
  });
}

let productContainerHelperBound = false;

function ensureProductContainerHelperBound() {
  if (productContainerHelperBound) return;
  productContainerHelperBound = true;
  qs<HTMLButtonElement>("#productContainerHelperButton")?.addEventListener("click", openContainerHelperModal);
}

const CONTAINER_SPECS = [
  { code: "20GP", name: "20尺普柜 (20GP)", maxCbm: 28, maxKg: 21700 },
  { code: "40GP", name: "40尺普柜 (40GP)", maxCbm: 58, maxKg: 26500 },
  { code: "40HQ", name: "40尺高柜 (40HQ)", maxCbm: 68, maxKg: 26500 }
] as const;

function openContainerHelperModal() {
  const rows = state.products.slice(0, 40).map((p) => {
    const cbm = cartonVolumeM3(p) ?? 0;
    return {
      id: p.id,
      name: p.nameZh || p.nameEn || p.model || "未命名产品",
      model: p.model || "",
      l: Number(p.packLength || 0),
      w: Number(p.packWidth || 0),
      h: Number(p.packHeight || 0),
      cbm,
      gw: Number(p.packWeight || 0),
      qty: state.selectedProductIds.includes(p.id) ? 1 : 0
    };
  });

  openModal("装柜助手 & CBM 智能测算（20GP / 40GP / 40HQ）", `
    <div style="display:flex;flex-direction:column;gap:12px;">
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;padding:10px;border-radius:8px;background:rgba(15,23,42,.03);font-size:12px;">
        <div><span>临时箱长(cm)</span><input id="chCustomL" type="number" min="0" value="120" style="width:100%;margin-top:4px;"></div>
        <div><span>临时箱宽(cm)</span><input id="chCustomW" type="number" min="0" value="80" style="width:100%;margin-top:4px;"></div>
        <div><span>临时箱高(cm)</span><input id="chCustomH" type="number" min="0" value="90" style="width:100%;margin-top:4px;"></div>
        <div><span>箱数 / 单箱kg</span><div style="display:flex;gap:4px;margin-top:4px;"><input id="chCustomQty" type="number" min="0" value="10" style="width:50%;"><input id="chCustomGw" type="number" min="0" value="180" style="width:50%;"></div></div>
      </div>
      ${rows.length ? `<div style="max-height:190px;overflow:auto;border:1px solid var(--border,#e5e7eb);border-radius:8px;">
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead><tr style="background:rgba(15,23,42,.03);"><th style="padding:6px 8px;text-align:left;">产品 / 型号</th><th style="padding:6px 8px;">外箱(cm)</th><th style="padding:6px 8px;">单箱CBM</th><th style="padding:6px 8px;">毛重(kg)</th><th style="padding:6px 8px;width:82px;">装柜箱数</th></tr></thead>
          <tbody>${rows.map((r, idx) => `<tr style="border-top:1px solid var(--border,#e5e7eb);">
            <td style="padding:6px 8px;"><b>${escapeHtml(r.name)}</b> ${r.model ? `<small style="color:var(--muted,#64748b);">${escapeHtml(r.model)}</small>` : ""}</td>
            <td style="padding:6px 8px;text-align:center;">${r.l && r.w && r.h ? `${r.l}×${r.w}×${r.h}` : "未填"}</td>
            <td style="padding:6px 8px;text-align:center;">${r.cbm ? r.cbm.toFixed(3) : "—"}</td>
            <td style="padding:6px 8px;text-align:center;">${r.gw || "—"}</td>
            <td style="padding:6px 8px;"><input type="number" min="0" step="1" data-ch-row="${idx}" value="${r.qty}" style="width:68px;"></td>
          </tr>`).join("")}</tbody>
        </table>
      </div>` : ""}
      <div id="chSummaryResult" style="display:flex;flex-direction:column;gap:8px;"></div>
    </div>
  `, `<button class="btn primary" data-modal-close>完成测算</button>`);

  const recalc = () => {
    let totalCartons = 0;
    let totalCbm = 0;
    let totalKg = 0;
    const cl = Number(qs<HTMLInputElement>("#chCustomL")?.value || 0);
    const cw = Number(qs<HTMLInputElement>("#chCustomW")?.value || 0);
    const ch = Number(qs<HTMLInputElement>("#chCustomH")?.value || 0);
    const cQty = Math.max(0, Number(qs<HTMLInputElement>("#chCustomQty")?.value || 0));
    const cGw = Math.max(0, Number(qs<HTMLInputElement>("#chCustomGw")?.value || 0));
    if (cQty > 0 && cl > 0 && cw > 0 && ch > 0) {
      totalCartons += cQty;
      totalCbm += ((cl * cw * ch) / 1_000_000) * cQty;
      totalKg += cGw * cQty;
    }
    qsa<HTMLInputElement>("[data-ch-row]").forEach((inp) => {
      const r = rows[Number(inp.dataset.chRow)];
      const qty = Math.max(0, Number(inp.value || 0));
      if (!r || qty <= 0) return;
      totalCartons += qty;
      totalCbm += r.cbm * qty;
      totalKg += r.gw * qty;
    });
    const recommended = totalCbm <= 0
      ? "请输入箱数与尺寸以推荐柜型"
      : totalCbm <= 28 && totalKg <= 21700
        ? "推荐方案：1 × 20GP（性价比最优）"
        : totalCbm <= 58 && totalKg <= 26500
          ? "推荐方案：1 × 40GP"
          : totalCbm <= 68 && totalKg <= 26500
            ? "推荐方案：1 × 40HQ（高柜利用率最优）"
            : `推荐方案：${Math.ceil(Math.max(totalCbm / 68, totalKg / 26500))} × 40HQ（超大批量分柜装运）`;

    const resBox = qs<HTMLElement>("#chSummaryResult");
    if (!resBox) return;
    resBox.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-radius:8px;background:rgba(15,118,110,.08);font-size:13px;">
        <span>合计：<b>${totalCartons}</b> 箱 · <b>${totalCbm.toFixed(3)} CBM</b> · <b>${totalKg.toFixed(1)} kg</b></span>
        <strong style="color:#0f766e;">${escapeHtml(recommended)}</strong>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
        ${CONTAINER_SPECS.map((spec) => {
          const volPct = Math.round((totalCbm / spec.maxCbm) * 1000) / 10;
          const wtPct = Math.round((totalKg / spec.maxKg) * 1000) / 10;
          const over = volPct > 100 || wtPct > 100;
          const color = over ? "#be123c" : volPct >= 75 ? "#0f766e" : "#b45309";
          return `<div style="padding:10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:12px;">
            <div style="display:flex;justify-content:space-between;font-weight:700;"><span>${spec.code}</span><span style="color:${color};">${over ? "超载/超方" : `${volPct}%`}</span></div>
            <div style="font-size:11px;color:var(--muted,#64748b);margin:2px 0 6px;">容积 ${spec.maxCbm} CBM · 限重 ${(spec.maxKg / 1000).toFixed(1)}T</div>
            <div style="height:6px;border-radius:999px;background:rgba(15,23,42,.08);overflow:hidden;margin-bottom:4px;"><div style="height:100%;width:${Math.min(100, volPct)}%;background:${color};"></div></div>
            <div style="font-size:11px;color:var(--muted,#64748b);">载重占比 ${wtPct}%</div>
          </div>`;
        }).join("")}
      </div>
    `;
  };

  ["#chCustomL", "#chCustomW", "#chCustomH", "#chCustomQty", "#chCustomGw"].forEach((s) => {
    qs<HTMLInputElement>(s)?.addEventListener("input", recalc);
  });
  qsa<HTMLInputElement>("[data-ch-row]").forEach((inp) => inp.addEventListener("input", recalc));
  recalc();
}
