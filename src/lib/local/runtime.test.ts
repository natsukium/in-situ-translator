import { afterEach, describe, expect, it, vi } from "vitest";

const engines: { loadModel: ReturnType<typeof vi.fn>; exit: ReturnType<typeof vi.fn> }[] = [];
let loadModel: () => Promise<void>;

vi.mock("wxt/browser", () => ({ browser: { runtime: { getURL: (path: string) => path } } }));
vi.mock("@wllama/wllama", () => ({
  LoggerWithoutDebug: {},
  ModelManager: class {
    getModelOrDownload = async () => ({});
  },
  Wllama: class {
    loadModel = vi.fn(() => loadModel());
    exit = vi.fn(async () => {});
    setCompat() {}
    createCompletion = async () => ({ choices: [{ text: "訳", finish_reason: "stop" }] });
    constructor() {
      engines.push(this);
    }
  },
}));

const { ENGINE_LOAD_TIMEOUT_MS, localTranslate } = await import("./runtime");
const request = { text: "Hello", sourceLang: "en", targetLang: "ja" };

afterEach(() => {
  vi.useRealTimers();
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
