import { afterEach, describe, expect, it, vi } from "vitest";
import { DeviceTranslations } from "@data/storage/device-translations";

const card = { id: "demo", name: "Demo", description: "test", listIndex: 0 };
const result = { source: "online", provider: "google", translatedName: "示例", translatedDesc: "测试" } as const;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("设备翻译缓存的降级", () => {
	it("禁用设备存储时只翻译一次，保留仓库持久化路径", async () => {
		const db = new DeviceTranslations();
		const open = vi.fn(() => { throw new Error("storage unavailable"); });
		vi.stubGlobal("indexedDB", { open });
		const translate = vi.fn(async () => result);
		expect(await db.lookup([])).toEqual(new Map());
		expect(open).not.toHaveBeenCalled();
		expect(await db.lookup([card])).toEqual(new Map());
		expect(await db.resolve(card, translate)).toBe(result);
		expect(db.owns(result)).toBe(false);
		expect(translate).toHaveBeenCalledOnce();
	});

	it("数据库打开卡住时有超时，迟到的连接会关闭", async () => {
		vi.useFakeTimers();
		const close = vi.fn();
		const req = { result: { close }, onsuccess: () => {} };
		vi.stubGlobal("indexedDB", { open: () => req });
		const pending = new DeviceTranslations().resolve(card, async () => result);
		await vi.advanceTimersByTimeAsync(2600);
		expect(await pending).toBe(result);
		req.onsuccess();
		expect(close).toHaveBeenCalledOnce();
	});

	it("锁内翻译抛错不能触发第二次网络请求", async () => {
		vi.stubGlobal("navigator", { locks: { request: (_: string, run: () => Promise<unknown>) => run() } });
		const translate = vi.fn(async () => { throw new Error("timeout"); });
		await expect(new DeviceTranslations().resolve(card, translate)).rejects.toThrow("timeout");
		expect(translate).toHaveBeenCalledOnce();
	});

	it("B 站免费译文可命中共享缓存，不再重复请求翻译服务", async () => {
		const cached = { source: "online", provider: "bilibili", translatedName: "示例", translatedDesc: "测试" } as const;
		const row = { id: card.id, name: card.name, description: card.description, result: cached };
		let tx: { oncomplete?: () => void; objectStore: () => unknown };
		const store = {
			get: () => {
				const request = { result: row };
				queueMicrotask(() => tx.oncomplete?.());
				return request;
			},
		};
		const db = {
			close: () => {},
			transaction: () => {
				tx = { objectStore: () => store };
				return tx;
			},
		};
		const open = vi.fn(() => {
			const request = { result: db } as unknown as IDBOpenDBRequest;
			queueMicrotask(() => request.onsuccess?.(new Event("success")));
			return request;
		});
		vi.stubGlobal("indexedDB", { open });
		vi.stubGlobal("navigator", {});
		const translate = vi.fn(async () => result);
		const translations = new DeviceTranslations();
		expect(await translations.resolve(card, translate)).toBe(cached);
		expect(translate).not.toHaveBeenCalled();
		expect(translations.owns(cached)).toBe(true);
	});
});
