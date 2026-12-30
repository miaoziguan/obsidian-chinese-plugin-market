import { describe, it, expect, vi, beforeEach } from "vitest";
import ChinesePluginMarketPlugin from "@app/plugin";

/**
 * 补 app/plugin.ts 的两个分组/管理 store 工厂——createManageStore（1728-1759，private）与
 * createGroupManageStore（1558-1581）。既有测试只把它们的消费者（设置页集成、GroupManagementModal）
 * 当桩，从没真正调用过工厂产出的 saveMeta/replaceMeta/saveGroups/saveFilterState/installedIds 回调，
 * 错误模式是「设置页里改分组元信息、保存筛选状态后不落盘、已装插件列表取不到」。
 *
 * 手法：settings.manage 与 flushSaveSettings 经 Object.assign 打桩（避免真实写盘）；app 留空，
 * asAppInternals(app).plugins?.manifests 退化为 {}（installedIds 返回 []）；私人方法经 AnyPlugin 转型访问。
 * 本方法自包含，无需 onload。本轮绝不碰已有测试文件。
 */

type AnyPlugin = Record<string, any>;

function makePlugin(extra: Record<string, any> = {}) {
	const plugin = new ChinesePluginMarketPlugin({} as never, {} as never);
	Object.assign(plugin, {
		manifest: { id: "chinese-plugin-market", version: "1.0.0" },
		app: {},
		settings: {
			manage: {
				pluginMeta: {},
				cssMeta: {},
				pluginGroups: [],
				cssGroups: [],
				pluginGroupColors: {},
				cssGroupColors: {},
				filterState: {},
			},
		},
		flushSaveSettings: vi.fn(),
		// saveFilterState 走 300ms 防抖 saveSettings，测试替身不触发真实落盘链路
		saveSettings: vi.fn(),
		...extra,
	});
	return plugin;
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("分组/管理 store 工厂（1728-1581）", () => {
	it("createManageStore：整方法 + 各回调（覆盖 1734-1757 含 1743-1749）", () => {
		const plugin = makePlugin();
		const store = (plugin as AnyPlugin).createManageStore();
		expect(store.settings).toBe((plugin as AnyPlugin).settings.manage);
		store.saveMeta("id1", { foo: "bar" });
		expect((plugin as AnyPlugin).flushSaveSettings).toHaveBeenCalled();
		store.replaceMeta({ a: 1 });
		expect((plugin as AnyPlugin).settings.manage.pluginMeta).toEqual({ a: 1 });
		store.saveGroups([], {});
		store.saveFilterState({ x: 1 });
		expect(store.installedIds()).toEqual([]);
	});

	it("createManageStore：译名模式 / 已缓存译名读取 / 自动补翻去重与刷新", async () => {
		const translatePlugin = vi.fn(async () => ({
			translatedName: "乙",
			translatedDesc: "",
			source: "online" as const,
		}));
		const plugin = makePlugin({
			settings: {
				nameDisplay: "both",
				manage: {
					pluginMeta: {},
					cssMeta: {},
					pluginGroups: [],
					cssGroups: [],
					pluginGroupColors: {},
					cssGroupColors: {},
					filterState: {},
				},
			},
			translator: {
				cache: { a: { translatedName: "甲", translatedDesc: "", source: "online" } },
				translatePlugin,
			},
			settingsIntegration: { requestNameTranslationRefresh: vi.fn() },
		});
		const store = (plugin as AnyPlugin).createManageStore();
		expect(store.nameDisplay).toBe("both");
		expect(store.originalName("b")).toBeUndefined();
		expect(store.cachedTranslatedName("a")).toBe("甲");
		expect(store.cachedTranslatedName("missing")).toBeUndefined();

		// 已有译名的插件不再补翻
		store.requestTranslatedName("a", "A");
		expect(translatePlugin).not.toHaveBeenCalled();
		// 未译插件补翻，且重复请求去重
		store.requestTranslatedName("b", "B");
		store.requestTranslatedName("b", "B");
		expect(translatePlugin).toHaveBeenCalledTimes(1);
		expect(translatePlugin).toHaveBeenCalledWith({
			id: "b",
			name: "b",
			description: "",
			author: "",
		});

		// 译文完成后合并刷新一次列表
		await new Promise((r) => window.setTimeout(r, 120));
		expect((plugin as AnyPlugin).settingsIntegration.requestNameTranslationRefresh).toHaveBeenCalledTimes(1);
	});

	it("cachedTranslatedName：译名与原名相同视为无译名（避免并列模式重复显示）", () => {
		const plugin = makePlugin({
			app: { plugins: { manifests: { p: { id: "p", name: "中文名" } } } },
			translator: {
				cache: { p: { translatedName: "中文名", translatedDesc: "", source: "online" } },
				translatePlugin: vi.fn(),
			},
		});
		const store = (plugin as AnyPlugin).createManageStore();
		expect(store.cachedTranslatedName("p")).toBeUndefined();
	});

	it("createManageStore：补翻失败/原样回显记忆 + 清单字段缺省兜底", async () => {
		const translatePlugin = vi.fn()
			.mockResolvedValueOnce({ source: "original", translatedName: "X" })
			.mockRejectedValueOnce(new Error("offline"));
		const plugin = makePlugin({
			app: {
				plugins: {
					manifests: {
						fail1: { id: "fail1", name: "Fail1", description: "d", author: "a" },
						fail2: { id: "fail2", name: 123, description: null, author: undefined },
					},
				},
			},
			translator: { cache: {}, translatePlugin },
			settingsIntegration: { requestNameTranslationRefresh: vi.fn() },
		});
		const store = (plugin as AnyPlugin).createManageStore();
		store.requestTranslatedName("fail1");
		store.requestTranslatedName("fail1"); // 失败记忆去重
		store.requestTranslatedName("fail2");
		await new Promise((r) => window.setTimeout(r, 120));
		expect(translatePlugin).toHaveBeenCalledTimes(2);
		expect(translatePlugin.mock.calls[1][0]).toEqual({
			id: "fail2", name: "fail2", description: "", author: "",
		});
		expect((plugin as AnyPlugin).settingsIntegration.requestNameTranslationRefresh).toHaveBeenCalledTimes(1);
	});

	it("cachedTranslatedName / originalName 覆盖无缓存、original、空译名、原名缺失", () => {
		const plugin = makePlugin({
			app: { plugins: { manifests: { good: { name: "Good" }, blank: { name: "   " } } } },
			translator: {
				cache: {
					orig: { translatedName: "译", source: "original" },
					blank: { translatedName: "   ", source: "online" },
					good: { translatedName: "好", source: "online" },
				},
			},
		});
		const store = (plugin as AnyPlugin).createManageStore();
		expect(store.cachedTranslatedName("missing")).toBeUndefined();
		expect(store.cachedTranslatedName("orig")).toBeUndefined();
		expect(store.cachedTranslatedName("blank")).toBeUndefined();
		expect(store.cachedTranslatedName("good")).toBe("好");
		expect(store.originalName("good")).toBe("Good");
		expect(store.originalName("blank")).toBeUndefined();
		expect(store.originalName("missing")).toBeUndefined();
	});

	it("createGroupManageStore：saveMeta/replaceMeta 回调（覆盖 1572-1578）", () => {
		const plugin = makePlugin();
		const store = (plugin as AnyPlugin).createGroupManageStore("favorites");
		store.saveMeta("id2", { v: 1 });
		expect((plugin as AnyPlugin).flushSaveSettings).toHaveBeenCalled();
		store.replaceMeta({ b: 2 });
		expect((plugin as AnyPlugin).settings.manage.pluginMeta).toEqual({ b: 2 });
	});
});
