/**
 * 从图片头部字节解析原始宽高（零依赖纯函数）。
 *
 * 用途：README 图片加载前先拿到尺寸并写入 `<img width height>`，浏览器据此按
 * 真实宽高比预留布局空间 —— 图片陆续完成加载时不再改变文档高度，滚动位置不会
 * 被反复顶掉。只需图片开头若干 KB（HTTP Range 请求），无需下载整张图。
 */

export interface ImageSize {
	width: number;
	height: number;
}

/** 防御异常尺寸（解析错位可能得到离谱大值） */
const MAX_DIMENSION = 100_000;

function makeSize(width: number, height: number): ImageSize | null {
	if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
	const w = Math.round(width);
	const h = Math.round(height);
	if (w <= 0 || h <= 0 || w > MAX_DIMENSION || h > MAX_DIMENSION) return null;
	return { width: w, height: h };
}

function u16be(b: Uint8Array, i: number): number {
	return (b[i] << 8) | b[i + 1];
}
function u32be(b: Uint8Array, i: number): number {
	return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}
function u16le(b: Uint8Array, i: number): number {
	return b[i] | (b[i + 1] << 8);
}
function u24le(b: Uint8Array, i: number): number {
	return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
}
function u32le(b: Uint8Array, i: number): number {
	return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}
function i32le(b: Uint8Array, i: number): number {
	return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) | 0;
}

function ascii(b: Uint8Array, offset: number, length: number): string {
	let out = "";
	const end = Math.min(b.length, offset + length);
	for (let i = offset; i < end; i++) out += String.fromCharCode(b[i]);
	return out;
}

function decodeUtf8(b: Uint8Array): string {
	try {
		return new TextDecoder("utf-8").decode(b);
	} catch {
		return ascii(b, 0, b.length);
	}
}

function parseJpeg(b: Uint8Array): ImageSize | null {
	let i = 2;
	while (i + 3 < b.length) {
		if (b[i] !== 0xff) {
			i++;
			continue;
		}
		let marker = b[i + 1];
		// 填充字节：FF FF ... marker
		while (marker === 0xff && i + 2 < b.length) {
			i++;
			marker = b[i + 1];
		}
		i += 2;
		// 无长度字段的独立标记
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		// EOI / 进入扫描数据，后面不再有 SOF
		if (marker === 0xd9 || marker === 0xda) break;
		if (i + 1 >= b.length) break;
		const len = u16be(b, i);
		if (len < 2) break;
		const isSof =
			marker >= 0xc0 &&
			marker <= 0xcf &&
			marker !== 0xc4 &&
			marker !== 0xc8 &&
			marker !== 0xcc;
		if (isSof) {
			if (i + 6 >= b.length) return null;
			// 段布局：length(2) precision(1) height(2) width(2)
			return makeSize(u16be(b, i + 5), u16be(b, i + 3));
		}
		i += len;
	}
	return null;
}

function parseWebp(b: Uint8Array): ImageSize | null {
	let i = 12;
	while (i + 8 <= b.length) {
		const cc = ascii(b, i, 4);
		const chunkSize = u32le(b, i + 4);
		const d = i + 8;
		if (cc === "VP8 ") {
			// 关键帧起始码 9D 01 2A，随后 2 字节宽 / 2 字节高（各 14 位有效）
			if (d + 10 > b.length) return null;
			if (b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
			return makeSize(u16le(b, d + 6) & 0x3fff, u16le(b, d + 8) & 0x3fff);
		}
		if (cc === "VP8L") {
			if (d + 5 > b.length) return null;
			if (b[d] !== 0x2f) return null;
			const bits = u32le(b, d + 1);
			return makeSize((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
		}
		if (cc === "VP8X") {
			if (d + 10 > b.length) return null;
			return makeSize(u24le(b, d + 4) + 1, u24le(b, d + 7) + 1);
		}
		i = d + chunkSize + (chunkSize & 1);
	}
	return null;
}

function parseSvgSize(text: string): ImageSize | null {
	const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
	if (!tag) return null;
	const attr = (name: string): string | undefined => {
		// 前置边界用空白，避免把 stroke-width 误当 width
		const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']\\s*([^"']+?)\\s*["']`, "i").exec(tag);
		return m ? m[1] : undefined;
	};
	const num = (v?: string): number => {
		if (!v) return 0;
		const m = /^([\d.]+)(?:px)?$/i.exec(v.trim());
		if (!m) return 0;
		const n = Number(m[1]);
		return Number.isFinite(n) && n > 0 ? n : 0;
	};
	let width = num(attr("width"));
	let height = num(attr("height"));
	if (!(width > 0 && height > 0)) {
		const vb = attr("viewBox");
		if (!vb) return null;
		const parts = vb.trim().split(/[\s,]+/).map((x) => Number(x));
		if (parts.length !== 4 || !(parts[2] > 0 && parts[3] > 0)) return null;
		width = parts[2];
		height = parts[3];
	}
	return makeSize(width, height);
}

/** 解析 PNG / JPEG / GIF / WebP / BMP / SVG 的原始宽高；无法识别返回 null */
export function parseImageSize(input: Uint8Array | ArrayBuffer): ImageSize | null {
	const b = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (b.length < 10) return null;

	// PNG
	if (
		b[0] === 0x89 &&
		b[1] === 0x50 &&
		b[2] === 0x4e &&
		b[3] === 0x47 &&
		b[4] === 0x0d &&
		b[5] === 0x0a &&
		b[6] === 0x1a &&
		b[7] === 0x0a
	) {
		if (b.length < 24) return null;
		return makeSize(u32be(b, 16), u32be(b, 20));
	}
	// GIF
	if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
		return makeSize(u16le(b, 6), u16le(b, 8));
	}
	// BMP
	if (b[0] === 0x42 && b[1] === 0x4d) {
		if (b.length < 26) return null;
		return makeSize(Math.abs(i32le(b, 18)), Math.abs(i32le(b, 22)));
	}
	// JPEG
	if (b[0] === 0xff && b[1] === 0xd8) return parseJpeg(b);
	// WebP
	if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
		return parseWebp(b);
	}
	// SVG / XML 文本（只读头部）
	const head = decodeUtf8(b.slice(0, Math.min(b.length, 4096)));
	if (/<svg\b/i.test(head)) return parseSvgSize(head);
	return null;
}
