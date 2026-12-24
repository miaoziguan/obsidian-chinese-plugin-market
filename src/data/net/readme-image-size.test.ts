import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setHttpClient, resetHttpClient, type HttpClient, type HttpRequestOptions, type HttpResponse } from "@data/net/http-port";
import { resetDataSourceClient, setDataSourceClient, createDataSourceClient } from "@data/net/data-source-client";
import {
	extractImageUrls,
	fetchReadmeImageSize,
	clearReadmeImageSizeCache,
	IMAGE_SIZE_RANGE_BYTES,
	MAX_CONCURRENT_IMAGE_SIZE_REQUESTS,
} from "./readme-image-size";

function pngBytes(width: number, height: number): ArrayBuffer {
	const b = new Uint8Array(24);
	b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	const dv = new DataView(b.buffer);
	dv.setUint32(16, width, false);
	dv.setUint32(20, height, false);
	return b.buffer;
}

function makeResponse(over: Partial<HttpResponse> = {}): HttpResponse {
	return { status: 206, json: undefined, text: "", headers: {}, ...over };
}

const requests: HttpRequestOptions[] = [];
let handler: (opts: HttpRequestOptions) => Promise<HttpResponse>;

const client: HttpClient = {
	request(opts) {
		requests.push(opts);
		return handler(opts);
	},
};

beforeEach(() => {
	requests.length = 0;
	clearReadmeImageSizeCache();
	handler = async () => makeResponse({ arrayBuffer: pngBytes(640, 480) });
	setHttpClient(client);
	// 让 fetchCanonical 走直连：不引入代理候选，测试聚焦尺寸请求本身
	setDataSourceClient(createDataSourceClient({ initialState: { mode: "direct" } }));
});

afterEach(() => {
	resetHttpClient();
	resetDataSourceClient();
	vi.restoreAllMocks();
});

describe("extractImageUrls", () => {
	it("按顺序提取 Markdown 图片与 HTML img，支持 title 与尖括号写法", () => {
		const md = [
			"![a](https://raw.githubusercontent.com/o/r/HEAD/a.png)",
			"![b](https://raw.githubusercontent.com/o/r/HEAD/b.png \"标题\")",
			"![c](<https://example.com/c.webp>)",
			'<img src="https://example.com/d.gif" width="10">',
		].join("\n");
		expect(extractImageUrls(md)).toEqual([
			"https://raw.githubusercontent.com/o/r/HEAD/a.png",
			"https://raw.githubusercontent.com/o/r/HEAD/b.png",
			"https://example.com/c.webp",
			"https://example.com/d.gif",
		]);
	});

	it("去重、过滤非 http(s) 地址（data:/相对路径/obsidian:）", () => {
		const md = [
			"![a](https://a.com/x.png)",
			"![a2](https://a.com/x.png)",
			"![b](docs/local.png)",
			"![c](data:image/png;base64,AAAA)",
			"![d](obsidian://open)",
		].join("\n");
		expect(extractImageUrls(md)).toEqual(["https://a.com/x.png"]);
	});

	it("普通链接不当作图片提取", () => {
		const md = "[链接](https://a.com/x.png) ![img](https://a.com/y.png)";
		expect(extractImageUrls(md)).toEqual(["https://a.com/y.png"]);
	});
});

describe("fetchReadmeImageSize", () => {
	it("发送 Range 头部只取图片头部字节，解析 PNG 宽高", async () => {
		const size = await fetchReadmeImageSize("https://raw.githubusercontent.com/o/r/HEAD/a.png");
		expect(size).toEqual({ width: 640, height: 480 });
		expect(requests).toHaveLength(1);
		expect(requests[0].headers?.Range).toBe(`bytes=0-${IMAGE_SIZE_RANGE_BYTES - 1}`);
	});

	it("相同 URL 命中缓存，不重复请求", async () => {
		const url = "https://raw.githubusercontent.com/o/r/HEAD/cached.png";
		await fetchReadmeImageSize(url);
		await fetchReadmeImageSize(url);
		expect(requests).toHaveLength(1);
	});

	it("响应不是图片（如 HTML 错误页 / 空文本）→ null", async () => {
		handler = async () => makeResponse({ status: 200, text: "<!doctype html><html></html>" });
		expect(await fetchReadmeImageSize("https://raw.githubusercontent.com/o/r/HEAD/broken.png")).toBeNull();
	});

	it("网络失败 → null（不抛出，不影响渲染）", async () => {
		handler = async () => {
			throw new Error("net::ERR_CONNECTION_REFUSED");
		};
		expect(await fetchReadmeImageSize("https://raw.githubusercontent.com/o/r/HEAD/fail.png")).toBeNull();
	});

	it("非 http(s) 地址直接返回 null，不发请求", async () => {
		expect(await fetchReadmeImageSize("data:image/png;base64,AAAA")).toBeNull();
		expect(requests).toHaveLength(0);
	});

	it("粘性加速通道下按图片实际加载的通道地址取尺寸（与 <img> 同 URL）", async () => {
		setDataSourceClient(createDataSourceClient({
			initialState: { mode: "auto", stickyId: "ghgo", stickyAt: Date.now() },
		}));
		await fetchReadmeImageSize("https://raw.githubusercontent.com/o/r/HEAD/a.png");
		expect(requests[0].url).toBe("https://ghgo.de5.net/https://raw.githubusercontent.com/o/r/HEAD/a.png");
	});

	it("并发受上限约束（排队执行，不做无限并发）", async () => {
		let inFlight = 0;
		let peak = 0;
		handler = async () => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => window.setTimeout(r, 5));
			inFlight--;
			return makeResponse({ arrayBuffer: pngBytes(10, 10) });
		};
		const urls = Array.from({ length: MAX_CONCURRENT_IMAGE_SIZE_REQUESTS * 2 + 3 }, (_, i) => `https://raw.githubusercontent.com/o/r/HEAD/i${i}.png`);
		const sizes = await Promise.all(urls.map((u) => fetchReadmeImageSize(u)));
		expect(sizes.every((s) => s?.width === 10)).toBe(true);
		expect(peak).toBeLessThanOrEqual(MAX_CONCURRENT_IMAGE_SIZE_REQUESTS);
		expect(peak).toBeGreaterThan(1);
	});
});
