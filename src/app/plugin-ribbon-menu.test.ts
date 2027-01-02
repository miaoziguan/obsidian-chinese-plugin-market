import { describe, it, expect, vi, beforeEach } from "vitest";
// 直接引用测试桩：`lastShown` 是 mock 的观测口，真实 obsidian 类型里没有它
import { Menu } from "../../test/mocks/obsidian";
import { makeT } from "@shared/i18n";
import ChinesePluginMarketPlugin from "@app/plugin";
import type { PluginProfile } from "@ui/view/translator-view";

/**
 * showRibbonMenu —— 点击丝带图标弹出的操作菜单。
 *
 * 曾经的问题：组合项用「应用组合：name」+ switch 图标，读起来像分类标题而不是动作，
 * 用户反馈「找不到应用组合的入口」。现在标题改为「应用 name」+ play 图标。
 *
 * 这里锁定菜单结构（顺序、图标、是否出现 profile 段）与各动作的路由，
 * 避免后续加减菜单项时把已有的动作挤掉。
 */
const t = makeT();

const profile = (name: string): PluginProfile =>
	({ name, ids: [], disabledIds: [], settings: {} }) as unknown as PluginProfile;

function makePlugin(profiles: PluginProfile[] = []) {
	const plugin = new ChinesePluginMarketPlugin({} as never, {} as never);
	const openTranslatorView = vi.fn(async () => {});
	const applyProfile = vi.fn(async () => {});
	const recordBetaInstall = vi.fn();
	const settingOpen = vi.fn();
	const settingOpenTabById = vi.fn();
	const onChange = vi.fn();
	const buttonEl = document.createElement("div");
	const ribbonItem = { id: "chinese-plugin-market:插件搜索", hidden: false, buttonEl };
	const leftRibbon = { items: [ribbonItem], onChange };
	const addRibbonIcon = vi.fn(() => buttonEl);
	Object.assign(plugin, {
		manifest: { id: "chinese-plugin-market" },
		settings: { profiles },
		openTranslatorView,
		applyProfile,
		recordBetaInstall,
		addRibbonIcon,
		app: { setting: { open: settingOpen, openTabById: settingOpenTabById }, workspace: { leftRibbon } },
	});
	return { plugin, openTranslatorView, applyProfile, recordBetaInstall, settingOpen, settingOpenTabById, leftRibbon, ribbonItem, onChange, addRibbonIcon, buttonEl };
}

const showMenu = (plugin: unknown) =>
	(plugin as { showRibbonMenu(ev: MouseEvent): void }).showRibbonMenu({} as MouseEvent);

beforeEach(() => {
	Menu.lastShown = null;
	vi.clearAllMocks();
});

describe("showRibbonMenu：结构与顺序", () => {
	it("没有组合时不含组合段（不渲染空分组）", () => {
		const { plugin } = makePlugin();
		showMenu(plugin);

		const titles = Menu.lastShown!.items.map((i) => i.title);
		expect(titles).toEqual([t("app.search"), t("directInstall.menu"), t("beta.title.theme"), t("ribbon.settings")]);
	});

	it("有组合时在搜索与直装之间插入组合项", () => {
		const { plugin } = makePlugin([profile("写作"), profile("开发")]);
		showMenu(plugin);

		const titles = Menu.lastShown!.items.map((i) => i.title);
		expect(titles[0]).toBe(t("app.search"));
		expect(titles[1]).toBe(t("ribbon.applyProfile", { name: "写作" }));
		expect(titles[2]).toBe(t("ribbon.applyProfile", { name: "开发" }));
		expect(titles[3]).toBe(t("directInstall.menu"));
	});

	it("各动作使用稳定图标（避免用户靠文字找人）", () => {
		const { plugin } = makePlugin([profile("写作")]);
		showMenu(plugin);

		const icons = Menu.lastShown!.items.map((i) => i.icon);
		expect(icons).toEqual(["languages", "play", "download", "palette", "gear"]);
	});

	it("菜单确实被弹出（不是只构造了实例）", () => {
		const { plugin } = makePlugin();
		showMenu(plugin);
		expect(Menu.lastShown).not.toBeNull();
		expect(Menu.lastShown!.items.length).toBeGreaterThan(0);
	});
});

describe("showRibbonMenu：动作路由", () => {
	const findByTitle = (title: string) => Menu.lastShown!.items.find((i) => i.title === title);

	it("「搜索」打开市场视图", () => {
		const { plugin, openTranslatorView } = makePlugin();
		showMenu(plugin);

		findByTitle(t("app.search"))!.cb!();

		expect(openTranslatorView).toHaveBeenCalledTimes(1);
	});

	it("组合项应用到对应的组合（不是第一个组合）", () => {
		const profiles = [profile("写作"), profile("开发")];
		const { plugin, applyProfile } = makePlugin(profiles);
		showMenu(plugin);

		findByTitle(t("ribbon.applyProfile", { name: "开发" }))!.cb!();

		expect(applyProfile).toHaveBeenCalledWith(profiles[1]);
	});

	it("「设置」跳转到本插件设置页（内部 API 缺失时静默）", () => {
		const { plugin, settingOpen, settingOpenTabById } = makePlugin();
		showMenu(plugin);

		findByTitle(t("ribbon.settings"))!.cb!();

		expect(settingOpen).toHaveBeenCalled();
		expect(settingOpenTabById).toHaveBeenCalledWith("chinese-plugin-market");
	});

	it("app.setting 不存在时点击设置不抛错（半官方 API 可能缺失）", () => {
		const { plugin } = makePlugin();
		Object.assign(plugin, { app: {} });
		showMenu(plugin);

		expect(() => findByTitle(t("ribbon.settings"))!.cb!()).not.toThrow();
	});

	it("再次点击侧栏图标收起菜单而非重开（pointerdown 时 Obsidian 已关闭旧菜单）", () => {
		const { plugin } = makePlugin();
		const p = plugin as unknown as {
			createRibbonIcon(): HTMLElement;
			showRibbonMenu(ev: MouseEvent): void;
		};
		const el = p.createRibbonIcon();
		p.showRibbonMenu({} as MouseEvent);
		const first = Menu.lastShown;
		expect(first).not.toBeNull();
		// 模拟第二次点击：先 pointerdown（此时菜单还开着），随后 Obsidian 关闭菜单，最后 click 回调
		el.dispatchEvent(new MouseEvent("pointerdown"));
		first!.hide();
		p.showRibbonMenu({} as MouseEvent);
		expect(Menu.lastShown).toBe(first);
		// 菜单关闭后再点一次可正常重新打开
		p.showRibbonMenu({} as MouseEvent);
		expect(Menu.lastShown).not.toBe(first);
	});

	it("setRibbonIconVisible：关闭/开启共享原生 hidden 状态并即时保存", () => {
		const { plugin, ribbonItem, onChange, addRibbonIcon, buttonEl } = makePlugin();
		(plugin as unknown as { setRibbonIconVisible(v: boolean): void }).setRibbonIconVisible(false);
		expect(ribbonItem.hidden).toBe(true);
		expect(onChange).toHaveBeenCalledWith(true);
		expect((plugin as unknown as { ribbonEl: unknown }).ribbonEl).toBeNull();
		(plugin as unknown as { setRibbonIconVisible(v: boolean): void }).setRibbonIconVisible(true);
		expect(ribbonItem.hidden).toBe(false);
		expect(addRibbonIcon).not.toHaveBeenCalled();
		expect((plugin as unknown as { ribbonEl: unknown }).ribbonEl).toBe(buttonEl);
		expect(onChange).toHaveBeenCalledTimes(2);
	});

	it("setRibbonIconVisible：ribbon 条目缺失时重新注册图标", () => {
		const { plugin, leftRibbon, addRibbonIcon, buttonEl } = makePlugin();
		leftRibbon.items = [];
		(plugin as unknown as { setRibbonIconVisible(v: boolean): void }).setRibbonIconVisible(true);
		expect(addRibbonIcon).toHaveBeenCalledWith("languages", "插件搜索", expect.any(Function));
		expect((plugin as unknown as { ribbonEl: unknown }).ribbonEl).toBe(buttonEl);
	});

	it("直装项存在且绑定了点击回调（点击会弹直装模态，这里不断言其内部）", () => {
		const { plugin } = makePlugin();
		showMenu(plugin);

		expect(findByTitle(t("directInstall.menu"))!.cb).toBeTypeOf("function");
		expect(findByTitle(t("beta.title.theme"))!.cb).toBeTypeOf("function");
	});
});
