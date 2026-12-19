import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

interface FakeEngine {
  loadModel: ReturnType<typeof vi.fn>;
  exit: ReturnType<typeof vi.fn>;
  createCompletion: ReturnType<typeof vi.fn>;
  loadParams: Record<string, unknown> | undefined;
  /** Slot count the runtime should have loaded with, at load time. */
  expectedSlots: number;
  /** Generations currently inside createCompletion. */
  active: number;
}

const engines: FakeEngine[] = [];
/** Releases for `slow` completions, in the order they started. */
const gates: (() => void)[] = [];
/** Exits observed while a generation was still in flight. */
const violations: string[] = [];
type Behavior = "ok" | "fail" | "slow" | "abort";
let behavior: Behavior = "ok";
let currentSlots = 1;

const OK = { choices: [{ text: "訳", finish_reason: "stop" }] };

vi.mock("wxt/browser", () => ({ browser: { runtime: { getURL: (path: string) => path } } }));
vi.mock("@wllama/wllama", () => ({
  LoggerWithoutDebug: {},
  ModelManager: class {
    getModelOrDownload = async () => ({});
  },
  Wllama: class {
    loadParams: Record<string, unknown> | undefined;
    expectedSlots = 0;
    active = 0;
    loadModel = vi.fn((_: unknown, params: Record<string, unknown>) => {
      this.loadParams = params;
      return Promise.resolve();
    });
    exit = vi.fn(async () => {
      if (this.active > 0) violations.push(`exit with ${this.active} generation(s) in flight`);
    });
    setCompat() {}
    createCompletion = vi.fn(async (args: { abortSignal?: AbortSignal }) => {
      this.active++;
      try {
        switch (behavior) {
          case "ok":
            return OK;
          case "fail":
            throw new Error("boom");
          case "slow":
            return new Promise<typeof OK>((resolve) => gates.push(() => resolve(OK)));
          case "abort":
            if (args.abortSignal?.aborted) throw new DOMException("aborted", "AbortError");
            return new Promise<never>((_, reject) =>
              args.abortSignal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }),
            );
        }
      } finally {
        this.active--;
      }
    });
    constructor() {
      // The runtime captures the slot count when it creates the engine, before
      // any await, so the shadow value seen here is the one it will load with.
      this.expectedSlots = currentSlots;
      engines.push(this as unknown as FakeEngine);
    }
  },
}));

const { localTranslate, setLocalParallelism } = await import("./runtime");
const request = { text: "Hello", sourceLang: "en", targetLang: "ja" };
const clamp = (n: number) => Math.min(8, Math.max(1, Math.round(n) || 1));

type Action = { kind: "parallelism"; n: number } | { kind: "translate" };

describe("in-browser engine properties", () => {
  it("never exits an engine with work in flight, loads each engine with the current slot count, and exits every engine exactly once once idle", async () => {
    await fc.assert(
      fc.asyncProperty(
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
          currentSlots = clamp(initial);
          setLocalParallelism(initial);

          const pending: Promise<string>[] = [];
          for (const action of actions) {
            if (action.kind === "parallelism") {
              currentSlots = clamp(action.n);
              setLocalParallelism(action.n);
            } else {
              const controller = new AbortController();
              const p = localTranslate(request, controller.signal);
              if (kind === "abort") controller.abort(new DOMException("aborted", "AbortError"));
              pending.push(p);
            }
          }
          const slowCount = kind === "slow" ? pending.length : 0;
          if (slowCount) await vi.waitFor(() => expect(gates).toHaveLength(slowCount));
          for (const release of gates.splice(0)) release();

          const settled = await Promise.allSettled(pending);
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
          for (const engine of engines) expect(engine.loadParams).toMatchObject({ n_parallel: engine.expectedSlots });
          for (const engine of engines) expect(engine.exit.mock.calls.length).toBeLessThanOrEqual(1);
          // Each slot-count change can retire at most one engine.
          expect(engines.length).toBeLessThanOrEqual(1 + actions.filter((a) => a.kind === "parallelism").length);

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
