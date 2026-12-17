/** 同一 Obsidian 存储分区内的窗口共享。每个插件只保留一条公开目录译文。 */
const DATABASE = "chinese-plugin-market-translations";
const STORE = "cards";

export interface PublicCard {
	id: string;
	name: string;
	description: string;
	listIndex?: number;
}

export interface FreeTranslation {
	source: "online";
	/** tencent-transmart 仅用于兼容旧缓存；新译文由 bilibili / google / mymemory 产生。 */
	provider: "bilibili" | "tencent-transmart" | "google" | "mymemory";
	translatedName: string;
	translatedDesc: string;
}

interface Entry {
	id: string;
	name: string;
	description: string;
	result: FreeTranslation;
}

function matches(row: Entry | undefined, card: PublicCard): row is Entry {
	const r = row?.result;
	return card.listIndex != null && !!row && row.id === card.id && row.name === card.name && row.description === card.description &&
		r?.source === "online" && ["bilibili", "tencent-transmart", "google", "mymemory"].includes(r.provider) &&
		typeof r.translatedName === "string" && !!r.translatedName.trim() && typeof r.translatedDesc === "string" &&
		(!card.description.trim() || !!r.translatedDesc.trim());
}

function openDatabase(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = window.indexedDB.open(DATABASE, 1);
		let expired = false;
		const timer = window.setTimeout(() => {
			expired = true;
			reject(new Error("打开设备翻译缓存超时"));
		}, 2500);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
		request.onerror = () => {
			window.clearTimeout(timer);
			reject(request.error);
		};
		request.onsuccess = () => {
			window.clearTimeout(timer);
			const db = request.result;
			if (expired) db.close();
			else {
				db.onversionchange = () => db.close();
				resolve(db);
			}
		};
	});
}

// 等待事务提交后再释放跨窗口锁，避免第二个窗口读到空值。
async function transact<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const db = await openDatabase();
	try {
		return await new Promise<T>((resolve, reject) => {
			const tx = db.transaction(STORE, mode);
			const request = action(tx.objectStore(STORE));
			tx.oncomplete = () => resolve(request.result);
			tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}

export class DeviceTranslations {
	// 标记仅存在内存，便于区分同 ID 的旧仓库译文和本次从共享库获得的译文。
	private readonly shared = new WeakMap<object, Entry>();

	owns(value: object): boolean {
		return this.shared.has(value);
	}

	stale(card: PublicCard, value: object): boolean {
		const row = this.shared.get(value);
		return !!row && !matches(row, card);
	}

	private remember(row: Entry): FreeTranslation {
		this.shared.set(row.result, row);
		return row.result;
	}

	/** 构建离线搜索索引前读一次已有记录。不会为目录缺项发网络请求。 */
	async lookup(cards: PublicCard[]): Promise<Map<string, FreeTranslation>> {
		const hits = new Map<string, FreeTranslation>();
		if (!cards.length) return hits;
		const wanted = new Map(cards.map(p => [p.id, p]));
		try {
			// 只读取本仓缺少的卡片，避免每次打开都反序列化整库。
			await transact("readonly", store => {
				const keys = store.getAllKeys();
				keys.onsuccess = () => {
					for (const key of keys.result) {
						if (typeof key !== "string") continue;
						const card = wanted.get(key);
						if (!card) continue;
						const get = store.get(key);
						get.onsuccess = () => {
							const row: Entry | undefined = get.result;
							if (matches(row, card)) hits.set(key, this.remember(row));
						};
					}
				};
				return keys;
			});
		} catch { /* 存储不可用时继续使用原有仓库缓存。 */ }
		return hits;
	}

	async resolve(card: PublicCard, translate: () => Promise<FreeTranslation | null>): Promise<FreeTranslation | null> {
		// 只有公开目录列表会设置 listIndex。本地插件、README、设置文案均不入库。
		if (card.listIndex == null) return translate();
		let started = false;
		const run = async () => {
			started = true;
			try {
				const row: Entry | undefined = await transact("readonly", store => store.get(card.id));
				if (matches(row, card)) return this.remember(row);
			} catch { return translate(); }

			const result = await translate();
			if (!result) return null;
			const row = { id: card.id, name: card.name, description: card.description, result };
			if (!matches(row, card)) return result;
			try {
				await transact("readwrite", store => store.put(row));
				return this.remember(row);
			} catch { return result; } // 写失败时沿用仓库持久化，不重复翻译。
		};
		try {
			if (navigator.locks) return await navigator.locks.request(DATABASE + ":" + card.id, run);
		} catch (error) {
			if (started) throw error;
		}
		return run();
	}
}
