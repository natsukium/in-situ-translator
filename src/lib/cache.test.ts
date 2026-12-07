import { afterEach, describe, expect, it, vi } from "vitest";

/** An IDBRequest that settles on the next tick, as IndexedDB's do. */
function settle<T>(outcome: { result: T } | { error: Error }): IDBRequest<T> {
  const req = {} as { result?: T; error?: Error; onsuccess?: () => void; onerror?: () => void };
  setTimeout(() => {
    if ("error" in outcome) {
      req.error = outcome.error;
      req.onerror?.();
    } else {
      req.result = outcome.result;
      req.onsuccess?.();
    }
  });
  return req as unknown as IDBRequest<T>;
}

const store = { clear: vi.fn(() => settle({ result: undefined })), count: vi.fn(() => settle({ result: 0 })) };
const connection = () => ({
  transaction: () => ({ objectStore: () => store }),
  close: vi.fn(),
  onclose: null as (() => void) | null,
  onversionchange: null as (() => void) | null,
});
const db = connection();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

describe("translation cache", () => {
  it("opens the database again after a failed attempt instead of failing for good", async () => {
    const open = vi
      .fn()
      .mockImplementationOnce(() => settle({ error: new Error("blocked") }))
      .mockImplementationOnce(() => settle({ result: db }));
    vi.stubGlobal("indexedDB", { open });
    const { cacheClear } = await import("./cache");

    await expect(cacheClear()).rejects.toThrow("blocked");
    await expect(cacheClear()).resolves.toBeUndefined();
    expect(open).toHaveBeenCalledTimes(2);
    expect(store.clear).toHaveBeenCalledOnce();
  });

  it("opens the database again after the browser closes the connection", async () => {
    const open = vi.fn(() => settle({ result: db }));
    vi.stubGlobal("indexedDB", { open });
    const { cacheClear } = await import("./cache");

    await cacheClear();
    db.onclose?.();
    await cacheClear();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("closes its connection and opens a new one when another context changes the database version", async () => {
    const [first, second] = [connection(), connection()];
    const open = vi.fn().mockImplementationOnce(() => settle({ result: first })).mockImplementationOnce(() => settle({ result: second }));
    vi.stubGlobal("indexedDB", { open });
    const { cacheClear } = await import("./cache");

    await cacheClear();
    first.onversionchange?.();
    expect(first.close).toHaveBeenCalledOnce();
    await cacheClear();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("keeps the new connection when an old one reports closing late", async () => {
    const [first, second] = [connection(), connection()];
    const open = vi.fn().mockImplementationOnce(() => settle({ result: first })).mockImplementationOnce(() => settle({ result: second }));
    vi.stubGlobal("indexedDB", { open });
    const { cacheClear } = await import("./cache");

    await cacheClear();
    first.onclose?.();
    await cacheClear();
    first.onclose?.();
    await cacheClear();
    expect(open).toHaveBeenCalledTimes(2);
  });
});
