import {
	PluginSettingTab,
	Setting,
	Notice,
	requestUrl,
	Platform,
	setIcon,
	type App,
	type SettingDefinitionItem,
} from "obsidian";
import type ChinesePluginMarket from "@app/main";
import { makeT, type I18nKey } from "@shared/i18n";
import { buildOpenAIEndpoint, isLocalBaseUrl, isAISearchUsable } from "@shared/utils";
import { BaiduTranslateClient } from "@translation/api/baidu";
import { isWebGPUAvailable } from "@semantic/embedding";
import { asAppInternals, type PluginManifestLike } from "@data/platform/obsidian-internals";
import { VIEW_TYPE } from "@shared/constants";
import { logger } from "@shared/logger";
import type { ChinesePluginMarketView } from "@ui/view/translator-view";
import { CONTRIBUTORS, contributorGitHubUrl } from "@shared/contributors";
import { bindDragReorder } from "@ui/dom/drag-reorder";
import { CssSnippetSettingsList } from "@ui/settings/css-snippet-settings-list";
import { localPhaseMs, PHASE, type SearchTimingSnapshot } from "@domain/search/search-timing";
import type { SearchMatchDiagnosticsSnapshot } from "@domain/search/query-intent";
import { ConfirmModal } from "@ui/modals/confirm-modal";
import { getSourceById, migrateMirrorSource } from "@data/net/data-source";

export class TranslatorSettingTab extends PluginSettingTab {
	private plugin: ChinesePluginMarket;

	constructor(app: App, plugin: ChinesePluginMarket) {
		super(app, plugin);
		this.plugin = plugin;
	}

	private t = makeT();

	/** 把当前 AI 配置实时同步给翻译引擎（视图的 applyAIConfig 是私有的，这里直接调 translator） */
	private syncTranslatorAIConfig() {
		const s = this.plugin.settings;
		this.plugin.translator.setAIConfig(
			isAISearchUsable(s.aiSearchEnabled, s.aiSearchBaseURL, s.aiSearchApiKey)
				? {
						baseURL: s.aiSearchBaseURL,
						apiKey: s.aiSearchApiKey,
						model: s.aiSearchModel,
				  }
				: null
		);
	}

	/** 把当前腾讯翻译配置实时同步给翻译引擎 */
	private syncTranslatorApiConfig() {
		const s = this.plugin.settings;
		this.plugin.translator.setApiConfig(
			s.secretId && s.secretKey
				? { secretId: s.secretId, secretKey: s.secretKey, region: s.region }
				: null
		);
	}

	/** 把当前自托管翻译源实时同步给翻译引擎 */
	private syncSelfHosted() {
		this.plugin.translator.setSelfHostedTranslators(this.plugin.settings.selfHostedTranslators);
	}

	/** 测试 AI 连接是否联通（参照竹叶飞刃的做法：发一次最小请求，按 HTTP 状态给友好提示） */
	private async testAIConnection(): Promise<void> {
		const s = this.plugin.settings;
		const baseURL = buildOpenAIEndpoint(s.aiSearchBaseURL || "https://api.openai.com", "chat/completions");
		const isLocal = isLocalBaseUrl(s.aiSearchBaseURL || "");
		// 本地模型（如 Ollama / LM Studio）通常无需 API Key，留空 Key 属合法用法；
		// 仅当非本地且无 Key 时才拦截。
		if (!s.aiSearchApiKey && !isLocal) {
			new Notice(this.t("settings.ai.test.noKey"));
			return;
		}
		const model = s.aiSearchModel || "deepseek-chat";
		// Key 可能被前后空白污染（复制粘贴常见坑），自动 trim 用于本次请求，保留 settings 原值不动
		const apiKey = s.aiSearchApiKey?.trim() ?? "";
		try {
			const startTime = Date.now();
			const response = await requestUrl({
				url: baseURL,
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
				},
				body: JSON.stringify({
					model,
					messages: [{ role: "user", content: "你好" }],
					max_tokens: 10,
				}),
				throw: false,
			});
			const latency = Date.now() - startTime;
			// 把请求目标回显（脱敏），便于用户核对「我以为发的是 A，实际是不是 A」
			const reqInfo = `${baseURL} · ${model}`;
			if (response.status === 200) {
				const json = response.json as
					| { model?: string; usage?: { total_tokens?: number } }
					| undefined;
				const tokensUsed = json?.usage?.total_tokens;
				const tokenInfo = tokensUsed ? ` · 消耗 ${tokensUsed} tokens` : "";
				new Notice(
					`✓ ${this.t("settings.ai.test.ok")}\n${reqInfo} · ${latency}ms${tokenInfo}`,
					8000
				);
			} else if (response.status === 401 || response.status === 403) {
				// 鉴权失败：最常见原因是「Key 与 Base URL 不属于同一平台」（如 DeepSeek Key 配硅基流动 URL）。
				// 提示里点明两类原因 + 当前请求目标，便于用户定位。
				new Notice(
					`✗ ${this.t("settings.ai.test.badKey")}\n${reqInfo}\n${this.t("settings.ai.test.badKey.hint")}`,
					14000
				);
			} else if (response.status === 429) {
				new Notice(`✗ ${this.t("settings.ai.test.rate")}\n${reqInfo}`, 10000);
			} else if (response.status >= 500) {
				new Notice(`✗ ${this.t("settings.ai.test.server")}（HTTP ${response.status}）\n${reqInfo}`, 10000);
			} else {
				new Notice(`✗ ${this.t("settings.ai.test.http")}（HTTP ${response.status}）\n${reqInfo}`, 8000);
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			let friendly = msg;
			if (msg.includes("Failed to fetch") || msg.includes("network") || msg.includes("ENOTFOUND")) {
				friendly = this.t("settings.ai.test.netfail");
			}
			new Notice(`✗ ${this.t("settings.ai.test.fail")}：${friendly}`, 10000);
		}
	}

	/** 百度机器翻译连接测试：发一次最小翻译请求，验证 appid + 密钥是否有效 */
	private async testBaiduConnection(): Promise<void> {
		const s = this.plugin.settings;
		if (!s.baiduAppId || !s.baiduKey) {
			new Notice(this.t("settings.baidu.test.noKey"));
			return;
		}
		try {
			new Notice(this.t("settings.baidu.test.testing"));
			const client = new BaiduTranslateClient();
			client.setConfig({ appId: s.baiduAppId, key: s.baiduKey });
			const result = await client.translate("你好");
			if (result && result.trim()) {
				new Notice(`✓ ${this.t("settings.baidu.test.ok")}：${result}`, 8000);
			} else {
				new Notice(`✗ ${this.t("settings.baidu.test.http")}`, 8000);
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			let friendly = msg;
			if (msg.includes("Failed to fetch") || msg.includes("network") || msg.includes("ENOTFOUND")) {
				friendly = this.t("settings.baidu.test.netfail");
			} else if (msg.includes("54003") || msg.includes("54005")) {
				friendly = this.t("settings.baidu.test.rate");
			} else if (msg.includes("52003") || msg.includes("54001") || msg.includes("58000") || msg.includes("90107")) {
				friendly = this.t("settings.baidu.test.badKey");
			} else if (msg.includes("52002") || msg.includes("502")) {
				friendly = this.t("settings.baidu.test.server");
			}
			new Notice(`✗ ${this.t("settings.baidu.test.fail")}：${friendly}`, 10000);
		}
	}

	/**
	 * 声明式设置定义（Obsidian 1.13+ 可搜索设置面板）。
	 * 值绑定类设置项用 control（key 透传 getControlValue/setControlValue），
	 * 按钮用 action，自托管列表/嵌入状态等复杂项用 render 保持原行为。
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const s = this.plugin.settings;
		return [
			{
				type: "group",
				heading: this.t("settings.thanks"),
				desc: this.t("settings.thanks.desc"),
				items: [
					{
						// 左侧 label 留空：group 标题已经是「鸣谢」，无需重复显示
						name: "",
						render: (setting) => this.renderThanks(setting),
					},
				],
			},
			{
				type: "group",
				heading: this.t("beta.title"),
				desc: this.t("beta.desc"),
				items: [
					{
						name: this.t("beta.autoUpdate"),
						desc: this.t("beta.autoUpdateDesc"),
						control: { type: "toggle", key: "betaAutoUpdate", defaultValue: false },
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.prefs"),
				items: [
					{
						name: this.t("settings.prefs.sourceFilter"),
						control: {
							type: "dropdown",
							key: "sourceFilter",
							defaultValue: "all",
							options: {
								all: this.t("settings.prefs.sourceFilter.all"),
								translated: this.t("settings.prefs.sourceFilter.translated"),
								original: this.t("settings.prefs.sourceFilter.original"),
							},
						},
					},
					{
						name: this.t("settings.prefs.sortBy"),
						control: {
							type: "dropdown",
							key: "sortBy",
							defaultValue: "downloads",
							options: {
								downloads: this.t("settings.prefs.sortBy.downloads"),
								updated: this.t("settings.prefs.sortBy.updated"),
							},
						},
					},
					{
						name: this.t("settings.prefs.showRibbonIcon"),
						desc: this.t("settings.prefs.showRibbonIcon.desc"),
						control: { type: "toggle", key: "showRibbonIcon", defaultValue: true },
					},
					{
						name: this.t("settings.prefs.nameDisplay"),
						desc: this.t("settings.prefs.nameDisplay.desc"),
						control: {
							type: "dropdown",
							key: "nameDisplay",
							defaultValue: "both",
							options: {
								translated: this.t("settings.prefs.nameDisplay.translated"),
								original: this.t("settings.prefs.nameDisplay.original"),
								both: this.t("settings.prefs.nameDisplay.both"),
							},
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.updateManage"),
				desc: this.t("settings.updateManage.desc"),
				items: [
					{
						name: this.t("settings.updateManage.defaultNew"),
						desc: this.t("settings.updateManage.defaultNew.desc"),
						control: {
							type: "dropdown",
							key: "defaultNewWithinDays",
							defaultValue: "off",
							options: {
								off: this.t("settings.updateManage.window.off"),
								"1": this.t("settings.updateManage.window.1"),
								"3": this.t("settings.updateManage.window.3"),
								"7": this.t("settings.updateManage.window.7"),
								"30": this.t("settings.updateManage.window.30"),
								"90": this.t("settings.updateManage.window.90"),
								"365": this.t("settings.updateManage.window.365"),
							},
						},
					},
					{
						name: this.t("settings.updateManage.defaultUpdated"),
						desc: this.t("settings.updateManage.defaultUpdated.desc"),
						control: {
							type: "dropdown",
							key: "defaultUpdatedWithinDays",
							defaultValue: "off",
							options: {
								off: this.t("settings.updateManage.window.off"),
								"1": this.t("settings.updateManage.window.1"),
								"3": this.t("settings.updateManage.window.3"),
								"7": this.t("settings.updateManage.window.7"),
								"30": this.t("settings.updateManage.window.30"),
								"90": this.t("settings.updateManage.window.90"),
								"365": this.t("settings.updateManage.window.365"),
								"-365": this.t("settings.updateManage.window.beyond365"),
								"-730": this.t("settings.updateManage.window.beyond730"),
							},
						},
					},
					{
						name: this.t("settings.updateManage.healthBadge"),
						desc: this.t("settings.updateManage.healthBadge.desc"),
						control: { type: "toggle", key: "showHealthBadge", defaultValue: true },
					},
					{
						name: this.t("settings.updateManage.demoteAtRisk"),
						desc: this.t("settings.updateManage.demoteAtRisk.desc"),
						visible: () => this.plugin.settings.showHealthBadge,
						control: { type: "toggle", key: "demoteAtRisk", defaultValue: false },
					},
					{
						name: this.t("settings.updateManage.healthHealthy"),
						desc: this.t("settings.updateManage.healthHealthy.desc"),
						visible: () => this.plugin.settings.showHealthBadge,
						control: { type: "text", key: "healthHealthyDays", placeholder: "120" },
					},
					{
						name: this.t("settings.updateManage.healthAging"),
						desc: this.t("settings.updateManage.healthAging.desc"),
						visible: () => this.plugin.settings.showHealthBadge,
						control: { type: "text", key: "healthAgingDays", placeholder: "365" },
					},
					{
						name: this.t("settings.updateManage.trendSampling"),
						desc: this.t("settings.updateManage.trendSampling.desc"),
						control: { type: "toggle", key: "trendSampling", defaultValue: true },
					},
					{
						name: this.t("settings.updateManage.trendInterval"),
						visible: () => this.plugin.settings.trendSampling,
						control: {
							type: "dropdown",
							key: "trendIntervalMs",
							defaultValue: String(6 * 60 * 60 * 1000),
							options: {
								"3600000": this.t("settings.updateManage.interval.3600000"),
								"21600000": this.t("settings.updateManage.interval.21600000"),
								"43200000": this.t("settings.updateManage.interval.43200000"),
								"86400000": this.t("settings.updateManage.interval.86400000"),
							},
						},
					},
					{
						name: this.t("settings.updateManage.trendKeep"),
						desc: this.t("settings.updateManage.trendKeep"),
						visible: () => this.plugin.settings.trendSampling,
						control: { type: "text", key: "trendKeepDays", placeholder: "90" },
					},
					{
						name: this.t("settings.updateManage.notifyInstalled"),
						desc: this.t("settings.updateManage.notifyInstalled.desc"),
						control: { type: "toggle", key: "notifyInstalledUpdates", defaultValue: true },
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.dataSource"),
				desc: this.t("settings.dataSource.desc"),
				items: [
					{
						name: this.t("settings.mirror"),
						desc: this.t("settings.mirror.desc"),
						control: {
							type: "dropdown",
							key: "mirrorSource",
							defaultValue: "auto",
							options: {
								auto: this.t("settings.mirror.auto"),
								direct: this.t("settings.mirror.direct"),
								custom: this.t("settings.mirror.custom"),
							},
						},
					},
					{
						name: this.t("settings.mirror.status"),
						desc: this.t("settings.mirror.status.desc"),
						render: (setting) => this.renderDataSourceStatus(setting),
					},
					{
						name: this.t("settings.mirror.customBase"),
						desc: this.t("settings.mirror.customBase.desc"),
						visible: () => s.mirrorSource !== "direct",
						control: {
							type: "text",
							key: "mirrorCustomBase",
							placeholder: "https://... 或 https://gh-proxy.com/{url}",
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.engineAndAi"),
				desc: this.t("settings.engineAndAi.desc"),
				items: [
					{
						name: this.t("settings.engine.bilibili"),
						desc: this.t("settings.engine.bilibili.desc"),
						control: { type: "toggle", key: "useBilibili", defaultValue: true },
					},
					{
						name: this.t("settings.engine.myMemory"),
						desc: this.t("settings.engine.myMemory.desc"),
						control: { type: "toggle", key: "useMyMemory", defaultValue: true },
					},
					{
						type: "page",
						name: this.t("settings.tencent.title"),
						items: [
							{
								name: this.t("settings.tencent.secretId"),
								desc: this.t("settings.tencent.secretId.desc"),
								control: { type: "text", key: "secretId", placeholder: "AKID..." },
							},
							{
								name: this.t("settings.tencent.secretKey"),
								desc: this.t("settings.tencent.secretKey.desc"),
								// 密钥用 SecretComponent：不显示明文，防肩窥（方案 1）
								render: (setting) => this.renderSecretField(setting, "secretKey"),
							},
							{
								name: this.t("settings.tencent.region"),
								desc: this.t("settings.tencent.region.desc"),
								control: { type: "text", key: "region", placeholder: "ap-guangzhou" },
							},
						],
					},
					{
						type: "page",
						name: this.t("settings.baidu.title"),
						items: [
							{
								name: this.t("settings.baidu.appId"),
								desc: this.t("settings.baidu.appId.desc"),
								control: { type: "text", key: "baiduAppId", placeholder: "2025xxxx" },
							},
							{
								name: this.t("settings.baidu.key"),
								desc: this.t("settings.baidu.key.desc"),
								// 密钥用 SecretComponent：不显示明文，防肩窥
								render: (setting) => this.renderSecretField(setting, "baiduKey"),
							},
							{
								name: this.t("settings.baidu.test"),
								desc: this.t("settings.baidu.test.desc"),
								render: (setting) => {
									setting.addButton((btn) =>
										btn
											.setButtonText(this.t("settings.baidu.test.btn"))
											.onClick(() => void this.testBaiduConnection())
									);
								},
							},
						],
					},
					{
						type: "page",
						name: this.t("settings.ai.title"),
						items: [
							{
								name: this.t("settings.ai.enable"),
								desc: this.t("settings.ai.enable.desc"),
								control: { type: "toggle", key: "aiSearchEnabled", defaultValue: false },
							},
							{
								name: this.t("settings.ai.baseUrl"),
								desc: this.t("settings.ai.baseUrl.desc"),
								control: { type: "text", key: "aiSearchBaseURL", placeholder: "https://api.deepseek.com" },
							},
							{
								name: this.t("settings.ai.key"),
								desc: this.t("settings.ai.key.desc"),
								// 密钥用 SecretComponent：不显示明文，防肩窥（方案 1）
								render: (setting) => this.renderSecretField(setting, "aiSearchApiKey"),
							},
							{
								name: this.t("settings.ai.model"),
								desc: this.t("settings.ai.model.desc"),
								control: { type: "text", key: "aiSearchModel", placeholder: "deepseek-chat" },
							},
							{
								name: this.t("settings.ai.test"),
								desc: this.t("settings.ai.test.desc"),
								render: (setting) => {
									setting.addButton((btn) =>
										btn
											.setButtonText(this.t("settings.ai.test.btn"))
											.onClick(() => void this.testAIConnection())
									);
								},
							},
							{
								name: this.t("settings.ai.showReason"),
								desc: this.t("settings.ai.showReason.desc"),
								control: { type: "toggle", key: "aiSearchShowReason", defaultValue: false },
							},
						],
					},
					{
						type: "page",
						name: this.t("settings.querySampling.title"),
						items: [
							{
								name: this.t("settings.querySampling.enable"),
								desc: this.t("settings.querySampling.enable.desc"),
								control: { type: "toggle", key: "querySamplingEnabled", defaultValue: false },
							},
							{
								name: this.t("settings.querySampling.endpoint"),
								desc: this.t("settings.querySampling.endpoint.desc"),
								visible: () => s.querySamplingEnabled,
								control: { type: "text", key: "querySamplingEndpoint", placeholder: "https://collector.example/query-samples" },
							},
							{
								name: this.t("settings.querySampling.rate"),
								desc: this.t("settings.querySampling.rate.desc"),
								visible: () => s.querySamplingEnabled,
								control: {
									type: "dropdown",
									key: "querySamplingRate",
									defaultValue: "0.1",
									options: {
										"0.01": this.t("settings.querySampling.rate.01"),
										"0.05": this.t("settings.querySampling.rate.05"),
										"0.1": this.t("settings.querySampling.rate.1"),
										"0.25": this.t("settings.querySampling.rate.25"),
										"1": this.t("settings.querySampling.rate.100"),
									},
								},
							},
						],
					},
					{
						name: this.t("settings.selfHosted.title"),
						desc: this.t("settings.selfHosted.desc"),
						render: (setting) => this.renderSelfHosted(setting),
					},
					{
						type: "page",
						name: this.t("settings.embedding.title"),
						items: [
							{
								name: this.t("settings.embedding.mode"),
								desc: this.t("settings.embedding.mode.desc"),
								control: {
									type: "dropdown",
									key: "embeddingSource",
									defaultValue: "local",
									options: {
										keyword: this.t("settings.embedding.keyword"),
										api: this.t("settings.embedding.api"),
										local: this.t("settings.embedding.local"),
									},
								},
							},
							{
								// #6: 移动端语义搜索降级提示。仅移动端展示，提醒用户本地模型的内存/下载开销。
								name: this.t("settings.embedding.mobileWarn"),
								visible: () => Platform.isMobile,
								render: (setting) => {
									setting.descEl.setText(this.t("settings.embedding.mobileWarn"));
								},
							},
							{
								name: this.t("settings.embedding.baseUrl"),
								desc: this.t("settings.embedding.baseUrl.desc"),
								visible: () => s.embeddingSource === "api",
								control: { type: "text", key: "embeddingBaseURL", placeholder: "https://api.openai.com" },
							},
							{
								name: this.t("settings.embedding.key"),
								desc: this.t("settings.embedding.key.desc"),
								visible: () => s.embeddingSource === "api",
								// 密钥用 SecretComponent：不显示明文，防肩窥（方案 1）
								render: (setting) => this.renderSecretField(setting, "embeddingApiKey"),
							},
							{
								name: this.t("settings.embedding.model"),
								desc: this.t("settings.embedding.model.desc"),
								visible: () => s.embeddingSource === "api",
								control: { type: "text", key: "embeddingModel", placeholder: "text-embedding-3-small" },
							},
							{
								name: this.t("settings.embedding.localModel"),
								desc: this.t("settings.embedding.localModel.desc"),
								visible: () => s.embeddingSource === "local",
								control: { type: "text", key: "embeddingLocalModel", placeholder: "Xenova/multilingual-e5-small" },
							},
							{
								name: this.t("settings.embedding.remoteHost"),
								desc: this.t("settings.embedding.remoteHost.desc"),
								visible: () => s.embeddingSource === "local",
								control: { type: "text", key: "embeddingRemoteHost", placeholder: "https://hf-mirror.com/" },
							},
							{
								name: this.t("settings.embedding.wasm"),
								desc: this.t("settings.embedding.wasm.desc"),
								visible: () => s.embeddingSource === "local",
								control: { type: "text", key: "embeddingLocalWasmPaths", placeholder: "/wasm/" },
							},
							{
								name: this.t("settings.embedding.warmupOnStartup"),
								desc: this.t("settings.embedding.warmupOnStartup.desc"),
								visible: () => s.embeddingSource === "local",
								control: { type: "toggle", key: "embeddingWarmupOnStartup" },
							},
							{
								name: this.t("settings.embedding.webgpu"),
								visible: () => s.embeddingSource === "local",
								desc: isWebGPUAvailable()
									? this.t("settings.embedding.webgpu.on")
									: this.t("settings.embedding.webgpu.off"),
							},
							{
								name: this.t("settings.embedding.ready"),
								visible: () => s.embeddingSource === "local",
								desc: this.t("settings.embedding.ready.checking"),
								render: (setting) => {
									const paint = () => {
										void this.plugin
											.getLocalVectorStatus()
											.then((st) => {
												if (!setting.descEl.isConnected) return;
												const parts: string[] = [];
												parts.push(`SQLite：${st.sqliteReady ? "✓ 就绪" : "✗ 不可用"}`);
												parts.push(`transformers.js：${st.transformReady ? "✓ 就绪" : "✗ 缺失"}`);
												// 下载通道可见性：桥接未装配时 worker 直连受浏览器 CORS 约束（镜像源必死）
												parts.push(`下载桥接：${st.bridgeInstalled ? "✓ 已装配" : "✗ 未装配"}`);
												parts.push(`镜像：${st.remoteHost || "HF 官方"}`);
												const d = st.download;
												if (d.status === "downloading" && d.total) {
													parts.push(`下载：${Math.round((100 * (d.loaded ?? 0)) / d.total)}%`);
												} else if (d.status === "downloading") {
													// 桥接整包下载无字节级进度：显示活体信号，避免「数分钟静止=卡死」误判
													parts.push("下载：进行中（桥接整包下载，无百分比）");
												} else if (d.status === "error") {
													parts.push(`下载：✗ ${d.error ?? "失败"}`);
												} else if (d.status === "ready") {
													parts.push("下载：✓ 模型就绪");
												}
												if (!st.sqliteReady && !st.sqlWasm) {
													parts.push(`（缺 sql-wasm.wasm，需 ./sync.sh --with-ml）`);
												}
												setting.descEl.setText(parts.join(" · "));
											})
											.catch(() => setting.descEl.setText(this.t("settings.embedding.ready.fail")));
									};
									paint();
									// 下载状态实时变化（首载 135MB 冷载数分钟）：设置页打开期间轮询刷新，元素脱离后自清理
									const iv = window.setInterval(() => {
										if (!setting.descEl.isConnected) {
											window.clearInterval(iv);
											return;
										}
										paint();
									}, 2000);
								},
							},
							{
								name: this.t("settings.embedding.index"),
								visible: () => s.embeddingSource === "local",
								desc: this.t("settings.embedding.index.idle"),
								render: (setting) => this.renderEmbeddingIndex(setting),
							},
						],
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.cacheQuality"),
				items: [
					{
						name: this.t("settings.cache"),
						// 与下方 AI 资产行同款模板：必须显示真实条数，否则用户面对一个红色
						// 「清除缓存」按钮却完全不知道要清掉多少东西
						desc: `${this.t("settings.cache.desc")} ${this.plugin.translator.getCacheSize()} 条）`,
						render: (setting) => {
							setting.addButton((btn) =>
								btn
									.setButtonText(this.t("settings.cache.clear"))
									.setDestructive()
									.onClick(() => void this.clearCache())
							);
						},
					},
					{
						name: this.t("settings.aidict"),
						desc: `${this.t("settings.aidict.desc")} ${this.plugin.translator.getAIDictSize()} 条）`,
						render: (setting) => {
							setting.addButton((btn) =>
								btn
									.setButtonText(this.t("settings.aidict.clear"))
									.setDestructive()
									.onClick(() => void this.clearAIDict())
							);
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.tm"),
				desc: this.t("settings.tm.desc"),
				items: [
					{
						name: this.t("settings.tm.clearApproved"),
						desc: this.t("settings.tm.clearDesc"),
						render: (setting) => {
							setting.addButton((btn) =>
								btn
									.setButtonText(this.t("settings.tm.clearApproved"))
									.setDestructive()
									.onClick(() =>
										this.confirmDanger({
											title: this.t("confirm.clearApprovedTM.title"),
											message: this.t("confirm.clearApprovedTM.message"),
											// 该操作会批量删除 vault 内的记忆笔记文件，破坏面最大
											onConfirm: () => void this.plugin.clearApprovedTM(),
										}),
									)
							);
						},
					},
					{
						name: this.t("settings.tm.folder"),
						desc: this.t("settings.tm.folder.desc"),
						render: (setting) => {
							setting.addText((text) =>
								text
									.setPlaceholder(this.plugin.getDefaultTMFolder())
									.setValue(this.plugin.settings.tmFolder)
									.onChange(async (v) => {
										await this.setControlValue("tmFolder", v.trim());
									})
							);
							setting.addButton((btn) =>
								btn
									.setButtonText(this.t("settings.tm.apply"))
									.setTooltip(this.t("settings.tm.apply.tip"))
									.onClick(async () => {
										await this.plugin.migrateTMFromDefault();
									})
							);
							setting.addButton((btn) =>
								btn
									.setButtonText(this.t("settings.tm.openFolder"))
									.setTooltip(this.t("settings.tm.openFolder.tip"))
									.onClick(async () => {
										await this.plugin.openTMFolder();
									})
							);
							},
							},
							{
							name: this.t("settings.review.folder"),
							desc: this.t("settings.review.folder.desc"),
							render: (setting) => {
							setting.addText((text) =>
								text
									.setPlaceholder(this.plugin.getDefaultReviewFolder())
									.setValue(this.plugin.settings.reviewFolder)
									.onChange(async (v) => {
										await this.setControlValue("reviewFolder", v.trim());
									})
							);
							},
							},
				],
			},
			{
				type: "group",
				heading: this.t("settings.profiles"),
				desc: this.t("settings.profiles.desc"),
				items: [
					{
						name: this.t("settings.profiles.list"),
						// 现有预设列表 + 保存新预设（动态渲染，增删后重画本设置页）
						render: (setting) => {
							const list = this.plugin.settings.profiles;
							// 布局样式用 CSS 类（与 renderThanks 同款），规避内联 style 违反规范。
							setting.settingEl.addClass("pt-setting-full-width");
							if (setting.infoEl) setting.infoEl.addClass("pt-setting-info-hidden");
							setting.controlEl.addClass("pt-setting-control-full");
							// 预设列表：每行「名称 · N个 · 布局状态」+ 排序 + 应用 + 绑定布局 + 删除
							for (let i = 0; i < list.length; i++) {
								const p = list[i];
								const row = setting.controlEl.createDiv({ cls: "pt-profile-row" });
								const bound = p.layout ? this.t("settings.profiles.layoutBind") + " ✓" : "";
								row.createSpan({ text: `${p.name}（${p.enabled.length}）${bound ? " · " + bound : ""}`, cls: "pt-profile-name" });
								const moveUp = row.createEl("button", {
									cls: "clickable-icon pt-profile-move",
									attr: { type: "button", "aria-label": this.t("action.moveUp") },
								});
								setIcon(moveUp, "arrow-up");
								moveUp.disabled = i === 0;
								moveUp.addEventListener("click", () => this.moveProfile(i, -1));
								const moveDown = row.createEl("button", {
									cls: "clickable-icon pt-profile-move",
									attr: { type: "button", "aria-label": this.t("action.moveDown") },
								});
								setIcon(moveDown, "arrow-down");
								moveDown.disabled = i === list.length - 1;
								moveDown.addEventListener("click", () => this.moveProfile(i, 1));
								row.createEl("button", { text: this.t("settings.profiles.apply") }).addEventListener("click", () => {
									void this.plugin.applyProfile(p);
								});
								// 绑定当前布局快照到该组合（自管布局，getLayout() 存快照）
								row.createEl("button", {
									text: p.layout ? this.t("settings.profiles.layoutBind.clear") : this.t("settings.profiles.layoutBind.save"),
								}).addEventListener("click", () => {
									if (p.layout) {
										p.layout = null;
										new Notice(this.t("settings.profiles.layoutCleared", { name: p.name }));
									} else {
										try {
											p.layout = this.plugin.app.workspace.getLayout();
											new Notice(this.t("settings.profiles.layoutBound", { name: p.name }));
										} catch {
											new Notice(this.t("settings.profiles.layoutFail"));
											return;
										}
									}
									void this.plugin.flushSaveSettings();
									this.update();
								});
								row.createEl("button", { text: this.t("settings.profiles.delete"), cls: "pt-profile-del" }).addEventListener("click", () => {
									this.plugin.settings.profiles = list.filter((x) => x !== p);
									void this.plugin.flushSaveSettings();
									this.plugin.refreshProfileCommands();
									new Notice(this.t("settings.profiles.deleted", { name: p.name }));
									// 1.13+ 声明式设置刷新用 update()，display() 已弃用
									this.update();
								});
							}
							// 自由拖拽排序（与上下移按钮并存）
							const profileRows = Array.from(setting.controlEl.querySelectorAll<HTMLElement>(".pt-profile-row"));
							bindDragReorder(
								() => profileRows.map((el, i) => ({ el, key: String(i) })),
								(nextKeys) => {
									const next = nextKeys.map((k) => list[Number(k)]);
									if (this.plugin.setProfileOrder(next)) this.update();
								},
							);
							// 保存当前为预设（输入框 + 按钮同一行，flex 适配）
							const saveRow = setting.controlEl.createDiv({ cls: "pt-profile-save-row" });
							const nameInput = saveRow.createEl("input", {
								cls: "pt-profile-input",
								placeholder: this.t("settings.profiles.name.ph"),
							});
							saveRow.createEl("button", {
								text: this.t("settings.profiles.save"),
								cls: "pt-profile-save",
							}).addEventListener("click", () => {
								const name = nameInput.value.trim();
								if (!name) {
									new Notice(this.t("settings.profiles.nameRequired"));
									return;
								}
								const overwritten = this.plugin.saveCurrentAsProfile(name);
								new Notice(
									overwritten
										? this.t("settings.profiles.exists", { name })
										: this.t("settings.profiles.saved", { name, n: String(this.getCurrentEnabledIds().size) })
								);
								// 1.13+ 声明式设置刷新用 update()，display() 已弃用
								this.update();
							});
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.manage"),
				desc: this.t("settings.manage.desc"),
				items: [
					{
						name: this.t("settings.manage.enable"),
						desc: this.t("settings.manage.enable.desc"),
						render: (setting) => this.renderManageEnable(setting),
					},
					{
						name: this.t("settings.manage.groups"),
						desc: this.t("settings.manage.groups.desc"),
						render: (setting) => this.renderManageGroups(setting),
					},
					{
						name: this.t("settings.manage.css.groups"),
						desc: this.t("settings.manage.css.groups.desc"),
						render: (setting) => this.renderCssGroups(setting),
					},
					{
						name: this.t("settings.manage.css.list"),
						desc: this.t("settings.manage.css.list.desc"),
						render: (setting) => this.renderCssSnippetList(setting),
					},
					],
			},
			{
				type: "group",
				heading: this.t("settings.translateSettings"),
				desc: this.t("settings.translateSettings.desc"),
				items: [
					{
						name: this.t("settings.translateSettings.enable"),
						desc: this.t("settings.translateSettings.enable.desc"),
						render: (setting) => this.renderTranslateSettingsEnable(setting),
					},
					{
						name: this.t("settings.translateSettings.provider"),
						desc: this.t("settings.translateSettings.provider.desc"),
						control: {
							type: "dropdown",
							key: "translateSettingsProvider",
							defaultValue: "free",
							options: {
								free: this.t("settings.translateSettings.provider.free"),
								baidu: this.t("settings.translateSettings.provider.baidu"),
							},
						},
					},
					{
						name: this.t("settings.translateSettings.blacklist"),
						desc: this.t("settings.translateSettings.blacklist.desc"),
						control: {
							type: "text",
							key: "translateSettingsBlacklist",
							placeholder: "plugin-id-1, plugin-id-2",
						},
					},
					{
						name: this.t("settings.translateSettings.clearCache"),
						desc: this.t("settings.translateSettings.clearCache.desc"),
						render: (setting) => this.renderClearSettingsCache(setting),
					},
					{
						name: this.t("settings.translateSettings.retranslate"),
						desc: this.t("settings.translateSettings.retranslate.desc"),
						render: (setting) => this.renderRetranslateSettings(setting),
					},
				],
			},
			{
				type: "group",
				heading: this.t("settings.diagnostics"),
				desc: this.t("settings.diagnostics.desc"),
				items: [
					{
						name: "",
						render: (setting) => this.renderSearchTiming(setting),
					},
				],
			},

		];
	}

	/** 鸣谢清单渲染：遍历 CONTRIBUTORS，每行「昵称 + 可点击 GitHub 链接」。
	 * 布局样式收敛到 CSS 类 pt-setting-full-width（规避 Obsidian no-static-styles-assignment
	 * 规范：不得用内联 style.setProperty，须用 CSS 类）。 */
	private renderThanks(setting: Setting): void {
		setting.settingEl.addClass("pt-setting-full-width");
		if (setting.infoEl) setting.infoEl.addClass("pt-setting-info-hidden");
		setting.controlEl.addClass("pt-setting-control-full");
		setting.controlEl.empty();
		// 开场文案：致敬贡献者（写在清单上方，左对齐）
		setting.controlEl.createDiv({
			cls: "pt-thanks-prologue",
			text: this.t("settings.thanks.epilogue"),
		});
		const list = setting.controlEl.createDiv({ cls: "pt-thanks-list" });
		for (const c of CONTRIBUTORS) {
			const row = list.createDiv({ cls: "pt-thanks-row" });
			const url = contributorGitHubUrl(c.github);
			// 昵称文本（非链接，便于识别贡献者）
			row.createSpan({ text: c.name, cls: "pt-thanks-name" });
			row.createSpan({ text: " " });
			// GitHub 链接：直接显示 URL，可点击
			const link = row.createEl("a", {
				text: url,
				href: url,
				cls: "pt-thanks-link",
			});
			// 外链：新标签打开，避免离开 Obsidian 上下文
			link.setAttr("target", "_blank");
			link.setAttr("rel", "noopener noreferrer");
		}
	}

	/** 已装插件管理：总开关（联动设置页增强的启动 / 停止） */
	private renderManageEnable(setting: Setting): void {
		setting.addToggle((tc) =>
			tc
				.setValue(this.plugin.settings.manage.enabled)
				.onChange(async (v) => {
					this.plugin.settings.manage.enabled = v;
					await this.plugin.flushSaveSettings();
					this.plugin.refreshSettingsIntegration();
				})
		);
	}

	/** 已装插件管理：分组入口（弹窗管理，对齐参考插件的模态框交互） */
	private renderManageGroups(setting: Setting): void {
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("manage.groups.open"))
				.setCta()
				.onClick(() => this.plugin.openManageGroups("plugin"))
		);
	}

	/** 插件设置页内的 CSS 片段列表（分组 / 备注 / 启用 / 重命名 / 打开 / 空态） */
	private renderCssSnippetList(setting: Setting): void {
		setting.settingEl.addClass("pt-setting-full-width");
		if (setting.infoEl) setting.infoEl.addClass("pt-setting-info-hidden");
		setting.controlEl.addClass("pt-setting-control-full");
		setting.controlEl.empty();

		const list = new CssSnippetSettingsList(this.app, this.plugin.createCssStore(), {
			openPluginSettings: () => this.plugin.openPluginSettingsTab(),
			openManageGroups: () => this.plugin.openManageGroups("css"),
		});
		list.render(setting.controlEl);
		// 片段名单来自异步扫描（配置目录不进 vault 文件树），首帧可能还没加载到，
		// 扫完再整体重绘一次，避免「有片段却显示暂无」。
		void this.plugin.reloadCssSnippets().then(() => list.refresh());
	}

	/** CSS 片段分组入口（弹窗管理，对齐参考插件的模态框交互） */
	private renderCssGroups(setting: Setting): void {
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("manage.groups.open"))
				.setCta()
				.onClick(() => this.plugin.openManageGroups("css"))
		);
	}

	/** 设置页翻译：启用开关（实时生效，联动钩子挂载/卸载） */
	private renderTranslateSettingsEnable(setting: Setting): void {
		setting.addToggle((tc) =>
			tc
				.setValue(this.plugin.settings.translateSettingsEnabled)
				.onChange(async (v) => {
					this.plugin.settings.translateSettingsEnabled = v;
					if (v) {
						this.plugin.ensureSettingsTranslator();
						this.plugin.settingsTranslator?.enable();
					} else {
						this.plugin.settingsTranslator?.disable();
						this.plugin.flushSettingsTranslateCache();
					}
					await this.plugin.flushSaveSettings();
				})
		);
	}

	/** 设置页翻译：清空本地翻译缓存 */
	private renderClearSettingsCache(setting: Setting): void {
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("settings.translateSettings.clearCache.btn"))
				.setTooltip(this.t("settings.translateSettings.clearCache.tip"))
				.setDestructive()
				.onClick(() =>
					this.confirmDanger({
						title: this.t("confirm.clearSettingsTranslate.title"),
						message: this.t("confirm.clearSettingsTranslate.message"),
						onConfirm: () => {
							this.plugin.settingsTranslator?.clearCache();
							this.plugin.settings.settingsTranslateCache = {};
							this.plugin.flushSettingsTranslateCache(); // 清空独立缓存文件，避免重启后旧缓存复活
							new Notice(this.t("settings.translateSettings.cleared"));
						},
					}),
				)
		);
	}

	/** 设置页翻译：按插件重翻（选择目标插件 → 打开其设置页 → 绕过缓存重翻） */
	private renderRetranslateSettings(setting: Setting): void {
		const nameOf = (m: PluginManifestLike | undefined): string =>
			typeof m?.name === "string" && m.name.trim() ? m.name : "";
		const manifests = asAppInternals(this.app).plugins?.manifests ?? {};
		const options = Object.entries(manifests)
			.filter(([id, m]) => id !== this.plugin.manifest.id && nameOf(m))
			.sort((a, b) => nameOf(a[1]).localeCompare(nameOf(b[1])));
		let selected = "";
		setting.addDropdown((dd) => {
			dd.addOption("", this.t("settings.translateSettings.retranslate.select"));
			for (const [id, m] of options) dd.addOption(id, nameOf(m) || id);
			dd.onChange((v) => {
				selected = v;
			});
		});
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("settings.translateSettings.retranslate.btn"))
				.setTooltip(this.t("settings.translateSettings.retranslate.tip"))
				.onClick(() => void this.retranslatePluginSettings(selected))
		);
	}

	private async retranslatePluginSettings(pluginId: string): Promise<void> {
		if (!pluginId) {
			new Notice(this.t("settings.translateSettings.retranslate.noPlugin"));
			return;
		}
		if (!this.plugin.settings.translateSettingsEnabled) {
			new Notice(this.t("settings.translateSettings.retranslate.disabled"));
			return;
		}
		const setting = asAppInternals(this.app).setting;
		if (!setting?.openTabById) {
			new Notice(this.t("settings.translateSettings.retranslate.fail"));
			return;
		}
		setting.open?.();
		setting.openTabById(pluginId);
		// 等目标插件设置页渲染完成并成为当前 activeTab，再强制重翻（最多 4s）
		const startedAt = Date.now();
		while (Date.now() - startedAt < 4000) {
			const written = await this.plugin.settingsTranslator?.forceRetranslateCurrentPage(pluginId);
			if (written !== undefined && written >= 0) {
				const manifest = asAppInternals(this.app).plugins?.manifests?.[pluginId];
				const name = typeof manifest?.name === "string" && manifest.name ? manifest.name : pluginId;
				new Notice(this.t("settings.translateSettings.retranslate.done", { name, n: String(written) }));
				this.plugin.flushSettingsTranslateCache(); // 立即落盘覆写后的译文
				return;
			}
			await new Promise((r) => window.setTimeout(r, 150));
		}
		new Notice(this.t("settings.translateSettings.retranslate.fail"));
	}

	/** 读取当前真正启用的插件 id 集合（来自 app.plugins.enabledPlugins，不依赖视图是否打开） */
	private getCurrentEnabledIds(): Set<string> {
		const plugins = asAppInternals(this.app).plugins;
		const ep = plugins?.enabledPlugins as unknown as Set<string> | string[] | undefined;
		if (!ep) return new Set();
		return new Set(ep);
	}

	/**
	 * 联动重试（对齐 better-store onTokenLinked）：凭据变更后，若市场视图开着，
	 * 重新翻译当前可见的未译项（original 兜底自动重试）。只处理可见项，不烧多余 token。
	 */
	private retryFailedTranslations(): void {
		const view = this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view as
			| ChinesePluginMarketView
			| undefined;
		if (!view?.ctx) return;
		void view.ctx.aiTranslateAllPending().catch((e: unknown) => {
			logger.warn("[Chinese Plugin Market] 凭据变更后重试翻译失败：", e);
		});
	}

	/**
	 * 渲染敏感字段输入（防肩窥）。
	 * 之前用 Obsidian 原生 SecretComponent，但它内置的「添加密钥」模态框强制要填 ID（用于 Keychain 命名空间），
	 * 而我们每个字段只用一把密钥，不需要 ID 命名 → 改用 Setting.addText + type=password：
	 * - 无 ID 模态框，用户体验更直接
	 * - 仍然密码遮罩、防肩窥
	 * - 值仍走 setControlValue → settings + credentials.json 持久化，与原来一致
	 */
	private renderSecretField(setting: Setting, key: string): void {
		setting.addText((text) => {
			const current = (this.plugin.settings as unknown as Record<string, unknown>)[key];
			text
				.setPlaceholder("在此粘贴密钥")
				.setValue(typeof current === "string" ? current : "")
				.onChange(async (value) => {
					await this.setControlValue(key, value);
				});
			// 改为密码类型，输入框遮罩显示（防肩窥）
			text.inputEl.type = "password";
			// 防止浏览器自动填充干扰（Obsidian 桌面端影响不大，移动端/Safari 有意义）
			text.inputEl.autocomplete = "off";
			text.inputEl.spellcheck = false;
		});
	}

	/** 声明式控件读值：透传到 plugin.settings[key] */
	/** 设置页启用组合排序：上移 / 下移后即时落盘并重画列表 */
	private moveProfile(index: number, delta: -1 | 1): void {
		if (!this.plugin.moveProfile(index, delta)) return;
		this.update();
	}

	getControlValue(key: string): unknown {
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	/** 移动端切到本地模型时，本设置页会话内已弹过的内存警告标记（#6：警告一次） */
	private mobileLocalWarned = false;

	/** 声明式控件写值：透传到 plugin.settings[key]，带 trim/类型收窄 + 副作用 + 持久化 */
	setControlValue(key: string, value: unknown): void | Promise<void> {
		// #6: 移动端用户手动切到本地模型时，弹一次内存占用警告（自担风险）。
		if (key === "embeddingSource" && value === "local" && Platform.isMobile && !this.mobileLocalWarned) {
			this.mobileLocalWarned = true;
			new Notice(this.t("settings.embedding.mobileLocalNotice"), 8000);
		}
		const s = this.plugin.settings as unknown as Record<string, unknown>;
		switch (key) {
			case "mirrorCustomBase":
			case "secretId":
			case "secretKey":
			case "region":
			case "aiSearchBaseURL":
			case "aiSearchApiKey":
			case "aiSearchModel":
			case "querySamplingEndpoint":
			case "embeddingBaseURL":
			case "embeddingApiKey":
			case "embeddingModel":
			case "embeddingLocalModel":
			case "embeddingLocalWasmPaths":
			case "embeddingRemoteHost":
				s[key] = typeof value === "string" ? value.trim() : value;
				break;
			// 数字字段：声明式 dropdown/text 回传字符串，收敛为 number（null 表示不过滤）
			case "defaultNewWithinDays":
			case "defaultUpdatedWithinDays":
			case "trendIntervalMs":
			case "healthHealthyDays":
			case "healthAgingDays":
			case "trendKeepDays":
				s[key] = value == null || value === "" || value === "off"
					? null
					: Number(value);
				break;
			case "querySamplingRate":
				s[key] = Number(value);
				break;
			default:
				s[key] = value;
		}
		if (key === "mirrorSource") {
			this.plugin.dataSourceClient.setMode(migrateMirrorSource(value));
		}
		if (key === "mirrorCustomBase") {
			this.plugin.dataSourceClient.setCustomBase(typeof value === "string" ? value : "");
		}
		if (key === "secretId" || key === "secretKey" || key === "region") {
			this.syncTranslatorApiConfig();
		}
		if (key === "aiSearchEnabled" || key === "aiSearchBaseURL" || key === "aiSearchApiKey" || key === "aiSearchModel") {
			this.syncTranslatorAIConfig();
		}
		// 方案 3（对齐 better-store onTokenLinked）：凭据/开关变更后联动重试——
		// 之前因无 key 翻译失败的可见项（original 兜底）自动重新翻译，无需用户手动再触发。
		if (key === "aiSearchApiKey" || key === "aiSearchBaseURL" || key === "aiSearchModel" || key === "secretKey" || key === "embeddingApiKey") {
			this.retryFailedTranslations();
		}
		if (key === "useMyMemory") {
			this.plugin.translator.setUseMyMemory(Boolean(value));
		}
		if (key === "useBilibili") {
			this.plugin.translator.setUseBilibili(Boolean(value));
		}
		if (key === "showRibbonIcon") {
			this.plugin.setRibbonIconVisible(Boolean(value));
		}
		if (key === "notifyInstalledUpdates") {
			// 关闭更新提醒时立即清除 ribbon 红点；开启时由下次检测（或打开视图）重算
			if (!value) this.plugin.setRibbonUpdateBadge(0);
		}
		// 标题显示模式变更：即时刷新已打开的列表（标题译名/原名按新模式重绘）
		if (key === "nameDisplay") {
			for (const leaf of this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE)) {
				const view = leaf.view as unknown as { invalidateAndRender?: (preserveScroll: boolean) => void };
				view.invalidateAndRender?.(false);
			}
			// 原生「已安装插件」列表同样按新模式显示/隐藏译名
			this.plugin.settingsIntegration?.requestRefresh();
		}
		return this.plugin.flushSaveSettings();
	}

	/** 展示当前生效的自适应数据通道，并提供「重新探测」清记忆入口 */
	private renderDataSourceStatus(setting: Setting): void {
		const state = this.plugin.dataSourceClient.getState();
		const active = state.stickyId
			? (getSourceById(state.stickyId)?.label ?? state.stickyId)
			: this.t("settings.mirror.direct");
		setting.controlEl.createDiv({
			cls: "pt-data-source-status",
			text: this.t("settings.mirror.status.current", { source: active }),
		});
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("settings.mirror.reprobe"))
				.onClick(() => {
					this.plugin.dataSourceClient.resetProbe();
					new Notice(this.t("settings.mirror.reprobe.done"));
				})
		);
	}

	/** 渲染自托管翻译源列表（增/删/改行） */
	private renderSelfHosted(setting: Setting): void {
		const items = this.plugin.settings.selfHostedTranslators;
		const listEl = setting.controlEl.createDiv({ cls: "pt-selfhosted-list" });
		const render = () => {
			listEl.empty();
			if (items.length === 0) {
				listEl.createDiv({
					cls: "pt-selfhosted-empty",
					text: this.t("settings.selfHosted.empty"),
				});
				return;
			}
			items.forEach((item, idx) => {
				const row = listEl.createDiv({ cls: "pt-selfhosted-row" });
				const sel = row.createEl("select", { cls: "pt-selfhosted-type" });
				(["deeplx", "libretranslate"] as const).forEach((tp) => {
					const opt = sel.createEl("option", {
						value: tp,
						text: this.t(`settings.selfHosted.type.${tp}` as I18nKey),
					});
					if (tp === item.type) opt.selected = true;
				});
				sel.addEventListener("change", () => {
					void (async () => {
						this.plugin.settings.selfHostedTranslators[idx].type = sel.value as
							| "deeplx"
							| "libretranslate";
						await this.plugin.flushSaveSettings();
						this.syncSelfHosted();
					})();
				});
				const txt = row.createEl("input", {
					cls: "pt-selfhosted-url",
					type: "text",
					placeholder: "http://localhost:1188",
				});
				txt.value = item.baseUrl;
				txt.addEventListener("change", () => {
					void (async () => {
						this.plugin.settings.selfHostedTranslators[idx].baseUrl = txt.value.trim();
						await this.plugin.flushSaveSettings();
						this.syncSelfHosted();
					})();
				});
				const del = row.createEl("button", { cls: "pt-selfhosted-del", text: "✕" });
				del.addEventListener("click", () => {
					void (async () => {
						this.plugin.settings.selfHostedTranslators.splice(idx, 1);
						await this.plugin.flushSaveSettings();
						this.syncSelfHosted();
						render();
					})();
				});
			});
		};
		render();
		setting.addButton((btn) =>
			btn
				.setButtonText(this.t("settings.selfHosted.addBtn"))
				.setTooltip(this.t("settings.selfHosted.add"))
				.onClick(() => {
					void (async () => {
						this.plugin.settings.selfHostedTranslators.push({ type: "deeplx", baseUrl: "" });
						await this.plugin.flushSaveSettings();
						this.syncSelfHosted();
						render();
					})();
				})
		);
	}

	/**
	 * 破坏性操作统一入口：先二次确认，确认后执行并重绘设置面板。
	 *
	 * 原先这四个「清除」入口都只有一个 `.setDestructive()` 的红色按钮 —— 那只是着色，
	 * 不构成交互确认，误点一下即永久丢失数据且无撤销通道。
	 * 重绘（update）也是必需的：desc 里的条数在声明期求值一次，不重绘会出现
	 * 「提示已清除、屏幕上仍写着共 137 条」的矛盾。
	 */
	private confirmDanger(opts: { title: string; message: string; onConfirm: () => void }): void {
		new ConfirmModal({
			app: this.plugin.app,
			title: opts.title,
			message: opts.message,
			danger: true,
			onConfirm: () => {
				opts.onConfirm();
				this.update();
			},
		}).open();
	}

	private async clearCache(): Promise<void> {
		const n = this.plugin.translator.getCacheSize();
		if (n === 0) {
			new Notice(this.t("notice.cacheCleared"));
			return;
		}
		this.confirmDanger({
			title: this.t("confirm.clearCache.title"),
			message: this.t("confirm.clearCache.message", { n: String(n) }),
			onConfirm: () => {
				this.plugin.translator.clearCache();
				this.plugin.saveTranslatorData();
				new Notice(this.t("notice.cacheCleared"));
			},
		});
	}

	private async clearAIDict(): Promise<void> {
		const n = this.plugin.translator.getAIDictSize();
		if (n === 0) {
			new Notice(this.t("notice.aiDictCleared"));
			return;
		}
		this.confirmDanger({
			title: this.t("confirm.clearAIDict.title"),
			message: this.t("confirm.clearAIDict.message", { n: String(n) }),
			onConfirm: () => {
				this.plugin.translator.clearAIDict();
				this.plugin.saveTranslatorData();
				new Notice(this.t("notice.aiDictCleared"));
			},
		});
	}

	/** 渲染本地向量索引构建行：按钮 + 实时状态（building→done/error/idle）+ 进度条 + Notice 提示 */
	private renderEmbeddingIndex(setting: Setting): void {
		// 进度条（building 时显示，其它态隐藏）
		const progress = setting.controlEl.createEl("progress", { cls: "pt-index-progress" });
		progress.max = 100;
		progress.value = 0;
		progress.setCssStyles({ display: "none", width: "100%", margin: "6px 0 0" });

		let btn: { setDisabled: (d: boolean) => void; setButtonText: (t: string) => void } | null = null;
		const renderState = () => {
			if (!btn) return;
			const st = this.plugin.localIndexState;
			if (st.status === "building") {
				let txt = this.t("settings.embedding.index.building", { p: String(st.progress), t: String(st.total) });
				// 0/N 阶段 = 首批嵌入在等模型下载/加载（首载 ~135MB，桥接下载无百分比），
				// 不加提示时用户会以为卡死（2026-09-16 用户实测反馈）
				if (st.progress === 0 && st.total > 0) {
					txt += "（首批嵌入等待模型就绪：首载约 135MB，进度见「模型就绪」行）";
				}
				setting.descEl.setText(txt);
				const pct = st.total > 0 ? Math.round((st.progress / st.total) * 100) : 0;
				progress.value = pct;
				progress.setCssStyles({ display: "" });
				btn.setDisabled(true);
				btn.setButtonText(this.t("settings.embedding.index.buildingBtn"));
			} else {
				if (st.status === "done")
					setting.descEl.setText(this.t("settings.embedding.index.done") + (st.message ? `（${st.message}）` : ""));
				else if (st.status === "error") setting.descEl.setText(this.t("settings.embedding.index.error") + (st.error ? `（${st.error}）` : ""));
				else setting.descEl.setText(this.t("settings.embedding.index.idle"));
				progress.setCssStyles({ display: "none" });
				btn.setDisabled(false);
				btn.setButtonText(this.t("settings.embedding.index.btn"));
			}
		};
		setting.addButton((b) => {
			btn = b;
			b.setButtonText(this.t("settings.embedding.index.btn")).onClick(async () => {
				if (this.plugin.localIndexState.status === "building") return;
				setting.descEl.setText(this.t("settings.embedding.index.start"));
				new Notice(this.t("settings.embedding.index.start"), 4000);
				// 构建期间轮询 localIndexState，实时刷新进度条（buildLocalIndex 内部用时间片让出主线程）
				const timer = window.setInterval(() => renderState(), 120);
				await this.plugin.buildLocalIndex(true);
				window.clearInterval(timer);
				const st = this.plugin.localIndexState;
				if (st.status === "done") {
					new Notice(
						this.t("settings.embedding.index.doneNotice", { p: String(st.progress) }) +
							(st.message ? `（${st.message}）` : ""),
						6000
					);
				} else if (st.status === "error") {
					new Notice(this.t("settings.embedding.index.errorNotice") + (st.error || ""), 10000);
				}
				renderState();
			});
		});
		renderState();
		void this.plugin.getLocalVectorStatus().then((st) => {
			// 若当前非构建态，补一行 SQLite 就绪状态（构建态不打断进度文案）
			if (this.plugin.localIndexState.status !== "building") {
				setting.descEl.setText(`${this.t("settings.embedding.index.idle")} · SQLite ${st.sqliteReady ? "✓" : "✗"}`);
			}
		}).catch(() => {});
	}
	/**
	 * 渲染搜索耗时诊断：展示最近一次搜索的分段计时（数据来自 AISearcher 的埋点）。
	 *
	 * 设置页不随搜索自动刷新，故提供「刷新」按钮手动取最新快照。
	 * 展示口径与自动告警一致：本地阶段合计（排除 LLM 网络耗时）——否则任何一次正常
	 * 搜索都会因为 LLM 延迟而「看起来慢」。
	 */
	private renderSearchTiming(setting: Setting): void {
		setting.settingEl.addClass("pt-setting-full-width");
		if (setting.infoEl) setting.infoEl.addClass("pt-setting-info-hidden");
		setting.controlEl.addClass("pt-setting-control-full");
		setting.controlEl.empty();

		const box = setting.controlEl.createDiv({ cls: "pt-timing-box" });

		const render = () => {
			box.empty();
			const snap = this.plugin.translator.getLastSearchTiming();
			const match = this.plugin.translator.getLastMatchDiagnostics();
			if (!snap && !match) {
				box.createDiv({ cls: "pt-timing-empty", text: this.t("settings.diagnostics.empty") });
				return;
			}
			if (snap) this.renderTimingSnapshot(box, snap);
			if (match) this.renderMatchDiagnostics(box, match);
		};

		setting.addButton((b) =>
			b.setButtonText(this.t("settings.diagnostics.refresh")).onClick(() => render())
		);
		render();
	}

	/** 把计时快照渲染成设置页诊断面板的第一部分。 */
	private renderTimingSnapshot(box: HTMLElement, snap: SearchTimingSnapshot): void {
		box.createDiv({
			cls: "pt-timing-total",
			text: this.t("settings.diagnostics.total", { total: snap.totalMs.toFixed(1) }),
		});
		box.createDiv({
			cls: "pt-timing-sub",
			text: this.t("settings.diagnostics.local", { local: localPhaseMs(snap).toFixed(1) }),
		});

		// 各阶段：名称 + 毫秒 + 占比条。用 <progress> 而非内联宽度，遵循
		// no-static-styles-assignment —— 动态宽度同样不走内联样式。
		const maxMs = Math.max(1, ...snap.phases.map((p) => p.ms));
		for (const p of snap.phases) {
			const row = box.createDiv({ cls: "pt-timing-row" });
			row.createSpan({ cls: "pt-timing-name", text: p.name });
			row.createSpan({ cls: "pt-timing-ms", text: `${p.ms.toFixed(1)} ms` });
			const bar = row.createEl("progress", {
				cls: p.name === PHASE.llmRank ? "pt-timing-bar-llm" : "pt-timing-bar",
			});
			bar.max = maxMs;
			bar.value = p.ms;
		}

		const counters = Object.entries(snap.counters);
		if (counters.length > 0) {
			box.createDiv({
				cls: "pt-timing-counters",
				text: counters.map(([k, v]) => `${k}=${v}`).join(" · "),
			});
		}

		box.createDiv({ cls: "pt-timing-hint", text: this.t("settings.diagnostics.hint") });
	}

	/** 渲染最近一次搜索的前 12 个最终候选及其召回证据。 */
	private renderMatchDiagnostics(box: HTMLElement, snapshot: SearchMatchDiagnosticsSnapshot): void {
		const section = box.createDiv({ cls: "pt-match-diagnostics" });
		section.createDiv({ cls: "pt-match-title", text: this.t("settings.diagnostics.match.title") });
		const mode = this.t(snapshot.mode === "local" ? "settings.diagnostics.match.mode.local" : "settings.diagnostics.match.mode.ai");
		const ids = snapshot.rankedIds.slice(0, 12);
		section.createDiv({
			cls: "pt-match-summary",
			text: this.t("settings.diagnostics.match.summary", {
				mode,
				results: String(snapshot.rankedIds.length),
				candidates: String(Object.keys(snapshot.diagnostics).length),
			}),
		});
		section.createDiv({ cls: "pt-match-query", text: `Query：${snapshot.query}` });

		if (ids.length === 0) {
			section.createDiv({ cls: "pt-match-empty", text: this.t("settings.diagnostics.match.empty") });
			return;
		}

		const none = this.t("settings.diagnostics.match.none");
		const rank = (value: number | null): string => value == null ? none : `#${value}`;
		const score = (value: number | null): string => value == null ? none : value.toFixed(4);
		const list = section.createDiv({ cls: "pt-match-list" });
		for (const [index, id] of ids.entries()) {
			const diagnostic = snapshot.diagnostics[id];
			const row = list.createDiv({ cls: "pt-match-row" });
			row.createDiv({ cls: "pt-match-name", text: `${index + 1}. ${snapshot.labels[id] || id}` });
			row.createDiv({ cls: "pt-match-id", text: id });
			if (!diagnostic) {
				row.createDiv({ cls: "pt-match-missing", text: this.t("settings.diagnostics.match.empty") });
				continue;
			}
			row.createDiv({
				cls: "pt-match-ranks",
				text: this.t("settings.diagnostics.match.rank", {
					keyword: rank(diagnostic.keywordRank),
					vector: rank(diagnostic.vectorRank),
					title: rank(diagnostic.titleRank),
				}),
			});
			row.createDiv({
				cls: "pt-match-scores",
				text: this.t("settings.diagnostics.match.score", {
					rrf: score(diagnostic.rrfScore),
					rerank: score(diagnostic.rerankScore),
				}),
			});
			const details = row.createDiv({ cls: "pt-match-details" });
			const appendDetail = (
				key: "settings.diagnostics.match.terms" | "settings.diagnostics.match.phrases" | "settings.diagnostics.match.intents" | "settings.diagnostics.match.negative",
				values: string[],
				cls?: string,
			) => {
				if (values.length > 0) details.createDiv({ cls, text: this.t(key, { value: values.join("、") }) });
			};
			appendDetail("settings.diagnostics.match.terms", diagnostic.matchedTerms);
			appendDetail("settings.diagnostics.match.phrases", diagnostic.phraseMatches);
			appendDetail("settings.diagnostics.match.intents", diagnostic.intentMatches);
			appendDetail("settings.diagnostics.match.negative", diagnostic.negativeMatches, "pt-match-negative");
		}
	}
}
