# patches/ —— 未应用的部署补丁留档

## regiboo-3.5.7-deploy-fixes.patch

- **来源**：2026-11-22 22:13 生成于桌面，文件名原为 `regiboo-3.5.7-deploy-fixes.patch`；2026-11-29 移入本目录留档。
- **针对版本**：3.5.7 部署环境（仓库当前已是 3.6.1 / r82）。
- **规模**：5 个文件，+27 / −13 行。

### 内容与当前状态（2026-11-29 实测）

| # | 文件 | 改动 | 当前状态 |
|---|---|---|---|
| 1 | `backend/src/mysql-store.ts` | 把 `peers` 的 6 个 `ensureColumn` 从建表前挪到 `CREATE TABLE peers` 之后 | **已过时**。3.6.x 用 `ensurePeersTable(pool)` 更彻底地解决了同一问题（注释：否则补列会报 1146）。打了会冲突，跳过 |
| 2 | `frontend/src/modules/events.ts` | 登录框无条件清空，不再只清已知默认值 | **未应用**，可直接打 |
| 3 | `deploy/docker-compose/Dockerfile.backend`<br>`Dockerfile.communication` | 加 `NPM_CONFIG_REGISTRY=npmmirror`；apt 源换 `mirrors.aliyun.com` | **未应用**，可直接打。原注释：直连 Debian 官方源在国内会卡死 10 分钟以上 |
| 4 | `deploy/docker-compose/compose.yml` | `CORS_ORIGINS` 追加 `${PUBLIC_ORIGIN_WWW}`；挂载 `${GOODJOB_SHARED_DIR}/ingress-private` 到 `/app/backend/.data/private` | **未应用**，可直接打。配套需在 `.env` 里补 `PUBLIC_ORIGIN_WWW` |

### 怎么用

```bash
cd ~/Desktop/GoodJob/GoodJob_private

# 只检查，不改文件
patch -p1 --dry-run < deploy/docker-compose/patches/regiboo-3.5.7-deploy-fixes.patch

# 整体应用（mysql-store 的 2 个 hunk 会失败，属预期；其余 4 个文件干净应用）
patch -p1 < deploy/docker-compose/patches/regiboo-3.5.7-deploy-fixes.patch
```

只想打 4 个有效文件时，先剥离 `mysql-store.ts` 那一段再打，避免留下 `.rej`。
