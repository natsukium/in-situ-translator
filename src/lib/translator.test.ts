import { describe, expect, it, vi } from "vitest";
import type { TranslateRequest, TranslationEngine } from "./engines/types";
import { Translator } from "./translator";

vi.mock("./cache", () => ({
  cacheKey: async (parts: string[]) => parts.join("\u0000"),
  cacheGet: async () => undefined,
  cachePut: async () => {},
}));

function gatedEngine() {
  const started: string[] = [];
  const gates: (() => void)[] = [];
  const engine: TranslationEngine = {
    id: async () => "test",
    translate: (req: TranslateRequest) => {
      started.push(req.text);
      return new Promise((resolve) => gates.push(() => resolve(`ja:${req.text}`)));
    },
  };
  return { engine, started, release: () => gates.shift()?.() };
}

const req = (text: string): TranslateRequest => ({ text, sourceLang: "en", targetLang: "ja" });

describe("Translator queue withdrawal", () => {
  it("drops a queued request when its queue signal aborts, and the next one takes the slot", async () => {
    const { engine, started, release } = gatedEngine();
    const translator = new Translator({ mode: "server", server: engine, local: undefined, concurrency: 1 });
    const page = new AbortController().signal;
    const scrolledAway = new AbortController();

    const first = translator.translate(req("a"), page);
    const second = translator.translate(req("b"), page, scrolledAway.signal);
    const third = translator.translate(req("c"), page);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
    scrolledAway.abort(new Error("scrolled away"));
    await expect(second).rejects.toThrow("scrolled away");

    release();
    await first;
    await vi.waitFor(() => expect(started).toEqual(["a", "c"]));
    release();
    expect((await third).translation).toBe("ja:c");
  });

  it("lets a request that already started finish after its queue signal aborts", async () => {
    const { engine, started, release } = gatedEngine();
    const translator = new Translator({ mode: "server", server: engine, local: undefined, concurrency: 1 });
    const scrolledAway = new AbortController();
    const running = translator.translate(req("a"), new AbortController().signal, scrolledAway.signal);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
    scrolledAway.abort();
    release();
    expect((await running).translation).toBe("ja:a");
  });
});

describe("Translator concurrency", () => {
  it("starts queued requests as soon as reconfigure raises the limit", async () => {
    const { engine, started } = gatedEngine();
    const config = { mode: "server" as const, server: engine, local: undefined, concurrency: 1 };
    const translator = new Translator(config);
    const signal = new AbortController().signal;
    void translator.translate(req("a"), signal);
    void translator.translate(req("b"), signal);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
    translator.reconfigure({ ...config, concurrency: 2 });
    await vi.waitFor(() => expect(started).toEqual(["a", "b"]));
  });

  const unusedServer: TranslationEngine = {
    id: async () => "server",
    translate: async () => {
      throw new Error("server must not be used in local mode");
    },
  };

  it("runs one local request at a time by default", async () => {
    const { engine, started } = gatedEngine();
    const translator = new Translator({ mode: "local", server: unusedServer, local: engine, concurrency: 1 });
    const signal = new AbortController().signal;
    void translator.translate(req("a"), signal);
    void translator.translate(req("b"), signal);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
  });

  it("runs localConcurrency local requests at once, and no more", async () => {
    const { engine, started, release } = gatedEngine();
    const translator = new Translator({ mode: "local", server: unusedServer, local: engine, concurrency: 1, localConcurrency: 2 });
    const signal = new AbortController().signal;
    const first = translator.translate(req("a"), signal);
    const second = translator.translate(req("b"), signal);
    const third = translator.translate(req("c"), signal);
    await vi.waitFor(() => expect(started).toEqual(["a", "b"]));
    release();
    await first;
    await vi.waitFor(() => expect(started).toEqual(["a", "b", "c"]));
    release();
    release();
    await Promise.all([second, third]);
  });

  it("starts queued local requests as soon as reconfigure raises localConcurrency", async () => {
    const { engine, started } = gatedEngine();
    const config = { mode: "local" as const, server: unusedServer, local: engine, concurrency: 1 };
    const translator = new Translator(config);
    const signal = new AbortController().signal;
    void translator.translate(req("a"), signal);
    void translator.translate(req("b"), signal);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
    translator.reconfigure({ ...config, localConcurrency: 2 });
    await vi.waitFor(() => expect(started).toEqual(["a", "b"]));
  });
});

describe("Translator cache", () => {
  it("translates again instead of returning an empty cached result", async () => {
    const cache = await import("./cache");
    vi.spyOn(cache, "cacheGet").mockResolvedValueOnce("  ");
    const { engine, started, release } = gatedEngine();
    const translator = new Translator({ mode: "server", server: engine, local: undefined, concurrency: 1 });
    const result = translator.translate(req("a"), new AbortController().signal);
    await vi.waitFor(() => expect(started).toEqual(["a"]));
    release();
    expect(await result).toEqual({ translation: "ja:a", engine: "server" });
  });
});

describe("Translator cache", () => {
  it("translates the same text again on a page with a different title", async () => {
    const seen: (string | undefined)[] = [];
    const engine: TranslationEngine = {
      id: async () => "test",
      translate: async (r) => {
        seen.push(r.context);
        return `ja:${r.text}`;
      },
    };
    const translator = new Translator({ mode: "server", server: engine, local: undefined, concurrency: 1 });
    const signal = new AbortController().signal;
    await translator.translate({ ...req("Pods"), context: "Kubernetes" }, signal);
    await translator.translate({ ...req("Pods"), context: "Botany" }, signal);
    expect(seen).toEqual(["Kubernetes", "Botany"]);
  });
});
