import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

interface FakeEngine {
  loadModel: ReturnType<typeof vi.fn>;
  exit: ReturnType<typeof vi.fn>;
  createCompletion: ReturnType<typeof vi.fn>;
  loadParams: Record<string, unknown> | undefined;
  /** Generations currently inside createCompletion. */
  active: number;
  exited: boolean;
}

const engines: FakeEngine[] = [];
/** Releases for `slow` completions, in the order they started. */
const gates: (() => void)[] = [];
/** Exits observed while a generation was still in flight, and engines created while another was alive. */
const violations: string[] = [];
type Behavior = "ok" | "fail" | "slow" | "abort";
let behavior: Behavior = "ok";

const OK = { choices: [{ text: "訳", finish_reason: "stop" }] };

vi.mock("wxt/browser", () => ({ browser: { runtime: { getURL: (path: string) => path } } }));
vi.mock("@wllama/wllama", () => ({
  LoggerWithoutDebug: {},
  ModelManager: class {
    getModelOrDownload = async () => ({});
  },
  Wllama: class {
    loadParams: Record<string, unknown> | undefined;
    active = 0;
    exited = false;
    loadModel = vi.fn((_: unknown, params: Record<string, unknown>) => {
      this.loadParams = params;
      return Promise.resolve();
    });
    exit = vi.fn(async () => {
      if (this.active > 0) violations.push(`exit with ${this.active} generation(s) in flight`);
      this.exited = true;
    });
    setCompat() {}
    createCompletion = vi.fn(async (args: { abortSignal?: AbortSignal }) => {
      this.active++;
      const slots = this.loadParams!.n_parallel as number;
      if (this.active > slots) violations.push(`${this.active} generations at once on an engine with ${slots} slot(s)`);
      try {
        switch (behavior) {
          case "ok":
            return OK;
          case "fail":
            throw new Error("boom");
          case "slow":
            // Awaited, so `finally` sees the generation end, not its start.
            return await new Promise<typeof OK>((resolve) => gates.push(() => resolve(OK)));
          case "abort":
            if (args.abortSignal?.aborted) throw new DOMException("aborted", "AbortError");
            return await new Promise<never>((_, reject) =>
              args.abortSignal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }),
            );
        }
      } finally {
        this.active--;
      }
    });
    constructor() {
      if (engines.some((e) => !e.exited)) violations.push(`engine ${engines.length} created while another was alive`);
      engines.push(this as unknown as FakeEngine);
    }
  },
}));

const { localTranslate, setLocalParallelism } = await import("./runtime");
const request = { text: "Hello", sourceLang: "en", targetLang: "ja" };
const clamp = (n: number) => Math.min(8, Math.max(1, Math.round(n) || 1));

type Action = { kind: "parallelism"; n: number } | { kind: "translate" };

describe("in-browser engine properties", () => {
  it("never exits an engine with work in flight, never keeps two engines alive, never runs more generations than slots, loads each engine with a configured slot count, and exits every engine exactly once once idle", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -2, max: 12 }),
        fc.constantFrom<Behavior>("ok", "fail", "slow", "abort"),
        fc.array(
          fc.oneof(
            fc.record({ kind: fc.constant("parallelism" as const), n: fc.integer({ min: -2, max: 12 }) }),
            fc.record({ kind: fc.constant("translate" as const) }),
          ),
          { minLength: 1, maxLength: 12 },
        ),
        async (initial, kind, actions) => {
          engines.length = 0;
          gates.length = 0;
          violations.length = 0;
          behavior = kind;
          let currentSlots = clamp(initial);
          setLocalParallelism(initial);

          const pending: Promise<string>[] = [];
          // A translation waiting for a free slot loads the engine with the slot count set by then.
          const configuredSlots = new Set<number>([currentSlots]);
          for (const action of actions) {
            if (action.kind === "parallelism") {
              currentSlots = clamp(action.n);
              configuredSlots.add(currentSlots);
              setLocalParallelism(action.n);
            } else {
              const controller = new AbortController();
              const p = localTranslate(request, controller.signal);
              if (kind === "abort") controller.abort(new DOMException("aborted", "AbortError"));
              pending.push(p);
            }
          }
          // A replacement engine starts only after its predecessor drains, so
          // slow generations are released as they start rather than all at once.
          let done = false;
          const all = Promise.allSettled(pending).finally(() => (done = true));
          while (!done) {
            await new Promise((r) => setTimeout(r, 0));
            for (const release of gates.splice(0)) release();
          }
          const settled = await all;
          for (const s of settled) {
            if (kind === "ok" || kind === "slow") expect(s).toEqual({ status: "fulfilled", value: "訳" });
            else if (kind === "fail") {
              expect(s.status).toBe("rejected");
              expect((s as PromiseRejectedResult).reason).toBeInstanceOf(Error);
              expect(((s as PromiseRejectedResult).reason as Error).message).toBe("boom");
            } else {
              expect(s.status).toBe("rejected");
              expect(((s as PromiseRejectedResult).reason as Error).name).toBe("AbortError");
            }
          }
          expect(violations).toEqual([]);
          for (const engine of engines) {
            const slots = engine.loadParams!.n_parallel as number;
            expect(configuredSlots).toContain(slots);
            expect(engine.loadParams).toMatchObject({ n_ctx: 4096 * slots });
          }
          for (const engine of engines) expect(engine.exit.mock.calls.length).toBeLessThanOrEqual(1);
          // Each slot-count change and each failed generation can retire at most one engine.
          const failures = kind === "fail" ? actions.filter((a) => a.kind === "translate").length : 0;
          expect(engines.length).toBeLessThanOrEqual(1 + actions.filter((a) => a.kind === "parallelism").length + failures);

          // Forcing the engine away, whichever slot count it has, exits each exactly once.
          setLocalParallelism(2);
          setLocalParallelism(1);
          await new Promise((r) => setTimeout(r, 0));
          for (const engine of engines) expect(engine.exit).toHaveBeenCalledTimes(1);
        },
      ),
    );
  });
});
