import { afterEach, describe, expect, it, vi } from "vitest";

interface FakeEngine {
  loadModel: ReturnType<typeof vi.fn>;
  exit: ReturnType<typeof vi.fn>;
  createCompletion: ReturnType<typeof vi.fn>;
  loadParams: Record<string, unknown> | undefined;
}

const engines: FakeEngine[] = [];
let loadModel: () => Promise<void>;
let completions: (() => Promise<unknown>)[] = [];
let cachedModels: { url: string }[] = [];

const OK = async () => ({ choices: [{ text: "訳", finish_reason: "stop" }] });

vi.mock("wxt/browser", () => ({ browser: { runtime: { getURL: (path: string) => path } } }));
vi.mock("@wllama/wllama", () => ({
  LoggerWithoutDebug: {},
  ModelManager: class {
    getModelOrDownload = async () => ({});
    getModels = async () => cachedModels;
  },
  Wllama: class {
    loadParams: Record<string, unknown> | undefined;
    loadModel = vi.fn((_: unknown, params: Record<string, unknown>) => {
      this.loadParams = params;
      return loadModel();
    });
    exit = vi.fn(async () => {});
    setCompat() {}
    createCompletion = vi.fn(async () => (completions.shift() ?? OK)());
    constructor() {
      engines.push(this as unknown as FakeEngine);
    }
  },
}));

const { ENGINE_LOAD_TIMEOUT_MS, benchmarkLocal, localTranslate, setLocalParallelism, startBenchmark } = await import("./runtime");
const { LOCAL_MODEL_URL } = await import("./model");
const request = { text: "Hello", sourceLang: "en", targetLang: "ja" };

afterEach(async () => {
  vi.useRealTimers();
  completions = [];
  cachedModels = [];
  // Force the loaded engine (if any) away, whichever slot count it has, and
  // leave the default of one slot for the next test.
  setLocalParallelism(2);
  setLocalParallelism(1);
  await new Promise((r) => setTimeout(r, 0));
  engines.length = 0;
});

describe("in-browser engine start-up", () => {
  it("fails a translation, and frees the engine, when the model never finishes loading", async () => {
    vi.useFakeTimers();
    loadModel = () => new Promise(() => {});
    const result = localTranslate(request);
    const failure = expect(result).rejects.toThrow(/did not load/);
    await vi.advanceTimersByTimeAsync(ENGINE_LOAD_TIMEOUT_MS);
    await failure;
    expect(engines[0]!.exit).toHaveBeenCalled();
  });

  it("starts a fresh engine for the next translation after a load timed out", async () => {
    vi.useFakeTimers();
    loadModel = () => new Promise(() => {});
    const first = expect(localTranslate(request)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(ENGINE_LOAD_TIMEOUT_MS);
    await first;

    loadModel = async () => {};
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
  });
});

describe("in-browser engine parallelism", () => {
  it("loads with the configured number of slots, clamped to the maximum", async () => {
    loadModel = async () => {};
    setLocalParallelism(99);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines[0]!.loadParams).toMatchObject({ n_parallel: 8 });
  });

  it("loads with one slot by default", async () => {
    loadModel = async () => {};
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines[0]!.loadParams).toMatchObject({ n_parallel: 1 });
  });

  it("reloads the engine when the slot count changes while it is loaded", async () => {
    loadModel = async () => {};
    await expect(localTranslate(request)).resolves.toBe("訳");
    setLocalParallelism(2);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("gives each slot its own share of the context", async () => {
    loadModel = async () => {};
    setLocalParallelism(4);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines[0]!.loadParams).toMatchObject({ n_parallel: 4, n_ctx: 4 * 4096 });
  });

  it("loads the replacement for a still-loading engine only after the old one has finished and exited", async () => {
    let releaseLoad!: () => void;
    const loads: (() => Promise<void>)[] = [
      () => new Promise<void>((resolve) => (releaseLoad = resolve)),
      async () => {},
    ];
    loadModel = () => loads.shift()!();
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines).toHaveLength(1));
    setLocalParallelism(2);
    const second = localTranslate(request);
    await new Promise((r) => setTimeout(r, 0));
    expect(engines).toHaveLength(1);
    releaseLoad();
    await expect(first).resolves.toBe("訳");
    await expect(second).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
    expect(engines[0]!.loadParams).toMatchObject({ n_parallel: 1 });
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("does not exit a loaded engine while a generation is in flight, and loads the replacement only after it exits", async () => {
    loadModel = async () => {};
    let release!: () => void;
    completions = [
      () => new Promise((resolve) => (release = () => resolve({ choices: [{ text: "訳", finish_reason: "stop" }] }))),
    ];
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]!.createCompletion).toHaveBeenCalledOnce());
    setLocalParallelism(2);
    const second = localTranslate(request);
    await new Promise((r) => setTimeout(r, 0));
    expect(engines[0]!.exit).not.toHaveBeenCalled();
    expect(engines).toHaveLength(1);
    release();
    await expect(first).resolves.toBe("訳");
    await expect(second).resolves.toBe("訳");
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
    expect(engines).toHaveLength(2);
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("does not construct a replacement while a retired engine is still exiting", async () => {
    loadModel = async () => {};
    await expect(localTranslate(request)).resolves.toBe("訳");
    let releaseExit!: () => void;
    engines[0]!.exit.mockImplementation(() => new Promise<void>((r) => (releaseExit = r)));
    setLocalParallelism(2);
    const next = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]!.exit).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 0));
    expect(engines).toHaveLength(1);
    releaseExit();
    await expect(next).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("loads engines one after another, each after the previous one exits, across repeated slot changes", async () => {
    const loadedBeforePredecessorsExited: number[] = [];
    loadModel = async () => {
      if (engines.slice(0, -1).some((e) => e.exit.mock.calls.length === 0)) loadedBeforePredecessorsExited.push(engines.length);
    };
    let release!: () => void;
    completions = [
      () => new Promise((resolve) => (release = () => resolve({ choices: [{ text: "訳", finish_reason: "stop" }] }))),
    ];
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]!.createCompletion).toHaveBeenCalledOnce());
    setLocalParallelism(2);
    const second = localTranslate(request);
    setLocalParallelism(4);
    const third = localTranslate(request);
    await new Promise((r) => setTimeout(r, 0));
    expect(engines).toHaveLength(1);
    release();
    await expect(Promise.all([first, second, third])).resolves.toEqual(["訳", "訳", "訳"]);
    expect(engines.map((e) => e.loadParams?.n_parallel)).toEqual([1, 2, 4]);
    for (const e of engines.slice(0, 2)) expect(e.exit).toHaveBeenCalledOnce();
    expect(engines[2]!.exit).not.toHaveBeenCalled();
    expect(loadedBeforePredecessorsExited).toEqual([]);
  });
});

describe("in-browser engine failure", () => {
  it("starts the next engine only after one that failed to load has exited", async () => {
    let releaseExit!: () => void;
    loadModel = async () => {
      engines.at(-1)!.exit.mockImplementation(() => new Promise<void>((r) => (releaseExit = r)));
      throw new Error("load failed");
    };
    let settled = false;
    const first = localTranslate(request).finally(() => (settled = true));
    const failure = expect(first).rejects.toThrow("load failed");
    await vi.waitFor(() => expect(engines[0]!.exit).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false);
    releaseExit();
    await failure;

    loadModel = async () => {};
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
  });

  it("does not throw the engine away while another generation is still in flight", async () => {
    loadModel = async () => {};
    setLocalParallelism(2);
    let release!: () => void;
    completions = [
      async () => {
        throw new Error("boom");
      },
      () => new Promise((resolve) => (release = () => resolve({ choices: [{ text: "訳", finish_reason: "stop" }] }))),
    ];
    const first = expect(localTranslate(request)).rejects.toThrow("boom");
    const second = localTranslate(request);
    await first;
    // The crashed engine must survive until the second generation settles.
    expect(engines[0]!.exit).not.toHaveBeenCalled();
    release();
    await expect(second).resolves.toBe("訳");
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
    // And the next translation starts a fresh engine.
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
  });
});

describe("in-browser throughput measurement", () => {
  const withTokens = (n: number) => async () => ({ choices: [{ text: "訳", finish_reason: "stop" }], usage: { completion_tokens: n } });

  it("measures each slot count on an engine loaded with that count", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    completions = Array.from({ length: 40 }, () => withTokens(10));
    const results = await benchmarkLocal([1, 2]);
    expect(results.map((r) => r.nParallel)).toEqual([1, 2]);
    for (const r of results) expect(r.tokensPerSecond).toBeGreaterThan(0);
    expect(engines.map((e) => e.loadParams?.n_parallel)).toEqual([1, 2]);
  });

  it("counts every generated token when the slots generate at once", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    completions = Array.from({ length: 17 }, () => async () => {
      await new Promise((r) => setTimeout(r, 1));
      return { choices: [{ text: "訳", finish_reason: "stop" }], usage: { completion_tokens: 10 } };
    });
    const [result] = await benchmarkLocal([4]);
    // The first of the 17 generations warms the engine up and is not counted.
    expect(result!.tokens).toBe(16 * 10);
  });

  it("runs as many generations at once as the slot count being measured", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    let running = 0;
    let peak = 0;
    completions = Array.from({ length: 40 }, () => async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return { choices: [{ text: "訳", finish_reason: "stop" }], usage: { completion_tokens: 1 } };
    });
    await benchmarkLocal([4]);
    expect(peak).toBe(4);
  });

  it("goes back to the configured slot count afterwards", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    setLocalParallelism(2);
    await benchmarkLocal([4]);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines.at(-1)!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("applies a slot-count change made during the measurement only after it ends", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    const measuring = benchmarkLocal([4]);
    setLocalParallelism(3);
    await measuring;
    expect(engines.map((e) => e.loadParams?.n_parallel)).toEqual([4]);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines.at(-1)!.loadParams).toMatchObject({ n_parallel: 3 });
  });

  it("holds translations until the measurement ends", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    let measured = false;
    const measuring = benchmarkLocal([2]).then(() => (measured = true));
    const translated = localTranslate(request).then(() => measured);
    await measuring;
    await expect(translated).resolves.toBe(true);
  });

  it("starts measuring only once translations already generating have finished", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    let release!: () => void;
    completions = [() => new Promise((r) => (release = () => r({ choices: [{ text: "訳", finish_reason: "stop" }] })))];
    const translating = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]?.createCompletion).toHaveBeenCalledOnce());
    const measuring = benchmarkLocal([2]);
    await new Promise((r) => setTimeout(r, 0));
    expect(engines).toHaveLength(1);
    release();
    await translating;
    await measuring;
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
  });

  it("lets a translation waiting for the measurement be cancelled", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    const measuring = benchmarkLocal([1]);
    const controller = new AbortController();
    const translated = localTranslate(request, controller.signal);
    controller.abort(new DOMException("scrolled away", "AbortError"));
    await expect(translated).rejects.toThrow("scrolled away");
    await measuring;
  });

  it("reports a slot count that fails and still measures the rest", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    completions = [async () => Promise.reject(new Error("device lost"))];
    const results = await benchmarkLocal([1, 2]);
    expect(results[0]).toEqual({ nParallel: 1, error: "device lost" });
    expect(results[1]!.tokensPerSecond).toBeDefined();
  });

  it("refuses to run before the model is downloaded", async () => {
    await expect(benchmarkLocal([1])).rejects.toThrow(/not downloaded/);
    expect(engines).toHaveLength(0);
  });

  it("refuses a second measurement while one is running", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    const first = benchmarkLocal([1]);
    await expect(benchmarkLocal([1])).rejects.toThrow(/already running/);
    await first;
  });

  it("reports the end of a started measurement, with its results, to every listener", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    const progress: { running?: number; done: boolean; results: unknown[] }[] = [];
    const ended = new Promise<void>((resolve) =>
      startBenchmark([1, 2], (p) => {
        progress.push(p);
        if (p.done) resolve();
      }),
    );
    await ended;
    expect(progress.map((p) => p.running)).toEqual([1, 2, undefined]);
    expect(progress.at(-1)!.results).toHaveLength(2);
  });

  it("reports a started measurement that cannot run as ended with an error", async () => {
    const ended = new Promise<{ done: boolean; error?: string }>((resolve) =>
      startBenchmark([1], (p) => p.done && resolve(p)),
    );
    await expect(ended).resolves.toMatchObject({ done: true, error: expect.stringMatching(/not downloaded/) });
  });

  it("refuses at once to start a measurement while one is running", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    const first = benchmarkLocal([1]);
    expect(() => startBenchmark([1], () => {})).toThrow(/already running/);
    await first;
  });

  it("starts no more waiting translations than the restored slot count, even after it dropped during the measurement", async () => {
    loadModel = async () => {};
    cachedModels = [{ url: LOCAL_MODEL_URL }];
    setLocalParallelism(8);
    const measuring = benchmarkLocal([2]);
    const waiting = Array.from({ length: 8 }, () => localTranslate(request));
    setLocalParallelism(1);
    await measuring;
    let running = 0;
    let peak = 0;
    completions = Array.from({ length: 8 }, () => async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return { choices: [{ text: "訳", finish_reason: "stop" }] };
    });
    await Promise.all(waiting);
    expect(peak).toBe(1);
  });
});

describe("in-browser engine slots", () => {
  it("runs no more generations at once than the engine has slots", async () => {
    loadModel = async () => {};
    setLocalParallelism(2);
    let running = 0;
    let peak = 0;
    completions = Array.from({ length: 6 }, () => async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return { choices: [{ text: "訳", finish_reason: "stop" }] };
    });
    await Promise.all(Array.from({ length: 6 }, () => localTranslate(request)));
    expect(peak).toBe(2);
  });

  it("lets a translation waiting for a slot be cancelled", async () => {
    loadModel = async () => {};
    let release!: () => void;
    completions = [() => new Promise((r) => (release = () => r({ choices: [{ text: "訳", finish_reason: "stop" }] })))];
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]?.createCompletion).toHaveBeenCalledOnce());
    const controller = new AbortController();
    const second = localTranslate(request, controller.signal);
    controller.abort(new DOMException("scrolled away", "AbortError"));
    await expect(second).rejects.toThrow("scrolled away");
    release();
    await first;
    expect(engines[0]!.createCompletion).toHaveBeenCalledOnce();
  });
});
