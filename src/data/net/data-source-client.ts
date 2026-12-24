/**
 * 自适应数据源传输层：基于 HttpClient 端口，直连优先、失败按能力降级、命中即记忆。
 *
 * - 所有入参是规范 GitHub URL，由通道映射为实际请求地址；
 * - 仅网络类错误触发降级，404 / 解析错等直接抛出；
 * - 命中第三方加速通道时粘性记忆 24h，并在必要时提示安装资产经第三方转发；
 * - 不依赖 "obsidian"，可直接注入 mock HttpClient 单测。
 */

import { netRequest, type NetRequestOptions, type NetResponse } from "@data/net/net";
import {
	ALL_FAIL_BACKOFF_MS,
	INSTALL_DIRECT_RETRY_TIMEOUT_MS,
	DEMOTE_TTL_MS,
	DIRECT_HEDGE_DELAY_MS,
	DIRECT_SOURCE,
	HARD_DEMOTE_MS,
	MAX_CONCURRENT_REQUESTS,
	PROBE_INTERVAL_MS,
	PROXY_HEDGE_DELAY_MS,
	SOFT_DEMOTE_MS,
	STICKY_TTL_MS,
	budgetForUrl,
	candidatesFor,
	capabilityOf,
	isExecutableAssetUrl,
	isFailoverableError,
	mapCanonicalUrl,
	timeoutForUrl,
	type DataSourceDescriptor,
	type DataSourceMode,
	type DataSourceRuntimeState,
} from "@data/net/data-source";
import { logger } from "@shared/logger";

export interface FetchViaDataSourcesResult {
	response: NetResponse;
	source: DataSourceDescriptor;
	/** 实际请求的地址 */
	url: string;
	/** 本次是否由直连切到第三方加速通道 */
	switched: boolean;
}

export interface DataSourceClientOptions {
	initialState: DataSourceRuntimeState;
	/** 状态变化时回调（宿主据此持久化 activeSourceId / activeSourceAt） */
	onStateChange?: (state: DataSourceRuntimeState) => void;
	/** 轻量通知（切源提示 / 安装资产第三方转发提示） */
	onNotice?: (message: string) => void;
	/** 注入请求实现（默认 netRequest） */
	request?: (opts: NetRequestOptions) => Promise<NetResponse>;
	/** 显式覆盖单次超时（不传则按 URL 能力取默认值） */
	timeoutMs?: number;
	/** 直连候选的错峰并发间隔（默认 DIRECT_HEDGE_DELAY_MS，单测可调小） */
	hedgeDelayMs?: number;
	/** 代理/CDN 候选的错峰并发间隔（默认 PROXY_HEDGE_DELAY_MS，单测可调小） */
	proxyHedgeDelayMs?: number;
	/** 单请求最大在途并发数（默认 MAX_CONCURRENT_REQUESTS） */
	maxConcurrent?: number;
	/** 单次请求总时长预算（默认按 URL 负载取 15s / 35s） */
	totalBudgetMs?: number;
	now?: () => number;
}

export interface DataSourceClient {
	getState(): DataSourceRuntimeState;
	setMode(mode: DataSourceMode): void;
	setCustomBase(base: string): void;
	/** 清除粘性通道与临时降权，下次请求重新从直连探测 */
	resetProbe(): void;
	/** 供绕过 HttpClient 直下资产的路径（如 Node https）复用第三方转发提示 */
	reportProxyAsset(sourceLabel: string): void;
	fetch(
		canonicalUrl: string,
		opts?: Omit<NetRequestOptions, "url">,
		validate?: (response: NetResponse) => boolean
	): Promise<FetchViaDataSourcesResult>;
}

/** 宿主装配期注入的活动客户端（未装配时使用默认 auto 客户端，便于单测） */
let activeClient: DataSourceClient = createDataSourceClient({ initialState: { mode: "auto" } });

export function setDataSourceClient(client: DataSourceClient): void {
	activeClient = client;
}

export function getDataSourceClient(): DataSourceClient {
	return activeClient;
}

export function resetDataSourceClient(): void {
	activeClient = createDataSourceClient({ initialState: { mode: "auto" } });
}

/** 经自适应数据源请求规范 GitHub URL */
export function fetchCanonical(
	canonicalUrl: string,
	opts?: Omit<NetRequestOptions, "url">,
	validate?: (response: NetResponse) => boolean
): Promise<FetchViaDataSourcesResult> {
	return activeClient.fetch(canonicalUrl, opts, validate);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: number | undefined;
	return Promise.race([
		promise.finally(() => { if (timer) window.clearTimeout(timer); }),
		new Promise<never>((_, reject) => {
			timer = window.setTimeout(() => reject(new Error("timeout")), ms);
		}),
	]);
}

export function createDataSourceClient(options: DataSourceClientOptions): DataSourceClient {
	const now = options.now ?? Date.now;
	const request = options.request ?? netRequest;
	const directHedgeDelayMs = options.hedgeDelayMs ?? DIRECT_HEDGE_DELAY_MS;
	const proxyHedgeDelayMs = options.proxyHedgeDelayMs ?? PROXY_HEDGE_DELAY_MS;
	const maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_REQUESTS;
	const hedgeDelayFor = (source: DataSourceDescriptor) =>
		source.id === DIRECT_SOURCE.id ? directHedgeDelayMs : proxyHedgeDelayMs;
	let state: DataSourceRuntimeState = { ...options.initialState, demoted: { ...options.initialState.demoted } };
	let warnedExecutableProxy = false;
	let warnedSwitch: string | undefined;
	let directSucceededThisSession = false;
	let consecutiveHardFailures = 0;

	const emitState = () => options.onStateChange?.({ ...state, demoted: { ...state.demoted } });

	const setSticky = (source: DataSourceDescriptor | undefined) => {
		const id = source?.id;
		const at = source ? now() : undefined;
		if (state.stickyId === id && (!at || state.stickyAt === at)) return;
		state.stickyId = id;
		state.stickyAt = id ? at : undefined;
		emitState();
	};

	const demote = (id: string) => {
		state.demoted = { ...state.demoted, [id]: now() + DEMOTE_TTL_MS };
		emitState();
	};

	/** 只延长降权，不缩短已有更长降权 */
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

	/** 直连恢复：清除降权、半开门槛、全失败退避与连续失败计数 */
	const restoreDirect = () => {
		consecutiveHardFailures = 0;
		directSucceededThisSession = true;
		const demoted = { ...state.demoted };
		delete demoted.github;
		state.demoted = demoted;
		delete state.directProbeAfter;
		delete state.allFailUntil;
		emitState();
	};

	const clearHealthState = () => {
		state.demoted = {};
		delete state.directProbeAfter;
		delete state.allFailUntil;
		directSucceededThisSession = false;
		consecutiveHardFailures = 0;
	};

	const reportProxyAsset = (sourceLabel?: string) => {
		if (warnedExecutableProxy) return;
		warnedExecutableProxy = true;
		options.onNotice?.(
			sourceLabel
				? `安装文件经过第三方加速通道（${sourceLabel}）转发，请留意来源`
				: "安装文件经过第三方加速通道转发，请留意来源"
		);
	};

	return {
		getState: () => ({ ...state, demoted: { ...state.demoted } }),

		setMode(mode) {
			state.mode = mode;
			// 用户显式切换模式时清除粘性，避免上一次自动选路干扰新选择
			if (state.stickyId) setSticky(undefined);
			clearHealthState();
			emitState();
		},

		setCustomBase(base) {
			state.customBase = base.trim();
			if (state.stickyId === "custom") setSticky(undefined);
			clearHealthState();
			emitState();
		},

		resetProbe() {
			clearHealthState();
			setSticky(undefined);
			warnedSwitch = undefined;
			warnedExecutableProxy = false;
			emitState();
		},

		reportProxyAsset: reportProxyAsset,

		async fetch(canonicalUrl, opts = {}, validate) {
			const capability = capabilityOf(canonicalUrl);
			// 非 GitHub 规范 URL 不参与代理：仅直连原样请求，避免对同一地址反复降级重试
			const candidates = capability
				? candidatesFor(capability, state, now())
				: [{ ...DIRECT_SOURCE }];
			const timeoutMs = options.timeoutMs ?? timeoutForUrl(canonicalUrl, capability);
			const budgetMs = options.totalBudgetMs ?? budgetForUrl(canonicalUrl);
			const deadline = now() + budgetMs;

			// 安装资产保守重试：本会话曾直连成功、当前不在粘性加速态且未到半开窗口时，
			// 给直连一次短超时机会，避免一次抖动就把 main.js / styles.css 交给第三方代理。
			if (
				state.mode === "auto" &&
				directSucceededThisSession &&
				isExecutableAssetUrl(canonicalUrl) &&
				!state.stickyId &&
				!(typeof state.directProbeAfter === "number" && now() >= state.directProbeAfter)
			) {
				try {
					const response = await withTimeout(
						request({ ...opts, url: canonicalUrl }),
						Math.min(INSTALL_DIRECT_RETRY_TIMEOUT_MS, Math.max(1, deadline - now()))
					);
					if (response.status >= 200 && response.status < 300 && (!validate || validate(response))) {
						restoreDirect();
						return { response, source: DIRECT_SOURCE, url: canonicalUrl, switched: false };
					}
				} catch { /* 直连重试未成功，继续常规候选链 */ }
			}

			return new Promise<FetchViaDataSourcesResult>((resolve, reject) => {
				let settled = false;
				let nextIndex = 0;
				let active = 0;
				let directInFlight = 0;
				let lastErr: unknown;
				const timers = new Set<number>();

				const cleanup = () => {
					for (const t of timers) window.clearTimeout(t);
					timers.clear();
				};
				const finishReject = (err: unknown) => {
					if (settled) return;
					settled = true;
					cleanup();
					// 统一用 Error 拒绝：调用方按 message 做错误分类，非 Error 值（字符串/对象）会丢失堆栈
					reject(err instanceof Error ? err : new Error(String(err)));
				};
				const finishResolve = (res: FetchViaDataSourcesResult) => {
					if (settled) return;
					settled = true;
					cleanup();
					resolve(res);
				};

				const recordSuccess = (
					source: DataSourceDescriptor,
					response: NetResponse,
					url: string
				): FetchViaDataSourcesResult => {
					const switched = source.thirdParty && source.id !== "github";
					if (switched) {
						if (state.stickyId !== source.id || !state.stickyAt || now() - state.stickyAt >= STICKY_TTL_MS) {
							setSticky(source);
							if (warnedSwitch !== source.id) {
								warnedSwitch = source.id;
								options.onNotice?.(`已自动切换至 ${source.label} 数据源`);
							}
						}
						// 慢败：直连仍在途却被加速通道抢先，软降权 5min，避免下个请求再等慢梯子
						if (directInFlight > 0) demoteDirect("soft");
						if (isExecutableAssetUrl(canonicalUrl)) reportProxyAsset(source.label);
					} else {
						restoreDirect();
						if (state.stickyId) {
							// 直连已恢复：清除粘性，后续请求回到直连优先
							setSticky(undefined);
							warnedSwitch = undefined;
							options.onNotice?.("已恢复 GitHub 直连");
						}
					}
					return { response, source, url, switched };
				};

				const maybeFailAll = () => {
					if (settled || active > 0 || nextIndex < candidates.length) return;
					// 全部失败：清空单通道降权与半开门槛，仅做 60s 短退避（期间只试前 2 个候选）
					state.demoted = {};
					delete state.directProbeAfter;
					state.allFailUntil = now() + ALL_FAIL_BACKOFF_MS;
					emitState();
					finishReject(lastErr ?? new Error("无可用数据源"));
				};

				// 错峰并发探测：启动候选后预约 hedge 定时器，若 hedgeDelayMs 后仍未落定且还有候选，
				// 并行启动下一个。既避免主通道被墙/挂起时白等完整超时，又不掐死慢但可用的下载。
				const scheduleHedge = (delayMs: number) => {
					const timer = window.setTimeout(() => {
						timers.delete(timer);
						if (!settled && active > 0 && active < maxConcurrent && now() < deadline) launchNext();
					}, delayMs);
					timers.add(timer);
				};

				const launchNext = () => {
					if (settled) return;
					while (nextIndex < candidates.length) {
						const source = candidates[nextIndex++];
						const url = mapCanonicalUrl(canonicalUrl, source, state.customBase);
						if (!url) continue;
					active++;
					if (source.id === DIRECT_SOURCE.id) directInFlight++;
						scheduleHedge(hedgeDelayFor(source));
						void (async () => {
							try {
								const response = await withTimeout(
									request({ ...opts, url }),
									Math.min(timeoutMs, Math.max(1, deadline - now()))
								);
								if (response.status < 200 || response.status >= 300) {
									throw new Error(`HTTP ${response.status}`);
								}
								if (validate && !validate(response)) {
									throw new Error("数据源返回内容无效");
								}
								active--;
								if (source.id === DIRECT_SOURCE.id) directInFlight--;
								if (settled) return;
								finishResolve(recordSuccess(source, response, url));
							} catch (e: unknown) {
								active--;
								if (source.id === DIRECT_SOURCE.id) directInFlight--;
								logger.debug(`[DataSource] ${source.label} 请求失败：`, e);
							lastErr = e;
							if (settled) return;
							// 总预算已到：立即给出错误，不再启动新候选或等待其它挂起请求
							if (now() >= deadline) {
								finishReject(e);
								return;
							}
							// 内容校验失败不代表通道本身挂了，同样尝试下一个候选
								const failoverable =
									isFailoverableError(e) || Boolean(validate && /内容无效/.test(String(e)));
								if (!failoverable) {
									finishReject(e);
									return;
								}
								if (source.id === DIRECT_SOURCE.id && isFailoverableError(e)) demoteDirect("hard");
								else demote(source.id);
								if (nextIndex < candidates.length && active < maxConcurrent && now() < deadline) launchNext();
								else maybeFailAll();
							}
						})();
						return;
					}
					maybeFailAll();
				};

				launchNext();
			});
		},
	};
}
