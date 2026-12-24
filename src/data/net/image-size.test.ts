import { describe, it, expect } from "vitest";
import { parseImageSize } from "./image-size";

/** 构造最小可解析字节，只为验证各格式头部读取 */
function bytes(...parts: Array<number[] | Uint8Array>): Uint8Array {
	const merged: number[] = [];
	for (const p of parts) for (const x of Array.from(p)) merged.push(x);
	return new Uint8Array(merged);
}
function u32be(v: number): number[] {
	return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}
function u16le(v: number): number[] {
	return [v & 0xff, (v >>> 8) & 0xff];
}
function u32le(v: number): number[] {
	return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}
function ascii(s: string): number[] {
	return Array.from(s).map((c) => c.charCodeAt(0));
}

describe("parseImageSize", () => {
	it("PNG：读取 IHDR 宽高（大端）", () => {
		const png = bytes(
			[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
			u32be(13),
			ascii("IHDR"),
			u32be(640),
			u32be(480),
			[8, 6, 0, 0, 0],
		);
		expect(parseImageSize(png)).toEqual({ width: 640, height: 480 });
	});

	it("GIF：读取逻辑屏幕宽高（小端）", () => {
		const gif = bytes(ascii("GIF89a"), u16le(120), u16le(90), [0, 0, 0]);
		expect(parseImageSize(gif)).toEqual({ width: 120, height: 90 });
	});

	it("JPEG：跳过 APP 段后从 SOF0 读取宽高", () => {
		const jpeg = bytes(
			[0xff, 0xd8],
			// APP0 段（长度 6）
			[0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46],
			// SOF0：length=17, precision=8, height=1000, width=1600
			[0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0xe8, 0x06, 0x40, 0x03],
			// SOS
			[0xff, 0xda, 0x00, 0x02],
		);
		expect(parseImageSize(jpeg)).toEqual({ width: 1600, height: 1000 });
	});

	it("JPEG：无 SOF 段时返回 null", () => {
		const jpeg = bytes([0xff, 0xd8], [0xff, 0xda, 0x00, 0x02]);
		expect(parseImageSize(jpeg)).toBeNull();
	});

	it("WebP VP8（有损）：从起始码后读 14 位宽高", () => {
		const webp = bytes(
			ascii("RIFF"),
			u32le(30),
			ascii("WEBP"),
			ascii("VP8 "),
			u32le(10),
			[0, 0, 0, 0x9d, 0x01, 0x2a],
			u16le(640),
			u16le(400),
		);
		expect(parseImageSize(webp)).toEqual({ width: 640, height: 400 });
	});

	it("WebP VP8L（无损）：位域中宽高各 14 位 +1", () => {
		const width = 800;
		const height = 600;
		const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
		const webp = bytes(
			ascii("RIFF"),
			u32le(30),
			ascii("WEBP"),
			ascii("VP8L"),
			u32le(5),
			[0x2f],
			u32le(bits >>> 0),
		);
		expect(parseImageSize(webp)).toEqual({ width: 800, height: 600 });
	});

	it("WebP VP8X（扩展）：24 位宽高 +1", () => {
		const webp = bytes(
			ascii("RIFF"),
			u32le(30),
			ascii("WEBP"),
			ascii("VP8X"),
			u32le(10),
			[0, 0, 0, 0],
			[0x9f, 0x03, 0x00], // width-1 = 927 -> 928
			[0x67, 0x02, 0x00], // height-1 = 615 -> 616
		);
		expect(parseImageSize(webp)).toEqual({ width: 928, height: 616 });
	});

	it("BMP：读取 DIB 头宽高（取绝对值）", () => {
		const bmp = bytes(
			ascii("BM"),
			u32le(54),
			u32le(0),
			u32le(54),
			u32le(40),
			u32le(320),
			u32le(0xffffff00), // 高度为负（自上而下位图）
		);
		expect(parseImageSize(bmp)).toEqual({ width: 320, height: 256 });
	});

	it("SVG：优先 width/height 属性", () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="20" viewBox="0 0 60 10"></svg>`;
		expect(parseImageSize(new TextEncoder().encode(svg))).toEqual({ width: 120, height: 20 });
	});

	it("SVG：缺少 width/height 时回退 viewBox，且不误读 stroke-width", () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" stroke-width="2" viewBox="0 0 88 20"><rect /></svg>`;
		expect(parseImageSize(new TextEncoder().encode(svg))).toEqual({ width: 88, height: 20 });
	});

	it("非图片 / 截断 / HTML 错误页返回 null", () => {
		expect(parseImageSize(new TextEncoder().encode("<!doctype html><html></html>"))).toBeNull();
		expect(parseImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
		expect(parseImageSize(new TextEncoder().encode("<svg"))).toBeNull();
	});

	it("支持 ArrayBuffer 入参", () => {
		const png = bytes(
			[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
			u32be(13),
			ascii("IHDR"),
			u32be(10),
			u32be(20),
		);
		expect(parseImageSize(png.buffer as ArrayBuffer)).toEqual({ width: 10, height: 20 });
	});
});
