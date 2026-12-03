import fs from "node:fs";
import path from "node:path";

/** Where `pnpm fetch:model` keeps the GGUF, inside the gitignored .cache. */
export const CACHED_MODEL = path.resolve(import.meta.dirname, "../.cache/models/plamo-3-translate-0.8b-Q4_0.gguf");

/** The ~520 MiB GGUF the in-browser tests serve: PLAMO_GGUF, else the cached copy; without either they are skipped. */
export function localModel(): string | undefined {
  return process.env.PLAMO_GGUF || (fs.existsSync(CACHED_MODEL) ? CACHED_MODEL : undefined);
}

export const NO_MODEL = "run pnpm fetch:model, or set PLAMO_GGUF to the path of plamo-3-translate-0.8b-Q4_0.gguf";
