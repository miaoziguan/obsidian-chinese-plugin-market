/**
 * 已装插件管理模块的数据端口。
 *
 * 定义在 ui 层、由 app 层实现并注入（依赖倒置），使 ui 无需反向依赖 app。
 * 落盘由实现方自行 fire-and-forget，接口保持同步，简化调用方。
 */

import type { ManageFilterPersist, ManageSettings, PluginMetaEntry } from "@domain/manage/types";

/** 插件标题显示模式（与 ChinesePluginMarketSettings.nameDisplay 同值域） */
export type ManageNameDisplay = "translated" | "original" | "both";

export interface ManageStorePort {
	/** 当前管理设置快照（只读） */
	readonly settings: ManageSettings;
	/**
	 * 插件标题显示模式：仅「both（原名 + 译名并列）」时原生已安装列表才显示译名。
	 */
	readonly nameDisplay: ManageNameDisplay;
	/** 取已缓存的中文译名（同步）；无译名返回 undefined */
	cachedTranslatedName(id: string): string | undefined;
	/**
	 * 取插件的英文原名（manifest.name）。「原名 + 译名并列」模式用它把被设置页翻译
	 * 改写过的名称还原成原名，保证原名不动、译名另起小字。
	 */
	originalName(id: string): string | undefined;
	/** 请求自动补翻插件名（异步；完成后宿主触发刷新，列表自然回填） */
	requestTranslatedName(id: string, name: string): void;
	/** 保存分组表（名称 + 颜色） */
	saveGroups(
		groups: Record<string, string>,
		colors: Record<string, string>,
	): void;
	/** 更新单个插件的元数据（分组 / 备注） */
	saveMeta(id: string, patch: Partial<PluginMetaEntry>): void;
	/** 整体替换元数据（孤儿清理用） */
	replaceMeta(meta: Record<string, PluginMetaEntry>): void;
	/** 保存筛选状态（搜索词 / 分组 / 状态），恢复现场用 */
	saveFilterState(state: ManageFilterPersist): void;
	/** 当前已安装插件 id 列表（孤儿清理用） */
	installedIds(): string[];
}
