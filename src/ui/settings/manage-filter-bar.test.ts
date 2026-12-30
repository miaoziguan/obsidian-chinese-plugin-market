import { describe, it, expect, afterEach } from "vitest";
import { ManageFilterBar } from "./manage-filter-bar";
import { GROUP_ALL } from "@domain/manage/types";

function mount(): ManageFilterBar {
	const fb = new ManageFilterBar({ onChange: () => {}, onManageGroups: () => {} });
	document.body.appendChild(fb.containerEl);
	return fb;
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("ManageFilterBar", () => {
	it("分组下拉默认含全部并选中全部", () => {
		const fb = mount();
		fb.updateGroups(
			[
				{ key: GROUP_ALL, name: "全部" },
				{ key: "1", name: "写作" },
			],
			{ [GROUP_ALL]: 3, "1": 1 },
		);
		const options = Array.from(
			fb.containerEl.querySelectorAll("select.cpm-filter-group option")
		) as HTMLOptionElement[];
		expect(options.map((o) => o.value)).toEqual([GROUP_ALL, "1"]);
		expect(fb.getState().group).toBe(GROUP_ALL);
	});

	it("分组选项签名未变时不重建下拉 DOM（避免每次 reconcile 清空重建）", () => {
		const fb = mount();
		const groups = [
			{ key: GROUP_ALL, name: "全部" },
			{ key: "1", name: "写作" },
		];
		fb.updateGroups(groups, { [GROUP_ALL]: 3, "1": 1 });
		const select = fb.containerEl.querySelector("select.cpm-filter-group") as HTMLSelectElement;
		const firstOption = select.options[0];
		// 再次用相同数据更新：应跳过重建，选项节点保持同一引用
		fb.updateGroups(groups, { [GROUP_ALL]: 3, "1": 1 });
		expect(select.options[0]).toBe(firstOption);
		// 命中数变化 → 必须重建
		fb.updateGroups(groups, { [GROUP_ALL]: 4, "1": 1 });
		expect(select.options[0]).not.toBe(firstOption);
	});

	it("restore 兼容缺省字段与完整现场", () => {
		const fb = mount();
		fb.restore({ keyword: undefined, group: undefined, status: undefined } as any);
		expect(fb.getState()).toMatchObject({ keyword: "", status: "all", group: GROUP_ALL });
		fb.updateGroups([{ key: GROUP_ALL, name: "全部" }, { key: "g1", name: "写作" }], {});
		fb.restore({ keyword: "日历", group: "g1", status: "enabled" });
		expect(fb.getState()).toMatchObject({ keyword: "日历", group: "g1", status: "enabled" });
	});

	it("选择分组后 getState 反映选择", () => {
		const fb = mount();
		fb.updateGroups(
			[
				{ key: GROUP_ALL, name: "全部" },
				{ key: "1", name: "写作" },
			],
			{}
		);
		const select = fb.containerEl.querySelector("select.cpm-filter-group") as HTMLSelectElement;
		select.value = "1";
		select.dispatchEvent(new Event("change"));
		expect(fb.getState().group).toBe("1");
	});

	it("状态下拉切换生效", () => {
		const fb = mount();
		const select = fb.containerEl.querySelector("select.cpm-filter-status") as HTMLSelectElement;
		select.value = "enabled";
		select.dispatchEvent(new Event("change"));
		expect(fb.getState().status).toBe("enabled");
	});

	it("管理分组图标按钮触发 onManageGroups", () => {
		let called = false;
		const fb = new ManageFilterBar({ onChange: () => {}, onManageGroups: () => (called = true) });
		document.body.appendChild(fb.containerEl);
		const btn = fb.containerEl.querySelector(".cpm-icon-tags") as HTMLButtonElement;
		expect(btn).not.toBeNull();
		btn.click();
		expect(called).toBe(true);
	});

	it("setCount 渲染中文计数", () => {
		const fb = mount();
		fb.setCount(5);
		expect(fb.containerEl.querySelector(".cpm-filter-count")?.textContent).toBe("5 个插件");
		fb.setCount(0);
		expect(fb.containerEl.querySelector(".cpm-filter-count")?.textContent).toBe("");
	});

	it("restore 恢复搜索词与状态，分组在下次 updateGroups 生效", () => {
		const fb = mount();
		fb.updateGroups(
			[
				{ key: GROUP_ALL, name: "全部" },
				{ key: "1", name: "写作" },
			],
			{},
		);
		fb.restore({ keyword: "hello", group: "1", status: "enabled" });
		expect(fb.getState().keyword).toBe("hello");
		expect(fb.getState().status).toBe("enabled");
		// 分组需等下拉重新填充选项后才生效
		fb.updateGroups(
			[
				{ key: GROUP_ALL, name: "全部" },
				{ key: "1", name: "写作" },
			],
			{},
		);
		expect(fb.getState().group).toBe("1");
	});
});
