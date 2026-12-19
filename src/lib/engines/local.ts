import { browser } from "wxt/browser";
import { unwrap, type Broadcast, type OffscreenRequest, type Reply } from "../messages";
import { LOCAL_MODEL_ID } from "../local/model";
import { plamoProfile } from "../profiles";
import {
  downloadModel,
  localStatus,
  localTranslate,
  setLocalParallelism,
  startBenchmark,
  type BenchmarkProgress,
  type DownloadProgress,
  type LocalStatus,
} from "../local/runtime";
import { EngineUnavailableError, type TranslateRequest, type TranslationEngine } from "./types";

/** Where the WebGPU model lives: in the background page itself, or in an offscreen document. */
export interface LocalHost {
  status(): Promise<LocalStatus>;
  download(): Promise<void>;
  /** Sets how many generations may run at once; a loaded engine reloads with the new count before its next request. */
  configure(nParallel: number): Promise<void>;
  translate(req: TranslateRequest, signal: AbortSignal): Promise<string>;
  /** Starts a measurement; its progress and end are broadcast as `local-benchmark-progress`. */
  benchmark(counts: number[]): Promise<void>;
}

export function broadcast(message: Broadcast): void {
  browser.runtime.sendMessage(message).catch(() => {});
}

export const broadcastProgress = (progress: DownloadProgress) => broadcast({ type: "local-progress", progress });
export const broadcastBenchmark = (progress: BenchmarkProgress) =>
  broadcast({ type: "local-benchmark-progress", progress });

/** Firefox keeps a persistent background page with WebGPU, so the model runs in place. */
export const inProcessHost: LocalHost = {
  status: localStatus,
  download: () => downloadModel(broadcastProgress),
  configure: async (nParallel) => setLocalParallelism(nParallel),
  translate: localTranslate,
  benchmark: async (counts) => startBenchmark(counts, broadcastBenchmark),
};

/**
 * Chrome's MV3 service worker is torn down when idle, which would drop the loaded
 * model, so the model lives in an offscreen document that outlives it.
 */
export function offscreenHost(): LocalHost {
  let nextId = 0;
  let creating: Promise<void> | undefined;
  // The slot count the document should run with. A recreated document starts
  // from the runtime default of one slot, so it must be reapplied before work.
  let desired = 1;
  let configuredForDocument = false;

  const ensureDocument = async () => {
    const offscreen = browser.offscreen;
    if (await offscreen.hasDocument()) return;
    configuredForDocument = false;
    docGeneration++;
    creating ??= offscreen
      .createDocument({
        url: "offscreen.html",
        reasons: [browser.offscreen.Reason.WORKERS],
        justification: "Run the translation model on WebGPU",
      })
      .finally(() => {
        creating = undefined;
      });
    await creating;
  };

  const sendWithRetry = async <T>(message: OffscreenRequest): Promise<T> => {
    let failure: unknown;
    // createDocument resolves before the document's module script has registered its
    // listener. A message sent in that window resolves with no reply when another extension
    // page listens, and is rejected as having no receiver when none does.
    for (let attempt = 0; attempt < 40; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 50));
      const res = (await browser.runtime.sendMessage(message).catch((e: unknown) => {
        if (!/Receiving end does not exist/.test(String(e))) throw e;
        failure = e;
      })) as Reply<T> | undefined;
      if (res) return unwrap(res);
    }
    throw new Error(`offscreen document did not respond${failure ? `: ${String(failure)}` : ""}`);
  };

  // Configuration applications are serialized, and each carries the generation
  // of the `desired` value it applies and of the document it targets. An
  // application superseded by a newer `configure()` or by a recreated
  // document is skipped, and its acknowledgement never marks the replacement
  // document configured.
  let configChain: Promise<void> = Promise.resolve();
  let configGeneration = 0;
  let docGeneration = 0;
  const applyConfiguration = (nParallel: number, generation: number, docGen: number): Promise<void> => {
    const run = configChain.then(async () => {
      if (generation !== configGeneration || docGen !== docGeneration) return;
      await sendWithRetry({ target: "offscreen", type: "local-configure", nParallel });
      if (generation === configGeneration && docGen === docGeneration) configuredForDocument = true;
    });
    configChain = run.catch(() => {});
    return run;
  };

  const send = async <T>(message: OffscreenRequest): Promise<T> => {
    // Do not send work until an application for the current setting and
    // document has succeeded; a skipped application may mean a newer one
    // is still queued behind it.
    for (;;) {
      await ensureDocument();
      if (configuredForDocument) break;
      const gen = docGeneration;
      await applyConfiguration(desired, configGeneration, gen);
      await configChain;
      if (configuredForDocument && docGeneration === gen) break;
    }
    return sendWithRetry(message);
  };

  return {
    status: () => send<LocalStatus>({ target: "offscreen", type: "local-status" }),
    download: () => send<void>({ target: "offscreen", type: "local-download" }),
    benchmark: (counts) => send<void>({ target: "offscreen", type: "local-benchmark", counts }),
    // Applied by the next send(), which reaches the document before any work:
    // creating the document here would start it for users who never run the model.
    configure: async (nParallel) => {
      if (nParallel === desired) return;
      desired = nParallel;
      configGeneration++;
      configuredForDocument = false;
    },
    translate: async (req, signal) => {
      signal.throwIfAborted();
      const id = nextId++;
      const onAbort = () => void send({ target: "offscreen", type: "local-abort", id }).catch(() => {});
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        return await send<string>({ target: "offscreen", type: "local-translate", id, req });
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  };
}

export class LocalEngine implements TranslationEngine {
  private ready = false;

  constructor(private readonly host: LocalHost) {}

  /** Forwards the parallelism setting to the host; the host reloads the engine if it was loaded. */
  configure(nParallel: number): Promise<void> {
    return this.host.configure(nParallel);
  }

  async id(): Promise<string> {
    return JSON.stringify(["local", LOCAL_MODEL_ID, plamoProfile.id, plamoProfile.version]);
  }

  async translate(req: TranslateRequest, signal: AbortSignal): Promise<string> {
    if (!this.ready) {
      const status = await this.host.status();
      if (!status.webgpu) throw new EngineUnavailableError("WebGPU is not available");
      if (!status.cached) throw new EngineUnavailableError("local model is not downloaded");
      this.ready = true;
    }
    signal.throwIfAborted();
    return this.host.translate(req, signal);
  }
}
