# 直连健康度与半开恢复：梯子不稳定场景的自适应选路规格

**背景与目标**
用户开启了代理（梯子），但代理质量不稳定：偶发超时/连接重置、吞吐骤降、时通时断。当前 `auto` 选路按「直连可用 / 不可用」二值判断，虽然对完全无代理场景表现良好，但对「有梯子、质量抖动」存在三个缺口：

1. **慢而不失败无代价**：直连未报错但慢于加速通道时，hedge 竞速虽让加速通道先返回，直连却既不被降权也不记粘性；下一个请求继续从慢直连开始，用户反复感到卡顿。
2. **恢复粒度粗**：直连硬失败固定降权 10min、命中加速通道固定粘性 24h；梯子只抖几秒，用户也可能被钉在第三方代理上一整天（包括安装 `main.js`）。
3. **全断网无退避**：梯子整体离线时每次请求仍会遍历全部 9 个内置候选直到各自超时。

**目标**：不引入额外后台探针、不改变「直连优先 + 第三方显式提示」的安全模型，把直连判断升级为「健康 / 降级 / 半开探测」三态，实现「抖动时短暂加速、稳定后尽快回到用户自己的梯子、安装尽量不经第三方」。

---

## 现状事实（代码锚点）

- `src/data/net/data-source.ts:42-54`：`STICKY_TTL_MS=24h`、`DEMOTE_TTL_MS=10min`、`DIRECT_HEDGE_DELAY_MS=1.5s`、`PROXY_HEDGE_DELAY_MS=4s`、`MAX_CONCURRENT_REQUESTS=2`。
- `candidatesFor`（`:183-219`）在 `auto` 下对**所有**候选（含 `github`）应用 `isDemoted`；即直连失败后 10min 内被跳过，期间不会探测恢复。
- `createDataSourceClient`（`src/data/net/data-source-client.ts:101`）以 `demoted: Record<string, number>` 记录降权截止时间戳；`recordSuccess` 在直连成功时清除粘性并提示「已恢复 GitHub 直连」；`maybeFailAll` 在全部候选失败时清空粘性与降权并抛出原错误。
- `plugin.ts:1417-1432` 只持久化 `activeSourceId` / `activeSourceAt`；`demoted` 等运行时状态为内存态，重启即失效。

---

## 设计：直连三态 + 分级降权 + 半开探测

### 1. 状态模型（仅在内存，不改 data.json schema）

`DataSourceRuntimeState` 增加两个可选字段：

| 字段 | 含义 |
|---|---|
| `directProbeAfter?: number` | 下次允许把直连纳入候选的时间戳（半开探测门槛） |
| `allFailUntil?: number` | 全通道失败后的短退避截止时间 |

配合客户端内部变量 `directSucceededThisSession: boolean`（本会话是否曾直连成功过）、`consecutiveHardFailures: number`（直连连续硬失败次数）。

三态判定（仅 `auto` 模式）：

- **健康**：`demoted.github` 未生效 → 直连排第一。
- **降级**：`demoted.github` 生效 → 默认跳过直连，优先粘性/加速通道；仅当 `now >= directProbeAfter` 时把直连作为**半开探测**候选排在最前主动试探（粘性通道紧随其后兜底）。若半开探测仍失败则重新关闭窗口，避免粘性通道每次抢先导致永远不回探。
- **半开结果**：探测成功 → 清除 `demoted.github`、`directProbeAfter`、`stickyId`，提示「已恢复 GitHub 直连」，回到健康；探测失败 → 重新降权并顺延 `directProbeAfter`。

### 2. 分级降权（用竞速结果代替脆弱的延迟统计）

不引入 EWMA/评分排序（此前已判定缓存与连接池噪声会扭曲耗时，收益不抵复杂度）。直接复用现有 hedge 竞速信号：

| 事件 | 判定 | 降权时长 | 探测间隔 |
|---|---|---|---|
| 直连网络失败（可降级错误） | 硬失败 | `10min × min(consecutiveHardFailures, 3)`（10 / 20 / 30min） | `5min` |
| 加速通道在 hedge 中先于仍在途的直连成功 | 慢败 | `SOFT_DEMOTE_MS = 5min`（不缩短已有的更长降权） | `3min` |

- 直连硬失败时 `consecutiveHardFailures++`；直连成功（含半开探测与安装前重试）时归零。
- `demoteDirect` 取 `max(现有截止, now + 新时长)`，只允许延长不允许缩短。
- 慢败只在直连请求仍 `inFlight` 且被第三方通道抢先时触发；直连已快速失败的情况属于硬失败，不重复记慢败。

### 3. 全失败退避

`maybeFailAll` 全部候选失败时：
- 设置 `allFailUntil = now + ALL_FAIL_BACKOFF_MS`（60s），清空单通道 `demoted` 与 `directProbeAfter`（退避本身承担抑制重试的职责，60s 后可干净重启探测），保留 `stickyId`；
- `candidatesFor` 在 `now < allFailUntil` 时把候选列表截断为前 `MAX_CANDIDATES_DURING_BACKOFF = 2` 个（通常是粘性通道 + 半开直连），其余备用通道 60s 内不试；
- 用户点击「重新探测」或切换模式调用 `resetProbe()` 时立即清除 `allFailUntil`。

### 4. 安装资产保守重试

仅当 `auto` 模式、`directSucceededThisSession === true`、且目标 URL 为 `isExecutableAssetUrl`（`main.js` / `styles.css`）时：

- 仅当当前不在粘性加速态、且未到半开探测窗口时，在常规候选循环之前对直连做**一次**短超时重试（`INSTALL_DIRECT_RETRY_TIMEOUT_MS = 6000`），忽略当前 `demoted.github`；
- 成功 → 视作直连恢复（清降权、清粘性、归零连续失败数）、不触发第三方转发提示，直接返回；
- 失败 → 不计入 `consecutiveHardFailures`（避免一次重试抖动加长降权），继续常规候选链，若经第三方下载则仍弹出现有的「安装文件经过第三方加速通道（XX）转发，请留意来源」提示并执行 `isValidAssetResponse` 校验。

这样「梯子曾可用、只是当前抖了一下」的用户不会因单次失败把可执行安装文件交给第三方；「从无直连成功」的无梯子用户不增加任何等待。

### 5. 错误分类小修补

`isFailoverableError`（`src/data/net/data-source.ts:222`）增加 `\b407\b`（系统代理鉴权失败属环境故障，换通道合理）。

---

## 明确不做的事（边界）

- 不做后台定时探针：半开探测搭车于用户真实请求，空闲时不产生任何流量。
- 不做动态通道速度排名：延续上轮决策，避免缓存/连接复用噪声。
- 不改设置项与 `data.json`：用户已有「始终直连」模式可完全拒绝第三方转发；仅在设置文案中补一句说明该模式适合「有稳定代理、不愿安装文件经第三方」的用户（可选，低优先级）。

## 可量化验收

| 场景 | 期望行为 |
|---|---|
| 梯子偶发超时后恢复 | 首次切加速 + 软/硬降权；3–5min 内下一次请求探测直连并回切，提示「已恢复 GitHub 直连」 |
| 梯子慢但不断（大文件 15s） | 加速通道 hedge 抢先 → 直连软降权 5min；后续请求直接走快通道，不再每次等 1.5s hedge |
| 梯子彻底断开 | 硬失败降级；连续失败降权升至 30min；全通道失败时 60s 内只试前 2 个候选 |
| 梯子抖一下导致安装失败 | 若本会话曾直连成功，安装前先重试直连 6s；成功则不经第三方，失败才降级并显式提示 |
| 完全无梯子 | 与现状一致：记住可用加速通道、直连降权、安装经第三方时提示 |
| `resetProbe()` / 切换模式 | 清除全部新状态（降权、探测门槛、全失败退避、会话直连成功标记） |

## 风险与取舍

- 慢败降权 5min 可能把「实际可用但比加速器慢几秒」的直连暂时让位给第三方通道；这是有意的「优先更快通道」取舍，5min 后自动半开回探。
- 安装前直连重试最多增加 6s 等待，仅发生在「本会话曾直连成功且当前直连被降权」的窄条件内，换取避免第三方转发可执行代码。
- 半开探测由请求驱动，用户长时间空闲后需等到下一次打开视图/刷新才会回切，不会「无人使用时自己恢复」。

## 补充：小文件超时与总时长预算（实测触发）

实测「梯子不顺、所有通道挂起」时，README 抽屉停留在「正在加载 README…」**100 秒**（9 个候选 × 20s 单次超时，`source-tree` 沿用 3.8MB 清单的超时且无总上限）。已修复：

- `timeoutForUrl` 按负载分档：README / manifest / versions 等小源码单次 6s；`community-plugins.json` / `community-plugin-stats.json` 仍 20s；release 30s；api 10s。
- `budgetForUrl` 限制单次请求**总时长预算**：小文件 12s、大清单 / release 35s；到点立即终止不再启动新候选，确保抽屉 12s 内给出错误态（含重试入口）而非无限转圈。
- 实测全挂场景：100s / 9 请求 → **12.0s / 4 请求**。
