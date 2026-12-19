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
  const next = Math.min(MAX_LOCAL_PARALLELISM, Math.max(1, Math.round(n) || 1));
  nParallel = next;
  if (engine !== undefined && engineParallel !== undefined && engineParallel !== next) retire(engine);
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

export async function localTranslate(req: TranslateRequest, signal?: AbortSignal): Promise<string> {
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
    return plamoProfile.parse(res.choices[0]!.text);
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
    }
  }
}
