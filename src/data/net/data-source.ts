/**
 * 自适应数据源：规范 URL 能力分派 + 候选通道选路（纯函数，零依赖）。
 *
 * 设计要点：
 * - 业务代码一律构造规范 GitHub URL，通道映射集中在此；
 * - 按能力过滤候选：api 永不代理，release 资产不走仅源码树的 CDN；
 * - 默认直连，仅网络类错误触发降级，命中加速通道后粘性记忆 24h；
 * - 公共代理属于第三方转发，下载可执行资产前需显式提示并校验响应。
 */

export type Capability = "source-tree" | "release" | "api";
export type DataSourceMode = "auto" | "direct" | "custom";
export type SourceKind = "direct" | "full-proxy" | "cdn" | "custom";

export interface DataSourceDescriptor {
	id: string;
	/** 设置页/提示中展示的名称 */
	label: string;
	kind: SourceKind;
	capabilities: Capability[];
	/** 是否第三方转发（涉及安装资产时需显式提示） */
	thirdParty: boolean;
	/** 代理基址，如 https://ghgo.de5.net */
	base?: string;
	/** A 形：<base>/<完整规范 URL>；B 形：<base>/<去掉协议的规范 URL> */
	proxyForm?: "A" | "B";
	/** 缓存新鲜度提示（仅展示用） */
	staleHint?: string;
}

export interface DataSourceRuntimeState {
	mode: DataSourceMode;
	customBase?: string;
	/** 自适应命中的通道（非用户固定选择） */
	stickyId?: string;
	stickyAt?: number;
	/** 本会话临时降权的通道：id -> 解除降权时间戳 */
	demoted?: Record<string, number>;
	/** 下次允许把直连纳入候选的时间戳（半开探测门槛） */
	directProbeAfter?: number;
	/** 全通道失败后的短退避截止时间 */
	allFailUntil?: number;
}

/** 命中加速通道后的记忆时长：24h，避免无代理用户每次重启都白等直连超时 */
export const STICKY_TTL_MS = 24 * 60 * 60 * 1000;
/** 连续失败通道的临时降权时长：10min */
export const DEMOTE_TTL_MS = 10 * 60 * 1000;
/** 单次探测/请求默认超时（小文件） */
export const DATA_SOURCE_TIMEOUT_MS = 8000;
/** 按能力区分超时：插件列表/stats 是 ~4MB 大文件，经代理下载常见 4-15s */
export const CAPABILITY_TIMEOUT_MS: Record<Capability, number> = {
	"source-tree": 20_000,
	release: 30_000,
	api: 10_000,
};
/** 错峰并发探测间隔：主通道迟迟无响应时，隔这么久启动下一个候选并行试探 */
export const HEDGE_DELAY_MS = 1500;
/** 直连候选的 hedge 延迟：直连被墙/挂起时尽快启动备用通道 */
export const DIRECT_HEDGE_DELAY_MS = 1500;
/** 代理/CDN 候选的 hedge 延迟：3.8MB 列表经可用代理常需 2-4s，避免过早并发 */
export const PROXY_HEDGE_DELAY_MS = 4000;
/** 单请求最大在途并发数：Obsidian requestUrl 无 AbortSignal，已发请求无法取消，必须少发 */
export const MAX_CONCURRENT_REQUESTS = 2;
/** 慢败（hedge 中输给加速通道）后的软降权时长 */
export const SOFT_DEMOTE_MS = 5 * 60 * 1000;
/** 直连硬失败后的基础降权时长（连续失败按 10/20/30min 升级） */
export const HARD_DEMOTE_MS = 10 * 60 * 1000;
/** 软/硬降权后的半开探测间隔 */
export const PROBE_INTERVAL_MS: Record<"soft" | "hard", number> = {
	soft: 3 * 60 * 1000,
	hard: 5 * 60 * 1000,
};
/** 全通道失败后的退避时长与候选上限 */
export const ALL_FAIL_BACKOFF_MS = 60 * 1000;
export const MAX_CANDIDATES_DURING_BACKOFF = 2;
/** 安装资产在直连曾成功过时的一次额外直连重试超时 */
export const INSTALL_DIRECT_RETRY_TIMEOUT_MS = 6000;
/** README / manifest / versions 等小源码文件的单次超时（大清单 20s 过长，会让抽屉一直转圈） */
export const SMALL_SOURCE_TIMEOUT_MS = 6000;
/** 单次请求的总时长预算：小文件 12s 内必给结果，大清单/release 35s */
export const SMALL_BUDGET_MS = 12_000;
export const LARGE_BUDGET_MS = 35_000;

/** 3.8MB 官方清单 / stats 属于大源码文件 */
export function isLargeSourceTreeUrl(url: string): boolean {
	return /community-plugins\.json|community-plugin-stats\.json/i.test(url);
}

/** 按 URL 实际负载给出单次请求超时，而非只按 capability */
export function timeoutForUrl(url: string, capability: Capability | null): number {
	if (capability === "source-tree" && !isLargeSourceTreeUrl(url)) return SMALL_SOURCE_TIMEOUT_MS;
	return timeoutForCapability(capability);
}

/** 单次请求的总时长预算（含所有降级候选） */
export function budgetForUrl(url: string): number {
	return isLargeSourceTreeUrl(url) || /\/releases\/download\//i.test(url)
		? LARGE_BUDGET_MS
		: SMALL_BUDGET_MS;
}

const MD_IMAGE = /(!\[[^\]]*\]\()([^)\s]+)(\))/g;
const HTML_IMAGE = /(<img[^>]*\ssrc=")([^"]+)(")/gi;
const ABSOLUTE_URL = /^(?:https?:)?\/\/|^#|^mailto:|^data:|^obsidian:/i;

/**
 * 把单个 README 图片 URL 映射到当前生效的数据源通道（与 rewriteReadmeImageUrls 同一判定）。
 * 只改 raw.githubusercontent.com 的地址；其余地址原样返回。
 * 供「图片尺寸预取」复用：按图片实际加载的同一通道取头部字节，不走自适应状态机，
 * 避免几十个后台图片请求扰动主通道的粘性/降权状态。
 */
export function mapReadmeImageUrl(
	url: string,
	state: DataSourceRuntimeState,
	now: number = Date.now()
): string {
	if (!/^https:\/\/raw\.githubusercontent\.com\//i.test(url)) return url;
	const source =
		state.mode === "custom"
			? CUSTOM_SOURCE
			: state.stickyId && typeof state.stickyAt === "number" && now - state.stickyAt < STICKY_TTL_MS
				? getSourceById(state.stickyId)
				: undefined;
	if (!source || source.id === DIRECT_SOURCE.id || (source.kind === "custom" && !(state.customBase ?? "").trim())) {
		return url;
	}
	return mapCanonicalUrl(url, source, state.customBase) ?? url;
}

/**
 * 把 README 中的 GitHub raw 图片 URL 映射到当前生效的数据源通道。
 * `<img>` 由浏览器直接加载，不走 fetchCanonical；无此映射时无梯子用户所有图片都会直连失败。
 * 只改 raw.githubusercontent.com 的图片，普通链接与绝对地址保持原样。
 */
export function rewriteReadmeImageUrls(
	markdown: string,
	state: DataSourceRuntimeState,
	now: number = Date.now()
): string {
	const map = (url: string) =>
		ABSOLUTE_URL.test(url) ? mapReadmeImageUrl(url, state, now) : url;
	return markdown
		.replace(MD_IMAGE, (_m, pre: string, url: string, post: string) => pre + map(url) + post)
		.replace(HTML_IMAGE, (_m, pre: string, url: string, post: string) => pre + map(url) + post);
}

/** 取某能力下单次尝试的超时 */
export function timeoutForCapability(capability: Capability | null): number {
	return capability ? CAPABILITY_TIMEOUT_MS[capability] : DATA_SOURCE_TIMEOUT_MS;
}

const RAW_GITHUB = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/;
const GITHUB_RELEASE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/.+$/;
const GITHUB_API = /^https:\/\/api\.github\.com\//;

/** 全链路代理：同时覆盖源码树与 release 资产，实时转发无缓存 */
const FULL_PROXIES: DataSourceDescriptor[] = [
	{ id: "ghgo", label: "ghgo.de5.net", kind: "full-proxy", capabilities: ["source-tree", "release"], thirdParty: true, base: "https://ghgo.de5.net", proxyForm: "A" },
	{ id: "gh-proxy", label: "gh-proxy.com", kind: "full-proxy", capabilities: ["source-tree", "release"], thirdParty: true, base: "https://gh-proxy.com", proxyForm: "A" },
	{ id: "ghproxy-net", label: "ghproxy.net", kind: "full-proxy", capabilities: ["source-tree", "release"], thirdParty: true, base: "https://ghproxy.net", proxyForm: "B" },
	{ id: "gh-proxy-cn", label: "www.gh-proxy.cn/github", kind: "full-proxy", capabilities: ["source-tree", "release"], thirdParty: true, base: "https://www.gh-proxy.cn/github", proxyForm: "B" },
	{ id: "fastgit", label: "fastgit.cc", kind: "full-proxy", capabilities: ["source-tree", "release"], thirdParty: true, base: "https://fastgit.cc", proxyForm: "A", staleHint: "首次回源可能较慢" },
];

/** jsDelivr 多入口：仅源码树，分支引用约 12h 缓存，作为最后兜底 */
const CDN_SOURCES: DataSourceDescriptor[] = [
	{ id: "jsdelivr-fastly", label: "jsDelivr (fastly)", kind: "cdn", capabilities: ["source-tree"], thirdParty: true, base: "https://fastly.jsdelivr.net", staleHint: "约 12h 缓存" },
	{ id: "jsdelivr-gcore", label: "jsDelivr (gcore)", kind: "cdn", capabilities: ["source-tree"], thirdParty: true, base: "https://gcore.jsdelivr.net", staleHint: "约 12h 缓存" },
	{ id: "jsdelivr-cdn", label: "jsDelivr (cdn)", kind: "cdn", capabilities: ["source-tree"], thirdParty: true, base: "https://cdn.jsdelivr.net", staleHint: "约 12h 缓存" },
];

export const DIRECT_SOURCE: DataSourceDescriptor = {
	id: "github",
	label: "GitHub 直连",
	kind: "direct",
	capabilities: ["source-tree", "release", "api"],
	thirdParty: false,
};

export const CUSTOM_SOURCE: DataSourceDescriptor = {
	id: "custom",
	label: "自定义镜像",
	kind: "custom",
	capabilities: ["source-tree", "release"],
	thirdParty: true,
};

/** 降级顺序：全链路代理优先于有缓存的 CDN */
export const BUILTIN_SOURCES: DataSourceDescriptor[] = [
	DIRECT_SOURCE,
	...FULL_PROXIES,
	...CDN_SOURCES,
];

export function getSourceById(id: string | undefined): DataSourceDescriptor | undefined {
	if (!id) return undefined;
	if (id === DIRECT_SOURCE.id) return DIRECT_SOURCE;
	if (id === CUSTOM_SOURCE.id) return CUSTOM_SOURCE;
	return BUILTIN_SOURCES.find((s) => s.id === id);
}

/** 把规范 GitHub URL 归类到能力；非已知 GitHub 地址返回 null（直连原样请求，不代理） */
export function capabilityOf(url: string): Capability | null {
	if (GITHUB_API.test(url)) return "api";
	if (GITHUB_RELEASE.test(url)) return "release";
	if (RAW_GITHUB.test(url)) return "source-tree";
	return null;
}

/** 旧设置值迁移：github / jsdelivr / ghproxy 统一归入默认直连+失败降级的 auto */
export function migrateMirrorSource(value: unknown): DataSourceMode {
	if (value === "direct" || value === "custom" || value === "auto") return value;
	return "auto";
}

/**
 * 把规范 URL 映射到指定通道；不支持该 URL 时返回 null（调用方应跳过此候选）。
 * customBase 支持两种形式：
 * - 路径替换：`https://mirror.example.com` → `<base>/<owner>/<repo>/<ref>/<path>`
 * - 代理模板：包含 `{url}` → 用完整规范 URL 替换（可覆盖 release 资产）
 */
export function mapCanonicalUrl(
	url: string,
	source: DataSourceDescriptor,
	customBase?: string
): string | null {
	const capability = capabilityOf(url);
	if (!capability) return url; // 非 GitHub 规范 URL：不改写
	if (!source.capabilities.includes(capability)) return null;

	switch (source.kind) {
		case "direct":
			return url;
		case "custom": {
			const base = (customBase ?? "").trim().replace(/\/+$/, "");
			if (!base) return null;
			if (base.includes("{url}")) return base.replace("{url}", url);
			if (capability === "source-tree") {
				const m = url.match(RAW_GITHUB);
				if (m) return `${base}/${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
			}
			return null;
		}
		case "cdn": {
			const m = url.match(RAW_GITHUB);
			if (!m || !source.base) return null;
			return `${source.base}/gh/${m[1]}/${m[2]}@${m[3]}/${m[4]}`;
		}
		case "full-proxy": {
			if (!source.base) return null;
			const target = source.proxyForm === "B" ? url.replace(/^https?:\/\//, "") : url;
			return `${source.base.replace(/\/+$/, "")}/${target}`;
		}
	}
}

function isDemoted(id: string, demoted: Record<string, number> | undefined, now: number): boolean {
	const until = demoted?.[id];
	return typeof until === "number" && until > now;
}

/**
 * 计算本次请求的候选通道顺序。
 * - direct：仅直连
 * - custom：自定义镜像优先，直连兜底
 * - auto：24h 内粘性通道优先；否则直连优先，之后按内置顺序降级，最后追加自定义备用镜像
 */
export function candidatesFor(
	capability: Capability | null,
	state: DataSourceRuntimeState,
	now: number = Date.now()
): DataSourceDescriptor[] {
	const supports = (s: DataSourceDescriptor) =>
		(!capability || s.capabilities.includes(capability)) &&
		// 降权仅用于 auto 选路；direct/custom 是用户的显式选择，不得因降权被跳过。
		// auto 下直连到达半开探测窗口时，即使仍在降权期也纳入一次探测。
		(state.mode !== "auto" ||
			!isDemoted(s.id, state.demoted, now) ||
			(s.id === DIRECT_SOURCE.id && typeof state.directProbeAfter === "number" && now >= state.directProbeAfter)) &&
		(s.kind !== "custom" || Boolean((state.customBase ?? "").trim()));

	const out: DataSourceDescriptor[] = [];
	const add = (s: DataSourceDescriptor | undefined) => {
		if (s && supports(s) && !out.some((x) => x.id === s.id)) out.push(s);
	};

	if (state.mode === "direct") {
		add(DIRECT_SOURCE);
		return out;
	}

	if (state.mode === "custom") {
		add(CUSTOM_SOURCE);
		add(DIRECT_SOURCE);
		return out;
	}

	// auto：半开探测窗口到达时，把直连排在最前主动试探恢复；失败会重新关闭窗口
	const halfOpenProbe =
		typeof state.directProbeAfter === "number" &&
		now >= state.directProbeAfter &&
		isDemoted(DIRECT_SOURCE.id, state.demoted, now);
	if (halfOpenProbe) add(DIRECT_SOURCE);
	// 命中且未过期的粘性通道排在次前
	if (state.stickyId && typeof state.stickyAt === "number" && now - state.stickyAt < STICKY_TTL_MS) {
		add(getSourceById(state.stickyId));
	}
	// 直连优先（无粘性或粘性过期时排第一；有粘性时仍保留为网络恢复后的回切候选）
	if (!halfOpenProbe) add(DIRECT_SOURCE);
	for (const s of BUILTIN_SOURCES) add(s);
	add(CUSTOM_SOURCE);
	// 全通道刚失败过：短时间内只试最可能成功的少数候选，避免遍历全部死站
	if (typeof state.allFailUntil === "number" && now < state.allFailUntil) {
		return out.slice(0, MAX_CANDIDATES_DURING_BACKOFF);
	}
	return out;
}

/** 仅网络/访问受限类错误值得降级；404、解析错误等属于内容问题，换源无意义 */
export function isFailoverableError(err: unknown): boolean {
	const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
	const msg = raw.toLowerCase();
	// 明确的内容/不存在错误，优先排除（403 可能是限流或封禁，仍归为可降级）
	if (/\b404\b|\b410\b/.test(msg)) return false;
	// net::ERR_* 是 Electron / Chromium requestUrl 的网络错误前缀（如 net::ERR_CONNECTION_REFUSED），
	// 与 Node 的 ECONNREFUSED 等价，必须同样触发降级
	return /net::err_|timeout|etimedout|超时|enotfound|eai_again|dns|getaddrinfo|econnreset|econnrefused|epipe|socket hang up|network|fetch failed|blocked|被墙|\b403\b|\b407\b|\b429\b|\b502\b|\b503\b|\b504\b|raw\.githubusercontent/.test(msg);
}

/** 需要显式告知用户「安装文件经第三方转发」的资产类型 */
export function isExecutableAssetUrl(url: string): boolean {
	return /\/releases\/download\/[^/]+\/(main\.js|styles\.css)$/i.test(url);
}

/** 代理返回错误页/空内容的基本合法性校验，挡掉 HTML 错误页伪装成 200 */
export function isValidAssetResponse(
	response: { status: number; text: string; json?: unknown },
	kind: "script" | "style" | "manifest",
	expectedId?: string
): boolean {
	if (response.status < 200 || response.status >= 300) return false;
	const text = typeof response.text === "string" ? response.text.trim() : "";
	if (kind === "manifest") {
		let obj: unknown = response.json;
		if (!obj || typeof obj !== "object") {
			if (!text || /^<!doctype|^<html/i.test(text)) return false;
			try {
				obj = JSON.parse(text);
			} catch {
				return false;
			}
		}
		if (!obj || typeof obj !== "object") return false;
		const id = (obj as { id?: unknown }).id;
		if (typeof id !== "string" || !id.trim()) return false;
		if (expectedId && id !== expectedId) return false;
		return true;
	}
	if (!text || /^<!doctype|^<html/i.test(text)) return false;
	return true;
}
