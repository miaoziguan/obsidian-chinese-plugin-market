import { describe, it, expect, vi, afterEach } from "vitest";
import { createDataSourceClient } from "@data/net/data-source-client";
import { setHttpClient, resetHttpClient, type HttpRequestOptions, type HttpResponse } from "@data/net/http-port";
import {
	CAPABILITY_TIMEOUT_MS,
	DATA_SOURCE_TIMEOUT_MS,
	STICKY_TTL_MS,
	timeoutForCapability,
	type DataSourceRuntimeState,
} from "@data/net/data-source";

const RAW = "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json";
const RELEASE = "https://github.com/owner/repo/releases/download/1.2.3/main.js";

const okResponse = (body = "[]"): HttpResponse => ({
	status: 200,
	json: body === "[]" ? [] : undefined,
	text: body,
	headers: {},
});

const state = (overrides: Partial<DataSourceRuntimeState> = {}): DataSourceRuntimeState => ({
	mode: "auto",
	...overrides,
});

describe("createDataSourceClient", () => {
	afterEach(() => resetHttpClient());

	it("直连成功时不降级、不产生通知", async () => {
		const req = vi.fn(async () => okResponse());
		const onNotice = vi.fn();
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			onNotice,
			timeoutMs: 50,
		});
		const res = await client.fetch(RAW);
		expect(res.source.id).toBe("github");
		expect(res.url).toBe(RAW);
		expect(res.switched).toBe(false);
		expect(req).toHaveBeenCalledTimes(1);
		expect(onNotice).not.toHaveBeenCalled();
		expect(client.getState().stickyId).toBeUndefined();
	});

	it("直连网络失败后降级到全链路代理，记忆通道并提示一次", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RAW) throw new Error("ETIMEDOUT");
			return okResponse();
		});
		const onNotice = vi.fn();
		const onStateChange = vi.fn();
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			onNotice,
			onStateChange,
			timeoutMs: 50,
		});
		const res = await client.fetch(RAW);
		expect(res.source.id).toBe("ghgo");
		expect(res.url).toBe(`https://ghgo.de5.net/${RAW}`);
		expect(res.switched).toBe(true);
		expect(client.getState().stickyId).toBe("ghgo");
		expect(onStateChange).toHaveBeenCalled();
		expect(onNotice).toHaveBeenCalledTimes(1);
		expect(onNotice.mock.calls[0][0]).toContain("ghgo.de5.net");

		// 后续请求直接复用命中通道，不再尝试直连
		req.mockClear();
		await client.fetch(RAW);
		expect(req).toHaveBeenCalledTimes(1);
		expect(req.mock.calls[0][0].url).toBe(`https://ghgo.de5.net/${RAW}`);
		expect(onNotice).toHaveBeenCalledTimes(1);
	});

	it("Obsidian/Chromium 的 net::ERR_CONNECTION_REFUSED 也触发降级", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RAW) throw new Error("net::ERR_CONNECTION_REFUSED");
			return okResponse();
		});
		const client = createDataSourceClient({ initialState: state(), request: req, timeoutMs: 50 });
		const res = await client.fetch(RAW);
		expect(res.source.id).toBe("ghgo");
		expect(client.getState().stickyId).toBe("ghgo");
	});

	it("404 等内容错误不触发降级", async () => {
		const req = vi.fn(async () => ({ status: 404, text: "Not Found", json: undefined, headers: {} }));
		const client = createDataSourceClient({ initialState: state(), request: req, timeoutMs: 50 });
		await expect(client.fetch(RAW)).rejects.toThrow("HTTP 404");
		expect(req).toHaveBeenCalledTimes(1);
	});

	it("全部通道失败后进入退避并抛出最后一个错误", async () => {
		const req = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: Date.now() - 1000 }),
			request: req,
			timeoutMs: 50,
		});
		await expect(client.fetch(RAW)).rejects.toThrow("ECONNREFUSED");
		expect(req.mock.calls.length).toBeGreaterThan(3);
		expect(client.getState().allFailUntil).toBeGreaterThan(Date.now());
		expect(client.getState().demoted).toEqual({});
	});

	it("release 资产不走 jsDelivr，且经第三方代理时触发提示与校验", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RELEASE) throw new Error("timeout");
			return okResponse("var plugin=1;");
		});
		const onNotice = vi.fn();
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			onNotice,
			timeoutMs: 50,
		});
		const res = await client.fetch(RELEASE, {}, (r) => !/^<!doctype|^<html/i.test(r.text.trim()));
		expect(res.source.id).toBe("ghgo");
		expect(req.mock.calls.every((c) => !String(c[0].url).includes("jsdelivr"))).toBe(true);
		expect(onNotice.mock.calls.some(([m]) => String(m).includes("第三方加速通道"))).toBe(true);
	});

	it("代理返回 HTML 错误页时校验失败并继续降级", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RELEASE || url.includes("ghgo.de5.net")) {
				return okResponse("<!DOCTYPE html><body>502 Bad Gateway</body>");
			}
			return okResponse("var plugin=1;");
		});
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			timeoutMs: 50,
		});
		const res = await client.fetch(
			RELEASE,
			{},
			(r) => !/^<!doctype|^<html/i.test(r.text.trim())
		);
		expect(res.source.id).toBe("gh-proxy");
	});

	it("粘性通道失效且直连恢复后清除粘性并提示恢复", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url.includes("ghgo.de5.net")) throw new Error("ECONNRESET");
			return okResponse();
		});
		const onNotice = vi.fn();
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: Date.now() - 1000 }),
			request: req,
			onNotice,
			timeoutMs: 50,
		});
		const res = await client.fetch(RAW);
		expect(res.source.id).toBe("github");
		expect(client.getState().stickyId).toBeUndefined();
		expect(onNotice.mock.calls.some(([m]) => String(m).includes("恢复 GitHub 直连"))).toBe(true);
	});

	it("粘性超过 24h 后重新从直连开始", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RAW) return okResponse();
			throw new Error("unreachable");
		});
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: Date.now() - STICKY_TTL_MS - 1 }),
			request: req,
			timeoutMs: 50,
		});
		const res = await client.fetch(RAW);
		expect(res.source.id).toBe("github");
	});

	it("direct 模式绝不降级；custom 模式经 {url} 模板覆盖 release", async () => {
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			if (url === RELEASE) throw new Error("ETIMEDOUT");
			return okResponse("var x=1;");
		});
		const direct = createDataSourceClient({ initialState: state({ mode: "direct" }), request: req, timeoutMs: 50 });
		await expect(direct.fetch(RELEASE)).rejects.toThrow("ETIMEDOUT");
		expect(req).toHaveBeenCalledTimes(1);

		req.mockClear();
		const custom = createDataSourceClient({
			initialState: state({ mode: "custom", customBase: "https://my-proxy.example/{url}" }),
			request: req,
			timeoutMs: 50,
		});
		const res = await custom.fetch(RELEASE);
		expect(res.url).toBe(`https://my-proxy.example/${RELEASE}`);
	});

	it("resetProbe 清除粘性与降权", async () => {
		const client = createDataSourceClient({
			initialState: state({ stickyId: "ghgo", stickyAt: Date.now() }),
			request: async () => okResponse(),
			timeoutMs: 50,
		});
		client.resetProbe();
		expect(client.getState().stickyId).toBeUndefined();
		expect(client.getState().demoted).toEqual({});
	});

	it("默认走注入的 HttpClient 端口（netRequest）", async () => {
		const req = vi.fn(async () => okResponse());
		setHttpClient({ request: req });
		const client = createDataSourceClient({ initialState: state(), timeoutMs: 50 });
		await client.fetch(RAW);
		expect(req).toHaveBeenCalledWith(expect.objectContaining({ url: RAW }));
	});

	it("主通道挂起时错峰并发探测：不白等完整超时，由后续通道先成功", async () => {
		const req = vi.fn(({ url }: HttpRequestOptions) => {
			if (url === RAW) return new Promise<HttpResponse>(() => {}); // 永久挂起
			return Promise.resolve(okResponse());
		});
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			timeoutMs: 500,
			hedgeDelayMs: 10,
		});
		const t0 = Date.now();
		const res = await client.fetch(RAW);
		const elapsed = Date.now() - t0;
		expect(res.source.id).toBe("ghgo");
		expect(elapsed).toBeLessThan(300);
		// 慢败：直连仍在途却被加速通道抢先，触发软降权，后续不再每次白等
		expect(client.getState().demoted?.github).toBeGreaterThan(Date.now());
	});

	it("所有通道挂起时受总时长预算约束，及时报错而不是无限转圈", async () => {
		const req = vi.fn(async () => new Promise<HttpResponse>(() => {}));
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			timeoutMs: 5000,
			totalBudgetMs: 180,
			hedgeDelayMs: 30,
			proxyHedgeDelayMs: 60,
		});
		const t0 = Date.now();
		await expect(client.fetch(RAW)).rejects.toThrow("timeout");
		expect(Date.now() - t0).toBeLessThan(600);
		expect(req.mock.calls.length).toBeLessThanOrEqual(3);
	});

	it("按能力区分超时：大文件源码树请求比小文件给更宽的超时", () => {
		expect(timeoutForCapability("source-tree")).toBe(CAPABILITY_TIMEOUT_MS["source-tree"]);
		expect(timeoutForCapability("release")).toBe(CAPABILITY_TIMEOUT_MS.release);
		expect(timeoutForCapability("api")).toBe(CAPABILITY_TIMEOUT_MS.api);
		expect(timeoutForCapability(null)).toBe(DATA_SOURCE_TIMEOUT_MS);
	});

	it("粘性通道慢下载期间不触发额外代理探测", async () => {
		let resolveGhgo: ((r: HttpResponse) => void) | undefined;
		const req = vi.fn(({ url }: HttpRequestOptions) => {
			if (url.startsWith("https://ghgo.de5.net/")) {
				return new Promise<HttpResponse>((r) => { resolveGhgo = r; });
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
		await new Promise((r) => window.setTimeout(r, 150));
		expect(req).toHaveBeenCalledTimes(1);
		resolveGhgo!(okResponse());
		await p;
		expect(req).toHaveBeenCalledTimes(1);
	});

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
			initialState: state(),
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

	it("全部通道失败后进入 60s 退避，resetProbe 可立即解除", async () => {
		let t = Date.now();
		const req = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			timeoutMs: 50,
			now: () => t,
		});
		await expect(client.fetch(RAW)).rejects.toThrow("ECONNREFUSED");
		expect(client.getState().allFailUntil).toBeGreaterThan(t);
		req.mockClear();
		await expect(client.fetch(RAW)).rejects.toThrow("ECONNREFUSED");
		expect(req.mock.calls.length).toBeLessThanOrEqual(2);
		client.resetProbe();
		expect(client.getState().allFailUntil).toBeUndefined();
	});

	it("本会话曾直连成功时，安装资产先重试直连，成功则不经第三方", async () => {
		let t = Date.now();
		let directOk = true;
		const req = vi.fn(async () => {
			if (!directOk) throw new Error("ECONNREFUSED");
			return okResponse("var plugin=1;");
		});
		const onNotice = vi.fn();
		const client = createDataSourceClient({
			initialState: state(),
			request: req,
			onNotice,
			timeoutMs: 50,
			now: () => t,
		});
		await client.fetch(RAW); // 建立直连曾成功标记
		directOk = false;
		// 安装失败后进入降权
		await expect(client.fetch(RELEASE)).rejects.toThrow("ECONNREFUSED");
		directOk = true;
		req.mockClear();
		const res = await client.fetch(RELEASE);
		expect(res.source.id).toBe("github");
		expect(onNotice.mock.calls.some(([m]) => String(m).includes("第三方加速通道"))).toBe(false);
	});

	it("在途请求数受 maxConcurrent 限制，直连挂起仍按短延迟启动 hedge", async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		const req = vi.fn(async ({ url }: HttpRequestOptions) => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			try {
				if (url === RAW) await new Promise(() => {}); // 直连黑洞，永不返回
				await new Promise((r) => window.setTimeout(r, 200));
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
});
