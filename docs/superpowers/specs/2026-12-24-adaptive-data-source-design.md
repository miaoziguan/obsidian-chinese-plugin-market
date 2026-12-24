# 自适应数据源设计（2026-12-24）

## 背景与问题

现有 `src/domain/catalog/mirror.ts` 把「数据源镜像」实现为对 `raw.githubusercontent.com` 的单一字符串改写，手册下拉为 `jsDelivr / GitHub 原始 / 自定义`。存在三个结构性缺陷：

1. **只覆盖源码树**：`src/data/platform/plugin-installer.ts` 的 release 资产（main.js / styles.css）无条件直连 `github.com`，`src/data/platform/plugin-versions.ts` 的 API 直连 `api.github.com`。无代理用户即使切到 jsDelivr 也只能看列表、装不上插件。
2. **单通道手动切换不可靠**：jsDelivr 分支引用有约 12 小时缓存、`cdn.jsdelivr.net` 在部分国内运营商会被重置；2.13.5（`eeb244f1`）曾移除自动探测，原因是候选过少且会静默改写用户设置。
3. **设置与能力不匹配**：下拉把「源码树 CDN」和「全链路代理」混为一谈，用户无从知道安装链路是否受支持。

已确认的约束（用户决策）：
- 路线：**纯客户端自适应**，零自建基础设施；
- 选路：**默认直连，失败才降级**，命中加速通道后记忆，避免每次首屏吃直连超时；
- 安装资产：**允许第三方代理，但直连优先 + 显式提示 + 基本合法性校验**；
- 通道池：**内置多通道 + 自定义镜像可补充**。

## 架构

### 规范 URL + 能力分派

所有业务代码继续构造规范 GitHub URL：
- `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`（能力 `source-tree`）
- `https://github.com/<owner>/<repo>/releases/download/...`（能力 `release`）
- `https://api.github.com/...`（能力 `api`，**永不代理**）

新增纯逻辑模块 `src/data/net/data-source.ts`：
- `Capability = "source-tree" | "release" | "api"`
- `DataSourceDescriptor`：`id`、`labelKey`、`capabilities`、`thirdParty`、`staleHint`、`mapUrl(canonicalUrl)`、`proxyForm?: "A" | "B"`
- `BUILTIN_SOURCES`：
  - `github`（direct，全能力，第三方=false）
  - 全链路代理（A 形 `<base>/https://...` 与 B 形 `<base>/github.com/...`）：`ghgo.de5.net`、`gh-proxy.com`、`ghproxy.net`、`www.gh-proxy.cn/github` 等，支持 `source-tree` + `release`，实时转发，第三方=true
  - jsDelivr 多入口：`fastly.jsdelivr.net`、`gcore.jsdelivr.net`、`cdn.jsdelivr.net`，仅 `source-tree`，分支缓存约 12h
  - `custom`：用户提供的 `mirrorCustomBase`，支持 `source-tree`（兼作 release 代理基址时按 A/B 形识别）
- 纯函数：`capabilityOf(url)`、`candidatesFor(capability, mode, stickyId, customBase)`、`mapCanonicalUrl(url, source)`、`isFailoverableError(err)`、`validateAssetResponse(...)`。

新增 IO 层 `src/data/net/data-source-client.ts`，基于既有 `netRequest` / `HttpClient` 端口：
- `fetchViaDataSources(canonicalUrl, opts, state)`：按候选顺序尝试，首个成功即返回 `{ response, sourceId, switched }`；失败仅对网络类错误继续；调用 `onSourceSelected` 持久化粘性记录、`onNotice` 触发提示。
- 超时按能力区分（实测插件列表 3.8MB 经代理需 4–15s）：`source-tree` 20s、`release` 30s、`api` 10s，避免把慢但可用的通道误判为失败。
- 错峰并发探测：启动一个候选后若 1.5s 仍未落定且还有候选，则并行启动下一个（hedge），既不在直连挂起时白等完整超时，也不掐死慢下载；抢先成功者胜出，未成功的挂起通道不会被降权。
- 状态由 `DataSourceRuntimeState` 描述：`mode`、`stickyId`、`stickyAt`、`customBase`、`demotedUntil: Map<string, number>`；TTL 24h，失败通道本会话临时降权。

### 选路状态机（默认直连，失败才降级）

设置字段 `mirrorSource` 扩展为 `auto | direct | custom`（默认 `auto`）；加载旧值时迁移：`github` / `jsdelivr` / `ghproxy` → `auto`，`custom` → `custom`。新增持久化运行时状态 `activeSourceId`、`activeSourceAt`（非用户固定选择）。

1. `direct`：仅 `github`，不降级。
2. `custom`：`custom` 优先，失败可回退 `github`（若 `customBase` 为空则等同 `direct`）。
3. `auto`：
   - 24h 内有粘性通道且支持当前能力 → 优先复用；
   - 否则从 `github` 直连开始；
   - 仅网络类错误（timeout / DNS / ECONNRESET / ECONNREFUSED / 403 / 429 / blocked）触发按顺序降级；404 / 410 / JSON 解析错不降级；
   - 命中非直连通道 → 粘性记忆 + 一次性通知「已自动切换至 XX」，**不改写 `mirrorSource`**；
   - 全部失败 → 清空粘性，下次从直连重新探测；保留既有本地缓存兜底路径。
4. 设置页「重新探测」清空粘性并重置降权，下次请求重新从直连探测。

### 安装资产的安全约束

- release 资产候选仅 `github` + `full-proxy`（排除 cdn 类）；顺序恒为直连优先。
- 若最终经第三方通道下载 `main.js` / `styles.css`，弹一次明确提示「安装文件经过第三方加速通道转发，请留意来源」。
- 响应合法性校验：非空、非 HTML 错误页（`<!doctype` / `<html`）、`manifest.json` 必须可解析且 `id` 与预期一致；校验失败视为该通道失败并继续降级。

### 调用点迁移

- `src/ui/view/view-data.ts`：`fetchPlugins`、`fetchStatsAndMerge`、`ensureDataLoaded` / `refreshData` 错误提示；
- `src/domain/compare/plugin-insight.ts` + `src/ui/components/detail-drawer.ts`：README / manifest / 源码读取；
- `src/data/platform/plugin-installer.ts`：manifest 与 release 资产下载；
- `src/data/platform/plugin-versions.ts`：versions.json 兜底；
- `src/app/plugin-updater.ts`、`src/ui/view/deps-lazy.ts`：统一走传输层；
- `src/domain/catalog/mirror.ts` 保留 `resolveUrl` / `buildReadmeUrl` / `classifyNetworkError` 兼容接口，新增 `auto` 支持与旧值迁移函数。

### 设置 UI 与文案

数据源组：`数据源（自动 / 始终直连 / 自定义）`、`mirrorCustomBase`（auto 下为「附加备用镜像（可选）」，custom 下为主源）、状态行「当前生效通道：XXX（自动选中）」+「重新探测」按钮。文案明确：默认直连，仅受限时自动加速；安装文件在直连不可用时可能经第三方转发。

## 风险与边界

- 公共代理是第三方服务，会陆续失效：内置列表随版本更新，自定义镜像由用户补充；不对代理内容做密码学校验（除非未来引入官方签名清单）。
- `api.github.com` 匿名 60 次/小时/IP 的配额不受代理影响，版本探测继续以 `versions.json` 作兜底。
- 公共代理部分站点 HEAD 探活会误报 502，一律用 GET 小文件探测。

## 测试

- 纯逻辑单测：能力判定、URL 映射（A/B 形、jsDelivr、custom）、候选顺序、粘性记忆与过期、降权、可降级错误分类、资产合法性校验、旧设置迁移。
- 传输层单测（注入 mock `HttpClient`）：直连成功不降级；直连网络失败切加速并记忆；非网络错误不降级；全失败抛原错；release 不经 cdn 且第三方代理触发提示与校验。
- 全量 vitest + tsc + eslint + build 门禁。

## 后续加速优化（2026-12-24）

实测发现两处可量化浪费，已按 `docs/superpowers/plans/2026-12-24-data-source-acceleration.md` 实施：

1. **分级 hedge + 并发上限**：`Obsidian requestUrl` 无 AbortSignal，胜出后已发出的代理请求无法取消，只能在后台跑到 20/30s 超时（此前粘性 `ghgo` 拉 3.8MB 列表期间会额外拉起 2–4 个代理）。现改为直连候选 hedge 1.5s、代理/CDN 候选 hedge 4s、单请求在途并发上限 2（`DIRECT_HEDGE_DELAY_MS` / `PROXY_HEDGE_DELAY_MS` / `MAX_CONCURRENT_REQUESTS`）。真实网络实测：粘性 `ghgo` 拉列表 1 次请求 2.04s；冷启动 3 次请求（直连快失败 + 两个代理竞速）2.37s，无失控并发。
2. **首屏缓存先出（stale-while-revalidate）**：`ensureDataLoaded` 抽出 `finalizeDataLoad` 统一在线/缓存/离线三条路径；本地有列表缓存时毫秒级先渲染，缓存超过 6h 软 TTL（`BACKGROUND_REFRESH_TTL_MS`）才在让出一帧后启动一次性后台静默刷新，失败保持缓存不弹错误；无缓存仍走阻塞网络路径。
