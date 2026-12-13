/**
 * 资料库。
 *
 * 由 prototype-api.ts 拆分而来：代码逐字迁移。本模块只包含函数、类型和字面量初始化的状态，
 * 加载期执行的代码（顶层语句与依赖其他变量的初始化）都留在入口 prototype-api.ts，按原顺序执行。
 */
import { closeModal, confirmAction, openModal, state } from "../prototype-api";
import { type KnowledgeAsset } from "./models";
import { ownerName, renderDashboardKnowledgePanels } from "./dashboard";
import { escapeHtml, qs, qsa } from "./shared";
import { api, toast } from "./ui";
import { hasIamCapability } from "./auth";
import { formatDateTime } from "./deals";
import { knowledgeAssetIcon, knowledgeAssetTypeText, knowledgeFilteredAssets, knowledgeSourceText, knowledgeStatusText } from "./wecom";
import { ORD_STATUS_META, type OrdStatus, openOrderDetail, ordIdentity } from "./orders";

let editingKnowledgeAssetId: string | null = null;

export function renderKnowledge(assets: KnowledgeAsset[] = state.knowledgeAssets) {
  bindKnowledgeBatchAndWaSync();
  const all = assets;
  const filtered = knowledgeFilteredAssets(all);
  if (!state.selectedKnowledgeAssetId && filtered[0]) state.selectedKnowledgeAssetId = filtered[0].id;
  const metrics = qsa<HTMLElement>("#knowledgeMetrics b");
  if (metrics[0]) metrics[0].textContent = String(all.length);
  if (metrics[1]) metrics[1].textContent = String(all.filter((item) => item.status === "published").length);
  if (metrics[2]) metrics[2].textContent = String(all.filter((item) => item.sourceType === "baidu_share").length);
  if (metrics[3]) metrics[3].textContent = String(all.reduce((sum, item) => sum + (item.accessCount || 0), 0));

  const categories = new Map<string, number>();
  all.forEach((asset) => categories.set(asset.category || "未分类", (categories.get(asset.category || "未分类") || 0) + 1));
  const categoryList = qs<HTMLElement>("#knowledgeCategoryList");
  if (categoryList) {
    const categoryRows = [["all", "全部资料", all.length], ...[...categories.entries()].sort(([left], [right]) => left.localeCompare(right, "zh-CN")).map(([category, count]) => [category, category, count] as [string, string, number])];
    categoryList.innerHTML = categoryRows.map(([value, label, count]) => `<button type="button" class="${state.knowledgeCategoryFilter === value ? "active" : ""}" data-knowledge-category="${escapeHtml(value)}"><span>${escapeHtml(label)}</span><b>${count}</b></button>`).join("");
    qsa<HTMLButtonElement>("[data-knowledge-category]", categoryList).forEach((button) => button.addEventListener("click", () => {
      state.knowledgeCategoryFilter = button.dataset.knowledgeCategory || "all";
      renderKnowledge();
    }));
  }
  const categoryCount = qs<HTMLElement>("#knowledgeCategoryCount");
  if (categoryCount) categoryCount.textContent = `${categories.size} 个`;

  const list = qs<HTMLElement>("#knowledgeFileList");
  if (list) {
    list.innerHTML = filtered.length ? filtered.map((asset) => `<div class="file-table-row ${state.selectedKnowledgeAssetId === asset.id ? "selected" : ""}" data-knowledge-asset-id="${escapeHtml(asset.id)}">
      <div class="file-table-primary"><i class="file-type-mark">${escapeHtml(knowledgeAssetIcon(asset))}</i><div><b>${escapeHtml(asset.title)}</b><span>${escapeHtml(asset.category || "未分类")} · ${escapeHtml(asset.version || "v1")} · ${escapeHtml(ownerName(asset.ownerId))}${asset.linkedOrderCount ? ` · 关联 ${asset.linkedOrderCount} 单` : ""}</span></div></div>
      <div class="file-table-cell"><b>${escapeHtml(knowledgeSourceText(asset.sourceType))}</b><span>${escapeHtml(knowledgeAssetTypeText(asset.fileType))}</span></div>
      <div class="file-table-cell"><span class="file-status ${asset.status === "published" ? "published" : ""}">${escapeHtml(knowledgeStatusText(asset.status))}</span></div>
      <div class="file-table-cell"><b>${asset.accessCount || 0}</b><span>次访问</span></div>
    </div>`).join("") : `<div class="file-center-empty">${all.length ? "没有符合筛选条件的资料" : "还没有资料，先添加一个 URL"}</div>`;
    qsa<HTMLElement>("[data-knowledge-asset-id]", list).forEach((row) => row.addEventListener("click", () => {
      state.selectedKnowledgeAssetId = row.dataset.knowledgeAssetId || null;
      renderKnowledge();
    }));
  }
  renderKnowledgeDetail(all.find((asset) => asset.id === state.selectedKnowledgeAssetId) || filtered[0] || null);
}

function renderKnowledgeDetail(asset: KnowledgeAsset | null) {
  const panel = qs<HTMLElement>("#knowledgeDetail");
  if (!panel) return;
  if (!asset) {
    panel.innerHTML = `<div class="file-detail-empty">选择一项资料查看详情</div>`;
    return;
  }
  const canManage = hasIamCapability("training.manage");
  const advantages = asset.productAdvantages || [];
  const hasCopyableSalesCopy = Boolean(advantages.length || asset.mediaDescription || asset.salesUsageGuide);
  panel.innerHTML = `<div class="file-detail-head"><div><span>${escapeHtml(knowledgeSourceText(asset.sourceType))} · ${escapeHtml(knowledgeAssetTypeText(asset.fileType))}${asset.productModel ? ` · 型号 ${escapeHtml(asset.productModel)}` : ""}</span><h2>${escapeHtml(asset.title)}</h2></div><span class="file-status ${asset.status === "published" ? "published" : ""}">${escapeHtml(knowledgeStatusText(asset.status))}</span></div>
    <p class="file-detail-description">${escapeHtml(asset.description || "暂无资料说明")}</p>
    ${advantages.length ? `<div class="file-detail-structured"><b>产品优势</b><div class="file-detail-tags">${advantages.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div></div>` : ""}
    ${asset.mediaDescription ? `<div class="file-detail-structured"><b>照片 / 视频解释</b><p class="file-detail-description">${escapeHtml(asset.mediaDescription)}</p></div>` : ""}
    ${asset.salesUsageGuide ? `<div class="file-detail-structured"><b>销售使用说明</b><p class="file-detail-description">${escapeHtml(asset.salesUsageGuide)}</p></div>` : ""}
    <dl class="file-detail-facts"><div><dt>版本</dt><dd>${escapeHtml(asset.version || "v1")}</dd></div><div><dt>维护人</dt><dd>${escapeHtml(ownerName(asset.ownerId))}</dd></div><div><dt>访问次数</dt><dd>${asset.accessCount || 0}</dd></div><div><dt>最后更新</dt><dd>${escapeHtml(formatDateTime(asset.updatedAt || asset.createdAt || ""))}</dd></div>${asset.productModel ? `<div><dt>产品型号</dt><dd>${escapeHtml(asset.productModel)}</dd></div>` : ""}${asset.sourceType === "baidu_share" ? `<div><dt>提取码</dt><dd>${escapeHtml(asset.shareCode || "未设置")}</dd></div>` : ""}</dl>
    <div class="file-detail-tags">${(asset.tags || []).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("") || "<span>暂无标签</span>"}</div>
    <div class="file-detail-linked"><b>关联订单</b>${asset.linkedOrders?.length
      ? `<div class="file-linked-orders">${asset.linkedOrders.map((order) => `<button type="button" class="file-linked-order" data-knowledge-order="${escapeHtml(order.id)}"><b>${escapeHtml(ordIdentity(order).primary)}</b><span>${escapeHtml(ORD_STATUS_META[order.status as OrdStatus]?.label || order.status)}</span></button>`).join("")}</div>`
      : `<span class="file-linked-empty">还没有订单引用这份资料</span>`}</div>
    <div class="file-detail-actions"><button class="btn primary" id="openKnowledgeAssetButton" type="button">打开资料</button>${hasCopyableSalesCopy ? `<button class="btn" id="copyKnowledgePitchButton" type="button">复制优势与解释</button>` : ""}${canManage || asset.ownerId === state.user?.id ? `<button class="btn" id="editKnowledgeAssetButton" type="button">编辑</button><button class="btn" id="publishKnowledgeAssetButton" type="button" ${asset.status === "published" ? "disabled" : ""}>${asset.status === "published" ? "已发布" : "发布资料"}</button><button class="btn danger" id="deleteKnowledgeAssetButton" type="button">删除</button>` : ""}</div>`;
  qsa<HTMLElement>("[data-knowledge-order]", panel).forEach((node) =>
    node.addEventListener("click", () => {
      const orderId = node.dataset.knowledgeOrder || "";
      if (orderId) void openOrderDetail(orderId);
    })
  );
  qs<HTMLButtonElement>("#openKnowledgeAssetButton")?.addEventListener("click", () => void openKnowledgeAsset(asset));
  qs<HTMLButtonElement>("#copyKnowledgePitchButton")?.addEventListener("click", () => {
    const lines = [
      asset.title ? `【${asset.title}${asset.productModel ? ` / ${asset.productModel}` : ""}】` : "",
      advantages.length ? `产品优势：\n${advantages.map((item, idx) => `${idx + 1}. ${item}`).join("\n")}` : "",
      asset.mediaDescription ? `素材说明：\n${asset.mediaDescription}` : "",
      asset.salesUsageGuide ? `使用建议：\n${asset.salesUsageGuide}` : ""
    ].filter(Boolean).join("\n\n");
    void navigator.clipboard?.writeText(lines).then(
      () => toast("已复制产品优势与素材解释，可直接发送给客户"),
      () => toast("复制失败，请手动选中复制", "error")
    );
  });
  qs<HTMLButtonElement>("#editKnowledgeAssetButton")?.addEventListener("click", () => openKnowledgeModal(asset.id));
  qs<HTMLButtonElement>("#publishKnowledgeAssetButton")?.addEventListener("click", () => void publishAsset(asset.id));
  qs<HTMLButtonElement>("#deleteKnowledgeAssetButton")?.addEventListener("click", () => void deleteKnowledgeAsset(asset.id));
}

async function publishAsset(id: string) {
  const asset = state.knowledgeAssets.find((item) => item.id === id);
  if (!asset || asset.status === "published") {
    toast("资料已经是发布状态");
    return;
  }
  try {
    const result = await api<{ asset: KnowledgeAsset }>(`/api/knowledge/assets/${id}/publish`, { method: "PATCH" });
    Object.assign(asset, result.asset);
    renderKnowledge(state.knowledgeAssets);
    renderDashboardKnowledgePanels();
    toast("资料已发布");
  } catch (error) {
    toast(error instanceof Error ? error.message : "发布失败", "error");
  }
}

export function openKnowledgeModal(assetId?: string) {
  editingKnowledgeAssetId = assetId || null;
  const asset = assetId ? state.knowledgeAssets.find((item) => item.id === assetId) : undefined;
  openModal(asset ? "编辑资料" : "添加资料", `
    <div class="form-grid">
      <div class="form-field full"><label>资料标题</label><input id="assetTitleInput" value="${escapeHtml(asset?.title || "")}" placeholder="例如：LED 灯具参数手册"></div>
      <div class="form-field"><label>资料类目</label><input id="assetCategoryInput" value="${escapeHtml(asset?.category || "产品知识")}" placeholder="产品知识 / 认证资料"></div>
      <div class="form-field"><label>版本</label><input id="assetVersionInput" value="${escapeHtml(asset?.version || "v1")}"></div>
      <div class="form-field full"><label>资料 URL</label><input id="assetSourceUrlInput" value="${escapeHtml(asset?.sourceUrl || "")}" placeholder="https://pan.baidu.com/s/... 或其他 HTTPS 地址"><div class="file-source-note">只保存链接，不在服务器下载文件。百度网盘分享链接可填写提取码。</div></div>
      <div class="form-field"><label>百度提取码</label><input id="assetShareCodeInput" value="${escapeHtml(asset?.shareCode || "")}" maxlength="64" placeholder="百度链接可填写"></div>
      <div class="form-field"><label>文件格式</label><select id="assetFileTypeInput">${["pdf","word","excel","image","video","archive","link","other"].map((type) => `<option value="${type}" ${asset?.fileType === type ? "selected" : ""}>${knowledgeAssetTypeText(type)}</option>`).join("")}</select></div>
      <div class="form-field"><label>关联产品型号</label><input id="assetProductModelInput" value="${escapeHtml(asset?.productModel || "")}" maxlength="120" placeholder="例如：S400-IP68 / LT-200"></div>
      <div class="form-field full"><label>产品优势（每行或逗号分隔多条）</label><textarea id="assetProductAdvantagesInput" rows="2" placeholder="例如：IP68 防水防尘&#10;0.02% 高精度传感&#10;304 不锈钢一体成型">${escapeHtml((asset?.productAdvantages || []).join("\n"))}</textarea></div>
      <div class="form-field full"><label>照片 / 视频独立解释</label><textarea id="assetMediaDescriptionInput" rows="3" placeholder="描述该素材展示的结构、功能、技术细节或应用场景（每个文件独立填写）">${escapeHtml(asset?.mediaDescription || "")}</textarea></div>
      <div class="form-field full"><label>销售使用说明</label><textarea id="assetSalesUsageGuideInput" rows="3" placeholder="说明适合什么客户、在哪个销售阶段发送、建议如何向客户介绍及配套话术">${escapeHtml(asset?.salesUsageGuide || "")}</textarea></div>
      <div class="form-field full"><label>资料说明</label><textarea id="assetDescriptionInput" rows="2" placeholder="补充版本变更或内部备注">${escapeHtml(asset?.description || "")}</textarea></div>
      <div class="form-field full"><label>标签</label><input id="assetTagsInput" value="${escapeHtml((asset?.tags || []).join(","))}" placeholder="产品参数, CE, 报价"></div>
    </div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="saveAssetButton">${asset ? "保存修改" : "保存资料"}</button>`);
  qsa("[data-modal-close]").forEach((node) => node.addEventListener("click", closeModal));
  qs("#saveAssetButton")?.addEventListener("click", () => void saveAsset());
}

async function saveAsset() {
  const title = qs<HTMLInputElement>("#assetTitleInput")?.value.trim() || "";
  const sourceUrl = qs<HTMLInputElement>("#assetSourceUrlInput")?.value.trim() || "";
  if (!title || !sourceUrl) {
    toast("资料标题和 URL 均为必填", "error");
    return;
  }
  try {
    const productAdvantages = (qs<HTMLTextAreaElement>("#assetProductAdvantagesInput")?.value || "")
      .split(/[\n,，]+/u)
      .map((item) => item.trim())
      .filter(Boolean);
    const payload = {
      title,
      category: qs<HTMLInputElement>("#assetCategoryInput")?.value.trim() || "产品知识",
      version: qs<HTMLInputElement>("#assetVersionInput")?.value.trim() || "v1",
      sourceUrl,
      shareCode: qs<HTMLInputElement>("#assetShareCodeInput")?.value.trim() || "",
      fileType: qs<HTMLSelectElement>("#assetFileTypeInput")?.value || "other",
      productModel: qs<HTMLInputElement>("#assetProductModelInput")?.value.trim() || "",
      productAdvantages,
      mediaDescription: qs<HTMLTextAreaElement>("#assetMediaDescriptionInput")?.value.trim() || "",
      salesUsageGuide: qs<HTMLTextAreaElement>("#assetSalesUsageGuideInput")?.value.trim() || "",
      description: qs<HTMLTextAreaElement>("#assetDescriptionInput")?.value.trim() || "",
      tags: (qs<HTMLInputElement>("#assetTagsInput")?.value || "").split(",").map((tag) => tag.trim()).filter(Boolean)
    };
    const result = await api<{ asset: KnowledgeAsset }>(editingKnowledgeAssetId ? `/api/knowledge/assets/${editingKnowledgeAssetId}` : "/api/knowledge/assets", { method: editingKnowledgeAssetId ? "PATCH" : "POST", body: JSON.stringify(payload) });
    if (editingKnowledgeAssetId) {
      const target = state.knowledgeAssets.find((item) => item.id === editingKnowledgeAssetId);
      if (target) Object.assign(target, result.asset);
    } else state.knowledgeAssets.unshift(result.asset);
    state.selectedKnowledgeAssetId = result.asset.id;
    renderKnowledge();
    renderDashboardKnowledgePanels();
    editingKnowledgeAssetId = null;
    closeModal();
    toast("资料已保存");
  } catch (error) {
    toast(error instanceof Error ? error.message : "资料保存失败", "error");
  }
}

export async function openKnowledgeAsset(asset: KnowledgeAsset) {
  const popup = window.open("", "_blank");
  if (popup) popup.opener = null;
  try {
    const result = await api<{ asset: KnowledgeAsset; access: { url: string; sourceType: string; shareCode: string } }>(`/api/knowledge/assets/${asset.id}/access`, { method: "POST", body: "{}" });
    Object.assign(asset, result.asset);
    renderKnowledge();
    if (result.access.shareCode && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(result.access.shareCode).catch(() => undefined);
      toast("资料已打开，提取码已复制");
    } else toast("资料已打开");
    if (popup) popup.location.href = result.access.url;
    else window.open(result.access.url, "_blank", "noopener,noreferrer");
  } catch (error) {
    popup?.close();
    toast(error instanceof Error ? error.message : "资料打开失败", "error");
  }
}

async function deleteKnowledgeAsset(id: string) {
  const asset = state.knowledgeAssets.find((item) => item.id === id);
  if (!asset || !await confirmAction({ title: "删除资料", message: `确定删除「${asset.title}」吗？`, consequences: ["只删除 CRM 中的资料记录", "不会删除百度网盘或外部网站上的原文件"], confirmLabel: "删除资料", tone: "danger" })) return;
  try {
    await api(`/api/knowledge/assets/${id}`, { method: "DELETE", body: "{}" });
    state.knowledgeAssets = state.knowledgeAssets.filter((item) => item.id !== id);
    state.selectedKnowledgeAssetId = null;
    renderKnowledge();
    renderDashboardKnowledgePanels();
    toast("资料记录已删除");
  } catch (error) {
    toast(error instanceof Error ? error.message : "资料删除失败", "error");
  }
}

export async function refreshKnowledgeAssets(showToast = false) {
  try {
    const result = await api<{ assets: KnowledgeAsset[] }>("/api/knowledge/assets");
    state.knowledgeAssets = result.assets;
    if (state.selectedKnowledgeAssetId && !result.assets.some((item) => item.id === state.selectedKnowledgeAssetId)) state.selectedKnowledgeAssetId = null;
    renderKnowledge();
    renderDashboardKnowledgePanels();
    if (showToast) toast("文件中心已刷新");
  } catch (error) {
    toast(error instanceof Error ? error.message : "文件中心刷新失败", "error");
  }
}

let knowledgeExtrasBound = false;

export function bindKnowledgeBatchAndWaSync() {
  if (knowledgeExtrasBound) return;
  knowledgeExtrasBound = true;
  qs<HTMLButtonElement>("#knowledgeBatchAddButton")?.addEventListener("click", openKnowledgeBatchModal);
  const drawer = qs<HTMLElement>("#waKnowledgeDrawer");
  qs<HTMLButtonElement>("#waKnowledgeToggleBtn")?.addEventListener("click", () => {
    if (!drawer) return;
    const kbTabBtn = qs<HTMLButtonElement>('[data-gg-side-tab="kb"]');
    const kbPane = qs<HTMLElement>("#ggWaSideKb");
    if (drawer.hidden) {
      drawer.hidden = false;
      kbTabBtn?.click();
      renderWaKnowledgeDrawerList();
      return;
    }
    if (kbPane && (kbPane.hidden || kbPane.style.display === "none")) {
      kbTabBtn?.click();
      renderWaKnowledgeDrawerList();
      return;
    }
    drawer.hidden = true;
  });
  qs<HTMLButtonElement>("#waKnowledgeCloseBtn")?.addEventListener("click", () => {
    if (!drawer) return;
    // 窄屏浮层：只是取消浮层（右栏本来就该隐藏），别把 hidden 挂在 flex 元素上
    if (drawer.classList.contains("is-floating")) {
      drawer.classList.remove("is-floating");
      return;
    }
    drawer.hidden = true;
  });
  qs<HTMLInputElement>("#waKnowledgeSearchInput")?.addEventListener("input", renderWaKnowledgeDrawerList);
}

export function renderWaKnowledgeDrawerList() {
  const box = qs<HTMLElement>("#waKnowledgeList");
  if (!box) return;
  const q = (qs<HTMLInputElement>("#waKnowledgeSearchInput")?.value || "").trim().toLowerCase();
  const list = state.knowledgeAssets.filter((item) => {
    if (!q) return true;
    const hay = `${item.title} ${item.productModel || ""} ${(item.productAdvantages || []).join(" ")} ${item.mediaDescription || ""} ${item.salesUsageGuide || ""}`.toLowerCase();
    return hay.includes(q);
  }).slice(0, 12);
  if (!list.length) {
    box.innerHTML = `<div class="todo-history-empty" style="padding:8px 0;">暂无匹配的知识库素材</div>`;
    return;
  }
  box.innerHTML = list.map((item) => `
    <div style="padding:10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:12px;display:flex;flex-direction:column;gap:4px;">
      <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;">
        <b>${escapeHtml(item.title)}</b>
        ${item.productModel ? `<span class="badge blue">${escapeHtml(item.productModel)}</span>` : ""}
      </div>
      ${item.productAdvantages?.length ? `<div style="color:#0f766e;">优势：${escapeHtml(item.productAdvantages.join("；"))}</div>` : ""}
      ${item.mediaDescription ? `<div style="color:var(--ink,#0f172a);">解释：${escapeHtml(item.mediaDescription)}</div>` : ""}
      ${item.salesUsageGuide ? `<div style="color:var(--muted,#64748b);">指引：${escapeHtml(item.salesUsageGuide)}</div>` : ""}
      <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
        <button class="btn primary" type="button" data-wa-kb-insert="${escapeHtml(item.id)}">填入发送框</button>
        <button class="btn" type="button" data-wa-kb-copy="${escapeHtml(item.id)}">复制话术</button>
      </div>
    </div>
  `).join("");
  const buildKbText = (asset: KnowledgeAsset) => [
    asset.productModel ? `【型号】${asset.productModel}` : `【资料】${asset.title}`,
    asset.productAdvantages?.length ? `【核心优势】\n- ${asset.productAdvantages.join("\n- ")}` : "",
    asset.mediaDescription ? `【图文/视频说明】\n${asset.mediaDescription}` : "",
    asset.sourceUrl ? `【查看链接】${asset.sourceUrl}` : ""
  ].filter(Boolean).join("\n");
  qsa<HTMLButtonElement>("[data-wa-kb-insert]", box).forEach((btn) => {
    btn.addEventListener("click", () => {
      const asset = state.knowledgeAssets.find((a) => a.id === btn.dataset.waKbInsert);
      const composer = qs<HTMLTextAreaElement>("#ggWaComposerInput");
      if (!asset || !composer) return;
      const text = buildKbText(asset);
      composer.value = composer.value.trim() ? `${composer.value.trim()}\n\n${text}` : text;
      composer.focus();
      toast("已填入 WhatsApp 发送框");
    });
  });
  qsa<HTMLButtonElement>("[data-wa-kb-copy]", box).forEach((btn) => {
    btn.addEventListener("click", async () => {
      const asset = state.knowledgeAssets.find((a) => a.id === btn.dataset.waKbCopy);
      if (!asset) return;
      const parts = buildKbText(asset);
      try {
        await navigator.clipboard.writeText(parts);
        toast("素材优势与解释已复制，可直接粘贴到 WhatsApp 发送");
      } catch {
        toast("复制失败，请手动复制", "error");
      }
    });
  });
}

function openKnowledgeBatchModal() {
  const rowHtml = (idx: number, title = "") => `
    <div data-kb-batch-row style="padding:10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:12px;">
        <strong>独立素材 #${idx + 1}（独立填写解释，不共用备注）</strong>
        <button class="btn" type="button" data-kb-batch-remove>移除</button>
      </div>
      <div class="form-grid">
        <div class="form-field"><label>素材名称</label><input data-f="title" value="${escapeHtml(title)}" placeholder="例如：LT-9000 伺服模块特写.jpg"></div>
        <div class="form-field"><label>产品型号</label><input data-f="productModel" placeholder="LT-9000"></div>
        <div class="form-field full"><label>资料链接 (https://)</label><input data-f="sourceUrl" placeholder="https://..."></div>
        <div class="form-field full"><label>产品优势（换行或逗号分隔多条）</label><input data-f="advantages" placeholder="全伺服±0.5mm精度，5分钟免工具换型"></div>
        <div class="form-field full"><label>本文件独立图片/视频解释（必填）</label><textarea data-f="mediaDescription" rows="2" placeholder="描述本张图/本段视频展示的结构、功能或应用场景"></textarea></div>
        <div class="form-field full"><label>销售使用说明</label><input data-f="salesUsageGuide" placeholder="适合首次报价后发给欧洲客户"></div>
      </div>
    </div>`;

  openModal("多文件批量录入素材（每文件独立解释）", `
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
      <input type="file" id="kbBatchFilePicker" multiple style="font-size:12px;">
      <button class="btn" type="button" id="kbBatchAddRowBtn" style="margin-left:auto;">+ 新增一行素材</button>
    </div>
    <div id="kbBatchRows" style="max-height:420px;overflow:auto;">${rowHtml(0)}${rowHtml(1)}</div>
  `, `<button class="btn" data-modal-close>取消</button><button class="btn primary" id="kbBatchSubmitBtn">批量保存素材</button>`);

  const container = qs<HTMLElement>("#kbBatchRows");
  const bindRemovers = () => {
    qsa<HTMLButtonElement>("[data-kb-batch-remove]", container || undefined).forEach((btn) => {
      btn.onclick = () => {
        if (qsa("[data-kb-batch-row]", container || undefined).length <= 1) return;
        btn.closest("[data-kb-batch-row]")?.remove();
      };
    });
  };
  bindRemovers();

  qs<HTMLButtonElement>("#kbBatchAddRowBtn")?.addEventListener("click", () => {
    if (!container) return;
    const count = qsa("[data-kb-batch-row]", container).length;
    container.insertAdjacentHTML("beforeend", rowHtml(count));
    bindRemovers();
  });

  qs<HTMLInputElement>("#kbBatchFilePicker")?.addEventListener("change", (event) => {
    const files = Array.from((event.currentTarget as HTMLInputElement).files || []);
    if (!files.length || !container) return;
    container.innerHTML = files.map((file, idx) => rowHtml(idx, file.name)).join("");
    bindRemovers();
  });

  qs<HTMLButtonElement>("#kbBatchSubmitBtn")?.addEventListener("click", async () => {
    const rows = qsa<HTMLElement>("[data-kb-batch-row]", container || undefined);
    const items = rows.map((row) => {
      const val = (f: string) => row.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-f="${f}"]`)?.value.trim() || "";
      return {
        title: val("title"),
        productModel: val("productModel"),
        sourceUrl: val("sourceUrl"),
        productAdvantages: val("advantages").split(/[\n,，;；]+/).map((s) => s.trim()).filter(Boolean),
        mediaDescription: val("mediaDescription"),
        salesUsageGuide: val("salesUsageGuide")
      };
    }).filter((item) => item.title || item.sourceUrl);

    if (!items.length) {
      toast("请至少填写一条素材信息", "error");
      return;
    }
    const missingDesc = items.findIndex((item) => !item.mediaDescription);
    if (missingDesc >= 0) {
      toast(`第 ${missingDesc + 1} 条素材必须填写独立的图片/视频解释`, "error");
      return;
    }
    let created = 0;
    for (const item of items) {
      if (!item.sourceUrl) continue;
      const res = await api<{ asset: KnowledgeAsset }>("/api/knowledge/assets", {
        method: "POST",
        body: JSON.stringify({
          title: item.title || "未命名素材",
          category: "产品素材",
          sourceUrl: item.sourceUrl,
          productModel: item.productModel,
          productAdvantages: item.productAdvantages,
          mediaDescription: item.mediaDescription,
          salesUsageGuide: item.salesUsageGuide
        })
      });
      state.knowledgeAssets.unshift(res.asset);
      created += 1;
    }
    closeModal();
    renderKnowledge();
    toast(`已批量保存 ${created} 条独立素材档案`);
  });
}
