import { browser } from "wxt/browser";
import { broadcastBenchmark, broadcastProgress } from "@/lib/engines/local";
import { respond, type OffscreenRequest } from "@/lib/messages";
import { downloadModel, localStatus, localTranslate, setLocalParallelism, startBenchmark } from "@/lib/local/runtime";

const inFlight = new Map<number, AbortController>();
/**
 * Aborts that overtook their translate request: the background retries a translate
 * the document was not yet listening for, so the abort can arrive first.
 */
const abortedEarly = new Set<number>();

async function handle(msg: OffscreenRequest): Promise<unknown> {
  switch (msg.type) {
    case "local-status":
      return localStatus();
    case "local-download":
      return downloadModel(broadcastProgress);
    case "local-benchmark":
      startBenchmark(msg.counts, broadcastBenchmark);
      return;
    case "local-configure":
      setLocalParallelism(msg.nParallel);
      return;
    case "local-abort":
      if (inFlight.has(msg.id)) inFlight.get(msg.id)!.abort();
      else abortedEarly.add(msg.id);
      return;
    case "local-translate": {
      if (abortedEarly.delete(msg.id)) throw new DOMException("aborted", "AbortError");
      const controller = new AbortController();
      inFlight.set(msg.id, controller);
      try {
        return await localTranslate(msg.req, controller.signal);
      } finally {
        inFlight.delete(msg.id);
      }
    }
  }
}

browser.runtime.onMessage.addListener((msg: OffscreenRequest, _sender, sendResponse) => {
  if (msg.target !== "offscreen") return false;
  respond(handle(msg), sendResponse);
  return true;
});
