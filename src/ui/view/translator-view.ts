/**
 * 主视图 ChinesePluginMarketView（Obsidian ItemView 子类）。
 *
 * 视图生命周期与容器搭建，并把渲染/数据/卡片/工具栏职责委托给
 * view-render / view-data / view-cards / view-chrome 等模块。
 */

import {
	ItemView,
	WorkspaceLeaf,
	Platform,
	Notice,
} from "obsidian";
import { toHTMLElement, q } from "@ui/dom/dom";
import { renderUpdatesList } from "@ui/view/view-updates";
import { renderBetaList } from "@ui/view/view-beta";
import { renderCssSnippetsList } from "@ui/view/view-css-snippets";
import { renderFavoritesList, FAV_GROUP_ALL } from "@ui/view/view-favorites";
import type { CssStorePort } from "@ui/settings/snippet-manage-store";
import { ensureDepsFor } from "@ui/view/deps-lazy";
import { Translator, type PluginInfo, type TranslateResult, type AISearchResult } from "@domain/catalog/translator";
import { type MirrorSource } from "@domain/catalog/mirror";
import { type PluginStat } from "@domain/catalog/stats";
import { type SortBy } from "@domain/filter/sort";
import {
	FilterCache,
	type SearchMode,
	type SourceFilter,
	type InstallFilter,
	type FavoriteFilter,
	type ChineseEcoFilter,
	type SeriesFilter,
	type TriedFilter,
	type AbandonedFilter,
	type VerdictFilter,
} from "@domain/filter/filter";
import { makeT, type I18nKey } from "@shared/i18n";
import { type CardRenderContext } from "@ui/components/card-render";
import type { PluginDetailDrawer } from "@ui/components/detail-drawer";
import { type SignalId } from "@domain/filter/smart-signal";
import { type ListState } from "@ui/dom/list-state";
import { TrendingEngine } from "@domain/recommend/trending";
import { InvertedIndex } from "@domain/recommend/similar";
import { type AuthorGroup } from "@translation/lexicon/pinyin-init";
import { createDefaultManageSettings } from "@domain/manage/group";
import type { ManageSettings } from "@domain/manage/types";
import type { BetaPluginEntry } from "@app/beta-updater";

import type ChinesePluginMarketPlugin from "@app/plugin";
import { updatePluginCore } from "@app/plugin-updater";
import { fetchPluginVersions } from "@data/platform/plugin-versions";
// ──────────────────────────────────────────
// 常量
// ──────────────────────────────────────────

// 全局常量（VIEW_TYPE / LAYOUT / SEARCH_MODES / PLUGINS_URL）已收敛至 ./constants，
// 作为唯一来源，避免 view 模块跨文件引用本中枢模块的常量（审计 P2-4）。
import { VIEW_TYPE, LAYOUT } from "@shared/constants";
import { cancelIdle } from "@shared/platform";

/** 后台更新检测轮询间隔：对齐 stats 缓存 TTL（6h），避免过频网络请求 */
const UPDATE_POLL_MS = 6 * 60 * 60 * 1000;

/**
 * 插件标题显示模式（全局偏好，卡片与原生已安装插件列表共用）。
 * - translated：中文译名优先（点标题可切英文）
 * - original：原标题优先（点标题可切中文）
 * - both：原名不动，译名以浅灰小字并列附在原名后（不替换原名）
 */
export type NameDisplayMode = "translated" | "original" | "both";

export interface ChinesePluginMarketSettings {
	/** 已在足迹页查看过的评测；再次编辑后会重新标记为未读。 */
	journalSeenIds: string[];
	useMyMemory: boolean;
	/** B 站翻译（免费）通道（Index-Translate，免密钥） */
	useBilibili: boolean;
	secretId: string;
	secretKey: string;
	region: string;
	// 百度机器翻译（可选，通用翻译 API：appid + 密钥）
	baiduAppId: string;
	baiduKey: string;
	sourceFilter: SourceFilter;
	// AI 智能搜索
	aiSearchEnabled: boolean;
	aiSearchBaseURL: string;
	aiSearchApiKey: string;
	aiSearchModel: string;
	aiSearchShowReason: boolean;
	/** 真实 query 脱敏采样：默认关闭，仅显式开启且配置接收端后发送特征与排序指标 */
	querySamplingEnabled: boolean;
	querySamplingEndpoint: string;
	querySamplingRate: number;
	// Embedding 向量召回（阶段 2 + 2.5）
	embeddingSource: "keyword" | "api" | "local";
	embeddingBaseURL: string;
	embeddingApiKey: string;
	embeddingModel: string;
	// 本地模型（阶段 2.5）
	embeddingLocalModel: string;
	embeddingLocalWasmPaths: string;
	/** HF 模型下载镜像源（空 = 官方 huggingface.co；国内可填 https://hf-mirror.com/） */
	embeddingRemoteHost: string;
	/** 启动时预热本地模型（默认 false）：开启后浏览器空闲时段预加载本地向量模型，
	 * 使首次 AI 搜索/向量检索零冷启动；代价是启动后约 3 秒一股明显卡顿
	 * （25MB WASM 编译 + 模型下载）。默认关闭可消除该卡顿；首次检索由懒热路径覆盖。 */
	embeddingWarmupOnStartup: boolean;
	// 自适应数据源（默认直连，网络受限时自动降级并记忆可用加速通道）
	mirrorSource: MirrorSource;
	mirrorCustomBase: string;
	/** 自适应选中的生效通道（运行时记录，非用户固定选择） */
	activeSourceId?: string;
	activeSourceAt?: number;
	// 自托管翻译源（DeepLX / LibreTranslate 等本地服务，零成本、质量优先；不填则不启用）
	selfHostedTranslators: { type: "deeplx" | "libretranslate"; baseUrl: string }[];
	// 结果排序（产品改进 #5）
	sortBy: SortBy;
	// 个人收藏集：用户主动收藏的插件 id（持久化，随使用时间复利）
	favorites: string[];
	/** 收藏分组名清单（有序，允许空组存在） */
	favoriteGroupNames: string[];
	/** 收藏分组：插件 id → 组名（未出现在表内 = 未分组） */
	favoriteGroupOf: Record<string, string>;
	/** 新上线窗口天数：null 表示不过滤（默认），可选 1/3/7/30/90/365 */
	newWithinDays: number | null;
	/** 更新时间筛选：正数=近 N 天内有版本更新；负数=超过 |N| 天未更新；null=不过滤（默认） */
	updatedWithinDays: number | null;
	/** 默认上线窗口（设置预设，打开市场时套用；null = 不过滤） */
	defaultNewWithinDays: number | null;
	/** 默认更新窗口预设（正数=近N天内有更新，负数=超|N|天未更新；打开市场时套用，null=不过滤） */
	defaultUpdatedWithinDays: number | null;
	/** 卡片显示维护健康度徽标（healthy/aging/at-risk 彩色点） */
	showHealthBadge: boolean;
	/** 把 at-risk（停更风险）插件在列表沉底折叠 */
	demoteAtRisk: boolean;
	/** 健康度「活跃」阈值天数（≤ 该值判 healthy） */
	healthHealthyDays: number;
	/** 健康度「风险」阈值天数（> 该值判 at-risk） */
	healthAgingDays: number;
	/** 启用下载趋势采样（trending.ts） */
	trendSampling: boolean;
	/** 趋势采样间隔（ms）：1h/6h/12h/24h 之一 */
	trendIntervalMs: number;
	/** 趋势采样保留天数（> 该值的旧采样清理） */
	trendKeepDays: number;
	/** 已安装插件有可用更新时，在列表卡片标红点提醒（轻量版，无后台轮询） */
	notifyInstalledUpdates: boolean;
	/**
	 * 插件标题显示模式：
	 * - translated：中文译名优先（点标题可切英文）
	 * - original：原标题优先（点标题可切中文）
	 * - both：原名不动，译名以浅灰小字并列附在原名后（原生已安装插件列表同样显示译名）
	 */
	nameDisplay: NameDisplayMode;
	/** 是否显示左侧栏「插件搜索」图标（关闭后仍可从命令面板使用全部功能） */
	showRibbonIcon: boolean;
	/** 内部标记：已把旧默认「中文译名优先」一次性迁移到「原名 + 译名并列」（不再重复迁移） */
	nameDisplayBothDefaultApplied?: boolean;
	/** 插件启用组合预设（Profile）：命名快照，一键应用切换启用集。不碰自身。 */
	profiles: PluginProfile[];
	/** 选品对比集：用户暂存比对清单的插件 id（跨会话持久化） */
	compare: string[];
	/** 翻译记忆库存放文件夹（vault 根相对路径）；留空或默认「插件翻译记忆库」 */
	tmFolder: string;
	/** 评测台账笔记存放文件夹（vault 根相对路径）；留空 = 默认藏进 .obsidian 私有目录 */
	reviewFolder: string;
	/** 设置页即时机翻：是否启用（钩住 Setting 组件，翻译其他插件设置页文案） */
	translateSettingsEnabled: boolean;
	/** 设置页翻译通道：free=B 站免费翻译（零配置）；baidu=百度机器翻译（需配置） */
	translateSettingsProvider: "free" | "baidu";
	/** 不翻译的插件 ID（逗号/空白分隔），用于个别会回读自身 DOM 文案的插件 */
	translateSettingsBlacklist: string;
	/** 设置页翻译串缓存（跨会话持久，超额自动淘汰最旧） */
	settingsTranslateCache: Record<string, string>;
	/** 已装插件管理（增强原生「设置 → 社区插件」页：分组 / 备注 / 筛选） */
	manage: ManageSettings;
	/** 直链 Beta 插件跟踪表：记录「从直链装上的插件」来源，支持回头更新（P0） */
	betaPlugins: BetaPluginEntry[];
	/** 启动时自动检查并更新未冻结的 Beta 插件（仅桌面端） */
	betaAutoUpdate: boolean;
	/**
	 * 插件版本固定表（BRAT 式）：插件 id → 固定版本号（GitHub tag）。
	 * 不在表内的插件 = 跟随最新（默认，参与「检查更新」提示）。
	 * 已固定的插件不参与可更新检测，只有手动改版本才会重新下载。
	 */
	pluginVersionPins: Record<string, string>;
}

/** 单个启用组合 Profile：命名 + 启用插件 id 列表 + 可选绑定工作区布局 */
export interface PluginProfile {
	/** 预设名（如「写作」「阅读」「项目管理」） */
	name: string;
	/** 该预设下应启用的插件 id 集合 */
	enabled: string[];
	/**
	 * 绑定的工作区布局快照（app.workspace.getLayout() 的返回对象）。
	 * 切换组合时若存在则 changeLayout 恢复该布局；null/缺省=不切布局。
	 * 自管快照（纯公开 API），不复用 Obsidian「管理工作区」的已存布局。
	 */
	layout?: Record<string, unknown> | null;
}

export const DEFAULT_SETTINGS: ChinesePluginMarketSettings = {
	journalSeenIds: [],
	useMyMemory: true,
	useBilibili: true,
	secretId: "",
	secretKey: "",
	region: "ap-guangzhou",
	baiduAppId: "",
	baiduKey: "",
	sourceFilter: "all",
	aiSearchEnabled: false,
	aiSearchBaseURL: "https://api.deepseek.com",
	aiSearchApiKey: "",
	aiSearchModel: "deepseek-chat",
	aiSearchShowReason: false,
	querySamplingEnabled: false,
	querySamplingEndpoint: "",
	querySamplingRate: 0.1,
	embeddingSource: "local", // 默认走本地向量（multilingual-e5-small + WebGPU/WASM，中英跨语言）
	embeddingBaseURL: "https://api.openai.com",
	embeddingApiKey: "",
	embeddingModel: "text-embedding-3-small",
	embeddingLocalModel: "Xenova/multilingual-e5-small",
	embeddingLocalWasmPaths: "",
	embeddingRemoteHost: "", // 空 = 跟随默认镜像 hf-mirror.com（normalizeRemoteHost）；海外/自托管显式填 https://huggingface.co/ 等
	embeddingWarmupOnStartup: false, // 默认不启动期预热，避免进入界面后约 3s 的卡顿
	mirrorSource: "auto", // 默认直连 GitHub；仅网络受限时自动降级到加速通道并记忆
	mirrorCustomBase: "",
	selfHostedTranslators: [], // 默认无自托管翻译源，行为完全不变
	sortBy: "relevance",
	favorites: [],
	favoriteGroupNames: [],
	favoriteGroupOf: {},
	compare: [],
	tmFolder: "", // 留空 = 默认藏进 .obsidian 私有目录（不污染 vault、不被其他插件检索）
	reviewFolder: "", // 留空 = 默认藏进 .obsidian 私有目录下的 reviews/
	newWithinDays: null,
	updatedWithinDays: null,
	defaultNewWithinDays: null,
	defaultUpdatedWithinDays: null,
	showHealthBadge: true,
	demoteAtRisk: false,
	healthHealthyDays: 120,
	healthAgingDays: 365,
	trendSampling: true,
	trendIntervalMs: 6 * 60 * 60 * 1000,
	trendKeepDays: 90,
	notifyInstalledUpdates: true,
	nameDisplay: "both",
	showRibbonIcon: true,
	nameDisplayBothDefaultApplied: false,
	profiles: [],
	translateSettingsEnabled: false,
	translateSettingsProvider: "free",
	translateSettingsBlacklist: "",
	settingsTranslateCache: {},
	manage: createDefaultManageSettings(),
	betaPlugins: [],
	betaAutoUpdate: false,
	pluginVersionPins: {},
};

/**
 * 平台感知的默认设置工厂（#6：移动端语义搜索降级）。
 * 桌面端沿用 DEFAULT_SETTINGS（embeddingSource = "local"）；
 * 移动端默认 "keyword"（零 WASM），避免 26MB ONNX WASM 弱网下载慢 +
 * 模型加载/推理吃内存拖垮整个 Obsidian，甚至 4 分钟 worker 初始化超时致语义搜索失效。
 * 用户仍可在设置页手动切到 local（自担风险）。
 */
export function getDefaultSettings(): ChinesePluginMarketSettings {
	// 测试/非常规环境下 Platform 可能未定义或访问抛错，统一按桌面端默认处理（embeddingSource = "local"）。
	let isMobile = false;
	try {
		isMobile = typeof Platform !== "undefined" && Platform.isMobile === true;
	} catch {
		isMobile = false;
	}
	// manage 是可变对象，必须每次新建：加载设置走的是 Object.assign 浅合并，
	// 若直接沿用 DEFAULT_SETTINGS.manage，任何改动都会污染进程内的默认常量。
	// pluginVersionPins 同理（可变的固定版本表），一并重建避免共享引用。
	const base = {
		...DEFAULT_SETTINGS,
		manage: createDefaultManageSettings(),
		pluginVersionPins: {},
	};
	return isMobile ? { ...base, embeddingSource: "keyword" } : base;
}

// ──────────────────────────────────────────
// 翻译视图
// ──────────────────────────────────────────


import { loadAndRender, updateGuidance, updateFacetVisibility, showSearchGuide, showAIPendingHint, showAIConfigGuide, showLoadingState, updateStats, applyAIConfig, announceStatus, updateScrollButtons, updateScrollPosBadge } from "@ui/view/view-chrome";
import { ensureDataLoaded, fetchPlugins, refreshData, updateRefreshTooltip, relativeTime, reportNewPluginDelta, mirrorConfig, fetchStatsAndMerge, mergeStatsIntoPlugins, mergeStatsFromCache, snapshotInstalled, refreshOutdated, buildSearchIndex, buildAuthorFacet, renderAuthorFacet, toggleAuthorFilter, applySearchInput, aiTranslateAllPending, setAIProgressDone, refreshCardTranslation, updateAiTranslateButton, disposeViewDataCache } from "@ui/view/view-data";
import { runAISearch } from "@ui/view/view-ai-search";
import { disposeAISearch } from "@ui/view/view-search-state";
import { renderPluginList, recomputeSmartSignalsIfNeeded, runFilterPipeline, updateListChrome, invalidateAndRender, postRenderSync, refreshCardState, measureLayout, measureLayoutIfNeeded, scheduleRender, renderWindow, fillVisibleWindow, updateWindow, disposeRenderTimers } from "@ui/view/view-render";
import { startInstalledWatch } from "@ui/view/installed-watch";
import { onCardClick, handleInstall, handleToggleEnabled, toggleFavorite, onCardKeydown, focusCardByIdx, flashAction, computeSimilarFor, openDetailDrawer as _openDetailDrawer } from "@ui/view/view-cards";
import { renderFeaturedSection, ensureFeaturedSection, hideFeaturedSection } from "@ui/view/view-featured";
import { createViewContext, type ViewContext, type ViewTab, type UpdatesViewMode } from "@ui/view/view-context";
import { updateCompareTray, openCompareModal, enterCompareMode, exitCompareMode } from "@ui/view/view-compare";
import { disposeComparePage } from "@ui/components/compare-view";

export class ChinesePluginMarketView extends ItemView {
	public translator: Translator;
	public plugin: ChinesePluginMarketPlugin;
	public plugins: PluginInfo[] = [];
	public translatedResults: Record<string, TranslateResult> = {};
	public searchQuery = "";
	/** facet 行重渲染回调（由 view-toolbar 装配时经 ctx 写入；装配前为 no-op） */
	public refreshFacets: () => void = () => {};
  /** 对比模式标记（对比模式下替换列表内容为对比页面） */
  public compareMode = false;
  /** 当前打开的详情抽屉（与对比模式互斥，同时只能存在一个） */
	public activeDrawer: PluginDetailDrawer | null = null;
	/** 数据是否已加载（产品定位：默认不加载，首次搜索时才拉取+翻译） */
	public dataLoaded = false;
	/** 数据加载进行中，避免重复触发 */
	public dataLoading = false;
	/** 上次成功拉取社区插件列表的时间戳（ms），用于 TTL 自动失效判断是否需重拉 */
	public lastListFetchAt = 0;
	/** 手动刷新按钮引用（用于刷新中置灰 + tooltip 更新上次更新时间） */
	public refreshBtn: HTMLButtonElement | null = null;
	/** 列表区单一状态机（guide/loading/error/aiPending/aiConfig/list）。计数可见性由状态派生。 */
	public listState: ListState = "guide";
	/** 渲染排期专用 rAF 标志，与 scrollRAF 分离，避免两者互相丢弃对方的帧 */
	public renderRAF = 0;
	public descRAF = 0; // 与 scheduleRender 分离，防止描述展开回调被吞
	/** 视图已卸载标记：卸载后置 true，异步路径据此尽早退出（见 onClose） */
	public disposed = false;
	/** 已安装状态监听的清理函数（#14：fs.watch 桌面 / 轮询移动），onClose 时调用 */
	public installedWatchDispose: (() => void) | null = null;
	/** 后台更新检测轮询定时器句柄（onClose 时清理，避免泄漏） */
	public updatePollTimer: number | null = null;
	/** 结果计数元素引用（常驻工具栏内，搜索后显示「找到 N 个插件」） */
	public resultCountEl: HTMLElement | null = null;
	/** 「AI 一键翻译」按钮与进度元素（仅筛选「未翻译」时显示，聚焦 AI 战略） */
	public aiTranslateBtnEl: HTMLButtonElement | null = null;
	public aiProgressEl: HTMLElement | null = null;
	public aiTranslateRunning = false;
	/** 本次会话用户主动触发的翻译计数（历史缓存命中不计入）。见 ViewContext.translatedThisSession */
	public translatedThisSession = 0;

	/** AI 搜索状态 */
	public aiSearchResult: AISearchResult | null = null;
	public aiSearchPending = false;
	public aiSearchQueryCache = "";

	/** 当前搜索模式 */
	public searchMode: SearchMode = "keyword";

	/** 界面文案函数，返回中文文案 */
	public readonly t: (key: I18nKey, vars?: import("@shared/i18n").I18nVars) => string = makeT();

	/** 判断插件是否有任何译文（本次会话或历史落盘）。
	 *  用于"从未翻译"筛选：排除所有已有译文的插件，只显示真正从未被翻译过的。 */
	public isTranslated(plugin: PluginInfo): boolean {
		// 1) 本次会话已翻译
		if ((this.translatedResults[plugin.id]?.source ?? "original") !== "original") return true;
		// 2) 历史落盘译文（cache 非 original / TM 已采纳 / AI 固化资产）
		return this.translator.hasAnyTranslation(plugin.id, plugin);
	}

	// ── 视图滚动状态（原生滚动 + content-visibility 窗口化懒填充）──
	public scrollViewport: HTMLElement | null = null;
	public scrollCardLayer: HTMLElement | null = null;
	// 两个滚动快捷按钮（回到顶部 / 一键置底），存字段供类方法统一同步可见性
	public backTopBtn: HTMLButtonElement | null = null;
	public scrollBottomBtn: HTMLButtonElement | null = null;
	public visibleList: PluginInfo[] = []; // 过滤+排序后的完整列表（不创建 DOM）
	// 选品对比：内存态选中集合（不持久化）；对比集数量不限
	public compareSet: Set<string> = new Set();
	// 个人收藏集：持久化到 settings.favorites，开视图时水合为 Set 供 O(1) 判定
	public favoritesSet: Set<string> = new Set();
	// 「仅已收藏」筛选开关（工具栏 toggle，不持久化）
	public sortFavoritesFirst = false;
	public compareTrayEl: HTMLElement | null = null;
	public scrollRAF = 0;
	/** 滚动速度采样（像素/秒）：由滚动监听按 ΔscrollTop/Δt 实时估算，供 PREFETCH_ROWS 速度自适应 */
	public scrollVelocity = 0;
	/** 速度采样基线（上一次 scroll 事件的 scrollTop 与 timestamp） */
	public lastScrollTopSample = 0;
	public lastScrollSampleAt = 0;
	/** requestIdleCallback 句柄：fillVisibleWindow 超量分帧填充的挂起任务，卸载时取消避免幽灵写盘 */
	public fillIdleHandle: number | null = null;
	public measureRAF = 0; // 与 scrollRAF 分离，避免 ResizeObserver 与 scroll 互相丢弃对方帧
	public colCount = 0; // 当前可见列数，由测量得到并同步给 grid
	// ── 固定网格行高缓存（per-view 实例字段）──
	/** 固定网格行高缓存（卡片高 + 行距），供滚动时可见窗口计算复用，避免每帧 getComputedStyle 回流 */
	public cachedRowH = 0;
	/** 布局参数是否失效：尺寸/列数变化后置 true，measureLayout 仅在脏时重新测量 */
	public layoutDirty = true;
	/** scrollHeight 缓存：内容/列数不变时为常量，updateScrollButtons 每帧复用避免强制重排；失效时为 null 回退实测 */
	public cachedScrollHeight: number | null = null;
	/** 插件 id→PluginInfo 查表缓存（per-view，消除 refreshCardTranslation 内 O(n) 线性扫描） */
	public pluginMap: Map<string, PluginInfo> | null = null;
	/** pluginMap 的失效键（以 pluginsRev 版本号为键，数据被替换/合并时失效重建） */
	public pluginMapSrc: number | null = null;
	public defaultRowH: number = LAYOUT.DEFAULT_ROW_H; // 固定卡片行高的 fallback 值（实测前/兜底）
	public rowGap: number = LAYOUT.DEFAULT_ROW_GAP; // 卡片行间距（来自 CSS grid gap），运行时由实测值覆盖
	public resizeObserver: ResizeObserver | null = null;
	public debounceTimer: number | undefined;
	/** 虚拟滚动卡片元素池：滚出窗口的卡片入池，滚入时原地更新内容复用，省掉重复建节点 / SVG 重解析 */
	public cardPool: HTMLElement[] = [];
	/** 窗口外未填充内容的卡片集合：renderWindow 窗口化懒填充时登记，进入视口由 fillVisibleWindow 填充 */
	public pendingCards: Set<HTMLElement> = new Set();
	/** 卡片骨架构建上下文（仅用 t + onDescToggle），常驻供池化元素复用 */
	public cardPoolCtx: CardRenderContext | null = null;
	/** 插件 id → 卡片 DOM 的持久化索引：renderWindow 增量复用，避免每次搜索词变化全量 querySelectorAll（O(N)） */
	public cardById: Map<string, HTMLElement> = new Map();
	/** 列表身份签名（S2）：mode+query+id 序列一致时走原地刷新，不清 DOM、不回顶、不丢行高缓存 */
	public lastListSignature = "";
	/** #3 虚拟滚动：当前已渲染窗口 [windowStart, windowEnd)，滚动时若未越界则跳过重排 */
	public windowStart = 0;
	public windowEnd = 0;
	/** 上/下 spacer 元素引用缓存：renderWindow 创建、updateWindowImpl 每滚动帧复用，
	 *  避免每帧对 5600+ 节点的 layer 做 2 次 querySelector（content-visibility 下仍为 O(n) 遍历）。 */
	public spacerTop: HTMLElement | null = null;
	public spacerBottom: HTMLElement | null = null;
	/** 滚动位置指示徽标（S7）：滚动中显示「第 x / 共 n」，滚停淡出 */
	public scrollPosEl: HTMLElement | null = null;
	public scrollPosTimer: number | undefined;
	/** 滚动位置徽标上次写入文本（避免每帧无变化重写 textContent） */
	public lastScrollPosText = "";

	// ── 搜索索引（小写化 Blob 预计算 + 前缀增量缓存） ──
	public searchIndex: Map<string, string> = new Map(); // pluginId → 小写化搜索串
	// 前缀增量缓存（由 FilterCache 封装，减少视图层字段散落）
	public filterCache = new FilterCache();

	// ── 插件统计（下载量/更新时间，产品改进 #1 #6）──
	public statsMap: Map<string, PluginStat> = new Map();
	// 插件上线日期（首次进入官方市场，ms），来自 plugin-release-dates.json（构建期 git history 解析）
	public releaseDatesMap: Map<string, number> = new Map();

	// ── 已安装/已启用状态（产品改进 #7）──
	public installedIds: Set<string> = new Set();
	public enabledIds: Set<string> = new Set();
	/** 正在一键安装中的插件 id 集合（安装中按钮显示「安装中…」并防重点） */
	public installingIds: Set<string> = new Set();
	/** 已装插件本地版本号（id → manifest.version），供「可更新」检测对比 */
	public installedVersions: Map<string, string> = new Map();
	/** 官方版本领先本地的插件 id 集合（有新版可更） */
	public outdatedIds: Set<string> = new Set();
	/** 可更新详情（id → {local, latest}），供徽标 tooltip 展示版本差 */
	public outdatedInfo: Map<string, { local: string; latest: string }> = new Map();

	// ── 结果排序（产品改进 #5）。初值来自持久化设置，UI 切换即时生效并保存。──
	public sortBy: SortBy = "relevance";
	/** 本次视图会话内是否主动点选过排序；默认热门排序不应覆盖语义搜索相关度。 */
	public sortByUserSelected = false;
	/** 进入语义模式前的浏览排序，离开语义模式且未改排序时恢复。 */
	public semanticSortBackup: SortBy | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: ChinesePluginMarketPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.translator = plugin.translator;
		// 恢复持久化的来源筛选与排序偏好（产品改进 #5）
		this.sourceFilter = plugin.settings.sourceFilter;
		this.sortBy = plugin.settings.sortBy;
		// 水合收藏集：用户主动收藏的插件 id
		this.favoritesSet = new Set(plugin.settings.favorites);
		// 水合对比集（从持久化 settings.compare 恢复为 Set，跨会话保留）
		this.compareSet = new Set(plugin.settings.compare);
		// 水合新上线窗口天数：打开市场时套用设置里「默认上线窗口」预设（defaultNewWithinDays）。
		// default 字段与工具栏临时点选的 newWithinDays 分离，重开回到预设而非残留临时态。
		const VALID_WINDOWS = new Set([1, 3, 7, 30, 90, 365, 730]);
		const dnwd = plugin.settings.defaultNewWithinDays;
		this.newWithinDays = typeof dnwd === "number" && VALID_WINDOWS.has(dnwd) ? dnwd : null;
		// 水合近期更新窗口：套用设置里「默认更新窗口」预设（defaultUpdatedWithinDays）
		const duwd = plugin.settings.defaultUpdatedWithinDays;
		this.updatedWithinDays =
			typeof duwd === "number" && (VALID_WINDOWS.has(duwd) || VALID_WINDOWS.has(-duwd)) ? duwd : null;
		// 跨会话恢复列表拉取时间：避免 lastListFetchAt 重启归零导致 isListStale(0,now,6h)
		// 恒真 → 每次启动都强制重拉列表 + 重译可见项（修复「每次重启都要重新加载翻译」）
		this.lastListFetchAt = plugin.lastListFetchAt;
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	/** ViewContext 懒加载缓存（P3 审计发现 8：替代 bind 模板） */
	private __ctx?: ViewContext;
	private get _ctx(): ViewContext {
		if (!this.__ctx) this.__ctx = createViewContext(this);
		return this.__ctx;
	}
	/** 对外暴露 ViewContext（供命令面板等场景访问 outdatedIds 等状态） */
	public get ctx(): ViewContext {
		return this._ctx;
	}

	getDisplayText(): string {
		return "插件搜索";
	}

	getIcon(): string {
		return "languages";
	}

	/**
	 * 检测已装插件可用更新并同步 ribbon 红点（封装 refreshOutdated + 徽标联动）。
	 * 受设置 notifyInstalledUpdates 控制：关闭时清除红点。
	 */
	public checkUpdates = async (): Promise<void> => {
		if (!this.plugin.settings.notifyInstalledUpdates) {
			this.plugin.setRibbonUpdateBadge(0);
			return;
		}
		await refreshOutdated(this._ctx);
		this.plugin.setRibbonUpdateBadge(this._ctx.outdatedIds?.size ?? 0);
	};

	/** 正在一键更新的插件 id 集合（防重点 + 驱动卡片按钮 loading 态） */
	public updatingIds = new Set<string>();

	/** 主视图当前页签：浏览（默认）/ 更新（已安装待更新）/ 直链（直链安装的插件与主题） */
	public viewTab: ViewTab = "browse";
	/** 更新页签里被勾选（待更新）的插件 id 集合 */
	public updateSelection = new Set<string>();
	/** 更新页签视图模式：pending（默认，只列可更新）/ installed（全部已安装状态总览） */
	public updatesViewMode: UpdatesViewMode = "pending";
	/** 「更新」页签列表容器（由 view-chrome 创建并挂到 ctx.updatesListEl） */
	public updatesListEl: HTMLElement | null = null;
	/** 「直链」页签列表容器（由 view-chrome 创建并挂到 ctx.betaListEl） */
	public betaListEl: HTMLElement | null = null;
	/** 「CSS 片段」页签列表容器（由 view-chrome 创建并挂到 ctx.cssSnippetListEl） */
	public cssSnippetListEl: HTMLElement | null = null;
	/** 「收藏」页签列表容器（由 view-chrome 创建并挂到 ctx.favoritesListEl） */
	public favoritesListEl: HTMLElement | null = null;
	/** 收藏页签分组筛选（会话级）：FAV_GROUP_ALL / FAV_GROUP_NONE / 组名 */
	public favoriteGroupFilter: string = FAV_GROUP_ALL;
	/** 收藏页签搜索词暂存：换组/取消收藏/建组等操作整页重渲时恢复，避免输入丢失 */
	public favKeyword: string = "";
	/** CSS 片段管理数据端口（与设置页同源，复用分组/备注/行 UI）；延迟到插件就绪后创建单实例 */
	private _cssStore: CssStorePort | null = null;
	public get cssStore(): CssStorePort {
		if (!this._cssStore) {
			this._cssStore = (this.plugin as unknown as {
				createCssStore(): CssStorePort;
			}).createCssStore();
		}
		return this._cssStore;
	}

	/**
	 * 更新单个已安装插件到官方最新版（桌面端）；传入 version 时改为固定安装到该 tag。
	 * 维护 updatingIds 并在开始/结束各刷新一次卡片按钮态；内部 try/catch 兜底，不向调用方抛错。
	 * @param pluginId 插件 id
	 * @param silent   为 true 时不弹单个插件的结果 Notice（批量更新时由 updateAll 汇总）
	 * @param version  可选：GitHub tag（固定版本安装，严格按该 tag 取三件套）
	 */
	public updatePlugin = async (
		pluginId: string,
		silent = false,
		version?: string,
		opts?: { skipListRender?: boolean },
	): Promise<void> => {
		if (this.updatingIds.has(pluginId)) return;
		const info = this.plugins.find((p) => p.id === pluginId);
		if (!info || !info.repo) {
			if (!silent) new Notice(this.t("action.update.noRepo"));
			return;
		}
		this.updatingIds.add(pluginId);
		this._ctx.refreshCardState?.(pluginId);
		try {
			const mirror = this._ctx.mirrorConfig();
			const man = await updatePluginCore(this.app, pluginId, info.repo, mirror, version);
			if (!silent) new Notice(this.t("action.update.done", { name: man.name || pluginId, version: man.version ?? "" }), 6000);
		} catch (e) {
			new Notice(this.t("action.update.failed", { msg: e instanceof Error ? e.message : String(e) }), 8000);
		} finally {
			this.updatingIds.delete(pluginId);
			// 更新会覆盖 manifest 并 loadManifests 重载：必须先快照最新本地版本号，
			// 否则 refreshOutdated 仍拿旧版本对比，把刚更新成功的插件再次判为「可更新」，
			// 批量更新计数随之误报失败。
			this._ctx.snapshotInstalled?.();
			this._ctx.refreshCardState?.(pluginId);
		}
		// 更新后重检该插件是否为最新，并刷新 ribbon 红点计数
		await refreshOutdated(this._ctx);
		this.plugin.setRibbonUpdateBadge(this._ctx.outdatedIds?.size ?? 0);
		// 同步「更新」页签徽标（若当前正停留在该页签）
		this._ctx.refreshViewTabsBadge?.();
		// 批量更新模式（skipListRender）下不在此逐条重渲列表，由调用方统一刷新，
		// 避免清空正在显示的进度条；单插件更新维持原有即时重渲行为。
		if (!opts?.skipListRender) this.renderUpdatesList();
	};

	/** 拉取仓库可选版本列表（BRAT 式版本选择弹窗用） */
	public listPluginVersions = (repo: string, force = false) => fetchPluginVersions(repo, force);
	public refreshJournalBadge = () => this._ctx.refreshJournalBadge?.();

	/**
	 * 固定插件到指定版本，或改回「保持最新」。
	 *
	 * - version 非空：写入固定表 → 立即按该 tag 重装（严格版本，不回落 latest）
	 * - version 为 null：从固定表移除 → 重新参与更新检测；若已落后则立即更新到最新
	 *
	 * 固定表落盘走 saveSettings（防抖合并），失败路径不写表（避免「记了版本却没装上」）。
	 */
	public pinPluginVersion = async (id: string, version: string | null): Promise<void> => {
		const info = this.plugins.find((p) => p.id === id);
		if (!info || !info.repo) {
			new Notice(this.t("action.update.noRepo"));
			return;
		}
		const pins = this.plugin.settings.pluginVersionPins;

		if (version) {
			pins[id] = version;
			this.plugin.saveSettings();
			await this.updatePlugin(id, false, version);
			if (this.plugin.settings.pluginVersionPins[id] === version) {
				new Notice(this.t("version.pin.done", { name: info.name || id, version }), 6000);
			}
		} else {
			delete pins[id];
			this.plugin.saveSettings();
			new Notice(this.t("version.unpin.done", { name: info.name || id }), 6000);
			// 改回「保持最新」：重新检测，若已落后立即更新到最新
			await refreshOutdated(this._ctx);
			if (this._ctx.outdatedIds?.has(id)) await this.updatePlugin(id, true);
		}

		this.plugin.setRibbonUpdateBadge(this._ctx.outdatedIds?.size ?? 0);
		this._ctx.refreshViewTabsBadge?.();
		this._ctx.refreshCardState?.(id);
		this.renderUpdatesList();
	};

	/** 批量更新所有可更新插件（桌面端；遍历 outdatedIds 顺序执行，每条静默后汇总）。
	 *  onProgress(done,total,label?) 用于驱动 UI 进度条；批量期间跳过逐条列表重渲，
	 *  结束后统一刷新，避免清空进度条。 */
	public updateAll = async (
		onProgress?: (done: number, total: number, label?: string) => void,
	): Promise<void> => {
		const ids = [...(this._ctx.outdatedIds ?? [])];
		if (ids.length === 0) {
			new Notice(this.t("action.update.none"));
			return;
		}
		const total = ids.length;
		let ok = 0;
		let fail = 0;
		for (let i = 0; i < ids.length; i++) {
			if (this.disposed) break;
			const id = ids[i];
			const info = this.plugins.find((p) => p.id === id);
			onProgress?.(i, total, info?.name ?? id);
			await this.updatePlugin(id, true, undefined, { skipListRender: true });
			if (this._ctx.outdatedIds?.has(id)) fail++;
			else ok++;
			onProgress?.(i + 1, total);
		}
		new Notice(this.t("action.update.summary", { ok: String(ok), fail: String(fail) }), 6000);
		this.renderUpdatesList();
	};

	/** 切换到「更新」页签时，默认勾选当前全部可更新插件 */
	private syncUpdateSelectionToOutdated() {
		this.updateSelection = new Set(this._ctx.outdatedIds);
	}

	/**
	 * 切换到指定页签（浏览 / 更新 / 直链）：显隐卡片层/搜索栏与各页签列表，
	 * 更新 tab 高亮，并渲染对应内容。三个页签共用同一个滚动视口，只做 display 切换。
	 */
	public switchViewTab = (tab: ViewTab) => {
		if (this.viewTab === tab) return;
		this.viewTab = tab;
		const contentEl = this.contentEl;
		contentEl
			.querySelectorAll<HTMLElement>("[data-view-tab]")
			.forEach((btn) => {
				btn.setAttribute("aria-pressed", String(btn.getAttribute("data-view-tab") === tab));
			});
		const headerRow = q(contentEl, ".pt-header-row");
		const cardLayer = this.scrollCardLayer;
		const updatesEl = this.updatesListEl;
		const betaEl = this.betaListEl;
		const cssEl = this.cssSnippetListEl;
		const favEl = this.favoritesListEl;
		const featuredEl = q(contentEl, ".pt-featured");
		const advancedEl = q(contentEl, ".pt-advanced");
		const scrollPosEl = this._ctx.scrollPosEl;
		const backTopBtn = this._ctx.backTopBtn;
		const scrollBottomBtn = this._ctx.scrollBottomBtn;
		const isBrowse = tab === "browse";

		// 搜索行 / 卡片层 / 高级筛选面板 / 滚动位置徽标 / 回顶置底按钮 / featured 只在浏览页签显示
		headerRow?.setCssStyles({ display: isBrowse ? "" : "none" });
		advancedEl?.setCssStyles({ display: isBrowse ? "" : "none" });
		cardLayer?.setCssStyles({ display: isBrowse ? "" : "none" });
		scrollPosEl?.setCssStyles({ display: isBrowse ? "" : "none" });
		backTopBtn?.setCssStyles({ display: isBrowse ? "" : "none" });
		scrollBottomBtn?.setCssStyles({ display: isBrowse ? "" : "none" });
		featuredEl?.setCssStyles({ display: isBrowse ? "" : "none" });

		if (updatesEl) {
			updatesEl.setCssStyles({ display: tab === "updates" ? "" : "none" });
			if (tab === "updates") {
				this.syncUpdateSelectionToOutdated();
				this.renderUpdatesList();
			}
		}
		if (betaEl) {
			betaEl.setCssStyles({ display: tab === "beta" ? "" : "none" });
			if (tab === "beta") this.renderBetaList();
		}
		if (cssEl) {
			cssEl.setCssStyles({ display: tab === "css" ? "" : "none" });
			if (tab === "css") this.renderCssSnippetsList();
		}
		if (favEl) {
			favEl.setCssStyles({ display: tab === "favorites" ? "" : "none" });
			if (tab === "favorites") this.renderFavoritesList();
		}

		if (isBrowse) this.renderPluginList(true);
	};

	/** 批量更新勾选的插件到最新版，结束后重新检测并刷新更新列表。
	 *  onProgress 同 updateAll，用于驱动 UI 进度条。 */
	public updateSelected = async (
		ids: string[],
		onProgress?: (done: number, total: number, label?: string) => void,
	) => {
		if (ids.length === 0) return;
		const total = ids.length;
		let ok = 0;
		let fail = 0;
		for (let i = 0; i < ids.length; i++) {
			if (this.disposed) break;
			const id = ids[i];
			const info = this.plugins.find((p) => p.id === id);
			onProgress?.(i, total, info?.name ?? id);
			await this.updatePlugin(id, true, undefined, { skipListRender: true });
			if (this._ctx.outdatedIds?.has(id)) fail++;
			else ok++;
			onProgress?.(i + 1, total);
		}
		new Notice(this.t("updates.summary", { ok: String(ok), fail: String(fail) }), 6000);
		this.syncUpdateSelectionToOutdated();
		this.renderUpdatesList();
	};

	/** 重渲染「更新」页签列表（内部委托给 view-updates 渲染器） */
	public renderUpdatesList = () => {
		if (this.viewTab !== "updates") return;
		renderUpdatesList(this._ctx);
	};

	/** 重渲染「直链」页签列表（内部委托给 view-beta 渲染器） */
	public renderBetaList = () => {
		if (this.viewTab !== "beta") return;
		renderBetaList(this._ctx);
	};

	/** 重渲染「CSS 片段」页签列表（内部委托给 view-css-snippets 渲染器） */
	public renderCssSnippetsList = () => {
		if (this.viewTab !== "css") return;
		renderCssSnippetsList(this._ctx);
	};

	/** 重渲染「收藏」页签列表（内部委托给 view-favorites 渲染器） */
	public renderFavoritesList = () => {
		if (this.viewTab !== "favorites") return;
		renderFavoritesList(this._ctx);
	};

	/**
	 * 处理一个依赖插件：安装 / 启用 / 更新。
	 * 复用既有流程（handleInstall / handleToggleEnabled / updatePlugin），
	 * 保证与卡片上的同名操作行为完全一致（含加锁、刷新、Notice）。
	 */
	public fixDep = (depId: string, action: "install" | "enable" | "update") => {
		const info = this.plugins.find((p) => p.id === depId);
		if (!info) return;
		if (action === "install") void handleInstall(this._ctx, info);
		else if (action === "enable") void handleToggleEnabled(this._ctx, info);
		else void this.updatePlugin(depId);
	};

	/** 依赖基线里没有该插件时按需现算（委托 deps-lazy，会话内缓存） */
	public ensurePluginDeps = (id: string, repo?: string) => ensureDepsFor(this._ctx, id, repo);

	async onOpen() {
		// 标记所属 leaf（替代 :has 选择器），供 CSS 隐藏该 leaf 的 view-header
		this.containerEl.closest?.(".workspace-leaf-content")?.addClass("pt-pt-view-leaf");
		// 卡片池化骨架构建上下文：类型需满足 CardRenderContext（骨架只用 t + onDescToggle，其余为占位）。
		// 集合字段用 getter 透传：installedIds/enabledIds 在数据刷新时会被整体替换（新 Set），
		// 值拷贝快照会让池化新卡引用陈旧集合（L2 埋雷）。
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- 池化骨架的卡片渲染上下文需用 getter 透传 this，闭包内无法用箭头函数替代（getter 依赖实例字段随刷新整体替换）
		const self = this;
		this.cardPoolCtx = {
			t: this.t,
			get settings() { return self.plugin.settings; },
			get installedIds() { return self.installedIds; },
			get enabledIds() { return self.enabledIds; },
			get aiSearchResult() { return self.aiSearchResult; },
			get outdatedIds() { return self.outdatedIds; },
			get outdatedInfo() { return self.outdatedInfo; },
			get installingIds() { return self.installingIds; },
			get journalTriedIds() { return self.plugin.journalTriedIds; },
			get journalEntryIds() { return self.plugin.journalEntryIds; },
			get updatingIds() { return self.updatingIds; },
			onUpdatePlugin: (pid: string) => { void self.updatePlugin(pid); },
			onOpenReview: (pid: string) => self.openReviewDrawer(pid, self.cardById.get(pid) ?? null),
			app: self.app,
			// 卡片高度已固定（CSS contain + 锁高），描述展开不再改变布局，无需重绘
			onDescToggle: () => {},
			// 「🍎 系统翻译」成功 → 落库沉淀（cache + tmApproved），下次直接命中复用
			onSysTranslatePersist: (pid, name, desc) => {
				self.translator.persistSystemTranslation(pid, name, desc);
				self.plugin.saveTranslatorData();
			},
			// 卡片电源按钮：切换已安装插件启用/禁用
			onToggleEnabled: (pid) => {
				const plugin = self.plugins.find((p) => p.id === pid);
				if (plugin) void handleToggleEnabled(self._ctx, plugin);
			},
		};
		await this.loadAndRender();
		// 竞态守卫：loadAndRender 期间（网络拉取 + 翻译回灌）用户可能已关闭本视图，
		// 此时 onClose 已跑完并置 disposed=true。若不在这里复查就直接装 Device Watcher，
		// 后续再无任何清理入口（onClose 不会再执行第二次）→ fs.watch / 60s 轮询 /
		// 6h 更新定时器连同本视图闭包永久驻留。
		if (this.disposed) return;
		// #14：启动已安装状态实时同步（桌面 fs.watch / 移动轮询），视图关闭时释放
		this.installedWatchDispose = startInstalledWatch(this._ctx);
		// A 方案：后台检测「可更新」插件（拉官方 manifest 对比本地版本），完成后自动重渲徽标 + ribbon 红点
		if (!this.disposed) void this.checkUpdates();
		// 后台轮询：对齐 stats 缓存 TTL（6h），视图常开时持续感知已装插件更新（对齐竞品后台检查）
		if (this.plugin.settings.notifyInstalledUpdates) {
			this.updatePollTimer = window.setInterval(() => {
				if (!this.disposed) void this.checkUpdates();
			}, UPDATE_POLL_MS);
		}
		// T4(#7): 注册分类标签加载完成回调，刷新 facet（标签可能晚于首屏就绪）；
		// 若打开视图时标签已就绪（竞态：加载早于视图打开），立即补刷一次。
		this.plugin.onPluginTagsLoaded = () => {
			if (this.disposed) return; // 视图已关闭：不再向已销毁的 DOM 写入
			this._ctx?.refreshFacets?.();
		};
		if (this.plugin.translator.tagService.getAllCategories().length > 0) {
			this._ctx?.refreshFacets?.();
		}
		// 延迟补一次快照：Obsidian 启动/重载时插件的 enabledPlugins 可能在视图 onOpen 后才完全就绪，
		// 延迟兜底确保开关状态读全（避免重启后误判为未启用）。
		window.setTimeout(() => {
			if (this.disposed) return;
			snapshotInstalled(this._ctx);
		}, 2500);
	}

	async onClose() {
		// 标记视图已卸载：所有后续异步路径（翻译、落盘定时器）据此尽早退出，避免幽灵写盘
		this.disposed = true;
		disposeAISearch(this._ctx);
		// 清理后台更新检测轮询定时器（防止关闭视图后向已销毁 ctx 写盘/轮询）
		if (this.updatePollTimer != null) {
			window.clearInterval(this.updatePollTimer);
			this.updatePollTimer = null;
		}
		this.compareMode = false;
		// 解绑标签加载回调：plugin 是单例，留着会一直持有本视图闭包（内存泄漏 + 幽灵刷新）
		if (this.plugin.onPluginTagsLoaded) this.plugin.onPluginTagsLoaded = null;
		// 卸载对比页生命周期资源（document click 监听器 / in-flight AI 请求），
		// 视图直接关闭时 exitCompareMode 不会被走到
		{
			const cc = toHTMLElement(this.contentEl.querySelector(".pt-compare-container"));
			if (cc) disposeComparePage(cc);
		}
		// 关闭详情 Drawer
		this.activeDrawer?.close();
		this.activeDrawer = null;
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		if (this.scrollRAF) {
			window.cancelAnimationFrame(this.scrollRAF);
			this.scrollRAF = 0;
		}
		if (this.renderRAF) {
			window.cancelAnimationFrame(this.renderRAF);
			this.renderRAF = 0;
		}
		if (this.measureRAF) {
			window.cancelAnimationFrame(this.measureRAF);
			this.measureRAF = 0;
		}
		if (this.debounceTimer) {
			window.clearTimeout(this.debounceTimer);
			this.debounceTimer = undefined;
		}
		// #14：释放已安装状态监听（关闭 fs.watch / 清除轮询定时器）
		if (this.installedWatchDispose) {
			this.installedWatchDispose();
			this.installedWatchDispose = null;
		}
		// Bug fix: 清理懒翻译定时器，避免视图销毁后仍触发网络请求
		if (this.translateVisibleTimer) {
			window.clearTimeout(this.translateVisibleTimer);
			this.translateVisibleTimer = undefined;
		}
		// S7: 清理滚动位置徽标定时器
		if (this.scrollPosTimer) {
			window.clearTimeout(this.scrollPosTimer);
			this.scrollPosTimer = undefined;
		}
		// #4: 取消挂起的空闲分帧填充任务，避免对已销毁 DOM 写盘
		if (this.fillIdleHandle !== null) {
			cancelIdle(this.fillIdleHandle);
			this.fillIdleHandle = null;
		}
		this.scrollVelocity = 0;
		this.scrollPosEl = null;
		// 释放卡片池（游离 DOM 引用），避免视图销毁后内存滞留
		this.cardPool = [];
		this.cardById.clear();
		this.cardPoolCtx = null;
		// 选品对比：视图关闭时彻底重置（内存 + 硬盘），下次打开不再保留上次选择
		this.compareSet.clear();
		if (this.plugin.settings.compare.length > 0) {
			this.plugin.settings.compare = [];
			void this.plugin.flushSaveSettings();
		}
		this.removeCompareTray();
		// 清理当前视图的渲染状态（防抖落盘定时器 / 脏索引集合 / 行高缓存）与翻译查表缓存，
		// 避免视图销毁后残留定时器对死 ctx 写盘、或滞留 5617 条插件映射
		if (this._ctx) {
			disposeRenderTimers(this._ctx);
			disposeViewDataCache(this._ctx);
		}
	}

	// ───────── 选品对比（产品改进：插件对比） ─────────
public updateCompareTray = () => updateCompareTray(this._ctx);

	public removeCompareTray() {
		if (this.compareTrayEl) {
			this.compareTrayEl.remove();
			this.compareTrayEl = null;
		}
	}

	public refreshCompareHighlights() {
		const cards = this.contentEl.querySelectorAll(".pt-card-compare");
		cards.forEach((el) => {
			const card = toHTMLElement(el.closest(".pt-card"));
			const pid = card?.getAttribute("data-plugin-id");
			el.classList.toggle("is-compare-on", !!pid && this.compareSet.has(pid));
		});
	}
public openCompareModal = () => openCompareModal(this._ctx);

	/** 切换到对比模式（替代 Modal，使用视图内全宽布局） */
public enterCompareMode = () => enterCompareMode(this._ctx);

	/** 退出对比模式，恢复列表视图 */
public exitCompareMode = () => exitCompareMode(this._ctx);

	/** 当前来源筛选（"all" 表示全部） */
	public sourceFilter: SourceFilter = "all";
	/** 安装状态筛选（"all" / "uninstalled"，产品改进 #7） */
	public installFilter: InstallFilter = "all";
	/** 收藏筛选："favorited" 仅已收藏 / "unfavorited" 仅未收藏 / "all" 全部 */
	public favoriteFilter: FavoriteFilter = "all";
	/** 中文生态筛选："eco" 仅中文生态 / "all" 全部 */
	public chineseEcoFilter: ChineseEcoFilter = "all";
	/** 系列筛选："bamboo" 仅竹林中国系列 / "yulin" 仅羽鳞精选 / "all" 全部 */
	public seriesFilter: SeriesFilter = "all";
	/** 装过筛选："tried" 仅曾安装过（含已卸载） / "all" 全部 */
	public triedFilter: TriedFilter = "all";
	/** 已弃用筛选："abandoned" 仅用户评测 status=abandoned / "all" 全部 */
	public abandonedFilter: AbandonedFilter = "all";
	/** 踩坑原因筛选：具体原因字符串仅该原因的插件 / "all" 全部 */
	public verdictFilter: VerdictFilter = "all";
	/** 新上线窗口天数：null 不过滤，可选 7/30/90 */
	public newWithinDays: number | null = null;
	/** 近期更新：非 null 时只保留近 updatedWithinDays 天有版本更新的插件 */
	public updatedWithinDays: number | null = null;
	/** AI/关键字模式：当前选中的分类 facet（空数组表示不筛选，零回归） */
	public selectedCategories: string[] = [];
	/** 作者维度：当前按作者精确筛选（null 表示不过滤）。卡片作者钻取与作者 facet 共用此状态 */
	public authorFilter: string | null = null;
	/** 高级筛选面板（「筛选 ▾」）是否展开：展开时隐藏首页「羽鳞君出品」推荐区 */
	public advancedOpen = false;
	/** 作者维度：作品数≥2 的多插件作者列表（facet 快捷筛选；长尾单插件作者走卡片钻取/搜索） */
	public authorFacetList: AuthorGroup[] = [];
	/** 中文生态插件 id 集合（plugin-chinese-ecosystem.json 人工清单；算法判定在 chinese-ecosystem.ts） */
	public chineseEcoSet: Set<string> = new Set();
	/** 竹林中国系列插件 id 集合（plugin-bamboo-series.json 开发者清单） */
	public bambooSeriesSet: Set<string> = new Set();
	/** 羽鳞精选插件 id 集合（plugin-yulin-picks.json 开发者清单） */
	public yulinPicksSet: Set<string> = new Set();
	/** 作者字母筛选：选中的首字母（null = 不展开任何组，只显示字母条） */
	public activeAuthorLetter: string | null = null;
	/** 作者 facet 展开态（字母组作者 > maxVisible 时「更多 ▾/收起 ▴」状态） */
	public authorExpanded = false;
	/** 作者 facet 相关 DOM 引用（数据加载后重渲染 + 按模式显隐） */
	public facetContainerEl: HTMLElement | null = null;
	public catRowEl: HTMLElement | null = null;
	public authorRowEl: HTMLElement | null = null;
	/** 搜索模式引导行（无查询时显示当前模式的一句话提示） */
	public guidanceEl: HTMLElement | null = null;
	/** 离线智能信号缓存（插件 id → 信号列表），由 renderPluginList 在数据就绪时计算并传给卡片渲染 */
	public smartSignals: Map<string, SignalId[]> = new Map();
	/** 智能信号失效版本：this.plugins 被替换或 stats 就地合并后自增，
	 *  使 computeSmartSignals（全量 O(n log n) 排序）只在数据真正变化时才跑，
	 *  避免在每次按键搜索时被无谓重算（搜索卡顿的主要来源之一）。 */
	public pluginsRev = 0;
	public smartSignalsRev = -1;
	// ── 推荐引擎 ──
	/** 趋势评分引擎，在 recomputeSmartSignalsIfNeeded 时同步更新 */
	public trendingEngine = new TrendingEngine();
	/** 趋势评分缓存 (id → 0-1) */
	public trendingScores = new Map<string, number>();
	/** 综合推荐评分缓存 (id → 0-100) */
	public recommendScores = new Map<string, number>();
	/** 标签倒排索引 */
	public invertedIndex = new InvertedIndex();
	public authorFacetEl: HTMLElement | null = null;
	/** 键盘导航：当前聚焦的卡片在 visibleList 中的索引（-1 表示无聚焦） */
	public focusedCardIdx = -1;

	/** 掩埋点：从本地缓存恢复插件列表（网络不可用时应急） */
	public async tryLoadCachedPluginList(): Promise<PluginInfo[] | null> {
		const cached = await this.plugin.loadPluginListCache();
		return cached && cached.length > 0 ? (cached as PluginInfo[]) : null;
	}

	/**
	 * 打开插件详情页（主视图内整页替换方案 B）。委托给模块函数处理创建/复用。
	 */
	public openDetailDrawer = (pluginId: string, triggerCard: HTMLElement | null) => _openDetailDrawer(this._ctx, pluginId, triggerCard);
	/** 打开详情抽屉并聚焦「我的评测」编辑区（卡片「评测」图标触发） */
	public openReviewDrawer = (pluginId: string, triggerCard: HTMLElement | null = null) => _openDetailDrawer(this._ctx, pluginId, triggerCard, true);

	/** 进入详情页模式：隐藏列表（scrollViewport + featured），让详情抽屉整页铺满 */
	public enterDetailMode = () => {
		this.contentEl.addClass("pt-detail-mode");
		if (this.scrollViewport) this.scrollViewport.setCssStyles({ display: "none" });
		const featuredEl = toHTMLElement(this.contentEl.querySelector(".pt-featured"));
		if (featuredEl) featuredEl.setCssStyles({ display: "none" });
	};

	/** 退出详情页模式：恢复列表，清理抽屉引用 */
	public exitDetailMode = () => {
		this.contentEl.removeClass("pt-detail-mode");
		if (this.scrollViewport) {
			this.scrollViewport.setCssStyles({ display: "", visibility: "visible", opacity: "1" });
		}
		const featuredEl = toHTMLElement(this.contentEl.querySelector(".pt-featured"));
		if (featuredEl && this.viewTab === "browse") featuredEl.setCssStyles({ display: "" });
		this.activeDrawer = null;
		// 关闭丝滑优化：列表 DOM 在详情态只是 display:none 藏着，恢复显示是瞬时的；
		// 强制重渲（过滤管线 + 全量渲染）推迟到下一帧，避免与关闭点击挤同一帧。
		window.requestAnimationFrame(() => {
			// 视图可能在帧间被卸载/再次进入详情态
			if (this.activeDrawer || !this.scrollViewport?.isConnected) return;
			this.renderPluginList(true);
		});
	};

	/**
	 * 计算当前插件（info）的相似推荐（分类+标签+描述混合评分）。
	 * 零网络开销，全部基于本地数据。
	 */
public computeSimilarFor = (info: PluginInfo) => computeSimilarFor(this._ctx, info);
	/** 官方推荐：仅展示推荐清单内插件（高级区「推荐」胶囊切换，false 表示不过滤） */
	public recommendedOnly = false;
	/** 官方推荐：顶部置顶区容器（默认无搜索词时强曝光） */
	public featuredSectionEl: HTMLElement | null = null;
	/** 官方推荐：顶部置顶区的卡片网格容器 */
	public featuredGridEl: HTMLElement | null = null;
	/** 官方推荐：置顶区是否折叠 */
	public featuredCollapsed = false;

	/** 加载数据并渲染 */
	public loadAndRender = () => loadAndRender(this._ctx);

	/**
	 * 搜索引导空态：默认打开视图时展示，提示用户「输入关键词开始搜索」。
	 * 数据与卡片均不渲染，直到首次搜索触发 ensureDataLoaded。
	 */

	/**
	 * 卡片事件委托处理（列表层与「官方推荐」置顶区共用）。
	 * 点击作者名 → 作者钻取；点击对比/详情/复制/仓库/市场 → 对应动作。
	 */
public onCardClick = (ev: MouseEvent) => onCardClick(this._ctx, ev);
public toggleFavorite = (pid: string) => toggleFavorite(this._ctx, pid);

	/**
	 * 键盘导航处理（方向键卡片漫游 + Enter 打开详情 + Tab 进入卡片内部操作）。
	 * 绑定在卡片层（pt-list-layer），与事件委托同层。
	 */
public onCardKeydown = (ev: KeyboardEvent) => onCardKeydown(this._ctx, ev);

public focusCardByIdx = (idx: number) => focusCardByIdx(this._ctx, idx);

	/**
	 * 顶部「官方推荐」置顶区：默认无搜索词、无筛选时强曝光 plugin-recommend.json 中的插件。
	 * 条件不满足（如切到浏览/AI 模式、有搜索词、已开推荐筛选）则隐藏，避免与列表重复曝光。
	 */
public renderFeaturedSection = () => renderFeaturedSection(this._ctx);

	/** 懒创建置顶区 DOM，并插入到滚动列表视口之前（静态区，始终可见，即「置顶」） */
public ensureFeaturedSection = () => ensureFeaturedSection(this._ctx);

	/** 隐藏「官方推荐」置顶区（条件不满足时调用） */
public hideFeaturedSection = () => hideFeaturedSection(this._ctx);

	public showSearchGuide = () => showSearchGuide(this._ctx);

	/**
	 * 统一执行一次搜索输入逻辑（供 debounce 后的 input 事件与示例词 chip 即时点击共用）。
	 * 去首尾空格、空查询回引导、AI 模式等待 Enter、其余模式触发懒加载+渲染。
	 */
public applySearchInput = () => applySearchInput(this._ctx);

	/**
	 * AI 模式「等待 Enter」轻提示：输入期间不触发加载/渲染，
	 * 仅告诉用户按 Enter 才会执行语义搜索，避免误以为已经卡住。
	 */
public showAIPendingHint = () => showAIPendingHint(this._ctx);

	/**
	 * AI 搜索未配置时的内联引导（替代纯 Notice 提示，用户不会看不到就消失）。
	 * 在列表区渲染明确的配置指引，告诉用户去哪里开启。
	 */
public showAIConfigGuide = (reason: "disabled" | "noKey") => showAIConfigGuide(this._ctx, reason);

	/**
	 * 列表区「加载中」空态：首搜拉取+翻译期间直接渲染到 layer，
	 * 让用户看到明确进度（不要藏在折叠的统计区里）。
	 */
public showLoadingState = (message: string) => showLoadingState(this._ctx, message);

	/** 恢复统计行显示并更新内容（首屏加载时 stats 被 display:none 隐藏后需恢复） */
public updateStats = () => updateStats(this._ctx);

	/**
	 * 把 AI 搜索配置同步给翻译引擎用于 AI 翻译（聚焦 AI 战略，一套配置驱动翻译+搜索）。
	 * 未启用 AI 搜索或未配 apiKey 时传 null，翻译走原机翻路径（零回归）。
	 */
public applyAIConfig = () => applyAIConfig(this._ctx);

	/**
	 * 懒加载数据：首次搜索时调用。幂等——已加载或正在加载则直接 resolve。
	 * 负责拉取 community-plugins.json、增量翻译、落盘缓存、重建搜索索引，
	 * 完成后把当前 searchQuery 交给 renderPluginList 渲染结果。
	 */
public ensureDataLoaded = async () => {
		const loaded = await ensureDataLoaded(this._ctx);
		// 拉取成功 → 把 ctx 内存时间戳回写到 plugin 级字段，
		// 随 _saveTranslatorDataImmediate 持久化，修复重启后 lastListFetchAt 归零
		// 导致 isListStale(0,now,6h) 恒真 → 每次启动都重拉 + 重译。
		if (loaded) this.plugin.lastListFetchAt = this.lastListFetchAt;
		return loaded;
	};

	/**
	 * 按当前设置的数据源拉取插件列表：
	 * 不再做镜像容错探测/自动切换，失败直接抛错，由上层渲染错误态。
	 */
public fetchPlugins = () => fetchPlugins(this._ctx);

	/**
	 * 手动刷新：重新拉取最新社区插件列表 + stats，覆盖本地快照。
	 * 用户随时点击「↻」即可看到新上架插件，无需重启 Obsidian（产品改进 #15）。
	 * 刷新期间按钮置灰防重入；失败回退到当前已加载数据并提示。
	 */
public refreshData = () => refreshData(this._ctx);

	/** 把刷新按钮的 tooltip 更新为「上次更新时间」相对描述（产品改进 #15） */
public updateRefreshTooltip = () => updateRefreshTooltip(this._ctx);

	/** 把时间戳格式化为「刚刚 / N 分钟前 / N 小时前 / N 天前」相对描述，弱化缓存滞后感 */
public relativeTime = (ts: number) => relativeTime(this._ctx, ts);

	/**
	 * 本地「新增插件翻译增量」感知（产品改进 #16）。
	 * 每次社区列表更新后，拿当前插件全集与「已见过」集合做 diff：
	 *   - newIds：本次新冒出来的插件（必然不在离线词典 → 走 online 或 original）
	 *   - 其中有多少已被自动在线翻译、多少仍是英文兜底
	 * 用 Notice 告诉用户「本次新增 N 个、已译 M 个、未译 K 个」，
	 * 纯本地集合运算，零网络、零 API 成本。
	 * 调用方负责在拉取新列表并 mergeOffline 后调用；seenPluginIds 在此被更新。
	 */
public reportNewPluginDelta = (current: PluginInfo[], results: Record<string, TranslateResult>) => reportNewPluginDelta(this._ctx, current, results);

	/** 当前镜像配置（从 settings 读取） */
public mirrorConfig = () => mirrorConfig(this._ctx);

	/**
	 * 拉取 stats（失败静默，不阻断主列表），写回 this.plugins 与 statsMap。
	 * 走镜像；落盘缓存（带 TTL，由 Plugin 层 saveStatsCache 处理）。
	 */
public fetchStatsAndMerge = () => fetchStatsAndMerge(this._ctx);

	/** 把 statsMap 内容写回 this.plugins 的 downloads/updated 字段 */
public mergeStatsIntoPlugins = () => mergeStatsIntoPlugins(this._ctx);


	/** 用已加载的缓存 stats 同步合并到 plugins（首屏不空白） */
public mergeStatsFromCache = () => mergeStatsFromCache(this._ctx);

	/**
	 * 快照已安装/已启用插件（产品改进 #7）。
	 * app.plugins 为半官方 API，整体 try/catch 容错，缺失时静默不打标。
	 */
public snapshotInstalled = () => snapshotInstalled(this._ctx);

	/**
	 * 后台检测「可更新」：对【已安装】插件拉官方 manifest 取最新 version，与本地对比。
	 * 异步、容错、带防重入锁；完成后自动重渲染可见窗口的徽标（不回顶）。
	 */
public refreshOutdated = () => { void refreshOutdated(this._ctx).catch(() => {}); };

	/** 预计算搜索索引：每个插件的小写化搜索串（委托 filter.ts 的 buildSearchBlob，保证口径一致） */
public buildSearchIndex = (ids?: Set<string>) => buildSearchIndex(this._ctx, ids);

	/** 统计作者作品数，列出"多插件作者"（作品数≥2），按拼音首字母分组（A→Z，#兜底）。 */
public buildAuthorFacet = () => buildAuthorFacet(this._ctx);

	/** 渲染作者 facet 行：字母条 A-Z/#（默认不展开），点击字母展开该组 chips */
public renderAuthorFacet = () => renderAuthorFacet(this._ctx);

	/** 切换作者筛选：再次点同一作者则取消，并刷新 facet 选中态与列表 */
	public toggleAuthorFilter = (author: string) => toggleAuthorFilter(this._ctx, author);

	/** 更新搜索模式引导行：无查询时显示当前模式的一句话提示，有查询时隐藏 */
	/** 更新搜索模式引导行：无查询时显示当前模式的一句话提示，有查询时隐藏 */
public updateGuidance = () => updateGuidance(this._ctx);

	/** facet 容器与行的显隐：分类行 AI/keyword 模式可见（全局发现维度）；作者行同 */
public updateFacetVisibility = () => updateFacetVisibility(this._ctx);

	/** 重算可见列表（过滤 + 排序，纯数据，不创建 DOM），并重置滚动位置后渲染窗口 */
public renderPluginList = (preserveScroll?: boolean) => renderPluginList(this._ctx, preserveScroll);

	/** 仅当插件数据变化（pluginsRev 改变）时重算智能信号 */
public recomputeSmartSignalsIfNeeded = () => recomputeSmartSignalsIfNeeded(this._ctx);

	/** 运行过滤+排序管线，回写 FilterCache，返回 filtered 列表 */
public runFilterPipeline = (query: string) => runFilterPipeline(this._ctx, query);

	/** 更新列表外围 chrome（结果计数、推荐区域、焦点重置） */
public updateListChrome = (filtered: PluginInfo[]) => updateListChrome(this._ctx, filtered);

	/** 使高度缓存失效、清空旧卡片、测量布局、渲染窗口 */
public invalidateAndRender = (preserveScroll: boolean) => invalidateAndRender(this._ctx, preserveScroll);

	/** 后渲染同步：懒翻译、AI 翻译按钮、滚动按钮、作者横幅 */
public postRenderSync = () => postRenderSync(this._ctx);

	/**
	 * 增量更新单张卡片的视觉状态（收藏/对比/翻译），不触发全量销毁重建。
	 * 用于：收藏切换、对比切换等不改变数据集的操作。
	 */
public refreshCardState = (pluginId: string) => refreshCardState(this._ctx, pluginId);

	/**
	 * ARIA live 状态播报（屏幕阅读器同步）。
	 * 更新 pt-sr-only 区域内容，触发 assistive technology 读出变化。
	 */
public announceStatus = (message: string) => announceStatus(this._ctx, message);

	/**
	 * 同步两个滚动快捷按钮的可见性：
	 * - 回到顶部：滚动超过 1.5 屏时显示；
	 * - 一键置底：未抵达列表底部（留 4px 容差，规避小数像素误差）时显示。
	 * 类方法，供滚动监听与每次列表重渲染后统一调用。
	 */
public updateScrollButtons = () => updateScrollButtons(this._ctx);

public updateScrollPosBadge = () => updateScrollPosBadge(this._ctx);

	/**
	 * 去抖调度：对当前结果集里 source=original 的插件做按需在线翻译。
	 * 与快速连续输入/筛选解耦，避免每次按键都发起网络请求。
	 */
	public translateVisibleTimer: number | undefined;

	/**
	 * 对当前 visibleList 中仍是原文（未翻译）的插件按需翻译，翻完就地刷新对应卡片，
	 * 并落盘缓存。失败静默——原文兜底已在展示，不影响可用性。
	 */
/** 滚动/筛选后填充进入可见窗口的 pending 卡片（窗口化懒填充补完） */
public fillVisibleWindow = () => fillVisibleWindow(this._ctx);

	/**
	 * 「AI 一键翻译」按钮显隐 / 置灰 / 文案同步。
	 * 策略：sourceFilter=original → 显示完整翻译按钮；
	 * 其它筛选下有未翻译 → 显示轻量引导入口；全已翻译 → 隐藏。
	 * 点击行为由 loadAndRender 中绑定的 click handler 统一驱动
	 * （切到 original 后再次 renderPluginList 会重新进入本方法显示完整按钮）。
	 */
public updateAiTranslateButton = () => updateAiTranslateButton(this._ctx);

	/**
	 * 一键 AI 翻译当前筛选结果（仅「未翻译」筛选下可用）：收集 visibleList 中仍是原文的插件，
	 * 复用翻译引擎的 translateBatchIncremental（CONCURRENCY=4 并发 + 失败降级），
	 * 边翻边逐卡刷新 + 进度反馈，完成后落盘缓存。未配置 AI Key 时引导去配置。
	 */
public aiTranslateAllPending = () => aiTranslateAllPending(this._ctx);

	/** 进度文本：完成时显示已翻译数量并延时淡出。 */
public setAIProgressDone = (n: number) => setAIProgressDone(this._ctx, n);

	/**
	 * 就地刷新单张卡片的译名/译描 + 来源角标（若该卡片当前在视口 DOM 中）。
	 * 找不到 DOM（已滚出视口）时静默——下次进入视口重建卡片会用最新缓存。
	 * 在线翻译把 original 翻成 online 时，连带把角标从「未翻译」切到「在线翻译」、
	 * 副标解释从「未翻译说明」切回原名，让用户即时感知「这张新插件刚被翻译好了」。
	 */
public refreshCardTranslation = (id: string, result: TranslateResult) => refreshCardTranslation(this._ctx, id, result);

	/**
	 * rAF 排期的「重新过滤 + 渲染」（供搜索防抖/筛选调用，避免同步重渲染阻塞输入）。
	 * 注意：必须走 renderPluginList（重新过滤 visibleList），
	 * 而不是 renderWindow（只重画当前窗口）——否则搜索词变化后列表不更新。
	 */
public scheduleRender = (preserveScroll?: boolean) => scheduleRender(this._ctx, !!preserveScroll);

	/**
	 * 测量列数 colCount（方案 B 下不再假设固定行高）。
	 * 列宽固定（grid 由 JS 注入 repeat(cols,1fr)）→ 同一行各卡同宽同折行 → 同行等高，
	 * 但行与行之间高度可能不同（AI 理由、内联编辑器），故行高改为「渲染后逐行实测」。
	 * 仅 colCount 变化时才需要清空重绘；行高变化由 renderWindow 渲染后实测并重建前缀和。
	 */
public measureLayout = () => measureLayout(this._ctx);
public measureLayoutIfNeeded = () => measureLayoutIfNeeded(this._ctx);

	/** AI 模式下按 Enter 触发的语义搜索（含状态/校验/通知），提取为独立方法便于重入守卫 */
public runAISearch = (searchInput: HTMLInputElement, aiBadge: HTMLElement) => runAISearch(this._ctx, searchInput, aiBadge);

	/**
	 * 虚拟滚动核心（方案 B：动态行高）。
	 *
	 * 关键修正：行与行之间高度可能不同（AI 理由行、内联编辑器展开都会撑高卡片），
	 * 故不再用「固定行高 × 行数」。改为：
	 *  1. 渲染当前可见窗口的卡片（整行整行创建，与之前一致）；
	 *  2. 实测每张卡片真实高度，按行取最大值 → rowHeights[r]；
	 *  3. 前缀和 offsets[r] = 各行累计偏移；
	 *  4. 用 offsets 二分定位 startRow（scrollTop 落在哪一行），layer 偏移 = offsets[startRow]；
	 *  5. spacer 总高 = offsets[totalRows]（真实像素）。
	 * 这样无论卡片高度如何参差，translateY 与 grid 真实排版都严格对齐。
	 */
public renderWindow = (opts?: { measure?: boolean }) => renderWindow(this._ctx, opts);
public updateWindow = () => updateWindow(this._ctx);

	/** 操作按钮的瞬时反馈（短反馈，不依赖 toast） */
public flashAction = (btn: HTMLElement) => flashAction(this._ctx, btn);
}

// ──────────────────────────────────────────
// 主插件类
// ──────────────────────────────────────────
