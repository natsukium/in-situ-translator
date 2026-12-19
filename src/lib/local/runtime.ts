import { LoggerWithoutDebug, ModelManager, Wllama } from "@wllama/wllama";
import { browser } from "wxt/browser";
import { plamoProfile, requireFinished } from "../profiles";
import type { TranslateRequest } from "../engines/types";
import { LOCAL_MODEL_URL } from "./model";

export interface LocalStatus {
  webgpu: boolean;
  cached: boolean;
  loaded: boolean;
}

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
}

/** Loading takes seconds; Firefox on WebGPU, the slowest seen, takes about 5. */
export const ENGINE_LOAD_TIMEOUT_MS = 60_000;

/** Upper bound for local parallelism: each slot holds its own KV cache. */
export const MAX_LOCAL_PARALLELISM = 8;

let modelManager: ModelManager | undefined;
let engine: Promise<Wllama> | undefined;
/** Slots the settings ask for; a benchmark overrides `nParallel` until it ends. */
let configuredParallel = 1;
let benchmarking = false;
/** Slots the next engine will load with; `n_parallel` is fixed at load time. */
let nParallel = 1;
/** Slots the engine promise (loading or loaded) was created with. */
let engineParallel: number | undefined;
/**
 * Engines no new work may start on: retired by a slot-count change or a
 * non-abort failure. Each is exited once its own in-flight calls settle, so
 * a generation already running on it is never cut short, and retiring one
 * never loses track of another.
 */
const retired = new Set<Promise<Wllama>>();
/** `localTranslate` calls currently between the engine lookup and their reply, per engine. */
const inFlight = new Map<Promise<Wllama>, number>();
/**
 * Settles once a retired engine has exited. A new engine loads only after
 * every retired one is gone: two models side by side can exhaust GPU memory.
 */
const exits = new Map<Promise<Wllama>, { done: Promise<void>; resolve: () => void }>();

function exitOf(p: Promise<Wllama>): { done: Promise<void>; resolve: () => void } {
  let entry = exits.get(p);
  if (!entry) {
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    entry = { done, resolve };
    exits.set(p, entry);
  }
  return entry;
}

function settleExit(p: Promise<Wllama>): void {
  exits.get(p)?.resolve();
  exits.delete(p);
}

function maybeExitRetired(p: Promise<Wllama>): void {
  if (!retired.has(p) || (inFlight.get(p) ?? 0) > 0) return;
  retired.delete(p);
  if (engine === p) {
    engine = undefined;
    engineParallel = undefined;
  }
  void p
    .then((wllama) => wllama.exit())
    .catch(() => {})
    .finally(() => settleExit(p));
}

function retire(p: Promise<Wllama>): void {
  if (p !== engine && !retired.has(p)) return;
  retired.add(p);
  exitOf(p);
  maybeExitRetired(p);
}

/**
 * Changes how many generations the local engine may run at once. An engine
 * created with a different slot count is retired (including one still loading):
 * new translations load a fresh engine with the new count, and the old one is
 * exited once its in-flight calls settle.
 */
export function setLocalParallelism(n: number): void {
  configuredParallel = Math.min(MAX_LOCAL_PARALLELISM, Math.max(1, Math.round(n) || 1));
  if (!benchmarking) applyParallelism(configuredParallel);
}

function applyParallelism(next: number): void {
  nParallel = next;
  if (engine !== undefined && engineParallel !== undefined && engineParallel !== next) retire(engine);
  wakeWaiters();
}

/** Lazy, because Chrome's service worker imports this module but never runs the model. */
function models(): ModelManager {
  modelManager ??= new ModelManager({ logger: LoggerWithoutDebug });
  return modelManager;
}

async function isModelCached(): Promise<boolean> {
  return (await models().getModels()).some((m) => m.url === LOCAL_MODEL_URL);
}

export async function localStatus(): Promise<LocalStatus> {
  const webgpu = "gpu" in navigator && (await navigator.gpu.requestAdapter()) !== null;
  return { webgpu, cached: await isModelCached(), loaded: engine !== undefined };
}

export async function downloadModel(onProgress: (p: DownloadProgress) => void): Promise<void> {
  await models().downloadModel(LOCAL_MODEL_URL, {
    progressCallback: ({ loaded, total }) => onProgress({ loadedBytes: loaded, totalBytes: total }),
  });
}

async function createEngine(): Promise<Wllama> {
  const parallel = nParallel;
  engineParallel = parallel;
  await Promise.all([...exits.values()].map((e) => e.done));
  const wllama = new Wllama(
    { default: browser.runtime.getURL("/wllama.wasm") },
    { logger: LoggerWithoutDebug, modelManager: models() },
  );
  // The fallback build for browsers without JSPI is fetched from a CDN, and extensions may not run remote code.
  wllama.setCompat(null);
  const model = await models().getModelOrDownload({ url: LOCAL_MODEL_URL });
  const loading = wllama.loadModel(model, {
    // wllama shares one KV cache across slots (kv_unified), so every slot needs its own share of it.
    n_ctx: 4096 * parallel,
    // The pinned Emscripten names pthread workers differently from what wllama's worker expects,
    // so a multithreaded start hangs. Inference runs on WebGPU, so threads would gain little.
    n_threads: 1,
    // Requests are independent translations. Saving prompt state or checkpoints between them reads
    // the KV cache back one tensor at a time, and each read is a GPU round trip of ~100 ms in Firefox.
    // Each slot beyond the first costs its own KV cache, and the generations share one GPU.
    n_parallel: parallel,
    n_ctx_checkpoints: 0,
    cache_ram_mib: 0,
  });
  // When the wasm module aborts during start-up (a CSP that forbids compiling it, for one),
  // loadModel never settles, so without a deadline every translation would wait forever.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the in-browser engine did not load within ${ENGINE_LOAD_TIMEOUT_MS / 1000} s`)),
      ENGINE_LOAD_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([loading, deadline]);
  } catch (e) {
    await wllama.exit().catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
  return wllama;
}

function getEngine(): Promise<Wllama> {
  if (engine !== undefined && !retired.has(engine)) return engine;
  const created = createEngine().catch((e) => {
    // Only clear the slots this promise still owns; a newer engine may have replaced it.
    if (engine === created) {
      engine = undefined;
      engineParallel = undefined;
    }
    retired.delete(created);
    settleExit(created);
    throw e;
  });
  engine = created;
  return created;
}

interface Generation {
  text: string;
  completionTokens: number;
}

async function generate(req: TranslateRequest, signal?: AbortSignal): Promise<Generation> {
  let current: Promise<Wllama> | undefined;
  try {
    current = getEngine();
    inFlight.set(current, (inFlight.get(current) ?? 0) + 1);
    const wllama = await current;
    const request = plamoProfile.request(req);
    const res = await wllama.createCompletion({
      prompt: request.prompt,
      max_tokens: request.maxTokens,
      temperature: 0,
      stop: request.stop,
      ...(signal ? { abortSignal: signal } : {}),
    });
    requireFinished(res.choices[0]?.finish_reason);
    return { text: plamoProfile.parse(res.choices[0]!.text), completionTokens: res.usage?.completion_tokens ?? 0 };
  } catch (e) {
    // A crashed wasm instance (e.g. after a lost GPU device) rejects every later call.
    // Retire it, but exit it only once no generation is still using it.
    if (!(e instanceof Error && e.name === "AbortError") && current !== undefined) retire(current);
    throw e;
  } finally {
    if (current !== undefined) {
      const left = (inFlight.get(current) ?? 1) - 1;
      if (left > 0) inFlight.set(current, left);
      else inFlight.delete(current);
      maybeExitRetired(current);
      wakeWaiters();
    }
  }
}

/** Translations that started generating, which a benchmark waits out before it measures. */
const translating = new Set<Promise<unknown>>();
/** Translations waiting for a free slot; each is woken to check again. */
const waiters = new Set<() => void>();

function wakeWaiters(): void {
  for (const wake of [...waiters]) wake();
}

/**
 * Whether a translation may start generating now. The caller's limiter is not
 * enough: a translation it admitted may wait out a measurement here, and the
 * slot count can drop meanwhile.
 */
function slotFree(): boolean {
  if (benchmarking) return false;
  const current = engine !== undefined && !retired.has(engine) ? engine : undefined;
  if (current === undefined) return true;
  return (inFlight.get(current) ?? 0) < (engineParallel ?? nParallel);
}

function nextWake(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      waiters.delete(wake);
      reject(signal!.reason);
    };
    const wake = () => {
      waiters.delete(wake);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    waiters.add(wake);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function localTranslate(req: TranslateRequest, signal?: AbortSignal): Promise<string> {
  // The check and the start of generate() must share one synchronous step, or two waiters can take one slot.
  while (!slotFree()) await nextWake(signal);
  const run = generate(req, signal);
  translating.add(run);
  try {
    return (await run).text;
  } finally {
    translating.delete(run);
  }
}

export interface BenchmarkResult {
  nParallel: number;
  /** Generated tokens per second of wall time, summed over all slots. */
  tokensPerSecond?: number;
  /** Tokens generated in the timed part, over all slots. */
  tokens?: number;
  error?: string;
}

export interface BenchmarkProgress {
  /** The slot count being measured; absent once the measurement is done. */
  running?: number;
  results: BenchmarkResult[];
  done: boolean;
  /** Why the measurement as a whole failed. */
  error?: string;
}

/** Paragraph-sized inputs; 16 of them keep every slot count up to the maximum busy for whole rounds. */
const BENCHMARK_TEXTS = [
  "The weather is nice today, so we decided to walk to the station instead of taking the bus.",
  "She reads a book every evening before going to bed, usually something about history.",
  "The train arrives at eight o'clock, but it is often a few minutes late in winter.",
  "We should buy some bread and milk on the way home, because the shop closes early on Sundays.",
  "The mountains are covered in snow, and the road to the village has been closed since Monday.",
  "He plays the piano after work to relax, and his neighbours say they enjoy listening.",
  "The river flows through the valley and reaches the sea after about two hundred kilometres.",
  "They visited the museum last weekend and spent most of the afternoon in the modern art wing.",
  "The cat sleeps on the warm floor near the window whenever the sun comes out.",
  "Please open the window, it is too hot in here and the air conditioner is broken again.",
  "The library closes at nine in the evening, but the reading room stays open until midnight.",
  "Birds sing in the trees in the morning, long before most people in the town wake up.",
  "The new bridge will shorten the trip across the bay by almost half an hour.",
  "Our team finished the project ahead of schedule, so the manager gave everyone a day off.",
  "The recipe calls for three eggs, a cup of flour and a pinch of salt.",
  "Scientists expect the comet to be visible to the naked eye for about two weeks.",
];

/**
 * Measures translation throughput with each slot count in turn, on the same
 * inputs, so the counts can be compared. Translations wait while it runs, and
 * it starts only once those already generating have finished, since they would
 * share the GPU. The configured slot count is restored afterwards.
 */
export async function benchmarkLocal(
  counts: readonly number[],
  onProgress?: (p: BenchmarkProgress) => void,
): Promise<BenchmarkResult[]> {
  if (benchmarking) throw new Error("a measurement is already running");
  benchmarking = true;
  const results: BenchmarkResult[] = [];
  try {
    if (!(await isModelCached())) throw new Error("local model is not downloaded");
    await Promise.allSettled([...translating]);
    for (const n of counts) {
      onProgress?.({ running: n, results: [...results], done: false });
      applyParallelism(n);
      try {
        // Loading the engine and the first generation's warm-up stay out of the timing.
        await generate({ text: BENCHMARK_TEXTS[0]!, sourceLang: "en", targetLang: "ja" });
        let next = 0;
        let tokens = 0;
        let failed = false;
        const start = performance.now();
        const worker = async () => {
          while (!failed && next < BENCHMARK_TEXTS.length) {
            const text = BENCHMARK_TEXTS[next++]!;
            try {
              // Not `tokens += (await ...)`: that reads `tokens` before the await, and the other workers' additions are lost.
              const { completionTokens } = await generate({ text, sourceLang: "en", targetLang: "ja" });
              tokens += completionTokens;
            } catch (e) {
              failed = true;
              throw e;
            }
          }
        };
        // allSettled, not all: the next slot count must not start while a generation of this one still runs.
        const failure = (await Promise.allSettled(Array.from({ length: n }, worker))).find((r) => r.status === "rejected");
        if (failure) throw failure.reason;
        results.push({ nParallel: n, tokensPerSecond: tokens / ((performance.now() - start) / 1000), tokens });
      } catch (e) {
        results.push({ nParallel: n, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return results;
  } finally {
    benchmarking = false;
    applyParallelism(configuredParallel);
  }
}

/**
 * Starts a measurement and returns at once; its end, results or failure, is
 * reported through `onProgress` with `done` set. Throws if one is already running.
 * A caller that waited for the end instead could outlive a Chrome service worker.
 */
export function startBenchmark(counts: readonly number[], onProgress: (p: BenchmarkProgress) => void): void {
  if (benchmarking) throw new Error("a measurement is already running");
  benchmarkLocal(counts, onProgress).then(
    (results) => onProgress({ results, done: true }),
    (e: unknown) => onProgress({ results: [], done: true, error: e instanceof Error ? e.message : String(e) }),
  );
}
