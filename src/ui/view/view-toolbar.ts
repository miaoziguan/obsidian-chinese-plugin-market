/**
 * 顶部工具栏构建（P2-1 God file 拆分：从 view-chrome.ts 的 loadAndRender 抽出）。
 *
 * 负责搜索框 / 模式选择 / 排序菜单 / 来源·分类·作者·安装筛选 / 可折叠高级区
 * 的 DOM 构建与事件绑定。返回 { searchInput } 供 loadAndRender 后续（自动聚焦、"/" 快捷键）使用。
 */

import { setIcon, Menu, Notice, Modal, Setting, type App } from "obsidian";
import { type I18nKey } from "@shared/i18n";
import { isAISearchUsable } from "@shared/utils";
import { type SearchMode, type InstallFilter, type FavoriteFilter } from "@domain/filter/filter";
import { renderFacetChips } from "@ui/components/facet-chips";
import { setListState } from "@ui/dom/list-state";
import { isAIMode, isKeywordMode, isLocalMode } from "@domain/search/search-mode";
import { q } from "@ui/dom/dom";
import { bindDragReorder } from "@ui/dom/drag-reorder";
import { LAYOUT, SEARCH_MODES } from "@shared/constants";
import { type SortBy } from "@domain/filter/sort";
import type { ViewContext, ViewTab } from "@ui/view/view-context";
import { asAppInternals } from "@data/platform/obsidian-internals";
import { refreshOutdated } from "@ui/view/view-data";
import { invalidateAISearch, restoreAISearch } from "@ui/view/view-search-state";
import { createUpdateProgressLayer } from "@ui/components/update-progress";
import {
	NEW_WINDOWS,
	NEW_LABELS,
	UPD_OPTIONS,
	updValue,
	clearAllFilters,
} from "@ui/view/active-filters";

/**
 * 跨工具栏构建块与 loadAndRender 尾部共享的可变状态。
 * 高级面板展开/收起动画期间用 suppressResizeMeasure 抑制虚拟滚动重测，
 * advancedAnimTimer 是其收尾补测定时器句柄；二者需由尾部 ResizeObserver 读取，
 * 故通过参数穿透闭包边界（否则只能挂在 ctx 上）。
 */
export interface ToolbarState {
	suppressResizeMeasure: boolean;
	advancedAnimTimer: number;
}

/**
 * 兜底：测量所有 facet 标签（来源/分类/作者/安装）的实测渲染宽度并取最大值，
 * 统一设 minWidth，保证各行标签左缘像素级对齐。
 */
export function alignFacetLabels(scope: HTMLElement) {
	const labels = scope.querySelectorAll<HTMLElement>(".pt-facet-row > .pt-facet-label");
	if (labels.length === 0) return;
	let max = 0;
	labels.forEach((l) => {
		max = Math.max(max, l.offsetWidth);
	});
	if (max === 0) max = 64;
	const flexVal = `0 0 ${max}px`;
	labels.forEach((l) => {
		l.setCssStyles({ flex: flexVal });
	});
}

/** 触发「全部更新」并展示进度条（更新页签工具条与 ⋮ 溢出菜单共用） */
function triggerUpdateAll(ctx: ViewContext, mountAfter: HTMLElement): void {
	ctx.track("action:updateAll");
	const ids = [...(ctx.outdatedIds ?? [])];
	if (ids.length === 0) {
		new Notice(ctx.t("action.update.none"));
		return;
	}
	const prog = createUpdateProgressLayer();
	mountAfter.after(prog.el);
	void ctx
		.updateAll((done, total, label) =>
			prog.set(done, total, label ? ctx.t("action.update.current", { name: label }) : undefined),
		)
		.finally(() => prog.finish());
}

export function buildToolbar(ctx: ViewContext, state: ToolbarState): { searchInput: HTMLInputElement } {
	const container = ctx.contentEl;
		const header = container.createDiv({ cls: "pt-header" });

		// 顶部页签栏：浏览 / 更新（更新页签常驻显示已安装待更新插件，支持多选 + 一键全更）
		const viewTabs = header.createDiv({ cls: "pt-view-tabs" });
		const tabBrowse = viewTabs.createEl("button", {
			cls: "pt-view-tab",
			attr: { "data-view-tab": "browse", "aria-pressed": "true", type: "button" },
		});
		tabBrowse.setText(ctx.t("view.tab.browse"));
		const tabUpdates = viewTabs.createEl("button", {
			cls: "pt-view-tab",
			attr: { "data-view-tab": "updates", "aria-pressed": "false", type: "button" },
		});
		tabUpdates.setText(ctx.t("view.tab.updates"));
		// 可更新数量徽标：有更新时显示小红点 + 数字
		const tabUpdatesBadge = tabUpdates.createSpan({ cls: "pt-view-tab-badge" });
		const refreshTabsBadge = () => {
			const n = ctx.outdatedIds?.size ?? 0;
			tabUpdatesBadge.setText(n > 0 ? String(n) : "");
			tabUpdatesBadge.setCssStyles({ display: n > 0 ? "" : "none" });
		};
		refreshTabsBadge();
		// 「直链」页签：直链安装的插件与主题（同一批数据在设置页也能管，这里给个主视图入口）
		const tabBeta = viewTabs.createEl("button", {
			cls: "pt-view-tab",
			attr: { "data-view-tab": "beta", "aria-pressed": "false", type: "button" },
		});
		tabBeta.setText(ctx.t("view.tab.beta"));
		tabBeta.setAttribute("title", ctx.t("betaList.hint"));
		// 「CSS 片段」页签：独立片段管理页（启用 / 新建 / 删除 / 搜索 / 批量）
		const tabCss = viewTabs.createEl("button", {
			cls: "pt-view-tab",
			attr: { "data-view-tab": "css", "aria-pressed": "false", type: "button" },
		});
		tabCss.setText(ctx.t("view.tab.css"));
		tabCss.setAttribute("title", ctx.t("css.tab.hint"));
		// 「收藏」页签：分组管理已收藏插件（建组 / 换组 / 取消收藏 / 直达详情）
		const tabFav = viewTabs.createEl("button", {
			cls: "pt-view-tab",
			attr: { "data-view-tab": "favorites", "aria-pressed": "false", type: "button" },
		});
		tabFav.setText(ctx.t("view.tab.favorites"));
		tabFav.setAttribute("title", ctx.t("fav.tab.hint"));
		const onSwitchTab = (tab: ViewTab) => ctx.switchViewTab(tab);
		tabBrowse.addEventListener("click", () => onSwitchTab("browse"));
		tabUpdates.addEventListener("click", () => onSwitchTab("updates"));
		tabBeta.addEventListener("click", () => onSwitchTab("beta"));
		tabCss.addEventListener("click", () => onSwitchTab("css"));
		tabFav.addEventListener("click", () => onSwitchTab("favorites"));
		// 把刷新徽标的回调挂到 ctx，供检测更新后同步
		ctx.refreshViewTabsBadge = refreshTabsBadge;

		// ── 单行头部：搜索框(flex:1) + 模式下拉 + ⚙折叠 + ↻刷新 ──
		let facetContainer: HTMLElement | null = null;
		const headerRow = header.createDiv({ cls: "pt-header-row" });

		// 搜索框容器：组合输入（segmented）——左段=搜索模式选择器，右段=内容输入区，
		// 二者共享一个外框并以竖分隔线连体，让用户一眼看出「选模式 + 输入内容」而非误认作排序标签。
		const searchBar = headerRow.createDiv({ cls: "pt-search" });

	// ── 左段：搜索模式选择器（自绘下拉，与排序菜单同款视觉）──
	// 原生 <select> 的弹出列表是 OS 级渲染（macOS 深色圆角面板），CSS 无法控制，
	// 与插件自绘菜单风格割裂；改为 button + 自绘 .pt-mode-menu，交互对齐 .pt-sort-wrap。
	const modeWrap = searchBar.createDiv({ cls: "pt-mode-wrap" });
	const modeBtn = modeWrap.createEl("button", {
		cls: "pt-btn pt-mode-btn",
		attr: {
			type: "button",
			"aria-label": "切换搜索模式：关键词 / AI 语义",
			"aria-haspopup": "menu",
			"aria-expanded": "false",
		},
	});
	const modeBtnLabel = modeBtn.createSpan({ cls: "pt-mode-btn-label" });
	modeBtnLabel.setText(ctx.t(SEARCH_MODES.find((m) => m.id === ctx.searchMode)!.label));
	// 真实 DOM 箭头元素；span 不放文本，箭头由 CSS border 画（一致、清晰、可控大小）。
	modeWrap.createSpan({ cls: "pt-mode-caret" });
	const modeMenu = modeWrap.createDiv({ cls: "pt-mode-menu" });
	for (const mode of SEARCH_MODES) {
		const item = modeMenu.createEl("button", {
			cls: "pt-mode-menu-item",
			text: ctx.t(mode.label),
			attr: { type: "button" },
		});
		item.setAttribute("data-mode", mode.id);
		if (mode.id === ctx.searchMode) item.classList.add("pt-mode-menu-item--active");
	}

		// ── 右段：内容输入区（放大镜 + 输入框 + 清除 + AI 徽章，独立定位上下文）──
		const searchField = searchBar.createDiv({ cls: "pt-search-field" });
		const searchInput = searchField.createEl("input", {
			type: "text",
			placeholder: ctx.t(SEARCH_MODES[0].placeholder),
			cls: "pt-search-input",
		});
		
		// 一键清除按钮
		const clearBtn = searchField.createEl("button", {
			cls: "pt-search-clear",
			attr: { "aria-label": "清除搜索", type: "button" },
		});
		setIcon(clearBtn, "x");
		clearBtn.setCssStyles({ display: "none" });
		
		// 结果计数：从工具栏移入搜索行右侧，作为搜索态的元信息，不再和动作图标混排。
		const resultCountText = searchBar.createSpan({ cls: "pt-result-count pt-search-meta" });
		ctx.resultCountEl = resultCountText;
		// 挂载后立即按当前 listState 同步可见性
		setListState(ctx, ctx.listState);

		// AI 搜索状态徽章（仅语义模式显示）：展示「按 Enter 触发」契约 + 未配置 Key 引导。
		// 关键词模式隐藏；语义模式下文案直接告知用户需按 Enter，避免「输入即搜」习惯导致以为搜索失效。
		const aiBadge = searchField.createSpan({ cls: "pt-ai-badge pt-ai-off" });
		// 清除按钮与徽章同为绝对定位、共用 right:8px 锚点（见 .pt-search-clear）。
		// 徽章文案随状态被多方改写（本地 / 本地检索中 / 下载模型中 X% / AI · Enter 触发），
		// 宽度随之变化；且 pt-ai-active 有 opacity 脉冲动画——清除按钮若压在徽章正下方，
		// × 图标会透过半透明徽章形成「文字叠影」（本地模式曾必现：让位逻辑只覆盖了 AI 模式）。
		// 用 ResizeObserver 监听徽章尺寸变化，让清除按钮始终让位到徽章左侧
		// （徽章隐藏时 offsetWidth=0 → 回落 CSS 默认 8px），取代各分支手动量宽的单次逻辑。
		const syncClearToBadge = () => {
			const w = aiBadge.offsetWidth;
			clearBtn.setCssStyles({ right: w > 0 ? `${w + 10}px` : "" });
		};
		const badgeResizeOb = new ResizeObserver(syncClearToBadge);
		badgeResizeOb.observe(aiBadge);
		ctx.register(() => badgeResizeOb.disconnect());
		const updateModeBadge = () => {
			if (!isAIMode(ctx) && !isLocalMode(ctx)) {
				aiBadge.setCssStyles({ display: "none" });
				clearBtn.setCssStyles({ right: "" }); // keyword 模式：恢复 CSS 默认 right
				return;
			}
			aiBadge.setCssStyles({ display: "" });
			const hasKey = isAISearchUsable(
				ctx.settings.aiSearchEnabled,
				ctx.settings.aiSearchBaseURL,
				ctx.settings.aiSearchApiKey
			);
			if (ctx.searchMode === "ai") {
				if (hasKey) {
					aiBadge.className = "pt-ai-badge pt-ai-ready";
					aiBadge.setText("AI · Enter 触发");
					aiBadge.setAttribute("title", "AI 语义搜索：输入需求后按 Enter 触发");
				} else {
					// 无 Key 时仍可点击引导配置：感知门槛从「灰掉不可用」→「点我试试」
					aiBadge.className = "pt-ai-badge pt-ai-off";
					aiBadge.setText("配置 AI · Enter");
					aiBadge.setAttribute("title", "点击配置 AI 搜索，用自然语言描述需求，按 Enter 触发");
				}
			} else {
				// 本地语义：无需 Key、无需联网。保留 badge 可见（显示「本地」），
				// 与左侧下拉标签并不重复——它是「当前处于本地语义模式」的状态指示，
				// 且搜索进行中会被 runAISearch 改写为「本地检索中」/「正在下载本地模型」，
				// 提供检索进度反馈（此前误设为 display:none 导致本地模式加载态对用户不可见）。
				aiBadge.className = "pt-ai-badge pt-ai-ready";
				aiBadge.setText("本地");
				aiBadge.setAttribute("title", "本地语义模式：离线向量召回，免 API Key");
			}
		};
		// 无 Key 的 AI 模式点击徽章跳设置；本地模式不显示 badge
		aiBadge.addEventListener("click", () => {
			if (ctx.searchMode === "ai" && !isAISearchUsable(ctx.settings.aiSearchEnabled, ctx.settings.aiSearchBaseURL, ctx.settings.aiSearchApiKey)) {
				asAppInternals(ctx.app).setting?.openTabById?.(ctx.manifest.id);
			}
		});
		updateModeBadge();
		searchBar.toggleClass("pt-search-ai", isAIMode(ctx));
		searchBar.toggleClass("pt-search-local", isLocalMode(ctx));
		
	// ── 筛选胶囊（来源/安装/收藏）视觉态同步 ──
	// 三者为互斥 .pt-filter 胶囊（aria-pressed 表选中），与面板其余 chips 行同范式。
	// 所有筛选状态变化路径（模式切换/清空筛选/活跃 chips ✕/面板内点选）最终都会调
	// ctx.updateFacetVisibility；在其上挂一层刷新，胶囊选中态即可始终与状态一致。
	let syncFilterChips: () => void = () => {};
	const baseUpdateFacetVisibility = ctx.updateFacetVisibility.bind(ctx);
	ctx.updateFacetVisibility = () => {
		baseUpdateFacetVisibility();
		syncFilterChips();
	};

		// 模式切换处理（自绘菜单项点击 → applySearchMode）
		const applySearchMode = (newMode: SearchMode) => {
			if (ctx.searchMode === newMode) return;
			invalidateAISearch(ctx);
			window.clearTimeout(ctx.debounceTimer);
			ctx.searchQuery = searchInput.value.trim().toLowerCase();
			const previousMode = ctx.searchMode;
			const enteringSemantic = newMode === "local" || newMode === "ai";
			const leavingSemantic = previousMode !== "keyword" && newMode === "keyword";
			// 浏览首页默认按下载量展示，但语义查询必须保留召回相关度。
			// 仅在本次会话尚未主动选过排序时临时切换；用户点选排序后尊重其选择。
			if (enteringSemantic && previousMode === "keyword" && !ctx.sortByUserSelected) {
				ctx.semanticSortBackup = ctx.sortBy;
				ctx.sortBy = "relevance";
			}
			if (leavingSemantic && !ctx.sortByUserSelected && ctx.semanticSortBackup) {
				ctx.sortBy = ctx.semanticSortBackup;
			}
			if (leavingSemantic) ctx.semanticSortBackup = null;
			ctx.searchMode = newMode;
			// H1 双保险：模式切换即失效前缀缓存（filter.ts 的 lastFilterMode 判定为第一道防线）
			ctx.filterCache.reset();
			ctx.track(`search:${newMode}`);
			ctx.announceStatus(`已切换到${ctx.t(`mode.${newMode}` as I18nKey)}模式`);
			// 切换模式时重置跨模式状态（避免残留导致用户困惑）
			ctx.sortFavoritesFirst = false;
			ctx.authorFilter = null;
			ctx.installFilter = "all";
			ctx.favoriteFilter = "all";
			// 同步对应 UI 控件视觉态，避免「按钮仍按下但筛选已失效」的困惑（#30）
			// 来源/安装/收藏为胶囊，状态在上方统一复位，这里只刷新胶囊选中态
			syncFilterChips();
			// 排序菜单「收藏优先」项 active 态复位
			const favItemEl = q(ctx.contentEl, ".pt-sort-menu-item--fav");
			if (favItemEl) favItemEl.classList.remove("pt-sort-menu-item--active");
			// 语义模式默认切回相关度时，同步排序菜单的选中态。
			ctx.contentEl.querySelectorAll(".pt-sort-menu-item[data-sort]").forEach((el) => {
				el.classList.toggle("pt-sort-menu-item--active", el.getAttribute("data-sort") === ctx.sortBy);
			});
			// 作者筛选：下方会调用 ctx.renderAuthorFacet() 按 authorFilter=null 重建 chips，清空高亮
			const modeDef = SEARCH_MODES.find((m) => m.id === newMode)!;
			searchInput.setAttribute("placeholder", ctx.t(modeDef.placeholder));
			if (newMode === "keyword") {
				ctx.aiSearchResult = null;
				ctx.aiSearchQueryCache = "";
				ctx.selectedCategories = [];
			const aiBtn = q(ctx.contentEl, '.pt-filter[data-value="ai"]');
			if (aiBtn) aiBtn.setCssStyles({ display: "" });
				facetContainer?.querySelectorAll(".pt-filter").forEach((el) => {
					el.setAttribute("aria-pressed", "false");
				});
			} else {
			if (newMode === "local") {
				// 进入本地语义模式：清空上次 AI/语义结果（本地搜索是全新的一次 RRF 融合）
				ctx.aiSearchResult = null;
				ctx.aiSearchQueryCache = "";
				ctx.selectedCategories = [];
			} else {
				// 只有模式、查询、分类、配置及数据快照全部相同才复用。
				restoreAISearch(ctx);
				}
			}
			updateModeBadge();
			searchBar.toggleClass("pt-search-ai", newMode === "ai");
			searchBar.toggleClass("pt-search-local", newMode === "local");
			if (facetContainer) {
				ctx.updateFacetVisibility();
				// 分类行 AI/keyword 模式均可见，切换模式后重建 chips 保证选中态与数据一致
				renderChips();
				// keyword/ai 模式下重渲染作者 chips（数据可能已加载，列表已就绪）
				ctx.renderAuthorFacet();
			}
			ctx.updateGuidance();
			ctx.scheduleRender();
			// 同步自绘菜单视觉：按钮文案、菜单项选中态、收起菜单
			modeBtnLabel.setText(ctx.t(modeDef.label));
			modeMenu.querySelectorAll(".pt-mode-menu-item").forEach((el) =>
				el.classList.toggle("pt-mode-menu-item--active", el.getAttribute("data-mode") === newMode)
			);
			modeWrap.classList.remove("pt-mode-wrap--open");
			modeBtn.setAttribute("aria-expanded", "false");
			searchInput.focus();
		};

		// 菜单交互：按钮开合 + 点击外部关闭 + 菜单项点击应用模式（与排序菜单同款交互）
		modeBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			const open = modeWrap.classList.toggle("pt-mode-wrap--open");
			modeBtn.setAttribute("aria-expanded", open ? "true" : "false");
		});
		modeMenu.addEventListener("click", (e) => {
			const item = (e.target as HTMLElement).closest<HTMLElement>(".pt-mode-menu-item");
			if (!item) return;
			e.stopPropagation();
			applySearchMode(item.getAttribute("data-mode") as SearchMode);
		});
		const closeModeMenu = () => {
			modeWrap.classList.remove("pt-mode-wrap--open");
			modeBtn.setAttribute("aria-expanded", "false");
		};
		document.addEventListener("click", closeModeMenu);
		ctx.register(() => document.removeEventListener("click", closeModeMenu));
		
		// 根据搜索框内容同步清除按钮可见性
		const syncClearBtn = () => {
			clearBtn.setCssStyles({ display: searchInput.value.length > 0 ? "" : "none" });
		};

		// 清除按钮：清空输入 → 立即重新过滤 → 重新聚焦搜索框
		clearBtn.addEventListener("click", () => {
			invalidateAISearch(ctx);
			searchInput.value = "";
			ctx.searchQuery = "";
			// AI 结果随查询清空一并失效
			ctx.aiSearchResult = null;
			ctx.aiSearchQueryCache = "";
			// 仅清空搜索文本，不重置筛选状态（避免破坏用户已设置的筛选条件）
			syncClearBtn();
			searchInput.focus();
			// 清空搜索 → 回到全量列表（不再回引导态）；rAF 延迟渲染，清除按钮点击不阻塞
			ctx.scheduleRender();
		});

		// ── 结果计数与右侧工具按钮容器（在搜索行内居中） ──
		const actions = headerRow.createDiv({ cls: "pt-header-actions" });

		// ── 排序按钮（仅图标，点击展开排序菜单） ──
		const sortWrap = actions.createDiv({ cls: "pt-sort-wrap" });

		// ── 组合下拉（场景切换，非筛选：点击弹 Menu 列出 profile 一键应用） ──
		const profileBtn = actions.createEl("button", {
			cls: "pt-btn pt-profile-dropdown pt-header-actions-group-start",
			attr: { "aria-label": "切换启用组合", type: "button" },
		});
		// 图标用「图层 layers」而非「切换 switch」：组合表达的是「一组启用方案/场景预设」，
		// 叠层意象比箭头交换更精准（箭头更像切换排序方向等）。
		setIcon(profileBtn, "layers");

		// ── 我的足迹入口（常驻图标按钮 + 数量徽标；永远可点，0 条时引导去写评测） ──
		const footprintBtn = actions.createEl("button", {
			cls: "pt-btn pt-header-footprint",
			attr: { type: "button", "aria-label": ctx.t("journal.footprint") },
		});
		setIcon(footprintBtn, "map");
		ctx.refreshJournalBadge = () => {
			const reviewCount = ctx.journalEntryIds?.size ?? 0;
			const unread = ctx.plugin.getJournalUnreadCount?.() ?? reviewCount;
			const hint = ctx.t("journal.footprint.count", { total: String(reviewCount), unread: String(unread) });
			footprintBtn.setAttribute("aria-label", `${ctx.t("journal.footprint")} · ${hint}`);
			footprintBtn.querySelector(".pt-header-footprint-badge")?.remove();
			if (unread > 0) footprintBtn.createSpan({ cls: "pt-header-footprint-badge", text: String(unread) });
		};
		ctx.refreshJournalBadge();
		footprintBtn.addEventListener("click", () => void ctx.plugin.openJournalView());

		/** 判断某 profile 的启用集是否与当前实际启用集一致（用于标注「当前生效」） */
		const isProfileActive = (p: { enabled: string[] }): boolean => {
			const cur = ctx.enabledIds;
			if (p.enabled.length !== cur.size) return false;
			return p.enabled.every((id) => cur.has(id));
		};
		/** 计算应用某 profile 会带来的 diff 数量（用于确认弹窗） */
		const diffCounts = (p: { enabled: string[] }): { enable: number; disable: number } => {
			const cur = ctx.enabledIds;
			const target = new Set(p.enabled);
			const enable = [...target].filter((id) => !cur.has(id)).length;
			const disable = [...cur].filter((id) => !target.has(id)).length;
			return { enable, disable };
		};

		/** 轻量「另存为」模态框：输入预设名 → 保存当前启用集 */
		class SaveAsModal extends Modal {
			private name = "";
			constructor(app: App) {
				super(app);
			}
			onOpen(): void {
				const { contentEl } = this;
				contentEl.empty();
				contentEl.addClass("pt-save-as-modal");
				contentEl.createEl("h3", { text: ctx.t("profiles.saveAs.title") });
				contentEl.createEl("p", {
					cls: "pt-save-as-desc",
					text: ctx.t("profiles.saveAs.desc"),
				});
				new Setting(contentEl)
					.setName(ctx.t("settings.profiles.name"))
					.addText((text) => {
						text.setPlaceholder(ctx.t("settings.profiles.name.ph"))
							.setValue(this.name)
							.onChange((v) => (this.name = v));
						text.inputEl.setCssStyles({ width: "100%" });
						// 回车即保存
						text.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
							if (e.key === "Enter") {
								e.preventDefault();
								this.commit();
							}
						});
					})
					.addButton((btn) =>
						btn
							.setButtonText(ctx.t("settings.profiles.save"))
							.setCta()
							.onClick(() => this.commit())
					);
			}
			private commit(): void {
				const name = this.name.trim();
				if (!name) {
					new Notice(ctx.t("settings.profiles.nameRequired"));
					return;
				}
				const overwritten = ctx.pluginSaveProfile(name);
				new Notice(
					overwritten
						? ctx.t("settings.profiles.exists", { name })
						: ctx.t("settings.profiles.saved", { name, n: String(ctx.enabledIds.size) })
				);
				this.close();
			}
			onClose(): void {
				this.contentEl.empty();
			}
		}

		/** 调整启用组合顺序：上移/下移即时生效并落盘 */
		class ProfileSortModal extends Modal {
			constructor(app: App) {
				super(app);
			}
			onOpen(): void {
				const { contentEl } = this;
				contentEl.empty();
				contentEl.addClass("pt-profile-sort-modal");
				contentEl.createEl("h3", { text: ctx.t("profiles.sort.title") });
				contentEl.createEl("p", { cls: "pt-save-as-desc", text: ctx.t("profiles.sort.desc") });
				this.renderRows();
			}
			private renderRows(): void {
				const { contentEl } = this;
				contentEl.querySelectorAll(".pt-profile-sort-row, .pt-profile-sort-done").forEach((el) => el.remove());
				const list = ctx.profiles;
				for (let i = 0; i < list.length; i++) {
					const p = list[i];
					const row = contentEl.createDiv({ cls: "pt-profile-sort-row" });
					row.createSpan({ cls: "pt-profile-sort-name", text: `${p.name}（${p.enabled.length}）` });
					const move = (delta: -1 | 1): void => {
						if (ctx.moveProfile) {
							if (ctx.moveProfile(i, delta)) this.renderRows();
							return;
						}
						const next = list.slice();
						const to = i + delta;
						if (to < 0 || to >= next.length) return;
						[next[i], next[to]] = [next[to], next[i]];
						list.splice(0, list.length, ...next);
						ctx.saveSettings();
						this.renderRows();
					};
					const up = row.createEl("button", {
						cls: "clickable-icon",
						attr: { type: "button", "aria-label": ctx.t("action.moveUp") },
					});
					setIcon(up, "arrow-up");
					up.disabled = i === 0;
					up.addEventListener("click", () => move(-1));
					const down = row.createEl("button", {
						cls: "clickable-icon",
						attr: { type: "button", "aria-label": ctx.t("action.moveDown") },
					});
					setIcon(down, "arrow-down");
					down.disabled = i === list.length - 1;
					down.addEventListener("click", () => move(1));
				}
				// 自由拖拽排序：行 key 用当前下标，拖完映射为新的组合顺序
				const rowEls = Array.from(contentEl.querySelectorAll<HTMLElement>(".pt-profile-sort-row"));
				bindDragReorder(
					() => rowEls.map((el, i) => ({ el, key: String(i) })),
					(nextKeys) => {
						const next = nextKeys.map((k) => list[Number(k)]);
						if (ctx.setProfileOrder) {
							if (ctx.setProfileOrder(next)) this.renderRows();
							return;
						}
						list.splice(0, list.length, ...next);
						ctx.saveSettings();
						this.renderRows();
					},
				);
				contentEl
					.createEl("button", { text: ctx.t("profiles.sort.done"), cls: "mod-cta pt-profile-sort-done" })
					.addEventListener("click", () => this.close());
			}
			onClose(): void {
				this.contentEl.empty();
				ctx.scheduleRender(true);
			}
		}

		const buildProfileMenu = (): Menu | null => {
			const menu = new Menu();
			// ① 应用区：每个 profile 一行，标注「当前生效」
			if (ctx.profiles.length === 0) {
				menu.addItem((item) =>
					item
						.setTitle(ctx.t("profiles.empty"))
						.setDisabled(true)
				);
			}
			for (const p of ctx.profiles) {
				const active = isProfileActive(p);
				const title = active
					? `${p.name}（${p.enabled.length}）✓ ${ctx.t("profiles.current")}`
					: `${p.name}（${p.enabled.length}）`;
				menu.addItem((item) =>
					item
						.setTitle(title)
						.setIcon(active ? "check" : "layers")
						.onClick(() => {
							const { enable, disable } = diffCounts(p);
							// 已是当前组合：无需切换（应用结果由 applyProfile 的 Notice 反馈）
							if (enable === 0 && disable === 0) {
								new Notice(ctx.t("profiles.alreadyActive", { name: p.name }));
								return;
							}
							// 直接应用（不强制切换筛选状态：保留用户当前浏览上下文）
							ctx.track("profile:apply");
							void ctx.applyProfile(p).then(() => ctx.scheduleRender(true));
						})
				);
			}
			// ① 另存为当前启用集
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("profiles.saveAs.menu"))
					.setIcon("save")
					.onClick(() => new SaveAsModal(ctx.app).open())
			);
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("profiles.sort.menu"))
					.setIcon("arrow-up-down")
					.onClick(() => new ProfileSortModal(ctx.app).open())
			);
			return menu;
		};
		profileBtn.addEventListener("click", (ev: MouseEvent) => {
			const menu = buildProfileMenu();
			if (menu) menu.showAtMouseEvent(ev);
		});
		profileBtn.addEventListener("keydown", (ev: KeyboardEvent) => {
			if (ev.key === "Enter" || ev.key === " ") {
				ev.preventDefault();
				// 键盘触发 Menu：用按钮位置定位（无鼠标事件可用）
				const menu = buildProfileMenu();
				if (menu) {
					const rect = profileBtn.getBoundingClientRect();
					menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
				}
			}
		});

		// AI 一键翻译（纯图标按钮，置于排序↕与刷新↻之间；无待翻译项时自动隐藏）
		ctx.aiTranslateBtnEl = actions.createEl("button", {
			cls: "pt-btn pt-ai-icon-btn pt-header-actions-group-start",
			attr: { "aria-label": ctx.t("action.aiTranslate"), type: "button" },
		});
		setIcon(ctx.aiTranslateBtnEl, "sparkles");
		ctx.aiProgressEl = actions.createSpan({ cls: "pt-ai-progress" });
		ctx.aiProgressEl.setCssStyles({ display: "none" });
		// 抽取为命名处理器：移动端溢出菜单与图标按钮共用同一动作
		const onAiTranslate = () => {
			if (ctx.aiTranslateRunning || ctx.aiTranslateBtnEl?.getAttribute("aria-disabled") === "true") return;
			ctx.track("action:ai_translate");
			// 无论当前是否已在「未翻译」筛选，点击都应立即反应：
			// 若未切到 original 筛选，先切过去（让用户看到待翻译项），并**同时**触发翻译，
			// 避免「第一次点击只是切筛选、要再点一次才翻译」的「没反应」体验。
			if (ctx.sourceFilter !== "original") {
				ctx.sourceFilter = "original";
				ctx.settings.sourceFilter = "original";
				void ctx.saveSettings();
				// 来源筛选是胶囊，updateFacetVisibility 钩子会刷新其选中态
				ctx.scheduleRender();
			}
			ctx.updateFacetVisibility();
			void ctx.aiTranslateAllPending();
		};
		ctx.aiTranslateBtnEl.addEventListener("click", onAiTranslate);
		ctx.updateAiTranslateButton();

		// 手动刷新按钮（↻）：全局动作，与排序同组置于搜索行右上角
		const refreshBtn = actions.createEl("button", {
			cls: "pt-btn pt-refresh",
			attr: { "aria-label": ctx.t("action.refresh"), type: "button" },
		});
		setIcon(refreshBtn, "refresh-cw");
		ctx.refreshBtn = refreshBtn;
		ctx.updateRefreshTooltip();
		const onRefresh = () => { ctx.track("action:refresh"); void ctx.refreshData(); };
		refreshBtn.addEventListener("click", onRefresh);

		// 一键检查已安装插件更新（独立于「刷新列表」：只检测已装插件是否有新版，不拉市场数据）
		const checkUpdateBtn = actions.createEl("button", {
			cls: "pt-btn pt-check-update",
			attr: { "aria-label": ctx.t("action.checkUpdate"), type: "button" },
		});
		setIcon(checkUpdateBtn, "download-cloud");
		const onCheckUpdate = () => {
			ctx.track("action:checkUpdate");
			checkUpdateBtn.addClass("pt-spin");
			void refreshOutdated(ctx)
				.then(() => {
					ctx.refreshViewTabsBadge?.();
					const n = ctx.outdatedIds?.size ?? 0;
					if (n <= 0) new Notice(ctx.t("action.checkUpdate.upToDate"));
					else new Notice(ctx.t("action.checkUpdate.available", { n: String(n) }));
				})
				.catch(() => new Notice(ctx.t("action.checkUpdate.failed")))
				.finally(() => checkUpdateBtn.removeClass("pt-spin"));
		};
		checkUpdateBtn.addEventListener("click", onCheckUpdate);

	// 一键更新全部可更新插件（桌面端；遍历 outdatedIds 顺序执行，每条静默后汇总）
	const updateAllBtn = actions.createEl("button", {
		cls: "pt-btn pt-check-update pt-update-all",
		attr: { "aria-label": ctx.t("action.updateAll"), type: "button" },
	});
	setIcon(updateAllBtn, "arrow-down-to-line");
	updateAllBtn.addEventListener("click", () => {
		triggerUpdateAll(ctx, header);
	});

		// 折叠开关（筛选总入口，点 ▾ 展开来源 / 分类 / 作者 / 安装）— 与排序同为列表控制，纯图标。
		const toggleBtn = actions.createEl("button", {
			cls: "pt-btn pt-toggle-filters",
			attr: { "aria-label": "展开高级筛选", "aria-expanded": "false" },
		});
		setIcon(toggleBtn, "filter");

		// 一键直达本插件设置页（齿轮，置于搜索行最右端）：低频操作，从前端面板直接进设置，
		// 免去找 Obsidian 设置面板的层级。先 open 再 openTabById（设置未弹出时后者不生效）。
		const settingsBtn = actions.createEl("button", {
			cls: "pt-btn pt-open-settings",
			attr: { "aria-label": ctx.t("card.openSettings"), type: "button" },
		});
		setIcon(settingsBtn, "gear");
		settingsBtn.addEventListener("click", (e: MouseEvent) => {
			e.preventDefault();
			e.stopPropagation();
			const setting = asAppInternals(ctx.app).setting;
			setting?.open?.();
			setting?.openTabById?.(ctx.manifest.id);
		});

		// #7: 窄屏工具栏折叠。搜索行右侧的「刷新 / AI 翻译 / 检查更新」等次要按钮，
		// 在窄 viewport 下（容器查询 @container pt-header ≤520px）收进右上角 ⋮ 溢出菜单，
		// 避免与搜索框/排序/筛选挤在同一行导致换行或溢出。始终挂载 ⋮ 按钮本身，
		// 由 CSS 容器查询控制其显隐，确保窄屏状态切换（或 DevTools 模拟窄屏）都能可靠折叠。
		const overflowBtn = actions.createEl("button", {
			cls: "pt-btn pt-overflow-btn",
			attr: { "aria-label": "更多操作", "aria-haspopup": "menu", type: "button" },
		});
		setIcon(overflowBtn, "more-vertical");
		overflowBtn.addEventListener("click", (e: MouseEvent) => {
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("action.refresh"))
					.setIcon("refresh-cw")
					.onClick(() => onRefresh())
			);
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("action.checkUpdate"))
					.setIcon("download-cloud")
					.onClick(() => onCheckUpdate())
			);
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("action.updateAll"))
					.setIcon("arrow-down-to-line")
					.onClick(() => triggerUpdateAll(ctx, header))
			);
			menu.addItem((item) =>
				item
					.setTitle(ctx.t("action.aiTranslate"))
					.setIcon("sparkles")
					.onClick(() => onAiTranslate())
			);
			menu.showAtMouseEvent(e);
		});

		const sortBtn = sortWrap.createEl("button", {
			cls: "pt-btn pt-sort-btn",
			attr: { "aria-label": "排序方式", type: "button" },
		});
		setIcon(sortBtn, "arrow-up-down");

		const sortMenu = sortWrap.createDiv({ cls: "pt-sort-menu" });

		// 重排工具栏顺序并明确语义分组：列表控制 → 数据操作 → 个人/配置。
		// 用 appendChild 移动已有节点，避免改动大量事件绑定代码。
		actions.appendChild(sortWrap);
		actions.appendChild(toggleBtn);
		actions.appendChild(ctx.aiTranslateBtnEl);
		actions.appendChild(ctx.aiProgressEl);
		actions.appendChild(refreshBtn);
		actions.appendChild(checkUpdateBtn);
		actions.appendChild(updateAllBtn);
		actions.appendChild(profileBtn);
		actions.appendChild(footprintBtn);
		actions.appendChild(settingsBtn);
		actions.appendChild(overflowBtn);

		const sortDefs: [SortBy, string][] = [
			["relevance", "按相关度"],
			["recommended", "智能推荐"],
			["trending", "近期热门"],
			["downloads", "按下载量"],
			["updated", "按更新时间"],
			["published", "按发布时间"],
			["popular", "按决策价值"],
			["name", "按名称排序"],
		];

		for (const [value, label] of sortDefs) {
			const item = sortMenu.createEl("button", {
				cls: "pt-sort-menu-item",
				text: label,
				attr: { type: "button" },
			});
			item.setAttribute("data-sort", value);
			if (value === ctx.sortBy) item.classList.add("pt-sort-menu-item--active");
			item.addEventListener("click", () => {
				ctx.sortBy = value;
				ctx.sortByUserSelected = true;
				ctx.semanticSortBackup = null;
				ctx.sortFavoritesFirst = false; // 选普通排序时关闭「收藏优先」叠层
				ctx.settings.sortBy = ctx.sortBy;
				ctx.track(`sort:${ctx.sortBy}`);
				void ctx.saveSettings();
				sortMenu.querySelectorAll(".pt-sort-menu-item").forEach((el) =>
					el.classList.remove("pt-sort-menu-item--active")
				);
				item.classList.add("pt-sort-menu-item--active");
				sortWrap.classList.remove("pt-sort-wrap--open");
				ctx.scheduleRender();
			});
		}

		// 「收藏优先」：把收藏项置顶的叠层排序（非独立 sortBy，故单列一项，顶到分隔线之后）
		const favSortItem = sortMenu.createEl("button", {
			cls: "pt-sort-menu-item pt-sort-menu-item--fav",
			text: "★ 收藏优先",
			attr: { type: "button" },
		});
		favSortItem.setAttribute("data-sort", "favorites");
		if (ctx.sortFavoritesFirst) favSortItem.classList.add("pt-sort-menu-item--active");
		favSortItem.addEventListener("click", () => {
			const on = !ctx.sortFavoritesFirst;
			ctx.sortFavoritesFirst = on;
			ctx.track(on ? "sort:favorites_on" : "sort:favorites_off");
			sortMenu.querySelectorAll(".pt-sort-menu-item").forEach((el) =>
				el.classList.remove("pt-sort-menu-item--active")
			);
			if (on) {
				favSortItem.classList.add("pt-sort-menu-item--active");
			} else {
				const cur = q(
					sortMenu,
					`.pt-sort-menu-item[data-sort="${ctx.sortBy}"]`
				);
				cur?.classList.add("pt-sort-menu-item--active");
			}
			sortWrap.classList.remove("pt-sort-wrap--open");
			ctx.scheduleRender();
		});

		sortBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			sortWrap.classList.toggle("pt-sort-wrap--open");
		});
		// 点击外部关闭菜单（stopPropagation 阻止按钮点击冒泡到 document）
		const closeSortMenu = () => sortWrap.classList.remove("pt-sort-wrap--open");
		document.addEventListener("click", closeSortMenu);
		ctx.register(() => document.removeEventListener("click", closeSortMenu));

	



		// 搜索：debounce + 输入法友好（composition 期间不触发）
		ctx.debounceTimer = undefined;
		let composing = false;
		searchInput.addEventListener("compositionstart", () => {
			composing = true;
		});
		searchInput.addEventListener("compositionend", () => {
			composing = false;
			window.clearTimeout(ctx.debounceTimer);
			// 输入法结束后立即触发一次
			ctx.applySearchInput();
		});
		const onSearchInput = () => {
			if (composing) return;
			ctx.applySearchInput();
			ctx.updateGuidance();
		};
		searchInput.addEventListener("input", () => {
			if (searchInput.value.trim().toLowerCase() !== ctx.searchQuery) invalidateAISearch(ctx);
			// 清除按钮可见性即时同步（不等 debounce）
			syncClearBtn();
			window.clearTimeout(ctx.debounceTimer);
			// 空字符串即时响应（不等 debounce），立即显示引导页/全量列表
			const val = searchInput.value.trim();
			if (val === "" && ctx.searchQuery !== "") {
				ctx.searchQuery = "";
				ctx.aiSearchResult = null;
				ctx.aiSearchQueryCache = "";
				syncClearBtn();
				// 状态即时清空；渲染移到下一帧（scheduleRender 用 rAF 合并），避免全量过滤+渲染阻塞输入帧
				ctx.scheduleRender();
				return;
			}
			ctx.debounceTimer = window.setTimeout(onSearchInput, LAYOUT.SEARCH_DEBOUNCE_MS);
		});

		// Enter 键：AI 模式下触发 AI 搜索；其余模式立即刷新本地过滤
		// （若数据尚未加载，先懒加载再渲染，避免首次直接 Enter 出现空结果）
		searchInput.addEventListener("keydown", (e) => {
			// 输入法确认 Enter/Escape 由输入法消费，不能提交或清空搜索。
			if (composing || e.isComposing) return;
			void (async () => {
				// Esc 清空搜索框（符合输入控件直觉）
				if (e.key === "Escape") {
					invalidateAISearch(ctx);
					if (searchInput.value) {
						searchInput.value = "";
						ctx.searchQuery = "";
						ctx.aiSearchResult = null;
						ctx.aiSearchQueryCache = "";
						// Esc 仅清搜索，不重置筛选
					syncClearBtn();
					searchInput.focus();
					ctx.scheduleRender();
				} else if (ctx.authorFilter) {
					// 搜索框为空但处于作者筛选态：Esc 退出作者筛选
					ctx.authorFilter = null;
					ctx.renderAuthorFacet();
					ctx.updateFacetVisibility();
					ctx.scheduleRender();
					} else {
						searchInput.blur();
					}
					return;
				}
				if (e.key !== "Enter") return;
				e.preventDefault();
				window.clearTimeout(ctx.debounceTimer);
				const query = searchInput.value.trim().toLowerCase();
				if (query !== ctx.searchQuery) invalidateAISearch(ctx);
				ctx.searchQuery = query;
				ctx.updateGuidance();
				if (isAIMode(ctx) || isLocalMode(ctx)) {
					// 语义模式（AI / 本地）由 Enter 触发检索：AI 走 LLM 精排，本地走 RRF 融合排序
					await ctx.runAISearch(searchInput, aiBadge);
				} else {
					if (!ctx.dataLoaded && ctx.plugins.length === 0) {
						const ok = await ctx.ensureDataLoaded();
						if (!ok) return;
					}
					ctx.scheduleRender();
				}
			})();
		});


		// 可折叠高级区：来源 + 统计 + 分类 + 作者 + 安装 统一收进「筛选 ▾」面板（默认收起，点 ▾ 展开）
		const advanced = header.createDiv({ cls: "pt-advanced" });
		const advancedInner = advanced.createDiv({ cls: "pt-advanced-inner" });

		// 面板内区分标题，让折叠时用户知道里面有什么
		const advancedHeading = advancedInner.createDiv({
			cls: "pt-advanced-heading",
		});
		// 左：标题 + 统计（贴在一起）；右：重置按钮
		const titleGroup = advancedHeading.createSpan({ cls: "pt-advanced-title-group" });
		titleGroup.createSpan({ text: "筛选与统计" });
		titleGroup.createSpan({ cls: "pt-stat-sep", text: "·" });
		const stats = titleGroup.createSpan({ cls: "pt-stats" });
		stats.createSpan({ cls: "pt-stat", text: ctx.t("app.loading") + "..." });

		// ── 来源筛选胶囊（随高级区收起，点「筛选 ▾」展开） ──
		const sourceRow = advancedInner.createDiv({ cls: "pt-facet-row" });
		sourceRow.createSpan({ cls: "pt-facet-label", text: "翻译" });
		const sourceFilters = sourceRow.createDiv({ cls: "pt-facet-chips" });
		const sourceDefs: [string, string][] = [
			["all", "全部"],
			["translated", "已翻译"],
			["original", "未翻译"],
		];
		const sourceBtns = sourceDefs.map(([value, label]) => {
			const btn = sourceFilters.createEl("button", { cls: "pt-filter", text: label });
			btn.setAttribute("data-value", value);
			btn.setAttribute("aria-pressed", value === ctx.sourceFilter ? "true" : "false");
			btn.addEventListener("click", () => {
				ctx.sourceFilter = value as typeof ctx.sourceFilter;
				sourceBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
				ctx.settings.sourceFilter = ctx.sourceFilter;
				ctx.track(`filter:source_${ctx.sourceFilter}`);
				void ctx.saveSettings();
				// rAF 延迟渲染：点击立即响应（aria-pressed 已更新），全量过滤+渲染移出点击帧，避免筛选卡顿
				ctx.scheduleRender(true);
			});
			return btn;
		});
		const updateSourceToggles = () => {
			sourceBtns.forEach((b) =>
				b.setAttribute("aria-pressed", b.getAttribute("data-value") === ctx.sourceFilter ? "true" : "false"));
		};


	// 用法 B：分类 facet 筛选器（多选分类，支持 AI/关键字模式全局发现维度）
	// AI/keyword 模式均可见；分类数据可能晚于初始渲染（懒加载），切换模式时按最新 pluginTags 重建 chips。
	facetContainer = advancedInner.createDiv({
		cls: "pt-ai-facets",
	});
	facetContainer.setCssStyles({ display: isAIMode(ctx) ? "" : "none" });
	ctx.facetContainerEl = facetContainer;
	// 分类行：AI/keyword 模式可见（标签离线预生成覆盖全量，作为全局发现维度）
	const catRow = facetContainer.createDiv({ cls: "pt-facet-row" });
	ctx.catRowEl = catRow;
	catRow.createSpan({ cls: "pt-facet-label", text: ctx.t("facet.category") });
		const catChips = catRow.createDiv({ cls: "pt-facet-chips" });
		let catExpanded = false;
		const renderChips = () => {
			const tagService = ctx.translator.tagService;
			const categories = tagService ? tagService.getAllCategories() : [];
			if (categories.length === 0) {
				catChips.empty();
				catChips.createSpan({
					cls: "pt-facet-empty-hint",
					text: ctx.t("facet.noData"),
				});
				return;
			}
			renderFacetChips(
				catChips,
				categories,
				ctx.selectedCategories,
				(cat) => {
					invalidateAISearch(ctx);
					const idx = ctx.selectedCategories.indexOf(cat);
					if (idx >= 0) {
						ctx.selectedCategories.splice(idx, 1);
					} else {
						ctx.selectedCategories.push(cat);
					}
					// 重建 chips，保证 aria-pressed 视觉状态与 selectedCategories 同步
					renderChips();
					// keyword 模式下即时过滤，AI 模式由 Enter 统一触发；rAF 延迟列表渲染，点击不阻塞
					if (isKeywordMode(ctx)) ctx.scheduleRender(true);
				},
				{
					maxVisible: 6,
					expanded: catExpanded,
					onToggleExpand: () => {
						catExpanded = !catExpanded;
						renderChips();
					},
				}
			);
		};
		renderChips();
		// T4(#7): 暴露给插件回调，标签后台加载完成后触发重渲染
		ctx.refreshFacets = renderChips;
		// 作者行：多插件作者（作品数≥2）作为快捷筛选；keyword/ai 模式均可见，长尾单插件作者不进 facet。
		// 卡片作者名钻取与作者 facet 共用 authorFilter 状态。
		const authorRow = facetContainer.createDiv({ cls: "pt-facet-row" });
		ctx.authorRowEl = authorRow;
		authorRow.createSpan({ cls: "pt-facet-label", text: ctx.t("facet.author") });
		const authorChips = authorRow.createDiv({ cls: "pt-facet-chips" });
		ctx.authorFacetEl = authorChips;
		ctx.renderAuthorFacet();
		ctx.updateFacetVisibility();
		ctx.updateGuidance(); // 初始渲染模式引导（无查询时显示）

		// ── 安装筛选胶囊（已安装 / 已启动 / 已安装未启动），收进面板统一筛选入口 ──
		const installRow = advancedInner.createDiv({ cls: "pt-facet-row" });
		installRow.createSpan({ cls: "pt-facet-label", text: "安装" });
		const installFilters = installRow.createDiv({ cls: "pt-facet-chips" });
		const installDefs: [InstallFilter, string][] = [
			["all", "全部"],
			["installed", "已安装"],
			["enabled", "已启动"],
			["installedNotEnabled", "已安装未启动"],
		];
		const installTrackMap: Record<InstallFilter, string> = {
			all: "",
			installed: "filter:installed",
			enabled: "filter:enabled",
			installedNotEnabled: "filter:installedNotEnabled",
		};
		const installBtns = installDefs.map(([value, label]) => {
			const btn = installFilters.createEl("button", { cls: "pt-filter", text: label });
			btn.setAttribute("data-value", value);
			btn.setAttribute("aria-pressed", value === ctx.installFilter ? "true" : "false");
			btn.addEventListener("click", () => {
				ctx.installFilter = value;
				installBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
				const track = installTrackMap[value];
				if (track) ctx.track(track);
				ctx.scheduleRender(true);
			});
			return btn;
		});
		const updateInstallToggles = () => {
			installBtns.forEach((b) =>
				b.setAttribute("aria-pressed", b.getAttribute("data-value") === ctx.installFilter ? "true" : "false"));
		};

		// ── 收藏筛选胶囊（已收藏 / 未收藏），收进面板统一筛选入口 ──
		const favRow = advancedInner.createDiv({ cls: "pt-facet-row" });
		favRow.createSpan({ cls: "pt-facet-label", text: "收藏" });
		const favFilters = favRow.createDiv({ cls: "pt-facet-chips" });
		const favDefs: [FavoriteFilter, string][] = [
			["all", "全部"],
			["favorited", "已收藏"],
			["unfavorited", "未收藏"],
		];
		const favBtns = favDefs.map(([value, label]) => {
			const btn = favFilters.createEl("button", { cls: "pt-filter", text: label });
			btn.setAttribute("data-value", value);
			btn.setAttribute("aria-pressed", value === ctx.favoriteFilter ? "true" : "false");
			btn.addEventListener("click", () => {
				ctx.favoriteFilter = value;
				favBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
				// 收藏筛选为会话级（不持久化）：每次打开插件重置为「全部」，
				// 避免用户误以为默认筛选到「已收藏」（收藏集 favorites 仍持久化）
				if (value !== "all") ctx.track(`filter:${value}`);
				ctx.scheduleRender(true);
			});
			return btn;
		});
		const updateFavToggles = () => {
			favBtns.forEach((b) =>
				b.setAttribute("aria-pressed", b.getAttribute("data-value") === ctx.favoriteFilter ? "true" : "false"));
		};

		// 统一刷新入口：清空 / 模式切换 / 活跃 chips ✕ 等任意筛选状态变化后，
		// 由 updateFacetVisibility 钩子调用，保证三行胶囊选中态与状态始终一致。
		// 全量胶囊态同步。此前只同步了来源/安装/收藏三行，导致中文生态、系列、上线、更新
		// 这四个胶囊在「清除筛选」后视觉态不更新（看起来仍选中）。现在凡是新增胶囊，
		// 都必须在这里登记，否则它的选中态会与真实状态脱节。
		syncFilterChips = () => {
			updateSourceToggles();
			updateInstallToggles();
			updateFavToggles();
			updateEcoToggle();
			updateSeriesToggles();
			updateNewToggle();
			updateUpdToggle();
		};

	// ── 生态筛选（当前实现 = 中文生态；维度可扩展为其它生态） ──
	// 标题用通用词「生态」（维度标签），激活按钮用具体语义「中文生态」（用户看到的是「我在筛什么」）。
	const ecoRow = advancedInner.createDiv({ cls: "pt-facet-row" });
	ecoRow.createSpan({ cls: "pt-facet-label", text: "生态" });
	const ecoChips = ecoRow.createDiv({ cls: "pt-facet-chips" });
	const ecoToggle = ecoChips.createEl("button", { cls: "pt-filter pt-toggle-eco", text: "中文生态" });
	const updateEcoToggle = () => {
		const active = ctx.chineseEcoFilter === "eco";
		ecoToggle.setAttribute("aria-pressed", active ? "true" : "false");
		// 文案始终「中文生态」：激活态靠 aria-pressed 样式区分（点此按钮在「激活/取消」间切换，
		// 无意义变「全部」）。真正的「全部」由工具栏「重置」按钮一键处理，避免按钮身份切换带来的认知负担。
		ecoToggle.textContent = "中文生态";
	};
	updateEcoToggle();
	ecoToggle.addEventListener("click", () => {
		ctx.chineseEcoFilter = ctx.chineseEcoFilter === "eco" ? "all" : "eco";
		updateEcoToggle();
		ctx.track(ctx.chineseEcoFilter === "eco" ? "filter:eco" : "filter:eco_off");
		ctx.scheduleRender(true);
	});

	// ── 系列筛选（开发者自维护系列：「竹林中国系列」「羽鳞精选」；互斥 toggle） ──
	const seriesRow = advancedInner.createDiv({ cls: "pt-facet-row" });
	seriesRow.createSpan({ cls: "pt-facet-label", text: "系列" });
	const seriesChips = seriesRow.createDiv({ cls: "pt-facet-chips" });
	const bambooToggle = seriesChips.createEl("button", { cls: "pt-filter pt-toggle-series", text: "竹林中国系列" });
	const yulinToggle = seriesChips.createEl("button", { cls: "pt-filter pt-toggle-series", text: "羽鳞精选" });
	const updateSeriesToggles = () => {
		bambooToggle.setAttribute("aria-pressed", ctx.seriesFilter === "bamboo" ? "true" : "false");
		yulinToggle.setAttribute("aria-pressed", ctx.seriesFilter === "yulin" ? "true" : "false");
	};
	updateSeriesToggles();
	bambooToggle.addEventListener("click", () => {
		ctx.seriesFilter = ctx.seriesFilter === "bamboo" ? "all" : "bamboo";
		updateSeriesToggles();
		ctx.track(ctx.seriesFilter === "bamboo" ? "filter:series_bamboo" : "filter:series_bamboo_off");
		ctx.scheduleRender(true);
	});
	yulinToggle.addEventListener("click", () => {
		ctx.seriesFilter = ctx.seriesFilter === "yulin" ? "all" : "yulin";
		updateSeriesToggles();
		ctx.track(ctx.seriesFilter === "yulin" ? "filter:series_yulin" : "filter:series_yulin_off");
		ctx.scheduleRender(true);
	});

	// ── 新上线筛选（近 N 天首次见；null = 不过滤） ──
	const newRow = advancedInner.createDiv({ cls: "pt-facet-row" });
	newRow.createSpan({ cls: "pt-facet-label", text: "上线" });
	const newChip = newRow.createDiv({ cls: "pt-facet-chips" });
	// 「上线」过滤：无 "全部" 选项，默认不过滤；点窗口胶囊激活，再点同一胶囊取消
	// （NEW_WINDOWS / NEW_LABELS 已上移至 active-filters，与 chips 共用同一份口径）
	const newToggles = NEW_WINDOWS.map((_, i) =>
		newChip.createEl("button", { cls: "pt-filter pt-toggle-new", text: NEW_LABELS[i] })
	);
	const updateNewToggle = () => {
		newToggles.forEach((el, i) => {
			el.setAttribute("aria-pressed", ctx.newWithinDays === NEW_WINDOWS[i] ? "true" : "false");
		});
	};
	updateNewToggle();
	newToggles.forEach((el, i) => {
		el.addEventListener("click", () => {
			const val = NEW_WINDOWS[i];
			ctx.newWithinDays = ctx.newWithinDays === val ? null : val;
			ctx.settings.newWithinDays = ctx.newWithinDays;
			ctx.saveSettings();
			updateNewToggle();
			ctx.scheduleRender(true);
		});
	});

	// ── 更新时间筛选（近 N 天有更新 / 超过 N 天未更新；null = 不过滤） ──
	const updRow = advancedInner.createDiv({ cls: "pt-facet-row" });
	updRow.createSpan({ cls: "pt-facet-label", text: "更新" });
	const updChip = updRow.createDiv({ cls: "pt-facet-chips" });
	// 正向「近 N 天内有更新」与反向「超过 N 天未更新」两组；点胶囊激活，再点同一胶囊取消
	// （UPD_OPTIONS / updValue 已上移至 active-filters）
	const POSITIVE_COUNT = UPD_OPTIONS.filter((o) => o.dir === "within").length;
	const updToggles: HTMLElement[] = [];
	const updateUpdToggle = () => {
		updToggles.forEach((el, i) => {
			el.setAttribute("aria-pressed", ctx.updatedWithinDays === updValue(UPD_OPTIONS[i]) ? "true" : "false");
		});
	};
	UPD_OPTIONS.forEach((o, i) => {
		if (i === POSITIVE_COUNT) updChip.createSpan({ cls: "pt-facet-sep", text: "·" });
		// pt-toggle-upd：同上，供 chips 清除时复位胶囊态
		const btn = updChip.createEl("button", { cls: "pt-filter pt-toggle-upd", text: o.label });
		updToggles.push(btn);
		btn.addEventListener("click", () => {
			const val = updValue(o);
			ctx.updatedWithinDays = ctx.updatedWithinDays === val ? null : val;
			ctx.settings.updatedWithinDays = ctx.updatedWithinDays;
			ctx.saveSettings();
			updateUpdToggle();
			ctx.scheduleRender(true);
		});
	});
	updateUpdToggle();



		// 重置筛选：移至标题行右侧（与「筛选与统计」同行右端对齐）
		const resetBtn = advancedHeading.createEl("button", {
			cls: "pt-toolbar-reset pt-toolbar-reset--inline",
			text: ctx.t("filter.reset"),
			attr: { "aria-label": "重置所有筛选条件" },
		});
		resetBtn.addEventListener("click", () => {
			// 单一入口：由 active-filters 描述符驱动，自动覆盖全部维度。
			// 此前这里手工逐项赋值，结果漏掉 装过 / 已弃用 / 踩坑原因 / 官方推荐 四个维度，
			// 且每个维度各自调一次 update*Toggle + 一次 updateFacetVisibility + 一次 scheduleRender。
			clearAllFilters(ctx);
			// 分类 chips 与作者 facet 的选中态由 active-filters 的 clear() 内部各自刷新；
			// 这里再显式刷一次分类 chips，确保空列表时也能复位。
			renderChips();
		});

		// 折叠交互
		toggleBtn.addEventListener("click", () => {
			const open = advanced.classList.toggle("pt-open");
			ctx.advancedOpen = open;
			ctx.renderFeaturedSection();
			toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
			toggleBtn.setAttribute(
				"aria-label",
				open ? "收起筛选与统计" : "展开筛选与统计"
			);
			// 丝滑优化：展开/收起时面板高度在 180ms 内连续变化，若下方列表视口的
			// ResizeObserver 每帧重测虚拟滚动（measureLayout+fillVisibleWindow）会卡顿。
			// 动画期间抑制重测，结束后补一次即可。
			advanced.classList.add("pt-animating");
			state.suppressResizeMeasure = true;
			window.clearTimeout(state.advancedAnimTimer);
			state.advancedAnimTimer = window.setTimeout(() => {
				state.suppressResizeMeasure = false;
				advanced.classList.remove("pt-animating");
				// 同 ResizeObserver：先无条件重测列数/行高，再走 updateWindow 重建可见窗口，
				// 否则展开/收起改变了列表区高度后，新露出的行拿不到卡片（尾部留白）。
				ctx.measureLayout();
				ctx.updateWindow();
				// 展开后强制重新对齐标签列（面板折叠时 offsetWidth 可能为 0，展开后才有真实宽度）
				if (open) window.requestAnimationFrame(() => alignFacetLabels(ctx.contentEl));
			}, 200); // 略大于 --pt-duration-normal(180ms)，确保动画收尾后再测
		});
	return { searchInput };
}
