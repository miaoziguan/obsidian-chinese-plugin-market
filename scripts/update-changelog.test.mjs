import { test } from "node:test";
import assert from "node:assert/strict";
import { formatEntry, extractEntry } from "./update-changelog.mjs";

test("formatEntry 按新增功能 / 体验优化 / BUG修复分组并跳过纯版本维护提交", () => {
	const entry = formatEntry("2.68.32", "2026-12-30", [
		"feat(search): 支持按分类筛选",
		"fix(ui): 修复卡片标题重叠",
		"perf(cache): 降低打开设置页的阻塞",
		"chore(release): bump to 2.68.32",
		"test(core): 补回归用例",
		"fix(ui): 修复卡片标题重叠", // 去重
	]);
	assert.equal(entry, [
		"## 2.68.32 (2026-12-30)",
		"",
		"### 新增功能",
		"- 支持按分类筛选",
		"",
		"### 体验优化",
		"- 降低打开设置页的阻塞",
		"",
		"### BUG修复",
		"- 修复卡片标题重叠",
	].join("\n"));
});

test("formatEntry 无有效提交时给出兜底段落", () => {
	const entry = formatEntry("2.68.32", "2026-12-30", ["chore(release): bump to 2.68.32"]);
	assert.match(entry, /### 体验优化\n- 版本维护与稳定性改进/);
});

test("extractEntry 精确提取指定版本段落，兼容带方括号标题", () => {
	const text = [
		"# 更新日志",
		"",
		"## 2.68.31 (2026-12-30)",
		"",
		"### BUG修复",
		"- 修复 A",
		"",
		"## [2.68.30] - 2026-12-30",
		"",
		"### 体验优化",
		"- 优化 B",
	].join("\n");
	assert.equal(extractEntry(text, "2.68.31"), "## 2.68.31 (2026-12-30)\n\n### BUG修复\n- 修复 A");
	assert.equal(extractEntry(text, "2.68.30"), "## [2.68.30] - 2026-12-30\n\n### 体验优化\n- 优化 B");
	assert.equal(extractEntry(text, "2.68.29"), null);
});
