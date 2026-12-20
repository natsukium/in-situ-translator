import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const browser = {
  offscreen: { hasDocument: vi.fn(), createDocument: vi.fn(async () => {}), Reason: { WORKERS: "WORKERS" } },
  runtime: { sendMessage: vi.fn(), getURL: (path: string) => path },
};
vi.mock("wxt/browser", () => ({ browser }));
vi.mock("@wllama/wllama", () => ({ LoggerWithoutDebug: {}, ModelManager: class {}, Wllama: class {} }));
const { offscreenHost } = await import("./local");

const STATUS = { webgpu: true, cached: true, loaded: false };

interface Sent {
  type: string;
  nParallel?: number;
  /** Document generation the message was sent to, as seen by the test. */
  docGen: number;
  /** Desired slot count the test last configured, at send time. */
  desired: number;
}

type Action = { kind: "configure"; n: number } | { kind: "work" } | { kind: "crash" } | { kind: "dropNextConfigure" };

describe("offscreen host properties", () => {
  it("configures every new document before sending work to it, and ends on the last desired slot count", async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({ kind: fc.constant("configure" as const), n: fc.integer({ min: 0, max: 9 }) }),
            fc.record({ kind: fc.constant("work" as const) }),
            fc.record({ kind: fc.constant("crash" as const) }),
            fc.record({ kind: fc.constant("dropNextConfigure" as const) }),
          ),
          { minLength: 1, maxLength: 8 },
        ),
        async (actions) => {
          let alive = false;
          let docGen = 0;
          let desired = 1;
          let dropNextConfigure = false;
          const log: Sent[] = [];
          browser.runtime.sendMessage.mockImplementation(async (msg: { type: string; nParallel?: number }) => {
            log.push({ type: msg.type, nParallel: msg.nParallel, docGen, desired });
            if (msg.type === "local-configure" && dropNextConfigure) {
              dropNextConfigure = false;
              return undefined; // Unanswered: the host must retry.
            }
            return { ok: true, value: msg.type === "local-status" ? STATUS : undefined };
          });
          browser.offscreen.hasDocument.mockImplementation(async () => alive);
          browser.offscreen.createDocument.mockImplementation(async () => {
            alive = true;
            docGen++;
          });

          const host = offscreenHost();
          for (const action of actions) {
            switch (action.kind) {
              case "configure":
                desired = action.n;
                await host.configure(action.n);
                break;
              case "work":
                await expect(host.status()).resolves.toEqual(STATUS);
                break;
              case "crash":
                alive = false;
                break;
              case "dropNextConfigure":
                dropNextConfigure = true;
                break;
            }
          }
          // One last send, after which nothing can supersede the final setting.
          await expect(host.status()).resolves.toEqual(STATUS);

          // No document receives work before its first local-configure.
          const seenDocGens = new Set<number>();
          for (const sent of log) {
            if (sent.type === "local-configure") seenDocGens.add(sent.docGen);
            else expect(seenDocGens.has(sent.docGen)).toBe(true);
          }
          const lastConfigure = log.filter((s) => s.type === "local-configure").at(-1);
          expect(lastConfigure?.nParallel).toBe(desired);
        },
      ),
    );
  });
});
