import { expect, it, vi } from "vitest";
import { MAX_ENTRIES } from "./cache";

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Reads the store directly: a lookup through the cache would mark the entry as used. */
async function inspect<T>(read: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await done(indexedDB.open("translations", 1));
  try {
    return await done(read(db.transaction("entries").objectStore("entries")));
  } finally {
    db.close();
  }
}

async function seed(count: number): Promise<void> {
  const req = indexedDB.open("translations", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("entries", { keyPath: "key" }).createIndex("usedAt", "usedAt");
  const db = await done(req);
  const tx = db.transaction("entries", "readwrite");
  const store = tx.objectStore("entries");
  store.clear();
  for (let i = 0; i < count; i++) store.put({ key: `k${i}`, translation: "t", usedAt: i });
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

it("trims the least recently used entries of a cache over its limit as soon as a new background opens it", { timeout: 120_000 }, async () => {
  await seed(MAX_ENTRIES + 10);
  vi.resetModules();
  const { cacheGet } = await import("./cache");
  await cacheGet("absent");
  await expect.poll(() => inspect((s) => s.count()), { timeout: 30_000 }).toBe(MAX_ENTRIES);
  const oldest = await Promise.all(Array.from({ length: 11 }, (_, i) => inspect((s) => s.get(`k${i}`))));
  expect(oldest.map((entry) => entry !== undefined)).toEqual([...Array(10).fill(false), true]);
});
