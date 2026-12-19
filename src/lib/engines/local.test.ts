import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalHost } from "./local";

const browser = {
  offscreen: { hasDocument: vi.fn(), createDocument: vi.fn(async () => {}), Reason: { WORKERS: "WORKERS" } },
  runtime: { sendMessage: vi.fn(), getURL: (path: string) => path },
};
vi.mock("wxt/browser", () => ({ browser }));
vi.mock("@wllama/wllama", () => ({ LoggerWithoutDebug: {}, ModelManager: class {}, Wllama: class {} }));
const { offscreenHost } = await import("./local");
const { LocalEngine } = await import("./local");

const STATUS = { webgpu: true, cached: true, loaded: false };

beforeEach(() => {
  vi.clearAllMocks();
  browser.runtime.sendMessage.mockReset();
  browser.offscreen.hasDocument.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("offscreen host", () => {
  it("forwards a parallelism change to the offscreen document", async () => {
    browser.runtime.sendMessage.mockResolvedValue({ ok: true, value: undefined });
    await offscreenHost().configure(3);
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({ target: "offscreen", type: "local-configure", nParallel: 3 });
  });

  it("waits for a new offscreen document that nothing else would answer for", async () => {
    browser.runtime.sendMessage
      .mockRejectedValueOnce(new Error("Could not establish connection. Receiving end does not exist."))
      .mockResolvedValueOnce({ ok: true, value: STATUS });
    await expect(offscreenHost().status()).resolves.toEqual(STATUS);
    expect(browser.offscreen.createDocument).toHaveBeenCalledOnce();
  });

  it("waits for a new offscreen document while another extension page leaves the message unanswered", async () => {
    browser.runtime.sendMessage.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ ok: true, value: STATUS });
    await expect(offscreenHost().status()).resolves.toEqual(STATUS);
  });

  it("gives up, naming the last failure, when the document never answers", async () => {
    vi.useFakeTimers();
    browser.runtime.sendMessage.mockRejectedValue(new Error("Receiving end does not exist."));
    const result = expect(offscreenHost().status()).rejects.toThrow(/did not respond: Error: Receiving end does not exist/);
    await vi.runAllTimersAsync();
    await result;
  });

  it("delivers an abort sent before the new document listens, for the translation it belongs to", async () => {
    let finish!: (reply: unknown) => void;
    const aborts: unknown[] = [];
    browser.runtime.sendMessage.mockImplementation(async (msg: { type: string; id: number }) => {
      if (msg.type === "local-translate") return new Promise((r) => (finish = r));
      aborts.push(msg.id);
      if (aborts.length === 1) throw new Error("Could not establish connection. Receiving end does not exist.");
      return { ok: true, value: undefined };
    });
    const controller = new AbortController();
    const translation = offscreenHost().translate({ text: "Hello", sourceLang: "en", targetLang: "ja" }, controller.signal);
    await vi.waitFor(() => expect(finish).toBeDefined());
    controller.abort();
    await vi.waitFor(() => expect(aborts).toHaveLength(2));
    expect(new Set(aborts).size).toBe(1);
    finish({ ok: false, error: "aborted" });
    await expect(translation).rejects.toThrow("aborted");
  });

  it("reports a failure other than a missing receiver at once", async () => {
    browser.runtime.sendMessage.mockRejectedValueOnce(new Error("Extension context invalidated."));
    await expect(offscreenHost().status()).rejects.toThrow("Extension context invalidated.");
    expect(browser.runtime.sendMessage).toHaveBeenCalledOnce();
  });
});

describe("LocalEngine.configure", () => {
  it("forwards the parallelism setting to its host", async () => {
    const host: LocalHost = {
      status: vi.fn(),
      download: vi.fn(),
      configure: vi.fn(async () => {}),
      translate: vi.fn(),
    };
    await new LocalEngine(host).configure(2);
    expect(host.configure).toHaveBeenCalledOnce();
    expect(host.configure).toHaveBeenCalledWith(2);
  });
});
