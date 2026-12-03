import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Limiter } from "./limiter";

describe("Limiter properties", () => {
  it("respects the limit, starts in order, runs each task once, and only skips tasks aborted while queued", async () => {
    // A limit below one still runs one task at a time rather than none.
    const effective = (n: number) => Math.max(1, n);
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.integer({ min: -1, max: 4 }),
        fc.array(fc.constantFrom("queued" as const, "aborted" as const, "abortedBefore" as const), { maxLength: 10 }),
        fc.array(fc.integer({ min: -1, max: 4 }), { maxLength: 2 }),
        async (s, initial, aborts, limitChanges) => {
          let limit = effective(initial);
          const limiter = new Limiter(initial);
          let running = 0;
          let peak = 0;
          const started: number[] = [];
          for (const next of limitChanges) {
            void s.schedule(Promise.resolve(), `setLimit(${next})`).then(() => {
              limit = effective(next);
              limiter.setLimit(next);
            });
          }
          const results = aborts.map((abort, i) => {
            const controller = new AbortController();
            if (abort === "abortedBefore") controller.abort(new Error("aborted"));
            if (abort === "aborted") void s.schedule(Promise.resolve(), `abort ${i}`).then(() => controller.abort(new Error("aborted")));
            return limiter
              .run(async () => {
                running++;
                peak = Math.max(peak, running);
                // Lowering the limit leaves running tasks alone, so the bound holds at each start.
                expect(running).toBeLessThanOrEqual(limit);
                started.push(i);
                await s.schedule(Promise.resolve(), `finish ${i}`);
                running--;
                return i;
              }, controller.signal)
              .then(
                (value) => ({ ok: value }),
                () => ({ aborted: i }),
              );
          });
          await s.waitIdle();
          const settled = await Promise.all(results);

          expect(new Set(started).size).toBe(started.length);
          expect(started).toEqual([...started].sort((a, b) => a - b));
          settled.forEach((r, i) => {
            if (started.includes(i)) expect(r).toEqual({ ok: i });
            else expect(r).toEqual({ aborted: i });
            if (aborts[i] === "queued") expect(started).toContain(i);
            if (aborts[i] === "abortedBefore") expect(started).not.toContain(i);
          });
          // With no limit changes, the limiter fills every slot it has.
          const runnable = aborts.filter((a) => a !== "abortedBefore").length;
          if (!limitChanges.length && !aborts.includes("aborted")) expect(peak).toBe(Math.min(limit, runnable));
          expect(limiter.active).toBe(0);
          expect(limiter.pending).toBe(0);
        },
      ),
    );
  });
});
