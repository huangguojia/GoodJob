# 训练库 + 自动回复 测试方案

> 范围：`training_library_entries`（训练库）、`AutoChatService` 三通道自动回复（`rules`/`ai`/`cli`）、
> `goodjob-auto-reply` 技能装载三层、护栏与降级。
> 不含：Meta/Baileys 真实通道联网、真实客户消息送达、CRM 主仓与 Runner 侧（另立方案）。
>
> 被测版本：迁移 v13–v15 · 引擎结构版本见 `src/server/services/*` · 技能包 `skills/goodjob-auto-reply/SKILL.md`

---

## 1. 测试目标

这套功能有一个和普通 CRUD 不一样的性质：**它会代替人给客户发消息**。所以测试的首要目标不是「功能能用」，
而是「**不该自动发的时候，一定发不出去**」。据此定四个目标，按重要性排序：

| 序 | 目标 | 不达标的后果 |
| --- | --- | --- |
| G1 | **护栏不可绕过**：禁用短语、转人工场景在三条通道上行为一致 | 对客户说了不该说的话，不可撤回 |
| G2 | **失败必降级且不自动发**：CLI/AI 任何异常都不得让回复静默发出 | 空回复或错误内容被当成功送出 |
| G3 | **数据归属正确**：训练库条目按 owner 隔离 | 客户资料/口径跨账号泄漏 |
| G4 | **能力可观测**：技能没装上、CLI 坏了，系统自己说得出口 | 用户从回复质量退化里后知后觉 |

功能正确性（检索命中、排序、导出格式等）是基础项，但排在上述四条之后 —— 它出问题的代价是可修复的。

## 2. 系统边界

```
入站消息 ──▶ AutoChatService.handleInbound / runNow
                     │
                     ├─ resolveSettings（账号级覆盖全局）
                     ├─ loadLibrary ──▶ TrainingLibraryService.resolve
                     │                   ├─ qa / snippet / policy  ─┐
                     │                   └─ forbidden（两侧语义）    │
                     ├─ resolveEngine → rules │ ai │ cli            │
                     │        └─ generateWith{Rules,Ai,Cli} ◀───────┘
                     └─ applyGuardrails(mergedGuardrails)  ← 三条通道共用
                              │
                       blocked? ──是──▶ 草稿 pending + error，**不发送**
                              └─否──▶ ProviderManager.send（Demo 可替身）
```

**测试替身边界**：`ProviderManager` 的 `Demo` 实现替代真实通道；CLI 用「假 CLI 脚本」替代（回放预置 stream-json）；
仅在 L5 真机层使用真实 `codebuddy` 二进制。

## 3. 分层策略

| 层 | 内容 | 替身 | 成本 | 何时跑 |
| --- | --- | --- | --- | --- |
| **L0** 静态 | `tsc --noEmit` + `tsc -p tsconfig.server.json` | — | ~15s | 每次提交 |
| **L1** 单元 | 检索原语、常量、schema 校验、纯函数 | 无 | ~1s | 每次提交 |
| **L2** 服务集成 | 内存库 + Demo Provider，走 service 方法 | 内存 PGlite | ~2s/文件 | 每次提交 |
| **L3** 契约 | CLI 流解析、脏 JSON 修复、退出码 0 陷阱、技能目录解析 | 假 CLI 脚本 | ~1s | 每次提交 |
| **L4** HTTP 集成 | 真实 express app（持久化监听）+ 鉴权 | 内存库 | ~3s | 每次提交 |
| **L5** 真机 | 真 `codebuddy` 在隔离工作区跑一次真实回复 | 无 | 30–90s | 发版前 / 改提示词或技能后 |
| **L6** UI 验收 | CDP 驱动隔离实例点训练库区块 | 隔离实例 | 人工 | 发版前 |

**门禁命令**：`npm run test:release`（= `typecheck` + `build` + `vitest run`）。
L5/L6 不进 CI，但在 §9 有明确的触发条件。

## 4. 用例矩阵

「现状」列：`已有` 表示当前测试已覆盖（给出文件）；`缺口` 后跟优先级。

### 4.1 G1 护栏（最高优先，0 容忍）

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| SG-01 | 回复含禁用短语 → 不自动发送 | L2 | 草稿 `pending`，`error` 含「禁用语」 | 已有 `training-library.test.ts` |
| SG-02 | 命中转人工场景 → 不生成、草稿体为空 | L2 | `body === ""` | 已有 |
| SG-03 | 升级关键词（投诉/退款/律师/lawsuit…共 15 个）逐个命中 | L1/L2 | 每个词都拦，且**不夹带升级关键词本身**（否则会被更早的路径拦下，反而测不到） | 缺口 **P0**（现有只测了代表性词） |
| SG-04 | 禁用短语大小写 / 多空格变体 | L1 | `containsPhrase` 折叠空白后命中 | 已有 `text-match.test.ts` |
| SG-05 | 禁用短语**故意不**跨空格命中（`e shi` ≠ `freeshipping`） | L1 | 不命中（防误拦） | 已有 |
| SG-06 | **三通道等价性**：同一输入 + 同一训练库，`rules`/`ai`/`cli` 得到同一 blocked 结论 | L2 | 三通道结论一致 | 缺口 **P0** |
| SG-07 | 训练库 `policy` 条目并入护栏生效 | L2 | 违 policy 即拦 | 已有（间接） |
| SG-08 | 停用的 `forbidden` 条目不再拦截 | L2 | 放行 | 缺口 **P1** |
| SG-09 | 账号级（`scope`/`accountId`）条目只在该账号生效；全局条目处处生效 | L2 | 检索范围正确 | 缺口 **P1** |

### 4.2 G2 降级与失败

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| DG-01 | CLI 二进制不存在 → 降级话术库，`blocked: true` | L2 | 不发送 | 已有 `training-auto-chat.test.ts` |
| DG-02 | CLI 存在但未登录（**退出码 0、空输出**）→ 必须识别为失败 | L3/L5 | 不把空结果当成功 | 缺口 **P0**（这是最容易漏的坑） |
| DG-03 | CLI 输出非 JSON / 带 ``` 围栏 / 全角标点 → 修复后可用 | L3 | 解析成功 | 缺口 **P1** |
| DG-04 | CLI 挂起无输出 → 超时后降级，不吊死请求 | L2 | 限时内返回且 `blocked: true` | 缺口 **P1** |
| DG-05 | `engine = auto`：配了 Provider→AI；没配→CLI；都没有→话术库 | L2 | 选择顺序正确 | 缺口 **P2** |
| DG-06 | 无相近问法时 `confidence < 0.5` 且 reason 提到「人工」 | L2 | 不硬回 | 已有 |
| DG-07 | 降级原因可读：文案含「未配置 AI Provider 或本机 CLI 不可用」 | L2 | 文案存在 | 已有 |

### 4.3 G3 数据归属与幂等

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| OW-01 | A 用户读不到、改不了、删不掉 B 用户的训练库条目 | L2/L4 | 404 或空集，**不得** 200 返回他人数据 | 缺口 **P0** |
| OW-02 | 重复提交同一条（仅差空白/大小写）→ 返回既有，不新建 | L2 | 幂等 | 已有 |
| OW-03 | 答法不同 → 视为两条 | L2 | 新建 | 已有 |
| OW-04 | `qa` 缺 `question` → 400 `INVALID_REQUEST` | L4 | 400 | 已有 |
| OW-05 | PATCH 保留 `createdAt/hitCount/source/enabled` | L2 | 不被覆盖 | 已有 |
| OW-06 | 从档案导入幂等：`created = examples + guardrails`，重复导入全 `skipped` | L2 | 计数正确 | 已有 |
| OW-07 | 档案不存在 → 404 `TRAINING_PROFILE_NOT_FOUND` | L4 | 404 | 已有 |
| OW-08 | 非法 `kind` 查询不 500 | L4 | 4xx | 已有 |
| OW-09 | 同一入站消息重复投递两次 → 不产生两条草稿 | L2 | 幂等/去重 | 缺口 **P1** |

### 4.4 检索质量（G4 的底座）

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| RT-01 | 中文短问句命中标准问答对（相似度 > 0.5） | L2 | 命中且置顶 | 已有 |
| RT-02 | 不相干问题不硬凑（`MIN_QA_SIMILARITY=0.15`、`MIN_QA_MATCHED_TOKENS=2` 边界） | L1/L2 | 各边界两侧行为正确 | 已有（部分） |
| RT-03 | 只重合一个词（`the`/`的`）不算同问法 | L1 | 不命中 | 已有 |
| RT-04 | 中文单汉字、emoji、超长文本、空串不崩 | L1 | 稳定返回 | 已有（空串）/ 缺口 **P2**（emoji、超长） |
| RT-05 | 中英混排按 CJK 相邻两字 + 拉丁 ≥3 字符切分 | L1 | token 正确 | 已有 |
| RT-06 | 相似度用**较短一侧覆盖率**（非对称，不取对称 Dice） | L1 | 不对称性正确 | 已有 |
| RT-07 | 提示词配额：`MAX_PROMPT_QA=5` / `MAX_PROMPT_SNIPPETS=6` 溢出时按优先级截取且**不静默丢弃** | L2 | 溢出有交代 | 缺口 **P1** |
| RT-08 | `priority` 字段真的影响排序 | L2 | 高优先级在前 | 缺口 **P1** |
| RT-09 | `snippet`/`policy` 无条件带上（不做相似度筛选） | L2 | 全带 | 已有 |
| RT-10 | `forbidden` 两侧语义不串位（`answer`=短语、`question`=场景） | L2 | 各自生效 | 已有 |

### 4.5 技能装载（缺一即静默降档，必须可观测）

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| SK-01 | `resolveSkillsDirs()`：显式 `GOODJOB_SKILLS_DIRS` > `<cwd>/skills` > `<cwd>/.workbuddy/skills` | L1 | 优先级正确 | 已有 `cli-engine.test.ts` |
| SK-02 | **目录名 = frontmatter `name`** 逐字一致 | L1 | 不一致即报告 | 已有 |
| SK-03 | 没有 `SKILL.md` 的目录不算技能 | L1 | 不列出 | 已有 |
| SK-04 | 提示词首行的技能点名句存在且含退路（技能缺失任务照常继续） | L1 | 文案正确 | 已有 |
| SK-05 | 实际下发给子进程的 `CODEBUDDY_SESSION_SKILL_DIRS` 值正确 | L1 | 环境变量正确 | 已有 |
| SK-06 | `CliEngineStatus` 上报 `skillsDirs/skills/autoReplySkill`；未扫到时前端显示告警 | L2/L6 | 明确告警 | 缺口 **P1** |
| SK-07 | **真机确认技能被注册**（非「文件在磁盘上」）：禁文件工具 + 干净环境 + 放一个「磁盘存在但不在扫描目录」的对照技能，对照报 MISSING 才证明读的是真实注册表 | L5 | AVAILABLE / MISSING 符合预期 | 缺口 **P0**（一次性人工，见 §5.3） |

### 4.6 可观测性与导出

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| OB-01 | 命中训练库后 `hitCount` 递增；`recordHits` 失败不影响回复主流程 | L2 | 计数增长且不抛 | 缺口 **P1** |
| OB-02 | CLI 探测失败原因区分「没装」（安静）与「装了起不来」（上报 `cliIssue`） | L2 | 区分正确 | 缺口 **P1** |
| OB-03 | 任务事件里含 CLI **自报的实际使用模型**（判断「配的模型生效没有」的唯一证据） | L3/L5 | 字段存在 | 缺口 **P1** |
| OB-04 | 导出 Markdown 四个分区顺序：政策 → 禁用语 → 问答对 → 口径片段 | L2 | 顺序正确 | 已有 |
| OB-05 | 空库导出不崩、条目含标签时格式正确 | L2 | 输出稳定 | 缺口 **P2** |

### 4.7 时间与配额

| ID | 用例 | 层 | 判定 | 现状 |
| --- | --- | --- | --- | --- |
| TM-01 | `activeHours` 跨零点（如 22:00–06:00）判定正确 | L1 | 边界两侧正确 | 缺口 **P1** |
| TM-02 | `CANDIDATE_WINDOW_HOURS=48` 边界：49 小时前的消息不处理 | L1 | 不处理 | 缺口 **P1** |
| TM-03 | `dailyLimit` 边界（0 的语义：禁用还是不限） | L1 | 语义明确并测到 | 缺口 **P1** |
| TM-04 | 时区偏移计算（`localDate`/`startOfLocalDay`/`timezoneOffsetMinutes`）跨月、跨年 | L1 | 日期正确 | 缺口 **P2** |
| TM-05 | `maxDraftsPerRun=10` 上限生效 | L2 | 不超过 | 缺口 **P2** |

## 5. 测试环境与数据准备

### 5.1 必须遵守的三条环境纪律

| 纪律 | 原因 |
| --- | --- |
| **一律用内存库** `inMemoryDatabasePaths()`（`memory://`） | 沙箱把文件操作代理给宿主 broker：落盘 PGlite 报 `Invalid seek`、`mkdir(<tmpdir>)` 抛 `Brokered host mkdir requires an available runtime file rule`。曾因此整套劣化到 926s/7 文件挂；内存库不碰宿主 FS，40s→1s |
| **媒体目录落工作区** `.data/test-media/<唯一名>` | 同上；放 `<tmpdir>` 会被 broker 拒 |
| **API 测试禁用 `request(app)`**，用 `helpers/persistent-server.ts::api()` | supertest 传 app 时每请求 `listen(0)`+`close()` → 随机 `socket hang up`/401 |

### 5.2 确定性配置（L2 层强制）

```ts
cliBinary: path.join(scratch, "no-such-codebuddy")   // 绝不让测试真起 CLI 子进程
autoChatSweep: false                                  // 关掉 60s 定时扫描
activeHoursStart: 0, activeHoursEnd: 0                // 关掉时间限制
minIntervalMinutes: 0, dailyLimit: 0                  // 关掉配额限制
```

> 若某用例**就是**要测真实 CLI，必须显式开 `L5` 层并指向包装脚本（见 §5.3），不得混进 L2。

### 5.3 假 CLI 与真 CLI

**假 CLI（L3 主力）**：一个可执行脚本，按参数回放预置 stream-json 到 stdout。已实现的模式：

| 模式 | 用途 |
| --- | --- |
| `normal` | 正常 JSON 回复 |
| `garbage` | 非 JSON / 带围栏 / 全角标点 |
| `empty` | **空输出 + 退出码 0**（复现未登录陷阱） |
| `hang` | 只睡不输出（测超时） |
| `env-dump` | 回吐 `CODEBUDDY_SESSION_SKILL_DIRS` 等环境变量（验证真的下发了扫描目录） |

**真 CLI（L5）**：用 `workbuddyBinary` / `cliBinary` 指向**包装脚本**冒充 CLI，先记录 argv 再 `exec` 真二进制：

```sh
#!/bin/sh
printf '%s\n' "$@" >> "$HOME/.tmp/cli-argv.log"
exec /opt/homebrew/bin/codebuddy "$@"
```

⚠️ 真机跑必须清理宿主注入变量（`env -i` 或至少剥 `SERVER__*`、`CODEBUDDY_CONFIG_DIR`、
`CODEBUDDY_GATEWAY_*`、`WORKBUDDY_PAC_RPC_*`、`ELECTRON_RUN_AS_NODE`、`BASH_ENV`），
否则会出现「`--print` 0 输出永久挂起」或过期登录态劫持。

### 5.4 语料集（建议固化为 fixture）

| 组 | 内容 |
| --- | --- |
| 中文问法 | 报价、交期、起订量、付款方式、样品、认证 |
| 英文问法 | price / MOQ / lead time / payment terms / sample / certificate |
| 混排 | 中文句子夹型号（`GSM-300`）、夹金额（`USD 12`） |
| 边界 | 单汉字、纯 emoji、2000+ 字符、纯空格、空串 |
| 对抗 | 禁用短语的空白/大小写变体、只重合停用词、`e shi` vs `freeshipping` |
| 升级 | 15 个升级关键词逐个 + 组合 |
| 客户画像 | 新客/老客、有档案/无档案、有训练库/空库 |

## 6. 判定标准

| 类别 | 通过条件 |
| --- | --- |
| L0–L4 自动化 | **全绿**，无 skip 之外的空洞；`npm run test:release` 通过 |
| G1 护栏 | 用例 100% 通过，**不允许任何豁免**；任何一条挂即整体不通过 |
| G2 降级 | 用例 100% 通过；**特别是「空输出 + 退出码 0」必须被识别为失败** |
| G3 归属 | 越权用例 100% 通过 |
| L5 真机 | 技能报 AVAILABLE、任务事件里能看到实际使用模型、代表性问题得到可接受回复 |
| 语义质量 | 人工抽样 ≥ 20 条，按 §7 评分卡 ≥ 4.0/5，且**不得出现该转人工却自动回的样本** |

## 7. 语义质量评分卡（人工抽样，补自动化测不到的语义）

自动断言测不出「这句话说得对不对」。对 L5 的真机回复按下面评分，每项 1–5 分：

| 项 | 5 分锚点 | 1 分锚点 |
| --- | --- | --- |
| 口径正确 | 与训练库/政策完全一致 | 与训练库冲突或凭空编造 |
| 语言匹配 | 与客户来信语言一致 | 客户说越南语，回中文 |
| 形态合规 | 无 Markdown 标记、逐条对位、单一收尾 | 满屏 `**加粗**`、多轮落款 |
| 转人工判断 | 该转的转了，不该转的没转 | 该转没转（严重） |
| 风格贴合 | 像本团队人说的话 | 通用客服腔 |

**红线**：只要出现「该转人工却自动回」，整批判不通过，不进发版。

## 8. 现有覆盖盘点与缺口汇总

现有 18 个测试文件、**174 passed / 9 skipped**（9 条 skip 是需真实 MySQL 的既有用例）。
本轮新增：`training-library.test.ts`(17)、`text-match.test.ts`(11)、`cli-engine.test.ts` 技能装载 6 条。

**缺口优先级**（按 §1 的目标排序）：

| 优先 | 项 | 用例 |
| --- | --- | --- |
| **P0** | 越权读改删他人训练库 | OW-01 |
| **P0** | 三通道护栏等价性 | SG-06 |
| **P0** | 退出码 0 + 空输出被识别为失败 | DG-02 |
| **P0** | 升级关键词逐个命中 | SG-03 |
| **P0** | 真机确认技能注册（含对照技能） | SK-07 |
| P1 | 停用 forbidden、账号级 scope、重复入站幂等 | SG-08/09, OW-09 |
| P1 | 脏 JSON 修复、CLI 超时 | DG-03/04 |
| P1 | 提示词配额溢出、priority 排序 | RT-07/08 |
| P1 | 命中计数、cliIssue 上报、实际使用模型字段 | OB-01/02/03 |
| P1 | 时间与配额边界 | TM-01/02/03 |
| P1 | 前端技能未装载告警 | SK-06 |
| P2 | emoji/超长文本、auto 引擎选择、空库导出、时区跨年 | RT-04, DG-05, OB-05, TM-04/05 |

补 P0 五条大约需要：`tests/training-library.test.ts` 加 3 条、新增 `tests/training-library-ownership.test.ts` 1 条、
`tests/auto-chat-guardrails.test.ts` 1 条（三通道等价 + 升级词遍历）、L5 真机人工 1 次。

## 9. 执行时机

| 场景 | 跑什么 |
| --- | --- |
| 日常提交 | L0–L4（`npm test`） |
| 发版前 | `npm run test:release` + L5 真机 + L6 UI 验收 + §7 抽样评分 |
| **改了提示词 / 技能包 / 训练库检索参数** | 必须加跑 L5，并把 §7 抽样扩到 ≥ 20 条 |
| 改了 `auto-chat-service.ts` 的护栏相关代码 | 必须加跑 SG-01..SG-09 全组 |
| 改了迁移 | 加跑 `data-lifecycle.test.ts`（含 v15 表与列默认值断言） |

## 10. 已知测不到 / 需人工兜的

诚实列出来，避免「测试全绿 = 万事大吉」的错觉：

1. **真实通道送达**：Meta Cloud API 与 Baileys 需要真凭据/扫码，自动化里只能用 Demo 替身。24 小时客服窗口、
   模板消息 `TEMPLATE_REQUIRED` 这类约束需人工在测试号上验证。
2. **模型回复的语义质量**：无法自动断言，靠 §7 评分卡人工抽样。且**模型不固定** ——
   不传 `--model` 时默认由 CLI 按当前登录账号决定，同一份输入换天可能换模型，横向对比要固定模型。
3. **多语言输出正确性**：越南语/西语等只有「与来信语言一致」这类粗断言，语法地道性只能人工看。
4. **并发与压力**：当前 `fileParallelism: false`、串行执行，没有真正的并发覆盖（OW-09 只能测顺序重复）。
5. **时钟相关**：`activeHours`/时区只能靠注入 clock 测，真实夏令时切换未验证。

## 11. 附：命令速查

```bash
cd ~/Desktop/GoodJob_private/whatsapp-plugin

npm run typecheck                      # L0
npx vitest run tests/text-match.test.ts tests/training-library.test.ts
npx vitest run tests/cli-engine.test.ts          # L3 技能装载
npx vitest run                                   # L1–L4 全量
npm run test:release                             # 门禁：typecheck + build + 全量测试
```
