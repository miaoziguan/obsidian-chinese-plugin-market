/**
 * 中文区插件市场 / Chinese Plugin Market — 插件入口（Plugin 子类）
 *
 * 负责 onload/onunload、命令与图标注册，以及各类数据的加载与持久化
 * （离线词典 / 分类索引 / 推荐清单 / stats 缓存 / 向量索引）。
 * 视图本身由 translator-view.ts 的 ChinesePluginMarketView 承载。
 */

import { Plugin, Notice, Menu, TFile, Platform, normalizePath, type App } from "obsidian";

/** Obsidian App 在 types 中未暴露、但运行时存在的辅助方法 */
interface AppWithDefaultApp extends App {
	openWithDefaultApp(path: string): void;
}

/** 模块级 i18n 帮助函数（各方法内也可局部 const t = makeT()） */
const t = makeT();
/** 设置页翻译新增译文后回写独立缓存文件的防抖间隔（合并一波批量翻译为一次落盘） */
const SETTINGS_TRANSLATE_CACHE_PERSIST_MS = 1500;
/**
 * 旧版内联在 data.json 的译名/缓存字段（早已迁到独立文件 translator-cache.json）。
 * 必须从 data 与 settings 两侧都剔除、并在每次写盘时兜底删除：
 * 否则 settings 里的副本会被 Object.assign 写回 data.json，让 1.4MB 死数据反复落盘。
 */
const LEGACY_INLINE_DATA_KEYS = [
	"_translatorCache", "_translatorAiDict", "_translatorTMQueue",
	"_translatorTMApproved", "_translatorPluginInsights", "_translatorCompareInsights",
	"_translatorCoverageSnapshots", "_myMemoryBlockedDate", "_seenPluginIds",
	"_lastListFetchAt", "_pluginListCache",
	"_translatorUserDict", "_translatorFeedback",
] as const;
import { DirectInstallModal, type BetaKind, type BetaPluginEntry, type InstalledInfo } from "@app/direct-install";
import { updateAllBetaPlugins, updateBetaEntry } from "@app/beta-updater";
import { logger } from "@shared/logger";
import { requestIdle } from "@shared/platform";
import { Translator, type PluginInfo, type TranslateResult, type DictEntry } from "@domain/catalog/translator";
import { SettingsTranslator } from "@translation/settings/settings-translator";
import { type PluginStat } from "@domain/catalog/stats";
import { PluginStorage, CREDENTIAL_KEYS, type PluginCredentials } from "@data/storage/plugin-storage";
import { setHttpClient, getHttpClient } from "@data/net/http-port";
import { createDataSourceClient, setDataSourceClient, type DataSourceClient } from "@data/net/data-source-client";
import { migrateMirrorSource } from "@data/net/data-source";
import { setPlatformCapability } from "@translation/platform/macos-shortcuts";
import type { NoteStoragePort } from "@translation/memory/note-port";
import {
	ObsidianHttpClient,
	ObsidianStoragePort,
	ObsidianNoteStorage,
	obsidianPlatformCapability,
} from "@app/obsidian-adapters";
import { makeT, pickLang } from "@shared/i18n";
import { setScrollDebug } from "@ui/view/view-render";
import { TranslatorSettingTab } from "@app/settings-tab";
import { debounce, mapWithConcurrency, contentHash, isAISearchUsable } from "@shared/utils";
import { LocalEmbeddingProvider, buildVectorIndex, DEFAULT_LOCAL_MODEL, normalizeRemoteHost, embeddingIndexKey, type EmbeddingProvider, type IndexPlugin } from "@semantic/embedding";
import { setWorkerSourceLoader, setModelProgressReporter, setWorkerFetchBridge, isWorkerFetchBridgeInstalled, reportModelProgress, disposeAllShared } from "@semantic/workers/worker-backend";
import { createModelDownloadBridge } from "@semantic/model-download-bridge";
import { runScrollLayoutDiagnostic, runCheckUpdates } from "./commands/plugin-diagnostics";
import { loadSettingsDataSafely, armTmApprovedSafetyValve } from "./startup-guards";
import { ChinesePluginMarketView, ChinesePluginMarketSettings, DEFAULT_SETTINGS, getDefaultSettings, type PluginProfile } from "@ui/view/translator-view";
import { refreshOutdated } from "@ui/view/view-data";
import { VIEW_TYPE } from "@shared/constants";
import { writeTMNote, removeTMNote, TM_FOLDER, parseTMNote, type TMEntry } from "@translation/memory/translation-memory";
import { SqliteVectorStore, initSqlJsStatic, type PersistAdapter } from "@semantic/vec-store";
import { applyProfileByIds, applyEnabledProfile } from "@data/platform/plugin-installer";
import type { TrendSnapshot } from "@domain/recommend/trending";
import {
	mergeInstallDiff,
	estimateInstallTimes,
	type InstallHistoryFile,
} from "@domain/journal/install-history";
import { parseJournalNote, renderJournalNote, type JournalEntry } from "@domain/journal/journal-entry";
import { computeJournalStats, buildVerdictIndex, type JournalStats } from "@domain/journal/journal-stats";
import { JournalView, JOURNAL_VIEW_TYPE } from "@ui/view/journal-view";
import { DepGraph } from "@domain/deps/graph";
import type { DrawerHostPlugin } from "@ui/components/detail-drawer";
import { SettingsIntegrationController } from "@app/settings-integration/settings-integration-controller";
import type { ManageStorePort } from "@ui/settings/manage-store";
import type { CssStorePort } from "@ui/settings/snippet-manage-store";
import type { GroupManageType, GroupManageStore } from "@ui/settings/group-manage-store";
import { GroupManagementModal } from "@ui/settings/group-management-modal";
import { normalizeManageSettings } from "@domain/manage/group";
import { setMeta } from "@domain/manage/plugin-meta";
import { asAppInternals } from "@data/platform/obsidian-internals";
import {
	listSnippets,
	refreshSnippets,
	setSnippetEnabled,
	renameSnippet,
	openSnippetInDefaultApp,
	isSnippetEnabled,
	writeSnippet,
	deleteSnippet,
	isValidSnippetBaseName,
} from "@data/platform/snippet";
import { SnippetRenameModal } from "@ui/settings/snippet-rename-modal";
/** Translator.loadData 的入参结构（避免导入未导出的内部类型） */
type LoadDataRaw = NonNullable<Parameters<Translator["loadData"]>[0]>;
/** Translator.setPluginTags 的入参结构 */
type PluginTagMap = NonNullable<Parameters<Translator["setPluginTags"]>[0]>;
export default class ChinesePluginMarketPlugin extends Plugin {
	settings: ChinesePluginMarketSettings = getDefaultSettings();
	translator: Translator = new Translator();
	/** 自适应数据源客户端：直连优先、受限时降级并记忆可用加速通道 */
	dataSourceClient: DataSourceClient = createDataSourceClient({ initialState: { mode: "auto" } });
	/** 设置页即时机翻钩子（按需创建，启用时挂载全局原型补丁） */
	settingsTranslator: SettingsTranslator | null = null;
	/** 落盘 stats 缓存（onload 时恢复，供视图首屏合并，产品改进 #1 #6） */
	cachedStats: Map<string, PluginStat> | null = null;
	/** 趋势采样历史（onload 时恢复，视图的 TrendingEngine 从此水合；跨会话才有真实增速） */
	cachedTrendingHistory: Record<string, TrendSnapshot[]> | null = null;
	/** 评测台账：曾安装过的插件 id 集合（含已卸载），供卡片「装过」徽标与列表筛选 */
	journalTriedIds: Set<string> = new Set();
	/** 安装历史索引内存缓存（recordInstallDiff 维护 / onload 预载），供抽屉事实区同步读取 */
	journalHistory: InstallHistoryFile | null = null;
	/** 用户评测为 abandoned 的插件 id 集合（saveJournalEntry 增量维护 / onload 后台种子） */
	journalAbandonedIds: Set<string> = new Set();
	/** 已写评测笔记的插件 id 集合（供卡片「评测」图标高亮；由 refreshJournalStats 扫描填充，零额外 IO） */
	journalEntryIds: Set<string> = new Set();
	private journalStatsRevision = 0;
	/** 全局评测统计（弃用率 / 踩坑 Top 等，onload 后台扫描聚合，供「踩坑洞察」面板） */
	journalStats: JournalStats | null = null;
	/** 弃用原因 → 插件 id 集合索引（来自评测笔记 verdict，供踩坑 Top 点击联动筛选） */
	journalVerdictIds: Map<string, Set<string>> = new Map();
	/** 设置页增强控制器（增强原生「设置 → 社区插件」页）；未启用或不支持时为 null */
	settingsIntegration: SettingsIntegrationController | null = null;
	/** 启动时 app.setting 尚未创建的重试定时器（设置面板首次打开后才有） */
	private _settingsIntegrationRetryTimer: number | null = null;
	private _settingsIntegrationRetryTicks = 0;
	/** 插件依赖数据集（plugin-deps.json）；未加载 / 加载失败为 null，依赖相关 UI 整体不渲染 */
	pluginDeps: DepGraph | null = null;
	/** 已注册的「切换插件」命令 id（插件增删后整体刷新） */
	private pluginToggleCommandIds: string[] = [];
	/** 已注册的「切换 CSS 片段」命令 id（片段增删后整体刷新） */
	private cssToggleCommandIds: string[] = [];

	/**
	 * 读当前「已安装 / 已启用」id 快照（与视图的 snapshotInstalled 同源：app.plugins 内存态）。
	 * 供台账写入时使用——mergeInstallDiff 需要完整快照来判断「跨会话卸载」，
	 * 传入不完整的集合会把其它已记录插件误标为已卸载。
	 */
	private installedSnapshot(): { installed: Set<string>; enabled: Set<string>; nameOf: (id: string) => string } {
		const plugins = asAppInternals(this.app).plugins;
		const manifests = plugins?.manifests ?? {};
		const installed = new Set(Object.keys(manifests));
		const ep = plugins?.enabledPlugins;
		const enabled =
			ep && typeof (ep as Set<string>).forEach === "function"
				? new Set(ep as Set<string>)
				: new Set<string>();
		return {
			installed,
			enabled,
			nameOf: (id: string) => {
				const name = manifests[id]?.name;
				return typeof name === "string" && name.trim() ? name.trim() : id;
			},
		};
	}

	/**
	 * 记录一次安装/卸载 diff 到历史索引（评测台账）。fire-and-forget：失败只 warn，
	 * 绝不影响首屏与已安装徽标刷新（installed-watch 在主路径上同步调用，必须零风险）。
	 *
	 * @param installedIds/enabledIds 省略时自行取内存快照（调用方无需手拼，避免传半套集合）
	 * @param stamps 新增记录的时间来源（回填场景用文件系统时间；传入即标 estimated）
	 */
	async recordInstallDiff(
		added: Set<string>,
		removed: Set<string>,
		installedIds?: Set<string>,
		enabledIds?: Set<string>,
		stamps?: Record<string, { firstInstalled?: number; lastInstalled?: number }>,
	): Promise<void> {
		try {
			const snap = this.installedSnapshot();
			// 优先用内存中已加载的历史为基（避免每次读盘造成的异步 RMW 竞态丢写）；
			// 内存未就绪时再读盘（首屏前、onload 预载尚未完成的极小窗口）。
			const base = this.journalHistory ?? (await this.storage.loadInstallHistory());
			const entries = mergeInstallDiff(base.entries, {
				added,
				removed,
				installedIds: installedIds ?? snap.installed,
				enabledIds: enabledIds ?? snap.enabled,
				nameOf: snap.nameOf,
				now: Date.now(),
				stamps,
			});
			base.entries = entries;
			await this.storage.saveInstallHistory(base);
			this.journalHistory = base; // 缓存到内存，供 getInstallFacts 同步读取
			this.journalTriedIds = new Set(Object.keys(entries));
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 记录安装历史失败：", e);
		}
		// 插件增删后同步「切换插件」命令列表（仅在有安装/卸载 diff 时触发，频率极低）
		this.refreshPluginToggleCommands();
	}

	/**
	 * 台账历史回填（启动时 + 打开「我的插件足迹」前各跑一次，幂等）。
	 *
	 * 背景：安装历史原先只由 installed-watch 的目录 diff 产生，于是「本插件自己发起的
	 * 安装」几乎都记不上——安装流程在写盘后立刻 snapshotInstalled()，等 fs.watch 的
	 * debounce（500ms）触发时基线里已经有该 id，diff 恒为空（直链安装更是完全不走视图，
	 * 连监听都没起）。结果是足迹表里这些插件的「首次安装 / 最近动态」永远是「—」。
	 *
	 * 修复分两层：写路径已改为在动作发生处直接记账（见 ViewContext.recordJournalChange）；
	 * 本方法负责**补齐已经装上、但从来没有记录**的插件，时间取文件系统推断值（标 ≈ 估算）。
	 */
	async backfillInstallHistory(): Promise<void> {
		try {
			const { installed, enabled } = this.installedSnapshot();
			// manifests 尚未加载完（快照为空）时不做任何事：否则第三轮「跨会话卸载」判定
			// 会把历史里所有仍安装的插件误标成已卸载。
			if (installed.size === 0) return;

			const base = this.journalHistory ?? (await this.storage.loadInstallHistory());
			this.journalHistory = base;
			const missing = [...installed].filter((id) => !base.entries[id]);
			// 已经全部有记录：仍然走一次 merge，用来补写「Obsidian 关闭期间被卸载」的 uninstalled
			const stamps: Record<string, { firstInstalled?: number; lastInstalled?: number }> = {};
			for (const id of missing) stamps[id] = await this.estimateTimesFromDisk(id);
			if (missing.length === 0 && !this.hasStaleInstalledRecord(base, installed)) return;

			await this.recordInstallDiff(new Set(missing), new Set(), installed, enabled, stamps);
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 回填安装历史失败：", e);
		}
	}

	/** 历史里是否存在「记着仍安装、实际已不在」的条目（跨会话卸载，需要补写卸载时间） */
	private hasStaleInstalledRecord(base: InstallHistoryFile, installed: Set<string>): boolean {
		return Object.entries(base.entries).some(
			([id, r]) => r.currentlyInstalled && !installed.has(id),
		);
	}

	/** 从插件目录 / manifest.json 的文件时间推断安装时间（取不到返回空对象，仍标估算） */
	private async estimateTimesFromDisk(
		id: string,
	): Promise<{ firstInstalled?: number; lastInstalled?: number }> {
		try {
			const ad = this.app.vault.adapter as unknown as {
				stat?: (path: string) => Promise<{ ctime?: number; mtime?: number }>;
			};
			if (typeof ad.stat !== "function") return {};
			const dir = `${this.app.vault.configDir}/plugins/${id}`;
			const dirStat = await ad.stat(dir).catch(() => null);
			const manStat = await ad.stat(`${dir}/manifest.json`).catch(() => null);
			return estimateInstallTimes(dirStat?.ctime, manStat?.mtime, Date.now());
		} catch {
			return {};
		}
	}

	/** 评测台账是否启用（默认开启；预留开关位供后续设置页接入） */
	journalEnabled(): boolean {
		return true;
	}

	getJournalUnreadCount = (): number => {
		const seen = new Set(this.settings?.journalSeenIds ?? []);
		return [...this.journalEntryIds].filter((id) => !seen.has(id)).length;
	};

	private markJournalRead(ids: string[]): void {
		const seen = new Set(this.settings.journalSeenIds ?? []);
		const unread = ids.filter((id) => !seen.has(id));
		if (unread.length === 0) return;
		this.settings.journalSeenIds = [...seen, ...unread];
		void this.saveSettings();
		this.refreshJournalBadges();
	}

	private refreshJournalBadges(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof ChinesePluginMarketView) view.refreshJournalBadge?.();
		}
	}

	/** 评测笔记目录：默认 .obsidian 私有目录下的 reviews/，设置可切 vault 路径 */
	private journalFolder(): string {
		const v = this.settings.reviewFolder?.trim();
		if (v) return normalizePath(v);
		return `.obsidian/plugins/${this.manifest.id}/reviews`;
	}

	/** 供设置面板展示的评测笔记默认落点（公开只读） */
	getDefaultReviewFolder(): string {
		return `.obsidian/plugins/${this.manifest.id}/reviews`;
	}

	/** 读取某插件的评测笔记（无则 null；容错：坏笔记返回 null 不影响抽屉打开） */
	async loadJournalEntry(id: string): Promise<JournalEntry | null> {
		try {
			const path = `${this.journalFolder()}/${id}.md`;
			if (!(await this.noteStorage.exists(path))) return null;
			return parseJournalNote(await this.noteStorage.readNote(path));
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 读取评测笔记失败：", e);
			return null;
		}
	}

	/**
	 * 保存评测笔记（首次自动建目录）。
	 * 必须 await exists + createFolder：adapter 后端不会自动建目录
	 * （v2.48.0 的 ENOENT 事故即源于此处漏 await，新功能务必复用已修逻辑）。
	 */
	async saveJournalEntry(e: JournalEntry): Promise<void> {
		// 保存开始即让旧扫描失效，避免旧目录快照把刚新增的评测和徽标覆盖回去。
		this.journalStatsRevision++;
		// 无实质内容（未选状态/评分/弃用原因，且备注为空）视为「未评测」：
		// 删除目录里可能残留的 .md（用户清空了之前的评测），维护高亮集合后直接返回，不落盘。
		const hasContent = !!(
			e.status ||
			e.rating ||
			(e.verdict && e.verdict.length) ||
			(e.note && e.note.trim())
		);
		if (!hasContent) {
			try {
				const dir = this.journalFolder();
				const p = `${dir}/${e.id}.md`;
				if (await this.noteStorage.exists(p)) {
					await this.noteStorage.deleteNote(p);
				}
			} catch {
				// 忽略删除失败（笔记本就不存在时 exists 即返回 false）
			}
			this.journalEntryIds.delete(e.id);
			this.refreshJournalBadges();
			this.journalAbandonedIds.delete(e.id);
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
				const view = leaf.view;
				if (view instanceof ChinesePluginMarketView) {
					view.refreshCardState(e.id);
				}
			}
			void this.refreshJournalStats();
			return;
		}
		try {
			const dir = this.journalFolder();
			if (!(await this.noteStorage.exists(dir))) {
				await this.noteStorage.createFolder(dir);
			}
			await this.noteStorage.writeNote(`${dir}/${e.id}.md`, renderJournalNote(e));
			// 增量维护「已弃用」集合（零额外 IO：本就在写盘）
			if (e.status === "abandoned") this.journalAbandonedIds.add(e.id);
			else this.journalAbandonedIds.delete(e.id);
			// 增量维护「已写评测」集合：避免后续 refreshJournalStats 走 adapter.list
			// 时被 .obsidian/ 路径下的缓存滞后漏掉新文件，导致刚写的评测图标不变色。
			this.journalEntryIds.add(e.id);
			if (this.settings?.journalSeenIds?.includes(e.id)) {
				this.settings.journalSeenIds = this.settings.journalSeenIds.filter((id) => id !== e.id);
				void this.saveSettings();
			}
			this.refreshJournalBadges();
			// 立即对已打开视图的目标卡片刷新评测高亮（单卡局部刷新，不依赖
			// refreshJournalStats 的异步全量重扫，用户保存瞬间即可看到图标变金）
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
				const view = leaf.view;
				if (view instanceof ChinesePluginMarketView) {
					view.refreshCardState(e.id);
				}
			}
		} catch (err: unknown) {
			logger.warn("[Chinese Plugin Market] 保存评测笔记失败：", err);
		}
		// 写盘成功后刷新全局统计（弃用率/踩坑 Top 面板随之更新；fire-and-forget）
		void this.refreshJournalStats();
	}

	/** 后台刷新全局评测统计 + 已弃用集合：扫描笔记目录，聚合「踩坑洞察」数据后通知视图重渲染 */
	private async refreshJournalStats(): Promise<void> {
		const revision = ++this.journalStatsRevision;
		try {
			const dir = this.journalFolder();
			const files = await this.noteStorage.listMarkdown(dir);
			const ids = new Set<string>();
			const entries: JournalEntry[] = [];
			for (const path of files) {
				const text = await this.noteStorage.readNote(path);
				const entry = parseJournalNote(text);
				if (!entry) continue;
				if (entry.status === "abandoned") ids.add(entry.id);
				entries.push(entry);
			}
			if (revision !== this.journalStatsRevision) return;
			this.journalAbandonedIds = ids;
			// 已写「有效」评测笔记的 id 集合：仅采纳 parseJournalNote 成功解析的 entry.id，
			// 避免评测目录里残留的 .md（空文件 / 损坏笔记 / 用户别处放进来的笔记等）文件名
			// 误命中 plugin id 导致卡片莫名高亮。
			this.journalEntryIds = new Set(entries.map((e) => e.id));
			this.refreshJournalBadges();
			this.journalStats = computeJournalStats(entries);
			this.journalVerdictIds = buildVerdictIndex(entries);
			// 注入已打开视图并触发重渲染（视图未创建时其 onOpen 会自然读到集合/统计）
			for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
				const view = leaf.view;
				if (view instanceof ChinesePluginMarketView) {
					// 重跑管线：评测/装过维度（verdict/tried 筛选）依赖这些集合
					view.renderPluginList(false);
				}
			}
		} catch {
			// 目录不存在或无笔记：静默降级（集合/统计保持空）
		}
	}

	/** 同步返回某插件的自动记录事实（供抽屉只读展示）；缓存未就绪时为 undefined */
	getInstallFacts(id: string): {
		firstInstalled?: number;
		lastInstalled?: number;
		uninstalled?: number | null;
		installCount?: number;
	} | undefined {
		const rec = this.journalHistory?.entries[id];
		if (!rec) return undefined;
		return {
			firstInstalled: rec.firstInstalled,
			lastInstalled: rec.lastInstalled,
			uninstalled: rec.uninstalled,
			installCount: rec.installCount,
		};
	}
	/** 左侧栏 ribbon 图标元素（用于更新提醒红点标记） */
	ribbonEl: HTMLElement | null = null;
	/** 当前打开的侧栏聚合菜单（再次点击图标时收起而非重开） */
	private ribbonMenu: Menu | null = null;
	/** 按下图标时菜单是否仍开着（Obsidian 会在按下时先关菜单，click 再触发本回调） */
	private ribbonClickWhileOpen = false;
	/** 中文生态插件 id 集合（plugin-chinese-ecosystem.json，人工精修清单；算法判定在 chinese-ecosystem.ts） */
	chineseEcoSet: Set<string> = new Set();
	/** 竹林中国系列插件 id 集合（plugin-bamboo-series.json，开发者自维护清单） */
	bambooSeriesSet: Set<string> = new Set();
	/** 羽鳞精选插件 id 集合（plugin-yulin-picks.json，开发者自维护清单） */
	yulinPicksSet: Set<string> = new Set();
	/** SQLite 向量库（P3+：真 SQLite，sql.js/WASM）。null 表示未初始化（sql-wasm 缺失或加载失败）。 */
	private vectorStore: SqliteVectorStore | null = null;
	/** SQLite 初始化失败记忆：true 后本会话不再重试（Obsidian 沙箱可能无法加载 sql.js，避免反复报错刷屏）。 */
	private vectorStoreInitFailed = false;
	/** 本地向量索引后台预建状态（A+B：设置页手动预建 / 数据就绪后自动预建共用） */
	localIndexState: {
		status: "idle" | "building" | "done" | "error";
		progress: number;
		total: number;
		message?: string;
		error?: string;
	} = { status: "idle", progress: 0, total: 0 };
	/**
	 * 本地模型下载/加载状态（与 localIndexState 互补：后者是「向量索引构建」进度，
	 * 本字段是「首次下载量化模型权重」进度）。首次本地语义搜索触发 worker 加载模型时，
	 * worker 经 setModelProgressReporter 把下载进度写入此处，供搜索视图/设置页轮询展示
	 * 与设置页同款的 <progress> 进度条 + 百分比。模型已就绪后维持 ready，刷新/重启后置 idle。
	 */
	localModelState: {
		status: "idle" | "downloading" | "ready" | "error";
		loaded: number;
		total: number;
		error?: string;
	} = { status: "idle", loaded: 0, total: 0 };
	/** 当前构建的 Promise（并发去重用：让多次调用共享同一次构建，而非直接 return） */
	private buildLocalIndexPromise: Promise<void> | null = null;
	/** 串行化 SQLite 索引保存，避免搜索保存、后台 checkpoint、卸载保存互相覆盖。 */
	private vectorIndexSaveTail: Promise<void> = Promise.resolve();
	/** 插件卸载时请求后台构建在当前批次后停止，避免旧实例继续跑索引。 */
	private localIndexUnloadRequested = false;
	/** 分类与持久化索引的启动加载顺序，避免后台构建读到半初始化状态。 */
	private vectorIndexLoadPromise: Promise<void> | null = null;
	private pluginTagsLoadPromise: Promise<void> | null = null;
	/** 已「见过」的插件 id 集合（产品改进 #16，跨会话落盘，增量提示在重启后仍准确） */
	seenPluginIds: Set<string> = new Set();
	/** 插件 id → 首次见时间戳（ms）；0 表示基线旧插件（不报新）。用于卡片「新」标记窗口判断（对齐竞品 newness.ts） */
	firstSeenMap: Map<string, number> = new Map();
	/** 上次落盘 translator-cache 的内容指纹（PERF-5：相同内容跳过全量序列化+写盘） */
	private _lastTranslatorFingerprint = "";
	/**
	 * TM 回灌就绪信号：scanVaultTM 把 vault 翻译记忆笔记灌入 tmApproved 后 resolve。
	 * 视图首屏 mergeOffline 必须 await 它，否则会在回灌完成前用「空 tmApproved」兜底，
	 * 导致命中不到已采纳译名（表现为「卡片没加载库里的翻译数据」）。
	 */
	tmApprovedReady: Promise<void> = new Promise((resolve) => {
		this._resolveTmApprovedReady = resolve;
	});
	// 注意：不能写成 `_resolveTmApprovedReady: () => void = () => {}` —— 类字段按声明顺序初始化，
	// 该默认赋值会在 tmApprovedReady 的 executor 之后执行，把上面捕获的真正 resolve 覆盖成 no-op，
	// 导致 tmApprovedReady 永远不被 resolve（首屏视图只能等 15s 安全阀兜底）。
	private _resolveTmApprovedReady!: () => void;
	/** TM 回灌实时进度（供加载页展示）。 */
	tmProgress: DrawerHostPlugin["tmProgress"] = null;
	/** 官方推荐插件 id 集合（由 plugin-recommend.json 加载，推荐 feature） */
	recommendedIds: Set<string> = new Set();
	/** 独立缓存文件存储层（stats / trending / 插件列表），见 plugin-storage.ts */
	storage!: PluginStorage;
	/** TM 笔记存储端口（Obsidian Vault 适配器），供 writeTMNote / removeTMNote 注入 */
	private noteStorage!: NoteStoragePort;
	/** 官方推荐区标题（由 plugin-recommend.json 的 title 字段提供，缺省回退 i18n） */
	recommendedTitle: string = "官方推荐";
	/**
	 * 持久化权威对象：onload 时一次性加载，之后所有保存（settings / translator）
	 * 直接 mutate 各自字段后整体写盘，不再每次保存都整读 data.json。
	 * 这样 settings 与 translator 数据共存同一文件也无需反复 read+merge，并消除
	 * 两个独立防抖 saver 间的「后写覆盖先写」竞态。
	 */
	private _data: Record<string, unknown> = {};
	/** 上次成功拉取社区插件列表的时间戳（ms），持久化以跨会话 TTL 判断。
	 * 之前是视图内存字段，重启归零导致 isListStale(0,now,6h) 恒真 → 每次启动都重拉+重译。 */
	lastListFetchAt = 0;
	/** 插件 id→分类映射缓存，避免每次过滤全量重建 */
	pluginTagMap: Map<string, string> = new Map();
	/**
	 * 内置兜底推荐清单：随包编译进 main.js，保证即使 plugin-recommend.json
	 * 因权限/路径等问题读取失败，首页「官方推荐」区依然可用（种子为羽鳞君插件）。
	 */
	static readonly FALLBACK_RECOMMENDED_IDS: string[] = [
		"bamboo-immortals",
	];
	static readonly FALLBACK_RECOMMENDED_TITLE = "羽鳞君代表作";
	/** 官方推荐插件 id 集合（供视图打标与过滤） */
	getRecommendedIds(): Set<string> {
		return this.recommendedIds;
	}

	/** 读插件列表缓存（委托 PluginStorage，传入主 data.json 用于旧版迁移回退） */
	loadPluginListCache(): Promise<unknown[] | null> {
		return this.storage.loadPluginListCache(this._data);
	}

	/** 更新插件 id→分类映射缓存（从 translator.pluginTags 提取） */
	buildPluginTagMap(): void {
		this.pluginTagMap.clear();
		for (const [id, tag] of Object.entries(this.translator.getAllPluginTags())) {
			if (tag?.category) this.pluginTagMap.set(id, tag.category);
		}
	}

	/**
	 * 分类标签后台加载完成后的回调（由视图注册）。
	 * 标签数据可能晚于首屏 facet 渲染就绪，完成后通知视图刷新分类 chips，避免残留空态（T4/#7）。
	 */
	onPluginTagsLoaded: (() => void) | null = null;

	async onload() {
		// 依赖倒置装配点：把 Obsidian 具体 API 适配成端口实现注入下层。
		// 必须在任何下层逻辑（网络 / 缓存 / TM / 平台判断）执行之前完成，
		// 否则未注入的 HttpClient 会显式抛错。
		setHttpClient(new ObsidianHttpClient());
		setPlatformCapability(obsidianPlatformCapability());
		this.noteStorage = new ObsidianNoteStorage(this.app);
		// PERF-3：注入 worker 源码加载器——运行时按需从插件目录读 embedding-worker.bundle.js
		// 独立文件（不再构建期内联进 main.js），首次本地语义搜索时才付出读取成本。
		const workerBundlePath = `.obsidian/plugins/${this.manifest.id}/embedding-worker.bundle.js`;
		setWorkerSourceLoader(() => this.app.vault.adapter.read(workerBundlePath));
		// 模型下载桥接：worker 内跨域 fetch 受浏览器 CORS 约束（hf-mirror 等镜像在
		// app:// origin 下 CORS 失败 → 本地语义静默降级关键词路）。委托主线程用
		// requestUrl（Electron net 层，无 CORS 约束）代发，字节回传 worker 组装 Response。
		// 大文件走 Range 分块（8MB/块）：requestUrl 整包对百 MB 级响应无进度、有挂死/
		// 上限风险（2026-09-16 实测 118MB 整包长时间不到齐）；分块后每块即时上报真实
		// 百分比，单块失败整单报错由 worker 回退原生 fetch 兜底。
		setWorkerFetchBridge(
			createModelDownloadBridge({
				request: (o) => getHttpClient().request(o),
				normalizeHost: normalizeRemoteHost,
				getPreferredHost: () => this.settings.embeddingRemoteHost,
				reportProgress: reportModelProgress,
				getCache: () => this.bridgeSourceCache,
				setCache: (c) => {
					this.bridgeSourceCache = c;
				},
				logger,
				officialHost: "https://huggingface.co/",
			}),
		);
		// 本地模型下载进度上报：首次本地语义搜索/设置页预建触发 worker 下载量化模型时，
		// 把进度归约写入 localModelState，供搜索视图轮询展示与设置页同款的进度条 + 百分比。
		setModelProgressReporter((p) => {
			if (p.status === "downloading") {
				this.localModelState = {
					status: "downloading",
					loaded: p.loaded ?? 0,
					total: p.total ?? 0,
				};
			} else if (p.status === "ready") {
				this.localModelState = { status: "ready", loaded: 0, total: 0 };
			} else if (p.status === "error") {
				this.localModelState = { status: "error", loaded: 0, total: 0, error: p.error };
			}
		});

		// 防御：data.json 若因中断写盘而损坏（存在但 JSON 解析失败），
		// Obsidian 的 loadData() 会从 JSON.parse 直接抛出，导致整个 onload 中止、
		// 插件彻底无法加载。此处兜底为空白状态，保证插件始终能启动（数据可重建）。
		const loaded = await loadSettingsDataSafely({
			load: () => this.loadData(),
			warn: (message, error) => logger.warn(message, error),
		});
		this._data = loaded;
		const allData = this._data;
		// 独立缓存存储层（stats / trending / 插件列表），先行初始化以供后续加载使用
		this.storage = new PluginStorage(new ObsidianStoragePort(this.app), this.manifest.id);
		// 评测台账：加载安装历史索引到内存（供抽屉事实区同步读取；失败不阻断启动）
		void this.storage.loadInstallHistory()
			.then((f) => {
				this.journalHistory = f;
				this.journalTriedIds = new Set(Object.keys(f.entries));
				// 预载完成：通知已开视图重渲染，使「装过」筛选/徽标即时生效
				this.refreshOpenViews();
			})
			.catch(() => {});
		await this.loadSettings(allData);
		await this.loadTranslatorData(allData);

		// 注意：不再清理非 online 缓存。原「内存缓存治理」假设懒翻译/单卡按钮会在会话内
		// 自动重算 bulk/custom/tm 等非 online 译文并重新写回 cache；但这些入口均已废弃，
		// 清理后无人补回 → 大量插件重启后变回英文原文。
		// 现在保留全部落盘缓存（含 bulk/custom/tm/ai），mergeOffline 直接使用。

		// 启动双向回灌 + 向量索引 + 缓存恢复等重 IO 工作整体后移至 onLayoutReady：
		// scanVaultTM 仅遍历 TM 文件夹子树（不枚举全 vault）+ 读快照，含最长 2000ms 的
		// waitMetadataResolved 超时；loadVectorIndex 初始化 sql.js WASM 并读出数千条向量；
		// stats/trending 读盘恢复，
		// 若串行阻塞在 onload 里会拖慢整个 Obsidian 启动并连累后续插件。
		// 注册视图/命令/ribbon/设置面板不依赖它们，故先同步完成，再在布局就绪后异步补完。
		// 内部顺序（TM → 剔除遮蔽缓存 → 向量 → 预热 → stats → trending → 推荐）必须保持原子，
		// 否则会出现「重启后部分插件短暂英文、随后跳变中文」的闪烁。
		// 安全阀：极少数情况下 scanVaultTM 可能在重 IO（写快照大 JSON / 重扫）时
		// 卡住未返回，导致 tmApprovedReady 永远不 resolve、首屏视图永久停在加载页。
		// 这里兜底在 30s 后强制 resolve，保证视图不会无限死等（超时后视图降级为
		// 无 vault 译名兜底，数据仍可用；下个 reload 会重新尝试回灌）。
		// 注意：仅在 tmApprovedReady 尚未 resolve 时才报警并兜底（用闭包标志位判定，
		// 而非重复 resolve——Promise 重复 resolve 是 no-op），避免回灌正常完成时
		// 仍到点打印「兜底超时」假报警，误导排查。
		// 先捕获原始引用：包装后 originalResolve 不能再读 this._resolveTmApprovedReady（会递归）
		const origResolve = this._resolveTmApprovedReady;
		armTmApprovedSafetyValve({
			originalResolve: origResolve,
			setResolve: (fn) => {
				this._resolveTmApprovedReady = fn;
			},
			warn: (message) => logger.warn(message),
		});

		// 官方推荐清单（体量小，同步加载以保推荐区首屏完整；不依赖 initDeferredLoad 的异步时序）
		await this.loadPluginRecommend();

		this.app.workspace.onLayoutReady(() => {
			void this.initDeferredLoad().catch((e) =>
				logger.error("[Chinese Plugin Market] 延迟初始化失败：", e),
			);
			// 启动自动更新直链 Beta 插件（静默，仅在有变化时汇总；移动端跳过）
			if (this.settings.betaAutoUpdate) this.runBetaAutoUpdate();
		});

		// 注册视图
		const t = makeT();
		this.registerView(VIEW_TYPE, (leaf) => new ChinesePluginMarketView(leaf, this));
		// 评测台账：独立标签页「我的插件足迹」视图（单例复用已有 leaf）
		this.registerView(JOURNAL_VIEW_TYPE, (leaf) =>
			new JournalView(leaf, {
				// 打开足迹前先回填一次：补齐「装上了但从未记录」的插件，保证首屏就有日期
				loadHistory: async () => {
					await this.backfillInstallHistory();
					return (await this.storage.loadInstallHistory()).entries;
				},
				listEntries: () => this.listJournalEntries(),
				// 官方列表 id → 英文原名：足迹表做「英文为主 + 括号中文」的双语插件名
				officialNames: async () => {
					try {
						const list = (await this.storage.loadPluginListCache()) as
							| { id?: unknown; name?: unknown }[]
							| null;
						const m = new Map<string, string>();
						for (const p of list ?? []) {
							if (typeof p?.id === "string" && typeof p?.name === "string" && p.name.trim()) {
								m.set(p.id, p.name.trim());
							}
						}
						return m;
					} catch {
						return new Map<string, string>();
					}
				},
				openPlugin: (id) => void this.openJournalTarget(id),
				onRead: (ids) => this.markJournalRead(ids),
				t: (k) => t(k),
			}),
		);

		// 命令：打开搜索视图
		this.addCommand({
			id: "open-translator-view",
			name: t("app.search"),
			callback: () => {
				void this.openTranslatorView();
			},
		});

		// 命令：打开「我的插件足迹」
		this.addCommand({
			id: "open-journal-view",
			name: t("journal.openCmd"),
			callback: () => {
				void this.openJournalView();
			},
		});

		// 命令：打开已装插件管理（增强后的原生「设置 → 社区插件」页）
		this.addCommand({
			id: "open-plugin-manager",
			name: t("manage.openCmd"),
			callback: () => this.openCommunityPluginsSettings(),
		});

		// 命令：从直链安装插件（命令面板直达，与 ribbon 菜单入口一致）
		this.addCommand({
			id: "direct-install-plugin",
			name: t("directInstall.menu"),
			callback: () => {
				new DirectInstallModal(this.app, "plugin", (info: InstalledInfo) =>
					this.recordBetaInstall(info),
				).open();
			},
		});

		// 命令：从直链安装主题
		this.addCommand({
			id: "direct-install-theme",
			name: t("beta.title.theme"),
			callback: () => {
				new DirectInstallModal(this.app, "theme", (info: InstalledInfo) =>
					this.recordBetaInstall(info),
				).open();
			},
		});

		// 左侧栏图标：总是弹聚合菜单（打开市场 / 从直链安装 / 启用组合管理；
		// 有 profile 时额外加「应用组合：xxx」一键切换项）。无 profile 用户也
		// 能直达「启用组合管理」创建第一个组合，故不再按 profile 数量分流——
		// 此前分流导致无 profile 用户看不到「从直链安装」「启用组合管理」入口。
		if (this.settings.showRibbonIcon !== false) {
			this.ribbonEl = this.createRibbonIcon();
		}
		// 命令：插件启用组合（P0：命令面板每条 profile 一条命令）
		this.refreshProfileCommands();

		this.addCommand({
			id: "scroll-layout-debug",
			name: "诊断滚动布局（开发者）",
			callback: () => {
				runScrollLayoutDiagnostic({
					findView: () => this.findMarketView(),
					notify: (message, timeout) => new Notice(message, timeout),
					logDebug: (info) => logger.debug(info),
				});
			},
		});

		this.addCommand({
			id: "scroll-debug-on",
			name: "开启滚动实时诊断（开发者）",
			callback: () => {
				setScrollDebug(true);
				new Notice("滚动诊断已开启，滚动列表看控制台 [scroll-debug]");
			},
		});
		this.addCommand({
			id: "scroll-debug-off",
			name: "关闭滚动实时诊断（开发者）",
			callback: () => {
				setScrollDebug(false);
				new Notice("滚动诊断已关闭");
			},
		});

		// 翻译记忆库（TM）命令
		this.addCommand({
			id: "tm-clear-approved",
			name: t("tm.clear.command"),
			callback: () => void this.clearApprovedTM(),
		});

		// 命令：打开翻译记忆库文件夹（桌面端用系统文件管理器定位）
		this.addCommand({
			id: "tm-open-folder",
			name: t("settings.tm.openFolder"),
			callback: () => void this.openTMFolder(),
		});

		// 命令：一键检查已安装插件更新（桌面/移动端均可在命令面板触发）
		this.addCommand({
			id: "check-updates",
			name: t("action.checkUpdate"),
			callback: () =>
				void runCheckUpdates({
					findView: () => this.findMarketView(),
					notify: (message, timeout) => new Notice(message, timeout),
					refreshOutdated: (ctx) => refreshOutdated(ctx as Parameters<typeof refreshOutdated>[0]),
					// t 的 key 是字面量联合，诊断模块只按字符串调用，故用宽签名注入
					t: (k, vars) => (t as (key: string, vars?: Record<string, string>) => string)(k, vars),
				}),
		});

		// 注册 TM 文件夹的 vault 事件：用 create/delete 事件增量发现笔记，
		// 而非启动时枚举全 vault（避免 Vault Enumeration）。collectTMFiles 已只遍历子树。
		this.registerTMVaultEvents();

		// 设置面板
		this.addSettingTab(new TranslatorSettingTab(this.app, this));

		// 已装插件管理：增强原生「设置 → 社区插件」页。
		// 等布局就绪再启动，避免与 Obsidian 启动期的设置面板初始化竞争；
		// 卸载时 register 自动停止（恢复 patch、移除注入）。
		this.app.workspace.onLayoutReady(() => {
			this.startSettingsIntegration();
			// 为每个已安装插件注册「切换插件」命令（插件增删后由 recordInstallDiff 刷新）
			this.refreshPluginToggleCommands();
			// 台账历史回填：补齐「早已装上、从未被记录」的插件并补写跨会话卸载时间
			void this.backfillInstallHistory();
			// CSS 片段名单异步预扫（配置目录不进 vault 文件树），再注册「切换片段」命令
			void this.reloadCssSnippets();
			});
		this.register(() => {
			this.settingsIntegration?.stop();
			this.settingsIntegration = null;
		});
	}

	/**
	 * 注册 TM 文件夹的 vault 事件，替代「枚举全 vault 来发现 TM 笔记」。
	 *
	 * - create：若新文件落在 TM 文件夹子树且为 approved 笔记，增量回灌进 tmApproved；
	 * - delete：若删除的是已记录 TM 笔记，从 tmApproved 移除。
	 * 这样即使 collectTMFiles 在极端环境下取不到文件夹（返回空），用户在运行时新建/
	 * 手编的 TM 笔记仍能被实时发现，无需重启后全量扫描。
	 */
	private registerTMVaultEvents(): void {
		const effective = this.tmFolderEffective();
		// 配置目录（默认 .obsidian，用户可自定义到 vault.configDir）的变更不广播 vault create/delete 事件，靠启动时全扫覆盖，无需注册
		const cfg = normalizePath(this.app.vault.configDir);
		if (effective === cfg || effective.startsWith(cfg + "/")) return;
		const tmPaths = [normalizePath(TM_FOLDER), normalizePath(effective)];
		const isTMFile = (path: string) => {
			const p = normalizePath(path);
			return tmPaths.includes(p) || tmPaths.some((base) => path.startsWith(base + "/"));
		};

		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (!(file instanceof TFile) || !isTMFile(file.path)) return;
				if (!file.path.endsWith(".md")) return;
				// 延迟到 metadataCache 就绪后读 frontmatter（新建笔记瞬时可能未建索引）
				void this.resolveTMFileIntoIndex(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (!(file instanceof TFile) || !isTMFile(file.path)) return;
				// 删除检测：快照里记录过、且本次删除的正是该 path → 从 tmApproved 移除
				const id = this._lastTMIdsByPath[file.path];
				if (id) {
					delete this.translator.tmApproved[id];
					delete this._lastTMIdsByPath[file.path];
				}
			}),
		);
	}

	/** 翻译记忆库默认落点：藏进配置目录（默认 .obsidian，用户可自定义到 vault.configDir）私有目录，不污染 vault、不被其他插件检索 */
	private defaultTMFolder(): string {
		const cfg = normalizePath(this.app.vault.configDir);
		return normalizePath(`${cfg}/plugins/${this.manifest.id}/tm`);
	}

	/** 供设置面板展示的默认落点（公开只读） */
	getDefaultTMFolder(): string {
		return this.defaultTMFolder();
	}

	/**
	 * 生效的 TM 文件夹：
	 * - 设置留空 → 新默认（.obsidian 私有目录）；
	 * - 设置等于旧默认「插件翻译记忆库」→ 视为未配置，同样走新默认（触发旧数据迁移）；
	 * - 否则用用户自定义路径（vault 相对，可含子目录）。
	 */
	private tmFolderEffective(): string {
		const v = this.settings.tmFolder?.trim();
		if (!v || v === TM_FOLDER) return this.defaultTMFolder();
		return normalizePath(v);
	}

	/** 把默认「插件翻译记忆库」下的已采纳笔记迁移到当前自定义路径并重扫索引。
	 * 仅当 tmFolder 指向非默认路径时执行；否则仅重新扫描（等同应用）。 */
	async migrateTMFromDefault(): Promise<void> {
		const t = makeT();
		const dst = this.tmFolderEffective();
		const src = TM_FOLDER;
		if (normalizePath(dst) === normalizePath(src)) {
			await this.scanVaultTM();
			return;
		}
		// 手动触发：不设预算（用户主动执行且有 Notice 反馈），但同样走并发批处理
		const { done } = await this.migrateTMFiles(src, dst);
		await this.scanVaultTM();
		new Notice(t("notice.tmMigrated", { n: String(done) }));
	}

	/**
	 * 批量迁移 TM 笔记：先写后删（不丢数据），单条容错，按批并发。
	 *
	 * 串行 await 时每条笔记要 3 次 IO，数千条会耗时数十秒；而启动迁移位于
	 * scanVaultTM 之前，会一路阻塞 tmApprovedReady → 首屏撞上 15s 安全阀。
	 * 故按 BATCH 并发（与 flushTMVault 对齐），并支持 budgetMs 预算：
	 * 到点即中止剩余批次，未迁移的源文件仍在，下个 reload 继续（先写后删，幂等）。
	 */
	private async migrateTMFiles(
		src: string,
		dst: string,
		budgetMs = 0,
	): Promise<{ done: number; total: number; timedOut: boolean }> {
		const files = await this.collectTMFiles(src);
		if (files.length === 0) return { done: 0, total: 0, timedOut: false };
		const deadline = budgetMs > 0 ? Date.now() + budgetMs : 0;
		const BATCH = 20;
		let done = 0;
		for (let i = 0; i < files.length; i += BATCH) {
			if (deadline && Date.now() > deadline) {
				return { done, total: files.length, timedOut: true };
			}
			const batch = files.slice(i, i + BATCH);
			const oks = await Promise.all(
				batch.map(async (p) => {
					try {
						const content = await this.noteStorage.readNote(p);
						const e = parseTMNote(content);
						if (!e?.id) return false;
						await writeTMNote(this.noteStorage, e, dst);
						await removeTMNote(this.noteStorage, e.id, src);
						return true;
					} catch (err: unknown) {
						// 单条失败不中断整体迁移：一条坏笔记不该卡死启动链路
						// （迁移未完成只是少了部分 vault 译名，下个 reload 会重试）。
						logger.warn(`[Chinese Plugin Market] 迁移单条翻译记忆失败，已跳过：${p}`, err);
						return false;
					}
				}),
			);
			done += oks.filter(Boolean).length;
		}
		return { done, total: files.length, timedOut: false };
	}

	/**
	 * 启动静默迁移：若 vault 根旧默认「插件翻译记忆库」尚有笔记，迁到当前生效路径（默认 .obsidian）。
	 * 仅在生效路径 ≠ 旧默认时执行；先写后删确保不丢数据；无旧数据则跳过（零副作用）。
	 */
	private async autoMigrateTMIfNeeded(): Promise<void> {
		const effective = this.tmFolderEffective();
		const legacy = TM_FOLDER;
		if (normalizePath(effective) === normalizePath(legacy)) return;
		const t0 = Date.now();
		// 预算 8s：并发后绝大多数库在数秒内搬完；极端大库到点先放行首屏，
		// 剩余笔记（源文件未删）下个 reload 继续，避免首屏被迁移拖到 15s 安全阀。
		const { done, total, timedOut } = await this.migrateTMFiles(legacy, effective, 8000);
		if (done > 0 || timedOut) {
			logger.debug(
				`[Chinese Plugin Market] 自动迁移 ${done}/${total} 条旧翻译记忆到：${effective}` +
					`（耗时 ${Date.now() - t0}ms${timedOut ? "，已达预算上限，剩余下个 reload 继续" : ""}）`,
			);
		}
	}

	/** 用系统文件管理器打开当前记忆库文件夹（桌面端有效；移动端/失败给提示） */
	async openTMFolder(): Promise<void> {
		const t = makeT();
		const path = this.tmFolderEffective();
		try {
			(this.app as AppWithDefaultApp).openWithDefaultApp(normalizePath(path));
		} catch {
			new Notice(t("settings.tm.openFolder.failed", { path }));
		}
	}

	/** 单文件解析并回灌进 tmApproved（供扫描与增量重扫复用），path 为 vault 相对路径 */
	private async resolveTMFileIntoIndex(path: string): Promise<void> {
		const content = await this.noteStorage.readNote(path);
		const e = parseTMNote(content);
		if (e && e.id) {
			this._lastTMIdsByPath[path] = e.id;
			if (e.status === "approved") {
				this.translator.tmApproved[e.id] = e;
			} else {
				delete this.translator.tmApproved[e.id];
			}
		}
	}

	// 防抖：避免数据加载阶段 12+ 次连续 saveTranslatorData I/O
	private _saveTranslatorDataTimer: number | null = null;
	// 防抖：避免 track() 每次交互都触发全量 data.json 写入（收敛自手写的 setTimeout/clearTimeout，审计 P1-1）
	private _saveSettingsDebounce = debounce(() => {
		void this._saveSettingsImmediate();
	}, 300);
	// 防抖：设置页翻译每新增一条就回写会频繁写独立缓存文件（含备份），合并为一次
	private _settingsTranslateCacheTimer: number | null = null;

	/**
	 * 延迟初始化：从 onload 剥离的重 IO 工作，整体在 workspace.onLayoutReady 后异步执行。
	 * 保持原内部原子顺序（TM 回灌 → 剔除被 tmApproved 遮蔽的缓存 → 向量索引 → 本地 embedding 预热
	 * → stats/trending 缓存恢复 → 官方推荐清单 → 分类索引），完成后通知已打开的视图重渲染，
	 * 使视图用最终数据呈现（消除「重启后短暂英文、随后跳变中文」的闪烁）。
	 */
	private async initDeferredLoad() {
		// 启动期本地模型预热：默认关闭（设置 embeddingWarmupOnStartup，默认 false），
		// 消除进入界面后约 3 秒的明显卡顿（25MB WASM 编译 + 多线程 worker 派生 + 冷缓存
		// 135MB 模型下载）。首次搜索/向量检索由 view-data.ts 懒热路径覆盖，无需启动预热。
		// 开启预热时由 scheduleLocalEmbeddingWarmup 在空闲时段（≤30s）且能力足够时才执行，
		// 不会抢占启动体验。
		this.scheduleLocalEmbeddingWarmup();
		// 启动先把 vault 根旧默认「插件翻译记忆库」静默迁到新落点（默认 .obsidian），避免旧数据丢失。
		// 必须容错：迁移只是「数据搬家」，失败绝不能中断后面的 scanVaultTM —— 否则
		// tmApprovedReady 永不 resolve，首屏只能干等 15s 安全阀（曾因 .obsidian/.../tm/
		// 目录未建导致 adapter.write 抛 ENOENT，整条延迟初始化在此中断）。
		try {
			await this.autoMigrateTMIfNeeded();
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 旧翻译记忆迁移失败（不影响启动，下个 reload 会重试）：", e);
		}
		// 启动双向回灌：vault 手编笔记 → tmApproved 索引（必须完成后再 mergeOffline）
		try {
			await this.scanVaultTM();
		} finally {
			// 无论回灌成功/失败都放行，避免视图永久挂起在 await 上，
			// 失败也只是少了 vault 译名兜底（降级到原在线/cache 逻辑）。
			this._resolveTmApprovedReady();
		}
		for (const id of Object.keys(this.translator.cache)) {
			if (this.translator.tmApproved[id]) {
				delete this.translator.cache[id];
			}
		}
		// PERF（方案 1）：原先三者 Promise.all 后「统一赋值」，导致最快的 stats/trending
		// 被最慢的 loadVectorIndex（sql.js WASM 初始化 + 数千向量反量化 + 归一化）拖住才可用，
		// 而首屏 ensureDataLoaded 会空转等 cachedStats —— 加载页因此长时间停在
		// 「正在合并离线翻译词典」。改为各自就绪即赋值（谁先完成谁先可用）。
		this.storage
			.loadStatsCache()
			.then((s) => {
				// 恢复 stats 缓存（带 TTL，超期返回 null 由视图重新拉取）
				this.cachedStats = s;
			})
			.catch((e) => logger.warn("[Chinese Plugin Market] 恢复 stats 缓存失败：", e));
		this.storage
			.loadTrendingHistory()
			.then((t) => {
				// 恢复趋势采样历史（跨会话累积才能算出真实下载增速，H1/H2 修复）
				this.cachedTrendingHistory = t;
			})
			.catch((e) => logger.warn("[Chinese Plugin Market] 恢复趋势历史失败：", e));
		// 后台异步加载插件分类索引（不阻塞视图启动，加载完成后同步更新 pluginTagMap）
		// 向量索引必须在分类加载完成后恢复：分类字段参与 embedding 文本，
		// 否则启动早期后台构建会先写一份「无分类」索引，首搜再因 fieldsHash 变化重建。
		// 复用 ensureVectorIndexLoaded()：若 buildLocalIndex 已提前触发过加载，此处直接
		// 复用同一个 Promise，避免 loadPluginTags / loadVectorIndex 被重复执行一遍。
		void this.ensureVectorIndexLoaded().then(() => this.refreshOpenViews());
		// 注：本地 embedding 预热已在上方并行启动，无需在此再次触发。
		// 后台异步加载插件上线日期索引（「上线」维度用，不阻塞视图启动）
		this.loadReleaseDates().catch((e) =>
			logger.warn("[Chinese Plugin Market] 后台加载上线日期失败：", e),
		);
		// 后台异步加载中文生态人工清单（「中文生态」维度用，不阻塞视图启动）
		this.loadChineseEcosystem().catch((e) =>
			logger.warn("[Chinese Plugin Market] 后台加载中文生态清单失败：", e),
		);
		// 后台异步加载插件依赖数据集（依赖提示用，不阻塞视图启动）
		this.loadPluginDeps().catch((e) =>
			logger.warn("[Chinese Plugin Market] 后台加载插件依赖数据集失败：", e),
		);
		// 后台异步加载竹林中国系列清单（「系列」维度用，不阻塞视图启动）
		this.loadBambooSeries().catch((e) =>
			logger.warn("[Chinese Plugin Market] 后台加载竹林系列清单失败：", e),
		);
		// 后台异步加载羽鳞精选清单（「系列」维度用，不阻塞视图启动）
		this.loadYulinPicks().catch((e) =>
			logger.warn("[Chinese Plugin Market] 后台加载羽鳞精选清单失败：", e),
		);
		// 后台异步刷新全局评测统计 + 已弃用集合（扫描评测笔记，不阻塞视图启动）
		void this.refreshJournalStats();

		// TM 就绪：通知已打开的视图用最终数据重渲染一次。
		this.refreshOpenViews();
		// 注：向量索引后台加载完成后会再调用一次 refreshOpenViews（见上方 .then）。
	}

	/**
	 * 通知所有已打开的翻译视图用最新数据重渲染一次。
	 * 视图尚未创建时无需处理——其 onOpen 会自然读到已就绪的数据。
	 */
	private refreshOpenViews(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof ChinesePluginMarketView) {
				view.invalidateAndRender(false);
			}
		}
	}

	/** 懒创建设置页翻译器（仅创建实例，不立即挂载全局原型补丁） */
	ensureSettingsTranslator(): void {
		if (this.settingsTranslator) return;
		this.settingsTranslator = new SettingsTranslator(
			this.app,
			this.translator,
			() => ({
				enabled: this.settings.translateSettingsEnabled,
				provider: this.settings.translateSettingsProvider,
				blacklist: this.settings.translateSettingsBlacklist
					.split(/[,\s]+/)
					.map((s) => s.trim())
					.filter(Boolean),
				nameDisplay: this.settings.nameDisplay,
			}),
			() => this.scheduleSettingsTranslateCachePersist(),
		);
		// 统一在创建入口载入已落盘缓存：启动、设置页把开关从「关」拨到「开」
		// 都经此路径，避免手动开启时丢掉历史译文并被后续 exportCache 覆盖。
		this.settingsTranslator.loadCache(this.settings.settingsTranslateCache);
	}

	/** 新增译文防抖回写：避免逐条写整份 data.json，同时不必等插件卸载才落盘 */
	private scheduleSettingsTranslateCachePersist(): void {
		if (this._settingsTranslateCacheTimer !== null) return;
		this._settingsTranslateCacheTimer = window.setTimeout(() => {
			this._settingsTranslateCacheTimer = null;
			this.flushSettingsTranslateCache();
		}, SETTINGS_TRANSLATE_CACHE_PERSIST_MS);
	}

	/** 立即把内存翻译缓存回写到独立文件（防抖到期 / 关闭开关 / 清空 / 卸载用） */
	flushSettingsTranslateCache(): void {
		if (this._settingsTranslateCacheTimer !== null) {
			window.clearTimeout(this._settingsTranslateCacheTimer);
			this._settingsTranslateCacheTimer = null;
		}
		if (!this.settingsTranslator || !this.settings) return;
		const cache = this.settingsTranslator.exportCache();
		this.settings.settingsTranslateCache = cache; // 保持内存权威对象一致，落盘走独立文件
		void this.storage.saveSettingsTranslateCache(cache);
	}

	onunload() {
		this.localIndexUnloadRequested = true;
		this.stopSettingsIntegrationRetry();
		if (this.indexRefreshTimer !== null) {
			window.clearTimeout(this.indexRefreshTimer);
			this.indexRefreshTimer = null;
		}
		// 释放本地语义 worker 及其 WASM 模型：自我更新走 disable→enable（不重启 Obsidian），
		// 旧 worker 不会被 GC，必须显式 terminate，否则每更新一次泄漏一份模型内存。
		disposeAllShared();
		// 卸载只做「至多一次」索引 checkpoint，随后立刻关闭 SQLite（快进快出）：
		// - 构建中的向量已由 buildLocalIndex 的 scheduleCheckpoint（每 512 条）增量落盘，
		//   此处再存一遍属于重复的全库序列化（perIdHash JSON.parse + 整库量化导出）；
		// - 不再 await 构建：它会在下一批 embed 时因 localIndexUnloadRequested 自行中止，
		//   未完成部分下次构建增量续建。原实现「存两遍 + 等构建」会在自我更新时长时间
		//   占住主线程，用户感知就是整个 Obsidian 卡住。
		void (async () => {
			await this.saveVectorIndex().catch((e) =>
				logger.warn("[Chinese Plugin Market] 卸载前保存 partial 向量索引失败：", e),
			);
			await this.vectorStore?.dispose();
		})();
		// 取消尚未到期的翻译缓存回写定时器：下面的 exportCache 会同步导出并落盘
		if (this._settingsTranslateCacheTimer !== null) {
			window.clearTimeout(this._settingsTranslateCacheTimer);
			this._settingsTranslateCacheTimer = null;
		}
		// 卸载设置页翻译钩子并回写独立缓存文件（不再塞进 data.json）
		if (this.settingsTranslator) {
			this.settingsTranslator.disable();
			if (this.settings) {
				const cache = this.settingsTranslator.exportCache();
				this.settings.settingsTranslateCache = cache;
				void this.storage.saveSettingsTranslateCache(cache);
			}
		}
		// 防抖窗口内的未落盘变更不能直接丢弃（曾只 clearTimeout，导致刚编辑的
		// 词典 / TM 脏条目 / 埋点在禁用或更新插件时静默丢失）：
		// 取消定时器后立即启动一次落盘（onunload 不能 await，fire-and-forget）。
		const pendingSettings = this._saveSettingsDebounce.pending();
		const pendingTranslator = this._saveTranslatorDataTimer != null;
		if (this._saveTranslatorDataTimer) {
			window.clearTimeout(this._saveTranslatorDataTimer);
			this._saveTranslatorDataTimer = null;
		}
		this._saveSettingsDebounce.cancel();
		if (pendingSettings || pendingTranslator) {
			void (async () => {
				// 串行执行，避免两次 saveData 并发写同一文件
				if (pendingSettings) await this._saveSettingsImmediate();
				// 卸载时序不可靠：跳过依赖 vault adapter 的 flushTMVault，
			// 仅写进程内 data.json（translator 内存数据已含 TM 缓存），保证兜底落盘成功（#31）
			if (pendingTranslator) await this._saveTranslatorDataImmediate(false);
			})().catch((e) =>
				logger.warn("[Chinese Plugin Market] 卸载时落盘失败：", e)
			);
		}
		// 关闭所有翻译视图
		this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach((leaf) => leaf.detach());
	}

	/** 打开翻译视图 */
	private async openTranslatorView() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
		if (existing.length > 0) {
			// 已有视图，直接切换过去
			this.app.workspace.setActiveLeaf(existing[0], { focus: true });
			return;
		}

		// 创建新视图
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({
			type: VIEW_TYPE,
			active: true,
		});
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	/** 打开「我的插件足迹」独立视图（单例复用已有 leaf） */
	async openJournalView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(JOURNAL_VIEW_TYPE);
		if (existing.length > 0) {
			this.app.workspace.setActiveLeaf(existing[0], { focus: true });
			if (existing[0].view instanceof JournalView) await existing[0].view.onOpen();
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: JOURNAL_VIEW_TYPE, active: true });
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	/**
	 * 从足迹表格点击某行跳转：打开主视图并把搜索词设为该插件 id
	 * （主视图无 openPluginById，用 searchQuery 退化定位）。
	 */
	async openJournalTarget(id: string): Promise<void> {
		await this.openTranslatorView();
		const view = (this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view) as unknown as
			| { searchQuery: string; scheduleRender: () => void }
			| undefined;
		if (view) {
			view.searchQuery = id;
			view.scheduleRender();
		} else {
			new Notice(makeT()("journal.openFail"));
		}
	}

	/** 读取全部评测笔记（容错：单条坏笔记跳过） */
	async listJournalEntries(): Promise<JournalEntry[]> {
		try {
			const dir = this.journalFolder();
			const files = await this.noteStorage.listMarkdown(dir);
			const out: JournalEntry[] = [];
			for (const path of files) {
				const text = await this.noteStorage.readNote(path);
				const e = parseJournalNote(text);
				if (e) out.push(e);
			}
			return out;
		} catch {
			return [];
		}
	}

	/**
	 * 更新 ribbon 图标的红点徽标（对齐竞品 better-store 的后台更新提醒）。
	 * @param n 有可用更新的已装插件数量；<=0 时清除红点。
	 * 受设置 notifyInstalledUpdates 控制（由调用方判断后传 0 清除）。
	 */
	setRibbonUpdateBadge(n: number): void {
		const el = this.ribbonEl;
		if (!el) return;
		if (n > 0) {
			el.addClass("pt-ribbon-has-update");
			el.setAttribute("title", `插件搜索 · ${n} 个已装插件有更新`);
			el.setAttribute("aria-label", `插件搜索 · ${n} 个已装插件有更新`);
		} else {
			el.removeClass("pt-ribbon-has-update");
			el.setAttribute("title", "插件搜索");
			el.setAttribute("aria-label", "插件搜索");
		}
	}

	/** 注册侧栏图标并监听 pointerdown：记录「按下时菜单是否开着」，供再次点击时收起而非重开 */
	private createRibbonIcon(): HTMLElement {
		const el = this.addRibbonIcon("languages", "插件搜索", (ev: MouseEvent) => {
			this.showRibbonMenu(ev);
		});
		this.bindRibbonToggle(el);
		return el;
	}

	/** 绑定侧栏图标按下监听（幂等；重新显示已有按钮元素时补绑） */
	private bindRibbonToggle(el: HTMLElement): void {
		if (el.dataset.ptRibbonToggleBound === "1") return;
		el.dataset.ptRibbonToggleBound = "1";
		el.addEventListener("pointerdown", () => {
			this.ribbonClickWhileOpen = this.ribbonMenu !== null;
		});
	}

	/**
	 * 即时显示/隐藏左侧栏「插件搜索」图标（设置页开关联动）。
	 * 复用 Obsidian 原生 ribbon 的 hidden 标记并触发保存，与右键侧栏空白处的
	 * 原生显隐列表保持同一份状态，重载后依然生效。
	 */
	setRibbonIconVisible(visible: boolean): void {
		const id = `${this.manifest.id}:插件搜索`;
		const ribbon = (this.app.workspace as unknown as {
			leftRibbon?: {
				items?: Array<{ id: string; hidden: boolean; buttonEl?: HTMLElement }>;
				onChange?: (shouldSave: boolean) => void;
			};
		}).leftRibbon;
		const item = ribbon?.items?.find((i) => i.id === id);
		if (!visible) {
			if (item && ribbon?.onChange) {
				item.hidden = true;
				ribbon.onChange(true);
			}
			this.ribbonEl = null;
			return;
		}
		if (item?.buttonEl && ribbon?.onChange) {
			item.hidden = false;
			ribbon.onChange(true);
			this.bindRibbonToggle(item.buttonEl);
			this.ribbonEl = item.buttonEl;
		} else {
			this.ribbonEl = this.createRibbonIcon();
		}
	}

	/**
	 * 应用一个启用组合 Profile（命令面板 / ribbon 菜单 / 设置页共用）。
	 * 视图开着则用 ctx 包装版（应用后即时刷新卡片），否则走底层落盘+内存。
	 */
	async applyProfile(p: PluginProfile): Promise<void> {
		const selfId = this.manifest.id;
		const target = new Set(p.enabled);
		const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view as
			| ChinesePluginMarketView
			| undefined;
		const r = view?.ctx
			? await applyEnabledProfile(view.ctx, target, selfId)
			: await applyProfileByIds(this.app, this.getCurrentEnabledIds(), target, selfId);
		const t = makeT();
		new Notice(t("settings.profiles.applied", { name: p.name, n: String(r.enabled), m: String(r.disabled) }));
		// 布局联动：先切插件（已 await 完成），再恢复绑定的工作区布局快照。
		// 串行避免 changeLayout 重排 leaf 与 enable/disable 的异步加载并发打架。
		if (p.layout) {
			try {
				await this.app.workspace.changeLayout(p.layout);
			} catch (e: unknown) {
				logger.warn(`[Chinese Plugin Market] 恢复工作区布局失败（组合「${p.name}」）：`, e);
			}
		}
	}

	/** 读取当前真正启用的插件 id 集合（来自 app.plugins.enabledPlugins） */
	private getCurrentEnabledIds(): Set<string> {
		const plugins = (this.app as unknown as {
			plugins?: { enabledPlugins?: Set<string> | string[] };
		}).plugins;
		const ep = plugins?.enabledPlugins;
		if (!ep) return new Set();
		return new Set(ep);
	}

	/**
	 * 把「当前启用集」存为命名预设（设置页与视图工具栏「另存为」共用）。
	 * 同名则覆盖（覆盖前由调用方决定是否确认），覆盖/新增都会刷新 profile 命令。
	 * @returns 是否覆盖了同名旧预设
	 */
	saveCurrentAsProfile(name: string): boolean {
		const enabled = this.getCurrentEnabledIds();
		const profiles = this.settings.profiles.slice();
		const idx = profiles.findIndex((x) => x.name === name);
		const profile: PluginProfile = { name, enabled: [...enabled] };
		const overwritten = idx >= 0;
		if (overwritten) profiles[idx] = profile;
		else profiles.push(profile);
		this.settings.profiles = profiles;
		void this.flushSaveSettings();
		this.refreshProfileCommands();
		return overwritten;
	}

	/** 上移 / 下移启用组合预设；越界返回 false。顺序即时落盘并刷新命令注册。 */
	moveProfile(index: number, delta: -1 | 1): boolean {
		const list = this.settings.profiles.slice();
		const to = index + delta;
		if (index < 0 || index >= list.length || to < 0 || to >= list.length) return false;
		[list[index], list[to]] = [list[to], list[index]];
		this.settings.profiles = list;
		void this.flushSaveSettings();
		this.refreshProfileCommands();
		return true;
	}

	/** 按给定顺序重排启用组合（拖拽用）；须为当前组合集合的一个排列，否则返回 false。 */
	setProfileOrder(order: PluginProfile[]): boolean {
		const current = this.settings.profiles;
		if (order.length !== current.length) return false;
		const existing = new Set(current);
		if (order.some((p) => !existing.has(p)) || new Set(order).size !== current.length) return false;
		if (order.every((p, i) => p === current[i])) return false;
		this.settings.profiles = order.slice();
		void this.flushSaveSettings();
		this.refreshProfileCommands();
		return true;
	}

	/**
	 * 同步注册「应用组合」命令（P0）：每条 profile 生成一条 `apply-profile-{index}` 命令。
	 * profile 增删后由设置页调用刷新；重复注册前先 removeCommand 旧 id。
	 */
	refreshProfileCommands(): void {
		const t = makeT();
		// 先移除已注册的 profile 命令（Obsidian removeCommand since 1.7.2）
		for (const id of this.profileCommandIds) {
			try {
				this.removeCommand(id);
			} catch {
				/* 命令可能未注册，忽略 */
			}
		}
		this.profileCommandIds = [];
		this.settings.profiles.forEach((p, i) => {
			const id = `apply-profile-${i}`;
			this.addCommand({
				id,
				name: `${t("command.applyProfile.prefix")}：${p.name}`,
				callback: () => {
					void this.applyProfile(p);
				},
			});
			this.profileCommandIds.push(id);
		});
	}

	/** 点击 ribbon 时的聚合菜单：打开市场 + 各 profile 一键切换 + 管理组合 */
	/** 取当前已打开的市场视图（未打开或类型不符时为 null），供命令面板的诊断类命令复用 */
	private findMarketView(): ChinesePluginMarketView | null {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
		const view = leaf?.view;
		return view instanceof ChinesePluginMarketView ? view : null;
	}

	private showRibbonMenu(ev: MouseEvent): void {
		// 再次点击图标：Obsidian 已在 pointerdown 时关掉旧菜单，这里只需不再重开，实现「点一下收起」
		if (this.ribbonClickWhileOpen) {
			this.ribbonClickWhileOpen = false;
			return;
		}
		const menu = new Menu();
		menu.onHide(() => {
			if (this.ribbonMenu === menu) this.ribbonMenu = null;
		});
		const t = makeT();
		menu.addItem((item) =>
			item
				.setTitle(t("app.search"))
				.setIcon("languages")
				.onClick(() => void this.openTranslatorView())
		);
		if (this.settings.profiles.length > 0) {
			menu.addSeparator();
			// 标题特化为「应用 name」+ play 图标：此前用「应用组合：name」+ switch 图标，
			// 读着像分类标题而非可点击动作，用户反馈「缺少应用功能」。
			// 命令面板仍保留「应用组合：name」带类别前缀（命令面板场景下合理）。
			for (const p of this.settings.profiles) {
				menu.addItem((item) =>
					item
						.setTitle(t("ribbon.applyProfile", { name: p.name }))
						.setIcon("play")
						.onClick(() => void this.applyProfile(p))
				);
			}
		}
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(t("directInstall.menu"))
				.setIcon("download")
				.onClick(() =>
					new DirectInstallModal(this.app, "plugin", (info: InstalledInfo) =>
						this.recordBetaInstall(info),
					).open(),
				)
		);
		menu.addItem((item) =>
			item
				.setTitle(t("beta.title.theme"))
				.setIcon("palette")
				.onClick(() =>
					new DirectInstallModal(this.app, "theme", (info: InstalledInfo) =>
						this.recordBetaInstall(info),
					).open(),
				)
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(t("ribbon.settings"))
				.setIcon("gear")
				.onClick(() => {
					// 打开 Obsidian 设置并定位到本插件设置页（半官方内部 API，失败则静默）
					const setting = (
						this.app as unknown as {
							setting?: { open(): unknown; openTabById?(id: string): unknown };
						}
					).setting;
					setting?.open?.();
					try {
						setting?.openTabById?.(this.manifest.id);
					} catch {
						// 半官方 API 差异时保留已打开的设置窗口，不打断用户
					}
				})
		);
		menu.showAtMouseEvent(ev);
		this.ribbonMenu = menu;
	}
	/** 已注册的 profile 命令 id（refreshProfileCommands 刷新时移除） */
	private profileCommandIds: string[] = [];



	// ──────────────────────────────────────────
	// 设置持久化
	// ──────────────────────────────────────────

	private async loadSettings(allData?: Record<string, unknown>) {
		const data: Record<string, unknown> = allData ?? ((await this.loadData()) as Record<string, unknown>) ?? {};
		// 清理已移除的 locale 字段（旧版本遗留，避免脏数据残留在 data.json）
		if ("locale" in data) delete data.locale;
		// 收藏筛选改为会话级（不持久化）：清除旧版残留字段，避免 Object.assign 带进 settings
		if ("favoriteFilter" in data) delete data.favoriteFilter;
		// 来源筛选已移除「自定义」选项，旧设置迁移回「全部」
		const legacyData = data as Record<string, unknown> & { sourceFilter?: string };
		if (legacyData.sourceFilter === "custom") {
			legacyData.sourceFilter = "all";
		}
		// 批量/在线/AI 三个来源已合并为「已翻译」，旧设置迁移
		if (["bulk", "online", "ai"].includes(legacyData.sourceFilter ?? "")) {
			legacyData.sourceFilter = "translated";
		}
		// 旧版关闭了免费腾讯通道的用户，升级后不自动启用新的免费通道。
		if (typeof data.useBilibili !== "boolean") data.useBilibili = data.useTransmart !== false;
		delete data.useTransmart;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		// 设置页翻译缓存：独立文件优先，缺失时迁移旧版 data.json 内嵌键。
		// 必须在启用翻译钩子之前载入，确保打开设置页时缓存命中、零翻译请求。
		const loadedSettingsTranslateCache = await this.storage.loadSettingsTranslateCache(data);
		if (loadedSettingsTranslateCache) {
			this.settings.settingsTranslateCache = loadedSettingsTranslateCache;
		}
		// 自适应数据源：旧版 mirrorSource（github/jsdelivr/ghproxy）统一迁移到 auto，
		// 并装配客户端：默认直连，仅网络受限时按能力降级并记忆可用通道。
		this.settings.mirrorSource = migrateMirrorSource(this.settings.mirrorSource);
		// 新增「原名 + 译名并列」显示模式并设为新默认：老用户沿用旧默认「中文译名优先」的，
		// 升级后一次性切到新默认；此后用户手动改回即保留，不再迁移（靠标记位识别）。
		if (!this.settings.nameDisplayBothDefaultApplied) {
			if (this.settings.nameDisplay === "translated") this.settings.nameDisplay = "both";
			this.settings.nameDisplayBothDefaultApplied = true;
		}
		this.dataSourceClient = createDataSourceClient({
			initialState: {
				mode: this.settings.mirrorSource,
				customBase: this.settings.mirrorCustomBase,
				stickyId: this.settings.activeSourceId,
				stickyAt: this.settings.activeSourceAt,
			},
			onStateChange: (s) => {
				if (this.settings.activeSourceId === s.stickyId && this.settings.activeSourceAt === s.stickyAt) return;
				this.settings.activeSourceId = s.stickyId;
				this.settings.activeSourceAt = s.stickyAt;
				this.saveSettings();
			},
			onNotice: (message) => new Notice(message),
		});
		setDataSourceClient(this.dataSourceClient);
		// 已装插件管理：旧数据缺字段/子字段不全时统一规范化，
		// 同时切断对 DEFAULT_SETTINGS.manage 的浅合并共享引用（否则改动会污染默认常量）。
		this.settings.manage = normalizeManageSettings(this.settings.manage);
		// 直链 Beta 跟踪表：旧数据缺字段/类型不对时兜底为空数组，避免遍历报错
		if (!Array.isArray(this.settings.betaPlugins)) this.settings.betaPlugins = [];
		// 版本固定表：旧数据缺失/类型不对时兜底为空对象（并切断对默认常量的共享引用）
		if (!this.settings.pluginVersionPins || typeof this.settings.pluginVersionPins !== "object") {
			this.settings.pluginVersionPins = {};
		}
		// 设置页即时机翻：用户开启则挂载钩子并载入缓存
		if (this.settings.translateSettingsEnabled) {
			// 设置页钩子可能先于异步缓存加载触发；先应用用户的免费通道偏好。
			this.translator.setUseBilibili(this.settings.useBilibili);
			this.translator.setUseMyMemory(this.settings.useMyMemory);
			this.ensureSettingsTranslator();
			this.settingsTranslator!.loadCache(this.settings.settingsTranslateCache);
			this.settingsTranslator!.enable();
		}
		// PERF-7：credentials 与 favorites 两个独立文件无依赖，并行读取缩短启动耗时。
		const [creds, loadedFavorites] = await Promise.all([
			this.storage.loadCredentials(),
			this.storage.loadFavorites(data),
		]);
		// 账号/密钥分离：敏感字段优先从独立 credentials.json 加载并覆盖 data.json 中的同名
		// 字段（旧版把密钥内联在主 data.json，升级后首次保存即迁移到 credentials.json）。
		if (creds) {
			for (const k of CREDENTIAL_KEYS) {
				(this.settings as unknown as Record<string, unknown>)[k] = creds[k];
			}
		}
		// 无论 credentials 是否存在，均剔除 data.json 内联的敏感字段，避免反复写回/泄露
		for (const k of CREDENTIAL_KEYS) {
			if (k in data) delete data[k];
		}
		// 个人收藏分离：优先从独立 favorites.json 加载并覆盖主 data.json 中的 favorites。
		// 旧版把 favorites 内联在主 data.json，升级后首次保存即迁移到 favorites.json。
		if (loadedFavorites) {
			this.settings.favorites = loadedFavorites;
		}
		// 无论 favorites.json 是否存在，均剔除 data.json 内联的 favorites 字段，避免反复写回
		if ("favorites" in data) delete data["favorites"];
		// 翻译缓存彻底解耦：译名/AI词典/洞察/覆盖率等已统一存于独立文件
		// translator-cache.json（见 loadTranslatorData / saveTranslatorCache）。
		// 此处把 data.json 内联的译名字段【一次性迁移】进独立文件并剔除，使 data.json
		// 只承载设置，不再冗余存放大体量译名（避免每次 saveData 重复序列化 1.9MB）。
		// 迁移是幂等的：独立文件已含完整数据时，仅用 data.json 补全缺失条目后删除内联。
		const dataHadTranslatorFields = !!(
			data._translatorCache || data._translatorAiDict ||
			data._translatorTMQueue || data._translatorTMApproved ||
			data._translatorPluginInsights || data._translatorCompareInsights ||
			data._translatorCoverageSnapshots || data._myMemoryBlockedDate ||
			data._seenPluginIds || data._lastListFetchAt
		);
		if (dataHadTranslatorFields) {
			await this.migrateTranslatorCacheFromData(data);
		}
		// 其余纯元数据字段（理论上已随上方迁移一并清除，这里兜底再删一次，防历史残留）。
		// 关键：this.settings 是上方 Object.assign({}, DEFAULT_SETTINGS, data) 的副本，
		// 里面同样带着这些内联字段；只删 data 不删 settings 的话，下次保存时
		// Object.assign(allData, this.settings) 又会把它们写回 data.json（曾致 1.4MB 死数据常驻）。
		let strippedLegacyInline = false;
		for (const k of LEGACY_INLINE_DATA_KEYS) {
			if (k in data) {
				delete data[k];
				strippedLegacyInline = true;
			}
			const settingsRecord = this.settings as unknown as Record<string, unknown>;
			if (k in settingsRecord) {
				delete settingsRecord[k];
				strippedLegacyInline = true;
			}
		}
		// 若本次发生了译名迁移或清理过内联残留，立即落盘瘦身版 data.json，
		// 避免依赖后续交互才触发保存——否则重载后 data.json 仍残留 1.9MB 译名直至下次改动。
		if (dataHadTranslatorFields || strippedLegacyInline) {
			await this._saveSettingsImmediate();
		}
		// 本地模型名迁移：历史默认值（all-MiniLM-L6-v2 → bge-small-zh-v1.5 →
		// multilingual-e5-small）逐代升级。当前默认换 e5-small 的原因：索引主体是
		// 英文原文而 query 是中文，bge-small-zh 为中文单语模型，跨语言召回接近随机。
		// 用户 data.json 可能仍存旧默认值，自动迁移到新默认；用户主动改成的其它模型名保留。
		if (typeof this.settings.embeddingLocalModel === "string") {
			const lm = this.settings.embeddingLocalModel.trim().toLowerCase();
			if (lm.includes("all-minilm-l6-v2") || lm.includes("bge-small-zh-v1.5")) {
				this.settings.embeddingLocalModel = DEFAULT_LOCAL_MODEL;
			}
		}
		// embeddingSource 默认值迁移：旧默认是 "keyword"（无本地向量），新默认是
		// "local"（vault-curate 同款，默认走本地 bge 向量）。已有用户存了 "keyword" 时
		// 自动迁移到 "local"，让本地语义/本地向量能力真正生效。
		if (this.settings.embeddingSource === "keyword") {
			this.settings.embeddingSource = "local";
		}
		// #6: 移动端语义搜索降级。上面 keyword→local 的迁移只针对「曾存储 keyword 的桌面老用户」，
		// 会把本地向量能力打开；但移动端全新安装（data 里根本没有 embeddingSource 键）应默认
		// "keyword"（零 WASM），避免 26MB WASM 弱网下载慢 + 模型推理吃内存拖垮 Obsidian。
		// 判定条件：移动端 && data 未显式存过 embeddingSource（即用户从未主动选择过）。
		if (!("embeddingSource" in data)) {
			let isMobile = false;
			try {
				isMobile = typeof Platform !== "undefined" && Platform.isMobile === true;
			} catch {
				isMobile = false;
			}
			if (isMobile) this.settings.embeddingSource = "keyword";
		}
	}

	/**
	 * 保存设置（带 300ms 防抖）。
	 * 视图交互（排序/筛选/搜索/埋点）会高频调用此方法，防抖将其合并。
	 * 设置页中修改配置时，请用 flushSaveSettings() 保证即时落盘。
	 */
	saveSettings() {
		this._saveSettingsDebounce();
	}

	/** 内部实际写盘 */
	private async _saveSettingsImmediate() {
		// 性能：直接复用内存权威对象 _data，不再每次保存整读 data.json
		const allData = this._data;
		Object.assign(allData, this.settings);
		// 账号/密钥分离：从主 data.json 抽离敏感字段，单独写入 credentials.json。
		// 内存中 this.settings 仍保留这些值供设置页读取；落盘时主 data.json 不含密钥。
		const creds = {} as Record<string, unknown>;
		for (const k of CREDENTIAL_KEYS) {
			creds[k] = (this.settings as unknown as Record<string, unknown>)[k];
			delete allData[k];
		}
		await this.storage.saveCredentials(creds as unknown as PluginCredentials);
		// 个人收藏分离：favorites 从主 data.json 抽离，单独写入 favorites.json。
		// 内存中 this.settings 仍保留该值供视图/卡片读取；落盘时主 data.json 不含收藏。
		const favorites = (this.settings as unknown as Record<string, unknown>).favorites;
		if (Array.isArray(favorites)) {
			await this.storage.saveFavorites(favorites as string[]);
			delete allData["favorites"];
		}
		// 设置页翻译缓存已独立成 settings-translate-cache.json，迁移后不再随 data.json 重写
		delete allData["settingsTranslateCache"];
		// 兜底：旧版内联译名字段永不回写 data.json（每份 1.4MB，会把设置保存拖慢上百毫秒）
		for (const k of LEGACY_INLINE_DATA_KEYS) {
			if (k in allData) delete allData[k];
		}
		await this.saveData(allData);
	}

	/** 立即落盘设置（设置页/收藏/对比等关键变更点调用） */
	async flushSaveSettings() {
		this._saveSettingsDebounce.cancel();
		await this._saveSettingsImmediate();
	}

	// ──────────────────────────────────────────
	// 已装插件管理（增强原生「设置 → 社区插件」页）
	// ──────────────────────────────────────────

	/**
	 * 启动设置页增强。全程容错：私有 API 缺失或抛错都只 warn 并放弃增强，
	 * 绝不因本功能影响原生设置页与插件主体。
	 */
	startSettingsIntegration(): void {
		try {
			if (this.settingsIntegration) return;
			if (!this.settings.manage.enabled) return;
			if (!asAppInternals(this.app).setting) {
				// 设置面板对象可能要等用户首次打开设置才创建（1.16 起设置是独立窗口）：
				// 早期直接 return 会让本次会话的增强（分组 / 备注 / 译名）永久失效，改为有限重试
				this.scheduleSettingsIntegrationRetry();
				return;
			}
			this.stopSettingsIntegrationRetry();
			this.settingsIntegration = new SettingsIntegrationController(
				this.app,
				this.createManageStore(),
				this.createCssStore(),
				{
				openPluginSettings: () => this.openPluginSettingsTab(),
				openManageGroups: (type) => this.openManageGroups(type),
				requestRenameSnippet: (baseName) => this.renameSnippetPrompt(baseName),
			},
			);
			this.settingsIntegration.start();
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 启动设置页增强失败（原生设置页不受影响）：", error);
		}
	}

	/** 开关切换或分组数据变更后重装配（设置面板调用） */
	refreshSettingsIntegration(): void {
		this.settingsIntegration?.stop();
		this.settingsIntegration = null;
		this.startSettingsIntegration();
	}

	/** app.setting 尚未创建时的有限重试（设置面板打开后创建）；0.5s × 120 ≈ 1 分钟 */
	private scheduleSettingsIntegrationRetry(): void {
		if (this._settingsIntegrationRetryTimer !== null) return;
		this._settingsIntegrationRetryTicks = 0;
		this._settingsIntegrationRetryTimer = window.setInterval(() => {
			this._settingsIntegrationRetryTicks++;
			if (asAppInternals(this.app).setting) {
				this.stopSettingsIntegrationRetry();
				this.startSettingsIntegration();
				return;
			}
			if (this._settingsIntegrationRetryTicks >= 120) this.stopSettingsIntegrationRetry();
		}, 500);
	}

	private stopSettingsIntegrationRetry(): void {
		if (this._settingsIntegrationRetryTimer !== null) {
			window.clearInterval(this._settingsIntegrationRetryTimer);
			this._settingsIntegrationRetryTimer = null;
		}
		this._settingsIntegrationRetryTicks = 0;
	}

	/** 打开本插件设置页（增强栏「管理分组」的落点） */
	openPluginSettingsTab(): void {
		try {
			const setting = asAppInternals(this.app).setting;
			setting?.open?.();
			setting?.openTabById?.(this.manifest.id);
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 打开插件设置页失败：", error);
		}
	}

	/** 按作用域构建统一分组数据端口（插件 / CSS） */
	createGroupManageStore(type: GroupManageType): GroupManageStore {
		const settings = this.settings.manage;
		const prefix = type === "css" ? "css" : "plugin";
		return {
			type,
			getGroups: () => settings[`${prefix}Groups`],
			getGroupColors: () => settings[`${prefix}GroupColors`],
			getMeta: () => settings[`${prefix}Meta`],
			saveGroups: (groups, colors) => {
				settings[`${prefix}Groups`] = groups;
				settings[`${prefix}GroupColors`] = colors;
				void this.flushSaveSettings();
				this.settingsIntegration?.requestRefresh();
			},
			getGroupOrder: () => settings[`${prefix}GroupOrder`] ?? [],
			saveGroupOrder: (order) => {
				settings[`${prefix}GroupOrder`] = order;
				void this.flushSaveSettings();
				this.settingsIntegration?.requestRefresh();
			},
			saveMeta: (id, patch) => {
				settings[`${prefix}Meta`] = setMeta(settings[`${prefix}Meta`], id, patch);
				void this.flushSaveSettings();
			},
			replaceMeta: (meta) => {
				settings[`${prefix}Meta`] = meta;
				void this.flushSaveSettings();
			},
		};
	}

	/** 弹窗管理分组（对齐参考插件的模态框交互） */
	openManageGroups(type: GroupManageType): void {
		try {
			const modal = new GroupManagementModal(this.app, this.createGroupManageStore(type));
			modal.open();
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 打开分组管理弹窗失败：", error);
			new Notice(pickLang("manage.groups.open.fail"));
		}
	}

	// ──────────────────────────────────────────
	// 直链 Beta 插件跟踪 + 更新闭环（P0）
	// ──────────────────────────────────────────

	/** 一次成功直链安装后记录来源，使该插件/主题可被回头更新（按 id 幂等 upsert，冻结态保留） */
	recordBetaInstall(info: InstalledInfo): void {
		const list = this.settings.betaPlugins.slice();
		const idx = list.findIndex((e) => e.id === info.id && (e.kind ?? "plugin") === info.kind);
		const entry: BetaPluginEntry = {
			id: info.id,
			name: info.name || info.id,
			rootUrl: info.rootUrl,
			installedVersion: info.version,
			frozen: idx >= 0 ? list[idx].frozen : false,
			kind: info.kind,
			release: info.release,
			releaseTag: info.releaseTag,
		};
		if (idx >= 0) list[idx] = entry;
		else list.push(entry);
		this.settings.betaPlugins = list;
		void this.flushSaveSettings();
		// 评测台账：直链安装不一定在搜索视图里发生（命令面板 / ribbon 菜单即可触发），
		// 此时既没有 installed-watch 的目录 diff，也没有任何人记账 —— 必须在这里直接写，
		// 否则足迹表里该插件的「首次安装 / 最近动态」永远是「—」。
		// 主题不计入插件足迹（台账是插件维度的）。
		if (info.kind === "plugin") {
			void this.recordInstallDiff(new Set([info.id]), new Set());
		}
		// 主视图「直链」页签即时显示新装的那条（若当前正停留在该页签）
		this.refreshOpenViews();
	}

	/** 打开直链安装模态框（插件 / 主题），安装成功回调由调用方提供 */
	openDirectInstall(kind: BetaKind, onInstalled?: (info: InstalledInfo) => void): void {
		new DirectInstallModal(this.app, kind, onInstalled).open();
	}

	/** 从跟踪表移除（仅移除记录，不卸载插件本身） */
	removeBetaPlugin(id: string): void {
		this.settings.betaPlugins = this.settings.betaPlugins.filter((e) => e.id !== id);
		void this.flushSaveSettings();
		this.refreshOpenViews(); // 主视图「直链」页签同步（若正停留在该页签）
	}

	/** 切换冻结态（冻结后不参与启动自动更新与「全部更新」） */
	setBetaFrozen(id: string, frozen: boolean): void {
		this.settings.betaPlugins = this.settings.betaPlugins.map((e) =>
			e.id === id ? { ...e, frozen } : e,
		);
		void this.flushSaveSettings();
		this.refreshOpenViews();
	}

	/** 更新单个直链 Beta 插件，并回写已装版本号 */
	async updateBetaPluginById(id: string): Promise<void> {
		const entry = this.settings.betaPlugins.find((e) => e.id === id);
		if (!entry) {
			new Notice(t("beta.notTracked", { name: id }));
			return;
		}
		if (Platform.isMobile) {
			new Notice(t("beta.mobileBlocked"));
			return;
		}
		try {
			const r = await updateBetaEntry(this.app, entry);
			if (r.updated) {
				// release 一并回写：源码树版本落后时更新会自动改道 Release，不回写下次又读回旧版本号
				const next = {
					...entry,
					installedVersion: r.manifest.version,
					release: r.release,
				};
				this.settings.betaPlugins = this.settings.betaPlugins.map((e) => (e.id === id ? next : e));
				void this.flushSaveSettings();
				new Notice(t("beta.updated", { name: entry.name || id, version: r.manifest.version }), 5000);
			} else {
				new Notice(t("beta.uptodate", { name: entry.name || id, version: r.manifest.version }), 5000);
			}
		} catch (err) {
			new Notice(t("beta.failed", { msg: err instanceof Error ? err.message : String(err) }), 8000);
		}
		this.refreshOpenViews();
	}

	/** 全部更新（设置页按钮）：逐条更新未冻结项并回写版本号 */
	async updateAllBetaPlugins(): Promise<void> {
		const res = await updateAllBetaPlugins(this.app, this.settings.betaPlugins, { silent: false });
		const byId = new Map(this.settings.betaPlugins.map((e) => [e.id, { ...e }]));
		for (const r of res.results) {
			if (r.updated && r.version) {
				const e = byId.get(r.id);
				if (e) {
					e.installedVersion = r.version;
					if (r.release !== undefined) e.release = r.release;
				}
			}
		}
		this.settings.betaPlugins = [...byId.values()];
		void this.flushSaveSettings();
		this.refreshOpenViews();
	}

	/** 启动自动更新（onload 调用，静默跑，仅在有变化时给一条汇总） */
	private runBetaAutoUpdate(): void {
		if (Platform.isMobile) return;
		const entries = this.settings.betaPlugins.filter((e) => !e.frozen);
		if (entries.length === 0) return;
		void updateAllBetaPlugins(this.app, entries, { silent: true })
			.then((res) => {
				if (res.updated > 0 || res.failed > 0) {
					new Notice(
						t("beta.updateAllDone", { total: String(res.total), updated: String(res.updated) }),
						6000,
					);
				}
				const byId = new Map(this.settings.betaPlugins.map((e) => [e.id, { ...e }]));
				for (const r of res.results) {
					if (r.updated && r.version) {
						const e = byId.get(r.id);
						if (e) e.installedVersion = r.version;
					}
				}
				this.settings.betaPlugins = [...byId.values()];
				void this.flushSaveSettings();
			})
			.catch(() => {});
	}

	/**
	 * 管理模块的数据端口实现：注入给 ui 层，使其无需反向依赖 app 层。
	 * 落盘统一走 flushSaveSettings（防抖取消 + 立即写），与全局设置保存口径一致。
	 */
	private createManageStore(): ManageStorePort {
		const pluginSettings = this.settings;
		const settings = pluginSettings.manage;
		const flushSave = () => { void this.flushSaveSettings(); };
		/** 高频路径（筛选态）用的防抖保存：合并连续变更，避免反复重写 data.json */
		const debouncedSave = () => this.saveSettings();
		const requestRefresh = () => this.settingsIntegration?.requestRefresh();
		const manifests = asAppInternals(this.app).plugins?.manifests ?? {};
		// ── 原生「已安装插件」列表的译名补翻（nameDisplay=both 时启用）──
		// 同一插件只翻一次：在途去重 + 失败记忆；并发上限 2 避免一次打开设置页打爆免费通道；
		// 译文到达后合并为一次列表刷新（60ms 防抖）。
		const translator = this.translator;
		const translatePending: string[] = [];
		const translateInFlight = new Set<string>();
		const translateFailed = new Set<string>();
		let translateActive = 0;
		let translateRefreshTimer: number | null = null;
		const scheduleListRefresh = () => {
			if (translateRefreshTimer !== null) return;
			translateRefreshTimer = window.setTimeout(() => {
				translateRefreshTimer = null;
				// 只回填译名小字：不整行重建，避免打断正在编辑的备注输入框
				this.settingsIntegration?.requestNameTranslationRefresh();
			}, 60);
		};
		const pumpNameTranslations = () => {
			while (translateActive < 2 && translatePending.length > 0) {
				const id = translatePending.shift();
				if (id === undefined) break;
				const manifest = manifests[id];
				translateActive++;
				void translator
					.translatePlugin({
						id,
						name: typeof manifest?.name === "string" && manifest.name ? manifest.name : id,
						description: typeof manifest?.description === "string" ? manifest.description : "",
						author: typeof manifest?.author === "string" ? manifest.author : "",
					})
					.then((result) => {
						// original 兜底 = 没译出来，本会话不再反复请求
						if (!result || result.source === "original" || !result.translatedName) {
							translateFailed.add(id);
						}
					})
					.catch((e: unknown) => {
						translateFailed.add(id);
						logger.warn("[Chinese Plugin Market] 已安装插件译名补翻失败：", e);
					})
					.finally(() => {
						translateActive--;
						translateInFlight.delete(id);
						scheduleListRefresh();
						pumpNameTranslations();
					});
			}
		};
		return {
			get settings() {
				return settings;
			},
			get nameDisplay() {
				return pluginSettings.nameDisplay;
			},
			cachedTranslatedName(id: string): string | undefined {
				const r = translator.cache[id];
				if (!r || r.source === "original") return undefined;
				const name = (r.translatedName ?? "").trim();
				if (!name) return undefined;
				// 译名与原名相同（常见于已有中文名的插件被机翻回原样）→ 视为无译名，
				// 否则并列模式会把同一个名字显示两遍
				const orig = typeof manifests[id]?.name === "string" ? manifests[id].name.trim() : "";
				return orig && orig === name ? undefined : name;
			},
			originalName(id: string): string | undefined {
				const n = manifests[id]?.name;
				return typeof n === "string" && n.trim() ? n.trim() : undefined;
			},
			requestTranslatedName(id: string): void {
				if (translateInFlight.has(id) || translateFailed.has(id)) return;
				if (translator.cache[id]?.translatedName?.trim()) return;
				translateInFlight.add(id);
				translatePending.push(id);
				pumpNameTranslations();
			},
			saveGroups(groups, colors) {
				settings.pluginGroups = groups;
				settings.pluginGroupColors = colors;
				flushSave();
				requestRefresh();
			},
			saveMeta(id, patch) {
				settings.pluginMeta = setMeta(settings.pluginMeta, id, patch);
				flushSave();
			},
			replaceMeta(meta) {
				settings.pluginMeta = meta;
				flushSave();
			},
			saveFilterState(state) {
				settings.filterState = state;
				// 筛选态由搜索输入 / 重绘高频触发，走 300ms 防抖保存而非立即落盘：
				// 立即写会每次重写整份 data.json（实测 1.9MB），输入时明显卡顿。
				debouncedSave();
			},
			installedIds() {
				return Object.keys(manifests);
			},
		};
	}

	/** CSS 片段管理的数据端口实现（注入 settings-integration-controller 与设置页列表） */
	createCssStore(): CssStorePort {
		const settings = this.settings.manage;
		const app = this.app;
		const flushSave = () => { void this.flushSaveSettings(); };
		const requestRefresh = () => this.settingsIntegration?.requestRefresh();
		const refreshToggleCommands = () => this.refreshSnippetToggleCommands();
		const pendingToggles = new Map<string, Promise<boolean>>();
		return {
			get settings() {
				return settings;
			},
			saveCssGroups(groups, colors) {
				settings.cssGroups = groups;
				settings.cssGroupColors = colors;
				flushSave();
				requestRefresh();
			},
			saveCssMeta(id, patch) {
				settings.cssMeta = setMeta(settings.cssMeta, id, patch);
				flushSave();
				requestRefresh();
			},
			saveCssFilterState(state) {
				settings.cssFilterState = state;
				flushSave();
			},
			async refreshSnippets() {
				await refreshSnippets(app);
				// 文件名集合可能变了，命令名也要跟上
				refreshToggleCommands();
			},
			listSnippets() {
				return listSnippets(app);
			},
			async setSnippetEnabled(baseName, enabled) {
				// 同一片段的快速连续点击按顺序执行，避免旧的异步扫描结果覆盖新状态。
				const previous = pendingToggles.get(baseName) ?? Promise.resolve(true);
				const operation = previous
					.catch(() => false)
					.then(async () => {
						const ok = await setSnippetEnabled(app, baseName, enabled);
						// 平台层已刷新缓存；这里再从同一状态源重读一次 UI，保证计数、筛选、
						// 自渲染行 key 与原生状态都以最新快照为准。失败时这一步也会回滚显示。
						await refreshSnippets(app);
						requestRefresh();
						return ok;
					});
				pendingToggles.set(baseName, operation);
				try {
					return await operation;
				} finally {
					if (pendingToggles.get(baseName) === operation) pendingToggles.delete(baseName);
				}
			},
			async renameSnippet(oldBase, newBase) {
				// 与 createSnippet 对齐：renameSnippet 内部虽已有兜底校验（抛错），
				// 这里提前拦下并给用户可读提示，避免只剩控制台告警。
				if (!isValidSnippetBaseName(newBase)) {
					new Notice(pickLang("css.new.invalid"));
					return;
				}
				let stateSynced = true;
				try {
					stateSynced = await renameSnippet(app, oldBase, newBase);
				} catch (error) {
					logger.warn("[Chinese Plugin Market] 重命名 CSS 片段失败：", error);
					new Notice(pickLang("manage.file.rename.fail"));
					return;
				}
				// 文件已改名成功，但启用状态同步失败必须告知用户：
				// 否则片段会「悄悄变成未启用」，开关自己关掉且没有任何解释。
				if (stateSynced === false) {
					new Notice(pickLang("manage.file.rename.stateFail"));
				}
				// 同步元数据 key（平台层不碰 manage.cssMeta）
				const meta = settings.cssMeta;
				if (meta[oldBase]) {
					const next = { ...meta, [newBase]: meta[oldBase] };
					delete next[oldBase];
					settings.cssMeta = next;
					flushSave();
				}
				requestRefresh();
			},
			openSnippet(path) {
				openSnippetInDefaultApp(app, path);
			},
			replaceCssMeta(meta) {
				settings.cssMeta = meta;
				flushSave();
			},
			async createSnippet(baseName, content = "") {
				if (!isValidSnippetBaseName(baseName)) {
					new Notice(pickLang("css.new.invalid"));
					return;
				}
				await writeSnippet(app, baseName, content);
				await refreshSnippets(app);
				refreshToggleCommands();
				requestRefresh();
			},
			async deleteSnippet(baseName) {
				await deleteSnippet(app, baseName);
				// 元数据孤儿清理：移除已不存在的基名键
				const meta = settings.cssMeta;
				if (meta[baseName]) {
					const next = { ...meta };
					delete next[baseName];
					settings.cssMeta = next;
					flushSave();
				}
				await refreshSnippets(app);
				refreshToggleCommands();
				requestRefresh();
			},
			onManageGroups: () => this.openManageGroups("css"),
		};
	}

	/** 弹窗请求重命名 CSS 片段，确认后调用 store 层重命名（同步启用状态与元数据 key） */
	private renameSnippetPrompt(baseName: string): void {
		try {
			const modal = new SnippetRenameModal(this.app, baseName, (newBase) => {
				void this.createCssStore().renameSnippet(baseName, newBase);
			});
			modal.open();
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 打开 CSS 片段重命名弹窗失败：", error);
			new Notice(pickLang("manage.file.rename.fail"));
		}
	}

	/** 打开原生「设置 → 社区插件」页（已装插件管理的命令入口） */
	openCommunityPluginsSettings(): void {
		try {
			const setting = asAppInternals(this.app).setting;
			setting?.open?.();
			setting?.openTabById?.("community-plugins");
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 打开社区插件设置页失败：", error);
		}
	}

	/**
	 * 为每个已安装插件注册「切换插件：<名称>」命令。
	 * 始终排除自身——把自己禁用掉会导致市场直接消失，需要手动恢复。
	 */
	refreshPluginToggleCommands(): void {
		try {
			for (const id of this.pluginToggleCommandIds) this.removeCommand(id);
			this.pluginToggleCommandIds = [];

			const manifests = asAppInternals(this.app).plugins?.manifests ?? {};
			for (const [pluginId, manifest] of Object.entries(manifests)) {
				if (pluginId === this.manifest.id) continue;
				const rawName = manifest.name;
				const name = typeof rawName === "string" && rawName ? rawName : pluginId;
				const commandId = `toggle-plugin-${pluginId}`;
				this.addCommand({
					id: commandId,
					name: pickLang("manage.togglePlugin", { name }),
					callback: () => void this.toggleInstalledPlugin(pluginId, name),
				});
				this.pluginToggleCommandIds.push(commandId);
			}
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 注册插件切换命令失败：", error);
		}
	}

	/**
	 * 重扫 CSS 片段目录并刷新命令与已打开的设置页。
	 *
	 * 片段文件在配置目录里（不进 vault 文件树，也没有 create/delete 事件），
	 * 只能靠显式异步扫描；所有入口（启动、进入外观页、打开插件设置页）都走这里。
	 */
	async reloadCssSnippets(): Promise<void> {
		try {
			await refreshSnippets(this.app);
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 扫描 CSS 片段目录失败:", error);
		}
		this.refreshSnippetToggleCommands();
		this.settingsIntegration?.requestRefresh();
	}

	/**
	 * 为每个 CSS 片段注册「切换 CSS 片段：<名称>」命令（命令面板 / 快捷键启用禁用）。
	 * 片段无「自身」概念，无需排除。
	 */
	refreshSnippetToggleCommands(): void {
		try {
			for (const id of this.cssToggleCommandIds) this.removeCommand(id);
			this.cssToggleCommandIds = [];

			for (const snippet of listSnippets(this.app)) {
				const commandId = `toggle-css-${snippet.baseName}`;
				this.addCommand({
					id: commandId,
					name: pickLang("manage.toggleCss", { name: snippet.baseName }),
					callback: () => void this.toggleSnippetEnabled(snippet.baseName),
				});
				this.cssToggleCommandIds.push(commandId);
			}
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 注册 CSS 片段切换命令失败:", error);
		}
	}

	/** 切换单个 CSS 片段的启用状态 */
	private async toggleSnippetEnabled(baseName: string): Promise<void> {
		const enabled = isSnippetEnabled(this.app, baseName);
		await setSnippetEnabled(this.app, baseName, !enabled);
	}

	/**
	 * 切换单个插件的启用状态。
	 *
	 * 复用 applyProfileByIds 而不是另写一套：它内部走 enable/disablePluginAndSave，
	 * 双写 community-plugins.json 与运行时启用集，与卡片上的启用按钮口径一致
	 * （此前「重启后禁用失效」正是只改内存不写盘导致的）。
	 */
	async toggleInstalledPlugin(pluginId: string, name: string): Promise<void> {
		try {
			const plugins = asAppInternals(this.app).plugins;
			if (!plugins) return;
			const ep = plugins.enabledPlugins as unknown as Set<string> | string[] | undefined;
			const current = new Set(ep ?? []);
			const turningOn = !current.has(pluginId);
			const next = new Set(current);
			if (turningOn) next.add(pluginId);
			else next.delete(pluginId);

			await applyProfileByIds(this.app, current, next, this.manifest.id);
			new Notice(
				turningOn
					? pickLang("manage.toggled.on", { name })
					: pickLang("manage.toggled.off", { name })
			);
		} catch (error) {
			logger.warn("[Chinese Plugin Market] 切换插件启用状态失败：", error);
			new Notice(pickLang("manage.toggle.fail", { name }));
		}
	}

	private async loadTranslatorData(allData?: Record<string, unknown>) {
		const data: Record<string, unknown> = allData ?? ((await this.loadData()) as Record<string, unknown>) ?? {};
		// 高维度解耦：译名缓存的唯一权威源是独立文件 translator-cache.json。
		// data.json 内联的 _translatorCache 等仅在「迁移未完成」的极少数场景下残留，
		// 此时 mergeTranslatorCache 会把它并入独立文件后再剔除（见 loadSettings 迁移），
		// 故此处正常情况下只信独立文件，不再与 data.json 做运行时并集（避免双写脆弱性）。
		// 一次性兜底：若独立文件为空或缺失、且 data.json 仍有内联译名，则触发迁移合入，
		// 防止 loadSettings 迁移路径未跑时（如单独调用本方法）丢译名。
		let fileData = await this.storage.loadTranslatorCache();
		const dataHasLegacy =
			!!data._translatorCache || !!data._translatorAiDict ||
			!!data._translatorPluginInsights || !!data._translatorCompareInsights ||
			!!data._translatorCoverageSnapshots || !!data._myMemoryBlockedDate ||
			data._seenPluginIds != null || data._lastListFetchAt != null;
		if ((!fileData || Object.keys(fileData.cache ?? {}).length === 0) && dataHasLegacy) {
			await this.migrateTranslatorCacheFromData(data);
			// 迁移已把内联译名合入独立文件，重新读取以获得完整权威数据
			fileData = await this.storage.loadTranslatorCache();
		}
		// 种子译名库（随插件分发，作者导出快照）：新用户/本地文件为空时立即有译名，
		// 不再首屏全英文。合并策略：种子作基础层，本地运行时文件作覆盖层（用户优先），
		// 二者并集后注入 translator——用户产生的译名永不被动种子覆盖。
		const seed = await this.storage.loadSeededTranslatorCache();
		const fileCache: Record<string, TranslateResult> = fileData?.cache ?? {};
		const fileAiDict: Record<string, DictEntry> = fileData?.aiDict ?? {};
		const cache: Record<string, TranslateResult> = {
			...seed?.cache,
			...fileCache,
		};
		// 缩水守卫基准：记录合并后条数（写回缩水超 50% 时 storage 拒写，2026-09-20 事故防线）
		this.storage.noteTranslatorCacheLoaded?.(Object.keys(cache).length);
		const aiDict: Record<string, DictEntry> = {
			...seed?.aiDict,
			...fileAiDict,
		};
		this.translator.loadData({
			cache,
			aiDict,
			tmQueue: undefined,
			tmApproved: undefined,
			myMemoryBlockedDate: fileData?.myMemoryBlockedDate ?? "",
			pluginInsights: (fileData?.pluginInsights as LoadDataRaw["pluginInsights"]) ?? {},
			compareInsights: (fileData?.compareInsights as LoadDataRaw["compareInsights"]) ?? {},
			coverageSnapshots: fileData?.coverageSnapshots ?? [],
		});
		// 跨会话恢复列表拉取时间（修复：原 lastListFetchAt 是视图内存字段，重启归零
		// 导致 isListStale(0, now, 6h) 恒真 → 每次启动都强制重拉列表 + 重译可见项）
		this.lastListFetchAt = fileData?.lastListFetchAt ?? 0;
		// 已「见过」的插件 id 集合（产品改进 #16 跨会话落盘，避免重启后误报全量新插件）
		this.seenPluginIds = new Set(fileData?.seenPluginIds ?? []);
		// 首次见时间戳映射（卡片「新」标记 + 「上线」维度筛选用）。
		// 字段语义：>0 = 该插件首次进入清单的真实时刻（ms）；0 = 基线旧插件（历史兼容值，不报新）。
		// 新插件（运行时 diff 出 newIds）会被标为 now（>0）；存量老插件保持 0 = 不视为"新上线"。
		const restoredFirstSeen = fileData?.firstSeenIds ?? {};
		this.firstSeenMap = new Map(Object.entries(restoredFirstSeen).map(([k, v]) => [k, Number(v)]));
		if (this.firstSeenMap.size === 0 && this.seenPluginIds.size > 0) {
			for (const id of this.seenPluginIds) this.firstSeenMap.set(id, 0);
		}
		if (this.settings.secretId && this.settings.secretKey) {
			this.translator.setApiConfig({
				secretId: this.settings.secretId,
				secretKey: this.settings.secretKey,
				region: this.settings.region,
			});
		}
		this.translator.setUseMyMemory(this.settings.useMyMemory);
		this.translator.setUseBilibili(this.settings.useBilibili);
		// 同步百度机器翻译配置（需 appid + 密钥齐备才启用，否则留空走其它来源）
		if (this.settings.baiduAppId && this.settings.baiduKey) {
			this.translator.setBaiduConfig({
				appId: this.settings.baiduAppId,
				key: this.settings.baiduKey,
			});
		}
		// 同步自托管翻译源（DeepLX / LibreTranslate）；空列表清空，行为完全不变
		this.translator.setSelfHostedTranslators(this.settings.selfHostedTranslators);
		// 从 settings 同步 AI 配置（与腾讯配置同款处理）。
		// 若不在此同步，translator.aiConfig 冷启动为 null，hasAI() 为假，
		// 导致已配置 API Key 的用户重启后 AI 翻译/搜索静默失效，直至打开设置页才恢复。
		if (isAISearchUsable(this.settings.aiSearchEnabled, this.settings.aiSearchBaseURL, this.settings.aiSearchApiKey)) {
			this.translator.setAIConfig({
				baseURL: this.settings.aiSearchBaseURL,
				apiKey: this.settings.aiSearchApiKey,
				model: this.settings.aiSearchModel,
				embedding: {
					source: this.settings.embeddingSource,
					baseURL: this.settings.embeddingBaseURL,
					apiKey: this.settings.embeddingApiKey,
					model: this.settings.embeddingModel,
					localModel: this.settings.embeddingLocalModel,
					localWasmPaths: this.settings.embeddingLocalWasmPaths,
					localRemoteHost: this.settings.embeddingRemoteHost,
				},
			});
		}
	}

	/**
	 * 一次性迁移：把 data.json 内联的译名/缓存字段并入独立文件 translator-cache.json，
	 * 使 data.json 彻底只承载设置。幂等：以「独立文件 ∪ data.json 内联」补全写回独立文件，
	 * 不覆盖独立文件已有的更完整数据。
	 *
	 * 调用方（loadSettings）负责在调用后从 data 对象剔除这些内联键；本方法只负责
	 * 把数据落到独立文件这一权威源，并兼容「独立文件尚未生成」的首次升级场景。
	 *
	 * @param data 主 data.json 落盘对象（会被读取内联译名，但不在此修改）
	 */
	private async migrateTranslatorCacheFromData(data: Record<string, unknown>): Promise<void> {
		try {
			const existing = (await this.storage.loadTranslatorCache()) ?? {
				cache: {}, aiDict: {}, pluginInsights: {}, compareInsights: {},
				coverageSnapshots: [], myMemoryBlockedDate: "", seenPluginIds: [], lastListFetchAt: 0,
			};
			const merged = {
				cache: {
					...(data._translatorCache as Record<string, TranslateResult> ?? {}),
					...existing.cache,
				},
				aiDict: {
					...(data._translatorAiDict as Record<string, DictEntry> ?? {}),
					...existing.aiDict,
				},
				pluginInsights: {
					...(data._translatorPluginInsights as Record<string, unknown> ?? {}),
					...(existing.pluginInsights ?? {}),
				},
				compareInsights: {
					...(data._translatorCompareInsights as Record<string, unknown> ?? {}),
					...(existing.compareInsights ?? {}),
				},
				coverageSnapshots: existing.coverageSnapshots ?? [],
				myMemoryBlockedDate: existing.myMemoryBlockedDate ||
					(data._myMemoryBlockedDate as string) || "",
				seenPluginIds: existing.seenPluginIds?.length
					? existing.seenPluginIds
					: (Array.isArray(data._seenPluginIds) ? (data._seenPluginIds as string[]) : []),
				lastListFetchAt: existing.lastListFetchAt ||
					(typeof data._lastListFetchAt === "number" ? data._lastListFetchAt : 0),
			};
			await this.storage.saveTranslatorCache(merged);
			logger.debug(
				`[Chinese Plugin Market] 已把 data.json 内联译名迁移至 translator-cache.json（合并后 ${Object.keys(merged.cache).length} 条）。`
			);
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 译名迁移到独立文件失败（不影响本次启动，下个 reload 会重试）：", e);
		}
	}

	/**
	 * 加载随插件分发的离线分类索引 plugin-tags.json（方案 A）。
	 * 与批量词典同目录（插件根）。缺失/解析失败时静默降级（分类 Tab 显示空提示）。
	 */
	private async loadPluginTags() {
		const fileName = "plugin-tags.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) {
				return;
			}
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				this.translator.setPluginTags(parsed as PluginTagMap);
				this.buildPluginTagMap();
				// T4(#7): 分类标签就绪，通知视图刷新 facet（首屏可能早于标签加载完成）
				this.onPluginTagsLoaded?.();
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 加载分类索引失败，已跳过：`, e);
		}
	}

	/**
	 * 加载随插件分发的插件上线日期索引 plugin-release-dates.json（「上线」维度用）。
	 * 内容 = 每个插件首次进入官方社区市场的真实时间（ms），由构建期脚本从
	 * obsidian-releases 的 git history 解析生成。缺失/解析失败时静默降级（「上线」维度无数据）。
	 */
	private async loadReleaseDates() {
		const fileName = "plugin-release-dates.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) return;
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const map = new Map<string, number>();
				for (const [id, ts] of Object.entries(parsed)) {
					const n = Number(ts);
					if (typeof id === "string" && id && Number.isFinite(n)) map.set(id, n * 1000); // 秒→ms
				}
				// 注入到已打开的视图并触发重渲染（视图未创建时其 onOpen 会自然读到空 Map，
				// 上线维度此时为空数据，下次重载插件即生效——属一次性降级，影响极小）
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
					const view = leaf.view;
					if (view instanceof ChinesePluginMarketView) {
						view.releaseDatesMap = map;
						// 必须重跑排序/筛选管线，否则「上线/更新」维度对列表的过滤排序不会生效
						// （invalidateAndRender 只重绘既有 visibleList，不重算）。
						view.renderPluginList(false);
					}
				}
				logger.debug(`[Chinese Plugin Market] 已加载 ${map.size} 个插件上线日期`);
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 加载插件上线日期失败，已跳过：`, e);
		}
	}

	/**
	 * 加载随插件分发的「中文生态」人工精修清单 plugin-chinese-ecosystem.json。
	 * 内容 = 算法漏掉/误判后人工校正的插件 id（{ id: true }）。运行时判定 =
	 * chinese-ecosystem.ts 的算法信号 ∪ 本清单。缺失/解析失败静默降级（仅算法兜底）。
	 */
	private async loadChineseEcosystem() {
		const fileName = "plugin-chinese-ecosystem.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) return;
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const set = new Set<string>(Object.keys(parsed));
				this.chineseEcoSet = set;
				// 注入已打开的视图并触发重渲染（视图未创建时 onOpen 自然读到 Set）
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
					const view = leaf.view;
					if (view instanceof ChinesePluginMarketView) {
						view.chineseEcoSet = set;
						// 必须重跑管线：中文生态筛选/排序依赖此集合（见 filter.ts）
						view.renderPluginList(false);
					}
				}
				logger.debug(`[Chinese Plugin Market] 已加载 ${set.size} 个中文生态插件`);
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 加载中文生态清单失败，已跳过：`, e);
		}
	}

	/**
	 * 加载随插件分发的「插件依赖」数据集 plugin-deps.json。
	 *
	 * 内容 = 插件 id → 依赖边列表（人工精修打底 + 离线自动检测补长尾）。
	 * 缺失 / 解析失败 / schema 不匹配一律静默降级：依赖提示整体消失，
	 * 绝不影响市场本身（这是锦上添花的能力，不能反过来拖垮主流程）。
	 */
	private async loadPluginDeps(): Promise<void> {
		const fileName = "plugin-deps.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) return;
			const graph = DepGraph.parse(await adapter.read(fullPath));
			if (!graph) return;
			this.pluginDeps = graph;
			// 已打开的视图重渲染一次，使详情区块 / 卡片徽标即时生效
			this.refreshOpenViews();
			logger.debug("[Chinese Plugin Market] 已加载插件依赖数据集");
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 加载插件依赖数据集失败，已跳过：", e);
		}
	}

	/**
	 * 加载随插件分发的「竹林中国系列」清单 plugin-bamboo-series.json。
	 * 内容 = 开发者自维护的系列插件 id（{ id: true }）。缺失/解析失败静默降级（系列维度无数据）。
	 */
	private async loadBambooSeries() {
		const fileName = "plugin-bamboo-series.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) return;
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const set = new Set<string>(Object.keys(parsed));
				this.bambooSeriesSet = set;
				// 注入已打开的视图并触发重渲染
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
					const view = leaf.view;
					if (view instanceof ChinesePluginMarketView) {
						view.bambooSeriesSet = set;
						// 必须重跑管线：系列筛选/羽鳞精选置顶都依赖这些集合（见 filter.ts）
						view.renderPluginList(false);
					}
				}
				logger.debug(`[Chinese Plugin Market] 已加载 ${set.size} 个竹林系列插件`);
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 加载竹林系列清单失败，已跳过：`, e);
		}
	}

	/**
	 * 加载随插件分发的「羽鳞精选」清单 plugin-yulin-picks.json。
	 * 内容 = 开发者自维护的精选插件 id（{ id: true }）。缺失/解析失败静默降级（系列维度无数据）。
	 */
	private async loadYulinPicks() {
		const fileName = "plugin-yulin-picks.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			if (!(await adapter.exists(fullPath))) return;
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				const set = new Set<string>(Object.keys(parsed));
				this.yulinPicksSet = set;
				// 注入已打开的视图并触发重渲染
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
					const view = leaf.view;
					if (view instanceof ChinesePluginMarketView) {
						view.yulinPicksSet = set;
						// 关键修复：羽鳞精选置顶排序在 filter.ts 的管线里，
						// invalidateAndRender 只重绘既有 visibleList，不重跑管线，
						// 导致清单晚于首屏加载时精选插件无法置顶（偶发）。改重跑管线。
						view.renderPluginList(false);
					}
				}
				logger.debug(`[Chinese Plugin Market] 已加载 ${set.size} 个羽鳞精选插件`);
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 加载羽鳞精选清单失败，已跳过：`, e);
		}
	}

	/** 加载官方推荐清单（plugin-recommend.json），种子为羽鳞君的全部插件 */
	private async loadPluginRecommend() {
		const fileName = "plugin-recommend.json";
		try {
			const adapter = this.app.vault.adapter;
			const fullPath = `.obsidian/plugins/${this.manifest.id}/${fileName}`;
			// 不依赖 adapter.exists（部分环境下对 .obsidian 目录探测不稳定），
			// 直接尝试读取，失败（含文件不存在）再走兜底。
			const text = await adapter.read(fullPath);
			const parsed = JSON.parse(text) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				if (typeof parsed.title === "string" && parsed.title.trim()) {
					this.recommendedTitle = parsed.title.trim();
				}
				const ids: string[] = Array.isArray(parsed.ids)
					? parsed.ids.filter((id: unknown) => typeof id === "string")
					: [];
				if (ids.length > 0) {
					this.recommendedIds = new Set(ids);
					return;
				}
			}
		} catch (e: unknown) {
			logger.warn(`[Chinese Plugin Market] 读取推荐清单失败，回退内置清单：`, e);
		}
		// 兜底：用编译进包的清单，保证首页「官方推荐」区始终可用
		this.recommendedIds = new Set(ChinesePluginMarketPlugin.FALLBACK_RECOMMENDED_IDS);
		if (this.recommendedTitle === "官方推荐") {
			this.recommendedTitle = ChinesePluginMarketPlugin.FALLBACK_RECOMMENDED_TITLE;
		}
	}


	/** 内部实际写盘（不做防抖）。flushVault=true 时同步写 TM 笔记（依赖 vault adapter）；卸载路径传 false 跳过，避免 onunload 时序不可靠导致落盘失败（#31）。 */
	private async _saveTranslatorDataImmediate(flushVault = true) {
		// 先把内存中变更的 TM 条目写盘到 vault 笔记（human 校正/反馈标记等同步来源）
		if (flushVault) await this.flushTMVault();
		// 翻译缓存独立成 translator-cache.json，避免大对象随主 data.json 整体重写
		//（缩小写盘频率与损坏面；升级/迁移互不污染用户态设置）。
		const translatorData = this.translator.getData();
		const persistCache: Record<string, (typeof translatorData.cache)[string]> = {};
		const fingerprintParts: string[] = [];
		for (const [id, r] of Object.entries(translatorData.cache)) {
			if (r.source !== "original" && !this.translator.deviceTranslations?.owns(r)) {
				persistCache[id] = r;
				// 指纹纳入影响落盘内容的关键字段（id/source/译文），捕捉内容变化
				fingerprintParts.push(id, r.source, r.translatedName, r.translatedDesc);
			}
		}
		// 其它字段用「计数 + 长度」近似指纹（避免全量 stringify）
		fingerprintParts.push(
			String(Object.keys(translatorData.aiDict).length),
			String(Object.keys(translatorData.pluginInsights).length),
			String(Object.keys(translatorData.compareInsights).length),
			String(translatorData.coverageSnapshots.length),
			translatorData.myMemoryBlockedDate ?? "",
			String(this.seenPluginIds.size),
			String(this.lastListFetchAt),
		);
		// PERF-5：内容与上次落盘一致则跳过序列化+写盘（防抖只合并频率，不降单次成本）
		const fingerprint = contentHash(fingerprintParts);
		if (fingerprint === this._lastTranslatorFingerprint) return;
		await this.storage.saveTranslatorCache({
			cache: persistCache,
			aiDict: translatorData.aiDict,
			pluginInsights: translatorData.pluginInsights,
			compareInsights: translatorData.compareInsights,
			coverageSnapshots: translatorData.coverageSnapshots,
			myMemoryBlockedDate: translatorData.myMemoryBlockedDate ?? "",
			seenPluginIds: Array.from(this.seenPluginIds),
			lastListFetchAt: this.lastListFetchAt,
			firstSeenIds: Object.fromEntries(this.firstSeenMap),
		});
		// 仅写盘成功后更新指纹（失败则下次仍会重试写盘）
		this._lastTranslatorFingerprint = fingerprint;
	}

	/**
	 * 保存翻译缓存数据（带 800ms 防抖）。
	 * 数据加载阶段会被连续调用 12+ 次，防抖合并为一次 I/O。
	 */
	saveTranslatorData() {
		if (this._saveTranslatorDataTimer) window.clearTimeout(this._saveTranslatorDataTimer);
		this._saveTranslatorDataTimer = window.setTimeout(() => {
			this._saveTranslatorDataTimer = null;
			void this._saveTranslatorDataImmediate();
		}, 800);
	}

	/** 立即落盘翻译缓存（关闭插件或关键节点时调用） */
	async flushTranslatorData() {
		if (this._saveTranslatorDataTimer) {
			window.clearTimeout(this._saveTranslatorDataTimer);
			this._saveTranslatorDataTimer = null;
		}
		await this._saveTranslatorDataImmediate();
	}

	/** 清除已采纳（approved）TM：同时删除索引与对应 vault 笔记 */
	async clearApprovedTM() {
		const t = makeT();
		const ids = Object.keys(this.translator.tmApproved);
		if (ids.length === 0) {
			new Notice(t("notice.tmNoApproved"));
			return;
		}
		// 性能：分批并发删（与 seed 对称）
		const BATCH = 20;
		for (let i = 0; i < ids.length; i += BATCH) {
			await Promise.all(
				ids.slice(i, i + BATCH).map(async (id) => {
					await removeTMNote(this.noteStorage, id, this.tmFolderEffective());
					this.translator.removeTMApproved(id);
				})
			);
		}
		await this.flushTranslatorData();
		new Notice(t("notice.tmCleared", { n: String(ids.length) }));
	}

	/**
	 * 把内存中变更的 TM 条目写盘到 vault 笔记（human 校正/反馈标记等同步来源）。
	 * 在 _saveTranslatorDataImmediate 中调用，覆盖所有 translator 保存路径。
	 * 注意：tm-review 弹窗的晋升与 seed/clear 命令已直接写/删 vault，不依赖此机制。
	 */
	private async flushTMVault(): Promise<void> {
		// 写成功才从脏标记清除：若 vault 写入因锁定/卸载竞态失败，标记保留到下次 flush 重试，
		// 避免「脏标记已清空但笔记未落盘」导致的人工校正/flagged 标记静默丢失（T2/#2）。
		// 并发批量写盘（BATCH=20）：晋升/校正大批量时提速数倍；writeTMNote 的 createFolder
		// 已有并发竞态容错（translation-memory.ts 注释），worker 内独立 try/catch 保证单条失败不中断池。
		const dirty = this.translator.peekTMDirty();
		await mapWithConcurrency(dirty, 20, async (id) => {
			const e = this.translator.tmApproved[id];
			if (!e) {
				this.translator.clearTMDirty(id);
				return;
			}
			try {
				await writeTMNote(this.noteStorage, e, this.tmFolderEffective());
				this.translator.clearTMDirty(id);
			} catch (err: unknown) {
				logger.warn("[Chinese Plugin Market] 写入 TM 笔记失败，已保留待重试：", id, err);
			}
		});
		const removed = this.translator.peekTMRemoved();
		await mapWithConcurrency(removed, 20, async (id) => {
			try {
				await removeTMNote(this.noteStorage, id, this.tmFolderEffective());
				this.translator.clearTMRemoved(id);
			} catch (err: unknown) {
				logger.warn("[Chinese Plugin Market] 删除 TM 笔记失败，已保留待重试：", id, err);
			}
		});
	}

	/** 列出 TM 文件夹下全部 .md 笔记路径（含子目录），经 NoteStoragePort 适配 vault/adapter 双后端 */
	private async collectTMFiles(folder: string): Promise<string[]> {
		return this.noteStorage.listMarkdown(folder);
	}

	/**
	 * 启动双向回灌：把「插件翻译记忆库/」里 status=approved 的笔记解析回 tmApproved 索引。
	 * vault 笔记是权威，用户手编更新以笔记为准覆盖内存索引。
	 *
	 * 性能：快照 + 增量。
	 * - 首次（无快照）：全量扫描并落盘快照（含每条笔记的 mtime 与解析结果）。
	 * - 之后启动：先同步灌入快照（毫秒级、零文件 IO），再只核对「mtime 变化 / 新增 / 删除」
	 *   的少量笔记，未变的 6372 条直接信任快照，避免每次 reload 都重扫全 vault。
	 */
		private async scanVaultTM(): Promise<void> {
		const folder = this.tmFolderEffective(); // 生效路径（默认或用户自定义）
		// 只遍历 TM 文件夹子树（collectTMFiles 内部用 getAbstractFileByPath + 子树遍历，
		// 不调用 vault.getFiles/getMarkdownFiles 等枚举全 vault 的 API，避免 Vault Enumeration）。
		// 若极端环境下取不到文件夹对象，返回空集合；运行期新增/手编的 TM 笔记由
		// registerTMVaultEvents 的 create/delete 事件增量捕获，无需枚举全 vault。
		const files = await this.collectTMFiles(folder);
		// 进度：准备阶段（即使空文件夹也标记 done，避免加载页永远停在旧文案）
		this.tmProgress = { phase: "resolving", current: 0, total: files.length };
		if (files.length === 0) {
			this.tmProgress = { phase: "done", current: 0, total: 0 };
			return;
		}

		// ── 快速路径：同步灌入上次快照 ──
		const snapshot = await this.loadTMApprovedSnapshot();
		if (snapshot) {
			for (const id of Object.keys(snapshot.entries)) {
				this.translator.tmApproved[id] = snapshot.entries[id];
			}
			// 用快照记录的 path→id 映射初始化，供本次删除检测与写回快照使用
			this._lastTMIdsByPath = { ...snapshot.idsByPath };
		} else {
			this._lastTMIdsByPath = {};
		}
		this.tmProgress = { phase: "scanning", current: 0, total: files.length };

		// ── 增量核对：只处理变化的文件 ──
		const snapMtimes = snapshot?.mtimes ?? {};
		const pending: string[] = [];
		let unchangedCount = 0;
		// 6129 个 TM 笔记的 statMtime 若逐个 await 却不让出宏任务，Vite/Electron 下
		// 会形成 1.8 秒的连续微任务洪流（界面无法响应输入）。每 200 个让出一次主线程。
		const TM_SCAN_YIELD_EVERY = 200;
		for (let i = 0; i < files.length; i++) {
			const p = files[i];
			const prev = snapMtimes[p];
			const mtime = await this.noteStorage.statMtime(p);
			if (prev !== undefined && prev === mtime) {
				// mtime 未变：信任快照，跳过（占绝大多数）
				unchangedCount++;
			} else {
				pending.push(p); // 新增 / 修改 → 需重扫
			}
			if (i > 0 && i % TM_SCAN_YIELD_EVERY === 0) {
				await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
			}
		}
		// 删除检测：快照里记录过、但当前文件列表已不存在的笔记 → 从 tmApproved 移除
		if (snapshot) {
			const currentPaths = new Set(files);
			for (const p of Object.keys(snapMtimes)) {
				if (!currentPaths.has(p)) {
					const id = snapshot.idsByPath[p];
					if (id) delete this.translator.tmApproved[id];
				}
			}
		}

		// 快照已同步灌入 tmApproved，首屏译名已可用 → 立即解锁视图，避免重扫/写快照
		// 的大 IO 阻塞首屏（曾导致加载页停留很久）。增量重扫若有变化则放后台执行，
		// 完成后自动写回快照；首屏用已灌入的译名即可，不等待后台结果。
		this.tmProgress = { phase: "done", current: files.length, total: files.length };
		if (pending.length > 0) {
			const rescan = this.runIncrementalRescan(pending, snapMtimes, snapshot);
			if (snapshot) {
				// 有快照：译名已灌入 tmApproved，重扫放后台，不阻塞首屏（避免加载页久留）
				void rescan
					.catch((e) =>
						logger.error("[Chinese Plugin Market] TM 增量重扫失败（不影响已灌入译名）：", e),
					);
			} else {
				// 首次无快照：必须同步等重扫完成，否则 tmApproved 为空（无兜底译名）
				await rescan;
			}
		}
		logger.debug(`[Chinese Plugin Market] TM 快速路径：信任快照跳过 ${unchangedCount} 个未变文件`);
		return;
	}

	/**
	 * 后台增量重扫变化文件并更新快照（不阻塞首屏 tmApprovedReady）。
	 * 仅处理 mtime 变化/新增/删除的少量笔记；未变的信任快照。
	 */
	private async runIncrementalRescan(
		pending: string[],
		snapMtimes: Record<string, number>,
		snapshot: { version: 1; mtimes: Record<string, number>; idsByPath: Record<string, string>; entries: Record<string, TMEntry> } | null,
	): Promise<void> {
		// 若变化较多（metadataCache 可能尚未就绪），先短等让多数走内存路径
		const snapCount = snapshot ? Object.keys(snapshot.mtimes).length : 0;
		if (pending.length > snapCount * 0.1 || pending.length > 600) {
			await this.waitMetadataResolved(1500);
		}
		this.tmProgress = { phase: "indexing", current: 0, total: pending.length };
		const BATCH = 200; // 提高并发批次，加快回退读盘
		const newMtimes: Record<string, number> = { ...snapMtimes };
		for (let i = 0; i < pending.length; i += BATCH) {
			const batch = pending.slice(i, i + BATCH);
			await Promise.all(
				batch.map(async (p) => {
					const content = await this.noteStorage.readNote(p);
					const e = parseTMNote(content);
					newMtimes[p] = await this.noteStorage.statMtime(p);
					if (!e || !e.id) return;
					this._lastTMIdsByPath[p] = e.id;
					if (e.status === "approved") {
						// vault 笔记权威：以笔记为准覆盖内存索引（用户手编更新）
						this.translator.tmApproved[e.id] = e;
					} else {
						// 状态变化（如改为 suggested）：从已采纳层移除
						delete this.translator.tmApproved[e.id];
					}
				})
			);
			this.tmProgress = {
				phase: "indexing",
				current: Math.min(i + batch.length, pending.length),
				total: pending.length,
			};
		}

		logger.debug(
			`[Chinese Plugin Market] TM 增量重扫：待处理 ${pending.length} 篇`
		);

		// 落盘新快照（后台，不阻塞首屏）
		await this.saveTMApprovedSnapshot(newMtimes);
	}

	/** TM 已采纳快照（基线）：path→mtime 映射 + 解析结果，热启动免重扫全 vault */
	private get tmSnapshotFilePath(): string {
		const id = this.manifest?.id ?? "chinese-plugin-market";
		return `.obsidian/plugins/${id}/tm-approved-snapshot.json`;
	}
	/** TM 已采纳快照（增量）：仅记录自基线以来的少量变化，避免每次整库序列化 6372 条 */
	private get tmDeltaFilePath(): string {
		const id = this.manifest?.id ?? "chinese-plugin-market";
		return `.obsidian/plugins/${id}/tm-approved-delta.json`;
	}
	/** 已载入的基线 entries/mtimes/idsByPath，供增量落盘时计算 diff（无需再次读盘） */
	private _snapshotBaselineEntries: Record<string, TMEntry> | null = null;
	private _snapshotBaselineMtimes: Record<string, number> | null = null;
	private _snapshotBaselineIdsByPath: Record<string, string> | null = null;

	private async loadTMApprovedSnapshot(): Promise<{
		version: 1;
		mtimes: Record<string, number>;
		idsByPath: Record<string, string>;
		entries: Record<string, TMEntry>;
	} | null> {
		try {
			const baseline = await this.loadTMBaseline();
			if (!baseline) return null;
			// 缓存基线供落盘 diff 使用
			this._snapshotBaselineEntries = baseline.entries;
			this._snapshotBaselineMtimes = baseline.mtimes;
			this._snapshotBaselineIdsByPath = baseline.idsByPath;
			// 合并增量 delta（若有），得到完整快照
			const delta = await this.loadTMDelta();
			const entries = { ...baseline.entries };
			const mtimes = { ...baseline.mtimes };
			const idsByPath = { ...baseline.idsByPath };
			if (delta) {
				for (const k of Object.keys(delta.mtimesPatch)) mtimes[k] = delta.mtimesPatch[k];
				for (const k of Object.keys(delta.idsByPathPatch)) {
					if (delta.idsByPathPatch[k]) idsByPath[k] = delta.idsByPathPatch[k];
					else delete idsByPath[k];
				}
				for (const k of Object.keys(delta.entriesPatch)) entries[k] = delta.entriesPatch[k];
				for (const id of delta.removed) delete entries[id];
			}
			return { version: 1, mtimes, idsByPath, entries };
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 读取 TM 快照失败，将全量重扫：", e);
			return null;
		}
	}

	private async loadTMBaseline(): Promise<{
		version: 1;
		mtimes: Record<string, number>;
		idsByPath: Record<string, string>;
		entries: Record<string, TMEntry>;
	} | null> {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.tmSnapshotFilePath))) return null;
			const raw = await adapter.read(this.tmSnapshotFilePath);
			const data = JSON.parse(raw) as {
				version: 1;
				mtimes: Record<string, number>;
				idsByPath: Record<string, string>;
				entries: Record<string, TMEntry>;
			} | null;
			if (data?.version !== 1 || !data.entries) return null;
			return data;
		} catch {
			return null;
		}
	}

	private async loadTMDelta(): Promise<{
		mtimesPatch: Record<string, number>;
		idsByPathPatch: Record<string, string | null>;
		entriesPatch: Record<string, TMEntry>;
		removed: string[];
	} | null> {
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.tmDeltaFilePath))) return null;
			const raw = await adapter.read(this.tmDeltaFilePath);
			const data = JSON.parse(raw) as {
				mtimesPatch?: Record<string, number>;
				idsByPathPatch?: Record<string, string | null>;
				entriesPatch?: Record<string, TMEntry>;
				removed?: string[];
			} | null;
			if (!data || typeof data !== "object") return null;
			return {
				mtimesPatch: data.mtimesPatch ?? {},
				idsByPathPatch: data.idsByPathPatch ?? {},
				entriesPatch: data.entriesPatch ?? {},
				removed: data.removed ?? [],
			};
		} catch {
			return null;
		}
	}

	/**
	 * 增量落盘 TM 快照：
	 * - 无基线（首次/快照损坏）→ 写整库基线，清 delta。
	 * - 有基线 → 仅计算与基线的 diff，写出极小 delta 文件（变化的 entries/mtimes/idsByPath + 删除的 id），
	 *   不再整库序列化 6372 条 entries。delta 累积到阈值时折叠回基线（仍整库写，但极少触发）。
	 */
	private async saveTMApprovedSnapshot(mtimes: Record<string, number>): Promise<void> {
		try {
			const adapter = this.app?.vault?.adapter;
			// 插件已卸载（后台重扫在测试 teardown 后回调）时静默跳过，不告警
			if (!adapter || !this.translator) return;
			const entries = this.translator.tmApproved;
			const idsByPath = this._lastTMIdsByPath;
			if (!this._snapshotBaselineEntries || !this._snapshotBaselineMtimes) {
				// 首次：写整库基线并清空 delta
				await adapter.write(
					this.tmSnapshotFilePath,
					JSON.stringify({ version: 1, mtimes, idsByPath, entries })
				);
				await adapter.remove(this.tmDeltaFilePath).catch(() => {});
				// 深拷贝切断与实时 tmApproved 的引用共享：否则后续 mutate tmApproved
				// 会同步污染 baseline，使增量 diff 的 entriesPatch 恒为空、delta 机制失效。
				this._snapshotBaselineEntries = JSON.parse(JSON.stringify(entries)) as Record<string, TMEntry>;
				this._snapshotBaselineMtimes = { ...mtimes };
				this._snapshotBaselineIdsByPath = { ...idsByPath };
				return;
			}
			// 增量：计算与基线的 diff
			const baseEntries = this._snapshotBaselineEntries;
			const baseMtimes = this._snapshotBaselineMtimes;
			const baseIds = this._snapshotBaselineIdsByPath ?? {};
			const mtimesPatch: Record<string, number> = {};
			const idsByPathPatch: Record<string, string | null> = {};
			const entriesPatch: Record<string, TMEntry> = {};
			const removed: string[] = [];
			for (const k of Object.keys(mtimes)) {
				if (baseMtimes[k] !== mtimes[k]) mtimesPatch[k] = mtimes[k];
			}
			for (const k of Object.keys(idsByPath)) {
				if (baseIds[k] !== idsByPath[k]) idsByPathPatch[k] = idsByPath[k] ?? null;
			}
			for (const id of Object.keys(entries)) {
				// 内容比对（非引用比对）：避免条目被克隆后误判为变化而写入冗余 delta
				if (JSON.stringify(baseEntries[id]) !== JSON.stringify(entries[id])) {
					entriesPatch[id] = entries[id];
				}
			}
			for (const id of Object.keys(baseEntries)) {
				if (!(id in entries)) removed.push(id);
			}
			const deltaSize = Object.keys(mtimesPatch).length + Object.keys(idsByPathPatch).length +
				Object.keys(entriesPatch).length + removed.length;
			// 折叠阈值：delta 累积过大时重写基线并清空 delta（真实场景 6372 条，少量变动远不到此阈值）
			if (deltaSize > 2000) {
				await adapter.write(
					this.tmSnapshotFilePath,
					JSON.stringify({ version: 1, mtimes, idsByPath, entries })
				);
				await adapter.remove(this.tmDeltaFilePath).catch(() => {});
				// 深拷贝切断与实时 tmApproved 的引用共享（同首次保存路径，避免 delta 失效）
				this._snapshotBaselineEntries = JSON.parse(JSON.stringify(entries)) as Record<string, TMEntry>;
				this._snapshotBaselineMtimes = { ...mtimes };
				this._snapshotBaselineIdsByPath = { ...idsByPath };
				return;
			}
			// 写出极小 delta
			await adapter.write(
				this.tmDeltaFilePath,
				JSON.stringify({ mtimesPatch, idsByPathPatch, entriesPatch, removed })
			);
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 写入 TM 快照失败（不影响翻译，下次全量重扫）：", e);
		}
	}

	/** 最近一次 TM 扫描重建的 path→id 映射，供快照删除检测用 */
	private _lastTMIdsByPath: Record<string, string> = {};

	/** 等待 Obsidian 元数据缓存就绪；未就绪时 scanVaultTM 会退化成逐文件磁盘读（启动卡顿） */
	private waitMetadataResolved(timeoutMs = 2000): Promise<void> {
		const mc = this.app.metadataCache as unknown as {
			resolved?: boolean;
			on?: (e: string, cb: () => void) => void;
		};
		if (mc.resolved === true) return Promise.resolve();
		const on = mc.on;
		if (typeof on !== "function") return Promise.resolve();
		return new Promise((resolve) => {
			const timer = window.setTimeout(() => resolve(), timeoutMs);
			on.call(mc, "resolved", () => {
				window.clearTimeout(timer);
				resolve();
			});
		});
	}

	/** SQLite 向量库文件路径 */
	private get vectorStoreFilePath(): string {
		return `.obsidian/plugins/${this.manifest.id}/vector-index.sqlite`;
	}

	/** sql.js 的 WASM 运行时文件路径（随插件分发到插件目录） */
	private get sqlWasmFilePath(): string {
		return `.obsidian/plugins/${this.manifest.id}/sql-wasm.wasm`;
	}

	/** 旧版二进制索引路径（P3 格式，仅做一次性兼容读取迁移） */
	private get legacyVectorBinFilePath(): string {
		return `.obsidian/plugins/${this.manifest.id}/vector-index.bin`;
	}

	/** 旧版 JSON 索引路径（P3 之前格式，仅做一次性兼容读取迁移） */
	private get legacyVectorJsonFilePath(): string {
		return `.obsidian/plugins/${this.manifest.id}/vector-index.json`;
	}

	// ── 插件统计 / 趋势 / 列表缓存读写已抽离至 PluginStorage（plugin-storage.ts）──

	/** 初始化 SQLite 向量库（懒加载 sql-wasm，失败则禁用并降级重建）。 */
	private async ensureVectorStore(): Promise<SqliteVectorStore | null> {
		if (this.vectorStore) return this.vectorStore;
		if (this.vectorStoreInitFailed) return null; // 已失败过：本会话不再重试/刷屏
		const tEnsureVec = Date.now();
		const tWasmLoad = Date.now();
		try {
			const adapter = this.app.vault.adapter;
			if (!(await adapter.exists(this.sqlWasmFilePath))) {
				this.vectorStoreInitFailed = true;
				logger.debug(`[Chinese Plugin Market] ensureVectorStore 总耗时 ${Date.now() - tEnsureVec}ms`);
				logger.warn(
					"[Chinese Plugin Market] SQLite WASM 缺失（sql-wasm.wasm 未随插件分发），向量库禁用，回退内存索引。"
				);
				return null;
			}
			// 用 Obsidian adapter 读 wasm 字节（app:// 下无法直接 fetch 本地文件，绕开 CORS）
			const wasmBuf = await adapter.readBinary(this.sqlWasmFilePath);
			const wasm = new Uint8Array(wasmBuf);
			logger.debug(`[Chinese Plugin Market] 探针：wasm 字节读取 ${wasm.length}B，耗时 ${Date.now() - tWasmLoad}ms`);
			// Obsidian 沙箱可能无法 `import("sql.js")`（CJS 包无 ESM 导出）。失败即降级，
			// 不阻塞主功能；本会话不再重试。
			const tInit = Date.now();
			const sqlMod = await import("sql.js");
			const sql = await initSqlJsStatic(wasm, sqlMod);
			logger.debug(`[Chinese Plugin Market] 探针：initSqlJs 实例化耗时 ${Date.now() - tInit}ms`);
			const persist: PersistAdapter = {
				exists: (p) => adapter.exists(p),
				read: async (p) => new Uint8Array(await adapter.readBinary(p)),
				write: async (p, bytes) => {
					const ab = new ArrayBuffer(bytes.byteLength);
					new Uint8Array(ab).set(bytes);
					await adapter.writeBinary(p, ab);
				},
				// 盘上向量库损坏自愈：删除损坏文件后由 open 以空库重建
				delete: (p) => adapter.remove(p),
			};
			const tOpen = Date.now();
			this.vectorStore = await SqliteVectorStore.open(persist, this.vectorStoreFilePath, sql);
			logger.debug(`[Chinese Plugin Market] 探针：SqliteVectorStore.open（读库+建表）耗时 ${Date.now() - tOpen}ms`);
			logger.debug(`[Chinese Plugin Market] ensureVectorStore 总耗时 ${Date.now() - tEnsureVec}ms`);
			return this.vectorStore;
		} catch (e: unknown) {
			this.vectorStoreInitFailed = true;
			// 明确提示这是沙箱/打包限制（不是同步遗漏），且只提示一次
			logger.warn(
				"[Chinese Plugin Market] 初始化 SQLite 向量库失败，回退内存索引（本地语义搜索将降级；" +
					"这是 Obsidian 沙箱无法加载 sql.js 所致，非同步遗漏）：",
				(e as Error)?.message || e
			);
			this.vectorStore = null;
			return null;
		}
	}

	/**
	 * 查询本地向量能力就绪状态（供设置页提示）：
	 *   sqlWasm: sql-wasm.wasm 是否随插件分发
	 *   sqliteReady: SQLite 向量库是否已成功初始化
	 *   transformReady: 本地 embedding 运行时（@huggingface/transformers）是否可加载
	 */
	async getLocalVectorStatus(): Promise<{
		sqlWasm: boolean;
		sqliteReady: boolean;
		transformReady: boolean;
		bridgeInstalled: boolean;
		remoteHost: string;
		download: { status: string; loaded?: number; total?: number; error?: string };
	}> {
		const adapter = this.app.vault.adapter;
		let sqlWasm = false;
		try {
			sqlWasm = await adapter.exists(this.sqlWasmFilePath);
		} catch {
			sqlWasm = false;
		}
		const store = await this.ensureVectorStore();
		// transformers 已打包进 main.js（A 阶段），本地 embedding 能力恒定可用；
		// transformReady 反映「本地模型是否已成功预热」（localWarmupDone 且未失败）
		return {
			sqlWasm,
			sqliteReady: !!store,
			transformReady: this.localWarmupDone,
			// 下载通道可见性（用户要求「在某个位置显示是否安装」）：桥接未装配时
			// worker 直连会受浏览器 CORS 约束（镜像源必死），此处明示便于自检。
			bridgeInstalled: isWorkerFetchBridgeInstalled(),
			remoteHost: normalizeRemoteHost(this.settings.embeddingRemoteHost) ?? "",
			download: { ...this.localModelState },
		};
	}

	/** 本地 embedding worker 是否已预热（避免重复预热）。 */
	private localWarmupDone = false;
	/** 下载桥接的源可用性缓存（10 分钟 TTL）：避免对死源反复白等探针/分块超时。 */
	private bridgeSourceCache: { host: string; at: number } | null = null;

	/**
	 * 启动期本地模型预热（默认关闭，由设置 embeddingWarmupOnStartup 控制）。
	 *
	 * 默认不预热：进入界面后约 3 秒的那股明显卡顿（25MB WASM 编译 + 多线程 worker 派生 +
	 * 冷缓存下 135MB 模型下载）对多数几天不用一次 AI 搜索的用户是纯代价。首次搜索/向量检索
	 * 由 view-data.ts 的懒热路径覆盖，无需启动期预热。
	 *
	 * 仅当用户显式开启且机器能力足够时才在浏览器空闲时段推迟预热：
	 * - 低端机（hardwareConcurrency < 4）spawn 多线程 worker 更伤，跳过；
	 * - 用户开了省流量（navigator.connection.saveData），跳过；
	 * - 用 requestIdleCallback 在空闲时执行、最长等 30s，避免抢占启动体验。
	 */
	private scheduleLocalEmbeddingWarmup(): void {
		const s = this.settings;
		if (s.embeddingSource !== "local") return;
		if (!s.embeddingWarmupOnStartup) return;
		const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
		const cores = nav.hardwareConcurrency ?? 0;
		if (cores > 0 && cores < 4) return;
		if (nav.connection?.saveData) return;
		requestIdle(() => this.warmupLocalEmbedding(), 30000);
	}

	/**
	 * 预热本地 embedding worker（对齐 vault-curate 的 warmup）：
	 * 提前启动 worker + 加载 bge 模型，让首次本地语义搜索免于冷启动等待。
	 * 后台 fire-and-forget，失败静默；幂等（同会话只预热一次）。
	 */
	warmupLocalEmbedding(): void {
		if (this.localWarmupDone) return;
		this.localWarmupDone = true;
		const model = this.settings.embeddingLocalModel || DEFAULT_LOCAL_MODEL;
		void (async () => {
			try {
				// getShared 复用：与搜索共用同一 worker，预热后搜索直接命中
				const provider = new LocalEmbeddingProvider(undefined, model, this.settings.embeddingLocalWasmPaths || undefined, this.settings.embeddingRemoteHost || undefined);
				await provider.warmup();
				logger.debug("[Chinese Plugin Market] 本地 embedding 已预热（worker + 模型就绪）");
			} catch (e: unknown) {
				// 预热失败：重置标记，允许下次再试（不永久禁用）
				this.localWarmupDone = false;
				logger.debug("[Chinese Plugin Market] 本地 embedding 预热跳过：", (e as Error)?.message || e);
			}
		})();
	}

	/** 获取当前视图已加载的插件列表（视图未打开 / 数据未就绪时返回空）。 */
	private getViewPlugins(): PluginInfo[] {
		try {
			const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
			for (const leaf of leaves) {
				const view = leaf.view as ChinesePluginMarketView | null;
				if (view && view.plugins.length > 0) return view.plugins;
			}
		} catch {
			/* ignore */
		}
		return [];
	}

	/** 动态向量索引：列表更新 / 译文入库后防抖 30s 触发后台增量重建。
	 *  增量语义由 buildVectorIndex 保证（perIdHash 指纹：只 embed 新增/内容或译文变化的条目，
	 *  其余复用旧向量）；no-op 时 fieldsHash 快路零 embed、UI 无感。仅 local 模式生效。 */
	private indexRefreshTimer: number | null = null;
	/** 构建期间到达的刷新请求不能丢弃；当前构建完成后会再跑一次增量维护。 */
	private indexRefreshDirty = false;
	private indexRefreshDirtyReason = "构建期间发生变更";
	scheduleIndexRefresh(reason: string): void {
		if (this.settings.embeddingSource !== "local") return;
		// buildLocalIndexPromise 覆盖了“正在等待索引加载”的早期阶段，
		// localIndexState.status 覆盖了已经进入 embed 的阶段。两者任一成立都只标脏，
		// 由当前构建 finally 统一安排下一次维护，避免刷新请求静默丢失。
		if (this.buildLocalIndexPromise || this.localIndexState.status === "building") {
			this.indexRefreshDirty = true;
			this.indexRefreshDirtyReason = reason;
			return;
		}
		if (this.indexRefreshTimer !== null) window.clearTimeout(this.indexRefreshTimer);
		this.indexRefreshTimer = window.setTimeout(() => {
			this.indexRefreshTimer = null;
			if (this.buildLocalIndexPromise || this.localIndexState.status === "building") {
				this.indexRefreshDirty = true;
				this.indexRefreshDirtyReason = reason;
				return;
			}
			logger.debug(`[Chinese Plugin Market] 向量索引增量维护触发（${reason}）`);
			void this.buildLocalIndex(false);
		}, 30_000);
	}

	/**
	 * 保证「分类 → 向量索引」的启动加载 Promise 已存在，并返回它（幂等）。
	 *
	 * 存在意义（修复「每次重启 Obsidian 都全量重建索引」）：
	 * `vectorIndexLoadPromise` 原先只在 `onLayoutReady → initDeferredLoad` 里赋值，且排在
	 * 若干 await（TM 回灌等，注释称最长 2000ms）之后；而 `buildLocalIndex` 由「数据就绪」
	 * 回调在视图 onOpen 时无条件触发，几乎总是早于该赋值。此时
	 * `await this.vectorIndexLoadPromise` 等价于 `await null` —— 瞬间通过，`prevIdx` 为空，
	 * 于是把本可复用的落盘索引丢掉、全量重 embed；随后 `loadVectorIndex` 完成又把落盘索引
	 * 覆盖回来，这一遍全量构建纯属白做，且每次重启稳定复现。
	 *
	 * 本方法幂等：谁先调用谁触发加载，另一方复用同一个 Promise，不会重复加载。
	 * 分类必须先于向量索引恢复（分类字段参与 embedding 文本），顺序在此固定。
	 */
	private ensureVectorIndexLoaded(): Promise<void> {
		if (!this.pluginTagsLoadPromise) {
			this.pluginTagsLoadPromise = this.loadPluginTags();
		}
		if (!this.vectorIndexLoadPromise) {
			this.vectorIndexLoadPromise = this.pluginTagsLoadPromise.then(() => this.loadVectorIndex());
		}
		return this.vectorIndexLoadPromise;
	}

	/**
	 * 后台预建本地向量索引（A+B：设置页手动 / 数据就绪后自动共用）。
	 *
	 * 用本地 bge 模型对当前插件列表 embed → 构建 VectorIndex（含分类注入）→
	 * 写入 SQLite。已构建则直接返回（幂等）。正在构建时并发调用复用同一次。
	 * 进度写到 this.localIndexState，供设置页/视图轮询展示。
	 */
	async buildLocalIndex(force = false): Promise<void> {
		if (this.localIndexUnloadRequested) return;
		// 并发去重：复用同一次构建的 Promise，让重复调用等待结果而非直接 return（#26）
		if (this.buildLocalIndexPromise) {
			return this.buildLocalIndexPromise;
		}
		const plugins = this.getViewPlugins();
		if (plugins.length === 0) {
			// 无插件数据：保持 idle（不设 error 以免反复提示），仅在控制台提示一次
			if (this.localIndexState.status !== "done") {
				this.localIndexState = { status: "idle", progress: 0, total: 0 };
			}
			logger.warn("[Chinese Plugin Market] 预建本地索引：暂无插件数据（需先打开插件市场视图加载列表）。");
			return;
		}
		// 幂等改由 buildVectorIndex 的 fieldsHash 快路保证（内容未变零 embed）；
		// 旧的「条数相同即 return」会挡住「条数同但内容/译文变化」的增量重建，移除（动态索引）。

		const total = plugins.length;
		let doneCount = 0; // 真实已 embed 计数（增量构建时为增量条目数，分母对齐 total）
		// 注意区分两个“model”：
		// - localModelName 传给 LocalEmbeddingProvider（真实模型名，必须原样）；
		// - model 是索引身份 key，必须与搜索侧 AISearcher 的 embeddingIndexKey 结果一致，
		//   否则搜索会判定 model 不匹配 → 每次都全量重建。
		const localModelName = this.settings.embeddingLocalModel || DEFAULT_LOCAL_MODEL;
		const model = embeddingIndexKey({ source: "local", localModel: localModelName });
		const done = (s: "done" | "error", error?: string) => {
			this.localIndexState = {
				status: s,
				progress: total,
				total,
				message: s === "done" ? "本地向量索引构建完成" : undefined,
				error,
			};
		};

		const run = async (): Promise<void> => {
		try {
			// 必须走 ensureVectorIndexLoaded()：直接 await 可能为 null 的
			// vectorIndexLoadPromise 会瞬间通过（见该方法注释）→ prevIdx 为空 →
			// 丢掉落盘索引、每次重启全量重建。该方法保证 Promise 一定存在且已等待完成。
			await this.ensureVectorIndexLoaded();
			const base = new LocalEmbeddingProvider(undefined, localModelName, this.settings.embeddingLocalWasmPaths || undefined, this.settings.embeddingRemoteHost || undefined);
			// 时间片渐进构建（对齐 vault-curate 的 buildBM25Sliced）：每批 embed 后
			// yield 一次主线程，让 UI 能重绘并实时显示进度，避免一次性大任务冻结界面。
			const BATCH = 32;
			const YIELD_EVERY = 2; // 每 N 批 yield 一次，减少频繁调度开销
			const provider: EmbeddingProvider = {
				name: "local-progress",
				embed: async (texts) => {
					if (this.localIndexUnloadRequested) {
						throw new Error("本地向量索引构建因插件卸载而停止");
					}
					// 懒进状态：no-op 增量维护（fieldsHash 命中、零 embed）不该让 UI 闪「构建中」
					if (this.localIndexState.status !== "building") {
						this.localIndexState = { status: "building", progress: 0, total };
					}
					const out: number[][] = [];
					for (let i = 0; i < texts.length; i += BATCH) {
						const chunk = texts.slice(i, i + BATCH);
						const vecs = await base.embed(chunk);
						out.push(...vecs);
						doneCount += chunk.length;
						this.localIndexState.progress = Math.min(total, doneCount);
						// 时间片让位：批量推进时 UI 保持响应、进度实时刷新
						if ((i / BATCH) % YIELD_EVERY === 0) {
							await new Promise<void>((r) => window.setTimeout(r, 0));
						}
					}
					return out;
				},
			};

			const indexPlugins: IndexPlugin[] = plugins.map((p) => {
				const tag = this.translator.getAllPluginTags()[p.id];
				// 双语索引：中文译文进索引文本（中文 query 主对齐面）；译文更新经指纹触发增量重 embed
				const tr = this.translator.cache[p.id];
				const hasTr = tr && tr.source !== "original";
				return {
					id: p.id,
					name: p.name,
					description: p.description,
					category: tag?.category,
					tags: tag?.tags,
					nameZh: hasTr ? tr.translatedName : undefined,
					descZh: hasTr ? tr.translatedDesc : undefined,
				};
			});
			// categorySchemaVersion 必须与 vectorRecallScores 的 needBuild 判断一致
			// （用 tagService.getSchemaVersion()），否则每次搜索都因版本不匹配而全量重建索引 → 慢。
			const schemaVer = this.translator.getCategorySchemaVersion();
			// 把当前索引作为 prevIndex 传入，启用增量 embed（只 embed 新增/内容变化的 id，
			// 未变的复用旧向量），与 saveVectorIndex 的增量写盘配合，避免每次全量重建。
			// 动态全量构建：可复用旧向量种子 + 每 embed 一片实时发布部分索引（partial），
			// 搜索侧遇 partial 直接用不重建 → 构建期间搜索即可用、索引可见地生长。
			// force（设置页手动重建）= 丢弃旧索引全量重 embed；否则增量（perIdHash 复用未变条目）。
			const prevIdx = force ? null : this.translator.getVectorIndex();
			const prevVecById = new Map<string, number[] | Float32Array>();
			if (prevIdx && prevIdx.model === model) {
				prevIdx.ids.forEach((id, i) => prevVecById.set(id, prevIdx.vectors[i]));
			}
			const partialIds: string[] = [];
			const partialVecs: (number[] | Float32Array)[] = [];
			const partialPos = new Map<string, number>();
			const partialHashes: Record<string, string> = {};
			for (const p of indexPlugins) {
				const v = prevVecById.get(p.id);
				if (v) {
					partialPos.set(p.id, partialIds.length);
					partialIds.push(p.id);
					partialVecs.push(v);
					const hash = prevIdx?.perIdHash?.[p.id];
					if (hash) partialHashes[p.id] = hash;
				}
			}
			const publish = () => {
				this.translator.setVectorIndex({
					ids: partialIds,
					vectors: partialVecs,
					hash: "",
					model,
					categorySchemaVersion: schemaVer,
					perIdHash: { ...partialHashes },
					partial: true,
				});
			};
			publish();
			const CHECKPOINT_INTERVAL = 512;
			let embeddedSinceCheckpoint = 0;
			let checkpointTail = Promise.resolve();
			const scheduleCheckpoint = () => {
				if (embeddedSinceCheckpoint < CHECKPOINT_INTERVAL) return;
				embeddedSinceCheckpoint = 0;
				checkpointTail = checkpointTail
					.then(() => this.saveVectorIndex())
					.catch((e) => logger.warn("[Chinese Plugin Market] partial 向量索引 checkpoint 失败：", e));
			};
			const index = await buildVectorIndex(provider, indexPlugins, model, prevIdx, schemaVer, {
				chunk: 128,
				onPartial: (updates, hashes) => {
				embeddedSinceCheckpoint += updates.size;
					for (const [id, v] of updates) {
						const pos = partialPos.get(id);
						if (pos === undefined) {
							partialPos.set(id, partialIds.length);
							partialIds.push(id);
							partialVecs.push(v);
						} else {
							partialVecs[pos] = v;
						}
						const hash = hashes.get(id);
						if (hash) partialHashes[id] = hash;
					}
					publish();
					if (this.localIndexUnloadRequested) {
						throw new Error("本地向量索引构建因插件卸载而停止");
					}
					scheduleCheckpoint();
				},
			});
			await checkpointTail;
			if (this.localIndexUnloadRequested) return;
			this.translator.setVectorIndex(index);
			await this.saveVectorIndex();
			done("done");
			// 增量/全量可见性：构建完在状态行/通知里明示本次 embed 了多少、复用了多少
			const stt = index.buildStats;
			if (stt) {
				this.localIndexState.message =
					stt.embedded === 0
						? `no-op：内容未变，零 embed`
						: stt.reused === 0
							? `全量构建 ${total} 条`
							: `增量维护：新 embed ${stt.embedded} / 复用 ${stt.reused}`;
			}
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : String(e);
			logger.warn("[Chinese Plugin Market] 预建本地向量索引失败：", e);
			done("error", msg);
		} finally {
			const rerunReason = this.indexRefreshDirty ? this.indexRefreshDirtyReason : null;
			this.indexRefreshDirty = false;
			this.buildLocalIndexPromise = null;
			if (rerunReason && !this.localIndexUnloadRequested) {
				// 当前 promise 已清空后再安排，确保 scheduleIndexRefresh 不把这次请求
				// 再次识别成“正在构建”而只留下 dirty 标记。
				this.scheduleIndexRefresh(rerunReason);
			}
		}
		};
		this.buildLocalIndexPromise = run();
		return this.buildLocalIndexPromise;
	}

	/** 从旧版文件（.bin / .json）读取 VectorIndex，用于一次性迁移到 SQLite。 */
	private async loadLegacyVectorIndex(): Promise<import("@semantic/embedding").VectorIndex | null> {
		const adapter = this.app.vault.adapter;
		try {
			if (await adapter.exists(this.legacyVectorBinFilePath)) {
				const buf = await adapter.readBinary(this.legacyVectorBinFilePath);
				const { decodeVectorIndex } = await import("@semantic/vec-codec");
				return decodeVectorIndex(buf);
			}
			if (await adapter.exists(this.legacyVectorJsonFilePath)) {
				const parsed = JSON.parse(await adapter.read(this.legacyVectorJsonFilePath)) as import("@semantic/embedding").VectorIndex;
				if (parsed && Array.isArray(parsed.ids) && Array.isArray(parsed.vectors)) {
					return parsed;
				}
			}
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 读取旧版向量索引失败，将重建：", e);
		}
		return null;
	}

	async loadVectorIndex() {
		const tLoadVec = Date.now();
		try {
			const store = await this.ensureVectorStore();
			if (store) {
				// 直接复用 Float32Array，不再 Array.from 转 number[]（消除二次转换，节省 6000×512 次分配）
				// 量化仿射映射非保范：反量化后模长偏离 1，召回侧 topKBySimilarity 假定
				// norm=1 做纯点积（余弦≈dot）。此处加载时归一化一次，保证召回打分正确（#28）
				// 原地归一化：每次反量化都返回全新的 Float32Array（store 内部只存量化的 bytes），
				// 就地改写无副作用；相比新建临时数组省掉 6000×512 次分配。
				const normalizeInPlace = (v: Float32Array): Float32Array => {
					const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
					if (n === 0 || n === 1) return v; // 零向量原样返回；已是单位向量免拷贝
					const inv = 1 / n;
					for (let i = 0; i < v.length; i++) v[i] *= inv;
					return v;
				};
				const chunked = typeof store.getAllVecsChunked === "function";
				const vecs = chunked
					// 分页反量化 + 逐片归一化 + 片间让出主线程：
					// 6000×512 向量一次性加载实测 2.4s 长任务，分片后每片 ~30ms。
					? await store.getAllVecsChunked(500, (chunk) => {
						for (const v of chunk.values()) normalizeInPlace(v);
					})
					: store.getAllVecs();
				logger.debug(`[Chinese Plugin Market] loadVectorIndex 反量化 ${vecs.size} 条向量`);
				if (vecs.size > 0) {
					const ids = Array.from(vecs.keys());
					const vectors = chunked ? ids.map((id) => vecs.get(id)!) : ids.map((id) => normalizeInPlace(vecs.get(id)!));
					const model = store.getMeta("model") || "";
					const hash = store.getMeta("hash") || "";
					const fieldsHash = store.getMeta("fieldsHash") || undefined;
					let schema = store.getMeta("categorySchemaVersion") || undefined;
					// 旧脏值校正：早期 buildLocalIndex 误存了 "local"，与 needBuild 判断的
					// tagService.getSchemaVersion() 不一致，导致每次搜索全量重建索引 → 慢。
					// 向量实际是 bge 建的，分类 schema 标记对齐当前即可，无需重建。
					if (schema === "local") {
						schema = this.translator.getCategorySchemaVersion();
					}
					// 恢复每条内容指纹（增量更新依据），缺失则下次全量重建
					let perIdHash: Record<string, string> | undefined;
					const rawHash = store.getMeta("perIdHash");
					if (rawHash) {
						try {
							perIdHash = JSON.parse(rawHash) as Record<string, string>;
						} catch {
							perIdHash = undefined;
						}
					}
					const partial = store.getMeta("partial") === "1";
					this.translator.setVectorIndex({ ids, vectors, hash, model, categorySchemaVersion: schema, perIdHash, fieldsHash, partial });
					return;
				}
				// 空库：尝试从旧版文件一次性迁移
				const legacy = await this.loadLegacyVectorIndex();
				if (legacy && legacy.ids.length > 0) {
					this.translator.setVectorIndex(legacy);
					await this.saveVectorIndex(); // 迁移进 SQLite
				} else {
					this.translator.setVectorIndex(null);
				}
				return;
			}
			// SQLite 不可用：退化为旧版内存索引
			const legacy = await this.loadLegacyVectorIndex();
			this.translator.setVectorIndex(legacy);
		} catch (e: unknown) {
			logger.warn("[Chinese Plugin Market] 加载向量索引失败，将重建：", e);
			this.translator.setVectorIndex(null);
		} finally {
			logger.debug(`[Chinese Plugin Market] loadVectorIndex 总耗时 ${Date.now() - tLoadVec}ms`);
		}
	}

	async saveVectorIndex() {
		const save = this.vectorIndexSaveTail.then(() => this.persistVectorIndex());
		this.vectorIndexSaveTail = save.catch(() => {});
		return save;
	}

	private async persistVectorIndex() {
		const index = this.translator.getVectorIndex();
		if (!index || index.ids.length === 0) return; // 无索引不写盘
		try {
			const store = await this.ensureVectorStore();
			if (!store) return; // SQLite 不可用，放弃持久化（搜索功能不受影响）
			const tags = index.ids.map((id) => {
				const t = this.pluginTagMap.get(id);
				return t ? [t] : null;
			});

			// 增量写盘：比对旧 perIdHash，仅写「新增 / 内容指纹变化」的行，移除「已删除」的行。
			const oldRaw = store.getMeta("perIdHash");
			let oldHash: Record<string, string> | null = null;
			if (oldRaw) {
				try { oldHash = JSON.parse(oldRaw) as Record<string, string>; } catch { oldHash = null; }
			}
			const normalizeOptionalMeta = (value: string | null): string | undefined => value || undefined;
			const storedModel = store.getMeta("model");
			const storedCategorySchemaVersion = normalizeOptionalMeta(store.getMeta("categorySchemaVersion"));
			const indexCategorySchemaVersion = normalizeOptionalMeta(index.categorySchemaVersion ?? null);
			const storedPartial = store.getMeta("partial") === "1";
			const indexPartial = index.partial === true;
			const newHash = index.perIdHash ?? {};
			// partial 只覆盖已完成的行，但要保留旧完整索引的指纹；这样最终切回
			// full 时仍能识别并删除旧索引里已经不存在的插件。
			const persistedHash = indexPartial && oldHash ? { ...oldHash, ...newHash } : newHash;
			const partialStarted = indexPartial && !storedPartial;
			const vectorPayloadChanged =
				storedModel !== index.model || storedCategorySchemaVersion !== indexCategorySchemaVersion;
			const metadataChanged =
				vectorPayloadChanged ||
				store.getMeta("hash") !== index.hash ||
				normalizeOptionalMeta(store.getMeta("fieldsHash")) !== normalizeOptionalMeta(index.fieldsHash ?? null) ||
				storedPartial !== indexPartial;
			let rowsChanged = true;

			if (oldHash && Object.keys(oldHash).length > 0) {
				// 计算差异集合
				const changed: { id: string; vec: number[] | Float32Array; category?: string | null }[] = [];
				const seen = new Set<string>();
				for (let i = 0; i < index.ids.length; i++) {
					const id = index.ids[i];
					seen.add(id);
					if (vectorPayloadChanged || partialStarted || oldHash[id] !== newHash[id]) {
						changed.push({ id, vec: index.vectors[i], category: tags[i]?.[0] });
					}
				}
				// partial 索引只代表“目前已完成的子集”，不能把上一次完整索引中
				// 尚未重新生成的行当作已删除，否则退出/重启 checkpoint 会反而丢数据。
				const removed = indexPartial ? [] : Object.keys(oldHash).filter((id) => !seen.has(id));
				rowsChanged = changed.length > 0 || removed.length > 0;
				if (!rowsChanged && !metadataChanged) return;
				if (changed.length > 0) store.upsertMany(changed);
				if (removed.length > 0) store.deleteMany(removed);
			} else {
				// 首次 / 无旧指纹 / 空库：完整索引退化为全量重建；partial 只能增量写入，
				// 以免清空可用于恢复的旧行。
				const rows = index.ids.map((id, i) => ({ id, vec: index.vectors[i], category: tags[i]?.[0] }));
				if (indexPartial) store.upsertMany(rows);
				else store.replaceAll(rows);
			}

			if (metadataChanged) {
				store.setMeta("model", index.model);
				store.setMeta("hash", index.hash);
				store.setMeta("fieldsHash", index.fieldsHash ?? "");
				store.setMeta("categorySchemaVersion", index.categorySchemaVersion ?? "");
				store.setMeta("partial", indexPartial ? "1" : "0");
				if (index.perIdHash) store.setMeta("perIdHash", JSON.stringify(persistedHash));
			}
			if (rowsChanged || metadataChanged) await store.flush();
		} catch (e: unknown) {
			// 写盘失败不影响搜索功能，仅无法跨会话复用
			logger.warn("[Chinese Plugin Market] 保存向量索引失败：", e);
		}
	}

}
