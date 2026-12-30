import { describe, it, expect, afterEach, beforeEach } from "vitest";
// 直接引用 mock 模块而非 "obsidian" 别名：tsc 按真实 obsidian 类型检查，
// 那里没有 mock 提供的 lastShown / items 等测试辅助字段。
import { Menu } from "../../../test/mocks/obsidian";
import { PluginListEnhancer } from "./plugin-list-enhancer";
import type { ManageStorePort } from "./manage-store";
import { addGroup, createDefaultManageSettings } from "@domain/manage/group";
import { setMeta } from "@domain/manage/plugin-meta";
import type { ManageSettings } from "@domain/manage/types";

/** 构造与 Obsidian「已安装插件」一致的 DOM 结构（选择器来自原生实现） */
function buildDom(): HTMLElement {
	const root = document.createElement("div");
	// 结构对齐 Obsidian 1.16 真实已安装插件行：版本/作者内嵌在 .setting-item-name 里，
	// .setting-item-description 是插件简介。
	root.innerHTML = `
		<div class="setting-group mod-list">
			<div class="setting-group-search"></div>
			<div class="setting-item setting-item-heading">
				<div class="setting-item-control"></div>
			</div>
			<div class="setting-items">
				<div class="setting-item" data-plugin-id="alpha">
					<div class="setting-item-info">
						<div class="setting-item-name">Alpha Plugin <span class="u-muted u-small">v1.0.0</span> <span class="u-muted u-small">作者：Someone</span></div>
						<div class="setting-item-description">Alpha desc</div>
					</div>
					<div class="setting-item-control">
						<div class="checkbox-container is-enabled"></div>
						<button>更新</button>
					</div>
				</div>
				<div class="setting-item" data-plugin-id="beta">
					<div class="setting-item-info">
						<div class="setting-item-name">Beta Plugin <span class="u-muted u-small">v2.0.0</span> <span class="u-muted u-small">作者：Other</span></div>
						<div class="setting-item-description">Beta desc</div>
					</div>
					<div class="setting-item-control">
						<div class="checkbox-container"></div>
						<button>更新</button>
					</div>
				</div>
			</div>
		</div>
	`;
	document.body.appendChild(root);
	return root;
}

function createStore(
	initial?: Partial<ManageSettings>,
	opts: {
		nameDisplay?: "translated" | "original" | "both";
		translated?: Record<string, string>;
		requests?: string[];
		/** manifest 里的英文原名；缺省回退到测试 DOM 里的名称 */
		originals?: Record<string, string>;
		/** 记录 saveFilterState 的调用，用于验证「未变化不落盘」 */
		savedFilter?: Array<{ keyword: string; group: string; status: string }>;
	} = {},
): ManageStorePort {
	let settings: ManageSettings = { ...createDefaultManageSettings(), ...initial };
	return {
		get settings() {
			return settings;
		},
		nameDisplay: opts.nameDisplay ?? "translated",
		cachedTranslatedName: (id) => opts.translated?.[id],
		originalName: (id) => opts.originals?.[id],
		requestTranslatedName: (id) => {
			opts.requests?.push(id);
		},
		saveGroups(groups, colors) {
			settings.pluginGroups = groups;
			settings.pluginGroupColors = colors;
		},
		saveMeta(id, patch) {
			settings.pluginMeta = setMeta(settings.pluginMeta, id, patch);
		},
		saveFilterState(state) {
			opts.savedFilter?.push(state);
		},
		replaceMeta(meta) {
			settings.pluginMeta = meta;
		},
		installedIds: () => ["alpha", "beta"],
	};
}

function rows(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(".setting-items > .setting-item"));
}

beforeEach(() => {
	Menu.lastShown = null;
});

afterEach(() => {
	document.body.innerHTML = "";
});

describe("PluginListEnhancer", () => {
	it("为每行注入备注与分组按钮", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);

		for (const row of rows(root)) {
			expect(row.querySelector(".cpm-note-field")).not.toBeNull();
			expect(row.querySelector(".cpm-group-btn")).not.toBeNull();
		}
	});

	it("筛选态未变化时不重复落盘（打开设置页不再每次写整份设置）", () => {
		const savedFilter: Array<{ keyword: string; group: string; status: string }> = [];
		const root = buildDom();
		const store = createStore(undefined, { savedFilter });
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);
		const firstCount = savedFilter.length;
		// 反复增强（模拟 reconcile 多次触发）不应再写盘
		enhancer.enhance(root);
		enhancer.enhance(root);
		expect(savedFilter.length).toBe(firstCount);
	});

	it("重复增强保持幂等（不重复注入）", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);
		enhancer.enhance(root);
		enhancer.enhance(root);

		const first = rows(root)[0];
		expect(first.querySelectorAll(".cpm-note-field").length).toBe(1);
		expect(first.querySelectorAll(".cpm-group-btn").length).toBe(1);
	});

	it("已有分组的插件显示徽标，且徽标不污染插件名", () => {
		const groups = addGroup(createDefaultManageSettings().pluginGroups, "写作")!.groups;
		const store = createStore({
			pluginGroups: groups,
			pluginMeta: { alpha: { group: "1", remark: "" } },
		});
		const root = buildDom();
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);

		const alphaName = rows(root)[0].querySelector<HTMLElement>(".setting-item-name")!;
		expect(alphaName.querySelector(".cpm-group-badge")?.textContent).toBe("写作");
		// 名称提取会剔除注入元素，避免徽标文字被当成插件名参与搜索
		expect(alphaName.textContent).toContain("Alpha Plugin");
	});

	it("关键词筛选隐藏不匹配的行", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);

		const input = root.querySelector<HTMLInputElement>(".cpm-filter-keyword")!;
		input.value = "alpha";
		input.dispatchEvent(new Event("input"));

		const [alpha, beta] = rows(root);
		expect(alpha.classList.contains("cpm-filtered-out")).toBe(false);
		expect(beta.classList.contains("cpm-filtered-out")).toBe(true);
	});

	it("状态筛选只显示已启用的插件", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);

		// 状态筛选现为原生下拉，不再用 data-status 循环按钮
		const statusSelect = root.querySelector<HTMLSelectElement>("select.cpm-filter-status")!;
		statusSelect.value = "enabled";
		statusSelect.dispatchEvent(new Event("change"));

		const [alpha, beta] = rows(root);
		expect(alpha.classList.contains("cpm-filtered-out")).toBe(false);
		expect(beta.classList.contains("cpm-filtered-out")).toBe(true);
	});

	it("分组变化后重画，徽标随之更新", () => {
		const groups = addGroup(createDefaultManageSettings().pluginGroups, "写作")!.groups;
		const store = createStore({ pluginGroups: groups });
		const root = buildDom();
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);
		expect(rows(root)[0].querySelector(".cpm-group-badge")).toBeNull();

		store.saveMeta("alpha", { group: "1" });
		enhancer.refreshRows();
		expect(rows(root)[0].querySelector(".cpm-group-badge")?.textContent).toBe("写作");
	});

	it("点击分组按钮弹出菜单，选中后写回元数据并刷新徽标", () => {
		const groups = addGroup(createDefaultManageSettings().pluginGroups, "写作")!.groups;
		const store = createStore({ pluginGroups: groups });
		const root = buildDom();
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);

		const button = rows(root)[0].querySelector<HTMLButtonElement>(".cpm-group-btn")!;
		button.click();

		const menu = Menu.lastShown;
		expect(menu).not.toBeNull();
		// 「全部」是筛选概念，不应作为可分配的分组出现
		expect(menu!.items.map((i) => i.title)).toEqual(["写作", "其他"]);

		menu!.items.find((i) => i.title === "写作")!.cb!();
		expect(store.settings.pluginMeta.alpha.group).toBe("1");
		expect(rows(root)[0].querySelector(".cpm-group-badge")?.textContent).toBe("写作");
	});

	it("分组按钮点击失败时不影响页面（异常被吞掉）", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);
		const button = rows(root)[0].querySelector<HTMLButtonElement>(".cpm-group-btn")!;
		expect(() => button.click()).not.toThrow();
	});

	it("cleanup 后不留任何注入痕迹", () => {
		const root = buildDom();
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		enhancer.enhance(root);
		enhancer.cleanup();

		expect(root.querySelectorAll("[data-cpm-owned]").length).toBe(0);
		expect(root.querySelectorAll(".cpm-filtered-out").length).toBe(0);
	});

	it("目标结构缺失时静默跳过，不抛错", () => {
		const root = document.createElement("div");
		root.innerHTML = "<div>not a settings page</div>";
		const enhancer = new PluginListEnhancer(createStore(), { onManageGroups: () => {} });
		expect(() => enhancer.enhance(root)).not.toThrow();
	});
});

describe("插件译名显示（nameDisplay=both）", () => {
	it("译名小字插在名称行末尾（版本/作者之后），不污染简介行", () => {
		const root = buildDom();
		const store = createStore(undefined, { nameDisplay: "both", translated: { alpha: "阿尔法" } });
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		const alpha = rows(root)[0];
		const nameEl = alpha.querySelector(".setting-item-name")!;
		const descEl = alpha.querySelector(".setting-item-description")!;
		expect(nameEl.textContent).toContain("Alpha Plugin");
		expect(nameEl.textContent).toContain("作者：Someone");
		// 译名落在名称行内（跟随作者），简介行保持原样
		expect(nameEl.querySelector(".cpm-name-zh")!.textContent).toBe("阿尔法");
		expect(descEl.querySelector(".cpm-name-zh")).toBeNull();
		expect(descEl.textContent).toBe("Alpha desc");
		expect(rows(root)[1].querySelector(".cpm-name-zh")).toBeNull();
	});

	it("旧版误插在简介行的译名小字会搬回名称行", () => {
		const root = buildDom();
		const alpha = rows(root)[0];
		const stale = document.createElement("span");
		stale.className = "cpm-name-zh";
		stale.setAttribute("data-cpm-owned", "plugin-row");
		stale.textContent = "阿尔法";
		alpha.querySelector(".setting-item-description")!.appendChild(stale);

		const store = createStore(undefined, { nameDisplay: "both", translated: { alpha: "阿尔法" } });
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		const nameEl = rows(root)[0].querySelector(".setting-item-name")!;
		expect(nameEl.querySelectorAll(".cpm-name-zh").length).toBe(1);
		expect(rows(root)[0].querySelectorAll(".cpm-name-zh").length).toBe(1);
		expect(rows(root)[0].querySelector(".setting-item-description")!.querySelector(".cpm-name-zh")).toBeNull();
	});

	it("缺译名时请求自动补翻，且不注入空占位", () => {
		const requests: string[] = [];
		const root = buildDom();
		const store = createStore(undefined, { nameDisplay: "both", translated: {}, requests });
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		expect(root.querySelector(".cpm-name-zh")).toBeNull();
		expect(requests).toEqual(["alpha", "beta"]);
	});

	it("译名到达后（再次 enhance）自动回填，且不再重复请求", () => {
		const requests: string[] = [];
		const translated: Record<string, string> = {};
		const root = buildDom();
		const store = createStore(undefined, { nameDisplay: "both", translated, requests });
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);
		expect(requests).toEqual(["alpha", "beta"]);

		translated.alpha = "阿尔法";
		requests.length = 0;
		enhancer.enhance(root);
		expect(rows(root)[0].querySelector(".cpm-name-zh")!.textContent).toBe("阿尔法");
		// alpha 已有译名不再请求；beta 仍未译 → 继续请求（真实 store 对在途/失败去重，不会重复打接口）
		expect(requests).toEqual(["beta"]);
	});

	it("名称行已含中文（原名即中文，或被其他插件译过）→ 不追加译名也不请求补翻", () => {
		const requests: string[] = [];
		const root = buildDom();
		// 模拟 i18n+ 等把 alpha 的名称翻成中文后的 DOM（版本/作者仍在 u-muted span 里）
		rows(root)[0].querySelector(".setting-item-name")!.innerHTML =
			'阿尔法插件 <span class="u-muted u-small">v1.0.0</span> <span class="u-muted u-small">作者：Someone</span>';
		const store = createStore(undefined, {
			nameDisplay: "both",
			translated: { alpha: "阿尔法" },
			requests,
		});
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		expect(rows(root)[0].querySelector(".cpm-name-zh")).toBeNull();
		// beta 是英文名 → 仍需补翻，且请求用的是干净显示名（不含版本 / 作者）
		expect(requests).toEqual(["beta"]);
	});

	it("名称已被设置页翻译改成中文 → 按 manifest 原名还原并并列显示译名", () => {
		const requests: string[] = [];
		const root = buildDom();
		// 模拟「设置页翻译」开启：组件通道把 alpha 的名称改写成了中文
		rows(root)[0].querySelector(".setting-item-name")!.innerHTML =
			'阿尔法插件 <span class="u-muted u-small">v1.0.0</span> <span class="u-muted u-small">作者：Someone</span>';
		const store = createStore(undefined, {
			nameDisplay: "both",
			translated: { alpha: "阿尔法插件" },
			originals: { alpha: "Alpha Plugin" },
			requests,
		});
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		const nameEl = rows(root)[0].querySelector(".setting-item-name")!;
		// 原名被还原
		expect(nameEl.textContent).toContain("Alpha Plugin");
		expect(nameEl.textContent).toContain("作者：Someone");
		// 译名以并列小字出现
		expect(nameEl.querySelector(".cpm-name-zh")!.textContent).toBe("阿尔法插件");
		expect(requests).toEqual(["beta"]);
	});

	it("退出 both 模式 → 移除译名小字并把名称写回译文", () => {
		const root = buildDom();
		const opts = {
			nameDisplay: "both" as "both" | "translated",
			translated: { alpha: "阿尔法插件" },
			originals: { alpha: "Alpha Plugin" },
		};
		rows(root)[0].querySelector(".setting-item-name")!.innerHTML =
			'阿尔法插件 <span class="u-muted u-small">v1.0.0</span>';
		const store = createStore(undefined, opts);
		const enhancer = new PluginListEnhancer(store, { onManageGroups: () => {} });
		enhancer.enhance(root);
		expect(rows(root)[0].querySelector(".cpm-name-zh")).not.toBeNull();

		Object.defineProperty(store, "nameDisplay", { get: () => opts.nameDisplay, configurable: true });
		opts.nameDisplay = "translated";
		enhancer.refreshNameTranslations();

		const nameEl = rows(root)[0].querySelector(".setting-item-name")!;
		expect(nameEl.querySelector(".cpm-name-zh")).toBeNull();
		expect(nameEl.textContent).toContain("阿尔法插件");
	});

	it("非 both 模式既不显示译名也不请求补翻", () => {
		const requests: string[] = [];
		const root = buildDom();
		const store = createStore(undefined, {
			nameDisplay: "translated",
			translated: { alpha: "阿尔法" },
			requests,
		});
		new PluginListEnhancer(store, { onManageGroups: () => {} }).enhance(root);

		expect(root.querySelector(".cpm-name-zh")).toBeNull();
		expect(requests).toHaveLength(0);
	});
});
