/**
 * README 图片尺寸预解析：只取图片头部若干 KB（HTTP Range）即可得到原始宽高。
 *
 * 背景：README 图片没有固有尺寸，加载前后高度从 0 突变到几百像素；图片陆续到达
 * 会持续改动文档高度，阅读时滚动位置被反复顶掉。提前拿到宽高写入 width/height，
 * 浏览器按真实宽高比预留空间，图片加载完成不再触发布局位移。
 *
 * - 复用当前生效的图片通道映射（与 `<img>` 实际加载的地址一致），但直接走 netRequest，
 *   不进入自适应数据源状态机 —— 几十个后台图片请求不应扰动主通道的粘性/降权状态；
 * - 限制并发 + 单请求超时，避免几十张图把慢速代理打满；
 * - 会话级缓存，重复打开同一 README 不再重取。
 */

import { netRequest } from "@data/net/net";
import { getDataSourceClient } from "@data/net/data-source-client";
import { mapReadmeImageUrl } from "@data/net/data-source";
import { parseImageSize, type ImageSize } from "@data/net/image-size";

/** 预取头部字节数：常见 PNG/JPEG/GIF/WebP/SVG 的尺寸都在前几 KB 内 */
export const IMAGE_SIZE_RANGE_BYTES = 8192;
/**
 * 并发上限取 12：代理多为 HTTP/2，多路复用下并发主要受单次往返延迟约束。
 * 12 并发能把 20+ 张图的尺寸请求压到 2 波内完成，通常先于完整图片下载到达，
 * 这样宽高预留才赶得上图片加载。请求只有 8KB，对慢速代理压力很小。
 */
export const MAX_CONCURRENT_IMAGE_SIZE_REQUESTS = 12;
const IMAGE_SIZE_TIMEOUT_MS = 4000;

const HTTP_URL = /^https?:\/\//i;
const MD_IMAGE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const HTML_IMAGE = /<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi;

/** 从 Markdown 中按出现顺序提取图片 URL（去重，只保留 http(s)） */
export function extractImageUrls(markdown: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string) => {
		const url = raw.trim();
		if (!HTTP_URL.test(url) || seen.has(url)) return;
		seen.add(url);
		out.push(url);
	};
	for (const m of markdown.matchAll(MD_IMAGE)) push(m[1]);
	for (const m of markdown.matchAll(HTML_IMAGE)) push(m[1]);
	return out;
}

const sizeCache = new Map<string, ImageSize | null>();
const inflight = new Map<string, Promise<ImageSize | null>>();
let active = 0;
const queue: Array<() => void> = [];

function enqueue<T>(task: () => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const start = () => {
			active++;
			task()
				.then(resolve, reject)
				.finally(() => {
					active--;
					const next = queue.shift();
					if (next) next();
				});
		};
		if (active < MAX_CONCURRENT_IMAGE_SIZE_REQUESTS) start();
		else queue.push(start);
	});
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: number | undefined;
	return Promise.race([
		promise.finally(() => {
			if (timer !== undefined) window.clearTimeout(timer);
		}),
		new Promise<never>((_, reject) => {
			timer = window.setTimeout(() => reject(new Error("timeout")), ms);
		}),
	]);
}

function toBytes(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

async function requestImageSize(url: string): Promise<ImageSize | null> {
	// 直接按图片实际加载的通道地址取头部字节：不参与通道降级/粘性状态机
	const mapped = mapReadmeImageUrl(url, getDataSourceClient().getState());
	const response = await withTimeout(
		netRequest({
			url: mapped,
			method: "GET",
			headers: { Range: `bytes=0-${IMAGE_SIZE_RANGE_BYTES - 1}` },
		}),
		IMAGE_SIZE_TIMEOUT_MS
	);
	if (response.status < 200 || response.status >= 300) return null;
	if (response.arrayBuffer) return parseImageSize(response.arrayBuffer);
	if (typeof response.text === "string" && response.text) {
		return parseImageSize(toBytes(response.text));
	}
	return null;
}

/**
 * 取图片原始尺寸。任何失败（超时 / 非图片 / 解析不出）都返回 null，
 * 调用方据此退回浏览器默认行为，不阻塞渲染。
 */
export function fetchReadmeImageSize(url: string): Promise<ImageSize | null> {
	if (!HTTP_URL.test(url)) return Promise.resolve(null);
	if (sizeCache.has(url)) return Promise.resolve(sizeCache.get(url) ?? null);
	const existing = inflight.get(url);
	if (existing) return existing;
	const task = enqueue(() => requestImageSize(url).catch(() => null)).then((size) => {
		sizeCache.set(url, size);
		inflight.delete(url);
		return size;
	});
	inflight.set(url, task);
	return task;
}

/** 仅供单测：清空尺寸缓存与并发队列状态 */
export function clearReadmeImageSizeCache(): void {
	sizeCache.clear();
	inflight.clear();
	queue.length = 0;
	active = 0;
}
