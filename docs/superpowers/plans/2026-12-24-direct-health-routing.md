# 直连健康度与半开恢复实现计划

> **面向 AI 代理的工作者：** 按步骤先写失败测试再实现；禁止 commit / tag / push（用户硬规则），完成后仅 `./sync.sh` 同步本地 vault。详细设计见 `docs/superpowers/specs/2026-12-24-direct-health-routing.md`。

**目标：** 让「开了梯子但质量不稳定」的用户在抖动时短暂加速、稳定后尽快回到直连，且安装 `main.js` 尽量不经第三方。

**架构：** 纯逻辑层 `src/data/net/data-source.ts` 增加三态所需常量、候选过滤与错误分类；传输层 `src/data/net/data-source-client.ts` 用 hedge 竞速结果做软/硬分级降权、搭车式半开探测、全失败退避与安装前直连重试；不新增 settings 字段与后台探针。

**技术栈：** TypeScript、Vitest；零新依赖。

---

## 文件职责

| 文件 | 职责 |
|---|---|
| `src/data/net/data-source.ts` | 状态字段 `directProbeAfter` / `allFailUntil`、分级常量、`candidatesFor` 半开与退避规则、`isFailoverableError` 补 407 |
| `src/data/net/data-source.test.ts` | 纯逻辑回归：半开候选、退避截断、407 |
| `src/data/net/data-source-client.ts` | 软/硬降权、半开探测结果处理、全失败退避、安装前直连重试 |
| `src/data/net/data-source-client.test.ts` | 传输层回归：慢败降权、硬失败升级、回切提示、全失败退避、安装保守重试 |
| `src/app/settings-tab.ts` / `src/shared/i18n.ts` | 可选文案补充：说明「始终直连」适合不愿安装文件经第三方的用户 |

---

## 任务 1：纯逻辑层三态常量与候选规则

**文件：**
- 修改：`src/data/net/data-source.ts:31-54,183-219,222-229`
- 测试：`src/data/net/data-source.test.ts`

- [ ] **步骤 1：编写失败测试**

在 `src/data/net/data-source.test.ts` 的 `candidatesFor` describe 块追加：

```ts
	it("直连被降权时：默认跳过，到达 directProbeAfter 后作为半开探测候选纳入", () => {
		const now = NOW;
		const demoted = { github: now + DEMOTE_TTL_MS };
		expect(candidatesFor("source-tree", state({ demoted, stickyId: "ghgo", stickyAt: now }), now)
			.map((s) => s.id).includes("github")).toBe(false);
		const probing = candidatesFor(
			"source-tree",
			state({ demoted, stickyId: "ghgo", stickyAt: now, directProbeAfter: now }),
			now
		).map((s) => s.id);
		expect(probing[0]).toBe("github");
		expect(probing[1]).toBe("ghgo");
	});

	it("全失败退避期内候选截断为前 2 个", () => {
		const now = NOW;
		const all = candidatesFor("source-tree", state({ stickyId: "ghgo", stickyAt: now }), now);
		const backed = candidatesFor(
			"source-tree",
			state({ stickyId: "ghgo", stickyAt: now, allFailUntil: now + 60_000 }),
			now
		);
		expect(backed.map((s) => s.id)).toEqual(all.slice(0, 2).map((s) => s.id));
	});
```

在 `isFailoverableError` describe 的网络受限数组追加 `"407 Proxy Authentication Required"`。

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run src/data/net/data-source.test.ts`
预期：2 个新用例 + 407 断言 FAIL。

- [ ] **步骤 3：实现纯逻辑**

在 `DataSourceRuntimeState` 增加：

```ts
	/** 下次允许把直连纳入候选的时间戳（半开探测门槛） */
	directProbeAfter?: number;
	/** 全通道失败后的退避截止时间 */
	allFailUntil?: number;
```

在常量区增加：

```ts
/** 慢败（hedge 中输给加速通道）后的软降权时长 */
export const SOFT_DEMOTE_MS = 5 * 60 * 1000;
/** 直连硬失败后的基础降权时长（连续失败按 10/20/30min 升级） */
export const HARD_DEMOTE_MS = 10 * 60 * 1000;
/** 软/硬降权后的半开探测间隔 */
export const PROBE_INTERVAL_MS: Record<"soft" | "hard", number> = { soft: 3 * 60 * 1000, hard: 5 * 60 * 1000 };
/** 全通道失败后的退避时长与候选上限 */
export const ALL_FAIL_BACKOFF_MS = 60 * 1000;
export const MAX_CANDIDATES_DURING_BACKOFF = 2;
/** 安装资产在直连曾成功过时的一次额外直连重试超时 */
export const INSTALL_DIRECT_RETRY_TIMEOUT_MS = 6000;
```

在 `candidatesFor`（`auto` 分支末尾 `return out;` 之前）插入：

```ts
	// 全通道刚失败过：短时间内只试最可能成功的少数候选，避免遍历全部死站
	if (typeof state.allFailUntil === "number" && now < state.allFailUntil) {
		return out.slice(0, MAX_CANDIDATES_DURING_BACKOFF);
	}
```

并在 `supports` 内对直连放开半开探测：

```ts
	const supports = (s: DataSourceDescriptor) =>
		(!capability || s.capabilities.includes(capability)) &&
		(state.mode !== "auto" ||
			!isDemoted(s.id, state.demoted, now) ||
			(s.id === DIRECT_SOURCE.id && typeof state.directProbeAfter === "number" && now >= state.directProbeAfter)) &&
		(s.kind !== "custom" || Boolean((state.customBase ?? "").trim()));
```

在 `auto` 分支中把半开探测放在最前主动试探（否则粘性通道每次立即成功会导致永不回探）：

```ts
	const halfOpenProbe =
		typeof state.directProbeAfter === "number" &&
		now >= state.directProbeAfter &&
		isDemoted(DIRECT_SOURCE.id, state.demoted, now);
	if (halfOpenProbe) add(DIRECT_SOURCE);
	if (state.stickyId && typeof state.stickyAt === "number" && now - state.stickyAt < STICKY_TTL_MS) {
		add(getSourceById(state.stickyId));
	}
	if (!halfOpenProbe) add(DIRECT_SOURCE);
```

在 `isFailoverableError` 正则中补 `|\b407\b`。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run src/data/net/data-source.test.ts`
预期：全部通过（含既有 22+ 用例）。

---

## 任务 2：传输层软/硬降权与半开探测

**文件：**
- 修改：`src/data/net/data-source-client.ts:101-290`
- 测试：`src/data/net/data-source-client.test.ts`

- [ ] **步骤 1：编写失败测试**

在 `src/data/net/data-source-client.test.ts` 追加：

```ts
	it("hedge 慢败：加速通道抢先后直连被软降权 5min，后续请求跳过直连", async () => {
		let inFlightDirect: (() => void) | undefined;
		const req = vi.fn(({ url }: HttpRequestOptions) => {
			if (url === RAW) return new Promise<HttpResponse>((r) => { inFlightDirect = () => r(okResponse()); });
			return Promise.resolve(okResponse());
		});
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			hedgeDelayMs: 30,
			proxyHedgeDelayMs: 1000,
			timeoutMs: 500,
		});
		await client.fetch(RAW);
		inFlightDirect!();
		expect(client.getState().demoted?.github).toBeGreaterThan(Date.now());
		req.mockClear();
		await client.fetch(RAW);
		expect(req.mock.calls.some((c) => c[0].url === RAW)).toBe(false);
	});

	it("直连硬失败后按半开窗口探测，成功后回切直连并提示恢复", async () => {
		let t = Date.now();
		let directOk = false;
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RAW && !directOk) throw new Error("net::ERR_CONNECTION_REFUSED");
			return okResponse();
		});
		const onNotice = vi.fn();
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: t }),
			request: req,
			onNotice,
			timeoutMs: 50,
			now: () => t,
		});
		await client.fetch(RAW);
		expect(client.getState().stickyId).toBe("ghgo");
		expect(client.getState().directProbeAfter).toBeGreaterThan(t);
		directOk = true;
		t += 6 * 60 * 1000; // 超过 5min 硬降权与半开间隔
		await client.fetch(RAW);
		expect(client.getState().stickyId).toBeUndefined();
		expect(onNotice.mock.calls.some(([m]) => String(m).includes("恢复 GitHub 直连"))).toBe(true);
	});
```

> `DataSourceClientOptions.now` 已存在（`:49`），无需新增；用注入时钟推进时间即可确定性验证半开窗口。

- [ ] **步骤 2：运行测试验证失败**

运行：`npx vitest run src/data/net/data-source-client.test.ts`
预期：新用例 FAIL（尚无软降权与半开逻辑）。

- [ ] **步骤 3：实现传输层**

在 `createDataSourceClient` 内新增：

```ts
	let directSucceededThisSession = false;
	let consecutiveHardFailures = 0;

	const demoteFor = (id: string, ms: number) => {
		const until = now() + ms;
		const prev = state.demoted?.[id] ?? 0;
		state.demoted = { ...state.demoted, [id]: Math.max(prev, until) };
		emitState();
	};

	const demoteDirect = (kind: "soft" | "hard") => {
		if (kind === "hard") {
			consecutiveHardFailures = Math.min(consecutiveHardFailures + 1, 3);
			demoteFor(DIRECT_SOURCE.id, HARD_DEMOTE_MS * consecutiveHardFailures);
			state.directProbeAfter = now() + PROBE_INTERVAL_MS.hard;
		} else {
			demoteFor(DIRECT_SOURCE.id, SOFT_DEMOTE_MS);
			state.directProbeAfter = now() + PROBE_INTERVAL_MS.soft;
		}
		emitState();
	};

	const restoreDirect = () => {
		consecutiveHardFailures = 0;
		directSucceededThisSession = true;
		const demoted = { ...state.demoted };
		delete demoted.github;
		state.demoted = demoted;
		delete state.directProbeAfter;
		delete state.allFailUntil;
	};
```

在 `fetch()` 内新增 `let directInFlight = 0;`，启动直连候选前 `directInFlight++`、该候选 settle 时 `directInFlight--`。

在 `recordSuccess`：
- 直连成功分支调用 `restoreDirect()` 后再执行原有「清粘性 + 提示已恢复 GitHub 直连」；
- 第三方成功分支：若 `directInFlight > 0`，调用 `demoteDirect("soft")`（慢败判定：直连仍在途却被加速通道抢先）。

在 catch 分支：
- 仅当 `source.id === DIRECT_SOURCE.id` 且 `isFailoverableError(e)` 时调用 `demoteDirect("hard")`；其余候选仍调用原有 `demote(source.id)`。

在 `maybeFailAll`：清空 `state.demoted` 与 `state.directProbeAfter`，设置 `state.allFailUntil = now() + ALL_FAIL_BACKOFF_MS` 并 `emitState()`；**保留** `stickyId`（退避期内只试前 2 个候选，避免全量遍历死站）。

在 `resetProbe` / `setMode` / `setCustomBase`：清除 `directProbeAfter`、`allFailUntil`，并重置 `directSucceededThisSession = false`、`consecutiveHardFailures = 0`。

安装资产保守重试：在 `fetch()` 的候选循环启动前插入：

```ts
			if (
				state.mode === "auto" &&
				directSucceededThisSession &&
				isExecutableAssetUrl(canonicalUrl) &&
				!state.stickyId
			) {
				try {
					const response = await withTimeout(request({ ...opts, url: canonicalUrl }), INSTALL_DIRECT_RETRY_TIMEOUT_MS);
					if (response.status >= 200 && response.status < 300 && (!validate || validate(response))) {
						restoreDirect();
						return { response, source: DIRECT_SOURCE, url: canonicalUrl, switched: false };
					}
				} catch { /* 直连重试未成功，继续常规候选链 */ }
			}
```

> 注意：安装前重试仅在直连曾成功且当前不在粘性加速态时执行，避免无梯子用户每次安装多等 6s；若当前已有粘性加速态，说明直连持续不可用，直接走粘性通道并提示第三方转发。此外 `state.directProbeAfter` 到达后半开探测会把直连纳入候选链，安装前重试不应与之重复发起，需加条件 `!(typeof state.directProbeAfter === "number" && now() >= state.directProbeAfter)`。

- [ ] **步骤 4：运行测试验证通过**

运行：`npx vitest run src/data/net/data-source-client.test.ts src/data/net/data-source.test.ts`
预期：全部通过。

---

## 任务 3：全量验证、真实抖动模拟与同步

- [ ] **步骤 1：门禁**

```bash
npx vitest run
npx tsc --noEmit -skipLibCheck
npm run build
npm run check:architecture
```

预期：全绿，`判决：✅ PASS`。

- [ ] **步骤 2：真实网络抖动模拟**

用 esbuild 打包临时脚本（放 `/tmp`，不入库），注入 `HttpClient` 模拟三种梯子状态：
1. 直连偶发 `net::ERR_CONNECTION_REFUSED` → 验证切 `ghgo`、降权、半开窗到期后回切；
2. 直连大文件延迟 8s → 验证加速通道 hedge 抢先、直连软降权 5min、下一次请求不再等待；
3. 全部通道离线 → 验证 60s 退避内候选数 ≤2。

- [ ] **步骤 3：同步 vault**

```bash
./sync.sh
```

预期：同步完成，产物包含新增状态提示文案；不 commit / tag / push。

---

## 自检清单

- 规格中「慢败」「硬失败升级」「半开探测」「全失败退避」「安装保守重试」均有对应任务与测试。
- 常量名、状态字段名在任务 1 定义并在任务 2 使用完全一致：`directProbeAfter`、`allFailUntil`、`SOFT_DEMOTE_MS`、`HARD_DEMOTE_MS`、`PROBE_INTERVAL_MS`、`ALL_FAIL_BACKOFF_MS`、`MAX_CANDIDATES_DURING_BACKOFF`、`INSTALL_DIRECT_RETRY_TIMEOUT_MS`。
- 不修改 `settings` 类型与 `data.json` 持久化字段，不新增后台定时探针。
