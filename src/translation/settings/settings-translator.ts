/**
 * 设置页即时机翻
 *
 * 目标：翻译其他插件设置页的文案（设置项名称、描述、控件标签/占位符/下拉选项按钮文字）。
 * 路线：钩住 Obsidian 的 `Setting` 组件与常用控件组件的原型方法，在渲染时拦截每个字符串，
 * 用本插件已有的翻译引擎（B 站免费翻译 / 百度）即时翻译，而非维护逐插件词典
 * （i18n-plus 的众包词典路线对长描述、动态生成的设置页覆盖率为零，不适合）。
 *
 * 设计要点：
 * - 同步优先：命中本地串缓存 → 直接替换，零闪烁。
 * - 异步兜底：缓存未命中 → 调 translator.translateTextSegment（免费通道优先，百度兜底）→
 *   拿到后就地更新元素，并写回缓存（跨会话持久）。首次打开会有「原文→译文」短暂闪烁。
 * - HTML 安全：`setDesc` 可能含 <a>/<b> 等标签，只翻译文本节点、保留结构；改写走 DOM
 *   文本节点 nodeValue 原地更新，绝不赋值 element.innerHTML / outerHTML（避免 XSS 与注入风险）。
 * - 安全开关：默认关；按插件 ID 黑名单（个别会回读自身 DOM 文案的插件）；已是中文的串（含 CJK）跳过，
 *   这也顺带避免翻译我们自己的中文设置页。
 *
 * 两条通道（缺一不可）：
 * - 组件通道（本文件）：钩 Obsidian 原生 Setting / Button / Dropdown / Text 组件原型方法，
 *   覆盖用 `new Setting()` 搭出来的传统设置页。
 * - DOM 通道（settings-dom-translator.ts）：直接扫描设置面板 DOM 的英文文本节点。
 *   覆盖 React / Vue 自绘设置页（如 Copilot 全程 `render(<SettingsMainV2 />)`，
 *   不碰原生 Setting 组件，组件通道一个字符串都拦不到）。
 */

import {
	Setting,
	ButtonComponent,
	DropdownComponent,
	TextComponent,
	type App,
} from "obsidian";
import type { Translator } from "@domain/catalog/translator";
import { asAppInternals } from "@data/platform/obsidian-internals";
import { SettingsDomTranslator } from "./settings-dom-translator";
import { logger } from "@shared/logger";

/** 命中中文（含 CJK 统一表意/扩展A/全角）则视为已翻译，跳过 */
const CJK_RE = /[㐀-䶿一-鿿＀-￯]/;
/** 本插件自身 ID：不翻译自己的设置页（页内 API / Provider 等术语译后更难懂） */
const SELF_PLUGIN_ID = "chinese-plugin-market";

export function isCjkText(text: string): boolean {
	return CJK_RE.test(text);
}

export type SettingsTranslateProvider = "free" | "baidu";

export interface SettingsTranslateConfig {
	enabled: boolean;
	provider: SettingsTranslateProvider;
	/** 不翻译的插件 ID 列表 */
	blacklist: string[];
	/**
	 * 插件标题显示模式（与主设置同名）。
	 * 为 "both"（原名 + 译名并列）时，原生「已安装插件」列表的插件名不再被翻译改写：
	 * 保留英文原名，译名由列表增强器并列显示在原名之后。
	 */
	nameDisplay?: "translated" | "original" | "both";
}

interface PatchOriginals {
	setName: (name: unknown, ...rest: unknown[]) => unknown;
	setDesc: (desc: unknown, ...rest: unknown[]) => unknown;
	setButtonText: (text: string, ...rest: unknown[]) => unknown;
	addOption: (value: string, display: string, ...rest: unknown[]) => unknown;
	addOptions: (options: Record<string, string>, ...rest: unknown[]) => unknown;
	setPlaceholder: (text: string, ...rest: unknown[]) => unknown;
}

/**
 * 缓存安全阀（仅防极端异常膨胀，不做常规淘汰）：
 * 用户要求「已翻译过的插件不要反复重翻」，故上限定得足够宽松——5 万条 / 16MB，
 * 按每插件百条估算可覆盖数百个插件设置页，正常使用不会触发淘汰。
 * 万一真超限，按 LRU 淘汰最久未用的条目。
 */
export const CACHE_SAFETY_MAX_ENTRIES = 50_000;
export const CACHE_SAFETY_MAX_BYTES = 16 * 1024 * 1024;

function estimateCacheBytes(key: string, value: string): number {
	// UTF-8 中文按 3 字节/字符估算，加 JSON 键、引号、冒号等结构开销
	return key.length + value.length * 3 + 40;
}
/** 原型原始方法备份（用于卸载时恢复）；仅 install 一次时填充 */
let originals: PatchOriginals | null = null;
/** 当前已挂载补丁的实例的卸载钩子；避免跨实例重复打补丁（不持有 this 引用） */
let activeDisable: (() => void) | null = null;

export class SettingsTranslator {
	private translator: Translator;
	private getConfig: () => SettingsTranslateConfig;
	private app: App;
	private cache = new Map<string, string>();
	private cacheBytes = 0;
	private pending = new Map<string, Promise<string | null>>();
	private patched = false;
	/** 新增译文通知（宿主据此防抖落盘到独立缓存文件，跨会话复用） */
	private readonly onCacheChange?: () => void;
	/** DOM 扫描通道（覆盖 React / Vue 自绘设置页） */
	private readonly dom: SettingsDomTranslator;

	constructor(
		app: App,
		translator: Translator,
		getConfig: () => SettingsTranslateConfig,
		onCacheChange?: () => void
	) {
		this.app = app;
		this.translator = translator;
		this.getConfig = getConfig;
		this.onCacheChange = onCacheChange;
		this.dom = new SettingsDomTranslator({
			shouldSkip: (text) => !this.domEligible() || this.shouldSkip(text),
			translate: (text) => this.translateText(text),
			translateBatch: (texts) => this.translateBatchTexts(texts),
			getCached: (text) => this.getCached(text),
			forceTranslate: (text) => this.translateText(text, true),
			forceTranslateBatch: (texts) => this.translateBatchTexts(texts, true),
			getRoot: () => this.domRoot(),
		});
	}

	loadCache(map: Record<string, string> | undefined): void {
		if (!map) return;
		for (const [k, v] of Object.entries(map)) this.putCached(k, v);
	}

	/** 同步读缓存并标记为「最近使用」（供两条通道零请求、零闪烁回填） */
	getCached(text: string): string | undefined {
		const v = this.cache.get(text);
		if (v === undefined) return undefined;
		this.cache.delete(text);
		this.cache.set(text, v);
		return v;
	}

	/** 导出缓存（用于跨会话持久化），仅超安全阀时淘汰 */
	exportCache(): Record<string, string> {
		this.evict();
		return Object.fromEntries(this.cache);
	}

	/** 清空内存缓存（设置页「清空翻译缓存」按钮用） */
	clearCache(): void {
		this.cache.clear();
		this.cacheBytes = 0;
		this.pending.clear();
		this.dom.reset();
	}

	isPatched(): boolean {
		return this.patched;
	}

	/**
	 * 强制重翻当前打开的第三方插件设置页（「按插件重翻」）：
	 * 绕过缓存用英文原文重新送翻并覆写译文/DOM。
	 * @param expectedPluginId 期望的当前插件 ID；不匹配返回 -1（页面尚未切换完成）
	 * @returns 实际重翻写入的槽位数；-1 表示目标页未就绪
	 */
	async forceRetranslateCurrentPage(expectedPluginId?: string): Promise<number> {
		if (!this.patched) return -1;
		if (expectedPluginId && this.currentPluginId() !== expectedPluginId) return -1;
		const root = this.domRoot();
		if (!root || !root.isConnected) return -1;
		return this.dom.forceScan(root);
	}

	enable(): void {
		if (this.patched) return;
		// 卸载上一任持有者（理论上只有单实例，热重载兜底）
		activeDisable?.();
		this.install();
		this.dom.start();
		this.patched = true;
		activeDisable = () => this.restore();
	}

	disable(): void {
		if (!this.patched) return;
		this.dom.stop();
		this.restore();
		this.pending.clear();
		this.patched = false;
		activeDisable = null;
	}

	/** 写入一条译文并维护字节计数与 LRU 顺序 */
	private putCached(key: string, value: string): void {
		const prev = this.cache.get(key);
		if (prev !== undefined) this.cacheBytes -= estimateCacheBytes(key, prev);
		this.cache.delete(key);
		this.cache.set(key, value);
		this.cacheBytes += estimateCacheBytes(key, value);
	}

	/** 仅在极端超限时按 LRU 淘汰最久未用条目 */
	private evict(): void {
		while (this.cache.size > CACHE_SAFETY_MAX_ENTRIES || this.cacheBytes > CACHE_SAFETY_MAX_BYTES) {
			const k = this.cache.keys().next().value;
			if (k === undefined) break;
			const v = this.cache.get(k);
			if (v !== undefined) this.cacheBytes -= estimateCacheBytes(k, v);
			this.cache.delete(k);
		}
	}

	/** 读取当前打开的设置页所属插件 ID（用于黑名单过滤；取不到则不做黑名单） */
	private currentPluginId(): string | undefined {
		try {
			return asAppInternals(this.app).setting?.activeTab?.plugin?.manifest?.id;
		} catch {
			return undefined;
		}
	}

	/** DOM 通道扫描根：当前 Tab 的内容容器（比整块 tabContentContainer 更精准） */
	private domRoot(): HTMLElement | null {
		try {
			const setting = asAppInternals(this.app).setting;
			if (!setting) return null;
			return setting.activeTab?.containerEl ?? setting.tabContentContainer ?? null;
		} catch {
			return null;
		}
	}

	/**
	 * DOM 通道是否放行：只翻第三方插件设置页。
	 * 原生核心页（社区插件 / 外观等）刻意不扫 —— 那里的英文多为插件 ID、作者名、
	 * 片段文件名，翻了反而干扰识别；且部分已由本插件的增强栏单独译过。
	 */
	private domEligible(): boolean {
		const cfg = this.getConfig();
		if (!cfg.enabled) return false;
		const pid = this.currentPluginId();
		if (!pid || pid === SELF_PLUGIN_ID) return false;
		return !cfg.blacklist.includes(pid);
	}

	private shouldSkip(text: string): boolean {
		if (!text || !text.trim()) return true;
		if (isCjkText(text)) return true;
		const cfg = this.getConfig();
		if (!cfg.enabled) return true;
		const pid = this.currentPluginId();
		if (pid && cfg.blacklist.includes(pid)) return true;
		return false;
	}

	private async translateText(text: string, force = false): Promise<string | null> {
		const cached = force ? undefined : this.getCached(text);
		if (cached !== undefined) return cached;
		const inflight = this.pending.get(text);
		if (inflight) return inflight;
		const cfg = this.getConfig();
		const providers: Array<"free" | "baidu"> =
			cfg.provider === "baidu" ? ["baidu"] : ["free", "baidu"];
		const p = (async () => {
			try {
				for (const prov of providers) {
					const r = await this.translator.translateTextSegment(text, prov);
					if (r && r !== text) {
						this.putCached(text, r);
						this.evict();
						this.onCacheChange?.();
						return r;
					}
				}
				return null;
			} catch (e) {
				logger.warn("[Chinese Plugin Market] 设置页翻译失败:", e);
				return null;
			} finally {
				this.pending.delete(text);
			}
		})();
		this.pending.set(text, p);
		return p;
	}

	/** DOM 批量翻译：命中缓存的串不外发。仅把失败的条目交给下一通道。 */
	private async translateBatchTexts(texts: string[], force = false): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		let miss: string[];
		if (force) miss = texts;
		else {
			miss = [];
			for (const t of texts) {
				const cached = this.getCached(t);
				if (cached !== undefined) out.set(t, cached);
				else miss.push(t);
			}
		}
		if (miss.length === 0) return out;

		const cfg = this.getConfig();
		const providers: Array<"free" | "baidu"> =
			cfg.provider === "baidu" ? ["baidu"] : ["free", "baidu"];
		let remaining = miss;
		let changed = false;
		for (const prov of providers) {
			if (remaining.length === 0) break;
			let results: Array<string | null>;
			try {
				results = await this.translator.translateTextSegments(remaining, prov);
			} catch (e) {
				logger.warn("[Chinese Plugin Market] 设置页批量翻译失败:", e);
				continue;
			}
			const next: string[] = [];
			results.forEach((r, i) => {
				const src = remaining[i];
				if (src === undefined) return;
				if (r && r.trim() && r !== src) {
					out.set(src, r);
					this.putCached(src, r);
					changed = true;
				} else {
					next.push(src);
				}
			});
			remaining = next;
		}
		this.evict();
		if (changed) this.onCacheChange?.();
		return out;
	}

	/**
	 * HTML 安全翻译（DOM 内联版）：遍历 descEl 的文本节点，只翻译英文文本、
	 * 保留标签与结构，逐节点原地改写 nodeValue（不触碰 innerHTML / outerHTML）。
	 * 逐节点过 shouldSkip（含中文/未启用/黑名单插件跳过），避免重复翻译与 XSS 风险。
	 */
	async translateDescEl(el: HTMLElement): Promise<void> {
		const nodes: Text[] = [];
		const collect = (node: Node): void => {
			node.childNodes.forEach((child) => {
				if (child.nodeType === Node.TEXT_NODE) {
					const v = child.nodeValue;
					if (v !== null && v.trim() !== "") nodes.push(child as Text);
				} else {
					collect(child);
				}
			});
		};
		collect(el);
		if (nodes.length === 0) return;
		const candidates = nodes.map((n) => ({ node: n, text: n.nodeValue as string }));
		const toTranslate = candidates.filter((c) => !this.shouldSkip(c.text));
		if (toTranslate.length === 0) return;
		// 命中缓存的文本同步落笔，零请求、零异步等待（已翻译插件打开不闪原文）
		const miss: typeof toTranslate = [];
		for (const c of toTranslate) {
			const cached = this.getCached(c.text);
			if (cached !== undefined) {
				c.node.nodeValue = cached;
				this.dom.recordApplied(c.node, "", c.text, cached);
			} else miss.push(c);
		}
		if (miss.length === 0) return;
		const uniq = Array.from(new Set(miss.map((c) => c.text)));
		const results = await Promise.all(uniq.map((u) => this.translateText(u)));
		const map = new Map(uniq.map((u, i) => [u, results[i]]));
		for (const c of miss) {
			const tr = map.get(c.text);
			if (tr) {
				c.node.nodeValue = tr;
				this.dom.recordApplied(c.node, "", c.text, tr);
			}
		}
	}

	private install(): void {
		// 绑定实例方法，避免闭包内使用 self = this（no-this-alias）。
		// 注意 .bind() 在 lib 类型里返回 any，需显式标注类型，否则 .then 回调参数退化为隐式 any。
		const translateText: (text: string) => Promise<string | null> = this.translateText.bind(this);
		const translateDescEl: (el: HTMLElement) => Promise<void> = this.translateDescEl.bind(this);
		const shouldSkip: (text: string) => boolean = this.shouldSkip.bind(this);
		if (!originals) {
			// 保存原型原始方法以便卸载时恢复。此处有意持有方法引用，
			// 调用时通过 .apply(this, ...) 正确绑定组件实例的 this。
			/* eslint-disable @typescript-eslint/unbound-method -- 需保存原型的未绑定方法引用以便卸载时恢复，此处取方法引用属必要 */
			originals = {
				setName: Setting.prototype.setName as unknown as PatchOriginals["setName"],
				setDesc: Setting.prototype.setDesc as unknown as PatchOriginals["setDesc"],
				setButtonText: ButtonComponent.prototype.setButtonText as unknown as PatchOriginals["setButtonText"],
				addOption: DropdownComponent.prototype.addOption as unknown as PatchOriginals["addOption"],
				addOptions: DropdownComponent.prototype.addOptions as unknown as PatchOriginals["addOptions"],
				setPlaceholder: TextComponent.prototype.setPlaceholder as unknown as PatchOriginals["setPlaceholder"],
			};
			/* eslint-enable @typescript-eslint/unbound-method -- 仅上述对象字面量需关闭 unbound-method 检查，恢复默认 */
		}
		const o = originals;
		/** 缓存命中则同步替换 DOM，返回 true 表示无需异步翻译 */
		/** 登记组件通道写入的映射，使「按插件重翻」能从已译 DOM 还原原文 */
		const recordHookText = (el: HTMLElement, src: string, dst: string): void => {
			if (el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE) {
				this.dom.recordApplied(el.firstChild, "", src, dst);
			}
		};
		const applyCachedText = (
			text: string,
			el: HTMLElement | undefined,
			field: "text" | "placeholder",
		): boolean => {
			if (!el) return true;
			const cached = this.getCached(text);
			if (cached === undefined) return false;
			if (field === "placeholder") (el as HTMLInputElement).placeholder = cached;
			else el.textContent = cached;
			recordHookText(el, text, cached);
			return true;
		};
		const applyCachedOption = (
			sel: HTMLSelectElement | undefined,
			value: string,
			display: string,
		): boolean => {
			if (!sel) return true;
			const cached = this.getCached(display);
			if (cached === undefined) return false;
			const opt = Array.from(sel.options).find((op) => op.value === value && op.text === display);
			if (opt) {
				opt.text = cached;
				recordHookText(opt, display, cached);
			}
			return true;
		};

		/**
		 * nameDisplay=both 时保留「已安装插件」列表的原名：那里由列表增强器把译名并列显示在原名之后，
		 * 这里若再把原名改写成中文，就会出现「原名消失 / 译名重复」。
		 */
		const keepInstalledListName = (el: HTMLElement | undefined): boolean =>
			Boolean(
				el &&
				this.getConfig().nameDisplay === "both" &&
				el.closest(".setting-item[data-plugin-id]")
			);

		(Setting.prototype as unknown as { setName: (...a: unknown[]) => unknown }).setName = function (
			this: { nameEl?: HTMLElement },
			name: unknown,
			...rest: unknown[]
		) {
			const ret = o.setName.apply(this, [name, ...rest]);
			if (typeof name !== "string" || shouldSkip(name)) return ret;
			const el = this.nameEl;
			if (keepInstalledListName(el)) return ret;
			if (el && applyCachedText(name, el, "text")) return ret;
			if (el) {
				void translateText(name).then((t) => {
					if (t && el.textContent === name) {
						el.textContent = t;
						recordHookText(el, name, t);
					}
				});
			}
			return ret;
		};

		(Setting.prototype as unknown as { setDesc: (...a: unknown[]) => unknown }).setDesc = function (
			this: { descEl?: HTMLElement },
			desc: unknown,
			...rest: unknown[]
		) {
			const ret = o.setDesc.apply(this, [desc, ...rest]);
			if (typeof desc !== "string" || shouldSkip(desc)) return ret;
			const el = this.descEl;
			if (el) void translateDescEl(el);
			return ret;
		};

		(ButtonComponent.prototype as unknown as { setButtonText: (...a: unknown[]) => unknown }).setButtonText = function (
			this: { buttonEl?: HTMLElement },
			text: string,
			...rest: unknown[]
		) {
			const ret = o.setButtonText.apply(this, [text, ...rest]);
			if (shouldSkip(text)) return ret;
			const el = this.buttonEl;
			if (el && applyCachedText(text, el, "text")) return ret;
			if (el) {
				void translateText(text).then((t) => {
					if (t && el.textContent === text) {
						el.textContent = t;
						recordHookText(el, text, t);
					}
				});
			}
			return ret;
		};

		(DropdownComponent.prototype as unknown as { addOption: (...a: unknown[]) => unknown }).addOption = function (
			this: { selectEl?: HTMLSelectElement },
			value: string,
			display: string,
			...rest: unknown[]
		) {
			const ret = o.addOption.apply(this, [value, display, ...rest]);
			if (shouldSkip(display)) return ret;
			const sel = this.selectEl;
			if (sel && applyCachedOption(sel, value, display)) return ret;
			if (sel) {
				void translateText(display).then((t) => {
					if (!t) return;
					const opt = Array.from(sel.options).find((op) => op.value === value && op.text === display);
					if (opt) {
						opt.text = t;
						recordHookText(opt, display, t);
					}
				});
			}
			return ret;
		};

		(DropdownComponent.prototype as unknown as { addOptions: (...a: unknown[]) => unknown }).addOptions = function (
			this: { selectEl?: HTMLSelectElement },
			options: Record<string, string>,
			...rest: unknown[]
		) {
			const ret = o.addOptions.apply(this, [options, ...rest]);
			const sel = this.selectEl;
			if (sel) {
				const pending: Array<[string, string]> = [];
				for (const [value, display] of Object.entries(options)) {
					if (shouldSkip(display)) continue;
					if (!applyCachedOption(sel, value, display)) pending.push([value, display]);
				}
				if (pending.length > 0) {
					void Promise.all(
						pending.map(async ([value, display]) => {
							const t = await translateText(display);
							if (!t) return;
							const opt = Array.from(sel.options).find((op) => op.value === value && op.text === display);
							if (opt) {
								opt.text = t;
								recordHookText(opt, display, t);
							}
						})
					);
				}
			}
			return ret;
		};

		(TextComponent.prototype as unknown as { setPlaceholder: (...a: unknown[]) => unknown }).setPlaceholder = function (
			this: { inputEl?: HTMLInputElement },
			text: string,
			...rest: unknown[]
		) {
			const ret = o.setPlaceholder.apply(this, [text, ...rest]);
			if (shouldSkip(text)) return ret;
			const el = this.inputEl;
			if (el && applyCachedText(text, el, "placeholder")) return ret;
			if (el) {
				void translateText(text).then((t) => {
					if (t && el.placeholder === text) {
						el.placeholder = t;
						recordHookText(el, text, t);
					}
				});
			}
			return ret;
		};
	}

	private restore(): void {
		if (!originals) return;
		(Setting.prototype as unknown as { setName: unknown }).setName = originals.setName;
		(Setting.prototype as unknown as { setDesc: unknown }).setDesc = originals.setDesc;
		(ButtonComponent.prototype as unknown as { setButtonText: unknown }).setButtonText = originals.setButtonText;
		(DropdownComponent.prototype as unknown as { addOption: unknown }).addOption = originals.addOption;
		(DropdownComponent.prototype as unknown as { addOptions: unknown }).addOptions = originals.addOptions;
		(TextComponent.prototype as unknown as { setPlaceholder: unknown }).setPlaceholder = originals.setPlaceholder;
	}
}
