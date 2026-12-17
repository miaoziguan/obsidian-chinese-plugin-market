import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHttpClient, setHttpClient, type HttpRequestOptions } from "@data/net/http-port";
import { BilibiliClient, validTranslation } from "@translation/api/bilibili";

const request = vi.fn();
const response = (content: string, reason = "stop") => ({
	status: 200, text: "", headers: {},
	json: { choices: [{ finish_reason: reason, message: { content } }] },
});
function input(opts: HttpRequestOptions) {
	const prompt = JSON.parse(opts.body!).messages[0].content as string;
	return Object.values(JSON.parse(prompt.slice(prompt.indexOf("{")))) as string[];
}
function translated(opts: HttpRequestOptions) {
	return response(JSON.stringify(Object.fromEntries(input(opts).map((text, i) => [i, "译" + text]))));
}

beforeEach(() => {
	request.mockReset();
	setHttpClient({ request });
});
afterEach(() => {
	resetHttpClient();
	vi.useRealTimers();
});

describe("B 站 Index-Translate", () => {
	it("按序号匹配，保留专名，只发送源文，不带用户密钥或插件元数据", async () => {
		const client = new BilibiliClient();
		request.mockResolvedValue(response('{"1":"添加快捷键。","0":"Hotkeys++"}'));
		const plugin = { id: "private-id", author: "private-author", name: "Hotkeys++", description: "Add shortcuts." };
		const row = await client.translate(plugin);
		expect(row).toEqual({ provider: "bilibili", source: "online", translatedName: "Hotkeys++", translatedDesc: "添加快捷键。" });
		const opts = request.mock.calls[0][0];
		expect(opts.url).toBe("https://index-translate.bilibili.com/v1/chat/completions");
		expect(opts.method).toBe("POST");
		expect(opts.headers).toEqual({ "Content-Type": "application/json" });
		expect(JSON.parse(opts.body)).toMatchObject({
			model: "Index-Translate-35B-A3B", stream: false, chat_template_kwargs: { enable_thinking: false },
		});
		expect(input(opts)).toEqual(["Hotkeys++", "Add shortcuts."]);
		expect(opts.body).not.toContain("private-");
	});

	it.each([
		'{"0":"标题"}', '{"0":"标题","2":"描述"}', '{"0":"标题","1":"描述","2":"多余"}',
		'["标题","描述"]', "null", "not-json", '{"0":"Title","1":"Description"}',
		'{"0":"标题","1":"Description"}', '{"0":"标题","1":null}', '{"0":"","1":"描述"}',
	])("不缓存错位、无效或回显的插件译文 %s", async content => {
		request.mockResolvedValue(response(content));
		expect(await new BilibiliClient().translate({ name: "Title", description: "Description" })).toBeNull();
	});

	it("单条结构破坏不影响同批其他条目", async () => {
		request.mockResolvedValue(response('{"0":"加载","1":"显示行号","2":"查看 {PT0}"}'));
		expect(await new BilibiliClient().translateSegments(["Load {name}", "Show line numbers", "View [[Link]]"]))
			.toEqual([null, "显示行号", "查看 [[Link]]"]);
	});

	it("发送前隐藏双链、代码和 URL，恢复时逐项校验占位符", async () => {
		const client = new BilibiliClient();
		request.mockResolvedValue(response('{"0":"使用 {PT1} 打开 {PT0}，见 {PT2}","1":"重复 {PT0} {PT0}"}'));
		expect(await client.translateSegments(["Open [[Note]] with `cmd`, see https://example.org", "Use {x} {y}"]))
			.toEqual(["使用 `cmd` 打开 [[Note]]，见 https://example.org", null]);
		expect(input(request.mock.calls[0][0])).toEqual(["Open {PT0} with {PT1}, see {PT2}", "Use {PT0} {PT1}"]);
	});

	it.each([
		["{{name}} %s", "%s"], ["[[Note]]", "[Note]"], ["Visit", "访问 https://example.org"],
		["Open `file`", "打开文件"], ["Delete ${id}", "删除 {id}"], ["%d %d", "%d"],
	])("拒绝损坏的占位符和新链接 %s", (source, target) => {
		expect(validTranslation(source, target)).toBe(false);
	});

	it("只接收完整输出，容忍 Markdown JSON 围栏", async () => {
		request.mockResolvedValueOnce(response('{"0":"截断"}', "length"))
			.mockResolvedValueOnce(response('```json\n{"0":"译文"}\n```'));
		const c = new BilibiliClient();
		expect(await c.translateSegment("Incomplete")).toBeNull();
		expect(await c.translateSegment("Complete")).toBe("译文");
	});

	it("分块不截断长文本，结果与原顺序一致，最多两个请求并发", async () => {
		let live = 0, peak = 0;
		request.mockImplementation(async (opts: HttpRequestOptions) => {
			peak = Math.max(peak, ++live);
			await Promise.resolve();
			live--;
			return translated(opts);
		});
		const texts = [...Array.from({ length: 60 }, (_, i) => "Line " + i), "a".repeat(2000), "b".repeat(2000)];
		expect(await new BilibiliClient().translateSegments(texts)).toEqual(texts.map(s => "译" + s));
		expect(peak).toBe(2);
		expect(request.mock.calls.length).toBeGreaterThanOrEqual(4);
	});

	it("目录审核提示单独保留，不把提示本身算作英文描述已翻译", async () => {
		const c = new BilibiliClient();
		const suffix = " - This plugin has not been manually reviewed by Obsidian staff.";
		request.mockResolvedValueOnce(response('{"0":"标题","1":"Description"}'))
			.mockResolvedValueOnce(response('{"0":"标题","1":"描述"}'));
		const plugin = { name: "Title", description: "Description" + suffix };
		expect(await c.translate(plugin)).toBeNull();
		expect(input(request.mock.calls[0][0])).toEqual(["Title", "Description"]);
		expect((await c.translate(plugin))?.translatedDesc).toBe("描述 - 此插件未经 Obsidian 工作人员手动审核。");
	});

	it("描述只有链接时允许保留链接，并接受翻译后的标题", async () => {
		const plugin = { name: "Flashcard Sync", description: "https://example.org/sync" };
		request.mockResolvedValue(response('{"0":"闪卡同步","1":"{PT0}"}'));
		expect(await new BilibiliClient().translate(plugin)).toMatchObject({
			translatedName: "闪卡同步", translatedDesc: plugin.description,
		});
	});

	it("配额耗尽 JSON 即使 HTTP 200 也会开启熔断", async () => {
		const c = new BilibiliClient();
		request.mockResolvedValue({ status: 200, json: { error: { code: "insufficient_quota" } } });
		expect(await c.translateSegment("hello")).toBeNull();
		expect(c.isAvailable()).toBe(false);
	});

	it("空白、超长、未启用不发网络请求", async () => {
		const c = new BilibiliClient();
		expect(await c.translateSegments([" ", "x".repeat(3000)])).toEqual([" ", null]);
		c.setEnabled(false);
		expect(await c.translateSegment("Open")).toBeNull();
		expect(request).not.toHaveBeenCalled();
	});

	it("关闭后取消排队任务并丢弃在途结果", async () => {
		const c = new BilibiliClient();
		request.mockImplementation(translated);
		const pending = c.translateSegments(Array(51).fill("Open"));
		await Promise.resolve();
		c.setEnabled(false);
		expect(await pending).toEqual(Array(51).fill(null));
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("429 立即熔断，待冷却后恢复", async () => {
		vi.useFakeTimers();
		const c = new BilibiliClient();
		request.mockResolvedValueOnce({ status: 429 }).mockImplementation(translated);
		expect(await c.translateSegment("Open")).toBeNull();
		expect(await c.translateSegment("Close")).toBeNull();
		expect(request).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(15 * 60_000);
		expect(await c.translateSegment("Close")).toBe("译Close");
	});

	it("三次 504 后清空排队请求，冷却期间不再访问", async () => {
		const c = new BilibiliClient();
		request.mockResolvedValue({ status: 504 });
		const jobs = Array(150).fill("Open");
		expect(await c.translateSegments(jobs)).toEqual(jobs.map(() => null));
		expect(c.isAvailable()).toBe(false);
		expect(request.mock.calls.length).toBeLessThanOrEqual(4);
	});

	it("网络挂起有超时，超时后允许再试", async () => {
		vi.useFakeTimers();
		request.mockImplementation(() => new Promise(() => {}));
		const c = new BilibiliClient();
		const pending = c.translateSegment("Open");
		await vi.advanceTimersByTimeAsync(36_000);
		expect(await pending).toBeNull();
		expect(c.isAvailable()).toBe(true);
	});
});
