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

  it("retires a loading engine when the slot count changes, and loads a fresh one for new work", async () => {
    let releaseLoad!: () => void;
    const loads: (() => Promise<void>)[] = [
      () => new Promise<void>((resolve) => (releaseLoad = resolve)),
      async () => {},
    ];
    loadModel = () => loads.shift()!();
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines).toHaveLength(1));
    setLocalParallelism(2);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
    expect(engines[0]!.loadParams).toMatchObject({ n_parallel: 1 });
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
    releaseLoad();
    await expect(first).resolves.toBe("訳");
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
  });

  it("does not exit a loaded engine while a generation is in flight, but routes new work to a fresh one", async () => {
    loadModel = async () => {};
    let release!: () => void;
    completions = [
      () => new Promise((resolve) => (release = () => resolve({ choices: [{ text: "訳", finish_reason: "stop" }] }))),
    ];
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]!.createCompletion).toHaveBeenCalledOnce());
    setLocalParallelism(2);
    expect(engines[0]!.exit).not.toHaveBeenCalled();
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(2);
    expect(engines[1]!.loadParams).toMatchObject({ n_parallel: 2 });
    release();
    await expect(first).resolves.toBe("訳");
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
  });

  it("exits every retired engine when its own calls settle, even after repeated slot changes", async () => {
    loadModel = async () => {};
    const releases: (() => void)[] = [];
    completions = [1, 2].map(
      () => () => new Promise((resolve) => (releases.push(() => resolve({ choices: [{ text: "訳", finish_reason: "stop" }] })))),
    );
    const first = localTranslate(request);
    await vi.waitFor(() => expect(engines[0]!.createCompletion).toHaveBeenCalledOnce());
    setLocalParallelism(2);
    const second = localTranslate(request);
    await vi.waitFor(() => expect(engines).toHaveLength(2));
    await vi.waitFor(() => expect(engines[1]!.createCompletion).toHaveBeenCalledOnce());
    setLocalParallelism(4);
    await expect(localTranslate(request)).resolves.toBe("訳");
    expect(engines).toHaveLength(3);
    expect(engines[2]!.loadParams).toMatchObject({ n_parallel: 4 });
    // The third engine is idle, so the retired ones must wait for their own calls only.
    expect(engines[0]!.exit).not.toHaveBeenCalled();
    expect(engines[1]!.exit).not.toHaveBeenCalled();
    releases[0]!();
    await expect(first).resolves.toBe("訳");
    expect(engines[0]!.exit).toHaveBeenCalledOnce();
    expect(engines[1]!.exit).not.toHaveBeenCalled();
    releases[1]!();
    await expect(second).resolves.toBe("訳");
    expect(engines[1]!.exit).toHaveBeenCalledOnce();
  });
});

describe("in-browser engine failure", () => {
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
