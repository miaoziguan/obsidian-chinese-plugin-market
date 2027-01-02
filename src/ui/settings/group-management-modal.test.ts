/**
 * GroupManagementModal 测试：验证「管理分组」模态框（对齐参考插件交互）。
 */

import { describe, it, expect, afterEach } from "vitest";
import { GroupManagementModal } from "./group-management-modal";
import type { App } from "obsidian";
import type { GroupManageStore } from "./group-manage-store";
import type { PluginMetaEntry } from "@domain/manage/types";

function createStore(
	initial: {
		groups?: Record<string, string>;
		colors?: Record<string, string>;
		meta?: Record<string, PluginMetaEntry>;
		order?: string[];
	} = {},
) {
	let groups = initial.groups ?? { all: "全部", other: "其他" };
	let colors = initial.colors ?? {};
	let meta = initial.meta ?? {};
	let order = initial.order ?? [];
	const store: GroupManageStore = {
		type: "plugin",
		getGroups: () => groups,
		getGroupColors: () => colors,
		getMeta: () => meta,
		getGroupOrder: () => order,
		saveGroupOrder: (next) => {
			order = next;
		},
		saveGroups: (g, c) => {
			groups = g;
			colors = c;
		},
		saveMeta: () => {},
		replaceMeta: (m) => {
			meta = m;
		},
	};
	return { store, snapshot: () => ({ groups, colors, meta, order }) };
}

function openWith(store: GroupManageStore): GroupManagementModal {
	const modal = new GroupManagementModal({} as App, store);
	modal.open();
	return modal;
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("GroupManagementModal", () => {
	it("无自定义分组时显示空状态与添加输入", () => {
		const { store } = createStore();
		const modal = openWith(store);
		expect(modal.contentEl.querySelector(".cpm-group-composer input")).not.toBeNull();
		expect(modal.contentEl.querySelector(".cpm-group-empty")).not.toBeNull();
	});

	it("添加分组写入 store 并刷新列表", () => {
		const { store, snapshot } = createStore();
		const modal = openWith(store);
		const input = modal.contentEl.querySelector<HTMLInputElement>(
			".cpm-group-composer input",
		)!;
		input.value = "设计";
		modal.contentEl
			.querySelector<HTMLButtonElement>(".cpm-group-composer button")!
			.click();
		expect(Object.values(snapshot().groups)).toContain("设计");
		expect(modal.contentEl.querySelector(".cpm-group-row")).not.toBeNull();
	});

	it("重名分组不写入 store", () => {
		const { store, snapshot } = createStore();
		const modal = openWith(store);
		const input = modal.contentEl.querySelector<HTMLInputElement>(
			".cpm-group-composer input",
		)!;
		input.value = "全部";
		modal.contentEl
			.querySelector<HTMLButtonElement>(".cpm-group-composer button")!
			.click();
		expect(Object.keys(snapshot().groups).length).toBe(2);
	});

	it("删除分组把成员归位「其他」并清理颜色", () => {
		const { store, snapshot } = createStore({
			groups: { all: "全部", other: "其他", "1": "设计" },
			colors: { "1": "#ff0000" },
			meta: { "some-plugin": { group: "1", remark: "" } },
		});
		const modal = openWith(store);
		const del = modal.contentEl.querySelector<HTMLButtonElement>(
			'button[aria-label="删除"]',
		)!;
		del.click();
		expect(Object.keys(snapshot().groups)).not.toContain("1");
		expect(snapshot().meta["some-plugin"]?.group).toBe("other");
		expect(Object.keys(snapshot().colors)).not.toContain("1");
	});

	it("分组行带上下移按钮：移动后顺序落盘并重画（首行禁用上移、末行禁用下移）", () => {
		const { store, snapshot } = createStore({
			groups: { all: "全部", other: "其他", "1": "外观", "2": "数据", "3": "写作" },
		});
		const modal = openWith(store);
		const rows = () => Array.from(modal.contentEl.querySelectorAll(".cpm-group-row"));
		const btn = (row: Element, label: string) =>
			row.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
		const names = () => rows().map((r) => r.querySelector(".setting-item-name")?.textContent?.trim());
		expect(names()).toEqual(["外观", "数据", "写作"]);
		// 首行上移禁用、末行下移禁用
		expect(btn(rows()[0], "上移").disabled).toBe(true);
		expect(btn(rows()[2], "下移").disabled).toBe(true);
		// 把「外观」下移一格
		btn(rows()[0], "下移").click();
		expect(names()).toEqual(["数据", "外观", "写作"]);
		expect(snapshot().order).toEqual(["2", "1", "3"]);
		// 再把「写作」上移一格
		btn(rows()[2], "上移").click();
		expect(names()).toEqual(["数据", "写作", "外观"]);
		expect(snapshot().order).toEqual(["2", "3", "1"]);
	});

	it("分组行支持拖拽自由排序，拖完按新顺序落盘", () => {
		const { store, snapshot } = createStore({
			groups: { all: "全部", other: "其他", "1": "外观", "2": "数据", "3": "写作" },
		});
		const modal = openWith(store);
		const rows = () => Array.from(modal.contentEl.querySelectorAll<HTMLElement>(".cpm-group-row"));
		expect(rows().every((r) => r.draggable)).toBe(true);
		for (const r of rows()) r.getBoundingClientRect = () => ({ top: 0, height: 20, bottom: 20 } as DOMRect);
		const dt = () => {
			const map = new Map<string, string>();
			return {
				effectAllowed: "",
				dropEffect: "",
				setData: (k: string, v: string) => map.set(k, v),
				getData: (k: string) => map.get(k) ?? "",
			};
		};
		const withDt = (ev: Event) => Object.defineProperty(ev, "dataTransfer", { value: dt() });
		const start = new Event("dragstart", { bubbles: true });
		withDt(start);
		rows()[0].dispatchEvent(start);
		const drop = new MouseEvent("drop", { bubbles: true, cancelable: true, clientY: 5 });
		withDt(drop);
		rows()[2].dispatchEvent(drop);
		// clientY=5 落在第三行中线之前 → 插到「写作」前面
		expect(snapshot().order).toEqual(["2", "1", "3"]);
		expect(Array.from(modal.contentEl.querySelectorAll(".cpm-group-row .setting-item-name")).map((e) => e.textContent?.trim()))
			.toEqual(["数据", "外观", "写作"]);
	});

	it("空名不写入 store", () => {
		const { store, snapshot } = createStore();
		const modal = openWith(store);
		const input = modal.contentEl.querySelector<HTMLInputElement>(
			".cpm-group-composer input",
		)!;
		input.value = "   ";
		modal.contentEl
			.querySelector<HTMLButtonElement>(".cpm-group-composer button")!
			.click();
		expect(Object.keys(snapshot().groups).length).toBe(2);
	});
});
