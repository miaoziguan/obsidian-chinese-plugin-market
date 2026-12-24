/**
 * 一键更新已安装的社区插件（桌面端）。
 *
 * 复用直链安装（direct-install.ts）的「下载 → 写盘 → 重载」三段式逻辑，
 * 但来源从「用户直链」改为「官方仓库 repo」：
 *   - repo（owner/name）经 buildManifestUrl / buildMainJsUrl 拼成 raw.githubusercontent
 *     源（与洞察/信号抓取同源，自动享受镜像容错）；
 *   - 下载 manifest.json / main.js / styles.css 三件套，覆盖写盘；
 *   - disable + enablePluginAndSave 让新代码生效（与 installFromUrl 一致）。
 *
 * 移动端限制：Obsidian 移动端禁止写入 plugins 目录，故直接拒绝并提示回原生设置面板。
 */

import { type App, Platform, requireApiVersion } from "obsidian";
import { asAppInternals } from "@data/platform/obsidian-internals";
import { fetchCanonical, getDataSourceClient } from "@data/net/data-source-client";
import { buildManifestUrl } from "@domain/compare/plugin-insight";
import { resolveUrl, type MirrorConfig } from "@domain/catalog/mirror";
import { githubReleaseAssetUrls } from "@app/direct-install";
import { makeT } from "@shared/i18n";

const t = makeT();

/** 插件 manifest 最小形状（obsidian 包未导出 Manifest 类型，按需本地声明） */
interface Manifest {
	id: string;
	version?: string;
	main?: string;
	minAppVersion?: string;
	name?: string;
}

/** 从 owner/name 字符串反解 */
function parseRepo(repo: string): { owner: string; repo: string } | null {
	const cleaned = repo.replace(/^\/+|\/+$/g, "");
	const parts = cleaned.split("/");
	if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
	return { owner: parts[0], repo: parts[1] };
}

/** 构造任意文件的 raw 源码树 URL（经镜像），ref 缺省取 HEAD（最新） */
function buildRawUrl(repo: string, file: string, mirror: MirrorConfig, ref = "HEAD"): string {
	const gh = parseRepo(repo);
	if (!gh) return "";
	const rawUrl = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${ref}/${file}`;
	return resolveUrl(rawUrl, mirror);
}

/** 构造仓库内任意 ref（分支/tag）的 raw URL（经镜像） */
function buildRawUrlAtRef(
	gh: { owner: string; repo: string },
	ref: string,
	file: string,
	mirror: MirrorConfig,
): string {
	const rawUrl = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${ref}/${file}`;
	return resolveUrl(rawUrl, mirror);
}

/** 构造 Release 资产 URL（严格模式：只认指定 tag，不用 latest 兜底，保证版本精确） */
function strictReleaseAssetUrls(
	gh: { owner: string; repo: string },
	file: string,
	ref: string,
): string[] {
	const tag = encodeURIComponent(ref);
	return [`https://github.com/${gh.owner}/${gh.repo}/releases/download/${tag}/${file}`];
}

/**
 * tag 变体：社区既可能打 `1.2.3` 也可能打 `v1.2.3`。
 * 返回「原样优先、另一形态兜底」的候选顺序。
 */
export function tagVariants(version: string): string[] {
	const v = version.trim();
	if (!v) return [];
	const noV = v.replace(/^v/i, "");
	const withV = `v${noV}`;
	const out = v.startsWith("v") || v.startsWith("V") ? [v, noV] : [v, withV];
	return [...new Set(out.filter(Boolean))];
}

/** 经自适应数据源请求规范 URL；把失败转为 status=0 以兼容原有错误提示流程 */
async function requestAdaptive(url: string): Promise<{ status: number; text: string }> {
	try {
		const { response, source } = await fetchCanonical(url, { method: "GET" });
		if (source.thirdParty && /(?:\.js|\.css)(?:\?|$)/i.test(url)) {
			getDataSourceClient().reportProxyAsset(source.label);
		}
		return { status: response.status, text: typeof response.text === "string" ? response.text : "" };
	} catch (e: unknown) {
		const m = String(e).match(/HTTP (\d{3})/);
		return { status: m ? Number(m[1]) : 0, text: "" };
	}
}

/**
 * 依次尝试候选 URL 取文本：404/410 继续下一个来源，其它状态码直接抛错。
 * @param optional true 时全部未命中返回 null 而非抛错（styles.css 这类可选文件）
 */
async function fetchFirstUrl(
	urls: string[],
	fileLabel: string,
	optional: boolean,
): Promise<string | null> {
	let lastStatus = 0;
	for (const url of urls) {
		const r = await requestAdaptive(url);
		if (r.status >= 200 && r.status < 300) return r.text;
		if (r.status !== 404 && r.status !== 410) {
			throw new Error(t("action.update.fetchFail", { file: fileLabel, code: String(r.status) }));
		}
		lastStatus = r.status;
	}
	if (optional) return null;
	throw new Error(t("action.update.fetchFail", { file: fileLabel, code: String(lastStatus || 404) }));
}

/**
 * 拉取文件：先走 raw 源码树（镜像），404/410 再回退 GitHub Release 资产。
 * 这是为 Vinzent03/obsidian-git 这类不提交 main.js 到源码树的插件准备的。
 */
export async function fetchWithReleaseFallback(
	repo: string,
	file: string,
	version: string,
	mirror: MirrorConfig,
	optional = false,
): Promise<string | null> {
	const gh = parseRepo(repo);
	const urls: string[] = [];
	const raw = buildRawUrl(repo, file, mirror);
	if (raw) urls.push(raw);
	if (gh) urls.push(...githubReleaseAssetUrls(gh, file, version || undefined));
	let lastStatus = 0;
	for (const url of urls) {
		const r = await requestAdaptive(url);
		if (r.status >= 200 && r.status < 300) return r.text;
		// 500/403 等不继续试下一个来源，直接抛错（当成服务端问题）
		if (r.status !== 404 && r.status !== 410) {
			throw new Error(t("action.update.fetchFail", { file, code: String(r.status) }));
		}
		lastStatus = r.status;
	}
	if (optional) return null;
	throw new Error(t("action.update.fetchFail", { file, code: String(lastStatus || 404) }));
}

/**
 * 把已安装插件升级到官方仓库最新版本，或固定安装到指定版本（BRAT 式）。
 *
 * @param app     Obsidian App（写盘 + 重载插件实例）
 * @param id      插件 id（用于写盘目录与校验 manifest.id）
 * @param repo    插件仓库 owner/name（来自官方列表 PluginInfo.repo）
 * @param mirror  镜像配置（manifest/main.js 下载源）
 * @param version 可选：指定版本（GitHub tag）。传入时严格按该 tag 取三件套，不回落 latest
 * @returns 安装后的 Manifest（含版本号）
 * @throws 移动端 / 无仓库 / 下载失败 / 启用失败等错误（调用方负责 Notice）
 */
export async function updatePluginCore(
	app: App,
	id: string,
	repo: string,
	mirror: MirrorConfig,
	version?: string,
): Promise<Manifest> {
	if (Platform.isMobile) throw new Error(t("action.update.mobileBlocked"));
	if (!repo) throw new Error(t("action.update.noRepo"));

	if (version && version.trim()) return installPinnedVersion(app, id, repo, mirror, version.trim());

	// 1) 拉最新 manifest 原始文本（用 installFromUrl 同款校验，避免覆盖成装不上的版本）
	const manUrl = buildManifestUrl(repo, mirror);
	if (!manUrl) throw new Error(t("action.update.noRepo"));
	const manResp = await requestAdaptive(manUrl);
	if (manResp.status < 200 || manResp.status >= 300) {
		throw new Error(t("action.update.fetchFail", { file: "manifest.json", code: String(manResp.status) }));
	}
	const man = JSON.parse(manResp.text) as Manifest;
	assertManifest(man, id);

	// 2) 下载 main.js（必选）/ styles.css（可选）
	// 源码树优先（享镜像），404 则回退 GitHub Release 资产（很多插件不把构建产物提交到 git）
	const mainFile = man.main && man.main.trim() ? man.main.trim() : "main.js";
	const mainText = await fetchWithReleaseFallback(repo, mainFile, man.version ?? "", mirror);
	if (!mainText || !mainText.trim()) throw new Error(t("directInstall.emptyMain"));
	const cssText = await fetchWithReleaseFallback(repo, "styles.css", man.version ?? "", mirror, true);

	await writeAndReload(app, id, manResp.text, mainText, cssText);
	return man;
}

/** manifest 校验（id 一致 + 本机 API 版本满足），写盘前必须通过 */
function assertManifest(man: Manifest, id: string): void {
	if (typeof man.id !== "string" || man.id !== id) throw new Error(t("directInstall.badManifest"));
	// 写盘不可逆：先确认新版本在本机能跑起来
	if (man.minAppVersion && !requireApiVersion(man.minAppVersion)) {
		throw new Error(t("directInstall.minApp", { v: man.minAppVersion }));
	}
}

/** 写盘三件套 + 重载插件实例（更新与固定版本共用同一收尾逻辑） */
async function writeAndReload(
	app: App,
	id: string,
	manText: string,
	mainText: string,
	cssText: string | null,
): Promise<void> {
	// 写盘覆盖（manifest / main.js 必写；styles.css 新版无则删旧）
	const ad = app.vault.adapter;
	const dir = app.vault.configDir + "/plugins/" + id;
	if (!(await ad.exists(dir))) await ad.mkdir(dir);
	await ad.write(dir + "/manifest.json", manText);
	await ad.write(dir + "/main.js", mainText);
	if (cssText != null) await ad.write(dir + "/styles.css", cssText);
	else if (await ad.exists(dir + "/styles.css")) await ad.remove(dir + "/styles.css");

	// 重载插件实例（先停后起，否则新代码不生效）
	const plugins = asAppInternals(app).plugins;
	if (!plugins) throw new Error(t("directInstall.noPluginsApi"));
	await plugins.loadManifests?.();
	if (plugins.manifests?.[id] || plugins.enabledPlugins?.has?.(id)) {
		await plugins.disablePlugin?.(id);
	}
	if (plugins.enablePluginAndSave) await plugins.enablePluginAndSave(id);
	else if (plugins.enablePlugin) await plugins.enablePlugin(id);
	else throw new Error(t("directInstall.noPluginsApi"));
	const stillEnabled = plugins.enabledPlugins?.has?.(id) ?? Boolean(plugins.manifests?.[id]);
	if (!stillEnabled) throw new Error(t("directInstall.enableFailed"));
}

/**
 * 固定安装：严格按指定 tag（含 v 前缀变体）取 manifest / main.js / styles.css。
 *
 * 与「跟随最新」的差别：**不做 latest 兜底**——否则用户点了 v1.2.3 却装成最新版，
 * 违背「固定版本」语义。候选顺序仍是「源码树优先（享镜像），Release 资产兜底」
 * （很多插件不把构建产物提交到 git，只在 Release 挂 main.js）。
 */
async function installPinnedVersion(
	app: App,
	id: string,
	repo: string,
	mirror: MirrorConfig,
	version: string,
): Promise<Manifest> {
	const gh = parseRepo(repo);
	if (!gh) throw new Error(t("action.update.noRepo"));
	const refs = tagVariants(version);
	if (refs.length === 0) throw new Error(t("action.update.noRepo"));

	// 1) manifest：先定版本再决定入口文件名
	const manUrls: string[] = [];
	for (const ref of refs) {
		manUrls.push(buildRawUrlAtRef(gh, ref, "manifest.json", mirror));
		manUrls.push(...strictReleaseAssetUrls(gh, "manifest.json", ref));
	}
	const manText = (await fetchFirstUrl(manUrls, "manifest.json", false)) as string;
	const man = JSON.parse(manText) as Manifest;
	assertManifest(man, id);

	// 2) main.js（必选）/ styles.css（可选）
	const mainFile = man.main && man.main.trim() ? man.main.trim() : "main.js";
	const mainUrls: string[] = [];
	const cssUrls: string[] = [];
	for (const ref of refs) {
		mainUrls.push(buildRawUrlAtRef(gh, ref, mainFile, mirror));
		mainUrls.push(...strictReleaseAssetUrls(gh, mainFile, ref));
		cssUrls.push(buildRawUrlAtRef(gh, ref, "styles.css", mirror));
		cssUrls.push(...strictReleaseAssetUrls(gh, "styles.css", ref));
	}
	const mainText = await fetchFirstUrl(mainUrls, mainFile, false);
	if (!mainText || !mainText.trim()) throw new Error(t("directInstall.emptyMain"));
	const cssText = await fetchFirstUrl(cssUrls, "styles.css", true);

	await writeAndReload(app, id, manText, mainText, cssText);
	return man;
}
