import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineUnavailableError, type TranslationEngine } from "./engines/types";
import type { EngineMode } from "./settings";
import { fitsShape } from "./segment";
import { Translator } from "./translator";

const store = new Map<string, string>();
vi.mock("./cache", () => ({
  cacheKey: async (parts: string[]) => JSON.stringify(parts),
  cacheGet: async (key: string) => store.get(key),
  cachePut: async (key: string, value: string) => void store.set(key, value),
}));

const SERVER_RETRY_MS = 30_000;

type Outcome = "ok" | "empty" | "misfit" | "unavailable" | "fail";
const outcome = fc.constantFrom<Outcome>("ok", "empty", "misfit", "unavailable", "fail");
const NO_PLACEHOLDERS = { count: 0, leaves: [] };

function scriptedEngine(name: string, script: Outcome[]) {
  const calls: string[] = [];
  const engine: TranslationEngine = {
    id: async () => name,
    translate: async (req) => {
      calls.push(req.text);
      const o = script[calls.length - 1] ?? "ok";
      if (o === "unavailable") throw new EngineUnavailableError(`${name} down`);
      if (o === "fail") throw new Error(`${name} failed`);
      if (o === "misfit") return `${name}:<x0>${req.text}`;
      return o === "empty" ? " " : `${name}:${req.text}`;
    },
  };
  return { engine, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
  store.clear();
});

describe("Translator routing properties", () => {
  it("routes, falls back, caches and rejects empty or misfitting results as the mode prescribes", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<EngineMode>("auto", "server", "local"),
        fc.boolean(),
        fc.array(outcome, { maxLength: 12 }),
        fc.array(outcome, { maxLength: 12 }),
        fc.array(fc.tuple(fc.constantFrom("a", "b", "c"), fc.oneof(fc.integer({ min: 0, max: 40_000 }), fc.constant(SERVER_RETRY_MS)), fc.boolean()), {
          minLength: 1,
          maxLength: 12,
        }),
        fc.boolean(),
        async (mode, hasLocal, serverScript, localScript, requests, poisoned) => {
          store.clear();
          // Entries an older build cached without checking placeholders count as misses.
          if (poisoned) {
            for (const name of ["server", "local"]) {
              for (const text of ["a", "b", "c"]) store.set(JSON.stringify([name, "en", "ja", "", text]), `${name}:<x0>${text}`);
            }
          }
          let now = 1_000_000;
          vi.spyOn(Date, "now").mockImplementation(() => now);
          const server = scriptedEngine("server", serverScript);
          const local = scriptedEngine("local", localScript);
          const config = { mode, server: server.engine, local: hasLocal ? local.engine : undefined, concurrency: 2 };
          const translator = new Translator(config);

          // A reference model of the same rules, written as plainly as possible.
          let downUntil = 0;
          const cache = new Map<string, string>();
          let serverCalls = 0;
          let localCalls = 0;
          const run = (name: "server" | "local", text: string): { value?: string; error?: unknown } => {
            const key = `${name}|${text}`;
            if (cache.has(key)) return { value: cache.get(key) };
            const o = (name === "server" ? serverScript[serverCalls++] : localScript[localCalls++]) ?? "ok";
            if (o === "unavailable") return { error: "unavailable" };
            if (o === "fail" || o === "empty" || o === "misfit") return { error: "fail" };
            cache.set(key, `${name}:${text}`);
            return { value: `${name}:${text}` };
          };
          const runLocal = (text: string) => (hasLocal ? run("local", text) : { error: "unavailable" });
          const expected = (text: string) => {
            if (mode === "local") return runLocal(text);
            if (mode === "server" || now >= downUntil || !hasLocal) {
              const r = run("server", text);
              if (r.error !== "unavailable" || mode === "server") return r;
              downUntil = now + SERVER_RETRY_MS;
            }
            return runLocal(text);
          };

          for (const [text, advance, reconfigure] of requests) {
            now += advance;
            // Saving the settings gives the server another chance straight away.
            if (reconfigure) {
              translator.reconfigure(config);
              downUntil = 0;
            }
            const want = expected(text);
            const got = await translator.translate({ text, sourceLang: "en", targetLang: "ja" }, new AbortController().signal).then(
              (r) => {
                // Every answer, cached or not, is named after the engine that produced it.
                const name = r.translation.split(":")[0];
                expect(r.engine).toBe(name === "local" && mode === "auto" ? "fallback" : name);
                return { value: r.translation };
              },
              (e) => ({ error: e instanceof EngineUnavailableError ? "unavailable" : "fail" }),
            );
            expect(got).toEqual(want);
            expect(server.calls.length).toBe(serverCalls);
            expect(local.calls.length).toBe(localCalls);
          }
          for (const [key, value] of store) {
            expect(value.trim()).not.toBe("");
            const [name, , , , text] = JSON.parse(key) as string[];
            if (!value.includes("<x0>")) expect(value).toBe(`${name}:${text}`);
            if (!poisoned) expect(fitsShape(value, NO_PLACEHOLDERS)).toBe(true);
          }
        },
      ),
    );
  });
});
