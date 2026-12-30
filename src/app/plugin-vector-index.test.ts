import { describe, it, expect, vi, beforeEach } from "vitest";
import ChinesePluginMarketPlugin from "@app/plugin";

/**
 * 补 app/plugin.ts 的 loadVectorIndex 尾部（3327-3345）：向量索引加载的兜底与旧版迁移分支。
 *
 * 既有 plugin*.test.ts 没驱动这个方法，错误模式是「空库/无 SQLite 时向量索引状态错乱、
 * 异常后没兜底为 null 导致搜索崩溃」。
 *
 * 手法：ensureVectorStore / loadLegacyVectorIndex / saveVectorIndex 经 Object.assign 打桩，
 * 直接调私有方法（AnyPlugin 转型），覆盖：空库但有旧版 → 迁移并落盘；空库且无旧版 → null；
 * SQLite 不可用（store 为 null）→ 退化为旧版内存索引；getAllVecs 抛错 → catch 兜底 null。
 */

type AnyPlugin = Record<string, any>;

function makePlugin(extra: Record<string, any> = {}) {
	const translator = {
		setVectorIndex: vi.fn(),
		getVectorIndex: vi.fn(() => ({ ids: [], vectors: [] })),
	};
	const plugin = new ChinesePluginMarketPlugin({} as never, {} as never);
	Object.assign(plugin, {
		manifest: { id: "chinese-plugin-market", version: "1.0.0" },
		app: { vault: { adapter: { exists: vi.fn(), read: vi.fn(), readBinary: vi.fn() } } },
		translator,
		ensureVectorStore: vi.fn(),
		loadLegacyVectorIndex: vi.fn(async () => null),
		saveVectorIndex: vi.fn(async () => {}),
		...extra,
	});
	return plugin;
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("loadVectorIndex 尾部兜底 / 旧版迁移（3327-3345）", () => {
	it("空库但有旧版索引 → 迁移进 SQLite 并落盘", async () => {
		const legacy = { ids: ["a", "b"], vectors: [] as number[][] };
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecs: vi.fn(() => new Map()) })),
			loadLegacyVectorIndex: vi.fn(async () => legacy),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect((plugin as AnyPlugin).translator.setVectorIndex).toHaveBeenCalledWith(legacy);
		expect((plugin as AnyPlugin).saveVectorIndex).toHaveBeenCalled();
	});

	it("空库且无旧版索引 → 置 null（不落盘）", async () => {
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecs: vi.fn(() => new Map()) })),
			loadLegacyVectorIndex: vi.fn(async () => null),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect((plugin as AnyPlugin).translator.setVectorIndex).toHaveBeenCalledWith(null);
		expect((plugin as AnyPlugin).saveVectorIndex).not.toHaveBeenCalled();
	});

	it("SQLite 不可用（store 为 null）→ 退化为旧版内存索引", async () => {
		const legacy = { ids: ["a"], vectors: [] as number[][] };
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => null),
			loadLegacyVectorIndex: vi.fn(async () => legacy),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect((plugin as AnyPlugin).translator.setVectorIndex).toHaveBeenCalledWith(legacy);
	});

	it("存在 getAllVecsChunked 时优先分片读取（不调用同步 getAllVecs）", async () => {
		const getAllVecs = vi.fn(() => { throw new Error("同步版不应被调用"); });
		const getAllVecsChunked = vi.fn(async (_size?: number, onChunk?: (chunk: Map<string, Float32Array>) => void | Promise<void>) => {
			const chunk = new Map([["a", new Float32Array([3, 4])]]);
			await onChunk?.(chunk);
			return chunk;
		});
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecs, getAllVecsChunked, getMeta: () => "" })),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect(getAllVecsChunked).toHaveBeenCalled();
		expect(getAllVecs).not.toHaveBeenCalled();
		const idx = (plugin as AnyPlugin).translator.setVectorIndex.mock.calls[0][0];
		expect(idx.ids).toEqual(["a"]);
		// 归一化仍生效（模长从 5 归一为 1）
		const v = idx.vectors[0] as Float32Array;
		expect(Math.hypot(v[0], v[1])).toBeCloseTo(1, 5);
	});

	it("分片路径归一化覆盖零向量/单位向量/非单位向量三种情况", async () => {
		const chunk = new Map<string, Float32Array>([
			["zero", new Float32Array([0, 0])],
			["unit", new Float32Array([1, 0])],
			["raw", new Float32Array([3, 4])],
		]);
		const getAllVecsChunked = vi.fn(async (_size?: number, onChunk?: (c: Map<string, Float32Array>) => void | Promise<void>) => {
			await onChunk?.(chunk);
			return chunk;
		});
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecsChunked, getMeta: () => "" })),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		const idx = (plugin as AnyPlugin).translator.setVectorIndex.mock.calls[0][0];
		expect(idx.ids).toEqual(["zero", "unit", "raw"]);
		expect(Array.from(idx.vectors[0])).toEqual([0, 0]);
		expect(Array.from(idx.vectors[1])).toEqual([1, 0]);
		expect(Math.hypot(idx.vectors[2][0], idx.vectors[2][1])).toBeCloseTo(1, 5);
	});

	it("分片路径读空库 → 走旧版迁移兜底", async () => {
		const getAllVecsChunked = vi.fn(async () => new Map());
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecsChunked, getMeta: () => "" })),
			loadLegacyVectorIndex: vi.fn(async () => null),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect(getAllVecsChunked).toHaveBeenCalled();
		expect((plugin as AnyPlugin).translator.setVectorIndex).toHaveBeenCalledWith(null);
	});

	it("getAllVecs 抛错 → catch 兜底置 null", async () => {
		const plugin = makePlugin({
			ensureVectorStore: vi.fn(async () => ({ getAllVecs: vi.fn(() => { throw new Error("boom"); }) })),
		});
		await (plugin as AnyPlugin).loadVectorIndex();
		expect((plugin as AnyPlugin).translator.setVectorIndex).toHaveBeenCalledWith(null);
	});
});
