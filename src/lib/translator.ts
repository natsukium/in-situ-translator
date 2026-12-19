import { cacheGet, cacheKey, cachePut } from "./cache";
import { Limiter } from "./limiter";
import type { EngineMode } from "./settings";
import { EngineUnavailableError, type TranslateRequest, type TranslationEngine } from "./engines/types";
import { fitsShape, PLACEHOLDER_MISFIT, type PlaceholderShape } from "./segment";

const NO_PLACEHOLDERS: PlaceholderShape = { count: 0, leaves: [] };

/** How long to stop trying the server after it failed, before probing it again. */
const SERVER_RETRY_MS = 30_000;

export interface TranslatorConfig {
  mode: EngineMode;
  server: TranslationEngine;
  local: TranslationEngine | undefined;
  concurrency: number;
  /** Simultaneous local generations; the local engine loads with this many slots. */
  localConcurrency?: number;
}

/** `fallback` is the local engine standing in for a server that is unavailable. */
export type EngineKind = "server" | "local" | "fallback";

export interface TranslateResult {
  translation: string;
  /** The engine that produced the translation, whether just now or for the cache. */
  engine: EngineKind;
}

/**
 * Routes requests to the server, falling back to the in-browser engine while the
 * server is unreachable. The local engine shares a single GPU context, so its
 * parallelism is capped by `localConcurrency` (1 by default) and must match the
 * number of slots the engine was loaded with.
 */
export class Translator {
  private serverLimiter: Limiter;
  private localLimiter: Limiter;
  private serverDownUntil = 0;

  constructor(private config: TranslatorConfig) {
    this.serverLimiter = new Limiter(config.concurrency);
    this.localLimiter = new Limiter(config.localConcurrency ?? 1);
  }

  reconfigure(config: TranslatorConfig): void {
    this.config = config;
    this.serverLimiter.setLimit(config.concurrency);
    this.localLimiter.setLimit(config.localConcurrency ?? 1);
    this.serverDownUntil = 0;
  }

  /**
   * `signal` aborts the request at any point; `queueSignal` only withdraws it while it
   * waits for a slot, so work an engine has already started is never thrown away.
   */
  async translate(
    req: TranslateRequest,
    signal: AbortSignal,
    queueSignal: AbortSignal = signal,
    shape: PlaceholderShape = NO_PLACEHOLDERS,
  ): Promise<TranslateResult> {
    const useServer =
      this.config.mode === "server" ||
      (this.config.mode === "auto" && (Date.now() >= this.serverDownUntil || !this.config.local));

    if (useServer) {
      try {
        return await this.run(this.config.server, this.serverLimiter, req, shape, signal, queueSignal, "server");
      } catch (e) {
        if (!(e instanceof EngineUnavailableError) || this.config.mode === "server") throw e;
        this.serverDownUntil = Date.now() + SERVER_RETRY_MS;
        if (!this.config.local) throw e;
      }
    }
    if (!this.config.local) throw new EngineUnavailableError("local engine is not available");
    const kind = this.config.mode === "auto" ? "fallback" : "local";
    return this.run(this.config.local, this.localLimiter, req, shape, signal, queueSignal, kind);
  }

  private async run(
    engine: TranslationEngine,
    limiter: Limiter,
    req: TranslateRequest,
    shape: PlaceholderShape,
    signal: AbortSignal,
    queueSignal: AbortSignal,
    kind: EngineKind,
  ): Promise<TranslateResult> {
    const key = await cacheKey([await engine.id(), req.sourceLang, req.targetLang, req.context ?? "", req.text]);
    const cached = await cacheGet(key).catch(() => undefined);
    // Builds before empty or misfitting results were rejected may have cached some.
    if (cached?.trim() && fitsShape(cached, shape)) return { translation: cached, engine: kind };
    const translation = await limiter.run(() => engine.translate(req, signal), queueSignal);
    // Neither cached nor shown: an empty result would blank the text on the page.
    if (!translation.trim()) throw new Error("the engine returned an empty translation");
    if (!fitsShape(translation, shape)) throw new Error(PLACEHOLDER_MISFIT);
    await cachePut(key, translation).catch(() => {});
    return { translation, engine: kind };
  }
}
