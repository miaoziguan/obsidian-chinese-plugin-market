#!/usr/bin/env node
/**
 * CHANGELOG 自动化维护（参考 WorkBuddy Code 发行说明格式：版本号 + 日期 + 新增功能 / 体验优化 / BUG修复）。
 *
 * 用法：
 *   npm run changelog                        # 为 manifest.json 版本补写 CHANGELOG.md 顶部条目（不覆盖已有条目）
 *   node scripts/update-changelog.mjs --force        # 强制按 git log 重新生成当前版本条目
 *   node scripts/update-changelog.mjs --check [ver]  # 校验 CHANGELOG.md 含指定版本条目（CI 门禁）
 *   node scripts/update-changelog.mjs --print [ver]  # 输出指定版本段落正文（供 GitHub Release notes）
 *   node scripts/update-changelog.mjs --backfill N   # 为最近 N 个已发布 tag 补写条目（历史初始化用）
 *
 * 分工：脚本从 git log 自动分类生成草稿；已存在的版本条目默认保留，
 * 便于发版前按用户视角润色文案（CI 只校验条目存在，Release 直接读取条目正文）。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHANGELOG_PATH = join(root, "CHANGELOG.md");
const HEADER = `# 更新日志

每个版本记录新增功能、体验优化与问题修复。条目由 \`npm run changelog\` 依据 git 提交自动生成，发版前可按用户视角润色；GitHub Release 的发行说明直接取自本文件。
`;

const SECTIONS = [
	{ key: "新增功能", match: /^feat(\(.+\))?:/ },
	{ key: "体验优化", match: /^(perf|refactor|style|docs|build|ci)(\(.+\))?:/ },
	{ key: "BUG修复", match: /^fix(\(.+\))?:/ },
];

/** 纯对用户无感知的提交不进发行说明 */
const SKIP = /^(chore|test)(\(.+\))?:/;

function git(args, allowFail = false) {
	try {
		return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch (e) {
		if (allowFail) return null;
		throw e;
	}
}

function manifestVersion() {
	return JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")).version;
}

function today() {
	return new Date().toISOString().slice(0, 10);
}

/** 取 [fromRef, toRef] 区间的提交主题（不含合并提交） */
function commitsBetween(fromRef, toRef) {
	const range = fromRef ? `${fromRef}..${toRef}` : toRef;
	const raw = git(["log", "--no-merges", "--format=%s", range]);
	return raw ? raw.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

/** 找 toRef 之前最近的一个版本 tag */
function previousTag(toRef) {
	return git(["describe", "--tags", "--abbrev=0", `${toRef}^`], true);
}

/** 去掉 conventional commit 前缀；中文正文已自带动词，避免拼出「修复消除…」这类病句 */
function humanize(subject) {
	const m = subject.match(/^(feat|fix|perf|refactor|style|docs|build|ci)(\(([^)]+)\))?:\s*(.+)$/);
	return m ? m[4] : subject;
}

/** 按「新增功能 / 体验优化 / BUG修复」分组生成版本段落（含标题行） */
export function formatEntry(version, date, subjects) {
	const groups = new Map(SECTIONS.map((s) => [s.key, []]));
	const seen = new Set();
	for (const raw of subjects) {
		if (SKIP.test(raw) || /^chore\(release\): bump to/.test(raw)) continue;
		const text = humanize(raw);
		if (seen.has(text)) continue;
		seen.add(text);
		const section = SECTIONS.find((s) => s.match.test(raw));
		groups.get(section ? section.key : "体验优化").push(text);
	}
	const lines = [`## ${version} (${date})`];
	for (const [key, items] of groups) {
		if (items.length === 0) continue;
		lines.push("", `### ${key}`, ...items.map((t) => `- ${t}`));
	}
	if (lines.length === 1) lines.push("", "### 体验优化", "- 版本维护与稳定性改进");
	return lines.join("\n");
}

/** 从 CHANGELOG.md 中提取指定版本的段落（含标题行），不存在返回 null */
export function extractEntry(text, version) {
	const re = new RegExp(`^## \\[?${version.replace(/\./g, "\\.")}\\]?\\b`, "m");
	const m = text.match(re);
	if (!m || m.index === undefined) return null;
	const rest = text.slice(m.index);
	const next = rest.indexOf("\n## ", 1);
	return (next === -1 ? rest : rest.slice(0, next)).trim();
}

/** 插入或替换指定版本段落，保持按版本倒序 */
function upsertEntry(text, entry, version) {
	const existing = extractEntry(text, version);
	if (existing) return text.replace(existing, entry);
	const headerEnd = text.indexOf("\n## ");
	if (headerEnd === -1) return `${text.trimEnd()}\n\n${entry}\n`;
	return `${text.slice(0, headerEnd).trimEnd()}\n\n${entry}\n\n${text.slice(headerEnd + 1).trimStart()}`;
}

function readChangelog() {
	return existsSync(CHANGELOG_PATH) ? readFileSync(CHANGELOG_PATH, "utf8") : HEADER;
}

function buildEntryForVersion(version, toRef = version) {
	const prev = previousTag(toRef);
	const subjects = commitsBetween(prev, toRef);
	const date = git(["log", "-1", "--format=%cs", toRef], true) || today();
	return formatEntry(version, date, subjects);
}

function main() {
	const args = process.argv.slice(2);
	const flag = (name) => args.includes(name);
	const argOf = (name) => {
		const i = args.indexOf(name);
		return i === -1 ? null : args[i + 1];
	};
	const version = argOf("--version") || manifestVersion();

	if (flag("--check")) {
		const target = args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || version;
		const text = readChangelog();
		if (!extractEntry(text, target)) {
			console.error(`✗ CHANGELOG.md 缺少版本 ${target} 的条目，请先执行 npm run changelog`);
			process.exit(1);
		}
		console.log(`✓ CHANGELOG.md 包含 ${target} 条目`);
		return;
	}

	if (flag("--print")) {
		const target = args.find((a) => /^\d+\.\d+\.\d+$/.test(a)) || version;
		const entry = extractEntry(readChangelog(), target) ?? buildEntryForVersion(target);
		// 去掉标题行，只输出正文作为 GitHub Release notes
		const body = entry.replace(/^## .+\n/, "").trim();
		console.log(body);
		return;
	}

	if (flag("--backfill")) {
		const count = Number(argOf("--backfill")) || 10;
		const tags = git(["tag", "--list", "--sort=version:refname"])
			.split("\n")
			.filter((t) => /^\d+\.\d+\.\d+$/.test(t))
			.slice(-count);
		let text = readChangelog();
		for (const tag of tags) {
			if (extractEntry(text, tag)) continue;
			text = upsertEntry(text, buildEntryForVersion(tag, tag), tag);
		}
		writeFileSync(CHANGELOG_PATH, text);
		console.log(`✓ 已补写最近 ${tags.length} 个版本条目`);
		return;
	}

	const text = readChangelog();
	if (!flag("--force") && extractEntry(text, version)) {
		console.log(`✓ CHANGELOG.md 已有 ${version} 条目，保留人工润色文案（--force 可重建）`);
		return;
	}
	const entry = buildEntryForVersion(version, git(["tag", "-l", version], true) ? version : "HEAD");
	writeFileSync(CHANGELOG_PATH, upsertEntry(text, entry, version));
	console.log(`✓ 已生成 ${version} 条目`);
}

main();
