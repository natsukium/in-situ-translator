const DB_NAME = "translations";
const STORE = "entries";
export const MAX_ENTRIES = 50_000;
const EVICT_EVERY = 1000;

interface Entry {
  key: string;
  translation: string;
  usedAt: number;
}

let dbPromise: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("usedAt", "usedAt");
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = db.onversionchange = () => {
        db.close();
        if (dbPromise === opening) dbPromise = undefined;
      };
      // Chrome's service worker rarely lives for EVICT_EVERY writes, so each start trims too.
      void evict(db).catch(() => {});
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((e: unknown) => {
    dbPromise = undefined;
    throw e;
  });
  return (dbPromise = opening);
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheKey(parts: string[]): Promise<string> {
  // JSON keeps the encoding injective: joining with a separator lets parts that
  // contain it collide, and it escapes lone surrogates TextEncoder would replace.
  const data = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function cacheGet(key: string): Promise<string | undefined> {
  const db = await open();
  const entry = await request<Entry | undefined>(
    db.transaction(STORE).objectStore(STORE).get(key),
  );
  if (!entry) return undefined;
  entry.usedAt = Date.now();
  db.transaction(STORE, "readwrite").objectStore(STORE).put(entry);
  return entry.translation;
}

let writes = 0;

export async function cachePut(key: string, translation: string): Promise<void> {
  const db = await open();
  await request(
    db.transaction(STORE, "readwrite").objectStore(STORE).put({ key, translation, usedAt: Date.now() }),
  );
  if (++writes % EVICT_EVERY === 0) await evict(db);
}

async function evict(db: IDBDatabase): Promise<void> {
  // Counted first in a read-only transaction, which lookups need not wait behind, since the
  // count rarely finds the cache over its limit; counted again where the deletes happen,
  // as writes in between can change the excess.
  if ((await request(db.transaction(STORE).objectStore(STORE).count())) <= MAX_ENTRIES) return;
  const store = db.transaction(STORE, "readwrite").objectStore(STORE);
  const excess = (await request(store.count())) - MAX_ENTRIES;
  if (excess <= 0) return;
  let removed = 0;
  const cursorReq = store.index("usedAt").openCursor();
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (!cursor || removed >= excess) return;
    cursor.delete();
    removed++;
    cursor.continue();
  };
}

export async function cacheClear(): Promise<void> {
  const db = await open();
  await request(db.transaction(STORE, "readwrite").objectStore(STORE).clear());
}
