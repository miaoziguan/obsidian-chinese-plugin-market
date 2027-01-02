/**
 * 增强 Obsidian 原生「设置 → 社区插件 → 已安装插件」列表。
 *
 * 设计要点（照搬参考实现教训，缺一必踩坑）：
 * 1. 幂等增强：设置页会频繁重绘，行元素随时被重建。每次 enhance 都先
 *    用 isRowEnhancementComplete 判断「徽标/按钮/备注是否与当前数据一致」，
 *    一致则跳过，避免无脑重注入导致的闪烁与监听器泄漏。
 * 2. 归属标记：所有注入元素打 data-cpm-owned，cleanup 时整块移除；
 *    读取插件名时排除这些元素，避免徽标文字污染名称。
 * 3. 元素创建走 Obsidian 全局 createEl/createDiv/createSpan，动态样式走
 *    setCssProps（符合插件规范，且测试环境由 test/setup.ts 补齐，可单测）。
 */

import { Menu, Notice, setIcon } from "obsidian";
import { pickLang } from "@shared/i18n";
import { logger } from "@shared/logger";
import { GROUP_ALL, GROUP_OTHER, type ManageRow } from "@domain/manage/types";
import { listGroups } from "@domain/manage/group";
import { getMeta } from "@domain/manage/plugin-meta";
import { countByGroup, matchesFilter, type ManageFilterState } from "@domain/manage/manage-filter";
import { renderInlineNoteEditor } from "./inline-note-editor";
import { ManageFilterBar } from "./manage-filter-bar";
import type { ManageStorePort } from "./manage-store";

const OWNED_ATTR = "data-cpm-owned";
const ROW_OWNER = "plugin-row";
const ENHANCED_ATTR = "data-cpm-enhanced";
/** 该行名称曾被还原成英文原名（退出并列模式时要写回译文） */
const RESTORED_ATTR = "data-cpm-name-restored";
const FILTERED_CLASS = "cpm-filtered-out";
/** 隐藏原生搜索框用的类（display 切换应走类而非内联样式，符合插件规范） */
const HIDDEN_SEARCH_CLASS = "cpm-native-search-hidden";
const GROUP_BTN_ROLE = "cpm-group-btn";

const LIST_GROUP_SELECTOR = ".setting-group.mod-list";
const ROW_SELECTOR = ".setting-items > .setting-item[data-plugin-id]";

/** 供 controller 传入的宿主能力（避免 ui 反向依赖 app） */
export interface EnhancerHost {
	/** 打开分组管理界面（由 app 层实现，通常是定位到本插件设置页） */
	onManageGroups: () => void;
}

/** 「其他」是未分组条目的兜底归属，不显示为徽标，否则每行都挂一个「其他」纯属噪音 */
function shouldShowBadge(groupKey: string, hasName: boolean): boolean {
	return hasName && groupKey !== GROUP_ALL && groupKey !== GROUP_OTHER;
}

export class PluginListEnhancer {
	private rootEl: HTMLElement | null = null;
	private listGroupEl: HTMLElement | null = null;
	private filterBar: ManageFilterBar | null = null;
	/** 被本增强器隐藏的原生搜索框，cleanup 时恢复显示 */
	private hiddenNativeSearch: HTMLElement | null = null;

	constructor(
		private readonly store: ManageStorePort,
		private readonly host: EnhancerHost,
	) {}

	/** 增强给定根元素下的已安装插件列表；找不到目标结构则静默返回 */
	enhance(rootEl: HTMLElement): void {
		if (this.rootEl !== rootEl) {
			this.cleanup();
			this.rootEl = rootEl;
		}

		const listGroupEl = this.findInstalledListGroup(rootEl);
		if (!listGroupEl) return;

		if (this.listGroupEl !== listGroupEl) {
			this.listGroupEl = listGroupEl;
			this.filterBar = null;
		}

		this.ensureToolbar(listGroupEl);
		const rows = this.getRows(listGroupEl);
		for (const rowEl of rows) this.enhanceRow(rowEl);
		this.applyFilters(rows);
	}

	/** 移除全部注入内容，恢复原生页面 */
	cleanup(): void {
		const root = this.rootEl;
		if (root) {
			root.querySelectorAll<HTMLElement>(`[${OWNED_ATTR}]`).forEach((el) => el.remove());
			root
				.querySelectorAll<HTMLElement>(`.${FILTERED_CLASS}`)
				.forEach((el) => el.classList.remove(FILTERED_CLASS));
			root
				.querySelectorAll<HTMLElement>(`[${ENHANCED_ATTR}]`)
				.forEach((el) => el.removeAttribute(ENHANCED_ATTR));
		}
		// 恢复被隐藏的原生搜索框
		if (this.hiddenNativeSearch) {
			this.hiddenNativeSearch.removeClass(HIDDEN_SEARCH_CLASS);
			this.hiddenNativeSearch = null;
		}
		this.rootEl = null;
		this.listGroupEl = null;
		this.filterBar = null;
	}

	/** 分组数据变化后重画全部行（分组管理界面改动时调用） */
	refreshRows(): void {
		if (!this.listGroupEl) return;
		const rows = this.getRows(this.listGroupEl);
		for (const rowEl of rows) {
			this.removeRowEnhancement(rowEl);
			this.enhanceRow(rowEl);
		}
		this.applyFilters(rows);
	}

	/**
	 * 只同步译名小字（后台补翻完成时调用）。
	 * 不重建行、不动备注编辑框，避免用户正在写备注时被刷新打断。
	 */
	refreshNameTranslations(): void {
		if (!this.listGroupEl) return;
		for (const rowEl of this.getRows(this.listGroupEl)) {
			const id = rowEl.dataset.pluginId;
			const infoEl = rowEl.querySelector<HTMLElement>(".setting-item-info");
			const nameEl = rowEl.querySelector<HTMLElement>(".setting-item-name");
			if (!id || !infoEl || !nameEl) continue;
			this.syncNameTranslation(rowEl, infoEl, id, this.plainText(nameEl));
		}
	}

	// ── 定位 ──

	private findInstalledListGroup(rootEl: HTMLElement): HTMLElement | null {
		const groups = Array.from(
			rootEl.querySelectorAll<HTMLElement>(LIST_GROUP_SELECTOR)
		).filter(
			(el) =>
				el.querySelector(".setting-group-search") && el.querySelector(".setting-items")
		);
		return groups[groups.length - 1] ?? null;
	}

	private getRows(listGroupEl: HTMLElement): HTMLElement[] {
		return Array.from(listGroupEl.querySelectorAll<HTMLElement>(ROW_SELECTOR));
	}

	// ── 工具栏 ──

	private ensureToolbar(listGroupEl: HTMLElement): void {
		const headerControlEl = listGroupEl.querySelector<HTMLElement>(
			":scope > .setting-item.setting-item-heading > .setting-item-control"
		);
		if (!headerControlEl) return;

		if (!this.filterBar?.containerEl.isConnected) {
			this.filterBar = new ManageFilterBar({
				onChange: () => this.applyFilters(),
				onManageGroups: () => this.host.onManageGroups(),
			});
			// 恢复现场：重建筛选栏时套用上次保存的搜索词 / 分组 / 状态
			this.filterBar.restore(this.store.settings.filterState);
		}
		this.filterBar.mount(headerControlEl);

		// 隐藏原生搜索框（我们的工具栏已含搜索 / 分组 / 状态筛选，避免重复）；
		// 每次 ensure 都确保隐藏，防止 Obsidian 重绘后原生搜索复现
		const nativeSearch = listGroupEl.querySelector<HTMLElement>(".setting-group-search");
		if (nativeSearch && !nativeSearch.classList.contains(HIDDEN_SEARCH_CLASS)) {
			nativeSearch.addClass(HIDDEN_SEARCH_CLASS);
			this.hiddenNativeSearch = nativeSearch;
		}
	}

	// ── 单行增强 ──

	private enhanceRow(rowEl: HTMLElement): void {
		const id = rowEl.dataset.pluginId;
		const infoEl = rowEl.querySelector<HTMLElement>(".setting-item-info");
		const nameEl = rowEl.querySelector<HTMLElement>(".setting-item-name");
		const controlEl = rowEl.querySelector<HTMLElement>(".setting-item-control");
		if (!id || !infoEl || !nameEl || !controlEl) return;

		const meta = getMeta(this.store.settings.pluginMeta, id);
		if (
			rowEl.hasAttribute(ENHANCED_ATTR) &&
			this.isRowEnhancementComplete(rowEl, meta.group)
		) {
			// 基础增强（徽标 / 备注 / 分组按钮）已就位：只同步译名小字，
			// 避免整行重建把用户正在编辑的备注输入框打断
			this.syncNameTranslation(rowEl, infoEl, id, this.plainText(nameEl));
			return;
		}

		this.removeRowEnhancement(rowEl);
		rowEl.setAttribute(ENHANCED_ATTR, "true");

		this.addGroupBadge(nameEl, meta.group);
		this.addRemarkEditor(infoEl, id, meta.remark);
		this.addGroupButton(controlEl, rowEl, id, meta.group);
		this.syncNameTranslation(rowEl, infoEl, id, this.plainText(nameEl));
	}

	/**
	 * 译名并列显示（nameDisplay=both）：原名留在名称行原位，译名以浅灰小字附在
	 * 版本 / 作者之后（同属 `.setting-item-name`），简介行不动。
	 *
	 * 注意两个易踩点：
	 * 1. Obsidian 1.16 的已安装列表把「名称 + 版本 + 作者」都放在 `.setting-item-name` 内，
	 *    `.setting-item-description` 才是插件简介——译名必须落在名称行，否则污染简介。
	 * 2. 开启「设置页翻译」时，组件通道会先把名称改写成中文（原名就此消失）。
	 *    这里以 manifest 里的英文原名作为权威值：显示名与原名不一致就还原成原名，
	 *    再把译文塞进译名小字，这样无论其它通道怎么改，最终都是「原名 + 译名并列」。
	 */
	private syncNameTranslation(
		rowEl: HTMLElement,
		infoEl: HTMLElement,
		id: string,
		name: string
	): void {
		void infoEl; // 保留签名以便后续扩展（原实现曾把译名插到简介行，已修正）
		const nameEl = rowEl.querySelector<HTMLElement>(".setting-item-name");
		const existing = rowEl.querySelector<HTMLElement>(
			`.cpm-name-zh[${OWNED_ATTR}="${ROW_OWNER}"]`
		);
		const original = this.store.originalName(id);
		const displayed = nameEl ? this.displayedName(nameEl) : name;
		const both = this.store.nameDisplay === "both";

		if (!both) {
			existing?.remove();
			// 退出并列模式：把之前还原成原名的名称写回译文（若有），保持与原行为一致
			if (nameEl && rowEl.getAttribute(RESTORED_ATTR) === "1") {
				const back = this.store.cachedTranslatedName(id);
				if (back) this.replaceDisplayedName(nameEl, back);
				rowEl.removeAttribute(RESTORED_ATTR);
			}
			return;
		}
		if (!nameEl) {
			existing?.remove();
			return;
		}

		// 并列模式第一步：原名不动——被设置页翻译改成中文的，按 manifest 原名还原
		if (original && displayed !== original) {
			this.replaceDisplayedName(nameEl, original);
			rowEl.setAttribute(RESTORED_ATTR, "1");
		}

		// 原名本就是中文（中文插件）→ 无需再并列一份译名
		const base = original ?? displayed;
		if (/[\u3400-\u9fff\uf900-\ufaff]/.test(base)) {
			existing?.remove();
			return;
		}

		const zh = this.store.cachedTranslatedName(id);
		if (!zh) {
			existing?.remove();
			this.store.requestTranslatedName(id, base);
			return;
		}
		if (existing) {
			if (existing.textContent !== zh) existing.textContent = zh;
			// 兼容旧版把标签插到简介行的现场：位置不对就搬回名称行
			if (existing.parentElement !== nameEl) this.insertNameZh(nameEl, existing);
			return;
		}
		const label = createSpan({ cls: "cpm-name-zh", text: zh });
		label.setAttribute(OWNED_ATTR, ROW_OWNER);
		this.insertNameZh(nameEl, label);
	}

	/** 改写名称行里的「显示名」文本节点（版本 / 作者等 span 保持不动） */
	private replaceDisplayedName(nameEl: HTMLElement, text: string): void {
		for (const node of Array.from(nameEl.childNodes)) {
			if (node.nodeType === Node.TEXT_NODE) {
				node.nodeValue = `${text} `;
				return;
			}
		}
		nameEl.insertBefore(document.createTextNode(`${text} `), nameEl.firstChild);
	}

	/** 把译名小字放到名称行末尾；行内有分组徽标时排到徽标之前（徽标仍是最后一个元素） */
	private insertNameZh(nameEl: HTMLElement, label: HTMLElement): void {
		const badge = nameEl.querySelector(`.cpm-group-badge[${OWNED_ATTR}]`);
		if (badge) nameEl.insertBefore(label, badge);
		else nameEl.appendChild(label);
	}

	private addGroupBadge(nameEl: HTMLElement, groupKey: string): void {
		const groupName = this.store.settings.pluginGroups[groupKey];
		if (!shouldShowBadge(groupKey, Boolean(groupName))) return;

		const badge = createSpan({ cls: "cpm-group-badge", text: groupName });
		badge.setAttribute(OWNED_ATTR, ROW_OWNER);
		const color = this.store.settings.pluginGroupColors[groupKey];
		if (color) badge.setCssProps({ "--cpm-group-color": color });
		nameEl.appendChild(badge);
	}

	private addRemarkEditor(infoEl: HTMLElement, id: string, remark: string): void {
		const wrapper = createDiv({ cls: "setting-item-description cpm-note-field" });
		wrapper.setAttribute(OWNED_ATTR, ROW_OWNER);
		infoEl.appendChild(wrapper);
		renderInlineNoteEditor(wrapper, {
			value: remark,
			placeholder: pickLang("manage.note.ph"),
			emptyText: pickLang("manage.note.empty"),
			onSave: (value) => {
				this.store.saveMeta(id, { remark: value });
				this.applyFilters();
			},
		});
	}

	private addGroupButton(
		controlEl: HTMLElement,
		rowEl: HTMLElement,
		id: string,
		currentGroup: string
	): void {
		const button = createEl("button", {
			cls: "cpm-group-btn clickable-icon",
		});
		setIcon(button, "tag");
		button.type = "button";
		button.setAttribute(OWNED_ATTR, ROW_OWNER);
		button.setAttribute("data-role", GROUP_BTN_ROLE);
		button.setAttribute("aria-label", pickLang("manage.group.set"));
		button.setAttribute("title", pickLang("manage.group.set"));
		button.addEventListener("click", (event: MouseEvent) => {
			event.preventDefault();
			event.stopPropagation();
			this.openGroupMenu(event, rowEl, id, currentGroup);
		});
		// 放在首个原生按钮之后（通常是「更新」），没有则置顶
		const firstNativeButton = Array.from(controlEl.children).find(
			(el) => el.tagName === "BUTTON" && !el.hasAttribute(OWNED_ATTR)
		);
		if (firstNativeButton) firstNativeButton.after(button);
		else controlEl.prepend(button);
	}

	private isRowEnhancementComplete(rowEl: HTMLElement, groupKey: string): boolean {
		const hasNote = Boolean(
			rowEl.querySelector(`.cpm-note-field[${OWNED_ATTR}="${ROW_OWNER}"]`)
		);
		const hasButton = Boolean(
			rowEl.querySelector(`[${OWNED_ATTR}="${ROW_OWNER}"][data-role="${GROUP_BTN_ROLE}"]`)
		);
		const needsBadge = shouldShowBadge(
			groupKey,
			Boolean(this.store.settings.pluginGroups[groupKey])
		);
		const hasBadge = Boolean(rowEl.querySelector(`.cpm-group-badge[${OWNED_ATTR}]`));
		return hasNote && hasButton && hasBadge === needsBadge;
	}

	private removeRowEnhancement(rowEl: HTMLElement): void {
		rowEl
			.querySelectorAll<HTMLElement>(`[${OWNED_ATTR}="${ROW_OWNER}"]`)
			.forEach((el) => el.remove());
		rowEl.removeAttribute(ENHANCED_ATTR);
	}

	// ── 筛选 ──

	/** 上次落盘的筛选状态签名：状态没变就不再写盘（打开设置页曾因此每次写 1.9MB） */
	private lastFilterSig = "";

	private applyFilters(rows?: HTMLElement[]): void {
		if (!this.listGroupEl || !this.filterBar) return;

		const targetRows = rows ?? this.getRows(this.listGroupEl);
		const collected: ManageRow[] = [];
		for (const rowEl of targetRows) {
			const row = this.readRow(rowEl);
			if (row) collected.push(row);
		}

		const state = this.filterBar.getState();
		const rowById = new Map(collected.map((row) => [row.id, row]));
		for (const rowEl of targetRows) {
			const id = rowEl.dataset.pluginId ?? "";
			const row = rowById.get(id);
			const visible = row ? matchesFilter(row, state) : true;
			rowEl.classList.toggle(FILTERED_CLASS, !visible);
		}

		this.filterBar.updateGroups(
			listGroups(this.store.settings.pluginGroups, this.store.settings.pluginGroupOrder),
			countByGroup(collected, state)
		);
		this.filterBar.setCount(collected.length);
		this.persistFilter(state);
	}

	/** 筛选状态变化才落盘（签名去重，避免每次 reconcile 都写整份设置文件） */
	private persistFilter(state: ManageFilterState): void {
		const next = {
			keyword: state.keyword,
			group: state.group,
			status: state.status,
		};
		const sig = this.filterSig(next);
		if (sig === this.lastFilterSig) return;
		// 首次进入：与已落盘的筛选态一致时只记签名，不必为了「同步」再写一遍盘
		if (!this.lastFilterSig) {
			const stored = this.store.settings.filterState;
			if (stored && this.filterSig(stored) === sig) {
				this.lastFilterSig = sig;
				return;
			}
		}
		this.lastFilterSig = sig;
		this.store.saveFilterState(next);
	}

	private filterSig(state: { keyword?: string; group?: string; status?: string }): string {
		return `${state.keyword ?? ""}\u0000${state.group ?? ""}\u0000${state.status ?? ""}`;
	}

	/** 从行 DOM 抽取可计算的数据（剔除本插件注入元素，避免徽标污染名称） */
	private readRow(rowEl: HTMLElement): ManageRow | null {
		const id = rowEl.dataset.pluginId;
		if (!id) return null;
		const meta = getMeta(this.store.settings.pluginMeta, id);
		return {
			id,
			name: this.plainText(rowEl.querySelector<HTMLElement>(".setting-item-name")),
			// 原生描述里含作者与版本，作为附加可搜文本参与关键词匹配
			author: this.plainText(rowEl.querySelector<HTMLElement>(".setting-item-description")),
			remark: meta.remark,
			group: meta.group,
			enabled: Boolean(rowEl.querySelector(".checkbox-container.is-enabled")),
		};
	}

	private plainText(el: HTMLElement | null): string {
		return this.elementText(el, false);
	}

	/**
	 * 名称行里「插件显示名」部分：剔除版本 / 作者（Obsidian 用 .u-muted 标注）与本插件注入物。
	 * 用于判断显示名是否已是中文，以及作为补翻请求的输入。
	 */
	private displayedName(nameEl: HTMLElement): string {
		return this.elementText(nameEl, true);
	}

	/**
	 * 提取元素的可见文本（跳过本插件注入物；skipMuted 时再跳过 Obsidian 的 .u-muted 修饰）。
	 * 直接遍历子节点而不 cloneNode —— 每次 reconcile 会对每行调用两次，克隆整棵子树是纯浪费。
	 */
	private elementText(el: HTMLElement | null, skipMuted: boolean): string {
		if (!el) return "";
		const collect = (parent: Node): string => {
			let out = "";
			for (const node of Array.from(parent.childNodes)) {
				if (node.nodeType === Node.TEXT_NODE) {
					out += node.nodeValue ?? "";
					continue;
				}
				if (node.nodeType !== Node.ELEMENT_NODE) continue;
				const child = node as HTMLElement;
				if (child.hasAttribute(OWNED_ATTR)) continue;
				if (skipMuted && child.classList.contains("u-muted")) continue;
				out += collect(child);
			}
			return out;
		};
		return collect(el).trim();
	}

	// ── 分组菜单 ──

	/**
	 * 用 Obsidian 官方 Menu，而不是自绘浮层。
	 *
	 * 自绘方案需要自己处理定位、层级与「点击外部关闭」，而这三点在设置面板
	 * 这种高层级弹层里极易出错（菜单被遮在面板下方、或定位计算失效），
	 * 且这类问题无法在 jsdom 单测中暴露——实测才看得见。
	 * 官方 Menu 由 Obsidian 统一处理上述行为，视觉也与原生日历/右键菜单一致。
	 * 失败只 warn，绝不抛给原生事件链。
	 */
	private openGroupMenu(
		event: MouseEvent,
		rowEl: HTMLElement,
		id: string,
		currentGroup: string
	): void {
		try {
			const menu = new Menu();
			for (const { key, name } of listGroups(this.store.settings.pluginGroups)) {
				if (key === GROUP_ALL) continue;
				menu.addItem((item) =>
					item
						.setTitle(name)
						.setChecked(key === currentGroup)
						.onClick(() => {
							this.store.saveMeta(id, { group: key });
							this.removeRowEnhancement(rowEl);
							this.enhanceRow(rowEl);
							this.applyFilters();
						})
				);
			}
			menu.showAtMouseEvent(event);
		} catch (error) {
			// 可见提示：避免「点了没反应」这种无法归因的静默失败
			logger.warn("[Chinese Plugin Market] 打开分组菜单失败：", error);
			new Notice("打开分组菜单失败，详情见控制台日志");
		}
	}
}
