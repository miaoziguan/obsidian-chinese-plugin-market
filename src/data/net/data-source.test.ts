import { describe, it, expect } from "vitest";
import { rewriteReadmeUrls } from "@domain/catalog/mirror";
import {
	BUILTIN_SOURCES,
	CUSTOM_SOURCE,
	DIRECT_SOURCE,
	DEMOTE_TTL_MS,
	STICKY_TTL_MS,
	capabilityOf,
	candidatesFor,
	getSourceById,
	isExecutableAssetUrl,
	isFailoverableError,
	isValidAssetResponse,
	mapCanonicalUrl,
	migrateMirrorSource,
	budgetForUrl,
	rewriteReadmeImageUrls,
	timeoutForUrl,
	type DataSourceRuntimeState,
} from "@data/net/data-source";

const RAW = "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json";
const RELEASE = "https://github.com/owner/repo/releases/download/1.2.3/main.js";
const API = "https://api.github.com/repos/owner/repo/releases?per_page=100";
const NOW = 1_800_000_000_000;

const state = (overrides: Partial<DataSourceRuntimeState> = {}): DataSourceRuntimeState => ({
	mode: "auto",
	...overrides,
});

describe("capabilityOf", () => {
	it("区分源码树 / release / api / 非 GitHub", () => {
		expect(capabilityOf(RAW)).toBe("source-tree");
		expect(capabilityOf(RELEASE)).toBe("release");
		expect(capabilityOf(API)).toBe("api");
		expect(capabilityOf("https://example.com/a.json")).toBeNull();
	});
});

describe("migrateMirrorSource", () => {
	it("旧值全部归入 auto，custom 保留", () => {
		expect(migrateMirrorSource("github")).toBe("auto");
		expect(migrateMirrorSource("jsdelivr")).toBe("auto");
		expect(migrateMirrorSource("ghproxy")).toBe("auto");
		expect(migrateMirrorSource(undefined)).toBe("auto");
		expect(migrateMirrorSource("custom")).toBe("custom");
		expect(migrateMirrorSource("direct")).toBe("direct");
		expect(migrateMirrorSource("auto")).toBe("auto");
	});
});

describe("mapCanonicalUrl", () => {
	it("直连原样返回", () => {
		expect(mapCanonicalUrl(RAW, DIRECT_SOURCE)).toBe(RAW);
		expect(mapCanonicalUrl(RELEASE, DIRECT_SOURCE)).toBe(RELEASE);
	});

	it("A 形代理把完整规范 URL 拼在后面（raw 与 release 都支持）", () => {
		const ghgo = getSourceById("ghgo")!;
		expect(mapCanonicalUrl(RAW, ghgo)).toBe(`https://ghgo.de5.net/${RAW}`);
		expect(mapCanonicalUrl(RELEASE, ghgo)).toBe(`https://ghgo.de5.net/${RELEASE}`);
	});

	it("B 形代理去掉 https:// 前缀", () => {
		const net = getSourceById("ghproxy-net")!;
		expect(mapCanonicalUrl(RAW, net)).toBe(
			"https://ghproxy.net/raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json"
		);
		expect(mapCanonicalUrl(RELEASE, net)).toBe(
			"https://ghproxy.net/github.com/owner/repo/releases/download/1.2.3/main.js"
		);
	});

	it("jsDelivr 仅映射源码树，并把 ref 改为 @ref", () => {
		const cdn = getSourceById("jsdelivr-fastly")!;
		expect(mapCanonicalUrl(RAW, cdn)).toBe(
			"https://fastly.jsdelivr.net/gh/obsidianmd/obsidian-releases@master/community-plugins.json"
		);
		expect(mapCanonicalUrl(RELEASE, cdn)).toBeNull();
		expect(mapCanonicalUrl(API, cdn)).toBeNull();
	});

	it("api 永不被代理", () => {
		for (const src of BUILTIN_SOURCES) {
			if (src.id === "github") expect(mapCanonicalUrl(API, src)).toBe(API);
			else expect(mapCanonicalUrl(API, src)).toBeNull();
		}
	});

	it("custom 支持路径替换与 {url} 代理模板", () => {
		expect(mapCanonicalUrl(RAW, CUSTOM_SOURCE, "https://mirror.example.com")).toBe(
			"https://mirror.example.com/obsidianmd/obsidian-releases/master/community-plugins.json"
		);
		expect(mapCanonicalUrl(RELEASE, CUSTOM_SOURCE, "https://mirror.example.com")).toBeNull();
		expect(mapCanonicalUrl(RELEASE, CUSTOM_SOURCE, "https://gh-proxy.com/{url}")).toBe(
			`https://gh-proxy.com/${RELEASE}`
		);
		expect(mapCanonicalUrl(RAW, CUSTOM_SOURCE, "")).toBeNull();
	});

	it("非 GitHub URL 原样返回，避免误改写", () => {
		const ghgo = getSourceById("ghgo")!;
		expect(mapCanonicalUrl("https://example.com/x.json", ghgo)).toBe("https://example.com/x.json");
	});
});

describe("candidatesFor（选路顺序）", () => {
	it("auto 无粘性：直连排第一，其后全链路代理，cdn 垫底，自定义备用最后", () => {
		const order = candidatesFor("source-tree", state({ customBase: "https://mirror.example.com" }), NOW)
			.map((s) => s.id);
		expect(order[0]).toBe("github");
		expect(order.indexOf("ghgo")).toBeLessThan(order.indexOf("jsdelivr-fastly"));
		expect(order[order.length - 1]).toBe("custom");
	});

	it("release 能力：排除所有 cdn 通道", () => {
		const order = candidatesFor("release", state(), NOW).map((s) => s.id);
		expect(order[0]).toBe("github");
		expect(order.some((id) => id.startsWith("jsdelivr"))).toBe(false);
		expect(order).toContain("ghgo");
	});

	it("api 能力：仅直连", () => {
		expect(candidatesFor("api", state(), NOW).map((s) => s.id)).toEqual(["github"]);
	});

	it("粘性通道在 24h 内优先复用，过期后回退直连优先", () => {
		const fresh = candidatesFor(
			"source-tree",
			state({ stickyId: "ghgo", stickyAt: NOW - STICKY_TTL_MS + 1000 }),
			NOW
		).map((s) => s.id);
		expect(fresh[0]).toBe("ghgo");
		expect(fresh[1]).toBe("github");

		const stale = candidatesFor(
			"source-tree",
			state({ stickyId: "ghgo", stickyAt: NOW - STICKY_TTL_MS - 1 }),
			NOW
		).map((s) => s.id);
		expect(stale[0]).toBe("github");
	});

	it("粘性通道不支持当前能力时不排首位", () => {
		const order = candidatesFor(
			"release",
			state({ stickyId: "jsdelivr-fastly", stickyAt: NOW - 1000 }),
			NOW
		).map((s) => s.id);
		expect(order[0]).toBe("github");
		expect(order).not.toContain("jsdelivr-fastly");
	});

	it("降权中的通道被跳过，过期后恢复", () => {
		const demoted = { ghgo: NOW + DEMOTE_TTL_MS };
		expect(candidatesFor("source-tree", state({ demoted }), NOW).map((s) => s.id)).not.toContain("ghgo");
		expect(
			candidatesFor("source-tree", state({ demoted }), NOW + DEMOTE_TTL_MS + 1).map((s) => s.id)
		).toContain("ghgo");
	});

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

	it("direct 模式绝不降级；custom 模式自定义优先、直连兜底", () => {
		expect(candidatesFor("source-tree", state({ mode: "direct", stickyId: "ghgo", stickyAt: NOW }), NOW)
			.map((s) => s.id)).toEqual(["github"]);
		expect(candidatesFor("source-tree", state({ mode: "custom", customBase: "https://m.example" }), NOW)
			.map((s) => s.id)).toEqual(["custom", "github"]);
		expect(candidatesFor("source-tree", state({ mode: "custom" }), NOW)
			.map((s) => s.id)).toEqual(["github"]);
	});

	it("direct/custom 模式下显式通道不受临时降权影响", () => {
		const demoted = { github: NOW + DEMOTE_TTL_MS, custom: NOW + DEMOTE_TTL_MS };
		expect(candidatesFor("source-tree", state({ mode: "direct", demoted }), NOW).map((s) => s.id))
			.toEqual(["github"]);
		expect(candidatesFor("source-tree", state({ mode: "custom", customBase: "https://m.example", demoted }), NOW)
			.map((s) => s.id)).toEqual(["custom", "github"]);
	});
});

describe("isFailoverableError", () => {
	it("网络受限类错误可降级", () => {
		for (const msg of [
			"request timeout", "ETIMEDOUT", "getaddrinfo ENOTFOUND", "ECONNRESET",
			"403 Forbidden", "429 Too Many Requests", "502 Bad Gateway", "socket hang up",
			"net::ERR_CONNECTION_REFUSED", "net::ERR_NAME_NOT_RESOLVED", "net::ERR_CONNECTION_TIMED_OUT",
			"407 Proxy Authentication Required",
		]) {
			expect(isFailoverableError(new Error(msg)), msg).toBe(true);
		}
	});

	it("404 / 解析失败不可降级", () => {
		expect(isFailoverableError(new Error("HTTP 404 Not Found"))).toBe(false);
		expect(isFailoverableError(new Error("Unexpected token in JSON"))).toBe(false);
		expect(isFailoverableError(null)).toBe(false);
	});
});

describe("isExecutableAssetUrl / isValidAssetResponse", () => {
	it("识别可执行安装资产", () => {
		expect(isExecutableAssetUrl(RELEASE)).toBe(true);
		expect(isExecutableAssetUrl("https://github.com/o/r/releases/download/1.0/styles.css")).toBe(true);
		expect(isExecutableAssetUrl("https://github.com/o/r/releases/download/1.0/manifest.json")).toBe(false);
	});

	it("挡掉空响应与 HTML 错误页", () => {
		expect(isValidAssetResponse({ status: 200, text: "" }, "script")).toBe(false);
		expect(isValidAssetResponse({ status: 200, text: "<!DOCTYPE html><title>502</title>" }, "script")).toBe(false);
		expect(isValidAssetResponse({ status: 502, text: "bad gateway" }, "script")).toBe(false);
		expect(isValidAssetResponse({ status: 200, text: "var foo=1;" }, "script")).toBe(true);
	});

	it("manifest 校验 id 与预期一致", () => {
		expect(isValidAssetResponse({ status: 200, text: '{"id":"abc"}', json: { id: "abc" } }, "manifest", "abc")).toBe(true);
		expect(isValidAssetResponse({ status: 200, text: '{"id":"xyz"}', json: { id: "xyz" } }, "manifest", "abc")).toBe(false);
		expect(isValidAssetResponse({ status: 200, text: "not json" }, "manifest")).toBe(false);
	});
});

describe("timeoutForUrl / budgetForUrl", () => {
	it("README 等小源码文件用短超时与短总预算，3.8MB 清单保留宽超时", () => {
		const readme = "https://raw.githubusercontent.com/silentsoft13/templater-obsidian/HEAD/README.md";
		expect(timeoutForUrl(readme, "source-tree")).toBe(6000);
		expect(budgetForUrl(readme)).toBe(12_000);
		expect(timeoutForUrl(RAW, "source-tree")).toBe(20_000);
		expect(budgetForUrl(RAW)).toBe(35_000);
		expect(timeoutForUrl(RELEASE, "release")).toBe(30_000);
		expect(budgetForUrl(RELEASE)).toBe(35_000);
	});
});

describe("rewriteReadmeImageUrls（README 图片走当前生效通道）", () => {
	const MD = [
		"![demo](docs/img/demo.png)",
		"[docs](docs/guide.md)",
		'<img src="docs/img/a.webp" alt="a">',
		"![abs](https://example.com/x.png)",
	].join("\n");

	it("粘性加速通道下仅改写 raw 图片，不改普通链接与绝对地址", () => {
		const abs = rewriteReadmeUrls(MD, "o/r");
		const out = rewriteReadmeImageUrls(abs, state({ stickyId: "ghgo", stickyAt: NOW }), NOW);
		expect(out).toContain("https://ghgo.de5.net/https://raw.githubusercontent.com/o/r/HEAD/docs/img/demo.png");
		expect(out).toContain('<img src="https://ghgo.de5.net/https://raw.githubusercontent.com/o/r/HEAD/docs/img/a.webp"');
		expect(out).toContain("[docs](https://github.com/o/r/blob/HEAD/docs/guide.md)");
		expect(out).toContain("![abs](https://example.com/x.png)");
	});

	it("直连 / 无有效粘性时原文不变；custom 模式按自定义模板改写", () => {
		const abs = rewriteReadmeUrls(MD, "o/r");
		expect(rewriteReadmeImageUrls(abs, state(), NOW)).toBe(abs);
		expect(rewriteReadmeImageUrls(abs, state({ stickyId: "ghgo", stickyAt: NOW - 25 * 60 * 60 * 1000 }), NOW)).toBe(abs);
		const custom = rewriteReadmeImageUrls(
			abs,
			state({ mode: "custom", customBase: "https://m.example/{url}" }),
			NOW
		);
		expect(custom).toContain("https://m.example/https://raw.githubusercontent.com/o/r/HEAD/docs/img/demo.png");
	});
});
