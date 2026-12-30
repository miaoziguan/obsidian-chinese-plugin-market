import { describe, it, expect, vi, afterEach } from "vitest";
import { MemoryStoragePort, type StoragePort } from "@data/storage/storage-port";
import { PluginStorage } from "@data/storage/plugin-storage";
import { SettingsTranslator } from "./settings-translator";
import type { Translator } from "@domain/catalog/translator";

const PID = "chinese-plugin-market";
const PATH = (name: string) => `.obsidian/plugins/${PID}/${name}`;

afterEach(() => {
	vi.restoreAllMocks();
});

describe("PluginStorage · 设置页翻译缓存备份与串行写盘", () => {
	it("写前备份上一次合法内容；主文件损坏时回退 .bak，不丢老译文", async () => {
		const port = new MemoryStoragePort();
		const storage = new PluginStorage(port, PID);
		await storage.saveSettingsTranslateCache({ Enable: "旧译文" });
		await storage.saveSettingsTranslateCache({ Enable: "新译文" });
		// 模拟主文件被抹坏
		await port.write(PATH("settings-translate-cache.json"), "{ 坏");

		expect(await storage.loadSettingsTranslateCache()).toEqual({ Enable: "旧译文" });
	});

	it("主文件与 .bak 都不可用时才回退 data.json 旧缓存", async () => {
		const port = new MemoryStoragePort();
		const storage = new PluginStorage(port, PID);
		await port.write(PATH("settings-translate-cache.json"), "{ 坏");
		await port.write(PATH("settings-translate-cache.json.bak"), "也坏");
		expect(await storage.loadSettingsTranslateCache({ settingsTranslateCache: { Legacy: "旧" } }))
			.toEqual({ Legacy: "旧" });
	});

	it("并发写入按调用顺序串行落盘，清空不会被旧写复活", async () => {
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((r) => { releaseFirst = r; });
		let writes = 0;
		const port: StoragePort = {
			exists: async () => false,
			read: async () => "",
			write: async (path, data) => {
				writes++;
				if (writes === 1) await firstGate; // 第一次写（备份/旧内容）卡住，制造并发窗口
				mem.set(path, data);
			},
		};
		const mem = new Map<string, string>();
		const storage = new PluginStorage(port, PID);
		const p1 = storage.saveSettingsTranslateCache({ Old: "旧" });
		const p2 = storage.saveSettingsTranslateCache({});
		releaseFirst();
		await Promise.all([p1, p2]);

		const parsed = JSON.parse(mem.get(PATH("settings-translate-cache.json")) ?? "{}");
		expect(parsed.cache).toEqual({});
	});
});

describe("SettingsTranslator · 按插件强制重翻", () => {
	const created: SettingsTranslator[] = [];
	afterEach(() => {
		for (const st of created.splice(0)) st.disable();
	});

	function make(seg: (text: string) => string | null) {
		const root = document.createElement("div");
		document.body.appendChild(root);
		const text = document.createElement("span");
		text.textContent = "Enable Autocomplete";
		root.appendChild(text);
		const app = {
			plugins: { manifests: { copilot: { id: "copilot", name: "Copilot" } } },
			setting: {
				activeTab: { plugin: { manifest: { id: "copilot" } }, containerEl: root },
			},
		};
		const translator = {
			translateTextSegment: vi.fn(async (t: string) => seg(t)),
			translateTextSegments: vi.fn(async (texts: string[]) => texts.map((t) => seg(t))),
		};
		const onCacheChange = vi.fn();
		const st = new SettingsTranslator(
			app as never,
			translator as unknown as Translator,
			() => ({ enabled: true, provider: "free", blacklist: [] }),
			onCacheChange,
		);
		st.loadCache({ "Enable Autocomplete": "旧译文" });
		st.enable();
		created.push(st);
		return { st, root, text, translator, onCacheChange };
	}

	it("跳过缓存用原文重新送翻，覆写 DOM、缓存并触发落盘", async () => {
		const { st, text, translator, onCacheChange } = make((t) => (t === "Enable Autocomplete" ? "新译文" : null));
		// 模拟首次打开命中旧缓存：DOM 通道同步回填并记录原文→旧译文
		await (st as unknown as { dom: { scanNow(): Promise<void> } }).dom.scanNow();
		expect(text.textContent).toBe("旧译文");
		expect(translator.translateTextSegments).not.toHaveBeenCalled();
		onCacheChange.mockClear();

		const n = await st.forceRetranslateCurrentPage("copilot");
		expect(n).toBe(1);
		expect(text.textContent).toBe("新译文");
		expect(st.getCached("Enable Autocomplete")).toBe("新译文");
		expect(translator.translateTextSegments).toHaveBeenCalledWith(
			["Enable Autocomplete"],
			"free",
		);
		expect(onCacheChange).toHaveBeenCalled();
	});

	it("目标插件 ID 不匹配时不重翻也不发请求", async () => {
		const { st, text, translator } = make(() => "新译文");
		text.textContent = "旧译文";
		expect(await st.forceRetranslateCurrentPage("other-plugin")).toBe(-1);
		expect(text.textContent).toBe("旧译文");
		expect(translator.translateTextSegments).not.toHaveBeenCalled();
	});
});
