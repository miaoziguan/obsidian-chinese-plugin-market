/**
 * 列表拖拽排序的通用助手（分组管理 / 启用组合共用）。
 *
 * 只处理排序计算与原生 HTML5 Drag & Drop 事件绑定，不关心具体数据落盘；
 * 与上下移按钮并存，满足「精确微调」与「自由拖拽」两种操作习惯。
 */

/** 把 fromKey 插到 toKey 之前（after=false）或之后（after=true），返回新顺序 */
export function computeDragReorder(
	keys: string[],
	fromKey: string,
	toKey: string,
	after: boolean,
): string[] {
	if (fromKey === toKey) return keys;
	const from = keys.indexOf(fromKey);
	const to = keys.indexOf(toKey);
	if (from === -1 || to === -1) return keys;
	const next = keys.slice();
	next.splice(from, 1);
	const insertAt = next.indexOf(toKey) + (after ? 1 : 0);
	if (next[insertAt] === fromKey) return keys;
	next.splice(insertAt, 0, fromKey);
	return next;
}

export interface DragRow {
	el: HTMLElement;
	key: string;
}

/**
 * 给一组行元素绑定拖拽排序；每次拖拽结束回调新的 key 顺序（由调用方落盘重画）。
 * 用 dataTransfer 传 key 并保留内存拖拽态，兼容 jsdom 与 Electron。
 */
export function bindDragReorder(
	getRows: () => DragRow[],
	onReorder: (nextKeys: string[]) => void,
): void {
	let draggingKey: string | null = null;
	const clearIndicators = (): void => {
		for (const { el } of getRows()) {
			el.classList.remove("pt-drag-row--dragging", "pt-drag-row--drop-before", "pt-drag-row--drop-after");
		}
	};

	for (const { el, key } of getRows()) {
		el.classList.add("pt-drag-row");
		el.draggable = true;
		el.addEventListener("dragstart", (ev: DragEvent) => {
			draggingKey = key;
			el.classList.add("pt-drag-row--dragging");
			if (ev.dataTransfer) {
				ev.dataTransfer.effectAllowed = "move";
				ev.dataTransfer.setData("text/plain", key);
			}
		});
		el.addEventListener("dragover", (ev: DragEvent) => {
			if (!draggingKey || draggingKey === key) return;
			ev.preventDefault();
			if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
			const rect = el.getBoundingClientRect();
			const after = ev.clientY > rect.top + rect.height / 2;
			el.classList.toggle("pt-drag-row--drop-before", !after);
			el.classList.toggle("pt-drag-row--drop-after", after);
		});
		el.addEventListener("dragleave", () => {
			el.classList.remove("pt-drag-row--drop-before", "pt-drag-row--drop-after");
		});
		el.addEventListener("drop", (ev: DragEvent) => {
			ev.preventDefault();
			el.classList.remove("pt-drag-row--drop-before", "pt-drag-row--drop-after");
			const from = draggingKey ?? ev.dataTransfer?.getData("text/plain") ?? null;
			draggingKey = null;
			if (!from || from === key) return;
			const rect = el.getBoundingClientRect();
			const after = ev.clientY > rect.top + rect.height / 2;
			const keys = getRows().map((r) => r.key);
			const next = computeDragReorder(keys, from, key, after);
			if (next.length === keys.length && next.every((k, i) => k === keys[i])) return;
			onReorder(next);
		});
		el.addEventListener("dragend", () => {
			draggingKey = null;
			clearIndicators();
		});
	}
}
