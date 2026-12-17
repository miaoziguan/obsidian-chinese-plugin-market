const { test, expect } = require("@playwright/test");

const card = { id: "shared-example", name: "Calendar", description: "Show events", listIndex: 0 };
async function start(page) {
	await page.goto("/test/e2e/harness-plugin.html");
	await page.evaluate(async () => {
		await window.__e2ePlugin.startPlugin();
		const plugin = window.__e2ePlugin.getInstance();
		window.translator = plugin.translator;
		window.calls = 0;
		plugin.translator.transmartClient.translate = async () => null;
		plugin.translator.googleClient.translate = async p => {
			window.calls++;
			await new Promise(resolve => setTimeout(resolve, 100));
			return { source: "online", provider: "google", translatedName: "日历", translatedDesc: "译 " + p.description };
		};
	});
}

test("同设备两个仓库同时请求同一张卡片，只翻一次，不写仓库 JSON 或翻译记忆", async ({ page, context }) => {
	const other = await context.newPage();
	const pages = [page, other];
	await Promise.all(pages.map(start));
	const results = await Promise.all(pages.map(p => p.evaluate(async card => {
		const plugin = window.__e2ePlugin.getInstance();
		const t = plugin.translator;
		const row = await t.translatePlugin(card);
		let persisted;
		plugin.storage.saveTranslatorCache = async data => { persisted = data.cache; };
		plugin._lastTranslatorFingerprint = null;
		await plugin._saveTranslatorDataImmediate(false);
		return { row, calls: window.calls, persisted: !!persisted[card.id], queued: t.enqueueOnlineTM(card.id), tm: !!t.tmApproved[card.id] };
	}, card)));
	expect(results[0].calls + results[1].calls).toBe(1);
	for (const result of results) {
		expect(result).toMatchObject({ row: { translatedName: "日历" }, persisted: false, queued: false, tm: false });
	}

	await start(other);
	const res = await other.evaluate(async card => {
		const t = window.translator;
		await t.loadDeviceTranslations([card]);
		const cached = t.mergeOffline([card]).results[card.id];
		const changed = { ...card, description: "New events" };
		const invalidated = t.mergeOffline([changed]).pending.length;
		const updated = await t.translatePlugin(changed);
		return { cached, invalidated, updated, calls: window.calls };
	}, card);
	expect(res).toMatchObject({ cached: { translatedDesc: "译 Show events" }, invalidated: 1, updated: { translatedDesc: "译 New events" }, calls: 1 });
});

test("无目录标记的本地插件不共享，仓库私有译文优先", async ({ page, context }) => {
	const other = await context.newPage();
	await Promise.all([start(page), start(other)]);
	await page.evaluate(async card => {
		await window.translator.translatePlugin(card);
	}, card);
	const state = await other.evaluate(async card => {
		const t = window.translator;
		const local = { ...card, listIndex: undefined };
		await t.loadDeviceTranslations([local]);
		await t.translatePlugin(local);
		const localCalls = window.calls;
		t.cache[card.id] = { source: "custom", translatedName: "个人日历", translatedDesc: "个人" };
		await t.loadDeviceTranslations([card]);
		return { localCalls, name: (await t.translatePlugin(card)).translatedName };
	}, card);
	expect(state).toEqual({ localCalls: 1, name: "个人日历" });
});
