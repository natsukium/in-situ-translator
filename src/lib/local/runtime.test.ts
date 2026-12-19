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

const OK = async () => ({ choices: [{ text: "訳", finish_reason: "stop" }] });

vi.mock("wxt/browser", () => ({ browser: { runtime: { getURL: (path: string) => path } } }));
vi.mock("@wllama/wllama", () => ({
  LoggerWithoutDebug: {},
  ModelManager: class {
    getModelOrDownload = async () => ({});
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

const { ENGINE_LOAD_TIMEOUT_MS, localTranslate, setLocalParallelism } = await import("./runtime");
const request = { text: "Hello", sourceLang: "en", targetLang: "ja" };

afterEach(async () => {
  vi.useRealTimers();
  completions = [];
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

  it("does not throw the engine away while another generation is still in flight", async () => {
    loadModel = async () => {};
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
