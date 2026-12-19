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
/** Slots the loaded engine actually has, once it has finished loading. */
let loadedNParallel: number | undefined;
/** `localTranslate` calls currently between the engine lookup and their reply. */
let inFlight = 0;
/** An engine a non-abort error has condemned, to exit once its last generation settles. */
let poisoned: Promise<Wllama> | undefined;

/**
 * Changes how many generations the local engine may run at once. If an engine is
 * already loaded with a different number of slots, it is thrown away and the next
 * translation loads a fresh one; a not-yet-loaded engine just takes the new value.
 */
export function setLocalParallelism(n: number): void {
  const next = Math.min(MAX_LOCAL_PARALLELISM, Math.max(1, Math.round(n) || 1));
  if (next === nParallel && loadedNParallel === undefined) {
    nParallel = next;
    return;
  }
  nParallel = next;
  if (engine !== undefined && loadedNParallel !== undefined && loadedNParallel !== next) {
    const old = engine;
    engine = undefined;
    poisoned = undefined;
    loadedNParallel = undefined;
    void old.then((wllama) => wllama.exit()).catch(() => {});
  }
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
  const wllama = new Wllama(
    { default: browser.runtime.getURL("/wllama.wasm") },
    { logger: LoggerWithoutDebug, modelManager: models() },
  );
  // The fallback build for browsers without JSPI is fetched from a CDN, and extensions may not run remote code.
  wllama.setCompat(null);
  const model = await models().getModelOrDownload({ url: LOCAL_MODEL_URL });
  const loading = wllama.loadModel(model, {
    n_ctx: 4096,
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
    void wllama.exit().catch(() => {});
    throw e;
  } finally {
    clearTimeout(timer);
  }
  loadedNParallel = parallel;
  return wllama;
}

function getEngine(): Promise<Wllama> {
  engine ??= createEngine().catch((e) => {
    engine = undefined;
    loadedNParallel = undefined;
    throw e;
  });
  return engine;
}

export async function localTranslate(req: TranslateRequest, signal?: AbortSignal): Promise<string> {
  inFlight++;
  let current: Promise<Wllama> | undefined;
  try {
    current = getEngine();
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
    // Remember it, but only throw it away once no generation is still using it.
    if (!(e instanceof Error && e.name === "AbortError") && current !== undefined && engine === current) {
      poisoned = current;
    }
    throw e;
  } finally {
    inFlight--;
    if (inFlight === 0 && poisoned !== undefined && engine === poisoned) {
      const old = poisoned;
      poisoned = undefined;
      engine = undefined;
      loadedNParallel = undefined;
      void old.then((wllama) => wllama.exit()).catch(() => {});
    }
  }
}
