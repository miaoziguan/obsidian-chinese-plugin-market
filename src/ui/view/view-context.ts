/**
 * ViewContext — 替代 bind 模板的视图上下文模式
 * ─────────────────────────────────────────────
 *
 * 当前问题（审计发现 8）：
 *   translator-view.ts 中有 69 处 `.bind(this)`，形成 ~840 行 bind 模板代码。
 *   每新增一个视图方法需 3 步（实现 + 绑声明 + 确保 this 正确），且方法散落
 *   为 public fields 而非 class methods，增加认知成本。
 *
 * ViewContext 方案：
 *   所有 view-* 模块的函数签名从 `(this: ChinesePluginMarketView, ...)` 改为
 *   `(ctx: ViewContext, ...)`。ViewContext 是一个扁平对象，聚合了视图的所有
 *   公共状态和动作方法，一次创建，全局传递。
 *
 * 收益：
 *   - 消除 69 处 `.bind(this)`（GC 压力降低）
 *   - 模块函数可脱离 this 上下文独立测试
 *   - 新方法只需在 createViewContext() 中加入一项即可全局可用
 *   - translator-view.ts 从 ~840 行 bind 模板缩减为 ~100 行编排代码
 */

import type { PluginInfo, TranslateResult, AISearchResult, Translator } from "@domain/catalog/translator";
import type { DrawerHostPlugin } from "@ui/components/detail-drawer";
import type { SearchMode, SourceFilter, InstallFilter, FavoriteFilter, ChineseEcoFilter, SeriesFilter, TriedFilter, AbandonedFilter, VerdictFilter, FilterCache, EmptyState } from "@domain/filter/filter";
import type { JournalStats } from "@domain/journal/journal-stats";
import type { SortBy } from "@domain/filter/sort";
import type { PluginStat } from "@domain/catalog/stats";
import type { SimilarCandidate } from "@domain/recommend/similar";
import type { InvertedIndex } from "@domain/recommend/similar";
import type { MirrorConfig } from "@domain/catalog/mirror";
import type { CardRenderContext } from "@ui/components/card-render";
import type { PluginDetailDrawer } from "@ui/components/detail-drawer";
import type { SignalId } from "@domain/filter/smart-signal";
import type { ListState } from "@ui/dom/list-state";
import type { TrendingEngine } from "@domain/recommend/trending";
import type { AuthorGroup } from "@translation/lexicon/pinyin-init";
import type { PluginVersion } from "@data/platform/plugin-versions";
import type { BetaKind, BetaPluginEntry, InstalledInfo } from "@app/direct-install";
import type { DepGraph } from "@domain/deps/graph";

import type { I18nKey, I18nVars } from "@shared/i18n";
import type { ChinesePluginMarketSettings, ChinesePluginMarketView, PluginProfile } from "@ui/view/translator-view";
import type { TrendSnapshot } from "@domain/recommend/trending";
import type { App, PluginManifest } from "obsidian";
import { makeT } from "@shared/i18n";
import type { CssStorePort } from "@ui/settings/snippet-manage-store";

// ──────────────────────────────────────────
// ViewContext 接口定义
// ──────────────────────────────────────────

/** 主视图页签：浏览（默认）/ 更新（已安装待更新）/ 直链（直链安装的插件与主题）/ CSS 片段（独立片段管理页） */
export type ViewTab = "browse" | "updates" | "beta" | "css" | "favorites";

/**
 * 「更新」页签的视图模式：
 * - pending：只列有官方新版可更的插件（默认，保持「待办」语义，批量更新最快）
 * - installed：全部已安装社区插件的状态总览（可更新 / 已固定 / 已是最新 / 已停用 分组）
 */
export type UpdatesViewMode = "pending" | "installed";

/**
 * ViewContext 是 ChinesePluginMarketView 公共状态的扁平投影。
 *
 * 数据字段（只读或可读写，由实现决定）：
 *   所有 view-* 模块通过 ctx.fieldName 访问视图状态，
 *   替代原来的 this.fieldName（this 指向 ChinesePluginMarketView）。
 *
 * 模块函数通过 ctx 访问视图的所有公共能力：
 *   - ctx.translator / ctx.app / ctx.plugin → 依赖注入点
 *   - ctx.t(key, vars?) → i18n 翻译函数
 *   - ctx.track(ev, n?) → 埋点
 *   - ctx.saveSettings() → 持久化
 *   - 所有视图状态字段 → 列表、结果、DOM 引用等
 *
 * 扩展方式：
 *   新增模块方法 → 在 createViewContext() 中绑好 this 并加入返回值。
 *   新增状态字段 → 添加到接口声明即可，createViewContext 直接透传。
 */
export interface ViewContext {
	// ── 依赖注入 ──
	translator: Translator; // type-only import，无运行时循环
	app: App;
	manifest: PluginManifest;
	pluginTagMap: Map<string, string>;
	/**
	 * 插件最小端口（P2-2 收尾：不再暴露 ChinesePluginMarketPlugin 完整形状）。
	 * view 层唯一消费点是 view-cards 传给 PluginDetailDrawer；
	 * 其余 plugin 内部状态/动作一律走下方的 ctx 委托。
	 */
	plugin: DrawerHostPlugin;
	/** 插件设置（getter 返回同一引用，view 层对 .sourceFilter/.sortBy 等的写回等价于直改 plugin.settings） */
	get settings(): ChinesePluginMarketSettings;
	set settings(v: ChinesePluginMarketSettings);

	// ── plugin 内部状态/动作的 ctx 委托（P2-2 去耦合收尾批）──
	get cachedStats(): Map<string, PluginStat> | null;
	set cachedStats(v: Map<string, PluginStat> | null);
	loadStatsCache(): Promise<Map<string, PluginStat> | null>;
	get cachedTrendingHistory(): Record<string, TrendSnapshot[]> | null;
	get recommendedTitle(): string;
	get seenPluginIds(): Set<string>;
	set seenPluginIds(v: Set<string>);
	/** 插件 id → 首次见时间戳（ms）；0 = 基线旧插件。卡片「新」标记用（只读） */
	get firstSeenMap(): Map<string, number>;
	saveTrendingHistory: (history: Record<string, TrendSnapshot[]>) => Promise<void>;
	savePluginListCache: (list: unknown[]) => Promise<void>;
	saveStatsCache: (map: Map<string, PluginStat>) => Promise<void>;
	saveVectorIndex: () => Promise<void>;
	/** 应用启用组合 Profile（委托 plugin.applyProfile：命令/菜单/设置/工具栏共用入口） */
	applyProfile: (p: PluginProfile) => Promise<void>;
	/** 把当前启用集存为命名预设（委托 plugin.saveCurrentAsProfile；返回是否覆盖同名旧预设） */
	pluginSaveProfile: (name: string) => boolean;
	/** 上移 / 下移启用组合（工具栏「调整组合顺序」弹窗复用），返回是否移动成功 */
	moveProfile?: (index: number, delta: -1 | 1) => boolean;
	/** 按拖拽后的新顺序整体重排启用组合 */
	setProfileOrder?: (order: PluginProfile[]) => boolean;
	/** 当前已保存的启用组合 Profile 列表（读 settings.profiles 的便捷委托） */
	profiles: PluginProfile[];
	/** 中文生态插件 id 集合（plugin-chinese-ecosystem.json 人工清单） */
	chineseEcoSet: Set<string>;
	/** 竹林中国系列插件 id 集合（plugin-bamboo-series.json 开发者清单） */
	bambooSeriesSet: Set<string>;
	/** 羽鳞精选插件 id 集合（plugin-yulin-picks.json 开发者清单） */
	yulinPicksSet: Set<string>;

	// ── Obsidian ItemView DOM ──
	containerEl: HTMLElement;
	contentEl: HTMLElement;

	// ── i18n ──
	t: (key: I18nKey, vars?: I18nVars) => string;

	// ── 核心状态 ──
	plugins: PluginInfo[];
	translatedResults: Record<string, TranslateResult>;
	searchQuery: string;
	searchMode: SearchMode;
	sourceFilter: SourceFilter;
	installFilter: InstallFilter;
	favoriteFilter: FavoriteFilter;
	/** 中文生态筛选："eco" 仅中文生态 / "all" 全部 */
	chineseEcoFilter: ChineseEcoFilter;
	/** 系列筛选："bamboo" 仅竹林中国系列 / "all" 全部 */
	seriesFilter: SeriesFilter;
	/** 装过筛选："tried" 仅曾安装过 / "all" 全部 */
	triedFilter: TriedFilter;
	/** 已弃用筛选："abandoned" 仅已弃用 / "all" 全部 */
	abandonedFilter: AbandonedFilter;
	/** 曾安装过的插件 id 集合（含已卸载） */
	journalTriedIds: Set<string>;
	/** 已写评测笔记的插件 id 集合（供卡片「评测」图标高亮） */
	journalEntryIds: Set<string>;
	/** 用户评测为 abandoned 的插件 id 集合 */
	journalAbandonedIds: Set<string>;
	/** 全局评测统计（弃用率 / 踩坑 Top 等），可能为 null（后台扫描未完成） */
	journalStats: JournalStats | null;
	/** 踩坑原因筛选：具体原因字符串 / "all" */
	verdictFilter: VerdictFilter;
	/** 弃用原因 → 插件 id 集合索引 */
	journalVerdictIds: Map<string, Set<string>>;
	/** 新上线窗口天数：null 表示不过滤；合法值 7/30/90 */
	newWithinDays: number | null;
	/** 更新时间筛选：正数=近N天有更新，负数=超|N|天未更新，null=不过滤 */
	updatedWithinDays: number | null;
	sortBy: SortBy;
	sortByUserSelected: boolean;
	semanticSortBackup: SortBy | null;
	dataLoaded: boolean;
	dataLoading: boolean;
	lastListFetchAt: number;
	compareMode: boolean;
	compareSet: Set<string>;
	favoritesSet: Set<string>;
	/** 收藏页签搜索词暂存（操作重渲时恢复，避免输入丢失） */
	favKeyword: string;
	sortFavoritesFirst: boolean;

	// ── AI 搜索状态 ──
	aiSearchResult: AISearchResult | null;
	aiSearchPending: boolean;
	aiSearchQueryCache: string;
	aiTranslateRunning: boolean;
	/**
	 * 本次会话（插件打开期间）用户主动触发的翻译计数。
	 * 懒翻译已移除，历史缓存命中（mergeOffline）不再计入，仅统计用户手动点翻译产生的译文，
	 * 用于「已翻译 N」统计的准确性，避免把历史 online/ai 缓存误认为「本次译过」。
	 */
	translatedThisSession: number;

	// ── 视图滚动与测量 ──
	visibleList: PluginInfo[];
	defaultRowH: number;
	rowGap: number;
	colCount: number;
	lastListSignature: string;
	cardPool: HTMLElement[];
	pendingCards: Set<HTMLElement>;
	cardPoolCtx: CardRenderContext | null;
	/** 插件 id → 卡片 DOM 持久化索引（增量复用，避免每次 querySelectorAll 全量建 Map） */
	cardById: Map<string, HTMLElement>;
	// ── 固定网格行高缓存（per-view）──
	/** 固定网格行高缓存（卡片高 + 行距） */
	cachedRowH: number;
	/** 布局参数是否失效：尺寸/列数变化后置 true，measureLayout 仅在脏时重新测量（避免重复 getComputedStyle/scrollHeight） */
	layoutDirty: boolean;
	/** scrollHeight 缓存：内容/列数不变时为常量，updateScrollButtons 每帧复用避免强制重排；失效时回退实测 */
	cachedScrollHeight: number | null;
	/** 插件 id→PluginInfo 查表缓存（per-view） */
	pluginMap: Map<string, PluginInfo> | null;
	/** pluginMap 的失效键（以 pluginsRev 版本号为键，避免依赖数组引用身份） */
	pluginMapSrc: number | null;
	/** 视图已卸载标记：为 true 时所有异步路径（翻译/落盘定时器）应尽早退出，避免幽灵写盘 */
	disposed: boolean;
	scrollRAF: number;
	/** 滚动速度采样（像素/秒）：由滚动监听实时估算，供 PREFETCH_ROWS 速度自适应 */
	scrollVelocity: number;
	/** 速度采样基线（上一次 scroll 事件的 scrollTop / timestamp） */
	lastScrollTopSample: number;
	lastScrollSampleAt: number;
	/** requestIdleCallback 句柄：超量分帧填充的挂起任务，卸载时取消 */
	fillIdleHandle: number | null;
	measureRAF: number;
	renderRAF: number;
	descRAF: number;
	debounceTimer: number | undefined;
	scrollPosTimer: number | undefined;
	/** 滚动位置徽标上次写入文本（避免每帧无变化重写 textContent） */
	lastScrollPosText: string;
	resizeObserver: ResizeObserver | null;

	// ── DOM 引用 ──
	scrollViewport: HTMLElement | null;
	scrollCardLayer: HTMLElement | null;
	/** 「更新」页签列表容器（由 view-chrome 创建，渲染更新列表用） */
	updatesListEl: HTMLElement | null;
	/** 「直链」页签列表容器（由 view-chrome 创建，渲染直链安装列表用） */
	betaListEl: HTMLElement | null;
	/** 「CSS 片段」页签列表容器（由 view-chrome 创建，渲染片段列表用） */
	cssSnippetListEl: HTMLElement | null;
	/** CSS 片段管理的数据端口（与设置页同源，复用分组/备注/行 UI） */
	cssStore: CssStorePort;
	/** 重渲染「CSS 片段」页签列表（若当前不在该页签则无操作） */
	renderCssSnippetsList: () => void;
	/** 「收藏」页签列表容器（由 view-chrome 创建，渲染收藏分组管理用） */
	favoritesListEl: HTMLElement | null;
	/** 收藏页签的分组筛选："__all__" 全部 / "__none__" 未分组 / 其它值为组名（会话级，不持久化） */
	favoriteGroupFilter: string;
	/** 重渲染「收藏」页签列表（若当前不在该页签则无操作） */
	renderFavoritesList: () => void;
	resultCountEl: HTMLElement | null;
	aiTranslateBtnEl: HTMLButtonElement | null;
	aiProgressEl: HTMLElement | null;
	refreshBtn: HTMLButtonElement | null;
	backTopBtn: HTMLButtonElement | null;
	scrollBottomBtn: HTMLButtonElement | null;
	compareTrayEl: HTMLElement | null;
	scrollPosEl: HTMLElement | null;
	facetContainerEl: HTMLElement | null;
	catRowEl: HTMLElement | null;
	/** 分类 facet 重新渲染（标签后台加载完成后由插件回调触发，避免空态残留） */
	refreshFacets: () => void;
	authorRowEl: HTMLElement | null;
	guidanceEl: HTMLElement | null;
	authorFacetEl: HTMLElement | null;
	/** 全部插件列表（来自 view.plugins），供语言 facet 统计各桶数量 */
	allPlugins: PluginInfo[];
	featuredSectionEl: HTMLElement | null;
	featuredGridEl: HTMLElement | null;

	// ── Facet 与作者筛选 ──
	searchIndex: Map<string, string>;
	filterCache: FilterCache;
	selectedCategories: string[];
	authorFilter: string | null;
	authorFacetList: AuthorGroup[];
	authorExpanded: boolean;
	activeAuthorLetter: string | null;
	recommendedOnly: boolean;
	/** 高级筛选面板（「筛选 ▾」）是否展开：展开时隐藏首页「羽鳞君出品」推荐区 */
	advancedOpen: boolean;

	// ── 统计 ──
	statsMap: Map<string, PluginStat>;
	/** 插件 id → 首次进入官方市场的真实时间（ms），来自 plugin-release-dates.json */
	releaseDatesMap: Map<string, number>;
	installedIds: Set<string>;
	enabledIds: Set<string>;
	/** 已装插件本地版本号（id → manifest.version） */
	installedVersions: Map<string, string>;
	/** 官方版本领先本地的插件 id 集合（有新版可更） */
	outdatedIds: Set<string>;
	/** 可更新详情（id → {local, latest}） */
	outdatedInfo: Map<string, { local: string; latest: string }>;
	/** 主视图当前页签：浏览（默认）/ 更新（已安装待更新）/ 直链（直链安装的插件与主题） */
	viewTab: ViewTab;
	/** 更新页签里被勾选（待更新）的插件 id 集合 */
	updateSelection: Set<string>;
	/** 更新页签视图模式：pending = 只列有新版可更的（默认）；installed = 全部已安装插件状态总览 */
	updatesViewMode: UpdatesViewMode;
	/** 切换到指定页签（浏览 / 更新 / 直链），负责显隐列表层并更新 tab 高亮 */
	switchViewTab: (tab: ViewTab) => void;
	/** 批量更新指定插件到最新版并刷新更新列表 */
	updateSelected: (ids: string[], onProgress?: (done: number, total: number, label?: string) => void) => Promise<void>;
	/** 重渲染「更新」页签列表（若当前不在该页签则无操作） */
	renderUpdatesList: () => void;
	/** 重渲染「直链」页签列表（若当前不在该页签则无操作） */
	renderBetaList: () => void;
	/** 刷新页签栏「更新」数量徽标（由工具栏构建时挂上，检测更新后调用） */
	refreshViewTabsBadge?: () => void;
	refreshJournalBadge?: () => void;
	/** 正在一键安装中的插件 id 集合（安装中按钮显示「安装中…」并防重点） */
	installingIds: Set<string>;
	/** 正在一键更新的插件 id 集合（更新中按钮显示「更新中…」并防重点） */
	updatingIds: Set<string>;
	/** 更新单个已安装插件到官方最新版（桌面端）；version 传入时改为固定安装到该 tag */
	updatePlugin: (pluginId: string, silent?: boolean, version?: string, opts?: { skipListRender?: boolean }) => Promise<void>;
	/** 批量更新所有可更新插件（桌面端） */
	updateAll: (onProgress?: (done: number, total: number, label?: string) => void) => Promise<void>;
	/** 已固定版本的插件表（id → GitHub tag）；不在表内 = 保持最新 */
	pluginVersionPins: Record<string, string>;
	/** 固定到指定版本（version=null 表示改回「保持最新」并更新到最新） */
	pinPluginVersion: (id: string, version: string | null) => Promise<void>;
	/** 拉取仓库可选版本列表（新 → 旧；失败/无 Release 时返回空数组）；force=true 绕过缓存 */
	listPluginVersions: (repo: string, force?: boolean) => Promise<PluginVersion[]>;

	// ── 插件依赖提示 ──
	/** 依赖数据集（plugin-deps.json 未加载时为 null，依赖相关 UI 整体不渲染） */
	pluginDeps: DepGraph | null;
	/** 卡片徽标用：依赖数据集（与 pluginDeps 同源；CardRenderContext 字段名是 depGraph） */
	depGraph?: DepGraph | null;
	/** 卡片徽标用：官方列表 id 集合（判定依赖目标能否给出安装入口） */
	knownPluginIds?: Set<string>;
	/** 处理某个依赖：安装 / 启用 / 更新（视图层找到 PluginInfo 后走既有流程） */
	fixDep: (depId: string, action: "install" | "enable" | "update") => void;
	/** 基线缺该插件时按 repo 现算依赖（异步，会话内缓存，失败静默） */
	ensurePluginDeps: (id: string, repo?: string) => Promise<void>;

	// ── 直链安装（Beta）跟踪表：主视图「直链」页签 ──
	/** 直链跟踪表（settings.betaPlugins；插件与主题同表，用 kind 区分） */
	betaPlugins: BetaPluginEntry[];
	/** 单条更新（按记录的来源重拉三件套），失败内部已 Notice */
	updateBetaPluginById: (id: string) => Promise<void>;
	/** 批量更新（跳过冻结项） */
	updateAllBetaPlugins: () => Promise<void>;
	/** 切换冻结态（冻结后不再参与启动自动更新与「全部更新」） */
	setBetaFrozen: (id: string, frozen: boolean) => void;
	/** 取消跟踪（仅移除记录，不卸载插件本身） */
	removeBetaPlugin: (id: string) => void;
	/** 打开直链安装模态框（插件 / 主题） */
	openDirectInstall: (kind: BetaKind, onInstalled?: (info: InstalledInfo) => void) => void;
	/** 记录一次成功直链安装到跟踪表 */
	recordBetaInstall: (info: InstalledInfo) => void;

	// ── 智能信号 ──
	smartSignals: Map<string, SignalId[]>;
	pluginsRev: number;
	smartSignalsRev: number;

	// ── 推荐引擎 ──
	/** 趋势评分引擎 */
	trendingEngine: TrendingEngine;
	/** 趋势评分 (id → 0-1)，由 recomputeSmartSignalsIfNeeded 产出 */
	trendingScores: Map<string, number>;
	/** 综合推荐评分 (id → 0-100)，由 recomputeSmartSignalsIfNeeded 产出 */
	recommendScores: Map<string, number>;
	/** 标签倒排索引（供相似推荐加速用） */
	invertedIndex: InvertedIndex;

	// ── 键盘导航 ──
	focusedCardIdx: number;

	// ── 其他 ──
	listState: ListState;
	featuredCollapsed: boolean;
	translateVisibleTimer: number | undefined;
	isTranslated: (plugin: PluginInfo) => boolean;
	activeDrawer: PluginDetailDrawer | null;
	enterDetailMode: () => void;
	exitDetailMode: () => void;

	// ── 持久化动作（统一门面：视图层只经 ctx 持久化，不直接碰 plugin）──
	/** 防抖持久化（plugin.saveSettings 为 debounce 包装，同步返回；真正落盘由 flushSaveSettings/卸载兜底） */
	saveSettings: () => void;
	flushSaveSettings: () => Promise<void>;
	saveTranslatorData: () => void;
	/** 立即落盘（无防抖）：翻译/落库等关键节点后调用，避免重载时防抖定时器未触发导致数据丢失 */
	flushTranslatorData: () => Promise<void>;
	track: (ev: string, n?: number) => void;

	// ── 模块方法 ──
	loadAndRender: () => Promise<void>;
	ensureDataLoaded: () => Promise<boolean>;
	fetchPlugins: () => Promise<PluginInfo[]>;
	refreshData: () => Promise<void>;
	updateRefreshTooltip: () => void;
	relativeTime: (tsMs: number) => string;
	reportNewPluginDelta: (current: PluginInfo[], results: Record<string, TranslateResult>) => void;
	mirrorConfig: () => MirrorConfig;
	fetchStatsAndMerge: (baseList?: PluginInfo[]) => Promise<void>;
	mergeStatsIntoPlugins: () => void;
	mergeStatsFromCache: () => void;
	snapshotInstalled: () => void;
	buildSearchIndex: (ids?: Set<string>) => void;
	buildAuthorFacet: () => void;
	renderAuthorFacet: () => void;
	toggleAuthorFilter: (author: string) => void;
	applySearchInput: (raw?: string) => void;
	showAIPendingHint: () => void;
	showAIConfigGuide: (reason?: "disabled" | "noKey") => void;
	showLoadingState: (message: string) => void;
	updateStats: () => void;
	applyAIConfig: () => void;
	updateGuidance: (es?: EmptyState) => void;
	updateFacetVisibility: () => void;
	showSearchGuide: () => void;
	renderFeaturedSection: () => void;
	ensureFeaturedSection: () => void;
	hideFeaturedSection: () => void;
	renderPluginList: (preserveScroll?: boolean) => void;
	recomputeSmartSignalsIfNeeded: () => void;
	runFilterPipeline: (raw: string) => PluginInfo[];
	updateListChrome: (filtered: PluginInfo[]) => void;
	invalidateAndRender: (preserveScroll?: boolean) => void;
	postRenderSync: (opts?: { force?: boolean; keepScroll?: boolean }) => void;
	refreshCardState: (pluginId?: string) => void;
	fillVisibleWindow: () => void;
	measureLayout: () => void;
	measureLayoutIfNeeded: () => void;
	scheduleRender: (preserveScroll?: boolean) => void;
	renderWindow: (opts?: { measure?: boolean }) => void;
	/** 增量窗口化：仅根据当前滚动位置换入/换出窗口内卡片（DOM 节点数稳定在 ≤250），滚动监听调用 */
	updateWindow: () => void;
	/** 当前已渲染窗口 [windowStart, windowEnd)，用于滚动时跳过无变化的重排 */
	windowStart: number;
	windowEnd: number;
	/** 上/下 spacer 元素引用缓存（renderWindow 写入，updateWindowImpl 每滚动帧复用，避免重复 querySelector） */
	spacerTop: HTMLElement | null;
	spacerBottom: HTMLElement | null;
	onCardClick: (ev: MouseEvent) => void;
	toggleFavorite: (pluginId: string) => boolean;
	onCardKeydown: (ev: KeyboardEvent) => void;
	focusCardByIdx: (idx: number) => void;
	flashAction: (el: HTMLElement) => void;
	openDetailDrawer: (pluginId: string, triggerCard?: HTMLElement | null) => void;
	openReviewDrawer: (pluginId: string, triggerCard?: HTMLElement | null) => void;
	computeSimilarFor: (info: PluginInfo) => SimilarCandidate[];
	updateCompareTray: () => void;
	openCompareModal: () => void;
	enterCompareMode: () => void;
	exitCompareMode: () => void;
	refreshCompareHighlights: () => void;
	updateScrollButtons: (visibleListLen?: number) => void;
	updateScrollPosBadge: () => void;
	announceStatus: (msg: string) => void;
	refreshCardTranslation: (pluginId: string, result: TranslateResult) => Promise<void>;
	updateAiTranslateButton: () => void;
	runAISearch: (searchInput: HTMLInputElement, aiBadge: HTMLElement) => Promise<void>;
	aiTranslateAllPending: () => Promise<void>;
	setAIProgressDone: (n: number) => void;
	removeCompareTray: () => void;
	tryLoadCachedPluginList: () => Promise<PluginInfo[] | null>;
	register: (cb: () => void) => void;
	getRecommendedIds: () => Set<string>;
	/** 后台预建本地向量索引（A+B：本地 embedding 用户自动预建 / 设置页手动触发） */
	buildLocalIndex: (force?: boolean) => Promise<void>;
	/** 预热本地 embedding worker（加载模型，让首次搜索免冷启动） */
	warmupLocalEmbedding: () => void;
}

// ──────────────────────────────────────────
// ViewContext 工厂函数
// ──────────────────────────────────────────

/**
 * createViewContext(view) — 从 ChinesePluginMarketView 实例创建 ViewContext。
 *
 * 所有方法在此处一次性绑好 this，后续通过 ctx.method() 调用，
 * 替代各模块内散落的 `.bind(this)`。
 *
 * 新增视图方法时：
 *   1. 在 ViewContext 接口中声明方法签名
 *   2. 在 createViewContext() 返回对象中添加 `method: view.method.bind(view)`
 *   3. view-* 模块即可通过 ctx.method() 直接调用
 */
export function createViewContext(view: ChinesePluginMarketView): ViewContext {
	return {
		// ── 依赖注入 ──
		translator: view.translator,
		app: view.app,
		plugin: view.plugin,
		manifest: view.plugin.manifest,
		pluginTagMap: view.plugin.pluginTagMap,
		get settings() { return view.plugin.settings; },
		set settings(v) { view.plugin.settings = v; },

		// ── plugin 内部状态/动作的 ctx 委托（P2-2 收尾批）──
		get cachedStats() { return view.plugin.cachedStats; },
		set cachedStats(v) { view.plugin.cachedStats = v; },
		loadStatsCache: () => view.plugin.storage.loadStatsCache(),
		get cachedTrendingHistory() { return view.plugin.cachedTrendingHistory; },
		get recommendedTitle() { return view.plugin.recommendedTitle; },
		get seenPluginIds() { return view.plugin.seenPluginIds; },
		set seenPluginIds(v) { view.plugin.seenPluginIds = v; },
		get firstSeenMap() { return view.plugin.firstSeenMap; },
		saveTrendingHistory: (history) => view.plugin.storage.saveTrendingHistory(history),
		savePluginListCache: (list) => view.plugin.storage.savePluginListCache(list),
		saveStatsCache: (map) => view.plugin.storage.saveStatsCache(map),
		saveVectorIndex: () => view.plugin.saveVectorIndex(),
		// 委托 plugin.applyProfile（DrawerHostPlugin 最小端口不含此方法，运行时 view.plugin 为完整插件）
		applyProfile: (p) =>
			(view.plugin as unknown as { applyProfile(p: PluginProfile): Promise<void> }).applyProfile(p),
		// 委托 plugin.saveCurrentAsProfile（视图工具栏「另存为」复用，返回是否覆盖同名旧预设）
		pluginSaveProfile: (name: string) =>
			(view.plugin as unknown as { saveCurrentAsProfile(n: string): boolean }).saveCurrentAsProfile(name),
		// profiles 用 getter 动态读（不用值拷贝）：另存为/删除后 settings.profiles 换新数组，
		// 值拷贝会持旧引用导致工具栏下拉看不到新组合（与 chineseEcoSet 同款修复）。
		moveProfile: (index, delta) =>
			(view.plugin as unknown as { moveProfile(i: number, d: -1 | 1): boolean }).moveProfile(index, delta),
		setProfileOrder: (order) =>
			(view.plugin as unknown as { setProfileOrder(o: PluginProfile[]): boolean }).setProfileOrder(order),
		get profiles() { return view.plugin.settings.profiles; },
		// 中文生态/系列清单是异步加载的（可能晚于视图创建）：用 getter 动态读，
		// 避免值拷贝持有空 Set 导致筛选恒空（修复：视图先开时系列筛选为空）
		get chineseEcoSet() { return view.chineseEcoSet; },
		get bambooSeriesSet() { return view.bambooSeriesSet; },
		get yulinPicksSet() { return view.yulinPicksSet; },

		// ── Obsidian ItemView DOM ──
		containerEl: view.containerEl,
		contentEl: view.contentEl,

		// ── i18n ──
		t: view.t ?? makeT(),

		// ── 核心状态（直接透传，不拷贝）──
		get plugins() { return view.plugins; },
		set plugins(v) { view.plugins = v; },
		get translatedResults() { return view.translatedResults; },
		set translatedResults(v) { view.translatedResults = v; },
		get searchQuery() { return view.searchQuery; },
		set searchQuery(v) { view.searchQuery = v; },
		get searchMode() { return view.searchMode; },
		set searchMode(v) { view.searchMode = v; },
		get sourceFilter() { return view.sourceFilter; },
		set sourceFilter(v) { view.sourceFilter = v; },
		get installFilter() { return view.installFilter; },
		set installFilter(v) { view.installFilter = v; },
		get favoriteFilter() { return view.favoriteFilter; },
		set favoriteFilter(v) { view.favoriteFilter = v; },
		get chineseEcoFilter() { return view.chineseEcoFilter; },
		set chineseEcoFilter(v) { view.chineseEcoFilter = v; },
		get seriesFilter() { return view.seriesFilter; },
		set seriesFilter(v) { view.seriesFilter = v; },
		get triedFilter() { return view.triedFilter; },
		set triedFilter(v) { view.triedFilter = v; },
		get abandonedFilter() { return view.abandonedFilter; },
		set abandonedFilter(v) { view.abandonedFilter = v; },
		get journalTriedIds() { return view.plugin.journalTriedIds; },
		get journalEntryIds() { return view.plugin.journalEntryIds; },
		get journalAbandonedIds() { return view.plugin.journalAbandonedIds; },
		get journalStats() { return view.plugin.journalStats; },
		get verdictFilter() { return view.verdictFilter; },
		set verdictFilter(v) { view.verdictFilter = v; },
		get journalVerdictIds() { return view.plugin.journalVerdictIds; },
		get newWithinDays() { return view.newWithinDays; },
		set newWithinDays(v) { view.newWithinDays = v; },
		get updatedWithinDays() { return view.updatedWithinDays; },
		set updatedWithinDays(v) { view.updatedWithinDays = v; },
		get sortBy() { return view.sortBy; },
		set sortBy(v) { view.sortBy = v; },
		get sortByUserSelected() { return view.sortByUserSelected; },
		set sortByUserSelected(v) { view.sortByUserSelected = v; },
		get semanticSortBackup() { return view.semanticSortBackup; },
		set semanticSortBackup(v) { view.semanticSortBackup = v; },
		get dataLoaded() { return view.dataLoaded; },
		set dataLoaded(v) { view.dataLoaded = v; },
		get dataLoading() { return view.dataLoading; },
		set dataLoading(v) { view.dataLoading = v; },
		get lastListFetchAt() { return view.lastListFetchAt; },
		set lastListFetchAt(v) { view.lastListFetchAt = v; },
		get compareMode() { return view.compareMode; },
		set compareMode(v) { view.compareMode = v; },
		get compareSet() { return view.compareSet; },
		get favoritesSet() { return view.favoritesSet; },
		set favoritesSet(v) { view.favoritesSet = v; },
		get sortFavoritesFirst() { return view.sortFavoritesFirst; },
		set sortFavoritesFirst(v) { view.sortFavoritesFirst = v; },

		get aiSearchResult() { return view.aiSearchResult; },
		set aiSearchResult(v) { view.aiSearchResult = v; },
		get aiSearchPending() { return view.aiSearchPending; },
		set aiSearchPending(v) { view.aiSearchPending = v; },
		get aiSearchQueryCache() { return view.aiSearchQueryCache; },
		set aiSearchQueryCache(v) { view.aiSearchQueryCache = v; },
		get aiTranslateRunning() { return view.aiTranslateRunning; },
		set aiTranslateRunning(v) { view.aiTranslateRunning = v; },
		get translatedThisSession() { return view.translatedThisSession; },
		set translatedThisSession(v) { view.translatedThisSession = v; },

		// ── 视图滚动与测量状态 ──
		get visibleList() { return view.visibleList; },
		set visibleList(v) { view.visibleList = v; },
		get defaultRowH() { return view.defaultRowH; },
		set defaultRowH(v) { view.defaultRowH = v; },
		get rowGap() { return view.rowGap; },
		set rowGap(v) { view.rowGap = v; },
		get colCount() { return view.colCount; },
		set colCount(v) { view.colCount = v; },
		get lastListSignature() { return view.lastListSignature; },
		set lastListSignature(v) { view.lastListSignature = v; },
		get cardPool() { return view.cardPool; },
		set cardPool(v) { view.cardPool = v; },
		get pendingCards() { return view.pendingCards; },
		set pendingCards(v) { view.pendingCards = v; },
		get cardPoolCtx() { return view.cardPoolCtx; },
		set cardPoolCtx(v) { view.cardPoolCtx = v; },
		get cardById() { return view.cardById; },
		set cardById(v) { view.cardById = v; },
		get cachedRowH() { return view.cachedRowH; },
		set cachedRowH(v) { view.cachedRowH = v; },
		get layoutDirty() { return view.layoutDirty; },
		set layoutDirty(v) { view.layoutDirty = v; },
		get cachedScrollHeight() { return view.cachedScrollHeight; },
		set cachedScrollHeight(v) { view.cachedScrollHeight = v; },
		get pluginMap() { return view.pluginMap; },
		set pluginMap(v) { view.pluginMap = v; },
		get pluginMapSrc() { return view.pluginMapSrc; },
		set pluginMapSrc(v) { view.pluginMapSrc = v; },
		get disposed() { return view.disposed; },
		set disposed(v) { view.disposed = v; },

		get scrollRAF() { return view.scrollRAF; },
		set scrollRAF(v) { view.scrollRAF = v; },
		get scrollVelocity() { return view.scrollVelocity; },
		set scrollVelocity(v) { view.scrollVelocity = v; },
		get lastScrollTopSample() { return view.lastScrollTopSample; },
		set lastScrollTopSample(v) { view.lastScrollTopSample = v; },
		get lastScrollSampleAt() { return view.lastScrollSampleAt; },
		set lastScrollSampleAt(v) { view.lastScrollSampleAt = v; },
		get fillIdleHandle() { return view.fillIdleHandle; },
		set fillIdleHandle(v) { view.fillIdleHandle = v; },
		get measureRAF() { return view.measureRAF; },
		set measureRAF(v) { view.measureRAF = v; },
		get renderRAF() { return view.renderRAF; },
		set renderRAF(v) { view.renderRAF = v; },
		get descRAF() { return view.descRAF; },
		set descRAF(v) { view.descRAF = v; },
		get debounceTimer() { return view.debounceTimer; },
		set debounceTimer(v) { view.debounceTimer = v; },
		get scrollPosTimer() { return view.scrollPosTimer; },
		set scrollPosTimer(v) { view.scrollPosTimer = v; },
		get resizeObserver() { return view.resizeObserver; },
		set resizeObserver(v) { view.resizeObserver = v; },

		// ── DOM 引用 ──
		get scrollViewport() { return view.scrollViewport; },
		set scrollViewport(v) { view.scrollViewport = v; },
		get scrollCardLayer() { return view.scrollCardLayer; },
		set scrollCardLayer(v) { view.scrollCardLayer = v; },
		get updatesListEl() { return view.updatesListEl; },
		set updatesListEl(v) { view.updatesListEl = v; },
		get betaListEl() { return view.betaListEl; },
		set betaListEl(v) { view.betaListEl = v; },
		get cssSnippetListEl() { return view.cssSnippetListEl; },
		set cssSnippetListEl(v) { view.cssSnippetListEl = v; },
		cssStore: view.cssStore,
		renderCssSnippetsList: () => view.renderCssSnippetsList(),
		get favoritesListEl() { return view.favoritesListEl; },
		set favoritesListEl(v) { view.favoritesListEl = v; },
		get favoriteGroupFilter() { return view.favoriteGroupFilter; },
		set favoriteGroupFilter(v) { view.favoriteGroupFilter = v; },
		get favKeyword() { return view.favKeyword; },
		set favKeyword(v) { view.favKeyword = v; },
		renderFavoritesList: () => view.renderFavoritesList(),
		get resultCountEl() { return view.resultCountEl; },
		set resultCountEl(v) { view.resultCountEl = v; },
		get aiTranslateBtnEl() { return view.aiTranslateBtnEl; },
		set aiTranslateBtnEl(v) { view.aiTranslateBtnEl = v; },
		get aiProgressEl() { return view.aiProgressEl; },
		set aiProgressEl(v) { view.aiProgressEl = v; },
		get refreshBtn() { return view.refreshBtn; },
		set refreshBtn(v) { view.refreshBtn = v; },
		get backTopBtn() { return view.backTopBtn; },
		set backTopBtn(v) { view.backTopBtn = v; },
		get scrollBottomBtn() { return view.scrollBottomBtn; },
		set scrollBottomBtn(v) { view.scrollBottomBtn = v; },
		get compareTrayEl() { return view.compareTrayEl; },
		set compareTrayEl(v) { view.compareTrayEl = v; },
		get scrollPosEl() { return view.scrollPosEl; },
		set scrollPosEl(v) { view.scrollPosEl = v; },
		get lastScrollPosText() { return view.lastScrollPosText; },
		set lastScrollPosText(v) { view.lastScrollPosText = v; },
	get facetContainerEl() { return view.facetContainerEl; },
	set facetContainerEl(v) { view.facetContainerEl = v; },
	get catRowEl() { return view.catRowEl; },
	set catRowEl(v) { view.catRowEl = v; },
	get refreshFacets() { return view.refreshFacets; },
	set refreshFacets(v) { view.refreshFacets = v; },
		get authorRowEl() { return view.authorRowEl; },
		set authorRowEl(v) { view.authorRowEl = v; },
		get guidanceEl() { return view.guidanceEl; },
		set guidanceEl(v) { view.guidanceEl = v; },
		get authorFacetEl() { return view.authorFacetEl; },
		set authorFacetEl(v) { view.authorFacetEl = v; },
		get allPlugins() { return view.plugins; },
		get featuredSectionEl() { return view.featuredSectionEl; },
		set featuredSectionEl(v) { view.featuredSectionEl = v; },
		get featuredGridEl() { return view.featuredGridEl; },
		set featuredGridEl(v) { view.featuredGridEl = v; },

		// ── Facet / 作者 ──
		get searchIndex() { return view.searchIndex; },
		filterCache: view.filterCache,
		get selectedCategories() { return view.selectedCategories; },
		set selectedCategories(v) { view.selectedCategories = v; },
		get authorFilter() { return view.authorFilter; },
		set authorFilter(v) { view.authorFilter = v; },
		get advancedOpen() { return view.advancedOpen; },
		set advancedOpen(v) { view.advancedOpen = v; },
get authorFacetList() { return view.authorFacetList; },
	set authorFacetList(v) { view.authorFacetList = v; },
	get authorExpanded() { return view.authorExpanded; },
	set authorExpanded(v) { view.authorExpanded = v; },
		get activeAuthorLetter() { return view.activeAuthorLetter; },
		set activeAuthorLetter(v) { view.activeAuthorLetter = v; },
		get recommendedOnly() { return view.recommendedOnly; },
		set recommendedOnly(v) { view.recommendedOnly = v; },

		// ── 统计 ─
		get statsMap() { return view.statsMap; },
		set statsMap(v) { view.statsMap = v; },
		get releaseDatesMap() { return view.releaseDatesMap; },
		get installedIds() { return view.installedIds; },
		set installedIds(v) { view.installedIds = v; },
		get enabledIds() { return view.enabledIds; },
		set enabledIds(v) { view.enabledIds = v; },
		get installedVersions() { return view.installedVersions; },
		set installedVersions(v) { view.installedVersions = v; },
		get outdatedIds() { return view.outdatedIds; },
		get outdatedInfo() { return view.outdatedInfo; },
		get viewTab() { return view.viewTab; },
		set viewTab(v) { view.viewTab = v; },
		get updateSelection() { return view.updateSelection; },
		set updateSelection(v) { view.updateSelection = v; },
		get updatesViewMode() { return view.updatesViewMode; },
		set updatesViewMode(v) { view.updatesViewMode = v; },
		get installingIds() { return view.installingIds; },
		set installingIds(v) { view.installingIds = v; },
		get updatingIds() { return view.updatingIds; },

		// ── 智能信号 ──
		get smartSignals() { return view.smartSignals; },
		get pluginsRev() { return view.pluginsRev; },
		set pluginsRev(v) { view.pluginsRev = v; },
		get smartSignalsRev() { return view.smartSignalsRev; },
		set smartSignalsRev(v) { view.smartSignalsRev = v; },

		// ── 推荐引擎 ──
		get trendingEngine() { return view.trendingEngine; },
		get trendingScores() { return view.trendingScores; },
		get recommendScores() { return view.recommendScores; },
		get invertedIndex() { return view.invertedIndex; },

		// ── 其他 ──
		get focusedCardIdx() { return view.focusedCardIdx; },
		set focusedCardIdx(v) { view.focusedCardIdx = v; },
		get listState() { return view.listState; },
		set listState(v) { view.listState = v; },
		get featuredCollapsed() { return view.featuredCollapsed; },
		set featuredCollapsed(v) { view.featuredCollapsed = v; },

		// ── 详情页模式 ──
		get activeDrawer() { return view.activeDrawer; },
		set activeDrawer(v) { view.activeDrawer = v; },
		enterDetailMode: view.enterDetailMode.bind(view),
		exitDetailMode: view.exitDetailMode.bind(view),

		// ── 持久化动作（统一门面）──
		saveSettings: () => view.plugin.saveSettings(),
		flushSaveSettings: () => view.plugin.flushSaveSettings(),
		saveTranslatorData: () => view.plugin.saveTranslatorData(),
		flushTranslatorData: () => view.plugin.flushTranslatorData(),
		// 埋点已移除：track 保留为 no-op 以维持调用点接口稳定（不写盘、不计数）。
		track: () => {},

		// ── 模块方法（一次性绑好 this）──
		loadAndRender: view.loadAndRender.bind(view),
		ensureDataLoaded: view.ensureDataLoaded.bind(view),
		fetchPlugins: view.fetchPlugins.bind(view),
		refreshData: view.refreshData.bind(view),
		updateRefreshTooltip: view.updateRefreshTooltip.bind(view),
		relativeTime: view.relativeTime.bind(view),
		reportNewPluginDelta: view.reportNewPluginDelta.bind(view),
		mirrorConfig: view.mirrorConfig.bind(view),
		fetchStatsAndMerge: view.fetchStatsAndMerge.bind(view),
		mergeStatsIntoPlugins: view.mergeStatsIntoPlugins.bind(view),
		mergeStatsFromCache: view.mergeStatsFromCache.bind(view),
		snapshotInstalled: view.snapshotInstalled.bind(view),
		buildSearchIndex: view.buildSearchIndex.bind(view),
		buildAuthorFacet: view.buildAuthorFacet.bind(view),
		renderAuthorFacet: view.renderAuthorFacet.bind(view),
		toggleAuthorFilter: view.toggleAuthorFilter.bind(view),
		applySearchInput: view.applySearchInput.bind(view),
		showAIPendingHint: view.showAIPendingHint.bind(view),
		showAIConfigGuide: view.showAIConfigGuide.bind(view),
		showLoadingState: view.showLoadingState.bind(view),
		updateStats: view.updateStats.bind(view),
		applyAIConfig: view.applyAIConfig.bind(view),
		updateGuidance: view.updateGuidance.bind(view),
		updateFacetVisibility: view.updateFacetVisibility.bind(view),
		showSearchGuide: view.showSearchGuide.bind(view),
		renderFeaturedSection: view.renderFeaturedSection.bind(view),
		ensureFeaturedSection: view.ensureFeaturedSection.bind(view),
		hideFeaturedSection: view.hideFeaturedSection.bind(view),
		renderPluginList: view.renderPluginList.bind(view),
		recomputeSmartSignalsIfNeeded: view.recomputeSmartSignalsIfNeeded.bind(view),
		runFilterPipeline: view.runFilterPipeline.bind(view),
		updateListChrome: view.updateListChrome.bind(view),
		invalidateAndRender: view.invalidateAndRender.bind(view),
		postRenderSync: view.postRenderSync.bind(view),
		refreshCardState: view.refreshCardState.bind(view),
		updatePlugin: (id, silent, version, opts) => view.updatePlugin(id, silent, version, opts),
		updateAll: (onProgress) => view.updateAll(onProgress),
		switchViewTab: (tab) => view.switchViewTab(tab),
		updateSelected: (ids, onProgress) => view.updateSelected(ids, onProgress),
		renderUpdatesList: () => view.renderUpdatesList(),
		renderBetaList: () => view.renderBetaList(),
		get betaPlugins() { return view.plugin.settings.betaPlugins; },
		updateBetaPluginById: (id) => view.plugin.updateBetaPluginById(id),
		updateAllBetaPlugins: () => view.plugin.updateAllBetaPlugins(),
		setBetaFrozen: (id, frozen) => view.plugin.setBetaFrozen(id, frozen),
		removeBetaPlugin: (id) => view.plugin.removeBetaPlugin(id),
		openDirectInstall: (kind, onInstalled) => view.plugin.openDirectInstall(kind, onInstalled),
		recordBetaInstall: (info) => view.plugin.recordBetaInstall(info),
		get pluginVersionPins() { return view.plugin.settings.pluginVersionPins; },
		pinPluginVersion: (id, version) => view.pinPluginVersion(id, version),
		listPluginVersions: (repo, force) => view.listPluginVersions(repo, force),
		get pluginDeps() { return view.plugin.pluginDeps; },
		/** 卡片徽标用：依赖数据集（与 pluginDeps 同源；CardRenderContext 字段名是 depGraph） */
		get depGraph() { return view.plugin.pluginDeps; },
		/** 卡片徽标用：官方列表 id 集合（判定依赖目标能否给出安装入口） */
		get knownPluginIds() { return new Set(view.plugins.map((p) => p.id)); },
		fixDep: (id, action) => view.fixDep(id, action),
		ensurePluginDeps: (id, repo) => view.ensurePluginDeps(id, repo),
		fillVisibleWindow: view.fillVisibleWindow.bind(view),
		updateWindow: view.updateWindow.bind(view),
		get windowStart() { return view.windowStart; },
		set windowStart(v) { view.windowStart = v; },
		get windowEnd() { return view.windowEnd; },
		set windowEnd(v) { view.windowEnd = v; },
		get spacerTop() { return view.spacerTop; },
		set spacerTop(v) { view.spacerTop = v; },
		get spacerBottom() { return view.spacerBottom; },
		set spacerBottom(v) { view.spacerBottom = v; },
		measureLayout: view.measureLayout.bind(view),
		measureLayoutIfNeeded: view.measureLayoutIfNeeded.bind(view),
		scheduleRender: view.scheduleRender.bind(view),
		renderWindow: view.renderWindow.bind(view),
		onCardClick: view.onCardClick.bind(view),
		toggleFavorite: view.toggleFavorite.bind(view),
		onCardKeydown: view.onCardKeydown.bind(view),
		focusCardByIdx: view.focusCardByIdx.bind(view),
		flashAction: view.flashAction.bind(view),
		openDetailDrawer: view.openDetailDrawer.bind(view),
		openReviewDrawer: view.openReviewDrawer.bind(view),
		computeSimilarFor: view.computeSimilarFor.bind(view),
		updateCompareTray: view.updateCompareTray.bind(view),
		openCompareModal: view.openCompareModal.bind(view),
		enterCompareMode: view.enterCompareMode.bind(view),
		exitCompareMode: view.exitCompareMode.bind(view),
		refreshCompareHighlights: view.refreshCompareHighlights.bind(view),
		updateScrollButtons: view.updateScrollButtons.bind(view),
		updateScrollPosBadge: view.updateScrollPosBadge.bind(view),
		announceStatus: view.announceStatus.bind(view),
		refreshCardTranslation: view.refreshCardTranslation.bind(view),
		updateAiTranslateButton: view.updateAiTranslateButton.bind(view),
		runAISearch: view.runAISearch.bind(view),
		aiTranslateAllPending: view.aiTranslateAllPending.bind(view),
		setAIProgressDone: view.setAIProgressDone.bind(view),
		removeCompareTray: view.removeCompareTray.bind(view),
		tryLoadCachedPluginList: view.tryLoadCachedPluginList.bind(view),
		register: view.register.bind(view),
		getRecommendedIds: () => view.plugin.getRecommendedIds(),
		buildLocalIndex: (force?: boolean) => view.plugin.buildLocalIndex(force),
		warmupLocalEmbedding: () => view.plugin.warmupLocalEmbedding(),
		get translateVisibleTimer() { return view.translateVisibleTimer; },
		set translateVisibleTimer(v) { view.translateVisibleTimer = v; },
		isTranslated: view.isTranslated.bind(view),
	};
}
