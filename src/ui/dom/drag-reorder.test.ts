import { describe, it, expect } from "vitest";
import { bindDragReorder, computeDragReorder } from "./drag-reorder";

describe("computeDragReorder", () => {
	it("支持向前/向后拖到目标行之前或之后", () => {
		const keys = ["1", "2", "3", "4"];
		expect(computeDragReorder(keys, "1", "3", false)).toEqual(["2", "1", "3", "4"]);
		expect(computeDragReorder(keys, "1", "3", true)).toEqual(["2", "3", "1", "4"]);
		expect(computeDragReorder(keys, "4", "2", false)).toEqual(["1", "4", "2", "3"]);
		expect(computeDragReorder(keys, "4", "2", true)).toEqual(["1", "2", "4", "3"]);
	});

	it("同项拖拽或非法 key 时保持原顺序", () => {
		const keys = ["1", "2", "3"];
		expect(computeDragReorder(keys, "1", "1", true)).toBe(keys);
		expect(computeDragReorder(keys, "missing", "2", false)).toBe(keys);
		expect(computeDragReorder(keys, "1", "missing", false)).toBe(keys);
	});
});

describe("bindDragReorder", () => {
	function makeRows(keys: string[]) {
		const container = document.createElement("div");
		const rows = keys.map((key) => {
			const el = document.createElement("div");
			el.textContent = key;
			el.getBoundingClientRect = () => ({ top: 0, bottom: 20, height: 20 } as DOMRect);
			container.appendChild(el);
			return { el, key };
		});
		return { container, rows };
	}

	function drag(ev: Event, key: string): void {
		const store = new Map<string, string>();
		Object.defineProperty(ev, "dataTransfer", {
			value: {
				effectAllowed: "",
				dropEffect: "",
				setData: (k: string, v: string) => store.set(k, v),
				getData: (k: string) => store.get(k) ?? key,
			},
		});
	}

	it("dragstart / dragover / drop 事件驱动重排并回调新顺序", () => {
		const { rows } = makeRows(["a", "b", "c"]);
		let result: string[] | null = null;
		bindDragReorder(() => rows, (next) => { result = next; });
		expect(rows.every((r) => r.el.draggable)).toBe(true);

		const start = new Event("dragstart", { bubbles: true });
		drag(start, "a");
		rows[0].el.dispatchEvent(start);
		expect(rows[0].el.classList.contains("pt-drag-row--dragging")).toBe(true);

		const over = new MouseEvent("dragover", { bubbles: true, cancelable: true, clientY: 5 });
		drag(over, "a");
		rows[2].el.dispatchEvent(over);
		expect(rows[2].el.classList.contains("pt-drag-row--drop-before")).toBe(true);

		const drop = new MouseEvent("drop", { bubbles: true, cancelable: true, clientY: 5 });
		drag(drop, "a");
		rows[2].el.dispatchEvent(drop);
		expect(result).toEqual(["b", "a", "c"]);

		const end = new Event("dragend", { bubbles: true });
		rows[0].el.dispatchEvent(end);
		expect(rows[0].el.classList.contains("pt-drag-row--dragging")).toBe(false);
	});
});
