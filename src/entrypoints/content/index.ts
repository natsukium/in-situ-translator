import "./style.css";
import { browser } from "wxt/browser";
import type { ContentCommand, ContentState } from "@/lib/messages";
import { PageTranslator } from "@/lib/page";
import { pickElement } from "@/lib/picker";
import { getSettings } from "@/lib/settings";
import { OriginalTooltip } from "@/lib/tooltip";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",

  async main() {
    // Injected on demand into a tab that already had it (see sendToTab), it would answer twice.
    const w = window as typeof window & { __inSituTranslator?: true };
    if (w.__inSituTranslator) return;
    w.__inSituTranslator = true;
    const page = new PageTranslator(document);
    let tooltip: OriginalTooltip | undefined;
    const ensureTooltip = () => (tooltip ??= new OriginalTooltip(document, page.ownership));

    const state = (): ContentState => ({ active: page.hasTranslations, lastError: page.lastError });

    const handle = async (cmd: ContentCommand): Promise<ContentState> => {
      switch (cmd.type) {
        case "translate-page":
          ensureTooltip();
          page.translatePage();
          break;
        case "restore":
          tooltip?.hide();
          page.restore();
          break;
        case "translate-selection":
          ensureTooltip();
          page.translateSelection();
          break;
        case "pick-element": {
          const el = await pickElement(document);
          if (el) {
            ensureTooltip();
            page.translateNow(el);
          }
          break;
        }
        case "retry":
          page.retry();
          break;
        case "get-state":
          break;
      }
      return state();
    };

    browser.runtime.onMessage.addListener((msg: ContentCommand, _sender, sendResponse) => {
      // The picker waits for a click, so answer the popup immediately instead of after the pick.
      if (msg.type === "pick-element") {
        sendResponse(state());
        void handle(msg);
        return false;
      }
      handle(msg).then(sendResponse);
      return true;
    });

    addEventListener("pagehide", (e) => {
      if (e.persisted) page.suspend();
    });
    addEventListener("pageshow", () => page.resume());

    const settings = await getSettings();
    if (settings.alwaysTranslate.includes(location.hostname)) {
      ensureTooltip();
      page.translatePage();
    }
  },
});
