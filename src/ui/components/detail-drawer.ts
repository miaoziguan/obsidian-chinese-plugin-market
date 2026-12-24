/**
 * 插件详情内联抽屉面板（Drawer，替代 Modal）。
 * 从 detail-modal.ts 架构迁移，不继承 Modal，而是作为视图内的绝对定位覆盖层。
 *
 * 特性：
 * - 右侧滑入动画（transform + opacity 过渡）
 * - Escape 关闭 + 点击遮罩关闭
 * - 与对比模式互斥（ Drawer 打开时禁止进入对比模式）
 * - 浏览历史栈（相似推荐跳转后可后退）
 * - 关闭后恢复焦点到触发卡片
 *
 * 数据获取全部通过回调委托给 main.ts（Drawer 不直接访问 plugins 列表）。
 */

import {
	App,
	Component,
	MarkdownRenderer,
	Notice,
	Menu,
	setIcon,
} from "obsidian";
import { fetchCanonical, getDataSourceClient } from "@data/net/data-source-client";
import { rewriteReadmeImageUrls } from "@data/net/data-source";
import { extractImageUrls, fetchReadmeImageSize } from "@data/net/readme-image-size";
import type { ImageSize } from "@data/net/image-size";
import { isMobileEnvironment, isTouchEnvironment, requestIdle } from "@shared/platform";
import type { PluginInfo, TranslateResult, Translator } from "@domain/catalog/translator";
import type { ChinesePluginMarketSettings } from "@ui/view/translator-view";
import { makeT, type TFunc, type I18nKey } from "@shared/i18n";
import { cleanChineseSpaces, stripReviewNotice } from "@shared/utils";
import { ICON_DOWNLOAD } from "@ui/components/card-render";
import { ConfirmModal } from "@ui/modals/confirm-modal";
import type { JournalEntry } from "@domain/journal/journal-entry";
import { renderJournalEditor } from "@ui/components/journal-editor";
import { formatDownloads, formatUpdated } from "@domain/catalog/stats";
import { buildReadmeUrl, rewriteReadmeUrls, classifyNetworkError } from "@domain/catalog/mirror";
import type { SimilarCandidate } from "@domain/recommend/similar";
import { asAppInternals } from "@data/platform/obsidian-internals";
import { openInsightModal } from "@ui/view/view-cards";
import { isMacOS, macosSystemTranslate, splitMarkdownForTranslate } from "@translation/platform/macos-shortcuts";
import { appendSVG, appendIconText, toHTMLElement } from "@ui/dom/dom";
import { openVersionPicker } from "@ui/components/version-picker-modal";
import type { PluginVersion } from "@data/platform/plugin-versions";
import type { DepEdge, DependentRef, DepStatus } from "@domain/deps/types";
import type { DepFixAction } from "@ui/components/dep-section";
import { renderDepSection, renderDependentsSection } from "@ui/components/dep-section";

/** README 会话级缓存（PERF micro）：按 raw url 缓存整篇 markdown，限容防内存膨胀。 */
const README_CACHE = new Map<string, string>();
const README_CACHE_MAX = 32;
function cacheReadme(url: string, md: string): void {
	if (README_CACHE.size >= README_CACHE_MAX && !README_CACHE.has(url)) {
		const oldest = README_CACHE.keys().next().value;
		if (oldest !== undefined) README_CACHE.delete(oldest);
	}
	README_CACHE.set(url, md);
}

/** 详情页 README 可用的翻译通道（免费通道自动回退，其余通道按用户选择翻译） */
export type ReadmeChannel = "free" | "tencent" | "baidu" | "macos";

/** B 站翻译（免费）/腾讯云单次请求的安全上限 */
const README_SEGMENT_LIMIT = 500;

/** 长文本软分段：优先在换行处切断，避免把 markdown 段落/结构拦腰截断 */
function splitSegments(text: string, limit: number): string[] {
	if (text.length <= limit) return [text];
	const out: string[] = [];
	let start = 0;
	while (start < text.length) {
		let end = Math.min(start + limit, text.length);
		if (end < text.length) {
			const nl = text.lastIndexOf("\n", end - 1);
			if (nl > start) end = nl + 1;
			else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
		}
		out.push(text.substring(start, end));
		start = end;
	}
	return out;
}

/**
 * Drawer 宿主插件的最小端口（P2-2 收尾：切断对 plugin 完整形状的依赖）。
 * Drawer 实际只消费 settings（收藏/镜像源）与 translator（AI 能力/LLM）。
 */
export interface DrawerHostPlugin {
	settings: ChinesePluginMarketSettings;
	translator: Translator;
	/** 立即（带防抖）持久化 translator 数据（洞察缓存落盘） */
	saveTranslatorData: () => void;
	/** 动态向量索引：列表/译文更新后防抖触发后台增量重建（非 local 模式 no-op） */
	scheduleIndexRefresh: (reason: string) => void;
	/**
	 * TM 回灌就绪信号：vault 翻译记忆笔记灌入 translator.tmApproved 后 resolve。
	 * 首屏 mergeOffline 前必须 await，否则命中不到已采纳译名。
	 */
	tmApprovedReady: Promise<void>;
	/** TM 回灌实时进度（阶段 + 当前/总数），供加载页展示动态。 */
	tmProgress: {
		phase: "resolving" | "scanning" | "indexing" | "merging" | "done";
		current: number;
		total: number;
	} | null;
	/**
	 * 本地模型下载/加载状态（首次本地语义搜索触发 worker 下载量化模型权重时更新）。
	 * 供搜索视图轮询展示与设置页同款的进度条 + 百分比。模型已就绪后为 "ready"，
	 * 刷新/重启后置 "idle"。
	 */
	localModelState: {
		status: "idle" | "downloading" | "ready" | "error";
		loaded: number;
		total: number;
		error?: string;
	};
	/**
	 * 记录一次安装/卸载 diff 到评测台账的历史索引（评测台账阶段 2）。
	 * 由 installed-watch 监听插件目录变化时调用；fire-and-forget，失败只 warn，
	 * 绝不影响首屏与已安装徽标刷新。
	 *
	 * installedIds/enabledIds 可省略：实现方会自行取内存快照（避免调用方传半套集合
	 * 导致「跨会话卸载」误判）。
	 */
	recordInstallDiff: (
		added: Set<string>,
		removed: Set<string>,
		installedIds?: Set<string>,
		enabledIds?: Set<string>,
	) => Promise<void>;
	// 评测台账（P3）：抽屉内的「我的评测」编辑区所需端口
	journalEnabled: () => boolean;
	loadJournalEntry: (id: string) => Promise<JournalEntry | null>;
	saveJournalEntry: (e: JournalEntry) => Promise<void>;
	getInstallFacts: (id: string) => {
		firstInstalled?: number;
		lastInstalled?: number;
		uninstalled?: number | null;
		installCount?: number;
	} | undefined;
	/** 曾安装过的插件 id 集合（含已卸载），供工具栏「我的足迹」计数 */
	journalTriedIds: Set<string>;
	/** 已写评测笔记的 id 集合（供详情页「我的评测」按钮高亮判定） */
	journalEntryIds?: Set<string>;
	getJournalUnreadCount?: () => number;
	/** 打开「我的插件足迹」独立视图 */
	openJournalView: () => void | Promise<void>;
}

export interface DrawerOptions {
	app: App;
	plugin: DrawerHostPlugin;
	info: PluginInfo;
	result: TranslateResult | undefined;
	similar: SimilarCandidate[];
	triggerCard: HTMLElement | null;
	/** 打开新插件的详情（由 main.ts 处理 Drawer 生命周期管理） */
	openDetail: (pluginId: string) => void;
	/** 未安装插件的一键静默安装回调（失败内部已提示并回退市场） */
	installPlugin?: (pluginInfo: PluginInfo) => void | Promise<void>;
	/** 已安装插件的卸载回调（卸载完成后抽屉刷新安装态） */
	uninstallPlugin?: (pluginInfo: PluginInfo) => void | Promise<void>;
	toggleFavorite: (pluginId: string) => boolean;
	/**
	 * 当前是否已收藏（供初始图标判定）；未提供时回退到
	 * plugin.settings.favorites.includes。
	 */
	isFavorited?: (pluginId: string) => boolean;
	/** 已安装插件 id 集合（用于推荐卡片显示安装状态） */
	installedIds?: Set<string>;
	/** Drawer 挂载的容器（视图 contentEl） */
	container: HTMLElement;
	/** Drawer 关闭回调（通知视图清理状态） */
	onClose: () => void;
	/**
	 * 渲染模式：
	 * - "overlay"（默认）：作为浮层滑入，带遮罩，宿主在主视图容器内；
	 * - "page"：作为独立工作区页面铺满宿主（leaf 的 contentEl），无遮罩、无滑入动画。
	 */
	mode?: "overlay" | "page";
	/**
	 * 相似推荐延迟回填（打开丝滑优化）：
	 * true 时首帧渲染骨架占位，宿主在绘制后调用 setSimilar 回填，
	 * 避免打开点击帧被上千候选的相似度打分阻塞。
	 */
	deferSimilar?: boolean;
	/** 打开后自动滚动并高亮「我的评测」编辑区（由卡片「评测」图标触发） */
	focusJournal?: boolean;
	/**
	 * 版本控制端口（BRAT 式版本固定）：未提供则不渲染「选择版本」按钮。
	 * 已安装插件可在此固定到某个 Release/Tag，或改回「保持最新」。
	 */
	versionControl?: {
		/** id → 已固定版本 */
		pins: Record<string, string>;
		/** 拉取仓库可选版本列表 */
		listVersions: (repo: string, force?: boolean) => Promise<PluginVersion[]>;
		/** 固定到指定版本（null = 保持最新） */
		pin: (id: string, version: string | null) => Promise<void>;
	};
	/**
	 * 依赖提示端口（未提供则不渲染依赖区块）。
	 * 数据全部由宿主提供，抽屉不直接读 plugin 形状，与既有端口风格一致。
	 */
	deps?: {
		edgesOf: (id: string) => DepEdge[];
		dependentsOf: (id: string) => DependentRef[];
		statusOf: (dep: DepEdge) => DepStatus;
		canOpen: (depId: string) => boolean;
		nameOf: (pluginId: string) => string;
		onOpen: (depId: string) => void;
		onFix: (depId: string, action: DepFixAction) => void;
		/** 基线缺失时按需现算（异步；完成后由抽屉自行重渲依赖区块） */
		ensure?: (id: string, repo?: string) => Promise<void>;
	};
}

export class PluginDetailDrawer {
	private container: HTMLElement;
	private app: App;
	private plugin: DrawerHostPlugin;
	private info: PluginInfo;
	private result: TranslateResult | undefined;
	private similar: SimilarCandidate[];
	private triggerCard: HTMLElement | null;
	private openDetail: (pluginId: string) => void;
	private installPlugin: (pluginInfo: PluginInfo) => void | Promise<void>;
	private uninstallPlugin: (pluginInfo: PluginInfo) => void | Promise<void>;
	private toggleFavorite: (pluginId: string) => boolean;
	private isFavorited: (pluginId: string) => boolean;
	private installedIds: Set<string>;
	private onCloseCb: () => void;
	/** 版本控制端口（BRAT 式版本固定）；缺省时详情页不渲染版本按钮 */
	private versionControl?: DrawerOptions["versionControl"];
	/** 依赖提示端口；缺省时详情页不渲染依赖区块 */
	private deps?: DrawerOptions["deps"];

	/** 浏览历史栈（Drawer 内部就地跳转，无需关闭重建） */
	private _history: Array<{ info: PluginInfo; result: TranslateResult | undefined; similar: SimilarCandidate[] }> = [];

	/**
	 * 相似推荐是否仍在计算中（打开丝滑优化）：
	 * computeSimilar 对热门分类可能要对上千候选打分，同步跑会阻塞打开动画帧。
	 * 现在打开时先渲染骨架，宿主在首帧绘制后调用 setSimilar 回填。
	 */
	private _similarPending = false;
	/** 相似推荐区容器（setSimilar 回填用） */
	private similarWrapEl: HTMLElement | null = null;
	/** 详情页 README 原文 Markdown（供「系统翻译」按需翻译） */
	private readmeRaw: string | null = null;
	/** README 是否已替换为系统翻译 */
	private readmeTranslated = false;
	/** README 渲染容器（点击「返回原文」/「系统翻译」时就地重渲染） */
	private readmeBodyEl: HTMLElement | null = null;
	/** README 标题行内的系统翻译切换按钮（仅 macOS 渲染，常驻以便随时切回原文） */
	private readmeSysBtnEl: HTMLButtonElement | null = null;
	/** README 翻译通道的会话级显式选择（详情实例内生效，未选时回落默认通道） */
	private readmeChannel: ReadmeChannel | null = null;

	/** 内部组件（清理用） */
	private renderComp: Component | null = null;
	/** README 图片节点观察器（MarkdownRenderer 可能异步补节点；尺寸到达后回写 width/height） */
	private _readmeImgObserver: MutationObserver | null = null;
	private drawerEl: HTMLElement | null = null;
	private backdropEl: HTMLElement | null = null;
	private mode: "overlay" | "page" = "overlay";
	private _focusJournal = false;

	/** DOM 事件清理 */
	private _boundKeydown: (e: KeyboardEvent) => void;
	private _boundBackdropClick: (e: MouseEvent) => void;
	private _cleanupFns: (() => void)[] = [];
	/** 评测编辑区 dispose（重渲/关闭时释放，确保防抖窗口内的编辑落盘） */
	private _journalDispose?: () => void;

	private readonly t: TFunc = makeT();

	constructor(opts: DrawerOptions) {
		this.app = opts.app;
		this.plugin = opts.plugin;
		this.info = opts.info;
		this.result = opts.result;
		this.similar = opts.similar;
		this.triggerCard = opts.triggerCard;
		this.openDetail = opts.openDetail;
		this.installPlugin = opts.installPlugin ?? (() => {});
		this.uninstallPlugin = opts.uninstallPlugin ?? (() => {});
		this.toggleFavorite = opts.toggleFavorite;
		this.isFavorited = opts.isFavorited ?? ((pid: string) => this.plugin.settings.favorites.includes(pid));
		this.installedIds = opts.installedIds ?? new Set();
		this.container = opts.container;
		this.onCloseCb = opts.onClose;
		this.mode = opts.mode ?? "overlay";
		this._similarPending = opts.deferSimilar === true;
		this._focusJournal = opts.focusJournal === true;
		this.versionControl = opts.versionControl;
		this.deps = opts.deps;

		this._boundKeydown = this.onKeydown.bind(this);
		this._boundBackdropClick = this.onBackdropClick.bind(this);
	}

	/** 当前展示的插件 id（宿主延迟回填相似推荐时校验用，防快速跳转错填） */
	get currentPluginId(): string {
		return this.info.id;
	}

	/** 已安装插件的本地版本号（读 Obsidian 内部 manifests；取不到返回 undefined） */
	private installedVersionOf(id: string): string | undefined {
		try {
			const plugins = asAppInternals(this.app).plugins;
			return plugins?.manifests?.[id]?.version ?? undefined;
		} catch {
			return undefined;
		}
	}

	/** 打开 Drawer */
	open() {
		this.render();
	}

	/** 仅释放资源（监听器等），不触发 onCloseCb，供宿主视图卸载时调用 */
	dispose() {
		this.renderComp?.unload();
		this.renderComp = null;
		this._cleanupFns.forEach((fn) => fn());
		this._cleanupFns = [];
		this.disconnectReadmeImgObserver();
	}

	/** 关闭 Drawer 并清理 */
	close() {
		// ── 关闭丝滑优化 ──
		// README 渲染出的大 DOM 树（可达数千节点）同步 remove + unload 会阻塞关闭帧。
		// 先瞬时隐藏（display:none 极廉价，用户立即看到关闭），真正的卸载推迟到空闲帧。
		const drawerEl = this.drawerEl;
		const backdropEl = this.backdropEl;
		const renderComp = this.renderComp;
		this.renderComp = null;
		this.drawerEl = null;
		this.backdropEl = null;
		this.similarWrapEl = null;
		if (drawerEl) drawerEl.setCssStyles({ display: "none" });
		if (backdropEl) backdropEl.setCssStyles({ display: "none" });

		// 清理事件（必须同步，避免残留全局 keydown）
		this._cleanupFns.forEach((fn) => fn());
		this._cleanupFns = [];
		this.disconnectReadmeImgObserver();

		// 清空浏览历史
		this._history = [];

		// 恢复焦点（L3：抽屉打开期间列表可能重渲，原卡片或已回收离场；
		// 对已脱离文档的节点 focus 是无声空操作且留下悬挂焦点，故先校验仍在 DOM 中。
		// 卡片已被回收时，按插件 id 找回重渲后的新卡片作焦点兜底，键盘用户不掉回 body）
		if (this.triggerCard?.isConnected) {
			this.triggerCard.focus();
		} else if (this.triggerCard) {
			const pid = this.triggerCard.getAttribute("data-plugin-id");
			const fallback = pid
				? toHTMLElement(document.querySelector(`.pt-card[data-plugin-id="${pid}"]`))
				: null;
			fallback?.focus();
		}

		// 通知视图 Drawer 已关闭（列表恢复）
		this.onCloseCb?.();

		// 空闲帧再做真正的重活：组件卸载 + 大 DOM 移除
		const teardown = () => {
			renderComp?.unload();
			drawerEl?.remove();
			backdropEl?.remove();
			document.removeEventListener("click", swallowNextClick, true);
		};

		// 修复「关闭不灵敏」：关闭后列表瞬时恢复显示，双击 × 的第二击会落在
		// 光标下的卡片上并经卡片点击委托【立即重开详情】，体验上等于没关掉。
		// 这里在捕获阶段一次性吞掉紧随关闭的下一个 click。
		// ⚠️ 只吞「会立即重开详情」的那一类点击：落在卡片上、且不是卡片内的交互控件
		// （判定与 view-cards 的整卡点击委托完全一致）。曾经无条件吞掉全局下一个
		// click，导致关闭抽屉后的第一次交互——最常见的是点搜索框 × 清除按钮——
		// 被捕获阶段无声吞掉，用户感知就是「点击没反应」（第二次点击才生效）。
		const swallowNextClick = (ev: MouseEvent) => {
			document.removeEventListener("click", swallowNextClick, true);
			const t = ev.target as HTMLElement | null;
			const wouldReopenDrawer =
				!!t &&
				!!t.closest(".pt-card") &&
				!t.closest("button, a, [role='button'], input, select, textarea");
			if (wouldReopenDrawer) ev.stopPropagation();
		};
		document.addEventListener("click", swallowNextClick, true);

		requestIdle(teardown, 1000);
	}

	/** 滚动并高亮评测区（卡片「评测」图标在复用抽屉时调用；评测区异步渲染，故带重试） */
	focusJournalArea() {
		const tryFocus = (attempt = 0) => {
			const j = this.drawerEl?.querySelector(".pt-journal-editor");
			if (j) {
				j.scrollIntoView({ block: "center", behavior: "smooth" });
				j.addClass("pt-journal-flash");
				window.setTimeout(() => j.removeClass("pt-journal-flash"), 1600);
				return;
			}
			if (attempt < 20) window.setTimeout(() => tryFocus(attempt + 1), 50);
		};
		tryFocus();
	}

	/**
	 * 释放当前内容区注册的监听器 / 定时器 / 子组件。
	 *
	 * back / navigate / refreshContent 三条重建路径必须共用同一份清理逻辑：
	 * buildContent() 每次都会往 _cleanupFns 追加新项（最典型是头部高度的
	 * ResizeObserver），任一路径漏掉都会让它们继续 observe 已脱离文档的旧节点，
	 * 每重建一次泄漏一个观察者 + 一整棵 detached DOM 子树。
	 */
	private teardownContent(): void {
		this._cleanupFns.forEach((fn) => fn());
		this._cleanupFns = [];
		this._journalDispose?.();
		this._journalDispose = undefined;
		this.disconnectReadmeImgObserver();
		this.renderComp?.unload();
		this.renderComp = null;
	}

	/** 断开 README 图片观察器（重渲 / 跳转 / 关闭都必须释放，避免 observe 已脱离文档的旧节点） */
	private disconnectReadmeImgObserver(): void {
		this._readmeImgObserver?.disconnect();
		this._readmeImgObserver = null;
	}

	/**
	 * 重建后把焦点落回抽屉内（关闭按钮）。
	 *
	 * buildContent() 会 empty() 整个抽屉，被聚焦的按钮随之被移除，
	 * document.activeElement 回落 body；此后按 Tab 既不命中焦点陷阱的 first 也不命中
	 * last，陷阱整体失效，焦点直接跳出 aria-modal 声明的对话框 —— 而屏幕阅读器仍
	 * 认为在对话框内，键盘与读屏用户同时迷失。
	 */
	private focusAfterRebuild(): void {
		window.requestAnimationFrame(() => {
			const closeBtn = this.drawerEl?.querySelector(".pt-drawer-close");
			if (closeBtn) (closeBtn as HTMLElement).focus();
		});
	}

	/** 重建详情内容并保留滚动位置（安装/启用状态变化后刷新 UI） */
	refreshContent() {
		const scrollEl = this.drawerEl?.querySelector(".pt-detail-page-scroll") as HTMLElement | null;
		const scrollTop = scrollEl?.scrollTop ?? 0;

		this.teardownContent();

		this.buildContent();
		// 重建后焦点必须显式落回抽屉内，否则掉到 body 会让焦点陷阱失效
		this.focusAfterRebuild();

		// 恢复滚动位置
		if (scrollTop > 0) {
			window.requestAnimationFrame(() => {
				const newScrollEl = this.drawerEl?.querySelector(".pt-detail-page-scroll") as HTMLElement | null;
				if (newScrollEl) newScrollEl.scrollTop = scrollTop;
			});
		}
	}

	/**
	 * 切换「我的评测」编辑区显隐（头部「评测」按钮 / 卡片「评测」图标共用）。
	 * - 默认折叠：首次打开详情抽屉时不显示评测区，避免空编辑区抢视线
	 * - 头部「评测」按钮：toggle 当前态（再点折叠）
	 * - 卡片「评测」图标：传 forceOpen=true 强制展开并滚动聚焦
	 * 评测区异步渲染（需读盘），元素未就绪时安全 no-op
	 */
	toggleJournalArea(forceOpen?: boolean) {
		const doToggle = (attempt = 0): void => {
			const j = this.drawerEl?.querySelector(".pt-journal-editor") as HTMLElement | null;
			const btn = this.drawerEl?.querySelector(".pt-detail-btn--review") as HTMLElement | null;
			if (!j) {
				// 评测区异步渲染（需读盘），元素未就绪时短暂重试，避免点击无反应
				if (attempt < 20) window.setTimeout(() => doToggle(attempt + 1), 50);
				return;
			}
			const isCollapsed = j.classList.contains("is-collapsed");
			const willOpen = forceOpen === true ? true : forceOpen === false ? false : isCollapsed;
			if (willOpen) {
				j.removeClass("is-collapsed");
				btn?.setAttribute("aria-expanded", "true");
				j.scrollIntoView({ block: "center", behavior: "smooth" });
				j.addClass("pt-journal-flash");
				window.setTimeout(() => j.removeClass("pt-journal-flash"), 1600);
			} else {
				j.addClass("is-collapsed");
				btn?.setAttribute("aria-expanded", "false");
			}
		};
		doToggle();
	}

	/**
	 * #5: 移动端右滑关闭手势绑定。
	 * drawerEl 上监听 touchstart/move/end：记录起点与按下时刻，move 时按右移量跟手平移
	 * （左移忽略，保持原位），松手时若 deltaX > 100px 且平均速度 > 0.3px/ms（约 300px/s）
	 * 判定为「甩动关闭」调用 this.close()；否则回弹到原位。translate 用 transform 动画过渡，
	 * 跟手阶段临时关闭过渡以求跟手，松手判定阶段再开回过渡做动画。
	 */
	private bindSwipeClose(el: HTMLElement) {
		let startX = 0;
		let startY = 0;
		let startT = 0;
		let tracking = false;

		const onStart = (e: TouchEvent) => {
			if (e.touches.length !== 1) return;
			tracking = true;
			startX = e.touches[0].clientX;
			startY = e.touches[0].clientY;
			startT = performance.now();
			el.setCssStyles({ transition: "none" });
		};
		const onMove = (e: TouchEvent) => {
			if (!tracking || e.touches.length !== 1) return;
			const dx = e.touches[0].clientX - startX;
			const dy = e.touches[0].clientY - startY;
			// 纵向滑动优先（用户可能在滚详情内容）：纵向位移明显大于横向时不拦截
			if (Math.abs(dy) > Math.abs(dx) * 1.5) return;
			// 仅允许右移跟手；左移（往屏幕里推）保持原位
			const shift = Math.max(0, dx);
			el.setCssStyles({ transform: `translateX(${shift}px)` });
		};
		const finish = (e: TouchEvent) => {
			if (!tracking) return;
			tracking = false;
			const lastX = e.changedTouches[0].clientX;
			const lastT = performance.now();
			const dx = lastX - startX;
			const dt = Math.max(1, lastT - startT);
			const v = dx / dt; // px/ms
			el.setCssStyles({ transition: "" });
			if (dx > 100 && v > 0.3) {
				// 滑出动画后关闭
				el.setCssStyles({ transform: "translateX(100%)" });
				window.setTimeout(() => this.close(), 180);
			} else {
				// 回弹原位
				el.setCssStyles({ transform: "" });
			}
		};

		el.addEventListener("touchstart", onStart, { passive: true });
		el.addEventListener("touchmove", onMove, { passive: true });
		el.addEventListener("touchend", finish, { passive: true });
		this._cleanupFns.push(() => {
			el.removeEventListener("touchstart", onStart);
			el.removeEventListener("touchmove", onMove);
			el.removeEventListener("touchend", finish);
		});
	}

	/** 就地跳转到新插件（不关闭 Drawer，替换内容 + 压入历史栈） */
	navigate(_pluginId: string, newInfo: PluginInfo, newResult: TranslateResult | undefined, newSimilar: SimilarCandidate[]) {
		// 保存当前到历史栈
		this._history.push({ info: this.info, result: this.result, similar: this.similar });
		// 与 refreshContent / 返回 共用同一份清理（含 _cleanupFns 与 README 组件）
		this.teardownContent();
		// 更新数据
		this.info = newInfo;
		this.result = newResult;
		this.similar = newSimilar;
		// 跳转时宿主同样延迟计算相似推荐（setSimilar 回填），先展示骨架
		this._similarPending = true;
		// 重建内容区
		this.buildContent();
		this.focusAfterRebuild();
	}

	/**
	 * 回填相似推荐（打开丝滑优化）。
	 * 宿主在首帧绘制后（rAF）才计算 computeSimilar，避免打开点击帧被
	 * 上千候选打分阻塞。若 Drawer 已关闭或内容已切换则安全忽略。
	 */
	setSimilar(similar: SimilarCandidate[]) {
		this.similar = similar;
		this._similarPending = false;
		const wrap = this.similarWrapEl;
		if (!wrap || !this.drawerEl) return;
		// 清掉骨架占位，保留区块标题
		wrap.querySelector(".pt-detail-similar-skeleton")?.remove();
		this.renderSimilarPanelInto(wrap);
	}

	/**
	 * 详情页 README 翻译按钮：按当前通道把 README 原文 Markdown 整篇翻译成中文，
	 * 就地替换 README 区渲染（不与自动翻译链耦合；再次点击可在译文/原文间切换）。
	 * 通道分发：macOS → 系统快捷指令；B 站免费/腾讯云 → 按 ~500 字符分段串行翻译。
	 */
	private async sysTranslate(btn: HTMLElement): Promise<void> {
		if (!this.drawerEl || btn.classList.contains("pt-detail-btn--loading")) return;
		if (!this.readmeBodyEl) {
			new Notice(this.t("card.sysTranslate.fail"));
			return;
		}
		// 已翻译 → 切回原文；否则 → 翻译
		if (this.readmeTranslated && this.readmeRaw) {
			this.readmeTranslated = false;
			this.renderReadme(this.readmeBodyEl, this.readmeRaw, this.info.repo ?? "");
			this.updateChannelBtn();
			return;
		}
		if (!this.readmeRaw) {
			new Notice(this.t("detail.readme.loading"));
			return;
		}
		const channel = this.getCurrentReadmeChannel();
		if (!channel) {
			new Notice(this.t("detail.readme.noChannel"));
			return;
		}
		this.readmeChannel = channel; // 会话记住本次所用通道
		const repo = this.info.repo ?? "";
		// 只改 label span 的文本，避免 textContent 赋值抹掉按钮内的图标等子元素
		const labelEl = btn.querySelector<HTMLElement>(".pt-detail-btn-label") ?? btn;
		// 记录发起翻译时的插件，await 期间抽屉可能已被关闭或切换到其它插件
		const reqPluginId = this.info.id;
		btn.classList.add("pt-detail-btn--loading");
		btn.setAttribute("aria-busy", "true");
		btn.setAttribute("disabled", "true"); // 翻译中禁用，防止重复点击导致更慢/更易失败
		// CSS 进度线 + 弧扫指示器驱动：把分段进度 done/total 写入 --pt-progress；
		// 文案显示「翻译中 N/M…」，与分段计数一致（macOS 通道整篇为 1 段）。
		// 用 Obsidian setCssProps（禁直接 style.setProperty）
		btn.setCssProps({ "--pt-progress": "0" });
		const setProgress = (done: number, total: number) => {
			labelEl.textContent = this.t("detail.readme.translatingN", {
				n: String(done),
				m: String(total),
			});
			btn.setCssProps({ "--pt-progress": String(total > 0 ? done / total : 0) });
		};
		let failed = 0;
		try {
			// 方案 B：把 README 拆成「不译结构」（图片/链接/代码/HTML 等）与「可译文本」交替块，
			// 只把文本块交给翻译引擎，结构块原样保留拼回。结构从不进入引擎，杜绝被改写导致失效。
			const blocks = splitMarkdownForTranslate(this.readmeRaw);
			const textBlocks = blocks.filter((b) => !b.isKeep);
			if (textBlocks.length === 0) {
				// 无文本可译（整篇全是结构），直接按原文渲染完成
				this.readmeTranslated = true;
				this.renderReadme(this.readmeBodyEl, this.readmeRaw, repo);
				this.updateChannelBtn();
				return;
			}
			const out: string[] = [];
			setProgress(0, textBlocks.length);
			let done = 0;
			for (const b of blocks) {
				if (b.isKeep) {
					out.push(b.value);
					continue;
				}
				if (!b.value.trim()) {
					// 纯空白文本块（如相邻图片间的空格）：无需翻译，原样保留
					out.push(b.value);
					done++;
					setProgress(done, textBlocks.length);
					continue;
				}
				let translatedBlock: string | null;
				if (channel === "macos") {
					try {
						// macosSystemTranslate 内部按 ~900 字符拆批，返回 "" 表示整体失败
						const r = await macosSystemTranslate(b.value);
						translatedBlock = r || null;
					} catch {
						translatedBlock = null;
					}
				} else {
					translatedBlock = await this.translateReadmeSegments(b.value, channel);
				}
				if (translatedBlock == null || translatedBlock.length === 0 || translatedBlock.trim() === b.value.trim()) {
					// 失败 / 原文回显：保留原文段（best-effort，让用户大部分译文可用）
					out.push(b.value);
					failed++;
				} else {
					out.push(translatedBlock);
				}
				done++;
				setProgress(done, textBlocks.length);
			}
			// 抽屉已关闭或已切到别的插件：丢弃这次结果，否则会把 A 的译文写进 B 的 README
			if (!this.drawerEl || this.info.id !== reqPluginId || !this.readmeBodyEl) return;
			// 全部文本块失败：视为整体失败，走失败提示、按钮保持通道名可重试（而非误切「返回原文」）
			if (failed === textBlocks.length) {
				new Notice(this.t("detail.readme.translateFailed"));
				return;
			}
			const restored = out.join("");
			this.readmeTranslated = true;
			this.renderReadme(this.readmeBodyEl, restored, repo);
			this.updateChannelBtn();
			// 部分失败：明确告知用户已翻译/失败段数，而非笼统「失败」
			if (failed > 0) {
				new Notice(this.t("card.sysTranslate.partial").replace("{n}", String(failed)));
			} else {
				new Notice(this.t("card.sysTranslate.done"));
			}
		} catch {
			new Notice(this.t("detail.readme.translateFailed"));
		} finally {
			btn.classList.remove("pt-detail-btn--loading");
			btn.removeAttribute("aria-busy");
			btn.removeAttribute("disabled");
			// 恢复按钮文案为当前状态对应文案（已译→「返回原文」，未译→「当前通道名」）
			this.updateChannelBtn();
		}
	}

	/** 详情页 README 可用的翻译通道（按可用性：B 站免费开关 / 腾讯云密钥 / 百度 appid+key / macOS 桌面端） */
	private availableReadmeChannels(): ReadmeChannel[] {
		const list: ReadmeChannel[] = [];
		if (this.plugin.settings.useBilibili) list.push("free");
		if (this.plugin.settings.secretId && this.plugin.settings.secretKey) list.push("tencent");
		if (this.plugin.settings.baiduAppId && this.plugin.settings.baiduKey) list.push("baidu");
		if (isMacOS()) list.push("macos");
		return list;
	}

	/** 当前 README 翻译通道：会话内显式选择优先，否则默认（B 站免费 > 腾讯云 > 百度 > macOS） */
	private getCurrentReadmeChannel(): ReadmeChannel | null {
		const channels = this.availableReadmeChannels();
		if (this.readmeChannel && channels.includes(this.readmeChannel)) return this.readmeChannel;
		return channels[0] ?? null;
	}

	/** 通道显示名 */
	private readmeChannelLabel(ch: ReadmeChannel): string {
		if (ch === "macos") return this.t("channel.macos");
		if (ch === "tencent") return this.t("channel.tencent");
		if (ch === "baidu") return this.t("channel.baidu");
		return this.t("channel.free");
	}

	/**
	 * B 站免费 / 腾讯云单文本块翻译：按 ~500 字符软分段后串行调用所选通道，
	 * 失败段保留原文继续。单块内部进度无需回调——外层（sysTranslate）按块上报进度。
	 */
	private async translateReadmeSegments(
		text: string,
		channel: "free" | "tencent" | "baidu"
	): Promise<string | null> {
		if (!text) return "";
		const segments = splitSegments(text, README_SEGMENT_LIMIT);
		if (segments.length === 0) return "";
		const out: string[] = [];
		let failed = 0;
		for (let i = 0; i < segments.length; i++) {
			const seg = segments[i];
			const r = await this.plugin.translator.translateTextSegment(seg, channel);
			if (r == null || r.length === 0 || (seg.trim() !== "" && r.trim() === seg.trim())) {
				// 失败 / 原文回显：保留原文段（best-effort，让用户大部分译文可用）
				out.push(seg);
				failed++;
			} else {
				out.push(r);
			}
		}
		// 全部段落失败 / 原文回显：视为整体失败，返回 null 让上层走失败提示（而非把原文当译文）
		if (failed === segments.length) return null;
		return out.join("");
	}

	/** 根据 readmeTranslated / 当前通道刷新 README 标题行的按钮文案，状态自明 */
	private updateChannelBtn() {
		const btn = this.readmeSysBtnEl;
		if (!btn) return;
		const labelEl = btn.querySelector<HTMLElement>(".pt-detail-btn-label") ?? btn;
		if (this.readmeTranslated) {
			labelEl.textContent = this.t("detail.readme.backOriginal");
		} else {
			const ch = this.getCurrentReadmeChannel();
			labelEl.textContent = ch ? this.readmeChannelLabel(ch) : this.t("detail.readme.noChannel");
			btn.disabled = !ch;
		}
	}

	private render() {
		const overlay = this.mode === "overlay";

		// 遮罩层（仅浮层模式）
		if (overlay) {
			this.backdropEl = this.container.createDiv({ cls: "pt-drawer-backdrop" });
		}

		// Drawer 主体
		this.drawerEl = this.container.createDiv({ cls: "pt-drawer" });
		this.drawerEl.setAttribute("role", "dialog");
		this.drawerEl.setAttribute("aria-modal", "true");
		this.drawerEl.setAttribute("aria-label", this.info.name);

		// 事件绑定
		document.addEventListener("keydown", this._boundKeydown);
		this._cleanupFns.push(() => document.removeEventListener("keydown", this._boundKeydown));

		if (overlay) {
			this.backdropEl?.addEventListener("click", this._boundBackdropClick);
			this._cleanupFns.push(() => this.backdropEl?.removeEventListener("click", this._boundBackdropClick));
		}

		// #5: 移动端右滑关闭手势（仅浮层模式 + 移动端）。
		// 监听 drawerEl 的 touch 系列事件：记录起点，move 时实时跟手平移，
		// 松手时若右移超过 100px 且速度够快则关闭（参考 Obsidian 原生抽屉交互）。
		if (overlay && (isMobileEnvironment() || isTouchEnvironment()) && this.drawerEl) {
			this.bindSwipeClose(this.drawerEl);
		}

		// 构建内容
		this.buildContent();

		// 触发 reflow 后添加打开动画（仅浮层模式；页面模式由 CSS 直接铺满）
		if (overlay) {
			void this.backdropEl?.offsetHeight;
			this.backdropEl?.classList.add("pt-drawer-backdrop--open");
			this.drawerEl?.classList.add("pt-drawer--open");
		}

		// 聚焦到关闭按钮
		window.requestAnimationFrame(() => {
			const closeBtn = this.drawerEl?.querySelector(".pt-drawer-close");
			if (closeBtn) (closeBtn as HTMLElement).focus();
		});
	}

	private buildContent() {
		if (!this.drawerEl) return;
		this.drawerEl.empty();

		const p = this.info;
		const displayName = cleanChineseSpaces(this.result?.translatedName || p.name);

		// ── 头部固定块（drawer 直接子，position:absolute 相对 drawer 顶部）──
		// 红框 1：标题 + 元数据 + 描述 + 操作 + README 标题行。
		// 用 absolute 而非 sticky：sticky 即便去掉 backdrop-filter / transform，
		// Chromium/Electron 下吸顶时仍有合成层亚像素抖动（每帧重算位置），
		// 表现为头部轻微移动；absolute 完全脱离滚动、相对 drawer 固定 → 零抖动。
		// 滚动容器 scroll 后续用 padding-top = head-block 高度占位，让 README
		// 正文从头部下方开始滚动。
		const headBlock = this.drawerEl.createDiv({ cls: "pt-detail-head-block" });

		// ── 滚动容器（承载 max-width 内容；padding-top = 头部高度占位）──
		const scroll = this.drawerEl.createDiv({ cls: "pt-detail-page-scroll" });
		const inner = scroll.createDiv({ cls: "pt-detail-page-inner" });

		// ── 头部：关闭按钮 + 标题 + back ──
		const head = headBlock.createDiv({ cls: "pt-drawer-head" });
		const headLeft = head.createDiv({ cls: "pt-drawer-head-left" });

		// 后退按钮（从相似推荐跳转后可用）
		if (this._history.length > 0) {
			const backBtn = headLeft.createEl("button", {
				cls: "pt-drawer-back",
				text: this.t("detail.back"),
			});
			backBtn.addEventListener("click", () => {
				const prev = this._history.pop();
				if (!prev) return;
				// 与 navigate / refreshContent 共用清理：早前这里只 unload 了 renderComp，
				// 漏掉 _cleanupFns —— 每按一次返回就泄漏一个头部 ResizeObserver
				this.teardownContent();
				this.info = prev.info;
				this.result = prev.result;
				this.similar = prev.similar;
				// 历史栈里的 similar 是已算好的快照，直接渲染无需骨架
				this._similarPending = false;
				this.buildContent();
				this.focusAfterRebuild();
			});
		}

		const titleBlock = headLeft.createDiv({ cls: "pt-drawer-title-block" });
		titleBlock.createDiv({ cls: "pt-drawer-title", text: displayName });
		if (displayName !== p.name) {
			titleBlock.createDiv({ cls: "pt-drawer-subtitle", text: p.name });
		}

		const closeBtn = head.createEl("button", {
			cls: "pt-drawer-close",
			attr: { "aria-label": this.t("detail.drawer.close"), type: "button" },
		});
		appendSVG(closeBtn, `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`);
		closeBtn.addEventListener("click", () => this.close());

		// ── 正文主栏（元数据/描述/操作/README）：窄屏单栏，宽屏与右栏并排 ──
		const main = inner.createDiv({ cls: "pt-detail-main" });

		// 宽屏双栏下滚动下放到 .pt-detail-main，页面容器 .pt-detail-page-scroll 为
		// overflow:hidden —— 滚轮落在左右留白或顶部头部区时没有滚动目标，实测整块
		// 抽屉只有中间 812px 能滚（1526px 宽里近半是死区）。这里把这类滚轮转交给
		// 正文列：鼠标停在抽屉任意位置都能滚 README；右栏还能滚时仍由右栏自己滚。
		const onDrawerWheel = (e: WheelEvent) => {
			if (e.defaultPrevented || e.ctrlKey) return;
			const target = e.target as HTMLElement | null;
			if (target && main.contains(target)) return; // 正文内：交给浏览器原生滚动
			const rail = target?.closest?.(".pt-detail-right-rail") as HTMLElement | null;
			if (rail) {
				const railCanScroll =
					e.deltaY > 0
						? rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1
						: rail.scrollTop > 1;
				if (railCanScroll) return;
			}
			if (main.scrollHeight <= main.clientHeight) return;
			const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? main.clientHeight : 1;
			const before = main.scrollTop;
			main.scrollTop = Math.max(
				0,
				Math.min(main.scrollHeight - main.clientHeight, before + e.deltaY * unit)
			);
			if (main.scrollTop !== before) e.preventDefault();
		};
		const ownerDrawer = this.drawerEl;
		ownerDrawer.addEventListener("wheel", onDrawerWheel, { passive: false });
		this._cleanupFns.push(() => ownerDrawer.removeEventListener("wheel", onDrawerWheel));

		// ── 元数据区（图标 + 标签 + 值） ──
		const meta = headBlock.createDiv({ cls: "pt-detail-meta" });
		const iconAuthor = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
		const iconId = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
		const iconDownload = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
		const iconClock = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;

		const addMeta = (labelKey: I18nKey, value: string, icon: string) => {
			if (!value) return;
			const row = meta.createDiv({ cls: "pt-detail-meta-row" });
			appendSVG(row.createSpan({ cls: "pt-detail-meta-icon" }), icon);
			row.createSpan({ cls: "pt-detail-meta-label", text: this.t(labelKey) });
			row.createSpan({ cls: "pt-detail-meta-value", text: value });
		};
		addMeta("detail.author", p.author, iconAuthor);
		addMeta("detail.id", p.id, iconId);
		if (p.downloads != null) addMeta("detail.downloads", formatDownloads(p.downloads), iconDownload);
		if (p.updated != null) {
			const u = formatUpdated(p.updated);
			if (u) addMeta("detail.updated", u, iconClock);
		}
		// 「状态」不再进元信息行：与下方操作区首位的状态标签（已启用 / 未启用）完全重复。
		// 安装/启用状态属于动作语义，统一由操作区那一个标签承载。

	// ── 依赖 / 被依赖（数据集未加载时整块不渲染，零噪音）──
	if (this.deps) {
		const dc = this.deps;
		const host = {
			// this.t 是 TFunc，原生支持带参（同上方的 version.pinned），直接透传
			t: (k: I18nKey, vars?: Record<string, string>) => this.t(k, vars),
			statusOf: (dep: DepEdge) => dc.statusOf(dep),
			canOpen: (id: string) => dc.canOpen(id),
			nameOf: (id: string) => dc.nameOf(id),
			onOpen: (id: string) => dc.onOpen(id),
			onFix: (id: string, action: DepFixAction) => dc.onFix(id, action),
		};
		const deps = dc.edgesOf(p.id);
		if (deps.length > 0) {
			const section = headBlock.createDiv({ cls: "pt-detail-deps" });
			section.createDiv({ cls: "pt-detail-deps-title", text: this.t("dep.section") });
			renderDepSection(section, deps, host);
		} else if (dc.ensure && p.repo) {
			// 基线里没有：按需现算一次（长尾兜底），算出来就补渲染区块
			const pid = p.id;
			void dc.ensure(pid, p.repo).then(() => {
				if (this.currentPluginId !== pid) return; // 期间用户跳走了就别动 DOM
				const fresh = dc.edgesOf(pid);
				if (fresh.length === 0) return;
				const section = headBlock.createDiv({ cls: "pt-detail-deps" });
				section.createDiv({ cls: "pt-detail-deps-title", text: this.t("dep.section") });
				renderDepSection(section, fresh, host);
			});
		}
		const dependents = dc.dependentsOf(p.id);
		if (dependents.length > 0) {
			const section = headBlock.createDiv({ cls: "pt-detail-deps" });
			renderDependentsSection(section, dependents, host);
		}
	}


		// ── 描述（含来源信息 chip） ──
		const descSection = headBlock.createDiv({ cls: "pt-detail-desc-section" });
		const desc = cleanChineseSpaces(this.result?.translatedDesc || p.description);
		if (desc) {
			descSection.createDiv({ cls: "pt-detail-desc", text: desc });
		}

		// ── 操作按钮 ──
		const actions = headBlock.createDiv({ cls: "pt-detail-actions" });

		// 安装状态：区分未安装 / 已安装(未启用) / 已启用
		let isInstalled = false;
		let isEnabled = false;
		try {
			const plugins = asAppInternals(this.app).plugins;
			if (plugins?.manifests?.[p.id]) {
				isInstalled = true;
				isEnabled = plugins.enabledPlugins?.has?.(p.id) ?? false;
			}
		} catch { /* 半官方 API，容错忽略 */ }

		if (isEnabled) {
			// 启用态徽标：纯文字、无图标。
			// 必须用 <button> 而非 <span>：主题对 button 的字号/字体规则只命中 button，
			// 用 span 会拿到插件自己的字号，看起来比相邻按钮大一号（与之前 <a> 同源）。
			// tabindex=-1 + CSS pointer-events:none 保持纯展示、不可聚焦不可点。
			actions.createEl("button", {
				cls: "pt-detail-btn pt-detail-btn--enabled",
				text: this.t("card.installed.on"),
				attr: { type: "button", tabindex: "-1" },
			});
			// 直达该插件的设置选项面板（替代手动去 Obsidian 设置翻找）：
			// 必须先 open 再 openTabById，否则设置面板未弹出时后者不生效（与 toolbar 齿轮一致）。
			const settingsBtn = actions.createEl("button", {
				cls: "pt-detail-btn",
				attr: { type: "button", title: this.t("card.openSettings") },
			});
			setIcon(settingsBtn, "gear");
			settingsBtn.createSpan({ text: this.t("card.openSettings") });
			settingsBtn.addEventListener("click", () => {
				const setting = asAppInternals(this.app).setting;
				setting?.open?.();
				setting?.openTabById?.(p.id);
			});
		} else if (isInstalled) {
			// 用 <button> 而非 <a>：操作行其余控件都是 button，主题对链接元素（a）
			// 的底色/文字色/visited 样式只命中 a，会让这一颗和相邻按钮不一致。
			const enableBtn = actions.createEl("button", {
				cls: "pt-detail-btn",
				text: this.t("card.installed.off"),
				attr: { type: "button", title: this.t("card.enable") },
			});
			enableBtn.addEventListener("click", () => {
				const setting = asAppInternals(this.app).setting;
				setting?.open?.();
				setting?.openTabById?.(p.id);
				new Notice(this.t("notice.market.opened"));
			});
		} else {
			const installBtn = actions.createEl("button", {
				cls: "pt-detail-btn mod-cta",
				attr: { type: "button" },
			});
			setIcon(installBtn, "download");
			const installLabel = installBtn.createSpan({ text: this.t("card.install") });
			installBtn.addEventListener("click", () => {
				installBtn.disabled = true;
				installBtn.addClass("pt-detail-btn--loading");
				installLabel.textContent = this.t("card.installing");
				void Promise.resolve(this.installPlugin(p)).finally(() => {
					// 安装流程结束后重建内容以展示已启用态
					this.refreshContent();
				});
			});
		}

		// 版本（BRAT 式版本固定）：仅已安装 + 有仓库 + 宿主提供版本控制端口时展示
		const versionRepo = p.repo;
		if (isInstalled && versionRepo && this.versionControl) {
			const pinned = this.versionControl.pins[p.id];
			const verBtn = actions.createEl("button", {
				cls: "pt-detail-btn pt-detail-btn--version",
				attr: {
					type: "button",
					title: this.t("updates.pin"),
				},
			});
			setIcon(verBtn, "tag");
			verBtn.createSpan({
				text: pinned ? this.t("version.pinned", { version: pinned }) : this.t("updates.pin"),
			});
			verBtn.addEventListener("click", () => {
				const vc = this.versionControl;
				if (!vc) return;
				openVersionPicker({
					app: this.app,
					pluginName: p.name,
					repo: versionRepo,
					pinned: vc.pins[p.id] ?? null,
					installedVersion: this.installedVersionOf(p.id),
					listVersions: (repo, force) => vc.listVersions(repo, force),
					onPick: (version) => vc.pin(p.id, version).then(() => this.refreshContent()),
				});
			});
		}

		// 仓库
		if (p.repo) {
			const repoSvg = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/></svg>`;
			// 同「打开插件设置」等相邻控件：一律 <button>，避免主题链接样式造成底色差异
			const repoBtn = actions.createEl("button", {
				cls: "pt-detail-btn",
				attr: { type: "button", title: this.t("card.repo") },
			});
			appendIconText(repoBtn, repoSvg, this.t("card.repo"));
			repoBtn.addEventListener("click", () => {
				window.open(`https://github.com/${p.repo}`, "_blank", "noopener,noreferrer");
			});
		}

		// 收藏切换
		const favBtn = actions.createEl("button", { cls: "pt-detail-btn" });
		const updateFavIcon = (isOn: boolean) => {
			favBtn.empty();
			appendIconText(favBtn, isOn
				? `<svg viewBox="0 0 24 24" width="14" height="14" fill="#d99a1c" stroke="#d99a1c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`
				: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`, this.t("card.favorite"));
		};
		updateFavIcon(this.isFavorited(p.id));
		favBtn.addEventListener("click", () => {
			const isFav = this.toggleFavorite(p.id);
			updateFavIcon(isFav);
		});

		// 复制 ID
		const copyBtn = actions.createEl("button", {
			cls: "pt-detail-btn",
		});
		appendIconText(copyBtn, `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`, this.t("card.copy"));
		const copyBtnEl = copyBtn as HTMLElement & { _restoreTimer?: number };
		copyBtn.addEventListener("click", () => {
			navigator.clipboard?.writeText(p.id).catch(() => {
				new Notice(this.t("card.copy.fail"));
			});
			copyBtn.empty();
			appendIconText(copyBtn, `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--pt-color-success)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`, this.t("card.copy.done"));
			const prevTimer = copyBtnEl._restoreTimer;
			if (prevTimer) window.clearTimeout(prevTimer);
			copyBtnEl._restoreTimer = window.setTimeout(() => {
				updateCopyBtnContent();
				copyBtnEl._restoreTimer = undefined;
			}, 1200);
			// 抽屉关闭/重建内容时清理定时器，避免对已 detach 按钮闭包执行写入（#30 B：资源/状态泄漏）
			this._cleanupFns.push(() => {
				if (copyBtnEl._restoreTimer !== undefined) {
					window.clearTimeout(copyBtnEl._restoreTimer);
					copyBtnEl._restoreTimer = undefined;
				}
			});
		});
		const updateCopyBtnContent = () => {
			copyBtn.empty();
			appendIconText(copyBtn, `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`, this.t("card.copy"));
		};

		// 我的评测：点击滚动并高亮抽屉内「我的评测」编辑区（已写评测则金色高亮）
		const reviewBtn = actions.createEl("button", { cls: "pt-detail-btn pt-detail-btn--review" });
		reviewBtn.setAttribute("aria-expanded", "false");
		reviewBtn.setAttribute("aria-controls", "pt-journal-section");
		const updateReviewBtn = () => {
			reviewBtn.empty();
			const hasReview = this.plugin.journalEntryIds?.has(p.id) ?? false;
			const onColor = "#d99a1c";
			appendIconText(
				reviewBtn,
				`<svg viewBox="0 0 24 24" width="14" height="14" fill="${hasReview ? onColor : "none"}" stroke="${hasReview ? onColor : "currentColor"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/></svg>`,
				this.t("card.review"),
			);
			reviewBtn.toggleClass("is-review-on", hasReview);
		};
		updateReviewBtn();
		// 切换「我的评测」编辑区显隐（默认折叠，再次点击折叠）
		reviewBtn.addEventListener("click", () => this.toggleJournalArea());

		// 卸载：已安装插件在详情页直接卸载，写评测后无需回到列表再找开关
		if (isInstalled) {
			const uninstallBtn = actions.createEl("button", {
				cls: "pt-detail-btn pt-detail-btn--danger",
				attr: { type: "button", title: this.t("card.uninstall") },
			});
			appendIconText(uninstallBtn, `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`, this.t("card.uninstall"));
			uninstallBtn.addEventListener("click", () => {
				// 卸载不可逆（递归删除插件目录）。抽屉里该按钮与「复制 ID」「收藏」
				// 同排、同尺寸、同为 icon+文字，唯一区别是配色 —— 误触代价极高，必须确认。
				new ConfirmModal({
					app: this.app,
					title: this.t("confirm.uninstall.title", { name: this.info.name }),
					message: this.t("confirm.uninstall.message", { name: this.info.name }),
					confirmText: this.t("card.uninstall"),
					danger: true,
					onConfirm: () => {
						uninstallBtn.disabled = true;
						uninstallBtn.addClass("pt-detail-btn--loading");
						void Promise.resolve(this.uninstallPlugin(this.info)).finally(() => {
							this.refreshContent();
						});
					},
				}).open();
			});
		}

		// ── README 标题行（移到 head-block：README 翻译/了解功能按钮随滚动常驻贴顶） ──
		const readmeHeader = headBlock.createDiv({ cls: "pt-detail-section-head pt-detail-section-head--readme" });
		readmeHeader.createSpan({ cls: "pt-detail-section-dot" });
		readmeHeader.createSpan({
			cls: "pt-detail-readme-title",
			text: this.t("detail.readme"),
		});

		// 「了解功能」按钮（替代「翻译 README」：基于仓库 manifest 元数据让 AI 概述，不读 README）
		// 与操作行按钮同构：icon + 文字（灯泡图标，与卡片端 ICON_INSIGHT 同款）
		const insightBtn = readmeHeader.createEl("button", {
			cls: "pt-detail-btn pt-detail-btn--insight",
		});
		appendIconText(
			insightBtn,
			`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V18h6v-1.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z"/></svg>`,
			this.t("detail.insight"),
		);
		insightBtn.addEventListener("click", () => {
			const hostPlugin = this.plugin;
			openInsightModal(
				{
					app: this.app,
					translator: hostPlugin.translator,
					t: this.t,
					mirrorConfig: () => ({
						source: hostPlugin.settings.mirrorSource,
						customBase: hostPlugin.settings.mirrorCustomBase,
					}),
					saveTranslatorData: () => hostPlugin.saveTranslatorData(),
				},
				this.info
			);
		});

		// README 翻译入口：「当前通道名 ▼」——主按钮点击按当前通道翻译 README（再点返回原文），
		// ▼ 展开通道下拉切换（跨平台：默认B 站翻译（免费）；macOS 桌面额外提供「系统翻译」）。
		// 常量于 README 标题行、与「了解功能」并排，控制的是下方 README 区，空间邻近。
		const channels = this.availableReadmeChannels();
		const translateWrap = readmeHeader.createDiv({ cls: "pt-detail-readme-translate" });
		const sysBtn = translateWrap.createEl("button", {
			cls: "pt-detail-btn pt-detail-btn--sys-translate",
		});
		// 与操作行按钮同构：icon（languages 翻译图标）+ 文字
		appendSVG(
			sysBtn,
			`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/></svg>`,
		);
		sysBtn.createSpan({ cls: "pt-detail-btn-label" });
		this.readmeSysBtnEl = sysBtn;
		this.updateChannelBtn();
		if (channels.length === 0) {
			// 无任何可用通道（B 站免费关 + 无腾讯云密钥 + 非 macOS）：按钮禁用，仅作提示
			sysBtn.disabled = true;
		} else {
			sysBtn.addEventListener("click", () => {
				void this.sysTranslate(sysBtn);
			});
			// ▼：展开 README 翻译通道下拉（会话级，仅当前详情实例内生效）
			const caretBtn = translateWrap.createEl("button", {
				cls: "pt-detail-btn pt-detail-btn--sys-translate pt-detail-btn--caret",
				attr: {
					"aria-label": this.t("detail.readme.changeChannel"),
					"aria-haspopup": "menu",
					type: "button",
				},
			});
			setIcon(caretBtn, "chevron-down");
			caretBtn.addEventListener("click", () => {
				const menu = new Menu();
				const current = this.getCurrentReadmeChannel();
				for (const ch of channels) {
					// 不用 setChecked：当前通道由按钮文案标示，菜单内不画勾（全站统一）
					menu.addItem((item) =>
						item.setTitle(this.readmeChannelLabel(ch)).onClick(() => {
							if (ch !== current) {
								this.readmeChannel = ch;
								this.updateChannelBtn();
							}
						}),
					);
				}
				// 锚点必须是「整个胶囊」(.pt-detail-readme-translate)，不能是右侧那个小 ⌄：
			// 后者左缘在胶囊右端，菜单会整体偏右并向右溢出。
			// 也不用 showAtMouseEvent（锚定鼠标指针处，点哪飘哪）。
			// 按胶囊矩形定位：左对齐胶囊、从下缘展开，与官方 select 下拉一致。
			const rect = translateWrap.getBoundingClientRect();
			menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
			});
		}

		// 复制 README 纯文本（当前显示的译文/原文，去除 Markdown 结构）
		const copyReadmeBtn = readmeHeader.createEl("button", {
			cls: "pt-detail-btn pt-detail-btn--copy-readme",
			attr: { type: "button", "aria-label": this.t("detail.readme.copy") },
		});
		const setCopyReadmeState = (done: boolean) => {
			copyReadmeBtn.empty();
			appendIconText(
				copyReadmeBtn,
				done
					? `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--pt-color-success)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
					: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
				done ? this.t("detail.readme.copy.done") : this.t("detail.readme.copy"),
			);
		};
		setCopyReadmeState(false);
		const copyReadmeEl = copyReadmeBtn as HTMLElement & { _timer?: number };
		copyReadmeBtn.addEventListener("click", () => {
			if (!this.readmeRaw) {
				new Notice(this.t("detail.readme.noContent"));
				return;
			}
			const text = (this.readmeBodyEl?.textContent ?? "")
				.replace(/\r\n/g, "\n")
				.replace(/[ \t]+\n/g, "\n")
				.replace(/\n{3,}/g, "\n\n")
				.trim();
			if (!text) {
				new Notice(this.t("detail.readme.noContent"));
				return;
			}
			if (!navigator.clipboard) {
				new Notice(this.t("card.copy.fail"));
				return;
			}
			const p = navigator.clipboard.writeText(text);
			p.then(
				() => {
					setCopyReadmeState(true);
					if (copyReadmeEl._timer) window.clearTimeout(copyReadmeEl._timer);
					copyReadmeEl._timer = window.setTimeout(() => {
						setCopyReadmeState(false);
						copyReadmeEl._timer = undefined;
					}, 1200);
				},
				() => new Notice(this.t("card.copy.fail")),
			);
		});
		this._cleanupFns.push(() => {
			if (copyReadmeEl._timer !== undefined) {
				window.clearTimeout(copyReadmeEl._timer);
				copyReadmeEl._timer = undefined;
			}
		});

		// README 正文挂 main（head-block 外）：唯一可滚动区域，红框 1 之外的内容。
		const readmeBody = main.createDiv({ cls: "pt-detail-readme-body" });
		this.readmeBodyEl = readmeBody;
		void this.loadReadme(readmeBody);

		// ── 右栏（宽屏右列 / 窄屏底部块）：「我的评测」在上、「相似推荐」在下 ──
		// 两者包进同一个 rightRail flex 容器，右栏整体负责滚动，避免任一部分被 max-height 截断。
		// DOM 顺序：先建 journal slot（仅启用时），再建 similar → 评测始终在相似推荐之上。
		const rightRail = inner.createDiv({ cls: "pt-detail-right-rail" });
		let journalSlot: HTMLElement | null = null;
		if (this.plugin.journalEnabled()) {
			journalSlot = rightRail.createDiv({ cls: "pt-detail-journal" });
		}
		const similarWrap = rightRail.createDiv({ cls: "pt-detail-similar pt-detail-similar-rail" });
		this.similarWrapEl = similarWrap;
		const similarHeader = similarWrap.createDiv({ cls: "pt-detail-section-head" });
		similarHeader.createSpan({ cls: "pt-detail-section-dot" });
		similarHeader.createSpan({
			cls: "pt-detail-similar-title",
			text: this.t("detail.similar"),
		});
		if (this._similarPending) {
			// 计算尚未完成：渲染轻量骨架占位，宿主稍后 setSimilar 回填
			const sk = similarWrap.createDiv({ cls: "pt-detail-similar-skeleton" });
			for (let i = 0; i < 3; i++) sk.createDiv({ cls: "pt-detail-similar-skeleton-card" });
		} else {
			this.renderSimilarPanelInto(similarWrap);
		}

		// ── 头部块高度 → CSS 变量，供右栏相似推荐对齐头部底部 ──
		// 头部为 absolute 固定块（不透明铺满顶部，不随滚动），右栏同样 absolute 挂在其下方；
		// 头部实际高度随内容/pane 宽度变化，故用 JS 测量写入 --pt-detail-head-h，
		// 右栏 top 取「该高度 + 间距」即可贴在头部正下方常驻。pane 宽度变化会重排头部，
		// 用 ResizeObserver 同步，并在清理时 disconnect。
		const syncHeadH = () => {
			if (!this.drawerEl) return;
			const h = headBlock.offsetHeight;
			scroll.setCssProps({ "--pt-detail-head-h": `${h}px` });
		};
		window.requestAnimationFrame(syncHeadH);
		const headRO = new ResizeObserver(syncHeadH);
		headRO.observe(headBlock);
		this._cleanupFns.push(() => headRO.disconnect());

		// 评测台账（P3）：抽屉内「我的评测」编辑区。
		// 挂到 journalSlot（DOM 顺序在 similar 之前，窄屏下评测显示在相似推荐之上）；
		// 宽屏由 CSS grid 把 slot 放进右栏上半。initial 需读盘（异步），故 .then 注入；
		// 抽屉可能在异步期间重建，用 !this.drawerEl 二次守卫避免挂到旧 DOM。
		if (this.plugin.journalEnabled() && journalSlot) {
			this._journalDispose?.(); // 重渲时先释放上一次编辑器（同步）
			this._journalDispose = undefined;
			void this.plugin.loadJournalEntry(p.id).then((initial) => {
				if (!this.drawerEl || !journalSlot) {
					this._journalDispose = undefined;
					return;
				}
				const editor = renderJournalEditor(journalSlot, p.id, displayName, initial, {
					t: this.t,
					save: (e) => void this.plugin.saveJournalEntry(e),
					facts: this.plugin.getInstallFacts(p.id),
				});
				this._journalDispose = editor.dispose;
				// 已写评测则默认展开（让用户直接看到自己评测内容）；未评测默认折叠（避免空编辑区抢视线）
				const hasReview = this.plugin.journalEntryIds?.has(p.id) ?? false;
				const jEl = journalSlot.querySelector(".pt-journal-editor");
				if (jEl && !hasReview) jEl.classList.add("is-collapsed");
				// 卡片「评测」图标触发：无论默认态强制展开并滚动聚焦
				if (this._focusJournal) {
					window.requestAnimationFrame(() => this.toggleJournalArea(true));
				}
			});
			this._cleanupFns.push(() => this._journalDispose?.());
		}
	}

	private renderSimilarPanelInto(parent: HTMLElement) {
		const t = this.t;

		if (this.similar.length === 0) {
			parent.createDiv({
				cls: "pt-detail-similar-empty",
				text: t("detail.similar.none"),
			});
			return;
		}

		// 面板级引导语：降低用户信任门槛
		parent.createDiv({
			cls: "pt-detail-similar-hint",
			text: t("detail.similar.hint"),
		});

		for (const sim of this.similar) {
			const card = parent.createDiv({
				cls: "pt-detail-similar-card",
				attr: { tabindex: "0", role: "button", "aria-label": sim.translatedName },
			});

		// 行1：译名（+ 已安装 tag）
		const row = card.createDiv({ cls: "pt-detail-similar-card-row" });
		row.createSpan({ cls: "pt-detail-similar-name", text: sim.translatedName });

			// 已安装标签（绿色小 tag，紧跟译名后）
			if (this.installedIds.has(sim.id)) {
				row.createSpan({
					cls: "pt-detail-similar-installed-tag",
					text: t("detail.similar.installed"),
				});
			}

			// 行2：原名
			if (sim.translatedName !== sim.name) {
				card.createDiv({ cls: "pt-detail-similar-original", text: sim.name });
			}

			// 行3：插件简介（优先使用已翻译中文描述，无译文再回落原文）
			const descText = sim.translatedDesc?.trim() || sim.description;
			if (descText) {
				card.createDiv({
					cls: "pt-detail-similar-desc",
					text: stripReviewNotice(cleanChineseSpaces(descText)),
				});
			}

			// 行4：下载量（与首页卡片使用同一 SVG 图标，保持视觉一致）
			if (sim.downloads != null) {
				const dl = card.createDiv({ cls: "pt-detail-similar-meta" });
				const iconWrap = dl.createSpan({ cls: "pt-detail-similar-dl-icon" });
				appendSVG(iconWrap, ICON_DOWNLOAD);
				dl.createSpan({ text: formatDownloads(sim.downloads) });
			}

			// 键盘可点击
			const openDetail = () => this.openDetail(sim.id);
			card.addEventListener("click", openDetail);
			card.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					openDetail();
				}
			});
		}
	}

	private async loadReadme(container: HTMLElement) {
		if (!this.drawerEl) return; // 抽屉已关闭，不再渲染避免 Component 泄漏
		const p = this.info;
		this.readmeRaw = null;
		this.readmeTranslated = false;
		if (!p.repo) {
			container.createDiv({
				cls: "pt-detail-readme-empty",
				text: this.t("detail.readme.noRepo"),
			});
			return;
		}
		const url = buildReadmeUrl(p.repo, { source: "direct" });
		if (!url) {
			container.createDiv({
				cls: "pt-detail-readme-empty",
				text: this.t("detail.readme.noUrl"),
			});
			return;
		}

		// PERF micro：README 会话级缓存（按 url），重复打开同一插件的抽屉不再重复拉取整篇
		const cachedMd = README_CACHE.get(url);
		if (cachedMd !== undefined) {
			this.readmeRaw = cachedMd;
			this.readmeTranslated = false;
			this.renderReadme(container, cachedMd, p.repo);
			return;
		}

		const loading = container.createDiv({
			cls: "pt-detail-readme-loading",
			text: this.t("detail.readme.loading"),
		});
		try {
			// 大小写 fallback（对齐 better-store）：README.md 404 时依次尝试 readme.md / Readme.md
			const fileNameCandidates = ["README.md", "readme.md", "Readme.md"];
			let md = "";
			let usedUrl = url;
			for (const fileName of fileNameCandidates) {
				// 规范 URL 交给自适应数据源：默认直连，受限时自动降级并记忆加速通道
				const candidateUrl = buildReadmeUrl(p.repo, { source: "direct" }, fileName);
				let status = 0;
				try {
					const { response: resp } = await fetchCanonical(candidateUrl, { method: "GET" });
					status = resp.status;
					if (status === 200) {
						md = typeof resp.text === "string" ? resp.text : "";
						usedUrl = candidateUrl;
						break;
					}
				} catch (e: unknown) {
					const m = String(e).match(/HTTP (\d{3})/);
					if (!m) throw e;
					status = Number(m[1]);
				}
				// 401/403/404 等继续尝试下一候选；其它网络错误直接跳出走降级
				if (status >= 400 && status < 500 && status !== 401 && status !== 403) {
					// 4xx 属资源类错误（404 最常见），继续下一候选
					continue;
				}
				break;
			}
			// 抽屉已关闭或已切到别的插件：丢弃这次响应，否则会污染当前插件的 README 与后续「系统翻译」源文本
			if (!this.drawerEl || this.info.id !== p.id) return;
			loading.remove();
			if (md.trim()) cacheReadme(usedUrl, md);
			if (!md.trim()) {
				container.createDiv({
					cls: "pt-detail-readme-empty",
					text: this.t("detail.readme.empty"),
				});
				return;
			}
			// 完整 README 不截断：整篇交给「系统翻译」分段翻译（macosSystemTranslate 内部拆批）
			this.readmeRaw = md;
			this.readmeTranslated = false;
			this.renderReadme(container, md, p.repo);
		} catch (e: unknown) {
			if (!this.drawerEl) return; // 已关闭，跳过错误渲染
			loading.remove();
			const info = classifyNetworkError(e);
			const box = container.createDiv({ cls: "pt-detail-readme-error" });
			// 被墙/访问受限时明确提示可重新探测数据源（国内用户最常见场景）
			const hint = info.suggestMirror
				? `${this.t("error.title")} README：${info.message}（已尝试自动加速通道仍失败，可在设置中重新探测数据源或配置自定义镜像源）`
				: `${this.t("error.title")} README：${info.message}`;
			box.createDiv({
				cls: "pt-detail-readme-empty",
				text: hint,
			});
			// 操作区：重试 +（受限时）跳转设置切换镜像源，避免用户面对错误无路可走
			const actions = box.createDiv({ cls: "pt-detail-readme-error-actions" });
			const retryBtn = actions.createEl("button", {
				cls: "pt-detail-btn",
				text: this.t("error.retry"),
			});
			retryBtn.addEventListener("click", () => {
				box.remove();
				void this.loadReadme(container);
			});
			if (p.repo) {
				// 与上方「重试 / 切换镜像源」同款：统一 <button>
				const repoLinkBtn = actions.createEl("button", {
					cls: "pt-detail-btn",
					text: this.t("card.repo"),
					attr: { type: "button" },
				});
				repoLinkBtn.addEventListener("click", () => {
					window.open(`https://github.com/${p.repo}`, "_blank", "noopener,noreferrer");
				});
			}
			const mirrorBtn = actions.createEl("button", {
				cls: "pt-detail-btn",
				text: this.t("error.mirrorSettings"),
			});
			mirrorBtn.addEventListener("click", () => {
				const setting = asAppInternals(this.app).setting;
				setting?.open?.();
			});
		}
	}

	/**
	 * 把 README 的 Markdown 渲染进容器（复用统一的 MarkdownRenderer + 链接前缀）。
	 * 渲染前先 rewriteReadmeUrls：把相对路径图片/链接重写为 raw/blob 绝对地址，
	 * 否则 MarkdownRenderer 的 sourcePath 只给出 github blob 网页地址，图片显示成页面而非图片。
	 * 翻译态下在区尾追加「返回原文」标识，点击切回英文原文。
	 */
	private renderReadme(container: HTMLElement, md: string, repo: string) {
		container.empty();
		this.disconnectReadmeImgObserver();
		this.renderComp?.unload();
		this.renderComp = new Component();
		// 相对路径 → 绝对地址（图片走 raw、链接走 blob）；绝对地址/锚点原样保留
		const rewritten = repo ? rewriteReadmeUrls(md, repo) : md;
		// 图片由浏览器直接加载，不走 fetchCanonical：按当前生效通道改写 raw 图片地址，
		// 避免无梯子时几十张图全部直连失败 / 长时间挂起
		const adapted = rewriteReadmeImageUrls(rewritten, getDataSourceClient().getState());

		// ── 图片布局稳定化（根治滚动被顶回去）──
		// README 图片没有固有尺寸：加载前高度为 0（或占位高度），加载完成后突变到实图
		// 几百像素。21 张图陆续到达会把文档高度持续改掉几千像素——视口上方的变化被
		// 滚动锚定抵消/顶掉，视口内的变化直接把正在读的正文推走，用户手感就是
		// 「README 出来后一段时间很难滚动」。这里先按图片头部解析真实宽高并写进
		// <img width height>，浏览器从第一帧起按真实宽高比预留盒子，图片加载完成
		// 不再触发布局位移（也不再需要 min-height 硬占位那种会把徽章撑成 96px 的补丁）。
		const sizes = new Map<string, ImageSize>();
		const decorate = (img: HTMLImageElement) => {
			img.decoding = "async";
			for (const key of [img.getAttribute("src"), img.src]) {
				if (!key) continue;
				const size = sizes.get(key);
				if (!size) continue;
				if (img.getAttribute("width") !== String(size.width)) {
					img.setAttribute("width", String(size.width));
				}
				if (img.getAttribute("height") !== String(size.height)) {
					img.setAttribute("height", String(size.height));
				}
				break;
			}
		};
		const scan = (root: ParentNode) => {
			root.querySelectorAll("img").forEach((img) => decorate(img));
		};
		for (const url of extractImageUrls(adapted)) {
			void fetchReadmeImageSize(url).then((size) => {
				if (!size) return;
				sizes.set(url, size);
				if (!container.isConnected) return;
				scan(container);
			});
		}
		// MarkdownRenderer 的节点可能晚于 render 的 promise 才插入（实测缓存 README 时
		// 出现过 .then 早于 img 节点插入），故用 MutationObserver 兜底：后到的 img 同样
		// 补上尺寸与异步解码。
		const observer = new MutationObserver((records) => {
			for (const rec of records) {
				for (const node of Array.from(rec.addedNodes)) {
					// instanceOf 为 Obsidian 提供的跨窗口安全类型检查（弹窗/侧栏在独立窗口时 instanceof 会失效）
					if (!node.instanceOf(HTMLElement)) continue;
					if (node.instanceOf(HTMLImageElement)) decorate(node);
					else scan(node);
				}
			}
		});
		observer.observe(container, { childList: true, subtree: true });
		this._readmeImgObserver = observer;
		scan(container);

		void Promise.resolve(
			MarkdownRenderer.render(
				this.app,
				adapted,
				container,
				`https://github.com/${repo}/blob/HEAD/`,
				this.renderComp
			)
		).then(() => {
			if (!this.drawerEl) return;
			scan(container);
		});
	}

	/** 切换回原文 / 翻译 */
	private onKeydown(e: KeyboardEvent) {
		// 已被内层处理过的事件不再插手，避免与嵌套组件 / 宿主快捷键互相打断
		if (e.defaultPrevented) return;
		if (e.key === "Escape") {
			// 嵌套 Modal（选版本 / 洞察 / 评测等）打开时，Esc 应只关最内层。
			// 抽屉的 keydown 挂在 document 上，若不守卫，在子弹窗里按 Esc 会连带关掉
			// 整个抽屉，用户刚浏览的 README / 依赖 / 相似推荐上下文全部丢失。
			if (this.hasOpenNestedModal()) return;
			this.close();
			return;
		}
		// Tab trap：将焦点限制在 Drawer 内循环（WAI-ARIA dialog 规范）
		if (e.key === "Tab" && this.drawerEl) {
			const focusable = this.drawerEl.querySelectorAll<HTMLElement>(
				'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
			);
			if (focusable.length === 0) return;
			const first = focusable[0];
			const last = focusable[focusable.length - 1];
			// 兜底：焦点已跑到抽屉外（重渲染移除原焦点元素后 activeElement 会回落 body），
			// 此时 first/last 的边界判定永不成立、陷阱形同虚设 —— 直接拉回抽屉内首个元素。
			const active = document.activeElement;
			const activeInDrawer = active instanceof Node && this.drawerEl.contains(active);
			if (!activeInDrawer) {
				e.preventDefault();
				first.focus();
				return;
			}
			if (e.shiftKey) {
				if (document.activeElement === first) {
					e.preventDefault();
					last.focus();
				}
			} else {
				if (document.activeElement === last) {
					e.preventDefault();
					first.focus();
				}
			}
		}
	}

	/**
	 * 是否存在已打开的嵌套 Modal。
	 * Obsidian 的 Modal 会挂到 `.modal-container` 下；这里额外校验可见性，
	 * 避免宿主保留的空容器把抽屉的 Esc 永久吞掉（那样 Esc 就彻底失效了）。
	 * 注：Obsidian 内部类名若有变化，本守卫退化为不拦截 —— 不引入错误，只是问题仍在。
	 */
	private hasOpenNestedModal(): boolean {
		const containers = document.querySelectorAll<HTMLElement>(".modal-container");
		for (const c of Array.from(containers)) {
			if (c.offsetParent !== null || c.getClientRects().length > 0) return true;
		}
		return false;
	}

	private onBackdropClick(e: MouseEvent) {
		if (e.target === this.backdropEl) {
			this.close();
		}
	}
}
