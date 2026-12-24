# 数据源自适应加速优化实现计划

> **面向 AI 代理的工作者：** 按本计划的步骤逐项执行，每步先写失败测试再实现。禁止 commit / tag / push（用户硬规则），完成后仅 `./sync.sh` 同步本地 vault。

**目标：** 消除粘性通道命中时的冗余并发探测，并让首屏从「等 3.8MB 网络列表」改为「本地缓存即时渲染 + 后台静默刷新」，在不改变直连优先安全模型的前提下降低等待与带宽成本。

**架构：**
1. 传输层 `src/data/net/data-source-client.ts` 增加「分级 hedge 延迟（直连 1.5s / 代理 4s）+ 全局并发上限 2」，避免慢但可用的粘性通道 downloading 时拉起多个注定超时且无法取消的后台请求。
2. 视图层 `src/ui/view/view-data.ts` 抽出 `finalizeDataLoad` 统一在线成功 / 缓存先出 / 网络失败三条路径的数据后处理；`ensureDataLoaded` 改为有缓存先渲染、再按 6h 软 TTL 启动一次性后台刷新，无缓存时保留原有阻塞加载与错误态。

**技术栈：** TypeScript、Vitest、esbuild/Obsidian 插件构建；纯客户端，不新增依赖。

---

## 文件职责

| 文件 | 职责 |
|---|---|
| `src/data/net/data-source.ts` | 新增常量 `DIRECT_HEDGE_DELAY_MS`、`PROXY_HEDGE_DELAY_MS`、`MAX_CONCURRENT_REQUESTS` |
| `src/data/net/data-source-client.ts` | `createDataSourceClient` 按候选类型取 hedge 延迟，并限制在途请求数 ≤ `maxConcurrent` |
| `src/data/net/data-source-client.test.ts` | 回归：粘性慢下载不触发额外探测、并发上限生效、直连挂起仍快速 hedge |
| `src/ui/view/view-data.ts` | 抽出 `finalizeDataLoad`，`ensureDataLoaded` 实现缓存先出 + 后台静默刷新 |
| `src/ui/view/view-data.test.ts` | 回归：有缓存时立即渲染且后台刷新、后台刷新失败静默、6h 内不重复后台刷新、无缓存路径不变 |
| `docs/superpowers/specs/2026-12-24-adaptive-data-source-design.md` | 补充两项优化的决策与实测依据 |

---

## 任务 1：限制 hedge 并发与分级延迟

**文件：**
- 修改：`src/data/net/data-source.ts:45-55`
- 修改：`src/data/net/data-source-client.ts:37-50,101-105,228-278`
- 测试：`src/data/net/data-source-client.test.ts`

- [ ] **步骤 1：编写失败测试**

在 `src/data/net/data-source-client.test.ts` 的 `describe("createDataSourceClient")` 末尾追加：

```ts
	it("粘性通道慢下载期间不触发额外代理探测", async () => {
		let resolveGhgo: ((r: { status: number; text: string; json: unknown; headers: Record<string, string> }) => void) | undefined;
		const req = vi.fn(({ url }: HttpRequestOptions) => {
			if (url.startsWith("https://ghgo.de5.net/")) {
				return new Promise((r) => { resolveGhgo = r; });
			}
			return Promise.resolve(okResponse());
		});
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: Date.now() }),
			request: req,
			hedgeDelayMs: 50,
			proxyHedgeDelayMs: 300,
			timeoutMs: 1000,
		});
		const p = client.fetch(RAW);
		await new Promise((r) => setTimeout(r, 150));
		expect(req).toHaveBeenCalledTimes(1);
		resolveGhgo!(okResponse());
		await p;
		expect(req).toHaveBeenCalledTimes(1);
	});

	it("在途请求数受 maxConcurrent 限制，直连挂起仍按短延迟启动 hedge", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			try {
				if (url === RAW) await new Promise(() => {}); // 直连黑洞，永不返回
				await new Promise((r) => setTimeout(r, 200));
				return okResponse();
			} finally {
				inFlight--;
			}
		});
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			hedgeDelayMs: 40,
			proxyHedgeDelayMs: 60,
			maxConcurrent: 2,
			timeoutMs: 500,
		});
		await client.fetch(RAW);
		expect(maxInFlight).toBeLessThanOrEqual(2);
		expect(req.mock.calls.length).toBeGreaterThanOrEqual(2);
	});
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run src/data/net/data-source-client.test.ts`
预期：2 个新用例 FAIL（opts 类型/行为未实现，粘性用例出现多余请求）。

- [ ] **步骤 3：编写最少实现代码**

在 `src/data/net/data-source.ts:53` 附近追加：

```ts
/** 直连候选启动后的 hedge 延迟：直连被墙/挂起时尽快启动备用通道 */
export const DIRECT_HEDGE_DELAY_MS = 1500;
/** 代理/CDN 候选启动后的 hedge 延迟：3.8MB 列表经可用代理常需 2-4s，避免过早并发 */
export const PROXY_HEDGE_DELAY_MS = 4000;
/** 单请求最大在途并发数：Obsidian requestUrl 无 AbortSignal，已发请求无法取消，必须少发 */
export const MAX_CONCURRENT_REQUESTS = 2;
```

在 `src/data/net/data-source-client.ts` 的 `DataSourceClientOptions` 增加：

```ts
	/** 代理候选的错峰并发间隔（默认 PROXY_HEDGE_DELAY_MS，单测可调小） */
	proxyHedgeDelayMs?: number;
	/** 单请求最大在途并发数（默认 MAX_CONCURRENT_REQUESTS） */
	maxConcurrent?: number;
```

在 `createDataSourceClient` 开头：

```ts
	const directHedgeDelayMs = options.hedgeDelayMs ?? DIRECT_HEDGE_DELAY_MS;
	const proxyHedgeDelayMs = options.proxyHedgeDelayMs ?? PROXY_HEDGE_DELAY_MS;
	const maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_REQUESTS;
	const hedgeDelayFor = (source: DataSourceDescriptor) =>
		source.id === DIRECT_SOURCE.id ? directHedgeDelayMs : proxyHedgeDelayMs;
```

在 `fetch` 内：
- `scheduleHedge(delayMs: number)` 的定时器回调条件改为 `if (!settled && active > 0 && active < maxConcurrent) launchNext();`
- `launchNext` 中 `scheduleHedge()` 改为 `scheduleHedge(hedgeDelayFor(source));`
- catch 分支 `if (nextIndex < candidates.length) launchNext();` 改为 `if (nextIndex < candidates.length && active < maxConcurrent) launchNext();`
- `maybeFailAll` 保持原逻辑（当 `active === 0 && nextIndex >= candidates.length` 时才 reject）。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run src/data/net/data-source-client.test.ts src/data/net/data-source.test.ts`
预期：全部通过（含原有 14 个传输层用例）。

---

## 任务 2：抽出 `finalizeDataLoad` 统一数据后处理

**文件：**
- 修改：`src/ui/view/view-data.ts:143-449`

- [ ] **步骤 1：调整代码（纯等价重构，先跑现有测试锁定行为）**

新增模块级常量与 WeakSet：

```ts
/** 缓存先出时的后台刷新门槛：6h 内的缓存视为足够新鲜，避免每次重启重复拉 3.8MB */
export const BACKGROUND_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;
const backgroundRefreshing = new WeakSet<ViewContext>();
```

新增 helper（从 `ensureDataLoaded` 现有在线/离线两条路径合并而来，签名与行为如下）：

```ts
interface FinalizeDataOptions {
	/** 是否来自刚拉取的最新网络数据（决定 reportNewPluginDelta / lastListFetchAt / embedding 预建） */
	fresh: boolean;
	progressHint: HTMLElement | null;
	/** 失败兜底缓存时的 Notice 文案；缓存先出时为 undefined（静默） */
	cacheNotice?: string;
	/** 是否在末尾触发 stats 刷新（后台刷新时 false，避免重复拉 3.5MB stats） */
	fireStatsRefresh?: boolean;
}

async function finalizeDataLoad(
	ctx: ViewContext,
	data: PluginInfo[],
	opts: FinalizeDataOptions
): Promise<void> { ... }
```

`finalizeDataLoad` 依次执行（保持现有顺序与超时安全阀）：
1. `ctx.plugins = data`、`ctx.buildAuthorFacet()`；`if (opts.fresh)` 时 `ctx.plugin.scheduleIndexRefresh("列表更新")`、`ctx.lastListFetchAt = Date.now()`、`ctx.savePluginListCache(data)`（fire-and-forget）。
2. `ctx.applyAIConfig()`；若有 `opts.cacheNotice` 则 `new Notice(opts.cacheNotice)`；设置 `progressHint` 文案（`opts.fresh ? ctx.t("loading.translating") : "（使用本地缓存）"`）。
3. `tmApprovedReady` 等待（15s 安全阀 + 200ms 最小可见时长，100ms 轮询 `updateTMProgressHint`）。
4. `computeCoverage` + `recordCoverage` + `saveTranslatorData`；`cachedStats` 最多等 300ms，缺失则 `loadStatsCache()`；`mergeStatsFromCache()`、`snapshotInstalled()`。
5. `loadDeviceTranslations?.(data)`、`mergeOffline(data)`、`saveTranslatorData()`；`if (opts.fresh)` 时 `reportNewPluginDelta(data, ctx.translatedResults)` 并再次 `saveTranslatorData()`。
6. 统计区渲染（插件数 + 词典数，仅 `opts.fresh` 时渲染，与现有在线路径一致）。
7. `ctx.dataLoaded = true`；`if (opts.fresh)` 时 `ctx.lastListFetchAt = Date.now()`、本地 embedding 预建与预热、`updateRefreshTooltip()`。
8. `ctx.buildSearchIndex()`、`ctx.renderAuthorFacet()`、`ctx.updateFacetVisibility()`。
9. `progressHint` 设为 `ctx.t("loading.rendering")`、`await requestAnimationFrame`、`ctx.scheduleRender()`。
10. `if (opts.fireStatsRefresh !== false)` 时 `void ctx.fetchStatsAndMerge().then(() => ctx.scheduleRender())`。

将 `ensureDataLoaded` 的在线路径末尾与失败兜底路径改为调用 `finalizeDataLoad`（失败兜底的 `cacheNotice` 保持现有「已使用本地缓存列表…」文案，`fresh: false`）。

- [ ] **步骤 2：运行测试验证等价重构**

运行：`npx vitest run src/ui/view/view-data.test.ts`
预期：61 个用例全部通过，行为不变。

---

## 任务 3：首屏 stale-while-revalidate + 后台静默刷新

**文件：**
- 修改：`src/ui/view/view-data.ts:143-200`
- 测试：`src/ui/view/view-data.test.ts`

- [ ] **步骤 1：编写失败测试**

在 `view-data.test.ts` 的 `ensureDataLoaded` describe 块末尾追加：

```ts
	it("有本地缓存：先渲染缓存，不再阻塞等待 fetchPlugins，并启动后台刷新", async () => {
		const cached = [plugin("cached")];
		let resolveFetch: ((v: ReturnType<typeof plugin>[]) => void) | undefined;
		const fetchPlugins = vi.fn(() => new Promise<ReturnType<typeof plugin>[]>((r) => { resolveFetch = r; }));
		const { ctx } = makeLoadCtx({
			lastListFetchAt: Date.now() - 24 * 3600 * 1000,
			fetchPlugins,
			tryLoadCachedPluginList: vi.fn(async () => cached),
		});

		const ok = await finish(ensureDataLoaded(ctx));

		expect(ok).toBe(true);
		expect((ctx.plugins as unknown[])[0].id).toBe("cached");
		expect(ctx.dataLoaded).toBe(true);
		expect(ctx.scheduleRender).toHaveBeenCalled();
		expect(fetchPlugins).toHaveBeenCalledTimes(1); // 后台刷新已发起
		resolveFetch!([plugin("fresh")]);
		await vi.advanceTimersByTimeAsync(2000);
		expect((ctx.plugins as unknown[])[0].id).toBe("fresh");
		expect(ctx.savePluginListCache).toHaveBeenCalled();
	});

	it("6h 内缓存足够新鲜：不发起后台刷新", async () => {
		const cached = [plugin("cached")];
		const { ctx } = makeLoadCtx({
			lastListFetchAt: Date.now() - 60 * 60 * 1000,
			tryLoadCachedPluginList: vi.fn(async () => cached),
		});
		await finish(ensureDataLoaded(ctx));
		expect(ctx.fetchPlugins).not.toHaveBeenCalled();
	});

	it("后台刷新失败时保持缓存列表，不返回 false、不渲染错误态", async () => {
		const cached = [plugin("cached")];
		const { ctx } = makeLoadCtx({
			lastListFetchAt: 0,
			fetchPlugins: vi.fn(async () => { throw new Error("offline"); }),
			tryLoadCachedPluginList: vi.fn(async () => cached),
			scrollCardLayer: document.createElement("div"),
		});
		await expect(finish(ensureDataLoaded(ctx))).resolves.toBe(true);
		await vi.advanceTimersByTimeAsync(1000);
		expect(ctx.dataLoaded).toBe(true);
		expect(ctx.scrollCardLayer!.querySelector(".pt-error")).toBeNull();
	});
```

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run src/ui/view/view-data.test.ts`
预期：第一个新用例 FAIL（`fetchPlugins` 在首屏就被 await，无法先渲染缓存）。

- [ ] **步骤 3：实现缓存先出与后台刷新**

在 `view-data.ts` 新增：

```ts
function startBackgroundListRefresh(ctx: ViewContext): void {
	if (backgroundRefreshing.has(ctx) || ctx.dataLoading) return;
	backgroundRefreshing.add(ctx);
	const run = async () => {
		const fresh = await ctx.fetchPlugins();
		if (!fresh.length) return;
		void ctx.savePluginListCache(fresh);
		if (ctx.dataLoading) return; // 用户正在主动刷新，避免竞态覆盖
		await finalizeDataLoad(ctx, fresh, { fresh: true, progressHint: null, fireStatsRefresh: false });
	};
	void run()
		.catch((e: unknown) => logger.warn("[Chinese Plugin Market] 后台刷新列表失败，继续使用本地缓存：", e))
		.finally(() => backgroundRefreshing.delete(ctx));
}
```

在 `ensureDataLoaded` 的 `try` 开头（`ctx.showLoadingState` 之后）插入：

```ts
	// 缓存先出（stale-while-revalidate）：本地已有列表时毫秒级渲染，
	// 后台仅在缓存超过软 TTL 时静默刷新；无缓存才阻塞等网络。
	const cachedList = await ctx.tryLoadCachedPluginList();
	if (cachedList && cachedList.length > 0) {
		await finalizeDataLoad(ctx, cachedList, {
			fresh: false,
			progressHint,
		});
		const staleAt = ctx.lastListFetchAt;
		if (staleAt <= 0 || isListStale(staleAt, Date.now(), BACKGROUND_REFRESH_TTL_MS)) {
			startBackgroundListRefresh(ctx);
		}
		return true;
	}
```

原在线路径调用 `finalizeDataLoad(ctx, data, { fresh: true, progressHint })`；原 `catch` 兜底调用 `finalizeDataLoad(ctx, cachedData, { fresh: false, progressHint, cacheNotice })`，错误态分支保持原样。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run src/ui/view/view-data.test.ts`
预期：全部通过（含 3 个新用例）。

---

## 任务 4：全量验证与同步

- [ ] **步骤 1：全量测试与门禁**

```bash
npx vitest run
npx tsc --noEmit -skipLibCheck
npm run build
npm run check:architecture
```

预期：全部通过；架构检查 `判决：✅ PASS`。

- [ ] **步骤 2：真实网络实测（无梯子）**

复用 `createDataSourceClient` + 模拟 Obsidian `net::ERR_CONNECTION_REFUSED`，确认粘性 `ghgo` 拉取 3.8MB 列表期间 `request` 仅调用 1 次（无后台代理探测）。

- [ ] **步骤 3：同步本地 vault**

```bash
./sync.sh
```

预期：同步完成，vault 的 `main.js` 包含 `BACKGROUND_REFRESH_TTL_MS` 相关逻辑；不 commit / tag / push。

- [ ] **步骤 4：更新设计规格**

在 `docs/superpowers/specs/2026-12-24-adaptive-data-source-design.md` 追加本次两项优化的决策说明与实测数据。
